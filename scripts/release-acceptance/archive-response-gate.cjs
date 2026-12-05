"use strict";

// Acceptance-only Electron-main fixture. It is intentionally outside the app
// worktree so it can be injected with NODE_OPTIONS without changing app code.
const crypto = require("node:crypto");
const nodeFs = require("node:fs");
const path = require("node:path");

const CLOSE_CHANNEL = "chat:closeSession";
const ARCHIVE_CHANNEL = "workspaces:archive";
const MAX_GATE_MS = 15_000;
const POLL_MS = 100;

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function fail(message) {
  throw new Error(`archive-response-gate: ${message}`);
}

function isInside(root, candidate) {
  return candidate !== root && candidate.startsWith(`${root}${path.sep}`);
}

function lstat(fs, candidate, label) {
  try {
    return fs.lstatSync(candidate);
  } catch (error) {
    fail(`${label} is unavailable`);
  }
}

function checkedRoot(fs, rootInput) {
  if (typeof rootInput !== "string" || !path.isAbsolute(rootInput)) {
    fail("PD_ACCEPT_ROOT must be an absolute directory");
  }
  const rootStat = lstat(fs, rootInput, "PD_ACCEPT_ROOT");
  if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
    fail("PD_ACCEPT_ROOT must be a non-symlink directory");
  }
  let root;
  try {
    root = fs.realpathSync(rootInput);
  } catch (error) {
    fail("PD_ACCEPT_ROOT cannot be resolved");
  }
  if (!path.isAbsolute(root)) fail("PD_ACCEPT_ROOT did not resolve absolutely");
  return { real: root, logical: path.resolve(rootInput) };
}

// Check every existing component instead of merely trusting a lexical prefix.
// The only allowed missing component is the final leaf (audit/release files).
function checkedContainedPath(fs, rootInfo, input, label, allowMissingLeaf) {
  if (typeof input !== "string" || !path.isAbsolute(input)) {
    fail(`${label} must be an absolute path`);
  }
  const logicalCandidate = path.resolve(input);
  // Stored paths are physical after initial validation, while env/control
  // paths can use macOS's /var spelling. Accept either owned spelling.
  const spellingRoot = isInside(rootInfo.logical, logicalCandidate)
    ? rootInfo.logical
    : isInside(rootInfo.real, logicalCandidate)
      ? rootInfo.real
      : null;
  if (!spellingRoot) fail(`${label} escapes PD_ACCEPT_ROOT`);

  // Reject links in the caller's spelling of the evidence tree before
  // canonicalizing /var to /private/var on macOS.
  const logicalParts = path
    .relative(spellingRoot, logicalCandidate)
    .split(path.sep);
  let logicalCurrent = spellingRoot;
  for (let index = 0; index < logicalParts.length; index += 1) {
    logicalCurrent = path.join(logicalCurrent, logicalParts[index]);
    let stat;
    try {
      stat = fs.lstatSync(logicalCurrent);
    } catch (error) {
      if (
        allowMissingLeaf &&
        index === logicalParts.length - 1 &&
        error &&
        error.code === "ENOENT"
      )
        break;
      fail(`${label} is unavailable`);
    }
    if (stat.isSymbolicLink()) fail(`${label} contains a symlink`);
    if (index < logicalParts.length - 1 && !stat.isDirectory())
      fail(`${label} has a non-directory parent`);
  }

  let candidate = logicalCandidate;
  try {
    candidate = fs.realpathSync(candidate);
  } catch (error) {
    if (!(allowMissingLeaf && error && error.code === "ENOENT"))
      fail(`${label} cannot be resolved`);
    try {
      candidate = path.join(
        fs.realpathSync(path.dirname(candidate)),
        path.basename(candidate),
      );
    } catch (_) {
      fail(`${label} parent cannot be resolved`);
    }
  }
  if (!isInside(rootInfo.real, candidate))
    fail(`${label} resolves outside PD_ACCEPT_ROOT`);
  return candidate;
}

function checkedRegularFile(fs, root, input, label) {
  const candidate = checkedContainedPath(fs, root, input, label, false);
  const stat = lstat(fs, candidate, label);
  if (!stat.isFile()) fail(`${label} must be a regular file`);
  return candidate;
}

function parseControl(fs, env) {
  const root = checkedRoot(fs, env.PD_ACCEPT_ROOT);
  if (!env.PD_ACCEPT_ARCHIVE_CONTROL || !env.PD_ACCEPT_ARCHIVE_AUDIT) {
    fail("PD_ACCEPT_ARCHIVE_CONTROL and PD_ACCEPT_ARCHIVE_AUDIT are required");
  }
  const controlPath = checkedRegularFile(
    fs,
    root,
    env.PD_ACCEPT_ARCHIVE_CONTROL,
    "PD_ACCEPT_ARCHIVE_CONTROL",
  );
  let control;
  try {
    control = JSON.parse(fs.readFileSync(controlPath, "utf8"));
  } catch (error) {
    fail("PD_ACCEPT_ARCHIVE_CONTROL is not valid JSON");
  }
  const expected = [
    "armed",
    "releaseFile",
    "runId",
    "runtimeIds",
    "workspaceId",
  ];
  if (
    !isPlainObject(control) ||
    Object.keys(control).sort().join(",") !== expected.join(",")
  ) {
    fail("PD_ACCEPT_ARCHIVE_CONTROL has an invalid shape");
  }
  if (
    typeof control.runId !== "string" ||
    control.runId.length === 0 ||
    typeof control.armed !== "boolean" ||
    !(
      typeof control.workspaceId === "string" || control.workspaceId === null
    ) ||
    !Array.isArray(control.runtimeIds) ||
    control.runtimeIds.some(
      (runtimeId) => typeof runtimeId !== "string" || runtimeId.length === 0,
    ) ||
    new Set(control.runtimeIds).size !== control.runtimeIds.length ||
    typeof control.releaseFile !== "string"
  ) {
    fail("PD_ACCEPT_ARCHIVE_CONTROL has invalid values");
  }
  const auditPath = checkedContainedPath(
    fs,
    root,
    env.PD_ACCEPT_ARCHIVE_AUDIT,
    "PD_ACCEPT_ARCHIVE_AUDIT",
    true,
  );
  const releaseFile = checkedContainedPath(
    fs,
    root,
    control.releaseFile,
    "releaseFile",
    true,
  );
  // Every interception owns this immutable value. Do not retain a mutable
  // "current control": concurrent closes may legitimately observe different
  // armed/runtime values from consecutive atomic control-file writes.
  return Object.freeze({
    armed: control.armed,
    releaseFile,
    runId: control.runId,
    runtimeIds: Object.freeze([...control.runtimeIds]),
    workspaceId: control.workspaceId,
    root: Object.freeze({ real: root.real, logical: root.logical }),
    auditPath,
    controlPath,
  });
}

function hasInitialOwnership(control, initial) {
  // runtimeIds, armed, and workspaceId are deliberately live per invocation.
  // All evidence ownership fields must remain attached to the installation's
  // run; accepting a replacement run here could gate/audit the wrong run.
  return (
    control.runId === initial.runId &&
    control.root.real === initial.root.real &&
    control.auditPath === initial.auditPath &&
    control.releaseFile === initial.releaseFile
  );
}

function controlErrorMessage(error) {
  return error instanceof Error ? error.message : "control validation failed";
}

function defaultClock() {
  return {
    now: () => Date.now(),
    sleep: (milliseconds) =>
      new Promise((resolve) => setTimeout(resolve, milliseconds)),
  };
}

function responseSha256(result) {
  return crypto
    .createHash("sha256")
    .update(JSON.stringify(result))
    .digest("hex");
}

function requestField(argumentsList, field) {
  const request = argumentsList[1];
  return isPlainObject(request) && typeof request[field] === "string"
    ? request[field]
    : null;
}

function isSuccessfulResponse(result) {
  return isPlainObject(result) && result.ok === true;
}

function installForTest(options) {
  const supplied = options || {};
  const fs = supplied.fs || nodeFs;
  const env = supplied.env || process.env;
  const ipcMain = supplied.ipcMain;
  const clock = supplied.clock || defaultClock();
  const pid = supplied.pid === undefined ? process.pid : supplied.pid;
  if (!ipcMain || typeof ipcMain.handle !== "function")
    fail("ipcMain.handle is required");
  if (typeof clock.now !== "function" || typeof clock.sleep !== "function") {
    fail("clock must supply now() and sleep()");
  }

  const initialControl = parseControl(fs, env);
  const originalHandle = ipcMain.handle;
  let consumed = false;

  // A failed audit write is deliberately not allowed to change an app IPC
  // result. Paths are validated at install and revalidated before every write.
  // `snapshot` is invocation-local, never a shared current-control variable.
  function audit(snapshot, event, fields) {
    try {
      checkedContainedPath(
        fs,
        snapshot.root,
        snapshot.auditPath,
        "PD_ACCEPT_ARCHIVE_AUDIT",
        true,
      );
      fs.appendFileSync(
        snapshot.auditPath,
        `${JSON.stringify({ event, runId: snapshot.runId, pid, ...fields })}\n`,
        "utf8",
      );
    } catch (_) {
      // The fixture must not turn an already-successful close into an IPC error.
    }
  }

  function invocationControl(channel) {
    try {
      const snapshot = parseControl(fs, env);
      if (!hasInitialOwnership(snapshot, initialControl)) {
        fail("control ownership identity changed after installation");
      }
      return snapshot;
    } catch (error) {
      // Control is deliberately read before the genuine handler so this
      // diagnostic records the invocation boundary. It never rejects, skips,
      // or rewrites that handler's eventual result: an invalid later control
      // makes acceptance fail by omitting its gate, not by inventing IPC state.
      audit(initialControl, "control-invalid", {
        channel,
        atMs: clock.now(),
        reason: controlErrorMessage(error),
      });
      return null;
    }
  }

  function releasePresent(snapshot) {
    try {
      const candidate = checkedContainedPath(
        fs,
        snapshot.root,
        snapshot.releaseFile,
        "releaseFile",
        true,
      );
      const stat = fs.lstatSync(candidate);
      return stat.isFile() && !stat.isSymbolicLink();
    } catch (_) {
      return false;
    }
  }

  async function holdFirstClose(snapshot, runtimeId, hash) {
    const heldAt = clock.now();
    audit(snapshot, "gate-held", {
      runtimeId,
      atMs: heldAt,
      responseSha256: hash,
    });
    while (true) {
      if (releasePresent(snapshot)) {
        audit(snapshot, "gate-released", {
          runtimeId,
          atMs: clock.now(),
          responseSha256: hash,
        });
        return;
      }
      const elapsed = clock.now() - heldAt;
      if (elapsed >= MAX_GATE_MS) {
        audit(snapshot, "gate-timeout", {
          runtimeId,
          atMs: clock.now(),
          responseSha256: hash,
        });
        return;
      }
      await clock.sleep(Math.min(POLL_MS, MAX_GATE_MS - elapsed));
    }
  }

  function wrapClose(listener) {
    return async function archiveResponseGateClose() {
      // Take one validated, immutable control snapshot for this invocation.
      // The handler remains the sole owner of its result and rejection.
      const snapshot = invocationControl(CLOSE_CHANNEL);
      const result = await listener.apply(this, arguments);
      const runtimeId = requestField(arguments, "runtimeId");
      if (
        !snapshot ||
        !snapshot.armed ||
        !runtimeId ||
        !snapshot.runtimeIds.includes(runtimeId) ||
        !isSuccessfulResponse(result)
      ) {
        return result;
      }
      let hash;
      try {
        hash = responseSha256(result);
      } catch (_) {
        return result;
      }
      audit(snapshot, "close-succeeded", {
        runtimeId,
        atMs: clock.now(),
        responseSha256: hash,
      });
      if (!consumed) {
        consumed = true;
        await holdFirstClose(snapshot, runtimeId, hash);
      }
      return result;
    };
  }

  function wrapArchive(listener) {
    return function archiveResponseGateArchive() {
      const snapshot = invocationControl(ARCHIVE_CHANNEL);
      const workspaceId = requestField(arguments, "workspaceId");
      if (
        snapshot &&
        snapshot.armed &&
        snapshot.workspaceId !== null &&
        workspaceId === snapshot.workspaceId
      ) {
        audit(snapshot, "archive-invoked", { workspaceId, atMs: clock.now() });
      }
      return listener.apply(this, arguments);
    };
  }

  function patchedHandle(channel, listener) {
    if (channel === CLOSE_CHANNEL && typeof listener === "function") {
      return originalHandle.call(this, channel, wrapClose(listener));
    }
    if (channel === ARCHIVE_CHANNEL && typeof listener === "function") {
      return originalHandle.call(this, channel, wrapArchive(listener));
    }
    return originalHandle.apply(this, arguments);
  }

  ipcMain.handle = patchedHandle;
  globalThis.__PI_DECK_ARCHIVE_RESPONSE_GATE_INSTALLED__ = true;
  return {
    control: initialControl,
    uninstall() {
      if (ipcMain.handle === patchedHandle) ipcMain.handle = originalHandle;
    },
  };
}

// Requiring this from Pi/observer/node subprocesses is inert. The browser app
// opts in with explicit control and audit paths; invalid roots fail closed.
if (
  process.type === "browser" &&
  process.env.PD_ACCEPT_ARCHIVE_CONTROL &&
  process.env.PD_ACCEPT_ARCHIVE_AUDIT
) {
  const electron = require("electron");
  installForTest({ ipcMain: electron.ipcMain });
}

module.exports = { installForTest };
