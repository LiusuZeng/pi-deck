import { expect, test, type Page } from "@playwright/test";
import { _electron as electron, type ElectronApplication } from "playwright";
import electronPath from "electron";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const repoRoot = path.resolve(__dirname, "..");
const mainEntry = path.join(repoRoot, "dist/main/main.js");

function fakePiBinary(
  root: string,
  promptScenario?: "error",
  args: readonly string[] = [],
): string {
  const binary = path.join(root, "fake-pi.js");
  const scenarioArgs = [
    ...(promptScenario ? ["--prompt-scenario", promptScenario] : []),
    ...args,
  ]
    .map((arg) => `process.argv.push(${JSON.stringify(arg)});`)
    .join("\n");
  fs.writeFileSync(
    binary,
    `#!/usr/bin/env node\nif (process.argv.includes("--version")) { console.log("v42.5.0"); process.exit(0); }\nif (process.argv.includes("--list-models")) { console.log("provider  model       context  max-out  thinking  images"); console.log("fake-provider  fake-model  128K     32K      yes       yes"); process.exit(0); }\n${scenarioArgs}require(${JSON.stringify(path.join(repoRoot, "dist/main/pi/fakeRpc/fakeRpcServer.js"))});\n`,
    { mode: 0o755 },
  );
  return binary;
}

async function launch(
  env: NodeJS.ProcessEnv,
): Promise<{ app: ElectronApplication; page: Page }> {
  const app = await electron.launch({
    executablePath: electronPath as unknown as string,
    args: [mainEntry],
    cwd: repoRoot,
    env: {
      ...process.env,
      PI_DECK_E2E_HIDE_WINDOWS: "1",
      ...env,
    },
  });
  const page = await app.firstWindow();
  await page.waitForLoadState("domcontentloaded");
  await expect(
    page.locator('.workspace[data-load-state="ready"]'),
  ).toBeVisible();
  return { app, page };
}

function seedWorkflowStore(
  piDeckHome: string,
  store: unknown,
): { storeFile: string; bytes: Buffer } {
  fs.mkdirSync(piDeckHome, { recursive: true });
  const bytes = Buffer.from(`${JSON.stringify(store, null, 2)}\n`);
  const storeFile = path.join(piDeckHome, "workflows.json");
  fs.writeFileSync(storeFile, bytes);
  return { storeFile, bytes };
}

async function expectWorkflowStoreUnavailable(page: Page): Promise<void> {
  await page.getByRole("button", { name: "Agent Workflows" }).click();
  await expect(page.getByRole("alert")).toContainText(
    /workflow.*(?:unavailable|unsupported)|(?:unavailable|unsupported).*workflow/i,
  );
}

const graphWorkflowIds = {
  workflow: "00000000-0000-4000-8000-000000000001",
  human: "00000000-0000-4000-8000-000000000002",
  worker: "00000000-0000-4000-8000-000000000003",
  trueRoute: "00000000-0000-4000-8000-000000000004",
  falseRoute: "00000000-0000-4000-8000-000000000005",
  endRoute: "00000000-0000-4000-8000-000000000006",
};

const navigationWorkflowIds = {
  workflow: "20000000-0000-4000-8000-000000000001",
  first: "20000000-0000-4000-8000-000000000002",
  second: "20000000-0000-4000-8000-000000000003",
  third: "20000000-0000-4000-8000-000000000004",
  firstRoute: "20000000-0000-4000-8000-000000000005",
  firstFalseRoute: "20000000-0000-4000-8000-000000000006",
  secondRoute: "20000000-0000-4000-8000-000000000007",
  secondFalseRoute: "20000000-0000-4000-8000-000000000008",
  endRoute: "20000000-0000-4000-8000-000000000009",
  endFalseRoute: "20000000-0000-4000-8000-000000000010",
};

const identityWorkflowIds = {
  workflow: "10000000-0000-4000-8000-000000000001",
  source: "10000000-0000-4000-8000-000000000002",
  fanout: "10000000-0000-4000-8000-000000000003",
  managedWorker: "10000000-0000-4000-8000-000000000004",
  target: "10000000-0000-4000-8000-000000000005",
  sourceRoute: "10000000-0000-4000-8000-000000000006",
  targetRoute: "10000000-0000-4000-8000-000000000007",
};

function graphEnvironment(
  root: string,
  promptScenario?: "error",
  fakeArgs: readonly string[] = [],
): NodeJS.ProcessEnv {
  const projectCwd = path.join(root, "project");
  const agentDir = path.join(root, "agent");
  fs.mkdirSync(projectCwd, { recursive: true });
  fs.mkdirSync(agentDir, { recursive: true });
  return {
    PI_DECK_BACKEND: "real",
    PI_DECK_PI_BINARY: fakePiBinary(root, promptScenario, fakeArgs),
    PI_DECK_PROJECT_CWD: projectCwd,
    PI_CODING_AGENT_DIR: agentDir,
    PI_DECK_HOME: path.join(root, "pideck-home"),
    PI_DECK_USER_DATA_DIR: path.join(root, "user-data"),
  };
}

async function createGraphWorkflow(
  page: Page,
  kind: "human" | "worker",
): Promise<void> {
  await page.evaluate(
    async ({ ids, kind }) => {
      const active = await window.piDeck.workspaces.getActive();
      if (!active.activeWorkspace) throw new Error("No active workspace");
      const workflow =
        kind === "human"
          ? {
              format: "pi-deck.agent-workflow" as const,
              schemaVersion: 2 as const,
              id: ids.workflow,
              revision: 1,
              name: "Live graph acceptance",
              inputs: [],
              entryNodeId: ids.human,
              nodes: [
                {
                  id: ids.human,
                  name: "Release approval",
                  role: "human" as const,
                  config: {
                    interaction: "approval" as const,
                    prompt: "Ship this graph?",
                  },
                },
              ],
              relationships: [
                {
                  id: ids.trueRoute,
                  from: ids.human,
                  when: { equals: true },
                  to: { end: "approved" },
                },
                {
                  id: ids.falseRoute,
                  from: ids.human,
                  when: { equals: false },
                  to: { end: "rejected" },
                },
              ],
            }
          : {
              format: "pi-deck.agent-workflow" as const,
              schemaVersion: 2 as const,
              id: ids.workflow,
              revision: 1,
              name: "Failing live graph",
              inputs: [],
              entryNodeId: ids.worker,
              nodes: [
                {
                  id: ids.worker,
                  name: "Unreliable worker",
                  role: "worker" as const,
                  config: { instructions: "Fail for this acceptance test." },
                  execution: { maxAttempts: 2 },
                },
              ],
              relationships: [
                { id: ids.endRoute, from: ids.worker, to: { end: "done" } },
              ],
            };
      await window.piDeck.workflows.createWorkflow({
        workspaceId: active.activeWorkspace.id,
        scopeWorkspaceId: null,
        workflow,
      });
    },
    { ids: graphWorkflowIds, kind },
  );
}

async function createNavigableGraphWorkflow(page: Page): Promise<void> {
  await page.evaluate(async (ids) => {
    const active = await window.piDeck.workspaces.getActive();
    if (!active.activeWorkspace) throw new Error("No active workspace");
    await window.piDeck.workflows.createWorkflow({
      workspaceId: active.activeWorkspace.id,
      scopeWorkspaceId: null,
      workflow: {
        format: "pi-deck.agent-workflow" as const,
        schemaVersion: 2 as const,
        id: ids.workflow,
        revision: 1,
        name: "Narrow graph navigation acceptance",
        inputs: [],
        entryNodeId: ids.first,
        nodes: [
          {
            id: ids.first,
            name: "First approval",
            role: "human" as const,
            config: { interaction: "approval" as const, prompt: "Continue?" },
          },
          {
            id: ids.second,
            name: "Second approval",
            role: "human" as const,
            config: { interaction: "approval" as const, prompt: "Continue?" },
          },
          {
            id: ids.third,
            name: "Final approval",
            role: "human" as const,
            config: { interaction: "approval" as const, prompt: "Finish?" },
          },
        ],
        relationships: [
          {
            id: ids.firstRoute,
            from: ids.first,
            when: { equals: true },
            to: { nodeId: ids.second },
          },
          {
            id: ids.firstFalseRoute,
            from: ids.first,
            when: { equals: false },
            to: { end: "rejected" },
          },
          {
            id: ids.secondRoute,
            from: ids.second,
            when: { equals: true },
            to: { nodeId: ids.third },
          },
          {
            id: ids.secondFalseRoute,
            from: ids.second,
            when: { equals: false },
            to: { end: "rejected" },
          },
          {
            id: ids.endRoute,
            from: ids.third,
            when: { equals: true },
            to: { end: "approved" },
          },
          {
            id: ids.endFalseRoute,
            from: ids.third,
            when: { equals: false },
            to: { end: "rejected" },
          },
        ],
      },
    });
  }, navigationWorkflowIds);
}

async function openAndStartOnlyWorkflow(page: Page): Promise<string> {
  await page.getByRole("button", { name: "Agent Workflows" }).click();
  await page.getByRole("button", { name: "Start run" }).click();
  await expect(
    page.getByRole("region", { name: "Workflow run" }),
  ).toBeVisible();
  await expect
    .poll(async () =>
      page.evaluate(async () => {
        const active = await window.piDeck.workspaces.getActive();
        if (!active.activeWorkspace) return 0;
        return (
          await window.piDeck.workflows.canonicalListRuns({
            workspaceId: active.activeWorkspace.id,
          })
        ).length;
      }),
    )
    .toBeGreaterThan(0);
  return page.evaluate(async () => {
    const active = await window.piDeck.workspaces.getActive();
    if (!active.activeWorkspace) throw new Error("No active workspace");
    const listed = await window.piDeck.workflows.canonicalListRuns({
      workspaceId: active.activeWorkspace.id,
    });
    return listed[0]!.id;
  });
}

test("workflow API creates a template, starts a fake run, and persists both across reopen", async () => {
  const root = fs.mkdtempSync(
    path.join(os.tmpdir(), "pi-deck-e2e-agent-workflow-"),
  );
  const projectCwd = path.join(root, "project");
  const agentDir = path.join(root, "agent");
  const env: NodeJS.ProcessEnv = {
    PI_DECK_BACKEND: "real",
    PI_DECK_PI_BINARY: fakePiBinary(root),
    PI_DECK_PROJECT_CWD: projectCwd,
    PI_CODING_AGENT_DIR: agentDir,
    PI_DECK_HOME: path.join(root, "pideck-home"),
    PI_DECK_USER_DATA_DIR: path.join(root, "user-data"),
  };
  fs.mkdirSync(projectCwd, { recursive: true });
  fs.mkdirSync(agentDir, { recursive: true });

  let app: ElectronApplication | undefined;
  try {
    ({ app } = await launch(env));
    const page = await app.firstWindow();
    const created = await page.evaluate(async () => {
      const active = await window.piDeck.workspaces.getActive();
      if (active.activeWorkspace === undefined)
        throw new Error("No active workspace");
      const template = await window.piDeck.workflows.createTemplate({
        name: "Release workflow E2E",
        inputs: [],
        steps: [
          {
            id: "root",
            name: "Root worker",
            kind: "agent",
            promptParts: [
              { type: "text", text: "Reply with a release check." },
            ],
            inputPolicy: {
              includeWorkflowContext: false,
              includeParentFinalAnswer: false,
              includeParentSummary: false,
              includeParentTranscript: false,
            },
            startPolicy: "auto",
          },
        ],
        transitions: [],
      });
      const run = await window.piDeck.workflows.startRun({
        templateId: template.id,
        workspaceId: active.activeWorkspace.id,
        inputs: {},
      });
      return {
        templateId: template.id,
        templateScope: template.workspaceId,
        runId: run.id,
        workspaceId: active.activeWorkspace.id,
      };
    });

    await expect
      .poll(
        async () =>
          page.evaluate(async ({ runId, workspaceId }) => {
            const listed = await window.piDeck.workflows.listRuns({
              workspaceId,
            });
            const run = listed.runs.find((candidate) => candidate.id === runId);
            return run?.stepRuns[0]?.status;
          }, created),
        { timeout: 20_000 },
      )
      .toBe("completed");

    const persisted = await page.evaluate(
      async ({ templateId, runId, workspaceId }) => {
        const template = await window.piDeck.workflows.getTemplate({
          templateId,
        });
        const run = await window.piDeck.workflows.getRun({ runId });
        const listed = await window.piDeck.workflows.listRuns({ workspaceId });
        return {
          templateName: template.name,
          runId: run.id,
          listedRunIds: listed.runs.map((item) => item.id),
          rootStatus: run.stepRuns[0]?.status,
        };
      },
      created,
    );
    expect(created.templateScope).toBeUndefined();
    expect(persisted).toMatchObject({
      templateName: "Release workflow E2E",
      runId: created.runId,
      rootStatus: "completed",
    });
    expect(persisted.listedRunIds).toContain(created.runId);

    await app.close();
    app = undefined;
    ({ app } = await launch(env));
    const reopened = await app.firstWindow().then((page) =>
      page.evaluate(async ({ templateId, runId, workspaceId }) => {
        const templates = await window.piDeck.workflows.listTemplates();
        const runs = await window.piDeck.workflows.listRuns({ workspaceId });
        return {
          templateIds: templates.templates.map((item) => item.id),
          runIds: runs.runs.map((item) => item.id),
          run: await window.piDeck.workflows.getRun({ runId }),
        };
      }, created),
    );
    expect(reopened.templateIds).toContain(created.templateId);
    expect(reopened.runIds).toContain(created.runId);
    expect(reopened.run.stepRuns[0]?.status).toBe("completed");
  } finally {
    await app?.close().catch(() => undefined);
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("live graph subscribes, renders a human conditional route, and completes after approval", async () => {
  const root = fs.mkdtempSync(
    path.join(os.tmpdir(), "pi-deck-e2e-live-graph-"),
  );
  let app: ElectronApplication | undefined;
  try {
    ({ app } = await launch(graphEnvironment(root)));
    const page = await app.firstWindow();
    await createGraphWorkflow(page, "human");
    const runId = await openAndStartOnlyWorkflow(page);
    const graph = page.locator('[aria-label="Live workflow execution graph"]');
    await expect(graph).toBeVisible();
    await expect(graph.locator(".is-waiting_human")).toBeVisible();
    await expect(
      graph.locator(`[data-workflow-node-id="${graphWorkflowIds.human}"]`),
    ).toHaveAttribute("aria-pressed", "false");
    await expect
      .poll(() =>
        page.evaluate(
          async ({ runId, nodeId }) => {
            const snapshot = await window.piDeck.workflows.graphGetSnapshot({
              runId,
            });
            return snapshot.nodes.find((node) => node.nodeId === nodeId)
              ?.aggregateStatus;
          },
          { runId, nodeId: graphWorkflowIds.human },
        ),
      )
      .toBe("waiting_human");

    await page.evaluate(() => {
      const target = window as Window & {
        graphEvents?: unknown[];
        stopGraphEvents?: () => void;
      };
      target.graphEvents = [];
      target.stopGraphEvents = window.piDeck.workflows.onGraphEvent((event) =>
        target.graphEvents?.push(event),
      );
    });
    await page.getByRole("button", { name: "Approve" }).click();
    const liveStatus = page
      .getByRole("region", { name: "Workflow run" })
      .locator('p[aria-live="polite"]');
    await expect(liveStatus).toHaveText(
      "Status: Completed · Outcome: approved",
    );
    await expect
      .poll(() =>
        page.evaluate(
          ({ runId, routeId }) => {
            const target = window as Window & {
              graphEvents?: Array<{
                runId: string;
                revision: number;
                snapshot: {
                  edges: Array<{ relationshipId: string; status?: string }>;
                };
              }>;
            };
            return (
              target.graphEvents?.some(
                (event) =>
                  event.runId === runId &&
                  event.revision > 1 &&
                  event.snapshot.edges.some(
                    (edge) =>
                      edge.relationshipId === routeId &&
                      edge.status === "taken",
                  ),
              ) ?? false
            );
          },
          { runId, routeId: graphWorkflowIds.trueRoute },
        ),
      )
      .toBe(true);
    await expect
      .poll(() =>
        page.evaluate(
          async ({ runId, routeId }) => {
            const snapshot = await window.piDeck.workflows.graphGetSnapshot({
              runId,
            });
            return snapshot.edges.find(
              (edge) => edge.relationshipId === routeId,
            )?.status;
          },
          { runId, routeId: graphWorkflowIds.falseRoute },
        ),
      )
      .toBe("not_taken");
    await expect(
      graph.locator(".agent-workflow-graph-node.is-completed"),
    ).toBeVisible();
    await graph
      .locator(".agent-workflow-graph-text-alternative summary")
      .click();
    await expect(
      graph.getByRole("list", { name: "Workflow routes" }),
    ).toContainText("State: taken");
    await expect(
      graph.getByRole("list", { name: "Workflow routes" }),
    ).toContainText("State: not taken");
    await graph
      .locator(`[data-workflow-node-id="${graphWorkflowIds.human}"]`)
      .click();
    await expect(
      page.getByRole("heading", { name: "Execution details" }),
    ).toBeVisible();
    await page.evaluate(() =>
      (window as Window & { stopGraphEvents?: () => void }).stopGraphEvents?.(),
    );
  } finally {
    await app?.close().catch(() => undefined);
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("workflow graph supports keyboard traversal, text parity, and narrow-screen scrolling", async () => {
  const root = fs.mkdtempSync(
    path.join(os.tmpdir(), "pi-deck-e2e-navigable-graph-"),
  );
  let app: ElectronApplication | undefined;
  try {
    ({ app } = await launch(graphEnvironment(root)));
    const page = await app.firstWindow();
    await createNavigableGraphWorkflow(page);
    await openAndStartOnlyWorkflow(page);
    await page.setViewportSize({ width: 480, height: 700 });

    const graph = page.locator('[aria-label="Live workflow execution graph"]');
    const viewport = graph.locator(".agent-workflow-graph-viewport");
    const first = graph.locator(
      `[data-workflow-node-id="${navigationWorkflowIds.first}"]`,
    );
    const second = graph.locator(
      `[data-workflow-node-id="${navigationWorkflowIds.second}"]`,
    );
    await expect(viewport).toBeVisible();
    await viewport.focus();
    await expect(viewport).toBeFocused();
    await expect(viewport).toHaveAttribute(
      "aria-label",
      /Right or Down.*Left or Up/,
    );
    await page.keyboard.press("ArrowRight");
    await expect(second).toBeFocused();
    await expect(second).toHaveAttribute("aria-pressed", "true");
    await page.keyboard.press("ArrowLeft");
    await expect(first).toBeFocused();
    await expect(first).toHaveAttribute("aria-pressed", "true");

    await graph
      .locator(".agent-workflow-graph-text-alternative summary")
      .click();
    const nodes = graph.getByRole("list", { name: "Workflow nodes" });
    const firstTextNode = nodes
      .getByRole("listitem")
      .filter({ hasText: "First approval" });
    await expect(firstTextNode).toContainText("Status: Waiting for input");
    await expect(firstTextNode).toContainText("1 occurrence");
    await expect(
      graph.locator(".agent-workflow-graph-node.is-waiting_human"),
    ).toHaveAccessibleName(/human.*First approval.*Waiting for input/i);
    await expect(
      graph.getByRole("list", { name: "Workflow routes" }),
    ).toContainText(/First approval.*true.*State: active.*Second approval/);

    await expect
      .poll(() =>
        page.evaluate(
          () => document.documentElement.scrollWidth <= window.innerWidth,
        ),
      )
      .toBe(true);
    await expect
      .poll(() =>
        viewport.evaluate(
          (element) => element.scrollWidth > element.clientWidth,
        ),
      )
      .toBe(true);
    await viewport.evaluate((element) => {
      element.scrollLeft = element.scrollWidth;
    });
    await expect
      .poll(() =>
        viewport.evaluate((container, lastNodeId) => {
          const node = container.querySelector<HTMLElement>(
            `[data-workflow-node-id="${lastNodeId}"]`,
          );
          if (!node) return false;
          const viewportBox = container.getBoundingClientRect();
          const nodeBox = node.getBoundingClientRect();
          return (
            nodeBox.left >= viewportBox.left &&
            nodeBox.right <= viewportBox.right
          );
        }, navigationWorkflowIds.third),
      )
      .toBe(true);
  } finally {
    await app?.close().catch(() => undefined);
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("live graph shows cancellation from a waiting human gate", async () => {
  const root = fs.mkdtempSync(
    path.join(os.tmpdir(), "pi-deck-e2e-cancel-graph-"),
  );
  let app: ElectronApplication | undefined;
  try {
    ({ app } = await launch(graphEnvironment(root)));
    const page = await app.firstWindow();
    await createGraphWorkflow(page, "human");
    const runId = await openAndStartOnlyWorkflow(page);
    await expect(page.getByText("Waiting for your input")).toBeVisible();
    await page.getByRole("button", { name: "Stop run" }).click();
    await expect(page.getByText("Status: Stopped")).toBeVisible();
    await expect
      .poll(() =>
        page.evaluate(async (id) => {
          const snapshot = await window.piDeck.workflows.graphGetSnapshot({
            runId: id,
          });
          return {
            runStatus: snapshot.runStatus,
            node: snapshot.nodes[0]?.aggregateStatus,
          };
        }, runId),
      )
      .toEqual({ runStatus: "stopped", node: "cancelled" });
  } finally {
    await app?.close().catch(() => undefined);
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("Stop then Retry keeps a Human checkpoint answerable and completes exactly once", async () => {
  const root = fs.mkdtempSync(
    path.join(os.tmpdir(), "pi-deck-e2e-stop-retry-human-"),
  );
  let app: ElectronApplication | undefined;
  try {
    ({ app } = await launch(graphEnvironment(root)));
    const page = await app.firstWindow();
    await createGraphWorkflow(page, "human");
    const runId = await openAndStartOnlyWorkflow(page);
    await expect(page.getByText("Waiting for your input")).toBeVisible();
    await page.getByRole("button", { name: "Stop run" }).click();
    await expect(page.getByText("Status: Stopped")).toBeVisible();
    await page
      .locator(`[data-workflow-node-id="${graphWorkflowIds.human}"]`)
      .click();
    await page.getByRole("button", { name: "Retry attempt 1" }).click();
    await expect(
      page.getByRole("heading", { name: "Waiting for your input" }),
    ).toBeVisible();
    const approve = page.getByRole("button", { name: "Approve" });
    await approve.evaluate((button) => {
      button.click();
      button.click();
    });
    await expect(
      page.locator(".workflow-page-heading").getByText("Status: Completed"),
    ).toBeVisible();
    await expect
      .poll(() =>
        page.evaluate(async (id) => {
          const run = await window.piDeck.workflows.canonicalGetRun({
            runId: id,
          });
          return run.occurrences.map((item) => ({
            attempt: item.attempt,
            status: item.status,
            output: item.output,
          }));
        }, runId),
      )
      .toEqual([
        { attempt: 1, status: "skipped", output: undefined },
        { attempt: 2, status: "completed", output: true },
      ]);
  } finally {
    await app?.close().catch(() => undefined);
    fs.rmSync(root, { recursive: true, force: true });
  }
});

function sessionUserMessages(sessionFile: string | undefined): string[] {
  if (sessionFile === undefined) return [];
  return fs
    .readFileSync(sessionFile, "utf8")
    .split(/\r?\n/)
    .filter((line) => line.trim().length > 0)
    .map(
      (line) =>
        JSON.parse(line) as { message?: { role?: string; content?: unknown } },
    )
    .filter((record) => record.message?.role === "user")
    .map((record) => String(record.message?.content ?? ""));
}

test("Stop then Retry resumes a cancelled worker and completes its replacement", async () => {
  const root = fs.mkdtempSync(
    path.join(os.tmpdir(), "pi-deck-e2e-stop-retry-resume-"),
  );
  let app: ElectronApplication | undefined;
  try {
    ({ app } = await launch(
      graphEnvironment(root, undefined, ["--stream-delay-ms", "3000"]),
    ));
    const page = await app.firstWindow();
    await createGraphWorkflow(page, "worker");
    const runId = await openAndStartOnlyWorkflow(page);
    await expect
      .poll(
        () =>
          page.evaluate(
            async (id) =>
              (await window.piDeck.workflows.canonicalGetRun({ runId: id }))
                .occurrences[0]?.status,
            runId,
          ),
        { timeout: 20_000 },
      )
      .toBe("running");

    await page.getByRole("button", { name: "Stop run" }).click();
    await expect(page.getByText("Status: Stopped")).toBeVisible();
    await page
      .locator(`[data-workflow-node-id="${graphWorkflowIds.worker}"]`)
      .click();
    const history = page.locator(`#workflow-node-${graphWorkflowIds.worker}`);
    await history.getByRole("button", { name: "Retry attempt 1" }).click();
    await expect(
      history.getByText("Iteration 1 · Attempt 2", { exact: true }),
    ).toBeVisible();
    await expect(page.getByText("Status: Running")).toBeVisible();

    await expect
      .poll(
        () =>
          page.evaluate(async (id) => {
            const run = await window.piDeck.workflows.canonicalGetRun({
              runId: id,
            });
            return {
              status: run.status,
              attempts: run.occurrences.map((item) => ({
                attempt: item.attempt,
                status: item.status,
              })),
            };
          }, runId),
        { timeout: 20_000 },
      )
      .toEqual({
        status: "completed",
        attempts: [
          { attempt: 1, status: "skipped" },
          { attempt: 2, status: "completed" },
        ],
      });
    await expect(
      page.locator(".workflow-page-heading").getByText("Status: Completed"),
    ).toBeVisible();
  } finally {
    await app?.close().catch(() => undefined);
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("failed fake worker exposes retry and preserves its graph identity across attempts", async () => {
  const root = fs.mkdtempSync(
    path.join(os.tmpdir(), "pi-deck-e2e-retry-graph-"),
  );
  let app: ElectronApplication | undefined;
  try {
    ({ app } = await launch(graphEnvironment(root, "error")));
    const page = await app.firstWindow();
    await createGraphWorkflow(page, "worker");
    const runId = await openAndStartOnlyWorkflow(page);
    await expect(page.getByText("Status: Needs attention")).toBeVisible({
      timeout: 20_000,
    });
    const graphNode = page.locator(
      `[data-workflow-node-id="${graphWorkflowIds.worker}"]`,
    );
    await graphNode.click();
    await expect(
      page.getByRole("button", { name: "Retry attempt 1" }),
    ).toBeVisible();
    await page.getByRole("button", { name: "Retry attempt 1" }).click();
    await expect(
      page.getByText("Iteration 1 · Attempt 2", { exact: true }),
    ).toBeVisible({
      timeout: 20_000,
    });
    await expect
      .poll(() =>
        page.evaluate(
          async ({ runId, nodeId }) => {
            const snapshot = await window.piDeck.workflows.graphGetSnapshot({
              runId,
            });
            const node = snapshot.nodes.find((item) => item.nodeId === nodeId);
            return {
              status: node?.aggregateStatus,
              attempts: node?.occurrences?.map((item) => item.attempt).sort(),
            };
          },
          { runId, nodeId: graphWorkflowIds.worker },
        ),
      )
      .toEqual({ status: "failed", attempts: [1, 2] });
  } finally {
    await app?.close().catch(() => undefined);
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("a successful managed fan-out retry completes its orchestrator and run", async () => {
  const root = fs.mkdtempSync(
    path.join(os.tmpdir(), "pi-deck-e2e-managed-retry-completion-"),
  );
  const promptErrorOnceFile = path.join(root, "managed-child-failed-once");
  const ids = {
    workflow: "50000000-0000-4000-8000-000000000001",
    fanout: "50000000-0000-4000-8000-000000000002",
    managed: "50000000-0000-4000-8000-000000000003",
  };
  const orchestrationInput = "orchestrator managed context token issue-74";
  let app: ElectronApplication | undefined;
  try {
    ({ app } = await launch(
      graphEnvironment(root, undefined, [
        "--prompt-error-prefix",
        "Managed child should fail",
        "--prompt-error-once-file",
        promptErrorOnceFile,
      ]),
    ));
    const page = await app.firstWindow();
    const runId = await page.evaluate(
      async ({ ids, orchestrationInput }) => {
        const active = await window.piDeck.workspaces.getActive();
        if (!active.activeWorkspace) throw new Error("No active workspace");
        const workflow = {
          format: "pi-deck.agent-workflow" as const,
          schemaVersion: 2 as const,
          id: ids.workflow,
          revision: 1,
          name: "Managed retry context",
          inputs: [],
          entryNodeId: ids.fanout,
          nodes: [
            {
              id: ids.fanout,
              name: "Context fanout",
              role: "orchestrator" as const,
              config: {
                mode: "fanout" as const,
                agents: [ids.managed],
                maxConcurrency: 1,
                completion: "all" as const,
                input: orchestrationInput,
              },
            },
            {
              id: ids.managed,
              name: "Managed child",
              role: "worker" as const,
              managedBy: ids.fanout,
              config: { instructions: "Managed child should fail once." },
              execution: { maxAttempts: 2 },
            },
          ],
          relationships: [
            {
              id: "50000000-0000-4000-8000-000000000004",
              from: ids.fanout,
              to: { end: "done" },
            },
          ],
        };
        await window.piDeck.workflows.createWorkflow({
          workspaceId: active.activeWorkspace.id,
          scopeWorkspaceId: null,
          workflow,
        });
        const started = await window.piDeck.workflows.canonicalStartRun({
          workflowId: workflow.id,
          workspaceId: active.activeWorkspace.id,
          inputs: {},
        });
        if (started.status !== "started")
          throw new Error(`Expected canonical start, got ${started.status}`);
        return started.id;
      },
      { ids, orchestrationInput },
    );

    await page.getByRole("button", { name: "Agent Workflows" }).click();
    await page.getByRole("button", { name: "View all runs" }).click();
    await page.locator(`button[aria-label$="ID ${runId}"]`).click();
    await expect(page.getByText("Status: Needs attention")).toBeVisible({
      timeout: 20_000,
    });
    await page.locator(`[data-workflow-node-id="${ids.managed}"]`).click();
    await page.getByRole("button", { name: "Retry attempt 1" }).click();
    await expect(
      page.getByText("Iteration 1 · Attempt 2", { exact: true }),
    ).toBeVisible({ timeout: 20_000 });
    await expect
      .poll(
        () =>
          page.evaluate(
            async ({ runId, managed }) => {
              const run = await window.piDeck.workflows.canonicalGetRun({
                runId,
              });
              const attempt = run.occurrences.find(
                (item) => item.nodeId === managed && item.attempt === 2,
              );
              return attempt?.status;
            },
            { runId, managed: ids.managed },
          ),
        { timeout: 20_000 },
      )
      .toBe("completed");

    const graph = page.locator('[aria-label="Live workflow execution graph"]');
    const managedCard = graph.locator(
      `article.agent-workflow-graph-node:has(button[data-workflow-node-id="${ids.managed}"])`,
    );
    await expect(managedCard).toHaveClass(/is-completed/);
    const counts = managedCard.locator(".agent-workflow-graph-counts");
    await expect(counts).toContainText("1 completed");
    await expect(counts).toContainText("1 skipped");
    await expect(counts).toContainText("1 retry");
    await expect(
      page
        .getByRole("region", { name: "Workflow run" })
        .locator('p[aria-live="polite"]'),
    ).toHaveText("Status: Completed · Outcome: done");
    const history = page
      .locator(`#workflow-node-${ids.managed}`)
      .getByRole("list", { name: "Managed child attempt history" });
    await expect(
      history.locator("li").nth(0).locator(".workflow-step-status"),
    ).toHaveText("Skipped");
    await expect(
      history.locator("li").nth(1).locator(".workflow-step-status"),
    ).toHaveText("Completed");

    const retried = await page.evaluate(
      async ({ runId, ids }) => {
        const run = await window.piDeck.workflows.canonicalGetRun({ runId });
        const owner = run.occurrences.find(
          (item) => item.nodeId === ids.fanout,
        );
        const attempts = run.occurrences
          .filter((item) => item.nodeId === ids.managed)
          .map((item) => ({
            attempt: item.attempt,
            status: item.status,
            error: item.error,
            context: item.context,
            parentOrchestratorRunId: item.parentOrchestratorRunId,
            sessionFile: item.sessionFile,
          }))
          .sort((left, right) => left.attempt - right.attempt);
        return {
          run: {
            status: run.status,
            terminalOutcome: run.terminalOutcome,
          },
          owner: {
            id: owner?.id,
            status: owner?.status,
            output: owner?.output,
          },
          attempts,
        };
      },
      { runId, ids },
    );
    expect(retried.attempts).toEqual([
      expect.objectContaining({
        attempt: 1,
        status: "skipped",
        error: expect.any(String),
        context: [orchestrationInput],
        parentOrchestratorRunId: retried.owner.id,
      }),
      expect.objectContaining({
        attempt: 2,
        status: "completed",
        context: [orchestrationInput],
        parentOrchestratorRunId: retried.owner.id,
      }),
    ]);
    expect(retried).toMatchObject({
      run: { status: "completed", terminalOutcome: "done" },
      owner: {
        status: "completed",
        output: [expect.stringContaining("Fake response to:")],
      },
    });
    const attemptTwo = retried.attempts[1];
    expect(sessionUserMessages(attemptTwo?.sessionFile).at(-1)).toContain(
      `Context:\n${orchestrationInput}`,
    );
  } finally {
    await app?.close().catch(() => undefined);
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("retrying a cancelled managed child resumes it with its context snapshot", async () => {
  const root = fs.mkdtempSync(
    path.join(os.tmpdir(), "pi-deck-e2e-stopped-managed-retry-"),
  );
  const ids = {
    workflow: "60000000-0000-4000-8000-000000000001",
    fanout: "60000000-0000-4000-8000-000000000002",
    managed: "60000000-0000-4000-8000-000000000003",
  };
  const orchestrationInput = "stopped managed context token issue-74";
  let app: ElectronApplication | undefined;
  let page: Page | undefined;
  let runId: string | undefined;
  try {
    ({ app, page } = await launch(
      graphEnvironment(root, undefined, ["--stream-delay-ms", "30000"]),
    ));
    runId = await page.evaluate(
      async ({ ids, orchestrationInput }) => {
        const active = await window.piDeck.workspaces.getActive();
        if (!active.activeWorkspace) throw new Error("No active workspace");
        const workflow = {
          format: "pi-deck.agent-workflow" as const,
          schemaVersion: 2 as const,
          id: ids.workflow,
          revision: 1,
          name: "Stopped managed retry context",
          inputs: [],
          entryNodeId: ids.fanout,
          nodes: [
            {
              id: ids.fanout,
              name: "Context fanout",
              role: "orchestrator" as const,
              config: {
                mode: "fanout" as const,
                agents: [ids.managed],
                maxConcurrency: 1,
                completion: "all" as const,
                input: orchestrationInput,
              },
            },
            {
              id: ids.managed,
              name: "Managed child",
              role: "worker" as const,
              managedBy: ids.fanout,
              config: { instructions: "Keep streaming until stopped." },
              execution: { maxAttempts: 2 },
            },
          ],
          relationships: [
            {
              id: "60000000-0000-4000-8000-000000000004",
              from: ids.fanout,
              to: { end: "done" },
            },
          ],
        };
        await window.piDeck.workflows.createWorkflow({
          workspaceId: active.activeWorkspace.id,
          scopeWorkspaceId: null,
          workflow,
        });
        const started = await window.piDeck.workflows.canonicalStartRun({
          workflowId: workflow.id,
          workspaceId: active.activeWorkspace.id,
          inputs: {},
        });
        if (started.status !== "started")
          throw new Error(`Expected canonical start, got ${started.status}`);
        return started.id;
      },
      { ids, orchestrationInput },
    );

    await page.getByRole("button", { name: "Agent Workflows" }).click();
    await page.getByRole("button", { name: "View all runs" }).click();
    await page.locator(`button[aria-label$="ID ${runId}"]`).click();
    await expect
      .poll(
        () =>
          page!.evaluate(
            async ({ runId, managed }) => {
              const run = await window.piDeck.workflows.canonicalGetRun({
                runId,
              });
              const child = run.occurrences.find(
                (item) => item.nodeId === managed && item.attempt === 1,
              );
              return child?.status === "running" && Boolean(child.sessionFile);
            },
            { runId, managed: ids.managed },
          ),
        { timeout: 20_000 },
      )
      .toBe(true);

    await page.getByRole("button", { name: "Stop run" }).click();
    await expect
      .poll(
        () =>
          page!.evaluate(
            async ({ runId, managed }) => {
              const run = await window.piDeck.workflows.canonicalGetRun({
                runId,
              });
              return {
                status: run.status,
                child: run.occurrences.find(
                  (item) => item.nodeId === managed && item.attempt === 1,
                )?.status,
              };
            },
            { runId, managed: ids.managed },
          ),
        { timeout: 20_000 },
      )
      .toEqual({ status: "stopped", child: "cancelled" });

    await page.locator(`[data-workflow-node-id="${ids.managed}"]`).click();
    const childHistory = page.locator(`#workflow-node-${ids.managed}`);
    await childHistory.getByRole("button", { name: "Retry attempt 1" }).click();
    await expect
      .poll(
        () =>
          page!.evaluate(
            async ({ runId, managed }) => {
              const run = await window.piDeck.workflows.canonicalGetRun({
                runId,
              });
              return run.occurrences.find(
                (item) => item.nodeId === managed && item.attempt === 2,
              )?.status;
            },
            { runId, managed: ids.managed },
          ),
        { timeout: 20_000 },
      )
      .toBe("running");

    const retried = await page.evaluate(
      async ({ runId, ids }) => {
        const run = await window.piDeck.workflows.canonicalGetRun({ runId });
        const owner = run.occurrences.find(
          (item) => item.nodeId === ids.fanout,
        );
        const attempts = run.occurrences
          .filter((item) => item.nodeId === ids.managed)
          .sort((left, right) => left.attempt - right.attempt);
        return { status: run.status, ownerId: owner?.id, attempts };
      },
      { runId, ids },
    );
    expect(retried.status).toBe("running");
    expect(retried.attempts).toEqual([
      expect.objectContaining({
        attempt: 1,
        status: "skipped",
        context: [orchestrationInput],
        parentOccurrenceIds: [retried.ownerId],
        parentOrchestratorRunId: retried.ownerId,
      }),
      expect.objectContaining({
        attempt: 2,
        status: "running",
        context: [orchestrationInput],
        parentOccurrenceIds: [retried.ownerId],
        parentOrchestratorRunId: retried.ownerId,
      }),
    ]);
    expect(retried.attempts[1]?.runtimeId).toBeTruthy();
    expect(retried.attempts[1]?.sessionId).toBeTruthy();
    expect(retried.attempts[1]?.sessionFile).toBeTruthy();
  } finally {
    if (page && runId) {
      await page
        .evaluate(async (id) => {
          const run = await window.piDeck.workflows.canonicalGetRun({
            runId: id,
          });
          return window.piDeck.workflows.canonicalStopRun({
            runId: id,
            expectedRevision: run.revision,
          });
        }, runId)
        .catch(() => undefined);
    }
    await app?.close().catch(() => undefined);
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("duplicate node names retain ID relationships, fanout ownership, bindings, and historical run routing after rename", async () => {
  const root = fs.mkdtempSync(
    path.join(os.tmpdir(), "pi-deck-e2e-node-identity-"),
  );
  const env = graphEnvironment(root);
  let app: ElectronApplication | undefined;
  try {
    ({ app } = await launch(env));
    let page = await app.firstWindow();
    const created = await page.evaluate(async (ids) => {
      const active = await window.piDeck.workspaces.getActive();
      if (!active.activeWorkspace) throw new Error("No active workspace");
      const workflow = {
        format: "pi-deck.agent-workflow" as const,
        schemaVersion: 2 as const,
        id: ids.workflow,
        revision: 1,
        name: "Duplicate display name",
        inputs: [],
        entryNodeId: ids.source,
        nodes: [
          {
            id: ids.source,
            name: "Duplicate display name",
            role: "worker" as const,
            config: { instructions: "Produce the bound source output." },
          },
          {
            id: ids.fanout,
            name: "Duplicate display name",
            role: "orchestrator" as const,
            config: {
              mode: "fanout" as const,
              agents: [ids.managedWorker],
              maxConcurrency: 1,
              completion: "all" as const,
            },
          },
          {
            id: ids.managedWorker,
            name: "Duplicate display name",
            role: "worker" as const,
            managedBy: ids.fanout,
            config: { instructions: "Participate in the fanout." },
          },
          {
            id: ids.target,
            name: "Duplicate display name",
            role: "worker" as const,
            inputBindings: [
              {
                sourceNodeId: ids.source,
                sourceValue: "finalOutput" as const,
                label: "Bound duplicate source",
              },
            ],
            config: { instructions: "Consume the explicitly bound output." },
          },
        ],
        relationships: [
          { id: ids.sourceRoute, from: ids.source, to: { nodeId: ids.fanout } },
          { id: ids.targetRoute, from: ids.fanout, to: { nodeId: ids.target } },
          {
            id: "10000000-0000-4000-8000-000000000008",
            from: ids.target,
            to: { end: "done" },
          },
        ],
      };
      await window.piDeck.workflows.createWorkflow({
        workspaceId: active.activeWorkspace.id,
        scopeWorkspaceId: null,
        workflow,
      });
      const started = await window.piDeck.workflows.canonicalStartRun({
        workflowId: workflow.id,
        workspaceId: active.activeWorkspace.id,
        inputs: {},
      });
      if (started.status !== "started")
        throw new Error(`Expected canonical start, got ${started.status}`);
      return { runId: started.id, workspaceId: active.activeWorkspace.id };
    }, identityWorkflowIds);

    await expect
      .poll(
        () =>
          page.evaluate(async (runId) => {
            const run = await window.piDeck.workflows.canonicalGetRun({
              runId,
            });
            return run.status;
          }, created.runId),
        { timeout: 20_000 },
      )
      .toBe("completed");

    const beforeRename = await page.evaluate(
      async ({ runId, ids }) => {
        const [run, snapshot] = await Promise.all([
          window.piDeck.workflows.canonicalGetRun({ runId }),
          window.piDeck.workflows.graphGetSnapshot({ runId }),
        ]);
        const source = run.occurrences.find(
          (item) => item.nodeId === ids.source,
        );
        const target = run.occurrences.find(
          (item) => item.nodeId === ids.target,
        );
        const fanout = run.occurrences.find(
          (item) => item.nodeId === ids.fanout,
        );
        const managed = run.occurrences.find(
          (item) => item.nodeId === ids.managedWorker,
        );
        return {
          names: run.definition.nodes.map((item) => item.name),
          relationship: run.definition.relationships.find(
            (item) => item.id === ids.sourceRoute,
          ),
          agents: run.definition.nodes.find((item) => item.id === ids.fanout)
            ?.config,
          binding: run.definition.nodes.find((item) => item.id === ids.target)
            ?.inputBindings?.[0],
          resolvedBinding: target?.resolvedInputBindings?.[0],
          sourceOccurrenceId: source?.id,
          fanoutOccurrenceId: fanout?.id,
          managedParentId: managed?.parentOrchestratorRunId,
          fanoutGraphStates: snapshot.nodes
            .filter(
              (item) =>
                item.nodeId === ids.fanout || item.nodeId === ids.managedWorker,
            )
            .map((item) => ({
              nodeId: item.nodeId,
              status: item.aggregateStatus,
            })),
        };
      },
      { runId: created.runId, ids: identityWorkflowIds },
    );
    expect(beforeRename.names).toEqual([
      "Duplicate display name",
      "Duplicate display name",
      "Duplicate display name",
      "Duplicate display name",
    ]);
    expect(beforeRename.relationship).toMatchObject({
      from: identityWorkflowIds.source,
      to: { nodeId: identityWorkflowIds.fanout },
    });
    expect(beforeRename.agents).toMatchObject({
      mode: "fanout",
      agents: [identityWorkflowIds.managedWorker],
    });
    expect(beforeRename.binding).toMatchObject({
      sourceNodeId: identityWorkflowIds.source,
      sourceValue: "finalOutput",
    });
    expect(beforeRename.resolvedBinding).toMatchObject({
      sourceNodeId: identityWorkflowIds.source,
      sourceOccurrenceId: beforeRename.sourceOccurrenceId,
    });
    expect(beforeRename.managedParentId).toBe(beforeRename.fanoutOccurrenceId);
    expect(beforeRename.fanoutGraphStates).toEqual([
      { nodeId: identityWorkflowIds.fanout, status: "completed" },
      { nodeId: identityWorkflowIds.managedWorker, status: "completed" },
    ]);

    await page.evaluate(
      async ({ workspaceId, ids }) => {
        const listed = await window.piDeck.workflows.listWorkflows({
          workspaceId,
        });
        const current = listed.find(
          (item) => item.workflow.id === ids.workflow,
        );
        if (!current) throw new Error("Workflow was not created");
        await window.piDeck.workflows.updateWorkflow({
          workspaceId,
          scopeWorkspaceId: current.scopeWorkspaceId,
          workflow: {
            ...current.workflow,
            revision: current.workflow.revision + 1,
            nodes: current.workflow.nodes.map((node) =>
              node.id === ids.managedWorker
                ? { ...node, name: "Renamed duplicate worker" }
                : node,
            ),
          },
        });
      },
      { workspaceId: created.workspaceId, ids: identityWorkflowIds },
    );

    await page.reload();
    await expect(
      page.locator('.workspace[data-load-state="ready"]'),
    ).toBeVisible();
    await app.close();
    app = undefined;
    ({ app } = await launch(env));
    page = await app.firstWindow();

    const persisted = await page.evaluate(
      async ({ runId, workspaceId, ids }) => {
        const definitions = await window.piDeck.workflows.listWorkflows({
          workspaceId,
        });
        const definition = definitions.find(
          (item) => item.workflow.id === ids.workflow,
        )?.workflow;
        const historical = await window.piDeck.workflows.canonicalGetRun({
          runId,
        });
        return {
          renamedNode: definition?.nodes.find(
            (node) => node.id === ids.managedWorker,
          ),
          currentRelationship: definition?.relationships.find(
            (item) => item.id === ids.sourceRoute,
          ),
          currentBinding: definition?.nodes.find(
            (node) => node.id === ids.target,
          )?.inputBindings?.[0],
          historicalName: historical.name,
          historicalManagedName: historical.definition.nodes.find(
            (node) => node.id === ids.managedWorker,
          )?.name,
          historicalRoutes: historical.definition.relationships
            .filter(
              (item) =>
                item.id === ids.sourceRoute || item.id === ids.targetRoute,
            )
            .map((item) => ({ id: item.id, from: item.from, to: item.to })),
        };
      },
      {
        runId: created.runId,
        workspaceId: created.workspaceId,
        ids: identityWorkflowIds,
      },
    );
    expect(persisted.renamedNode).toMatchObject({
      id: identityWorkflowIds.managedWorker,
      name: "Renamed duplicate worker",
      managedBy: identityWorkflowIds.fanout,
    });
    expect(persisted.currentRelationship).toMatchObject({
      from: identityWorkflowIds.source,
      to: { nodeId: identityWorkflowIds.fanout },
    });
    expect(persisted.currentBinding).toMatchObject({
      sourceNodeId: identityWorkflowIds.source,
    });
    expect(persisted.historicalName).toBe("Duplicate display name");
    expect(persisted.historicalManagedName).toBe("Duplicate display name");
    expect(persisted.historicalRoutes).toEqual([
      {
        id: identityWorkflowIds.sourceRoute,
        from: identityWorkflowIds.source,
        to: { nodeId: identityWorkflowIds.fanout },
      },
      {
        id: identityWorkflowIds.targetRoute,
        from: identityWorkflowIds.fanout,
        to: { nodeId: identityWorkflowIds.target },
      },
    ]);

    await page.getByRole("button", { name: "Agent Workflows" }).click();
    await page.getByRole("button", { name: "View all runs" }).click();
    await page.locator(`button[aria-label$="ID ${created.runId}"]`).click();
    const graph = page.locator('[aria-label="Live workflow execution graph"]');
    await expect(graph).toBeVisible();
    const historicalManaged = graph.locator(
      `[data-workflow-node-id="${identityWorkflowIds.managedWorker}"]`,
    );
    await expect(historicalManaged).toHaveText("Duplicate display name");
    await historicalManaged.click();
    await expect(historicalManaged).toHaveAttribute("aria-pressed", "true");
    await expect(
      graph.locator(`[data-workflow-node-id="${identityWorkflowIds.target}"]`),
    ).toHaveAttribute("aria-pressed", "false");
  } finally {
    await app?.close().catch(() => undefined);
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("fake backend bounds fan-out concurrency and persists its complete graph", async () => {
  const root = fs.mkdtempSync(
    path.join(os.tmpdir(), "pi-deck-e2e-fanout-stress-"),
  );
  const ids = {
    workflow: "20000000-0000-4000-8000-000000000001",
    fanout: "20000000-0000-4000-8000-000000000002",
    a: "20000000-0000-4000-8000-000000000003",
    b: "20000000-0000-4000-8000-000000000004",
    c: "20000000-0000-4000-8000-000000000005",
    d: "20000000-0000-4000-8000-000000000006",
    target: "20000000-0000-4000-8000-000000000007",
  };
  let app: ElectronApplication | undefined;
  try {
    ({ app } = await launch(
      graphEnvironment(root, undefined, [
        "--stream-delay-ms",
        "0",
        "--prompt-completion-release-file",
        path.join(root, "release-completion"),
      ]),
    ));
    const page = await app.firstWindow();
    const result = await page.evaluate(async (ids) => {
      const active = await window.piDeck.workspaces.getActive();
      if (!active.activeWorkspace) throw new Error("No active workspace");
      const agents = [ids.a, ids.b, ids.c, ids.d];
      const workflow = {
        format: "pi-deck.agent-workflow" as const,
        schemaVersion: 2 as const,
        id: ids.workflow,
        revision: 1,
        name: "Bound fanout",
        inputs: [],
        entryNodeId: ids.fanout,
        nodes: [
          {
            id: ids.fanout,
            name: "Fan out",
            role: "orchestrator" as const,
            config: {
              mode: "fanout" as const,
              agents,
              maxConcurrency: 2,
              completion: "all" as const,
            },
          },
          ...agents.map((id) => ({
            id,
            name: `Worker ${id.slice(-1)}`,
            role: "worker" as const,
            managedBy: ids.fanout,
            config: { instructions: "Return a deterministic fanout result." },
          })),
          {
            id: ids.target,
            name: "Collector",
            role: "worker" as const,
            config: { instructions: "Collect all fanout outputs." },
          },
        ],
        relationships: [
          {
            id: "20000000-0000-4000-8000-000000000008",
            from: ids.fanout,
            to: { nodeId: ids.target },
          },
          {
            id: "20000000-0000-4000-8000-000000000009",
            from: ids.target,
            to: { end: "done" },
          },
        ],
      };
      await window.piDeck.workflows.createWorkflow({
        workspaceId: active.activeWorkspace.id,
        scopeWorkspaceId: null,
        workflow,
      });
      const started = await window.piDeck.workflows.canonicalStartRun({
        workflowId: workflow.id,
        workspaceId: active.activeWorkspace.id,
        inputs: {},
      });
      if (started.status !== "started")
        throw new Error(`Expected canonical start, got ${started.status}`);
      return started.id;
    }, ids);
    await expect
      .poll(
        async () =>
          page.evaluate(
            async ({ runId, agents }) => {
              const run = await window.piDeck.workflows.canonicalGetRun({
                runId,
              });
              const active = run.occurrences.filter(
                (item) =>
                  agents.includes(item.nodeId) &&
                  ["ready", "running"].includes(item.status),
              ).length;
              return {
                status: run.status,
                active,
                queued: run.occurrences.filter(
                  (item) =>
                    agents.includes(item.nodeId) && item.status === "queued",
                ).length,
              };
            },
            { runId: result, agents: [ids.a, ids.b, ids.c, ids.d] },
          ),
        { timeout: 20_000 },
      )
      .toMatchObject({ status: "running", active: 2, queued: 2 });
    // Observe the complete first wave before any fake worker can finish.
    // A stream delay cannot guarantee this across worker startup speeds.
    fs.writeFileSync(path.join(root, "release-completion"), "release\n");
    await expect
      .poll(
        () =>
          page.evaluate(
            async (runId) =>
              (await window.piDeck.workflows.canonicalGetRun({ runId })).status,
            result,
          ),
        { timeout: 20_000 },
      )
      .toBe("completed");
    const persisted = await page.evaluate(
      async ({ runId, ids }) => {
        const [run, graph] = await Promise.all([
          window.piDeck.workflows.canonicalGetRun({ runId }),
          window.piDeck.workflows.graphGetSnapshot({ runId }),
        ]);
        const owner = run.occurrences.find(
          (item) => item.nodeId === ids.fanout,
        );
        const children = run.occurrences.filter((item) =>
          [ids.a, ids.b, ids.c, ids.d].includes(item.nodeId),
        );
        const target = run.occurrences.find(
          (item) => item.nodeId === ids.target,
        );
        return {
          status: run.status,
          owner,
          children,
          target,
          graph: graph.nodes.find((item) => item.nodeId === ids.fanout),
        };
      },
      { runId: result, ids },
    );
    expect(persisted.owner?.aggregation).toHaveLength(4);
    expect(persisted.children.map((item) => item.nodeId).sort()).toEqual(
      [ids.a, ids.b, ids.c, ids.d].sort(),
    );
    expect(
      persisted.children.map((item) => ({
        status: item.status,
        attempt: item.attempt,
        parent: item.parentOrchestratorRunId,
      })),
    ).toEqual(
      persisted.children.map(() => ({
        status: "completed",
        attempt: 1,
        parent: persisted.owner?.id,
      })),
    );
    expect(persisted.target?.parentOccurrenceIds).toEqual([
      persisted.owner?.id,
    ]);
    expect(persisted.graph).toMatchObject({ aggregateStatus: "completed" });
  } finally {
    await app?.close().catch(() => undefined);
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("fake backend persists loop iterations and strict decider outcomes", async () => {
  const root = fs.mkdtempSync(
    path.join(os.tmpdir(), "pi-deck-e2e-loop-stress-"),
  );
  const state = path.join(root, "decisions.state");
  fs.writeFileSync(state, "0");
  const ids = {
    workflow: "30000000-0000-4000-8000-000000000001",
    loop: "30000000-0000-4000-8000-000000000002",
    worker: "30000000-0000-4000-8000-000000000003",
    decider: "30000000-0000-4000-8000-000000000004",
  };
  let app: ElectronApplication | undefined;
  try {
    ({ app } = await launch(
      graphEnvironment(root, undefined, [
        "--workflow-decisions",
        "false,true",
        "--workflow-decision-state-file",
        state,
      ]),
    ));
    const page = await app.firstWindow();
    const runId = await page.evaluate(async (ids) => {
      const active = await window.piDeck.workspaces.getActive();
      if (!active.activeWorkspace) throw new Error("No active workspace");
      const workflow = {
        format: "pi-deck.agent-workflow" as const,
        schemaVersion: 2 as const,
        id: ids.workflow,
        revision: 1,
        name: "Two pass loop",
        inputs: [],
        entryNodeId: ids.loop,
        nodes: [
          {
            id: ids.loop,
            name: "Loop",
            role: "orchestrator" as const,
            config: {
              mode: "loop" as const,
              agents: [ids.worker],
              decider: ids.decider,
              maxIterations: 2,
            },
          },
          {
            id: ids.worker,
            name: "Loop worker",
            role: "worker" as const,
            managedBy: ids.loop,
            config: { instructions: "Produce iteration output." },
          },
          {
            id: ids.decider,
            name: "Loop decision",
            role: "decider" as const,
            managedBy: ids.loop,
            config: { question: "Should the loop finish?" },
          },
        ],
        relationships: [
          {
            id: "30000000-0000-4000-8000-000000000005",
            from: ids.loop,
            to: { end: "accepted" },
          },
        ],
      };
      await window.piDeck.workflows.createWorkflow({
        workspaceId: active.activeWorkspace.id,
        scopeWorkspaceId: null,
        workflow,
      });
      const started = await window.piDeck.workflows.canonicalStartRun({
        workflowId: workflow.id,
        workspaceId: active.activeWorkspace.id,
        inputs: {},
      });
      if (started.status !== "started")
        throw new Error(`Expected canonical start, got ${started.status}`);
      return started.id;
    }, ids);
    await expect
      .poll(
        () =>
          page.evaluate(
            async (runId) =>
              (await window.piDeck.workflows.canonicalGetRun({ runId })).status,
            runId,
          ),
        { timeout: 20_000 },
      )
      .toBe("completed");
    const persisted = await page.evaluate(
      async ({ runId, ids }) => {
        const run = await window.piDeck.workflows.canonicalGetRun({ runId });
        return {
          outcome: run.terminalOutcome,
          workers: run.occurrences.filter((item) => item.nodeId === ids.worker),
          decisions: run.occurrences.filter(
            (item) => item.nodeId === ids.decider,
          ),
          owner: run.occurrences.find((item) => item.nodeId === ids.loop),
        };
      },
      { runId, ids },
    );
    expect(persisted.outcome).toBe("accepted");
    expect(
      persisted.workers.map((item) => [
        item.iteration,
        item.status,
        item.attempt,
      ]),
    ).toEqual([
      [1, "completed", 1],
      [2, "completed", 1],
    ]);
    expect(
      persisted.decisions.map((item) => [
        item.iteration,
        item.output,
        item.parentOrchestratorRunId,
      ]),
    ).toEqual([
      [1, false, persisted.owner?.id],
      [2, true, persisted.owner?.id],
    ]);
  } finally {
    await app?.close().catch(() => undefined);
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("restart recovery never resurrects a fake in-flight canonical occurrence", async () => {
  const root = fs.mkdtempSync(
    path.join(os.tmpdir(), "pi-deck-e2e-recovery-stress-"),
  );
  const env = graphEnvironment(root, undefined, ["--stream-delay-ms", "500"]);
  const ids = {
    workflow: "40000000-0000-4000-8000-000000000001",
    source: "40000000-0000-4000-8000-000000000002",
    target: "40000000-0000-4000-8000-000000000003",
  };
  let app: ElectronApplication | undefined;
  try {
    ({ app } = await launch(env));
    let page = await app.firstWindow();
    const runId = await page.evaluate(async (ids) => {
      const active = await window.piDeck.workspaces.getActive();
      if (!active.activeWorkspace) throw new Error("No active workspace");
      const workflow = {
        format: "pi-deck.agent-workflow" as const,
        schemaVersion: 2 as const,
        id: ids.workflow,
        revision: 1,
        name: "Restart handoff",
        inputs: [],
        entryNodeId: ids.source,
        nodes: [
          {
            id: ids.source,
            name: "Source",
            role: "worker" as const,
            config: { instructions: "Source output." },
          },
          {
            id: ids.target,
            name: "Target",
            role: "worker" as const,
            inputBindings: [
              { sourceNodeId: ids.source, sourceValue: "finalOutput" as const },
            ],
            config: { instructions: "Target output." },
            execution: { maxAttempts: 2 },
          },
        ],
        relationships: [
          {
            id: "40000000-0000-4000-8000-000000000004",
            from: ids.source,
            to: { nodeId: ids.target },
          },
          {
            id: "40000000-0000-4000-8000-000000000005",
            from: ids.target,
            to: { end: "done" },
          },
        ],
      };
      await window.piDeck.workflows.createWorkflow({
        workspaceId: active.activeWorkspace.id,
        scopeWorkspaceId: null,
        workflow,
      });
      const started = await window.piDeck.workflows.canonicalStartRun({
        workflowId: workflow.id,
        workspaceId: active.activeWorkspace.id,
        inputs: {},
      });
      if (started.status !== "started")
        throw new Error(`Expected canonical start, got ${started.status}`);
      return started.id;
    }, ids);
    await expect
      .poll(
        () =>
          page.evaluate(
            async ({ runId, target }) =>
              (
                await window.piDeck.workflows.canonicalGetRun({ runId })
              ).occurrences.find((item) => item.nodeId === target)?.status,
            { runId, target: ids.target },
          ),
        { timeout: 20_000 },
      )
      .toBe("running");
    const before = await page.evaluate(
      async ({ runId, target }) =>
        (
          await window.piDeck.workflows.canonicalGetRun({ runId })
        ).occurrences.find((item) => item.nodeId === target),
      { runId, target: ids.target },
    );
    await app.close();
    app = undefined;
    ({ app } = await launch(env));
    page = await app.firstWindow();
    const recovered = await page.evaluate(
      async ({ runId, target }) => {
        const run = await window.piDeck.workflows.canonicalGetRun({ runId });
        return {
          status: run.status,
          revision: run.revision,
          occurrence: run.occurrences.find((item) => item.nodeId === target),
        };
      },
      { runId, target: ids.target },
    );
    expect(recovered.status).toBe("needsAttention");
    expect(recovered.occurrence).toMatchObject({
      id: before?.id,
      status: "failed",
      sessionFile: before?.sessionFile,
      resolvedInputBindings: before?.resolvedInputBindings,
    });
    expect(recovered.occurrence?.runtimeId).toBeUndefined();
    await page.evaluate(
      async ({ runId, occurrenceId, expectedRevision }) =>
        window.piDeck.workflows.canonicalRetryOccurrence({
          runId,
          occurrenceId,
          expectedRevision,
        }),
      {
        runId,
        occurrenceId: recovered.occurrence?.id,
        expectedRevision: recovered.revision,
      },
    );
    await expect
      .poll(
        () =>
          page.evaluate(
            async (runId) =>
              (await window.piDeck.workflows.canonicalGetRun({ runId })).status,
            runId,
          ),
        { timeout: 20_000 },
      )
      .toBe("completed");
  } finally {
    await app?.close().catch(() => undefined);
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("a cancellation race leaves no persisted runtime or late completion", async () => {
  const root = fs.mkdtempSync(
    path.join(os.tmpdir(), "pi-deck-e2e-cancel-race-"),
  );
  let app: ElectronApplication | undefined;
  try {
    ({ app } = await launch(
      graphEnvironment(root, undefined, ["--stream-delay-ms", "500"]),
    ));
    const page = await app.firstWindow();
    await createGraphWorkflow(page, "worker");
    const runId = await openAndStartOnlyWorkflow(page);
    await expect
      .poll(() =>
        page.evaluate(
          async (runId) =>
            (await window.piDeck.workflows.canonicalGetRun({ runId }))
              .occurrences[0]?.status,
          runId,
        ),
      )
      .toBe("running");
    const retryRequest = await page.evaluate(async (runId) => {
      const run = await window.piDeck.workflows.canonicalGetRun({ runId });
      return { occurrenceId: run.occurrences[0]?.id, revision: run.revision };
    }, runId);
    // Both IPC requests enter the scheduler while the fake Pi is still
    // streaming. Regardless of serialization order, stop must win over any
    // replacement attempt and a late terminal event must have no owner.
    const outcomes = await page.evaluate(
      async ({ runId, occurrenceId, expectedRevision }) =>
        (
          await Promise.allSettled([
            window.piDeck.workflows.canonicalStopRun({
              runId,
              expectedRevision,
            }),
            window.piDeck.workflows.canonicalRetryOccurrence({
              runId,
              occurrenceId,
              expectedRevision,
            }),
          ])
        ).map((outcome) =>
          outcome.status === "fulfilled"
            ? { status: outcome.status, revision: outcome.value.revision }
            : {
                status: outcome.status,
                message:
                  outcome.reason instanceof Error
                    ? outcome.reason.message
                    : String(outcome.reason),
              },
        ),
      {
        runId,
        occurrenceId: retryRequest.occurrenceId,
        expectedRevision: retryRequest.revision,
      },
    );
    expect(outcomes).toEqual([
      { status: "fulfilled", revision: retryRequest.revision + 1 },
      {
        status: "rejected",
        message: `Workflow run changed before retry: expected revision ${retryRequest.revision}, found ${retryRequest.revision + 1}.`,
      },
    ]);
    await expect
      .poll(
        () =>
          page.evaluate(
            async ({ runId, occurrenceId }) => {
              const run = await window.piDeck.workflows.canonicalGetRun({
                runId,
              });
              const cancelledOriginalCount = run.occurrences.filter(
                (item) =>
                  item.id === occurrenceId &&
                  item.attempt === 1 &&
                  item.status === "cancelled",
              ).length;
              const replacementOrRuntimeIdCount = run.occurrences.filter(
                (item) =>
                  item.id !== occurrenceId || item.runtimeId !== undefined,
              ).length;
              return {
                status: run.status,
                occurrenceCount: run.occurrences.length,
                cancelledOriginalCount,
                replacementOrRuntimeIdCount,
              };
            },
            { runId, occurrenceId: retryRequest.occurrenceId },
          ),
        { timeout: 10_000 },
      )
      .toEqual({
        status: "stopped",
        occurrenceCount: 1,
        cancelledOriginalCount: 1,
        replacementOrRuntimeIdCount: 0,
      });
  } finally {
    await app?.close().catch(() => undefined);
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("a non-empty unsupported workflow store leaves the shell usable and remains unchanged", async () => {
  // Depends on Lane B: bootstrap must retain the workflow-store error instead
  // of propagating it before the BrowserWindow is created. The unavailable
  // surface is intentionally asserted through the visible navigation path.
  const root = fs.mkdtempSync(
    path.join(os.tmpdir(), "pi-deck-e2e-workflow-store-skew-"),
  );
  const piDeckHome = path.join(root, "pideck-home");
  const fixture = seedWorkflowStore(piDeckHome, {
    version: 3,
    workflows: [{ futureWorkflowField: "must-not-be-lost" }],
    occurrences: [],
    legacyRuns: [],
    workflowScopes: {},
  });
  let app: ElectronApplication | undefined;
  try {
    // Both metadata locations are isolated so this production-shaped launch
    // cannot read from or write to a developer's normal Electron profile.
    ({ app } = await launch({
      PI_DECK_BACKEND: "fake",
      PI_DECK_HOME: piDeckHome,
      PI_DECK_USER_DATA_DIR: path.join(root, "user-data"),
    }));
    const page = await app.firstWindow();

    await expect(
      page.locator('.workspace[data-load-state="ready"]'),
    ).toBeVisible();
    await expectWorkflowStoreUnavailable(page);
    expect(fs.readFileSync(fixture.storeFile)).toEqual(fixture.bytes);
  } finally {
    await app?.close().catch(() => undefined);
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("workflow-owned runtime rejects renderer destructive IPC while running", async () => {
  const root = fs.mkdtempSync(
    path.join(os.tmpdir(), "pi-deck-e2e-workflow-ownership-"),
  );
  const env = graphEnvironment(root, undefined, ["--stream-delay-ms", "30000"]);

  let app: ElectronApplication | undefined;
  try {
    ({ app } = await launch(env));
    const page = await app.firstWindow();
    const created = await page.evaluate(async () => {
      const active = await window.piDeck.workspaces.getActive();
      if (!active.activeWorkspace) throw new Error("No active workspace");
      const workflow = {
        format: "pi-deck.agent-workflow" as const,
        schemaVersion: 2 as const,
        id: "30000000-0000-4000-8000-000000000001",
        revision: 1,
        name: "Workflow runtime ownership guard",
        inputs: [],
        entryNodeId: "30000000-0000-4000-8000-000000000002",
        nodes: [
          {
            id: "30000000-0000-4000-8000-000000000002",
            name: "Slow worker",
            role: "worker" as const,
            config: {
              instructions:
                "Stay running long enough for destructive IPC checks.",
            },
          },
        ],
        relationships: [
          {
            id: "30000000-0000-4000-8000-000000000003",
            from: "30000000-0000-4000-8000-000000000002",
            to: { end: "done" },
          },
        ],
      };
      await window.piDeck.workflows.createWorkflow({
        workspaceId: active.activeWorkspace.id,
        scopeWorkspaceId: null,
        workflow,
      });
      const started = await window.piDeck.workflows.canonicalStartRun({
        workflowId: workflow.id,
        workspaceId: active.activeWorkspace.id,
        inputs: {},
      });
      if (started.status !== "started")
        throw new Error(`Expected canonical start, got ${started.status}`);
      return { runId: started.id, workspaceId: active.activeWorkspace.id };
    });

    await expect
      .poll(
        () =>
          page.evaluate(async ({ runId }) => {
            const run = await window.piDeck.workflows.canonicalGetRun({
              runId,
            });
            const occurrence = run.occurrences.find(
              (item) => item.role === "worker",
            );
            return Boolean(
              occurrence?.status === "running" &&
              occurrence.runtimeId &&
              occurrence.sessionFile,
            );
          }, created),
        { timeout: 20_000 },
      )
      .toBe(true);

    const owned = await page.evaluate(async ({ runId }) => {
      const run = await window.piDeck.workflows.canonicalGetRun({ runId });
      const occurrence = run.occurrences.find((item) => item.role === "worker");
      if (
        occurrence?.status !== "running" ||
        !occurrence.runtimeId ||
        !occurrence.sessionFile
      ) {
        throw new Error("Workflow occurrence did not expose an owned runtime");
      }
      return {
        runtimeId: occurrence.runtimeId,
        sessionFile: occurrence.sessionFile,
      };
    }, created);

    const results = await page.evaluate(
      async ({ runId, workspaceId, runtimeId, sessionFile }) => {
        async function errorMessage(operation: () => Promise<unknown>) {
          try {
            await operation();
            return undefined;
          } catch (error) {
            return error instanceof Error ? error.message : String(error);
          }
        }
        const closeError = await errorMessage(() =>
          window.piDeck.chat.closeSession({ runtimeId }),
        );
        const deleteError = await errorMessage(() =>
          window.piDeck.chat.deleteSession({ workspaceId, sessionFile }),
        );
        const archiveError = await errorMessage(() =>
          window.piDeck.workspaces.archive({ workspaceId }),
        );
        const resetError = await errorMessage(() => window.piDeck.chat.reset());
        const deleteAll = await window.piDeck.chat.deleteAllSessions({
          workspaceId,
        });
        const stillRunning = await window.piDeck.workflows.canonicalGetRun({
          runId,
        });
        const occurrence = stillRunning.occurrences.find(
          (item) => item.role === "worker",
        );
        return {
          closeError,
          deleteError,
          archiveError,
          resetError,
          deleteAll,
          occurrenceStatus: occurrence?.status,
          occurrenceRuntimeId: occurrence?.runtimeId,
        };
      },
      { ...created, ...owned },
    );

    for (const message of [
      results.closeError,
      results.deleteError,
      results.archiveError,
      results.resetError,
    ]) {
      expect(message).toMatch(/Workflow runtime is still finalizing/);
    }
    expect(results.deleteAll.deletedCount).toBe(0);
    expect(results.deleteAll.skippedCount).toBeGreaterThanOrEqual(1);
    expect(results.occurrenceStatus).toBe("running");
    expect(results.occurrenceRuntimeId).toBe(owned.runtimeId);

    await page.evaluate(async ({ runId }) => {
      const run = await window.piDeck.workflows.canonicalGetRun({ runId });
      await window.piDeck.workflows.canonicalStopRun({
        runId,
        expectedRevision: run.revision,
      });
    }, created);
  } finally {
    await app?.close().catch(() => undefined);
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("the known empty v2 workflow store boots through the node-ID migration", async () => {
  // This fixture exercises the deliberately narrow, atomic v2 node-ID migration.
  // The preceding test covers a non-empty unsupported store that must never be
  // replaced by compatibility handling.
  const root = fs.mkdtempSync(
    path.join(os.tmpdir(), "pi-deck-e2e-empty-v3-workflow-store-"),
  );
  const piDeckHome = path.join(root, "pideck-home");
  const fixture = seedWorkflowStore(piDeckHome, {
    version: 2,
    workflows: [],
    occurrences: [],
    runs: [],
    legacyRuns: [],
    workflowScopes: {},
  });
  let app: ElectronApplication | undefined;
  try {
    ({ app } = await launch({
      PI_DECK_BACKEND: "fake",
      PI_DECK_HOME: piDeckHome,
      PI_DECK_USER_DATA_DIR: path.join(root, "user-data"),
    }));
    const page = await app.firstWindow();
    await expect(
      page.locator('.workspace[data-load-state="ready"]'),
    ).toBeVisible();
    await page.getByRole("button", { name: "Agent Workflows" }).click();
    await expect(
      page.getByRole("heading", { name: "Agent Workflows", exact: true }),
    ).toBeVisible();
    await expect(page.getByRole("alert")).toHaveCount(0);

    const migrated = JSON.parse(fs.readFileSync(fixture.storeFile, "utf8"));
    expect(migrated).toMatchObject({
      version: 3,
      workflows: [],
      occurrences: [],
      legacyRuns: [],
      workflowScopes: {},
    });
    const backup = fs
      .readdirSync(piDeckHome)
      .find((name) => /^workflows\.json\.v2-node-id-backup-/.test(name));
    expect(backup).toBeDefined();
    expect(fs.readFileSync(path.join(piDeckHome, backup as string))).toEqual(
      fixture.bytes,
    );
  } finally {
    await app?.close().catch(() => undefined);
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("real context bridge retains a typed pre-persistence rejection for one explicit retry", async () => {
  const root = fs.mkdtempSync(
    path.join(os.tmpdir(), "pi-deck-e2e-run-input-not-accepted-"),
  );
  let app: ElectronApplication | undefined;
  try {
    const launched = await launch({
      PI_DECK_BACKEND: "fake",
      PI_DECK_HOME: path.join(root, "pideck-home"),
      PI_DECK_USER_DATA_DIR: path.join(root, "user-data"),
    });
    app = launched.app;
    const { page } = launched;
    const workflowId = "91000000-0000-4000-8000-000000000001";
    const workspaceId = await page.evaluate(async (workflowId) => {
      const active = await window.piDeck.workspaces.getActive();
      if (!active.activeWorkspace) throw new Error("No active workspace");
      await window.piDeck.workflows.createWorkflow({
        workspaceId: active.activeWorkspace.id,
        scopeWorkspaceId: null,
        workflow: {
          format: "pi-deck.agent-workflow",
          schemaVersion: 2,
          id: workflowId,
          revision: 1,
          name: "Typed rejection workflow",
          inputs: [
            { id: "topic", label: "Topic", type: "text", required: true },
          ],
          entryNodeId: "91000000-0000-4000-8000-000000000002",
          nodes: [
            {
              id: "91000000-0000-4000-8000-000000000002",
              name: "Worker",
              role: "worker",
              config: { instructions: "Use the supplied topic." },
            },
          ],
          relationships: [],
        },
      });
      return active.activeWorkspace.id;
    }, workflowId);

    await page.getByRole("button", { name: "Agent Workflows" }).click();
    await page.getByRole("button", { name: "Start run" }).click();
    const dialog = page.getByRole("dialog", { name: "Run inputs" });
    const input = dialog.locator('input[name="topic"]');
    await input.fill("retain this value");
    // Change the main-process definition after the renderer has captured the
    // form. The second required field proves rejection before persistence.
    await page.evaluate(
      async ({ workspaceId, workflowId }) => {
        const current = (
          await window.piDeck.workflows.listWorkflows({
            workspaceId,
          })
        ).find((item) => item.workflow.id === workflowId)?.workflow;
        if (!current) throw new Error("Missing workflow");
        await window.piDeck.workflows.updateWorkflow({
          workspaceId,
          scopeWorkspaceId: null,
          workflow: {
            ...current,
            revision: 2,
            inputs: [
              ...current.inputs,
              { id: "server", label: "Server", type: "text", required: true },
            ],
          },
        });
      },
      { workspaceId, workflowId },
    );
    await dialog.getByRole("button", { name: "Start run" }).click();
    await expect(dialog.getByRole("alert")).toContainText(
      "Workflow input is required: server",
    );
    await expect(input).toHaveValue("retain this value");
    await expect(
      dialog.getByRole("button", { name: "Inspect runs" }),
    ).toHaveCount(0);
    await expect
      .poll(() =>
        page.evaluate(
          (workspaceId) =>
            window.piDeck.workflows.canonicalListRuns({ workspaceId }),
          workspaceId,
        ),
      )
      .toHaveLength(0);

    await page.evaluate(
      async ({ workspaceId, workflowId }) => {
        const current = (
          await window.piDeck.workflows.listWorkflows({
            workspaceId,
          })
        ).find((item) => item.workflow.id === workflowId)?.workflow;
        if (!current) throw new Error("Missing workflow");
        await window.piDeck.workflows.updateWorkflow({
          workspaceId,
          scopeWorkspaceId: null,
          workflow: {
            ...current,
            revision: 3,
            inputs: current.inputs.filter((input) => input.id !== "server"),
          },
        });
      },
      { workspaceId, workflowId },
    );
    await dialog.getByRole("button", { name: "Start run" }).click();
    await expect(dialog).toHaveCount(0);
    await expect
      .poll(() =>
        page.evaluate(
          (workspaceId) =>
            window.piDeck.workflows.canonicalListRuns({ workspaceId }),
          workspaceId,
        ),
      )
      .toHaveLength(1);
  } finally {
    await app?.close().catch(() => undefined);
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("real context bridge presents generic start failures as unknown with Inspect runs", async () => {
  const root = fs.mkdtempSync(
    path.join(os.tmpdir(), "pi-deck-e2e-run-input-unknown-"),
  );
  let app: ElectronApplication | undefined;
  try {
    const launched = await launch({
      PI_DECK_BACKEND: "fake",
      PI_DECK_HOME: path.join(root, "pideck-home"),
      PI_DECK_USER_DATA_DIR: path.join(root, "user-data"),
    });
    app = launched.app;
    const { page } = launched;
    const workspaceId = await page.evaluate(async () => {
      const active = await window.piDeck.workspaces.getActive();
      if (!active.activeWorkspace) throw new Error("No active workspace");
      await window.piDeck.workflows.createWorkflow({
        workspaceId: active.activeWorkspace.id,
        scopeWorkspaceId: null,
        workflow: {
          format: "pi-deck.agent-workflow",
          schemaVersion: 2,
          id: "92000000-0000-4000-8000-000000000001",
          revision: 1,
          name: "Unknown outcome workflow",
          inputs: [
            { id: "topic", label: "Topic", type: "text", required: true },
          ],
          entryNodeId: "92000000-0000-4000-8000-000000000002",
          nodes: [
            {
              id: "92000000-0000-4000-8000-000000000002",
              name: "Worker",
              role: "worker",
              config: { instructions: "Use the supplied topic." },
            },
          ],
          relationships: [],
        },
      });
      return active.activeWorkspace.id;
    });
    await page.getByRole("button", { name: "Agent Workflows" }).click();
    await page.getByRole("button", { name: "Start run" }).click();
    const dialog = page.getByRole("dialog", { name: "Run inputs" });
    await dialog.locator('input[name="topic"]').fill("deliver via bridge");
    // Make the captured definition inaccessible from this workspace. The
    // request remains valid, so main emits a generic IPC envelope which must
    // cross the real context bridge as an unknown (not retry-safe) receipt.
    const otherWorkspaceId = await page.evaluate(async () => {
      const active = await window.piDeck.workspaces.getActive();
      if (!active.activeWorkspace) throw new Error("No active workspace");
      const created = await window.piDeck.workspaces.create({
        name: "Other workflow scope",
      });
      const other = created.workspaces.find(
        (workspace) => workspace.id !== active.activeWorkspace?.id,
      );
      if (!other) throw new Error("Missing second workspace");
      const current = (
        await window.piDeck.workflows.listWorkflows({
          workspaceId: active.activeWorkspace.id,
        })
      ).find(
        (item) => item.workflow.id === "92000000-0000-4000-8000-000000000001",
      )?.workflow;
      if (!current) throw new Error("Missing workflow");
      await window.piDeck.workflows.updateWorkflow({
        workspaceId: active.activeWorkspace.id,
        scopeWorkspaceId: other.id,
        workflow: { ...current, revision: 2 },
      });
      return other.id;
    });
    await dialog.getByRole("button", { name: "Start run" }).click();
    await expect(dialog.getByRole("alert")).toBeVisible();
    await expect(
      dialog.getByText("Inspect runs before trying again."),
    ).toBeVisible();
    await expect(
      dialog.getByRole("button", { name: "Inspect runs" }),
    ).toBeVisible();
    await expect(
      dialog.getByRole("button", { name: "Start run" }),
    ).toBeDisabled();
    const runsBeforeInspection = await page.evaluate(
      (workspaceId) =>
        window.piDeck.workflows.canonicalListRuns({ workspaceId }),
      workspaceId,
    );
    expect(runsBeforeInspection).toEqual([]);
    // Restore the exact captured context before navigation. A matching
    // workspace/revision may reopen the suspended uncertain form; a changed
    // one must be discarded instead.
    await page.evaluate(
      async ({ otherWorkspaceId, workspaceId }) => {
        const current = (
          await window.piDeck.workflows.listWorkflows({
            workspaceId: otherWorkspaceId,
          })
        ).find(
          (item) => item.workflow.id === "92000000-0000-4000-8000-000000000001",
        )?.workflow;
        if (!current) throw new Error("Missing scoped workflow");
        await window.piDeck.workflows.updateWorkflow({
          workspaceId: otherWorkspaceId,
          scopeWorkspaceId: null,
          workflow: { ...current, revision: 1 },
        });
        const restored = await window.piDeck.workflows.listWorkflows({
          workspaceId,
        });
        if (
          !restored.some(
            (item) =>
              item.workflow.id === "92000000-0000-4000-8000-000000000001" &&
              item.workflow.revision === 1,
          )
        )
          throw new Error("Workflow context was not restored");
      },
      { otherWorkspaceId, workspaceId },
    );

    await dialog.getByRole("button", { name: "Inspect runs" }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(
      page.getByRole("heading", { name: "Runs", exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole("heading", { name: "No runs yet" }),
    ).toBeVisible();
    await page.getByRole("button", { name: "Back to overview" }).click();
    const reopenedDialog = page.getByRole("dialog", { name: "Run inputs" });
    await expect(reopenedDialog).toBeVisible();
    await expect(reopenedDialog.locator('input[name="topic"]')).toHaveValue(
      "deliver via bridge",
    );
    await expect(
      reopenedDialog.getByText("Inspect runs before trying again."),
    ).toBeVisible();
    await expect(
      reopenedDialog.getByRole("button", { name: "Start run" }),
    ).toBeDisabled();
    await expect
      .poll(() =>
        page.evaluate(
          (workspaceId) =>
            window.piDeck.workflows.canonicalListRuns({ workspaceId }),
          workspaceId,
        ),
      )
      .toEqual(runsBeforeInspection);
    await reopenedDialog.getByRole("button", { name: "Cancel" }).click();
    await expect(reopenedDialog).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "Start run", exact: true }),
    ).toBeFocused();
    await expect
      .poll(() =>
        page.evaluate(
          (workspaceId) =>
            window.piDeck.workflows.canonicalListRuns({ workspaceId }),
          workspaceId,
        ),
      )
      .toEqual(runsBeforeInspection);
  } finally {
    await app?.close().catch(() => undefined);
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("Run inputs submit once with native Enter through the context bridge", async () => {
  const root = fs.mkdtempSync(
    path.join(os.tmpdir(), "pi-deck-e2e-run-input-enter-"),
  );
  let app: ElectronApplication | undefined;
  try {
    const launched = await launch({
      PI_DECK_BACKEND: "fake",
      PI_DECK_HOME: path.join(root, "pideck-home"),
      PI_DECK_USER_DATA_DIR: path.join(root, "user-data"),
    });
    app = launched.app;
    const { page } = launched;
    const workspaceId = await page.evaluate(async () => {
      const active = await window.piDeck.workspaces.getActive();
      if (!active.activeWorkspace) throw new Error("No active workspace");
      await window.piDeck.workflows.createWorkflow({
        workspaceId: active.activeWorkspace.id,
        scopeWorkspaceId: null,
        workflow: {
          format: "pi-deck.agent-workflow",
          schemaVersion: 2,
          id: "90000000-0000-4000-8000-000000000001",
          revision: 1,
          name: "Enter workflow",
          inputs: [
            { id: "topic", label: "Topic", type: "text", required: true },
          ],
          entryNodeId: "90000000-0000-4000-8000-000000000002",
          nodes: [
            {
              id: "90000000-0000-4000-8000-000000000002",
              name: "Worker",
              role: "worker",
              config: { instructions: "Use the supplied topic." },
            },
          ],
          relationships: [],
        },
      });
      return active.activeWorkspace.id;
    });
    const before = await page.evaluate(
      async (workspaceId) =>
        window.piDeck.workflows.canonicalListRuns({ workspaceId }),
      workspaceId,
    );
    await page.getByRole("button", { name: "Agent Workflows" }).click();
    await page.getByRole("button", { name: "Start run" }).click();
    const input = page.locator('input[name="topic"]');
    await input.fill("native Enter");
    // This is a native Electron key path, not a synthetic submit event.
    await input.press("Enter");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(
      page.locator('[aria-label="Live workflow execution graph"]'),
    ).toBeVisible();
    await expect
      .poll(async () =>
        page.evaluate(
          async ({ workspaceId, beforeIds }) =>
            (
              await window.piDeck.workflows.canonicalListRuns({ workspaceId })
            ).filter((run) => !beforeIds.includes(run.id)),
          { workspaceId, beforeIds: before.map((run) => run.id) },
        ),
      )
      .toHaveLength(1);
    const created = await page.evaluate(
      async ({ workspaceId, beforeIds }) =>
        (
          await window.piDeck.workflows.canonicalListRuns({ workspaceId })
        ).filter((run) => !beforeIds.includes(run.id)),
      { workspaceId, beforeIds: before.map((run) => run.id) },
    );
    expect(created).toHaveLength(1);
    expect(created[0]).toMatchObject({
      definition: { id: "90000000-0000-4000-8000-000000000001" },
      inputs: { topic: "native Enter" },
    });
  } finally {
    await app?.close().catch(() => undefined);
    fs.rmSync(root, { recursive: true, force: true });
  }
});
