// @vitest-environment jsdom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "./App.js";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

type Deferred<T> = {
  promise: Promise<T>;
  resolve: (value: T) => void;
};

type SessionListResult = { sessions: unknown[] };

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  return {
    promise: new Promise<T>((complete) => {
      resolve = complete;
    }),
    resolve,
  };
}

const project = {
  id: "project-a",
  path: "/tmp/project-a",
  canonicalPath: "/tmp/project-a",
  displayName: "Project A",
  lastOpenedAt: 1,
};
const workspaceA = {
  id: "workspace-a",
  name: "Workspace A",
  isDefault: true,
  defaultProject: project,
  defaultProjectId: project.id,
  lastOpenedAt: 1,
};
const workspaceB = {
  id: "workspace-b",
  name: "Workspace B",
  lastOpenedAt: 2,
};
const workspaces = [workspaceA, workspaceB];
const emptyModels = { models: [], thinkingLevels: [] };
const emptySessions: SessionListResult = { sessions: [] };
const staleStartupSessions: SessionListResult = {
  sessions: [
    {
      id: "stale-startup-session",
      sessionFile: "/tmp/stale-startup-session.jsonl",
      title: "Stale startup session",
      updatedAtMs: 1,
      messageCount: 1,
    },
  ],
};

let root: Root | undefined;
let container: HTMLDivElement | undefined;
let frames: FrameRequestCallback[];

async function flushMicrotasks(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

async function flushFrame(): Promise<void> {
  const pending = frames.splice(0);
  await act(async () => {
    pending.forEach((callback) => callback(0));
    await Promise.resolve();
  });
}

function installApi(scans: Deferred<SessionListResult>[]) {
  const api = {
    app: {
      getBootstrapState: vi.fn().mockResolvedValue({
        backendMode: "real",
        version: "test",
        settings: {
          theme: "system",
          maxRunningSessions: 4,
          warmWorkerLimit: 1,
          enableLoginShellEnvCapture: true,
          sessionSounds: { needsAttention: false, completed: false },
        },
        diagnostics: {
          appVersion: "test",
          userDataPath: "/tmp/user-data",
          logPath: "/tmp/log",
          settings: {
            theme: "system",
            maxRunningSessions: 4,
            warmWorkerLimit: 1,
            enableLoginShellEnvCapture: true,
            sessionSounds: { needsAttention: false, completed: false },
          },
          recentErrors: [],
        },
        project,
        projects: [project],
        workspace: workspaceA,
        workspaces,
        cachedSessions: [],
      }),
    },
    chat: {
      listModels: vi.fn().mockResolvedValue(emptyModels),
      listSessions: vi.fn(() => {
        const scan = deferred<SessionListResult>();
        scans.push(scan);
        return scan.promise;
      }),
      onEvent: vi.fn(() => () => undefined),
    },
    multitask: {
      onState: vi.fn(() => () => undefined),
    },
    workflows: {
      onCanonicalEvent: vi.fn(() => () => undefined),
    },
    workspaces: {
      getUsage: vi.fn().mockResolvedValue({
        workspaceId: workspaceB.id,
        inputTokens: 0,
        outputTokens: 0,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        totalTokens: 0,
        contributorsWithCost: 0,
        contributorsWithoutCost: 0,
      }),
      select: vi.fn().mockResolvedValue({
        activeWorkspaceId: workspaceB.id,
        activeWorkspace: workspaceB,
        workspaces,
      }),
    },
  };
  Object.defineProperty(window, "piDeck", {
    configurable: true,
    value: api,
  });
  return api;
}

async function renderApp(scans: Deferred<SessionListResult>[]) {
  frames = [];
  vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => {
    frames.push(callback);
    return frames.length;
  });
  vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => undefined);
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }));
  installApi(scans);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => {
    root?.render(<App />);
    await Promise.resolve();
  });
  await flushMicrotasks();
  await flushFrame();
  await flushFrame();
}

async function selectWorkspaceB(): Promise<void> {
  const button = container?.querySelector<HTMLButtonElement>(
    '[aria-label="Workspace: Workspace B"]',
  );
  expect(button).not.toBeNull();
  await act(async () => {
    button?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await Promise.resolve();
    await Promise.resolve();
  });
}

afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  root = undefined;
  container = undefined;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("App Work discovery ownership", () => {
  it("keeps initial discovery pending, ignores an obsolete completion, and settles the newer workspace scan", async () => {
    const scans: Deferred<SessionListResult>[] = [];
    await renderApp(scans);

    expect(scans).toHaveLength(2);
    expect(container?.textContent).toContain("Loading Work…");

    await selectWorkspaceB();
    expect(scans).toHaveLength(4);

    await act(async () => {
      scans[0]?.resolve(staleStartupSessions);
      scans[1]?.resolve(emptySessions);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(container?.textContent).toContain("Loading Work…");
    expect(container?.textContent).not.toContain("Stale startup session");

    await act(async () => {
      scans[2]?.resolve(emptySessions);
      scans[3]?.resolve(emptySessions);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(container?.textContent).not.toContain("Loading Work…");
    expect(container?.textContent).toContain("No work yet");
  });

  it("does not let a deferred scan update an unmounted renderer", async () => {
    const scans: Deferred<SessionListResult>[] = [];
    await renderApp(scans);
    expect(scans).toHaveLength(2);

    act(() => root?.unmount());
    root = undefined;
    await act(async () => {
      scans[0]?.resolve(emptySessions);
      scans[1]?.resolve(emptySessions);
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(container?.textContent).toBe("");
  });
});
