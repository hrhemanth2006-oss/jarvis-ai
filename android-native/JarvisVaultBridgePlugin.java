package com.hemanth.jarvis.next;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.util.Arrays;

@CapacitorPlugin(name = "JarvisVaultBridge")
public class JarvisVaultBridgePlugin extends Plugin {
    @PluginMethod
    public void wrapDek(PluginCall call) {
        byte[] dek = null;
        try {
            String encodedDek = call.getString("dek");
            if (encodedDek == null) throw new IllegalArgumentException("Memory DEK is required");
            dek = JarvisVaultCrypto.decode(encodedDek);
            JarvisVaultCrypto.WrappedKey wrapped = JarvisVaultCrypto.wrapDek(dek);
            JSObject result = new JSObject();
            result.put("wrappedDek", JarvisVaultCrypto.encode(wrapped.ciphertext));
            result.put("wrapIv", JarvisVaultCrypto.encode(wrapped.iv));
            result.put("algorithm", "A256GCM-Keystore-v1");
            call.resolve(result);
        } catch (Exception error) {
            call.reject("Could not protect the Memory DEK with Android Keystore: " + error.getMessage());
        } finally {
            if (dek != null) Arrays.fill(dek, (byte) 0);
        }
    }

    @PluginMethod
    public void encryptTranscript(PluginCall call) {
        try {
            String wrappedDek = call.getString("wrappedDek");
            String wrapIv = call.getString("wrapIv");
            String transcriptJson = call.getString("transcriptJson");
            JarvisVaultCrypto.EncryptedTranscript encrypted =
                    JarvisVaultCrypto.encryptTranscript(wrappedDek, wrapIv, transcriptJson);
            JSObject result = new JSObject();
            result.put("encrypted_payload", encrypted.ciphertext);
            result.put("iv", encrypted.iv);
            result.put("encryption", "AES-256-GCM");
            call.resolve(result);
        } catch (Exception error) {
            call.reject("Native transcript encryption failed: " + error.getMessage());
        }
    }
}
