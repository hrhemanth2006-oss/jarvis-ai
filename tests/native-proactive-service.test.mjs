import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

test("native Gemini token requests require an authenticated Gateway session", () => {
  const client = read("android-native/JarvisGeminiLiveClient.kt");
  assert.match(client, /deviceSessionTokenProvider: \(\) -> String/);
  assert.match(client, /deviceSessionTokenProvider\(\)/);
  assert.match(client, /setRequestProperty\("Authorization", "Bearer \$deviceSessionToken"\)/);
  assert.match(client, /deviceSessionToken\.length in 20\.\.4096/);
});

test("native authentication uses the existing enrolled Keystore key without replacement", () => {
  const auth = read("android-native/JarvisDeviceSessionAuthenticator.kt");
  assert.match(auth, /jarvis-agent-device-p256-v1/);
  assert.match(auth, /getKey\(KEY_ALIAS, null\)/);
  assert.match(auth, /v1\/auth\/challenge/);
  assert.match(auth, /v1\/auth\/verify/);
  assert.doesNotMatch(auth, /KeyPairGenerator|generateKeyPair|deleteEntry/);
});

test("native service contains no wake-word detector or wake-word trigger", () => {
  const service = read("android-native/JarvisProactiveFriendService.kt");
  assert.doesNotMatch(service, /KeywordSpotter|Sherpa|Hey JARVIS|wake.word|wake-word/i);
  assert.match(service, /startLiveSession\(\)/);
  assert.match(service, /FOREGROUND_SERVICE_TYPE_MICROPHONE/);
});

test("native proactive scheduling is gated by the persisted ON state", () => {
  const service = read("android-native/JarvisProactiveFriendService.kt");
  assert.match(service, /IMPORTANT_CHECK_INTERVAL_MS = 15 \* 60 \* 1000L/);
  assert.match(service, /IDLE_CONVERSATION_INTERVAL_MS = 60 \* 60 \* 1000L/);
  assert.match(service, /if \(!preferences\.getBoolean\("enabled", false\)\)/);
  assert.match(service, /putBoolean\("enabled", false\)/);
  assert.match(service, /last_user_activity_at/);
  assert.match(service, /last_important_check_at/);
  assert.match(service, /stopLiveSession \{/);
  assert.match(service, /broadcastStatus\("stopped"\)/);
});

test("native plugin requires microphone permission and exposes an explicit stop action", () => {
  const plugin = read("android-native/JarvisProactiveFriendPlugin.java");
  assert.match(plugin, /requestPermissionForAlias\("microphone"/);
  assert.match(plugin, /ContextCompat\.startForegroundService/);
  assert.match(plugin, /JarvisProactiveFriendService\.ACTION_STOP/);
  assert.match(plugin, /putBoolean\("enabled", false\)/);
});

test("Android build packages and declares the microphone foreground service", () => {
  const workflow = read(".github/workflows/android-apk.yml");
  assert.match(workflow, /FOREGROUND_SERVICE_MICROPHONE/);
  assert.match(workflow, /android:foregroundServiceType="microphone"/);
  assert.match(workflow, /cp android-native\/JarvisProactiveFriendService\.kt/);
  assert.match(workflow, /cp android-native\/JarvisDeviceSessionAuthenticator\.kt/);
  assert.match(workflow, /cp android-native\/JarvisProactiveFriendPlugin\.java/);
  assert.match(workflow, /kotlin-gradle-plugin/);
  assert.match(workflow, /com\.squareup\.okhttp3:okhttp/);
});

test("native Friend Mode sends one welcome only after Gemini Live is ready", () => {
  const service = read("android-native/JarvisProactiveFriendService.kt");
  assert.match(service, /if \(!hasGreetedInLiveSession\)/);
  assert.match(service, /setLiveStatus\("live_ready"/);
  assert.match(service, /liveClient\?\.sendText\(/);
  assert.match(service, /invite the user to speak/);
});
