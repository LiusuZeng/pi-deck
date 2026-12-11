/** @vitest-environment jsdom */
import { act, createElement, useCallback, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  AgentWorkflowBuilder,
  type AgentWorkflowBuilderDraft,
} from "./AgentWorkflowBuilder.js";
import { WorkflowConfirmationDialog } from "./WorkflowConfirmationDialog.js";
import {
  addRole,
  defaultAgentWorkflowDefinition,
  definitionJson,
  setOrchestratorMode,
  validateBuildDraft,
  validateJsonDraft,
} from "../../workflows/agentWorkflowDefinition.js";

const uuid =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

describe("AgentWorkflowBuilder UUID identities", () => {
  let root: Root | undefined;
  let container: HTMLDivElement | undefined;
  afterEach(() => {
    act(() => root?.unmount());
    container?.remove();
  });
  const render = (onSave = vi.fn(), options = {}) => {
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    act(() =>
      root?.render(
        createElement(AgentWorkflowBuilder, {
          onSave,
          onCancel: () => undefined,
          ...options,
        }),
      ),
    );
    return onSave;
  };
  const click = (text: string) =>
    act(() =>
      [...document.querySelectorAll("button")]
        .find((button) => button.textContent === text)
        ?.dispatchEvent(new MouseEvent("click", { bubbles: true })),
    );
  const setValue = (
    element: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement,
    value: string,
  ) =>
    act(() => {
      const prototype =
        element instanceof HTMLSelectElement
          ? HTMLSelectElement.prototype
          : element instanceof HTMLTextAreaElement
            ? HTMLTextAreaElement.prototype
            : HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(prototype, "value")!.set!.call(
        element,
        value,
      );
      element.dispatchEvent(new Event("input", { bubbles: true }));
      element.dispatchEvent(new Event("change", { bubbles: true }));
    });
  const select = (label: string, value: string) =>
    setValue(
      container!.querySelector<HTMLSelectElement>(`[aria-label="${label}"]`)!,
      value,
    );
  const orchestrationDefinition = (mode: "fanout" | "loop") => {
    const definition = addRole(
      defaultAgentWorkflowDefinition(),
      "orchestrator",
    ).definition;
    const replacedEntry = definition.entryNodeId;
    const orchestrator = definition.nodes.find(
      (node) => node.role === "orchestrator",
    )!;
    const withOrchestratorEntry = {
      ...definition,
      entryNodeId: orchestrator.id,
      nodes: definition.nodes.filter((node) => node.id !== replacedEntry),
    };
    return mode === "loop"
      ? setOrchestratorMode(withOrchestratorEntry, orchestrator.id, mode)
      : withOrchestratorEntry;
  };
  const orchestrationLimit = (label: string) =>
    [...container!.querySelectorAll("label > span")]
      .find((element) => element.textContent === label)
      ?.parentElement?.querySelector<HTMLInputElement>("input")!;

  it("keeps workflow and selected-step edits made in one React batch", async () => {
    const onSave = render();
    const inputs = container!.querySelectorAll<HTMLInputElement>("input");
    const workflowName = inputs[0]!;
    const stepName = inputs[1]!;
    const setValue = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )!.set!;

    act(() => {
      setValue.call(workflowName, "Release checklist");
      workflowName.dispatchEvent(new Event("input", { bubbles: true }));
      setValue.call(stepName, "Implement fix");
      stepName.dispatchEvent(new Event("input", { bubbles: true }));
    });

    expect(workflowName.value).toBe("Release checklist");
    expect(stepName.value).toBe("Implement fix");
    await act(async () => click("Save workflow"));
    expect(onSave).toHaveBeenCalledWith(
      expect.objectContaining({
        name: "Release checklist",
        nodes: [expect.objectContaining({ name: "Implement fix" })],
      }),
      null,
      expect.objectContaining({ revision: expect.any(Number) }),
    );
  });

  it("creates a schema-valid default document with UUID workflow and node IDs", () => {
    const definition = defaultAgentWorkflowDefinition();
    expect(definition.id).toMatch(uuid);
    expect(definition.entryNodeId).toMatch(uuid);
    expect(definition.nodes[0]?.id).toBe(definition.entryNodeId);
    expect(
      validateJsonDraft(JSON.stringify(definition)).definition,
    ).toBeDefined();
  });

  it("does not offer unsupported timeout seconds and rejects imported limits", () => {
    render();
    expect(container!.textContent).not.toContain("Timeout seconds");
    expect(container!.textContent).toContain("Max attempts");

    const definition = defaultAgentWorkflowDefinition();
    definition.nodes[0] = {
      ...definition.nodes[0]!,
      execution: { timeoutSeconds: 60 },
    } as never;
    expect(validateJsonDraft(JSON.stringify(definition))).toMatchObject({
      error:
        "/nodes/0/execution/timeoutSeconds: Timeout seconds is not supported. Remove timeoutSeconds before saving or importing this workflow.",
    });
  });

  it("generates UUID node IDs for added roles and their references", () => {
    const withOrchestrator = addRole(
      defaultAgentWorkflowDefinition(),
      "orchestrator",
    ).definition;
    const orchestrator = withOrchestrator.nodes.find(
      (node) => node.role === "orchestrator",
    )!;
    const worker = withOrchestrator.nodes.find(
      (node) => node.managedBy === orchestrator.id,
    )!;
    expect(orchestrator.id).toMatch(uuid);
    expect(worker.id).toMatch(uuid);
    expect(worker.managedBy).toBe(orchestrator.id);
    expect(orchestrator.config.agents).toEqual([worker.id]);

    const loop = setOrchestratorMode(withOrchestrator, orchestrator.id, "loop");
    const decider = loop.nodes.find((node) => node.role === "decider")!;
    expect(decider.id).toMatch(uuid);
    expect(decider.managedBy).toBe(orchestrator.id);
  });

  it("puts dirty confirmation in a body modal with safe focus and inert background", () => {
    render();
    const preexistingInert = document.createElement("div");
    preexistingInert.setAttribute("inert", "");
    document.body.append(preexistingInert);
    const name = container!.querySelectorAll<HTMLInputElement>("input")[0]!;
    setValue(name, "Dirty workflow");
    const cancel = [...container!.querySelectorAll("button")].find(
      (button) => button.textContent === "Cancel",
    )!;
    act(() => cancel.click());
    const dialog = document.querySelector<HTMLDialogElement>(
      '[role="alertdialog"]',
    )!;
    const keep = dialog.querySelector<HTMLButtonElement>(
      "[data-workflow-confirmation-default]",
    )!;
    expect(dialog.parentElement).toBe(document.body);
    expect(dialog.getAttribute("aria-modal")).toBe("true");
    expect(container!.hasAttribute("inert")).toBe(true);
    expect(document.activeElement).toBe(keep);

    act(() =>
      keep.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Tab",
          shiftKey: true,
          bubbles: true,
          cancelable: true,
        }),
      ),
    );
    expect(document.activeElement).toBe(
      Array.from(dialog.querySelectorAll<HTMLElement>("button")).at(-1),
    );
    click("Keep editing");
    expect(document.querySelector('[role="alertdialog"]')).toBeNull();
    expect(container!.hasAttribute("inert")).toBe(false);
    // This inert attribute belonged to the page before the dialog opened;
    // releasing the modal must not remove another owner's state.
    expect(preexistingInert.hasAttribute("inert")).toBe(true);
    preexistingInert.remove();
    expect(document.activeElement).toBe(cancel);
  });

  it("falls back to body focus when a confirmation opener is unmounted", () => {
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    const opener = document.createElement("button");
    opener.textContent = "Removed opener";
    document.body.append(opener);
    act(() =>
      root?.render(
        createElement(
          WorkflowConfirmationDialog,
          {
            title: "Detached opener",
            description: "The opener is gone.",
            opener,
            onCancel: () => undefined,
          },
          createElement(
            "button",
            { "data-workflow-confirmation-default": true },
            "Keep editing",
          ),
        ),
      ),
    );
    opener.focus();
    opener.remove();
    act(() => root?.render(null));
    expect(document.activeElement).toBe(document.body);
  });

  it("keeps overlapping confirmation ownership inert and ARIA references unique", () => {
    const renderDialogs = (first: boolean, second: boolean) =>
      act(() =>
        root?.render(
          createElement(
            "div",
            undefined,
            first
              ? createElement(
                  WorkflowConfirmationDialog,
                  {
                    title: "First decision",
                    description: "First description",
                    opener: null,
                    onCancel: () => undefined,
                  },
                  createElement(
                    "button",
                    { "data-workflow-confirmation-default": true },
                    "Keep first",
                  ),
                )
              : null,
            second
              ? createElement(
                  WorkflowConfirmationDialog,
                  {
                    title: "Second decision",
                    description: "Second description",
                    opener: null,
                    onCancel: () => undefined,
                  },
                  createElement(
                    "button",
                    { "data-workflow-confirmation-default": true },
                    "Keep second",
                  ),
                )
              : null,
          ),
        ),
      );
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    renderDialogs(true, true);

    const dialogs = Array.from(
      document.querySelectorAll<HTMLDialogElement>("[role=alertdialog]"),
    );
    expect(dialogs).toHaveLength(2);
    const titleIds = dialogs.map((dialog) =>
      dialog.getAttribute("aria-labelledby"),
    );
    const descriptionIds = dialogs.map((dialog) =>
      dialog.getAttribute("aria-describedby"),
    );
    expect(new Set(titleIds).size).toBe(2);
    expect(new Set(descriptionIds).size).toBe(2);
    for (const dialog of dialogs) {
      expect(
        document.getElementById(dialog.getAttribute("aria-labelledby")!),
      ).toBe(dialog.querySelector("h3"));
      expect(
        document.getElementById(dialog.getAttribute("aria-describedby")!),
      ).toBe(dialog.querySelector("div"));
    }
    expect(container.hasAttribute("inert")).toBe(true);

    // A stale first decision may unmount while its replacement is open. Its
    // cleanup must not reopen the background or steal focus from the second.
    renderDialogs(false, true);
    const remaining =
      document.querySelector<HTMLDialogElement>("[role=alertdialog]")!;
    expect(container.hasAttribute("inert")).toBe(true);
    expect(document.activeElement).toBe(
      remaining.querySelector("[data-workflow-confirmation-default]"),
    );
    renderDialogs(false, false);
    expect(container.hasAttribute("inert")).toBe(false);
  });

  it("holds Loop mode and its authored decider unchanged until Fan-out is confirmed", () => {
    let retained: AgentWorkflowBuilderDraft | undefined;
    const withOrchestrator = addRole(
      defaultAgentWorkflowDefinition(),
      "orchestrator",
    ).definition;
    const orchestrator = withOrchestrator.nodes.find(
      (node) => node.role === "orchestrator",
    )!;
    const loop = setOrchestratorMode(withOrchestrator, orchestrator.id, "loop");
    const decider = loop.nodes.find((node) => node.role === "decider")!;
    const authoredLoop = {
      ...loop,
      nodes: loop.nodes.map((node) =>
        node.id === decider.id && node.role === "decider"
          ? { ...node, name: "Authored completion decision" }
          : node,
      ),
    } as typeof loop;
    render(vi.fn(), {
      initialDefinition: authoredLoop,
      onDraftChange: (draft: AgentWorkflowBuilderDraft) => {
        retained = draft;
      },
    });
    const card = container!.querySelector<HTMLButtonElement>(
      `[data-workflow-node-id="${orchestrator.id}"]`,
    )!;
    act(() => card.click());
    const mode = [...container!.querySelectorAll("label")]
      .find((label) => label.textContent?.includes("Mode"))!
      .querySelector<HTMLSelectElement>("select")!;
    setValue(mode, "fanout");

    const dialog = document.querySelector<HTMLElement>('[role="alertdialog"]')!;
    expect(dialog.textContent).toContain("Authored completion decision");
    expect(mode.value).toBe("loop");
    expect(
      retained!.definition.nodes.some((node) => node.id === decider.id),
    ).toBe(true);

    act(() =>
      dialog.dispatchEvent(
        new Event("cancel", { bubbles: true, cancelable: true }),
      ),
    );
    expect(document.querySelector('[role="alertdialog"]')).toBeNull();
    expect(mode.value).toBe("loop");
    expect(
      retained!.definition.nodes.some((node) => node.id === decider.id),
    ).toBe(true);

    setValue(mode, "fanout");
    click("Switch to Fan-out");
    expect(
      retained!.definition.nodes.some((node) => node.id === decider.id),
    ).toBe(false);
    expect(validateBuildDraft(retained!.definition).repairable).toBe(true);
  });

  it("invalidates a stale Loop confirmation after its draft revision or target changes", () => {
    let retained: AgentWorkflowBuilderDraft | undefined;
    const withOrchestrator = addRole(
      defaultAgentWorkflowDefinition(),
      "orchestrator",
    ).definition;
    const orchestrator = withOrchestrator.nodes.find(
      (node) => node.role === "orchestrator",
    )!;
    const loop = setOrchestratorMode(withOrchestrator, orchestrator.id, "loop");
    const decider = loop.nodes.find((node) => node.role === "decider")!;
    render(vi.fn(), {
      initialDefinition: loop,
      workspaceChoices: [{ id: "workspace-b", name: "Beta" }],
      onDraftChange: (draft: AgentWorkflowBuilderDraft) => {
        retained = draft;
      },
    });
    const card = container!.querySelector<HTMLButtonElement>(
      `[data-workflow-node-id="${orchestrator.id}"]`,
    )!;
    act(() => card.click());
    const mode = [...container!.querySelectorAll("label")]
      .find((label) => label.textContent?.includes("Mode"))!
      .querySelector<HTMLSelectElement>("select")!;
    setValue(mode, "fanout");
    expect(document.querySelector('[role="alertdialog"]')).not.toBeNull();

    // A programmatic state replacement models navigation/draft restoration
    // racing this confirmation: neither a new scope/revision nor an edited
    // node may receive the captured decider deletion.
    setValue(
      container!.querySelector<HTMLSelectElement>(
        '[aria-label="Workflow scope"]',
      )!,
      "workspace-b",
    );
    setValue(
      container!.querySelector<HTMLInputElement>("label.workflow-field input")!,
      "Revised while confirmation was open",
    );
    click("Switch to Fan-out");

    expect(document.querySelector('[role="alertdialog"]')).toBeNull();
    expect(retained!.scopeWorkspaceId).toBe("workspace-b");
    expect(retained!.definition.name).toBe(
      "Revised while confirmation was open",
    );
    expect(
      retained!.definition.nodes.some((node) => node.id === decider.id),
    ).toBe(true);
  });

  it("lists active workspace scopes, excludes archived choices supplied by App, and saves the selected ID", async () => {
    const onSave = render();
    act(() =>
      root?.render(
        createElement(AgentWorkflowBuilder, {
          workspaceChoices: [
            { id: "workspace-a", name: "Alpha" },
            { id: "workspace-b", name: "Beta" },
          ],
          onSave,
          onCancel: () => undefined,
        }),
      ),
    );
    const scope = container!.querySelector<HTMLSelectElement>(
      '[aria-label="Workflow scope"]',
    )!;
    expect([...scope.options].map((option) => option.textContent)).toEqual([
      "All workspaces (global)",
      "Alpha",
      "Beta",
    ]);
    expect([...scope.options].map((option) => option.value)).not.toContain(
      "archived-workspace",
    );
    act(() => {
      scope.value = "workspace-b";
      scope.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await act(async () => click("Save workflow"));
    expect(onSave.mock.calls[0]?.[1]).toBe("workspace-b");
  });

  it("defaults to global scope and retains an unavailable saved scope when editing", async () => {
    const globalSave = render();
    await act(async () => click("Save workflow"));
    expect(globalSave.mock.calls[0]?.[1]).toBeNull();

    act(() =>
      root?.render(
        createElement(AgentWorkflowBuilder, {
          key: "saved-scope",
          initialDefinition: defaultAgentWorkflowDefinition(),
          initialScopeWorkspaceId: "saved-workspace",
          workspaceChoices: [{ id: "workspace-a", name: "Alpha" }],
          onSave: vi.fn(),
          onCancel: () => undefined,
        }),
      ),
    );
    const scope = container!.querySelector<HTMLSelectElement>(
      '[aria-label="Workflow scope"]',
    )!;
    expect(scope.value).toBe("saved-workspace");
    expect(scope.selectedOptions[0]?.disabled).toBe(true);
    expect(scope.selectedOptions[0]?.textContent).toContain("Saved workspace");
  });

  it("traps and restores focus for the compact inspector dialog", () => {
    const originalMatchMedia = window.matchMedia;
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      value: () => ({
        matches: true,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
      }),
    });
    try {
      render();
      const card = container!.querySelector<HTMLButtonElement>(
        ".agent-workflow-step-card",
      )!;
      act(() => card.click());

      const dialog = container!.querySelector<HTMLElement>('[role="dialog"]')!;
      const close = dialog.querySelector<HTMLButtonElement>(
        ".agent-workflow-inspector-close",
      )!;
      const focusable = Array.from(
        dialog.querySelectorAll<HTMLElement>(
          'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), summary, [tabindex]:not([tabindex="-1"])',
        ),
      ).filter((element) => {
        const closedDetails = element.closest("details:not([open])");
        return (
          !closedDetails || element === closedDetails.querySelector("summary")
        );
      });
      const last = focusable.at(-1)!;

      expect(dialog.getAttribute("aria-modal")).toBe("true");
      expect(dialog.getAttribute("aria-labelledby")).toBeTruthy();
      expect(document.activeElement).toBe(close);

      act(() =>
        close.dispatchEvent(
          new KeyboardEvent("keydown", {
            key: "Tab",
            shiftKey: true,
            bubbles: true,
            cancelable: true,
          }),
        ),
      );
      expect(document.activeElement).toBe(last);

      act(() =>
        last.dispatchEvent(
          new KeyboardEvent("keydown", {
            key: "Tab",
            bubbles: true,
            cancelable: true,
          }),
        ),
      );
      expect(document.activeElement).toBe(close);

      act(() =>
        close.dispatchEvent(
          new KeyboardEvent("keydown", {
            key: "Escape",
            bubbles: true,
            cancelable: true,
          }),
        ),
      );
      expect(container!.querySelector('[role="dialog"]')).toBeNull();
      expect(document.activeElement).toBe(card);
    } finally {
      Object.defineProperty(window, "matchMedia", {
        configurable: true,
        value: originalMatchMedia,
      });
    }
  });

  it("keeps portalled model controls in the compact inspector focus boundary", () => {
    const originalMatchMedia = window.matchMedia;
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      value: () => ({
        matches: true,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
      }),
    });
    try {
      render(vi.fn(), {
        modelChoices: [
          {
            provider: "fixture-provider",
            id: "fixture-model",
            label: "Fixture model",
          },
        ],
      });
      const card = container!.querySelector<HTMLButtonElement>(
        ".agent-workflow-step-card",
      )!;
      act(() => card.click());
      const dialog = container!.querySelector<HTMLElement>('[role="dialog"]')!;
      const advanced = dialog.querySelector<HTMLDetailsElement>(
        ".agent-workflow-inspector-section",
      )!;
      act(() => {
        advanced.open = true;
      });
      const configuration = dialog.querySelector<HTMLButtonElement>(
        ".pi-configuration-trigger",
      )!;
      act(() => configuration.click());
      const modelTrigger = document.querySelector<HTMLButtonElement>(
        ".pi-configuration-option.model",
      )!;
      act(() => modelTrigger.click());

      const selector =
        'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), summary, [tabindex]:not([tabindex="-1"])';
      const dialogControls = Array.from(
        dialog.querySelectorAll<HTMLElement>(selector),
      );
      const portal = document.querySelector<HTMLElement>(
        `[data-pi-focus-boundary-owner="${dialog.id}"]`,
      )!;
      const portalControls = Array.from(
        portal.querySelectorAll<HTMLElement>(selector),
      );
      const firstPortal = portalControls[0]!;
      const lastPortal = portalControls.at(-1)!;

      lastPortal.focus();
      act(() =>
        lastPortal.dispatchEvent(
          new KeyboardEvent("keydown", {
            key: "Tab",
            bubbles: true,
            cancelable: true,
          }),
        ),
      );
      expect(document.activeElement).toBe(dialogControls[0]);

      firstPortal.focus();
      act(() =>
        firstPortal.dispatchEvent(
          new KeyboardEvent("keydown", {
            key: "Tab",
            shiftKey: true,
            bubbles: true,
            cancelable: true,
          }),
        ),
      );
      expect(document.activeElement).toBe(dialogControls.at(-1));

      const submenuChoice = document.querySelector<HTMLButtonElement>(
        ".pi-model-submenu .model-choice",
      )!;
      submenuChoice.focus();
      act(() =>
        submenuChoice.dispatchEvent(
          new KeyboardEvent("keydown", {
            key: "Escape",
            bubbles: true,
            cancelable: true,
          }),
        ),
      );
      expect(container!.querySelector('[role="dialog"]')).toBe(dialog);
      expect(document.activeElement).toBe(modelTrigger);

      act(() =>
        modelTrigger.dispatchEvent(
          new KeyboardEvent("keydown", {
            key: "Escape",
            bubbles: true,
            cancelable: true,
          }),
        ),
      );
      expect(container!.querySelector('[role="dialog"]')).toBe(dialog);
      expect(document.activeElement).toBe(configuration);

      act(() =>
        configuration.dispatchEvent(
          new KeyboardEvent("keydown", {
            key: "Escape",
            bubbles: true,
            cancelable: true,
          }),
        ),
      );
      expect(container!.querySelector('[role="dialog"]')).toBeNull();
      expect(document.activeElement).toBe(card);
    } finally {
      Object.defineProperty(window, "matchMedia", {
        configurable: true,
        value: originalMatchMedia,
      });
    }
  });

  it("restores focus when a compact inspector becomes desktop layout", () => {
    const originalMatchMedia = window.matchMedia;
    let listener: (() => void) | undefined;
    const media = {
      matches: true,
      addEventListener: (_event: string, next: () => void) => {
        listener = next;
      },
      removeEventListener: () => undefined,
    };
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      value: () => media,
    });
    try {
      render();
      const card = container!.querySelector<HTMLButtonElement>(
        ".agent-workflow-step-card",
      )!;
      const close = container!.querySelector<HTMLButtonElement>(
        ".agent-workflow-inspector-close",
      )!;
      act(() => card.click());
      expect(document.activeElement).toBe(close);

      media.matches = false;
      act(() => listener?.());

      expect(document.activeElement).toBe(card);
      expect(
        container!
          .querySelector(".agent-workflow-inspector")
          ?.getAttribute("role"),
      ).not.toBe("dialog");
    } finally {
      Object.defineProperty(window, "matchMedia", {
        configurable: true,
        value: originalMatchMedia,
      });
    }
  });

  it("keeps the desktop inspector non-modal", () => {
    render();
    const inspector = container!.querySelector<HTMLElement>(
      ".agent-workflow-inspector",
    )!;
    const close = inspector.querySelector<HTMLButtonElement>(
      ".agent-workflow-inspector-close",
    )!;

    expect(inspector.getAttribute("role")).toBeNull();
    expect(inspector.getAttribute("aria-modal")).toBeNull();
    expect(inspector.getAttribute("aria-label")).toBe("Focused role inspector");
    expect(document.activeElement).not.toBe(close);
  });

  it.each([
    ["Maximum concurrency", "fanout"],
    ["Maximum iterations", "loop"],
  ] as const)(
    "keeps invalid %s edits in Build without saving",
    async (label, mode) => {
      const onSave = render(vi.fn(), {
        initialDefinition: orchestrationDefinition(mode),
      });
      const limit = orchestrationLimit(label);
      expect(limit).toBeTruthy();

      for (const value of ["", "0", "1.5"]) {
        setValue(limit, value);
        expect(limit.value).toBe(value);
        await act(async () => click("Save workflow"));
        expect(onSave).not.toHaveBeenCalled();
        expect(
          [...container!.querySelectorAll('[role="tab"]')]
            .find((tab) => tab.textContent === "BUILD")
            ?.getAttribute("aria-selected"),
        ).toBe("true");
        expect(
          container!.querySelector('[role="alert"]')?.textContent,
        ).toBeTruthy();
      }

      setValue(limit, "12");
      expect(limit.value).toBe("12");
      await act(async () => click("Save workflow"));
      expect(onSave).toHaveBeenCalledWith(
        expect.objectContaining({
          nodes: expect.arrayContaining([
            expect.objectContaining({
              config: expect.objectContaining({
                [mode === "loop" ? "maxIterations" : "maxConcurrency"]: 12,
              }),
            }),
          ]),
        }),
        null,
        expect.anything(),
      );
    },
  );

  it.each(["GRAPH", "JSON"] as const)(
    "returns an invalid Build numeric save from %s to Build",
    async (tab) => {
      const onSave = render(vi.fn(), {
        initialDefinition: orchestrationDefinition("fanout"),
      });
      const limit = orchestrationLimit("Maximum concurrency");
      setValue(limit, "0");
      click(tab);
      expect(
        [...container!.querySelectorAll('[role="tab"]')]
          .find((item) => item.textContent === tab)
          ?.getAttribute("aria-selected"),
      ).toBe("true");

      await act(async () => click("Save workflow"));

      expect(onSave).not.toHaveBeenCalled();
      expect(
        [...container!.querySelectorAll('[role="tab"]')]
          .find((item) => item.textContent === "BUILD")
          ?.getAttribute("aria-selected"),
      ).toBe("true");
    },
  );

  it("retains an invalid Build numeric edit and Build view across a navigation remount", async () => {
    let retained: AgentWorkflowBuilderDraft | undefined;
    const onSave = render(vi.fn(), {
      initialDefinition: orchestrationDefinition("fanout"),
      onDraftChange: (draft: AgentWorkflowBuilderDraft) => {
        retained = draft;
      },
    });
    const limit = orchestrationLimit("Maximum concurrency");
    setValue(limit, "0");
    click("GRAPH");
    await act(async () => click("Save workflow"));

    expect(onSave).not.toHaveBeenCalled();
    expect(retained).toEqual(
      expect.objectContaining({
        view: "build",
        definition: expect.objectContaining({
          nodes: expect.arrayContaining([
            expect.objectContaining({
              config: expect.objectContaining({ maxConcurrency: 0 }),
            }),
          ]),
        }),
      }),
    );

    act(() =>
      root?.render(
        createElement(AgentWorkflowBuilder, {
          key: "invalid-numeric-remount",
          initialDraft: retained!,
          onSave: vi.fn(),
          onCancel: () => undefined,
        }),
      ),
    );
    expect(orchestrationLimit("Maximum concurrency").value).toBe("0");
    expect(
      [...container!.querySelectorAll('[role="tab"]')]
        .find((item) => item.textContent === "BUILD")
        ?.getAttribute("aria-selected"),
    ).toBe("true");
  });

  it("keeps incomplete conditional routes repairable while strict validation blocks saving", () => {
    const definition = addRole(
      defaultAgentWorkflowDefinition(),
      "decider",
    ).definition;
    expect(validateBuildDraft(definition)).toMatchObject({ repairable: true });
    expect(validateJsonDraft(definitionJson(definition))).toMatchObject({
      error: expect.stringContaining("Missing conditional route"),
    });
  });

  it("keeps input bindings editable while an unrelated incomplete decision blocks strict saving", async () => {
    const definition = addRole(
      defaultAgentWorkflowDefinition(),
      "worker",
    ).definition;
    const [a, b] = definition.nodes;
    definition.nodes = [
      { ...a!, name: "A" },
      { ...b!, name: "B" },
    ];
    definition.relationships = [
      {
        id: crypto.randomUUID(),
        from: a!.id,
        to: { nodeId: b!.id },
      },
    ];
    expect(validateJsonDraft(definitionJson(definition)).definition).toEqual(
      definition,
    );

    const onSave = render(vi.fn(), { initialDefinition: definition });
    click("+ Add step");
    click("Add decisionDecision");

    const card = (name: string) =>
      [
        ...container!.querySelectorAll<HTMLButtonElement>(
          ".agent-workflow-step-card",
        ),
      ].find(
        (element) => element.querySelector("strong")?.textContent === name,
      )!;
    act(() => card("B").click());
    const input = container!.querySelector<HTMLInputElement>(
      '[aria-label="Use A final output as input"]',
    )!;
    expect(input).not.toBeNull();
    act(() => input.click());
    expect(input.checked).toBe(true);
    act(() => input.click());
    expect(input.checked).toBe(false);

    await act(async () => click("Save workflow"));
    expect(onSave).not.toHaveBeenCalled();

    click("BUILD");
    act(() => card("New decision").click());
    select("True destination", "end:completed");
    select("False destination", "end:rejected");
    act(() => card("B").click());
    select(
      "Choose the next workflow step",
      card("New decision").dataset.workflowNodeId!,
    );

    await act(async () => click("Save workflow"));
    expect(onSave).toHaveBeenCalledOnce();
  });

  it("generates a UUID relationship ID when a route is added", async () => {
    const onSave = render();
    click("+ Add step");
    click("Add agent taskAgent task");
    act(() =>
      container!
        .querySelector<HTMLButtonElement>(".agent-workflow-step-card")
        ?.click(),
    );
    const destination = container!.querySelector<HTMLSelectElement>(
      '[aria-label="Choose the next workflow step"]',
    )!;
    const target = [...destination.options].find((option) =>
      uuid.test(option.value),
    )?.value;
    expect(target).toMatch(uuid);
    act(() => {
      destination.value = target!;
      destination.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await act(async () => click("Save workflow"));
    const saved = onSave.mock.calls[0]?.[0];
    expect(saved.relationships).toEqual([
      expect.objectContaining({ id: expect.stringMatching(uuid) }),
    ]);
    expect(validateJsonDraft(JSON.stringify(saved)).definition).toBeDefined();
  });

  it("connects a decision entry-first and names its missing outcome guidance", async () => {
    const onSave = render();
    click("+ Add step");
    click("Add decisionDecision");
    expect(container!.textContent).toContain(
      "Decision “New decision” needs a True destination.",
    );

    act(() =>
      container!
        .querySelectorAll<HTMLButtonElement>(".agent-workflow-step-card")[0]!
        .click(),
    );
    const next = container!.querySelector<HTMLSelectElement>(
      '[aria-label="Choose the next workflow step"]',
    )!;
    const decision = [...next.options].find(
      (option) => option.textContent === "New decision",
    )!;
    setValue(next, decision.value);

    act(() =>
      container!
        .querySelectorAll<HTMLButtonElement>(".agent-workflow-step-card")[1]!
        .click(),
    );
    expect(
      [
        ...container!.querySelector<HTMLSelectElement>(
          "[aria-label='True destination']",
        )!.options,
      ].map((option) => option.value),
    ).toContain("end:completed");
    select("True destination", "end:completed");
    select("True destination", "end:stopped");
    select("True destination", "");
    expect(container!.textContent).toContain(
      "Decision “New decision” needs a True destination.",
    );
    select("True destination", "end:completed");
    select("False destination", "end:rejected");

    await act(async () => click("Save workflow"));
    expect(onSave).toHaveBeenCalledOnce();
    expect(
      validateJsonDraft(JSON.stringify(onSave.mock.calls[0]![0])),
    ).toMatchObject({
      definition: expect.anything(),
    });
  });

  it("connects branch-first decisions, approval checkpoints, and choices", async () => {
    const onSave = render();
    click("+ Add step");
    click("Add decisionDecision");
    select("True destination", "end:completed");
    select("False destination", "end:rejected");
    act(() =>
      container!
        .querySelectorAll<HTMLButtonElement>(".agent-workflow-step-card")[0]!
        .click(),
    );
    const next = container!.querySelector<HTMLSelectElement>(
      '[aria-label="Choose the next workflow step"]',
    )!;
    setValue(
      next,
      [...next.options].find((option) => option.textContent === "New decision")!
        .value,
    );
    await act(async () => click("Save workflow"));
    expect(onSave).toHaveBeenCalledOnce();

    click("+ Add step");
    click("Add checkpointApproval / input");
    expect(
      [
        ...container!.querySelector<HTMLSelectElement>(
          "[aria-label='True destination']",
        )!.options,
      ].map((option) => option.value),
    ).toContain("end:completed");
    select("True destination", "end:completed");
    select("False destination", "end:rejected");
    const interaction = [
      ...container!.querySelectorAll<HTMLSelectElement>("select"),
    ].find((element) => element.value === "approval")!;
    setValue(interaction, "choice");
    const choiceOptions = [
      ...container!.querySelectorAll<HTMLTextAreaElement>("textarea"),
    ].find((element) => element.value === "Option 1")!;
    setValue(choiceOptions, "Ship\nHold");
    select("Ship destination", "end:completed");
    select("Hold destination", "end:rejected");
  });

  it("offers routes between multiple disconnected workers and disambiguates duplicate names", async () => {
    const onSave = render();
    click("+ Add step");
    click("Add agent taskAgent task");
    click("+ Add step");
    click("Add agent taskAgent task");
    click("+ Add step");
    click("Add agent taskAgent task");
    const thirdNext = container!.querySelector<HTMLSelectElement>(
      '[aria-label="Choose the next workflow step"]',
    )!;
    const duplicateOptions = [...thirdNext.options].filter((option) =>
      option.textContent?.startsWith("New worker ("),
    );
    expect(duplicateOptions).toHaveLength(2);
    setValue(thirdNext, "end:completed");

    const cards = container!.querySelectorAll<HTMLButtonElement>(
      ".agent-workflow-step-card",
    );
    const workerA = cards[1]!.dataset.workflowNodeId!;
    const workerB = cards[2]!.dataset.workflowNodeId!;
    const workerC = cards[3]!.dataset.workflowNodeId!;
    act(() => cards[2]!.click());
    const secondNext = container!.querySelector<HTMLSelectElement>(
      '[aria-label="Choose the next workflow step"]',
    )!;
    setValue(secondNext, workerC);
    act(() => cards[1]!.click());
    const firstWorkerNext = container!.querySelector<HTMLSelectElement>(
      '[aria-label="Choose the next workflow step"]',
    )!;
    setValue(firstWorkerNext, workerB);
    act(() => cards[0]!.click());
    const entryNext = container!.querySelector<HTMLSelectElement>(
      '[aria-label="Choose the next workflow step"]',
    )!;
    setValue(entryNext, workerA);

    await act(async () => click("Save workflow"));
    expect(onSave).toHaveBeenCalledOnce();
  });

  it("saves the current JSON draft without Apply and blocks invalid JSON", async () => {
    const onSave = render();
    click("JSON");
    const json = container!.querySelector<HTMLTextAreaElement>(
      '[aria-label="Workflow JSON draft"]',
    )!;
    const edited = { ...JSON.parse(json.value), name: "Edited in JSON" };
    setValue(json, JSON.stringify(edited, null, 2));
    await act(async () => click("Save workflow"));
    expect(onSave).toHaveBeenCalledWith(
      expect.objectContaining({ name: "Edited in JSON" }),
      null,
      expect.objectContaining({ draft: expect.any(String) }),
    );

    act(() => root?.unmount());
    container!.remove();
    root = undefined;
    container = undefined;

    const invalidSave = render();
    click("JSON");
    const invalid = container!.querySelector<HTMLTextAreaElement>(
      '[aria-label="Workflow JSON draft"]',
    )!;
    setValue(invalid, "{");
    await act(async () => click("Save workflow"));
    expect(invalidSave).not.toHaveBeenCalled();
    expect(
      container!.querySelector('[aria-label="Workflow JSON draft"]')?.value,
    ).toBe("{");
    expect(container!.textContent).toContain("Invalid JSON");
  });

  it("keeps Apply separate from Save and preserves JSON after a failed save", async () => {
    const onSave = render(vi.fn().mockRejectedValue(new Error("disk full")));
    click("JSON");
    const json = container!.querySelector<HTMLTextAreaElement>(
      '[aria-label="Workflow JSON draft"]',
    )!;
    const text = JSON.stringify(
      { ...JSON.parse(json.value), name: "Applied draft" },
      null,
      2,
    );
    setValue(json, text);
    click("Apply");
    expect(onSave).not.toHaveBeenCalled();
    click("BUILD");
    expect(
      container!.querySelectorAll<HTMLInputElement>("input")[0]!.value,
    ).toBe("Applied draft");
    await act(async () => click("Save workflow"));
    expect(onSave).toHaveBeenCalledOnce();
    click("JSON");
    expect(
      container!.querySelector<HTMLTextAreaElement>(
        '[aria-label="Workflow JSON draft"]',
      )?.value,
    ).toBe(text);
    expect(container!.textContent).toContain("disk full");
  });

  it("retains the original Build and scope baseline after a navigation remount", () => {
    const onCancel = vi.fn();
    let retained: AgentWorkflowBuilderDraft | undefined;
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    const initialDefinition = defaultAgentWorkflowDefinition();
    act(() =>
      root?.render(
        createElement(AgentWorkflowBuilder, {
          key: "before-navigation",
          initialDefinition,
          initialScopeWorkspaceId: "workspace-a",
          workspaceChoices: [
            { id: "workspace-a", name: "Alpha" },
            { id: "workspace-b", name: "Beta" },
          ],
          onDraftChange: (draft) => {
            retained = draft;
          },
          onSave: vi.fn(),
          onCancel,
        }),
      ),
    );
    setValue(
      container!.querySelectorAll<HTMLInputElement>("input")[0]!,
      "Edited before leaving",
    );
    select("Workflow scope", "workspace-b");
    expect(retained!.baselineScopeWorkspaceId).toBe("workspace-a");

    // Simulate App retaining the draft while navigation unmounts this editor.
    act(() =>
      root?.render(
        createElement(AgentWorkflowBuilder, {
          key: "after-navigation",
          initialDraft: retained!,
          workspaceChoices: [
            { id: "workspace-a", name: "Alpha" },
            { id: "workspace-b", name: "Beta" },
          ],
          onSave: vi.fn(),
          onCancel,
        }),
      ),
    );
    click("Cancel");
    expect(
      document.querySelector('[role="alertdialog"]')?.textContent,
    ).toContain("Discard unsaved Build and JSON changes");
    expect(onCancel).not.toHaveBeenCalled();
  });

  it("preserves a global scope baseline after scope-only navigation remount", () => {
    const onCancel = vi.fn();
    let retained: AgentWorkflowBuilderDraft | undefined;
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    act(() =>
      root?.render(
        createElement(AgentWorkflowBuilder, {
          key: "global-before-navigation",
          initialScopeWorkspaceId: null,
          workspaceChoices: [{ id: "workspace-a", name: "Alpha" }],
          onDraftChange: (draft) => {
            retained = draft;
          },
          onSave: vi.fn(),
          onCancel,
        }),
      ),
    );
    select("Workflow scope", "workspace-a");
    expect(retained!.baselineScopeWorkspaceId).toBeNull();

    act(() =>
      root?.render(
        createElement(AgentWorkflowBuilder, {
          key: "global-after-navigation",
          initialDraft: retained!,
          workspaceChoices: [{ id: "workspace-a", name: "Alpha" }],
          onSave: vi.fn(),
          onCancel,
        }),
      ),
    );
    click("Cancel");
    expect(
      document.querySelector('[role="alertdialog"]')?.textContent,
    ).toContain("Discard unsaved Build and JSON changes");
    expect(onCancel).not.toHaveBeenCalled();
  });

  it("does not re-publish a draft when its retaining caller rerenders", () => {
    const notifications = vi.fn();
    let rerenderCaller: (() => void) | undefined;
    function RetainingCaller() {
      const [retained, setRetained] = useState<
        AgentWorkflowBuilderDraft | undefined
      >();
      const [, setTick] = useState(0);
      rerenderCaller = () => setTick((current) => current + 1);
      const onDraftChange = useCallback((draft: AgentWorkflowBuilderDraft) => {
        notifications(draft);
        setRetained((current) =>
          current?.revision === draft.revision ? current : draft,
        );
      }, []);
      return createElement(AgentWorkflowBuilder, {
        key: "stable-editor-session",
        initialDraft: retained,
        onDraftChange,
        onSave: vi.fn(),
        onCancel: vi.fn(),
      });
    }
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    act(() => root?.render(createElement(RetainingCaller)));
    // The initial parent retention causes one synchronizing publication. A
    // caller rerender must not make the stable App callback restart that loop.
    expect(notifications).toHaveBeenCalledTimes(2);
    act(() => rerenderCaller?.());
    expect(notifications).toHaveBeenCalledTimes(2);
  });

  it("keeps the draft revision exact for a deferred create baseline across remount, while retaining real edits", () => {
    const notifications = vi.fn();
    let completeDeferredCreate:
      | ((baseline: AgentWorkflowBuilderDraft["baselineDefinition"]) => void)
      | undefined;
    let remount: (() => void) | undefined;
    let retained: AgentWorkflowBuilderDraft | undefined;
    function RetainingCaller() {
      const [draft, setDraft] = useState<AgentWorkflowBuilderDraft>();
      const [mount, setMount] = useState(0);
      retained = draft;
      completeDeferredCreate = (baseline) =>
        setDraft((current) =>
          current
            ? {
                ...current,
                baselineDefinition: baseline,
                baselineScopeWorkspaceId: current.scopeWorkspaceId,
              }
            : current,
        );
      remount = () => setMount((current) => current + 1);
      const onDraftChange = useCallback((next: AgentWorkflowBuilderDraft) => {
        notifications(next);
        // This is App's revision fence: an equal revision is the same local
        // editing session, even when its durable baseline changed.
        setDraft((current) =>
          current?.revision === next.revision ? current : next,
        );
      }, []);
      return createElement(AgentWorkflowBuilder, {
        key: `editor-${mount}`,
        initialDraft: draft,
        onDraftChange,
        onSave: vi.fn(),
        onCancel: vi.fn(),
      });
    }
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    act(() => root?.render(createElement(RetainingCaller)));

    const name = container.querySelectorAll<HTMLInputElement>("input")[0]!;
    setValue(name, "Deferred saved name");
    const savedBaseline = JSON.parse(
      JSON.stringify(retained!.definition),
    ) as AgentWorkflowBuilderDraft["baselineDefinition"];
    setValue(name, "Newer local edit");
    const beforeCompletion = retained!.revision;

    // The create response accepts the old saved document while a real local
    // edit is retained. That durable baseline must not look like another edit.
    act(() => completeDeferredCreate?.(savedBaseline));
    expect(notifications).toHaveBeenLastCalledWith(
      expect.objectContaining({
        baselineDefinition: expect.objectContaining({
          name: "Deferred saved name",
        }),
        definition: expect.objectContaining({ name: "Newer local edit" }),
        revision: beforeCompletion,
      }),
    );
    expect(retained!.revision).toBe(beforeCompletion);

    act(() => remount?.());
    expect(notifications).toHaveBeenLastCalledWith(
      expect.objectContaining({
        baselineDefinition: expect.objectContaining({
          name: "Deferred saved name",
        }),
        definition: expect.objectContaining({ name: "Newer local edit" }),
        revision: beforeCompletion,
      }),
    );
    expect(retained!.revision).toBe(beforeCompletion);

    const remountedName =
      container.querySelectorAll<HTMLInputElement>("input")[0]!;
    setValue(remountedName, "Newer local follow-up");
    expect(notifications).toHaveBeenLastCalledWith(
      expect.objectContaining({
        definition: expect.objectContaining({ name: "Newer local follow-up" }),
        revision: expect.any(Number),
      }),
    );
    const afterFollowUp = notifications.mock.lastCall?.[0]?.revision;
    expect(afterFollowUp).toBeGreaterThan(beforeCompletion);
  });

  it("does not overwrite unresolved JSON with a conflicting Build edit or Cancel", () => {
    const onCancel = vi.fn();
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    act(() =>
      root?.render(
        createElement(AgentWorkflowBuilder, { onSave: vi.fn(), onCancel }),
      ),
    );
    click("JSON");
    const json = container!.querySelector<HTMLTextAreaElement>(
      '[aria-label="Workflow JSON draft"]',
    )!;
    const text = JSON.stringify(
      { ...JSON.parse(json.value), name: "Unresolved JSON" },
      null,
      2,
    );
    setValue(json, text);
    click("BUILD");
    const name = container!.querySelectorAll<HTMLInputElement>("input")[0]!;
    setValue(name, "Build overwrite");
    expect(
      document.querySelector('[role="alertdialog"]')?.textContent,
    ).toContain("Build change has not been made");
    click("Keep editing JSON");
    click("JSON");
    expect(
      container!.querySelector<HTMLTextAreaElement>(
        '[aria-label="Workflow JSON draft"]',
      )?.value,
    ).toBe(text);
    click("Cancel");
    expect(
      document.querySelector('[role="alertdialog"]')?.textContent,
    ).toContain("Discard unsaved");
    click("Keep editing");
    expect(onCancel).not.toHaveBeenCalled();
    click("Cancel");
    click("Discard changes");
    expect(onCancel).toHaveBeenCalledOnce();
  });
});
