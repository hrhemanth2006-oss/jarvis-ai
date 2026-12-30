import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const html = await readFile(new URL("../index.html", import.meta.url), "utf8");

test("01 keeps the configured text model visible before the first chat response", () => {
  assert.match(html, /DEFAULT_TEXT_MODEL="gemini-3\.5-flash-lite"/);
  assert.match(html, /lastTextModelMetadata=\{model:DEFAULT_TEXT_MODEL,configured:true\}/);
  assert.match(html, /if\(data&&typeof data.model==="string"&&data.model.trim\(\)\)lastTextModelMetadata=data/);
});

test("02 refreshes model metadata from the no-inference health endpoint", () => {
  assert.match(html, /fetch\(API_URL\+"health"/);
  assert.match(html, /data\.geminiConfigured===true/);
});

test("03 Live token failures retain HTTP status and provider details", () => {
  assert.ok(html.includes("Brain Worker /token failed (HTTP "));
  assert.ok(html.includes("response.status"));
  assert.ok(html.includes("data.details||data.error"));
  assert.ok(html.includes("Brain Worker /token timed out after 15 seconds"));
});

test("04 Live setup has a finite timeout and microphone failures are visible", () => {
  assert.match(html, /GEMINI LIVE SETUP TIMEOUT/);
  assert.match(html, /MICROPHONE START FAILED/);
  assert.match(html, /LIVE CONNECTION CLOSED · code /);
});

test("05 enabling Friend Mode starts Live when no voice session exists", () => {
  assert.match(html, /if\(friendModeEnabled\)[\s\S]*?if\(!liveActive\)\{\s*void startLive\(\);/);
});

test("06 Friend Mode speaks one welcome after Live setup and microphone startup", () => {
  assert.match(html, /if\(friendModeEnabled&&friendGreetingPending&&socket\?\.readyState===WebSocket\.OPEN\)/);
  assert.match(html, /Give one short, warm welcome in Kannada or English/);
  assert.match(html, /friendGreetingPending=false/);
});

test("07 Live message error formatting does not call an undefined string function", () => {
  assert.doesNotMatch(html, /string\(error\)/);
  assert.match(html, /String\(error\?\.message\|\|error\|\|"Unknown Live error"\)/);
});
