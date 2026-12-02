import { describe, expect, it } from "vitest";
import {
  apiResponseSchema,
  appBootstrapStateSchema,
  appSettingsPatchSchema,
  appSettingsSchema,
  attachmentDraftSchema,
  attachmentImportDroppedFilesRequestSchema,
  attachmentImportImageRequestSchema,
  attachmentPickerRequestSchema,
  attachmentReleaseOwnerRequestSchema,
  attachmentReleaseRequestSchema,
  attachmentAssignOwnerRequestSchema,
  chatCreateSessionRequestSchema,
  chatDeleteAllSessionsResultSchema,
  chatDeleteSessionRequestSchema,
  chatForkSessionRequestSchema,
  chatInterventionRequestSchema,
  chatMessageSchema,
  chatPromptRequestSchema,
  chatRespondToExtensionUiRequestSchema,
  chatRuntimeStatusRequestSchema,
  chatRuntimeStatusSchema,
  chatSnapshotSchema,
  multitaskModeRequestSchema,
  multitaskModeUpdateRequestSchema,
  multitaskSettingsUpdateRequestSchema,
  multitaskStateEventSchema,
  multitaskTaskSummarySchema,
  pickProjectResultSchema,
  projectRefSchema,
  savedAnswerListRequestSchema,
  savedAnswerReviewRequestSchema,
  savedAnswerSaveRequestSchema,
  chatSessionSummarySchema,
  workspaceCreateRequestSchema,
  workspaceArchiveSessionRequestSchema,
  workspaceRestoreSessionRequestSchema,
  workspaceListSessionsRequestSchema,
  workspaceListResultSchema,
  workspaceMoveSessionRequestSchema,
  workspaceRenameSessionRequestSchema,
  workspaceRestoreRequestSchema,
  workspaceUpdateRequestSchema,
  workspaceUsageRequestSchema,
  workspaceUsageResultSchema,
} from "./ipcSchemas.js";

describe("IPC schemas", () => {
  it("applies settings defaults and caps running sessions at 20", () => {
    expect(appSettingsSchema.parse({})).toMatchObject({
      maxRunningSessions: 4,
      warmWorkerLimit: 1,
      enableLoginShellEnvCapture: true,
      theme: "system",
      sessionSounds: { needsAttention: true, completed: true },
    });
    expect(appSettingsPatchSchema.parse({})).toEqual({});
    expect(() =>
      appSettingsPatchSchema.parse({ maxRunningSessions: 21 }),
    ).toThrow();
    expect(appSettingsPatchSchema.parse({ theme: "dark" })).toEqual({
      theme: "dark",
    });
    expect(
      appSettingsPatchSchema.parse({
        sessionSounds: { needsAttention: false },
      }),
    ).toEqual({ sessionSounds: { needsAttention: false } });
    expect(() => appSettingsPatchSchema.parse({ theme: "midnight" })).toThrow();
  });

  it("rejects unknown settings keys", () => {
    expect(() =>
      appSettingsPatchSchema.parse({ arbitraryNodeApi: true }),
    ).toThrow();
  });

  it("validates structured IPC error responses", () => {
    expect(
      apiResponseSchema(appSettingsSchema).parse({
        ok: false,
        error: {
          code: "VALIDATION_ERROR",
          message: "IPC payload validation failed",
        },
      }),
    ).toMatchObject({ ok: false });
    expect(
      apiResponseSchema(appSettingsSchema).parse({
        ok: false,
        error: {
          code: "INTERNAL_ERROR",
          message: "RPC command timed out before response: prompt",
          deliveryStatus: "unknown",
        },
      }),
    ).toMatchObject({ ok: false, error: { deliveryStatus: "unknown" } });
  });

  it("validates a compact local-only bootstrap DTO", () => {
    const project = {
      id: "/project/app",
      path: "/project/app",
      canonicalPath: "/project/app",
      displayName: "app",
      lastOpenedAt: 1_234,
    };
    const bootstrap = {
      backendMode: "real" as const,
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
    };
    expect(appBootstrapStateSchema.parse(bootstrap)).toMatchObject({
      backendMode: "real",
      project,
    });
    expect(() =>
      appBootstrapStateSchema.parse({
        ...bootstrap,
        runtimeId: "must-not-be-here",
      }),
    ).toThrow();
    expect(() =>
      appBootstrapStateSchema.parse({
        ...bootstrap,
        cachedSessions: [
          {
            id: "saved-1",
            sessionFile: "/sessions/saved-1.jsonl",
            title: "Saved",
            updatedAtMs: 1,
            messageCount: 1,
            attachedRuntimeId: "must-not-be-in-bootstrap",
          },
        ],
      }),
    ).toThrow();
  });

  it("bounds Saved answers requests and rejects renderer filesystem authority", () => {
    const request = {
      requestId: "00000000-0000-4000-8000-000000000001",
      runtimeId: "runtime-1",
      assistantText: "Useful answer",
      title: "Saved answer",
    };
    expect(savedAnswerSaveRequestSchema.parse(request)).toEqual(request);
    expect(() =>
      savedAnswerSaveRequestSchema.parse({
        ...request,
        sourcePath: "/tmp/untrusted.md",
      }),
    ).toThrow();
    expect(
      savedAnswerListRequestSchema.parse({ query: "rollback plan" }),
    ).toEqual({
      query: "rollback plan",
    });
    expect(() =>
      savedAnswerListRequestSchema.parse({ workspaceId: "not-a-uuid" }),
    ).toThrow();
    expect(
      savedAnswerReviewRequestSchema.parse({
        workspaceId: "00000000-0000-4000-8000-000000000004",
        outputId: "00000000-0000-4000-8000-000000000002",
        revisionId: "00000000-0000-4000-8000-000000000003",
        action: "changes-requested",
        note: "Add rollback steps",
      }),
    ).toMatchObject({ action: "changes-requested" });
  });

  it("accepts only a workspace-scoped persisted session fork request", () => {
    expect(
      chatForkSessionRequestSchema.parse({
        workspaceId: "workspace-1",
        sessionFile: "/sessions/source.jsonl",
      }),
    ).toEqual({
      workspaceId: "workspace-1",
      sessionFile: "/sessions/source.jsonl",
    });
    expect(() =>
      chatForkSessionRequestSchema.parse({
        workspaceId: "workspace-1",
        sessionFile: "/sessions/source.jsonl",
        command: "clone",
      }),
    ).toThrow();
  });

  it("allows durable completion metadata on saved-session summaries", () => {
    expect(
      chatSessionSummarySchema.parse({
        id: "saved-1",
        sessionFile: "/sessions/saved-1.jsonl",
        title: "Saved",
        updatedAtMs: 1_000,
        createdAtMs: 900,
        completedAtMs: 1_100,
        messageCount: 2,
        messageCountIsComplete: false,
        updatedAtIsEstimated: true,
      }),
    ).toMatchObject({
      completedAtMs: 1_100,
      messageCountIsComplete: false,
      updatedAtIsEstimated: true,
    });
  });

  it("validates project picker metadata and rejects unknown fields", () => {
    const project = {
      id: "/project/app",
      path: "/project/app",
      canonicalPath: "/private/project/app",
      displayName: "app",
      lastOpenedAt: 1_234,
    };

    expect(projectRefSchema.parse(project)).toEqual(project);
    expect(
      pickProjectResultSchema.parse({ selected: true, project }),
    ).toMatchObject({ selected: true, project });
    expect(pickProjectResultSchema.parse({ selected: false })).toEqual({
      selected: false,
    });

    expect(() =>
      projectRefSchema.parse({ ...project, arbitraryFileRead: true }),
    ).toThrow();
    expect(() =>
      pickProjectResultSchema.parse({
        selected: true,
        project: { ...project, id: 42 },
      }),
    ).toThrow();
  });

  it("validates path-independent workspace contracts", () => {
    expect(
      workspaceCreateRequestSchema.parse({ name: "  Release   planning  " }),
    ).toEqual({ name: "Release planning" });
    expect(
      workspaceUpdateRequestSchema.parse({
        workspaceId: "workspace-1",
        defaultProjectId: null,
      }),
    ).toEqual({ workspaceId: "workspace-1", defaultProjectId: null });
    expect(() =>
      workspaceUpdateRequestSchema.parse({ workspaceId: "workspace-1" }),
    ).toThrow();
    expect(() =>
      workspaceMoveSessionRequestSchema.parse({
        sessionFile: "/sessions/one.jsonl",
        toWorkspaceId: "workspace-2",
        copy: true,
      }),
    ).toThrow();

    const workspace = {
      id: "workspace-1",
      name: "Release planning",
      lastOpenedAt: 123,
    };
    expect(
      workspaceListResultSchema.parse({
        activeWorkspaceId: workspace.id,
        activeWorkspace: workspace,
        workspaces: [workspace],
      }),
    ).toMatchObject({ activeWorkspace: workspace });
    expect(() =>
      workspaceListResultSchema.parse({
        workspaces: [{ ...workspace, rootPath: "/must-not-be-identity" }],
      }),
    ).toThrow();

    expect(
      workspaceListResultSchema.parse({
        workspaces: [workspace],
        archivedWorkspaces: [{ ...workspace, id: "workspace-archived" }],
      }).archivedWorkspaces,
    ).toHaveLength(1);
    expect(
      workspaceArchiveSessionRequestSchema.parse({
        workspaceId: workspace.id,
        sessionFile: "/sessions/one.jsonl",
      }),
    ).toEqual({
      workspaceId: workspace.id,
      sessionFile: "/sessions/one.jsonl",
    });
    expect(
      workspaceRestoreSessionRequestSchema.parse({
        workspaceId: workspace.id,
        sessionFile: "/sessions/one.jsonl",
      }),
    ).toEqual({
      workspaceId: workspace.id,
      sessionFile: "/sessions/one.jsonl",
    });
    expect(
      workspaceRenameSessionRequestSchema.parse({
        sessionFile: "/sessions/one.jsonl",
        title: "  My session  ",
      }),
    ).toEqual({ sessionFile: "/sessions/one.jsonl", title: "My session" });
    expect(() =>
      workspaceRenameSessionRequestSchema.parse({
        sessionFile: "/sessions/one.jsonl",
        title: " ",
      }),
    ).toThrow();
    expect(() =>
      workspaceRenameSessionRequestSchema.parse({
        sessionFile: "/sessions/one.jsonl",
        title: "x".repeat(121),
      }),
    ).toThrow();
    expect(
      workspaceListSessionsRequestSchema.parse({
        workspaceId: workspace.id,
        includeArchived: true,
      }),
    ).toEqual({ workspaceId: workspace.id, includeArchived: true });
    expect(
      chatSessionSummarySchema.parse({
        id: "saved-1",
        sessionFile: "/sessions/saved-1.jsonl",
        title: "Saved",
        updatedAtMs: 1,
        messageCount: 1,
        archivedAtMs: 2,
        titleOverride: "Custom title",
      }).titleOverride,
    ).toBe("Custom title");
    expect(
      workspaceUsageRequestSchema.parse({ workspaceId: workspace.id }),
    ).toEqual({
      workspaceId: workspace.id,
    });
    expect(
      workspaceUsageResultSchema.parse({
        workspaceId: workspace.id,
        usage: {
          inputTokens: 10,
          outputTokens: 5,
          cacheReadTokens: 3,
          cacheWriteTokens: 2,
          totalTokens: 20,
          knownCostUsd: 0.12,
          contributorsWithCost: 1,
          contributorsWithoutCost: 2,
        },
        diagnostics: [],
      }).usage.contributorsWithoutCost,
    ).toBe(2);
  });

  it("rejects malformed workspace and session archive lifecycle payloads", () => {
    const sessionRequest = {
      workspaceId: "workspace-1",
      sessionFile: "/sessions/one.jsonl",
    };
    for (const schema of [
      workspaceArchiveSessionRequestSchema,
      workspaceRestoreSessionRequestSchema,
    ]) {
      expect(() =>
        schema.parse({ ...sessionRequest, workspaceId: "" }),
      ).toThrow();
      expect(() =>
        schema.parse({ ...sessionRequest, sessionFile: "" }),
      ).toThrow();
      expect(() =>
        schema.parse({ ...sessionRequest, deleteFile: true }),
      ).toThrow();
    }

    expect(() =>
      workspaceRestoreRequestSchema.parse({ workspaceId: "" }),
    ).toThrow();
    expect(() =>
      workspaceRestoreRequestSchema.parse({
        workspaceId: "workspace-1",
        restoreFiles: true,
      }),
    ).toThrow();
    expect(() =>
      workspaceListSessionsRequestSchema.parse({
        workspaceId: "workspace-1",
        includeArchived: "yes",
      }),
    ).toThrow();
    expect(() =>
      workspaceListSessionsRequestSchema.parse({
        workspaceId: "workspace-1",
        includeArchived: true,
        sessionDir: "/outside",
      }),
    ).toThrow();
    expect(() =>
      chatSessionSummarySchema.parse({
        id: "saved-1",
        sessionFile: "/sessions/saved-1.jsonl",
        title: "Saved",
        updatedAtMs: 1,
        messageCount: 1,
        archivedAtMs: "yesterday",
      }),
    ).toThrow();
  });

  it("normalizes non-text message content arrays to avoid resume validation failures", () => {
    expect(
      chatMessageSchema.parse({
        id: "assistant-1",
        role: "assistant",
        content: [{ type: "thinking", thinking: "hidden" }],
      }),
    ).toMatchObject({
      content: "",
      originalContent: [{ type: "thinking", thinking: "hidden" }],
    });
  });

  it("projects only transcript text while retaining legacy untyped text parts", () => {
    const normalized = chatMessageSchema.parse({
      id: "assistant-private-parts",
      role: "assistant",
      content: [
        { type: "text", text: "Visible answer" },
        { type: "thinking", text: "SECRET_THINKING" },
        { type: "tool", text: "SECRET_TOOL" },
        { text: "Legacy visible answer" },
      ],
    });

    expect(normalized.content).toBe("Visible answer\nLegacy visible answer");
    expect(normalized.content).not.toContain("SECRET");
    expect(normalized.originalContent).toEqual([
      { type: "text", text: "Visible answer" },
      { type: "thinking", text: "SECRET_THINKING" },
      { type: "tool", text: "SECRET_TOOL" },
      { text: "Legacy visible answer" },
    ]);
  });

  it("normalizes persisted user image content for resumed previews", () => {
    expect(
      chatMessageSchema.parse({
        id: "msg-1",
        role: "user",
        content: [
          { type: "text", text: "What is this?" },
          {
            type: "image",
            id: "image-1",
            fileName: "screenshot.png",
            mimeType: "image/png",
            data: "abc123",
          },
        ],
      }),
    ).toMatchObject({
      content: "What is this?",
      originalContent: [
        { type: "text", text: "What is this?" },
        {
          type: "image",
          id: "image-1",
          fileName: "screenshot.png",
          mimeType: "image/png",
          data: "abc123",
        },
      ],
      imageAttachments: [
        {
          id: "image-1",
          fileName: "screenshot.png",
          mimeType: "image/png",
          dataBase64: "abc123",
        },
      ],
    });
  });

  it("normalizes supported message timestamp fallbacks", () => {
    expect(
      chatMessageSchema.parse({
        id: "assistant-1",
        role: "assistant",
        content: [{ type: "text", text: "Done" }],
        createdAt: "2026-09-14T10:00:00.000Z",
        timestamp: "2026-09-14T11:00:00.000Z",
      }),
    ).toMatchObject({
      content: "Done",
      createdAt: Date.parse("2026-09-14T10:00:00.000Z"),
      timestamp: "2026-09-14T11:00:00.000Z",
    });
  });

  it("preserves assistant chain tool-call arguments across repeated snapshot parsing", () => {
    const snapshot = chatSnapshotSchema.parse({
      runtimeId: "runtime-1",
      backendMode: "real",
      state: {},
      messages: [
        {
          id: "assistant-1",
          role: "assistant",
          content: [
            { type: "thinking", thinking: "hidden" },
            { type: "text", text: "Delegating the chain" },
            {
              type: "toolCall",
              id: "tool-call-1",
              name: "subagent",
              arguments: {
                mode: "chain",
                chain: [
                  { agent: "scout", task: "Inspect the snapshot path" },
                  { agent: "worker", task: "Implement the fix" },
                  { agent: "reviewer", task: "Review the result" },
                ],
              },
              privateExtensionField: "discard me",
            },
            { type: "toolResult", result: "not a tool call" },
          ],
        },
      ],
    });

    expect(snapshot.messages[0]).toMatchObject({
      content: "Delegating the chain",
      toolCalls: [
        {
          id: "tool-call-1",
          name: "subagent",
          arguments: {
            mode: "chain",
            chain: [
              { agent: "scout", task: "Inspect the snapshot path" },
              { agent: "worker", task: "Implement the fix" },
              { agent: "reviewer", task: "Review the result" },
            ],
          },
        },
      ],
    });
    expect(snapshot.messages[0]?.toolCalls?.[0]).toEqual({
      id: "tool-call-1",
      name: "subagent",
      arguments: {
        mode: "chain",
        chain: [
          { agent: "scout", task: "Inspect the snapshot path" },
          { agent: "worker", task: "Implement the fix" },
          { agent: "reviewer", task: "Review the result" },
        ],
      },
    });
    expect((snapshot.messages[0] as any).originalContent).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: "toolCall",
          id: "tool-call-1",
          privateExtensionField: "discard me",
        }),
      ]),
    );

    expect(chatSnapshotSchema.parse(snapshot)).toEqual(snapshot);
  });

  it("round-trips normalized pending extension UI requests in recovery snapshots", () => {
    const snapshot = chatSnapshotSchema.parse({
      runtimeId: "runtime-1",
      backendMode: "real",
      state: { isAgentActive: true },
      messages: [],
      pendingExtensionUiRequests: [
        {
          id: "approval-1",
          method: "select",
          title: "Choose a target",
          message: "Select one",
          options: ["alpha", "beta"],
          placeholder: "Target",
          prefill: "alpha",
          timeout: 30_000,
        },
      ],
    });

    expect(snapshot.pendingExtensionUiRequests).toEqual([
      {
        id: "approval-1",
        method: "select",
        title: "Choose a target",
        message: "Select one",
        options: ["alpha", "beta"],
        placeholder: "Target",
        prefill: "alpha",
        timeout: 30_000,
      },
    ]);
    expect(() =>
      chatSnapshotSchema.parse({
        ...snapshot,
        pendingExtensionUiRequests: [
          { id: "approval-2", method: "notify", title: "No response" },
        ],
      }),
    ).toThrow();
  });

  it("drops malformed assistant tool calls and bounds the normalized projection", () => {
    const validCalls = Array.from({ length: 105 }, (_, index) => ({
      type: "toolCall",
      id: `call-${index}`,
      name: "subagent",
      arguments: { task: `Task ${index}` },
      ignored: "extra",
    }));
    const snapshot = chatSnapshotSchema.parse({
      runtimeId: "runtime-1",
      backendMode: "real",
      state: {},
      messages: [
        {
          role: "assistant",
          content: [
            { type: "thinking", thinking: "hidden" },
            { type: "toolCall", name: "missing id", arguments: {} },
            { type: "toolCall", id: "bad-name", name: 42, arguments: {} },
            {
              type: "toolCall",
              id: "bad-arguments",
              name: "subagent",
              arguments: [],
            },
            {
              type: "text",
              id: "not-a-tool-call",
              name: "subagent",
              arguments: {},
            },
            ...validCalls,
          ],
        },
      ],
    });

    expect(snapshot.messages[0]?.content).toBe("");
    expect(snapshot.messages[0]?.toolCalls).toHaveLength(100);
    expect(snapshot.messages[0]?.toolCalls?.[0]).toEqual({
      id: "call-0",
      name: "subagent",
      arguments: { task: "Task 0" },
    });
    expect(snapshot.messages[0]?.toolCalls?.[99]?.id).toBe("call-99");
  });

  it("excludes non-assistant tool calls while retaining text and images", () => {
    const snapshot = chatSnapshotSchema.parse({
      runtimeId: "runtime-1",
      backendMode: "real",
      state: {},
      messages: [
        {
          id: "msg-1",
          role: "user",
          content: [
            { type: "text", text: "What is this?" },
            {
              type: "image",
              id: "image-1",
              fileName: "screenshot.png",
              mimeType: "image/png",
              data: "abc123",
            },
            {
              type: "toolCall",
              id: "untrusted-user-call",
              name: "subagent",
              arguments: { task: "Do not project this" },
            },
          ],
          toolCalls: [
            {
              id: "also-untrusted",
              name: "subagent",
              arguments: { task: "Do not preserve this" },
            },
          ],
        },
      ],
    });

    expect(snapshot.messages[0]).toMatchObject({
      content: "What is this?",
      imageAttachments: [
        {
          id: "image-1",
          fileName: "screenshot.png",
          mimeType: "image/png",
          dataBase64: "abc123",
        },
      ],
    });
    expect(snapshot.messages[0]).not.toHaveProperty("toolCalls");
  });

  it("validates compact, runtime-scoped status DTOs without messages", () => {
    expect(
      chatRuntimeStatusRequestSchema.parse({ runtimeId: "runtime-1" }),
    ).toEqual({ runtimeId: "runtime-1" });
    expect(() =>
      chatRuntimeStatusRequestSchema.parse({
        runtimeId: "runtime-1",
        messages: [],
      }),
    ).toThrow();
    expect(
      chatRuntimeStatusSchema.parse({
        runtimeId: "runtime-1",
        backendMode: "real",
        state: { cwd: "/project", isAgentActive: true },
        usage: {
          inputTokens: 12,
          outputTokens: 0,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          totalTokens: 12,
          reportedFields: ["inputTokens", "totalTokens"],
        },
      }),
    ).toMatchObject({
      runtimeId: "runtime-1",
      usage: { reportedFields: ["inputTokens", "totalTokens"] },
    });
    expect(
      chatRuntimeStatusSchema.parse({
        runtimeId: "runtime-1",
        backendMode: "real",
        state: { isAgentActive: false },
        usage: {
          inputTokens: 12,
          outputTokens: 0,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          totalTokens: 12,
          // A reported optional field with no value carries an authoritative
          // unavailable result across IPC.
          reportedFields: ["inputTokens", "contextUsedTokens"],
        },
      }).usage,
    ).toEqual({
      inputTokens: 12,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      totalTokens: 12,
      reportedFields: ["inputTokens", "contextUsedTokens"],
    });
    expect(() =>
      chatRuntimeStatusSchema.parse({
        runtimeId: "runtime-1",
        backendMode: "real",
        state: { isAgentActive: false },
        messages: [],
      }),
    ).toThrow();
    expect(() =>
      chatRuntimeStatusSchema.parse({
        runtimeId: "runtime-1",
        backendMode: "real",
        state: {
          isAgentActive: false,
          model: { id: "model-1", unboundedModelPayload: "nope" },
        },
      }),
    ).toThrow();
  });

  it("limits multitask contracts to parent-scoped settings and safe task rows", () => {
    expect(
      multitaskModeRequestSchema.parse({ runtimeId: "runtime-7" }),
    ).toEqual({ runtimeId: "runtime-7" });
    expect(
      multitaskModeUpdateRequestSchema.parse({
        runtimeId: "runtime-7",
        mode: "parallel",
      }),
    ).toEqual({ runtimeId: "runtime-7", mode: "parallel" });
    expect(
      multitaskSettingsUpdateRequestSchema.parse({
        runtimeId: "runtime-7",
        settings: {
          model: { provider: "anthropic", modelId: "claude" },
          thinkingLevel: "high",
        },
      }),
    ).toMatchObject({ runtimeId: "runtime-7" });
    expect(
      multitaskStateEventSchema.parse({
        runtimeId: "runtime-7",
        mode: "sequential",
        settings: {},
        activeCount: 1,
        activeLimit: 10,
        tasks: [
          {
            taskNumber: 8,
            generatedName: "Task 8",
            brief: "Investigate the issue",
            lifecycle: "waiting-parent",
            attempt: 2,
            elapsedMs: 500,
            startedAtMs: 1_700_000_000_000,
            progress: "Waiting for plan context",
            phase: "waiting",
            modelCallCount: 2,
            totalTokens: 1_500,
            latestActivity: "Waiting for parent",
            latestActivityAtMs: 1_700_000_000_500,
          },
        ],
      }),
    ).toMatchObject({ runtimeId: "runtime-7", activeLimit: 10 });

    expect(() =>
      multitaskTaskSummarySchema.parse({
        taskNumber: 8,
        generatedName: "Task 8",
        brief: "Private work",
        lifecycle: "completed",
        attempt: 1,
        elapsedMs: 500,
        startedAtMs: 1_700_000_000_000,
      }),
    ).toThrow();
    expect(() => multitaskModeRequestSchema.parse({ runtimeId: "" })).toThrow();
    expect(() =>
      multitaskModeUpdateRequestSchema.parse({
        runtimeId: "runtime-7",
        mode: "parallel",
        childRuntimeId: "not-renderer-safe",
      }),
    ).toThrow();
    expect(() =>
      multitaskTaskSummarySchema.parse({
        taskNumber: 8,
        generatedName: "Task 8",
        brief: "Private work",
        lifecycle: "running",
        attempt: 1,
        elapsedMs: 0,
        sessionFile: "/private/session.jsonl",
      }),
    ).toThrow();
    expect(() =>
      multitaskStateEventSchema.parse({
        runtimeId: "runtime-7",
        mode: "parallel",
        settings: {},
        activeCount: 0,
        activeLimit: 10,
        tasks: [
          {
            taskNumber: 8,
            generatedName: "Task 8",
            brief: "Private work",
            lifecycle: "queued",
            attempt: 1,
            elapsedMs: 0,
            prompt: "private child prompt",
          },
        ],
      }),
    ).toThrow();
    expect(() =>
      multitaskTaskSummarySchema.parse({
        taskNumber: 8,
        generatedName: "Task 8",
        brief: "Private work",
        lifecycle: "running",
        attempt: 1,
        elapsedMs: 0,
        latestActivity: "safe summary",
        reasoning: "private chain of thought must never cross IPC",
      }),
    ).toThrow();
  });

  it("validates delete session requests", () => {
    expect(
      chatDeleteSessionRequestSchema.parse({
        sessionFile: "/tmp/session.jsonl",
      }),
    ).toEqual({ sessionFile: "/tmp/session.jsonl" });
    expect(() => chatDeleteSessionRequestSchema.parse({})).toThrow();
  });

  it("requires exact deleted files for bulk deletion owner cleanup", () => {
    expect(
      chatDeleteAllSessionsResultSchema.parse({
        deleted: true,
        deletedCount: 1,
        skippedCount: 1,
        deletedSessionFiles: ["/tmp/deleted.jsonl"],
      }),
    ).toMatchObject({ deletedSessionFiles: ["/tmp/deleted.jsonl"] });
    expect(() =>
      chatDeleteAllSessionsResultSchema.parse({
        deleted: true,
        deletedCount: 1,
        skippedCount: 0,
      }),
    ).toThrow();
  });

  it("accepts an initial multitask mode only when creating a session", () => {
    expect(
      chatCreateSessionRequestSchema.parse({
        workspaceId: "workspace-1",
        multitaskMode: "parallel",
      }),
    ).toEqual({ workspaceId: "workspace-1", multitaskMode: "parallel" });
    expect(() =>
      chatCreateSessionRequestSchema.parse({
        multitaskMode: "invalid",
      }),
    ).toThrow();
    expect(() =>
      chatCreateSessionRequestSchema.parse({
        multitaskMode: "parallel",
        childRuntimeId: "must-not-cross-boundary",
      }),
    ).toThrow();
  });

  it("validates strict steer and follow-up intervention payloads", () => {
    expect(
      chatInterventionRequestSchema.parse({
        runtimeId: "runtime-1",
        text: "Change direction",
      }),
    ).toEqual({ runtimeId: "runtime-1", text: "Change direction" });
    expect(() =>
      chatInterventionRequestSchema.parse({
        runtimeId: "runtime-1",
        text: "Queue this",
        streamingBehavior: "steer",
      }),
    ).toThrow();
  });

  it("validates strict, request-scoped extension UI response payloads", () => {
    expect(
      chatRespondToExtensionUiRequestSchema.parse({
        runtimeId: "runtime-1",
        requestId: "uuid-1",
        response: { confirmed: true },
      }),
    ).toMatchObject({ runtimeId: "runtime-1", requestId: "uuid-1" });
    expect(() =>
      chatRespondToExtensionUiRequestSchema.parse({
        runtimeId: "runtime-1",
        requestId: "uuid-1",
        response: { confirmed: true, value: "wrong" },
      }),
    ).toThrow();
    expect(() =>
      chatRespondToExtensionUiRequestSchema.parse({
        runtimeId: "runtime-1",
        requestId: "uuid-1",
        response: { value: "x" },
        arbitraryFileWrite: true,
      }),
    ).toThrow();
  });

  it("defaults legacy prompts to the parent and validates task-worker overrides", () => {
    expect(
      chatPromptRequestSchema.parse({
        runtimeId: "runtime-1",
        text: "Summarize these",
        destination: "newTaskSession",
        workerOverrides: {
          model: { provider: "anthropic", modelId: "claude" },
          thinkingLevel: "high",
        },
      }),
    ).toMatchObject({ destination: "newTaskSession" });
    expect(
      chatPromptRequestSchema.parse({ runtimeId: "runtime-1", text: "Legacy" }),
    ).toMatchObject({ destination: "parent" });
    expect(() =>
      chatPromptRequestSchema.parse({
        runtimeId: "runtime-1",
        text: "Bad worker",
        workerOverrides: {
          model: { provider: "x", modelId: "y", runtimeId: "private" },
        },
      }),
    ).toThrow();
  });

  it("validates prompt attachment tokens without file paths", () => {
    expect(
      chatPromptRequestSchema.parse({
        runtimeId: "runtime-1",
        text: "Summarize these",
        attachments: [
          { selectedPathToken: "token-1", sendMode: "pathReference" },
          { selectedPathToken: "token-2", sendMode: "imageInput" },
        ],
        attachmentOwnerId: "owner-generation-1",
      }),
    ).toMatchObject({ runtimeId: "runtime-1" });

    expect(() =>
      chatPromptRequestSchema.parse({
        runtimeId: "runtime-1",
        text: "Summarize this",
        attachments: [
          { selectedPathToken: "token-1", filePath: "/etc/passwd" },
        ],
      }),
    ).toThrow();
    expect(() =>
      chatPromptRequestSchema.parse({
        runtimeId: "runtime-1",
        text: "Do not duplicate this image",
        attachments: [
          { selectedPathToken: "token-1", sendMode: "imageInput" },
          { selectedPathToken: "token-1", sendMode: "imageInput" },
        ],
      }),
    ).toThrow();
  });

  it("validates dropped regular file path import payloads", () => {
    expect(
      attachmentImportDroppedFilesRequestSchema.parse({
        paths: ["/tmp/a.txt", "/tmp/b.bin"],
        projectPath: "/tmp",
        ownerId: "owner-generation-1",
        sessionId: "draft-1",
      }),
    ).toEqual({
      paths: ["/tmp/a.txt", "/tmp/b.bin"],
      projectPath: "/tmp",
      ownerId: "owner-generation-1",
      sessionId: "draft-1",
    });

    expect(() =>
      attachmentImportDroppedFilesRequestSchema.parse({
        paths: [],
        ownerId: "owner-generation-1",
        sessionId: "draft-1",
      }),
    ).toThrow();
    expect(() =>
      attachmentImportDroppedFilesRequestSchema.parse({
        paths: ["/tmp/a.txt"],
        ownerId: "owner-generation-1",
        sessionId: "draft-1",
        recursiveRead: true,
      }),
    ).toThrow();
  });

  it("validates dropped image import payloads", () => {
    expect(
      attachmentImportImageRequestSchema.parse({
        images: [
          {
            fileName: "screenshot.png",
            mimeType: "image/png",
            size: 123,
            dataBase64: "abc123",
          },
        ],
        ownerId: "owner-generation-1",
        sessionId: "draft-1",
      }),
    ).toMatchObject({ images: [{ fileName: "screenshot.png" }] });

    expect(() =>
      attachmentImportImageRequestSchema.parse({
        images: [{ fileName: "x.png", mimeType: "image/png", path: "/tmp/x" }],
        ownerId: "owner-generation-1",
        sessionId: "draft-1",
      }),
    ).toThrow();
  });

  it("validates attachment picker request and token-shaped draft metadata", () => {
    const attachment = {
      id: "draft-1",
      selectedPathToken: "opaque-token-1",
      fileName: "App.tsx",
      displayPath: "src/App.tsx",
      kind: "textFile",
      sendMode: "pathReference",
      outsideProject: false,
      status: "ready",
    };

    expect(
      attachmentPickerRequestSchema.parse({
        projectPath: "/project",
        ownerId: "owner-generation-1",
        sessionId: "draft-1",
      }),
    ).toEqual({
      projectPath: "/project",
      ownerId: "owner-generation-1",
      sessionId: "draft-1",
    });
    expect(attachmentDraftSchema.parse(attachment)).toEqual(attachment);

    expect(() =>
      attachmentPickerRequestSchema.parse({
        ownerId: "owner-generation-1",
        sessionId: "draft-1",
        recursiveRead: true,
      }),
    ).toThrow();
    expect(() =>
      attachmentDraftSchema.parse({
        ...attachment,
        selectedPathToken: undefined,
      }),
    ).toThrow();
    expect(() =>
      attachmentDraftSchema.parse({ ...attachment, sendMode: undefined }),
    ).toThrow();
    expect(() =>
      attachmentDraftSchema.parse({ ...attachment, status: undefined }),
    ).toThrow();
    expect(() =>
      attachmentDraftSchema.parse({ ...attachment, kind: "directory" }),
    ).toThrow();
    expect(() =>
      attachmentDraftSchema.parse({
        ...attachment,
        sendMode: "inlineContents",
      }),
    ).toThrow();

    expect(
      attachmentReleaseRequestSchema.parse({
        ownerId: "runtime-1",
        selectedPathTokens: ["token-1"],
      }),
    ).toMatchObject({ ownerId: "runtime-1" });
    expect(
      attachmentAssignOwnerRequestSchema.parse({
        previousOwnerId: "owner-generation-1",
        previousSessionId: "draft-1",
        ownerId: "owner-generation-2",
        sessionId: "runtime-1",
        selectedPathTokens: ["token-1"],
      }),
    ).toMatchObject({
      previousOwnerId: "owner-generation-1",
      previousSessionId: "draft-1",
      ownerId: "owner-generation-2",
      sessionId: "runtime-1",
    });
    expect(
      attachmentReleaseOwnerRequestSchema.parse({ ownerId: "runtime-1" }),
    ).toEqual({ ownerId: "runtime-1" });
    expect(() =>
      attachmentReleaseRequestSchema.parse({ selectedPathTokens: ["token-1"] }),
    ).toThrow();
    expect(() =>
      attachmentAssignOwnerRequestSchema.parse({
        ownerId: "runtime-1",
        selectedPathTokens: ["token-1"],
      }),
    ).toThrow();
  });
});
