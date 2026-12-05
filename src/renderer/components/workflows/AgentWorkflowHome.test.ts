/** @vitest-environment jsdom */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { WorkflowDefinition } from "../../../shared/agentWorkflowSchemas.js";
import { AgentWorkflowHome } from "./AgentWorkflowHome.js";

const workflow: WorkflowDefinition = {
  format: "pi-deck.agent-workflow",
  schemaVersion: 2,
  id: "00000000-0000-4000-8000-000000000701",
  revision: 1,
  name: "Delivery",
  inputs: [],
  entryNodeId: "00000000-0000-4000-8000-000000000702",
  nodes: [
    {
      id: "00000000-0000-4000-8000-000000000702",
      name: "Work",
      role: "worker",
      config: { instructions: "Implement" },
    },
    {
      id: "00000000-0000-4000-8000-000000000703",
      name: "Decide",
      role: "decider",
      config: { question: "Ready?" },
    },
    {
      id: "00000000-0000-4000-8000-000000000704",
      name: "Coordinate",
      role: "orchestrator",
      config: {
        mode: "fanout",
        agents: ["00000000-0000-4000-8000-000000000705"],
        maxConcurrency: 1,
        completion: "all",
      },
    },
    {
      id: "00000000-0000-4000-8000-000000000705",
      name: "Verify",
      role: "worker",
      managedBy: "00000000-0000-4000-8000-000000000704",
      config: { instructions: "Verify" },
    },
    {
      id: "00000000-0000-4000-8000-000000000706",
      name: "Approve",
      role: "human",
      config: { interaction: "approval", prompt: "Approve" },
    },
  ],
  relationships: [],
};

const semanticWorkflow: WorkflowDefinition = {
  ...workflow,
  id: "00000000-0000-4000-8000-000000000707",
  name: "Semantic delivery",
  entryNodeId: "00000000-0000-4000-8000-000000000708",
  nodes: [
    {
      id: "00000000-0000-4000-8000-000000000708",
      name: "Prepare",
      role: "worker",
      config: { instructions: "Prepare" },
    },
    {
      id: "00000000-0000-4000-8000-000000000709",
      name: "Iterate",
      role: "orchestrator",
      config: {
        mode: "loop",
        agents: ["00000000-0000-4000-8000-000000000710"],
        decider: "00000000-0000-4000-8000-000000000711",
        maxIterations: 3,
      },
    },
    {
      id: "00000000-0000-4000-8000-000000000710",
      name: "Implement",
      role: "worker",
      managedBy: "00000000-0000-4000-8000-000000000709",
      config: { instructions: "Implement" },
    },
    {
      id: "00000000-0000-4000-8000-000000000711",
      name: "Ready?",
      role: "decider",
      managedBy: "00000000-0000-4000-8000-000000000709",
      config: { question: "Ready?" },
    },
    {
      id: "00000000-0000-4000-8000-000000000712",
      name: "Ship?",
      role: "decider",
      config: { question: "Ship?", trueLabel: "Ship", falseLabel: "Stop" },
    },
  ],
  relationships: [
    {
      id: "00000000-0000-4000-8000-000000000713",
      from: "00000000-0000-4000-8000-000000000708",
      to: { nodeId: "00000000-0000-4000-8000-000000000709" },
    },
    {
      id: "00000000-0000-4000-8000-000000000714",
      from: "00000000-0000-4000-8000-000000000709",
      to: { nodeId: "00000000-0000-4000-8000-000000000712" },
    },
    {
      id: "00000000-0000-4000-8000-000000000715",
      from: "00000000-0000-4000-8000-000000000712",
      when: { equals: true },
      to: { end: "completed" },
    },
    {
      id: "00000000-0000-4000-8000-000000000716",
      from: "00000000-0000-4000-8000-000000000712",
      when: { equals: false },
      to: { end: "stopped" },
    },
  ],
};

const run = {
  id: "00000000-0000-4000-8000-000000000001",
  name: workflow.name,
  workspaceId: "workspace",
  status: "waiting" as const,
  definition: workflow,
  inputs: {},
  occurrences: [],
  createdAtMs: 0,
  updatedAtMs: 0,
};

describe("AgentWorkflowHome", () => {
  let root: Root | undefined;
  let container: HTMLDivElement | undefined;
  afterEach(() => {
    act(() => root?.unmount());
    container?.remove();
  });

  function render(
    overrides: Partial<Parameters<typeof AgentWorkflowHome>[0]> = {},
  ) {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    const props = {
      workflows: [workflow],
      runs: [run],
      onCreate: vi.fn(),
      onEdit: vi.fn(),
      onStart: vi.fn(),
      onOpenRun: vi.fn(),
      onShowWorkflows: vi.fn(),
      onShowRuns: vi.fn(),
      onBack: vi.fn(),
      ...overrides,
    };
    act(() => root?.render(createElement(AgentWorkflowHome, props)));
    return props;
  }
  const button = (name: string) =>
    [...container!.querySelectorAll("button")].find(
      (item) => item.textContent?.trim() === name,
    )!;

  it("uses a single workflow overview as a compact summary with accessible actions", async () => {
    const props = render();
    const summary = container!.querySelector(".agent-workflow-summary");
    expect(summary?.getAttribute("aria-labelledby")).toBe(
      "agent-workflow-00000000-0000-4000-8000-000000000701-summary-title",
    );
    expect(summary?.textContent).toContain("Workflow structure");
    expect(summary?.textContent).toContain("Work");
    expect(summary?.textContent).toContain("Manages Verify");
    expect(summary?.textContent).toContain("2 Workers");
    expect(summary?.textContent).toContain("Waiting to start");
    expect(summary?.textContent).not.toContain("Performs a configured task.");

    await act(async () => button("Start run").click());
    act(() => button("Edit").click());
    act(() => button("Open run").click());
    act(() => button("View all runs").click());
    expect(props.onStart).toHaveBeenCalledWith(workflow, {});
    expect(props.onEdit).toHaveBeenCalledWith(workflow);
    expect(props.onOpenRun).toHaveBeenCalledWith(run);
    expect(props.onShowWorkflows).not.toHaveBeenCalled();
    expect(props.onShowRuns).toHaveBeenCalledOnce();
    expect(container?.textContent).not.toContain("View workflows");
    expect(container?.querySelector(".workflow-run-layout")).toBeNull();
  });

  it("navigates to the focused definitions collection from the overview", () => {
    const props = render({ workflows: [workflow, semanticWorkflow], runs: [] });
    act(() =>
      container
        ?.querySelector<HTMLButtonElement>(".agent-workflow-overview-card")
        ?.click(),
    );
    expect(props.onShowWorkflows).toHaveBeenCalledOnce();
  });

  it("opens required run inputs and reports start failures from the summary", async () => {
    const inputWorkflow = {
      ...workflow,
      inputs: [
        {
          id: "target",
          label: "Target",
          type: "text" as const,
          required: true,
        },
      ],
    };
    const props = render({ workflows: [inputWorkflow] });
    button("Start run").focus();
    act(() => button("Start run").click());
    const dialog = container!.querySelector('[role="dialog"]');
    expect(dialog?.textContent).toContain("Target");
    expect(dialog?.getAttribute("aria-modal")).toBe("true");
    expect(
      dialog?.parentElement?.classList.contains(
        "workflow-input-dialog-backdrop",
      ),
    ).toBe(true);
    const dialogInput = dialog?.querySelector("input")!;
    expect(document.activeElement).toBe(dialogInput);
    const dialogStart = [...dialog!.querySelectorAll("button")].find(
      (item) => item.textContent?.trim() === "Start run",
    )!;
    dialogStart.focus();
    act(() =>
      dialogStart.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Tab", bubbles: true }),
      ),
    );
    expect(document.activeElement).toBe(dialogInput);
    act(() => dialogStart.click());
    expect(dialog?.querySelector("input")?.getAttribute("aria-invalid")).toBe(
      "true",
    );
    expect(props.onStart).not.toHaveBeenCalled();
    act(() =>
      dialog?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
      ),
    );
    expect(container?.querySelector('[role="dialog"]')).toBeNull();
    expect(document.activeElement).toBe(button("Start run"));
    act(() => root?.unmount());
    container?.remove();

    const failingStart = vi.fn().mockRejectedValue(new Error("Unavailable"));
    render({ onStart: failingStart });
    await act(async () => button("Start run").click());
    expect(container?.querySelector('[role="alert"]')?.textContent).toContain(
      "Unavailable",
    );
  });

  it("retains form values for definite and unknown start outcomes, and submits Enter once", async () => {
    const inputWorkflow = {
      ...workflow,
      inputs: [
        {
          id: "target",
          label: "Target",
          type: "text" as const,
          required: true,
        },
      ],
    };
    const start = vi
      .fn()
      .mockResolvedValueOnce({
        status: "notAccepted",
        message: "Target is unavailable.",
      })
      .mockResolvedValueOnce({
        status: "unknown",
        message: "Connection lost.",
      });
    const props = render({
      workflows: [inputWorkflow],
      onStart: start,
      onShowRuns: vi.fn(),
    });
    act(() => button("Start run").click());
    const input = container!.querySelector<HTMLInputElement>(
      'input[name="target"]',
    )!;
    act(() => {
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )?.set?.call(input, "IMPORTANT RUN INPUT");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const form = container!.querySelector("form")!;
    await act(async () =>
      form.dispatchEvent(
        new Event("submit", { bubbles: true, cancelable: true }),
      ),
    );
    expect(start).toHaveBeenCalledWith(inputWorkflow, {
      target: "IMPORTANT RUN INPUT",
    });
    expect(input.value).toBe("IMPORTANT RUN INPUT");
    expect(container?.textContent).toContain("Target is unavailable.");

    await act(async () =>
      form.dispatchEvent(
        new Event("submit", { bubbles: true, cancelable: true }),
      ),
    );
    expect(start).toHaveBeenCalledTimes(2);
    expect(input.value).toBe("IMPORTANT RUN INPUT");
    expect(container?.textContent).toContain("Inspect runs");
    expect(
      form.querySelector<HTMLButtonElement>('button[type="submit"]')?.disabled,
    ).toBe(true);

    act(() => {
      button("Inspect runs").click();
      root?.render(
        createElement(AgentWorkflowHome, { ...props, view: "runs", runs: [] }),
      );
    });
    expect(props.onShowRuns).toHaveBeenCalledOnce();
    expect(start).toHaveBeenCalledTimes(2);
    expect(container?.querySelector('[role="dialog"]')).toBeNull();
    expect(container?.querySelector("h2")?.textContent).toBe("Runs");
    expect(container?.textContent).toContain("No runs yet");

    act(() =>
      root?.render(createElement(AgentWorkflowHome, { ...props, runs: [] })),
    );
    const reopenedDialog = container!.querySelector('[role="dialog"]')!;
    const reopenedInput = reopenedDialog.querySelector<HTMLInputElement>(
      'input[name="target"]',
    )!;
    expect(reopenedInput.value).toBe("IMPORTANT RUN INPUT");
    expect(reopenedDialog.textContent).toContain("Inspect runs");
    expect(
      reopenedDialog.querySelector<HTMLButtonElement>('button[type="submit"]')
        ?.disabled,
    ).toBe(true);
    expect(document.activeElement).toBe(reopenedInput);
    expect(start).toHaveBeenCalledTimes(2);

    act(() =>
      [...reopenedDialog.querySelectorAll("button")]
        .find((item) => item.textContent?.trim() === "Cancel")
        ?.click(),
    );
    expect(container?.querySelector('[role="dialog"]')).toBeNull();
    expect(document.activeElement).toBe(button("Start run"));
    expect(start).toHaveBeenCalledTimes(2);
    act(() => button("Start run").click());
    const freshDialog = container!.querySelector('[role="dialog"]')!;
    expect(
      freshDialog.querySelector<HTMLInputElement>('input[name="target"]')
        ?.value,
    ).toBe("");
    expect(freshDialog.textContent).not.toContain("Inspect runs");
  });

  it("does not resurrect an inspected input form in another workspace or revision", async () => {
    const inputWorkflow = {
      ...workflow,
      inputs: [
        {
          id: "target",
          label: "Target",
          type: "text" as const,
          required: false,
        },
      ],
    };
    const props = render({
      workflows: [inputWorkflow],
      workspaceId: "workspace-a",
      onStart: vi.fn().mockResolvedValue({
        status: "unknown",
        message: "Connection lost.",
      }),
    });
    act(() => button("Start run").click());
    const dialog = container!.querySelector('[role="dialog"]')!;
    await act(async () =>
      dialog.querySelector<HTMLButtonElement>('button[type="submit"]')?.click(),
    );
    act(() => {
      button("Inspect runs").click();
      root?.render(
        createElement(AgentWorkflowHome, { ...props, view: "runs", runs: [] }),
      );
    });
    act(() =>
      root?.render(
        createElement(AgentWorkflowHome, {
          ...props,
          workspaceId: "workspace-b",
          workflows: [{ ...inputWorkflow, revision: 2 }],
        }),
      ),
    );
    expect(container?.querySelector('[role="dialog"]')).toBeNull();
    expect(container?.textContent).not.toContain("Inspect runs");
    expect(document.activeElement).toBe(document.body);
  });

  it("keeps a zero-input unknown outcome locked until runs are inspected", async () => {
    const start = vi.fn().mockResolvedValue({
      status: "unknown" as const,
      message: "Connection lost.",
    });
    const onShowRuns = vi.fn();
    const props = render({
      onStart: start,
      onShowRuns,
      workspaceId: "workspace-a",
    });

    await act(async () => button("Start run").click());

    expect(start).toHaveBeenCalledOnce();
    expect(container?.querySelector('[role="alert"]')?.textContent).toContain(
      "Connection lost.",
    );
    expect(container?.textContent).toContain(
      "The start may have been accepted. Inspect runs before trying again.",
    );
    expect(button("Start run").disabled).toBe(true);
    expect(button("Inspect runs")).toBeDefined();

    act(() => button("Inspect runs").click());
    act(() => button("Start run").click());
    expect(onShowRuns).toHaveBeenCalledOnce();
    expect(start).toHaveBeenCalledOnce();

    act(() =>
      root?.render(
        createElement(AgentWorkflowHome, {
          ...props,
          workspaceId: "workspace-b",
        }),
      ),
    );
    expect(container?.querySelector('[role="alert"]')).toBeNull();
    expect(container?.textContent).not.toContain("Inspect runs");
    expect(button("Start run").disabled).toBe(false);
  });

  it("keeps every zero-input unknown workflow locked", async () => {
    const start = vi.fn().mockResolvedValue({
      status: "unknown" as const,
      message: "Connection lost.",
    });
    render({
      workflows: [workflow, semanticWorkflow],
      view: "workflows",
      onStart: start,
    });
    const startButtons = () =>
      [...container!.querySelectorAll<HTMLButtonElement>("button")].filter(
        (item) => item.textContent?.trim() === "Start run",
      );

    await act(async () => startButtons()[0].click());
    expect(startButtons()[0].disabled).toBe(true);
    expect(startButtons()[1].disabled).toBe(false);

    await act(async () => startButtons()[1].click());
    act(() => startButtons()[0].click());

    expect(start).toHaveBeenCalledTimes(2);
    expect(startButtons().every((item) => item.disabled)).toBe(true);
  });

  it("keeps ordinary zero-input successes retryable without uncertainty UI", async () => {
    const start = vi.fn().mockResolvedValue({
      status: "started" as const,
      id: run.id,
      run,
    });
    render({ onStart: start });

    await act(async () => button("Start run").click());

    expect(button("Start run").disabled).toBe(false);
    expect(container?.textContent).not.toContain("Inspect runs");
    expect(container?.querySelector('[role="alert"]')).toBeNull();

    await act(async () => button("Start run").click());
    expect(start).toHaveBeenCalledTimes(2);
  });

  it("keeps zero-input not-accepted outcomes retryable and scoped", async () => {
    const start = vi.fn().mockResolvedValue({
      status: "notAccepted" as const,
      message: "Workflow is unavailable.",
    });
    const props = render({ onStart: start, workspaceId: "workspace-a" });

    await act(async () => button("Start run").click());

    expect(container?.querySelector('[role="alert"]')?.textContent).toContain(
      "Workflow is unavailable.",
    );
    expect(button("Start run").disabled).toBe(false);
    expect(container?.textContent).not.toContain("Inspect runs");
    await act(async () => button("Start run").click());
    expect(start).toHaveBeenCalledTimes(2);

    act(() =>
      root?.render(
        createElement(AgentWorkflowHome, {
          ...props,
          workspaceId: "workspace-b",
        }),
      ),
    );
    expect(container?.querySelector('[role="alert"]')).toBeNull();

    act(() =>
      root?.render(
        createElement(AgentWorkflowHome, {
          ...props,
          workflows: [{ ...workflow, revision: 2 }],
        }),
      ),
    );
    expect(container?.querySelector('[role="alert"]')).toBeNull();
  });

  it("ignores zero-input unknown outcomes after workspace or revision changes", async () => {
    let resolveStart!: (outcome: any) => void;
    const start = vi.fn(
      () => new Promise<any>((resolve) => (resolveStart = resolve)),
    );
    const props = render({
      onStart: start,
      workspaceId: "workspace-a",
    });
    act(() => button("Start run").click());
    act(() =>
      root?.render(
        createElement(AgentWorkflowHome, {
          ...props,
          workspaceId: "workspace-b",
        }),
      ),
    );
    await act(async () => {
      resolveStart({ status: "unknown", message: "Connection lost." });
      await Promise.resolve();
    });
    expect(container?.textContent).not.toContain("Inspect runs");
    expect(button("Start run").disabled).toBe(false);

    await act(async () => root?.unmount());
    container?.remove();
    const revisionStart = vi.fn(
      () => new Promise<any>((resolve) => (resolveStart = resolve)),
    );
    const revisionProps = render({ onStart: revisionStart });
    act(() => button("Start run").click());
    act(() =>
      root?.render(
        createElement(AgentWorkflowHome, {
          ...revisionProps,
          workflows: [{ ...workflow, revision: 2 }],
        }),
      ),
    );
    await act(async () => {
      resolveStart({ status: "unknown", message: "Connection lost." });
      await Promise.resolve();
    });
    expect(container?.textContent).not.toContain("Inspect runs");
    expect(button("Start run").disabled).toBe(false);
  });

  it("single-flights repeated Enter submits and clicks while a start is pending", async () => {
    const inputWorkflow = {
      ...workflow,
      inputs: [
        {
          id: "target",
          label: "Target",
          type: "text" as const,
          required: true,
        },
      ],
    };
    let resolveStart!: (outcome: any) => void;
    const start = vi.fn(
      () => new Promise<any>((resolve) => (resolveStart = resolve)),
    );
    render({ workflows: [inputWorkflow], onStart: start });
    act(() => button("Start run").click());
    const input = container!.querySelector<HTMLInputElement>(
      'input[name="target"]',
    )!;
    const form = container!.querySelector("form")!;
    act(() => {
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )?.set?.call(input, "one run only");
      input.dispatchEvent(new Event("input", { bubbles: true }));
      form.dispatchEvent(
        new Event("submit", { bubbles: true, cancelable: true }),
      );
      form.dispatchEvent(
        new Event("submit", { bubbles: true, cancelable: true }),
      );
      form.querySelector<HTMLButtonElement>('button[type="submit"]')?.click();
    });
    expect(start).toHaveBeenCalledOnce();
    expect(
      form.querySelector<HTMLButtonElement>('button[type="submit"]')?.disabled,
    ).toBe(true);
    await act(async () => {
      resolveStart({ status: "notAccepted", message: "Try again." });
      await Promise.resolve();
    });
  });

  it("focuses a required input with selector-hostile schema IDs", async () => {
    const inputWorkflow = {
      ...workflow,
      inputs: [
        {
          id: 'topic"]',
          label: "Topic",
          type: "text" as const,
          required: true,
        },
      ],
    };
    render({ workflows: [inputWorkflow] });
    act(() => button("Start run").click());
    const input = [
      ...container!.querySelectorAll<HTMLInputElement>("input"),
    ].find((element) => element.name === 'topic"]')!;

    act(() =>
      container
        ?.querySelector<HTMLButtonElement>(
          '[role="dialog"] button[type="submit"]',
        )
        ?.click(),
    );
    await act(async () => Promise.resolve());
    expect(document.activeElement).toBe(input);
    expect(input.getAttribute("aria-invalid")).toBe("true");
  });

  it("does not apply a pending start outcome after its workspace changes", async () => {
    const inputWorkflow = {
      ...workflow,
      inputs: [
        {
          id: "target",
          label: "Target",
          type: "text" as const,
          required: true,
        },
      ],
    };
    let resolveStart!: (outcome: any) => void;
    const start = vi.fn(
      () => new Promise<any>((resolve) => (resolveStart = resolve)),
    );
    const props = render({
      workflows: [inputWorkflow],
      workspaceId: "workspace-a",
      onStart: start,
    });
    act(() => button("Start run").click());
    const input = container!.querySelector<HTMLInputElement>(
      'input[name="target"]',
    )!;
    act(() => {
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )?.set?.call(input, "keep me");
      input.dispatchEvent(new Event("input", { bubbles: true }));
      container!
        .querySelector("form")!
        .dispatchEvent(
          new Event("submit", { bubbles: true, cancelable: true }),
        );
      root?.render(
        createElement(AgentWorkflowHome, {
          ...props,
          workspaceId: "workspace-b",
        }),
      );
    });
    await act(async () => {
      resolveStart({ status: "started", id: run.id, run });
      await Promise.resolve();
    });
    expect(container?.querySelector('[role="dialog"]')).not.toBeNull();
    expect(input.value).toBe("keep me");
  });

  it("does not apply a pending start outcome after its workflow revision changes", async () => {
    const inputWorkflow = {
      ...workflow,
      inputs: [
        {
          id: "target",
          label: "Target",
          type: "text" as const,
          required: true,
        },
      ],
    };
    let resolveStart!: (outcome: any) => void;
    const start = vi.fn(
      () => new Promise<any>((resolve) => (resolveStart = resolve)),
    );
    const props = render({ workflows: [inputWorkflow], onStart: start });
    act(() => button("Start run").click());
    const input = container!.querySelector<HTMLInputElement>(
      'input[name="target"]',
    )!;
    act(() => {
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )?.set?.call(input, "keep me");
      input.dispatchEvent(new Event("input", { bubbles: true }));
      container!
        .querySelector("form")!
        .dispatchEvent(
          new Event("submit", { bubbles: true, cancelable: true }),
        );
      root?.render(
        createElement(AgentWorkflowHome, {
          ...props,
          workflows: [{ ...inputWorkflow, revision: 2 }],
        }),
      );
    });
    await act(async () => {
      resolveStart({ status: "started", id: run.id, run });
      await Promise.resolve();
    });
    expect(container?.querySelector('[role="dialog"]')).not.toBeNull();
    expect(input.value).toBe("keep me");
  });

  it("does not let a stale form response close a reopened dialog", async () => {
    const inputWorkflow = {
      ...workflow,
      inputs: [
        {
          id: "target",
          label: "Target",
          type: "text" as const,
          required: true,
        },
      ],
    };
    let resolveStart!: (outcome: any) => void;
    const start = vi.fn(
      () => new Promise<any>((resolve) => (resolveStart = resolve)),
    );
    const props = render({ workflows: [inputWorkflow], onStart: start });
    act(() => button("Start run").click());
    const firstInput = container!.querySelector<HTMLInputElement>(
      'input[name="target"]',
    )!;
    act(() => {
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )?.set?.call(firstInput, "old value");
      firstInput.dispatchEvent(new Event("input", { bubbles: true }));
      container!
        .querySelector("form")!
        .dispatchEvent(
          new Event("submit", { bubbles: true, cancelable: true }),
        );
    });
    await act(async () => root?.render(null));
    await act(async () =>
      root?.render(createElement(AgentWorkflowHome, props)),
    );
    act(() => button("Start run").click());
    const reopenedInput = container!.querySelector<HTMLInputElement>(
      'input[name="target"]',
    )!;
    await act(async () => {
      resolveStart({ status: "started", id: run.id, run });
      await Promise.resolve();
    });
    expect(container?.querySelector('[role="dialog"]')).not.toBeNull();
    expect(reopenedInput.value).toBe("");
  });

  it("keeps composition Enter out of the form submit path", () => {
    const inputWorkflow = {
      ...workflow,
      inputs: [
        {
          id: "target",
          label: "Target",
          type: "text" as const,
          required: true,
        },
      ],
    };
    const start = vi.fn();
    render({ workflows: [inputWorkflow], onStart: start });
    act(() => button("Start run").click());
    const input = container!.querySelector<HTMLInputElement>(
      'input[name="target"]',
    )!;
    act(() => {
      input.dispatchEvent(
        new CompositionEvent("compositionstart", { bubbles: true }),
      );
      input.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Enter",
          bubbles: true,
          cancelable: true,
        }),
      );
    });
    expect(start).not.toHaveBeenCalled();
  });

  it("shows semantic branch and loop routes without implying a linear execution path", () => {
    render({ workflows: [semanticWorkflow], runs: [] });
    const preview = container!.querySelector(".agent-workflow-flow-preview");
    expect(preview?.textContent).toContain("Loop · maximum 3 iterations");
    expect(preview?.textContent).toContain("Manages Implement, Ready?");
    expect(preview?.textContent).toContain(
      "Ship?: true (Ship) → End workflow: completed",
    );
    expect(preview?.textContent).toContain(
      "Ship?: false (Stop) → End workflow: stopped",
    );
    expect(
      preview?.querySelectorAll(".agent-workflow-role-preview > li"),
    ).toHaveLength(3);
  });

  it("makes recent runs visibly and accessibly identifiable", () => {
    const laterRun = {
      ...run,
      id: "00000000-0000-4000-8000-000000000002",
      updatedAtMs: 2_000,
    };
    const props = render({ runs: [run, laterRun] });
    const rows = container!.querySelectorAll(
      ".agent-workflow-activity-list li",
    );
    expect(rows).toHaveLength(2);
    expect(rows[0].textContent).toContain("ID 00000002");
    const labels = [
      ...container!.querySelectorAll<HTMLButtonElement>(
        ".agent-workflow-activity-list button",
      ),
    ].map((item) => item.getAttribute("aria-label"));
    expect(labels).toEqual(
      expect.arrayContaining([
        expect.stringContaining(run.id),
        expect.stringContaining(laterRun.id),
      ]),
    );
    act(() => rows[0].querySelector<HTMLButtonElement>("button")?.click());
    expect(props.onOpenRun).toHaveBeenCalledWith(laterRun);
  });

  it("keeps persisted legacy runs visible and openable from the canonical collection", () => {
    const legacyRun = {
      id: "00000000-0000-4000-8000-000000000099",
      name: workflow.name,
      workspaceId: "workspace",
      status: "needsAttention",
      templateSnapshot: { id: workflow.id },
      updatedAtMs: 3_000,
    } as any;
    const props = render({
      view: "runs",
      runs: [],
      legacyRuns: [legacyRun],
      onOpenLegacyRun: vi.fn(),
    });
    expect(container?.textContent).toContain("Legacy run");
    act(() => button("Open run").click());
    expect(props.onOpenLegacyRun).toHaveBeenCalledWith(legacyRun);
  });

  it("keeps an intentional empty activity state for one workflow", () => {
    render({ runs: [] });
    expect(container?.textContent).toContain("No activity yet");
    expect(container?.textContent).toContain("Start a run when it is ready.");
  });

  it("keeps collection destinations for empty and multiple workflow density states", () => {
    const empty = render({ workflows: [], runs: [] });
    expect(
      container?.querySelectorAll(".agent-workflow-overview-card"),
    ).toHaveLength(2);
    expect(container?.textContent).toContain("0 saved");
    act(() => root?.unmount());
    container?.remove();

    const secondWorkflow = {
      ...workflow,
      id: "00000000-0000-4000-8000-000000000717",
      name: "Review",
    };
    const multiple = render({ workflows: [workflow, secondWorkflow] });
    expect(
      container?.querySelectorAll(".agent-workflow-overview-card"),
    ).toHaveLength(2);
    expect(container?.textContent).toContain("2 saved");
    expect(multiple.onShowWorkflows).not.toHaveBeenCalled();
    expect(empty.onShowRuns).not.toHaveBeenCalled();
  });

  it("uses the compact summary in the focused single-workflow collection", async () => {
    const props = render({ view: "workflows" });
    expect(container?.querySelector("h2")?.textContent).toBe("Workflows");
    expect(container?.textContent).toContain(
      "1 saved workflow in this collection.",
    );
    expect(container?.querySelector(".agent-workflow-summary")).not.toBeNull();
    expect(container?.querySelector(".workflow-template-card")).toBeNull();
    expect(container?.textContent).toContain("Workflow structure");
    expect(container?.textContent).not.toContain("Worker: 2");
    act(() => button("New workflow").click());
    act(() => button("Edit").click());
    await act(async () => button("Start run").click());
    act(() => button("Back to overview").click());
    expect(props.onCreate).toHaveBeenCalledOnce();
    expect(props.onEdit).toHaveBeenCalledWith(workflow);
    expect(props.onStart).toHaveBeenCalledWith(workflow, {});
    expect(props.onBack).toHaveBeenCalledOnce();
  });

  it("keeps the verbose cards for a focused multi-workflow collection", () => {
    render({ view: "workflows", workflows: [workflow, semanticWorkflow] });
    expect(container?.querySelector(".agent-workflow-summary")).toBeNull();
    expect(container?.querySelectorAll(".workflow-template-card")).toHaveLength(
      2,
    );
    expect(container?.textContent).toContain("Worker: 2");
  });

  it("keeps Open run in the focused Runs view and can return to the overview", () => {
    const props = render({ view: "runs" });
    expect(container?.querySelector("h2")?.textContent).toBe("Runs");
    expect(container?.textContent).not.toContain("Worker: 2");
    act(() => button("Open run").click());
    act(() => button("Back to overview").click());
    expect(props.onOpenRun).toHaveBeenCalledWith(run);
    expect(props.onBack).toHaveBeenCalledOnce();
  });

  it("uses focused empty states without duplicate creation actions", () => {
    render({ view: "workflows", workflows: [], runs: [] });
    expect(container?.textContent).toContain("No workflows yet");
    expect(
      [...container!.querySelectorAll("button")].filter(
        (item) => item.textContent?.trim() === "New workflow",
      ),
    ).toHaveLength(1);
  });
});
