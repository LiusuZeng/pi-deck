#!/usr/bin/env node
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
  accessSync,
  constants,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { validateBuiltApp } from "../launch-built.mjs";
import { prepareEvidenceDirectory } from "./evidence-directory.mjs";
import { createProviderFreeEnvironment } from "./provider-free-environment.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const visualConfig = path.join(here, "visual.config.cjs");
const { VISUAL_CASES } = createRequire(import.meta.url)("./visual-cases.cjs");
const DIAGNOSTIC_ONLY =
  "Diagnostic raw captures only; human/AI review and release readiness remain separate.";

function fail(code) {
  throw new Error(code);
}

export function parseVisualArguments(argv) {
  const values = {};
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === "--list" || argument === "--capture") {
      if (values.mode) fail("VISUAL_MODE_REQUIRED");
      values.mode = argument.slice(2);
      continue;
    }
    if (["--repo", "--evidence", "--expected-head"].includes(argument)) {
      const value = argv[++index];
      if (!value || value.startsWith("--") || values[argument])
        fail("VISUAL_ARGUMENT_INVALID");
      values[argument] = value;
      continue;
    }
    fail("VISUAL_ARGUMENT_INVALID");
  }
  if (!values.mode || !values["--repo"]) fail("VISUAL_USAGE");
  if (!path.isAbsolute(values["--repo"])) fail("VISUAL_REPO_ABSOLUTE_REQUIRED");
  if (values.mode === "capture") {
    if (!values["--evidence"] || !values["--expected-head"])
      fail("VISUAL_CAPTURE_ARGUMENTS_REQUIRED");
    if (!path.isAbsolute(values["--evidence"]))
      fail("VISUAL_EVIDENCE_ABSOLUTE_REQUIRED");
    if (!/^[0-9a-f]{40}$/.test(values["--expected-head"]))
      fail("VISUAL_EXPECTED_HEAD_INVALID");
  } else if (values["--evidence"] || values["--expected-head"]) {
    fail("VISUAL_LIST_ARGUMENTS_INVALID");
  }
  return {
    mode: values.mode,
    repo: values["--repo"],
    evidence: values["--evidence"],
    expectedHead: values["--expected-head"],
  };
}

function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

function git(repo, ...args) {
  const result = spawnSyncOrThrow("git", ["-C", repo, ...args]);
  return result.stdout.trim();
}

function spawnSyncOrThrow(command, args) {
  const { spawnSync } = createRequire(import.meta.url)("node:child_process");
  const result = spawnSync(command, args, { encoding: "utf8" });
  if (result.error || result.status !== 0)
    fail(`VISUAL_COMMAND_FAILED:${command}:${result.stderr?.trim() ?? ""}`);
  return result;
}

function repositoryBinding(repo, expectedHead) {
  const head = git(repo, "rev-parse", "HEAD");
  const status = git(repo, "status", "--porcelain=v1", "--untracked-files=all");
  if (head !== expectedHead) fail("VISUAL_HEAD_MISMATCH");
  if (status) fail("VISUAL_REPOSITORY_DIRTY");
  return { head, statusSha256: sha256(status) };
}

function hashTree(root) {
  const result = {};
  const visit = (directory, relative = "") => {
    for (const entry of readdirSync(directory, { withFileTypes: true }).sort(
      (left, right) => left.name.localeCompare(right.name),
    )) {
      const file = path.join(directory, entry.name);
      const name = path.posix.join(relative, entry.name);
      const stat = statSync(file);
      if (stat.isSymbolicLink()) fail("VISUAL_DIST_SYMLINK_REFUSED");
      if (stat.isDirectory()) visit(file, name);
      else if (stat.isFile()) result[name] = sha256(readFileSync(file));
      else fail("VISUAL_DIST_ENTRY_INVALID");
    }
  };
  visit(root);
  return result;
}

async function buildBinding(repo) {
  const errors = await validateBuiltApp(repo, { deep: true });
  if (errors.length) fail(`VISUAL_BUILD_INVALID:${errors.join(" | ")}`);
  const manifest = path.join(repo, "dist", ".pi-deck-build.json");
  return {
    distHashes: hashTree(path.join(repo, "dist")),
    buildManifestSha256: sha256(readFileSync(manifest)),
  };
}

function reportCases(report, repo) {
  const rows = [];
  const visit = (suite, inheritedFile) => {
    const file = suite.file || inheritedFile;
    for (const spec of suite.specs ?? [])
      rows.push({
        file,
        title: spec.title,
        tests: spec.tests ?? [],
        ok: spec.ok,
      });
    for (const child of suite.suites ?? []) visit(child, file);
  };
  for (const suite of report?.suites ?? []) visit(suite, undefined);
  return rows.map((row) => ({
    ...row,
    file:
      row.file &&
      path.resolve(
        path.isAbsolute(row.file) ? row.file : path.join(repo, "e2e", row.file),
      ),
  }));
}

export function validateVisualReport(report, repo, { listed = false } = {}) {
  if (!report || !Array.isArray(report.suites) || !Array.isArray(report.errors))
    fail("VISUAL_REPORT_INVALID");
  if (report.errors.length) fail("VISUAL_REPORT_ERRORS");
  const expected = new Map(
    VISUAL_CASES.map((item) => [
      `${path.join(repo, "e2e", item.file)}\0${item.title}`,
      item,
    ]),
  );
  const found = new Map();
  for (const row of reportCases(report, repo)) {
    const key = `${row.file}\0${row.title}`;
    if (!expected.has(key)) fail("VISUAL_REPORT_EXTRA_CASE");
    if (found.has(key)) fail("VISUAL_REPORT_DUPLICATE_CASE");
    if (!listed) {
      if (row.ok !== true || row.tests.length !== 1)
        fail("VISUAL_REPORT_RESULT_INVALID");
      const [test] = row.tests;
      if (!Array.isArray(test.results) || test.results.length !== 1)
        fail("VISUAL_REPORT_RETRY_OR_RESULT_INVALID");
      const [result] = test.results;
      if (
        result.status !== "passed" ||
        (result.retry !== undefined && result.retry !== 0) ||
        (Array.isArray(result.errors) && result.errors.length)
      )
        fail("VISUAL_REPORT_NON_PASS");
    }
    found.set(key, true);
  }
  if (found.size !== expected.size) fail("VISUAL_REPORT_MISSING_CASE");
  return VISUAL_CASES;
}

export function assertVisualAudits(captureRoot) {
  if (!existsSync(captureRoot)) fail("VISUAL_AUDITS_MISSING");
  const audits = readdirSync(captureRoot)
    .filter((name) => name.endsWith(".json"))
    .sort()
    .map((name) =>
      JSON.parse(readFileSync(path.join(captureRoot, name), "utf8")),
    );
  if (!audits.length) fail("VISUAL_AUDITS_MISSING");
  for (const audit of audits) {
    if (
      audit.outcome !== "passed" ||
      audit.traceStarted !== true ||
      audit.traceStopped !== true ||
      audit.closeSucceeded !== true ||
      typeof audit.testId !== "string" ||
      typeof audit.title !== "string" ||
      !VISUAL_CASES.some((item) => item.title === audit.title) ||
      typeof audit.trace !== "string" ||
      path.basename(audit.trace) !== audit.trace ||
      !existsSync(path.join(captureRoot, audit.trace))
    )
      fail("VISUAL_AUDIT_FAILED");
  }
  return audits;
}

export function createVisualEnvironment({ evidence, privateRoot, listing }) {
  const { env } = createProviderFreeEnvironment({
    evidence,
    privateRoot,
    controlFile: path.join(privateRoot, "unused-control.json"),
    auditFile: path.join(privateRoot, "unused-audit.jsonl"),
    headlessAuditFile: path.join(privateRoot, "unused-headless-audit.jsonl"),
  });
  return {
    ...env,
    PD_VISUAL_REPO: "",
    PD_VISUAL_EVIDENCE: evidence,
    ...(listing ? { PD_VISUAL_LIST: "1" } : {}),
  };
}

function resolveTools(repo) {
  const requireCandidate = createRequire(path.join(repo, "package.json"));
  const electron = requireCandidate("electron");
  if (typeof electron !== "string" || !path.isAbsolute(electron))
    fail("VISUAL_ELECTRON_INVALID");
  try {
    accessSync(electron, constants.X_OK);
  } catch {
    fail("VISUAL_ELECTRON_NOT_PROVISIONED");
  }
  return {
    electron: realpathSync(electron),
    playwrightCli: requireCandidate.resolve("@playwright/test/cli"),
  };
}

function run(command, args, options) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, options);
    let stdout = "";
    child.stdout?.on("data", (chunk) => (stdout += chunk));
    child.once("error", reject);
    child.once("exit", (code, signal) => resolve({ code, signal, stdout }));
  });
}

async function discover(repo, tools) {
  const privateRoot = mkdtempSync("/private/tmp/pi-deck-visual-list-");
  try {
    const env = createVisualEnvironment({
      evidence: privateRoot,
      privateRoot,
      listing: true,
    });
    env.PD_VISUAL_REPO = repo;
    const result = await run(
      process.execPath,
      [
        tools.playwrightCli,
        "test",
        "-c",
        visualConfig,
        "--list",
        "--reporter=json",
      ],
      { cwd: repo, env, stdio: ["ignore", "pipe", "ignore"] },
    );
    if (result.code !== 0 || result.signal) fail("VISUAL_DISCOVERY_FAILED");
    validateVisualReport(JSON.parse(result.stdout), repo, { listed: true });
    return VISUAL_CASES;
  } finally {
    rmSync(privateRoot, { recursive: true, force: true });
  }
}

function writeManifest(file, manifest, exclusive = false) {
  writeFileSync(file, `${JSON.stringify(manifest, null, 2)}\n`, {
    mode: 0o600,
    ...(exclusive ? { flag: "wx" } : {}),
  });
}

async function capture(repo, expectedHead, evidenceBase, tools) {
  const initialRepository = repositoryBinding(repo, expectedHead);
  const initialBuild = await buildBinding(repo);
  const evidence = prepareEvidenceDirectory(evidenceBase, repo);
  const privateRoot = path.join(evidence, "private");
  const captureRoot = path.join(evidence, "visual-captures");
  mkdirSync(captureRoot, { recursive: true, mode: 0o700 });
  const manifestFile = path.join(evidence, "visual-manifest.json");
  const manifest = {
    schemaVersion: 1,
    outcome: "failed",
    diagnosticOnly: DIAGNOSTIC_ONLY,
    startedAt: new Date().toISOString(),
    repository: initialRepository,
    build: initialBuild,
    cases: VISUAL_CASES,
    tools,
  };
  writeManifest(manifestFile, manifest, true);
  try {
    const env = createVisualEnvironment({
      evidence,
      privateRoot,
      listing: false,
    });
    env.PD_VISUAL_REPO = repo;
    const log = path.join(evidence, "visual-playwright.log");
    const logHandle = await import("node:fs/promises").then(({ open }) =>
      open(log, "wx", 0o600),
    );
    let result;
    try {
      result = await run(
        process.execPath,
        [tools.playwrightCli, "test", "-c", visualConfig],
        {
          cwd: repo,
          env,
          stdio: [
            "ignore",
            logHandle.createWriteStream(),
            logHandle.createWriteStream(),
          ],
        },
      );
    } finally {
      await logHandle.close();
    }
    if (result.code !== 0 || result.signal) fail("VISUAL_PLAYWRIGHT_FAILED");
    const reportFile = path.join(evidence, "visual-report.json");
    validateVisualReport(JSON.parse(readFileSync(reportFile, "utf8")), repo);
    assertVisualAudits(captureRoot);
    const finalRepository = repositoryBinding(repo, expectedHead);
    const finalBuild = await buildBinding(repo);
    manifest.postcheck = {
      repository: finalRepository,
      build: finalBuild,
    };
    if (JSON.stringify(finalRepository) !== JSON.stringify(initialRepository))
      fail("VISUAL_SOURCE_CHANGED");
    if (JSON.stringify(finalBuild) !== JSON.stringify(initialBuild))
      fail("VISUAL_BUILD_CHANGED");
    manifest.outcome = "passed";
    manifest.finishedAt = new Date().toISOString();
    manifest.reportSha256 = sha256(readFileSync(reportFile));
    manifest.auditCount = readdirSync(captureRoot).filter((name) =>
      name.endsWith(".json"),
    ).length;
    writeManifest(manifestFile, manifest);
    return evidence;
  } catch (error) {
    manifest.finishedAt = new Date().toISOString();
    manifest.failure = error instanceof Error ? error.message : String(error);
    writeManifest(manifestFile, manifest);
    throw error;
  }
}

async function main() {
  const options = parseVisualArguments(process.argv.slice(2));
  const repo = realpathSync(options.repo);
  const tools = resolveTools(repo); // Must precede JSON discovery; never provisions Electron.
  if (options.mode === "list") {
    const cases = await discover(repo, tools);
    process.stdout.write(`${JSON.stringify({ cases })}\n`);
    return;
  }
  const evidence = await capture(
    repo,
    options.expectedHead,
    options.evidence,
    tools,
  );
  process.stdout.write(
    `${JSON.stringify({ evidence, diagnosticOnly: DIAGNOSTIC_ONLY })}\n`,
  );
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
)
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
