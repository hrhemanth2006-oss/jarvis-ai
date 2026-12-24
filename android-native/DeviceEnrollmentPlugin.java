package com.hemanth.jarvis.next;

import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.math.BigInteger;
import java.nio.charset.StandardCharsets;
import java.security.KeyPairGenerator;
import java.security.KeyStore;
import java.security.Signature;
import java.security.interfaces.ECPublicKey;
import java.security.spec.ECGenParameterSpec;
import java.util.UUID;

@CapacitorPlugin(name = "DeviceEnrollment")
public class DeviceEnrollmentPlugin extends Plugin {
    private static final String KEY_ALIAS = "jarvis_device_auth_p256_v1";
    private static final String PREFS = "jarvis_device_enrollment";

    private String b64url(byte[] value) {
        return Base64.encodeToString(value, Base64.URL_SAFE | Base64.NO_PADDING | Base64.NO_WRAP);
    }

    private byte[] fixed32(BigInteger value) {
        byte[] source = value.toByteArray();
        byte[] out = new byte[32];
        int copy = Math.min(source.length, 32);
        System.arraycopy(source, source.length - copy, out, 32 - copy, copy);
        return out;
    }

    private byte[] rawPublicKey(ECPublicKey key) {
        byte[] out = new byte[65];
        out[0] = 0x04;
        System.arraycopy(fixed32(key.getW().getAffineX()), 0, out, 1, 32);
        System.arraycopy(fixed32(key.getW().getAffineY()), 0, out, 33, 32);
        return out;
    }

    private KeyStore.PrivateKeyEntry loadOrCreateKey() throws Exception {
        KeyStore store = KeyStore.getInstance("AndroidKeyStore");
        store.load(null);
        if (!store.containsAlias(KEY_ALIAS)) {
            KeyPairGenerator generator = KeyPairGenerator.getInstance(
                KeyProperties.KEY_ALGORITHM_EC, "AndroidKeyStore");
            generator.initialize(new KeyGenParameterSpec.Builder(
                KEY_ALIAS,
                KeyProperties.PURPOSE_SIGN | KeyProperties.PURPOSE_VERIFY)
                .setAlgorithmParameterSpec(new ECGenParameterSpec("secp256r1"))
                .setDigests(KeyProperties.DIGEST_SHA256)
                .setUserAuthenticationRequired(false)
                .build());
            generator.generateKeyPair();
            store.load(null);
        }
        return (KeyStore.PrivateKeyEntry) store.getEntry(KEY_ALIAS, null);
    }

    private String getDeviceId() {
        return getContext().getSharedPreferences(PREFS, 0)
            .getString("device_id", null);
    }

    @PluginMethod
    public void getIdentity(PluginCall call) {
        try {
            String deviceId = getDeviceId();
            if (deviceId == null) {
                deviceId = "jarvis-" + UUID.randomUUID().toString().replace("-", "");
                getContext().getSharedPreferences(PREFS, 0).edit()
                    .putString("device_id", deviceId).apply();
            }
            KeyStore.PrivateKeyEntry entry = loadOrCreateKey();
            byte[] publicKey = rawPublicKey((ECPublicKey) entry.getCertificate().getPublicKey());
            JSObject result = new JSObject();
            result.put("deviceId", deviceId);
            result.put("publicKey", b64url(publicKey));
            call.resolve(result);
        } catch (Exception error) {
            call.reject("device_identity_unavailable", error);
        }
    }

    @PluginMethod
    public void sign(PluginCall call) {
        String message = call.getString("message");
        if (message == null || message.isEmpty() || message.length() > 512) {
            call.reject("invalid_signing_message");
            return;
        }
        try {
            KeyStore.PrivateKeyEntry entry = loadOrCreateKey();
            Signature signer = Signature.getInstance("SHA256withECDSA");
            signer.initSign(entry.getPrivateKey());
            signer.update(message.getBytes(StandardCharsets.UTF_8));
            byte[] der = signer.sign();
            byte[] raw = derToRaw(der);
            JSObject result = new JSObject();
            result.put("signature", b64url(raw));
            call.resolve(result);
        } catch (Exception error) {
            call.reject("device_signature_failed", error);
        }
    }

    private byte[] derToRaw(byte[] der) throws Exception {
        int offset = 0;
        if (der[offset++] != 0x30) throw new IllegalArgumentException("invalid_der_sequence");
        int sequenceLength = der[offset++] & 0xff;
        if (sequenceLength > 0x80) {
            int count = sequenceLength & 0x7f;
            sequenceLength = 0;
            for (int i = 0; i < count; i++) sequenceLength = (sequenceLength << 8) | (der[offset++] & 0xff);
        }
        if (der[offset++] != 0x02) throw new IllegalArgumentException("invalid_der_r");
        int rLength = der[offset++] & 0xff;
        byte[] r = new byte[rLength];
        System.arraycopy(der, offset, r, 0, rLength);
        offset += rLength;
        if (der[offset++] != 0x02) throw new IllegalArgumentException("invalid_der_s");
        int sLength = der[offset++] & 0xff;
        byte[] s = new byte[sLength];
        System.arraycopy(der, offset, s, 0, sLength);
        byte[] raw = new byte[64];
        copyInteger(r, raw, 0);
        copyInteger(s, raw, 32);
        return raw;
    }

    private void copyInteger(byte[] value, byte[] target, int targetOffset) {
        int start = value.length > 32 && value[0] == 0 ? 1 : 0;
        int length = value.length - start;
        if (length > 32) throw new IllegalArgumentException("ecdsa_integer_too_large");
        System.arraycopy(value, start, target, targetOffset + 32 - length, length);
    }
}
