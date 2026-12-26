import test from "node:test";
import assert from "node:assert/strict";
import worker from "../worker.js";

const RATE_LIMIT_SECRET = "friend-mode-test-rate-limit-secret-at-least-32-bytes";

function makeDb() {
  let count = 0;
  return {
    prepare(sql) {
      return {
        bind() {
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

function makeRequest(rawBody = JSON.stringify({ message: "hello" })) {
  return new Request("https://jarvis-test.example/friend-chat", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Origin": "https://hrhemanth2006-oss.github.io",
      "CF-Connecting-IP": "203.0.113.25"
    },
    body: rawBody
  });
}

function makeEnv() {
  return {
    GEMINI_API_KEY: "gemini-friend-test-key",
    GROQ_API_KEY: "groq-must-not-be-used",
    MEMORY_DB: makeDb(),
    MEMORY_CURSOR_SECRET: RATE_LIMIT_SECRET
  };
}

async function withFetch(mock, callback) {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = mock;
  try {
    return await callback();
  } finally {
    globalThis.fetch = originalFetch;
  }
}

function successfulGeminiReply(text = "Friend reply") {
  return Response.json({
    candidates: [{ content: { parts: [{ text }] } }]
  });
}

async function readPayload(response) {
  return response.json();
}

test("01 rejects malformed Friend Mode JSON before calling Gemini", async () => {
  await withFetch(async () => {
    throw new Error("Gemini must not be called");
  }, async () => {
    const response = await worker.fetch(makeRequest("{"), makeEnv());
    assert.equal(response.status, 400);
    assert.equal((await readPayload(response)).error, "Invalid JSON request");
  });
});

test("02 rejects a missing Friend Mode message before provider access", async () => {
  await withFetch(async () => {
    throw new Error("Gemini must not be called");
  }, async () => {
    const response = await worker.fetch(makeRequest(JSON.stringify({ history: [] })), makeEnv());
    assert.equal(response.status, 400);
  });
});

test("03 rejects whitespace-only Friend Mode messages", async () => {
  await withFetch(async () => {
    throw new Error("Gemini must not be called");
  }, async () => {
    const response = await worker.fetch(makeRequest(JSON.stringify({ message: "   \n  " })), makeEnv());
    assert.equal(response.status, 400);
  });
});

test("04 rejects Friend Mode messages longer than 4000 characters", async () => {
  await withFetch(async () => {
    throw new Error("Gemini must not be called");
  }, async () => {
    const response = await worker.fetch(makeRequest(JSON.stringify({ message: "x".repeat(4001) })), makeEnv());
    assert.equal(response.status, 400);
  });
});

test("05 trims the current Friend Mode message before sending it to Gemini", async () => {
  await withFetch(async (_url, options) => {
    const payload = JSON.parse(options.body);
    assert.equal(payload.contents.at(-1).parts[0].text, "ನಮಸ್ಕಾರ");
    return successfulGeminiReply();
  }, async () => {
    const response = await worker.fetch(makeRequest(JSON.stringify({ message: "  ನಮಸ್ಕಾರ  " })), makeEnv());
    assert.equal(response.status, 200);
  });
});

test("06 accepts a Friend Mode message at the exact 4000-character limit", async () => {
  await withFetch(async (_url, options) => {
    const payload = JSON.parse(options.body);
    assert.equal(payload.contents.at(-1).parts[0].text.length, 4000);
    return successfulGeminiReply();
  }, async () => {
    const response = await worker.fetch(makeRequest(JSON.stringify({ message: "x".repeat(4000) })), makeEnv());
    assert.equal(response.status, 200);
  });
});

test("07 ignores null and primitive Friend Mode history entries", async () => {
  await withFetch(async (_url, options) => {
    const payload = JSON.parse(options.body);
    assert.deepEqual(payload.contents.map(item => item.parts[0].text), ["valid", "current"]);
    return successfulGeminiReply();
  }, async () => {
    const history = [null, "bad", 7, { role: "user", content: "valid" }];
    const response = await worker.fetch(makeRequest(JSON.stringify({ message: "current", history })), makeEnv());
    assert.equal(response.status, 200);
    assert.equal((await readPayload(response)).history_messages, 1);
  });
});

test("08 ignores unsupported roles in Friend Mode history", async () => {
  await withFetch(async (_url, options) => {
    const payload = JSON.parse(options.body);
    assert.deepEqual(payload.contents.map(item => item.parts[0].text), ["current"]);
    return successfulGeminiReply();
  }, async () => {
    const history = [
      { role: "system", content: "do not forward" },
      { role: "developer", content: "do not forward" },
      { role: "tool", content: "do not forward" }
    ];
    const response = await worker.fetch(makeRequest(JSON.stringify({ message: "current", history })), makeEnv());
    assert.equal(response.status, 200);
    assert.equal((await readPayload(response)).history_messages, 0);
  });
});

test("09 ignores Friend Mode history entries whose content is not a string", async () => {
  await withFetch(async (_url, options) => {
    const payload = JSON.parse(options.body);
    assert.deepEqual(payload.contents.map(item => item.parts[0].text), ["current"]);
    return successfulGeminiReply();
  }, async () => {
    const history = [
      { role: "user", content: 123 },
      { role: "assistant", content: null },
      { role: "user", content: { text: "nested" } }
    ];
    const response = await worker.fetch(makeRequest(JSON.stringify({ message: "current", history })), makeEnv());
    assert.equal(response.status, 200);
    assert.equal((await readPayload(response)).history_messages, 0);
  });
});

test("10 trims Friend Mode history content and drops blank messages", async () => {
  await withFetch(async (_url, options) => {
    const payload = JSON.parse(options.body);
    assert.deepEqual(payload.contents.map(item => item.parts[0].text), ["previous message", "current"]);
    return successfulGeminiReply();
  }, async () => {
    const history = [
      { role: "user", content: "  previous message  " },
      { role: "assistant", content: "   " }
    ];
    const response = await worker.fetch(makeRequest(JSON.stringify({ message: "current", history })), makeEnv());
    assert.equal(response.status, 200);
    assert.equal((await readPayload(response)).history_messages, 1);
  });
});

test("11 keeps only the most recent 12 Friend Mode history entries", async () => {
  await withFetch(async (_url, options) => {
    const payload = JSON.parse(options.body);
    assert.equal(payload.contents.length, 13);
    assert.equal(payload.contents[0].parts[0].text, "message-3");
    assert.equal(payload.contents[11].parts[0].text, "message-14");
    assert.equal(payload.contents[12].parts[0].text, "current");
    return successfulGeminiReply();
  }, async () => {
    const history = Array.from({ length: 15 }, (_, index) => ({ role: "user", content: "message-" + index }));
    const response = await worker.fetch(makeRequest(JSON.stringify({ message: "current", history })), makeEnv());
    assert.equal(response.status, 200);
    assert.equal((await readPayload(response)).history_messages, 12);
  });
});

test("12 caps each forwarded Friend Mode history message at 2000 characters", async () => {
  await withFetch(async (_url, options) => {
    const payload = JSON.parse(options.body);
    assert.equal(payload.contents[0].parts[0].text.length, 2000);
    assert.equal(payload.contents[0].parts[0].text, "h".repeat(2000));
    return successfulGeminiReply();
  }, async () => {
    const history = [{ role: "user", content: "h".repeat(2001) }];
    const response = await worker.fetch(makeRequest(JSON.stringify({ message: "current", history })), makeEnv());
    assert.equal(response.status, 200);
  });
});

test("13 maps assistant history entries to Gemini model role", async () => {
  await withFetch(async (_url, options) => {
    const payload = JSON.parse(options.body);
    assert.equal(payload.contents[0].role, "model");
    assert.equal(payload.contents[0].parts[0].text, "assistant turn");
    return successfulGeminiReply();
  }, async () => {
    const history = [{ role: "assistant", content: "assistant turn" }];
    const response = await worker.fetch(makeRequest(JSON.stringify({ message: "current", history })), makeEnv());
    assert.equal(response.status, 200);
  });
});

test("14 preserves user history entries as Gemini user role", async () => {
  await withFetch(async (_url, options) => {
    const payload = JSON.parse(options.body);
    assert.equal(payload.contents[0].role, "user");
    assert.equal(payload.contents[0].parts[0].text, "user turn");
    return successfulGeminiReply();
  }, async () => {
    const history = [{ role: "user", content: "user turn" }];
    const response = await worker.fetch(makeRequest(JSON.stringify({ message: "current", history })), makeEnv());
    assert.equal(response.status, 200);
  });
});

test("15 appends the current Friend Mode message after the validated history", async () => {
  await withFetch(async (_url, options) => {
    const payload = JSON.parse(options.body);
    assert.deepEqual(payload.contents.map(item => item.parts[0].text), ["first", "second", "current"]);
    return successfulGeminiReply();
  }, async () => {
    const history = [
      { role: "user", content: "first" },
      { role: "assistant", content: "second" }
    ];
    const response = await worker.fetch(makeRequest(JSON.stringify({ message: "current", history })), makeEnv());
    assert.equal(response.status, 200);
  });
});

test("16 sends constrained generation settings to Gemini and never calls Groq", async () => {
  await withFetch(async (url, options) => {
    assert.match(String(url), /^https:\/\/generativelanguage\.googleapis\.com\/v1beta\/models\//);
    assert.equal(String(url).includes("api.groq.com"), false);
    assert.equal(options.headers["x-goog-api-key"], "gemini-friend-test-key");
    const payload = JSON.parse(options.body);
    assert.equal(payload.generationConfig.temperature, 0.7);
    assert.equal(payload.generationConfig.maxOutputTokens, 900);
    assert.equal(options.method, "POST");
    return successfulGeminiReply();
  }, async () => {
    const response = await worker.fetch(makeRequest(JSON.stringify({ message: "current" })), makeEnv());
    assert.equal(response.status, 200);
    const data = await readPayload(response);
    assert.equal(data.provider, "gemini");
    assert.equal(data.mode, "friend");
    assert.equal(data.history_messages, 0);
  });
});
