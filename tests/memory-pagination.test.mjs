import test from "node:test";
import assert from "node:assert/strict";
import worker from "../worker.js";
import { webcrypto } from "node:crypto";

if (!globalThis.crypto) globalThis.crypto = webcrypto;

const TOKEN = "a".repeat(64);
const TOKEN_HASH = await sha256(TOKEN);
const VAULT_A = "a".repeat(64);
const VAULT_B = "b".repeat(64);
const NOW = Math.floor(Date.now() / 1000);
const CURSOR_SECRET = "jarvis-test-memory-cursor-secret-32-bytes";


async function makeSignedCursor(payload, secret = CURSOR_SECRET) {
  const encoded = Buffer.from(JSON.stringify({ session_token_hash: TOKEN_HASH, ...payload })).toString("base64url");
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const signature = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(encoded));
  return encoded + "." + Buffer.from(signature).toString("base64url");
}

async function sha256(value) {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function makeRows(count, vaultId = VAULT_A) {
  return Array.from({ length: count }, (_, index) => ({
    memory_id: index.toString(16).padStart(8, "0") + "-0000-4000-8000-" + index.toString(16).padStart(12, "0"),
    vault_id: vaultId,
    encrypted_payload: "x".repeat(24),
    iv: "abcdefghijklmnop",
    created_at: NOW - index,
    updated_at: NOW - Math.floor(index / 2),
    memory_seq: index + 1,
    deleted_seq: null
  }));
}

function makeEnv({ rows = makeRows(5), tombstones = [], expiresAt = NOW + 3600, vaultId = VAULT_A, validTokenHashes = [TOKEN_HASH], sessionVaults = null, cursorSecret = CURSOR_SECRET, afterCounterRead = null } = {}) {
  const statements = [];
  const db = {
    prepare(sql) {
      const statement = {
        sql,
        values: [],
        bind(...values) { this.values = values; return this; },
        async first() {
          if (this.sql.includes("FROM jarvis_sessions")) {
            const [hash] = this.values;
            if (sessionVaults && Object.hasOwn(sessionVaults, hash)) return { vault_id: sessionVaults[hash], expires_at: expiresAt };
            return validTokenHashes.includes(hash) ? { vault_id: vaultId, expires_at: expiresAt } : null;
          }
          if (this.sql.includes("FROM jarvis_memory_counters")) {
            const [vaultId] = this.values;
            const scoped = [...rows, ...tombstones].filter((row) => row.vault_id === vaultId);
            const lastSeq = scoped.length ? Math.max(...scoped.flatMap((row) => [row.memory_seq || 0, row.deleted_seq || 0])) : 0;
            if (afterCounterRead) await afterCounterRead({ rows, tombstones, vaultId, lastSeq });
            return lastSeq ? { last_seq: lastSeq } : null;
          }
          return null;
        },
        async all() {
          if (!this.sql.includes("FROM jarvis_memories")) return { results: [] };
          const [vaultA, vaultB, snapshotSeq, deletedBoundary, ...tail] = this.values;
          let selected = [...rows, ...tombstones].filter((row) => (row.vault_id === vaultA || row.vault_id === vaultB)
            && Number(row.memory_seq || 0) <= snapshotSeq
            && (row.deleted_seq == null || Number(row.deleted_seq) > deletedBoundary));
          const hasLastSequence = this.sql.includes("memory_seq<?");
          if (hasLastSequence) selected = selected.filter((row) => Number(row.memory_seq) < tail[0]);
          selected.sort((a, b) => Number(b.memory_seq) - Number(a.memory_seq));
          const limit = tail[hasLastSequence ? 1 : 0];
          statements.push({ sql: this.sql, values: [...this.values] });
          return { results: selected.slice(0, limit).map(({ memory_id, encrypted_payload, iv, created_at, updated_at, memory_seq }) => ({ memory_id, encrypted_payload, iv, created_at, updated_at, memory_seq })) };
        }
      };
      return statement;
    }
  };
  return { MEMORY_DB: db, MEMORY_CURSOR_SECRET: cursorSecret, __rows: rows, __tombstones: tombstones, __statements: statements };
}

async function call(env, body = {}, authorization = "Bearer " + TOKEN) {
  const headers = { "Content-Type": "application/json" };
  if (authorization !== null) headers.Authorization = authorization;
  const request = new Request("https://jarvis.test/memory/items/list", {
    method: "POST",
    headers,
    body: JSON.stringify(body)
  });
  return worker.fetch(request, env);
}

async function json(response) {
  return response.json();
}

test("01 rejects missing bearer token", async () => {
  const response = await call(makeEnv(), {}, null);
  assert.equal(response.status, 401);
});

test("02 rejects malformed bearer token", async () => {
  const response = await call(makeEnv(), {}, "Bearer not-a-token");
  assert.equal(response.status, 401);
});

test("03 rejects a session whose token hash is unknown", async () => {
  const response = await call(makeEnv(), {}, "Bearer " + "c".repeat(64));
  assert.equal(response.status, 401);
});

test("04 rejects an expired session", async () => {
  const response = await call(makeEnv({ expiresAt: NOW - 1 }));
  assert.equal(response.status, 401);
});

test("05 rejects page_size zero", async () => {
  const response = await call(makeEnv(), { page_size: 0 });
  assert.equal(response.status, 400);
});

test("06 rejects negative page_size", async () => {
  const response = await call(makeEnv(), { page_size: -1 });
  assert.equal(response.status, 400);
});

test("07 rejects page_size above 100", async () => {
  const response = await call(makeEnv(), { page_size: 101 });
  assert.equal(response.status, 400);
});

test("08 rejects fractional page_size", async () => {
  const response = await call(makeEnv(), { page_size: 1.5 });
  assert.equal(response.status, 400);
});

test("09 rejects string page_size", async () => {
  const response = await call(makeEnv(), { page_size: "10" });
  assert.equal(response.status, 400);
});

test("10 accepts page_size one", async () => {
  const payload = await json(await call(makeEnv(), { page_size: 1 }));
  assert.equal(payload.items.length, 1);
});

test("11 accepts page_size one hundred", async () => {
  const payload = await json(await call(makeEnv({ rows: makeRows(120) }), { page_size: 100 }));
  assert.equal(payload.items.length, 100);
  assert.ok(payload.next_cursor);
});

test("12 defaults page_size to one hundred", async () => {
  const payload = await json(await call(makeEnv({ rows: makeRows(120) })));
  assert.equal(payload.page_size, 100);
  assert.equal(payload.items.length, 100);
});

test("13 returns an empty page for an empty vault", async () => {
  const payload = await json(await call(makeEnv({ rows: [] })));
  assert.deepEqual(payload.items, []);
  assert.equal(payload.next_cursor, null);
});

test("14 accepts an explicit null cursor as the first page", async () => {
  const payload = await json(await call(makeEnv(), { cursor: null }));
  assert.equal(payload.items.length, 5);
});

test("15 rejects a non-object cursor", async () => {
  const response = await call(makeEnv(), { cursor: "bad" });
  assert.equal(response.status, 400);
});

test("16 rejects a cursor with a negative updated_at", async () => {
  const response = await call(makeEnv(), { cursor: { updated_at: -1, memory_id: "00000000-0000-4000-8000-000000000001" } });
  assert.equal(response.status, 400);
});

test("17 rejects a fractional cursor timestamp", async () => {
  const response = await call(makeEnv(), { cursor: { updated_at: 1.25, memory_id: "00000000-0000-4000-8000-000000000001" } });
  assert.equal(response.status, 400);
});

test("18 rejects an unsafe cursor timestamp", async () => {
  const response = await call(makeEnv(), { cursor: { updated_at: Number.MAX_SAFE_INTEGER + 1, memory_id: "00000000-0000-4000-8000-000000000001" } });
  assert.equal(response.status, 400);
});

test("19 rejects a cursor missing memory_id", async () => {
  const response = await call(makeEnv(), { cursor: { updated_at: NOW } });
  assert.equal(response.status, 400);
});

test("20 rejects a malformed cursor memory_id", async () => {
  const response = await call(makeEnv(), { cursor: { updated_at: NOW, memory_id: "not-a-uuid" } });
  assert.equal(response.status, 400);
});

test("21 orders records by immutable sequence descending when timestamps are equal", async () => {
  const rows = [
    { ...makeRows(1)[0], memory_id: "00000000-0000-4000-8000-000000000001", memory_seq: 1, updated_at: NOW },
    { ...makeRows(1)[0], memory_id: "00000000-0000-4000-8000-000000000002", memory_seq: 2, updated_at: NOW }
  ];
  const payload = await json(await call(makeEnv({ rows }), { page_size: 10 }));
  assert.deepEqual(payload.items.map((row) => row.memory_id), [
    "00000000-0000-4000-8000-000000000002",
    "00000000-0000-4000-8000-000000000001"
  ]);
});

test("22 traverses multiple pages without duplicate IDs", async () => {
  const env = makeEnv({ rows: makeRows(23) });
  const seen = [];
  let cursor = null;
  do {
    const body = { page_size: 4 };
    if (cursor) body.cursor = cursor;
    const payload = await json(await call(env, body));
    seen.push(...payload.items.map((row) => row.memory_id));
    cursor = payload.next_cursor;
  } while (cursor);
  assert.equal(seen.length, 23);
  assert.equal(new Set(seen).size, 23);
});

test("23 does not return another vault's rows", async () => {
  const rows = [...makeRows(3, VAULT_A), ...makeRows(4, VAULT_B)];
  const payload = await json(await call(makeEnv({ rows }), { page_size: 20 }));
  assert.equal(payload.items.length, 3);
  assert.deepEqual(
    payload.items.map((row) => row.memory_id).sort(),
    makeRows(3, VAULT_A).map((row) => row.memory_id).sort()
  );
});

test("24 uses a vault-scoped keyset query and bounded LIMIT", async () => {
  const env = makeEnv({ rows: makeRows(150) });
  await call(env, { page_size: 100 });
  const query = env.__statements.at(-1);
  assert.match(query.sql, /WHERE vault_id=\?/);
  assert.match(query.sql, /ORDER BY memory_seq DESC LIMIT \?/);
  assert.match(query.sql, /memory_seq<=\?/);
  assert.equal(query.values.at(-1), 101);
});

test("25 snapshot excludes records inserted after the first page", async () => {
  const env = makeEnv({ rows: makeRows(250) });
  const first = await json(await call(env, { page_size: 100 }));
  const inserted = { ...makeRows(1)[0], memory_id: "ffffffff-ffff-4fff-8fff-ffffffffffff", memory_seq: 251 };
  env.__rows.push(inserted);
  const seen = [...first.items.map((row) => row.memory_id)];
  let cursor = first.next_cursor;
  while (cursor) { const page = await json(await call(env, { page_size: 100, cursor })); seen.push(...page.items.map((row) => row.memory_id)); cursor = page.next_cursor; }
  assert.equal(seen.length, 250);
  assert.ok(!seen.includes(inserted.memory_id));
});

test("26 snapshot retains a record tombstoned after the first page", async () => {
  const env = makeEnv({ rows: makeRows(250) });
  const first = await json(await call(env, { page_size: 100 }));
  const target = env.__rows.find((row) => row.memory_seq === 150);
  target.deleted_seq = 251;
  const seen = [...first.items.map((row) => row.memory_id)];
  let cursor = first.next_cursor;
  while (cursor) { const page = await json(await call(env, { page_size: 100, cursor })); seen.push(...page.items.map((row) => row.memory_id)); cursor = page.next_cursor; }
  assert.ok(seen.includes(target.memory_id));
});

test("27 snapshot excludes a record tombstoned before the first page", async () => {
  const rows = makeRows(250);
  rows.find((row) => row.memory_seq === 150).deleted_seq = 250;
  const env = makeEnv({ rows });
  const first = await json(await call(env, { page_size: 100 }));
  const seen = [...first.items.map((row) => row.memory_id)];
  let cursor = first.next_cursor;
  while (cursor) { const page = await json(await call(env, { page_size: 100, cursor })); seen.push(...page.items.map((row) => row.memory_id)); cursor = page.next_cursor; }
  assert.equal(seen.length, 249);
});

test("28 rejects a tampered snapshot cursor", async () => {
  const env = makeEnv({ rows: makeRows(150) });
  const first = await json(await call(env, { page_size: 100 }));
  const token = first.next_cursor.snapshot_token;
  const cursor = { ...first.next_cursor, snapshot_token: (token[0] === "A" ? "B" : "A") + token.slice(1) };
  const response = await call(env, { page_size: 100, cursor });
  assert.equal(response.status, 400);
});

test("29 rejects a snapshot cursor reused with another authenticated session", async () => {
  const alternateToken = "d".repeat(64);
  const env = makeEnv({ rows: makeRows(150), validTokenHashes: [TOKEN_HASH, await sha256(alternateToken)] });
  const first = await json(await call(env, { page_size: 100 }));
  const response = await call(env, { page_size: 100, cursor: first.next_cursor }, "Bearer " + alternateToken);
  assert.equal(response.status, 400);
});

test("30 rejects a snapshot cursor presented from a different vault session", async () => {
  const alternateToken = "e".repeat(64);
  const alternateHash = await sha256(alternateToken);
  const env = makeEnv({ rows: makeRows(150), validTokenHashes: [TOKEN_HASH, alternateHash], sessionVaults: { [TOKEN_HASH]: VAULT_A, [alternateHash]: VAULT_B } });
  const first = await json(await call(env, { page_size: 100 }));
  const response = await call(env, { page_size: 100, cursor: first.next_cursor }, "Bearer " + alternateToken);
  assert.equal(response.status, 400);
});

test("31 rejects an oversized signed snapshot token before decoding", async () => {
  const env = makeEnv({ rows: makeRows(150) });
  const first = await json(await call(env, { page_size: 100 }));
  const cursor = { ...first.next_cursor, snapshot_token: "A".repeat(2049) };
  const response = await call(env, { page_size: 100, cursor });
  assert.equal(response.status, 400);
});

test("32 rejects a cursor whose outer memory ID differs from its signed payload", async () => {
  const env = makeEnv({ rows: makeRows(150) });
  const first = await json(await call(env, { page_size: 100 }));
  const cursor = { ...first.next_cursor, memory_id: "00000000-0000-4000-8000-000000000099" };
  const response = await call(env, { page_size: 100, cursor });
  assert.equal(response.status, 400);
});

test("33 keeps snapshot pages strictly below the last sequence", async () => {
  const env = makeEnv({ rows: makeRows(150) });
  const first = await json(await call(env, { page_size: 100 }));
  const response = await json(await call(env, { page_size: 100, cursor: first.next_cursor }));
  assert.ok(response.items.every((row) => row.memory_seq <= 50));
});

test("34 preserves an empty snapshot when the vault counter is zero", async () => {
  const env = makeEnv({ rows: [] });
  const payload = await json(await call(env, { page_size: 10 }));
  assert.deepEqual(payload.items, []);
  assert.equal(payload.next_cursor, null);
  assert.equal(payload.consistency, "snapshot");
});

test("35 excludes rows with a sequence above the captured watermark", async () => {
  const env = makeEnv({ rows: makeRows(3) });
  const first = await json(await call(env, { page_size: 1 }));
  const afterWatermark = { ...makeRows(1)[0], memory_id: "ffffffff-ffff-4fff-8fff-ffffffffffff", memory_seq: 4 };
  env.__rows.push(afterWatermark);
  const cursor = first.next_cursor;
  const page = await json(await call(env, { page_size: 10, cursor }));
  assert.ok(!page.items.some((row) => row.memory_id === afterWatermark.memory_id));
});

test("36 includes a row tombstoned strictly after the snapshot watermark", async () => {
  const env = makeEnv({ rows: makeRows(3) });
  const first = await json(await call(env, { page_size: 1 }));
  const target = env.__rows.find((row) => row.memory_seq === 1);
  target.deleted_seq = 4;
  const page = await json(await call(env, { page_size: 10, cursor: first.next_cursor }));
  assert.ok(page.items.some((row) => row.memory_id === target.memory_id));
});


test("37 rejects a snapshot token without a signature segment", async () => {
  const env = makeEnv({ rows: makeRows(150) });
  const first = await json(await call(env, { page_size: 100 }));
  const cursor = { ...first.next_cursor, snapshot_token: "only-one-segment" };
  const response = await call(env, { page_size: 100, cursor });
  assert.equal(response.status, 400);
});

test("38 rejects a snapshot token with extra signature segments", async () => {
  const env = makeEnv({ rows: makeRows(150) });
  const first = await json(await call(env, { page_size: 100 }));
  const cursor = { ...first.next_cursor, snapshot_token: first.next_cursor.snapshot_token + ".extra" };
  const response = await call(env, { page_size: 100, cursor });
  assert.equal(response.status, 400);
});

test("39 rejects a snapshot token with an invalid signature encoding", async () => {
  const env = makeEnv({ rows: makeRows(150) });
  const first = await json(await call(env, { page_size: 100 }));
  const tokenParts = first.next_cursor.snapshot_token.split(".");
  const cursor = { ...first.next_cursor, snapshot_token: tokenParts[0] + ".%%%" };
  const response = await call(env, { page_size: 100, cursor });
  assert.equal(response.status, 400);
});

test("40 rejects a snapshot cursor when the authenticated session belongs to another vault", async () => {
  const alternateToken = "f".repeat(64);
  const alternateHash = await sha256(alternateToken);
  const env = makeEnv({
    rows: [...makeRows(150, VAULT_A), ...makeRows(2, VAULT_B)],
    validTokenHashes: [TOKEN_HASH, alternateHash],
    sessionVaults: { [TOKEN_HASH]: VAULT_A, [alternateHash]: VAULT_B }
  });
  const first = await json(await call(env, { page_size: 100 }));
  const response = await call(env, { page_size: 100, cursor: first.next_cursor }, "Bearer " + alternateToken);
  assert.equal(response.status, 400);
});

test("41 rejects a session expiring at the current second", async () => {
  const response = await call(makeEnv({ expiresAt: Math.floor(Date.now() / 1000) }));
  assert.equal(response.status, 401);
});

test("42 keeps legacy cursors explicitly marked as legacy", async () => {
  const env = makeEnv({ rows: makeRows(5) });
  const payload = await json(await call(env, {
    page_size: 2,
    cursor: { updated_at: NOW + 1, memory_id: "ffffffff-ffff-4fff-8fff-ffffffffffff" }
  }));
  assert.equal(payload.consistency, "legacy");
  assert.ok(payload.items.length <= 2);
  if (payload.next_cursor) assert.equal(Object.hasOwn(payload.next_cursor, "snapshot_token"), false);
});

test("43 signs only snapshot metadata and never embeds encrypted memory payloads", async () => {
  const env = makeEnv({ rows: makeRows(150) });
  const first = await json(await call(env, { page_size: 100 }));
  const encodedPayload = first.next_cursor.snapshot_token.split(".")[0];
  const decoded = JSON.parse(Buffer.from(encodedPayload, "base64url").toString("utf8"));
  assert.equal(decoded.vault_id, VAULT_A);
  assert.equal(decoded.snapshot_seq, 150);
  assert.equal(decoded.last_memory_seq, 51);
  assert.equal(Object.hasOwn(decoded, "encrypted_payload"), false);
  assert.equal(Object.hasOwn(decoded, "iv"), false);
});

test("44 returns no continuation cursor when the result count exactly matches page size", async () => {
  const payload = await json(await call(makeEnv({ rows: makeRows(5) }), { page_size: 5 }));
  assert.equal(payload.items.length, 5);
  assert.equal(payload.next_cursor, null);
});


test("45 rejects a signed cursor with an unsupported version", async () => {
  const env = makeEnv({ rows: makeRows(150) });
  const token = await makeSignedCursor({ v: 3, vault_id: VAULT_A, snapshot_seq: 150, last_memory_seq: 50, last_memory_id: makeRows(1)[0].memory_id, expires_at: NOW + 3600 });
  const response = await call(env, { page_size: 10, cursor: { memory_id: makeRows(1)[0].memory_id, snapshot_token: token } });
  assert.equal(response.status, 400);
});

test("46 rejects a signed cursor with a negative snapshot watermark", async () => {
  const env = makeEnv({ rows: makeRows(150) });
  const id = makeRows(1)[0].memory_id;
  const token = await makeSignedCursor({ v: 2, vault_id: VAULT_A, snapshot_seq: -1, last_memory_seq: 0, last_memory_id: id, expires_at: NOW + 3600 });
  const response = await call(env, { page_size: 10, cursor: { memory_id: id, snapshot_token: token } });
  assert.equal(response.status, 400);
});

test("47 rejects a signed cursor whose last sequence exceeds its snapshot watermark", async () => {
  const env = makeEnv({ rows: makeRows(150) });
  const id = makeRows(1)[0].memory_id;
  const token = await makeSignedCursor({ v: 2, vault_id: VAULT_A, snapshot_seq: 10, last_memory_seq: 11, last_memory_id: id, expires_at: NOW + 3600 });
  const response = await call(env, { page_size: 10, cursor: { memory_id: id, snapshot_token: token } });
  assert.equal(response.status, 400);
});

test("48 rejects a signed cursor with a non-integer sequence value", async () => {
  const env = makeEnv({ rows: makeRows(150) });
  const id = makeRows(1)[0].memory_id;
  const token = await makeSignedCursor({ v: 2, vault_id: VAULT_A, snapshot_seq: 10.5, last_memory_seq: 5, last_memory_id: id, expires_at: NOW + 3600 });
  const response = await call(env, { page_size: 10, cursor: { memory_id: id, snapshot_token: token } });
  assert.equal(response.status, 400);
});

test("49 rejects a signed cursor with a missing last memory ID", async () => {
  const env = makeEnv({ rows: makeRows(150) });
  const token = await makeSignedCursor({ v: 2, vault_id: VAULT_A, snapshot_seq: 150, last_memory_seq: 50, expires_at: NOW + 3600 });
  const response = await call(env, { page_size: 10, cursor: { memory_id: makeRows(1)[0].memory_id, snapshot_token: token } });
  assert.equal(response.status, 400);
});

test("50 rejects a signed cursor with an unsafe expiry timestamp", async () => {
  const env = makeEnv({ rows: makeRows(150) });
  const id = makeRows(1)[0].memory_id;
  const token = await makeSignedCursor({ v: 2, vault_id: VAULT_A, snapshot_seq: 150, last_memory_seq: 50, last_memory_id: id, expires_at: Number.MAX_SAFE_INTEGER + 1 });
  const response = await call(env, { page_size: 10, cursor: { memory_id: id, snapshot_token: token } });
  assert.equal(response.status, 400);
});

test("51 rejects a signed cursor whose expiry differs from the authenticated session", async () => {
  const env = makeEnv({ rows: makeRows(150), expiresAt: NOW + 3600 });
  const id = makeRows(1)[0].memory_id;
  const token = await makeSignedCursor({ v: 2, vault_id: VAULT_A, snapshot_seq: 150, last_memory_seq: 50, last_memory_id: id, expires_at: NOW + 7200 });
  const response = await call(env, { page_size: 10, cursor: { memory_id: id, snapshot_token: token } });
  assert.equal(response.status, 400);
});

test("52 rejects a signed cursor bound to an unknown vault", async () => {
  const env = makeEnv({ rows: makeRows(150) });
  const id = makeRows(1)[0].memory_id;
  const token = await makeSignedCursor({ v: 2, vault_id: "c".repeat(64), snapshot_seq: 150, last_memory_seq: 50, last_memory_id: id, expires_at: NOW + 3600 });
  const response = await call(env, { page_size: 10, cursor: { memory_id: id, snapshot_token: token } });
  assert.equal(response.status, 400);
});


test("53 fails closed when the server cursor signing secret is missing", async () => {
  const response = await call(makeEnv({ rows: makeRows(150), cursorSecret: null }));
  assert.equal(response.status, 503);
  assert.match((await json(response)).error, /cursor signing is not configured/i);
});

test("54 fails closed when the server cursor signing secret is shorter than 32 bytes", async () => {
  const response = await call(makeEnv({ rows: makeRows(150), cursorSecret: "short-secret" }));
  assert.equal(response.status, 503);
});

test("55 rejects cursors signed with the bearer token instead of the server secret", async () => {
  const env = makeEnv({ rows: makeRows(150) });
  const id = makeRows(1)[0].memory_id;
  const token = await makeSignedCursor({ v: 2, vault_id: VAULT_A, snapshot_seq: 150, last_memory_seq: 50, last_memory_id: id, expires_at: NOW + 3600 }, TOKEN);
  const response = await call(env, { page_size: 10, cursor: { memory_id: id, snapshot_token: token } });
  assert.equal(response.status, 400);
});

test("56 rejects a cursor signed with a different server secret", async () => {
  const env = makeEnv({ rows: makeRows(150) });
  const id = makeRows(1)[0].memory_id;
  const token = await makeSignedCursor({ v: 2, vault_id: VAULT_A, snapshot_seq: 150, last_memory_seq: 50, last_memory_id: id, expires_at: NOW + 3600 }, "different-server-secret-that-is-long-enough");
  const response = await call(env, { page_size: 10, cursor: { memory_id: id, snapshot_token: token } });
  assert.equal(response.status, 400);
});

test("57 invalidates previously issued snapshot cursors after server secret rotation", async () => {
  const id = makeRows(1)[0].memory_id;
  const token = await makeSignedCursor({ v: 2, vault_id: VAULT_A, snapshot_seq: 150, last_memory_seq: 50, last_memory_id: id, expires_at: NOW + 3600 });
  const env = makeEnv({ rows: makeRows(150), cursorSecret: "rotated-server-secret-value-32-bytes-minimum" });
  const response = await call(env, { page_size: 10, cursor: { memory_id: id, snapshot_token: token } });
  assert.equal(response.status, 400);
});

test("58 does not expose the server cursor signing secret in the first-page response", async () => {
  const env = makeEnv({ rows: makeRows(150) });
  const response = await call(env, { page_size: 100 });
  const body = await response.text();
  assert.equal(response.status, 200);
  assert.equal(body.includes(CURSOR_SECRET), false);
});

test("59 accepts a server cursor signing secret of exactly 32 UTF-8 bytes", async () => {
  const secret = "s".repeat(32);
  const response = await call(makeEnv({ rows: makeRows(150), cursorSecret: secret }), { page_size: 100 });
  assert.equal(response.status, 200);
  assert.ok((await json(response)).next_cursor.snapshot_token);
});

test("60 accepts a server cursor signing secret measured by UTF-8 byte length", async () => {
  const secret = "é".repeat(16);
  const response = await call(makeEnv({ rows: makeRows(150), cursorSecret: secret }), { page_size: 100 });
  assert.equal(response.status, 200);
  assert.ok((await json(response)).next_cursor.snapshot_token);
});


test("61 includes an archived legacy delete in a snapshot created before deletion", async () => {
  const rows = makeRows(4);
  const env = makeEnv({ rows });
  const first = await json(await call(env, { page_size: 1 }));
  const archived = { ...env.__rows.shift(), deleted_seq: 5 };
  env.__tombstones.push(archived);
  const seen = [...first.items.map((row) => row.memory_id)];
  let cursor = first.next_cursor;
  while (cursor) {
    const page = await json(await call(env, { page_size: 1, cursor }));
    seen.push(...page.items.map((row) => row.memory_id));
    cursor = page.next_cursor;
  }
  assert.ok(seen.includes(archived.memory_id));
});

test("62 excludes an archived legacy delete from a snapshot created after deletion", async () => {
  const rows = makeRows(4);
  const archived = { ...rows[0], deleted_seq: 4 };
  const env = makeEnv({ rows: rows.slice(1), tombstones: [archived] });
  const first = await json(await call(env, { page_size: 1 }));
  const seen = [...first.items.map((row) => row.memory_id)];
  let cursor = first.next_cursor;
  while (cursor) {
    const page = await json(await call(env, { page_size: 1, cursor }));
    seen.push(...page.items.map((row) => row.memory_id));
    cursor = page.next_cursor;
  }
  assert.ok(!seen.includes(archived.memory_id));
});


test("63 rejects a signed snapshot cursor with no session token hash", async () => {
  const env = makeEnv({ rows: makeRows(150) });
  const id = makeRows(1)[0].memory_id;
  const token = await makeSignedCursor({ v: 2, vault_id: VAULT_A, session_token_hash: undefined, snapshot_seq: 150, last_memory_seq: 50, last_memory_id: id, expires_at: NOW + 3600 });
  const response = await call(env, { page_size: 10, cursor: { memory_id: id, snapshot_token: token } });
  assert.equal(response.status, 400);
});

test("64 rejects a signed snapshot cursor with a malformed session token hash", async () => {
  const env = makeEnv({ rows: makeRows(150) });
  const id = makeRows(1)[0].memory_id;
  const token = await makeSignedCursor({ v: 2, vault_id: VAULT_A, session_token_hash: "not-a-hash", snapshot_seq: 150, last_memory_seq: 50, last_memory_id: id, expires_at: NOW + 3600 });
  const response = await call(env, { page_size: 10, cursor: { memory_id: id, snapshot_token: token } });
  assert.equal(response.status, 400);
});

test("65 rejects a signed snapshot cursor bound to a different session token hash", async () => {
  const env = makeEnv({ rows: makeRows(150) });
  const id = makeRows(1)[0].memory_id;
  const token = await makeSignedCursor({ v: 2, vault_id: VAULT_A, session_token_hash: "b".repeat(64), snapshot_seq: 150, last_memory_seq: 50, last_memory_id: id, expires_at: NOW + 3600 });
  const response = await call(env, { page_size: 10, cursor: { memory_id: id, snapshot_token: token } });
  assert.equal(response.status, 400);
});

test("66 does not expose archive deletion metadata in returned memory items", async () => {
  const payload = await json(await call(makeEnv({ rows: makeRows(5) }), { page_size: 5 }));
  assert.equal(payload.items.length, 5);
  assert.ok(payload.items.every((row) => !Object.hasOwn(row, "deleted_seq")));
});


test("67 excludes an insert committed after the first-page snapshot watermark", async () => {
  const rows = makeRows(3);
  const initialIds = rows.map((item) => item.memory_id);
  const env = makeEnv({
    rows,
    afterCounterRead: async ({ rows: currentRows, lastSeq }) => {
      currentRows.push({
        ...makeRows(1)[0],
        memory_id: "ffffffff-ffff-4fff-8fff-ffffffffffff",
        memory_seq: lastSeq + 1
      });
    }
  });

  const payload = await json(await call(env, { page_size: 10 }));
  assert.equal(payload.consistency, "snapshot");
  assert.deepEqual(payload.items.map((item) => item.memory_id), initialIds.slice().reverse());
  assert.ok(!payload.items.some((item) => item.memory_id === "ffffffff-ffff-4fff-8fff-ffffffffffff"));
});

test("68 keeps a row visible when its logical delete commits after the snapshot watermark", async () => {
  const rows = makeRows(3);
  const targetId = rows[0].memory_id;
  const env = makeEnv({
    rows,
    afterCounterRead: async ({ rows: currentRows, lastSeq }) => {
      const target = currentRows.find((item) => item.memory_id === targetId);
      target.deleted_seq = lastSeq + 1;
    }
  });

  const payload = await json(await call(env, { page_size: 10 }));
  assert.ok(payload.items.some((item) => item.memory_id === targetId));
});
