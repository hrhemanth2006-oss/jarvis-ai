package com.hemanth.jarvis.next;

import android.content.Context;
import android.util.Log;
import org.json.JSONObject;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.UUID;

/** Process-memory-only bridge for encrypted voice transcripts. Never writes session material or plaintext to disk. */
final class JarvisMemorySession {
    private static final String TAG = "JarvisMemorySession";
    private static final String SAVE_URL = "https://jarvis-ai-brain.hrhemanth2507.workers.dev/memory/items/save";
    private static String vaultId;
    private static String bearerToken;
    private static String wrappedDek;
    private static String wrapIv;
    private static String turnId;
    private static String startedAt;
    private static final StringBuilder userText = new StringBuilder();
    private static final StringBuilder assistantText = new StringBuilder();
    private static long epoch;
    private static HttpURLConnection activeConnection;

    private JarvisMemorySession() {}

    static synchronized void set(String id, String token, String wrapped, String iv) {
        if (id == null || !id.matches("[a-f0-9]{64}") ||
            token == null || !token.matches("[a-f0-9]{64}") ||
            wrapped == null || wrapped.length() < 40 || wrapped.length() > 256 ||
            iv == null || iv.length() < 12 || iv.length() > 32) {
            throw new IllegalArgumentException("Invalid native Memory session");
        }
        epoch++;
        clearLocked();
        disconnectActiveLocked();
        vaultId = id;
        bearerToken = token;
        wrappedDek = wrapped;
        wrapIv = iv;
    }

    static synchronized void clear() {
        epoch++;
        clearLocked();
        disconnectActiveLocked();
    }

    private static void disconnectActiveLocked() {
        if (activeConnection != null) {
            activeConnection.disconnect();
            activeConnection = null;
        }
    }

    private static void clearLocked() {
        vaultId = null;
        bearerToken = null;
        wrappedDek = null;
        wrapIv = null;
        turnId = null;
        startedAt = null;
        userText.setLength(0);
        assistantText.setLength(0);
    }

    static synchronized boolean isUnlocked() {
        return vaultId != null && bearerToken != null && wrappedDek != null && wrapIv != null;
    }

    static synchronized void append(String role, String value) {
        if (!isUnlocked() || value == null || value.trim().isEmpty()) return;
        if (!"user".equals(role) && !"assistant".equals(role)) return;
        if (turnId == null) {
            turnId = "native-voice-" + UUID.randomUUID();
            startedAt = java.time.Instant.now().toString();
        }
        StringBuilder target = "user".equals(role) ? userText : assistantText;
        String next = redact(value.trim());
        if (next.isEmpty()) return;
        String current = target.toString();
        if (current.equals(next) || current.endsWith(next)) return;
        if (next.startsWith(current) && !current.isEmpty()) {
            target.setLength(0);
            target.append(next);
            return;
        }
        int overlap = Math.min(current.length(), next.length());
        while (overlap > 0 && !current.regionMatches(current.length() - overlap, next, 0, overlap)) {
            overlap--;
        }
        String addition = next.substring(overlap);
        if (!addition.isEmpty()) {
            target.append(target.length() == 0 || overlap > 0 ? "" : " ").append(addition);
        }
        if (target.length() > 12000) target.setLength(12000);
    }

    private static String redact(String value) {
        return value
            .replaceAll("(?i)-----BEGIN (RSA |EC |OPENSSH )?PRIVATE KEY-----[\\s\\S]*?-----END (RSA |EC |OPENSSH )?PRIVATE KEY-----", "[PRIVATE KEY REDACTED]")
            .replaceAll("(?i)\\bBearer\\s+[A-Za-z0-9._~+/-]+=*", "Bearer [REDACTED]")
            .replaceAll("(?i)\\b(password|passcode|pin|recovery\\s*code|api[_ -]?key|secret\\s*key|access\\s*token|otp|cvv)\\b\\s*(?:is|:|=)\\s*([^\\s,;]+)", "$1: [REDACTED]")
            .replaceAll("\\b(?:AIza[0-9A-Za-z_-]{20,}|sk-[A-Za-z0-9_-]{20,}|gh[pousr]_[A-Za-z0-9_]{20,})\\b", "[API KEY REDACTED]");
    }

    static void flush(Context context) {
        final String id, token, wrapped, iv, turn, started, user, assistant;
        final long capturedEpoch;
        synchronized (JarvisMemorySession.class) {
            if (!isUnlocked() || (userText.length() == 0 && assistantText.length() == 0)) return;
            id = vaultId; token = bearerToken; wrapped = wrappedDek; iv = wrapIv;
            turn = turnId; started = startedAt; user = userText.toString(); assistant = assistantText.toString();
            capturedEpoch = epoch;
            turnId = null; startedAt = null; userText.setLength(0); assistantText.setLength(0);
        }
        Thread upload = new Thread(() -> {
            HttpURLConnection connection = null;
            try {
                String content = (user.isEmpty() ? "" : "YOU: " + user) +
                    (user.isEmpty() || assistant.isEmpty() ? "" : "\n") +
                    (assistant.isEmpty() ? "" : "JARVIS: " + assistant);
                if (content.isEmpty()) return;
                String created = started == null ? java.time.Instant.now().toString() : started;
                JSONObject record = new JSONObject();
                record.put("title", "Voice conversation · " + created);
                record.put("content", content);
                record.put("category", "episodic");
                record.put("record_type", "conversation");
                record.put("source", "voice");
                record.put("turn_id", turn);
                record.put("started_at", created);
                record.put("saved_at", java.time.Instant.now().toString());
                record.put("transcript_only", true);
                JarvisVaultCrypto.EncryptedTranscript encrypted =
                    JarvisVaultCrypto.encryptTranscript(wrapped, iv, record.toString());
                synchronized (JarvisMemorySession.class) {
                    if (epoch != capturedEpoch || !id.equals(vaultId) || !token.equals(bearerToken)) return;
                    connection = (HttpURLConnection) new URL(SAVE_URL).openConnection();
                    activeConnection = connection;
                    if (epoch != capturedEpoch || !id.equals(vaultId) || !token.equals(bearerToken)) {
                        connection.disconnect();
                        if (activeConnection == connection) activeConnection = null;
                        return;
                    }
                }
                connection.setRequestMethod("POST");
                connection.setConnectTimeout(8000);
                connection.setReadTimeout(10000);
                connection.setDoOutput(true);
                connection.setRequestProperty("Content-Type", "application/json");
                connection.setRequestProperty("Authorization", "Bearer " + token);
                JSONObject payload = new JSONObject();
                payload.put("encrypted_payload", encrypted.ciphertext);
                payload.put("iv", encrypted.iv);
                byte[] body = payload.toString().getBytes(StandardCharsets.UTF_8);
                try (OutputStream output = connection.getOutputStream()) { output.write(body); }
                finally { java.util.Arrays.fill(body, (byte) 0); }
                int status = connection.getResponseCode();
                if (status < 200 || status >= 300) {
                    Log.w(TAG, "Encrypted transcript upload rejected with HTTP " + status);
                } else {
                    Log.i(TAG, "Encrypted voice transcript saved");
                }
            } catch (Exception error) {
                Log.w(TAG, "Encrypted voice transcript was not saved: " + error.getClass().getSimpleName());
            } finally {
                synchronized (JarvisMemorySession.class) {
                    if (activeConnection == connection) activeConnection = null;
                }
                if (connection != null) connection.disconnect();
            }
        }, "JarvisEncryptedTranscriptUpload");
        upload.setDaemon(true);
        upload.start();
    }
}
