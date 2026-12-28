package com.hemanth.jarvis.next;

/**
 * Appends ordered Gemini Live transcription fragments without deduplication.
 * The Live API streams fragments; repeated words can be legitimate speech.
 */
final class JarvisTranscriptBuffer {
    private JarvisTranscriptBuffer() {}

    static void append(StringBuilder target, String fragment, int maxLength) {
        if (target == null) throw new IllegalArgumentException("Transcript buffer is required");
        if (maxLength < 1) throw new IllegalArgumentException("Maximum transcript length must be positive");
        if (fragment == null || fragment.isBlank()) return;
        target.append(fragment);
        if (target.length() > maxLength) target.setLength(maxLength);
    }
}
