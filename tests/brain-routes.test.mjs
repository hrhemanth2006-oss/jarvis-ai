import test from "node:test";
import assert from "node:assert/strict";
import worker from "../worker.js";

function makeDb() {
  let count = 0;
  const statements = [];
  return {
    statements,
    prepare(sql) {
      statements.push({ sql, values: null });
      return {
        bind(...values) {
          statements[statements.length - 1].values = values;
          return {
            async first() {
              if (sql.startsWith("INSERT INTO jarvis_api_rate_limits")) {
                count += 1;
                return { request_count: count };
              }
              return null;
            },
            async run() { return { meta: { changes: 1 } }; }
          };
        }
      };
    }
  };
}

function makeRequest(path, body) {
  return new Request("https://jarvis-test.example"+path, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Origin": "https://hrhemanth2006-oss.github.io",
      "CF-Connecting-IP": "203.0.113.9"
    },
    body: JSON.stringify(body)
  });
}

test("chat uses Gemini as the only provider even when Groq is configured", async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, options) => {
    calls.push(String(url));
    assert.match(String(url), /generativelanguage\.googleapis\.com/);
    assert.match(String(url), /\/v1beta\/models\/gemini-3\.5-flash-lite:generateContent$/);
    assert.equal(options.headers["x-goog-api-key"], "gemini-test-key");
    const payload = JSON.parse(options.body);
    assert.deepEqual(payload.generationConfig.thinkingConfig, { thinkingLevel: "low" });
    assert.equal("temperature" in payload.generationConfig, false);
    return Response.json({ candidates: [{ content: { parts: [{ text: "Gemini answer" }] } }] });
  };
  try {
    const response = await worker.fetch(makeRequest("/chat", { message: "ನಮಸ್ಕಾರ" }), {
      GEMINI_API_KEY: "gemini-test-key",
      GROQ_API_KEY: "groq-test-key",
      MEMORY_DB: makeDb(),
      MEMORY_CURSOR_SECRET: "test-rate-limit-secret-with-at-least-32-bytes"
    });
    const data = await response.json();
    assert.equal(response.status, 200);
    assert.equal(data.provider, "gemini");
    assert.equal(data.reply, "Gemini answer");
    assert.equal(calls.length, 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Friend Mode does not fall back to Groq when Gemini fails", async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url) => {
    calls.push(String(url));
    assert.match(String(url), /generativelanguage\.googleapis\.com/);
    return Response.json({ error: { message: "Gemini overloaded" } }, { status: 503 });
  };
  try {
    const response = await worker.fetch(makeRequest("/friend-chat", { message: "ನನ್ನ ಜೊತೆ ಮಾತಾಡು" }), {
      GEMINI_API_KEY: "gemini-test-key",
      GROQ_API_KEY: "groq-test-key",
      MEMORY_DB: makeDb(),
      MEMORY_CURSOR_SECRET: "test-rate-limit-secret-with-at-least-32-bytes"
    });
    const data = await response.json();
    assert.equal(response.status, 503);
    assert.match(data.error, /Groq fallback is disabled/);
    assert.equal(calls.length, 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("daily Gemini free-tier quota is not retried and is reported explicitly", async () => {
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => {
    calls += 1;
    return Response.json({
      error: {
        message: "Quota exceeded for generate_content_free_tier_requests per day",
        details: []
      }
    }, { status: 429 });
  };
  try {
    const response = await worker.fetch(makeRequest("/chat", { message: "Hello" }), {
      GEMINI_API_KEY: "gemini-test-key",
      GROQ_API_KEY: "groq-test-key",
      MEMORY_DB: makeDb(),
      MEMORY_CURSOR_SECRET: "test-rate-limit-secret-with-at-least-32-bytes"
    });
    const data = await response.json();
    assert.equal(response.status, 429);
    assert.equal(data.quota_exhausted, true);
    assert.equal(calls, 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Kannada news query selects Kannada RSS feeds", async () => {
  const originalFetch = globalThis.fetch;
  let requestedUrl = "";
  globalThis.fetch = async (url) => {
    requestedUrl = String(url);
    return new Response("<rss><channel><item><title>ಕರ್ನಾಟಕ ಸುದ್ದಿ</title><link>https://example.com/news</link></item></channel></rss>", {
      status: 200,
      headers: { "Content-Type": "application/rss+xml" }
    });
  };
  try {
    const response = await worker.fetch(makeRequest("/news", { query: "ಕರ್ನಾಟಕ ಸುದ್ದಿ" }), {
      GEMINI_API_KEY: "gemini-test-key",
      MEMORY_DB: makeDb(),
      MEMORY_CURSOR_SECRET: "test-rate-limit-secret-with-at-least-32-bytes"
    });
    const data = await response.json();
    assert.equal(response.status, 200);
    assert.match(requestedUrl, /hl=kn-IN/);
    assert.equal(data.news, true);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("rate limiter fails closed without exposing internal D1 errors", async () => {
  const originalFetch = globalThis.fetch;
  let providerCalled = false;
  globalThis.fetch = async () => {
    providerCalled = true;
    return Response.json({ candidates: [{ content: { parts: [{ text: "unexpected" }] } }] });
  };
  const failingDb = {
    prepare() {
      throw new Error("internal D1 schema detail must not be exposed");
    }
  };
  try {
    const response = await worker.fetch(makeRequest("/chat", { message: "Hello" }), {
      GEMINI_API_KEY: "gemini-test-key",
      MEMORY_DB: failingDb,
      MEMORY_CURSOR_SECRET: "test-rate-limit-secret-with-at-least-32-bytes"
    });
    const data = await response.json();
    assert.equal(response.status, 503);
    assert.equal(data.error, "AI request protection failed closed");
    assert.equal("details" in data, false);
    assert.equal(providerCalled, false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("rate-limit buckets use keyed hashes and combine the root and chat aliases", async () => {
  const originalFetch = globalThis.fetch;
  const db = makeDb();
  globalThis.fetch = async () => Response.json({
    candidates: [{ content: { parts: [{ text: "ok" }] } }]
  });
  const env = {
    GEMINI_API_KEY: "gemini-test-key",
    MEMORY_DB: db,
    MEMORY_CURSOR_SECRET: "test-rate-limit-secret-with-at-least-32-bytes"
  };
  try {
    const rootResponse = await worker.fetch(makeRequest("/", { message: "Hello" }), env);
    const chatResponse = await worker.fetch(makeRequest("/chat", { message: "Hello" }), env);
    assert.equal(rootResponse.status, 200);
    assert.equal(chatResponse.status, 200);
    const inserts = db.statements.filter(item => item.sql.startsWith("INSERT INTO jarvis_api_rate_limits"));
    assert.equal(inserts.length, 2);
    assert.equal(inserts[0].values[0], inserts[1].values[0]);
    assert.match(inserts[0].values[0], /^\/chat:[a-f0-9]{64}:\d+$/);
    assert.equal(inserts[0].values[0].includes("203.0.113.9"), false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("rate limiter fails closed when the HMAC secret or trusted client IP is absent", async () => {
  const originalFetch = globalThis.fetch;
  let providerCalled = false;
  globalThis.fetch = async () => {
    providerCalled = true;
    return Response.json({ candidates: [{ content: { parts: [{ text: "unexpected" }] } }] });
  };
  try {
    const missingSecret = await worker.fetch(makeRequest("/chat", { message: "Hello" }), {
      GEMINI_API_KEY: "gemini-test-key",
      MEMORY_DB: makeDb()
    });
    assert.equal(missingSecret.status, 503);
    const noIpRequest = new Request("https://jarvis-test.example/chat", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Origin": "https://hrhemanth2006-oss.github.io"
      },
      body: JSON.stringify({ message: "Hello" })
    });
    const missingIp = await worker.fetch(noIpRequest, {
      GEMINI_API_KEY: "gemini-test-key",
      MEMORY_DB: makeDb(),
      MEMORY_CURSOR_SECRET: "test-rate-limit-secret-with-at-least-32-bytes"
    });
    assert.equal(missingIp.status, 503);
    assert.equal(providerCalled, false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});


test("chat honors a long Gemini Retry-After instead of retrying early", async () => {
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => {
    calls += 1;
    return Response.json({ error: { message: "Temporary rate limit" } }, {
      status: 429,
      headers: { "Retry-After": "30" }
    });
  };
  try {
    const response = await worker.fetch(makeRequest("/chat", { message: "Hello" }), {
      GEMINI_API_KEY: "gemini-test-key",
      MEMORY_DB: makeDb(),
      MEMORY_CURSOR_SECRET: "test-rate-limit-secret-with-at-least-32-bytes"
    });
    const data = await response.json();
    assert.equal(response.status, 429);
    assert.equal(data.retry_after_seconds, 30);
    assert.equal(data.retryable, true);
    assert.equal(calls, 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});


test("collaboration does not retry Gemini before a long Retry-After", async () => {
  const originalFetch = globalThis.fetch;
  let geminiCalls = 0;
  globalThis.fetch = async (url) => {
    if (String(url).includes("generativelanguage.googleapis.com")) {
      geminiCalls += 1;
      return Response.json({ error: { message: "Temporary rate limit" } }, {
        status: 429,
        headers: { "Retry-After": "3600" }
      });
    }
    return Response.json({ choices: [{ message: { content: "Independent Groq analysis" } }] });
  };
  try {
    const response = await worker.fetch(makeRequest("/collaborate", { message: "Review this safely" }), {
      GEMINI_API_KEY: "gemini-test-key",
      GROQ_API_KEY: "groq-test-key",
      MEMORY_DB: makeDb(),
      MEMORY_CURSOR_SECRET: "test-rate-limit-secret-with-at-least-32-bytes"
    });
    const data = await response.json();
    assert.equal(response.status, 200);
    assert.equal(data.provider, "groq_fallback");
    assert.equal(data.fallback, true);
    assert.equal(data.stages.gemini_draft, "failed");
    assert.equal(geminiCalls, 1, "a one-hour Retry-After must stop the Gemini retry loop after the first attempt");
  } finally {
    globalThis.fetch = originalFetch;
  }
});


test("chat rate limit allows exactly 30 requests and rejects the 31st before calling Gemini", async () => {
  const originalFetch = globalThis.fetch;
  const originalNow = Date.now;
  const db = makeDb();
  let providerCalls = 0;
  Date.now = () => 1700000040000;
  globalThis.fetch = async () => {
    providerCalls += 1;
    return Response.json({
      candidates: [{ content: { parts: [{ text: "ok" }] } }]
    });
  };
  const env = {
    GEMINI_API_KEY: "gemini-test-key",
    MEMORY_DB: db,
    MEMORY_CURSOR_SECRET: "test-rate-limit-secret-with-at-least-32-bytes"
  };
  try {
    const statuses = [];
    for (let requestNumber = 0; requestNumber < 31; requestNumber += 1) {
      const response = await worker.fetch(
        makeRequest("/chat", { message: "boundary check" }),
        env
      );
      statuses.push(response.status);
      if (requestNumber === 30) {
        const data = await response.json();
        assert.equal(data.retry_after_seconds, 60);
      }
    }
    assert.deepEqual(statuses.slice(0, 30), Array(30).fill(200));
    assert.equal(statuses[30], 429);
    assert.equal(providerCalls, 30, "the over-limit request must not reach Gemini");
    const inserts = db.statements.filter(item =>
      item.sql.startsWith("INSERT INTO jarvis_api_rate_limits")
    );
    assert.equal(inserts.length, 31, "every request must consume exactly one rate-limit slot");
  } finally {
    globalThis.fetch = originalFetch;
    Date.now = originalNow;
  }
});


test("rate limiter fails closed when D1 returns an invalid request counter", async () => {
  const originalFetch = globalThis.fetch;
  let providerCalled = false;
  globalThis.fetch = async () => {
    providerCalled = true;
    return Response.json({
      candidates: [{ content: { parts: [{ text: "unexpected" }] } }]
    });
  };
  const invalidCounterDb = {
    prepare() {
      return {
        bind() {
          return { async first() { return null; } };
        }
      };
    }
  };
  try {
    const response = await worker.fetch(makeRequest("/chat", { message: "Hello" }), {
      GEMINI_API_KEY: "gemini-test-key",
      MEMORY_DB: invalidCounterDb,
      MEMORY_CURSOR_SECRET: "test-rate-limit-secret-with-at-least-32-bytes"
    });
    const data = await response.json();
    assert.equal(response.status, 503);
    assert.equal(data.error, "AI request protection failed closed");
    assert.equal(providerCalled, false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});


test("chat does not repeat a long Gemini timeout and reports the configured budget", async () => {
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => {
    calls += 1;
    throw new DOMException("simulated timeout", "AbortError");
  };
  try {
    const response = await worker.fetch(makeRequest("/chat", { message: "Hello" }), {
      GEMINI_API_KEY: "gemini-test-key",
      MEMORY_DB: makeDb(),
      MEMORY_CURSOR_SECRET: "test-rate-limit-secret-with-at-least-32-bytes"
    });
    const data = await response.json();
    assert.equal(response.status, 504);
    assert.equal(data.provider, "gemini");
    assert.equal(data.model, "gemini-3.5-flash-lite");
    assert.equal(data.thinking_level, "low");
    assert.equal(data.attempt_count, 1);
    assert.equal(data.timeout_ms, 25000);
    assert.equal(data.total_budget_ms, 30000);
    assert.match(data.details, /timeout retries are disabled/);
    assert.equal(calls, 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("chat returns a single-attempt timeout diagnostic with request timing", async () => {
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => {
    calls += 1;
    throw new DOMException("simulated timeout", "AbortError");
  };
  try {
    const response = await worker.fetch(makeRequest("/chat", { message: "Hello" }), {
      GEMINI_API_KEY: "gemini-test-key",
      MEMORY_DB: makeDb(),
      MEMORY_CURSOR_SECRET: "test-rate-limit-secret-with-at-least-32-bytes"
    });
    const data = await response.json();
    assert.equal(response.status, 504);
    assert.equal(data.provider, "gemini");
    assert.equal(data.model, "gemini-3.5-flash-lite");
    assert.equal(data.thinking_level, "low");
    assert.equal(data.attempt_count, 1);
    assert.equal(data.timeout_ms, 25000);
    assert.equal(typeof data.elapsed_ms, "number");
    assert.equal(data.total_budget_ms, 30000);
    assert.equal(data.request_id, "unavailable");
    assert.equal(calls, 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("chat retries a first-attempt network error and returns the Gemini answer", async () => {
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => {
    calls += 1;
    if (calls === 1) throw new TypeError("simulated connection reset");
    return Response.json({ candidates: [{ content: { parts: [{ text: "Network recovered" }] } }] });
  };
  try {
    const response = await worker.fetch(makeRequest("/chat", { message: "Hello" }), {
      GEMINI_API_KEY: "gemini-test-key",
      MEMORY_DB: makeDb(),
      MEMORY_CURSOR_SECRET: "test-rate-limit-secret-with-at-least-32-bytes"
    });
    const data = await response.json();
    assert.equal(response.status, 200);
    assert.equal(data.reply, "Network recovered");
    assert.equal(data.attempt_count, 2);
    assert.equal(calls, 2);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("chat returns 502 with attempt diagnostics after repeated network errors", async () => {
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => {
    calls += 1;
    throw new TypeError("simulated connection reset");
  };
  try {
    const response = await worker.fetch(makeRequest("/chat", { message: "Hello" }), {
      GEMINI_API_KEY: "gemini-test-key",
      MEMORY_DB: makeDb(),
      MEMORY_CURSOR_SECRET: "test-rate-limit-secret-with-at-least-32-bytes"
    });
    const data = await response.json();
    assert.equal(response.status, 502);
    assert.equal(data.provider, "gemini");
    assert.equal(data.attempt_count, 2);
    assert.match(data.details, /connection reset/);
    assert.equal(calls, 2);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("chat retries a transient Gemini 503 and succeeds without changing provider", async () => {
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => {
    calls += 1;
    if (calls === 1) return Response.json({ error: { message: "Gemini overloaded" } }, { status: 503 });
    return Response.json({ candidates: [{ content: { parts: [{ text: "Gemini recovered" }] } }] });
  };
  try {
    const response = await worker.fetch(makeRequest("/chat", { message: "Hello" }), {
      GEMINI_API_KEY: "gemini-test-key",
      GROQ_API_KEY: "groq-test-key",
      MEMORY_DB: makeDb(),
      MEMORY_CURSOR_SECRET: "test-rate-limit-secret-with-at-least-32-bytes"
    });
    const data = await response.json();
    assert.equal(response.status, 200);
    assert.equal(data.provider, "gemini");
    assert.equal(data.reply, "Gemini recovered");
    assert.equal(data.attempt_count, 2);
    assert.equal(calls, 2);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("chat does not retry a Gemini authentication failure", async () => {
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => {
    calls += 1;
    return Response.json({ error: { message: "API key invalid" } }, { status: 401 });
  };
  try {
    const response = await worker.fetch(makeRequest("/chat", { message: "Hello" }), {
      GEMINI_API_KEY: "invalid-gemini-test-key",
      MEMORY_DB: makeDb(),
      MEMORY_CURSOR_SECRET: "test-rate-limit-secret-with-at-least-32-bytes"
    });
    const data = await response.json();
    assert.equal(response.status, 401);
    assert.equal(data.attempt_count, 1);
    assert.equal(data.retryable, false);
    assert.equal(calls, 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("chat does not retry a non-transient Gemini 400 response", async () => {
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => {
    calls += 1;
    return Response.json({ error: { message: "Invalid request payload" } }, { status: 400 });
  };
  try {
    const response = await worker.fetch(makeRequest("/chat", { message: "Hello" }), {
      GEMINI_API_KEY: "gemini-test-key",
      MEMORY_DB: makeDb(),
      MEMORY_CURSOR_SECRET: "test-rate-limit-secret-with-at-least-32-bytes"
    });
    const data = await response.json();
    assert.equal(response.status, 400);
    assert.equal(data.attempt_count, 1);
    assert.equal(data.retryable, false);
    assert.equal(calls, 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("chat reports an empty Gemini candidate without making a duplicate request", async () => {
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => {
    calls += 1;
    return Response.json({ candidates: [{ content: { parts: [{ text: "   " }] } }] });
  };
  try {
    const response = await worker.fetch(makeRequest("/chat", { message: "Hello" }), {
      GEMINI_API_KEY: "gemini-test-key",
      MEMORY_DB: makeDb(),
      MEMORY_CURSOR_SECRET: "test-rate-limit-secret-with-at-least-32-bytes"
    });
    const data = await response.json();
    assert.equal(response.status, 502);
    assert.match(data.details, /empty answer/);
    assert.equal(data.attempt_count, 1);
    assert.equal(calls, 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});


test("chat aborts the real Gemini fetch when the per-attempt timeout fires", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const originalFetch = globalThis.fetch;
  let calls = 0;
  let signalObserved = false;
  let markFetchStarted;
  const fetchStarted = new Promise(resolve => { markFetchStarted = resolve; });
  globalThis.fetch = async (_url, options) => {
    calls += 1;
    return new Promise((_resolve, reject) => {
      signalObserved = options.signal instanceof AbortSignal;
      options.signal.addEventListener("abort", () => {
        reject(new DOMException("The operation was aborted", "AbortError"));
      }, { once: true });
      markFetchStarted();
    });
  };
  try {
    const responsePromise = worker.fetch(makeRequest("/chat", { message: "Hello" }), {
      GEMINI_API_KEY: "gemini-test-key",
      MEMORY_DB: makeDb(),
      MEMORY_CURSOR_SECRET: "test-rate-limit-secret-with-at-least-32-bytes"
    });
    await fetchStarted;
    t.mock.timers.tick(25000);
    const response = await responsePromise;
    const data = await response.json();
    assert.equal(response.status, 504);
    assert.equal(data.timeout_ms, 25000);
    assert.equal(data.attempt_count, 1);
    assert.equal(data.retryable, true);
    assert.equal(signalObserved, true);
    assert.equal(calls, 1, "an aborted provider request must not be retried");
  } finally {
    globalThis.fetch = originalFetch;
    t.mock.timers.reset();
  }
});

test("chat parses an HTTP-date Retry-After and returns its remaining delay", async () => {
  const originalFetch = globalThis.fetch;
  const originalNow = Date.now;
  const fixedNow = 1700000000000;
  let calls = 0;
  Date.now = () => fixedNow;
  globalThis.fetch = async () => {
    calls += 1;
    return Response.json({ error: { message: "Temporary rate limit" } }, {
      status: 429,
      headers: { "Retry-After": new Date(fixedNow + 60000).toUTCString() }
    });
  };
  try {
    const response = await worker.fetch(makeRequest("/chat", { message: "Hello" }), {
      GEMINI_API_KEY: "gemini-test-key",
      MEMORY_DB: makeDb(),
      MEMORY_CURSOR_SECRET: "test-rate-limit-secret-with-at-least-32-bytes"
    });
    const data = await response.json();
    assert.equal(response.status, 429);
    assert.equal(data.retry_after_seconds, 60);
    assert.equal(data.retryable, true);
    assert.equal(calls, 1, "a Retry-After outside the request budget must prevent an early retry");
  } finally {
    globalThis.fetch = originalFetch;
    Date.now = originalNow;
  }
});

test("chat preserves the first transient HTTP failure when the second attempt times out", async () => {
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => {
    calls += 1;
    if (calls === 1) {
      return Response.json({ error: { message: "Gemini temporarily overloaded" } }, { status: 503 });
    }
    throw new DOMException("simulated timeout", "AbortError");
  };
  try {
    const response = await worker.fetch(makeRequest("/chat", { message: "Hello" }), {
      GEMINI_API_KEY: "gemini-test-key",
      MEMORY_DB: makeDb(),
      MEMORY_CURSOR_SECRET: "test-rate-limit-secret-with-at-least-32-bytes"
    });
    const data = await response.json();
    assert.equal(response.status, 504);
    assert.equal(data.provider, "gemini");
    assert.equal(data.model, "gemini-3.5-flash-lite");
    assert.equal(data.thinking_level, "low");
    assert.equal(data.attempt_count, 2);
    assert.equal(data.retry_performed, true);
    assert.equal(data.retry_policy, "transient_http_or_network_only");
    assert.equal(data.attempt_history.length, 2);
    assert.deepEqual(data.attempt_history.map(item => item.http_status), [503, null]);
    assert.deepEqual(data.attempt_history.map(item => item.outcome), ["http_error", "timeout"]);
    assert.equal(data.attempt_history[0].retry_reason, "transient_http_503");
    assert.equal(data.attempt_history[1].retry_reason, "timeout_retry_disabled");
    assert.equal(data.attempt_history[1].timeout_ms, 25000);
    assert.equal(calls, 2);
  } finally {
    globalThis.fetch = originalFetch;
  }
});


test("Gemini model-access diagnostic verifies key and model without generating content", async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, options) => {
    calls.push({ url: String(url), method: options.method, headers: options.headers });
    return Response.json({
      name: "models/gemini-3.5-flash-lite",
      displayName: "Gemini 3.8 Flash",
      supportedGenerationMethods: ["generateContent", "countTokens"]
    });
  };
  try {
    const response = await worker.fetch(makeRequest("/diagnostics/gemini-model", {}), {
      GEMINI_API_KEY: "gemini-test-key",
      MEMORY_DB: makeDb(),
      MEMORY_CURSOR_SECRET: "test-rate-limit-secret-with-at-least-32-bytes"
    });
    const data = await response.json();
    assert.equal(response.status, 200);
    assert.equal(data.diagnostic, "gemini_model_access");
    assert.equal(data.accessible, true);
    assert.equal(data.model, "gemini-3.5-flash-lite");
    assert.deepEqual(data.supported_generation_methods, ["generateContent", "countTokens"]);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].method, "GET");
    assert.match(calls[0].url, /\/v1beta\/models\/gemini-3\.5-flash-lite$/);
    assert.equal(calls[0].headers["x-goog-api-key"], "gemini-test-key");
    assert.equal("contents" in JSON.parse(calls[0].body || "{}"), false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Gemini model-access diagnostic reports upstream 404 without exposing provider details", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => Response.json({
    error: { code: 404, status: "NOT_FOUND", message: "Sensitive provider detail" }
  }, { status: 404 });
  try {
    const response = await worker.fetch(makeRequest("/diagnostics/gemini-model", {}), {
      GEMINI_API_KEY: "gemini-test-key",
      MEMORY_DB: makeDb(),
      MEMORY_CURSOR_SECRET: "test-rate-limit-secret-with-at-least-32-bytes"
    });
    const data = await response.json();
    assert.equal(response.status, 502);
    assert.equal(data.upstream_http_status, 404);
    assert.equal(data.upstream_status, "NOT_FOUND");
    assert.equal(data.upstream_code, 404);
    assert.equal("message" in data, false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
