import test from "node:test";
import assert from "node:assert/strict";
import worker from "../worker.js";
import { webcrypto } from "node:crypto";

if (!globalThis.crypto) globalThis.crypto = webcrypto;

const TOKEN = "a".repeat(64);
const VAULT_A = "a".repeat(64);
const VAULT_B = "b".repeat(64);
const NOW = Math.floor(Date.now() / 1000);

async function sha256(value) {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(bytes)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

const TOKEN_HASH = await sha256(TOKEN);

function makeEnv({ vaultId = VAULT_A, expiresAt = NOW + 3600, rows = [] } = {}) {
  const normalizedRows = rows.map((row, index) => ({ ...row, memory_seq: Number.isSafeInteger(row.memory_seq) ? row.memory_seq : index + 1, deleted_seq: row.deleted_seq ?? null }));
  const counters = new Map();
  for (const row of normalizedRows) counters.set(row.vault_id, Math.max(counters.get(row.vault_id) || 0, row.memory_seq, row.deleted_seq || 0));
  const state = { rows: normalizedRows, inserted: [], deleted: [], statements: [], counters };
  const db = {
    prepare(sql) {
      const statement = {
        sql,
        values: [],
        bind(...values) { this.values = values; return this; },
        async first() {
          state.statements.push({ sql: this.sql, values: [...this.values] });
          if (this.sql.includes("FROM jarvis_sessions")) {
            return this.values[0] === TOKEN_HASH ? { vault_id: vaultId, expires_at: expiresAt } : null;
          }
          if (this.sql.includes("FROM jarvis_memory_counters")) return { last_seq: state.counters.get(this.values[0]) || 0 };
          return null;
        },
        async all() {
          state.statements.push({ sql: this.sql, values: [...this.values] });
          if (!this.sql.includes("FROM jarvis_memories")) return { results: [] };
          return { results: state.rows.filter((row) => row.vault_id === this.values[0]).map(({ memory_id, encrypted_payload, iv, created_at, updated_at }) => ({ memory_id, encrypted_payload, iv, created_at, updated_at })) };
        },
        async run() {
          state.statements.push({ sql: this.sql, values: [...this.values] });
          return { meta: { changes: 0 } };
        }
      };
      return statement;
    },
    async batch(statements) {
      const results = [];
      for (const statement of statements) {
        state.statements.push({ sql: statement.sql, values: [...statement.values] });
        if (statement.sql.startsWith("INSERT INTO jarvis_memory_counters")) {
          const [rowVaultId] = statement.values;
          const next = (state.counters.get(rowVaultId) || 0) + 1;
          state.counters.set(rowVaultId, next);
          results.push({ meta: { changes: 1 } });
        } else if (statement.sql.startsWith("INSERT INTO jarvis_memories")) {
          const [memoryId, rowVaultId, encryptedPayload, iv, createdAt, updatedAt] = statement.values;
          const row = { memory_id: memoryId, vault_id: rowVaultId, encrypted_payload: encryptedPayload, iv, created_at: createdAt, updated_at: updatedAt, memory_seq: state.counters.get(rowVaultId), deleted_seq: null };
          state.rows.push(row);
          state.inserted.push(row);
          results.push({ meta: { changes: 1 } });
        } else if (statement.sql.startsWith("UPDATE jarvis_memories SET deleted_seq")) {
          const [rowVaultId, memoryId, targetVaultId] = statement.values;
          const row = state.rows.find((item) => item.memory_id === memoryId && item.vault_id === targetVaultId && item.deleted_seq == null);
          const changes = row ? 1 : 0;
          if (row) row.deleted_seq = state.counters.get(rowVaultId);
          state.deleted.push({ memoryId, rowVaultId: targetVaultId, changes });
          results.push({ meta: { changes } });
        } else {
          results.push({ meta: { changes: 0 } });
        }
      }
      return results;
    }
  };
  return { MEMORY_DB: db, MEMORY_CURSOR_SECRET: "jarvis-security-test-cursor-secret-32-bytes", __state: state };
}

async function call(env, { path = "/memory/items/list", method = "POST", body = {}, rawBody, authorization = "Bearer " + TOKEN, origin } = {}) {
  const headers = {};
  if (!["GET", "HEAD", "OPTIONS"].includes(method)) headers["Content-Type"] = "application/json";
  if (authorization !== null) headers.Authorization = authorization;
  if (origin) headers.Origin = origin;
  const init = { method, headers };
  if (rawBody !== undefined) init.body = rawBody;
  else if (!["GET", "HEAD", "OPTIONS"].includes(method)) init.body = JSON.stringify(body);
  return worker.fetch(new Request("https://jarvis.test" + path, init), env);
}

async function responseJson(response) { return response.json(); }

test("01 returns 503 when the memory database binding is missing", async () => {
  assert.equal((await call({})).status, 503);
});
test("02 rejects malformed JSON before querying the database", async () => {
  const env = makeEnv(); const response = await call(env, { rawBody: "{" });
  assert.equal(response.status, 400); assert.equal(env.__state.statements.length, 0);
});
test("03 does not expose memory endpoints through GET routing", async () => {
  assert.equal((await call(makeEnv(), { method: "GET" })).status, 404);
});
test("04 rejects PUT requests to memory endpoints", async () => {
  assert.equal((await call(makeEnv(), { method: "PUT" })).status, 405);
});
test("05 rejects requests from an unapproved origin", async () => {
  assert.equal((await call(makeEnv(), { origin: "https://attacker.example" })).status, 403);
});
test("06 does not grant CORS access to an unapproved origin", async () => {
  const response = await call(makeEnv(), { origin: "https://attacker.example" });
  assert.equal(response.headers.get("Access-Control-Allow-Origin"), null);
});
test("07 answers preflight for the approved JARVIS web origin", async () => {
  const response = await call(makeEnv(), { method: "OPTIONS", origin: "https://hrhemanth2006-oss.github.io" });
  assert.equal(response.status, 204);
  assert.equal(response.headers.get("Access-Control-Allow-Origin"), "https://hrhemanth2006-oss.github.io");
  assert.match(response.headers.get("Access-Control-Allow-Headers"), /Authorization/);
});
test("08 rejects preflight from an unapproved origin", async () => {
  assert.equal((await call(makeEnv(), { method: "OPTIONS", origin: "https://evil.example" })).status, 403);
});
test("09 returns 404 for an unknown memory route", async () => {
  assert.equal((await call(makeEnv(), { path: "/memory/items/export" })).status, 404);
});
test("10 sends no-store on authenticated memory responses", async () => {
  assert.equal((await call(makeEnv())).headers.get("Cache-Control"), "no-store");
});
test("11 labels memory responses as JSON", async () => {
  assert.match((await call(makeEnv())).headers.get("Content-Type"), /application\/json/i);
});
test("12 rejects lowercase bearer scheme", async () => {
  assert.equal((await call(makeEnv(), { authorization: "bearer " + TOKEN })).status, 401);
});
test("13 rejects multiple spaces after the bearer scheme", async () => {
  assert.equal((await call(makeEnv(), { authorization: "Bearer  " + TOKEN })).status, 401);
});
test("14 rejects uppercase hexadecimal bearer tokens", async () => {
  assert.equal((await call(makeEnv(), { authorization: "Bearer " + "A".repeat(64) })).status, 401);
});
test("15 does not query sessions when the bearer token format is invalid", async () => {
  const env = makeEnv(); await call(env, { authorization: "Bearer short" });
  assert.equal(env.__state.statements.length, 0);
});
test("16 hashes the bearer token before using it in the session query", async () => {
  const env = makeEnv(); await call(env);
  const query = env.__state.statements.find((entry) => entry.sql.includes("FROM jarvis_sessions"));
  assert.ok(query); assert.equal(query.values[0], TOKEN_HASH); assert.notEqual(query.values[0], TOKEN);
});
test("17 does not expose the vault identifier in list response items", async () => {
  const row = { memory_id: "00000000-0000-4000-8000-000000000001", vault_id: VAULT_A, encrypted_payload: "encrypted-payload-value", iv: "abcdefghijklmnop", created_at: NOW, updated_at: NOW };
  const payload = await responseJson(await call(makeEnv({ rows: [row] })));
  assert.equal(Object.hasOwn(payload.items[0], "vault_id"), false);
});
test("18 does not expose the bearer token in list response data", async () => {
  const payload = await responseJson(await call(makeEnv()));
  assert.equal(JSON.stringify(payload).includes(TOKEN), false);
});
test("19 rejects encrypted memory payloads shorter than the minimum", async () => {
  assert.equal((await call(makeEnv(), { path: "/memory/items/save", body: { encrypted_payload: "too-short", iv: "abcdefghijklmnop" } })).status, 400);
});
test("20 rejects encrypted memory payloads above the maximum", async () => {
  assert.equal((await call(makeEnv(), { path: "/memory/items/save", body: { encrypted_payload: "x".repeat(100001), iv: "abcdefghijklmnop" } })).status, 400);
});
test("21 rejects malformed initialization vectors on save", async () => {
  const env = makeEnv(); const response = await call(env, { path: "/memory/items/save", body: { encrypted_payload: "x".repeat(20), iv: "bad iv!" } });
  assert.equal(response.status, 400); assert.equal(env.__state.inserted.length, 0);
});
test("22 saves valid encrypted payload only under the authenticated vault", async () => {
  const env = makeEnv({ vaultId: VAULT_B });
  const response = await call(env, { path: "/memory/items/save", body: { encrypted_payload: "e".repeat(32), iv: "abcdefghijklmnop" } });
  const payload = await responseJson(response);
  assert.equal(response.status, 201); assert.equal(env.__state.inserted.length, 1);
  assert.equal(env.__state.inserted[0].vault_id, VAULT_B); assert.equal(payload.memory_id, env.__state.inserted[0].memory_id);
  assert.equal(Object.hasOwn(payload, "encrypted_payload"), false);
});
test("23 rejects malformed memory identifiers on delete", async () => {
  const env = makeEnv(); const response = await call(env, { path: "/memory/items/delete", body: { memory_id: "not-a-uuid" } });
  assert.equal(response.status, 400); assert.equal(env.__state.deleted.length, 0);
});
test("24 scopes deletion to the authenticated vault", async () => {
  const memoryId = "00000000-0000-4000-8000-000000000001";
  const env = makeEnv({ vaultId: VAULT_A, rows: [{ memory_id: memoryId, vault_id: VAULT_B }] });
  const response = await call(env, { path: "/memory/items/delete", body: { memory_id: memoryId } });
  const payload = await responseJson(response);
  assert.equal(response.status, 200); assert.equal(payload.deleted, false);
  assert.equal(env.__state.rows.length, 1); assert.equal(env.__state.rows[0].vault_id, VAULT_B);
  assert.deepEqual(env.__state.deleted[0], { memoryId, rowVaultId: VAULT_A, changes: 0 });
});

test("25 rejects a session whose expiry equals the current second", async () => {
  const env = makeEnv({ expiresAt: Math.floor(Date.now() / 1000) });
  const response = await call(env, { path: "/memory/items/list" });
  assert.equal(response.status, 401);
});
