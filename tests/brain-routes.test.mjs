import test from "node:test";
import assert from "node:assert/strict";
import worker from "../worker.js";

function makeDb() {
  let count = 0;
  const statements = [];
  return {
    statements,
    prepare(sql) {
      statements.push(sql);
      return {
        bind(...values) {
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
    assert.equal(options.headers["x-goog-api-key"], "gemini-test-key");
    return Response.json({ candidates: [{ content: { parts: [{ text: "Gemini answer" }] } }] });
  };
  try {
    const response = await worker.fetch(makeRequest("/chat", { message: "ನಮಸ್ಕಾರ" }), {
      GEMINI_API_KEY: "gemini-test-key",
      GROQ_API_KEY: "groq-test-key",
      MEMORY_DB: makeDb()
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
      MEMORY_DB: makeDb()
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
      MEMORY_DB: makeDb()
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
      MEMORY_DB: makeDb()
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
      MEMORY_DB: failingDb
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
