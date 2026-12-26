import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";

const html = readFileSync("index.html", "utf8");
const workflow = readFileSync(".github/workflows/android-apk.yml", "utf8");
const scripts = [...html.matchAll(/<script(?:\\s[^>]*)?>([\\s\\S]*?)<\\/script>/gi)]
  .map(match => match[1])
  .filter(source => source.trim());
const appScript = scripts.at(-1) || "";

test("compact Agent Execution Approval controls match the requested flow", () => {
  for (const id of ["agentApprovals", "createGatewayIdentity", "authenticateGateway", "loadAgentApprovals",
    "gatewayIdentityDetails", "gatewayIdentityActions", "copyGatewayEnrollment", "openGatewayAdmin",
    "approvalStatus", "pendingAgentApprovals"]) {
    assert.match(html, new RegExp('id="' + id + '"'));
  }
  assert.match(html, /CREATE SECURE DEVICE ID/);
  assert.match(html, /AUTHENTICATE/);
  assert.match(html, /LOAD PENDING/);
  assert.match(html, /COPY ENROLLMENT DETAILS/);
  assert.match(html, /OPEN TEST ADMIN/);
});

test("old in-app enrollment secret and registration form are removed", () => {
  assert.doesNotMatch(html, /ONE-TIME DEVICE ENROLLMENT SECRET|REGISTER THIS DEVICE|agentEnrollmentSecret|agentEnrollButton/);
  assert.doesNotMatch(appScript, /x-enrollment-secret|\\/v1\\/auth\\/enroll/);
});

test("agent UI is pinned to the test gateway and test admin", () => {
  assert.match(appScript, /https:\\/\\/jarvis-agent-gateway-test\\.hrhemanth2507\\.workers\\.dev/);
  assert.match(appScript, /https:\\/\\/jarvis-agent-admin-test\\.hrhemanth2507\\.workers\\.dev/);
  assert.doesNotMatch(appScript, /https:\\/\\/jarvis-agent-gateway\\.hrhemanth2507\\.workers\\.dev/);
});

test("device identity uses native Android Keystore and validates the P-256 public key", () => {
  assert.match(appScript, /JarvisDeviceKey/);
  assert.match(appScript, /getIdentity\(\)/);
  assert.match(appScript, /publicBytes\.length !== 65/);
  assert.match(appScript, /crypto\.subtle\.digest\("SHA-256"/);
  assert.match(appScript, /agentEnrollmentDetails/);
});

test("private key is never exported and enrollment copy contains public identity only", () => {
  assert.match(appScript, /Private key: Android Keystore non-extractable/);
  assert.match(appScript, /COPY ENROLLMENT DETAILS/);
  assert.doesNotMatch(appScript, /getPrivateKey|exportKey|privateKey/);
});

test("authentication signs a fresh server challenge using the native plugin", () => {
  assert.match(appScript, /\\/v1\\/auth\\/challenge/);
  assert.match(appScript, /sign\(\{ message: challenge\.signingMessage \}\)/);
  assert.match(appScript, /\\/v1\\/auth\\/verify/);
});

test("access token remains memory-only", () => {
  assert.match(appScript, /let agentAccessToken = ""/);
  assert.doesNotMatch(appScript, /localStorage\.(?:setItem|getItem)\([^\\n]*agentAccessToken/);
});

test("pending approvals and policies use authenticated test gateway endpoints", () => {
  assert.match(appScript, /\\/v1\\/tasks\\/pending-approvals/);
  assert.match(appScript, /\\/v1\\/agents/);
});

test("approval and rejection include server-issued identifiers and explicit decisions", () => {
  assert.match(appScript, /decision: "approved", approvalId: item\.approvalId, requestHash: item\.requestHash/);
  assert.match(appScript, /decision: "rejected", approvalId: item\.approvalId, requestHash: item\.requestHash/);
  assert.match(appScript, /\\/execution-approval/);
});

test("approve control fails closed when agent policy is disabled", () => {
  assert.match(appScript, /const enabled = Boolean\(policy && policy\.enabled === true\)/);
  assert.match(appScript, /approve\.disabled = !enabled/);
});

test("untrusted approval data is rendered using textContent, never innerHTML", () => {
  assert.match(appScript, /node\.textContent = String\(text\)/);
  assert.match(appScript, /JSON\.stringify\(item\.payload/);
  assert.doesNotMatch(appScript, /innerHTML\s*=/);
});

test("inline application JavaScript passes Node syntax validation", () => {
  assert.ok(appScript.length > 1000, "expected application inline script");
  const result = spawnSync(process.execPath, ["--check", "-"], { input: appScript, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr || result.stdout);
});

test("APK workflow installs Android Keystore P-256 signer and registers the plugin", () => {
  assert.match(workflow, /AndroidKeyStore/);
  assert.match(workflow, /secp256r1/);
  assert.match(workflow, /SHA256withECDSA/);
  assert.match(workflow, /derToP1363/);
  assert.match(workflow, /registerPlugin\(JarvisDeviceKeyPlugin\.class\)/);
});
