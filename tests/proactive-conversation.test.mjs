import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
const workflow = readFileSync(new URL("../.github/workflows/android-apk.yml", import.meta.url), "utf8");
const bridge = readFileSync(new URL("../jarvis-native-bridge.js", import.meta.url), "utf8");
const contacts = readFileSync(new URL("../contacts.js", import.meta.url), "utf8");

test("inline JARVIS scripts parse as valid JavaScript", () => {
  const scripts = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)];
  const inlineScripts = scripts.filter(([, attrs]) => !/\bsrc\s*=/i.test(attrs));
  assert.ok(inlineScripts.length > 0);
  for (let i = 0; i < inlineScripts.length; i += 1) {
    new vm.Script(inlineScripts[i][2], { filename: `index-inline-${i + 1}.js` });
  }
});

test("all browser and native Hey JARVIS wake-word entry points are removed", () => {
  for (const token of [
    'id="wake"',
    "wakeEnabled",
    "startWakeWord",
    "toggleWakeWord",
    "checkNativeWakeHandoff",
    "JarvisAlwaysOn",
    "JarvisWakeWordService",
    "jarvis-native-live-event"
  ]) {
    assert.equal(html.includes(token), false, `wake-word reference remains: ${token}`);
  }
  assert.doesNotMatch(workflow, /JarvisWakeWordService|JarvisAlwaysOnPlugin|sherpa-onnx/);
  assert.doesNotMatch(bridge, /JarvisAlwaysOn/);
});

test("manual microphone handoff invalidates pending WebView capture and stale socket callbacks", () => {
  assert.match(html, /let liveStartEpoch = 0/);
  assert.match(html, /const attemptEpoch=\+\+liveStartEpoch/);
  assert.match(html, /expectedEpoch!==liveStartEpoch/);
  assert.match(html, /acquiredStream\.getTracks\(\)\.forEach\(track=>track\.stop\(\)\)/);
  assert.match(html, /const attemptSocket=new WebSocket\(wsURL\)/);
  assert.match(html, /attemptEpoch!==liveStartEpoch/);
  assert.match(html, /nativeServiceStopping=true/);
  assert.match(html, /proactiveConversationButton.disabled=nativeServiceStopping/);
  assert.match(html, /WAITING FOR NATIVE MICROPHONE RELEASE/);
});

test("manual Gemini Live remains available with the existing Orus voice", () => {
  assert.match(html, /async function startLive\(/);
  assert.match(html, /models\/gemini-3\.8-live/);
  assert.match(html, /voiceName:"Orus"/);
  assert.match(html, /attemptSocket\.onmessage=async event/);
});

test("proactive friend mode has a persistent explicit ON/OFF control", () => {
  assert.match(html, /id="proactiveConversation"/);
  assert.match(html, /PROACTIVE FRIEND: OFF/);
  assert.match(html, /localStorage\.setItem\(PROACTIVE_ENABLED_KEY/);
  assert.match(html, /localStorage\.getItem\(PROACTIVE_ENABLED_KEY\)/);
  assert.match(html, /isProactive\&\&!proactiveEnabled/);
});

test("hourly conversation and important-update checks require an active Live session", () => {
  assert.match(html, /60\*60\*1000/);
  assert.match(html, /15\*60\*1000/);
  assert.match(html, /!liveActive\|\|!setupReady/);
  assert.match(html, /NO_IMPORTANT_UPDATE/);
});

test("OFF cancels proactive speech while preserving direct replies", () => {
  assert.match(html, /proactiveAbortController\.abort\(\)/);
  assert.match(html, /stopPlayback\(\)/);
  assert.match(html, /window\.speechSynthesis\.cancel\(\)/);
  assert.match(html, /window\.jarvisStopSpeaking/);
  assert.match(html, /cancelProactiveSpeech/);
  assert.match(html, /DIRECT REPLIES STILL WORK/);
  assert.match(html, /proactiveOutputActive&&!proactiveEnabled/);
  assert.match(contacts, /window\.jarvisStopSpeaking\s*=\s*async function/);
  assert.match(contacts, /await TextToSpeech\.stop\(\)/);
});

test("the Capacitor bridge exposes Memory Vault and the wake-word-free Proactive Friend plugin", () => {
  assert.match(bridge, /registerPlugin\("JarvisVaultBridge"\)/);
  assert.match(bridge, /registerPlugin\("JarvisProactiveFriend"\)/);
  assert.doesNotMatch(bridge, /JarvisAlwaysOn|liveEvent/);
});

test("text model indicator keeps the configured model while a request is pending", () => {
  assert.match(html, /CONFIGURED_TEXT_MODEL = "gemini-3\.5-flash-lite"/);
  assert.match(html, /if\(data && typeof data\.model === "string" && data\.model\.trim\(\)\)/);
  assert.doesNotMatch(html, /TEXT MODEL · MODEL UNKNOWN/);
});

test("native reconnect diagnostics are visible instead of being discarded", () => {
  assert.match(html, /NATIVE LIVE RECONNECTING/);
  assert.match(html, /getStatus\(\)\.then\(details/);
  assert.match(html, /PROACTIVE FRIEND ERROR · /);
});
