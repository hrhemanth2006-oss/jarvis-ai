package com.hemanth.jarvis.next;

import java.util.regex.Pattern;

/** Conservative transcript redaction for common credentials before Memory encryption. */
final class JarvisTranscriptRedactor {
    private static final Pattern PRIVATE_KEY = Pattern.compile(
        "-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----[\\s\\S]*?-----END (?:RSA |EC |OPENSSH )?PRIVATE KEY-----",
        Pattern.CASE_INSENSITIVE
    );
    private static final Pattern BEARER = Pattern.compile(
        "\\bBearer\\s+[A-Za-z0-9._~+/-]+=*", Pattern.CASE_INSENSITIVE
    );
    private static final Pattern LABELLED_SECRET = Pattern.compile(
        "\\b(password|passcode|pin|recovery\\s*code|api[_ -]?key|secret\\s*key|access\\s*token|otp|cvv)\\b\\s*(?:is|:|=)\\s*([^\\r\\n,;]+)",
        Pattern.CASE_INSENSITIVE
    );
    private static final Pattern PROVIDER_KEY = Pattern.compile(
        "\\b(?:AIza[0-9A-Za-z_-]{20,}|sk_(?:live|test)_[A-Za-z0-9_-]{12,}|sk-(?:live|test)-[A-Za-z0-9_-]{12,}|sk-[A-Za-z0-9_-]{20,}|gh[pousr]_[A-Za-z0-9_]{20,}|AKIA[0-9A-Z]{16})\\b"
    );

    private JarvisTranscriptRedactor() {}

    static String redact(String value) {
        if (value == null || value.isEmpty()) return value;
        String result = PRIVATE_KEY.matcher(value).replaceAll("[PRIVATE KEY REDACTED]");
        result = BEARER.matcher(result).replaceAll("Bearer [REDACTED]");
        result = LABELLED_SECRET.matcher(result).replaceAll("$1: [REDACTED]");
        return PROVIDER_KEY.matcher(result).replaceAll("[API KEY REDACTED]");
    }
}
