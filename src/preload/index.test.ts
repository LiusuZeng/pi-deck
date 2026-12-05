import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { PiDeckApi } from "../shared/types.js";

const electronMock = vi.hoisted(() => {
  const exposed: { api?: PiDeckApi } = {};
  return {
    exposed,
    contextBridge: {
      exposeInMainWorld: vi.fn((_key: string, api: PiDeckApi) => {
        exposed.api = api;
      }),
    },
    ipcRenderer: {
      invoke: vi.fn(),
      on: vi.fn(),
      off: vi.fn(),
    },
    webUtils: {
      getPathForFile: vi.fn(
        (file: File & { path?: string }) => file.path ?? "",
      ),
    },
  };
});

vi.mock("electron", () => ({
  contextBridge: electronMock.contextBridge,
  ipcRenderer: electronMock.ipcRenderer,
  webUtils: electronMock.webUtils,
}));

describe("preload PiDeck API validation", () => {
  let api: PiDeckApi;

  beforeAll(async () => {
    await import("./index.js");
    if (!electronMock.exposed.api) {
      throw new Error("preload API was not exposed");
    }
    api = electronMock.exposed.api;
  });

  beforeEach(() => {
    electronMock.ipcRenderer.invoke.mockReset();
    electronMock.ipcRenderer.on.mockReset();
    electronMock.ipcRenderer.off.mockReset();
  });

  it("invokes graph subscription IPC and cleans up its event listener", async () => {
    electronMock.ipcRenderer.invoke.mockResolvedValue({
      ok: true,
      data: undefined,
    });
    const runId = "00000000-0000-4000-8000-000000000001";
    await api.workflows.graphSubscribe({ runId });
    await api.workflows.graphUnsubscribe({ runId });
    expect(electronMock.ipcRenderer.invoke).toHaveBeenNthCalledWith(
      1,
      "workflows:graphSubscribe",
      { runId },
    );
    expect(electronMock.ipcRenderer.invoke).toHaveBeenNthCalledWith(
      2,
      "workflows:graphUnsubscribe",
      { runId },
    );
    const stop = api.workflows.onGraphEvent(vi.fn());
    expect(electronMock.ipcRenderer.on).toHaveBeenCalledOnce();
    stop();
    expect(electronMock.ipcRenderer.off).toHaveBeenCalledOnce();
  });

  it("exposes strict Saved answers IPC without renderer paths", async () => {
    const request = {
      requestId: "00000000-0000-4000-8000-000000000001",
      runtimeId: "runtime-1",
      assistantText: "Useful answer",
      title: "Saved answer",
    };
    electronMock.ipcRenderer.invoke.mockResolvedValue({
      ok: true,
      data: {
        outputId: "00000000-0000-4000-8000-000000000002",
        revisionId: "00000000-0000-4000-8000-000000000003",
        workspaceId: "00000000-0000-4000-8000-000000000004",
        title: request.title,
        createdAtMs: 1,
        updatedAtMs: 1,
        displayNumber: 1,
        revisionCount: 1,
        reviewState: "unreviewed",
        size: request.assistantText.length,
        origin: "manual-save",
      },
    });

    await api.savedAnswers.save(request);
    expect(electronMock.ipcRenderer.invoke).toHaveBeenCalledWith(
      "savedAnswers:save",
      request,
    );
    expect(() =>
      api.savedAnswers.save({
        ...request,
        sourcePath: "/tmp/untrusted.md",
      } as never),
    ).toThrow();
  });

  it("rejects invalid attachment picker requests before invoking IPC", () => {
    expect(() =>
      api.attachments.pickFiles({
        projectPath: "/project",
        arbitraryRead: true,
      } as unknown as { projectPath?: string }),
    ).toThrow();

    expect(electronMock.ipcRenderer.invoke).not.toHaveBeenCalled();
  });

  it("exposes canonical agentWorkflow workflow IPC methods with strict workspace scope", async () => {
    const workflow = {
      format: "pi-deck.agent-workflow" as const,
      schemaVersion: 2 as const,
      id: "00000000-0000-4000-8000-000000000001",
      revision: 1,
      name: "Workflow",
      inputs: [],
      entryNodeId: "00000000-0000-4000-8000-000000000002",
      nodes: [
        {
          id: "00000000-0000-4000-8000-000000000002",
          name: "Worker",
          role: "worker" as const,
          config: { instructions: "Do the work" },
        },
      ],
      relationships: [],
    };
    const scoped = { workflow, scopeWorkspaceId: null };
    electronMock.ipcRenderer.invoke.mockResolvedValue({
      ok: true,
      data: scoped,
    });

    await api.workflows.createWorkflow({
      workspaceId: "workspace-1",
      scopeWorkspaceId: null,
      workflow,
    });
    await api.workflows.updateWorkflow({
      workspaceId: "workspace-1",
      scopeWorkspaceId: "workspace-2",
      workflow,
    });
    electronMock.ipcRenderer.invoke.mockResolvedValueOnce({
      ok: true,
      data: [scoped],
    });
    await expect(
      api.workflows.listWorkflows({ workspaceId: "workspace-1" }),
    ).resolves.toEqual([scoped]);

    expect(electronMock.ipcRenderer.invoke).toHaveBeenNthCalledWith(
      1,
      "workflows:create",
      { workspaceId: "workspace-1", scopeWorkspaceId: null, workflow },
    );
    expect(electronMock.ipcRenderer.invoke).toHaveBeenNthCalledWith(
      2,
      "workflows:update",
      {
        workspaceId: "workspace-1",
        scopeWorkspaceId: "workspace-2",
        workflow,
      },
    );
    expect(() =>
      api.workflows.createWorkflow({
        workspaceId: "workspace-1",
        workflow: { ...workflow, extra: true },
      } as never),
    ).toThrow();
  });

  it("returns clone-safe workflow start receipts and maps generic IPC faults to unknown", async () => {
    const request = {
      workflowId: "00000000-0000-4000-8000-000000000001",
      workspaceId: "workspace",
      inputs: {},
    };
    electronMock.ipcRenderer.invoke.mockResolvedValueOnce({
      ok: false,
      error: {
        code: "WORKFLOW_START_NOT_ACCEPTED",
        message: "Required input is missing.",
      },
    });
    await expect(api.workflows.canonicalStartRun(request)).resolves.toEqual({
      status: "notAccepted",
      message: "Required input is missing.",
    });

    electronMock.ipcRenderer.invoke.mockResolvedValueOnce({
      ok: false,
      error: { code: "INTERNAL_ERROR", message: "Persistence is uncertain." },
    });
    await expect(api.workflows.canonicalStartRun(request)).resolves.toEqual({
      status: "unknown",
      message: "Persistence is uncertain.",
    });

    electronMock.ipcRenderer.invoke.mockResolvedValueOnce({
      ok: true,
      data: { id: "not-a-workflow-run" },
    });
    await expect(
      api.workflows.canonicalStartRun(request),
    ).resolves.toMatchObject({ status: "unknown" });

    electronMock.ipcRenderer.invoke.mockRejectedValueOnce(
      new Error("IPC disconnected"),
    );
    await expect(api.workflows.canonicalStartRun(request)).resolves.toEqual({
      status: "unknown",
      message: "IPC disconnected",
    });
  });

  it("returns committed workflow identity in a started receipt", async () => {
    const run = {
      id: "00000000-0000-4000-8000-000000000002",
      name: "Workflow",
      workspaceId: "workspace",
      status: "waiting",
      revision: 1,
      definition: {
        format: "pi-deck.agent-workflow",
        schemaVersion: 2,
        id: "00000000-0000-4000-8000-000000000001",
        revision: 1,
        name: "Workflow",
        inputs: [],
        entryNodeId: "00000000-0000-4000-8000-000000000003",
        nodes: [
          {
            id: "00000000-0000-4000-8000-000000000003",
            name: "Worker",
            role: "worker",
            config: { instructions: "Work" },
          },
        ],
        relationships: [],
      },
      inputs: {},
      occurrences: [],
      createdAtMs: 1,
      updatedAtMs: 1,
    };
    electronMock.ipcRenderer.invoke.mockResolvedValue({ ok: true, data: run });
    await expect(
      api.workflows.canonicalStartRun({
        workflowId: run.definition.id,
        workspaceId: "workspace",
        inputs: {},
      }),
    ).resolves.toMatchObject({ status: "started", id: run.id, run });
  });

  it("exposes a strict workspace-scoped fork IPC method", async () => {
    electronMock.ipcRenderer.invoke.mockResolvedValue({
      ok: true,
      data: {
        runtimeId: "fork-runtime",
        backendMode: "real",
        workspaceId: "workspace-1",
        state: {
          sessionId: "fork-session",
          sessionFile: "/sessions/fork.jsonl",
        },
        messages: [],
      },
    });
    await expect(
      api.chat.forkSession({
        workspaceId: "workspace-1",
        sessionFile: "/sessions/source.jsonl",
      }),
    ).resolves.toMatchObject({ runtimeId: "fork-runtime" });
    expect(electronMock.ipcRenderer.invoke).toHaveBeenCalledWith(
      "chat:forkSession",
      { workspaceId: "workspace-1", sessionFile: "/sessions/source.jsonl" },
    );
    expect(() =>
      api.chat.forkSession({
        workspaceId: "workspace-1",
        sessionFile: "/sessions/source.jsonl",
        target: "/sessions/not-authorized.jsonl",
      } as never),
    ).toThrow();
  });

  it("returns unknown prompt delivery status for context-bridge-safe renderer handling", async () => {
    electronMock.ipcRenderer.invoke.mockResolvedValue({
      ok: false,
      error: {
        code: "INTERNAL_ERROR",
        message: "RPC command timed out before response: prompt",
        deliveryStatus: "unknown",
      },
    });

    await expect(
      api.chat.prompt({
        runtimeId: "runtime-1",
        text: "Do something once",
        destination: "parent",
      }),
    ).resolves.toEqual({
      deliveryStatus: "unknown",
      message: "RPC command timed out before response: prompt",
    });
    expect(electronMock.ipcRenderer.invoke).toHaveBeenCalledWith(
      "chat:prompt",
      {
        runtimeId: "runtime-1",
        text: "Do something once",
        destination: "parent",
      },
    );
  });

  it("keeps definite prompt failures on the ordinary rejection path", async () => {
    electronMock.ipcRenderer.invoke.mockResolvedValue({
      ok: false,
      error: {
        code: "INTERNAL_ERROR",
        message: "Pi rejected the prompt",
      },
    });

    await expect(
      api.chat.prompt({ runtimeId: "runtime-1", text: "retry is safe" }),
    ).rejects.toMatchObject({
      name: "INTERNAL_ERROR",
      message: "Pi rejected the prompt",
    });
  });

  it("returns unknown intervention delivery status for context-bridge-safe renderer handling", async () => {
    electronMock.ipcRenderer.invoke.mockResolvedValue({
      ok: false,
      error: {
        code: "INTERNAL_ERROR",
        message: "RPC command timed out before response: steer",
        deliveryStatus: "unknown",
      },
    });

    await expect(
      api.chat.steer({ runtimeId: "runtime-1", text: "Change course once" }),
    ).resolves.toEqual({
      deliveryStatus: "unknown",
      message: "RPC command timed out before response: steer",
    });
    electronMock.ipcRenderer.invoke.mockResolvedValue({
      ok: false,
      error: {
        code: "INTERNAL_ERROR",
        message: "RPC command timed out before response: follow_up",
        deliveryStatus: "unknown",
      },
    });
    await expect(
      api.chat.followUp({ runtimeId: "runtime-1", text: "Follow up once" }),
    ).resolves.toEqual({
      deliveryStatus: "unknown",
      message: "RPC command timed out before response: follow_up",
    });
  });

  it("exposes strict steer and follow-up IPC methods", async () => {
    electronMock.ipcRenderer.invoke.mockResolvedValue({
      ok: true,
      data: undefined,
    });

    await api.chat.steer({ runtimeId: "runtime-1", text: "Change course" });
    await api.chat.followUp({ runtimeId: "runtime-1", text: "Then test it" });

    expect(electronMock.ipcRenderer.invoke).toHaveBeenNthCalledWith(
      1,
      "chat:steer",
      { runtimeId: "runtime-1", text: "Change course" },
    );
    expect(electronMock.ipcRenderer.invoke).toHaveBeenNthCalledWith(
      2,
      "chat:followUp",
      { runtimeId: "runtime-1", text: "Then test it" },
    );
    expect(() =>
      api.chat.steer({
        runtimeId: "runtime-1",
        text: "Nope",
        arbitraryIpc: true,
      } as unknown as { runtimeId: string; text: string }),
    ).toThrow();
  });

  it("exposes the validated local bootstrap API", async () => {
    const project = {
      id: "/project",
      path: "/project",
      canonicalPath: "/project",
      displayName: "project",
      lastOpenedAt: 1,
    };
    electronMock.ipcRenderer.invoke.mockResolvedValueOnce({
      ok: true,
      data: {
        backendMode: "fake",
        version: "0.1.0",
        settings: {},
        diagnostics: {
          appVersion: "0.1.0",
          userDataPath: "/tmp/user-data",
          logPath: "/tmp/log",
          settings: {},
          recentErrors: [],
        },
        project,
        projects: [project],
        cachedSessions: [],
      },
    });

    await expect(api.app.getBootstrapState()).resolves.toMatchObject({
      backendMode: "fake",
      project,
    });
    expect(electronMock.ipcRenderer.invoke).toHaveBeenCalledWith(
      "app:getBootstrapState",
      undefined,
    );
  });

  it("exposes a runtime-scoped compact status API", async () => {
    electronMock.ipcRenderer.invoke.mockResolvedValueOnce({
      ok: true,
      data: {
        runtimeId: "runtime-1",
        backendMode: "real",
        state: { isAgentActive: false },
      },
    });

    await expect(
      api.chat.getRuntimeStatus({ runtimeId: "runtime-1" }),
    ).resolves.toMatchObject({ runtimeId: "runtime-1" });
    expect(electronMock.ipcRenderer.invoke).toHaveBeenCalledWith(
      "chat:getRuntimeStatus",
      { runtimeId: "runtime-1" },
    );
    expect(() =>
      api.chat.getRuntimeStatus({
        runtimeId: "runtime-1",
        messages: [],
      } as unknown as { runtimeId: string }),
    ).toThrow();
  });

  it("exposes only parent-scoped multitask mode APIs", async () => {
    electronMock.ipcRenderer.invoke.mockResolvedValue({
      ok: true,
      data: {
        runtimeId: "runtime-7",
        mode: "parallel",
        settings: {},
        activeCount: 0,
        activeLimit: 10,
        tasks: [
          {
            taskNumber: 1,
            generatedName: "Delegated task",
            brief: "Complete the delegated work",
            lifecycle: "completed",
            attempt: 1,
            elapsedMs: 100,
          },
        ],
      },
    });

    await expect(
      api.multitask.getMode({ runtimeId: "runtime-7" }),
    ).resolves.toEqual({
      runtimeId: "runtime-7",
      mode: "parallel",
      settings: {},
      activeCount: 0,
      activeLimit: 10,
      tasks: [
        {
          taskNumber: 1,
          generatedName: "Delegated task",
          brief: "Complete the delegated work",
          lifecycle: "completed",
          attempt: 1,
          elapsedMs: 100,
        },
      ],
    });
    await api.multitask.updateMode({
      runtimeId: "runtime-7",
      mode: "sequential",
    });
    electronMock.ipcRenderer.invoke.mockResolvedValueOnce({
      ok: true,
      data: { model: { provider: "anthropic", modelId: "claude" } },
    });
    await api.multitask.updateSettings({
      runtimeId: "runtime-7",
      settings: { model: { provider: "anthropic", modelId: "claude" } },
    });

    expect(electronMock.ipcRenderer.invoke).toHaveBeenNthCalledWith(
      1,
      "multitask:getMode",
      { runtimeId: "runtime-7" },
    );
    expect(electronMock.ipcRenderer.invoke).toHaveBeenNthCalledWith(
      2,
      "multitask:updateMode",
      { runtimeId: "runtime-7", mode: "sequential" },
    );
    expect(electronMock.ipcRenderer.invoke).toHaveBeenNthCalledWith(
      3,
      "multitask:updateSettings",
      {
        runtimeId: "runtime-7",
        settings: { model: { provider: "anthropic", modelId: "claude" } },
      },
    );
    expect(() =>
      api.multitask.updateMode({
        runtimeId: "runtime-7",
        mode: "parallel",
        childRuntimeId: "must-not-cross-boundary",
      } as never),
    ).toThrow();
  });

  it("drops unsafe multitask state events and supports unsubscribe", () => {
    const listener = vi.fn();
    const unsubscribe = api.multitask.onState(listener);
    const wrapped = electronMock.ipcRenderer.on.mock.calls[0]?.[1] as (
      event: unknown,
      payload: unknown,
    ) => void;

    wrapped(
      {},
      {
        runtimeId: "runtime-7",
        mode: "parallel",
        settings: {},
        activeCount: 1,
        activeLimit: 10,
        tasks: [
          {
            taskNumber: 8,
            generatedName: "Task 8",
            brief: "Work",
            lifecycle: "running",
            attempt: 1,
            elapsedMs: 0,
          },
        ],
      },
    );
    wrapped(
      {},
      {
        runtimeId: "runtime-7",
        mode: "parallel",
        settings: {},
        activeCount: 1,
        activeLimit: 10,
        tasks: [
          {
            taskNumber: 8,
            generatedName: "Task 8",
            brief: "Work",
            lifecycle: "running",
            attempt: 1,
            elapsedMs: 0,
            childRuntimeId: "must-not-cross-boundary",
          },
        ],
      },
    );

    expect(listener).toHaveBeenCalledTimes(1);
    expect(listener).toHaveBeenCalledWith({
      runtimeId: "runtime-7",
      mode: "parallel",
      settings: {},
      activeCount: 1,
      activeLimit: 10,
      tasks: [
        {
          taskNumber: 8,
          generatedName: "Task 8",
          brief: "Work",
          lifecycle: "running",
          attempt: 1,
          elapsedMs: 0,
        },
      ],
    });
    unsubscribe();
    expect(electronMock.ipcRenderer.off).toHaveBeenCalledWith(
      "multitask:state",
      wrapped,
    );
  });

  it("validates project picker responses from IPC", async () => {
    electronMock.ipcRenderer.invoke.mockResolvedValueOnce({
      ok: true,
      data: {
        selected: true,
        project: {
          id: "/project",
          path: "/project",
          canonicalPath: "/project",
          displayName: "project",
          lastOpenedAt: 1,
          unexpected: "field",
        },
      },
    });

    await expect(api.projects.pickProject()).rejects.toThrow();
  });

  it("exposes strict workspace lifecycle IPC methods", async () => {
    const workspace = {
      id: "workspace-1",
      name: "Release planning",
      lastOpenedAt: 1,
    };
    electronMock.ipcRenderer.invoke.mockResolvedValue({
      ok: true,
      data: {
        activeWorkspaceId: workspace.id,
        activeWorkspace: workspace,
        workspaces: [workspace],
      },
    });

    await api.workspaces.create({ name: "  Release   planning " });
    await api.workspaces.update({
      workspaceId: workspace.id,
      defaultProjectId: null,
    });
    await api.workspaces.select({ workspaceId: workspace.id });

    expect(electronMock.ipcRenderer.invoke).toHaveBeenNthCalledWith(
      1,
      "workspaces:create",
      { name: "Release planning" },
    );
    expect(electronMock.ipcRenderer.invoke).toHaveBeenNthCalledWith(
      2,
      "workspaces:update",
      { workspaceId: workspace.id, defaultProjectId: null },
    );
    expect(electronMock.ipcRenderer.invoke).toHaveBeenNthCalledWith(
      3,
      "workspaces:select",
      { workspaceId: workspace.id },
    );
    expect(() =>
      api.workspaces.create({
        name: "Release",
        rootPath: "/not-workspace-identity",
      } as unknown as { name: string }),
    ).toThrow();
  });

  it("exposes strict workspace membership IPC methods", async () => {
    electronMock.ipcRenderer.invoke.mockResolvedValue({
      ok: true,
      data: {
        workspaceId: "workspace-2",
        sessionFile: "/sessions/one.jsonl",
      },
    });

    await api.workspaces.addSession({
      workspaceId: "workspace-1",
      sessionFile: "/sessions/one.jsonl",
    });
    await api.workspaces.moveSession({
      sessionFile: "/sessions/one.jsonl",
      toWorkspaceId: "workspace-2",
    });
    await api.workspaces.renameSession({
      sessionFile: "/sessions/one.jsonl",
      title: "  Renamed session  ",
    });
    await api.workspaces.removeSession({
      workspaceId: "workspace-2",
      sessionFile: "/sessions/one.jsonl",
    });

    expect(electronMock.ipcRenderer.invoke).toHaveBeenNthCalledWith(
      1,
      "workspaces:addSession",
      {
        workspaceId: "workspace-1",
        sessionFile: "/sessions/one.jsonl",
      },
    );
    expect(electronMock.ipcRenderer.invoke).toHaveBeenNthCalledWith(
      2,
      "workspaces:moveSession",
      {
        sessionFile: "/sessions/one.jsonl",
        toWorkspaceId: "workspace-2",
      },
    );
    expect(electronMock.ipcRenderer.invoke).toHaveBeenNthCalledWith(
      3,
      "workspaces:renameSession",
      {
        sessionFile: "/sessions/one.jsonl",
        title: "Renamed session",
      },
    );
  });

  it("passes dropped file paths through preload-owned Electron webUtils", async () => {
    const payload = {
      selected: true,
      attachments: [
        {
          id: "draft-1",
          selectedPathToken: "opaque-token-1",
          fileName: "notes.txt",
          displayPath: "/project/notes.txt",
          kind: "textFile",
          sendMode: "pathReference",
          outsideProject: false,
          status: "ready",
        },
      ],
    };
    electronMock.ipcRenderer.invoke.mockResolvedValueOnce({
      ok: true,
      data: payload,
    });

    await expect(
      api.attachments.importDroppedFiles(
        [{ name: "notes.txt", path: "/project/notes.txt" } as unknown as File],
        {
          projectPath: "/project",
          ownerId: "owner-generation-1",
          sessionId: "draft-1",
        },
      ),
    ).resolves.toEqual(payload);

    expect(electronMock.ipcRenderer.invoke).toHaveBeenCalledWith(
      "attachments:importDroppedFiles",
      {
        paths: ["/project/notes.txt"],
        projectPath: "/project",
        ownerId: "owner-generation-1",
        sessionId: "draft-1",
      },
    );
  });

  it("exposes owner-scoped attachment release and transfer methods", async () => {
    electronMock.ipcRenderer.invoke.mockResolvedValue({
      ok: true,
      data: undefined,
    });

    await api.attachments.release({
      ownerId: "draft-1",
      selectedPathTokens: ["token-1"],
    });
    await api.attachments.releaseOwner({ ownerId: "draft-1" });
    await api.attachments.assignOwner({
      previousOwnerId: "owner-generation-1",
      previousSessionId: "draft-1",
      ownerId: "owner-generation-2",
      sessionId: "runtime-1",
      selectedPathTokens: ["token-1"],
    });

    expect(electronMock.ipcRenderer.invoke).toHaveBeenNthCalledWith(
      1,
      "attachments:release",
      { ownerId: "draft-1", selectedPathTokens: ["token-1"] },
    );
    expect(electronMock.ipcRenderer.invoke).toHaveBeenNthCalledWith(
      2,
      "attachments:releaseOwner",
      { ownerId: "draft-1" },
    );
    expect(electronMock.ipcRenderer.invoke).toHaveBeenNthCalledWith(
      3,
      "attachments:assignOwner",
      {
        previousOwnerId: "owner-generation-1",
        previousSessionId: "draft-1",
        ownerId: "owner-generation-2",
        sessionId: "runtime-1",
        selectedPathTokens: ["token-1"],
      },
    );
  });

  it("accepts valid attachment picker responses from IPC", async () => {
    const payload = {
      selected: true,
      attachments: [
        {
          id: "draft-1",
          selectedPathToken: "opaque-token-1",
          fileName: "mockup.png",
          displayPath: "design/mockup.png",
          mimeType: "image/png",
          kind: "image",
          sendMode: "imageInput",
          outsideProject: false,
          status: "ready",
        },
      ],
    };
    electronMock.ipcRenderer.invoke.mockResolvedValueOnce({
      ok: true,
      data: payload,
    });

    await expect(
      api.attachments.pickFiles({
        projectPath: "/project",
        ownerId: "owner-generation-1",
        sessionId: "draft-1",
      }),
    ).resolves.toEqual(payload);
  });
});
