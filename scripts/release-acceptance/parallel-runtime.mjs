#!/usr/bin/env node
/**
 * External, release-only Parallel acceptance runtime. It consumes an already
 * built clean checkout and an explicitly provisioned, isolated Pi profile.
 *
 * node parallel-live-harness.mjs --repo /finalmain --pi /pi --agent-dir /isolated/pi-agent \
 *   --evidence /evidence --expected-head <sha> --expected-pi-version 0.85.0 \
 *   --expected-pi-sha256 <sha256>
 */
import { createHash, randomUUID } from "node:crypto";
import { execFileSync, spawn } from "node:child_process";
import { createRequire } from "node:module";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  statSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import {
  acceptanceElectronArgs,
  privateFailureDetails,
} from "./electron-launch.mjs";
import { restartOwnedElectron } from "./restart-owned-electron.mjs";
import {
  establishDetachedRoot,
  liveOwnedGroupIds,
  readProcessSnapshot,
  sameIdentity,
  verifySnapshotHelper,
} from "./sm016-process-identity.mjs";
import {
  assertDetachedProcess,
  resolveDeveloperTools,
  assertNoTestEnvironment,
  distributionHashes,
} from "./contracts.mjs";
import { profileHashes } from "./profile-admission.mjs";

const FLOW_TIMEOUT_MS = 240_000;
const VERSION_TIMEOUT_MS = 15_000;
const LAUNCH_TIMEOUT_MS = 45_000;
const SCREENSHOT_TIMEOUT_MS = 15_000;
const CLOSE_TIMEOUT_MS = 15_000;
const here = path.dirname(fileURLToPath(import.meta.url));
const observerPath = path.join(here, "sm016-rpc-observer.mjs");
const snapshotSourcePath = path.join(here, "sm016-process-snapshot.c");
let app;
let evidence;
let summary;
let stage = "preflight";
let context;
// This is deliberately runtime-owned rather than flow-owned: a rejected
// configure callback must not be able to trigger provider postflight work.
let admissionComplete = false;

// Reuse the reviewed containment/cleanup code without auto-launch on import.
let acceptanceFlow;
export { captureProcess, assertHeadlessElectron };
export async function runWithFlow(flow) {
  if (acceptanceFlow) throw new Error("Acceptance runtime is single-use");
  acceptanceFlow = flow;
  await main();
  return summary;
}

// Provider-free launcher proof shares the actual launch arguments and the
// reviewed native-process identity/cleanup implementation. Separate process.
export async function withProviderFreeElectron({
  repo,
  mainEntry,
  env,
  privateRoot,
  inspect,
}) {
  if (context || app || acceptanceFlow)
    throw new Error("Runtime is single-use");
  context = {
    processHelper: compileProcessSnapshotHelper(privateRoot),
    headlessAudit: env.PD_ACCEPT_HEADLESS_AUDIT,
  };
  const require = createRequire(path.join(repo, "package.json"));
  let result;
  let failure;
  const launch = () =>
    require("playwright")._electron.launch({
      executablePath: require("electron"),
      args: acceptanceElectronArgs(mainEntry),
      cwd: repo,
      env,
      timeout: LAUNCH_TIMEOUT_MS,
    });
  try {
    app = await launch();
    await app.firstWindow();
    await assertHeadlessElectron(app);
    result = await inspect(app, async () => {
      const interruption = await interruptOwnedElectron();
      app = await launch();
      await app.firstWindow();
      await assertHeadlessElectron(app);
      return { app, interruption };
    });
  } catch (error) {
    failure = error;
  }
  try {
    await closeOwnedElectron();
  } catch (error) {
    failure ??= error;
  }
  if (failure) throw failure;
  return result;
}

async function main() {
  let failure;
  try {
    await run();
  } catch (error) {
    failure = error;
    await captureFailure();
  }
  try {
    await closeOwnedElectron();
  } catch (error) {
    if (!failure) {
      failure = error;
      stage = "cleanup";
    }
  }
  try {
    if (context && admissionComplete) {
      await assertPostflight(context);
      await acceptanceFlow?.postflight?.(context);
    }
  } catch (error) {
    if (!failure) {
      failure = error;
      stage = "postflight";
    }
  }
  if (!summary && evidence)
    summary = { schemaVersion: 2, sm: "Parallel release acceptance" };
  if (summary) {
    summary.finishedAt = new Date().toISOString();
    summary.artifacts = listArtifactHashes(evidence);
    if (failure) {
      summary.outcome = "failed";
      const diagnostic = "private/failure-details.json";
      writeFileSync(
        path.join(evidence, diagnostic),
        JSON.stringify({ stage, ...privateFailureDetails(failure) }, null, 2) +
          "\n",
        { mode: 0o600, flag: "wx" },
      );
      summary.failure = {
        stage,
        reason: `PARALLEL_${stage.toUpperCase().replaceAll(/[^A-Z0-9]+/g, "_")}_FAILED`,
        privateDiagnostic: diagnostic,
      };
      process.exitCode = 1;
      process.stderr.write(
        `Parallel acceptance failed during ${stage}; private diagnostics retained.\n`,
      );
    } else {
      summary.outcome = "passed";
    }
    writeFileSync(
      path.join(evidence, "summary.json"),
      `${JSON.stringify(summary, null, 2)}\n`,
      { mode: 0o600 },
    );
  } else if (failure) {
    process.exitCode = 1;
    process.stderr.write(
      "Parallel release acceptance failed before an evidence directory was created.\n",
    );
  }
}

async function run() {
  admissionComplete = false;
  assertNoTestEnvironment();
  const detachedSession = assertDetachedProcess();
  const args = parseArgs(process.argv.slice(2));
  const repo = realpathDirectory(args.repo, "--repo");
  const pi = realpathFile(args.pi, "--pi");
  const agentDir = realpathDirectory(args.agentDir, "--agent-dir");
  assertIsolatedProfile(agentDir);
  assertPrivateProfile(agentDir);
  assertOutsideRepository(agentDir, repo, "SM016_PROFILE_INSIDE_REPOSITORY");
  const evidenceBase = prepareEvidenceDirectory(args.evidence, repo);
  const packageJson = path.join(repo, "package.json");
  const mainEntry = path.join(repo, "dist", "main", "main.js");
  const manifest = path.join(repo, "dist", ".pi-deck-build.json");
  if (!existsSync(mainEntry) || !existsSync(manifest))
    throw new Error("SM016_BUILD_MISSING");
  if (!existsSync(observerPath)) throw new Error("SM016_OBSERVER_MISSING");
  assertPinnedCheckout(repo, args.expectedHead, packageJson);
  const expectedPiHash = args.expectedPiSha256.toLowerCase();
  const piHash = sha256(readFileSync(pi));
  if (piHash !== expectedPiHash) throw new Error("SM016_PI_HASH_MISMATCH");

  const runId = `parallel-${new Date().toISOString().replaceAll(/[:.]/g, "-")}-${randomUUID().slice(0, 8)}`;
  evidence = path.join(evidenceBase, runId);
  const privateRoot = path.join(evidence, "private");
  const project = path.join(privateRoot, "project");
  const appHome = path.join(privateRoot, "app-home");
  const userData = path.join(privateRoot, "user-data");
  const nativeSessions = path.join(privateRoot, "native-sessions");
  const runHome = path.join(privateRoot, "home");
  const runConfig = path.join(privateRoot, "config");
  const runCache = path.join(privateRoot, "cache");
  const runData = path.join(privateRoot, "data");
  const runTmp = path.join(privateRoot, "tmp");
  for (const directory of [
    evidence,
    privateRoot,
    project,
    appHome,
    userData,
    nativeSessions,
    runHome,
    runConfig,
    runCache,
    runData,
    runTmp,
  ])
    mkdirSync(directory, { recursive: true, mode: 0o700 });
  const canonicalNativeSessions = realpathSync(nativeSessions);
  // This is an owned, per-run binary. It reads only proc_pidinfo metadata and
  // is hash-verified by both the harness and observer before every snapshot.
  const processHelper = compileProcessSnapshotHelper(privateRoot);
  const baseline = {
    head: git(repo, ["rev-parse", "HEAD"]),
    packageSha256: sha256(readFileSync(packageJson)),
    mainEntrySha256: sha256(readFileSync(mainEntry)),
    buildManifestSha256: sha256(readFileSync(manifest)),
    piEntrySha256: piHash,
  };
  context = {
    repo,
    pi,
    agentDir,
    packageJson,
    mainEntry,
    manifest,
    baseline,
    expectedHead: args.expectedHead,
    expectedPiVersion: args.expectedPiVersion,
    canonicalNativeSessions,
    processHelper,
    detachedSession,
  };

  const observerLog = path.join(evidence, "rpc-observer.jsonl");
  // This file is private to the run. It contains only observer-created positive
  // PIDs/PGIDs, allowing final cleanup if Electron disappears before its proxy.
  const observerRegistry = path.join(
    privateRoot,
    "observer-owned-processes.jsonl",
  );
  const launchEnv = makeRunEnvironment({
    pi,
    agentDir,
    observerLog,
    observerRegistry,
    allowedTexts: [],
    project,
    evidenceRoot: evidence,
    privateRoot,
    appHome,
    userData,
    nativeSessions,
    processHelper,
  });
  context.launchEnv = launchEnv;
  context.headlessAudit = launchEnv.PD_ACCEPT_HEADLESS_AUDIT;
  context.observerRegistry = observerRegistry;
  await acceptanceFlow?.configure?.({
    context,
    launchEnv,
    evidence,
    privateRoot,
    project,
    appHome,
    userData,
    nativeSessions,
  });
  completeProfileAdmission(context);
  // Establish bounded preflight evidence before the first external process runs.
  summary = {
    schemaVersion: 2,
    sm: "Parallel release acceptance",
    startedAt: new Date().toISOString(),
    repo: {
      expectedHead: args.expectedHead,
      head: baseline.head,
      packageVersion: JSON.parse(readFileSync(packageJson, "utf8")).version,
      packageSha256: baseline.packageSha256,
      mainEntrySha256: baseline.mainEntrySha256,
      buildManifestSha256: baseline.buildManifestSha256,
      distHashes: distributionHashes(path.join(repo, "dist")),
    },
    pi: {
      expectedVersion: args.expectedPiVersion,
      expectedEntrySha256: expectedPiHash,
      entrySha256: piHash,
    },
    profile: { hashes: baseline.profileHashes },
    detachedSession,
    processIdentity: {
      helperSha256: processHelper.sha256,
      sourceSha256: sha256(readFileSync(snapshotSourcePath)),
    },
    artifacts: {},
  };

  stage = "version";
  const piVersion = await versionThroughObserver(launchEnv);
  if (piVersion !== args.expectedPiVersion)
    throw new Error("SM016_PI_VERSION_MISMATCH");
  const repoRequire = createRequire(path.join(repo, "package.json"));
  const { _electron: electron } = repoRequire("playwright");
  const electronPath = repoRequire("electron");
  const startedAt = Date.now();
  summary = {
    schemaVersion: 2,
    sm: "Parallel release acceptance",
    startedAt: new Date().toISOString(),
    repo: {
      expectedHead: args.expectedHead,
      head: baseline.head,
      packageVersion: JSON.parse(readFileSync(packageJson, "utf8")).version,
      packageSha256: baseline.packageSha256,
      mainEntrySha256: baseline.mainEntrySha256,
      buildManifestSha256: baseline.buildManifestSha256,
      distHashes: distributionHashes(path.join(repo, "dist")),
    },
    pi: {
      expectedVersion: args.expectedPiVersion,
      version: piVersion,
      expectedEntrySha256: expectedPiHash,
      entrySha256: piHash,
    },
    profile: { hashes: baseline.profileHashes },
    detachedSession,
    processIdentity: {
      helperSha256: processHelper.sha256,
      sourceSha256: sha256(readFileSync(snapshotSourcePath)),
    },
    artifacts: {},
  };

  stage = "launch";
  // Playwright's launcher owns its timeout cleanup. Do not wrap this promise in
  // Promise.race: that can leave an in-flight, harness-owned Electron process.
  app = await electron.launch({
    executablePath: electronPath,
    args: acceptanceElectronArgs(mainEntry),
    cwd: repo,
    env: launchEnv,
    timeout: LAUNCH_TIMEOUT_MS,
  });
  const page = await bounded(
    app.firstWindow(),
    remaining(startedAt),
    "SM016_WINDOW_TIMEOUT",
  );
  summary.headless = [await assertHeadlessElectron(app)];
  page.setDefaultTimeout(Math.min(30_000, remaining(startedAt)));
  page.setDefaultNavigationTimeout(Math.min(30_000, remaining(startedAt)));
  await page.waitForLoadState("domcontentloaded", {
    timeout: remaining(startedAt),
  });
  await page
    .locator('.workspace[data-load-state="ready"]')
    .waitFor({ state: "visible", timeout: remaining(startedAt) });
  if (acceptanceFlow) {
    summary.sm = "Parallel release acceptance";
    stage = "archive-fixture-preflight";
    const mainResponseGateInstalled = await app.evaluate(
      ({ ipcMain }) => ipcMain.handle.name === "patchedHandle",
    );
    summary.fixture = {
      mainResponseGateInstalled,
      launchArguments: acceptanceElectronArgs(mainEntry),
    };
    if (!mainResponseGateInstalled)
      throw new Error("ARCHIVE_PRELOAD_NOT_INSTALLED");
    stage = "parallel-acceptance";
    await acceptanceFlow.run({
      page,
      context,
      evidence,
      summary,
      startedAt,
      mainResponseGateInstalled,
      capture: (target, name) => capture(target, name, startedAt),
      stage: (value) => {
        stage = value;
      },
      relaunch: async () => {
        summary.restart = await interruptOwnedElectron();
        app = await electron.launch({
          executablePath: electronPath,
          args: acceptanceElectronArgs(mainEntry),
          cwd: repo,
          env: launchEnv,
          timeout: LAUNCH_TIMEOUT_MS,
        });
        if (
          !(await app.evaluate(
            ({ ipcMain }) => ipcMain.handle.name === "patchedHandle",
          ))
        )
          throw new Error("ARCHIVE_PRELOAD_NOT_INSTALLED_AFTER_RELAUNCH");
        const next = await bounded(
          app.firstWindow(),
          remaining(startedAt),
          "PARALLEL_WINDOW_TIMEOUT",
        );
        summary.headless.push(await assertHeadlessElectron(app));
        next.setDefaultTimeout(15_000);
        await next
          .locator('.workspace[data-load-state="ready"]')
          .waitFor({ state: "visible", timeout: remaining(startedAt) });
        return next;
      },
    });
    stage = "flow-complete";
    return;
  }
  throw new Error("PARALLEL_FLOW_REQUIRED");
}

function parseArgs(values) {
  const output = {};
  const names = [
    "--repo",
    "--pi",
    "--agent-dir",
    "--evidence",
    "--expected-head",
    "--expected-pi-version",
    "--expected-pi-sha256",
    "--setup-proof",
  ];
  for (let index = 0; index < values.length; index += 2) {
    const key = values[index];
    const value = values[index + 1];
    if (key === "--allow-provider") {
      if (value || output[key]) throw new Error("SM016_USAGE");
      output[key] = true;
      index -= 1;
      continue;
    }
    if (!names.includes(key) || !value || output[key])
      throw new Error("SM016_USAGE");
    output[key] = value;
  }
  if (
    Object.keys(output).length !== names.length + 1 ||
    !output["--allow-provider"] ||
    !/^[0-9a-f]{40,64}$/i.test(output["--expected-head"]) ||
    !/^\d+\.\d+\.\d+(?:[-+][A-Za-z0-9.-]+)?$/.test(
      output["--expected-pi-version"],
    ) ||
    !/^[0-9a-f]{64}$/i.test(output["--expected-pi-sha256"])
  )
    throw new Error("SM016_USAGE");
  return {
    repo: output["--repo"],
    pi: output["--pi"],
    agentDir: output["--agent-dir"],
    evidence: output["--evidence"],
    expectedHead: output["--expected-head"].toLowerCase(),
    expectedPiVersion: output["--expected-pi-version"],
    expectedPiSha256: output["--expected-pi-sha256"],
  };
}

export function makeRunEnvironment({
  pi,
  agentDir,
  observerLog,
  observerRegistry,
  allowedTexts,
  project,
  evidenceRoot,
  privateRoot,
  appHome,
  userData,
  nativeSessions,
  processHelper,
  sourceEnv = process.env,
}) {
  // Native Pi, the version probe, and Electron all receive this same object.
  // Never clone the caller environment: it may contain provider credentials or
  // point at the caller's home/profile. Locale is the only ambient input that
  // is safe and useful to preserve.
  const locale = Object.fromEntries(
    ["LANG", "LC_ALL", "LC_CTYPE", "TZ"]
      .filter((name) => typeof sourceEnv[name] === "string" && sourceEnv[name])
      .map((name) => [name, sourceEnv[name]]),
  );
  return {
    ...locale,
    PATH: [
      path.dirname(process.execPath),
      "/usr/bin",
      "/bin",
      "/usr/sbin",
      "/sbin",
    ].join(path.delimiter),
    HOME: path.join(privateRoot, "home"),
    XDG_CONFIG_HOME: path.join(privateRoot, "config"),
    XDG_CACHE_HOME: path.join(privateRoot, "cache"),
    XDG_DATA_HOME: path.join(privateRoot, "data"),
    TMPDIR: path.join(privateRoot, "tmp"),
    TMP: path.join(privateRoot, "tmp"),
    TEMP: path.join(privateRoot, "tmp"),
    PD_ACCEPT_ROOT: evidenceRoot,
    PD_ACCEPT_HEADLESS_AUDIT: path.join(
      evidenceRoot,
      "headless-policy-audit.jsonl",
    ),
    PI_DECK_BACKEND: "real",
    PI_DECK_PI_BINARY: observerPath,
    PI_DECK_PROJECT_CWD: project,
    PI_DECK_HOME: appHome,
    PI_DECK_USER_DATA_DIR: userData,
    PI_CODING_AGENT_DIR: agentDir,
    PI_CODING_AGENT_SESSION_DIR: nativeSessions,
    PI_DECK_SM016_PI_TARGET: pi,
    PI_DECK_SM016_OBSERVER_LOG: observerLog,
    PI_DECK_SM016_OBSERVER_REGISTRY: observerRegistry,
    PI_DECK_SM016_ALLOWED_TEXTS: JSON.stringify(allowedTexts),
    PI_DECK_SM016_PROCESS_SNAPSHOT: processHelper.path,
    PI_DECK_SM016_PROCESS_SNAPSHOT_SHA256: processHelper.sha256,
    PI_DECK_SM016_PROCESS_SNAPSHOT_ROOT: processHelper.root,
  };
}

async function versionThroughObserver(env) {
  // A completed preflight process must not leave a stale PGID in the live-app
  // registry, where a future PID/PGID reuse could be mistaken for ownership.
  const versionEnv = { ...env };
  delete versionEnv.PI_DECK_SM016_OBSERVER_REGISTRY;
  const result = await captureProcess(
    process.execPath,
    [observerPath, "--version"],
    versionEnv,
    VERSION_TIMEOUT_MS,
  );
  if (result.code !== 0 || result.signal)
    throw new Error("SM016_PI_VERSION_COMMAND_FAILED");
  const version = result.stdout.trim();
  if (!version || version.length > 128 || /[\r\n]/.test(version))
    throw new Error("SM016_PI_VERSION_UNBOUNDED");
  return version;
}

async function capture(page, name, startedAt = Date.now()) {
  await bounded(
    page.screenshot({ path: path.join(evidence, name), fullPage: true }),
    Math.min(SCREENSHOT_TIMEOUT_MS, remaining(startedAt)),
    "SM016_SCREENSHOT_TIMEOUT",
  );
}

function listArtifactHashes(root) {
  const files = [
    "active-tool.png",
    "queued.png",
    "consumed.png",
    "failure.png",
    "rpc-observer.jsonl",
  ];
  return Object.fromEntries(
    files
      .filter((file) => existsSync(path.join(root, file)))
      .map((file) => [
        file,
        {
          sha256: sha256(readFileSync(path.join(root, file))),
          bytes: statSync(path.join(root, file)).size,
        },
      ]),
  );
}

function captureProcess(command, commandArgs, env, timeoutMs) {
  return new Promise((resolve, reject) => {
    // This observer can itself own a Pi process group, so make this short-lived
    // preflight proxy a group leader too. A fallback signal later requires this
    // exact PID/start-time identity, not ChildProcess liveness alone.
    const child = spawn(command, commandArgs, {
      env,
      stdio: ["pipe", "pipe", "pipe"],
      detached: process.platform !== "win32",
    });
    const identity = captureSpawnedIdentity(child);
    const stdout = [];
    let bytes = 0;
    let settled = false;
    let exitResult;
    let timer;
    let drainTimer;
    const finish = (fn, value) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        clearTimeout(drainTimer);
        fn(value);
      }
    };
    const result = () => ({
      code: exitResult?.code ?? child.exitCode,
      signal: exitResult?.signal ?? child.signalCode,
      stdout: Buffer.concat(stdout).toString("utf8"),
    });
    child.stdout.on("data", (chunk) => {
      bytes += chunk.length;
      if (bytes > 4 * 1024) {
        terminateChild(child, identity).finally(() =>
          finish(reject, new Error("SM016_VERSION_OUTPUT_TOO_LARGE")),
        );
      } else stdout.push(chunk);
    });
    child.on("error", (error) => finish(reject, error));
    child.on("exit", (code, signal) => {
      exitResult = { code, signal };
      // `close` can be held by a descendant retaining inherited observer stdio.
      drainTimer = setTimeout(() => finish(resolve, result()), 250);
    });
    child.on("close", () => finish(resolve, result()));
    timer = setTimeout(() => {
      terminateChild(child, identity).finally(() =>
        finish(reject, new Error("SM016_VERSION_TIMEOUT")),
      );
    }, timeoutMs);
  });
}
async function bounded(promise, timeoutMs, code) {
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(code)), timeoutMs);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
function captureSpawnedIdentity(child) {
  if (!child?.pid || !context?.processHelper) return undefined;
  const rows = readProcessSnapshot(context.processHelper);
  return (
    rows &&
    establishDetachedRoot(rows, { pid: child.pid, parentPid: process.pid })
  );
}
function signalOwnedGroup(identity, signal) {
  if (!identity || !context?.processHelper)
    throw new Error("SM016_CHILD_IDENTITY_UNAVAILABLE");
  const rows = readProcessSnapshot(context.processHelper);
  if (!rows) throw new Error("SM016_PROCESS_SNAPSHOT_UNAVAILABLE");
  if (
    !liveOwnedGroupIds(new Map([[identity.pid, identity]]), rows).includes(
      identity.pgid,
    )
  )
    throw new Error("SM016_CHILD_IDENTITY_STALE");
  try {
    process.kill(-identity.pgid, signal);
  } catch (error) {
    if (error.code !== "ESRCH") throw error;
  }
}
function waitForExit(child) {
  if (child.exitCode !== null || child.signalCode !== null)
    return Promise.resolve();
  return new Promise((resolve) => child.once("exit", resolve));
}
async function terminateChild(child, identity) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  signalOwnedGroup(identity, "SIGTERM");
  try {
    await bounded(
      waitForExit(child),
      CLOSE_TIMEOUT_MS,
      "SM016_CHILD_EXIT_TIMEOUT",
    );
  } catch {
    signalOwnedGroup(identity, "SIGKILL");
    await bounded(
      waitForExit(child),
      CLOSE_TIMEOUT_MS,
      "SM016_CHILD_KILL_TIMEOUT",
    );
  }
}
function registeredObserverGroups(registry, processHelper) {
  if (!registry || !existsSync(registry)) return new Map();
  const groups = new Map();
  let provenance = false;
  for (const line of readFileSync(registry, "utf8").split("\n")) {
    try {
      const row = JSON.parse(line);
      if (row?.event === "process_identity_helper") {
        provenance ||=
          row.helperPath === processHelper.path &&
          row.helperSha256 === processHelper.sha256;
        continue;
      }
      if (
        !Number.isSafeInteger(row?.pid) ||
        row.pid <= 0 ||
        !Number.isSafeInteger(row?.pgid) ||
        row.pgid <= 0 ||
        !Number.isSafeInteger(row?.startMicros) ||
        row.startMicros <= 0
      )
        continue;
      const identities = groups.get(row.pgid) ?? new Map();
      identities.set(`${row.pid}:${row.startMicros}`, {
        pid: row.pid,
        pgid: row.pgid,
        startMicros: row.startMicros,
      });
      groups.set(row.pgid, identities);
    } catch {
      /* malformed append-only rows grant no ownership */
    }
  }
  if (groups.size && !provenance)
    throw new Error("SM016_REGISTRY_PROVENANCE_INVALID");
  return groups;
}
function liveRegisteredGroups(groups, rows) {
  const output = new Map();
  for (const [pgid, identities] of groups) {
    const live = [...identities.values()].filter(
      (identity) =>
        sameIdentity(
          identity,
          rows.find((row) => row.pid === identity.pid),
        ) && rows.find((row) => row.pid === identity.pid).pgid === pgid,
    );
    if (live.length) output.set(pgid, live);
  }
  return output;
}
async function terminateRegisteredObserverGroups() {
  const helper = context?.processHelper;
  const groups = registeredObserverGroups(context?.observerRegistry, helper);
  if (!groups.size) return;
  const snapshot = () => {
    const rows = readProcessSnapshot(helper);
    if (!rows) throw new Error("SM016_PROCESS_SNAPSHOT_UNAVAILABLE");
    return rows;
  };
  const signal = (name) => {
    const live = liveRegisteredGroups(groups, snapshot());
    for (const pgid of live.keys()) {
      try {
        process.kill(-pgid, name);
      } catch (error) {
        if (error.code !== "ESRCH") throw error;
      }
    }
    return live;
  };
  signal("SIGTERM");
  await new Promise((resolve) => setTimeout(resolve, 1_000));
  signal("SIGKILL");
  await new Promise((resolve) => setTimeout(resolve, 500));
  if (liveRegisteredGroups(groups, snapshot()).size)
    throw new Error("SM016_REGISTERED_GROUP_REMAINS");
}
async function assertHeadlessElectron(owned, timeoutMs = CLOSE_TIMEOUT_MS) {
  const value = await bounded(
    owned.evaluate(({ app, BrowserWindow }) => ({
      policy: globalThis.__PI_DECK_HEADLESS_ELECTRON_POLICY__?.getState(),
      windows: BrowserWindow.getAllWindows().map((window) => ({
        visible: window.isVisible(),
        focused: window.isFocused(),
      })),
      dockVisible: app.dock?.isVisible(),
      hiddenDialogFixture: process.env.PI_DECK_E2E_HIDE_WINDOWS ?? null,
      tty: [
        process.stdin.isTTY === true,
        process.stdout.isTTY === true,
        process.stderr.isTTY === true,
      ],
    })),
    timeoutMs,
    "HEADLESS_INSPECTION_TIMEOUT",
  );
  if (
    !value.policy ||
    value.policy.hiddenWindowCount < 1 ||
    value.policy.blockedAttemptCount !== 0 ||
    value.policy.fatalAttemptCount !== 0 ||
    value.windows.length < 1 ||
    value.windows.some((window) => window.visible || window.focused) ||
    value.dockVisible === true ||
    value.hiddenDialogFixture !== null ||
    value.tty.some(Boolean)
  )
    throw new Error("HEADLESS_POLICY_VIOLATION");
  return value;
}
function assertHeadlessAudit() {
  if (!context?.headlessAudit || !existsSync(context.headlessAudit))
    throw new Error("HEADLESS_AUDIT_MISSING");
  if (readFileSync(context.headlessAudit, "utf8").trim() !== "")
    throw new Error("HEADLESS_BLOCKED_OR_FATAL_ATTEMPT");
}
async function interruptOwnedElectron() {
  if (!app) throw new Error("CONTROLLED_INTERRUPTION_APP_MISSING");
  const owned = app;
  const child = owned.process?.();
  const identity = captureSpawnedIdentity(child);
  const inspection = await assertHeadlessElectron(owned);
  if (summary?.headless) summary.headless.push(inspection);
  // Explicit fault injection for crash/restart only. This is NOT graceful quit.
  const receipt = await restartOwnedElectron({
    child,
    identity,
    readSnapshot: () => {
      const rows = readProcessSnapshot(context?.processHelper);
      if (!rows) throw new Error("SM016_PROCESS_SNAPSHOT_UNAVAILABLE");
      return rows;
    },
    signal: (pid, signal) => process.kill(pid, signal),
    sameIdentity,
    timeoutMs: CLOSE_TIMEOUT_MS,
  });
  app = undefined;
  await terminateRegisteredObserverGroups();
  assertHeadlessAudit();
  return receipt;
}
async function closeOwnedElectron() {
  if (!app) {
    await terminateRegisteredObserverGroups();
    return;
  }
  const owned = app;
  const child = owned.process?.();
  const childIdentity = captureSpawnedIdentity(child);
  let failure;
  const deadline = Date.now() + CLOSE_TIMEOUT_MS;
  try {
    const inspection = await assertHeadlessElectron(owned, CLOSE_TIMEOUT_MS);
    if (summary?.headless) summary.headless.push(inspection);
    const timeoutMs = deadline - Date.now();
    if (timeoutMs <= 0) throw new Error("SM016_CLOSE_TIMEOUT");
    await bounded(owned.close(), timeoutMs, "SM016_CLOSE_TIMEOUT");
    const exitTime = deadline - Date.now();
    if (exitTime <= 0) throw new Error("SM016_CLOSE_TIMEOUT");
    await bounded(waitForExit(child), exitTime, "FINAL_ELECTRON_EXIT_TIMEOUT");
    if (child.exitCode !== 0 || child.signalCode !== null)
      throw new Error("FINAL_ELECTRON_EXIT_NOT_CLEAN");
  } catch (error) {
    failure = error;
  }
  app = undefined;
  // Fallback is cleanup only: it never changes a failed shutdown into a pass.
  try {
    await terminateChild(child, childIdentity);
  } catch (error) {
    failure ??= error;
  }
  try {
    await terminateRegisteredObserverGroups();
  } catch (error) {
    failure ??= error;
  }
  try {
    assertHeadlessAudit();
  } catch (error) {
    failure ??= error;
  }
  if (failure) throw failure;
}
async function captureFailure() {
  if (!app || !evidence) return;
  try {
    const page = (
      await bounded(
        app.windows(),
        SCREENSHOT_TIMEOUT_MS,
        "SM016_FAILURE_WINDOW_TIMEOUT",
      )
    )[0];
    if (page) await capture(page, "failure.png");
  } catch {
    /* preserve primary bounded failure */
  }
}

function compileProcessSnapshotHelper(privateRoot) {
  const source = realpathFile(
    snapshotSourcePath,
    "SM016_PROCESS_SNAPSHOT_SOURCE",
  );
  const output = path.join(privateRoot, "sm016-process-snapshot");
  try {
    const { compiler, sdk } = resolveDeveloperTools();
    execFileSync(
      compiler,
      ["-isysroot", sdk, "-std=c11", source, "-o", output, "-lproc"],
      {
        stdio: "pipe",
        timeout: 15_000,
      },
    );
    chmodSync(output, 0o700);
  } catch {
    throw new Error("SM016_PROCESS_SNAPSHOT_COMPILE_FAILED");
  }
  return verifySnapshotHelper({
    path: output,
    sha256: sha256(readFileSync(output)),
    root: privateRoot,
  });
}

function assertPinnedCheckout(repo, expectedHead, packageJson) {
  if (
    git(repo, ["status", "--porcelain"]) !== "" ||
    git(repo, ["rev-parse", "HEAD"]) !== expectedHead ||
    git(repo, ["rev-parse", "--is-inside-work-tree"]) !== "true"
  )
    throw new Error("SM016_REPO_NOT_PINNED_CLEAN");
  const pkg = JSON.parse(readFileSync(packageJson, "utf8"));
  if (typeof pkg.version !== "string" || !pkg.version)
    throw new Error("SM016_PACKAGE_VERSION_MISSING");
}
function completeProfileAdmission(value) {
  value.baseline.profileHashes = profileHashes(value.agentDir);
  admissionComplete = true;
}
async function assertPostflight(value) {
  assertPinnedCheckout(value.repo, value.expectedHead, value.packageJson);
  if (
    sha256(readFileSync(value.mainEntry)) !== value.baseline.mainEntrySha256 ||
    sha256(readFileSync(value.manifest)) !==
      value.baseline.buildManifestSha256 ||
    sha256(readFileSync(value.pi)) !== value.baseline.piEntrySha256 ||
    !isDeepStrictEqual(
      profileHashes(value.agentDir),
      value.baseline.profileHashes,
    )
  )
    throw new Error("SM016_INPUT_MUTATED");
  if (
    (await versionThroughObserver(value.launchEnv)) !== value.expectedPiVersion
  )
    throw new Error("SM016_PI_VERSION_CHANGED");
}
export function assertIsolatedProfile(agentDir, home = os.homedir()) {
  const normal = path.join(realpathSync(home), ".pi", "agent");
  const roots = [normal, ...(existsSync(normal) ? [realpathSync(normal)] : [])];
  if (
    roots.some(
      (root) => agentDir === root || agentDir.startsWith(`${root}${path.sep}`),
    )
  )
    throw new Error("RELEASE_NORMAL_PROFILE_REFUSED");
}
function assertPrivateProfile(agentDir) {
  const stat = statSync(agentDir);
  if (!stat.isDirectory() || (stat.mode & 0o077) !== 0)
    throw new Error("RELEASE_PROFILE_NOT_PRIVATE");
  if (typeof process.getuid === "function" && stat.uid !== process.getuid())
    throw new Error("RELEASE_PROFILE_NOT_OWNED");
}
function assertOutsideRepository(candidate, repo, code) {
  const relative = path.relative(repo, candidate);
  if (
    relative === "" ||
    (!relative.startsWith(`..${path.sep}`) &&
      relative !== ".." &&
      !path.isAbsolute(relative))
  )
    throw new Error(code);
}
export function assertProspectiveOutsideRepository(value, repo, code) {
  const canonicalRepo = realpathSync(repo);
  let ancestor = path.resolve(value);
  const suffix = [];
  // Resolve the nearest existing ancestor before mkdir can follow a symlink
  // into the checkout. `suffix` is then interpreted relative to that canonical
  // ancestor, which also covers a non-existent final evidence directory.
  while (!existsSync(ancestor)) {
    const parent = path.dirname(ancestor);
    if (parent === ancestor) throw new Error(`${code}_INVALID`);
    suffix.unshift(path.basename(ancestor));
    ancestor = parent;
  }
  assertOutsideRepository(
    path.resolve(realpathSync(ancestor), ...suffix),
    canonicalRepo,
    code,
  );
}
export function prepareEvidenceDirectory(value, repo) {
  const code = "SM016_EVIDENCE_INSIDE_REPOSITORY";
  const canonicalRepo = realpathSync(repo);
  assertProspectiveOutsideRepository(value, canonicalRepo, code);
  const evidenceBase = realpathOrCreateDirectory(value, "--evidence");
  // Defend against a changed symlink after the prospective check.
  assertOutsideRepository(evidenceBase, canonicalRepo, code);
  return evidenceBase;
}
function git(repo, gitArgs) {
  return execFileSync("git", ["-C", repo, ...gitArgs], {
    encoding: "utf8",
  }).trim();
}
function realpathDirectory(value, name) {
  const resolved = path.resolve(value);
  if (!existsSync(resolved) || !statSync(resolved).isDirectory())
    throw new Error(`${name}_INVALID`);
  return realpathSync(resolved);
}
function realpathFile(value, name) {
  const resolved = path.resolve(value);
  if (!existsSync(resolved) || !statSync(resolved).isFile())
    throw new Error(`${name}_INVALID`);
  return realpathSync(resolved);
}
function realpathOrCreateDirectory(value, name) {
  const resolved = path.resolve(value);
  mkdirSync(resolved, { recursive: true, mode: 0o700 });
  if (!statSync(resolved).isDirectory()) throw new Error(`${name}_INVALID`);
  return realpathSync(resolved);
}
function remaining(startedAt) {
  const value = FLOW_TIMEOUT_MS - (Date.now() - startedAt);
  if (value <= 0) throw new Error("SM016_FLOW_TIMEOUT");
  return value;
}
function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}
