import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { webcrypto } from "node:crypto";

if (!globalThis.crypto) globalThis.crypto = webcrypto;
const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
// Extract production helpers by stable source markers, not fragile line numbers.
const helperStart = html.indexOf(" const b64u=");
const helperEnd = html.indexOf(" const request=async", helperStart);
const recordStart = html.indexOf(" const encryptRecord=async", helperEnd);
const recordEnd = html.indexOf(" const normalizeMemoryText", recordStart);
assert.ok(helperStart >= 0 && helperEnd > helperStart && recordStart > helperEnd && recordEnd > recordStart, "Production crypto helper markers must exist in index.html");
const productionHelpers = html.slice(helperStart, helperEnd) + "\n" + html.slice(recordStart, recordEnd);
const context = { crypto: webcrypto, TextEncoder, TextDecoder, enc: new TextEncoder(), dec: new TextDecoder(), activeDek: null, Uint8Array, Array, JSON, String, btoa, atob };
vm.createContext(context);
vm.runInContext(productionHelpers + "\nglobalThis.cryptoApi = { b64u, unb64u, random, hex, digest, derive, hmac, aesKey, wrap, encryptRecord, decryptRecord, setDek(value) { activeDek = value; } };", context);
const api = context.cryptoApi;
const bytes = (n, fill = 7) => new Uint8Array(n).fill(fill);
const decode = (s) => api.unb64u(s);

test("01 production PBKDF2 derives exactly 256 bits", async () => {
  assert.equal((await api.derive(new TextEncoder().encode("123456"), bytes(16))).length, 32);
});
test("02 production PBKDF2 is deterministic for same password and salt", async () => {
  const p = new TextEncoder().encode("secret"); const s = bytes(16);
  assert.deepEqual([...await api.derive(p,s)],[...await api.derive(p,s)]);
});
test("03 production PBKDF2 changes output when password changes", async () => {
  const salt=bytes(16); assert.notDeepEqual([...await api.derive(new TextEncoder().encode("secret1"),salt)],[...await api.derive(new TextEncoder().encode("secret2"),salt)]);
});
test("04 production PBKDF2 changes output when salt changes", async () => {
  const p=new TextEncoder().encode("secret"); assert.notDeepEqual([...await api.derive(p,bytes(16,1))],[...await api.derive(p,bytes(16,2))]);
});
test("05 production PBKDF2 rejects a non-BufferSource password", async () => {
  await assert.rejects(api.derive("secret",bytes(16)));
});
test("06 production HMAC-SHA256 returns 32 bytes", async () => {
  assert.equal((await api.hmac(bytes(32),"JARVIS-MEMORY-VERIFIER-v1")).length,32);
});
test("07 production HMAC binds the verifier to its message", async () => {
  assert.notDeepEqual([...await api.hmac(bytes(32),"one")],[...await api.hmac(bytes(32),"two")]);
});
test("08 production HMAC binds output to the key", async () => {
  assert.notDeepEqual([...await api.hmac(bytes(32,1),"same")],[...await api.hmac(bytes(32,2),"same")]);
});
test("09 production AES key import accepts a 256-bit DEK", async () => {
  assert.equal((await api.aesKey(bytes(32))).algorithm.name,"AES-GCM");
});
test("10 production AES key import rejects a non-standard key length", async () => {
  await assert.rejects(api.aesKey(bytes(15)));
});
test("11 production random generator returns requested byte length", () => {
  assert.equal(api.random(12).length,12);
});
test("12 production random generator returns distinct IVs", () => {
  assert.notDeepEqual([...api.random(12)],[...api.random(12)]);
});
test("13 production base64url encoder omits padding and uses URL-safe alphabet", () => {
  assert.match(api.b64u(new Uint8Array([251,255,239])),/^[A-Za-z0-9_-]+$/);
});
test("14 production base64url round-trips binary data", () => {
  const input=Uint8Array.from({length:64},(_,i)=>(i*13)%256); assert.deepEqual([...decode(api.b64u(input))],[...input]);
});
test("15 production SHA-256 digest returns 32 bytes", async () => {
  assert.equal((await api.digest(new TextEncoder().encode("test"))).length,32);
});
test("16 production SHA-256 digest matches the known empty-input vector", async () => {
  assert.equal(api.hex(await api.digest(new Uint8Array())), "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
});
test("17 production wrap uses a 96-bit GCM IV", async () => {
  const wrapped=await api.wrap(bytes(32),bytes(32,9)); assert.equal(decode(wrapped.iv).length,12);
});
test("18 production wrap ciphertext includes the 128-bit GCM authentication tag", async () => {
  const plain=bytes(32); const wrapped=await api.wrap(bytes(32),plain); assert.equal(decode(wrapped.wrapped).length,plain.length+16);
});
test("19 production wrap can be decrypted with the same key and IV", async () => {
  const plain=new TextEncoder().encode("JARVIS vault key"); const wrapped=await api.wrap(bytes(32),plain);
  const key=await api.aesKey(bytes(32)); const recovered=await webcrypto.subtle.decrypt({name:"AES-GCM",iv:decode(wrapped.iv)},key,decode(wrapped.wrapped));
  assert.equal(new TextDecoder().decode(recovered),"JARVIS vault key");
});
test("20 production wrap rejects ciphertext tampering", async () => {
  const wrapped=await api.wrap(bytes(32),bytes(32)); const cipher=decode(wrapped.wrapped); cipher[0]^=1;
  await assert.rejects(webcrypto.subtle.decrypt({name:"AES-GCM",iv:decode(wrapped.iv)},await api.aesKey(bytes(32)),cipher));
});
test("21 production wrap rejects IV tampering", async () => {
  const wrapped=await api.wrap(bytes(32),bytes(32)); const iv=decode(wrapped.iv); iv[0]^=1;
  await assert.rejects(webcrypto.subtle.decrypt({name:"AES-GCM",iv},await api.aesKey(bytes(32)),decode(wrapped.wrapped)));
});
test("22 production record encryption refuses to run while DEK is absent", async () => {
  api.setDek(null); await assert.rejects(api.encryptRecord({title:"test"}),/Unlock the memory vault first/);
});
test("23 production record encryption round-trips Kannada and English JSON", async () => {
  api.setDek(bytes(32,4)); const value={title:"JARVIS",content:"ಸ್ಮರಣೆ ಸುರಕ್ಷಿತವಾಗಿದೆ — encrypted memory",category:"semantic"};
  const item=await api.encryptRecord(value); assert.deepEqual(JSON.parse(JSON.stringify(await api.decryptRecord(item))),value);
});
test("24 production record decryption rejects modified ciphertext and wrong DEK", async () => {
  api.setDek(bytes(32,4)); const item=await api.encryptRecord({content:"confidential"});
  const changed={...item,encrypted_payload:api.b64u(Uint8Array.from(decode(item.encrypted_payload),(v,i)=>i===0?v^1:v))};
  await assert.rejects(api.decryptRecord(changed));
  api.setDek(bytes(32,5)); await assert.rejects(api.decryptRecord(item));
});
