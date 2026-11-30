import { expect, test, type Page } from "@playwright/test";
import { _electron as electron, type ElectronApplication } from "playwright";
import electronPath from "electron";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

const repoRoot = path.resolve(__dirname, "..");
const mainEntry = path.join(repoRoot, "dist/main/main.js");

function resolvePiBinary(): string | undefined {
  const explicit = process.env.PI_DECK_PI_BINARY;
  if (explicit && fs.existsSync(explicit)) {
    return explicit;
  }

  const resolved = spawnSync("/bin/sh", ["-lc", "command -v pi"], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  })
    .stdout.split(/\r?\n/)
    .find(Boolean);
  if (resolved && fs.existsSync(resolved)) {
    return resolved;
  }

  for (const candidate of ["/usr/local/bin/pi", "/opt/homebrew/bin/pi"]) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return undefined;
}

function requirePiBinary(): string {
  const piBinary = resolvePiBinary();
  if (!piBinary)
    throw new Error(
      "Real-Pi release validation requires an installed Pi binary; a skipped smoke test is not release evidence.",
    );
  return piBinary;
}

async function launchPiDeck(
  env: NodeJS.ProcessEnv,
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

async function expectHealthyPreload(page: Page): Promise<void> {
  await expect(page.getByText("Preload error")).toHaveCount(0);
  await expect
    .poll(() => page.evaluate(() => Boolean(window.piDeck)))
    .toBe(true);
  await expect(
    page.locator('.workspace[data-load-state="ready"]'),
  ).toBeVisible();
}

async function expectAllWorkLaunch(page: Page): Promise<void> {
  const route = page.locator(
    '.workspace[data-primary-view="work"][data-work-scope="all"]',
  );
  await expect(route).toBeVisible();
  await expect(
    route.getByRole("heading", { name: "All Work", exact: true }),
  ).toBeVisible();
}

function sidebarNewSessionButton(page: Page) {
  return page
    .getByLabel("Sessions", { exact: true })
    .getByRole("button", { name: "New session", exact: true });
}

function parentTokensFromUsageText(text: string): number | undefined {
  const match = text.match(/Tokens:\s*([\d,]+)\s+in\s*\/\s*([\d,]+)\s+out/);
  return match === null
    ? undefined
    : Number(match[1]?.replaceAll(",", "")) +
        Number(match[2]?.replaceAll(",", ""));
}

function expectHonestOptionalUsage(text: string): void {
  // Pi's eager zero cache/cost accumulators are not provider evidence. They
  // must remain explicitly unavailable unless a positive value is reported.
  expect(text).not.toMatch(/Cache:\s*0 read\s*\/\s*0 write/);
  expect(text).not.toMatch(/Cost:\s*\$0(?:\.0+)?(?:\s|$)/);
}

function listJsonlFiles(root: string): string[] {
  if (!fs.existsSync(root)) {
    return [];
  }
  return fs.readdirSync(root, { withFileTypes: true }).flatMap((entry) => {
    const entryPath = path.join(root, entry.name);
    if (entry.isDirectory()) {
      return listJsonlFiles(entryPath);
    }
    return entry.isFile() && entry.name.endsWith(".jsonl") ? [entryPath] : [];
  });
}

const runRealSmoke = process.env.PI_DECK_E2E_REAL_SMOKE === "1";

test.skip(
  !runRealSmoke,
  "Set PI_DECK_E2E_REAL_SMOKE=1 or run npm run test:e2e:real-smoke to exercise real Pi GUI P0 flows.",
);

test("real Pi Parallel worker model selection remains selected", async () => {
  test.setTimeout(120_000);
  const piBinary = requirePiBinary();
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pi-deck-real-models-"));
  const userDataDir = path.join(root, "user-data");
  const piDeckHome = path.join(root, "pideck-home");
  const sessionDir = path.join(root, "sessions");
  const projectCwd = path.join(root, "project");
  for (const directory of [userDataDir, piDeckHome, sessionDir, projectCwd])
    fs.mkdirSync(directory, { recursive: true });

  try {
    const { app, page } = await launchPiDeck({
      PI_DECK_BACKEND: "real",
      PI_DECK_PI_BINARY: piBinary,
      PI_DECK_USER_DATA_DIR: userDataDir,
      PI_DECK_HOME: piDeckHome,
      PI_CODING_AGENT_SESSION_DIR: sessionDir,
      PI_DECK_PROJECT_CWD: projectCwd,
    });
    try {
      await expectHealthyPreload(page);
      await sidebarNewSessionButton(page).click();
      await page
        .getByRole("button", { name: "Parallel multitasking: Off" })
        .click();
      await page
        .getByRole("button", { name: "Parallel worker settings" })
        .click();
      const workerModel = page.getByLabel("Worker model override");
      await expect
        .poll(() => workerModel.locator("option").count(), {
          message: "Real Pi models must populate the worker selector.",
          timeout: 30_000,
        })
        .toBeGreaterThan(1);
      const selectedValue = await workerModel
        .locator("option")
        .nth(1)
        .getAttribute("value");
      expect(selectedValue).toBeTruthy();
      await workerModel.selectOption(selectedValue!);
      await expect(workerModel).toHaveValue(selectedValue!);
      await page.waitForTimeout(500);
      await expect(workerModel).toHaveValue(selectedValue!);
      await expect(page.getByLabel("Worker thinking override")).toHaveValue("");
    } finally {
      await app.close();
    }
  } finally {
    if (process.env.PI_DECK_E2E_KEEP_REAL_SMOKE_ARTIFACTS !== "1")
      fs.rmSync(root, { recursive: true, force: true });
  }
});

test("real Pi Agent Workflow: real worker persists run, session, and graph across restart", async () => {
  test.setTimeout(
    Number(process.env.PI_DECK_E2E_REAL_SMOKE_TIMEOUT_MS ?? 240_000),
  );
  const piBinary = requirePiBinary();

  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pi-deck-real-workflow-"));
  const userDataDir = path.join(root, "user-data");
  const piDeckHome = path.join(root, "pideck-home");
  const sessionDir = path.join(root, "sessions");
  const projectCwd = path.join(root, "project");
  fs.mkdirSync(userDataDir, { recursive: true });
  fs.mkdirSync(piDeckHome, { recursive: true });
  fs.mkdirSync(sessionDir, { recursive: true });
  fs.mkdirSync(projectCwd, { recursive: true });

  const token = `PI_DECK_REAL_WORKFLOW_${Date.now()}`;
  const workflowId = "c0000000-0000-4000-8000-000000000001";
  const workerId = "c0000000-0000-4000-8000-000000000002";
  const baseEnv: NodeJS.ProcessEnv = {
    PI_DECK_BACKEND: "real",
    PI_DECK_PI_BINARY: piBinary,
    PI_DECK_USER_DATA_DIR: userDataDir,
    PI_DECK_HOME: piDeckHome,
    PI_CODING_AGENT_SESSION_DIR: sessionDir,
    PI_DECK_PROJECT_CWD: projectCwd,
  };

  let runId: string | undefined;
  try {
    const firstLaunch = await launchPiDeck(baseEnv);
    try {
      await expectHealthyPreload(firstLaunch.page);
      const started = await firstLaunch.page.evaluate(
        async ({ token, workflowId, workerId }) => {
          const active = await window.piDeck.workspaces.getActive();
          if (!active.activeWorkspace) throw new Error("No active workspace");
          await window.piDeck.workflows.createWorkflow({
            workspaceId: active.activeWorkspace.id,
            scopeWorkspaceId: null,
            workflow: {
              format: "pi-deck.agent-workflow" as const,
              schemaVersion: 2 as const,
              id: workflowId,
              revision: 1,
              name: "Real Pi workflow smoke",
              inputs: [],
              entryNodeId: workerId,
              nodes: [
                {
                  id: workerId,
                  name: "Real Pi worker",
                  role: "worker" as const,
                  config: { instructions: `Reply with exactly: ${token}` },
                },
              ],
              relationships: [
                {
                  id: "c0000000-0000-4000-8000-000000000003",
                  from: workerId,
                  to: { end: "done" },
                },
              ],
            },
          });
          return { workspaceId: active.activeWorkspace.id };
        },
        { token, workflowId, workerId },
      );
      // Reproduce the user path in the actual real-Pi renderer: starting a
      // run must leave its live monitor interactive without a restart.
      await firstLaunch.page
        .getByRole("button", { name: "Agent Workflows" })
        .click();
      await firstLaunch.page.getByRole("button", { name: "Start run" }).click();
      const liveRun = firstLaunch.page.getByRole("region", {
        name: "Workflow run",
      });
      await expect(liveRun).toBeVisible();
      const graph = firstLaunch.page.getByLabel(
        "Live workflow execution graph",
      );
      const graphNode = graph.locator(`[data-workflow-node-id="${workerId}"]`);
      await expect(graph).toBeVisible();
      await graphNode.click();
      await expect(
        firstLaunch.page.getByRole("heading", { name: "Execution details" }),
      ).toBeVisible();

      await expect(liveRun.locator('p[aria-live="polite"]')).toHaveText(
        "Status: Completed · Outcome: done",
        {
          timeout: Number(
            process.env.PI_DECK_E2E_REAL_PROMPT_TIMEOUT_MS ?? 180_000,
          ),
        },
      );
      await expect(firstLaunch.page.getByText(token).first()).toBeVisible();
      const openSession = firstLaunch.page.getByRole("button", {
        name: "Open Pi session",
      });
      await expect(openSession).toBeVisible();
      await openSession.click();
      await expect(
        firstLaunch.page
          .getByLabel("Chat / Agent Timeline")
          .getByText(token)
          .first(),
      ).toBeVisible();

      const completed = await firstLaunch.page.evaluate(async (workspaceId) => {
        const runs = await window.piDeck.workflows.canonicalListRuns({
          workspaceId,
        });
        const run = runs[0];
        if (!run) throw new Error("Real Pi workflow run was not created");
        const snapshot = await window.piDeck.workflows.graphGetSnapshot({
          runId: run.id,
        });
        return { run, snapshot };
      }, started.workspaceId);
      runId = completed.run.id;
      expect(completed.run.occurrences).toHaveLength(1);
      expect(completed.run.occurrences[0]).toMatchObject({
        nodeId: workerId,
        status: "completed",
      });
      expect(String(completed.run.occurrences[0]?.output)).toContain(token);
      expect(completed.run.occurrences[0]?.sessionFile).toBeTruthy();
      expect(completed.snapshot.nodes).toEqual([
        expect.objectContaining({
          nodeId: workerId,
          aggregateStatus: "completed",
        }),
      ]);
      await expect
        .poll(
          () => listJsonlFiles(sessionDir).map((file) => fs.realpathSync(file)),
          {
            message: "Real Pi workflow worker must persist its session",
            timeout: 30_000,
          },
        )
        .toContain(completed.run.occurrences[0]!.sessionFile);
    } finally {
      await firstLaunch.app.close();
    }

    const secondLaunch = await launchPiDeck(baseEnv);
    try {
      await expectHealthyPreload(secondLaunch.page);
      const persisted = await secondLaunch.page.evaluate(async (id) => {
        const run = await window.piDeck.workflows.canonicalGetRun({
          runId: id,
        });
        const snapshot = await window.piDeck.workflows.graphGetSnapshot({
          runId: id,
        });
        return { run, snapshot };
      }, runId!);
      expect(persisted.run.status).toBe("completed");
      expect(persisted.run.occurrences).toHaveLength(1);
      expect(persisted.run.occurrences[0]).toMatchObject({
        nodeId: workerId,
        status: "completed",
      });
      expect(String(persisted.run.occurrences[0]?.output)).toContain(token);
      expect(persisted.run.occurrences[0]?.sessionFile).toBeTruthy();
      expect(persisted.snapshot.nodes).toEqual([
        expect.objectContaining({
          nodeId: workerId,
          aggregateStatus: "completed",
        }),
      ]);
      expect(
        listJsonlFiles(sessionDir).map((file) => fs.realpathSync(file)),
      ).toContain(persisted.run.occurrences[0]!.sessionFile);

      await secondLaunch.page
        .getByRole("button", { name: "Agent Workflows" })
        .click();
      await secondLaunch.page
        .getByRole("button", { name: new RegExp(`Open run.*${runId}`) })
        .click();
      const graph = secondLaunch.page.getByLabel(
        "Live workflow execution graph",
      );
      await expect(graph).toBeVisible();
      const graphNode = graph.locator(`[data-workflow-node-id="${workerId}"]`);
      await expect(graphNode).toContainText("Real Pi worker");
      await graphNode.click();
      const openSession = secondLaunch.page.getByRole("button", {
        name: "Open Pi session",
      });
      await expect(openSession).toBeVisible();
      await openSession.click();
      await expect(
        secondLaunch.page
          .getByLabel("Chat / Agent Timeline")
          .getByText(token)
          .first(),
      ).toBeVisible();
    } finally {
      await secondLaunch.app.close();
    }
  } finally {
    if (process.env.PI_DECK_E2E_KEEP_REAL_SMOKE_ARTIFACTS !== "1") {
      fs.rmSync(root, { recursive: true, force: true });
    }
  }
});

test("real Pi bridge transport: default workspace prompt, resume, and explicit deck_delegate harness", async () => {
  test.setTimeout(
    Number(process.env.PI_DECK_E2E_REAL_SMOKE_TIMEOUT_MS ?? 240_000),
  );
  const piBinary = requirePiBinary();

  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pi-deck-real-p0-"));
  const userDataDir = path.join(root, "user-data");
  const piDeckHome = path.join(root, "pideck-home");
  const sessionDir = path.join(root, "sessions");
  const projectCwd = path.join(root, "project");
  fs.mkdirSync(userDataDir, { recursive: true });
  fs.mkdirSync(piDeckHome, { recursive: true });
  fs.mkdirSync(sessionDir, { recursive: true });
  fs.mkdirSync(projectCwd, { recursive: true });

  const token = `PI_DECK_REAL_GUI_P0_${Date.now()}`;
  let originalSession:
    | { workspaceId: string; sessionFile: string; sessionId: string }
    | undefined;
  const baseEnv: NodeJS.ProcessEnv = {
    PI_DECK_BACKEND: "real",
    PI_DECK_PI_BINARY: piBinary,
    PI_DECK_USER_DATA_DIR: userDataDir,
    PI_DECK_HOME: piDeckHome,
    PI_CODING_AGENT_SESSION_DIR: sessionDir,
    // The real Pi acceptance harness loads beside the generated extension and
    // invokes its actual deck_delegate tool definition. It never uses fake RPC.
    PI_DECK_E2E_DELEGATE_HARNESS: "1",
  };

  try {
    const firstLaunch = await launchPiDeck({
      ...baseEnv,
      PI_DECK_PROJECT_CWD: projectCwd,
      // The compatibility tool must be model-visible only under explicit opt-in.
      PI_DECK_ENABLE_LEGACY_DELEGATE_BRIDGE: "1",
    });
    try {
      await expectHealthyPreload(firstLaunch.page);
      await expectAllWorkLaunch(firstLaunch.page);
      await expect
        .poll(() => listJsonlFiles(sessionDir).length, {
          message: "Startup must not leave a hidden empty warm-worker session",
          timeout: 30_000,
        })
        .toBe(0);

      await sidebarNewSessionButton(firstLaunch.page).click();
      await firstLaunch.page
        .getByLabel("Prompt text")
        .fill(`Reply with exactly: ${token}`);
      await firstLaunch.page.getByRole("button", { name: "Send" }).click();
      await expect(firstLaunch.page.getByText("Agent is working…")).toHaveCount(
        0,
        {
          timeout: Number(
            process.env.PI_DECK_E2E_REAL_PROMPT_TIMEOUT_MS ?? 180_000,
          ),
        },
      );

      await expect(
        firstLaunch.page
          .getByLabel("Chat / Agent Timeline")
          .getByText(token)
          .first(),
      ).toBeVisible();

      await firstLaunch.page.locator(".usage-toggle").click();
      const usagePanel = firstLaunch.page.locator(".usage-stats");
      await expect(usagePanel).toBeVisible();
      const readParentTokens = async (): Promise<number> =>
        parentTokensFromUsageText((await usagePanel.textContent()) ?? "") ?? 0;
      await expect
        .poll(readParentTokens, {
          message:
            "Authenticated real Pi must expose positive parent usage after the completed turn.",
          timeout: 30_000,
        })
        .toBeGreaterThan(0);
      const initialParentTokens = await readParentTokens();
      const initialUsageText = (await usagePanel.textContent()) ?? "";
      expectHonestOptionalUsage(initialUsageText);
      const cacheInitiallyUnavailable =
        initialUsageText.includes("Cache: unavailable");
      const costInitiallyUnavailable =
        initialUsageText.includes("Cost: unavailable");

      // Pi can report its planned session path before it flushes the JSONL
      // header. Fork preflight correctly fails closed until the source is a
      // valid repository session, so wait for that real-Pi persistence boundary.
      await expect
        .poll(
          async () => {
            const source = await firstLaunch.page.evaluate(() =>
              window.piDeck.chat.getSnapshot(),
            );
            const sessionFile = source.state.sessionFile;
            if (!sessionFile) return false;
            try {
              const [canonicalSessionDir, canonicalSessionFile] = [
                fs.realpathSync(sessionDir),
                fs.realpathSync(sessionFile),
              ];
              const relative = path.relative(
                canonicalSessionDir,
                canonicalSessionFile,
              );
              if (
                relative.length === 0 ||
                relative === ".." ||
                relative.startsWith(`..${path.sep}`) ||
                path.isAbsolute(relative)
              ) {
                return false;
              }
              const stat = fs.lstatSync(sessionFile);
              if (!stat.isFile() || stat.isSymbolicLink()) return false;
              const firstLine = fs
                .readFileSync(canonicalSessionFile, "utf8")
                .split(/\r?\n/, 1)[0];
              const header = firstLine ? JSON.parse(firstLine) : undefined;
              return (
                header !== undefined &&
                header.type === "session" &&
                typeof header.id === "string" &&
                header.id.length > 0 &&
                typeof header.cwd === "string" &&
                header.cwd.length > 0
              );
            } catch {
              return false;
            }
          },
          {
            message:
              "Real Pi must persist a valid fork source before fork preflight",
            timeout: 30_000,
          },
        )
        .toBe(true);

      // Exercise native `pi --fork` against an attached source. Pi Deck must
      // launch a second worker rather than issue RPC clone/fork on this one.
      const forked = await firstLaunch.page.evaluate(async (token) => {
        const source = await window.piDeck.chat.getSnapshot();
        const fork = await window.piDeck.chat.forkSession({
          workspaceId: source.workspaceId!,
          sessionFile: source.state.sessionFile!,
        });
        return {
          source: {
            runtimeId: source.runtimeId,
            workspaceId: source.workspaceId!,
            sessionFile: source.state.sessionFile!,
            sessionId: source.state.sessionId!,
          },
          fork: {
            runtimeId: fork.runtimeId,
            sessionFile: fork.state.sessionFile,
            sessionId: fork.state.sessionId,
          },
          copiedUserText: fork.messages.some(
            (message) =>
              message.role === "user" &&
              typeof message.content === "string" &&
              message.content.includes(token),
          ),
        };
      }, token);
      expect(forked.fork.runtimeId).not.toBe(forked.source.runtimeId);
      expect(forked.fork.sessionFile).not.toBe(forked.source.sessionFile);
      expect(forked.fork.sessionId).not.toBe(forked.source.sessionId);
      expect(forked.copiedUserText).toBe(true);
      expect(forked.source.workspaceId).toBeTruthy();
      expect(forked.source.sessionId).toBeTruthy();
      originalSession = {
        workspaceId: forked.source.workspaceId,
        sessionFile: fs.realpathSync(forked.source.sessionFile),
        sessionId: forked.source.sessionId,
      };

      // The parent exists before enabling its parent-scoped mode. The explicit
      // instruction is also the deterministic harness trigger; that harness
      // calls the real generated deck_delegate tool, not a fake RPC endpoint.
      const multitaskControl = firstLaunch.page.locator(".multitask-control");
      await expect(multitaskControl).toHaveText("Parallel: Off");
      await expect(multitaskControl).toHaveAttribute("aria-pressed", "false");
      const sessionItemCount = await firstLaunch.page
        .locator(".session-list .session-item")
        .count();
      await multitaskControl.click();
      await expect(multitaskControl).toHaveText("Parallel: On");
      await expect(multitaskControl).toHaveAttribute("aria-pressed", "true");
      // This is the explicit deck_delegate bridge harness, not planner routing.
      await firstLaunch.page
        .getByLabel("Prompt destination")
        .selectOption("parent");
      await firstLaunch.page.evaluate(() => {
        const testWindow = window as typeof window & {
          __piDeckRealDelegateStates?: Array<{
            runtimeId: string;
            tasks: Array<{ generatedName: string; lifecycle: string }>;
            usageText: string;
          }>;
          __piDeckRealDelegateUnsubscribe?: () => void;
        };
        testWindow.__piDeckRealDelegateUnsubscribe?.();
        testWindow.__piDeckRealDelegateStates = [];
        testWindow.__piDeckRealDelegateUnsubscribe =
          window.piDeck.multitask.onState((state) =>
            testWindow.__piDeckRealDelegateStates?.push({
              ...state,
              usageText:
                document.querySelector(".usage-stats")?.textContent ?? "",
            }),
          );
      });
      await firstLaunch.page
        .getByLabel("Prompt text")
        .fill(
          "PI_DECK_E2E_INVOKE_DECK_DELEGATE: use deck_delegate now for one tiny task.",
        );
      await firstLaunch.page.getByRole("button", { name: "Send" }).click();
      await expect
        .poll(
          async () =>
            firstLaunch.page.evaluate(
              () =>
                (
                  window as typeof window & {
                    __piDeckRealDelegateStates?: Array<{
                      tasks: Array<{ lifecycle: string }>;
                    }>;
                  }
                ).__piDeckRealDelegateStates?.flatMap((state) =>
                  state.tasks.map((task) => task.lifecycle),
                ) ?? [],
            ),
          {
            timeout: Number(
              process.env.PI_DECK_E2E_REAL_DELEGATE_TIMEOUT_MS ?? 180_000,
            ),
          },
        )
        .toEqual(expect.arrayContaining(["queued", "running", "completed"]));

      const inFlightUsage = await firstLaunch.page.evaluate(
        () =>
          (
            window as typeof window & {
              __piDeckRealDelegateStates?: Array<{
                tasks: Array<{ lifecycle: string }>;
                usageText: string;
              }>;
            }
          ).__piDeckRealDelegateStates
            ?.filter((state) =>
              state.tasks.some((task) => task.lifecycle === "running"),
            )
            .map((state) => state.usageText) ?? [],
      );
      expect(inFlightUsage.length).toBeGreaterThan(0);
      for (const usageText of inFlightUsage) {
        expect(parentTokensFromUsageText(usageText)).toBeGreaterThanOrEqual(
          initialParentTokens,
        );
        expectHonestOptionalUsage(usageText);
        if (cacheInitiallyUnavailable) {
          expect(usageText).toContain("Cache: unavailable");
        }
        if (costInitiallyUnavailable) {
          expect(usageText).toContain("Cost: unavailable");
        }
      }

      await multitaskControl.focus();
      const statusList = firstLaunch.page.getByRole("list", {
        name: "Task statuses",
      });
      await expect(statusList).toContainText(
        "#1 Real delegated acceptance task — completed",
      );
      await expect
        .poll(readParentTokens, {
          message:
            "Delegated work must not reset the parent's previously reported usage.",
          timeout: 30_000,
        })
        .toBeGreaterThanOrEqual(initialParentTokens);
      expectHonestOptionalUsage((await usagePanel.textContent()) ?? "");
      // getMode is the authoritative recovery snapshot if status events
      // precede a renderer subscription; it must retain the visible task.
      await expect
        .poll(() =>
          firstLaunch.page.evaluate(async () => {
            const states = (
              window as typeof window & {
                __piDeckRealDelegateStates?: Array<{ runtimeId: string }>;
              }
            ).__piDeckRealDelegateStates;
            const runtimeId = states?.at(-1)?.runtimeId;
            return runtimeId
              ? window.piDeck.multitask.getMode({ runtimeId })
              : undefined;
          }),
        )
        .toMatchObject({
          mode: "parallel",
          tasks: [
            {
              taskNumber: 1,
              generatedName: "Real delegated acceptance task",
              lifecycle: "completed",
            },
          ],
        });
      // A completed state is the terminal child result returned to the parent
      // extension; the renderer intentionally projects only that safe parent
      // status, not child transcript/session data.
      // Delegated workers remain private: there are no task controls or child
      // sessions, only the parent status and parent result.
      await expect(statusList.getByRole("button")).toHaveCount(0);
      await expect(
        firstLaunch.page.locator(".session-list .session-item"),
      ).toHaveCount(sessionItemCount);
      await expect(
        firstLaunch.page.getByLabel("Sessions").locator(".session-item", {
          hasText: "Real delegated acceptance task",
        }),
      ).toHaveCount(0);

      await expect
        .poll(() => listJsonlFiles(sessionDir).length, {
          message: "Pi should persist the prompted real session before restart",
          timeout: 30_000,
        })
        .toBeGreaterThan(0);
    } finally {
      await firstLaunch.page.evaluate(() => {
        (
          window as typeof window & {
            __piDeckRealDelegateUnsubscribe?: () => void;
          }
        ).__piDeckRealDelegateUnsubscribe?.();
      });
      await firstLaunch.app.close();
    }

    const secondLaunch = await launchPiDeck(baseEnv);
    try {
      await expectHealthyPreload(secondLaunch.page);
      await expectAllWorkLaunch(secondLaunch.page);
      await expect(
        secondLaunch.page.locator(".session-list .session-item").first(),
      ).toBeVisible();

      if (originalSession === undefined) {
        throw new Error("Missing original durable session identity");
      }
      // Native forks retain the source title. Select the original's existing
      // durable-ID action anchor, never an arbitrary same-title row.
      const savedSession = secondLaunch.page
        .getByLabel("Sessions", { exact: true })
        .getByTestId(`session-actions-${originalSession.sessionId}`)
        .locator("..")
        .getByRole("button", {
          name: `Session: Reply with exactly: ${token}`,
          exact: true,
        });
      await expect(savedSession).toHaveCount(1);
      await expect(savedSession).toBeVisible();
      await savedSession.click();
      const resumedTimeline = secondLaunch.page.getByLabel(
        "Chat / Agent Timeline",
      );
      // Clicking starts an asynchronous attachment. Wait for restored history
      // before querying its runtime; the default runtime need not exist yet.
      await expect(
        resumedTimeline
          .locator(".assistant-message")
          .filter({ hasText: token })
          .first(),
      ).toBeVisible();
      const activeActions = secondLaunch.page
        .getByLabel("Sessions", { exact: true })
        .locator(".session-item-wrap")
        .filter({ has: secondLaunch.page.locator(".session-item.active") })
        .locator('[data-testid^="session-actions-"]');
      await expect(activeActions).toHaveCount(1);
      const activeAnchor =
        (await activeActions.getAttribute("data-testid")) ?? "";
      expect(activeAnchor).toMatch(/^session-actions-.+/);
      // Attached runtime IDs are fresh UUIDs, not durable Pi session IDs.
      const runtimeId = activeAnchor.slice("session-actions-".length);
      await expect
        .poll(async () => {
          const resumed = await secondLaunch.page.evaluate(
            async (runtimeId) => {
              const snapshot = await window.piDeck.chat.getSnapshot({
                runtimeId,
              });
              return {
                backendMode: snapshot.backendMode,
                workspaceId: snapshot.workspaceId,
                sessionFile: snapshot.state.sessionFile,
                sessionId: snapshot.state.sessionId,
              };
            },
            runtimeId,
          );
          return {
            ...resumed,
            sessionFile:
              resumed.sessionFile && fs.existsSync(resumed.sessionFile)
                ? fs.realpathSync(resumed.sessionFile)
                : undefined,
          };
        })
        .toEqual({ backendMode: "real", ...originalSession });
    } finally {
      await secondLaunch.app.close();
    }
  } finally {
    if (process.env.PI_DECK_E2E_KEEP_REAL_SMOKE_ARTIFACTS !== "1") {
      fs.rmSync(root, { recursive: true, force: true });
    }
  }
});

test("real Pi command activity exposes stdout, stderr, and exit status", async () => {
  test.setTimeout(
    Number(process.env.PI_DECK_E2E_REAL_SMOKE_TIMEOUT_MS ?? 240_000),
  );
  const piBinary = requirePiBinary();

  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pi-deck-real-command-"));
  const userDataDir = path.join(root, "user-data");
  const piDeckHome = path.join(root, "pideck-home");
  const sessionDir = path.join(root, "sessions");
  const projectCwd = path.join(root, "project");
  for (const directory of [userDataDir, piDeckHome, sessionDir, projectCwd]) {
    fs.mkdirSync(directory, { recursive: true });
  }

  const token = `PI_DECK_REAL_COMMAND_${Date.now()}`;
  const command = `printf '${token}_STDOUT\\n'; printf '${token}_STDERR\\n' >&2`;

  try {
    const { app, page } = await launchPiDeck({
      PI_DECK_BACKEND: "real",
      PI_DECK_PI_BINARY: piBinary,
      PI_DECK_USER_DATA_DIR: userDataDir,
      PI_DECK_HOME: piDeckHome,
      PI_CODING_AGENT_SESSION_DIR: sessionDir,
      PI_DECK_PROJECT_CWD: projectCwd,
    });
    try {
      await expectHealthyPreload(page);
      await sidebarNewSessionButton(page).click();
      await page
        .getByLabel("Prompt text")
        .fill(
          [
            "Use the Bash tool exactly once to run this non-interactive command:",
            command,
            `After the command finishes, reply exactly: ${token}_DONE`,
          ].join("\n"),
        );
      await page.getByRole("button", { name: "Send" }).click();
      await expect(page.getByText("Agent is working…")).toHaveCount(0, {
        timeout: Number(
          process.env.PI_DECK_E2E_REAL_PROMPT_TIMEOUT_MS ?? 180_000,
        ),
      });

      const timeline = page.getByLabel("Chat / Agent Timeline");
      await expect(timeline.getByText(`${token}_DONE`).first()).toBeVisible();

      const activityGroup = page.locator(".agent-activity-group").first();
      await expect(activityGroup.locator(":scope > summary")).toContainText(
        "Agent activity",
      );
      await activityGroup.evaluate((details) => {
        if (details instanceof HTMLDetailsElement) {
          details.open = true;
        }
      });
      await expect(activityGroup).toHaveJSProperty("open", true);

      const commandMilestone = activityGroup
        .locator(".agent-activity-milestone")
        .filter({ hasText: /Ran a shell command|Used Bash|Used bash/ })
        .first();
      await expect(commandMilestone).toBeVisible();
      const commandMilestoneDetails =
        commandMilestone.locator(":scope > details");
      await commandMilestoneDetails.evaluate((details) => {
        if (details instanceof HTMLDetailsElement) {
          details.open = true;
        }
      });
      const toolCard = commandMilestone.locator(".tool-card").first();
      const toolCardDetails = toolCard.locator(":scope > details");
      await toolCardDetails.evaluate((details) => {
        if (details instanceof HTMLDetailsElement) {
          details.open = true;
        }
      });

      const readDetailSections = () =>
        toolCard.locator(".tool-detail-section").evaluateAll((sections) =>
          sections.map((section) => ({
            title: section.querySelector("h4")?.textContent ?? "",
            content: section.querySelector("pre")?.textContent ?? "",
          })),
        );
      await expect
        .poll(async () => {
          const sections = await readDetailSections();
          const titles = sections.map((section) => section.title);
          // Real Pi protocol may expose Bash streams separately, or as one
          // combined command result. Both are valid as long as Deck renders
          // the result as structured text instead of raw tool-call JSON.
          return {
            hasCommand: titles.includes("Command"),
            hasExitStatus: titles.includes("Exit status"),
            hasOutput:
              titles.includes("Output") ||
              (titles.includes("stdout") && titles.includes("stderr")),
            hasStdout: sections.some(
              (section) =>
                ["Output", "stdout"].includes(section.title) &&
                section.content.includes(`${token}_STDOUT`),
            ),
            hasStderr: sections.some(
              (section) =>
                ["Output", "stderr"].includes(section.title) &&
                section.content.includes(`${token}_STDERR`),
            ),
          };
        })
        .toEqual({
          hasCommand: true,
          hasExitStatus: true,
          hasOutput: true,
          hasStdout: true,
          hasStderr: true,
        });
    } finally {
      await app.close();
    }
  } finally {
    if (process.env.PI_DECK_E2E_KEEP_REAL_SMOKE_ARTIFACTS !== "1") {
      fs.rmSync(root, { recursive: true, force: true });
    }
  }
});

test("real Pi ordinary parent omits the legacy deck_delegate tool", async () => {
  test.setTimeout(
    Number(process.env.PI_DECK_E2E_REAL_SMOKE_TIMEOUT_MS ?? 240_000),
  );
  const piBinary = requirePiBinary();
  const root = fs.mkdtempSync(
    path.join(os.tmpdir(), "pi-deck-no-legacy-tool-"),
  );
  const userDataDir = path.join(root, "user-data");
  const piDeckHome = path.join(root, "pideck-home");
  const sessionDir = path.join(root, "sessions");
  const projectCwd = path.join(root, "project");
  for (const directory of [userDataDir, piDeckHome, sessionDir, projectCwd])
    fs.mkdirSync(directory, { recursive: true });

  try {
    const { app, page } = await launchPiDeck({
      PI_DECK_BACKEND: "real",
      PI_DECK_PI_BINARY: piBinary,
      PI_DECK_USER_DATA_DIR: userDataDir,
      PI_DECK_HOME: piDeckHome,
      PI_CODING_AGENT_SESSION_DIR: sessionDir,
      PI_DECK_PROJECT_CWD: projectCwd,
      // Load only the test inspector; deliberately omit the compatibility opt-in.
      PI_DECK_E2E_DELEGATE_HARNESS: "1",
    });
    try {
      await expectHealthyPreload(page);
      await sidebarNewSessionButton(page).click();
      await page
        .getByLabel("Prompt text")
        .fill("PI_DECK_E2E_ASSERT_DECK_DELEGATE_ABSENT");
      await page.getByRole("button", { name: "Send" }).click();
      await expect
        .poll(
          () =>
            listJsonlFiles(sessionDir).some((file) =>
              fs
                .readFileSync(file, "utf8")
                .includes("PI_DECK_E2E_DECK_DELEGATE_ABSENT"),
            ),
          {
            message:
              "The real Pi harness must observe that deck_delegate is not registered by default.",
            timeout: 30_000,
          },
        )
        .toBe(true);
      expect(
        listJsonlFiles(sessionDir).some((file) =>
          fs
            .readFileSync(file, "utf8")
            .includes("PI_DECK_E2E_DECK_DELEGATE_UNEXPECTEDLY_PRESENT"),
        ),
      ).toBe(false);
    } finally {
      await app.close();
    }
  } finally {
    if (process.env.PI_DECK_E2E_KEEP_REAL_SMOKE_ARTIFACTS !== "1")
      fs.rmSync(root, { recursive: true, force: true });
  }
});

test("real Pi: draft parallel opt-in delegates from its first prompt", async () => {
  test.setTimeout(
    Number(process.env.PI_DECK_E2E_REAL_SMOKE_TIMEOUT_MS ?? 240_000),
  );
  const piBinary = requirePiBinary();

  const root = fs.mkdtempSync(
    path.join(os.tmpdir(), "pi-deck-real-draft-multitask-"),
  );
  const baseEnv: NodeJS.ProcessEnv = {
    PI_DECK_BACKEND: "real",
    PI_DECK_PI_BINARY: piBinary,
    PI_DECK_USER_DATA_DIR: path.join(root, "user-data"),
    PI_DECK_HOME: path.join(root, "pideck-home"),
    PI_CODING_AGENT_SESSION_DIR: path.join(root, "sessions"),
    PI_DECK_PROJECT_CWD: path.join(root, "project"),
    // This invokes the explicitly enabled generated deck_delegate tool through
    // real Pi and the authenticated bridge, without model tool choice.
    PI_DECK_E2E_DELEGATE_HARNESS: "1",
    PI_DECK_ENABLE_LEGACY_DELEGATE_BRIDGE: "1",
  };
  for (const directory of [
    baseEnv.PI_DECK_USER_DATA_DIR,
    baseEnv.PI_DECK_HOME,
    baseEnv.PI_CODING_AGENT_SESSION_DIR,
    baseEnv.PI_DECK_PROJECT_CWD,
  ]) {
    fs.mkdirSync(directory!, { recursive: true });
  }

  try {
    const { app, page } = await launchPiDeck(baseEnv);
    try {
      await expectHealthyPreload(page);
      await sidebarNewSessionButton(page).click();
      await expect(page.getByLabel("Prompt text")).toBeVisible();
      const parallelOff = page.getByRole("button", {
        name: "Parallel multitasking: Off",
        exact: true,
      });
      await expect(parallelOff).toHaveText("Parallel: Off");
      await expect(parallelOff).toHaveAttribute("aria-pressed", "false");
      await expect(parallelOff).toBeEnabled();
      await parallelOff.click();
      const parallelOn = page.getByRole("button", {
        name: "Parallel multitasking: On",
        exact: true,
      });
      await expect(parallelOn).toHaveText("Parallel: On");
      await expect(parallelOn).toHaveAttribute("aria-pressed", "true");
      // The harness calls deck_delegate from its parent turn.
      await page.getByLabel("Prompt destination").selectOption("parent");

      await page.evaluate(() => {
        const testWindow = window as typeof window & {
          __piDeckRealDraftDelegateStates?: Array<{
            tasks: Array<{ lifecycle: string }>;
          }>;
          __piDeckRealDraftDelegateUnsubscribe?: () => void;
        };
        testWindow.__piDeckRealDraftDelegateUnsubscribe?.();
        testWindow.__piDeckRealDraftDelegateStates = [];
        testWindow.__piDeckRealDraftDelegateUnsubscribe =
          window.piDeck.multitask.onState((state) =>
            testWindow.__piDeckRealDraftDelegateStates?.push(state),
          );
      });
      const parentSessionCount = await page
        .locator(".session-list .session-item")
        .count();
      await page
        .getByLabel("Prompt text")
        .fill(
          "PI_DECK_E2E_INVOKE_DECK_DELEGATE: use deck_delegate now for one tiny task.",
        );
      await page.getByRole("button", { name: "Send" }).click();
      await expect
        .poll(
          () =>
            page.evaluate(
              () =>
                (
                  window as typeof window & {
                    __piDeckRealDraftDelegateStates?: Array<{
                      tasks: Array<{ lifecycle: string }>;
                    }>;
                  }
                ).__piDeckRealDraftDelegateStates?.flatMap((state) =>
                  state.tasks.map((task) => task.lifecycle),
                ) ?? [],
            ),
          {
            timeout: Number(
              process.env.PI_DECK_E2E_REAL_DELEGATE_TIMEOUT_MS ?? 180_000,
            ),
          },
        )
        .toEqual(expect.arrayContaining(["queued", "running", "completed"]));

      await parallelOn.focus();
      const statusList = page.getByRole("list", { name: "Task statuses" });
      await expect(statusList).toContainText(
        "#1 Real delegated acceptance task — completed",
      );
      await expect(statusList.getByRole("button")).toHaveCount(0);
      // First send adds the parent session to the sidebar; the completed
      // child must not add a second, user-navigable session.
      await expect(page.locator(".session-list .session-item")).toHaveCount(
        parentSessionCount + 1,
      );
    } finally {
      await page.evaluate(() => {
        (
          window as typeof window & {
            __piDeckRealDraftDelegateUnsubscribe?: () => void;
          }
        ).__piDeckRealDraftDelegateUnsubscribe?.();
      });
      await app.close();
    }
  } finally {
    if (process.env.PI_DECK_E2E_KEEP_REAL_SMOKE_ARTIFACTS !== "1") {
      fs.rmSync(root, { recursive: true, force: true });
    }
  }
});

test("real Pi starts a task session while the parent turn is active", async ({}, testInfo) => {
  test.setTimeout(
    Number(process.env.PI_DECK_E2E_REAL_SMOKE_TIMEOUT_MS ?? 300_000),
  );
  const piBinary = requirePiBinary();

  const root = fs.mkdtempSync(
    path.join(os.tmpdir(), "pi-deck-real-parent-active-task-"),
  );
  const userDataDir = path.join(root, "user-data");
  const piDeckHome = path.join(root, "pideck-home");
  const sessionDir = path.join(root, "sessions");
  const projectCwd = path.join(root, "project");
  const fixture = path.join(root, "parent-active-task-plan.json");
  const parentActiveMarker = path.join(root, "parent-active-marker.log");
  const parentActiveRelease = path.join(root, "parent-active-release");
  const taskSessionState = path.join(userDataDir, "task-session-state.json");
  const diagnostics: {
    action: "not-clicked" | "plan-task-clicked";
    state: Array<{
      activeCount: number;
      mode: string;
      taskLifecycles: string[];
      taskNumbers: number[];
    }>;
    acceptedPlan?: {
      mode?: string;
      nextTaskNumber?: number;
      planCount: number;
      taskCount: number;
      taskLifecycles: string[];
    };
  } = { action: "not-clicked", state: [] };
  const persistedPlanSummary = (): typeof diagnostics.acceptedPlan => {
    if (!fs.existsSync(taskSessionState)) return undefined;
    try {
      const entries = Object.values(
        JSON.parse(fs.readFileSync(taskSessionState, "utf8")) as Record<
          string,
          { state?: Record<string, unknown> }
        >,
      );
      const state = entries[0]?.state;
      const plans = Array.isArray(state?.plans) ? state.plans : [];
      const tasks = plans.flatMap((plan) => {
        const candidate = plan as { tasks?: unknown };
        return Array.isArray(candidate.tasks) ? candidate.tasks : [];
      });
      return {
        ...(typeof state?.mode === "string" ? { mode: state.mode } : {}),
        ...(typeof state?.nextTaskNumber === "number"
          ? { nextTaskNumber: state.nextTaskNumber }
          : {}),
        planCount: plans.length,
        taskCount: tasks.length,
        taskLifecycles: tasks
          .map((task) => (task as { lifecycle?: unknown }).lifecycle)
          .filter(
            (lifecycle): lifecycle is string => typeof lifecycle === "string",
          ),
      };
    } catch {
      return undefined;
    }
  };
  for (const directory of [userDataDir, piDeckHome, sessionDir, projectCwd])
    fs.mkdirSync(directory, { recursive: true });
  fs.writeFileSync(
    path.join(userDataDir, "settings.json"),
    JSON.stringify({ maxRunningSessions: 4 }),
  );
  fs.writeFileSync(
    fixture,
    JSON.stringify({
      tasks: [
        {
          name: "Real child while parent active",
          brief: "Reply with exactly: PI_DECK_REAL_PARENT_ACTIVE_CHILD_OK",
        },
      ],
    }),
  );

  const env: NodeJS.ProcessEnv = {
    PI_DECK_BACKEND: "real",
    PI_DECK_PI_BINARY: piBinary,
    PI_DECK_USER_DATA_DIR: userDataDir,
    PI_DECK_HOME: piDeckHome,
    PI_CODING_AGENT_SESSION_DIR: sessionDir,
    PI_DECK_PROJECT_CWD: projectCwd,
    PI_DECK_E2E_DELEGATE_HARNESS: "1",
    // The companion's direct real-turn barrier is isolated to this fixture.
    // It invokes the registered test tool at agent_start; it does not test
    // model tool selection or normal tool-wrapper execution.
    PI_DECK_E2E_ACTIVE_PARENT_FIXTURE: "1",
    PI_DECK_E2E_PARENT_ACTIVE_DELAY_MS:
      process.env.PI_DECK_E2E_PARENT_ACTIVE_DELAY_MS ?? "45000",
    PI_DECK_E2E_PARENT_ACTIVE_MARKER_FILE: parentActiveMarker,
    PI_DECK_E2E_PARENT_ACTIVE_RELEASE_FILE: parentActiveRelease,
    PI_DECK_E2E_TASK_SESSION_ACCEPTANCE: "1",
    PI_DECK_TEST_TASK_ROUTING_FIXTURE: fixture,
    NODE_ENV: "test",
  };

  try {
    const { app, page } = await launchPiDeck(env);
    try {
      await expectHealthyPreload(page);
      await sidebarNewSessionButton(page).click();
      await expect(page.getByLabel("Prompt text")).toBeVisible();
      await page.evaluate(() =>
        window.piDeck.settings.update({ maxRunningSessions: 4 }),
      );
      await page
        .getByRole("button", {
          name: "Parallel multitasking: Off",
          exact: true,
        })
        .click();
      const destination = page.getByLabel("Prompt destination");
      await destination.selectOption("parent");

      await page.evaluate(() => {
        const testWindow = window as typeof window & {
          __realParentActiveTaskStates?: Array<{
            activeCount: number;
            mode: string;
            tasks: Array<{ lifecycle: string; taskNumber: number }>;
          }>;
          __stopRealParentActiveTaskStates?: () => void;
        };
        testWindow.__stopRealParentActiveTaskStates?.();
        testWindow.__realParentActiveTaskStates = [];
        testWindow.__stopRealParentActiveTaskStates =
          window.piDeck.multitask.onState((state) =>
            testWindow.__realParentActiveTaskStates?.push({
              activeCount: state.activeCount,
              mode: state.mode,
              tasks: state.tasks.map((task) => ({
                lifecycle: task.lifecycle,
                taskNumber: task.taskNumber,
              })),
            }),
          );
      });

      await page
        .getByLabel("Prompt text")
        .fill("PI_DECK_E2E_ACTIVE_PARENT_TOOL");
      await page.getByRole("button", { name: "Send" }).click();
      await expect
        .poll(
          () =>
            fs.existsSync(parentActiveMarker)
              ? fs.readFileSync(parentActiveMarker, "utf8")
              : "",
          { timeout: 30_000 },
        )
        .toContain("tool-started");
      await expect(page.getByText(/Working in .*…/)).toBeVisible();
      await expect(page.getByRole("button", { name: "Abort" })).toBeVisible();
      await expect
        .poll(() =>
          page.evaluate(async () => {
            const snapshot = await window.piDeck.chat.getSnapshot();
            const state = snapshot.state as Record<string, unknown>;
            return Boolean(
              snapshot.state.isAgentActive ??
              (typeof state.isStreaming === "boolean"
                ? state.isStreaming
                : false),
            );
          }),
        )
        .toBe(true);
      await destination.selectOption("newTaskSession");
      await expect(destination).toHaveValue("newTaskSession");

      await page
        .getByLabel("Prompt text")
        .fill("Start one private task while the parent is still active.");
      const planTask = page.getByRole("button", { name: "Plan task" });
      await expect(planTask).toBeVisible();
      diagnostics.action = "plan-task-clicked";
      await planTask.click();

      const panel = page.getByRole("region", {
        name: "Parallel task sessions",
      });
      await expect(panel.getByRole("listitem")).toHaveCount(1, {
        timeout: 60_000,
      });
      await expect(panel.getByRole("listitem").first()).toContainText(
        "Real child while parent active",
      );
      await expect
        .poll(() => persistedPlanSummary(), {
          timeout: 30_000,
        })
        .toMatchObject({
          mode: "parallel",
          nextTaskNumber: 2,
          planCount: 1,
          taskCount: 1,
        });
      diagnostics.acceptedPlan = persistedPlanSummary();
      expect(diagnostics.acceptedPlan?.taskLifecycles).toHaveLength(1);
      await expect
        .poll(
          async () => {
            const state = await page.evaluate(async () => {
              const testWindow = window as typeof window & {
                __realParentActiveTaskStates?: Array<{
                  activeCount: number;
                  mode: string;
                  tasks: Array<{ lifecycle: string; taskNumber: number }>;
                }>;
              };
              const snapshot = await window.piDeck.chat.getSnapshot();
              const runtime = snapshot.state as Record<string, unknown>;
              return {
                parentActive: Boolean(
                  snapshot.state.isAgentActive ??
                  (typeof runtime.isStreaming === "boolean"
                    ? runtime.isStreaming
                    : false),
                ),
                states: testWindow.__realParentActiveTaskStates ?? [],
              };
            });
            diagnostics.state = state.states.slice(-8).map((entry) => ({
              activeCount: entry.activeCount,
              mode: entry.mode,
              taskLifecycles: entry.tasks.map((task) => task.lifecycle),
              taskNumbers: entry.tasks.map((task) => task.taskNumber),
            }));
            const lifecycles = state.states.flatMap((entry) =>
              entry.tasks.map((task) => task.lifecycle),
            );
            return (
              state.parentActive &&
              lifecycles.includes("queued") &&
              lifecycles.includes("running")
            );
          },
          {
            timeout: Number(
              process.env.PI_DECK_E2E_REAL_DELEGATE_TIMEOUT_MS ?? 180_000,
            ),
          },
        )
        .toBe(true);
      expect(fs.readFileSync(parentActiveMarker, "utf8")).not.toContain(
        "tool-released",
      );
    } finally {
      // Always release the bounded test-only tool before closing Pi so a failed
      // assertion cannot leave an active parent barrier behind.
      try {
        fs.writeFileSync(parentActiveRelease, "release\n");
      } finally {
        try {
          await page.evaluate(() => {
            (
              window as typeof window & {
                __stopRealParentActiveTaskStates?: () => void;
              }
            ).__stopRealParentActiveTaskStates?.();
          });
        } finally {
          await app.close();
        }
      }
    }
  } finally {
    diagnostics.acceptedPlan ??= persistedPlanSummary();
    await testInfo.attach("active-parent-acceptance-diagnostics", {
      body: JSON.stringify(diagnostics),
      contentType: "application/json",
    });
    if (process.env.PI_DECK_E2E_KEEP_REAL_SMOKE_ARTIFACTS !== "1") {
      fs.rmSync(root, { recursive: true, force: true });
    }
  }
});

test("real Pi production routing plans multiple private task sessions without bridge election", async () => {
  test.setTimeout(
    Number(process.env.PI_DECK_E2E_REAL_SMOKE_TIMEOUT_MS ?? 300_000),
  );
  const piBinary = requirePiBinary();

  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pi-deck-real-planner-"));
  const userDataDir = path.join(root, "user-data");
  const piDeckHome = path.join(root, "pideck-home");
  const sessionDir = path.join(root, "sessions");
  const projectCwd = path.join(root, "project");
  const scopeName = "Parallel production smoke";
  const prompt =
    "Run exactly three independent tasks in parallel: task one replies with exactly ALPHA, task two replies with exactly BETA, and task three replies with exactly GAMMA. Then report their combined result.";
  for (const directory of [userDataDir, piDeckHome, sessionDir, projectCwd])
    fs.mkdirSync(directory, { recursive: true });

  const env: NodeJS.ProcessEnv = {
    PI_DECK_BACKEND: "real",
    PI_DECK_PI_BINARY: piBinary,
    PI_DECK_USER_DATA_DIR: userDataDir,
    PI_DECK_HOME: piDeckHome,
    PI_CODING_AGENT_SESSION_DIR: sessionDir,
    PI_DECK_PROJECT_CWD: projectCwd,
    // Deliberately omit the deck_delegate harness and routing fixture. This
    // test must exercise the production model-backed planner.
  };

  let durableParent:
    | {
        sessionFile: string;
        sessionId: string | undefined;
        title: string;
        messageCount: number;
      }
    | undefined;
  let workspaceId: string | undefined;
  let parentActivityItemId: string | undefined;
  try {
    const { app, page } = await launchPiDeck(env);
    try {
      await expectHealthyPreload(page);
      // A named workspace exposes the scoped Work assertion without an extra
      // model prompt.
      await page.getByRole("button", { name: "New workspace…" }).click();
      const workspaceDialog = page.getByTestId("workspace-create-dialog");
      await expect(workspaceDialog).toBeVisible();
      await workspaceDialog.getByLabel("Workspace name").fill(scopeName);
      await workspaceDialog
        .getByRole("button", { name: "Create workspace" })
        .click();
      const scopeWorkspace = page.getByRole("button", {
        name: `Workspace: ${scopeName}`,
      });
      await expect(scopeWorkspace).toHaveAttribute("aria-current", "page");
      workspaceId = await page.evaluate(async () => {
        const active = await window.piDeck.workspaces.getActive();
        if (!active.activeWorkspace) throw new Error("No active workspace");
        return active.activeWorkspace.id;
      });
      await sidebarNewSessionButton(page).click();
      await expect(page.getByLabel("Prompt text")).toBeVisible();
      await page
        .getByRole("button", { name: "Parallel multitasking: Off" })
        .click();
      await expect(page.getByLabel("Prompt destination")).toHaveValue(
        "newTaskSession",
      );
      await page.evaluate(() => {
        const testWindow = window as typeof window & {
          __realPlannerStates?: Array<{
            tasks: Array<{
              taskNumber: number;
              lifecycle: string;
            }>;
          }>;
          __stopRealPlannerStates?: () => void;
        };
        testWindow.__stopRealPlannerStates?.();
        testWindow.__realPlannerStates = [];
        testWindow.__stopRealPlannerStates = window.piDeck.multitask.onState(
          (state) => testWindow.__realPlannerStates?.push(state),
        );
      });

      await page.getByLabel("Prompt text").fill(prompt);
      await page.getByRole("button", { name: "Send" }).click();

      await expect
        .poll(
          () =>
            page.evaluate(() => {
              const states =
                (
                  window as typeof window & {
                    __realPlannerStates?: Array<{
                      tasks: Array<{
                        taskNumber: number;
                        lifecycle: string;
                      }>;
                    }>;
                  }
                ).__realPlannerStates ?? [];
              return Math.max(0, ...states.map((state) => state.tasks.length));
            }),
          {
            timeout: Number(
              process.env.PI_DECK_E2E_REAL_DELEGATE_TIMEOUT_MS ?? 180_000,
            ),
          },
        )
        .toBe(3);
      await expect
        .poll(
          () =>
            page.evaluate(() => {
              const states =
                (
                  window as typeof window & {
                    __realPlannerStates?: Array<{
                      tasks: Array<{ lifecycle: string }>;
                    }>;
                  }
                ).__realPlannerStates ?? [];
              return states.some(
                (state) =>
                  state.tasks.length === 3 &&
                  state.tasks.every((task) => task.lifecycle === "completed"),
              );
            }),
          {
            timeout: Number(
              process.env.PI_DECK_E2E_REAL_DELEGATE_TIMEOUT_MS ?? 180_000,
            ),
          },
        )
        .toBe(true);

      const timeline = page.getByLabel("Chat / Agent Timeline");
      await expect(timeline.getByText(prompt, { exact: true })).toBeVisible();
      const synthesizedAnswer = timeline.locator(".assistant-message").last();
      await expect(synthesizedAnswer).toContainText(/ALPHA/i, {
        timeout: 180_000,
      });
      await expect(synthesizedAnswer).toContainText(/BETA/i);
      await expect(synthesizedAnswer).toContainText(/GAMMA/i);
      await expect(
        page.getByRole("region", { name: "Parallel task sessions" }),
      ).toHaveCount(0, { timeout: 180_000 });
      const liveParentRow = page.locator(".session-list .session-item").first();
      await expect(page.locator(".session-list .session-item")).toHaveCount(1);
      await expect(liveParentRow.locator(".session-title-copy")).toHaveText(
        /^Run exactly three independent tasks in parallel:/,
      );
      await expect(liveParentRow).not.toContainText(/^Task-session synthesis/i);
      await expect
        .poll(() => listJsonlFiles(sessionDir).length, {
          message: "Private planner/task workers must not persist sessions",
          timeout: 30_000,
        })
        .toBe(1);

      const activeParentSnapshot = await page.evaluate(async () => {
        const snapshot = await window.piDeck.chat.getSnapshot();
        return {
          sessionFile: snapshot.state.sessionFile,
          sessionId: snapshot.state.sessionId,
        };
      });
      expect(activeParentSnapshot).toMatchObject({
        sessionFile: expect.any(String),
        sessionId: expect.any(String),
      });
      expect(fs.realpathSync(activeParentSnapshot.sessionFile!)).toBe(
        activeParentSnapshot.sessionFile,
      );

      await page.getByRole("button", { name: "Refresh sessions" }).click();
      await expect
        .poll(
          () =>
            page.evaluate(async (id) => {
              const listed = await window.piDeck.chat.listSessions({
                workspaceId: id,
              });
              return listed.sessions.length;
            }, workspaceId!),
          { timeout: 30_000 },
        )
        .toBe(1);
      durableParent = await page.evaluate(async (id) => {
        const listed = await window.piDeck.chat.listSessions({
          workspaceId: id,
        });
        if (listed.sessions.length !== 1) {
          throw new Error("Expected exactly one backend parent session");
        }
        const [parent] = listed.sessions;
        if (parent === undefined) {
          throw new Error("Expected the sole backend session to be the parent");
        }
        return {
          sessionFile: parent.sessionFile,
          sessionId: parent.sessionId,
          title: parent.title,
          messageCount: parent.messageCount,
        };
      }, workspaceId);
      expect(durableParent).toMatchObject({
        sessionFile: expect.any(String),
        sessionId: expect.any(String),
      });
      expect(durableParent!.title).toMatch(
        /^Run exactly three independent tasks in parallel:/,
      );
      expect(durableParent!.title).not.toMatch(/^Task-session synthesis/i);
      expect(durableParent!.messageCount).toBeGreaterThan(0);
      expect(durableParent!.sessionFile).toBe(activeParentSnapshot.sessionFile);
      expect(durableParent!.sessionId).toBe(activeParentSnapshot.sessionId);
      expect(fs.realpathSync(durableParent!.sessionFile)).toBe(
        fs.realpathSync(listJsonlFiles(sessionDir)[0]!),
      );
      const sidebar = page.getByLabel("Sessions", { exact: true });
      await expect(
        sidebar.getByRole("button", {
          name: `Session: ${durableParent!.title}`,
          exact: true,
        }),
      ).toHaveCount(1);
      await page.getByRole("button", { name: /^All Work/ }).click();
      await expectAllWorkLaunch(page);
      const allWorkRows = page.locator(".activity-inbox-row");
      await expect(allWorkRows).toHaveCount(1);
      await expect(allWorkRows.locator(".activity-inbox-row-title")).toHaveText(
        durableParent!.title,
      );
      parentActivityItemId = await allWorkRows
        .first()
        .getAttribute("data-activity-item-id");
      expect(parentActivityItemId).toEqual(expect.any(String));
      await scopeWorkspace.click();
      await expect(
        page.locator(
          `.workspace[data-primary-view="work"][data-work-scope="${workspaceId}"]`,
        ),
      ).toBeVisible();
      const scopedWorkRows = page.locator(".activity-inbox-row");
      await expect(scopedWorkRows).toHaveCount(1);
      await expect(
        scopedWorkRows.locator(".activity-inbox-row-title"),
      ).toHaveText(durableParent!.title);
      await expect(scopedWorkRows.first()).toHaveAttribute(
        "data-activity-item-id",
        parentActivityItemId!,
      );
      await page.getByRole("button", { name: /^All Work/ }).click();
      await expectAllWorkLaunch(page);
      const refreshedAllWorkRows = page.locator(".activity-inbox-row");
      await expect(refreshedAllWorkRows).toHaveCount(1);
      await expect(refreshedAllWorkRows.first()).toHaveAttribute(
        "data-activity-item-id",
        parentActivityItemId!,
      );
      await expect(
        refreshedAllWorkRows.locator(".activity-inbox-row-title"),
      ).toHaveText(durableParent!.title);
      await expect(sidebar.locator(".session-item")).toHaveCount(1);
    } finally {
      await page.evaluate(() => {
        (
          window as typeof window & {
            __stopRealPlannerStates?: () => void;
          }
        ).__stopRealPlannerStates?.();
      });
      await app.close();
    }

    const restarted = await launchPiDeck(env);
    try {
      await expectHealthyPreload(restarted.page);
      await expectAllWorkLaunch(restarted.page);
      const rediscovered = await restarted.page.evaluate(async (id) => {
        const listed = await window.piDeck.chat.listSessions({
          workspaceId: id,
        });
        if (listed.sessions.length !== 1) {
          throw new Error("Expected exactly one rediscovered backend parent");
        }
        const [parent] = listed.sessions;
        if (parent === undefined) {
          throw new Error(
            "Expected the sole rediscovered session to be the parent",
          );
        }
        return {
          sessionFile: parent.sessionFile,
          sessionId: parent.sessionId,
          title: parent.title,
          messageCount: parent.messageCount,
        };
      }, workspaceId!);
      expect(rediscovered).toEqual(durableParent);
      expect(rediscovered.title).toMatch(
        /^Run exactly three independent tasks in parallel:/,
      );
      expect(rediscovered.title).not.toMatch(/^Task-session synthesis/i);
      const restartedSidebar = restarted.page.getByLabel("Sessions", {
        exact: true,
      });
      await expect(restartedSidebar.locator(".session-item")).toHaveCount(1);
      await expect(
        restartedSidebar.locator(".session-item .session-title-copy"),
      ).toHaveText(/^Run exactly three independent tasks in parallel:/);
      await expect(
        restartedSidebar.getByRole("button", {
          name: `Session: ${durableParent!.title}`,
          exact: true,
        }),
      ).toHaveCount(1);
      const restartedAllWorkRows = restarted.page.locator(
        ".activity-inbox-row",
      );
      // Completed Work is durable; after relaunch the completed parent remains
      // resumable from the sidebar/listSessions and visible in Work.
      await expect(restartedAllWorkRows).toHaveCount(1);
      await expect(
        restartedAllWorkRows.locator(".activity-inbox-row-title"),
      ).toHaveText(durableParent!.title);
      await expect(restartedAllWorkRows.first()).toHaveAttribute(
        "data-activity-item-id",
        parentActivityItemId!,
      );
      await restarted.page
        .getByRole("button", { name: `Workspace: ${scopeName}` })
        .click();
      await expect(
        restarted.page.locator(
          `.workspace[data-primary-view="work"][data-work-scope="${workspaceId}"]`,
        ),
      ).toBeVisible();
      const restartedScopedWorkRows = restarted.page.locator(
        ".activity-inbox-row",
      );
      await expect(restartedScopedWorkRows).toHaveCount(1);
      await expect(
        restartedScopedWorkRows.locator(".activity-inbox-row-title"),
      ).toHaveText(durableParent!.title);
      await expect(restartedScopedWorkRows.first()).toHaveAttribute(
        "data-activity-item-id",
        parentActivityItemId!,
      );
      await expect
        .poll(() => listJsonlFiles(sessionDir).length, {
          message: "Restart must preserve exactly one parent JSONL session",
          timeout: 30_000,
        })
        .toBe(1);
      await restartedSidebar.locator(".session-item").first().click();
      const restartedAssistantMessage = restarted.page
        .getByLabel("Chat / Agent Timeline")
        .locator(".assistant-message")
        .last();
      await expect(restartedAssistantMessage).toContainText(/ALPHA/i);
      await expect(restartedAssistantMessage).toContainText(/BETA/i);
      await expect(restartedAssistantMessage).toContainText(/GAMMA/i);
    } finally {
      await restarted.app.close();
    }
  } finally {
    if (process.env.PI_DECK_E2E_KEEP_REAL_SMOKE_ARTIFACTS !== "1")
      fs.rmSync(root, { recursive: true, force: true });
  }
});
