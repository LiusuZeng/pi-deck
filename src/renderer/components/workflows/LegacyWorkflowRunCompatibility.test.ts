/** @vitest-environment jsdom */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LegacyWorkflowRunCompatibility } from "./LegacyWorkflowRunCompatibility.js";

const run = {
  id: "00000000-0000-4000-8000-000000000001",
  name: "Migrated saved run",
  workspaceId: "workspace",
  status: "needsAttention",
  stepRuns: [
    {
      id: "00000000-0000-4000-8000-000000000002",
      name: "Failed worker",
      templateStepId: "work",
      status: "failed",
      sessionFile: "/tmp/worker.jsonl",
      updatedAtMs: 1,
    },
    {
      id: "00000000-0000-4000-8000-000000000003",
      name: "Approval",
      templateStepId: "approval",
      status: "needsApproval",
      updatedAtMs: 1,
    },
  ],
  transitionRuns: [
    {
      id: "00000000-0000-4000-8000-000000000004",
      templateTransitionId: "condition",
      status: "failed",
      updatedAtMs: 1,
    },
  ],
} as any;

describe("LegacyWorkflowRunCompatibility", () => {
  let root: Root | undefined;
  let container: HTMLDivElement | undefined;
  afterEach(() => {
    act(() => root?.unmount());
    container?.remove();
  });

  it("keeps saved-run session, retry, gate, and condition recovery actions reachable", async () => {
    const props = {
      run,
      onBack: vi.fn(),
      onStop: vi.fn(),
      onRetryStep: vi.fn(),
      onRetryCondition: vi.fn(),
      onOverrideCondition: vi.fn(),
      onApproveGate: vi.fn(),
      onOpenSession: vi.fn(),
    };
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    act(() =>
      root?.render(createElement(LegacyWorkflowRunCompatibility, props)),
    );
    const button = (label: string) =>
      [...container!.querySelectorAll("button")].find(
        (item) => item.textContent === label,
      )!;
    await act(async () => button("Open Pi session").click());
    await act(async () => button("Retry agent").click());
    await act(async () => button("Approve").click());
    expect(props.onOpenSession).toHaveBeenCalledWith(run.stepRuns[0]);
    expect(props.onRetryStep).toHaveBeenCalledWith(run.stepRuns[0]);
    expect(props.onApproveGate).toHaveBeenCalledWith(
      run.stepRuns[1],
      "approve",
    );
    const textarea = container.querySelector("textarea")!;
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(
        HTMLTextAreaElement.prototype,
        "value",
      )?.set;
      setter?.call(textarea, "Known safe route");
      textarea.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => button("Override YES").click());
    expect(props.onOverrideCondition).toHaveBeenCalledWith(
      run.transitionRuns[0],
      "yes",
      "Known safe route",
    );
  });

  it("clears the pending shutdown diagnostic when status becomes idle", async () => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () =>
      root?.render(
        createElement(LegacyWorkflowRunCompatibility, {
          run,
          onBack: vi.fn(),
          onStop: vi.fn(),
          onRetryShutdown: vi.fn(),
          onRetryStep: vi.fn(),
          onRetryCondition: vi.fn(),
          onOverrideCondition: vi.fn(),
          onApproveGate: vi.fn(),
          onOpenSession: vi.fn(),
          shutdownStatus: {
            runId: run.id,
            status: "shutdown_pending",
            pendingRuntimeCount: 1,
          },
        }),
      ),
    );
    expect(container.textContent).toContain(
      "Runtime shutdown is still pending",
    );
    await act(async () =>
      root?.render(
        createElement(LegacyWorkflowRunCompatibility, {
          run,
          onBack: vi.fn(),
          onStop: vi.fn(),
          onRetryShutdown: vi.fn(),
          onRetryStep: vi.fn(),
          onRetryCondition: vi.fn(),
          onOverrideCondition: vi.fn(),
          onApproveGate: vi.fn(),
          onOpenSession: vi.fn(),
          shutdownStatus: {
            runId: run.id,
            status: "idle",
            pendingRuntimeCount: 0,
          },
        }),
      ),
    );
    expect(container.textContent).not.toContain(
      "Runtime shutdown is still pending",
    );
    expect(
      [...container.querySelectorAll("button")].some(
        (button) => button.textContent === "Retry shutdown",
      ),
    ).toBe(false);
  });

  it("synchronously admits only one destructive action", async () => {
    let releaseStop!: () => void;
    const onStop = vi.fn(
      () => new Promise<void>((resolve) => (releaseStop = resolve)),
    );
    const onRetryStep = vi.fn();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () =>
      root?.render(
        createElement(LegacyWorkflowRunCompatibility, {
          run,
          onBack: vi.fn(),
          onStop,
          onRetryStep,
          onRetryCondition: vi.fn(),
          onOverrideCondition: vi.fn(),
          onApproveGate: vi.fn(),
          onOpenSession: vi.fn(),
        }),
      ),
    );
    const button = (label: string) =>
      [...container!.querySelectorAll("button")].find(
        (item) => item.textContent === label,
      )!;
    await act(async () => {
      button("Stop run").click();
      button("Retry agent").click();
    });
    expect(onStop).toHaveBeenCalledTimes(1);
    expect(onRetryStep).not.toHaveBeenCalled();
    expect(button("Retry agent").disabled).toBe(true);
    await act(async () => releaseStop());
  });
});
