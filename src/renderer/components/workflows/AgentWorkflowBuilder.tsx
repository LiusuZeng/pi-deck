import {
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactElement,
} from "react";
import {
  addRole,
  defaultAgentWorkflowDefinition,
  definitionJson,
  graphEdges,
  setLoopDecider,
  setManagedWorkers,
  setOrchestratorMode,
  validateBuildDraft,
  validateJsonDraft,
  workflowNodeLabel,
  workflowRoleTemplates,
  type WorkflowRole,
  type AgentWorkflowDefinition,
  type AgentWorkflowNode,
} from "../../workflows/agentWorkflowDefinition.js";
import { PiModelThinkingMenu } from "../PiModelThinkingMenu.js";
import { WorkflowConfirmationDialog } from "./WorkflowConfirmationDialog.js";
import { AgentWorkflowGraph } from "./AgentWorkflowGraph.js";

type View = "build" | "graph" | "json";
interface WorkflowThinkingChoice {
  id: string;
  label: string;
  disabled?: boolean;
  note?: string;
}
interface WorkflowModelChoice {
  provider?: string;
  id: string;
  label: string;
  disabled?: boolean;
  note?: string;
  thinkingChoices?: WorkflowThinkingChoice[];
}
export interface WorkflowScopeChoice {
  id: string;
  name: string;
}
export interface AgentWorkflowBuilderDraft {
  /** Canonical document currently shown by Build/Graph. */
  definition: AgentWorkflowDefinition;
  /** The original document used to decide whether Cancel needs confirmation. */
  baselineDefinition: AgentWorkflowDefinition;
  draft: string;
  selectedId: string;
  scopeWorkspaceId: string | null;
  /** The original scope used to decide whether Cancel needs confirmation. */
  baselineScopeWorkspaceId: string | null;
  /** Monotonic renderer-lifetime revision for an in-flight Save fence. */
  revision: number;
  view: View;
  /** A persistence failure must survive an in-app editor remount. */
  saveError?: string;
}
function initialDraftScope(
  initialDraft: AgentWorkflowBuilderDraft | undefined,
  initialScopeWorkspaceId: string | null | undefined,
): string | null {
  // null is an intentional global scope, not an absent fallback value.
  return initialDraft === undefined
    ? (initialScopeWorkspaceId ?? null)
    : initialDraft.scopeWorkspaceId;
}

function initialDraftBaselineScope(
  initialDraft: AgentWorkflowBuilderDraft | undefined,
  initialScopeWorkspaceId: string | null | undefined,
): string | null {
  // Old retained drafts may lack this field. New drafts always include it,
  // including a meaningful null baseline.
  return initialDraft !== undefined &&
    "baselineScopeWorkspaceId" in initialDraft
    ? initialDraft.baselineScopeWorkspaceId
    : (initialScopeWorkspaceId ?? null);
}

const modelChoiceValue = (
  choice: Pick<WorkflowModelChoice, "provider" | "id">,
) => [choice.provider, choice.id].filter(Boolean).join("/");
const presentation: Record<WorkflowRole, string> = {
  worker: "Agent task",
  decider: "Decision",
  orchestrator: "Coordinate tasks",
  human: "Approval / input",
};
const addAction: Record<WorkflowRole, string> = {
  worker: "Add agent task",
  decider: "Add decision",
  orchestrator: "Add coordination",
  human: "Add checkpoint",
};
const updateNode = (
  definition: AgentWorkflowDefinition,
  node: AgentWorkflowNode,
) => ({
  ...definition,
  nodes: definition.nodes.map((item) => (item.id === node.id ? node : item)),
});
const optional = (value: string) => value || undefined;
const destinationLabel = (
  definition: AgentWorkflowDefinition,
  target: AgentWorkflowDefinition["relationships"][number]["to"],
): string => {
  const node =
    "nodeId" in target
      ? definition.nodes.find((item) => item.id === target.nodeId)
      : undefined;
  return node
    ? workflowNodeLabel(definition, node)
    : "nodeId" in target
      ? "Unavailable step"
      : `End workflow: ${target.end}`;
};
const connectionLabel = (equals: boolean | string | undefined): string =>
  equals === undefined ? "On completion" : `When ${String(equals)}`;
const isCompactViewport = () =>
  typeof window !== "undefined" &&
  window.matchMedia?.("(max-width: 720px)").matches === true;
const focusableSelector =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), summary, [tabindex]:not([tabindex="-1"])';

function dialogFocusableElements(
  dialog: HTMLElement | null,
  ownerId: string,
): HTMLElement[] {
  const isFocusable = (element: HTMLElement) => {
    const closedDetails = element.closest("details:not([open])");
    return !closedDetails || element === closedDetails.querySelector("summary");
  };
  const contained = Array.from(
    dialog?.querySelectorAll<HTMLElement>(focusableSelector) ?? [],
  ).filter(isFocusable);
  // Menus are portalled to escape the inspector's overflow. Associate their
  // controls with this dialog so Tab cannot enter the document behind it.
  const portalled = Array.from(
    document.querySelectorAll<HTMLElement>("[data-pi-focus-boundary-owner]"),
  )
    .filter((portal) => portal.dataset.piFocusBoundaryOwner === ownerId)
    .flatMap((portal) =>
      Array.from(portal.querySelectorAll<HTMLElement>(focusableSelector)),
    )
    .filter(isFocusable);
  return [...contained, ...portalled];
}

/** Canonical agentWorkflow editor. Build mutations only update the canonical workflow document. */
export function AgentWorkflowBuilder(props: {
  initialDefinition?: AgentWorkflowDefinition;
  /** Renderer-lifetime state retained when in-app navigation unmounts the editor. */
  initialDraft?: AgentWorkflowBuilderDraft;
  onDraftChange?(draft: AgentWorkflowBuilderDraft): void;
  /** Active workspaces eligible for new scope selections. */
  workspaceChoices?: WorkflowScopeChoice[];
  /** null is global; a saved unavailable ID is retained while editing. */
  initialScopeWorkspaceId?: string | null;
  modelChoices?: WorkflowModelChoice[];
  thinkingChoices?: WorkflowThinkingChoice[];
  /** App-owned operation status for this retained editor session. */
  saving?: boolean;
  onSave(
    definition: AgentWorkflowDefinition,
    scopeWorkspaceId: string | null,
    draft: AgentWorkflowBuilderDraft,
  ): Promise<void> | void;
  onCancel(): void;
}): ReactElement {
  const [definition, setDefinition] = useState(
    () =>
      props.initialDraft?.definition ??
      props.initialDefinition ??
      defaultAgentWorkflowDefinition(),
  );
  const [view, setView] = useState<View>(
    () => props.initialDraft?.view ?? "build",
  );
  const [scopeWorkspaceId, setScopeWorkspaceId] = useState<string | null>(() =>
    initialDraftScope(props.initialDraft, props.initialScopeWorkspaceId),
  );
  const [selectedId, setSelectedId] = useState(
    () => props.initialDraft?.selectedId ?? definition.entryNodeId,
  );
  const [draft, setDraft] = useState(
    () => props.initialDraft?.draft ?? definitionJson(definition),
  );
  const [jsonError, setJsonError] = useState<string>();
  const [saveError, setSaveError] = useState<string | undefined>(
    () => props.initialDraft?.saveError,
  );
  const [showPicker, setShowPicker] = useState(false);
  const [pickerPlacement, setPickerPlacement] = useState<
    { side: "above" | "below"; maxHeight: number } | undefined
  >();
  const [buildConflictOpen, setBuildConflictOpen] = useState(false);
  const [discardOpen, setDiscardOpen] = useState(false);
  const [modeChange, setModeChange] = useState<
    | {
        ownerId: string;
        deciderId: string;
        deciderName: string;
        definition: string;
        revision: number;
        scopeWorkspaceId: string | null;
      }
    | undefined
  >();
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const [compactLayout, setCompactLayout] = useState(isCompactViewport);
  const inspectorId = useId();
  const inspectorTitleId = useId();
  const pickerRef = useRef<HTMLDivElement>(null);
  const addRef = useRef<HTMLButtonElement>(null);
  const inspectorRef = useRef<HTMLElement>(null);
  const inspectorCloseRef = useRef<HTMLButtonElement>(null);
  const originCardRef = useRef<HTMLButtonElement>(null);
  const previousCompactLayout = useRef(compactLayout);
  const initialFocus = useRef(0);
  const confirmationOpenerRef = useRef<HTMLElement | null>(null);
  const canonicalDraftRef = useRef(definitionJson(definition));
  // These values belong to the editing session, rather than to this component
  // mount.  App retains a draft while sidebar/workspace navigation unmounts us,
  // so recreating the baseline from the edited draft would make Cancel silently
  // discard real Build and scope changes after returning.
  const initialDefinitionRef = useRef(
    definitionJson(props.initialDraft?.baselineDefinition ?? definition),
  );
  const initialScopeRef = useRef(
    initialDraftBaselineScope(props.initialDraft, scopeWorkspaceId),
  );
  const draftRevisionRef = useRef(props.initialDraft?.revision ?? 0);
  const draftFingerprintRef = useRef<string | undefined>(undefined);
  const acceptedBaseline =
    props.initialDraft?.baselineDefinition ?? props.initialDefinition;
  // App accepts a deferred create/update without replacing a retained newer
  // draft. Consume that durable baseline without hydrating local Build/JSON
  // state, which must continue to represent edits made while Save was open.
  useLayoutEffect(() => {
    if (acceptedBaseline === undefined) return;
    initialDefinitionRef.current = definitionJson(acceptedBaseline);
    initialScopeRef.current = initialDraftBaselineScope(
      props.initialDraft,
      props.initialScopeWorkspaceId,
    );
  }, [acceptedBaseline, props.initialDraft, props.initialScopeWorkspaceId]);
  const selected =
    definition.nodes.find((node) => node.id === selectedId) ??
    definition.nodes[0]!;
  const selectedExecution =
    selected.role === "human" ? undefined : selected.execution;
  const selectedModelValue =
    selectedExecution?.model === "inherit"
      ? ""
      : (selectedExecution?.model ?? "");
  const selectedModelChoice = props.modelChoices?.find(
    (choice) => modelChoiceValue(choice) === selectedModelValue,
  );
  const availableThinkingChoices =
    selectedModelChoice?.thinkingChoices ?? props.thinkingChoices ?? [];
  const selectedThinkingValue =
    selectedExecution?.thinking === "inherit"
      ? ""
      : (selectedExecution?.thinking ?? "");
  const menuModels = (props.modelChoices ?? [])
    .filter((choice) => !choice.disabled && choice.provider)
    .map((choice) => ({
      id: choice.id,
      name: choice.label,
      provider: choice.provider,
    }));
  const selectedMenuModel =
    menuModels.find(
      (model) =>
        [model.provider, model.id].filter(Boolean).join("/") ===
        selectedModelValue,
    ) ??
    (() => {
      if (!selectedModelValue) return undefined;
      const separator = selectedModelValue.indexOf("/");
      return separator > 0
        ? {
            provider: selectedModelValue.slice(0, separator),
            id: selectedModelValue.slice(separator + 1),
            name: selectedModelValue,
          }
        : { id: selectedModelValue, name: selectedModelValue };
    })();
  const menuThinkingLevels = availableThinkingChoices
    .filter((choice) => !choice.disabled)
    .map((choice) => choice.id);
  const edges = useMemo(() => graphEdges(definition), [definition]);
  const buildValidation = useMemo(
    () => validateBuildDraft(definition),
    [definition],
  );
  const draftHasUnappliedChanges = useMemo(() => {
    const canonical = definitionJson(definition);
    // A Build update can render before its synchronizing effect updates draft.
    // That previous canonical text is not a user JSON edit.
    if (draft === canonical || draft === canonicalDraftRef.current)
      return false;
    const parsed = validateJsonDraft(draft).definition;
    return !parsed || definitionJson(parsed) !== canonical;
  }, [definition, draft]);
  const hasUnsavedChanges =
    draftHasUnappliedChanges ||
    definitionJson(definition) !== initialDefinitionRef.current ||
    scopeWorkspaceId !== initialScopeRef.current;
  const update = (
    next:
      | AgentWorkflowDefinition
      | ((current: AgentWorkflowDefinition) => AgentWorkflowDefinition),
  ): boolean => {
    if (draftHasUnappliedChanges) {
      confirmationOpenerRef.current = document.activeElement as HTMLElement;
      setBuildConflictOpen(true);
      return false;
    }
    setDefinition((current) =>
      typeof next === "function" ? next(current) : next,
    );
    setJsonError(undefined);
    return true;
  };
  const patch = (node: AgentWorkflowNode) =>
    update((current) => updateNode(current, node));
  // Keep a clean JSON view in lockstep with the canonical document, without
  // replacing unresolved JSON text after a Build mutation or failed save.
  useEffect(() => {
    const nextCanonical = definitionJson(definition);
    const previousCanonical = canonicalDraftRef.current;
    setDraft((current) => {
      if (current === previousCanonical) return nextCanonical;
      const parsed = validateJsonDraft(current).definition;
      return parsed && definitionJson(parsed) === previousCanonical
        ? nextCanonical
        : current;
    });
    canonicalDraftRef.current = nextCanonical;
  }, [definition]);
  useEffect(() => {
    const next = {
      definition,
      // Publish the session baseline, not a possibly stale prop snapshot.
      // A deferred completion can replace it while local Build/JSON remains
      // deliberately newer.
      baselineDefinition: JSON.parse(initialDefinitionRef.current),
      draft,
      selectedId,
      scopeWorkspaceId,
      baselineScopeWorkspaceId: initialScopeRef.current,
      view,
      ...(saveError === undefined ? {} : { saveError }),
    } satisfies Omit<AgentWorkflowBuilderDraft, "revision">;
    // Accepted persistence baselines arrive asynchronously from App. They
    // change Cancel semantics but are not user edits, so they must not advance
    // the save fence revision. All remaining fields are renderer-local edits.
    const fingerprint = JSON.stringify({
      definition,
      draft,
      selectedId,
      scopeWorkspaceId,
      view,
      ...(saveError === undefined ? {} : { saveError }),
    });
    if (
      draftFingerprintRef.current !== undefined &&
      draftFingerprintRef.current !== fingerprint
    ) {
      draftRevisionRef.current += 1;
    }
    draftFingerprintRef.current = fingerprint;
    props.onDraftChange?.({ ...next, revision: draftRevisionRef.current });
  }, [
    definition,
    draft,
    props.initialDefinition,
    props.initialDraft,
    props.initialScopeWorkspaceId,
    props.onDraftChange,
    saveError,
    scopeWorkspaceId,
    selectedId,
    view,
  ]);
  useEffect(() => {
    const media = window.matchMedia?.("(max-width: 720px)");
    const updateLayout = () => setCompactLayout(media?.matches === true);
    updateLayout();
    media?.addEventListener?.("change", updateLayout);
    return () => media?.removeEventListener?.("change", updateLayout);
  }, []);
  useLayoutEffect(() => {
    if (!showPicker) {
      setPickerPlacement(undefined);
      return;
    }
    const positionPicker = () => {
      const trigger = addRef.current;
      const picker = pickerRef.current?.querySelector<HTMLElement>(
        ".agent-workflow-step-picker",
      );
      if (!trigger || !picker) return;
      const gap = 8;
      const gutter = 8;
      const triggerBounds = trigger.getBoundingClientRect();
      const above = Math.max(0, triggerBounds.top - gap - gutter);
      const below = Math.max(
        0,
        window.innerHeight - triggerBounds.bottom - gap - gutter,
      );
      const height = picker.scrollHeight;
      const side = below >= height || below >= above ? "below" : "above";
      const maxHeight = side === "below" ? below : above;
      setPickerPlacement((current) =>
        current?.side === side && current.maxHeight === maxHeight
          ? current
          : { side, maxHeight },
      );
    };
    positionPicker();
    window.addEventListener("resize", positionPicker);
    document.addEventListener("scroll", positionPicker, true);
    return () => {
      window.removeEventListener("resize", positionPicker);
      document.removeEventListener("scroll", positionPicker, true);
    };
  }, [showPicker]);
  useEffect(() => {
    if (!showPicker) return;
    pickerRef.current
      ?.querySelectorAll<HTMLElement>('[role="menuitem"]')
      [initialFocus.current]?.focus();
    initialFocus.current = 0;
    const outside = (event: PointerEvent) => {
      if (!pickerRef.current?.contains(event.target as Node))
        setShowPicker(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        setShowPicker(false);
        addRef.current?.focus();
      }
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", escape);
    };
  }, [showPicker]);
  const restoreInspectorFocus = () => {
    const origin = originCardRef.current?.isConnected
      ? originCardRef.current
      : Array.from(
          document.querySelectorAll<HTMLButtonElement>(
            "[data-workflow-node-id]",
          ),
        ).find((card) => card.dataset.workflowNodeId === selected.id);
    (origin ?? addRef.current)?.focus();
  };
  useEffect(() => {
    if (inspectorOpen && compactLayout) inspectorCloseRef.current?.focus();
    else if (inspectorOpen && previousCompactLayout.current)
      restoreInspectorFocus();
    previousCompactLayout.current = compactLayout;
  }, [compactLayout, inspectorOpen, selectedId, view]);
  const closeInspector = () => {
    setInspectorOpen(false);
    restoreInspectorFocus();
  };
  const inspectorKeys = (event: ReactKeyboardEvent<HTMLElement>) => {
    if (event.key === "Escape") {
      event.preventDefault();
      closeInspector();
      return;
    }
    if (event.key !== "Tab") return;
    const focusable = dialogFocusableElements(
      inspectorRef.current,
      inspectorId,
    );
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    const active = document.activeElement as HTMLElement | null;
    if (!first || !last || active === null) return;
    const portalled = !inspectorRef.current?.contains(active);
    if (portalled && focusable.includes(active)) {
      // Browser tab order follows the body, not React's portal ownership.
      // Move every portal-originating Tab through the dialog's virtual order.
      event.preventDefault();
      const index = focusable.indexOf(active);
      const next =
        (index + (event.shiftKey ? -1 : 1) + focusable.length) %
        focusable.length;
      focusable[next]?.focus();
    } else if (event.shiftKey && active === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && active === last) {
      event.preventDefault();
      first.focus();
    }
  };
  const pickerKeys = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const items = Array.from(
      pickerRef.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ??
        [],
    );
    const index = items.indexOf(document.activeElement as HTMLElement);
    const next =
      event.key === "ArrowDown"
        ? (index + 1 + items.length) % items.length
        : event.key === "ArrowUp"
          ? (index - 1 + items.length) % items.length
          : event.key === "Home"
            ? 0
            : event.key === "End"
              ? items.length - 1
              : undefined;
    if (next !== undefined) {
      event.preventDefault();
      items[next]?.focus();
    }
  };
  const topLevel = definition.nodes.filter((node) => !node.managedBy);
  const relationshipDefinition = (
    from: string,
    equals: boolean | string | undefined,
    value: string,
  ): AgentWorkflowDefinition => {
    const existing = definition.relationships.find(
      (edge) =>
        edge.from === from &&
        (equals === undefined ? !edge.when : edge.when?.equals === equals),
    );
    if (!value)
      return {
        ...definition,
        relationships: definition.relationships.filter(
          (item) => item !== existing,
        ),
      };
    const to = value.startsWith("end:")
      ? { end: value.slice(4) }
      : { nodeId: value };
    const edge = {
      id: existing?.id ?? crypto.randomUUID(),
      from,
      ...(equals === undefined ? {} : { when: { equals } }),
      to,
    };
    return {
      ...definition,
      relationships: [
        ...definition.relationships.filter((item) => item !== existing),
        edge,
      ],
    } as AgentWorkflowDefinition;
  };
  const canSetRelationship = (
    from: string,
    equals: boolean | string | undefined,
    value: string,
  ): boolean =>
    validateBuildDraft(relationshipDefinition(from, equals, value)).repairable;
  const relationship = (
    from: string,
    equals: boolean | string | undefined,
    value: string,
  ) => {
    const next = relationshipDefinition(from, equals, value);
    if (validateBuildDraft(next).repairable) update(next);
  };
  const changeMode = (
    node: Extract<AgentWorkflowNode, { role: "orchestrator" }>,
    mode: "loop" | "fanout",
  ) => {
    if (node.config.mode === mode) return;
    if (draftHasUnappliedChanges) {
      confirmationOpenerRef.current = document.activeElement as HTMLElement;
      setBuildConflictOpen(true);
      return;
    }
    if (node.config.mode === "loop" && mode === "fanout") {
      const loopConfig = node.config as Extract<
        typeof node.config,
        { mode: "loop" }
      >;
      const decider = definition.nodes.find(
        (candidate) => candidate.id === loopConfig.decider,
      );
      if (decider) {
        confirmationOpenerRef.current = document.activeElement as HTMLElement;
        setModeChange({
          ownerId: node.id,
          deciderId: decider.id,
          deciderName: workflowNodeLabel(definition, decider),
          definition: definitionJson(definition),
          revision: draftRevisionRef.current,
          scopeWorkspaceId,
        });
        return;
      }
    }
    update(setOrchestratorMode(definition, node.id, mode));
  };
  const applyJsonDraft = (): AgentWorkflowDefinition | undefined => {
    const result = validateJsonDraft(draft);
    if (!result.definition) {
      setJsonError(result.error);
      setView("json");
      return undefined;
    }
    setDefinition(result.definition);
    setSelectedId(result.definition.entryNodeId);
    setJsonError(undefined);
    return result.definition;
  };
  const save = async () => {
    // The App registry is the synchronous source of truth; this visual guard
    // also covers a retained editor remount while the request is pending.
    if (props.saving) return;
    // A JSON draft is the current document whenever it differs semantically;
    // never persist an older Build snapshot behind the user's back.
    const result = validateJsonDraft(
      draftHasUnappliedChanges ? draft : definitionJson(definition),
    );
    if (!result.definition) {
      setSaveError(result.error);
      // Keep invalid Build edits where their inline guidance is visible. JSON
      // drafts retain their existing error and JSON-tab behavior.
      if (draftHasUnappliedChanges) {
        setJsonError(result.error);
        setView("json");
      } else {
        setView("build");
      }
      return;
    }
    // Keep Build in sync before persistence as well as passing the parsed
    // document to App.  Reserve the revision that the synchronizing draft
    // effect will publish, so App can distinguish a later edit from this Save.
    const appliesJson =
      definitionJson(result.definition) !== definitionJson(definition);
    const saveRevision = draftRevisionRef.current + (appliesJson ? 1 : 0);
    if (appliesJson) {
      setDefinition(result.definition);
      setSelectedId(result.definition.entryNodeId);
    }
    const saveDraft: AgentWorkflowBuilderDraft = {
      definition: result.definition,
      baselineDefinition: JSON.parse(initialDefinitionRef.current),
      draft,
      selectedId: result.definition.entryNodeId,
      scopeWorkspaceId,
      baselineScopeWorkspaceId: initialScopeRef.current,
      revision: saveRevision,
      view,
    };
    try {
      setSaveError(undefined);
      await props.onSave(result.definition, scopeWorkspaceId, saveDraft);
    } catch (error) {
      // App also records this in its retained draft, because this component may
      // have unmounted during a workspace switch before the request failed.
      setSaveError(error instanceof Error ? error.message : String(error));
    }
  };
  const relationshipValue = (equals: boolean | string | undefined): string => {
    const target = definition.relationships.find(
      (edge) =>
        edge.from === selected.id &&
        (equals === undefined ? !edge.when : edge.when?.equals === equals),
    )?.to;
    return target
      ? "nodeId" in target
        ? target.nodeId
        : `end:${target.end}`
      : "";
  };
  const destinationOptions = (
    equals: boolean | string | undefined,
    currentValue: string,
    includeEnd = true,
  ) => (
    <>
      {includeEnd &&
        ["completed", "rejected", "stopped"].map((end) => {
          const value = `end:${end}`;
          return canSetRelationship(selected.id, equals, value) ? (
            <option key={value} value={value}>
              End workflow: {end}
            </option>
          ) : null;
        })}
      {currentValue.startsWith("end:") &&
      !["end:completed", "end:rejected", "end:stopped"].includes(
        currentValue,
      ) ? (
        <option value={currentValue}>
          End workflow: {currentValue.slice(4)}
        </option>
      ) : null}
      {topLevel
        .filter(
          (node) =>
            node.id !== selected.id &&
            canSetRelationship(selected.id, equals, node.id),
        )
        .map((node) => (
          <option key={node.id} value={node.id}>
            {workflowNodeLabel(definition, node)}
          </option>
        ))}
    </>
  );
  const canClearRelationship = (equals: boolean | string | undefined) =>
    relationshipValue(equals) !== "" &&
    canSetRelationship(selected.id, equals, "");
  const inputBindingDefinition = (
    sourceNodeId: string,
    checked: boolean,
  ): AgentWorkflowDefinition => {
    const current = selected.inputBindings ?? [];
    const inputBindings = checked
      ? current.some((binding) => binding.sourceNodeId === sourceNodeId)
        ? current
        : [...current, { sourceNodeId, sourceValue: "finalOutput" as const }]
      : current.filter((binding) => binding.sourceNodeId !== sourceNodeId);
    return updateNode(definition, {
      ...selected,
      ...(inputBindings.length > 0
        ? { inputBindings }
        : { inputBindings: undefined }),
    } as AgentWorkflowNode);
  };
  const canSetInputBinding = (sourceNodeId: string, checked: boolean) =>
    validateBuildDraft(inputBindingDefinition(sourceNodeId, checked))
      .repairable;
  const inputSourceOptions = topLevel.filter(
    (node) => node.id !== selected.id && canSetInputBinding(node.id, true),
  );
  const setInputBinding = (sourceNodeId: string, checked: boolean) => {
    const next = inputBindingDefinition(sourceNodeId, checked);
    if (validateBuildDraft(next).repairable) update(next);
  };
  return (
    <div
      className="agent-workflow-builder"
      aria-busy={props.saving || undefined}
    >
      <header className="workflow-page-heading">
        <div>
          <button
            type="button"
            className="workflow-back-button"
            onClick={(event) => {
              if (hasUnsavedChanges) {
                confirmationOpenerRef.current = event.currentTarget;
                setDiscardOpen(true);
              } else props.onCancel();
            }}
            aria-expanded={discardOpen || undefined}
          >
            ← Agent Workflows
          </button>
          <h2>
            {props.initialDefinition
              ? `Edit ${props.initialDefinition.name}`
              : "New agent workflow"}
          </h2>
          <p>Add tasks, decisions, coordination, and checkpoints.</p>
        </div>
        <div className="workflow-heading-actions">
          <button
            type="button"
            className="workflow-secondary-button"
            onClick={(event) => {
              if (hasUnsavedChanges) {
                confirmationOpenerRef.current = event.currentTarget;
                setDiscardOpen(true);
              } else props.onCancel();
            }}
            aria-expanded={discardOpen || undefined}
          >
            Cancel
          </button>
          <button
            type="button"
            className="workflow-primary-button"
            onClick={() => void save()}
            disabled={props.saving}
          >
            {props.saving ? "Saving…" : "Save workflow"}
          </button>
        </div>
      </header>
      <div
        className="agent-workflow-tabs"
        role="tablist"
        aria-label="Workflow views"
      >
        {(["build", "graph", "json"] as View[]).map((item) => (
          <button
            key={item}
            type="button"
            role="tab"
            aria-selected={view === item}
            className={view === item ? "is-active" : ""}
            onClick={() => {
              setShowPicker(false);
              setView(item);
            }}
          >
            {item.toUpperCase()}
          </button>
        ))}
      </div>
      {view === "build" && (
        <div className="agent-workflow-build">
          <section
            className="agent-workflow-cards"
            aria-label="Workflow role cards"
          >
            <label className="workflow-field">
              <span>Workflow name</span>
              <input
                value={definition.name}
                onChange={(e) => {
                  const name = e.target.value;
                  update((current) => ({ ...current, name }));
                }}
              />
            </label>
            <label className="workflow-field workflow-scope-field">
              <span>Workflow scope</span>
              <select
                className="workflow-scope-select"
                aria-label="Workflow scope"
                value={scopeWorkspaceId ?? ""}
                onChange={(event) =>
                  setScopeWorkspaceId(event.target.value || null)
                }
              >
                <option value="">All workspaces (global)</option>
                {scopeWorkspaceId !== null &&
                  !props.workspaceChoices?.some(
                    (workspace) => workspace.id === scopeWorkspaceId,
                  ) && (
                    <option value={scopeWorkspaceId} disabled>
                      Saved workspace ({scopeWorkspaceId})
                    </option>
                  )}
                {(props.workspaceChoices ?? []).map((workspace) => (
                  <option key={workspace.id} value={workspace.id}>
                    {workspace.name}
                  </option>
                ))}
              </select>
              <small>Where this workflow is available.</small>
            </label>
            <label className="workflow-field">
              <span>Starts with</span>
              <select
                aria-label="Workflow starting step"
                value={definition.entryNodeId}
                onChange={(event) =>
                  update({ ...definition, entryNodeId: event.target.value })
                }
              >
                {definition.nodes
                  .filter((node) => !node.managedBy)
                  .map((node) => (
                    <option key={node.id} value={node.id}>
                      {node.name}
                    </option>
                  ))}
              </select>
              <small>The first step Pi Deck runs.</small>
            </label>
            <div ref={pickerRef} className="agent-workflow-add">
              <button
                ref={addRef}
                type="button"
                className="workflow-secondary-button"
                aria-haspopup="menu"
                aria-expanded={showPicker}
                onClick={() => setShowPicker((open) => !open)}
                onKeyDown={(e) => {
                  if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                    e.preventDefault();
                    initialFocus.current = e.key === "ArrowDown" ? 0 : 3;
                    setShowPicker(true);
                  }
                }}
              >
                + Add step
              </button>
              {showPicker && (
                <div
                  className={`agent-workflow-step-picker${pickerPlacement?.side === "above" ? " is-above" : ""}`}
                  role="menu"
                  aria-label="Choose step type"
                  style={
                    pickerPlacement === undefined
                      ? undefined
                      : { maxHeight: pickerPlacement.maxHeight }
                  }
                  onKeyDown={pickerKeys}
                >
                  {workflowRoleTemplates.map((role) => (
                    <button
                      key={role.id}
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        const next = addRole(definition, role.id);
                        if (update(next.definition))
                          setSelectedId(next.selectedId);
                        setShowPicker(false);
                      }}
                    >
                      <strong>{addAction[role.id]}</strong>
                      <small>{presentation[role.id]}</small>
                    </button>
                  ))}
                </div>
              )}
            </div>
            {definition.nodes.map((node, index) => (
              <button
                key={node.id}
                type="button"
                data-workflow-node-id={node.id}
                className={`agent-workflow-step-card ${selected.id === node.id ? "is-selected" : ""}`}
                aria-current={selected.id === node.id ? "step" : undefined}
                {...(compactLayout
                  ? {
                      "aria-controls": inspectorId,
                      "aria-expanded": selected.id === node.id && inspectorOpen,
                    }
                  : {})}
                onClick={(event) => {
                  originCardRef.current = event.currentTarget;
                  setSelectedId(node.id);
                  setInspectorOpen(true);
                }}
              >
                <span className="agent-workflow-card-heading">
                  <b>{index + 1}</b>
                  <i>
                    {presentation[node.role]}
                    {node.managedBy
                      ? " (managed)"
                      : node.id === definition.entryNodeId
                        ? " · Starts workflow"
                        : ""}
                  </i>
                </span>
                <span className="agent-workflow-card-title">
                  <strong>{node.name}</strong>
                  <span className="agent-workflow-card-action">
                    <span>Edit</span>
                    <span
                      className="agent-workflow-card-chevron"
                      aria-hidden="true"
                    >
                      ⌄
                    </span>
                  </span>
                </span>
                <small>
                  {node.role === "orchestrator"
                    ? `${node.config.mode}: ${node.config.agents.length} managed worker${node.config.agents.length === 1 ? "" : "s"}`
                    : node.role === "human"
                      ? `${node.config.interaction}: ${node.config.prompt}`
                      : node.role === "worker"
                        ? node.config.instructions
                        : node.config.question}
                </small>
                {edges
                  .filter((edge) => edge.from === node.id)
                  .map((edge) => (
                    <em key={`${edge.from}-${edge.to}-${edge.label}`}>
                      {edge.label === "then" ? "Next" : edge.label} →{" "}
                      {edge.to
                        ? (definition.nodes.find((n) => n.id === edge.to)
                            ?.name ?? "Unavailable step")
                        : `End workflow: ${edge.end ?? "completed"}`}
                    </em>
                  ))}
              </button>
            ))}
          </section>
          <aside
            ref={inspectorRef}
            id={inspectorId}
            className={`agent-workflow-inspector ${inspectorOpen ? "is-open" : ""}`}
            {...(compactLayout && inspectorOpen
              ? {
                  role: "dialog",
                  "aria-modal": true,
                  "aria-labelledby": inspectorTitleId,
                  onKeyDown: inspectorKeys,
                }
              : { "aria-label": "Focused role inspector" })}
          >
            <div className="agent-workflow-inspector-heading">
              <h3 id={inspectorTitleId}>{presentation[selected.role]}</h3>
              <button
                ref={inspectorCloseRef}
                type="button"
                className="agent-workflow-inspector-close"
                onClick={closeInspector}
              >
                Close inspector
              </button>
            </div>
            {buildValidation.guidance.length > 0 && (
              <p className="agent-workflow-validation" role="alert">
                {buildValidation.guidance[0]}
              </p>
            )}
            <label className="workflow-field">
              <span>Name</span>
              <input
                value={selected.name}
                onChange={(e) => {
                  const name = e.target.value;
                  const nodeId = selected.id;
                  update((current) => {
                    const node = current.nodes.find(
                      (item) => item.id === nodeId,
                    );
                    return node
                      ? updateNode(current, { ...node, name })
                      : current;
                  });
                }}
              />
            </label>
            {selected.role === "worker" && (
              <>
                <label className="workflow-field">
                  <span>Instructions</span>
                  <textarea
                    value={selected.config.instructions}
                    onChange={(e) =>
                      patch({
                        ...selected,
                        config: {
                          ...selected.config,
                          instructions: e.target.value,
                        },
                      })
                    }
                  />
                </label>
                <label className="workflow-field">
                  <span>Input (optional)</span>
                  <textarea
                    value={selected.config.input ?? ""}
                    onChange={(e) =>
                      patch({
                        ...selected,
                        config: {
                          ...selected.config,
                          input: optional(e.target.value),
                        },
                      })
                    }
                  />
                </label>
                <label className="workflow-field">
                  <span>Expected output (optional)</span>
                  <input
                    value={selected.config.expectedOutput ?? ""}
                    onChange={(e) =>
                      patch({
                        ...selected,
                        config: {
                          ...selected.config,
                          expectedOutput: optional(e.target.value),
                        },
                      })
                    }
                  />
                </label>
              </>
            )}
            {selected.role === "decider" && (
              <>
                <label className="workflow-field">
                  <span>Question</span>
                  <textarea
                    value={selected.config.question}
                    onChange={(e) =>
                      patch({
                        ...selected,
                        config: {
                          ...selected.config,
                          question: e.target.value,
                        },
                      })
                    }
                  />
                </label>
                <label className="workflow-field">
                  <span>Input (optional)</span>
                  <textarea
                    value={selected.config.input ?? ""}
                    onChange={(e) =>
                      patch({
                        ...selected,
                        config: {
                          ...selected.config,
                          input: optional(e.target.value),
                        },
                      })
                    }
                  />
                </label>
                <label className="workflow-field">
                  <span>True label</span>
                  <input
                    value={selected.config.trueLabel ?? ""}
                    placeholder="Yes"
                    onChange={(e) =>
                      patch({
                        ...selected,
                        config: {
                          ...selected.config,
                          trueLabel: optional(e.target.value),
                        },
                      })
                    }
                  />
                </label>
                <label className="workflow-field">
                  <span>False label</span>
                  <input
                    value={selected.config.falseLabel ?? ""}
                    placeholder="No"
                    onChange={(e) =>
                      patch({
                        ...selected,
                        config: {
                          ...selected.config,
                          falseLabel: optional(e.target.value),
                        },
                      })
                    }
                  />
                </label>
              </>
            )}
            {selected.role === "human" && (
              <>
                <label className="workflow-field">
                  <span>Interaction</span>
                  <select
                    value={selected.config.interaction}
                    onChange={(e) => {
                      const interaction = e.target.value as
                        | "input"
                        | "approval"
                        | "choice";
                      const config =
                        interaction === "choice"
                          ? {
                              interaction,
                              prompt: selected.config.prompt,
                              ...(selected.config.input
                                ? { input: selected.config.input }
                                : {}),
                              options: ["Option 1"],
                            }
                          : {
                              interaction,
                              prompt: selected.config.prompt,
                              ...(selected.config.input
                                ? { input: selected.config.input }
                                : {}),
                            };
                      update({
                        ...updateNode(definition, {
                          ...selected,
                          config,
                        } as AgentWorkflowNode),
                        relationships: definition.relationships.filter(
                          (edge) => edge.from !== selected.id,
                        ),
                      });
                    }}
                  >
                    <option value="input">Input</option>
                    <option value="approval">Approval</option>
                    <option value="choice">Choice</option>
                  </select>
                </label>
                <label className="workflow-field">
                  <span>Prompt</span>
                  <textarea
                    value={selected.config.prompt}
                    onChange={(e) =>
                      patch({
                        ...selected,
                        config: { ...selected.config, prompt: e.target.value },
                      } as AgentWorkflowNode)
                    }
                  />
                </label>
                <label className="workflow-field">
                  <span>Input (optional)</span>
                  <textarea
                    value={selected.config.input ?? ""}
                    onChange={(e) =>
                      patch({
                        ...selected,
                        config: {
                          ...selected.config,
                          input: optional(e.target.value),
                        },
                      } as AgentWorkflowNode)
                    }
                  />
                </label>
                {selected.config.interaction === "choice" && (
                  <label className="workflow-field">
                    <span>Choice options (one per line)</span>
                    <textarea
                      value={selected.config.options.join("\n")}
                      onChange={(e) => {
                        const options = e.target.value
                          .split("\n")
                          .map((option) => option.trim())
                          .filter(Boolean);
                        update({
                          ...updateNode(definition, {
                            ...selected,
                            config: { ...selected.config, options },
                          } as AgentWorkflowNode),
                          relationships: definition.relationships.filter(
                            (edge) =>
                              edge.from !== selected.id ||
                              !edge.when ||
                              (typeof edge.when.equals === "string" &&
                                options.includes(edge.when.equals)),
                          ),
                        });
                      }}
                    />
                  </label>
                )}
              </>
            )}
            {selected.role === "orchestrator" && (
              <>
                <label className="workflow-field">
                  <span>Mode</span>
                  <select
                    value={selected.config.mode}
                    onChange={(e) =>
                      changeMode(selected, e.target.value as "loop" | "fanout")
                    }
                  >
                    <option value="fanout">Fan-out</option>
                    <option value="loop">Loop</option>
                  </select>
                </label>
                <label className="workflow-field">
                  <span>Input (optional)</span>
                  <textarea
                    value={selected.config.input ?? ""}
                    onChange={(e) =>
                      patch({
                        ...selected,
                        config: {
                          ...selected.config,
                          input: optional(e.target.value),
                        },
                      } as AgentWorkflowNode)
                    }
                  />
                </label>
                <fieldset>
                  <legend>Managed workers (fixed list)</legend>
                  {definition.nodes
                    .filter(
                      (node) =>
                        node.role === "worker" &&
                        (!node.managedBy || node.managedBy === selected.id),
                    )
                    .map((node) => (
                      <label key={node.id} className="agent-workflow-check">
                        <input
                          type="checkbox"
                          checked={selected.config.agents.includes(node.id)}
                          disabled={
                            selected.config.agents.length === 1 &&
                            selected.config.agents.includes(node.id)
                          }
                          onChange={(e) =>
                            update(
                              setManagedWorkers(
                                definition,
                                selected.id,
                                e.target.checked
                                  ? [...selected.config.agents, node.id]
                                  : selected.config.agents.filter(
                                      (id) => id !== node.id,
                                    ),
                              ),
                            )
                          }
                        />
                        {node.name}
                      </label>
                    ))}
                  <p className="agent-workflow-policy">
                    Workers are owned exclusively. Removing an assigned worker
                    deletes it and its routes; at least one worker is required.
                  </p>
                  <p>
                    Derived fan-out worker count:{" "}
                    <strong>{selected.config.agents.length}</strong>
                  </p>
                </fieldset>
                {selected.config.mode === "loop" ? (
                  <>
                    <label className="workflow-field">
                      <span>Loop decider</span>
                      <select
                        value={selected.config.decider}
                        onChange={(e) =>
                          update(
                            setLoopDecider(
                              definition,
                              selected.id,
                              e.target.value,
                            ),
                          )
                        }
                      >
                        {definition.nodes
                          .filter(
                            (node) =>
                              node.role === "decider" &&
                              (!node.managedBy ||
                                node.managedBy === selected.id),
                          )
                          .map((node) => (
                            <option key={node.id} value={node.id}>
                              {node.name}
                            </option>
                          ))}
                      </select>
                    </label>
                    <label className="workflow-field">
                      <span>Maximum iterations</span>
                      <input
                        type="number"
                        min="1"
                        value={selected.config.maxIterations ?? ""}
                        onChange={(e) =>
                          patch({
                            ...selected,
                            config: {
                              ...selected.config,
                              maxIterations:
                                e.target.value === ""
                                  ? undefined
                                  : Number(e.target.value),
                            },
                          } as AgentWorkflowNode)
                        }
                      />
                    </label>
                  </>
                ) : (
                  <>
                    <label className="workflow-field">
                      <span>Maximum concurrency</span>
                      <input
                        type="number"
                        min="1"
                        value={selected.config.maxConcurrency ?? ""}
                        onChange={(e) =>
                          patch({
                            ...selected,
                            config: {
                              ...selected.config,
                              maxConcurrency:
                                e.target.value === ""
                                  ? undefined
                                  : Number(e.target.value),
                            },
                          } as AgentWorkflowNode)
                        }
                      />
                    </label>
                    <label className="workflow-field">
                      <span>Completion policy</span>
                      <select
                        value={selected.config.completion}
                        onChange={(e) =>
                          patch({
                            ...selected,
                            config: {
                              ...selected.config,
                              completion: e.target.value as "all" | "any",
                            },
                          } as AgentWorkflowNode)
                        }
                      >
                        <option value="all">All workers</option>
                        <option value="any">Any worker</option>
                      </select>
                    </label>
                  </>
                )}
              </>
            )}
            {!selected.managedBy && (
              <fieldset className="agent-workflow-connection-section">
                <legend>
                  <span>Workflow connection</span>
                  <small>Choose where this step sends work next.</small>
                </legend>
                {selected.role !== "human" && inputSourceOptions.length > 0 ? (
                  <fieldset className="agent-workflow-input-sources">
                    <legend>Input sources (optional)</legend>
                    <small>
                      Use the final output from selected earlier steps.
                    </small>
                    {inputSourceOptions.map((node) => (
                      <label key={node.id} className="agent-workflow-check">
                        <input
                          type="checkbox"
                          aria-label={`Use ${node.name} final output as input`}
                          checked={
                            selected.inputBindings?.some(
                              (binding) => binding.sourceNodeId === node.id,
                            ) ?? false
                          }
                          onChange={(event) =>
                            setInputBinding(node.id, event.target.checked)
                          }
                        />
                        {node.name}
                      </label>
                    ))}
                  </fieldset>
                ) : null}
                {definition.relationships
                  .filter((edge) => edge.from === selected.id)
                  .map((edge) => (
                    <p key={edge.id} className="agent-workflow-connection">
                      <span>
                        {connectionLabel(edge.when?.equals)} →{" "}
                        <strong>{destinationLabel(definition, edge.to)}</strong>
                      </span>{" "}
                      {canSetRelationship(edge.from, edge.when?.equals, "") ? (
                        <button
                          type="button"
                          onClick={() =>
                            relationship(edge.from, edge.when?.equals, "")
                          }
                        >
                          Remove
                        </button>
                      ) : null}
                    </p>
                  ))}
                {selected.role === "decider" ||
                (selected.role === "human" &&
                  selected.config.interaction === "approval") ? (
                  <>
                    <label className="workflow-field">
                      <span>
                        {selected.role === "human"
                          ? "Approved"
                          : (selected.config.trueLabel ?? "Yes")}{" "}
                        destination
                      </span>
                      <select
                        aria-label="True destination"
                        value={relationshipValue(true)}
                        onChange={(e) =>
                          relationship(selected.id, true, e.target.value)
                        }
                      >
                        {relationshipValue(true) === "" ? (
                          <option value="">Choose destination…</option>
                        ) : canClearRelationship(true) ? (
                          <option value="">
                            No destination (remove route)
                          </option>
                        ) : null}
                        {destinationOptions(true, relationshipValue(true))}
                      </select>
                    </label>
                    <label className="workflow-field">
                      <span>
                        {selected.role === "human"
                          ? "Rejected"
                          : (selected.config.falseLabel ?? "No")}{" "}
                        destination
                      </span>
                      <select
                        aria-label="False destination"
                        value={relationshipValue(false)}
                        onChange={(e) =>
                          relationship(selected.id, false, e.target.value)
                        }
                      >
                        {relationshipValue(false) === "" ? (
                          <option value="">Choose destination…</option>
                        ) : canClearRelationship(false) ? (
                          <option value="">
                            No destination (remove route)
                          </option>
                        ) : null}
                        {destinationOptions(false, relationshipValue(false))}
                      </select>
                    </label>
                  </>
                ) : selected.role === "human" &&
                  selected.config.interaction === "choice" ? (
                  <>
                    {selected.config.options.map((option) => (
                      <label className="workflow-field" key={option}>
                        <span>{option} destination</span>
                        <select
                          aria-label={`${option} destination`}
                          value={relationshipValue(option)}
                          onChange={(e) =>
                            relationship(selected.id, option, e.target.value)
                          }
                        >
                          {relationshipValue(option) === "" ? (
                            <option value="">Choose destination…</option>
                          ) : canClearRelationship(option) ? (
                            <option value="">
                              No destination (remove route)
                            </option>
                          ) : null}
                          {destinationOptions(
                            option,
                            relationshipValue(option),
                          )}
                        </select>
                      </label>
                    ))}
                  </>
                ) : (
                  <label className="workflow-field">
                    <span>Next step</span>
                    <select
                      aria-label="Choose the next workflow step"
                      value={relationshipValue(undefined)}
                      onChange={(e) =>
                        relationship(selected.id, undefined, e.target.value)
                      }
                    >
                      {relationshipValue(undefined) === "" ? (
                        <option value="">Choose next step…</option>
                      ) : canClearRelationship(undefined) ? (
                        <option value="">No next step (remove route)</option>
                      ) : null}
                      {destinationOptions(
                        undefined,
                        relationshipValue(undefined),
                      )}
                    </select>
                  </label>
                )}
              </fieldset>
            )}
            {selected.role !== "human" && (
              <details className="agent-workflow-inspector-section">
                <summary>
                  <span>Advanced execution settings</span>
                  <span
                    className="agent-workflow-section-chevron"
                    aria-hidden="true"
                  >
                    ⌄
                  </span>
                </summary>
                <div className="agent-workflow-execution-configuration">
                  <PiModelThinkingMenu
                    models={menuModels}
                    selectedModel={selectedMenuModel}
                    thinkingLevels={menuThinkingLevels}
                    selectedThinking={selectedThinkingValue || undefined}
                    disabled={false}
                    {...(compactLayout && inspectorOpen
                      ? { focusBoundaryOwnerId: inspectorId }
                      : {})}
                    onSelectModel={(provider, modelId) => {
                      const model = `${provider}/${modelId}`;
                      const nextChoice = props.modelChoices?.find(
                        (choice) => modelChoiceValue(choice) === model,
                      );
                      const nextThinkingChoices =
                        nextChoice?.thinkingChoices ??
                        props.thinkingChoices ??
                        [];
                      const thinkingUnsupported =
                        selectedThinkingValue !== "" &&
                        nextThinkingChoices.length > 0 &&
                        !nextThinkingChoices.some(
                          (choice) =>
                            choice.id === selectedThinkingValue &&
                            !choice.disabled,
                        );
                      patch({
                        ...selected,
                        execution: {
                          ...selected.execution,
                          model,
                          ...(thinkingUnsupported
                            ? { thinking: undefined }
                            : {}),
                        },
                      } as AgentWorkflowNode);
                    }}
                    onSelectThinking={(thinking) =>
                      patch({
                        ...selected,
                        execution: { ...selected.execution, thinking },
                      } as AgentWorkflowNode)
                    }
                  />
                  <span className="agent-workflow-policy">
                    {selectedModelValue || selectedThinkingValue
                      ? "Overrides Pi Deck defaults for this step."
                      : "Using Pi Deck defaults for this step."}
                  </span>
                  {selectedModelValue || selectedThinkingValue ? (
                    <button
                      type="button"
                      className="workflow-secondary-button"
                      onClick={() =>
                        patch({
                          ...selected,
                          execution: {
                            ...selected.execution,
                            model: undefined,
                            thinking: undefined,
                          },
                        } as AgentWorkflowNode)
                      }
                    >
                      Use Pi Deck defaults
                    </button>
                  ) : null}
                </div>
                <label className="workflow-field">
                  <span>Max attempts</span>
                  <input
                    type="number"
                    min="1"
                    value={selected.execution?.maxAttempts ?? ""}
                    onChange={(event) =>
                      patch({
                        ...selected,
                        execution: {
                          ...selected.execution,
                          maxAttempts: event.target.value
                            ? Number(event.target.value)
                            : undefined,
                        },
                      } as AgentWorkflowNode)
                    }
                  />
                </label>
              </details>
            )}
          </aside>
        </div>
      )}
      {view === "graph" && (
        <AgentWorkflowGraph
          definition={definition}
          selectedNodeId={selected.id}
          onSelectNode={(nodeId) => {
            originCardRef.current = null;
            setSelectedId(nodeId);
            setInspectorOpen(true);
            setView("build");
          }}
        />
      )}
      {view === "json" && (
        <section className="agent-workflow-json">
          <h3>JSON draft</h3>
          <p>
            Apply commits valid JSON to Build without saving. Save validates and
            persists the current JSON draft.
          </p>
          <textarea
            aria-label="Workflow JSON draft"
            rows={22}
            value={draft}
            onChange={(e) => {
              setDraft(e.target.value);
              setJsonError(undefined);
            }}
          />
          <div className="workflow-form-actions">
            <button
              type="button"
              onClick={() => setDraft(definitionJson(definition))}
            >
              Revert
            </button>
            <button
              type="button"
              onClick={() => void navigator.clipboard?.writeText(draft)}
            >
              Copy
            </button>
            <button
              type="button"
              onClick={() => {
                try {
                  setDraft(JSON.stringify(JSON.parse(draft), null, 2));
                } catch {
                  setJsonError("Invalid JSON.");
                }
              }}
            >
              Format
            </button>
            <button
              type="button"
              className="workflow-primary-button"
              onClick={() => void applyJsonDraft()}
            >
              Apply
            </button>
          </div>
          {jsonError && (
            <p className="workflow-error" role="alert">
              {jsonError}
            </p>
          )}
        </section>
      )}
      {buildConflictOpen && (
        <WorkflowConfirmationDialog
          title="Resolve JSON draft before editing Build"
          description={
            <p>
              Apply or discard the unresolved JSON draft before editing Build.
              Your Build change has not been made.
            </p>
          }
          opener={confirmationOpenerRef.current}
          onCancel={() => setBuildConflictOpen(false)}
        >
          <button
            type="button"
            data-workflow-confirmation-default
            onClick={() => {
              setBuildConflictOpen(false);
              setView("json");
            }}
          >
            Keep editing JSON
          </button>
          <button
            type="button"
            onClick={() => {
              if (applyJsonDraft()) {
                setBuildConflictOpen(false);
                setView("build");
              }
            }}
          >
            Apply JSON draft
          </button>
          <button
            type="button"
            onClick={() => {
              setDraft(definitionJson(definition));
              setJsonError(undefined);
              setBuildConflictOpen(false);
            }}
          >
            Discard JSON draft
          </button>
        </WorkflowConfirmationDialog>
      )}
      {discardOpen && (
        <WorkflowConfirmationDialog
          title="Discard unsaved changes?"
          description={<p>Discard unsaved Build and JSON changes?</p>}
          opener={confirmationOpenerRef.current}
          onCancel={() => setDiscardOpen(false)}
        >
          <button
            type="button"
            data-workflow-confirmation-default
            onClick={() => setDiscardOpen(false)}
          >
            Keep editing
          </button>
          <button type="button" onClick={props.onCancel}>
            Discard changes
          </button>
        </WorkflowConfirmationDialog>
      )}
      {modeChange && (
        <WorkflowConfirmationDialog
          title="Switch to Fan-out?"
          description={
            <p>
              Switching to Fan-out removes the loop decider “
              {modeChange.deciderName}”, including its question, settings, and
              affected routes.
            </p>
          }
          opener={confirmationOpenerRef.current}
          onCancel={() => setModeChange(undefined)}
        >
          <button
            type="button"
            data-workflow-confirmation-default
            onClick={() => setModeChange(undefined)}
          >
            Keep Loop
          </button>
          <button
            type="button"
            onClick={() => {
              const owner = definition.nodes.find(
                (node) =>
                  node.id === modeChange.ownerId &&
                  node.role === "orchestrator",
              );
              const loopOwner =
                owner?.role === "orchestrator" && owner.config.mode === "loop"
                  ? (owner as Extract<
                      AgentWorkflowNode,
                      { role: "orchestrator" }
                    >)
                  : undefined;
              if (
                draftRevisionRef.current === modeChange.revision &&
                scopeWorkspaceId === modeChange.scopeWorkspaceId &&
                definitionJson(definition) === modeChange.definition &&
                loopOwner?.config.mode === "loop" &&
                (
                  loopOwner.config as Extract<
                    typeof loopOwner.config,
                    { mode: "loop" }
                  >
                ).decider === modeChange.deciderId
              ) {
                update(
                  setOrchestratorMode(definition, modeChange.ownerId, "fanout"),
                );
              }
              setModeChange(undefined);
            }}
          >
            Switch to Fan-out
          </button>
        </WorkflowConfirmationDialog>
      )}
      {saveError && (
        <p className="workflow-error" role="alert">
          {saveError}
        </p>
      )}
    </div>
  );
}
