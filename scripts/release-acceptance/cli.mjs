#!/usr/bin/env node
/**
 * Small release-only supervisor for the detached acceptance stages. It never
 * forwards child output: evidence (including private child logs) stays owned by
 * one fresh run directory outside this checkout.
 */
import { execFileSync, spawn } from "node:child_process";
import {
  chmodSync,
  closeSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  realpathSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { assertNoTestEnvironment } from "./contracts.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
export const repositoryRoot = realpathSync(path.resolve(here, "../.."));
const launchBuilt = path.join(repositoryRoot, "scripts", "launch-built.mjs");
const providerFree = path.join(here, "provider-free-preflight.mjs");
const parallelHarness = path.join(here, "parallel-live-harness.mjs");
const usage = `Usage:
  node cli.mjs proof [--evidence <private-output-base>]
  node cli.mjs parallel --allow-provider --pi <executable> --agent-dir <private-profile> --expected-head <SHA> --expected-pi-version <version> --expected-pi-sha256 <hash> [--evidence <private-output-base>]`;

function usageError() {
  return new Error("RELEASE_CLI_USAGE");
}

/** Strictly parse the public release entrypoint; the repository is implicit. */
export function parseCliArgs(values) {
  if (!Array.isArray(values) || values.length === 0) return { help: true };
  if (
    (values.length === 1 && ["help", "--help"].includes(values[0])) ||
    (values.length === 2 &&
      ["proof", "parallel"].includes(values[0]) &&
      values[1] === "--help")
  )
    return { help: true };

  const [command, ...tokens] = values;
  if (!["proof", "parallel"].includes(command)) throw usageError();
  const permitted = new Set(
    command === "proof"
      ? ["--evidence"]
      : [
          "--allow-provider",
          "--pi",
          "--agent-dir",
          "--expected-head",
          "--expected-pi-version",
          "--expected-pi-sha256",
          "--evidence",
        ],
  );
  const parsed = {};
  for (let index = 0; index < tokens.length; index += 1) {
    const option = tokens[index];
    if (!permitted.has(option) || Object.hasOwn(parsed, option))
      throw usageError();
    if (option === "--allow-provider") {
      parsed[option] = true;
      continue;
    }
    const value = tokens[++index];
    if (!value || value.startsWith("--")) throw usageError();
    parsed[option] = value;
  }

  if (command === "proof")
    return { command, evidenceBase: parsed["--evidence"] };
  const required = [
    "--allow-provider",
    "--pi",
    "--agent-dir",
    "--expected-head",
    "--expected-pi-version",
    "--expected-pi-sha256",
  ];
  if (required.some((option) => !parsed[option])) throw usageError();
  if (
    !/^[0-9a-f]{40,64}$/i.test(parsed["--expected-head"]) ||
    !/^\d+\.\d+\.\d+(?:[-+][A-Za-z0-9.-]+)?$/.test(
      parsed["--expected-pi-version"],
    ) ||
    !/^[0-9a-f]{64}$/i.test(parsed["--expected-pi-sha256"])
  )
    throw usageError();
  return {
    command,
    evidenceBase: parsed["--evidence"],
    pi: parsed["--pi"],
    agentDir: parsed["--agent-dir"],
    expectedHead: parsed["--expected-head"].toLowerCase(),
    expectedPiVersion: parsed["--expected-pi-version"],
    expectedPiSha256: parsed["--expected-pi-sha256"].toLowerCase(),
  };
}

export function assertPlatformRequirements(
  platform = process.platform,
  version = process.versions.node,
) {
  if (platform !== "darwin") throw new Error("RELEASE_MACOS_REQUIRED");
  const [major, minor] = version.split(".").map(Number);
  if (major < 22 || (major === 22 && minor < 12))
    throw new Error("RELEASE_NODE_22_12_REQUIRED");
}

function isInside(parent, candidate) {
  const relative = path.relative(parent, candidate);
  return (
    relative === "" ||
    (!relative.startsWith(`..${path.sep}`) &&
      relative !== ".." &&
      !path.isAbsolute(relative))
  );
}

function prospectiveRealpath(value) {
  const missing = [];
  let current = path.resolve(value);
  while (!existsSync(current)) {
    const parent = path.dirname(current);
    if (parent === current)
      throw new Error("RELEASE_CLI_EVIDENCE_BASE_INVALID");
    missing.unshift(path.basename(current));
    current = parent;
  }
  return path.join(realpathSync(current), ...missing);
}

/** Create, but never remove, one private evidence root outside the repository. */
export function createEvidenceRoot({
  evidenceBase,
  env = process.env,
  repo = repositoryRoot,
} = {}) {
  const requested =
    evidenceBase ??
    env.PI_DECK_RELEASE_ACCEPTANCE_OUTPUT ??
    path.join(os.tmpdir(), "pi-deck-release-acceptance");
  const base = path.resolve(requested);
  const canonicalRepo = realpathSync(repo);
  if (isInside(canonicalRepo, prospectiveRealpath(base)))
    throw new Error("RELEASE_CLI_EVIDENCE_INSIDE_REPOSITORY");
  mkdirSync(base, { recursive: true, mode: 0o700 });
  const canonicalBase = realpathSync(base);
  if (!lstatSync(canonicalBase).isDirectory())
    throw new Error("RELEASE_CLI_EVIDENCE_BASE_INVALID");
  if (isInside(canonicalRepo, canonicalBase))
    throw new Error("RELEASE_CLI_EVIDENCE_INSIDE_REPOSITORY");
  const root = mkdtempSync(path.join(canonicalBase, "release-acceptance-"));
  chmodSync(root, 0o700);
  mkdirSync(path.join(root, "private"), { mode: 0o700 });
  return root;
}

/** Require the caller's candidate to remain exactly the clean checkout. */
export function assertCleanExpectedHead(
  expectedHead,
  { repo = repositoryRoot, execFileSyncImpl = execFileSync } = {},
) {
  const git = (...args) =>
    execFileSyncImpl("git", ["-C", repo, ...args], { encoding: "utf8" }).trim();
  if (
    git("rev-parse", "--is-inside-work-tree") !== "true" ||
    git("rev-parse", "HEAD") !== expectedHead ||
    git("status", "--porcelain=v1", "--untracked-files=all") !== ""
  )
    throw new Error("RELEASE_CLI_REPO_NOT_PINNED_CLEAN");
}

function stageError(name, reason, exitCode) {
  const error = new Error(`RELEASE_CLI_${name.toUpperCase()}_${reason}`);
  error.exitCode = exitCode;
  return error;
}

/** Run one script as an isolated session with private, exclusive file output. */
export function runChildStage({
  name,
  script,
  args,
  root,
  spawnImpl = spawn,
  env = process.env,
}) {
  const privateRoot = path.join(root, "private");
  const stdoutPath = path.join(privateRoot, `${name}.stdout.log`);
  const stderrPath = path.join(privateRoot, `${name}.stderr.log`);
  const stdout = openSync(stdoutPath, "wx", 0o600);
  const stderr = openSync(stderrPath, "wx", 0o600);
  return new Promise((resolve, reject) => {
    let child;
    let settled = false;
    const finish = (fn, value) => {
      if (!settled) {
        settled = true;
        fn(value);
      }
    };
    try {
      child = spawnImpl(process.execPath, [script, ...args], {
        cwd: repositoryRoot,
        env,
        detached: true,
        shell: false,
        stdio: ["ignore", stdout, stderr],
      });
    } catch {
      closeSync(stdout);
      closeSync(stderr);
      reject(stageError(name, "SPAWN_FAILED", 1));
      return;
    }
    closeSync(stdout);
    closeSync(stderr);
    child.once("error", () =>
      finish(reject, stageError(name, "SPAWN_FAILED", 1)),
    );
    child.once("close", (code, signal) => {
      if (signal) finish(reject, stageError(name, "SIGNALED", 1));
      else if (code !== 0)
        finish(
          reject,
          stageError(name, `EXIT_${code ?? "UNKNOWN"}`, code || 1),
        );
      else finish(resolve);
    });
  });
}

/** The child receipt is deliberately only a public pass/fail assertion. */
export function assertPassedProof(root) {
  const proof = path.join(root, "proof", "proof.json");
  if (!existsSync(proof) || !lstatSync(proof).isFile())
    throw new Error("RELEASE_CLI_PROOF_MISSING");
  let value;
  try {
    value = JSON.parse(readFileSync(proof, "utf8"));
  } catch {
    throw new Error("RELEASE_CLI_PROOF_INVALID");
  }
  if (!value || typeof value !== "object" || value.outcome !== "passed")
    throw new Error("RELEASE_CLI_PROOF_NOT_PASSED");
  return proof;
}

/** Execute the ordered release stages. Injectable seams keep launcher tests offline. */
export async function runAcceptance(parsed, dependencies = {}) {
  const {
    assertEnvironment = assertNoTestEnvironment,
    assertPlatform = assertPlatformRequirements,
    createEvidence = createEvidenceRoot,
    validateCheckout = assertCleanExpectedHead,
    runStage = runChildStage,
    verifyProof = assertPassedProof,
    environment = process.env,
  } = dependencies;
  const childEnv = { ...environment };
  // The ordinary CI contract exports its real Pi executable for a later smoke
  // check. A provider-free proof never consumes it. Do not relax auth admission
  // or silently strip any fake/test/dialog override.
  if (parsed.command === "proof") delete childEnv.PI_DECK_PI_BINARY;
  assertPlatform();
  assertEnvironment(childEnv);
  if (parsed.command === "parallel") validateCheckout(parsed.expectedHead);
  let root;
  try {
    root = createEvidence({ evidenceBase: parsed.evidenceBase, env: childEnv });
    const proofRoot = path.join(root, "proof");

    if (parsed.command === "parallel")
      await runStage({
        name: "build-validation",
        script: launchBuilt,
        args: ["--validate-only", "--deep"],
        root,
        env: childEnv,
      });
    await runStage({
      name: "provider-free-proof",
      script: providerFree,
      args: [repositoryRoot, proofRoot],
      root,
      env: childEnv,
    });
    const proof = verifyProof(root);
    if (parsed.command === "parallel")
      await runStage({
        name: "parallel-live",
        script: parallelHarness,
        args: [
          "--repo",
          repositoryRoot,
          "--pi",
          parsed.pi,
          "--agent-dir",
          parsed.agentDir,
          "--evidence",
          path.join(root, "parallel"),
          "--expected-head",
          parsed.expectedHead,
          "--expected-pi-version",
          parsed.expectedPiVersion,
          "--expected-pi-sha256",
          parsed.expectedPiSha256,
          "--setup-proof",
          proof,
          "--allow-provider",
        ],
        root,
        env: childEnv,
      });
    return root;
  } catch (error) {
    if (root && error && typeof error === "object") error.evidenceRoot = root;
    throw error;
  }
}

function displayEvidence(root) {
  return root.length <= 1024 ? root : `${root.slice(0, 1021)}...`;
}

export async function main(values = process.argv.slice(2)) {
  let parsed;
  try {
    parsed = parseCliArgs(values);
  } catch (error) {
    process.stderr.write(`${error.message}\n${usage}\n`);
    process.exitCode = 1;
    return;
  }
  if (parsed.help) {
    process.stdout.write(`${usage}\n`);
    return;
  }
  let root;
  try {
    root = await runAcceptance(parsed);
    process.stdout.write(
      `Release acceptance ${parsed.command} passed; evidence retained: ${displayEvidence(root)}\n`,
    );
  } catch (error) {
    root ??= error?.evidenceRoot;
    const code = error instanceof Error ? error.message : "RELEASE_CLI_FAILED";
    const suffix = root ? `; evidence retained: ${displayEvidence(root)}` : "";
    process.stderr.write(
      `Release acceptance ${parsed.command} failed (${code})${suffix}\n`,
    );
    process.exitCode = Number.isInteger(error?.exitCode) ? error.exitCode : 1;
  }
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
)
  main();
