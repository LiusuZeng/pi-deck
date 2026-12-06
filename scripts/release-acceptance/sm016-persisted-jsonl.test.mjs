import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  assistantMarkerEvidence,
  inspectPersistedSession,
} from "./sm016-persisted-jsonl.mjs";

test("SM-016 durable parser accepts supported JSONL message shapes", () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "sm016-jsonl-"));
  const sessions = path.join(root, "sessions");
  mkdirSync(sessions);
  const session = path.join(sessions, "one.jsonl");
  writeFileSync(
    session,
    [
      JSON.stringify({
        type: "message",
        message: { role: "user", content: "steer" },
      }),
      JSON.stringify({ role: "user", content: [{ text: "follow" }] }),
      JSON.stringify({
        role: "assistant",
        content: [{ text: "ack-steer ack-follow" }],
      }),
    ].join("\n") + "\n",
  );
  const actual = inspectPersistedSession({
    sessionFile: session,
    nativeSessionDir: sessions,
    userTexts: { steer: "steer", followUp: "follow" },
    assistantTokens: { steer: "ack-steer", followUp: "ack-follow" },
  });
  assert.deepEqual(actual.userTextCounts, { steer: 1, followUp: 1 });
  assert.deepEqual(actual.assistantTokenCounts, { steer: 1, followUp: 1 });
  // A single native assistant message legitimately may contain both markers.
  assert.deepEqual(actual.assistantMarkerBoundaries, [
    { steer: 1, followUp: 1 },
  ]);
});

test("SM-016 counts literal assistant occurrences without user or tool leakage", () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "sm016-jsonl-"));
  const sessions = path.join(root, "sessions");
  mkdirSync(sessions);
  const session = path.join(sessions, "markers.jsonl");
  writeFileSync(
    session,
    [
      JSON.stringify({ role: "user", content: "ack-steer ack-follow" }),
      JSON.stringify({ role: "tool", content: "ack-steer ack-follow" }),
      JSON.stringify({ role: "assistant", content: "ack-steer ack-steer" }),
      JSON.stringify({ role: "assistant", content: "ack-follow" }),
    ].join("\n") + "\n",
  );
  const actual = inspectPersistedSession({
    sessionFile: session,
    nativeSessionDir: sessions,
    userTexts: {},
    assistantTokens: { steer: "ack-steer", followUp: "ack-follow" },
  });
  assert.deepEqual(actual.assistantTokenCounts, { steer: 2, followUp: 1 });
  assert.deepEqual(actual.assistantMarkerBoundaries, [
    { steer: 2 },
    { followUp: 1 },
  ]);
  assert.deepEqual(
    assistantMarkerEvidence(
      [
        { role: "user", text: "ack-steer ack-follow" },
        { role: "tool", text: "ack-steer ack-follow" },
      ],
      { steer: "ack-steer", followUp: "ack-follow" },
    ),
    { counts: { steer: 0, followUp: 0 }, boundaries: [] },
  );
});

test("SM-016 parses only display-text parts and does not join split markers", () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "sm016-jsonl-"));
  const sessions = path.join(root, "sessions");
  mkdirSync(sessions);
  const session = path.join(sessions, "parts.jsonl");
  writeFileSync(
    session,
    `${JSON.stringify({
      role: "assistant",
      content: [
        { type: "text", text: "ack-steer" },
        { type: "thinking", text: "ack-follow" },
        { type: "tool", text: "ack-follow" },
        { text: "ack-" },
        { type: "text", text: "follow" },
      ],
    })}\n`,
  );
  const actual = inspectPersistedSession({
    sessionFile: session,
    nativeSessionDir: sessions,
    userTexts: {},
    assistantTokens: { steer: "ack-steer", followUp: "ack-follow" },
  });
  assert.deepEqual(actual.assistantTokenCounts, { steer: 1, followUp: 0 });
  assert.deepEqual(actual.assistantMarkerBoundaries, [{ steer: 1 }]);
});

test("SM-016 durable parser rejects outside and malformed evidence", () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "sm016-jsonl-"));
  const sessions = path.join(root, "sessions");
  mkdirSync(sessions);
  const outside = path.join(root, "outside.jsonl");
  writeFileSync(outside, "{}\n");
  assert.throws(
    () =>
      inspectPersistedSession({
        sessionFile: outside,
        nativeSessionDir: sessions,
        userTexts: {},
        assistantTokens: {},
      }),
    /SM016_SESSION_OUTSIDE_NATIVE_DIR/,
  );
  const malformed = path.join(sessions, "bad.jsonl");
  writeFileSync(malformed, "not-json\n");
  assert.throws(
    () =>
      inspectPersistedSession({
        sessionFile: malformed,
        nativeSessionDir: sessions,
        userTexts: {},
        assistantTokens: {},
      }),
    /SM016_SESSION_JSONL_MALFORMED/,
  );
});
