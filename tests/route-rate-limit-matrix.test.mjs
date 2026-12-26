import { test as nodeTest } from "node:test";
import assert from "node:assert/strict";
import worker from "../worker.js";

const NOW_MS = 1_700_000_040_000;
const ORIGIN = "https://hrhemanth2006-oss.github.io";
const SECRET = "test-rate-limit-secret-with-at-least-32-bytes";

function makeDb({ forcedCounter, throwOnFirst = false } = {}) {
  const counts = new Map();
  const statements = [];
  return {
    counts,
    statements,
    prepare(sql) {
      return {
        bind(...values) {
          statements.push({ sql, values });
          return {
            async first() {
              if (!sql.startsWith("INSERT INTO jarvis_api_rate_limits")) return null;
              if (throwOnFirst) throw new Error("private D1 diagnostic");
              const key = values[0];
              const next = (counts.get(key) || 0) + 1;
              counts.set(key, next);
              return { request_count: forcedCounter === undefined ? next : forcedCounter };
            },
            async run() {
              statements.push({ sql, values, operation: "run" });
              return { meta: { changes: 1 } };
            }
          };
        }
      };
    }
  };
}

function makeEnv(db = makeDb(), overrides = {}) {
  return {
    GEMINI_API_KEY: "gemini-test-key",
    GROQ_API_KEY: "groq-test-key",
    MEMORY_DB: db,
    MEMORY_CURSOR_SECRET: SECRET,
    ...overrides
  };
}

function providerResponse(url) {
  if (url.includes("/v1beta/auth_tokens")) return Response.json({ name: "test-live-token" });
  if (url.includes("generativelanguage.googleapis.com")) {
    return Response.json({ candidates: [{ content: { parts: [{ text: "JARVIS test response" }] } }] });
  }
  if (url.includes("api.groq.com")) {
    return Response.json({ choices: [{ message: { content: JSON.stringify({ is_call: false, contact_name: "" }) } }] });
  }
  if (url.includes("news.google.com") || url.includes("bing.com/news")) {
    return new Response("<rss><channel><item><title>Test headline</title><link>https://example.test/news</link></item></channel></rss>", {
      status: 200,
      headers: { "Content-Type": "application/rss+xml" }
    });
  }
  throw new Error("Unexpected provider URL in rate-limit test: " + url);
}

let providerCalls = 0;
function installTestRuntime(t) {
  const originalFetch = globalThis.fetch;
  const originalNow = Date.now;
  const originalRandom = Math.random;
  providerCalls = 0;
  globalThis.fetch = async (url) => {
    providerCalls += 1;
    return providerResponse(String(url));
  };
  Date.now = () => NOW_MS;
  Math.random = () => 0.5;
  t.after(() => {
    globalThis.fetch = originalFetch;
    Date.now = originalNow;
    Math.random = originalRandom;
  });
}

function test(name, fn) {
  nodeTest(name, async (t) => {
    installTestRuntime(t);
    await fn(t);
  });
}

function requestFor(path, ip = "203.0.113.9") {
  const bodies = {
    "/": { message: "hello" },
    "/chat": { message: "hello" },
    "/friend-chat": { message: "hello" },
    "/news": { query: "technology" },
    "/token": {},
    "/contact-intent": { utterance: "do not call anyone" }
  };
  return new Request("https://jarvis.test" + path, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Origin: ORIGIN,
      "CF-Connecting-IP": ip
    },
    body: JSON.stringify(bodies[path] || {})
  });
}

async function invoke(path, env, ip) {
  return worker.fetch(requestFor(path, ip), env);
}

test("01 Friend Mode permits exactly 20 requests and blocks request 21", async () => {
  const db = makeDb();
  const env = makeEnv(db);
  for (let i = 0; i < 20; i += 1) assert.equal((await invoke("/friend-chat", env)).status, 200);
  assert.equal((await invoke("/friend-chat", env)).status, 429);
  assert.equal(providerCalls, 20);
});

test("02 News permits exactly 12 requests and blocks request 13", async () => {
  const db = makeDb();
  const env = makeEnv(db);
  for (let i = 0; i < 12; i += 1) assert.equal((await invoke("/news", env)).status, 200);
  assert.equal((await invoke("/news", env)).status, 429);
  assert.equal(providerCalls, 12);
});

test("03 Live token route permits exactly 10 requests and blocks request 11", async () => {
  const db = makeDb();
  const env = makeEnv(db);
  for (let i = 0; i < 10; i += 1) assert.equal((await invoke("/token", env)).status, 200);
  assert.equal((await invoke("/token", env)).status, 429);
  assert.equal(providerCalls, 10);
});

test("04 Contact intent permits exactly 30 requests and blocks request 31", async () => {
  const db = makeDb();
  const env = makeEnv(db);
  for (let i = 0; i < 30; i += 1) assert.equal((await invoke("/contact-intent", env)).status, 200);
  assert.equal((await invoke("/contact-intent", env)).status, 429);
  assert.equal(providerCalls, 30);
});

test("05 each protected route receives its own independent bucket namespace", async () => {
  const db = makeDb();
  const env = makeEnv(db);
  for (const path of ["/friend-chat", "/news", "/token", "/contact-intent"]) {
    assert.equal((await invoke(path, env)).status, 200);
  }
  const keys = [...db.counts.keys()];
  assert.deepEqual(keys.map((key) => key.split(":")[0]).sort(), [
    "/contact-intent", "/friend-chat", "/news", "/token"
  ]);
  assert.equal(new Set(keys).size, 4);
});

test("06 chat and Friend Mode buckets do not consume each other's quota", async () => {
  const db = makeDb();
  const env = makeEnv(db);
  assert.equal((await invoke("/chat", env)).status, 200);
  assert.equal((await invoke("/friend-chat", env)).status, 200);
  assert.equal(db.counts.size, 2);
  assert.ok([...db.counts.keys()].some((key) => key.startsWith("/chat:")));
  assert.ok([...db.counts.keys()].some((key) => key.startsWith("/friend-chat:")));
});

test("07 different trusted client IPs receive different bucket hashes", async () => {
  const db = makeDb();
  const env = makeEnv(db);
  assert.equal((await invoke("/chat", env, "203.0.113.9")).status, 200);
  assert.equal((await invoke("/chat", env, "203.0.113.10")).status, 200);
  const keys = [...db.counts.keys()];
  assert.equal(keys.length, 2);
  assert.notEqual(keys[0].split(":")[1], keys[1].split(":")[1]);
});

test("08 the same client IP and route produce a stable keyed bucket hash", async () => {
  const db = makeDb();
  const env = makeEnv(db);
  await invoke("/chat", env, "203.0.113.9");
  await invoke("/chat", env, "203.0.113.9");
  assert.equal(db.counts.size, 1);
  assert.equal([...db.counts.values()][0], 2);
});

test("09 surrounding whitespace is trimmed before deriving the client IP hash", async () => {
  const db = makeDb();
  const env = makeEnv(db);
  await invoke("/chat", env, " 203.0.113.9 ");
  await invoke("/chat", env, "203.0.113.9");
  assert.equal(db.counts.size, 1);
  assert.equal([...db.counts.values()][0], 2);
});

test("10 rejects a trusted client IP longer than 64 characters without provider access", async () => {
  const db = makeDb();
  const env = makeEnv(db);
  const response = await invoke("/chat", env, "x".repeat(65));
  const data = await response.json();
  assert.equal(response.status, 503);
  assert.equal(data.error, "AI request protection is temporarily unavailable");
  assert.equal(db.counts.size, 0);
  assert.equal(providerCalls, 0);
});

test("11 accepts a trusted client IP exactly 64 characters long", async () => {
  const db = makeDb();
  const env = makeEnv(db);
  assert.equal((await invoke("/chat", env, "x".repeat(64))).status, 200);
  assert.equal(db.counts.size, 1);
});

test("12 accepts a 32-character multibyte HMAC secret under the configured length policy", async () => {
  const db = makeDb();
  const env = makeEnv(db, { MEMORY_CURSOR_SECRET: "é".repeat(32) });
  assert.equal((await invoke("/chat", env)).status, 200);
  assert.equal(db.counts.size, 1);
});

test("13 rejects a 31-byte HMAC secret and fails closed before provider access", async () => {
  const db = makeDb();
  const env = makeEnv(db, { MEMORY_CURSOR_SECRET: "x".repeat(31) });
  const response = await invoke("/chat", env);
  assert.equal(response.status, 503);
  assert.equal(db.counts.size, 0);
  assert.equal(providerCalls, 0);
});

test("14 reports one second remaining at the final second of a rate-limit window", async () => {
  const originalNow = Date.now;
  Date.now = () => NOW_MS + 59_000;
  try {
    const db = makeDb({ forcedCounter: 31 });
    const response = await invoke("/chat", makeEnv(db));
    const data = await response.json();
    assert.equal(response.status, 429);
    assert.equal(data.retry_after_seconds, 1);
    assert.equal(providerCalls, 0);
  } finally {
    Date.now = originalNow;
  }
});

test("15 rejects a non-numeric D1 request counter without reaching the provider", async () => {
  const db = makeDb({ forcedCounter: "not-a-number" });
  const response = await invoke("/chat", makeEnv(db));
  const data = await response.json();
  assert.equal(response.status, 503);
  assert.equal(data.error, "AI request protection failed closed");
  assert.equal(providerCalls, 0);
});

test("16 performs stale-bucket cleanup only on the one-percent sampling path", async () => {
  const db = makeDb();
  const env = makeEnv(db);
  Math.random = () => 0.001;
  assert.equal((await invoke("/chat", env)).status, 200);
  const cleanup = db.statements.find((entry) => entry.sql.startsWith("DELETE FROM jarvis_api_rate_limits"));
  assert.ok(cleanup);
  assert.deepEqual(cleanup.values, [Math.floor(NOW_MS / 60_000) * 60 - 3600]);
});
