import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { build } = require("esbuild");

const here = dirname(fileURLToPath(import.meta.url));
const compiledDir = await mkdtemp(
  join(tmpdir(), "native-parallel-probe-build-"),
);
const compiled = join(compiledDir, "probe.mjs");
await build({
  entryPoints: [join(here, "native-parallel-probe.ts")],
  outfile: compiled,
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  logLevel: "silent",
});
const { createNativeParallelProbe } = await import(
  pathToFileURL(compiled).href
);

test.after(() => rm(compiledDir, { recursive: true, force: true }));
const hash = (text) => createHash("sha256").update(text).digest("hex");
const prompt = (marker, summary = "parent seed: never write this") =>
  `Parent context:\n${summary}\n\nOriginal request:\nprivate request ${marker}\n\nAssigned task:\nDo private work.`;

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

async function fixture(t, patch = {}, portPatch = {}) {
  const root = await mkdtemp(join(tmpdir(), "native-parallel-probe-owned-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const controlFile = join(root, "control.json");
  const auditFile = join(root, "audit.jsonl");
  const releaseFile = join(root, "release");
  const control = {
    runId: "run-1",
    phase: "capacity",
    holdStart: false,
    seedText: "parent seed: never write this",
    marker: "[accept-marker]",
    releaseFile,
    ...patch,
  };
  await writeFile(controlFile, JSON.stringify(control));
  const handlers = new Map();
  let thinkingCalls = 0;
  const pi = {
    on(name, callback) {
      handlers.set(name, callback);
    },
    getThinkingLevel() {
      thinkingCalls++;
      return "high";
    },
  };
  const confirms = [];
  const confirmOverride = portPatch.confirm ?? (async () => false);
  const signal = portPatch.signal ?? new AbortController().signal;
  const ctx = {
    model: { provider: "native-provider", id: "native-model" },
    signal,
    ui: {
      confirm(...args) {
        confirms.push(args);
        return confirmOverride(...args);
      },
    },
  };
  let now = 0;
  const ports = {
    env: {
      PD_ACCEPT_ROOT: root,
      PD_ACCEPT_CONTROL: controlFile,
      PD_ACCEPT_AUDIT: auditFile,
    },
    argv: ["pi", "--no-session"],
    pid: 4321,
    now: () => now,
    sleep: async () => {
      now += 50;
    },
    processExit: () => {},
    ...portPatch,
  };
  createNativeParallelProbe(pi, ports);
  return {
    root,
    control,
    auditFile,
    releaseFile,
    handler: handlers.get("input"),
    handlers,
    ctx,
    confirms,
    ports,
    thinkingCalls: () => thinkingCalls,
  };
}
async function records(file) {
  try {
    return (await readFile(file, "utf8"))
      .trim()
      .split("\n")
      .filter(Boolean)
      .map(JSON.parse);
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  }
}

test("only exact no-session production private prompts activate, and audit is metadata only", async (t) => {
  const f = await fixture(t);
  for (const text of [
    "ordinary prompt",
    `Parent context:\nx\n\nOriginal request:\nwrong marker\n\nAssigned task:\ny`,
    `Parent context:\nx\n\nAssigned task:\ny`,
  ])
    assert.deepEqual(await f.handler({ text }, f.ctx), { action: "continue" });
  assert.equal(f.thinkingCalls(), 0);
  assert.deepEqual(await records(f.auditFile), []);
  f.ports.argv = ["pi"];
  assert.deepEqual(await f.handler({ text: prompt(f.control.marker) }, f.ctx), {
    action: "continue",
  });
  assert.deepEqual(await records(f.auditFile), []);
  f.ports.argv = ["pi", "--no-session"];
  assert.deepEqual(await f.handler({ text: prompt(f.control.marker) }, f.ctx), {
    action: "continue",
  });
  const [entry] = await records(f.auditFile);
  assert.deepEqual(entry.eventNames, ["input"]);
  assert.equal(entry.promptSha256, hash(prompt(f.control.marker)));
  assert.equal(
    entry.originalRequestSha256,
    hash(`private request ${f.control.marker}`),
  );
  assert.equal(entry.contextSummarySha256, hash(f.control.seedText));
  assert.equal(
    entry.contextSummaryBytes,
    Buffer.byteLength(f.control.seedText),
  );
  assert.equal(entry.containsFullParentSeed, true);
  assert.equal(entry.seedBytes, Buffer.byteLength(f.control.seedText));
  assert.equal(entry.modelProvider, "native-provider");
  assert.equal(entry.modelId, "native-model");
  assert.equal(entry.thinkingLevel, "high");
  assert.equal(
    (await readFile(f.auditFile, "utf8")).includes(
      "parent seed: never write this",
    ),
    false,
  );
});

test("capacity gates the actual input until its owned release file appears", async (t) => {
  let released = false;
  const f = await fixture(
    t,
    { holdStart: true },
    {
      sleep: async () => {
        if (!released) {
          released = true;
          await writeFile(f.releaseFile, "ok");
        }
      },
    },
  );
  assert.deepEqual(await f.handler({ text: prompt(f.control.marker) }, f.ctx), {
    action: "continue",
  });
  assert.deepEqual(
    (await records(f.auditFile)).map((entry) => entry.eventNames),
    [["input"], ["input", "held"], ["input", "released"]],
  );
});

test("restart uses the same bounded release gate and timeout is an error", async (t) => {
  let clock = 0;
  const f = await fixture(
    t,
    { phase: "restart", holdStart: true },
    {
      now: () => clock,
      sleep: async () => {
        clock += 5_000;
      },
    },
  );
  await assert.rejects(
    f.handler({ text: prompt(f.control.marker) }, f.ctx),
    /owned release file was not created before timeout/,
  );
  assert.deepEqual(
    (await records(f.auditFile)).map((entry) => entry.eventNames),
    [["input"], ["input", "held"], ["input", "timeout"]],
  );
});

test("retry exits only this process through the injected direct exit port", async (t) => {
  const exits = [];
  const f = await fixture(
    t,
    { phase: "retry" },
    { processExit: (code) => exits.push(code) },
  );
  assert.deepEqual(await f.handler({ text: prompt(f.control.marker) }, f.ctx), {
    action: "continue",
  });
  assert.deepEqual(exits, [42]);
  assert.deepEqual(
    (await records(f.auditFile)).map((entry) => entry.eventNames),
    [["input"], ["input", "retry_exit"]],
  );
});

test("waiting-parent invokes Pi's native confirmation API without inventing lifecycle events", async (t) => {
  const controller = new AbortController();
  const confirmation = deferred();
  const f = await fixture(
    t,
    { phase: "waiting-parent" },
    {
      signal: controller.signal,
      confirm: () => confirmation.promise,
    },
  );
  const agentStart = f.handlers.get("agent_start");
  const beforeProvider = f.handlers.get("before_provider_request");
  assert.deepEqual(await f.handler({ text: prompt(f.control.marker) }, f.ctx), {
    action: "continue",
  });
  assert.deepEqual(f.confirms, []);
  assert.deepEqual(
    (await records(f.auditFile)).map((entry) => entry.eventNames),
    [["input"], ["input", "waiting_parent_request"]],
  );
  assert.equal(agentStart({}, f.ctx), undefined);
  assert.equal(agentStart({}, f.ctx), undefined);
  assert.equal(f.confirms.length, 1);
  assert.equal(f.confirms[0][2].signal, controller.signal);

  let providerFinished = false;
  const provider = beforeProvider({});
  void provider.then(() => {
    providerFinished = true;
  });
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(providerFinished, false);
  confirmation.resolve(true);
  await provider;
  assert.equal(providerFinished, true);
});

test("waiting-parent provider barrier releases on the genuine agent signal abort", async (t) => {
  const controller = new AbortController();
  const f = await fixture(
    t,
    { phase: "waiting-parent" },
    {
      signal: controller.signal,
      confirm: () => new Promise(() => {}),
    },
  );
  await f.handler({ text: prompt(f.control.marker) }, f.ctx);
  f.handlers.get("agent_start")({}, f.ctx);
  assert.equal(f.confirms.length, 1);
  assert.equal(f.confirms[0][2].signal, controller.signal);
  const provider = f.handlers.get("before_provider_request")({});
  let providerFinished = false;
  void provider.then(() => {
    providerFinished = true;
  });
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(providerFinished, false);
  controller.abort();
  await provider;
  assert.equal(providerFinished, true);
});

test("unmatched parent, planner, and version inputs never arm waiting-parent confirmation", async (t) => {
  const f = await fixture(t, { phase: "waiting-parent" });
  const unmatched = [
    `Parent context:\n${f.control.marker}\n\nOriginal request:\nprivate request without-parent-marker\n\nAssigned task:\nDo private work.`,
    `Parent context:\nplanner context\n\nOriginal request:\nprivate request without-planner-marker\n\nAssigned task:\n${f.control.marker}`,
    `Parent context:\nparent seed: never write this\n\nOriginal request:\nprivate request [accept-marker-v2]\n\nAssigned task:\nDo private work.`,
  ];
  for (const text of unmatched) {
    assert.deepEqual(await f.handler({ text }, f.ctx), { action: "continue" });
    assert.equal(f.handlers.get("agent_start")({}, f.ctx), undefined);
    await f.handlers.get("before_provider_request")({});
  }
  assert.deepEqual(f.confirms, []);
  assert.deepEqual(await records(f.auditFile), []);
});

test("waiting-parent confirmation rejection is handled without an unhandled rejection and reaches the provider hook", async (t) => {
  const controller = new AbortController();
  const rejection = new Error("mock confirmation failed");
  const unhandled = [];
  const onUnhandled = (reason) => unhandled.push(reason);
  process.on("unhandledRejection", onUnhandled);
  try {
    const f = await fixture(
      t,
      { phase: "waiting-parent" },
      {
        signal: controller.signal,
        confirm: () => Promise.reject(rejection),
      },
    );
    await f.handler({ text: prompt(f.control.marker) }, f.ctx);
    f.handlers.get("agent_start")({}, f.ctx);
    await assert.rejects(
      f.handlers.get("before_provider_request")({}),
      (error) => error === rejection,
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.deepEqual(unhandled, []);
  } finally {
    process.off("unhandledRejection", onUnhandled);
  }
});

test("retry can hold its actual input before the controlled self-exit", async (t) => {
  const exits = [];
  const f = await fixture(
    t,
    { phase: "retry", holdStart: true },
    {
      processExit: (code) => exits.push(code),
      sleep: async () => {
        assert.deepEqual(exits, []);
        await writeFile(f.releaseFile, "release");
      },
    },
  );
  await f.handler({ text: prompt(f.control.marker) }, f.ctx);
  assert.deepEqual(exits, [42]);
  assert.deepEqual(
    (await records(f.auditFile)).map((entry) => entry.eventNames),
    [
      ["input"],
      ["input", "held"],
      ["input", "released"],
      ["input", "retry_exit"],
    ],
  );
});

test("control and every referenced path must remain beneath the real owned root", async (t) => {
  const f = await fixture(t, {}, { env: {} });
  f.ports.env.PD_ACCEPT_ROOT = f.root;
  f.ports.env.PD_ACCEPT_CONTROL = join(f.root, "control.json");
  f.ports.env.PD_ACCEPT_AUDIT = join(tmpdir(), "outside-audit.jsonl");
  await assert.rejects(
    f.handler({ text: prompt(f.control.marker) }, f.ctx),
    /PD_ACCEPT_AUDIT is outside PD_ACCEPT_ROOT|PD_ACCEPT_AUDIT parent is outside PD_ACCEPT_ROOT/,
  );
});
