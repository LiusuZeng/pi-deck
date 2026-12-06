import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { chatRuntimeEventSchema } from "../shared/ipcSchemas.js";
import { classifyActivity } from "./activityInbox.js";
import { RuntimeEventBuffer } from "./runtimeEventBuffer.js";
import {
  createInterventionTimelineItem,
  markInterventionQueued,
} from "./interventions.js";
import { emptyOverlays } from "./sessionState.js";
import { shouldReconcileSession } from "./sessionRuntimeReconciliation.js";
import {
  reduceRuntimeEvent,
  type SessionViewModel,
} from "./sessionRuntimeReducer.js";

const zeroUsage = {
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  turns: 0,
};

function session(): SessionViewModel {
  return {
    id: "runtime-1",
    workspaceId: "workspace-a",
    title: "Session",
    project: "Project",
    projectPath: "/workspace-a",
    subtitle: "Idle",
    status: "idle",
    updatedAt: "Now",
    updatedAtMs: 0,
    timeline: [],
    baseState: "idle",
    overlays: { ...emptyOverlays },
    runtimeBacked: true,
    backendMode: "real",
  };
}

describe("sessionRuntimeReducer", () => {
  beforeEach(() => vi.useFakeTimers({ now: 1_000 }));
  afterEach(() => vi.useRealTimers());

  it("keeps a completed message busy through tool work until agent_end", () => {
    const completedMessage = reduceRuntimeEvent(session(), {
      type: "message_update",
      runtimeId: "runtime-1",
      messageId: "assistant-1",
      role: "assistant",
      content: "I will inspect this.",
      done: true,
    } as any);
    const runningTool = reduceRuntimeEvent(completedMessage, {
      type: "tool_execution_start",
      runtimeId: "runtime-1",
      toolCallId: "tool-1",
      toolName: "bash",
      args: { command: "pwd" },
    } as any);
    const ended = reduceRuntimeEvent(runningTool, {
      type: "agent_end",
      runtimeId: "runtime-1",
      status: "success",
    } as any);

    expect(completedMessage).toMatchObject({
      status: "working",
      awaitingAgentEnd: true,
    });
    expect(runningTool).toMatchObject({
      status: "working",
      overlays: { toolRunning: true },
    });
    expect(ended).toMatchObject({
      status: "idle",
      baseState: "idle",
      lifecycle: {
        phase: "terminal",
        outcome: "completed",
        settledAtMs: 1_000,
      },
      completedAtMs: 1_000,
      awaitingAgentEnd: false,
      overlays: { streaming: false, toolRunning: false, retrying: false },
    });
    expect(ended.timeline).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: "assistant-1",
          kind: "assistant",
          streaming: false,
        }),
      ]),
    );
    expect(
      classifyActivity({
        ...ended,
        workspaceName: "Workspace",
      }),
    ).toBe("completed");
  });

  it("settles id-less Pi 0.85 messages before a distinct identically worded follow-up", () => {
    const acknowledgement = "Acknowledged: same marker.";
    const doneEvent = (timestamp: number) => ({
      type: "message_update",
      runtimeId: "runtime-1",
      usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 },
      assistantMessageEvent: {
        type: "done",
        reason: "stop",
        message: {
          role: "assistant",
          content: [{ type: "text", text: acknowledgement }],
          api: "openai-codex-responses",
          provider: "openai-codex",
          model: "gpt-5.6-sol",
          usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 },
          stopReason: "stop",
          timestamp,
        },
      },
    });
    const textDelta = {
      type: "message_update",
      runtimeId: "runtime-1",
      usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 },
      assistantMessageEvent: {
        type: "text_delta",
        contentIndex: 0,
        delta: acknowledgement,
      },
    };
    const textEnd = {
      type: "message_update",
      runtimeId: "runtime-1",
      usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 },
      assistantMessageEvent: {
        type: "text_end",
        contentIndex: 0,
        content: acknowledgement,
      },
    };

    const first = reduceRuntimeEvent(session(), textDelta as any);
    const firstCompleted = reduceRuntimeEvent(
      reduceRuntimeEvent(first, textEnd as any),
      doneEvent(1_000) as any,
    );
    const second = reduceRuntimeEvent(
      reduceRuntimeEvent(firstCompleted, textDelta as any),
      textEnd as any,
    );
    const assistantMessages = second.timeline.filter(
      (item) => item.kind === "assistant",
    );

    // Pi 0.85 JSON/RPC removes live-message snapshots from partial events.
    // Its terminal done event carries the final nested assistant message and
    // timestamp, but no message identity, so identical text must not collapse.
    expect(assistantMessages).toEqual([
      expect.objectContaining({ content: acknowledgement, streaming: false }),
      expect.objectContaining({ content: acknowledgement, streaming: true }),
    ]);
  });

  it("projects raw Pi message boundaries through IPC without merging identical replies", () => {
    const acknowledgement = "Acknowledged: same marker.";
    const delivered: Array<{ type: string }> = [];
    let reduced = session();
    const buffer = new RuntimeEventBuffer({
      deliver: (event) => {
        delivered.push(event);
        reduced = reduceRuntimeEvent(reduced, event);
      },
      isRuntimeVisible: () => true,
    });
    const send = (event: Record<string, unknown>) =>
      buffer.handle(chatRuntimeEventSchema.parse(event));
    const assistantStart = () => ({
      type: "message_start",
      runtimeId: "runtime-1",
      message: {
        role: "assistant",
        content: [],
        stopReason: "pending",
        timestamp: 1_000,
      },
    });
    const assistantEnd = (responseId: string) => ({
      type: "message_end",
      runtimeId: "runtime-1",
      message: {
        role: "assistant",
        content: [
          { type: "text", text: acknowledgement },
          { type: "text", text: "second block" },
        ],
        stopReason: "stop",
        responseId,
        timestamp: 1_000,
      },
    });

    send({ type: "agent_start", runtimeId: "runtime-1" });
    // This tool-only assistant boundary and tool result are present in the
    // captured Pi 0.85 wire stream. They must not become an empty reply.
    send(assistantStart());
    send({
      type: "message_end",
      runtimeId: "runtime-1",
      message: {
        role: "assistant",
        content: [{ type: "toolCall", id: "tool-1", name: "bash" }],
        stopReason: "toolUse",
        responseId: "tool-response",
      },
    });
    send({
      type: "tool_execution_start",
      runtimeId: "runtime-1",
      toolCallId: "tool-1",
      toolName: "bash",
      args: { command: "sleep 5" },
    });
    send({
      type: "tool_execution_end",
      runtimeId: "runtime-1",
      toolCallId: "tool-1",
      toolName: "bash",
      result: { content: [{ type: "text", text: "(no output)" }] },
      isError: false,
    });
    send({
      type: "message_start",
      runtimeId: "runtime-1",
      message: {
        role: "toolResult",
        toolCallId: "tool-1",
        content: [{ type: "text", text: "(no output)" }],
      },
    });
    send({
      type: "message_end",
      runtimeId: "runtime-1",
      message: {
        role: "toolResult",
        toolCallId: "tool-1",
        content: [{ type: "text", text: "(no output)" }],
      },
    });

    for (const responseId of ["response-1", "response-2"]) {
      send(assistantStart());
      send({
        type: "message_update",
        runtimeId: "runtime-1",
        assistantMessageEvent: {
          type: "text_delta",
          contentIndex: 0,
          delta: acknowledgement,
        },
      });
      send(assistantEnd(responseId));
    }

    // Root message_end is a buffer barrier and reaches the renderer schema
    // unchanged; only the reducer supplies its assistant-boundary meaning.
    expect(
      delivered.filter((event) => event.type === "message_end"),
    ).toHaveLength(4);
    expect(
      reduced.timeline.filter((item) => item.kind === "assistant"),
    ).toEqual([
      expect.objectContaining({
        content: `${acknowledgement}\nsecond block`,
        streaming: false,
      }),
      expect.objectContaining({
        content: `${acknowledgement}\nsecond block`,
        streaming: false,
      }),
    ]);
    expect(reduced.timeline.filter((item) => item.kind === "tool")).toEqual([
      expect.objectContaining({ id: "tool-1", status: "success" }),
    ]);
  });

  it("updates the assistant row identified by a normal message id", () => {
    const reduced = reduceRuntimeEvent(
      {
        ...session(),
        timeline: [
          {
            id: "assistant-old",
            kind: "assistant",
            content: "Old partial reply.",
            createdAt: "Now",
            streaming: true,
          },
          {
            id: "assistant-active",
            kind: "assistant",
            content: "Active partial reply.",
            createdAt: "Now",
            streaming: true,
          },
        ],
      },
      chatRuntimeEventSchema.parse({
        type: "message_end",
        runtimeId: "runtime-1",
        message: {
          role: "assistant",
          id: "assistant-old",
          content: [{ type: "text", text: "Old final reply." }],
          stopReason: "stop",
          responseId: "assistant-old",
        },
      }),
    );

    expect(reduced.timeline).toMatchObject([
      {
        id: "assistant-old",
        kind: "assistant",
        content: "Old final reply.",
        streaming: false,
      },
      {
        id: "assistant-active",
        kind: "assistant",
        content: "Active partial reply.",
        streaming: true,
      },
    ]);
  });

  it("keeps an error boundary's content on its identified assistant row", () => {
    const reduced = reduceRuntimeEvent(
      {
        ...session(),
        timeline: [
          {
            id: "assistant-old",
            kind: "assistant",
            content: "Old partial reply.",
            createdAt: "Now",
            streaming: true,
          },
          {
            id: "assistant-active",
            kind: "assistant",
            content: "Active partial reply.",
            createdAt: "Now",
            streaming: true,
          },
        ],
      },
      chatRuntimeEventSchema.parse({
        type: "message_end",
        runtimeId: "runtime-1",
        message: {
          role: "assistant",
          content: [{ type: "text", text: "Old failed reply." }],
          stopReason: "error",
          errorMessage: "Old stream failed.",
          responseId: "assistant-old",
        },
      }),
    );

    expect(reduced).toMatchObject({
      status: "error",
      lifecycle: { phase: "terminal", outcome: "failed" },
    });
    expect(reduced.timeline).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: "assistant-old",
          kind: "assistant",
          content: "Old failed reply.",
        }),
        expect.objectContaining({
          id: "assistant-active",
          kind: "assistant",
          content: "Active partial reply.",
        }),
        expect.objectContaining({
          kind: "diagnostic",
          tone: "error",
          content: "Old stream failed.",
        }),
      ]),
    );
  });

  it("retains Pi message_end thinking and error details", () => {
    const partial = reduceRuntimeEvent(
      reduceRuntimeEvent(
        session(),
        chatRuntimeEventSchema.parse({
          type: "message_start",
          runtimeId: "runtime-1",
          message: { role: "assistant", content: [], stopReason: "pending" },
        }),
      ),
      chatRuntimeEventSchema.parse({
        type: "message_update",
        runtimeId: "runtime-1",
        assistantMessageEvent: { type: "text_delta", delta: "Partial reply." },
      }),
    );
    const failed = reduceRuntimeEvent(
      partial,
      chatRuntimeEventSchema.parse({
        type: "message_end",
        runtimeId: "runtime-1",
        message: {
          role: "assistant",
          content: [
            { type: "text", text: "Partial reply." },
            { type: "thinking", thinking: "Terminal reasoning." },
          ],
          stopReason: "error",
          errorMessage: "Provider stopped the stream.",
          responseId: "late-response-id",
        },
      }),
    );

    expect(failed).toMatchObject({
      status: "error",
      lifecycle: { phase: "terminal", outcome: "failed" },
    });
    expect(failed.timeline).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: "assistant",
          content: "Partial reply.",
          streaming: false,
        }),
        expect.objectContaining({
          kind: "thinking",
          content: "Terminal reasoning.",
          streaming: false,
        }),
        expect.objectContaining({
          kind: "diagnostic",
          tone: "error",
          content: "Provider stopped the stream.",
        }),
      ]),
    );
  });

  it("retains a late Pi message_end during terminal recovery", () => {
    const settled = reduceRuntimeEvent(session(), {
      type: "agent_end",
      runtimeId: "runtime-1",
      status: "success",
    } as any);
    const retained = reduceRuntimeEvent(
      settled,
      chatRuntimeEventSchema.parse({
        type: "message_end",
        runtimeId: "runtime-1",
        message: {
          role: "assistant",
          content: [{ type: "text", text: "Late final reply." }],
          stopReason: "stop",
          responseId: "recovered-response",
        },
      }),
    );

    expect(retained).toMatchObject({
      status: "idle",
      lifecycle: { phase: "terminal", outcome: "completed" },
      lastRuntimeEventLabel: "Retained a late Pi message after turn completion",
    });
    expect(retained.timeline).toEqual([
      expect.objectContaining({
        kind: "assistant",
        content: "Late final reply.",
        streaming: false,
      }),
    ]);
  });

  it("retains terminal thinking while settling an id-less streamed assistant reply", () => {
    const reply = "Visible reply.";
    const thinking = "Terminal reasoning.";
    const streamingReply = reduceRuntimeEvent(session(), {
      type: "message_update",
      runtimeId: "runtime-1",
      assistantMessageEvent: {
        type: "text_delta",
        contentIndex: 0,
        delta: reply,
      },
    } as any);
    const completed = reduceRuntimeEvent(streamingReply, {
      type: "message_update",
      runtimeId: "runtime-1",
      done: true,
      message: {
        role: "assistant",
        content: [{ type: "thinking", thinking }],
      },
      assistantMessageEvent: { type: "done", reason: "stop" },
    } as any);

    // The id-less successful done event must retain its terminal thinking as
    // well as settle the preceding streamed text before the next turn.
    expect(completed.timeline).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: "assistant",
          content: reply,
          streaming: false,
        }),
        expect.objectContaining({
          kind: "thinking",
          content: thinking,
          streaming: false,
        }),
      ]),
    );
  });

  it("retains id-less streamed text and failure diagnostics after a Pi error", () => {
    const reply = "Visible partial reply.";
    const errorMessage = "Provider stopped the stream.";
    const streamingReply = reduceRuntimeEvent(session(), {
      type: "message_update",
      runtimeId: "runtime-1",
      assistantMessageEvent: {
        type: "text_delta",
        contentIndex: 0,
        delta: reply,
      },
    } as any);
    const failed = reduceRuntimeEvent(streamingReply, {
      type: "message_update",
      runtimeId: "runtime-1",
      assistantMessageEvent: {
        type: "error",
        reason: "error",
        error: {
          role: "assistant",
          stopReason: "error",
          errorMessage,
        },
      },
    } as any);

    expect(failed).toMatchObject({
      status: "error",
      baseState: "error",
      lifecycle: { phase: "terminal", outcome: "failed" },
    });
    expect(failed.timeline).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: "assistant",
          content: reply,
          streaming: false,
        }),
        expect.objectContaining({
          kind: "diagnostic",
          tone: "error",
          content: errorMessage,
        }),
      ]),
    );
  });

  it("keeps a sending prompt's retry source through a terminal provider error", () => {
    const sending = {
      ...session(),
      status: "sending" as const,
      baseState: "attaching" as const,
      retryPrompt: { text: "retry this prompt", attachments: [] },
    };
    const started = reduceRuntimeEvent(sending, {
      type: "agent_start",
      runtimeId: "runtime-1",
    } as any);
    const failed = reduceRuntimeEvent(started, {
      type: "agent_end",
      runtimeId: "runtime-1",
      status: "error",
      errorMessage: "provider failed",
    } as any);

    expect(started.retryPrompt).toEqual(sending.retryPrompt);
    expect(failed).toMatchObject({
      status: "error",
      lifecycle: { phase: "terminal", outcome: "failed" },
      retryPrompt: sending.retryPrompt,
    });
  });

  it("projects delegated child outcomes separately from the parent tool phase", () => {
    const running = reduceRuntimeEvent(session(), {
      type: "tool_execution_start",
      runtimeId: "runtime-1",
      toolCallId: "delegation-1",
      toolName: "subagent",
      args: {
        tasks: [
          { agent: "one", task: "Inspect" },
          { agent: "two", task: "Review" },
        ],
      },
    } as any);
    const synthesizing = reduceRuntimeEvent(running, {
      type: "tool_execution_update",
      runtimeId: "runtime-1",
      toolCallId: "delegation-1",
      toolName: "subagent",
      partialResult: {
        content: [{ type: "text", text: "Parallel: 2/2 done, 0 running..." }],
        details: {
          mode: "parallel",
          parentPhase: "synthesizing",
          results: [
            { agent: "one", task: "Inspect", exitCode: 0 },
            { agent: "two", task: "Review", exitCode: 1 },
          ],
        },
      },
    } as any);
    const completed = reduceRuntimeEvent(synthesizing, {
      type: "tool_execution_end",
      runtimeId: "runtime-1",
      toolCallId: "delegation-1",
      // Pi may omit the repeated name at end; retain the running card identity.
      result: {
        details: {
          mode: "parallel",
          results: [
            { agent: "one", task: "Inspect", exitCode: 0 },
            { agent: "two", task: "Review", exitCode: 1 },
          ],
        },
      },
    } as any);

    expect(synthesizing.timeline).toMatchObject([
      {
        kind: "tool",
        status: "running",
        summary: "2 delegated tasks finished · 1 succeeded · 1 failed",
        delegatedStatus: {
          label: "Synthesizing results",
          tone: "working",
        },
        subagentActivity: {
          mode: "parallel",
          children: [{ state: "Waiting for activity" }, { state: "Failed" }],
        },
      },
    ]);
    expect(
      (synthesizing.timeline[0] as any).detailSections.find(
        (section: any) => section.title === "Output",
      ).content,
    ).toBe(
      "Synthesizing results\n2 delegated tasks finished · 1 succeeded · 1 failed",
    );
    expect(completed.timeline).toMatchObject([
      {
        kind: "tool",
        status: "success",
        delegatedStatus: {
          label: "Completed delegated work",
          tone: "success",
        },
        subagentActivity: {
          mode: "parallel",
          children: [{ state: "Completed" }, { state: "Failed" }],
        },
      },
    ]);
  });

  it("projects a cancelled delegated result as an error tool row", () => {
    const running = reduceRuntimeEvent(session(), {
      type: "tool_execution_start",
      runtimeId: "runtime-1",
      toolCallId: "delegation-cancelled",
      toolName: "subagent",
      args: { tasks: [{ agent: "one" }] },
    } as any);
    const cancelled = reduceRuntimeEvent(running, {
      type: "tool_execution_end",
      runtimeId: "runtime-1",
      toolCallId: "delegation-cancelled",
      // A cancelled delegated parent must never render as successful work.
      status: "aborted",
      result: {
        details: {
          results: [{ status: "cancelled", stopReason: "aborted" }],
        },
      },
    } as any);

    expect(cancelled.timeline).toMatchObject([
      {
        id: "delegation-cancelled",
        kind: "tool",
        status: "error",
        delegatedStatus: {
          label: "Delegated work cancelled",
          parentState: "cancelled",
          tone: "error",
        },
      },
    ]);
    expect(cancelled.overlays.toolRunning).toBe(false);
  });

  it("keeps concurrent delegated tool calls independent", () => {
    let projected = reduceRuntimeEvent(session(), {
      type: "tool_execution_update",
      runtimeId: "runtime-1",
      toolCallId: "delegation-a",
      toolName: "subagent",
      partialResult: {
        details: {
          parentPhase: "processing",
          results: [{ status: "completed" }],
        },
      },
    } as any);
    projected = reduceRuntimeEvent(projected, {
      type: "tool_execution_update",
      runtimeId: "runtime-1",
      toolCallId: "delegation-b",
      toolName: "subagent",
      partialResult: {
        details: {
          parentPhase: "running-children",
          results: [{ status: "running" }, { status: "failed" }],
        },
      },
    } as any);

    expect(projected.timeline).toMatchObject([
      {
        id: "delegation-a",
        delegatedStatus: { label: "Processing delegated results" },
      },
      {
        id: "delegation-b",
        delegatedStatus: { label: "Running delegated tasks" },
      },
    ]);
  });

  it("prioritizes an extension dialog over terminal lifecycle events", () => {
    const waiting = reduceRuntimeEvent(session(), {
      type: "extension_ui_request",
      runtimeId: "runtime-1",
      id: "request-1",
      method: "input",
      title: "Confirm target",
    } as any);
    const ended = reduceRuntimeEvent(waiting, {
      type: "agent_end",
      runtimeId: "runtime-1",
      status: "error",
      errorMessage: "backend failed",
    } as any);

    expect(waiting).toMatchObject({
      status: "waiting",
      baseState: "waitingForInput",
      overlays: { needsUserInput: true },
    });
    expect(ended).toMatchObject({
      status: "waiting",
      baseState: "waitingForInput",
      providerErrorObserved: true,
      overlays: { needsUserInput: true },
    });
  });

  it.each(["extension_ui_response_sent", "extension_ui_request_timeout"])(
    "does not resurrect a completed turn after a late %s clear",
    (clearType) => {
      let current = reduceRuntimeEvent(session(), {
        type: "agent_start",
        runtimeId: "runtime-1",
      } as any);
      current = reduceRuntimeEvent(current, {
        type: "extension_ui_request",
        runtimeId: "runtime-1",
        id: "request-1",
        method: "confirm",
        title: "Continue?",
      } as any);
      current = reduceRuntimeEvent(current, {
        type: "agent_end",
        runtimeId: "runtime-1",
        status: "success",
      } as any);

      expect(current).toMatchObject({
        status: "waiting",
        lifecycle: { phase: "terminal", outcome: "completed" },
      });
      const cleared = reduceRuntimeEvent(current, {
        type: clearType,
        runtimeId: "runtime-1",
        requestId: "request-1",
      } as any);
      expect(cleared).toMatchObject({
        status: "idle",
        baseState: "idle",
        completedAtMs: 1_000,
        lifecycle: { phase: "terminal", outcome: "completed" },
        overlays: { needsUserInput: false },
      });
      expect(classifyActivity({ ...cleared, workspaceName: "Workspace" })).toBe(
        "completed",
      );

      const duplicate = reduceRuntimeEvent(cleared, {
        type: clearType,
        runtimeId: "runtime-1",
        requestId: "request-1",
      } as any);
      expect(duplicate).toBe(cleared);
    },
  );

  it("quarantines every dialog after an unknown-delivery response", () => {
    const waiting = reduceRuntimeEvent(session(), {
      type: "extension_ui_request",
      runtimeId: "runtime-1",
      id: "request-1",
      method: "editor",
      title: "Edit",
    } as any);
    const waitingWithSecondDialog = reduceRuntimeEvent(waiting, {
      type: "extension_ui_request",
      runtimeId: "runtime-1",
      id: "request-2",
      method: "confirm",
      title: "Continue?",
    } as any);
    const recovered = reduceRuntimeEvent(waitingWithSecondDialog, {
      type: "extension_ui_response_delivery_unknown",
      runtimeId: "runtime-1",
      requestId: "request-1",
      message: "Delivery is unknown; closing session.",
    } as any);

    expect(recovered).toMatchObject({
      status: "error",
      baseState: "error",
      pendingExtensionUiRequests: [],
      overlays: { needsUserInput: false },
    });
    expect(recovered.timeline.at(-1)).toMatchObject({
      kind: "diagnostic",
      content: "Delivery is unknown; closing session.",
    });
  });

  it("does not let a duplicate post-terminal update revive active presentation", () => {
    const completed = reduceRuntimeEvent(session(), {
      type: "agent_end",
      runtimeId: "runtime-1",
      status: "completed",
    } as any);
    const lateMessage = reduceRuntimeEvent(completed, {
      type: "message_update",
      runtimeId: "runtime-1",
      messageId: "late-message",
      role: "assistant",
      content: "late duplicate",
      done: false,
    } as any);

    expect(lateMessage).toMatchObject({
      status: "idle",
      baseState: "idle",
      lifecycle: { phase: "terminal", outcome: "completed" },
      overlays: { streaming: false },
    });
    expect(lateMessage.timeline).toMatchObject([
      {
        id: "late-message",
        kind: "assistant",
        content: "late duplicate",
        streaming: false,
      },
    ]);
    expect(
      classifyActivity({ ...lateMessage, workspaceName: "Workspace" }),
    ).toBe("completed");
  });

  it("retains late tool details without showing a running delegated card after terminal", () => {
    const completed = reduceRuntimeEvent(session(), {
      type: "agent_end",
      runtimeId: "runtime-1",
      status: "completed",
    } as any);
    const lateTool = reduceRuntimeEvent(completed, {
      type: "tool_execution_update",
      runtimeId: "runtime-1",
      toolCallId: "delegation-late",
      toolName: "subagent",
      partialResult: {
        content: [{ type: "text", text: "Parallel: 1/2 done, 1 running..." }],
        details: {
          parentPhase: "running-children",
          results: [{ status: "completed" }, { status: "running" }],
        },
      },
    } as any);

    expect(lateTool).toMatchObject({
      status: "idle",
      lifecycle: { phase: "terminal", outcome: "completed" },
      overlays: { toolRunning: false },
    });
    expect(lateTool.timeline).toMatchObject([
      {
        id: "delegation-late",
        kind: "tool",
        status: "collapsed",
        delegatedStatus: {
          parentState: "completed",
          label: "Completed delegated work",
          tone: "success",
          children: { queued: 0, running: 0, waiting: 0 },
        },
      },
    ]);
    expect((lateTool.timeline[0] as any).delegatedStatus.detail).not.toContain(
      "running",
    );
  });

  it("keeps completed terminal outcome immutable across a late error", () => {
    const completed = reduceRuntimeEvent(session(), {
      type: "agent_start",
      runtimeId: "runtime-1",
      runId: "turn-a",
    } as any);
    const settled = reduceRuntimeEvent(completed, {
      type: "agent_end",
      runtimeId: "runtime-1",
      runId: "turn-a",
      status: "completed",
    } as any);
    const lateError = reduceRuntimeEvent(settled, {
      type: "message_update",
      runtimeId: "runtime-1",
      messageId: "late-error",
      role: "assistant",
      content: "Useful late provider detail",
      done: true,
      error: "stale failure",
    } as any);

    expect(lateError).toMatchObject({
      status: "idle",
      baseState: "idle",
      providerErrorObserved: false,
      lifecycle: {
        phase: "terminal",
        outcome: "completed",
        turnId: "turn-a",
      },
    });
    expect(lateError.lastError).toBeUndefined();
    expect(lateError.timeline).toMatchObject([
      {
        id: "late-error",
        kind: "assistant",
        content: "Useful late provider detail",
        streaming: false,
      },
    ]);
  });

  it("uses protocol turn ids to reject stale terminal events but accepts untagged completion", () => {
    const turnA = reduceRuntimeEvent(session(), {
      type: "agent_start",
      runtimeId: "runtime-1",
      runId: "turn-a",
    } as any);
    const turnB = reduceRuntimeEvent(
      reduceRuntimeEvent(turnA, {
        type: "agent_end",
        runtimeId: "runtime-1",
        runId: "turn-a",
      } as any),
      {
        type: "agent_start",
        runtimeId: "runtime-1",
        runId: "turn-b",
      } as any,
    );

    const stale = reduceRuntimeEvent(turnB, {
      type: "agent_end",
      runtimeId: "runtime-1",
      runId: "turn-a",
      status: "error",
      error: "old failure",
    } as any);
    expect(stale).toBe(turnB);

    // Pi versions without runId cannot be safely distinguished. Accept their
    // valid completion rather than dropping all untagged agent_end events.
    const untagged = reduceRuntimeEvent(turnB, {
      type: "agent_end",
      runtimeId: "runtime-1",
      status: "completed",
    } as any);
    expect(untagged).toMatchObject({
      status: "idle",
      lifecycle: {
        phase: "terminal",
        outcome: "completed",
        turnId: "turn-b",
      },
    });
  });

  it("keeps multiple requests waiting and resumes only a genuinely active turn", () => {
    let current = reduceRuntimeEvent(session(), {
      type: "agent_start",
      runtimeId: "runtime-1",
    } as any);
    for (const id of ["request-1", "request-2"]) {
      current = reduceRuntimeEvent(current, {
        type: "extension_ui_request",
        runtimeId: "runtime-1",
        id,
        method: "confirm",
        title: id,
      } as any);
    }
    current = reduceRuntimeEvent(current, {
      type: "extension_ui_response_sent",
      runtimeId: "runtime-1",
      requestId: "request-1",
    } as any);
    expect(current).toMatchObject({
      status: "waiting",
      pendingExtensionUiRequests: [{ id: "request-2" }],
    });

    current = reduceRuntimeEvent(current, {
      type: "extension_ui_response_sent",
      runtimeId: "runtime-1",
      requestId: "request-2",
    } as any);
    expect(current).toMatchObject({
      status: "working",
      baseState: "working",
      lifecycle: { phase: "active" },
    });
  });

  it("treats stale runtime events and unknown Extension UI clears as no-ops", () => {
    const current = session();
    expect(
      reduceRuntimeEvent(current, {
        type: "agent_start",
        runtimeId: "stale-runtime",
      } as any),
    ).toBe(current);

    const states: SessionViewModel[] = [
      current,
      {
        ...current,
        status: "error",
        baseState: "error",
        lifecycle: { phase: "terminal", outcome: "failed", settledAtMs: 1 },
      },
      {
        ...current,
        completedAtMs: 1,
        lifecycle: {
          phase: "terminal",
          outcome: "completed",
          settledAtMs: 1,
        },
      },
    ];
    for (const state of states) {
      expect(
        reduceRuntimeEvent(state, {
          type: "extension_ui_response_sent",
          runtimeId: "runtime-1",
          requestId: "missing",
        } as any),
      ).toBe(state);
    }
  });

  it("keeps retry active, records final failure, and records abort completion", () => {
    const retrying = reduceRuntimeEvent(session(), {
      type: "agent_end",
      runtimeId: "runtime-1",
      willRetry: true,
    } as any);
    expect(retrying).toMatchObject({
      lifecycle: { phase: "active" },
      overlays: { retrying: true },
    });
    const failed = reduceRuntimeEvent(retrying, {
      type: "auto_retry_end",
      runtimeId: "runtime-1",
      success: false,
      finalError: "retry exhausted",
    } as any);
    expect(failed).toMatchObject({
      status: "error",
      lifecycle: { phase: "terminal", outcome: "failed" },
    });

    const aborted = reduceRuntimeEvent(
      {
        ...session(),
        status: "aborting",
        lifecycle: { phase: "aborting" },
        overlays: { ...emptyOverlays, streaming: true, toolRunning: true },
        timeline: [
          {
            id: "assistant-aborted",
            kind: "assistant",
            content: "Partial response",
            createdAt: "10:00",
            streaming: true,
          },
        ],
      },
      {
        type: "agent_end",
        runtimeId: "runtime-1",
        messages: [],
        willRetry: false,
      } as any,
    );
    expect(aborted).toMatchObject({
      status: "idle",
      lifecycle: { phase: "terminal", outcome: "aborted" },
      completedAtMs: 1_000,
      overlays: { streaming: false, toolRunning: false, retrying: false },
      timeline: [{ id: "assistant-aborted", streaming: false }],
    });

    const failedDespiteAbort = reduceRuntimeEvent(
      {
        ...session(),
        status: "aborting",
        lifecycle: { phase: "aborting" },
      },
      {
        type: "agent_end",
        runtimeId: "runtime-1",
        error: "Provider failed while aborting.",
        messages: [{ role: "assistant", stopReason: "aborted" }],
        willRetry: false,
      } as any,
    );
    expect(failedDespiteAbort).toMatchObject({
      status: "error",
      lifecycle: { phase: "terminal", outcome: "failed" },
    });
  });

  it("preserves usage while a real-shaped abort leaves id-less user evidence for snapshot refresh", () => {
    const intervention = markInterventionQueued(
      createInterventionTimelineItem({
        id: "steer-aborted",
        interventionKind: "steer",
        content: "Stop after this change",
        createdAt: "10:00",
      }),
    );
    const aborted = reduceRuntimeEvent(
      {
        ...session(),
        status: "working",
        baseState: "working",
        overlays: { ...emptyOverlays, streaming: true },
        timeline: [intervention],
      },
      {
        type: "agent_end",
        runtimeId: "runtime-1",
        messages: [
          { role: "user", content: "Stop after this change" },
          {
            role: "assistant",
            stopReason: "aborted",
            errorMessage: "Request aborted by user.",
            usage: { input: 21, output: 3, cacheRead: 2 },
          },
        ],
        willRetry: false,
      } as any,
    );

    expect(aborted).toMatchObject({
      lifecycle: { phase: "terminal", outcome: "aborted" },
      status: "idle",
      overlays: { streaming: false },
      usageStats: { inputTokens: 21, outputTokens: 3, cacheReadTokens: 2 },
      timeline: [{ id: "steer-aborted", status: "unconfirmed" }],
    });
  });

  it("reconciles queue content and treats a count reset as accepted, not consumed", () => {
    const sending = {
      ...session(),
      status: "working" as const,
      baseState: "working" as const,
      timeline: [
        createInterventionTimelineItem({
          id: "steer-1",
          interventionKind: "steer",
          content: "Focus the tests",
          createdAt: "10:00",
        }),
      ],
    };
    const queued = reduceRuntimeEvent(sending, {
      type: "queue_update",
      runtimeId: "runtime-1",
      steering: ["Focus the tests"],
      followUp: [],
    } as any);
    const countOnlyReset = reduceRuntimeEvent(queued, {
      type: "queue_update",
      runtimeId: "runtime-1",
      steeringCount: 0,
      followUpCount: 0,
    } as any);
    const explicitRemoval = reduceRuntimeEvent(queued, {
      type: "queue_update",
      runtimeId: "runtime-1",
      steering: [],
      followUp: [],
    } as any);

    expect(queued.timeline[0]).toMatchObject({ status: "queued" });
    expect(countOnlyReset.timeline[0]).toMatchObject({ status: "accepted" });
    expect(explicitRemoval.timeline[0]).toMatchObject({ status: "accepted" });
    expect(explicitRemoval.overlays.piQueuedSteeringCount).toBe(0);
  });

  it("marks queued interventions delivery-unconfirmed and clears queue counts on worker exit", () => {
    const detached = reduceRuntimeEvent(
      {
        ...session(),
        status: "working",
        baseState: "working",
        overlays: {
          ...emptyOverlays,
          piQueuedSteeringCount: 1,
          piQueuedFollowUpCount: 1,
        },
        timeline: [
          markInterventionQueued(
            createInterventionTimelineItem({
              id: "steer-1",
              interventionKind: "steer",
              content: "Focus the tests",
              createdAt: "10:00",
            }),
          ),
          markInterventionQueued(
            createInterventionTimelineItem({
              id: "follow-up-1",
              interventionKind: "followUp",
              content: "Summarize afterward",
              createdAt: "10:01",
            }),
          ),
        ],
      },
      { type: "worker_exit", runtimeId: "runtime-1", code: 1 } as any,
    );

    expect(detached.overlays).toMatchObject({
      piQueuedSteeringCount: 0,
      piQueuedFollowUpCount: 0,
    });
    expect(detached.timeline.slice(0, 2)).toMatchObject([
      { id: "steer-1", status: "unconfirmed" },
      { id: "follow-up-1", status: "unconfirmed" },
    ]);
    expect(detached.timeline[0]).toMatchObject({
      failureMessage: expect.stringContaining("disconnected"),
    });
  });

  it("uses a durable user message to consume the same intervention item", () => {
    const current = {
      ...session(),
      status: "working" as const,
      baseState: "working" as const,
      timeline: [
        markInterventionQueued(
          createInterventionTimelineItem({
            id: "steer-1",
            interventionKind: "steer",
            content: "Focus the tests",
            createdAt: "10:00",
          }),
        ),
      ],
    };
    const consumed = reduceRuntimeEvent(current, {
      type: "message_update",
      runtimeId: "runtime-1",
      messageId: "durable-steer-1",
      role: "user",
      content: "Focus the tests",
      done: true,
    } as any);

    expect(consumed.timeline).toHaveLength(1);
    expect(consumed.timeline[0]).toMatchObject({
      id: "steer-1",
      kind: "intervention",
      status: "consumed",
      durableMessageId: "durable-steer-1",
    });
  });

  it("matches durable duplicate text in local timeline order during a snapshot race", () => {
    const current = {
      ...session(),
      status: "working" as const,
      baseState: "working" as const,
      timeline: [
        {
          id: "local-old",
          kind: "user" as const,
          content: "Same text",
          createdAt: "09:59",
        },
        markInterventionQueued(
          createInterventionTimelineItem({
            id: "steer-1",
            interventionKind: "steer",
            content: "Same text",
            createdAt: "10:00",
          }),
        ),
        {
          id: "local-future",
          kind: "user" as const,
          content: "Same text",
          createdAt: "10:02",
        },
      ],
    };
    const reconciled = reduceRuntimeEvent(current, {
      type: "agent_end",
      runtimeId: "runtime-1",
      status: "success",
      messages: [
        { id: "durable-old", role: "user", content: "Same text" },
        {
          id: "durable-intervention",
          role: "user",
          content: "Same text",
        },
      ],
    } as any);

    expect(reconciled.timeline[1]).toMatchObject({
      id: "steer-1",
      status: "consumed",
      durableMessageId: "durable-intervention",
    });
    expect(reconciled.timeline).toHaveLength(3);
  });

  it("uses durable agent_end messages, but not agent_end alone, as consumption evidence", () => {
    const interventionItem = markInterventionQueued(
      createInterventionTimelineItem({
        id: "follow-up-1",
        interventionKind: "followUp",
        content: "Summarize afterward",
        createdAt: "10:00",
      }),
    );
    const endedWithoutEvidence = reduceRuntimeEvent(
      {
        ...session(),
        status: "working",
        baseState: "working",
        timeline: [interventionItem],
      },
      { type: "agent_end", runtimeId: "runtime-1", status: "success" } as any,
    );
    const endedWithEvidence = reduceRuntimeEvent(
      {
        ...session(),
        status: "working",
        baseState: "working",
        timeline: [interventionItem],
      },
      {
        type: "agent_end",
        runtimeId: "runtime-1",
        status: "success",
        messages: [
          {
            id: "durable-follow-up-1",
            role: "user",
            content: "Summarize afterward",
          },
        ],
      } as any,
    );

    expect(endedWithoutEvidence.timeline[0]).toMatchObject({
      status: "queued",
    });
    expect(endedWithEvidence.timeline[0]).toMatchObject({
      status: "consumed",
      durableMessageId: "durable-follow-up-1",
    });
  });

  it("projects cumulative subagent updates by tool call without cross-call leakage", () => {
    const args = {
      tasks: [
        { agent: "worker", task: "Inspect A" },
        { agent: "worker", task: "Inspect B" },
      ],
    };
    const startedA = reduceRuntimeEvent(session(), {
      type: "tool_execution_start",
      runtimeId: "runtime-1",
      toolCallId: "subagent-a",
      toolName: "subagent",
      args,
    } as any);
    const startedBoth = reduceRuntimeEvent(startedA, {
      type: "tool_execution_start",
      runtimeId: "runtime-1",
      toolCallId: "subagent-b",
      toolName: "subagent",
      args: { agent: "reviewer", task: "Review separately" },
    } as any);
    const updatedA = reduceRuntimeEvent(startedBoth, {
      type: "tool_execution_update",
      runtimeId: "runtime-1",
      toolCallId: "subagent-a",
      toolName: "subagent",
      args,
      partialResult: {
        details: {
          mode: "parallel",
          results: [
            {
              agent: "worker",
              task: "Inspect A",
              exitCode: 0,
              messages: [
                {
                  role: "assistant",
                  content: [{ type: "toolCall", name: "read", arguments: {} }],
                },
              ],
              usage: { turns: 1, input: 10, output: 0 },
            },
            {
              agent: "worker",
              task: "Inspect B",
              exitCode: -1,
              messages: [],
              usage: { turns: 0, input: 0, output: 0 },
            },
          ],
        },
      },
    } as any);

    const callA = updatedA.timeline.find((item) => item.id === "subagent-a");
    const callB = updatedA.timeline.find((item) => item.id === "subagent-b");
    expect(callA).toMatchObject({
      kind: "tool",
      subagentActivity: {
        mode: "parallel",
        children: [
          { index: 0, state: "Activity observed", agent: "worker" },
          { index: 1, state: "Waiting for activity", agent: "worker" },
        ],
      },
    });
    expect(callB).toMatchObject({
      kind: "tool",
      subagentActivity: {
        mode: "single",
        children: [{ index: 0, agent: "reviewer", history: [] }],
      },
    });
  });

  it("retains final subagent details and terminalizes only on tool end", () => {
    const args = { agent: "worker", task: "Finish" };
    const partial = reduceRuntimeEvent(session(), {
      type: "tool_execution_update",
      runtimeId: "runtime-1",
      toolCallId: "subagent-final",
      toolName: "subagent",
      args,
      partialResult: {
        details: {
          mode: "single",
          results: [
            {
              agent: "worker",
              task: "Finish",
              exitCode: 0,
              messages: [],
              usage: { turns: 0, input: 0, output: 0 },
            },
          ],
        },
      },
    } as any);
    const ended = reduceRuntimeEvent(partial, {
      type: "tool_execution_end",
      runtimeId: "runtime-1",
      toolCallId: "subagent-final",
      toolName: "subagent",
      result: {
        content: [{ type: "text", text: "done" }],
        details: {
          mode: "single",
          results: [
            {
              agent: "worker",
              task: "Finish",
              exitCode: 0,
              messages: [
                {
                  role: "assistant",
                  content: [{ type: "text", text: "Public handoff" }],
                },
              ],
              usage: { turns: 1, input: 4, output: 2 },
            },
          ],
        },
      },
      isError: false,
    } as any);

    expect(
      (partial.timeline[0] as any).subagentActivity.children[0].state,
    ).toBe("Waiting for activity");
    expect(
      (ended.timeline[0] as any).subagentActivity.children[0],
    ).toMatchObject({
      state: "Completed",
      completedTurns: 1,
      latest: "Public handoff",
    });
  });

  it.each([false, true])(
    "finalizes parent abort without erasing known failures (production event: %s)",
    (production) => {
      const args = {
        tasks: [
          { agent: "failed", task: "Known failure" },
          { agent: "active", task: "Still working" },
        ],
      };
      const running = reduceRuntimeEvent(session(), {
        type: "tool_execution_update",
        runtimeId: "runtime-1",
        toolCallId: "subagent-abort",
        toolName: "subagent",
        args,
        partialResult: {
          details: {
            mode: "parallel",
            results: [
              {
                agent: "failed",
                task: "Known failure",
                exitCode: 1,
                errorMessage: "failed",
                messages: [],
                usage: zeroUsage,
              },
              {
                agent: "active",
                task: "Still working",
                exitCode: -1,
                messages: [],
                usage: zeroUsage,
              },
            ],
          },
        },
      } as any);
      const aborted = reduceRuntimeEvent({ ...running, status: "aborting" }, {
        type: "agent_end",
        runtimeId: "runtime-1",
        ...(production
          ? { messages: [], willRetry: false }
          : { status: "aborted" }),
      } as any);

      expect(
        (aborted.timeline[0] as any).subagentActivity.children.map(
          (child: any) => child.state,
        ),
      ).toEqual(["Failed", "Interrupted"]);
      expect(aborted).toMatchObject({
        status: "idle",
        overlays: { toolRunning: false },
        timeline: [{ status: "error" }],
      });
    },
  );

  it("finalizes unresolved children on worker exit and ignores stale updates", () => {
    const args = { agent: "worker", task: "In flight" };
    const running = reduceRuntimeEvent(session(), {
      type: "tool_execution_start",
      runtimeId: "runtime-1",
      toolCallId: "subagent-exit",
      toolName: "subagent",
      args,
    } as any);
    const exited = reduceRuntimeEvent(running, {
      type: "worker_exit",
      runtimeId: "runtime-1",
      intentional: false,
      code: 1,
    } as any);
    const stale = reduceRuntimeEvent(exited, {
      type: "tool_execution_update",
      runtimeId: "runtime-1",
      toolCallId: "subagent-exit",
      toolName: "subagent",
      args,
      partialResult: {
        details: {
          mode: "single",
          results: [
            {
              agent: "worker",
              task: "In flight",
              exitCode: 0,
              messages: [{ role: "assistant", content: "late" }],
              usage: { turns: 1, input: 1 },
            },
          ],
        },
      },
    } as any);

    expect((exited.timeline[0] as any).subagentActivity.children[0].state).toBe(
      "Interrupted",
    );
    expect(stale).toBe(exited);
    expect(
      reduceRuntimeEvent(exited, {
        type: "tool_execution_end",
        runtimeId: "runtime-1",
        toolCallId: "subagent-exit",
        toolName: "subagent",
        args,
        result: {
          details: {
            mode: "single",
            results: [
              {
                agent: "worker",
                task: "In flight",
                exitCode: 0,
                messages: [{ role: "assistant", content: "too late" }],
                usage: { turns: 1, input: 1 },
              },
            ],
          },
        },
      } as any),
    ).toBe(exited);
  });

  it("settles a missing tool end as unknown while completing its canonical lifecycle", () => {
    const started = reduceRuntimeEvent(session(), {
      type: "agent_start",
      runtimeId: "runtime-1",
    } as any);
    const running = reduceRuntimeEvent(started, {
      type: "tool_execution_update",
      runtimeId: "runtime-1",
      toolCallId: "subagent-settled",
      toolName: "subagent",
      args: { agent: "worker", task: "Maybe done" },
      partialResult: {
        details: {
          mode: "single",
          results: [
            {
              agent: "worker",
              task: "Maybe done",
              exitCode: 0,
              messages: [{ role: "assistant", content: "progress" }],
              usage: { turns: 1, input: 1 },
            },
          ],
        },
      },
    } as any);
    const settled = reduceRuntimeEvent(running, {
      type: "agent_settled",
      runtimeId: "runtime-1",
    } as any);

    expect(settled).toMatchObject({
      status: "idle",
      baseState: "idle",
      completedAtMs: 1_000,
      lifecycle: {
        phase: "terminal",
        outcome: "completed",
        settledAtMs: 1_000,
      },
      overlays: { toolRunning: false },
      timeline: [
        {
          status: "collapsed",
          subagentActivity: { children: [{ state: "Unknown" }] },
        },
      ],
    });
    expect(classifyActivity({ ...settled, workspaceName: "Workspace" })).toBe(
      "completed",
    );
    expect(shouldReconcileSession(settled)).toBe(false);
  });

  it("finalizes unresolved children when an error update precedes agent_settled", () => {
    const started = reduceRuntimeEvent(session(), {
      type: "agent_start",
      runtimeId: "runtime-1",
    } as any);
    const running = reduceRuntimeEvent(started, {
      type: "tool_execution_update",
      runtimeId: "runtime-1",
      toolCallId: "subagent-error-recovery",
      toolName: "subagent",
      args: { agent: "worker", task: "Recover" },
      partialResult: { details: { mode: "single", results: [] } },
    } as any);

    const failed = reduceRuntimeEvent(running, {
      type: "message_update",
      runtimeId: "runtime-1",
      role: "assistant",
      done: true,
      status: "error",
      provider: "openai-codex",
      error: "Provided authentication token is invalid",
    } as any);
    const settled = reduceRuntimeEvent(failed, {
      type: "agent_settled",
      runtimeId: "runtime-1",
    } as any);

    expect(failed).toMatchObject({
      status: "error",
      failureKind: "auth-required",
      lifecycle: { phase: "terminal", outcome: "failed" },
    });
    expect(failed.timeline).toContainEqual(
      expect.objectContaining({
        status: "collapsed",
        subagentActivity: expect.objectContaining({
          children: [expect.objectContaining({ state: "Unknown" })],
        }),
      }),
    );
    expect(settled).toBe(failed);
  });

  it("does not revive a terminal turn when agent_settled follows agent_end", () => {
    const started = reduceRuntimeEvent(session(), {
      type: "agent_start",
      runtimeId: "runtime-1",
    } as any);
    const running = reduceRuntimeEvent(started, {
      type: "tool_execution_update",
      runtimeId: "runtime-1",
      toolCallId: "subagent-normal-end",
      toolName: "subagent",
      args: { agent: "worker", task: "Finish" },
      partialResult: { details: { mode: "single", results: [] } },
    } as any);
    const ended = reduceRuntimeEvent(running, {
      type: "agent_end",
      runtimeId: "runtime-1",
      status: "success",
    } as any);

    const settled = reduceRuntimeEvent(ended, {
      type: "agent_settled",
      runtimeId: "runtime-1",
    } as any);
    expect(settled).toBe(ended);
    expect(
      reduceRuntimeEvent(settled, {
        type: "agent_settled",
        runtimeId: "runtime-1",
      } as any),
    ).toBe(ended);
  });

  it("rejects a run-id-tagged stale agent_settled event", () => {
    const currentTurn = reduceRuntimeEvent(session(), {
      type: "agent_start",
      runtimeId: "runtime-1",
      runId: "turn-b",
    } as any);
    const currentTurnWithSubagent = reduceRuntimeEvent(currentTurn, {
      type: "tool_execution_update",
      runtimeId: "runtime-1",
      toolCallId: "subagent-current",
      toolName: "subagent",
      args: { agent: "worker", task: "Current turn" },
      partialResult: { details: { mode: "single", results: [] } },
    } as any);
    expect(
      reduceRuntimeEvent(currentTurnWithSubagent, {
        type: "agent_settled",
        runtimeId: "runtime-1",
        runId: "turn-a",
      } as any),
    ).toBe(currentTurnWithSubagent);
  });

  it("preserves failure, abort, and pending-input evidence while recovering a settled subagent", () => {
    const unresolvedSubagent = (current: SessionViewModel) =>
      reduceRuntimeEvent(current, {
        type: "tool_execution_update",
        runtimeId: "runtime-1",
        toolCallId: "subagent-recovery",
        toolName: "subagent",
        args: { agent: "worker", task: "Recover" },
        partialResult: { details: { mode: "single", results: [] } },
      } as any);
    const started = reduceRuntimeEvent(session(), {
      type: "agent_start",
      runtimeId: "runtime-1",
    } as any);

    const failed = reduceRuntimeEvent(
      {
        ...unresolvedSubagent(started),
        status: "error",
        baseState: "error",
        providerErrorObserved: true,
        failureKind: "auth-required",
      },
      { type: "agent_settled", runtimeId: "runtime-1" } as any,
    );
    expect(failed).toMatchObject({
      status: "error",
      baseState: "error",
      completedAtMs: undefined,
      lifecycle: { phase: "terminal", outcome: "failed" },
      providerErrorObserved: true,
      failureKind: "auth-required",
    });

    const aborted = reduceRuntimeEvent(
      {
        ...unresolvedSubagent(started),
        status: "aborting",
        lifecycle: { phase: "aborting" },
      },
      { type: "agent_settled", runtimeId: "runtime-1" } as any,
    );
    expect(aborted).toMatchObject({
      status: "idle",
      lifecycle: { phase: "terminal", outcome: "aborted" },
      completedAtMs: 1_000,
      timeline: [
        { subagentActivity: { children: [{ state: "Interrupted" }] } },
      ],
    });

    const waiting = reduceRuntimeEvent(
      reduceRuntimeEvent(started, {
        type: "extension_ui_request",
        runtimeId: "runtime-1",
        id: "request-1",
        method: "confirm",
        title: "Continue?",
      } as any),
      {
        type: "tool_execution_update",
        runtimeId: "runtime-1",
        toolCallId: "subagent-waiting",
        toolName: "subagent",
        args: { agent: "worker", task: "Recover" },
        partialResult: { details: { mode: "single", results: [] } },
      } as any,
    );
    const settledWhileWaiting = reduceRuntimeEvent(waiting, {
      type: "agent_settled",
      runtimeId: "runtime-1",
    } as any);
    expect(settledWhileWaiting).toMatchObject({
      status: "waiting",
      baseState: "waitingForInput",
      completedAtMs: 1_000,
      lifecycle: { phase: "terminal", outcome: "completed" },
      pendingExtensionUiRequests: [{ id: "request-1" }],
      overlays: { needsUserInput: true },
    });
  });

  it("detaches an intentional worker exit into a resumable saved row", () => {
    const exited = reduceRuntimeEvent(
      {
        ...session(),
        status: "working",
        baseState: "working",
        sessionFile: "/workspace-a/session.jsonl",
        pendingExtensionUiRequests: [
          { id: "request-1", method: "confirm", title: "Continue?" },
        ],
      },
      {
        type: "worker_exit",
        runtimeId: "runtime-1",
        intentional: true,
        code: 143,
      } as any,
    );

    expect(exited).toMatchObject({
      status: "idle",
      baseState: "idle",
      runtimeBacked: false,
      resumeBacked: true,
      pendingExtensionUiRequests: [],
      overlays: { needsUserInput: false },
    });
  });
});
