#!/usr/bin/env node
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { open } from "node:fs/promises";
import {
  accessSync,
  constants,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { validateBuiltApp } from "../launch-built.mjs";
import { distributionHashes } from "./contracts.mjs";
import { prepareEvidenceDirectory } from "./evidence-directory.mjs";
import { createProviderFreeEnvironment } from "./provider-free-environment.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const toolRepository = realpathSync(path.join(here, "../.."));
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

async function buildBinding(repo) {
  const errors = await validateBuiltApp(repo, { deep: true });
  if (errors.length) fail(`VISUAL_BUILD_INVALID:${errors.join(" | ")}`);
  const manifest = path.join(repo, "dist", ".pi-deck-build.json");
  return {
    distHashes: distributionHashes(path.join(repo, "dist")),
    buildManifestSha256: sha256(readFileSync(manifest)),
  };
}

function reportCases(report, repo) {
  const rows = [];
  const visit = (suite, inheritedFile) => {
    const file = suite.file || inheritedFile;
    for (const spec of suite.specs ?? [])
      rows.push({
        file: spec.file || file,
        id: spec.id,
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
  const rows = reportCases(report, repo);
  for (const row of rows) {
    const key = `${row.file}\0${row.title}`;
    if (!expected.has(key)) fail("VISUAL_REPORT_EXTRA_CASE");
    if (found.has(key)) fail("VISUAL_REPORT_DUPLICATE_CASE");
    if (typeof row.id !== "string" || !row.id) fail("VISUAL_REPORT_ID_INVALID");
    if (!listed) {
      if (row.ok !== true || row.tests.length !== 1)
        fail("VISUAL_REPORT_RESULT_INVALID");
      const [test] = row.tests;
      if (
        test.status !== "expected" ||
        !Array.isArray(test.results) ||
        test.results.length !== 1
      )
        fail("VISUAL_REPORT_RETRY_OR_RESULT_INVALID");
      const [result] = test.results;
      if (
        result.status !== "passed" ||
        (result.retry !== undefined && result.retry !== 0) ||
        (Array.isArray(result.errors) && result.errors.length)
      )
        fail("VISUAL_REPORT_NON_PASS");
    }
    found.set(key, row);
  }
  if (found.size !== expected.size) fail("VISUAL_REPORT_MISSING_CASE");
  return [...found.values()];
}

export function assertVisualAudits(captureRoot, reportRows) {
  if (!existsSync(captureRoot)) fail("VISUAL_AUDITS_MISSING");
  if (!Array.isArray(reportRows)) fail("VISUAL_AUDIT_REPORT_REQUIRED");
  const entries = readdirSync(captureRoot).sort();
  if (entries.some((name) => !name.endsWith(".json") && !name.endsWith(".zip")))
    fail("VISUAL_AUDIT_FOREIGN_ENTRY");
  const audits = entries
    .filter((name) => name.endsWith(".json"))
    .map((name) =>
      JSON.parse(readFileSync(path.join(captureRoot, name), "utf8")),
    );
  const reportById = new Map(reportRows.map((row) => [row.id, row]));
  const expectedById = new Map();
  for (const row of reportRows) {
    if (expectedById.has(row.id)) fail("VISUAL_AUDIT_REPORT_DUPLICATE_ID");
    const expected = VISUAL_CASES.find(
      (candidate) => candidate.title === row.title,
    );
    if (!expected) fail("VISUAL_AUDIT_REPORT_IDENTITY_INVALID");
    expectedById.set(row.id, { ...row, launches: expected.launches });
  }
  const expectedCount = [...expectedById.values()].reduce(
    (count, row) => count + row.launches,
    0,
  );
  if (audits.length !== expectedCount) fail("VISUAL_AUDIT_COUNT_INVALID");

  const seenLaunches = new Set();
  const traces = new Set();
  for (const audit of audits) {
    const row = reportById.get(audit.testId);
    if (
      audit.outcome !== "passed" ||
      audit.traceStarted !== true ||
      audit.traceStopped !== true ||
      audit.closeSucceeded !== true ||
      typeof audit.testId !== "string" ||
      typeof audit.file !== "string" ||
      typeof audit.title !== "string" ||
      !Number.isSafeInteger(audit.launchOrdinal) ||
      audit.launchOrdinal < 1 ||
      typeof audit.trace !== "string" ||
      path.basename(audit.trace) !== audit.trace ||
      typeof audit.attachmentName !== "string"
    )
      fail("VISUAL_AUDIT_FAILED");
    if (!row || audit.file !== row.file || audit.title !== row.title)
      fail("VISUAL_AUDIT_IDENTITY_INVALID");
    const expected = expectedById.get(audit.testId);
    if (!expected || audit.launchOrdinal > expected.launches)
      fail("VISUAL_AUDIT_FOREIGN_LAUNCH");
    const launch = `${audit.testId}\0${audit.launchOrdinal}`;
    if (seenLaunches.has(launch)) fail("VISUAL_AUDIT_DUPLICATE_LAUNCH");
    seenLaunches.add(launch);
    if (traces.has(audit.trace)) fail("VISUAL_AUDIT_DUPLICATE_TRACE");
    traces.add(audit.trace);
    const tracePath = path.join(captureRoot, audit.trace);
    try {
      const traceStat = lstatSync(tracePath);
      if (!traceStat.isFile() || traceStat.isSymbolicLink())
        fail("VISUAL_AUDIT_TRACE_MISSING");
    } catch (error) {
      if (
        error instanceof Error &&
        error.message === "VISUAL_AUDIT_TRACE_MISSING"
      )
        throw error;
      fail("VISUAL_AUDIT_TRACE_MISSING");
    }
    const attachments = row.tests[0]?.results?.[0]?.attachments ?? [];
    if (
      !attachments.some(
        (attachment) => attachment.name === audit.attachmentName,
      )
    )
      fail("VISUAL_AUDIT_ATTACHMENT_MISSING");
  }
  for (const row of expectedById.values())
    for (let ordinal = 1; ordinal <= row.launches; ordinal += 1)
      if (!seenLaunches.has(`${row.id}\0${ordinal}`))
        fail("VISUAL_AUDIT_MISSING_LAUNCH");
  const traceFiles = entries.filter((name) => name.endsWith(".zip"));
  if (
    traceFiles.length !== traces.size ||
    traceFiles.some((name) => !traces.has(name))
  )
    fail("VISUAL_AUDIT_FOREIGN_TRACE");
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
  for (const key of Object.keys(env))
    if (key.startsWith("PD_ACCEPT_")) delete env[key];
  return {
    ...env,
    PD_VISUAL_REPO: "",
    PD_VISUAL_EVIDENCE: evidence,
    ...(listing ? { PD_VISUAL_LIST: "1" } : {}),
  };
}

export function resolveTools(repo) {
  const requireCandidate = createRequire(path.join(repo, "package.json"));
  const electronRoot = path.dirname(
    requireCandidate.resolve("electron/package.json"),
  );
  let relative;
  try {
    relative = readFileSync(path.join(electronRoot, "path.txt"), "utf8").trim();
  } catch {
    fail("VISUAL_ELECTRON_NOT_PROVISIONED");
  }
  const dist = path.join(electronRoot, "dist");
  const electron = path.resolve(dist, relative);
  if (
    !relative ||
    path.isAbsolute(relative) ||
    path.relative(dist, electron).startsWith("..") ||
    path.relative(dist, electron) === ""
  )
    fail("VISUAL_ELECTRON_INVALID");
  try {
    const stat = lstatSync(electron);
    if (!stat.isFile() || stat.isSymbolicLink())
      fail("VISUAL_ELECTRON_NOT_PROVISIONED");
    accessSync(electron, constants.X_OK);
  } catch (error) {
    if (
      error instanceof Error &&
      error.message === "VISUAL_ELECTRON_NOT_PROVISIONED"
    )
      throw error;
    fail("VISUAL_ELECTRON_NOT_PROVISIONED");
  }
  return {
    electron,
    playwrightCli: requireCandidate.resolve("@playwright/test/cli"),
  };
}

function run(command, args, options) {
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawn(command, args, options);
    } catch (error) {
      reject(error);
      return;
    }
    let stdout = "";
    let stderr = "";
    child.stdout?.on("data", (chunk) => (stdout += chunk));
    child.stderr?.on("data", (chunk) => (stderr += chunk));
    child.once("error", reject);
    child.once("close", (code, signal) =>
      resolve({ code, signal, stdout, stderr }),
    );
  });
}

export async function runLogged(command, args, { log, ...options }) {
  const handle = await open(log, "wx", 0o600);
  try {
    return await run(command, args, {
      ...options,
      stdio: ["ignore", handle.fd, handle.fd],
    });
  } finally {
    await handle.close();
  }
}

function diagnostic(result) {
  return `${result.stdout}${result.stderr}`.trim().slice(-4096);
}

export async function discover(repo, tools, { evidence } = {}) {
  const privateRoot = mkdtempSync("/private/tmp/pi-deck-visual-list-");
  try {
    const env = createVisualEnvironment({
      evidence: privateRoot,
      privateRoot,
      listing: true,
    });
    env.PD_VISUAL_REPO = repo;
    let result;
    try {
      result = await run(
        process.execPath,
        [
          tools.playwrightCli,
          "test",
          "-c",
          visualConfig,
          "--list",
          "--reporter=json",
        ],
        { cwd: repo, env, stdio: ["ignore", "pipe", "pipe"] },
      );
    } catch (error) {
      const output = error instanceof Error ? error.message : String(error);
      if (evidence)
        writeFileSync(
          path.join(evidence, "visual-discovery.log"),
          `${output}\n`,
          {
            flag: "wx",
            mode: 0o600,
          },
        );
      fail(`VISUAL_DISCOVERY_FAILED:${output.slice(-4096)}`);
    }
    if (evidence)
      writeFileSync(
        path.join(evidence, "visual-discovery.log"),
        `${result.stdout}${result.stderr}`,
        { flag: "wx", mode: 0o600 },
      );
    if (result.code !== 0 || result.signal)
      fail(`VISUAL_DISCOVERY_FAILED:${diagnostic(result)}`);
    let report;
    try {
      report = JSON.parse(result.stdout);
    } catch {
      fail(`VISUAL_DISCOVERY_REPORT_INVALID:${diagnostic(result)}`);
    }
    validateVisualReport(report, repo, { listed: true });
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
    await discover(repo, tools, { evidence });
    const env = createVisualEnvironment({
      evidence,
      privateRoot,
      listing: false,
    });
    env.PD_VISUAL_REPO = repo;
    const log = path.join(evidence, "visual-playwright.log");
    const result = await runLogged(
      process.execPath,
      [tools.playwrightCli, "test", "-c", visualConfig],
      { cwd: repo, env, log },
    );
    if (result.code !== 0 || result.signal) fail("VISUAL_PLAYWRIGHT_FAILED");
    const reportFile = path.join(evidence, "visual-report.json");
    const reportRows = validateVisualReport(
      JSON.parse(readFileSync(reportFile, "utf8")),
      repo,
    );
    assertVisualAudits(captureRoot, reportRows);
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
  if (repo !== toolRepository) fail("VISUAL_TOOL_REPOSITORY_MISMATCH");
  const tools = resolveTools(repo);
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
