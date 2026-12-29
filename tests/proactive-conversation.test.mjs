import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
const contacts = readFileSync(new URL("../contacts.js", import.meta.url), "utf8");

test("inline JARVIS scripts parse as valid JavaScript", () => {
  const scripts = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)];
  const inlineScripts = scripts.filter(([, attrs]) => !/\bsrc\s*=/i.test(attrs));
  assert.ok(inlineScripts.length > 0, "expected inline application scripts");
  for (let i = 0; i < inlineScripts.length; i += 1) {
    new vm.Script(inlineScripts[i][2], { filename: `index-inline-${i + 1}.js` });
  }
});

test("Hey JARVIS wake-word recognition is removed from the web app", () => {
  for (const token of [
    "wakeRecognition",
    "wakeEnabled",
    "wakePending",
    "startWakeWord",
    "stopWakeRecognition",
    "toggleWakeWord",
    'id="wake"'
  ]) {
    assert.equal(html.includes(token), false, `unexpected wake-word reference: ${token}`);
  }
});

test("proactive friend mode has a persistent explicit ON/OFF control", () => {
  assert.match(html, /id="proactiveConversation"/);
  assert.match(html, /PROACTIVE FRIEND: OFF/);
  assert.match(html, /localStorage\.setItem\(PROACTIVE_ENABLED_KEY/);
  assert.match(html, /localStorage\.getItem\(PROACTIVE_ENABLED_KEY\)/);
  assert.match(html, /isProactive\&\&!proactiveEnabled/);
});

test("hourly check-in and important-update checks require an active Gemini Live session", () => {
  assert.match(html, /60\*60\*1000/);
  assert.match(html, /15\*60\*1000/);
  assert.match(html, /!liveActive\|\|!setupReady/);
  assert.match(html, /NO_IMPORTANT_UPDATE/);
});

test("turning proactive mode OFF cancels in-flight and queued speech without muting direct replies", () => {
  assert.match(html, /proactiveAbortController\.abort\(\)/);
  assert.match(html, /lastUserActivityAt=Date\.now\(\)/);
  assert.match(html, /stopPlayback\(\)/);
  assert.match(html, /window\.speechSynthesis\.cancel\(\)/);
  assert.match(html, /window\.jarvisStopSpeaking/);
  assert.match(html, /DIRECT REPLIES STILL WORK/);
  assert.match(html, /proactiveOutputActive&&!proactiveEnabled/);
});

test("native text-to-speech exposes a stop operation for the OFF control", () => {
  assert.match(contacts, /window\.jarvisStopSpeaking\s*=\s*async function/);
  assert.match(contacts, /await TextToSpeech\.stop\(\)/);
});
