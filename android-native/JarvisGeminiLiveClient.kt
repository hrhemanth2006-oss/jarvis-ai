package com.hemanth.jarvis.next

import android.util.Base64
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okio.ByteString
import org.json.JSONObject
import java.io.BufferedReader
import java.io.InputStreamReader
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledFuture
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Native transport for Gemini Live. Audio capture/playback remains owned by the
 * foreground service so there is exactly one microphone owner.
 *
 * The long-lived Gemini API key never leaves the Worker. Only its short-lived,
 * one-use auth token is used for the WebSocket handshake and is never logged or
 * persisted by this class.
 */
internal class JarvisGeminiLiveClient(
    private val workerBaseUrl: String,
    private val deviceSessionTokenProvider: () -> String,
    private val listener: Listener
) {
    interface Listener {
        fun onConnecting()
        fun onReady()
        fun onInputTranscript(text: String)
        fun onOutputTranscript(text: String)
        fun onAudio(pcm16: ByteArray, sampleRate: Int)
        fun onInterrupted()
        fun onClosed(code: Int, reason: String)
        fun onError(message: String)
    }

    private val closed = AtomicBoolean(false)
    private val setupReady = AtomicBoolean(false)
    private val setupFinished = AtomicBoolean(false)
    private val executor: ExecutorService = Executors.newSingleThreadExecutor { runnable ->
        Thread(runnable, "JarvisGeminiLiveSetup").apply { isDaemon = true }
    }
    private val timeoutExecutor = Executors.newSingleThreadScheduledExecutor { runnable ->
        Thread(runnable, "JarvisGeminiLiveTimeout").apply { isDaemon = true }
    }
    @Volatile private var setupTimeout: ScheduledFuture<*>? = null
    private val http = OkHttpClient.Builder()
        .connectTimeout(15, TimeUnit.SECONDS)
        .readTimeout(0, TimeUnit.MILLISECONDS)
        .writeTimeout(15, TimeUnit.SECONDS)
        .pingInterval(20, TimeUnit.SECONDS)
        .build()

    @Volatile private var socket: WebSocket? = null

    fun start() {
        if (closed.get()) return
        listener.onConnecting()
        executor.execute {
            try {
                val token = createEphemeralToken()
                if (closed.get()) return@execute
                val wsUrl = "wss://generativelanguage.googleapis.com/ws/" +
                    "google.ai.generativelanguage.v1alpha.GenerativeService." +
                    "BidiGenerateContentConstrained"
                val url = wsUrl.toHttpUrl().newBuilder()
                    .addQueryParameter("access_token", token)
                    .build()
                val request = Request.Builder().url(url).build()
                socket = http.newWebSocket(request, liveListener)
            } catch (error: Exception) {
                if (!closed.get()) listener.onError(safeMessage(error))
            }
        }
    }

    private fun createEphemeralToken(): String {
        val deviceSessionToken = deviceSessionTokenProvider()
        require(deviceSessionToken.length in 20..4096) {
            "A valid authenticated Gateway device session is required."
        }
        val base = URL(workerBaseUrl.trimEnd('/') + "/token")
        require(base.protocol == "https") { "The Gemini token endpoint must use HTTPS." }
        require(base.userInfo == null && base.query == null && base.ref == null) {
            "The Gemini token endpoint URL is invalid."
        }
        val connection = (base.openConnection() as HttpURLConnection).apply {
            requestMethod = "POST"
            connectTimeout = 12_000
            readTimeout = 12_000
            doOutput = true
            setRequestProperty("Content-Type", "application/json")
            setRequestProperty("Accept", "application/json")
            setRequestProperty("Authorization", "Bearer $deviceSessionToken")
            useCaches = false
        }
        try {
            connection.outputStream.use { it.write("{}".toByteArray(Charsets.UTF_8)) }
            val status = connection.responseCode
            val stream = if (status in 200..299) connection.inputStream else connection.errorStream
            val responseText = stream?.use { input ->
                BufferedReader(InputStreamReader(input, Charsets.UTF_8)).use { it.readText() }
            }.orEmpty()
            val body = try {
                JSONObject(responseText)
            } catch (_: Exception) {
                throw IllegalStateException("The JARVIS token service returned invalid JSON (HTTP $status).")
            }
            if (status !in 200..299) {
                throw IllegalStateException(
                    body.optString("error").ifBlank { "Gemini token request failed (HTTP $status)." }
                )
            }
            val token = body.optString("token")
            require(token.startsWith("auth_tokens/") && token.length <= 256) {
                "The JARVIS token service did not return a valid short-lived token."
            }
            val model = body.optString("model")
            require(model == LIVE_MODEL) { "The token service returned an unexpected Gemini Live model." }
            return token
        } finally {
            connection.disconnect()
        }
    }

    private val liveListener = object : WebSocketListener() {
        override fun onOpen(webSocket: WebSocket, response: Response) {
            if (closed.get()) {
                webSocket.close(1000, "JARVIS stopped")
                return
            }
            val setup = JSONObject()
                .put("model", LIVE_MODEL)
                .put("generationConfig", JSONObject()
                    .put("responseModalities", org.json.JSONArray().put("AUDIO"))
                    .put("speechConfig", JSONObject()
                        .put("voiceConfig", JSONObject()
                            .put("prebuiltVoiceConfig", JSONObject().put("voiceName", "Orus")))))
                .put("systemInstruction", JSONObject().put("parts",
                    org.json.JSONArray().put(JSONObject().put(
                        "text",
                        "You are JARVIS in FRIEND MODE. Speak naturally in Kannada or English, " +
                            "matching the user's language. Be warm, concise and respectful. " +
                            "Do not initiate greetings or unsolicited speech; only answer user speech or an explicit proactive prompt. Do not pretend to be human. Never claim phone actions succeeded " +
                            "unless the Android app confirms them. Ask for approval before " +
                            "sensitive actions. Do not claim to remember information unless " +
                            "it is supplied in the current session."
                    ))))
                .put("inputAudioTranscription", JSONObject())
                .put("outputAudioTranscription", JSONObject())
            val sent = webSocket.send(JSONObject().put("setup", setup).toString())
            if (!sent) {
                failSetup(webSocket, "Gemini Live setup message could not be sent.")
                return
            }
            // A successful WebSocket upgrade is not a completed Gemini session.
            // Bound the setup handshake so a silent server response cannot leave
            // the foreground service stuck in live_connecting forever.
            setupTimeout = timeoutExecutor.schedule({
                if (!closed.get() && setupFinished.compareAndSet(false, true)) {
                    setupReady.set(false)
                    listener.onError("Gemini Live setup timed out waiting for setupComplete.")
                    webSocket.close(1011, "Gemini setup timeout")
                }
            }, SETUP_TIMEOUT_SECONDS, TimeUnit.SECONDS)
        }

        override fun onMessage(webSocket: WebSocket, text: String) {
            if (closed.get()) return
            try {
                val message = JSONObject(text)
                if (message.has("setupComplete")) {
                    if (setupFinished.compareAndSet(false, true)) {
                        setupTimeout?.cancel(false)
                        setupTimeout = null
                        setupReady.set(true)
                        listener.onReady()
                    }
                    return
                }
                if (message.has("error") || message.has("setupError")) {
                    val detail = serverErrorDetail(message)
                    if (!setupReady.get()) {
                        failSetup(webSocket, "Gemini Live setup rejected: $detail")
                    } else {
                        listener.onError("Gemini Live server error: $detail")
                    }
                    return
                }
                if (message.has("goAway")) {
                    setupReady.set(false)
                    listener.onClosed(1012, "Gemini Live requested session renewal")
                    return
                }
                val serverContent = message.optJSONObject("serverContent")
                if (serverContent != null) {
                    if (serverContent.optBoolean("interrupted", false)) {
                        listener.onInterrupted()
                    }
                    (serverContent.optJSONObject("inputTranscription")
                        ?: message.optJSONObject("inputTranscription"))
                        ?.optString("text")?.takeIf { it.isNotBlank() }
                        ?.let(listener::onInputTranscript)
                    (serverContent.optJSONObject("outputTranscription")
                        ?: message.optJSONObject("outputTranscription"))
                        ?.optString("text")?.takeIf { it.isNotBlank() }
                        ?.let(listener::onOutputTranscript)
                    val parts = serverContent.optJSONObject("modelTurn")
                        ?.optJSONArray("parts")
                    if (parts != null) {
                        for (index in 0 until parts.length()) {
                            val inline = parts.optJSONObject(index)?.optJSONObject("inlineData") ?: continue
                            val mimeType = inline.optString("mimeType")
                            if (!mimeType.startsWith("audio/pcm")) continue
                            val encoded = inline.optString("data")
                            if (encoded.isBlank() || encoded.length > MAX_AUDIO_BASE64_CHARS) continue
                            val pcm = Base64.decode(encoded, Base64.DEFAULT)
                            val rate = Regex("rate=(\\d+)", RegexOption.IGNORE_CASE)
                                .find(mimeType)?.groupValues?.getOrNull(1)?.toIntOrNull() ?: 24_000
                            listener.onAudio(pcm, rate)
                            pcm.fill(0)
                        }
                    }
                }
            } catch (error: Exception) {
                listener.onError("Could not process a Gemini Live message: ${safeMessage(error)}")
            }
        }

        override fun onMessage(webSocket: WebSocket, bytes: ByteString) {
            listener.onError("Gemini Live returned an unsupported binary frame.")
        }

        override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
            webSocket.close(code, reason)
        }

        override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
            setupReady.set(false)
            if (!closed.get()) listener.onClosed(code, reason.take(120))
        }

        override fun onFailure(webSocket: WebSocket, error: Throwable, response: Response?) {
            setupReady.set(false)
            setupTimeout?.cancel(false)
            setupTimeout = null
            if (!closed.get()) {
                val status = response?.code?.let { " (HTTP $it)" }.orEmpty()
                listener.onError("Gemini Live connection failed$status: ${safeMessage(error)}")
            }
        }
    }

    private fun failSetup(webSocket: WebSocket, reason: String) {
        if (closed.get() || !setupFinished.compareAndSet(false, true)) return
        setupReady.set(false)
        setupTimeout?.cancel(false)
        setupTimeout = null
        listener.onError(reason.take(180))
        webSocket.close(1011, "Gemini setup failed")
    }

    private fun serverErrorDetail(message: JSONObject): String {
        val error = message.opt("error") ?: message.opt("setupError")
        val detail = when (error) {
            is JSONObject -> error.optString("message")
                .ifBlank { error.optString("status") }
                .ifBlank { error.optString("code") }
            is String -> error
            else -> message.optString("message")
        }
        return safeMessage(IllegalStateException(detail.ifBlank { "provider returned an unspecified setup error" }))
    }

    fun sendAudio(pcm16Mono16k: ByteArray): Boolean {
        if (closed.get() || !setupReady.get() || pcm16Mono16k.isEmpty() ||
            pcm16Mono16k.size > MAX_AUDIO_CHUNK_BYTES || pcm16Mono16k.size % 2 != 0) {
            return false
        }
        val audio = JSONObject()
            .put("mimeType", "audio/pcm;rate=16000")
            .put("data", Base64.encodeToString(pcm16Mono16k, Base64.NO_WRAP))
        return socket?.send(JSONObject().put("realtimeInput", JSONObject().put("audio", audio)).toString())
            ?: false
    }

    fun sendText(text: String): Boolean {
        if (closed.get() || !setupReady.get() || text.isBlank() || text.length > 2000) return false
        return socket?.send(
            JSONObject().put("realtimeInput", JSONObject().put("text", text)).toString()
        ) ?: false
    }

    fun endAudioStream(): Boolean {
        if (closed.get() || !setupReady.get()) return false
        return socket?.send(JSONObject().put(
            "realtimeInput", JSONObject().put("audioStreamEnd", true)
        ).toString()) ?: false
    }

    fun close() {
        if (!closed.compareAndSet(false, true)) return
        setupReady.set(false)
        setupFinished.set(true)
        setupTimeout?.cancel(false)
        setupTimeout = null
        socket?.close(1000, "JARVIS stopped")
        socket = null
        executor.shutdownNow()
        timeoutExecutor.shutdownNow()
        http.dispatcher.cancelAll()
        http.connectionPool.evictAll()
    }

    private fun safeMessage(error: Throwable): String {
        return (error.message ?: error.javaClass.simpleName)
            .replace(Regex("auth_tokens/[A-Za-z0-9_-]+"), "[redacted-token]")
            .take(180)
    }

    companion object {
        private const val LIVE_MODEL = "models/gemini-3.8-live"
        private const val SETUP_TIMEOUT_SECONDS = 20L
        private const val MAX_AUDIO_CHUNK_BYTES = 32 * 1024
        private const val MAX_AUDIO_BASE64_CHARS = 96 * 1024
    }
}
