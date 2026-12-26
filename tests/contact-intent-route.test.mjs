import test from "node:test";
import assert from "node:assert/strict";
import worker from "../worker.js";

function makeDb() {
  let requestCount = 0;
  return {
    prepare(sql) {
      return {
        bind() {
          return {
            async first() {
              if (sql.startsWith("INSERT INTO jarvis_api_rate_limits")) {
                requestCount += 1;
                return { request_count: requestCount };
              }
              return null;
            },
            async run() {
              return { meta: { changes: 1 } };
            }
          };
        }
      };
    }
  };
}

function makeEnv(overrides = {}) {
  return {
    GROQ_API_KEY: "groq-contact-test-secret",
    MEMORY_DB: makeDb(),
    MEMORY_CURSOR_SECRET: "jarvis-contact-intent-test-secret-at-least-32-bytes",
    ...overrides
  };
}

function makeRequest(body, options = {}) {
  const headers = {
    "Content-Type": "application/json",
    Origin: "https://hrhemanth2006-oss.github.io",
    "CF-Connecting-IP": "203.0.113.45",
    ...(options.headers || {})
  };
  return new Request("https://jarvis-test.example/contact-intent", {
    method: options.method || "POST",
    headers,
    body: options.rawBody === undefined ? JSON.stringify(body) : options.rawBody
  });
}

async function call(body, env = makeEnv(), options = {}) {
  return worker.fetch(makeRequest(body, options), env);
}

async function withFetch(t, implementation, run) {
  const originalFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = originalFetch;
  });
  globalThis.fetch = implementation;
  return run();
}

test("01 returns 503 without a Groq key and never calls a provider", async (t) => {
  let providerCalls = 0;
  const response = await withFetch(t, async () => {
    providerCalls += 1;
    throw new Error("provider must not be called");
  }, () => call({ utterance: "call Rahul" }, makeEnv({ GROQ_API_KEY: "" })));
  assert.equal(response.status, 503);
  assert.equal((await response.json()).error, "GROQ_API_KEY is not configured");
  assert.equal(providerCalls, 0);
});

test("02 rejects malformed JSON before calling Groq", async (t) => {
  let providerCalls = 0;
  const response = await withFetch(t, async () => {
    providerCalls += 1;
    throw new Error("provider must not be called");
  }, () => call(null, makeEnv(), { rawBody: "{" }));
  assert.equal(response.status, 400);
  assert.equal((await response.json()).error, "Invalid JSON request");
  assert.equal(providerCalls, 0);
});

test("03 rejects an empty or whitespace-only utterance", async (t) => {
  let providerCalls = 0;
  const response = await withFetch(t, async () => {
    providerCalls += 1;
    throw new Error("provider must not be called");
  }, () => call({ utterance: "   \n  " }));
  assert.equal(response.status, 400);
  assert.equal((await response.json()).error, "Voice command is empty");
  assert.equal(providerCalls, 0);
});

test("04 trims and caps the submitted utterance at 500 characters", async (t) => {
  let submitted = "";
  const response = await withFetch(t, async (_url, options) => {
    const payload = JSON.parse(options.body);
    submitted = payload.messages[1].content;
    return Response.json({ choices: [{ message: { content: '{"is_call":false,"contact_name":""}' } }] });
  }, () => call({ utterance: "  " + "x".repeat(600) + "  " }));
  assert.equal(response.status, 200);
  assert.equal(submitted, "x".repeat(500));
});

test("05 sends contact-intent requests only to the Groq chat-completions endpoint", async (t) => {
  let requestedUrl = "";
  const response = await withFetch(t, async (url) => {
    requestedUrl = String(url);
    return Response.json({ choices: [{ message: { content: '{"is_call":false,"contact_name":""}' } }] });
  }, () => call({ utterance: "open settings" }));
  assert.equal(response.status, 200);
  assert.equal(requestedUrl, "https://api.groq.com/openai/v1/chat/completions");
});

test("06 authenticates the provider request with the configured Groq key", async (t) => {
  let authorization = "";
  const response = await withFetch(t, async (_url, options) => {
    authorization = options.headers.Authorization;
    return Response.json({ choices: [{ message: { content: '{"is_call":false,"contact_name":""}' } }] });
  }, () => call({ utterance: "hello" }));
  assert.equal(response.status, 200);
  assert.equal(authorization, "Bearer groq-contact-test-secret");
});

test("07 requests constrained JSON output with deterministic extraction settings", async (t) => {
  let payload;
  const response = await withFetch(t, async (_url, options) => {
    payload = JSON.parse(options.body);
    return Response.json({ choices: [{ message: { content: '{"is_call":false,"contact_name":""}' } }] });
  }, () => call({ utterance: "call Rahul" }));
  assert.equal(response.status, 200);
  assert.equal(payload.model, "openai/gpt-oss-120b");
  assert.deepEqual(payload.response_format, { type: "json_object" });
  assert.equal(payload.temperature, 0);
  assert.equal(payload.max_completion_tokens, 160);
  assert.equal(payload.messages[0].role, "system");
  assert.equal(payload.messages[1].role, "user");
});

test("08 returns a normalized contact name for a clear call intent", async (t) => {
  const response = await withFetch(t, async () => Response.json({
    choices: [{ message: { content: '{"is_call":true,"contact_name":"  Rahul  "}' } }]
  }), () => call({ utterance: "ರಾಹುಲ್ ಗೆ ಫೋನ್ ಮಾಡು" }));
  const data = await response.json();
  assert.equal(response.status, 200);
  assert.equal(data.success, true);
  assert.equal(data.is_call, true);
  assert.equal(data.contact_name, "Rahul");
  assert.equal(data.provider, "groq");
});

test("09 clears a provider-supplied name when the intent is not a call", async (t) => {
  const response = await withFetch(t, async () => Response.json({
    choices: [{ message: { content: '{"is_call":false,"contact_name":"Invented Person"}' } }]
  }), () => call({ utterance: "what is the weather" }));
  const data = await response.json();
  assert.equal(response.status, 200);
  assert.equal(data.is_call, false);
  assert.equal(data.contact_name, "");
});

test("10 accepts only the boolean true value for is_call", async (t) => {
  const response = await withFetch(t, async () => Response.json({
    choices: [{ message: { content: '{"is_call":"true","contact_name":"Rahul"}' } }]
  }), () => call({ utterance: "call Rahul" }));
  const data = await response.json();
  assert.equal(response.status, 200);
  assert.equal(data.is_call, false);
  assert.equal(data.contact_name, "");
});

test("11 caps an extracted contact name at 100 characters", async (t) => {
  const longName = "R".repeat(140);
  const response = await withFetch(t, async () => Response.json({
    choices: [{ message: { content: JSON.stringify({ is_call: true, contact_name: longName }) } }]
  }), () => call({ utterance: "call this contact" }));
  const data = await response.json();
  assert.equal(response.status, 200);
  assert.equal(data.contact_name.length, 100);
  assert.equal(data.contact_name, "R".repeat(100));
});

test("12 rejects malformed JSON returned by Groq", async (t) => {
  const response = await withFetch(t, async () => Response.json({
    choices: [{ message: { content: "not-json" } }]
  }), () => call({ utterance: "call Rahul" }));
  const data = await response.json();
  assert.equal(response.status, 502);
  assert.equal(data.error, "Groq returned invalid intent JSON");
});

test("13 maps a Groq rate-limit response to the gateway error contract", async (t) => {
  const response = await withFetch(t, async () => Response.json({
    error: { message: "provider rate limit detail" }
  }, { status: 429 }), () => call({ utterance: "call Rahul" }));
  const data = await response.json();
  assert.equal(response.status, 502);
  assert.equal(data.error, "Groq call-intent request failed");
  assert.equal(data.details, "provider rate limit detail");
  assert.equal(JSON.stringify(data).includes("groq-contact-test-secret"), false);
});

test("14 maps a Groq authentication failure without returning credentials", async (t) => {
  const response = await withFetch(t, async () => Response.json({
    error: { message: "invalid provider credential" }
  }, { status: 401 }), () => call({ utterance: "call Rahul" }));
  const data = await response.json();
  assert.equal(response.status, 502);
  assert.equal(data.error, "Groq call-intent request failed");
  assert.equal(JSON.stringify(data).includes("groq-contact-test-secret"), false);
});

test("15 maps an aborted Groq request to HTTP 504", async (t) => {
  const response = await withFetch(t, async () => {
    throw new DOMException("simulated timeout", "AbortError");
  }, () => call({ utterance: "call Rahul" }));
  const data = await response.json();
  assert.equal(response.status, 504);
  assert.equal(data.error, "Call-intent analysis failed");
  assert.match(data.details, /timed out after 12 seconds/);
});

test("16 maps a Groq network failure to HTTP 502 without exposing the API key", async (t) => {
  const response = await withFetch(t, async () => {
    throw new TypeError("simulated connection reset");
  }, () => call({ utterance: "call Rahul" }));
  const data = await response.json();
  assert.equal(response.status, 502);
  assert.equal(data.error, "Call-intent analysis failed");
  assert.equal(data.details, "simulated connection reset");
  assert.equal(JSON.stringify(data).includes("groq-contact-test-secret"), false);
});
