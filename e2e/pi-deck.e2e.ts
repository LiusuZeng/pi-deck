import { expect, test, type Locator, type Page } from "@playwright/test";
import { _electron as electron, type ElectronApplication } from "playwright";
import electronPath from "electron";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";

const repoRoot = path.resolve(__dirname, "..");
const mainEntry = path.join(repoRoot, "dist/main/main.js");

async function launchPiDeck(
  env: NodeJS.ProcessEnv = {},
): Promise<{ app: ElectronApplication; page: Page }> {
  const app = await electron.launch({
    executablePath: electronPath as unknown as string,
    args: [mainEntry],
    cwd: repoRoot,
    env: {
      ...process.env,
      PI_DECK_E2E_HIDE_WINDOWS: process.env.PI_DECK_E2E_HIDE_WINDOWS ?? "1",
      ...env,
    },
  });
  const page = await app.firstWindow();
  await page.waitForLoadState("domcontentloaded");
  return { app, page };
}

type ThemePreference = "system" | "light" | "dark";

function createThemeUserData(theme: ThemePreference): string {
  const userDataDir = fs.mkdtempSync(
    path.join(os.tmpdir(), "pi-deck-theme-e2e-"),
  );
  fs.writeFileSync(
    path.join(userDataDir, "settings.json"),
    `${JSON.stringify(
      {
        theme,
        maxRunningSessions: 4,
        warmWorkerLimit: 1,
        enableLoginShellEnvCapture: true,
      },
      null,
      2,
    )}\n`,
  );
  return userDataDir;
}

function persistedTheme(userDataDir: string): string | undefined {
  try {
    const settings = JSON.parse(
      fs.readFileSync(path.join(userDataDir, "settings.json"), "utf8"),
    ) as { theme?: string };
    return settings.theme;
  } catch {
    return undefined;
  }
}

function persistedSessionSounds(userDataDir: string):
  | {
      needsAttention?: boolean;
      completed?: boolean;
    }
  | undefined {
  try {
    const settings = JSON.parse(
      fs.readFileSync(path.join(userDataDir, "settings.json"), "utf8"),
    ) as {
      sessionSounds?: { needsAttention?: boolean; completed?: boolean };
    };
    return settings.sessionSounds;
  } catch {
    return undefined;
  }
}

function createFakePiBinary(
  root: string,
  extraArgs: string[] = [],
  privateWorkerArgs: string[] = [],
): string {
  const fakePiPath = path.join(root, "fake-pi.js");
  fs.writeFileSync(
    fakePiPath,
    `#!/usr/bin/env node
const fs = require("fs");
const path = require("path");
const cwdLogPath = process.env.PI_DECK_TEST_FAKE_PI_CWD_LOG;
if (cwdLogPath) fs.appendFileSync(cwdLogPath, process.cwd() + "\\n");
if (process.argv.includes("--version")) {
  console.log("v42.5.0");
  process.exit(0);
}
const barrierDir = process.env.PI_DECK_TEST_MODEL_DISCOVERY_BARRIER_DIR;
const isDiscovery = process.argv.includes("--no-session") || process.argv.includes("--list-models");
const start = () => {
  if (isDiscovery && barrierDir) {
    fs.appendFileSync(path.join(barrierDir, "completed"), process.cwd() + "\\n");
  }
  if (process.argv.includes("--list-models")) {
    console.log("provider  model       context  max-out  thinking  images");
    console.log("fake-provider  fake-model  128K     32K      yes       yes");
    process.exit(0);
  }
  if (process.argv.includes("--no-session"))
    process.argv.push(...${JSON.stringify(privateWorkerArgs)});
  process.argv.push(...${JSON.stringify(extraArgs)});
  require(${JSON.stringify(path.join(repoRoot, "dist/main/pi/fakeRpc/fakeRpcServer.js"))});
};
if (isDiscovery && barrierDir) {
  fs.mkdirSync(barrierDir, { recursive: true });
  fs.appendFileSync(path.join(barrierDir, "started"), process.cwd() + "\\n");
  const timer = setInterval(() => {
    if (fs.existsSync(path.join(barrierDir, "release"))) {
      clearInterval(timer);
      start();
    }
  }, 10);
} else {
  start();
}
`,
    { mode: 0o755 },
  );
  return fakePiPath;
}

function createAbsoluteShebangFakePiBinary(
  fakePiPath: string,
  extraArgs: string[] = [],
): string {
  fs.mkdirSync(path.dirname(fakePiPath), { recursive: true });
  fs.writeFileSync(
    fakePiPath,
    `#!${process.execPath}\nif (process.argv.includes("--version")) {\n  console.log("v42.5.0");\n  process.exit(0);\n}\nif (process.argv.includes("--list-models")) {\n  console.log("provider  model       context  max-out  thinking  images");\n  console.log("fake-provider  fake-model  128K     32K      yes       yes");\n  process.exit(0);\n}\nprocess.argv.push(...${JSON.stringify(extraArgs)});\nrequire(${JSON.stringify(path.join(repoRoot, "dist/main/pi/fakeRpc/fakeRpcServer.js"))});\n`,
    { mode: 0o755 },
  );
  return fakePiPath;
}

function createLoginEnvShell(shellPath: string, pathPrefix: string): string {
  fs.mkdirSync(path.dirname(shellPath), { recursive: true });
  fs.writeFileSync(
    shellPath,
    `#!${process.execPath}\nconst path = require("node:path");\nif (process.argv[2] === "-lic" && (process.argv[3] || "").includes("__PI_DECK_ENV_START__")) {\n  process.stdout.write("shell startup noise\\n");\n  process.stdout.write("__PI_DECK_ENV_START__\\0");\n  for (const [key, value] of Object.entries(process.env)) {\n    if (key !== "PATH") process.stdout.write(key + "=" + value + "\\0");\n  }\n  process.stdout.write("PATH=" + ${JSON.stringify(pathPrefix)} + path.delimiter + (process.env.PATH || "") + "\\0");\n  process.stdout.write("AWS_PROFILE=deck-e2e\\0");\n  process.stdout.write("__PI_DECK_ENV_END__\\0");\n  process.exit(0);\n}\nconsole.error("unexpected shell args " + process.argv.slice(2).join(" "));\nprocess.exit(2);\n`,
    { mode: 0o755 },
  );
  return shellPath;
}

function fakeRealModeEnv(options: {
  root: string;
  projectCwd?: string;
  agentDir: string;
  userDataDir?: string;
  testPickProjectCwd?: string;
  testPickProjectCwds?: string[];
  fakePiArgs?: string[];
  fakePiCwdLog?: string;
  modelDiscoveryBarrierDir?: string;
  testHideAttachedSessionIds?: boolean;
}): NodeJS.ProcessEnv {
  const userDataDir =
    options.userDataDir ?? path.join(options.root, "user-data");
  fs.mkdirSync(userDataDir, { recursive: true });
  const settingsPath = path.join(userDataDir, "settings.json");
  const existingSettings = fs.existsSync(settingsPath)
    ? (JSON.parse(fs.readFileSync(settingsPath, "utf8")) as Record<
        string,
        unknown
      >)
    : {};
  fs.writeFileSync(
    settingsPath,
    `${JSON.stringify(
      {
        theme: "system",
        maxRunningSessions: 4,
        warmWorkerLimit: 1,
        enableLoginShellEnvCapture: false,
        ...existingSettings,
      },
      null,
      2,
    )}\n`,
  );
  return {
    PI_DECK_E2E_TEST: "1",
    PI_DECK_BACKEND: "real",
    PI_DECK_PI_BINARY: createFakePiBinary(options.root, options.fakePiArgs),
    ...(options.projectCwd ? { PI_DECK_PROJECT_CWD: options.projectCwd } : {}),
    PI_CODING_AGENT_DIR: options.agentDir,
    PI_DECK_HOME: path.join(options.root, "pideck-home"),
    PI_DECK_USER_DATA_DIR: userDataDir,
    ...(options.testPickProjectCwd
      ? { PI_DECK_TEST_PICK_PROJECT_CWD: options.testPickProjectCwd }
      : {}),
    ...(options.testPickProjectCwds
      ? {
          PI_DECK_TEST_PICK_PROJECT_CWDS: JSON.stringify(
            options.testPickProjectCwds,
          ),
        }
      : {}),
    ...(options.fakePiCwdLog
      ? { PI_DECK_TEST_FAKE_PI_CWD_LOG: options.fakePiCwdLog }
      : {}),
    ...(options.modelDiscoveryBarrierDir === undefined
      ? {}
      : {
          PI_DECK_TEST_MODEL_DISCOVERY_BARRIER_DIR:
            options.modelDiscoveryBarrierDir,
        }),
    ...(options.testHideAttachedSessionIds
      ? { PI_DECK_TEST_HIDE_ATTACHED_SESSION_IDS: "1" }
      : {}),
  };
}

interface CachedSessionRef {
  sessionFile: string;
  sessionId?: string;
  title?: string;
  messageCount?: number;
  preview?: string;
}

interface PersistedSessionRef extends CachedSessionRef {
  workspaceId?: string;
  projectId?: string;
}

function canonicalSessionIdentity(sessionFile: string): string {
  let candidate = path.resolve(sessionFile);
  const missingSegments: string[] = [];
  for (;;) {
    try {
      return path.join(fs.realpathSync(candidate), ...missingSegments);
    } catch {
      const parent = path.dirname(candidate);
      if (parent === candidate) return path.resolve(sessionFile);
      missingSegments.unshift(path.basename(candidate));
      candidate = parent;
    }
  }
}

function persistedSessionRefs(storeFile: string): PersistedSessionRef[] {
  if (!fs.existsSync(storeFile)) return [];
  const store = JSON.parse(fs.readFileSync(storeFile, "utf8")) as {
    sessionRefs?: PersistedSessionRef[];
  };
  return (store.sessionRefs ?? []).map((ref) => ({
    ...ref,
    sessionFile: canonicalSessionIdentity(ref.sessionFile),
  }));
}

function canonicalSessionIdentities(sessionFiles: string[]): string[] {
  return sessionFiles.map(canonicalSessionIdentity);
}

function cachedSessionRef(home: string, sessionFile: string): CachedSessionRef {
  const store = JSON.parse(
    fs.readFileSync(path.join(home, "projects.json"), "utf8"),
  ) as { sessionRefs?: CachedSessionRef[] };
  const canonicalSessionFile = fs.realpathSync(sessionFile);
  const ref = store.sessionRefs?.find(
    (candidate) => candidate.sessionFile === canonicalSessionFile,
  );
  if (ref === undefined) {
    throw new Error(
      `Missing cached session metadata for ${canonicalSessionFile}`,
    );
  }
  return ref;
}

async function expectHealthyPreload(page: Page): Promise<void> {
  await expect(page.getByText("Preload error")).toHaveCount(0);
  await expect(
    page.locator('.workspace[data-load-state="ready"]'),
  ).toBeVisible();
}

async function setStableScrollOffset(
  locator: Locator,
  requestedTop: number,
): Promise<number> {
  await expect
    .poll(() =>
      locator.evaluate((element) =>
        Math.max(0, element.scrollHeight - element.clientHeight),
      ),
    )
    .toBeGreaterThan(100);

  const scrollTop = await locator.evaluate((element, target) => {
    const maxScrollTop = Math.max(
      0,
      element.scrollHeight - element.clientHeight,
    );
    element.scrollTop = Math.min(target, maxScrollTop);
    element.dispatchEvent(new Event("scroll", { bubbles: true }));
    return Math.round(element.scrollTop);
  }, requestedTop);

  expect(scrollTop).toBeGreaterThan(100);
  await expect
    .poll(() => locator.evaluate((element) => Math.round(element.scrollTop)))
    .toBe(scrollTop);
  return scrollTop;
}

interface TimelineNavigationFixture {
  page: Page;
  timeline: Locator;
  activityGroup: Locator;
}

interface TimelineScrollSample {
  top: number;
  bottomDistance: number;
}

interface TimelineNativeKeydownReceipt {
  key: string;
  defaultPrevented: boolean;
}

interface TimelineNativeInputDiagnostics {
  documentHasFocus: boolean;
  visibilityState: DocumentVisibilityState;
  isVisible: boolean;
  timelineOwnsActiveElement: boolean;
  activeElement: string | null;
  overflowY: string;
  clientHeight: number;
  scrollHeight: number;
  scrollTop: number;
  scrollEvents: number;
  keydownCount: number;
  lastKeydown: TimelineNativeKeydownReceipt | null;
}

const TIMELINE_NATIVE_INPUT_TRACE = "__piDeckTimelineNativeInputTrace";

async function timelineNativeInputDiagnostics(
  timeline: Locator,
): Promise<TimelineNativeInputDiagnostics> {
  return timeline.evaluate((element, traceKey) => {
    type InputTrace = {
      scrollEvents: number;
      keydownCount: number;
      lastKeydown: TimelineNativeKeydownReceipt | null;
    };
    const trace = (element as HTMLElement & { [key: string]: InputTrace })[
      traceKey
    ];
    const style = getComputedStyle(element);
    const rect = element.getBoundingClientRect();
    return {
      documentHasFocus: document.hasFocus(),
      visibilityState: document.visibilityState,
      isVisible:
        style.display !== "none" &&
        style.visibility !== "hidden" &&
        rect.width > 0 &&
        rect.height > 0,
      timelineOwnsActiveElement: element.contains(document.activeElement),
      activeElement: document.activeElement?.tagName ?? null,
      overflowY: style.overflowY,
      clientHeight: element.clientHeight,
      scrollHeight: element.scrollHeight,
      scrollTop: element.scrollTop,
      scrollEvents: trace?.scrollEvents ?? 0,
      keydownCount: trace?.keydownCount ?? 0,
      lastKeydown: trace?.lastKeydown ?? null,
    };
  }, TIMELINE_NATIVE_INPUT_TRACE);
}

async function attachTimelineNativeInputDiagnostics(
  timeline: Locator,
  name: string,
): Promise<void> {
  await test.info().attach(name, {
    body: JSON.stringify(
      await timelineNativeInputDiagnostics(timeline),
      null,
      2,
    ),
    contentType: "application/json",
  });
}

function timelineNativeInputReady(
  diagnostics: TimelineNativeInputDiagnostics,
): boolean {
  const range = diagnostics.scrollHeight - diagnostics.clientHeight;
  return (
    diagnostics.documentHasFocus &&
    diagnostics.visibilityState === "visible" &&
    diagnostics.isVisible &&
    diagnostics.timelineOwnsActiveElement &&
    (diagnostics.overflowY === "auto" || diagnostics.overflowY === "scroll") &&
    diagnostics.clientHeight > 0 &&
    range > 50
  );
}

async function assertTimelineNativeInputReady(
  timeline: Locator,
): Promise<void> {
  try {
    await expect
      .poll(async () =>
        timelineNativeInputReady(
          await timelineNativeInputDiagnostics(timeline),
        ),
      )
      .toBe(true);
  } catch (error) {
    await attachTimelineNativeInputDiagnostics(
      timeline,
      "timeline-native-input-not-ready",
    );
    throw error;
  }
}

async function pressTimelineNativeKey(
  page: Page,
  timeline: Locator,
  key: "PageUp" | "End",
): Promise<void> {
  const before = await timelineNativeInputDiagnostics(timeline);
  await page.keyboard.press(key);
  // The document-bubble receipt is committed in a microtask after React's
  // root-bubble handler has had its final chance to prevent the default.
  await timeline.evaluate(
    () => new Promise<void>((resolve) => queueMicrotask(resolve)),
  );
  const after = await timelineNativeInputDiagnostics(timeline);
  const receipt = after.lastKeydown;
  if (
    after.keydownCount > before.keydownCount &&
    receipt?.key === key &&
    receipt.defaultPrevented === false
  ) {
    return;
  }

  await attachTimelineNativeInputDiagnostics(
    timeline,
    `timeline-native-${key.toLowerCase()}-receipt`,
  );
  throw new Error(
    `Timeline did not receive a fresh unprevented native ${key} keydown (before count: ${before.keydownCount}, after count: ${after.keydownCount}, before scroll events: ${before.scrollEvents}, after: ${after.scrollEvents}, receipt: ${JSON.stringify(receipt)}).`,
  );
}

async function expectTimelineNativePageUp(
  page: Page,
  timeline: Locator,
  previousTop: number,
): Promise<void> {
  await pressTimelineNativeKey(page, timeline, "PageUp");
  try {
    await expect
      .poll(async () => (await timelineScrollSample(timeline)).top)
      .toBeLessThan(previousTop - 50);
  } catch (error) {
    await attachTimelineNativeInputDiagnostics(
      timeline,
      "timeline-native-pageup-no-displacement",
    );
    throw error;
  }
}

async function withTimelineNativeInputFixture(
  fixtureName: string,
  run: (fixture: TimelineNavigationFixture) => Promise<void>,
): Promise<void> {
  const root = fs.mkdtempSync(
    path.join(os.tmpdir(), `pi-deck-e2e-${fixtureName}-`),
  );
  const projectCwd = path.join(root, "project");
  const agentDir = path.join(root, "agent");
  fs.mkdirSync(projectCwd, { recursive: true });
  fs.mkdirSync(agentDir, { recursive: true });

  // This native-input fixture requires a visible, focused renderer. Other E2E
  // fixtures intentionally use hidden windows; this one is specifically for
  // real native keyboard and scrollbar input.
  const { app, page } = await launchPiDeck({
    ...fakeRealModeEnv({
      root,
      projectCwd,
      agentDir,
      fakePiArgs: ["--prompt-scenario", "tool", "--stream-delay-ms", "1"],
    }),
    PI_DECK_E2E_HIDE_WINDOWS: "0",
  });
  try {
    await page.setViewportSize({ width: 920, height: 500 });
    await expectHealthyPreload(page);
    await enterSessionDetail(page);
    const prompt = `${fixtureName} timeline navigation`;
    await page.getByLabel("Prompt text").fill(prompt);
    await page.getByRole("button", { name: "Send" }).click();
    await expect(page.getByText(`Fake response to: ${prompt}`)).toBeVisible();
    // Visible response text precedes the fake backend's terminal event. Wait
    // for the idle composer so no final React commit races fixture setup.
    await expect(page.getByRole("button", { name: "Send" })).toBeVisible();

    const timeline = page.locator(".timeline-scroll");
    const activityGroup = timeline.locator(".agent-activity-group").first();
    await expect(activityGroup).toBeVisible();
    await timeline.evaluate(async (element) => {
      const content = element.querySelector<HTMLElement>(".timeline-content");
      if (content === null) {
        throw new Error("Missing timeline content wrapper.");
      }

      // Retire the existing scroll node and build the synthetic history before
      // Chromium creates the one that native keyboard and scrollbar input use.
      // Growing a rendered scroll node from non-scrollable to thousands of
      // pixels can leave native input using its pre-fixture bounds even though
      // DOM metrics and programmatic scrolling expose the new range.
      const previousDisplay = element.style.display;
      element.style.display = "none";
      await new Promise<void>((resolve) =>
        requestAnimationFrame(() => resolve()),
      );

      // Browser scroll anchoring would mask which application scroll owner won.
      element.style.overflowAnchor = "none";
      for (const row of content.querySelectorAll<HTMLElement>(
        ".timeline-row, .agent-activity-row, .diagnostic-message",
      )) {
        row.style.contentVisibility = "visible";
      }

      const makeRows = (position: "earlier" | "later", count: number) => {
        const fragment = document.createDocumentFragment();
        for (let index = 0; index < count; index += 1) {
          const row = document.createElement("div");
          row.className = "timeline-row";
          row.style.height = "96px";
          row.style.contentVisibility = "visible";
          row.textContent = `${position} history row ${index}`;
          fragment.append(row);
        }
        return fragment;
      };

      content.prepend(makeRows("earlier", 14));
      content.append(makeRows("later", 18));
      await new Promise<void>((resolve) =>
        requestAnimationFrame(() => resolve()),
      );
      element.style.display = previousDisplay;
      await new Promise<void>((resolve) =>
        requestAnimationFrame(() => resolve()),
      );
    });
    await expect
      .poll(() => timeline.evaluate((element) => element.scrollHeight))
      .toBeGreaterThan(2_500);
    await expectTimelineAtBottom(timeline);

    // Do not treat DOM focus alone as native-input readiness. The named
    // keyboard test polls focus, visibility, and a scroll range before it
    // expects browser-default movement and validates each keydown receipt.
    await timeline.evaluate((element, traceKey) => {
      type InputTrace = {
        scrollEvents: number;
        keydownCount: number;
        lastKeydown: TimelineNativeKeydownReceipt | null;
      };
      const trace: InputTrace = {
        scrollEvents: 0,
        keydownCount: 0,
        lastKeydown: null,
      };
      (element as HTMLElement & { [key: string]: InputTrace })[traceKey] =
        trace;
      element.addEventListener("scroll", () => {
        trace.scrollEvents += 1;
      });
      document.addEventListener("keydown", (event) => {
        if (
          (event.key !== "PageUp" && event.key !== "End") ||
          !(event.target instanceof Node) ||
          !element.contains(event.target)
        ) {
          return;
        }
        const key = event.key;
        queueMicrotask(() => {
          trace.keydownCount += 1;
          trace.lastKeydown = {
            key,
            defaultPrevented: event.defaultPrevented,
          };
        });
      });
    }, TIMELINE_NATIVE_INPUT_TRACE);

    await run({ page, timeline, activityGroup });
  } finally {
    await app.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
}

async function timelineScrollSample(
  timeline: Locator,
): Promise<TimelineScrollSample> {
  return timeline.evaluate((element) => ({
    top: element.scrollTop,
    bottomDistance: Math.max(
      0,
      element.scrollHeight - element.scrollTop - element.clientHeight,
    ),
  }));
}

async function expectTimelineAtBottom(timeline: Locator): Promise<void> {
  await expect
    .poll(async () => (await timelineScrollSample(timeline)).bottomDistance)
    .toBeLessThanOrEqual(1);
}

async function waitForTimelineScrollToSettle(
  timeline: Locator,
): Promise<number> {
  return timeline.evaluate(async (element) => {
    let previousTop = element.scrollTop;
    let stableFrames = 0;
    for (let frame = 0; frame < 120; frame += 1) {
      await new Promise<void>((resolve) =>
        requestAnimationFrame(() => resolve()),
      );
      const currentTop = element.scrollTop;
      stableFrames =
        Math.abs(currentTop - previousTop) <= 0.5 ? stableFrames + 1 : 0;
      if (stableFrames >= 6) return currentTop;
      previousTop = currentTop;
    }
    throw new Error("Timeline scrolling did not settle within 120 frames.");
  });
}

async function appendTimelineGrowthAndSample(
  timeline: Locator,
  label: string,
): Promise<{ before: TimelineScrollSample; samples: TimelineScrollSample[] }> {
  return timeline.evaluate(async (element, growthLabel) => {
    const sample = (): TimelineScrollSample => ({
      top: element.scrollTop,
      bottomDistance: Math.max(
        0,
        element.scrollHeight - element.scrollTop - element.clientHeight,
      ),
    });
    const content = element.querySelector<HTMLElement>(".timeline-content");
    if (content === null) {
      throw new Error("Missing timeline content wrapper.");
    }
    const before = sample();
    const growth = document.createElement("div");
    growth.dataset.timelineGrowth = growthLabel;
    growth.style.height = "180px";
    content.append(growth);

    const samples: TimelineScrollSample[] = [];
    for (let index = 0; index < 12; index += 1) {
      await new Promise<void>((resolve) =>
        requestAnimationFrame(() => resolve()),
      );
      samples.push(sample());
    }
    return { before, samples };
  }, label);
}

function expectTimelineReaderKeptPosition(
  result: Awaited<ReturnType<typeof appendTimelineGrowthAndSample>>,
): void {
  expect(
    result.samples.every(
      (sample) => Math.abs(sample.top - result.before.top) <= 1,
    ),
  ).toBe(true);
  expect(result.samples.at(-1)?.bottomDistance).toBeGreaterThan(
    result.before.bottomDistance + 150,
  );
}

function expectTimelineFollowedGrowth(
  result: Awaited<ReturnType<typeof appendTimelineGrowthAndSample>>,
): void {
  expect(
    result.samples.slice(-6).every((sample) => sample.bottomDistance <= 1),
  ).toBe(true);
}

async function expectAllWorkLaunch(page: Page): Promise<void> {
  const route = page.locator(
    '.workspace[data-primary-view="work"][data-work-scope="all"]',
  );
  await expect(route).toBeVisible();
  await expect(
    route.getByRole("heading", { name: "All Work", exact: true }),
  ).toBeVisible();
  await expect(route.locator(".surface-title")).toHaveText("All Work");
  await expect(route.locator(".usage-toggle")).toHaveCount(0);
  await expect(route.locator(".activity-inbox-close")).toHaveCount(0);
  await expect(
    route.getByRole("button", { name: /^Close .*Work$/ }),
  ).toHaveCount(0);
}

function sidebarNewSessionButton(page: Page) {
  return page
    .getByLabel("Sessions", { exact: true })
    .getByRole("button", { name: "New session", exact: true });
}

function workspaceWorkNewSessionButton(page: Page) {
  return page.getByTestId("workspace-work-new-session");
}

async function expectWorkspaceWorkNewSessionKeyboardFocus(
  page: Page,
): Promise<void> {
  const action = workspaceWorkNewSessionButton(page);
  await page.getByLabel("Current Work scope").focus();
  await page.keyboard.press("Shift+Tab");
  await expect(action).toBeFocused();
  expect(
    await action.evaluate((button) => button.matches(":focus-visible")),
  ).toBe(true);
  await expect(action).toHaveCSS("outline-width", "2px");
  await expect(action).toHaveCSS("outline-style", "solid");
  await expect(action).toHaveCSS("outline-offset", "2px");
  const focusColor = await action.evaluate((button) => {
    const probe = document.createElement("span");
    probe.style.color = "var(--color-focus)";
    button.append(probe);
    const color = getComputedStyle(probe).color;
    probe.remove();
    return color;
  });
  await expect(action).toHaveCSS("outline-color", focusColor);
}

async function expectWorkspaceWorkNewSessionNarrowGeometry(
  page: Page,
): Promise<void> {
  const action = workspaceWorkNewSessionButton(page);
  await expect
    .poll(() =>
      action.evaluate((button) => {
        const headerCopy = document.querySelector(
          ".activity-inbox-header-copy",
        );
        if (headerCopy === null) return false;

        const actionBounds = button.getBoundingClientRect();
        const headerCopyBounds = headerCopy.getBoundingClientRect();
        // A 2px outline with a 2px offset must remain inside the viewport.
        return (
          Math.round(actionBounds.left) === Math.round(headerCopyBounds.left) &&
          actionBounds.top >= headerCopyBounds.bottom + 13.5 &&
          actionBounds.height >= 36 &&
          actionBounds.left >= 4 &&
          actionBounds.right <= window.innerWidth - 4
        );
      }),
    )
    .toBe(true);
}

async function enterSessionDetail(page: Page): Promise<void> {
  const newSession = sidebarNewSessionButton(page);
  await expect(newSession).toBeVisible();
  await newSession.click();
  await expect(
    page.locator('.workspace[data-primary-view="session"]'),
  ).toBeVisible();
  await expect(page.getByLabel("Prompt text")).toBeVisible();
}

async function captureWindowOpenCalls(page: Page): Promise<void> {
  await page.evaluate(() => {
    (
      window as unknown as { __piDeckOpenedUrls: unknown[] }
    ).__piDeckOpenedUrls = [];
    window.open = ((url?: string | URL, target?: string, features?: string) => {
      (
        window as unknown as {
          __piDeckOpenedUrls: Array<{
            url: string;
            target: string | undefined;
            features: string | undefined;
          }>;
        }
      ).__piDeckOpenedUrls.push({
        url: url === undefined ? "" : String(url),
        target,
        features,
      });
      return null;
    }) as typeof window.open;
  });
}

async function windowOpenCalls(page: Page): Promise<
  Array<{
    url: string;
    target: string | undefined;
    features: string | undefined;
  }>
> {
  return page.evaluate(
    () =>
      (
        window as unknown as {
          __piDeckOpenedUrls?: Array<{
            url: string;
            target: string | undefined;
            features: string | undefined;
          }>;
        }
      ).__piDeckOpenedUrls ?? [],
  );
}

async function expectWorkRoute(page: Page, scope: string): Promise<void> {
  const route = page.locator('.workspace[data-primary-view="work"]');
  await expect(route).toBeVisible();
  await expect(route).toHaveAttribute("data-work-scope", scope);
}

async function expectRuntimeIds(
  page: Page,
  runtimeIds: readonly string[],
): Promise<void> {
  const attachedIds = await page.evaluate(
    async (ids) => {
      const statuses = await Promise.all(
        ids.map((runtimeId) =>
          window.piDeck.chat.getRuntimeStatus({ runtimeId }),
        ),
      );
      return statuses.map((status) => status.runtimeId);
    },
    [...runtimeIds],
  );
  expect(attachedIds).toEqual([...runtimeIds]);
}

function writePiSessionFixture(options: {
  sessionFile: string;
  sessionId: string;
  projectCwd: string;
}): void {
  fs.mkdirSync(path.dirname(options.sessionFile), { recursive: true });
  fs.writeFileSync(
    options.sessionFile,
    `${JSON.stringify({
      type: "session",
      version: 3,
      id: options.sessionId,
      timestamp: "2026-08-01T00:00:00.000Z",
      cwd: options.projectCwd,
    })}\n`,
  );
}

async function sidebarHoverBackgroundColor(action: Locator): Promise<string> {
  return action.evaluate((button) => {
    const probe = document.createElement("span");
    probe.style.backgroundColor = "var(--color-surface-hover)";
    button.append(probe);
    const color = getComputedStyle(probe).backgroundColor;
    probe.remove();
    return color;
  });
}

async function expectSidebarSecondaryActionsAligned(page: Page): Promise<void> {
  const sidebar = page.getByLabel("Sessions", { exact: true });
  const actions = [
    sidebar.getByRole("button", { name: "New workspace…", exact: true }),
    sidebar.getByRole("button", {
      name: "Add existing session…",
      exact: true,
    }),
    sidebar.getByRole("button", { name: /^Archived/ }),
  ];
  await expect(sidebar).toBeVisible();
  for (const action of actions) {
    await expect(action).toBeVisible();
    await expect(action).toBeEnabled();
    await expect(action).toHaveCSS("justify-content", "flex-start");
  }

  const actionGeometry = await Promise.all(
    actions.map((action) =>
      action.evaluate((button) => {
        const buttonBounds = button.getBoundingClientRect();
        const iconBounds = button.querySelector("svg")?.getBoundingClientRect();
        if (iconBounds === undefined) {
          throw new Error("Sidebar action is missing its icon.");
        }
        const styles = getComputedStyle(button);
        return {
          buttonLeft: Math.round(buttonBounds.left),
          buttonWidth: Math.round(buttonBounds.width),
          buttonHeight: Math.round(buttonBounds.height),
          iconInset: Math.round(iconBounds.left - buttonBounds.left),
          fontSize: styles.fontSize,
          fontWeight: styles.fontWeight,
          lineHeight: styles.lineHeight,
          paddingInlineStart: styles.paddingInlineStart,
        };
      }),
    ),
  );
  const [newWorkspaceGeometry] = actionGeometry;
  if (newWorkspaceGeometry === undefined) {
    throw new Error("Sidebar actions are missing.");
  }

  for (const geometry of actionGeometry) {
    expect(geometry.buttonLeft).toBe(newWorkspaceGeometry.buttonLeft);
    expect(geometry.buttonWidth).toBe(newWorkspaceGeometry.buttonWidth);
    expect(geometry.buttonHeight).toBe(newWorkspaceGeometry.buttonHeight);
    expect(geometry.iconInset).toBe(newWorkspaceGeometry.iconInset);
    expect(geometry.fontSize).toBe(newWorkspaceGeometry.fontSize);
    expect(geometry.fontWeight).toBe(newWorkspaceGeometry.fontWeight);
    expect(geometry.lineHeight).toBe(newWorkspaceGeometry.lineHeight);
    expect(geometry.paddingInlineStart).toBe(
      newWorkspaceGeometry.paddingInlineStart,
    );
  }
}

async function createWorkspaceInUi(page: Page, name: string): Promise<void> {
  await page.getByRole("button", { name: "New workspace…" }).click();
  const dialog = page.getByTestId("workspace-create-dialog");
  await expect(dialog).toBeVisible();
  await dialog.getByLabel("Workspace name").fill(name);
  await dialog.getByRole("button", { name: "Create workspace" }).click();
  const workspace = page.getByRole("button", { name: `Workspace: ${name}` });
  await expect(workspace).toHaveAttribute("aria-current", "page");
  await expect(
    workspace.locator(".workspace-tree-active-indicator"),
  ).toBeVisible();
}

async function openWorkspaceActions(page: Page, name: string): Promise<void> {
  await page
    .getByRole("button", { name: `Workspace actions for ${name}` })
    .click();
}

async function expectWorkspaceActionsMenuLayout(
  page: Page,
  name: string,
): Promise<void> {
  const trigger = page.getByRole("button", {
    name: `Workspace actions for ${name}`,
  });
  const menu = page.getByRole("menu", {
    name: `Workspace actions for ${name}`,
  });
  await expect(menu).toBeVisible();
  await expect(menu).toHaveCSS("display", "grid");
  await expect(menu).not.toHaveClass(/workspace-tree-actions/);

  const items = [
    page.getByRole("menuitem", { name: "View Work" }),
    page.getByRole("menuitem", { name: "Rename workspace" }),
    page.getByRole("menuitem", { name: "Archive workspace" }),
  ];
  for (const item of items) {
    await expect(item).toBeVisible();
  }
  await expect(items[2]!).toHaveCSS("justify-content", "flex-start");

  const triggerBounds = await trigger.boundingBox();
  const menuBounds = await menu.boundingBox();
  const itemBounds = await Promise.all(items.map((item) => item.boundingBox()));
  if (!triggerBounds || !menuBounds || itemBounds.some((bounds) => !bounds)) {
    throw new Error(`Workspace actions menu for ${name} has no bounding box`);
  }

  const viewport = await page.evaluate(() => ({
    height: window.innerHeight,
    width: window.innerWidth,
  }));
  expect(menuBounds.x).toBeGreaterThanOrEqual(0);
  expect(menuBounds.y).toBeGreaterThanOrEqual(0);
  expect(menuBounds.x + menuBounds.width).toBeLessThanOrEqual(viewport.width);
  expect(menuBounds.y + menuBounds.height).toBeLessThanOrEqual(viewport.height);
  expect(menuBounds.width).toBeLessThanOrEqual(260);
  expect(triggerBounds.x).toBeGreaterThanOrEqual(menuBounds.x);
  expect(triggerBounds.x).toBeLessThanOrEqual(menuBounds.x + menuBounds.width);

  const concreteItemBounds = itemBounds as Array<
    NonNullable<(typeof itemBounds)[number]>
  >;
  concreteItemBounds.forEach((bounds) => {
    expect(bounds.x).toBeGreaterThanOrEqual(menuBounds.x);
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(
      menuBounds.x + menuBounds.width,
    );
    expect(bounds.height).toBeGreaterThan(20);
  });
  for (let index = 1; index < concreteItemBounds.length; index += 1) {
    const previous = concreteItemBounds[index - 1]!;
    const current = concreteItemBounds[index]!;
    expect(current.y).toBeGreaterThanOrEqual(previous.y + previous.height);
  }
}

async function selectWorkspaceInUi(page: Page, name: string): Promise<void> {
  const workspace = page.getByRole("button", { name: `Workspace: ${name}` });
  await workspace.click();
  await expect(workspace).toHaveAttribute("aria-current", "page");
  await expect(
    workspace.locator(".workspace-tree-active-indicator"),
  ).toBeVisible();
}

async function pasteTinyImageAttachment(
  page: Page,
  fileName = "draft-image.png",
): Promise<void> {
  const base64 = tinyPngBase64();
  const prompt = page.getByLabel("Prompt text");
  const promptValue = await prompt.inputValue();
  await prompt.focus();
  const paste = await page.evaluate(
    ({ base64, fileName }) => {
      const textarea = document.querySelector<HTMLTextAreaElement>(
        'textarea[aria-label="Prompt text"]',
      );
      if (textarea === null) throw new Error("Prompt text area not found.");
      const bytes = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
      const file = new File([bytes], fileName, { type: "image/png" });
      const dataTransfer = new DataTransfer();
      dataTransfer.items.add(file);
      const pasteEvent = new ClipboardEvent("paste", {
        bubbles: true,
        cancelable: true,
      });
      // Define the fixture payload directly instead of relying on synthetic
      // ClipboardEvent initializer or OS clipboard behavior.
      Object.defineProperty(pasteEvent, "clipboardData", {
        value: dataTransfer,
      });
      const dispatched = textarea.dispatchEvent(pasteEvent);
      const pastedFile = dataTransfer.files.item(0);
      return {
        defaultPrevented: pasteEvent.defaultPrevented,
        dispatched,
        fileCount: dataTransfer.files.length,
        fileName: pastedFile?.name,
        mimeType: pastedFile?.type,
      };
    },
    { base64, fileName },
  );
  expect(paste).toEqual({
    defaultPrevented: true,
    dispatched: false,
    fileCount: 1,
    fileName,
    mimeType: "image/png",
  });
  await expect(prompt).toHaveValue(promptValue);
  await expect(page.locator(".composer .attachment-chip")).toContainText(
    fileName,
  );
}

async function confirmDeleteSessionDialog(
  page: Page,
  confirmLabel:
    | "Delete session"
    | "Stop and delete"
    | "Discard draft and delete",
  disclosedConsequence?: string,
): Promise<void> {
  const dialog = page.getByTestId("session-delete-dialog");
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText("unlike Remove from workspace");
  if (disclosedConsequence !== undefined) {
    await expect(dialog).toContainText(disclosedConsequence);
  }
  await dialog.getByRole("button", { name: confirmLabel, exact: true }).click();
}

async function selectPromptDestinationInUi(
  page: Page,
  destination: "parent" | "newTaskSession",
): Promise<void> {
  const promptDestination = page.getByLabel("Prompt destination");
  await promptDestination.selectOption(destination);
  await expect(promptDestination).toHaveValue(destination);
}

test("New Session draft shows and commits inline workspace ownership", async () => {
  const root = fs.mkdtempSync(
    path.join(os.tmpdir(), "pi-deck-e2e-draft-workspace-"),
  );
  const projectCwd = path.join(root, "default-project");
  const agentDir = path.join(root, "agent");
  const userDataDir = path.join(root, "user-data");
  const modelDiscoveryBarrierDir = path.join(root, "model-discovery-barrier");
  const imageTraceFile = path.join(root, "image-delivery-trace.log");
  fs.mkdirSync(projectCwd, { recursive: true });
  fs.mkdirSync(userDataDir, { recursive: true });
  fs.writeFileSync(
    path.join(userDataDir, "settings.json"),
    `${JSON.stringify({ theme: "light" })}\n`,
  );

  const { app, page } = await launchPiDeck(
    fakeRealModeEnv({
      root,
      projectCwd,
      agentDir,
      userDataDir,
      // The target inventory stays held until this test explicitly releases
      // it; no timer can accidentally let first-send materialize early.
      modelDiscoveryBarrierDir,
      fakePiArgs: ["--include-usage", "--fixture-trace-file", imageTraceFile],
    }),
  );
  try {
    await expectHealthyPreload(page);
    await expectAllWorkLaunch(page);
    await expect
      .poll(() => fs.existsSync(path.join(modelDiscoveryBarrierDir, "started")))
      .toBe(true);
    // Ignore the bootstrap project's probe. Rootless Alpha/Beta share the
    // managed runtime cwd; the marker proves that context, not a unique
    // workspace ID. Owner-bound request units and committed identity below
    // separately check workspace routing.
    fs.rmSync(path.join(modelDiscoveryBarrierDir, "started"));
    await createWorkspaceInUi(page, "Inline Alpha");
    await createWorkspaceInUi(page, "Inline Beta");
    const workspaceIds = await page.evaluate(async () => {
      const result = await window.piDeck.workspaces.list();
      const defaultWorkspace = result.workspaces.find(
        (workspace) => workspace.isDefault === true,
      );
      if (defaultWorkspace === undefined) {
        throw new Error("Default workspace not found.");
      }
      return {
        ...Object.fromEntries(
          result.workspaces.map((workspace) => [workspace.name, workspace.id]),
        ),
        default: defaultWorkspace.id,
      };
    });
    expect(workspaceIds["Inline Alpha"]).toEqual(expect.any(String));
    expect(workspaceIds["Inline Beta"]).toEqual(expect.any(String));
    expect(workspaceIds.default).toEqual(expect.any(String));
    await page.getByRole("button", { name: "All Work" }).click();
    await expectAllWorkLaunch(page);
    await expect(workspaceWorkNewSessionButton(page)).toHaveCount(0);

    await sidebarNewSessionButton(page).click();
    await expect(
      page.locator('.workspace[data-primary-view="session"]'),
    ).toBeVisible();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    const globalWorkspace = page.getByLabel("New session workspace");
    await expect(globalWorkspace).toBeVisible();
    await expect(globalWorkspace).toHaveValue(workspaceIds.default!);
    await globalWorkspace.focus();
    await expect(globalWorkspace).toBeFocused();
    await expect(page.getByTestId("session-origin-back")).toHaveAttribute(
      "aria-label",
      "Back to All Work",
    );

    const prompt = page.getByLabel("Prompt text");
    await prompt.fill("global draft follows inline ownership");
    await pasteTinyImageAttachment(page);
    await globalWorkspace.selectOption({ label: "Inline Alpha" });
    await expect(globalWorkspace).toHaveValue(workspaceIds["Inline Alpha"]!);
    await expect(prompt).toHaveValue("global draft follows inline ownership");
    await expect(page.locator(".composer .attachment-chip")).toContainText(
      "draft-image.png",
    );
    await expect(page.getByTestId("session-origin-back")).toHaveAttribute(
      "aria-label",
      "Back to All Work",
    );
    const targetCwd = fs.realpathSync(
      path.join(root, "pideck-home", "runtime-context"),
    );
    await expect
      .poll(() =>
        fs.existsSync(path.join(modelDiscoveryBarrierDir, "started"))
          ? fs
              .readFileSync(
                path.join(modelDiscoveryBarrierDir, "started"),
                "utf8",
              )
              .trim()
              .split("\n")
          : [],
      )
      .toContain(targetCwd);

    await expect
      .poll(async () =>
        page.evaluate(
          async (workspaceIds) => {
            const [defaultSessions, alphaSessions, betaSessions] =
              await Promise.all([
                window.piDeck.chat.listSessions({
                  workspaceId: workspaceIds.defaultWorkspaceId,
                }),
                window.piDeck.chat.listSessions({
                  workspaceId: workspaceIds.alphaWorkspaceId,
                }),
                window.piDeck.chat.listSessions({
                  workspaceId: workspaceIds.betaWorkspaceId,
                }),
              ]);
            return {
              default: defaultSessions.sessions.length,
              alpha: alphaSessions.sessions.length,
              beta: betaSessions.sessions.length,
            };
          },
          {
            defaultWorkspaceId: workspaceIds.default!,
            alphaWorkspaceId: workspaceIds["Inline Alpha"]!,
            betaWorkspaceId: workspaceIds["Inline Beta"]!,
          },
        ),
      )
      .toEqual({ default: 0, alpha: 0, beta: 0 });

    const removeImage = page.getByRole("button", {
      name: "Remove draft-image.png",
    });
    await page.getByRole("button", { name: "Send" }).click();
    await expect(prompt).toBeDisabled();
    await expect(
      page.getByRole("button", { name: "Add attachments" }),
    ).toBeDisabled();
    await expect(removeImage).toBeDisabled();
    await expect(globalWorkspace).toBeDisabled();
    await expect(prompt).toHaveValue("global draft follows inline ownership");
    await expect(page.locator(".composer .attachment-chip")).toContainText(
      "draft-image.png",
    );
    await expect
      .poll(async () =>
        page.evaluate(
          async (workspaceId) =>
            (await window.piDeck.chat.listSessions({ workspaceId })).sessions
              .length,
          workspaceIds["Inline Alpha"]!,
        ),
      )
      .toBe(0);
    // Neither RPC discovery nor the CLI fallback may bypass the held gate.
    expect(
      fs.existsSync(path.join(modelDiscoveryBarrierDir, "completed")),
    ).toBe(false);
    fs.writeFileSync(
      path.join(modelDiscoveryBarrierDir, "release"),
      "release\n",
    );
    await expect(
      page.getByText(/Fake response to: global draft follows inline ownership/),
    ).toBeVisible({ timeout: 20_000 });
    await expect
      .poll(() =>
        fs.existsSync(imageTraceFile)
          ? fs.readFileSync(imageTraceFile, "utf8")
          : "",
      )
      .toContain("prompt_images:1");
    await expect(page.getByLabel("New session workspace")).toHaveCount(0);
    await expect(
      page.locator(".topbar .session-workspace-context"),
    ).toHaveAccessibleName("Workspace: Inline Alpha");
    const committed = await page.evaluate(async () => {
      const snapshot = await window.piDeck.chat.getSnapshot();
      const alphaSessions = await window.piDeck.chat.listSessions({
        workspaceId: snapshot.workspaceId,
      });
      return {
        workspaceId: snapshot.workspaceId,
        title: alphaSessions.sessions[0]?.title,
        count: alphaSessions.sessions.length,
      };
    });
    expect(committed).toMatchObject({
      workspaceId: workspaceIds["Inline Alpha"],
      title: "global draft follows inline ownership",
      count: 1,
    });

    await page.getByTestId("session-origin-back").click();
    await expectAllWorkLaunch(page);
    await selectWorkspaceInUi(page, "Inline Beta");
    await expect(page.locator("html")).toHaveCSS("color-scheme", "light");
    await expect(workspaceWorkNewSessionButton(page)).toBeVisible();
    await expectWorkspaceWorkNewSessionKeyboardFocus(page);
    await page.keyboard.press("Enter");
    await expect(
      page.locator('.workspace[data-primary-view="session"]'),
    ).toBeVisible();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    const scopedWorkspace = page.getByLabel("New session workspace");
    await expect(scopedWorkspace).toHaveValue(workspaceIds["Inline Beta"]!);
    await page
      .getByLabel("Prompt text")
      .fill("scoped draft can switch before first prompt");
    await scopedWorkspace.selectOption({ label: "Inline Alpha" });
    await expect(scopedWorkspace).toHaveValue(workspaceIds["Inline Alpha"]!);
    await expect(page.getByTestId("session-origin-back")).toHaveAttribute(
      "aria-label",
      "Back to Inline Beta Work",
    );
    await page.getByRole("button", { name: "Send" }).click();
    await expect(
      page.getByText(
        /Fake response to: scoped draft can switch before first prompt/,
      ),
    ).toBeVisible({ timeout: 20_000 });
    await expect
      .poll(async () =>
        page.evaluate(
          async (workspaceIds) => {
            const [alphaSessions, betaSessions] = await Promise.all([
              window.piDeck.chat.listSessions({
                workspaceId: workspaceIds.alphaWorkspaceId,
              }),
              window.piDeck.chat.listSessions({
                workspaceId: workspaceIds.betaWorkspaceId,
              }),
            ]);
            return {
              alphaTitles: alphaSessions.sessions
                .map((session) => session.title)
                .sort(),
              betaCount: betaSessions.sessions.length,
            };
          },
          {
            alphaWorkspaceId: workspaceIds["Inline Alpha"]!,
            betaWorkspaceId: workspaceIds["Inline Beta"]!,
          },
        ),
      )
      .toEqual({
        alphaTitles: [
          "global draft follows inline ownership",
          "scoped draft can switch before first prompt",
        ],
        betaCount: 0,
      });
    await page.getByTestId("session-origin-back").click();
    await expectWorkRoute(page, workspaceIds["Inline Beta"]!);

    // The workspace-header path must create in the stable scoped workspace,
    // even after a prior draft changed the active workspace before sending.
    await page.setViewportSize({ width: 320, height: 600 });
    await page.getByRole("button", { name: "Appearance: Light" }).click();
    await page
      .getByRole("menuitemradio", { name: "Dark", exact: true })
      .click();
    await expect(page.locator("html")).toHaveCSS("color-scheme", "dark");
    await expectWorkspaceWorkNewSessionKeyboardFocus(page);
    await expectWorkspaceWorkNewSessionNarrowGeometry(page);
    await page.keyboard.press("Enter");
    const headerScopedWorkspace = page.getByLabel("New session workspace");
    await expect(headerScopedWorkspace).toHaveValue(
      workspaceIds["Inline Beta"]!,
    );
    await expect(page.getByTestId("session-origin-back")).toHaveAttribute(
      "aria-label",
      "Back to Inline Beta Work",
    );
    await page
      .getByLabel("Prompt text")
      .fill("workspace header creates in its current workspace");
    await page.getByRole("button", { name: "Send" }).click();
    await expect(
      page.getByText(
        /Fake response to: workspace header creates in its current workspace/,
      ),
    ).toBeVisible({ timeout: 20_000 });
    await expect
      .poll(async () =>
        page.evaluate(async (workspaceId) => {
          const snapshot = await window.piDeck.chat.getSnapshot();
          const sessions = await window.piDeck.chat.listSessions({
            workspaceId,
          });
          return {
            activeWorkspaceId: snapshot.workspaceId,
            titles: sessions.sessions.map((session) => session.title),
          };
        }, workspaceIds["Inline Beta"]!),
      )
      .toEqual({
        activeWorkspaceId: workspaceIds["Inline Beta"],
        titles: ["workspace header creates in its current workspace"],
      });
    await page.getByTestId("session-origin-back").click();
    await expectWorkRoute(page, workspaceIds["Inline Beta"]!);
  } finally {
    fs.mkdirSync(modelDiscoveryBarrierDir, { recursive: true });
    fs.writeFileSync(
      path.join(modelDiscoveryBarrierDir, "release"),
      "release\n",
    );
    await app.close().catch(() => undefined);
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("text-only inventory rejects an image first send without creating a worker", async () => {
  const root = fs.mkdtempSync(
    path.join(os.tmpdir(), "pi-deck-e2e-text-only-first-send-"),
  );
  const projectCwd = path.join(root, "project");
  const agentDir = path.join(root, "agent");
  fs.mkdirSync(projectCwd, { recursive: true });
  fs.mkdirSync(agentDir, { recursive: true });
  const { app, page } = await launchPiDeck(
    fakeRealModeEnv({
      root,
      projectCwd,
      agentDir,
      fakePiArgs: ["--text-only-model"],
    }),
  );
  try {
    await expectHealthyPreload(page);
    await enterSessionDetail(page);
    const prompt = page.getByLabel("Prompt text");
    await prompt.fill("reject this image without starting Pi");
    await pasteTinyImageAttachment(page);
    await page.getByRole("button", { name: "Send" }).click();
    await expect(
      page.getByText("Selected model does not support image input.", {
        exact: true,
      }),
    ).toBeVisible();
    await expect(prompt).toHaveValue("reject this image without starting Pi");
    await expect(page.locator(".composer .attachment-chip")).toContainText(
      "draft-image.png",
    );
    await expect
      .poll(async () =>
        page.evaluate(
          async () => (await window.piDeck.chat.listSessions()).sessions.length,
        ),
      )
      .toBe(0);
    await expect(prompt).toBeEnabled();
    await expect(
      page.getByRole("button", { name: "Remove draft-image.png" }),
    ).toBeEnabled();
  } finally {
    await app.close().catch(() => undefined);
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("workspace overflow menu remains compact and vertical with a long workspace name", async () => {
  const root = fs.mkdtempSync(
    path.join(os.tmpdir(), "pi-deck-e2e-workspace-menu-layout-"),
  );
  const projectCwd = path.join(root, "authorized-project");
  const agentDir = path.join(root, "agent");
  fs.mkdirSync(projectCwd, { recursive: true });
  fs.mkdirSync(agentDir, { recursive: true });
  const { app, page } = await launchPiDeck(
    fakeRealModeEnv({
      root,
      projectCwd,
      agentDir,
    }),
  );
  try {
    await page.setViewportSize({ width: 800, height: 700 });
    await expectHealthyPreload(page);
    const longWorkspaceName =
      "Workspace with an extremely long name that should never stretch actions";
    await createWorkspaceInUi(page, longWorkspaceName);

    await openWorkspaceActions(page, longWorkspaceName);
    await expectWorkspaceActionsMenuLayout(page, longWorkspaceName);
    await page.keyboard.press("Escape");

    await page.setViewportSize({ width: 1280, height: 900 });
    await openWorkspaceActions(page, longWorkspaceName);
    await expectWorkspaceActionsMenuLayout(page, longWorkspaceName);
  } finally {
    await app.close().catch(() => undefined);
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("Add existing session remains a peer sidebar action across themes and narrow layouts", async () => {
  const root = fs.mkdtempSync(
    path.join(os.tmpdir(), "pi-deck-e2e-sidebar-action-alignment-"),
  );
  const projectCwd = path.join(root, "authorized-project");
  const agentDir = path.join(root, "agent");
  const userDataDir = path.join(root, "user-data");
  const sessionFile = path.join(
    agentDir,
    "sessions",
    "--sidebar-action--",
    "sidebar-action-unassigned.jsonl",
  );
  fs.mkdirSync(projectCwd, { recursive: true });
  fs.mkdirSync(agentDir, { recursive: true });
  fs.mkdirSync(userDataDir, { recursive: true });
  fs.writeFileSync(
    path.join(userDataDir, "settings.json"),
    `${JSON.stringify({ theme: "light" })}\n`,
  );
  const { app, page } = await launchPiDeck(
    fakeRealModeEnv({ root, projectCwd, agentDir, userDataDir }),
  );
  try {
    await page.setViewportSize({ width: 800, height: 700 });
    await expectHealthyPreload(page);
    await expect(page.locator("html")).toHaveCSS("color-scheme", "light");
    await expectSidebarSecondaryActionsAligned(page);

    const newWorkspace = page.getByRole("button", {
      name: "New workspace…",
      exact: true,
    });
    const addExisting = page.getByRole("button", {
      name: "Add existing session…",
      exact: true,
    });
    const lightHoverColor = await sidebarHoverBackgroundColor(newWorkspace);
    await newWorkspace.hover();
    await expect(newWorkspace).toHaveCSS("background-color", lightHoverColor);
    await addExisting.hover();
    await expect(addExisting).toHaveCSS("background-color", lightHoverColor);

    await newWorkspace.focus();
    await page.keyboard.press("Tab");
    await expect(addExisting).toBeFocused();
    expect(
      await addExisting.evaluate((button) => button.matches(":focus-visible")),
    ).toBe(true);
    await expect(addExisting).toHaveCSS("outline-width", "2px");
    await page.keyboard.press("Enter");
    const unassignedDialog = page.getByTestId("unassigned-sessions");
    const addSelected = unassignedDialog.getByRole("button", {
      name: "Add selected sessions",
    });
    await expect(unassignedDialog).toBeVisible();
    // Opening this dialog is valid when no sessions are available, so its
    // trigger intentionally has no disabled state. The confirmation action
    // is the reachable disabled control until a session is selected.
    await expect(addSelected).toBeDisabled();
    await unassignedDialog.getByLabel("Close dialog").click();

    writePiSessionFixture({
      sessionFile,
      sessionId: "sidebar-action-unassigned",
      projectCwd,
    });
    await addExisting.click();
    await expect(
      unassignedDialog.getByText("sidebar-action-unassigned"),
    ).toBeVisible();
    await unassignedDialog.getByRole("checkbox").check();
    await expect(addSelected).toBeEnabled();
    await addSelected.click();
    await expect(unassignedDialog).toHaveCount(0);

    await page.setViewportSize({ width: 320, height: 600 });
    await page.getByRole("button", { name: "Show sessions" }).click();
    await expectSidebarSecondaryActionsAligned(page);
    await page
      .getByLabel("Sessions", { exact: true })
      .getByRole("button", { name: "Hide sessions" })
      .click();

    await page.getByRole("button", { name: "Appearance: Light" }).click();
    await page
      .getByRole("menuitemradio", { name: "Dark", exact: true })
      .click();
    await expect(page.locator("html")).toHaveCSS("color-scheme", "dark");
    await page.getByRole("button", { name: "Show sessions" }).click();
    await expectSidebarSecondaryActionsAligned(page);
    const darkAddExisting = page.getByRole("button", {
      name: "Add existing session…",
      exact: true,
    });
    const darkHoverColor = await sidebarHoverBackgroundColor(newWorkspace);
    await newWorkspace.hover();
    await expect(newWorkspace).toHaveCSS("background-color", darkHoverColor);
    await darkAddExisting.hover();
    await expect(darkAddExisting).toHaveCSS("background-color", darkHoverColor);
    await newWorkspace.focus();
    await page.keyboard.press("Tab");
    await expect(darkAddExisting).toBeFocused();
    expect(
      await darkAddExisting.evaluate((button) =>
        button.matches(":focus-visible"),
      ),
    ).toBe(true);
    await expect(darkAddExisting).toHaveCSS("outline-width", "2px");
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("unassigned-sessions")).toBeVisible();
  } finally {
    await app.close().catch(() => undefined);
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("Workspace Work displays durable usage across relaunch, move, and delete", async () => {
  const root = fs.mkdtempSync(
    path.join(os.tmpdir(), "pi-deck-e2e-workspace-usage-"),
  );
  const projectCwd = path.join(root, "authorized-project");
  const agentDir = path.join(root, "agent");
  const sessionFile = path.join(
    agentDir,
    "sessions",
    "--usage--",
    "usage.jsonl",
  );
  fs.mkdirSync(path.dirname(sessionFile), { recursive: true });
  fs.mkdirSync(projectCwd, { recursive: true });
  fs.writeFileSync(
    sessionFile,
    [
      JSON.stringify({
        type: "session",
        id: "usage-session",
        timestamp: "2026-08-21T10:00:00.000Z",
        cwd: projectCwd,
      }),
      JSON.stringify({
        type: "message",
        timestamp: "2026-08-21T10:00:01.000Z",
        message: { id: "user-one", role: "user", content: "usage please" },
      }),
      JSON.stringify({
        type: "message",
        timestamp: "2026-08-21T10:00:02.000Z",
        message: {
          id: "assistant-known-cost",
          role: "assistant",
          content: "known cost",
          usage: {
            inputTokens: 1000,
            outputTokens: 400,
            cacheReadTokens: 100,
            cacheWriteTokens: 0,
            totalTokens: 1500,
            totalCostUsd: 0.42,
            contextUsedTokens: 999999,
          },
        },
      }),
      JSON.stringify({
        type: "message",
        timestamp: "2026-08-21T10:00:03.000Z",
        message: {
          id: "assistant-missing-cost",
          role: "assistant",
          content: "missing cost",
          usage: { inputTokens: 3, outputTokens: 2, totalTokens: 5 },
        },
      }),
    ].join("\n"),
  );

  const env = fakeRealModeEnv({ root, projectCwd, agentDir });
  let launched = await launchPiDeck(env);
  let app = launched.app;
  let page = launched.page;
  try {
    await expectHealthyPreload(page);
    await selectWorkspaceInUi(page, path.basename(projectCwd));
    await expect(page.locator(".activity-inbox-usage")).toContainText(
      "1.50K tokens",
    );
    await expect(page.locator(".activity-inbox-usage")).toContainText(
      "$0.42 known cost · 1 executions without cost data",
    );
    await page.locator(".activity-inbox-usage summary").click();
    await expect(page.locator(".activity-inbox-usage dl")).toContainText(
      "1,505",
    );
    await expect(page.locator(".activity-inbox-usage dl")).not.toContainText(
      "999999",
    );

    await app.close();
    launched = await launchPiDeck(env);
    app = launched.app;
    page = launched.page;
    await expectHealthyPreload(page);
    await selectWorkspaceInUi(page, path.basename(projectCwd));
    await expect(page.locator(".activity-inbox-usage")).toContainText(
      "1.50K tokens",
    );

    const moved = await page.evaluate(async (file) => {
      const before = await window.piDeck.workspaces.list();
      const sourceId = before.activeWorkspaceId!;
      await window.piDeck.workspaces.create({ name: "Usage target" });
      const afterCreate = await window.piDeck.workspaces.list();
      const targetId = afterCreate.activeWorkspaceId!;
      await window.piDeck.workspaces.moveSession({
        sessionFile: file,
        toWorkspaceId: targetId,
      });
      return {
        source: await window.piDeck.workspaces.getUsage({
          workspaceId: sourceId,
        }),
        target: await window.piDeck.workspaces.getUsage({
          workspaceId: targetId,
        }),
        targetId,
      };
    }, sessionFile);
    expect(moved.source.usage.totalTokens).toBe(0);
    expect(moved.target.usage.totalTokens).toBe(1505);

    await page.evaluate(
      async ({ workspaceId, file }) => {
        await window.piDeck.chat.deleteSession({
          workspaceId,
          sessionFile: file,
        });
      },
      { workspaceId: moved.targetId, file: sessionFile },
    );
    expect(fs.existsSync(sessionFile)).toBe(false);

    await app.close();
    launched = await launchPiDeck(env);
    app = launched.app;
    page = launched.page;
    await expectHealthyPreload(page);
    await selectWorkspaceInUi(page, "Usage target");
    await expect(page.locator(".activity-inbox-usage")).toContainText(
      "1.50K tokens",
    );
  } finally {
    await app.close().catch(() => undefined);
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("Workspace usage includes private task attempts and parent synthesis exactly once", async () => {
  const root = fs.mkdtempSync(
    path.join(os.tmpdir(), "pi-deck-e2e-private-usage-"),
  );
  const projectCwd = path.join(root, "project");
  const agentDir = path.join(root, "agent");
  const userDataDir = path.join(root, "user-data");
  const fixture = path.join(root, "usage-plan.json");
  for (const directory of [projectCwd, agentDir, userDataDir]) {
    fs.mkdirSync(directory, { recursive: true });
  }
  fs.writeFileSync(
    path.join(userDataDir, "settings.json"),
    '{"maxRunningSessions":4}',
  );
  fs.writeFileSync(
    fixture,
    JSON.stringify({
      version: 1,
      tasks: [
        { name: "Count private worker usage", lifecycle: "completed" },
        {
          name: "Retry before success",
          lifecycle: "failed",
          attempts: 2,
        },
      ],
      synthesis: "Synthesis: private usage counted.",
    }),
  );

  const { app, page } = await launchPiDeck({
    ...fakeRealModeEnv({
      root,
      projectCwd,
      agentDir,
      userDataDir,
      fakePiArgs: [
        "--prompt-scenario",
        "routing",
        "--task-routing-fixture",
        fixture,
        "--include-usage",
        "--stream-delay-ms",
        "10",
      ],
    }),
    NODE_ENV: "test",
    PI_DECK_E2E_TASK_SESSION_ACCEPTANCE: "1",
    PI_DECK_TEST_TASK_ROUTING_FIXTURE: fixture,
  });
  try {
    await expectHealthyPreload(page);
    await selectWorkspaceInUi(page, path.basename(projectCwd));
    const workspaceId = await page.evaluate(
      async () => (await window.piDeck.workspaces.list()).activeWorkspaceId!,
    );
    await page.evaluate(() =>
      window.piDeck.settings.update({ maxRunningSessions: 4 }),
    );
    await enterSessionDetail(page);
    await page
      .getByRole("button", { name: "Parallel multitasking: Off" })
      .click();
    await selectPromptDestinationInUi(page, "newTaskSession");
    await page
      .getByLabel("Prompt text")
      .fill("Run usage-accounting private tasks.");
    await page.getByRole("button", { name: "Send" }).click();

    const panel = page.getByRole("region", {
      name: "Parallel task sessions",
    });
    await expect(panel.getByRole("listitem")).toHaveCount(2);
    await expect(panel).toHaveCount(0, { timeout: 30_000 });

    const usage = await page.evaluate(
      async (id) =>
        (await window.piDeck.workspaces.getUsage({ workspaceId: id })).usage,
      workspaceId,
    );
    // Five settled model executions report usage: one successful private task,
    // the retrying task's two failed provider attempts plus its successful
    // third attempt, and the parent synthesis turn. Re-querying proves the
    // cumulative runtime/session views are upserted rather than appended.
    expect(usage.totalTokens).toBe(575);
    expect(usage.contributorsWithCost).toBe(5);
    expect(usage.knownCostUsd).toBeCloseTo(0.25, 8);
    const repeated = await page.evaluate(
      async (id) =>
        (await window.piDeck.workspaces.getUsage({ workspaceId: id })).usage,
      workspaceId,
    );
    expect(repeated.totalTokens).toBe(575);
  } finally {
    await app.close().catch(() => undefined);
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("workspace management UI keeps Pi JSONL membership reversible and deletion explicit", async () => {
  // The fixture JSONL is written directly to the deterministic fake-real-mode
  // repository, then discovered and managed exclusively through visible app
  // controls. No native picker, prompt, or confirmation dialog is invoked.
  const root = fs.mkdtempSync(
    path.join(os.tmpdir(), "pi-deck-e2e-workspace-management-ui-"),
  );
  const projectCwd = path.join(root, "authorized-project");
  const agentDir = path.join(root, "agent");
  const sessionFile = path.join(
    agentDir,
    "sessions",
    "--workspace-ui--",
    "ui-membership.jsonl",
  );
  fs.mkdirSync(projectCwd, { recursive: true });
  const { app, page } = await launchPiDeck(
    fakeRealModeEnv({
      root,
      projectCwd,
      agentDir,
      fakePiArgs: ["--stream-delay-ms", "20000"],
    }),
  );
  try {
    await expectHealthyPreload(page);
    const workspaceTree = page.getByTestId("workspace-tree");
    await expect
      .poll(() =>
        workspaceTree.evaluate((element) => ({
          overflowX: getComputedStyle(element).overflowX,
          overflowY: getComputedStyle(element).overflowY,
        })),
      )
      .toEqual({ overflowX: "hidden", overflowY: "auto" });

    // A busy runtime is a workspace-level archival guard. Runtime shutdown is
    // otherwise internal, so users do not need a separate close affordance.
    await selectWorkspaceInUi(page, path.basename(projectCwd));
    await enterSessionDetail(page);
    await page.getByLabel("Prompt text").fill("keep archive disabled");
    await page.getByRole("button", { name: "Send" }).click();
    await expect(page.getByRole("button", { name: "Abort" })).toBeVisible();
    await expect(
      page.getByRole("button", { name: /Close runtime/i }),
    ).toHaveCount(0);
    const busyRuntimeId = await page.evaluate(
      async () => (await window.piDeck.chat.getSnapshot()).runtimeId,
    );
    const busyCloseError = await page.evaluate(async (runtimeId) => {
      try {
        await window.piDeck.chat.closeSession({ runtimeId });
        return "unexpected success";
      } catch (error) {
        return error instanceof Error ? error.message : String(error);
      }
    }, busyRuntimeId);
    expect(busyCloseError).toMatch(/finish the active turn/i);
    await openWorkspaceActions(page, "authorized-project");
    await expectWorkspaceActionsMenuLayout(page, "authorized-project");
    await page.getByRole("menuitem", { name: "Archive workspace" }).click();
    const blockedArchiveDialog = page.getByTestId("workspace-archive-dialog");
    await expect(
      blockedArchiveDialog.getByRole("button", { name: "Archive workspace" }),
    ).toBeDisabled();
    await expect(blockedArchiveDialog).toContainText(
      "Finish active sessions before archiving this workspace.",
    );
    await blockedArchiveDialog.getByRole("button", { name: "Cancel" }).click();

    await createWorkspaceInUi(page, "UI source");
    await openWorkspaceActions(page, "UI source");
    await expectWorkspaceActionsMenuLayout(page, "UI source");
    await page.getByRole("menuitem", { name: "Rename workspace" }).click();
    const renameDialog = page.getByTestId("workspace-rename-dialog");
    await expect(renameDialog).toBeVisible();
    await renameDialog.getByLabel("Workspace name").fill("UI source renamed");
    await renameDialog.getByRole("button", { name: "Save name" }).click();
    await expect(
      page.getByRole("button", {
        name: "Workspace: UI source renamed",
      }),
    ).toHaveAttribute("aria-current", "page");

    // Seed after startup so this file has no pre-existing workspace owner.
    writePiSessionFixture({
      sessionFile,
      sessionId: "workspace-ui-membership",
      projectCwd,
    });
    const canonicalSessionFile = fs.realpathSync(sessionFile);
    await page.getByRole("button", { name: "Add existing session…" }).click();
    const unassignedDialog = page.getByTestId("unassigned-sessions");
    await expect(unassignedDialog).toBeVisible();
    await expect(unassignedDialog.getByText("ui-membership")).toBeVisible();
    await unassignedDialog.getByRole("checkbox").check();
    await unassignedDialog
      .getByRole("button", { name: "Add selected sessions" })
      .click();
    const sessionRow = page.getByRole("button", {
      name: "Session: ui-membership",
    });
    await expect(sessionRow).toBeVisible();

    await createWorkspaceInUi(page, "UI destination");
    // Keep destination active while opening the saved row under its owner.
    // This is the owner-vs-active regression: filtering from active Work
    // would offer the source and omit the actual destination.
    await expect(
      page.getByRole("button", { name: "Workspace: UI destination" }),
    ).toHaveAttribute("aria-current", "page");
    const sourceWorkspaceRow = page.locator(".workspace-tree-item").filter({
      has: page.getByRole("button", {
        name: "Workspace: UI source renamed",
        exact: true,
      }),
    });
    const sessionActions = sourceWorkspaceRow.getByRole("button", {
      name: "Session actions for ui-membership",
      exact: true,
    });
    await sessionActions.click();
    await page.getByRole("menuitem", { name: "Move to workspace…" }).click();
    const moveDialog = page.getByTestId("session-move-dialog");
    await expect(moveDialog).toBeVisible();
    const destinations = moveDialog.getByLabel("Destination workspace");
    await expect(
      destinations.getByRole("option", { name: "UI destination" }),
    ).toHaveCount(1);
    await expect(
      destinations.getByRole("option", { name: "UI source renamed" }),
    ).toHaveCount(0);
    await destinations.selectOption({ label: "UI destination" });
    await moveDialog.getByRole("button", { name: "Move session" }).click();
    await expect(
      page
        .locator(".workspace-tree-item.active")
        .getByRole("button", { name: "Session: ui-membership" }),
    ).toHaveCount(1);
    expect(fs.existsSync(canonicalSessionFile)).toBe(true);

    // The source is empty after move. Archiving changes only workspace
    // metadata, which is intentionally independent from the Pi JSONL file.
    await openWorkspaceActions(page, "UI source renamed");
    await page.getByRole("menuitem", { name: "Archive workspace" }).click();
    const archiveDialog = page.getByTestId("workspace-archive-dialog");
    await expect(archiveDialog).toBeVisible();
    await archiveDialog
      .getByRole("button", { name: "Archive workspace" })
      .click();
    await expect(
      page.getByRole("button", {
        name: "Workspace: UI source renamed",
      }),
    ).toHaveCount(0);
    expect(fs.existsSync(canonicalSessionFile)).toBe(true);

    await selectWorkspaceInUi(page, "UI destination");
    await expect(sessionRow).toBeVisible();
    await page
      .getByRole("button", { name: "Session actions for ui-membership" })
      .click();
    await page.getByRole("menuitem", { name: "Archive session" }).click();
    await expect(sessionRow).toHaveCount(0);
    expect(fs.existsSync(canonicalSessionFile)).toBe(true);
    await page.getByRole("button", { name: /Archived/ }).click();
    const archivedTree = page.getByTestId("archived-tree");
    await expect(archivedTree).toContainText("ui-membership");
    await expect(
      workspaceTree.locator('[data-testid="archived-tree"]'),
    ).toHaveCount(1);
    await page.getByRole("button", { name: "Restore session" }).click();
    await expect(sessionRow).toBeVisible();

    await createWorkspaceInUi(page, "Cascade workspace");
    await selectWorkspaceInUi(page, "UI destination");
    await page
      .getByRole("button", { name: "Session actions for ui-membership" })
      .click();
    await page.getByRole("menuitem", { name: "Move to workspace…" }).click();
    const cascadeMoveDialog = page.getByTestId("session-move-dialog");
    await cascadeMoveDialog
      .getByLabel("Destination workspace")
      .selectOption({ label: "Cascade workspace" });
    await cascadeMoveDialog
      .getByRole("button", { name: "Move session" })
      .click();
    await selectWorkspaceInUi(page, "Cascade workspace");
    await expect(sessionRow).toBeVisible();
    await openWorkspaceActions(page, "Cascade workspace");
    await page.getByRole("menuitem", { name: "Archive workspace" }).click();
    await page
      .getByTestId("workspace-archive-dialog")
      .getByRole("button", { name: "Archive workspace" })
      .click();
    await expect(
      page.getByRole("button", { name: "Workspace: Cascade workspace" }),
    ).toHaveCount(0);
    await expect(page.getByTestId("archived-tree")).toContainText(
      "Cascade workspace",
    );
    await expect(
      page
        .locator(".archived-tree-workspace")
        .filter({ hasText: "Cascade workspace" })
        .getByRole("button", { name: "Restore session" }),
    ).toBeDisabled();
    await page
      .locator(".archived-tree-workspace")
      .filter({ hasText: "Cascade workspace" })
      .getByRole("button", { name: "Restore workspace" })
      .click();
    await expect(
      page.getByRole("button", { name: "Workspace: Cascade workspace" }),
    ).toHaveAttribute("aria-current", "page");
    await expect(sessionRow).toBeVisible();

    await page
      .getByRole("button", { name: "Session actions for ui-membership" })
      .click();
    await page.getByRole("menuitem", { name: "Remove from workspace" }).click();
    const removeDialog = page.getByTestId("session-remove-dialog");
    await expect(removeDialog).toBeVisible();
    await removeDialog
      .getByRole("button", { name: "Remove from workspace" })
      .click();
    await expect(sessionRow).toHaveCount(0);
    expect(fs.existsSync(canonicalSessionFile)).toBe(true);

    // Re-importing the now-unassigned file makes the destructive action an
    // explicit, separately confirmed operation rather than a side effect of
    // removing workspace membership.
    await page.getByRole("button", { name: "Add existing session…" }).click();
    await expect(unassignedDialog).toBeVisible();
    await expect(unassignedDialog.getByText("ui-membership")).toBeVisible();
    await unassignedDialog.getByRole("checkbox").check();
    await unassignedDialog
      .getByRole("button", { name: "Add selected sessions" })
      .click();
    await expect(sessionRow).toBeVisible();
    await page
      .getByRole("button", { name: "Session actions for ui-membership" })
      .click();
    await page.getByRole("menuitem", { name: "Delete session…" }).click();
    await confirmDeleteSessionDialog(page, "Delete session");
    await expect(sessionRow).toHaveCount(0);
    expect(fs.existsSync(canonicalSessionFile)).toBe(false);
  } finally {
    await app.close().catch(() => undefined);
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("Unified Work opens a saved sidebar row across workspaces through canonical resume", async () => {
  const root = fs.mkdtempSync(
    path.join(os.tmpdir(), "pi-deck-e2e-cross-workspace-row-"),
  );
  const sourceCwd = path.join(root, "source-project");
  const agentDir = path.join(root, "agent");
  const sessionFile = path.join(
    agentDir,
    "sessions",
    "--cross-workspace--",
    "saved-cross-workspace.jsonl",
  );
  fs.mkdirSync(sourceCwd, { recursive: true });
  fs.mkdirSync(agentDir, { recursive: true });
  writePiSessionFixture({
    sessionFile,
    sessionId: "saved-cross-workspace",
    projectCwd: sourceCwd,
  });

  const { app, page } = await launchPiDeck(
    fakeRealModeEnv({ root, projectCwd: sourceCwd, agentDir }),
  );
  try {
    await expectHealthyPreload(page);
    const sourceName = path.basename(sourceCwd);
    await createWorkspaceInUi(page, "Cross destination");
    const destinationId = await page.evaluate(async () => {
      const active = await window.piDeck.workspaces.getActive();
      if (active.activeWorkspace === undefined) {
        throw new Error("Destination workspace was not selected.");
      }
      return active.activeWorkspace.id;
    });
    await page.evaluate(
      ({ destinationId, sessionFile }) =>
        window.piDeck.workspaces.addSession({
          workspaceId: destinationId,
          sessionFile,
        }),
      { destinationId, sessionFile: fs.realpathSync(sessionFile) },
    );
    await page.getByLabel("Refresh sessions").click();
    const savedRow = page.getByRole("button", {
      name: "Session: saved-cross-workspace",
    });
    await expect(savedRow).toBeVisible();

    // Leave the source workspace active so this is a direct cross-workspace
    // sidebar selection rather than a prior workspace navigation. Keep a
    // source runtime attached as well; the transaction must not evict it.
    await selectWorkspaceInUi(page, sourceName);
    await enterSessionDetail(page);
    const sourcePrompt = "Keep source runtime attached";
    await page.getByLabel("Prompt text").fill(sourcePrompt);
    await page.getByRole("button", { name: "Send" }).click();
    await expect(
      page.getByText(`Fake response to: ${sourcePrompt}`, { exact: true }),
    ).toBeVisible();
    const sourceRuntimeId = await page.evaluate(
      async () => (await window.piDeck.chat.getSnapshot()).runtimeId,
    );
    await expectRuntimeIds(page, [sourceRuntimeId]);

    await savedRow.click();
    await expect(
      page.locator('.workspace[data-primary-view="session"]'),
    ).toBeVisible();
    await expect(page.locator(".ui-status-message")).toContainText(
      "Resumed saved Pi session.",
    );
    const resumedRuntimeId = await page.evaluate(
      async () => (await window.piDeck.chat.getSnapshot()).runtimeId,
    );
    expect(resumedRuntimeId).not.toBe(sourceRuntimeId);
    await expectRuntimeIds(page, [sourceRuntimeId, resumedRuntimeId]);
    await expect(page.getByTestId("session-origin-back")).toHaveAttribute(
      "aria-label",
      `Back to ${sourceName} Work`,
    );
    await expect
      .poll(async () =>
        page.evaluate(
          async () =>
            (await window.piDeck.workspaces.getActive()).activeWorkspace
              ?.name ?? null,
        ),
      )
      .toBe("Cross destination");
  } finally {
    await app.close().catch(() => undefined);
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("new workspaces send with managed context and model defaults without a folder picker", async () => {
  const root = fs.mkdtempSync(
    path.join(os.tmpdir(), "pi-deck-e2e-managed-workspace-"),
  );
  const bootstrapCwd = path.join(root, "bootstrap-project");
  const agentDir = path.join(root, "agent");
  const fakePiCwdLog = path.join(root, "fake-pi-cwds.log");
  const piDeckHome = path.join(root, "pideck-home");
  const managedCwd = path.join(piDeckHome, "runtime-context");
  fs.mkdirSync(bootstrapCwd, { recursive: true });
  fs.mkdirSync(agentDir, { recursive: true });

  const { app, page } = await launchPiDeck(
    fakeRealModeEnv({
      root,
      projectCwd: bootstrapCwd,
      agentDir,
      fakePiCwdLog,
      // If first send regresses to the project picker, it consumes this
      // cancellation and cannot produce the response asserted below.
      testPickProjectCwds: ["__cancel__"],
    }),
  );
  try {
    await expectHealthyPreload(page);
    await createWorkspaceInUi(page, "Managed topic");
    await enterSessionDetail(page);

    await expect(
      page.getByRole("button", { name: /working folder/i }),
    ).toHaveCount(0);
    const configuration = page.locator(".pi-configuration-trigger");
    await expect(configuration).toHaveAttribute("data-model-id", "fake-model");
    await expect(configuration).toHaveAttribute(
      "data-model-provider",
      "fake-provider",
    );
    await expect(configuration).toHaveAttribute(
      "data-thinking-level",
      "medium",
    );

    const beforeSend = await page.evaluate(async () => {
      const result = await window.piDeck.workspaces.getActive();
      return result.activeWorkspace;
    });
    expect(beforeSend?.name).toBe("Managed topic");
    expect(beforeSend?.defaultProjectId).toBeUndefined();

    await configuration.click();
    await page.getByRole("menuitemradio", { name: "max", exact: true }).click();
    await expect(configuration).toHaveAttribute("data-thinking-level", "max");

    const composer = page.getByLabel("Prompt text");
    await composer.fill("managed context first prompt");
    await page.getByRole("button", { name: "Send" }).click();
    await expect(
      page.getByText(/Fake response to: managed context first prompt/),
    ).toBeVisible({ timeout: 20_000 });

    const created = await page.evaluate(async () => {
      const snapshot = await window.piDeck.chat.getSnapshot();
      const workspaces = await window.piDeck.workspaces.getActive();
      return {
        cwd: snapshot.state.cwd,
        sessionFile: snapshot.state.sessionFile,
        thinkingLevel: snapshot.state.thinkingLevel,
        workspace: workspaces.activeWorkspace,
      };
    });
    expect(created.cwd).toBe(fs.realpathSync(managedCwd));
    expect(created.thinkingLevel).toBe("max");
    expect(created.workspace?.defaultProjectId).toBeUndefined();
    expect(created.sessionFile).toEqual(expect.any(String));
    const sessionFile = fs.realpathSync(created.sessionFile as string);

    const loggedCwds = fs.readFileSync(fakePiCwdLog, "utf8").trim().split("\n");
    expect(loggedCwds.at(-1)).toBe(fs.realpathSync(managedCwd));

    await expect(
      page.getByRole("button", { name: /Close runtime/i }),
    ).toHaveCount(0);
    await page
      .getByRole("button", {
        name: "Session actions for managed context first prompt",
      })
      .click();
    await page.getByRole("menuitem", { name: "Archive session" }).click();
    await expect(page.getByText(/Archived session/)).toBeVisible();
    await page.getByRole("button", { name: /Archived/ }).click();
    await expect(page.getByTestId("archived-tree")).toContainText(
      "managed context first prompt",
    );
    await page.getByRole("button", { name: "Restore session" }).click();
    await page
      .getByRole("button", { name: "Session: managed context first prompt" })
      .click();
    await expect(page.getByText("Resumed saved Pi session.")).toBeVisible();
    const resumedCwd = await page.evaluate(async () => {
      const snapshot = await window.piDeck.chat.getSnapshot();
      return snapshot.state.cwd;
    });
    expect(resumedCwd).toBe(fs.realpathSync(managedCwd));

    // Bulk deletion deliberately does not offer an attached runtime as a
    // candidate, even while it is idle. Single deletion remains the explicit
    // path that discloses and closes attached work.
    await page
      .getByRole("button", { name: "Delete saved sessions", exact: true })
      .click();
    await expect(
      page.getByText("No offline saved sessions to delete."),
    ).toBeVisible();
    expect(fs.existsSync(sessionFile)).toBe(true);
  } finally {
    await app.close().catch(() => undefined);
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("real-mode workspace membership lifecycle stays explicit and reversible", async () => {
  // This deliberately calls preload APIs from the hidden Electron window. It
  // never invokes a native dialog or file picker, so it is safe for CI and
  // other headless desktop environments.
  const root = fs.mkdtempSync(
    path.join(os.tmpdir(), "pi-deck-e2e-workspace-lifecycle-"),
  );
  const projectCwd = path.join(root, "authorized-project");
  const agentDir = path.join(root, "agent");
  const sessionDir = path.join(agentDir, "sessions", "--workspace-e2e--");
  const sessionFile = path.join(sessionDir, "move-me.jsonl");
  fs.mkdirSync(projectCwd, { recursive: true });
  fs.mkdirSync(sessionDir, { recursive: true });
  fs.writeFileSync(
    sessionFile,
    `${JSON.stringify({
      type: "session",
      version: 3,
      id: "workspace-lifecycle-session",
      timestamp: "2026-08-01T00:00:00.000Z",
      cwd: projectCwd,
    })}\n`,
  );
  const canonicalSessionFile = fs.realpathSync(sessionFile);
  const { app, page } = await launchPiDeck(
    fakeRealModeEnv({ root, projectCwd, agentDir }),
  );
  try {
    await expectHealthyPreload(page);
    const outcome = await page.evaluate(async (sessionFile) => {
      const api = window.piDeck;
      const projects = await api.projects.getActive();
      const defaultProjectId = projects.activeProject?.id;
      if (defaultProjectId === undefined) {
        throw new Error("Expected an authorized default project.");
      }

      const first = await api.workspaces.create({
        name: "Lifecycle source",
        defaultProjectId,
      });
      const source = first.activeWorkspace;
      if (source === undefined)
        throw new Error("Source workspace was not selected.");
      const second = await api.workspaces.create({
        name: "Lifecycle destination",
        defaultProjectId,
      });
      const destination = second.activeWorkspace;
      if (destination === undefined) {
        throw new Error("Destination workspace was not selected.");
      }

      const added = await api.workspaces.addSession({
        workspaceId: source.id,
        sessionFile,
      });
      const sourceAfterAdd = await api.chat.listSessions({
        workspaceId: source.id,
      });
      const destinationBeforeMove = await api.chat.listSessions({
        workspaceId: destination.id,
      });

      const moved = await api.workspaces.moveSession({
        sessionFile,
        toWorkspaceId: destination.id,
      });
      const sourceAfterMove = await api.chat.listSessions({
        workspaceId: source.id,
      });
      const destinationAfterMove = await api.chat.listSessions({
        workspaceId: destination.id,
      });

      const archivedSession = await api.workspaces.archiveSession({
        workspaceId: destination.id,
        sessionFile,
      });
      const hiddenAfterSessionArchive = await api.chat.listSessions({
        workspaceId: destination.id,
      });
      const archivedSessionList = await api.workspaces.listSessions({
        workspaceId: destination.id,
        includeArchived: true,
      });
      const restoredSession = await api.workspaces.restoreSession({
        workspaceId: destination.id,
        sessionFile,
      });
      const visibleAfterSessionRestore = await api.chat.listSessions({
        workspaceId: destination.id,
      });

      // Source is now empty, so archiving it must affect metadata only.
      const archivedSource = await api.workspaces.archive({
        workspaceId: source.id,
      });
      const archived = await api.workspaces.archive({
        workspaceId: destination.id,
      });
      const archivedWorkspaceSessions = await api.workspaces.listSessions({
        workspaceId: destination.id,
        includeArchived: true,
      });
      const restoredWorkspace = await api.workspaces.restore({
        workspaceId: destination.id,
      });
      const visibleAfterWorkspaceRestore = await api.chat.listSessions({
        workspaceId: destination.id,
      });
      const removed = await api.workspaces.removeSession({
        workspaceId: destination.id,
        sessionFile,
      });
      const destinationAfterRemove = await api.chat.listSessions({
        workspaceId: destination.id,
      });
      const unassigned = await api.workspaces.listUnassignedSessions();

      return {
        sourceId: source.id,
        destinationId: destination.id,
        added,
        moved,
        removed,
        sourceAfterAdd: sourceAfterAdd.sessions,
        destinationBeforeMove: destinationBeforeMove.sessions,
        sourceAfterMove: sourceAfterMove.sessions,
        destinationAfterMove: destinationAfterMove.sessions,
        archivedSession,
        hiddenAfterSessionArchive: hiddenAfterSessionArchive.sessions,
        archivedSessionList: archivedSessionList.sessions,
        restoredSession,
        visibleAfterSessionRestore: visibleAfterSessionRestore.sessions,
        archivedSourceWorkspaceIds: archivedSource.archivedWorkspaces?.map(
          (workspace) => workspace.id,
        ),
        archivedWorkspaceSessions: archivedWorkspaceSessions.sessions,
        restoredWorkspaceId: restoredWorkspace.activeWorkspaceId,
        visibleAfterWorkspaceRestore: visibleAfterWorkspaceRestore.sessions,
        destinationAfterRemove: destinationAfterRemove.sessions,
        unassigned: unassigned.sessions,
        activeWorkspaceId: archived.activeWorkspaceId,
        remainingWorkspaceIds: archived.workspaces.map(
          (workspace) => workspace.id,
        ),
      };
    }, canonicalSessionFile);

    expect(outcome.added).toMatchObject({
      workspaceId: outcome.sourceId,
      sessionFile: canonicalSessionFile,
    });
    expect(
      outcome.sourceAfterAdd.map((session) => session.sessionFile),
    ).toEqual([canonicalSessionFile]);
    expect(outcome.destinationBeforeMove).toEqual([]);
    expect(outcome.moved).toMatchObject({
      workspaceId: outcome.destinationId,
      sessionFile: canonicalSessionFile,
    });
    expect(outcome.sourceAfterMove).toEqual([]);
    expect(
      outcome.destinationAfterMove.map((session) => session.sessionFile),
    ).toEqual([canonicalSessionFile]);
    expect(outcome.archivedSession).toMatchObject({
      workspaceId: outcome.destinationId,
      sessionFile: canonicalSessionFile,
    });
    expect(outcome.hiddenAfterSessionArchive).toEqual([]);
    expect(outcome.archivedSessionList[0]).toMatchObject({
      sessionFile: canonicalSessionFile,
      archivedAtMs: expect.any(Number),
    });
    expect(outcome.restoredSession).toMatchObject({
      workspaceId: outcome.destinationId,
      sessionFile: canonicalSessionFile,
    });
    expect(
      outcome.visibleAfterSessionRestore.map((session) => session.sessionFile),
    ).toEqual([canonicalSessionFile]);
    expect(outcome.archivedSourceWorkspaceIds).toContain(outcome.sourceId);
    expect(outcome.archivedWorkspaceSessions[0]).toMatchObject({
      sessionFile: canonicalSessionFile,
      archivedAtMs: expect.any(Number),
    });
    expect(outcome.restoredWorkspaceId).toBe(outcome.destinationId);
    expect(
      outcome.visibleAfterWorkspaceRestore.map(
        (session) => session.sessionFile,
      ),
    ).toEqual([canonicalSessionFile]);
    expect(outcome.remainingWorkspaceIds).not.toContain(outcome.sourceId);
    expect(outcome.activeWorkspaceId).not.toBe(outcome.sourceId);
    expect(outcome.removed).toMatchObject({
      workspaceId: outcome.destinationId,
      sessionFile: canonicalSessionFile,
    });
    expect(outcome.destinationAfterRemove).toEqual([]);
    expect(outcome.unassigned.map((session) => session.sessionFile)).toContain(
      canonicalSessionFile,
    );
  } finally {
    await app.close().catch(() => undefined);
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("workspace session authorization canonicalizes symlink cwd aliases", async () => {
  const root = fs.mkdtempSync(
    path.join(os.tmpdir(), "pi-deck-e2e-workspace-symlink-cwd-"),
  );
  const projectCwd = path.join(root, "registered-project");
  const projectAlias = path.join(root, "registered-project-alias");
  const unregisteredCwd = path.join(root, "unregistered-project");
  const agentDir = path.join(root, "agent");
  const sessionDir = path.join(agentDir, "sessions", "--symlink-cwd--");
  const authorizedSessionFile = path.join(sessionDir, "authorized.jsonl");
  const unregisteredSessionFile = path.join(sessionDir, "unregistered.jsonl");
  fs.mkdirSync(projectCwd, { recursive: true });
  fs.mkdirSync(unregisteredCwd, { recursive: true });
  fs.mkdirSync(sessionDir, { recursive: true });
  fs.symlinkSync(projectCwd, projectAlias, "dir");
  const canonicalProjectCwd = fs.realpathSync(projectCwd);
  writePiSessionFixture({
    sessionFile: authorizedSessionFile,
    sessionId: "symlink-authorized",
    projectCwd: canonicalProjectCwd,
  });
  writePiSessionFixture({
    sessionFile: unregisteredSessionFile,
    sessionId: "unregistered",
    projectCwd: unregisteredCwd,
  });
  const canonicalAuthorizedSessionFile = fs.realpathSync(authorizedSessionFile);
  const canonicalUnregisteredSessionFile = fs.realpathSync(
    unregisteredSessionFile,
  );
  const { app, page } = await launchPiDeck(
    fakeRealModeEnv({
      root,
      projectCwd,
      agentDir,
      // The persisted JSONL header stays canonical. Only the live fake Pi
      // snapshot reports the raw symlink spelling that triggers this path.
      fakePiArgs: ["--get-state-cwd", projectAlias],
    }),
  );
  try {
    await expectHealthyPreload(page);
    const setup = await page.evaluate(
      async ({ authorizedSessionFile, unregisteredSessionFile }) => {
        const api = window.piDeck;
        const project = await api.projects.getActive();
        const defaultProjectId = project.activeProject?.id;
        if (defaultProjectId === undefined) {
          throw new Error("Expected an authorized default project.");
        }
        const created = await api.workspaces.create({
          name: "Symlink authorization",
          defaultProjectId,
        });
        const workspace = created.activeWorkspace;
        if (workspace === undefined) {
          throw new Error("Expected created workspace to be active.");
        }
        await api.workspaces.addSession({
          workspaceId: workspace.id,
          sessionFile: authorizedSessionFile,
        });
        await api.workspaces.addSession({
          workspaceId: workspace.id,
          sessionFile: unregisteredSessionFile,
        });
        const firstResume = await api.chat.resumeSession({
          workspaceId: workspace.id,
          sessionFile: authorizedSessionFile,
        });
        await api.chat.closeSession({ runtimeId: firstResume.runtimeId });
        return {
          workspaceId: workspace.id,
          firstResumeCwd: firstResume.state.cwd,
        };
      },
      {
        authorizedSessionFile: canonicalAuthorizedSessionFile,
        unregisteredSessionFile: canonicalUnregisteredSessionFile,
      },
    );

    expect(setup.firstResumeCwd).toBe(projectAlias);
    const workspaceStore = JSON.parse(
      fs.readFileSync(
        path.join(root, "pideck-home", "workspaces.json"),
        "utf8",
      ),
    ) as {
      sessionRefs?: Array<{ sessionFile: string; cwd?: string }>;
    };
    const authorizedRef = workspaceStore.sessionRefs?.find(
      (ref) => ref.sessionFile === canonicalAuthorizedSessionFile,
    );
    expect(authorizedRef?.cwd).toBe(projectAlias);

    const outcome = await page.evaluate(
      async ({
        workspaceId,
        authorizedSessionFile,
        unregisteredSessionFile,
      }) => {
        const api = window.piDeck;
        const reject = async (operation: Promise<unknown>) => {
          try {
            await operation;
            return "unexpected success";
          } catch (error) {
            return error instanceof Error ? error.message : String(error);
          }
        };
        const resumed = await api.chat.resumeSession({
          workspaceId,
          sessionFile: authorizedSessionFile,
        });
        const deleted = await api.chat.deleteSession({
          workspaceId,
          sessionFile: authorizedSessionFile,
        });
        return {
          resumedCwd: resumed.state.cwd,
          deleted,
          unregisteredResume: await reject(
            api.chat.resumeSession({
              workspaceId,
              sessionFile: unregisteredSessionFile,
            }),
          ),
          unregisteredDelete: await reject(
            api.chat.deleteSession({
              workspaceId,
              sessionFile: unregisteredSessionFile,
            }),
          ),
        };
      },
      {
        workspaceId: setup.workspaceId,
        authorizedSessionFile: canonicalAuthorizedSessionFile,
        unregisteredSessionFile: canonicalUnregisteredSessionFile,
      },
    );

    expect(outcome.resumedCwd).toBe(projectAlias);
    expect(outcome.deleted).toMatchObject({
      deleted: true,
      sessionFile: canonicalAuthorizedSessionFile,
    });
    expect(outcome.unregisteredResume).toMatch(
      /working folder is not registered/i,
    );
    expect(outcome.unregisteredDelete).toMatch(
      /working folder is not registered/i,
    );
    expect(fs.existsSync(canonicalAuthorizedSessionFile)).toBe(false);
    expect(fs.existsSync(canonicalUnregisteredSessionFile)).toBe(true);
  } finally {
    await app.close().catch(() => undefined);
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("workspace and session archive state persists across relaunch", async () => {
  const root = fs.mkdtempSync(
    path.join(os.tmpdir(), "pi-deck-e2e-workspace-archive-relaunch-"),
  );
  const projectCwd = path.join(root, "authorized-project");
  const agentDir = path.join(root, "agent");
  const userDataDir = path.join(root, "user-data");
  const sessionDir = path.join(agentDir, "sessions", "--archive-relaunch--");
  const independentlyArchivedFile = path.join(sessionDir, "independent.jsonl");
  const cascadeArchivedFile = path.join(sessionDir, "cascade.jsonl");
  fs.mkdirSync(projectCwd, { recursive: true });
  fs.mkdirSync(sessionDir, { recursive: true });
  fs.writeFileSync(
    independentlyArchivedFile,
    `${JSON.stringify({
      type: "session",
      version: 3,
      id: "independent-archive",
      timestamp: "2026-08-01T00:00:00.000Z",
      cwd: projectCwd,
    })}\n`,
  );
  fs.writeFileSync(
    cascadeArchivedFile,
    `${JSON.stringify({
      type: "session",
      version: 3,
      id: "cascade-archive",
      timestamp: "2026-08-01T00:00:00.000Z",
      cwd: projectCwd,
    })}\n`,
  );
  const env = fakeRealModeEnv({
    root,
    projectCwd,
    agentDir,
    userDataDir,
  });
  const firstLaunch = await launchPiDeck(env);
  let workspaceId: string | undefined;
  try {
    await expectHealthyPreload(firstLaunch.page);
    workspaceId = await firstLaunch.page.evaluate(
      async ({ independentlyArchivedFile, cascadeArchivedFile }) => {
        const api = window.piDeck;
        const created = await api.workspaces.create({
          name: "Persistent archive topic",
        });
        const workspace = created.activeWorkspace;
        if (workspace === undefined) {
          throw new Error("Expected the archive workspace to be active.");
        }
        await api.workspaces.addSession({
          workspaceId: workspace.id,
          sessionFile: independentlyArchivedFile,
        });
        await api.workspaces.addSession({
          workspaceId: workspace.id,
          sessionFile: cascadeArchivedFile,
        });
        await api.workspaces.archiveSession({
          workspaceId: workspace.id,
          sessionFile: independentlyArchivedFile,
        });
        const archived = await api.workspaces.archive({
          workspaceId: workspace.id,
        });
        // Leave only the stable default active so relaunch exercises the
        // default-only disclosure path while keeping both named archives
        // discoverable.
        const remainingNamed = archived.workspaces.find(
          (candidate) => candidate.isDefault !== true,
        );
        if (remainingNamed !== undefined) {
          await api.workspaces.archive({ workspaceId: remainingNamed.id });
        }
        return workspace.id;
      },
      { independentlyArchivedFile, cascadeArchivedFile },
    );
  } finally {
    await firstLaunch.app.close().catch(() => undefined);
  }

  const secondLaunch = await launchPiDeck(env);
  try {
    await expectHealthyPreload(secondLaunch.page);
    await expectAllWorkLaunch(secondLaunch.page);
    const defaultWorkspace = await secondLaunch.page.evaluate(async () => {
      const result = await window.piDeck.workspaces.getActive();
      const workspace = result.workspaces.find(
        (candidate) => candidate.isDefault === true,
      );
      if (workspace === undefined) {
        throw new Error(
          "Expected the stable default workspace after relaunch.",
        );
      }
      return workspace;
    });
    await expect(
      secondLaunch.page.getByRole("button", {
        name: `Workspace: ${defaultWorkspace.name}`,
      }),
    ).toHaveCount(0);
    await expect(
      secondLaunch.page
        .getByLabel("Current Work scope", { exact: true })
        .locator("option")
        .filter({ hasText: defaultWorkspace.name }),
    ).toHaveCount(0);
    await expect(
      secondLaunch.page.getByRole("button", { name: /^Archived/ }).first(),
    ).toBeVisible();
    await secondLaunch.page.getByRole("button", { name: /^Archived/ }).click();
    await expect(secondLaunch.page.getByTestId("archived-tree")).toContainText(
      "Persistent archive topic",
    );

    const persisted = await secondLaunch.page.evaluate(async (workspaceId) => {
      const api = window.piDeck;
      const listed = await api.workspaces.getActive();
      const archivedWorkspace = listed.archivedWorkspaces?.find(
        (workspace) => workspace.id === workspaceId,
      );
      const beforeRestore = await api.workspaces.listSessions({
        workspaceId,
        includeArchived: true,
      });
      const restored = await api.workspaces.restore({ workspaceId });
      const afterRestore = await api.chat.listSessions({ workspaceId });
      const allAfterRestore = await api.workspaces.listSessions({
        workspaceId,
        includeArchived: true,
      });
      return {
        archivedWorkspaceName: archivedWorkspace?.name,
        archivedSessionFiles: beforeRestore.sessions
          .filter((session) => session.archivedAtMs !== undefined)
          .map((session) => session.sessionFile),
        restoredWorkspaceId: restored.activeWorkspaceId,
        visibleAfterRestore: afterRestore.sessions.map(
          (session) => session.sessionFile,
        ),
        stillArchivedAfterRestore: allAfterRestore.sessions
          .filter((session) => session.archivedAtMs !== undefined)
          .map((session) => session.sessionFile),
      };
    }, workspaceId);

    expect(persisted.archivedWorkspaceName).toBe("Persistent archive topic");
    expect(persisted.archivedSessionFiles).toEqual(
      expect.arrayContaining([
        fs.realpathSync(independentlyArchivedFile),
        fs.realpathSync(cascadeArchivedFile),
      ]),
    );
    expect(persisted.restoredWorkspaceId).toBe(workspaceId);
    expect(persisted.visibleAfterRestore).toEqual([
      fs.realpathSync(cascadeArchivedFile),
    ]);
    expect(persisted.stillArchivedAfterRestore).toEqual([
      fs.realpathSync(independentlyArchivedFile),
    ]);
  } finally {
    await secondLaunch.app.close().catch(() => undefined);
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("removed legacy workspace sessions stay excluded and survive bulk delete", async () => {
  const root = fs.mkdtempSync(
    path.join(os.tmpdir(), "pi-deck-e2e-workspace-exclusion-"),
  );
  const projectCwd = path.join(root, "project");
  const agentDir = path.join(root, "agent");
  const sessionDir = path.join(agentDir, "sessions", "--workspace-exclusion--");
  const sessionFile = path.join(sessionDir, "keep-on-disk.jsonl");
  fs.mkdirSync(projectCwd, { recursive: true });
  fs.mkdirSync(sessionDir, { recursive: true });
  fs.writeFileSync(
    sessionFile,
    `${JSON.stringify({
      type: "session",
      version: 3,
      id: "keep-on-disk",
      timestamp: "2026-08-01T00:00:00.000Z",
      cwd: projectCwd,
    })}\n`,
  );
  const canonicalSessionFile = fs.realpathSync(sessionFile);
  const env = fakeRealModeEnv({ root, projectCwd, agentDir });

  const firstLaunch = await launchPiDeck(env);
  try {
    await expectHealthyPreload(firstLaunch.page);
    const outcome = await firstLaunch.page.evaluate(async (sessionFile) => {
      const api = window.piDeck;
      const listedWorkspaces = await api.workspaces.getActive();
      const workspace = listedWorkspaces.workspaces.find(
        (candidate) => candidate.defaultProjectId !== undefined,
      );
      if (workspace === undefined) {
        throw new Error("Expected a migrated project workspace.");
      }
      await api.workspaces.select({ workspaceId: workspace.id });
      const before = await api.chat.listSessions({
        workspaceId: workspace.id,
      });
      await api.workspaces.removeSession({
        workspaceId: workspace.id,
        sessionFile,
      });
      const afterRemove = await api.chat.listSessions({
        workspaceId: workspace.id,
      });
      const deleted = await api.chat.deleteAllSessions({
        workspaceId: workspace.id,
      });
      return {
        workspaceId: workspace.id,
        before: before.sessions,
        afterRemove: afterRemove.sessions,
        deleted,
      };
    }, canonicalSessionFile);

    expect(outcome.before.map((session) => session.sessionFile)).toContain(
      canonicalSessionFile,
    );
    expect(outcome.afterRemove).toEqual([]);
    expect(outcome.deleted).toMatchObject({
      deletedCount: 0,
      deletedSessionFiles: [],
    });
    expect(fs.existsSync(canonicalSessionFile)).toBe(true);
  } finally {
    await firstLaunch.app.close().catch(() => undefined);
  }

  const secondLaunch = await launchPiDeck(env);
  try {
    await expectHealthyPreload(secondLaunch.page);
    const sessions = await secondLaunch.page.evaluate(async () => {
      const api = window.piDeck;
      const listedWorkspaces = await api.workspaces.getActive();
      const workspace = listedWorkspaces.workspaces.find(
        (candidate) => candidate.defaultProjectId !== undefined,
      );
      if (workspace === undefined) {
        throw new Error("Expected a migrated project workspace.");
      }
      await api.workspaces.select({ workspaceId: workspace.id });
      return api.chat.listSessions({ workspaceId: workspace.id });
    });
    expect(sessions.sessions).toEqual([]);
    expect(fs.existsSync(canonicalSessionFile)).toBe(true);
  } finally {
    await secondLaunch.app.close().catch(() => undefined);
    fs.rmSync(root, { recursive: true, force: true });
  }
});

async function startRuntimeExitTracking(page: Page): Promise<void> {
  await page.evaluate(() => {
    const testWindow = window as typeof window & {
      __piDeckRuntimeExitTracker?: {
        runtimeIds: string[];
        unsubscribe: () => void;
      };
    };
    testWindow.__piDeckRuntimeExitTracker?.unsubscribe();
    const runtimeIds: string[] = [];
    testWindow.__piDeckRuntimeExitTracker = {
      runtimeIds,
      unsubscribe: window.piDeck.chat.onEvent((event) => {
        if (event.type === "worker_exit") {
          runtimeIds.push(event.runtimeId);
        }
      }),
    };
  });
}

async function trackedRuntimeExitIds(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const testWindow = window as typeof window & {
      __piDeckRuntimeExitTracker?: { runtimeIds: string[] };
    };
    return [...(testWindow.__piDeckRuntimeExitTracker?.runtimeIds ?? [])];
  });
}

async function waitForRuntimeExitCount(
  page: Page,
  count: number,
): Promise<void> {
  await expect
    .poll(async () => (await trackedRuntimeExitIds(page)).length, {
      timeout: 5_000,
    })
    .toBe(count);
}

async function stopRuntimeExitTracking(page: Page): Promise<void> {
  await page.evaluate(() => {
    const testWindow = window as typeof window & {
      __piDeckRuntimeExitTracker?: { unsubscribe: () => void };
    };
    testWindow.__piDeckRuntimeExitTracker?.unsubscribe();
    delete testWindow.__piDeckRuntimeExitTracker;
  });
}

function tinyPngBase64(): string {
  const data = Buffer.alloc(24);
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).copy(data);
  data.write("IHDR", 12, "ascii");
  data.writeUInt32BE(1, 16);
  data.writeUInt32BE(1, 20);
  return data.toString("base64");
}

test("fake mode launches with backend runtime and send enabled", async () => {
  const { app, page } = await launchPiDeck({
    PI_DECK_BACKEND: "fake",
  });
  try {
    await expectHealthyPreload(page);
    await expect(page.getByText(/Local demo mode active/i)).toBeVisible();
    await expect(page.getByTestId("workspace-tree")).toBeVisible();
    await expectAllWorkLaunch(page);
    await enterSessionDetail(page);
    await page.getByLabel("Prompt text").fill("fake e2e prompt");
    await expect(page.getByRole("button", { name: "Send" })).toBeEnabled();
  } finally {
    await app.close();
  }
});

test("bare URLs in assistant session text are clickable external links", async () => {
  const { app, page } = await launchPiDeck({
    PI_DECK_BACKEND: "fake",
  });
  try {
    await expectHealthyPreload(page);
    await enterSessionDetail(page);
    await captureWindowOpenCalls(page);

    const url = "https://rippling.slack.com/archives/C123/p123";
    await page.getByLabel("Prompt text").fill(`Message link: ${url}.`);
    await page.getByRole("button", { name: "Send" }).click();

    const assistantMessage = page.locator(".assistant-message").last();
    const link = assistantMessage.getByRole("link", { name: url });
    await expect(link).toBeVisible();
    await expect(link).toHaveAttribute("href", url);
    await expect(
      assistantMessage.locator("code", { hasText: url }),
    ).toHaveCount(0);

    await link.click();
    expect(await windowOpenCalls(page)).toContainEqual({
      url,
      target: "_blank",
      features: "noopener,noreferrer",
    });
  } finally {
    await app.close();
  }
});

test("bare URLs in tool details are clickable without markdown rendering", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pi-deck-e2e-tool-link-"));
  const projectCwd = path.join(root, "project");
  const agentDir = path.join(root, "agent");
  fs.mkdirSync(projectCwd, { recursive: true });
  fs.mkdirSync(agentDir, { recursive: true });

  const { app, page } = await launchPiDeck(
    fakeRealModeEnv({
      root,
      projectCwd,
      agentDir,
      fakePiArgs: ["--prompt-scenario", "tool", "--stream-delay-ms", "1"],
    }),
  );
  try {
    await expectHealthyPreload(page);
    await enterSessionDetail(page);
    await captureWindowOpenCalls(page);

    await page.getByLabel("Prompt text").fill("show linked tool output");
    await page.getByRole("button", { name: "Send" }).click();

    const activityGroup = page.locator(".agent-activity-group").first();
    await expect(activityGroup).toBeVisible();
    await activityGroup.locator(":scope > summary").click();

    const toolMilestone = activityGroup
      .locator(".agent-activity-milestone")
      .filter({ hasText: "Inspected files" })
      .first();
    await expect(
      toolMilestone.locator(":scope > details > summary"),
    ).toBeVisible();
    await toolMilestone.locator(":scope > details > summary").click();

    const toolCard = activityGroup.locator(".tool-card").first();
    await expect(toolCard).toBeVisible();
    await toolCard.locator(":scope details > summary").click();

    const url = "https://example.com/tool-output";
    const pre = toolCard.locator("pre");
    const link = pre.getByRole("link", { name: url });
    await expect(link).toBeVisible();
    await expect(link).toHaveAttribute("href", url);
    await expect(pre.locator("strong")).toHaveCount(0);

    await link.click();
    expect(await windowOpenCalls(page)).toContainEqual({
      url,
      target: "_blank",
      features: "noopener,noreferrer",
    });
  } finally {
    await app.close();
  }
});

test("sidebar loads the Pi Deck deck icon brand mark", async () => {
  const { app, page } = await launchPiDeck({
    PI_DECK_BACKEND: "fake",
  });
  try {
    await expectHealthyPreload(page);
    const brandMark = page.locator(".sidebar .brand-mark").first();
    await expect(brandMark).toBeVisible();
    const imageState = await brandMark.evaluate((element) => {
      const image = element as HTMLImageElement;
      return {
        complete: image.complete,
        naturalHeight: image.naturalHeight,
        naturalWidth: image.naturalWidth,
      };
    });
    expect(imageState).toMatchObject({ complete: true });
    expect(imageState.naturalWidth).toBeGreaterThan(0);
    expect(imageState.naturalHeight).toBeGreaterThan(0);
    await expect(page.locator(".sidebar-brand-row")).not.toContainText("π");
  } finally {
    await app.close();
  }
});

test("real-mode session usage updates from get_session_stats after a turn", async () => {
  const root = fs.mkdtempSync(
    path.join(os.tmpdir(), "pi-deck-e2e-session-usage-"),
  );
  const projectCwd = path.join(root, "project");
  const agentDir = path.join(root, "agent");
  fs.mkdirSync(projectCwd, { recursive: true });
  fs.mkdirSync(agentDir, { recursive: true });

  const { app, page } = await launchPiDeck(
    fakeRealModeEnv({
      root,
      projectCwd,
      agentDir,
      fakePiArgs: ["--stream-delay-ms", "1", "--include-usage"],
    }),
  );
  try {
    await expectHealthyPreload(page);
    await enterSessionDetail(page);
    await page.getByLabel("Prompt text").fill("usage stats please");
    await page.getByRole("button", { name: "Send" }).click();
    await expect(
      page.getByText("Fake response to: usage stats please"),
    ).toBeVisible({ timeout: 20_000 });

    await page.locator(".usage-toggle").click();
    const usage = page.locator(".usage-stats");
    await expect(usage).toContainText("Context: 105 / 128,000");
    await expect(usage).toContainText("Tokens: 100 in / 10 out");
    await expect(usage).toContainText("Cache: 5 read / 0 write");
    await expect(usage).toContainText("Cost: $0.05");
  } finally {
    await app.close();
  }
});

test("real-mode workers inherit login-shell PATH for terminal CLI parity", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pi-deck-e2e-shell-env-"));
  const projectCwd = path.join(root, "project");
  const agentDir = path.join(root, "agent");
  const fakeBin = path.join(root, "fake-bin");
  const awsBin = path.join(root, "aws-bin");
  fs.mkdirSync(projectCwd, { recursive: true });
  fs.mkdirSync(agentDir, { recursive: true });
  fs.mkdirSync(fakeBin, { recursive: true });
  fs.mkdirSync(awsBin, { recursive: true });
  createAbsoluteShebangFakePiBinary(path.join(fakeBin, "pi"), [
    "--prompt-scenario",
    "env-probe",
    "--stream-delay-ms",
    "1",
  ]);
  fs.writeFileSync(
    path.join(awsBin, "aws"),
    `#!${process.execPath}\nconsole.log("aws-cli/2.99.0 deck-e2e");\n`,
    { mode: 0o755 },
  );
  const shellPath = createLoginEnvShell(
    path.join(root, "shell", "fake-login-shell"),
    [fakeBin, awsBin].join(path.delimiter),
  );

  const { app, page } = await launchPiDeck({
    PI_DECK_BACKEND: "real",
    PI_DECK_PROJECT_CWD: projectCwd,
    PI_CODING_AGENT_DIR: agentDir,
    PI_DECK_HOME: path.join(root, "pideck-home"),
    PI_DECK_USER_DATA_DIR: path.join(root, "user-data"),
    SHELL: shellPath,
    PATH: "/usr/bin:/bin",
  });
  try {
    await expectHealthyPreload(page);
    await enterSessionDetail(page);
    await page.getByLabel("Prompt text").fill("run aws probe");
    await page.getByRole("button", { name: "Send" }).click();
    await expect(
      page.getByText("AWS probe succeeded: aws-cli/2.99.0 deck-e2e"),
    ).toBeVisible({ timeout: 20_000 });
  } finally {
    await app.close();
  }
});

test("expanded tool details stay scrollable above the composer", async () => {
  const root = fs.mkdtempSync(
    path.join(os.tmpdir(), "pi-deck-e2e-tool-detail-layout-"),
  );
  const projectCwd = path.join(root, "project");
  const agentDir = path.join(root, "agent");
  fs.mkdirSync(projectCwd, { recursive: true });
  fs.mkdirSync(agentDir, { recursive: true });

  const { app, page } = await launchPiDeck(
    fakeRealModeEnv({
      root,
      projectCwd,
      agentDir,
      fakePiArgs: ["--prompt-scenario", "tool", "--stream-delay-ms", "1"],
    }),
  );
  try {
    await page.setViewportSize({ width: 920, height: 560 });
    await expectHealthyPreload(page);
    await enterSessionDetail(page);
    await page.getByLabel("Prompt text").fill("show a tool detail card");
    await page.getByRole("button", { name: "Send" }).click();

    const activityGroup = page.locator(".agent-activity-group").first();
    await expect(activityGroup).toBeVisible();
    await expect(activityGroup.locator(":scope > summary")).toContainText(
      "Agent activity",
    );
    await expect(activityGroup.locator(":scope > summary")).not.toContainText(
      "toolName",
    );
    await expect(
      page.getByText("Fake response to: show a tool detail card"),
    ).toBeVisible();
    await expect(activityGroup).not.toHaveAttribute("open", "");
    await activityGroup.locator(":scope > summary").click();
    await expect(activityGroup).toHaveAttribute("open", "");

    const toolMilestone = activityGroup
      .locator(".agent-activity-milestone")
      .filter({ hasText: "Inspected files" })
      .first();
    await expect(
      toolMilestone.locator(":scope > details > summary"),
    ).toBeVisible();
    await toolMilestone.locator(":scope > details > summary").click();

    const toolCard = activityGroup.locator(".tool-card").first();
    await expect(toolCard).toBeVisible();
    await expect(toolCard.getByText("Read", { exact: true })).toBeVisible();

    const outputPre = toolCard
      .locator(".tool-detail-section")
      .filter({ hasText: "Output" })
      .locator("pre");
    await outputPre.evaluate((pre) => {
      pre.style.whiteSpace = "pre";
      const wideLine = "wide-output-".repeat(90);
      pre.textContent = Array.from(
        { length: 80 },
        (_, index) => `${String(index + 1).padStart(2, "0")} ${wideLine}`,
      ).join("\n");
    });
    await page.locator(".timeline-scroll").evaluate((timeline) => {
      timeline.scrollTop = timeline.scrollHeight;
    });

    async function expandedToolMetrics(): Promise<{
      composerTop: number;
      detailsBottom: number;
      preBottom: number;
      preClientHeight: number;
      preScrollHeight: number;
      preClientWidth: number;
      preScrollWidth: number;
    }> {
      return page.evaluate(() => {
        const timeline =
          document.querySelector<HTMLElement>(".timeline-scroll");
        const composer = document.querySelector<HTMLElement>(".composer");
        const details = document.querySelector<HTMLElement>(
          ".agent-activity-group .tool-card details",
        );
        const pre = [
          ...document.querySelectorAll<HTMLElement>(
            ".agent-activity-group .tool-card .tool-detail-section pre",
          ),
        ].find((candidate) => candidate.textContent?.includes("wide-output-"));
        if (
          timeline === null ||
          composer === null ||
          details === null ||
          pre === null
        ) {
          throw new Error("Missing expanded tool detail layout fixture.");
        }
        const timelineRect = timeline.getBoundingClientRect();
        const composerRect = composer.getBoundingClientRect();
        const detailsRect = details.getBoundingClientRect();
        const preRect = pre.getBoundingClientRect();
        return {
          composerTop: Math.min(timelineRect.bottom, composerRect.top),
          detailsBottom: detailsRect.bottom,
          preBottom: preRect.bottom,
          preClientHeight: pre.clientHeight,
          preScrollHeight: pre.scrollHeight,
          preClientWidth: pre.clientWidth,
          preScrollWidth: pre.scrollWidth,
        };
      });
    }

    await toolCard.locator("summary").click();
    await expect(toolCard.locator("details")).toHaveAttribute("open", "");
    await expect
      .poll(async () => {
        const metrics = await expandedToolMetrics();
        return metrics.detailsBottom <= metrics.composerTop - 1;
      })
      .toBe(true);
    let metrics = await expandedToolMetrics();
    expect(metrics.preBottom).toBeLessThanOrEqual(metrics.composerTop - 1);
    expect(metrics.preScrollHeight).toBeGreaterThan(metrics.preClientHeight);
    expect(metrics.preScrollWidth).toBeGreaterThan(metrics.preClientWidth);

    await toolCard.locator("summary").click();
    await expect(toolCard.locator("details")).not.toHaveAttribute("open", "");
    await toolCard.locator("summary").click();
    await expect(toolCard.locator("details")).toHaveAttribute("open", "");
    await page.setViewportSize({ width: 920, height: 500 });
    await expect
      .poll(async () => {
        const metrics = await expandedToolMetrics();
        return metrics.detailsBottom <= metrics.composerTop - 1;
      })
      .toBe(true);
    metrics = await expandedToolMetrics();
    expect(metrics.preBottom).toBeLessThanOrEqual(metrics.composerTop - 1);
  } finally {
    await app.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("focused timeline keyboard navigation releases follow, yields detail reveal, and End reacquires", async () => {
  await withTimelineNativeInputFixture("keyboard-scroll", async (fixture) => {
    const { page, timeline, activityGroup } = fixture;

    await timeline.focus();
    await expect(timeline).toBeFocused();
    await assertTimelineNativeInputReady(timeline);
    const bottom = await timelineScrollSample(timeline);
    await expectTimelineNativePageUp(page, timeline, bottom.top);
    await waitForTimelineScrollToSettle(timeline);

    const readerGrowth = await appendTimelineGrowthAndSample(
      timeline,
      "keyboard-reader",
    );
    expectTimelineReaderKeptPosition(readerGrowth);

    // Keep the input target explicit after mutating the fixture layout.
    // End is explicit toward-end input. Merely assigning scrollTop to the end
    // would not exercise ownership reacquisition.
    await timeline.focus();
    await expect(timeline).toBeFocused();
    await assertTimelineNativeInputReady(timeline);
    await pressTimelineNativeKey(page, timeline, "End");
    await expectTimelineAtBottom(timeline);
    const followedGrowth = await appendTimelineGrowthAndSample(
      timeline,
      "keyboard-bottom",
    );
    expectTimelineFollowedGrowth(followedGrowth);

    const summary = activityGroup.locator(":scope > summary");
    await summary.click();
    await expect(activityGroup).toHaveAttribute("open", "");
    await expect(summary).toBeFocused();

    let detailIsBelowViewport = false;
    for (let pageIndex = 0; pageIndex < 3; pageIndex += 1) {
      await assertTimelineNativeInputReady(timeline);
      const beforePageUp = await timelineScrollSample(timeline);
      await expectTimelineNativePageUp(page, timeline, beforePageUp.top);
      await waitForTimelineScrollToSettle(timeline);
      detailIsBelowViewport = await activityGroup.evaluate((details) => {
        const timelineElement =
          details.closest<HTMLElement>(".timeline-scroll");
        if (timelineElement === null) {
          throw new Error("Missing timeline for opened detail.");
        }
        return (
          details.getBoundingClientRect().top >=
          timelineElement.getBoundingClientRect().bottom + 80
        );
      });
      if (detailIsBelowViewport) break;
    }
    expect(detailIsBelowViewport).toBe(true);

    await activityGroup.evaluate((details) => {
      const growth = document.createElement("div");
      growth.dataset.keyboardDetailGrowth = "true";
      growth.style.height = "160px";
      details.append(growth);
    });
    await page.setViewportSize({ width: 920, height: 540 });
    const detailSamples = await activityGroup.evaluate(async (details) => {
      const timelineElement = details.closest<HTMLElement>(".timeline-scroll");
      if (timelineElement === null) {
        throw new Error("Missing timeline for opened detail.");
      }
      const samples: boolean[] = [];
      for (let index = 0; index < 12; index += 1) {
        await new Promise<void>((resolve) =>
          requestAnimationFrame(() => resolve()),
        );
        samples.push(
          details.getBoundingClientRect().top >
            timelineElement.getBoundingClientRect().bottom,
        );
      }
      return samples;
    });
    expect(detailSamples.every(Boolean)).toBe(true);
  });
});

test("scrollbar navigation releases follow and reacquires only toward the end", async () => {
  await withTimelineNativeInputFixture("scrollbar-scroll", async (fixture) => {
    const { page, timeline } = fixture;

    // This fixture deliberately standardizes Chromium's native scrollbar.
    // It still drives the browser scrollbar with real mouse input (and thus
    // exercises the product's pointer/scroll ownership handlers), but does not
    // claim coverage of OS-themed scrollbar painting or overlay behavior.
    await timeline.evaluate(async (element) => {
      const fixtureStyles = new CSSStyleSheet();
      fixtureStyles.replaceSync(`
        .timeline-scroll[data-e2e-standard-scrollbar="true"]::-webkit-scrollbar {
          width: 16px;
          height: 16px;
        }
        .timeline-scroll[data-e2e-standard-scrollbar="true"]::-webkit-scrollbar-track {
          background: #e5e7eb;
        }
        .timeline-scroll[data-e2e-standard-scrollbar="true"]::-webkit-scrollbar-thumb {
          min-height: 24px;
          border: 0;
          border-radius: 0;
          background: #667085;
        }
        .timeline-scroll[data-e2e-standard-scrollbar="true"]::-webkit-scrollbar-button {
          display: none;
          width: 0;
          height: 0;
        }
      `);
      document.adoptedStyleSheets = [
        ...document.adoptedStyleSheets,
        fixtureStyles,
      ];
      element.dataset.e2eStandardScrollbar = "true";
      // Do not calculate a native scrollbar hit target until Chromium has
      // committed the fixture's pseudo-element geometry.
      await new Promise<void>((resolve) =>
        requestAnimationFrame(() => resolve()),
      );
    });
    test.info().annotations.push({
      type: "standardized-browser-scrollbar-input",
      description:
        "The test uses page.mouse to drag a test-styled Chromium scrollbar; it does not gate OS-themed or overlay scrollbar rendering.",
    });

    const readScrollbarGeometry = () =>
      timeline.evaluate((element) => {
        const rect = element.getBoundingClientRect();
        return {
          left: rect.left,
          top: rect.top,
          width: rect.width,
          height: rect.height,
          clientHeight: element.clientHeight,
          scrollHeight: element.scrollHeight,
          scrollTop: element.scrollTop,
          maxScrollTop: element.scrollHeight - element.clientHeight,
          gutter: element.offsetWidth - element.clientWidth,
          styledWidth: getComputedStyle(element, "::-webkit-scrollbar").width,
          styledThumbMinHeight: getComputedStyle(
            element,
            "::-webkit-scrollbar-thumb",
          ).minHeight,
          styledButtonDisplay: getComputedStyle(
            element,
            "::-webkit-scrollbar-button",
          ).display,
        };
      });

    const geometry = await readScrollbarGeometry();
    const maxScrollTop = geometry.maxScrollTop;
    expect(geometry.gutter).toBe(16);
    expect(geometry.styledWidth).toBe("16px");
    expect(geometry.styledThumbMinHeight).toBe("24px");
    expect(geometry.styledButtonDisplay).toBe("none");

    const dragBrowserScrollbarTo = async (targetRatio: number) => {
      const current = await readScrollbarGeometry();
      const thumbHeight = Math.max(
        24,
        (current.clientHeight / current.scrollHeight) * current.height,
      );
      const thumbTravel = current.height - thumbHeight;
      const startY =
        current.top +
        (current.maxScrollTop === 0
          ? 0
          : current.scrollTop / current.maxScrollTop) *
          thumbTravel +
        thumbHeight / 2;
      const targetY = current.top + targetRatio * thumbTravel + thumbHeight / 2;
      const x = current.left + current.width - current.gutter / 2;
      const before = await timelineScrollSample(timeline);
      await page.mouse.move(x, startY);
      await page.mouse.down();
      // A stepped synthetic move can be consumed as a single native track
      // increment in hidden Electron windows. Keep this a real thumb drag,
      // but dispatch its terminal movement directly so Chromium retains the
      // thumb capture through the intended geometry.
      await page.mouse.move(x, targetY);
      await page.mouse.up();
      const after = await timelineScrollSample(timeline);
      await test.info().attach(`browser-scrollbar-drag-${targetRatio}`, {
        body: JSON.stringify(
          {
            targetRatio,
            geometry: current,
            estimatedThumb: { height: thumbHeight, travel: thumbTravel },
            pointer: { x, startY, targetY },
            before,
            after,
          },
          null,
          2,
        ),
        contentType: "application/json",
      });
    };

    await dragBrowserScrollbarTo(0.55);
    await expect
      .poll(async () => (await timelineScrollSample(timeline)).top)
      .toBeGreaterThan(maxScrollTop * 0.35);
    await expect
      .poll(async () => (await timelineScrollSample(timeline)).top)
      .toBeLessThan(maxScrollTop * 0.7);
    await waitForTimelineScrollToSettle(timeline);
    const readerGrowth = await appendTimelineGrowthAndSample(
      timeline,
      "scrollbar-reader",
    );
    expectTimelineReaderKeptPosition(readerGrowth);

    // Aim 32 content pixels from the end, safely inside the app's 80px
    // threshold even after native thumb rounding. A fixed 98% target can stop
    // outside that threshold as transcript/viewport geometry changes (CI
    // measured 89px remaining), which correctly does not reacquire follow.
    const towardEndGeometry = await readScrollbarGeometry();
    await dragBrowserScrollbarTo(
      Math.max(0, 1 - 32 / towardEndGeometry.maxScrollTop),
    );
    await expectTimelineAtBottom(timeline);
    const followedGrowth = await appendTimelineGrowthAndSample(
      timeline,
      "scrollbar-bottom",
    );
    expectTimelineFollowedGrowth(followedGrowth);
  });
});

test("small upward wheel gestures relinquish timeline bottom follow", async () => {
  const root = fs.mkdtempSync(
    path.join(os.tmpdir(), "pi-deck-e2e-small-wheel-scroll-"),
  );
  const projectCwd = path.join(root, "project");
  const agentDir = path.join(root, "agent");
  fs.mkdirSync(projectCwd, { recursive: true });
  fs.mkdirSync(agentDir, { recursive: true });

  const { app, page } = await launchPiDeck(
    fakeRealModeEnv({
      root,
      projectCwd,
      agentDir,
      fakePiArgs: ["--stream-delay-ms", "1"],
    }),
  );
  try {
    await page.setViewportSize({ width: 920, height: 500 });
    await expectHealthyPreload(page);
    await enterSessionDetail(page);
    await page.getByLabel("Prompt text").fill("small wheel navigation");
    await page.getByRole("button", { name: "Send" }).click();
    await expect(
      page.getByText("Fake response to: small wheel navigation"),
    ).toBeVisible();

    const timeline = page.locator(".timeline-scroll");
    await timeline.evaluate((element) => {
      const content = element.querySelector<HTMLElement>(".timeline-content");
      if (content === null) {
        throw new Error("Missing timeline content wrapper.");
      }
      for (let index = 0; index < 20; index += 1) {
        const row = document.createElement("div");
        row.className = "timeline-row";
        row.style.height = "100px";
        row.style.contentVisibility = "visible";
        row.textContent = `Stationary history row ${index}`;
        content.append(row);
      }
    });
    await timeline.hover();
    await page.mouse.wheel(0, 10_000);
    await expect
      .poll(async () =>
        timeline.evaluate((element) =>
          Math.max(
            0,
            element.scrollHeight - element.scrollTop - element.clientHeight,
          ),
        ),
      )
      .toBeLessThanOrEqual(1);

    for (let index = 0; index < 4; index += 1) {
      await page.mouse.wheel(0, -20);
      await timeline.evaluate(
        () =>
          new Promise<void>((resolve) =>
            requestAnimationFrame(() => resolve()),
          ),
      );
    }
    const readingDistance = await timeline.evaluate((element) =>
      Math.max(
        0,
        element.scrollHeight - element.scrollTop - element.clientHeight,
      ),
    );
    expect(readingDistance).toBeGreaterThanOrEqual(60);

    // Keep the history stationary beyond the short input-correlation window so
    // ownership, rather than a recent wheel timestamp, protects the reader.
    const stationarySamples = await timeline.evaluate(async (element) => {
      const samples: number[] = [];
      for (let index = 0; index < 75; index += 1) {
        await new Promise<void>((resolve) =>
          requestAnimationFrame(() => resolve()),
        );
        samples.push(
          Math.max(
            0,
            element.scrollHeight - element.scrollTop - element.clientHeight,
          ),
        );
      }
      return samples;
    });
    expect(stationarySamples.every((distance) => distance >= 60)).toBe(true);

    const growthSamples = await timeline.evaluate(async (element) => {
      const content = element.querySelector<HTMLElement>(".timeline-content");
      if (content === null) {
        throw new Error("Missing timeline content wrapper.");
      }
      const growth = document.createElement("div");
      growth.dataset.readerLayoutGrowth = "true";
      growth.style.height = "180px";
      content.append(growth);

      const samples: number[] = [];
      for (let index = 0; index < 12; index += 1) {
        await new Promise<void>((resolve) =>
          requestAnimationFrame(() => resolve()),
        );
        samples.push(
          Math.max(
            0,
            element.scrollHeight - element.scrollTop - element.clientHeight,
          ),
        );
      }
      return samples;
    });
    expect(growthSamples.every((distance) => distance >= 60)).toBe(true);

    await page.mouse.wheel(0, 10_000);
    await expect
      .poll(async () =>
        timeline.evaluate((element) =>
          Math.max(
            0,
            element.scrollHeight - element.scrollTop - element.clientHeight,
          ),
        ),
      )
      .toBeLessThanOrEqual(1);

    const bottomGrowthSamples = await timeline.evaluate(async (element) => {
      const content = element.querySelector<HTMLElement>(".timeline-content");
      if (content === null) {
        throw new Error("Missing timeline content wrapper.");
      }
      const growth = document.createElement("div");
      growth.style.height = "140px";
      content.append(growth);

      const samples: number[] = [];
      for (let index = 0; index < 12; index += 1) {
        await new Promise<void>((resolve) =>
          requestAnimationFrame(() => resolve()),
        );
        samples.push(
          Math.max(
            0,
            element.scrollHeight - element.scrollTop - element.clientHeight,
          ),
        );
      }
      return samples;
    });
    expect(
      bottomGrowthSamples.slice(2).every((distance) => distance <= 1),
    ).toBe(true);
  } finally {
    await app.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("manual timeline navigation disarms an opened detail reveal", async () => {
  const root = fs.mkdtempSync(
    path.join(os.tmpdir(), "pi-deck-e2e-detail-scroll-owner-"),
  );
  const projectCwd = path.join(root, "project");
  const agentDir = path.join(root, "agent");
  fs.mkdirSync(projectCwd, { recursive: true });
  fs.mkdirSync(agentDir, { recursive: true });

  const { app, page } = await launchPiDeck(
    fakeRealModeEnv({
      root,
      projectCwd,
      agentDir,
      fakePiArgs: ["--prompt-scenario", "tool", "--stream-delay-ms", "1"],
    }),
  );
  try {
    await page.setViewportSize({ width: 920, height: 500 });
    await expectHealthyPreload(page);
    await enterSessionDetail(page);
    await page.getByLabel("Prompt text").fill("detail scroll ownership");
    await page.getByRole("button", { name: "Send" }).click();
    await expect(
      page.getByText("Fake response to: detail scroll ownership"),
    ).toBeVisible();

    const activityGroup = page.locator(".agent-activity-group").first();
    const summary = activityGroup.locator(":scope > summary");
    await page.locator(".timeline-scroll").evaluate((timeline) => {
      const content = timeline.querySelector<HTMLElement>(".timeline-content");
      if (content === null) {
        throw new Error("Missing timeline content wrapper.");
      }
      for (const row of content.querySelectorAll<HTMLElement>(
        ".timeline-row, .agent-activity-row, .diagnostic-message",
      )) {
        row.style.contentVisibility = "visible";
      }
      for (let index = 0; index < 15; index += 1) {
        const row = document.createElement("div");
        row.className = "timeline-row";
        row.style.height = "100px";
        row.style.contentVisibility = "visible";
        row.textContent = `Later conversation message ${index}`;
        content.append(row);
      }
    });

    await summary.click();
    await expect(activityGroup).toHaveAttribute("open", "");
    const bottomSamples = await page
      .locator(".timeline-scroll")
      .evaluate(async (timeline) => {
        timeline.dispatchEvent(
          new WheelEvent("wheel", { bubbles: true, deltaY: 10_000 }),
        );
        timeline.scrollTop = timeline.scrollHeight;
        timeline.dispatchEvent(new Event("scroll", { bubbles: true }));
        const samples: Array<{ top: number; distance: number }> = [];
        for (let index = 0; index < 34; index += 1) {
          samples.push({
            top: timeline.scrollTop,
            distance: Math.max(
              0,
              timeline.scrollHeight -
                timeline.scrollTop -
                timeline.clientHeight,
            ),
          });
          await new Promise((resolve) => window.setTimeout(resolve, 100));
        }
        return samples;
      });
    expect(bottomSamples.every((sample) => sample.distance <= 1)).toBe(true);
    expect(
      Math.max(...bottomSamples.map((sample) => sample.top)) -
        Math.min(...bottomSamples.map((sample) => sample.top)),
    ).toBeLessThanOrEqual(1);

    // A new explicit open owns one reveal again.
    await summary.click();
    await summary.click();
    await expect(activityGroup).toHaveAttribute("open", "");
    await expect
      .poll(async () =>
        page.evaluate(() => {
          const timeline =
            document.querySelector<HTMLElement>(".timeline-scroll");
          const composer = document.querySelector<HTMLElement>(".composer");
          const details = document.querySelector<HTMLElement>(
            ".agent-activity-group",
          );
          if (timeline === null || composer === null || details === null) {
            throw new Error("Missing detail reveal fixture.");
          }
          return (
            details.getBoundingClientRect().bottom <=
            Math.min(
              timeline.getBoundingClientRect().bottom,
              composer.getBoundingClientRect().top,
            ) -
              10
          );
        }),
      )
      .toBe(true);

    const readingSamples = await page
      .locator(".timeline-scroll")
      .evaluate(async (timeline) => {
        timeline.scrollTop = timeline.scrollHeight;
        timeline.dispatchEvent(new Event("scroll", { bubbles: true }));
        timeline.dispatchEvent(
          new WheelEvent("wheel", { bubbles: true, deltaY: -1_000 }),
        );
        timeline.scrollTop = Math.max(
          0,
          timeline.scrollHeight - timeline.clientHeight - 260,
        );
        timeline.dispatchEvent(new Event("scroll", { bubbles: true }));
        const details = timeline.querySelector<HTMLElement>(
          ".agent-activity-group",
        );
        if (details === null) {
          throw new Error("Missing opened detail.");
        }
        const growth = document.createElement("div");
        growth.style.height = "180px";
        growth.dataset.asyncDetailGrowth = "true";
        details.append(growth);
        const composer = document.querySelector<HTMLElement>(".composer");
        if (composer === null) {
          throw new Error("Missing composer resize fixture.");
        }
        composer.style.paddingBottom = "36px";
        const samples: Array<{
          detailsBottom: number;
          timelineTop: number;
          scrollTop: number;
        }> = [];
        for (let index = 0; index < 16; index += 1) {
          samples.push({
            detailsBottom: details.getBoundingClientRect().bottom,
            timelineTop: timeline.getBoundingClientRect().top,
            scrollTop: timeline.scrollTop,
          });
          await new Promise((resolve) => window.setTimeout(resolve, 100));
        }
        return samples;
      });
    await page.setViewportSize({ width: 920, height: 540 });
    await expect
      .poll(async () =>
        page.evaluate(() => {
          const timeline =
            document.querySelector<HTMLElement>(".timeline-scroll");
          const details = document.querySelector<HTMLElement>(
            ".agent-activity-group",
          );
          if (timeline === null || details === null) {
            throw new Error("Missing resized detail fixture.");
          }
          return (
            details.getBoundingClientRect().bottom <
            timeline.getBoundingClientRect().top
          );
        }),
      )
      .toBe(true);
    const afterResizeSamples = await page.evaluate(async () => {
      const timeline = document.querySelector<HTMLElement>(".timeline-scroll");
      const details = document.querySelector<HTMLElement>(
        ".agent-activity-group",
      );
      if (timeline === null || details === null) {
        throw new Error("Missing resized detail fixture.");
      }
      const samples: boolean[] = [];
      for (let index = 0; index < 12; index += 1) {
        await new Promise<void>((resolve) =>
          requestAnimationFrame(() => resolve()),
        );
        samples.push(
          details.getBoundingClientRect().bottom <
            timeline.getBoundingClientRect().top,
        );
      }
      return samples;
    });
    expect(
      readingSamples
        .slice(-8)
        .every((sample) => sample.detailsBottom < sample.timelineTop),
    ).toBe(true);
    expect(afterResizeSamples.every(Boolean)).toBe(true);
  } finally {
    await app.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("oversized detail reveal settles once through growth and resize", async () => {
  const root = fs.mkdtempSync(
    path.join(os.tmpdir(), "pi-deck-e2e-oversized-detail-"),
  );
  const projectCwd = path.join(root, "project");
  const agentDir = path.join(root, "agent");
  fs.mkdirSync(projectCwd, { recursive: true });
  fs.mkdirSync(agentDir, { recursive: true });

  const { app, page } = await launchPiDeck(
    fakeRealModeEnv({
      root,
      projectCwd,
      agentDir,
      fakePiArgs: ["--prompt-scenario", "tool", "--stream-delay-ms", "1"],
    }),
  );
  try {
    await page.setViewportSize({ width: 920, height: 500 });
    await expectHealthyPreload(page);
    await enterSessionDetail(page);
    await page.getByLabel("Prompt text").fill("oversized detail stability");
    await page.getByRole("button", { name: "Send" }).click();
    await expect(
      page.getByText("Fake response to: oversized detail stability"),
    ).toBeVisible();

    const activityGroup = page.locator(".agent-activity-group").first();
    await activityGroup.evaluate((details) => {
      const growth = document.createElement("div");
      growth.dataset.oversizedGrowth = "true";
      growth.style.height = "900px";
      details.append(growth);
    });
    await activityGroup.locator(":scope > summary").click();
    await expect(activityGroup).toHaveAttribute("open", "");

    async function sampleReveal(
      count: number,
    ): Promise<
      Array<{ scrollTop: number; detailsBottom: number; safeBottom: number }>
    > {
      return page
        .locator(".timeline-scroll")
        .evaluate(async (timeline, sampleCount) => {
          const details = timeline.querySelector<HTMLElement>(
            ".agent-activity-group",
          );
          const composer = document.querySelector<HTMLElement>(".composer");
          if (details === null || composer === null) {
            throw new Error("Missing oversized detail fixture.");
          }
          const samples = [];
          for (let index = 0; index < sampleCount; index += 1) {
            samples.push({
              scrollTop: timeline.scrollTop,
              detailsBottom: details.getBoundingClientRect().bottom,
              safeBottom:
                Math.min(
                  timeline.getBoundingClientRect().bottom,
                  composer.getBoundingClientRect().top,
                ) - 12,
            });
            await new Promise((resolve) => window.setTimeout(resolve, 100));
          }
          return samples;
        }, count);
    }

    const initialSamples = await sampleReveal(16);
    const initialSettled = initialSamples.slice(4);
    expect(
      Math.max(...initialSettled.map((sample) => sample.scrollTop)) -
        Math.min(...initialSettled.map((sample) => sample.scrollTop)),
    ).toBeLessThanOrEqual(2);
    expect(
      initialSettled.every(
        (sample) => Math.abs(sample.detailsBottom - sample.safeBottom) <= 2,
      ),
    ).toBe(true);

    await activityGroup
      .locator('[data-oversized-growth="true"]')
      .evaluate((growth) => {
        (growth as HTMLElement).style.height = "1100px";
      });
    const growthSamples = await sampleReveal(12);
    expect(
      Math.max(...growthSamples.slice(3).map((sample) => sample.scrollTop)) -
        Math.min(...growthSamples.slice(3).map((sample) => sample.scrollTop)),
    ).toBeLessThanOrEqual(2);
    expect(
      growthSamples
        .slice(3)
        .every(
          (sample) => Math.abs(sample.detailsBottom - sample.safeBottom) <= 2,
        ),
    ).toBe(true);

    await page.setViewportSize({ width: 920, height: 540 });
    const resizeSamples = await sampleReveal(12);
    expect(
      Math.max(...resizeSamples.slice(3).map((sample) => sample.scrollTop)) -
        Math.min(...resizeSamples.slice(3).map((sample) => sample.scrollTop)),
    ).toBeLessThanOrEqual(2);
    expect(
      resizeSamples
        .slice(3)
        .every(
          (sample) => Math.abs(sample.detailsBottom - sample.safeBottom) <= 2,
        ),
    ).toBe(true);
  } finally {
    await app.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("streaming Agent activity follows bottom without bouncing", async () => {
  const root = fs.mkdtempSync(
    path.join(os.tmpdir(), "pi-deck-e2e-scroll-follow-"),
  );
  const projectCwd = path.join(root, "project");
  const agentDir = path.join(root, "agent");
  fs.mkdirSync(projectCwd, { recursive: true });
  fs.mkdirSync(agentDir, { recursive: true });

  const { app, page } = await launchPiDeck(
    fakeRealModeEnv({
      root,
      projectCwd,
      agentDir,
      fakePiArgs: [
        "--prompt-scenario",
        "tool-stream-scroll",
        "--stream-delay-ms",
        "25",
      ],
    }),
  );
  try {
    await page.setViewportSize({ width: 920, height: 500 });
    await expectHealthyPreload(page);
    await enterSessionDetail(page);
    await page.getByLabel("Prompt text").fill("stream scroll follow");
    const sendButton = page.getByRole("button", { name: "Send" });
    await expect(sendButton).toBeEnabled({ timeout: 30_000 });
    await sendButton.click();
    await expect(page.locator(".agent-activity-group").first()).toBeVisible();
    await page.evaluate(() => {
      type ScrollSample = {
        bottomDistance: number;
        finalVisible: boolean;
        scrollHeight: number;
        scrollTop: number;
        clientHeight: number;
      };
      const windowWithSamples = window as unknown as {
        __piDeckScrollSamples?: ScrollSample[];
        __piDeckScrollSampler?: number;
      };
      const timeline = document.querySelector<HTMLElement>(".timeline-scroll");
      if (timeline === null) {
        throw new Error("Missing timeline scroll container.");
      }
      windowWithSamples.__piDeckScrollSamples = [];
      const sample = (): void => {
        windowWithSamples.__piDeckScrollSamples?.push({
          bottomDistance: Math.max(
            0,
            timeline.scrollHeight - timeline.scrollTop - timeline.clientHeight,
          ),
          finalVisible: Boolean(
            [...document.querySelectorAll(".assistant-message")].some((node) =>
              node.textContent?.includes(
                "Fake response to: stream scroll follow",
              ),
            ),
          ),
          scrollHeight: timeline.scrollHeight,
          scrollTop: timeline.scrollTop,
          clientHeight: timeline.clientHeight,
        });
      };
      sample();
      windowWithSamples.__piDeckScrollSampler = window.setInterval(sample, 16);
    });
    await expect(
      page.getByText("Fake response to: stream scroll follow"),
    ).toBeVisible({ timeout: 20_000 });
    // The final assistant delta precedes agent_settled; leave the sampler active
    // long enough to include that terminal transition as well.
    await page.waitForTimeout(250);

    const samples = await page.evaluate(() => {
      type ScrollSample = {
        bottomDistance: number;
        finalVisible: boolean;
        scrollHeight: number;
        scrollTop: number;
        clientHeight: number;
      };
      const windowWithSamples = window as unknown as {
        __piDeckScrollSamples?: ScrollSample[];
        __piDeckScrollSampler?: number;
      };
      if (windowWithSamples.__piDeckScrollSampler !== undefined) {
        window.clearInterval(windowWithSamples.__piDeckScrollSampler);
      }
      return windowWithSamples.__piDeckScrollSamples ?? [];
    });

    const overflowingSamples = samples.filter(
      (sample) => sample.scrollHeight > sample.clientHeight + 20,
    );
    expect(overflowingSamples.length).toBeGreaterThan(5);
    const upwardDrops = overflowingSamples.slice(1).filter((sample, index) => {
      const previous = overflowingSamples[index];
      return (
        sample.scrollHeight >= previous.scrollHeight &&
        sample.scrollTop + 2 < previous.scrollTop
      );
    });
    expect(upwardDrops).toEqual([]);
    const finalSample = samples[samples.length - 1];
    expect(
      finalSample?.bottomDistance ?? Number.POSITIVE_INFINITY,
    ).toBeLessThanOrEqual(80);
  } finally {
    await app.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("streaming Agent activity respects manual scroll intent", async () => {
  const root = fs.mkdtempSync(
    path.join(os.tmpdir(), "pi-deck-e2e-scroll-manual-"),
  );
  const projectCwd = path.join(root, "project");
  const agentDir = path.join(root, "agent");
  fs.mkdirSync(projectCwd, { recursive: true });
  fs.mkdirSync(agentDir, { recursive: true });

  const { app, page } = await launchPiDeck(
    fakeRealModeEnv({
      root,
      projectCwd,
      agentDir,
      fakePiArgs: [
        "--prompt-scenario",
        "tool-stream-scroll",
        "--stream-delay-ms",
        "60",
      ],
    }),
  );
  try {
    await page.setViewportSize({ width: 920, height: 500 });
    await expectHealthyPreload(page);
    await enterSessionDetail(page);
    await page.getByLabel("Prompt text").fill("stream manual scroll");
    const sendButton = page.getByRole("button", { name: "Send" });
    await expect(sendButton).toBeEnabled({ timeout: 30_000 });
    await sendButton.click();
    await expect
      .poll(async () =>
        page
          .locator(".timeline-scroll")
          .evaluate((timeline: HTMLElement) =>
            Math.max(0, timeline.scrollHeight - timeline.clientHeight),
          ),
      )
      .toBeGreaterThan(120);

    let manualStart = { bottomDistance: 0, scrollTop: 0 };
    await expect
      .poll(async () => {
        manualStart = await page
          .locator(".timeline-scroll")
          .evaluate((timeline: HTMLElement) => {
            timeline.dispatchEvent(
              new WheelEvent("wheel", { bubbles: true, deltaY: -1_000 }),
            );
            timeline.scrollTop = 0;
            timeline.dispatchEvent(new Event("scroll", { bubbles: true }));
            return {
              bottomDistance: Math.max(
                0,
                timeline.scrollHeight -
                  timeline.scrollTop -
                  timeline.clientHeight,
              ),
              scrollTop: timeline.scrollTop,
            };
          });
        return manualStart.bottomDistance;
      })
      .toBeGreaterThan(80);
    expect(manualStart.scrollTop).toBe(0);

    await expect
      .poll(async () => page.locator(".agent-activity-milestone").count())
      .toBeGreaterThanOrEqual(14);
    const whileReading = await page
      .locator(".timeline-scroll")
      .evaluate((timeline: HTMLElement) => ({
        bottomDistance: Math.max(
          0,
          timeline.scrollHeight - timeline.scrollTop - timeline.clientHeight,
        ),
        scrollTop: timeline.scrollTop,
      }));
    expect(whileReading.scrollTop).toBeLessThanOrEqual(30);
    expect(whileReading.bottomDistance).toBeGreaterThan(80);

    // End is explicit toward-end input, so it both reaches the actual bottom
    // and returns follow ownership to the live stream. Setting scrollTop alone
    // would skip the user-intent path under test.
    const timeline = page.locator(".timeline-scroll");
    await timeline.focus();
    await expect(timeline).toBeFocused();
    await page.keyboard.press("End");
    await expect
      .poll(async () =>
        timeline.evaluate((element) =>
          Math.max(
            0,
            element.scrollHeight - element.scrollTop - element.clientHeight,
          ),
        ),
      )
      .toBeLessThanOrEqual(1);
    await expect(
      page.getByText("Fake response to: stream manual scroll"),
    ).toBeVisible({ timeout: 20_000 });
    const finalDistance = await page
      .locator(".timeline-scroll")
      .evaluate((timeline: HTMLElement) =>
        Math.max(
          0,
          timeline.scrollHeight - timeline.scrollTop - timeline.clientHeight,
        ),
      );
    expect(finalDistance).toBeLessThanOrEqual(80);
  } finally {
    await app.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("tool-heavy turns use a compact agent activity hierarchy", async () => {
  const root = fs.mkdtempSync(
    path.join(os.tmpdir(), "pi-deck-e2e-agent-activity-"),
  );
  const projectCwd = path.join(root, "project");
  const agentDir = path.join(root, "agent");
  fs.mkdirSync(projectCwd, { recursive: true });
  fs.mkdirSync(agentDir, { recursive: true });

  const { app, page } = await launchPiDeck(
    fakeRealModeEnv({
      root,
      projectCwd,
      agentDir,
      fakePiArgs: [
        "--prompt-scenario",
        "tool-heavy",
        "--stream-delay-ms",
        "10",
      ],
    }),
  );
  try {
    await expectHealthyPreload(page);
    await enterSessionDetail(page);
    await page.getByLabel("Prompt text").fill("summarize after tool work");
    await page.getByRole("button", { name: "Send" }).click();

    const activityGroup = page.locator(".agent-activity-group").first();
    const groupSummary = activityGroup.locator(":scope > summary");
    await expect(groupSummary).toContainText("Agent activity");
    await expect(groupSummary).toContainText(/5 milestones/);
    await expect(groupSummary).not.toContainText("toolName");
    await expect(groupSummary).not.toContainText("renderer tests passed");

    await expect(
      page.getByText("Fake response to: summarize after tool work"),
    ).toBeVisible();
    await expect(
      page.getByLabel("Agent activity, 5 milestones from 60 steps, completed"),
    ).toBeVisible();
    await expect(activityGroup).not.toHaveAttribute("open", "");

    await groupSummary.focus();
    await expect(groupSummary).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(activityGroup).toHaveAttribute("open", "");
    const milestones = activityGroup.locator(".agent-activity-milestone");
    await expect(milestones).toHaveCount(5);
    await expect(
      activityGroup.locator(".agent-activity-tool-card"),
    ).toHaveCount(59);
    await expect(
      activityGroup.locator(".agent-activity-tool-card").first(),
    ).toBeHidden();
    await expect(activityGroup.locator(".tool-status").first()).toBeHidden();
    await expect(activityGroup.locator(".agent-activity-steps")).toHaveCSS(
      "overflow-y",
      "auto",
    );
    const activityStepsBox = await activityGroup
      .locator(".agent-activity-steps")
      .boundingBox();
    expect(
      activityStepsBox?.height ?? Number.POSITIVE_INFINITY,
    ).toBeLessThanOrEqual(570);
    await expect(activityGroup.getByText("Thinking…")).toHaveCount(0);
    await expect(
      activityGroup.getByText("Reasoned about the task"),
    ).toBeVisible();
    await expect(
      activityGroup.locator(
        '.agent-activity-milestone > details > summary:has-text("Inspected files · 56 raw steps")',
      ),
    ).toBeVisible();
    await expect(
      activityGroup.locator(
        '.agent-activity-milestone > details > summary:has-text("Searched the codebase")',
      ),
    ).toBeVisible();
    await expect(
      activityGroup.locator(
        '.agent-activity-milestone > details > summary:has-text("Ran a shell command")',
      ),
    ).toBeVisible();

    const repeatedReadSummary = activityGroup
      .locator(".agent-activity-milestone")
      .filter({ hasText: "Inspected files · 56 raw steps" })
      .locator(":scope > details > summary");
    await repeatedReadSummary.click();
    const repeatedReadTrace = repeatedReadSummary.locator("..");
    await expect(
      repeatedReadTrace.locator(
        ".agent-activity-raw-trace .agent-activity-step",
      ),
    ).toHaveCount(56);
    await expect(
      repeatedReadTrace.locator(".agent-activity-tool-card"),
    ).toHaveCount(56);

    const bashSummary = activityGroup
      .locator(".agent-activity-milestone")
      .filter({ hasText: "Ran a shell command" })
      .locator(":scope > details > summary");
    await bashSummary.click();
    await expect(
      activityGroup
        .locator(".tool-card pre")
        .filter({ hasText: "renderer tests passed" }),
    ).toBeHidden();
    await bashSummary.locator("..").locator(".tool-card summary").click();
    const bashToolDetails = bashSummary.locator("..").locator(".tool-card");
    await expect(
      bashToolDetails.locator(".tool-detail-section h4", {
        hasText: "Command",
      }),
    ).toBeVisible();
    await expect(
      bashToolDetails.locator(".tool-detail-section h4", { hasText: "stdout" }),
    ).toBeVisible();
    await expect(
      bashToolDetails.locator(".tool-detail-section h4", {
        hasText: "Exit status",
      }),
    ).toBeVisible();
    await expect(
      activityGroup
        .locator(".tool-card pre")
        .filter({ hasText: "renderer tests passed" }),
    ).toBeVisible();
    await expect(page.locator(".assistant-message").last()).toContainText(
      "Fake response to: summarize after tool work",
    );
  } finally {
    await app.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("failed tool activity remains conspicuous and inspectable", async () => {
  const root = fs.mkdtempSync(
    path.join(os.tmpdir(), "pi-deck-e2e-agent-activity-error-"),
  );
  const projectCwd = path.join(root, "project");
  const agentDir = path.join(root, "agent");
  fs.mkdirSync(projectCwd, { recursive: true });
  fs.mkdirSync(agentDir, { recursive: true });

  const { app, page } = await launchPiDeck(
    fakeRealModeEnv({
      root,
      projectCwd,
      agentDir,
      fakePiArgs: ["--prompt-scenario", "tool-error", "--stream-delay-ms", "1"],
    }),
  );
  try {
    await expectHealthyPreload(page);
    await enterSessionDetail(page);
    await page.getByLabel("Prompt text").fill("show a failed tool");
    await page.getByRole("button", { name: "Send" }).click();

    const activityGroup = page.locator(".agent-activity-group").first();
    await expect(activityGroup.locator(":scope > summary")).toContainText(
      "failed",
    );
    await expect(activityGroup).toHaveAttribute("open", "");
    const failedMilestone = activityGroup
      .locator(".agent-activity-milestone.error")
      .filter({ hasText: "Failed" })
      .first();
    await expect(failedMilestone).toContainText("Failed");
    await failedMilestone.locator(":scope > details > summary").click();
    await expect(failedMilestone.locator(".tool-status.error")).toContainText(
      "error",
    );

    await failedMilestone.locator(".tool-card summary").click();
    await expect(
      failedMilestone.locator(".tool-detail-section h4", {
        hasText: "Command",
      }),
    ).toBeVisible();
    await expect(
      failedMilestone.locator(".tool-detail-section h4", { hasText: "stderr" }),
    ).toBeVisible();
    await expect(
      failedMilestone.locator(".tool-detail-section h4", {
        hasText: "Exit status",
      }),
    ).toBeVisible();
    await expect(
      failedMilestone
        .locator(".tool-card pre")
        .filter({ hasText: "fake command failed on stderr" }),
    ).toBeVisible();
    await expect(
      failedMilestone
        .locator(".tool-card pre")
        .filter({ hasText: "fake tool failed" }),
    ).toBeVisible();
    await expect(page.locator(".assistant-message").last()).toContainText(
      "Fake response to: show a failed tool",
    );

    await page.getByRole("button", { name: /^All Work/ }).click();
    const completedRow = page
      .locator(".activity-inbox-row")
      .filter({ hasText: "show a failed tool" });
    await expect(completedRow).toHaveClass(/activity-inbox-row--completed/);
    await expect(
      page
        .locator(".activity-inbox-row--needsAttention")
        .filter({ hasText: "show a failed tool" }),
    ).toHaveCount(0);
  } finally {
    await app.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("fake named workspace drafts keep fake backend and sidebar behavior", async () => {
  const root = fs.mkdtempSync(
    path.join(os.tmpdir(), "pi-deck-e2e-fake-workspace-draft-"),
  );
  const { app, page } = await launchPiDeck({
    PI_DECK_BACKEND: "fake",
    PI_DECK_HOME: path.join(root, "pideck-home"),
    PI_DECK_USER_DATA_DIR: path.join(root, "user-data"),
  });
  try {
    await expectHealthyPreload(page);
    await createWorkspaceInUi(page, "Fake named workspace");
    await selectWorkspaceInUi(page, "Fake named workspace");
    await enterSessionDetail(page);

    await expect(
      page.getByRole("heading", { name: /Untitled new session/ }),
    ).toBeVisible();
    await expect(page.locator(".pi-configuration-trigger")).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "Refresh sessions" }),
    ).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "Delete saved sessions" }),
    ).toHaveCount(0);
    await expect(page.locator('[data-testid^="session-actions-"]')).toHaveCount(
      0,
    );

    const prompt = "fake named workspace prompt";
    await page.getByLabel("Prompt text").fill(prompt);
    await page.getByRole("button", { name: "Send" }).click();
    await expect(
      page.getByText(`Fake response to: ${prompt}`, { exact: true }),
    ).toBeVisible();

    const runtime = await page.evaluate(async () => {
      const snapshot = await window.piDeck.chat.getSnapshot();
      const active = await window.piDeck.workspaces.getActive();
      return {
        backendMode: snapshot.backendMode,
        snapshotWorkspaceId: snapshot.workspaceId,
        activeWorkspaceId: active.activeWorkspace?.id,
        activeWorkspaceName: active.activeWorkspace?.name,
      };
    });
    expect(runtime).toMatchObject({
      backendMode: "fake",
      activeWorkspaceName: "Fake named workspace",
    });
    expect(runtime.activeWorkspaceId).toEqual(expect.any(String));
    expect(runtime.snapshotWorkspaceId).toBe(runtime.activeWorkspaceId);
  } finally {
    await app.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("default workspace stays implicit until a named workspace exists", async () => {
  const root = fs.mkdtempSync(
    path.join(os.tmpdir(), "pi-deck-e2e-default-disclosure-"),
  );
  const { app, page } = await launchPiDeck({
    PI_DECK_BACKEND: "fake",
    PI_DECK_HOME: path.join(root, "pideck-home"),
    PI_DECK_USER_DATA_DIR: path.join(root, "user-data"),
  });
  try {
    await expectHealthyPreload(page);
    await expectAllWorkLaunch(page);

    const defaultWorkspace = await page.evaluate(async () => {
      const result = await window.piDeck.workspaces.getActive();
      const workspace = result.workspaces.find(
        (candidate) => candidate.isDefault === true,
      );
      if (workspace === undefined) {
        throw new Error("Expected a stable default workspace.");
      }
      return workspace;
    });
    const defaultRow = page.getByRole("button", {
      name: `Workspace: ${defaultWorkspace.name}`,
    });
    await expect(defaultRow).toHaveCount(0);
    await expect(
      page
        .getByLabel("Current Work scope", { exact: true })
        .locator("option")
        .filter({ hasText: defaultWorkspace.name }),
    ).toHaveCount(0);
    await expect(
      page.getByTestId("workspace-tree").getByText("No workspaces yet.", {
        exact: true,
      }),
    ).toHaveCount(0);
    await expect(sidebarNewSessionButton(page)).toBeVisible();
    await expect(
      page.getByRole("button", { name: "New workspace…", exact: true }),
    ).toBeVisible();
    const defaultOwnedWork = page
      .locator(".activity-inbox-row")
      .filter({ hasText: "Extension approval request" });
    await expect(defaultOwnedWork).toBeVisible();
    await expect(defaultOwnedWork).not.toContainText(defaultWorkspace.name);
    await expect(defaultOwnedWork).not.toHaveAttribute(
      "aria-label",
      new RegExp(defaultWorkspace.name),
    );

    const globalPrompt = "Default-only global session";
    await enterSessionDetail(page);
    await page.getByLabel("Prompt text").fill(globalPrompt);
    await page.getByRole("button", { name: "Send" }).click();
    await expect(
      page.getByText(`Fake response to: ${globalPrompt}`, { exact: true }),
    ).toBeVisible();
    const globalSnapshot = await page.evaluate(() =>
      window.piDeck.chat.getSnapshot(),
    );
    expect(globalSnapshot.workspaceId).toBe(defaultWorkspace.id);
    await page.getByRole("button", { name: /^All Work/ }).click();
    await expectAllWorkLaunch(page);
    const persistedDefaultRow = page
      .locator(".activity-inbox-row")
      .filter({ hasText: globalPrompt });
    await expect(persistedDefaultRow).toBeVisible();
    await expect(persistedDefaultRow).not.toContainText(defaultWorkspace.name);

    await createWorkspaceInUi(page, "Named disclosure workspace");
    await expect(defaultRow).toBeVisible();
    await expect(
      page.getByRole("button", {
        name: "Workspace: Named disclosure workspace",
      }),
    ).toBeVisible();
    await expect(
      page
        .getByLabel("Current Work scope", { exact: true })
        .locator("option")
        .filter({ hasText: defaultWorkspace.name }),
    ).toHaveCount(1);

    const firstSessionRow = page.locator(".session-item").first();
    const sessionList = firstSessionRow.locator("..");
    await expect(firstSessionRow).toHaveCSS("display", "grid");
    const sessionListBox = await sessionList.boundingBox();
    const firstSessionRowBox = await firstSessionRow.boundingBox();
    expect(firstSessionRowBox?.width).toBeGreaterThanOrEqual(
      (sessionListBox?.width ?? 0) - 1,
    );
  } finally {
    await app.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("attachment selections release and revoke through preload/main IPC", async () => {
  const { app, page } = await launchPiDeck({ PI_DECK_BACKEND: "fake" });
  try {
    await expectHealthyPreload(page);
    const result = await page.evaluate(async (dataBase64) => {
      const api = (
        window as unknown as {
          piDeck: typeof window.piDeck;
        }
      ).piDeck.attachments;
      const ownerId = "attachment-e2e-owner-generation";
      const sessionId = "attachment-e2e-session";
      const request = (fileName: string) => ({
        ownerId,
        sessionId,
        images: [
          {
            fileName,
            mimeType: "image/png",
            size: 24,
            dataBase64,
          },
        ],
      });
      const first = await api.importImages(request("first.png"));
      if (!first.selected) {
        throw new Error("Expected image import to create a selection.");
      }
      await api.release({
        ownerId,
        selectedPathTokens: first.attachments.map(
          (attachment) => attachment.selectedPathToken,
        ),
      });
      const second = await api.importImages(request("second.png"));
      if (!second.selected) {
        throw new Error("Expected release to allow a replacement selection.");
      }
      await api.releaseOwner({ ownerId });
      try {
        await api.importImages(request("late.png"));
      } catch (error) {
        return error instanceof Error ? error.message : String(error);
      }
      throw new Error("Discarded attachment owner was unexpectedly reusable.");
    }, tinyPngBase64());
    expect(result).toMatch(/owner is no longer active/i);
  } finally {
    await app.close();
  }
});

test("icon controls retain names, neutral styles, and fit a 900×600 viewport", async () => {
  const userDataDir = createThemeUserData("light");
  const { app, page } = await launchPiDeck({
    PI_DECK_BACKEND: "fake",
    PI_DECK_USER_DATA_DIR: userDataDir,
  });
  try {
    await page.setViewportSize({ width: 900, height: 600 });
    await expectHealthyPreload(page);
    await enterSessionDetail(page);

    const send = page.getByRole("button", { name: "Send" });
    await page.getByLabel("Prompt text").fill("style check");
    await expect(send).toBeVisible();
    await expect(send).toBeEnabled();
    await expect(send).toHaveText("");
    const sendBox = await send.boundingBox();
    expect(sendBox).not.toBeNull();
    expect(
      (sendBox?.y ?? Infinity) + (sendBox?.height ?? 0),
    ).toBeLessThanOrEqual(600);
    await expect
      .poll(() =>
        send.evaluate((element) => getComputedStyle(element).backgroundColor),
      )
      .toBe("rgb(32, 33, 36)");
    await expect(
      page.getByRole("button", { name: "Add attachments" }),
    ).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");

    await send.click();
    const userBubble = page.locator(".user-bubble").last();
    await expect(userBubble).toHaveCSS(
      "background-color",
      "rgb(244, 244, 244)",
    );
    await expect(userBubble).toHaveCSS("color", "rgb(47, 47, 47)");
    await expect(userBubble).toHaveCSS("box-shadow", "none");

    const sidebarToggle = page.locator(".topbar .sidebar-toggle");
    await page.getByLabel("Prompt text").hover();
    await expect(sidebarToggle).not.toHaveAttribute("aria-describedby");
    await sidebarToggle.hover();
    await expect(page.getByRole("tooltip")).toHaveText(/sessions/);
    await expect(sidebarToggle).toHaveAttribute("aria-describedby");
    await page.getByLabel("Prompt text").hover();
    await expect(sidebarToggle).not.toHaveAttribute("aria-describedby");

    await expect
      .poll(() =>
        page.evaluate(
          () => document.documentElement.scrollWidth <= window.innerWidth,
        ),
      )
      .toBe(true);
    await page.screenshot({
      path: test.info().outputPath("ui-controls-900x600.png"),
    });
  } finally {
    await app.close();
    fs.rmSync(userDataDir, { recursive: true, force: true });
  }
});

test("long unbroken chat text does not overflow at 900×600", async () => {
  const { app, page } = await launchPiDeck({ PI_DECK_BACKEND: "fake" });
  try {
    await page.setViewportSize({ width: 900, height: 600 });
    await expectHealthyPreload(page);
    await enterSessionDetail(page);

    const token = "unbroken-chat-token-".repeat(180);
    const prompt = page.getByLabel("Prompt text");
    await prompt.fill(token);
    await page.getByRole("button", { name: "Send" }).click();

    const userBubble = page.locator(".user-bubble").last();
    const assistantMessage = page.locator(".assistant-message").last();
    await expect(userBubble).toContainText(token);
    await expect(assistantMessage).toContainText(token);
    await expect
      .poll(() =>
        page.evaluate(() => {
          const timeline = document.querySelector(".timeline-scroll");
          return (
            timeline !== null &&
            timeline.scrollWidth <= timeline.clientWidth + 1 &&
            document.documentElement.scrollWidth <= window.innerWidth
          );
        }),
      )
      .toBe(true);
  } finally {
    await app.close();
  }
});

test("composer has symmetric gutters at and below 560px", async () => {
  const { app, page } = await launchPiDeck({ PI_DECK_BACKEND: "fake" });
  try {
    await expectHealthyPreload(page);
    await enterSessionDetail(page);
    for (const width of [560, 320]) {
      await page.setViewportSize({ width, height: 600 });
      const composer = page.locator(".composer");
      const prompt = page.getByLabel("Prompt text");
      const send = page.getByRole("button", { name: "Send" });
      await expect(composer).toBeVisible();
      await expect(prompt).toBeVisible();
      await expect(send).toBeVisible();
      await prompt.fill("composer viewport check");
      await expect(send).toBeEnabled();

      const layout = await page.evaluate(() => {
        const composer = document.querySelector(".composer");
        const workspace = document.querySelector(".workspace");
        const input = document.querySelector(".composer-input-wrap");
        const send = document.querySelector(
          '.composer button[aria-label="Send"]',
        );
        if (
          composer === null ||
          workspace === null ||
          input === null ||
          send === null
        ) {
          throw new Error("Composer controls are missing.");
        }
        const composerBox = composer.getBoundingClientRect();
        const workspaceBox = workspace.getBoundingClientRect();
        const inputBox = input.getBoundingClientRect();
        const sendBox = send.getBoundingClientRect();
        return {
          leftGutter: composerBox.left - workspaceBox.left,
          rightGutter: workspaceBox.right - composerBox.right,
          inputWithinComposer:
            inputBox.left >= composerBox.left &&
            inputBox.right <= composerBox.right,
          sendWithinComposer:
            sendBox.left >= composerBox.left &&
            sendBox.right <= composerBox.right,
          sendWithinViewport:
            sendBox.left >= 0 && sendBox.right <= window.innerWidth,
          pageFits: document.documentElement.scrollWidth <= window.innerWidth,
        };
      });
      expect(
        Math.abs(layout.leftGutter - layout.rightGutter),
      ).toBeLessThanOrEqual(1);
      expect(layout.inputWithinComposer).toBe(true);
      expect(layout.sendWithinComposer).toBe(true);
      expect(layout.sendWithinViewport).toBe(true);
      expect(layout.pageFits).toBe(true);
    }
  } finally {
    await app.close();
  }
});

test("appearance preference switches themes and persists across relaunch", async () => {
  const userDataDir = createThemeUserData("dark");
  const env = {
    PI_DECK_BACKEND: "fake",
    PI_DECK_USER_DATA_DIR: userDataDir,
  };
  let launched = await launchPiDeck(env);

  try {
    await launched.page.setViewportSize({ width: 900, height: 600 });
    await expectHealthyPreload(launched.page);
    await expectAllWorkLaunch(launched.page);
    await enterSessionDetail(launched.page);
    const darkTrigger = launched.page.getByRole("button", {
      name: "Appearance: Dark",
    });
    await expect(darkTrigger).toBeVisible();
    await expect(launched.page.locator("html")).toHaveCSS(
      "color-scheme",
      "dark",
    );
    await expect(launched.page.locator(".app-shell")).toHaveCSS(
      "background-color",
      "rgb(23, 26, 31)",
    );
    await expect(launched.page.locator(".composer-input-wrap")).toHaveCSS(
      "background-color",
      "rgb(56, 56, 56)",
    );
    await expect
      .poll(() =>
        launched.app.evaluate(({ BrowserWindow, nativeTheme }) => ({
          background:
            BrowserWindow.getAllWindows()[0]
              ?.getBackgroundColor()
              .toLowerCase() ?? "",
          source: nativeTheme.themeSource,
        })),
      )
      .toEqual({ background: "#171a1f", source: "dark" });
    await launched.page.screenshot({
      path: test.info().outputPath("ui-controls-dark-900x600.png"),
    });

    await darkTrigger.click();
    const appearanceMenu = launched.page.getByRole("menu", {
      name: "Appearance options",
    });
    await expect(appearanceMenu).toBeVisible();
    const systemOption = launched.page.getByRole("menuitemradio", {
      name: "System",
      exact: true,
    });
    const lightOption = launched.page.getByRole("menuitemradio", {
      name: "Light",
      exact: true,
    });
    const darkOption = launched.page.getByRole("menuitemradio", {
      name: "Dark",
      exact: true,
    });
    const needsAttentionToggle = launched.page.getByRole("menuitemcheckbox", {
      name: "Needs attention",
      exact: true,
    });
    const needsAttentionTest = launched.page.getByRole("menuitem", {
      name: "Test needs attention sound",
    });
    const completedToggle = launched.page.getByRole("menuitemcheckbox", {
      name: "Completed",
      exact: true,
    });
    const completedTest = launched.page.getByRole("menuitem", {
      name: "Test completed sound",
    });
    await expect(darkOption).toHaveAttribute("aria-checked", "true");
    await expect(lightOption).toHaveAttribute("aria-checked", "false");
    await expect(needsAttentionToggle).toHaveAttribute("aria-checked", "true");
    await expect(completedToggle).toHaveAttribute("aria-checked", "true");
    await expect(systemOption).toBeFocused();
    await launched.page.keyboard.press("ArrowDown");
    await expect(lightOption).toBeFocused();
    await launched.page.keyboard.press("ArrowDown");
    await expect(darkOption).toBeFocused();
    await launched.page.keyboard.press("ArrowDown");
    await expect(needsAttentionToggle).toBeFocused();
    await launched.page.keyboard.press("ArrowDown");
    await expect(needsAttentionTest).toBeFocused();
    await launched.page.keyboard.press("ArrowDown");
    await expect(completedToggle).toBeFocused();
    await launched.page.keyboard.press("ArrowDown");
    await expect(completedTest).toBeFocused();
    await launched.page.keyboard.press("ArrowUp");
    await expect(completedToggle).toBeFocused();
    await launched.page.keyboard.press("Home");
    await expect(systemOption).toBeFocused();
    await launched.page.keyboard.press("End");
    await expect(completedTest).toBeFocused();
    await launched.page.keyboard.press("Escape");
    await expect(darkTrigger).toBeFocused();
    await expect(appearanceMenu).toHaveCount(0);

    await darkTrigger.click();
    await expect(systemOption).toBeFocused();
    await launched.page.keyboard.press("ArrowDown");
    await launched.page.keyboard.press("ArrowDown");
    await launched.page.keyboard.press("ArrowDown");
    await expect(needsAttentionToggle).toBeFocused();
    await launched.page.keyboard.press("Enter");
    await expect(appearanceMenu).toHaveCount(0);
    await expect(darkTrigger).toBeFocused();

    await darkTrigger.click();
    await expect(needsAttentionToggle).toHaveAttribute("aria-checked", "false");
    await expect(needsAttentionTest).toBeDisabled();
    await expect(systemOption).toBeFocused();
    await launched.page.keyboard.press("ArrowDown");
    await launched.page.keyboard.press("ArrowDown");
    await launched.page.keyboard.press("ArrowDown");
    await expect(needsAttentionToggle).toBeFocused();
    await launched.page.keyboard.press("ArrowDown");
    await expect(completedToggle).toBeFocused();
    await launched.page.keyboard.press("Tab");
    await expect(completedTest).toBeFocused();
    await launched.page.keyboard.press("Escape");
    await expect(darkTrigger).toBeFocused();

    await darkTrigger.click();
    await expect(systemOption).toBeFocused();
    await launched.page.keyboard.press("ArrowDown");
    await launched.page.keyboard.press("Enter");
    await expect(
      launched.page.getByRole("button", { name: "Appearance: Light" }),
    ).toBeVisible();
    await expect(launched.page.locator("html")).toHaveCSS(
      "color-scheme",
      "light",
    );
    await expect(launched.page.locator(".app-shell")).toHaveCSS(
      "background-color",
      "rgb(255, 255, 255)",
    );
    await expect
      .poll(() =>
        launched.app.evaluate(({ BrowserWindow, nativeTheme }) => ({
          background:
            BrowserWindow.getAllWindows()[0]
              ?.getBackgroundColor()
              .toLowerCase() ?? "",
          source: nativeTheme.themeSource,
        })),
      )
      .toEqual({ background: "#ffffff", source: "light" });
    await expect.poll(() => persistedTheme(userDataDir)).toBe("light");

    await launched.app.close();
    launched = await launchPiDeck(env);
    await launched.page.setViewportSize({ width: 900, height: 600 });
    await expectHealthyPreload(launched.page);
    const lightTrigger = launched.page.getByRole("button", {
      name: "Appearance: Light",
    });
    await expect(lightTrigger).toBeVisible();

    await lightTrigger.click();
    const relaunchedSystemOption = launched.page.getByRole("menuitemradio", {
      name: "System",
      exact: true,
    });
    const relaunchedDarkOption = launched.page.getByRole("menuitemradio", {
      name: "Dark",
      exact: true,
    });
    await expect(relaunchedSystemOption).toBeFocused();
    await launched.page.keyboard.press("ArrowDown");
    await launched.page.keyboard.press("ArrowDown");
    await expect(relaunchedDarkOption).toBeFocused();
    await launched.page.keyboard.press("Enter");
    await expect(
      launched.page.getByRole("button", { name: "Appearance: Dark" }),
    ).toBeVisible();
    await expect.poll(() => persistedTheme(userDataDir)).toBe("dark");

    await launched.page
      .getByRole("button", { name: "Appearance: Dark" })
      .click();
    const finalSystemOption = launched.page.getByRole("menuitemradio", {
      name: "System",
      exact: true,
    });
    await expect(finalSystemOption).toBeFocused();
    await launched.page.keyboard.press("Enter");
    await expect(
      launched.page.getByRole("button", { name: "Appearance: System" }),
    ).toBeVisible();
    await expect.poll(() => persistedTheme(userDataDir)).toBe("system");
    await expect
      .poll(() =>
        launched.app.evaluate(({ nativeTheme }) => nativeTheme.themeSource),
      )
      .toBe("system");
  } finally {
    await launched.app.close().catch(() => undefined);
    fs.rmSync(userDataDir, { recursive: true, force: true });
  }
});

test("session sound preferences toggle independently and persist across relaunch", async () => {
  const userDataDir = createThemeUserData("system");
  const env = {
    PI_DECK_BACKEND: "fake",
    PI_DECK_USER_DATA_DIR: userDataDir,
  };
  let launched = await launchPiDeck(env);

  try {
    await launched.page.setViewportSize({ width: 900, height: 600 });
    await expectHealthyPreload(launched.page);
    await expectAllWorkLaunch(launched.page);

    await launched.page
      .getByRole("button", { name: "Appearance: System" })
      .click();
    const needsAttentionToggle = launched.page.getByRole("menuitemcheckbox", {
      name: "Needs attention",
      exact: true,
    });
    const completedToggle = launched.page.getByRole("menuitemcheckbox", {
      name: "Completed",
      exact: true,
    });
    await expect(needsAttentionToggle).toHaveAttribute("aria-checked", "true");
    await expect(completedToggle).toHaveAttribute("aria-checked", "true");

    await needsAttentionToggle.click();
    await expect
      .poll(() => persistedSessionSounds(userDataDir))
      .toEqual({ needsAttention: false, completed: true });

    await launched.page
      .getByRole("button", { name: "Appearance: System" })
      .click();
    await launched.page
      .getByRole("menuitemcheckbox", { name: "Completed", exact: true })
      .click();
    await expect
      .poll(() => persistedSessionSounds(userDataDir))
      .toEqual({ needsAttention: false, completed: false });

    await launched.app.close();
    launched = await launchPiDeck(env);
    await launched.page.setViewportSize({ width: 900, height: 600 });
    await expectHealthyPreload(launched.page);
    await launched.page
      .getByRole("button", { name: "Appearance: System" })
      .click();
    await expect(
      launched.page.getByRole("menuitemcheckbox", {
        name: "Needs attention",
        exact: true,
      }),
    ).toHaveAttribute("aria-checked", "false");
    await expect(
      launched.page.getByRole("menuitemcheckbox", {
        name: "Completed",
        exact: true,
      }),
    ).toHaveAttribute("aria-checked", "false");

    await launched.page
      .getByRole("menuitemcheckbox", { name: "Completed", exact: true })
      .click();
    await expect
      .poll(() => persistedSessionSounds(userDataDir))
      .toEqual({ needsAttention: false, completed: true });
  } finally {
    await launched.app.close().catch(() => undefined);
    fs.rmSync(userDataDir, { recursive: true, force: true });
  }
});

test("session sounds avoid disabled gestures, recover safely, and leave Work usable", async () => {
  const userDataDir = createThemeUserData("system");
  fs.writeFileSync(
    path.join(userDataDir, "settings.json"),
    `${JSON.stringify(
      {
        theme: "system",
        maxRunningSessions: 4,
        warmWorkerLimit: 1,
        enableLoginShellEnvCapture: false,
        sessionSounds: { needsAttention: false, completed: false },
      },
      null,
      2,
    )}\n`,
  );
  const env = {
    PI_DECK_BACKEND: "fake",
    PI_DECK_USER_DATA_DIR: userDataDir,
  };
  const { app, page } = await launchPiDeck(env);

  try {
    await expectHealthyPreload(page);
    await expectAllWorkLaunch(page);
    await page.evaluate(() => {
      const metrics = {
        contexts: 0,
        liveContexts: 0,
        maxLiveContexts: 0,
        resumes: 0,
        oscillators: 0,
        activeNodes: 0,
        closes: 0,
        closesBeforeNodesEnded: 0,
        failNextResume: false,
        holdClose: false,
        releaseClose: undefined as (() => void) | undefined,
        endActiveNodes: undefined as (() => void) | undefined,
        endOnStop: false,
      };
      const nodes = new Set<{
        ended: boolean;
        end(): void;
        onended: (() => void) | null;
      }>();
      class InstrumentedAudioContext {
        readonly currentTime = 0;
        readonly destination = {} as AudioNode;

        constructor() {
          metrics.contexts += 1;
          metrics.liveContexts += 1;
          metrics.maxLiveContexts = Math.max(
            metrics.maxLiveContexts,
            metrics.liveContexts,
          );
        }

        resume(): Promise<void> {
          metrics.resumes += 1;
          if (metrics.failNextResume) {
            metrics.failNextResume = false;
            return Promise.reject(new Error("test audio failure"));
          }
          return Promise.resolve();
        }

        close(): Promise<void> {
          metrics.closes += 1;
          if (metrics.activeNodes !== 0) {
            metrics.closesBeforeNodesEnded += 1;
          }
          const finish = () => {
            metrics.liveContexts -= 1;
          };
          if (!metrics.holdClose) {
            finish();
            return Promise.resolve();
          }
          return new Promise((resolve) => {
            metrics.releaseClose = () => {
              finish();
              resolve();
            };
          });
        }

        createGain(): GainNode {
          return {
            gain: {
              setValueAtTime() {},
              exponentialRampToValueAtTime() {},
            },
            connect() {},
          } as unknown as GainNode;
        }

        createOscillator(): OscillatorNode {
          metrics.oscillators += 1;
          const node = {
            ended: false,
            onended: null as (() => void) | null,
            end() {
              if (node.ended) {
                return;
              }
              node.ended = true;
              metrics.activeNodes -= 1;
              node.onended?.();
            },
          };
          nodes.add(node);
          return {
            type: "sine",
            frequency: { setValueAtTime() {} },
            connect() {},
            start() {
              metrics.activeNodes += 1;
            },
            stop: () => {
              if (metrics.endOnStop) {
                node.end();
              }
            },
            get onended() {
              return node.onended;
            },
            set onended(listener) {
              node.onended = listener as (() => void) | null;
            },
          } as unknown as OscillatorNode;
        }
      }
      metrics.endActiveNodes = () => {
        for (const node of nodes) {
          node.end();
        }
      };
      Object.defineProperty(window, "AudioContext", {
        configurable: true,
        value: InstrumentedAudioContext,
      });
      (
        window as typeof window & {
          __sessionSoundMetrics?: typeof metrics;
        }
      ).__sessionSoundMetrics = metrics;
    });
    const soundMetrics = () =>
      page.evaluate(
        () =>
          (
            window as typeof window & {
              __sessionSoundMetrics: {
                contexts: number;
                liveContexts: number;
                maxLiveContexts: number;
                resumes: number;
                oscillators: number;
                activeNodes: number;
                closes: number;
                closesBeforeNodesEnded: number;
                failNextResume: boolean;
                holdClose: boolean;
                releaseClose?: () => void;
                endActiveNodes?: () => void;
              };
            }
          ).__sessionSoundMetrics,
      );
    const gesture = () =>
      page.evaluate(() => {
        document.dispatchEvent(
          new PointerEvent("pointerdown", { bubbles: true }),
        );
        document.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true }));
      });

    await gesture();
    await expect.poll(soundMetrics).toMatchObject({ contexts: 0, resumes: 0 });

    await page.getByRole("button", { name: "Appearance: System" }).click();
    await page
      .getByRole("menuitemcheckbox", { name: "Needs attention", exact: true })
      .click();
    await expect
      .poll(() => persistedSessionSounds(userDataDir))
      .toEqual({
        needsAttention: true,
        completed: false,
      });

    await gesture();
    await expect.poll(soundMetrics).toMatchObject({ contexts: 1, resumes: 1 });
    await page.getByRole("button", { name: "Appearance: System" }).click();
    await page
      .getByRole("menuitem", { name: "Test needs attention sound" })
      .click();
    await expect.poll(soundMetrics).toMatchObject({ oscillators: 2 });

    await page.evaluate(() => {
      (
        window as typeof window & {
          __sessionSoundMetrics: {
            failNextResume: boolean;
            holdClose: boolean;
          };
        }
      ).__sessionSoundMetrics.failNextResume = true;
      (
        window as typeof window & {
          __sessionSoundMetrics: {
            failNextResume: boolean;
            holdClose: boolean;
          };
        }
      ).__sessionSoundMetrics.holdClose = true;
    });
    await gesture();
    await expect
      .poll(soundMetrics)
      .toMatchObject({ contexts: 1, closes: 0, activeNodes: 2 });
    await gesture();
    await expect
      .poll(soundMetrics)
      .toMatchObject({ contexts: 2, maxLiveContexts: 2, activeNodes: 2 });
    await page.evaluate(() => {
      (
        window as typeof window & {
          __sessionSoundMetrics: { endActiveNodes?: () => void };
        }
      ).__sessionSoundMetrics.endActiveNodes?.();
    });
    await expect
      .poll(soundMetrics)
      .toMatchObject({ closes: 1, closesBeforeNodesEnded: 0 });
    await page.evaluate(() => {
      (
        window as typeof window & {
          __sessionSoundMetrics: {
            releaseClose?: () => void;
            holdClose: boolean;
          };
        }
      ).__sessionSoundMetrics.releaseClose?.();
      (
        window as typeof window & {
          __sessionSoundMetrics: {
            releaseClose?: () => void;
            holdClose: boolean;
          };
        }
      ).__sessionSoundMetrics.holdClose = false;
    });
    await expect.poll(soundMetrics).toMatchObject({ liveContexts: 1 });

    await page.getByRole("button", { name: "Appearance: System" }).click();
    await page
      .getByRole("menuitem", { name: "Test needs attention sound" })
      .click();
    await expect.poll(soundMetrics).toMatchObject({ oscillators: 4 });

    await enterSessionDetail(page);
    await page.getByLabel("Prompt text").fill("sound errors stay supplemental");
    await page.getByRole("button", { name: "Send" }).click();
    await expect(
      page.getByText("Fake response to: sound errors stay supplemental", {
        exact: true,
      }),
    ).toBeVisible();
    await expect.poll(soundMetrics).toMatchObject({ activeNodes: 2 });
    await page.evaluate(() => {
      (
        window as typeof window & {
          __sessionSoundMetrics: { endOnStop: boolean };
        }
      ).__sessionSoundMetrics.endOnStop = true;
    });

    await page.getByRole("button", { name: "Appearance: System" }).click();
    await page
      .getByRole("menuitemcheckbox", { name: "Needs attention", exact: true })
      .click();
    await expect
      .poll(() => persistedSessionSounds(userDataDir))
      .toEqual({
        needsAttention: false,
        completed: false,
      });
    await expect
      .poll(soundMetrics)
      .toMatchObject({ closes: 2, closesBeforeNodesEnded: 0, liveContexts: 0 });
    const beforeDisabledGesture = await soundMetrics();
    await gesture();
    await expect.poll(soundMetrics).toMatchObject({
      contexts: beforeDisabledGesture.contexts,
      resumes: beforeDisabledGesture.resumes,
    });
  } finally {
    await app.close().catch(() => undefined);
    fs.rmSync(userDataDir, { recursive: true, force: true });
  }
});

test("working sessions expose steer, follow-up, extension, and abort interventions", async () => {
  const root = fs.mkdtempSync(
    path.join(os.tmpdir(), "pi-deck-e2e-intervention-"),
  );
  const projectCwd = path.join(root, "project");
  const agentDir = path.join(root, "agent");
  fs.mkdirSync(projectCwd, { recursive: true });
  fs.mkdirSync(agentDir, { recursive: true });
  const { app, page } = await launchPiDeck(
    fakeRealModeEnv({
      root,
      projectCwd,
      agentDir,
      fakePiArgs: ["--stream-delay-ms", "400"],
    }),
  );
  try {
    await expectHealthyPreload(page);
    await enterSessionDetail(page);
    const composer = page.getByLabel("Prompt text");
    await composer.fill("start intervention fixture");
    await page.getByRole("button", { name: "Send" }).click();
    await expect(page.getByRole("button", { name: "Steer" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Follow-up" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Abort" })).toBeVisible();

    await composer.fill("focus on focused tests");
    await page.getByRole("button", { name: "Steer" }).click();
    await expect(
      page.getByText("Steering instruction queued in Pi."),
    ).toBeVisible();

    await composer.fill("summarize afterward");
    await page.getByRole("button", { name: "Follow-up" }).click();
    await expect(
      page.getByText("Follow-up queued in Pi after current work."),
    ).toBeVisible();

    await composer.fill("/fake-worker-command now");
    await expect(page.getByRole("button", { name: "Steer" })).toBeDisabled();
    await expect(
      page.getByRole("button", { name: "Run command now" }),
    ).toBeEnabled();

    await page.getByRole("button", { name: "Abort" }).click();
    await expect(
      page.getByText("Abort requested; waiting for Pi to confirm completion.", {
        exact: true,
      }),
    ).toBeVisible();
  } finally {
    await app.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("renaming an active session survives natural completion and app relaunch", async () => {
  const root = fs.mkdtempSync(
    path.join(os.tmpdir(), "pi-deck-e2e-active-rename-relaunch-"),
  );
  const projectCwd = path.join(root, "project");
  const agentDir = path.join(root, "agent");
  fs.mkdirSync(projectCwd, { recursive: true });
  fs.mkdirSync(agentDir, { recursive: true });
  // The basic fake response has three chunks plus its terminal event. This
  // leaves a deterministic sixteen-second active window for the rename assertions.
  const env = fakeRealModeEnv({
    root,
    projectCwd,
    agentDir,
    fakePiArgs: ["--stream-delay-ms", "4000"],
  });
  let firstLaunch: { app: ElectronApplication; page: Page } | undefined;
  let secondLaunch: { app: ElectronApplication; page: Page } | undefined;

  try {
    firstLaunch = await launchPiDeck(env);
    const { page } = firstLaunch;
    await expectHealthyPreload(page);
    await enterSessionDetail(page);
    await page.getByLabel("Prompt text").fill("active rename fixture");
    await page.getByRole("button", { name: "Send" }).click();
    await expect(page.getByRole("button", { name: "Abort" })).toBeVisible();

    const activeRuntime = await page.evaluate(async () => {
      const snapshot = await window.piDeck.chat.getSnapshot();
      const status = await window.piDeck.chat.getRuntimeStatus({
        runtimeId: snapshot.runtimeId,
      });
      return {
        runtimeId: snapshot.runtimeId,
        isAgentActive: status.state.isAgentActive,
      };
    });
    expect(activeRuntime.isAgentActive).toBe(true);

    const sessionActions = page.getByRole("button", {
      name: "Session actions for active rename fixture",
    });
    await sessionActions.click();
    const sessionActionsMenu = page.getByRole("menu", {
      name: "Session actions for active rename fixture",
    });
    await expect(
      sessionActionsMenu.getByRole("menuitem", { name: "Rename session…" }),
    ).toBeEnabled();
    for (const name of [
      "Move to workspace…",
      "Archive session",
      "Remove from workspace",
    ]) {
      await expect(
        sessionActionsMenu.getByRole("menuitem", { name }),
      ).toBeDisabled();
    }
    await sessionActionsMenu
      .getByRole("menuitem", { name: "Rename session…" })
      .click();
    const renamedTitle = "Renamed active session";
    const renameDialog = page.getByTestId("session-rename-dialog");
    await renameDialog.getByLabel("Session title").fill(renamedTitle);
    await renameDialog.getByRole("button", { name: "Save name" }).click();
    await expect(
      page.getByRole("heading", { name: renamedTitle, exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: `Session: ${renamedTitle}` }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", {
        name: `Session actions for ${renamedTitle}`,
      }),
    ).toBeVisible();
    expect(
      await page.evaluate(async () => {
        const snapshot = await window.piDeck.chat.getSnapshot();
        const status = await window.piDeck.chat.getRuntimeStatus({
          runtimeId: snapshot.runtimeId,
        });
        return {
          runtimeId: snapshot.runtimeId,
          isAgentActive: status.state.isAgentActive,
        };
      }),
    ).toEqual(activeRuntime);

    await expect(
      page.getByText(/Fake response to: active rename fixture/),
    ).toBeVisible();
    await expect
      .poll(() =>
        page.evaluate(async (runtimeId) => {
          const status = await window.piDeck.chat.getRuntimeStatus({
            runtimeId,
          });
          return status.state.isAgentActive;
        }, activeRuntime.runtimeId),
      )
      .toBe(false);
    await expect(page.getByRole("button", { name: "Abort" })).toHaveCount(0);
    await expect(
      page.getByRole("heading", { name: renamedTitle, exact: true }),
    ).toBeVisible();

    await firstLaunch.app.close();
    firstLaunch = undefined;
    secondLaunch = await launchPiDeck(env);
    await expectHealthyPreload(secondLaunch.page);
    await expect(
      secondLaunch.page.getByRole("button", {
        name: `Session: ${renamedTitle}`,
      }),
    ).toBeVisible();
  } finally {
    await secondLaunch?.app.close().catch(() => undefined);
    await firstLaunch?.app.close().catch(() => undefined);
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("extension UI confirm request completes through renderer, IPC, and fake Pi", async () => {
  const root = fs.mkdtempSync(
    path.join(os.tmpdir(), "pi-deck-e2e-extension-ui-"),
  );
  const projectCwd = path.join(root, "project");
  const agentDir = path.join(root, "agent");
  fs.mkdirSync(projectCwd, { recursive: true });
  fs.mkdirSync(agentDir, { recursive: true });
  const { app, page } = await launchPiDeck(
    fakeRealModeEnv({
      root,
      projectCwd,
      agentDir,
      fakePiArgs: [
        "--prompt-scenario",
        "extension-ui",
        "--stream-delay-ms",
        "1",
      ],
    }),
  );
  try {
    await expectHealthyPreload(page);
    await enterSessionDetail(page);
    await page.getByLabel("Prompt text").fill("confirm extension request");
    await page.getByRole("button", { name: "Send" }).click();
    await expect(page.getByText("Fake confirm", { exact: true })).toBeVisible();
    await expect(
      page.getByText("Approve fake extension UI request?"),
    ).toBeVisible();

    const waitingComposer = page.getByLabel("Prompt text");
    await waitingComposer.fill("blocked while extension input is pending");
    await expect(page.getByRole("button", { name: "Send" })).toBeDisabled();
    await waitingComposer.fill("");

    const waitingSessionActions = page.getByRole("button", {
      name: "Session actions for confirm extension request",
    });
    await expect(waitingSessionActions).toBeVisible();
    await waitingSessionActions.click();
    const waitingActionsMenu = page.getByRole("menu", {
      name: "Session actions for confirm extension request",
    });
    await expect(
      waitingActionsMenu.getByRole("menuitem", {
        name: "Move to workspace…",
      }),
    ).toBeDisabled();
    await expect(
      waitingActionsMenu.getByRole("menuitem", { name: "Archive session" }),
    ).toBeDisabled();
    await expect(
      waitingActionsMenu.getByRole("menuitem", {
        name: "Remove from workspace",
      }),
    ).toBeDisabled();
    await page.keyboard.press("Escape");

    // A waiting worker remains in the sidebar after the user moves elsewhere;
    // receiving extension input never steals foreground selection.
    await sidebarNewSessionButton(page).click();
    await expect(
      page.getByRole("heading", { name: /Untitled new session/ }),
    ).toBeVisible();
    await expect(
      page.locator(".session-item", {
        hasText: "Waiting · extension input required",
      }),
    ).toBeVisible();
    await page
      .getByRole("button", { name: /Session: confirm extension request/ })
      .click();
    await expect(
      page.getByRole("button", { name: "Confirm", exact: true }),
    ).toBeVisible();
    await page.getByRole("button", { name: "Confirm", exact: true }).click();
    await expect(
      page.getByText("Extension UI response delivered to Pi."),
    ).toBeVisible();
    await expect(
      page.getByText(/Fake response to: confirm extension request/),
    ).toBeVisible();
    await expect(page.getByText("Needs input", { exact: true })).toHaveCount(0);
  } finally {
    await app.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("unplanned worker exit clears stale extension UI and marks the session Failed", async () => {
  const root = fs.mkdtempSync(
    path.join(os.tmpdir(), "pi-deck-e2e-extension-ui-exit-"),
  );
  const projectCwd = path.join(root, "project");
  const agentDir = path.join(root, "agent");
  fs.mkdirSync(projectCwd, { recursive: true });
  fs.mkdirSync(agentDir, { recursive: true });
  const prompt = "request extension input then exit";
  const { app, page } = await launchPiDeck(
    fakeRealModeEnv({
      root,
      projectCwd,
      agentDir,
      fakePiArgs: [
        "--prompt-scenario",
        "extension-ui",
        "--exit-after-extension-ui-request",
        "--stream-delay-ms",
        "500",
      ],
    }),
  );
  try {
    await expectHealthyPreload(page);
    await enterSessionDetail(page);
    await page.getByLabel("Prompt text").fill(prompt);
    await page.getByRole("button", { name: "Send" }).click();
    await expect(page.getByText("Fake confirm", { exact: true })).toBeVisible();

    // Main detaches the worker after forwarding worker_exit. The renderer must
    // not keep an extension card whose response would now be rejected.
    await expect(page.getByText("Fake confirm", { exact: true })).toHaveCount(
      0,
    );
    await expect(page.locator(".state-banner.error")).toContainText(
      "error state",
    );
    await expect(
      page
        .getByRole("button", { name: `Session: ${prompt}` })
        .getByRole("img", { name: "Error" }),
    ).toBeVisible();

    await page.getByRole("button", { name: /^All Work/ }).click();
    await expectAllWorkLaunch(page);
    const failedRow = page
      .locator(".activity-inbox-row--failed")
      .filter({ hasText: prompt });
    await expect(failedRow).toContainText("Failed");
    await expect(
      page
        .locator(".activity-inbox-row--needsAttention")
        .filter({ hasText: prompt }),
    ).toHaveCount(0);
  } finally {
    await app.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("real mode renders a draft shell before an unavailable backend is touched", async () => {
  const piBinary = process.env.PI_DECK_PI_BINARY || "/usr/local/bin/pi";
  test.skip(!fs.existsSync(piBinary), `Pi binary not found at ${piBinary}`);
  const root = fs.mkdtempSync(
    path.join(os.tmpdir(), "pi-deck-e2e-startup-fail-"),
  );

  const { app, page } = await launchPiDeck({
    PI_DECK_BACKEND: "real",
    PI_DECK_PI_BINARY: piBinary,
    PI_DECK_PROJECT_CWD: path.join(repoRoot, "missing-e2e-project"),
    PI_DECK_HOME: path.join(root, "pideck-home"),
    PI_DECK_USER_DATA_DIR: path.join(root, "user-data"),
    PI_CODING_AGENT_DIR: path.join(root, "agent"),
  });
  try {
    await expectHealthyPreload(page);
    await enterSessionDetail(page);
    await expect(
      page.getByRole("heading", { name: /Untitled new session/ }),
    ).toBeVisible();
    await expect(page.getByText("Startup error", { exact: true })).toHaveCount(
      0,
    );
    await expect(page.getByText(/backend fake RPC active/i)).toHaveCount(0);
  } finally {
    await app.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("fake delegation is status-only, parent-scoped, and honors direct handling", async () => {
  const root = fs.mkdtempSync("/tmp/pd-");
  const { app, page } = await launchPiDeck({
    PI_DECK_BACKEND: "fake",
    PI_DECK_FAKE_DELEGATE_SCENARIO: "1",
    PI_DECK_HOME: path.join(root, "pideck-home"),
    PI_DECK_USER_DATA_DIR: path.join(root, "user-data"),
  });
  try {
    await expectHealthyPreload(page);
    await enterSessionDetail(page);

    // A fresh draft can opt in before its first prompt. The initial mode is
    // passed to worker creation so that first prompt can be delegated.
    const multitaskControl = page.locator(".multitask-control");
    await expect(multitaskControl).toHaveText("Parallel: Off");
    await expect(multitaskControl).toHaveAttribute("aria-pressed", "false");
    await expect(multitaskControl).toBeEnabled();
    await multitaskControl.hover();
    const modeTooltip = page.getByRole("tooltip");
    await expect(modeTooltip).toHaveText(
      "Parallel multitasking is off. Enable it to let Pi delegate independent work.",
    );
    const controlBox = await multitaskControl.boundingBox();
    const tooltipBox = await modeTooltip.boundingBox();
    expect(controlBox).not.toBeNull();
    expect(tooltipBox).not.toBeNull();
    expect(
      Math.abs(
        tooltipBox!.x +
          tooltipBox!.width / 2 -
          (controlBox!.x + controlBox!.width / 2),
      ),
    ).toBeLessThan(2);
    expect(Math.abs(tooltipBox!.y - controlBox!.y)).toBeLessThan(100);
    await multitaskControl.click();
    await expect(multitaskControl).toHaveText("Parallel: On");
    await expect(multitaskControl).toHaveAttribute("aria-pressed", "true");
    // deck_delegate is a parent extension bridge, not production task routing.
    await selectPromptDestinationInUi(page, "parent");

    await page.evaluate(() => {
      const testWindow = window as typeof window & {
        __piDeckMultitaskStates?: Array<{
          tasks: Array<{
            generatedName: string;
            lifecycle: string;
            taskNumber: number;
          }>;
        }>;
        __piDeckMultitaskUnsubscribe?: () => void;
      };
      testWindow.__piDeckMultitaskUnsubscribe?.();
      testWindow.__piDeckMultitaskStates = [];
      testWindow.__piDeckMultitaskUnsubscribe = window.piDeck.multitask.onState(
        (state) => testWindow.__piDeckMultitaskStates?.push(state),
      );
    });

    await page.getByLabel("Prompt text").fill("delegated acceptance task");
    await page.getByRole("button", { name: "Send" }).click();
    await expect
      .poll(async () =>
        page.evaluate(
          () =>
            (
              window as typeof window & {
                __piDeckMultitaskStates?: Array<{
                  tasks: Array<{ lifecycle: string }>;
                }>;
              }
            ).__piDeckMultitaskStates?.flatMap((state) =>
              state.tasks.map((task) => task.lifecycle),
            ) ?? [],
        ),
      )
      .toEqual(expect.arrayContaining(["queued", "running", "completed"]));

    // The only GUI projection is the numbered, named terminal status. It has
    // no task navigation or direct child controls, and no child enters the
    // session sidebar; the child handoff is rendered in the parent timeline.
    await multitaskControl.focus();
    const statusList = page.getByRole("list", { name: "Task statuses" });
    await expect(statusList).toHaveText("#1 Fake delegated task — completed");
    await expect(statusList.getByRole("button")).toHaveCount(0);
    await expect(
      page.getByLabel("Sessions").locator(".session-item", {
        hasText: "Fake delegated task",
      }),
    ).toHaveCount(0);
    await expect(
      page
        .getByText("Fake response to: delegated acceptance task", {
          exact: true,
        })
        .first(),
    ).toBeVisible();

    const stateCountBeforeDirectOverride = await page.evaluate(
      () =>
        (
          window as typeof window & {
            __piDeckMultitaskStates?: unknown[];
          }
        ).__piDeckMultitaskStates?.length ?? 0,
    );
    await selectPromptDestinationInUi(page, "parent");
    await page.getByLabel("Prompt text").fill("Handle this directly.");
    await page.getByRole("button", { name: "Send" }).click();
    await expect(
      page.getByText("Fake response to: Handle this directly.", {
        exact: true,
      }),
    ).toBeVisible();
    expect(
      await page.evaluate(
        () =>
          (
            window as typeof window & {
              __piDeckMultitaskStates?: unknown[];
            }
          ).__piDeckMultitaskStates?.length ?? 0,
      ),
    ).toBe(stateCountBeforeDirectOverride);
    await multitaskControl.focus();
    await expect(statusList).toHaveText("#1 Fake delegated task — completed");
  } finally {
    await page.evaluate(() => {
      const testWindow = window as typeof window & {
        __piDeckMultitaskUnsubscribe?: () => void;
      };
      testWindow.__piDeckMultitaskUnsubscribe?.();
      delete testWindow.__piDeckMultitaskUnsubscribe;
      delete testWindow.__piDeckMultitaskStates;
    });
    await app.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("portalled model menus remain visible and selectable at supported viewport widths", async () => {
  const root = fs.mkdtempSync(
    path.join(os.tmpdir(), "pi-deck-e2e-model-menu-"),
  );
  const projectCwd = path.join(root, "project");
  const agentDir = path.join(root, "agent");
  fs.mkdirSync(projectCwd, { recursive: true });
  fs.mkdirSync(agentDir, { recursive: true });

  const { app, page } = await launchPiDeck(
    fakeRealModeEnv({
      root,
      projectCwd,
      agentDir,
      fakePiArgs: ["--colliding-models"],
    }),
  );
  try {
    await expectHealthyPreload(page);
    await enterSessionDetail(page);
    const trigger = page.locator(".pi-configuration-trigger");
    for (const [width, height] of [
      [390, 600],
      [900, 800],
      [1200, 800],
    ] as const) {
      await page.setViewportSize({ width, height });
      await trigger.click();
      const primaryMenu = page.getByRole("menu", {
        name: "Model and thinking options",
      });
      await expect(primaryMenu).toBeVisible();
      await primaryMenu.getByRole("menuitem", { name: /Claude Opus/ }).click();
      const modelMenu = page.getByRole("menu", { name: "Available Pi models" });
      await expect(modelMenu).toBeVisible();
      const box = await modelMenu.boundingBox();
      if (box === null) throw new Error("Model menu has no bounding box");
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.y).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(width);
      expect(box.y + box.height).toBeLessThanOrEqual(height);
      await page
        .getByRole("menuitemradio", {
          name: "Claude Opus 4.5 — global.anthropic.claude-opus-4-5-20251101-v1:0 [llm-gateway-bedrock]",
        })
        .click();
      await expect(trigger).toHaveAttribute(
        "data-model-provider",
        "llm-gateway-bedrock",
      );
    }
  } finally {
    await app.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("model picker shows id and provider for colliding display names", async () => {
  const root = fs.mkdtempSync(
    path.join(os.tmpdir(), "pi-deck-e2e-model-collisions-"),
  );
  const projectCwd = path.join(root, "project");
  const agentDir = path.join(root, "agent");
  fs.mkdirSync(projectCwd, { recursive: true });
  fs.mkdirSync(agentDir, { recursive: true });

  const { app, page } = await launchPiDeck(
    fakeRealModeEnv({
      root,
      projectCwd,
      agentDir,
      fakePiArgs: ["--colliding-models"],
    }),
  );
  try {
    await expectHealthyPreload(page);
    await enterSessionDetail(page);

    const configuration = page.locator(".pi-configuration-trigger");
    await expect(configuration).toHaveAttribute(
      "data-model-id",
      "claude-opus-4-5",
    );
    await expect(configuration).toHaveAttribute(
      "data-model-provider",
      "anthropic",
    );
    await expect(configuration).toHaveAttribute(
      "aria-label",
      /Claude Opus 4\.5 — claude-opus-4-5 \[anthropic\]/,
    );

    await configuration.click();
    await page
      .getByRole("menuitem", {
        name: "Claude Opus 4.5 — claude-opus-4-5 [anthropic]",
      })
      .click();
    const modelMenu = page.getByRole("menu", { name: "Available Pi models" });
    await expect(modelMenu).toBeVisible();
    await expect(modelMenu.getByRole("menuitemradio")).toHaveCount(3);

    await expect(
      modelMenu.getByRole("menuitemradio", {
        name: "Claude Opus 4.5 — claude-opus-4-5 [anthropic]",
      }),
    ).toBeVisible();
    await expect(
      modelMenu.getByRole("menuitemradio", {
        name: "Claude Opus 4.5 — global.anthropic.claude-opus-4-5-20251101-v1:0 [llm-gateway-bedrock]",
      }),
    ).toBeVisible();
    await expect(
      modelMenu.getByRole("menuitemradio", {
        name: "claude-opus-4-5-20251101 [anthropic]",
      }),
    ).toBeVisible();

    await modelMenu
      .getByRole("menuitemradio", {
        name: "Claude Opus 4.5 — global.anthropic.claude-opus-4-5-20251101-v1:0 [llm-gateway-bedrock]",
      })
      .click();
    await expect(configuration).toHaveAttribute(
      "data-model-id",
      "global.anthropic.claude-opus-4-5-20251101-v1:0",
    );
    await expect(configuration).toHaveAttribute(
      "data-model-provider",
      "llm-gateway-bedrock",
    );
    await expect(configuration).toHaveAttribute(
      "aria-label",
      /Claude Opus 4\.5 — global\.anthropic\.claude-opus-4-5-20251101-v1:0 \[llm-gateway-bedrock\]/,
    );
  } finally {
    await app.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("bootstrap creates no saved session and the first draft send creates one", async ({}, testInfo) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pi-deck-e2e-lazy-new-"));
  const projectCwd = path.join(root, "project");
  const agentDir = path.join(root, "agent");
  fs.mkdirSync(projectCwd, { recursive: true });
  fs.mkdirSync(agentDir, { recursive: true });

  const { app, page } = await launchPiDeck(
    fakeRealModeEnv({ root, projectCwd, agentDir }),
  );
  try {
    await expectHealthyPreload(page);
    await expectAllWorkLaunch(page);
    await enterSessionDetail(page);
    const configuration = page.locator(".pi-configuration-trigger");
    await expect(configuration).toHaveAttribute("data-model-id", "fake-model");
    await expect(configuration).toHaveAttribute(
      "data-model-provider",
      "fake-provider",
    );
    try {
      await expect(configuration).toHaveAttribute(
        "data-thinking-level",
        "medium",
      );
    } catch (error) {
      // #156: retain producer-side diagnostics before finally removes this
      // isolated profile. Do not rediscover models, relax, or retry assertions.
      const diagnostics = await page
        .evaluate(() => window.piDeck.app.getDiagnosticsSummary())
        .catch((failure: unknown) => ({ unavailable: String(failure) }));
      await testInfo.attach("bootstrap-model-discovery-diagnostics.json", {
        body: JSON.stringify(diagnostics, null, 2),
        contentType: "application/json",
      });
      throw error;
    }
    await expect(configuration).toContainText("Fake model");
    const configurationBox = await configuration.boundingBox();
    if (configurationBox === null)
      throw new Error("Model configuration trigger has no bounding box");
    // Identity may grow beyond the old thinking-only 90px control, but must
    // remain compact enough to leave composer actions hit-testable.
    expect(configurationBox.width).toBeGreaterThan(90);
    expect(configurationBox.width).toBeLessThanOrEqual(190);
    await expect(page.getByRole("button", { name: "Send" })).toBeVisible();
    // The empty draft intentionally cannot send; layout must not hide its action.
    await expect(page.getByRole("button", { name: "Send" })).toBeDisabled();
    await configuration.click();
    const maxThinking = page.getByRole("menuitemradio", {
      name: "max",
      exact: true,
    });
    await expect(maxThinking).toBeVisible();
    const firstThinking = page.getByRole("menuitemradio", {
      name: "off",
      exact: true,
    });
    await expect(firstThinking).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect(
      page.getByRole("menuitemradio", { name: "minimal", exact: true }),
    ).toBeFocused();
    const modelMenuTrigger = page.getByRole("menuitem", {
      name: /Fake model/,
    });
    await expect(modelMenuTrigger).toBeVisible();
    await page.keyboard.press("End");
    await expect(modelMenuTrigger).toBeFocused();
    await modelMenuTrigger.press("ArrowRight");
    const modelMenu = page.getByRole("menu", { name: "Available Pi models" });
    await expect(modelMenu).toBeVisible();
    await expect(modelMenu.getByRole("menuitemradio").first()).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(modelMenuTrigger).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(configuration).toBeFocused();
    await configuration.click();
    await expect(maxThinking).toBeVisible();
    await maxThinking.click();
    await expect(configuration).toHaveAttribute("data-thinking-level", "max");
    // fakeRpc writes its session record synchronously for persistent workers.
    // Waiting through the background refresh proves the no-session defaults
    // probe did not create an eager saved conversation.
    await page.waitForTimeout(150);
    const fakeSessionRoot = path.join(agentDir, "sessions");
    expect(fs.existsSync(fakeSessionRoot)).toBe(false);
    const newSession = page.getByRole("button", {
      name: "New session",
      exact: true,
    });
    for (let index = 0; index < 5; index += 1) {
      await newSession.click();
    }
    await expect(configuration).toHaveAttribute("data-model-id", "fake-model");
    await expect(configuration).toHaveAttribute(
      "data-thinking-level",
      "medium",
    );
    await expect(
      page
        .getByLabel("Sessions")
        .getByText("Untitled new session", { exact: true }),
    ).toHaveCount(0);

    const prompt = page.getByLabel("Prompt text");
    await prompt.fill("lazy first prompt");
    await expect(page.getByRole("button", { name: "Send" })).toBeEnabled();
    await prompt.press("Enter");
    await expect(page.getByText("Fake response").first()).toBeVisible();
    expect(fs.existsSync(fakeSessionRoot)).toBe(true);
  } finally {
    await app.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("failed draft setup releases its worker before the next retry", async () => {
  const root = fs.mkdtempSync(
    path.join(os.tmpdir(), "pi-deck-e2e-draft-setup-cleanup-"),
  );
  const projectCwd = path.join(root, "project");
  const agentDir = path.join(root, "agent");
  fs.mkdirSync(projectCwd, { recursive: true });
  fs.mkdirSync(agentDir, { recursive: true });
  const { app, page } = await launchPiDeck(
    fakeRealModeEnv({
      root,
      projectCwd,
      agentDir,
      fakePiArgs: ["--fail-command", "set_model", "--no-session"],
    }),
  );
  let trackingStarted = false;
  try {
    await expectHealthyPreload(page);
    await enterSessionDetail(page);
    await expect(page.locator(".pi-configuration-trigger")).toHaveAttribute(
      "data-model-id",
      "fake-model",
    );
    await page.evaluate(async () => {
      await window.piDeck.settings.update({ maxRunningSessions: 1 });
    });
    await startRuntimeExitTracking(page);
    trackingStarted = true;

    const composer = page.getByLabel("Prompt text");
    const send = page.getByRole("button", { name: "Send" });
    await composer.fill("retry model setup");
    for (let index = 0; index < 5; index += 1) {
      await expect(send).toBeEnabled();
      await send.click();
      await waitForRuntimeExitCount(page, index + 1);
      await expect(page.locator(".composer-error")).toHaveText(
        "Fake RPC configured to fail command: set_model",
      );
      await expect(page.getByLabel("New session workspace")).toBeEnabled();
    }

    const failedRuntimeIds = await trackedRuntimeExitIds(page);
    expect(failedRuntimeIds).toHaveLength(5);
    expect(new Set(failedRuntimeIds).size).toBe(5);
    const staleRuntimeMessages = await page.evaluate(
      async (runtimeIds) =>
        Promise.all(
          runtimeIds.map(async (runtimeId) => {
            try {
              await window.piDeck.chat.getRuntimeStatus({ runtimeId });
              return "still attached";
            } catch (error) {
              return error instanceof Error ? error.message : String(error);
            }
          }),
        ),
      failedRuntimeIds,
    );
    for (const message of staleRuntimeMessages) {
      expect(message).toMatch(/Chat runtime is no longer attached/);
    }

    // A sixth allocation under the one-worker limit proves the failed draft
    // workers no longer occupy adapter capacity.
    const recoveredSnapshot = await page.evaluate(() =>
      window.piDeck.chat.createSession(),
    );
    expect(recoveredSnapshot.runtimeId.length).toBeGreaterThan(0);
    await page.evaluate(
      (runtimeId) => window.piDeck.chat.closeSession({ runtimeId }),
      recoveredSnapshot.runtimeId,
    );
    await waitForRuntimeExitCount(page, 6);
  } finally {
    if (trackingStarted) {
      await stopRuntimeExitTracking(page).catch(() => undefined);
    }
    await app.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("failed initial snapshots release runtime maps and capacity", async () => {
  const root = fs.mkdtempSync(
    path.join(os.tmpdir(), "pi-deck-e2e-snapshot-cleanup-"),
  );
  const projectCwd = path.join(root, "project");
  const agentDir = path.join(root, "agent");
  fs.mkdirSync(projectCwd, { recursive: true });
  fs.mkdirSync(agentDir, { recursive: true });
  const { app, page } = await launchPiDeck(
    fakeRealModeEnv({
      root,
      projectCwd,
      agentDir,
      fakePiArgs: ["--fail-command", "get_state", "--no-session"],
    }),
  );
  let trackingStarted = false;
  try {
    await expectHealthyPreload(page);
    await page.evaluate(async () => {
      await window.piDeck.settings.update({ maxRunningSessions: 1 });
    });
    await startRuntimeExitTracking(page);
    trackingStarted = true;

    const failureMessages = await page.evaluate(async () => {
      const messages: string[] = [];
      for (let index = 0; index < 5; index += 1) {
        try {
          await window.piDeck.chat.createSession();
          messages.push("unexpected successful snapshot");
        } catch (error) {
          messages.push(error instanceof Error ? error.message : String(error));
        }
      }
      return messages;
    });
    expect(failureMessages).toHaveLength(5);
    for (const message of failureMessages) {
      // The original get_state failure must survive cleanup rather than being
      // replaced by a close failure or a later capacity error.
      expect(message).toBe("Fake RPC configured to fail command: get_state");
    }

    await waitForRuntimeExitCount(page, 5);
    const failedRuntimeIds = await trackedRuntimeExitIds(page);
    expect(new Set(failedRuntimeIds).size).toBe(5);
    const staleRuntimeMessages = await page.evaluate(
      async (runtimeIds) =>
        Promise.all(
          runtimeIds.map(async (runtimeId) => {
            try {
              await window.piDeck.chat.getRuntimeStatus({ runtimeId });
              return "still attached";
            } catch (error) {
              return error instanceof Error ? error.message : String(error);
            }
          }),
        ),
      failedRuntimeIds,
    );
    for (const message of staleRuntimeMessages) {
      expect(message).toMatch(/Chat runtime is no longer attached/);
    }
  } finally {
    if (trackingStarted) {
      await stopRuntimeExitTracking(page).catch(() => undefined);
    }
    await app.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("metadata-only model and thinking changes preserve session title, transcript, and cache", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pi-deck-e2e-metadata-"));
  const projectCwd = path.join(root, "project");
  const agentDir = path.join(root, "agent");
  const piDeckHome = path.join(root, "pideck-home");
  const prompt = "keep this title";
  fs.mkdirSync(projectCwd, { recursive: true });
  fs.mkdirSync(agentDir, { recursive: true });

  const { app, page } = await launchPiDeck(
    fakeRealModeEnv({
      root,
      projectCwd,
      agentDir,
      fakePiArgs: ["--extra-model"],
    }),
  );
  try {
    await expectHealthyPreload(page);
    await selectWorkspaceInUi(page, path.basename(projectCwd));
    await enterSessionDetail(page);
    await page.getByLabel("Prompt text").fill(prompt);
    await page.getByRole("button", { name: "Send" }).click();
    await expect(
      page.getByText(`Fake response to: ${prompt}`, { exact: true }),
    ).toBeVisible();

    // A full snapshot establishes the cache before the following RPC calls
    // return their intentionally metadata-only snapshots.
    const snapshot = await page.evaluate(() =>
      window.piDeck.chat.getSnapshot(),
    );
    const sessionFile = snapshot.state.sessionFile;
    if (sessionFile === undefined) {
      throw new Error("Fake Pi did not report a session file");
    }
    const cachedBefore = cachedSessionRef(piDeckHome, sessionFile);
    expect(cachedBefore.title).toBe(prompt);
    expect(cachedBefore.messageCount).toBeGreaterThan(0);

    const configuration = page.locator(".pi-configuration-trigger");
    await configuration.click();
    await page
      .getByRole("menuitemradio", { name: "high", exact: true })
      .click();
    await expect(page.getByText("Switched thinking to high.")).toBeVisible();
    await expect(page.getByRole("heading", { name: prompt })).toBeVisible();
    await expect(
      page.getByRole("button", { name: `Session: ${prompt}` }),
    ).toBeVisible();
    await expect(
      page.getByText(`Fake response to: ${prompt}`, { exact: true }),
    ).toBeVisible();
    expect(cachedSessionRef(piDeckHome, sessionFile)).toMatchObject({
      sessionId: cachedBefore.sessionId,
      title: cachedBefore.title,
      messageCount: cachedBefore.messageCount,
      preview: cachedBefore.preview,
    });

    await configuration.click();
    await page
      .getByRole("menuitem", {
        name: "Fake model — fake-model [fake-provider]",
        exact: true,
      })
      .click();
    await page
      .getByRole("menuitemradio", {
        name: "Fake model 2 — fake-model-2 [fake-provider]",
        exact: true,
      })
      .click();
    await expect(
      page.getByText("Switched model to fake-provider/fake-model-2."),
    ).toBeVisible();
    await expect(configuration).toHaveAttribute(
      "data-model-id",
      "fake-model-2",
    );
    await expect(page.getByRole("heading", { name: prompt })).toBeVisible();
    await expect(
      page.getByRole("button", { name: `Session: ${prompt}` }),
    ).toBeVisible();
    await expect(
      page.getByText(`Fake response to: ${prompt}`, { exact: true }),
    ).toBeVisible();
    expect(cachedSessionRef(piDeckHome, sessionFile)).toMatchObject({
      sessionId: cachedBefore.sessionId,
      title: cachedBefore.title,
      messageCount: cachedBefore.messageCount,
      preview: cachedBefore.preview,
    });
  } finally {
    await app.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("idle runtime shutdown stays internal during session archive and restore", async () => {
  const root = fs.mkdtempSync(
    path.join(os.tmpdir(), "pi-deck-e2e-archive-runtime-"),
  );
  const projectCwd = path.join(root, "project");
  const agentDir = path.join(root, "agent");
  fs.mkdirSync(projectCwd, { recursive: true });
  fs.mkdirSync(agentDir, { recursive: true });

  const { app, page } = await launchPiDeck(
    fakeRealModeEnv({ root, projectCwd, agentDir }),
  );
  try {
    await expectHealthyPreload(page);
    await enterSessionDetail(page);
    await page.getByLabel("Prompt text").fill("archive runtime recovery");
    await page.getByRole("button", { name: "Send" }).click();
    await expect(
      page.getByText(/Fake response to: archive runtime recovery/),
    ).toBeVisible();

    const sessionRow = page.getByRole("button", {
      name: /Session: archive runtime recovery/,
    });
    await expect(
      page.getByRole("button", { name: /Close runtime/i }),
    ).toHaveCount(0);
    await page
      .getByRole("button", {
        name: "Session actions for archive runtime recovery",
      })
      .click();
    await page.getByRole("menuitem", { name: "Archive session" }).click();
    await expect(page.getByText(/Archived session/)).toBeVisible();
    await page.getByRole("button", { name: /Archived/ }).click();
    await page
      .getByTestId("archived-tree")
      .getByRole("button", { name: "Restore session" })
      .click();
    const restoredRow = page.getByRole("button", {
      name: "Session: archive runtime recovery",
    });
    await expect(restoredRow).toBeVisible();
    await restoredRow.click();
    await expect(page.getByText("Resumed saved Pi session.")).toBeVisible();
  } finally {
    await app.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("failed saved-session deletion preserves the composer draft and attachment owner", async () => {
  const root = fs.mkdtempSync(
    path.join(os.tmpdir(), "pi-deck-e2e-delete-preserve-"),
  );
  const projectCwd = path.join(root, "project");
  const unrelatedProjectCwd = path.join(root, "other-project");
  const agentDir = path.join(root, "agent");
  const sessionDir = path.join(agentDir, "sessions", "--e2e-delete-preserve--");
  const sessionFile = path.join(sessionDir, "preserve-draft.jsonl");
  fs.mkdirSync(projectCwd, { recursive: true });
  fs.mkdirSync(unrelatedProjectCwd, { recursive: true });
  fs.mkdirSync(sessionDir, { recursive: true });
  fs.writeFileSync(
    sessionFile,
    `${JSON.stringify({
      type: "session",
      version: 3,
      id: "preserve-draft",
      timestamp: "2026-07-02T00:00:00.000Z",
      cwd: projectCwd,
    })}\n`,
  );

  const { app, page } = await launchPiDeck(
    fakeRealModeEnv({
      root,
      projectCwd,
      agentDir,
      fakePiArgs: ["--stream-delay-ms", "20000"],
    }),
  );
  try {
    await expectHealthyPreload(page);
    await selectWorkspaceInUi(page, path.basename(projectCwd));
    await page.getByRole("button", { name: "Session: preserve-draft" }).click();
    await expect(page.getByText("Resumed saved Pi session.")).toBeVisible();

    const composer = page.getByLabel("Prompt text");
    await composer.fill("preserve this unsent draft");
    await page.evaluate((dataBase64) => {
      const bytes = Uint8Array.from(atob(dataBase64), (character) =>
        character.charCodeAt(0),
      );
      const image = new File([bytes], "keep-after-delete-failure.png", {
        type: "image/png",
      });
      const clipboard = new DataTransfer();
      clipboard.items.add(image);
      const textarea = document.querySelector<HTMLTextAreaElement>(
        'textarea[aria-label="Prompt text"]',
      );
      if (textarea === null) {
        throw new Error("Prompt textarea is unavailable.");
      }
      textarea.dispatchEvent(
        new ClipboardEvent("paste", {
          bubbles: true,
          cancelable: true,
          clipboardData: clipboard,
        }),
      );
    }, tinyPngBase64());
    await expect(
      page
        .locator(".composer .attachment-chip")
        .getByText("keep-after-delete-failure.png"),
    ).toBeVisible();

    // Simulate an independent active turn without sending the displayed
    // composer draft. The busy runtime exposes Delete instead of Close while
    // leaving this intact draft/owner available for the failure path below.
    await page.evaluate(async () => {
      const snapshot = await window.piDeck.chat.getSnapshot();
      await window.piDeck.chat.prompt({
        runtimeId: snapshot.runtimeId,
        text: "make deletion control active",
        attachments: [],
      });
    });
    await expect(page.getByRole("button", { name: "Abort" })).toBeVisible();

    // A mismatched Pi header fails main-side validation before close/trash
    // work. Read the active runtime's reported file so this mutation targets
    // the same canonical path the renderer will submit for deletion.
    const runtimeSessionFile = await page.evaluate(async () => {
      const snapshot = await window.piDeck.chat.getSnapshot();
      return snapshot.state.sessionFile;
    });
    expect(runtimeSessionFile).toEqual(expect.any(String));
    fs.writeFileSync(
      runtimeSessionFile as string,
      `${JSON.stringify({
        type: "session",
        version: 3,
        id: "preserve-draft",
        timestamp: "2026-07-02T00:00:00.000Z",
        cwd: unrelatedProjectCwd,
      })}\n`,
    );
    const validationError = await page.evaluate(async (file) => {
      const project = await window.piDeck.projects.getActive();
      try {
        await window.piDeck.chat.resumeSession({
          projectId: project.activeProject?.id,
          sessionFile: file,
        });
        return undefined;
      } catch (error) {
        return error instanceof Error ? error.message : String(error);
      }
    }, runtimeSessionFile as string);
    expect(validationError).toMatch(/belongs to a different project/i);

    const sessionActions = page
      .locator(".session-list .session-item.active")
      .locator("..")
      .getByRole("button", { name: /^Session actions for / });
    await sessionActions.click();
    await page.getByRole("menuitem", { name: "Delete session…" }).click();
    // Mutate the real composer behind the open modal. The first click must
    // refresh acknowledgement rather than submit the canonical delete IPC.
    const staleDialog = page.getByTestId("session-delete-dialog");
    await expect(staleDialog).toContainText("selected attachments");
    await composer.fill("new draft entered after the deletion warning");
    await staleDialog
      .getByRole("button", { name: "Discard draft and delete", exact: true })
      .click();
    await expect(page.locator(".ui-status-message")).toHaveText(
      "Deletion details changed. Review the updated confirmation before deleting.",
    );
    await expect(staleDialog).toBeVisible();
    await expect(composer).toHaveValue(
      "new draft entered after the deletion warning",
    );
    await confirmDeleteSessionDialog(
      page,
      "Discard draft and delete",
      "selected attachments",
    );

    await expect(page.locator(".ui-status-message")).toHaveText(
      /Failed to delete session:/,
    );
    await expect(composer).toHaveValue(
      "new draft entered after the deletion warning",
    );
    await expect(
      page
        .locator(".composer .attachment-chip")
        .getByText("keep-after-delete-failure.png"),
    ).toBeVisible();
    await page
      .getByTestId("session-delete-dialog")
      .getByRole("button", { name: "Cancel" })
      .click();

    // Stop the unrelated active turn, then prove the retained owner still
    // authorizes delivery. A blanket release would reject this prompt before
    // the fake backend could respond.
    await page.getByRole("button", { name: "Abort" }).click();
    await expect(page.getByRole("button", { name: "Send" })).toBeEnabled();
    await page.getByRole("button", { name: "Send" }).click();
    await expect(page.getByRole("button", { name: "Abort" })).toBeVisible();
    await expect(composer).toHaveValue("");
    await expect(page.locator(".composer .attachment-chip")).toHaveCount(0);
    await page.getByRole("button", { name: "Abort" }).click();
  } finally {
    await app.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("post-close delete failure keeps the saved file and composer generation resumable", async () => {
  const root = fs.mkdtempSync(
    path.join(os.tmpdir(), "pi-deck-e2e-delete-post-close-"),
  );
  const projectCwd = path.join(root, "project");
  const agentDir = path.join(root, "agent");
  const sessionDir = path.join(
    agentDir,
    "sessions",
    "--e2e-delete-post-close--",
  );
  const sessionFile = path.join(sessionDir, "post-close-delete.jsonl");
  fs.mkdirSync(projectCwd, { recursive: true });
  fs.mkdirSync(sessionDir, { recursive: true });
  fs.writeFileSync(
    sessionFile,
    `${JSON.stringify({
      type: "session",
      version: 3,
      id: "post-close-delete",
      timestamp: "2026-07-02T00:00:00.000Z",
      cwd: projectCwd,
    })}\n`,
  );
  const canonicalSessionFile = fs.realpathSync(sessionFile);

  const { app, page } = await launchPiDeck({
    ...fakeRealModeEnv({
      root,
      projectCwd,
      agentDir,
      fakePiArgs: ["--stream-delay-ms", "5000"],
    }),
    PI_DECK_TEST_FAIL_SESSION_DELETE_PATH: canonicalSessionFile,
  });
  try {
    await expectHealthyPreload(page);
    await selectWorkspaceInUi(page, path.basename(projectCwd));
    await page
      .getByRole("button", { name: "Session: post-close-delete" })
      .click();
    await expect(page.getByText("Resumed saved Pi session.")).toBeVisible();

    const composer = page.getByLabel("Prompt text");
    await composer.fill("retain after post-close failure");
    await page.evaluate((dataBase64) => {
      const bytes = Uint8Array.from(atob(dataBase64), (character) =>
        character.charCodeAt(0),
      );
      const clipboard = new DataTransfer();
      clipboard.items.add(
        new File([bytes], "post-close-retained.png", { type: "image/png" }),
      );
      const textarea = document.querySelector<HTMLTextAreaElement>(
        'textarea[aria-label="Prompt text"]',
      );
      if (textarea === null) throw new Error("Prompt textarea is unavailable.");
      textarea.dispatchEvent(
        new ClipboardEvent("paste", {
          bubbles: true,
          cancelable: true,
          clipboardData: clipboard,
        }),
      );
    }, tinyPngBase64());
    await expect(page.getByText("post-close-retained.png")).toBeVisible();

    // Keep Pi active without consuming the displayed composer. Active saved
    // rows expose Delete (which closes transactionally) rather than Detach.
    await page.evaluate(async () => {
      const snapshot = await window.piDeck.chat.getSnapshot();
      await window.piDeck.chat.prompt({
        runtimeId: snapshot.runtimeId,
        text: "keep runtime active for forced delete failure",
        attachments: [],
      });
    });
    await expect(page.getByRole("button", { name: "Abort" })).toBeVisible();

    const sessionActions = page
      .locator(".session-list .session-item.active")
      .locator("..")
      .getByRole("button", { name: /^Session actions for / });
    await sessionActions.click();
    await page.getByRole("menuitem", { name: "Delete session…" }).click();
    await confirmDeleteSessionDialog(
      page,
      "Discard draft and delete",
      "active Pi work will be stopped",
    );

    await expect(page.locator(".ui-status-message")).toHaveText(
      /Failed to delete session after closing its runtime/,
    );
    expect(fs.existsSync(canonicalSessionFile)).toBe(true);
    await expect(composer).toHaveValue("retain after post-close failure");
    await expect(page.getByText("post-close-retained.png")).toBeVisible();
    await page
      .getByTestId("session-delete-dialog")
      .getByRole("button", { name: "Cancel" })
      .click();

    // The detached row keeps its old composer generation. Resume transfers it
    // to a fresh runtime generation, and successful delivery proves main did
    // not revoke the token during the failed delete transaction.
    await page.locator(".session-list .session-item.active").click();
    await expect(page.getByText("Resumed saved Pi session.")).toBeVisible();
    await page.getByRole("button", { name: "Send" }).click();
    await expect(
      page.getByText(/Fake response to: retain after post-close failure/),
    ).toBeVisible({ timeout: 20_000 });
    await expect(page.locator(".composer .attachment-chip")).toHaveCount(0);
  } finally {
    await app.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("bulk delete dialog qualifies offline-looking workflow candidates and retains skipped drafts", async () => {
  const root = fs.mkdtempSync(
    path.join(os.tmpdir(), "pi-deck-e2e-bulk-delete-workflow-owned-"),
  );
  const projectCwd = path.join(root, "project");
  const agentDir = path.join(root, "agent");
  const sessionDir = path.join(agentDir, "sessions", "--e2e-bulk-workflow--");
  const eligibleFile = path.join(sessionDir, "eligible-offline.jsonl");
  fs.mkdirSync(projectCwd, { recursive: true });
  fs.mkdirSync(sessionDir, { recursive: true });
  fs.writeFileSync(
    eligibleFile,
    `${JSON.stringify({
      type: "session",
      version: 3,
      id: "eligible-offline",
      timestamp: "2026-07-02T00:00:00.000Z",
      cwd: projectCwd,
    })}\n`,
  );
  const canonicalEligibleFile = fs.realpathSync(eligibleFile);
  const { app, page } = await launchPiDeck(
    fakeRealModeEnv({
      root,
      projectCwd,
      agentDir,
      fakePiArgs: ["--stream-delay-ms", "30000"],
      // Test-only stale, schema-validated listing response: main remains the
      // authority and returns the exact partial deletion result below.
      testHideAttachedSessionIds: true,
    }),
  );
  let workflowRun: { runId: string; workspaceId: string } | undefined;
  try {
    await expectHealthyPreload(page);
    workflowRun = await page.evaluate(
      async ({ eligibleFile }) => {
        const active = await window.piDeck.workspaces.getActive();
        if (!active.activeWorkspace)
          throw new Error("Expected an active workspace");
        await window.piDeck.workspaces.addSession({
          workspaceId: active.activeWorkspace.id,
          sessionFile: eligibleFile,
        });
        const workflow = {
          format: "pi-deck.agent-workflow" as const,
          schemaVersion: 2 as const,
          id: "40000000-0000-4000-8000-000000000001",
          revision: 1,
          name: "Bulk deletion workflow ownership",
          inputs: [],
          entryNodeId: "40000000-0000-4000-8000-000000000002",
          nodes: [
            {
              id: "40000000-0000-4000-8000-000000000002",
              name: "Bulk-owned worker",
              role: "worker" as const,
              config: { instructions: "Remain running for bulk delete." },
            },
          ],
          relationships: [
            {
              id: "40000000-0000-4000-8000-000000000003",
              from: "40000000-0000-4000-8000-000000000002",
              to: { end: "done" },
            },
          ],
        };
        await window.piDeck.workflows.createWorkflow({
          workspaceId: active.activeWorkspace.id,
          scopeWorkspaceId: null,
          workflow,
        });
        const run = await window.piDeck.workflows.canonicalStartRun({
          workflowId: workflow.id,
          workspaceId: active.activeWorkspace.id,
          inputs: {},
        });
        if (run.status !== "started") {
          throw new Error(
            `Bulk deletion fixture start was not confirmed: ${run.status}`,
          );
        }
        return { runId: run.run.id, workspaceId: active.activeWorkspace.id };
      },
      { eligibleFile: canonicalEligibleFile },
    );

    let workflowSessionFile: string | undefined;
    await expect
      .poll(
        async () => {
          workflowSessionFile = await page.evaluate(async ({ runId }) => {
            const run = await window.piDeck.workflows.canonicalGetRun({
              runId,
            });
            const worker = run.occurrences.find(
              (occurrence) => occurrence.role === "worker",
            );
            return worker?.status === "running"
              ? worker.sessionFile
              : undefined;
          }, workflowRun);
          return workflowSessionFile !== undefined;
        },
        { timeout: 20_000 },
      )
      .toBe(true);
    if (workflowSessionFile === undefined) {
      throw new Error("Workflow worker did not expose a session file");
    }

    // Main owns the workflow runtime. This test's validated stale-list fault
    // makes its attached file deliberately look detached to the renderer.
    // Seed durable drafts by native-file identity so the actual dialog path
    // must retain the skipped workflow draft and discard only the returned file.
    await page.evaluate(
      ({ eligibleFile, workflowFile, workspaceId }) => {
        localStorage.setItem(
          "pi-deck:composer-drafts",
          JSON.stringify({
            version: 2,
            drafts: [
              {
                kind: "sessionFile",
                workspaceId,
                sessionFile: eligibleFile,
                text: "discard only if main deletes eligible",
                updatedAtMs: 1,
                attachmentsNeedReselection: false,
              },
              {
                kind: "sessionFile",
                workspaceId,
                sessionFile: workflowFile,
                text: "retain workflow-owned draft",
                updatedAtMs: 2,
                attachmentsNeedReselection: false,
              },
            ],
          }),
        );
      },
      {
        eligibleFile: canonicalEligibleFile,
        workflowFile: workflowSessionFile,
        workspaceId: workflowRun.workspaceId,
      },
    );
    await page.reload();
    await expectHealthyPreload(page);
    await selectWorkspaceInUi(page, "Default workspace");
    await expect(
      page.getByRole("button", { name: "Session: eligible-offline" }),
    ).toBeVisible();
    await page
      .getByRole("button", { name: "Delete saved sessions", exact: true })
      .click();
    const dialog = page.getByTestId("session-delete-all-dialog");
    await expect(dialog).toContainText(
      "Delete up to 2 offline saved Pi sessions",
    );
    await expect(dialog).toContainText(
      "Unsent draft text or selected attachments for up to 2 offline sessions may be discarded only when main confirms their canonical files were deleted.",
    );
    await expect(dialog).toContainText(
      "Main skips attached, resuming, busy, and workflow-owned sessions.",
    );
    await dialog
      .getByRole("button", { name: "Delete saved sessions", exact: true })
      .click();

    await expect(page.locator(".ui-status-message")).toHaveText(
      "Deleted 1 saved session. Skipped 1 busy or unavailable session.",
    );
    expect(fs.existsSync(canonicalEligibleFile)).toBe(false);
    expect(fs.existsSync(workflowSessionFile)).toBe(true);
    await expect(
      page.getByRole("button", { name: "Session: eligible-offline" }),
    ).toHaveCount(0);
    await expect
      .poll(() =>
        page.evaluate(() => {
          const raw = localStorage.getItem("pi-deck:composer-drafts");
          const parsed =
            raw === null
              ? undefined
              : (JSON.parse(raw) as {
                  drafts: Array<{ sessionFile: string; text: string }>;
                });
          return parsed?.drafts.map((draft) => ({
            sessionFile: draft.sessionFile,
            text: draft.text,
          }));
        }),
      )
      .toEqual([
        {
          sessionFile: workflowSessionFile,
          text: "retain workflow-owned draft",
        },
      ]);
  } finally {
    if (workflowRun !== undefined) {
      await page
        .evaluate(async ({ runId }) => {
          const run = await window.piDeck.workflows.canonicalGetRun({ runId });
          await window.piDeck.workflows.canonicalStopRun({
            runId,
            expectedRevision: run.revision,
          });
        }, workflowRun)
        .catch(() => undefined);
    }
    await app.close().catch(() => undefined);
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// Keep the stable identity selected by the mandatory release-integration rehearsal.
test("bulk deletion reports exact removals and releases only deleted saved-session owners", async () => {
  // Includes idle/busy attached drafts and cleanup limited to returned offline files.
  const root = fs.mkdtempSync(
    path.join(os.tmpdir(), "pi-deck-e2e-bulk-delete-owners-"),
  );
  const projectCwd = path.join(root, "project");
  const agentDir = path.join(root, "agent");
  const sessionDir = path.join(agentDir, "sessions", "--e2e-bulk-delete--");
  const idleAttachedFile = path.join(sessionDir, "idle-attached.jsonl");
  const busyAttachedFile = path.join(sessionDir, "busy-attached.jsonl");
  const deletedFile = path.join(sessionDir, "delete-me.jsonl");
  fs.mkdirSync(projectCwd, { recursive: true });
  fs.mkdirSync(sessionDir, { recursive: true });
  for (const [file, id] of [
    [idleAttachedFile, "idle-attached"],
    [busyAttachedFile, "busy-attached"],
    [deletedFile, "delete-me"],
  ]) {
    fs.writeFileSync(
      file,
      `${JSON.stringify({
        type: "session",
        version: 3,
        id,
        timestamp: "2026-07-02T00:00:00.000Z",
        cwd: projectCwd,
      })}\n`,
    );
  }

  const canonicalIdleAttachedFile = fs.realpathSync(idleAttachedFile);
  const canonicalBusyAttachedFile = fs.realpathSync(busyAttachedFile);
  const canonicalDeletedFile = fs.realpathSync(deletedFile);
  const { app, page } = await launchPiDeck(
    fakeRealModeEnv({
      root,
      projectCwd,
      agentDir,
      fakePiArgs: ["--stream-delay-ms", "20000"],
    }),
  );
  try {
    await expectHealthyPreload(page);
    const outcome = await page.evaluate(
      async ({
        idleAttachedFile,
        busyAttachedFile,
        deletedFile,
        dataBase64,
      }) => {
        const api = window.piDeck;
        const project = await api.projects.getActive();
        const projectId = project.activeProject?.id;
        if (projectId === undefined) {
          throw new Error("Expected an active project.");
        }
        const imageRequest = (ownerId: string, sessionId: string) => ({
          ownerId,
          sessionId,
          images: [
            {
              fileName: "owner-check.png",
              mimeType: "image/png",
              size: 24,
              dataBase64,
            },
          ],
        });
        const idleOwnerId = "idle-owner-generation";
        const busyOwnerId = "busy-owner-generation";
        const deletedOwnerId = "deleted-owner-generation";
        await api.attachments.importImages(
          imageRequest(idleOwnerId, idleAttachedFile),
        );
        await api.attachments.importImages(
          imageRequest(busyOwnerId, busyAttachedFile),
        );
        await api.attachments.importImages(
          imageRequest(deletedOwnerId, deletedFile),
        );
        await api.chat.resumeSession({
          projectId,
          sessionFile: idleAttachedFile,
        });
        const busyAttached = await api.chat.resumeSession({
          projectId,
          sessionFile: busyAttachedFile,
        });
        await api.chat.prompt({
          runtimeId: busyAttached.runtimeId,
          text: "keep this attached session busy for bulk skip",
          attachments: [],
        });
        const result = await api.chat.deleteAllSessions({ projectId });
        const ownerError = async (ownerId: string, sessionId: string) => {
          try {
            await api.attachments.importImages(
              imageRequest(ownerId, sessionId),
            );
            return undefined;
          } catch (error) {
            return error instanceof Error ? error.message : String(error);
          }
        };
        return {
          result,
          deletedOwnerError: await ownerError(deletedOwnerId, deletedFile),
          idleOwnerError: await ownerError(idleOwnerId, idleAttachedFile),
          busyOwnerError: await ownerError(busyOwnerId, busyAttachedFile),
        };
      },
      {
        idleAttachedFile: canonicalIdleAttachedFile,
        busyAttachedFile: canonicalBusyAttachedFile,
        deletedFile: canonicalDeletedFile,
        dataBase64: tinyPngBase64(),
      },
    );

    expect(outcome.result).toMatchObject({
      deleted: true,
      deletedCount: 1,
      skippedCount: 2,
      deletedSessionFiles: [canonicalDeletedFile],
    });
    expect(outcome.deletedOwnerError).toMatch(/owner is no longer active/i);
    expect(outcome.idleOwnerError).toBeUndefined();
    expect(outcome.busyOwnerError).toBeUndefined();
    expect(fs.existsSync(canonicalIdleAttachedFile)).toBe(true);
    expect(fs.existsSync(canonicalBusyAttachedFile)).toBe(true);
    expect(fs.existsSync(canonicalDeletedFile)).toBe(false);
  } finally {
    await app.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("project and workspace bulk delete retain recovered fork-cleanup source and target", async () => {
  const root = fs.mkdtempSync(
    path.join(os.tmpdir(), "pi-deck-e2e-bulk-delete-journal-"),
  );
  const projectCwd = path.join(root, "project");
  const agentDir = path.join(root, "agent");
  const userDataDir = path.join(root, "user-data");
  const sessionDir = path.join(
    agentDir,
    "sessions",
    "--e2e-bulk-delete-journal--",
  );
  const sourceFile = path.join(sessionDir, "fork-source.jsonl");
  const targetFile = path.join(sessionDir, "fork-target.jsonl");
  fs.mkdirSync(projectCwd, { recursive: true });
  fs.mkdirSync(sessionDir, { recursive: true });
  const contents = new Map([
    [sourceFile, "fork-journal-source"],
    [targetFile, "fork-journal-target"],
  ]);
  for (const [file, id] of contents) {
    fs.writeFileSync(
      file,
      `${JSON.stringify({
        type: "session",
        version: 3,
        id,
        timestamp: "2026-07-02T00:00:00.000Z",
        cwd: projectCwd,
      })}\n`,
    );
  }
  const canonicalSourceFile = fs.realpathSync(sourceFile);
  const canonicalTargetFile = fs.realpathSync(targetFile);
  const env = fakeRealModeEnv({
    root,
    projectCwd,
    agentDir,
    userDataDir,
  });
  let app: ElectronApplication | undefined;
  try {
    // Initialize the project once, then seed the durable entry before a fresh
    // process reloads it. A reload has no confirmed child exit, so both sides
    // of the recovered fork reservation must remain unavailable.
    const initial = await launchPiDeck(env);
    app = initial.app;
    await expectHealthyPreload(initial.page);
    const workspaceId = await initial.page.evaluate(
      async (files) => {
        const active = await window.piDeck.workspaces.getActive();
        const id = active.activeWorkspace!.id;
        for (const sessionFile of files) {
          await window.piDeck.workspaces.addSession({
            workspaceId: id,
            sessionFile,
          });
        }
        return id;
      },
      [canonicalSourceFile, canonicalTargetFile],
    );
    await app.close();
    app = undefined;
    const home = path.join(root, "pideck-home");
    fs.writeFileSync(
      path.join(home, "failed-fork-cleanup.json"),
      `${JSON.stringify({
        version: 1,
        entries: [
          {
            sessionFile: canonicalTargetFile,
            sourceSessionFile: canonicalSourceFile,
            workspaceId,
          },
        ],
      })}\n`,
    );

    const reloaded = await launchPiDeck(env);
    app = reloaded.app;
    await expectHealthyPreload(reloaded.page);
    const result = await reloaded.page.evaluate(async (workspaceId) => {
      const project = await window.piDeck.projects.getActive();
      const projectId = project.activeProject?.id;
      if (projectId === undefined) {
        throw new Error("Expected an active project.");
      }
      return {
        project: await window.piDeck.chat.deleteAllSessions({ projectId }),
        workspace: await window.piDeck.chat.deleteAllSessions({ workspaceId }),
        listed: await window.piDeck.chat.listSessions({ workspaceId }),
      };
    }, workspaceId);

    for (const deletion of [result.project, result.workspace]) {
      expect(deletion).toEqual({
        deleted: true,
        deletedCount: 0,
        skippedCount: 2,
        deletedSessionFiles: [],
      });
    }
    expect(result.listed.sessions).toEqual([]);
    // These stable bytes prove bulk delete neither removes the recovered
    // reservation nor races a nonexistent pre-crash child into rewriting it.
    expect(fs.readFileSync(canonicalSourceFile, "utf8")).toContain(
      "fork-journal-source",
    );
    expect(fs.readFileSync(canonicalTargetFile, "utf8")).toContain(
      "fork-journal-target",
    );
    expect(
      fs.readFileSync(path.join(home, "failed-fork-cleanup.json"), "utf8"),
    ).toContain(canonicalTargetFile);
  } finally {
    await app?.close().catch(() => undefined);
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("saved session deletion control is reachable and activated with the keyboard", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pi-deck-e2e-delete-"));
  const projectCwd = path.join(root, "project");
  const agentDir = path.join(root, "agent");
  const sessionDir = path.join(agentDir, "sessions", "--e2e-delete--");
  fs.mkdirSync(projectCwd, { recursive: true });
  fs.mkdirSync(sessionDir, { recursive: true });
  fs.writeFileSync(
    path.join(sessionDir, "keyboard-delete.jsonl"),
    `${JSON.stringify({
      type: "session",
      version: 3,
      id: "keyboard-delete",
      timestamp: "2026-07-02T00:00:00.000Z",
      cwd: projectCwd,
    })}\n`,
  );

  const { app, page } = await launchPiDeck(
    fakeRealModeEnv({ root, projectCwd, agentDir }),
  );
  try {
    await expectHealthyPreload(page);
    await selectWorkspaceInUi(page, path.basename(projectCwd));
    const sessionRow = page.getByRole("button", {
      name: "Session: keyboard-delete",
    });
    const sessionActions = page.getByRole("button", {
      name: "Session actions for keyboard-delete",
    });
    await expect(sessionRow).toBeVisible();
    const deleteAll = page.getByRole("button", {
      name: "Delete saved sessions",
      exact: true,
    });
    await expect(deleteAll).toBeVisible();
    await deleteAll.click();
    const deleteAllDialog = page.getByTestId("session-delete-all-dialog");
    await expect(deleteAllDialog).toContainText("1 offline saved Pi session");
    await expect(deleteAllDialog).toContainText(
      "only main's returned canonical file set clears drafts and attachments",
    );
    await page.keyboard.press("Escape");
    await expect(deleteAllDialog).toHaveCount(0);
    await expect(page.locator(".sidebar .ui-menu-popover")).toHaveCount(0);

    await sessionRow.focus();
    await page.keyboard.press("Tab");
    await expect(sessionActions).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(
      page.getByRole("menuitem", { name: "Delete session…" }),
    ).toBeVisible();
    await page.getByRole("menuitem", { name: "Delete session…" }).click();
    await confirmDeleteSessionDialog(page, "Delete session");

    await expect(page.getByText("Deleted Pi session.")).toBeVisible();
    await expect(sessionRow).toHaveCount(0);
  } finally {
    await app.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("real mode can show and resume a saved project session with fake Pi", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pi-deck-e2e-resume-"));
  const projectCwd = path.join(root, "project");
  const agentDir = path.join(root, "agent");
  fs.mkdirSync(projectCwd, { recursive: true });
  fs.mkdirSync(agentDir, { recursive: true });
  const sessionDir = path.join(agentDir, "sessions", "--e2e--");
  fs.mkdirSync(sessionDir, { recursive: true });
  for (let index = 0; index < 7; index += 1) {
    fs.writeFileSync(
      path.join(sessionDir, `manual-e2e-session-${index}.jsonl`),
      `${JSON.stringify({
        type: "session",
        version: 3,
        id: `manual-e2e-session-${index}`,
        timestamp: `2026-07-02T00:0${index}:00.000Z`,
        cwd: projectCwd,
      })}\n`,
    );
  }

  const { app, page } = await launchPiDeck(
    fakeRealModeEnv({ root, projectCwd, agentDir }),
  );
  try {
    await expectHealthyPreload(page);
    await expect(page.getByText(/Real Pi mode active/i)).toBeVisible();
    await selectWorkspaceInUi(page, path.basename(projectCwd));
    await expect(
      page.getByRole("button", { name: "Session: manual-e2e-session-0" }),
    ).toBeVisible();
    const savedSession = page
      .getByRole("button", { name: /Session: manual-e2e-session-/ })
      .first();
    await expect(savedSession).toBeVisible();
    await savedSession.click();
    await expect(page.getByText("Resumed saved Pi session.")).toBeVisible();
    await page
      .getByLabel("Prompt text")
      .fill("resume e2e prompt without sending");
    await expect(page.getByRole("button", { name: "Send" })).toBeEnabled();
  } finally {
    await app.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("real mode keeps attention sessions visible, labels queues, searches, and refreshes", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pi-deck-e2e-inbox-"));
  const projectCwd = path.join(root, "project");
  const agentDir = path.join(root, "agent");
  const sessionDir = path.join(agentDir, "sessions", "--e2e-inbox--");
  fs.mkdirSync(projectCwd, { recursive: true });
  fs.mkdirSync(sessionDir, { recursive: true });
  const writeSavedSession = (name: string, timestamp: string): void => {
    fs.writeFileSync(
      path.join(sessionDir, `${name}.jsonl`),
      `${JSON.stringify({
        type: "session",
        version: 3,
        id: name,
        timestamp,
        cwd: projectCwd,
      })}\n`,
    );
  };
  for (let index = 0; index < 7; index += 1) {
    writeSavedSession(
      `saved-inbox-${index}`,
      `2026-07-02T00:0${index}:00.000Z`,
    );
  }

  const { app, page } = await launchPiDeck(
    fakeRealModeEnv({
      root,
      projectCwd,
      agentDir,
      fakePiArgs: ["--stream-delay-ms", "10000", "--prompt-scenario", "queue"],
    }),
  );
  try {
    await expectHealthyPreload(page);
    await selectWorkspaceInUi(page, path.basename(projectCwd));
    await enterSessionDetail(page);
    await page.getByLabel("Prompt text").fill("attention stays visible");
    await page.getByRole("button", { name: "Send" }).click();
    const sidebar = page.getByLabel("Sessions");
    await expect(
      sidebar.getByRole("button", { name: "Session: attention stays visible" }),
    ).toBeVisible();
    await expect(sidebar.getByText("Steer 1")).toBeVisible();
    await expect(sidebar.getByText("Follow-up 2")).toBeVisible();
    await expect(sidebar.getByText("1 working", { exact: true })).toBeVisible();
    await expect(
      sidebar.getByRole("button", { name: "Session: saved-inbox-0" }),
    ).toBeVisible();

    await sidebar.getByLabel("Search sessions").fill("saved-inbox-6");
    await expect(
      sidebar.getByRole("button", { name: "Session: saved-inbox-6" }),
    ).toBeVisible();

    writeSavedSession("refreshed-inbox-target", "2026-07-03T00:00:00.000Z");
    await sidebar.getByRole("button", { name: "Refresh sessions" }).click();
    await sidebar.getByLabel("Search sessions").fill("refreshed-inbox-target");
    await expect(
      sidebar.getByRole("button", { name: "Session: refreshed-inbox-target" }),
    ).toBeVisible();
  } finally {
    await app.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("real mode concurrent duplicate resume reuses one runtime with fake Pi", async () => {
  const root = fs.mkdtempSync(
    path.join(os.tmpdir(), "pi-deck-e2e-duplicate-resume-"),
  );
  const projectCwd = path.join(root, "project");
  const agentDir = path.join(root, "agent");
  const sessionDir = path.join(agentDir, "sessions", "--e2e-duplicate--");
  fs.mkdirSync(projectCwd, { recursive: true });
  fs.mkdirSync(sessionDir, { recursive: true });
  const sessionFile = path.join(sessionDir, "duplicate-resume.jsonl");
  fs.writeFileSync(
    sessionFile,
    `${JSON.stringify({
      type: "session",
      version: 3,
      id: "duplicate-resume",
      timestamp: "2026-07-02T00:00:00.000Z",
      cwd: projectCwd,
    })}\n`,
  );

  const { app, page } = await launchPiDeck(
    fakeRealModeEnv({ root, projectCwd, agentDir }),
  );
  try {
    await expectHealthyPreload(page);
    await selectWorkspaceInUi(page, path.basename(projectCwd));
    await expect(
      page.getByRole("button", { name: "Session: duplicate-resume" }),
    ).toBeVisible();
    const runtimeIds = await page.evaluate(async (file) => {
      const api = window.piDeck;
      const [first, second] = await Promise.all([
        api.chat.resumeSession({ sessionFile: file }),
        api.chat.resumeSession({ sessionFile: file }),
      ]);
      return [first.runtimeId, second.runtimeId];
    }, sessionFile);

    expect(runtimeIds[0]).toBe(runtimeIds[1]);
  } finally {
    await app.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("reset is an exclusive lifecycle transaction for delayed ordinary create, queued resume, and overlapping resets", async () => {
  const root = fs.mkdtempSync(
    path.join(os.tmpdir(), "pi-deck-e2e-reset-life-"),
  );
  const projectCwd = path.join(root, "project");
  const agentDir = path.join(root, "agent");
  const delayedStateMarker = path.join(root, "ordinary-create-delay-enabled");
  const getStateSignalFile = path.join(root, "ordinary-create-get-state");
  const exitSignalFile = path.join(root, "ordinary-create-exited");
  fs.mkdirSync(projectCwd, { recursive: true });
  const { app, page } = await launchPiDeck(
    fakeRealModeEnv({
      root,
      projectCwd,
      agentDir,
      fakePiArgs: [
        "--delay-get-state-ms",
        "10000",
        "--delay-get-state-enabled-file",
        delayedStateMarker,
        "--get-state-signal-file",
        getStateSignalFile,
        "--exit-signal-file",
        exitSignalFile,
      ],
    }),
  );
  try {
    await expectHealthyPreload(page);
    const workspaceId = await page.evaluate(async () => {
      const active = await window.piDeck.workspaces.getActive();
      return active.activeWorkspace!.id;
    });
    fs.rmSync(getStateSignalFile, { force: true });
    fs.writeFileSync(delayedStateMarker, "enabled");
    await page.evaluate((id) => {
      (window as Window & { delayedCreate?: Promise<unknown> }).delayedCreate =
        window.piDeck.chat.createSession({ workspaceId: id });
    }, workspaceId);
    await expect
      .poll(() =>
        fs.existsSync(getStateSignalFile)
          ? fs.readFileSync(getStateSignalFile, "utf8").trim()
          : "",
      )
      .not.toBe("");
    const delayedSessionFile = fs
      .readFileSync(getStateSignalFile, "utf8")
      .trim();
    fs.rmSync(delayedStateMarker, { force: true });

    const result = await page.evaluate(
      async ({ workspaceId, sessionFile }) => {
        const firstReset = window.piDeck.chat.reset();
        const secondReset = window.piDeck.chat.reset();
        const queuedResume = window.piDeck.chat.resumeSession({
          workspaceId,
          sessionFile,
        });
        let createError = "";
        let queuedResumeError = "";
        try {
          await (window as Window & { delayedCreate: Promise<unknown> })
            .delayedCreate;
        } catch (error) {
          createError = error instanceof Error ? error.message : String(error);
        }
        try {
          await queuedResume;
        } catch (error) {
          queuedResumeError =
            error instanceof Error ? error.message : String(error);
        }
        const [first, second] = await Promise.all([firstReset, secondReset]);
        const current = await window.piDeck.chat.getSnapshot();
        const sessions = await window.piDeck.chat.listSessions({ workspaceId });
        return {
          createError,
          queuedResumeError,
          firstRuntimeId: first.runtimeId,
          secondRuntimeId: second.runtimeId,
          currentRuntimeId: current.runtimeId,
          sessionFiles: sessions.sessions.map((session) => session.sessionFile),
        };
      },
      { workspaceId, sessionFile: delayedSessionFile },
    );
    expect(result.createError).toMatch(
      /cancelled by reset or application shutdown/i,
    );
    // Both IPC calls joined one reset transaction and therefore one replacement.
    expect(result.firstRuntimeId).toBe(result.secondRuntimeId);
    expect(result.currentRuntimeId).toBe(result.firstRuntimeId);
    // The old worker has exited before reset returned and never acquired a
    // workspace reference or returned as a late runtime/event source.
    await expect
      .poll(() =>
        fs.existsSync(exitSignalFile)
          ? fs.readFileSync(exitSignalFile, "utf8")
          : "",
      )
      .toContain(delayedSessionFile);
    expect(result.sessionFiles).not.toContain(delayedSessionFile);
    expect(result.queuedResumeError).toMatch(
      /cancelled by reset or application shutdown/i,
    );
  } finally {
    await app.close().catch(() => undefined);
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("quit awaits a delayed ordinary create without an orphaned workspace reference", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pi-deck-e2e-quit-life-"));
  const projectCwd = path.join(root, "project");
  const agentDir = path.join(root, "agent");
  const delayedStateMarker = path.join(root, "ordinary-create-delay-enabled");
  const getStateSignalFile = path.join(root, "ordinary-create-get-state");
  const exitSignalFile = path.join(root, "ordinary-create-exited");
  fs.mkdirSync(projectCwd, { recursive: true });
  const { app, page } = await launchPiDeck(
    fakeRealModeEnv({
      root,
      projectCwd,
      agentDir,
      fakePiArgs: [
        "--delay-get-state-ms",
        "10000",
        "--delay-get-state-enabled-file",
        delayedStateMarker,
        "--get-state-signal-file",
        getStateSignalFile,
        "--exit-signal-file",
        exitSignalFile,
      ],
    }),
  );
  try {
    await expectHealthyPreload(page);
    const workspaceId = await page.evaluate(async () => {
      const active = await window.piDeck.workspaces.getActive();
      return active.activeWorkspace!.id;
    });
    fs.rmSync(getStateSignalFile, { force: true });
    fs.writeFileSync(delayedStateMarker, "enabled");
    await page.evaluate((id) => {
      void window.piDeck.chat.createSession({ workspaceId: id });
    }, workspaceId);
    await expect
      .poll(() =>
        fs.existsSync(getStateSignalFile)
          ? fs.readFileSync(getStateSignalFile, "utf8").trim()
          : "",
      )
      .not.toBe("");
    const delayedSessionFile = fs
      .readFileSync(getStateSignalFile, "utf8")
      .trim();
    fs.rmSync(delayedStateMarker, { force: true });
    await page.evaluate(() => window.close());
    await expect
      .poll(() =>
        fs.existsSync(exitSignalFile)
          ? fs.readFileSync(exitSignalFile, "utf8")
          : "",
      )
      .toContain(delayedSessionFile);
    const workspaces = fs.readFileSync(
      path.join(root, "pideck-home", "workspaces.json"),
      "utf8",
    );
    expect(workspaces).not.toContain(delayedSessionFile);
  } finally {
    await app.close().catch(() => undefined);
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("real mode rejects and prunes a missing saved session deterministically", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pi-deck-e2e-missing-"));
  const projectCwd = path.join(root, "project");
  const agentDir = path.join(root, "agent");
  const sessionDir = path.join(agentDir, "sessions", "--e2e-missing--");
  fs.mkdirSync(projectCwd, { recursive: true });
  fs.mkdirSync(sessionDir, { recursive: true });
  const sessionFile = path.join(sessionDir, "missing-before-resume.jsonl");
  fs.writeFileSync(
    sessionFile,
    `${JSON.stringify({
      type: "session",
      version: 3,
      id: "missing-before-resume",
      timestamp: "2026-07-02T00:00:00.000Z",
      cwd: projectCwd,
    })}\n`,
  );

  const { app, page } = await launchPiDeck(
    fakeRealModeEnv({ root, projectCwd, agentDir }),
  );
  try {
    await expectHealthyPreload(page);
    await selectWorkspaceInUi(page, path.basename(projectCwd));
    const missingSession = page.getByRole("button", {
      name: "Session: missing-before-resume",
    });
    await expect(missingSession).toBeVisible();

    fs.rmSync(sessionFile, { force: true });
    const resumeError = await page.evaluate(async (file) => {
      try {
        await window.piDeck.chat.resumeSession({ sessionFile: file });
        return null;
      } catch (error) {
        return error instanceof Error ? error.message : String(error);
      }
    }, sessionFile);
    expect(resumeError).toMatch(/session file is missing or unreadable/i);

    await page.getByLabel("Refresh sessions").click();
    await expect(missingSession).toHaveCount(0);
  } finally {
    await app.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("OpenAI Codex auth repair stays pending across relaunch until an explicit prompt succeeds", async () => {
  const root = fs.mkdtempSync(
    path.join(os.tmpdir(), "pi-deck-e2e-codex-auth-"),
  );
  const projectCwd = path.join(root, "project");
  const agentDir = path.join(root, "agent");
  const authMarker = path.join(root, "openai-codex-auth-expired.marker");
  fs.mkdirSync(projectCwd, { recursive: true });
  fs.mkdirSync(agentDir, { recursive: true });
  const env = fakeRealModeEnv({
    root,
    projectCwd,
    agentDir,
    fakePiArgs: [
      "--production-shaped",
      "--openai-codex-auth-expired",
      "--openai-codex-auth-expired-once-file",
      authMarker,
      "--stream-delay-ms",
      "1",
    ],
  });
  let sessionFile = "";
  let workspaceId = "";
  let workspaceName = "";

  const firstLaunch = await launchPiDeck(env);
  try {
    await expectHealthyPreload(firstLaunch.page);
    await enterSessionDetail(firstLaunch.page);
    await firstLaunch.page
      .getByLabel("Prompt text")
      .fill("keep this durable work");
    await firstLaunch.page.getByRole("button", { name: "Send" }).click();
    await expect(
      firstLaunch.page.getByText("OpenAI authentication required"),
    ).toBeVisible();
    await expect(
      firstLaunch.page.getByRole("button", { name: "Re-authenticate with Pi" }),
    ).toBeVisible();
    await expect(
      firstLaunch.page.getByRole("button", { name: "Check again / Resume" }),
    ).toBeVisible();
    const snapshot = await firstLaunch.page.evaluate(() =>
      window.piDeck.chat.getSnapshot(),
    );
    sessionFile = snapshot.state.sessionFile ?? "";
    workspaceId = snapshot.workspaceId ?? "";
    workspaceName = await firstLaunch.page.evaluate(async (id) => {
      const listed = await window.piDeck.workspaces.list();
      const owner = listed.workspaces.find((workspace) => workspace.id === id);
      if (owner === undefined)
        throw new Error("Expected the durable session's workspace.");
      return owner.name;
    }, workspaceId);
    expect(fs.existsSync(authMarker)).toBe(true);
  } finally {
    await firstLaunch.app.close();
  }

  const secondLaunch = await launchPiDeck(env);
  try {
    await expectHealthyPreload(secondLaunch.page);
    // Creation may belong to Default rather than the directory-backed project.
    // Navigate to the persisted owner instead of relying on another expanded
    // sidebar section to make this row accidentally reachable.
    await selectWorkspaceInUi(secondLaunch.page, workspaceName);
    await secondLaunch.page
      .getByRole("button", { name: "Session: keep this durable work" })
      .click();
    await expect(
      secondLaunch.page.getByText("OpenAI authentication required"),
    ).toBeVisible();
    await expect(
      secondLaunch.page
        .getByText("Provided authentication token is expired.")
        .first(),
    ).toBeVisible();

    const beforeRepair = await secondLaunch.page.evaluate(() =>
      window.piDeck.chat.getSnapshot(),
    );
    await secondLaunch.page
      .getByRole("button", { name: "Check again / Resume" })
      .click();
    await expect(
      secondLaunch.page
        .getByText("Authentication verification is pending")
        .first(),
    ).toBeVisible();
    await expect(
      secondLaunch.page.getByRole("button", { name: "Check again / Resume" }),
    ).toBeVisible();
    await expect(
      secondLaunch.page.getByText(
        "Reopened saved Pi session. Authentication verification is pending; send an explicit new prompt after repairing Pi login.",
        { exact: true },
      ),
    ).toBeVisible();
    await expect(
      secondLaunch.page.getByRole("button", { name: "Check again / Resume" }),
    ).toBeEnabled();
    await expect(
      secondLaunch.page
        .getByText("Provided authentication token is expired.")
        .first(),
    ).toBeVisible();
    const reopened = await secondLaunch.page.evaluate(
      (file) => window.piDeck.chat.resumeSession({ sessionFile: file }),
      sessionFile,
    );
    expect(reopened.runtimeId).not.toBe(beforeRepair.runtimeId);
    expect(reopened.state.sessionFile).toBe(sessionFile);
    expect(reopened.workspaceId).toBe(workspaceId);

    await secondLaunch.page
      .getByLabel("Prompt text")
      .fill("verify repaired credentials");
    await secondLaunch.page.getByRole("button", { name: "Send" }).click();
    await expect(
      secondLaunch.page
        .getByLabel("Chat / Agent Timeline")
        .getByText("I’ll review the workspace and summarize the next steps.", {
          exact: true,
        }),
    ).toBeVisible();
    await expect(
      secondLaunch.page.getByText("OpenAI authentication required"),
    ).toHaveCount(0);
    const verified = await secondLaunch.page.evaluate(() =>
      window.piDeck.chat.getSnapshot(),
    );
    expect(verified.state.sessionFile).toBe(sessionFile);
    expect(verified.workspaceId).toBe(workspaceId);
    expect(
      verified.messages.filter(
        (message) => message.content === "keep this durable work",
      ),
    ).toHaveLength(1);
    expect(
      verified.messages.find(
        (message) =>
          message.content ===
          "I’ll review the workspace and summarize the next steps.",
      )?.stopReason,
    ).toBe("stop");
  } finally {
    await secondLaunch.app.close();
  }

  const thirdLaunch = await launchPiDeck(env);
  try {
    await expectHealthyPreload(thirdLaunch.page);
    await selectWorkspaceInUi(thirdLaunch.page, workspaceName);
    await thirdLaunch.page
      .getByRole("button", { name: "Session: keep this durable work" })
      .click();
    await expect(
      thirdLaunch.page
        .getByLabel("Chat / Agent Timeline")
        .getByText("I’ll review the workspace and summarize the next steps.", {
          exact: true,
        }),
    ).toBeVisible();
    await expect(
      thirdLaunch.page.getByText("OpenAI authentication required"),
    ).toHaveCount(0);
    const persisted = await thirdLaunch.page.evaluate(() =>
      window.piDeck.chat.getSnapshot(),
    );
    expect(persisted.state.sessionFile).toBe(sessionFile);
    expect(persisted.workspaceId).toBe(workspaceId);
    expect(
      persisted.messages.filter(
        (message) => message.content === "keep this durable work",
      ),
    ).toHaveLength(1);
    expect(
      persisted.messages.filter(
        (message) => message.content === "verify repaired credentials",
      ),
    ).toHaveLength(1);
  } finally {
    await thirdLaunch.app.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("real mode lists a newly prompted session after restart with fake Pi", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pi-deck-e2e-persist-"));
  const projectCwd = path.join(root, "project");
  const agentDir = path.join(root, "agent");
  fs.mkdirSync(projectCwd, { recursive: true });
  fs.mkdirSync(agentDir, { recursive: true });
  const env = fakeRealModeEnv({ root, projectCwd, agentDir });
  const token = `persisted-restart-${Date.now()}`;

  const firstLaunch = await launchPiDeck(env);
  try {
    await expectHealthyPreload(firstLaunch.page);
    await selectWorkspaceInUi(firstLaunch.page, path.basename(projectCwd));
    await enterSessionDetail(firstLaunch.page);
    await firstLaunch.page
      .getByLabel("Prompt text")
      .fill(`persisted restart session ${token}`);
    await firstLaunch.page.getByRole("button", { name: "Send" }).click();
    await expect(
      firstLaunch.page.getByText(
        `Fake response to: persisted restart session ${token}`,
      ),
    ).toBeVisible();
  } finally {
    await firstLaunch.app.close();
  }

  const secondLaunch = await launchPiDeck(env);
  try {
    await expectHealthyPreload(secondLaunch.page);
    await selectWorkspaceInUi(secondLaunch.page, path.basename(projectCwd));
    const persistedSession = secondLaunch.page.getByRole("button", {
      name: "Session: persisted restart session",
    });
    await expect(persistedSession).toBeVisible();
    await persistedSession.click();
    await expect(
      secondLaunch.page.getByText("Resumed saved Pi session."),
    ).toBeVisible();
    await expect(
      secondLaunch.page
        .getByLabel("Chat / Agent Timeline")
        .getByText(token)
        .first(),
    ).toBeVisible();
  } finally {
    await secondLaunch.app.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("real mode authorizes opaque project IDs before any project-scoped Pi work", async () => {
  const root = fs.mkdtempSync(
    path.join(os.tmpdir(), "pi-deck-e2e-project-authority-"),
  );
  const selectedDir = path.join(root, "selected-project");
  const unselectedDir = path.join(root, "unselected-project");
  const agentDir = path.join(root, "agent");
  const piDeckHome = path.join(root, "pideck-home");
  const fakePiCwdLog = path.join(root, "fake-pi-cwds.log");
  fs.mkdirSync(selectedDir, { recursive: true });
  fs.mkdirSync(unselectedDir, { recursive: true });
  fs.mkdirSync(agentDir, { recursive: true });
  fs.mkdirSync(piDeckHome, { recursive: true });
  const selectedProject = fs.realpathSync(selectedDir);
  const unselectedProject = fs.realpathSync(unselectedDir);
  const selectedProjectId = "opaque-selected-project-id";
  const now = Date.now();
  fs.writeFileSync(
    path.join(piDeckHome, "projects.json"),
    `${JSON.stringify({
      version: 1,
      activeProjectId: selectedProjectId,
      projects: [
        {
          id: selectedProjectId,
          rootPath: selectedProject,
          displayName: "selected-project",
          createdAtMs: now,
          updatedAtMs: now,
          lastOpenedAtMs: now,
        },
      ],
      sessionRefs: [],
    })}\n`,
  );

  const { app, page } = await launchPiDeck(
    fakeRealModeEnv({ root, agentDir, fakePiCwdLog }),
  );
  try {
    await expectHealthyPreload(page);
    await selectWorkspaceInUi(page, "selected-project");
    await enterSessionDetail(page);

    const rejectionMessages = await page.evaluate(
      async ({ projectId, sessionFile }) => {
        const reject = async (operation: Promise<unknown>) => {
          try {
            await operation;
            return "unexpected success";
          } catch (error) {
            return error instanceof Error ? error.message : String(error);
          }
        };
        const api = window.piDeck;
        return {
          create: await reject(api.chat.createSession({ projectId })),
          listModels: await reject(api.chat.listModels({ projectId })),
          listSessions: await reject(api.chat.listSessions({ projectId })),
          resume: await reject(
            api.chat.resumeSession({ projectId, sessionFile }),
          ),
          delete: await reject(
            api.chat.deleteSession({ projectId, sessionFile }),
          ),
          deleteAll: await reject(api.chat.deleteAllSessions({ projectId })),
        };
      },
      {
        projectId: unselectedProject,
        sessionFile: path.join(unselectedProject, "unregistered.jsonl"),
      },
    );
    for (const message of Object.values(rejectionMessages)) {
      expect(message).toMatch(/unknown project/i);
    }

    const positive = await page.evaluate(async (projectId) => {
      const api = window.piDeck;
      const [models, sessions] = await Promise.all([
        api.chat.listModels({ projectId }),
        api.chat.listSessions({ projectId }),
      ]);
      return {
        modelCount: models.models.length,
        projectId: sessions.projectId,
        projectCwd: sessions.projectCwd,
      };
    }, selectedProjectId);
    expect(positive.modelCount).toBeGreaterThan(0);
    expect(positive.projectId).toBe(selectedProjectId);
    expect(positive.projectCwd).toBe(selectedProject);

    await page.getByLabel("Prompt text").fill("opaque project authority");
    await page.getByRole("button", { name: "Send" }).click();
    await expect(
      page.getByText(/Fake response to: opaque project authority/),
    ).toBeVisible();
    const snapshot = await page.evaluate(() =>
      window.piDeck.chat.getSnapshot(),
    );
    expect(snapshot.projectId).toBe(selectedProjectId);
    expect(snapshot.state.cwd).toBe(selectedProject);
    await expect(
      page.locator('.workspace[data-primary-view="session"]'),
    ).toBeVisible();

    const runtimeProjectRejection = await page.evaluate(
      async ({ runtimeId, projectId }) => {
        try {
          await window.piDeck.chat.listModels({ runtimeId, projectId });
          return "unexpected success";
        } catch (error) {
          return error instanceof Error ? error.message : String(error);
        }
      },
      { runtimeId: snapshot.runtimeId, projectId: unselectedProject },
    );
    expect(runtimeProjectRejection).toMatch(/unknown project/i);

    const launchedCwds = fs.existsSync(fakePiCwdLog)
      ? fs
          .readFileSync(fakePiCwdLog, "utf8")
          .split("\n")
          .filter((cwd) => cwd.length > 0)
      : [];
    expect(launchedCwds).toContain(selectedProject);
    expect(launchedCwds).not.toContain(unselectedProject);
  } finally {
    await app.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("background worker continues while a directory-independent workspace is created", async () => {
  const root = fs.mkdtempSync(
    path.join(os.tmpdir(), "pi-deck-e2e-workspace-background-"),
  );
  const projectCwd = path.join(root, "project");
  const agentDir = path.join(root, "agent");
  fs.mkdirSync(projectCwd, { recursive: true });
  fs.mkdirSync(agentDir, { recursive: true });

  const { app, page } = await launchPiDeck(
    fakeRealModeEnv({
      root,
      projectCwd,
      agentDir,
      fakePiArgs: ["--stream-delay-ms", "500"],
    }),
  );
  try {
    await expectHealthyPreload(page);
    await enterSessionDetail(page);
    await page.getByLabel("Prompt text").fill("workspace background worker");
    await page.getByRole("button", { name: "Send" }).click();
    await expect(page.getByRole("button", { name: "Abort" })).toBeVisible();
    const runtimeId = await page.evaluate(async () => {
      const snapshot = await window.piDeck.chat.getSnapshot();
      return snapshot.runtimeId;
    });

    await createWorkspaceInUi(page, "Background topic");
    const activeWorkspace = await page.evaluate(async () => {
      const result = await window.piDeck.workspaces.getActive();
      return result.activeWorkspace;
    });
    expect(activeWorkspace?.name).toBe("Background topic");
    expect(activeWorkspace?.defaultProjectId).toBeUndefined();
    await expect(
      page.getByRole("button", { name: /working folder/i }),
    ).toHaveCount(0);

    await expect
      .poll(async () =>
        page.evaluate(async (id) => {
          const status = await window.piDeck.chat.getRuntimeStatus({
            runtimeId: id,
          });
          return status.state.isAgentActive;
        }, runtimeId),
      )
      .toBe(false);
    await selectWorkspaceInUi(page, "Default workspace");
    await page
      .getByRole("button", { name: "Session: workspace background worker" })
      .click();
    await expect(
      page.getByText(/Fake response to: workspace background worker/),
    ).toBeVisible();
  } finally {
    await app.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("managed workspace context persists across relaunch", async () => {
  const root = fs.mkdtempSync(
    path.join(os.tmpdir(), "pi-deck-e2e-managed-relaunch-"),
  );
  const bootstrapCwd = path.join(root, "bootstrap-project");
  const agentDir = path.join(root, "agent");
  const userDataDir = path.join(root, "user-data");
  const managedCwd = path.join(root, "pideck-home", "runtime-context");
  fs.mkdirSync(bootstrapCwd, { recursive: true });
  fs.mkdirSync(agentDir, { recursive: true });
  fs.mkdirSync(userDataDir, { recursive: true });

  const firstLaunch = await launchPiDeck(
    fakeRealModeEnv({
      root,
      projectCwd: bootstrapCwd,
      agentDir,
      userDataDir,
      testPickProjectCwds: ["__cancel__"],
    }),
  );
  let sessionFile: string | undefined;
  try {
    await expectHealthyPreload(firstLaunch.page);
    await createWorkspaceInUi(firstLaunch.page, "Persistent topic");
    await enterSessionDetail(firstLaunch.page);
    await expect(
      firstLaunch.page.locator(".pi-configuration-trigger"),
    ).toHaveAttribute("data-model-id", "fake-model");
    await firstLaunch.page
      .getByLabel("Prompt text")
      .fill("managed relaunch prompt");
    await firstLaunch.page.getByRole("button", { name: "Send" }).click();
    await expect(
      firstLaunch.page.getByText(/Fake response to: managed relaunch prompt/),
    ).toBeVisible();
    const snapshot = await firstLaunch.page.evaluate(() =>
      window.piDeck.chat.getSnapshot(),
    );
    expect(snapshot.state.cwd).toBe(fs.realpathSync(managedCwd));
    sessionFile = snapshot.state.sessionFile;
    expect(sessionFile).toEqual(expect.any(String));
  } finally {
    await firstLaunch.app.close();
  }

  // Simulate a process exit that happened before the final metadata snapshot
  // reached the workspace cache. The JSONL remains authoritative and contains
  // the prompt, so relaunch must repair this filename fallback.
  const workspaceStorePath = path.join(root, "pideck-home", "workspaces.json");
  const workspaceStore = JSON.parse(
    fs.readFileSync(workspaceStorePath, "utf8"),
  ) as {
    sessionRefs?: Array<{
      sessionFile: string;
      title?: string;
      messageCount?: number;
      preview?: string;
    }>;
  };
  const cachedRef = workspaceStore.sessionRefs?.find(
    (ref) => ref.sessionFile === fs.realpathSync(sessionFile as string),
  );
  if (cachedRef === undefined) {
    throw new Error("Missing managed workspace session cache entry");
  }
  cachedRef.title = path.basename(sessionFile as string, ".jsonl");
  cachedRef.messageCount = 0;
  delete cachedRef.preview;
  fs.writeFileSync(workspaceStorePath, `${JSON.stringify(workspaceStore)}\n`);

  const secondLaunch = await launchPiDeck(
    fakeRealModeEnv({ root, agentDir, userDataDir }),
  );
  try {
    await expectHealthyPreload(secondLaunch.page);
    await expectAllWorkLaunch(secondLaunch.page);
    await selectWorkspaceInUi(secondLaunch.page, "Persistent topic");
    const activeWorkspace = await secondLaunch.page.evaluate(async () => {
      const result = await window.piDeck.workspaces.getActive();
      return result.activeWorkspace;
    });
    expect(activeWorkspace?.defaultProjectId).toBeUndefined();
    await secondLaunch.page
      .getByRole("button", { name: "Session: managed relaunch prompt" })
      .click();
    await expect(
      secondLaunch.page.getByText("Resumed saved Pi session."),
    ).toBeVisible();
    const resumed = await secondLaunch.page.evaluate(() =>
      window.piDeck.chat.getSnapshot(),
    );
    expect(resumed.state.cwd).toBe(fs.realpathSync(managedCwd));
    expect(fs.realpathSync(resumed.state.sessionFile as string)).toBe(
      fs.realpathSync(sessionFile as string),
    );
  } finally {
    await secondLaunch.app.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("real mode explains long no-output active work with fake Pi", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pi-deck-e2e-no-output-"));
  const projectCwd = path.join(root, "project");
  const agentDir = path.join(root, "agent");
  fs.mkdirSync(projectCwd, { recursive: true });
  fs.mkdirSync(agentDir, { recursive: true });

  const { app, page } = await launchPiDeck(
    fakeRealModeEnv({
      root,
      projectCwd,
      agentDir,
      fakePiArgs: ["--stream-delay-ms", "10000"],
    }),
  );
  try {
    await expectHealthyPreload(page);
    await enterSessionDetail(page);
    await page.getByLabel("Prompt text").fill("slow first output");
    await page.getByRole("button", { name: "Send" }).click();
    await expect(
      page.getByText(/Agent is working… \d+s elapsed\./),
    ).toBeVisible();
    await expect(page.getByText("Pi agent started")).toBeVisible();
    await expect(page.getByText(/No visible output yet/)).toBeVisible({
      timeout: 8_000,
    });
  } finally {
    await app.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("real mode surfaces asynchronous provider errors with fake Pi", async () => {
  const root = fs.mkdtempSync(
    path.join(os.tmpdir(), "pi-deck-e2e-provider-error-"),
  );
  const projectCwd = path.join(root, "project");
  const agentDir = path.join(root, "agent");
  fs.mkdirSync(projectCwd, { recursive: true });
  fs.mkdirSync(agentDir, { recursive: true });

  const { app, page } = await launchPiDeck(
    fakeRealModeEnv({
      root,
      projectCwd,
      agentDir,
      fakePiArgs: ["--prompt-scenario", "error"],
    }),
  );
  try {
    await expectHealthyPreload(page);
    await enterSessionDetail(page);
    await page.getByLabel("Prompt text").fill("trigger usage limit");
    await page.getByRole("button", { name: "Send" }).click();
    await expect(
      page.locator('[role="alert"]').filter({
        hasText: "Usage limit reached for fake provider.",
      }),
    ).toBeVisible();
    await expect(page.getByText("Agent is working…")).toHaveCount(0);
    await expect(page.getByText("Error").first()).toBeVisible();
    await page.getByLabel("Prompt text").fill("can edit after error");
    await expect(page.getByRole("button", { name: "Send" })).toBeEnabled();
  } finally {
    await app.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("responding to extension input after a provider error restores Failed diagnostics", async () => {
  const root = fs.mkdtempSync(
    path.join(os.tmpdir(), "pi-deck-e2e-extension-ui-error-"),
  );
  const projectCwd = path.join(root, "project");
  const agentDir = path.join(root, "agent");
  fs.mkdirSync(projectCwd, { recursive: true });
  fs.mkdirSync(agentDir, { recursive: true });

  const { app, page } = await launchPiDeck(
    fakeRealModeEnv({
      root,
      projectCwd,
      agentDir,
      fakePiArgs: [
        "--prompt-scenario",
        "extension-ui-error",
        "--stream-delay-ms",
        "10",
      ],
    }),
  );
  try {
    await expectHealthyPreload(page);
    await enterSessionDetail(page);
    const prompt = "request approval before provider failure";
    await page.getByLabel("Prompt text").fill(prompt);
    await page.getByRole("button", { name: "Send" }).click();

    // Detail keeps the actionable card even though the terminal event failed.
    await expect(page.getByText("Fake confirm", { exact: true })).toBeVisible();
    await expect(page.locator(".state-banner.waiting")).toContainText(
      "waiting for user input",
    );
    await expect(
      page.getByText("Fake provider failed after requesting extension input."),
    ).toBeVisible();

    // Sidebar and Work use the same actionable-input priority.
    await expect(
      page
        .getByRole("button", { name: `Session: ${prompt}` })
        .getByRole("img", { name: "Needs input" }),
    ).toBeVisible();
    await page.getByRole("button", { name: /^All Work/ }).click();
    await expectAllWorkLaunch(page);
    const workRow = page
      .locator(".activity-inbox-row--needsAttention")
      .filter({ hasText: prompt });
    await expect(workRow).toHaveCount(1);
    await expect(workRow).toContainText("Needs attention");

    await workRow.click();
    await expect(page.getByText("Fake confirm", { exact: true })).toBeVisible();
    await expect(page.locator(".state-banner.waiting")).toContainText(
      "waiting for user input",
    );

    // The fake retains its pending dialog after its production-shaped terminal
    // error, so delivery clears the final request without manufacturing a
    // completion. The terminal failure and its diagnostic must resurface.
    await page.getByRole("button", { name: "Confirm", exact: true }).click();
    await expect(
      page.getByText("Extension UI response delivered to Pi."),
    ).toBeVisible();
    await expect(page.getByText("Fake confirm", { exact: true })).toHaveCount(
      0,
    );
    await expect(page.locator(".state-banner.error")).toContainText(
      "error state",
    );
    await expect(
      page.getByText("Fake provider failed after requesting extension input."),
    ).toBeVisible();
    await expect(page.getByText("Agent is working…")).toHaveCount(0);
    await expect(
      page
        .getByRole("button", { name: `Session: ${prompt}` })
        .getByRole("img", { name: "Error" }),
    ).toBeVisible();

    await page.getByRole("button", { name: /^All Work/ }).click();
    await expectAllWorkLaunch(page);
    const failedRow = page
      .locator(".activity-inbox-row--failed")
      .filter({ hasText: prompt });
    await expect(failedRow).toHaveCount(1);
    await expect(failedRow).toContainText("Failed");
  } finally {
    await app.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("real mode reconciles a working session when completion event is missed", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pi-deck-e2e-reconcile-"));
  const projectCwd = path.join(root, "project");
  const agentDir = path.join(root, "agent");
  fs.mkdirSync(projectCwd, { recursive: true });
  fs.mkdirSync(agentDir, { recursive: true });

  const { app, page } = await launchPiDeck(
    fakeRealModeEnv({
      root,
      projectCwd,
      agentDir,
      fakePiArgs: ["--drop-completion-events"],
    }),
  );
  try {
    await expectHealthyPreload(page);
    await enterSessionDetail(page);
    await page.getByLabel("Prompt text").fill("missed completion event");
    await page.getByRole("button", { name: "Send" }).click();
    await expect(
      page.getByText(
        "Reconciled from Pi runtime status because the live completion event was not observed.",
      ),
    ).toBeVisible({ timeout: 10_000 });
    await expect(page.getByText("Agent is working…")).toHaveCount(0);
    await expect(
      page.getByText(/Fake response to: missed completion event/),
    ).toBeVisible();
    await page.getByLabel("Prompt text").fill("can send after reconcile");
    await expect(page.getByRole("button", { name: "Send" })).toBeEnabled();
  } finally {
    await app.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("real mode routes background session events to the right session with fake Pi", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pi-deck-e2e-routing-"));
  const projectCwd = path.join(root, "project");
  const agentDir = path.join(root, "agent");
  fs.mkdirSync(projectCwd, { recursive: true });
  fs.mkdirSync(agentDir, { recursive: true });

  const { app, page } = await launchPiDeck(
    fakeRealModeEnv({
      root,
      projectCwd,
      agentDir,
      fakePiArgs: ["--stream-delay-ms", "150"],
    }),
  );
  try {
    await expectHealthyPreload(page);
    await enterSessionDetail(page);
    await page.getByLabel("Prompt text").fill("background route one");
    await page.getByRole("button", { name: "Send" }).click();
    await expect(
      page.locator(".session-item", { hasText: "background route one" }),
    ).toBeVisible();

    await sidebarNewSessionButton(page).click();
    await page.getByLabel("Prompt text").fill("foreground route two");
    await page.getByRole("button", { name: "Send" }).click();
    await expect(
      page.getByText(/Fake response to: foreground route two/),
    ).toBeVisible();

    await page
      .locator(".session-item", { hasText: "background route one" })
      .click();
    await expect(
      page.getByText(/Fake response to: background route one/),
    ).toBeVisible();
    await expect(
      page.getByText(/Fake response to: foreground route two/),
    ).toHaveCount(0);
  } finally {
    await app.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("real mode compact plus creates another attached session with fake Pi", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pi-deck-e2e-new-"));
  const projectCwd = path.join(root, "project");
  const agentDir = path.join(root, "agent");
  fs.mkdirSync(projectCwd, { recursive: true });
  fs.mkdirSync(agentDir, { recursive: true });

  const { app, page } = await launchPiDeck(
    fakeRealModeEnv({ root, projectCwd, agentDir }),
  );
  try {
    await expectHealthyPreload(page);
    await sidebarNewSessionButton(page).click();
    await page.getByLabel("Prompt text").fill("start draft session");
    await page.getByRole("button", { name: "Send" }).click();
    await expect(
      page.getByText(/Fake response to: start draft session/),
    ).toBeVisible();
    const composer = page.getByLabel("Prompt text");
    await composer.fill("/");
    await expect(composer).toHaveAttribute("role", "combobox");
    await expect(composer).toHaveAttribute("aria-expanded", "true");
    const workerCommand = page.getByRole("option", {
      name: /\/fake-worker-command/,
    });
    await expect(workerCommand).toBeVisible();
    await composer.press("End");
    await expect(workerCommand).toHaveAttribute("aria-selected", "true");
    await composer.press("Enter");
    await expect(composer).toHaveValue("/fake-worker-command ");
    await expect(composer).toHaveAttribute("aria-expanded", "false");
    await page
      .getByLabel("Prompt text")
      .fill("new session e2e prompt without sending");
    await expect(page.getByRole("button", { name: "Send" })).toBeEnabled();
  } finally {
    await app.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("real mode does not fall back to fake/local UI and can send from active runtime", async () => {
  const piBinary = process.env.PI_DECK_PI_BINARY || "/usr/local/bin/pi";
  test.skip(!fs.existsSync(piBinary), `Pi binary not found at ${piBinary}`);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pi-deck-e2e-real-ui-"));
  const projectCwd = path.join(root, "project");
  fs.mkdirSync(projectCwd, { recursive: true });

  const { app, page } = await launchPiDeck({
    PI_DECK_BACKEND: "real",
    PI_DECK_PI_BINARY: piBinary,
    PI_DECK_PROJECT_CWD: projectCwd,
    PI_DECK_HOME: path.join(root, "pideck-home"),
    PI_DECK_USER_DATA_DIR: path.join(root, "user-data"),
    PI_CODING_AGENT_DIR: path.join(root, "agent"),
  });
  try {
    await expectHealthyPreload(page);
    // New Session intentionally clears the transient bootstrap message. Observe
    // completed real-mode discovery before that navigation, not in a race with it.
    await expect(page.getByText(/Real Pi mode active\. Found/i)).toBeVisible();
    await enterSessionDetail(page);
    await expect(page.getByTestId("workspace-tree")).toBeVisible();
    await expect(page.getByText("Local projects")).toHaveCount(0);
    await expect(page.getByText(/backend fake RPC active/i)).toHaveCount(0);
    await expect(page.getByText(/claude/i)).toHaveCount(0);
    const configuration = page.locator(".pi-configuration-trigger");
    await expect(configuration).toBeVisible();
    // The draft shell renders before the bootstrap Pi model-discovery worker
    // finishes. Its returned thinking level proves the no-session RPC probe
    // completed (and closed its worker), even without an authenticated model.
    await expect(configuration).toHaveAttribute("data-thinking-level", /.+/, {
      timeout: 30_000,
    });
    await expect(
      page.getByRole("button", { name: /New real session/i }),
    ).toHaveCount(0);

    await page
      .getByLabel("Prompt text")
      .fill("real e2e prompt without sending");
    await expect(page.getByRole("button", { name: "Send" })).toBeEnabled();
  } finally {
    await app.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("real-mode session fork creates an independent Pi history and survives relaunch", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pi-deck-e2e-fork-"));
  const projectCwd = path.join(root, "project");
  const agentDir = path.join(root, "agent");
  const userDataDir = path.join(root, "user-data");
  fs.mkdirSync(projectCwd, { recursive: true });
  const env = fakeRealModeEnv({ root, projectCwd, agentDir, userDataDir });
  const sourceToken = `fork-source-${Date.now()}`;
  const forkToken = `fork-child-${Date.now()}`;
  const forkResumeToken = `fork-child-relaunch-${Date.now()}`;
  let source: {
    runtimeId: string;
    workspaceId: string;
    sessionFile: string;
    sessionId: string;
  };
  let fork: { runtimeId: string; sessionFile: string; sessionId: string };
  const first = await launchPiDeck(env);
  try {
    await expectHealthyPreload(first.page);
    await sidebarNewSessionButton(first.page).click();
    await first.page.getByLabel("Prompt text").fill(sourceToken);
    await first.page.getByRole("button", { name: "Send" }).click();
    await expect(
      first.page.getByText(`Fake response to: ${sourceToken}`),
    ).toBeVisible({
      timeout: 20_000,
    });
    source = await first.page.evaluate(async () => {
      const snapshot = await window.piDeck.chat.getSnapshot();
      return {
        runtimeId: snapshot.runtimeId,
        workspaceId: snapshot.workspaceId!,
        sessionFile: snapshot.state.sessionFile!,
        sessionId: snapshot.state.sessionId!,
      };
    });
    const actionMenu = first.page.getByTestId(
      `session-actions-${source.runtimeId}`,
    );
    await actionMenu.getByRole("button").click();
    const forkItem = first.page.getByRole("menuitem", {
      name: "Fork session…",
    });
    await expect(forkItem).toBeEnabled();
    await forkItem.click();
    const forkDialog = first.page.getByTestId("session-fork-dialog");
    await expect(forkDialog).toContainText("original session stays unchanged");
    await forkDialog.getByRole("button", { name: "Fork session" }).click();
    await expect(forkDialog).toHaveCount(0);
    await expect(first.page.getByLabel("Chat / Agent Timeline")).toContainText(
      sourceToken,
    );
    fork = await first.page.evaluate(async () => {
      const snapshot = await window.piDeck.chat.getSnapshot();
      return {
        runtimeId: snapshot.runtimeId,
        sessionFile: snapshot.state.sessionFile!,
        sessionId: snapshot.state.sessionId!,
      };
    });
    expect(fork.runtimeId).not.toBe(source.runtimeId);
    expect(fork.sessionFile).not.toBe(source.sessionFile);
    expect(fork.sessionId).not.toBe(source.sessionId);
    await first.page.getByLabel("Prompt text").fill(forkToken);
    await first.page.getByRole("button", { name: "Send" }).click();
    await expect(
      first.page.getByText(`Fake response to: ${forkToken}`),
    ).toBeVisible({
      timeout: 20_000,
    });
    await first.page
      .getByTestId(`session-actions-${source.runtimeId}`)
      .locator("..")
      .getByRole("button", { name: `Session: ${sourceToken}` })
      .click();
    await expect(first.page.getByLabel("Chat / Agent Timeline")).toContainText(
      sourceToken,
    );
    await expect(
      first.page.getByLabel("Chat / Agent Timeline"),
    ).not.toContainText(forkToken);
  } finally {
    await first.app.close().catch(() => undefined);
  }
  const second = await launchPiDeck(env);
  try {
    await expectHealthyPreload(second.page);
    const sessions = await second.page.evaluate(async (workspaceId) => {
      const listed = await window.piDeck.chat.listSessions({ workspaceId });
      return listed.sessions.map((session) => ({
        sessionFile: session.sessionFile,
        sessionId: session.sessionId,
      }));
    }, source!.workspaceId);
    expect(sessions).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          sessionFile: source!.sessionFile,
          sessionId: source!.sessionId,
        }),
        expect.objectContaining({
          sessionFile: fork!.sessionFile,
          sessionId: fork!.sessionId,
        }),
      ]),
    );
    // Listing proves persistence; actually reopen each side after relaunch to
    // prove their live Pi histories remain independent.
    const histories = await second.page.evaluate(
      async ({ source, fork, forkResumeToken }) => {
        const sourceRuntime = await window.piDeck.chat.resumeSession({
          workspaceId: source.workspaceId,
          sessionFile: source.sessionFile,
        });
        const sourceBefore = await window.piDeck.chat.getSnapshot({
          runtimeId: sourceRuntime.runtimeId,
        });
        const forkRuntime = await window.piDeck.chat.resumeSession({
          workspaceId: source.workspaceId,
          sessionFile: fork.sessionFile,
        });
        await window.piDeck.chat.prompt({
          runtimeId: forkRuntime.runtimeId,
          text: forkResumeToken,
        });
        await new Promise((resolve) => setTimeout(resolve, 1_000));
        const forkAfter = await window.piDeck.chat.getSnapshot({
          runtimeId: forkRuntime.runtimeId,
        });
        const sourceAfter = await window.piDeck.chat.getSnapshot({
          runtimeId: sourceRuntime.runtimeId,
        });
        const text = (messages: typeof sourceAfter.messages) =>
          messages.map((message) =>
            typeof message.content === "string"
              ? message.content
              : JSON.stringify(message.content),
          );
        return {
          sourceBefore: text(sourceBefore.messages),
          sourceAfter: text(sourceAfter.messages),
          forkAfter: text(forkAfter.messages),
        };
      },
      { source, fork, forkResumeToken },
    );
    expect(histories.sourceBefore).toContain(sourceToken);
    expect(histories.sourceAfter).toContain(sourceToken);
    expect(histories.sourceAfter).not.toContain(forkToken);
    expect(histories.sourceAfter).not.toContain(forkResumeToken);
    expect(histories.forkAfter).toEqual(
      expect.arrayContaining([sourceToken, forkToken, forkResumeToken]),
    );
  } finally {
    await second.app.close().catch(() => undefined);
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("fork directly enforces the live worker capacity", async () => {
  const root = fs.mkdtempSync(
    path.join(os.tmpdir(), "pi-deck-e2e-fork-capacity-"),
  );
  const projectCwd = path.join(root, "project");
  const agentDir = path.join(root, "agent");
  const userDataDir = path.join(root, "user-data");
  fs.mkdirSync(projectCwd, { recursive: true });
  fs.mkdirSync(userDataDir, { recursive: true });
  fs.writeFileSync(
    path.join(userDataDir, "settings.json"),
    `${JSON.stringify({ maxRunningSessions: 1 })}\n`,
  );
  const { app, page } = await launchPiDeck(
    fakeRealModeEnv({ root, projectCwd, agentDir, userDataDir }),
  );
  try {
    await expectHealthyPreload(page);
    await sidebarNewSessionButton(page).click();
    await page.getByLabel("Prompt text").fill("capacity fork source");
    await page.getByRole("button", { name: "Send" }).click();
    await expect(
      page.getByText("Fake response to: capacity fork source"),
    ).toBeVisible({ timeout: 20_000 });
    const error = await page.evaluate(async () => {
      const source = await window.piDeck.chat.getSnapshot();
      try {
        await window.piDeck.chat.forkSession({
          workspaceId: source.workspaceId!,
          sessionFile: source.state.sessionFile!,
        });
        return "";
      } catch (reason) {
        return reason instanceof Error ? reason.message : String(reason);
      }
    });
    expect(error).toMatch(/maximum running session capacity \(1\) reached/i);
  } finally {
    await app.close().catch(() => undefined);
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("a successful fork consumes capacity and releases it when closed", async () => {
  const root = fs.mkdtempSync(
    path.join(os.tmpdir(), "pi-deck-e2e-fork-capacity-release-"),
  );
  const projectCwd = path.join(root, "project");
  const agentDir = path.join(root, "agent");
  const userDataDir = path.join(root, "user-data");
  fs.mkdirSync(projectCwd, { recursive: true });
  fs.mkdirSync(userDataDir, { recursive: true });
  fs.writeFileSync(
    path.join(userDataDir, "settings.json"),
    `${JSON.stringify({ maxRunningSessions: 2 })}\n`,
  );
  const { app, page } = await launchPiDeck(
    fakeRealModeEnv({ root, projectCwd, agentDir, userDataDir }),
  );
  try {
    await expectHealthyPreload(page);
    await sidebarNewSessionButton(page).click();
    await page.getByLabel("Prompt text").fill("capacity release source");
    await page.getByRole("button", { name: "Send" }).click();
    await expect(
      page.getByText("Fake response to: capacity release source"),
    ).toBeVisible({ timeout: 20_000 });
    const result = await page.evaluate(async () => {
      const source = await window.piDeck.chat.getSnapshot();
      const fork = await window.piDeck.chat.forkSession({
        workspaceId: source.workspaceId!,
        sessionFile: source.state.sessionFile!,
      });
      let capacityError = "";
      try {
        await window.piDeck.chat.createSession({
          workspaceId: source.workspaceId!,
        });
      } catch (error) {
        capacityError = error instanceof Error ? error.message : String(error);
      }
      await window.piDeck.chat.closeSession({ runtimeId: fork.runtimeId });
      const replacement = await window.piDeck.chat.createSession({
        workspaceId: source.workspaceId!,
      });
      return {
        capacityError,
        forkRuntimeId: fork.runtimeId,
        replacementRuntimeId: replacement.runtimeId,
      };
    });
    expect(result.capacityError).toMatch(
      /maximum running session capacity \(2\) reached/i,
    );
    expect(result.replacementRuntimeId).not.toBe(result.forkRuntimeId);
  } finally {
    await app.close().catch(() => undefined);
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("fork serializes project, workspace, and unassigned discovery until its native child is committed", async () => {
  const root = fs.mkdtempSync(
    path.join(os.tmpdir(), "pi-deck-e2e-fork-discovery-gate-"),
  );
  const projectCwd = path.join(root, "project");
  const agentDir = path.join(root, "agent");
  const userDataDir = path.join(root, "user-data");
  const barrierDir = path.join(root, "discovery-barrier");
  const targetFile = path.join(
    agentDir,
    "sessions",
    "--fake-rpc--",
    "fork-discovery-target.jsonl",
  );
  const workspaceStoreFile = path.join(root, "pideck-home", "workspaces.json");
  const projectStoreFile = path.join(root, "pideck-home", "projects.json");
  const discoveryKinds = ["project", "workspace", "unassigned"] as const;
  fs.mkdirSync(projectCwd, { recursive: true });
  fs.mkdirSync(barrierDir, { recursive: true });
  const { app, page } = await launchPiDeck({
    ...fakeRealModeEnv({
      root,
      projectCwd,
      agentDir,
      userDataDir,
      fakePiArgs: [
        "--fork-target",
        targetFile,
        "--fork-state-barrier-dir",
        barrierDir,
      ],
    }),
    PI_DECK_TEST_DISCOVERY_GATE_DIR: barrierDir,
  });
  try {
    await expectHealthyPreload(page);
    // Use the migrated, directory-backed workspace rather than Default's
    // folderless managed context, so project discovery must see this child.
    await selectWorkspaceInUi(page, path.basename(projectCwd));
    await sidebarNewSessionButton(page).click();
    await page.getByLabel("Prompt text").fill("discovery gate source");
    await page.getByRole("button", { name: "Send" }).click();
    await expect(
      page.getByText("Fake response to: discovery gate source"),
    ).toBeVisible({ timeout: 20_000 });
    const source = await page.evaluate(async () => {
      const snapshot = await window.piDeck.chat.getSnapshot();
      const projects = await window.piDeck.projects.getActive();
      const workspace = await window.piDeck.workspaces.getActive();
      if (projects.activeProjectId === undefined) {
        throw new Error("Expected an active project for discovery coverage.");
      }
      return {
        workspaceId: snapshot.workspaceId!,
        projectId: projects.activeProjectId,
        defaultProjectId: workspace.activeWorkspace?.defaultProjectId,
        cwd: snapshot.state.cwd!,
        sessionFile: snapshot.state.sessionFile!,
      };
    });
    expect(source.defaultProjectId).toBe(source.projectId);
    expect(fs.realpathSync(source.cwd)).toBe(fs.realpathSync(projectCwd));
    const sourceHeader = JSON.parse(
      fs.readFileSync(source.sessionFile, "utf8").split("\n")[0]!,
    ) as { cwd: string };
    expect(fs.realpathSync(sourceHeader.cwd)).toBe(fs.realpathSync(projectCwd));
    expect(
      persistedSessionRefs(projectStoreFile).filter(
        (ref) =>
          ref.sessionFile === canonicalSessionIdentity(source.sessionFile),
      ),
    ).toEqual([expect.objectContaining({ projectId: source.projectId })]);

    await page.evaluate(
      (request) => {
        const testWindow = window as typeof window & {
          issue140Fork?: Promise<unknown>;
        };
        testWindow.issue140Fork = window.piDeck.chat.forkSession(request);
      },
      { workspaceId: source.workspaceId, sessionFile: source.sessionFile },
    );
    const targetCreatedMarker = path.join(barrierDir, "target-created");
    await expect
      .poll(() =>
        fs.existsSync(targetCreatedMarker)
          ? fs.readFileSync(targetCreatedMarker, "utf8").trim()
          : "",
      )
      .toBe(canonicalSessionIdentity(targetFile));

    for (const kind of discoveryKinds) {
      fs.rmSync(path.join(barrierDir, `${kind}-queued`), { force: true });
      fs.rmSync(path.join(barrierDir, `${kind}-entered`), { force: true });
    }
    await page.evaluate(({ workspaceId, projectId }) => {
      type ListResult = { sessions: Array<{ sessionFile: string }> };
      type ForkResult = { state: { sessionFile?: string } };
      type PendingDiscovery = {
        settled: string[];
        fork: Promise<ForkResult>;
        project: Promise<ListResult>;
        workspace: Promise<ListResult>;
        unassigned: Promise<ListResult>;
      };
      const testWindow = window as typeof window & {
        issue140Fork?: Promise<unknown>;
        issue140Discovery?: PendingDiscovery;
      };
      const settled: string[] = [];
      const track = <T>(name: string, promise: Promise<T>): Promise<T> =>
        promise.finally(() => settled.push(name));
      testWindow.issue140Discovery = {
        settled,
        fork: track("fork", testWindow.issue140Fork as Promise<ForkResult>),
        project: track(
          "project",
          window.piDeck.chat.listSessions({ projectId }),
        ),
        workspace: track(
          "workspace",
          window.piDeck.workspaces.listSessions({ workspaceId }),
        ),
        unassigned: track(
          "unassigned",
          window.piDeck.workspaces.listUnassignedSessions(),
        ),
      };
    }, source);

    await expect
      .poll(() =>
        discoveryKinds
          .filter((kind) =>
            fs.existsSync(path.join(barrierDir, `${kind}-queued`)),
          )
          .sort(),
      )
      .toEqual([...discoveryKinds].sort());
    expect(
      discoveryKinds.filter((kind) =>
        fs.existsSync(path.join(barrierDir, `${kind}-entered`)),
      ),
    ).toEqual([]);
    expect(
      await page.evaluate(
        () =>
          (
            window as typeof window & {
              issue140Discovery?: { settled: string[] };
            }
          ).issue140Discovery!.settled,
      ),
    ).toEqual([]);

    const canonicalTarget = canonicalSessionIdentity(targetFile);
    const canonicalSource = canonicalSessionIdentity(source.sessionFile);
    const workspaceRefsBefore = persistedSessionRefs(workspaceStoreFile);
    const projectRefsBefore = persistedSessionRefs(projectStoreFile);
    expect(
      workspaceRefsBefore.filter((ref) => ref.sessionFile === canonicalSource),
    ).toHaveLength(1);
    expect(
      workspaceRefsBefore.filter((ref) => ref.sessionFile === canonicalTarget),
    ).toEqual([]);
    expect(
      projectRefsBefore.filter((ref) => ref.sessionFile === canonicalTarget),
    ).toEqual([]);

    fs.writeFileSync(path.join(barrierDir, "release-target"), "release\n");
    const result = await page.evaluate(async () => {
      type ListResult = { sessions: Array<{ sessionFile: string }> };
      type ForkResult = { state: { sessionFile?: string } };
      const pending = (
        window as typeof window & {
          issue140Discovery?: {
            settled: string[];
            fork: Promise<ForkResult>;
            project: Promise<ListResult>;
            workspace: Promise<ListResult>;
            unassigned: Promise<ListResult>;
          };
        }
      ).issue140Discovery!;
      const [fork, project, workspace, unassigned] = await Promise.all([
        pending.fork,
        pending.project,
        pending.workspace,
        pending.unassigned,
      ]);
      return {
        settled: pending.settled,
        forkSessionFile: fork.state.sessionFile,
        projectSessionFiles: project.sessions.map(
          (session) => session.sessionFile,
        ),
        workspaceSessionFiles: workspace.sessions.map(
          (session) => session.sessionFile,
        ),
        unassignedSessionFiles: unassigned.sessions.map(
          (session) => session.sessionFile,
        ),
      };
    });

    expect([...result.settled].sort()).toEqual(
      ["fork", "project", "unassigned", "workspace"].sort(),
    );
    expect(canonicalSessionIdentity(result.forkSessionFile!)).toBe(
      canonicalTarget,
    );
    expect(
      canonicalSessionIdentities(result.projectSessionFiles).filter(
        (sessionFile) => sessionFile === canonicalTarget,
      ),
    ).toHaveLength(1);
    expect(
      canonicalSessionIdentities(result.workspaceSessionFiles).filter(
        (sessionFile) => sessionFile === canonicalTarget,
      ),
    ).toHaveLength(1);
    expect(
      canonicalSessionIdentities(result.unassignedSessionFiles),
    ).not.toContain(canonicalTarget);

    const workspaceRefsAfter = persistedSessionRefs(workspaceStoreFile);
    const projectRefsAfter = persistedSessionRefs(projectStoreFile);
    expect(
      workspaceRefsAfter.filter((ref) => ref.sessionFile === canonicalSource),
    ).toHaveLength(1);
    expect(
      workspaceRefsAfter.filter((ref) => ref.sessionFile === canonicalTarget),
    ).toEqual([
      expect.objectContaining({
        workspaceId: source.workspaceId,
        sessionId: "fork-discovery-target",
      }),
    ]);
    expect(
      projectRefsAfter.filter((ref) => ref.sessionFile === canonicalTarget),
    ).toEqual([
      expect.objectContaining({
        projectId: source.projectId,
        sessionId: "fork-discovery-target",
      }),
    ]);
  } finally {
    await app.close().catch(() => undefined);
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("fork crash phases retain source-only/target reservations through restart", async () => {
  for (const phase of [
    "before-spawn",
    "after-spawn-before-child-record",
    "after-target-discovery",
  ] as const) {
    const root = fs.mkdtempSync(
      path.join(os.tmpdir(), `pi-deck-e2e-fork-crash-${phase}-`),
    );
    const projectCwd = path.join(root, "project");
    const agentDir = path.join(root, "agent");
    const userDataDir = path.join(root, "user-data");
    const targetFile = path.join(
      agentDir,
      "sessions",
      "--fake-rpc--",
      "fork-crash-target.jsonl",
    );
    const crashSignalFile = path.join(root, "fork-crash-phase");
    fs.mkdirSync(projectCwd, { recursive: true });
    let crashedApp: ElectronApplication | undefined;
    let recoveredApp: ElectronApplication | undefined;
    try {
      const crashEnv = {
        ...fakeRealModeEnv({
          root,
          projectCwd,
          agentDir,
          userDataDir,
          fakePiArgs: ["--fork-target", targetFile],
        }),
        PI_DECK_TEST_CRASH_FORK_PHASE: phase,
        PI_DECK_TEST_CRASH_FORK_SIGNAL_FILE: crashSignalFile,
      };
      const launched = await launchPiDeck(crashEnv);
      crashedApp = launched.app;
      await expectHealthyPreload(launched.page);
      await sidebarNewSessionButton(launched.page).click();
      await launched.page.getByLabel("Prompt text").fill(`crash ${phase}`);
      await launched.page.getByRole("button", { name: "Send" }).click();
      await expect(
        launched.page.getByText(`Fake response to: crash ${phase}`),
      ).toBeVisible({ timeout: 20_000 });
      const source = await launched.page.evaluate(async () => {
        const snapshot = await window.piDeck.chat.getSnapshot();
        return {
          workspaceId: snapshot.workspaceId!,
          sessionFile: snapshot.state.sessionFile!,
        };
      });
      await launched.page.evaluate((source) => {
        void window.piDeck.chat.forkSession(source);
      }, source);
      await expect
        .poll(() =>
          fs.existsSync(crashSignalFile)
            ? fs.readFileSync(crashSignalFile, "utf8").trim()
            : "",
        )
        .toBe(phase);
      await crashedApp.close().catch(() => undefined);
      crashedApp = undefined;

      if (phase === "after-target-discovery") {
        // The crash can occur after the target was durably reserved but while
        // its initial workspace claim is being persisted. Model that exact
        // stale-membership side effect so restart recovery must remove it
        // while retaining the target reservation.
        const workspaceFile = path.join(root, "pideck-home", "workspaces.json");
        const workspaceState = JSON.parse(
          fs.readFileSync(workspaceFile, "utf8"),
        ) as {
          sessionRefs: Array<Record<string, unknown> & { sessionFile: string }>;
        };
        const canonicalSource = canonicalSessionIdentity(source.sessionFile);
        const canonicalTarget = fs.realpathSync(targetFile);
        const sourceRef = workspaceState.sessionRefs.find(
          (ref) =>
            canonicalSessionIdentity(ref.sessionFile) === canonicalSource &&
            ref.workspaceId === source.workspaceId,
        );
        expect(sourceRef).toBeDefined();
        const targetRefs = workspaceState.sessionRefs.filter(
          (ref) =>
            canonicalSessionIdentity(ref.sessionFile) === canonicalTarget,
        );
        // Upsert the one stale target claim. The crash may already have written
        // it, so pushing blindly would make the fixture invalid and exercise
        // corrupt-store recovery instead of stale-membership recovery.
        workspaceState.sessionRefs = [
          ...workspaceState.sessionRefs.filter(
            (ref) =>
              canonicalSessionIdentity(ref.sessionFile) !== canonicalTarget,
          ),
          {
            ...(targetRefs[0] ?? sourceRef!),
            sessionFile: canonicalTarget,
            sessionId: "fork-crash-target",
            addedAtMs: Date.now(),
            lastSeenAtMs: Date.now(),
          },
        ];
        expect(
          workspaceState.sessionRefs.filter(
            (ref) =>
              canonicalSessionIdentity(ref.sessionFile) === canonicalSource &&
              ref.workspaceId === source.workspaceId,
          ),
        ).toEqual([sourceRef]);
        expect(
          workspaceState.sessionRefs.filter(
            (ref) =>
              canonicalSessionIdentity(ref.sessionFile) === canonicalTarget,
          ),
        ).toHaveLength(1);
        fs.writeFileSync(workspaceFile, `${JSON.stringify(workspaceState)}\n`);
      }

      const recovered = await launchPiDeck(
        fakeRealModeEnv({
          root,
          projectCwd,
          agentDir,
          userDataDir,
          fakePiArgs: ["--fork-target", targetFile],
        }),
      );
      recoveredApp = recovered.app;
      await expectHealthyPreload(recovered.page);
      const result = await recovered.page.evaluate(async (source) => {
        const errorOf = async (operation: () => Promise<unknown>) => {
          try {
            await operation();
            return "";
          } catch (error) {
            return error instanceof Error ? error.message : String(error);
          }
        };
        await window.piDeck.workspaces.create({ name: "blocked destination" });
        const destination = await window.piDeck.workspaces.getActive();
        const sessions = await window.piDeck.chat.listSessions({
          workspaceId: source.workspaceId,
        });
        return {
          resumeError: await errorOf(() =>
            window.piDeck.chat.resumeSession(source),
          ),
          forkError: await errorOf(() =>
            window.piDeck.chat.forkSession(source),
          ),
          deleteError: await errorOf(() =>
            window.piDeck.chat.deleteSession(source),
          ),
          moveError: await errorOf(() =>
            window.piDeck.workspaces.moveSession({
              sessionFile: source.sessionFile,
              toWorkspaceId: destination.activeWorkspaceId!,
            }),
          ),
          sessionFiles: sessions.sessions.map((session) => session.sessionFile),
        };
      }, source);
      expect(result.resumeError).toMatch(/awaiting durable cleanup/i);
      expect(result.forkError).toMatch(/awaiting durable cleanup/i);
      expect(result.deleteError).toMatch(/awaiting durable cleanup/i);
      expect(result.moveError).toMatch(/awaiting durable cleanup/i);
      const canonicalTarget = canonicalSessionIdentity(targetFile);
      expect(canonicalSessionIdentities(result.sessionFiles)).not.toContain(
        canonicalTarget,
      );
      const journal = JSON.parse(
        fs.readFileSync(
          path.join(root, "pideck-home", "failed-fork-cleanup.json"),
          "utf8",
        ),
      ) as {
        version: number;
        entries: Array<{ kind: string; phase?: string; sessionFile?: string }>;
      };
      expect(journal.version).toBe(2);
      expect(journal.entries).toHaveLength(1);
      if (phase === "after-target-discovery") {
        expect(journal.entries[0]).toMatchObject({
          kind: "target",
          sessionFile: fs.realpathSync(targetFile),
        });
      } else {
        // The crash hook is before target discovery. Depending on whether the
        // OS processes the exit just before or just after the identity write,
        // this is either an unknown pre-spawn gap or a PID-bearing source
        // record; both must remain source-only and fail closed on restart.
        expect(journal.entries[0]).toMatchObject({ kind: "source" });
      }
      const workspaceRefs = persistedSessionRefs(
        path.join(root, "pideck-home", "workspaces.json"),
      );
      expect(
        workspaceRefs.filter((ref) => ref.sessionFile === canonicalTarget),
      ).toEqual([]);
      expect(
        workspaceRefs.filter(
          (ref) =>
            ref.sessionFile === canonicalSessionIdentity(source.sessionFile) &&
            ref.workspaceId === source.workspaceId,
        ),
      ).toHaveLength(1);
      expect(
        fs
          .readdirSync(path.join(root, "pideck-home"))
          .filter((file) => file.startsWith("workspaces.json.corrupt-")),
      ).toEqual([]);
    } finally {
      await crashedApp?.close().catch(() => undefined);
      await recoveredApp?.close().catch(() => undefined);
      fs.rmSync(root, { recursive: true, force: true });
    }
  }
});

test("failed target promotion write/rename rebuilds both blocks after restart and safely retries cleanup", async () => {
  for (const persistenceFailure of ["write", "rename"] as const) {
    const root = fs.mkdtempSync(
      path.join(
        os.tmpdir(),
        `pi-deck-e2e-fork-promotion-${persistenceFailure}-`,
      ),
    );
    const projectCwd = path.join(root, "project");
    const agentDir = path.join(root, "agent");
    const userDataDir = path.join(root, "user-data");
    const targetFile = path.join(
      agentDir,
      "sessions",
      "--fake-rpc--",
      "fork-promotion-target.jsonl",
    );
    const failureSignalFile = path.join(root, "fork-promotion-failed");
    fs.mkdirSync(projectCwd, { recursive: true });
    let failedApp: ElectronApplication | undefined;
    let blockedApp: ElectronApplication | undefined;
    let cleanedApp: ElectronApplication | undefined;
    try {
      const failed = await launchPiDeck({
        ...fakeRealModeEnv({
          root,
          projectCwd,
          agentDir,
          userDataDir,
          fakePiArgs: ["--fork-target", targetFile],
        }),
        PI_DECK_TEST_FAIL_FORK_PROMOTION_PERSISTENCE: persistenceFailure,
        PI_DECK_TEST_FORK_PROMOTION_FAILURE_SIGNAL: failureSignalFile,
      });
      failedApp = failed.app;
      await expectHealthyPreload(failed.page);
      // Exercise both persisted stores: a folderless Default session has no
      // project-cache ref to seed, so it cannot prove project-cache filtering.
      await selectWorkspaceInUi(failed.page, path.basename(projectCwd));
      await sidebarNewSessionButton(failed.page).click();
      await failed.page.getByLabel("Prompt text").fill("promotion recovery");
      await failed.page.getByRole("button", { name: "Send" }).click();
      await expect(
        failed.page.getByText("Fake response to: promotion recovery"),
      ).toBeVisible({ timeout: 20_000 });
      const source = await failed.page.evaluate(async () => {
        const snapshot = await window.piDeck.chat.getSnapshot();
        const errorOf = async (operation: () => Promise<unknown>) => {
          try {
            await operation();
            return "";
          } catch (error) {
            return error instanceof Error ? error.message : String(error);
          }
        };
        return {
          workspaceId: snapshot.workspaceId!,
          sessionFile: snapshot.state.sessionFile!,
          forkError: await errorOf(() =>
            window.piDeck.chat.forkSession({
              workspaceId: snapshot.workspaceId!,
              sessionFile: snapshot.state.sessionFile!,
            }),
          ),
        };
      });
      expect(source.forkError).toMatch(/failed fork cleanup is retained/i);
      await expect
        .poll(() =>
          fs.existsSync(failureSignalFile)
            ? fs.readFileSync(failureSignalFile, "utf8").trim()
            : "",
        )
        .toBe(persistenceFailure);
      await failedApp.close();
      failedApp = undefined;

      // The app never claimed this target before persistence failed. Seed
      // stale workspace-membership and legacy project-cache refs to prove all
      // list paths hide them while restart cleanup removes membership without
      // mutating the target itself.
      const workspaceFile = path.join(root, "pideck-home", "workspaces.json");
      const projectFile = path.join(root, "pideck-home", "projects.json");
      for (const storeFile of [workspaceFile, projectFile]) {
        const storeState = JSON.parse(fs.readFileSync(storeFile, "utf8")) as {
          sessionRefs: Array<Record<string, unknown>>;
        };
        const sourceRef = storeState.sessionRefs.find(
          (ref) => ref.sessionFile === source.sessionFile,
        );
        expect(sourceRef).toBeDefined();
        storeState.sessionRefs.push({
          ...sourceRef,
          sessionFile: fs.realpathSync(targetFile),
          sessionId: "fork-promotion-target",
          addedAtMs: Date.now(),
          lastSeenAtMs: Date.now(),
        });
        fs.writeFileSync(storeFile, `${JSON.stringify(storeState)}\n`);
      }

      const blocked = await launchPiDeck({
        ...fakeRealModeEnv({
          root,
          projectCwd,
          agentDir,
          userDataDir,
          fakePiArgs: ["--fork-target", targetFile],
        }),
        PI_DECK_TEST_DEFER_FORK_RECOVERY_CLEANUP: "1",
      });
      blockedApp = blocked.app;
      await expectHealthyPreload(blocked.page);
      const blockedResult = await blocked.page.evaluate(
        async (sourceAndTarget) => {
          const errorOf = async (operation: () => Promise<unknown>) => {
            try {
              await operation();
              return "";
            } catch (error) {
              return error instanceof Error ? error.message : String(error);
            }
          };
          await window.piDeck.workspaces.create({
            name: "blocked destination",
          });
          const destination = await window.piDeck.workspaces.getActive();
          const sessionActionErrors = async (sessionFile: string) => ({
            resume: await errorOf(() =>
              window.piDeck.chat.resumeSession({
                workspaceId: sourceAndTarget.workspaceId,
                sessionFile,
              }),
            ),
            fork: await errorOf(() =>
              window.piDeck.chat.forkSession({
                workspaceId: sourceAndTarget.workspaceId,
                sessionFile,
              }),
            ),
            delete: await errorOf(() =>
              window.piDeck.chat.deleteSession({
                workspaceId: sourceAndTarget.workspaceId,
                sessionFile,
              }),
            ),
            move: await errorOf(() =>
              window.piDeck.workspaces.moveSession({
                sessionFile,
                toWorkspaceId: destination.activeWorkspaceId!,
              }),
            ),
          });
          const activeProject = await window.piDeck.projects.getActive();
          if (activeProject.activeProjectId === undefined) {
            throw new Error("Expected an active project after fork recovery.");
          }
          const [projectSessions, workspaceSessions, unassignedSessions] =
            await Promise.all([
              window.piDeck.chat.listSessions({
                projectId: activeProject.activeProjectId,
              }),
              window.piDeck.workspaces.listSessions({
                workspaceId: sourceAndTarget.workspaceId,
              }),
              window.piDeck.workspaces.listUnassignedSessions(),
            ]);
          return {
            source: await sessionActionErrors(sourceAndTarget.sourceFile),
            target: await sessionActionErrors(sourceAndTarget.targetFile),
            listedSessionFiles: {
              project: projectSessions.sessions.map(
                (session) => session.sessionFile,
              ),
              workspace: workspaceSessions.sessions.map(
                (session) => session.sessionFile,
              ),
              unassigned: unassignedSessions.sessions.map(
                (session) => session.sessionFile,
              ),
            },
          };
        },
        {
          workspaceId: source.workspaceId,
          sourceFile: source.sessionFile,
          targetFile: fs.realpathSync(targetFile),
        },
      );
      for (const errors of [blockedResult.source, blockedResult.target]) {
        for (const error of Object.values(errors)) {
          expect(error).toMatch(/awaiting durable cleanup/i);
        }
      }
      const canonicalTarget = canonicalSessionIdentity(targetFile);
      for (const sessionFiles of Object.values(
        blockedResult.listedSessionFiles,
      )) {
        expect(canonicalSessionIdentities(sessionFiles)).not.toContain(
          canonicalTarget,
        );
      }
      await blockedApp.close();
      blockedApp = undefined;

      cleanedApp = (
        await launchPiDeck(
          fakeRealModeEnv({
            root,
            projectCwd,
            agentDir,
            userDataDir,
            fakePiArgs: ["--fork-target", targetFile],
          }),
        )
      ).app;
      const journal = JSON.parse(
        fs.readFileSync(
          path.join(root, "pideck-home", "failed-fork-cleanup.json"),
          "utf8",
        ),
      ) as { version: number; entries: unknown[] };
      expect(journal).toEqual({ version: 2, entries: [] });
      expect(
        persistedSessionRefs(workspaceFile).filter(
          (ref) => ref.sessionFile === canonicalSessionIdentity(targetFile),
        ),
      ).toEqual([]);
    } finally {
      await failedApp?.close().catch(() => undefined);
      await blockedApp?.close().catch(() => undefined);
      await cleanedApp?.close().catch(() => undefined);
      fs.rmSync(root, { recursive: true, force: true });
    }
  }
});

test("same-process failed-fork cleanup revalidates its exact target before worker exit compensation", async () => {
  for (const fixture of [
    { name: "changed identity", mutation: "id" },
    { name: "changed parent", mutation: "parent" },
    { name: "unchanged target", mutation: undefined },
  ] as const) {
    const root = fs.mkdtempSync(
      path.join(
        os.tmpdir(),
        `pi-deck-e2e-fork-live-revalidate-${fixture.name.replaceAll(" ", "-")}-`,
      ),
    );
    const projectCwd = path.join(root, "project");
    const agentDir = path.join(root, "agent");
    const userDataDir = path.join(root, "user-data");
    const targetFile = path.join(
      agentDir,
      "sessions",
      "--fake-rpc--",
      "live-revalidate-target.jsonl",
    );
    const promotionFailureSignal = path.join(root, "promotion-failed");
    const sigtermReceivedSignal = path.join(root, "sigterm-received");
    const allowExitSignal = path.join(root, "allow-worker-exit");
    const exitSignal = path.join(root, "fork-exited");
    fs.mkdirSync(projectCwd, { recursive: true });
    let app: ElectronApplication | undefined;
    try {
      const launched = await launchPiDeck({
        ...fakeRealModeEnv({
          root,
          projectCwd,
          agentDir,
          userDataDir,
          fakePiArgs: [
            "--fork-target",
            targetFile,
            "--sigterm-received-signal-file",
            sigtermReceivedSignal,
            "--sigterm-exit-wait-file",
            allowExitSignal,
            "--fork-exit-signal-file",
            exitSignal,
          ],
        }),
        // Fail only the initial promotion. worker_exit must either retain an
        // altered target or promote/compensate the original target in-process.
        PI_DECK_TEST_FAIL_FORK_PROMOTION_PERSISTENCE: "write-once",
        PI_DECK_TEST_FORK_PROMOTION_FAILURE_SIGNAL: promotionFailureSignal,
      });
      app = launched.app;
      await expectHealthyPreload(launched.page);
      await sidebarNewSessionButton(launched.page).click();
      await launched.page.getByLabel("Prompt text").fill(fixture.name);
      await launched.page.getByRole("button", { name: "Send" }).click();
      await expect(
        launched.page.getByText(`Fake response to: ${fixture.name}`),
      ).toBeVisible({ timeout: 20_000 });
      const source = await launched.page.evaluate(async () => {
        const snapshot = await window.piDeck.chat.getSnapshot();
        return {
          workspaceId: snapshot.workspaceId!,
          sessionFile: snapshot.state.sessionFile!,
        };
      });
      await launched.page.evaluate((source) => {
        (window as Window & { pendingFork?: Promise<unknown> }).pendingFork =
          window.piDeck.chat.forkSession(source);
      }, source);
      await expect
        .poll(() =>
          fs.existsSync(promotionFailureSignal)
            ? fs.readFileSync(promotionFailureSignal, "utf8").trim()
            : "",
        )
        .toBe("write");
      await expect
        .poll(() =>
          fs.existsSync(sigtermReceivedSignal)
            ? fs.readFileSync(sigtermReceivedSignal, "utf8").trim()
            : "",
        )
        .toBe("received");

      const canonicalTarget = fs.realpathSync(targetFile);
      const workspaceFile = path.join(root, "pideck-home", "workspaces.json");
      if (fixture.mutation !== undefined) {
        // Promotion fails before normal target claiming. Seed an external
        // stale ref while the child is deliberately held before worker_exit,
        // so invalid target validation proves no store mutation occurred.
        const workspaceState = JSON.parse(
          fs.readFileSync(workspaceFile, "utf8"),
        ) as { sessionRefs: Array<Record<string, unknown>> };
        const sourceRef = workspaceState.sessionRefs.find(
          (ref) => ref.sessionFile === source.sessionFile,
        );
        expect(sourceRef).toBeDefined();
        workspaceState.sessionRefs.push({
          ...sourceRef,
          sessionFile: canonicalTarget,
          sessionId: "live-revalidate-target",
          addedAtMs: Date.now(),
          lastSeenAtMs: Date.now(),
        });
        fs.writeFileSync(workspaceFile, `${JSON.stringify(workspaceState)}\n`);
        fs.writeFileSync(
          targetFile,
          `${JSON.stringify({
            type: "session",
            version: 3,
            id:
              fixture.mutation === "id"
                ? "live-revalidate-mutated-id"
                : "live-revalidate-target",
            timestamp: new Date().toISOString(),
            cwd: projectCwd,
            parentSession:
              fixture.mutation === "parent"
                ? path.join(root, "different-parent.jsonl")
                : source.sessionFile,
          })}\n`,
        );
      }

      // This releases the fake only after the mutation above, making the
      // target revalidation unambiguously precede the worker_exit callback.
      fs.writeFileSync(allowExitSignal, "continue\n");
      const forkError = await launched.page.evaluate(async () => {
        try {
          await (window as Window & { pendingFork: Promise<unknown> })
            .pendingFork;
          return "";
        } catch (error) {
          return error instanceof Error ? error.message : String(error);
        }
      });
      await expect
        .poll(() =>
          fs.existsSync(exitSignal) ? fs.readFileSync(exitSignal, "utf8") : "",
        )
        .toContain(targetFile);

      const journalFile = path.join(
        root,
        "pideck-home",
        "failed-fork-cleanup.json",
      );
      const journal = JSON.parse(fs.readFileSync(journalFile, "utf8")) as {
        entries: Array<{ kind: string }>;
      };
      const persistedRefs = fs.readFileSync(workspaceFile, "utf8");
      if (fixture.mutation !== undefined) {
        expect(forkError).toMatch(/failed fork cleanup is retained/i);
        // The failed live revalidation performs neither promotion nor ref
        // removal, and it leaves both the source/target blocks in force.
        expect(journal.entries).toHaveLength(1);
        expect(journal.entries[0]?.kind).toBe("source");
        expect(persistedRefs).toContain(canonicalTarget);
        const cleanupDiagnostics = await launched.page.evaluate(async () =>
          window.piDeck.app.getDiagnosticsSummary(),
        );
        expect(
          cleanupDiagnostics.recentErrors.filter((diagnostic) =>
            diagnostic.includes("remains retained after worker exit"),
          ),
        ).toHaveLength(1);
        const blocked = await launched.page.evaluate(
          async (sourceAndTarget) => {
            const errorOf = async (operation: () => Promise<unknown>) => {
              try {
                await operation();
                return "";
              } catch (error) {
                return error instanceof Error ? error.message : String(error);
              }
            };
            return {
              sourceFork: await errorOf(() =>
                window.piDeck.chat.forkSession({
                  workspaceId: sourceAndTarget.workspaceId,
                  sessionFile: sourceAndTarget.sourceFile,
                }),
              ),
              targetResume: await errorOf(() =>
                window.piDeck.chat.resumeSession({
                  workspaceId: sourceAndTarget.workspaceId,
                  sessionFile: sourceAndTarget.targetFile,
                }),
              ),
              targetRemove: await errorOf(() =>
                window.piDeck.workspaces.removeSession({
                  workspaceId: sourceAndTarget.workspaceId,
                  sessionFile: sourceAndTarget.targetFile,
                }),
              ),
            };
          },
          {
            workspaceId: source.workspaceId,
            sourceFile: source.sessionFile,
            targetFile: canonicalTarget,
          },
        );
        expect(blocked.sourceFork).toMatch(
          /awaiting durable cleanup|active or changing/i,
        );
        // Resume cannot attach the stale target, while remove proves the
        // live ephemeral target reservation remains active in this process.
        expect(blocked.targetResume).not.toBe("");
        expect(blocked.targetRemove).toMatch(/awaiting durable cleanup/i);
      } else {
        expect(forkError).toMatch(
          /injected fork target promotion write failure/i,
        );
        expect(journal.entries).toEqual([]);
        expect(persistedRefs).not.toContain(canonicalTarget);
        const resumed = await launched.page.evaluate(async (source) => {
          return window.piDeck.chat.resumeSession(source);
        }, source);
        expect(resumed.state.sessionFile).toBe(source.sessionFile);
      }
    } finally {
      await app?.close().catch(() => undefined);
      fs.rmSync(root, { recursive: true, force: true });
    }
  }
});

test("same-process failed-fork cleanup blocks replacement and ambiguous children through restart", async () => {
  for (const fixture of [
    { name: "unique-replacement", kind: "replacement" },
    { name: "multiple-plausible", kind: "ambiguous" },
  ] as const) {
    const root = fs.mkdtempSync(
      path.join(
        os.tmpdir(),
        `pi-deck-e2e-fork-live-candidates-${fixture.name}-`,
      ),
    );
    const projectCwd = path.join(root, "project");
    const agentDir = path.join(root, "agent");
    const userDataDir = path.join(root, "user-data");
    const targetFile = path.join(
      agentDir,
      "sessions",
      "--fake-rpc--",
      "live-candidates-target.jsonl",
    );
    const promotionFailureSignal = path.join(root, "promotion-failed");
    const sigtermReceivedSignal = path.join(root, "sigterm-received");
    const allowExitSignal = path.join(root, "allow-worker-exit");
    let app: ElectronApplication | undefined;
    let restarted: ElectronApplication | undefined;
    try {
      fs.mkdirSync(projectCwd, { recursive: true });
      const launched = await launchPiDeck({
        ...fakeRealModeEnv({
          root,
          projectCwd,
          agentDir,
          userDataDir,
          fakePiArgs: [
            "--fork-target",
            targetFile,
            "--sigterm-received-signal-file",
            sigtermReceivedSignal,
            "--sigterm-exit-wait-file",
            allowExitSignal,
          ],
        }),
        PI_DECK_TEST_FAIL_FORK_PROMOTION_PERSISTENCE: "write-once",
        PI_DECK_TEST_FORK_PROMOTION_FAILURE_SIGNAL: promotionFailureSignal,
      });
      app = launched.app;
      await expectHealthyPreload(launched.page);
      await sidebarNewSessionButton(launched.page).click();
      await launched.page.getByLabel("Prompt text").fill(fixture.name);
      await launched.page.getByRole("button", { name: "Send" }).click();
      await expect(
        launched.page.getByText(`Fake response to: ${fixture.name}`),
      ).toBeVisible({ timeout: 20_000 });
      const source = await launched.page.evaluate(async () => {
        const snapshot = await window.piDeck.chat.getSnapshot();
        return {
          workspaceId: snapshot.workspaceId!,
          sessionFile: snapshot.state.sessionFile!,
        };
      });
      await launched.page.evaluate((source) => {
        (window as Window & { pendingFork?: Promise<unknown> }).pendingFork =
          window.piDeck.chat.forkSession(source);
      }, source);
      await expect
        .poll(() =>
          fs.existsSync(promotionFailureSignal)
            ? fs.readFileSync(promotionFailureSignal, "utf8").trim()
            : "",
        )
        .toBe("write");
      await expect
        .poll(() =>
          fs.existsSync(sigtermReceivedSignal)
            ? fs.readFileSync(sigtermReceivedSignal, "utf8").trim()
            : "",
        )
        .toBe("received");

      const canonicalTarget = fs.realpathSync(targetFile);
      const extraChildFile = path.join(
        path.dirname(targetFile),
        `${fixture.name}-child.jsonl`,
      );
      if (fixture.kind === "replacement") {
        // Replace the observed path with an ineligible child and leave one
        // different, valid provenance match for live revalidation to find.
        fs.writeFileSync(
          targetFile,
          `${JSON.stringify({
            type: "session",
            version: 3,
            id: "replaced-observed-child",
            timestamp: new Date().toISOString(),
            cwd: projectCwd,
            parentSession: path.join(root, "different-parent.jsonl"),
          })}\n`,
        );
      }
      fs.writeFileSync(
        extraChildFile,
        `${JSON.stringify({
          type: "session",
          version: 3,
          id: `${fixture.name}-child`,
          timestamp: new Date().toISOString(),
          cwd: projectCwd,
          parentSession: source.sessionFile,
        })}\n`,
      );
      const candidateFiles =
        fixture.kind === "replacement"
          ? [fs.realpathSync(extraChildFile)]
          : [canonicalTarget, fs.realpathSync(extraChildFile)];
      const destinationWorkspaceId = await launched.page.evaluate(async () => {
        await window.piDeck.workspaces.create({ name: "blocked destination" });
        return (await window.piDeck.workspaces.getActive()).activeWorkspaceId!;
      });

      // Give every valid candidate a ref before worker_exit. A blocked error
      // therefore proves the cleanup gate, not merely missing ownership.
      const workspaceFile = path.join(root, "pideck-home", "workspaces.json");
      const workspaceState = JSON.parse(
        fs.readFileSync(workspaceFile, "utf8"),
      ) as {
        sessionRefs: Array<Record<string, unknown>>;
      };
      const sourceRef = workspaceState.sessionRefs.find(
        (ref) => ref.sessionFile === source.sessionFile,
      );
      expect(sourceRef).toBeDefined();
      for (const sessionFile of candidateFiles) {
        workspaceState.sessionRefs.push({
          ...sourceRef,
          sessionFile,
          sessionId: path.basename(sessionFile, ".jsonl"),
          addedAtMs: Date.now(),
          lastSeenAtMs: Date.now(),
        });
      }
      fs.writeFileSync(workspaceFile, `${JSON.stringify(workspaceState)}\n`);

      fs.writeFileSync(allowExitSignal, "continue\n");
      const forkError = await launched.page.evaluate(async () => {
        try {
          await (window as Window & { pendingFork: Promise<unknown> })
            .pendingFork;
          return "";
        } catch (error) {
          return error instanceof Error ? error.message : String(error);
        }
      });
      expect(forkError).toMatch(/failed fork cleanup is retained/i);

      const blocked = await launched.page.evaluate(
        async ({ workspaceId, candidateFiles, destinationWorkspaceId }) => {
          const errorOf = async (operation: () => Promise<unknown>) => {
            try {
              await operation();
              return "";
            } catch (error) {
              return error instanceof Error ? error.message : String(error);
            }
          };
          const blocked = [];
          for (const sessionFile of candidateFiles) {
            blocked.push({
              resume: await errorOf(() =>
                window.piDeck.chat.resumeSession({ workspaceId, sessionFile }),
              ),
              import: await errorOf(() =>
                window.piDeck.workspaces.addSession({
                  workspaceId,
                  sessionFile,
                }),
              ),
              remove: await errorOf(() =>
                window.piDeck.workspaces.removeSession({
                  workspaceId,
                  sessionFile,
                }),
              ),
              delete: await errorOf(() =>
                window.piDeck.chat.deleteSession({ workspaceId, sessionFile }),
              ),
              fork: await errorOf(() =>
                window.piDeck.chat.forkSession({ workspaceId, sessionFile }),
              ),
              move: await errorOf(() =>
                window.piDeck.workspaces.moveSession({
                  sessionFile,
                  toWorkspaceId: destinationWorkspaceId,
                }),
              ),
            });
          }
          return blocked;
        },
        {
          workspaceId: source.workspaceId,
          candidateFiles,
          destinationWorkspaceId,
        },
      );
      for (const candidate of blocked) {
        for (const [operation, error] of Object.entries(candidate)) {
          // The already-running store can reject the manually seeded ref
          // before it reaches the journal, but it must never attach or mutate.
          expect(error, operation).not.toBe("");
        }
      }
      const journalFile = path.join(
        root,
        "pideck-home",
        "failed-fork-cleanup.json",
      );
      const retainedJournal = JSON.parse(
        fs.readFileSync(journalFile, "utf8"),
      ) as {
        entries: Array<{ kind: string }>;
      };
      expect(retainedJournal.entries).toHaveLength(1);
      expect(retainedJournal.entries[0]?.kind).toBe("source");
      const persistedRefs = fs.readFileSync(workspaceFile, "utf8");
      for (const sessionFile of candidateFiles) {
        expect(persistedRefs).toContain(sessionFile);
      }

      await app.close();
      app = undefined;
      const recovered = await launchPiDeck({
        ...fakeRealModeEnv({
          root,
          projectCwd,
          agentDir,
          userDataDir,
          fakePiArgs: ["--fork-target", targetFile],
        }),
        PI_DECK_TEST_DEFER_FORK_RECOVERY_CLEANUP: "1",
      });
      restarted = recovered.app;
      await expectHealthyPreload(recovered.page);
      const restartBlocked = await recovered.page.evaluate(
        async ({ workspaceId, candidateFiles }) => {
          const errorOf = async (operation: () => Promise<unknown>) => {
            try {
              await operation();
              return "";
            } catch (error) {
              return error instanceof Error ? error.message : String(error);
            }
          };
          await window.piDeck.workspaces.create({
            name: "restart destination",
          });
          const destination = await window.piDeck.workspaces.getActive();
          const blocked = [];
          for (const sessionFile of candidateFiles) {
            blocked.push({
              resume: await errorOf(() =>
                window.piDeck.chat.resumeSession({ workspaceId, sessionFile }),
              ),
              import: await errorOf(() =>
                window.piDeck.workspaces.addSession({
                  workspaceId,
                  sessionFile,
                }),
              ),
              remove: await errorOf(() =>
                window.piDeck.workspaces.removeSession({
                  workspaceId,
                  sessionFile,
                }),
              ),
              delete: await errorOf(() =>
                window.piDeck.chat.deleteSession({ workspaceId, sessionFile }),
              ),
              fork: await errorOf(() =>
                window.piDeck.chat.forkSession({ workspaceId, sessionFile }),
              ),
              move: await errorOf(() =>
                window.piDeck.workspaces.moveSession({
                  sessionFile,
                  toWorkspaceId: destination.activeWorkspaceId!,
                }),
              ),
            });
          }
          return blocked;
        },
        { workspaceId: source.workspaceId, candidateFiles },
      );
      for (const candidate of restartBlocked) {
        for (const error of Object.values(candidate)) {
          expect(error).toMatch(/awaiting durable cleanup/i);
        }
      }
      const restartJournal = JSON.parse(
        fs.readFileSync(journalFile, "utf8"),
      ) as {
        entries: Array<{ kind: string }>;
      };
      expect(restartJournal.entries).toHaveLength(1);
      expect(restartJournal.entries[0]?.kind).toBe("source");
    } finally {
      await app?.close().catch(() => undefined);
      await restarted?.close().catch(() => undefined);
      fs.rmSync(root, { recursive: true, force: true });
    }
  }
});

test("normal fork success clears its durable reservation after registration commit", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pi-deck-e2e-fork-ok-"));
  const projectCwd = path.join(root, "project");
  const agentDir = path.join(root, "agent");
  const userDataDir = path.join(root, "user-data");
  const targetFile = path.join(
    agentDir,
    "sessions",
    "--fake-rpc--",
    "fork-success-target.jsonl",
  );
  fs.mkdirSync(projectCwd, { recursive: true });
  const { app, page } = await launchPiDeck(
    fakeRealModeEnv({
      root,
      projectCwd,
      agentDir,
      userDataDir,
      fakePiArgs: ["--fork-target", targetFile],
    }),
  );
  try {
    await expectHealthyPreload(page);
    await sidebarNewSessionButton(page).click();
    await page.getByLabel("Prompt text").fill("durable fork success");
    await page.getByRole("button", { name: "Send" }).click();
    await expect(
      page.getByText("Fake response to: durable fork success"),
    ).toBeVisible({
      timeout: 20_000,
    });
    const forked = await page.evaluate(async () => {
      const source = await window.piDeck.chat.getSnapshot();
      return window.piDeck.chat.forkSession({
        workspaceId: source.workspaceId!,
        sessionFile: source.state.sessionFile!,
      });
    });
    expect(forked.state.sessionFile).toBe(fs.realpathSync(targetFile));
    const journalFile = path.join(
      root,
      "pideck-home",
      "failed-fork-cleanup.json",
    );
    const journal = JSON.parse(fs.readFileSync(journalFile, "utf8")) as {
      version: number;
      entries: unknown[];
    };
    expect(journal).toEqual({ version: 2, entries: [] });
  } finally {
    await app.close().catch(() => undefined);
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("journal-blocked targets reject resume, import, and fork source before worker allocation", async () => {
  const root = fs.mkdtempSync(
    path.join(os.tmpdir(), "pi-deck-e2e-fork-journal-block-"),
  );
  const projectCwd = path.join(root, "project");
  const agentDir = path.join(root, "agent");
  const userDataDir = path.join(root, "user-data");
  const home = path.join(root, "pideck-home");
  const forkTarget = path.join(
    agentDir,
    "sessions",
    "--fake-rpc--",
    "must-not-spawn.jsonl",
  );
  fs.mkdirSync(projectCwd, { recursive: true });
  fs.mkdirSync(home, { recursive: true });
  // Corruption intentionally fails closed, exercising the same combined
  // journal predicate as an in-memory reserve failure without allowing
  // startup retry to complete a valid durable entry first.
  fs.writeFileSync(path.join(home, "failed-fork-cleanup.json"), "not json\n");
  const { app, page } = await launchPiDeck(
    fakeRealModeEnv({
      root,
      projectCwd,
      agentDir,
      userDataDir,
      fakePiArgs: ["--fork-target", forkTarget],
    }),
  );
  try {
    await expectHealthyPreload(page);
    await sidebarNewSessionButton(page).click();
    await page.getByLabel("Prompt text").fill("journal blocked source");
    await page.getByRole("button", { name: "Send" }).click();
    await expect(
      page.getByText("Fake response to: journal blocked source"),
    ).toBeVisible({ timeout: 20_000 });
    const result = await page.evaluate(async () => {
      const source = await window.piDeck.chat.getSnapshot();
      const errorOf = async (operation: () => Promise<unknown>) => {
        try {
          await operation();
          return "";
        } catch (error) {
          return error instanceof Error ? error.message : String(error);
        }
      };
      const forkError = await errorOf(() =>
        window.piDeck.chat.forkSession({
          workspaceId: source.workspaceId!,
          sessionFile: source.state.sessionFile!,
        }),
      );
      await window.piDeck.chat.closeSession({ runtimeId: source.runtimeId });
      await window.piDeck.workspaces.create({
        name: "Blocked target destination",
      });
      const destination = await window.piDeck.workspaces.getActive();
      return {
        forkError,
        moveError: await errorOf(() =>
          window.piDeck.workspaces.moveSession({
            sessionFile: source.state.sessionFile!,
            toWorkspaceId: destination.activeWorkspaceId!,
          }),
        ),
        resumeError: await errorOf(() =>
          window.piDeck.chat.resumeSession({
            workspaceId: source.workspaceId!,
            sessionFile: source.state.sessionFile!,
          }),
        ),
        importError: await errorOf(() =>
          window.piDeck.workspaces.addSession({
            workspaceId: source.workspaceId!,
            sessionFile: source.state.sessionFile!,
          }),
        ),
      };
    });
    expect(result.forkError).toMatch(/awaiting durable cleanup/i);
    expect(result.moveError).toMatch(/awaiting durable cleanup/i);
    expect(result.resumeError).toMatch(/awaiting durable cleanup/i);
    expect(result.importError).toMatch(/awaiting durable cleanup/i);
    expect(fs.existsSync(forkTarget)).toBe(false);
  } finally {
    await app.close().catch(() => undefined);
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("fork rejects fresh children with missing or mismatched native parentSession", async () => {
  for (const fixture of [
    {
      name: "missing",
      args: ["--fork-omit-parent-session"],
    },
    {
      name: "mismatched",
      args: ["--fork-parent-session", "/tmp/not-the-requested-source.jsonl"],
    },
  ]) {
    const root = fs.mkdtempSync(
      path.join(os.tmpdir(), `pi-deck-e2e-fork-parent-${fixture.name}-`),
    );
    const projectCwd = path.join(root, "project");
    const agentDir = path.join(root, "agent");
    const userDataDir = path.join(root, "user-data");
    const targetFile = path.join(
      agentDir,
      "sessions",
      "--fake-rpc--",
      `fork-parent-${fixture.name}.jsonl`,
    );
    fs.mkdirSync(projectCwd, { recursive: true });
    const { app, page } = await launchPiDeck(
      fakeRealModeEnv({
        root,
        projectCwd,
        agentDir,
        userDataDir,
        fakePiArgs: ["--fork-target", targetFile, ...fixture.args],
      }),
    );
    try {
      await expectHealthyPreload(page);
      await sidebarNewSessionButton(page).click();
      await page.getByLabel("Prompt text").fill(`parent ${fixture.name}`);
      await page.getByRole("button", { name: "Send" }).click();
      await expect(
        page.getByText(`Fake response to: parent ${fixture.name}`),
      ).toBeVisible({ timeout: 20_000 });
      const result = await page.evaluate(async () => {
        const source = await window.piDeck.chat.getSnapshot();
        let error = "";
        try {
          await window.piDeck.chat.forkSession({
            workspaceId: source.workspaceId!,
            sessionFile: source.state.sessionFile!,
          });
        } catch (reason) {
          error = reason instanceof Error ? reason.message : String(reason);
        }
        const sessions = await window.piDeck.chat.listSessions({
          workspaceId: source.workspaceId!,
        });
        return {
          error,
          sessionFiles: sessions.sessions.map((session) => session.sessionFile),
        };
      });
      expect(result.error).toMatch(/does not identify the requested source/i);
      expect(result.sessionFiles).not.toContain(fs.realpathSync(targetFile));
    } finally {
      await app.close().catch(() => undefined);
      fs.rmSync(root, { recursive: true, force: true });
    }
  }
});

test("reset cancels a spawned pre-registration fork without late ownership or worker leaks", async () => {
  const root = fs.mkdtempSync(
    path.join(os.tmpdir(), "pi-deck-e2e-fork-reset-"),
  );
  const projectCwd = path.join(root, "project");
  const agentDir = path.join(root, "agent");
  const userDataDir = path.join(root, "user-data");
  const targetFile = path.join(
    agentDir,
    "sessions",
    "--fake-rpc--",
    "fork-reset-target.jsonl",
  );
  const getStateSignalFile = path.join(root, "fork-get-state-started");
  const exitSignalFile = path.join(root, "fork-exited");
  fs.mkdirSync(projectCwd, { recursive: true });
  const { app, page } = await launchPiDeck(
    fakeRealModeEnv({
      root,
      projectCwd,
      agentDir,
      userDataDir,
      fakePiArgs: [
        "--fork-target",
        targetFile,
        "--fork-delay-get-state-ms",
        "10000",
        "--fork-get-state-signal-file",
        getStateSignalFile,
        "--fork-exit-signal-file",
        exitSignalFile,
      ],
    }),
  );
  try {
    await expectHealthyPreload(page);
    await sidebarNewSessionButton(page).click();
    await page.getByLabel("Prompt text").fill("reset fork source");
    await page.getByRole("button", { name: "Send" }).click();
    await expect(
      page.getByText("Fake response to: reset fork source"),
    ).toBeVisible({
      timeout: 20_000,
    });
    const source = await page.evaluate(async () => {
      const snapshot = await window.piDeck.chat.getSnapshot();
      return {
        workspaceId: snapshot.workspaceId!,
        sessionFile: snapshot.state.sessionFile!,
      };
    });
    await page.evaluate(({ workspaceId, sessionFile }) => {
      (window as Window & { pendingFork?: Promise<unknown> }).pendingFork =
        window.piDeck.chat.forkSession({ workspaceId, sessionFile });
    }, source);
    await expect
      .poll(() =>
        fs.existsSync(getStateSignalFile)
          ? fs.readFileSync(getStateSignalFile, "utf8").trim()
          : "",
      )
      .toBe(targetFile);

    const result = await page.evaluate(async (source) => {
      const reset = await window.piDeck.chat.reset();
      let forkError = "";
      try {
        await (window as Window & { pendingFork: Promise<unknown> })
          .pendingFork;
      } catch (error) {
        forkError = error instanceof Error ? error.message : String(error);
      }
      const sessions = await window.piDeck.chat.listSessions({
        workspaceId: source.workspaceId,
      });
      const current = await window.piDeck.chat.getSnapshot();
      return {
        forkError,
        resetSessionFile: reset.state.sessionFile,
        currentSessionFile: current.state.sessionFile,
        sessionFiles: sessions.sessions.map((session) => session.sessionFile),
      };
    }, source);
    const canonicalTarget = fs.realpathSync(targetFile);
    expect(result.forkError).toMatch(
      /cancelled by reset or application shutdown/i,
    );
    expect(result.resetSessionFile).not.toBe(canonicalTarget);
    expect(result.currentSessionFile).not.toBe(canonicalTarget);
    expect(result.sessionFiles).not.toContain(canonicalTarget);
    await expect
      .poll(() =>
        fs.existsSync(exitSignalFile)
          ? fs.readFileSync(exitSignalFile, "utf8")
          : "",
      )
      .toContain(targetFile);
    // The cancelled fork cannot register after reset has returned.
    await page.waitForTimeout(250);
    const lateSessionFiles = await page.evaluate(async (workspaceId) => {
      const sessions = await window.piDeck.chat.listSessions({ workspaceId });
      return sessions.sessions.map((session) => session.sessionFile);
    }, source.workspaceId);
    expect(lateSessionFiles).not.toContain(canonicalTarget);
  } finally {
    await app.close().catch(() => undefined);
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("reset cancels a fork held at its final snapshot persistence boundary", async () => {
  const root = fs.mkdtempSync(
    path.join(os.tmpdir(), "pi-deck-e2e-fork-final-snapshot-reset-"),
  );
  const projectCwd = path.join(root, "project");
  const agentDir = path.join(root, "agent");
  const userDataDir = path.join(root, "user-data");
  const targetFile = path.join(
    agentDir,
    "sessions",
    "--fake-rpc--",
    "fork-final-snapshot-target.jsonl",
  );
  const snapshotSignalFile = path.join(root, "fork-final-snapshot-started");
  fs.mkdirSync(projectCwd, { recursive: true });
  const { app, page } = await launchPiDeck(
    fakeRealModeEnv({
      root,
      projectCwd,
      agentDir,
      userDataDir,
      fakePiArgs: [
        "--fork-target",
        targetFile,
        "--fork-delay-get-messages-ms",
        "10000",
        "--get-messages-signal-file",
        snapshotSignalFile,
      ],
    }),
  );
  try {
    await expectHealthyPreload(page);
    await sidebarNewSessionButton(page).click();
    await page.getByLabel("Prompt text").fill("final snapshot fork source");
    await page.getByRole("button", { name: "Send" }).click();
    await expect(
      page.getByText("Fake response to: final snapshot fork source"),
    ).toBeVisible({ timeout: 20_000 });
    fs.rmSync(snapshotSignalFile, { force: true });
    const source = await page.evaluate(async () => {
      const snapshot = await window.piDeck.chat.getSnapshot();
      return {
        workspaceId: snapshot.workspaceId!,
        sessionFile: snapshot.state.sessionFile!,
      };
    });
    await page.evaluate(({ workspaceId, sessionFile }) => {
      (
        window as Window & { finalSnapshotFork?: Promise<unknown> }
      ).finalSnapshotFork = window.piDeck.chat.forkSession({
        workspaceId,
        sessionFile,
      });
    }, source);
    await expect
      .poll(() =>
        fs.existsSync(snapshotSignalFile)
          ? fs.readFileSync(snapshotSignalFile, "utf8").trim()
          : "",
      )
      .toBe(targetFile);
    const result = await page.evaluate(async (source) => {
      await window.piDeck.chat.reset();
      let forkError = "";
      try {
        await (window as Window & { finalSnapshotFork: Promise<unknown> })
          .finalSnapshotFork;
      } catch (error) {
        forkError = error instanceof Error ? error.message : String(error);
      }
      const sessions = await window.piDeck.chat.listSessions({
        workspaceId: source.workspaceId,
      });
      return {
        forkError,
        sessionFiles: sessions.sessions.map((session) => session.sessionFile),
      };
    }, source);
    expect(result.forkError).toMatch(
      /cancelled by reset or application shutdown/i,
    );
    expect(result.sessionFiles).not.toContain(fs.realpathSync(targetFile));
  } finally {
    await app.close().catch(() => undefined);
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("quit cancels a spawned fork before runtime registration", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pi-deck-e2e-fork-quit-"));
  const projectCwd = path.join(root, "project");
  const agentDir = path.join(root, "agent");
  const userDataDir = path.join(root, "user-data");
  const targetFile = path.join(
    agentDir,
    "sessions",
    "--fake-rpc--",
    "fork-quit-target.jsonl",
  );
  const snapshotSignalFile = path.join(root, "fork-get-state-started");
  const exitSignalFile = path.join(root, "fork-exited");
  fs.mkdirSync(projectCwd, { recursive: true });
  const { app, page } = await launchPiDeck(
    fakeRealModeEnv({
      root,
      projectCwd,
      agentDir,
      userDataDir,
      fakePiArgs: [
        "--fork-target",
        targetFile,
        "--fork-delay-get-state-ms",
        "10000",
        "--fork-get-state-signal-file",
        snapshotSignalFile,
        "--fork-exit-signal-file",
        exitSignalFile,
      ],
    }),
  );
  try {
    await expectHealthyPreload(page);
    await sidebarNewSessionButton(page).click();
    await page.getByLabel("Prompt text").fill("quit fork source");
    await page.getByRole("button", { name: "Send" }).click();
    await expect(
      page.getByText("Fake response to: quit fork source"),
    ).toBeVisible({
      timeout: 20_000,
    });
    fs.rmSync(snapshotSignalFile, { force: true });
    await page.evaluate(async () => {
      const source = await window.piDeck.chat.getSnapshot();
      void window.piDeck.chat.forkSession({
        workspaceId: source.workspaceId!,
        sessionFile: source.state.sessionFile!,
      });
    });
    await expect
      .poll(() =>
        fs.existsSync(snapshotSignalFile)
          ? fs.readFileSync(snapshotSignalFile, "utf8").trim()
          : "",
      )
      .toBe(targetFile);

    // Exercise the user-visible last-window quit path, which enters the
    // before-quit cleanup barrier rather than Playwright's force-close helper.
    await page.evaluate(() => window.close());
    await expect
      .poll(() =>
        fs.existsSync(exitSignalFile)
          ? fs.readFileSync(exitSignalFile, "utf8")
          : "",
      )
      .toContain(targetFile);
    const workspaceStore = fs.readFileSync(
      path.join(root, "pideck-home", "workspaces.json"),
      "utf8",
    );
    expect(workspaceStore).not.toContain(fs.realpathSync(targetFile));
    await new Promise((resolve) => setTimeout(resolve, 250));
    expect(
      fs.readFileSync(
        path.join(root, "pideck-home", "workspaces.json"),
        "utf8",
      ),
    ).not.toContain(fs.realpathSync(targetFile));
  } finally {
    await app.close().catch(() => undefined);
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("quit cancels a fork at its final snapshot boundary and compensates after exit", async () => {
  const root = fs.mkdtempSync(
    path.join(os.tmpdir(), "pi-deck-e2e-fork-final-snapshot-quit-"),
  );
  const projectCwd = path.join(root, "project");
  const agentDir = path.join(root, "agent");
  const userDataDir = path.join(root, "user-data");
  const targetFile = path.join(
    agentDir,
    "sessions",
    "--fake-rpc--",
    "fork-final-snapshot-quit-target.jsonl",
  );
  const snapshotSignalFile = path.join(root, "fork-final-snapshot-started");
  const exitSignalFile = path.join(root, "fork-final-snapshot-exited");
  fs.mkdirSync(projectCwd, { recursive: true });
  const { app, page } = await launchPiDeck(
    fakeRealModeEnv({
      root,
      projectCwd,
      agentDir,
      userDataDir,
      fakePiArgs: [
        "--fork-target",
        targetFile,
        "--fork-delay-get-messages-ms",
        "10000",
        "--get-messages-signal-file",
        snapshotSignalFile,
        "--fork-exit-signal-file",
        exitSignalFile,
      ],
    }),
  );
  try {
    await expectHealthyPreload(page);
    await sidebarNewSessionButton(page).click();
    await page.getByLabel("Prompt text").fill("quit final snapshot source");
    await page.getByRole("button", { name: "Send" }).click();
    await expect(
      page.getByText("Fake response to: quit final snapshot source"),
    ).toBeVisible({ timeout: 20_000 });
    fs.rmSync(snapshotSignalFile, { force: true });
    await page.evaluate(async () => {
      const source = await window.piDeck.chat.getSnapshot();
      void window.piDeck.chat.forkSession({
        workspaceId: source.workspaceId!,
        sessionFile: source.state.sessionFile!,
      });
    });
    await expect
      .poll(() =>
        fs.existsSync(snapshotSignalFile)
          ? fs.readFileSync(snapshotSignalFile, "utf8").trim()
          : "",
      )
      .toBe(targetFile);
    const canonicalTarget = fs.realpathSync(targetFile);
    const workspaceFile = path.join(root, "pideck-home", "workspaces.json");
    const journalFile = path.join(
      root,
      "pideck-home",
      "failed-fork-cleanup.json",
    );
    // The final snapshot is deliberately held after ownership was claimed.
    // Establish that precondition before taking the last-window quit path.
    await expect
      .poll(() =>
        fs.existsSync(workspaceFile)
          ? fs.readFileSync(workspaceFile, "utf8")
          : "",
      )
      .toContain(canonicalTarget);

    // The fake's process-exit hook runs before Electron delivers worker_exit
    // and the main process durably compensates the failed fork. App close is
    // the authoritative last-window quit boundary: before-quit awaits that
    // compensation before it calls app.quit() again.
    const appClosed = app.waitForEvent("close");
    await page.evaluate(() => window.close());
    await expect
      .poll(() =>
        fs.existsSync(exitSignalFile)
          ? fs.readFileSync(exitSignalFile, "utf8")
          : "",
      )
      .toContain(targetFile);
    await appClosed;
    expect(fs.readFileSync(workspaceFile, "utf8")).not.toContain(
      canonicalTarget,
    );
    expect(
      fs.existsSync(journalFile) ? fs.readFileSync(journalFile, "utf8") : "",
    ).not.toContain(canonicalTarget);
  } finally {
    await app.close().catch(() => undefined);
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("fork reserves its fresh target against default-workspace resume and unwinds late failure", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pi-deck-e2e-fork-race-"));
  const projectCwd = path.join(root, "project");
  const agentDir = path.join(root, "agent");
  const userDataDir = path.join(root, "user-data");
  const targetFile = path.join(
    agentDir,
    "sessions",
    "--fake-rpc--",
    "fork-race-target.jsonl",
  );
  const snapshotBarrierDir = path.join(root, "fork-snapshot-barrier");
  const snapshotStartedFile = path.join(snapshotBarrierDir, "snapshot-started");
  const releaseSnapshotFile = path.join(snapshotBarrierDir, "release-snapshot");
  const sigtermReceivedSignalFile = path.join(root, "fork-sigterm-received");
  const allowForkExitFile = path.join(root, "allow-fork-exit");
  const forkExitSignalFile = path.join(root, "fork-cleanup-exited");
  const workspaceFile = path.join(root, "pideck-home", "workspaces.json");
  const journalFile = path.join(
    root,
    "pideck-home",
    "failed-fork-cleanup.json",
  );
  fs.mkdirSync(projectCwd, { recursive: true });
  fs.mkdirSync(snapshotBarrierDir, { recursive: true });
  const sourceToken = `fork-race-source-${Date.now()}`;
  const env = fakeRealModeEnv({
    root,
    projectCwd,
    agentDir,
    userDataDir,
    fakePiArgs: [
      "--fork-target",
      targetFile,
      "--fork-get-messages-barrier-dir",
      snapshotBarrierDir,
      "--sigterm-received-signal-file",
      sigtermReceivedSignalFile,
      "--sigterm-exit-wait-file",
      allowForkExitFile,
      "--fork-exit-signal-file",
      forkExitSignalFile,
    ],
  });
  const { app, page } = await launchPiDeck(env);
  try {
    await expectHealthyPreload(page);
    await sidebarNewSessionButton(page).click();
    await page.getByLabel("Prompt text").fill(sourceToken);
    await page.getByRole("button", { name: "Send" }).click();
    await expect(
      page.getByText(`Fake response to: ${sourceToken}`),
    ).toBeVisible({
      timeout: 20_000,
    });
    const source = await page.evaluate(async () => {
      const snapshot = await window.piDeck.chat.getSnapshot();
      return {
        workspaceId: snapshot.workspaceId!,
        sessionFile: snapshot.state.sessionFile!,
      };
    });
    await page.evaluate(({ workspaceId, sessionFile }) => {
      (window as Window & { forkRace?: Promise<unknown> }).forkRace =
        window.piDeck.chat.forkSession({ workspaceId, sessionFile });
    }, source);
    await expect
      .poll(() =>
        fs.existsSync(snapshotStartedFile)
          ? fs.readFileSync(snapshotStartedFile, "utf8").trim()
          : "",
      )
      .toBe(canonicalSessionIdentity(targetFile));
    const canonicalTarget = fs.realpathSync(targetFile);
    // The fork-only snapshot barrier is reached after the target ref and both
    // ownership reservations are durable. It does not stall the native source.
    await expect
      .poll(() =>
        fs.existsSync(workspaceFile)
          ? fs.readFileSync(workspaceFile, "utf8")
          : "",
      )
      .toContain(canonicalTarget);

    // No workspaceId deliberately exercises the default-workspace fallback.
    // The target is already atomically claimed/reserved, so this cannot attach
    // it or move it before the fork's held first snapshot completes.
    const targetAlias = path.join(root, "fork-target-alias.jsonl");
    fs.symlinkSync(canonicalTarget, targetAlias);
    for (const reservedPath of [targetFile, targetAlias]) {
      const resumeError = await page.evaluate(async (sessionFile) => {
        try {
          await window.piDeck.chat.resumeSession({ sessionFile });
          return "";
        } catch (error) {
          return error instanceof Error ? error.message : String(error);
        }
      }, reservedPath);
      expect(resumeError).toMatch(
        /already being changed|awaiting durable cleanup/i,
      );
    }
    const moveError = await page.evaluate(async (sessionFile) => {
      await window.piDeck.workspaces.create({
        name: "Blocked fork cleanup destination",
      });
      const destination = await window.piDeck.workspaces.getActive();
      try {
        await window.piDeck.workspaces.moveSession({
          sessionFile,
          toWorkspaceId: destination.activeWorkspaceId!,
        });
        return "";
      } catch (error) {
        return error instanceof Error ? error.message : String(error);
      }
    }, targetFile);
    expect(moveError).toMatch(/awaiting durable cleanup/i);
    // Change the durable header after the claim but before snapshot
    // registration. The worker still reports the original ID, so fork must
    // fail. Its SIGTERM exit barrier keeps both reservations and the journal
    // block in place until worker_exit drives the compensation retry.
    fs.writeFileSync(
      targetFile,
      `${JSON.stringify({
        type: "session",
        version: 3,
        id: "fork-race-mutated-target",
        timestamp: new Date().toISOString(),
        cwd: projectCwd,
      })}\n`,
    );
    fs.writeFileSync(releaseSnapshotFile, "release\n");
    await expect
      .poll(() =>
        fs.existsSync(sigtermReceivedSignalFile)
          ? fs.readFileSync(sigtermReceivedSignalFile, "utf8").trim()
          : "",
      )
      .toBe("received");
    expect(fs.existsSync(forkExitSignalFile)).toBe(false);

    const blockedWhileClosing = await page.evaluate(
      async (sourceAndTarget) => {
        const errorOf = async (operation: () => Promise<unknown>) => {
          try {
            await operation();
            return "";
          } catch (error) {
            return error instanceof Error ? error.message : String(error);
          }
        };
        return {
          sourceFork: await errorOf(() =>
            window.piDeck.chat.forkSession({
              workspaceId: sourceAndTarget.workspaceId,
              sessionFile: sourceAndTarget.sourceFile,
            }),
          ),
          targetResume: await errorOf(() =>
            window.piDeck.chat.resumeSession({
              workspaceId: sourceAndTarget.workspaceId,
              sessionFile: sourceAndTarget.targetFile,
            }),
          ),
        };
      },
      {
        workspaceId: source.workspaceId,
        sourceFile: source.sessionFile,
        targetFile: canonicalTarget,
      },
    );
    expect(blockedWhileClosing.sourceFork).toMatch(
      /active or changing session/i,
    );
    expect(blockedWhileClosing.targetResume).toMatch(
      /awaiting durable cleanup/i,
    );

    fs.writeFileSync(allowForkExitFile, "continue\n");
    const forkError = await page.evaluate(async () => {
      try {
        await (
          window as Window & {
            forkRace: Promise<unknown>;
          }
        ).forkRace;
        return "";
      } catch (error) {
        return error instanceof Error ? error.message : String(error);
      }
    });
    expect(forkError).toMatch(/failed fork cleanup is retained/i);
    await expect
      .poll(() =>
        fs.existsSync(forkExitSignalFile)
          ? fs.readFileSync(forkExitSignalFile, "utf8")
          : "",
      )
      .toContain(targetFile);
    // A target that changed after durable claiming is no safer to compensate
    // in this process: its ref and both reservations remain retained.
    const retained = await page.evaluate(
      async (sourceAndTarget) => {
        const errorOf = async (operation: () => Promise<unknown>) => {
          try {
            await operation();
            return "";
          } catch (error) {
            return error instanceof Error ? error.message : String(error);
          }
        };
        return {
          sourceResume: await errorOf(() =>
            window.piDeck.chat.resumeSession({
              workspaceId: sourceAndTarget.workspaceId,
              sessionFile: sourceAndTarget.sourceFile,
            }),
          ),
          targetResume: await errorOf(() =>
            window.piDeck.chat.resumeSession({
              workspaceId: sourceAndTarget.workspaceId,
              sessionFile: sourceAndTarget.targetFile,
            }),
          ),
        };
      },
      {
        workspaceId: source.workspaceId,
        sourceFile: source.sessionFile,
        targetFile: canonicalTarget,
      },
    );
    expect(retained.sourceResume).toMatch(/awaiting durable cleanup/i);
    expect(retained.targetResume).toMatch(/awaiting durable cleanup/i);
    const journal = fs.readFileSync(journalFile, "utf8");
    const workspaceRefs = fs.readFileSync(workspaceFile, "utf8");
    expect(journal).toContain("target");
    expect(workspaceRefs).toContain(canonicalTarget);
  } finally {
    // Always open both barriers before closing Electron so a failed assertion
    // cannot strand the fork worker or application cleanup.
    fs.mkdirSync(snapshotBarrierDir, { recursive: true });
    fs.writeFileSync(releaseSnapshotFile, "release\n");
    fs.writeFileSync(allowForkExitFile, "continue\n");
    await app.close().catch(() => undefined);
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("fork rejects a pre-existing unassigned target and cleans its worker metadata", async () => {
  const root = fs.mkdtempSync(
    path.join(os.tmpdir(), "pi-deck-e2e-fork-fault-"),
  );
  const projectCwd = path.join(root, "project");
  const agentDir = path.join(root, "agent");
  const userDataDir = path.join(root, "user-data");
  const staleTarget = path.join(
    agentDir,
    "sessions",
    "--fake-rpc--",
    "preexisting-fork-target.jsonl",
  );
  fs.mkdirSync(projectCwd, { recursive: true });
  fs.mkdirSync(path.dirname(staleTarget), { recursive: true });
  fs.writeFileSync(
    staleTarget,
    `${JSON.stringify({
      type: "session",
      version: 3,
      id: "preexisting-fork-target",
      timestamp: new Date().toISOString(),
      cwd: projectCwd,
    })}\n`,
  );
  const env = fakeRealModeEnv({
    root,
    projectCwd,
    agentDir,
    userDataDir,
    fakePiArgs: ["--fork-target", staleTarget],
  });
  const { app, page } = await launchPiDeck(env);
  try {
    await expectHealthyPreload(page);
    await sidebarNewSessionButton(page).click();
    await page.getByLabel("Prompt text").fill("faulty fork source");
    await page.getByRole("button", { name: "Send" }).click();
    await expect(
      page.getByText("Fake response to: faulty fork source"),
    ).toBeVisible({
      timeout: 20_000,
    });
    const result = await page.evaluate(async () => {
      const source = await window.piDeck.chat.getSnapshot();
      let error = "";
      try {
        await window.piDeck.chat.forkSession({
          workspaceId: source.workspaceId!,
          sessionFile: source.state.sessionFile!,
        });
      } catch (reason) {
        error = reason instanceof Error ? reason.message : String(reason);
      }
      const sessions = await window.piDeck.chat.listSessions({
        workspaceId: source.workspaceId!,
      });
      const resumed = await window.piDeck.chat.resumeSession({
        workspaceId: source.workspaceId!,
        sessionFile: source.state.sessionFile!,
      });
      return {
        error,
        sourceFile: source.state.sessionFile,
        sessionFiles: sessions.sessions.map((session) => session.sessionFile),
        resumedFile: resumed.state.sessionFile,
      };
    });
    expect(result.error).toMatch(/existed before the fork began/i);
    expect(result.sessionFiles).toContain(result.sourceFile);
    expect(result.sessionFiles).not.toContain(staleTarget);
    expect(result.resumedFile).toBe(result.sourceFile);
  } finally {
    await app.close().catch(() => undefined);
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test.describe("Unified Work", () => {
  test("Unified Work routes launch, scopes, origins, ownership, and runtimes", async () => {
    const root = fs.mkdtempSync(
      path.join(os.tmpdir(), "pi-deck-e2e-unified-work-"),
    );
    const projectCwd = path.join(root, "activity-source");
    const agentDir = path.join(root, "agent");
    const userDataDir = path.join(root, "user-data");
    fs.mkdirSync(projectCwd, { recursive: true });
    fs.mkdirSync(agentDir, { recursive: true });
    fs.mkdirSync(userDataDir, { recursive: true });
    fs.writeFileSync(
      path.join(userDataDir, "settings.json"),
      `${JSON.stringify({ maxRunningSessions: 12 })}\n`,
    );

    const { app, page } = await launchPiDeck(
      fakeRealModeEnv({ root, projectCwd, agentDir, userDataDir }),
    );
    try {
      await expectHealthyPreload(page);
      // Keep the fresh-launch contract visible before entering either chat
      // journey below: launch is All Work, not an implicit session detail.
      await expectAllWorkLaunch(page);
      const allWork = page.getByRole("button", { name: /^All Work/ });
      await expect(allWork).toHaveAttribute("aria-current", "page");
      const defaultWorkspace = await page.evaluate(async () => {
        const result = await window.piDeck.workspaces.getActive();
        const workspace =
          result.workspaces.find((candidate) => candidate.isDefault) ??
          result.activeWorkspace;
        if (workspace === undefined) {
          throw new Error("Expected a default workspace at launch.");
        }
        return { id: workspace.id, name: workspace.name };
      });
      const workspaceId = async (name: string): Promise<string> => {
        const id = await page
          .getByRole("button", { name: `Workspace: ${name}` })
          .getAttribute("data-workspace-id");
        if (id === null) throw new Error(`Missing workspace id for ${name}.`);
        return id;
      };
      const activityRow = (title: string) =>
        page.locator(".activity-inbox-row").filter({ hasText: title });

      await createWorkspaceInUi(page, "Unified A");
      const unifiedAId = await workspaceId("Unified A");
      await expectWorkRoute(page, unifiedAId);
      await expect(
        page.getByRole("heading", { name: "Unified A Work", exact: true }),
      ).toBeVisible();
      await expect(page.locator(".surface-title")).toHaveText("Unified A Work");

      await createWorkspaceInUi(page, "Unified B");
      const unifiedBId = await workspaceId("Unified B");
      await expectWorkRoute(page, unifiedBId);
      await expect(
        page.getByRole("heading", { name: "Unified B Work", exact: true }),
      ).toBeVisible();
      await expect(page.locator(".surface-title")).toHaveText("Unified B Work");

      await selectWorkspaceInUi(page, "Unified A");
      await expectWorkRoute(page, unifiedAId);
      await enterSessionDetail(page);
      const aPrompt = "Unified A active runtime";
      await page.getByLabel("Prompt text").fill(aPrompt);
      await page.getByRole("button", { name: "Send" }).click();
      await expect(
        page.getByText(`Fake response to: ${aPrompt}`, { exact: true }),
      ).toBeVisible();
      const aRuntimeId = await page.evaluate(
        async () => (await window.piDeck.chat.getSnapshot()).runtimeId,
      );

      await allWork.click();
      await expectAllWorkLaunch(page);
      await expectRuntimeIds(page, [aRuntimeId]);
      await selectWorkspaceInUi(page, "Unified B");
      await expectWorkRoute(page, unifiedBId);
      await enterSessionDetail(page);
      const bPrompt = "Unified B active runtime";
      await page.getByLabel("Prompt text").fill(bPrompt);
      await page.getByRole("button", { name: "Send" }).click();
      await expect(
        page.getByText(`Fake response to: ${bPrompt}`, { exact: true }),
      ).toBeVisible();
      const bRuntimeId = await page.evaluate(
        async () => (await window.piDeck.chat.getSnapshot()).runtimeId,
      );
      expect(bRuntimeId).not.toBe(aRuntimeId);
      await expectRuntimeIds(page, [aRuntimeId, bRuntimeId]);

      // Navigation between the global and scoped routes must retain both
      // workers; only the primary view and selected session change.
      await allWork.click();
      await expectAllWorkLaunch(page);
      await expectRuntimeIds(page, [aRuntimeId, bRuntimeId]);
      await selectWorkspaceInUi(page, "Unified A");
      await expectWorkRoute(page, unifiedAId);
      await expectRuntimeIds(page, [aRuntimeId, bRuntimeId]);
      await allWork.click();
      await expectAllWorkLaunch(page);
      await selectWorkspaceInUi(page, "Unified B");
      await expectWorkRoute(page, unifiedBId);
      await expectRuntimeIds(page, [aRuntimeId, bRuntimeId]);

      // Global creation is routed to the persisted default workspace even
      // while the current visible Work scope is B.
      await allWork.click();
      await expectAllWorkLaunch(page);
      await enterSessionDetail(page);
      const globalOwner = await page.evaluate(async () => {
        const result = await window.piDeck.workspaces.getActive();
        return result.activeWorkspace;
      });
      expect(globalOwner?.id).toBe(defaultWorkspace.id);
      expect(globalOwner?.name).toBe(defaultWorkspace.name);

      // A scoped New session follows the selected workspace instead of the
      // default/global creation rule.
      await allWork.click();
      await expectAllWorkLaunch(page);
      await selectWorkspaceInUi(page, "Unified B");
      await expectWorkRoute(page, unifiedBId);
      await enterSessionDetail(page);
      const scopedOwner = await page.evaluate(async () => {
        const result = await window.piDeck.workspaces.getActive();
        return result.activeWorkspace;
      });
      expect(scopedOwner?.id).toBe(unifiedBId);
      expect(scopedOwner?.name).toBe("Unified B");

      // Drill-in preserves the exact origin for both global and scoped Work.
      await allWork.click();
      await expectAllWorkLaunch(page);
      const globalA = activityRow(aPrompt);
      await expect(globalA).toHaveCount(1);
      await globalA.focus();
      await globalA.press("Enter");
      await expect(
        page.locator('.workspace[data-primary-view="session"]'),
      ).toBeVisible();
      await expect(page.getByTestId("session-origin-back")).toHaveAttribute(
        "aria-label",
        "Back to All Work",
      );
      await expect(
        page
          .getByLabel("Chat / Agent Timeline")
          .getByText(aPrompt, { exact: true }),
      ).toBeVisible();
      const backToAllWork = page.getByTestId("session-origin-back");
      await backToAllWork.focus();
      await page.keyboard.press("Enter");
      await expectAllWorkLaunch(page);
      await expect(globalA).toBeFocused();

      await selectWorkspaceInUi(page, "Unified A");
      await expectWorkRoute(page, unifiedAId);
      const scopedA = activityRow(aPrompt);
      await expect(scopedA).toHaveCount(1);
      await scopedA.click();
      await expect(page.getByTestId("session-origin-back")).toHaveAttribute(
        "aria-label",
        "Back to Unified A Work",
      );
      await page.getByTestId("session-origin-back").click();
      await expectWorkRoute(page, unifiedAId);

      // A targeted action in A must not appear after navigating to B.
      await allWork.click();
      await expectAllWorkLaunch(page);
      await activityRow(aPrompt).click();
      const targetedPrompt = "Only Unified A receives this follow-up";
      await page.getByLabel("Prompt text").fill(targetedPrompt);
      await page.getByRole("button", { name: "Send" }).click();
      await expect(
        page.getByText(`Fake response to: ${targetedPrompt}`, { exact: true }),
      ).toBeVisible();
      await expectRuntimeIds(page, [aRuntimeId, bRuntimeId]);

      await allWork.click();
      await expectAllWorkLaunch(page);
      await activityRow(bPrompt).click();
      const bTimeline = page.getByLabel("Chat / Agent Timeline");
      await expect(bTimeline.getByText(bPrompt, { exact: true })).toBeVisible();
      await expect(
        bTimeline.getByText(targetedPrompt, { exact: true }),
      ).toHaveCount(0);
      await expectRuntimeIds(page, [aRuntimeId, bRuntimeId]);

      // Populate enough ordinary Work rows to make the real Work viewport
      // scrollable without modifying production layout or row ordering.
      await allWork.click();
      await expectAllWorkLaunch(page);
      for (const prompt of Array.from(
        { length: 6 },
        (_, index) => `Unified Work scroll filler ${index + 1}`,
      )) {
        await enterSessionDetail(page);
        await page.getByLabel("Prompt text").fill(prompt);
        await page.getByRole("button", { name: "Send" }).click();
        await expect(
          page.getByText(`Fake response to: ${prompt}`, { exact: true }),
        ).toBeVisible();
        await allWork.click();
        await expectAllWorkLaunch(page);
      }
      const inbox = page.locator(".activity-inbox");
      const savedWorkScrollTop = await setStableScrollOffset(inbox, 300);
      const scrollTargetId = await inbox.evaluate((element) => {
        const inboxBounds = element.getBoundingClientRect();
        const target = Array.from(
          element.querySelectorAll<HTMLElement>("[data-activity-item-id]"),
        ).find((row) => {
          const bounds = row.getBoundingClientRect();
          return (
            bounds.top >= inboxBounds.top && bounds.bottom <= inboxBounds.bottom
          );
        });
        return target?.dataset.activityItemId;
      });
      if (scrollTargetId === undefined) {
        throw new Error("Missing a visible Work row after mouse scrolling.");
      }
      const scrollTarget = page.locator(
        `[data-activity-item-id=${JSON.stringify(scrollTargetId)}]`,
      );
      const scrollTargetBox = await scrollTarget.boundingBox();
      if (scrollTargetBox === null) {
        throw new Error("Scrolled Work row has no bounding box.");
      }
      await page.mouse.click(
        scrollTargetBox.x + scrollTargetBox.width / 2,
        scrollTargetBox.y + scrollTargetBox.height / 2,
      );
      await expect(
        page.locator('.workspace[data-primary-view="session"]'),
      ).toBeVisible();
      const backToScrolledWork = page.getByTestId("session-origin-back");
      await backToScrolledWork.focus();
      await page.keyboard.press("Enter");
      await expectAllWorkLaunch(page);
      await expect(scrollTarget).toBeFocused();
      await expect
        .poll(() => inbox.evaluate((element) => Math.round(element.scrollTop)))
        .toBe(savedWorkScrollTop);
    } finally {
      await app.close();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  test("Unified Work All Work counts and status motion remain consistent", async () => {
    const root = fs.mkdtempSync(
      path.join(os.tmpdir(), "pi-deck-e2e-work-count-consistency-"),
    );
    const projectCwd = path.join(root, "project");
    const agentDir = path.join(root, "agent");
    const userDataDir = path.join(root, "user-data");
    fs.mkdirSync(projectCwd, { recursive: true });
    fs.mkdirSync(agentDir, { recursive: true });
    fs.mkdirSync(userDataDir, { recursive: true });
    fs.writeFileSync(
      path.join(userDataDir, "settings.json"),
      `${JSON.stringify({ maxRunningSessions: 12, warmWorkerLimit: 0 })}\n`,
    );

    const { app, page } = await launchPiDeck({
      PI_DECK_BACKEND: "real",
      PI_DECK_PI_BINARY: createFakePiBinary(root, [
        "--stream-delay-ms",
        "120000",
        "--prompt-error-prefix",
        "count consistency failed",
      ]),
      PI_DECK_PROJECT_CWD: projectCwd,
      PI_CODING_AGENT_DIR: agentDir,
      PI_DECK_HOME: path.join(root, "pideck-home"),
      PI_DECK_USER_DATA_DIR: userDataDir,
    });
    try {
      await expectHealthyPreload(page);
      await expectAllWorkLaunch(page);
      const allWork = page
        .getByLabel("Sessions", { exact: true })
        .getByRole("button", { name: /^All Work/ });

      for (const prompt of [
        "count consistency running 1",
        "count consistency running 2",
      ]) {
        await enterSessionDetail(page);
        await page.getByLabel("Prompt text").fill(prompt);
        await page.getByRole("button", { name: "Send" }).click();
        await expect(page.getByText("Pi agent started")).toBeVisible();
        await allWork.click();
        await expectAllWorkLaunch(page);
      }

      for (const prompt of [
        "count consistency failed 1",
        "count consistency failed 2",
        "count consistency failed 3",
        "count consistency failed 4",
      ]) {
        await enterSessionDetail(page);
        await page.getByLabel("Prompt text").fill(prompt);
        await page.getByRole("button", { name: "Send" }).click();
        await expect(
          page.locator('[role="alert"]').filter({
            hasText: "Usage limit reached for fake provider.",
          }),
        ).toBeVisible();
        await allWork.click();
        await expectAllWorkLaunch(page);
      }

      const route = page.locator(
        '.workspace[data-primary-view="work"][data-work-scope="all"]',
      );
      const filters = route.getByRole("group", {
        name: "Filter Work by status",
      });

      await expect(
        allWork.locator(".activity-inbox-badge [aria-hidden]"),
      ).toHaveText("6");
      await expect(allWork).toHaveAccessibleName(
        /All Work\s+6 total work items/,
      );
      await expect(route.locator('option[value="all"]')).toHaveText(
        "All Work (6)",
      );
      await expect(
        filters.getByRole("button", { name: /^All\s+6$/ }),
      ).toBeVisible();
      await expect(
        filters.getByRole("button", { name: /^Failed\s+4$/ }),
      ).toBeVisible();
      await expect(
        filters.getByRole("button", { name: /^In progress\s+2$/ }),
      ).toBeVisible();
      await expect(route.locator(".activity-inbox-row")).toHaveCount(6);
      await expect(route.locator(".activity-inbox-row--failed")).toHaveCount(4);
      await expect(
        route.locator(".activity-inbox-row--inProgress"),
      ).toHaveCount(2);

      const activeStatusIcon = route
        .getByRole("button", {
          name: /^In progress: count consistency running 1,/,
        })
        .locator(".activity-inbox-status-icon--active");
      const staticStatusIcon = route
        .getByRole("button", {
          name: /^Failed: count consistency failed 1,/,
        })
        .locator(".activity-inbox-status svg");
      const inProgressHeadingIcon = route
        .getByRole("heading", { name: /^In progress\s+2$/ })
        .locator("svg");

      // These inspect the built renderer's computed styles, rather than
      // coupling the test to stylesheet source or animation frame timing.
      // Force the positive case so host accessibility settings cannot make
      // this assertion environment-dependent.
      await page.emulateMedia({ reducedMotion: "no-preference" });
      await expect(activeStatusIcon).toHaveCSS(
        "animation-name",
        "ui-control-spin",
      );
      await expect(activeStatusIcon).toHaveCSS("animation-duration", "1.2s");
      await expect(activeStatusIcon).toHaveCSS(
        "animation-iteration-count",
        "infinite",
      );
      await expect(staticStatusIcon).toHaveCSS("animation-name", "none");
      await expect(inProgressHeadingIcon).toHaveCSS("animation-name", "none");

      await page.emulateMedia({ reducedMotion: "reduce" });
      await expect(activeStatusIcon).toHaveCSS("animation-name", "none");
    } finally {
      await app.close();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  test("Unified Work search composes with scope and status while retaining keyboard Back state", async () => {
    const root = fs.mkdtempSync(
      path.join(os.tmpdir(), "pi-deck-e2e-work-search-"),
    );
    const projectCwd = path.join(root, "project");
    const agentDir = path.join(root, "agent");
    fs.mkdirSync(projectCwd, { recursive: true });
    fs.mkdirSync(agentDir, { recursive: true });

    const env = fakeRealModeEnv({
      root,
      projectCwd,
      agentDir,
      fakePiArgs: ["--stream-delay-ms", "80"],
    });
    let launched = await launchPiDeck(env);
    let app = launched.app;
    let page = launched.page;
    try {
      await expectHealthyPreload(page);
      await expectAllWorkLaunch(page);
      await createWorkspaceInUi(page, "Search Atlas");
      const atlasId = await page
        .getByRole("button", { name: "Workspace: Search Atlas" })
        .getAttribute("data-workspace-id");
      if (atlasId === null) throw new Error("Missing Search Atlas workspace.");
      const atlasTitle = "Search normalization Atlas task";
      await enterSessionDetail(page);
      await page.getByLabel("Prompt text").fill(atlasTitle);
      await page.getByRole("button", { name: "Send" }).click();
      await page.getByRole("button", { name: /^All Work/ }).click();
      await expectAllWorkLaunch(page);
      await expect(
        page.locator(".activity-inbox-row--completed", { hasText: atlasTitle }),
      ).toHaveCount(1, { timeout: 10_000 });

      await createWorkspaceInUi(page, "Search Borealis");
      const borealisTitle = "Search normalization Borealis task";
      await enterSessionDetail(page);
      await page.getByLabel("Prompt text").fill(borealisTitle);
      await page.getByRole("button", { name: "Send" }).click();
      await page.getByRole("button", { name: /^All Work/ }).click();
      await expectAllWorkLaunch(page);
      await expect(
        page.locator(".activity-inbox-row--completed", {
          hasText: borealisTitle,
        }),
      ).toHaveCount(1, { timeout: 10_000 });

      const search = page.getByRole("searchbox", { name: "Search Work" });
      await expect(search).toHaveAttribute("type", "search");
      // Workspace-name search finds a cross-workspace row without relying on
      // any transcript or row-detail content.
      await search.fill("  search\tATLAS ");
      await expect(
        page.locator(".activity-inbox-row", { hasText: atlasTitle }),
      ).toHaveCount(1);
      await expect(
        page.locator(".activity-inbox-row", { hasText: borealisTitle }),
      ).toHaveCount(0);

      // A title query is equally available from All Work.
      await search.fill("borealis task");
      await expect(
        page.locator(".activity-inbox-row", { hasText: borealisTitle }),
      ).toHaveCount(1);

      // Scope owns an independent transient query. Complete is selected before
      // drill-in, then both status and query survive keyboard open and Back.
      await page.getByLabel("Current Work scope").selectOption(atlasId);
      await expectWorkRoute(page, atlasId);
      await expect(search).toHaveValue("");
      await page.getByLabel("Current Work scope").selectOption("all");
      await expectAllWorkLaunch(page);
      await expect(search).toHaveValue("borealis task");
      await page.getByLabel("Current Work scope").selectOption(atlasId);
      await expectWorkRoute(page, atlasId);
      await expect(search).toHaveValue("");
      const completed = page
        .getByRole("group", { name: "Filter Work by status" })
        .getByRole("button", { name: /^Completed/ });
      await completed.click();
      await search.fill("ATLAS TASK");
      const atlasRow = page
        .locator(".activity-inbox-row--completed")
        .filter({ hasText: atlasTitle });
      await expect(atlasRow).toHaveCount(1);
      await atlasRow.focus();
      await page.keyboard.press("Enter");
      await expect(
        page.locator('.workspace[data-primary-view="session"]'),
      ).toBeVisible();
      await page.getByTestId("session-origin-back").click();
      await expectWorkRoute(page, atlasId);
      await expect(search).toHaveValue("ATLAS TASK");
      await expect(completed).toHaveAttribute("aria-pressed", "true");
      await expect(atlasRow).toBeFocused();

      await search.fill("no such Work item");
      await expect(page.locator(".activity-inbox-empty")).toContainText(
        "No search matches",
      );
      await expect(
        page.getByRole("button", { name: "Clear search" }),
      ).toBeVisible();
      await page.getByRole("button", { name: "Clear search" }).click();
      await expect(search).toHaveValue("");
      await expect(search).toBeFocused();
      await expect(atlasRow).toHaveCount(1);

      // The labeled control stays keyboard-focusable and visible at a narrow
      // viewport in either system color scheme.
      await page.setViewportSize({ width: 500, height: 640 });
      await page.emulateMedia({ colorScheme: "dark" });
      await search.focus();
      await expect(search).toBeFocused();
      await expect(search).toHaveCSS("outline-style", "solid");
      await expect(search).toBeVisible();
      await page.emulateMedia({ colorScheme: "light" });
      await expect(search).toBeVisible();

      // Search is intentionally renderer-lifetime state rather than persisted
      // workspace/session metadata, so a relaunch starts with an empty query.
      await search.fill("transient relaunch query");
      await app.close();
      launched = await launchPiDeck(env);
      app = launched.app;
      page = launched.page;
      await expectHealthyPreload(page);
      await expectAllWorkLaunch(page);
      await expect(
        page.getByRole("searchbox", { name: "Search Work" }),
      ).toHaveValue("");
    } finally {
      await app.close().catch(() => undefined);
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  test("Unified Work keeps in-progress card order stable during runtime updates", async () => {
    const root = fs.mkdtempSync(
      path.join(os.tmpdir(), "pi-deck-e2e-work-stable-order-"),
    );
    const projectCwd = path.join(root, "project");
    const agentDir = path.join(root, "agent");
    const userDataDir = path.join(root, "user-data");
    fs.mkdirSync(projectCwd, { recursive: true });
    fs.mkdirSync(agentDir, { recursive: true });
    fs.mkdirSync(userDataDir, { recursive: true });
    fs.writeFileSync(
      path.join(userDataDir, "settings.json"),
      `${JSON.stringify({ maxRunningSessions: 12 })}\n`,
    );

    const { app, page } = await launchPiDeck(
      fakeRealModeEnv({
        root,
        projectCwd,
        agentDir,
        userDataDir,
        fakePiArgs: ["--stream-delay-ms", "8000", "--drop-completion-events"],
      }),
    );
    try {
      await expectHealthyPreload(page);
      await expectAllWorkLaunch(page);
      await createWorkspaceInUi(page, "Stable order workspace");
      const workspaceId = await page
        .getByRole("button", { name: "Workspace: Stable order workspace" })
        .getAttribute("data-workspace-id");
      if (workspaceId === null) {
        throw new Error("Missing stable-order workspace id.");
      }

      const marker = "Stable order active";
      const alphaPrompt = `${marker} alpha`;
      const betaPrompt = `${marker} beta`;
      const visibleStableOrderTitles = () =>
        page
          .locator(".activity-inbox-row-title")
          .evaluateAll(
            (nodes, markerText) =>
              nodes
                .map((node) => node.textContent?.trim() ?? "")
                .filter((title) => title.includes(markerText)),
            marker,
          );
      const rowUpdatedAtMs = (title: string) =>
        page
          .locator(".activity-inbox-row", { hasText: title })
          .locator("time")
          .evaluate((time) => Date.parse(time.dateTime));

      await enterSessionDetail(page);
      await page.getByLabel("Prompt text").fill(alphaPrompt);
      await page.getByRole("button", { name: "Send" }).click();
      await page.waitForTimeout(1000);
      await page.getByRole("button", { name: /^All Work/ }).click();
      await expectAllWorkLaunch(page);

      await selectWorkspaceInUi(page, "Stable order workspace");
      await expectWorkRoute(page, workspaceId);
      await enterSessionDetail(page);
      await page.getByLabel("Prompt text").fill(betaPrompt);
      await page.getByRole("button", { name: "Send" }).click();

      await page.getByRole("button", { name: /^All Work/ }).click();
      await expectAllWorkLaunch(page);
      await expect(
        page.locator(".activity-inbox-row--inProgress", {
          hasText: alphaPrompt,
        }),
      ).toHaveCount(1);
      await expect(
        page.locator(".activity-inbox-row--inProgress", {
          hasText: betaPrompt,
        }),
      ).toHaveCount(1);
      const initialOrder = [betaPrompt, alphaPrompt];
      await expect.poll(visibleStableOrderTitles).toEqual(initialOrder);

      // Let alpha receive a normal runtime message_update after beta has
      // entered In progress, but before beta's first stream chunk. The row's
      // recency metadata should change without becoming a live layout key.
      await expect
        .poll(
          async () =>
            (await rowUpdatedAtMs(alphaPrompt)) >
            (await rowUpdatedAtMs(betaPrompt)),
        )
        .toBe(true);
      await expect.poll(visibleStableOrderTitles).toEqual(initialOrder);

      await selectWorkspaceInUi(page, "Stable order workspace");
      await expectWorkRoute(page, workspaceId);
      await expect.poll(visibleStableOrderTitles).toEqual(initialOrder);
    } finally {
      await app.close();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  test("Unified Work orders Completed as a completion-time follow-up queue", async () => {
    const root = fs.mkdtempSync(
      path.join(os.tmpdir(), "pi-deck-e2e-work-completed-queue-"),
    );
    const projectCwd = path.join(root, "project");
    const agentDir = path.join(root, "agent");
    const userDataDir = path.join(root, "user-data");
    fs.mkdirSync(projectCwd, { recursive: true });
    fs.mkdirSync(agentDir, { recursive: true });
    fs.mkdirSync(userDataDir, { recursive: true });
    fs.writeFileSync(
      path.join(userDataDir, "settings.json"),
      `${JSON.stringify({ maxRunningSessions: 12 })}\n`,
    );

    const { app, page } = await launchPiDeck(
      fakeRealModeEnv({
        root,
        projectCwd,
        agentDir,
        userDataDir,
        fakePiArgs: ["--stream-delay-ms", "800"],
      }),
    );
    try {
      await expectHealthyPreload(page);
      await expectAllWorkLaunch(page);

      const marker = `Completed queue ${Date.now()}`;
      const alphaPrompt = `${marker} alpha`;
      const betaPrompt = `${marker} beta`;
      const alphaFollowUp = `${marker} alpha follow-up`;
      const allWork = page.getByRole("button", { name: /^All Work/ });
      const completedRow = (title: string) =>
        page
          .locator(".activity-inbox-row--completed")
          .filter({ hasText: title });
      const inProgressRow = (title: string) =>
        page
          .locator(".activity-inbox-row--inProgress")
          .filter({ hasText: title });
      const completedQueueTitles = () =>
        page
          .locator(".activity-inbox-row--completed .activity-inbox-row-title")
          .evaluateAll(
            (nodes, markerText) =>
              nodes
                .map((node) => node.textContent?.trim() ?? "")
                .filter((title) => title.includes(markerText)),
            marker,
          );
      const completedDateTime = async (title: string): Promise<number> => {
        const dateTime = await completedRow(title)
          .locator("time")
          .getAttribute("datetime");
        if (dateTime === null) throw new Error(`Missing time for ${title}.`);
        return Date.parse(dateTime);
      };

      await enterSessionDetail(page);
      await page.getByLabel("Prompt text").fill(alphaPrompt);
      await page.getByRole("button", { name: "Send" }).click();
      await expect(page.getByRole("button", { name: "Abort" })).toBeVisible();

      await allWork.click();
      await expectAllWorkLaunch(page);
      await enterSessionDetail(page);
      await page.getByLabel("Prompt text").fill(betaPrompt);
      await page.getByRole("button", { name: "Send" }).click();

      await allWork.click();
      await expectAllWorkLaunch(page);
      await expect(completedRow(alphaPrompt)).toHaveCount(1, {
        timeout: 10_000,
      });
      await expect(completedRow(betaPrompt)).toHaveCount(1, {
        timeout: 10_000,
      });
      await expect
        .poll(completedQueueTitles)
        .toEqual([alphaPrompt, betaPrompt]);
      await expect(completedRow(alphaPrompt)).toHaveAttribute(
        "aria-label",
        /Completed .+ View result\./,
      );
      const alphaCompletedAt = await completedDateTime(alphaPrompt);
      const betaCompletedAt = await completedDateTime(betaPrompt);
      expect(alphaCompletedAt).toBeLessThanOrEqual(betaCompletedAt);

      // Opening a completed result for review must not mutate its queue slot.
      await completedRow(betaPrompt).click();
      await expect(
        page.locator('.workspace[data-primary-view="session"]'),
      ).toBeVisible();
      await page.getByTestId("session-origin-back").click();
      await expectAllWorkLaunch(page);
      await expect
        .poll(completedQueueTitles)
        .toEqual([alphaPrompt, betaPrompt]);

      // Sending a follow-up removes alpha from Completed, then its new terminal
      // event gives it a fresh queue position behind beta.
      await completedRow(alphaPrompt).click();
      await page.getByLabel("Prompt text").fill(alphaFollowUp);
      await page.getByRole("button", { name: "Send" }).click();
      await allWork.click();
      await expectAllWorkLaunch(page);
      await expect(completedRow(alphaPrompt)).toHaveCount(0);
      await expect(inProgressRow(alphaPrompt)).toHaveCount(1);
      await expect(completedRow(betaPrompt)).toHaveCount(1);
      await expect(completedRow(alphaPrompt)).toHaveCount(1, {
        timeout: 10_000,
      });
      await expect
        .poll(completedQueueTitles)
        .toEqual([betaPrompt, alphaPrompt]);
      expect(await completedDateTime(alphaPrompt)).toBeGreaterThan(
        betaCompletedAt,
      );
    } finally {
      await app.close();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  test("Unified Work preserves Completed saved sessions across app relaunch", async () => {
    const root = fs.mkdtempSync(
      path.join(os.tmpdir(), "pi-deck-e2e-work-completed-relaunch-"),
    );
    const projectCwd = path.join(root, "project");
    const agentDir = path.join(root, "agent");
    const userDataDir = path.join(root, "user-data");
    fs.mkdirSync(projectCwd, { recursive: true });
    fs.mkdirSync(agentDir, { recursive: true });
    fs.mkdirSync(userDataDir, { recursive: true });

    const env = fakeRealModeEnv({
      root,
      projectCwd,
      agentDir,
      userDataDir,
      fakePiArgs: ["--stream-delay-ms", "80"],
    });
    let launched = await launchPiDeck(env);
    let app = launched.app;
    let page = launched.page;
    const marker = `Durable completed relaunch ${Date.now()}`;
    const alphaPrompt = `${marker} alpha`;
    const betaPrompt = `${marker} beta`;
    const prompts = [alphaPrompt, betaPrompt];
    const completedRow = (title: string) =>
      page.locator(".activity-inbox-row--completed").filter({ hasText: title });
    const completedQueueTitles = () =>
      page
        .locator(".activity-inbox-row--completed .activity-inbox-row-title")
        .evaluateAll(
          (nodes, markerText) =>
            nodes
              .map((node) => node.textContent?.trim() ?? "")
              .filter((title) => title.includes(markerText)),
          marker,
        );
    const completedDateTime = async (title: string): Promise<number> => {
      const dateTime = await completedRow(title)
        .locator("time")
        .getAttribute("datetime");
      if (dateTime === null)
        throw new Error(`Missing completed row timestamp for ${title}.`);
      return Date.parse(dateTime);
    };
    const persistedAssistantCreatedAts = (): Record<string, number> => {
      const sessionRoot = path.join(agentDir, "sessions", "--fake-rpc--");
      const files = fs
        .readdirSync(sessionRoot)
        .filter((name) => name.endsWith(".jsonl"))
        .map((name) => path.join(sessionRoot, name));
      expect(files).toHaveLength(2);
      return Object.fromEntries(
        files.map((file) => {
          let title: string | undefined;
          let assistantCreatedAt: number | undefined;
          for (const line of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
            if (line.trim().length === 0) continue;
            const record = JSON.parse(line) as {
              message?: {
                role?: string;
                content?: unknown;
                createdAt?: number;
              };
            };
            if (
              record.message?.role === "user" &&
              typeof record.message.content === "string"
            ) {
              title = record.message.content;
            }
            if (
              record.message?.role === "assistant" &&
              typeof record.message.createdAt === "number"
            ) {
              assistantCreatedAt = record.message.createdAt;
            }
          }
          if (title === undefined || assistantCreatedAt === undefined) {
            throw new Error(`Missing durable completion metadata in ${file}.`);
          }
          return [title, assistantCreatedAt];
        }),
      );
    };

    try {
      await expectHealthyPreload(page);
      await expectAllWorkLaunch(page);
      for (const prompt of prompts) {
        await enterSessionDetail(page);
        await page.getByLabel("Prompt text").fill(prompt);
        await page.getByRole("button", { name: "Send" }).click();
        await page.getByRole("button", { name: /^All Work/ }).click();
        await expectAllWorkLaunch(page);
        await expect(completedRow(prompt)).toHaveCount(1, { timeout: 10_000 });
      }
      await expect.poll(completedQueueTitles).toEqual(prompts);
      const durableCompletedAts = persistedAssistantCreatedAts();
      for (const prompt of prompts) {
        expect(
          Math.abs(
            (await completedDateTime(prompt)) - durableCompletedAts[prompt]!,
          ),
        ).toBeLessThan(5_000);
      }
      expect(durableCompletedAts[alphaPrompt]!).toBeLessThanOrEqual(
        durableCompletedAts[betaPrompt]!,
      );

      await app.close();
      launched = await launchPiDeck(env);
      app = launched.app;
      page = launched.page;
      await expectHealthyPreload(page);
      await expectAllWorkLaunch(page);
      for (const prompt of prompts) {
        await expect(completedRow(prompt)).toHaveCount(1, { timeout: 10_000 });
        expect(await completedDateTime(prompt)).toBe(
          durableCompletedAts[prompt],
        );
      }
      await expect.poll(completedQueueTitles).toEqual(prompts);

      await completedRow(betaPrompt).click();
      await expect(
        page.locator('.workspace[data-primary-view="session"]'),
      ).toBeVisible();
      await page.getByTestId("session-origin-back").click();
      await expectAllWorkLaunch(page);
      await expect.poll(completedQueueTitles).toEqual(prompts);
      for (const prompt of prompts) {
        await expect(completedRow(prompt)).toHaveCount(1);
        expect(await completedDateTime(prompt)).toBe(
          durableCompletedAts[prompt],
        );
      }
    } finally {
      await app.close().catch(() => undefined);
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  test("Unified Work shows Queued work and omits idle saved sessions from Work", async () => {
    const root = fs.mkdtempSync(
      path.join(os.tmpdir(), "pi-deck-e2e-work-queued-taxonomy-"),
    );
    const projectCwd = path.join(root, "project");
    const agentDir = path.join(root, "agent");
    const idleSessionFile = path.join(
      agentDir,
      "sessions",
      "--work-taxonomy--",
      "idle-saved-session.jsonl",
    );
    fs.mkdirSync(projectCwd, { recursive: true });
    fs.mkdirSync(agentDir, { recursive: true });
    writePiSessionFixture({
      sessionFile: idleSessionFile,
      sessionId: "idle-saved-session",
      projectCwd,
    });

    const { app, page } = await launchPiDeck(
      fakeRealModeEnv({
        root,
        projectCwd,
        agentDir,
        fakePiArgs: ["--stream-delay-ms", "20000"],
      }),
    );
    try {
      await expectHealthyPreload(page);
      await expectAllWorkLaunch(page);
      await page.evaluate(async (sessionFile) => {
        const active = await window.piDeck.workspaces.getActive();
        const workspace = active.activeWorkspace;
        if (workspace === undefined) {
          throw new Error("Expected an active workspace for taxonomy test.");
        }
        await window.piDeck.workspaces.addSession({
          workspaceId: workspace.id,
          sessionFile,
        });
      }, fs.realpathSync(idleSessionFile));
      await page.getByLabel("Refresh sessions").click();
      const inbox = page.locator(".activity-inbox");
      const statusFilters = inbox.getByRole("group", {
        name: "Filter Work by status",
      });

      await expect(
        page.getByRole("button", { name: "Session: idle-saved-session" }),
      ).toBeVisible();
      await expect(
        inbox.locator(".activity-inbox-row", {
          hasText: "idle-saved-session",
        }),
      ).toHaveCount(0);
      await expect(
        statusFilters.getByRole("button", { name: /^Queued/ }),
      ).toBeVisible();
      await expect(
        statusFilters.getByRole("button", { name: /^Pending/ }),
      ).toHaveCount(0);
      await expect(
        statusFilters.getByRole("button", { name: /^Idle/ }),
      ).toHaveCount(0);

      const queuedPrompt = "Work taxonomy queued parent";
      await enterSessionDetail(page);
      await page.getByLabel("Prompt text").fill(queuedPrompt);
      await page.getByRole("button", { name: "Send" }).click();
      await expect(
        page.getByRole("button", { name: "Follow-up" }),
      ).toBeVisible();
      await page
        .getByLabel("Prompt text")
        .fill("Run this after the current turn");
      await page.getByRole("button", { name: "Follow-up" }).click();
      await expect(
        page.getByText("Follow-up queued in Pi after current work."),
      ).toBeVisible();

      await page.getByRole("button", { name: /^All Work/ }).click();
      await expectAllWorkLaunch(page);
      const queuedRow = page
        .locator(".activity-inbox-row--queued")
        .filter({ hasText: queuedPrompt });
      await expect(queuedRow).toHaveCount(1);
      await expect(queuedRow).toContainText("Queued");
      await expect(queuedRow).toContainText("1 follow-up queued");
      await expect(queuedRow).toContainText("View queued work");
      await expect(
        inbox.locator(".activity-inbox-row", {
          hasText: "idle-saved-session",
        }),
      ).toHaveCount(0);
    } finally {
      await app.close();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  test("Unified Work retains scoped status filters through Session and Back", async () => {
    const root = fs.mkdtempSync(
      path.join(os.tmpdir(), "pi-deck-e2e-work-filter-state-"),
    );
    const projectCwd = path.join(root, "project");
    const agentDir = path.join(root, "agent");
    const userDataDir = path.join(root, "user-data");
    fs.mkdirSync(projectCwd, { recursive: true });
    fs.mkdirSync(agentDir, { recursive: true });
    fs.mkdirSync(userDataDir, { recursive: true });
    fs.writeFileSync(
      path.join(userDataDir, "settings.json"),
      `${JSON.stringify({ maxRunningSessions: 12 })}\n`,
    );
    const { app, page } = await launchPiDeck(
      fakeRealModeEnv({
        root,
        projectCwd,
        agentDir,
        userDataDir,
        fakePiArgs: [
          "--prompt-scenario",
          "tool-error-extension-ui",
          "--extension-ui-auto-complete-timeout-ms",
          "120000",
        ],
      }),
    );
    try {
      await expectHealthyPreload(page);
      await expectAllWorkLaunch(page);
      await createWorkspaceInUi(page, "Filter state workspace");
      const workspaceId = await page
        .getByRole("button", { name: "Workspace: Filter state workspace" })
        .getAttribute("data-workspace-id");
      if (workspaceId === null) throw new Error("Missing filter workspace id.");

      await enterSessionDetail(page);
      const prompt = "filter state extension request";
      await page.getByLabel("Prompt text").fill(prompt);
      await page.getByRole("button", { name: "Send" }).click();
      await expect(
        page.getByText("Fake confirm", { exact: true }),
      ).toBeVisible();
      await expect(
        page
          .locator(".agent-activity-group")
          .first()
          .locator(":scope > summary"),
      ).toContainText("failed");
      await expect(
        page
          .getByRole("button", { name: `Session: ${prompt}` })
          .getByRole("img", { name: "Needs input" }),
      ).toBeVisible();

      // The failed tool remains in detail, but only the pending extension
      // request places this row in Needs attention.
      // All Work retains its Needs attention filter and restores the opened row.
      await page.getByRole("button", { name: /^All Work/ }).click();
      await expectAllWorkLaunch(page);
      const allNeedsAttention = page
        .getByRole("group", { name: "Filter Work by status" })
        .getByRole("button", { name: /^Needs attention/ });
      await allNeedsAttention.click();
      await expect(allNeedsAttention).toHaveAttribute("aria-pressed", "true");
      const allRow = page
        .locator(".activity-inbox-row")
        .filter({ hasText: prompt });
      await expect(allRow).toHaveCount(1);
      await allRow.click();
      await page.getByTestId("session-origin-back").click();
      await expectAllWorkLaunch(page);
      await expect(allNeedsAttention).toHaveAttribute("aria-pressed", "true");
      await expect(allRow).toBeFocused();

      // The workspace keeps an independent filter. Resolving the row changes
      // its category; Back retains Needs attention and falls back to the title.
      await selectWorkspaceInUi(page, "Filter state workspace");
      await expectWorkRoute(page, workspaceId);
      const workspaceRoute = page.locator(
        '.workspace[data-primary-view="work"]',
      );
      const workspaceInbox = workspaceRoute.locator(".activity-inbox");
      const workspaceNeedsAttention = workspaceInbox
        .getByRole("group", { name: "Filter Work by status" })
        .getByRole("button", { name: /^Needs attention/ });
      await expect(workspaceNeedsAttention).toHaveAttribute(
        "aria-pressed",
        "false",
      );

      // Keep enough matching rows in this scoped filter for a real, meaningful
      // mouse scroll before the opened row disappears from it.
      for (const filler of Array.from({ length: 8 }, (_, index) => index + 1)) {
        await enterSessionDetail(page);
        await page
          .getByLabel("Prompt text")
          .fill(`filter state scroll filler ${filler}`);
        await page.getByRole("button", { name: "Send" }).click();
        await expect(
          page.getByText("Fake confirm", { exact: true }),
        ).toBeVisible();
        await page.getByTestId("session-origin-back").click();
        await expectWorkRoute(page, workspaceId);
      }

      await workspaceNeedsAttention.click();
      await expect(workspaceNeedsAttention).toHaveAttribute(
        "aria-pressed",
        "true",
      );
      const workspaceRow = workspaceInbox
        .locator(".activity-inbox-row")
        .filter({ hasText: prompt });
      await expect(workspaceRow).toHaveCount(1);
      await expect(workspaceRow).toHaveClass(
        /activity-inbox-row--needsAttention/,
      );
      const activityItemId = await workspaceRow.getAttribute(
        "data-activity-item-id",
      );
      if (activityItemId === null) {
        throw new Error("Missing stable activity item identity.");
      }
      const savedFilteredScrollTop = await setStableScrollOffset(
        workspaceInbox,
        400,
      );
      await workspaceRow.click();
      await page.getByRole("button", { name: "Confirm", exact: true }).click();
      await expect(
        page.getByText("Extension UI response delivered to Pi."),
      ).toBeVisible();
      await expect(
        page.getByText(`Fake response to: ${prompt}`, { exact: true }),
      ).toBeVisible();
      const completedSessionActions = page.getByRole("button", {
        name: "Session actions for filter state extension request",
      });
      await completedSessionActions.click();
      const completedActionsMenu = page.getByRole("menu", {
        name: "Session actions for filter state extension request",
      });
      await expect(
        completedActionsMenu.getByRole("menuitem", { name: "Archive session" }),
      ).toBeEnabled();
      await page.keyboard.press("Escape");
      await page.getByTestId("session-origin-back").click();
      await expectWorkRoute(page, workspaceId);
      await expect(workspaceNeedsAttention).toHaveAttribute(
        "aria-pressed",
        "true",
      );
      await expect(workspaceRow).toHaveCount(0);
      const workspaceHeading = workspaceInbox.locator("#activity-inbox-title");
      await expect(workspaceHeading).toBeFocused();
      await expect
        .poll(() =>
          workspaceInbox.evaluate((element) => Math.round(element.scrollTop)),
        )
        .toBe(0);
      await expect
        .poll(() =>
          workspaceInbox.evaluate((inbox) => {
            const heading = inbox.querySelector("#activity-inbox-title");
            if (heading === null) return false;
            const inboxBounds = inbox.getBoundingClientRect();
            const headingBounds = heading.getBoundingClientRect();
            return (
              headingBounds.top >= inboxBounds.top &&
              headingBounds.bottom <= inboxBounds.bottom
            );
          }),
        )
        .toBe(true);

      const workspaceCompleted = workspaceInbox
        .getByRole("group", { name: "Filter Work by status" })
        .getByRole("button", { name: /^Completed/ });
      await workspaceCompleted.click();
      await expect(workspaceCompleted).toHaveAttribute("aria-pressed", "true");
      const completedRow = page.locator(
        `[data-activity-item-id=${JSON.stringify(activityItemId)}]`,
      );
      await expect(completedRow).toHaveCount(1);
      await expect(
        completedRow.locator(".activity-inbox-row-title"),
      ).toHaveText(prompt);
      await expect(completedRow).toHaveClass(/activity-inbox-row--completed/);
    } finally {
      await app.close();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  test("Unified Work keeps private task status out of Work while workflows coexist", async () => {
    const root = fs.mkdtempSync(
      path.join(os.tmpdir(), "pi-deck-e2e-unified-work-private-"),
    );
    const { app, page } = await launchPiDeck({
      PI_DECK_BACKEND: "fake",
      PI_DECK_FAKE_DELEGATE_SCENARIO: "1",
      PI_DECK_HOME: path.join(root, "pideck-home"),
      PI_DECK_USER_DATA_DIR: path.join(root, "user-data"),
    });
    try {
      await expectHealthyPreload(page);
      await expectAllWorkLaunch(page);
      await enterSessionDetail(page);
      const multitaskControl = page.locator(".multitask-control");
      await expect(multitaskControl).toHaveText("Parallel: Off");
      await multitaskControl.click();
      await selectPromptDestinationInUi(page, "parent");
      const privatePrompt = "Unified Work private task parent";
      await page.getByLabel("Prompt text").fill(privatePrompt);
      await page.getByRole("button", { name: "Send" }).click();
      const taskPanel = page.getByRole("region", {
        name: "Parallel task sessions",
      });
      await expect(
        taskPanel.locator('[data-lifecycle="completed"]'),
      ).toBeVisible();
      await expect(
        page.getByLabel("Sessions").locator(".session-item", {
          hasText: "Fake delegated task",
        }),
      ).toHaveCount(0);

      await page.getByRole("button", { name: "Agent Workflows" }).click();
      await expect(
        page.locator('.workspace[data-primary-view="workflow"]'),
      ).toBeVisible();
      await page.getByRole("button", { name: /^All Work/ }).click();
      await expectAllWorkLaunch(page);
      await expect(
        page
          .locator(".activity-inbox-row")
          .filter({ hasText: "Fake delegated task" }),
      ).toHaveCount(0);
      const parentRow = page
        .locator(".activity-inbox-row")
        .filter({ hasText: privatePrompt });
      await expect(parentRow).toHaveCount(1);
      await parentRow.click();
      await expect(
        page.locator('.workspace[data-primary-view="session"]'),
      ).toBeVisible();
      await expect(
        page.getByLabel("Chat / Agent Timeline").getByText(privatePrompt, {
          exact: true,
        }),
      ).toBeVisible();
    } finally {
      await app.close();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});

/** Deterministic fake-RPC coverage of the production task-session route. */
test.describe("task-session routing acceptance", () => {
  test("projects two live private-worker telemetry transitions before completion", async () => {
    const root = fs.mkdtempSync(
      path.join(os.tmpdir(), "pi-deck-task-telemetry-"),
    );
    const projectCwd = path.join(root, "project");
    const agentDir = path.join(root, "agent");
    const userDataDir = path.join(root, "user-data");
    const fixture = path.join(root, "telemetry-plan.json");
    for (const directory of [projectCwd, agentDir, userDataDir])
      fs.mkdirSync(directory, { recursive: true });
    fs.writeFileSync(
      path.join(userDataDir, "settings.json"),
      JSON.stringify({ maxRunningSessions: 4 }),
    );
    fs.writeFileSync(
      fixture,
      JSON.stringify({ tasks: [{ name: "Observe private worker progress" }] }),
    );
    const fakePiBinary = createFakePiBinary(root, [
      "--prompt-scenario",
      "routing",
      "--task-routing-fixture",
      fixture,
      "--task-session-progress-fixture",
      "--include-usage",
      "--stream-delay-ms",
      "150",
    ]);
    const { app, page } = await launchPiDeck({
      PI_DECK_BACKEND: "real",
      PI_DECK_PI_BINARY: fakePiBinary,
      PI_DECK_PROJECT_CWD: projectCwd,
      PI_CODING_AGENT_DIR: agentDir,
      PI_DECK_HOME: path.join(root, "pideck-home"),
      PI_DECK_USER_DATA_DIR: userDataDir,
      NODE_ENV: "test",
      PI_DECK_E2E_TASK_SESSION_ACCEPTANCE: "1",
      PI_DECK_TEST_TASK_ROUTING_FIXTURE: fixture,
    });
    try {
      await expectHealthyPreload(page);
      await enterSessionDetail(page);
      await page
        .getByRole("button", { name: "Parallel multitasking: Off" })
        .click();
      await page.evaluate(() => {
        const w = window as typeof window & {
          __telemetryStates?: Array<{
            tasks: Array<{
              lifecycle: string;
              phase?: string;
              modelCallCount?: number;
              totalTokens?: number;
              latestActivity?: string;
            }>;
          }>;
          __stopTelemetryStates?: () => void;
        };
        w.__stopTelemetryStates?.();
        w.__telemetryStates = [];
        w.__stopTelemetryStates = window.piDeck.multitask.onState((state) =>
          w.__telemetryStates?.push(state),
        );
      });
      await page
        .getByLabel("Prompt text")
        .fill("Plan a task with observable private worker progress.");
      await page.getByRole("button", { name: "Send" }).click();
      const panel = page.getByRole("region", {
        name: "Parallel task sessions",
      });
      const row = panel.getByRole("listitem").first();
      await expect(row).toContainText("1 model call");
      await expect(row).not.toContainText(
        "private tool output never forwarded",
      );
      await expect(row).toContainText("115 tokens");
      await expect(row.locator("[data-lifecycle='completed']")).toBeVisible();
      expect(
        await page.evaluate(() =>
          JSON.stringify(
            (
              window as typeof window & {
                __telemetryStates?: unknown[];
              }
            ).__telemetryStates ?? [],
          ).includes("private tool output never forwarded"),
        ),
      ).toBe(false);
      await expect
        .poll(() =>
          page.evaluate(() => {
            const states =
              (
                window as typeof window & {
                  __telemetryStates?: Array<{
                    tasks: Array<{
                      lifecycle: string;
                      phase?: string;
                      modelCallCount?: number;
                      totalTokens?: number;
                      latestActivity?: string;
                    }>;
                  }>;
                }
              ).__telemetryStates ?? [];
            const tasks = states.map((state) => state.tasks[0]).filter(Boolean);
            const terminalAt = tasks.findIndex(
              (task) => task.lifecycle === "completed",
            );
            if (terminalAt < 0) return false;
            const liveTransitions = tasks.slice(0, terminalAt);
            const modelAt = liveTransitions.findIndex(
              (task) =>
                task.phase === "model" &&
                task.modelCallCount === 1 &&
                task.latestActivity === "Started model call",
            );
            const toolAt = liveTransitions.findIndex(
              (task) =>
                task.phase === "tool" &&
                task.latestActivity === "Running a tool",
            );
            return modelAt >= 0 && toolAt > modelAt;
          }),
        )
        .toBe(true);
    } finally {
      await page.evaluate(() => {
        const w = window as typeof window & {
          __stopTelemetryStates?: () => void;
        };
        w.__stopTelemetryStates?.();
      });
      await app.close().catch(() => undefined);
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  test("starts and advances a private task session while the parent turn is active", async () => {
    const root = fs.mkdtempSync(
      path.join(os.tmpdir(), "pi-deck-task-parent-active-"),
    );
    const projectCwd = path.join(root, "project");
    const agentDir = path.join(root, "agent");
    const userDataDir = path.join(root, "user-data");
    const traceFile = path.join(root, "fixture-trace.log");
    const routingStartedFile = path.join(root, "routing-started.log");
    const routingReleaseFile = path.join(root, "routing-release");
    const fixture = path.join(root, "parent-active-plan.json");
    for (const directory of [projectCwd, agentDir, userDataDir])
      fs.mkdirSync(directory, { recursive: true });
    fs.writeFileSync(
      path.join(userDataDir, "settings.json"),
      JSON.stringify({ maxRunningSessions: 4 }),
    );
    fs.writeFileSync(
      fixture,
      JSON.stringify({
        tasks: [{ name: "Independent task while parent is busy" }],
      }),
    );

    const parentArgs = [
      "--prompt-scenario",
      "routing",
      "--task-routing-fixture",
      fixture,
      "--fixture-trace-file",
      traceFile,
      "--task-routing-started-file",
      routingStartedFile,
      "--task-routing-release-file",
      routingReleaseFile,
      "--stream-delay-ms",
      "3000",
      "--fail-task-prompt-record-while-active",
    ];
    const fakePiBinary = createFakePiBinary(root, parentArgs);
    const { app, page } = await launchPiDeck({
      PI_DECK_BACKEND: "real",
      PI_DECK_PI_BINARY: fakePiBinary,
      PI_DECK_PROJECT_CWD: projectCwd,
      PI_CODING_AGENT_DIR: agentDir,
      PI_DECK_HOME: path.join(root, "pideck-home"),
      PI_DECK_USER_DATA_DIR: userDataDir,
      NODE_ENV: "test",
      PI_DECK_E2E_TASK_SESSION_ACCEPTANCE: "1",
      PI_DECK_TEST_TASK_ROUTING_FIXTURE: fixture,
    });
    try {
      await expectHealthyPreload(page);
      await enterSessionDetail(page);
      await page.evaluate(() =>
        window.piDeck.settings.update({ maxRunningSessions: 4 }),
      );
      await page
        .getByRole("button", { name: "Parallel multitasking: Off" })
        .click();
      const destination = page.getByLabel("Prompt destination");
      await expect(destination).toHaveValue("newTaskSession");

      await page.evaluate(() => {
        const w = window as typeof window & {
          __parentActiveTaskStates?: Array<{
            tasks: Array<{ lifecycle: string }>;
          }>;
          __stopParentActiveTaskStates?: () => void;
        };
        w.__stopParentActiveTaskStates?.();
        w.__parentActiveTaskStates = [];
        w.__stopParentActiveTaskStates = window.piDeck.multitask.onState(
          (state) => w.__parentActiveTaskStates?.push(state),
        );
      });

      await destination.selectOption("parent");
      await page
        .getByLabel("Prompt text")
        .fill("Keep the parent turn active while starting private work.");
      await page.getByRole("button", { name: "Send" }).click();
      await expect(page.getByRole("button", { name: "Abort" })).toBeVisible();
      await expect(page.getByText(/Working in Pi RPC backend/)).toBeVisible();
      await expect(destination).toHaveValue("newTaskSession");

      await page
        .getByLabel("Prompt text")
        .fill("Start independent private work while the parent is active.");
      await page.getByRole("button", { name: "Plan task" }).click();

      const panel = page.getByRole("region", {
        name: "Parallel task sessions",
      });
      await expect(panel.getByRole("listitem")).toHaveCount(1, {
        timeout: 8_000,
      });
      await expect(panel.getByRole("listitem").first()).toContainText(
        "Independent task while parent is busy",
      );
      await expect
        .poll(() =>
          page.evaluate(() => {
            const states =
              (
                window as typeof window & {
                  __parentActiveTaskStates?: Array<{
                    tasks: Array<{ lifecycle: string }>;
                  }>;
                }
              ).__parentActiveTaskStates ?? [];
            return states.flatMap((state) =>
              state.tasks.map((task) => task.lifecycle),
            );
          }),
        )
        .toContain("running");

      // Keep a real intervention unresolved while the parent reaches its
      // terminal transcript refresh. Reading that transcript must not restore
      // stale persisted task state over the live private worker.
      const interventionText =
        "Keep the active private worker running through transcript refresh.";
      await page.getByLabel("Prompt text").fill(interventionText);
      await page.getByRole("button", { name: "Steer" }).click();
      const intervention = page.locator('[data-intervention-kind="steer"]', {
        hasText: interventionText,
      });
      await expect(intervention).toHaveAttribute(
        "data-intervention-status",
        /queued|accepted|consumed/,
      );
      await expect(page.getByText(/Working in Pi RPC backend/)).toHaveCount(0, {
        timeout: 20_000,
      });
      expect(
        await page.evaluate(() => {
          const states =
            (
              window as typeof window & {
                __parentActiveTaskStates?: Array<{
                  tasks: Array<{ lifecycle: string }>;
                }>;
              }
            ).__parentActiveTaskStates ?? [];
          return states.flatMap((state) =>
            state.tasks.map((task) => task.lifecycle),
          );
        }),
      ).not.toContain("interrupted");
      await expect(panel.getByRole("listitem").first()).toContainText(
        /starting|running/i,
      );
      fs.writeFileSync(routingReleaseFile, "release\n");

      await expect
        .poll(() =>
          page.evaluate(() => {
            const states =
              (
                window as typeof window & {
                  __parentActiveTaskStates?: Array<{
                    tasks: Array<{ lifecycle: string }>;
                  }>;
                }
              ).__parentActiveTaskStates ?? [];
            return states.flatMap((state) =>
              state.tasks.map((task) => task.lifecycle),
            );
          }),
        )
        .toEqual(expect.arrayContaining(["queued", "running", "completed"]));
      expect(
        await page.evaluate(() => {
          const states =
            (
              window as typeof window & {
                __parentActiveTaskStates?: Array<{
                  tasks: Array<{ lifecycle: string }>;
                }>;
              }
            ).__parentActiveTaskStates ?? [];
          return states.flatMap((state) =>
            state.tasks.map((task) => task.lifecycle),
          );
        }),
      ).not.toContain("interrupted");
      await expect
        .poll(
          () =>
            fs.existsSync(traceFile) ? fs.readFileSync(traceFile, "utf8") : "",
          { timeout: 25_000 },
        )
        .toContain("task_session_prompt_recorded");
      expect(
        fs.existsSync(traceFile) ? fs.readFileSync(traceFile, "utf8") : "",
      ).not.toContain("task_session_prompt_record_rejected_while_active");
      await expect(page.getByText(/Working in Pi RPC backend/)).toHaveCount(0, {
        timeout: 10_000,
      });
    } finally {
      await page.evaluate(() => {
        const w = window as typeof window & {
          __stopParentActiveTaskStates?: () => void;
        };
        w.__stopParentActiveTaskStates?.();
      });
      await app.close().catch(() => undefined);
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  test("routes a 12-task plan through the flat parent projection", async () => {
    const root = fs.mkdtempSync(
      path.join(os.tmpdir(), "pi-deck-task-routing-"),
    );
    const projectCwd = path.join(root, "project");
    const agentDir = path.join(root, "agent");
    const traceFile = path.join(root, "fixture-trace.log");
    const routingStartedFile = path.join(root, "routing-started.log");
    const routingReleaseFile = path.join(root, "routing-release");
    const routingFixture = path.join(
      repoRoot,
      "e2e/fixtures/task-routing-contract.json",
    );
    const userDataDir = path.join(root, "user-data");
    fs.mkdirSync(projectCwd, { recursive: true });
    fs.mkdirSync(agentDir, { recursive: true });
    fs.mkdirSync(userDataDir, { recursive: true });
    // The adapter snapshots this setting during startup, so persist it before
    // launch as well as exercising the settings IPC before submitting a plan.
    fs.writeFileSync(
      path.join(userDataDir, "settings.json"),
      JSON.stringify({ maxRunningSessions: 20 }),
    );
    const { app, page } = await launchPiDeck({
      ...fakeRealModeEnv({
        root,
        projectCwd,
        agentDir,
        userDataDir,
        fakePiArgs: [
          "--prompt-scenario",
          "routing",
          "--task-routing-fixture",
          routingFixture,
          "--fixture-trace-file",
          traceFile,
          "--task-routing-started-file",
          routingStartedFile,
          "--task-routing-release-file",
          routingReleaseFile,
          "--stream-delay-ms",
          "500",
        ],
      }),
      NODE_ENV: "test",
      PI_DECK_E2E_TASK_SESSION_ACCEPTANCE: "1",
      PI_DECK_TEST_TASK_ROUTING_FIXTURE: routingFixture,
    });
    try {
      await expectHealthyPreload(page);
      await enterSessionDetail(page);
      // Leave room for the parent plus all ten active child workers.
      await page.evaluate(() =>
        window.piDeck.settings.update({ maxRunningSessions: 20 }),
      );
      const parallel = page.getByRole("button", {
        name: "Parallel multitasking: Off",
      });
      await parallel.click();
      const destination = page.getByLabel("Prompt destination");
      await expect(destination).toHaveValue("newTaskSession");

      await page.evaluate(() => {
        const w = window as typeof window & {
          __taskStates?: unknown[];
          __stopTaskStates?: () => void;
        };
        w.__stopTaskStates?.();
        w.__taskStates = [];
        w.__stopTaskStates = window.piDeck.multitask.onState((state) =>
          w.__taskStates?.push(state),
        );
      });
      // The parent override is deliberately one prompt only.
      await destination.selectOption("parent");
      await page.getByLabel("Prompt text").fill("Only this stays in parent.");
      await page.getByRole("button", { name: "Send" }).click();
      await expect(
        page.getByText(/Ordinary routing fixture accepted/),
      ).toBeVisible();
      await expect(destination).toHaveValue("newTaskSession");

      await page
        .getByLabel("Prompt text")
        .fill(
          "Prepare the release: inspect, implement, test, and document it.",
        );
      await page.getByRole("button", { name: "Send" }).click();
      const panel = page.getByRole("region", {
        name: "Parallel task sessions",
      });
      const rows = panel.getByRole("listitem");
      await expect(rows).toHaveCount(12);
      await expect(rows.nth(0)).toContainText("#1 Inventory affected files");
      await expect(rows.nth(0)).toContainText("Attempt 1");
      await expect(rows.nth(10)).toContainText("#11 Queued eleventh task");
      await expect(rows.nth(11)).toContainText("#12 Queued twelfth task");
      await expect(rows.nth(0)).toContainText(
        "Complete Inventory affected files",
      );
      await expect(rows.nth(0).getByRole("button")).toHaveCount(0);
      await expect(rows.nth(0).locator("[data-lifecycle]")).toHaveText(
        /^(queued|starting|running|completed)$/,
      );
      await expect(rows.nth(0)).toContainText(/Attempt 1 · \d+s/);
      // Mode changes affect future routing only; active task visibility remains.
      await page
        .getByRole("button", { name: "Parallel multitasking: On" })
        .click();
      await expect(panel).toBeVisible();
      await page
        .getByRole("button", { name: "Parallel multitasking: Off" })
        .click();
      await expect(destination).toHaveValue("newTaskSession");

      // Private routing workers report only after accepting their prompt and
      // remain behind the fixture gate. Reaching ten proves the scheduler
      // launched its bounded first wave while tasks 11 and 12 are still queued.
      await expect
        .poll(() =>
          fs.existsSync(routingStartedFile)
            ? fs
                .readFileSync(routingStartedFile, "utf8")
                .split(/\r?\n/)
                .filter((line) => line.length > 0).length
            : 0,
        )
        .toBe(10);
      await expect
        .poll(() =>
          page.evaluate(() => {
            const states =
              (
                window as typeof window & {
                  __taskStates?: Array<{
                    activeCount: number;
                    tasks: Array<{ lifecycle: string }>;
                  }>;
                }
              ).__taskStates ?? [];
            return states.some(
              (state) =>
                state.activeCount === 10 &&
                state.tasks.filter((task) => task.lifecycle === "queued")
                  .length >= 2,
            );
          }),
        )
        .toBe(true);
      // The task-origin request is recorded on the parent, whose composer
      // remains usable while private work is active.
      await expect(
        page
          .getByLabel("Chat / Agent Timeline")
          .getByText(
            "Prepare the release: inspect, implement, test, and document it.",
            { exact: true },
          ),
      ).toBeVisible();
      await expect(page.getByLabel("Prompt text")).toBeEnabled();
      await destination.selectOption("parent");
      await page.getByLabel("Prompt text").fill("Add rollback guidance.");
      await page.getByRole("button", { name: "Send" }).click();
      await expect(
        page
          .getByLabel("Chat / Agent Timeline")
          .getByText("Add rollback guidance.", { exact: true }),
      ).toBeVisible();
      await expect(destination).toHaveValue("newTaskSession");
      await expect(
        page
          .getByLabel("Sessions")
          .locator(".session-item", { hasText: "Inventory affected files" }),
      ).toHaveCount(0);
      await expect(
        page.getByRole("heading", { name: "All Work", exact: true }),
      ).toHaveCount(0);
      await expect(
        page.getByRole("button", { name: /^All Work/ }),
      ).toBeVisible();

      // Release only after parent interaction is proven usable while the first
      // private wave is active. Later waves and retries then run normally.
      fs.writeFileSync(routingReleaseFile, "release\n");

      // The configured failure retries three times after its initial attempt.
      await expect
        .poll(
          () =>
            page.evaluate(() => {
              const states =
                (
                  window as typeof window & {
                    __taskStates?: Array<{
                      tasks: Array<{
                        taskNumber: number;
                        lifecycle: string;
                        attempt: number;
                      }>;
                    }>;
                  }
                ).__taskStates ?? [];
              const seen = states.flatMap((state) =>
                state.tasks
                  .filter((task) => task.taskNumber === 3)
                  .map((task) => `${task.lifecycle}:${task.attempt}`),
              );
              return {
                retried: [1, 2, 3].every((attempt) =>
                  seen.includes(`retrying:${attempt}`),
                ),
                failedAtFour: seen.includes("failed:4"),
              };
            }),
          { timeout: 30_000 },
        )
        .toEqual({ retried: true, failedAtFour: true });

      // The parent receives every successful handoff and the attempt-4 failure.
      const synthesizedReport = page
        .getByLabel("Chat / Agent Timeline")
        .locator(".assistant-message")
        .last();
      await expect(synthesizedReport).toContainText(
        "#1 Inventory affected files: Ordinary routing fixture accepted",
        { timeout: 30_000 },
      );
      await expect(synthesizedReport).toContainText(
        "#3 Verify regression coverage: Configured task failure on attempt 4.",
      );
      // Rows are transient and clear only after that parent report completes.
      await expect(panel).toHaveCount(0, { timeout: 30_000 });
      expect(fs.readFileSync(traceFile, "utf8")).toContain("ordinary_prompt");
      expect(fs.readFileSync(traceFile, "utf8")).not.toContain("deck_delegate");
    } finally {
      // Never leave fixture workers held if an assertion fails before the
      // normal release point; teardown must not depend on process termination.
      fs.writeFileSync(routingReleaseFile, "release\n");
      await page.evaluate(() => {
        const w = window as typeof window & { __stopTaskStates?: () => void };
        w.__stopTaskStates?.();
      });
      await app.close();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  test("materializes task attachments once without persisting private payloads", async () => {
    const root = fs.mkdtempSync(
      path.join(os.tmpdir(), "pi-deck-task-attachment-"),
    );
    const projectCwd = path.join(root, "project");
    const agentDir = path.join(root, "agent");
    const userDataDir = path.join(root, "user-data");
    const traceFile = path.join(root, "fixture-trace.log");
    const fixture = path.join(root, "attachment-plan.json");
    for (const directory of [projectCwd, agentDir, userDataDir])
      fs.mkdirSync(directory, { recursive: true });
    fs.writeFileSync(
      fixture,
      JSON.stringify({
        tasks: [{ name: "Inspect supplied image", lifecycle: "interrupted" }],
      }),
    );
    const { app, page } = await launchPiDeck({
      ...fakeRealModeEnv({
        root,
        projectCwd,
        agentDir,
        userDataDir,
        fakePiArgs: [
          "--prompt-scenario",
          "routing",
          "--fixture-trace-file",
          traceFile,
          "--stream-delay-ms",
          "50",
        ],
      }),
      NODE_ENV: "test",
      PI_DECK_E2E_TASK_SESSION_ACCEPTANCE: "1",
      PI_DECK_TEST_TASK_ROUTING_FIXTURE: fixture,
    });
    try {
      await expectHealthyPreload(page);
      await enterSessionDetail(page);
      await page.getByLabel("Prompt text").fill("Create the parent runtime.");
      await page.getByRole("button", { name: "Send" }).click();
      await expect(
        page.getByText(/Ordinary routing fixture accepted/),
      ).toBeVisible();
      const result = await page.evaluate(async (dataBase64) => {
        const snapshot = await window.piDeck.chat.getSnapshot();
        const runtimeId = snapshot.runtimeId;
        await window.piDeck.multitask.updateMode({
          runtimeId,
          mode: "parallel",
        });
        const ownerId = "task-attachment-owner";
        const imported = await window.piDeck.attachments.importImages({
          ownerId,
          sessionId: runtimeId,
          images: [
            {
              fileName: "task.png",
              mimeType: "image/png",
              size: 24,
              dataBase64,
            },
          ],
        });
        if (!imported.selected) throw new Error("Image import was cancelled.");
        const token = imported.attachments[0]!.selectedPathToken;
        await window.piDeck.chat.prompt({
          runtimeId,
          text: "Inspect the supplied image privately.",
          destination: "newTaskSession",
          attachmentOwnerId: ownerId,
          attachments: [{ selectedPathToken: token, sendMode: "imageInput" }],
        });
        let reusedError = "";
        try {
          await window.piDeck.chat.prompt({
            runtimeId,
            text: "Try to reuse the consumed image.",
            destination: "newTaskSession",
            attachmentOwnerId: ownerId,
            attachments: [{ selectedPathToken: token, sendMode: "imageInput" }],
          });
        } catch (error) {
          reusedError = error instanceof Error ? error.message : String(error);
        }
        return { runtimeId, reusedError, token };
      }, tinyPngBase64());
      expect(result.reusedError).toMatch(/no longer available|reselect/i);
      await expect
        .poll(() =>
          page.evaluate(
            async (runtimeId) =>
              (await window.piDeck.multitask.getMode({ runtimeId })).tasks[0]
                ?.lifecycle,
            result.runtimeId,
          ),
        )
        .toBe("running");
      await expect
        .poll(() =>
          fs.existsSync(traceFile) ? fs.readFileSync(traceFile, "utf8") : "",
        )
        .toContain("prompt_images:1");
      const statePath = path.join(userDataDir, "task-session-state.json");
      await expect
        .poll(() =>
          fs.existsSync(statePath) ? fs.readFileSync(statePath, "utf8") : "",
        )
        .toContain('"lifecycle":"running"');
      const persisted = fs.readFileSync(statePath, "utf8");
      expect(persisted).not.toContain(result.token);
      expect(persisted).not.toContain(tinyPngBase64());
    } finally {
      await app.close();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  test("restores terminal task handoffs with one automatic parent synthesis across restart", async () => {
    const root = fs.mkdtempSync(
      path.join(os.tmpdir(), "pi-deck-task-restored-synthesis-"),
    );
    const projectCwd = path.join(root, "project");
    const agentDir = path.join(root, "agent");
    const userDataDir = path.join(root, "user-data");
    const traceFile = path.join(root, "restored-synthesis-trace.log");
    const bootstrapPrompt = `Bootstrap restored synthesis ${path.basename(root)}.`;
    for (const directory of [projectCwd, agentDir, userDataDir])
      fs.mkdirSync(directory, { recursive: true });
    fs.writeFileSync(traceFile, "");

    const env = {
      ...fakeRealModeEnv({
        root,
        projectCwd,
        agentDir,
        userDataDir,
        fakePiArgs: [
          "--prompt-scenario",
          "routing",
          "--fixture-trace-file",
          traceFile,
          "--stream-delay-ms",
          "50",
        ],
      }),
      NODE_ENV: "test",
      PI_DECK_E2E_TASK_SESSION_ACCEPTANCE: "1",
    };
    const statePath = path.join(userDataDir, "task-session-state.json");
    const ordinaryPromptCount = () =>
      fs.existsSync(traceFile)
        ? (fs.readFileSync(traceFile, "utf8").match(/^ordinary_prompt$/gm)
            ?.length ?? 0)
        : 0;
    const synthesisDispatchCount = () =>
      fs.existsSync(traceFile)
        ? (fs.readFileSync(traceFile, "utf8").match(/^synthesis_dispatch:/gm)
            ?.length ?? 0)
        : 0;

    let first: Awaited<ReturnType<typeof launchPiDeck>> | undefined;
    let second: Awaited<ReturnType<typeof launchPiDeck>> | undefined;
    let third: Awaited<ReturnType<typeof launchPiDeck>> | undefined;
    try {
      first = await launchPiDeck(env);
      await expectHealthyPreload(first.page);
      await enterSessionDetail(first.page);
      await first.page.getByLabel("Prompt text").fill(bootstrapPrompt);
      await first.page.getByRole("button", { name: "Send" }).click();
      await expect(
        first.page.getByText(/Ordinary routing fixture accepted/),
      ).toBeVisible();
      const sessionFile = await first.page.evaluate(async () => {
        const snapshot = await window.piDeck.chat.getSnapshot();
        return snapshot.state.sessionFile;
      });
      if (typeof sessionFile !== "string")
        throw new Error("Fake Pi did not report a parent session file.");
      await first.app.close().catch(() => undefined);
      first = undefined;

      const canonicalSessionFile = fs.realpathSync(sessionFile);
      fs.writeFileSync(
        statePath,
        JSON.stringify({
          [canonicalSessionFile]: {
            state: {
              version: 1,
              mode: "parallel",
              nextTaskNumber: 3,
              plans: [
                {
                  planId: 1,
                  contextSummary: "Restored all-terminal task context.",
                  originalPrompt: "Report restored terminal task handoffs.",
                  tasks: [
                    {
                      taskNumber: 1,
                      generatedName: "Restored completed task",
                      brief: "Complete the restored task.",
                      lifecycle: "completed",
                      attempt: 1,
                      transitions: [
                        { lifecycle: "queued", attempt: 0 },
                        { lifecycle: "starting", attempt: 1 },
                        { lifecycle: "running", attempt: 1 },
                        { lifecycle: "completed", attempt: 1 },
                      ],
                      handoffSummary: "Completed handoff restored.",
                    },
                    {
                      taskNumber: 2,
                      generatedName: "Restored failed task",
                      brief: "Fail the restored task after retries.",
                      lifecycle: "failed",
                      attempt: 4,
                      transitions: [
                        { lifecycle: "queued", attempt: 0 },
                        { lifecycle: "starting", attempt: 1 },
                        { lifecycle: "running", attempt: 1 },
                        { lifecycle: "retrying", attempt: 1 },
                        { lifecycle: "starting", attempt: 2 },
                        { lifecycle: "running", attempt: 2 },
                        { lifecycle: "retrying", attempt: 2 },
                        { lifecycle: "starting", attempt: 3 },
                        { lifecycle: "running", attempt: 3 },
                        { lifecycle: "retrying", attempt: 3 },
                        { lifecycle: "starting", attempt: 4 },
                        { lifecycle: "running", attempt: 4 },
                        { lifecycle: "failed", attempt: 4 },
                      ],
                      handoffSummary: "Failed handoff restored.",
                    },
                  ],
                },
              ],
            },
          },
        }),
      );

      second = await launchPiDeck(env);
      await expectHealthyPreload(second.page);
      await expectAllWorkLaunch(second.page);
      const savedSession = second.page.getByRole("button", {
        name: `Session: ${bootstrapPrompt}`,
        exact: true,
      });
      await expect(savedSession).toBeVisible();
      await savedSession.click();

      const synthesisReports = second.page
        .getByLabel("Chat / Agent Timeline")
        .locator(".assistant-message")
        .filter({ hasText: "Synthesis observed:" });
      await expect(synthesisReports).toHaveCount(1, { timeout: 30_000 });
      await expect(synthesisReports).toContainText(
        "#1 Restored completed task: Completed handoff restored.",
      );
      await expect(synthesisReports).toContainText(
        "#2 Restored failed task: Failed handoff restored.",
      );

      const snapshot = await second.page.evaluate(() =>
        window.piDeck.chat.getSnapshot(),
      );
      await expect
        .poll(
          () =>
            second!.page.evaluate(
              async (runtimeId) =>
                (await window.piDeck.multitask.getMode({ runtimeId })).tasks,
              snapshot.runtimeId,
            ),
          { timeout: 30_000 },
        )
        .toEqual([]);
      await expect(
        second.page.getByRole("region", { name: "Parallel task sessions" }),
      ).toHaveCount(0, { timeout: 30_000 });
      await expect
        .poll(
          () => {
            const persisted = JSON.parse(
              fs.readFileSync(statePath, "utf8"),
            ) as {
              [sessionFile: string]: {
                state: {
                  plans: Array<{
                    synthesisAttempts?: number;
                    synthesisReported?: boolean;
                  }>;
                };
              };
            };
            return persisted[canonicalSessionFile]?.state.plans[0];
          },
          { timeout: 30_000 },
        )
        .toMatchObject({ synthesisAttempts: 1, synthesisReported: true });
      await expect.poll(ordinaryPromptCount, { timeout: 30_000 }).toBe(2);
      await expect.poll(synthesisDispatchCount, { timeout: 30_000 }).toBe(1);
      await expect(synthesisReports).toHaveCount(1);

      // A later process restart reads the durable report marker. It must not
      // send another parent synthesis even though the terminal handoffs remain.
      await second.app.close();
      second = undefined;
      third = await launchPiDeck(env);
      await expectHealthyPreload(third.page);
      await expectAllWorkLaunch(third.page);
      const reopenedSession = third.page.getByRole("button", {
        name: `Session: ${bootstrapPrompt}`,
        exact: true,
      });
      await expect(reopenedSession).toBeVisible();
      const resumeOutcome = third.page.locator(".ui-status-message");
      // The success message is emitted only after resume IPC and renderer
      // attachment complete. Prove it was not stale before using its next
      // appearance as the boundary for runtime-backed snapshot queries.
      await expect(resumeOutcome).not.toHaveText("Resumed saved Pi session.");
      await reopenedSession.click();
      await expect(resumeOutcome).toHaveText("Resumed saved Pi session.");
      await expect
        .poll(
          () =>
            third!.page.evaluate(async () => {
              const snapshot = await window.piDeck.chat.getSnapshot();
              const state = await window.piDeck.multitask.getMode({
                runtimeId: snapshot.runtimeId,
              });
              return {
                activeCount: state.activeCount,
                taskCount: state.tasks.length,
              };
            }),
          { timeout: 30_000 },
        )
        .toEqual({ activeCount: 0, taskCount: 0 });
      await expect.poll(ordinaryPromptCount, { timeout: 30_000 }).toBe(2);
      await expect.poll(synthesisDispatchCount, { timeout: 30_000 }).toBe(1);
      expect(
        JSON.parse(fs.readFileSync(statePath, "utf8"))[canonicalSessionFile]
          ?.state.plans[0],
      ).toMatchObject({ synthesisAttempts: 1, synthesisReported: true });
    } finally {
      await first?.app.close().catch(() => undefined);
      await second?.app.close().catch(() => undefined);
      await third?.app.close().catch(() => undefined);
      if (process.env.PI_DECK_E2E_KEEP_REAL_SMOKE_ARTIFACTS !== "1")
        fs.rmSync(root, { recursive: true, force: true });
    }
  });

  test("recovers an active-parent follow-up receipt once across a crash and reconciliation barrier", async () => {
    const root = fs.mkdtempSync(
      path.join(os.tmpdir(), "pi-deck-follow-up-receipt-crash-"),
    );
    const projectCwd = path.join(root, "project");
    const agentDir = path.join(root, "agent");
    const userDataDir = path.join(root, "user-data");
    const traceFile = path.join(root, "follow-up-trace.log");
    const receiptFile = path.join(root, "follow-up-receipt.log");
    const activeEnabledFile = path.join(root, "activate-parent");
    const bootstrapPrompt = `Bootstrap active follow-up recovery ${path.basename(root)}.`;
    for (const directory of [projectCwd, agentDir, userDataDir])
      fs.mkdirSync(directory, { recursive: true });
    const env = {
      ...fakeRealModeEnv({
        root,
        projectCwd,
        agentDir,
        userDataDir,
        fakePiArgs: [
          "--prompt-scenario",
          "routing",
          "--fixture-trace-file",
          traceFile,
          "--stream-delay-ms",
          "20",
          "--active-on-start-ms",
          "15000",
          "--active-on-start-enabled-file",
          activeEnabledFile,
          "--clear-active-on-start-enabled-file-after-follow-up-receipt",
          "--follow-up-receipt-signal-file",
          receiptFile,
          "--exit-after-follow-up-receipt",
        ],
      }),
      NODE_ENV: "test",
      PI_DECK_E2E_TASK_SESSION_ACCEPTANCE: "1",
    };
    const statePath = path.join(userDataDir, "task-session-state.json");
    const synthesisDispatchCount = () =>
      fs.existsSync(traceFile)
        ? (fs.readFileSync(traceFile, "utf8").match(/^synthesis_dispatch:/gm)
            ?.length ?? 0)
        : 0;
    let first: Awaited<ReturnType<typeof launchPiDeck>> | undefined;
    let recovered: Awaited<ReturnType<typeof launchPiDeck>> | undefined;
    let quiesced: Awaited<ReturnType<typeof launchPiDeck>> | undefined;
    try {
      first = await launchPiDeck(env);
      await expectHealthyPreload(first.page);
      await enterSessionDetail(first.page);
      await first.page.getByLabel("Prompt text").fill(bootstrapPrompt);
      await first.page.getByRole("button", { name: "Send" }).click();
      await expect(
        first.page.getByText(/Ordinary routing fixture accepted/),
      ).toBeVisible();
      const sessionFile = await first.page.evaluate(async () => {
        return (await window.piDeck.chat.getSnapshot()).state.sessionFile;
      });
      if (typeof sessionFile !== "string")
        throw new Error("Fake Pi did not report a parent session file.");
      await first.app.close();
      first = undefined;

      const canonicalSessionFile = fs.realpathSync(sessionFile);
      const deliveryId = "b1a5d7b7-2f67-4b01-b084-000000000084";
      const payload = `<!-- pi-deck-synthesis-delivery:v1:${deliveryId} -->\nTask-session synthesis for: Recover an active parent receipt.\n\n#1 terminal task: handoff`;
      fs.writeFileSync(
        statePath,
        JSON.stringify({
          [canonicalSessionFile]: {
            state: {
              version: 1,
              mode: "parallel",
              nextTaskNumber: 2,
              plans: [
                {
                  planId: 1,
                  contextSummary: "terminal context",
                  originalPrompt: "Recover an active parent receipt.",
                  synthesisAttempts: 0,
                  synthesisDelivery: {
                    id: deliveryId,
                    attempt: 0,
                    payload,
                    payloadFingerprint: createHash("sha256")
                      .update(payload)
                      .digest("hex"),
                    state: "dispatching",
                  },
                  tasks: [
                    {
                      taskNumber: 1,
                      generatedName: "terminal task",
                      brief: "finish",
                      lifecycle: "completed",
                      attempt: 1,
                      transitions: [{ lifecycle: "completed", attempt: 1 }],
                      handoffSummary: "handoff",
                    },
                  ],
                },
              ],
            },
          },
        }),
      );
      fs.writeFileSync(activeEnabledFile, "active\n");

      // The fake begins with a parent turn already active. It writes this only
      // after Pi durably appends the queued follow_up user turn, then exits
      // before queue/event settlement.
      recovered = await launchPiDeck(env);
      await expectHealthyPreload(recovered.page);
      await expectAllWorkLaunch(recovered.page);
      await recovered.page
        .getByRole("button", {
          name: `Session: ${bootstrapPrompt}`,
          exact: true,
        })
        .click();
      await expect
        .poll(
          () =>
            fs.existsSync(receiptFile)
              ? fs.readFileSync(receiptFile, "utf8")
              : "",
          { timeout: 30_000 },
        )
        .toMatch(/^follow_up$/m);
      // The worker crash itself is authoritative evidence that this run crossed
      // the receipt boundary. Keep its concrete failure visible rather than
      // allowing a later attach to collapse it into an uninitialized runtime.
      await expect(
        recovered.page.getByText(/Pi RPC backend worker exited \(code=42\)/),
      ).toBeVisible();
      expect(fs.existsSync(activeEnabledFile)).toBe(false);
      expect(synthesisDispatchCount()).toBe(1);
      await recovered.app.close().catch(() => undefined);
      recovered = undefined;

      quiesced = await launchPiDeck(env);
      // This fresh attach is the deterministic reconciliation-quiescence
      // barrier. It performs receipt-first recovery after the crashed process,
      // rather than relying on an immediate zero-task observation or a sleep.
      await expectHealthyPreload(quiesced.page);
      await expectAllWorkLaunch(quiesced.page);
      await quiesced.page
        .getByRole("button", {
          name: `Session: ${bootstrapPrompt}`,
          exact: true,
        })
        .click();
      // Sidebar selection commits its route before the resume IPC completes.
      // Wait for that authoritative attach outcome, rather than sampling the
      // intentionally absent default runtime during initialization.
      await expect(
        quiesced.page.getByText("Resumed saved Pi session."),
      ).toBeVisible();
      await expect
        .poll(
          () =>
            quiesced!.page.evaluate(async () => {
              const snapshot = await window.piDeck.chat.getSnapshot();
              const state = await window.piDeck.multitask.getMode({
                runtimeId: snapshot.runtimeId,
              });
              return { activeCount: state.activeCount, tasks: state.tasks };
            }),
          { timeout: 30_000 },
        )
        .toEqual({ activeCount: 0, tasks: [] });
      await expect
        .poll(
          () =>
            JSON.parse(fs.readFileSync(statePath, "utf8"))[canonicalSessionFile]
              ?.state.plans[0],
          { timeout: 30_000 },
        )
        .toMatchObject({
          synthesisAttempts: 1,
          synthesisReported: true,
          synthesisDelivery: { state: "delivered", attempt: 1 },
        });
      await expect.poll(synthesisDispatchCount, { timeout: 30_000 }).toBe(1);
    } finally {
      await first?.app.close().catch(() => undefined);
      await recovered?.app.close().catch(() => undefined);
      await quiesced?.app.close().catch(() => undefined);
      if (process.env.PI_DECK_E2E_KEEP_REAL_SMOKE_ARTIFACTS !== "1")
        fs.rmSync(root, { recursive: true, force: true });
    }
  });

  test("recovery does not acknowledge a marker-only persisted synthesis turn", async () => {
    const root = fs.mkdtempSync(
      path.join(os.tmpdir(), "pi-deck-synthesis-receipt-restart-"),
    );
    const projectCwd = path.join(root, "project");
    const agentDir = path.join(root, "agent");
    const userDataDir = path.join(root, "user-data");
    const traceFile = path.join(root, "synthesis-receipt-trace.log");
    const bootstrapPrompt = `Bootstrap receipt recovery ${path.basename(root)}.`;
    for (const directory of [projectCwd, agentDir, userDataDir])
      fs.mkdirSync(directory, { recursive: true });
    const env = {
      ...fakeRealModeEnv({
        root,
        projectCwd,
        agentDir,
        userDataDir,
        fakePiArgs: [
          "--prompt-scenario",
          "routing",
          "--fixture-trace-file",
          traceFile,
          "--stream-delay-ms",
          "50",
        ],
      }),
      NODE_ENV: "test",
      PI_DECK_E2E_TASK_SESSION_ACCEPTANCE: "1",
    };
    let first: Awaited<ReturnType<typeof launchPiDeck>> | undefined;
    let recovered: Awaited<ReturnType<typeof launchPiDeck>> | undefined;
    try {
      first = await launchPiDeck(env);
      await expectHealthyPreload(first.page);
      await enterSessionDetail(first.page);
      await first.page.getByLabel("Prompt text").fill(bootstrapPrompt);
      await first.page.getByRole("button", { name: "Send" }).click();
      await expect(
        first.page.getByText(/Ordinary routing fixture accepted/),
      ).toBeVisible();
      const sessionFile = await first.page.evaluate(async () => {
        return (await window.piDeck.chat.getSnapshot()).state.sessionFile;
      });
      if (typeof sessionFile !== "string")
        throw new Error("Fake Pi did not report a parent session file.");
      await first.app.close();
      first = undefined;

      const canonicalSessionFile = fs.realpathSync(sessionFile);
      const deliveryId = "b1a5d7b7-2f67-4b01-b084-000000000084";
      const payload = `<!-- pi-deck-synthesis-delivery:v1:${deliveryId} -->\nTask-session synthesis for: Recover a Pi-persisted delivery.\n\n#1 terminal task: handoff`;
      // A copied marker is not a receipt. Recovery must resend the complete
      // write-ahead payload rather than marking this outbox delivered.
      fs.appendFileSync(
        canonicalSessionFile,
        `${JSON.stringify({
          type: "message",
          id: "fault-persisted-synthesis",
          message: {
            id: "fault-persisted-synthesis",
            role: "user",
            content: payload.slice(0, payload.indexOf("\n")),
            createdAt: Date.now(),
          },
        })}\n`,
      );
      fs.writeFileSync(
        path.join(userDataDir, "task-session-state.json"),
        JSON.stringify({
          [canonicalSessionFile]: {
            state: {
              version: 1,
              mode: "parallel",
              nextTaskNumber: 2,
              plans: [
                {
                  planId: 1,
                  contextSummary: "terminal context",
                  originalPrompt: "Recover a Pi-persisted delivery.",
                  synthesisAttempts: 1,
                  synthesisDelivery: {
                    id: deliveryId,
                    attempt: 1,
                    payload,
                    payloadFingerprint: createHash("sha256")
                      .update(payload)
                      .digest("hex"),
                    state: "dispatching",
                  },
                  tasks: [
                    {
                      taskNumber: 1,
                      generatedName: "terminal task",
                      brief: "finish",
                      lifecycle: "completed",
                      attempt: 1,
                      transitions: [{ lifecycle: "completed", attempt: 1 }],
                      handoffSummary: "handoff",
                    },
                  ],
                },
              ],
            },
          },
        }),
      );

      recovered = await launchPiDeck(env);
      await expectHealthyPreload(recovered.page);
      await expectAllWorkLaunch(recovered.page);
      const resumeOutcome = recovered.page.locator(".ui-status-message");
      // Clicking the saved row starts asynchronous attachment. Preload being
      // ready does not prove that a runtime exists for getSnapshot yet.
      await expect(resumeOutcome).not.toHaveText("Resumed saved Pi session.");
      await recovered.page
        .getByRole("button", {
          name: `Session: ${bootstrapPrompt}`,
          exact: true,
        })
        .click();
      await expect(resumeOutcome).toHaveText("Resumed saved Pi session.");
      await expect
        .poll(
          () =>
            recovered!.page.evaluate(async () => {
              const snapshot = await window.piDeck.chat.getSnapshot();
              return (
                await window.piDeck.multitask.getMode({
                  runtimeId: snapshot.runtimeId,
                })
              ).tasks.length;
            }),
          { timeout: 30_000 },
        )
        .toBe(0);
      await expect
        .poll(
          () =>
            fs.existsSync(traceFile)
              ? (fs
                  .readFileSync(traceFile, "utf8")
                  .match(/^synthesis_dispatch:/gm)?.length ?? 0)
              : 0,
          { timeout: 30_000 },
        )
        .toBe(1);
      await expect
        .poll(
          () =>
            JSON.parse(
              fs.readFileSync(
                path.join(userDataDir, "task-session-state.json"),
                "utf8",
              ),
            )[canonicalSessionFile]?.state.plans[0],
          { timeout: 30_000 },
        )
        .toMatchObject({
          synthesisAttempts: 2,
          synthesisReported: true,
          synthesisDelivery: { id: deliveryId, state: "delivered", attempt: 2 },
        });
    } finally {
      await first?.app.close().catch(() => undefined);
      await recovered?.app.close().catch(() => undefined);
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  test("restart preserves interrupted trace without resuming private work", async () => {
    const root = fs.mkdtempSync(
      path.join(os.tmpdir(), "pi-deck-task-restart-"),
    );
    const projectCwd = path.join(root, "project");
    const agentDir = path.join(root, "agent");
    const traceFile = path.join(root, "restart-trace.log");
    const fixture = path.join(root, "interrupted-plan.json");
    for (const directory of [projectCwd, agentDir])
      fs.mkdirSync(directory, { recursive: true });
    fs.writeFileSync(
      fixture,
      JSON.stringify({
        tasks: [
          {
            name: "Long private task",
            lifecycle: "interrupted",
          },
        ],
      }),
    );
    const env = {
      ...fakeRealModeEnv({
        root,
        projectCwd,
        agentDir,
        fakePiArgs: [
          "--prompt-scenario",
          "routing",
          "--fixture-trace-file",
          traceFile,
          "--stream-delay-ms",
          "250",
        ],
      }),
      NODE_ENV: "test",
      PI_DECK_E2E_TASK_SESSION_ACCEPTANCE: "1",
      PI_DECK_TEST_TASK_ROUTING_FIXTURE: fixture,
    };

    let privatePromptCountBeforeRestart = 0;
    const first = await launchPiDeck(env);
    try {
      await expectHealthyPreload(first.page);
      await enterSessionDetail(first.page);
      await first.page
        .getByRole("button", { name: "Parallel multitasking: Off" })
        .click();
      await first.page
        .getByLabel("Prompt text")
        .fill("Start work that will be interrupted by restart.");
      await first.page.getByRole("button", { name: "Send" }).click();
      const row = first.page
        .getByRole("region", { name: "Parallel task sessions" })
        .getByRole("listitem");
      await expect(row).toContainText("#1 Long private task");
      await expect(row.locator('[data-lifecycle="running"]')).toBeVisible();
      await expect
        .poll(() =>
          fs.existsSync(traceFile) ? fs.readFileSync(traceFile, "utf8") : "",
        )
        .toContain("ordinary_prompt");
      privatePromptCountBeforeRestart =
        fs.readFileSync(traceFile, "utf8").split("ordinary_prompt").length - 1;
    } finally {
      await first.app.close();
    }

    const second = await launchPiDeck(env);
    try {
      await expectHealthyPreload(second.page);
      await expectAllWorkLaunch(second.page);
      await expect(
        second.page.locator(".activity-inbox-row").filter({
          hasText: "Start work that will be interrupted by restart.",
        }),
      ).toHaveCount(0);
      const savedSession = second.page.getByRole("button", {
        name: "Session: Start work that will be interrupted by restart.",
      });
      await expect(savedSession).toBeVisible();
      await savedSession.click();
      await expect(second.page.locator(".multitask-control")).toBeEnabled({
        timeout: 30_000,
      });
      const panel = second.page.getByRole("region", {
        name: "Parallel task sessions",
      });
      const interrupted = panel.getByRole("listitem");
      await expect(interrupted).toContainText("#1 Long private task");
      await expect(
        interrupted.locator('[data-lifecycle="interrupted"]'),
      ).toBeVisible();
      await expect(interrupted).toContainText("Attempt 1");
      await expect(panel.getByText("0 active of 10")).toBeVisible();
      const runtimeState = await second.page.evaluate(async () => {
        const snapshot = await window.piDeck.chat.getSnapshot();
        return window.piDeck.multitask.getMode({
          runtimeId: snapshot.runtimeId,
        });
      });
      expect(runtimeState.tasks).toEqual([
        expect.objectContaining({
          taskNumber: 1,
          lifecycle: "interrupted",
          attempt: 1,
        }),
      ]);
      expect(runtimeState.activeCount).toBe(0);
      await expect
        .poll(
          () =>
            second.page.evaluate(async () => {
              const snapshot = await window.piDeck.chat.getSnapshot();
              return (
                await window.piDeck.multitask.getMode({
                  runtimeId: snapshot.runtimeId,
                })
              ).activeCount;
            }),
          { timeout: 30_000 },
        )
        .toBe(0);
      const privatePromptCountAfterRestart = fs.existsSync(traceFile)
        ? fs.readFileSync(traceFile, "utf8").split("ordinary_prompt").length - 1
        : 0;
      expect(privatePromptCountAfterRestart).toBe(
        privatePromptCountBeforeRestart,
      );
    } finally {
      await second.app.close();
      if (process.env.PI_DECK_E2E_KEEP_REAL_SMOKE_ARTIFACTS !== "1")
        fs.rmSync(root, { recursive: true, force: true });
    }
  });
});

test.describe("parallel task settlement", () => {
  async function launchSettlementTask(privateWorkerArgs: string[]) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "pi-deck-settlement-"));
    const projectCwd = path.join(root, "project");
    const agentDir = path.join(root, "agent");
    const userDataDir = path.join(root, "user-data");
    const releaseFile = path.join(root, "release-final-response");
    const traceFile = path.join(root, "fixture-trace.log");
    const fixture = path.join(root, "plan.json");
    for (const directory of [projectCwd, agentDir, userDataDir])
      fs.mkdirSync(directory, { recursive: true });
    fs.writeFileSync(
      fixture,
      JSON.stringify({ tasks: [{ name: "Recover in the original worker" }] }),
    );
    const app = await launchPiDeck({
      ...fakeRealModeEnv({
        root,
        projectCwd,
        agentDir,
        userDataDir,
        fakePiArgs: ["--prompt-scenario", "routing", "--stream-delay-ms", "20"],
      }),
      NODE_ENV: "test",
      PI_DECK_E2E_TASK_SESSION_ACCEPTANCE: "1",
      PI_DECK_TEST_TASK_ROUTING_FIXTURE: fixture,
      PI_DECK_PI_BINARY: createFakePiBinary(
        root,
        ["--prompt-scenario", "routing", "--stream-delay-ms", "20"],
        [
          ...privateWorkerArgs,
          "--prompt-completion-release-file",
          releaseFile,
          "--response-text",
          "FINAL_RECOVERED_RESULT",
          "--fixture-trace-file",
          traceFile,
        ],
      ),
    });
    await expectHealthyPreload(app.page);
    await enterSessionDetail(app.page);
    await app.page.getByLabel("Prompt text").fill("Initialize parent.");
    await app.page.getByRole("button", { name: "Send" }).click();
    await expect(
      app.page.getByText(/Ordinary routing fixture accepted/),
    ).toBeVisible();
    await app.page.evaluate(async () => {
      const runtimeId = (await window.piDeck.chat.getSnapshot()).runtimeId;
      await window.piDeck.multitask.updateMode({ runtimeId, mode: "parallel" });
      const w = window as typeof window & {
        __settlementStates?: Array<{
          tasks: Array<{ lifecycle: string; attempt: number }>;
        }>;
      };
      w.__settlementStates = [];
      window.piDeck.multitask.onState((state) =>
        w.__settlementStates?.push(state),
      );
      await window.piDeck.chat.prompt({
        runtimeId,
        text: "Complete this private task after recovery.",
        destination: "newTaskSession",
      });
    });
    return { ...app, root, releaseFile, traceFile };
  }

  async function expectIntermediateEndToWait(privateWorkerArgs: string[]) {
    const { app, page, root, releaseFile, traceFile } =
      await launchSettlementTask(privateWorkerArgs);
    try {
      const panel = page.getByRole("region", {
        name: "Parallel task sessions",
      });
      await expect(panel.locator("[data-lifecycle='running']")).toBeVisible();
      await expect
        .poll(() =>
          fs.existsSync(traceFile) ? fs.readFileSync(traceFile, "utf8") : "",
        )
        .toContain("intermediate_agent_end");
      const beforeRelease = await page.evaluate(
        () =>
          (
            window as typeof window & {
              __settlementStates?: Array<{
                tasks: Array<{ lifecycle: string; attempt: number }>;
              }>;
            }
          ).__settlementStates ?? [],
      );
      const attempts = beforeRelease.flatMap((state) => state.tasks);
      expect(attempts.map((task) => task.attempt)).toEqual(
        expect.arrayContaining([1]),
      );
      expect(attempts.every((task) => task.attempt === 1)).toBe(true);
      expect(
        attempts.some((task) =>
          ["completed", "failed", "retrying"].includes(task.lifecycle),
        ),
      ).toBe(false);
      await expect(page.getByText(/FINAL_RECOVERED_RESULT/)).toHaveCount(0);

      fs.writeFileSync(releaseFile, "release\n");
      await expect(
        page
          .getByLabel("Chat / Agent Timeline")
          .getByText(/FINAL_RECOVERED_RESULT/),
      ).toBeVisible({ timeout: 15_000 });
      const afterRelease = await page.evaluate(
        () =>
          (
            window as typeof window & {
              __settlementStates?: Array<{
                tasks: Array<{ lifecycle: string; attempt: number }>;
              }>;
            }
          ).__settlementStates ?? [],
      );
      const observedAttempts = afterRelease.flatMap((state) => state.tasks);
      expect(observedAttempts).not.toHaveLength(0);
      expect(observedAttempts.every((task) => task.attempt === 1)).toBe(true);
      const lifecycleTransitions = observedAttempts
        .map((task) => task.lifecycle)
        .filter(
          (lifecycle, index, lifecycles) =>
            index === 0 || lifecycle !== lifecycles[index - 1],
        );
      expect(
        lifecycleTransitions.filter((lifecycle) => lifecycle === "completed"),
      ).toHaveLength(1);
    } finally {
      fs.writeFileSync(releaseFile, "release\n");
      await app.close();
      fs.rmSync(root, { recursive: true, force: true });
    }
  }

  test("does not settle a task on an intermediate retry agent_end", () =>
    expectIntermediateEndToWait(["--planner-retry-with-usage"]));

  test("does not settle a task on an intermediate non-retry agent_end", () =>
    expectIntermediateEndToWait(["--intermediate-agent-end"]));

  test("fails when a private worker exits before settlement", async () => {
    const { app, page, root, releaseFile } = await launchSettlementTask([
      "--planner-retry-with-usage",
      "--planner-exit-after-retry",
    ]);
    try {
      await expect
        .poll(
          () =>
            page.evaluate(() =>
              (
                window as typeof window & {
                  __settlementStates?: Array<{
                    tasks: Array<{ lifecycle: string; attempt: number }>;
                  }>;
                }
              ).__settlementStates
                ?.flatMap((state) => state.tasks)
                .some(
                  (task) => task.lifecycle === "failed" && task.attempt === 4,
                ),
            ),
          { timeout: 15_000 },
        )
        .toBe(true);
    } finally {
      fs.writeFileSync(releaseFile, "release\n");
      await app.close();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
