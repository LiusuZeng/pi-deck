"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const {
  HeadlessElectronPolicyViolation,
  MAX_BLOCKED_ATTEMPTS,
  autoInstallHeadlessElectronPolicy,
  installHeadlessElectronPolicy,
} = require("./headless-electron-policy.cjs");

function fakeModule() {
  const loads = [];
  const unrelated = Object.freeze({ unrelated: true });
  return {
    loads,
    unrelated,
    _load(request, parent, isMain) {
      loads.push([request, parent, isMain]);
      return unrelated;
    },
  };
}

function fakeElectron() {
  const calls = {
    construct: 0,
    constructorOptions: [],
    constructorRest: [],
    dockShow: 0,
    focus: 0,
    moveTop: 0,
    show: 0,
    showErrorBox: 0,
    showInactive: 0,
    showMessageBox: 0,
    showOpenDialog: 0,
  };

  class FakeBrowserWindow {
    constructor(options, ...rest) {
      calls.construct += 1;
      calls.constructorOptions.push(options);
      calls.constructorRest.push(rest);
      this.options = options;
    }

    show() {
      calls.show += 1;
    }
    showInactive() {
      calls.showInactive += 1;
    }
    focus() {
      calls.focus += 1;
    }
    moveTop() {
      calls.moveTop += 1;
    }
  }

  const dialog = {
    showMessageBox() {
      calls.showMessageBox += 1;
      return Promise.resolve({ response: 0 });
    },
    showErrorBox() {
      calls.showErrorBox += 1;
    },
    showOpenDialog() {
      calls.showOpenDialog += 1;
      return Promise.resolve({ canceled: false });
    },
  };
  const electron = { dialog, untouched: { value: "original-export" } };
  // Match Electron 42's lazy defineProperties output: no configurable or
  // writable flags means BrowserWindow cannot be replaced on this object.
  Object.defineProperty(electron, "BrowserWindow", {
    configurable: false,
    enumerable: true,
    get: () => FakeBrowserWindow,
  });
  return { calls, electron, FakeBrowserWindow };
}

function auditEnvironment() {
  const root = fs.mkdtempSync(
    path.join(os.tmpdir(), "pi-deck-headless-policy-"),
  );
  return {
    root,
    env: {
      PD_ACCEPT_ROOT: root,
      PD_ACCEPT_HEADLESS_AUDIT: path.join(root, "headless-audit.jsonl"),
    },
  };
}

function readAudit(env) {
  return fs
    .readFileSync(env.PD_ACCEPT_HEADLESS_AUDIT, "utf8")
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

function expectBlocked(callback) {
  assert.throws(
    callback,
    (error) =>
      error instanceof HeadlessElectronPolicyViolation &&
      error.code === "HEADLESS_ELECTRON_POLICY_VIOLATION",
  );
}

function install(electron, audit, platform = "linux") {
  const moduleApi = fakeModule();
  const policy = installHeadlessElectronPolicy({
    electron,
    env: audit.env,
    module: moduleApi,
    platform,
  });
  return { moduleApi, policy };
}

test("nonconfigurable lazy Electron exports remain untouched while post-preload CJS consumers get a read-only facade", (t) => {
  const audit = auditEnvironment();
  t.after(() => fs.rmSync(audit.root, { recursive: true, force: true }));
  const { electron, FakeBrowserWindow } = fakeElectron();
  const before = Object.getOwnPropertyDescriptor(electron, "BrowserWindow");
  const allDescriptorsBefore = Object.getOwnPropertyDescriptors(electron);
  const { moduleApi } = install(electron, audit);

  // These model both the source entry and setup fixture requiring Electron
  // after the explicit -r preload. electron/main has the same guarded view.
  const sourceElectron = moduleApi._load(
    "electron",
    { id: "source-entry.cjs" },
    false,
  );
  const fixtureElectron = moduleApi._load(
    "electron/main",
    { id: "fixture.cjs" },
    false,
  );

  assert.strictEqual(
    Object.getOwnPropertyDescriptor(electron, "BrowserWindow").get,
    before.get,
  );
  assert.deepEqual(
    Object.getOwnPropertyDescriptor(electron, "BrowserWindow"),
    before,
  );
  assert.deepEqual(
    Object.getOwnPropertyDescriptors(electron),
    allDescriptorsBefore,
  );
  assert.strictEqual(electron.BrowserWindow, FakeBrowserWindow);
  assert.notStrictEqual(sourceElectron, electron);
  assert.strictEqual(sourceElectron, fixtureElectron);
  assert.equal(Object.isFrozen(sourceElectron), true);
  assert.equal(
    Object.getOwnPropertyDescriptor(sourceElectron, "BrowserWindow").writable,
    false,
  );
  assert.equal(
    Object.getOwnPropertyDescriptor(sourceElectron, "BrowserWindow")
      .configurable,
    false,
  );
  assert.strictEqual(sourceElectron.untouched, electron.untouched);
  assert.strictEqual(
    moduleApi._load("node:path", null, false),
    moduleApi.unrelated,
  );
  assert.deepEqual(moduleApi.loads, [["node:path", null, false]]);
});

test("facade BrowserWindow passes only show:false while retaining all other options and arguments", (t) => {
  const audit = auditEnvironment();
  t.after(() => fs.rmSync(audit.root, { recursive: true, force: true }));
  const { calls, electron, FakeBrowserWindow } = fakeElectron();
  const { moduleApi, policy } = install(electron, audit);
  const BrowserWindow = moduleApi._load("electron", null, false).BrowserWindow;
  const webPreferences = { contextIsolation: true };
  const visibleOptions = { show: true, width: 800, webPreferences };
  const secondArgument = { retained: true };
  const window = new BrowserWindow(visibleOptions, secondArgument);

  assert.equal(window instanceof FakeBrowserWindow, true);
  assert.equal(calls.construct, 1);
  assert.notStrictEqual(calls.constructorOptions[0], visibleOptions);
  assert.deepEqual(calls.constructorOptions[0], {
    show: false,
    width: 800,
    webPreferences,
  });
  assert.strictEqual(
    calls.constructorOptions[0].webPreferences,
    webPreferences,
  );
  assert.strictEqual(window.options, calls.constructorOptions[0]);
  assert.deepEqual(calls.constructorRest, [[secondArgument]]);
  assert.deepEqual(visibleOptions, { show: true, width: 800, webPreferences });
  assert.equal(policy.getState().hiddenWindowCount, 1);
});

test("keeps dialog failures observable without calling the native dialog", (t) => {
  const audit = auditEnvironment();
  t.after(() => fs.rmSync(audit.root, { recursive: true, force: true }));
  const { calls, electron } = fakeElectron();
  const { moduleApi, policy } = install(electron, audit);
  const guardedElectron = moduleApi._load("electron", null, false);

  expectBlocked(() =>
    guardedElectron.dialog.showMessageBox(null, {
      message: "must not be recorded",
    }),
  );

  assert.equal(calls.showMessageBox, 0);
  assert.deepEqual(
    policy.getState().blockedAttempts.map((record) => record.name),
    ["showMessageBox"],
  );
  const blocked = readAudit(audit.env).filter(
    (record) => record.event === "blocked",
  );
  assert.deepEqual(
    blocked.map((record) => record.name),
    ["showMessageBox"],
  );
  assert.equal(JSON.stringify(blocked).includes("must not be recorded"), false);
});

test("records and rejects hidden-window exposure and all exercised native dialogs without calling them", (t) => {
  const audit = auditEnvironment();
  t.after(() => fs.rmSync(audit.root, { recursive: true, force: true }));
  const { calls, electron } = fakeElectron();
  const { moduleApi, policy } = install(electron, audit);
  const guardedElectron = moduleApi._load("electron", null, false);
  const window = new guardedElectron.BrowserWindow({ show: false });

  expectBlocked(() => window.show());
  expectBlocked(() => window.showInactive());
  expectBlocked(() => window.focus());
  expectBlocked(() => window.moveTop());
  expectBlocked(() =>
    guardedElectron.dialog.showMessageBox(null, {
      message: "must not display",
    }),
  );
  expectBlocked(() =>
    guardedElectron.dialog.showErrorBox("must not display", "details"),
  );
  expectBlocked(() =>
    guardedElectron.dialog.showOpenDialog({ title: "must not display" }),
  );

  assert.deepEqual(calls, {
    construct: 1,
    constructorOptions: [{ show: false }],
    constructorRest: [[]],
    dockShow: 0,
    focus: 0,
    moveTop: 0,
    show: 0,
    showErrorBox: 0,
    showInactive: 0,
    showMessageBox: 0,
    showOpenDialog: 0,
  });
  assert.equal(policy.getState().blockedAttemptCount, 7);
});

test("keeps blocked-attempt evidence bounded while retaining the total", (t) => {
  const audit = auditEnvironment();
  t.after(() => fs.rmSync(audit.root, { recursive: true, force: true }));
  const { electron } = fakeElectron();
  const { moduleApi, policy } = install(electron, audit);
  const window = new (moduleApi._load("electron", null, false).BrowserWindow)({
    show: false,
  });

  for (let index = 0; index < MAX_BLOCKED_ATTEMPTS + 1; index += 1)
    expectBlocked(() => window.show());

  const state = policy.getState();
  assert.equal(state.blockedAttemptCount, MAX_BLOCKED_ATTEMPTS + 1);
  assert.equal(state.blockedAttempts.length, MAX_BLOCKED_ATTEMPTS);
  assert.equal(state.droppedBlockedAttemptCount, 1);
});

test("sets prohibited activation before ready and blocks later activation and dock escalation", (t) => {
  const audit = auditEnvironment();
  t.after(() => fs.rmSync(audit.root, { recursive: true, force: true }));
  const { calls, electron } = fakeElectron();
  const activationPolicies = [];
  electron.app = {
    dock: {
      show: () => {
        calls.dockShow += 1;
      },
    },
    focus: () => {
      calls.focus += 1;
    },
    isReady: () => false,
    setActivationPolicy: (activationPolicy) =>
      activationPolicies.push(activationPolicy),
  };

  const { moduleApi, policy } = install(electron, audit, "darwin");
  const guardedElectron = moduleApi._load("electron", null, false);
  assert.deepEqual(activationPolicies, ["prohibited"]);
  expectBlocked(() => guardedElectron.app.setActivationPolicy("regular"));
  expectBlocked(() => guardedElectron.app.focus());
  expectBlocked(() => guardedElectron.app.dock.show());
  assert.deepEqual(activationPolicies, ["prohibited"]);
  assert.equal(calls.focus, 0);
  assert.equal(calls.dockShow, 0);
  assert.deepEqual(
    policy.getState().blockedAttempts.map((attempt) => attempt.name),
    ["setActivationPolicy", "focus", "dock.show"],
  );
});

test("fatal audit uses bounded stage and reason rather than error text", (t) => {
  const audit = auditEnvironment();
  t.after(() => fs.rmSync(audit.root, { recursive: true, force: true }));
  const { electron } = fakeElectron();
  const moduleApi = {};
  const exits = [];

  assert.throws(() =>
    installHeadlessElectronPolicy({
      electron,
      env: audit.env,
      module: moduleApi,
      platform: "linux",
      exit: (code) => exits.push(code),
    }),
  );

  assert.deepEqual(exits, [1]);
  const fatal = readAudit(audit.env).filter(
    (record) => record.event === "fatal",
  );
  assert.deepEqual(fatal, [
    {
      event: "fatal",
      sequence: 1,
      stage: "module-interceptor",
      reason: "policy-fatal",
    },
  ]);
});

test("auto bootstrap prepends an uncaught handler and exits one on install failure", () => {
  const { electron } = fakeElectron();
  const listeners = [];
  const exits = [];
  const runtime = {
    env: {},
    getuid: () => process.getuid(),
    exit: (code) => exits.push(code),
    platform: "linux",
    prependListener: (event, listener) => listeners.push([event, listener]),
    type: "browser",
    versions: { electron: "test" },
  };

  const policy = autoInstallHeadlessElectronPolicy({
    electron,
    env: {},
    platform: "linux",
    process: runtime,
  });

  assert.equal(policy, undefined);
  assert.deepEqual(
    listeners.map(([event]) => event),
    ["uncaughtException"],
  );
  assert.deepEqual(exits, [1]);
});
