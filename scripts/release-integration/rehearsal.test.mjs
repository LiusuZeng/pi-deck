import assert from "node:assert/strict";
import { mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import {
  assertCurrentContracts,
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

test("actual Vitest and Playwright machine-readable discovery returns exactly every selected identity", () => {
  const plan = selectedPlan({
    changed: ["src/main/forkCleanupJournal.ts"],
    explicitRisks: [],
  });
  const identities = validateDiscovery(plan.tests, offline);
  assert.equal(identities.length, 16);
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

test("empty plans fail closed", () => {
  assert.throws(() => assertCurrentContracts([]), /zero selected tests/);
  assert.equal(readdirSync(offline.HOME).length, 0);
});
