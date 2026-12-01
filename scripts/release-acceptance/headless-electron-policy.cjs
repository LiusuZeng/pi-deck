"use strict";

// Acceptance-only main-process preload. The primary Electron process loads this
// file explicitly with `electron -r`; NODE_OPTIONS is not reliable because
// Playwright removes it.
const fs = require("node:fs");
const path = require("node:path");

const MAX_BLOCKED_ATTEMPTS = 64;
const POLICY_GLOBAL_KEY = "__PI_DECK_HEADLESS_ELECTRON_POLICY__";
const installedPolicies = new WeakMap();
// These are deliberately enums: fatal evidence must identify the failed policy
// step without serializing thrown errors, arguments, or application data.
const FATAL_STAGES = Object.freeze(
  new Set([
    "audit-setup",
    "darwin-activation",
    "browser-window-guard",
    "dialog-guard",
    "facade-install",
    "module-interceptor",
    "bootstrap",
  ]),
);
const FATAL_REASON = "policy-fatal";

class HeadlessElectronPolicyViolation extends Error {
  constructor(record) {
    super(
      `headless-electron-policy blocked ${record.kind}${record.name ? ` (${record.name})` : ""}`,
    );
    this.name = "HeadlessElectronPolicyViolation";
    this.code = "HEADLESS_ELECTRON_POLICY_VIOLATION";
    this.record = record;
  }
}

class HeadlessElectronPolicyFatal extends Error {
  constructor() {
    super("headless-electron-policy fatal");
    this.name = "HeadlessElectronPolicyFatal";
    this.code = "HEADLESS_ELECTRON_POLICY_FATAL";
  }
}

function isInside(root, candidate, ports) {
  const relative = ports.path.relative(root, candidate);
  return (
    relative === "" ||
    (!relative.startsWith(`..${ports.path.sep}`) &&
      relative !== ".." &&
      !ports.path.isAbsolute(relative))
  );
}

function privateAuditWriter(ports) {
  const { env, fs: fileSystem, path: paths, process: runtime } = ports;
  const rootInput = env.PD_ACCEPT_ROOT;
  const auditInput = env.PD_ACCEPT_HEADLESS_AUDIT;
  const uid =
    typeof runtime.getuid === "function" ? runtime.getuid() : undefined;
  const noFollow = fileSystem.constants?.O_NOFOLLOW;

  if (
    typeof rootInput !== "string" ||
    !paths.isAbsolute(rootInput) ||
    typeof auditInput !== "string" ||
    !paths.isAbsolute(auditInput) ||
    typeof uid !== "number" ||
    typeof noFollow !== "number"
  ) {
    throw new HeadlessElectronPolicyFatal();
  }

  const rootStat = fileSystem.lstatSync(rootInput);
  if (
    !rootStat.isDirectory() ||
    rootStat.isSymbolicLink() ||
    rootStat.uid !== uid
  ) {
    throw new HeadlessElectronPolicyFatal();
  }
  const root = fileSystem.realpathSync(rootInput);
  if (!paths.isAbsolute(root) || !isInside(rootInput, auditInput, ports)) {
    throw new HeadlessElectronPolicyFatal();
  }

  const parent = fileSystem.realpathSync(paths.dirname(auditInput));
  const parentStat = fileSystem.lstatSync(parent);
  if (
    !parentStat.isDirectory() ||
    parentStat.isSymbolicLink() ||
    parentStat.uid !== uid ||
    !isInside(root, parent, ports)
  ) {
    throw new HeadlessElectronPolicyFatal();
  }
  // Open through the resolved parent, rather than the user-supplied spelling,
  // so a symlink in the parent path cannot redirect an append outside the root.
  const audit = paths.join(parent, paths.basename(auditInput));

  function openPrivateAudit() {
    const flags =
      fileSystem.constants.O_APPEND |
      fileSystem.constants.O_WRONLY |
      fileSystem.constants.O_CREAT |
      noFollow;
    let descriptor;
    try {
      descriptor = fileSystem.openSync(audit, flags, 0o600);
      const stat = fileSystem.fstatSync(descriptor);
      if (!stat.isFile() || stat.uid !== uid)
        throw new HeadlessElectronPolicyFatal();
      fileSystem.fchmodSync(descriptor, 0o600);
      // Check after chmod as well: the audit target must stay private, not just
      // become private after an unsafe write.
      if ((fileSystem.fstatSync(descriptor).mode & 0o777) !== 0o600)
        throw new HeadlessElectronPolicyFatal();
      return descriptor;
    } catch (error) {
      if (descriptor !== undefined) fileSystem.closeSync(descriptor);
      throw error;
    }
  }

  function append(record) {
    let descriptor;
    try {
      descriptor = openPrivateAudit();
      fileSystem.writeSync(
        descriptor,
        `${JSON.stringify(record)}\n`,
        undefined,
        "utf8",
      );
    } finally {
      if (descriptor !== undefined) fileSystem.closeSync(descriptor);
    }
  }

  // Validate/create the target before the application is allowed to continue.
  const descriptor = openPrivateAudit();
  fileSystem.closeSync(descriptor);
  return append;
}

function freezeSnapshot(
  hiddenWindowCount,
  blockedAttemptCount,
  fatalAttemptCount,
  attempts,
) {
  return Object.freeze({
    hiddenWindowCount,
    blockedAttemptCount,
    fatalAttemptCount,
    droppedBlockedAttemptCount: Math.max(
      0,
      blockedAttemptCount - attempts.length,
    ),
    blockedAttempts: Object.freeze(
      attempts.map((attempt) => Object.freeze({ ...attempt })),
    ),
  });
}

function propertyIsFunction(object, name) {
  for (
    let target = object;
    target && target !== Object.prototype;
    target = Object.getPrototypeOf(target)
  ) {
    const descriptor = Object.getOwnPropertyDescriptor(target, name);
    if (!descriptor) continue;
    // Do not evaluate a getter while installing a safety policy. An accessor
    // can still be shadowed safely by the blocking own property below.
    return (
      typeof descriptor.value === "function" ||
      typeof descriptor.get === "function"
    );
  }
  return false;
}

function lockOwnProperty(object, name, value) {
  const descriptor = Object.getOwnPropertyDescriptor(object, name);
  if (
    descriptor &&
    !descriptor.configurable &&
    (!("value" in descriptor) || !descriptor.writable)
  )
    return false;
  try {
    Object.defineProperty(object, name, {
      value,
      configurable: false,
      writable: false,
      enumerable: descriptor ? descriptor.enumerable : true,
    });
    return true;
  } catch (_) {
    return false;
  }
}

// Electron's module exports are lazy accessors.  Do not define over those
// accessors: a facade can replace BrowserWindow for future CJS consumers while
// leaving the original module and its descriptors untouched.
function createElectronFacade(electron, GuardedBrowserWindow) {
  const facade = {};
  for (const name of Reflect.ownKeys(electron)) {
    const descriptor = Object.getOwnPropertyDescriptor(electron, name);
    if (!descriptor) continue;
    if (name === "BrowserWindow") {
      Object.defineProperty(facade, name, {
        value: GuardedBrowserWindow,
        enumerable: descriptor.enumerable,
        configurable: false,
        writable: false,
      });
      continue;
    }
    Object.defineProperty(facade, name, {
      // Preserve Electron's lazy resolution for every unguarded export rather
      // than evaluating its getters while this preload is installing.
      get: () => electron[name],
      enumerable: descriptor.enumerable,
      configurable: false,
    });
  }
  return Object.freeze(facade);
}

function installElectronModuleInterceptor(moduleApi, facade) {
  if (!moduleApi || typeof moduleApi._load !== "function") return false;
  const originalLoad = moduleApi._load;
  function guardedLoad(request, parent, isMain) {
    if (request === "electron" || request === "electron/main") return facade;
    return originalLoad.call(this, request, parent, isMain);
  }
  try {
    moduleApi._load = guardedLoad;
    return moduleApi._load === guardedLoad;
  } catch (_) {
    return false;
  }
}

function installHeadlessElectronPolicy(options) {
  if (
    !options ||
    !options.electron ||
    (typeof options.electron !== "object" &&
      typeof options.electron !== "function")
  ) {
    throw new TypeError(
      "headless-electron-policy requires an injected Electron module",
    );
  }

  const electron = options.electron;
  const existing = installedPolicies.get(electron);
  if (existing) return existing;

  const ports = {
    env: options.env || process.env,
    fs: options.fs || fs,
    path: options.path || path,
    process: options.process || process,
    module: options.module || require("node:module"),
  };
  const platform =
    options.platform === undefined ? ports.process.platform : options.platform;
  const exit =
    typeof options.exit === "function"
      ? options.exit
      : (code) => ports.process.exit(code);
  let appendAudit;
  let hiddenWindowCount = 0;
  let blockedAttemptCount = 0;
  let fatalAttemptCount = 0;
  const attempts = [];
  let fatalStage = "bootstrap";

  function auditFatal(stage = fatalStage) {
    fatalAttemptCount += 1;
    // Do not report an audit write error: errors can contain dialog text or
    // provider data and are not valid acceptance metadata.
    if (appendAudit) {
      try {
        appendAudit({
          event: "fatal",
          sequence: fatalAttemptCount,
          stage: FATAL_STAGES.has(stage) ? stage : "bootstrap",
          reason: FATAL_REASON,
        });
      } catch (_) {
        // The mandatory exit below is the failure-safe path when the audit is
        // no longer trustworthy.
      }
    }
    exit(1);
  }

  function fatal(stage) {
    if (stage) fatalStage = stage;
    auditFatal();
    throw new HeadlessElectronPolicyFatal();
  }

  try {
    fatalStage = "audit-setup";
    appendAudit = privateAuditWriter(ports);

    function block(kind, name, metadata) {
      blockedAttemptCount += 1;
      const record = Object.freeze({
        sequence: blockedAttemptCount,
        kind,
        ...(name ? { name } : {}),
        ...(metadata ? metadata : {}),
      });
      if (attempts.length < MAX_BLOCKED_ATTEMPTS) attempts.push(record);
      try {
        appendAudit({ event: "blocked", ...record });
      } catch (_) {
        fatal();
      }
      throw new HeadlessElectronPolicyViolation(record);
    }

    const policy = {};
    Object.defineProperties(policy, {
      getState: {
        value: () =>
          freezeSnapshot(
            hiddenWindowCount,
            blockedAttemptCount,
            fatalAttemptCount,
            attempts,
          ),
        enumerable: true,
      },
      state: {
        get: () =>
          freezeSnapshot(
            hiddenWindowCount,
            blockedAttemptCount,
            fatalAttemptCount,
            attempts,
          ),
        enumerable: true,
      },
      recordFatal: {
        value: () => fatal(),
        enumerable: false,
      },
    });
    Object.freeze(policy);

    if (platform === "darwin") {
      fatalStage = "darwin-activation";
      const app = electron.app;
      if (
        !app ||
        typeof app.isReady !== "function" ||
        typeof app.setActivationPolicy !== "function"
      )
        fatal();
      if (app.isReady()) fatal();
      // This occurs in the explicit -r preload, before Electron evaluates main.
      app.setActivationPolicy("prohibited");
      if (
        !lockOwnProperty(app, "setActivationPolicy", (activationPolicy) => {
          if (activationPolicy !== "prohibited")
            block("app-action", "setActivationPolicy", {
              reason: "must-remain-prohibited",
            });
          return undefined;
        })
      )
        fatal();
      if (
        propertyIsFunction(app, "focus") &&
        !lockOwnProperty(app, "focus", () => {
          block("app-action", "focus");
        })
      )
        fatal();
      const dock = app.dock;
      if (
        dock &&
        propertyIsFunction(dock, "show") &&
        !lockOwnProperty(dock, "show", () => {
          block("app-action", "dock.show");
        })
      )
        fatal();
    }

    fatalStage = "browser-window-guard";
    const OriginalBrowserWindow = electron.BrowserWindow;
    if (typeof OriginalBrowserWindow !== "function") fatal();

    /**
     * Acceptance-only presentation override. It shallow-copies BrowserWindow
     * options and changes only the initial `show` value; it neither supplies
     * dialog answers nor changes routing, provider, or application behavior.
     */
    function hiddenWindowPresentationOptions(windowOptions) {
      if (windowOptions === undefined) return { show: false };
      if (windowOptions === null || typeof windowOptions !== "object") {
        block("window-construction", "BrowserWindow", {
          reason: "options-must-be-an-object",
        });
      }
      try {
        return { ...windowOptions, show: false };
      } catch (_) {
        block("window-construction", "BrowserWindow", {
          reason: "options-unreadable",
        });
      }
    }

    function GuardedBrowserWindow(...args) {
      fatalStage = "browser-window-guard";
      const presentationOptions = hiddenWindowPresentationOptions(args[0]);
      // Never give the native constructor a visible option, including when
      // the application omitted `show` or explicitly asked for `true`.
      const presentationArgs = [presentationOptions, ...args.slice(1)];
      const newTarget =
        new.target && new.target !== GuardedBrowserWindow
          ? new.target
          : OriginalBrowserWindow;
      const window = Reflect.construct(
        OriginalBrowserWindow,
        presentationArgs,
        newTarget,
      );
      const windowNumber = hiddenWindowCount + 1;
      for (const method of ["show", "showInactive", "focus", "moveTop"]) {
        if (
          !propertyIsFunction(window, method) ||
          !lockOwnProperty(window, method, () => {
            block("window-action", method, { windowNumber });
          })
        )
          fatal("browser-window-guard");
      }
      hiddenWindowCount += 1;
      return window;
    }

    Object.setPrototypeOf(GuardedBrowserWindow, OriginalBrowserWindow);
    GuardedBrowserWindow.prototype = OriginalBrowserWindow.prototype;

    fatalStage = "dialog-guard";
    const dialog = electron.dialog;
    if (
      dialog &&
      (typeof dialog === "object" || typeof dialog === "function")
    ) {
      const dialogMethods = new Set([
        "showMessageBox",
        "showMessageBoxSync",
        "showErrorBox",
        "showOpenDialog",
        "showOpenDialogSync",
        "showSaveDialog",
        "showSaveDialogSync",
        "showCertificateTrustDialog",
      ]);
      for (
        let target = dialog;
        target && target !== Object.prototype;
        target = Object.getPrototypeOf(target)
      ) {
        for (const name of Object.getOwnPropertyNames(target))
          if (/^show[A-Z]/.test(name)) dialogMethods.add(name);
      }
      for (const name of dialogMethods) {
        if (!propertyIsFunction(dialog, name)) continue;
        if (!lockOwnProperty(dialog, name, () => block("native-dialog", name)))
          fatal();
      }
    }

    fatalStage = "facade-install";
    const facade = createElectronFacade(electron, GuardedBrowserWindow);
    fatalStage = "module-interceptor";
    if (!installElectronModuleInterceptor(ports.module, facade)) fatal();

    installedPolicies.set(electron, policy);
    return policy;
  } catch (error) {
    // A failure after audit setup must be visible as fatal, but never expose
    // thrown details to Electron's native uncaught-error dialog.
    if (!(error instanceof HeadlessElectronPolicyFatal)) auditFatal();
    throw error;
  }
}

function isRealElectronBrowserProcess(runtime = process) {
  return (
    typeof runtime !== "undefined" &&
    !!runtime.versions &&
    typeof runtime.versions.electron === "string" &&
    runtime.type === "browser"
  );
}

function autoInstallHeadlessElectronPolicy(options = {}) {
  const runtime = options.process || process;
  let policy;
  let exited = false;
  const exitOne = () => {
    if (exited) return;
    exited = true;
    runtime.exit(1);
  };
  const uncaughtException = () => {
    if (exited) return;
    try {
      if (policy) policy.recordFatal();
    } catch (_) {
      // exit below is mandatory even when the audit has failed.
    }
    exitOne();
  };

  // This is deliberately first: an installation exception before app readiness
  // must not fall through to Electron's native uncaught-error UI.
  runtime.prependListener("uncaughtException", uncaughtException);
  try {
    policy = installHeadlessElectronPolicy({
      ...options,
      process: runtime,
      electron: options.electron || require("electron"),
      exit: exitOne,
    });
    Object.defineProperty(globalThis, POLICY_GLOBAL_KEY, {
      value: policy,
      configurable: false,
      writable: false,
      enumerable: false,
    });
    return policy;
  } catch (_) {
    try {
      if (policy) policy.recordFatal();
    } catch (_) {
      // exit below is mandatory even when the audit has failed.
    }
    exitOne();
    return undefined;
  }
}

// Ordinary Node imports stay inert. Only Electron's browser process auto-installs.
if (isRealElectronBrowserProcess()) autoInstallHeadlessElectronPolicy();

module.exports = Object.freeze({
  HeadlessElectronPolicyFatal,
  HeadlessElectronPolicyViolation,
  MAX_BLOCKED_ATTEMPTS,
  POLICY_GLOBAL_KEY,
  autoInstallHeadlessElectronPolicy,
  installHeadlessElectronPolicy,
  isRealElectronBrowserProcess,
});
