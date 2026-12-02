// @vitest-environment jsdom

import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatModelSummary } from "../../shared/types.js";
import { PiModelThinkingMenu } from "./PiModelThinkingMenu.js";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | undefined;
let container: HTMLDivElement | undefined;

const collidingCatalog: ChatModelSummary[] = [
  {
    id: "claude-opus-4-5",
    name: "Claude Opus 4.5",
    provider: "anthropic",
  },
  {
    id: "global.anthropic.claude-opus-4-5-20251101-v1:0",
    name: "Claude Opus 4.5",
    provider: "llm-gateway-bedrock",
  },
  {
    id: "claude-opus-4-5-20251101",
    name: "claude-opus-4-5-20251101",
    provider: "anthropic",
  },
];

beforeEach(() => {
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    value: vi.fn().mockReturnValue({ matches: false }),
  });
});

afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  root = undefined;
  container = undefined;
});

function renderMenu(
  initial: {
    models?: ChatModelSummary[];
    selectedModel?: ChatModelSummary;
    onSelectModel?: (provider: string, modelId: string) => void;
    onKeyDown?: (event: KeyboardEvent) => void;
  } = {},
) {
  const props = {
    models: initial.models ?? collidingCatalog,
    selectedModel: initial.selectedModel ?? collidingCatalog[0],
    thinkingLevels: ["off", "high"],
    selectedThinking: "high",
    disabled: false,
    onSelectModel: initial.onSelectModel ?? vi.fn(),
    onSelectThinking: vi.fn(),
  };
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  act(() =>
    root?.render(
      createElement(
        "div",
        { onKeyDown: initial.onKeyDown },
        createElement(PiModelThinkingMenu, props),
      ),
    ),
  );
  return props;
}

function openModelSubmenu() {
  const trigger = container?.querySelector<HTMLButtonElement>(
    '[aria-label^="Model and thinking"]',
  );
  act(() => trigger?.click());
  const modelTrigger = document.querySelector<HTMLButtonElement>(
    ".pi-configuration-option.model",
  );
  act(() => modelTrigger?.click());
}

function setSearchValue(input: HTMLInputElement | null, value: string) {
  act(() => {
    const setValue = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )?.set;
    setValue?.call(input, value);
    input?.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

describe("PiModelThinkingMenu", () => {
  it("shows selected model identity in accessible and open-menu labels", () => {
    renderMenu();

    const trigger = container?.querySelector<HTMLButtonElement>(
      '[aria-label^="Model and thinking"]',
    );
    expect(trigger?.getAttribute("aria-label")).toContain(
      "Claude Opus 4.5 — claude-opus-4-5 [anthropic]",
    );
    expect(trigger?.textContent).toContain("Claude Opus 4.5");
    expect(trigger?.textContent).toContain("high");

    act(() => trigger?.click());
    const modelTrigger = document.querySelector<HTMLButtonElement>(
      ".pi-configuration-option.model",
    );
    expect(modelTrigger?.textContent).toContain(
      "Claude Opus 4.5 — claude-opus-4-5 [anthropic]",
    );
  });

  it("shows a known active identity without fabricating an inventory row", () => {
    renderMenu({
      models: [],
      selectedModel: {
        id: "runtime-one",
        name: "runtime-one",
        provider: "runtime",
      },
    });

    const trigger = container?.querySelector<HTMLButtonElement>(
      ".pi-configuration-trigger",
    );
    expect(trigger?.dataset.modelId).toBe("runtime-one");
    expect(trigger?.dataset.modelProvider).toBe("runtime");

    act(() => trigger?.click());
    expect(
      container?.querySelector(".pi-configuration-option.model"),
    ).toBeNull();
    expect(container?.querySelector(".pi-model-submenu")).toBeNull();
  });

  it("renders same-named models with distinct id and provider labels", () => {
    renderMenu();
    openModelSubmenu();

    const labels = Array.from(
      document.querySelectorAll<HTMLButtonElement>(
        ".pi-model-submenu .model-choice",
      ),
      (option) => option.getAttribute("aria-label"),
    );

    expect(labels).toEqual([
      "Claude Opus 4.5 — claude-opus-4-5 [anthropic]",
      "Claude Opus 4.5 — global.anthropic.claude-opus-4-5-20251101-v1:0 [llm-gateway-bedrock]",
      "claude-opus-4-5-20251101 [anthropic]",
    ]);
    expect(new Set(labels).size).toBe(labels.length);
  });

  it("selects the provider and model id for the clicked row, never the display name", () => {
    const onSelectModel = vi.fn();
    renderMenu({ onSelectModel });
    openModelSubmenu();

    const options = document.querySelectorAll<HTMLButtonElement>(
      ".pi-model-submenu .model-choice",
    );
    act(() => options[1]?.click());

    expect(onSelectModel).toHaveBeenCalledTimes(1);
    expect(onSelectModel).toHaveBeenCalledWith(
      "llm-gateway-bedrock",
      "global.anthropic.claude-opus-4-5-20251101-v1:0",
    );
  });

  it("filters a 232-entry catalog by trimmed case-insensitive name, id, and provider without selecting", () => {
    const largeCatalog: ChatModelSummary[] = Array.from(
      { length: 232 },
      (_, index) => ({
        id: `model-${index}`,
        name: `Catalog model ${index}`,
        provider: `provider-${index % 4}`,
      }),
    );
    largeCatalog.push(
      { id: "needle-id", name: "Shared name", provider: "alpha" },
      { id: "other-id", name: "Needle name", provider: "beta" },
      { id: "third-id", name: "Shared name", provider: "Needle provider" },
      { id: "providerless", name: "No provider", provider: undefined },
    );
    const onSelectModel = vi.fn();
    renderMenu({ models: largeCatalog, onSelectModel });
    openModelSubmenu();

    const search = document.querySelector<HTMLInputElement>(
      ".pi-model-search__input",
    );
    expect(document.querySelectorAll(".model-choice")).toHaveLength(236);
    setSearchValue(search, "  NEEDLE  ");
    expect(document.querySelectorAll(".model-choice")).toHaveLength(3);
    expect(onSelectModel).not.toHaveBeenCalled();

    act(() =>
      document
        .querySelector<HTMLButtonElement>(".pi-model-search__clear")
        ?.click(),
    );
    expect(document.querySelectorAll(".model-choice")).toHaveLength(236);
    const unavailable = Array.from(
      document.querySelectorAll<HTMLButtonElement>(".model-choice"),
    ).find((option) => option.dataset.modelId === "providerless");
    expect(unavailable?.disabled).toBe(true);
    expect(unavailable?.getAttribute("aria-label")).toContain("unavailable");
  });

  it("consumes menu Escape before it reaches a surrounding dialog", () => {
    const onKeyDown = vi.fn();
    renderMenu({ onKeyDown });
    openModelSubmenu();
    const search = document.querySelector<HTMLInputElement>(
      ".pi-model-search__input",
    );

    act(() =>
      search?.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Escape",
          bubbles: true,
          cancelable: true,
        }),
      ),
    );
    expect(document.querySelector(".pi-model-submenu")).toBeNull();
    expect(onKeyDown).not.toHaveBeenCalled();

    const modelTrigger = document.querySelector<HTMLButtonElement>(
      ".pi-configuration-option.model",
    );
    act(() =>
      modelTrigger?.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Escape",
          bubbles: true,
          cancelable: true,
        }),
      ),
    );
    expect(document.querySelector(".pi-configuration-popover")).toBeNull();
    expect(onKeyDown).not.toHaveBeenCalled();
  });

  it("shows no results, supports keyboard navigation from search, and resets search on reopen", () => {
    renderMenu();
    openModelSubmenu();
    const search = document.querySelector<HTMLInputElement>(
      ".pi-model-search__input",
    );
    setSearchValue(search, "nothing");
    expect(document.querySelector("[role='status']")?.textContent).toContain(
      "No matching models",
    );
    act(() =>
      search?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
      ),
    );
    expect(document.querySelector(".pi-model-submenu")).toBeNull();
    const modelTrigger = document.querySelector<HTMLButtonElement>(
      ".pi-configuration-option.model",
    );
    expect(modelTrigger).toBe(document.activeElement);
    act(() =>
      modelTrigger?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
      ),
    );
    expect(document.querySelector(".pi-configuration-popover")).toBeNull();
    const configurationTrigger = document.querySelector<HTMLButtonElement>(
      ".pi-configuration-trigger",
    );
    expect(configurationTrigger).toBe(document.activeElement);

    openModelSubmenu();
    expect(
      document.querySelector<HTMLInputElement>(".pi-model-search__input")
        ?.value,
    ).toBe("");

    const reopenedSearch = document.querySelector<HTMLInputElement>(
      ".pi-model-search__input",
    );
    act(() =>
      reopenedSearch?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }),
      ),
    );
    expect(document.activeElement).toBe(
      document.querySelector<HTMLButtonElement>(".model-choice"),
    );
  });
});
