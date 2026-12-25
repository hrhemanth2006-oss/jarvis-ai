import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Script } from "node:vm";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const html = readFileSync(resolve(root, "index.html"), "utf8");

test("agent approval panel is present but hidden until native app initialization", () => {
  assert.match(html, /<section class="panel corner" id="agentApprovals" hidden>/);
  assert.match(html, /if\(!window\.Capacitor\?\.isNativePlatform\?\.\(\)&&location\.hostname!=="localhost"\)\{panel\.remove\(\);return;\}/);
  assert.match(html, /panel\.hidden=false/);
});

test("approval client is pinned to the test gateway and test admin", () => {
  assert.match(html, /https:\/\/jarvis-agent-gateway-test\.hrhemanth2507\.workers\.dev/);
  assert.match(html, /https:\/\/jarvis-agent-admin-test\.hrhemanth2507\.workers\.dev\/auth\/login/);
  assert.match(html, /\/v1\/auth\/challenge/);
  assert.match(html, /\/v1\/auth\/verify/);
  assert.match(html, /\/v1\/tasks\/pending-approvals/);
  assert.match(html, /\/execution-approval/);
});

test("existing device identity storage and non-extractable private key behavior are preserved", () => {
  assert.match(html, /DB_NAME="jarvis-gateway-device-v1",STORE="device-keys",RECORD_KEY="active"/);
  assert.match(html, /generateKey\(\{name:"ECDSA",namedCurve:"P-256"\},false,\["sign","verify"\]\)/);
  assert.match(html, /indexedDB\.open\(DB_NAME,1\)/);
  assert.match(html, /let identity=null,accessToken=null,busy=false/);
  assert.match(html, /Private key: stored locally as a non-extractable key/);
  assert.match(html, /Public enrollment details copied\. Private key was not copied\./);
});

test("approval UI reports disabled-agent blocks and never offers policy enablement", () => {
  assert.match(html, /error==="agent_disabled"/);
  assert.match(html, /BLOCKED: this agent is disabled\. No dispatch occurred\./);
  assert.doesNotMatch(html, /\/v1\/agents\/[^"]+\/enable/);
  assert.match(html, /OPEN TEST ADMIN/);
});

test("both inline JavaScript blocks parse without syntax errors", () => {
  const scripts = [...html.matchAll(/<script>([\\s\\S]*?)<\\/script>/g)].map(match => match[1]);
  assert.equal(scripts.length, 2);
  for (const source of scripts) new Script(source);
});
