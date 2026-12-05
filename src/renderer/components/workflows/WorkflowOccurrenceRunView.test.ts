/** @vitest-environment jsdom */
import { describe, expect, it, vi } from "vitest";
import { createRoot } from "react-dom/client";
import { act, createElement } from "react";
import { WorkflowOccurrenceRunView } from "./WorkflowOccurrenceRunView.js";
import { createWorkflowRoleRun } from "../../../main/workflows/agentWorkflowRuntime.js";

describe("WorkflowOccurrenceRunView", () => {
  it("passes the complete occurrence reference when opening a Pi session", async () => {
    const definition = {
      format: "pi-deck.agent-workflow" as const,
      schemaVersion: 2 as const,
      id: "00000000-0000-4000-8000-000000000301",
      revision: 1,
      name: "Worker flow",
      inputs: [],
      entryNodeId: "00000000-0000-4000-8000-000000000302",
      nodes: [
        {
          id: "00000000-0000-4000-8000-000000000302",
          name: "Work",
          role: "worker" as const,
          config: { instructions: "Work." },
        },
      ],
      relationships: [
        {
          id: "00000000-0000-4000-8000-000000000303",
          from: "00000000-0000-4000-8000-000000000302",
          to: { end: "completed" },
        },
      ],
    };
    const initial = createWorkflowRoleRun(definition, "workspace");
    const run = {
      ...initial,
      occurrences: initial.occurrences.map((occurrence) => ({
        ...occurrence,
        status: "running" as const,
        runtimeId: "runtime-1",
        sessionId: "session-1",
        sessionFile: "/tmp/session-1.jsonl",
      })),
    };
    const onOpenSession = vi.fn();
    const container = document.createElement("div");
    await act(async () =>
      createRoot(container).render(
        createElement(WorkflowOccurrenceRunView, {
          run,
          onBack: vi.fn(),
          onStop: vi.fn(),
          onRetry: vi.fn(),
          onAnswer: vi.fn(),
          onOpenSession,
        }),
      ),
    );
    const toggle = container.querySelector<HTMLButtonElement>(
      ".workflow-run-node-toggle",
    )!;
    await act(async () => toggle.click());
    const open = [...container.querySelectorAll("button")].find(
      (button) => button.textContent === "Open Pi session",
    )!;
    await act(async () => open.click());
    expect(onOpenSession).toHaveBeenCalledWith(
      expect.objectContaining({
        runtimeId: "runtime-1",
        sessionFile: "/tmp/session-1.jsonl",
      }),
    );
  });

  it("offers a completed occurrence's saved session but not sessionId alone", async () => {
    const definition = {
      format: "pi-deck.agent-workflow" as const,
      schemaVersion: 2 as const,
      id: "00000000-0000-4000-8000-000000000301",
      revision: 1,
      name: "Worker flow",
      inputs: [],
      entryNodeId: "00000000-0000-4000-8000-000000000302",
      nodes: [
        {
          id: "00000000-0000-4000-8000-000000000302",
          name: "Work",
          role: "worker" as const,
          config: { instructions: "Work." },
        },
      ],
      relationships: [
        {
          id: "00000000-0000-4000-8000-000000000303",
          from: "00000000-0000-4000-8000-000000000302",
          to: { end: "completed" },
        },
      ],
    };
    const initial = createWorkflowRoleRun(definition, "workspace");
    const completed = {
      ...initial,
      status: "completed" as const,
      occurrences: initial.occurrences.map((occurrence) => ({
        ...occurrence,
        status: "completed" as const,
        sessionId: "not-a-reopen-reference",
        sessionFile: "/tmp/completed.jsonl",
      })),
    };
    const container = document.createElement("div");
    await act(async () =>
      createRoot(container).render(
        createElement(WorkflowOccurrenceRunView, {
          run: completed,
          onBack: vi.fn(),
          onStop: vi.fn(),
          onRetry: vi.fn(),
          onAnswer: vi.fn(),
        }),
      ),
    );
    const completedToggle = container.querySelector<HTMLButtonElement>(
      ".workflow-run-node-toggle",
    )!;
    await act(async () => completedToggle.click());
    expect(container.textContent).toContain("Open Pi session");

    const noReference = {
      ...completed,
      occurrences: completed.occurrences.map((occurrence) => {
        const { sessionFile: _sessionFile, ...withoutSessionFile } = occurrence;
        return withoutSessionFile;
      }),
    };
    await act(async () =>
      createRoot(container).render(
        createElement(WorkflowOccurrenceRunView, {
          run: noReference,
          onBack: vi.fn(),
          onStop: vi.fn(),
          onRetry: vi.fn(),
          onAnswer: vi.fn(),
        }),
      ),
    );
    const noReferenceToggle = container.querySelector<HTMLButtonElement>(
      ".workflow-run-node-toggle",
    )!;
    await act(async () => noReferenceToggle.click());
    expect(container.textContent).not.toContain("Open Pi session");
  });

  it("renders occurrence details and submits Human approval without a session", async () => {
    const definition = {
      format: "pi-deck.agent-workflow" as const,
      schemaVersion: 2 as const,
      id: "00000000-0000-4000-8000-000000000304",
      revision: 1,
      name: "Human flow",
      inputs: [],
      entryNodeId: "00000000-0000-4000-8000-000000000305",
      nodes: [
        {
          id: "00000000-0000-4000-8000-000000000305",
          name: "Approve",
          role: "human" as const,
          config: { interaction: "approval" as const, prompt: "Approve this?" },
        },
      ],
      relationships: [
        {
          id: "00000000-0000-4000-8000-000000000306",
          from: "00000000-0000-4000-8000-000000000305",
          when: { equals: true },
          to: { end: "completed" },
        },
        {
          id: "00000000-0000-4000-8000-000000000307",
          from: "00000000-0000-4000-8000-000000000305",
          when: { equals: false },
          to: { end: "rejected" },
        },
      ],
    };
    const run = createWorkflowRoleRun(definition, "workspace");
    const onAnswer = vi.fn();
    const container = document.createElement("div");
    await act(async () =>
      createRoot(container).render(
        createElement(WorkflowOccurrenceRunView, {
          run,
          onBack: vi.fn(),
          onStop: vi.fn(),
          onRetry: vi.fn(),
          onAnswer,
        }),
      ),
    );
    expect(container.textContent).toContain("Waiting for your input");
    expect(container.textContent).toContain("Logical execution");
    const approve = [...container.querySelectorAll("button")].find(
      (button) => button.textContent === "Approve",
    )!;
    const reject = [...container.querySelectorAll("button")].find(
      (button) => button.textContent === "Reject",
    )!;
    expect(approve.classList.contains("workflow-primary-button")).toBe(true);
    expect(reject.classList.contains("workflow-secondary-button")).toBe(true);
    await act(async () => approve.click());
    expect(onAnswer).toHaveBeenCalledWith(run.occurrences[0].id, true);
  });

  it("submits Answer and Stop exactly once when their controls are double-clicked", async () => {
    const definition = {
      format: "pi-deck.agent-workflow" as const,
      schemaVersion: 2 as const,
      id: "00000000-0000-4000-8000-000000000309",
      revision: 1,
      name: "Destructive latch flow",
      inputs: [],
      entryNodeId: "00000000-0000-4000-8000-00000000030a",
      nodes: [
        {
          id: "00000000-0000-4000-8000-00000000030a",
          name: "Approve",
          role: "human" as const,
          config: { interaction: "approval" as const, prompt: "Approve?" },
        },
      ],
      relationships: [
        {
          id: "00000000-0000-4000-8000-00000000030b",
          from: "00000000-0000-4000-8000-00000000030a",
          when: { equals: true },
          to: { end: "approved" },
        },
        {
          id: "00000000-0000-4000-8000-00000000030c",
          from: "00000000-0000-4000-8000-00000000030a",
          when: { equals: false },
          to: { end: "rejected" },
        },
      ],
    };
    const run = createWorkflowRoleRun(definition, "workspace");
    let releaseAnswer!: () => void;
    const onAnswer = vi.fn(
      () => new Promise<void>((resolve) => (releaseAnswer = resolve)),
    );
    const onStopWhileAnswering = vi.fn();
    const answerContainer = document.createElement("div");
    await act(async () =>
      createRoot(answerContainer).render(
        createElement(WorkflowOccurrenceRunView, {
          run,
          onBack: vi.fn(),
          onStop: onStopWhileAnswering,
          onRetry: vi.fn(),
          onAnswer,
        }),
      ),
    );
    const approve = [...answerContainer.querySelectorAll("button")].find(
      (button) => button.textContent === "Approve",
    )!;
    const stopWhileAnswering = [
      ...answerContainer.querySelectorAll("button"),
    ].find((button) => button.textContent === "Stop run")!;
    await act(async () => {
      approve.click();
      stopWhileAnswering.click();
      approve.click();
    });
    expect(onAnswer).toHaveBeenCalledTimes(1);
    expect(onStopWhileAnswering).not.toHaveBeenCalled();
    expect(approve.disabled).toBe(true);
    expect(
      [...answerContainer.querySelectorAll("button")].find(
        (button) => button.textContent === "Stop run",
      )!.disabled,
    ).toBe(true);
    await act(async () => releaseAnswer());

    let releaseStop!: () => void;
    const onStop = vi.fn(
      () => new Promise<void>((resolve) => (releaseStop = resolve)),
    );
    const onAnswerWhileStopping = vi.fn();
    const stopContainer = document.createElement("div");
    await act(async () =>
      createRoot(stopContainer).render(
        createElement(WorkflowOccurrenceRunView, {
          run,
          onBack: vi.fn(),
          onStop,
          onRetry: vi.fn(),
          onAnswer: onAnswerWhileStopping,
        }),
      ),
    );
    const stop = [...stopContainer.querySelectorAll("button")].find(
      (button) => button.textContent === "Stop run",
    )!;
    const approveWhileStopping = [
      ...stopContainer.querySelectorAll("button"),
    ].find((button) => button.textContent === "Approve")!;
    await act(async () => {
      stop.click();
      approveWhileStopping.click();
      stop.click();
    });
    expect(onStop).toHaveBeenCalledTimes(1);
    expect(onAnswerWhileStopping).not.toHaveBeenCalled();
    expect(stop.disabled).toBe(true);
    expect(
      [...stopContainer.querySelectorAll("button")].find(
        (button) => button.textContent === "Approve",
      )!.disabled,
    ).toBe(true);
    await act(async () => releaseStop());
    expect(stop.disabled).toBe(false);
  });

  it("submits exactly one replacement when retry is double-clicked", async () => {
    const definition = {
      format: "pi-deck.agent-workflow" as const,
      schemaVersion: 2 as const,
      id: "00000000-0000-4000-8000-000000000310",
      revision: 1,
      name: "Double retry",
      inputs: [],
      entryNodeId: "00000000-0000-4000-8000-000000000311",
      nodes: [
        {
          id: "00000000-0000-4000-8000-000000000311",
          name: "Work",
          role: "worker" as const,
          config: { instructions: "Work." },
        },
      ],
      relationships: [],
    };
    const initial = createWorkflowRoleRun(definition, "workspace");
    const run = {
      ...initial,
      status: "needsAttention" as const,
      occurrences: initial.occurrences.map((occurrence) => ({
        ...occurrence,
        status: "failed" as const,
        error: "Try again",
      })),
    };
    let resolveRetry!: () => void;
    const onRetry = vi.fn(
      () => new Promise<void>((resolve) => (resolveRetry = resolve)),
    );
    const onStopWhileRetrying = vi.fn();
    const container = document.createElement("div");
    await act(async () =>
      createRoot(container).render(
        createElement(WorkflowOccurrenceRunView, {
          run,
          onBack: vi.fn(),
          onStop: onStopWhileRetrying,
          onRetry,
          onAnswer: vi.fn(),
        }),
      ),
    );
    const toggle = container.querySelector<HTMLButtonElement>(
      ".workflow-run-node-toggle",
    )!;
    await act(async () => toggle.click());
    const retry = [...container.querySelectorAll("button")].find(
      (button) => button.textContent === "Retry attempt 1",
    )!;

    const stopWhileRetrying = [...container.querySelectorAll("button")].find(
      (button) => button.textContent === "Stop run",
    )!;
    await act(async () => {
      retry.click();
      stopWhileRetrying.click();
      retry.click();
    });
    expect(onRetry).toHaveBeenCalledTimes(1);
    expect(onStopWhileRetrying).not.toHaveBeenCalled();
    expect(retry.disabled).toBe(true);
    expect(
      [...container.querySelectorAll("button")].find(
        (button) => button.textContent === "Stop run",
      )!.disabled,
    ).toBe(true);

    await act(async () => resolveRetry());
    expect(retry.disabled).toBe(false);
  });

  it("clears pending shutdown status and surfaces rejected retry without an unhandled promise", async () => {
    const definition = {
      format: "pi-deck.agent-workflow" as const,
      schemaVersion: 2 as const,
      id: "00000000-0000-4000-8000-000000000320",
      revision: 1,
      name: "Shutdown flow",
      inputs: [],
      entryNodeId: "00000000-0000-4000-8000-000000000321",
      nodes: [
        {
          id: "00000000-0000-4000-8000-000000000321",
          name: "Work",
          role: "worker" as const,
          config: { instructions: "Work." },
        },
      ],
      relationships: [],
    };
    const run = createWorkflowRoleRun(definition, "workspace");
    const onRetryShutdown = vi.fn(async () => {
      throw new Error("Pi runtime remains attached");
    });
    const container = document.createElement("div");
    const root = createRoot(container);
    const render = (shutdownStatus: {
      runId: string;
      status: "idle" | "shutdown_pending";
      pendingRuntimeCount: number;
    }) =>
      root.render(
        createElement(WorkflowOccurrenceRunView, {
          run,
          onBack: vi.fn(),
          onStop: vi.fn(),
          onRetry: vi.fn(),
          onAnswer: vi.fn(),
          onRetryShutdown,
          shutdownStatus,
        }),
      );
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on("unhandledRejection", onUnhandled);
    document.body.append(container);
    try {
      await act(async () => {
        render({
          runId: run.id,
          status: "shutdown_pending",
          pendingRuntimeCount: 1,
        });
      });
      expect(container.textContent).toContain(
        "Runtime shutdown is still pending",
      );
      const retry = [...container.querySelectorAll("button")].find(
        (button) => button.textContent === "Retry shutdown",
      )!;
      await act(async () => {
        retry.click();
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
      expect(container.querySelector('[role="alert"]')?.textContent).toContain(
        "Retry shutdown failed: Pi runtime remains attached",
      );
      expect(unhandled).toEqual([]);

      await act(async () => {
        render({
          runId: run.id,
          status: "idle",
          pendingRuntimeCount: 0,
        });
      });
      expect(container.textContent).not.toContain(
        "Runtime shutdown is still pending",
      );
      expect(
        [...container.querySelectorAll("button")].some(
          (button) => button.textContent === "Retry shutdown",
        ),
      ).toBe(false);
    } finally {
      process.off("unhandledRejection", onUnhandled);
      act(() => root.unmount());
      container.remove();
    }
  });

  it("summarizes logical nodes and reveals raw attempts on intentional selection", async () => {
    const definition = {
      format: "pi-deck.agent-workflow" as const,
      schemaVersion: 2 as const,
      id: "00000000-0000-4000-8000-000000000308",
      revision: 1,
      name: "Retry flow",
      inputs: [],
      entryNodeId: "00000000-0000-4000-8000-000000000302",
      nodes: [
        {
          id: "00000000-0000-4000-8000-000000000302",
          name: "Work",
          role: "worker" as const,
          config: { instructions: "Do the raw work." },
        },
      ],
      relationships: [
        {
          id: "00000000-0000-4000-8000-000000000303",
          from: "00000000-0000-4000-8000-000000000302",
          to: { end: "completed" },
        },
      ],
    };
    const initial = createWorkflowRoleRun(definition, "workspace");
    const first = {
      ...initial.occurrences[0],
      status: "skipped" as const,
      attempt: 1,
      error: "First attempt failed",
    };
    const second = {
      ...first,
      id: "00000000-0000-4000-8000-000000000309",
      status: "completed" as const,
      attempt: 2,
      output: "Raw worker output",
      updatedAtMs: first.updatedAtMs + 1,
    };
    const run = {
      ...initial,
      status: "completed" as const,
      terminalOutcome: "completed",
      occurrences: [first, second],
    };
    const container = document.createElement("div");
    await act(async () =>
      createRoot(container).render(
        createElement(WorkflowOccurrenceRunView, {
          run,
          onBack: vi.fn(),
          onStop: vi.fn(),
          onRetry: vi.fn(),
          onAnswer: vi.fn(),
        }),
      ),
    );
    expect(container.textContent).toContain("1 logical node");
    expect(container.textContent).toContain("Path: Work → completed");
    expect(container.textContent).toContain("1 retry");
    expect(container.textContent).not.toContain("Raw worker output");
    const toggle = container.querySelector<HTMLButtonElement>(
      ".workflow-run-node-toggle",
    )!;
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    await act(async () => toggle.click());
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(container.textContent).toContain("Prompt: Do the raw work.");
    expect(container.textContent).toContain("Raw worker output");
    expect(container.textContent).toContain("Iteration 1 · Attempt 1");
    expect(container.textContent).toContain("Iteration 1 · Attempt 2");
  });
});
