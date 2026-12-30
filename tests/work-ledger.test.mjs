import test from "node:test";
import assert from "node:assert/strict";
import { buildDailyWorkReport, formatDailyWorkReport, redactWorkText } from "../work-ledger.mjs";

test("daily report includes only records for the requested local calendar date", () => {
  const report = buildDailyWorkReport([
    { memory_id: "a", source: "voice", started_at: "2026-12-30T08:00:00+05:30", content: "YOU: Please check the build\nJARVIS: I checked it." },
    { memory_id: "b", source: "chat", started_at: "2026-12-29T23:59:00+05:30", content: "YOU: Update the app" }
  ], "2026-12-30");
  assert.equal(report.conversationCount, 1);
  assert.equal(report.taskRequests.length, 1);
});

test("report detects English and Kannada task request phrases", () => {
  const report = buildDailyWorkReport([
    { source: "voice", started_at: "2026-12-30T10:00:00+05:30", content: "YOU: Please update the memory module" },
    { source: "voice", started_at: "2026-12-30T11:00:00+05:30", content: "YOU: ಇದನ್ನು ಪರಿಶೀಲಿಸು" }
  ], "2026-12-30");
  assert.equal(report.taskRequests.length, 2);
});

test("multiline transcript content is preserved in task and response entries", () => {
  const report = buildDailyWorkReport([
    { source: "voice", started_at: "2026-12-30T12:00:00+05:30", content: "YOU: Please inspect the Android build\nAlso check the signing workflow\nJARVIS: I completed the inspection.\nThe build still needs verification." }
  ], "2026-12-30");
  assert.match(report.taskRequests[0].text, /signing workflow/);
  assert.match(report.completionClaims[0].text, /needs verification/);
});

test("completion claims are separated from user requests", () => {
  const report = buildDailyWorkReport([
    { source: "chat", started_at: "2026-12-30T10:00:00+05:30", content: "YOU: Fix the test\nJARVIS: The test was fixed successfully." }
  ], "2026-12-30");
  assert.equal(report.taskRequests.length, 1);
  assert.equal(report.completionClaims.length, 1);
});

test("failure claims are identified without being counted as completions", () => {
  const report = buildDailyWorkReport([
    { source: "voice", started_at: "2026-12-30T10:00:00+05:30", content: "YOU: Deploy the update\nJARVIS: Deployment failed due to a timeout." }
  ], "2026-12-30");
  assert.equal(report.failureClaims.length, 1);
  assert.equal(report.completionClaims.length, 0);
});

test("empty and malformed records do not crash the report", () => {
  const report = buildDailyWorkReport([null, {}, { started_at: "invalid", content: "YOU: do it" }], "2026-12-30");
  assert.equal(report.conversationCount, 0);
});

test("report text clearly warns that assistant claims are not execution proof", () => {
  const report = buildDailyWorkReport([], "2026-12-30");
  assert.match(formatDailyWorkReport(report), /not independent proof/i);
});

test("common credentials and bearer tokens are redacted", () => {
  const value = redactWorkText("api_key: secret123 Bearer abc.def.ghi");
  assert.doesNotMatch(value, /secret123|abc\.def\.ghi/);
  assert.match(value, /REDACTED/);
});

test("records without a valid timestamp are ignored", () => {
  const report = buildDailyWorkReport([
    { source: "chat", started_at: "not-a-date", content: "YOU: please update this" }
  ], "2026-12-30");
  assert.equal(report.conversationCount, 0);
});


test("numeric Unix-second timestamps are normalized instead of interpreted as milliseconds", () => {
  const report = buildDailyWorkReport([
    { source: "voice", created_at: 1798605000, content: "YOU: Please review today's build" }
  ], "2026-12-30");
  assert.equal(report.conversationCount, 1);
  assert.equal(report.taskRequests.length, 1);
  assert.equal(report.conversations[0].timestamp, new Date(1798605000 * 1000).toISOString());
});
