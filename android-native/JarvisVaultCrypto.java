package com.hemanth.jarvis.next;

import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;

import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.util.Arrays;

import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

final class JarvisVaultCrypto {
    private static final String KEY_ALIAS = "jarvis-memory-dek-wrap-v1";
    private static final String ANDROID_KEYSTORE = "AndroidKeyStore";
    private static final byte[] WRAP_AAD = "JARVIS-DEK-WRAP-v1".getBytes(StandardCharsets.UTF_8);

    private JarvisVaultCrypto() {}

    static String encode(byte[] value) {
        return Base64.encodeToString(value, Base64.URL_SAFE | Base64.NO_WRAP | Base64.NO_PADDING);
    }

    static byte[] decode(String value) {
        if (value == null || value.length() > 131072) throw new IllegalArgumentException("Invalid encoded value");
        return Base64.decode(value, Base64.URL_SAFE | Base64.NO_WRAP | Base64.NO_PADDING);
    }

    private static SecretKey getOrCreateWrappingKey() throws Exception {
        KeyStore store = KeyStore.getInstance(ANDROID_KEYSTORE);
        store.load(null);
        if (store.containsAlias(KEY_ALIAS)) {
            return ((SecretKey) store.getKey(KEY_ALIAS, null));
        }
        KeyGenerator generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, ANDROID_KEYSTORE);
        KeyGenParameterSpec spec = new KeyGenParameterSpec.Builder(
                KEY_ALIAS, KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setRandomizedEncryptionRequired(true)
                .setKeySize(256)
                .build();
        generator.init(spec);
        return generator.generateKey();
    }

    static WrappedKey wrapDek(byte[] dek) throws Exception {
        if (dek == null || dek.length != 32) throw new IllegalArgumentException("Memory DEK must be 32 bytes");
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.ENCRYPT_MODE, getOrCreateWrappingKey());
        cipher.updateAAD(WRAP_AAD);
        return new WrappedKey(cipher.doFinal(dek), cipher.getIV());
    }

    static byte[] unwrapDek(byte[] wrappedDek, byte[] iv) throws Exception {
        if (wrappedDek == null || wrappedDek.length != 48 || iv == null || iv.length != 12) {
            throw new IllegalArgumentException("Invalid wrapped Memory DEK");
        }
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.DECRYPT_MODE, getOrCreateWrappingKey(), new GCMParameterSpec(128, iv));
        cipher.updateAAD(WRAP_AAD);
        byte[] dek = cipher.doFinal(wrappedDek);
        if (dek.length != 32) {
            Arrays.fill(dek, (byte) 0);
            throw new IllegalArgumentException("Unwrapped Memory DEK has an invalid length");
        }
        return dek;
    }

    static EncryptedTranscript encryptTranscript(String wrappedDek, String wrapIv, String transcriptJson) throws Exception {
        if (transcriptJson == null || transcriptJson.length() < 2 || transcriptJson.length() > 65536) {
            throw new IllegalArgumentException("Transcript JSON must be between 2 and 65536 characters");
        }
        byte[] wrapped = decode(wrappedDek);
        byte[] wrappingIv = decode(wrapIv);
        byte[] dek = null;
        try {
            dek = unwrapDek(wrapped, wrappingIv);
            javax.crypto.spec.SecretKeySpec recordKey = new javax.crypto.spec.SecretKeySpec(dek, "AES");
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.ENCRYPT_MODE, recordKey);
            byte[] plaintext = transcriptJson.getBytes(StandardCharsets.UTF_8);
            try {
                byte[] ciphertext = cipher.doFinal(plaintext);
                return new EncryptedTranscript(encode(ciphertext), encode(cipher.getIV()));
            } finally {
                Arrays.fill(plaintext, (byte) 0);
            }
        } finally {
            Arrays.fill(wrapped, (byte) 0);
            Arrays.fill(wrappingIv, (byte) 0);
            if (dek != null) Arrays.fill(dek, (byte) 0);
        }
    }

    static final class WrappedKey {
        final byte[] ciphertext;
        final byte[] iv;
        WrappedKey(byte[] ciphertext, byte[] iv) {
            this.ciphertext = ciphertext;
            this.iv = iv;
        }
    }

    static final class EncryptedTranscript {
        final String ciphertext;
        final String iv;
        EncryptedTranscript(String ciphertext, String iv) {
            this.ciphertext = ciphertext;
            this.iv = iv;
        }
    }
}
