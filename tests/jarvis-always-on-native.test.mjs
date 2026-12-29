import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
const workflow = readFileSync(new URL("../.github/workflows/android-apk.yml", import.meta.url), "utf8");
const service = readFileSync(new URL("../android-native/JarvisWakeWordService.kt", import.meta.url), "utf8");
const plugin = readFileSync(new URL("../android-native/JarvisAlwaysOnPlugin.java", import.meta.url), "utf8");
const vaultCrypto = readFileSync(new URL("../android-native/JarvisVaultCrypto.java", import.meta.url), "utf8");
const vaultPlugin = readFileSync(new URL("../android-native/JarvisVaultBridgePlugin.java", import.meta.url), "utf8");
const bridge = readFileSync(new URL("../jarvis-always-on.js", import.meta.url), "utf8");
const liveClient = readFileSync(new URL("../android-native/JarvisGeminiLiveClient.kt", import.meta.url), "utf8");
const memorySession = readFileSync(new URL("../android-native/JarvisMemorySession.java", import.meta.url), "utf8");

test("browser SpeechRecognition wake-word fallback is removed", () => {
  assert.doesNotMatch(html, /SpeechRecognition|webkitSpeechRecognition|wakeRecognition/);
});

test("one native Hey JARVIS control replaces the old wake control", () => {
  assert.match(html, /id="wake">HEY JARVIS: OFF</);
  assert.doesNotMatch(html, /id="friendMode"|friendModeButton|toggleFriendMode/);
});

test("Friend Mode is fixed ON rather than independently toggleable", () => {
  assert.match(html, /const friendModeEnabled = true;/);
  assert.doesNotMatch(html, /let friendModeEnabled|friendModeButton/);
});

test("native plugin bridge is bundled into generated Capacitor web assets", () => {
  assert.match(workflow, /jarvis-always-on\.js/);
  assert.match(workflow, /jarvis-always-on\.bundle\.js/);
  assert.match(bridge, /registerPlugin\("JarvisAlwaysOn"\)/);
});

test("wake detector uses sherpa-onnx with the English Hey JARVIS keyword", () => {
  assert.match(service, /KeywordSpotterConfig/);
  assert.match(service, /createStream\(\)/);
  assert.doesNotMatch(service, /createStream\(KEYWORD\)|private const val KEYWORD/);
  assert.match(workflow, /printf 'HEY JARVIS\\n' > "\$MODEL_DIR\/keywords_raw\.txt"/);
  assert.match(workflow, /sherpa-onnx-cli text2token[\s\S]*--tokens-type bpe[\s\S]*--bpe-model/);
  assert.match(workflow, /test -s "\$MODEL_DIR\/keywords\.txt"/);
  assert.match(service, /SAMPLE_RATE = 16000/);
});

test("wake detector captures mono PCM and resets the stream after a match", () => {
  assert.match(service, /CHANNEL_IN_MONO/);
  assert.match(service, /ENCODING_PCM_16BIT/);
  assert.match(service, /kws\.reset\(kwsStream\)/);
});

test("microphone use is a declared foreground service with a visible stop action", () => {
  assert.match(workflow, /FOREGROUND_SERVICE_MICROPHONE/);
  assert.match(workflow, /android.permission.WAKE_LOCK/);
  assert.match(workflow, /foregroundServiceType="microphone"/);
  assert.match(service, /setOngoing\(true\)/);
  assert.match(service, /addAction\(android\.R\.drawable\.ic_media_pause, "Turn off"/);
});

test("microphone permission or device revocation errors stop listening and clear enabled state", () => {
  assert.match(service, /if \(count < 0\)[\s\S]*AudioRecord\.read failed with code/);
  const destroy = service.slice(service.indexOf("override fun onDestroy"), service.indexOf("override fun onBind"));
  assert.match(destroy, /putBoolean\("enabled", false\)/);
  assert.match(destroy, /savedStatus != "error"/);
});

test("native wake startup errors are surfaced in the UI instead of being mislabeled as microphone failures", () => {
  assert.match(service, /recordServiceError\("Wake-word startup failed", error\)/);
  assert.match(service, /putString\("error_message", reason\)/);
  assert.match(plugin, /result\.put\("errorMessage", errorMessage\)/);
  assert.match(plugin, /putString\("error_message", ""\)/);
  assert.match(html, /state\.errorMessage/);
  assert.doesNotMatch(html, /setStatus\("WAKE SERVICE ERROR · CHECK MICROPHONE"\)/);
});

test("wake-word service is intentionally non-sticky and does not claim automatic background restart", () => {
  assert.match(service, /return START_NOT_STICKY/);
  assert.doesNotMatch(service, /return START_STICKY/);
});

test("native bridge publishes starting state before Android schedules the foreground service", () => {
  const start = plugin.slice(plugin.indexOf("private void startService"), plugin.indexOf("@PluginMethod", plugin.indexOf("private void startService")));
  assert.match(start, /putString\("status", "starting"\)[\s\S]*putBoolean\("enabled", true\)/);
  assert.ok(start.indexOf("putString") < start.indexOf("startForegroundService"));
  assert.match(start, /catch \(RuntimeException error\)[\s\S]*putString\("status", "error"\)[\s\S]*putBoolean\("enabled", false\)/);
});

test("native bridge requests microphone permission before starting the service", () => {
  assert.match(plugin, /requestPermissionForAlias\("microphone"/);
  assert.match(plugin, /@PermissionCallback/);
  assert.match(plugin, /startForegroundService/);
});

test("wake handoff is persisted and checked when the app becomes visible", () => {
  assert.match(service, /putString\("status", "live_connecting"\)/);
  assert.match(plugin, /getStatus/);
  assert.match(plugin, /clearWakeDetected/);
  assert.match(html, /visibilitychange/);
  assert.match(html, /checkNativeWakeHandoff/);
});

test("clearing a wake event preserves Always-On enabled state during Gemini handoff", () => {
  const clear = plugin.slice(plugin.indexOf("public void clearWakeDetected"), plugin.indexOf("@PluginMethod", plugin.indexOf("public void clearWakeDetected") + 1));
  assert.match(clear, /putString\("status", "handoff"\)/);
  assert.match(clear, /putBoolean\("enabled", true\)/);
  assert.match(clear, /remove\("keyword"\)/);
  assert.doesNotMatch(clear, /putBoolean\("enabled", false\)/);
  assert.match(html, /state\.status==="wake_detected"[\s\S]*clearWakeDetected\(\)[\s\S]*startLive\(\)/);
});

test("native foreground service survives wake detection and releases its detector microphone", () => {
  assert.match(service, /updateNotification\("Wake detected · Connecting to Gemini Live"\)/);
  assert.match(service, /finally\s*\{\s*synchronized\(lifecycleLock\) \{ releaseDetectorResources\(\) \}\s*if \(liveRequested && !liveClosed\.get\(\)\) startLiveSession\(\)/);
  const wakeHandler = service.slice(service.indexOf("private fun onWakeDetected"), service.indexOf("private fun startLiveSession"));
  assert.doesNotMatch(wakeHandler, /stopSelf\(\)/);
  assert.match(service, /startLiveSession\(\)/);
  assert.doesNotMatch(html.slice(html.indexOf("async function startLive"), html.indexOf("function stopLive")), /JarvisAlwaysOn\.stop/);
});

test("unexpected native service stop is recovered while Always-On remains enabled", () => {
  assert.match(html, /state\.status==="stopped"&&state\.enabled&&wakeEnabled/);
});

test("APK build is manual-only; source pushes do not trigger a rebuild", () => {
  assert.match(workflow, /workflow_dispatch:/);
  assert.doesNotMatch(workflow, /^\s+push:/m);
});

test("English model and pinned sherpa-onnx dependency are installed by the build workflow", () => {
  assert.match(workflow, /sherpa-onnx-kws-zipformer-gigaspeech-3\.3M-2024-01-01/);
  assert.match(workflow, /com\.github\.k2-fsa\.sherpa-onnx:sherpa-onnx:v1\.13\.5/);
  assert.match(workflow, /python3 -m pip install[\s\S]*sherpa-onnx==1\.13\.5/);
  assert.match(workflow, /sherpa-onnx==1\.13\.5[\s\S]*sentencepiece pypinyin/);
  assert.match(workflow, /import sentencepiece, pypinyin, sherpa_onnx/);
  assert.match(workflow, /sherpa-onnx-cli text2token/);
});

test("service shutdown performs one running-state transition and joins before native cleanup", () => {
  const destroy = service.slice(service.indexOf("override fun onDestroy()"));
  assert.equal((destroy.match(/running = false/g) || []).length, 1);
  assert.match(destroy, /worker\?\.join\(2000\)/);
  assert.match(destroy, /worker\?\.isAlive != true/);
  assert.match(destroy, /synchronized\(lifecycleLock\) \{ releaseDetectorResources\(\) \}/);
});

test("wake detector startup rolls back partial native resources after initialization failure", () => {
  const startCommand = service.slice(service.indexOf("override fun onStartCommand"), service.indexOf("private fun startForegroundCompat"));
  const detector = service.slice(service.indexOf("private fun startDetector"), service.indexOf("private fun processAudio"));
  assert.match(startCommand, /running = false[\s\S]*worker\?\.interrupt\(\)[\s\S]*releaseDetectorResources\(\)[\s\S]*stopSelf\(\)/);
  assert.match(detector, /audioRecord = recorder[\s\S]*check\(recorder\.state/);
  assert.match(detector, /spotter = KeywordSpotter/);
  assert.match(detector, /stream = requireNotNull\(spotter\)\.createStream/);
});

test("detector cleanup releases recorder, KWS stream, spotter, and partial wake lock", () => {
  const cleanup = service.slice(service.indexOf("private fun releaseDetectorResources"), service.indexOf("private fun onWakeDetected"));
  assert.match(cleanup, /recorder\?\.release\(\)/);
  assert.match(cleanup, /stream\?\.release\(\)/);
  assert.match(cleanup, /spotter\?\.release\(\)/);
  assert.match(cleanup, /wakeLock\?\.let[\s\S]*it\.release\(\)/);
});

test("native Memory DEK wrapping uses an Android Keystore AES-256-GCM key", () => {
  assert.match(vaultCrypto, /KeyStore\.getInstance\(ANDROID_KEYSTORE\)/);
  assert.match(vaultCrypto, /setKeySize\(256\)/);
  assert.match(vaultCrypto, /AES\/GCM\/NoPadding/);
  assert.match(vaultCrypto, /JARVIS-DEK-WRAP-v1/);
  assert.match(vaultCrypto, /dek\.length != 32/);
  assert.match(vaultCrypto, /Arrays\.fill\(dek, \(byte\) 0\)/);
});

test("native transcript encryption preserves the existing Memory Power AES-GCM payload format", () => {
  assert.match(vaultCrypto, /static EncryptedTranscript encryptTranscript/);
  assert.match(vaultCrypto, /cipher\.doFinal\(plaintext\)/);
  assert.doesNotMatch(vaultCrypto, /updateAAD\(TRANSCRIPT_AAD\)/);
  assert.match(vaultPlugin, /put\("encrypted_payload", encrypted\.ciphertext\)/);
  assert.match(vaultPlugin, /put\("iv", encrypted\.iv\)/);
  assert.doesNotMatch(vaultPlugin, /put\("encryption"/);
});

test("native transcript encryption clears temporary wrapped-key and plaintext buffers", () => {
  assert.match(vaultCrypto, /Arrays\.fill\(wrapped, \(byte\) 0\)/);
  assert.match(vaultCrypto, /Arrays\.fill\(wrappingIv, \(byte\) 0\)/);
  assert.match(vaultCrypto, /Arrays\.fill\(plaintext, \(byte\) 0\)/);
  assert.match(vaultCrypto, /if \(dek != null\) Arrays\.fill\(dek, \(byte\) 0\)/);
});

test("Memory Power uses the native Keystore bridge in Android and clears key references on vault lock", () => {
  assert.match(bridge, /registerPlugin\("JarvisVaultBridge"\)/);
  assert.match(workflow, /JarvisVaultCrypto\.java/);
  assert.match(workflow, /JarvisVaultBridgePlugin\.java/);
  assert.match(workflow, /registerPlugin\(JarvisVaultBridgePlugin\.class\)/);
  assert.match(html, /JarvisVaultBridge\.wrapDek\(\{dek:b64u\(activeDek\)\}\)/);
  assert.match(html, /JarvisVaultBridge\.encryptTranscript\(/);
  assert.match(html, /if\(activeDek\)activeDek\.fill\(0\)/);
  assert.match(html, /if\(saveDek\)saveDek\.fill\(0\)/);
});

test("native wake detection does not persist raw microphone PCM", () => {
  assert.doesNotMatch(service, /FileOutputStream|MediaStore|writeBytes|\.wav/);
  assert.match(html, /jarvisSaveConversationTurn/);
});


test("native Gemini Live transport obtains a short-lived token only from the HTTPS Worker", () => {
  assert.match(liveClient, /URL\(workerBaseUrl\.trimEnd/);
  assert.ok(liveClient.includes(`+ "/token"`));
  assert.match(liveClient, /base\.protocol == "https"/);
  assert.match(liveClient, /auth_tokens\//);
  assert.match(liveClient, /LIVE_MODEL/);
  assert.doesNotMatch(liveClient, /GEMINI_API_KEY|AIza[0-9A-Za-z_-]{20,}/);
});

test("native Gemini Live uses the constrained ephemeral-token WebSocket endpoint", () => {
  assert.match(liveClient, /BidiGenerateContentConstrained/);
  assert.match(liveClient, /addQueryParameter\("access_token", token\)/);
  assert.match(liveClient, /google\.ai\.generativelanguage\.v1alpha/);
  assert.doesNotMatch(liveClient, /Log\.[divew]\([^\n]*(token|access_token)/i);
});

test("native Gemini Live setup pins Orus and enables transcript events", () => {
  assert.match(liveClient, /models\/gemini-3\.8-live/);
  assert.match(liveClient, /voiceName", "Orus"/);
  assert.match(liveClient, /inputAudioTranscription/);
  assert.match(liveClient, /outputAudioTranscription/);
  assert.match(liveClient, /FRIEND MODE/);
});

test("native Gemini Live gates audio until setupComplete and sends 16 kHz PCM", () => {
  assert.match(liveClient, /setupReady\.set\(true\)/);
  assert.match(liveClient, /if \(closed\.get\(\) \|\| !setupReady\.get\(\)/);
  assert.match(liveClient, /audio\/pcm;rate=16000/);
  assert.match(liveClient, /MAX_AUDIO_CHUNK_BYTES/);
  assert.match(liveClient, /audioStreamEnd/);
});

test("native Gemini Live setup errors are surfaced instead of silently ignored", () => {
  assert.match(liveClient, /message\.has\("error"\) \|\| message\.has\("setupError"\)/);
  assert.match(liveClient, /Gemini Live setup rejected:/);
  assert.match(liveClient, /serverErrorDetail\(message\)/);
  assert.match(liveClient, /response\?\.code/);
});

test("native Gemini Live setup handshake has a bounded timeout and cancels it on success or shutdown", () => {
  assert.match(liveClient, /SETUP_TIMEOUT_SECONDS = 20L/);
  assert.match(liveClient, /timeoutExecutor\.schedule/);
  assert.match(liveClient, /setupComplete/);
  assert.match(liveClient, /setupTimeout\?\.cancel\(false\)/);
  assert.match(liveClient, /setup timed out waiting for setupComplete/);
  assert.match(liveClient, /timeoutExecutor\.shutdownNow\(\)/);
});

test("native Gemini Live parses output PCM, transcripts and interruption events without persisting audio", () => {
  assert.match(liveClient, /serverContent/);
  assert.match(liveClient, /inputTranscription/);
  assert.match(liveClient, /outputTranscription/);
  assert.match(liveClient, /message\.optJSONObject\("inputTranscription"\)/);
  assert.match(liveClient, /message\.optJSONObject\("outputTranscription"\)/);
  assert.match(liveClient, /onInterrupted/);
  assert.match(liveClient, /onAudio\(pcm, rate\)/);
  assert.match(liveClient, /pcm\.fill\(0\)/);
  assert.doesNotMatch(liveClient, /FileOutputStream|MediaStore|\.wav|writeBytes/);
});

test("native Gemini Live shutdown cancels sockets and executor work", () => {
  assert.match(liveClient, /closed\.compareAndSet\(false, true\)/);
  assert.match(liveClient, /socket\?\.close\(1000/);
  assert.match(liveClient, /executor\.shutdownNow\(\)/);
  assert.match(liveClient, /http\.dispatcher\.cancelAll\(\)/);
});

test("Android APK workflow includes the native Gemini Live transport and pinned OkHttp", () => {
  assert.match(workflow, /JarvisGeminiLiveClient\.kt/);
  assert.match(workflow, /com\.squareup\.okhttp3:okhttp:4\.12\.0/);
});

test("wake detection transitions the same microphone foreground service into native Gemini Live", () => {
  assert.match(service, /if \(liveRequested && !liveClosed\.get\(\)\) startLiveSession\(\)/);
  assert.match(service, /AudioRecord\(MediaRecorder\.AudioSource\.VOICE_RECOGNITION/);
  assert.match(service, /AudioTrack\.Builder\(\)/);
  assert.match(service, /LIVE_OUTPUT_RATE = 24000/);
  assert.match(service, /sendAudio\(pcm\)/);
  assert.match(service, /liveClient\?\.sendText\(/);
});

test("a healthy Gemini Live reconnect resets the consecutive retry budget", () => {
  const start = service.slice(service.indexOf("private fun startLiveSession"), service.indexOf("private fun scheduleLiveReconnect"));
  assert.match(start, /override fun onReady\(\)\s*\{\s*if \(!isCurrentLiveSession\(sessionEpoch\)\) return\s*\/\/ Count consecutive failures[\s\S]*reconnectAttempts = 0/);
  assert.match(service, /if \(reconnectAttempts >= MAX_LIVE_RECONNECT_ATTEMPTS\)/);
});

test("Gemini Live retry scheduling is single-flight and stops after the session closes", () => {
  const retry = service.slice(service.indexOf("private fun scheduleLiveReconnect"), service.indexOf("private fun setLiveStatus"));
  assert.match(retry, /!reconnectScheduled\.compareAndSet\(false, true\)/);
  assert.match(retry, /if \(sessionEpoch != liveSessionEpoch\.get\(\) \|\| !liveRunning \|\| liveClosed\.get\(\)\) return@postDelayed/);
  assert.match(service, /reconnectHandler\.removeCallbacksAndMessages\(null\)/);
});

test("Gemini Live initialization publishes recorder and track before later failure points so catch cleanup owns them", () => {
  const start = service.slice(service.indexOf("private fun startLiveSession"), service.indexOf("private fun scheduleLiveReconnect"));
  assert.match(start, /liveRecorder = recorder[\s\S]*check\(recorder\.state/);
  assert.match(start, /liveTrack = track[\s\S]*check\(track\.state/);
  assert.doesNotMatch(start, /check\(track\.state[\s\S]*liveTrack = track/);
});

test("native Gemini Live releases microphone, speaker, WebSocket, playback executor and wake lock", () => {
  const stop = service.slice(service.indexOf("private fun stopLiveSession"), service.indexOf("private fun broadcastStatus"));
  assert.match(stop, /recorder\?\.stop\(\)/);
  assert.match(stop, /client\?\.close\(\)/);
  assert.match(stop, /track\?\.release\(\)/);
  assert.match(stop, /recorder\?\.release\(\)/);
  assert.match(stop, /executor\.shutdownNow\(\)/);
  assert.match(stop, /lock\?\.let[\s\S]*it\.release\(\)/);
});

test("Gemini Live microphone resources are not released until the capture worker exits", () => {
  const stop = service.slice(service.indexOf("private fun stopLiveSession"), service.indexOf("private fun broadcastStatus"));
  assert.match(stop, /teardownWorker\?\.interrupt\(\)/);
  assert.match(stop, /while \(teardownWorker\.isAlive\)[\s\S]*teardownWorker\.join\(\)/);
  assert.ok(stop.indexOf("teardownWorker.join()") < stop.indexOf("recorder?.release()"));
  assert.match(stop, /liveTeardownInProgress = true/);
  assert.match(stop, /liveTeardownInProgress = false/);
});

test("local wake-word fallback waits for completed Gemini teardown and respects service destruction", () => {
  const fallback = service.slice(service.indexOf("private fun resumeWakeWordAfterLiveFailure"), service.indexOf("private fun scheduleLiveReconnect"));
  assert.match(fallback, /stopLiveSession \{[\s\S]*serviceDestroyed\.get\(\)[\s\S]*startDetector\(\)/);
  assert.match(service, /liveTeardownInProgress \|\| serviceDestroyed\.get\(\)/);
  assert.match(service, /if \(liveTeardownInProgress\) return/);
});

test("native Gemini Live forwards transcript events without writing audio or plaintext transcripts to disk", () => {
  assert.match(service, /GEMINI_LIVE_EVENT/);
  assert.match(service, /sendLiveEvent\("input_transcript"/);
  assert.match(service, /sendLiveEvent\("output_transcript"/);
  assert.doesNotMatch(service, /FileOutputStream|MediaStore|writeBytes|\.wav|FileWriter/);
});

test("native voice controls support quiet, resume and off commands", () => {
  assert.match(service, /command\.contains\("ಸುಮ್ಮನಿರು"\)/);
  assert.match(service, /command\.contains\("ಮತ್ತೆ ಮಾತನಾಡು"\)/);
  assert.match(service, /command\.contains\("jarvis off"\)/);
  assert.match(service, /liveMuted/);
});

test("Capacitor forwards native transcript broadcasts to the WebView listener", () => {
  assert.match(plugin, /GEMINI_LIVE_EVENT/);
  assert.match(plugin, /notifyListeners\("liveEvent", payload\)/);
  assert.match(bridge, /addListener\("liveEvent"/);
  assert.match(html, /jarvis-native-live-event/);
  assert.match(html, /collectLiveTranscript\("user",value\)/);
  assert.match(html, /collectLiveTranscript\("assistant",value\)/);
});

test("native transcript save path only accepts events while native session is active", () => {
  assert.match(html, /nativeLiveActive/);
  assert.match(html, /jarvisSaveConversationTurn/);
  assert.match(html, /flushLiveTranscriptTurn/);
});

test("native Gemini Live supports proactive greeting through realtime text input", () => {
  assert.match(liveClient, /fun sendText\(text: String\)/);
  assert.match(liveClient, /put\("text", text\)/);
  assert.match(service, /The user just said Hey JARVIS/);
});

test("native microphone sends audioStreamEnd when its capture loop exits", () => {
  assert.match(service, /if \(isCurrentLiveSession\(sessionEpoch\)\) liveClient\?\.endAudioStream\(\)/);
  assert.match(liveClient, /fun endAudioStream\(\)/);
});

test("native Live stop command flushes the WebView transcript and closes the service", () => {
  assert.match(service, /sendLiveEvent\("closed", "service_stopped"\)/);
  assert.match(service, /command\.contains\("jarvis off"\)[\s\S]*stopSelf\(\)/);
  assert.match(html, /type==="closed"\|\|type==="error"[\s\S]*flushLiveTranscriptTurn/);
});

test("native transcript bridge unregisters its broadcast receiver on plugin destruction", () => {
  assert.match(plugin, /unregisterReceiver\(liveEventReceiver\)/);
  assert.match(plugin, /super\.handleOnDestroy\(\)/);
});

test("native Gemini Live enables available echo cancellation and noise suppression on its microphone session", () => {
  assert.match(service, /AcousticEchoCanceler\.isAvailable\(\)/);
  assert.match(service, /AcousticEchoCanceler\.create\(recorder\.audioSessionId\)/);
  assert.match(service, /NoiseSuppressor\.isAvailable\(\)/);
  assert.match(service, /NoiseSuppressor\.create\(recorder\.audioSessionId\)/);
  assert.match(service, /echo\?\.release\(\)/);
  assert.match(service, /noise\?\.release\(\)/);
});

test("native Gemini Live reconnect uses bounded exponential backoff and cancels retries on stop", () => {
  assert.match(service, /MAX_LIVE_RECONNECT_ATTEMPTS = 5/);
  assert.match(service, /1_000L \* \(1 shl \(attempt - 1\)\)/);
  assert.match(service, /reconnectHandler\.postDelayed/);
  assert.match(service, /reconnectHandler\.removeCallbacksAndMessages\(null\)/);
  assert.match(service, /reconnectScheduled\.compareAndSet\(false, true\)/);
  assert.match(service, /liveClient = JarvisGeminiLiveClient\(LIVE_WORKER_URL, listener\)/);
});

test("native Gemini Live renews sessions when the server sends goAway", () => {
  assert.match(liveClient, /message\.has\("goAway"\)/);
  assert.match(liveClient, /listener\.onClosed\(1012, "Gemini Live requested session renewal"\)/);
  assert.match(service, /scheduleLiveReconnect\("Gemini Live disconnected \(\$code\): \$\{reason\.take\(100\)\}", sessionEpoch\)/);
});

test("native background Memory session keeps only wrapped DEK and bearer token in process memory", () => {
  assert.match(memorySession, /static String wrappedDek/);
  assert.match(memorySession, /static String bearerToken/);
  assert.match(memorySession, /static synchronized void clear\(\)/);
  assert.match(memorySession, /clearLocked\(\)/);
  assert.doesNotMatch(memorySession, /SharedPreferences|FileOutputStream|FileWriter/);
});

test("native Memory bridge activates only after an unlocked vault and clears on vault lock", () => {
  assert.match(vaultPlugin, /setMemorySession\(PluginCall call\)/);
  assert.match(vaultPlugin, /JarvisMemorySession\.set\(vaultId, token, wrappedDek, wrapIv\)/);
  assert.match(vaultPlugin, /clearMemorySession\(PluginCall call\)/);
  assert.match(html, /clearMemorySession\)void window\.JarvisVaultBridge\.clearMemorySession/);
  assert.match(html, /setMemorySession\(\{vaultId,sessionToken:auth\.token/);
});

test("native Live transcripts are aggregated in memory and flushed after an idle window", () => {
  assert.match(service, /JarvisMemorySession\.append\("user", value\)/);
  assert.match(service, /JarvisMemorySession\.append\("assistant", value\)/);
  assert.match(service, /postDelayed\(transcriptFlushTask, 8000L\)/);
  assert.match(service, /JarvisMemorySession\.flush\(applicationContext\)/);
});

test("native transcript aggregation delegates to the lossless production fragment buffer", () => {
  const buffer = readFileSync(new URL("../android-native/JarvisTranscriptBuffer.java", import.meta.url), "utf8");
  assert.match(memorySession, /JarvisTranscriptBuffer\.append\(target, next, 12000\)/);
  assert.doesNotMatch(memorySession, /current\.endsWith\(next\)|regionMatches|next\.substring\(overlap\)/);
  assert.match(buffer, /target\.append\(fragment\)/);
  assert.doesNotMatch(buffer, /endsWith|regionMatches|startsWith/);
});

test("background transcript upload encrypts locally before HTTPS Worker upload", () => {
  assert.match(memorySession, /JarvisVaultCrypto\.encryptTranscript\(wrapped, iv, record\.toString\(\)\)/);
  assert.match(memorySession, /https:\/\/jarvis-ai-brain\.hrhemanth2507\.workers\.dev\/memory\/items\/save/);
  assert.match(memorySession, /Authorization", "Bearer " \+ token/);
  assert.match(memorySession, /encrypted_payload/);
  assert.match(memorySession, /Arrays\.fill\(body, \(byte\) 0\)/);
  assert.doesNotMatch(memorySession, /SharedPreferences|FileOutputStream|FileWriter/);
});

test("native Memory upload cancels on vault epoch change and never persists plaintext session data", () => {
  assert.match(memorySession, /capturedEpoch/);
  assert.match(memorySession, /epoch != capturedEpoch/);
  assert.match(memorySession, /activeConnections\.add\(connection\)/);
  assert.match(memorySession, /activeConnections\.remove\(connection\)/);
  assert.match(vaultPlugin, /process-memory-only/);
  assert.doesNotMatch(memorySession, /SharedPreferences|FileOutputStream|FileWriter/);
});


test("replacing an unlocked Memory session cancels any upload using the previous vault credentials", () => {
  const set = memorySession.slice(memorySession.indexOf("static synchronized void set"), memorySession.indexOf("static synchronized void clear"));
  assert.match(set, /epoch\+\+/);
  assert.match(set, /clearLocked\(\)/);
  assert.match(set, /disconnectActiveLocked\(\)/);
  assert.match(memorySession, /private static void disconnectActiveLocked\(\)[\s\S]*for \(HttpURLConnection connection : activeConnections\)[\s\S]*connection\.disconnect\(\)/);
});


test("native Memory timestamps use actual UTC instants rather than local time mislabeled as UTC", () => {
  assert.match(memorySession, /startedAt = java\.time\.Instant\.now\(\)\.toString\(\)/);
  assert.doesNotMatch(memorySession, /SimpleDateFormat/);
});

test("native Memory transcript redaction delegates to the separately tested production redactor", () => {
  const redactor = readFileSync(new URL("../android-native/JarvisTranscriptRedactor.java", import.meta.url), "utf8");
  assert.match(memorySession, /JarvisTranscriptRedactor\.redact\(value\)/);
  assert.match(redactor, /PRIVATE_KEY/);
  assert.match(redactor, /LABELLED_SECRET/);
  assert.match(redactor, /PROVIDER_KEY/);
  assert.doesNotMatch(memorySession, /replaceAll\("\(\?i\).*PRIVATE KEY/);
});

test("wake service starts are single-flight across polling, visibility and delayed resume triggers", () => {
  assert.match(html, /let wakeStartPromise=null/);
  assert.match(html, /if\(wakeStartPromise\)return wakeStartPromise/);
  assert.match(html, /if\(wakeStartPromise===startTask\)wakeStartPromise=null/);
});

test("native status polling and wake handoff cannot execute concurrently", () => {
  assert.match(html, /let wakeStatusCheckInProgress=false/);
  assert.match(html, /if\(wakeStatusCheckInProgress\|\|!wakeEnabled/);
  assert.match(html, /wakeHandoffInProgress=true[\s\S]*clearWakeDetected\(\)[\s\S]*finally\{\s*wakeHandoffInProgress=false/);
});

test("turning Always-On off invalidates any in-flight start so it cannot re-enable the service", () => {
  assert.match(html, /let wakeTransitionEpoch=0/);
  assert.match(html, /const startEpoch=wakeTransitionEpoch/);
  assert.match(html, /if\(startEpoch!==wakeTransitionEpoch\)[\s\S]*JarvisAlwaysOn\.stop\(\)/);
  assert.match(html, /async function toggleWakeWord\(\)\{\s*const btn=document\.getElementById\("wake"\);\s*wakeTransitionEpoch\+\+/);
});

test("native status detects a process-death stale listening flag and exposes restartable stopped state", () => {
  assert.match(plugin, /getInt\("owner_pid", -1\)/);
  assert.match(plugin, /ownerPid != android\.os\.Process\.myPid\(\)/);
  assert.match(plugin, /if \(enabled && ownerPid > 0[\s\S]*status = "stopped"/);
  assert.match(service, /putInt\("owner_pid", android\.os\.Process\.myPid\(\)\)/);
  assert.match(html, /state\.status==="stopped"&&state\.enabled&&wakeEnabled[\s\S]*startWakeWord\(\)/);
});


test("wake startup records the current process owner before Android schedules the service", () => {
  const start = plugin.slice(plugin.indexOf("private void startService"), plugin.indexOf("@PluginMethod", plugin.indexOf("private void startService")));
  assert.match(start, /putString\("status", "starting"\)[\s\S]*putBoolean\("enabled", true\)[\s\S]*putInt\("owner_pid", android\.os\.Process\.myPid\(\)\)/);
  assert.ok(start.indexOf("putInt(\"owner_pid\"") < start.indexOf("startForegroundService"));
});

test("a process killed during the startup window is distinguishable from an active startup", () => {
  const status = plugin.slice(plugin.indexOf("public void getStatus"), plugin.indexOf("@PluginMethod", plugin.indexOf("public void getStatus") + 1));
  assert.match(status, /boolean enabled = preferences\.getBoolean\("enabled", false\)/);
  assert.match(status, /int ownerPid = preferences\.getInt\("owner_pid", -1\)/);
  assert.match(status, /enabled && ownerPid > 0 && ownerPid != android\.os\.Process\.myPid\(\)/);
  assert.match(status, /status = "stopped"/);
});

test("vault lock disconnects every concurrent encrypted transcript upload", () => {
  assert.match(memorySession, /Set<HttpURLConnection> activeConnections/);
  assert.match(memorySession, /Collections\.newSetFromMap\(new IdentityHashMap<>\(\)\)/);
  const clear = memorySession.slice(memorySession.indexOf("private static void disconnectActiveLocked"), memorySession.indexOf("private static void clearLocked"));
  assert.match(clear, /for \(HttpURLConnection connection : activeConnections\)/);
  assert.match(clear, /connection\.disconnect\(\)/);
  assert.match(clear, /activeConnections\.clear\(\)/);
  assert.match(memorySession, /activeConnections\.add\(connection\)/);
  assert.match(memorySession, /activeConnections\.remove\(connection\)/);
  assert.doesNotMatch(memorySession, /\bactiveConnection\b/);
});


test("Gemini Live reconnect exhaustion returns to local wake-word listening instead of stopping the service", () => {
  const reconnect = service.slice(service.indexOf("private fun scheduleLiveReconnect"), service.indexOf("private fun setLiveStatus"));
  assert.match(reconnect, /reconnect limit reached; restoring local wake-word listening/);
  assert.match(reconnect, /reconnectHandler\.post\s*\{\s*resumeWakeWordAfterLiveFailure/);
  assert.doesNotMatch(reconnect, /stopSelf\(\)/);
  const fallback = service.slice(service.indexOf("private fun resumeWakeWordAfterLiveFailure"), service.indexOf("private fun scheduleLiveReconnect"));
  assert.match(fallback, /stopLiveSession \{[\s\S]*startDetector\(\)/);
  assert.match(fallback, /recordServiceError\("Could not restore local wake-word listening after Gemini Live failure", error\)/);
});

test("a new wake event re-arms Live session state after returning to local listening", () => {
  const wake = service.slice(service.indexOf("private fun onWakeDetected"), service.indexOf("private fun startLiveSession"));
  assert.match(wake, /liveClosed\.set\(false\)/);
  assert.match(wake, /reconnectAttempts = 0/);
  assert.match(wake, /hasGreetedInLiveSession = false/);
});

test("Gemini Live playback executor is recreated after session cleanup", () => {
  assert.match(service, /private var livePlaybackExecutor:[\s\S]*newLivePlaybackExecutor\(\)/);
  const start = service.slice(service.indexOf("private fun startLiveSession"), service.indexOf("private fun resumeWakeWordAfterLiveFailure"));
  assert.match(start, /if \(livePlaybackExecutor\.isShutdown\)[\s\S]*livePlaybackExecutor = newLivePlaybackExecutor\(\)/);
  assert.match(service, /executor\.shutdownNow\(\)/);
});


test("Gemini microphone capture failure also restores local wake-word listening", () => {
  const capture = service.slice(service.indexOf('Log.e(TAG, "Gemini audio capture failed"'), service.indexOf("} finally {", service.indexOf('Log.e(TAG, "Gemini audio capture failed"')));
  assert.match(capture, /reconnectHandler\.post/);
  assert.match(capture, /resumeWakeWordAfterLiveFailure\("Gemini microphone capture failed", sessionEpoch\)/);
});


test("stale Gemini Live callbacks cannot affect a later wake conversation", () => {
  assert.match(service, /private val liveSessionEpoch = AtomicLong\(0L\)/);
  assert.match(service, /sessionEpoch == liveSessionEpoch\.get\(\) && !liveClosed\.get\(\)/);
  assert.match(service, /liveSessionEpoch\.incrementAndGet\(\)\s*liveClosed\.set\(true\)/);
  assert.match(service, /if \(sessionEpoch != liveSessionEpoch\.get\(\) \|\| !liveRunning \|\| liveClosed\.get\(\)\)/);
  assert.match(service, /isCurrentLiveSession\(sessionEpoch\)/);
});


test("explicit JARVIS off prevents a queued Live recovery from restarting the wake listener", () => {
  assert.match(service, /ACTION_STOP -> \{\s*synchronized\(lifecycleLock\) \{ explicitStopRequested = true \}/);
  assert.match(service, /command\.contains\("jarvis off"\)[\s\S]*explicitStopRequested = true[\s\S]*stopSelf\(\)/);
  const fallback = service.slice(service.indexOf("private fun resumeWakeWordAfterLiveFailure"), service.indexOf("private fun scheduleLiveReconnect"));
  assert.match(fallback, /if \(explicitStopRequested \|\| !liveRequested \|\| !isCurrentLiveSession\(expectedEpoch\)\) return/);
  assert.match(fallback, /synchronized\(lifecycleLock\) \{\s*if \(explicitStopRequested \|\| serviceDestroyed\.get\(\)\) return@synchronized[\s\S]*startDetector\(\)/);
});


test("native wake UI reports the actual listening state and Live reconnect diagnostics", () => {
  assert.match(html, /state\.status==="listening"[\s\S]*WAKE MIC INPUT NOT CONFIRMED[\s\S]*WAKE MIC INPUT NEAR SILENT[\s\S]*MIC ACTIVE · PEAK/);
  assert.match(html, /state\.status==="live_reconnecting"[\s\S]*state\.statusMessage\|\|state\.lastError/);
  assert.match(html, /state\.status==="live_ready"[\s\S]*JARVIS LIVE · NATIVE AUDIO/);
});

test("native status bridge exposes persisted Live diagnostics without exposing tokens", () => {
  assert.match(plugin, /getString\("status_message", ""\)/);
  assert.match(plugin, /getString\("last_error", ""\)/);
  assert.match(plugin, /result\.put\("statusMessage", statusMessage\)/);
  assert.match(plugin, /result\.put\("lastError", lastError\)/);
  assert.doesNotMatch(plugin, /auth_tokens|access_token|GEMINI_API_KEY/);
});

test("native Live reconnect preserves the actual token, WebSocket, and fallback failure reason", () => {
  assert.match(service, /scheduleLiveReconnect\(message, sessionEpoch\)/);
  assert.match(service, /scheduleLiveReconnect\("Gemini Live disconnected \(\$code\): \$\{reason\.take\(100\)\}", sessionEpoch\)/);
  assert.match(service, /putString\("last_error", reason\.take\(180\)\)/);
  assert.match(service, /putString\("status_message", message\.take\(180\)\)/);
});

test("wake detector records only aggregate PCM level diagnostics and detects a stalled microphone read loop", () => {
  const capture = service.slice(service.indexOf("private fun processAudio"), service.indexOf("private fun recordServiceError"));
  assert.match(capture, /diagnosticSquares/);
  assert.match(capture, /wake_audio_rms/);
  assert.match(capture, /wake_audio_peak/);
  assert.match(capture, /wake_audio_samples/);
  assert.match(capture, /Microphone returned no PCM samples for 100 consecutive reads/);
  assert.doesNotMatch(capture, /FileOutputStream|FileWriter|writeBytes/);
  assert.match(capture, /Wake keyword matched:/);
});

test("native status exposes microphone signal metrics without exposing captured audio", () => {
  assert.match(plugin, /result\.put\("audioRms"/);
  assert.match(plugin, /result\.put\("audioPeak"/);
  assert.match(plugin, /result\.put\("audioAgeMs"/);
  assert.match(plugin, /result\.put\("audioSamples"/);
  assert.doesNotMatch(plugin, /audioBytes|pcmSamples|audioBuffer/);
});

test("wake UI distinguishes an inactive or silent microphone from a healthy input stream", () => {
  assert.match(html, /WAKE MIC INPUT NOT CONFIRMED/);
  assert.match(html, /WAKE MIC INPUT NEAR SILENT/);
  assert.match(html, /MIC ACTIVE · PEAK/);
});

test("the packaged English BPE wake phrase is validated exactly rather than by a partial token prefix", () => {
  assert.match(workflow, /grep -Fxq '▁HE Y ▁JA R VI S' "\$MODEL_DIR\/keywords\.txt"/);
});


test("wake diagnostics expose PCM chunk and Sherpa decoder progress without storing speech", () => {
  assert.match(service, /totalPcmChunks\+\+/);
  assert.match(service, /totalDecodeCalls\+\+/);
  assert.match(service, /putLong\("wake_pcm_chunks", totalPcmChunks\)/);
  assert.match(service, /putLong\("kws_decode_calls", totalDecodeCalls\)/);
  assert.match(service, /putFloat\("kws_threshold", 0\.25f\)/);
  assert.match(plugin, /result\.put\("pcmChunks"/);
  assert.match(plugin, /result\.put\("kwsDecodeCalls"/);
  assert.match(plugin, /result\.put\("kwsThreshold"/);
  assert.match(html, /PCM "\+pcmChunks\+" · KWS "\+kwsDecodeCalls/);
  assert.doesNotMatch(service, /putString\(".*transcript|putString\(".*audio.*buffer/i);
});
