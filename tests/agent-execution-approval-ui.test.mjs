import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";

const html = readFileSync("index.html", "utf8");
const workflow = readFileSync(".github/workflows/android-apk.yml", "utf8");
const enrollmentModule = readFileSync("agent-enrollment.js", "utf8");
const scripts = [...html.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/gi)]
  .map(match => match[1]).filter(source => source.trim());
const appScript = scripts.at(-1) || "";

test("compact Agent Execution Approval controls match the requested flow", () => {
  for (const id of ["agentApprovals", "createGatewayIdentity", "authenticateGateway", "loadAgentApprovals",
    "gatewayIdentityDetails", "gatewayIdentityActions", "copyGatewayEnrollment", "scanGatewayGrant", "openGatewayAdmin",
    "approvalStatus", "pendingAgentApprovals"]) assert.ok(html.includes('id="' + id + '"'), id);
  for (const label of ["CREATE SECURE DEVICE ID", "AUTHENTICATE", "LOAD PENDING",
    "COPY PUBLIC DETAILS", "SCAN ADMIN GRANT QR", "OPEN TEST ADMIN"]) assert.ok(html.includes(label), label);
});

test("old in-app enrollment secret and registration form are removed", () => {
  for (const removed of ["ONE-TIME DEVICE ENROLLMENT SECRET", "REGISTER THIS DEVICE",
    "agentEnrollmentSecret", "agentEnrollButton", "x-enrollment-secret"]) {
    assert.ok(!html.includes(removed), removed);
  }
});

test("agent UI targets only the test gateway and test admin", () => {
  assert.ok(appScript.includes("https://jarvis-agent-gateway-test.hrhemanth2507.workers.dev"));
  assert.ok(appScript.includes("https://jarvis-agent-admin-test.hrhemanth2507.workers.dev"));
  assert.ok(!appScript.includes("https://jarvis-agent-gateway.hrhemanth2507.workers.dev"));
});

test("device identity uses native Android Keystore and validates P-256 public key", () => {
  assert.ok(appScript.includes("JarvisDeviceKey"));
  assert.ok(appScript.includes("getIdentity()"));
  assert.ok(appScript.includes("publicBytes.length !== 65"));
  assert.ok(appScript.includes('crypto.subtle.digest("SHA-256"'));
  assert.ok(appScript.includes("agentEnrollmentDetails"));
});

test("private key is never exported and copied enrollment contains public identity only", () => {
  assert.ok(appScript.includes("Private key: Android Keystore non-extractable"));
  assert.ok(!appScript.includes("getPrivateKey"));
  assert.ok(!appScript.includes("exportKey"));
});

test("authentication signs a fresh challenge using native Keystore", () => {
  assert.ok(appScript.includes("/v1/auth/challenge"));
  assert.ok(appScript.includes('sign({ message: challenge.signingMessage })'));
  assert.ok(appScript.includes("/v1/auth/verify"));
});


test("device QR uses the Admin/Gateway fingerprint representation and canonical payload", () => {
  assert.ok(appScript.includes('new TextEncoder().encode(identity.publicKey)'));
  assert.ok(appScript.includes('["JARVIS-DEVICE", "1", identity.deviceId, identity.publicKey].join("|")'));
  assert.ok(appScript.includes("agentBase64Url(digest)"));
  assert.ok(appScript.includes("gatewayDeviceQr"));
});

test("grant QR is validated, redeemed once, and followed by signed challenge authentication", () => {
  assert.ok(appScript.includes('fields[0] !== "JARVIS-GRANT"'));
  assert.ok(appScript.includes('fields.length !== 6'));
  assert.ok(appScript.includes("deviceId !== agentDeviceIdentity.deviceId"));
  assert.ok(appScript.includes('"/v1/auth/enroll"'));
  assert.ok(appScript.includes("grant: grantToken"));
  assert.ok(appScript.includes('enrolled.status !== "enrolled"'));
  assert.ok(appScript.includes("await agentAuthenticate()"));
});

test("QR module uses native camera permission and local QR decoding without uploading images", () => {
  assert.ok(enrollmentModule.includes('Camera.requestPermissions({ permissions: ["camera"] })'));
  assert.ok(enrollmentModule.includes("CameraSource.Camera"));
  assert.ok(enrollmentModule.includes("jsQR("));
  assert.ok(enrollmentModule.includes("renderDeviceQr"));
  assert.ok(!/fetch\s*\(/.test(enrollmentModule));
  assert.ok(workflow.includes("@capacitor/camera@8.0.2 jsqr qrcode-generator"));
  assert.ok(workflow.includes("@capacitor/core@8.7.2"));
  assert.ok(workflow.includes("@capacitor/android@8.7.2"));
  assert.ok(workflow.includes("@capacitor-community/contacts@8.0.0"));
  assert.ok(workflow.includes("@capacitor/app-launcher@8.0.2"));
  assert.ok(workflow.includes("@capacitor-community/text-to-speech@8.0.2"));
  assert.ok(workflow.includes("@capacitor/cli@8.7.2"));
  assert.ok(workflow.includes("agent-enrollment.bundle.js"));
});

test("QR module passes Node syntax validation", () => {
  const result = spawnSync(process.execPath, ["--check", "agent-enrollment.js"], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr || result.stdout);
});

test("access token is held in memory only", () => {
  assert.ok(appScript.includes('let agentAccessToken = ""'));
  assert.ok(!/localStorage\.(?:setItem|getItem)\([^)]*agentAccessToken/.test(appScript));
});

test("pending approvals and policy state use authenticated gateway endpoints", () => {
  assert.ok(appScript.includes("/v1/tasks/pending-approvals"));
  assert.ok(appScript.includes("/v1/agents"));
});

test("approval and rejection send server-issued identifiers and explicit decisions", () => {
  assert.ok(appScript.includes('decision: "approved", approvalId: item.approvalId, requestHash: item.requestHash'));
  assert.ok(appScript.includes('decision: "rejected", approvalId: item.approvalId, requestHash: item.requestHash'));
  assert.ok(appScript.includes("/execution-approval"));
});

test("approval fails closed when agent policy is disabled", () => {
  assert.ok(appScript.includes("const enabled = Boolean(policy && policy.enabled === true)"));
  assert.ok(appScript.includes("approve.disabled = !enabled"));
});

test("untrusted approval data is rendered as text, never HTML", () => {
  assert.ok(appScript.includes("node.textContent = String(text)"));
  assert.ok(appScript.includes("JSON.stringify(item.payload"));
  assert.ok(!/innerHTML\s*=/.test(appScript));
});

test("inline application JavaScript passes Node syntax validation", () => {
  assert.ok(appScript.length > 1000, "expected inline app script to be extracted");
  const result = spawnSync(process.execPath, ["--check", "-"], { input: appScript, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr || result.stdout);
});

test("APK workflow registers Android Keystore P-256 plugin", () => {
  for (const token of ["AndroidKeyStore", "secp256r1", "SHA256withECDSA",
    "derToP1363", "registerPlugin(JarvisDeviceKeyPlugin.class)"]) {
    assert.ok(workflow.includes(token), token);
  }
});

test("custom Android Keystore plugin is registered in JavaScript and bundled before user interaction", () => {
  assert.ok(appScript.includes("window.JarvisDeviceKey"));
  assert.ok(workflow.includes("agent-device-key.js"));
  assert.ok(workflow.includes("agent-device-key.bundle.js"));
  assert.ok(workflow.includes("registerPlugin"));
});
