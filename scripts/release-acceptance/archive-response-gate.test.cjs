"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { installForTest } = require("./archive-response-gate.cjs");

function makeIpc() {
  const handlers = new Map();
  const calls = [];
  return {
    handlers,
    calls,
    handle(channel, listener) {
      calls.push({ receiver: this, channel, listener });
      handlers.set(channel, listener);
      return `registered:${channel}`;
    },
  };
}

function makeClock(start = 1_000, onSleep) {
  let now = start;
  return {
    now: () => now,
    sleep: async (milliseconds) => {
      now += milliseconds;
      if (onSleep) await onSleep(now);
    },
  };
}

function fixture(overrides = {}) {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "archive-gate-"));
  const root = path.join(parent, "evidence");
  fs.mkdirSync(root);
  const controlPath = path.join(root, "control.json");
  const auditPath = path.join(root, "audit.jsonl");
  const releaseFile = path.join(root, "release");
  const control = {
    runId: "run-1",
    armed: true,
    workspaceId: "workspace-1",
    runtimeIds: ["runtime-1", "runtime-2"],
    releaseFile,
    ...overrides,
  };
  fs.writeFileSync(controlPath, JSON.stringify(control));
  return {
    parent,
    root,
    controlPath,
    auditPath,
    releaseFile,
    control,
    env: {
      PD_ACCEPT_ROOT: root,
      PD_ACCEPT_ARCHIVE_CONTROL: controlPath,
      PD_ACCEPT_ARCHIVE_AUDIT: auditPath,
    },
    cleanup() {
      fs.rmSync(parent, { recursive: true, force: true });
    },
  };
}

function auditEvents(item) {
  if (!fs.existsSync(item.auditPath)) return [];
  return fs
    .readFileSync(item.auditPath, "utf8")
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

function writeControlAtomically(item, control) {
  const temporary = path.join(
    item.root,
    `control-${process.pid}-${Date.now()}.tmp`,
  );
  fs.writeFileSync(temporary, JSON.stringify(control));
  fs.renameSync(temporary, item.controlPath);
}

function install(item, ipc, clock) {
  return installForTest({ ipcMain: ipc, fs, env: item.env, clock, pid: 4242 });
}

test("non-target registrations are delegated unchanged", () => {
  const item = fixture();
  try {
    const ipc = makeIpc();
    const gate = install(item, ipc, makeClock());
    const listener = () => "plain";
    assert.equal(
      ipc.handle("settings:get", listener),
      "registered:settings:get",
    );
    assert.equal(ipc.handlers.get("settings:get"), listener);
    assert.equal(ipc.calls[0].receiver, ipc);
    gate.uninstall();
  } finally {
    item.cleanup();
  }
});

test("successful close awaits the original handler before holding and returns its identical result", async () => {
  const item = fixture();
  try {
    const ipc = makeIpc();
    const clock = makeClock();
    install(item, ipc, clock);
    let finishOriginal;
    const originalFinished = new Promise((resolve) => {
      finishOriginal = resolve;
    });
    const response = { ok: true, data: { retained: true } };
    ipc.handle("chat:closeSession", async () => {
      await originalFinished;
      return response;
    });
    const invoke = ipc.handlers.get("chat:closeSession")(
      {},
      { runtimeId: "runtime-1" },
    );
    await Promise.resolve();
    assert.deepEqual(auditEvents(item), []);
    finishOriginal();
    fs.writeFileSync(item.releaseFile, "release");
    assert.equal(await invoke, response);
    const events = auditEvents(item);
    assert.deepEqual(
      events.map(({ event }) => event),
      ["close-succeeded", "gate-held", "gate-released"],
    );
    assert.equal(events[0].responseSha256.length, 64);
    assert.equal(events[0].pid, 4242);
  } finally {
    item.cleanup();
  }
});

test("an initially disarmed fixture rereads an atomically armed control before a registered close", async () => {
  const item = fixture({ armed: false, runtimeIds: [], workspaceId: null });
  try {
    const ipc = makeIpc();
    const clock = makeClock(0, () =>
      fs.writeFileSync(item.releaseFile, "release"),
    );
    install(item, ipc, clock);
    const response = { ok: true, data: { close: "genuine" } };
    let handlerCalls = 0;
    ipc.handle("chat:closeSession", async () => {
      handlerCalls += 1;
      return response;
    });

    writeControlAtomically(item, {
      ...item.control,
      armed: true,
      runtimeIds: ["runtime-1"],
      workspaceId: "workspace-after-arm",
    });

    assert.equal(
      await ipc.handlers.get("chat:closeSession")(
        {},
        { runtimeId: "runtime-1" },
      ),
      response,
    );
    assert.equal(handlerCalls, 1);
    assert.deepEqual(
      auditEvents(item).map(({ event }) => event),
      ["close-succeeded", "gate-held", "gate-released"],
    );
  } finally {
    item.cleanup();
  }
});

test("each close retains its own control snapshot across a later atomic control write", async () => {
  const item = fixture({ runtimeIds: ["runtime-1"] });
  try {
    fs.writeFileSync(item.releaseFile, "release");
    const ipc = makeIpc();
    install(item, ipc, makeClock());
    let finishFirst;
    const firstReady = new Promise((resolve) => {
      finishFirst = resolve;
    });
    const first = { ok: true, data: { close: 1 } };
    const second = { ok: true, data: { close: 2 } };
    ipc.handle("chat:closeSession", async (_event, request) => {
      if (request.runtimeId === "runtime-1") {
        await firstReady;
        return first;
      }
      return second;
    });

    const firstInvocation = ipc.handlers.get("chat:closeSession")(
      {},
      { runtimeId: "runtime-1" },
    );
    await Promise.resolve();
    writeControlAtomically(item, {
      ...item.control,
      runtimeIds: ["runtime-2"],
    });
    assert.equal(
      await ipc.handlers.get("chat:closeSession")(
        {},
        { runtimeId: "runtime-2" },
      ),
      second,
    );
    finishFirst();
    assert.equal(await firstInvocation, first);

    const successful = auditEvents(item).filter(
      ({ event }) => event === "close-succeeded",
    );
    assert.deepEqual(
      successful.map(({ runtimeId }) => runtimeId),
      ["runtime-2", "runtime-1"],
    );
  } finally {
    item.cleanup();
  }
});

test("a changed run identity is diagnosed in the initial audit without changing the genuine result", async () => {
  const item = fixture();
  try {
    const ipc = makeIpc();
    install(item, ipc, makeClock());
    const response = { ok: true, data: { close: "genuine" } };
    ipc.handle("chat:closeSession", async () => response);
    writeControlAtomically(item, { ...item.control, runId: "other-run" });

    assert.equal(
      await ipc.handlers.get("chat:closeSession")(
        {},
        { runtimeId: "runtime-1" },
      ),
      response,
    );
    const events = auditEvents(item);
    assert.deepEqual(
      events.map(({ event }) => event),
      ["control-invalid"],
    );
    assert.equal(events[0].runId, "run-1");
    assert.match(events[0].reason, /ownership identity changed/);
  } finally {
    item.cleanup();
  }
});

test("only the first successful targeted close is gated while every successful close is hashed", async () => {
  const item = fixture();
  try {
    fs.writeFileSync(item.releaseFile, "release");
    const ipc = makeIpc();
    install(item, ipc, makeClock());
    const first = { ok: true, data: { parent: 1 } };
    const second = { ok: true, data: { parent: 2 } };
    ipc.handle("chat:closeSession", async (_event, request) =>
      request.runtimeId === "runtime-1" ? first : second,
    );
    assert.equal(
      await ipc.handlers.get("chat:closeSession")(
        {},
        { runtimeId: "runtime-1" },
      ),
      first,
    );
    assert.equal(
      await ipc.handlers.get("chat:closeSession")(
        {},
        { runtimeId: "runtime-2" },
      ),
      second,
    );
    const events = auditEvents(item);
    assert.equal(events.filter(({ event }) => event === "gate-held").length, 1);
    assert.equal(
      events.filter(({ event }) => event === "gate-released").length,
      1,
    );
    assert.equal(
      events.filter(({ event }) => event === "close-succeeded").length,
      2,
    );
    assert.notEqual(events[0].responseSha256, events[3].responseSha256);
  } finally {
    item.cleanup();
  }
});

test("original rejection and unsuccessful response are untouched and never gated", async () => {
  const item = fixture();
  try {
    const ipc = makeIpc();
    install(item, ipc, makeClock());
    const rejection = new Error("original rejection");
    ipc.handle("chat:closeSession", async (_event, request) => {
      if (request.runtimeId === "runtime-1") throw rejection;
      return { ok: false, error: { code: "INTERNAL_ERROR" } };
    });
    await assert.rejects(
      ipc.handlers.get("chat:closeSession")({}, { runtimeId: "runtime-1" }),
      rejection,
    );
    const failed = await ipc.handlers.get("chat:closeSession")(
      {},
      { runtimeId: "runtime-2" },
    );
    assert.deepEqual(failed, { ok: false, error: { code: "INTERNAL_ERROR" } });
    assert.deepEqual(auditEvents(item), []);
  } finally {
    item.cleanup();
  }
});

test("target workspace archive is audited before the original handler and is always forwarded", async () => {
  const item = fixture();
  try {
    const ipc = makeIpc();
    install(item, ipc, makeClock());
    const result = { ok: true, data: { archived: true } };
    let forwarded = 0;
    ipc.handle("workspaces:archive", (_event, request) => {
      forwarded += 1;
      if (request.workspaceId === "workspace-1") {
        assert.equal(auditEvents(item)[0].event, "archive-invoked");
      }
      return result;
    });
    assert.equal(
      await ipc.handlers.get("workspaces:archive")(
        {},
        { workspaceId: "workspace-1" },
      ),
      result,
    );
    assert.equal(forwarded, 1);
    await ipc.handlers.get("workspaces:archive")({}, { workspaceId: "other" });
    assert.equal(forwarded, 2);
    assert.equal(
      auditEvents(item).filter(({ event }) => event === "archive-invoked")
        .length,
      1,
    );
  } finally {
    item.cleanup();
  }
});

test("timeout releases the real successful response and writes failure audit metadata", async () => {
  const item = fixture();
  try {
    const ipc = makeIpc();
    const clock = makeClock(0);
    install(item, ipc, clock);
    const response = { ok: true, data: { close: "real" } };
    ipc.handle("chat:closeSession", async () => response);
    assert.equal(
      await ipc.handlers.get("chat:closeSession")(
        {},
        { runtimeId: "runtime-1" },
      ),
      response,
    );
    const events = auditEvents(item);
    assert.equal(events.at(-1).event, "gate-timeout");
    assert.equal(events.at(-1).atMs, 15_000);
    assert.equal(events.at(-1).responseSha256.length, 64);
  } finally {
    item.cleanup();
  }
});

test("malformed controls and symlinked paths fail closed inside the evidence root", () => {
  const item = fixture();
  try {
    const ipc = makeIpc();
    fs.writeFileSync(item.controlPath, JSON.stringify({ armed: true }));
    assert.throws(() => install(item, ipc, makeClock()), /invalid shape/);

    fs.writeFileSync(item.controlPath, JSON.stringify(item.control));
    const outside = path.join(item.parent, "outside.jsonl");
    fs.symlinkSync(outside, item.auditPath);
    assert.throws(() => install(item, ipc, makeClock()), /symlink/);
  } finally {
    item.cleanup();
  }
});
