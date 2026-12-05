#!/usr/bin/env node
/** Offline contract test: exercises only the adjacent fake subprocess fixture. */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync, spawn } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { resolveDeveloperTools } from "./contracts.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const observer = path.join(here, "sm016-rpc-observer.mjs");
const fixture = path.join(here, "sm016-observer-fake-pi.mjs");
const root = mkdtempSync(path.join(os.tmpdir(), "sm016-observer-offline-"));
const helperEnv = buildHelper(root);

try {
  const steer = "SM016_STEER_OFFLINE\nMULTILINE 😊";
  const followUp = "SM016_FOLLOWUP_OFFLINE";
  const afterOversized = "SM016_AFTER_OVERSIZED";
  const log = path.join(root, "observer.jsonl");
  const normal = await run({ log, allowed: [steer, followUp, afterOversized] });
  const privateText = `PRIVATE_SHOULD_NOT_APPEAR_${"x".repeat(1024 * 1024 + 32)}`;
  const payload = Buffer.from(
    [
      { id: "steer-1", type: "steer", message: steer },
      { id: "follow-1", type: "follow_up", message: followUp },
      { id: "error-1", type: "steer", message: "ERROR_RESPONSE" },
      { id: "mismatch-1", type: "steer", message: "MISMATCH_COMMAND" },
      { id: "private-1", type: "prompt", message: privateText },
      { id: "after-large-1", type: "prompt", message: afterOversized },
    ]
      .map((record) => `${JSON.stringify(record)}\n`)
      .join(""),
  );
  // Split within the UTF-8 emoji and include an oversized unterminated JSONL row.
  const emoji = payload.indexOf(Buffer.from("😊"));
  normal.child.stdin.write(payload.subarray(0, emoji + 2));
  normal.child.stdin.write(payload.subarray(emoji + 2, 10_003));
  normal.child.stdin.end(payload.subarray(10_003));
  const normalResult = await normal.done;
  assert.equal(normalResult.code, 0);
  assert.equal(normalResult.stderr, "");
  assert.deepEqual(
    normalResult.stdout
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line))
      .filter((record) => record.type === "response")
      .map((record) => record.id),
    [
      "steer-1",
      "follow-1",
      "error-1",
      "mismatch-1",
      "private-1",
      "after-large-1",
    ],
  );
  const records = jsonl(log);
  const hash = (value) => createHash("sha256").update(value).digest("hex");
  for (const [id, command, text] of [
    ["steer-1", "steer", steer],
    ["follow-1", "follow_up", followUp],
  ]) {
    const request = records.find(
      (record) =>
        record.event === "rpc_request" &&
        record.id === id &&
        record.command === command &&
        record.textSha256 === hash(text),
    );
    assert.ok(request);
    assert.ok(
      records.some(
        (record) =>
          record.event === "rpc_response" &&
          record.instanceId === request.instanceId &&
          record.id === id &&
          record.command === command &&
          record.outcome === "success",
      ),
    );
  }
  assert.ok(
    records.some(
      (record) =>
        record.event === "rpc_response" &&
        record.id === "error-1" &&
        record.outcome === "error",
    ),
    "real success:false response must be failure evidence",
  );
  assert.ok(
    !records.some(
      (record) => record.event === "rpc_response" && record.id === "mismatch-1",
    ),
    "mismatched response command must not pair",
  );
  const queueRows = records.filter((record) => record.event === "queue_update");
  assert.ok(
    queueRows.some((row) =>
      row.steering.allowedTextHashes.includes(hash(steer)),
    ),
  );
  assert.ok(
    queueRows.some((row) =>
      row.followUp.allowedTextHashes.includes(hash(followUp)),
    ),
  );
  assert.ok(
    queueRows.every(
      (row) =>
        Object.keys(row.steering).every((key) =>
          ["present", "count", "allowedTextHashes"].includes(key),
        ) &&
        Object.keys(row.followUp).every((key) =>
          ["present", "count", "allowedTextHashes"].includes(key),
        ),
    ),
  );
  const serialized = readFileSync(log, "utf8");
  assert.ok(
    !serialized.includes("PRIVATE_SHOULD_NOT_APPEAR") &&
      !serialized.includes("PRIVATE_QUEUE_TEXT"),
    "observer log must not retain arbitrary text",
  );
  assert.ok(
    records.some(
      (record) =>
        record.event === "rpc_request" &&
        record.id === "after-large-1" &&
        record.textSha256 === hash(afterOversized),
    ),
    "observer resumes framing after an oversized line",
  );
  assert.ok(
    records.every((record) => typeof record.instanceId === "string"),
    "every log row has an observer instance id",
  );

  const collisionLog = path.join(root, "collision.jsonl");
  const one = await run({ log: collisionLog, allowed: [steer] });
  const two = await run({ log: collisionLog, allowed: [steer] });
  one.child.stdin.write(
    `${JSON.stringify({ id: "collide", type: "steer", message: steer })}\n`,
  );
  two.child.stdin.write(
    `${JSON.stringify({ id: "collide", type: "steer", message: steer })}\n`,
  );
  try {
    // Observe replies before EOF starts the observer's intentional shutdown.
    // This case tests colliding RPC IDs, not whether targets start within its
    // 100ms EOF cleanup grace. Dedicated EOF tests below retain that contract.
    await waitFor(
      () =>
        jsonlIfPresent(collisionLog).filter(
          (row) => row.id === "collide" && row.event === "rpc_response",
        ).length === 2,
    );
  } finally {
    one.child.stdin.end();
    two.child.stdin.end();
    await Promise.all([one.done, two.done]);
  }
  const collisions = jsonl(collisionLog).filter((row) => row.id === "collide");
  const instances = new Set(collisions.map((row) => row.instanceId));
  assert.equal(
    instances.size,
    2,
    "same request IDs in different children remain distinguishable",
  );
  for (const instanceId of instances)
    assert.equal(
      collisions.filter(
        (row) => row.instanceId === instanceId && row.event === "rpc_response",
      ).length,
      1,
    );

  const unavailable = await collect(
    await run({
      log: path.join(root, "unavailable.jsonl"),
      env: {
        PI_DECK_SM016_PROCESS_SNAPSHOT: "",
        PI_DECK_SM016_PROCESS_SNAPSHOT_SHA256: "",
        PI_DECK_SM016_PROCESS_SNAPSHOT_ROOT: "",
      },
    }),
  );
  assert.equal(
    unavailable.code,
    69,
    "missing identity helper must fail closed before target spawn",
  );

  const version = await collect(
    await run({ log: path.join(root, "version.jsonl"), args: ["--version"] }),
  );
  assert.equal(version.code, 0);
  assert.equal(version.stdout, "0.85.0\n");
  const errored = await collect(
    await run({ log: path.join(root, "error.jsonl"), args: ["--exit-7"] }),
  );
  assert.equal(errored.code, 7);
  const selfTerminated = await collect(
    await run({
      log: path.join(root, "self-term.jsonl"),
      args: ["--self-term"],
    }),
  );
  assert.equal(
    selfTerminated.signal,
    "SIGTERM",
    "observer must preserve a directly-signalled target identity",
  );

  const signalLog = path.join(root, "signal.jsonl");
  const held = await run({ log: signalLog, args: ["--hold"] });
  await waitFor(() =>
    jsonlIfPresent(signalLog).some(
      (record) => record.event === "observer_ready",
    ),
  );
  held.child.kill("SIGTERM");
  const heldResult = await held.done;
  assert.ok(heldResult.code === 0 || heldResult.signal === "SIGTERM");
  assert.ok(
    jsonl(signalLog).some(
      (record) =>
        record.event === "forward_signal" && record.signal === "SIGTERM",
    ),
  );

  const epipeLog = path.join(root, "epipe.jsonl");
  const noisy = await run({ log: epipeLog, args: ["--hold-output"] });
  await waitFor(() => noisy.stdoutBytes > 0);
  noisy.child.stdout.destroy();
  await withTimeout(
    noisy.done,
    4_000,
    "observer did not clean up child after stdout EPIPE",
  );
  assert.ok(
    jsonl(epipeLog).some((record) => record.event === "child_exit"),
    "EPIPE cleanup must record direct child exit",
  );

  const orphanPidFile = path.join(root, "orphan.pid");
  const orphanRegistry = path.join(root, "private-owned-processes.jsonl");
  const orphanLog = path.join(root, "orphan.jsonl");
  const unrelated = spawn(process.execPath, [fixture, "--orphan-holds-stdio"], {
    detached: true,
    stdio: "ignore",
  });
  try {
    const orphan = await run({
      log: orphanLog,
      args: ["--fork-holds-stdio"],
      env: {
        SM016_FIXTURE_CHILD_PID: orphanPidFile,
        PI_DECK_SM016_OBSERVER_REGISTRY: orphanRegistry,
      },
    });
    await waitFor(() => existsPidFile(orphanPidFile));
    const escapedPid = Number(readFileSync(orphanPidFile, "utf8").trim());
    const orphanResult = await withTimeout(
      orphan.done,
      4_000,
      "observer did not bound cleanup after direct parent exit",
    );
    assert.equal(
      orphanResult.code,
      0,
      "observer must preserve the direct target exit code",
    );
    await waitFor(() => !isRunning(escapedPid));
    assert.ok(
      isRunning(unrelated.pid),
      "owned-group cleanup must not kill an unrelated detached process",
    );
    assert.ok(
      jsonl(orphanLog).some(
        (record) => record.event === "child_kill_requested",
      ),
      "TERM-ignoring stdio holder must receive group SIGKILL",
    );
    const identities = jsonl(orphanRegistry).filter((record) => !record.event);
    assert.ok(
      identities.length > 0 &&
        identities.every(
          (record) =>
            Number.isSafeInteger(record.pid) &&
            record.pid > 0 &&
            Number.isSafeInteger(record.pgid) &&
            record.pgid > 0 &&
            Number.isSafeInteger(record.startMicros) &&
            record.startMicros > 0,
        ),
      "private registry must bind each owned PID/PGID to an exact start identity",
    );
    assert.ok(
      jsonl(orphanRegistry).some(
        (record) =>
          record.event === "process_identity_helper" &&
          path.isAbsolute(record.helperPath) &&
          record.helperSha256 ===
            helperEnv.PI_DECK_SM016_PROCESS_SNAPSHOT_SHA256,
      ),
      "registry must bind helper provenance",
    );
  } finally {
    if (unrelated.pid > 0) {
      try {
        process.kill(-unrelated.pid, "SIGKILL");
      } catch {}
    }
  }
  console.log("sm016 observer offline self-test: PASS");
} finally {
  rmSync(root, { recursive: true, force: true });
}

function run({ log, args = [], allowed = [], env = {} }) {
  // Exercise the same executable shebang entry the app receives, not a Node
  // invocation that could mask a missing executable bit in a checkout.
  const child = spawn(observer, args, {
    env: {
      ...process.env,
      PATH: `${path.dirname(process.execPath)}${path.delimiter}${process.env.PATH ?? ""}`,
      ...helperEnv,
      ...env,
      PI_DECK_SM016_PI_TARGET: fixture,
      PI_DECK_SM016_OBSERVER_LOG: log,
      PI_DECK_SM016_ALLOWED_TEXTS: JSON.stringify(allowed),
    },
    stdio: ["pipe", "pipe", "pipe"],
  });
  const stdout = [];
  const stderr = [];
  const result = { stdoutBytes: 0 };
  child.stdout.on("data", (chunk) => {
    stdout.push(chunk);
    result.stdoutBytes += chunk.length;
  });
  child.stderr.on("data", (chunk) => stderr.push(chunk));
  result.child = child;
  result.done = new Promise((resolve, reject) => {
    child.on("error", reject);
    child.on("close", (code, signal) =>
      resolve({
        code,
        signal,
        stdout: Buffer.concat(stdout).toString("utf8"),
        stderr: Buffer.concat(stderr).toString("utf8"),
      }),
    );
  });
  return result;
}
function buildHelper(directory) {
  const source = path.join(here, "sm016-process-snapshot.c");
  const output = path.join(directory, "sm016-process-snapshot");
  const { compiler, sdk } = resolveDeveloperTools();
  execFileSync(
    compiler,
    ["-isysroot", sdk, "-std=c11", source, "-o", output, "-lproc"],
    {
      stdio: "pipe",
    },
  );
  chmodSync(output, 0o700);
  return {
    PI_DECK_SM016_PROCESS_SNAPSHOT: output,
    PI_DECK_SM016_PROCESS_SNAPSHOT_SHA256: createHash("sha256")
      .update(readFileSync(output))
      .digest("hex"),
    PI_DECK_SM016_PROCESS_SNAPSHOT_ROOT: directory,
  };
}
async function collect(run) {
  return run.done;
}
function jsonl(file) {
  return readFileSync(file, "utf8")
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}
function jsonlIfPresent(file) {
  try {
    return jsonl(file);
  } catch {
    return [];
  }
}
async function waitFor(predicate) {
  const deadline = Date.now() + 2_000;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error("offline fixture did not become ready");
}
function existsPidFile(file) {
  try {
    return Number.isSafeInteger(Number(readFileSync(file, "utf8").trim()));
  } catch {
    return false;
  }
}
function isRunning(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code !== "ESRCH";
  }
}
async function withTimeout(promise, timeout, message) {
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(message)), timeout);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
