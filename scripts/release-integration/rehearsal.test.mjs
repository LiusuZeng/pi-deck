import assert from "node:assert/strict";
import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import {
  assertCurrentContracts,
  assertExecutionReport,
  commandFor,
  mapPaths,
  parseArgs,
  selectedPlan,
  validateDiscovery,
  worktreePathsFromPorcelain,
} from "./rehearsal.mjs";

const offline = {
  PATH: process.env.PATH,
  HOME: mkdtempSync(path.join(tmpdir(), "rehearsal-home-")),
  CI: "1",
};

test("maps committed, dirty, and new relevant source paths to fixed risks", () => {
  assert.deepEqual(
    mapPaths([
      "src/main/main.ts",
      "src/main/forkCleanupJournal.test.ts",
      "src/main/pi/fakeRpc/fakeRpcServer.ts",
      "src/renderer/markdown.ts",
    ]),
    {
      risks: ["fake-rpc-timing", "fork-recovery"],
      unmapped: ["src/renderer/markdown.ts"],
    },
  );
});

test("porcelain rename paths include both staged and unstaged endpoints", () => {
  assert.deepEqual(
    worktreePathsFromPorcelain(
      "R  src/main/forkCleanupJournal.ts\0src/main/renamed.ts\0 R src/main/main.ts\0src/main/main-renamed.ts\0",
    ),
    [
      "src/main/forkCleanupJournal.ts",
      "src/main/main-renamed.ts",
      "src/main/main.ts",
      "src/main/renamed.ts",
    ],
  );
});

test("fork recovery selects the whole journal file and crash, bulk, and normal-fork E2E neighbors", () => {
  const plan = selectedPlan({
    changed: ["src/main/forkCleanupJournal.test.ts"],
    explicitRisks: [],
  });
  assert.equal(plan.tests.length, 2);
  assert.equal(plan.tests[0].titles.length, 12);
  assert.deepEqual(plan.tests[1].titles, [
    "bulk deletion reports exact removals and releases only deleted saved-session owners",
    "project and workspace bulk delete retain recovered fork-cleanup source and target",
    "fork crash phases retain source-only/target reservations through restart",
    "normal fork success clears its durable reservation after registration commit",
  ]);
  assertCurrentContracts(plan.tests);
});

test("actual Vitest and Playwright machine-readable discovery returns exactly every risk's selected identities", () => {
  const plan = selectedPlan({
    changed: ["src/main/forkCleanupJournal.ts"],
    explicitRisks: ["auth-repair", "fake-rpc-timing", "work-discovery"],
  });
  const identities = validateDiscovery(plan.tests, offline);
  assert.equal(identities.length, 21);
  assert.ok(
    identities.includes(
      "src/renderer/App.activityDiscovery.test.tsx :: App Work discovery ownership > keeps initial discovery pending, ignores an obsolete completion, and settles the newer workspace scan",
    ),
  );
  assert.ok(
    identities.includes(
      "e2e/pi-deck.e2e.ts :: fork crash phases retain source-only/target reservations through restart",
    ),
  );
});

test("selectors use title patterns but Playwright discovery, rather than an anchored bare title, is authoritative", () => {
  const item = selectedPlan({
    changed: ["src/main/forkCleanupJournal.ts"],
    explicitRisks: [],
  }).tests[1];
  const [, args] = commandFor(item, "list");
  assert.equal(args.includes("--grep"), true);
  assert.equal(args.includes("--list"), true);
  assert.equal(args.includes("--reporter=json"), true);
  assert.equal(
    args.some((arg) => arg.startsWith("^") && arg.endsWith("$")),
    false,
  );
});

test("strict arguments reject implicit, option-like, duplicate, and relative inputs", () => {
  for (const argv of [
    ["plan", "--base", "a"],
    ["plan", "--base", "-bad", "--candidate", "b"],
    ["plan", "--base", "a", "--candidate", "b", "--risk", "everything"],
    ["plan", "--base", "a", "--base", "b", "--candidate", "c"],
    ["plan", "--base", "a", "--candidate", "b", "--evidence", "results"],
  ])
    assert.throws(() => parseArgs(argv));
});

test("execution evidence checks actual Vitest report identities and selected passing cases", () => {
  const item = selectedPlan({
    changed: ["src/main/forkCleanupJournal.ts"],
    explicitRisks: [],
  }).tests[0];
  const report = path.join(
    mkdtempSync(path.join(tmpdir(), "rehearsal-vitest-")),
    "report.json",
  );
  const [command, args] = commandFor(item, "run", report);
  const result = spawnSync(command, args, {
    env: offline,
    cwd: path.resolve(fileURLToPath(new URL("../..", import.meta.url))),
    encoding: "utf8",
    timeout: 45_000,
  });
  assert.equal(result.status, 0, result.stderr);
  const text = readFileSync(report, "utf8");
  assert.equal(assertExecutionReport(item, text).length, 12);
  for (const mutate of [
    (r) => {
      r.testResults = [];
    },
    (r) => {
      r.success = false;
    },
    (r) => {
      r.testResults[0].assertionResults.pop();
    },
    (r) => {
      r.testResults[0].assertionResults[0].status = "pending";
    },
    (r) => {
      r.testResults[0].assertionResults[0].fullName = "wrong identity";
    },
    (r) => {
      r.testResults[0].assertionResults.push(
        r.testResults[0].assertionResults[0],
      );
    },
  ]) {
    const broken = JSON.parse(text);
    mutate(broken);
    assert.throws(() => assertExecutionReport(item, JSON.stringify(broken)));
  }
  assert.throws(
    () => assertExecutionReport(item, "not json"),
    /report was invalid/,
  );
});

test("actual nested Vitest selection permits only unselected skipped siblings", () => {
  const item = selectedPlan({ changed: [], explicitRisks: ["work-discovery"] })
    .tests[0];
  const report = path.join(
    mkdtempSync(path.join(tmpdir(), "rehearsal-nested-vitest-")),
    "report.json",
  );
  const [command, args] = commandFor(item, "run", report);
  const result = spawnSync(command, args, {
    env: offline,
    cwd: path.resolve(fileURLToPath(new URL("../..", import.meta.url))),
    encoding: "utf8",
    timeout: 45_000,
  });
  assert.equal(result.status, 0, result.stderr);
  const text = readFileSync(report, "utf8");
  assert.equal(assertExecutionReport(item, text).length, 1);
  const data = JSON.parse(text);
  const cases = data.testResults[0].assertionResults;
  const selected = cases.find((entry) => entry.title === item.sourceTitles[0]);
  const sibling = cases.find((entry) => entry !== selected);
  assert.equal(selected.status, "passed");
  assert.equal(sibling.status, "skipped");
  sibling.status = "passed";
  assert.throws(
    () => assertExecutionReport(item, JSON.stringify(data)),
    /unexpected executed Vitest identity/,
  );
  sibling.status = "skipped";
  selected.status = "skipped";
  assert.throws(
    () => assertExecutionReport(item, JSON.stringify(data)),
    /selected Vitest case did not pass/,
  );
});

test("actual browser-free Playwright execution report passes; empty, failed, skipped, retried and mismatched evidence fails", () => {
  const root = path.resolve(fileURLToPath(new URL("../..", import.meta.url)));
  const fixture = realpathSync(
    mkdtempSync(path.join(tmpdir(), "rehearsal-playwright-")),
  );
  const module = pathToFileURL(
    path.join(root, "node_modules/@playwright/test/index.mjs"),
  ).href;
  writeFileSync(
    path.join(fixture, "contract.spec.mjs"),
    `import {test} from ${JSON.stringify(module)}; test('report contract', () => {});\n`,
  );
  const config = path.join(fixture, "playwright.config.mjs");
  writeFileSync(
    config,
    `export default {testDir:${JSON.stringify(fixture)},testMatch:'contract.spec.mjs',workers:1,retries:0,reporter:'json',outputDir:${JSON.stringify(path.join(fixture, "results"))}};\n`,
  );
  const result = spawnSync(
    process.execPath,
    [
      path.join(root, "node_modules/@playwright/test/cli.js"),
      "test",
      "-c",
      config,
    ],
    { env: offline, cwd: fixture, encoding: "utf8", timeout: 45_000 },
  );
  assert.equal(result.status, 0, result.stderr);
  const item = {
    kind: "playwright",
    file: "e2e/contract.spec.mjs",
    titles: ["report contract"],
  };
  assert.deepEqual(assertExecutionReport(item, result.stdout), [
    "e2e/contract.spec.mjs :: report contract",
  ]);
  for (const mutate of [
    (r) => {
      r.suites = [];
    },
    (r) => {
      r.stats.unexpected = 1;
    },
    (r) => {
      r.stats.skipped = 1;
    },
    (r) => {
      r.suites[0].specs[0].file = "wrong.spec.mjs";
    },
    (r) => {
      r.suites[0].specs[0].tests[0].results[0].retry = 1;
    },
    (r) => {
      r.suites[0].specs[0].tests[0].results[0].status = "skipped";
    },
    (r) => {
      r.suites[0].specs.push(r.suites[0].specs[0]);
    },
  ]) {
    const broken = JSON.parse(result.stdout);
    mutate(broken);
    assert.throws(() => assertExecutionReport(item, JSON.stringify(broken)));
  }
});

test("empty plans fail closed", () => {
  assert.throws(() => assertCurrentContracts([]), /zero selected tests/);
  assert.equal(readdirSync(offline.HOME).length, 0);
});
