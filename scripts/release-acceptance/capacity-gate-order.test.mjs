import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { build } = require("esbuild");

const here = dirname(fileURLToPath(import.meta.url));
const harnessPath = join(here, "parallel-live-harness.mjs");
const productionSource = join(
  here,
  "../../src/main/multitask/taskSessionOrchestrator.ts",
);
const compiledDir = await mkdtemp(join(tmpdir(), "capacity-gate-order-build-"));
const compiled = join(compiledDir, "task-session-orchestrator.mjs");
try {
  await build({
    entryPoints: [productionSource],
    outfile: compiled,
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node22",
    logLevel: "silent",
  });
} catch (error) {
  await rm(compiledDir, { recursive: true, force: true });
  throw error;
}
const { TaskSessionOrchestrator } = await import(pathToFileURL(compiled).href);

test.after(() => rm(compiledDir, { recursive: true, force: true }));

const turn = () => new Promise((resolve) => setImmediate(resolve));
const deferred = () => {
  let resolve;
  const promise = new Promise((next) => {
    resolve = next;
  });
  return { promise, resolve };
};
const capacityShape = (state) => ({
  count: state.tasks.length,
  active: state.activeCount,
  queued: state.tasks.filter((task) => task.lifecycle === "queued").length,
});
const isCapacityShape = (state) => {
  const shape = capacityShape(state);
  return shape.count === 12 && shape.active === 10 && shape.queued === 2;
};
const isStartingAndQueued = (state) =>
  state.tasks.some((task) => task.lifecycle === "starting") &&
  state.tasks.some((task) => task.lifecycle === "queued");
const resolveWithinTurns = async (promise, label, maxTurns = 1000) => {
  let settled = false;
  let value;
  let failure;
  promise.then(
    (result) => {
      settled = true;
      value = result;
    },
    (error) => {
      settled = true;
      failure = error;
    },
  );
  for (let index = 0; index < maxTurns && !settled; index++) await turn();
  assert.equal(
    settled,
    true,
    `${label} did not settle within ${maxTurns} event-loop turns`,
  );
  if (failure) throw failure;
  return value;
};
const waitFor = async (predicate, label, maxTurns = 1000) => {
  for (let index = 0; index < maxTurns; index++) {
    if (predicate()) return;
    await turn();
  }
  assert.fail(`${label} did not occur within ${maxTurns} event-loop turns`);
};

function createCapacityScenario() {
  const firstPrompt = deferred();
  const startingAndQueued = deferred();
  const capacityReached = deferred();
  const toolReached = deferred();
  const launches = [];
  const sequence = [];
  let firstCreateWorkerEntered = false;
  let firstPromptReleased = false;
  const tasks = Array.from({ length: 12 }, (_, index) => ({
    generatedName: `task ${index + 1}`,
    brief: `brief ${index + 1}`,
  }));
  const orchestrator = new TaskSessionOrchestrator({
    plan: () => ({
      contextSummary: "provider-free capacity regression",
      tasks,
    }),
    resolveWorkerSettings: ({ parentSettings, promptSettings }) => ({
      ...parentSettings,
      ...promptSettings,
    }),
    // This is the provider-free serialized startup model: the first
    // createWorker promise represents main.ts awaiting worker.prompt(). The
    // production TaskSessionOrchestrator itself is compiled and executed.
    createWorker: async (launch) => {
      launches.push(launch);
      if (launch.taskNumber === 1) {
        firstCreateWorkerEntered = true;
        await firstPrompt.promise;
      }
      launch.callbacks.telemetry({ phase: "tool" });
      return { close: () => undefined };
    },
    hasGlobalCapacity: () => true,
    synthesize: () => undefined,
    hasSynthesisDelivery: () => false,
    onState: (_parentId, state) => {
      if (isStartingAndQueued(state)) startingAndQueued.resolve(state);
      if (isCapacityShape(state)) {
        sequence.push("capacity");
        capacityReached.resolve(state);
      }
      if (
        state.tasks.filter(
          (task) => task.lifecycle === "running" && task.phase === "tool",
        ).length === 10
      )
        toolReached.resolve(state);
    },
    activeLimit: 10,
  });
  orchestrator.addParent("parent", { mode: "parallel" });
  return {
    orchestrator,
    launches,
    sequence,
    startingAndQueued,
    capacityReached,
    toolReached,
    firstCreateWorkerEntered: () => firstCreateWorkerEntered,
    firstPromptReleased: () => firstPromptReleased,
    releaseFirstPrompt() {
      if (firstPromptReleased) return;
      firstPromptReleased = true;
      sequence.push("release");
      firstPrompt.resolve();
    },
  };
}

function assertHarnessOrder() {
  const source = readFileSync(harnessPath, "utf8");
  // Formatting is deliberately irrelevant; this binds semantic ordering only.
  const compact = (value) =>
    value
      .replace(/\s+/g, " ")
      .replaceAll('"', "'")
      .replace(/\s*([().])\s*/g, "$1")
      .replace(/\s*\.\s*/g, ".")
      .replace(/,\s*([}\]])/g, "$1")
      .replaceAll(",)", ")");
  const normalizedSource = compact(source);
  const locate = (needle) => {
    const index = normalizedSource.indexOf(compact(needle));
    assert.notEqual(index, -1, `capacity harness marker missing: ${needle}`);
    return index;
  };
  const planningArchive = locate("await blockArchive('planning');");
  const deadline = locate("const capacityDeadline = Date.now() + 120_000;");
  const firstInput = locate(
    "await expect.poll(() => inputRows('capacity').length, { timeout: capacityTimeout() }).toBeGreaterThan(0);",
  );
  const heldState = locate(
    "const heldCapacityState = await state(parent.runtimeId);",
  );
  const heldStarting = locate(
    "assert(heldCapacityState.tasks.some((t) => t.lifecycle === 'starting'));",
  );
  const heldQueued = locate(
    "assert(heldCapacityState.tasks.some((t) => t.lifecycle === 'queued'));",
  );
  const archive = locate("await blockArchive('starting-and-queued');");
  const startingAfterArchive = locate(
    "assert((await state(parent.runtimeId)).tasks.some((t) => t.lifecycle === 'starting'));",
  );
  const release = locate("capacity.release();");
  const capacity = locate(".toEqual({ count: 12,");
  const tool = locate(".toBe(10);");
  assert(planningArchive < deadline);
  assert(deadline < firstInput);
  assert(
    normalizedSource.includes(
      compact(
        "const remaining = capacityDeadline - Date.now(); assert(remaining > 0, 'capacity startup deadline exceeded'); return remaining;",
      ),
    ),
  );
  assert(firstInput < heldState);
  assert(heldState < heldStarting);
  assert(heldStarting < heldQueued);
  assert(heldQueued < archive);
  assert(archive < startingAfterArchive);
  assert(startingAfterArchive < release);
  assert(
    release < capacity,
    "the held first prompt must be released before the capacity predicate",
  );
  assert(capacity < tool);
}

test("old hold-before-capacity ordering deadlocks the actual production orchestrator", async () => {
  const scenario = createCapacityScenario();
  const submit = scenario.orchestrator.submit(
    "parent",
    "twelve independent tasks",
  );
  // The old ordering waits for 12/10/2 before it releases the first prompt.
  const oldOrdering = scenario.capacityReached.promise.then(() =>
    scenario.releaseFirstPrompt(),
  );
  let oldOrderingSettled = false;
  oldOrdering.then(() => {
    oldOrderingSettled = true;
  });
  await submit;
  await waitFor(
    () => scenario.firstCreateWorkerEntered(),
    "first createWorker startup",
  );
  await resolveWithinTurns(
    scenario.startingAndQueued.promise,
    "starting-and-queued witness",
  );
  await turn();
  assert.equal(scenario.firstPromptReleased(), false);
  assert.equal(oldOrderingSettled, false);
  assert.deepEqual(capacityShape(scenario.orchestrator.state("parent")), {
    count: 12,
    active: 1,
    queued: 11,
  });
  assert.equal(scenario.launches.length, 1);
  // Break the deliberately deadlocked old flow only for deterministic cleanup.
  scenario.releaseFirstPrompt();
  await resolveWithinTurns(
    scenario.capacityReached.promise,
    "capacity after deadlock cleanup",
  );
  await resolveWithinTurns(oldOrdering, "old ordering cleanup");
});

test("fixed harness ordering releases before the capacity predicate and reaches 10/2/tool", async () => {
  assertHarnessOrder();
  const scenario = createCapacityScenario();
  await scenario.orchestrator.submit("parent", "twelve independent tasks");
  await waitFor(
    () => scenario.firstCreateWorkerEntered(),
    "first createWorker startup",
  );
  await resolveWithinTurns(
    scenario.startingAndQueued.promise,
    "starting-and-queued witness",
  );
  scenario.releaseFirstPrompt();
  const capacity = await resolveWithinTurns(
    scenario.capacityReached.promise,
    "fixed capacity predicate",
  );
  const tool = await resolveWithinTurns(
    scenario.toolReached.promise,
    "ten running tool workers",
  );
  assert.deepEqual(capacityShape(capacity), {
    count: 12,
    active: 10,
    queued: 2,
  });
  assert.deepEqual(capacityShape(tool), { count: 12, active: 10, queued: 2 });
  assert.equal(
    tool.tasks.filter(
      (task) => task.lifecycle === "running" && task.phase === "tool",
    ).length,
    10,
  );
  assert(scenario.sequence.indexOf("release") >= 0);
  assert(
    scenario.sequence.indexOf("release") <
      scenario.sequence.indexOf("capacity"),
    "release must precede the capacity observation",
  );
  assert.equal(scenario.launches.length, 10);
});
