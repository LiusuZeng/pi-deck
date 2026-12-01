import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { lstatSync, readFileSync, realpathSync } from "node:fs";
import path from "node:path";

const MAX_SNAPSHOT_BYTES = 4 * 1024 * 1024;

export function identityFromRow(row) {
  if (!validRow(row)) return undefined;
  return { pid: row.pid, pgid: row.pgid, startMicros: row.startMicros };
}

export function sameIdentity(identity, row) {
  return Boolean(
    identity &&
    validRow(row) &&
    identity.pid === row.pid &&
    identity.startMicros === row.startMicros,
  );
}

export function establishDetachedRoot(rows, { pid, parentPid }) {
  const row = snapshotByPid(rows).get(pid);
  return row && row.ppid === parentPid && row.pgid === pid
    ? identityFromRow(row)
    : undefined;
}

// A root must still be the exact kernel process before its current parent PID
// can admit descendants. Retained identities remain eligible cleanup members.
export function retainOwnedDescendants({ root, owned, rows }) {
  const current = snapshotByPid(rows);
  const retained = new Map(owned);
  if (!sameIdentity(root, current.get(root?.pid)))
    return { owned: retained, rootLive: false };
  const children = new Map();
  for (const row of current.values()) {
    const list = children.get(row.ppid) ?? [];
    list.push(row);
    children.set(row.ppid, list);
  }
  const pending = [root];
  const seen = new Set();
  while (pending.length) {
    const parent = pending.pop();
    if (seen.has(parent.pid) || !sameIdentity(parent, current.get(parent.pid)))
      continue;
    seen.add(parent.pid);
    retained.set(parent.pid, parent);
    for (const child of children.get(parent.pid) ?? []) {
      const identity = identityFromRow(child);
      retained.set(identity.pid, identity);
      pending.push(identity);
    }
  }
  return { owned: retained, rootLive: true };
}

// A PGID is signalable only while a recorded process identity is presently in
// that exact group. Numeric PID/PGID values alone never authorize a signal.
export function liveOwnedGroupIds(owned, rows) {
  const current = snapshotByPid(rows);
  const groups = new Set();
  for (const identity of owned.values()) {
    const row = current.get(identity.pid);
    if (sameIdentity(identity, row) && row.pgid === identity.pgid)
      groups.add(identity.pgid);
  }
  return [...groups];
}

export function readProcessSnapshot(helper) {
  let output;
  try {
    verifySnapshotHelper(helper);
    output = execFileSync(helper.path, [], {
      encoding: "utf8",
      timeout: 1_000,
      maxBuffer: MAX_SNAPSHOT_BYTES,
    });
  } catch {
    return undefined;
  }
  const rows = [];
  for (const line of output.split("\n")) {
    if (!line) continue;
    const fields = line.split(" ");
    if (fields.length !== 4 || !fields.every((field) => /^\d+$/.test(field)))
      return undefined;
    const [pid, ppid, pgid, startMicros] = fields.map(Number);
    const row = { pid, ppid, pgid, startMicros };
    if (!validRow(row)) return undefined;
    rows.push(row);
  }
  return rows;
}

export function verifySnapshotHelper({ path: helperPath, sha256, root }) {
  if (
    typeof helperPath !== "string" ||
    !path.isAbsolute(helperPath) ||
    typeof root !== "string" ||
    !path.isAbsolute(root) ||
    !/^[0-9a-f]{64}$/i.test(sha256 ?? "")
  )
    throw new Error("SM016_PROCESS_SNAPSHOT_UNAVAILABLE");
  let helper;
  let ownedRoot;
  try {
    helper = realpathSync(helperPath);
    ownedRoot = realpathSync(root);
    if (
      !contained(helper, ownedRoot) ||
      !lstatSync(helper).isFile() ||
      createHash("sha256").update(readFileSync(helper)).digest("hex") !==
        sha256.toLowerCase()
    )
      throw new Error("invalid helper");
  } catch {
    throw new Error("SM016_PROCESS_SNAPSHOT_UNAVAILABLE");
  }
  return { path: helper, sha256: sha256.toLowerCase(), root: ownedRoot };
}

function snapshotByPid(rows) {
  const output = new Map();
  for (const row of rows ?? []) if (validRow(row)) output.set(row.pid, row);
  return output;
}

function validRow(row) {
  return (
    Number.isSafeInteger(row?.pid) &&
    row.pid > 0 &&
    Number.isSafeInteger(row.ppid) &&
    row.ppid >= 0 &&
    Number.isSafeInteger(row.pgid) &&
    row.pgid > 0 &&
    Number.isSafeInteger(row.startMicros) &&
    row.startMicros > 0
  );
}

function contained(candidate, root) {
  const relative = path.relative(root, candidate);
  return (
    relative !== "" &&
    relative !== ".." &&
    !relative.startsWith(`..${path.sep}`) &&
    !path.isAbsolute(relative)
  );
}
