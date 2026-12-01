import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import {
  DEFAULT_RESTART_TIMEOUT_MS,
  restartOwnedElectron,
} from "./restart-owned-electron.mjs";

const identity = { pid: 4101, pgid: 4101, startMicros: 9_001 };
const rows = [
  {
    pid: identity.pid,
    ppid: 1,
    pgid: identity.pgid,
    startMicros: identity.startMicros,
  },
];

function child() {
  const value = new EventEmitter();
  value.pid = identity.pid;
  value.exitCode = null;
  value.signalCode = null;
  value.killed = false;
  return value;
}

function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

async function nextTurn() {
  await new Promise((resolve) => setImmediate(resolve));
}

async function assertRejectedWithoutSignal(options, code) {
  const signals = [];
  await assert.rejects(
    restartOwnedElectron({
      child: options.child ?? child(),
      identity: options.identity ?? identity,
      readSnapshot: options.readSnapshot ?? (() => rows),
      signal: (pid, name) => signals.push([pid, name]),
      timeoutMs: options.timeoutMs ?? 50,
    }),
    (error) => {
      assert.equal(error.code, code);
      return true;
    },
  );
  assert.deepEqual(
    signals,
    [],
    "an unverified identity must never be signaled",
  );
}

function emitExit(process, code, signal) {
  process.exitCode = code;
  process.signalCode = signal;
  process.emit("exit", code, signal);
}

test("controlled crash signals only the fresh owned main PID and waits for its actual receipt", async () => {
  const process = child();
  const releaseExit = deferred();
  const signals = [];
  let settled = false;
  const resultPromise = restartOwnedElectron({
    child: process,
    identity,
    readSnapshot: () => rows,
    signal: (pid, name) => {
      signals.push([pid, name]);
      void releaseExit.promise.then(() => emitExit(process, null, "SIGKILL"));
    },
    timeoutMs: 100,
  });
  resultPromise.then(() => {
    settled = true;
  });

  await nextTurn();
  assert.deepEqual(signals, [[identity.pid, "SIGKILL"]]);
  assert.equal(
    settled,
    false,
    "the controlled-crash receipt must come from the later exit event",
  );

  releaseExit.resolve();
  const result = await resultPromise;
  assert.deepEqual(result, {
    mechanism: "verified-main-pid-controlled-crash-sigkill",
    identity,
    receipt: { kind: "controlled-crash", code: null, signal: "SIGKILL" },
  });
});

test("rejects a stale start-time identity without signaling", async () => {
  await assertRejectedWithoutSignal(
    {
      readSnapshot: () => [
        { ...rows[0], startMicros: identity.startMicros + 1 },
      ],
    },
    "SM016_RESTART_IDENTITY_STALE",
  );
});

test("rejects a changed child PID without signaling", async () => {
  const process = child();
  process.pid += 1;
  await assertRejectedWithoutSignal(
    { child: process },
    "SM016_RESTART_CHILD_NOT_LIVE",
  );
});

test("rejects a changed process group without signaling", async () => {
  await assertRejectedWithoutSignal(
    {
      readSnapshot: () => [{ ...rows[0], pgid: identity.pgid + 1 }],
    },
    "SM016_RESTART_IDENTITY_STALE",
  );
});

test("rejects identity reuse found by the final fresh kernel snapshot without signaling", async () => {
  let snapshotCalls = 0;
  await assertRejectedWithoutSignal(
    {
      readSnapshot: () => {
        snapshotCalls += 1;
        return snapshotCalls === 1
          ? rows
          : [{ ...rows[0], startMicros: identity.startMicros + 1 }];
      },
    },
    "SM016_RESTART_IDENTITY_STALE",
  );
  assert.equal(snapshotCalls, 2);
});

test("rejects an already-exited child without signaling", async () => {
  const process = child();
  process.exitCode = 0;
  await assertRejectedWithoutSignal(
    { child: process },
    "SM016_RESTART_CHILD_NOT_LIVE",
  );
});

test("rejects an observed exit with the wrong signal", async () => {
  const process = child();
  await assert.rejects(
    restartOwnedElectron({
      child: process,
      identity,
      readSnapshot: () => rows,
      signal: () => emitExit(process, null, "SIGTERM"),
      timeoutMs: 100,
    }),
    (error) => error.code === "SM016_RESTART_UNEXPECTED_EXIT",
  );
});

test("rejects an observed exit with an exit code", async () => {
  const process = child();
  await assert.rejects(
    restartOwnedElectron({
      child: process,
      identity,
      readSnapshot: () => rows,
      signal: () => emitExit(process, 7, null),
      timeoutMs: 100,
    }),
    (error) => error.code === "SM016_RESTART_UNEXPECTED_EXIT",
  );
});

test("rejects a natural clean exit instead of accepting it as a controlled crash", async () => {
  const process = child();
  await assert.rejects(
    restartOwnedElectron({
      child: process,
      identity,
      readSnapshot: () => rows,
      signal: () => emitExit(process, 0, null),
      timeoutMs: 100,
    }),
    (error) => error.code === "SM016_RESTART_UNEXPECTED_EXIT",
  );
});

test("requires the ChildProcess receipt to match the observed SIGKILL exit", async () => {
  const process = child();
  await assert.rejects(
    restartOwnedElectron({
      child: process,
      identity,
      readSnapshot: () => rows,
      signal: () => {
        process.exitCode = 0;
        process.signalCode = null;
        process.emit("exit", null, "SIGKILL");
      },
      timeoutMs: 100,
    }),
    (error) => error.code === "SM016_RESTART_UNEXPECTED_EXIT",
  );
});

test("keeps the 15-second default and fails when SIGKILL has no exit receipt", async () => {
  assert.equal(DEFAULT_RESTART_TIMEOUT_MS, 15_000);
  const process = child();
  const signals = [];
  await assert.rejects(
    restartOwnedElectron({
      child: process,
      identity,
      readSnapshot: () => rows,
      signal: (pid, name) => {
        signals.push([pid, name]);
      },
      timeoutMs: 10,
    }),
    (error) => error.code === "SM016_CLOSE_TIMEOUT",
  );
  assert.deepEqual(signals, [[identity.pid, "SIGKILL"]]);
});

test("fails when the SIGKILL operation reports an error", async () => {
  const process = child();
  const signals = [];
  await assert.rejects(
    restartOwnedElectron({
      child: process,
      identity,
      readSnapshot: () => rows,
      signal: (pid, name) => {
        signals.push([pid, name]);
        throw new Error("operation not permitted");
      },
      timeoutMs: 100,
    }),
    (error) => {
      assert.equal(error.code, "SM016_RESTART_SIGNAL_FAILED");
      assert.match(error.message, /operation not permitted/);
      return true;
    },
  );
  assert.deepEqual(signals, [[identity.pid, "SIGKILL"]]);
});

console.log("restart-owned-electron offline tests: PASS");
