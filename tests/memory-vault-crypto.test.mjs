import { test as nodeTest } from "node:test";
import assert from "node:assert/strict";
import worker from "../worker.js";
import { webcrypto } from "node:crypto";

if (!globalThis.crypto) globalThis.crypto = webcrypto;

const VAULT = "a".repeat(64);
const NOW = 1_700_000_000;

// Give every test a deterministic clock; node:test restores the mock after each test.
const test = (name, fn) => nodeTest(name, (t) => {
  t.mock.method(Date, "now", () => NOW * 1000);
  return fn(t);
});
const B64 = "abcdefghijklmnop";
const KEY = new Uint8Array(32).fill(7);
const hex = (bytes) => [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
const b64url = (bytes) => Buffer.from(bytes).toString("base64url");
const setupBody = () => ({
  vault_id: VAULT,
  pin_salt: B64,
  pin_verifier: b64url(KEY),
  recovery_salt: B64,
  recovery_verifier: b64url(KEY),
  wrapped_key_pin: B64,
  wrapped_key_recovery: B64,
  pin_wrap_iv: B64,
  recovery_wrap_iv: B64
});

function makeEnv({ vault = null, challenge = null } = {}) {
  const state = {
    vault,
    challenges: new Map(challenge ? [[challenge.challenge_id, challenge]] : []),
    sessions: [],
    queries: []
  };
  const db = {
    prepare(sql) {
      const statement = {
        sql, values: [],
        bind(...values) { this.values = values; return this; },
        async first() {
          state.queries.push({ sql: this.sql, values: [...this.values] });
          if (this.sql.includes("FROM jarvis_vaults")) {
            return state.vault && this.values[0] === state.vault.vault_id
              ? { ...state.vault } : null;
          }
          if (this.sql.includes("FROM jarvis_auth_challenges")) {
            const row = state.challenges.get(this.values[0]);
            return row && row.vault_id === this.values[1] ? { ...row } : null;
          }
          return null;
        },
        async run() {
          state.queries.push({ sql: this.sql, values: [...this.values] });
          if (this.sql.startsWith("INSERT INTO jarvis_vaults")) {
            const v = this.values;
            state.vault = {
              vault_id: v[0], pin_salt: v[1], pin_verifier: v[2],
              recovery_salt: v[3], recovery_verifier: v[4],
              wrapped_key_pin: v[5], wrapped_key_recovery: v[6],
              pin_wrap_iv: v[7], recovery_wrap_iv: v[8],
              created_at: v[9], updated_at: v[10], failed_attempts: 0, locked_until: 0
            };
            return { meta: { changes: 1 } };
          }
          if (this.sql.startsWith("INSERT INTO jarvis_auth_challenges")) {
            const [challenge_id, vault_id, value, expires_at, used] = this.values;
            state.challenges.set(challenge_id, { challenge_id, vault_id, challenge: value, expires_at, used });
            return { meta: { changes: 1 } };
          }
          if (this.sql.startsWith("INSERT INTO jarvis_sessions")) {
            const [token_hash, vault_id, expires_at] = this.values;
            state.sessions.push({ token_hash, vault_id, expires_at });
            return { meta: { changes: 1 } };
          }
          if (this.sql.startsWith("UPDATE jarvis_auth_challenges SET used=1")) {
            const row = state.challenges.get(this.values[0]);
            if (row) row.used = 1;
            return { meta: { changes: row ? 1 : 0 } };
          }
          if (this.sql.startsWith("UPDATE jarvis_vaults")) {
            if (!state.vault) return { meta: { changes: 0 } };
            if (this.sql.includes("SET pin_salt=")) {
              const [pin_salt, pin_verifier, wrapped_key_pin, pin_wrap_iv, updated_at] = this.values;
              Object.assign(state.vault, { pin_salt, pin_verifier, wrapped_key_pin, pin_wrap_iv, updated_at, failed_attempts: 0, locked_until: 0 });
            } else if (this.sql.includes("SET failed_attempts=0")) {
              const [updated_at] = this.values;
              Object.assign(state.vault, { failed_attempts: 0, locked_until: 0, updated_at });
            } else if (this.sql.includes("SET failed_attempts=")) {
              const [failed_attempts, locked_until, updated_at] = this.values;
              Object.assign(state.vault, { failed_attempts, locked_until, updated_at });
            }
            return { meta: { changes: 1 } };
          }
          return { meta: { changes: 0 } };
        }
      };
      return statement;
    }
  };
  return { MEMORY_DB: db, __state: state };
}

async function call(env, path, body) {
  return worker.fetch(new Request("https://jarvis.test" + path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body)
  }), env);
}
async function payload(response) { return response.json(); }
function existingVault(overrides = {}) {
  return {
    ...setupBody(), created_at: NOW, updated_at: NOW,
    failed_attempts: 0, locked_until: 0, ...overrides
  };
}
async function challengeFor(env, path = "/memory/unlock-challenge") {
  const response = await call(env, path, { vault_id: VAULT });
  assert.equal(response.status, 200);
  return payload(response);
}
async function validProof(challenge) {
  const key = await crypto.subtle.importKey("raw", KEY, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return b64url(new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(challenge))));
}

test("01 rejects setup with malformed vault identifier", async () => {
  const env = makeEnv(); const body = setupBody(); body.vault_id = "bad";
  assert.equal((await call(env, "/memory/setup", body)).status, 400);
  assert.equal(env.__state.vault, null);
});
test("02 rejects setup when a required verifier or wrapped key is missing", async () => {
  const env = makeEnv(); const body = setupBody(); delete body.pin_verifier;
  assert.equal((await call(env, "/memory/setup", body)).status, 400);
});
test("03 creates a vault with encrypted-key metadata and zero failed attempts", async () => {
  const env = makeEnv(); const response = await call(env, "/memory/setup", setupBody());
  const data = await payload(response);
  assert.equal(response.status, 201); assert.equal(data.success, true);
  assert.equal(env.__state.vault.failed_attempts, 0);
  assert.equal(env.__state.vault.locked_until, 0);
});
test("04 rejects duplicate vault setup without overwriting existing metadata", async () => {
  const original = existingVault({ pin_salt: "originalsalt123" });
  const env = makeEnv({ vault: original });
  assert.equal((await call(env, "/memory/setup", setupBody())).status, 409);
  assert.equal(env.__state.vault.pin_salt, "originalsalt123");
});
test("05 rejects status lookup with malformed vault identifier", async () => {
  const env = makeEnv(); assert.equal((await call(env, "/memory/status", { vault_id: "x" })).status, 400);
});
test("06 reports an existing vault without returning verifier material", async () => {
  const env = makeEnv({ vault: existingVault() });
  const response = await call(env, "/memory/status", { vault_id: VAULT });
  const data = await payload(response);
  assert.equal(data.exists, true);
  assert.equal(Object.hasOwn(data, "pin_verifier"), false);
  assert.equal(Object.hasOwn(data, "wrapped_key_pin"), false);
});
test("07 returns 404 when requesting an unlock challenge for an unknown vault", async () => {
  assert.equal((await call(makeEnv(), "/memory/unlock-challenge", { vault_id: VAULT })).status, 404);
});
test("08 refuses an unlock challenge while the vault is locked", async () => {
  const env = makeEnv({ vault: existingVault({ locked_until: NOW + 600 }) });
  assert.equal((await call(env, "/memory/unlock-challenge", { vault_id: VAULT })).status, 429);
});
test("09 creates a random 256-bit unlock challenge with a five-minute expiry", async () => {
  const env = makeEnv({ vault: existingVault() });
  const data = await payload(await call(env, "/memory/unlock-challenge", { vault_id: VAULT }));
  assert.match(data.challenge, /^[a-f0-9]{64}$/);
  assert.equal(env.__state.challenges.get(data.challenge_id).expires_at, NOW + 300);
});
test("10 unlock challenge response does not disclose the stored PIN verifier", async () => {
  const env = makeEnv({ vault: existingVault() });
  const data = await payload(await call(env, "/memory/unlock-challenge", { vault_id: VAULT }));
  assert.equal(Object.hasOwn(data, "pin_verifier"), false);
});
test("11 rejects unlock requests with missing proof fields", async () => {
  const env = makeEnv({ vault: existingVault() });
  assert.equal((await call(env, "/memory/unlock", { vault_id: VAULT })).status, 400);
});
test("12 rejects unlock when the challenge belongs to another vault", async () => {
  const env = makeEnv({ vault: existingVault(), challenge: {
    challenge_id: "challenge-id", vault_id: "b".repeat(64), challenge: "c".repeat(64), expires_at: NOW + 300, used: 0
  }});
  assert.equal((await call(env, "/memory/unlock", { vault_id: VAULT, challenge_id: "challenge-id", proof: B64 })).status, 400);
});
test("13 rejects an expired unlock challenge", async () => {
  const env = makeEnv({ vault: existingVault(), challenge: {
    challenge_id: "expired-id", vault_id: VAULT, challenge: "c".repeat(64), expires_at: NOW - 1, used: 0
  }});
  assert.equal((await call(env, "/memory/unlock", { vault_id: VAULT, challenge_id: "expired-id", proof: B64 })).status, 400);
});
test("14 rejects a previously consumed unlock challenge", async () => {
  const env = makeEnv({ vault: existingVault(), challenge: {
    challenge_id: "used-id", vault_id: VAULT, challenge: "c".repeat(64), expires_at: NOW + 300, used: 1
  }});
  assert.equal((await call(env, "/memory/unlock", { vault_id: VAULT, challenge_id: "used-id", proof: B64 })).status, 400);
});
test("15 consumes an unlock challenge after an incorrect proof", async () => {
  const env = makeEnv({ vault: existingVault(), challenge: {
    challenge_id: "bad-proof", vault_id: VAULT, challenge: "c".repeat(64), expires_at: NOW + 300, used: 0
  }});
  assert.equal((await call(env, "/memory/unlock", { vault_id: VAULT, challenge_id: "bad-proof", proof: B64 })).status, 401);
  assert.equal(env.__state.challenges.get("bad-proof").used, 1);
});
test("16 increments failed-attempt count after an incorrect PIN proof", async () => {
  const env = makeEnv({ vault: existingVault(), challenge: {
    challenge_id: "bad-proof", vault_id: VAULT, challenge: "c".repeat(64), expires_at: NOW + 300, used: 0
  }});
  await call(env, "/memory/unlock", { vault_id: VAULT, challenge_id: "bad-proof", proof: B64 });
  assert.equal(env.__state.vault.failed_attempts, 1);
});
test("17 locks the vault for fifteen minutes on the fifth failed PIN proof", async () => {
  const env = makeEnv({ vault: existingVault({ failed_attempts: 4 }), challenge: {
    challenge_id: "fifth-failure", vault_id: VAULT, challenge: "c".repeat(64), expires_at: NOW + 300, used: 0
  }});
  await call(env, "/memory/unlock", { vault_id: VAULT, challenge_id: "fifth-failure", proof: B64 });
  assert.equal(env.__state.vault.failed_attempts, 5);
  assert.equal(env.__state.vault.locked_until, NOW + 900);
});
test("18 blocks unlock attempts while lockout is active", async () => {
  const env = makeEnv({ vault: existingVault({ locked_until: NOW + 900 }) });
  assert.equal((await call(env, "/memory/unlock", { vault_id: VAULT, challenge_id: "x", proof: B64 })).status, 429);
});
test("19 accepts a valid HMAC proof and creates a hashed 12-hour session", async () => {
  const env = makeEnv({ vault: existingVault(), challenge: {
    challenge_id: "valid-proof", vault_id: VAULT, challenge: "d".repeat(64), expires_at: NOW + 300, used: 0
  }});
  const proof = await validProof("d".repeat(64));
  const response = await call(env, "/memory/unlock", { vault_id: VAULT, challenge_id: "valid-proof", proof });
  const data = await payload(response);
  assert.equal(response.status, 200); assert.equal(data.success, true);
  assert.match(data.token, /^[a-f0-9]{64}$/);
  assert.notEqual(env.__state.sessions[0].token_hash, data.token);
  assert.equal(env.__state.sessions[0].expires_at, NOW + 43200);
  assert.equal(env.__state.vault.failed_attempts, 0);
  assert.equal(env.__state.challenges.get("valid-proof").used, 1);
});
test("20 returns 404 for a recovery challenge on an unknown vault", async () => {
  assert.equal((await call(makeEnv(), "/memory/challenge", { vault_id: VAULT })).status, 404);
});
test("21 blocks recovery challenge generation during lockout", async () => {
  const env = makeEnv({ vault: existingVault({ locked_until: NOW + 300 }) });
  assert.equal((await call(env, "/memory/challenge", { vault_id: VAULT })).status, 429);
});
test("22 rejects recovery using an expired challenge", async () => {
  const env = makeEnv({ vault: existingVault(), challenge: {
    challenge_id: "old-recovery", vault_id: VAULT, challenge: "e".repeat(64), expires_at: NOW - 1, used: 0
  }});
  const body = { vault_id: VAULT, challenge_id: "old-recovery", proof: B64, pin_salt: B64, pin_verifier: B64, wrapped_key_pin: B64, pin_wrap_iv: B64 };
  assert.equal((await call(env, "/memory/recover", body)).status, 400);
});
test("23 rejects an incorrect recovery proof and increments failed attempts", async () => {
  const env = makeEnv({ vault: existingVault(), challenge: {
    challenge_id: "bad-recovery", vault_id: VAULT, challenge: "f".repeat(64), expires_at: NOW + 300, used: 0
  }});
  const body = { vault_id: VAULT, challenge_id: "bad-recovery", proof: B64, pin_salt: B64, pin_verifier: B64, wrapped_key_pin: B64, pin_wrap_iv: B64 };
  assert.equal((await call(env, "/memory/recover", body)).status, 401);
  assert.equal(env.__state.vault.failed_attempts, 1);
  assert.equal(env.__state.challenges.get("bad-recovery").used, 1);
});
test("24 accepts a valid recovery proof, rewraps PIN metadata and consumes the challenge", async () => {
  const env = makeEnv({ vault: existingVault(), challenge: {
    challenge_id: "valid-recovery", vault_id: VAULT, challenge: "9".repeat(64), expires_at: NOW + 300, used: 0
  }});
  const proof = await validProof("9".repeat(64));
  const body = { vault_id: VAULT, challenge_id: "valid-recovery", proof, pin_salt: "newpinsalt12345", pin_verifier: "newpinverify123", wrapped_key_pin: "newwrappedkey123", pin_wrap_iv: "newpinwrapiv123" };
  const response = await call(env, "/memory/recover", body);
  assert.equal(response.status, 200);
  assert.equal(env.__state.vault.pin_salt, body.pin_salt);
  assert.equal(env.__state.vault.pin_verifier, body.pin_verifier);
  assert.equal(env.__state.vault.wrapped_key_pin, body.wrapped_key_pin);
  assert.equal(env.__state.challenges.get("valid-recovery").used, 1);
  assert.equal(env.__state.vault.failed_attempts, 0);
});


// Additional encryption-data validation and boundary-security regression tests.
const setupFields = ["pin_salt","pin_verifier","recovery_salt","recovery_verifier","wrapped_key_pin","wrapped_key_recovery","pin_wrap_iv"];
for (const field of setupFields) {
  test(`25-31 reject malformed setup field: ${field}`, async () => {
    const env = makeEnv(); const body = setupBody(); body[field] = "invalid value!";
    const response = await call(env, "/memory/setup", body);
    assert.equal(response.status, 400);
    assert.equal(env.__state.vault, null);
  });
}
const recoveryRequiredFields = ["challenge_id","proof","pin_salt","pin_verifier","wrapped_key_pin","pin_wrap_iv"];
for (const field of recoveryRequiredFields) {
  test(`32-37 reject recovery request missing ${field}`, async () => {
    const env = makeEnv({ vault: existingVault() });
    const challenge = await challengeFor(env, "/memory/challenge");
    const body = { vault_id: VAULT, challenge_id: challenge.challenge_id, proof: B64, pin_salt: B64, pin_verifier: B64, wrapped_key_pin: B64, pin_wrap_iv: B64 };
    delete body[field];
    assert.equal((await call(env, "/memory/recover", body)).status, 400);
  });
}
test("38 rejects a recovery challenge issued to a different vault", async () => {
  const env = makeEnv({ vault: existingVault(), challenge: { challenge_id:"foreign", vault_id:"b".repeat(64), challenge:"a".repeat(64), expires_at:NOW+300, used:0 } });
  const body = { vault_id:VAULT, challenge_id:"foreign", proof:B64, pin_salt:B64, pin_verifier:B64, wrapped_key_pin:B64, pin_wrap_iv:B64 };
  assert.equal((await call(env,"/memory/recover",body)).status,400);
});
test("39 rejects reuse of an already consumed recovery challenge", async () => {
  const env = makeEnv({ vault: existingVault(), challenge: { challenge_id:"used-recovery", vault_id:VAULT, challenge:"a".repeat(64), expires_at:NOW+300, used:1 } });
  const body = { vault_id:VAULT, challenge_id:"used-recovery", proof:B64, pin_salt:B64, pin_verifier:B64, wrapped_key_pin:B64, pin_wrap_iv:B64 };
  assert.equal((await call(env,"/memory/recover",body)).status,400);
});
const newPinFields = ["pin_salt","pin_verifier","wrapped_key_pin","pin_wrap_iv"];
for (const field of newPinFields) {
  test(`40-43 reject malformed replacement PIN field: ${field}`, async () => {
    const env = makeEnv({ vault: existingVault(), challenge: { challenge_id:"bad-new-pin", vault_id:VAULT, challenge:"7".repeat(64), expires_at:NOW+300, used:0 } });
    const proof = await validProof("7".repeat(64));
    const body = { vault_id:VAULT, challenge_id:"bad-new-pin", proof, pin_salt:B64, pin_verifier:B64, wrapped_key_pin:B64, pin_wrap_iv:B64 };
    body[field] = "invalid value!";
    assert.equal((await call(env,"/memory/recover",body)).status,400);
    assert.equal(env.__state.vault.pin_salt, B64);
  });
}
test("44 rejects malformed stored recovery verifier without changing PIN metadata", async () => {
  const env = makeEnv({ vault: existingVault({ recovery_verifier:"not valid!" }), challenge: { challenge_id:"bad-recovery-key", vault_id:VAULT, challenge:"8".repeat(64), expires_at:NOW+300, used:0 } });
  const body = { vault_id:VAULT, challenge_id:"bad-recovery-key", proof:B64, pin_salt:"newpinsalt123", pin_verifier:"newpinverify123", wrapped_key_pin:"newwrappedkey123", pin_wrap_iv:"newpinwrapiv123" };
  assert.equal((await call(env,"/memory/recover",body)).status,401);
  assert.equal(env.__state.vault.pin_salt,B64);
});
test("45 rejects malformed stored PIN verifier and records failed authentication", async () => {
  const env = makeEnv({ vault: existingVault({ pin_verifier:"not valid!" }), challenge: { challenge_id:"bad-pin-key", vault_id:VAULT, challenge:"6".repeat(64), expires_at:NOW+300, used:0 } });
  assert.equal((await call(env,"/memory/unlock",{vault_id:VAULT,challenge_id:"bad-pin-key",proof:B64})).status,401);
  assert.equal(env.__state.vault.failed_attempts,1);
});
test("46 treats an unlock challenge expiring at the current second as expired", async () => {
  const env = makeEnv({ vault: existingVault(), challenge: { challenge_id:"boundary-unlock", vault_id:VAULT, challenge:"5".repeat(64), expires_at:Math.floor(Date.now()/1000), used:0 } });
  assert.equal((await call(env,"/memory/unlock",{vault_id:VAULT,challenge_id:"boundary-unlock",proof:B64})).status,400);
});
test("47 treats a recovery challenge expiring at the current second as expired", async () => {
  const env = makeEnv({ vault: existingVault(), challenge: { challenge_id:"boundary-recovery", vault_id:VAULT, challenge:"4".repeat(64), expires_at:Math.floor(Date.now()/1000), used:0 } });
  const body = { vault_id:VAULT, challenge_id:"boundary-recovery", proof:B64, pin_salt:B64, pin_verifier:B64, wrapped_key_pin:B64, pin_wrap_iv:B64 };
  assert.equal((await call(env,"/memory/recover",body)).status,400);
});
