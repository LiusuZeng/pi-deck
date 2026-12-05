import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { inspectPersistedSession } from "./sm016-persisted-jsonl.mjs";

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
