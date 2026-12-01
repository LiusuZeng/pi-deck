import {
  chmodSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
} from "node:fs";
import path from "node:path";

const invalid = () => new Error("RELEASE_CLI_EVIDENCE_BASE_INVALID");
const untrusted = () => new Error("RELEASE_CLI_EVIDENCE_BASE_UNTRUSTED");
const contained = () => new Error("RELEASE_CLI_EVIDENCE_INSIDE_REPOSITORY");

function isInside(parent, candidate) {
  const relative = path.relative(parent, candidate);
  return (
    relative === "" ||
    (!relative.startsWith(`..${path.sep}`) &&
      relative !== ".." &&
      !path.isAbsolute(relative))
  );
}

function lstatOrMissing(value, lstat) {
  try {
    return lstat(value);
  } catch (error) {
    if (error?.code === "ENOENT") return undefined;
    throw error;
  }
}

function assertTrustedAncestry(directory, uid, lstat) {
  for (let current = directory; ; current = path.dirname(current)) {
    const stat = lstat(current);
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw invalid();
    const publicWritable = (stat.mode & 0o022) !== 0;
    const rootSticky = stat.uid === 0 && (stat.mode & 0o1000) !== 0;
    if ((stat.uid !== 0 && stat.uid !== uid) || (publicWritable && !rootSticky))
      throw untrusted();
    if (current === path.dirname(current)) return;
  }
}

/**
 * Return a new private run directory below an existing or one newly-created
 * trusted base. This is intentionally a same-UID trust contract, not an OS
 * sandbox: callers and same-UID processes must not replace checked paths while
 * this function is running.
 */
export function prepareEvidenceDirectory(value, repo, overrides = {}) {
  const {
    lstatSync: lstat = lstatSync,
    mkdirSync: mkdir = mkdirSync,
    mkdtempSync: mkdtemp = mkdtempSync,
    chmodSync: chmod = chmodSync,
    realpathSync: realpath = realpathSync,
    uid = process.getuid?.(),
  } = overrides;
  if (typeof value !== "string" || !value || !Number.isInteger(uid))
    throw invalid();

  const requested = path.resolve(value);
  const requestedStat = lstatOrMissing(requested, lstat);
  let base;
  let missing = 0;

  if (requestedStat) {
    if (!requestedStat.isDirectory() || requestedStat.isSymbolicLink())
      throw invalid();
    base = realpath(requested);
  } else {
    const segments = [];
    let current = requested;
    let stat;
    do {
      const parent = path.dirname(current);
      if (parent === current) throw invalid();
      segments.unshift(path.basename(current));
      current = parent;
      stat = lstatOrMissing(current, lstat);
    } while (!stat);
    const canonicalParent = realpath(current);
    const canonicalParentStat = lstat(canonicalParent);
    if (
      !canonicalParentStat.isDirectory() ||
      canonicalParentStat.isSymbolicLink()
    )
      throw invalid();
    missing = segments.length;
    base = path.join(canonicalParent, ...segments);
  }

  const canonicalRepo = realpath(repo);
  if (isInside(canonicalRepo, base)) throw contained();
  if (!requestedStat && missing !== 1) throw invalid();

  if (requestedStat) {
    assertTrustedAncestry(base, uid, lstat);
    const stat = lstat(base);
    if (stat.uid !== uid || (stat.mode & 0o777) !== 0o700) throw untrusted();
  } else {
    const parent = path.dirname(base);
    assertTrustedAncestry(parent, uid, lstat);
    mkdir(base, { mode: 0o700 });
    chmod(base, 0o700);
    const stat = lstat(base);
    if (
      !stat.isDirectory() ||
      stat.isSymbolicLink() ||
      stat.uid !== uid ||
      (stat.mode & 0o777) !== 0o700
    )
      throw untrusted();
  }

  const root = mkdtemp(path.join(base, "release-acceptance-"));
  chmod(root, 0o700);
  return root;
}

/** Create one new fixed-name child under an already private trusted parent.
 * Used by the internal proof entry; it never reuses an existing proof directory.
 * The same owner/ancestor trust contract above applies.
 */
export function createEvidenceLeaf(value, repo) {
  const uid = process.getuid?.();
  if (typeof value !== "string" || !value || !Number.isInteger(uid))
    throw invalid();
  const requested = path.resolve(value);
  const parent = realpathSync(path.dirname(requested));
  const leaf = path.join(parent, path.basename(requested));
  if (isInside(realpathSync(repo), leaf)) throw contained();
  assertTrustedAncestry(parent, uid, lstatSync);
  const stat = lstatSync(parent);
  if (stat.uid !== uid || (stat.mode & 0o777) !== 0o700) throw untrusted();
  mkdirSync(leaf, { mode: 0o700 });
  chmodSync(leaf, 0o700);
  return leaf;
}
