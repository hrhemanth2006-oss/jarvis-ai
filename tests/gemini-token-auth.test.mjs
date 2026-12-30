import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import worker from "../worker.js";

function makeDb() {
  return {
    prepare(sql) {
      return {
        bind() {
          return {
            async first() {
              if (sql.startsWith("INSERT INTO jarvis_api_rate_limits")) return { request_count: 1 };
              return null;
            },
            async run() { return { meta: { changes: 1 } }; }
          };
        }
      };
    }
  };
}

function makeEnv(extra = {}) {
  return {
    GEMINI_API_KEY: "gemini-test-key",
    JARVIS_GATEWAY_URL: "https://gateway.test",
    MEMORY_DB: makeDb(),
    MEMORY_CURSOR_SECRET: "test-rate-limit-secret-with-at-least-32-bytes",
    ...extra
  };
}

function makeRequest(token) {
  const headers = {
    "Content-Type": "application/json",
    "Origin": "https://hrhemanth2006-oss.github.io",
    "CF-Connecting-IP": "203.0.113.20"
  };
  if (token !== undefined) headers.Authorization = token;
  return new Request("https://jarvis-test.example/token", {
    method: "POST",
    headers,
    body: "{}"
  });
}

test("Gemini Live token route rejects requests without a device bearer token", async () => {
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => { calls += 1; throw new Error("must_not_call_upstream"); };
  try {
    const response = await worker.fetch(makeRequest(undefined), makeEnv());
    assert.equal(response.status, 401);
    assert.deepEqual(await response.json(), { error: "Device authentication required" });
    assert.equal(calls, 0);
  } finally { globalThis.fetch = originalFetch; }
});

test("Gemini Live token route fails closed when the Gateway URL is not configured", async () => {
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => { calls += 1; throw new Error("must_not_call_upstream"); };
  try {
    const env = makeEnv({ JARVIS_GATEWAY_URL: "" });
    const response = await worker.fetch(makeRequest("Bearer test-device-session-token"), env);
    assert.equal(response.status, 503);
    assert.equal(calls, 0);
  } finally { globalThis.fetch = originalFetch; }
});

test("Gemini Live token route rejects a Gateway-denied or revoked device session", async () => {
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async (url) => {
    calls += 1;
    assert.match(String(url), /\/v1\/auth\/session$/);
    return Response.json({ error: "unauthorized" }, { status: 401 });
  };
  try {
    const response = await worker.fetch(makeRequest("Bearer test-device-session-token"), makeEnv());
    assert.equal(response.status, 401);
    assert.deepEqual(await response.json(), { error: "Device session is invalid or expired" });
    assert.equal(calls, 1);
  } finally { globalThis.fetch = originalFetch; }
});

test("Gemini Live token route fails closed when Gateway is unavailable", async () => {
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => { calls += 1; return new Response("offline", { status: 502 }); };
  try {
    const response = await worker.fetch(makeRequest("Bearer test-device-session-token"), makeEnv());
    assert.equal(response.status, 503);
    assert.deepEqual(await response.json(), { error: "Device authentication service unavailable" });
    assert.equal(calls, 1);
  } finally { globalThis.fetch = originalFetch; }
});

test("Gemini Live token route validates the session before creating a short-lived Gemini token", async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, options) => {
    calls.push({ url: String(url), options });
    if (calls.length === 1) {
      assert.match(String(url), /\/v1\/auth\/session$/);
      assert.equal(options.headers.Authorization, "Bearer test-device-session-token");
      return Response.json({ authenticated: true, deviceId: "jarvis-test-device-01" });
    }
    assert.match(String(url), /generativelanguage\.googleapis\.com\/v1beta\/auth_tokens$/);
    assert.equal(options.headers["x-goog-api-key"], "gemini-test-key");
    const payload = JSON.parse(options.body);
    assert.equal(payload.uses, 1);
    return Response.json({ name: "ephemeral-gemini-token" });
  };
  try {
    const response = await worker.fetch(makeRequest("Bearer test-device-session-token"), makeEnv());
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {
      token: "ephemeral-gemini-token",
      model: "models/gemini-3.8-live",
      status: "token_created"
    });
    assert.equal(calls.length, 2);
  } finally { globalThis.fetch = originalFetch; }
});

test("Gemini Live token route rejects non-HTTPS Gateway configuration", async () => {
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => { calls += 1; throw new Error("must_not_call_upstream"); };
  try {
    const response = await worker.fetch(makeRequest("Bearer test-device-session-token"), makeEnv({
      JARVIS_GATEWAY_URL: "http://gateway.test"
    }));
    assert.equal(response.status, 503);
    assert.equal(calls, 0);
  } finally { globalThis.fetch = originalFetch; }
});

test("manual Gemini Live obtains the Android device session before requesting an ephemeral token", async () => {
  const html = await readFile(new URL("../index.html", import.meta.url), "utf8");
  const start = html.indexOf("async function startLive()");
  assert.notEqual(start, -1);
  const end = html.indexOf("async function stopLive", start);
  const liveStart = html.slice(start, end < 0 ? start + 12000 : end);
  assert.match(liveStart, /if\(!agentDeviceIdentity\)\s*await agentLoadIdentity\(\)/);
  assert.match(liveStart, /const deviceSessionToken=await agentAuthenticate\(\)/);
  assert.match(liveStart, /"Authorization":"Bearer "\+deviceSessionToken/);
  assert.doesNotMatch(liveStart, /headers:\{"Content-Type":"application\/json"\},\s*body:"\{\}"/);
});

test("Android Keystore reads and signs only the existing identity; creation is explicit", async () => {
  const workflow = await readFile(new URL("../.github/workflows/android-apk.yml", import.meta.url), "utf8");
  assert.match(workflow, /private void requireExistingIdentity\(\)/);
  assert.match(workflow, /private void createIdentityIfAbsent\(\)/);
  assert.match(workflow, /public void createIdentity\(PluginCall call\)/);
  assert.doesNotMatch(workflow, /public void getIdentity\(PluginCall call\)[\s\S]{0,500}ensureKeyPair\(\)/);
  assert.doesNotMatch(workflow, /public void sign\(PluginCall call\)[\s\S]{0,500}ensureKeyPair\(\)/);
  assert.match(workflow, /saved JARVIS device ID exists but its enrolled private key is missing/);
});

test("Brain health reports configured text and live model names without generating a token", async () => {
  const response = await worker.fetch(new Request("https://jarvis-test.example/health"), makeEnv());
  const data = await response.json();
  assert.equal(response.status, 200);
  assert.equal(data.textModel, "gemini-3.5-flash-lite");
  assert.equal(data.liveModel, "models/gemini-3.8-live");
});
