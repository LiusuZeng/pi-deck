// @vitest-environment jsdom

import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  ChatModelSummary,
  ParallelWorkerSettings,
} from "../../../shared/types.js";
import {
  ParallelPromptSettings,
  type ParallelPromptSettingsProps,
} from "./ParallelPromptSettings.js";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | undefined;
let container: HTMLDivElement | undefined;

const model: ChatModelSummary = {
  provider: "anthropic",
  id: "claude-sonnet-4-5",
  name: "Claude Sonnet 4.5",
};
const selectedModel = { provider: model.provider!, modelId: model.id };
const nativeSol: ChatModelSummary = {
  provider: "openai-codex",
  id: "gpt-5.6-sol",
  name: "GPT-5.6 Sol",
  reasoning: true,
  thinkingLevelMap: {
    xhigh: "xhigh",
    max: "max",
    minimal: "low",
  },
};
const selectedNativeSol = {
  provider: nativeSol.provider!,
  modelId: nativeSol.id,
};
const modelWithControlCharacters: ChatModelSummary = {
  provider: 'provider\u0000with"quotes',
  id: "model\u0000with\\slashes",
  name: "Control character model",
};
const selectedModelWithControlCharacters = {
  provider: modelWithControlCharacters.provider!,
  modelId: modelWithControlCharacters.id,
};
const collidingCatalog: ChatModelSummary[] = [
  {
    provider: "anthropic",
    id: "claude-opus-4-5",
    name: "Claude Opus 4.5",
  },
  {
    provider: "llm-gateway-bedrock",
    id: "global.anthropic.claude-opus-4-5-20251101-v1:0",
    name: "Claude Opus 4.5",
  },
  {
    provider: "anthropic",
    id: "claude-opus-4-5-20251101",
    name: "claude-opus-4-5-20251101",
  },
];

afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  root = undefined;
  container = undefined;
});

function renderSettings(initial: Partial<ParallelPromptSettingsProps> = {}) {
  const props: ParallelPromptSettingsProps = {
    destination: "newTaskSession",
    defaults: {},
    models: [],
    thinkingLevels: [],
    overrides: {},
    onSetDestination: vi.fn(),
    onOverrideModel: vi.fn(),
    onOverrideThinking: vi.fn(),
    onUpdateDefaults: vi.fn(),
    ...initial,
  };
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  const rerender = (next: Partial<ParallelPromptSettingsProps>) => {
    Object.assign(props, next);
    act(() => root?.render(createElement(ParallelPromptSettings, props)));
  };
  rerender({});
  return { props, rerender };
}

function openWorkerSettings() {
  const trigger = container?.querySelector<HTMLButtonElement>(
    '[aria-label="Parallel worker settings"]',
  );
  act(() => trigger?.click());
}

function workerSelect(label: string) {
  const select = document.querySelector<HTMLSelectElement>(
    `[aria-label="${label}"]`,
  );
  if (!select) throw new Error(`${label} missing`);
  return select;
}

function selectValue(select: HTMLSelectElement, value: string) {
  act(() => {
    select.value = value;
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

function optionValues(select: HTMLSelectElement): string[] {
  return Array.from(select.options, (option) => option.value);
}

describe("ParallelPromptSettings", () => {
  it("keeps the parent destination visibly selected", () => {
    renderSettings({ destination: "parent" });
    const destination = container?.querySelector<HTMLSelectElement>(
      '[aria-label="Prompt destination"]',
    );
    expect(destination?.value).toBe("parent");
    expect(destination?.textContent).toContain("Work in parent");
  });

  it("moves keyboard focus into the worker-settings dialog", () => {
    renderSettings();
    openWorkerSettings();
    const dialog = document.querySelector('[role="dialog"]');
    const firstSelect = dialog?.querySelector<HTMLSelectElement>("select");
    expect(dialog?.getAttribute("aria-label")).toBe("Parallel worker settings");
    expect(document.activeElement).toBe(firstSelect);
  });

  it("offers both destinations and reports a destination switch", () => {
    const { props } = renderSettings();
    const destination = container?.querySelector<HTMLSelectElement>(
      '[aria-label="Prompt destination"]',
    );
    if (!destination) throw new Error("destination missing");
    selectValue(destination, "parent");
    expect(props.onSetDestination).toHaveBeenCalledWith("parent");
  });

  it("renders unique worker-model labels for same-named provider catalog rows", () => {
    const { props } = renderSettings({ models: collidingCatalog });
    openWorkerSettings();

    for (const label of ["Worker model override", "Persistent worker model"]) {
      const optionLabels = Array.from(workerSelect(label).options)
        .slice(1)
        .map((option) => option.textContent);
      expect(optionLabels).toEqual([
        "Claude Opus 4.5 — claude-opus-4-5 [anthropic]",
        "Claude Opus 4.5 — global.anthropic.claude-opus-4-5-20251101-v1:0 [llm-gateway-bedrock]",
        "claude-opus-4-5-20251101 [anthropic]",
      ]);
      expect(new Set(optionLabels).size).toBe(optionLabels.length);
    }

    const overrideSelect = workerSelect("Worker model override");
    selectValue(overrideSelect, overrideSelect.options[1].value);
    expect(props.onOverrideModel).toHaveBeenCalledWith({
      provider: "anthropic",
      modelId: "claude-opus-4-5",
    });

    selectValue(overrideSelect, overrideSelect.options[2].value);
    expect(props.onOverrideModel).toHaveBeenLastCalledWith({
      provider: "llm-gateway-bedrock",
      modelId: "global.anthropic.claude-opus-4-5-20251101-v1:0",
    });
  });

  it("round-trips a worker model override through DOM-safe option values", () => {
    const { props, rerender } = renderSettings({
      models: [modelWithControlCharacters],
    });
    openWorkerSettings();
    const select = workerSelect("Worker model override");
    const option = select.options[1];
    expect(option.value).not.toContain("\u0000");

    selectValue(select, option.value);
    expect(props.onOverrideModel).toHaveBeenCalledWith(
      selectedModelWithControlCharacters,
    );
    expect(props.onOverrideThinking).not.toHaveBeenCalled();

    rerender({ overrides: { model: selectedModelWithControlCharacters } });
    expect(workerSelect("Worker model override").value).toBe(option.value);
  });

  it("updates and clears the persistent worker model default", () => {
    const defaults: ParallelWorkerSettings = { thinkingLevel: "high" };
    const { props, rerender } = renderSettings({ defaults, models: [model] });
    openWorkerSettings();
    const select = workerSelect("Persistent worker model");
    const option = select.options[1];

    selectValue(select, option.value);
    const updatedDefaults = { model: selectedModel, thinkingLevel: undefined };
    expect(props.onUpdateDefaults).toHaveBeenCalledWith(updatedDefaults);

    rerender({ defaults: updatedDefaults });
    expect(workerSelect("Persistent worker model").value).toBe(option.value);

    selectValue(workerSelect("Persistent worker model"), "");
    expect(props.onUpdateDefaults).toHaveBeenLastCalledWith({
      model: undefined,
      thinkingLevel: undefined,
    });
  });

  it("uses sparse native Sol capabilities for both worker thinking selectors", () => {
    const { props } = renderSettings({
      defaults: { model: selectedNativeSol },
      models: [nativeSol],
      overrides: { model: selectedNativeSol },
      thinkingLevels: ["fallback"],
    });
    openWorkerSettings();

    const expectedLevels = [
      "",
      "off",
      "minimal",
      "low",
      "medium",
      "high",
      "xhigh",
      "max",
    ];
    const overrideThinking = workerSelect("Worker thinking override");
    const persistentThinking = workerSelect("Persistent worker thinking");
    expect(optionValues(overrideThinking)).toEqual(expectedLevels);
    expect(optionValues(persistentThinking)).toEqual(expectedLevels);

    for (const level of ["low", "medium", "high"]) {
      selectValue(overrideThinking, level);
      expect(props.onOverrideThinking).toHaveBeenLastCalledWith(level);

      selectValue(persistentThinking, level);
      expect(props.onUpdateDefaults).toHaveBeenLastCalledWith({
        model: selectedNativeSol,
        thinkingLevel: level,
      });
    }
  });

  it("uses the override and persistent default models independently", () => {
    const nonReasoningModel: ChatModelSummary = {
      provider: "test-provider",
      id: "non-reasoning",
      name: "Non-reasoning",
      reasoning: false,
      thinkingLevelMap: { low: "low", xhigh: "xhigh" },
    };
    const selectedNonReasoningModel = {
      provider: nonReasoningModel.provider!,
      modelId: nonReasoningModel.id,
    };
    const { props } = renderSettings({
      defaults: { model: selectedNativeSol },
      models: [nativeSol, nonReasoningModel],
      overrides: { model: selectedNonReasoningModel },
    });
    openWorkerSettings();

    expect(optionValues(workerSelect("Worker thinking override"))).toEqual([
      "",
      "off",
    ]);
    expect(optionValues(workerSelect("Persistent worker thinking"))).toEqual([
      "",
      "off",
      "minimal",
      "low",
      "medium",
      "high",
      "xhigh",
      "max",
    ]);

    selectValue(workerSelect("Worker thinking override"), "off");
    expect(props.onOverrideThinking).toHaveBeenCalledWith("off");
    selectValue(workerSelect("Persistent worker thinking"), "high");
    expect(props.onUpdateDefaults).toHaveBeenCalledWith({
      model: selectedNativeSol,
      thinkingLevel: "high",
    });
  });

  it("excludes explicit null levels and only opts into extended levels", () => {
    const explicitNullModel: ChatModelSummary = {
      provider: "test-provider",
      id: "explicit-null",
      name: "Explicit null",
      reasoning: true,
      thinkingLevelMap: {
        minimal: null,
        low: null,
        high: null,
        xhigh: null,
        max: null,
      },
    };
    const standardOnlyModel: ChatModelSummary = {
      provider: "test-provider",
      id: "standard-only",
      name: "Standard only",
      reasoning: true,
      thinkingLevelMap: { minimal: "minimal" },
    };
    const selectedExplicitNullModel = {
      provider: explicitNullModel.provider!,
      modelId: explicitNullModel.id,
    };
    const selectedStandardOnlyModel = {
      provider: standardOnlyModel.provider!,
      modelId: standardOnlyModel.id,
    };
    const { rerender } = renderSettings({
      defaults: { model: selectedExplicitNullModel },
      models: [explicitNullModel, standardOnlyModel],
      overrides: { model: selectedExplicitNullModel },
      thinkingLevels: ["fallback"],
    });
    openWorkerSettings();

    expect(optionValues(workerSelect("Worker thinking override"))).toEqual([
      "",
      "off",
      "medium",
    ]);
    expect(optionValues(workerSelect("Persistent worker thinking"))).toEqual([
      "",
      "off",
      "medium",
    ]);

    rerender({
      defaults: { model: selectedStandardOnlyModel },
      overrides: { model: selectedStandardOnlyModel },
    });
    expect(optionValues(workerSelect("Worker thinking override"))).toEqual([
      "",
      "off",
      "minimal",
      "low",
      "medium",
      "high",
    ]);
    expect(optionValues(workerSelect("Persistent worker thinking"))).toEqual([
      "",
      "off",
      "minimal",
      "low",
      "medium",
      "high",
    ]);
  });

  it("preserves fallback levels for unset and unresolved worker models", () => {
    const unresolvedModel = { provider: "missing", modelId: "missing" };
    const { rerender } = renderSettings({
      models: [],
      thinkingLevels: [],
    });
    openWorkerSettings();

    expect(optionValues(workerSelect("Worker thinking override"))).toEqual([
      "",
    ]);
    expect(optionValues(workerSelect("Persistent worker thinking"))).toEqual([
      "",
    ]);

    rerender({ thinkingLevels: ["medium", "high"] });
    expect(optionValues(workerSelect("Worker thinking override"))).toEqual([
      "",
      "medium",
      "high",
    ]);
    expect(optionValues(workerSelect("Persistent worker thinking"))).toEqual([
      "",
      "medium",
      "high",
    ]);

    rerender({
      defaults: { model: unresolvedModel },
      overrides: { model: unresolvedModel },
    });
    expect(optionValues(workerSelect("Worker thinking override"))).toEqual([
      "",
      "medium",
      "high",
    ]);
    expect(optionValues(workerSelect("Persistent worker thinking"))).toEqual([
      "",
      "medium",
      "high",
    ]);
  });

  it("treats malformed worker model values as no selection", () => {
    const { props } = renderSettings({ models: [model] });
    openWorkerSettings();
    const select = workerSelect("Worker model override");
    const malformed = document.createElement("option");
    malformed.value = "not a model";
    select.append(malformed);

    selectValue(select, malformed.value);
    expect(props.onOverrideModel).toHaveBeenCalledWith(undefined);
    expect(props.onOverrideThinking).not.toHaveBeenCalled();

    selectValue(select, "");
    expect(props.onOverrideModel).toHaveBeenLastCalledWith(undefined);
  });
});
