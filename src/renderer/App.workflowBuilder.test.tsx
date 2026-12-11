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

function installApi(
  createWorkflow: (request?: unknown) => Promise<unknown>,
  updateWorkflow: (request?: unknown) => Promise<unknown> = async () => {
    throw new Error("unexpected update");
  },
  listWorkflows: () => Promise<unknown> = async () => [],
  onEvent: (listener: (event: unknown) => void) => () => void = () => () =>
    undefined,
): void {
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
      listWorkflows: vi.fn(listWorkflows),
      canonicalListRuns: vi.fn().mockResolvedValue([]),
      listRuns: vi.fn().mockResolvedValue({ runs: [] }),
      createWorkflow: vi.fn(createWorkflow),
      updateWorkflow: vi.fn(updateWorkflow),
      onCanonicalEvent: vi.fn(() => () => undefined),
      onGraphEvent: vi.fn(() => () => undefined),
      onEvent: vi.fn(onEvent),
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

  function setInputValue(
    input: HTMLInputElement | HTMLTextAreaElement,
    value: string,
  ): void {
    act(() => {
      const prototype =
        input instanceof HTMLTextAreaElement
          ? HTMLTextAreaElement.prototype
          : HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(prototype, "value")!.set!.call(
        input,
        value,
      );
      input.dispatchEvent(new Event("input", { bubbles: true }));
      input.dispatchEvent(new Event("change", { bubbles: true }));
    });
  }

  async function openNewEditor(
    createWorkflow: (request?: unknown) => Promise<unknown>,
    updateWorkflow?: (request?: unknown) => Promise<unknown>,
    listWorkflows?: () => Promise<unknown>,
    onEvent?: (listener: (event: unknown) => void) => () => void,
  ) {
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      value: () => ({
        matches: false,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
      }),
    });
    installApi(createWorkflow, updateWorkflow, listWorkflows, onEvent);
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

  it("submits one persisted create for same-turn repeated Save activation", async () => {
    const pending = deferred<unknown>();
    const listed: unknown[] = [];
    const persisted: Array<{ id: string; name: string }> = [];
    const persistedScopes: Array<string | null> = [];
    await openNewEditor(
      (request) => {
        const savedRequest = request as {
          workflow: { id: string; name: string };
          scopeWorkspaceId: string | null;
        };
        persisted.push(savedRequest.workflow);
        persistedScopes.push(savedRequest.scopeWorkspaceId);
        return pending.promise;
      },
      undefined,
      async () => listed,
    );
    const name = container!.querySelectorAll<HTMLInputElement>(
      "label.workflow-field input",
    )[0]!;
    setInputValue(name, "One persisted workflow");
    const scope = container!.querySelector<HTMLSelectElement>(
      '[aria-label="Workflow scope"]',
    )!;
    act(() => {
      scope.value = workspace.id;
      scope.dispatchEvent(new Event("change", { bubbles: true }));
    });
    const save = await waitForButton(container!, "Save workflow");
    act(() => {
      save.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      save.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(persisted).toHaveLength(1);

    const workflow = defaultAgentWorkflowDefinition();
    workflow.id = persisted[0]!.id;
    workflow.name = "Durable server identity";
    await act(async () => {
      listed.push({ workflow, scopeWorkspaceId: workspace.id });
      pending.resolve({ workflow, scopeWorkspaceId: workspace.id });
      await flush();
    });

    // This asserts the App-visible persisted outcome, not merely a callback:
    // one workflow reaches the returned list and no duplicate error/builder
    // reset replaces the successful route.
    expect(persisted.map((item) => item.name)).toEqual([
      "One persisted workflow",
    ]);
    expect(persistedScopes).toEqual([workspace.id]);
    // The visible list uses the response identity and includes it only because
    // the exact workspace scope is active; it is not merely an onSave count.
    await waitFor(container!, "h3");
    expect(
      [...container!.querySelectorAll("h3")].some(
        (heading) => heading.textContent === "Durable server identity",
      ),
    ).toBe(true);
    expect(container!.textContent).not.toContain("already exists");
  });

  it("remounts a pending editor and promotes its newer Build and JSON draft to an update", async () => {
    const createPending = deferred<unknown>();
    const creates: Array<{
      workflow: ReturnType<typeof defaultAgentWorkflowDefinition>;
      scopeWorkspaceId: string | null;
    }> = [];
    const updates: Array<{
      workflow: ReturnType<typeof defaultAgentWorkflowDefinition>;
      scopeWorkspaceId: string | null;
    }> = [];
    await openNewEditor(
      (request) => {
        creates.push(request as (typeof creates)[number]);
        return createPending.promise;
      },
      async (request) => {
        updates.push(request as (typeof updates)[number]);
        const saved = request as (typeof updates)[number];
        return {
          workflow: saved.workflow,
          scopeWorkspaceId: saved.scopeWorkspaceId,
        };
      },
    );
    const name = container!.querySelector<HTMLInputElement>(
      "label.workflow-field input",
    )!;
    setInputValue(name, "Persisted name");
    const scope = container!.querySelector<HTMLSelectElement>(
      '[aria-label="Workflow scope"]',
    )!;
    act(() => {
      scope.value = workspace.id;
      scope.dispatchEvent(new Event("change", { bubbles: true }));
    });
    click(container!, "Save workflow");
    expect(creates).toHaveLength(1);

    // Leave and return through App, which really unmounts/remounts the lazy
    // builder. The App-owned operation remains latched across that remount.
    act(() =>
      document
        .querySelector<HTMLButtonElement>(".activity-inbox-button")!
        .dispatchEvent(new MouseEvent("click", { bubbles: true })),
    );
    click(container!, "Agent Workflows");
    await waitFor(container!, "label.workflow-field input");
    expect((await waitForButton(container!, "Saving…")).disabled).toBe(true);
    setInputValue(
      container!.querySelector<HTMLInputElement>("label.workflow-field input")!,
      "Newer Build name",
    );
    click(container!, "JSON");
    const json = (await waitFor(
      container!,
      '[aria-label="Workflow JSON draft"]',
    )) as HTMLTextAreaElement;
    const newerJson = {
      ...JSON.parse(json.value),
      name: "Newer unapplied JSON name",
    };
    setInputValue(json, JSON.stringify(newerJson, null, 2));

    const saved = creates[0]!.workflow;
    await act(async () => {
      createPending.resolve({
        workflow: saved,
        scopeWorkspaceId: workspace.id,
      });
      await flush();
    });
    // The stale completion cannot steal the remounted editor route. Its
    // persisted result is still exactly the original identity/scope, while
    // the visibly retained draft is the newer JSON document.
    expect(creates).toHaveLength(1);
    expect(saved.name).toBe("Persisted name");
    expect(creates[0]!.scopeWorkspaceId).toBe(workspace.id);
    expect(container!.textContent).toContain("Newer unapplied JSON name");
    expect(json.value).toContain("Newer unapplied JSON name");

    click(container!, "Save workflow");
    await act(async () => flush());
    expect(updates).toHaveLength(1);
    expect(updates[0]!.workflow.id).toBe(saved.id);
    expect(updates[0]!.workflow.name).toBe("Newer unapplied JSON name");
    expect(updates[0]!.scopeWorkspaceId).toBe(workspace.id);
  });

  it("keeps the accepted create baseline after remount and newer edits", async () => {
    const createPending = deferred<unknown>();
    const creates: Array<{
      workflow: ReturnType<typeof defaultAgentWorkflowDefinition>;
      scopeWorkspaceId: string | null;
    }> = [];
    await openNewEditor((request) => {
      creates.push(request as (typeof creates)[number]);
      return createPending.promise;
    });
    const name = container!.querySelector<HTMLInputElement>(
      "label.workflow-field input",
    )!;
    const anonymousName = name.value;
    setInputValue(name, "Persisted name");
    const scope = container!.querySelector<HTMLSelectElement>(
      '[aria-label="Workflow scope"]',
    )!;
    act(() => {
      scope.value = workspace.id;
      scope.dispatchEvent(new Event("change", { bubbles: true }));
    });
    click(container!, "Save workflow");

    // The retained editor remounts while create is pending, then receives
    // newer Build and unapplied JSON edits before the response is accepted.
    act(() =>
      document
        .querySelector<HTMLButtonElement>(".activity-inbox-button")!
        .dispatchEvent(new MouseEvent("click", { bubbles: true })),
    );
    click(container!, "Agent Workflows");
    await waitFor(container!, "label.workflow-field input");
    setInputValue(
      container!.querySelector<HTMLInputElement>("label.workflow-field input")!,
      "Newer Build name",
    );
    click(container!, "JSON");
    const json = (await waitFor(
      container!,
      '[aria-label="Workflow JSON draft"]',
    )) as HTMLTextAreaElement;
    setInputValue(
      json,
      JSON.stringify(
        { ...JSON.parse(json.value), name: "Newer unapplied JSON name" },
        null,
        2,
      ),
    );

    const saved = creates[0]!.workflow;
    await act(async () => {
      createPending.resolve({
        workflow: saved,
        scopeWorkspaceId: workspace.id,
      });
      await flush();
    });
    expect(json.value).toContain("Newer unapplied JSON name");

    // Revert every local dimension to the anonymous pre-create baseline. The
    // dirty check must now compare against the accepted saved result, rather
    // than the old remount refs, and therefore require confirmation.
    setInputValue(
      json,
      JSON.stringify({ ...saved, name: anonymousName }, null, 2),
    );
    click(container!, "Apply");
    click(container!, "BUILD");
    const revertedScope = container!.querySelector<HTMLSelectElement>(
      '[aria-label="Workflow scope"]',
    )!;
    act(() => {
      revertedScope.value = "";
      revertedScope.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(
      container!.querySelector<HTMLInputElement>("label.workflow-field input")!
        .value,
    ).toBe(anonymousName);
    click(container!, "Cancel");
    expect(
      document.querySelector('[role="alertdialog"]')?.textContent,
    ).toContain("Discard unsaved Build and JSON changes");
  });

  for (const mutation of ["create", "update"] as const) {
    it(`shows one retained alert for a rejected ${mutation} after navigation`, async () => {
      const message = "workflow storage unavailable";
      const existing = defaultAgentWorkflowDefinition();
      existing.name = "Existing workflow";
      const createWorkflow = vi.fn().mockRejectedValue(new Error(message));
      const updateWorkflow = vi.fn().mockRejectedValue(new Error(message));
      await openNewEditor(createWorkflow, updateWorkflow, async () =>
        mutation === "update"
          ? [{ workflow: existing, scopeWorkspaceId: null }]
          : [],
      );

      if (mutation === "update") {
        click(container!, "Cancel");
        await waitForButton(container!, "Edit");
        click(container!, "Edit");
        await waitFor(container!, "label.workflow-field input");
      }
      const name = container!.querySelector<HTMLInputElement>(
        "label.workflow-field input",
      )!;
      const retainedName = `Rejected ${mutation} draft`;
      setInputValue(name, retainedName);
      click(container!, "Save workflow");
      await act(async () => flush());

      expect(
        [...container!.querySelectorAll('[role="alert"]')].filter((alert) =>
          alert.textContent?.includes(message),
        ),
      ).toHaveLength(1);
      expect(
        mutation === "create" ? createWorkflow : updateWorkflow,
      ).toHaveBeenCalledOnce();

      // App owns the retained editor. Its builder-local alert remains the one
      // presentation after a real unmount/remount through workspace navigation.
      act(() =>
        document
          .querySelector<HTMLButtonElement>(".activity-inbox-button")!
          .dispatchEvent(new MouseEvent("click", { bubbles: true })),
      );
      click(container!, "Agent Workflows");
      const reopenedName = (await waitFor(
        container!,
        "label.workflow-field input",
      )) as HTMLInputElement;
      expect(reopenedName.value).toBe(retainedName);
      expect(
        [...container!.querySelectorAll('[role="alert"]')].filter((alert) =>
          alert.textContent?.includes(message),
        ),
      ).toHaveLength(1);
    });
  }

  it("keeps a refresh failure visible while the builder is retained", async () => {
    let failRefresh = false;
    let workflowEvent: ((event: unknown) => void) | undefined;
    const onEvent = (listener: (event: unknown) => void) => {
      workflowEvent = listener;
      return () => undefined;
    };
    await openNewEditor(
      async () => ({
        workflow: defaultAgentWorkflowDefinition(),
        scopeWorkspaceId: null,
      }),
      undefined,
      async () => {
        if (failRefresh) throw new Error("workflow refresh failed");
        return [];
      },
      onEvent,
    );

    failRefresh = true;
    await act(async () => {
      workflowEvent!({ type: "workflow_changed" });
      await flush();
    });

    expect(
      container!.querySelector("label.workflow-field input"),
    ).not.toBeNull();
    expect(
      [...container!.querySelectorAll('[role="alert"]')].filter((alert) =>
        alert.textContent?.includes("workflow refresh failed"),
      ),
    ).toHaveLength(1);
  });

  for (const outcome of ["success", "failure"] as const) {
    it(`keeps a reopened editor when a deferred save ${
      outcome === "success" ? "succeeds" : "fails"
    }`, async () => {
      const pending = deferred<unknown>();
      await openNewEditor(() => pending.promise);
      setInputValue(
        container!.querySelector<HTMLInputElement>(
          "label.workflow-field input",
        )!,
        "First editor save",
      );
      click(container!, "Save workflow");
      click(container!, "Cancel");
      await act(async () => flush());
      const discard = [...document.querySelectorAll("button")].find(
        (button) => button.textContent?.trim() === "Discard changes",
      );
      if (discard)
        act(() =>
          discard.dispatchEvent(new MouseEvent("click", { bubbles: true })),
        );
      await waitForButton(container!, "New workflow");
      click(container!, "New workflow");
      const reopenedName = (await waitFor(
        container!,
        "label.workflow-field input",
      )) as HTMLInputElement;
      setInputValue(reopenedName, "Independent new editor");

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
      expect(reopenedName.value).toBe("Independent new editor");
      expect(container!.textContent).not.toContain("disk full");
    });
  }
});
