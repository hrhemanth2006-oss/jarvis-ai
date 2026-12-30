import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const html = await readFile(new URL("../index.html", import.meta.url), "utf8");

test("deprecated Hey JARVIS wake-word capture is absent", () => {
  assert.doesNotMatch(html, /SpeechRecognition|webkitSpeechRecognition/);
  assert.doesNotMatch(html, /wakeRecognition|wakeEnabled|wakePending|startWakeWord|toggleWakeWord/);
  assert.doesNotMatch(html, /id=["']wake["']/);
});

test("manual Live Voice and Friend Mode controls remain available", () => {
  assert.match(html, /id=["']start["']/);
  assert.match(html, /id=["']stop["']/);
  assert.match(html, /id=["']friendMode["']/);
  assert.match(html, /function toggleFriendMode\(\)/);
  assert.match(html, /friendModeButton\.setAttribute\(["']aria-pressed["']/);
});

test("Friend Mode OFF does not silently start Live Voice", () => {
  const start = html.indexOf("function toggleFriendMode()");
  const end = html.indexOf("friendModeButton.addEventListener", start);
  assert.ok(start >= 0 && end > start, "Friend Mode handler must exist");
  const handler = html.slice(start, end);
  const offMarker = 'friendGreetingPending=false;\n setStatus("JARVIS MODE · STANDARD");';
  const offIndex = handler.indexOf(offMarker);
  assert.ok(offIndex >= 0, "Friend Mode OFF branch must be identifiable");
  const offBranch = handler.slice(offIndex);
  assert.doesNotMatch(offBranch, /startLive\(\)/);
});

test("manual Live Voice startup has no deleted wake-word dependency", () => {
  const start = html.indexOf("async function startLive()");
  const end = html.indexOf("\nfunction stopLive()", start);
  assert.ok(start >= 0 && end > start, "Live Voice startup function must exist");
  const startup = html.slice(start, end);
  assert.doesNotMatch(startup, /stopWakeRecognition|startWakeWord|toggleWakeWord/);
  assert.doesNotMatch(html, /stopWakeRecognition/);
});
