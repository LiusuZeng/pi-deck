import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type ReactElement,
} from "react";
import { createPortal } from "react-dom";
import type { ChatModelSummary } from "../../shared/types.js";
import { modelPickerLabelParts } from "../modelPickerLabels.js";
import { Button } from "./ui/Button.js";
import { Check, ChevronDown, ChevronRight } from "./ui/icons.js";

const VIEWPORT_GUTTER = 8;
const MENU_GAP = 6;
const PRIMARY_MENU_WIDTH = 180;
const MODEL_MENU_WIDTH = 320;
const MENU_MAX_HEIGHT = 280;

type MenuPosition = {
  left: number;
  top: number;
  maxHeight: number;
  width: number;
};

export function nextMenuItemIndex(
  key: string,
  currentIndex: number,
  itemCount: number,
): number | undefined {
  if (itemCount === 0) return undefined;
  if (key === "Home") return 0;
  if (key === "End") return itemCount - 1;
  if (key === "ArrowDown") return (currentIndex + 1 + itemCount) % itemCount;
  if (key === "ArrowUp") return (currentIndex - 1 + itemCount) % itemCount;
  return undefined;
}

function directMenuItems(menu: HTMLElement | null): HTMLElement[] {
  if (menu === null) return [];
  return Array.from(menu.children).filter(
    (child): child is HTMLElement =>
      child instanceof HTMLElement &&
      (child.getAttribute("role") === "menuitem" ||
        child.getAttribute("role") === "menuitemradio"),
  );
}

function focusMenuItem(
  menu: HTMLElement,
  currentTarget: EventTarget | null,
  key: string,
): void {
  const items = directMenuItems(menu);
  const currentIndex = items.indexOf(currentTarget as HTMLElement);
  const nextIndex = nextMenuItemIndex(key, currentIndex, items.length);
  if (nextIndex !== undefined) items[nextIndex]?.focus();
}

function positionMenu(
  anchor: DOMRect,
  menu: HTMLElement,
  preferredWidth: number,
  horizontal: "anchor" | "submenu",
): MenuPosition {
  const viewportWidth = window.innerWidth;
  const viewportHeight = window.innerHeight;
  const width = Math.min(preferredWidth, viewportWidth - VIEWPORT_GUTTER * 2);
  const above = Math.max(0, anchor.top - VIEWPORT_GUTTER - MENU_GAP);
  const below = Math.max(
    0,
    viewportHeight - anchor.bottom - VIEWPORT_GUTTER - MENU_GAP,
  );
  const maxHeight = Math.max(
    0,
    Math.min(MENU_MAX_HEIGHT, Math.max(above, below)),
  );
  const height = Math.min(menu.scrollHeight, maxHeight);
  const top =
    above >= below
      ? Math.max(VIEWPORT_GUTTER, anchor.top - MENU_GAP - height)
      : Math.min(
          viewportHeight - VIEWPORT_GUTTER - height,
          anchor.bottom + MENU_GAP,
        );

  const preferredLeft =
    horizontal === "submenu" ? anchor.right + MENU_GAP : anchor.left;
  const alternateLeft =
    horizontal === "submenu"
      ? anchor.left - MENU_GAP - width
      : anchor.right - width;
  const left =
    preferredLeft + width <= viewportWidth - VIEWPORT_GUTTER
      ? preferredLeft
      : alternateLeft >= VIEWPORT_GUTTER
        ? alternateLeft
        : Math.min(
            Math.max(VIEWPORT_GUTTER, preferredLeft),
            viewportWidth - VIEWPORT_GUTTER - width,
          );

  return { left, top, maxHeight, width };
}

function matchesModelSearch(model: ChatModelSummary, query: string): boolean {
  if (query.length === 0) return true;
  return [model.name, model.id, model.provider].some((value) =>
    value?.toLocaleLowerCase().includes(query),
  );
}

/** Shared model/thinking control used by sessions and model-backed workflow steps. */
export function PiModelThinkingMenu(props: {
  models: ChatModelSummary[];
  selectedModel: ChatModelSummary | undefined;
  thinkingLevels: string[];
  selectedThinking: string | undefined;
  disabled: boolean;
  /**
   * Dialog ID whose focus boundary owns this portalled menu. The menu remains
   * in document.body for clipping, while its controls stay in that boundary.
   */
  focusBoundaryOwnerId?: string;
  onSelectModel(provider: string, modelId: string): void;
  onSelectThinking(level: string): void;
}): ReactElement {
  const [open, setOpen] = useState(false);
  const [modelMenuOpen, setModelMenuOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [popoverPosition, setPopoverPosition] = useState<MenuPosition>();
  const [modelMenuPosition, setModelMenuPosition] = useState<MenuPosition>();
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const modelTriggerRef = useRef<HTMLButtonElement>(null);
  const modelMenuRef = useRef<HTMLDivElement>(null);
  const focusModelMenuOnOpenRef = useRef(false);

  const filteredModels = useMemo(() => {
    const normalizedQuery = query.trim().toLocaleLowerCase();
    return props.models.filter((model) =>
      matchesModelSearch(model, normalizedQuery),
    );
  }, [props.models, query]);

  useEffect(() => {
    if (!open) {
      setQuery("");
      return;
    }
    const closeOnOutsideClick = (event: MouseEvent): void => {
      const target = event.target as Node;
      if (
        !rootRef.current?.contains(target) &&
        !popoverRef.current?.contains(target) &&
        !modelMenuRef.current?.contains(target)
      ) {
        close();
      }
    };
    document.addEventListener("mousedown", closeOnOutsideClick);
    return () => document.removeEventListener("mousedown", closeOnOutsideClick);
  }, [open]);

  useEffect(() => {
    if (open) directMenuItems(popoverRef.current)[0]?.focus();
  }, [open]);

  useEffect(() => {
    if (!modelMenuOpen || !focusModelMenuOnOpenRef.current) return;
    focusModelMenuOnOpenRef.current = false;
    directMenuItems(modelMenuRef.current)[0]?.focus();
  }, [modelMenuOpen, filteredModels]);

  useLayoutEffect(() => {
    if (!open) return;
    const updatePositions = (): void => {
      if (triggerRef.current && popoverRef.current) {
        setPopoverPosition(
          positionMenu(
            triggerRef.current.getBoundingClientRect(),
            popoverRef.current,
            PRIMARY_MENU_WIDTH,
            "anchor",
          ),
        );
      }
      if (modelMenuOpen && modelTriggerRef.current && modelMenuRef.current) {
        setModelMenuPosition(
          positionMenu(
            modelTriggerRef.current.getBoundingClientRect(),
            modelMenuRef.current,
            MODEL_MENU_WIDTH,
            "submenu",
          ),
        );
      }
    };
    updatePositions();
    window.addEventListener("resize", updatePositions);
    window.addEventListener("scroll", updatePositions, true);
    return () => {
      window.removeEventListener("resize", updatePositions);
      window.removeEventListener("scroll", updatePositions, true);
    };
  }, [open, modelMenuOpen, filteredModels.length]);

  function close(restoreFocus = false): void {
    setOpen(false);
    setModelMenuOpen(false);
    setQuery("");
    if (restoreFocus) triggerRef.current?.focus();
  }

  function openModelMenu(focusFirstItem: boolean): void {
    if (focusFirstItem && modelMenuOpen) {
      directMenuItems(modelMenuRef.current)[0]?.focus();
      return;
    }
    focusModelMenuOnOpenRef.current = focusFirstItem;
    setQuery("");
    setModelMenuOpen(true);
  }

  const selectedModelLabel = props.selectedModel
    ? modelPickerLabelParts(props.selectedModel)
    : undefined;
  const modelName = selectedModelLabel?.compact ?? "Model";
  const visibleModelName = selectedModelLabel?.primary ?? "Model";
  const thinkingName = props.selectedThinking ?? "Thinking";
  const popoverStyle = popoverPosition
    ? ({
        "--pi-menu-left": `${popoverPosition.left}px`,
        "--pi-menu-top": `${popoverPosition.top}px`,
        "--pi-menu-max-height": `${popoverPosition.maxHeight}px`,
        "--pi-menu-width": `${popoverPosition.width}px`,
      } as CSSProperties)
    : undefined;
  const submenuStyle = modelMenuPosition
    ? ({
        "--pi-menu-left": `${modelMenuPosition.left}px`,
        "--pi-menu-top": `${modelMenuPosition.top}px`,
        "--pi-menu-max-height": `${modelMenuPosition.maxHeight}px`,
        "--pi-menu-width": `${modelMenuPosition.width}px`,
      } as CSSProperties)
    : undefined;

  const menus = open
    ? createPortal(
        <div
          data-pi-focus-boundary-owner={props.focusBoundaryOwnerId}
          onKeyDown={(event: KeyboardEvent<HTMLDivElement>) => {
            if (event.key === "Escape") {
              // React bubbles events from a portal through its logical parent.
              // This Escape belongs to the menu, not to a surrounding dialog.
              event.preventDefault();
              event.stopPropagation();
              if (modelMenuOpen) {
                setModelMenuOpen(false);
                modelTriggerRef.current?.focus();
              } else {
                close(true);
              }
              return;
            }
            if (
              event.key === "ArrowRight" &&
              event.target === modelTriggerRef.current
            ) {
              event.preventDefault();
              openModelMenu(true);
              return;
            }
            if (
              event.key === "ArrowLeft" &&
              (event.target as HTMLElement).closest(".pi-model-submenu")
            ) {
              event.preventDefault();
              setModelMenuOpen(false);
              modelTriggerRef.current?.focus();
              return;
            }
            if (
              event.key === "ArrowDown" &&
              event.target instanceof HTMLInputElement &&
              event.target.classList.contains("pi-model-search__input")
            ) {
              event.preventDefault();
              directMenuItems(modelMenuRef.current)[0]?.focus();
              return;
            }
            if (["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) {
              const menu = (event.target as HTMLElement).closest<HTMLElement>(
                "[role='menu']",
              );
              if (
                menu !== null &&
                (menu === popoverRef.current || menu === modelMenuRef.current)
              ) {
                event.preventDefault();
                focusMenuItem(menu, event.target, event.key);
              }
            }
          }}
        >
          <div
            aria-label="Model and thinking options"
            className="pi-configuration-popover"
            ref={popoverRef}
            role="menu"
            style={popoverStyle}
          >
            <span className="pi-configuration-heading">Thinking</span>
            {props.thinkingLevels.map((level) => {
              const selected = level === props.selectedThinking;
              return (
                <Button
                  aria-checked={selected}
                  className="pi-configuration-option"
                  data-thinking-level={level}
                  key={level}
                  role="menuitemradio"
                  size="sm"
                  variant="menuItem"
                  onClick={() => {
                    close(true);
                    if (!selected) props.onSelectThinking(level);
                  }}
                >
                  <span>{level}</span>
                  <Check
                    aria-hidden="true"
                    size={14}
                    strokeWidth={1.75}
                    visibility={selected ? "visible" : "hidden"}
                  />
                </Button>
              );
            })}
            {props.models.length > 0 ? (
              <>
                <div className="pi-configuration-divider" />
                <Button
                  ref={modelTriggerRef}
                  aria-expanded={modelMenuOpen}
                  aria-haspopup="menu"
                  className="pi-configuration-option model"
                  role="menuitem"
                  size="sm"
                  variant="menuItem"
                  onClick={() => openModelMenu(true)}
                  onMouseEnter={() => openModelMenu(false)}
                >
                  <span title={modelName}>{modelName}</span>
                  <ChevronRight
                    aria-hidden="true"
                    size={14}
                    strokeWidth={1.75}
                  />
                </Button>
                {modelMenuOpen ? (
                  <div
                    aria-label="Available Pi models"
                    className="pi-model-submenu"
                    ref={modelMenuRef}
                    role="menu"
                    style={submenuStyle}
                  >
                    <label className="pi-model-search">
                      <span className="sr-only">Search available models</span>
                      <input
                        aria-label="Search available models"
                        className="pi-model-search__input"
                        placeholder="Search models"
                        type="search"
                        value={query}
                        onChange={(event) => setQuery(event.target.value)}
                      />
                      {query.length > 0 ? (
                        <Button
                          aria-label="Clear model search"
                          className="pi-model-search__clear"
                          size="sm"
                          onClick={() => setQuery("")}
                        >
                          Clear
                        </Button>
                      ) : null}
                    </label>
                    {filteredModels.length === 0 ? (
                      <div className="pi-model-search__empty" role="status">
                        No matching models.
                      </div>
                    ) : (
                      filteredModels.map((model) => {
                        const selected =
                          model.id === props.selectedModel?.id &&
                          model.provider === props.selectedModel?.provider;
                        const label = modelPickerLabelParts(model);
                        const selectable = Boolean(model.provider);
                        return (
                          <Button
                            aria-checked={selected}
                            aria-label={
                              selectable
                                ? label.compact
                                : `${label.compact} (unavailable)`
                            }
                            className="pi-configuration-option model-choice"
                            data-model-id={model.id}
                            data-model-provider={model.provider}
                            disabled={!selectable}
                            key={`${model.provider ?? ""}/${model.id}`}
                            role="menuitemradio"
                            size="sm"
                            variant="menuItem"
                            onClick={() => {
                              close(true);
                              if (!selected && model.provider)
                                props.onSelectModel(model.provider, model.id);
                            }}
                          >
                            <span
                              className="pi-model-choice-label"
                              title={label.compact}
                            >
                              <span className="pi-model-choice-label__primary">
                                {label.primary}
                              </span>
                              {label.secondary !== undefined ? (
                                <span className="pi-model-choice-label__secondary">
                                  {label.secondary}
                                </span>
                              ) : null}
                            </span>
                            <Check
                              aria-hidden="true"
                              size={14}
                              strokeWidth={1.75}
                              visibility={selected ? "visible" : "hidden"}
                            />
                          </Button>
                        );
                      })
                    )}
                  </div>
                ) : null}
              </>
            ) : null}
          </div>
        </div>,
        document.body,
      )
    : null;

  return (
    <div className="pi-configuration-menu" ref={rootRef}>
      <Button
        ref={triggerRef}
        aria-expanded={open}
        aria-haspopup="menu"
        aria-label={`Model and thinking. Current model: ${modelName}. Current thinking: ${thinkingName}.`}
        className="pi-configuration-trigger"
        data-model-id={props.selectedModel?.id}
        data-model-provider={props.selectedModel?.provider}
        data-thinking-level={props.selectedThinking}
        disabled={props.disabled}
        size="sm"
        title={`Model: ${modelName}; thinking: ${thinkingName}`}
        onClick={() => {
          if (open) close();
          else setOpen(true);
        }}
      >
        <span className="pi-configuration-trigger__model" title={modelName}>
          {visibleModelName}
        </span>
        <span className="pi-configuration-trigger__thinking">
          {thinkingName}
        </span>
        <ChevronDown aria-hidden="true" size={13} strokeWidth={1.75} />
      </Button>
      {menus}
    </div>
  );
}
