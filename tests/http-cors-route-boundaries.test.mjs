import test from "node:test";
import assert from "node:assert/strict";
import worker from "../worker.js";

const ALLOWED_ORIGINS = [
  "https://hrhemanth2006-oss.github.io",
  "capacitor://localhost",
  "https://localhost",
  "http://localhost"
];

function makeRequest(path, { method = "GET", origin, body } = {}) {
  const headers = new Headers();
  if (origin !== undefined) headers.set("Origin", origin);
  if (body !== undefined) headers.set("Content-Type", "application/json");
  const options = { method, headers };
  if (body !== undefined) options.body = JSON.stringify(body);
  return new Request(`https://jarvis-test.example${path}`, options);
}

test("GET /health returns the JARVIS health payload without requiring secrets", async () => {
  const response = await worker.fetch(makeRequest("/health"), {});
  const data = await response.json();

  assert.equal(response.status, 200);
  assert.deepEqual(data, {
    status: "online",
    assistant: "JARVIS",
    version: "9.2",
    newsSearch: true,
    geminiConfigured: false,
    groqConfigured: false,
    textModel: "gemini-3.5-flash-lite",
    liveModel: "models/gemini-3.8-live"
  });
  assert.equal(response.headers.get("Cache-Control"), "no-store");
});

test("GET / is an alias for the health endpoint", async () => {
  const response = await worker.fetch(makeRequest("/", {
    origin: "https://hrhemanth2006-oss.github.io"
  }), { GROQ_API_KEY: "groq-test-key" });
  const data = await response.json();

  assert.equal(response.status, 200);
  assert.equal(data.status, "online");
  assert.equal(data.assistant, "JARVIS");
  assert.equal(data.groqConfigured, true);
  assert.equal(response.headers.get("Access-Control-Allow-Origin"), ALLOWED_ORIGINS[0]);
});

test("GET to an unknown path returns a JSON 404 response", async () => {
  const response = await worker.fetch(makeRequest("/missing-route"), {});
  const data = await response.json();

  assert.equal(response.status, 404);
  assert.deepEqual(data, { error: "Not found" });
  assert.match(response.headers.get("Content-Type") || "", /application\/json/i);
});

test("POST to an unknown route returns 404 after the required brain key guard", async () => {
  const response = await worker.fetch(makeRequest("/missing-route", {
    method: "POST",
    body: {}
  }), { GEMINI_API_KEY: "gemini-test-key" });
  const data = await response.json();

  assert.equal(response.status, 404);
  assert.deepEqual(data, { error: "Not found" });
});

test("PUT requests are rejected with 405 before route processing", async () => {
  const response = await worker.fetch(makeRequest("/health", { method: "PUT" }), {});
  const data = await response.json();

  assert.equal(response.status, 405);
  assert.deepEqual(data, { error: "Method not allowed" });
});

test("DELETE requests are rejected with 405 before route processing", async () => {
  const response = await worker.fetch(makeRequest("/chat", { method: "DELETE" }), {});
  const data = await response.json();

  assert.equal(response.status, 405);
  assert.deepEqual(data, { error: "Method not allowed" });
});

test("HEAD requests are not silently treated as health GET requests", async () => {
  const response = await worker.fetch(makeRequest("/health", { method: "HEAD" }), {});

  assert.equal(response.status, 405);
  assert.equal(response.headers.get("Content-Type"), "application/json; charset=utf-8");
});

test("an unapproved Origin is rejected on GET without reflecting that Origin", async () => {
  const response = await worker.fetch(makeRequest("/health", {
    origin: "https://attacker.example"
  }), {});
  const data = await response.json();

  assert.equal(response.status, 403);
  assert.deepEqual(data, { error: "Forbidden origin" });
  assert.equal(response.headers.get("Access-Control-Allow-Origin"), null);
});

test("an unapproved Origin is rejected before OPTIONS preflight handling", async () => {
  const response = await worker.fetch(makeRequest("/chat", {
    method: "OPTIONS",
    origin: "https://attacker.example"
  }), {});

  assert.equal(response.status, 403);
  assert.equal(response.headers.get("Access-Control-Allow-Origin"), null);
});

test("an unapproved Origin cannot reach the Gemini provider on POST", async () => {
  const originalFetch = globalThis.fetch;
  let providerCalled = false;
  globalThis.fetch = async () => {
    providerCalled = true;
    throw new Error("Provider must not be called for a rejected Origin");
  };

  try {
    const response = await worker.fetch(makeRequest("/chat", {
      method: "POST",
      origin: "https://attacker.example",
      body: { message: "Do not process this" }
    }), {
      GEMINI_API_KEY: "gemini-test-key",
      MEMORY_DB: {
        prepare() {
          throw new Error("Rate limiter must not run for a rejected Origin");
        }
      },
      MEMORY_CURSOR_SECRET: "test-rate-limit-secret-with-at-least-32-bytes"
    });

    assert.equal(response.status, 403);
    assert.equal(providerCalled, false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("GitHub Pages Origin is echoed exactly in the CORS response", async () => {
  const origin = "https://hrhemanth2006-oss.github.io";
  const response = await worker.fetch(makeRequest("/health", { origin }), {});

  assert.equal(response.status, 200);
  assert.equal(response.headers.get("Access-Control-Allow-Origin"), origin);
  assert.equal(response.headers.get("Vary"), "Origin");
});

test("Capacitor localhost Origin is allowed for the Android app", async () => {
  const origin = "capacitor://localhost";
  const response = await worker.fetch(makeRequest("/health", { origin }), {});

  assert.equal(response.status, 200);
  assert.equal(response.headers.get("Access-Control-Allow-Origin"), origin);
});

test("HTTPS localhost Origin is allowed for local app development", async () => {
  const origin = "https://localhost";
  const response = await worker.fetch(makeRequest("/health", { origin }), {});

  assert.equal(response.status, 200);
  assert.equal(response.headers.get("Access-Control-Allow-Origin"), origin);
});

test("HTTP localhost Origin is allowed for local app development", async () => {
  const origin = "http://localhost";
  const response = await worker.fetch(makeRequest("/health", { origin }), {});

  assert.equal(response.status, 200);
  assert.equal(response.headers.get("Access-Control-Allow-Origin"), origin);
});

test("allowed OPTIONS preflight exposes only the configured methods and headers", async () => {
  const response = await worker.fetch(makeRequest("/chat", {
    method: "OPTIONS",
    origin: "https://hrhemanth2006-oss.github.io"
  }), {});

  assert.equal(response.status, 204);
  assert.equal(await response.text(), "");
  assert.equal(response.headers.get("Access-Control-Allow-Origin"), "https://hrhemanth2006-oss.github.io");
  assert.equal(response.headers.get("Access-Control-Allow-Methods"), "GET, POST, OPTIONS");
  assert.equal(response.headers.get("Access-Control-Allow-Headers"), "Content-Type, Authorization");
  assert.equal(response.headers.get("Access-Control-Max-Age"), "86400");
  assert.equal(response.headers.get("Vary"), "Origin");
});

test("OPTIONS without an Origin remains a valid preflight response without wildcard CORS", async () => {
  const response = await worker.fetch(makeRequest("/chat", { method: "OPTIONS" }), {});

  assert.equal(response.status, 204);
  assert.equal(response.headers.get("Access-Control-Allow-Origin"), null);
  assert.equal(response.headers.get("Access-Control-Allow-Methods"), "GET, POST, OPTIONS");
  assert.equal(response.headers.get("Vary"), "Origin");
});
