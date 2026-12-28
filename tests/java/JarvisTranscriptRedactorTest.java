package com.hemanth.jarvis.next;

/** 24 executable regression cases for transcript credential redaction. */
public final class JarvisTranscriptRedactorTest {
    private JarvisTranscriptRedactorTest() {}

    public static void main(String[] args) {
        String[][] cases = {
            {"password label", "password: hunter2", "hunter2"},
            {"password natural phrase", "my password is hunter2 please help", "hunter2"},
            {"passcode", "passcode=839201", "839201"},
            {"pin", "PIN: 4829", "4829"},
            {"lowercase pin", "pin=7351", "7351"},
            {"recovery code", "recovery code: alpha-beta-123", "alpha-beta-123"},
            {"recoverycode", "recoverycode is rescue-phrase", "rescue-phrase"},
            {"API key words", "api key: private-value", "private-value"},
            {"API underscore", "api_key=private-value", "private-value"},
            {"API hyphen", "api-key: private-value", "private-value"},
            {"secret key", "secret key is hidden-value", "hidden-value"},
            {"access token", "access token: bearer-value", "bearer-value"},
            {"OTP", "OTP=492031", "492031"},
            {"CVV", "cvv: 392", "392"},
            {"Bearer authorization", "Authorization Bearer abc.def-123_xyz", "abc.def-123_xyz"},
            {"Bearer case insensitive", "bearer QWxwaGFCZXRhMTIz", "QWxwaGFCZXRhMTIz"},
            {"generic private key", "-----BEGIN PRIVATE KEY-----\\nabc123\\n-----END PRIVATE KEY-----", "abc123"},
            {"RSA private key", "-----BEGIN RSA PRIVATE KEY-----\\nabc123\\n-----END RSA PRIVATE KEY-----", "abc123"},
            {"EC private key", "-----BEGIN EC PRIVATE KEY-----\\nabc123\\n-----END EC PRIVATE KEY-----", "abc123"},
            {"OpenSSH private key", "-----BEGIN OPENSSH PRIVATE KEY-----\\nabc123\\n-----END OPENSSH PRIVATE KEY-----", "abc123"},
            {"Google API key", "AIzaSyA1234567890abcdefghijklmnop", "AIzaSyA1234567890abcdefghijklmnop"},
            {"Stripe live key", "sk_live_1234567890abcdefghijkl", "sk_live_1234567890abcdefghijkl"},
            {"GitHub token", "ghp_1234567890abcdefghijklmnopqrstuv", "ghp_1234567890abcdefghijklmnopqrstuv"},
            {"AWS access key", "AKIA1234567890ABCDEF", "AKIA1234567890ABCDEF"}
        };
        int passed = 0;
        for (String[] test : cases) {
            String actual = JarvisTranscriptRedactor.redact(test[1]);
            if (actual.contains(test[2])) {
                throw new AssertionError(test[0] + ": secret was not redacted: " + actual);
            }
            passed++;
        }
        if (JarvisTranscriptRedactor.redact(null) != null) {
            throw new AssertionError("null input must remain null");
        }
        if (!"".equals(JarvisTranscriptRedactor.redact(""))) {
            throw new AssertionError("empty input must remain empty");
        }
        System.out.println("JarvisTranscriptRedactorTest: " + passed + "/24 passed");
    }
}
