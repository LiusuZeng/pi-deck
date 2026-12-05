import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { chatSnapshotSchema } from "../shared/ipcSchemas.js";
import { buildActivityInbox } from "./activityInbox.js";
import { emptyOverlays, selectSidebarIndicator } from "./sessionState.js";
import { reduceRuntimeEvent } from "./sessionRuntimeReducer.js";
import { defaultAgentWorkflowDefinition } from "./workflows/agentWorkflowDefinition.js";
import { __rendererTestHooks, AutolinkedText, MarkdownView } from "./App.js";
import {
  COMPOSER_DRAFT_STORAGE_KEY,
  ComposerDraftPersistence,
} from "./composerDraftPersistence.js";

it("keeps live sidebar buckets in source order while idle saved rows use recency", () => {
  const liveSession = (id: string, updatedAtMs: number) => ({
    id,
    title: id,
    subtitle: "Working",
    project: "Project",
    projectPath: "/tmp/project",
    status: "working",
    updatedAt: "Now",
    updatedAtMs,
    timeline: [],
    baseState: "working",
    overlays: { ...emptyOverlays },
    runtimeBacked: true,
  });
  const savedSession = (id: string, updatedAtMs: number) => ({
    ...liveSession(id, updatedAtMs),
    status: "idle",
    baseState: "idle",
    runtimeBacked: false,
  });

  const first = liveSession("first", 300);
  const second = liveSession("second", 100);
  expect(
    __rendererTestHooks
      .buildRealSessionInbox([first, second] as any, "")
      .working.map((session: any) => session.id),
  ).toEqual(["first", "second"]);

  expect(
    __rendererTestHooks
      .buildRealSessionInbox(
        [first, { ...second, updatedAtMs: 400 }] as any,
        "",
      )
      .working.map((session: any) => session.id),
  ).toEqual(["first", "second"]);

  expect(
    __rendererTestHooks
      .buildRealSessionInbox(
        [savedSession("older", 100), savedSession("newer", 200)] as any,
        "",
      )
      .idleSaved.map((session: any) => session.id),
  ).toEqual(["newer", "older"]);
});

it("only prevents the default paste when supported images are imported", () => {
  const textFile = { name: "notes.txt", type: "text/plain" } as File;
  const imageFile = { name: "capture.png", type: "image/png" } as File;
  const preventDefault = vi.fn();
  const importImages = vi.fn();

  __rendererTestHooks.importPastedImageAttachments(
    [textFile],
    preventDefault,
    importImages,
  );
  expect(preventDefault).not.toHaveBeenCalled();
  expect(importImages).not.toHaveBeenCalled();

  __rendererTestHooks.importPastedImageAttachments(
    [textFile, imageFile],
    preventDefault,
    importImages,
  );
  expect(preventDefault).toHaveBeenCalledOnce();
  expect(importImages).toHaveBeenCalledWith([imageFile]);
});

it("only materializes the Work inbox model while Work is visible", () => {
  const activitySource = {
    id: "runtime-1",
    workspaceId: "workspace-a",
    title: "Working session",
    workspaceName: "Workspace A",
    updatedAtMs: 100,
    baseState: "working",
    overlays: { ...emptyOverlays },
  } as any;

  expect(
    __rendererTestHooks.activityInboxModelForPrimaryView(
      { kind: "session" } as any,
      [activitySource],
    ),
  ).toBeUndefined();
  expect(
    __rendererTestHooks.activityInboxModelForPrimaryView(
      { kind: "work", scope: { type: "all" } } as any,
      [activitySource],
    )?.totalCount,
  ).toBe(1);
});

it("renders pipe tables as safe semantic table markup", () => {
  const markup = renderToStaticMarkup(
    createElement(MarkdownView, {
      markdown: [
        "| Country | Temperature | Source |",
        "|---|---:|---|",
        "| Canada | **35.2°C** | [ECCC](https://example.com) |",
      ].join("\n"),
    }),
  );

  expect(markup).toContain('<div class="markdown-table-scroll"><table>');
  expect(markup).toContain("<thead>");
  expect(markup).toContain("<tbody>");
  expect(markup).toContain("<strong><span>35.2°C</span></strong>");
  expect(markup).toContain('href="https://example.com"');
  expect(markup).not.toContain("|---|---:|---|");
});

it("renders bare URLs as safe clickable links in MarkdownView", () => {
  const markup = renderToStaticMarkup(
    createElement(MarkdownView, {
      markdown: "Message link: https://rippling.slack.com/archives/C123/p123.",
    }),
  );

  expect(markup).toContain(
    'href="https://rippling.slack.com/archives/C123/p123"',
  );
  expect(markup).toContain(
    '<a href="https://rippling.slack.com/archives/C123/p123" rel="noreferrer" target="_blank">https://rippling.slack.com/archives/C123/p123</a><span>.</span>',
  );
});

it("renders tool-detail plain text URLs as links without markdown emphasis", () => {
  const markup = renderToStaticMarkup(
    createElement("pre", null, [
      createElement(AutolinkedText, {
        key: "text",
        text: "**raw** output: https://example.com/logs",
      }),
    ]),
  );

  expect(markup).toContain("<span>**raw** output: </span>");
  expect(markup).toContain('href="https://example.com/logs"');
  expect(markup).not.toContain("<strong>");
});

it("computes composer-aware reveal scrolling for expanded timeline details", () => {
  expect(
    __rendererTestHooks.timelineDetailsRevealScrollDelta({
      scrollRect: { top: 100, bottom: 520, height: 420 },
      composerRect: { top: 480, bottom: 580, height: 100 },
      targetRect: { top: 410, bottom: 510, height: 100 },
    }),
  ).toBe(42);

  expect(
    __rendererTestHooks.timelineDetailsRevealScrollDelta({
      scrollRect: { top: 100, bottom: 520, height: 420 },
      composerRect: { top: 480, bottom: 580, height: 100 },
      targetRect: { top: 180, bottom: 320, height: 140 },
    }),
  ).toBe(0);
});

it("keeps the bottom of oversized expanded details reachable", () => {
  const scrollRect = { top: 100, bottom: 520, height: 420 };
  const composerRect = { top: 480, bottom: 580, height: 100 };
  const targetRect = { top: 80, bottom: 620, height: 540 };
  const firstDelta = __rendererTestHooks.timelineDetailsRevealScrollDelta({
    scrollRect,
    composerRect,
    targetRect,
  });

  expect(firstDelta).toBe(152);
  expect(
    __rendererTestHooks.timelineDetailsRevealScrollDelta({
      scrollRect,
      composerRect,
      targetRect: {
        top: targetRect.top - firstDelta,
        bottom: targetRect.bottom - firstDelta,
        height: targetRect.height,
      },
    }),
  ).toBe(0);

  const fractionalTarget = { top: 80.25, bottom: 620.25, height: 540 };
  const fractionalDelta = __rendererTestHooks.timelineDetailsRevealScrollDelta({
    scrollRect,
    composerRect,
    targetRect: fractionalTarget,
  });
  expect(fractionalDelta).toBe(153);
  expect(
    __rendererTestHooks.timelineDetailsRevealScrollDelta({
      scrollRect,
      composerRect,
      targetRect: {
        top: fractionalTarget.top - fractionalDelta,
        bottom: fractionalTarget.bottom - fractionalDelta,
        height: fractionalTarget.height,
      },
    }),
  ).toBe(0);
});

it("keeps timeline scroll ownership exclusive across directional reader intent", () => {
  expect(
    __rendererTestHooks.timelineScrollOwnerAfterUserIntent(
      "details",
      "toward-end",
    ),
  ).toBe("reader");
  expect(
    __rendererTestHooks.timelineScrollOwnerAfterUserIntent(
      "bottom",
      "away-from-end",
    ),
  ).toBe("reader");
  expect(
    __rendererTestHooks.timelineScrollOwnerAfterUserIntent(
      "bottom",
      "toward-end",
    ),
  ).toBe("bottom");
  expect(
    __rendererTestHooks.timelineScrollOwnerAfterScroll({
      owner: "details",
      nearBottom: true,
      userIntent: false,
      userDirection: "unknown",
    }),
  ).toBe("details");
  expect(
    __rendererTestHooks.timelineScrollOwnerAfterScroll({
      owner: "bottom",
      nearBottom: false,
      userIntent: false,
      userDirection: "unknown",
    }),
  ).toBe("bottom");
  expect(
    __rendererTestHooks.timelineScrollOwnerAfterScroll({
      owner: "bottom",
      nearBottom: true,
      userIntent: true,
      userDirection: "away-from-end",
    }),
  ).toBe("reader");
  expect(
    __rendererTestHooks.timelineScrollOwnerAfterScroll({
      owner: "reader",
      nearBottom: true,
      userIntent: false,
      userDirection: "unknown",
    }),
  ).toBe("reader");
  expect(
    __rendererTestHooks.timelineScrollOwnerAfterScroll({
      owner: "reader",
      nearBottom: true,
      userIntent: true,
      userDirection: "toward-end",
    }),
  ).toBe("bottom");
});

it("maps timeline scroll keys to their navigation direction", () => {
  expect(
    __rendererTestHooks.timelineScrollDirectionForKey("ArrowUp", false),
  ).toBe("away-from-end");
  expect(__rendererTestHooks.timelineScrollDirectionForKey("Home", false)).toBe(
    "away-from-end",
  );
  expect(__rendererTestHooks.timelineScrollDirectionForKey(" ", true)).toBe(
    "away-from-end",
  );
  expect(__rendererTestHooks.timelineScrollDirectionForKey("End", false)).toBe(
    "toward-end",
  );
  expect(__rendererTestHooks.timelineScrollDirectionForKey(" ", false)).toBe(
    "toward-end",
  );
  expect(
    __rendererTestHooks.timelineScrollDirectionForKey("Enter", false),
  ).toBe(undefined);
});

it("scrolls upward when an expanded detail starts above the timeline viewport", () => {
  expect(
    __rendererTestHooks.timelineDetailsRevealScrollDelta({
      scrollRect: { top: 100, bottom: 520, height: 420 },
      targetRect: { top: 80, bottom: 180, height: 100 },
    }),
  ).toBe(-32);
});

it("tracks timeline bottom-follow state with a stable threshold", () => {
  expect(
    __rendererTestHooks.timelineBottomDistance({
      scrollHeight: 1_000,
      scrollTop: 520,
      clientHeight: 400,
    }),
  ).toBe(80);
  expect(
    __rendererTestHooks.timelineBottomDistance({
      scrollHeight: 300,
      scrollTop: 0,
      clientHeight: 400,
    }),
  ).toBe(0);
  expect(
    __rendererTestHooks.shouldAutoFollowTimelineUpdate({
      sessionChanged: false,
      followingBottom: true,
    }),
  ).toBe(true);
  expect(
    __rendererTestHooks.shouldAutoFollowTimelineUpdate({
      sessionChanged: false,
      followingBottom: false,
    }),
  ).toBe(false);
  expect(
    __rendererTestHooks.shouldAutoFollowTimelineUpdate({
      sessionChanged: true,
      followingBottom: false,
    }),
  ).toBe(true);
});

describe("timeline presentation grouping", () => {
  const user = (id: string) => ({
    id,
    kind: "user",
    content: `prompt ${id}`,
    createdAt: "10:00",
  });
  const assistant = (id: string) => ({
    id,
    kind: "assistant",
    content: `answer ${id}`,
    createdAt: "10:01",
  });
  const intervention = (id: string) => ({
    id,
    kind: "intervention",
    interventionKind: "steer",
    status: "queued",
    content: `instruction ${id}`,
    createdAt: "10:01",
  });
  const thinking = (id: string, streaming = false) => ({
    id,
    kind: "thinking",
    content: "internal work",
    createdAt: "10:01",
    streaming,
  });
  const tool = (
    id: string,
    status: "running" | "success" | "error" | "collapsed" = "success",
  ) => ({
    id,
    kind: "tool",
    title: "read",
    status,
    summary: '{"title":"read","result":"raw"}',
    details: '{"title":"read","result":"raw"}',
    createdAt: "10:01",
  });

  it("groups consecutive tools and thinking between user and assistant messages", () => {
    const grouped = __rendererTestHooks.timelinePresentationItems([
      user("u1"),
      tool("t1"),
      thinking("th1"),
      tool("t2"),
      assistant("a1"),
    ] as any) as any[];

    expect(grouped.map((item) => item.kind)).toEqual([
      "message",
      "activity",
      "message",
    ]);
    expect(grouped[1]).toMatchObject({
      id: "agent-activity-t1",
      state: "completed",
    });
    expect(grouped[1].items.map((item: any) => item.id)).toEqual([
      "t1",
      "th1",
      "t2",
    ]);
  });

  it("keeps a queued intervention visible between active agent activity", () => {
    const grouped = __rendererTestHooks.timelinePresentationItems([
      user("u1"),
      tool("t1", "running"),
      intervention("i1"),
      tool("t2", "running"),
    ] as any) as any[];

    expect(grouped.map((item) => item.kind)).toEqual([
      "message",
      "activity",
      "message",
      "activity",
    ]);
    expect(grouped[2].item).toMatchObject({
      id: "i1",
      kind: "intervention",
      status: "queued",
    });
  });

  it("keeps separate turns and active trailing activity deterministic", () => {
    const timeline = [
      user("u1"),
      tool("t1"),
      assistant("a1"),
      user("u2"),
      thinking("th2", true),
      tool("t2", "running"),
    ] as any;
    const grouped = __rendererTestHooks.timelinePresentationItems(
      timeline,
    ) as any[];

    expect(
      grouped
        .filter((item) => item.kind === "activity")
        .map((item) => ({ id: item.id, state: item.state })),
    ).toEqual([
      { id: "agent-activity-t1", state: "completed" },
      { id: "agent-activity-th2", state: "running" },
    ]);
    expect(__rendererTestHooks.timelinePresentationItems(timeline)).toEqual(
      grouped,
    );
  });

  it("keeps completed activity groups open for the whole working turn", () => {
    const grouped = __rendererTestHooks.timelinePresentationItems([
      user("u1"),
      tool("t1", "success"),
      assistant("a1"),
    ] as any) as any[];
    const activityGroup = grouped[1];

    expect(activityGroup).toMatchObject({ state: "completed" });
    expect(
      __rendererTestHooks.shouldDefaultOpenActivityGroup({
        group: activityGroup,
        sessionStatus: "working",
      }),
    ).toBe(true);
    expect(
      __rendererTestHooks.shouldDefaultOpenActivityGroup({
        group: activityGroup,
        sessionStatus: "idle",
      }),
    ).toBe(false);
  });

  it("marks tool failures without hiding diagnostics in an activity group", () => {
    const grouped = __rendererTestHooks.timelinePresentationItems([
      user("u1"),
      tool("t1", "error"),
      {
        id: "d1",
        kind: "diagnostic",
        tone: "error",
        content: "Provider failed",
        createdAt: "10:02",
      },
      assistant("a1"),
    ] as any) as any[];

    expect(grouped.map((item) => item.kind)).toEqual([
      "message",
      "activity",
      "diagnostic",
      "message",
    ]);
    expect(grouped[1]).toMatchObject({ state: "error" });
    expect(grouped[2].item).toMatchObject({
      kind: "diagnostic",
      tone: "error",
    });
  });

  it("projects repetitive tool calls into fewer semantic milestones", () => {
    const trace = [
      thinking("th1"),
      tool("read-1"),
      tool("read-2"),
      { ...tool("search-1"), title: "search" },
      ...Array.from({ length: 48 }, (_, index) => tool(`read-${index + 3}`)),
      { ...tool("bash-1"), title: "bash" },
    ] as any;
    const milestones = __rendererTestHooks.activityMilestones(trace) as any[];

    expect(milestones).toHaveLength(5);
    expect(milestones.map((milestone) => milestone.items.length)).toEqual([
      1, 2, 1, 48, 1,
    ]);
    expect(milestones.map((milestone) => milestone.label)).toEqual([
      "Reasoned about the task",
      "Inspected files",
      "Searched the codebase",
      "Inspected files",
      "Ran a shell command",
    ]);
    expect(__rendererTestHooks.activityMilestoneLabel(milestones[3])).toBe(
      "Inspected files · 48 raw steps",
    );
  });

  it("does not merge distinct tools that share a display label", () => {
    const milestones = __rendererTestHooks.activityMilestones([
      { ...tool("grep-1"), title: "grep" },
      { ...tool("search-1"), title: "search" },
    ] as any) as any[];

    expect(milestones).toHaveLength(2);
    expect(milestones.map((milestone) => milestone.label)).toEqual([
      "Searched the codebase",
      "Searched the codebase",
    ]);
  });

  it("keeps failed calls as their own visible semantic milestone", () => {
    const milestones = __rendererTestHooks.activityMilestones([
      tool("read-1"),
      tool("read-failed", "error"),
      tool("read-2"),
    ] as any) as any[];

    expect(milestones.map((milestone) => milestone.state)).toEqual([
      "completed",
      "error",
      "completed",
    ]);
    expect(milestones.map((milestone) => milestone.items.length)).toEqual([
      1, 1, 1,
    ]);
  });

  it("uses delegated parent phases and child summaries in Agent activity", () => {
    const delegated = {
      ...tool("delegated-1", "running"),
      title: "subagent",
      summary: "Parallel: 3/3 done, 0 running...",
      delegatedStatus: {
        label: "Synthesizing results",
        detail: "3 delegated tasks finished · 2 succeeded · 1 failed",
        tone: "working",
        parentState: "running",
        parentPhase: "synthesizing",
        children: {
          total: 3,
          queued: 0,
          running: 0,
          waiting: 0,
          succeeded: 2,
          failed: 1,
          cancelled: 0,
          finished: 0,
        },
      },
    } as any;

    expect(__rendererTestHooks.activitySemanticLabel(delegated)).toBe(
      "Synthesizing results",
    );
    expect(__rendererTestHooks.activityStepLabel(delegated)).toBe(
      "Synthesizing results",
    );
    expect(__rendererTestHooks.activityStepSummary(delegated)).toBe(
      "3 delegated tasks finished · 2 succeeded · 1 failed",
    );
  });

  it("uses conservative activity labels instead of raw serialized summaries", () => {
    expect(__rendererTestHooks.activitySemanticLabel(tool("t1") as any)).toBe(
      "Inspected files",
    );
    expect(__rendererTestHooks.activityStepLabel(tool("t1") as any)).toBe(
      "Read",
    );
    expect(
      __rendererTestHooks.activityStepLabel({
        ...tool("t2"),
        title: '{"tool":"read"}',
      } as any),
    ).toBe("Tool");
    expect(
      __rendererTestHooks.activityStepSummary(tool("t3") as any),
    ).toBeUndefined();
    expect(
      __rendererTestHooks.activityStepSummary({
        ...tool("t4"),
        summary: "src/renderer/App.tsx",
        details: "full details",
      } as any),
    ).toBe("src/renderer/App.tsx");
  });
});

describe("tool execution activity details", () => {
  it("groups a cancelled delegated result as error activity", () => {
    const item = __rendererTestHooks.toolTimelineItemFromRuntimeEvent(
      {
        type: "tool_execution_end",
        runtimeId: "runtime-test",
        toolCallId: "delegation-cancelled",
        toolName: "subagent",
        status: "aborted",
        result: {
          details: {
            results: [{ status: "cancelled", stopReason: "aborted" }],
          },
        },
      } as any,
      "success",
    ) as any;
    const grouped = __rendererTestHooks.timelinePresentationItems([
      item,
    ] as any) as any[];

    expect(item).toMatchObject({
      status: "error",
      delegatedStatus: {
        label: "Delegated work cancelled",
        parentState: "cancelled",
        tone: "error",
      },
    });
    expect(grouped).toMatchObject([
      { kind: "activity", state: "error", items: [{ status: "error" }] },
    ]);
  });

  it("separates command input, stdout, stderr, and exit status", () => {
    const item = __rendererTestHooks.toolTimelineItemFromRuntimeEvent(
      {
        type: "tool_execution_end",
        runtimeId: "runtime-test",
        toolCallId: "tool-bash",
        toolName: "bash",
        args: { command: "npm test -- --run App.test.ts" },
        result: {
          stdout: "✓ renderer tests passed",
          stderr: "node warning on stderr",
          exitCode: 0,
        },
        status: "completed",
        isError: false,
      } as any,
      "success",
    ) as any;

    expect(item.summary).toBe("npm test -- --run App.test.ts");
    expect(item.detailSections.map((section: any) => section.title)).toEqual([
      "Command",
      "stdout",
      "stderr",
      "Exit status",
    ]);
    expect(item.detailSections[0].content).toBe(
      "npm test -- --run App.test.ts",
    );
    expect(item.detailSections[1].content).toContain("renderer tests passed");
    expect(item.detailSections[2]).toMatchObject({
      title: "stderr",
      content: "node warning on stderr",
      tone: "error",
    });
    expect(item.detailSections[3].content).toContain("code: 0");
    expect(item.detailSections[3].content).toContain("status: completed");
    expect(item.details).not.toContain('"args"');
  });

  it("shows combined output honestly when stdout and stderr are not separate", () => {
    const item = __rendererTestHooks.toolTimelineItemFromRuntimeEvent(
      {
        type: "tool_execution_end",
        runtimeId: "runtime-test",
        toolCallId: "tool-combined",
        toolName: "bash",
        args: { command: "npm run build" },
        output: "build output from Pi",
        status: "completed",
      } as any,
      "success",
    ) as any;

    expect(item.detailSections.map((section: any) => section.title)).toEqual([
      "Command",
      "Output",
      "Exit status",
    ]);
    expect(item.detailSections[1]).toMatchObject({
      title: "Output",
      content: "build output from Pi",
    });
  });

  it("updates one running command step from partial output to final output", () => {
    const session = {
      id: "runtime-test",
      title: "Test session",
      project: "Project",
      projectPath: "/tmp/project",
      subtitle: "Working",
      status: "working",
      updatedAt: "Now",
      updatedAtMs: 0,
      timeline: [],
      baseState: "working",
      overlays: { ...emptyOverlays },
      runtimeBacked: true,
      backendMode: "real",
    } as any;

    const withPartial = reduceRuntimeEvent(session, {
      type: "tool_execution_update",
      runtimeId: "runtime-test",
      toolCallId: "tool-bash",
      toolName: "bash",
      args: { command: "npm test" },
      output: "partial test output",
    } as any) as any;
    const withFinal = reduceRuntimeEvent(withPartial, {
      type: "tool_execution_end",
      runtimeId: "runtime-test",
      toolCallId: "tool-bash",
      toolName: "bash",
      result: { content: [{ type: "text", text: "final test output" }] },
      status: "completed",
    } as any) as any;

    expect(withFinal.timeline).toHaveLength(1);
    expect(withFinal.timeline[0].summary).toBe("npm test");
    expect(withFinal.timeline[0].detailSections[0]).toMatchObject({
      title: "Command",
      content: "npm test",
    });
    expect(withFinal.timeline[0].detailSections[1]).toMatchObject({
      title: "Output",
      content: "final test output",
    });
    expect(withFinal.timeline[0].details).not.toContain("partial test output");
  });

  it("preserves latest incremental output when final status has no output", () => {
    const session = {
      id: "runtime-test",
      title: "Test session",
      project: "Project",
      projectPath: "/tmp/project",
      subtitle: "Working",
      status: "working",
      updatedAt: "Now",
      updatedAtMs: 0,
      timeline: [],
      baseState: "working",
      overlays: { ...emptyOverlays },
      runtimeBacked: true,
      backendMode: "real",
    } as any;

    const withPartial = reduceRuntimeEvent(session, {
      type: "tool_execution_update",
      runtimeId: "runtime-test",
      toolCallId: "tool-bash",
      toolName: "bash",
      args: { command: "npm test" },
      output: "latest streamed test output",
    } as any) as any;
    const withFinalStatus = reduceRuntimeEvent(withPartial, {
      type: "tool_execution_end",
      runtimeId: "runtime-test",
      toolCallId: "tool-bash",
      toolName: "bash",
      status: "completed",
      isError: false,
    } as any) as any;

    expect(withFinalStatus.timeline).toHaveLength(1);
    expect(withFinalStatus.timeline[0].summary).toBe("npm test");
    expect(withFinalStatus.timeline[0].detailSections).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ title: "Command", content: "npm test" }),
        expect.objectContaining({
          title: "Output",
          content: "latest streamed test output",
        }),
        expect.objectContaining({ title: "Exit status" }),
      ]),
    );
  });

  it("surfaces failed command stderr and error text", () => {
    const item = __rendererTestHooks.toolTimelineItemFromRuntimeEvent(
      {
        type: "tool_execution_end",
        runtimeId: "runtime-test",
        toolCallId: "tool-fail",
        toolName: "bash",
        args: { command: "npm test" },
        output: "combined failure output",
        stderr: "expected failure stack",
        errorMessage: "process exited 1",
        exitCode: 1,
        status: "error",
        isError: true,
      } as any,
      "error",
    ) as any;

    expect(item.status).toBe("error");
    expect(item.detailSections).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          title: "stderr",
          content: "expected failure stack",
        }),
        expect.objectContaining({
          title: "Output",
          content: "combined failure output",
        }),
        expect.objectContaining({
          title: "Error",
          content: "process exited 1",
        }),
        expect.objectContaining({ title: "Exit status" }),
      ]),
    );
  });
});

it("restores persisted subagent activity after real snapshot normalization", () => {
  const snapshot = chatSnapshotSchema.parse({
    runtimeId: "runtime-subagent-snapshot",
    backendMode: "real",
    workspaceId: "workspace-a",
    state: { cwd: "/tmp/project", isAgentActive: false },
    messages: [
      {
        id: "assistant-tool-call",
        role: "assistant",
        content: [
          {
            type: "toolCall",
            id: "persisted-subagent-call",
            name: "subagent",
            arguments: {
              chain: [
                { agent: "worker", task: "Implement" },
                { agent: "reviewer", task: "Review" },
              ],
            },
          },
        ],
        // chatSnapshotSchema's normalized field is the supported restore path.
        // The schema-specific regression owns deriving this from raw content.
        toolCalls: [
          {
            id: "persisted-subagent-call",
            name: "subagent",
            arguments: {
              chain: [
                { agent: "worker", task: "Implement" },
                { agent: "reviewer", task: "Review" },
              ],
            },
          },
        ],
      },
      {
        id: "persisted-tool-result",
        role: "toolResult",
        toolCallId: "persisted-subagent-call",
        toolName: "subagent",
        content: [{ type: "text", text: "Chain stopped" }],
        isError: true,
        details: {
          mode: "chain",
          agentScope: "user",
          projectAgentsDir: null,
          results: [
            {
              agent: "worker",
              task: "Implement",
              step: 1,
              exitCode: 1,
              stopReason: "error",
              errorMessage: "Implementation failed",
              messages: [
                {
                  role: "assistant",
                  content: [
                    { type: "thinking", thinking: "private analysis" },
                    { type: "toolCall", name: "grep", arguments: {} },
                    { type: "text", text: "Public progress" },
                  ],
                },
              ],
              usage: { turns: 1, input: 8, output: 2 },
            },
          ],
        },
      },
    ],
  });
  const session = __rendererTestHooks.sessionFromSnapshot(snapshot);

  const tool = session.timeline.find(
    (item: any) => item.id === "persisted-subagent-call",
  ) as any;
  expect(tool).toMatchObject({
    kind: "tool",
    title: "subagent",
    status: "error",
    delegatedStatus: {
      label: "Delegated work failed",
      tone: "error",
      parentState: "failed",
    },
    subagentActivity: {
      mode: "chain",
      children: [
        { index: 0, step: 1, state: "Failed" },
        { index: 1, step: 2, state: "Not run" },
      ],
    },
  });
  expect(JSON.stringify(tool.subagentActivity)).toContain("Public progress");
  expect(JSON.stringify(tool.subagentActivity)).not.toContain(
    "private analysis",
  );
  expect(tool.subagentActivity.children[0].lastObservedAtMs).toBeUndefined();
});

it("keeps a defensive raw tool-call fallback before snapshot normalization", () => {
  expect(
    __rendererTestHooks.subagentArgsFromSnapshotMessages([
      {
        role: "assistant",
        content: [
          {
            type: "toolCall",
            id: "raw-call",
            name: "subagent",
            arguments: { agent: "worker", task: "Raw fallback" },
          },
        ],
      },
    ] as any),
  ).toEqual({
    "raw-call": { agent: "worker", task: "Raw fallback" },
  });
});

it("restores details-only normalized subagent history without inventing live state", () => {
  const session = __rendererTestHooks.sessionFromSnapshot({
    runtimeId: "runtime-normalized-snapshot",
    backendMode: "real",
    workspaceId: "workspace-a",
    state: { cwd: "/tmp/project", isAgentActive: false },
    messages: [
      {
        id: "normalized-result",
        role: "toolResult",
        toolCallId: "normalized-call",
        toolName: "subagent",
        content: "Finished",
        details: {
          mode: "parallel",
          results: [
            {
              agent: "worker",
              task: "Persisted work",
              exitCode: 0,
              messages: [
                { role: "assistant", content: "Persisted public handoff" },
              ],
              usage: { turns: 1, input: 3, output: 2 },
            },
          ],
        },
      },
    ],
  } as any);

  expect((session.timeline[0] as any).subagentActivity).toMatchObject({
    mode: "parallel",
    children: [
      {
        index: 0,
        state: "Completed",
        history: [{ kind: "text", text: "Persisted public handoff" }],
      },
    ],
  });
});

it("offers every active workflow workspace once and excludes archived workspaces", () => {
  const workspace = (id: string, name: string) => ({
    id,
    name,
    lastOpenedAt: 1,
  });
  expect(
    __rendererTestHooks
      .activeWorkflowScopeChoices(
        workspace("workspace-a", "Alpha"),
        [
          workspace("workspace-a", "Alpha"),
          workspace("workspace-b", "Beta"),
          workspace("workspace-c", "Archived"),
        ],
        [workspace("workspace-c", "Archived")],
      )
      .map(({ id, name }) => ({ id, name })),
  ).toEqual([
    { id: "workspace-a", name: "Alpha" },
    { id: "workspace-b", name: "Beta" },
  ]);
});

it("keeps workspace-owned workflow drafts through navigation and fences delayed saves", () => {
  const definition = defaultAgentWorkflowDefinition();
  const draft = {
    definition,
    baselineDefinition: definition,
    draft: JSON.stringify(definition, null, 2),
    selectedId: definition.entryNodeId,
    scopeWorkspaceId: "workspace-a",
    baselineScopeWorkspaceId: null,
    revision: 4,
    view: "json" as const,
  };
  const editors = {
    "workspace-a": { sessionId: "editor-a", draft },
    "workspace-b": {
      sessionId: "editor-b",
      draft: { ...draft, revision: 1, scopeWorkspaceId: "workspace-b" },
    },
  };

  // Leaving A does not clear it or accidentally return its draft for B.
  expect(editors["workspace-b"]?.draft?.definition.name).toBe(definition.name);
  expect(
    __rendererTestHooks.retainWorkflowBuilderSaveFailure(
      editors,
      "workspace-a",
      "editor-a",
      draft,
      "disk full",
    )["workspace-a"]?.draft,
  ).toMatchObject({ saveError: "disk full", revision: 4 });
  // A JSON Save can update Build just before navigation unmounts the editor;
  // retain its failure even if App has the preceding draft revision.
  expect(
    __rendererTestHooks.retainWorkflowBuilderSaveFailure(
      {
        "workspace-a": {
          sessionId: "editor-a",
          draft: { ...draft, revision: 3 },
        },
      },
      "workspace-a",
      "editor-a",
      draft,
      "disk full",
    )["workspace-a"]?.draft,
  ).toMatchObject({ saveError: "disk full" });

  // A response for the captured payload must not remove a newer edit.
  expect(
    __rendererTestHooks.completeWorkflowBuilderSave(
      {
        "workspace-a": {
          sessionId: "editor-a",
          draft: { ...draft, revision: 5 },
        },
        "workspace-b": editors["workspace-b"],
      },
      "workspace-a",
      "editor-a",
      draft,
    ),
  ).toHaveProperty("workspace-a");
  expect(
    __rendererTestHooks.completeWorkflowBuilderSave(
      editors,
      "workspace-a",
      "editor-a",
      draft,
    ),
  ).toEqual({ "workspace-b": editors["workspace-b"] });

  // A new workflow can have precisely the same local draft/revision as a
  // cancelled predecessor. The session identity, not text or revision, fences
  // both delayed success and delayed failure.
  const reopened = {
    "workspace-a": {
      sessionId: "editor-new",
      draft: { ...draft, revision: 0 },
    },
  };
  const oldSave = { ...draft, revision: 0 };
  expect(
    __rendererTestHooks.completeWorkflowBuilderSave(
      reopened,
      "workspace-a",
      "editor-old",
      oldSave,
    ),
  ).toBe(reopened);
  expect(
    __rendererTestHooks.retainWorkflowBuilderSaveFailure(
      reopened,
      "workspace-a",
      "editor-old",
      oldSave,
      "disk full",
    ),
  ).toBe(reopened);
  expect(
    __rendererTestHooks.retainWorkflowBuilderDraft(
      reopened,
      "workspace-a",
      "editor-old",
      oldSave,
    ),
  ).toBe(reopened);

  // Session fencing also applies when the replacement edits the same saved
  // workflow or a different one: editor identity is intentionally independent
  // of the workflow ID and the local revision/text happen to match.
  const sameWorkflowReopened = {
    "workspace-a": {
      sessionId: "editor-same-workflow-reopen",
      definition,
      draft: oldSave,
    },
  };
  const differentWorkflow = {
    "workspace-a": {
      sessionId: "editor-different-workflow",
      definition: defaultAgentWorkflowDefinition(),
      draft: oldSave,
    },
  };
  for (const replacement of [sameWorkflowReopened, differentWorkflow]) {
    expect(
      __rendererTestHooks.completeWorkflowBuilderSave(
        replacement,
        "workspace-a",
        "editor-old",
        oldSave,
      ),
    ).toBe(replacement);
    expect(
      __rendererTestHooks.retainWorkflowBuilderSaveFailure(
        replacement,
        "workspace-a",
        "editor-old",
        oldSave,
        "disk full",
      ),
    ).toBe(replacement);
  }
});

it("progressively discloses the stable default workspace", () => {
  const workspace = (id: string, name: string, isDefault = false) => ({
    id,
    name,
    ...(isDefault ? { isDefault: true } : {}),
    lastOpenedAt: 1,
  });
  const defaultWorkspace = workspace(
    "workspace-default",
    "Default workspace",
    true,
  );
  const namedWorkspace = workspace("workspace-named", "Named workspace");

  expect(
    __rendererTestHooks.workspaceRowsForProgressiveDisclosure([
      defaultWorkspace,
    ]),
  ).toEqual([]);
  expect(
    __rendererTestHooks.workspaceRowsForProgressiveDisclosure([
      defaultWorkspace,
      namedWorkspace,
    ]),
  ).toEqual([defaultWorkspace, namedWorkspace]);
  expect(
    __rendererTestHooks.workspaceRowsForProgressiveDisclosure([namedWorkspace]),
  ).toEqual([namedWorkspace]);
});

it("uses Pi durable sessionId instead of a canonical file path", () => {
  const session = __rendererTestHooks.sessionFromSummary(
    {
      id: "/sessions/canonical.jsonl",
      sessionFile: "/sessions/canonical.jsonl",
      sessionId: "pi-durable-id",
      title: "Saved session",
      updatedAtMs: 1,
      messageCount: 2,
    } as any,
    "workspace-a",
    "project-a",
  );

  expect(session).toMatchObject({
    id: "pi-durable-id",
    sessionId: "pi-durable-id",
    sessionFile: "/sessions/canonical.jsonl",
  });
});

it("carries durable saved-session completion metadata into Work", () => {
  const session = __rendererTestHooks.sessionFromSummary(
    {
      id: "/sessions/completed.jsonl",
      sessionFile: "/sessions/completed.jsonl",
      sessionId: "completed-session",
      title: "Completed saved session",
      updatedAtMs: 2_000,
      completedAtMs: 1_500,
      messageCount: 2,
    } as any,
    "workspace-a",
    "project-a",
  );

  const [source] = __rendererTestHooks.activitySourceSessions([session], {
    "workspace-a": "Workspace A",
  });
  expect(source?.completedAtMs).toBe(1_500);
  expect(buildActivityInbox([source as any]).groups.completed).toHaveLength(1);
});

it("qualifies estimated and partial saved-session metadata in the rendered time copy", () => {
  const session = __rendererTestHooks.sessionFromSummary(
    {
      id: "/sessions/capped.jsonl",
      sessionFile: "/sessions/capped.jsonl",
      title: "Capped saved session",
      updatedAtMs: Date.now() - 60_000,
      messageCount: 63,
      messageCountIsComplete: false,
      updatedAtIsEstimated: true,
    } as any,
    "workspace-a",
  );

  // These helpers are the same ones used by the Saved sessions row's visible
  // relative time and title/accessible name, not a duplicate test projection.
  expect(session.updatedAt).toContain("estimated time");
  expect(session.updatedAt).toContain("partial summary");
  expect(__rendererTestHooks.savedSessionTimeDescription(session)).toContain(
    "Estimated update time from the file modification time",
  );
  expect(__rendererTestHooks.savedSessionTimeDescription(session)).toContain(
    "Partial session summary; preview and message count may be incomplete",
  );
});

it("re-homes fake fixtures to the bootstrapped workspace", () => {
  const sessions = __rendererTestHooks.fakeSessionsForWorkspace({
    id: "fixture-bootstrap",
    name: "Fixture workspace",
    defaultProjectId: "fixture-project",
    lastOpenedAt: 1,
  });

  expect(sessions.length).toBeGreaterThan(0);
  expect(new Set(sessions.map((session: any) => session.workspaceId))).toEqual(
    new Set(["fixture-bootstrap"]),
  );
  expect(new Set(sessions.map((session: any) => session.project))).toEqual(
    new Set(["Fixture workspace"]),
  );
});

it("resolves global creation to the default workspace and first-send owner", () => {
  const current = {
    id: "workspace-current",
    name: "Current",
    lastOpenedAt: 1,
  };
  const defaultWorkspace = {
    id: "workspace-default",
    name: "Default",
    isDefault: true,
    lastOpenedAt: 2,
  };

  expect(
    __rendererTestHooks.defaultWorkspaceFor(
      [current, defaultWorkspace],
      current,
    ),
  ).toBe(defaultWorkspace);
  expect(
    __rendererTestHooks.workspaceForSessionOwner(
      {
        workspaceId: defaultWorkspace.id,
        project: defaultWorkspace.name,
      },
      current,
      [current, defaultWorkspace],
    ),
  ).toBe(defaultWorkspace);
});

it("offers active draft ownership choices by stable id and excludes archived workspaces", () => {
  const current = {
    id: "workspace-current",
    name: "Current",
    lastOpenedAt: 1,
  };
  const duplicateCurrent = { ...current, name: "Renamed current" };
  const named = {
    id: "workspace-named",
    name: "Named",
    lastOpenedAt: 2,
  };
  const archived = {
    id: "workspace-archived",
    name: "Archived",
    lastOpenedAt: 3,
  };

  expect(
    __rendererTestHooks
      .newSessionWorkspaceOwnershipChoices(
        current,
        [
          duplicateCurrent,
          named,
          archived,
          { id: "demo-deleted-workspace", name: "Invalid", lastOpenedAt: 4 },
        ],
        [archived],
      )
      .map((workspace) => [workspace.id, workspace.name]),
  ).toEqual([
    ["workspace-current", "Current"],
    ["workspace-named", "Named"],
  ]);
});

it("re-homes only draft ownership context while preserving draft identity and selections", () => {
  const source = {
    id: "workspace-source",
    name: "Source",
    defaultProjectId: "project-source",
    defaultProject: {
      id: "project-source",
      path: "/tmp/source",
      canonicalPath: "/tmp/source",
      displayName: "Source",
      lastOpenedAt: 1,
    },
    lastOpenedAt: 1,
  };
  const destination = {
    id: "workspace-destination",
    name: "Destination",
    lastOpenedAt: 2,
  };
  const draft = {
    ...__rendererTestHooks.draftSessionForWorkspace(
      source,
      "draft-session-1",
      "real",
    ),
    modelLabel: "provider / model-a",
    thinkingLevel: "high",
  };

  expect(
    __rendererTestHooks.rehomeDraftSession(draft, destination),
  ).toMatchObject({
    id: "draft-session-1",
    workspaceId: "workspace-destination",
    project: "Destination",
    projectPath: "Managed context",
    modelLabel: "provider / model-a",
    thinkingLevel: "high",
    draftSession: true,
    runtimeBacked: false,
  });
  expect(
    "projectId" in __rendererTestHooks.rehomeDraftSession(draft, destination),
  ).toBe(false);
});

function baseSession() {
  return {
    id: "session-1",
    workspaceId: "workspace-a",
    title: "Session",
    project: "Project",
    projectPath: "/tmp/project",
    subtitle: "Idle",
    status: "idle",
    updatedAt: "Now",
    updatedAtMs: Date.now(),
    timeline: [],
    baseState: "idle",
    overlays: emptyOverlays,
    runtimeBacked: true,
    backendMode: "real",
  } as const;
}

function productionAssistantMessage(
  stopReason: "error" | "stop" | "aborted",
  errorMessage?: string,
) {
  return {
    role: "assistant",
    content: [],
    api: "openai-completions",
    provider: "fake-provider",
    model: "fake-model",
    responseId: "response-1",
    usage: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: {
        input: 0,
        output: 0,
        cacheRead: 0,
        cacheWrite: 0,
        total: 0,
      },
    },
    stopReason,
    ...(errorMessage === undefined ? {} : { errorMessage }),
    timestamp: 1,
  };
}

function runtimeErrorDiagnostics(session: any): any[] {
  return session.timeline.filter(
    (item: any) => item.kind === "diagnostic" && item.tone === "error",
  );
}

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

type CanonicalMutationAction = "Retry" | "Stop" | "Answer";

function canonicalWorkflowRun(id: string, revision: number): any {
  return { id, revision };
}

function canonicalMutationHarness(initialError = "stale workflow error") {
  const state: { runs: any[]; error: string | undefined } = {
    runs: [],
    error: initialError,
  };
  const requestRef = { current: 0 };
  return {
    state,
    requestRef,
    setRuns(update: (current: any[]) => any[]) {
      state.runs = update(state.runs);
    },
    setError(update: (current: string | undefined) => string | undefined) {
      state.error = update(state.error);
    },
  };
}

function startCanonicalMutation(
  harness: ReturnType<typeof canonicalMutationHarness>,
  action: CanonicalMutationAction,
  response: { promise: Promise<any> },
  refresh?: { promise: Promise<any> },
): Promise<void> {
  return __rendererTestHooks.executeCanonicalWorkflowMutation({
    requestRef: harness.requestRef,
    action,
    mutate: () => response.promise,
    ...(refresh === undefined ? {} : { refresh: () => refresh.promise }),
    setRuns: harness.setRuns,
    setError: harness.setError,
  });
}

describe("worker exit lifecycle", () => {
  it("keeps a deliberately closed durable session resumable when SIGTERM is reported as 143", () => {
    const next = reduceRuntimeEvent(
      { ...baseSession(), sessionFile: "/tmp/workflow-step.jsonl" } as any,
      {
        type: "worker_exit",
        runtimeId: "session-1",
        code: 143,
        signal: null,
        intentional: true,
      } as any,
    );

    expect(next).toMatchObject({
      status: "idle",
      baseState: "idle",
      runtimeBacked: false,
      resumeBacked: true,
      subtitle: "Saved · click to resume",
    });
    expect(runtimeErrorDiagnostics(next)).toEqual([]);
  });

  it("continues to report an unplanned worker exit as an error", () => {
    const next = reduceRuntimeEvent(baseSession(), {
      type: "worker_exit",
      runtimeId: "session-1",
      code: 143,
      signal: null,
    } as any);

    expect(next.baseState).toBe("error");
    expect(runtimeErrorDiagnostics(next)).toHaveLength(1);
  });

  it("keeps an unplanned-exit response race terminal across detail, sidebar, and Work", () => {
    let session = reduceRuntimeEvent(
      baseSession() as any,
      {
        type: "extension_ui_request",
        runtimeId: "session-1",
        id: "approval-1",
        method: "confirm",
        title: "Approve worker action",
      } as any,
    );
    expect(session.pendingExtensionUiRequests).toMatchObject([
      { id: "approval-1" },
    ]);
    expect(selectSidebarIndicator(session).kind).toBe("needsInput");

    // The renderer may receive a successful response write after main has
    // already forwarded the terminal exit and revoked response ownership.
    const exited = reduceRuntimeEvent(session, {
      type: "worker_exit",
      runtimeId: "session-1",
      code: 42,
      signal: null,
      intentional: false,
    } as any);
    session = reduceRuntimeEvent(exited, {
      type: "extension_ui_response_sent",
      runtimeId: "session-1",
      requestId: "approval-1",
    } as any);
    const source = __rendererTestHooks.activitySourceSessions([session], {
      "workspace-a": "Workspace A",
    })[0]!;
    const inbox = buildActivityInbox([source]);

    expect(session).toBe(exited);
    expect(session).toMatchObject({
      status: "error",
      baseState: "error",
      overlays: { needsUserInput: false },
      pendingExtensionUiRequests: [],
    });
    expect(selectSidebarIndicator(session).kind).toBe("error");
    expect(inbox.groups.needsAttention).toHaveLength(0);
    expect(inbox.groups.failed).toHaveLength(1);
    expect(runtimeErrorDiagnostics(session)).toHaveLength(1);
  });

  it("clears planned-exit extension input without changing its saved terminal state", () => {
    let session = reduceRuntimeEvent(
      {
        ...baseSession(),
        sessionFile: "/tmp/planned-worker-exit.jsonl",
      } as any,
      {
        type: "extension_ui_request",
        runtimeId: "session-1",
        id: "approval-1",
        method: "confirm",
        title: "Approve planned worker action",
      } as any,
    );
    const exited = reduceRuntimeEvent(session, {
      type: "worker_exit",
      runtimeId: "session-1",
      code: 0,
      signal: null,
      intentional: true,
    } as any);
    session = reduceRuntimeEvent(exited, {
      type: "extension_ui_response_sent",
      runtimeId: "session-1",
      requestId: "approval-1",
    } as any);
    const source = __rendererTestHooks.activitySourceSessions([session], {
      "workspace-a": "Workspace A",
    })[0]!;
    const inbox = buildActivityInbox([source]);

    expect(session).toBe(exited);
    expect(session).toMatchObject({
      status: "idle",
      baseState: "idle",
      subtitle: "Saved · click to resume",
      overlays: { needsUserInput: false },
      pendingExtensionUiRequests: [],
    });
    expect(selectSidebarIndicator(session).kind).toBe("idle");
    expect(inbox.groups.needsAttention).toHaveLength(0);
    expect(inbox.groups.failed).toHaveLength(0);
    expect(runtimeErrorDiagnostics(session)).toEqual([]);
  });
});

describe("canonical occurrence Pi-session navigation", () => {
  it("keeps active runtime and completed saved-session identities distinct", () => {
    expect(
      __rendererTestHooks.workflowOccurrenceSessionReference({
        runtimeId: "runtime-1",
        sessionFile: "/tmp/session-1.jsonl",
      } as any),
    ).toEqual({
      runtimeId: "runtime-1",
      sessionFile: "/tmp/session-1.jsonl",
    });
    expect(
      __rendererTestHooks.workflowOccurrenceSessionReference({
        sessionFile: "/tmp/completed-session.jsonl",
      } as any),
    ).toEqual({ sessionFile: "/tmp/completed-session.jsonl" });
  });
});

describe("actionable session attention", () => {
  it("keeps failed tool activity visible without promoting the session to Needs attention", () => {
    let session = reduceRuntimeEvent(
      baseSession() as any,
      { type: "agent_start", runtimeId: "session-1" } as any,
    );
    session = reduceRuntimeEvent(session, {
      type: "tool_execution_start",
      runtimeId: "session-1",
      toolCallId: "tool-failed",
      toolName: "bash",
      args: { command: "exit 1" },
    } as any);
    session = reduceRuntimeEvent(session, {
      type: "tool_execution_end",
      runtimeId: "session-1",
      toolCallId: "tool-failed",
      toolName: "bash",
      status: "completed",
      exitCode: 1,
      output: "command failed",
    } as any);

    expect(session).toMatchObject({
      status: "working",
      baseState: "working",
      overlays: { needsUserInput: false },
    });
    expect(selectSidebarIndicator(session).kind).toBe("working");
    expect(
      __rendererTestHooks.timelinePresentationItems(session.timeline)[0],
    ).toMatchObject({ state: "error" });
    expect(__rendererTestHooks.formatAgentActivityState("error")).toBe(
      "failed",
    );

    const source = __rendererTestHooks.activitySourceSessions([session], {
      "workspace-a": "Workspace A",
    })[0]!;
    expect(buildActivityInbox([source]).groups.inProgress).toHaveLength(1);
    expect(buildActivityInbox([source]).groups.needsAttention).toHaveLength(0);

    session = reduceRuntimeEvent(session, {
      type: "extension_ui_request",
      runtimeId: "session-1",
      id: "approval-1",
      method: "confirm",
      title: "Approve command retry",
    } as any);
    const waitingSource = __rendererTestHooks.activitySourceSessions(
      [session],
      {
        "workspace-a": "Workspace A",
      },
    )[0]!;
    expect(selectSidebarIndicator(session).kind).toBe("needsInput");
    expect(
      buildActivityInbox([waitingSource]).groups.needsAttention,
    ).toHaveLength(1);

    session = reduceRuntimeEvent(session, {
      type: "extension_ui_response_sent",
      runtimeId: "session-1",
      requestId: "approval-1",
    } as any);
    session = reduceRuntimeEvent(session, {
      type: "agent_end",
      runtimeId: "session-1",
      messages: [productionAssistantMessage("stop")],
      willRetry: false,
    } as any);
    const resolvedSource = __rendererTestHooks.activitySourceSessions(
      [session],
      {
        "workspace-a": "Workspace A",
      },
    )[0]!;
    const resolvedInbox = buildActivityInbox([resolvedSource]);
    expect(resolvedInbox.groups.needsAttention).toHaveLength(0);
    expect(resolvedInbox.groups.completed).toHaveLength(1);
    expect(
      __rendererTestHooks.timelinePresentationItems(session.timeline)[0],
    ).toMatchObject({ state: "error" });
  });

  it("restores terminal provider failure after its pending extension dialog clears", () => {
    const errorMessage = "Provider failed after requesting approval.";
    const failedAssistant = productionAssistantMessage("error", errorMessage);
    let session = reduceRuntimeEvent(
      baseSession() as any,
      {
        type: "extension_ui_request",
        runtimeId: "session-1",
        id: "approval-1",
        method: "confirm",
        title: "Approve command retry",
      } as any,
    );
    expect(session.pendingExtensionUiRequests).toMatchObject([
      { id: "approval-1", method: "confirm" },
    ]);
    session = reduceRuntimeEvent(session, {
      type: "message_update",
      runtimeId: "session-1",
      message: failedAssistant,
      assistantMessageEvent: {
        type: "error",
        reason: "error",
        error: failedAssistant,
      },
    } as any);
    expect(session.status).toBe("waiting");
    expect(session.baseState).toBe("waitingForInput");
    expect(session.overlays.needsUserInput).toBe(true);
    expect(selectSidebarIndicator(session).kind).toBe("needsInput");
    expect(runtimeErrorDiagnostics(session)).toMatchObject([
      { content: errorMessage },
    ]);

    session = reduceRuntimeEvent(session, {
      type: "agent_end",
      runtimeId: "session-1",
      messages: [failedAssistant],
      willRetry: false,
    } as any);
    const waitingSource = __rendererTestHooks.activitySourceSessions(
      [session],
      {
        "workspace-a": "Workspace A",
      },
    )[0]!;

    expect(session.status).toBe("waiting");
    expect(session.baseState).toBe("waitingForInput");
    expect(session.overlays).toMatchObject({
      needsUserInput: true,
      streaming: false,
      toolRunning: false,
    });
    expect(session.pendingExtensionUiRequests).toMatchObject([
      { id: "approval-1", method: "confirm" },
    ]);
    expect(selectSidebarIndicator(session).kind).toBe("needsInput");
    expect(
      buildActivityInbox([waitingSource]).groups.needsAttention,
    ).toHaveLength(1);
    expect(buildActivityInbox([waitingSource]).groups.failed).toHaveLength(0);
    expect(runtimeErrorDiagnostics(session)).toMatchObject([
      { content: errorMessage },
    ]);

    session = reduceRuntimeEvent(session, {
      type: "extension_ui_response_sent",
      runtimeId: "session-1",
      requestId: "approval-1",
    } as any);
    const failedSource = __rendererTestHooks.activitySourceSessions([session], {
      "workspace-a": "Workspace A",
    })[0]!;
    expect(session.status).toBe("error");
    expect(session.baseState).toBe("error");
    expect(session.overlays.needsUserInput).toBe(false);
    expect(selectSidebarIndicator(session).kind).toBe("error");
    expect(
      buildActivityInbox([failedSource]).groups.needsAttention,
    ).toHaveLength(0);
    expect(buildActivityInbox([failedSource]).groups.failed).toHaveLength(1);
    expect(runtimeErrorDiagnostics(session)).toMatchObject([
      { content: errorMessage },
    ]);
  });

  it("keeps a failed extension response Needs attention while its dialog remains pending", () => {
    let session = reduceRuntimeEvent(
      baseSession() as any,
      {
        type: "extension_ui_request",
        runtimeId: "session-1",
        id: "approval-1",
        method: "confirm",
        title: "Approve command retry",
      } as any,
    );
    session = reduceRuntimeEvent(session, {
      type: "extension_ui_response_failed",
      runtimeId: "session-1",
      requestId: "approval-1",
      message: "Extension response transport failed.",
    } as any);
    const source = __rendererTestHooks.activitySourceSessions([session], {
      "workspace-a": "Workspace A",
    })[0]!;

    expect(session.status).toBe("waiting");
    expect(session.baseState).toBe("waitingForInput");
    expect(selectSidebarIndicator(session).kind).toBe("needsInput");
    expect(buildActivityInbox([source]).groups.needsAttention).toHaveLength(1);
    expect(runtimeErrorDiagnostics(session)).toMatchObject([
      { content: "Extension response transport failed." },
    ]);
  });

  it("keeps production extension input actionable through tool and retry failure until acknowledgement", () => {
    const finalError = "Retry failed after approval was requested.";
    let session = baseSession() as any;
    const events = [
      {
        type: "extension_ui_request",
        runtimeId: "session-1",
        id: "approval-1",
        method: "confirm",
        title: "Approve retry",
      },
      {
        type: "tool_execution_start",
        runtimeId: "session-1",
        toolCallId: "tool-1",
        toolName: "bash",
      },
      {
        type: "tool_execution_update",
        runtimeId: "session-1",
        toolCallId: "tool-1",
        output: "checking",
      },
      {
        type: "tool_execution_end",
        runtimeId: "session-1",
        toolCallId: "tool-1",
        output: "done",
      },
      { type: "agent_end", runtimeId: "session-1", willRetry: true },
      {
        type: "auto_retry_start",
        runtimeId: "session-1",
        attempt: 1,
        maxAttempts: 1,
      },
      {
        type: "auto_retry_end",
        runtimeId: "session-1",
        success: false,
        attempt: 1,
        finalError,
      },
    ];

    for (const event of events) {
      session = reduceRuntimeEvent(session, event as any);
      expect(session).toMatchObject({
        status: "waiting",
        baseState: "waitingForInput",
        overlays: { needsUserInput: true },
        pendingExtensionUiRequests: [{ id: "approval-1" }],
      });
    }

    expect(session.overlays).toMatchObject({
      toolRunning: false,
      retrying: false,
    });
    expect(session.providerErrorObserved).toBe(true);
    expect(runtimeErrorDiagnostics(session)).toMatchObject([
      { content: finalError },
    ]);
    expect(selectSidebarIndicator(session).kind).toBe("needsInput");
    const waitingSource = __rendererTestHooks.activitySourceSessions(
      [session],
      {
        "workspace-a": "Workspace A",
      },
    )[0]!;
    expect(
      buildActivityInbox([waitingSource]).groups.needsAttention,
    ).toHaveLength(1);

    session = reduceRuntimeEvent(session, {
      type: "extension_ui_response_sent",
      runtimeId: "session-1",
      requestId: "approval-1",
    } as any);

    expect(session).toMatchObject({
      status: "error",
      baseState: "error",
      overlays: { needsUserInput: false },
      pendingExtensionUiRequests: [],
    });
    expect(selectSidebarIndicator(session).kind).toBe("error");
    const failedSource = __rendererTestHooks.activitySourceSessions([session], {
      "workspace-a": "Workspace A",
    })[0]!;
    expect(buildActivityInbox([failedSource]).groups.failed).toHaveLength(1);
  });

  it("keeps a terminal provider failure Failed without an actionable request", () => {
    const failed = reduceRuntimeEvent(
      baseSession() as any,
      {
        type: "agent_end",
        runtimeId: "session-1",
        messages: [productionAssistantMessage("error", "Provider failed.")],
        willRetry: false,
      } as any,
    );
    const source = __rendererTestHooks.activitySourceSessions([failed], {
      "workspace-a": "Workspace A",
    })[0]!;

    expect(selectSidebarIndicator(failed).kind).toBe("error");
    expect(buildActivityInbox([source]).groups.failed).toHaveLength(1);
    expect(buildActivityInbox([source]).groups.needsAttention).toHaveLength(0);
  });
});

describe("renderer canonical workflow mutation ordering", () => {
  const actions: CanonicalMutationAction[] = ["Retry", "Stop", "Answer"];

  it("clears a stale error after every latest mutation succeeds", async () => {
    for (const action of actions) {
      const harness = canonicalMutationHarness();
      const response = deferred<any>();
      const mutation = startCanonicalMutation(harness, action, response);

      response.resolve(canonicalWorkflowRun(`${action.toLowerCase()}-run`, 2));
      await mutation;

      expect(harness.state.error).toBeUndefined();
      expect(harness.state.runs).toEqual([
        canonicalWorkflowRun(`${action.toLowerCase()}-run`, 2),
      ]);
    }
  });

  it("surfaces the latest failure and preserves retry refresh recovery", async () => {
    for (const action of actions) {
      const harness = canonicalMutationHarness(undefined);
      const response = deferred<any>();
      const refresh = action === "Retry" ? deferred<any>() : undefined;
      const mutation = startCanonicalMutation(
        harness,
        action,
        response,
        refresh,
      );
      const message = `${action.toLowerCase()} backend failure`;

      response.reject(new Error(message));
      if (refresh !== undefined) {
        refresh.resolve(canonicalWorkflowRun("refreshed-run", 3));
      }
      await mutation;

      expect(harness.state.error).toBe(
        action === "Retry"
          ? `Retry failed: ${message}`
          : `${action} failed: ${message}`,
      );
      expect(harness.state.runs).toEqual(
        action === "Retry" ? [canonicalWorkflowRun("refreshed-run", 3)] : [],
      );
    }
  });

  it("surfaces a retry failure when refreshing the latest run also fails", async () => {
    const harness = canonicalMutationHarness(undefined);
    const response = deferred<any>();
    const refresh = deferred<any>();
    const mutation = startCanonicalMutation(
      harness,
      "Retry",
      response,
      refresh,
    );

    response.reject(new Error("retry backend failure"));
    refresh.reject(new Error("run refresh failure"));
    await mutation;

    expect(harness.state.error).toBe(
      "Retry failed: retry backend failure. Could not refresh the latest run: run refresh failure",
    );
    expect(harness.state.runs).toEqual([]);
  });

  it("suppresses a delayed retry refresh failure after a newer success", async () => {
    const harness = canonicalMutationHarness();
    const olderResponse = deferred<any>();
    const olderRefresh = deferred<any>();
    const newerResponse = deferred<any>();
    const olderMutation = startCanonicalMutation(
      harness,
      "Retry",
      olderResponse,
      olderRefresh,
    );
    const newerMutation = startCanonicalMutation(
      harness,
      "Stop",
      newerResponse,
    );

    newerResponse.resolve(canonicalWorkflowRun("newer-run", 2));
    await newerMutation;
    olderResponse.reject(new Error("older retry failure"));
    olderRefresh.reject(new Error("older refresh failure"));
    await olderMutation;

    expect(harness.state.error).toBeUndefined();
    expect(harness.state.runs).toEqual([canonicalWorkflowRun("newer-run", 2)]);
  });

  it("ignores every delayed older failure after a newer success", async () => {
    for (const olderAction of actions) {
      for (const newerAction of actions) {
        const harness = canonicalMutationHarness();
        const olderResponse = deferred<any>();
        const olderRefresh =
          olderAction === "Retry" ? deferred<any>() : undefined;
        const newerResponse = deferred<any>();
        const olderMutation = startCanonicalMutation(
          harness,
          olderAction,
          olderResponse,
          olderRefresh,
        );
        const newerMutation = startCanonicalMutation(
          harness,
          newerAction,
          newerResponse,
        );

        newerResponse.resolve(canonicalWorkflowRun("newer-run", 2));
        await newerMutation;
        olderResponse.reject(new Error("older failure"));
        olderRefresh?.resolve(canonicalWorkflowRun("stale-run", 99));
        await olderMutation;

        expect(harness.state.error).toBeUndefined();
        expect(harness.state.runs).toEqual([
          canonicalWorkflowRun("newer-run", 2),
        ]);
      }
    }
  });

  it("ignores every delayed older success after a newer failure", async () => {
    for (const olderAction of actions) {
      for (const newerAction of actions) {
        const harness = canonicalMutationHarness();
        const olderResponse = deferred<any>();
        const newerResponse = deferred<any>();
        const newerRefresh =
          newerAction === "Retry" ? deferred<any>() : undefined;
        const olderMutation = startCanonicalMutation(
          harness,
          olderAction,
          olderResponse,
        );
        const newerMutation = startCanonicalMutation(
          harness,
          newerAction,
          newerResponse,
          newerRefresh,
        );
        const message = `${newerAction.toLowerCase()} latest failure`;

        newerResponse.reject(new Error(message));
        newerRefresh?.resolve(canonicalWorkflowRun("latest-run", 4));
        await newerMutation;
        olderResponse.resolve(canonicalWorkflowRun("older-run", 99));
        await olderMutation;

        expect(harness.state.error).toBe(
          newerAction === "Retry"
            ? `Retry failed: ${message}`
            : `${newerAction} failed: ${message}`,
        );
        expect(harness.state.runs).toEqual(
          newerAction === "Retry"
            ? [canonicalWorkflowRun("latest-run", 4)]
            : [],
        );
      }
    }
  });
});

describe("renderer Pi 0.81 terminal and retry events", () => {
  it("keeps a production-shaped provider error visible after agent_end", () => {
    const errorMessage = "Provider quota exhausted.";
    const failedAssistant = productionAssistantMessage("error", errorMessage);
    const afterMessage = reduceRuntimeEvent(
      {
        ...baseSession(),
        status: "working",
        baseState: "working",
        overlays: { ...emptyOverlays, streaming: true },
      } as any,
      {
        type: "message_update",
        runtimeId: "session-1",
        message: failedAssistant,
        assistantMessageEvent: {
          type: "error",
          reason: "error",
          error: failedAssistant,
        },
      } as any,
    );

    expect(afterMessage.status).toBe("error");
    expect(runtimeErrorDiagnostics(afterMessage)).toMatchObject([
      { content: errorMessage },
    ]);

    const afterEnd = reduceRuntimeEvent(afterMessage, {
      type: "agent_end",
      runtimeId: "session-1",
      messages: [failedAssistant],
      willRetry: false,
    } as any);

    expect(afterEnd.status).toBe("error");
    expect(afterEnd.baseState).toBe("error");
    expect(runtimeErrorDiagnostics(afterEnd)).toHaveLength(1);
    expect(runtimeErrorDiagnostics(afterEnd)[0]).toMatchObject({
      content: errorMessage,
    });
  });

  it("keeps an auth diagnosis through nonterminal assistant results until explicit success", () => {
    const expiredAssistant = {
      ...productionAssistantMessage(
        "error",
        "Provided authentication token is expired.",
      ),
      provider: "openai-codex",
    };
    let session = reduceRuntimeEvent(
      { ...baseSession(), status: "working", baseState: "working" } as any,
      {
        type: "message_update",
        message: expiredAssistant,
        assistantMessageEvent: {
          type: "error",
          reason: "error",
          error: expiredAssistant,
        },
      } as any,
    );
    session = reduceRuntimeEvent(session, {
      type: "agent_end",
      messages: [expiredAssistant],
      willRetry: false,
    } as any);
    expect(session.failureKind).toBe("auth-required");
    expect(session.lastError).toBe("Provided authentication token is expired.");

    for (const assistant of [
      { role: "assistant", content: "Partial response" },
      { role: "assistant", stopReason: "toolUse", content: "Use a tool" },
      { role: "assistant", content: "No terminal reason" },
    ]) {
      session = reduceRuntimeEvent(session, {
        type: "agent_start",
      } as any);
      session = reduceRuntimeEvent(session, {
        type: "agent_end",
        status: "completed",
        messages: [assistant],
        willRetry: false,
      } as any);
      expect(session).toMatchObject({
        status: "error",
        baseState: "error",
        failureKind: "auth-required",
        lastError: "Provided authentication token is expired.",
      });
    }

    session = reduceRuntimeEvent(session, {
      type: "agent_start",
    } as any);
    session = reduceRuntimeEvent(session, {
      type: "agent_end",
      messages: [productionAssistantMessage("stop")],
      willRetry: false,
    } as any);
    expect(session).toMatchObject({
      failureKind: "auth-required",
      lastError: "Provided authentication token is expired.",
    });

    session = reduceRuntimeEvent(session, {
      type: "agent_start",
    } as any);
    session = reduceRuntimeEvent(session, {
      type: "agent_end",
      messages: [
        { ...productionAssistantMessage("stop"), provider: "openai-codex" },
      ],
      willRetry: false,
    } as any);
    expect(session.failureKind).toBeUndefined();
    expect(session.lastError).toBeUndefined();
    expect(runtimeErrorDiagnostics(session)).toMatchObject([
      { content: "Provided authentication token is expired." },
    ]);
  });

  it("does not turn a production abort terminal event into a provider error", () => {
    const abortedAssistant = productionAssistantMessage(
      "aborted",
      "Request aborted by user.",
    );
    const afterMessage = reduceRuntimeEvent(
      {
        ...baseSession(),
        status: "working",
        baseState: "working",
        overlays: { ...emptyOverlays, streaming: true },
      } as any,
      {
        type: "message_update",
        runtimeId: "session-1",
        message: abortedAssistant,
        assistantMessageEvent: {
          type: "error",
          reason: "aborted",
          error: abortedAssistant,
        },
      } as any,
    );
    const afterEnd = reduceRuntimeEvent(afterMessage, {
      type: "agent_end",
      runtimeId: "session-1",
      messages: [abortedAssistant],
      willRetry: false,
    } as any);

    expect(afterEnd).toMatchObject({
      status: "idle",
      baseState: "idle",
      lifecycle: { phase: "terminal", outcome: "aborted" },
      overlays: { streaming: false, toolRunning: false, retrying: false },
    });
    expect(runtimeErrorDiagnostics(afterEnd)).toEqual([]);
  });

  it("records completed activity only for successful or aborted agent_end events", () => {
    const successful = reduceRuntimeEvent(
      {
        ...baseSession(),
        status: "working",
        baseState: "working",
        overlays: { ...emptyOverlays, streaming: true },
      } as any,
      {
        type: "agent_end",
        runtimeId: "session-1",
        messages: [productionAssistantMessage("stop")],
        willRetry: false,
      } as any,
    );

    expect(successful.completedAtMs).toEqual(expect.any(Number));

    const nextTurn = reduceRuntimeEvent(successful, {
      type: "agent_start",
      runtimeId: "session-1",
    } as any);
    expect(nextTurn.completedAtMs).toBeUndefined();

    const aborted = reduceRuntimeEvent(
      {
        ...baseSession(),
        status: "working",
        baseState: "working",
        overlays: { ...emptyOverlays, streaming: true },
      } as any,
      {
        type: "agent_end",
        runtimeId: "session-1",
        messages: [productionAssistantMessage("aborted")],
        willRetry: false,
      } as any,
    );
    expect(aborted.completedAtMs).toEqual(expect.any(Number));

    const failed = reduceRuntimeEvent(
      {
        ...baseSession(),
        status: "working",
        baseState: "working",
        overlays: { ...emptyOverlays, streaming: true },
      } as any,
      {
        type: "agent_end",
        runtimeId: "session-1",
        messages: [productionAssistantMessage("error", "Provider failed.")],
        willRetry: false,
      } as any,
    );
    expect(failed.completedAtMs).toBeUndefined();
  });

  it("derives a terminal error from the final Pi agent_end message", () => {
    const errorMessage = "Pi returned a terminal provider error.";
    const failedAssistant = productionAssistantMessage("error", errorMessage);
    const afterEnd = reduceRuntimeEvent(
      {
        ...baseSession(),
        status: "working",
        baseState: "working",
        overlays: { ...emptyOverlays, streaming: true },
      } as any,
      {
        type: "agent_end",
        runtimeId: "session-1",
        messages: [failedAssistant],
        willRetry: false,
      } as any,
    );

    expect(afterEnd.status).toBe("error");
    expect(runtimeErrorDiagnostics(afterEnd)).toMatchObject([
      { content: errorMessage },
    ]);
  });

  it("keeps Pi retries busy until the eventual successful agent_end", () => {
    const firstFailure = productionAssistantMessage(
      "error",
      "Retryable provider failure.",
    );
    let session = reduceRuntimeEvent(
      {
        ...baseSession(),
        status: "working",
        baseState: "working",
        overlays: { ...emptyOverlays, streaming: true },
      } as any,
      {
        type: "agent_end",
        runtimeId: "session-1",
        messages: [firstFailure],
        willRetry: true,
      } as any,
    );

    expect(session.status).toBe("working");
    expect(session.overlays.retrying).toBe(true);
    expect(__rendererTestHooks.isSessionBusy(session)).toBe(true);

    session = reduceRuntimeEvent(session, {
      type: "auto_retry_start",
      runtimeId: "session-1",
      attempt: 1,
      maxAttempts: 2,
      delayMs: 250,
      errorMessage: "Retryable provider failure.",
    } as any);
    expect(__rendererTestHooks.isSessionBusy(session)).toBe(true);

    session = reduceRuntimeEvent(session, {
      type: "auto_retry_end",
      runtimeId: "session-1",
      success: true,
      attempt: 1,
    } as any);
    expect(session.status).toBe("working");
    expect(session.overlays.retrying).toBe(false);
    expect(__rendererTestHooks.isSessionBusy(session)).toBe(true);

    session = reduceRuntimeEvent(session, {
      type: "agent_end",
      runtimeId: "session-1",
      messages: [productionAssistantMessage("stop")],
      willRetry: false,
    } as any);
    expect(session.status).toBe("idle");
    expect(__rendererTestHooks.isSessionBusy(session)).toBe(false);

    expect(
      __rendererTestHooks.isSessionBusy({
        ...baseSession(),
        overlays: { ...emptyOverlays, retrying: true },
      } as any),
    ).toBe(true);
  });

  it("surfaces auto_retry_end finalError without duplicate diagnostics", () => {
    const finalError = "Retry failed after 2 attempts: quota exhausted.";
    const failedAssistant = productionAssistantMessage("error", finalError);
    let session = reduceRuntimeEvent(
      {
        ...baseSession(),
        status: "working",
        baseState: "working",
        overlays: { ...emptyOverlays, streaming: true, retrying: true },
      } as any,
      {
        type: "agent_end",
        runtimeId: "session-1",
        messages: [failedAssistant],
        willRetry: false,
      } as any,
    );

    session = reduceRuntimeEvent(session, {
      type: "auto_retry_end",
      runtimeId: "session-1",
      success: false,
      attempt: 2,
      finalError,
    } as any);

    expect(session.status).toBe("error");
    expect(session.overlays.retrying).toBe(false);
    expect(runtimeErrorDiagnostics(session)).toHaveLength(1);
    expect(runtimeErrorDiagnostics(session)[0]).toMatchObject({
      content: finalError,
    });
  });

  it("treats Pi 0.81 retry cancellation after a user abort as a normal terminal event", () => {
    const retryableFailure = productionAssistantMessage(
      "error",
      "Retryable provider failure.",
    );
    let session = reduceRuntimeEvent(
      {
        ...baseSession(),
        status: "working",
        baseState: "working",
        overlays: { ...emptyOverlays, streaming: true },
      } as any,
      {
        type: "agent_end",
        runtimeId: "session-1",
        messages: [retryableFailure],
        willRetry: true,
      } as any,
    );
    session = reduceRuntimeEvent(session, {
      type: "auto_retry_start",
      runtimeId: "session-1",
      attempt: 1,
      maxAttempts: 3,
      delayMs: 1_000,
      errorMessage: "Retryable provider failure.",
    } as any);

    // This is the state set synchronously by the Abort control before Pi's
    // AgentSession.abort() cancels the backoff sleep.
    session = { ...session, status: "aborting", baseState: "working" };
    session = reduceRuntimeEvent(session, {
      type: "auto_retry_end",
      runtimeId: "session-1",
      success: false,
      attempt: 1,
      finalError: "Retry cancelled",
    } as any);

    expect(session.status).toBe("idle");
    expect(session.baseState).toBe("idle");
    expect(session.overlays.retrying).toBe(false);
    expect(__rendererTestHooks.isSessionBusy(session)).toBe(false);
    expect(session.lastError).toBeUndefined();
    expect(runtimeErrorDiagnostics(session)).toEqual([]);
  });

  it("does not treat a prior local error state as a provider terminal failure", () => {
    const localError = "Attachment picker failed locally.";
    const afterEnd = reduceRuntimeEvent(
      {
        ...baseSession(),
        status: "error",
        baseState: "error",
        lastError: localError,
        timeline: [
          {
            id: "local-error",
            kind: "diagnostic",
            tone: "error",
            content: localError,
            createdAt: "Now",
          },
        ],
      } as any,
      {
        type: "agent_end",
        runtimeId: "session-1",
        messages: [productionAssistantMessage("stop")],
        willRetry: false,
      } as any,
    );

    expect(afterEnd.status).toBe("idle");
    expect(afterEnd.baseState).toBe("idle");
    expect(afterEnd.lastError).toBeUndefined();
    expect(runtimeErrorDiagnostics(afterEnd)).toEqual([
      expect.objectContaining({ content: localError }),
    ]);
  });
});

describe("Activity inbox App projection", () => {
  it("retains cross-workspace sources with canonical saved-session identity", () => {
    const sources = __rendererTestHooks.activitySourceSessions(
      [
        {
          ...baseSession(),
          id: "runtime-a",
          sessionId: "saved-a",
          sessionFile: "/sessions/a.jsonl",
          runtimeBacked: true,
          status: "working",
          baseState: "working",
        },
        {
          ...baseSession(),
          id: "saved-b",
          workspaceId: "workspace-b",
          project: "Fallback workspace",
          title: "Saved elsewhere",
          sessionId: "saved-b",
          sessionFile: "/sessions/b.jsonl",
          runtimeBacked: false,
          resumeBacked: true,
        },
      ] as any,
      { "workspace-a": "Workspace A", "workspace-b": "Workspace B" },
    );

    expect(sources).toMatchObject([
      {
        workspaceId: "workspace-a",
        workspaceName: "Workspace A",
        sessionFile: "/sessions/a.jsonl",
        sessionId: "saved-a",
        runtimeId: "runtime-a",
      },
      {
        workspaceId: "workspace-b",
        workspaceName: "Workspace B",
        sessionFile: "/sessions/b.jsonl",
        sessionId: "saved-b",
      },
    ]);
  });

  it("finds activity rows by saved-session identity before transient runtime ids", () => {
    const session = {
      ...baseSession(),
      id: "runtime-current",
      workspaceId: "workspace-b",
      sessionId: "saved-b",
      sessionFile: "/sessions/b.jsonl",
      runtimeBacked: true,
    } as any;

    expect(
      __rendererTestHooks.activitySessionForItem([session], {
        workspaceId: "workspace-b",
        sessionKey: "/sessions/b.jsonl",
        sessionFile: "/sessions/b.jsonl",
        sessionId: "saved-b",
        runtimeId: "runtime-old",
      } as any),
    ).toBe(session);
  });

  it("preserves draft identity so unsent sessions stay out of the inbox", () => {
    const [source] = __rendererTestHooks.activitySourceSessions(
      [{ ...baseSession(), draftSession: true } as any],
      { "workspace-a": "Workspace A" },
    );

    expect(source).toMatchObject({ draftSession: true });
  });
});

describe("renderer per-session composer drafts", () => {
  it("cycles model menu focus and honors Home and End", () => {
    const { nextMenuItemIndex } = __rendererTestHooks;

    expect(nextMenuItemIndex("ArrowDown", 0, 3)).toBe(1);
    expect(nextMenuItemIndex("ArrowDown", 2, 3)).toBe(0);
    expect(nextMenuItemIndex("ArrowUp", 0, 3)).toBe(2);
    expect(nextMenuItemIndex("Home", 2, 3)).toBe(0);
    expect(nextMenuItemIndex("End", 0, 3)).toBe(2);
    expect(nextMenuItemIndex("ArrowDown", 0, 0)).toBeUndefined();
  });

  it("cycles slash picker selection and honors Home and End", () => {
    const { nextSlashCommandIndex } = __rendererTestHooks;

    expect(nextSlashCommandIndex("ArrowDown", 0, 3)).toBe(1);
    expect(nextSlashCommandIndex("ArrowUp", 0, 3)).toBe(2);
    expect(nextSlashCommandIndex("Home", 2, 3)).toBe(0);
    expect(nextSlashCommandIndex("End", 0, 3)).toBe(2);
    expect(nextSlashCommandIndex("ArrowDown", 0, 0)).toBeUndefined();
  });

  it("restores text, attachments, and slash state after switching sessions", () => {
    const attachment = {
      id: "attachment-a",
      selectedPathToken: "token-a",
      fileName: "notes.txt",
      displayPath: "/project/notes.txt",
      kind: "textFile",
      sendMode: "pathReference",
      outsideProject: false,
      status: "ready",
    } as const;
    let drafts = {};
    drafts = __rendererTestHooks.updateComposerDraft(
      drafts,
      "session-a",
      () => ({
        text: "/review this",
        attachments: [attachment],
        slashOpen: true,
      }),
    );
    drafts = __rendererTestHooks.updateComposerDraft(
      drafts,
      "session-b",
      () => ({ text: "Different session", attachments: [], slashOpen: false }),
    );

    expect(
      __rendererTestHooks.composerDraftForSession(drafts, "session-a"),
    ).toEqual({
      text: "/review this",
      attachments: [attachment],
      slashOpen: true,
    });
    expect(
      __rendererTestHooks.composerDraftForSession(drafts, "session-b"),
    ).toEqual({ text: "Different session", attachments: [], slashOpen: false });
    expect(__rendererTestHooks.hasComposerDraft(drafts, "session-a")).toBe(
      true,
    );
  });

  it("retains text entered while output-revision workspace activation awaits", () => {
    const existingDraft = {
      ...baseSession(),
      id: "existing-draft",
      workspaceId: "workspace-output",
      draftSession: true,
      runtimeBacked: false,
    } as any;
    const revisionDraft = {
      ...existingDraft,
      id: "revision-draft",
      title: "Revise deliverable",
    } as any;
    const draftsAtRender = {};
    const currentDrafts = {
      "existing-draft": {
        text: "Text entered during workspace activation",
        attachments: [],
        slashOpen: false,
      },
    };

    // Output revision starts with an empty render-time snapshot, then the user
    // types before its asynchronous workspace activation completes. The
    // handler must filter against the latest ref, not that stale snapshot.
    expect(
      __rendererTestHooks
        .replaceWorkspaceDraft(
          [existingDraft],
          revisionDraft,
          "workspace-output",
          currentDrafts,
        )
        .map((session: any) => session.id),
    ).toEqual(["revision-draft", "existing-draft"]);
    expect(
      __rendererTestHooks
        .replaceWorkspaceDraft(
          [existingDraft],
          revisionDraft,
          "workspace-output",
          draftsAtRender,
        )
        .map((session: any) => session.id),
    ).toEqual(["revision-draft"]);
  });

  it("synthesizes an enabled sequential multitask state for a fresh draft", () => {
    expect(
      __rendererTestHooks.initialDraftMultitaskState("new-session"),
    ).toEqual({
      runtimeId: "new-session",
      mode: "sequential",
      settings: {},
      activeCount: 0,
      activeLimit: 10,
      tasks: [],
    });
  });

  it("keeps the hidden new-session landing draft until its worker gets an id", () => {
    const drafts = __rendererTestHooks.updateComposerDraft(
      {},
      "new-session",
      () => ({ text: "Start here", attachments: [], slashOpen: false }),
    );
    const moved = __rendererTestHooks.moveComposerDraft(
      drafts,
      "new-session",
      "runtime-1",
    );

    expect(
      __rendererTestHooks.composerDraftForSession(moved, "runtime-1").text,
    ).toBe("Start here");
    expect(__rendererTestHooks.hasComposerDraft(moved, "new-session")).toBe(
      false,
    );
  });

  it("acknowledges one pending task submission and rejects a duplicate", () => {
    const attachment = {
      id: "attachment-1",
      selectedPathToken: "token-1",
      fileName: "notes.txt",
      displayPath: "/project/notes.txt",
      kind: "textFile",
      sendMode: "pathReference",
      outsideProject: false,
      status: "ready",
    } as const;
    const pending = __rendererTestHooks.beginTaskSubmission(
      {},
      "session-a",
      "Plan this",
      [attachment],
      "user-1",
    );

    expect(pending).toEqual({
      "session-a": {
        text: "Plan this",
        attachments: [attachment],
        timelineItemId: "user-1",
        composerRevision: 0,
      },
    });
    expect(
      __rendererTestHooks.beginTaskSubmission(
        pending!,
        "session-a",
        "Plan this",
        [attachment],
        "user-2",
      ),
    ).toBeUndefined();
  });

  it("clears only the submitted task draft and restores a rejected task only into an empty composer", () => {
    const attachment = {
      id: "attachment-1",
      selectedPathToken: "token-1",
      fileName: "notes.txt",
      displayPath: "/project/notes.txt",
      kind: "textFile",
      sendMode: "pathReference",
      outsideProject: false,
      status: "ready",
    } as const;
    const submitted = {
      "session-a": {
        text: "Plan this  ",
        attachments: [attachment],
        slashOpen: false,
      },
    };
    const cleared = __rendererTestHooks.clearSubmittedTaskDraft(
      submitted,
      "session-a",
      "Plan this",
      [attachment],
    );
    expect(cleared).toEqual({});
    expect(
      __rendererTestHooks.clearSubmittedTaskDraft(
        {
          ...submitted,
          "session-a": { ...submitted["session-a"], text: "New draft" },
        },
        "session-a",
        "Plan this",
        [attachment],
      ),
    ).toEqual({
      ...submitted,
      "session-a": { ...submitted["session-a"], text: "New draft" },
    });
    expect(
      __rendererTestHooks.restoreFailedTaskDraft({}, "session-a", "Plan this", [
        attachment,
      ]),
    ).toEqual({
      "session-a": {
        text: "Plan this",
        attachments: [attachment],
        slashOpen: false,
      },
    });
    expect(
      __rendererTestHooks.restoreFailedTaskDraft(
        {
          "session-a": { text: "New draft", attachments: [], slashOpen: false },
        },
        "session-a",
        "Plan this",
        [attachment],
      ),
    ).toEqual({
      "session-a": { text: "New draft", attachments: [], slashOpen: false },
    });
  });

  it("does not clear newly retyped identical text after deferred acceptance", () => {
    const submittedRevision = 7;
    const retypedRevision = 8;
    expect(
      __rendererTestHooks.shouldApplySubmissionResult(
        submittedRevision,
        submittedRevision,
      ),
    ).toBe(true);
    expect(
      __rendererTestHooks.shouldApplySubmissionResult(
        submittedRevision,
        retypedRevision,
      ),
    ).toBe(false);

    const identicalRetypedDraft = {
      "session-a": {
        text: "identical text",
        attachments: [],
        slashOpen: false,
      },
    };
    const afterAcceptance = __rendererTestHooks.shouldApplySubmissionResult(
      submittedRevision,
      retypedRevision,
    )
      ? __rendererTestHooks.clearSubmittedTaskDraft(
          identicalRetypedDraft,
          "session-a",
          "identical text",
          [],
        )
      : identicalRetypedDraft;
    expect(afterAcceptance).toBe(identicalRetypedDraft);
  });

  it("releases hidden attachment tokens for rejected parent and task sends", () => {
    const attachment = {
      id: "attachment-1",
      selectedPathToken: "opaque-token-1",
    } as any;
    for (const destination of ["parent", "newTaskSession"] as const) {
      expect(
        __rendererTestHooks.rejectedSubmissionTokensToRelease(
          destination,
          false,
          [attachment],
        ),
        destination,
      ).toEqual(["opaque-token-1"]);
      expect(
        __rendererTestHooks.rejectedSubmissionTokensToRelease(
          destination,
          true,
          [attachment],
        ),
        destination,
      ).toEqual([]);
    }
  });

  it("publishes late native restoration before persistence can clear it", () => {
    const values = new Map<string, string>();
    const writes: Array<string | null> = [];
    const storage = {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => {
        values.set(key, value);
        writes.push(value);
      },
      removeItem: (key: string) => {
        values.delete(key);
        writes.push(null);
      },
    };
    const native = {
      id: "runtime-late",
      workspaceId: "workspace-a",
      sessionFile: "/sessions/late.jsonl",
    };
    const first = new ComposerDraftPersistence(storage, { now: () => 1 });
    first.hydrate([native], ["workspace-a"]);
    first.persist([native], {
      [native.id]: { text: "restore after scan", attachmentCount: 0 },
    });

    const reloaded = new ComposerDraftPersistence(storage, { now: () => 2 });
    reloaded.hydrate([], ["workspace-a"]);
    const late = reloaded.restoreAvailableSessions([native]);
    expect(late.restored).toHaveLength(1);

    // This is the exact effect ordering contract: publish to the synchronous
    // ref first, then let the same-render persistence effect read that ref.
    const draftsRef = {
      current: __rendererTestHooks.restoreComposerDraftText({}, late.restored),
    };
    reloaded.persist(
      [native],
      __rendererTestHooks.composerDraftPersistenceSnapshots(draftsRef.current),
    );

    expect(writes).not.toContain(null);
    expect(values.get(COMPOSER_DRAFT_STORAGE_KEY)).toContain(
      "restore after scan",
    );
  });

  it("reports invalid attachments or image models before work is started", () => {
    const missingAttachment = {
      id: "missing",
      selectedPathToken: "missing-token",
      fileName: "missing.png",
      displayPath: "/project/missing.png",
      kind: "image",
      sendMode: "imageInput",
      outsideProject: false,
      status: "missing",
    } as const;
    const imageAttachment = { ...missingAttachment, status: "ready" as const };

    expect(
      __rendererTestHooks.validateComposerInput({
        attachments: [missingAttachment],
        supportsImages: true,
      }),
    ).toBe("Remove or reselect deleted/unreadable attachments before sending.");
    expect(
      __rendererTestHooks.validateComposerInput({
        attachments: [imageAttachment],
        supportsImages: false,
      }),
    ).toBe("Selected model does not support image input.");
  });
});

describe("renderer saved-session deletion ownership", () => {
  function savedSession(id: string, sessionFile: string) {
    return {
      ...baseSession(),
      id,
      sessionFile,
      projectId: "project-a",
      resumeBacked: true,
    } as any;
  }

  it("clears only drafts whose saved session files main confirms removed", () => {
    const removed = savedSession("saved-a", "/sessions/a.jsonl");
    const retained = savedSession("saved-b", "/sessions/b.jsonl");
    const drafts = {
      [removed.id]: {
        text: "delete me only after confirmation",
        attachments: [],
        slashOpen: false,
      },
      [retained.id]: {
        text: "keep this draft",
        attachments: [],
        slashOpen: false,
      },
    };
    const confirmedRemoved = __rendererTestHooks.savedSessionsForDeletedFiles(
      [removed, retained],
      [removed.sessionFile],
    );

    expect(confirmedRemoved).toEqual([removed]);
    expect(
      __rendererTestHooks.clearComposerDraftsForSessions(
        drafts,
        confirmedRemoved.map((session: any) => session.id),
      ),
    ).toEqual({ [retained.id]: drafts[retained.id] });
  });

  it("retains every draft when a rejected delete has no confirmed removals", () => {
    const first = savedSession("saved-a", "/sessions/a.jsonl");
    const second = savedSession("saved-b", "/sessions/b.jsonl");
    const drafts = {
      [first.id]: { text: "first", attachments: [], slashOpen: false },
      [second.id]: { text: "second", attachments: [], slashOpen: false },
    };

    expect(
      __rendererTestHooks.savedSessionsForDeletedFiles([first, second], []),
    ).toEqual([]);
    expect(__rendererTestHooks.clearComposerDraftsForSessions(drafts, [])).toBe(
      drafts,
    );
  });
});

describe("renderer destructive session confirmation", () => {
  function savedSession(id: string, sessionFile: string) {
    return {
      ...baseSession(),
      id,
      sessionFile,
      workspaceId: "workspace-a",
      resumeBacked: true,
      runtimeBacked: false,
    } as any;
  }

  it("binds delete acknowledgement to canonical identity, draft revision, attachments, and runtime state", () => {
    const session = savedSession("saved-a", "/sessions/a.jsonl");
    const drafts = {
      [session.id]: {
        text: "do not lose this",
        attachments: [{ id: "image", selectedPathToken: "token-a" }],
        slashOpen: false,
      },
    } as any;
    const token = __rendererTestHooks.sessionDeletionConfirmation(
      session,
      drafts,
      3,
    );

    expect(__rendererTestHooks.deletionConsequences(token)).toEqual([
      "unsent draft text",
      "selected attachments",
    ]);
    expect(
      __rendererTestHooks.sessionDeletionConfirmationMatches(
        token,
        session,
        drafts,
        3,
      ),
    ).toBe(true);
    expect(
      __rendererTestHooks.sessionDeletionConfirmationMatches(
        token,
        { ...session, workspaceId: "workspace-b" },
        drafts,
        3,
      ),
    ).toBe(false);
    expect(
      __rendererTestHooks.sessionDeletionConfirmationMatches(
        token,
        { ...session, projectId: "project-b" },
        drafts,
        3,
      ),
    ).toBe(false);
    const runtimeChanged = {
      ...session,
      runtimeBacked: true,
      status: "working",
    };
    expect(
      __rendererTestHooks.sessionDeletionConfirmationMatches(
        token,
        runtimeChanged,
        drafts,
        3,
      ),
    ).toBe(false);
    // Runtime closure is an acknowledged consequence of this transaction, not
    // a newer draft: exact composer identity remains safe to clean on success.
    expect(
      __rendererTestHooks.sessionDeletionCleanupMatches(
        token,
        runtimeChanged,
        drafts,
        3,
      ),
    ).toBe(true);
    expect(
      __rendererTestHooks.sessionDeletionConfirmationMatches(
        token,
        session,
        {
          ...drafts,
          [session.id]: { ...drafts[session.id], text: "new text" },
        },
        4,
      ),
    ).toBe(false);
    // Attachment ids/tokens are structured identities, not delimiter-joined
    // text: replacement and order changes require fresh acknowledgement.
    expect(
      __rendererTestHooks.sessionDeletionConfirmationMatches(
        token,
        session,
        {
          ...drafts,
          [session.id]: {
            ...drafts[session.id],
            attachments: [
              { id: "image", selectedPathToken: "token-b" },
              { id: "other", selectedPathToken: "token-a" },
            ],
          },
        },
        3,
      ),
    ).toBe(false);
  });

  it("requires a new bulk acknowledgement when an exact candidate changes", () => {
    const first = savedSession("saved-a", "/sessions/a.jsonl");
    const second = savedSession("saved-b", "/sessions/b.jsonl");
    const revisions = new Map([
      [first.id, 1],
      [second.id, 2],
    ]);
    const token = __rendererTestHooks.bulkDeletionConfirmation(
      "workspace-a",
      [first, second],
      {},
      revisions,
    );

    expect(
      __rendererTestHooks.bulkDeletionConfirmationMatches(
        token,
        "workspace-a",
        [first, second],
        {},
        revisions,
      ),
    ).toBe(true);
    expect(
      __rendererTestHooks.bulkDeletionConfirmationMatches(
        token,
        "workspace-a",
        [first],
        {},
        revisions,
      ),
    ).toBe(false);
  });

  it("excludes attached, resuming, and busy files from bulk candidates", () => {
    const offline = savedSession("offline", "/sessions/offline.jsonl");
    const resumingOffline = {
      ...offline,
      id: "resuming",
      sessionFile: "/sessions/resuming.jsonl",
      isResuming: true,
      status: "reconnecting" as const,
    };
    const busyOffline = {
      ...offline,
      id: "busy-offline",
      sessionFile: "/sessions/busy.jsonl",
      status: "working" as const,
    };
    const idleAttached = {
      ...savedSession("attached", "/sessions/attached.jsonl"),
      runtimeBacked: true,
      resumeBacked: false,
      status: "idle",
    };
    const busyAttached = { ...idleAttached, id: "busy", status: "working" };
    // Refresh can briefly retain a detached saved row beside its attached
    // runtime. File identity, not the stale row's state, remains authoritative.
    const staleIdleSavedRow = {
      ...offline,
      id: "stale-idle-saved-row",
      sessionFile: idleAttached.sessionFile,
    };

    expect(
      __rendererTestHooks.savedSessionsForProject(
        [
          offline,
          resumingOffline,
          busyOffline,
          staleIdleSavedRow,
          idleAttached,
          busyAttached,
        ],
        "workspace-a",
      ),
    ).toEqual([offline]);
  });
});

describe("renderer attachment actions", () => {
  it("deduplicates dropped and picked attachments by displayed file identity", () => {
    const existing = [
      {
        id: "draft-1",
        selectedPathToken: "token-1",
        fileName: "notes.txt",
        displayPath: "/project/notes.txt",
        kind: "textFile",
        sendMode: "pathReference",
        outsideProject: false,
        status: "ready",
        size: 12,
      },
    ];
    const incoming = [
      { ...existing[0], id: "draft-2", selectedPathToken: "token-2" },
      {
        ...existing[0],
        id: "draft-3",
        selectedPathToken: "token-3",
        fileName: "other.txt",
        displayPath: "/project/other.txt",
      },
    ];

    expect(
      __rendererTestHooks.mergeAttachmentDrafts(
        existing as any,
        incoming as any,
      ),
    ).toHaveLength(2);
  });
});

describe("renderer resume recovery", () => {
  it("carries a durable display-name override from saved summaries", () => {
    expect(
      __rendererTestHooks.sessionFromSummary(
        {
          id: "/sessions/saved.jsonl",
          sessionFile: "/sessions/saved.jsonl",
          title: "My display name",
          titleOverride: "My display name",
          updatedAtMs: 1,
          messageCount: 0,
        },
        "workspace-1",
      ),
    ).toMatchObject({
      title: "My display name",
      titleOverride: "My display name",
    });
  });

  it("uses the latest saved-session row when resume completes after rename", () => {
    const original = {
      ...baseSession(),
      id: "saved-before-resume",
      title: "Generated title",
      sessionFile: "/sessions/saved.jsonl",
      resumeBacked: true,
      runtimeBacked: false,
    } as any;
    const renamed = {
      ...original,
      title: "Renamed while resuming",
      titleOverride: "Renamed while resuming",
      status: "reconnecting",
      isResuming: true,
    } as any;

    expect(
      __rendererTestHooks.currentSessionForSavedResume([renamed], original),
    ).toMatchObject({
      title: "Renamed while resuming",
      titleOverride: "Renamed while resuming",
    });
  });

  it("preserves a queued rename when replacing a resumed saved session", () => {
    const original = {
      ...baseSession(),
      id: "saved-before-resume",
      title: "Generated title",
      sessionFile: "/sessions/saved.jsonl",
      resumeBacked: true,
      runtimeBacked: false,
    } as any;
    const queuedRename = {
      ...original,
      title: "Queued rename",
      titleOverride: "Queued rename",
      status: "reconnecting",
      isResuming: true,
    } as any;
    const runtime = {
      ...baseSession(),
      id: "runtime-after-resume",
      title: "Pi generated runtime title",
      sessionFile: "/sessions/saved.jsonl",
      runtimeBacked: true,
      resumeBacked: false,
    } as any;

    const replaced = __rendererTestHooks.replaceResumedSession(
      [queuedRename],
      original.id,
      __rendererTestHooks.resumedSessionForCurrentSavedRow(
        runtime,
        __rendererTestHooks.currentSessionForSavedResume(
          [queuedRename],
          original,
        ),
      ),
    );

    expect(replaced).toHaveLength(1);
    expect(replaced[0]).toMatchObject({
      id: "runtime-after-resume",
      title: "Queued rename",
      titleOverride: "Queued rename",
      workspaceId: original.workspaceId,
    });
  });

  it("reconciles an unconfirmed intervention when reopening a saved session", () => {
    const saved = {
      ...baseSession(),
      id: "saved-before-resume",
      sessionFile: "/sessions/saved.jsonl",
      runtimeBacked: false,
      resumeBacked: true,
      timeline: [
        {
          id: "local-steer-1",
          kind: "intervention",
          interventionKind: "steer",
          status: "unconfirmed",
          content: "Focus the tests",
          createdAt: "10:00",
          failureMessage: "Pi disconnected before delivery could be confirmed.",
        },
      ],
    } as any;
    const resumed = {
      ...baseSession(),
      id: "runtime-after-resume",
      sessionFile: saved.sessionFile,
      runtimeBacked: true,
      timeline: [
        {
          id: "pi-user-1",
          kind: "user",
          content: "Focus the tests",
          createdAt: "10:01",
        },
      ],
    } as any;

    const result = __rendererTestHooks.resumedSessionForCurrentSavedRow(
      resumed,
      saved,
    );
    expect(result.timeline).toEqual([
      expect.objectContaining({
        id: "local-steer-1",
        status: "consumed",
        durableMessageId: "pi-user-1",
      }),
    ]);
    expect(result.timeline[0]).not.toHaveProperty("failureMessage");
  });

  it("allows renaming a working saved session without permitting membership changes", () => {
    const workingSavedSession = {
      ...baseSession(),
      sessionFile: "/sessions/saved.jsonl",
      status: "working",
      baseState: "working",
      runtimeBacked: true,
      resumeBacked: false,
    } as any;

    expect(
      __rendererTestHooks.canRenameSavedSession(workingSavedSession, true),
    ).toBe(true);
    expect(
      __rendererTestHooks.canManageWorkspaceMembership(workingSavedSession),
    ).toBe(false);
    const reconnectingSavedSession = {
      ...workingSavedSession,
      status: "reconnecting",
      isResuming: true,
    };
    expect(
      __rendererTestHooks.canRenameSavedSession(reconnectingSavedSession, true),
    ).toBe(true);
    expect(
      __rendererTestHooks.canManageWorkspaceMembership(
        reconnectingSavedSession,
      ),
    ).toBe(false);
  });

  it("recognizes missing saved session files as refreshable rows", () => {
    expect(
      __rendererTestHooks.isMissingSessionFileError(
        "Session file is missing or unreadable: /tmp/deleted.jsonl",
      ),
    ).toBe(true);
    expect(
      __rendererTestHooks.isMissingSessionFileError(
        "Session belongs to a different project.",
      ),
    ).toBe(false);
  });
});

describe("renderer project API compatibility", () => {
  it("falls back when running with an older preload without projects.list", async () => {
    const fallbackProject = {
      id: "/tmp/project",
      path: "/tmp/project",
      canonicalPath: "/tmp/project",
      displayName: "project",
      lastOpenedAt: 1,
    };

    const result = await __rendererTestHooks.listProjectsIfAvailable(
      { projects: { pickProject: async () => ({ selected: false }) } } as any,
      fallbackProject,
    );

    expect(result.activeProject).toEqual(fallbackProject);
    expect(result.projects[0]).toMatchObject({ id: "/tmp/project" });
  });

  it("falls back when running with an older preload without projects.select", async () => {
    const project = {
      id: "/tmp/project",
      path: "/tmp/project",
      canonicalPath: "/tmp/project",
      displayName: "project",
      lastOpenedAt: 1,
    };

    const result = await __rendererTestHooks.selectProjectIfAvailable(
      { projects: { pickProject: async () => ({ selected: false }) } } as any,
      project,
    );

    expect(result.activeProject).toEqual(project);
    expect(result.activeProjectId).toBe(project.id);
  });

  it("keeps the active main-process project in the compact recent switcher", () => {
    const activeProject = {
      id: "/tmp/project-b",
      path: "/tmp/project-b",
      canonicalPath: "/tmp/project-b",
      displayName: "project-b",
      lastOpenedAt: 2,
    };
    const recentProject = {
      id: "/tmp/project-a",
      path: "/tmp/project-a",
      canonicalPath: "/tmp/project-a",
      displayName: "project-a",
      lastOpenedAt: 1,
    };

    expect(
      __rendererTestHooks.projectsForSwitcher(activeProject, [
        recentProject,
        activeProject,
      ]),
    ).toEqual([activeProject, recentProject]);
  });
});

describe("canonical workflow collection", () => {
  it("keeps canonical definitions visible without legacy compatibility records", () => {
    const first = {
      ...defaultAgentWorkflowDefinition(),
      id: "00000000-0000-4000-8000-000000000801",
    };
    const second = {
      ...defaultAgentWorkflowDefinition(),
      id: "00000000-0000-4000-8000-000000000802",
    };
    expect(__rendererTestHooks.agentWorkflowsForHome([first, second])).toEqual([
      first,
      second,
    ]);
  });
});

describe("Pi draft defaults and thinking capabilities", () => {
  it("uses Pi's model-specific levels, including max and unsupported holes", () => {
    expect(
      __rendererTestHooks.thinkingLevelsForModel(
        {
          id: "reasoning-model",
          provider: "provider",
          reasoning: true,
          thinkingLevelMap: {
            minimal: null,
            xhigh: null,
            max: "max",
          },
        },
        [],
      ),
    ).toEqual(["off", "low", "medium", "high", "max"]);
  });

  it("derives workflow choices from discovered models without losing provider ids", () => {
    expect(
      __rendererTestHooks.workflowModelChoicesFor([
        {
          id: "model-1",
          name: "Discovered model",
          provider: "provider-1",
        },
      ]),
    ).toEqual([
      {
        provider: "provider-1",
        id: "model-1",
        label: "Discovered model",
        thinkingChoices: [{ id: "off", label: "Off" }],
      },
    ]);

    const fallback = __rendererTestHooks.workflowModelChoicesFor([]);
    expect(fallback).toContainEqual({
      provider: "local",
      id: "offline-placeholder",
      label: "Offline placeholder",
      disabled: true,
      note: "Unavailable until provider/auth setup is complete",
    });
  });

  it("derives workflow thinking choices from runtime levels with static fallback", () => {
    expect(
      __rendererTestHooks.workflowThinkingChoicesFor(["minimal", "xhigh"]),
    ).toEqual([
      { id: "minimal", label: "Minimal" },
      { id: "xhigh", label: "Xhigh" },
    ]);
    expect(__rendererTestHooks.workflowThinkingChoicesFor([])).toContainEqual({
      id: "max",
      label: "Max",
      disabled: true,
      note: "Unsupported by current model",
    });
  });

  it("initializes a draft with Pi's effective model and thinking defaults", () => {
    const draft = __rendererTestHooks.draftSessionForProject(
      {
        id: "/tmp/project",
        path: "/tmp/project",
        canonicalPath: "/tmp/project",
        displayName: "project",
        lastOpenedAt: 1,
      },
      "draft-1",
      "real",
      {
        models: [],
        activeModel: {
          id: "gpt-5.6-sol",
          name: "GPT-5.6 Sol",
          provider: "openai-codex",
        },
        thinkingLevel: "xhigh",
        thinkingLevels: ["off", "low", "high", "xhigh", "max"],
      },
    );

    expect(draft.modelLabel).toBe("openai-codex / gpt-5.6-sol");
    expect(draft.thinkingLevel).toBe("xhigh");
  });

  it("uses matching authoritative state as composer identity without inventing capabilities", () => {
    const authoritativeModel = {
      id: "runtime-one",
      name: "runtime-one",
      provider: "runtime",
    };
    const session = {
      ...baseSession(),
      modelLabel: "runtime / runtime-one",
    } as any;
    const resolved = __rendererTestHooks.findComposerActiveRealModel(
      session,
      [],
      new Map([
        [
          session.workspaceId,
          {
            models: [],
            activeModel: authoritativeModel,
            thinkingLevels: [],
          },
        ],
      ]),
    );

    expect(resolved).toBe(authoritativeModel);
    expect(__rendererTestHooks.realModelSupportsImages(resolved)).toBe(false);
    expect(__rendererTestHooks.thinkingLevelsForModel(resolved, [])).toEqual([
      "off",
    ]);

    // CLI recovery can supply a usable catalog which omits the active model
    // retained from get_state. The active identity must remain visible without
    // borrowing the fallback model's capabilities.
    const resolvedWithUnrelatedFallback =
      __rendererTestHooks.findComposerActiveRealModel(
        session,
        [{ id: "fallback-one", provider: "fallback", input: ["image"] }],
        new Map([
          [
            session.workspaceId,
            {
              models: [],
              activeModel: authoritativeModel,
              thinkingLevels: [],
            },
          ],
        ]),
      );
    expect(resolvedWithUnrelatedFallback).toBe(authoritativeModel);
    expect(
      __rendererTestHooks.realModelSupportsImages(
        resolvedWithUnrelatedFallback,
      ),
    ).toBe(false);
  });

  it("retains runtime state-only identity ahead of workspace defaults without crossing runtime owners", () => {
    const session = {
      ...baseSession(),
      modelLabel: "runtime / runtime-one",
    } as any;
    const runtimeModel = {
      id: "runtime-one",
      provider: "runtime",
      input: ["text", "image"],
    };
    const workspaceModel = { id: "runtime-one", provider: "runtime" };
    const defaults = new Map([
      [
        session.workspaceId,
        {
          models: [],
          activeModel: workspaceModel,
          thinkingLevels: [],
        },
      ],
    ]);
    const capabilities = __rendererTestHooks.updateRuntimeCapabilities(
      {},
      session.id,
      {
        models: [],
        activeModel: runtimeModel,
        thinkingLevels: [],
      },
    );
    const resolved = __rendererTestHooks.findComposerActiveRealModel(
      session,
      [],
      defaults,
      capabilities,
    );
    expect(resolved).toBe(runtimeModel);
    expect(__rendererTestHooks.realModelSupportsImages(resolved)).toBe(true);
    // The same ID in a workspace fallback catalog cannot shadow runtime state.
    expect(
      __rendererTestHooks.findComposerActiveRealModel(
        session,
        [workspaceModel],
        defaults,
        capabilities,
      ),
    ).toBe(runtimeModel);
    const runtimeInventoryModel = {
      ...runtimeModel,
      name: "Runtime inventory",
    };
    expect(
      __rendererTestHooks.findComposerActiveRealModel(
        session,
        [workspaceModel],
        defaults,
        {
          [session.id]: {
            models: [runtimeInventoryModel],
            activeModel: runtimeModel,
          },
        },
      ),
    ).toBe(runtimeInventoryModel);
    expect(
      __rendererTestHooks.findComposerActiveRealModel(session, [], new Map(), {
        otherRuntime: { activeModel: runtimeModel },
      }),
    ).toBeUndefined();
    expect(
      __rendererTestHooks.findComposerActiveRealModel(
        { ...session, modelLabel: "explicit / another-model" },
        [],
        defaults,
        capabilities,
      ),
    ).toBeUndefined();
    // A workspace catalog need not contain the active runtime's selected model.
    expect(
      __rendererTestHooks.findComposerActiveRealModel(
        session,
        [{ id: "workspace-default", provider: "workspace" }],
        new Map(),
        capabilities,
      ),
    ).toBe(runtimeModel);
    const cleared = __rendererTestHooks.updateRuntimeCapabilities(
      capabilities,
      session.id,
      {
        activeModel: undefined,
        models: [],
        thinkingLevels: [],
      },
    );
    expect(
      __rendererTestHooks.findComposerActiveRealModel(
        session,
        [],
        new Map(),
        cleared,
      ),
    ).toBeUndefined();
  });

  it("waits for target inventory after image-draft rehome and keeps an explicit unsupported model fail-closed", () => {
    const rehomedDraft = {
      ...baseSession(),
      draftSession: true,
      runtimeBacked: false,
      workspaceId: "workspace-target",
      modelLabel: "provider / image-model",
      thinkingLevel: "high",
    } as any;
    const sourceConfiguration = {
      models: [
        { id: "image-model", provider: "provider", input: ["text", "image"] },
      ],
      activeModel: { id: "image-model", provider: "provider" },
      thinkingLevels: ["off", "high"],
    };
    const targetImageConfiguration = {
      models: [
        { id: "image-model", provider: "provider", input: ["text", "image"] },
      ],
      activeModel: { id: "image-model", provider: "provider" },
      thinkingLevels: ["off", "high"],
    };
    const targetUnsupportedConfiguration = {
      models: [{ id: "image-model", provider: "provider", input: ["text"] }],
      activeModel: { id: "image-model", provider: "provider", input: ["text"] },
      thinkingLevels: ["off", "medium"],
    };
    const missingTarget = new Map([["workspace-source", sourceConfiguration]]);

    // Source inventory cannot authorize an image after ownership moved. The
    // sender must await target discovery rather than infer support from it.
    expect(
      __rendererTestHooks.draftModelConfigurationNeedsDiscovery(
        rehomedDraft,
        missingTarget,
      ),
    ).toBe(true);
    expect(
      __rendererTestHooks.realModelSupportsImages(
        __rendererTestHooks.findComposerActiveRealModel(
          rehomedDraft,
          [],
          missingTarget,
        ),
      ),
    ).toBe(false);

    const targetReady = new Map([
      ["workspace-source", sourceConfiguration],
      ["workspace-target", targetImageConfiguration],
    ]);
    expect(
      __rendererTestHooks.draftModelConfigurationNeedsDiscovery(
        rehomedDraft,
        targetReady,
      ),
    ).toBe(false);
    expect(
      __rendererTestHooks.realModelSupportsImages(
        __rendererTestHooks.findComposerActiveRealModel(
          rehomedDraft,
          targetImageConfiguration.models,
          targetReady,
        ),
      ),
    ).toBe(true);

    const targetUnsupported = new Map([
      ["workspace-target", targetUnsupportedConfiguration],
    ]);
    expect(
      __rendererTestHooks.draftModelConfigurationNeedsDiscovery(
        rehomedDraft,
        targetUnsupported,
      ),
    ).toBe(false);
    expect(
      __rendererTestHooks.realModelSupportsImages(
        __rendererTestHooks.findComposerActiveRealModel(
          rehomedDraft,
          targetUnsupportedConfiguration.models,
          targetUnsupported,
        ),
      ),
    ).toBe(false);
    expect(
      __rendererTestHooks.applyPiDefaultsToDraftSessions(
        [rehomedDraft],
        "workspace-target",
        targetUnsupportedConfiguration,
      )[0],
    ).toMatchObject({
      modelLabel: "provider / image-model",
      thinkingLevel: "high",
    });
  });

  it.each([undefined, "provider / image-model"])(
    "discovers missing input metadata for a partial active model (%s)",
    (modelLabel) => {
      const session = {
        ...baseSession(),
        workspaceId: "target",
        modelLabel,
      } as any;
      const activeModel = { id: "image-model", provider: "provider" };
      const configuration = { models: [], activeModel, thinkingLevels: [] };
      expect(
        __rendererTestHooks.draftModelConfigurationNeedsDiscovery(
          session,
          new Map([["target", configuration]]),
        ),
      ).toBe(true);
      for (const input of [["text"], ["text", "image"], []]) {
        expect(
          __rendererTestHooks.draftModelConfigurationNeedsDiscovery(
            session,
            new Map([
              [
                "target",
                { ...configuration, activeModel: { ...activeModel, input } },
              ],
            ]),
          ),
        ).toBe(false);
      }
    },
  );

  it.each(["older-first", "newer-first"])(
    "joins superseding target discovery without reading its empty cache (%s)",
    async (order) => {
      let finishOlder!: () => void;
      let finishNewer!: () => void;
      const requests = new Map([["target", 1]]);
      type Configuration = ReturnType<
        Parameters<
          typeof __rendererTestHooks.waitForLatestWorkspaceModelDiscovery
        >[2]
      >;
      let configuration: Configuration = { models: [], thinkingLevels: [] };
      const oldConfiguration = {
        models: [{ id: "image-model", provider: "provider", input: ["text"] }],
        thinkingLevels: [],
      };
      const freshConfiguration = {
        models: [
          { id: "image-model", provider: "provider", input: ["text", "image"] },
        ],
        thinkingLevels: [],
      };
      const older = {
        request: 1,
        completion: new Promise<void>((resolve) => {
          finishOlder = resolve;
        }).then(() => {
          if (
            __rendererTestHooks.isCurrentWorkspaceModelConfigurationRequest(
              requests,
              "target",
              1,
            )
          ) {
            configuration = oldConfiguration;
          }
        }),
      };
      const newer = {
        request: 2,
        completion: new Promise<void>((resolve) => {
          finishNewer = resolve;
        }).then(() => {
          if (
            __rendererTestHooks.isCurrentWorkspaceModelConfigurationRequest(
              requests,
              "target",
              2,
            )
          ) {
            configuration = freshConfiguration;
          }
        }),
      };
      let latest = older;
      const readConfiguration = vi.fn(() => configuration);
      const ready = __rendererTestHooks.waitForLatestWorkspaceModelDiscovery(
        older,
        () => latest,
        readConfiguration,
        () => true,
      );
      // Workspace activation replaces the request and clears the target cache.
      requests.set("target", 2);
      latest = newer;
      if (order === "older-first") {
        finishOlder();
        await older.completion;
        expect(readConfiguration).not.toHaveBeenCalled();
        expect(configuration?.models).toEqual([]);
        finishNewer();
      } else {
        finishNewer();
        await newer.completion;
        expect(readConfiguration).not.toHaveBeenCalled();
        finishOlder();
      }
      expect(await ready).toBe(freshConfiguration);
      expect(readConfiguration).toHaveBeenCalledTimes(1);
      expect(configuration).toBe(freshConfiguration);
    },
  );

  it("does not use discovery after renderer disposal", async () => {
    let finish!: () => void;
    let active = true;
    const discovery = {
      request: 1,
      completion: new Promise<void>((resolve) => {
        finish = resolve;
      }),
    };
    const readConfiguration = vi.fn(() => ({ models: [], thinkingLevels: [] }));
    const ready = __rendererTestHooks.waitForLatestWorkspaceModelDiscovery(
      discovery,
      () => discovery,
      readConfiguration,
      () => active,
    );
    active = false;
    finish();
    expect(await ready).toBeUndefined();
    expect(readConfiguration).not.toHaveBeenCalled();
  });

  it.each([
    "current",
    "disposed",
    "removed",
    "rehomed",
    "new-attempt",
    "new-owner",
    "materialized",
  ])(
    "always cleans up but only restores a current failed draft after cleanup (%s)",
    async (change) => {
      type AttemptState = Parameters<
        typeof __rendererTestHooks.draftStartAttemptIsCurrent
      >[0];
      const state: AttemptState = {
        disposed: false,
        attempt: "attempt-1",
        currentAttempt: "attempt-1",
        workspaceId: "target",
        currentDraft: {
          workspaceId: "target",
          draftSession: true,
          runtimeBacked: false,
        },
        attachmentOwnerId: "owner-1",
        currentAttachmentOwnerId: "owner-1",
      };
      let finishCleanup!: () => void;
      const cleanup = vi.fn(
        () =>
          new Promise<void>((resolve) => {
            finishCleanup = resolve;
          }),
      );
      const restore = vi.fn();
      const recovery = __rendererTestHooks.recoverDraftStartFailure(
        cleanup,
        () => __rendererTestHooks.draftStartAttemptIsCurrent(state),
        restore,
      );
      expect(cleanup).toHaveBeenCalledTimes(1);
      expect(restore).not.toHaveBeenCalled();
      if (change === "disposed") state.disposed = true;
      if (change === "removed") state.currentDraft = undefined;
      if (change === "rehomed") state.currentDraft!.workspaceId = "different";
      if (change === "new-attempt") state.currentAttempt = "attempt-2";
      if (change === "new-owner") state.currentAttachmentOwnerId = "owner-2";
      if (change === "materialized") state.currentDraft!.runtimeBacked = true;
      finishCleanup();
      await recovery;
      expect(cleanup).toHaveBeenCalledTimes(1);
      expect(restore).toHaveBeenCalledTimes(change === "current" ? 1 : 0);
    },
  );

  it("rejects an out-of-order workspace inventory commit", () => {
    const requests = new Map([["workspace-target", 2]]);
    expect(
      __rendererTestHooks.isCurrentWorkspaceModelConfigurationRequest(
        requests,
        "workspace-target",
        1,
      ),
    ).toBe(false);
    expect(
      __rendererTestHooks.isCurrentWorkspaceModelConfigurationRequest(
        requests,
        "workspace-target",
        2,
      ),
    ).toBe(true);
  });

  it("does not replace an explicit model from another model or workspace", () => {
    const session = {
      ...baseSession(),
      modelLabel: "chosen-provider / chosen-model",
    } as any;
    const configuredModel = {
      id: "runtime-one",
      name: "runtime-one",
      provider: "runtime",
    };
    const configuration = {
      models: [],
      activeModel: configuredModel,
      thinkingLevels: ["off", "medium"],
    };

    expect(
      __rendererTestHooks.findComposerActiveRealModel(
        session,
        [],
        new Map([[session.workspaceId, configuration]]),
      ),
    ).toBeUndefined();
    expect(
      __rendererTestHooks.findComposerActiveRealModel(
        { ...session, modelLabel: "runtime / runtime-one" },
        [],
        new Map([["workspace-b", configuration]]),
      ),
    ).toBeUndefined();
  });

  it("keeps fake workspace drafts fake without Pi defaults", () => {
    const draft = __rendererTestHooks.draftSessionForWorkspace(
      {
        id: "workspace-fake",
        name: "Fake workspace",
        lastOpenedAt: 1,
      },
      "draft-fake",
      "fake",
      {
        models: [],
        activeModel: {
          id: "real-model",
          name: "Real model",
          provider: "real-provider",
        },
        thinkingLevel: "high",
        thinkingLevels: ["off", "high"],
      },
    );

    expect(draft).toMatchObject({
      backendMode: "fake",
      draftSession: true,
    });
    expect(draft).not.toHaveProperty("modelLabel");
    expect(draft).not.toHaveProperty("thinkingLevel");
  });

  it("discovers models through a folderless workspace", () => {
    expect(
      __rendererTestHooks.modelDiscoveryRequestForWorkspace({
        id: "workspace-folderless",
        name: "Folderless",
        lastOpenedAt: 1,
      }),
    ).toEqual({ workspaceId: "workspace-folderless" });

    expect(
      __rendererTestHooks.modelDiscoveryRequestForWorkspace({
        id: "workspace-migrated",
        name: "Migrated",
        defaultProjectId: "project-a",
        lastOpenedAt: 1,
      }),
    ).toEqual({
      workspaceId: "workspace-migrated",
      projectId: "project-a",
    });
  });

  it("applies folderless workspace defaults without replacing draft choices", () => {
    const configuration = {
      models: [],
      activeModel: {
        id: "gpt-5.6-sol",
        name: "GPT-5.6 Sol",
        provider: "openai-codex",
      },
      thinkingLevel: "high",
      thinkingLevels: ["off", "low", "high"],
    };
    const untouchedChoice = {
      ...baseSession(),
      id: "chosen-draft",
      workspaceId: "workspace-folderless",
      draftSession: true,
      runtimeBacked: false,
      modelLabel: "another-provider / chosen-model",
      thinkingLevel: "low",
    };
    const emptyFolderlessDraft = {
      ...baseSession(),
      id: "empty-draft",
      workspaceId: "workspace-folderless",
      draftSession: true,
      runtimeBacked: false,
      projectId: undefined,
    };
    const otherWorkspaceDraft = {
      ...emptyFolderlessDraft,
      id: "other-draft",
      workspaceId: "workspace-other",
    };

    const updated = __rendererTestHooks.applyPiDefaultsToDraftSessions(
      [untouchedChoice, emptyFolderlessDraft, otherWorkspaceDraft] as any,
      "workspace-folderless",
      configuration,
    );

    expect(updated[0]).toMatchObject({
      modelLabel: "another-provider / chosen-model",
      thinkingLevel: "low",
    });
    expect(updated[1]).toMatchObject({
      modelLabel: "openai-codex / gpt-5.6-sol",
      thinkingLevel: "high",
    });
    expect(updated[2]).not.toHaveProperty("modelLabel");
    expect(updated[2]).not.toHaveProperty("thinkingLevel");
  });
});

describe("renderer session actions", () => {
  it("keeps a saved session deletable after it is resumed", () => {
    expect(
      __rendererTestHooks.isSessionDeletable(
        {
          ...baseSession(),
          sessionFile: "/Users/example/.pi/agent/sessions/session.jsonl",
          runtimeBacked: true,
          resumeBacked: false,
        } as any,
        true,
      ),
    ).toBe(true);
  });

  it("keeps an inactive saved session deletable before resume", () => {
    expect(
      __rendererTestHooks.isSessionDeletable(
        {
          ...baseSession(),
          id: "saved-1",
          sessionFile: "/Users/example/.pi/agent/sessions/session.jsonl",
          runtimeBacked: false,
          resumeBacked: true,
        } as any,
        true,
      ),
    ).toBe(true);
  });

  it("only forks idle persisted sessions and explains every blocked state", () => {
    const saved = {
      ...baseSession(),
      backendMode: "real",
      sessionFile: "/sessions/source.jsonl",
      runtimeBacked: true,
      resumeBacked: false,
    } as any;
    expect(
      __rendererTestHooks.forkSessionEligibility(saved, true, false),
    ).toEqual({ eligible: true, reason: "" });
    expect(
      __rendererTestHooks.forkSessionEligibility(saved, true, true).reason,
    ).toMatch(/unsent draft/i);
    expect(
      __rendererTestHooks.forkSessionEligibility(
        { ...saved, draftSession: true },
        true,
        false,
      ).reason,
    ).toMatch(/save/i);
    expect(
      __rendererTestHooks.forkSessionEligibility(
        { ...saved, status: "working" },
        true,
        false,
      ).reason,
    ).toMatch(/finish/i);
    expect(
      __rendererTestHooks.forkSessionEligibility(
        {
          ...saved,
          overlays: { ...emptyOverlays, piQueuedFollowUpCount: 1 },
        },
        true,
        false,
      ).reason,
    ).toMatch(/queued/i);
  });

  it("allows move/remove for an idle saved session before automatic runtime close", () => {
    const saved = {
      ...baseSession(),
      sessionFile: "/sessions/saved.jsonl",
      runtimeBacked: false,
      resumeBacked: true,
    } as any;
    expect(__rendererTestHooks.canManageWorkspaceMembership(saved)).toBe(true);
    expect(
      __rendererTestHooks.canManageWorkspaceMembership({
        ...saved,
        runtimeBacked: true,
      }),
    ).toBe(true);
    expect(
      __rendererTestHooks.canManageWorkspaceMembership({
        ...saved,
        status: "working",
        baseState: "working",
      }),
    ).toBe(false);
  });

  it("projects snapshot-owned extension requests into a restored waiting session", () => {
    const restored = __rendererTestHooks.sessionFromSnapshot({
      runtimeId: "runtime-1",
      backendMode: "real",
      workspaceId: "workspace-a",
      state: { isAgentActive: true },
      messages: [],
      pendingExtensionUiRequests: [
        {
          id: "request-1",
          method: "confirm",
          title: "Confirm recovery",
          message: "Continue?",
        },
      ],
    } as any);

    expect(restored).toMatchObject({
      status: "waiting",
      baseState: "waitingForInput",
      overlays: { streaming: true, needsUserInput: true },
      pendingExtensionUiRequests: [
        {
          id: "request-1",
          method: "confirm",
          title: "Confirm recovery",
          message: "Continue?",
        },
      ],
    });
  });

  it("blocks waiting sessions from prompts and membership mutations", () => {
    const waiting = {
      ...baseSession(),
      status: "waiting",
      baseState: "waitingForInput",
      overlays: { ...emptyOverlays, needsUserInput: true },
      sessionFile: "/sessions/waiting.jsonl",
      runtimeBacked: true,
      resumeBacked: false,
      pendingExtensionUiRequests: [
        {
          id: "request-1",
          method: "confirm",
          title: "Confirm",
        },
      ],
    } as any;

    expect(__rendererTestHooks.isSessionBusy(waiting)).toBe(true);
    expect(__rendererTestHooks.canManageWorkspaceMembership(waiting)).toBe(
      false,
    );
    expect(
      __rendererTestHooks.archiveWorkspaceBlockReason(
        [waiting],
        {},
        "workspace-a",
        2,
      ),
    ).toMatch(/finish active sessions/i);
    expect(
      __rendererTestHooks.canSubmitTaskPrompt(
        waiting,
        "newTaskSession",
        false,
        "plan this",
        true,
      ),
    ).toBe(false);
    expect(
      __rendererTestHooks.canSubmitTaskPrompt(
        {
          ...waiting,
          status: "working",
          baseState: "working",
          overlays: { ...emptyOverlays },
          pendingExtensionUiRequests: [],
        },
        "newTaskSession",
        false,
        "plan this",
        true,
      ),
    ).toBe(true);
  });

  it("preserves a background runtime update when an awaited resume completes", () => {
    const saved = {
      ...baseSession(),
      id: "saved-before-resume",
      projectId: "/projects/a",
      sessionFile: "/sessions/saved.jsonl",
      runtimeBacked: false,
      resumeBacked: true,
    };
    const backgroundAfterEvent = reduceRuntimeEvent(
      { ...baseSession(), id: "background-runtime", projectId: "/projects/b" },
      { type: "agent_start", runtimeId: "background-runtime" } as any,
    );
    const resumed = {
      ...baseSession(),
      id: "resumed-runtime",
      projectId: "/projects/a",
      sessionFile: "/sessions/saved.jsonl",
    };

    const completed = __rendererTestHooks.replaceResumedSession(
      [saved, backgroundAfterEvent] as any,
      saved.id,
      resumed as any,
    );

    expect(
      completed.find((session: any) => session.id === "background-runtime"),
    ).toMatchObject({ status: "working", baseState: "working" });
    expect(
      completed.find((session: any) => session.id === "resumed-runtime"),
    ).toBeDefined();
  });

  it("preserves background updates while close or delete completion removes its target", () => {
    const backgroundAfterEvent = reduceRuntimeEvent(
      { ...baseSession(), id: "background-runtime", projectId: "/projects/b" },
      { type: "agent_start", runtimeId: "background-runtime" } as any,
    );
    const savedRuntime = {
      ...baseSession(),
      id: "saved-runtime",
      projectId: "/projects/a",
      sessionFile: "/sessions/saved.jsonl",
      pendingExtensionUiRequests: [
        { id: "approval-1", method: "confirm", title: "Approve close" },
      ],
      overlays: { ...emptyOverlays, needsUserInput: true },
    };
    const savedRow = {
      ...baseSession(),
      id: "saved-row",
      projectId: "/projects/a",
      sessionFile: "/sessions/delete.jsonl",
      runtimeBacked: false,
      resumeBacked: true,
    };

    const afterClose = __rendererTestHooks.closeRuntimeInSessionState(
      [savedRuntime, backgroundAfterEvent] as any,
      savedRuntime.id,
    );
    const afterDelete = __rendererTestHooks.removeSessionById(
      [savedRow, backgroundAfterEvent] as any,
      savedRow.id,
    );

    expect(
      afterClose.find((session: any) => session.id === savedRuntime.id),
    ).toMatchObject({
      runtimeBacked: false,
      resumeBacked: true,
      pendingExtensionUiRequests: [],
      overlays: { needsUserInput: false },
    });
    expect(
      afterClose.find((session: any) => session.id === "background-runtime"),
    ).toMatchObject({ status: "working" });
    expect(afterDelete.map((session: any) => session.id)).toEqual([
      "background-runtime",
    ]);
    expect(afterDelete[0]).toMatchObject({ status: "working" });
  });

  it("filters saved sessions only by workspace ID, never by a folder path", () => {
    const currentSaved = {
      ...baseSession(),
      id: "current-saved",
      workspaceId: "workspace-a",
      projectId: "/projects/a",
      projectPath: "/projects/a",
      sessionFile: "/sessions/current.jsonl",
      runtimeBacked: false,
      resumeBacked: true,
    };
    const otherProjectSaved = {
      ...currentSaved,
      id: "other-project-saved",
      workspaceId: "workspace-b",
      // This deliberately matches the current folder; it must not make the
      // row visible in the current workspace.
      projectId: "/projects/a",
      projectPath: "/projects/a",
      sessionFile: "/sessions/other.jsonl",
    };
    const attachedCurrentProject = {
      ...currentSaved,
      id: "attached-current",
      sessionFile: "/sessions/attached.jsonl",
      runtimeBacked: true,
      resumeBacked: false,
    };
    const sessions = [
      currentSaved,
      otherProjectSaved,
      attachedCurrentProject,
    ] as any;

    // Only offline saved rows are bulk-delete candidates; folder identity
    // still has no role in deciding their workspace ownership.
    expect(
      __rendererTestHooks.savedSessionsForProject(sessions, "workspace-a"),
    ).toEqual([currentSaved]);
    expect(
      __rendererTestHooks
        .removeSavedSessionsForProject(sessions, "workspace-a")
        .map((session: any) => session.id),
    ).toEqual(["other-project-saved"]);
  });

  it("preserves hidden runtimes and typed drafts while refreshing another workspace", () => {
    const hiddenRuntime = {
      ...baseSession(),
      id: "runtime-b",
      workspaceId: "workspace-b",
      projectPath: "/same-folder-as-a",
      runtimeBacked: true,
    };
    const hiddenDraft = {
      ...baseSession(),
      id: "draft-b",
      workspaceId: "workspace-b",
      draftSession: true,
      runtimeBacked: false,
    };
    const staleSavedA = {
      ...baseSession(),
      id: "saved-a-stale",
      workspaceId: "workspace-a",
      runtimeBacked: false,
      resumeBacked: true,
    };
    const freshSavedA = { ...staleSavedA, id: "saved-a-fresh" };

    const result = __rendererTestHooks.replaceWorkspaceSavedRows(
      [hiddenRuntime, hiddenDraft, staleSavedA] as any,
      "workspace-a",
      [freshSavedA] as any,
      {
        "draft-b": { text: "keep this", attachments: [], slashOpen: false },
      },
    );

    expect(result.map((session: any) => session.id)).toEqual([
      "runtime-b",
      "draft-b",
      "saved-a-fresh",
    ]);
  });

  it("uses the refreshed durable title for an attached saved session", () => {
    const runtime = {
      ...baseSession(),
      id: "runtime-a",
      workspaceId: "workspace-a",
      runtimeBacked: true,
      sessionFile: "/sessions/parent.jsonl",
      title: "Snapshot title",
    };
    const saved = {
      ...runtime,
      id: "/sessions/parent.jsonl",
      runtimeBacked: false,
      resumeBacked: true,
      title: "Durable title",
    };

    const result = __rendererTestHooks.replaceWorkspaceSavedRows(
      [runtime] as any,
      "workspace-a",
      [saved] as any,
      {},
    );

    expect(result).toHaveLength(1);
    expect((result[0] as any).title).toBe("Durable title");
  });

  it("uses the session working folder for attachments over the workspace default", () => {
    const workspace = {
      id: "workspace-a",
      name: "Workspace A",
      lastOpenedAt: 1,
      defaultProject: {
        id: "default-folder",
        path: "/folders/default",
        canonicalPath: "/folders/default",
        displayName: "default",
        lastOpenedAt: 1,
      },
    };
    expect(
      __rendererTestHooks.workingDirectoryForSession(
        { ...baseSession(), workingDirectory: "/folders/session-b" } as any,
        workspace,
      ),
    ).toBe("/folders/session-b");
  });

  it("starts create names empty and prefills rename names", () => {
    expect(
      __rendererTestHooks.initialWorkspaceDialogName("create", "Current"),
    ).toBe("");
    expect(
      __rendererTestHooks.initialWorkspaceDialogName("rename", "Current"),
    ).toBe("Current");
  });

  it("updates every in-memory label owned by a renamed workspace", () => {
    const sessions = [
      { ...baseSession(), id: "a", workspaceId: "workspace-a" },
      { ...baseSession(), id: "b", workspaceId: "workspace-b" },
    ] as any;
    const updated = __rendererTestHooks.updateWorkspaceSessionLabels(
      sessions,
      "workspace-a",
      "Renamed workspace",
    );
    expect(updated.find((session: any) => session.id === "a")?.project).toBe(
      "Renamed workspace",
    );
    expect(updated.find((session: any) => session.id === "b")?.project).toBe(
      "Project",
    );
  });

  it("reports active-turn blockers before the last-workspace fallback", () => {
    const busy = {
      ...baseSession(),
      status: "working",
      baseState: "working",
    };
    expect(
      __rendererTestHooks.archiveWorkspaceBlockReason(
        [busy] as any,
        {},
        "workspace-a",
        1,
      ),
    ).toMatch(/finish active sessions/i);
    expect(
      __rendererTestHooks.archiveWorkspaceBlockReason(
        [busy] as any,
        {},
        "workspace-a",
        2,
      ),
    ).toMatch(/finish active sessions/i);
    expect(
      __rendererTestHooks.archiveWorkspaceBlockReason([], {}, "workspace-a", 1),
    ).toMatch(/another workspace/i);
  });

  it("allows idle attached sessions but blocks active work and unsent drafts from archive", () => {
    const idleAttached = {
      ...baseSession(),
      sessionFile: "/sessions/idle.jsonl",
      runtimeBacked: true,
      resumeBacked: false,
    } as any;
    expect(__rendererTestHooks.canManageWorkspaceMembership(idleAttached)).toBe(
      true,
    );
    expect(
      __rendererTestHooks.archiveWorkspaceBlockReason(
        [idleAttached],
        {},
        "workspace-a",
        2,
      ),
    ).toBeUndefined();

    const active = {
      ...idleAttached,
      status: "working",
      baseState: "working",
    };
    expect(__rendererTestHooks.canManageWorkspaceMembership(active)).toBe(
      false,
    );
    expect(
      __rendererTestHooks.archiveWorkspaceBlockReason(
        [active],
        {},
        "workspace-a",
        2,
      ),
    ).toMatch(/finish active sessions/i);

    const draft = {
      ...baseSession(),
      id: "draft-1",
      runtimeBacked: false,
      draftSession: true,
    } as any;
    expect(__rendererTestHooks.canManageWorkspaceMembership(draft)).toBe(false);
    expect(
      __rendererTestHooks.archiveWorkspaceBlockReason(
        [draft],
        {
          "draft-1": {
            text: "unsent work",
            attachments: [],
            slashOpen: false,
          },
        },
        "workspace-a",
        2,
      ),
    ).toMatch(/send or clear/i);
  });

  it("blocks archive for meaningful composer state but ignores an empty draft", () => {
    const idleDraft = {
      ...baseSession(),
      runtimeBacked: false,
      draftSession: true,
    } as any;
    const emptyDrafts = {
      "session-1": { text: "  ", attachments: [], slashOpen: false },
    };
    expect(
      __rendererTestHooks.archiveWorkspaceBlockReason(
        [idleDraft],
        emptyDrafts,
        "workspace-a",
        2,
      ),
    ).toBeUndefined();
    expect(
      __rendererTestHooks.archiveWorkspaceBlockReason(
        [idleDraft],
        {
          "session-1": {
            text: "unsent prompt",
            attachments: [],
            slashOpen: false,
          },
        },
        "workspace-a",
        2,
      ),
    ).toMatch(/send or clear/i);
    expect(
      __rendererTestHooks.archiveWorkspaceBlockReason(
        [idleDraft],
        {
          "session-1": {
            text: "",
            attachments: [{ id: "attachment" }],
            slashOpen: false,
          },
        } as any,
        "workspace-a",
        2,
      ),
    ).toMatch(/attachments/i);
  });

  it("blocks archive for pending planning and every nonterminal private task lifecycle", () => {
    const parent = {
      ...baseSession(),
      id: "parent-runtime",
      status: "idle",
    } as any;
    const pendingPlanning = {
      "parent-runtime": {
        text: "delegate this",
        attachments: [],
        timelineItemId: "planning-item",
      },
    } as any;
    expect(
      __rendererTestHooks.archiveWorkspaceBlockReason(
        [parent],
        {},
        "workspace-a",
        2,
        pendingPlanning,
        {},
      ),
    ).toMatch(/parallel task planning/i);

    for (const lifecycle of [
      "queued",
      "starting",
      "running",
      "retrying",
      "waiting-parent",
    ]) {
      expect(
        __rendererTestHooks.archiveWorkspaceBlockReason(
          [parent],
          {},
          "workspace-a",
          2,
          {},
          {
            "parent-runtime": {
              runtimeId: "parent-runtime",
              mode: "parallel",
              settings: {},
              activeCount: 1,
              activeLimit: 2,
              tasks: [
                {
                  taskNumber: 1,
                  generatedName: "private task",
                  brief: "Keep working",
                  lifecycle,
                  attempt: 1,
                  elapsedMs: 0,
                },
              ],
            },
          } as any,
        ),
      ).toMatch(/private parallel tasks/i);
    }

    expect(
      __rendererTestHooks.archiveWorkspaceBlockReason(
        [parent],
        {},
        "workspace-a",
        2,
        {},
        {
          "parent-runtime": {
            runtimeId: "parent-runtime",
            mode: "parallel",
            settings: {},
            activeCount: 0,
            activeLimit: 2,
            tasks: [
              {
                taskNumber: 1,
                generatedName: "private task",
                brief: "Done",
                lifecycle: "completed",
                attempt: 1,
                elapsedMs: 10,
              },
            ],
          },
        } as any,
      ),
    ).toBeUndefined();
  });

  it("keeps a destructive dialog busy and rejects duplicate transactions", async () => {
    const gate = { current: false };
    const busy: boolean[] = [];
    let release: (() => void) | undefined;
    const transaction = new Promise<void>((resolve) => {
      release = resolve;
    });
    const first = __rendererTestHooks.runBusyDialogTransaction(
      gate,
      (value: boolean) => busy.push(value),
      () => transaction,
    );
    const duplicate = await __rendererTestHooks.runBusyDialogTransaction(
      gate,
      (value: boolean) => busy.push(value),
      async () => undefined,
    );
    expect(duplicate).toBe(false);
    expect(busy).toEqual([true]);
    release?.();
    await first;
    expect(busy).toEqual([true, false]);
  });

  it("imports unassigned sessions sequentially and reports partial results", async () => {
    const calls: string[] = [];
    const result = await __rendererTestHooks.settleSequentialSessionImports(
      ["first", "second", "third"],
      async (sessionFile: string) => {
        calls.push(sessionFile);
        if (sessionFile === "second") throw new Error("unavailable");
      },
    );
    expect(calls).toEqual(["first", "second", "third"]);
    expect(result).toEqual({
      added: ["first", "third"],
      failed: ["second"],
    });
  });
});

describe("renderer attention-first inbox", () => {
  function inboxSession(
    id: string,
    updatedAtMs: number,
    patch: Record<string, unknown> = {},
  ) {
    return {
      ...baseSession(),
      id,
      title: id,
      updatedAtMs,
      runtimeBacked: false,
      resumeBacked: true,
      sessionFile: `/tmp/${id}.jsonl`,
      ...patch,
    };
  }

  it("pins all attention rows ahead of five recency-limited idle saved sessions", () => {
    const idleSaved = Array.from({ length: 7 }, (_, index) =>
      inboxSession(`saved-${index}`, index),
    );
    const inbox = __rendererTestHooks.buildRealSessionInbox(
      [
        ...idleSaved,
        inboxSession("working-old", -10, {
          status: "working",
          baseState: "working",
        }),
        inboxSession("needs-input", -20, {
          status: "waiting",
          baseState: "waitingForInput",
          overlays: { ...emptyOverlays, needsUserInput: true },
        }),
        inboxSession("error", -30, {
          status: "error",
          baseState: "error",
        }),
        inboxSession("working-new", 20, {
          status: "working",
          baseState: "working",
        }),
      ] as any,
      "",
    );

    expect(inbox.needsInput.map((session: any) => session.id)).toEqual([
      "needs-input",
    ]);
    expect(inbox.errors.map((session: any) => session.id)).toEqual(["error"]);
    expect(inbox.working.map((session: any) => session.id)).toEqual([
      "working-old",
      "working-new",
    ]);
    expect(inbox.idleSaved.map((session: any) => session.id)).toEqual([
      "saved-6",
      "saved-5",
      "saved-4",
      "saved-3",
      "saved-2",
      "saved-1",
      "saved-0",
    ]);
  });

  it("searches every saved row and keeps intervention queues labeled during work", () => {
    const inbox = __rendererTestHooks.buildRealSessionInbox(
      [
        inboxSession("recent", 2),
        inboxSession("older-match", 1, { title: "Find this saved session" }),
      ] as any,
      "find this",
    );

    expect(inbox.idleSaved.map((session: any) => session.id)).toEqual([
      "older-match",
    ]);
    expect(
      __rendererTestHooks.queueBadgeLabels({
        ...emptyOverlays,
        streaming: true,
        piQueuedSteeringCount: 1,
        piQueuedFollowUpCount: 2,
      }),
    ).toEqual(["Steer 1", "Follow-up 2"]);
  });
});

describe("renderer intervention UX", () => {
  it("refreshes transcripts only while a runtime has unresolved interventions", () => {
    const session = {
      ...baseSession(),
      timeline: [
        {
          id: "steer-1",
          kind: "intervention",
          interventionKind: "steer",
          status: "accepted",
          content: "Confirm me",
          createdAt: "10:01",
        },
      ],
    } as any;

    expect(
      __rendererTestHooks.shouldRefreshInterventionTranscript(
        [session],
        session.id,
      ),
    ).toBe(true);
    expect(
      __rendererTestHooks.shouldRefreshInterventionTranscript(
        [
          {
            ...session,
            timeline: session.timeline.map((item: any) => ({
              ...item,
              status: "consumed",
            })),
          },
        ],
        session.id,
      ),
    ).toBe(false);
    expect(
      __rendererTestHooks.shouldRefreshInterventionTranscript(
        [session],
        "another-runtime",
      ),
    ).toBe(false);
  });

  it("records a failed intervention without failing its still-running parent", () => {
    const working = {
      ...baseSession(),
      status: "working",
      baseState: "working",
      lifecycle: { phase: "active", turnId: "turn-a" },
      overlays: { ...emptyOverlays, streaming: true },
      timeline: [
        {
          id: "steer-failed",
          kind: "intervention",
          interventionKind: "steer",
          status: "failed",
          content: "instruction steer-failed",
          createdAt: "10:01",
          error: "transport rejected",
        },
      ],
    } as any;
    const failedInstruction = __rendererTestHooks.appendNonfatalDiagnostic(
      working,
      { tone: "error", content: "Steer failed: transport rejected" },
    );
    const source = __rendererTestHooks.activitySourceSessions(
      [failedInstruction],
      { "workspace-a": "Workspace A" },
    )[0]!;
    const inbox = buildActivityInbox([source]);

    expect(failedInstruction).toMatchObject({
      status: "working",
      baseState: "working",
      lifecycle: { phase: "active", turnId: "turn-a" },
      overlays: { streaming: true },
    });
    expect(failedInstruction.lastError).toBeUndefined();
    expect(failedInstruction.timeline.at(-1)).toMatchObject({
      kind: "diagnostic",
      tone: "error",
      content: "Steer failed: transport rejected",
    });
    expect(__rendererTestHooks.isSessionBusy(failedInstruction)).toBe(true);
    expect(inbox.groups.inProgress).toHaveLength(1);
    expect(inbox.groups.failed).toHaveLength(0);
  });

  it("settles a rejected parent prompt as failed and keeps it retryable", () => {
    const sending = {
      ...baseSession(),
      status: "sending",
      baseState: "attaching",
      lifecycle: { phase: "active" },
      overlays: { ...emptyOverlays, streaming: true, toolRunning: true },
      retryPrompt: { text: "Try this", attachments: [] },
    } as any;
    const failed = __rendererTestHooks.markPromptDeliveryFailed(
      sending,
      "RPC prompt rejected",
    );
    const source = __rendererTestHooks.activitySourceSessions([failed], {
      "workspace-a": "Workspace A",
    })[0]!;
    const inbox = buildActivityInbox([source]);

    expect(failed).toMatchObject({
      status: "error",
      baseState: "error",
      lifecycle: { phase: "terminal", outcome: "failed" },
      overlays: { streaming: false, toolRunning: false },
      retryPrompt: { text: "Try this", attachments: [] },
      lastError: "RPC prompt rejected",
    });
    expect(__rendererTestHooks.isSessionBusy(failed)).toBe(false);
    expect(inbox.groups.failed).toHaveLength(1);
    expect(inbox.groups.inProgress).toHaveLength(0);
  });

  it("keeps timed out parent prompt delivery unconfirmed instead of failed", () => {
    const sending = {
      ...baseSession(),
      status: "sending",
      baseState: "attaching",
      lifecycle: { phase: "active" },
      overlays: { ...emptyOverlays, streaming: false, toolRunning: false },
      retryPrompt: { text: "Try this", attachments: [] },
    } as any;
    const unconfirmed = __rendererTestHooks.markPromptDeliveryUnconfirmed(
      sending,
      "RPC command timed out before response: prompt",
    );
    const source = __rendererTestHooks.activitySourceSessions([unconfirmed], {
      "workspace-a": "Workspace A",
    })[0]!;
    const inbox = buildActivityInbox([source]);

    expect(unconfirmed).toMatchObject({
      status: "idle",
      baseState: "idle",
      lifecycle: { phase: "inactive" },
      overlays: { streaming: false, toolRunning: false },
      retryPrompt: { text: "Try this", attachments: [] },
      subtitle: "Delivery unconfirmed · Pi may have received the prompt",
    });
    expect(unconfirmed.lastError).toContain("retrying may duplicate work");
    expect(unconfirmed.timeline.at(-1)).toMatchObject({
      kind: "diagnostic",
      tone: "error",
      content: expect.stringContaining("Prompt delivery unconfirmed"),
    });
    expect(__rendererTestHooks.isSessionBusy(unconfirmed)).toBe(false);
    expect(inbox.groups.inProgress).toHaveLength(0);
    expect(inbox.groups.failed).toHaveLength(0);
  });

  it("recognizes unknown delivery status from a cross-realm-shaped preload error", () => {
    // Electron can proxy an Error from its isolated preload world without this
    // renderer's Error prototype. The typed IPC status must survive that seam.
    expect(
      __rendererTestHooks.isPromptDeliveryUnconfirmedError({
        message: "RPC command timed out before response: prompt",
        deliveryStatus: "unknown",
      }),
    ).toBe(true);
    expect(
      __rendererTestHooks.isPromptDeliveryUnconfirmedError({
        message: "Prompt was rejected",
      }),
    ).toBe(false);
  });

  it("keeps sendPrompt's unknown-delivery catch path quarantined for explicit recovery", () => {
    const values = new Map<string, string>();
    const storage = {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
      removeItem: (key: string) => values.delete(key),
    };
    const session = {
      ...baseSession(),
      sessionFile: "/sessions/session-1.jsonl",
    };
    const persistence = new ComposerDraftPersistence(storage, { now: () => 1 });
    persistence.hydrate([session], ["workspace-a"]);
    persistence.beginSubmission(session, "Try this", 0, "parent");
    const restoreRejectedComposerDraft = vi.fn(() => true);
    const onRejectedDraftNotRestored = vi.fn();
    const reports: unknown[] = [];
    const recoveries: unknown[] = [];

    const restored = __rendererTestHooks.settleFailedParentPromptSubmission({
      promptDeliveryUnconfirmed: true,
      submissionSession: session,
      composerDraftPersistence: persistence,
      restoreRejectedComposerDraft,
      onRejectedDraftNotRestored,
      reportComposerDraftPersistenceResult: (result: unknown) =>
        reports.push(result),
      publishPendingComposerRecovery: (recoverySession: typeof session) => {
        recoveries.push(
          persistence.pendingSubmissionForSession(recoverySession),
        );
      },
    });

    expect(restored).toBe(false);
    expect(restoreRejectedComposerDraft).not.toHaveBeenCalled();
    expect(onRejectedDraftNotRestored).not.toHaveBeenCalled();
    expect(reports).toEqual([
      { status: "unchanged", truncated: false, pruned: 0 },
    ]);
    expect(recoveries).toEqual([
      expect.objectContaining({
        sessionId: "session-1",
        text: "Try this",
        destination: "parent",
      }),
    ]);
    const serialized = JSON.parse(values.get(COMPOSER_DRAFT_STORAGE_KEY)!);
    expect(serialized.drafts[0]).toMatchObject({
      text: "",
      pendingSubmission: { text: "Try this", destination: "parent" },
    });
  });

  it("keeps explicit prompt rejection on the restored-draft path", () => {
    const values = new Map<string, string>();
    const storage = {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
      removeItem: (key: string) => values.delete(key),
    };
    const session = {
      ...baseSession(),
      sessionFile: "/sessions/session-1.jsonl",
    };
    const persistence = new ComposerDraftPersistence(storage, { now: () => 1 });
    persistence.hydrate([session], ["workspace-a"]);
    persistence.beginSubmission(session, "Try this", 0, "parent");
    const restoreRejectedComposerDraft = vi.fn(() => true);
    const onRejectedDraftNotRestored = vi.fn();
    const reports: unknown[] = [];

    const restored = __rendererTestHooks.settleFailedParentPromptSubmission({
      promptDeliveryUnconfirmed: false,
      submissionSession: session,
      composerDraftPersistence: persistence,
      restoreRejectedComposerDraft,
      onRejectedDraftNotRestored,
      reportComposerDraftPersistenceResult: (result: unknown) =>
        reports.push(result),
      publishPendingComposerRecovery: vi.fn(),
    });

    expect(restored).toBe(true);
    expect(restoreRejectedComposerDraft).toHaveBeenCalledOnce();
    expect(onRejectedDraftNotRestored).not.toHaveBeenCalled();
    expect(persistence.pendingSubmissionForSession(session)).toBeUndefined();
    expect(reports).toEqual([{ status: "ok", truncated: false, pruned: 0 }]);
    const serialized = JSON.parse(values.get(COMPOSER_DRAFT_STORAGE_KEY)!);
    expect(serialized.drafts[0]).toMatchObject({ text: "Try this" });
    expect(serialized.drafts[0].pendingSubmission).toBeUndefined();
  });

  it("preserves runtime progress evidence when prompt confirmation times out", () => {
    const sending = {
      ...baseSession(),
      status: "sending",
      baseState: "attaching",
      lifecycle: { phase: "active" },
      overlays: { ...emptyOverlays, streaming: false, toolRunning: false },
      retryPrompt: { text: "Try this", attachments: [] },
    } as any;
    const working = reduceRuntimeEvent(sending, {
      type: "agent_start",
      runtimeId: "session-1",
    } as any) as any;

    const unconfirmed = __rendererTestHooks.markPromptDeliveryUnconfirmed(
      working,
      "RPC command timed out before response: prompt",
    );
    const source = __rendererTestHooks.activitySourceSessions([unconfirmed], {
      "workspace-a": "Workspace A",
    })[0]!;
    const inbox = buildActivityInbox([source]);

    expect(unconfirmed).toMatchObject({
      status: "working",
      baseState: "working",
      lifecycle: { phase: "active" },
      overlays: { streaming: true },
      subtitle: expect.stringContaining("Working"),
      lastRuntimeEventLabel: "Pi agent started",
    });
    expect(unconfirmed.timeline.at(-1)).toMatchObject({
      kind: "diagnostic",
      content: expect.stringContaining("Prompt delivery unconfirmed"),
    });
    expect(__rendererTestHooks.isSessionBusy(unconfirmed)).toBe(true);
    expect(inbox.groups.inProgress).toHaveLength(1);
    expect(inbox.groups.failed).toHaveLength(0);
  });

  it("does not rewrite an already-terminal turn when prompt delivery becomes unconfirmed", () => {
    const completed = {
      ...baseSession(),
      status: "idle",
      baseState: "idle",
      lifecycle: { phase: "terminal", outcome: "completed" },
      overlays: { ...emptyOverlays, streaming: false, toolRunning: false },
    } as any;
    const unconfirmed = __rendererTestHooks.markPromptDeliveryUnconfirmed(
      completed,
      "RPC command timed out before response: prompt",
    );

    expect(unconfirmed).toMatchObject({
      status: "idle",
      baseState: "idle",
      lifecycle: { phase: "terminal", outcome: "completed" },
    });
    expect(unconfirmed.timeline.at(-1)).toMatchObject({
      kind: "diagnostic",
      content: expect.stringContaining("Prompt delivery unconfirmed"),
    });
  });

  it("identifies only known extension commands as unavailable for queues", () => {
    const commands = [
      { name: "/deploy", description: "Deploy", source: "extension" },
      { name: "/review", description: "Review", source: "prompt template" },
    ] as const;

    expect(
      __rendererTestHooks.findKnownExtensionCommand(
        "/deploy production",
        commands as any,
      ),
    ).toBe("/deploy");
    expect(
      __rendererTestHooks.findKnownExtensionCommand("/review", commands as any),
    ).toBeUndefined();
    expect(
      __rendererTestHooks.findKnownExtensionCommand(
        "ordinary instruction",
        commands as any,
      ),
    ).toBeUndefined();
  });
});

describe("renderer runtime-scoped capabilities", () => {
  it("keeps model and command responses scoped when older runtime requests finish last", async () => {
    let capabilities: any = {};
    let resolveModelsForA: ((models: any[]) => void) | undefined;
    let resolveCommandsForA: ((commands: any[]) => void) | undefined;
    const modelsForA = new Promise<any[]>((resolve) => {
      resolveModelsForA = resolve;
    });
    const commandsForA = new Promise<any[]>((resolve) => {
      resolveCommandsForA = resolve;
    });

    const loadModels = async (runtimeId: string, response: Promise<any[]>) => {
      const models = await response;
      capabilities = __rendererTestHooks.updateRuntimeCapabilities(
        capabilities,
        runtimeId,
        { models },
      );
    };
    const loadCommands = async (
      runtimeId: string,
      response: Promise<any[]>,
    ) => {
      const commands = await response;
      capabilities = __rendererTestHooks.updateRuntimeCapabilities(
        capabilities,
        runtimeId,
        { commands },
      );
    };

    const slowModelsForA = loadModels("runtime-a", modelsForA);
    const slowCommandsForA = loadCommands("runtime-a", commandsForA);
    await loadModels("runtime-b", Promise.resolve([{ id: "model-b" }]));
    await loadCommands("runtime-b", Promise.resolve([{ name: "/command-b" }]));
    resolveModelsForA?.([{ id: "model-a" }]);
    resolveCommandsForA?.([{ name: "/command-a" }]);
    await Promise.all([slowModelsForA, slowCommandsForA]);

    expect(
      __rendererTestHooks.runtimeCapabilitiesFor(capabilities, "runtime-a"),
    ).toMatchObject({
      models: [{ id: "model-a" }],
      commands: [{ name: "/command-a" }],
    });
    expect(
      __rendererTestHooks.runtimeCapabilitiesFor(capabilities, "runtime-b"),
    ).toMatchObject({
      models: [{ id: "model-b" }],
      commands: [{ name: "/command-b" }],
    });
  });
});

describe("renderer message_update reduction", () => {
  it("does not render toolcall JSON deltas as assistant text", () => {
    const next = reduceRuntimeEvent(baseSession(), {
      type: "message_update",
      message: {
        id: "assistant-1",
        role: "assistant",
        content: [
          {
            type: "toolCall",
            id: "call-1",
            name: "bash",
            arguments: { command: "pwd" },
          },
        ],
      },
      assistantMessageEvent: {
        type: "toolcall_delta",
        contentIndex: 0,
        delta: "}",
        partial: {
          type: "toolCall",
          id: "call-1",
          name: "bash",
          arguments: { command: "pwd" },
        },
      },
    } as any);

    expect(next.timeline).toEqual([]);
  });

  it("renders tool execution events so active tool work does not look stuck", () => {
    const next = reduceRuntimeEvent(baseSession(), {
      type: "tool_execution_start",
      runtimeId: "session-1",
      toolCallId: "tool-1",
      toolName: "bash",
      args: { command: "npm test" },
    } as any);

    expect(next.status).toBe("working");
    expect(next.overlays.toolRunning).toBe(true);
    expect(next.timeline).toMatchObject([
      {
        id: "tool-1",
        kind: "tool",
        title: "bash",
        status: "running",
        summary: "npm test",
      },
    ]);
  });

  it("reduces queue, compaction, and retry events into sidebar overlays", () => {
    const queued = reduceRuntimeEvent(baseSession(), {
      type: "queue_update",
      runtimeId: "session-1",
      steeringCount: 1,
      followUpCount: 2,
    } as any);
    expect(queued.overlays).toMatchObject({
      piQueuedSteeringCount: 1,
      piQueuedFollowUpCount: 2,
    });

    const exactPiQueue = reduceRuntimeEvent(baseSession(), {
      type: "queue_update",
      runtimeId: "session-1",
      steering: ["one"],
      followUp: ["two", "three"],
    } as any);
    expect(exactPiQueue.overlays).toMatchObject({
      piQueuedSteeringCount: 1,
      piQueuedFollowUpCount: 2,
    });

    const compacting = reduceRuntimeEvent(queued, {
      type: "compaction_start",
      runtimeId: "session-1",
    } as any);
    expect(compacting.overlays.compacting).toBe(true);

    const retrying = reduceRuntimeEvent(compacting, {
      type: "auto_retry_start",
      runtimeId: "session-1",
    } as any);
    expect(retrying.overlays.retrying).toBe(true);
  });

  it("marks extension UI dialog events as waiting for input", () => {
    const waiting = reduceRuntimeEvent(baseSession(), {
      type: "extension_ui_request",
      runtimeId: "session-1",
      id: "ext-1",
      method: "confirm",
      title: "Confirm",
      message: "Approve?",
    } as any);

    expect(waiting.status).toBe("waiting");
    expect(waiting.baseState).toBe("waitingForInput");
    expect(waiting.overlays.needsUserInput).toBe(true);
    expect(waiting.pendingExtensionUiRequests).toMatchObject([
      {
        id: "ext-1",
        method: "confirm",
        title: "Confirm",
        message: "Approve?",
      },
    ]);
  });

  it("accepts fire-and-forget extension UI methods without user-facing diagnostics", () => {
    for (const method of [
      "notify",
      "setStatus",
      "setWidget",
      "setTitle",
      "set_editor_text",
    ]) {
      const original = baseSession();
      const next = reduceRuntimeEvent(original, {
        type: "extension_ui_request",
        runtimeId: "session-1",
        id: `${method}-1`,
        method,
        message: "Background update",
      } as any);

      expect(next).toBe(original);
      expect(next.timeline).toEqual([]);
      expect(next.overlays.needsUserInput).toBe(false);
      expect(next.pendingExtensionUiRequests).toBeUndefined();
    }
  });

  it("explains unknown extension UI methods instead of silently ignoring them", () => {
    const next = reduceRuntimeEvent(baseSession(), {
      type: "extension_ui_request",
      runtimeId: "session-1",
      id: "unknown-1",
      method: "customWidgetPrompt",
      message: "Unsupported interactive extension request",
    } as any);

    expect(next.timeline).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: "diagnostic",
          content: expect.stringContaining(
            "Only select, confirm, input, and editor",
          ),
        }),
      ]),
    );
    expect(next.overlays.needsUserInput).toBe(false);
  });

  it("still appends text deltas from assistantMessageEvent", () => {
    const next = reduceRuntimeEvent(baseSession(), {
      type: "message_update",
      message: {
        id: "assistant-1",
        role: "assistant",
        content: [{ type: "text", text: "Hello" }],
      },
      assistantMessageEvent: {
        type: "text_delta",
        contentIndex: 0,
        delta: "Hello",
        partial: { type: "text", text: "Hello" },
      },
    } as any);

    expect(next.timeline).toMatchObject([
      { id: "assistant-1", kind: "assistant", content: "Hello" },
    ]);
  });

  it("keeps response-id text and thinking updates in separate timeline items", () => {
    const text = reduceRuntimeEvent(baseSession(), {
      type: "message_update",
      runtimeId: "session-1",
      message: {
        responseId: "response-1",
        role: "assistant",
        content: [{ type: "text", text: "Answer" }],
      },
    } as any);
    const next = reduceRuntimeEvent(text, {
      type: "message_update",
      runtimeId: "session-1",
      assistantMessageEvent: {
        type: "thinking_delta",
        responseId: "response-1",
        delta: "Reasoning",
      },
    } as any);

    expect(next.timeline).toMatchObject([
      { id: "response-1", kind: "assistant", content: "Answer" },
      {
        id: "thinking-response-1",
        kind: "thinking",
        content: "Reasoning",
      },
    ]);
  });

  it("surfaces asynchronous message update errors instead of returning to idle", () => {
    const next = reduceRuntimeEvent(baseSession(), {
      type: "message_update",
      runtimeId: "session-1",
      messageId: "assistant-1",
      role: "assistant",
      content: "Usage limit reached",
      done: true,
      error: "Usage limit reached",
    } as any);

    expect(next.status).toBe("error");
    expect(next.baseState).toBe("error");
    expect(next.overlays.streaming).toBe(false);
    expect(next.timeline).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: "diagnostic",
          content: "Usage limit reached",
        }),
      ]),
    );
  });

  it("surfaces agent_end errors instead of swallowing provider failures", () => {
    const next = reduceRuntimeEvent(
      {
        ...baseSession(),
        status: "working",
        baseState: "working",
        overlays: { ...emptyOverlays, streaming: true },
      } as any,
      {
        type: "agent_end",
        runtimeId: "session-1",
        status: "error",
        error: "Usage limit reached",
      } as any,
    );

    expect(next.status).toBe("error");
    expect(next.baseState).toBe("error");
    expect(next.timeline).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: "diagnostic",
          content: "Usage limit reached",
        }),
      ]),
    );
  });

  it("merges refreshed Pi usage without replacing streamed timeline", () => {
    const current = {
      ...baseSession(),
      timeline: [
        { id: "user-1", kind: "user", content: "hello", createdAt: "now" },
      ],
    } as any;
    const refreshed = {
      ...baseSession(),
      usageStats: {
        inputTokens: 10,
        outputTokens: 5,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        totalTokens: 15,
      },
      timeline: [],
    } as any;

    const next = __rendererTestHooks.mergeSessionUsageFromSnapshot(
      current,
      refreshed,
    );

    expect(next.timeline).toEqual(current.timeline);
    expect(next.usageStats).toMatchObject({ inputTokens: 10, outputTokens: 5 });
  });

  it("assigns stable normalized ids to production snapshot messages without ids", () => {
    const messages = [
      { role: "system", content: "System" },
      { role: "user", content: "Durable intervention" },
      { role: "assistant", content: "Done", stopReason: "stop" },
    ] as any;

    const first = __rendererTestHooks.timelineFromMessages(messages);
    const refreshed = __rendererTestHooks.timelineFromMessages(messages);

    expect(first.map((item) => item.id)).toEqual([
      "snapshot-message-0",
      "snapshot-message-1",
      "snapshot-message-2",
    ]);
    expect(refreshed.map((item) => item.id)).toEqual(
      first.map((item) => item.id),
    );
  });

  it("preserves title and transcript across metadata-only model and thinking snapshots", () => {
    const current = {
      ...baseSession(),
      title: "Keep this title",
      projectId: "/projects/original",
      sessionFile: "/sessions/keep.jsonl",
      status: "error",
      baseState: "error",
      overlays: { ...emptyOverlays, retrying: true },
      retryPrompt: { text: "retry this", attachments: [] },
      timeline: [
        {
          id: "user-1",
          kind: "user",
          content: "Keep this title",
          createdAt: "now",
        },
        {
          id: "assistant-1",
          kind: "assistant",
          content: "Existing response",
          createdAt: "now",
        },
      ],
    } as any;
    const afterModel = __rendererTestHooks.mergeSessionUsageFromSnapshot(
      current,
      __rendererTestHooks.sessionFromSnapshot({
        runtimeId: "session-1",
        backendMode: "real",
        state: {
          cwd: "/projects/changed-by-snapshot",
          provider: "provider-two",
          model: "model-two",
        },
        messages: [],
      } as any),
    );
    const afterThinking = __rendererTestHooks.mergeSessionUsageFromSnapshot(
      afterModel,
      __rendererTestHooks.sessionFromSnapshot({
        runtimeId: "session-1",
        backendMode: "real",
        state: {
          cwd: "/projects/changed-by-snapshot",
          provider: "provider-two",
          model: "model-two",
          thinkingLevel: "high",
        },
        messages: [],
      } as any),
    );

    expect(afterThinking).toMatchObject({
      title: "Keep this title",
      projectId: "/projects/original",
      sessionFile: "/sessions/keep.jsonl",
      status: "error",
      baseState: "error",
      retryPrompt: { text: "retry this" },
      modelLabel: "provider-two / model-two",
      thinkingLevel: "high",
    });
    expect(afterThinking.overlays).toEqual(current.overlays);
    expect(afterThinking.timeline).toEqual(current.timeline);
  });

  it("uses Pi's production sessionName and session identity from the snapshot", () => {
    const session = __rendererTestHooks.sessionFromSnapshot({
      runtimeId: "runtime-1",
      backendMode: "real",
      state: {
        cwd: "/tmp/project",
        sessionName: "  Named by Pi  ",
        sessionFile: "/canonical/sessions/parent.jsonl",
        sessionId: "parent-session-id",
      },
      messages: [
        {
          id: "user-1",
          role: "user",
          content: "Fallback first prompt",
        },
      ],
    } as any);

    expect(session.title).toBe("Named by Pi");
    expect(session.sessionFile).toBe("/canonical/sessions/parent.jsonl");
    expect(session.sessionId).toBe("parent-session-id");
  });

  it("rehydrates auth recovery through partial and tool-use turns until explicit terminal success", () => {
    const expired = {
      ...productionAssistantMessage(
        "error",
        "Provided authentication token is expired.",
      ),
      provider: "openai-codex",
    };
    const incompleteTurns = [
      { role: "assistant", content: "Partial response" },
      { role: "assistant", stopReason: "toolUse", content: "Use a tool" },
      { role: "assistant", content: "No terminal reason" },
    ];
    const pending = __rendererTestHooks.sessionFromSnapshot({
      runtimeId: "runtime-1",
      backendMode: "real",
      state: { cwd: "/tmp/project", isAgentActive: false },
      messages: [expired, ...incompleteTurns],
    } as any);
    expect(pending).toMatchObject({
      status: "error",
      failureKind: "auth-required",
      lastError: "Provided authentication token is expired.",
    });
    expect(pending.timeline).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: "diagnostic",
          content: "Provided authentication token is expired.",
        }),
      ]),
    );

    const verified = __rendererTestHooks.sessionFromSnapshot({
      runtimeId: "runtime-2",
      backendMode: "real",
      state: { cwd: "/tmp/project", isAgentActive: false },
      messages: [
        expired,
        ...incompleteTurns,
        {
          role: "assistant",
          provider: "openai-codex",
          stopReason: "stop",
          content: "Now authenticated",
        },
      ],
    } as any);
    expect(verified.failureKind).toBeUndefined();
    expect(verified.authVerified).toBe(true);
  });

  it("reconstructs completed activity when resuming a saved snapshot", () => {
    const completed = __rendererTestHooks.sessionFromSnapshot({
      runtimeId: "runtime-1",
      backendMode: "real",
      state: {
        cwd: "/tmp/project",
        sessionFile: "/canonical/sessions/completed.jsonl",
        sessionId: "completed-session-id",
        isAgentActive: false,
      },
      messages: [
        {
          id: "user-1",
          role: "user",
          content: "Saved prompt",
          createdAt: 100,
        },
        {
          id: "assistant-1",
          role: "assistant",
          content: "Saved answer",
          createdAt: 200,
        },
      ],
    } as any);
    expect(completed.completedAtMs).toBe(200);

    const unanswered = __rendererTestHooks.sessionFromSnapshot({
      runtimeId: "runtime-2",
      backendMode: "real",
      state: { cwd: "/tmp/project", isAgentActive: false },
      messages: [
        { id: "user-1", role: "user", content: "Saved prompt" },
        {
          id: "assistant-1",
          role: "assistant",
          content: "Saved answer",
          createdAt: 200,
        },
        { id: "user-2", role: "user", content: "Follow-up" },
      ],
    } as any);
    expect(unanswered.completedAtMs).toBeUndefined();

    const active = __rendererTestHooks.sessionFromSnapshot({
      runtimeId: "runtime-3",
      backendMode: "real",
      state: { cwd: "/tmp/project", isAgentActive: true },
      messages: [
        { id: "user-1", role: "user", content: "Saved prompt" },
        {
          id: "assistant-1",
          role: "assistant",
          content: "Saved answer",
          createdAt: 200,
        },
      ],
    } as any);
    expect(active.completedAtMs).toBeUndefined();
  });

  it("upserts a runtime snapshot so workflow runtime sessions can be selected", () => {
    const existing = {
      ...baseSession(),
      id: "runtime-1",
      title: "Stale title",
    };
    const sessions = __rendererTestHooks.upsertRuntimeSession(
      [existing] as any,
      {
        runtimeId: "runtime-1",
        backendMode: "real",
        state: { cwd: "/tmp/project", sessionName: "Live workflow step" },
        messages: [],
      } as any,
    );

    expect(sessions).toHaveLength(1);
    expect(sessions[0]).toMatchObject({
      id: "runtime-1",
      title: "Live workflow step",
      runtimeBacked: true,
    });
  });

  it("does not render persisted empty assistant messages as waiting forever", () => {
    const session = __rendererTestHooks.sessionFromSnapshot({
      runtimeId: "runtime-1",
      backendMode: "real",
      state: { cwd: "/tmp/project" },
      messages: [
        {
          id: "assistant-empty",
          role: "assistant",
          content: "",
        },
      ],
    } as any);

    expect(session.timeline).toEqual([]);
  });

  it("keeps a completed assistant message working until agent_end confirms the turn", () => {
    const next = reduceRuntimeEvent(
      {
        ...baseSession(),
        status: "sending",
        baseState: "attaching",
        overlays: { ...emptyOverlays, streaming: true },
      } as any,
      {
        type: "message_update",
        runtimeId: "session-1",
        messageId: "assistant-1",
        role: "assistant",
        content: "Done",
        done: true,
      } as any,
    );

    expect(next.status).toBe("working");
    expect(next.baseState).toBe("working");
    expect(next.awaitingAgentEnd).toBe(true);
    expect(next.subtitle).toContain("waiting for Pi completion");
  });

  it("uses compact runtime status to confirm sending, while keeping abort pending", () => {
    const sending = {
      ...baseSession(),
      status: "sending",
      baseState: "attaching",
    } as any;
    const activeStatus = {
      runtimeId: "session-1",
      backendMode: "real",
      state: { cwd: "/tmp/project", isAgentActive: true },
    } as any;

    const confirmed = __rendererTestHooks.reconcileSessionWithRuntimeStatus(
      sending,
      activeStatus,
    );
    expect(confirmed.status).toBe("working");
    expect(__rendererTestHooks.isSessionBusy(confirmed)).toBe(true);

    const aborting = { ...confirmed, status: "aborting" } as any;
    expect(
      __rendererTestHooks.reconcileSessionWithRuntimeStatus(
        aborting,
        activeStatus,
      ).status,
    ).toBe("aborting");
  });

  it("preserves waiting extension input during status reconciliation", () => {
    const waiting = {
      ...baseSession(),
      status: "waiting",
      baseState: "waitingForInput",
      overlays: { ...emptyOverlays, needsUserInput: true },
      pendingExtensionUiRequests: [
        {
          id: "request-1",
          method: "confirm",
          title: "Confirm",
        },
      ],
    } as any;
    const activeStatus = {
      runtimeId: "session-1",
      backendMode: "real",
      state: { isAgentActive: true },
    } as any;
    const inactiveStatus = {
      ...activeStatus,
      state: { isAgentActive: false },
    };

    expect(
      __rendererTestHooks.reconcileSessionWithRuntimeStatus(
        waiting,
        activeStatus,
      ),
    ).toBe(waiting);
    expect(
      __rendererTestHooks.reconcileSessionWithRuntimeStatus(
        waiting,
        inactiveStatus,
      ),
    ).toBe(waiting);
    expect(__rendererTestHooks.shouldReconcileSession(waiting)).toBe(true);
    expect(waiting).toMatchObject({
      status: "waiting",
      baseState: "waitingForInput",
      pendingExtensionUiRequests: [
        expect.objectContaining({ id: "request-1" }),
      ],
    });
  });

  it("keeps pending auth recovery through inactive status reconciliation", () => {
    const pending = {
      ...baseSession(),
      status: "working",
      baseState: "working",
      providerErrorObserved: true,
      failureKind: "auth-required",
      lastError: "Provided authentication token is expired.",
    } as any;
    const reconciled = __rendererTestHooks.reconcileSessionWithRuntimeStatus(
      pending,
      {
        runtimeId: "session-1",
        backendMode: "real",
        state: { isAgentActive: false },
      } as any,
    );

    expect(reconciled).toMatchObject({
      status: "error",
      baseState: "error",
      failureKind: "auth-required",
      lastError: "Provided authentication token is expired.",
    });
  });

  it("keeps quiet working reconciliation runtime-scoped", () => {
    const working = {
      ...baseSession(),
      status: "working",
      baseState: "working",
    } as any;
    const awaitingAgentEnd = {
      ...working,
      awaitingAgentEnd: true,
    } as any;
    const otherRuntimeStatus = {
      runtimeId: "session-2",
      backendMode: "real",
      state: { isAgentActive: false },
    } as any;

    expect(__rendererTestHooks.shouldReconcileSession(working)).toBe(true);
    expect(__rendererTestHooks.shouldReconcileSession(awaitingAgentEnd)).toBe(
      true,
    );
    expect(
      __rendererTestHooks.reconcileSessionWithRuntimeStatus(
        awaitingAgentEnd,
        otherRuntimeStatus,
      ),
    ).toBe(awaitingAgentEnd);
  });

  it("uses final event usage before requesting a status refresh", () => {
    const event = {
      type: "agent_end",
      runtimeId: "session-1",
      usage: { input: 10, output: 5 },
    } as any;
    expect(__rendererTestHooks.eventHasUsageMetadata(event)).toBe(true);

    const next = reduceRuntimeEvent(
      { ...baseSession(), status: "working", baseState: "working" } as any,
      event,
    );
    expect(next.usageStats).toMatchObject({ inputTokens: 10, outputTokens: 5 });
  });

  it("reads production-shaped agent_end message usage", () => {
    const event = {
      type: "agent_end",
      runtimeId: "session-1",
      messages: [
        { id: "user-1", role: "user", content: "prompt" },
        {
          id: "assistant-1",
          role: "assistant",
          content: "done",
          usage: { input: 22, output: 7, cacheRead: 3, totalCostUsd: 0.01 },
        },
      ],
    } as any;
    expect(__rendererTestHooks.eventHasUsageMetadata(event)).toBe(true);

    const next = reduceRuntimeEvent(
      { ...baseSession(), status: "working", baseState: "working" } as any,
      event,
    );
    expect(next.usageStats).toMatchObject({
      inputTokens: 22,
      outputTokens: 7,
      cacheReadTokens: 3,
      totalCostUsd: 0.01,
    });
  });

  it("merges status usage only into the requested runtime", () => {
    const session = baseSession() as any;
    const otherStatus = {
      runtimeId: "session-2",
      backendMode: "real",
      state: { isAgentActive: false },
      usage: {
        inputTokens: 10,
        outputTokens: 5,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        totalTokens: 15,
      },
    } as any;
    expect(
      __rendererTestHooks.mergeSessionUsageFromRuntimeStatus(
        session,
        otherStatus,
      ),
    ).toBe(session);
  });

  it("clears empty assistant placeholders when an agent turn ends", () => {
    const next = reduceRuntimeEvent(
      {
        ...baseSession(),
        status: "working",
        baseState: "working",
        timeline: [
          {
            id: "assistant-empty",
            kind: "assistant",
            content: "",
            createdAt: "now",
            streaming: true,
          },
        ],
      } as any,
      { type: "agent_end", runtimeId: "session-1" } as any,
    );

    expect(next.timeline).toEqual([]);
  });

  it("hydrates real Pi content-part messages in resumed snapshots", () => {
    const token = "real-resume-content-part-token";
    const session = __rendererTestHooks.sessionFromSnapshot({
      runtimeId: "runtime-1",
      backendMode: "real",
      state: { cwd: "/tmp/project" },
      messages: [
        {
          id: "user-1",
          role: "user",
          content: [{ type: "text", text: token }],
        },
      ],
    } as any);

    expect(session.title).toBe(token);
    expect(session.timeline).toMatchObject([
      { id: "user-1", kind: "user", content: token },
    ]);
  });

  it("restores image previews from resumed user messages", () => {
    const session = __rendererTestHooks.sessionFromSnapshot({
      runtimeId: "runtime-1",
      backendMode: "real",
      state: { cwd: "/tmp/project" },
      messages: [
        {
          id: "user-1",
          role: "user",
          content: "What is this?",
          imageAttachments: [
            {
              id: "image-1",
              fileName: "screenshot.png",
              mimeType: "image/png",
              dataBase64: "abc123",
            },
          ],
        },
      ],
    } as any);

    expect(session.timeline).toMatchObject([
      {
        id: "user-1",
        kind: "user",
        attachments: [
          {
            fileName: "screenshot.png",
            previewDataUrl: "data:image/png;base64,abc123",
          },
        ],
      },
    ]);
  });

  it("keeps context-window-only snapshots honest instead of showing zero usage", () => {
    const session = __rendererTestHooks.sessionFromSnapshot({
      runtimeId: "runtime-1",
      backendMode: "real",
      state: {
        cwd: "/tmp/project",
        model: { id: "model-1", provider: "test", contextWindow: 200000 },
      },
      messages: [{ id: "assistant-1", role: "assistant", content: "Done" }],
    } as any);

    expect(session.usageStats).toEqual({ contextWindowTokens: 200000 });
  });

  it("summarizes Pi message usage and model context window", () => {
    const session = __rendererTestHooks.sessionFromSnapshot({
      runtimeId: "runtime-1",
      backendMode: "real",
      state: {
        cwd: "/tmp/project",
        model: { id: "model-1", provider: "test", contextWindow: 200000 },
      },
      messages: [
        {
          id: "assistant-1",
          role: "assistant",
          content: "Done",
          usage: {
            input: 1200,
            output: 300,
            cacheRead: 40,
            cacheWrite: 10,
            cost: { total: 0.0123 },
          },
        },
      ],
    } as any);

    expect(session.usageStats).toMatchObject({
      inputTokens: 1200,
      outputTokens: 300,
      cacheReadTokens: 40,
      cacheWriteTokens: 10,
      contextUsedTokens: 1250,
      contextWindowTokens: 200000,
      totalCostUsd: 0.0123,
    });
  });

  it("keeps workspace usage refresh revision stable across streamed deltas", () => {
    const busy = {
      ...baseSession(),
      id: "runtime-usage",
      workspaceId: "workspace-usage",
      sessionFile: "/sessions/usage.jsonl",
      status: "working",
      baseState: "working",
      updatedAtMs: 100,
      timeline: [
        {
          id: "assistant-one",
          kind: "assistant",
          content: "partial",
          createdAt: "now",
          streaming: true,
        },
      ],
    } as any;
    const streamed = {
      ...busy,
      updatedAtMs: 200,
      lastRuntimeEventLabel: "message_update",
      timeline: [
        {
          ...busy.timeline[0],
          content: "partial response grew",
        },
      ],
    } as any;

    expect(
      __rendererTestHooks.workspaceUsageRefreshRevision(
        "workspace-usage",
        [busy],
        [],
      ),
    ).toBe(
      __rendererTestHooks.workspaceUsageRefreshRevision(
        "workspace-usage",
        [streamed],
        [],
      ),
    );

    const settled = {
      ...streamed,
      status: "idle",
      baseState: "idle",
      completedAtMs: 300,
      overlays: { ...emptyOverlays },
    } as any;
    expect(
      __rendererTestHooks.workspaceUsageRefreshRevision(
        "workspace-usage",
        [settled],
        [],
      ),
    ).not.toBe(
      __rendererTestHooks.workspaceUsageRefreshRevision(
        "workspace-usage",
        [busy],
        [],
      ),
    );
  });
});

describe("incremental timeline projection", () => {
  it("reprojects only the mutable tail while immutable history is shared", () => {
    const ranges: Array<[number, number]> = [];
    const projector = __rendererTestHooks.createTimelinePresentationProjector({
      onProjectRange: (startIndex: number, itemCount: number) =>
        ranges.push([startIndex, itemCount]),
    });
    const history = Array.from({ length: 120 }, (_, index) => ({
      id: `history-${index}`,
      kind: "user",
      content: `history ${index}`,
      createdAt: "00:00",
    })) as any[];

    projector.project(history as any);
    const streaming = [
      ...history,
      {
        id: "streaming-answer",
        kind: "assistant",
        content: "hello",
        createdAt: "00:01",
        streaming: true,
      },
    ] as any[];
    projector.project(streaming as any);
    const next = [
      ...streaming.slice(0, -1),
      { ...streaming.at(-1), content: "hello world" },
    ] as any[];
    const incremental = projector.project(next as any);

    expect(incremental).toEqual(
      __rendererTestHooks.timelinePresentationItems(next as any),
    );
    expect(ranges[0]).toEqual([0, 120]);
    expect(ranges.at(-1)?.[0]).toBeGreaterThan(110);
    expect(ranges.at(-1)?.[1]).toBeLessThan(5);
  });

  it("keeps the scroll marker bounded for very long transcripts", () => {
    const timeline = Array.from({ length: 500 }, (_, index) => ({
      id: `message-${index}`,
      kind: "assistant",
      content: "x".repeat(200),
      createdAt: "00:00",
    }));
    const marker = __rendererTestHooks.getTimelineScrollMarker({
      id: "long-session",
      status: "working",
      baseState: "working",
      overlays: { streaming: true, toolRunning: false },
      timeline,
    } as any);

    expect(marker.length).toBeLessThan(1_000);
    expect(marker).toContain("|500|");
  });
});

describe("attached runtime row identity reconciliation", () => {
  function row(id: string, runtimeBacked: boolean) {
    return {
      id,
      workspaceId: "workspace-a",
      title: runtimeBacked ? "Attached transcript" : "Cached preview",
      project: "Project",
      projectPath: "/project",
      subtitle: runtimeBacked ? "Idle · attached real Pi session" : "Saved",
      status: "idle",
      updatedAt: "Now",
      updatedAtMs: 1,
      timeline: runtimeBacked
        ? [{ id: "user-1", kind: "user", content: "durable", createdAt: "Now" }]
        : [],
      baseState: "idle",
      overlays: { ...emptyOverlays },
      runtimeBacked,
      resumeBacked: !runtimeBacked,
      backendMode: "real",
      sessionFile: "/sessions/shared.jsonl",
    } as any;
  }

  it("drops invalid ready chips but keeps text when runtime ownership transfer fails", () => {
    const cached = row("durable-session-id", false);
    const attached = row("runtime-id", true);
    const attachment = {
      id: "attachment-1",
      selectedPathToken: "expired-token",
      fileName: "notes.txt",
      displayPath: "notes.txt",
      kind: "textFile",
      sendMode: "pathReference",
      outsideProject: false,
      status: "ready",
    } as const;
    const drafts = {
      [cached.id]: {
        text: "keep text after rejected transfer",
        attachments: [attachment],
        slashOpen: false,
      },
    };
    const [migration] = __rendererTestHooks.incomingRuntimeIdentityMigrations(
      [cached],
      [attached],
    );

    expect(
      __rendererTestHooks.migrateComposerDraftIdentities(drafts, [
        { ...migration!, attachmentsTransferred: false },
      ]),
    ).toEqual({
      "runtime-id": {
        text: "keep text after rejected transfer",
        attachments: [],
        slashOpen: false,
      },
    });
  });

  it("upgrades a composer-retained cache row to the incoming runtime id", () => {
    const cached = row("durable-session-id", false);
    const attached = row("runtime-id", true);
    const drafts = {
      [cached.id]: {
        text: "unsent persisted text",
        attachments: [],
        slashOpen: false,
      },
    };
    const migrations = __rendererTestHooks.incomingRuntimeIdentityMigrations(
      [cached],
      [attached],
    );
    const migratedDrafts = __rendererTestHooks.migrateComposerDraftIdentities(
      drafts,
      migrations,
    );
    const rows = __rendererTestHooks.replaceWorkspaceTreeSavedRows(
      [cached],
      ["workspace-a"],
      [attached],
      drafts,
    );

    expect(migrations).toEqual([
      {
        fromSessionId: "durable-session-id",
        toSessionId: "runtime-id",
        sessionFile: "/sessions/shared.jsonl",
      },
    ]);
    expect(migratedDrafts).toEqual({
      "runtime-id": {
        text: "unsent persisted text",
        attachments: [],
        slashOpen: false,
      },
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      id: "runtime-id",
      runtimeBacked: true,
      timeline: [{ id: "user-1", content: "durable" }],
    });
  });
});
