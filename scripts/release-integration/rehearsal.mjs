#!/usr/bin/env node
/** Provider-free, diagnostic-only focused regression rehearsal. */
import { createHash } from "node:crypto";
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { prepareEvidenceDirectory } from "../release-acceptance/evidence-directory.mjs";
import { createProviderFreeEnvironment } from "../release-acceptance/provider-free-environment.mjs";

const ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);
const JOURNAL_TITLES = Object.freeze([
  "failed fork cleanup remains blocked through restart until both stores persist removal",
  "restart removes stale target refs without releasing the durable target block",
  "workspace target accounting exposes only current reservations in that workspace",
  "persistent reserve failure remains process-blocked until cleanup succeeds",
  "source reservations remain blocked through a journal restart",
  "source-only reservation survives crash/restart until a durable child exit proof",
  "spawn identity promotion atomically replaces source-only recovery with target cleanup",
  "promotion write failures retain source and ephemeral target, then restart discovery blocks and safely cleans the unique child",
  "restart recovery blocks every plausible child and never claims an ambiguous fork",
  "confirmed child exit releases a known source-only reservation",
  "confirmed-exit retry retains a target moved outside its reserved workspace",
  "confirmed-exit retry retains project compensation without its project store",
]);
const FORK_E2E_TITLES = Object.freeze([
  "bulk deletion reports exact removals and releases only deleted saved-session owners",
  "project and workspace bulk delete retain recovered fork-cleanup source and target",
  "fork crash phases retain source-only/target reservations through restart",
  "normal fork success clears its durable reservation after registration commit",
]);
const RISKS = Object.freeze({
  "work-discovery": {
    paths: [
      "src/renderer/App.tsx",
      "src/renderer/App.activityDiscovery.test.tsx",
    ],
    tests: [
      {
        kind: "vitest",
        file: "src/renderer/App.activityDiscovery.test.tsx",
        titles: [
          "App Work discovery ownership > keeps initial discovery pending, ignores an obsolete completion, and settles the newer workspace scan",
        ],
        sourceTitles: [
          "keeps initial discovery pending, ignores an obsolete completion, and settles the newer workspace scan",
        ],
      },
    ],
  },
  "auth-repair": {
    paths: [
      "src/renderer/openaiCodexAuth.ts",
      "src/renderer/activityInbox.ts",
      "src/renderer/App.tsx",
      "e2e/pi-deck.e2e.ts",
    ],
    tests: [
      {
        kind: "playwright",
        file: "e2e/pi-deck.e2e.ts",
        titles: [
          "OpenAI Codex auth repair stays pending across relaunch until an explicit prompt succeeds",
        ],
      },
    ],
  },
  "fork-recovery": {
    paths: [
      "src/main/main.ts",
      "src/main/forkCleanupJournal.ts",
      "src/main/forkCleanupJournal.test.ts",
      "src/main/projects/projectStore.ts",
      "src/main/workspaces/workspaceStore.ts",
      "e2e/pi-deck.e2e.ts",
    ],
    tests: [
      {
        kind: "vitest",
        file: "src/main/forkCleanupJournal.test.ts",
        titles: JOURNAL_TITLES,
      },
      {
        kind: "playwright",
        file: "e2e/pi-deck.e2e.ts",
        titles: FORK_E2E_TITLES,
      },
    ],
  },
  "fake-rpc-timing": {
    paths: [
      "src/main/pi/fakeRpc/fakeRpcServer.ts",
      "src/main/pi/jsonlClient.ts",
      "src/test/fakeRpcHarness.ts",
      "src/main/pi/fakeRpcFixtures.test.ts",
      "src/main/pi/jsonlClient.test.ts",
    ],
    tests: [
      {
        kind: "vitest",
        file: "src/main/pi/fakeRpcFixtures.test.ts",
        titles: [
          "fake RPC generic state barrier latches enabled requests until explicit release (observer)",
        ],
        sourceTitles: [
          "fake RPC generic state barrier latches enabled requests until explicit release (%s)",
        ],
      },
      {
        kind: "vitest",
        file: "src/main/pi/jsonlClient.test.ts",
        titles: [
          "fake RPC can record a prompt and delay its success response past the client timeout",
          "fake RPC releases a timed-out prompt response when fs.watch misses its notification",
        ],
      },
    ],
  },
});
const fail = (message) => {
  throw new Error(message);
};
const sha = (value) => createHash("sha256").update(value).digest("hex");
function git(args) {
  const result = spawnSync("git", args, { cwd: ROOT, encoding: "utf8" });
  if (result.status !== 0)
    fail(`git ${args.join(" ")} failed: ${result.stderr.trim()}`);
  return result.stdout;
}
function safeWrite(file, value) {
  writeFileSync(file, value, { mode: 0o600 });
  chmodSync(file, 0o600);
}
function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
function titlePattern(titles) {
  return `(?:${titles.map(escapeRegex).join("|")})`;
}
function commandResult(command, env) {
  const [file, args] = command;
  const started = Date.now();
  const result = spawnSync(file, args, {
    cwd: ROOT,
    env,
    encoding: "utf8",
    maxBuffer: 20 * 1024 * 1024,
  });
  return {
    command: [file, ...args],
    status: result.status,
    signal: result.signal,
    spawnError: result.error?.message,
    elapsedMs: Date.now() - started,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
  };
}
function assertResult(result, label) {
  if (result.spawnError || result.status !== 0)
    fail(
      `${label} failed (${result.spawnError ?? result.status ?? result.signal})`,
    );
}
function relativeFile(value) {
  return path.relative(ROOT, value).split(path.sep).join("/");
}
export function worktreePathsFromPorcelain(output) {
  const fields = output.split("\0");
  const paths = [];
  for (let i = 0; i < fields.length - 1; i += 1) {
    const entry = fields[i];
    const status = entry.slice(0, 2);
    paths.push(entry.slice(3));
    if (status.includes("R") || status.includes("C")) paths.push(fields[++i]);
  }
  return [...new Set(paths.filter(Boolean))].sort();
}
function changedWorktreePaths() {
  return worktreePathsFromPorcelain(
    git(["status", "--porcelain=v1", "-z", "--untracked-files=all"]),
  );
}
function relevantIdentity() {
  const relevant = new Set(
    Object.values(RISKS).flatMap((risk) => [
      ...risk.paths,
      ...risk.tests.map((test) => test.file),
    ]),
  );
  const state = [...relevant].sort().map((file) => {
    const absolute = path.join(ROOT, file);
    return [file, existsSync(absolute) ? sha(readFileSync(absolute)) : null];
  });
  return {
    head: git(["rev-parse", "HEAD"]).trim(),
    tree: git(["rev-parse", "HEAD^{tree}"]).trim(),
    trackedDirty: sha(git(["diff", "--binary", "HEAD"])),
    worktreePaths: changedWorktreePaths(),
    relevantFiles: state,
  };
}

export function parseArgs(argv) {
  const parsed = { command: argv[0], risks: [] };
  if (!parsed.command || !["plan", "list", "execute"].includes(parsed.command))
    fail(
      "usage: rehearsal.mjs <plan|list|execute> --base <ref> --candidate <ref> [--risk <name>] [--evidence <absolute-dir>]",
    );
  for (let i = 1; i < argv.length; i += 1) {
    const flag = argv[i];
    const value = argv[++i];
    if (
      !value ||
      value.startsWith("-") ||
      !["--base", "--candidate", "--risk", "--evidence"].includes(flag)
    )
      fail(`unknown or incomplete argument: ${flag}`);
    if (flag === "--risk") parsed.risks.push(value);
    else if (parsed[flag.slice(2)] !== undefined) fail(`duplicate ${flag}`);
    else parsed[flag.slice(2)] = value;
  }
  if (!parsed.base || !parsed.candidate)
    fail("--base and --candidate are required explicit refs");
  if (parsed.evidence && !path.isAbsolute(parsed.evidence))
    fail("--evidence must be an absolute path outside the source checkout");
  for (const risk of parsed.risks)
    if (!RISKS[risk]) fail(`unknown risk: ${risk}`);
  return parsed;
}
export function mapPaths(paths) {
  const selected = new Set();
  const unmapped = [];
  for (const changed of paths) {
    const matches = Object.entries(RISKS).filter(([, risk]) =>
      risk.paths.includes(changed),
    );
    if (!matches.length) unmapped.push(changed);
    else matches.forEach(([name]) => selected.add(name));
  }
  return { risks: [...selected].sort(), unmapped: unmapped.sort() };
}
export function selectedPlan({ changed, explicitRisks }) {
  const mapped = mapPaths(changed);
  const risks = [...new Set([...mapped.risks, ...explicitRisks])].sort();
  return {
    ...mapped,
    risks,
    tests: risks.flatMap((risk) =>
      RISKS[risk].tests.map((test) => ({ risk, ...test })),
    ),
  };
}
export function assertCurrentContracts(tests, root = ROOT) {
  if (!tests.length) fail("zero selected tests: refusing hidden success");
  for (const test of tests) {
    const source = path.join(root, test.file);
    const titles = test.sourceTitles ?? test.titles;
    for (const title of titles) {
      const count = existsSync(source)
        ? readFileSync(source, "utf8").split(JSON.stringify(title)).length - 1
        : 0;
      if (count !== 1)
        fail(
          `current test contract missing or ambiguous: ${test.file} :: ${title}`,
        );
    }
  }
}
export function commandFor(test, mode = "run", report) {
  if (test.kind === "vitest") {
    const args = [
      path.join(ROOT, "node_modules", "vitest", "vitest.mjs"),
      mode === "list" ? "list" : "run",
      test.file,
      "-t",
      // Vitest discovery separates suite names with " > "; -t uses spaces.
      `^${titlePattern(test.titles.map((title) => title.replaceAll(" > ", " ")))}$`,
    ];
    if (mode === "list") args.push("--json");
    else args.push("--reporter=json", `--outputFile=${report}`);
    return [process.execPath, args];
  }
  const args = [
    path.join(ROOT, "node_modules", "@playwright", "test", "cli.js"),
    "test",
    "-c",
    "e2e/playwright.config.ts",
    test.file,
    "--grep",
    titlePattern(test.titles),
  ];
  if (mode === "list") args.push("--list", "--reporter=json");
  else args.push("--reporter=json");
  return [process.execPath, args];
}
function discoveryTitles(test, result) {
  try {
    if (test.kind === "vitest")
      return JSON.parse(result.stdout).map(
        (item) => `${relativeFile(item.file)} :: ${item.name}`,
      );
    const data = JSON.parse(result.stdout);
    return data.suites.flatMap((suite) =>
      suite.specs.map(
        (spec) =>
          `${path.join("e2e", suite.file).replaceAll("\\", "/")} :: ${spec.title}`,
      ),
    );
  } catch {
    fail(`machine-readable ${test.kind} discovery report was invalid`);
  }
}
function assertDiscovery(test, result) {
  assertResult(result, "selector discovery");
  const actual = discoveryTitles(test, result).sort();
  const expected = test.titles
    .map((title) => `${test.file} :: ${title}`)
    .sort();
  if (JSON.stringify(actual) !== JSON.stringify(expected))
    fail(
      `selector discovery did not return exactly expected identities for ${test.file}`,
    );
  return actual;
}
export function validateDiscovery(tests, env) {
  return tests.flatMap((test) =>
    assertDiscovery(test, commandResult(commandFor(test, "list"), env)),
  );
}
export function assertExecutionReport(test, text) {
  let report;
  try {
    report = JSON.parse(text);
  } catch {
    fail(`machine-readable ${test.kind} execution report was invalid`);
  }
  const expected = test.titles
    .map((title) => `${test.file} :: ${title}`)
    .sort();
  if (!expected.length) fail("execution report has no expected identities");
  const actual = [];
  if (test.kind === "vitest") {
    if (
      report.success !== true ||
      report.numFailedTests !== 0 ||
      report.numFailedTestSuites !== 0 ||
      report.numPassedTests !== expected.length ||
      !Array.isArray(report.testResults) ||
      report.testResults.length !== 1
    )
      fail("Vitest execution report is incomplete or failed");
    for (const suite of report.testResults) {
      if (
        relativeFile(suite.name) !== test.file ||
        suite.status !== "passed" ||
        !Array.isArray(suite.assertionResults)
      )
        fail("Vitest execution suite identity/status mismatch");
      for (const result of suite.assertionResults) {
        const titleParts = [...result.ancestorTitles, result.title];
        if (result.fullName !== titleParts.join(" "))
          fail("inconsistent Vitest execution identity");
        const identity = `${test.file} :: ${titleParts.join(" > ")}`;
        if (!expected.includes(identity)) {
          // -t leaves unselected cases in the JSON report; none may execute.
          if (!["skipped", "pending", "todo"].includes(result.status))
            fail("unexpected executed Vitest identity");
          continue;
        }
        if (
          result.status !== "passed" ||
          !Array.isArray(result.failureMessages) ||
          result.failureMessages.length
        )
          fail("selected Vitest case did not pass");
        actual.push(identity);
      }
    }
  } else {
    if (
      !Array.isArray(report.errors) ||
      report.errors.length ||
      report.stats?.expected !== expected.length ||
      report.stats.unexpected !== 0 ||
      report.stats.flaky !== 0 ||
      report.stats.skipped !== 0 ||
      !Array.isArray(report.suites)
    )
      fail("Playwright execution report is incomplete or failed");
    const visit = (suites) => {
      for (const suite of suites) {
        if (!Array.isArray(suite.specs))
          fail("Playwright execution suite is malformed");
        for (const spec of suite.specs) {
          const file = path.posix.join("e2e", spec.file.replaceAll("\\", "/"));
          if (
            spec.ok !== true ||
            !Array.isArray(spec.tests) ||
            spec.tests.length !== 1
          )
            fail("Playwright execution specification is incomplete");
          const testResult = spec.tests[0];
          const results = testResult.results;
          if (
            testResult.expectedStatus !== "passed" ||
            testResult.status !== "expected" ||
            !Array.isArray(results) ||
            results.length !== 1 ||
            results[0].status !== "passed" ||
            results[0].retry !== 0 ||
            !Array.isArray(results[0].errors) ||
            results[0].errors.length
          )
            fail("selected Playwright case did not pass exactly once");
          actual.push(`${file} :: ${spec.title}`);
        }
        if (suite.suites) visit(suite.suites);
      }
    };
    visit(report.suites);
  }
  if (JSON.stringify(actual.sort()) !== JSON.stringify(expected))
    fail(
      `execution report did not return exactly expected identities for ${test.file}`,
    );
  return actual;
}
function recordCommand(record, evidence, label, result) {
  const number = String(record.commands.length + 1).padStart(2, "0");
  const receipt = {
    label,
    command: result.command,
    status: result.status,
    signal: result.signal,
    spawnError: result.spawnError,
    elapsedMs: result.elapsedMs,
    log: `command-${number}-${label}.log`,
  };
  safeWrite(
    path.join(evidence, receipt.log),
    `${result.stdout}${result.stderr}`,
  );
  record.commands.push(receipt);
  safeWrite(
    path.join(evidence, "record.json"),
    JSON.stringify(record, null, 2),
  );
  return receipt;
}
function providerFree(evidence) {
  const privateRoot = path.join(evidence, "private");
  const fixture = createProviderFreeEnvironment({
    evidence,
    privateRoot,
    controlFile: path.join(privateRoot, "unused-control"),
    auditFile: path.join(privateRoot, "unused-audit"),
    headlessAuditFile: path.join(privateRoot, "unused-headless-audit"),
  });
  const env = {
    ...fixture.env,
    CI: "1",
    npm_config_userconfig: path.join(privateRoot, "empty-npmrc"),
  };
  for (const key of Object.keys(env))
    if (key.startsWith("PD_ACCEPT_")) delete env[key];
  return env;
}
function npmCommand(...args) {
  const npm = path.resolve(
    path.dirname(process.execPath),
    "../lib/node_modules/npm/bin/npm-cli.js",
  );
  if (!existsSync(npm)) fail(`npm CLI adjacent to Node is unavailable: ${npm}`);
  return [process.execPath, [npm, ...args]];
}
export function prepare(options) {
  const base = git([
    "rev-parse",
    "--verify",
    "--end-of-options",
    `${options.base}^{commit}`,
  ]).trim();
  const candidate = git([
    "rev-parse",
    "--verify",
    "--end-of-options",
    `${options.candidate}^{commit}`,
  ]).trim();
  const before = relevantIdentity();
  const commitPaths = git([
    "diff",
    "--no-renames",
    "--name-only",
    "--end-of-options",
    `${base}...${candidate}`,
  ])
    .split("\n")
    .filter(Boolean);
  const plan = selectedPlan({
    changed: [...new Set([...commitPaths, ...before.worktreePaths])],
    explicitRisks: options.risks,
  });
  assertCurrentContracts(plan.tests);
  return { plan, identity: { base, candidate, ...before } };
}
function assertUnchanged(identity) {
  if (
    JSON.stringify(relevantIdentity()) !==
    JSON.stringify({
      head: identity.head,
      tree: identity.tree,
      trackedDirty: identity.trackedDirty,
      worktreePaths: identity.worktreePaths,
      relevantFiles: identity.relevantFiles,
    })
  )
    fail(
      "HEAD/tree or relevant tracked, dirty, or untracked source inputs changed during rehearsal",
    );
}
export function execute(
  prepared,
  evidenceBase,
  { discoveryOnly = false } = {},
) {
  if (prepared.identity.candidate !== prepared.identity.head)
    fail(
      "execute requires --candidate to resolve to current HEAD; it will not run another ref",
    );
  const evidence = prepareEvidenceDirectory(
    evidenceBase ??
      path.join(process.env.TMPDIR || "/tmp", "pi-deck-release-integration"),
    ROOT,
  );
  const env = providerFree(evidence);
  const record = {
    kind: "diagnostic-pre-freeze-rehearsal-not-release-evidence",
    source: prepared.identity,
    plan: prepared.plan,
    mode: discoveryOnly ? "list" : "execute",
    startedAt: new Date().toISOString(),
    commands: [],
  };
  safeWrite(
    path.join(evidence, "record.json"),
    JSON.stringify(record, null, 2),
  );
  try {
    record.discovery = [];
    for (const test of prepared.plan.tests) {
      assertUnchanged(prepared.identity);
      const label = `discovery-${test.kind}-${sha(`${test.file}:${test.titles.join("|")}`).slice(0, 12)}`;
      const result = commandResult(commandFor(test, "list"), env);
      const receipt = recordCommand(record, evidence, label, result);
      receipt.report = `${label}.json`;
      safeWrite(path.join(evidence, receipt.report), result.stdout);
      record.discovery.push(...assertDiscovery(test, result));
      safeWrite(
        path.join(evidence, "record.json"),
        JSON.stringify(record, null, 2),
      );
      assertUnchanged(prepared.identity);
    }
    if (
      !discoveryOnly &&
      prepared.plan.tests.some((test) => test.kind === "playwright")
    )
      for (const [label, command] of [
        ["build", npmCommand("run", "build")],
        ["check-built", npmCommand("run", "check:built")],
      ]) {
        const result = commandResult(command, env);
        recordCommand(record, evidence, label, result);
        assertResult(result, label);
        assertUnchanged(prepared.identity);
      }
    for (const test of discoveryOnly ? [] : prepared.plan.tests) {
      assertUnchanged(prepared.identity);
      const label = `${test.kind}-${sha(`${test.file}:${test.titles.join("|")}`).slice(0, 12)}`;
      const report = path.join(evidence, `${label}.json`);
      const result = commandResult(commandFor(test, "run", report), env);
      const receipt = recordCommand(record, evidence, label, result);
      if (test.kind === "playwright") safeWrite(report, result.stdout);
      receipt.report = path.basename(report);
      safeWrite(
        path.join(evidence, "record.json"),
        JSON.stringify(record, null, 2),
      );
      assertResult(result, label);
      receipt.executed = assertExecutionReport(
        test,
        readFileSync(report, "utf8"),
      );
      assertUnchanged(prepared.identity);
    }
    record.outcome = discoveryOnly ? "discovery-passed" : "passed";
  } catch (error) {
    record.outcome = "failed";
    record.failure = error.message;
    record.finishedAt = new Date().toISOString();
    safeWrite(
      path.join(evidence, "record.json"),
      JSON.stringify(record, null, 2),
    );
    console.error(`failed diagnostic evidence preserved at ${evidence}`);
    throw error;
  }
  record.finishedAt = new Date().toISOString();
  safeWrite(
    path.join(evidence, "record.json"),
    JSON.stringify(record, null, 2),
  );
  console.log(`diagnostic result preserved at ${evidence}`);
}
function main() {
  const options = parseArgs(process.argv.slice(2));
  const prepared = prepare(options);
  console.log(
    "Diagnostic rehearsal only: not release evidence and not comprehensive coverage.",
  );
  console.log(
    `base=${prepared.identity.base} candidate=${prepared.identity.candidate} head=${prepared.identity.head} tree=${prepared.identity.tree}`,
  );
  console.log(`risks=${prepared.plan.risks.join(",") || "(none)"}`);
  for (const test of prepared.plan.tests)
    console.log(
      `${test.risk}: ${test.kind} ${test.file} :: ${test.titles.join(" | ")}`,
    );
  console.log(`unmapped=${prepared.plan.unmapped.join(",") || "(none)"}`);
  if (["list", "execute"].includes(options.command))
    execute(prepared, options.evidence, {
      discoveryOnly: options.command === "list",
    });
}
if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  try {
    main();
  } catch (error) {
    console.error(`release-integration rehearsal: ${error.message}`);
    process.exitCode = 1;
  }
}
