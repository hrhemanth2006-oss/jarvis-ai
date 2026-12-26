import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";

const html = readFileSync("index.html", "utf8");
const workflow = readFileSync(".github/workflows/android-apk.yml", "utf8");
const scripts = [...html.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/gi)]
  .map(match => match[1])
  .filter(source => source.trim());
const appScript = scripts.at(-1) || "";

test("agent execution approval panel and controls exist", () => {
  for (const id of ["agentApprovals", "agentEnrollmentSecret", "agentEnrollButton", "agentRefreshButton", "agentApprovalList"]) {
    assert.match(html, new RegExp('id="' + id + '"'));
  }
});

test("enrollment secret is a password input and is cleared after use", () => {
  assert.match(html, /id="agentEnrollmentSecret" type="password"/);
  assert.match(appScript, /agentEnrollmentSecret\.value = ""/);
  assert.doesNotMatch(appScript, /localStorage\.setItem\([^\n]*agentEnrollmentSecret/);
});

test("app targets only the test gateway", () => {
  assert.match(appScript, /https:\/\/jarvis-agent-gateway-test\.hrhemanth2507\.workers\.dev/);
  assert.doesNotMatch(appScript, /https:\/\/jarvis-agent-gateway\.hrhemanth2507\.workers\.dev/);
});

test("authentication signs a fresh server challenge using the native plugin", () => {
  assert.match(appScript, /\/v1\/auth\/challenge/);
  assert.match(appScript, /JarvisDeviceKey/);
  assert.match(appScript, /sign\(\{ message: challenge\.signingMessage \}\)/);
  assert.match(appScript, /\/v1\/auth\/verify/);
});

test("access token is held in memory rather than browser storage", () => {
  assert.match(appScript, /let agentAccessToken = ""/);
  assert.doesNotMatch(appScript, /localStorage\.(?:setItem|getItem)\([^\n]*agentAccessToken/);
});

test("pending approvals and policy state are loaded from authenticated endpoints", () => {
  assert.match(appScript, /\/v1\/tasks\/pending-approvals/);
  assert.match(appScript, /\/v1\/agents/);
});

test("approval request includes the server-issued identifiers and explicit decision", () => {
  assert.match(appScript, /decision: "approved", approvalId: item\.approvalId, requestHash: item\.requestHash/);
  assert.match(appScript, /\/execution-approval/);
});

test("reject request is explicit and does not use the approval decision", () => {
  assert.match(appScript, /decision: "rejected", approvalId: item\.approvalId, requestHash: item\.requestHash/);
});

test("approve control fails closed when the agent policy is disabled", () => {
  assert.match(appScript, /const enabled = Boolean\(policy && policy\.enabled === true\)/);
  assert.match(appScript, /approve\.disabled = !enabled/);
});

test("untrusted task data is rendered as text, not HTML", () => {
  assert.match(appScript, /node\.textContent = String\(text\)/);
  assert.match(appScript, /JSON\.stringify\(item\.payload/);
  assert.doesNotMatch(appScript, /innerHTML\s*=/);
});

test("inline application JavaScript passes Node syntax validation", () => {
  assert.ok(appScript.length > 1000, "expected application inline script");
  const result = spawnSync(process.execPath, ["--check", "-"], { input: appScript, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr || result.stdout);
});

test("APK workflow installs an Android Keystore P-256 signer and registers the plugin", () => {
  assert.match(workflow, /AndroidKeyStore/);
  assert.match(workflow, /secp256r1/);
  assert.match(workflow, /SHA256withECDSA/);
  assert.match(workflow, /derToP1363/);
  assert.match(workflow, /registerPlugin\(JarvisDeviceKeyPlugin\.class\)/);
});
