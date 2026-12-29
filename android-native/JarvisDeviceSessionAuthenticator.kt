package com.hemanth.jarvis.next

import android.content.Context
import android.security.keystore.KeyProperties
import org.json.JSONObject
import java.math.BigInteger
import java.net.HttpURLConnection
import java.net.URL
import java.nio.charset.StandardCharsets
import java.security.KeyStore
import java.security.Signature
import java.util.Base64

/**
 * Creates short-lived Gateway sessions with the existing Android Keystore key.
 * It never creates, replaces, exports, or persists a private key or access token.
 */
internal class JarvisDeviceSessionAuthenticator(context: Context) {
    private val appContext = context.applicationContext

    fun authenticate(): String {
        val preferences = appContext.getSharedPreferences("jarvis_agent_device", Context.MODE_PRIVATE)
        val deviceId = preferences.getString("device_id", null)
            ?: throw IllegalStateException("This device has no saved JARVIS enrollment identity.")
        require(deviceId.matches(Regex("jarvis-[A-Za-z0-9-]{16,80}"))) {
            "The saved JARVIS device ID is invalid."
        }

        val keyStore = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        val privateKey = keyStore.getKey(KEY_ALIAS, null) as? java.security.PrivateKey
            ?: throw IllegalStateException("The enrolled Android Keystore private key is missing. Re-enrollment is required; the key was not replaced.")

        val challenge = postJson(
            "/v1/auth/challenge",
            JSONObject().put("deviceId", deviceId)
        )
        val nonce = challenge.optString("nonce")
        val signingMessage = challenge.optString("signingMessage")
        require(nonce.matches(Regex("[A-Za-z0-9_-]{16,256}")) &&
            signingMessage == "$deviceId.$nonce") {
            "Gateway returned an invalid device challenge."
        }

        val signer = Signature.getInstance("SHA256withECDSA")
        signer.initSign(privateKey)
        signer.update(signingMessage.toByteArray(StandardCharsets.UTF_8))
        val signature = Base64.getUrlEncoder().withoutPadding().encodeToString(derToP1363(signer.sign()))

        val verified = postJson(
            "/v1/auth/verify",
            JSONObject()
                .put("deviceId", deviceId)
                .put("nonce", nonce)
                .put("signature", signature)
        )
        val token = verified.optString("accessToken")
        require(token.length in 20..4096 && token.matches(Regex("[A-Za-z0-9._~-]+"))) {
            "Gateway did not return a valid short-lived device session."
        }
        return token
    }

    private fun postJson(path: String, body: JSONObject): JSONObject {
        val base = URL(GATEWAY_URL)
        require(base.protocol == "https" && base.userInfo == null &&
            base.query == null && base.ref == null) {
            "The JARVIS Gateway URL must be a clean HTTPS URL."
        }
        val endpoint = URL(base.toString().trimEnd('/') + path)
        val connection = endpoint.openConnection() as HttpURLConnection
        connection.requestMethod = "POST"
        connection.connectTimeout = 8_000
        connection.readTimeout = 8_000
        connection.doOutput = true
        connection.useCaches = false
        connection.setRequestProperty("Content-Type", "application/json")
        connection.setRequestProperty("Accept", "application/json")
        try {
            connection.outputStream.use {
                it.write(body.toString().toByteArray(StandardCharsets.UTF_8))
            }
            val status = connection.responseCode
            val stream = if (status in 200..299) connection.inputStream else connection.errorStream
            val text = stream?.use { it.readBytes().toString(StandardCharsets.UTF_8) }.orEmpty()
            val response = try {
                JSONObject(text)
            } catch (_: Exception) {
                throw IllegalStateException("JARVIS Gateway returned invalid JSON (HTTP $status).")
            }
            if (status !in 200..299) {
                val reason = response.optString("error").ifBlank { "HTTP $status" }
                throw IllegalStateException("JARVIS device authentication failed: $reason")
            }
            return response
        } finally {
            connection.disconnect()
        }
    }

    private fun derToP1363(der: ByteArray): ByteArray {
        var cursor = 0
        require(der.isNotEmpty() && (der[cursor++].toInt() and 0xff) == 0x30) {
            "Invalid Android Keystore signature."
        }
        val sequence = readDerLength(der, cursor)
        cursor = sequence.second
        require(sequence.first == der.size - cursor && (der[cursor++].toInt() and 0xff) == 0x02) {
            "Invalid Android Keystore signature sequence."
        }
        val rLength = readDerLength(der, cursor)
        cursor = rLength.second
        val r = integerTo32(der, cursor, rLength.first)
        cursor += rLength.first
        require(cursor < der.size && (der[cursor++].toInt() and 0xff) == 0x02) {
            "Invalid Android Keystore signature scalar."
        }
        val sLength = readDerLength(der, cursor)
        cursor = sLength.second
        val s = integerTo32(der, cursor, sLength.first)
        cursor += sLength.first
        require(cursor == der.size) { "Trailing data in Android Keystore signature." }
        return r + s
    }

    private fun readDerLength(data: ByteArray, start: Int): Pair<Int, Int> {
        require(start < data.size) { "Truncated DER signature." }
        var cursor = start
        val first = data[cursor++].toInt() and 0xff
        if (first < 0x80) return first to cursor
        val count = first and 0x7f
        require(count in 1..2 && cursor + count <= data.size) { "Invalid DER length." }
        var length = 0
        repeat(count) { length = (length shl 8) or (data[cursor++].toInt() and 0xff) }
        return length to cursor
    }

    private fun integerTo32(data: ByteArray, start: Int, length: Int): ByteArray {
        require(length in 1..33 && start >= 0 && start + length <= data.size) {
            "Invalid ECDSA integer."
        }
        var offset = start
        var size = length
        while (size > 0 && data[offset] == 0.toByte()) {
            offset++
            size--
        }
        require(size in 1..32) { "Invalid P-256 signature scalar." }
        return ByteArray(32).also { System.arraycopy(data, offset, it, 32 - size, size) }
    }

    companion object {
        private const val KEY_ALIAS = "jarvis-agent-device-p256-v1"
        private const val GATEWAY_URL = "https://jarvis-agent-gateway-test.hrhemanth2507.workers.dev"
    }
}
