#!/usr/bin/env node
/** Pure injected-snapshot regressions for SM-016 signal authorization. */
import assert from "node:assert/strict";
import {
  liveOwnedGroupIds,
  retainOwnedDescendants,
} from "./sm016-process-identity.mjs";

const root = { pid: 100, pgid: 100, startMicros: 1_000_001 };
const orphan = { pid: 200, pgid: 200, startMicros: 2_000_001 };

// Same PID/PGID but a different kernel start time is never signalable.
assert.deepEqual(
  liveOwnedGroupIds(new Map([[root.pid, root]]), [
    { pid: 100, ppid: 1, pgid: 100, startMicros: 9_000_001 },
  ]),
  [],
);

// A reused root PID cannot turn a new process or child into ownership.
const reusedRootSnapshot = [
  { pid: 100, ppid: 1, pgid: 100, startMicros: 9_000_001 },
  { pid: 101, ppid: 100, pgid: 100, startMicros: 9_000_002 },
];
const reused = retainOwnedDescendants({
  root,
  owned: new Map([[root.pid, root]]),
  rows: reusedRootSnapshot,
});
assert.equal(reused.rootLive, false);
assert.equal(reused.owned.has(101), false);
assert.deepEqual(liveOwnedGroupIds(reused.owned, reusedRootSnapshot), []);

// A known orphan remains signalable only while its exact identity is live in
// its recorded private process group, even after its original root is gone.
const orphanRows = [{ pid: 200, ppid: 1, pgid: 200, startMicros: 2_000_001 }];
const orphanState = retainOwnedDescendants({
  root,
  owned: new Map([
    [root.pid, root],
    [orphan.pid, orphan],
  ]),
  rows: orphanRows,
});
assert.equal(orphanState.rootLive, false);
assert.deepEqual(liveOwnedGroupIds(orphanState.owned, orphanRows), [200]);

console.log("sm016 process identity injected-snapshot self-test: PASS");
