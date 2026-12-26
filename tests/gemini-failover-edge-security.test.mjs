import test from "node:test";
import assert from "node:assert/strict";
import worker from "../worker.js";

const PRIMARY = "gemini-3.5-flash-lite";
const BACKUP = "gemini-3.1-flash-lite";
const SECRET = "test-gemini-secret-must-never-leak";

function makeDb() {
  let count = 0;
  return { prepare(sql) { return { bind() { return {
    async first() { if (sql.startsWith("INSERT INTO jarvis_api_rate_limits")) return { request_count: ++count }; return null; },
    async run() { return { meta: { changes: 1 } }; }
  }; } }; } };
}
function makeRequest(body = { message: "edge case" }) {
  return new Request("https://jarvis-test.example/chat", { method: "POST", headers: {
    "Content-Type": "application/json", "Origin": "https://hrhemanth2006-oss.github.io", "CF-Connecting-IP": "203.0.113.42"
  }, body: JSON.stringify(body) });
}
function makeEnv(extra = {}) {
  return { GEMINI_API_KEY: SECRET, GROQ_API_KEY: "groq-must-not-be-used", MEMORY_DB: makeDb(),
    MEMORY_CURSOR_SECRET: "test-rate-limit-secret-with-at-least-32-bytes", ...extra };
}
function providerSuccess(text = "backup answer") {
  return Response.json({ candidates: [{ content: { parts: [{ text }] } }] });
}
function providerFailure(status, message = "provider failure") {
  return Response.json({ error: { message } }, { status });
}
async function withFetch(mock, run) {
  const original = globalThis.fetch; globalThis.fetch = mock;
  try { await run(); } finally { globalThis.fetch = original; }
}

test("HTTP 408 from primary retries once on backup", async () => {
  await withFetch(async url => String(url).includes(BACKUP) ? providerSuccess() : providerFailure(408), async () => {
    const data = await (await worker.fetch(makeRequest(), makeEnv())).json();
    assert.equal(data.model, BACKUP); assert.equal(data.fallback_reason, "server_error"); assert.equal(data.attempt_count, 2);
  });
});
test("HTTP 403 is non-retryable and does not call backup", async () => {
  let calls = 0;
  await withFetch(async () => { calls++; return providerFailure(403, "permission denied"); }, async () => {
    const response = await worker.fetch(makeRequest(), makeEnv()); const data = await response.json();
    assert.equal(response.status, 403); assert.equal(data.attempt_count, 1); assert.equal(calls, 1); assert.equal(data.fallback_used, false);
  });
});
test("HTTP 404 is non-retryable and does not call backup", async () => {
  let calls = 0;
  await withFetch(async () => { calls++; return providerFailure(404, "model not found"); }, async () => {
    const response = await worker.fetch(makeRequest(), makeEnv()); const data = await response.json();
    assert.equal(response.status, 404); assert.equal(data.attempt_count, 1); assert.equal(calls, 1);
  });
});
test("HTTP 400 is non-retryable and does not call backup", async () => {
  let calls = 0;
  await withFetch(async () => { calls++; return providerFailure(400, "invalid request"); }, async () => {
    const response = await worker.fetch(makeRequest(), makeEnv()); const data = await response.json();
    assert.equal(response.status, 400); assert.equal(data.attempt_count, 1); assert.equal(calls, 1);
  });
});
test("backup HTTP 503 stops after exactly two attempts", async () => {
  let calls = 0;
  await withFetch(async () => { calls++; return providerFailure(503); }, async () => {
    const response = await worker.fetch(makeRequest(), makeEnv()); const data = await response.json();
    assert.equal(response.status, 503); assert.equal(data.attempt_count, 2); assert.equal(calls, 2);
    assert.deepEqual(data.attempt_history.map(item => item.model), [PRIMARY, BACKUP]);
  });
});
test("backup HTTP 401 stops without a third provider attempt", async () => {
  let calls = 0;
  await withFetch(async () => { calls++; return calls === 1 ? providerFailure(503) : providerFailure(401, "invalid key"); }, async () => {
    const response = await worker.fetch(makeRequest(), makeEnv()); const data = await response.json();
    assert.equal(response.status, 401); assert.equal(data.attempt_count, 2); assert.equal(calls, 2);
  });
});
test("backup network exception returns sanitized failure and does not loop", async () => {
  let calls = 0;
  await withFetch(async () => { calls++; if (calls === 1) return providerFailure(503); throw new TypeError("private network endpoint and credential detail"); }, async () => {
    const response = await worker.fetch(makeRequest(), makeEnv()); const data = await response.json();
    assert.equal(response.status, 502); assert.equal(data.attempt_count, 2); assert.equal(calls, 2);
    assert.equal(JSON.stringify(data).includes("private network endpoint"), false);
  });
});
test("empty primary response followed by empty backup returns controlled 502", async () => {
  let calls = 0;
  await withFetch(async () => { calls++; return Response.json({ candidates: [{ content: { parts: [{ text: "  " }] } }] }); }, async () => {
    const response = await worker.fetch(makeRequest(), makeEnv()); const data = await response.json();
    assert.equal(response.status, 502); assert.equal(data.attempt_count, 2); assert.equal(calls, 2); assert.equal(data.model, null);
  });
});
test("malformed JSON from primary is treated as empty and backup can recover", async () => {
  let calls = 0;
  await withFetch(async () => calls++ === 0 ? new Response("{not-json", { status: 200 }) : providerSuccess("recovered"), async () => {
    const data = await (await worker.fetch(makeRequest(), makeEnv())).json();
    assert.equal(data.reply, "recovered"); assert.equal(data.model, BACKUP); assert.equal(data.fallback_reason, "empty_response"); assert.equal(data.attempt_count, 2);
  });
});
test("candidate text parts are joined in provider order", async () => {
  await withFetch(async () => Response.json({ candidates: [{ content: { parts: [{ text: "part one " }, { text: "part two" }] } }] }), async () => {
    const data = await (await worker.fetch(makeRequest(), makeEnv())).json();
    assert.equal(data.reply, "part one part two"); assert.equal(data.model, PRIMARY); assert.equal(data.fallback_used, false);
  });
});
test("missing Gemini key fails closed without making an upstream request", async () => {
  let calls = 0;
  await withFetch(async () => { calls++; return providerSuccess(); }, async () => {
    const response = await worker.fetch(makeRequest(), makeEnv({ GEMINI_API_KEY: "" })); const data = await response.json();
    assert.equal(response.ok, false); assert.equal(typeof data.error, "string"); assert.equal(calls, 0);
  });
});
test("configured Groq key is never sent to the Gemini provider request", async () => {
  let calls = 0;
  await withFetch(async (url, options) => {
    calls++; assert.match(String(url), /generativelanguage\.googleapis\.com/);
    assert.equal(options.headers["x-goog-api-key"], SECRET);
    assert.equal(JSON.stringify(options.headers).includes("groq-must-not-be-used"), false);
    return providerSuccess("Gemini only");
  }, async () => {
    const data = await (await worker.fetch(makeRequest(), makeEnv())).json();
    assert.equal(data.reply, "Gemini only"); assert.equal(data.provider, "gemini"); assert.equal(calls, 1);
  });
});
test("provider credentials and internal error text are absent from successful diagnostics", async () => {
  await withFetch(async () => providerSuccess("safe answer"), async () => {
    const body = await (await worker.fetch(makeRequest(), makeEnv())).text();
    assert.equal(body.includes(SECRET), false); assert.equal(body.includes("groq-must-not-be-used"), false); assert.equal(body.includes("x-goog-api-key"), false);
  });
});
test("primary safety refusal is not retried against backup", async () => {
  let calls = 0;
  await withFetch(async () => { calls++; return Response.json({ promptFeedback: { blockReason: "SAFETY" } }); }, async () => {
    const response = await worker.fetch(makeRequest(), makeEnv()); const data = await response.json();
    assert.equal(response.status, 502); assert.equal(data.attempt_count, 1);
    assert.equal(data.attempt_history[0].outcome, "blocked_response"); assert.equal(calls, 1);
  });
});
test("primary MAX_TOKENS response is not retried against backup", async () => {
  let calls = 0;
  await withFetch(async () => { calls++; return Response.json({ candidates: [{ finishReason: "MAX_TOKENS", content: { parts: [] } }] }); }, async () => {
    const response = await worker.fetch(makeRequest(), makeEnv()); const data = await response.json();
    assert.equal(response.status, 502); assert.equal(data.attempt_count, 1);
    assert.equal(data.attempt_history[0].outcome, "max_tokens"); assert.equal(calls, 1);
  });
});
test("retry history records HTTP status and never includes credential material", async () => {
  let calls = 0;
  await withFetch(async () => { calls++; return calls === 1 ? providerFailure(503, "temporary upstream issue") : providerSuccess("backup success"); }, async () => {
    const response = await worker.fetch(makeRequest(), makeEnv()); const data = await response.json();
    assert.equal(response.status, 200); assert.deepEqual(data.attempt_history.map(item => item.http_status), [503, 200]);
    assert.deepEqual(data.attempt_history.map(item => item.model), [PRIMARY, BACKUP]);
    assert.equal(JSON.stringify(data).includes(SECRET), false); assert.equal(data.fallback_used, true);
  });
});
