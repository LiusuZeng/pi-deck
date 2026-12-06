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
import {
  assistantMarkerEvidence,
  inspectPersistedSession,
} from "./sm016-persisted-jsonl.mjs";
import {
  boundedDurableStatus,
  collectAcknowledgementEvidence,
  compareRenderedAcknowledgements,
  observeVisibleAcknowledgements,
  waitForDurableConsumption,
} from "./sm016-live-harness.mjs";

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
    let statusRead = false;
    const waits = [];
    await assert.rejects(
      waitForDurableConsumption(
        ...waitArguments(actual.sessionFile, actual.nativeSessionDir, {
          durableStatus: async (_page, deadline) => {
            assert.equal(deadline, 15_000);
            if (!statusRead) {
              statusRead = true;
              now = 14_900;
            }
            return durableStatus(actual.sessionFile)();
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

test("SM-016 selected parent status binds the current session before DOM evidence", async () => {
  const priorWindow = globalThis.window;
  try {
    globalThis.window = {
      piDeck: {
        chat: {
          getSnapshot: async () => ({
            runtimeId: "runtime-1",
            state: { sessionFile: "/private/tmp/session.jsonl" },
            messages: [],
          }),
          getRuntimeStatus: async ({ runtimeId }) => ({
            runtimeId,
            backendMode: "real",
            state: { sessionFile: "/private/tmp/session.jsonl" },
          }),
        },
      },
    };
    const actual = await boundedDurableStatus(
      { evaluate: async (callback) => callback() },
      Date.now() + 1_000,
    );
    assert.equal(actual.runtimeId, "runtime-1");
    assert.equal(actual.state.sessionFile, "/private/tmp/session.jsonl");
  } finally {
    globalThis.window = priorWindow;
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

function receipt(status = "consumed") {
  return {
    count: async () => 1,
    isVisible: async () => true,
    getAttribute: async () => status,
  };
}
function rendererPage(rows) {
  return {
    getByLabel: () => ({
      locator: () => ({
        evaluateAll: async (callback) => callback(rows),
        filter: ({ hasText }) => {
          const matching = () =>
            rows.filter((row) => row.innerText.includes(hasText));
          return {
            count: async () => matching().length,
            first: () => ({
              isVisible: async () => {
                const first = matching()[0];
                return (
                  first !== undefined &&
                  first.display !== "none" &&
                  first.visibility !== "hidden"
                );
              },
            }),
          };
        },
      }),
    }),
  };
}
function domRow(text, { display = "block", visibility = "visible" } = {}) {
  return {
    innerText: text,
    display,
    visibility,
    getBoundingClientRect: () =>
      display === "none" || visibility === "hidden"
        ? { width: 0, height: 0 }
        : { width: 1, height: 1 },
  };
}

async function withComputedStyle(callback) {
  const prior = globalThis.getComputedStyle;
  globalThis.getComputedStyle = (row) => ({
    display: row.display,
    visibility: row.visibility,
  });
  try {
    return await callback();
  } finally {
    globalThis.getComputedStyle = prior;
  }
}

test("SM-016 freezes only visible acknowledgement rows at its completion boundary", async () => {
  await withComputedStyle(async () => {
    const observed = await observeVisibleAcknowledgements({
      page: rendererPage([
        domRow("ack-steer", { display: "none" }),
        domRow("ack-follow-up", { visibility: "hidden" }),
        domRow("ack-steer"),
        domRow("ack-follow-up"),
      ]),
      deadline: Date.now() + 1_000,
      assistantTokens,
      receipts: { steer: receipt(), followUp: receipt() },
    });
    assert.deepEqual(observed.assistantRows, ["ack-steer", "ack-follow-up"]);
  });
});

test("SM-016 evidence stage freezes a bad DOM projection before durable append", async () => {
  await withComputedStyle(async () => {
    const rows = [domRow("ack-steer ack-follow-up")];
    const events = [];
    await assert.rejects(
      collectAcknowledgementEvidence(
        {
          page: rendererPage(rows),
          startedAt: Date.now(),
          capture: async () => events.push("capture"),
          nativeSessionDir: "/private/sessions",
          userTexts,
          assistantTokens,
          receipts: { steer: receipt(), followUp: receipt() },
          stageDurableEvidence: () => events.push("durable"),
        },
        {
          selectedParent: async () => {
            events.push("parent");
            return {
              runtimeId: "runtime-1",
              backendMode: "real",
              state: { sessionFile: "/private/sessions/session.jsonl" },
            };
          },
          durableWait: async ({ expectedStatus }) => {
            events.push("wait");
            rows.splice(0, 1, domRow("ack-steer"), domRow("ack-follow-up"));
            return {
              status: expectedStatus,
              persisted: {
                assistantTokenCounts: { steer: 1, followUp: 1 },
                assistantMarkerBoundaries: [{ steer: 1 }, { followUp: 1 }],
              },
            };
          },
        },
      ),
      /SM016_RENDERED_ACKNOWLEDGEMENT_MISMATCH/,
    );
    assert.deepEqual(events, [
      "parent",
      "capture",
      "parent",
      "durable",
      "wait",
    ]);
  });
});

test("SM-016 observation retains the original absolute flow deadline", async () => {
  const startedAt = Date.now() - 60_000;
  const evidence = {
    counts: { steer: 1, followUp: 1 },
    boundaries: [{ steer: 1 }, { followUp: 1 }],
  };
  const status = {
    runtimeId: "runtime-1",
    backendMode: "real",
    state: { sessionFile: "/private/sessions/session.jsonl" },
  };
  await collectAcknowledgementEvidence(
    {
      page: rendererPage([domRow("ack-steer"), domRow("ack-follow-up")]),
      startedAt,
      capture: async () => undefined,
      nativeSessionDir: "/private/sessions",
      userTexts,
      assistantTokens,
      receipts: { steer: receipt(), followUp: receipt() },
      stageDurableEvidence: () => undefined,
    },
    {
      selectedParent: async () => status,
      observe: async ({ deadline }) => {
        assert.equal(deadline, startedAt + 240_000);
        return { evidence };
      },
      durableWait: async () => ({
        status,
        persisted: {
          assistantTokenCounts: evidence.counts,
          assistantMarkerBoundaries: evidence.boundaries,
        },
      }),
    },
  );
});

test("SM-016 evidence stage rejects a parent that changes across DOM sampling", async () => {
  await withComputedStyle(async () => {
    let parentReads = 0;
    let durableWaited = false;
    await assert.rejects(
      collectAcknowledgementEvidence(
        {
          page: rendererPage([domRow("ack-steer"), domRow("ack-follow-up")]),
          startedAt: Date.now(),
          capture: async () => undefined,
          nativeSessionDir: "/private/sessions",
          userTexts,
          assistantTokens,
          receipts: { steer: receipt(), followUp: receipt() },
          stageDurableEvidence: () =>
            assert.fail("must not poll durable JSONL"),
        },
        {
          selectedParent: async () => ({
            runtimeId: `runtime-${++parentReads}`,
            backendMode: "real",
            state: { sessionFile: "/private/sessions/session.jsonl" },
          }),
          durableWait: async () => {
            durableWaited = true;
          },
        },
      ),
      /SM016_SELECTED_PARENT_CHANGED/,
    );
    assert.equal(durableWaited, false);
  });
});

test("SM-016 renderer observation times out when its DOM call stalls", async () => {
  const page = {
    getByLabel: () => ({
      locator: () => ({ evaluateAll: () => new Promise(() => {}) }),
    }),
  };
  await assert.rejects(
    observeVisibleAcknowledgements({
      page,
      deadline: Date.now() + 20,
      assistantTokens,
      receipts: { steer: receipt(), followUp: receipt() },
    }),
    /SM016_RENDERER_OBSERVATION_TIMEOUT/,
  );
});

function oldPresenceOnly(rows) {
  return (
    rows.some((text) => text.includes(assistantTokens.steer)) &&
    rows.some((text) => text.includes(assistantTokens.followUp))
  );
}
function compare(nativeMessages, assistantRows) {
  return compareRenderedAcknowledgements({
    nativeEvidence: assistantMarkerEvidence(nativeMessages, assistantTokens),
    renderedEvidence: assistantMarkerEvidence(
      assistantRows.map((text) => ({ role: "assistant", text })),
      assistantTokens,
    ),
  });
}

test("SM-016 rejects presence-only renderer projections with wrong marker boundaries", () => {
  const separateNative = [
    { role: "assistant", text: "ack-steer" },
    { role: "assistant", text: "ack-follow-up" },
  ];
  const combinedNative = [
    { role: "assistant", text: "ack-steer ack-follow-up" },
  ];
  for (const [nativeMessages, assistantRows] of [
    [separateNative, ["ack-steer ack-steer", "ack-follow-up"]],
    [separateNative, ["ack-steer", "ack-follow-up", "ack-follow-up"]],
    [separateNative, ["ack-follow-up", "ack-steer"]],
    [separateNative, ["ack-steer ack-follow-up"]],
    [combinedNative, ["ack-steer", "ack-follow-up"]],
  ]) {
    // The old count>0/first-visible predicate accepts every bad projection.
    assert.equal(oldPresenceOnly(assistantRows), true);
    assert.throws(
      () => compare(nativeMessages, assistantRows),
      /SM016_RENDERED_ACKNOWLEDGEMENT_MISMATCH/,
    );
  }
});

test("SM-016 accepts native acknowledgement repetitions and a shared message boundary", () => {
  const repeated = [
    { role: "assistant", text: "ack-steer" },
    { role: "assistant", text: "ack-steer" },
    { role: "assistant", text: "ack-follow-up" },
  ];
  assert.deepEqual(
    compare(
      repeated,
      repeated.map((message) => message.text),
    ),
    {
      counts: { steer: 2, followUp: 1 },
      boundaries: [{ steer: 1 }, { steer: 1 }, { followUp: 1 }],
    },
  );
  const shared = [{ role: "assistant", text: "ack-steer ack-follow-up" }];
  assert.deepEqual(compare(shared, [shared[0].text]), {
    counts: { steer: 1, followUp: 1 },
    boundaries: [{ steer: 1, followUp: 1 }],
  });
});
