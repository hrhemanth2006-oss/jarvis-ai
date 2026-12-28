package com.hemanth.jarvis.next;

/** Executable JVM regression tests for the production transcript buffer. */
public final class JarvisTranscriptBufferTest {
    private JarvisTranscriptBufferTest() {}

    public static void main(String[] args) {
        preservesLegitimateRepeatedPhrase();
        preservesRepeatedWordAcrossFragments();
        joinsFragmentsExactlyAsDelivered();
        ignoresNullAndWhitespaceOnlyFragments();
        enforcesMaximumLength();
        System.out.println("JarvisTranscriptBufferTest: 5/5 passed");
    }

    private static void preservesLegitimateRepeatedPhrase() {
        StringBuilder actual = new StringBuilder();
        JarvisTranscriptBuffer.append(actual, "I am ready. ", 12000);
        JarvisTranscriptBuffer.append(actual, "I am ready.", 12000);
        equal("I am ready. I am ready.", actual.toString(), "repeated phrase");
    }

    private static void preservesRepeatedWordAcrossFragments() {
        StringBuilder actual = new StringBuilder();
        JarvisTranscriptBuffer.append(actual, "very ", 12000);
        JarvisTranscriptBuffer.append(actual, "very ", 12000);
        JarvisTranscriptBuffer.append(actual, "important", 12000);
        equal("very very important", actual.toString(), "repeated word");
    }

    private static void joinsFragmentsExactlyAsDelivered() {
        StringBuilder actual = new StringBuilder();
        JarvisTranscriptBuffer.append(actual, "Good ", 12000);
        JarvisTranscriptBuffer.append(actual, "morning.", 12000);
        equal("Good morning.", actual.toString(), "fragment spacing");
    }

    private static void ignoresNullAndWhitespaceOnlyFragments() {
        StringBuilder actual = new StringBuilder();
        JarvisTranscriptBuffer.append(actual, null, 12000);
        JarvisTranscriptBuffer.append(actual, "  \n ", 12000);
        JarvisTranscriptBuffer.append(actual, "kept", 12000);
        equal("kept", actual.toString(), "empty fragments");
    }

    private static void enforcesMaximumLength() {
        StringBuilder actual = new StringBuilder("1234");
        JarvisTranscriptBuffer.append(actual, "56789", 6);
        equal("123456", actual.toString(), "maximum length");
    }

    private static void equal(String expected, String actual, String label) {
        if (!expected.equals(actual)) {
            throw new AssertionError(label + ": expected <" + expected + "> but was <" + actual + ">");
        }
    }
}
