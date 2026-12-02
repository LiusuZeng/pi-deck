/** @vitest-environment jsdom */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "./App.js";
import { defaultAgentWorkflowDefinition } from "./workflows/agentWorkflowDefinition.js";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const localStorageValues = new Map<string, string>();
Object.defineProperty(window, "localStorage", {
  configurable: true,
  value: {
    getItem: (key: string) => localStorageValues.get(key) ?? null,
    setItem: (key: string, value: string) => localStorageValues.set(key, value),
    removeItem: (key: string) => localStorageValues.delete(key),
  },
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

const project = {
  id: "project-a",
  path: "/tmp/project-a",
  canonicalPath: "/tmp/project-a",
  displayName: "Project A",
  lastOpenedAt: 1,
};
const workspace = {
  id: "workspace-a",
  name: "Alpha",
  isDefault: true,
  defaultProjectId: project.id,
  defaultProject: project,
  lastOpenedAt: 1,
};
const settings = {
  theme: "system" as const,
  maxRunningSessions: 4,
  warmWorkerLimit: 1,
  enableLoginShellEnvCapture: true,
  sessionSounds: { needsAttention: true, completed: true },
};

function installApi(createWorkflow: () => Promise<unknown>): void {
  const api = {
    app: {
      getBootstrapState: vi.fn().mockResolvedValue({
        backendMode: "fake",
        version: "test",
        settings,
        diagnostics: {
          appVersion: "test",
          userDataPath: "/tmp/user-data",
          logPath: "/tmp/log",
          settings,
          recentErrors: [],
        },
        project,
        projects: [project],
        workspace,
        workspaces: [workspace],
        archivedWorkspaces: [],
        cachedSessions: [],
      }),
    },
    chat: { onEvent: vi.fn(() => () => undefined) },
    multitask: { onState: vi.fn(() => () => undefined) },
    workflows: {
      listWorkflows: vi.fn().mockResolvedValue([]),
      canonicalListRuns: vi.fn().mockResolvedValue([]),
      listRuns: vi.fn().mockResolvedValue({ runs: [] }),
      createWorkflow: vi.fn(createWorkflow),
      onCanonicalEvent: vi.fn(() => () => undefined),
      onGraphEvent: vi.fn(() => () => undefined),
      onEvent: vi.fn(() => () => undefined),
    },
  };
  Object.defineProperty(window, "piDeck", {
    configurable: true,
    value: api,
  });
}

async function flush(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
}

async function waitFor(
  container: HTMLElement,
  selector: string,
): Promise<Element> {
  for (let attempt = 0; attempt < 30; attempt += 1) {
    const found = container.querySelector(selector);
    if (found) return found;
    await act(async () => flush());
  }
  throw new Error(
    `Timed out waiting for ${selector}: ${container.textContent}`,
  );
}

function click(container: HTMLElement, text: string): void {
  const button = [...container.querySelectorAll("button")].find(
    (candidate) => candidate.textContent?.trim() === text,
  );
  expect(button, `missing ${text} button`).toBeDefined();
  act(() => button!.dispatchEvent(new MouseEvent("click", { bubbles: true })));
}

async function waitForButton(
  container: HTMLElement,
  text: string,
): Promise<HTMLButtonElement> {
  for (let attempt = 0; attempt < 30; attempt += 1) {
    const button = [...container.querySelectorAll("button")].find(
      (candidate) => candidate.textContent?.trim() === text,
    );
    if (button) return button;
    await act(async () => flush());
  }
  throw new Error(`Timed out waiting for ${text}: ${container.textContent}`);
}

describe("App workflow builder editor sessions", () => {
  let root: Root | undefined;
  let container: HTMLDivElement | undefined;
  const originalMatchMedia = window.matchMedia;

  afterEach(() => {
    act(() => root?.unmount());
    container?.remove();
    root = undefined;
    container = undefined;
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      value: originalMatchMedia,
    });
    Reflect.deleteProperty(window, "piDeck");
  });

  async function openNewEditor(createWorkflow: () => Promise<unknown>) {
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      value: () => ({
        matches: false,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
      }),
    });
    installApi(createWorkflow);
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    await act(async () => {
      root?.render(createElement(App));
      await flush();
    });
    await waitFor(container, '.workspace[data-load-state="ready"]');
    click(container, "Agent Workflows");
    await waitFor(container, "button");
    for (let attempt = 0; attempt < 30; attempt += 1) {
      const newWorkflow = [...container.querySelectorAll("button")].find(
        (candidate) => candidate.textContent?.trim() === "New workflow",
      );
      if (newWorkflow) {
        act(() =>
          newWorkflow.dispatchEvent(new MouseEvent("click", { bubbles: true })),
        );
        break;
      }
      await act(async () => flush());
    }
    await waitFor(container, "label.workflow-field input");
  }

  for (const outcome of ["success", "failure"] as const) {
    it(`keeps a reopened editor when a deferred save ${
      outcome === "success" ? "succeeds" : "fails"
    }`, async () => {
      const pending = deferred<unknown>();
      await openNewEditor(() => pending.promise);

      click(container!, "Save workflow");
      click(container!, "Cancel");
      await act(async () => flush());
      if (
        [...container!.querySelectorAll("button")].some(
          (button) => button.textContent?.trim() === "Discard changes",
        )
      ) {
        click(container!, "Discard changes");
      }
      await waitForButton(container!, "New workflow");
      click(container!, "New workflow");
      const reopenedName = await waitFor(
        container!,
        "label.workflow-field input",
      );

      if (outcome === "success") {
        const workflow = defaultAgentWorkflowDefinition();
        await act(async () => {
          pending.resolve({ workflow, scopeWorkspaceId: null });
          await flush();
        });
      } else {
        await act(async () => {
          pending.reject(new Error("disk full"));
          await flush();
        });
      }

      // This exercises App's real deferred IPC callback, Cancel, and Create
      // callbacks. The second editor has the same default text/revision as the
      // first but must remain mounted and must not inherit the old failure.
      expect(container!.querySelector("label.workflow-field input")).toBe(
        reopenedName,
      );
      expect(container!.textContent).not.toContain("disk full");
    });
  }
});
