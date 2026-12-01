#!/usr/bin/env node
/**
 * Transparent stdio observer for the external SM-016 release harness.
 * It forwards every byte unchanged and records only bounded control evidence.
 */
import { createHash, randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { appendFileSync, mkdirSync } from "node:fs";
import path from "node:path";
import { Transform } from "node:stream";
import {
  establishDetachedRoot,
  liveOwnedGroupIds,
  readProcessSnapshot,
  retainOwnedDescendants,
  verifySnapshotHelper,
} from "./sm016-process-identity.mjs";

const GRACE_MS = 1_000;
const KILL_SETTLE_MS = 500;
const EOF_GRACE_MS = 100;
const target = process.env.PI_DECK_SM016_PI_TARGET;
const logFile = process.env.PI_DECK_SM016_OBSERVER_LOG;
const registryFile = process.env.PI_DECK_SM016_OBSERVER_REGISTRY;
let stopObserver;

for (const stream of [process.stdout, process.stderr]) {
  stream.on("error", (error) => {
    if (error.code === "EPIPE") {
      stopObserver?.(
        "SIGTERM",
        stream === process.stdout ? "stdout_epipe" : "stderr_epipe",
      );
      return;
    }
    throw error;
  });
}

function main(targetPath, observerLog, helper) {
  const instanceId = randomUUID();
  const allowedTexts = new Set(parseAllowedTexts());
  const requests = new Map();
  let owned = new Map();
  const registeredIdentities = new Set();
  let root;
  let child;
  let childExit;
  let childClosed = false;
  let stopping = false;
  let requestedSignal;
  let shutdownReason;
  let graceTimer;
  let killTimer;
  let ownershipTimer;
  let eofTimer;
  let finished = false;
  mkdirSync(path.dirname(observerLog), { recursive: true });
  if (registryFile)
    mkdirSync(path.dirname(registryFile), { recursive: true, mode: 0o700 });
  const log = (record) =>
    appendFileSync(
      observerLog,
      `${JSON.stringify({ at: new Date().toISOString(), instanceId, ...record })}\n`,
      { mode: 0o600 },
    );
  const appendRegistry = (record) => {
    if (registryFile)
      appendFileSync(registryFile, `${JSON.stringify(record)}\n`, {
        mode: 0o600,
      });
  };
  log({
    event: "process_identity_ready",
    helperPath: helper.path,
    helperSha256: helper.sha256,
  });
  appendRegistry({
    event: "process_identity_helper",
    helperPath: helper.path,
    helperSha256: helper.sha256,
  });
  const ownProcess = (identity) => {
    if (!identity) return;
    const prior = owned.get(identity.pid);
    owned.set(identity.pid, identity);
    if (
      !prior ||
      prior.startMicros !== identity.startMicros ||
      prior.pgid !== identity.pgid
    )
      log({
        event: "owned_process",
        pid: identity.pid,
        pgid: identity.pgid,
        startMicros: identity.startMicros,
      });
    const key = `${identity.pid}:${identity.startMicros}:${identity.pgid}`;
    if (!registeredIdentities.has(key)) {
      appendRegistry({
        pid: identity.pid,
        pgid: identity.pgid,
        startMicros: identity.startMicros,
      });
      registeredIdentities.add(key);
    }
  };
  const hash = (value) => createHash("sha256").update(value).digest("hex");
  const queueSummary = (items) => {
    if (!Array.isArray(items))
      return { present: false, count: 0, allowedTextHashes: [] };
    return {
      present: true,
      count: items.length,
      allowedTextHashes: items
        .filter((item) => typeof item === "string" && allowedTexts.has(item))
        .map((item) => hash(item)),
    };
  };
  const observe = (direction, line) => {
    let record;
    try {
      record = JSON.parse(line);
    } catch {
      return;
    }
    if (!record || typeof record !== "object" || Array.isArray(record)) return;
    if (direction === "stdin") {
      const command = commandOf(record);
      const id = typeof record.id === "string" ? record.id : undefined;
      if (
        !id ||
        !command ||
        !["steer", "follow_up", "prompt"].includes(command)
      )
        return;
      const text = messageOf(record);
      const synthetic = typeof text === "string" && allowedTexts.has(text);
      log({
        event: "rpc_request",
        id,
        command,
        synthetic,
        ...(synthetic ? { textSha256: hash(text) } : {}),
      });
      requests.set(id, { command, synthetic });
      return;
    }
    if (record.type === "queue_update") {
      log({
        event: "queue_update",
        steering: queueSummary(record.steering),
        followUp: queueSummary(record.followUp),
      });
      return;
    }
    const id = typeof record.id === "string" ? record.id : undefined;
    const request = id ? requests.get(id) : undefined;
    if (
      !request ||
      record.type !== "response" ||
      record.command !== request.command ||
      typeof record.success !== "boolean"
    )
      return;
    requests.delete(id);
    log({
      event: "rpc_response",
      id,
      command: request.command,
      synthetic: request.synthetic,
      outcome: record.success === true ? "success" : "error",
    });
  };
  const snapshot = () => {
    const rows = readProcessSnapshot(helper);
    if (!rows) log({ event: "process_identity_unavailable" });
    return rows;
  };
  const refreshOwnedGroups = () => {
    const rows = snapshot();
    if (!rows || !root) return rows;
    const refreshed = retainOwnedDescendants({ root, owned, rows });
    owned = refreshed.owned;
    if (refreshed.rootLive)
      for (const identity of owned.values()) ownProcess(identity);
    return rows;
  };
  const signalOwnedGroups = (signal) => {
    const rows = refreshOwnedGroups();
    if (!rows) return [];
    const groups = liveOwnedGroupIds(owned, rows);
    for (const pgid of groups) {
      try {
        process.kill(-pgid, signal);
      } catch (error) {
        if (error.code !== "ESRCH")
          log({
            event: "group_signal_error",
            signal,
            pgid,
            code: error.code ?? "UNKNOWN",
          });
      }
    }
    return groups;
  };
  const closeStdio = () => {
    process.stdin.destroy();
    child?.stdin?.destroy();
    child?.stdout?.destroy();
    child?.stderr?.destroy();
  };
  const finish = () => {
    if (finished) return;
    finished = true;
    if (graceTimer) clearTimeout(graceTimer);
    if (killTimer) clearTimeout(killTimer);
    if (ownershipTimer) clearInterval(ownershipTimer);
    if (eofTimer) clearTimeout(eofTimer);
    closeStdio();
    const identitySignal =
      shutdownReason === "signal" ? requestedSignal : childExit?.signal;
    if (identitySignal) {
      for (const name of ["SIGINT", "SIGTERM", "SIGHUP"])
        process.removeAllListeners(name);
      process.kill(process.pid, identitySignal);
      return;
    }
    process.exit(childExit?.code ?? 1);
  };
  const forceKill = () => {
    if (finished) return;
    const groups = signalOwnedGroups("SIGKILL");
    log({
      event: "child_kill_requested",
      signal: "SIGKILL",
      groupCount: groups.length,
    });
    closeStdio();
    killTimer = setTimeout(() => {
      const rows = snapshot();
      const remaining = rows ? liveOwnedGroupIds(owned, rows) : undefined;
      log({
        event: "group_cleanup_result",
        signal: "SIGKILL",
        ...(remaining
          ? { groupsRemaining: remaining }
          : { outcome: "identity_unavailable" }),
      });
      finish();
    }, KILL_SETTLE_MS);
    killTimer.unref();
  };
  const stop = (signal, reason) => {
    if (finished) return;
    if (!stopping) {
      stopping = true;
      requestedSignal = signal;
      shutdownReason = reason;
      log({
        event: reason === "signal" ? "forward_signal" : "observer_shutdown",
        signal,
        reason,
      });
      signalOwnedGroups(signal);
      graceTimer = setTimeout(forceKill, GRACE_MS);
      graceTimer.unref();
    }
    if (childClosed) finish();
  };
  stopObserver = stop;

  log({ event: "observer_start", argvCount: process.argv.length - 2 });
  child = spawn(targetPath, process.argv.slice(2), {
    env: process.env,
    stdio: ["pipe", "pipe", "pipe"],
    detached: true,
  });
  const initialRows = snapshot();
  root =
    initialRows &&
    establishDetachedRoot(initialRows, {
      pid: child.pid,
      parentPid: process.pid,
    });
  if (root) ownProcess(root);
  else log({ event: "process_identity_root_unavailable", pid: child.pid });
  ownershipTimer = setInterval(refreshOwnedGroups, 50);
  ownershipTimer.unref();
  refreshOwnedGroups();
  child.on("error", (error) => {
    log({ event: "spawn_error", code: error.code ?? "UNKNOWN" });
    childExit = { code: 127, signal: null };
    stop("SIGTERM", "spawn_error");
  });
  child.on("exit", (code, signal) => {
    childExit = { code, signal };
    log({ event: "child_exit", code, signal });
    if (!stopping) stop("SIGTERM", "parent_exit");
  });
  child.on("close", () => {
    childClosed = true;
    if (childExit) finish();
  });

  const stdinTap = new JsonlObserver("stdin", observe);
  const stdoutTap = new JsonlObserver("stdout", observe);
  process.stdin.pipe(stdinTap).pipe(child.stdin);
  child.stdout.pipe(stdoutTap).pipe(process.stdout);
  child.stderr.pipe(process.stderr);
  process.stdin.on("end", () => {
    eofTimer = setTimeout(() => stop("SIGTERM", "stdin_eof"), EOF_GRACE_MS);
    eofTimer.unref();
  });
  process.stdin.on("error", () => stop("SIGTERM", "stdin_error"));
  process.on("disconnect", () => stop("SIGTERM", "parent_disconnect"));
  child.stdin.on("error", () => undefined);
  child.stdout.on("error", () => undefined);
  child.stderr.on("error", () => undefined);
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"])
    process.on(signal, () => stop(signal, "signal"));
  log({ event: "observer_ready" });
}

class JsonlObserver extends Transform {
  constructor(direction, onLine) {
    super();
    this.direction = direction;
    this.onLine = onLine;
    this.segments = [];
    this.segmentBytes = 0;
    this.discardingOversizedLine = false;
  }
  _transform(chunk, _encoding, callback) {
    let offset = 0;
    while (offset < chunk.length) {
      const newline = chunk.indexOf(0x0a, offset);
      if (this.discardingOversizedLine) {
        if (newline < 0) break;
        this.discardingOversizedLine = false;
        offset = newline + 1;
        continue;
      }
      const end = newline < 0 ? chunk.length : newline;
      this.add(chunk.subarray(offset, end));
      if (newline < 0) break;
      if (!this.discardingOversizedLine) this.emitLine();
      this.reset();
      this.discardingOversizedLine = false;
      offset = newline + 1;
    }
    this.push(chunk);
    callback();
  }
  add(segment) {
    this.segmentBytes += segment.length;
    if (this.segmentBytes > 1024 * 1024) {
      this.reset();
      this.discardingOversizedLine = true;
      return;
    }
    this.segments.push(segment);
  }
  emitLine() {
    let line = Buffer.concat(this.segments, this.segmentBytes);
    if (line[line.length - 1] === 0x0d) line = line.subarray(0, -1);
    this.onLine(this.direction, line.toString("utf8"));
  }
  reset() {
    this.segments = [];
    this.segmentBytes = 0;
  }
}

function commandOf(record) {
  if (record.type === "command")
    return typeof record.command === "string" ? record.command : undefined;
  return typeof record.type === "string"
    ? record.type
    : typeof record.command === "string"
      ? record.command
      : undefined;
}
function messageOf(record) {
  if (typeof record.message === "string") return record.message;
  return record.params &&
    typeof record.params === "object" &&
    typeof record.params.message === "string"
    ? record.params.message
    : undefined;
}
function parseAllowedTexts() {
  try {
    const parsed = JSON.parse(process.env.PI_DECK_SM016_ALLOWED_TEXTS ?? "[]");
    return Array.isArray(parsed)
      ? parsed.filter((value) => typeof value === "string")
      : [];
  } catch {
    return [];
  }
}

if (!target || !logFile) {
  process.stderr.write(
    "SM-016 observer requires PI_DECK_SM016_PI_TARGET and PI_DECK_SM016_OBSERVER_LOG\n",
  );
  process.exitCode = 64;
} else if (process.platform !== "darwin") {
  process.stderr.write(
    "SM-016 observer requires macOS proc_pidinfo process identity containment\n",
  );
  process.exitCode = 69;
} else {
  try {
    const helper = verifySnapshotHelper({
      path: process.env.PI_DECK_SM016_PROCESS_SNAPSHOT,
      sha256: process.env.PI_DECK_SM016_PROCESS_SNAPSHOT_SHA256,
      root: process.env.PI_DECK_SM016_PROCESS_SNAPSHOT_ROOT,
    });
    main(target, logFile, helper);
  } catch {
    process.stderr.write(
      "SM-016 observer requires a verified owned process snapshot helper\n",
    );
    process.exitCode = 69;
  }
}
