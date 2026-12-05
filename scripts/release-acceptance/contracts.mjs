import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { lstatSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";

export const PROVIDER_FREE_PROOF_SCHEMA_VERSION = 1;
export const PROVIDER_FREE_PROOF_MAX_AGE_MS = 30 * 60_000;
const cleanStatusSha256 = createHash("sha256").update("").digest("hex");

const forbiddenEnvironment = new Set([
  "NODE_OPTIONS",
  "ELECTRON_RUN_AS_NODE",
  "PI_DECK_ENABLE_LEGACY_DELEGATE_BRIDGE",
  "PI_DECK_BACKEND",
  "PI_DECK_PI_BINARY",
  "PI_DECK_PROJECT_CWD",
  "PI_DECK_HOME",
  "PI_DECK_USER_DATA_DIR",
  "PI_CODING_AGENT_DIR",
  "PI_CODING_AGENT_SESSION_DIR",
]);

/** Refuse inherited switches that can turn a release run into a test/fake run. */
export function assertNoTestEnvironment(env = process.env) {
  if (!env || typeof env !== "object")
    throw new Error("RELEASE_ENVIRONMENT_INVALID");
  const names = Object.keys(env).filter(
    (name) =>
      forbiddenEnvironment.has(name) ||
      name.startsWith("PI_DECK_E2E_") ||
      name.startsWith("PI_DECK_TEST_") ||
      name.startsWith("DECK_DELEGATE_") ||
      name.startsWith("PD_ACCEPT_") ||
      name.startsWith("PI_DECK_SM016_") ||
      (name === "NODE_ENV" && env[name] === "test"),
  );
  if (names.length)
    throw new Error(
      `RELEASE_INHERITED_TEST_OR_ROUTING_ENV:${names.sort().join(",")}`,
    );
}

// Resolve installed tools instead of executing Apple's /usr/bin shims, which
// can request a GUI developer-tools installation on an unprovisioned machine.
export function resolveDeveloperTools({
  env = process.env,
  selectDirectory = () =>
    execFileSync("/usr/bin/xcode-select", ["--print-path"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 5_000,
    }).trim(),
  isDirectory = (file) => {
    try {
      return statSync(file).isDirectory();
    } catch {
      return false;
    }
  },
  isExecutable = (file) => {
    try {
      const stat = statSync(file);
      return stat.isFile() && (stat.mode & 0o111) !== 0;
    } catch {
      return false;
    }
  },
} = {}) {
  let directory;
  try {
    directory = env.DEVELOPER_DIR || selectDirectory();
  } catch {
    throw new Error("RELEASE_DEVELOPER_TOOLS_REQUIRED");
  }
  if (typeof directory !== "string" || !path.isAbsolute(directory))
    throw new Error("RELEASE_DEVELOPER_TOOLS_REQUIRED");
  const python = path.join(directory, "usr/bin/python3");
  const compiler = [
    path.join(directory, "usr/bin/clang"),
    path.join(directory, "Toolchains/XcodeDefault.xctoolchain/usr/bin/clang"),
  ].find(isExecutable);
  const sdk = [
    path.join(directory, "SDKs/MacOSX.sdk"),
    path.join(directory, "Platforms/MacOSX.platform/Developer/SDKs/MacOSX.sdk"),
  ].find(isDirectory);
  if (!compiler || !isExecutable(python) || !sdk)
    throw new Error("RELEASE_DEVELOPER_TOOLS_REQUIRED");
  return { python, compiler, sdk };
}

/**
 * Verify the detached launcher contract without inferring session state from
 * ps output. The Python call is bounded and asks the kernel directly.
 */
export function assertDetachedProcess() {
  if (process.platform !== "darwin") throw new Error("RELEASE_MACOS_REQUIRED");
  const [major, minor] = process.versions.node.split(".").map(Number);
  if (major < 22 || (major === 22 && minor < 12))
    throw new Error("RELEASE_NODE_22_12_REQUIRED");
  if (
    [process.stdin, process.stdout, process.stderr].some(
      (stream) => stream.isTTY,
    )
  )
    throw new Error("RELEASE_TTY_REFUSED");

  let receipt;
  try {
    receipt = JSON.parse(
      execFileSync(
        resolveDeveloperTools().python,
        [
          "-I",
          "-S",
          "-c",
          'import json,os,sys; p=int(sys.argv[1]); print(json.dumps({"pid":p,"sid":os.getsid(p),"pgid":os.getpgid(p)}))',
          String(process.pid),
        ],
        {
          encoding: "utf8",
          stdio: ["ignore", "pipe", "pipe"],
          timeout: 5_000,
          killSignal: "SIGKILL",
          maxBuffer: 1024,
        },
      ),
    );
  } catch {
    throw new Error("RELEASE_DETACHED_SESSION_CHECK_FAILED");
  }
  if (
    !receipt ||
    receipt.pid !== process.pid ||
    receipt.sid !== process.pid ||
    receipt.pgid !== process.pid
  )
    throw new Error("RELEASE_DETACHED_SESSION_REQUIRED");
  return receipt;
}

/** Hash a distribution tree without following symlinks or accepting special files. */
export function distributionHashes(root, { optional = false } = {}) {
  let rootStat;
  try {
    rootStat = lstatSync(root);
  } catch (error) {
    if (optional && error?.code === "ENOENT") return null;
    throw error;
  }
  if (!rootStat.isDirectory() || rootStat.isSymbolicLink())
    throw new Error("RELEASE_DIST_ROOT_NOT_DIRECTORY");

  const hashes = {};
  const visit = (directory, relative = "") => {
    for (const entry of readdirSync(directory, { withFileTypes: true }).sort(
      (left, right) => left.name.localeCompare(right.name),
    )) {
      const file = path.join(directory, entry.name);
      const name = path.posix.join(relative, entry.name);
      const stat = lstatSync(file);
      if (stat.isSymbolicLink())
        throw new Error("RELEASE_DIST_SYMLINK_REFUSED");
      if (stat.isDirectory()) visit(file, name);
      else if (stat.isFile())
        hashes[name] = createHash("sha256")
          .update(readFileSync(file))
          .digest("hex");
      else throw new Error("RELEASE_DIST_ENTRY_NOT_REGULAR");
    }
  };
  visit(root);
  return hashes;
}

/**
 * Pure validation for the provider-free receipt. Callers provide their own
 * observed bindings; this function never reads files, environment, or time.
 */
export function validateProviderFreeProof(
  proof,
  {
    expectedHead,
    expectedDistributionHashes,
    expectedInputHashes,
    now,
    maxAgeMs = PROVIDER_FREE_PROOF_MAX_AGE_MS,
  } = {},
) {
  assertExactObject(proof, [
    "acceptanceEvidence",
    "appValidationClaimed",
    "archiveEntryPointProofs",
    "detachedSession",
    "finishedAt",
    "headlessChecks",
    "inputHashes",
    "outcome",
    "productionAppLoaded",
    "providerFree",
    "repository",
    "schemaVersion",
    "startedAt",
  ]);
  if (proof.schemaVersion !== PROVIDER_FREE_PROOF_SCHEMA_VERSION)
    throw new Error("RELEASE_PROOF_SCHEMA_INVALID");
  if (proof.outcome !== "passed") throw new Error("RELEASE_PROOF_NOT_PASSED");
  if (
    proof.providerFree !== true ||
    proof.acceptanceEvidence !== false ||
    proof.productionAppLoaded !== false ||
    proof.appValidationClaimed !== false
  )
    throw new Error("RELEASE_PROOF_SCOPE_INVALID");
  assertArchiveEntryPointProofs(proof.archiveEntryPointProofs);

  assertExactObject(proof.repository, [
    "dirty",
    "distHashes",
    "head",
    "statusSha256",
  ]);
  if (
    proof.repository.head !== expectedHead ||
    proof.repository.dirty !== false
  )
    throw new Error("RELEASE_PROOF_HEAD_INVALID");
  if (proof.repository.statusSha256 !== cleanStatusSha256)
    throw new Error("RELEASE_PROOF_STATUS_INVALID");
  if (
    !proof.repository.distHashes ||
    !isDeepStrictEqual(proof.repository.distHashes, expectedDistributionHashes)
  )
    throw new Error("RELEASE_PROOF_DIST_INVALID");
  if (!isDeepStrictEqual(proof.inputHashes, expectedInputHashes))
    throw new Error("RELEASE_PROOF_INPUTS_INVALID");

  assertExactObject(proof.headlessChecks, [
    "nativeDialogGuardsInstalled",
    "nativeInputDelivery",
    "windowsHidden",
  ]);
  if (
    proof.headlessChecks.windowsHidden !== true ||
    proof.headlessChecks.nativeDialogGuardsInstalled !== true ||
    proof.headlessChecks.nativeInputDelivery !== true
  )
    throw new Error("RELEASE_PROOF_HEADLESS_INVALID");
  assertExactObject(proof.detachedSession, ["pgid", "pid", "sid"]);
  if (
    !Number.isSafeInteger(proof.detachedSession.pid) ||
    proof.detachedSession.pid <= 0 ||
    proof.detachedSession.sid !== proof.detachedSession.pid ||
    proof.detachedSession.pgid !== proof.detachedSession.pid
  )
    throw new Error("RELEASE_PROOF_DETACHMENT_INVALID");

  const startedAt = Date.parse(proof.startedAt);
  const finishedAt = Date.parse(proof.finishedAt);
  if (
    !Number.isFinite(now) ||
    !Number.isFinite(maxAgeMs) ||
    maxAgeMs < 0 ||
    !Number.isFinite(startedAt) ||
    !Number.isFinite(finishedAt) ||
    startedAt > finishedAt ||
    finishedAt > now ||
    now - finishedAt > maxAgeMs
  )
    throw new Error("RELEASE_PROOF_TIME_INVALID");
  return proof;
}

function assertArchiveEntryPointProofs(proofs) {
  if (!Array.isArray(proofs) || proofs.length !== 3)
    throw new Error("RELEASE_PROOF_ARCHIVE_SETUP_INVALID");
  assertArchiveEntryPointProof(proofs[0], "parallel");
  assertArchiveEntryPointProof(proofs[1], "sm016");
  assertExactObject(proofs[2], ["flow", "omittedSetupRejected"]);
  if (proofs[2].flow !== "sm016" || proofs[2].omittedSetupRejected !== true)
    throw new Error("RELEASE_PROOF_ARCHIVE_SETUP_INVALID");
}

function assertArchiveEntryPointProof(proof, flow) {
  assertExactObject(proof, ["configured", "flow", "observation", "omitSetup"]);
  if (
    proof.flow !== flow ||
    proof.omitSetup !== false ||
    proof.configured !== true
  )
    throw new Error("RELEASE_PROOF_ARCHIVE_SETUP_INVALID");
  assertExactObject(proof.observation, ["archive", "close", "installed"]);
  if (proof.observation.installed !== true)
    throw new Error("RELEASE_PROOF_ARCHIVE_SETUP_INVALID");
  assertArchiveReply(proof.observation.close, "runtimeId", "setup-parent-1");
  assertArchiveReply(
    proof.observation.archive,
    "workspaceId",
    "setup-workspace",
  );
}

function assertArchiveReply(reply, key, value) {
  assertExactObject(reply, ["data", "ok"]);
  assertExactObject(reply.data, ["fixture", key]);
  if (
    reply.ok !== true ||
    reply.data.fixture !== "provider-free" ||
    reply.data[key] !== value
  )
    throw new Error("RELEASE_PROOF_ARCHIVE_SETUP_INVALID");
}

function assertExactObject(value, keys) {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("RELEASE_PROOF_OBJECT_INVALID");
  const actual = Object.keys(value).sort();
  const expected = [...keys].sort();
  if (!isDeepStrictEqual(actual, expected))
    throw new Error("RELEASE_PROOF_FIELDS_INVALID");
}
