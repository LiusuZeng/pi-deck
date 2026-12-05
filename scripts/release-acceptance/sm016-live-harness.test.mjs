import assert from "node:assert/strict";
import {
  appendFileSync,
  mkdtempSync,
  mkdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { inspectPersistedSession } from "./sm016-persisted-jsonl.mjs";
import { waitForDurableConsumption } from "./sm016-live-harness.mjs";

const userTexts = { steer: "steer", followUp: "follow-up" };
const assistantTokens = { steer: "ack-steer", followUp: "ack-follow-up" };

function fixture(lines = []) {
  const root = mkdtempSync(path.join(os.tmpdir(), "sm016-live-harness-"));
  const nativeSessionDir = path.join(root, "native-sessions");
  mkdirSync(nativeSessionDir);
  const sessionFile = path.join(nativeSessionDir, "session.jsonl");
  writeFileSync(sessionFile, lines.join("\n") + (lines.length ? "\n" : ""));
  return {
    nativeSessionDir,
    sessionFile,
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}

function row(role, content) {
  return JSON.stringify({ type: "message", message: { role, content } });
}

function durableStatus(sessionFile) {
  return async () => ({
    runtimeId: "runtime-1",
    backendMode: "real",
    state: { sessionFile },
  });
}

function waitArguments(sessionFile, nativeSessionDir, options) {
  return [
    {
      page: {},
      startedAt: 0,
      nativeSessionDir,
      userTexts,
      assistantTokens,
    },
    { durableStatus: durableStatus(sessionFile), ...options },
  ];
}

test("SM-016 waits for a native acknowledgement appended after the visible/read boundary", async () => {
  const actual = fixture([row("user", "steer"), row("user", "follow-up")]);
  try {
    const before = inspectPersistedSession({
      sessionFile: actual.sessionFile,
      nativeSessionDir: actual.nativeSessionDir,
      userTexts,
      assistantTokens,
    });
    // The old one-shot assertion is red for this valid-but-deferred append.
    assert.equal(before.userTextCounts.steer, 1);
    assert.equal(before.userTextCounts.followUp, 1);
    assert.throws(() => {
      if (
        before.assistantTokenCounts.steer < 1 ||
        before.assistantTokenCounts.followUp < 1
      )
        throw new Error("SM016_DURABLE_CONSUMPTION_MISSING");
    }, /SM016_DURABLE_CONSUMPTION_MISSING/);

    let now = 0;
    const result = await waitForDurableConsumption(
      ...waitArguments(actual.sessionFile, actual.nativeSessionDir, {
        now: () => now,
        sleep: async (timeout) => {
          now += timeout;
          appendFileSync(
            actual.sessionFile,
            `${row("assistant", "ack-steer ack-follow-up")}\n`,
          );
        },
      }),
    );

    assert.deepEqual(result.persisted.userTextCounts, {
      steer: 1,
      followUp: 1,
    });
    assert.deepEqual(result.persisted.assistantTokenCounts, {
      steer: 1,
      followUp: 1,
    });
  } finally {
    actual.cleanup();
  }
});

test("SM-016 durable wait rejects missing and duplicate durable consumption", async () => {
  const missing = fixture([row("user", "steer"), row("user", "follow-up")]);
  try {
    let now = 0;
    const waits = [];
    await assert.rejects(
      waitForDurableConsumption(
        ...waitArguments(missing.sessionFile, missing.nativeSessionDir, {
          now: () => now,
          sleep: async (timeout) => {
            waits.push(timeout);
            now += timeout;
          },
        }),
      ),
      /SM016_DURABLE_CONSUMPTION_MISSING/,
    );
    assert.equal(
      waits.reduce((total, timeout) => total + timeout, 0),
      15_000,
    );
  } finally {
    missing.cleanup();
  }

  const duplicate = fixture([
    row("user", "steer"),
    row("user", "steer"),
    row("user", "follow-up"),
    row("assistant", "ack-steer ack-follow-up"),
  ]);
  try {
    let slept = false;
    await assert.rejects(
      waitForDurableConsumption(
        ...waitArguments(duplicate.sessionFile, duplicate.nativeSessionDir, {
          now: () => 0,
          sleep: async () => {
            slept = true;
          },
        }),
      ),
      /SM016_DURABLE_CONSUMPTION_MISSING/,
    );
    assert.equal(slept, false);
  } finally {
    duplicate.cleanup();
  }
});

test("SM-016 durable wait fails closed for malformed JSONL", async () => {
  const actual = fixture(["not-json"]);
  try {
    await assert.rejects(
      waitForDurableConsumption(
        ...waitArguments(actual.sessionFile, actual.nativeSessionDir, {
          now: () => 0,
          sleep: async () => assert.fail("malformed JSONL must not retry"),
        }),
      ),
      /SM016_SESSION_JSONL_MALFORMED/,
    );
  } finally {
    actual.cleanup();
  }
});

test("SM-016 durable wait does not renew its status budget for JSONL polling", async () => {
  const actual = fixture([row("user", "steer"), row("user", "follow-up")]);
  try {
    let now = 0;
    const waits = [];
    await assert.rejects(
      waitForDurableConsumption(
        ...waitArguments(actual.sessionFile, actual.nativeSessionDir, {
          durableStatus: async (_page, deadline) => {
            assert.equal(deadline, 15_000);
            now = 14_900;
            return {
              runtimeId: "runtime-1",
              backendMode: "real",
              state: { sessionFile: actual.sessionFile },
            };
          },
          now: () => now,
          sleep: async (timeout) => {
            waits.push(timeout);
            now += timeout;
          },
        }),
      ),
      /SM016_DURABLE_CONSUMPTION_MISSING/,
    );
    assert.deepEqual(waits, [100]);
  } finally {
    actual.cleanup();
  }
});

test("SM-016 rejects complete evidence delivered after the shared deadline", async () => {
  const actual = fixture([
    row("user", "steer"),
    row("user", "follow-up"),
    row("assistant", "ack-steer ack-follow-up"),
  ]);
  try {
    for (const lateStage of ["status", "read"]) {
      let now = 0;
      await assert.rejects(
        waitForDurableConsumption(
          ...waitArguments(actual.sessionFile, actual.nativeSessionDir, {
            now: () => now,
            durableStatus: async () => {
              if (lateStage === "status") now = 15_001;
              return durableStatus(actual.sessionFile)();
            },
            inspect: (args) => {
              const result = inspectPersistedSession(args);
              now = 15_001;
              return result;
            },
            sleep: async () => assert.fail("expired evidence must fail"),
          }),
        ),
        /SM016_DURABLE_CONSUMPTION_MISSING/,
      );
    }
  } finally {
    actual.cleanup();
  }
});

test("SM-016 durable wait caps the shared budget by remaining flow time", async () => {
  const actual = fixture([row("user", "steer"), row("user", "follow-up")]);
  try {
    let now = 239_990;
    const waits = [];
    await assert.rejects(
      waitForDurableConsumption(
        ...waitArguments(actual.sessionFile, actual.nativeSessionDir, {
          now: () => now,
          sleep: async (timeout) => {
            waits.push(timeout);
            now += timeout;
          },
        }),
      ),
      /SM016_DURABLE_CONSUMPTION_MISSING/,
    );
    assert.deepEqual(waits, [10]);
  } finally {
    actual.cleanup();
  }
});
