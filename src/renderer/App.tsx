import {
  lazy,
  memo,
  Suspense,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent,
  type DragEvent,
  type KeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactElement,
  type SyntheticEvent,
  type TouchEvent as ReactTouchEvent,
  type WheelEvent as ReactWheelEvent,
} from "react";
import appIconMark from "../../assets/branding/pi-deck-app-icon.svg";
import type {
  AppBootstrapState,
  AppSettings,
  AttachmentDraft,
  ChatCommandSummary,
  ChatListModelsResult,
  ChatMessage,
  ChatModelSummary,
  ChatRuntimeEvent,
  ChatRuntimeStatus,
  ChatSessionSummary,
  ChatSnapshot,
  DiagnosticsSummary,
  ProjectListResult,
  ProjectRef,
  WorkspaceListResult,
  WorkspaceRef as SharedWorkspaceRef,
  WorkspaceUsageResult,
  ThemePreference,
  MultitaskStateEvent,
  MultitaskTaskSummary,
  ParallelWorkerSettings,
  SavedAnswerDetail,
  WorkflowShutdownStatus,
} from "../shared/types.js";
import type { AgentWorkflowBuilderDraft } from "./components/workflows/AgentWorkflowBuilder.js";
import type {
  CanonicalNodeOccurrence,
  WorkflowDefinition,
  WorkflowRunEnvelope,
  WorkflowGraphSnapshot,
} from "../shared/agentWorkflowSchemas.js";
import type {
  WorkflowRun,
  WorkflowStepRun,
  WorkflowTransitionRun,
} from "../shared/workflowSchemas.js";
import {
  createIncrementalMarkdownParser,
  isAllowedExternalHref,
  parsePlainTextAutolinks,
  parseSafeMarkdown,
  type InlineToken,
  type MarkdownBlock,
} from "./markdown.js";
import {
  emptyOverlays,
  selectSidebarIndicator,
  type BaseSessionState,
  type SessionOverlays,
} from "./sessionState.js";
import {
  reconcileTimelineWithDurableUserMessages,
  reduceRuntimeEvent,
  toolDetailSectionsFromRuntimeEvent,
  toolTimelineItemFromRuntimeEvent,
  type PendingExtensionUiRequest,
  type SessionStatus,
  type SessionViewModel,
  type TimelineAttachment,
  type TimelineItem,
  type ToolDetailSection,
} from "./sessionRuntimeReducer.js";
import {
  createInterventionTimelineItem,
  interventionAccessibleLabel,
  interventionStatusLabel,
  interventionTypeLabel,
  markInterventionDeliveryUnconfirmed,
  markInterventionFailed,
  markInterventionQueued,
} from "./interventions.js";
import {
  classifyOpenAiCodexAuthFailure,
  isSuccessfulOpenAiCodexTerminalCompletion,
  isSuccessfulTerminalAssistantCompletion,
  isSuccessfulTerminalStatus,
  type FailureKind,
} from "./openaiCodexAuth.js";
import {
  captureSessionReconciliationIdentity,
  isSessionReconciliationIdentityCurrent,
  reconcileSessionWithRuntimeStatus as reconcileSessionWithRuntimeStatusInDomain,
  shouldReconcileSession as shouldReconcileSessionInDomain,
} from "./sessionRuntimeReconciliation.js";
import {
  loadAttachedSessionRecovery,
  projectAttachedSessionRecovery,
  reconcileRecoveredInterventionTimeline,
} from "./attachedSessionRecovery.js";
import {
  createDraftAfterWorkspaceActivation,
  draftDefaultsForWorkspace,
  emptyDraftModelConfiguration,
  type WorkspaceDraftDefaults,
} from "./draftDefaults.js";
import {
  RuntimeConfigurationRetiredError,
  RuntimeConfigurationTransactions,
} from "./configurationTransactions.js";
import {
  activeSessionLifecycle,
  inactiveSessionLifecycle,
  resolveSessionLifecycle,
  settleLifecycle,
  terminalSessionLifecycle,
  transitionSessionLifecycle,
} from "./sessionLifecycle.js";
import {
  clampThinkingLevel,
  eventHasUsageMetadata,
  extractTextContent,
  getContextWindowTokens,
  getMessageUsageFromEvent,
  mergeSessionUsageFromRuntimeStatus,
  mergeSessionUsageFromSnapshot,
  modelLabelForChatModel,
  modelLabelFromState,
  parseModelLabel,
  summarizeUsageByMessage,
  thinkingLevelsForModel,
  usageFromMessages,
  type MessageUsage,
  type UsageStats,
} from "./sessionUsageProjection.js";
import {
  canNavigatePromptHistoryDown,
  canNavigatePromptHistoryUp,
  initialPromptHistoryState,
  navigatePromptHistory,
  promptHistoryDirectionForKeyEvent,
  submittedPromptHistory,
  type PromptHistoryState,
} from "./promptHistory.js";
import { Button } from "./components/ui/Button.js";
import { IconButton } from "./components/ui/IconButton.js";
import { MultitaskControl } from "./components/multitask/MultitaskControl.js";
import { ParallelPromptSettings } from "./components/multitask/ParallelPromptSettings.js";
import { TaskSessionPanel } from "./components/multitask/TaskSessionPanel.js";
import {
  Archive,
  ArrowUp,
  Check,
  ChevronDown,
  ChevronRight,
  CircleAlert,
  CircleDot,
  Copy,
  CornerUpLeft,
  FolderOpen,
  Gauge,
  History,
  ListPlus,
  LoaderCircle,
  Monitor,
  Moon,
  PanelLeft,
  Paperclip,
  Play,
  RotateCcw,
  Search,
  Square,
  SquarePen,
  Sun,
  Trash2,
  Wrench,
  X,
  type LucideIcon,
} from "./components/ui/icons.js";
import { Menu } from "./components/ui/Menu.js";
import {
  attachmentTokens,
  fenceAttachmentOwnerTransfer,
  getOrCreateAttachmentOwnerGeneration,
  mergeAttachmentDrafts,
  releaseAttachmentOwner,
  releaseAttachmentTokens,
  transferAttachmentOwnership,
} from "./attachmentLifecycle.js";
import { RuntimeEventBuffer } from "./runtimeEventBuffer.js";
import {
  ComposerDraftPersistence,
  type ComposerDraftPersistenceResult,
  type ComposerDraftSessionIdentitySource,
  type ComposerSubmissionDestination,
  type PendingComposerSubmissionRecovery,
  type RestoredComposerDraft,
} from "./composerDraftPersistence.js";
import {
  buildActivityInbox,
  countActivityInboxItems,
  type ActivityItem,
  type ActivitySourceSession,
} from "./activityInbox.js";
import {
  collectSessionSoundRequests,
  createDefaultSessionSoundPlayer,
  hasEnabledSessionSound,
  normalizeSessionSoundSettings,
  type SessionSoundCue,
  type SessionSoundMemoryByKey,
  type SessionSoundPlayer,
  type SessionSoundSettings,
} from "./sessionSounds.js";
import {
  ActivityInbox,
  type ActivityInboxFilter,
} from "./components/ActivityInbox.js";
import { SavedAnswers } from "./components/SavedAnswers.js";
import {
  canApplyBootstrapSessionRefresh,
  canReportBootstrapSessionRefresh,
  isNavigationGenerationCurrent,
  nextNavigationGeneration,
} from "./navigationGeneration.js";
import {
  planSessionWorkspaceNavigation,
  staleWorkspaceSelectionCompensation,
} from "./sessionWorkspaceNavigation.js";
import {
  allWorkView,
  backToWorkView,
  isAllWorkPrimaryView,
  replaceSessionRouteId,
  savedAnswersView,
  sessionView,
  workflowView as workflowPrimaryView,
  workOriginForPrimaryView,
  workScopeForNewSession,
  workScopeLabel,
  workspaceWorkView,
  shouldFallbackToAllWorkAfterArchive,
  type PrimaryView,
  type WorkOrigin,
  type WorkScope,
  type WorkflowSurface,
} from "./primaryView.js";
import {
  PiModelThinkingMenu,
  nextMenuItemIndex,
} from "./components/PiModelThinkingMenu.js";
import {
  moveOutputRevisionTarget,
  outputRevisionTargetForSession,
  outputRevisionTargetKey,
  removeOutputRevisionTarget,
  type OutputRevisionTarget,
} from "./outputRevisionTargets.js";
import type {
  SubagentActivity,
  SubagentActivityChild,
} from "./subagentActivity.js";

interface SaveAnswerDialogState {
  requestId: string;
  runtimeId: string;
  assistantText: string;
  assistantMessageId?: string;
  title: string;
  target?: { outputId: string; expectedRevisionId: string };
  revisionTargetKey?: string;
  returnFocus: HTMLButtonElement;
}

const OUTPUT_REVISION_TARGETS_KEY = "pi-deck.output-revision-targets.v2";

function loadOutputRevisionTargets(): Record<string, OutputRevisionTarget> {
  try {
    const parsed = JSON.parse(
      window.localStorage.getItem(OUTPUT_REVISION_TARGETS_KEY) ?? "{}",
    ) as unknown;
    if (
      parsed === null ||
      typeof parsed !== "object" ||
      Array.isArray(parsed)
    ) {
      return {};
    }
    const result: Record<string, OutputRevisionTarget> = {};
    for (const [runtimeId, candidate] of Object.entries(parsed)) {
      if (
        candidate === null ||
        typeof candidate !== "object" ||
        Array.isArray(candidate)
      )
        continue;
      const value = candidate as Record<string, unknown>;
      if (
        typeof value.outputId === "string" &&
        typeof value.expectedRevisionId === "string" &&
        typeof value.title === "string" &&
        value.title.length > 0 &&
        value.title.length <= 240 &&
        typeof value.displayNumber === "number" &&
        Number.isInteger(value.displayNumber) &&
        value.displayNumber > 0
      ) {
        result[runtimeId] = {
          outputId: value.outputId,
          expectedRevisionId: value.expectedRevisionId,
          title: value.title,
          displayNumber: value.displayNumber,
        };
      }
    }
    return result;
  } catch {
    return {};
  }
}

const AgentWorkflowBuilder = lazy(() =>
  import("./components/workflows/AgentWorkflowBuilder.js").then((module) => ({
    default: module.AgentWorkflowBuilder,
  })),
);
const AgentWorkflowHome = lazy(() =>
  import("./components/workflows/AgentWorkflowHome.js").then((module) => ({
    default: module.AgentWorkflowHome,
  })),
);
const WorkflowOccurrenceRunView = lazy(() =>
  import("./components/workflows/WorkflowOccurrenceRunView.js").then(
    (module) => ({ default: module.WorkflowOccurrenceRunView }),
  ),
);
const LegacyWorkflowRunCompatibility = lazy(() =>
  import("./components/workflows/LegacyWorkflowRunCompatibility.js").then(
    (module) => ({ default: module.LegacyWorkflowRunCompatibility }),
  ),
);

function upsertCanonicalWorkflowRun(
  current: readonly WorkflowRunEnvelope[],
  run: WorkflowRunEnvelope,
): WorkflowRunEnvelope[] {
  const existing = current.find((item) => item.id === run.id);
  // Persisted revisions make delayed IPC responses and compatibility events
  // harmless: neither can replace a newer snapshot already rendered.
  if (existing && existing.revision >= run.revision) return [...current];
  return [run, ...current.filter((item) => item.id !== run.id)];
}

type WorkflowShutdownScheduler = "legacy" | "canonical";

function workflowShutdownStatusKey(
  scheduler: WorkflowShutdownScheduler,
  runId: string,
): string {
  return `${scheduler}:${runId}`;
}

function workflowActionErrorMessage(error: unknown, fallback: string): string {
  const message =
    error instanceof Error
      ? error.message
      : typeof error === "string"
        ? error
        : "";
  return message.trim() || fallback;
}

type CanonicalWorkflowMutationAction = "Retry" | "Stop" | "Answer";
type WorkflowMutationStateUpdater<T> = (update: (current: T) => T) => void;

interface CanonicalWorkflowMutationOptions {
  requestRef: { current: number };
  action: CanonicalWorkflowMutationAction;
  mutate(): Promise<WorkflowRunEnvelope>;
  refresh?(): Promise<WorkflowRunEnvelope>;
  setRuns: WorkflowMutationStateUpdater<WorkflowRunEnvelope[]>;
  setError: WorkflowMutationStateUpdater<string | undefined>;
}

/** A renderer-lifetime editor is owned by the workspace it was opened in. */
interface WorkflowBuilderEditor {
  /** Opaque App-owned identity for one Create/Edit editor lifetime. */
  sessionId: string;
  definition?: WorkflowDefinition;
  draft?: AgentWorkflowBuilderDraft;
}
type WorkflowBuilderEditors = Record<string, WorkflowBuilderEditor | undefined>;

function isCurrentWorkflowBuilderSave(
  editor: WorkflowBuilderEditor | undefined,
  editorSessionId: string,
  savedDraft: AgentWorkflowBuilderDraft,
): boolean {
  if (!editor?.draft || editor.sessionId !== editorSessionId) return false;
  if (editor.draft.revision === savedDraft.revision) return true;
  // Saving an unapplied JSON draft synchronously updates Build, whose retained
  // draft effect has not necessarily reached App before workspace navigation
  // unmounts the editor. That one-step lag is still the same user payload;
  // compare its text/scope without accepting a later edit.
  return (
    editor.draft.revision < savedDraft.revision &&
    editor.draft.draft === savedDraft.draft &&
    editor.draft.scopeWorkspaceId === savedDraft.scopeWorkspaceId
  );
}

function completeWorkflowBuilderSave(
  editors: WorkflowBuilderEditors,
  workspaceId: string,
  editorSessionId: string,
  savedDraft: AgentWorkflowBuilderDraft,
  savedWorkflow: WorkflowDefinition,
  savedScopeWorkspaceId: string | null,
): WorkflowBuilderEditors {
  const editor = editors[workspaceId];
  if (!editor || editor.sessionId !== editorSessionId) return editors;
  // An exact saved snapshot can retire normally. If the user kept editing
  // while persistence was pending, preserve that newer draft but attach the
  // newly allocated identity and durable baseline before unlatching Save.
  if (isCurrentWorkflowBuilderSave(editor, editorSessionId, savedDraft)) {
    const { [workspaceId]: _savedEditor, ...remaining } = editors;
    return remaining;
  }
  if (!editor.draft) return editors;
  return {
    ...editors,
    [workspaceId]: {
      ...editor,
      definition: savedWorkflow,
      draft: {
        ...editor.draft,
        baselineDefinition: savedWorkflow,
        baselineScopeWorkspaceId: savedScopeWorkspaceId,
      },
    },
  };
}

function retainWorkflowBuilderSaveFailure(
  editors: WorkflowBuilderEditors,
  workspaceId: string,
  editorSessionId: string,
  savedDraft: AgentWorkflowBuilderDraft,
  message: string,
): WorkflowBuilderEditors {
  const editor = editors[workspaceId];
  if (
    !editor?.draft ||
    !isCurrentWorkflowBuilderSave(editor, editorSessionId, savedDraft)
  )
    return editors;
  return {
    ...editors,
    [workspaceId]: {
      ...editor,
      // Use the validated snapshot so a remount presents its Build view from
      // the JSON document that the failed request actually attempted to save.
      draft: { ...savedDraft, saveError: message },
    },
  };
}

function retainWorkflowBuilderDraft(
  editors: WorkflowBuilderEditors,
  workspaceId: string,
  editorSessionId: string,
  draft: AgentWorkflowBuilderDraft,
): WorkflowBuilderEditors {
  const editor = editors[workspaceId];
  // A callback from an unmounted/replaced builder must not resurrect its
  // draft. Do not allocate a new editor map when the stable callback reports
  // the draft App already retains.
  if (editor?.sessionId !== editorSessionId) return editors;
  if (editor.draft && JSON.stringify(editor.draft) === JSON.stringify(draft))
    return editors;
  return { ...editors, [workspaceId]: { ...editor, draft } };
}

function withoutWorkflowBuilderEditor(
  editors: WorkflowBuilderEditors,
  workspaceId: string,
  editorSessionId: string,
): WorkflowBuilderEditors {
  if (editors[workspaceId]?.sessionId !== editorSessionId) return editors;
  const { [workspaceId]: _discardedEditor, ...remaining } = editors;
  return remaining;
}

/**
 * Serialize renderer ownership of canonical mutation completions. Main still
 * serializes the persisted run, but IPC calls can resolve in any order here;
 * only the latest renderer request may publish its run or error.
 */
async function executeCanonicalWorkflowMutation(
  options: CanonicalWorkflowMutationOptions,
): Promise<void> {
  const request = ++options.requestRef.current;
  try {
    const run = await options.mutate();
    options.setRuns((current) =>
      options.requestRef.current === request
        ? upsertCanonicalWorkflowRun(current, run)
        : current,
    );
    options.setError((current) =>
      options.requestRef.current === request ? undefined : current,
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (options.refresh !== undefined) {
      try {
        const refreshed = await options.refresh();
        options.setRuns((current) =>
          options.requestRef.current === request
            ? upsertCanonicalWorkflowRun(current, refreshed)
            : current,
        );
      } catch (refreshError) {
        options.setError((current) =>
          options.requestRef.current === request
            ? `${options.action} failed: ${message}. Could not refresh the latest run: ${refreshError instanceof Error ? refreshError.message : String(refreshError)}`
            : current,
        );
        return;
      }
      const stale =
        message.includes("Workflow run changed before") ||
        message.includes("Workflow run revision conflict");
      options.setError((current) =>
        options.requestRef.current === request
          ? stale
            ? `Run changed before ${options.action.toLowerCase()}. Review its latest status and try again.`
            : `${options.action} failed: ${message}`
          : current,
      );
      return;
    }
    options.setError((current) =>
      options.requestRef.current === request
        ? `${options.action} failed: ${message}`
        : current,
    );
  }
}

type LoadState =
  | { state: "loading" }
  | {
      state: "ready";
      version: string;
      settings: AppSettings;
      diagnostics: DiagnosticsSummary;
    }
  | { state: "error"; message: string };

type BackendMode = "fake" | "real";
type PromptDestination = "parent" | "newTaskSession";

type MessageTimelineItem = Extract<
  TimelineItem,
  { kind: "user" | "assistant" | "intervention" }
>;
type ActivityTimelineItem = Extract<
  TimelineItem,
  { kind: "thinking" | "tool" }
>;
type DiagnosticTimelineItem = Extract<TimelineItem, { kind: "diagnostic" }>;
type AgentActivityState = "running" | "completed" | "error";

type ActivityMilestone = {
  id: string;
  label: string;
  items: ActivityTimelineItem[];
  state: AgentActivityState;
};

type TimelinePresentationItem =
  | { kind: "message"; item: MessageTimelineItem }
  | {
      kind: "activity";
      id: string;
      items: ActivityTimelineItem[];
      state: AgentActivityState;
    }
  | { kind: "diagnostic"; item: DiagnosticTimelineItem };

function timelinePresentationItems(
  items: readonly TimelineItem[],
): TimelinePresentationItem[] {
  const presentationItems: TimelinePresentationItem[] = [];
  let pendingActivity: ActivityTimelineItem[] = [];

  function flushActivity(): void {
    const firstActivityItem = pendingActivity[0];
    if (firstActivityItem === undefined) {
      return;
    }
    const activityItems = pendingActivity;
    pendingActivity = [];
    presentationItems.push({
      kind: "activity",
      id: `agent-activity-${firstActivityItem.id}`,
      items: activityItems,
      state: agentActivityState(activityItems),
    });
  }

  items.forEach((item) => {
    if (isActivityTimelineItem(item)) {
      pendingActivity.push(item);
      return;
    }

    flushActivity();
    if (item.kind === "diagnostic") {
      presentationItems.push({ kind: "diagnostic", item });
      return;
    }
    presentationItems.push({ kind: "message", item });
  });

  flushActivity();
  return presentationItems;
}

type TimelinePresentationProjectorOptions = {
  onProjectRange?(startIndex: number, itemCount: number): void;
};

/**
 * Live runtime updates preserve immutable history and replace/append the
 * mutable tail. Reuse every completed presentation group before that
 * tail; snapshot/session replacements fail back to a full projection.
 */
function createTimelinePresentationProjector(
  options: TimelinePresentationProjectorOptions = {},
): { project(items: readonly TimelineItem[]): TimelinePresentationItem[] } {
  let previousSource: readonly TimelineItem[] = [];
  let previousPresentation: TimelinePresentationItem[] = [];

  return {
    project(items) {
      if (items.length === 0) {
        previousSource = items;
        previousPresentation = [];
        options.onProjectRange?.(0, 0);
        return [];
      }

      const previousTailStart = timelinePresentationTailStart(previousSource);
      const canReusePrefix =
        previousSource.length > 1 &&
        previousTailStart > 0 &&
        items.length >= previousTailStart &&
        items[0] === previousSource[0] &&
        items[previousTailStart - 1] === previousSource[previousTailStart - 1];
      const restartIndex = canReusePrefix ? previousTailStart : 0;
      options.onProjectRange?.(
        restartIndex,
        Math.max(0, items.length - restartIndex),
      );

      const projectedTail = timelinePresentationItems(
        items.slice(restartIndex),
      );
      const presentation = canReusePrefix
        ? [...previousPresentation.slice(0, -1), ...projectedTail]
        : projectedTail;
      previousSource = items;
      previousPresentation = presentation;
      return presentation;
    },
  };
}

function timelinePresentationTailStart(items: readonly TimelineItem[]): number {
  if (items.length === 0) return 0;
  let index = items.length - 1;
  if (!isActivityTimelineItem(items[index]!)) return index;
  while (index > 0 && isActivityTimelineItem(items[index - 1]!)) {
    index -= 1;
  }
  return index;
}

function isActivityTimelineItem(
  item: TimelineItem,
): item is ActivityTimelineItem {
  return item.kind === "thinking" || item.kind === "tool";
}

function agentActivityState(
  items: readonly ActivityTimelineItem[],
): AgentActivityState {
  if (items.some((item) => item.kind === "tool" && item.status === "error")) {
    return "error";
  }
  if (
    items.some(
      (item) =>
        (item.kind === "tool" && item.status === "running") ||
        (item.kind === "thinking" && item.streaming === true),
    )
  ) {
    return "running";
  }
  return "completed";
}

function latestActivityItem(
  items: readonly ActivityTimelineItem[],
): ActivityTimelineItem | undefined {
  return items[items.length - 1];
}

function shouldDefaultOpenActivityGroup(options: {
  group: Extract<TimelinePresentationItem, { kind: "activity" }>;
  sessionStatus: SessionStatus;
}): boolean {
  return (
    options.group.state !== "completed" || options.sessionStatus === "working"
  );
}

/**
 * Projects an execution trace into a short, readable narrative. Tool calls only
 * share a milestone when they are adjacent and represent the same operation;
 * this keeps ordering meaningful while collapsing repetitive file reads.
 */
function activityMilestones(
  items: readonly ActivityTimelineItem[],
): ActivityMilestone[] {
  const milestones: ActivityMilestone[] = [];

  items.forEach((item) => {
    const previous = milestones[milestones.length - 1];
    const canAppend =
      item.kind === "tool" &&
      item.subagentActivity === undefined &&
      previous !== undefined &&
      previous.items[0]?.kind === "tool" &&
      previous.items[0].subagentActivity === undefined &&
      toolActivityKey(previous.items[0]) === toolActivityKey(item) &&
      previous.state === toolActivityState(item);

    if (canAppend) {
      previous.items.push(item);
      return;
    }

    milestones.push({
      id: `activity-milestone-${item.id}`,
      label: activitySemanticLabel(item),
      items: [item],
      state:
        item.kind === "tool"
          ? toolActivityState(item)
          : thinkingActivityState(item),
    });
  });

  return milestones;
}

function toolActivityKey(
  item: Extract<ActivityTimelineItem, { kind: "tool" }>,
): string {
  const title = item.title.trim();
  return title.length === 0 || looksSerialized(title)
    ? "tool"
    : title
        .toLowerCase()
        .replace(/[_.-]+/g, " ")
        .trim();
}

function toolActivityState(
  item: Extract<ActivityTimelineItem, { kind: "tool" }>,
): AgentActivityState {
  if (item.status === "error") {
    return "error";
  }
  return item.status === "running" ? "running" : "completed";
}

function thinkingActivityState(
  item: Extract<ActivityTimelineItem, { kind: "thinking" }>,
): AgentActivityState {
  return item.streaming === true ? "running" : "completed";
}

function activityMilestoneLabel(milestone: ActivityMilestone): string {
  const count = milestone.items.length;
  if (count === 1) {
    return milestone.label;
  }
  return `${milestone.label} · ${count} raw steps`;
}

function activitySemanticLabel(item: ActivityTimelineItem): string {
  if (item.kind === "thinking") {
    return item.streaming === true
      ? "Reasoning about the task"
      : "Reasoned about the task";
  }
  if (item.delegatedStatus !== undefined) {
    return item.delegatedStatus.label;
  }

  const title = item.title.trim();
  if (title.length === 0 || looksSerialized(title)) {
    return "Used a tool";
  }

  const normalized = title
    .toLowerCase()
    .replace(/[_.-]+/g, " ")
    .trim();
  const semanticLabels: Record<string, string> = {
    bash: "Ran a shell command",
    command: "Ran a shell command",
    edit: "Updated files",
    "edit file": "Updated files",
    grep: "Searched the codebase",
    read: "Inspected files",
    "read file": "Inspected files",
    search: "Searched the codebase",
    subagent: "Delegated parallel work",
    tool: "Used a tool",
    write: "Updated files",
  };
  return semanticLabels[normalized] ?? `Used ${title}`;
}

function activityStepLabel(item: ActivityTimelineItem): string {
  if (item.kind === "thinking") {
    return item.streaming === true ? "Thinking…" : "Thought process";
  }
  if (item.delegatedStatus !== undefined) {
    return item.delegatedStatus.label;
  }

  const title = item.title.trim();
  if (title.length === 0 || looksSerialized(title)) {
    return "Tool";
  }

  const normalized = title
    .toLowerCase()
    .replace(/[_.-]+/g, " ")
    .trim();
  const knownLabels: Record<string, string> = {
    bash: "Bash",
    command: "Command",
    edit: "Edit",
    "edit file": "Edit file",
    grep: "Search",
    read: "Read",
    "read file": "Read file",
    search: "Search",
    subagent: "Subagent",
    tool: "Tool",
    write: "Write file",
  };
  return knownLabels[normalized] ?? title;
}

function activityStepSummary(item: ActivityTimelineItem): string | undefined {
  if (item.kind === "thinking") {
    return undefined;
  }

  if (item.delegatedStatus?.detail !== undefined) {
    return item.delegatedStatus.detail;
  }

  const summary = item.summary.trim();
  if (
    summary.length === 0 ||
    looksSerialized(summary) ||
    summary === item.details.trim() ||
    summary === item.title.trim()
  ) {
    return undefined;
  }
  return summary;
}

function looksSerialized(value: string): boolean {
  const trimmed = value.trim();
  return trimmed.startsWith("{") || trimmed.startsWith("[");
}

function activityInboxModelForPrimaryView(
  primaryView: PrimaryView,
  sources: readonly ActivitySourceSession[],
) {
  return primaryView.kind === "work" ? buildActivityInbox(sources) : undefined;
}

function useStableEvent<TArguments extends unknown[], TResult>(
  callback: (...args: TArguments) => TResult,
): (...args: TArguments) => TResult {
  const callbackRef = useRef(callback);
  useLayoutEffect(() => {
    callbackRef.current = callback;
  }, [callback]);
  return useMemo(
    () =>
      (...args: TArguments): TResult =>
        callbackRef.current(...args),
    [],
  );
}

/**
 * Activity has a canonical identity that does not depend on the current
 * workspace view. Keep this projection separate from chat-specific fields so
 * hidden runtimes and saved rows remain usable across workspace switches.
 */
function activitySourceSessions(
  sessions: readonly SessionViewModel[],
  workspaceNameById: Readonly<Record<string, string>>,
): ActivitySourceSession[] {
  return sessions.map((session) => ({
    id: session.id,
    workspaceId: session.workspaceId,
    ...(session.sessionFile !== undefined
      ? { sessionFile: session.sessionFile }
      : {}),
    ...(session.sessionId !== undefined
      ? { sessionId: session.sessionId }
      : {}),
    ...(session.runtimeBacked ? { runtimeId: session.id } : {}),
    title: session.title,
    workspaceName: workspaceNameById[session.workspaceId] ?? session.project,
    updatedAtMs: session.updatedAtMs,
    baseState: session.baseState,
    overlays: session.overlays,
    status: session.status,
    lifecycle: resolveSessionLifecycle(session),
    ...(session.completedAtMs !== undefined
      ? { completedAtMs: session.completedAtMs }
      : {}),
    ...(session.draftSession === true ? { draftSession: true } : {}),
    ...(session.lastError !== undefined
      ? { lastError: session.lastError }
      : {}),
    ...(session.failureKind === undefined
      ? {}
      : { failureKind: session.failureKind }),
    ...(session.archivedAtMs !== undefined
      ? { archivedAtMs: session.archivedAtMs }
      : {}),
  }));
}

function workspaceUsageRefreshRevision(
  workspaceId: string,
  sessions: readonly SessionViewModel[],
  archivedSessions: readonly SessionViewModel[],
): string {
  return [...sessions, ...archivedSessions]
    .filter((session) => session.workspaceId === workspaceId)
    .map((session) => {
      const key = session.sessionFile ?? session.sessionId ?? session.id;
      const phase = isSessionBusy(session) ? "busy" : "settled";
      return [
        key,
        phase,
        session.completedAtMs ?? "",
        session.archivedAtMs ?? "",
        session.runtimeBacked ? "runtime" : "saved",
      ].join(":");
    })
    .sort()
    .join("|");
}

function activitySessionForItem(
  sessions: readonly SessionViewModel[],
  item: ActivityItem,
): SessionViewModel | undefined {
  return sessions.find(
    (session) =>
      session.workspaceId === item.workspaceId &&
      ((item.sessionFile !== undefined &&
        session.sessionFile === item.sessionFile) ||
        (item.runtimeId !== undefined && session.id === item.runtimeId) ||
        (item.sessionId !== undefined &&
          session.sessionId === item.sessionId) ||
        (item.sessionFile === undefined &&
          item.runtimeId === undefined &&
          item.sessionId === undefined &&
          session.id === item.sessionKey)),
  );
}

function sessionForActivityItem(
  item: ActivityItem,
  workspace: WorkspaceRef,
): SessionViewModel {
  const id =
    item.runtimeId ?? item.sessionId ?? item.sessionFile ?? item.sessionKey;
  const projectId = projectIdForWorkspace(workspace);
  return {
    id,
    workspaceId: item.workspaceId,
    ...(item.sessionFile !== undefined
      ? { sessionFile: item.sessionFile }
      : {}),
    ...(item.sessionId !== undefined ? { sessionId: item.sessionId } : {}),
    title: item.title,
    project: workspace.name,
    projectPath: defaultWorkingDirectory(workspace) ?? "Unknown project",
    ...(projectId !== undefined ? { projectId } : {}),
    subtitle: item.sessionFile
      ? "Saved · click to resume"
      : "Idle · activity session",
    status: "idle",
    updatedAt: formatRelativeTime(item.updatedAtMs),
    updatedAtMs: item.updatedAtMs,
    ...(item.completedAtMs !== undefined
      ? { completedAtMs: item.completedAtMs }
      : {}),
    timeline: [],
    baseState: "idle",
    overlays: { ...emptyOverlays },
    runtimeBacked: item.runtimeId !== undefined,
    backendMode: "real",
    resumeBacked: item.sessionFile !== undefined,
  };
}

/**
 * Renderer-owned projection of the workspace contract.  It deliberately does
 * not use ProjectRef as its identity: a project is an authorized working
 * folder, whereas a workspace is a durable user-named grouping.
 */
type WorkspaceRef = SharedWorkspaceRef;
type WorkspaceListResultCompat = WorkspaceListResult;

function activeWorkflowScopeChoices(
  currentWorkspace: WorkspaceRef,
  workspaces: WorkspaceRef[],
  archivedWorkspaces: WorkspaceRef[],
): WorkspaceRef[] {
  const archivedIds = new Set(
    archivedWorkspaces.map((workspace) => workspace.id),
  );
  return [currentWorkspace, ...workspaces].filter(
    (workspace, index, choices) =>
      !archivedIds.has(workspace.id) &&
      choices.findIndex((candidate) => candidate.id === workspace.id) === index,
  );
}

/**
 * Keep the durable default workspace in renderer state, activity projections,
 * and creation ownership, but disclose it in workspace navigation only after
 * a user-named active workspace exists. The invalid fake fixture is not an
 * active workspace and must not defeat the default-only rule.
 */
function workspaceRowsForProgressiveDisclosure(
  workspaces: readonly WorkspaceRef[],
): WorkspaceRef[] {
  const activeWorkspaces = workspaces.filter(
    (workspace) => workspace.id !== invalidDemoWorkspace.id,
  );
  return activeWorkspaces.some((workspace) => workspace.isDefault !== true)
    ? activeWorkspaces
    : [];
}

type WorkspaceCapableApi = {
  workspaces?: {
    list?(): Promise<WorkspaceListResultCompat>;
    getActive?(): Promise<WorkspaceListResultCompat>;
    create?(request: {
      name: string;
      defaultProjectId?: string;
    }): Promise<WorkspaceListResultCompat>;
    update?(request: {
      workspaceId: string;
      name?: string;
      defaultProjectId?: string;
    }): Promise<WorkspaceListResultCompat>;
    select?(request: {
      workspaceId: string;
    }): Promise<WorkspaceListResultCompat>;
    archive?(request: {
      workspaceId: string;
    }): Promise<WorkspaceListResultCompat>;
    restore?(request: {
      workspaceId: string;
    }): Promise<WorkspaceListResultCompat>;
    addSession?(request: {
      workspaceId: string;
      sessionFile: string;
    }): Promise<unknown>;
    moveSession?(request: {
      sessionFile: string;
      toWorkspaceId: string;
    }): Promise<unknown>;
    renameSession?(request: {
      sessionFile: string;
      title: string;
    }): Promise<unknown>;
    removeSession?(request: {
      workspaceId: string;
      sessionFile: string;
    }): Promise<unknown>;
    archiveSession?(request: {
      workspaceId: string;
      sessionFile: string;
    }): Promise<unknown>;
    restoreSession?(request: {
      workspaceId: string;
      sessionFile: string;
    }): Promise<unknown>;
    listSessions?(request: {
      workspaceId: string;
      includeArchived?: boolean;
    }): Promise<{ sessions: ChatSessionSummary[] }>;
    listUnassignedSessions?(): Promise<{ sessions: ChatSessionSummary[] }>;
  };
  chat: {
    getSnapshot?(request?: { runtimeId?: string }): Promise<ChatSnapshot>;
    listSessions?(request?: {
      workspaceId?: string;
      projectId?: string;
    }): Promise<{
      sessions: ChatSessionSummary[];
    }>;
    createSession?(request?: {
      workspaceId?: string;
      projectId?: string;
      multitaskMode?: "sequential" | "parallel";
    }): Promise<ChatSnapshot>;
    resumeSession?(request: {
      workspaceId?: string;
      projectId?: string;
      sessionFile: string;
    }): Promise<ChatSnapshot>;
    deleteSession?(request: {
      workspaceId?: string;
      projectId?: string;
      sessionFile: string;
    }): Promise<unknown>;
    deleteAllSessions?(request?: {
      workspaceId?: string;
      projectId?: string;
    }): Promise<unknown>;
  };
};

interface ComposerDraftState {
  text: string;
  attachments: AttachmentDraft[];
  slashOpen: boolean;
}

type ComposerDraftsBySession = Record<string, ComposerDraftState | undefined>;

interface AttachmentSelectionIdentity {
  id: string;
  selectedPathToken: string;
}

interface SessionDeletionConfirmation {
  sessionId: string;
  sessionFile: string;
  workspaceId: string;
  projectId?: string;
  composerRevision: number;
  draftText: string;
  attachmentSelections: readonly AttachmentSelectionIdentity[];
  /** The one-use renderer owner that supplied the disclosed attachments. */
  attachmentOwnerId?: string;
  runtimeBacked: boolean;
  runtimeBusy: boolean;
}

interface BulkDeletionConfirmation {
  workspaceId: string;
  sessions: readonly SessionDeletionConfirmation[];
}

interface PendingTaskSubmission {
  text: string;
  attachments: AttachmentDraft[];
  timelineItemId: string;
  composerRevision: number;
}

type PendingTaskSubmissionsBySession = Record<
  string,
  PendingTaskSubmission | undefined
>;

type PendingComposerRecoveriesBySession = Record<
  string,
  PendingComposerSubmissionRecovery | undefined
>;

type WorkspaceDialogState =
  | { kind: "create" }
  | { kind: "rename"; workspaceId: string }
  | { kind: "archive"; workspaceId: string }
  | { kind: "unassigned" }
  | { kind: "move"; sessionId: string; workspaceId: string }
  | { kind: "renameSession"; sessionId: string }
  | { kind: "remove"; sessionId: string }
  | {
      kind: "delete";
      sessionId: string;
      confirmation: SessionDeletionConfirmation;
    }
  | { kind: "fork"; sessionId: string }
  | { kind: "deleteAll"; confirmation: BulkDeletionConfirmation }
  | undefined;

interface ModelOption {
  provider: string;
  id: string;
  displayName: string;
  supportsImages: boolean;
  supportsThinking: boolean;
  contextWindow?: string;
  unavailableReason?: string;
}

interface ThinkingOption {
  id: string;
  label: string;
  supported: boolean;
  note?: string;
}

interface WorkflowModelChoice {
  provider: string;
  id: string;
  label: string;
  disabled?: boolean;
  note?: string;
  thinkingChoices?: WorkflowThinkingChoice[];
}

interface WorkflowThinkingChoice {
  id: string;
  label: string;
  disabled?: boolean;
  note?: string;
}

interface SlashCommand {
  name: string;
  description: string;
  source: "extension" | "prompt template" | "skill";
  insertText?: string;
}

interface RuntimeCapabilities {
  activeModel?: ChatModelSummary | undefined;
  models?: ChatModelSummary[];
  thinkingLevels?: string[];
  commands?: SlashCommand[];
}

type RuntimeCapabilitiesById = Record<string, RuntimeCapabilities>;

const appStartedAt = Date.now();
const WORKING_SESSION_RECONCILE_AFTER_MS = 3_000;
const NO_VISIBLE_OUTPUT_NOTICE_MS = 3_000;
const RESTORED_ATTACHMENT_RESELECTION_MESSAGE =
  "Draft text was restored. Attachments are not retained across reload or restart; reselect them before sending.";
const modelOptions: ModelOption[] = [
  {
    provider: "anthropic",
    id: "claude-sonnet-4.5",
    displayName: "Claude Sonnet 4.5",
    supportsImages: true,
    supportsThinking: true,
    contextWindow: "200k",
  },
  {
    provider: "openai",
    id: "gpt-5-codex",
    displayName: "GPT-5 Codex",
    supportsImages: false,
    supportsThinking: true,
    contextWindow: "128k",
  },
  {
    provider: "local",
    id: "offline-placeholder",
    displayName: "Offline placeholder",
    supportsImages: false,
    supportsThinking: false,
    unavailableReason: "Unavailable until provider/auth setup is complete",
  },
];

const thinkingOptions: ThinkingOption[] = [
  { id: "off", label: "Off", supported: true },
  { id: "low", label: "Low", supported: true },
  { id: "medium", label: "Medium", supported: true },
  { id: "high", label: "High", supported: true },
  {
    id: "max",
    label: "Max",
    supported: false,
    note: "Unsupported by current model",
  },
];

const slashCommands: SlashCommand[] = [
  {
    name: "/skill:frontend-polish",
    description: "Apply frontend polish checklist to the current prompt.",
    source: "skill",
  },
  {
    name: "/review",
    description: "Prompt template returned by the active Pi worker.",
    source: "prompt template",
  },
  {
    name: "/extension:open-pr",
    description: "Extension command exposed by get_commands.",
    source: "extension",
  },
];

function nextSlashCommandIndex(
  key: string,
  activeIndex: number,
  commandCount: number,
): number | undefined {
  if (commandCount === 0) {
    return undefined;
  }

  const current = Math.min(Math.max(activeIndex, 0), commandCount - 1);
  if (key === "ArrowDown") {
    return (current + 1) % commandCount;
  }
  if (key === "ArrowUp") {
    return (current - 1 + commandCount) % commandCount;
  }
  if (key === "Home") {
    return 0;
  }
  if (key === "End") {
    return commandCount - 1;
  }
  return undefined;
}

const initialSessions: SessionViewModel[] = [
  {
    id: "session-active",
    workspaceId: "local-demo-workspace",
    workingDirectory: "Local demo project",
    title: "Local demo session",
    project: "Pi Deck",
    projectPath: "Local demo project",
    subtitle: "Idle · local demo backend",
    status: "idle",
    updatedAt: "Now",
    updatedAtMs: appStartedAt,
    baseState: "idle",
    overlays: { ...emptyOverlays },
    runtimeBacked: false,
    timeline: [
      {
        id: "welcome-user",
        kind: "user",
        content: "Build the first usable Pi Deck renderer shell.",
        createdAt: "09:41",
      },
      {
        id: "welcome-assistant",
        kind: "assistant",
        content:
          "# Welcome to Pi Deck\n\nThis is a chat-centered Electron renderer shell backed by sample data when no real backend is selected. Try sending a multiline prompt to see a streamed, sanitized markdown response.",
        createdAt: "09:42",
      },
      {
        id: "placeholder-tool",
        kind: "tool",
        title: "Tool output example",
        status: "collapsed",
        summary: "Tool activity appears as expandable cards in the timeline.",
        details: "Tool details appear here when expanded.",
        createdAt: "09:42",
      },
    ],
  },
  fixtureSession(
    "session-needs",
    "Extension approval request",
    "waitingForInput",
    {
      needsUserInput: true,
    },
  ),
  fixtureSession(
    "session-error",
    "Failed dependency install",
    "error",
    {},
    "Tool exited 1",
  ),
  fixtureSession("session-attach", "Opening old session", "attaching"),
  fixtureSession("session-compact", "Large refactor plan", "working", {
    compacting: true,
  }),
  fixtureSession("session-retry", "Provider retry", "working", {
    retrying: true,
  }),
  fixtureSession("session-tool", "Apply edit patch", "working", {
    toolRunning: true,
  }),
  fixtureSession("session-stream", "Streaming explanation", "working", {
    streaming: true,
  }),
  fixtureSession("session-queued", "Queued follow-ups", "idle", {
    localQueuedStartCount: 1,
    piQueuedSteeringCount: 1,
  }),
  fixtureSession("session-exited", "Closed session", "exited"),
  fixtureSession("session-unloaded", "Older unloaded session", "unloaded"),
];

const invalidRecentProject: ProjectRef = {
  id: "missing-demo",
  path: "Example deleted project",
  canonicalPath: "Example deleted project",
  displayName: "Deleted project",
  lastOpenedAt: appStartedAt - 86_400_000,
  invalidReason: "Project folder is missing or no longer readable.",
};

const invalidDemoWorkspace: WorkspaceRef = {
  id: "demo-deleted-workspace",
  name: "Deleted project",
  lastOpenedAt: invalidRecentProject.lastOpenedAt,
};

const loadingSession: SessionViewModel = {
  id: "loading-session",
  workspaceId: "pending-workspace",
  title: "Connecting to Pi…",
  project: "Pi Deck",
  projectPath: "Resolving backend session",
  subtitle: "Starting backend…",
  status: "starting",
  updatedAt: "Now",
  updatedAtMs: appStartedAt,
  baseState: "attaching",
  overlays: { ...emptyOverlays },
  runtimeBacked: false,
  backendMode: "real",
  timeline: [],
};

const fakeAttachmentFixture: AttachmentDraft[] = [
  {
    id: "fake-path-src",
    selectedPathToken: "token-src",
    fileName: "src/App.tsx",
    displayPath: "src/App.tsx",
    kind: "textFile",
    sendMode: "pathReference",
    outsideProject: false,
    status: "ready",
  },
  {
    id: "fake-image",
    selectedPathToken: "token-image",
    fileName: "screenshot.png",
    displayPath: "design/screenshot.png",
    mimeType: "image/png",
    kind: "image",
    sendMode: "imageInput",
    outsideProject: false,
    status: "ready",
  },
  {
    id: "fake-outside",
    selectedPathToken: "token-outside",
    fileName: "notes.pdf",
    displayPath: "/Users/example/Desktop/notes.pdf",
    kind: "binaryFile",
    sendMode: "pathReference",
    outsideProject: true,
    status: "ready",
    warning: "Outside selected project; referenced by absolute path only.",
  },
  {
    id: "fake-missing",
    selectedPathToken: "token-missing",
    fileName: "deleted.txt",
    displayPath: "docs/deleted.txt",
    kind: "textFile",
    sendMode: "pathReference",
    outsideProject: false,
    status: "missing",
    warning: "Deleted or unreadable; remove or reselect before sending.",
  },
];

export function App(): ReactElement {
  const [loadState, setLoadState] = useState<LoadState>({ state: "loading" });
  const [activityDiscoverySettled, setActivityDiscoverySettled] =
    useState(false);
  const [backendMode, setBackendMode] = useState<BackendMode>("real");
  const [sessions, setSessions] = useState<SessionViewModel[]>([]);
  const [selectedSessionId, setSelectedSessionId] = useState("");
  const [composerDrafts, setComposerDrafts] = useState<ComposerDraftsBySession>(
    {},
  );
  // Durable records are loaded before bootstrap but cannot write until their
  // stable workspace/session identities have been reconciled after readiness.
  const [composerDraftPersistenceReady, setComposerDraftPersistenceReady] =
    useState(false);
  const [pendingComposerRecoveries, setPendingComposerRecoveries] =
    useState<PendingComposerRecoveriesBySession>({});
  const [composerError, setComposerError] = useState<string | null>(null);
  const [saveAnswerDialog, setSaveAnswerDialog] =
    useState<SaveAnswerDialogState>();
  const [saveAnswerPending, setSaveAnswerPending] = useState(false);
  const [saveAnswerError, setSaveAnswerError] = useState<string>();
  const [outputRevisionTargets, setOutputRevisionTargets] = useState<
    Record<string, OutputRevisionTarget>
  >(loadOutputRevisionTargets);
  const [multitask, setMultitask] = useState<
    Record<string, MultitaskStateEvent>
  >({});
  const [workInParentOnce, setWorkInParentOnce] = useState<
    Record<string, boolean>
  >({});
  const [workerOverrides, setWorkerOverrides] = useState<
    Record<string, ParallelWorkerSettings>
  >({});
  // A task submission waits for main's planner. Keep that separate from the
  // parent runtime state: planning a child must not make the parent look busy.
  const [pendingTaskSubmissions, setPendingTaskSubmissions] =
    useState<PendingTaskSubmissionsBySession>({});
  const pendingTaskSubmissionsRef = useRef<PendingTaskSubmissionsBySession>({});
  const multitaskRef = useRef<Record<string, MultitaskStateEvent>>({});
  const workerSettingsGenerationRef = useRef<Record<string, number>>({});
  const [currentProject, setCurrentProject] = useState<ProjectRef>(() => ({
    id: "pending-project",
    path: "Resolving project…",
    canonicalPath: "",
    displayName: "Pi Deck",
    lastOpenedAt: appStartedAt,
  }));
  const [recentProjects, setRecentProjects] = useState<ProjectRef[]>([]);
  const [currentWorkspace, setCurrentWorkspace] = useState<WorkspaceRef>(() =>
    workspaceFromLegacyProject({
      id: "pending-workspace",
      path: "",
      canonicalPath: "",
      displayName: "Pi Deck",
      lastOpenedAt: appStartedAt,
    }),
  );
  const [workspaces, setWorkspaces] = useState<WorkspaceRef[]>([]);
  const [archivedWorkspaces, setArchivedWorkspaces] = useState<WorkspaceRef[]>(
    [],
  );
  const [archivedSessions, setArchivedSessions] = useState<SessionViewModel[]>(
    [],
  );
  const [workspaceUsageById, setWorkspaceUsageById] = useState<
    Record<string, WorkspaceUsageResult>
  >({});
  const [showArchived, setShowArchived] = useState(false);
  const [workspaceDialog, setWorkspaceDialog] =
    useState<WorkspaceDialogState>(undefined);
  const [unassignedSessions, setUnassignedSessions] = useState<
    ChatSessionSummary[]
  >([]);
  const [workspaceDialogBusy, setWorkspaceDialogBusy] = useState(false);
  const workspaceDialogBusyRef = useRef(false);
  const [unassignedSessionsLoading, setUnassignedSessionsLoading] =
    useState(false);
  const [selectedModelId, setSelectedModelId] = useState(
    modelOptions[0]?.id ?? "",
  );
  const [selectedThinking, setSelectedThinking] = useState("medium");
  const [realCapabilitiesByRuntime, setRealCapabilitiesByRuntime] =
    useState<RuntimeCapabilitiesById>({});
  const [projectModelConfiguration, setProjectModelConfiguration] =
    useState<ChatListModelsResult>(emptyDraftModelConfiguration);
  const configurationTransactionsRef = useRef(
    new RuntimeConfigurationTransactions<ChatSnapshot>(),
  );
  const [configurationPendingByRuntime, setConfigurationPendingByRuntime] =
    useState<Record<string, boolean>>({});
  const [configurationUncertainByRuntime, setConfigurationUncertainByRuntime] =
    useState<Record<string, boolean>>({});
  const projectModelConfigurationRef = useRef<WorkspaceDraftDefaults>(
    new Map([[currentWorkspace.id, projectModelConfiguration]]),
  );
  // Rehomed drafts can need inventory from a workspace that is not the active
  // view. Share that probe with first-send so image validation waits for real
  // target evidence instead of treating an empty target cache as unsupported.
  const projectModelDiscoveryByWorkspaceRef = useRef<
    Map<string, WorkspaceModelDiscovery>
  >(new Map());
  // A first-send attempt owns the draft synchronously through discovery,
  // materialization, and rollback. Its token rejects stale continuations.
  const draftStartAttemptsRef = useRef(new Map<string, string>());
  const projectModelConfigurationRequestRef = useRef(new Map<string, number>());
  const nextProjectModelConfigurationRequestRef = useRef(0);
  const [sidebarVisible, setSidebarVisible] = useState(() =>
    loadSidebarVisiblePreference(),
  );
  const [primaryView, setPrimaryView] = useState<PrimaryView>(() =>
    allWorkView(),
  );
  // Work filters and search are renderer-lifetime presentation state. Keep
  // each scope independent without adding UI state to session/origin contracts.
  const [activityFiltersByScope, setActivityFiltersByScope] = useState<
    Record<string, ActivityInboxFilter>
  >({});
  const [activitySearchQueriesByScope, setActivitySearchQueriesByScope] =
    useState<Record<string, string>>({});
  const [workflowDefinitions, setWorkflowDefinitions] = useState<
    WorkflowDefinition[]
  >([]);
  const [workflowScopes, setWorkflowScopes] = useState<
    Record<string, string | null>
  >({});
  const [workflowOccurrenceRuns, setWorkflowOccurrenceRuns] = useState<
    WorkflowRunEnvelope[]
  >([]);
  const [workflowShutdownStatuses, setWorkflowShutdownStatuses] = useState<
    Record<string, WorkflowShutdownStatus>
  >({});
  const [workflowGraphSnapshot, setWorkflowGraphSnapshot] = useState<
    WorkflowGraphSnapshot | undefined
  >();
  const [legacyWorkflowRuns, setLegacyWorkflowRuns] = useState<WorkflowRun[]>(
    [],
  );
  // Renderer-lifetime only: sidebar navigation may unmount the lazy editor,
  // but must not silently discard its unresolved Build or JSON draft. Keep
  // editors per workspace so returning to one cannot revive another's edits.
  const [workflowBuilderEditors, setWorkflowBuilderEditors] =
    useState<WorkflowBuilderEditors>({});
  const workflowBuilderEditorsRef = useRef<WorkflowBuilderEditors>({});
  // This registry deliberately is not retained with the draft. It is acquired
  // before navigation or IPC so a remount of the same editor cannot submit a
  // second request in the same event turn.
  const workflowBuilderSaveOperations = useRef(new Map<string, symbol>());
  const [workflowBuilderSavePending, setWorkflowBuilderSavePending] = useState<
    Record<string, true>
  >({});
  const replaceWorkflowBuilderEditors = useCallback(
    (update: (current: WorkflowBuilderEditors) => WorkflowBuilderEditors) => {
      const next = update(workflowBuilderEditorsRef.current);
      workflowBuilderEditorsRef.current = next;
      setWorkflowBuilderEditors(next);
    },
    [],
  );
  const workflowBuilderEditorSessionSequence = useRef(0);
  const workflowBuilderEditor = workflowBuilderEditors[currentWorkspace.id];
  const [workflowOccurrenceRunId, setWorkflowOccurrenceRunId] = useState<
    string | undefined
  >();
  const [legacyWorkflowRunId, setLegacyWorkflowRunId] = useState<string>();
  const [workflowLoading, setWorkflowLoading] = useState(false);
  const [workflowError, setWorkflowError] = useState<string | undefined>();
  // A failed stale canonical mutation must not surface after a newer
  // workflow mutation succeeds while its refresh request is still in flight.
  const workflowMutationRequest = useRef(0);
  const [usageStatsVisible, setUsageStatsVisible] = useState(() =>
    loadUsageStatsVisiblePreference(),
  );
  const [appearanceTheme, setAppearanceTheme] =
    useState<ThemePreference>("system");
  const [appearanceThemePending, setAppearanceThemePending] = useState(false);
  const appearanceThemePendingRef = useRef(false);
  const [sessionSoundSettingsPending, setSessionSoundSettingsPending] =
    useState(false);
  const sessionSoundSettingsPendingRef = useRef(false);
  const sessionSoundMemoryByKey = useRef<SessionSoundMemoryByKey>({});
  const sessionSoundPlayerRef = useRef<SessionSoundPlayer | undefined>(
    undefined,
  );
  const [uiMessage, setUiMessage] = useState(
    "Starting Pi Deck and resolving the active backend session.",
  );
  const [openAiCodexResumeInFlight, setOpenAiCodexResumeInFlight] = useState<
    string | undefined
  >();
  const openAiCodexResumeInFlightRef = useRef(false);
  // closeSession intentionally terminates its child process. Ignore that
  // expected worker_exit while converting the row to a resumable saved session.
  const intentionallyClosingRuntimeIds = useRef(new Set<string>());
  // A stale/missed lifecycle event may need recovery, but never let repeated
  // renders fan out duplicate status requests for the same runtime.
  const reconcilingRuntimeIds = useRef(new Set<string>());
  const attachedRecoveryRequests = useRef(new Map<string, Promise<void>>());
  const attachedRecoveryGenerations = useRef(new Map<string, number>());
  const attachedRecoveryEvents = useRef(new Map<string, ChatRuntimeEvent[]>());
  const rendererDisposedRef = useRef(false);
  const sessionsRef = useRef<SessionViewModel[]>([]);
  const workspacesRef = useRef<WorkspaceRef[]>([]);
  const composerDraftsRef = useRef<ComposerDraftsBySession>({});
  const composerDraftPersistenceRef = useRef<
    ComposerDraftPersistence | undefined
  >(undefined);
  if (composerDraftPersistenceRef.current === undefined) {
    composerDraftPersistenceRef.current = new ComposerDraftPersistence(
      rendererComposerDraftStorage(),
    );
  }
  const composerDraftPersistenceWarningRef = useRef(new Set<string>());
  const attachmentReselectionSessionIdsRef = useRef(new Set<string>());
  const composerRevisionBySessionRef = useRef(new Map<string, number>());
  const nextComposerRevisionRef = useRef(0);
  const promptHistoryStateRef = useRef<PromptHistoryState>(
    initialPromptHistoryState(),
  );
  // Stable session IDs can reappear after project switches/reloads, so each
  // composer incarnation gets a unique, one-use attachment owner generation.
  const attachmentOwnersBySession = useRef(new Map<string, string>());
  const blockedAttachmentOwnerIds = useRef(new Set<string>());
  const selectedSessionIdRef = useRef(selectedSessionId);
  const currentProjectRef = useRef(currentProject);
  const currentWorkspaceRef = useRef(currentWorkspace);
  const backendModeRef = useRef<BackendMode>("real");
  // Route commits from workspace activation, resume, and draft materialization
  // may resolve after a newer user navigation. Keep this token separate from
  // session-list freshness so stale completions cannot steal the visible
  // route, while their runtime/session state can still be retained.
  const navigationGeneration = useRef(0);
  const latestWorkspaceSelectionTarget = useRef(currentWorkspace.id);
  const workspaceSelectionQueue = useRef<Promise<void>>(Promise.resolve());
  const pendingActivityFocusItemId = useRef<string | null | undefined>(
    undefined,
  );
  // Work is remounted for a session drill-in; retain its viewport only for the
  // renderer lifetime and independently for each visible scope.
  const activityScrollTopByScope = useRef(new Map<string, number>());
  const lastOpenedActivityItemId = useRef<string | undefined>(undefined);
  const sessionListGeneration = useRef(0);

  // One current saved-session scan owns the Work discovery status. A
  // superseding scan must make pending visible immediately, while an obsolete
  // completion must not settle the newer owner.
  function beginActivityDiscovery(): number {
    const request = ++sessionListGeneration.current;
    setActivityDiscoverySettled(false);
    return request;
  }

  function settleActivityDiscovery(request: number): void {
    if (
      !rendererDisposedRef.current &&
      request === sessionListGeneration.current
    ) {
      setActivityDiscoverySettled(true);
    }
  }

  const reconciliationRetryTimers = useRef(new Map<string, number>());
  const reconciliationRetryAttempts = useRef(new Map<string, number>());
  const onRecoverChatTimelineSession = useStableEvent(
    handleRecoverSelectedSession,
  );
  const onRespondToChatTimelineExtensionUi = useStableEvent(
    handleExtensionUiResponse,
  );
  const onRetryChatTimelineSession = useStableEvent(handleRetrySelectedSession);
  const onCopyChatTimelineDiagnostics = useStableEvent(() => {
    void handleCopySelectedDiagnostics();
  });
  sessionsRef.current = sessions;
  workspacesRef.current = workspaces;
  composerDraftsRef.current = composerDrafts;

  useEffect(() => {
    const liveRuntimeIds = new Set(
      sessions
        .filter((session) => session.runtimeBacked)
        .map((session) => session.id),
    );
    configurationTransactionsRef.current.retireMissing(liveRuntimeIds);
    // A transaction still reports terminal pending cleanup after retirement.
    // Drop that runtime's UI state first so its late callback cannot recreate
    // a detached row or leak stale busy/uncertain state into a future view.
    const retainLiveConfigurationState = (
      current: Record<string, boolean>,
    ): Record<string, boolean> => {
      const next = Object.fromEntries(
        Object.entries(current).filter(([runtimeId]) =>
          liveRuntimeIds.has(runtimeId),
        ),
      );
      return Object.keys(next).length === Object.keys(current).length
        ? current
        : next;
    };
    setConfigurationPendingByRuntime(retainLiveConfigurationState);
    setConfigurationUncertainByRuntime(retainLiveConfigurationState);
  }, [sessions]);
  pendingTaskSubmissionsRef.current = pendingTaskSubmissions;
  multitaskRef.current = multitask;
  selectedSessionIdRef.current = selectedSessionId;
  currentProjectRef.current = currentProject;
  currentWorkspaceRef.current = currentWorkspace;

  function beginProjectModelConfigurationRequest(workspaceId: string): number {
    const request = ++nextProjectModelConfigurationRequestRef.current;
    projectModelConfigurationRequestRef.current.set(workspaceId, request);
    return request;
  }

  function commitProjectModelConfiguration(
    workspaceId: string,
    configuration: ChatListModelsResult,
    request?: number,
  ): boolean {
    if (
      rendererDisposedRef.current ||
      (request !== undefined &&
        !isCurrentWorkspaceModelConfigurationRequest(
          projectModelConfigurationRequestRef.current,
          workspaceId,
          request,
        ))
    ) {
      return false;
    }
    if (request === undefined) {
      beginProjectModelConfigurationRequest(workspaceId);
    }
    const next = new Map(projectModelConfigurationRef.current);
    next.set(workspaceId, configuration);
    projectModelConfigurationRef.current = next;
    if (currentWorkspaceRef.current.id === workspaceId) {
      setProjectModelConfiguration(configuration);
    }
    return true;
  }

  function resetProjectModelConfiguration(workspaceId: string): void {
    commitProjectModelConfiguration(
      workspaceId,
      emptyDraftModelConfiguration(),
    );
  }

  function startProjectModelDiscovery(
    workspaceId: string,
    modelRequest: Parameters<typeof window.piDeck.chat.listModels>[0],
  ): WorkspaceModelDiscovery {
    const request = beginProjectModelConfigurationRequest(workspaceId);
    const completion = window.piDeck.chat
      .listModels(modelRequest)
      .then((result) => {
        // The cache belongs to this workspace, not the initiating view. A later
        // navigation must neither cancel a draft's readiness nor replace newer
        // target inventory. Explicit model/thinking choices remain fill-only.
        if (commitProjectModelConfiguration(workspaceId, result, request)) {
          setSessions((items) =>
            applyPiDefaultsToDraftSessions(items, workspaceId, result),
          );
        }
      })
      .catch(() => undefined)
      .finally(() => {
        // Do not erase a superseding probe. Completed failures are not cached
        // as pending forever: a later user attempt may request fresh evidence.
        if (
          projectModelDiscoveryByWorkspaceRef.current.get(workspaceId) ===
          discovery
        ) {
          projectModelDiscoveryByWorkspaceRef.current.delete(workspaceId);
        }
      });
    const discovery: WorkspaceModelDiscovery = { request, completion };
    projectModelDiscoveryByWorkspaceRef.current.set(workspaceId, discovery);
    return discovery;
  }

  function currentProjectModelDiscovery(
    workspaceId: string,
  ): WorkspaceModelDiscovery | undefined {
    const discovery =
      projectModelDiscoveryByWorkspaceRef.current.get(workspaceId);
    return discovery !== undefined &&
      isCurrentWorkspaceModelConfigurationRequest(
        projectModelConfigurationRequestRef.current,
        workspaceId,
        discovery.request,
      )
      ? discovery
      : undefined;
  }

  function ensureDraftModelConfiguration(
    draftSession: SessionViewModel,
    workspace: WorkspaceRef,
  ): Promise<ChatListModelsResult | undefined> {
    const configurations = projectModelConfigurationRef.current;
    const existing = draftDefaultsForWorkspace(configurations, workspace.id);
    if (!draftModelConfigurationNeedsDiscovery(draftSession, configurations)) {
      return Promise.resolve(existing);
    }
    const discovery =
      currentProjectModelDiscovery(workspace.id) ??
      startProjectModelDiscovery(
        workspace.id,
        modelDiscoveryRequestForWorkspace(workspace),
      );
    return waitForLatestWorkspaceModelDiscovery(
      discovery,
      () => currentProjectModelDiscovery(workspace.id),
      () =>
        draftDefaultsForWorkspace(
          projectModelConfigurationRef.current,
          workspace.id,
        ),
      () => !rendererDisposedRef.current,
    );
  }

  function reportComposerDraftPersistenceResult(
    result: ComposerDraftPersistenceResult,
  ): void {
    const warning =
      result.status === "storage-error"
        ? "Unsent draft storage is unavailable. Keep a separate copy before reloading or quitting."
        : result.status === "unsupported-version"
          ? "Unsent drafts were saved by a newer Pi Deck version and were left untouched."
          : result.truncated || result.pruned > 0
            ? "Unsent draft storage reached its safety limit. Keep a separate copy of unusually large drafts."
            : undefined;
    if (
      warning === undefined ||
      composerDraftPersistenceWarningRef.current.has(warning)
    ) {
      return;
    }
    composerDraftPersistenceWarningRef.current.add(warning);
    setUiMessage(warning);
  }

  function reportRestoredAttachmentSelections(
    restorations: readonly RestoredComposerDraft[],
  ): void {
    for (const restoration of restorations) {
      if (restoration.attachmentsNeedReselection) {
        attachmentReselectionSessionIdsRef.current.add(restoration.sessionId);
      }
    }
    if (
      attachmentReselectionSessionIdsRef.current.has(
        selectedSessionIdRef.current,
      )
    ) {
      setComposerError(RESTORED_ATTACHMENT_RESELECTION_MESSAGE);
    }
  }

  function composerRevision(sessionId: string): number {
    return composerRevisionBySessionRef.current.get(sessionId) ?? 0;
  }

  function reviseComposer(sessionId: string): number {
    const revision = ++nextComposerRevisionRef.current;
    composerRevisionBySessionRef.current.set(sessionId, revision);
    return revision;
  }

  /** Read the same authoritative refs used by destructive IPC and cleanup. */
  function deletionConfirmationForSession(
    session: SessionViewModel,
  ): SessionDeletionConfirmation {
    return sessionDeletionConfirmation(
      session,
      composerDraftsRef.current,
      composerRevision(session.id),
      attachmentOwnersBySession.current.get(session.id),
    );
  }

  function clearAcceptedComposerDraft(
    session: ComposerDraftSessionIdentitySource,
    submittedText: string,
    submittedAttachments: readonly AttachmentDraft[],
    submittedRevision: number,
  ): void {
    const current = composerDraftsRef.current;
    const sameComposerGeneration = shouldApplySubmissionResult(
      submittedRevision,
      composerRevision(session.id),
    );
    const next = sameComposerGeneration
      ? clearSubmittedTaskDraft(
          current,
          session.id,
          submittedText,
          submittedAttachments,
        )
      : current;
    const acceptedDraftIsStillCurrent =
      sameComposerGeneration &&
      (next !== current ||
        isEmptyComposerDraft(composerDraftForSession(current, session.id)));
    if (acceptedDraftIsStillCurrent) {
      attachmentReselectionSessionIdsRef.current.delete(session.id);
    }
    if (next !== current) {
      // Keep synchronous ownership in lockstep with acceptance so a following
      // send cannot clear a newer draft before React commits this update.
      composerDraftsRef.current = next;
      setComposerDrafts(next);
    }
    if (!acceptedDraftIsStillCurrent) {
      // The user's newer edit may not have reached the React persistence effect
      // yet. Persist its synchronous ref before removing pending metadata.
      reportComposerDraftPersistenceResult(
        composerDraftPersistenceRef.current!.persist(
          [
            ...sessionsRef.current.filter((item) => item.id !== session.id),
            session,
          ],
          composerDraftPersistenceSnapshots(composerDraftsRef.current),
        ),
      );
    }
    reportComposerDraftPersistenceResult(
      composerDraftPersistenceRef.current!.finishSubmission(
        session,
        "accepted",
        acceptedDraftIsStillCurrent,
      ),
    );
    publishPendingComposerRecovery(session);
  }

  function optimisticallyClearSubmittedComposerDraft(
    sessionId: string,
    submittedText: string,
    submittedAttachments: readonly AttachmentDraft[],
  ): void {
    const next = clearSubmittedTaskDraft(
      composerDraftsRef.current,
      sessionId,
      submittedText,
      submittedAttachments,
    );
    composerDraftsRef.current = next;
    setComposerDrafts(next);
  }

  function restoreRejectedComposerDraft(
    sessionId: string,
    submittedText: string,
    submittedAttachments: AttachmentDraft[],
    submittedRevision: number,
  ): boolean {
    const current = composerDraftsRef.current;
    const next = shouldApplySubmissionResult(
      submittedRevision,
      composerRevision(sessionId),
    )
      ? restoreFailedTaskDraft(
          current,
          sessionId,
          submittedText,
          submittedAttachments,
        )
      : current;
    composerDraftsRef.current = next;
    setComposerDrafts(next);
    return next !== current;
  }

  function publishPendingComposerRecovery(
    session: ComposerDraftSessionIdentitySource,
  ): PendingComposerSubmissionRecovery | undefined {
    const recovery =
      composerDraftPersistenceRef.current!.pendingSubmissionForSession(session);
    setPendingComposerRecoveries((current) => {
      if (recovery !== undefined) {
        return mergePendingComposerRecoveries(current, [recovery]);
      }
      const { [session.id]: _settled, ...remaining } = current;
      return remaining;
    });
    return recovery;
  }

  function submissionBlockedByPendingRecovery(
    session: ComposerDraftSessionIdentitySource,
  ): boolean {
    const recovery = publishPendingComposerRecovery(session);
    if (recovery === undefined) return false;
    setComposerError(
      "Recover or discard the previous uncertain submission before sending another draft.",
    );
    setUiMessage(
      "A previous submission still needs an explicit recover or discard decision.",
    );
    return true;
  }

  function recoverPendingComposerSubmission(sessionId: string): void {
    const session = sessionsRef.current.find((item) => item.id === sessionId);
    if (session === undefined) return;
    if (
      !isEmptyComposerDraft(
        composerDraftForSession(composerDraftsRef.current, sessionId),
      )
    ) {
      setComposerError(
        "The composer already has newer text. Keep or copy it, then clear the composer before recovering the previous uncertain submission.",
      );
      return;
    }
    const restoration =
      composerDraftPersistenceRef.current!.recoverPendingSubmission(session);
    if (restoration === undefined) return;
    const next = restoreComposerDraftText(composerDraftsRef.current, [
      restoration,
    ]);
    composerDraftsRef.current = next;
    reviseComposer(sessionId);
    setComposerDrafts(next);
    publishPendingComposerRecovery(session);
    reportRestoredAttachmentSelections([restoration]);
    setUiMessage(
      "Recovered the interrupted submission as editable text. It was not sent again automatically.",
    );
  }

  function discardPendingComposerSubmission(sessionId: string): void {
    const session = sessionsRef.current.find((item) => item.id === sessionId);
    if (session === undefined) return;
    reportComposerDraftPersistenceResult(
      composerDraftPersistenceRef.current!.discardPendingSubmission(session),
    );
    publishPendingComposerRecovery(session);
    setUiMessage(
      "Discarded the previous submission recovery after checking session history.",
    );
  }

  function beginNavigation(): number {
    latestWorkspaceSelectionTarget.current = currentWorkspaceRef.current.id;
    navigationGeneration.current = nextNavigationGeneration(
      navigationGeneration.current,
    );
    return navigationGeneration.current;
  }

  function selectWorkspaceOnMain(
    workspaceId: string,
  ): Promise<WorkspaceListResultCompat> {
    const select = workspaceApi(window.piDeck).workspaces?.select;
    if (typeof select !== "function") {
      return Promise.reject(new Error("Workspace selection is unavailable."));
    }
    latestWorkspaceSelectionTarget.current = workspaceId;
    const request = workspaceSelectionQueue.current.then(() =>
      select({ workspaceId }),
    );
    workspaceSelectionQueue.current = request.then(
      () => undefined,
      () => undefined,
    );
    return request;
  }

  async function reconcileStaleWorkspaceSelection(
    requestedWorkspaceId: string,
    generation: number,
  ): Promise<void> {
    const targetWorkspaceId = staleWorkspaceSelectionCompensation({
      currentGeneration: navigationGeneration.current,
      requestedGeneration: generation,
      requestedWorkspaceId,
      latestWorkspaceSelectionTarget: latestWorkspaceSelectionTarget.current,
    });
    if (targetWorkspaceId === undefined) return;
    try {
      await selectWorkspaceOnMain(targetWorkspaceId);
    } catch {
      // The newer route owns renderer state; a failed best-effort compensation
      // must not replace its user-facing error or runtime state.
    }
  }

  function isNavigationCurrent(generation: number): boolean {
    return isNavigationGenerationCurrent(
      navigationGeneration.current,
      generation,
    );
  }

  function showWork(scope: WorkScope, generation?: number): void {
    const routeGeneration = generation ?? beginNavigation();
    if (!isNavigationCurrent(routeGeneration)) return;
    setPrimaryView({ kind: "work", scope });
  }

  function showAllWork(generation?: number): void {
    const routeGeneration = generation ?? beginNavigation();
    if (!isNavigationCurrent(routeGeneration)) return;
    setPrimaryView(allWorkView());
  }

  function showWorkflowSurface(
    surface: WorkflowSurface,
    generation?: number,
  ): void {
    const routeGeneration = generation ?? beginNavigation();
    if (!isNavigationCurrent(routeGeneration)) return;
    setPrimaryView((current) =>
      workflowPrimaryView(
        surface,
        workOriginForPrimaryView(current, currentWorkspaceRef.current.id),
      ),
    );
  }

  function showSavedAnswers(
    workspaceId: string,
    selectedOutputId?: string,
  ): void {
    const generation = beginNavigation();
    if (!isNavigationCurrent(generation)) return;
    setPrimaryView((current) =>
      savedAnswersView(
        workspaceId,
        workOriginForPrimaryView(current, currentWorkspaceRef.current.id),
        selectedOutputId,
      ),
    );
  }

  function showSessionDetail(
    sessionId: string,
    origin?: WorkOrigin,
    generation?: number,
  ): void {
    const routeGeneration = generation ?? beginNavigation();
    if (!isNavigationCurrent(routeGeneration)) return;
    // Keep synchronous consumers aligned with the explicit route while React
    // commits it. A late bootstrap refresh must not observe the old draft as
    // the selected session and restore that stale selection.
    selectedSessionIdRef.current = sessionId;
    setSelectedSessionId(sessionId);
    setPrimaryView((current) =>
      sessionView(
        sessionId,
        origin ??
          workOriginForPrimaryView(current, currentWorkspaceRef.current.id),
      ),
    );
  }

  function replaceSessionDetailId(
    previousSessionId: string,
    nextSessionId: string,
    generation?: number,
  ): void {
    const routeGeneration = generation ?? beginNavigation();
    if (!isNavigationCurrent(routeGeneration)) return;
    setPrimaryView((current) =>
      replaceSessionRouteId(current, previousSessionId, nextSessionId),
    );
  }

  async function adoptIncomingRuntimeIdentities(
    incoming: readonly SessionViewModel[],
  ): Promise<void> {
    const migrations = incomingRuntimeIdentityMigrations(
      sessionsRef.current,
      incoming,
    );
    if (migrations.length === 0) return;

    const attachmentTransferResults = new Map<string, boolean>();
    for (const { fromSessionId, toSessionId } of migrations) {
      // Fence the cached owner before crossing IPC. A picker/import that
      // resolves while adoption is pending must release its late tokens rather
      // than repopulating the source composer after it has moved.
      const draft = composerDraftForSession(
        composerDraftsRef.current,
        fromSessionId,
      );
      const transferred = await fenceAttachmentOwnerTransfer(
        blockedAttachmentOwnerIds.current,
        fromSessionId,
        () =>
          transferComposerAttachmentOwnership(
            fromSessionId,
            toSessionId,
            draft.attachments,
          ),
      );
      attachmentTransferResults.set(fromSessionId, transferred);
      if (transferred) {
        unblockAttachmentOwner(toSessionId);
      } else {
        // The incoming runtime is authoritative, but stale token authority is
        // not. Revoke the old generation and keep the destination fenced until
        // a fresh picker creates its next one-use owner.
        blockAttachmentOwner(toSessionId);
        const expiredOwnerId =
          attachmentOwnersBySession.current.get(fromSessionId);
        attachmentOwnersBySession.current.delete(fromSessionId);
        if (expiredOwnerId !== undefined) {
          void releaseAttachmentOwner(
            window.piDeck.attachments,
            expiredOwnerId,
          ).catch(() => undefined);
        }
      }
    }
    // Publish row, durable identity, and composer ownership in one synchronous
    // transaction after attachment transfers. No render may persist the old
    // cached row with an empty composer while its text moves to a runtime ID.
    const replacements = new Map<string, SessionViewModel>();
    for (const { fromSessionId, toSessionId } of migrations) {
      const from = sessionsRef.current.find((row) => row.id === fromSessionId);
      const to = incoming.find((row) => row.id === toSessionId);
      if (from === undefined || to === undefined) continue;
      reportComposerDraftPersistenceResult(
        composerDraftPersistenceRef.current!.migrateSession(from, to),
      );
      replacements.set(fromSessionId, to);
      const attachmentTransferFailed =
        attachmentTransferResults.get(fromSessionId) === false;
      if (
        attachmentReselectionSessionIdsRef.current.delete(fromSessionId) ||
        attachmentTransferFailed
      ) {
        attachmentReselectionSessionIdsRef.current.add(toSessionId);
      }
      if (attachmentTransferFailed) {
        reportComposerDraftPersistenceResult(
          composerDraftPersistenceRef.current!.markAttachmentsNeedReselection(
            to,
          ),
        );
      }
      const revision = composerRevisionBySessionRef.current.get(fromSessionId);
      if (revision !== undefined) {
        composerRevisionBySessionRef.current.set(toSessionId, revision);
        composerRevisionBySessionRef.current.delete(fromSessionId);
      }
      if (selectedSessionIdRef.current === fromSessionId) {
        selectedSessionIdRef.current = toSessionId;
        setSelectedSessionId(toSessionId);
      }
      setPrimaryView((current) =>
        replaceSessionRouteId(current, fromSessionId, toSessionId),
      );
    }
    const nextSessions = sessionsRef.current.map(
      (row) => replacements.get(row.id) ?? row,
    );
    sessionsRef.current = nextSessions;
    setSessions(nextSessions);
    setPendingComposerRecoveries((current) => {
      const next = { ...current };
      for (const { fromSessionId, toSessionId } of migrations) {
        const recovery = next[fromSessionId];
        if (recovery === undefined) continue;
        next[toSessionId] = { ...recovery, sessionId: toSessionId };
        delete next[fromSessionId];
      }
      return next;
    });
    const nextDrafts = migrateComposerDraftIdentities(
      composerDraftsRef.current,
      migrations.map((migration) => ({
        ...migration,
        attachmentsTransferred:
          attachmentTransferResults.get(migration.fromSessionId) !== false,
      })),
    );
    if (nextDrafts !== composerDraftsRef.current) {
      composerDraftsRef.current = nextDrafts;
      setComposerDrafts(nextDrafts);
    }
    if (
      migrations.some(
        ({ fromSessionId, toSessionId }) =>
          attachmentTransferResults.get(fromSessionId) === false &&
          selectedSessionIdRef.current === toSessionId,
      )
    ) {
      setComposerError(
        "One or more attachments expired; reselect them before sending.",
      );
    }
  }

  function hydrateAttachedSession(
    source: SessionViewModel,
    options: { generation?: number; showLoading?: boolean } = {},
  ): Promise<void> {
    if (!isAttachedSessionSummary(source)) {
      return Promise.resolve();
    }
    const existing = attachedRecoveryRequests.current.get(source.id);
    if (existing !== undefined) return existing;

    const runtimeId = source.id;
    const recoveryGeneration =
      (attachedRecoveryGenerations.current.get(runtimeId) ?? 0) + 1;
    attachedRecoveryGenerations.current.set(runtimeId, recoveryGeneration);
    attachedRecoveryEvents.current.set(runtimeId, []);
    if (options.showLoading === true) {
      setSessions((items) =>
        updateSessionByRuntimeId(items, runtimeId, (current) =>
          current.runtimeBacked
            ? {
                ...current,
                status: "reconnecting",
                baseState: "attaching",
                subtitle: "Reconnecting · restoring attached Pi history…",
              }
            : current,
        ),
      );
    }

    const request = loadAttachedSessionRecovery({
      api: window.piDeck.chat,
      runtimeId,
    })
      .then(({ snapshot, status }) => {
        if (
          rendererDisposedRef.current ||
          attachedRecoveryGenerations.current.get(runtimeId) !==
            recoveryGeneration
        ) {
          return;
        }
        const observedRuntimeEvents = [
          ...(attachedRecoveryEvents.current.get(runtimeId) ?? []),
        ];
        setSessions((items) =>
          updateSessionByRuntimeId(items, runtimeId, (current) =>
            !current.runtimeBacked
              ? current
              : projectAttachedSessionRecovery({
                  snapshot,
                  status,
                  current,
                  observedRuntimeEvents,
                  sessionFromSnapshot,
                  // getRuntimeStatus is the normalized lifecycle authority.
                  // Raw snapshots may expose isStreaming instead.
                  reconcileRuntimeStatus: reconcileSessionWithRuntimeStatus,
                  reduceRuntimeEvent,
                }),
          ),
        );
        loadRealCapabilities(runtimeId);
        if (
          options.generation !== undefined &&
          isNavigationCurrent(options.generation) &&
          selectedSessionIdRef.current === runtimeId
        ) {
          setUiMessage("Restored the attached Pi session.");
        }
      })
      .catch((error) => {
        if (
          rendererDisposedRef.current ||
          attachedRecoveryGenerations.current.get(runtimeId) !==
            recoveryGeneration
        ) {
          return;
        }
        // Loading is a bounded presentation state. Runtime events observed
        // during the request remain authoritative; otherwise restore the
        // attached summary instead of leaving controls disabled forever.
        if (
          options.showLoading === true &&
          (attachedRecoveryEvents.current.get(runtimeId)?.length ?? 0) === 0
        ) {
          setSessions((items) =>
            updateSessionByRuntimeId(items, runtimeId, (current) => ({
              ...current,
              status: source.status,
              baseState: source.baseState,
              overlays: source.overlays,
              subtitle: source.subtitle,
            })),
          );
        }
        if (
          options.generation !== undefined &&
          isNavigationCurrent(options.generation) &&
          selectedSessionIdRef.current === runtimeId
        ) {
          setUiMessage(
            `Could not restore the attached Pi session: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      })
      .finally(() => {
        if (
          attachedRecoveryGenerations.current.get(runtimeId) ===
          recoveryGeneration
        ) {
          attachedRecoveryRequests.current.delete(runtimeId);
          attachedRecoveryEvents.current.delete(runtimeId);
        }
      });
    attachedRecoveryRequests.current.set(runtimeId, request);
    return request;
  }

  function requestSaveAnswer(
    item: Extract<TimelineItem, { kind: "assistant" }>,
    returnFocus: HTMLButtonElement,
  ): void {
    if (!selectedSession.runtimeBacked || item.streaming === true) return;
    const target = outputRevisionTargetForSession(
      outputRevisionTargets,
      selectedSession,
    );
    setSaveAnswerError(undefined);
    setSaveAnswerDialog({
      requestId: window.crypto.randomUUID(),
      runtimeId: selectedSession.id,
      assistantText: item.content,
      ...(item.sourceMessageId === undefined
        ? {}
        : { assistantMessageId: item.sourceMessageId }),
      title: (target?.title ?? `${selectedSession.title} answer`).slice(0, 240),
      ...(target === undefined
        ? {}
        : {
            target: {
              outputId: target.outputId,
              expectedRevisionId: target.expectedRevisionId,
            },
            revisionTargetKey: outputRevisionTargetKey(selectedSession),
          }),
      returnFocus,
    });
  }

  function cancelSaveAnswer(): void {
    if (saveAnswerPending) return;
    const returnFocus = saveAnswerDialog?.returnFocus;
    setSaveAnswerDialog(undefined);
    setSaveAnswerError(undefined);
    window.requestAnimationFrame(() => {
      if (returnFocus?.isConnected) returnFocus.focus();
    });
  }

  async function saveSelectedAnswer(): Promise<void> {
    const dialog = saveAnswerDialog;
    if (dialog === undefined || saveAnswerPending) return;
    setSaveAnswerPending(true);
    setSaveAnswerError(undefined);
    try {
      const {
        returnFocus: _returnFocus,
        revisionTargetKey: _revisionTargetKey,
        ...request
      } = dialog;
      const saved = await window.piDeck.savedAnswers.save(request);
      setSaveAnswerDialog(undefined);
      setOutputRevisionTargets((current) =>
        dialog.revisionTargetKey === undefined
          ? current
          : removeOutputRevisionTarget(current, dialog.revisionTargetKey),
      );
      setUiMessage(
        dialog.target === undefined
          ? `Saved “${saved.title}” to Outputs.`
          : `Saved revision ${saved.displayNumber} of “${saved.title}”.`,
      );
      showSavedAnswers(saved.workspaceId, saved.outputId);
    } catch (error) {
      setSaveAnswerError(
        error instanceof Error ? error.message : String(error),
      );
    } finally {
      setSaveAnswerPending(false);
    }
  }

  const workflowView: WorkflowSurface | undefined =
    primaryView.kind === "workflow" ? primaryView.view : undefined;
  const activityScope: WorkScope =
    primaryView.kind === "work" ? primaryView.scope : { type: "all" };
  const activityFilterScopeKey =
    activityScope.type === "all"
      ? "all"
      : `workspace:${activityScope.workspaceId}`;
  const selectedActivityFilter =
    activityFiltersByScope[activityFilterScopeKey] ?? "all";
  const activitySearchQuery =
    activitySearchQueriesByScope[activityFilterScopeKey] ?? "";

  useEffect(() => {
    try {
      window.localStorage.setItem(
        OUTPUT_REVISION_TARGETS_KEY,
        JSON.stringify(outputRevisionTargets),
      );
    } catch {
      // A revision can still be completed in the current renderer lifetime.
    }
  }, [outputRevisionTargets]);

  useEffect(() => {
    const systemTheme = window.matchMedia("(prefers-color-scheme: dark)");
    const applyRendererTheme = (): void => {
      document.documentElement.dataset.theme =
        appearanceTheme === "system"
          ? systemTheme.matches
            ? "dark"
            : "light"
          : appearanceTheme;
    };

    applyRendererTheme();
    if (appearanceTheme !== "system") {
      return;
    }

    systemTheme.addEventListener("change", applyRendererTheme);
    return () => systemTheme.removeEventListener("change", applyRendererTheme);
  }, [appearanceTheme]);

  useEffect(() => {
    let disposed = false;
    rendererDisposedRef.current = false;
    let unsubscribe: (() => void) | undefined;
    let unsubscribeMultitask: (() => void) | undefined;
    let eventBuffer: RuntimeEventBuffer | undefined;
    let bootstrapRefreshFrame: number | undefined;
    let bootstrapRefreshSecondFrame: number | undefined;

    async function refreshBootstrapSessionList(
      api: typeof window.piDeck,
      bootstrap: AppBootstrapState,
      sessionListRequest: number,
      navigationRequest: number,
    ): Promise<void> {
      const workspaceList = workspaceListFromBootstrap(bootstrap);
      const workspace =
        workspaceList.activeWorkspace ??
        workspaceFromLegacyProject(bootstrap.project);
      const refreshState = () => ({
        disposed,
        sessionListRequest,
        currentSessionListRequest: sessionListGeneration.current,
        bootstrapWorkspaceId: workspace.id,
        currentWorkspaceId: currentWorkspaceRef.current.id,
      });
      const canApplyRefresh = (): boolean =>
        canApplyBootstrapSessionRefresh({
          ...refreshState(),
          navigationRequest,
          currentNavigation: navigationGeneration.current,
        });
      // Navigation may move to a newly opened session while discovery runs.
      // That blocks session-row adoption, but not the status of this still
      // current workspace scan.
      const canReportRefresh = (): boolean =>
        canReportBootstrapSessionRefresh(refreshState());
      try {
        const listedSessions = await listSessionsForWorkspaces(
          api,
          workspaceList.workspaces.length > 0
            ? workspaceList.workspaces
            : [workspace],
        );
        // Do not let a late startup scan replace a workspace the user has
        // since selected, overwrite a newer explicit refresh, or overwrite a
        // session route opened after this scan was scheduled.
        if (!canApplyRefresh()) {
          if (canReportRefresh()) {
            setUiMessage(
              `Real Pi mode active. Found ${listedSessions.length} saved session(s) across ${workspaceList.workspaces.length} workspace(s).`,
            );
          }
          return;
        }
        await adoptIncomingRuntimeIdentities(listedSessions);
        if (!canApplyRefresh()) return;
        setSessions((items) =>
          replaceWorkspaceTreeSavedRows(
            items,
            workspaceList.workspaces.map((candidate) => candidate.id),
            listedSessions,
            composerDraftsRef.current,
          ),
        );
        for (const session of listedSessions) {
          if (session.runtimeBacked) void hydrateAttachedSession(session);
        }
        if (canReportRefresh()) {
          setUiMessage(
            `Real Pi mode active. Found ${listedSessions.length} saved session(s) across ${workspaceList.workspaces.length} workspace(s).`,
          );
        }
      } catch (error) {
        if (canReportRefresh()) {
          setUiMessage(
            `Saved-session refresh failed: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      } finally {
        if (canReportRefresh()) settleActivityDiscovery(sessionListRequest);
      }
    }

    async function load(): Promise<void> {
      try {
        const api = Reflect.get(window, "piDeck") as
          | typeof window.piDeck
          | undefined;
        if (api === undefined) {
          throw new Error("Preload API window.piDeck is unavailable");
        }
        const deckApi = api;
        async function refreshInterventionTranscript(
          runtimeId: string,
        ): Promise<void> {
          if (
            !shouldRefreshInterventionTranscript(sessionsRef.current, runtimeId)
          ) {
            return;
          }
          try {
            const snapshot = await deckApi.chat.getSnapshot({ runtimeId });
            if (disposed || snapshot.runtimeId !== runtimeId) return;
            const durableUsers = timelineFromMessages(
              snapshot.messages,
            ).flatMap((item) =>
              item.kind === "user"
                ? [
                    {
                      id: item.id,
                      content: item.content,
                      createdAt: item.createdAt,
                      ...(item.attachments === undefined
                        ? {}
                        : { attachments: item.attachments }),
                    },
                  ]
                : [],
            );
            setSessions((items) =>
              updateSessionByRuntimeId(items, runtimeId, (item) => ({
                ...item,
                timeline: reconcileTimelineWithDurableUserMessages(
                  item.timeline,
                  durableUsers,
                ),
              })),
            );
          } catch {
            // A queue event is still authoritative for queue visibility. Leave
            // the item accepted/queued until a later durable message proves
            // consumption rather than inventing an applied state.
          }
        }

        async function refreshRuntimeUsage(runtimeId: string): Promise<void> {
          try {
            const status = await deckApi.chat.getRuntimeStatus({ runtimeId });
            if (disposed || status.runtimeId !== runtimeId) {
              return;
            }
            setSessions((items) =>
              updateSessionByRuntimeId(items, runtimeId, (item) =>
                mergeSessionUsageFromRuntimeStatus(item, status),
              ),
            );
          } catch {
            // Usage is best-effort; keep the streamed conversation visible.
          }
        }

        eventBuffer = new RuntimeEventBuffer({
          deliver: (event) => {
            if (!disposed) {
              applyRuntimeEvent(event);
            }
          },
          isRuntimeVisible: (runtimeId) =>
            selectedSessionIdRef.current === runtimeId,
        });
        unsubscribeMultitask = api.multitask.onState((event) => {
          if (disposed) return;
          // Archive rechecks can run before React commits the state update
          // while an idle runtime is being closed. Keep the synchronous ref in
          // lockstep with the event so private children cannot slip through.
          multitaskRef.current = {
            ...multitaskRef.current,
            [event.runtimeId]: event,
          };
          setMultitask((current) => ({
            ...current,
            [event.runtimeId]: event,
          }));
        });
        unsubscribe = api.chat.onEvent((event) => {
          if (disposed) {
            return;
          }
          eventBuffer?.handle(event);
          if (event.type === "queue_update") {
            // Queue disappearance alone is not consumption evidence. Fetch
            // Pi's durable history and transition only when that user turn is
            // actually present.
            void refreshInterventionTranscript(event.runtimeId);
          }
          // A queue_update snapshot can race Pi's asynchronous persistence:
          // the queue is already empty while get_messages still lacks the user
          // turn. Re-read durable history after the terminal persistence
          // boundary. Stable snapshot message ids make the agent_end and
          // agent_settled refreshes idempotent.
          //
          // agent_end is also a synchronous buffer barrier, so its preceding
          // message/tool updates have already reached the reducer here. Always
          // follow terminal events with compact runtime-status/session-stats
          // reconciliation because current Pi reports authoritative usage via
          // get_session_stats, not get_state or every terminal event shape.
          if (event.type === "agent_end" || event.type === "agent_settled") {
            void refreshInterventionTranscript(event.runtimeId);
            void refreshRuntimeUsage(event.runtimeId);
          }
        });
        const bootstrap = await api.app.getBootstrapState();
        if (disposed) {
          return;
        }

        backendModeRef.current = bootstrap.backendMode;
        setBackendMode(bootstrap.backendMode);

        // A draft is a renderer-only shell. It intentionally has no runtime
        // id, so the first send is the only path that can create a Pi worker.
        const bootstrapWorkspaceList = workspaceListFromBootstrap(bootstrap);
        const bootstrapWorkspace =
          bootstrapWorkspaceList.activeWorkspace ??
          bootstrapWorkspaceList.workspaces[0] ??
          workspaceFromLegacyProject(bootstrap.project);
        const draft = draftSessionForWorkspace(
          bootstrapWorkspace,
          createId("draft-session"),
          bootstrap.backendMode,
        );
        const cachedRows = bootstrap.cachedSessions.map((summary) =>
          sessionFromSummary(
            summary,
            bootstrapWorkspace.id,
            projectIdForWorkspace(bootstrapWorkspace),
          ),
        );
        setSessions(
          bootstrap.backendMode === "real"
            ? mergeSessions([draft], cachedRows)
            : [draft, ...fakeSessionsForWorkspace(bootstrapWorkspace)],
        );
        setSelectedSessionId(draft.id);
        setCurrentProject(bootstrap.project);
        // Bootstrap identity is authoritative before discovery can settle;
        // React's later commit must not make another workspace look current.
        currentWorkspaceRef.current = bootstrapWorkspace;
        resetProjectModelConfiguration(bootstrapWorkspace.id);
        setCurrentWorkspace(bootstrapWorkspace);
        setWorkspaces(
          bootstrap.backendMode === "real"
            ? bootstrapWorkspaceList.workspaces
            : [...bootstrapWorkspaceList.workspaces, invalidDemoWorkspace],
        );
        setArchivedWorkspaces(
          bootstrap.backendMode === "real"
            ? (bootstrapWorkspaceList.archivedWorkspaces ?? [])
            : [],
        );
        setRecentProjects(
          bootstrap.backendMode === "real"
            ? bootstrap.projects
            : [invalidRecentProject],
        );
        setUiMessage(
          bootstrap.backendMode === "real"
            ? `Real Pi mode active. Showing ${cachedRows.length} cached session(s); refreshing saved sessions in the background.`
            : "Local demo mode active. Pi starts when you send the first prompt.",
        );
        setLoadState({
          state: "ready",
          version: bootstrap.version,
          settings: bootstrap.settings,
          diagnostics: bootstrap.diagnostics,
        });
        setAppearanceTheme(bootstrap.settings.theme);

        if (bootstrap.backendMode === "real") {
          startProjectModelDiscovery(
            bootstrapWorkspace.id,
            modelDiscoveryRequestForWorkspace(bootstrapWorkspace),
          );
          const sessionListRequest = beginActivityDiscovery();
          const navigationRequest = navigationGeneration.current;
          // Two animation frames guarantee the ready shell has an opportunity
          // to commit and paint before main begins its potentially expensive
          // repository scan.
          bootstrapRefreshFrame = window.requestAnimationFrame(() => {
            bootstrapRefreshSecondFrame = window.requestAnimationFrame(() => {
              void refreshBootstrapSessionList(
                api,
                bootstrap,
                sessionListRequest,
                navigationRequest,
              );
            });
          });
        } else {
          setActivityDiscoverySettled(true);
        }
      } catch (error) {
        if (!disposed) {
          const message =
            error instanceof Error ? error.message : String(error);
          setSessions([startupErrorSession(message)]);
          setSelectedSessionId("startup-error");
          setComposerError(
            "Real Pi backend is not attached. Fully quit and relaunch from the intended project directory.",
          );
          setUiMessage(`Startup error: ${message}`);
          setLoadState({
            state: "error",
            message,
          });
        }
      }
    }

    void load();
    return () => {
      disposed = true;
      rendererDisposedRef.current = true;
      attachedRecoveryRequests.current.clear();
      attachedRecoveryEvents.current.clear();
      unsubscribe?.();
      unsubscribeMultitask?.();
      eventBuffer?.dispose();
      if (bootstrapRefreshFrame !== undefined) {
        window.cancelAnimationFrame(bootstrapRefreshFrame);
      }
      if (bootstrapRefreshSecondFrame !== undefined) {
        window.cancelAnimationFrame(bootstrapRefreshSecondFrame);
      }
      for (const timer of reconciliationRetryTimers.current.values()) {
        window.clearTimeout(timer);
      }
      reconciliationRetryTimers.current.clear();
      reconciliationRetryAttempts.current.clear();
    };
  }, []);

  // Reconcile profile-local records only after bootstrap has committed stable
  // workspace/session identities. A separate readiness bit is the write
  // barrier that prevents empty bootstrap state from erasing durable text.
  useEffect(() => {
    if (loadState.state !== "ready" || composerDraftPersistenceReady) return;
    const activeWorkspaces = [currentWorkspace, ...workspaces].filter(
      (workspace, index, candidates) =>
        !archivedWorkspaces.some((archived) => archived.id === workspace.id) &&
        candidates.findIndex((candidate) => candidate.id === workspace.id) ===
          index,
    );
    const persistence = composerDraftPersistenceRef.current!;
    const plan = persistence.hydrate(
      sessionsRef.current,
      activeWorkspaces.map((workspace) => workspace.id),
    );
    const restoredShells = plan.workspaceShells.flatMap((restored) => {
      const workspace = activeWorkspaces.find(
        (candidate) => candidate.id === restored.identity.workspaceId,
      );
      return workspace === undefined
        ? []
        : [
            draftSessionForWorkspace(
              workspace,
              restored.sessionId,
              backendModeRef.current,
              backendModeRef.current === "real"
                ? draftDefaultsForWorkspace(
                    projectModelConfigurationRef.current,
                    workspace.id,
                  )
                : undefined,
            ),
          ];
    });
    if (restoredShells.length > 0) {
      setSessions((current) => mergeSessions(current, restoredShells));
    }
    const restorations = [...plan.restored, ...plan.workspaceShells];
    if (restorations.length > 0) {
      const next = restoreComposerDraftText(
        composerDraftsRef.current,
        restorations,
      );
      // Effects from this render may persist before React commits another
      // render. Publish restoration synchronously so no old empty snapshot can
      // transiently remove the durable record.
      composerDraftsRef.current = next;
      setComposerDrafts(next);
    }
    if (plan.pendingSubmissions.length > 0) {
      setPendingComposerRecoveries((current) =>
        mergePendingComposerRecoveries(current, plan.pendingSubmissions),
      );
    }
    reportRestoredAttachmentSelections(restorations);
    if (
      persistence.loadStatus === "invalid" ||
      persistence.loadStatus === "unsupported-version" ||
      persistence.loadStatus === "storage-error"
    ) {
      reportComposerDraftPersistenceResult({
        status:
          persistence.loadStatus === "unsupported-version"
            ? "unsupported-version"
            : "storage-error",
        truncated: false,
        pruned: 0,
      });
    }
    setComposerDraftPersistenceReady(true);
  }, [
    archivedWorkspaces,
    composerDraftPersistenceReady,
    currentWorkspace,
    loadState.state,
    projectModelConfiguration,
    workspaces,
  ]);

  // Native rows may arrive in the post-paint background session scan. Restore
  // their text once, without fabricating a saved-session shell for a missing
  // file and without replacing text the user has already begun typing.
  useEffect(() => {
    if (!composerDraftPersistenceReady) return;
    const plan =
      composerDraftPersistenceRef.current!.restoreAvailableSessions(sessions);
    if (plan.restored.length > 0) {
      const next = restoreComposerDraftText(
        composerDraftsRef.current,
        plan.restored,
      );
      composerDraftsRef.current = next;
      setComposerDrafts(next);
      reportRestoredAttachmentSelections(plan.restored);
    }
    if (plan.pendingSubmissions.length > 0) {
      setPendingComposerRecoveries((current) =>
        mergePendingComposerRecoveries(current, plan.pendingSubmissions),
      );
    }
  }, [composerDraftPersistenceReady, sessions]);

  useEffect(() => {
    if (!composerDraftPersistenceReady) return;
    reportComposerDraftPersistenceResult(
      composerDraftPersistenceRef.current!.persist(
        sessions,
        composerDraftPersistenceSnapshots(composerDraftsRef.current),
      ),
    );
  }, [composerDraftPersistenceReady, composerDrafts, sessions]);

  useEffect(() => {
    if (!composerDraftPersistenceReady) return;
    const flush = (): void => {
      composerDraftPersistenceRef.current!.persist(
        sessionsRef.current,
        composerDraftPersistenceSnapshots(composerDraftsRef.current),
      );
    };
    window.addEventListener("beforeunload", flush);
    return () => window.removeEventListener("beforeunload", flush);
  }, [composerDraftPersistenceReady]);

  useEffect(() => {
    const generation = navigationGeneration.current;
    return window.piDeck.workflows.onCanonicalEvent((event) => {
      if (event.type === "workflow_shutdown_status_changed") {
        if (!isNavigationCurrent(generation)) return;
        if (
          event.workspaceId !== currentWorkspace.id ||
          workflowView !== "occurrenceRun" ||
          workflowOccurrenceRunId !== event.runId
        )
          return;
        setWorkflowShutdownStatuses((current) => ({
          ...current,
          [workflowShutdownStatusKey("canonical", event.runId)]: {
            runId: event.runId,
            status: event.status,
            pendingRuntimeCount: event.pendingRuntimeCount,
          },
        }));
        return;
      }
      const run = event.run;
      setWorkflowOccurrenceRuns((current) =>
        upsertCanonicalWorkflowRun(current, run),
      );
    });
  }, [currentWorkspace.id, workflowOccurrenceRunId, workflowView]);

  useEffect(() => {
    const selected =
      workflowView === "occurrenceRun" && workflowOccurrenceRunId
        ? {
            scheduler: "canonical" as const,
            runId: workflowOccurrenceRunId,
            getStatus: window.piDeck.workflows.canonicalGetShutdownStatus,
          }
        : workflowView === "legacyRun" && legacyWorkflowRunId
          ? {
              scheduler: "legacy" as const,
              runId: legacyWorkflowRunId,
              getStatus: window.piDeck.workflows.getShutdownStatus,
            }
          : undefined;
    if (selected === undefined || typeof selected.getStatus !== "function")
      return;
    const runId = selected.runId;
    const scheduler = selected.scheduler;
    const workspaceId = currentWorkspace.id;
    const generation = navigationGeneration.current;
    let disposed = false;
    void selected
      .getStatus({ runId })
      .then((status) => {
        if (
          disposed ||
          !isNavigationCurrent(generation) ||
          currentWorkspaceRef.current.id !== workspaceId ||
          (scheduler === "canonical"
            ? workflowView !== "occurrenceRun" ||
              workflowOccurrenceRunId !== runId
            : workflowView !== "legacyRun" || legacyWorkflowRunId !== runId)
        )
          return;
        setWorkflowShutdownStatuses((current) => ({
          ...current,
          [workflowShutdownStatusKey(scheduler, runId)]: status,
        }));
      })
      .catch(() => undefined);
    return () => {
      disposed = true;
    };
  }, [
    currentWorkspace.id,
    legacyWorkflowRunId,
    workflowOccurrenceRunId,
    workflowOccurrenceRuns.find((run) => run.id === workflowOccurrenceRunId)
      ?.updatedAtMs,
    legacyWorkflowRuns.find((run) => run.id === legacyWorkflowRunId)
      ?.updatedAtMs,
    workflowView,
  ]);

  useEffect(() => {
    if (workflowView !== "occurrenceRun" || !workflowOccurrenceRunId) {
      setWorkflowGraphSnapshot(undefined);
      return;
    }
    let disposed = false;
    const runId = workflowOccurrenceRunId;
    const refetch = async () => {
      const snapshot = await window.piDeck.workflows.graphGetSnapshot({
        runId,
      });
      if (!disposed)
        setWorkflowGraphSnapshot((current) =>
          !current || snapshot.revision >= current.revision
            ? snapshot
            : current,
        );
    };
    void window.piDeck.workflows
      .graphSubscribe({ runId })
      .then(async () => {
        // An IPC subscribe can resolve after the view was closed; immediately
        // revoke it rather than leaving an old-workspace stream registered.
        if (disposed) {
          await window.piDeck.workflows.graphUnsubscribe({ runId });
          return;
        }
        await refetch();
      })
      .catch(() => undefined);
    const unsubscribe = window.piDeck.workflows.onGraphEvent((event) => {
      if (event.runId !== runId || disposed) return;
      setWorkflowGraphSnapshot((current) => {
        if (!current || event.revision === current.revision + 1)
          return event.snapshot;
        if (event.revision <= current.revision) return current;
        // Never invent missed scheduler states; reconcile an observed gap.
        void refetch();
        return current;
      });
    });
    return () => {
      disposed = true;
      unsubscribe();
      void window.piDeck.workflows.graphUnsubscribe({ runId });
    };
  }, [workflowOccurrenceRunId, workflowView]);

  useEffect(() => {
    if (workflowView === undefined) return;
    let disposed = false;
    const workspaceId = currentWorkspace.id;
    const generation = navigationGeneration.current;
    const refresh = async (): Promise<void> => {
      setWorkflowLoading(true);
      try {
        const [definitions, canonicalRuns, legacyRuns] = await Promise.all([
          window.piDeck.workflows.listWorkflows({ workspaceId }),
          window.piDeck.workflows.canonicalListRuns({ workspaceId }),
          window.piDeck.workflows.listRuns({ workspaceId }),
        ]);
        if (disposed) return;
        setWorkflowDefinitions(definitions.map(({ workflow }) => workflow));
        setWorkflowScopes(
          Object.fromEntries(
            definitions.map(({ workflow, scopeWorkspaceId }) => [
              workflow.id,
              scopeWorkspaceId,
            ]),
          ),
        );
        setWorkflowOccurrenceRuns(canonicalRuns);
        setLegacyWorkflowRuns(legacyRuns.runs);
        if (workflowOccurrenceRunId !== undefined) {
          const run = await window.piDeck.workflows.canonicalGetRun({
            runId: workflowOccurrenceRunId,
          });
          // The selected run or workspace may have changed while this request
          // was in flight. A stale refresh must not navigate away from a newly
          // opened live monitor.
          if (disposed) return;
          if (run.workspaceId !== workspaceId) {
            setWorkflowOccurrenceRunId(undefined);
            showWorkflowSurface("runs");
          } else if (!disposed) {
            setWorkflowOccurrenceRuns((current) => [
              run,
              ...current.filter((item) => item.id !== run.id),
            ]);
          }
        }
        if (legacyWorkflowRunId !== undefined) {
          const run = await window.piDeck.workflows.getRun({
            runId: legacyWorkflowRunId,
          });
          // Match the canonical-run guard above: cleanup can occur while the
          // compatibility lookup is in flight.
          if (disposed) return;
          if (run.workspaceId !== workspaceId) {
            setLegacyWorkflowRunId(undefined);
            showWorkflowSurface("runs");
          } else if (!disposed) {
            setLegacyWorkflowRuns((current) => [
              run,
              ...current.filter((item) => item.id !== run.id),
            ]);
          }
        }
        setWorkflowError(undefined);
      } catch (error) {
        if (!disposed) {
          setWorkflowError(
            error instanceof Error ? error.message : String(error),
          );
        }
      } finally {
        if (!disposed) setWorkflowLoading(false);
      }
    };
    void refresh();
    const unsubscribe = window.piDeck.workflows.onEvent((event) => {
      if (event.type === "workflow_shutdown_status_changed") {
        if (
          !isNavigationCurrent(generation) ||
          event.workspaceId !== workspaceId ||
          workflowView !== "legacyRun" ||
          legacyWorkflowRunId !== event.runId
        )
          return;
        setWorkflowShutdownStatuses((current) => ({
          ...current,
          [workflowShutdownStatusKey("legacy", event.runId)]: {
            runId: event.runId,
            status: event.status,
            pendingRuntimeCount: event.pendingRuntimeCount,
          },
        }));
        return;
      }
      // Legacy scheduler events carry IDs only; reload the compatibility
      // snapshots so active retries and human gates remain actionable.
      void refresh();
    });
    return () => {
      disposed = true;
      unsubscribe();
    };
  }, [
    currentWorkspace.id,
    legacyWorkflowRunId,
    workflowOccurrenceRunId,
    workflowView,
  ]);

  useEffect(() => {
    setWorkflowDefinitions([]);
    setWorkflowScopes({});
    setWorkflowOccurrenceRuns([]);
    setLegacyWorkflowRuns([]);
    setWorkflowShutdownStatuses({});
    setWorkflowOccurrenceRunId(undefined);
    setLegacyWorkflowRunId(undefined);
    // Retain workspace-owned builder sessions across navigation. The active
    // route resets, but returning to this workspace rehydrates only its draft.
    setWorkflowError(undefined);
    if (workflowView !== undefined) showWorkflowSurface("agentHome");
  }, [currentWorkspace.id]);

  // An in-flight prompt may still be reading selections in main. Let blocked
  // owners expire rather than revoking them during renderer disposal; ordinary
  // editable drafts are still released immediately.
  useEffect(() => {
    return () => {
      for (const [sessionId, ownerId] of attachmentOwnersBySession.current) {
        if (blockedAttachmentOwnerIds.current.has(sessionId)) continue;
        void releaseAttachmentOwner(window.piDeck.attachments, ownerId).catch(
          () => undefined,
        );
      }
    };
  }, []);

  // A session-list refresh may remove a saved row while a native picker is
  // still resolving. Revoke its owner on the next render even if the async
  // callback raced the state replacement.
  useEffect(() => {
    const visibleSessionIds = new Set(sessions.map((session) => session.id));
    for (const sessionId of attachmentOwnersBySession.current.keys()) {
      if (!visibleSessionIds.has(sessionId)) {
        discardComposerAttachmentOwner(sessionId);
      }
    }
  }, [composerDrafts, sessions]);

  const selectedSession =
    sessions.find((session) => session.id === selectedSessionId) ??
    sessions[0] ??
    loadingSession;

  useEffect(() => {
    promptHistoryStateRef.current = initialPromptHistoryState();
    setComposerError((current) =>
      attachmentReselectionSessionIdsRef.current.has(selectedSession.id)
        ? RESTORED_ATTACHMENT_RESELECTION_MESSAGE
        : current === RESTORED_ATTACHMENT_RESELECTION_MESSAGE
          ? null
          : current,
    );
  }, [selectedSession.id]);

  const activityWorkspaces = useMemo(
    () => [
      currentWorkspace,
      ...workspaces.filter((workspace) => workspace.id !== currentWorkspace.id),
    ],
    [currentWorkspace, workspaces],
  );
  // This is presentation-only. Keep activityWorkspaces complete so default-
  // owned sessions remain addressable from All Work and global creation keeps
  // using the persisted default workspace.
  const workScopeWorkspaces = useMemo(
    () => workspaceRowsForProgressiveDisclosure(activityWorkspaces),
    [activityWorkspaces],
  );
  const newSessionWorkspaceChoices = useMemo(
    () =>
      newSessionWorkspaceOwnershipChoices(
        currentWorkspace,
        workspaces,
        archivedWorkspaces,
      ),
    [archivedWorkspaces, currentWorkspace, workspaces],
  );
  const activityWorkspaceNameById = useMemo(
    () =>
      Object.fromEntries(
        [...activityWorkspaces, ...archivedWorkspaces].map((workspace) => [
          workspace.id,
          workspace.name,
        ]),
      ),
    [activityWorkspaces, archivedWorkspaces],
  );
  const activitySources = useMemo(
    () =>
      activitySourceSessions(
        [...sessions, ...archivedSessions],
        activityWorkspaceNameById,
      ),
    [activityWorkspaceNameById, archivedSessions, sessions],
  );
  const activityInboxModel = useMemo(
    () => activityInboxModelForPrimaryView(primaryView, activitySources),
    [activitySources, primaryView],
  );
  const activityTotalCount = useMemo(
    () => countActivityInboxItems(activitySources),
    [activitySources],
  );
  const openAiCodexAuthRequiredCount = useMemo(
    () =>
      new Set(
        activitySources
          .filter((source) => source.failureKind === "auth-required")
          .map((source) => source.sessionFile ?? source.id),
      ).size,
    [activitySources],
  );
  const sessionSoundSettings =
    loadState.state === "ready" ? loadState.settings.sessionSounds : undefined;

  useEffect(() => {
    if (loadState.state !== "ready") {
      return;
    }
    const result = collectSessionSoundRequests({
      previous: sessionSoundMemoryByKey.current,
      sources: activitySources,
      settings: sessionSoundSettings,
    });
    sessionSoundMemoryByKey.current = result.next;
    for (const request of result.requests) {
      playSessionSoundCue(request.cue);
    }
  }, [activitySources, loadState.state, sessionSoundSettings]);

  useEffect(() => {
    if (
      sessionSoundSettings === undefined ||
      !hasEnabledSessionSound(sessionSoundSettings)
    ) {
      // Do not touch Web Audio when every cue is disabled, including while
      // settings are loading. Retiring an existing context stops device use.
      sessionSoundPlayerRef.current?.deactivate();
      return;
    }
    const unlock = () => getSessionSoundPlayer().unlock();
    document.addEventListener("pointerdown", unlock, { capture: true });
    document.addEventListener("keydown", unlock, { capture: true });
    return () => {
      document.removeEventListener("pointerdown", unlock, { capture: true });
      document.removeEventListener("keydown", unlock, { capture: true });
    };
  }, [sessionSoundSettings]);

  useEffect(() => () => sessionSoundPlayerRef.current?.deactivate(), []);

  const scopedWorkspaceUsage =
    activityScope.type === "workspace"
      ? workspaceUsageById[activityScope.workspaceId]
      : undefined;
  const workspaceUsageWorkspaceId =
    primaryView.kind === "work" && primaryView.scope.type === "workspace"
      ? primaryView.scope.workspaceId
      : undefined;
  const workspaceUsageRevision = useMemo(
    () =>
      workspaceUsageWorkspaceId === undefined
        ? undefined
        : workspaceUsageRefreshRevision(
            workspaceUsageWorkspaceId,
            sessions,
            archivedSessions,
          ),
    [archivedSessions, sessions, workspaceUsageWorkspaceId],
  );

  useEffect(() => {
    if (workspaceUsageWorkspaceId === undefined) {
      return;
    }
    const workspaceId = workspaceUsageWorkspaceId;
    let disposed = false;
    void window.piDeck.workspaces
      .getUsage({ workspaceId })
      .then((usage) => {
        if (disposed) return;
        setWorkspaceUsageById((current) => ({
          ...current,
          [workspaceId]: usage,
        }));
      })
      .catch((error) => {
        if (disposed) return;
        setUiMessage(
          `Workspace usage unavailable: ${error instanceof Error ? error.message : String(error)}`,
        );
      });
    return () => {
      disposed = true;
    };
  }, [workspaceUsageRevision, workspaceUsageWorkspaceId]);

  useEffect(() => {
    if (newSessionWorkspaceChoices.length === 0) return;
    const fallbackWorkspace = defaultWorkspaceFor(
      newSessionWorkspaceChoices,
      currentWorkspace,
    );
    const activeWorkspaceIds = new Set(
      newSessionWorkspaceChoices.map((workspace) => workspace.id),
    );
    const staleDraft = sessionsRef.current.find(
      (session) =>
        session.draftSession === true &&
        !activeWorkspaceIds.has(session.workspaceId),
    );
    if (staleDraft === undefined) return;
    setSessions((items) =>
      items.map((session) =>
        session.draftSession === true &&
        !activeWorkspaceIds.has(session.workspaceId)
          ? rehomeDraftSession(session, fallbackWorkspace)
          : session,
      ),
    );
    setUiMessage(
      `The selected draft workspace is no longer available. New work will be created in ${fallbackWorkspace.name}.`,
    );
  }, [currentWorkspace, newSessionWorkspaceChoices]);

  useEffect(() => {
    if (
      workspaceDialogBusy ||
      primaryView.kind !== "work" ||
      primaryView.scope.type !== "workspace"
    ) {
      return;
    }
    const scopedWorkspaceId = primaryView.scope.workspaceId;
    const scopedWorkspace = activityWorkspaces.find(
      (workspace) => workspace.id === scopedWorkspaceId,
    );
    if (scopedWorkspace?.isDefault !== true) {
      return;
    }
    if (
      workScopeWorkspaces.some(
        (workspace) => workspace.id === scopedWorkspaceId,
      )
    ) {
      return;
    }
    // A named workspace can be archived while the user is scoped to the
    // default. Once the default becomes the only active workspace, its
    // presentation-only scope is no longer disclosed; return to All Work.
    showAllWork();
  }, [
    activityWorkspaces,
    primaryView,
    workScopeWorkspaces,
    workspaceDialogBusy,
  ]);

  useLayoutEffect(() => {
    if (primaryView.kind !== "work") return;
    const itemId = pendingActivityFocusItemId.current;
    if (itemId === undefined) return;
    const scopeKey =
      primaryView.scope.type === "all"
        ? "all"
        : `workspace:${primaryView.scope.workspaceId}`;
    const inbox = document.querySelector<HTMLElement>(".activity-inbox");
    const row =
      itemId === null || inbox === null
        ? undefined
        : Array.from(
            inbox.querySelectorAll<HTMLElement>("[data-activity-item-id]"),
          ).find((candidate) => candidate.dataset.activityItemId === itemId);
    const heading = inbox?.querySelector<HTMLElement>("#activity-inbox-title");
    pendingActivityFocusItemId.current = undefined;

    if (row !== undefined && inbox !== null) {
      const scrollTop = activityScrollTopByScope.current.get(scopeKey);
      if (scrollTop !== undefined) inbox.scrollTop = scrollTop;
      row.focus({ preventScroll: true });
      // A status update can move the returned row outside its saved viewport.
      row.scrollIntoView({ block: "nearest" });
      return;
    }

    if (heading === null || heading === undefined) return;
    // The returned row no longer belongs to this filtered scope, so do not
    // retain its old viewport. Return the fallback landmark to view instead.
    if (inbox !== null) inbox.scrollTop = 0;
    heading.focus({ preventScroll: true });
    heading.scrollIntoView({ block: "nearest" });
  }, [activityInboxModel, primaryView]);

  const selectedModel =
    modelOptions.find((model) => model.id === selectedModelId) ??
    modelOptions[0];
  const selectedRealCapabilities =
    selectedSession.backendMode === "real"
      ? runtimeCapabilitiesFor(realCapabilitiesByRuntime, selectedSession.id)
      : undefined;
  const runtimeModels = selectedRealCapabilities?.models ?? [];
  const selectedModelConfiguration =
    draftDefaultsForWorkspace(
      projectModelConfigurationRef.current,
      selectedSession.workspaceId,
    ) ?? emptyDraftModelConfiguration();
  const realModels =
    runtimeModels.length > 0
      ? runtimeModels
      : selectedModelConfiguration.models;
  const activeRealModel = findComposerActiveRealModel(
    selectedSession,
    realModels,
    projectModelConfigurationRef.current,
    realCapabilitiesByRuntime,
  );
  const runtimeThinkingLevels = selectedRealCapabilities?.thinkingLevels ?? [];
  const availableRealThinkingLevels =
    runtimeThinkingLevels.length > 0
      ? runtimeThinkingLevels
      : thinkingLevelsForModel(
          activeRealModel,
          selectedModelConfiguration.thinkingLevels,
        );
  const workflowAvailableThinkingLevels =
    selectedSession.backendMode === "real" &&
    (runtimeThinkingLevels.length > 0 ||
      selectedModelConfiguration.thinkingLevels.length > 0)
      ? availableRealThinkingLevels
      : [];
  const workflowThinkingChoices = workflowThinkingChoicesFor(
    workflowAvailableThinkingLevels,
  );
  const workflowModelChoices = workflowModelChoicesFor(
    realModels,
    workflowAvailableThinkingLevels,
  );
  const realCommands = selectedRealCapabilities?.commands ?? [];
  const composerDraft = composerDraftForSession(
    composerDrafts,
    selectedSession.id,
  );
  const draft = composerDraft.text;
  const attachments = composerDraft.attachments;
  const slashOpen = composerDraft.slashOpen;
  const multitaskState = selectedSession.runtimeBacked
    ? multitask[selectedSession.id]
    : selectedSession.draftSession
      ? (multitask[selectedSession.id] ??
        initialDraftMultitaskState(selectedSession.id))
      : undefined;
  const promptDestination: PromptDestination =
    multitaskState?.mode === "parallel" && !workInParentOnce[selectedSession.id]
      ? "newTaskSession"
      : "parent";
  const promptWorkerOverrides = workerOverrides[selectedSession.id] ?? {};
  const isWorking = selectedSession.status === "working";
  const isBusy = isSessionBusy(selectedSession);
  const isResuming = selectedSession.status === "reconnecting";
  const isRealBackendMode = backendMode === "real";
  const hasBlockingAttachment = attachments.some(
    (attachment) => attachment.status !== "ready",
  );
  const hasImageAttachment = attachments.some(
    (attachment) => attachment.kind === "image",
  );
  const canSend =
    draft.trim().length > 0 &&
    !isBusy &&
    !isResuming &&
    loadState.state === "ready";
  const canIntervene =
    draft.trim().length > 0 &&
    isWorking &&
    !isResuming &&
    loadState.state === "ready";
  const canSendTask = canSubmitTaskPrompt(
    selectedSession,
    promptDestination,
    pendingTaskSubmissions[selectedSession.id] !== undefined,
    draft,
    loadState.state === "ready",
  );
  const availableSlashCommands = isRealBackendMode
    ? realCommands
    : slashCommands;
  const knownExtensionCommand = findKnownExtensionCommand(
    draft,
    availableSlashCommands,
  );
  const filteredCommands = availableSlashCommands.filter((command) =>
    command.name.toLowerCase().includes(draft.trim().toLowerCase()),
  );
  const showStarterPage =
    selectedSession.timeline.length === 0 && selectedSession.status === "idle";
  const selectedWorkflowOccurrenceRun = workflowOccurrenceRunId
    ? workflowOccurrenceRuns.find((run) => run.id === workflowOccurrenceRunId)
    : undefined;
  const selectedLegacyWorkflowRun = legacyWorkflowRunId
    ? legacyWorkflowRuns.find((run) => run.id === legacyWorkflowRunId)
    : undefined;
  const workflowScopeChoices = useMemo(
    () =>
      activeWorkflowScopeChoices(
        currentWorkspace,
        workspaces,
        archivedWorkspaces,
      ),
    [archivedWorkspaces, currentWorkspace, workspaces],
  );
  const selectedSessionWorkspace = workspaceForSessionOwner(
    selectedSession,
    currentWorkspace,
    newSessionWorkspaceChoices,
  );

  const agentWorkflowDefinitions = useMemo(
    () => agentWorkflowsForHome(workflowDefinitions),
    [workflowDefinitions],
  );
  useEffect(() => {
    if (
      !selectedSession.runtimeBacked ||
      multitask[selectedSession.id] !== undefined
    )
      return;
    void window.piDeck.multitask
      .getMode({ runtimeId: selectedSession.id })
      .then((state) =>
        setMultitask((current) => ({
          ...current,
          // A status event received while the request was in flight is newer
          // than this snapshot; otherwise hydrate a missed event from it.
          [state.runtimeId]: current[state.runtimeId] ?? state,
        })),
      )
      .catch(() => undefined);
  }, [multitask, selectedSession.id, selectedSession.runtimeBacked]);

  useEffect(() => {
    const compactLayout = window.matchMedia("(max-width: 760px)");
    const collapseSidebarForCompactLayout = (): void => {
      if (compactLayout.matches) {
        // Preserve the desktop preference, but never let the session drawer
        // consume the narrow layout on launch or after a resize.
        setSidebarVisible(false);
      }
    };
    collapseSidebarForCompactLayout();
    compactLayout.addEventListener("change", collapseSidebarForCompactLayout);
    return () => {
      compactLayout.removeEventListener(
        "change",
        collapseSidebarForCompactLayout,
      );
    };
  }, []);

  useEffect(() => {
    if (loadState.state !== "ready") {
      return;
    }
    const runtimeIds = sessions
      .filter(
        (session) =>
          session.backendMode === "real" &&
          session.runtimeBacked &&
          shouldReconcileSession(session),
      )
      .map((session) => session.id);
    if (runtimeIds.length === 0) {
      return;
    }

    const timer = window.setTimeout(() => {
      void reconcileWorkingSessions(runtimeIds);
    }, WORKING_SESSION_RECONCILE_AFTER_MS);
    return () => window.clearTimeout(timer);
  }, [loadState.state, sessions]);

  async function reconcileWorkingSessions(runtimeIds: string[]): Promise<void> {
    for (const runtimeId of runtimeIds) {
      if (
        !shouldReconcileSession(
          sessionsRef.current.find((session) => session.id === runtimeId) ??
            loadingSession,
        ) ||
        reconcilingRuntimeIds.current.has(runtimeId)
      ) {
        continue;
      }
      const requestedSession = sessionsRef.current.find(
        (session) => session.id === runtimeId,
      );
      if (requestedSession === undefined) continue;
      const reconciliationIdentity =
        captureSessionReconciliationIdentity(requestedSession);
      reconcilingRuntimeIds.current.add(runtimeId);
      try {
        const status = await window.piDeck.chat.getRuntimeStatus({ runtimeId });
        setSessions((current) =>
          updateSessionByRuntimeId(current, runtimeId, (session) =>
            isSessionReconciliationIdentityCurrent(
              session,
              reconciliationIdentity,
            ) && shouldReconcileSession(session)
              ? reconcileSessionWithRuntimeStatus(session, status)
              : session,
          ),
        );
        const currentSession = sessionsRef.current.find(
          (session) => session.id === runtimeId,
        );
        // Do not let poll A schedule or clear retries for a newer turn B. The
        // same identity guard inside setSessions is authoritative for state.
        if (
          currentSession !== undefined &&
          isSessionReconciliationIdentityCurrent(
            currentSession,
            reconciliationIdentity,
          )
        ) {
          if (
            status.state.isAgentActive &&
            shouldReconcileSession(currentSession)
          ) {
            scheduleRuntimeStatusRetry(runtimeId);
          } else {
            clearRuntimeStatusRetry(runtimeId);
          }
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        setSessions((current) =>
          updateSessionByRuntimeId(current, runtimeId, (session) =>
            isSessionReconciliationIdentityCurrent(
              session,
              reconciliationIdentity,
            ) && isLifecycleTransition(session.status)
              ? appendNonfatalDiagnostic(session, {
                  tone: "error",
                  content: `Could not reconcile Pi runtime: ${message}`,
                })
              : session,
          ),
        );
      } finally {
        reconcilingRuntimeIds.current.delete(runtimeId);
      }
    }
  }

  function scheduleRuntimeStatusRetry(runtimeId: string): void {
    if (reconciliationRetryTimers.current.has(runtimeId)) {
      return;
    }
    const attempt = reconciliationRetryAttempts.current.get(runtimeId) ?? 0;
    const delayMs = Math.min(
      WORKING_SESSION_RECONCILE_AFTER_MS * 2 ** attempt,
      30_000,
    );
    reconciliationRetryAttempts.current.set(runtimeId, attempt + 1);
    const timer = window.setTimeout(() => {
      reconciliationRetryTimers.current.delete(runtimeId);
      if (
        shouldReconcileSession(
          sessionsRef.current.find((session) => session.id === runtimeId) ??
            loadingSession,
        )
      ) {
        void reconcileWorkingSessions([runtimeId]);
      }
    }, delayMs);
    reconciliationRetryTimers.current.set(runtimeId, timer);
  }

  function clearRuntimeStatusRetry(runtimeId: string): void {
    const timer = reconciliationRetryTimers.current.get(runtimeId);
    if (timer !== undefined) {
      window.clearTimeout(timer);
      reconciliationRetryTimers.current.delete(runtimeId);
    }
    reconciliationRetryAttempts.current.delete(runtimeId);
  }

  function attachmentOwnerForSession(sessionId: string): string {
    return getOrCreateAttachmentOwnerGeneration(
      attachmentOwnersBySession.current,
      blockedAttachmentOwnerIds.current,
      sessionId,
      () => createId("attachment-owner"),
    );
  }

  function blockAttachmentOwner(sessionId: string): void {
    blockedAttachmentOwnerIds.current.add(sessionId);
  }

  function unblockAttachmentOwner(sessionId: string): void {
    blockedAttachmentOwnerIds.current.delete(sessionId);
  }

  function releaseSelectedAttachmentTokens(
    ownerId: string,
    selectedPathTokens: readonly string[],
  ): void {
    void releaseAttachmentTokens(
      window.piDeck.attachments,
      ownerId,
      selectedPathTokens,
    ).catch(() => undefined);
  }

  function discardComposerAttachmentOwner(sessionId: string): void {
    discardComposerAttachmentOwners([sessionId]);
  }

  function discardComposerAttachmentOwners(
    sessionIds: readonly string[],
  ): void {
    const uniqueSessionIds = [...new Set(sessionIds)];
    if (uniqueSessionIds.length === 0) {
      return;
    }
    const discardedSessions = sessionsRef.current.filter((session) =>
      uniqueSessionIds.includes(session.id),
    );
    for (const sessionId of uniqueSessionIds) {
      attachmentReselectionSessionIdsRef.current.delete(sessionId);
    }
    reportComposerDraftPersistenceResult(
      composerDraftPersistenceRef.current!.discardSessions(discardedSessions),
    );
    const ownerIds: string[] = [];
    for (const sessionId of uniqueSessionIds) {
      blockAttachmentOwner(sessionId);
      const ownerId = attachmentOwnersBySession.current.get(sessionId);
      if (ownerId !== undefined) {
        ownerIds.push(ownerId);
        attachmentOwnersBySession.current.delete(sessionId);
      }
    }
    setComposerDrafts((items) =>
      clearComposerDraftsForSessions(items, uniqueSessionIds),
    );
    for (const ownerId of ownerIds) {
      void releaseAttachmentOwner(window.piDeck.attachments, ownerId).catch(
        () => undefined,
      );
    }
  }

  function expireComposerAttachmentsPreservingText(sessionId: string): void {
    const session = sessionsRef.current.find((item) => item.id === sessionId);
    const draft = composerDraftForSession(composerDraftsRef.current, sessionId);
    const hadAttachments = draft.attachments.length > 0;
    blockAttachmentOwner(sessionId);
    const ownerId = attachmentOwnersBySession.current.get(sessionId);
    attachmentOwnersBySession.current.delete(sessionId);
    if (ownerId !== undefined) {
      void releaseAttachmentOwner(window.piDeck.attachments, ownerId).catch(
        () => undefined,
      );
    }
    if (hadAttachments) {
      attachmentReselectionSessionIdsRef.current.add(sessionId);
      if (session !== undefined) {
        reportComposerDraftPersistenceResult(
          composerDraftPersistenceRef.current!.markAttachmentsNeedReselection(
            session,
          ),
        );
      }
      setComposerDrafts((items) =>
        updateComposerDraft(items, sessionId, (current) => ({
          ...current,
          attachments: [],
        })),
      );
      if (selectedSessionIdRef.current === sessionId) {
        setComposerError(
          "Attachments expired when the Pi worker exited. Draft text was kept; reselect attachments before sending.",
        );
      }
    }
  }

  /**
   * Complete only the exact rows and composer generations that main confirmed
   * absent. A result is authoritative about a file, not about a newer row or
   * draft which happened to reuse its runtime id while IPC was in flight.
   */
  function finalizeSavedSessionDeletion(
    candidates: readonly SessionDeletionConfirmation[],
    deletedSessionFiles: readonly string[],
  ): void {
    const deletedFiles = new Set(deletedSessionFiles);
    const removed = candidates.filter((candidate) =>
      deletedFiles.has(candidate.sessionFile),
    );
    const removedIds = new Set(removed.map((candidate) => candidate.sessionId));

    for (const candidate of candidates) {
      // The blocker protects only this transaction; keep a newer owner usable
      // even if the old file was deleted.
      unblockAttachmentOwner(candidate.sessionId);
    }
    if (removed.length === 0) return;

    const cleanup = removed.filter((candidate) => {
      const current = sessionsRef.current.find(
        (session) =>
          session.id === candidate.sessionId &&
          session.sessionFile === candidate.sessionFile,
      );
      return (
        current !== undefined &&
        sessionDeletionCleanupMatches(
          candidate,
          current,
          composerDraftsRef.current,
          composerRevision(candidate.sessionId),
          attachmentOwnersBySession.current.get(candidate.sessionId),
        )
      );
    });
    const cleanupIds = new Set(cleanup.map((candidate) => candidate.sessionId));
    const cleanupSessions = sessionsRef.current.filter(
      (session) =>
        cleanupIds.has(session.id) &&
        cleanup.some(
          (candidate) =>
            candidate.sessionId === session.id &&
            candidate.sessionFile === session.sessionFile,
        ),
    );
    if (cleanupSessions.length > 0) {
      reportComposerDraftPersistenceResult(
        composerDraftPersistenceRef.current!.discardSessions(cleanupSessions),
      );
    }
    const ownerIds = cleanup.flatMap((candidate) => {
      const ownerId = attachmentOwnersBySession.current.get(
        candidate.sessionId,
      );
      if (ownerId !== candidate.attachmentOwnerId) return [];
      attachmentReselectionSessionIdsRef.current.delete(candidate.sessionId);
      attachmentOwnersBySession.current.delete(candidate.sessionId);
      return ownerId === undefined ? [] : [ownerId];
    });
    if (cleanupIds.size > 0) {
      setComposerDrafts((items) => {
        let next = items;
        for (const candidate of cleanup) {
          // Do not clear text or attachments entered after the acknowledged
          // snapshot. That newer generation is intentionally retained.
          if (
            composerRevision(candidate.sessionId) === candidate.composerRevision
          ) {
            next = clearComposerDraftsForSessions(next, [candidate.sessionId]);
          }
        }
        return next;
      });
    }
    for (const ownerId of ownerIds) {
      void releaseAttachmentOwner(window.piDeck.attachments, ownerId).catch(
        () => undefined,
      );
    }

    // Remove only a row which still names the file main removed. Never clean
    // by id alone: an incoming canonical row can legitimately reuse that id.
    const remainingSessions = sessionsRef.current.filter(
      (session) =>
        !removed.some(
          (candidate) =>
            candidate.sessionId === session.id &&
            candidate.sessionFile === session.sessionFile,
        ),
    );
    setSessions((items) =>
      items.filter(
        (session) =>
          !removed.some(
            (candidate) =>
              candidate.sessionId === session.id &&
              candidate.sessionFile === session.sessionFile,
          ),
      ),
    );
    if (removedIds.has(selectedSessionIdRef.current)) {
      const nextSession =
        remainingSessions.find((session) => session.runtimeBacked) ??
        remainingSessions[0];
      if (nextSession !== undefined) {
        setSelectedSessionId(nextSession.id);
      } else {
        void handleNewSession();
      }
    }
  }

  function canAcceptAttachmentsForSession(sessionId: string): boolean {
    const session = sessionsRef.current.find((item) => item.id === sessionId);
    return (
      session !== undefined &&
      !isLifecycleTransition(session.status) &&
      !blockedAttachmentOwnerIds.current.has(sessionId)
    );
  }

  function acceptImportedAttachments(
    sessionId: string,
    ownerId: string,
    imported: AttachmentDraft[],
  ): boolean {
    const ownerIsCurrent =
      attachmentOwnersBySession.current.get(sessionId) === ownerId;
    if (!ownerIsCurrent || !canAcceptAttachmentsForSession(sessionId)) {
      releaseSelectedAttachmentTokens(ownerId, attachmentTokens(imported));
      return false;
    }

    setComposerDrafts((items) => {
      // The native picker/import may resolve after its target session was
      // closed, resumed, or began delivery. Never create an orphan composer
      // draft in that case or attach it to a newer owner generation.
      if (
        !canAcceptAttachmentsForSession(sessionId) ||
        attachmentOwnersBySession.current.get(sessionId) !== ownerId
      ) {
        releaseSelectedAttachmentTokens(ownerId, attachmentTokens(imported));
        return items;
      }
      const current = composerDraftForSession(items, sessionId);
      const merged = mergeAttachmentDrafts(current.attachments, imported);
      if (merged.attachments !== current.attachments) {
        reviseComposer(sessionId);
      }
      releaseSelectedAttachmentTokens(
        ownerId,
        attachmentTokens(merged.discarded),
      );
      return updateComposerDraft(items, sessionId, (draft) => ({
        ...draft,
        attachments: merged.attachments,
      }));
    });
    return true;
  }

  async function transferComposerAttachmentOwnership(
    previousSessionId: string,
    sessionId: string,
    attachmentsToTransfer: AttachmentDraft[],
  ): Promise<boolean> {
    if (previousSessionId === sessionId) {
      return true;
    }
    const previousOwnerId =
      attachmentOwnersBySession.current.get(previousSessionId);
    const readyTokens = attachmentTokens(
      attachmentsToTransfer.filter(
        (attachment) => attachment.status === "ready",
      ),
    );
    if (readyTokens.length === 0) {
      if (previousOwnerId !== undefined) {
        attachmentOwnersBySession.current.delete(previousSessionId);
        void releaseAttachmentOwner(
          window.piDeck.attachments,
          previousOwnerId,
        ).catch(() => undefined);
      }
      return true;
    }
    if (previousOwnerId === undefined) {
      return false;
    }

    const existingOwnerId = attachmentOwnersBySession.current.get(sessionId);
    const ownerId = existingOwnerId ?? attachmentOwnerForSession(sessionId);
    try {
      await transferAttachmentOwnership(
        window.piDeck.attachments,
        previousOwnerId,
        previousSessionId,
        ownerId,
        sessionId,
        attachmentsToTransfer,
      );
      // Revoke the old generation after its represented tokens moved. Any
      // omitted stale token is discarded rather than following the session.
      void releaseAttachmentOwner(
        window.piDeck.attachments,
        previousOwnerId,
      ).catch(() => undefined);
      attachmentOwnersBySession.current.delete(previousSessionId);
      return true;
    } catch {
      if (existingOwnerId === undefined) {
        attachmentOwnersBySession.current.delete(sessionId);
        void releaseAttachmentOwner(window.piDeck.attachments, ownerId).catch(
          () => undefined,
        );
      }
      return false;
    }
  }

  function applyRuntimeEvent(event: ChatRuntimeEvent): void {
    // Recovery starts from a durable snapshot and replays only events observed
    // after its read began. Unsupported/no-op events therefore do not force a
    // broad "prefer current" merge or erase reducer-owned terminal metadata.
    attachedRecoveryEvents.current.get(event.runtimeId)?.push(event);
    if (event.type === "agent_end" || event.type === "worker_exit") {
      clearRuntimeStatusRetry(event.runtimeId);
    }
    if (event.type === "agent_end") {
      unblockAttachmentOwner(event.runtimeId);
    }
    if (
      event.type === "worker_exit" &&
      intentionallyClosingRuntimeIds.current.delete(event.runtimeId)
    ) {
      return;
    }
    if (event.type === "worker_exit") {
      // Main has released attachment authority, but unsent text still belongs
      // to the stable native session and must survive orderly app shutdown.
      expireComposerAttachmentsPreservingText(event.runtimeId);
    }
    setSessions((current) =>
      updateSessionByRuntimeId(current, event.runtimeId, (session) =>
        reduceRuntimeEvent(session, event),
      ),
    );
  }

  function handleComposerKeyDown(
    event: KeyboardEvent<HTMLTextAreaElement>,
  ): void {
    const historyDirection = promptHistoryDirectionForKeyEvent(event);
    if (historyDirection !== undefined) {
      const target = event.currentTarget;
      const canNavigate =
        historyDirection === "up"
          ? canNavigatePromptHistoryUp(target)
          : canNavigatePromptHistoryDown(target);
      if (canNavigate) {
        const navigation = navigatePromptHistory(
          promptHistoryStateRef.current,
          submittedPromptHistory(selectedSession.timeline),
          target.value,
          historyDirection,
        );
        if (navigation !== undefined) {
          event.preventDefault();
          promptHistoryStateRef.current = navigation.state;
          reviseComposer(selectedSession.id);
          setComposerDrafts((items) =>
            updateComposerDraft(items, selectedSession.id, (current) => ({
              ...current,
              text: navigation.text,
              slashOpen: false,
            })),
          );
          window.requestAnimationFrame(() => {
            const caret =
              historyDirection === "up" ? 0 : navigation.text.length;
            target.setSelectionRange(caret, caret);
          });
          return;
        }
      }
    }

    if (
      event.key !== "Enter" ||
      event.shiftKey ||
      event.nativeEvent.isComposing
    ) {
      return;
    }
    event.preventDefault();
    if (isWorking && !canSendTask) {
      handleSteer();
    } else {
      handleSend();
    }
  }

  function handleSidebarVisibleChange(value: boolean): void {
    setSidebarVisible(value);
    saveSidebarVisiblePreference(value);
  }

  function handleUsageStatsVisibleChange(value: boolean): void {
    setUsageStatsVisible(value);
    saveUsageStatsVisiblePreference(value);
  }

  function handleDraftChange(value: string): void {
    promptHistoryStateRef.current = initialPromptHistoryState();
    reviseComposer(selectedSession.id);
    const next = updateComposerDraft(
      composerDraftsRef.current,
      selectedSession.id,
      (current) => ({
        ...current,
        text: value,
        slashOpen: value.trimStart().startsWith("/"),
      }),
    );
    composerDraftsRef.current = next;
    setComposerDrafts(next);
  }

  function handleDraftWorkspaceChange(
    sessionId: string,
    workspaceId: string,
  ): void {
    if (draftStartAttemptsRef.current.has(sessionId)) return;
    const workspace = newSessionWorkspaceChoices.find(
      (candidate) => candidate.id === workspaceId,
    );
    if (workspace === undefined) {
      setComposerError("That workspace is not available for new sessions.");
      return;
    }
    const draftSession = sessionsRef.current.find(
      (session) => session.id === sessionId,
    );
    setComposerError(null);
    setSessions((items) =>
      items.map((session) =>
        session.id === sessionId &&
        session.draftSession === true &&
        !session.runtimeBacked
          ? rehomeDraftSession(session, workspace)
          : session,
      ),
    );
    if (
      draftSession?.draftSession === true &&
      !draftSession.runtimeBacked &&
      draftSession.backendMode === "real"
    ) {
      // The target is not necessarily the visible workspace, so its inventory
      // is not loaded by view activation. Start its probe at rehome and share
      // it with Send below.
      void ensureDraftModelConfiguration(
        rehomeDraftSession(draftSession, workspace),
        workspace,
      );
    }
    setUiMessage(`New session workspace set to ${workspace.name}.`);
  }

  function handleDismissSlashPicker(): void {
    setComposerDrafts((items) =>
      updateComposerDraft(items, selectedSession.id, (current) => ({
        ...current,
        slashOpen: false,
      })),
    );
  }

  function handleToggleActivity(): void {
    showAllWork();
  }

  function handleOpenWorkflows(): void {
    setWorkflowError(undefined);
    if (workflowBuilderEditor?.draft) {
      showWorkflowSurface("builder");
      return;
    }
    showWorkflowSurface("agentHome");
  }

  function handleOpenWorkspaceActivity(workspaceId: string): void {
    showWork(workspaceWorkView(workspaceId).scope);
  }

  function handleActivityScopeChange(scope: WorkScope): void {
    showWork(scope);
  }

  function handleActivityFilterChange(filter: ActivityInboxFilter): void {
    setActivityFiltersByScope((current) => ({
      ...current,
      [activityFilterScopeKey]: filter,
    }));
  }

  function handleActivitySearchQueryChange(query: string): void {
    setActivitySearchQueriesByScope((current) => ({
      ...current,
      [activityFilterScopeKey]: query,
    }));
  }

  function handleBackToWork(): void {
    if (primaryView.kind !== "session") return;
    const generation = beginNavigation();
    pendingActivityFocusItemId.current =
      lastOpenedActivityItemId.current ?? null;
    if (!isNavigationCurrent(generation)) return;
    setPrimaryView(backToWorkView(primaryView));
  }

  async function handleSaveAgentWorkflow(
    editorSessionId: string,
    workflow: WorkflowDefinition,
    scopeWorkspaceId: string | null,
    saveDraft: AgentWorkflowBuilderDraft,
  ): Promise<void> {
    const workspaceId = currentWorkspaceRef.current.id;
    const editorAtSave = workflowBuilderEditorsRef.current[workspaceId];
    // Acquire App-owned identity before navigation fencing or IPC. A mounted
    // retained editor can call twice before React has painted a disabled Save.
    if (
      editorAtSave?.sessionId !== editorSessionId ||
      workflowBuilderSaveOperations.current.has(editorSessionId)
    )
      return;
    const operation = Symbol(editorSessionId);
    workflowBuilderSaveOperations.current.set(editorSessionId, operation);
    setWorkflowBuilderSavePending((current) => ({
      ...current,
      [editorSessionId]: true,
    }));
    const generation = beginNavigation();
    const release = () => {
      if (
        workflowBuilderSaveOperations.current.get(editorSessionId) !== operation
      )
        return;
      workflowBuilderSaveOperations.current.delete(editorSessionId);
      setWorkflowBuilderSavePending((current) => {
        const { [editorSessionId]: _completed, ...remaining } = current;
        return remaining;
      });
    };
    try {
      const saved = editorAtSave?.definition
        ? await window.piDeck.workflows.updateWorkflow({
            workspaceId,
            scopeWorkspaceId,
            workflow,
          })
        : await window.piDeck.workflows.createWorkflow({
            workspaceId,
            scopeWorkspaceId,
            workflow,
          });
      setWorkflowDefinitions((current) =>
        saved.scopeWorkspaceId === null ||
        saved.scopeWorkspaceId === workspaceId
          ? [
              saved.workflow,
              ...current.filter(
                (candidate) => candidate.id !== saved.workflow.id,
              ),
            ]
          : current.filter((candidate) => candidate.id !== saved.workflow.id),
      );
      setWorkflowScopes((current) => ({
        ...current,
        [saved.workflow.id]: saved.scopeWorkspaceId,
      }));
      // Clear only the exact snapshot accepted by persistence. This runs even
      // after workspace navigation, while the route/message remain owned by
      // the newer workspace.
      replaceWorkflowBuilderEditors((current) =>
        completeWorkflowBuilderSave(
          current,
          workspaceId,
          editorSessionId,
          saveDraft,
          saved.workflow,
          saved.scopeWorkspaceId,
        ),
      );
      // The draft/baseline transition above is queued before the matching
      // operation is released, so returning to a retained editor cannot issue
      // a create with the old anonymous identity.
      release();
      if (isNavigationCurrent(generation)) {
        showWorkflowSurface("workflows", generation);
        setWorkflowError(undefined);
        setUiMessage(`Saved ${workflow.name}.`);
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      // This update deliberately does not depend on the current workspace:
      // the request can fail after navigation unmounted its builder.
      replaceWorkflowBuilderEditors((current) =>
        retainWorkflowBuilderSaveFailure(
          current,
          workspaceId,
          editorSessionId,
          saveDraft,
          message,
        ),
      );
      release();
      if (isNavigationCurrent(generation)) setWorkflowError(message);
      throw error;
    }
  }

  const handleWorkflowBuilderDraftChange = useCallback(
    (draft: AgentWorkflowBuilderDraft): void => {
      const editorSessionId = workflowBuilderEditor?.sessionId;
      if (editorSessionId === undefined) return;
      replaceWorkflowBuilderEditors((current) =>
        retainWorkflowBuilderDraft(
          current,
          currentWorkspace.id,
          editorSessionId,
          draft,
        ),
      );
    },
    [currentWorkspace.id, workflowBuilderEditor?.sessionId],
  );

  const updateLegacyWorkflowRun = (run: WorkflowRun): void => {
    setLegacyWorkflowRuns((current) => [
      run,
      ...current.filter((item) => item.id !== run.id),
    ]);
  };

  async function refreshLegacyWorkflowShutdownStatus(
    runId: string,
  ): Promise<void> {
    const generation = navigationGeneration.current;
    const workspaceId = currentWorkspaceRef.current.id;
    const status = await window.piDeck.workflows.getShutdownStatus({ runId });
    if (
      !isNavigationCurrent(generation) ||
      currentWorkspaceRef.current.id !== workspaceId ||
      workflowView !== "legacyRun" ||
      legacyWorkflowRunId !== runId
    )
      return;
    setWorkflowShutdownStatuses((current) => ({
      ...current,
      [workflowShutdownStatusKey("legacy", runId)]: status,
    }));
  }

  async function refreshCanonicalWorkflowShutdownStatus(
    runId: string,
  ): Promise<void> {
    const generation = navigationGeneration.current;
    const workspaceId = currentWorkspaceRef.current.id;
    const status = await window.piDeck.workflows.canonicalGetShutdownStatus({
      runId,
    });
    if (
      !isNavigationCurrent(generation) ||
      currentWorkspaceRef.current.id !== workspaceId ||
      workflowView !== "occurrenceRun" ||
      workflowOccurrenceRunId !== runId
    )
      return;
    setWorkflowShutdownStatuses((current) => ({
      ...current,
      [workflowShutdownStatusKey("canonical", runId)]: status,
    }));
  }

  async function handleRetryLegacyWorkflowShutdown(): Promise<void> {
    const runId = legacyWorkflowRunId;
    if (!runId) return;
    const generation = navigationGeneration.current;
    const workspaceId = currentWorkspaceRef.current.id;
    try {
      const status = await window.piDeck.workflows.retryShutdown({ runId });
      if (
        !isNavigationCurrent(generation) ||
        currentWorkspaceRef.current.id !== workspaceId ||
        workflowView !== "legacyRun" ||
        legacyWorkflowRunId !== runId
      )
        return;
      setWorkflowShutdownStatuses((current) => ({
        ...current,
        [workflowShutdownStatusKey("legacy", runId)]: status,
      }));
      setWorkflowError(undefined);
    } catch (error) {
      if (
        isNavigationCurrent(generation) &&
        currentWorkspaceRef.current.id === workspaceId &&
        workflowView === "legacyRun" &&
        legacyWorkflowRunId === runId
      )
        setWorkflowError(
          `Retry shutdown failed: ${workflowActionErrorMessage(error, "The shutdown request was rejected.")}`,
        );
    }
  }

  async function handleStopLegacyWorkflow(): Promise<void> {
    if (!legacyWorkflowRunId) return;
    updateLegacyWorkflowRun(
      await window.piDeck.workflows.stopRun({ runId: legacyWorkflowRunId }),
    );
    await refreshLegacyWorkflowShutdownStatus(legacyWorkflowRunId);
  }

  async function handleRetryCanonicalWorkflowShutdown(): Promise<void> {
    const runId = workflowOccurrenceRunId;
    if (!runId) return;
    const generation = navigationGeneration.current;
    const workspaceId = currentWorkspaceRef.current.id;
    try {
      const status = await window.piDeck.workflows.canonicalRetryShutdown({
        runId,
      });
      if (
        !isNavigationCurrent(generation) ||
        currentWorkspaceRef.current.id !== workspaceId ||
        workflowView !== "occurrenceRun" ||
        workflowOccurrenceRunId !== runId
      )
        return;
      setWorkflowShutdownStatuses((current) => ({
        ...current,
        [workflowShutdownStatusKey("canonical", runId)]: status,
      }));
      setWorkflowError(undefined);
    } catch (error) {
      if (
        isNavigationCurrent(generation) &&
        currentWorkspaceRef.current.id === workspaceId &&
        workflowView === "occurrenceRun" &&
        workflowOccurrenceRunId === runId
      )
        setWorkflowError(
          `Retry shutdown failed: ${workflowActionErrorMessage(error, "The shutdown request was rejected.")}`,
        );
    }
  }

  async function handleRetryLegacyWorkflowStep(
    step: WorkflowStepRun,
  ): Promise<void> {
    if (!legacyWorkflowRunId) return;
    updateLegacyWorkflowRun(
      await window.piDeck.workflows.retryStep({
        runId: legacyWorkflowRunId,
        stepRunId: step.id,
      }),
    );
  }
  async function handleRetryLegacyWorkflowCondition(
    transition: WorkflowTransitionRun,
  ): Promise<void> {
    if (!legacyWorkflowRunId) return;
    updateLegacyWorkflowRun(
      await window.piDeck.workflows.retryCondition({
        runId: legacyWorkflowRunId,
        transitionRunId: transition.id,
      }),
    );
  }
  async function handleOverrideLegacyWorkflowCondition(
    transition: WorkflowTransitionRun,
    decision: "yes" | "no",
    rationale: string,
  ): Promise<void> {
    if (!legacyWorkflowRunId) return;
    updateLegacyWorkflowRun(
      await window.piDeck.workflows.overrideCondition({
        runId: legacyWorkflowRunId,
        transitionRunId: transition.id,
        decision,
        rationale,
      }),
    );
  }
  async function handleApproveLegacyWorkflowGate(
    step: WorkflowStepRun,
    action: "approve" | "skip" | "stop",
  ): Promise<void> {
    if (!legacyWorkflowRunId) return;
    updateLegacyWorkflowRun(
      await window.piDeck.workflows.approveGate({
        runId: legacyWorkflowRunId,
        stepRunId: step.id,
        action,
      }),
    );
  }

  async function handleOpenWorkflowSession(sessionReference: {
    runtimeId?: string | undefined;
    sessionFile?: string | undefined;
  }): Promise<void> {
    const generation = beginNavigation();
    lastOpenedActivityItemId.current = undefined;
    const origin = workOriginForPrimaryView(
      primaryView,
      currentWorkspaceRef.current.id,
    );
    const runtimeSession = sessionReference.runtimeId
      ? sessionsRef.current.find(
          (session) => session.id === sessionReference.runtimeId,
        )
      : undefined;
    if (runtimeSession !== undefined) {
      handleSelectSession(runtimeSession.id);
      return;
    }
    if (sessionReference.runtimeId !== undefined) {
      try {
        const snapshot = await window.piDeck.chat.getSnapshot({
          runtimeId: sessionReference.runtimeId,
        });
        const session = sessionFromSnapshot(snapshot);
        setSessions((current) => upsertRuntimeSession(current, snapshot));
        if (isNavigationCurrent(generation)) {
          showSessionDetail(session.id, origin, generation);
        }
        return;
      } catch (error) {
        if (sessionReference.sessionFile === undefined) {
          if (isNavigationCurrent(generation)) {
            setUiMessage(
              `Could not open the active Pi session: ${error instanceof Error ? error.message : String(error)}. This workflow occurrence has no saved session file to reopen.`,
            );
          }
          return;
        }
      }
    }
    const savedSession = sessionReference.sessionFile
      ? sessionsRef.current.find(
          (session) => session.sessionFile === sessionReference.sessionFile,
        )
      : undefined;
    if (savedSession !== undefined) {
      // This is a new route intent for the existing saved row; its own resume
      // completion will use the current generation and preserve this origin.
      handleSelectSession(savedSession.id);
      return;
    }
    if (sessionReference.sessionFile === undefined) {
      if (isNavigationCurrent(generation)) {
        setUiMessage(
          "This workflow occurrence has no active Pi runtime or saved session file to open.",
        );
      }
      return;
    }
    try {
      // The workflow reference does not carry workspace ownership. Omitting
      // workspaceId lets main resolve the saved file's canonical membership
      // instead of guessing from whichever workspace is currently visible.
      const snapshot = await window.piDeck.chat.resumeSession({
        sessionFile: sessionReference.sessionFile,
      });
      // Keep the runtime returned by resume attached to this row. Replacing it
      // with a saved-session summary loses that runtime id, so its expected
      // SIGTERM/143 close is later applied as an unrelated backend error.
      const session = sessionFromSnapshot(snapshot);
      setSessions((current) => [
        ...current.filter(
          (candidate) =>
            candidate.id !== session.id &&
            candidate.sessionFile !== session.sessionFile,
        ),
        session,
      ]);
      if (isNavigationCurrent(generation)) {
        showSessionDetail(session.id, origin, generation);
      }
    } catch (error) {
      if (isNavigationCurrent(generation)) {
        setUiMessage(
          `Could not open the saved Pi session: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
  }

  async function handleOpenWorkflowOccurrence(
    occurrence: CanonicalNodeOccurrence,
  ): Promise<void> {
    await handleOpenWorkflowSession(
      workflowOccurrenceSessionReference(occurrence),
    );
  }

  async function handleStartAgentWorkflow(
    workflow: WorkflowDefinition,
    inputs: Record<string, string>,
  ) {
    const workspaceId = currentWorkspaceRef.current.id;
    const outcome = await window.piDeck.workflows.canonicalStartRun({
      workflowId: workflow.id,
      workspaceId,
      inputs,
    });
    if (outcome.status !== "started") return outcome;

    const generation = beginNavigation();
    const run = outcome.run;
    setWorkflowOccurrenceRuns((current) => [
      run,
      ...current.filter((item) => item.id !== run.id),
    ]);
    if (!isNavigationCurrent(generation)) return outcome;
    setWorkflowOccurrenceRunId(run.id);
    setLegacyWorkflowRunId(undefined);
    showWorkflowSurface("occurrenceRun", generation);
    return outcome;
  }

  async function handleSelectSession(
    selection:
      | string
      | Pick<SessionViewModel, "id" | "workspaceId" | "sessionFile">,
  ): Promise<void> {
    const source = typeof selection === "string" ? undefined : selection;
    const requestedSessionId =
      typeof selection === "string" ? selection : selection.id;
    // A rendered sidebar button can outlive a synchronous runtime-identity
    // adoption until React commits the replacement row. Bind a stale button
    // to its owner and canonical saved file: an ID reused by another workspace
    // is not its replacement, and a removed source has no route.
    const direct = sessionsRef.current.find(
      (item) => item.id === requestedSessionId,
    );
    const session =
      source === undefined
        ? direct
        : direct?.workspaceId === source.workspaceId &&
            direct.sessionFile === source.sessionFile
          ? direct
          : source.sessionFile === undefined
            ? undefined
            : sessionsRef.current.find(
                (item) =>
                  item.workspaceId === source.workspaceId &&
                  item.sessionFile === source.sessionFile,
              );
    if (source !== undefined && session === undefined) return;
    const sessionId = session?.id ?? requestedSessionId;
    const generation = beginNavigation();
    lastOpenedActivityItemId.current = undefined;
    // Capture the route before workspace activation. A cross-workspace sidebar
    // click changes execution context, but it must not rewrite the Work surface
    // the user came from.
    const navigation = planSessionWorkspaceNavigation({
      generation,
      primaryView,
      activeWorkspaceId: currentWorkspaceRef.current.id,
      ownerWorkspaceId: session?.workspaceId ?? currentWorkspaceRef.current.id,
    });
    const { origin } = navigation;
    if (session?.isResuming === true) {
      return;
    }
    if (session !== undefined && navigation.requiresWorkspaceActivation) {
      const owner = [currentWorkspaceRef.current, ...workspaces].find(
        (workspace) => workspace.id === session.workspaceId,
      );
      if (owner !== undefined) {
        // This is one route transaction: main owns the active workspace, then
        // the renderer refreshes the workspace tree, and only then commits the
        // runtime or canonical saved-session route. switchWorkspaceView keeps
        // every attached runtime row, including the one being opened.
        try {
          if (hasWorkspaceApi(window.piDeck)) {
            const result = await selectWorkspaceOnMain(owner.id);
            if (!isNavigationCurrent(generation)) {
              void reconcileStaleWorkspaceSelection(owner.id, generation);
              return;
            }
            setArchivedWorkspaces(result.archivedWorkspaces ?? []);
            const switched = await switchWorkspaceView(
              result.activeWorkspace ?? owner,
              result.workspaces,
              session.id,
              generation,
            );
            if (!switched || !isNavigationCurrent(generation)) {
              if (!isNavigationCurrent(generation)) {
                void reconcileStaleWorkspaceSelection(owner.id, generation);
              }
              return;
            }
          } else {
            // Keep old project-only preloads usable while the workspace-capable
            // path above remains the authoritative v0.6 transaction.
            const switched = await switchWorkspaceView(
              owner,
              workspaces,
              session.id,
              generation,
            );
            if (!switched || !isNavigationCurrent(generation)) return;
          }
        } catch (error) {
          if (isNavigationCurrent(generation)) {
            setUiMessage(
              `Failed to open session workspace: ${error instanceof Error ? error.message : String(error)}`,
            );
          }
          return;
        }

        if (!isNavigationCurrent(generation)) return;
        if (session.runtimeBacked) {
          showSessionDetail(session.id, origin, generation);
          if (session.backendMode === "real") {
            loadRealCapabilities(session.id);
            if (isAttachedSessionSummary(session)) {
              void hydrateAttachedSession(session, {
                generation,
                showLoading: true,
              });
            }
          }
          return;
        }
        if (
          session.backendMode === "real" &&
          session.resumeBacked === true &&
          session.sessionFile !== undefined
        ) {
          await resumeSession(session, generation, origin);
          return;
        }
        showSessionDetail(session.id, origin, generation);
        return;
      }
    }

    // Same-workspace selection intentionally keeps its existing eager route
    // behavior; only the cross-workspace branch needs the awaited transaction.
    showSessionDetail(sessionId, origin, generation);
    if (
      session?.backendMode === "real" &&
      session.resumeBacked === true &&
      session.sessionFile !== undefined
    ) {
      void resumeSession(session, generation, origin);
      return;
    }
    if (session?.backendMode === "real" && session.runtimeBacked) {
      loadRealCapabilities(session.id);
      if (isAttachedSessionSummary(session)) {
        void hydrateAttachedSession(session, {
          generation,
          showLoading: true,
        });
      }
    }
  }

  function handleOpenActivityItem(item: ActivityItem): void {
    void openActivityItem(item);
  }

  async function openActivityItem(item: ActivityItem): Promise<void> {
    if (primaryView.kind === "work") {
      const scopeKey =
        primaryView.scope.type === "all"
          ? "all"
          : `workspace:${primaryView.scope.workspaceId}`;
      const inbox = document.querySelector<HTMLElement>(".activity-inbox");
      if (inbox !== null) {
        activityScrollTopByScope.current.set(scopeKey, inbox.scrollTop);
      }
    }
    const generation = beginNavigation();
    lastOpenedActivityItemId.current = item.id;
    const navigation = planSessionWorkspaceNavigation({
      generation,
      primaryView,
      activeWorkspaceId: currentWorkspaceRef.current.id,
      ownerWorkspaceId: item.workspaceId,
    });
    const { origin } = navigation;
    const targetWorkspace = activityWorkspaces.find(
      (workspace) => workspace.id === item.workspaceId,
    );
    if (targetWorkspace === undefined) {
      setUiMessage(
        "This activity item belongs to a workspace that is unavailable.",
      );
      return;
    }
    const session =
      activitySessionForItem(sessionsRef.current, item) ??
      sessionForActivityItem(item, targetWorkspace);

    // Activate the owner before committing a session route. In particular, an
    // idle saved row must resume from its canonical file rather than briefly
    // rendering a synthetic starter session while the workspace changes.
    if (navigation.requiresWorkspaceActivation) {
      try {
        if (hasWorkspaceApi(window.piDeck)) {
          const result = await selectWorkspaceOnMain(item.workspaceId);
          if (!isNavigationCurrent(generation)) {
            void reconcileStaleWorkspaceSelection(item.workspaceId, generation);
            return;
          }
          setArchivedWorkspaces(result.archivedWorkspaces ?? []);
          const switched = await switchWorkspaceView(
            result.activeWorkspace ?? targetWorkspace,
            result.workspaces,
            undefined,
            generation,
          );
          if (!switched || !isNavigationCurrent(generation)) return;
        } else {
          const switched = await switchWorkspaceView(
            targetWorkspace,
            activityWorkspaces,
            undefined,
            generation,
          );
          if (!switched || !isNavigationCurrent(generation)) return;
        }
      } catch (error) {
        if (isNavigationCurrent(generation)) {
          setUiMessage(
            `Failed to open activity workspace: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
        return;
      }
    }

    if (!isNavigationCurrent(generation)) return;
    if (session.runtimeBacked) {
      showSessionDetail(session.id, origin, generation);
      loadRealCapabilities(session.id);
      if (isAttachedSessionSummary(session)) {
        void hydrateAttachedSession(session, {
          generation,
          showLoading: true,
        });
      }
      return;
    }
    if (session.sessionFile !== undefined) {
      // Resume only from the canonical saved-session identity. This is kept
      // separate from new-session creation, so Activity never opens a folder
      // picker when navigating an existing row.
      await resumeSession(session, generation, origin);
      return;
    }
    showSessionDetail(session.id, origin, generation);
  }

  async function resumeSession(
    session: SessionViewModel,
    generation = navigationGeneration.current,
    origin?: WorkOrigin,
  ): Promise<SessionViewModel | undefined> {
    if (session.sessionFile === undefined) {
      return undefined;
    }
    if (isNavigationCurrent(generation)) {
      setComposerError(null);
      setSelectedSessionId(session.id);
      setUiMessage(`Loading previous context for ${session.title}…`);
    }
    blockAttachmentOwner(session.id);
    setSessions((items) =>
      items.map((item) =>
        item.id === session.id
          ? {
              ...item,
              isResuming: true,
              lifecycle: activeSessionLifecycle(),
              status: "reconnecting",
              baseState: "attaching",
              subtitle: "Reconnecting · loading previous context…",
            }
          : item,
      ),
    );
    try {
      const snapshot = await window.piDeck.chat.resumeSession({
        workspaceId: session.workspaceId,
        ...(session.projectId !== undefined
          ? { projectId: session.projectId }
          : {}),
        sessionFile: session.sessionFile,
      });
      const resumed = resumedSessionForCurrentSavedRow(
        {
          ...sessionFromSnapshot(snapshot),
          workspaceId: session.workspaceId,
        },
        currentSessionForSavedResume(sessionsRef.current, session),
      );
      const draftToMove = composerDraftForSession(
        composerDraftsRef.current,
        session.id,
      );
      const transferred = await transferComposerAttachmentOwnership(
        session.id,
        resumed.id,
        draftToMove.attachments,
      );
      if (!transferred) {
        // The worker is usable, but an expired/stale selection cannot safely
        // follow it to the new runtime. Preserve typed text and ask for a
        // fresh attachment instead of carrying a dead token into retry.
        const expiredOwnerId = attachmentOwnersBySession.current.get(
          session.id,
        );
        attachmentOwnersBySession.current.delete(session.id);
        if (expiredOwnerId !== undefined) {
          void releaseAttachmentOwner(
            window.piDeck.attachments,
            expiredOwnerId,
          ).catch(() => undefined);
        }
        setComposerDrafts((items) =>
          updateComposerDraft(items, session.id, (current) => ({
            ...current,
            attachments: [],
          })),
        );
        if (isNavigationCurrent(generation)) {
          setComposerError(
            "One or more attachments expired; reselect them before sending.",
          );
        }
      }
      // The resumed worker owns a new renderer id for the same native file.
      // Rebind before publishing the replacement row so persistence requeues
      // any saved-row restoration that raced this renderer-row replacement.
      reportComposerDraftPersistenceResult(
        composerDraftPersistenceRef.current!.migrateSession(session, resumed),
      );
      // Use the state at completion time: another runtime can stream while
      // this saved session is being resumed. This merge is intentionally not
      // guarded by navigation: the worker must remain retained in background.
      setSessions((items) =>
        replaceResumedSession(
          items,
          session.id,
          resumedSessionForCurrentSavedRow(
            resumed,
            currentSessionForSavedResume(items, session),
          ),
        ),
      );
      if (attachmentReselectionSessionIdsRef.current.delete(session.id)) {
        attachmentReselectionSessionIdsRef.current.add(resumed.id);
      }
      const resumedComposerDrafts = moveComposerDraft(
        composerDraftsRef.current,
        session.id,
        resumed.id,
      );
      composerDraftsRef.current = resumedComposerDrafts;
      setComposerDrafts(resumedComposerDrafts);
      if (isNavigationCurrent(generation)) {
        setSelectedSessionId(resumed.id);
        if (origin !== undefined) {
          showSessionDetail(resumed.id, origin, generation);
        } else {
          replaceSessionDetailId(session.id, resumed.id, generation);
        }
      }
      loadRealCapabilities(resumed.id);
      if (isNavigationCurrent(generation)) {
        setUiMessage(
          resumed.failureKind === "auth-required"
            ? "Reopened saved Pi session. Authentication verification is pending; send an explicit new prompt after repairing Pi login."
            : transferred
              ? "Resumed saved Pi session."
              : "Resumed saved Pi session; reselect expired attachments before sending.",
        );
      }
      return transferred ? resumed : undefined;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (isMissingSessionFileError(message)) {
        // Do not restore the pre-await render's session array here. Runtime
        // events from other workers may have arrived while resume was pending.
        const remainingSessions = removeSessionById(
          sessionsRef.current,
          session.id,
        );
        setSessions((items) => removeSessionById(items, session.id));
        discardComposerAttachmentOwner(session.id);
        if (
          isNavigationCurrent(generation) &&
          selectedSessionIdRef.current === session.id
        ) {
          const nextSession =
            remainingSessions.find((item) => item.runtimeBacked) ??
            remainingSessions[0];
          if (nextSession !== undefined) {
            setSelectedSessionId(nextSession.id);
          }
        }
        if (isNavigationCurrent(generation)) {
          setPrimaryView((current) =>
            current.kind === "session" && current.sessionId === session.id
              ? current.origin
              : current,
          );
          setUiMessage(
            "Saved session file is missing or unreadable. Removed it from the list.",
          );
        }
        return undefined;
      }
      unblockAttachmentOwner(session.id);
      if (isNavigationCurrent(generation)) {
        setUiMessage(`Failed to resume session: ${message}`);
      }
      setSessions((items) =>
        items.map((item) =>
          item.id === session.id
            ? appendDiagnostic(
                {
                  ...item,
                  lifecycle: settleLifecycle(
                    resolveSessionLifecycle(item),
                    "failed",
                    Date.now(),
                  ),
                  status: "error",
                  baseState: "error",
                  isResuming: false,
                  subtitle: "Error · unable to resume saved session",
                },
                { tone: "error", content: `Resume failed: ${message}` },
              )
            : item,
        ),
      );
      return undefined;
    }
  }

  async function resumeSessionAndSend(
    session: SessionViewModel,
    prompt: string,
    promptAttachments: AttachmentDraft[],
  ): Promise<void> {
    const validationError = validateComposerInput({
      attachments: promptAttachments,
      supportsImages: selectedSessionSupportsImages(
        session,
        realModels,
        selectedModel,
        projectModelConfigurationRef.current,
        realCapabilitiesByRuntime,
      ),
    });
    if (validationError !== undefined) {
      setComposerError(validationError);
      return;
    }
    const generation = navigationGeneration.current;
    const origin = workOriginForPrimaryView(
      primaryView,
      currentWorkspaceRef.current.id,
    );
    const resumed = await resumeSession(session, generation, origin);
    if (resumed !== undefined) {
      await sendPrompt(
        resumed.id,
        prompt,
        promptAttachments,
        "parent",
        {},
        resumed,
      );
    }
  }

  function handleSend(): void {
    if (!canSend && !canSendTask) {
      return;
    }
    if (submissionBlockedByPendingRecovery(selectedSession)) return;
    promptHistoryStateRef.current = initialPromptHistoryState();
    const prompt = draft.trimEnd();
    const promptAttachments = attachments;
    // A rehomed draft has no runtime inventory. Let its first-send path await
    // the target workspace probe before applying the same fail-closed guard.
    if (selectedSession.draftSession === true) {
      void startDraftSessionAndSend(
        selectedSession,
        prompt,
        promptAttachments,
        promptDestination,
        promptWorkerOverrides,
      );
      return;
    }
    const validationError = validateComposerInput({
      attachments: promptAttachments,
      supportsImages: selectedSessionSupportsImages(
        selectedSession,
        realModels,
        selectedModel,
        projectModelConfigurationRef.current,
        realCapabilitiesByRuntime,
      ),
    });
    if (validationError !== undefined) {
      setComposerError(validationError);
      return;
    }
    if (
      selectedSession.resumeBacked === true &&
      selectedSession.sessionFile !== undefined
    ) {
      void resumeSessionAndSend(selectedSession, prompt, promptAttachments);
      return;
    }
    if (!selectedSession.runtimeBacked) {
      setComposerError(
        "This session row is not attached to a Pi runtime. Select a real backend session or relaunch in real mode.",
      );
      return;
    }

    void sendPrompt(
      selectedSession.id,
      prompt,
      promptAttachments,
      promptDestination,
      promptWorkerOverrides,
    );
  }

  async function startDraftSessionAndSend(
    draftSession: SessionViewModel,
    prompt: string,
    promptAttachments: AttachmentDraft[],
    destination: "parent" | "newTaskSession",
    overrides: ParallelWorkerSettings,
  ): Promise<void> {
    const generation = navigationGeneration.current;
    if (submissionBlockedByPendingRecovery(draftSession)) return;
    if (draftStartAttemptsRef.current.has(draftSession.id)) return;

    // Fence the original composer before discovery can yield. The starting row
    // disables text/model/workspace controls, while this owner fence also
    // rejects picker/import and attachment-removal races.
    const attempt = createId("draft-start");
    const attachmentOwnerId = attachmentOwnersBySession.current.get(
      draftSession.id,
    );
    draftStartAttemptsRef.current.set(draftSession.id, attempt);
    const isCurrentDraftStartAttempt = (): boolean => {
      const currentDraft = sessionsRef.current.find(
        (session) => session.id === draftSession.id,
      );
      return draftStartAttemptIsCurrent({
        disposed: rendererDisposedRef.current,
        attempt,
        currentAttempt: draftStartAttemptsRef.current.get(draftSession.id),
        workspaceId: draftSession.workspaceId,
        currentDraft,
        attachmentOwnerId,
        currentAttachmentOwnerId: attachmentOwnersBySession.current.get(
          draftSession.id,
        ),
      });
    };
    blockAttachmentOwner(draftSession.id);
    setSessions((items) =>
      items.map((session) =>
        session.id === draftSession.id
          ? {
              ...session,
              lifecycle: activeSessionLifecycle(),
              status: "starting",
              baseState: "attaching",
              completedAtMs: undefined,
              subtitle: "Starting · launching Pi RPC worker for first prompt",
            }
          : session,
      ),
    );
    setUiMessage("Starting Pi for this session…");
    let createdRuntimeId: string | undefined;
    let backendSession: SessionViewModel | undefined;
    try {
      // A draft's worker does not exist yet. For image input, query its owner
      // workspace before validation; an empty target cache is unknown, not
      // evidence that the selected model rejects images.
      const draftWorkspace = workspaceForSessionOwner(
        draftSession,
        currentWorkspace,
        workspaces,
      );
      const needsImageReadiness =
        draftSession.backendMode === "real" &&
        promptAttachments.some((attachment) => attachment.kind === "image");
      const discoveredConfiguration = needsImageReadiness
        ? await ensureDraftModelConfiguration(draftSession, draftWorkspace)
        : undefined;
      if (!isCurrentDraftStartAttempt()) {
        throw new Error("New session draft changed before Pi could start.");
      }
      const currentDraft = sessionsRef.current.find(
        (session) => session.id === draftSession.id,
      )!;
      const capabilityDraft =
        discoveredConfiguration === undefined
          ? currentDraft
          : applyPiDefaultsToDraftSessions(
              [currentDraft],
              draftWorkspace.id,
              discoveredConfiguration,
            )[0]!;
      const capabilityConfigurations =
        discoveredConfiguration === undefined
          ? projectModelConfigurationRef.current
          : new Map(projectModelConfigurationRef.current).set(
              draftWorkspace.id,
              discoveredConfiguration,
            );
      const validationError = validateComposerInput({
        attachments: promptAttachments,
        supportsImages: selectedSessionSupportsImages(
          capabilityDraft,
          discoveredConfiguration?.models ?? realModels,
          selectedModel,
          capabilityConfigurations,
          realCapabilitiesByRuntime,
        ),
      });
      if (validationError !== undefined) throw new Error(validationError);
      setComposerError(null);
      // The draft owns durable workspace membership. Do not let a later
      // workspace selection redirect first-send materialization elsewhere.
      const draftProjectId =
        draftSession.projectId ?? projectIdForWorkspace(draftWorkspace);
      const initialMultitaskMode =
        multitask[draftSession.id]?.mode ?? "sequential";
      // An unsent draft choice is local to that draft. Reserve default
      // promotion only when its real runtime creation is dispatched, then
      // confirm it after every startup configuration RPC succeeds. This shares
      // the attached-runtime intent clock, so a later confirmed attached
      // choice wins even if this materialization finishes afterwards.
      const materializationIntent =
        draftSession.backendMode === "real"
          ? configurationTransactionsRef.current.beginWorkspaceMaterialization(
              draftSession.workspaceId,
            )
          : undefined;
      let snapshot = await createSessionForWorkspace(
        window.piDeck,
        draftWorkspace,
        draftProjectId,
        initialMultitaskMode,
      );
      // Configuration RPCs can fail after main has successfully spawned and
      // registered this worker. Retain the original id so this setup attempt
      // can be rolled back instead of becoming an invisible capacity consumer.
      createdRuntimeId = snapshot.runtimeId;
      if (!isCurrentDraftStartAttempt()) {
        throw new Error("New session draft changed before Pi could start.");
      }
      const selectedDraftModel = parseModelLabel(capabilityDraft.modelLabel);
      if (selectedDraftModel !== undefined) {
        snapshot = await window.piDeck.chat.setModel({
          runtimeId: snapshot.runtimeId,
          provider: selectedDraftModel.provider,
          modelId: selectedDraftModel.modelId,
        });
        if (!isCurrentDraftStartAttempt()) {
          throw new Error("New session draft changed before Pi could start.");
        }
      }
      if (capabilityDraft.thinkingLevel !== undefined) {
        snapshot = await window.piDeck.chat.setThinking({
          runtimeId: snapshot.runtimeId,
          level: capabilityDraft.thinkingLevel,
        });
        if (!isCurrentDraftStartAttempt()) {
          throw new Error("New session draft changed before Pi could start.");
        }
      }
      // Draft defaults are local until a runtime exists. Persist them before
      // routing the first prompt so its worker sees the selected defaults.
      const draftWorkerDefaults = multitask[draftSession.id]?.settings ?? {};
      const persistedWorkerDefaults =
        await window.piDeck.multitask.updateSettings({
          runtimeId: snapshot.runtimeId,
          settings: draftWorkerDefaults,
        });
      if (!isCurrentDraftStartAttempt()) {
        throw new Error("New session draft changed before Pi could start.");
      }
      const transferred = await transferComposerAttachmentOwnership(
        draftSession.id,
        snapshot.runtimeId,
        promptAttachments,
      );
      if (!transferred) {
        const expiredOwnerId = attachmentOwnersBySession.current.get(
          draftSession.id,
        );
        attachmentOwnersBySession.current.delete(draftSession.id);
        if (expiredOwnerId !== undefined) {
          void releaseAttachmentOwner(
            window.piDeck.attachments,
            expiredOwnerId,
          ).catch(() => undefined);
        }
        setComposerDrafts((items) =>
          updateComposerDraft(items, draftSession.id, (current) => ({
            ...current,
            attachments: [],
          })),
        );
      }
      const initializedSession: SessionViewModel = {
        ...sessionFromSnapshot(snapshot),
        workspaceId: draftSession.workspaceId,
        title: draftSession.title,
      };
      backendSession = initializedSession;
      // A real runtime now confirms the draft's actual model/thinking state.
      // Do not rewrite other unsent draft snapshots: only future drafts read
      // the promoted workspace defaults.
      if (
        initializedSession.backendMode === "real" &&
        materializationIntent !== undefined &&
        configurationTransactionsRef.current.confirmWorkspaceDefaults(
          materializationIntent,
        )
      ) {
        rememberPiDefaults(initializedSession);
      }
      // Creation changes a renderer-only workspace draft into a native-file
      // draft. Migrate synchronously before prompt acceptance so reload cannot
      // resurrect the old shell or lose a rejected first send.
      reportComposerDraftPersistenceResult(
        composerDraftPersistenceRef.current!.migrateSession(
          draftSession,
          initializedSession,
        ),
      );
      setSessions((items) =>
        mergeSessions(
          [initializedSession],
          items.filter((item) => item.id !== draftSession.id),
        ),
      );
      if (isNavigationCurrent(generation)) {
        setSelectedSessionId(initializedSession.id);
        replaceSessionDetailId(
          draftSession.id,
          initializedSession.id,
          generation,
        );
      }
      setMultitask((current) => {
        const draftState = current[draftSession.id] ?? {
          runtimeId: initializedSession.id,
          mode: initialMultitaskMode,
          settings: {},
          activeCount: 0,
          activeLimit: 10,
          tasks: [],
        };
        const { [draftSession.id]: _draftState, ...remaining } = current;
        return {
          ...remaining,
          // A state event can arrive while the session is being materialized;
          // preserve it instead of replacing it with the draft selection.
          [initializedSession.id]: current[initializedSession.id] ?? {
            ...draftState,
            runtimeId: initializedSession.id,
            settings: persistedWorkerDefaults,
          },
        };
      });
      setWorkInParentOnce((current) => {
        const { [draftSession.id]: draftChoice, ...remaining } = current;
        return { ...remaining, [initializedSession.id]: draftChoice ?? false };
      });
      setWorkerOverrides((current) => {
        const { [draftSession.id]: draftOverrides, ...remaining } = current;
        return { ...remaining, [initializedSession.id]: draftOverrides ?? {} };
      });
      if (attachmentReselectionSessionIdsRef.current.delete(draftSession.id)) {
        attachmentReselectionSessionIdsRef.current.add(initializedSession.id);
      }
      const materializedComposerDrafts = moveComposerDraft(
        composerDraftsRef.current,
        draftSession.id,
        initializedSession.id,
      );
      composerDraftsRef.current = materializedComposerDrafts;
      setComposerDrafts(materializedComposerDrafts);
      setOutputRevisionTargets((current) =>
        moveOutputRevisionTarget(current, draftSession, initializedSession),
      );
      if (initializedSession.backendMode === "real") {
        loadRealCapabilities(initializedSession.id);
      }
      if (isNavigationCurrent(generation) && snapshot.projectId !== undefined) {
        // Project IDs are app-owned references, not cwd strings. Preserve the
        // selected record when an ID is path-independent in a future/migrated
        // ProjectStore, rather than reconstructing one from Pi's cwd.
        const snapshotProject = [currentProject, ...recentProjects].find(
          (candidate) => candidate.id === snapshot.projectId,
        );
        if (snapshotProject !== undefined) {
          setCurrentProject(snapshotProject);
        }
      } else if (isNavigationCurrent(generation) && snapshot.state.cwd) {
        setCurrentProject(projectFromCwd(snapshot.state.cwd));
      }
      if (!transferred) {
        if (isNavigationCurrent(generation)) {
          setComposerError(
            "One or more attachments expired; reselect them before sending.",
          );
          setUiMessage(
            "Pi is ready, but expired attachments were removed. Reselect them before sending.",
          );
        }
        return;
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      await recoverDraftStartFailure(
        async () => {
          if (createdRuntimeId === undefined) return;
          try {
            await window.piDeck.chat.closeSession({
              runtimeId: createdRuntimeId,
            });
          } catch (cleanupError) {
            // Main clears its runtime maps in a closeSession finally path.
            console.error(
              `Failed to clean up new Pi runtime ${createdRuntimeId}: ${cleanupError instanceof Error ? cleanupError.message : String(cleanupError)}`,
            );
          }
        },
        isCurrentDraftStartAttempt,
        () => {
          // Cleanup can yield. Never restore an absent draft or touch a newer
          // owner's attachments, controls, or failure state after that await.
          unblockAttachmentOwner(draftSession.id);
          if (isNavigationCurrent(generation)) setComposerError(message);
          setComposerDrafts((items) =>
            updateComposerDraft(items, draftSession.id, (current) => ({
              ...current,
              attachments: promptAttachments,
            })),
          );
          setSessions((items) =>
            items.map((session) =>
              session.id === draftSession.id
                ? appendDiagnostic(
                    {
                      ...session,
                      lifecycle: settleLifecycle(
                        resolveSessionLifecycle(session),
                        "failed",
                        Date.now(),
                      ),
                      status: "error",
                      baseState: "error",
                      subtitle: "Error · unable to start Pi worker",
                    },
                    {
                      tone: "error",
                      content: `New session failed: ${message}`,
                    },
                  )
                : session,
            ),
          );
          if (isNavigationCurrent(generation)) {
            setUiMessage(`Failed to start a new Pi session: ${message}`);
          }
        },
      );
      return;
    } finally {
      if (draftStartAttemptsRef.current.get(draftSession.id) === attempt) {
        draftStartAttemptsRef.current.delete(draftSession.id);
      }
    }

    // sendPrompt has its own failure/retry path. Keep it outside the setup
    // transaction so a worker is never closed after Pi accepted a prompt.
    if (backendSession !== undefined && !rendererDisposedRef.current) {
      await sendPrompt(
        backendSession.id,
        prompt,
        promptAttachments,
        destination,
        overrides,
        backendSession,
      );
    }
  }

  async function sendPrompt(
    runtimeId: string,
    prompt: string,
    promptAttachments: AttachmentDraft[],
    destination: "parent" | "newTaskSession" = "parent",
    overrides: ParallelWorkerSettings = {},
    durableSession?: ComposerDraftSessionIdentitySource,
  ): Promise<void> {
    const now = formatTime();
    const sentAttachments = timelineAttachmentsFromDrafts(promptAttachments);
    const submissionSession =
      durableSession ??
      sessionsRef.current.find((session) => session.id === runtimeId);
    const submissionRevision = composerRevision(runtimeId);
    if (
      submissionSession !== undefined &&
      submissionBlockedByPendingRecovery(submissionSession)
    ) {
      return;
    }
    setComposerError(null);
    if (destination === "parent") {
      if (submissionSession !== undefined) {
        reportComposerDraftPersistenceResult(
          composerDraftPersistenceRef.current!.beginSubmission(
            submissionSession,
            prompt,
            promptAttachments.length,
            destination,
          ),
        );
      }
      blockAttachmentOwner(runtimeId);
      optimisticallyClearSubmittedComposerDraft(
        runtimeId,
        prompt,
        promptAttachments,
      );
      setSessions((current) =>
        current.map((session) =>
          session.id === runtimeId
            ? {
                ...session,
                lifecycle: activeSessionLifecycle(),
                title: isPlaceholderSessionTitle(session.title)
                  ? summarizeTitle(prompt, 64)
                  : session.title,
                status: "sending",
                baseState: "attaching",
                completedAtMs: undefined,
                // This click is an explicit new turn. Provider error evidence
                // from the previous turn must not classify its agent_end.
                providerErrorObserved: false,
                overlays: { ...session.overlays, streaming: false },
                subtitle: `Sending · waiting for ${backendLabel(session)} confirmation`,
                workingStartedAtMs: session.workingStartedAtMs ?? Date.now(),
                lastRuntimeEventLabel: "Prompt sent; awaiting Pi confirmation",
                retryPrompt: {
                  text: prompt,
                  attachments: promptAttachments,
                },
                updatedAt: "Now",
                updatedAtMs: Date.now(),
                timeline: [
                  ...session.timeline,
                  {
                    id: createId("user"),
                    kind: "user",
                    content: prompt,
                    createdAt: now,
                    ...(sentAttachments
                      ? { attachments: sentAttachments }
                      : {}),
                  },
                ],
              }
            : session,
        ),
      );
    } else {
      // The planner can take a while. Acknowledge this accepted click before
      // crossing IPC, while a synchronous ref guard makes double-click/Enter
      // unable to submit the same draft twice.
      const timelineItemId = createId("user");
      const nextPending = beginTaskSubmission(
        pendingTaskSubmissionsRef.current,
        runtimeId,
        prompt,
        promptAttachments,
        timelineItemId,
        submissionRevision,
      );
      if (nextPending === undefined) return;
      pendingTaskSubmissionsRef.current = nextPending;
      setPendingTaskSubmissions(nextPending);
      if (submissionSession !== undefined) {
        reportComposerDraftPersistenceResult(
          composerDraftPersistenceRef.current!.beginSubmission(
            submissionSession,
            prompt,
            promptAttachments.length,
            destination,
          ),
        );
      }
      blockAttachmentOwner(runtimeId);
      optimisticallyClearSubmittedComposerDraft(
        runtimeId,
        prompt,
        promptAttachments,
      );
      setSessions((current) =>
        current.map((session) =>
          session.id === runtimeId
            ? {
                ...session,
                title: isPlaceholderSessionTitle(session.title)
                  ? summarizeTitle(prompt, 64)
                  : session.title,
                updatedAt: "Now",
                updatedAtMs: Date.now(),
                timeline: [
                  ...session.timeline,
                  {
                    id: timelineItemId,
                    kind: "user",
                    content: prompt,
                    createdAt: now,
                    ...(sentAttachments
                      ? { attachments: sentAttachments }
                      : {}),
                  },
                ],
              }
            : session,
        ),
      );
    }

    try {
      const attachmentOwnerId =
        promptAttachments.length > 0
          ? attachmentOwnersBySession.current.get(runtimeId)
          : undefined;
      if (promptAttachments.length > 0 && attachmentOwnerId === undefined) {
        throw new Error(
          "Attachment owner generation is unavailable; reselect attachments and retry.",
        );
      }
      const delivery = await window.piDeck.chat.prompt({
        runtimeId,
        text: prompt,
        attachments: promptAttachments.map((attachment) => ({
          selectedPathToken: attachment.selectedPathToken,
          sendMode: attachment.sendMode,
        })),
        ...(attachmentOwnerId !== undefined ? { attachmentOwnerId } : {}),
        destination,
        ...(destination === "newTaskSession" &&
        Object.keys(overrides).length > 0
          ? { workerOverrides: overrides }
          : {}),
      });
      if (delivery?.deliveryStatus === "unknown") {
        // This outcome is returned from preload instead of rejected because
        // Electron context bridge error serialization drops custom Error
        // fields. Re-create it locally so the existing uncertain-receipt path
        // retains the explicit, schema-validated classification.
        const error = new Error(delivery.message) as Error & {
          deliveryStatus: "unknown";
        };
        error.deliveryStatus = "unknown";
        throw error;
      }
      if (submissionSession !== undefined) {
        clearAcceptedComposerDraft(
          submissionSession,
          prompt,
          promptAttachments,
          submissionRevision,
        );
      }
      if (destination === "newTaskSession") {
        // Main has consumed the attachment selections before this resolves.
        // The parent remains idle; only the child-task panel reports work.
        unblockAttachmentOwner(runtimeId);
        const { [runtimeId]: _completed, ...remaining } =
          pendingTaskSubmissionsRef.current;
        pendingTaskSubmissionsRef.current = remaining;
        setPendingTaskSubmissions(remaining);
      }
      setWorkInParentOnce((current) => ({ ...current, [runtimeId]: false }));
      setWorkerOverrides((current) => ({ ...current, [runtimeId]: {} }));
    } catch (error) {
      let submittedDraftWasRestored = false;
      const promptDeliveryUnconfirmed =
        destination === "parent" && isPromptDeliveryUnconfirmedError(error);
      if (destination === "parent") {
        unblockAttachmentOwner(runtimeId);
        if (promptDeliveryUnconfirmed) {
          const ownerId = attachmentOwnersBySession.current.get(runtimeId);
          if (ownerId !== undefined) {
            releaseSelectedAttachmentTokens(
              ownerId,
              rejectedSubmissionTokensToRelease(
                destination,
                false,
                promptAttachments,
              ),
            );
          }
        }
      } else {
        // Main rejected the submission, so it has not consumed these tokens.
        // Restore it only when the user has not begun a newer draft; otherwise
        // release the now-invisible submitted selections.
        const shouldRestore = restoreRejectedComposerDraft(
          runtimeId,
          prompt,
          promptAttachments,
          submissionRevision,
        );
        submittedDraftWasRestored = shouldRestore;
        unblockAttachmentOwner(runtimeId);
        const failedSubmission = pendingTaskSubmissionsRef.current[runtimeId];
        const { [runtimeId]: _failed, ...remaining } =
          pendingTaskSubmissionsRef.current;
        pendingTaskSubmissionsRef.current = remaining;
        setPendingTaskSubmissions(remaining);
        setSessions((current) =>
          current.map((session) =>
            session.id === runtimeId && failedSubmission !== undefined
              ? {
                  ...session,
                  timeline: session.timeline.filter(
                    (item) => item.id !== failedSubmission.timelineItemId,
                  ),
                }
              : session,
          ),
        );
        if (!shouldRestore) {
          const ownerId = attachmentOwnersBySession.current.get(runtimeId);
          if (ownerId !== undefined) {
            releaseSelectedAttachmentTokens(
              ownerId,
              rejectedSubmissionTokensToRelease(
                destination,
                shouldRestore,
                promptAttachments,
              ),
            );
          }
        }
      }
      const message = error instanceof Error ? error.message : String(error);
      setComposerError(
        promptDeliveryUnconfirmed
          ? "A previous send may have been accepted by Pi. Check session history before recovering or retrying; retrying may duplicate work."
          : message,
      );
      if (destination === "parent") {
        submittedDraftWasRestored = settleFailedParentPromptSubmission({
          promptDeliveryUnconfirmed,
          submissionSession,
          composerDraftPersistence: composerDraftPersistenceRef.current!,
          restoreRejectedComposerDraft: () =>
            restoreRejectedComposerDraft(
              runtimeId,
              prompt,
              promptAttachments,
              submissionRevision,
            ),
          onRejectedDraftNotRestored: () => {
            const ownerId = attachmentOwnersBySession.current.get(runtimeId);
            if (ownerId !== undefined) {
              releaseSelectedAttachmentTokens(
                ownerId,
                rejectedSubmissionTokensToRelease(
                  destination,
                  false,
                  promptAttachments,
                ),
              );
            }
          },
          reportComposerDraftPersistenceResult,
          publishPendingComposerRecovery,
        });
      } else if (submissionSession !== undefined) {
        reportComposerDraftPersistenceResult(
          composerDraftPersistenceRef.current!.finishSubmission(
            submissionSession,
            "rejected",
            submittedDraftWasRestored,
          ),
        );
        publishPendingComposerRecovery(submissionSession);
      }
      setSessions((current) =>
        current.map((session) =>
          session.id !== runtimeId
            ? session
            : destination === "parent"
              ? promptDeliveryUnconfirmed
                ? markPromptDeliveryUnconfirmed(session, message)
                : markPromptDeliveryFailed(session, message)
              : appendNonfatalDiagnostic(session, {
                  tone: "error",
                  content: `Task submission failed: ${message}`,
                }),
        ),
      );
    }
  }

  function handleSteer(): void {
    void sendIntervention("steer");
  }

  function handleFollowUp(): void {
    void sendIntervention("followUp");
  }

  function handleRunExtensionCommand(): void {
    if (knownExtensionCommand === undefined) {
      return;
    }
    const prompt = draft.trimEnd();
    const promptAttachments = attachments;
    if (selectedSession.draftSession === true) {
      void startDraftSessionAndSend(
        selectedSession,
        prompt,
        promptAttachments,
        "parent",
        {},
      );
      return;
    }
    const validationError = validateComposerInput({
      attachments: promptAttachments,
      supportsImages: selectedSessionSupportsImages(
        selectedSession,
        realModels,
        selectedModel,
        projectModelConfigurationRef.current,
        realCapabilitiesByRuntime,
      ),
    });
    if (validationError !== undefined) {
      setComposerError(validationError);
      return;
    }
    if (!selectedSession.runtimeBacked) {
      setComposerError("This session is not attached to a Pi runtime.");
      return;
    }
    // Pi executes extension commands immediately through `prompt`, even while
    // streaming. They cannot be sent through steer or follow_up.
    void sendPrompt(selectedSession.id, prompt, promptAttachments);
  }

  async function sendIntervention(kind: "steer" | "followUp"): Promise<void> {
    if (!canIntervene) {
      return;
    }
    if (knownExtensionCommand !== undefined) {
      setComposerError(
        `${knownExtensionCommand} is an extension command and cannot be queued as ${kind === "steer" ? "steering" : "a follow-up"}. Use Run command now instead.`,
      );
      return;
    }
    if (!selectedSession.runtimeBacked) {
      setComposerError("This session is not attached to a Pi runtime.");
      return;
    }
    if (hasBlockingAttachment) {
      setComposerError(
        "Remove or reselect deleted/unreadable attachments before queuing.",
      );
      return;
    }
    if (
      hasImageAttachment &&
      !selectedSessionSupportsImages(
        selectedSession,
        realModels,
        selectedModel,
        projectModelConfigurationRef.current,
        realCapabilitiesByRuntime,
      )
    ) {
      setComposerError("Selected model does not support image input.");
      return;
    }

    if (submissionBlockedByPendingRecovery(selectedSession)) return;
    const text = draft.trimEnd();
    const queuedAttachments = attachments;
    const interventionId = createId("intervention");
    const interventionKind = kind === "steer" ? "steer" : "followUp";
    const sentAttachments = timelineAttachmentsFromDrafts(queuedAttachments);
    const submissionRevision = composerRevision(selectedSession.id);
    setComposerError(null);
    reportComposerDraftPersistenceResult(
      composerDraftPersistenceRef.current!.beginSubmission(
        selectedSession,
        text,
        queuedAttachments.length,
        kind,
      ),
    );
    blockAttachmentOwner(selectedSession.id);
    optimisticallyClearSubmittedComposerDraft(
      selectedSession.id,
      text,
      queuedAttachments,
    );
    setSessions((current) =>
      updateSessionByRuntimeId(current, selectedSession.id, (session) => ({
        ...session,
        timeline: [
          ...session.timeline,
          createInterventionTimelineItem({
            id: interventionId,
            interventionKind,
            content: text,
            createdAt: formatTime(),
            ...(sentAttachments === undefined
              ? {}
              : { attachments: sentAttachments }),
          }),
        ],
      })),
    );
    try {
      const attachmentOwnerId =
        queuedAttachments.length > 0
          ? attachmentOwnersBySession.current.get(selectedSession.id)
          : undefined;
      if (queuedAttachments.length > 0 && attachmentOwnerId === undefined) {
        throw new Error(
          "Attachment owner generation is unavailable; reselect attachments and retry.",
        );
      }
      const request = {
        runtimeId: selectedSession.id,
        text,
        attachments: queuedAttachments.map((attachment) => ({
          selectedPathToken: attachment.selectedPathToken,
          sendMode: attachment.sendMode,
        })),
        ...(attachmentOwnerId !== undefined ? { attachmentOwnerId } : {}),
      };
      const delivery =
        kind === "steer"
          ? await window.piDeck.chat.steer(request)
          : await window.piDeck.chat.followUp(request);
      if (delivery?.deliveryStatus === "unknown") {
        // Preload returns this bridge-safe result rather than relying on an
        // Error property that Electron contextBridge would discard.
        const error = new Error(delivery.message) as Error & {
          deliveryStatus: "unknown";
        };
        error.deliveryStatus = "unknown";
        throw error;
      }
      setSessions((current) =>
        updateSessionByRuntimeId(current, selectedSession.id, (session) => ({
          ...session,
          timeline: session.timeline.map((item) =>
            item.kind === "intervention" && item.id === interventionId
              ? markInterventionQueued(item)
              : item,
          ),
        })),
      );
      clearAcceptedComposerDraft(
        selectedSession,
        text,
        queuedAttachments,
        submissionRevision,
      );
      unblockAttachmentOwner(selectedSession.id);
      setUiMessage(
        kind === "steer"
          ? "Steering instruction queued in Pi."
          : "Follow-up queued in Pi after current work.",
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const deliveryUnconfirmed = isPromptDeliveryUnconfirmedError(error);
      setComposerError(
        deliveryUnconfirmed
          ? "Pi may have received this instruction. Check session history before recovering or retrying; retrying may duplicate work."
          : message,
      );
      const restored = deliveryUnconfirmed
        ? false
        : restoreRejectedComposerDraft(
            selectedSession.id,
            text,
            queuedAttachments,
            submissionRevision,
          );
      unblockAttachmentOwner(selectedSession.id);
      if (!restored) {
        const ownerId = attachmentOwnersBySession.current.get(
          selectedSession.id,
        );
        if (ownerId !== undefined) {
          releaseSelectedAttachmentTokens(
            ownerId,
            rejectedSubmissionTokensToRelease(
              kind,
              restored,
              queuedAttachments,
            ),
          );
        }
      }
      reportComposerDraftPersistenceResult(
        deliveryUnconfirmed
          ? composerDraftPersistenceRef.current!.reconcilePendingSubmission(
              selectedSession,
              "unknown",
            )
          : composerDraftPersistenceRef.current!.finishSubmission(
              selectedSession,
              "rejected",
              restored,
            ),
      );
      publishPendingComposerRecovery(selectedSession);
      setSessions((current) =>
        updateSessionByRuntimeId(current, selectedSession.id, (session) =>
          appendNonfatalDiagnostic(
            {
              ...session,
              timeline: session.timeline.map((item) =>
                item.kind === "intervention" && item.id === interventionId
                  ? deliveryUnconfirmed
                    ? markInterventionDeliveryUnconfirmed(item, message)
                    : markInterventionFailed(item, message)
                  : item,
              ),
            },
            {
              tone: "error",
              content: deliveryUnconfirmed
                ? `${kind === "steer" ? "Steering" : "Follow-up"} delivery unconfirmed: Pi may have received this instruction. Check session history before recovering or retrying; retrying may duplicate work. Details: ${message}`
                : `${kind === "steer" ? "Steer" : "Follow-up"} failed: ${message}`,
            },
          ),
        ),
      );
    }
  }

  function handleAbort(): void {
    void abortPrompt(selectedSession.id);
  }

  async function handleExtensionUiResponse(
    requestId: string,
    response: { confirmed: boolean } | { value: string } | { cancelled: true },
  ): Promise<void> {
    if (!selectedSession.runtimeBacked) {
      throw new Error(
        "This extension UI request no longer has an attached Pi runtime.",
      );
    }
    try {
      await window.piDeck.chat.respondToExtensionUi({
        runtimeId: selectedSession.id,
        requestId,
        response,
      });
      setUiMessage("Extension UI response delivered to Pi.");
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      setComposerError(message);
      throw error;
    }
  }

  async function handleOpenPiCodexLogin(): Promise<void> {
    try {
      await window.piDeck.app.openPiCodexLogin();
      setUiMessage(
        "Pi opened in Terminal. Run /login openai-codex, finish the ChatGPT subscription login, then Check again / Resume this session.",
      );
    } catch (error) {
      setUiMessage(
        `Could not open Pi login: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  async function handleResumeAfterOpenAiCodexRepair(): Promise<void> {
    // The ref closes the gap before React can render the disabled control.
    if (openAiCodexResumeInFlightRef.current) return;
    const session = selectedSession;
    if (session.sessionFile === undefined) {
      setUiMessage(
        "This session does not have a saved Pi session file to reopen.",
      );
      return;
    }
    openAiCodexResumeInFlightRef.current = true;
    setOpenAiCodexResumeInFlight(session.id);
    const generation = beginNavigation();
    const origin = workOriginForPrimaryView(
      primaryView,
      currentWorkspaceRef.current.id,
    );
    try {
      if (session.runtimeBacked) {
        intentionallyClosingRuntimeIds.current.add(session.id);
        await window.piDeck.chat.closeSession({ runtimeId: session.id });
        // Main has now released the runtime lock. Commit the local detached
        // state before the next async boundary so a failed spawn remains
        // recoverable rather than leaving a stale runtime id in the row.
        setSessions((items) =>
          items.map((item) =>
            item.id === session.id
              ? {
                  ...item,
                  runtimeBacked: false,
                  resumeBacked: true,
                  lifecycle:
                    item.failureKind === "auth-required"
                      ? terminalSessionLifecycle("failed", Date.now())
                      : inactiveSessionLifecycle,
                  status:
                    item.failureKind === "auth-required" ? "error" : "idle",
                  baseState:
                    item.failureKind === "auth-required" ? "error" : "idle",
                  subtitle:
                    item.failureKind === "auth-required"
                      ? "Authentication verification pending · reopen after Pi login"
                      : "Saved · ready to resume after Pi login",
                }
              : item,
          ),
        );
      }
      // Resume only recreates the worker against the canonical saved file. It
      // never resends retryPrompt, so partially completed tool work is not
      // replayed automatically after credential repair.
      await resumeSession(
        { ...session, runtimeBacked: false, resumeBacked: true },
        generation,
        origin,
      );
    } catch (error) {
      intentionallyClosingRuntimeIds.current.delete(session.id);
      setUiMessage(
        `Could not reopen this Pi session: ${error instanceof Error ? error.message : String(error)}`,
      );
    } finally {
      openAiCodexResumeInFlightRef.current = false;
      setOpenAiCodexResumeInFlight(undefined);
    }
  }

  function handleRecoverSelectedSession(): void {
    if (selectedSession.sessionFile === undefined) {
      setUiMessage(
        "This session does not have a saved Pi session file to reopen.",
      );
      return;
    }
    const generation = beginNavigation();
    const origin = workOriginForPrimaryView(
      primaryView,
      currentWorkspaceRef.current.id,
    );
    void resumeSession(
      { ...selectedSession, resumeBacked: true },
      generation,
      origin,
    );
  }

  function handleRetrySelectedSession(): void {
    const retry = selectedSession.retryPrompt;
    if (!selectedSession.runtimeBacked || retry === undefined) {
      setUiMessage("There is no failed prompt available to retry.");
      return;
    }
    // Runtime terminal evidence can make Retry prompt visible before a lost
    // acknowledgement classifies this send as unconfirmed. Do not let that
    // control bypass the pending-submission quarantine.
    if (submissionBlockedByPendingRecovery(selectedSession)) return;
    void sendPrompt(selectedSession.id, retry.text, retry.attachments);
  }

  async function handleCopySelectedDiagnostics(): Promise<void> {
    const diagnostics = selectedSession.timeline
      .filter(
        (item): item is Extract<TimelineItem, { kind: "diagnostic" }> =>
          item.kind === "diagnostic",
      )
      .map((item) => `${item.tone.toUpperCase()}: ${item.content}`)
      .join("\n");
    const text =
      diagnostics || selectedSession.lastError || "No diagnostics recorded.";
    try {
      await navigator.clipboard.writeText(text);
      setUiMessage("Copied session diagnostics to the clipboard.");
    } catch {
      setUiMessage("Could not copy diagnostics. Clipboard access was denied.");
    }
  }

  async function abortPrompt(runtimeId: string): Promise<void> {
    if (selectedSession.status !== "working") {
      return;
    }
    setComposerError(null);
    setSessions((current) =>
      current.map((session) =>
        session.id === runtimeId
          ? {
              ...session,
              lifecycle: transitionSessionLifecycle(
                resolveSessionLifecycle(session),
                { type: "abortRequested" },
              ),
              status: "aborting",
              baseState: "working",
              subtitle: "Aborting · waiting for Pi confirmation",
              lastRuntimeEventLabel: "Abort requested; awaiting Pi completion",
            }
          : session,
      ),
    );
    try {
      await window.piDeck.chat.abort({ runtimeId });
      setUiMessage("Abort requested; waiting for Pi to confirm completion.");
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      try {
        const status = await window.piDeck.chat.getRuntimeStatus({ runtimeId });
        if (status.runtimeId !== runtimeId) {
          return;
        }
        if (!status.state.isAgentActive) {
          setSessions((current) =>
            updateSessionByRuntimeId(current, runtimeId, (session) =>
              appendDiagnostic(
                reconcileSessionWithRuntimeStatus(session, status),
                {
                  tone: "info",
                  content: `Abort returned an error, but Pi now reports this session idle: ${message}`,
                },
              ),
            ),
          );
          setUiMessage("Pi reports the session is idle after abort.");
          return;
        }
        // The abort request failed, but this status authoritatively says the
        // turn remains active. Restore working controls; do not claim idle.
        setSessions((current) =>
          updateSessionByRuntimeId(current, runtimeId, (session) =>
            appendDiagnostic(
              {
                ...session,
                lifecycle: activeSessionLifecycle(),
                status: "working",
                baseState: "working",
                subtitle: `Working · ${backendLabel(session)} confirmed by Pi`,
              },
              {
                tone: "info",
                content: `Abort failed and Pi still reports active work: ${message}`,
              },
            ),
          ),
        );
        setComposerError(message);
        return;
      } catch {
        // Fall through to surfacing the original abort error.
      }
      setComposerError(message);
      setSessions((current) =>
        current.map((session) =>
          session.id === runtimeId
            ? appendNonfatalDiagnostic(session, {
                tone: "error",
                content: `Abort failed: ${message}`,
              })
            : session,
        ),
      );
    }
  }

  async function handlePickProject(): Promise<void> {
    const generation = beginNavigation();
    try {
      const result = await window.piDeck.projects.pickProject();
      if (!result.selected) {
        setUiMessage("Project picker canceled.");
        return;
      }
      const refreshedProjects = await listProjectsIfAvailable(
        window.piDeck,
        result.project,
      );
      if (!isNavigationCurrent(generation)) return;
      await switchProjectView(
        result.project,
        refreshedProjects.projects,
        generation,
      );
    } catch (error) {
      if (isNavigationCurrent(generation)) {
        setUiMessage(
          `Project picker failed; no project was selected (${error instanceof Error ? error.message : String(error)}).`,
        );
      }
    }
  }

  async function handleSelectProject(
    project: ProjectRef,
    generation = beginNavigation(),
  ): Promise<void> {
    if (project.invalidReason) {
      setUiMessage(project.invalidReason);
      return;
    }
    try {
      const result = await selectProjectIfAvailable(window.piDeck, project);
      if (!isNavigationCurrent(generation)) return;
      await switchProjectView(
        result.activeProject ?? project,
        result.projects,
        generation,
      );
    } catch (error) {
      if (isNavigationCurrent(generation)) {
        setUiMessage(
          `Failed to select project: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
  }

  /**
   * Workspace navigation is a view transaction.  Saved rows for the target
   * are refreshed, but drafts and attached runtimes from every other
   * workspace stay in memory and therefore remain reachable from Active work.
   */
  async function switchWorkspaceView(
    workspace: WorkspaceRef,
    nextWorkspaces: WorkspaceRef[],
    preferredSessionId?: string,
    generation = navigationGeneration.current,
  ): Promise<boolean> {
    const sessionListRequest = beginActivityDiscovery();
    if (isNavigationCurrent(generation)) {
      setComposerError(null);
      resetProjectModelConfiguration(workspace.id);
      setUiMessage(`Opening ${workspace.name}; active Pi work stays attached…`);
    }
    if (backendModeRef.current === "real") {
      // Register discovery before activation yields, so first-send can join a
      // superseding target probe rather than read the reset, empty cache.
      startProjectModelDiscovery(
        workspace.id,
        modelDiscoveryRequestForWorkspace(workspace),
      );
    }
    try {
      const creation = await createDraftAfterWorkspaceActivation({
        workspaceId: workspace.id,
        activation: listSessionsForWorkspaces(
          window.piDeck,
          nextWorkspaces.length > 0 ? nextWorkspaces : [workspace],
        ),
        readDefaults: () => projectModelConfigurationRef.current,
        createDraft: (listedSessions, latestConfiguration) => {
          const existingRuntime = sessionsRef.current.find(
            (session) =>
              session.runtimeBacked && session.workspaceId === workspace.id,
          );
          const existingDraft = sessionsRef.current.find(
            (session) =>
              session.draftSession === true &&
              session.workspaceId === workspace.id,
          );
          const selectedId =
            preferredSessionId ??
            existingRuntime?.id ??
            existingDraft?.id ??
            createId("draft-session");
          const activeBackendMode = backendModeRef.current;
          return {
            activeBackendMode,
            listedSessions,
            selectedId,
            draft:
              existingRuntime === undefined && existingDraft === undefined
                ? draftSessionForWorkspace(
                    workspace,
                    selectedId,
                    activeBackendMode,
                    activeBackendMode === "real"
                      ? latestConfiguration
                      : undefined,
                  )
                : undefined,
          };
        },
      });
      if (sessionListRequest !== sessionListGeneration.current) return false;
      const {
        activeBackendMode,
        listedSessions: savedRows,
        selectedId,
        draft,
      } = creation.draft;
      // Fake mode's fixture rows are renderer-owned, not saved-session rows.
      // Never let a compatibility list call evict them during workspace
      // activation; real mode continues to replace only canonical saved rows.
      if (activeBackendMode === "real") {
        await adoptIncomingRuntimeIdentities(savedRows);
      }
      if (sessionListRequest !== sessionListGeneration.current) return false;
      setSessions((items) =>
        activeBackendMode === "real"
          ? replaceWorkspaceTreeSavedRows(
              items,
              nextWorkspaces.map((candidate) => candidate.id),
              draft ? [...savedRows, draft] : savedRows,
              composerDraftsRef.current,
            )
          : mergeSessions(draft ? [draft] : [], items),
      );
      settleActivityDiscovery(sessionListRequest);
      if (!isNavigationCurrent(generation)) {
        return false;
      }
      // Commit the routing identity synchronously. Discovery callbacks must
      // not observe the previous workspace during React's commit gap.
      currentWorkspaceRef.current = workspace;
      setProjectModelConfiguration(
        draftDefaultsForWorkspace(
          projectModelConfigurationRef.current,
          workspace.id,
        ) ?? emptyDraftModelConfiguration(),
      );
      setCurrentWorkspace(workspace);
      setWorkspaces(nextWorkspaces);
      if (workspace.defaultProject !== undefined) {
        setCurrentProject(workspace.defaultProject);
      }
      setSelectedSessionId(selectedId);
      setUiMessage(
        `Workspace switched to ${workspace.name}. Sessions remain grouped by workspace.`,
      );
      return true;
    } catch (error) {
      // A failure is terminal only for the still-current scan. A newer scan
      // remains pending until it reports its own result.
      settleActivityDiscovery(sessionListRequest);
      if (isNavigationCurrent(generation)) {
        setUiMessage(
          `Failed to open workspace: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
      return false;
    }
  }

  async function handleSelectWorkspace(workspace: WorkspaceRef): Promise<void> {
    // Workspace selection always enters scoped Work, including selecting the
    // already-current workspace. currentWorkspace remains execution context;
    // the primary route is the source of truth for the selected surface.
    const generation = beginNavigation();
    const previousView = primaryView;
    const restorePreviousView = (): void => {
      if (!isNavigationCurrent(generation)) return;
      setPrimaryView((current) =>
        current.kind === "work" &&
        current.scope.type === "workspace" &&
        current.scope.workspaceId === workspace.id
          ? previousView
          : current,
      );
    };
    showWork(workspaceWorkView(workspace.id).scope, generation);
    try {
      if (hasWorkspaceApi(window.piDeck)) {
        const result = await selectWorkspaceOnMain(workspace.id);
        if (!isNavigationCurrent(generation)) {
          void reconcileStaleWorkspaceSelection(workspace.id, generation);
          return;
        }
        setArchivedWorkspaces(result.archivedWorkspaces ?? []);
        const switched = await switchWorkspaceView(
          result.activeWorkspace ?? workspace,
          result.workspaces,
          undefined,
          generation,
        );
        if (!switched) {
          restorePreviousView();
        }
        return;
      }
      // Legacy preload: a migrated workspace maps one-to-one to its project.
      if (workspace.defaultProject !== undefined) {
        await handleSelectProject(workspace.defaultProject, generation);
        if (isNavigationCurrent(generation)) {
          setCurrentWorkspace(workspace);
        }
      }
    } catch (error) {
      restorePreviousView();
      if (isNavigationCurrent(generation)) {
        setUiMessage(
          `Failed to select workspace: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
  }

  async function handleNewWorkspace(): Promise<void> {
    setWorkspaceDialog({ kind: "create" });
  }

  function applyWorkspaceListResult(result: WorkspaceListResultCompat): void {
    setWorkspaces(result.workspaces);
    setArchivedWorkspaces(result.archivedWorkspaces ?? []);
  }

  async function createWorkspace(name: string): Promise<void> {
    const normalizedName = name.trim().replace(/\s+/g, " ");
    if (normalizedName.length === 0) {
      setComposerError("A workspace name is required.");
      return;
    }
    const generation = beginNavigation();
    setWorkspaceDialogBusy(true);
    try {
      if (hasWorkspaceApi(window.piDeck)) {
        const result = await window.piDeck.workspaces.create({
          name: normalizedName,
        });
        if (isNavigationCurrent(generation)) {
          applyWorkspaceListResult(result);
        }
        const workspace = result.activeWorkspace ?? result.workspaces.at(-1);
        if (workspace !== undefined && isNavigationCurrent(generation)) {
          showWork(workspaceWorkView(workspace.id).scope, generation);
          await switchWorkspaceView(
            workspace,
            result.workspaces,
            undefined,
            generation,
          );
        }
        if (isNavigationCurrent(generation)) setWorkspaceDialog(undefined);
        return;
      }
      const workspace: WorkspaceRef = {
        id: createId("local-workspace"),
        name: normalizedName,
        lastOpenedAt: Date.now(),
      };
      if (isNavigationCurrent(generation)) {
        showWork(workspaceWorkView(workspace.id).scope, generation);
        await switchWorkspaceView(
          workspace,
          [...workspaces, workspace],
          undefined,
          generation,
        );
        setWorkspaceDialog(undefined);
      }
    } catch (error) {
      if (isNavigationCurrent(generation)) {
        setUiMessage(
          `Failed to create workspace: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    } finally {
      setWorkspaceDialogBusy(false);
    }
  }

  async function renameWorkspace(
    name: string,
    workspaceId: string,
  ): Promise<void> {
    const normalizedName = name.trim().replace(/\s+/g, " ");
    if (normalizedName.length === 0) {
      setComposerError("A workspace name is required.");
      return;
    }
    const generation = beginNavigation();
    setWorkspaceDialogBusy(true);
    try {
      const result = await window.piDeck.workspaces.update({
        workspaceId,
        name: normalizedName,
      });
      const updated = result.workspaces.find((item) => item.id === workspaceId);
      if (
        updated !== undefined &&
        workspaceId === currentWorkspaceRef.current.id &&
        isNavigationCurrent(generation)
      ) {
        setCurrentWorkspace(updated);
      }
      if (isNavigationCurrent(generation)) applyWorkspaceListResult(result);
      setSessions((items) =>
        updateWorkspaceSessionLabels(items, workspaceId, normalizedName),
      );
      if (isNavigationCurrent(generation)) {
        setWorkspaceDialog(undefined);
        setUiMessage(`Renamed workspace to ${normalizedName}.`);
      }
    } catch (error) {
      if (isNavigationCurrent(generation)) {
        setUiMessage(
          `Failed to rename workspace: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    } finally {
      setWorkspaceDialogBusy(false);
    }
  }

  async function archiveWorkspace(workspaceId: string): Promise<void> {
    const blockedReason = archiveWorkspaceBlockReason(
      sessionsRef.current,
      composerDraftsRef.current,
      workspaceId,
      workspaces.length,
      pendingTaskSubmissionsRef.current,
      multitaskRef.current,
    );
    if (blockedReason !== undefined) {
      setComposerError(blockedReason);
      return;
    }
    const generation = beginNavigation();
    const shouldFallbackToAllWork = shouldFallbackToAllWorkAfterArchive(
      primaryView,
      workspaceId,
      currentWorkspaceRef.current.id,
    );
    setWorkspaceDialogBusy(true);
    try {
      const attachedSessions = sessionsRef.current.filter(
        (session) =>
          session.workspaceId === workspaceId && session.runtimeBacked,
      );
      for (const session of attachedSessions) {
        if (!(await closeIdleRuntimeForMembershipMutation(session))) return;
      }
      // Recheck after closing idle runtimes: planner/task state can change
      // while those IPC calls are in flight, and private children are not
      // represented by the parent's normal busy status.
      const lateBlockedReason = archiveWorkspaceBlockReason(
        sessionsRef.current,
        composerDraftsRef.current,
        workspaceId,
        workspaces.length,
        pendingTaskSubmissionsRef.current,
        multitaskRef.current,
      );
      if (lateBlockedReason !== undefined) {
        setComposerError(lateBlockedReason);
        return;
      }
      const result = await window.piDeck.workspaces.archive({
        workspaceId,
      });
      const fallbackWorkspace = result.activeWorkspace ?? result.workspaces[0];
      if (fallbackWorkspace === undefined) {
        throw new Error("Cannot archive the last open workspace.");
      }
      if (isNavigationCurrent(generation)) {
        applyWorkspaceListResult(result);
      }
      // Archived membership is no longer an active Work source. Attached
      // runtimes were closed above, so dropping these renderer rows does not
      // terminate live work and prevents stale archived rows in global Work.
      // Empty New Session drafts are the exception: they are renderer-owned
      // setup state, so re-home them to the fallback instead of losing the
      // visible composer when a workspace is archived from the sidebar.
      setSessions((items) =>
        items.flatMap((session) => {
          if (session.workspaceId !== workspaceId) return [session];
          return session.draftSession === true
            ? [rehomeDraftSession(session, fallbackWorkspace)]
            : [];
        }),
      );
      if (showArchived) await refreshArchivedSessions();
      if (!isNavigationCurrent(generation)) return;
      if (!shouldFallbackToAllWork) {
        setWorkspaceDialog(undefined);
        setUiMessage(
          "Workspace archived with its sessions. Pi session files were left untouched.",
        );
        return;
      }
      // A scoped Work route cannot point at an archived workspace. This also
      // handles archiving the execution workspace while viewing global Work.
      showAllWork(generation);
      const next = fallbackWorkspace;
      setWorkspaceDialog(undefined);
      await switchWorkspaceView(next, result.workspaces, undefined, generation);
      if (isNavigationCurrent(generation)) {
        setUiMessage(
          "Workspace archived with its sessions. Pi session files were left untouched.",
        );
      }
    } catch (error) {
      if (isNavigationCurrent(generation)) {
        setUiMessage(
          `Failed to archive workspace: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    } finally {
      setWorkspaceDialogBusy(false);
    }
  }

  async function openUnassignedSessions(): Promise<void> {
    setWorkspaceDialog({ kind: "unassigned" });
    setWorkspaceDialogBusy(true);
    setUnassignedSessionsLoading(true);
    try {
      const result = await window.piDeck.workspaces.listUnassignedSessions();
      setUnassignedSessions(result.sessions);
    } catch (error) {
      setUiMessage(
        `Failed to list unassigned sessions: ${error instanceof Error ? error.message : String(error)}`,
      );
      setUnassignedSessions([]);
    } finally {
      setWorkspaceDialogBusy(false);
      setUnassignedSessionsLoading(false);
    }
  }

  async function addUnassignedSessions(sessionFiles: string[]): Promise<void> {
    if (sessionFiles.length === 0) return;
    setWorkspaceDialogBusy(true);
    try {
      const result = await settleSequentialSessionImports(
        sessionFiles,
        (sessionFile) =>
          window.piDeck.workspaces.addSession({
            workspaceId: currentWorkspace.id,
            sessionFile,
          }),
      );
      if (result.added.length > 0) {
        setUnassignedSessions((items) =>
          items.filter((item) => !result.added.includes(item.sessionFile)),
        );
        await refreshRealSessions();
      }
      if (result.failed.length === 0) {
        setWorkspaceDialog(undefined);
      }
      setUiMessage(
        `Added ${result.added.length} session${result.added.length === 1 ? "" : "s"}; failed ${result.failed.length}.`,
      );
    } finally {
      setWorkspaceDialogBusy(false);
    }
  }

  async function closeIdleRuntimeForMembershipMutation(
    session: SessionViewModel,
  ): Promise<boolean> {
    if (!session.runtimeBacked) return true;
    if (isSessionBusy(session)) {
      setComposerError(
        "Finish the current turn before changing this session's workspace membership.",
      );
      return false;
    }
    if (hasComposerDraft(composerDraftsRef.current, session.id)) {
      setComposerError(
        "Send or clear unsent composer text and attachments before changing this session.",
      );
      return false;
    }
    const ownerId = attachmentOwnersBySession.current.get(session.id);
    const sessionFile = session.sessionFile;
    const workspaceId = session.workspaceId;
    intentionallyClosingRuntimeIds.current.add(session.id);
    try {
      await window.piDeck.chat.closeSession({ runtimeId: session.id });
      // Closing crosses an async IPC boundary. Do not clear an owner/draft
      // created after the close began, and do not proceed with membership work
      // for a row whose canonical identity changed underneath the dialog.
      const current = sessionsRef.current.find(
        (item) => item.id === session.id && item.sessionFile === sessionFile,
      );
      if (
        current === undefined ||
        current.workspaceId !== workspaceId ||
        isSessionBusy(current) ||
        hasComposerDraft(composerDraftsRef.current, session.id) ||
        attachmentOwnersBySession.current.get(session.id) !== ownerId
      ) {
        setComposerError(
          "Session details changed while its runtime was closing. Review the session before changing its workspace membership.",
        );
        return false;
      }
      if (ownerId !== undefined) {
        attachmentOwnersBySession.current.delete(session.id);
        void releaseAttachmentOwner(window.piDeck.attachments, ownerId).catch(
          () => undefined,
        );
      }
      setSessions((items) => closeRuntimeInSessionState(items, session.id));
      return true;
    } catch (error) {
      intentionallyClosingRuntimeIds.current.delete(session.id);
      setComposerError(
        `Could not prepare the session: ${error instanceof Error ? error.message : String(error)}`,
      );
      return false;
    }
  }

  async function moveSavedSession(
    sessionId: string,
    toWorkspaceId: string,
  ): Promise<void> {
    // The dialog can outlive both navigation and a workspace refresh. Re-read
    // its target and destination before closing a runtime: a stale click must
    // never turn an idempotent backend repair into an unintended teardown.
    const session = sessionsRef.current.find((item) => item.id === sessionId);
    const expectedWorkspaceId =
      workspaceDialog?.kind === "move" &&
      workspaceDialog.sessionId === sessionId
        ? workspaceDialog.workspaceId
        : undefined;
    const destination = workspacesRef.current.find(
      (item) => item.id === toWorkspaceId,
    );
    if (
      session === undefined ||
      !isSessionDeletable(session, isRealBackendMode) ||
      typeof session.sessionFile !== "string" ||
      expectedWorkspaceId === undefined ||
      session.workspaceId !== expectedWorkspaceId
    ) {
      setUiMessage(
        "This session is no longer available in its original workspace. Refresh and review the move.",
      );
      return;
    }
    if (session.workspaceId === toWorkspaceId) {
      setUiMessage("Session is already in this workspace.");
      return;
    }
    if (destination === undefined) {
      setUiMessage(
        "The destination workspace is no longer available. Choose another workspace.",
      );
      return;
    }
    const sessionFile = session.sessionFile;
    const sourceWorkspaceId = session.workspaceId;
    setWorkspaceDialogBusy(true);
    try {
      if (!(await closeIdleRuntimeForMembershipMutation(session))) return;
      // Closing awaits IPC; check the canonical saved row again before the
      // membership mutation so an intervening move/removal cannot be applied
      // to a different owner.
      const current = sessionsRef.current.find(
        (item) => item.id === sessionId && item.sessionFile === sessionFile,
      );
      if (
        current === undefined ||
        current.workspaceId !== sourceWorkspaceId ||
        !workspacesRef.current.some((item) => item.id === toWorkspaceId)
      ) {
        setUiMessage(
          "Session ownership or destination changed. Review the move again.",
        );
        return;
      }
      const result = await window.piDeck.workspaces.moveSession({
        sessionFile,
        toWorkspaceId,
      });
      setSessions((items) =>
        items.map((item) =>
          item.id === sessionId && item.sessionFile === sessionFile
            ? {
                ...item,
                sessionFile: result.sessionFile,
                workspaceId: result.workspaceId,
              }
            : item,
        ),
      );
      setWorkspaceDialog(undefined);
      if (selectedSessionIdRef.current === sessionId) {
        await handleNewSession();
      }
      setUiMessage(
        "Moved session to the selected workspace. The Pi JSONL file was not changed.",
      );
    } catch (error) {
      setUiMessage(
        `Failed to move session: ${error instanceof Error ? error.message : String(error)}`,
      );
    } finally {
      setWorkspaceDialogBusy(false);
    }
  }

  async function renameSavedSession(
    sessionId: string,
    title: string,
  ): Promise<void> {
    const session = sessionsRef.current.find((item) => item.id === sessionId);
    const normalizedTitle = title.trim();
    if (
      !canRenameSavedSession(session, isRealBackendMode) ||
      normalizedTitle.length === 0
    ) {
      return;
    }
    setWorkspaceDialogBusy(true);
    try {
      await window.piDeck.workspaces.renameSession({
        sessionFile: session.sessionFile,
        title: normalizedTitle,
      });
      setSessions((items) =>
        items.map((item) =>
          item.sessionFile === session.sessionFile
            ? {
                ...item,
                title: normalizedTitle,
                titleOverride: normalizedTitle,
              }
            : item,
        ),
      );
      setWorkspaceDialog(undefined);
      setUiMessage(`Renamed session to ${normalizedTitle}.`);
    } catch (error) {
      setUiMessage(
        `Failed to rename session: ${error instanceof Error ? error.message : String(error)}`,
      );
    } finally {
      setWorkspaceDialogBusy(false);
    }
  }

  async function removeSavedSession(sessionId: string): Promise<void> {
    const session = sessionsRef.current.find((item) => item.id === sessionId);
    if (
      session === undefined ||
      !isSessionDeletable(session, isRealBackendMode) ||
      typeof session.sessionFile !== "string"
    ) {
      return;
    }
    setWorkspaceDialogBusy(true);
    blockAttachmentOwner(sessionId);
    try {
      if (!(await closeIdleRuntimeForMembershipMutation(session))) {
        unblockAttachmentOwner(sessionId);
        return;
      }
      await window.piDeck.workspaces.removeSession({
        workspaceId: session.workspaceId,
        sessionFile: session.sessionFile,
      });
      setSessions((items) => removeSessionById(items, sessionId));
      discardComposerAttachmentOwner(sessionId);
      setWorkspaceDialog(undefined);
      if (selectedSessionIdRef.current === sessionId) await handleNewSession();
      setUiMessage(
        "Removed session from this workspace. Its Pi JSONL file was kept on disk.",
      );
    } catch (error) {
      unblockAttachmentOwner(sessionId);
      setUiMessage(
        `Failed to remove session from workspace: ${error instanceof Error ? error.message : String(error)}`,
      );
    } finally {
      setWorkspaceDialogBusy(false);
    }
  }

  async function archiveSavedSession(sessionId: string): Promise<void> {
    const session = sessionsRef.current.find((item) => item.id === sessionId);
    if (
      session === undefined ||
      !isSessionDeletable(session, isRealBackendMode) ||
      typeof session.sessionFile !== "string"
    ) {
      return;
    }
    setWorkspaceDialogBusy(true);
    try {
      if (!(await closeIdleRuntimeForMembershipMutation(session))) return;
      await window.piDeck.workspaces.archiveSession({
        workspaceId: session.workspaceId,
        sessionFile: session.sessionFile,
      });
      setSessions((items) => removeSessionById(items, sessionId));
      discardComposerAttachmentOwner(sessionId);
      setWorkspaceDialog(undefined);
      await refreshArchivedSessions();
      if (selectedSessionIdRef.current === sessionId) await handleNewSession();
      setUiMessage(
        "Archived session. Its Pi JSONL file was kept on disk and can be restored.",
      );
    } catch (error) {
      setUiMessage(
        `Failed to archive session: ${error instanceof Error ? error.message : String(error)}`,
      );
    } finally {
      setWorkspaceDialogBusy(false);
    }
  }

  async function restoreSavedSession(session: SessionViewModel): Promise<void> {
    if (typeof session.sessionFile !== "string") return;
    const workspaceIsArchived = archivedWorkspaces.some(
      (workspace) => workspace.id === session.workspaceId,
    );
    if (workspaceIsArchived) {
      setUiMessage(
        "Restore the containing workspace before restoring this session.",
      );
      return;
    }
    setWorkspaceDialogBusy(true);
    try {
      await window.piDeck.workspaces.restoreSession({
        workspaceId: session.workspaceId,
        sessionFile: session.sessionFile,
      });
      setArchivedSessions((items) =>
        items.filter((item) => item.id !== session.id),
      );
      await refreshRealSessions();
      setUiMessage("Restored session to its workspace.");
    } catch (error) {
      setUiMessage(
        `Failed to restore session: ${error instanceof Error ? error.message : String(error)}`,
      );
    } finally {
      setWorkspaceDialogBusy(false);
    }
  }

  async function restoreWorkspace(workspaceId: string): Promise<void> {
    const generation = beginNavigation();
    setWorkspaceDialogBusy(true);
    try {
      const result = await window.piDeck.workspaces.restore({ workspaceId });
      if (isNavigationCurrent(generation)) applyWorkspaceListResult(result);
      const restored = result.workspaces.find(
        (workspace) => workspace.id === workspaceId,
      );
      if (restored !== undefined && isNavigationCurrent(generation)) {
        showWork(workspaceWorkView(restored.id).scope, generation);
        await switchWorkspaceView(
          restored,
          result.workspaces,
          undefined,
          generation,
        );
      }
      await refreshArchivedSessions();
      if (isNavigationCurrent(generation)) {
        setUiMessage("Restored workspace and its cascaded sessions.");
      }
    } catch (error) {
      if (isNavigationCurrent(generation)) {
        setUiMessage(
          `Failed to restore workspace: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    } finally {
      setWorkspaceDialogBusy(false);
    }
  }

  /**
   * Project navigation is deliberately a view transaction, not a worker
   * transaction. The project store changes first; only after the destination
   * session list is available do we replace the visible project rows. Attached
   * workers (including active, waiting, and Pi-queued work) are never reset or
   * closed here and remain addressable by their runtime id.
   */
  async function switchProjectView(
    project: ProjectRef,
    projects: ProjectRef[],
    generation = navigationGeneration.current,
  ): Promise<void> {
    if (!isRealBackendMode) {
      if (isNavigationCurrent(generation)) {
        setCurrentProject(project);
        setRecentProjects(projects);
        setUiMessage(`Selected project ${project.displayName}.`);
      }
      return;
    }
    const sessionListRequest = beginActivityDiscovery();
    setComposerError(null);
    resetProjectModelConfiguration(project.id);
    setUiMessage(
      `Opening ${project.displayName}; existing Pi workers stay attached…`,
    );
    const modelDiscovery = startProjectModelDiscovery(project.id, {
      projectId: project.id,
    });
    try {
      const listedSessions = await window.piDeck.chat.listSessions({
        projectId: project.id,
      });
      if (sessionListRequest !== sessionListGeneration.current) {
        return;
      }
      const savedRows = listedSessions.sessions.map((summary) =>
        sessionFromSummary(summary, project.id),
      );
      const existingProjectRuntime = sessions
        .filter(
          (session) =>
            session.runtimeBacked && session.projectId === project.id,
        )
        .sort(
          (left, right) =>
            Number(right.status === "working") -
            Number(left.status === "working"),
        )[0];
      const existingProjectDraft = sessions.find(
        (session) =>
          session.draftSession === true && session.projectId === project.id,
      );
      const selectedId =
        existingProjectRuntime?.id ??
        savedRows.find((session) => session.runtimeBacked)?.id ??
        existingProjectDraft?.id ??
        createId("draft-session");
      const draft =
        existingProjectRuntime === undefined &&
        !savedRows.some((session) => session.runtimeBacked) &&
        existingProjectDraft === undefined
          ? draftSessionForProject(project, selectedId)
          : undefined;

      setSessions((items) => {
        // Keep every attached runtime and drafts from other projects. Replace
        // only stale saved rows for the destination project with the fresh scan.
        const retained = items.filter(
          (session) =>
            session.runtimeBacked ||
            session.draftSession === true ||
            hasComposerDraft(composerDraftsRef.current, session.id) ||
            session.projectId !== project.id,
        );
        return mergeSessions(
          retained,
          draft ? [...savedRows, draft] : savedRows,
        );
      });
      if (!isNavigationCurrent(generation)) return;
      setCurrentProject(project);
      setRecentProjects(projects);
      setSelectedSessionId(selectedId);
      void modelDiscovery.completion.then(() => {
        if (
          sessionListRequest !== sessionListGeneration.current ||
          !isNavigationCurrent(generation)
        ) {
          return;
        }
        // Discovery may finish before this legacy view creates its draft. Apply
        // the latest owner-bound defaults again without committing an old result.
        const result = draftDefaultsForWorkspace(
          projectModelConfigurationRef.current,
          project.id,
        );
        if (result !== undefined && !rendererDisposedRef.current) {
          setSessions((items) =>
            applyPiDefaultsToDraftSessions(items, project.id, result),
          );
        }
      });
      if (existingProjectRuntime?.runtimeBacked) {
        loadRealCapabilities(existingProjectRuntime.id);
      }
      const backgroundCount = sessionsRef.current.filter(
        (session) =>
          session.projectId !== project.id && isBackgroundActiveWork(session),
      ).length;
      if (isNavigationCurrent(generation)) {
        setUiMessage(
          `Project view switched to ${project.displayName}. No Pi worker was closed; ${backgroundCount} background active work item${backgroundCount === 1 ? "" : "s"} ${backgroundCount === 1 ? "remains" : "remain"} in Active work.`,
        );
      }
    } finally {
      // Preserve the caller's existing project-selection error handling while
      // settling only this still-current discovery owner.
      settleActivityDiscovery(sessionListRequest);
    }
  }

  function loadRealCapabilities(runtimeId: string): void {
    void loadRealModels(runtimeId);
    void loadRealCommands(runtimeId);
  }

  async function loadRealModels(runtimeId: string): Promise<void> {
    try {
      const result = await window.piDeck.chat.listModels({ runtimeId });
      setRealCapabilitiesByRuntime((current) =>
        updateRuntimeCapabilities(current, runtimeId, {
          activeModel: result.activeModel,
          models: result.models,
          thinkingLevels: result.thinkingLevels,
        }),
      );
    } catch {
      setRealCapabilitiesByRuntime((current) =>
        updateRuntimeCapabilities(current, runtimeId, {
          activeModel: undefined,
          models: [],
          thinkingLevels: [],
        }),
      );
    }
  }

  async function loadRealCommands(runtimeId: string): Promise<void> {
    try {
      const result = await window.piDeck.chat.listCommands({ runtimeId });
      setRealCapabilitiesByRuntime((current) =>
        updateRuntimeCapabilities(current, runtimeId, {
          commands: result.commands.map(slashCommandFromWorkerCommand),
        }),
      );
    } catch {
      setRealCapabilitiesByRuntime((current) =>
        updateRuntimeCapabilities(current, runtimeId, { commands: [] }),
      );
    }
  }

  async function refreshRealSessions(): Promise<void> {
    if (!isRealBackendMode || loadState.state !== "ready") {
      return;
    }
    const sessionListRequest = beginActivityDiscovery();
    const workspace = currentWorkspace;
    const isCurrentRefresh = (): boolean =>
      !rendererDisposedRef.current &&
      sessionListRequest === sessionListGeneration.current &&
      currentWorkspaceRef.current.id === workspace.id;
    setUiMessage("Refreshing saved Pi sessions…");
    try {
      const listedSessions = await listSessionsForWorkspaces(
        window.piDeck,
        workspaces.length > 0 ? workspaces : [workspace],
      );
      if (!isCurrentRefresh()) {
        return;
      }
      setSessions((items) =>
        replaceWorkspaceTreeSavedRows(
          items,
          workspaces.map((candidate) => candidate.id),
          listedSessions,
          composerDraftsRef.current,
        ),
      );
      setUiMessage(
        `Found ${listedSessions.length} saved session(s) across ${workspaces.length} workspace(s).`,
      );
    } catch (error) {
      if (isCurrentRefresh()) {
        setUiMessage(
          `Failed to refresh sessions: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    } finally {
      if (isCurrentRefresh()) settleActivityDiscovery(sessionListRequest);
    }
  }

  async function refreshArchivedSessions(): Promise<void> {
    if (!isRealBackendMode || loadState.state !== "ready") {
      return;
    }
    const listSessions = workspaceApi(window.piDeck).workspaces?.listSessions;
    if (typeof listSessions !== "function") {
      setArchivedSessions([]);
      return;
    }
    const workspaceSnapshot = [...workspaces, ...archivedWorkspaces];
    try {
      const results = await Promise.allSettled(
        workspaceSnapshot.map(async (workspace) => ({
          workspace,
          result: await listSessions({
            workspaceId: workspace.id,
            includeArchived: true,
          }),
        })),
      );
      const archived = results.flatMap((result) =>
        result.status === "fulfilled"
          ? result.value.result.sessions
              .filter((summary) => summary.archivedAtMs !== undefined)
              .map((summary) =>
                sessionFromSummary(
                  summary,
                  result.value.workspace.id,
                  projectIdForWorkspace(result.value.workspace),
                ),
              )
          : [],
      );
      setArchivedSessions(archived);
      const failed = results.filter(
        (result): result is PromiseRejectedResult =>
          result.status === "rejected",
      );
      if (failed.length > 0) {
        setUiMessage(
          `Archived view loaded with ${failed.length} workspace${failed.length === 1 ? "" : "s"} unavailable.`,
        );
      }
    } catch (error) {
      setUiMessage(
        `Failed to refresh archived sessions: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  async function handleDeleteAllSessions(confirmed = false): Promise<void> {
    const workspaceId = currentWorkspaceRef.current.id;
    const savedSessions = savedSessionsForProject(
      sessionsRef.current,
      workspaceId,
    );
    if (savedSessions.length === 0) {
      setUiMessage("No offline saved sessions to delete.");
      return;
    }
    const freshConfirmation = (): BulkDeletionConfirmation =>
      bulkDeletionConfirmation(
        workspaceId,
        savedSessionsForProject(sessionsRef.current, workspaceId),
        composerDraftsRef.current,
        composerRevisionBySessionRef.current,
        attachmentOwnersBySession.current,
      );
    if (!confirmed) {
      setWorkspaceDialog({
        kind: "deleteAll",
        confirmation: freshConfirmation(),
      });
      return;
    }
    const confirmation =
      workspaceDialog?.kind === "deleteAll"
        ? workspaceDialog.confirmation
        : undefined;
    // Capture one fresh ref snapshot. This exact token drives acknowledgement,
    // IPC arguments, attachment blocking, and result cleanup; no render-time
    // rows or awaits may slip between those boundaries.
    const candidates = savedSessionsForProject(
      sessionsRef.current,
      workspaceId,
    );
    if (
      confirmation === undefined ||
      !bulkDeletionConfirmationMatches(
        confirmation,
        workspaceId,
        candidates,
        composerDraftsRef.current,
        composerRevisionBySessionRef.current,
        attachmentOwnersBySession.current,
      )
    ) {
      setWorkspaceDialog({
        kind: "deleteAll",
        confirmation: freshConfirmation(),
      });
      setUiMessage(
        "Deletion details changed. Review the updated confirmation before deleting.",
      );
      return;
    }
    const candidateConfirmations = candidates.map(
      deletionConfirmationForSession,
    );
    const projectId = projectIdForWorkspace(currentWorkspaceRef.current);

    await runBusyDialogTransaction(
      workspaceDialogBusyRef,
      setWorkspaceDialogBusy,
      async () => {
        for (const candidate of candidateConfirmations) {
          blockAttachmentOwner(candidate.sessionId);
        }
        try {
          const result = await window.piDeck.chat.deleteAllSessions({
            workspaceId,
            projectId,
          });
          // The returned canonical file set, rather than an approximate count,
          // is the only authority for row/draft/owner cleanup.
          finalizeSavedSessionDeletion(
            candidateConfirmations,
            result.deletedSessionFiles,
          );
          setWorkspaceDialog(undefined);
          setUiMessage(
            `Deleted ${result.deletedCount} saved session${result.deletedCount === 1 ? "" : "s"}.${result.skippedCount > 0 ? ` Skipped ${result.skippedCount} busy or unavailable session${result.skippedCount === 1 ? "" : "s"}.` : ""}`,
          );
        } catch (error) {
          for (const candidate of candidateConfirmations) {
            unblockAttachmentOwner(candidate.sessionId);
          }
          setUiMessage(
            `Failed to delete saved sessions: ${error instanceof Error ? error.message : String(error)}. Drafts were retained; refresh before retrying.`,
          );
        }
      },
    );
  }

  async function handleForkSession(
    sessionId: string,
    confirmed = false,
  ): Promise<void> {
    const session = sessions.find((item) => item.id === sessionId);
    const eligibility = forkSessionEligibility(
      session,
      isRealBackendMode,
      session !== undefined && hasComposerDraft(composerDrafts, session.id),
    );
    if (!eligibility.eligible || session === undefined) {
      setUiMessage(eligibility.reason);
      return;
    }
    if (!confirmed) {
      setWorkspaceDialog({ kind: "fork", sessionId });
      return;
    }
    await runBusyDialogTransaction(
      workspaceDialogBusyRef,
      setWorkspaceDialogBusy,
      async () => {
        try {
          const snapshot = await window.piDeck.chat.forkSession({
            workspaceId: session.workspaceId,
            sessionFile: session.sessionFile!,
          });
          setSessions((items) => upsertRuntimeSession(items, snapshot));
          setWorkspaceDialog(undefined);
          setComposerError(null);
          showSessionDetail(snapshot.runtimeId);
          setUiMessage("Forked Pi session opened independently.");
        } catch (error) {
          setUiMessage(
            `Could not fork session: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      },
    );
  }

  async function handleDeleteSession(
    sessionId: string,
    confirmed = false,
  ): Promise<void> {
    const session = sessionsRef.current.find((item) => item.id === sessionId);
    if (
      session === undefined ||
      typeof session.sessionFile !== "string" ||
      !isSessionDeletable(session, isRealBackendMode)
    ) {
      setUiMessage("Only saved Pi sessions can be deleted.");
      return;
    }
    if (!confirmed) {
      setWorkspaceDialog({
        kind: "delete",
        sessionId,
        confirmation: deletionConfirmationForSession(session),
      });
      return;
    }
    const confirmation =
      workspaceDialog?.kind === "delete" &&
      workspaceDialog.sessionId === sessionId
        ? workspaceDialog.confirmation
        : undefined;
    // Use only the current ref snapshot after acknowledgement. It is then the
    // sole source for IPC, runtime teardown bookkeeping, and exact cleanup.
    const candidate = sessionsRef.current.find((item) => item.id === sessionId);
    if (
      candidate === undefined ||
      confirmation === undefined ||
      !sessionDeletionConfirmationMatches(
        confirmation,
        candidate,
        composerDraftsRef.current,
        composerRevision(candidate.id),
        attachmentOwnersBySession.current.get(candidate.id),
      )
    ) {
      if (
        candidate !== undefined &&
        typeof candidate.sessionFile === "string"
      ) {
        setWorkspaceDialog({
          kind: "delete",
          sessionId,
          confirmation: deletionConfirmationForSession(candidate),
        });
      } else {
        setWorkspaceDialog(undefined);
      }
      setUiMessage(
        "Deletion details changed. Review the updated confirmation before deleting.",
      );
      return;
    }
    const candidateConfirmation = deletionConfirmationForSession(candidate);

    await runBusyDialogTransaction(
      workspaceDialogBusyRef,
      setWorkspaceDialogBusy,
      async () => {
        blockAttachmentOwner(candidateConfirmation.sessionId);
        if (candidateConfirmation.runtimeBacked) {
          // Main must close an attached Pi worker before moving its live
          // session file. Suppress that expected exit during the transaction.
          intentionallyClosingRuntimeIds.current.add(
            candidateConfirmation.sessionId,
          );
        }
        try {
          const result = await window.piDeck.chat.deleteSession({
            workspaceId: candidateConfirmation.workspaceId,
            ...(candidateConfirmation.projectId !== undefined
              ? { projectId: candidateConfirmation.projectId }
              : {}),
            sessionFile: candidateConfirmation.sessionFile,
          });
          finalizeSavedSessionDeletion(
            [candidateConfirmation],
            [result.sessionFile],
          );
          setWorkspaceDialog(undefined);
          setUiMessage("Deleted Pi session.");
        } catch (error) {
          const message =
            error instanceof Error ? error.message : String(error);
          let runtimeDetached = false;
          if (candidateConfirmation.runtimeBacked) {
            try {
              await window.piDeck.chat.getRuntimeStatus({
                runtimeId: candidateConfirmation.sessionId,
              });
              intentionallyClosingRuntimeIds.current.delete(
                candidateConfirmation.sessionId,
              );
            } catch (statusError) {
              runtimeDetached = isDetachedRuntimeError(
                statusError instanceof Error
                  ? statusError.message
                  : String(statusError),
              );
              if (!runtimeDetached) {
                intentionallyClosingRuntimeIds.current.delete(
                  candidateConfirmation.sessionId,
                );
              }
            }
          }

          if (runtimeDetached) {
            // Main deliberately preserved the generation when file removal failed.
            // Keep the same row/id so a later resume can atomically transfer its
            // typed draft and still-live attachment tokens to the new runtime.
            setSessions((items) =>
              closeRuntimeInSessionState(
                items,
                candidateConfirmation.sessionId,
              ),
            );
          }
          unblockAttachmentOwner(candidateConfirmation.sessionId);
          setUiMessage(
            runtimeDetached
              ? `Failed to delete session after closing its runtime: ${message}. The saved file and draft were retained; click the session to resume.`
              : `Failed to delete session: ${message}. Draft was retained.`,
          );
        }
      },
    );
  }

  function rememberPiDefaults(session: SessionViewModel): void {
    const current =
      draftDefaultsForWorkspace(
        projectModelConfigurationRef.current,
        session.workspaceId,
      ) ?? emptyDraftModelConfiguration();
    // The confirmation can arrive after navigation selected a different
    // runtime. Resolve its model from that runtime's inventory, never from the
    // currently visible composer's catalog.
    const runtimeCapabilities = runtimeCapabilitiesFor(
      realCapabilitiesByRuntime,
      session.id,
    );
    const activeModel =
      findActiveRealModel(session, runtimeCapabilities?.models ?? []) ??
      (runtimeCapabilities?.activeModel !== undefined &&
      modelMatchesSessionIdentity(session, runtimeCapabilities.activeModel)
        ? runtimeCapabilities.activeModel
        : undefined) ??
      findActiveRealModel(session, current.models) ??
      findActiveRealModel(session, realModels) ??
      (() => {
        const parsed = parseModelLabel(session.modelLabel);
        return parsed === undefined
          ? undefined
          : { id: parsed.modelId, provider: parsed.provider };
      })();
    commitProjectModelConfiguration(session.workspaceId, {
      ...current,
      ...(activeModel !== undefined ? { activeModel } : {}),
      ...(session.thinkingLevel !== undefined
        ? { thinkingLevel: session.thinkingLevel }
        : {}),
      thinkingLevels: thinkingLevelsForModel(
        activeModel,
        current.thinkingLevels,
      ),
    });
  }

  function configurationRuntimeIsCurrent(runtimeId: string): boolean {
    return (
      !rendererDisposedRef.current &&
      sessionsRef.current.some(
        (session) => session.id === runtimeId && session.runtimeBacked,
      )
    );
  }

  function configurationRuntimeIsSelected(runtimeId: string): boolean {
    return (
      configurationRuntimeIsCurrent(runtimeId) &&
      selectedSessionIdRef.current === runtimeId
    );
  }

  function applyConfirmedRealConfiguration(
    snapshot: ChatSnapshot,
    ownsWorkspaceDefaults: boolean,
  ): void {
    const updated = sessionFromSnapshot(snapshot);
    setSessions((items) =>
      items.map((item) =>
        item.id === updated.id && item.runtimeBacked
          ? mergeSessionUsageFromSnapshot(item, updated)
          : item,
      ),
    );
    if (ownsWorkspaceDefaults) rememberPiDefaults(updated);
    void loadRealModels(updated.id);
  }

  async function submitRealConfigurationIntent(options: {
    runtimeId: string;
    workspaceId: string;
    action(): Promise<ChatSnapshot>;
    successMessage: string;
  }): Promise<void> {
    const { runtimeId, workspaceId } = options;
    try {
      await configurationTransactionsRef.current.submit({
        runtimeId,
        workspaceId,
        execute: options.action,
        isRuntimeCurrent: () => configurationRuntimeIsCurrent(runtimeId),
        onPendingChange: (pending) => {
          // Transaction cleanup still emits false for a retired queue, but a
          // late callback must not recreate state for a detached UI.
          if (!configurationRuntimeIsCurrent(runtimeId)) return;
          setConfigurationPendingByRuntime((current) => ({
            ...current,
            [runtimeId]: pending,
          }));
        },
        onConfirmed: (snapshot, { ownsWorkspaceDefaults }) => {
          applyConfirmedRealConfiguration(snapshot, ownsWorkspaceDefaults);
          setConfigurationUncertainByRuntime((current) => ({
            ...current,
            [runtimeId]: false,
          }));
          if (configurationRuntimeIsSelected(runtimeId)) {
            setUiMessage(options.successMessage);
          }
        },
        onUncertain: () => {
          setConfigurationUncertainByRuntime((current) => ({
            ...current,
            [runtimeId]: true,
          }));
        },
        onFailure: (error) => {
          if (configurationRuntimeIsSelected(runtimeId)) {
            setComposerError(
              `Pi may have received this configuration change, but it was not confirmed: ${error instanceof Error ? error.message : String(error)}. Restart Pi Deck, then select the saved session to resume it with a fresh Pi runtime; it will not be resent automatically.`,
            );
          }
        },
      });
    } catch (error) {
      if (
        error instanceof RuntimeConfigurationRetiredError ||
        !configurationRuntimeIsCurrent(runtimeId)
      ) {
        return;
      }
      // A generic IPC rejection is not proof that Pi has settled its JSONL
      // command. Keep this runtime quarantined rather than clearing it from an
      // unordered snapshot; a fresh runtime attachment gets a fresh queue.
    }
  }

  async function handleSetRealModel(
    provider: string,
    modelId: string,
  ): Promise<void> {
    if (isSessionBusy(selectedSession)) {
      setUiMessage("Finish the active turn before changing its model.");
      return;
    }
    setComposerError(null);
    if (selectedSession.draftSession === true) {
      const nextModel = realModels.find(
        (model) => model.provider === provider && model.id === modelId,
      );
      const currentDefaults =
        draftDefaultsForWorkspace(
          projectModelConfigurationRef.current,
          selectedSession.workspaceId,
        ) ?? emptyDraftModelConfiguration();
      const nextThinkingLevels = thinkingLevelsForModel(
        nextModel,
        currentDefaults.thinkingLevels,
      );
      const requestedThinking =
        selectedSession.thinkingLevel ?? currentDefaults.thinkingLevel;
      const nextThinking =
        requestedThinking === undefined
          ? undefined
          : clampThinkingLevel(requestedThinking, nextThinkingLevels);
      // This choice belongs only to the unmaterialized draft. It becomes a
      // workspace default only after first-send runtime initialization has
      // confirmed the actual configuration.
      setSessions((items) =>
        items.map((session) =>
          session.id === selectedSession.id
            ? {
                ...session,
                modelLabel: `${provider} / ${modelId}`,
                ...(nextThinking !== undefined
                  ? { thinkingLevel: nextThinking }
                  : {}),
              }
            : session,
        ),
      );
      setUiMessage(`New session will use ${provider}/${modelId}.`);
      return;
    }
    if (!selectedSession.runtimeBacked) {
      return;
    }
    const runtimeId = selectedSession.id;
    const workspaceId = selectedSession.workspaceId;
    await submitRealConfigurationIntent({
      runtimeId,
      workspaceId,
      action: () =>
        window.piDeck.chat.setModel({ runtimeId, provider, modelId }),
      successMessage: `Switched model to ${provider}/${modelId}.`,
    });
  }

  async function handleSetRealThinking(level: string): Promise<void> {
    if (isSessionBusy(selectedSession)) {
      setUiMessage(
        "Finish the active turn before changing its thinking level.",
      );
      return;
    }
    setComposerError(null);
    if (selectedSession.draftSession === true) {
      // Unsent drafts retain their own choices; future drafts continue using
      // the last backend-confirmed workspace defaults until this draft starts.
      setSessions((items) =>
        items.map((session) =>
          session.id === selectedSession.id
            ? { ...session, thinkingLevel: level }
            : session,
        ),
      );
      setUiMessage(`New session will use ${level} thinking.`);
      return;
    }
    if (!selectedSession.runtimeBacked) {
      return;
    }
    const runtimeId = selectedSession.id;
    const workspaceId = selectedSession.workspaceId;
    await submitRealConfigurationIntent({
      runtimeId,
      workspaceId,
      action: () => window.piDeck.chat.setThinking({ runtimeId, level }),
      successMessage: `Switched thinking to ${level}.`,
    });
  }

  async function handlePickAttachments(): Promise<void> {
    const sessionId = selectedSession.id;
    const ownerId = attachmentOwnerForSession(sessionId);
    const workingDirectory = workingDirectoryForSession(
      selectedSession,
      currentWorkspace,
    );
    try {
      const result = await window.piDeck.attachments.pickFiles({
        ...(workingDirectory !== undefined ? { workingDirectory } : {}),
        ownerId,
        sessionId,
      });
      if (!result.selected) {
        setUiMessage("Attachment picker canceled.");
        return;
      }
      if (acceptImportedAttachments(sessionId, ownerId, result.attachments)) {
        setUiMessage(`Added ${result.attachments.length} attachment(s).`);
      }
    } catch (error) {
      setUiMessage(
        `Attachment picker failed; no files were added (${error instanceof Error ? error.message : String(error)}).`,
      );
    }
  }

  async function handleImportDroppedFileAttachments(
    files: File[],
  ): Promise<void> {
    const sessionId = selectedSession.id;
    const ownerId = attachmentOwnerForSession(sessionId);
    const workingDirectory = workingDirectoryForSession(
      selectedSession,
      currentWorkspace,
    );
    try {
      const result = await window.piDeck.attachments.importDroppedFiles(files, {
        ...(workingDirectory !== undefined ? { workingDirectory } : {}),
        ownerId,
        sessionId,
      });
      if (
        result.selected &&
        acceptImportedAttachments(sessionId, ownerId, result.attachments)
      ) {
        setUiMessage(
          `Added ${result.attachments.length} dropped file attachment(s).`,
        );
      }
    } catch (error) {
      setUiMessage(
        `Dropped file import failed (${error instanceof Error ? error.message : String(error)}).`,
      );
    }
  }

  async function handleImportImageAttachments(files: File[]): Promise<void> {
    const sessionId = selectedSession.id;
    const imageFiles = files.filter((file) => isSupportedDroppedImage(file));
    if (imageFiles.length === 0) {
      setUiMessage("Drop or paste PNG, JPEG, WebP, or GIF images.");
      return;
    }

    const ownerId = attachmentOwnerForSession(sessionId);
    try {
      const images = await Promise.all(imageFiles.map(readDroppedImageFile));
      const result = await window.piDeck.attachments.importImages({
        images,
        ownerId,
        sessionId,
      });
      if (
        result.selected &&
        acceptImportedAttachments(sessionId, ownerId, result.attachments)
      ) {
        setUiMessage(
          `Imported ${result.attachments.length} image attachment(s).`,
        );
      }
    } catch (error) {
      setUiMessage(
        `Image import failed (${error instanceof Error ? error.message : String(error)}).`,
      );
    }
  }

  function handleRemoveAttachment(id: string): void {
    const ownerId = selectedSession.id;
    if (draftStartAttemptsRef.current.has(ownerId)) return;
    const attachment = composerDraftForSession(
      composerDraftsRef.current,
      ownerId,
    ).attachments.find((item) => item.id === id);
    if (attachment === undefined) {
      return;
    }
    reviseComposer(ownerId);
    setComposerDrafts((items) =>
      updateComposerDraft(items, ownerId, (current) => ({
        ...current,
        attachments: current.attachments.filter((item) => item.id !== id),
      })),
    );
    const attachmentOwnerId = attachmentOwnersBySession.current.get(ownerId);
    if (attachmentOwnerId !== undefined) {
      releaseSelectedAttachmentTokens(attachmentOwnerId, [
        attachment.selectedPathToken,
      ]);
    }
  }

  async function activateWorkspaceForSessionCreation(
    workspace: WorkspaceRef,
    generation = navigationGeneration.current,
  ): Promise<WorkspaceRef> {
    if (currentWorkspaceRef.current.id === workspace.id) {
      return workspace;
    }
    if (hasWorkspaceApi(window.piDeck)) {
      const result = await selectWorkspaceOnMain(workspace.id);
      if (!isNavigationCurrent(generation)) {
        void reconcileStaleWorkspaceSelection(workspace.id, generation);
        return workspace;
      }
      setArchivedWorkspaces(result.archivedWorkspaces ?? []);
      const activeWorkspace = result.activeWorkspace ?? workspace;
      const switched = await switchWorkspaceView(
        activeWorkspace,
        result.workspaces,
        undefined,
        generation,
      );
      if (!switched) {
        throw new Error(`Could not open workspace ${activeWorkspace.name}.`);
      }
      return activeWorkspace;
    }
    const nextWorkspaces = [
      workspace,
      ...workspaces.filter((item) => item.id !== workspace.id),
    ];
    const switched = await switchWorkspaceView(
      workspace,
      nextWorkspaces,
      undefined,
      generation,
    );
    if (!switched) {
      throw new Error(`Could not open workspace ${workspace.name}.`);
    }
    return workspace;
  }

  async function handleNewSession(): Promise<void> {
    const generation = beginNavigation();
    lastOpenedActivityItemId.current = undefined;
    const origin = workOriginForPrimaryView(
      primaryView,
      currentWorkspaceRef.current.id,
    );
    const creationScope = workScopeForNewSession(
      primaryView,
      currentWorkspaceRef.current.id,
    );
    const requestedWorkspace =
      creationScope.type === "all"
        ? defaultWorkspaceFor(workspaces, currentWorkspaceRef.current)
        : workspaceForId(
            creationScope.workspaceId,
            currentWorkspaceRef.current,
            workspaces,
          );
    const workspace = requestedWorkspace ?? currentWorkspaceRef.current;
    let creation: { activation: WorkspaceRef; draft: SessionViewModel };
    try {
      creation = await createDraftAfterWorkspaceActivation({
        workspaceId: workspace.id,
        activation: activateWorkspaceForSessionCreation(workspace, generation),
        readDefaults: () => projectModelConfigurationRef.current,
        createDraft: (creationWorkspace, latestConfiguration) => {
          const activeBackendMode = backendModeRef.current;
          return draftSessionForWorkspace(
            creationWorkspace,
            createId("draft-session"),
            activeBackendMode,
            activeBackendMode === "real" ? latestConfiguration : undefined,
          );
        },
      });
    } catch (error) {
      if (isNavigationCurrent(generation)) {
        setUiMessage(
          `Failed to select the session workspace: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
      return;
    }
    if (!isNavigationCurrent(generation)) return;

    // The helper owns the await boundary: it reads the workspace-keyed ref
    // only after activation, so bootstrap discovery cannot leave this first
    // replacement draft with inventory but without Pi's effective defaults.
    const creationWorkspace = creation.activation;
    const next = creation.draft;
    setComposerError(null);
    setSessions((items) =>
      replaceWorkspaceDraft(
        items,
        next,
        creationWorkspace.id,
        composerDraftsRef.current,
      ),
    );
    showSessionDetail(next.id, origin, generation);
    setUiMessage(
      "Created a new session. Pi will start when you send the first prompt.",
    );
  }

  async function handleReviseOutput(detail: SavedAnswerDetail): Promise<void> {
    const generation = beginNavigation();
    const workspace = workspaceForId(
      detail.workspaceId,
      currentWorkspaceRef.current,
      workspaces,
    );
    if (workspace === undefined) {
      setUiMessage("The output workspace is no longer available.");
      return;
    }
    const origin = workOriginForPrimaryView(
      primaryView,
      currentWorkspaceRef.current.id,
    );
    let creation: { activation: WorkspaceRef; draft: SessionViewModel };
    try {
      creation = await createDraftAfterWorkspaceActivation({
        workspaceId: workspace.id,
        activation: activateWorkspaceForSessionCreation(workspace, generation),
        readDefaults: () => projectModelConfigurationRef.current,
        createDraft: (creationWorkspace, latestConfiguration) => {
          const activeBackendMode = backendModeRef.current;
          return draftSessionForWorkspace(
            creationWorkspace,
            createId("draft-session"),
            activeBackendMode,
            activeBackendMode === "real" ? latestConfiguration : undefined,
          );
        },
      });
    } catch (error) {
      if (isNavigationCurrent(generation)) {
        setUiMessage(
          `Could not open the output workspace: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
      return;
    }
    if (!isNavigationCurrent(generation)) return;

    const creationWorkspace = creation.activation;
    const next = creation.draft;
    next.title = `Revise ${detail.title}`.slice(0, 240);
    const feedback = detail.reviews
      .filter(
        (event) => event.revisionId === detail.selectedRevisionId && event.note,
      )
      .map((event) => `- ${event.note}`)
      .join("\n");
    const revisionPrompt = [
      `Revise the pinned text deliverable “${detail.title}” (revision ${detail.selectedDisplayNumber}).`,
      feedback
        ? `Review feedback:\n${feedback}`
        : "No review feedback was recorded.",
      "Return the complete revised deliverable. Preserve anything that does not need to change.",
      "\n--- PINNED DELIVERABLE START ---",
      detail.content,
      "--- PINNED DELIVERABLE END ---",
    ].join("\n\n");

    setComposerError(null);
    setSessions((items) =>
      replaceWorkspaceDraft(
        items,
        next,
        creationWorkspace.id,
        // Workspace activation awaits before this callback runs. Read the ref
        // so text entered during that await retains its existing draft.
        composerDraftsRef.current,
      ),
    );
    setComposerDrafts((items) =>
      updateComposerDraft(items, next.id, (current) => ({
        ...current,
        text: revisionPrompt,
      })),
    );
    setOutputRevisionTargets((current) => ({
      ...current,
      [outputRevisionTargetKey(next)]: {
        outputId: detail.outputId,
        expectedRevisionId: detail.currentRevisionId,
        title: detail.title,
        displayNumber: detail.selectedDisplayNumber,
      },
    }));
    showSessionDetail(next.id, origin, generation);
    setUiMessage(
      `Created a draft pinned to revision ${detail.selectedDisplayNumber}. Send it, then save the completed response as the next revision.`,
    );
  }

  function handleSelectCommand(command: SlashCommand): void {
    const inserted = command.insertText ?? `${command.name} `;
    promptHistoryStateRef.current = initialPromptHistoryState();
    reviseComposer(selectedSession.id);
    setComposerDrafts((items) =>
      updateComposerDraft(items, selectedSession.id, (current) => ({
        ...current,
        text: inserted.endsWith(" ") ? inserted : `${inserted} `,
        slashOpen: false,
      })),
    );
    setUiMessage(
      isRealBackendMode
        ? `${command.name} inserted from the active Pi worker command list.`
        : `${command.name} inserted into the normal prompt path; command behavior is not reimplemented in the GUI.`,
    );
  }

  async function handleAppearanceThemeChange(
    nextTheme: ThemePreference,
  ): Promise<void> {
    if (appearanceThemePendingRef.current || nextTheme === appearanceTheme) {
      return;
    }

    const previousTheme = appearanceTheme;
    appearanceThemePendingRef.current = true;
    setAppearanceTheme(nextTheme);
    setAppearanceThemePending(true);
    try {
      const settings = await window.piDeck.settings.update({
        theme: nextTheme,
      });
      setAppearanceTheme(settings.theme);
      setLoadState((current) =>
        current.state === "ready" ? { ...current, settings } : current,
      );
      setUiMessage(
        `Appearance set to ${nextTheme === "system" ? "System" : nextTheme === "light" ? "Light" : "Dark"}.`,
      );
    } catch (error) {
      setAppearanceTheme(previousTheme);
      const message = error instanceof Error ? error.message : String(error);
      setUiMessage(`Could not change appearance: ${message}`);
    } finally {
      appearanceThemePendingRef.current = false;
      setAppearanceThemePending(false);
    }
  }

  function getSessionSoundPlayer(): SessionSoundPlayer {
    const player =
      sessionSoundPlayerRef.current ?? createDefaultSessionSoundPlayer();
    sessionSoundPlayerRef.current = player;
    return player;
  }

  function playSessionSoundCue(cue: SessionSoundCue): void {
    getSessionSoundPlayer().play(cue);
  }

  async function handleSessionSoundSettingChange(
    cue: SessionSoundCue,
    enabled: boolean,
  ): Promise<void> {
    if (loadState.state !== "ready" || sessionSoundSettingsPendingRef.current) {
      return;
    }
    const previousSettings = loadState.settings;
    const previousSessionSounds = normalizeSessionSoundSettings(
      previousSettings.sessionSounds,
    );
    const nextSessionSounds = {
      ...previousSessionSounds,
      [cue]: enabled,
    };
    sessionSoundSettingsPendingRef.current = true;
    setSessionSoundSettingsPending(true);
    setLoadState((current) =>
      current.state === "ready"
        ? {
            ...current,
            settings: { ...current.settings, sessionSounds: nextSessionSounds },
          }
        : current,
    );
    try {
      const settings = await window.piDeck.settings.update({
        sessionSounds: { [cue]: enabled },
      });
      setLoadState((current) =>
        current.state === "ready" ? { ...current, settings } : current,
      );
      setUiMessage(
        `${cue === "needsAttention" ? "Needs attention" : "Completed"} session sound ${enabled ? "enabled" : "disabled"}.`,
      );
    } catch (error) {
      setLoadState((current) =>
        current.state === "ready"
          ? {
              ...current,
              settings: {
                ...current.settings,
                sessionSounds: previousSessionSounds,
              },
            }
          : current,
      );
      const message = error instanceof Error ? error.message : String(error);
      setUiMessage(`Could not update session sounds: ${message}`);
    } finally {
      sessionSoundSettingsPendingRef.current = false;
      setSessionSoundSettingsPending(false);
    }
  }

  const selectedOutputRevisionTarget = outputRevisionTargetForSession(
    outputRevisionTargets,
    selectedSession,
  );
  const composer = (
    <>
      {selectedOutputRevisionTarget === undefined ? null : (
        <div className="output-revision-target" role="status">
          Revising <strong>{selectedOutputRevisionTarget.title}</strong>,
          revision {selectedOutputRevisionTarget.displayNumber}. The completed
          response can be saved as its next revision.
        </div>
      )}
      <Composer
        value={draft}
        isWorking={isWorking}
        status={selectedSession.status}
        canSend={canSend || canSendTask}
        canSendTask={canSendTask}
        canIntervene={canIntervene}
        isPlanningTask={
          pendingTaskSubmissions[selectedSession.id] !== undefined
        }
        knownExtensionCommand={knownExtensionCommand}
        error={composerError}
        pendingSubmissionRecovery={
          pendingComposerRecoveries[selectedSession.id]
        }
        attachments={attachments}
        slashOpen={slashOpen}
        slashCommands={filteredCommands}
        selectedModel={selectedModel}
        backendLabel={backendLabel(selectedSession)}
        realModels={realModels}
        activeRealModel={activeRealModel}
        realThinkingLevels={availableRealThinkingLevels}
        selectedSession={selectedSession}
        configurationPending={
          configurationPendingByRuntime[selectedSession.id] === true
        }
        configurationUncertain={
          configurationUncertainByRuntime[selectedSession.id] === true
        }
        allowAttachments={true}
        multitaskMode={multitaskState?.mode}
        multitaskTasks={multitaskState?.tasks ?? []}
        multitaskSettings={multitaskState?.settings ?? {}}
        multitaskDestination={promptDestination}
        workerOverrides={promptWorkerOverrides}
        onSetPromptDestination={(destination) =>
          setWorkInParentOnce((current) => ({
            ...current,
            [selectedSession.id]: destination === "parent",
          }))
        }
        onSetWorkerOverrides={(overrides) =>
          setWorkerOverrides((current) => ({
            ...current,
            [selectedSession.id]: overrides,
          }))
        }
        onUpdateWorkerDefaults={(settings) => {
          const previousSettings = multitaskState?.settings ?? {};
          const generation =
            (workerSettingsGenerationRef.current[selectedSession.id] ?? 0) + 1;
          workerSettingsGenerationRef.current[selectedSession.id] = generation;
          setMultitask((current) => ({
            ...current,
            [selectedSession.id]: {
              ...(current[selectedSession.id] ?? {
                runtimeId: selectedSession.id,
                mode: "sequential" as const,
                activeCount: 0,
                activeLimit: 10,
                tasks: [],
              }),
              settings,
            },
          }));
          if (!selectedSession.runtimeBacked) return;
          void window.piDeck.multitask
            .updateSettings({ runtimeId: selectedSession.id, settings })
            .then((updated) => {
              if (
                workerSettingsGenerationRef.current[selectedSession.id] !==
                generation
              )
                return;
              setMultitask((current) => ({
                ...current,
                [selectedSession.id]: {
                  ...(current[selectedSession.id] ?? {
                    runtimeId: selectedSession.id,
                    mode: "parallel" as const,
                    activeCount: 0,
                    activeLimit: 10,
                    tasks: [],
                  }),
                  settings: updated,
                },
              }));
            })
            .catch((error) => {
              if (
                workerSettingsGenerationRef.current[selectedSession.id] !==
                generation
              )
                return;
              setMultitask((current) => ({
                ...current,
                [selectedSession.id]: {
                  ...(current[selectedSession.id] ??
                    initialDraftMultitaskState(selectedSession.id)),
                  settings: previousSettings,
                },
              }));
              setComposerError(
                `Worker defaults unavailable: ${error instanceof Error ? error.message : String(error)}`,
              );
            });
        }}
        onToggleMultitask={() => {
          const mode =
            multitaskState?.mode === "parallel" ? "sequential" : "parallel";
          if (selectedSession.draftSession) {
            setMultitask((current) => ({
              ...current,
              [selectedSession.id]: {
                runtimeId: selectedSession.id,
                mode,
                settings: current[selectedSession.id]?.settings ?? {},
                activeCount: current[selectedSession.id]?.activeCount ?? 0,
                activeLimit: current[selectedSession.id]?.activeLimit ?? 10,
                tasks: current[selectedSession.id]?.tasks ?? [],
              },
            }));
            return;
          }
          if (!selectedSession.runtimeBacked) return;
          void window.piDeck.multitask
            .updateMode({ runtimeId: selectedSession.id, mode })
            .then((state) =>
              setMultitask((current) => ({
                ...current,
                [state.runtimeId]: state,
              })),
            )
            .catch((error) =>
              setComposerError(
                `Multitasking mode unavailable: ${error instanceof Error ? error.message : String(error)}`,
              ),
            );
        }}
        onChange={handleDraftChange}
        onKeyDown={handleComposerKeyDown}
        onDismissSlashPicker={handleDismissSlashPicker}
        onSend={handleSend}
        onSteer={handleSteer}
        onFollowUp={handleFollowUp}
        onRunExtensionCommand={handleRunExtensionCommand}
        onRecoverPendingSubmission={() =>
          recoverPendingComposerSubmission(selectedSession.id)
        }
        onDiscardPendingSubmission={() =>
          discardPendingComposerSubmission(selectedSession.id)
        }
        onAbort={handleAbort}
        onPickAttachments={() => void handlePickAttachments()}
        onImportDroppedFileAttachments={(files) =>
          void handleImportDroppedFileAttachments(files)
        }
        onImportImageAttachments={(files) =>
          void handleImportImageAttachments(files)
        }
        onSetModel={(provider, modelId) =>
          void handleSetRealModel(provider, modelId)
        }
        onSetThinking={(level) => void handleSetRealThinking(level)}
        onRemoveAttachment={handleRemoveAttachment}
        onSelectCommand={handleSelectCommand}
      />
    </>
  );

  return (
    <main className={`app-shell ${sidebarVisible ? "" : "sidebar-hidden"}`}>
      {sidebarVisible ? (
        <SessionSidebar
          sessions={sessions}
          selectedSessionId={selectedSession.id}
          realMode={isRealBackendMode}
          currentWorkspace={currentWorkspace}
          workspaces={workspaces}
          archivedWorkspaces={archivedWorkspaces}
          archivedSessions={archivedSessions}
          showArchived={showArchived}
          composerDrafts={composerDrafts}
          primaryView={primaryView}
          activityTotalCount={activityTotalCount}
          onSelect={handleSelectSession}
          onOpenActivity={handleToggleActivity}
          onOpenSavedAnswers={() => showSavedAnswers(currentWorkspace.id)}
          onOpenWorkflows={handleOpenWorkflows}
          onOpenWorkspaceActivity={handleOpenWorkspaceActivity}
          onSelectWorkspace={(workspace) =>
            void handleSelectWorkspace(workspace)
          }
          onRenameWorkspace={(workspace) =>
            setWorkspaceDialog({ kind: "rename", workspaceId: workspace.id })
          }
          onArchiveWorkspace={(workspace) =>
            setWorkspaceDialog({ kind: "archive", workspaceId: workspace.id })
          }
          onRestoreWorkspace={(workspace) =>
            void restoreWorkspace(workspace.id)
          }
          onRestoreSession={(session) => void restoreSavedSession(session)}
          onArchiveSession={(sessionId) => void archiveSavedSession(sessionId)}
          onToggleArchived={() => {
            const next = !showArchived;
            setShowArchived(next);
            if (next) void refreshArchivedSessions();
          }}
          onHideSidebar={() => handleSidebarVisibleChange(false)}
          onNewSession={() => void handleNewSession()}
          onNewWorkspace={() => void handleNewWorkspace()}
          onForkSession={(sessionId) => void handleForkSession(sessionId)}
          onDeleteSession={(sessionId) => void handleDeleteSession(sessionId)}
          onMoveSession={(sessionId) => {
            const session = sessionsRef.current.find(
              (item) => item.id === sessionId,
            );
            if (session !== undefined) {
              setWorkspaceDialog({
                kind: "move",
                sessionId,
                workspaceId: session.workspaceId,
              });
            }
          }}
          onRenameSession={(sessionId) =>
            setWorkspaceDialog({ kind: "renameSession", sessionId })
          }
          onRemoveSession={(sessionId) =>
            setWorkspaceDialog({ kind: "remove", sessionId })
          }
          onOpenUnassigned={() => void openUnassignedSessions()}
          onDeleteAllSessions={() => void handleDeleteAllSessions()}
          onRefresh={refreshRealSessions}
        />
      ) : null}

      <section
        className="workspace"
        aria-label={
          primaryView.kind === "workflow"
            ? "Agent Workflows"
            : primaryView.kind === "savedAnswers"
              ? "Outputs"
              : primaryView.kind === "work"
                ? workScopeLabel(primaryView.scope, activityWorkspaceNameById)
                : "Pi Deck chat workspace"
        }
        data-load-state={loadState.state}
        data-primary-view={primaryView.kind}
        data-work-scope={
          primaryView.kind === "work"
            ? primaryView.scope.type === "all"
              ? "all"
              : primaryView.scope.workspaceId
            : undefined
        }
      >
        <AppHeader
          loadState={loadState}
          surfaceTitle={
            primaryView.kind === "work"
              ? workScopeLabel(primaryView.scope, activityWorkspaceNameById)
              : primaryView.kind === "workflow"
                ? "Agent Workflows"
                : primaryView.kind === "savedAnswers"
                  ? "Outputs"
                  : selectedSession.title
          }
          showSessionControls={primaryView.kind === "session"}
          selectedSession={selectedSession}
          selectedSessionWorkspace={selectedSessionWorkspace}
          workspaceChoices={newSessionWorkspaceChoices}
          selectedModelId={selectedModelId}
          selectedThinking={selectedThinking}
          realMode={isRealBackendMode}
          sidebarVisible={sidebarVisible}
          usageStatsVisible={usageStatsVisible}
          appearanceTheme={appearanceTheme}
          appearanceThemePending={appearanceThemePending}
          sessionSoundSettings={normalizeSessionSoundSettings(
            loadState.state === "ready"
              ? loadState.settings.sessionSounds
              : undefined,
          )}
          sessionSoundSettingsPending={sessionSoundSettingsPending}
          onToggleSidebar={() => handleSidebarVisibleChange(!sidebarVisible)}
          onToggleUsageStats={() =>
            handleUsageStatsVisibleChange(!usageStatsVisible)
          }
          onAppearanceThemeChange={(theme) =>
            void handleAppearanceThemeChange(theme)
          }
          onSessionSoundSettingChange={(cue, enabled) =>
            void handleSessionSoundSettingChange(cue, enabled)
          }
          onTestSessionSound={playSessionSoundCue}
          onDraftWorkspaceChange={(workspaceId) =>
            handleDraftWorkspaceChange(selectedSession.id, workspaceId)
          }
          onModelChange={setSelectedModelId}
          onThinkingChange={(level) => {
            setSelectedThinking(level);
            setUiMessage(
              isRealBackendMode
                ? "The active Pi worker uses its current model and thinking configuration."
                : "Updated the local demo thinking level.",
            );
          }}
        />

        <div
          className="ui-status-message"
          key={uiMessage}
          role="status"
          aria-live="polite"
          title={uiMessage}
        >
          {uiMessage}
        </div>

        {primaryView.kind === "workflow" ? (
          <div className="workflow-surface">
            {workflowError ? (
              <p className="workflow-error" role="alert">
                {workflowError}
              </p>
            ) : null}
            <Suspense
              fallback={
                <div
                  className="workflow-loading"
                  role="status"
                  aria-live="polite"
                >
                  Loading Agent Workflows…
                </div>
              }
            >
              {workflowLoading && workflowDefinitions.length === 0 ? (
                <div
                  className="workflow-loading"
                  role="status"
                  aria-live="polite"
                >
                  Loading Agent Workflows…
                </div>
              ) : workflowView === "builder" ? (
                <AgentWorkflowBuilder
                  key={workflowBuilderEditor?.sessionId}
                  {...(workflowBuilderEditor?.definition === undefined
                    ? {}
                    : { initialDefinition: workflowBuilderEditor.definition })}
                  {...(workflowBuilderEditor?.draft === undefined
                    ? {}
                    : { initialDraft: workflowBuilderEditor.draft })}
                  onDraftChange={handleWorkflowBuilderDraftChange}
                  saving={
                    workflowBuilderEditor !== undefined &&
                    workflowBuilderSavePending[
                      workflowBuilderEditor.sessionId
                    ] === true
                  }
                  modelChoices={workflowModelChoices}
                  initialScopeWorkspaceId={
                    workflowBuilderEditor?.definition === undefined
                      ? null
                      : (workflowScopes[workflowBuilderEditor.definition.id] ??
                        null)
                  }
                  workspaceChoices={workflowScopeChoices}
                  thinkingChoices={workflowThinkingChoices}
                  onSave={(workflow, scopeWorkspaceId, saveDraft) =>
                    handleSaveAgentWorkflow(
                      workflowBuilderEditor!.sessionId,
                      workflow,
                      scopeWorkspaceId,
                      saveDraft,
                    )
                  }
                  onCancel={() => {
                    const editorSessionId = workflowBuilderEditor!.sessionId;
                    replaceWorkflowBuilderEditors((current) =>
                      withoutWorkflowBuilderEditor(
                        current,
                        currentWorkspace.id,
                        editorSessionId,
                      ),
                    );
                    showWorkflowSurface("workflows");
                  }}
                />
              ) : workflowView === "occurrenceRun" &&
                selectedWorkflowOccurrenceRun !== undefined ? (
                <WorkflowOccurrenceRunView
                  run={selectedWorkflowOccurrenceRun}
                  graphSnapshot={
                    workflowGraphSnapshot?.runId ===
                    selectedWorkflowOccurrenceRun.id
                      ? workflowGraphSnapshot
                      : undefined
                  }
                  onBack={() => {
                    setWorkflowOccurrenceRunId(undefined);
                    showWorkflowSurface("runs");
                  }}
                  shutdownStatus={
                    workflowShutdownStatuses[
                      workflowShutdownStatusKey(
                        "canonical",
                        selectedWorkflowOccurrenceRun.id,
                      )
                    ]
                  }
                  onRetryShutdown={handleRetryCanonicalWorkflowShutdown}
                  onStop={() =>
                    executeCanonicalWorkflowMutation({
                      requestRef: workflowMutationRequest,
                      action: "Stop",
                      mutate: async () => {
                        const result =
                          await window.piDeck.workflows.canonicalStopRun({
                            runId: selectedWorkflowOccurrenceRun.id,
                            expectedRevision:
                              selectedWorkflowOccurrenceRun.revision,
                          });
                        await refreshCanonicalWorkflowShutdownStatus(
                          selectedWorkflowOccurrenceRun.id,
                        );
                        return result;
                      },
                      refresh: () =>
                        window.piDeck.workflows.canonicalGetRun({
                          runId: selectedWorkflowOccurrenceRun.id,
                        }),
                      setRuns: setWorkflowOccurrenceRuns,
                      setError: setWorkflowError,
                    })
                  }
                  onRetry={(occurrenceId) =>
                    executeCanonicalWorkflowMutation({
                      requestRef: workflowMutationRequest,
                      action: "Retry",
                      mutate: () =>
                        window.piDeck.workflows.canonicalRetryOccurrence({
                          runId: selectedWorkflowOccurrenceRun.id,
                          occurrenceId,
                          expectedRevision:
                            selectedWorkflowOccurrenceRun.revision,
                        }),
                      refresh: () =>
                        window.piDeck.workflows.canonicalGetRun({
                          runId: selectedWorkflowOccurrenceRun.id,
                        }),
                      setRuns: setWorkflowOccurrenceRuns,
                      setError: setWorkflowError,
                    })
                  }
                  onAnswer={(occurrenceId, value) =>
                    executeCanonicalWorkflowMutation({
                      requestRef: workflowMutationRequest,
                      action: "Answer",
                      mutate: () =>
                        window.piDeck.workflows.canonicalAnswerHuman({
                          runId: selectedWorkflowOccurrenceRun.id,
                          occurrenceId,
                          value,
                          expectedRevision:
                            selectedWorkflowOccurrenceRun.revision,
                        }),
                      refresh: () =>
                        window.piDeck.workflows.canonicalGetRun({
                          runId: selectedWorkflowOccurrenceRun.id,
                        }),
                      setRuns: setWorkflowOccurrenceRuns,
                      setError: setWorkflowError,
                    })
                  }
                  onOpenSession={(occurrence) =>
                    void handleOpenWorkflowOccurrence(occurrence)
                  }
                />
              ) : workflowView === "legacyRun" &&
                selectedLegacyWorkflowRun !== undefined ? (
                <LegacyWorkflowRunCompatibility
                  run={selectedLegacyWorkflowRun}
                  onBack={() => {
                    setLegacyWorkflowRunId(undefined);
                    showWorkflowSurface("runs");
                  }}
                  shutdownStatus={
                    workflowShutdownStatuses[
                      workflowShutdownStatusKey(
                        "legacy",
                        selectedLegacyWorkflowRun.id,
                      )
                    ]
                  }
                  onRetryShutdown={handleRetryLegacyWorkflowShutdown}
                  onStop={handleStopLegacyWorkflow}
                  onRetryStep={handleRetryLegacyWorkflowStep}
                  onRetryCondition={handleRetryLegacyWorkflowCondition}
                  onOverrideCondition={handleOverrideLegacyWorkflowCondition}
                  onApproveGate={handleApproveLegacyWorkflowGate}
                  onOpenSession={(step) => void handleOpenWorkflowSession(step)}
                />
              ) : workflowView === "agentHome" ||
                workflowView === "workflows" ||
                workflowView === "runs" ? (
                <AgentWorkflowHome
                  view={
                    workflowView === "workflows"
                      ? "workflows"
                      : workflowView === "runs"
                        ? "runs"
                        : "overview"
                  }
                  workflows={agentWorkflowDefinitions}
                  runs={workflowOccurrenceRuns}
                  legacyRuns={legacyWorkflowRuns}
                  onShowWorkflows={() => showWorkflowSurface("workflows")}
                  onShowRuns={() => showWorkflowSurface("runs")}
                  onBack={() => showWorkflowSurface("agentHome")}
                  onOpenRun={(run) => {
                    const generation = beginNavigation();
                    setWorkflowOccurrenceRunId(run.id);
                    setLegacyWorkflowRunId(undefined);
                    showWorkflowSurface("occurrenceRun", generation);
                  }}
                  onOpenLegacyRun={(run) => {
                    const generation = beginNavigation();
                    setLegacyWorkflowRunId(run.id);
                    setWorkflowOccurrenceRunId(undefined);
                    showWorkflowSurface("legacyRun", generation);
                  }}
                  onCreate={() => {
                    const sessionId = `workflow-builder-${++workflowBuilderEditorSessionSequence.current}`;
                    replaceWorkflowBuilderEditors((current) => ({
                      ...current,
                      [currentWorkspace.id]: { sessionId },
                    }));
                    showWorkflowSurface("builder");
                  }}
                  onEdit={(workflow) => {
                    const sessionId = `workflow-builder-${++workflowBuilderEditorSessionSequence.current}`;
                    replaceWorkflowBuilderEditors((current) => ({
                      ...current,
                      [currentWorkspace.id]: {
                        sessionId,
                        definition: workflow,
                      },
                    }));
                    showWorkflowSurface("builder");
                  }}
                  workspaceId={currentWorkspace.id}
                  onStart={handleStartAgentWorkflow}
                />
              ) : null}
            </Suspense>
          </div>
        ) : primaryView.kind === "savedAnswers" ? (
          <SavedAnswers
            workspaceId={primaryView.workspaceId}
            workspaceName={
              activityWorkspaceNameById[primaryView.workspaceId] ??
              "this workspace"
            }
            workspaces={workspaces}
            {...(primaryView.selectedOutputId === undefined
              ? {}
              : { selectedOutputId: primaryView.selectedOutputId })}
            onSelect={(outputId, workspaceId) =>
              setPrimaryView((current) =>
                current.kind === "savedAnswers"
                  ? outputId === undefined
                    ? (({ selectedOutputId: _selected, ...rest }) => rest)(
                        current,
                      )
                    : {
                        ...current,
                        workspaceId: workspaceId ?? current.workspaceId,
                        selectedOutputId: outputId,
                      }
                  : current,
              )
            }
            onRevise={(detail) => void handleReviseOutput(detail)}
            onBack={() => setPrimaryView(primaryView.origin)}
          />
        ) : primaryView.kind === "work" ? (
          activityInboxModel === undefined ? null : (
            <ActivityInbox
              model={activityInboxModel}
              scope={activityScope}
              usage={scopedWorkspaceUsage?.usage}
              workspaces={workScopeWorkspaces}
              selectedFilter={selectedActivityFilter}
              onSelectedFilterChange={handleActivityFilterChange}
              searchQuery={activitySearchQuery}
              onSearchQueryChange={handleActivitySearchQueryChange}
              onScopeChange={handleActivityScopeChange}
              onOpenActivityItem={handleOpenActivityItem}
              onNewSession={() => void handleNewSession()}
              discoverySettled={activityDiscoverySettled}
              hasSavedSessions={sessions.some(
                (session) => !session.draftSession,
              )}
              openAiCodexAuthRequiredCount={openAiCodexAuthRequiredCount}
              onRepairOpenAiCodexAuth={() => void handleOpenPiCodexLogin()}
            />
          )
        ) : (
          <div className="session-surface">
            <Button
              aria-label={`Back to ${workScopeLabel(primaryView.origin.scope, activityWorkspaceNameById)}`}
              className="session-origin-back"
              data-testid="session-origin-back"
              onClick={handleBackToWork}
            >
              <CornerUpLeft aria-hidden="true" size={15} strokeWidth={1.75} />
              Back to{" "}
              {workScopeLabel(
                primaryView.origin.scope,
                activityWorkspaceNameById,
              )}
            </Button>
            <div className="session-content">
              {isResuming ? (
                <TranscriptLoading sessionTitle={selectedSession.title} />
              ) : showStarterPage ? (
                <StarterPage composer={composer} />
              ) : (
                <>
                  <ChatTimeline
                    session={selectedSession}
                    showAttachmentExamples={!isRealBackendMode}
                    multitaskState={multitaskState}
                    taskPlanning={
                      pendingTaskSubmissions[selectedSession.id] !== undefined
                    }
                    onRecoverSession={onRecoverChatTimelineSession}
                    onRepairOpenAiCodexAuth={() =>
                      void handleOpenPiCodexLogin()
                    }
                    onResumeAfterOpenAiCodexRepair={() =>
                      void handleResumeAfterOpenAiCodexRepair()
                    }
                    openAiCodexResumeInFlight={
                      openAiCodexResumeInFlight === selectedSession.id
                    }
                    onRespondToExtensionUi={onRespondToChatTimelineExtensionUi}
                    onRetrySession={onRetryChatTimelineSession}
                    onCopyDiagnostics={onCopyChatTimelineDiagnostics}
                    onSaveAnswer={requestSaveAnswer}
                  />
                  {composer}
                </>
              )}
            </div>
          </div>
        )}
        {saveAnswerDialog !== undefined ? (
          <SaveAnswerDialog
            state={saveAnswerDialog}
            pending={saveAnswerPending}
            {...(saveAnswerError === undefined
              ? {}
              : { error: saveAnswerError })}
            onTitleChange={(title) =>
              setSaveAnswerDialog((current) =>
                current === undefined ? current : { ...current, title },
              )
            }
            onCancel={cancelSaveAnswer}
            onSave={() => void saveSelectedAnswer()}
          />
        ) : null}
        {workspaceDialog !== undefined ? (
          <WorkspaceManagementDialog
            busy={workspaceDialogBusy}
            composerDrafts={composerDrafts}
            currentWorkspace={currentWorkspace}
            multitask={multitask}
            pendingTaskSubmissions={pendingTaskSubmissions}
            dialog={workspaceDialog}
            unassignedLoading={unassignedSessionsLoading}
            sessions={sessions}
            unassignedSessions={unassignedSessions}
            workspaces={workspaces}
            onAddUnassigned={(sessionFiles) =>
              void addUnassignedSessions(sessionFiles)
            }
            onArchive={() =>
              void archiveWorkspace(
                workspaceDialog.kind === "archive"
                  ? workspaceDialog.workspaceId
                  : currentWorkspace.id,
              )
            }
            onClose={() => {
              if (!workspaceDialogBusy) setWorkspaceDialog(undefined);
            }}
            onCreate={(name) => void createWorkspace(name)}
            onDelete={(sessionId) => void handleDeleteSession(sessionId, true)}
            onFork={(sessionId) => void handleForkSession(sessionId, true)}
            onDeleteAll={() => void handleDeleteAllSessions(true)}
            onMove={(sessionId, workspaceId) =>
              void moveSavedSession(sessionId, workspaceId)
            }
            onRemove={(sessionId) => void removeSavedSession(sessionId)}
            onRenameSession={(sessionId, name) =>
              void renameSavedSession(sessionId, name)
            }
            onRename={(name) =>
              void renameWorkspace(
                name,
                workspaceDialog.kind === "rename"
                  ? workspaceDialog.workspaceId
                  : currentWorkspace.id,
              )
            }
          />
        ) : null}
      </section>
    </main>
  );
}

async function listProjectsIfAvailable(
  api: typeof window.piDeck,
  fallbackProject: ProjectRef,
): Promise<ProjectListResult> {
  const projectsApi = api.projects as Partial<typeof api.projects>;
  if (typeof projectsApi.list === "function") {
    return projectsApi.list();
  }

  return {
    activeProjectId: fallbackProject.id,
    activeProject: fallbackProject,
    projects: [fallbackProject],
  };
}

function workspaceListFromBootstrap(
  bootstrap: AppBootstrapState,
): WorkspaceListResultCompat {
  const candidate = bootstrap as AppBootstrapState & {
    workspace?: WorkspaceRef;
    workspaces?: WorkspaceRef[];
    archivedWorkspaces?: WorkspaceRef[];
  };
  if (candidate.workspace !== undefined) {
    return {
      activeWorkspaceId: candidate.workspace.id,
      activeWorkspace: candidate.workspace,
      workspaces: candidate.workspaces ?? [candidate.workspace],
      ...(candidate.archivedWorkspaces
        ? { archivedWorkspaces: candidate.archivedWorkspaces }
        : {}),
    };
  }
  const activeWorkspace = workspaceFromLegacyProject(bootstrap.project);
  return {
    activeWorkspaceId: activeWorkspace.id,
    activeWorkspace,
    workspaces: bootstrap.projects.map(workspaceFromLegacyProject),
  };
}

function workspaceApi(api: typeof window.piDeck): WorkspaceCapableApi {
  return api as unknown as WorkspaceCapableApi;
}

function hasWorkspaceApi(api: typeof window.piDeck): boolean {
  return typeof workspaceApi(api).workspaces?.select === "function";
}

async function listSessionsForWorkspace(
  api: typeof window.piDeck,
  workspace: WorkspaceRef,
): Promise<{ sessions: ChatSessionSummary[] }> {
  const chat = workspaceApi(api).chat;
  if (hasWorkspaceApi(api) && chat.listSessions !== undefined) {
    return chat.listSessions({ workspaceId: workspace.id });
  }
  return api.chat.listSessions({ projectId: workspace.defaultProjectId });
}

/**
 * The sidebar is a workspace tree, so it needs a lightweight summary for
 * every open workspace rather than only the currently selected one.  Each
 * workspace is queried independently: a stale or unavailable repository for
 * one workspace must not hide the rows that are still readable elsewhere.
 */
async function listSessionsForWorkspaces(
  api: typeof window.piDeck,
  workspaces: WorkspaceRef[],
): Promise<SessionViewModel[]> {
  const results = await Promise.all(
    workspaces.map(async (workspace) => {
      try {
        const listed = await listSessionsForWorkspace(api, workspace);
        return listed.sessions.map((summary) =>
          sessionFromSummary(
            summary,
            workspace.id,
            projectIdForWorkspace(workspace),
          ),
        );
      } catch {
        return [];
      }
    }),
  );
  return results.flat();
}

function projectIdForWorkspace(workspace: WorkspaceRef): string | undefined {
  return workspace.defaultProjectId ?? workspace.defaultProject?.id;
}

function modelDiscoveryRequestForWorkspace(workspace: WorkspaceRef): {
  workspaceId: string;
  projectId?: string;
} {
  const projectId = projectIdForWorkspace(workspace);
  return {
    workspaceId: workspace.id,
    ...(projectId !== undefined ? { projectId } : {}),
  };
}

function workingDirectoryForSession(
  session: SessionViewModel,
  workspace: WorkspaceRef,
): string | undefined {
  return session.workingDirectory ?? defaultWorkingDirectory(workspace);
}

async function createSessionForWorkspace(
  api: typeof window.piDeck,
  workspace: WorkspaceRef,
  projectId?: string,
  multitaskMode: "sequential" | "parallel" = "sequential",
): Promise<ChatSnapshot> {
  const chat = workspaceApi(api).chat;
  if (hasWorkspaceApi(api) && chat.createSession !== undefined) {
    return chat.createSession({
      workspaceId: workspace.id,
      ...(projectId !== undefined ? { projectId } : {}),
      multitaskMode,
    });
  }
  return api.chat.createSession({
    ...(projectId !== undefined ? { projectId } : {}),
    multitaskMode,
  });
}

async function selectProjectIfAvailable(
  api: typeof window.piDeck,
  project: ProjectRef,
): Promise<ProjectListResult> {
  const projectsApi = api.projects as Partial<typeof api.projects>;
  if (typeof projectsApi.select === "function") {
    return projectsApi.select({ projectId: project.id });
  }

  return {
    activeProjectId: project.id,
    activeProject: project,
    projects: [project],
  };
}

function projectFromCwd(cwd: string): ProjectRef {
  const normalized = cwd.replace(/\/$/, "");
  const displayName = normalized.split(/[\\/]/).pop() || normalized;
  return {
    id: normalized,
    path: normalized,
    canonicalPath: normalized,
    displayName,
    lastOpenedAt: Date.now(),
  };
}

function startupErrorSession(message: string): SessionViewModel {
  return {
    id: "startup-error",
    workspaceId: "startup-error-workspace",
    title: "Real Pi backend failed",
    project: "Pi Deck",
    projectPath: "No Pi runtime attached",
    subtitle: "Error · relaunch from intended project",
    status: "error",
    updatedAt: "Now",
    updatedAtMs: Date.now(),
    baseState: "error",
    overlays: { ...emptyOverlays },
    runtimeBacked: false,
    backendMode: "real",
    timeline: [
      {
        id: "startup-error-diagnostic",
        kind: "diagnostic",
        tone: "error",
        content: message,
        createdAt: formatTime(),
      },
    ],
  };
}

function isMissingSessionFileError(message: string): boolean {
  return /session file is missing or unreadable/i.test(message);
}

function isDetachedRuntimeError(message: string): boolean {
  return /chat runtime is no longer attached|unknown pi runtime/i.test(message);
}

function rendererComposerDraftStorage(): Storage | undefined {
  try {
    return window.localStorage;
  } catch {
    return undefined;
  }
}

function composerDraftPersistenceSnapshots(
  drafts: ComposerDraftsBySession,
): Record<string, { text: string; attachmentCount: number } | undefined> {
  return Object.fromEntries(
    Object.entries(drafts).flatMap(([sessionId, draft]) =>
      draft === undefined
        ? []
        : [
            [
              sessionId,
              { text: draft.text, attachmentCount: draft.attachments.length },
            ],
          ],
    ),
  );
}

function restoreComposerDraftText(
  drafts: ComposerDraftsBySession,
  restorations: readonly Pick<RestoredComposerDraft, "sessionId" | "text">[],
): ComposerDraftsBySession {
  let restored = drafts;
  for (const item of restorations) {
    const current = composerDraftForSession(restored, item.sessionId);
    if (current.text.length > 0) continue;
    restored = updateComposerDraft(restored, item.sessionId, (draft) => ({
      ...draft,
      text: item.text,
      slashOpen: item.text.trimStart().startsWith("/"),
    }));
  }
  return restored;
}

function composerDraftForSession(
  drafts: ComposerDraftsBySession,
  sessionId: string,
): ComposerDraftState {
  return (
    drafts[sessionId] ?? {
      text: "",
      attachments: [],
      slashOpen: false,
    }
  );
}

function updateComposerDraft(
  drafts: ComposerDraftsBySession,
  sessionId: string,
  update: (current: ComposerDraftState) => ComposerDraftState,
): ComposerDraftsBySession {
  return {
    ...drafts,
    [sessionId]: update(composerDraftForSession(drafts, sessionId)),
  };
}

function clearComposerDraft(
  drafts: ComposerDraftsBySession,
  sessionId: string,
): ComposerDraftsBySession {
  return clearComposerDraftsForSessions(drafts, [sessionId]);
}

function beginTaskSubmission(
  pending: PendingTaskSubmissionsBySession,
  sessionId: string,
  text: string,
  attachments: AttachmentDraft[],
  timelineItemId: string,
  composerRevision = 0,
): PendingTaskSubmissionsBySession | undefined {
  if (pending[sessionId] !== undefined) return undefined;
  return {
    ...pending,
    [sessionId]: {
      text,
      attachments,
      timelineItemId,
      composerRevision,
    },
  };
}

function clearSubmittedTaskDraft(
  drafts: ComposerDraftsBySession,
  sessionId: string,
  submittedText: string,
  submittedAttachments: readonly AttachmentDraft[],
): ComposerDraftsBySession {
  const current = composerDraftForSession(drafts, sessionId);
  const isSubmittedDraft =
    current.text.trimEnd() === submittedText &&
    current.attachments.length === submittedAttachments.length &&
    current.attachments.every(
      (attachment, index) =>
        attachment.selectedPathToken ===
        submittedAttachments[index]?.selectedPathToken,
    );
  return isSubmittedDraft ? clearComposerDraft(drafts, sessionId) : drafts;
}

function shouldApplySubmissionResult(
  submittedRevision: number,
  currentRevision: number,
): boolean {
  return submittedRevision === currentRevision;
}

function rejectedSubmissionTokensToRelease(
  _destination: ComposerSubmissionDestination,
  submittedDraftWasRestored: boolean,
  attachments: readonly AttachmentDraft[],
): string[] {
  // Destination is explicit so parent and task call sites cannot silently
  // diverge again even though their token-release rule is intentionally equal.
  return submittedDraftWasRestored ? [] : attachmentTokens(attachments);
}

function mergePendingComposerRecoveries(
  current: PendingComposerRecoveriesBySession,
  incoming: readonly PendingComposerSubmissionRecovery[],
): PendingComposerRecoveriesBySession {
  return {
    ...current,
    ...Object.fromEntries(incoming.map((item) => [item.sessionId, item])),
  };
}

function isEmptyComposerDraft(draft: ComposerDraftState): boolean {
  return draft.text.length === 0 && draft.attachments.length === 0;
}

/** Restore a rejected task only if the user has not started a newer draft. */
function restoreFailedTaskDraft(
  drafts: ComposerDraftsBySession,
  sessionId: string,
  text: string,
  attachments: AttachmentDraft[],
): ComposerDraftsBySession {
  const current = composerDraftForSession(drafts, sessionId);
  if (!isEmptyComposerDraft(current)) return drafts;
  return updateComposerDraft(drafts, sessionId, () => ({
    text,
    attachments,
    slashOpen: text.trimStart().startsWith("/"),
  }));
}

function clearComposerDraftsForSessions(
  drafts: ComposerDraftsBySession,
  sessionIds: readonly string[],
): ComposerDraftsBySession {
  const uniqueSessionIds = new Set(sessionIds);
  if (uniqueSessionIds.size === 0) {
    return drafts;
  }
  const remaining = { ...drafts };
  let changed = false;
  for (const sessionId of uniqueSessionIds) {
    if (Object.hasOwn(remaining, sessionId)) {
      delete remaining[sessionId];
      changed = true;
    }
  }
  return changed ? remaining : drafts;
}

function moveComposerDraft(
  drafts: ComposerDraftsBySession,
  fromSessionId: string,
  toSessionId: string,
): ComposerDraftsBySession {
  if (fromSessionId === toSessionId || drafts[fromSessionId] === undefined) {
    return drafts;
  }
  const { [fromSessionId]: draft, ...remaining } = drafts;
  return { ...remaining, [toSessionId]: draft };
}

function hasComposerDraft(
  drafts: ComposerDraftsBySession,
  sessionId: string,
): boolean {
  const draft = drafts[sessionId];
  return Boolean(
    draft && (draft.text.trim().length > 0 || draft.attachments.length > 0),
  );
}

function sameAttachmentSelections(
  left: readonly AttachmentSelectionIdentity[],
  right: readonly AttachmentSelectionIdentity[],
): boolean {
  return (
    left.length === right.length &&
    left.every(
      (attachment, index) =>
        attachment.id === right[index]?.id &&
        attachment.selectedPathToken === right[index]?.selectedPathToken,
    )
  );
}

function sessionDeletionConfirmation(
  session: SessionViewModel,
  drafts: ComposerDraftsBySession,
  composerRevision: number,
  attachmentOwnerId?: string,
): SessionDeletionConfirmation {
  const draft = composerDraftForSession(drafts, session.id);
  return {
    sessionId: session.id,
    sessionFile: session.sessionFile!,
    workspaceId: session.workspaceId,
    ...(session.projectId === undefined
      ? {}
      : { projectId: session.projectId }),
    composerRevision,
    draftText: draft.text,
    attachmentSelections: draft.attachments.map((attachment) => ({
      id: attachment.id,
      selectedPathToken: attachment.selectedPathToken,
    })),
    ...(attachmentOwnerId === undefined ? {} : { attachmentOwnerId }),
    runtimeBacked: session.runtimeBacked,
    runtimeBusy: isSessionBusy(session),
  };
}

function sessionDeletionConfirmationMatches(
  confirmation: SessionDeletionConfirmation,
  session: SessionViewModel,
  drafts: ComposerDraftsBySession,
  composerRevision: number,
  attachmentOwnerId?: string,
): boolean {
  if (typeof session.sessionFile !== "string") return false;
  const current = sessionDeletionConfirmation(
    session,
    drafts,
    composerRevision,
    attachmentOwnerId,
  );
  return (
    confirmation.sessionId === current.sessionId &&
    confirmation.sessionFile === current.sessionFile &&
    confirmation.workspaceId === current.workspaceId &&
    confirmation.projectId === current.projectId &&
    confirmation.composerRevision === current.composerRevision &&
    confirmation.draftText === current.draftText &&
    confirmation.attachmentOwnerId === current.attachmentOwnerId &&
    confirmation.runtimeBacked === current.runtimeBacked &&
    confirmation.runtimeBusy === current.runtimeBusy &&
    sameAttachmentSelections(
      confirmation.attachmentSelections,
      current.attachmentSelections,
    )
  );
}

/**
 * A delete transaction itself can detach a runtime before its result returns.
 * Runtime state is therefore part of acknowledgement, but not result cleanup;
 * identity and composer/owner generations remain exact in both phases.
 */
function sessionDeletionCleanupMatches(
  confirmation: SessionDeletionConfirmation,
  session: SessionViewModel,
  drafts: ComposerDraftsBySession,
  composerRevision: number,
  attachmentOwnerId?: string,
): boolean {
  if (typeof session.sessionFile !== "string") return false;
  const current = sessionDeletionConfirmation(
    session,
    drafts,
    composerRevision,
    attachmentOwnerId,
  );
  return (
    confirmation.sessionId === current.sessionId &&
    confirmation.sessionFile === current.sessionFile &&
    confirmation.workspaceId === current.workspaceId &&
    confirmation.projectId === current.projectId &&
    confirmation.composerRevision === current.composerRevision &&
    confirmation.draftText === current.draftText &&
    confirmation.attachmentOwnerId === current.attachmentOwnerId &&
    sameAttachmentSelections(
      confirmation.attachmentSelections,
      current.attachmentSelections,
    )
  );
}

function bulkDeletionConfirmation(
  workspaceId: string,
  sessions: readonly SessionViewModel[],
  drafts: ComposerDraftsBySession,
  revisions: ReadonlyMap<string, number>,
  attachmentOwners?: ReadonlyMap<string, string>,
): BulkDeletionConfirmation {
  return {
    workspaceId,
    sessions: sessions.map((session) =>
      sessionDeletionConfirmation(
        session,
        drafts,
        revisions.get(session.id) ?? 0,
        attachmentOwners?.get(session.id),
      ),
    ),
  };
}

function bulkDeletionConfirmationMatches(
  confirmation: BulkDeletionConfirmation,
  workspaceId: string,
  sessions: readonly SessionViewModel[],
  drafts: ComposerDraftsBySession,
  revisions: ReadonlyMap<string, number>,
  attachmentOwners?: ReadonlyMap<string, string>,
): boolean {
  if (
    confirmation.workspaceId !== workspaceId ||
    confirmation.sessions.length !== sessions.length
  ) {
    return false;
  }
  return confirmation.sessions.every((token, index) =>
    sessionDeletionConfirmationMatches(
      token,
      sessions[index]!,
      drafts,
      revisions.get(sessions[index]!.id) ?? 0,
      attachmentOwners?.get(sessions[index]!.id),
    ),
  );
}

function deletionConfirmLabel(
  confirmation: SessionDeletionConfirmation,
): string {
  if (
    confirmation.draftText.trim().length > 0 ||
    confirmation.attachmentSelections.length > 0
  ) {
    return "Discard draft and delete";
  }
  return confirmation.runtimeBacked ? "Stop and delete" : "Delete session";
}

function deletionConsequences(
  confirmation: SessionDeletionConfirmation,
): string[] {
  const consequences: string[] = [];
  if (confirmation.draftText.trim().length > 0)
    consequences.push("unsent draft text");
  if (confirmation.attachmentSelections.length > 0)
    consequences.push("selected attachments");
  if (confirmation.runtimeBacked) {
    consequences.push(
      confirmation.runtimeBusy
        ? "active Pi work will be stopped"
        : "the attached Pi runtime will be stopped",
    );
  }
  return consequences;
}

function validateComposerInput(input: {
  attachments: AttachmentDraft[];
  supportsImages: boolean;
}): string | undefined {
  if (input.attachments.some((attachment) => attachment.status !== "ready")) {
    return "Remove or reselect deleted/unreadable attachments before sending.";
  }
  if (
    input.attachments.some((attachment) => attachment.kind === "image") &&
    !input.supportsImages
  ) {
    return "Selected model does not support image input.";
  }
  return undefined;
}

function currentSessionForSavedResume(
  sessions: SessionViewModel[],
  session: SessionViewModel,
): SessionViewModel {
  return (
    sessions.find((item) => item.id === session.id) ??
    sessions.find(
      (item) =>
        session.sessionFile !== undefined &&
        item.sessionFile === session.sessionFile,
    ) ??
    session
  );
}

function resumedSessionForCurrentSavedRow(
  resumed: SessionViewModel,
  currentSession: SessionViewModel,
): SessionViewModel {
  const titleOverride = currentSession.titleOverride;
  const authStillPending =
    currentSession.failureKind === "auth-required" &&
    resumed.failureKind !== "auth-required" &&
    resumed.authVerified !== true;
  const originalDiagnostic = currentSession.lastError;
  const reconciledTimeline = reconcileRecoveredInterventionTimeline(
    resumed.timeline,
    currentSession.timeline,
  );
  const recoveredTimeline = [
    ...reconciledTimeline.recovered,
    ...reconciledTimeline.current.filter(
      (item) =>
        !reconciledTimeline.recovered.some(
          (recoveredItem) => recoveredItem.id === item.id,
        ),
    ),
  ];
  const timeline =
    authStillPending &&
    originalDiagnostic !== undefined &&
    !recoveredTimeline.some(
      (item) =>
        item.kind === "diagnostic" && item.content === originalDiagnostic,
    )
      ? [
          ...recoveredTimeline,
          {
            id: createId("auth-diagnostic"),
            kind: "diagnostic" as const,
            tone: "error" as const,
            content: originalDiagnostic,
            createdAt: formatTime(),
          },
        ]
      : recoveredTimeline;
  return {
    ...resumed,
    timeline,
    // Pi snapshots carry the generated title. Preserve the latest local
    // display-name override, including a rename that was queued while this
    // saved session was being resumed.
    ...(titleOverride !== undefined
      ? {
          title: titleOverride,
          titleOverride,
        }
      : {}),
    ...(authStillPending
      ? {
          // Durable auth evidence is an explicit snapshot correction rather
          // than a delayed event attempting to rewrite this turn.
          lifecycle: terminalSessionLifecycle("failed", Date.now()),
          status: "error" as const,
          baseState: "error" as const,
          subtitle: "Error · OpenAI authentication verification pending",
          providerErrorObserved: true,
          failureKind: "auth-required" as const,
          ...(originalDiagnostic !== undefined
            ? { lastError: originalDiagnostic }
            : {}),
          timeline,
        }
      : {}),
    workspaceId: currentSession.workspaceId,
  };
}

function replaceResumedSession(
  sessions: SessionViewModel[],
  previousSessionId: string,
  resumed: SessionViewModel,
): SessionViewModel[] {
  return mergeSessions(
    [resumed],
    sessions.filter((session) => session.id !== previousSessionId),
  );
}

function removeSessionById(
  sessions: SessionViewModel[],
  sessionId: string,
): SessionViewModel[] {
  return removeSessionsByIds(sessions, new Set([sessionId]));
}

function removeSessionsByIds(
  sessions: SessionViewModel[],
  sessionIds: ReadonlySet<string>,
): SessionViewModel[] {
  return sessionIds.size === 0
    ? sessions
    : sessions.filter((session) => !sessionIds.has(session.id));
}

function closeRuntimeInSessionState(
  sessions: SessionViewModel[],
  sessionId: string,
): SessionViewModel[] {
  return sessions.flatMap((session) => {
    if (session.id !== sessionId) {
      return [session];
    }
    if (session.sessionFile === undefined) {
      return [];
    }
    return [
      {
        ...session,
        runtimeBacked: false,
        resumeBacked: true,
        lifecycle:
          resolveSessionLifecycle(session).phase === "terminal"
            ? resolveSessionLifecycle(session)
            : inactiveSessionLifecycle,
        status: "idle" as const,
        baseState: "idle" as const,
        pendingExtensionUiRequests: [],
        overlays: { ...session.overlays, needsUserInput: false },
        subtitle: "Saved · click to resume",
      },
    ];
  });
}

function savedSessionsForProject(
  sessions: SessionViewModel[],
  projectId: string,
): SessionViewModel[] {
  // Bulk deletion is deliberately limited to offline saved rows. Main skips
  // every attached/resuming/busy/workflow-owned file; single deletion remains
  // the explicit path that may close an attached runtime.
  return sessions.filter(
    (session) =>
      session.resumeBacked === true &&
      !session.runtimeBacked &&
      session.isResuming !== true &&
      !isSessionBusy(session) &&
      typeof session.sessionFile === "string" &&
      !sessions.some(
        (candidate) =>
          candidate.runtimeBacked &&
          candidate.sessionFile === session.sessionFile,
      ) &&
      sessionBelongsToProject(session, projectId),
  );
}

function savedSessionsForDeletedFiles(
  savedSessions: readonly SessionViewModel[],
  deletedSessionFiles: readonly string[],
): SessionViewModel[] {
  const deletedFiles = new Set(deletedSessionFiles);
  return savedSessions.filter(
    (session) =>
      session.sessionFile !== undefined &&
      deletedFiles.has(session.sessionFile),
  );
}

function removeSavedSessionsForProject(
  sessions: SessionViewModel[],
  projectId: string,
): SessionViewModel[] {
  return sessions.filter(
    (session) =>
      (session.resumeBacked !== true && session.runtimeBacked !== true) ||
      !sessionBelongsToProject(session, projectId),
  );
}

interface SessionIdentityMigration {
  fromSessionId: string;
  toSessionId: string;
  sessionFile: string;
  /** False means identity moves but stale attachment chips must not. */
  attachmentsTransferred?: boolean;
}

/**
 * A cached durable row can retain composer state while a refresh reveals that
 * main still owns its attached runtime. Return the exact key migration before
 * file-based row de-duplication so text and attachment ownership follow the
 * authoritative runtime id.
 */
function incomingRuntimeIdentityMigrations(
  current: readonly SessionViewModel[],
  incoming: readonly SessionViewModel[],
): SessionIdentityMigration[] {
  const migrations: SessionIdentityMigration[] = [];
  for (const runtime of incoming) {
    if (!runtime.runtimeBacked || runtime.sessionFile === undefined) continue;
    const cached = current.find(
      (candidate) =>
        !candidate.runtimeBacked &&
        candidate.id !== runtime.id &&
        candidate.sessionFile === runtime.sessionFile,
    );
    if (cached !== undefined) {
      migrations.push({
        fromSessionId: cached.id,
        toSessionId: runtime.id,
        sessionFile: runtime.sessionFile,
      });
    }
  }
  return migrations;
}

function migrateComposerDraftIdentities(
  drafts: ComposerDraftsBySession,
  migrations: readonly SessionIdentityMigration[],
): ComposerDraftsBySession {
  return migrations.reduce((current, migration) => {
    const moved = moveComposerDraft(
      current,
      migration.fromSessionId,
      migration.toSessionId,
    );
    if (migration.attachmentsTransferred !== false) return moved;
    const destination = moved[migration.toSessionId];
    return destination === undefined
      ? moved
      : {
          ...moved,
          [migration.toSessionId]: {
            ...destination,
            // Text remains owned by the stable file identity, while failed
            // token authority is represented only by the reselection marker.
            attachments: [],
          },
        };
  }, drafts);
}

/** Replace an empty workspace draft without evicting a draft the user typed in. */
function replaceWorkspaceDraft(
  sessions: SessionViewModel[],
  replacement: SessionViewModel,
  workspaceId: string,
  composerDrafts: ComposerDraftsBySession,
): SessionViewModel[] {
  return mergeSessions(
    [replacement],
    sessions.filter(
      (session) =>
        session.draftSession !== true ||
        hasComposerDraft(composerDrafts, session.id) ||
        session.workspaceId !== workspaceId,
    ),
  );
}

function mergeSessions(
  primary: SessionViewModel[],
  secondary: SessionViewModel[],
): SessionViewModel[] {
  const merged: SessionViewModel[] = [];
  for (const session of [...primary, ...secondary]) {
    const duplicateIndex = merged.findIndex(
      (existing) =>
        existing.id === session.id ||
        (existing.sessionFile !== undefined &&
          existing.sessionFile === session.sessionFile),
    );
    if (duplicateIndex === -1) {
      merged.push(session);
    } else if (
      session.runtimeBacked &&
      !merged[duplicateIndex]!.runtimeBacked
    ) {
      // File identity de-duplication must never allow a composer-retained
      // cache row to suppress main's attached runtime id and transcript.
      merged[duplicateIndex] = session;
    }
  }
  return merged;
}

/** Replace only stale saved rows in one workspace; never evict hidden work. */
function replaceWorkspaceSavedRows(
  sessions: SessionViewModel[],
  workspaceId: string,
  savedRows: SessionViewModel[],
  composerDrafts: ComposerDraftsBySession,
): SessionViewModel[] {
  return mergeSessions(
    retainRuntimeTitlesFromSavedRows(
      sessions.filter(
        (session) =>
          session.runtimeBacked ||
          session.draftSession === true ||
          hasComposerDraft(composerDrafts, session.id) ||
          session.workspaceId !== workspaceId,
      ),
      savedRows,
    ),
    savedRows,
  );
}

/** Replace saved rows for every open workspace while retaining active work. */
function replaceWorkspaceTreeSavedRows(
  sessions: SessionViewModel[],
  workspaceIds: readonly string[],
  savedRows: SessionViewModel[],
  composerDrafts: ComposerDraftsBySession,
): SessionViewModel[] {
  const ids = new Set(workspaceIds);
  return mergeSessions(
    retainRuntimeTitlesFromSavedRows(
      sessions.filter(
        (session) =>
          session.runtimeBacked ||
          session.draftSession === true ||
          hasComposerDraft(composerDrafts, session.id) ||
          !ids.has(session.workspaceId),
      ),
      savedRows,
    ),
    savedRows,
  );
}

/** Saved Pi metadata is authoritative when an attached runtime shares its file. */
function retainRuntimeTitlesFromSavedRows(
  sessions: SessionViewModel[],
  savedRows: SessionViewModel[],
): SessionViewModel[] {
  const savedTitles = new Map(
    savedRows
      .filter((session) => session.sessionFile !== undefined)
      .map((session) => [session.sessionFile!, session.title]),
  );
  return sessions.map((session) => {
    const title =
      session.runtimeBacked && session.sessionFile !== undefined
        ? savedTitles.get(session.sessionFile)
        : undefined;
    return title === undefined || title === session.title
      ? session
      : { ...session, title };
  });
}

function initialWorkspaceDialogName(
  kind: Exclude<WorkspaceDialogState, undefined>["kind"],
  currentName: string,
): string {
  return kind === "create" ? "" : currentName;
}

function updateWorkspaceSessionLabels(
  sessions: SessionViewModel[],
  workspaceId: string,
  workspaceName: string,
): SessionViewModel[] {
  return sessions.map((session) =>
    session.workspaceId === workspaceId
      ? { ...session, project: workspaceName }
      : session,
  );
}

const NONTERMINAL_PRIVATE_TASK_LIFECYCLES = new Set<
  MultitaskTaskSummary["lifecycle"]
>(["queued", "starting", "running", "retrying", "waiting-parent"]);

function archiveWorkspaceBlockReason(
  sessions: SessionViewModel[],
  composerDrafts: ComposerDraftsBySession,
  workspaceId: string,
  openWorkspaceCount: number,
  pendingTaskSubmissions: PendingTaskSubmissionsBySession = {},
  multitask: Readonly<Record<string, MultitaskStateEvent>> = {},
): string | undefined {
  const parentSessionIds = new Set(
    sessions
      .filter((session) => session.workspaceId === workspaceId)
      .map((session) => session.id),
  );
  if (
    Object.entries(pendingTaskSubmissions).some(
      ([sessionId, submission]) =>
        submission !== undefined && parentSessionIds.has(sessionId),
    )
  ) {
    return "Wait for parallel task planning to finish before archiving this workspace.";
  }
  if (
    [...parentSessionIds].some((sessionId) =>
      multitask[sessionId]?.tasks.some((task) =>
        NONTERMINAL_PRIVATE_TASK_LIFECYCLES.has(task.lifecycle),
      ),
    )
  ) {
    return "Finish private parallel tasks before archiving this workspace.";
  }
  if (
    sessions.some(
      (session) =>
        session.workspaceId === workspaceId && isSessionBusy(session),
    )
  ) {
    return "Finish active sessions before archiving this workspace.";
  }
  if (
    sessions.some(
      (session) =>
        session.workspaceId === workspaceId &&
        hasComposerDraft(composerDrafts, session.id),
    )
  ) {
    return "Send or clear unsent composer text and attachments before archiving this workspace.";
  }
  if (openWorkspaceCount <= 1) {
    return "Create another workspace before archiving the last open workspace.";
  }
  return undefined;
}

async function settleSequentialSessionImports(
  sessionFiles: string[],
  importSession: (sessionFile: string) => Promise<unknown>,
): Promise<{ added: string[]; failed: string[] }> {
  const added: string[] = [];
  const failed: string[] = [];
  for (const sessionFile of sessionFiles) {
    try {
      await importSession(sessionFile);
      added.push(sessionFile);
    } catch {
      failed.push(sessionFile);
    }
  }
  return { added, failed };
}

async function runBusyDialogTransaction(
  gate: { current: boolean },
  setBusy: (busy: boolean) => void,
  transaction: () => Promise<void>,
): Promise<boolean> {
  if (gate.current) return false;
  gate.current = true;
  setBusy(true);
  try {
    await transaction();
    return true;
  } finally {
    gate.current = false;
    setBusy(false);
  }
}

function slashCommandFromWorkerCommand(
  command: ChatCommandSummary,
): SlashCommand {
  return {
    name: command.name,
    description:
      command.description ?? "Command returned by the active Pi worker.",
    source: command.source ?? "extension",
    ...(command.insertText !== undefined
      ? { insertText: command.insertText }
      : {}),
  };
}

function applyPiDefaultsToDraftSessions(
  sessions: SessionViewModel[],
  workspaceId: string,
  configuration: ChatListModelsResult,
): SessionViewModel[] {
  const modelLabel = configuration.activeModel
    ? modelLabelForChatModel(configuration.activeModel)
    : undefined;
  return sessions.map((session) =>
    session.workspaceId === workspaceId && session.draftSession === true
      ? {
          ...session,
          ...(session.modelLabel === undefined && modelLabel !== undefined
            ? { modelLabel }
            : {}),
          ...(session.thinkingLevel === undefined &&
          configuration.thinkingLevel !== undefined
            ? { thinkingLevel: configuration.thinkingLevel }
            : {}),
        }
      : session,
  );
}

function workflowModelChoicesFor(
  models: readonly ChatModelSummary[],
  fallbackThinkingLevels: readonly string[] = [],
): WorkflowModelChoice[] {
  if (models.length === 0) {
    return modelOptions.map((model) => ({
      provider: model.provider,
      id: model.id,
      label: model.displayName,
      ...(model.unavailableReason !== undefined
        ? { disabled: true, note: model.unavailableReason }
        : {}),
    }));
  }
  return models.map((model) => ({
    provider: model.provider ?? "",
    id: model.id,
    label: model.name ?? modelLabelForChatModel(model),
    thinkingChoices: workflowThinkingChoicesFor(
      thinkingLevelsForModel(model, [...fallbackThinkingLevels]),
    ),
  }));
}

function workflowThinkingChoicesFor(
  levels: readonly string[],
): WorkflowThinkingChoice[] {
  if (levels.length === 0) {
    return thinkingOptions.map((option) => ({
      id: option.id,
      label: option.label,
      ...(option.supported ? {} : { disabled: true }),
      ...(option.note !== undefined ? { note: option.note } : {}),
    }));
  }
  return levels.map((level) => ({
    id: level,
    label:
      thinkingOptions.find((option) => option.id === level)?.label ??
      level.slice(0, 1).toUpperCase() + level.slice(1),
  }));
}

function workspaceFromLegacyProject(project: ProjectRef): WorkspaceRef {
  return {
    id: project.id,
    name: project.displayName,
    defaultProjectId: project.id,
    defaultProject: project,
    lastOpenedAt: project.lastOpenedAt,
  };
}

function workspaceForId(
  workspaceId: string,
  currentWorkspace: WorkspaceRef,
  workspaces: readonly WorkspaceRef[],
): WorkspaceRef | undefined {
  return [currentWorkspace, ...workspaces].find(
    (workspace) => workspace.id === workspaceId,
  );
}

function defaultWorkspaceFor(
  workspaces: readonly WorkspaceRef[],
  currentWorkspace: WorkspaceRef,
): WorkspaceRef {
  return (
    [currentWorkspace, ...workspaces].find(
      (workspace) => workspace.isDefault === true,
    ) ?? currentWorkspace
  );
}

function newSessionWorkspaceOwnershipChoices(
  currentWorkspace: WorkspaceRef,
  workspaces: readonly WorkspaceRef[],
  archivedWorkspaces: readonly WorkspaceRef[] = [],
): WorkspaceRef[] {
  const archivedIds = new Set(
    archivedWorkspaces.map((workspace) => workspace.id),
  );
  return [currentWorkspace, ...workspaces].filter(
    (workspace, index, choices) =>
      workspace.id !== invalidDemoWorkspace.id &&
      !archivedIds.has(workspace.id) &&
      choices.findIndex((candidate) => candidate.id === workspace.id) === index,
  );
}

function rehomeDraftSession(
  session: SessionViewModel,
  workspace: WorkspaceRef,
): SessionViewModel {
  const {
    workingDirectory: _workingDirectory,
    projectId: _projectId,
    ...sessionWithoutWorkspaceContext
  } = session;
  const workingDirectory = defaultWorkingDirectory(workspace);
  const projectId = projectIdForWorkspace(workspace);
  return {
    ...sessionWithoutWorkspaceContext,
    workspaceId: workspace.id,
    project: workspace.name,
    projectPath: workingDirectory ?? "Managed context",
    ...(workingDirectory !== undefined ? { workingDirectory } : {}),
    ...(projectId !== undefined ? { projectId } : {}),
  };
}

function workspaceForSessionOwner(
  session: Pick<SessionViewModel, "workspaceId" | "project" | "projectId">,
  currentWorkspace: WorkspaceRef,
  workspaces: readonly WorkspaceRef[],
): WorkspaceRef {
  return (
    workspaceForId(session.workspaceId, currentWorkspace, workspaces) ?? {
      id: session.workspaceId,
      name: session.project,
      lastOpenedAt: Date.now(),
      ...(session.projectId !== undefined
        ? { defaultProjectId: session.projectId }
        : {}),
    }
  );
}

function agentWorkflowsForHome(
  definitions: readonly WorkflowDefinition[],
): WorkflowDefinition[] {
  return [...definitions];
}

function defaultWorkingDirectory(workspace: WorkspaceRef): string | undefined {
  const project = workspace.defaultProject;
  return project?.canonicalPath || project?.path;
}

/** Compatibility-only bridge while old preload builds expose Projects. */
function draftSessionForProject(
  project: ProjectRef,
  id: string,
  backendMode: "fake" | "real" = "real",
  configuration?: ChatListModelsResult,
): SessionViewModel {
  return draftSessionForWorkspace(
    workspaceFromLegacyProject(project),
    id,
    backendMode,
    configuration,
  );
}

function draftSessionForWorkspace(
  workspace: WorkspaceRef,
  id: string,
  backendMode: "fake" | "real" = "real",
  configuration?: ChatListModelsResult,
): SessionViewModel {
  const workingDirectory = defaultWorkingDirectory(workspace);
  const applicableConfiguration =
    backendMode === "real" ? configuration : undefined;
  return {
    ...(applicableConfiguration?.activeModel
      ? {
          modelLabel: modelLabelForChatModel(
            applicableConfiguration.activeModel,
          ),
        }
      : {}),
    ...(applicableConfiguration?.thinkingLevel !== undefined
      ? { thinkingLevel: applicableConfiguration.thinkingLevel }
      : {}),
    id,
    workspaceId: workspace.id,
    ...(workingDirectory !== undefined ? { workingDirectory } : {}),
    title: "Untitled new session",
    project: workspace.name,
    projectPath: workingDirectory ?? "Managed context",
    ...(workspace.defaultProjectId !== undefined
      ? { projectId: workspace.defaultProjectId }
      : {}),
    subtitle: "Idle · Pi starts when you send the first prompt",
    status: "idle",
    updatedAt: "Now",
    updatedAtMs: Date.now(),
    baseState: "idle",
    overlays: { ...emptyOverlays },
    runtimeBacked: false,
    resumeBacked: false,
    draftSession: true,
    backendMode,
    timeline: [],
  };
}

function sessionFromSummary(
  summary: ChatSessionSummary,
  workspaceId: string,
  projectId?: string,
): SessionViewModel {
  // `id` is often the canonical JSONL path. Pi's durable conversation id is
  // carried separately when available and must remain distinct from the file
  // identity used to resume the session.
  const durableSessionId = summary.sessionId ?? summary.id;
  return {
    id: summary.attachedRuntimeId ?? durableSessionId,
    workspaceId,
    sessionId: durableSessionId,
    ...(summary.cwd !== undefined ? { workingDirectory: summary.cwd } : {}),
    title: summary.title,
    ...(summary.titleOverride !== undefined
      ? { titleOverride: summary.titleOverride }
      : {}),
    project: summary.cwd?.split(/[\\/]/).pop() ?? "Pi project",
    projectPath: summary.cwd ?? "Unknown project",
    ...(projectId !== undefined ? { projectId } : {}),
    subtitle: summary.attachedRuntimeId
      ? "Idle · attached real Pi session"
      : "Saved · click to resume",
    status: "idle",
    updatedAt: formatSavedSessionRelativeTime(summary),
    updatedAtMs: summary.updatedAtMs,
    ...(summary.updatedAtIsEstimated === true
      ? { updatedAtIsEstimated: true }
      : {}),
    ...(summary.messageCountIsComplete === false
      ? { messageCountIsComplete: false }
      : {}),
    baseState: "idle",
    overlays: { ...emptyOverlays },
    runtimeBacked: summary.attachedRuntimeId !== undefined,
    resumeBacked: summary.attachedRuntimeId === undefined,
    backendMode: "real",
    sessionFile: summary.sessionFile,
    ...(summary.archivedAtMs !== undefined
      ? { archivedAtMs: summary.archivedAtMs }
      : {}),
    ...(summary.completedAtMs !== undefined
      ? { completedAtMs: summary.completedAtMs }
      : {}),
    timeline: summary.preview
      ? [
          {
            id: `preview-${summary.id}`,
            kind: "diagnostic",
            tone: "info",
            content: `Saved session preview: ${summary.preview}`,
            createdAt: formatRelativeTime(summary.updatedAtMs),
          },
        ]
      : [],
  };
}

function formatSavedSessionRelativeTime(summary: ChatSessionSummary): string {
  const qualifications = [
    ...(summary.updatedAtIsEstimated === true ? ["estimated time"] : []),
    ...(summary.messageCountIsComplete === false ? ["partial summary"] : []),
  ];
  const relative = formatRelativeTime(summary.updatedAtMs);
  return qualifications.length > 0
    ? `${relative} · ${qualifications.join(", ")}`
    : relative;
}

function savedSessionTimeDescription(session: SessionViewModel): string {
  const qualifications = [
    ...(session.updatedAtIsEstimated === true
      ? ["Estimated update time from the file modification time"]
      : []),
    ...(session.messageCountIsComplete === false
      ? ["Partial session summary; preview and message count may be incomplete"]
      : []),
  ];
  const timestamp = formatReadableTimestamp(session.updatedAtMs);
  return qualifications.length > 0
    ? `${qualifications.join(". ")}. ${timestamp}`
    : timestamp;
}

function isAttachedSessionSummary(session: SessionViewModel): boolean {
  return (
    session.runtimeBacked &&
    session.backendMode === "real" &&
    session.subtitle === "Idle · attached real Pi session"
  );
}

function workspaceIdFromSnapshot(snapshot: ChatSnapshot): string {
  const workspaceId = Reflect.get(snapshot, "workspaceId");
  if (typeof workspaceId === "string" && workspaceId.length > 0) {
    return workspaceId;
  }
  // Old main processes return only projectId. Treat it as a legacy workspace
  // mapping, never as a path-based membership predicate.
  return snapshot.projectId ?? "unassigned-workspace";
}

function upsertRuntimeSession(
  sessions: readonly SessionViewModel[],
  snapshot: ChatSnapshot,
): SessionViewModel[] {
  const session = sessionFromSnapshot(snapshot);
  return [
    ...sessions.filter((candidate) => candidate.id !== session.id),
    session,
  ];
}

function sessionFromSnapshot(snapshot: ChatSnapshot): SessionViewModel {
  const modelLabel = modelLabelFromState(snapshot.state);
  const { usageStats, usageByMessageId } = usageFromMessages(
    snapshot.messages,
    getContextWindowTokens(snapshot.state),
  );
  const isAgentActive = isSnapshotAgentActive(snapshot);
  const completedAtMs = isAgentActive
    ? undefined
    : completedAtFromSnapshotMessages(snapshot.messages);
  const authRecovery = authRecoveryFromSnapshotMessages(snapshot.messages);
  const authRequired = authRecovery.failure !== undefined;
  const pendingExtensionUiRequests = snapshot.pendingExtensionUiRequests ?? [];
  const waitingForExtensionUi = pendingExtensionUiRequests.length > 0;
  const timeline = timelineFromMessages(snapshot.messages);
  if (authRecovery.failure !== undefined) {
    timeline.push({
      id: `auth-diagnostic-${snapshot.runtimeId}`,
      kind: "diagnostic",
      tone: "error",
      content: authRecovery.failure.diagnostic,
      createdAt: formatTime(),
    });
  }

  const session: SessionViewModel = {
    id: snapshot.runtimeId,
    workspaceId: workspaceIdFromSnapshot(snapshot),
    ...(snapshot.state.cwd !== undefined
      ? { workingDirectory: snapshot.state.cwd }
      : {}),
    title: titleFromSnapshot(snapshot),
    project: snapshot.state.cwd?.split(/[\\/]/).pop() ?? "pi-deck",
    projectPath:
      snapshot.state.cwd ?? processCwdPlaceholder(snapshot.backendMode),
    subtitle: waitingForExtensionUi
      ? "Waiting · extension input required"
      : isAgentActive
        ? `Working · ${backendLabelFromMode(snapshot.backendMode)}`
        : authRequired
          ? "Error · OpenAI authentication verification pending"
          : `Idle · ${backendLabelFromMode(snapshot.backendMode)} ready`,
    status: waitingForExtensionUi
      ? "waiting"
      : isAgentActive
        ? "working"
        : authRequired
          ? "error"
          : "idle",
    updatedAt: "Now",
    updatedAtMs: Date.now(),
    baseState: waitingForExtensionUi
      ? "waitingForInput"
      : isAgentActive
        ? "working"
        : authRequired
          ? "error"
          : "idle",
    overlays: {
      ...emptyOverlays,
      streaming: isAgentActive,
      needsUserInput: waitingForExtensionUi,
    },
    ...(waitingForExtensionUi ? { pendingExtensionUiRequests } : {}),
    ...(isAgentActive
      ? {
          workingStartedAtMs: Date.now(),
          lastRuntimeEventLabel: "Pi reports active work",
        }
      : {}),
    runtimeBacked: true,
    resumeBacked: false,
    backendMode: snapshot.backendMode,
    ...(completedAtMs !== undefined ? { completedAtMs } : {}),
    ...(authRecovery.failure !== undefined
      ? {
          providerErrorObserved: true,
          failureKind: "auth-required" as const,
          lastError: authRecovery.failure.diagnostic,
        }
      : {}),
    ...(authRecovery.authenticated ? { authVerified: true } : {}),
    ...(snapshot.projectId !== undefined
      ? { projectId: snapshot.projectId }
      : snapshot.state.cwd
        ? { projectId: snapshot.state.cwd }
        : {}),
    timeline,
  };
  if (usageStats !== undefined) {
    session.usageStats = usageStats;
  }
  if (usageByMessageId !== undefined) {
    session.usageByMessageId = usageByMessageId;
  }
  if (typeof snapshot.state.sessionFile === "string") {
    session.sessionFile = snapshot.state.sessionFile;
  }
  if (typeof snapshot.state.sessionId === "string") {
    session.sessionId = snapshot.state.sessionId;
  }
  if (modelLabel.length > 0) {
    session.modelLabel = modelLabel;
  }
  if (snapshot.state.thinkingLevel !== undefined) {
    session.thinkingLevel = snapshot.state.thinkingLevel;
  }
  return session;
}

function authRecoveryFromSnapshotMessages(messages: readonly ChatMessage[]): {
  failure?: { diagnostic: string };
  authenticated: boolean;
} {
  // A worker spawn/get_state proves only transport availability. Walk backward
  // through terminal assistant turns: an explicit successful completion is the
  // only durable proof that repaired credentials actually worked.
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message?.role !== "assistant") continue;
    const record = message as Record<string, unknown>;
    if (isErrorAssistantMessage(record)) {
      if (
        classifyOpenAiCodexAuthFailure({
          type: "agent_end",
          messages: [record],
        }) === "auth-required"
      ) {
        return {
          failure: {
            diagnostic:
              getAssistantMessageErrorMessage(record) ?? "Pi agent failed.",
          },
          authenticated: false,
        };
      }
      // A later non-auth failure did not authenticate the model. Continue so
      // an unresolved earlier auth failure remains visible until success.
      continue;
    }
    if (isSuccessfulOpenAiCodexTerminalCompletion(record)) {
      return { authenticated: true };
    }
  }
  return { authenticated: false };
}

function isSnapshotAgentActive(snapshot: ChatSnapshot): boolean {
  const stateRecord = snapshot.state as Record<string, unknown>;
  return Boolean(
    snapshot.state.isAgentActive ??
    (typeof stateRecord.isStreaming === "boolean"
      ? stateRecord.isStreaming
      : undefined),
  );
}

function titleFromSnapshot(snapshot: ChatSnapshot): string {
  const stateRecord = snapshot.state as Record<string, unknown>;
  // Pi RPC exposes a user-assigned display name as sessionName, rather than
  // the older title/name aliases used by some fixtures.
  const stateTitle = [
    stateRecord.sessionName,
    stateRecord.title,
    stateRecord.name,
  ].find(
    (value): value is string =>
      typeof value === "string" && value.trim().length > 0,
  );
  if (
    stateTitle !== undefined &&
    !isPlaceholderSessionTitle(stateTitle) &&
    !isNoisyBackendTitle(stateTitle)
  ) {
    return summarizeTitle(stateTitle, 64);
  }

  const firstUserPrompt = snapshot.messages
    .filter((message) => message.role === "user")
    .map((message) => extractTextContent(message.content))
    .find((content) => content?.trim());
  if (firstUserPrompt !== undefined) {
    return summarizeTitle(firstUserPrompt, 64);
  }

  return snapshot.backendMode === "real" ? "New chat" : "Local demo chat";
}

function isPlaceholderSessionTitle(title: string): boolean {
  const normalized = title.trim().toLowerCase();
  return (
    normalized === "new chat" ||
    normalized === "untitled new session" ||
    normalized === "local demo chat" ||
    isNoisyBackendTitle(title)
  );
}

function isNoisyBackendTitle(title: string): boolean {
  const normalized = title.trim().toLowerCase();
  return (
    normalized === "backend real pi rpc session" ||
    normalized === "local demo backend session"
  );
}

function summarizeTitle(value: string, maxLength: number): string {
  const singleLine = value.replace(/\s+/g, " ").trim();
  if (singleLine.length <= maxLength) {
    return singleLine;
  }
  return `${singleLine.slice(0, maxLength - 1)}…`;
}

function completedAtFromSnapshotMessages(
  messages: readonly ChatMessage[],
): number | undefined {
  const latestMessage = [...messages]
    .reverse()
    .find((message) => ["user", "assistant"].includes(message.role));
  if (latestMessage?.role !== "assistant") {
    return undefined;
  }
  const content = extractTextContent(latestMessage.content);
  if (
    content === undefined ||
    content.trim().length === 0 ||
    isAssistantFailureMessage(latestMessage)
  ) {
    return undefined;
  }
  return typeof latestMessage.createdAt === "number" &&
    Number.isFinite(latestMessage.createdAt)
    ? latestMessage.createdAt
    : undefined;
}

function isAssistantFailureMessage(message: ChatMessage): boolean {
  const record = message as Record<string, unknown>;
  return (
    record.status === "error" ||
    record.stopReason === "error" ||
    record.reason === "error" ||
    typeof record.errorMessage === "string" ||
    record.error !== undefined
  );
}

function timelineToolStatus(streaming: boolean): "running" | "success" {
  return streaming ? "running" : "success";
}

function toolTimelineItemFromContent(options: {
  id: string;
  content: string;
  createdAt: string;
  status: "running" | "success" | "error" | "collapsed";
  role?: string | undefined;
}): Extract<TimelineItem, { kind: "tool" }> | undefined {
  const toolPayload = parseToolPayload(options.content);
  const isToolRole =
    options.role === "tool" ||
    options.role === "toolResult" ||
    options.role === "tool_use" ||
    options.role === "tool_result";

  if (toolPayload === undefined && !isToolRole) {
    return undefined;
  }

  return {
    id: options.id,
    kind: "tool",
    title: toolPayload?.title ?? "Tool output",
    status: options.status,
    summary: toolPayload?.summary ?? summarizeToolDetails(options.content, 180),
    details: toolPayload?.details ?? options.content,
    ...(toolPayload?.detailSections !== undefined
      ? { detailSections: toolPayload.detailSections }
      : {}),
    createdAt: options.createdAt,
  };
}

function parseToolPayload(content: string):
  | {
      title: string;
      summary: string;
      details: string;
      detailSections?: ToolDetailSection[];
    }
  | undefined {
  const trimmed = content.trim();
  if (!trimmed.startsWith("{") || !trimmed.endsWith("}")) {
    return undefined;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return undefined;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return undefined;
  }

  const record = parsed as Record<string, unknown>;
  const details = JSON.stringify(record, null, 2);
  if (typeof record.command === "string") {
    const detailSections = toolDetailSectionsFromRuntimeEvent(
      {
        type: "tool_payload",
        runtimeId: "tool-payload",
        ...record,
      } as ChatRuntimeEvent,
      "Command",
      record,
    );
    return {
      title: "Command",
      summary: record.command,
      details,
      ...(detailSections.length > 0 ? { detailSections } : {}),
    };
  }
  if (typeof record.path === "string") {
    const limit =
      typeof record.limit === "number" ? ` · ${record.limit} lines` : "";
    return {
      title: "Read file",
      summary: `${record.path}${limit}`,
      details,
    };
  }
  if (Array.isArray(record.edits) || record.oldText !== undefined) {
    return {
      title: "Edit file",
      summary:
        typeof record.path === "string"
          ? record.path
          : "Patch details available when expanded",
      details,
    };
  }
  if (typeof record.tool === "string" || typeof record.name === "string") {
    const toolName = String(record.tool ?? record.name);
    return {
      title: toolName,
      summary: toolName,
      details,
    };
  }
  return undefined;
}

function summarizeToolDetails(content: string, maxLength: number): string {
  const singleLine = content.replace(/\s+/g, " ").trim();
  if (singleLine.length <= maxLength) {
    return singleLine || "Tool output";
  }
  return `${singleLine.slice(0, maxLength - 1)}…`;
}

function safeToolDetails(content: string): string {
  const maxLength = 20_000;
  if (content.length <= maxLength) {
    return content;
  }
  return `${content.slice(0, maxLength)}\n\n… Tool output truncated in Pi Deck after ${formatInteger(maxLength)} characters.`;
}

function formatToolStatus(
  status: Extract<TimelineItem, { kind: "tool" }>["status"],
): string {
  switch (status) {
    case "running":
      return "running";
    case "success":
      return "success";
    case "error":
      return "error";
    default:
      return "collapsed";
  }
}

function timelineAttachmentsFromMessage(
  message: ChatMessage,
  messageId: string,
): TimelineAttachment[] | undefined {
  const imageAttachments = Array.isArray(message.imageAttachments)
    ? message.imageAttachments
    : [];
  const timelineAttachments = imageAttachments.map((attachment, index) => ({
    id: attachment.id ?? `${messageId}-image-${index}`,
    fileName: attachment.fileName ?? `Image ${index + 1}`,
    kind: "image" as const,
    sendMode: "imageInput" as const,
    mimeType: attachment.mimeType,
    previewDataUrl: `data:${attachment.mimeType};base64,${attachment.dataBase64}`,
  }));
  return timelineAttachments.length > 0 ? timelineAttachments : undefined;
}

function timelineAttachmentsFromDrafts(
  attachments: AttachmentDraft[],
): TimelineAttachment[] | undefined {
  const timelineAttachments = attachments
    .filter((attachment) => attachment.status === "ready")
    .map(
      (attachment): TimelineAttachment => ({
        id: attachment.id,
        fileName: attachment.fileName,
        kind: attachment.kind,
        sendMode: attachment.sendMode,
        ...(attachment.mimeType ? { mimeType: attachment.mimeType } : {}),
        ...(attachment.previewDataUrl
          ? { previewDataUrl: attachment.previewDataUrl }
          : {}),
      }),
    );
  return timelineAttachments.length > 0 ? timelineAttachments : undefined;
}

function shouldRefreshInterventionTranscript(
  sessions: readonly SessionViewModel[],
  runtimeId: string,
): boolean {
  return Boolean(
    sessions
      .find((session) => session.id === runtimeId)
      ?.timeline.some(
        (item) =>
          item.kind === "intervention" &&
          item.status !== "consumed" &&
          item.status !== "failed",
      ),
  );
}

function normalizedSnapshotMessageId(
  message: ChatMessage,
  index: number,
): string {
  // Production get_messages user rows commonly omit an id. Their history
  // position is stable because Pi returns the append-only transcript in order,
  // so this fallback remains identical across terminal refreshes.
  return message.id?.trim() || `snapshot-message-${index}`;
}

function timelineFromMessages(messages: ChatMessage[]): TimelineItem[] {
  const subagentArgs = subagentArgsFromSnapshotMessages(messages);
  const timeline = messages.flatMap((message, index): TimelineItem[] => {
    // Real Pi persists and returns content parts (for example,
    // [{ type: "text", text: "..." }]) rather than a plain string. Snapshots
    // can reach the renderer before IPC normalization, so hydrate both forms.
    const content = stripInternalSynthesisDeliveryMarker(
      extractTextContent(message.content) ?? "",
    );
    const timestamp =
      typeof message.createdAt === "number"
        ? message.createdAt
        : typeof message.timestamp === "number"
          ? message.timestamp
          : undefined;
    const createdAt = formatMessageTime(timestamp);
    const id = normalizedSnapshotMessageId(message, index);

    if (message.role === "user") {
      const attachments = timelineAttachmentsFromMessage(message, id);
      return [
        {
          id,
          kind: "user",
          content,
          createdAt,
          ...(attachments ? { attachments } : {}),
        },
      ];
    }

    const messageRecord = message as Record<string, unknown>;
    const toolCallId =
      typeof messageRecord.toolCallId === "string"
        ? messageRecord.toolCallId
        : id;
    const persistedToolName =
      typeof messageRecord.toolName === "string"
        ? messageRecord.toolName
        : undefined;
    if (
      (message.role === "tool" || message.role === "toolResult") &&
      persistedToolName !== undefined
    ) {
      const persistedTool = toolTimelineItemFromRuntimeEvent(
        {
          type: "tool_execution_end",
          runtimeId: "snapshot",
          toolCallId,
          toolName: persistedToolName,
          ...(subagentArgs[toolCallId] === undefined
            ? {}
            : { args: subagentArgs[toolCallId] }),
          result: {
            content,
            ...(messageRecord.details === undefined
              ? {}
              : { details: messageRecord.details }),
          },
          isError: messageRecord.isError === true,
        } as ChatRuntimeEvent,
        messageRecord.isError === true ? "error" : "collapsed",
      );
      if (persistedTool !== undefined) {
        return [{ ...persistedTool, createdAt }];
      }
    }

    const toolItem = toolTimelineItemFromContent({
      id,
      content,
      createdAt,
      status: "collapsed",
      role: message.role,
    });
    if (toolItem !== undefined) {
      return [toolItem];
    }

    if (message.role === "assistant") {
      return content.trim().length > 0
        ? [
            {
              id,
              kind: "assistant",
              content,
              createdAt,
              ...(message.id?.trim()
                ? { sourceMessageId: message.id.trim() }
                : {}),
            },
          ]
        : [];
    }

    if (message.role === "system" && content.length > 0) {
      return [
        {
          id,
          kind: "diagnostic",
          tone: "info",
          content,
          createdAt,
        },
      ];
    }

    return [];
  });

  return timeline;
}

function subagentArgsFromSnapshotMessages(
  messages: readonly ChatMessage[],
): Record<string, Record<string, unknown> | undefined> {
  const argsByToolCallId: Record<string, Record<string, unknown> | undefined> =
    {};
  for (const message of messages) {
    if (message.role !== "assistant") continue;
    const messageRecord = message as Record<string, unknown>;
    const normalizedToolCalls = Array.isArray(messageRecord.toolCalls)
      ? messageRecord.toolCalls
      : [];
    const rawContent = messageRecord.content;
    const rawToolCalls = Array.isArray(rawContent)
      ? rawContent.filter(
          (value) =>
            getStringFromRecord(recordFromUnknown(value), "type") ===
            "toolCall",
        )
      : [];
    // Raw structured content is a pre-normalization fallback. When both are
    // present, the bounded schema projection is authoritative.
    for (const value of [...rawToolCalls, ...normalizedToolCalls]) {
      const part = recordFromUnknown(value);
      if (getStringFromRecord(part, "name") !== "subagent") continue;
      const toolCallId = getStringFromRecord(part, "id");
      const args = getRecordFromRecord(part, "arguments");
      if (toolCallId !== undefined && args !== undefined) {
        argsByToolCallId[toolCallId] = args;
      }
    }
  }
  return argsByToolCallId;
}

/**
 * A workspace-owned catalog is the only evidence used for an unsent draft.
 * An absent or empty target catalog is incomplete, while a catalog that omits
 * an explicit model is conclusive enough to keep image input fail-closed.
 */
function isCurrentWorkspaceModelConfigurationRequest(
  requests: ReadonlyMap<string, number>,
  workspaceId: string,
  request: number,
): boolean {
  return requests.get(workspaceId) === request;
}

interface WorkspaceModelDiscovery {
  request: number;
  completion: Promise<void>;
}

async function waitForLatestWorkspaceModelDiscovery(
  initial: WorkspaceModelDiscovery,
  latest: () => WorkspaceModelDiscovery | undefined,
  readConfiguration: () => ChatListModelsResult | undefined,
  isActive: () => boolean,
): Promise<ChatListModelsResult | undefined> {
  let discovery = initial;
  while (isActive()) {
    await discovery.completion;
    if (!isActive()) return undefined;
    const next = latest();
    if (next === undefined || next === discovery) return readConfiguration();
    // Join an already-issued newer request; never retry the failed probe or
    // validate against a cache cleared by that request while it is pending.
    discovery = next;
  }
  return undefined;
}

function draftStartAttemptIsCurrent(state: {
  disposed: boolean;
  attempt: string;
  currentAttempt: string | undefined;
  workspaceId: string | undefined;
  currentDraft:
    | Pick<SessionViewModel, "draftSession" | "runtimeBacked" | "workspaceId">
    | undefined;
  attachmentOwnerId: string | undefined;
  currentAttachmentOwnerId: string | undefined;
}): boolean {
  return (
    !state.disposed &&
    state.currentAttempt === state.attempt &&
    state.currentDraft?.draftSession === true &&
    !state.currentDraft.runtimeBacked &&
    state.currentDraft.workspaceId === state.workspaceId &&
    state.currentAttachmentOwnerId === state.attachmentOwnerId
  );
}

async function recoverDraftStartFailure(
  cleanup: () => Promise<void>,
  isCurrent: () => boolean,
  restore: () => void,
): Promise<void> {
  await cleanup();
  if (isCurrent()) restore();
}

function draftModelConfigurationNeedsDiscovery(
  session: SessionViewModel,
  configurations: WorkspaceDraftDefaults,
): boolean {
  const configuration = draftDefaultsForWorkspace(
    configurations,
    session.workspaceId,
  );
  if (configuration === undefined) return true;
  if (session.modelLabel === undefined) {
    return (
      configuration.activeModel === undefined ||
      (configuration.models.length === 0 &&
        configuration.activeModel.input === undefined)
    );
  }
  return (
    configuration.models.length === 0 &&
    (configuration.activeModel === undefined ||
      !modelMatchesSessionIdentity(session, configuration.activeModel) ||
      configuration.activeModel.input === undefined)
  );
}

function selectedSessionSupportsImages(
  session: SessionViewModel,
  realModels: ChatModelSummary[],
  selectedModel: ModelOption | undefined,
  configurations: WorkspaceDraftDefaults,
  capabilities: RuntimeCapabilitiesById,
): boolean {
  if (session.backendMode !== "real") {
    return Boolean(selectedModel?.supportsImages);
  }
  return realModelSupportsImages(
    findComposerActiveRealModel(
      session,
      realModels,
      configurations,
      capabilities,
    ),
  );
}

function modelMatchesSessionIdentity(
  session: SessionViewModel,
  model: ChatModelSummary,
): boolean {
  const normalizedLabel = session.modelLabel?.replace(/\s+\/\s+/, "/");
  if (!normalizedLabel) return false;
  const providerModel = `${model.provider ?? ""}/${model.id}`;
  return providerModel === normalizedLabel || model.id === normalizedLabel;
}

function findActiveRealModel(
  session: SessionViewModel,
  realModels: ChatModelSummary[],
): ChatModelSummary | undefined {
  return realModels.find((model) =>
    modelMatchesSessionIdentity(session, model),
  );
}

/**
 * An authoritative active model can identify the selected model when discovery
 * returned no matching inventory entry. Keep it out of the catalog; prefer
 * matching runtime state, then the default owned by this session's workspace.
 */
function findComposerActiveRealModel(
  session: SessionViewModel,
  realModels: ChatModelSummary[],
  configurations: WorkspaceDraftDefaults,
  capabilities: RuntimeCapabilitiesById = {},
): ChatModelSummary | undefined {
  const runtime = runtimeCapabilitiesFor(capabilities, session.id);
  const runtimeInventoryModel = findActiveRealModel(
    session,
    runtime?.models ?? [],
  );
  if (runtimeInventoryModel !== undefined) return runtimeInventoryModel;
  const runtimeModel = runtime?.activeModel;
  if (
    runtimeModel !== undefined &&
    modelMatchesSessionIdentity(session, runtimeModel)
  ) {
    return runtimeModel;
  }
  // realModels can be a workspace fallback when runtime inventory is empty.
  // Never let that less-specific catalog shadow matching runtime state.
  const discovered = findActiveRealModel(session, realModels);
  if (discovered !== undefined) return discovered;
  const configured = draftDefaultsForWorkspace(
    configurations,
    session.workspaceId,
  )?.activeModel;
  return configured !== undefined &&
    modelMatchesSessionIdentity(session, configured)
    ? configured
    : undefined;
}

function realModelSupportsImages(model: ChatModelSummary | undefined): boolean {
  return model?.input?.some((value) => /image/i.test(value)) ?? false;
}

function backendLabel(session: SessionViewModel): string {
  return backendLabelFromMode(session.backendMode ?? "fake");
}

function backendLabelFromMode(mode: "fake" | "real"): string {
  return mode === "real" ? "Pi RPC backend" : "local demo backend";
}

function appendDiagnostic(
  session: SessionViewModel,
  diagnostic: { tone: "info" | "error"; content: string },
): SessionViewModel {
  return {
    ...session,
    status: diagnostic.tone === "error" ? "error" : session.status,
    baseState: diagnostic.tone === "error" ? "error" : session.baseState,
    ...(diagnostic.tone === "error" ? { lastError: diagnostic.content } : {}),
    updatedAt: "Now",
    updatedAtMs: Date.now(),
    timeline: [
      ...session.timeline,
      {
        id: createId("diagnostic"),
        kind: "diagnostic",
        tone: diagnostic.tone,
        content: diagnostic.content,
        createdAt: formatTime(),
      },
    ],
  };
}

function appendNonfatalDiagnostic(
  session: SessionViewModel,
  diagnostic: { tone: "info" | "error"; content: string },
): SessionViewModel {
  return {
    ...session,
    updatedAt: "Now",
    updatedAtMs: Date.now(),
    timeline: [
      ...session.timeline,
      {
        id: createId("diagnostic"),
        kind: "diagnostic",
        tone: diagnostic.tone,
        content: diagnostic.content,
        createdAt: formatTime(),
      },
    ],
  };
}

interface FailedParentPromptSubmissionSettlementOptions {
  promptDeliveryUnconfirmed: boolean;
  submissionSession: ComposerDraftSessionIdentitySource | undefined;
  composerDraftPersistence: Pick<
    ComposerDraftPersistence,
    "reconcilePendingSubmission" | "finishSubmission"
  >;
  restoreRejectedComposerDraft: () => boolean;
  onRejectedDraftNotRestored: () => void;
  reportComposerDraftPersistenceResult: (
    result: ComposerDraftPersistenceResult,
  ) => void;
  publishPendingComposerRecovery: (
    session: ComposerDraftSessionIdentitySource,
  ) => void;
}

function settleFailedParentPromptSubmission(
  options: FailedParentPromptSubmissionSettlementOptions,
): boolean {
  let submittedDraftWasRestored = false;
  if (!options.promptDeliveryUnconfirmed) {
    submittedDraftWasRestored = options.restoreRejectedComposerDraft();
    if (!submittedDraftWasRestored) {
      options.onRejectedDraftNotRestored();
    }
  }
  if (options.submissionSession !== undefined) {
    options.reportComposerDraftPersistenceResult(
      options.promptDeliveryUnconfirmed
        ? options.composerDraftPersistence.reconcilePendingSubmission(
            options.submissionSession,
            "unknown",
          )
        : options.composerDraftPersistence.finishSubmission(
            options.submissionSession,
            "rejected",
            submittedDraftWasRestored,
          ),
    );
    options.publishPendingComposerRecovery(options.submissionSession);
  }
  return submittedDraftWasRestored;
}

function isPromptDeliveryUnconfirmedError(error: unknown): boolean {
  // Preload errors cross Electron's isolated-world boundary, so their Error
  // prototype is not guaranteed to be this renderer's Error.prototype. The
  // explicit status is schema-validated at IPC boundaries; retain it without
  // relying on cross-realm instanceof identity.
  return (
    typeof error === "object" &&
    error !== null &&
    (error as { deliveryStatus?: unknown }).deliveryStatus === "unknown"
  );
}

function promptDeliveryUnconfirmedDiagnostic(message: string): string {
  return `Prompt delivery unconfirmed: Pi may have received this prompt before confirmation failed. Check session history before recovering or retrying; retrying may duplicate work. Details: ${message}`;
}

function markPromptDeliveryUnconfirmed(
  session: SessionViewModel,
  message: string,
): SessionViewModel {
  const currentLifecycle = resolveSessionLifecycle(session);
  const diagnostic = promptDeliveryUnconfirmedDiagnostic(message);
  if (currentLifecycle.phase === "terminal") {
    return appendNonfatalDiagnostic(session, {
      tone: "error",
      content: diagnostic,
    });
  }
  if (hasPromptRuntimeProgressEvidence(session, currentLifecycle)) {
    return appendNonfatalDiagnostic(
      {
        ...session,
        lastError: diagnostic,
      },
      { tone: "error", content: diagnostic },
    );
  }
  return appendNonfatalDiagnostic(
    {
      ...session,
      lifecycle: inactiveSessionLifecycle,
      status: "idle",
      baseState: "idle",
      awaitingAgentEnd: false,
      providerErrorObserved: false,
      overlays: {
        ...session.overlays,
        streaming: false,
        toolRunning: false,
        compacting: false,
        retrying: false,
      },
      subtitle: "Delivery unconfirmed · Pi may have received the prompt",
      lastError: diagnostic,
      workingStartedAtMs: undefined,
      lastRuntimeEventLabel:
        "Prompt delivery unconfirmed; recover or discard before retrying",
      updatedAt: "Now",
      updatedAtMs: Date.now(),
    },
    { tone: "error", content: diagnostic },
  );
}

function hasPromptRuntimeProgressEvidence(
  session: SessionViewModel,
  lifecycle: ReturnType<typeof resolveSessionLifecycle>,
): boolean {
  return (
    lifecycle.phase === "aborting" ||
    session.awaitingAgentEnd === true ||
    session.status === "working" ||
    session.status === "aborting" ||
    session.baseState === "working" ||
    session.overlays.streaming ||
    session.overlays.toolRunning ||
    session.overlays.compacting ||
    session.overlays.retrying ||
    session.overlays.needsUserInput ||
    hasActiveTimelineOutput(session.timeline)
  );
}

function markPromptDeliveryFailed(
  session: SessionViewModel,
  message: string,
): SessionViewModel {
  const currentLifecycle = resolveSessionLifecycle(session);
  // A command response can theoretically arrive after runtime events. Never
  // rewrite an already-terminal turn; retain the transport diagnostic only.
  if (currentLifecycle.phase === "terminal") {
    return appendNonfatalDiagnostic(session, {
      tone: "error",
      content: `Prompt failed after the turn settled: ${message}`,
    });
  }
  const lifecycle = settleLifecycle(currentLifecycle, "failed", Date.now());
  return appendNonfatalDiagnostic(
    {
      ...session,
      lifecycle,
      status: "error",
      baseState: "error",
      completedAtMs: undefined,
      awaitingAgentEnd: false,
      providerErrorObserved: false,
      overlays: {
        ...session.overlays,
        streaming: false,
        toolRunning: false,
        compacting: false,
        retrying: false,
      },
      subtitle: "Error · prompt was not accepted by Pi",
      workingStartedAtMs: undefined,
      lastError: message,
      lastRuntimeEventLabel: "Pi rejected the prompt before starting the turn",
    },
    { tone: "error", content: `Prompt failed: ${message}` },
  );
}

function appendRuntimeErrorDiagnostic(
  session: SessionViewModel,
  content: string,
): SessionViewModel {
  const mostRecentTimelineItem = session.timeline[session.timeline.length - 1];
  if (
    mostRecentTimelineItem?.kind === "diagnostic" &&
    mostRecentTimelineItem.tone === "error" &&
    mostRecentTimelineItem.content === content
  ) {
    return { ...session, lastError: content };
  }

  // Callers have already reduced the runtime event's state. Unlike a local UI
  // failure, recording its diagnostic must not reclassify a still-actionable
  // extension request from waiting back to error.
  return {
    ...session,
    lastError: content,
    updatedAt: "Now",
    updatedAtMs: Date.now(),
    timeline: [
      ...session.timeline,
      {
        id: createId("diagnostic"),
        kind: "diagnostic",
        tone: "error",
        content,
        createdAt: formatTime(),
      },
    ],
  };
}

function SessionSidebar(props: {
  sessions: SessionViewModel[];
  selectedSessionId: string;
  realMode: boolean;
  currentWorkspace: WorkspaceRef;
  workspaces: WorkspaceRef[];
  archivedWorkspaces: WorkspaceRef[];
  archivedSessions: SessionViewModel[];
  showArchived: boolean;
  composerDrafts: ComposerDraftsBySession;
  primaryView: PrimaryView;
  activityTotalCount: number;
  onSelect(
    session: Pick<SessionViewModel, "id" | "workspaceId" | "sessionFile">,
  ): void;
  onOpenActivity(): void;
  onOpenSavedAnswers(): void;
  onOpenWorkflows(): void;
  onOpenWorkspaceActivity(workspaceId: string): void;
  onSelectWorkspace(workspace: WorkspaceRef): void;
  onRenameWorkspace(workspace: WorkspaceRef): void;
  onArchiveWorkspace(workspace: WorkspaceRef): void;
  onRestoreWorkspace(workspace: WorkspaceRef): void;
  onRestoreSession(session: SessionViewModel): void;
  onArchiveSession(sessionId: string): void;
  onToggleArchived(): void;
  onHideSidebar(): void;
  onNewSession(): void;
  onNewWorkspace(): void;
  onForkSession(sessionId: string): void;
  onDeleteSession(sessionId: string): void;
  onMoveSession(sessionId: string): void;
  onRenameSession(sessionId: string): void;
  onRemoveSession(sessionId: string): void;
  onOpenUnassigned(): void;
  onDeleteAllSessions(): void;
  onRefresh(): Promise<void>;
}): ReactElement {
  const [sessionFilter, setSessionFilter] = useState("");
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [expandedWorkspaceIds, setExpandedWorkspaceIds] = useState<Set<string>>(
    () => new Set([props.currentWorkspace.id]),
  );
  const availableWorkspaces = props.workspaces.filter(
    (workspace) => workspace.id !== invalidDemoWorkspace.id,
  );
  const activeWorkspaces =
    availableWorkspaces.length > 0
      ? availableWorkspaces
      : [props.currentWorkspace];
  const visibleWorkspaces =
    workspaceRowsForProgressiveDisclosure(activeWorkspaces);
  const workspaceIds = new Set(
    activeWorkspaces.map((workspace) => workspace.id),
  );
  const selectedWorkspaceId =
    props.primaryView.kind === "work" &&
    props.primaryView.scope.type === "workspace"
      ? props.primaryView.scope.workspaceId
      : undefined;

  useEffect(() => {
    setExpandedWorkspaceIds((current) => {
      const next = new Set(current);
      next.add(props.currentWorkspace.id);
      return next;
    });
  }, [props.currentWorkspace.id]);

  const normalizedFilter = sessionFilter.trim().toLocaleLowerCase();

  function sessionsForWorkspace(workspace: WorkspaceRef): SessionViewModel[] {
    const workspaceSessions = props.sessions.filter(
      (session) =>
        sessionBelongsToProject(session, workspace.id) &&
        shouldShowSessionInSidebar(
          session,
          hasComposerDraft(props.composerDrafts, session.id),
        ),
    );
    if (!props.realMode) return workspaceSessions;
    const inbox = buildRealSessionInbox(workspaceSessions, normalizedFilter);
    return [
      ...inbox.needsInput,
      ...inbox.errors,
      ...inbox.working,
      ...inbox.queued,
      ...inbox.attached,
      ...inbox.idleSaved,
    ];
  }

  const activeWork = props.realMode
    ? props.sessions.filter(
        (session) =>
          !workspaceIds.has(session.workspaceId) &&
          isBackgroundActiveWork(session),
      )
    : [];
  const allRealSessions = activeWorkspaces.flatMap(sessionsForWorkspace);
  const allRealInbox = props.realMode
    ? buildRealSessionInbox(allRealSessions, "")
    : undefined;

  async function handleRefresh(): Promise<void> {
    setIsRefreshing(true);
    try {
      await props.onRefresh();
    } finally {
      setIsRefreshing(false);
    }
  }

  function toggleWorkspace(workspace: WorkspaceRef): void {
    setExpandedWorkspaceIds((current) => {
      const next = new Set(current);
      if (next.has(workspace.id)) next.delete(workspace.id);
      else next.add(workspace.id);
      return next;
    });
  }

  function selectWorkspace(workspace: WorkspaceRef): void {
    setExpandedWorkspaceIds((current) => {
      const next = new Set(current);
      next.add(workspace.id);
      return next;
    });
    props.onSelectWorkspace(workspace);
  }

  function renderSession(session: SessionViewModel): ReactElement {
    const canDelete = isSessionDeletable(session, props.realMode);
    const forkEligibility = forkSessionEligibility(
      session,
      props.realMode,
      hasComposerDraft(props.composerDrafts, session.id),
    );
    const canRename = canRenameSavedSession(session, props.realMode);
    const canManageMembership =
      props.realMode &&
      canDelete &&
      !isSessionBusy(session) &&
      !hasComposerDraft(props.composerDrafts, session.id);
    const membershipDisabledMessage = isSessionBusy(session)
      ? "Finish the active turn before changing this session's workspace membership."
      : hasComposerDraft(props.composerDrafts, session.id)
        ? "Send or clear unsent composer text and attachments before changing this session."
        : "Only saved sessions can be moved, archived, or removed from a workspace.";
    return (
      <div className="session-item-wrap" key={session.id}>
        <Button
          className={`session-item ${session.id === props.selectedSessionId ? "active" : ""}`}
          aria-label={`Session: ${session.title}`}
          aria-description={savedSessionTimeDescription(session)}
          onClick={() => props.onSelect(session)}
        >
          <StateIndicator session={session} />
          <span className="session-copy">
            <span className="session-title">
              <span className="session-title-copy">{session.title}</span>
              {hasComposerDraft(props.composerDrafts, session.id) ? (
                <span className="session-draft-marker">Draft</span>
              ) : null}
            </span>
            {session.status !== "idle" ? (
              <span className="session-meta">{session.subtitle}</span>
            ) : null}
            {!props.realMode ? (
              <span className="session-meta">{session.projectPath}</span>
            ) : null}
          </span>
          <span
            className="session-time"
            title={savedSessionTimeDescription(session)}
          >
            {session.updatedAt}
          </span>
        </Button>
        {canDelete ? (
          <span data-testid={`session-actions-${session.id}`}>
            <Menu
              className="session-actions-menu"
              label={`Session actions for ${session.title}`}
              menuLabel={`Session actions for ${session.title}`}
            >
              <Button
                disabled={!forkEligibility.eligible}
                role="menuitem"
                size="sm"
                title={
                  forkEligibility.eligible ? undefined : forkEligibility.reason
                }
                variant="menuItem"
                onClick={() => props.onForkSession(session.id)}
              >
                Fork session…
              </Button>
              <Button
                disabled={!canRename}
                role="menuitem"
                size="sm"
                title={
                  canRename
                    ? undefined
                    : "Finish the active session state before renaming this session."
                }
                variant="menuItem"
                onClick={() => props.onRenameSession(session.id)}
              >
                Rename session…
              </Button>
              <Button
                disabled={!canManageMembership}
                role="menuitem"
                size="sm"
                title={
                  canManageMembership ? undefined : membershipDisabledMessage
                }
                variant="menuItem"
                onClick={() => props.onMoveSession(session.id)}
              >
                Move to workspace…
              </Button>
              <Button
                disabled={!canManageMembership}
                role="menuitem"
                size="sm"
                title={
                  canManageMembership ? undefined : membershipDisabledMessage
                }
                variant="menuItem"
                onClick={() => props.onArchiveSession(session.id)}
              >
                Archive session
              </Button>
              <Button
                disabled={!canManageMembership}
                role="menuitem"
                size="sm"
                title={
                  canManageMembership ? undefined : membershipDisabledMessage
                }
                variant="menuItem"
                onClick={() => props.onRemoveSession(session.id)}
              >
                Remove from workspace
              </Button>
              <Button
                role="menuitem"
                size="sm"
                variant="danger"
                onClick={() => props.onDeleteSession(session.id)}
              >
                Delete session…
              </Button>
            </Menu>
          </span>
        ) : null}
      </div>
    );
  }

  return (
    <aside className="sidebar" aria-label="Sessions">
      <div className="sidebar-header">
        <div className="sidebar-brand-row">
          <img className="brand-mark" src={appIconMark} alt="" />
          <span className="brand">Pi Deck</span>
        </div>
        <div className="sidebar-header-actions">
          <IconButton
            className="sidebar-dismiss"
            icon={X}
            label="Hide sessions"
            size="sm"
            onClick={props.onHideSidebar}
          />
          {props.realMode ? (
            <IconButton
              icon={RotateCcw}
              label="Refresh sessions"
              loading={isRefreshing}
              size="sm"
              onClick={() => void handleRefresh()}
            />
          ) : null}
          {props.realMode ? (
            <IconButton
              icon={Trash2}
              label="Delete saved sessions"
              size="sm"
              variant="danger"
              onClick={props.onDeleteAllSessions}
            />
          ) : null}
        </div>
      </div>

      <Button className="sidebar-new-chat" onClick={props.onNewSession}>
        <SquarePen aria-hidden="true" size={16} strokeWidth={1.75} />
        New session
      </Button>
      <Button
        className="sidebar-new-workspace"
        size="sm"
        onClick={props.onNewWorkspace}
      >
        <FolderOpen aria-hidden="true" size={15} strokeWidth={1.75} />
        New workspace…
      </Button>
      {props.realMode ? (
        <Button
          className="sidebar-add-existing"
          size="sm"
          onClick={props.onOpenUnassigned}
        >
          <ListPlus aria-hidden="true" size={15} strokeWidth={1.75} />
          Add existing session…
        </Button>
      ) : null}

      {props.realMode ? (
        <Button
          className="sidebar-archived-toggle"
          size="sm"
          aria-expanded={props.showArchived}
          onClick={props.onToggleArchived}
        >
          <Archive aria-hidden="true" size={15} strokeWidth={1.75} />
          {props.showArchived ? "Hide archived" : "Archived"}
          <span className="sidebar-archived-count">
            {props.archivedWorkspaces.length + props.archivedSessions.length}
          </span>
        </Button>
      ) : null}

      <Button
        className={`sidebar-new-chat activity-inbox-button ${isAllWorkPrimaryView(props.primaryView) ? "active" : ""}`}
        aria-current={
          isAllWorkPrimaryView(props.primaryView) ? "page" : undefined
        }
        aria-pressed={isAllWorkPrimaryView(props.primaryView)}
        onClick={props.onOpenActivity}
      >
        <History aria-hidden="true" size={16} strokeWidth={1.75} />
        All Work
        {props.activityTotalCount > 0 ? (
          <span className="activity-inbox-badge" aria-live="polite">
            <span aria-hidden="true">{props.activityTotalCount}</span>
            <span className="sr-only">
              {props.activityTotalCount} total work items
            </span>
          </span>
        ) : null}
      </Button>
      <Button
        className={`sidebar-new-chat saved-answers-button ${
          props.primaryView.kind === "savedAnswers" ? "active" : ""
        }`}
        aria-current={
          props.primaryView.kind === "savedAnswers" ? "page" : undefined
        }
        aria-pressed={props.primaryView.kind === "savedAnswers"}
        onClick={props.onOpenSavedAnswers}
      >
        <Archive aria-hidden="true" size={16} strokeWidth={1.75} />
        Outputs
      </Button>
      <Button
        className={`sidebar-new-chat workflow-inbox-button ${
          props.primaryView.kind === "workflow" ? "active" : ""
        }`}
        aria-current={
          props.primaryView.kind === "workflow" ? "page" : undefined
        }
        aria-pressed={props.primaryView.kind === "workflow"}
        onClick={props.onOpenWorkflows}
      >
        <ListPlus aria-hidden="true" size={16} strokeWidth={1.75} />
        Agent Workflows
      </Button>

      {activeWork.length > 0 ? (
        <section
          className="active-work-list"
          aria-label="Active work across workspaces"
        >
          <p className="active-work-heading">Active work · other workspaces</p>
          {activeWork.map((session) => (
            <Button
              className={`session-item active-work-item ${session.id === props.selectedSessionId ? "active" : ""}`}
              key={session.id}
              aria-label={`Active work in ${session.project}: ${session.title}`}
              title={`Open background work from ${session.project}`}
              onClick={() => props.onSelect(session)}
            >
              <StateIndicator session={session} />
              <span className="session-copy">
                <span className="session-title">{session.title}</span>
                <span className="session-meta">
                  {session.project} · {session.subtitle}
                </span>
              </span>
              <span className="session-time">{session.updatedAt}</span>
            </Button>
          ))}
        </section>
      ) : null}

      {props.realMode ? (
        <>
          <label className="sr-only" htmlFor="session-search">
            Search sessions
          </label>
          <div className="session-search-wrap">
            <Search aria-hidden="true" size={16} strokeWidth={1.75} />
            <input
              id="session-search"
              className="session-search"
              type="search"
              value={sessionFilter}
              placeholder="Search saved sessions"
              onChange={(event) => setSessionFilter(event.target.value)}
            />
          </div>
          {(allRealInbox?.needsInput.length ?? 0) +
            (allRealInbox?.errors.length ?? 0) +
            (allRealInbox?.working.length ?? 0) >
          0 ? (
            <p className="attention-summary" aria-live="polite">
              {allRealInbox?.needsInput.length
                ? `${allRealInbox.needsInput.length} needs input`
                : null}
              {allRealInbox?.errors.length
                ? `${allRealInbox.needsInput.length ? " · " : ""}${allRealInbox.errors.length} error${allRealInbox.errors.length === 1 ? "" : "s"}`
                : null}
              {allRealInbox?.working.length
                ? `${(allRealInbox.needsInput.length ?? 0) + (allRealInbox.errors.length ?? 0) > 0 ? " · " : ""}${allRealInbox.working.length} working`
                : null}
            </p>
          ) : null}
        </>
      ) : null}

      <section
        className="session-list workspace-tree"
        aria-label="Workspaces and sessions"
        data-testid="workspace-tree"
      >
        {visibleWorkspaces.map((workspace) => {
          const workspaceSessions = sessionsForWorkspace(workspace);
          const expanded = expandedWorkspaceIds.has(workspace.id);
          const active = selectedWorkspaceId === workspace.id;
          return (
            <div
              className={`workspace-tree-item ${active ? "active" : ""}`}
              key={workspace.id}
            >
              <div className="workspace-tree-row-wrap">
                <IconButton
                  aria-expanded={expanded}
                  className="workspace-tree-chevron-button"
                  icon={ChevronRight}
                  label={`${expanded ? "Collapse" : "Expand"} workspace ${workspace.name}`}
                  size="sm"
                  onClick={() => toggleWorkspace(workspace)}
                />
                <Button
                  aria-current={active ? "page" : undefined}
                  aria-label={`Workspace: ${workspace.name}`}
                  className="workspace-tree-row"
                  data-workspace-id={workspace.id}
                  onClick={() => selectWorkspace(workspace)}
                >
                  <FolderOpen aria-hidden="true" size={15} strokeWidth={1.75} />
                  <span className="workspace-tree-name">
                    {workspace.name}
                    {workspace.isDefault ? (
                      <small className="workspace-tree-default-label">
                        Default
                      </small>
                    ) : null}
                  </span>
                  {active ? (
                    <span
                      aria-hidden="true"
                      className="workspace-tree-active-indicator"
                      title="Active workspace"
                    >
                      <Check size={13} strokeWidth={2.25} />
                    </span>
                  ) : null}
                  <span className="workspace-tree-count">
                    {workspaceSessions.length}
                  </span>
                </Button>
                <Menu
                  className="workspace-tree-actions"
                  label={`Workspace actions for ${workspace.name}`}
                  menuLabel={`Workspace actions for ${workspace.name}`}
                >
                  <Button
                    role="menuitem"
                    size="sm"
                    variant="menuItem"
                    onClick={() => props.onOpenWorkspaceActivity(workspace.id)}
                  >
                    View Work
                  </Button>
                  {props.realMode && !workspace.isDefault ? (
                    <>
                      <Button
                        role="menuitem"
                        size="sm"
                        variant="menuItem"
                        onClick={() => props.onRenameWorkspace(workspace)}
                      >
                        Rename workspace
                      </Button>
                      <Button
                        role="menuitem"
                        size="sm"
                        variant="danger"
                        onClick={() => props.onArchiveWorkspace(workspace)}
                      >
                        Archive workspace
                      </Button>
                    </>
                  ) : null}
                </Menu>
              </div>
              {expanded ? (
                <div className="workspace-session-list">
                  {workspaceSessions.length > 0 ? (
                    workspaceSessions.map(renderSession)
                  ) : (
                    <p className="empty-session-list">
                      {normalizedFilter.length > 0
                        ? "No sessions match this search."
                        : "No sessions yet."}
                    </p>
                  )}
                </div>
              ) : null}
            </div>
          );
        })}
        {props.realMode && props.showArchived ? (
          <ArchivedSidebarTree
            activeWorkspaces={props.workspaces}
            archivedWorkspaces={props.archivedWorkspaces}
            archivedSessions={props.archivedSessions}
            onRestoreWorkspace={props.onRestoreWorkspace}
            onRestoreSession={props.onRestoreSession}
          />
        ) : null}
      </section>

      {!props.realMode ? (
        <div className="sidebar-note">
          Red dot means supported extension UI is waiting for input. Fixture
          rows exercise sidebar priority until the session repository lands.
        </div>
      ) : null}
    </aside>
  );
}

function ArchivedSidebarTree(props: {
  activeWorkspaces: WorkspaceRef[];
  archivedWorkspaces: WorkspaceRef[];
  archivedSessions: SessionViewModel[];
  onRestoreWorkspace(workspace: WorkspaceRef): void;
  onRestoreSession(session: SessionViewModel): void;
}): ReactElement {
  const archivedWorkspaceIds = new Set(
    props.archivedWorkspaces.map((workspace) => workspace.id),
  );
  const workspaceById = new Map(
    [...props.activeWorkspaces, ...props.archivedWorkspaces].map(
      (workspace) => [workspace.id, workspace],
    ),
  );
  const sessionsByWorkspace = new Map<string, SessionViewModel[]>();
  for (const session of props.archivedSessions) {
    const existing = sessionsByWorkspace.get(session.workspaceId) ?? [];
    existing.push(session);
    sessionsByWorkspace.set(session.workspaceId, existing);
  }
  const workspacesWithArchivedSessions = props.activeWorkspaces.filter(
    (workspace) => sessionsByWorkspace.has(workspace.id),
  );
  const groupedWorkspaces = [
    ...props.archivedWorkspaces,
    ...workspacesWithArchivedSessions,
  ];

  return (
    <section
      className="archived-tree"
      aria-label="Archived workspaces and sessions"
      data-testid="archived-tree"
    >
      <p className="archived-tree-heading">Archived</p>
      {groupedWorkspaces.length === 0 ? (
        <p className="empty-session-list">
          No archived workspaces or sessions.
        </p>
      ) : (
        groupedWorkspaces.map((workspace) => {
          const workspaceSessions = sessionsByWorkspace.get(workspace.id) ?? [];
          const isArchivedWorkspace = archivedWorkspaceIds.has(workspace.id);
          return (
            <div className="archived-tree-workspace" key={workspace.id}>
              <div className="archived-tree-workspace-row">
                <FolderOpen aria-hidden="true" size={14} strokeWidth={1.75} />
                <span className="archived-tree-workspace-name">
                  {workspaceById.get(workspace.id)?.name ?? workspace.name}
                </span>
                {isArchivedWorkspace ? (
                  <Button
                    size="sm"
                    data-testid={`restore-workspace-${workspace.id}`}
                    onClick={() => props.onRestoreWorkspace(workspace)}
                  >
                    Restore workspace
                  </Button>
                ) : null}
              </div>
              <div className="archived-tree-session-list">
                {workspaceSessions.map((session) => (
                  <div
                    className="archived-tree-session-row"
                    data-testid={`archived-session-${session.id}`}
                    key={session.id}
                  >
                    <Archive
                      aria-hidden="true"
                      className="archived-tree-session-icon"
                      size={13}
                      strokeWidth={1.75}
                    />
                    <span className="archived-tree-session-copy">
                      <span>{session.title}</span>
                      <small>{session.subtitle}</small>
                    </span>
                    <Button
                      size="sm"
                      disabled={isArchivedWorkspace}
                      title={
                        isArchivedWorkspace
                          ? "Restore the containing workspace first."
                          : undefined
                      }
                      onClick={() => props.onRestoreSession(session)}
                    >
                      Restore session
                    </Button>
                  </div>
                ))}
              </div>
            </div>
          );
        })
      )}
    </section>
  );
}

function isSessionDeletable(
  session: SessionViewModel,
  realMode: boolean,
): boolean {
  return (
    realMode &&
    session.backendMode === "real" &&
    typeof session.sessionFile === "string" &&
    session.sessionFile.length > 0
  );
}

function forkSessionEligibility(
  session: SessionViewModel | undefined,
  realMode: boolean,
  hasUnsentDraft: boolean,
): { eligible: true; reason: "" } | { eligible: false; reason: string } {
  if (!realMode || session?.backendMode !== "real") {
    return {
      eligible: false,
      reason: "Fork is available only for saved Pi sessions.",
    };
  }
  if (session.draftSession === true || !session.sessionFile) {
    return {
      eligible: false,
      reason: "Send a prompt and save this session before forking.",
    };
  }
  if (hasUnsentDraft) {
    return {
      eligible: false,
      reason: "Send or clear the unsent draft before forking this session.",
    };
  }
  if (
    isSessionBusy(session) ||
    session.overlays.toolRunning ||
    session.overlays.compacting ||
    session.overlays.needsUserInput ||
    session.overlays.localQueuedStartCount > 0 ||
    session.overlays.piQueuedSteeringCount > 0 ||
    session.overlays.piQueuedFollowUpCount > 0
  ) {
    return {
      eligible: false,
      reason:
        "Finish active, queued, tool, compaction, or extension input work before forking.",
    };
  }
  return { eligible: true, reason: "" };
}

function canRenameSavedSession(
  session: SessionViewModel | undefined,
  realMode: boolean,
): session is SessionViewModel & { sessionFile: string } {
  return session !== undefined && isSessionDeletable(session, realMode);
}

function canManageWorkspaceMembership(
  session: SessionViewModel | undefined,
): session is SessionViewModel & { sessionFile: string } {
  return (
    session !== undefined &&
    (session.resumeBacked === true || session.runtimeBacked === true) &&
    !isSessionBusy(session) &&
    typeof session.sessionFile === "string" &&
    session.sessionFile.length > 0
  );
}

function sessionBelongsToProject(
  session: SessionViewModel,
  workspaceId: string,
): boolean {
  return session.workspaceId === workspaceId;
}

function isBackgroundActiveWork(session: SessionViewModel): boolean {
  return (
    session.status === "working" ||
    session.status === "waiting" ||
    session.overlays.localQueuedStartCount > 0 ||
    session.overlays.piQueuedSteeringCount > 0 ||
    session.overlays.piQueuedFollowUpCount > 0
  );
}

function shouldShowSessionInSidebar(
  session: SessionViewModel,
  hasDraft: boolean,
): boolean {
  if (session.draftSession === true) {
    return hasDraft;
  }
  return !(
    session.backendMode === "real" &&
    session.runtimeBacked &&
    session.resumeBacked !== true &&
    session.status === "idle" &&
    session.timeline.length === 0 &&
    isPlaceholderSessionTitle(session.title) &&
    !hasDraft
  );
}

interface RealSessionInbox {
  needsInput: SessionViewModel[];
  errors: SessionViewModel[];
  working: SessionViewModel[];
  queued: SessionViewModel[];
  attached: SessionViewModel[];
  idleSaved: SessionViewModel[];
}

/**
 * Attention rows are deliberately outside the five-row saved-session limit.
 * The remaining persisted, idle sessions retain their familiar recency order.
 */
function buildRealSessionInbox(
  sessions: SessionViewModel[],
  filter: string,
): RealSessionInbox {
  const normalizedFilter = filter.trim().toLocaleLowerCase();
  const matches = sessions.filter((session) => {
    if (normalizedFilter.length === 0) {
      return true;
    }
    const indicator = selectSidebarIndicator(session);
    return [
      session.title,
      session.subtitle,
      session.project,
      session.projectPath,
      indicator.label,
    ].some((value) => value.toLocaleLowerCase().includes(normalizedFilter));
  });
  const newestFirst = (items: SessionViewModel[]): SessionViewModel[] =>
    [...items].sort((left, right) => right.updatedAtMs - left.updatedAtMs);
  const inbox: RealSessionInbox = {
    needsInput: [],
    errors: [],
    working: [],
    queued: [],
    attached: [],
    idleSaved: [],
  };

  for (const session of matches) {
    const indicator = selectSidebarIndicator(session);
    if (indicator.kind === "needsInput") {
      inbox.needsInput.push(session);
    } else if (indicator.kind === "error") {
      inbox.errors.push(session);
    } else if (
      session.status === "working" ||
      session.baseState === "attaching" ||
      [
        "attaching",
        "compacting",
        "retrying",
        "toolRunning",
        "working",
      ].includes(indicator.kind)
    ) {
      inbox.working.push(session);
    } else if (
      session.overlays.localQueuedStartCount > 0 ||
      session.overlays.piQueuedSteeringCount > 0 ||
      session.overlays.piQueuedFollowUpCount > 0
    ) {
      // Queued work is also always visible: it has user-visible work pending.
      inbox.queued.push(session);
    } else if (session.runtimeBacked) {
      inbox.attached.push(session);
    } else {
      inbox.idleSaved.push(session);
    }
  }

  return {
    // Preserve source order inside live status buckets. Runtime events update
    // `updatedAtMs` continuously; recency-sorting these rows makes navigation
    // jump under the pointer. Initial hydration defines the deterministic
    // starting order, while meaningful status transitions still move rows.
    needsInput: inbox.needsInput,
    errors: inbox.errors,
    working: inbox.working,
    queued: inbox.queued,
    attached: inbox.attached,
    idleSaved: newestFirst(inbox.idleSaved),
  };
}

function queueBadgeLabels(overlays: SessionOverlays): string[] {
  const labels: string[] = [];
  if (overlays.piQueuedSteeringCount > 0) {
    labels.push(`Steer ${overlays.piQueuedSteeringCount}`);
  }
  if (overlays.piQueuedFollowUpCount > 0) {
    labels.push(`Follow-up ${overlays.piQueuedFollowUpCount}`);
  }
  if (overlays.localQueuedStartCount > 0) {
    labels.push(`Start ${overlays.localQueuedStartCount}`);
  }
  return labels;
}

function StateIndicator(props: {
  session: Pick<SessionViewModel, "baseState" | "overlays">;
  verbose?: boolean;
}): ReactElement {
  const indicator = selectSidebarIndicator(props.session);
  const queueLabels = queueBadgeLabels(props.session.overlays);
  const badge = indicator.kind === "queued" ? indicator.queuedCount : undefined;
  const accessibleLabel = [indicator.label, ...queueLabels].join("; ");
  return (
    <span
      className={`state-indicator ${indicator.kind}`}
      title={accessibleLabel}
      role="img"
      aria-label={accessibleLabel}
    >
      <span className="state-dot" />
      {badge ? <span className="queue-badge">{badge}</span> : null}
      {queueLabels.length > 0 ? (
        <span className="queue-badges" aria-hidden="true">
          {queueLabels.map((label) => (
            <span className="queue-badge" key={label}>
              {label}
            </span>
          ))}
        </span>
      ) : null}
      {props.verbose ? <span>{indicator.label}</span> : null}
    </span>
  );
}

function StatusMark(props: { status: SessionStatus }): ReactElement {
  const icon =
    props.status === "working" ||
    props.status === "starting" ||
    props.status === "sending" ||
    props.status === "reconnecting"
      ? LoaderCircle
      : props.status === "waiting"
        ? CircleDot
        : props.status === "error"
          ? CircleAlert
          : Check;
  const Icon = icon;
  return (
    <span className={`status-mark ${props.status}`}>
      <Icon aria-hidden="true" size={14} strokeWidth={1.75} />
      {statusLabel(props.status)}
    </span>
  );
}

function SessionWorkspaceOwnership(props: {
  session: SessionViewModel;
  workspace: WorkspaceRef;
  workspaceChoices: readonly WorkspaceRef[];
  onChange(workspaceId: string): void;
}): ReactElement {
  const isDraft = props.session.draftSession === true;
  const selectedAvailable = props.workspaceChoices.some(
    (workspace) => workspace.id === props.workspace.id,
  );
  if (!isDraft) {
    return (
      <span
        aria-label={`Workspace: ${props.workspace.name}`}
        className="session-workspace-context"
        title={`Workspace: ${props.workspace.name}`}
      >
        <span aria-hidden="true">Workspace:</span>
        <strong>{props.workspace.name}</strong>
      </span>
    );
  }

  return (
    <label
      className="draft-workspace-control"
      title={`Workspace: ${props.workspace.name}`}
    >
      <span>Workspace:</span>
      <select
        aria-label="New session workspace"
        disabled={props.session.status === "starting"}
        value={props.workspace.id}
        onChange={(event) => props.onChange(event.target.value)}
      >
        {!selectedAvailable ? (
          <option disabled value={props.workspace.id}>
            {props.workspace.name} (unavailable)
          </option>
        ) : null}
        {props.workspaceChoices.map((workspace) => (
          <option key={workspace.id} value={workspace.id}>
            {workspace.name}
          </option>
        ))}
      </select>
    </label>
  );
}

function AppHeader(props: {
  loadState: LoadState;
  surfaceTitle: string;
  showSessionControls: boolean;
  selectedSession: SessionViewModel;
  selectedSessionWorkspace: WorkspaceRef;
  workspaceChoices: readonly WorkspaceRef[];
  selectedModelId: string;
  selectedThinking: string;
  realMode: boolean;
  sidebarVisible: boolean;
  usageStatsVisible: boolean;
  appearanceTheme: ThemePreference;
  appearanceThemePending: boolean;
  sessionSoundSettings: SessionSoundSettings;
  sessionSoundSettingsPending: boolean;
  onToggleSidebar(): void;
  onToggleUsageStats(): void;
  onAppearanceThemeChange(theme: ThemePreference): void;
  onSessionSoundSettingChange(cue: SessionSoundCue, enabled: boolean): void;
  onTestSessionSound(cue: SessionSoundCue): void;
  onDraftWorkspaceChange(workspaceId: string): void;
  onModelChange(id: string): void;
  onThinkingChange(id: string): void;
}): ReactElement {
  return (
    <header className="topbar">
      <div className="header-left">
        <IconButton
          className="sidebar-toggle"
          icon={PanelLeft}
          label={props.sidebarVisible ? "Hide sessions" : "Show sessions"}
          pressed={props.sidebarVisible}
          onClick={props.onToggleSidebar}
        />
        <div className="title-block session-header-title">
          <div className="session-heading-line">
            {props.showSessionControls ? (
              <>
                <h1>{props.surfaceTitle}</h1>
                <StatusMark status={props.selectedSession.status} />
                <SessionWorkspaceOwnership
                  session={props.selectedSession}
                  workspace={props.selectedSessionWorkspace}
                  workspaceChoices={props.workspaceChoices}
                  onChange={props.onDraftWorkspaceChange}
                />
              </>
            ) : (
              <span className="surface-title">{props.surfaceTitle}</span>
            )}
          </div>
        </div>
      </div>

      <div className="header-right">
        <AppearanceMenu
          theme={props.appearanceTheme}
          pending={props.appearanceThemePending}
          sessionSoundSettings={props.sessionSoundSettings}
          sessionSoundSettingsPending={props.sessionSoundSettingsPending}
          onChange={props.onAppearanceThemeChange}
          onSessionSoundSettingChange={props.onSessionSoundSettingChange}
          onTestSessionSound={props.onTestSessionSound}
        />
        {props.showSessionControls ? (
          <>
            <UsageStatsToggle
              session={props.selectedSession}
              visible={props.usageStatsVisible}
              onToggle={props.onToggleUsageStats}
            />
            {props.usageStatsVisible ? (
              <UsageStatsPanel session={props.selectedSession} />
            ) : null}
            {props.loadState.state === "error" || props.realMode ? null : (
              <ModelThinkingControls
                selectedModelId={props.selectedModelId}
                selectedThinking={props.selectedThinking}
                realMode={props.realMode}
                selectedSession={props.selectedSession}
                onModelChange={props.onModelChange}
                onThinkingChange={props.onThinkingChange}
              />
            )}
          </>
        ) : null}
        <LoadStateBadge loadState={props.loadState} />
      </div>
    </header>
  );
}

function AppearanceMenu(props: {
  theme: ThemePreference;
  pending: boolean;
  sessionSoundSettings: SessionSoundSettings;
  sessionSoundSettingsPending: boolean;
  onChange(theme: ThemePreference): void;
  onSessionSoundSettingChange(cue: SessionSoundCue, enabled: boolean): void;
  onTestSessionSound(cue: SessionSoundCue): void;
}): ReactElement {
  const options: Array<{
    theme: ThemePreference;
    label: string;
    icon: LucideIcon;
  }> = [
    { theme: "system", label: "System", icon: Monitor },
    { theme: "light", label: "Light", icon: Sun },
    { theme: "dark", label: "Dark", icon: Moon },
  ];
  const current = options.find((option) => option.theme === props.theme)!;

  return (
    <Menu
      className="appearance-menu"
      disabled={props.pending}
      icon={current.icon}
      label={`Appearance: ${current.label}${props.pending ? ", saving" : ""}`}
      loading={props.pending}
      menuLabel="Appearance options"
      popoverClassName="appearance-menu"
    >
      {options.map((option) => {
        const selected = option.theme === props.theme;
        const Icon = option.icon;
        return (
          <Button
            aria-checked={selected}
            disabled={props.pending}
            key={option.theme}
            role="menuitemradio"
            size="sm"
            variant="menuItem"
            onClick={() => props.onChange(option.theme)}
          >
            <Icon aria-hidden="true" size={14} strokeWidth={1.75} />
            <span>{option.label}</span>
            <Check
              aria-hidden="true"
              size={14}
              strokeWidth={1.75}
              visibility={selected ? "visible" : "hidden"}
            />
          </Button>
        );
      })}
      <div className="menu-separator" role="separator" />
      <div className="menu-section-label">Session sounds</div>
      <SessionSoundMenuItem
        checked={props.sessionSoundSettings.needsAttention}
        cue="needsAttention"
        disabled={props.sessionSoundSettingsPending}
        label="Needs attention"
        onChange={props.onSessionSoundSettingChange}
        onTest={props.onTestSessionSound}
      />
      <SessionSoundMenuItem
        checked={props.sessionSoundSettings.completed}
        cue="completed"
        disabled={props.sessionSoundSettingsPending}
        label="Completed"
        onChange={props.onSessionSoundSettingChange}
        onTest={props.onTestSessionSound}
      />
    </Menu>
  );
}

function SessionSoundMenuItem(props: {
  checked: boolean;
  cue: SessionSoundCue;
  disabled: boolean;
  label: string;
  onChange(cue: SessionSoundCue, enabled: boolean): void;
  onTest(cue: SessionSoundCue): void;
}): ReactElement {
  return (
    <div className="session-sound-menu-row">
      <Button
        aria-checked={props.checked}
        disabled={props.disabled}
        role="menuitemcheckbox"
        size="sm"
        variant="menuItem"
        onClick={() => props.onChange(props.cue, !props.checked)}
      >
        <span>{props.label}</span>
        <Check
          aria-hidden="true"
          size={14}
          strokeWidth={1.75}
          visibility={props.checked ? "visible" : "hidden"}
        />
      </Button>
      <Button
        aria-label={`Test ${props.label.toLowerCase()} sound`}
        disabled={props.disabled || !props.checked}
        role="menuitem"
        size="sm"
        variant="subtle"
        onClick={() => props.onTest(props.cue)}
      >
        Play
      </Button>
    </div>
  );
}

function UsageStatsToggle(props: {
  session: SessionViewModel;
  visible: boolean;
  onToggle(): void;
}): ReactElement {
  const hasStats = props.session.usageStats !== undefined;
  return (
    <IconButton
      className={`usage-toggle ${props.visible ? "active" : ""}`}
      icon={Gauge}
      label={
        hasStats
          ? props.visible
            ? "Hide session usage stats"
            : "Show session usage stats"
          : "Usage stats unavailable"
      }
      pressed={props.visible}
      onClick={props.onToggle}
    />
  );
}

function UsageStatsPanel(props: { session: SessionViewModel }): ReactElement {
  const stats = props.session.usageStats;
  if (stats === undefined) {
    return (
      <div className="usage-stats empty" aria-live="polite">
        Usage stats unavailable until Pi returns usage data.
      </div>
    );
  }

  return (
    <div
      className="usage-stats"
      aria-label="Session-local usage; private task worker usage is accounted separately"
      aria-live="polite"
    >
      <span title="Peak prompt/context tokens compared with the model context window">
        Context: {formatContextUsage(stats)}
      </span>
      <span title="Session-local token totals from Pi; private task workers are accounted separately">
        Tokens:{" "}
        {formatTokenPair(stats.inputTokens, stats.outputTokens, "in", "out")}
      </span>
      <span title="Cached token totals, when reported by the provider">
        Cache:{" "}
        {formatTokenPair(
          stats.cacheReadTokens,
          stats.cacheWriteTokens,
          "read",
          "write",
        )}
      </span>
      <span title="Total reported provider cost for this loaded session">
        Cost: {formatCurrency(stats.totalCostUsd)}
      </span>
    </div>
  );
}

function WorkspaceManagementDialog(props: {
  busy: boolean;
  composerDrafts: ComposerDraftsBySession;
  currentWorkspace: WorkspaceRef;
  multitask: Readonly<Record<string, MultitaskStateEvent>>;
  pendingTaskSubmissions: PendingTaskSubmissionsBySession;
  dialog: Exclude<WorkspaceDialogState, undefined>;
  sessions: SessionViewModel[];
  unassignedSessions: ChatSessionSummary[];
  unassignedLoading: boolean;
  workspaces: WorkspaceRef[];
  onAddUnassigned(sessionFiles: string[]): void;
  onArchive(): void;
  onClose(): void;
  onCreate(name: string): void;
  onDelete(sessionId: string): void;
  onFork(sessionId: string): void;
  onDeleteAll(): void;
  onMove(sessionId: string, workspaceId: string): void;
  onRemove(sessionId: string): void;
  onRename(name: string): void;
  onRenameSession(sessionId: string, name: string): void;
}): ReactElement {
  const targetWorkspaceId =
    props.dialog.kind === "rename" || props.dialog.kind === "archive"
      ? props.dialog.workspaceId
      : props.currentWorkspace.id;
  const targetWorkspace =
    props.workspaces.find((workspace) => workspace.id === targetWorkspaceId) ??
    props.currentWorkspace;
  const renameSessionId =
    props.dialog.kind === "renameSession" ? props.dialog.sessionId : undefined;
  const initialName =
    renameSessionId !== undefined
      ? (props.sessions.find((item) => item.id === renameSessionId)?.title ??
        "")
      : initialWorkspaceDialogName(props.dialog.kind, targetWorkspace.name);
  const [name, setName] = useState(initialName);
  const [selectedFiles, setSelectedFiles] = useState<string[]>([]);
  const [destinationWorkspaceId, setDestinationWorkspaceId] = useState("");
  const dialogRef = useRef<HTMLElement>(null);
  const returnFocusRef = useRef<HTMLElement | null>(null);
  const sessionId =
    props.dialog.kind === "move" ||
    props.dialog.kind === "renameSession" ||
    props.dialog.kind === "remove" ||
    props.dialog.kind === "delete" ||
    props.dialog.kind === "fork"
      ? props.dialog.sessionId
      : undefined;
  const session =
    sessionId !== undefined
      ? props.sessions.find((item) => item.id === sessionId)
      : undefined;
  const membershipMutable =
    canManageWorkspaceMembership(session) &&
    (session === undefined ||
      !hasComposerDraft(props.composerDrafts, session.id));
  const moveTargetAvailable =
    props.dialog.kind !== "move" || session === undefined
      ? false
      : props.dialog.workspaceId === session.workspaceId &&
        props.workspaces.some(
          (workspace) => workspace.id === session.workspaceId,
        );
  const destinationAvailable = props.workspaces.some(
    (workspace) =>
      workspace.id === destinationWorkspaceId &&
      workspace.id !== session?.workspaceId,
  );
  const archiveBlockedReason = archiveWorkspaceBlockReason(
    props.sessions,
    props.composerDrafts,
    targetWorkspace.id,
    props.workspaces.length,
    props.pendingTaskSubmissions,
    props.multitask,
  );
  const bulkDeletion =
    props.dialog.kind === "deleteAll" ? props.dialog.confirmation.sessions : [];
  const bulkDraftCount = bulkDeletion.filter(
    (item) =>
      item.draftText.trim().length > 0 || item.attachmentSelections.length > 0,
  ).length;
  const testId =
    props.dialog.kind === "create"
      ? "workspace-create-dialog"
      : props.dialog.kind === "rename"
        ? "workspace-rename-dialog"
        : props.dialog.kind === "archive"
          ? "workspace-archive-dialog"
          : props.dialog.kind === "unassigned"
            ? "unassigned-sessions"
            : props.dialog.kind === "move"
              ? "session-move-dialog"
              : props.dialog.kind === "renameSession"
                ? "session-rename-dialog"
                : props.dialog.kind === "remove"
                  ? "session-remove-dialog"
                  : props.dialog.kind === "delete"
                    ? "session-delete-dialog"
                    : props.dialog.kind === "fork"
                      ? "session-fork-dialog"
                      : "session-delete-all-dialog";
  const title =
    props.dialog.kind === "create"
      ? "New workspace"
      : props.dialog.kind === "rename"
        ? "Rename workspace"
        : props.dialog.kind === "archive"
          ? "Archive workspace"
          : props.dialog.kind === "unassigned"
            ? "Unassigned sessions"
            : props.dialog.kind === "move"
              ? "Move session to workspace"
              : props.dialog.kind === "renameSession"
                ? "Rename session"
                : props.dialog.kind === "remove"
                  ? "Remove session from workspace"
                  : props.dialog.kind === "delete"
                    ? "Delete session"
                    : props.dialog.kind === "fork"
                      ? "Fork session"
                      : "Delete saved sessions";

  useLayoutEffect(() => {
    returnFocusRef.current =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    const dialog = dialogRef.current;
    const initialFocus =
      dialog?.querySelector<HTMLElement>("[data-dialog-initial-focus]") ??
      dialog?.querySelector<HTMLElement>(
        "input:not([disabled]), select:not([disabled]), button:not([disabled])",
      );
    initialFocus?.focus();
    return () => {
      const returnFocus = returnFocusRef.current;
      if (returnFocus?.isConnected) {
        returnFocus.focus();
        return;
      }
      document
        .querySelector<HTMLElement>(
          '[data-testid="workspace-tree"] button:not([disabled]), button[aria-label="New session"]',
        )
        ?.focus();
    };
  }, []);

  useEffect(() => {
    const available = new Set(
      props.unassignedSessions.map((item) => item.sessionFile),
    );
    setSelectedFiles((current) =>
      current.filter((sessionFile) => available.has(sessionFile)),
    );
  }, [props.unassignedSessions]);

  function handleDialogKeyDown(event: KeyboardEvent<HTMLElement>): void {
    if (event.key === "Escape" && !props.busy) {
      event.preventDefault();
      props.onClose();
      return;
    }
    if (event.key !== "Tab") return;
    const focusable = Array.from(
      dialogRef.current?.querySelectorAll<HTMLElement>(
        'button:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])',
      ) ?? [],
    );
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (first === undefined || last === undefined) return;
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  }

  return (
    <div className="workspace-modal-backdrop" role="presentation">
      <section
        aria-labelledby={`${testId}-title`}
        aria-busy={props.busy}
        aria-modal="true"
        className="workspace-modal"
        data-testid={testId}
        ref={dialogRef}
        role="dialog"
        onKeyDown={handleDialogKeyDown}
      >
        <div className="workspace-modal-header">
          <h2 id={`${testId}-title`}>{title}</h2>
          <IconButton
            disabled={props.busy}
            icon={X}
            label="Close dialog"
            size="sm"
            onClick={props.onClose}
          />
        </div>

        {props.dialog.kind === "create" || props.dialog.kind === "rename" ? (
          <form
            className="workspace-modal-form"
            onSubmit={(event) => {
              event.preventDefault();
              if (props.dialog.kind === "create") props.onCreate(name);
              else props.onRename(name);
            }}
          >
            <label>
              Workspace name
              <input
                autoFocus
                data-dialog-initial-focus
                disabled={props.busy}
                value={name}
                onChange={(event) => setName(event.target.value)}
              />
            </label>
            <p className="workspace-modal-note">
              A workspace groups sessions independently of their working
              folders.
            </p>
            <div className="workspace-modal-actions">
              <Button disabled={props.busy} onClick={props.onClose}>
                Cancel
              </Button>
              <Button
                disabled={props.busy || name.trim().length === 0}
                type="submit"
                variant="solid"
              >
                {props.dialog.kind === "create"
                  ? "Create workspace"
                  : "Save name"}
              </Button>
            </div>
          </form>
        ) : null}

        {props.dialog.kind === "renameSession" ? (
          <form
            className="workspace-modal-form"
            onSubmit={(event) => {
              event.preventDefault();
              if (session) props.onRenameSession(session.id, name);
            }}
          >
            <label>
              Session title
              <input
                autoFocus
                data-dialog-initial-focus
                disabled={props.busy}
                maxLength={120}
                value={name}
                onChange={(event) => setName(event.target.value)}
              />
            </label>
            <p className="workspace-modal-note">
              This changes only Pi Deck's display name, not the Pi JSONL file.
            </p>
            <div className="workspace-modal-actions">
              <Button disabled={props.busy} onClick={props.onClose}>
                Cancel
              </Button>
              <Button
                disabled={props.busy || name.trim().length === 0}
                type="submit"
                variant="solid"
              >
                Save name
              </Button>
            </div>
          </form>
        ) : null}

        {props.dialog.kind === "unassigned" ? (
          <div className="workspace-modal-form">
            <p className="workspace-modal-note">
              Add Pi sessions without changing their JSONL files or working
              folders.
            </p>
            <div className="unassigned-session-list">
              {props.unassignedLoading ? (
                <p aria-live="polite" role="status">
                  Loading unassigned sessions…
                </p>
              ) : null}
              {props.unassignedSessions.length === 0 && !props.busy ? (
                <p>No unassigned sessions found.</p>
              ) : null}
              {props.unassignedSessions.map((item) => {
                const checked = selectedFiles.includes(item.sessionFile);
                return (
                  <label
                    className="unassigned-session-option"
                    key={item.sessionFile}
                  >
                    <input
                      checked={checked}
                      disabled={props.busy}
                      type="checkbox"
                      onChange={() =>
                        setSelectedFiles((current) =>
                          checked
                            ? current.filter(
                                (file) => file !== item.sessionFile,
                              )
                            : [...current, item.sessionFile],
                        )
                      }
                    />
                    <span>
                      <strong>{item.title}</strong>
                      <small>{item.cwd ?? "Working folder unavailable"}</small>
                    </span>
                  </label>
                );
              })}
            </div>
            <div className="workspace-modal-actions">
              <Button disabled={props.busy} onClick={props.onClose}>
                Cancel
              </Button>
              <Button
                disabled={props.busy || selectedFiles.length === 0}
                variant="solid"
                onClick={() => props.onAddUnassigned(selectedFiles)}
              >
                Add selected sessions
              </Button>
            </div>
          </div>
        ) : null}

        {props.dialog.kind === "move" ? (
          <div className="workspace-modal-form">
            <p>
              Move “{session?.title ?? "this session"}” without changing its Pi
              JSONL file.
            </p>
            {!moveTargetAvailable ? (
              <p className="workspace-modal-warning">
                This session is no longer in an available workspace. Refresh and
                choose it again before moving.
              </p>
            ) : !membershipMutable ? (
              <p className="workspace-modal-warning">
                Finish the active turn and clear any unsent draft before moving
                this session.
              </p>
            ) : null}
            <label>
              Destination workspace
              <select
                aria-label="Destination workspace"
                disabled={
                  props.busy ||
                  !membershipMutable ||
                  !moveTargetAvailable ||
                  (destinationWorkspaceId.length > 0 && !destinationAvailable)
                }
                value={destinationWorkspaceId}
                onChange={(event) =>
                  setDestinationWorkspaceId(event.target.value)
                }
              >
                <option value="">Choose workspace…</option>
                {props.workspaces
                  .filter((workspace) => workspace.id !== session?.workspaceId)
                  .map((workspace) => (
                    <option key={workspace.id} value={workspace.id}>
                      {workspace.name}
                    </option>
                  ))}
              </select>
            </label>
            <div className="workspace-modal-actions">
              <Button disabled={props.busy} onClick={props.onClose}>
                Cancel
              </Button>
              <Button
                disabled={
                  props.busy ||
                  !membershipMutable ||
                  !moveTargetAvailable ||
                  !destinationAvailable
                }
                variant="solid"
                onClick={() =>
                  session && props.onMove(session.id, destinationWorkspaceId)
                }
              >
                Move session
              </Button>
            </div>
          </div>
        ) : null}

        {props.dialog.kind === "remove" ? (
          <DialogConfirmation
            blocked={!membershipMutable}
            busy={props.busy}
            confirmLabel="Remove from workspace"
            note="This removes only workspace membership. The Pi JSONL file stays on disk."
            blockedNote="Finish the active turn and clear any unsent draft before removing this session from the workspace."
            onClose={props.onClose}
            onConfirm={() => session && props.onRemove(session.id)}
          />
        ) : null}
        {props.dialog.kind === "archive" ? (
          <DialogConfirmation
            blocked={archiveBlockedReason !== undefined}
            busy={props.busy}
            confirmLabel="Archive workspace"
            note="Archiving hides this workspace but never deletes Pi session files."
            {...(archiveBlockedReason !== undefined
              ? { blockedNote: archiveBlockedReason }
              : {})}
            onClose={props.onClose}
            onConfirm={props.onArchive}
          />
        ) : null}
        {props.dialog.kind === "fork" ? (
          <DialogConfirmation
            busy={props.busy}
            confirmLabel="Fork session"
            note="Pi will create a new independent session with this session's saved history. The original session stays unchanged."
            onClose={props.onClose}
            onConfirm={() => session && props.onFork(session.id)}
          />
        ) : null}
        {props.dialog.kind === "delete" ? (
          <DialogConfirmation
            busy={props.busy}
            confirmLabel={deletionConfirmLabel(props.dialog.confirmation)}
            danger
            note={`Delete “${session?.title ?? "this session"}” and its Pi session file (moved to Trash when possible), unlike Remove from workspace.${deletionConsequences(props.dialog.confirmation).length > 0 ? ` This also ${deletionConsequences(props.dialog.confirmation).join(", ")}; Trash cannot restore unsent text or undo tool side effects.` : ""}`}
            onClose={props.onClose}
            onConfirm={() => session && props.onDelete(session.id)}
          />
        ) : null}
        {props.dialog.kind === "deleteAll" ? (
          <DialogConfirmation
            busy={props.busy}
            confirmLabel="Delete saved sessions"
            danger
            note={`Delete up to ${bulkDeletion.length} offline saved Pi session${bulkDeletion.length === 1 ? "" : "s"} acknowledged in this workspace (moved to Trash when possible).${bulkDraftCount > 0 ? ` Unsent draft text or selected attachments for up to ${bulkDraftCount} offline session${bulkDraftCount === 1 ? "" : "s"} may be discarded only when main confirms their canonical files were deleted.` : ""} Main skips attached, resuming, busy, and workflow-owned sessions. Other unavailable or newly busy candidates may be skipped; only main's returned canonical file set clears drafts and attachments.`}
            onClose={props.onClose}
            onConfirm={props.onDeleteAll}
          />
        ) : null}
      </section>
    </div>
  );
}

function DialogConfirmation(props: {
  blocked?: boolean;
  blockedNote?: string;
  busy: boolean;
  confirmLabel: string;
  danger?: boolean;
  note: string;
  onClose(): void;
  onConfirm(): void;
}): ReactElement {
  return (
    <div className="workspace-modal-form">
      <p>{props.note}</p>
      {props.blocked ? (
        <p className="workspace-modal-warning">{props.blockedNote}</p>
      ) : null}
      <div className="workspace-modal-actions">
        <Button disabled={props.busy} onClick={props.onClose}>
          Cancel
        </Button>
        <Button
          disabled={props.busy || props.blocked}
          variant={props.danger ? "danger" : "solid"}
          onClick={props.onConfirm}
        >
          {props.confirmLabel}
        </Button>
      </div>
    </div>
  );
}

function ProjectHeader(props: {
  project: ProjectRef;
  selectedSession: SessionViewModel;
  recentProjects: ProjectRef[];
  realMode: boolean;
  onPickProject(): void;
  onSelectRecent(project: ProjectRef): void;
}): ReactElement {
  const switcherProjects = projectsForSwitcher(
    props.project,
    props.realMode
      ? props.recentProjects.filter(
          (project) => project.invalidReason === undefined,
        )
      : [...props.recentProjects, invalidRecentProject],
  );

  return (
    <div className="title-block project-header">
      <div className="session-heading-line">
        <h1>{props.selectedSession.title}</h1>
        <StatusMark status={props.selectedSession.status} />
      </div>
      <div
        className="project-context"
        aria-label={props.realMode ? "Current project" : "Recent projects"}
      >
        <ProjectSwitcher
          activeProject={props.project}
          projects={switcherProjects}
          onSelect={props.onSelectRecent}
        />
        <IconButton
          icon={FolderOpen}
          label="Open project"
          size="sm"
          onClick={props.onPickProject}
        />
      </div>
    </div>
  );
}

function ProjectSwitcher(props: {
  activeProject: ProjectRef;
  projects: ProjectRef[];
  onSelect(project: ProjectRef): void;
}): ReactElement {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) {
      return;
    }
    const closeOnOutsideClick = (event: MouseEvent): void => {
      if (!rootRef.current?.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener("mousedown", closeOnOutsideClick);
    return () => document.removeEventListener("mousedown", closeOnOutsideClick);
  }, [open]);

  return (
    <div
      className="project-switcher-menu"
      ref={rootRef}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          setOpen(false);
        }
      }}
    >
      <Button
        aria-expanded={open}
        aria-haspopup="menu"
        aria-label={`Switch project. Current: ${props.activeProject.displayName}`}
        className="project-switcher-trigger"
        data-project-id={props.activeProject.id}
        size="sm"
        onClick={() => setOpen((value) => !value)}
      >
        <span>{props.activeProject.displayName}</span>
        <ChevronDown aria-hidden="true" size={13} strokeWidth={1.75} />
      </Button>
      {open ? (
        <div className="project-switcher-popover" role="menu">
          {props.projects.map((project) => {
            const active = project.id === props.activeProject.id;
            return (
              <Button
                aria-current={active ? "true" : undefined}
                className="project-switcher-option"
                data-project-id={project.id}
                disabled={project.invalidReason !== undefined}
                key={project.id}
                role="menuitem"
                variant="menuItem"
                onClick={() => {
                  setOpen(false);
                  if (!active) {
                    props.onSelect(project);
                  }
                }}
              >
                <Check
                  aria-hidden="true"
                  className="project-switcher-check"
                  size={14}
                  strokeWidth={1.75}
                  visibility={active ? "visible" : "hidden"}
                />
                <span className="project-switcher-copy">
                  <strong>{project.displayName}</strong>
                  <small>{project.invalidReason ?? project.path}</small>
                </span>
              </Button>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}

function projectsForSwitcher(
  activeProject: ProjectRef,
  recentProjects: ProjectRef[],
): ProjectRef[] {
  const unique = new Map<string, ProjectRef>();
  for (const project of [activeProject, ...recentProjects]) {
    const identity = project.canonicalPath || project.id;
    if (!unique.has(identity)) {
      unique.set(identity, project);
    }
  }
  return [...unique.values()].slice(0, 10);
}

function ModelThinkingControls(props: {
  selectedModelId: string;
  selectedThinking: string;
  realMode: boolean;
  selectedSession: SessionViewModel;
  onModelChange(id: string): void;
  onThinkingChange(id: string): void;
}): ReactElement {
  const selectedModel =
    modelOptions.find((model) => model.id === props.selectedModelId) ??
    modelOptions[0];
  const selectedThinking = thinkingOptions.find(
    (level) => level.id === props.selectedThinking,
  );

  if (props.realMode) {
    return (
      <div className="model-controls compact" aria-label="Real Pi config">
        <div className="capabilities" aria-live="polite">
          <strong>
            {props.selectedSession.modelLabel || "Pi-selected model"}
          </strong>
          {props.selectedSession.thinkingLevel ? (
            <span>Thinking: {props.selectedSession.thinkingLevel}</span>
          ) : null}
          <span>Real Pi active worker config</span>
        </div>
      </div>
    );
  }

  return (
    <div className="model-controls" aria-label="Model and thinking controls">
      <label>
        <span>Model</span>
        <select
          value={props.selectedModelId}
          onChange={(event) => props.onModelChange(event.target.value)}
        >
          {modelOptions.map((model) => (
            <option
              key={model.id}
              value={model.id}
              disabled={Boolean(model.unavailableReason)}
            >
              {model.provider}/{model.id}
            </option>
          ))}
        </select>
      </label>
      <label>
        <span>Thinking</span>
        <select
          value={props.selectedThinking}
          onChange={(event) => props.onThinkingChange(event.target.value)}
        >
          {thinkingOptions.map((level) => (
            <option key={level.id} value={level.id} disabled={!level.supported}>
              {level.label}
            </option>
          ))}
        </select>
      </label>
      <div className="capabilities" aria-live="polite">
        <strong>
          {selectedModel?.provider}/{selectedModel?.id}
        </strong>
        <span>{selectedModel?.supportsImages ? "Images" : "No images"}</span>
        <span>
          {selectedModel?.supportsThinking ? "Reasoning" : "No reasoning"}
        </span>
        <span>{selectedModel?.contextWindow ?? "Context unknown"}</span>
        <span>Thinking: {selectedThinking?.label ?? "Unsupported"}</span>
        {selectedModel?.unavailableReason ? (
          <span className="inline-error" role="alert">
            {selectedModel.unavailableReason}
          </span>
        ) : null}
      </div>
    </div>
  );
}

function LoadStateBadge(props: { loadState: LoadState }): ReactElement | null {
  if (props.loadState.state === "loading") {
    return <span className="diagnostic-badge">Loading preload API…</span>;
  }

  if (props.loadState.state === "error") {
    return (
      <span className="diagnostic-badge error" title={props.loadState.message}>
        Startup error
      </span>
    );
  }

  return null;
}

const TIMELINE_FOLLOW_BOTTOM_THRESHOLD_PX = 80;

function timelineBottomDistance(metrics: {
  scrollHeight: number;
  scrollTop: number;
  clientHeight: number;
}): number {
  return Math.max(
    0,
    metrics.scrollHeight - metrics.scrollTop - metrics.clientHeight,
  );
}

function isScrolledNearBottom(scrollContainer: HTMLElement): boolean {
  return (
    timelineBottomDistance(scrollContainer) <=
    TIMELINE_FOLLOW_BOTTOM_THRESHOLD_PX
  );
}

function shouldAutoFollowTimelineUpdate(options: {
  sessionChanged: boolean;
  followingBottom: boolean;
}): boolean {
  return options.sessionChanged || options.followingBottom;
}

const TIMELINE_USER_SCROLL_INTENT_WINDOW_MS = 1_000;
const TIMELINE_SCROLL_KEYS = new Set([
  "ArrowDown",
  "ArrowUp",
  "End",
  "Home",
  "PageDown",
  "PageUp",
  " ",
]);

type TimelineRevealRect = Pick<DOMRectReadOnly, "top" | "bottom" | "height">;

const TIMELINE_DETAILS_REVEAL_GAP_PX = 12;

type TimelineScrollOwner = "bottom" | "details" | "reader";
type TimelineScrollDirection = "away-from-end" | "toward-end" | "unknown";

function timelineScrollDirectionForKey(
  key: string,
  shiftKey: boolean,
): TimelineScrollDirection | undefined {
  if (key === "ArrowUp" || key === "Home" || key === "PageUp") {
    return "away-from-end";
  }
  if (key === " " && shiftKey) {
    return "away-from-end";
  }
  if (
    key === "ArrowDown" ||
    key === "End" ||
    key === "PageDown" ||
    key === " "
  ) {
    return "toward-end";
  }
  return undefined;
}

function timelineScrollOwnerAfterUserIntent(
  owner: TimelineScrollOwner,
  direction: TimelineScrollDirection,
): TimelineScrollOwner {
  if (owner === "details" || direction === "away-from-end") {
    return "reader";
  }
  return owner;
}

function timelineScrollOwnerAfterScroll(options: {
  owner: TimelineScrollOwner;
  nearBottom: boolean;
  userIntent: boolean;
  userDirection: TimelineScrollDirection;
}): TimelineScrollOwner {
  // A reveal's own scroll event must not transfer ownership to bottom-follow.
  // Explicit input disarms the reveal before this calculation.
  if (options.owner === "details") {
    return "details";
  }
  if (!options.userIntent) {
    // Geometry changes alone never transfer ownership. In particular, a
    // delayed scroll event near the threshold must not reclaim a reader.
    return options.owner;
  }
  if (options.userDirection === "away-from-end") {
    return "reader";
  }
  if (options.nearBottom && options.userDirection === "toward-end") {
    return "bottom";
  }
  return "reader";
}

function timelineDetailsRevealScrollDelta(options: {
  scrollRect: TimelineRevealRect;
  targetRect: TimelineRevealRect;
  composerRect?: TimelineRevealRect | undefined;
  gap?: number | undefined;
}): number {
  const gap = options.gap ?? TIMELINE_DETAILS_REVEAL_GAP_PX;
  const safeTop = options.scrollRect.top + gap;
  const obscuredBottom =
    options.composerRect === undefined
      ? options.scrollRect.bottom
      : Math.min(options.scrollRect.bottom, options.composerRect.top);
  const safeBottom = obscuredBottom - gap;
  const safeHeight = safeBottom - safeTop;

  if (safeHeight <= 0) {
    return 0;
  }

  if (options.targetRect.height <= safeHeight) {
    if (options.targetRect.bottom > safeBottom) {
      return Math.ceil(options.targetRect.bottom - safeBottom);
    }
    if (options.targetRect.top < safeTop) {
      return Math.floor(options.targetRect.top - safeTop);
    }
    return 0;
  }

  // Very tall details cannot fit in one viewport. Always align their bottom:
  // switching between top and bottom alignment makes repeated layout-settling
  // corrections oscillate forever.
  const oversizedDelta = options.targetRect.bottom - safeBottom;
  // scrollTop and DOMRects can quantize to different fractional CSS pixels.
  // Treat a sub-pixel alignment as settled so rounding cannot create a ±1px
  // correction loop.
  if (Math.abs(oversizedDelta) <= 1) {
    return 0;
  }
  if (oversizedDelta > 0) {
    return Math.ceil(oversizedDelta);
  }
  if (oversizedDelta < 0) {
    return Math.floor(oversizedDelta);
  }
  return 0;
}

function timelineComposerElement(
  scrollContainer: HTMLElement,
): HTMLElement | null {
  const sessionContent =
    scrollContainer.closest<HTMLElement>(".session-content");
  return sessionContent?.querySelector<HTMLElement>(".composer") ?? null;
}

function revealTimelineElement(
  scrollContainer: HTMLElement,
  targetElement: HTMLElement,
  composerElement: HTMLElement | null = timelineComposerElement(
    scrollContainer,
  ),
): void {
  const delta = timelineDetailsRevealScrollDelta({
    scrollRect: scrollContainer.getBoundingClientRect(),
    targetRect: targetElement.getBoundingClientRect(),
    ...(composerElement === null
      ? {}
      : { composerRect: composerElement.getBoundingClientRect() }),
  });

  if (delta !== 0) {
    scrollContainer.scrollTop += delta;
  }
}

function getTimelineScrollMarker(session: SessionViewModel): string {
  // Scroll ownership only needs the mutable end of the transcript. Keep
  // the marker bounded so a token delta never serializes all history.
  const timelineMarker = session.timeline
    .slice(-12)
    .map((item) => {
      if (item.kind === "tool") {
        return `${item.id}:${item.status}:${item.summary.length}:${item.details.length}`;
      }
      return `${item.id}:${item.kind}:${"content" in item ? item.content.length : 0}`;
    })
    .join("|");

  return `${session.id}|${session.status}|${session.baseState}|${session.overlays.streaming}|${session.overlays.toolRunning}|${session.timeline.length}|${timelineMarker}`;
}

function StarterPage(props: { composer: ReactElement }): ReactElement {
  return (
    <section className="starter-page" aria-label="Start a new chat">
      <div className="starter-content">
        <h2>What can I help with?</h2>
        {props.composer}
      </div>
    </section>
  );
}

function SaveAnswerDialog(props: {
  state: SaveAnswerDialogState;
  pending: boolean;
  error?: string;
  onTitleChange(title: string): void;
  onCancel(): void;
  onSave(): void;
}): ReactElement {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog === null) return;
    if (typeof dialog.showModal === "function") dialog.showModal();
    else dialog.setAttribute("open", "");
    return () => {
      if (dialog.open && typeof dialog.close === "function") dialog.close();
    };
  }, []);

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby="save-answer-title"
      className="workspace-modal save-answer-dialog"
      onCancel={(event) => {
        event.preventDefault();
        if (!props.pending) props.onCancel();
      }}
    >
      <div className="workspace-modal-header">
        <div>
          <p className="saved-answers-eyebrow">Local workspace library</p>
          <h2 id="save-answer-title">
            {props.state.target === undefined
              ? "Save as output"
              : "Save as next revision"}
          </h2>
        </div>
        <IconButton
          icon={X}
          label="Cancel save"
          disabled={props.pending}
          onClick={props.onCancel}
        />
      </div>
      <form
        className="workspace-modal-form"
        onSubmit={(event) => {
          event.preventDefault();
          props.onSave();
        }}
      >
        <label>
          Title
          <input
            autoFocus
            maxLength={240}
            value={props.state.title}
            disabled={props.pending || props.state.target !== undefined}
            onChange={(event) => props.onTitleChange(event.target.value)}
          />
        </label>
        <p className="workspace-modal-note">
          {props.state.target === undefined
            ? "Saves this completed assistant response as an exact local text snapshot. It does not call the model again."
            : "Adds this completed assistant response as the next immutable revision. The previous revision and its review remain available."}
        </p>
        <pre className="save-answer-preview">{props.state.assistantText}</pre>
        {props.error ? (
          <p className="workspace-modal-warning" role="alert">
            {props.error}
          </p>
        ) : null}
        <div className="workspace-modal-actions">
          <Button
            type="button"
            disabled={props.pending}
            onClick={props.onCancel}
          >
            Cancel
          </Button>
          <Button
            type="submit"
            variant="solid"
            loading={props.pending}
            disabled={props.state.title.trim().length === 0}
          >
            {props.state.target === undefined ? "Save output" : "Save revision"}
          </Button>
        </div>
      </form>
    </dialog>
  );
}

function TranscriptLoading(props: { sessionTitle: string }): ReactElement {
  return (
    <section
      className="transcript-loading"
      aria-label="Loading previous context"
      aria-live="polite"
    >
      <span className="transcript-loading-spinner" aria-hidden="true" />
      <h2>Loading previous context…</h2>
      <p>Restoring the conversation for “{props.sessionTitle}”.</p>
    </section>
  );
}

const ChatTimeline = memo(function ChatTimeline(props: {
  session: SessionViewModel;
  showAttachmentExamples: boolean;
  multitaskState: MultitaskStateEvent | undefined;
  taskPlanning: boolean;
  onRecoverSession(): void;
  onRepairOpenAiCodexAuth(): void;
  onResumeAfterOpenAiCodexRepair(): void;
  openAiCodexResumeInFlight: boolean;
  onRespondToExtensionUi(
    requestId: string,
    response: { confirmed: boolean } | { value: string } | { cancelled: true },
  ): Promise<void>;
  onRetrySession(): void;
  onCopyDiagnostics(): void;
  onSaveAnswer(
    item: Extract<TimelineItem, { kind: "assistant" }>,
    returnFocus: HTMLButtonElement,
  ): void;
}): ReactElement {
  const hasItems = props.session.timeline.length > 0;
  const showPendingAgent =
    props.session.status === "working" &&
    !hasActiveTimelineOutput(props.session.timeline);
  const timelineScrollRef = useRef<HTMLDivElement | null>(null);
  const timelineContentRef = useRef<HTMLDivElement | null>(null);
  const scrollOwnerRef = useRef<TimelineScrollOwner>("bottom");
  const pendingAutoFollowFrameRef = useRef<number | null>(null);
  const userScrollIntentUntilRef = useRef(0);
  const userScrollDirectionRef = useRef<TimelineScrollDirection>("unknown");
  const lastTimelineScrollTopRef = useRef(0);
  const lastTimelineTouchYRef = useRef<number | null>(null);
  const previousSessionIdRef = useRef(props.session.id);
  const openedTimelineDetailsRef = useRef<HTMLDetailsElement | null>(null);
  const pendingDetailsRevealFrameRef = useRef<number | null>(null);
  const openedDetailsResizeObserverRef = useRef<ResizeObserver | null>(null);
  const [activityDisclosureById, setActivityDisclosureById] = useState<
    Record<string, boolean>
  >({});
  const presentationProjectorRef = useRef<
    ReturnType<typeof createTimelinePresentationProjector> | undefined
  >(undefined);
  if (presentationProjectorRef.current === undefined) {
    presentationProjectorRef.current = createTimelinePresentationProjector();
  }
  const presentationItems = useMemo(
    () => presentationProjectorRef.current!.project(props.session.timeline),
    [props.session.timeline],
  );
  const timelineScrollMarker = getTimelineScrollMarker(props.session);

  // Timeline scroll ownership is intentionally centralized here: live content
  // may auto-follow only while the user is already at the bottom. Explicit
  // details reveal requests are one-shot corrections and must not compete with
  // this per-frame bottom-follow adjustment.
  useLayoutEffect(() => {
    const scrollContainer = timelineScrollRef.current;
    if (scrollContainer === null) {
      return;
    }

    const sessionChanged = previousSessionIdRef.current !== props.session.id;
    previousSessionIdRef.current = props.session.id;
    if (sessionChanged) {
      scrollOwnerRef.current = "bottom";
      userScrollIntentUntilRef.current = 0;
      userScrollDirectionRef.current = "unknown";
      lastTimelineTouchYRef.current = null;
      disarmTimelineDetailsReveal();
      cancelPendingAutoFollow();
    }
    if (
      !shouldAutoFollowTimelineUpdate({
        sessionChanged,
        followingBottom: scrollOwnerRef.current === "bottom",
      })
    ) {
      return;
    }

    // Correct the committed layout before paint so streamed height changes do
    // not expose one frame at the old offset. Keep the coalesced frame follow
    // as a second pass for browser layout/anchoring that settles afterward.
    scrollContainer.scrollTop = scrollContainer.scrollHeight;
    lastTimelineScrollTopRef.current = scrollContainer.scrollTop;
    scheduleTimelineAutoFollow(scrollContainer);
  }, [props.session.id, timelineScrollMarker]);

  function cancelPendingAutoFollow(): void {
    if (pendingAutoFollowFrameRef.current === null) {
      return;
    }
    window.cancelAnimationFrame(pendingAutoFollowFrameRef.current);
    pendingAutoFollowFrameRef.current = null;
  }

  function scheduleTimelineAutoFollow(scrollContainer: HTMLElement): void {
    if (pendingAutoFollowFrameRef.current !== null) {
      return;
    }
    pendingAutoFollowFrameRef.current = window.requestAnimationFrame(() => {
      pendingAutoFollowFrameRef.current = null;
      if (scrollOwnerRef.current !== "bottom") {
        return;
      }
      scrollContainer.scrollTop = scrollContainer.scrollHeight;
      lastTimelineScrollTopRef.current = scrollContainer.scrollTop;
    });
  }

  function cancelPendingDetailsReveal(): void {
    if (pendingDetailsRevealFrameRef.current === null) {
      return;
    }
    window.cancelAnimationFrame(pendingDetailsRevealFrameRef.current);
    pendingDetailsRevealFrameRef.current = null;
  }

  function disconnectOpenedDetailsObserver(): void {
    openedDetailsResizeObserverRef.current?.disconnect();
    openedDetailsResizeObserverRef.current = null;
  }

  function disarmTimelineDetailsReveal(
    detailsElement?: HTMLDetailsElement,
  ): void {
    if (
      detailsElement !== undefined &&
      openedTimelineDetailsRef.current !== detailsElement
    ) {
      return;
    }
    openedTimelineDetailsRef.current = null;
    cancelPendingDetailsReveal();
    disconnectOpenedDetailsObserver();
    if (scrollOwnerRef.current === "details") {
      scrollOwnerRef.current = "reader";
    }
  }

  function scheduleTimelineDetailsReveal(
    detailsElement: HTMLDetailsElement,
  ): void {
    if (scrollOwnerRef.current !== "details") {
      return;
    }
    cancelPendingDetailsReveal();
    pendingDetailsRevealFrameRef.current = window.requestAnimationFrame(() => {
      pendingDetailsRevealFrameRef.current = null;
      const scrollContainer = timelineScrollRef.current;
      if (
        scrollOwnerRef.current !== "details" ||
        openedTimelineDetailsRef.current !== detailsElement ||
        !detailsElement.open ||
        !detailsElement.isConnected
      ) {
        disarmTimelineDetailsReveal(detailsElement);
        return;
      }
      if (scrollContainer !== null) {
        revealTimelineElement(scrollContainer, detailsElement);
      }
    });
  }

  function observeOpenedDetails(detailsElement: HTMLDetailsElement): void {
    disconnectOpenedDetailsObserver();
    if (typeof ResizeObserver === "undefined") {
      return;
    }
    const observer = new ResizeObserver(() => {
      if (
        scrollOwnerRef.current === "details" &&
        openedTimelineDetailsRef.current === detailsElement &&
        detailsElement.open
      ) {
        scheduleTimelineDetailsReveal(detailsElement);
      }
    });
    observer.observe(detailsElement);
    const scrollContainer = timelineScrollRef.current;
    if (scrollContainer !== null) {
      observer.observe(scrollContainer);
      const composerElement = timelineComposerElement(scrollContainer);
      if (composerElement !== null) {
        observer.observe(composerElement);
      }
    }
    openedDetailsResizeObserverRef.current = observer;
  }

  function revealOpenedTimelineDetails(
    detailsElement: HTMLDetailsElement,
  ): void {
    disarmTimelineDetailsReveal();
    cancelPendingAutoFollow();
    scrollOwnerRef.current = "details";
    openedTimelineDetailsRef.current = detailsElement;
    observeOpenedDetails(detailsElement);
    scheduleTimelineDetailsReveal(detailsElement);
  }

  function handleTimelineDetailsToggle(
    event: SyntheticEvent<HTMLDetailsElement>,
  ): void {
    const detailsElement = event.currentTarget;
    if (!detailsElement.open) {
      disarmTimelineDetailsReveal(detailsElement);
      return;
    }

    if (openedTimelineDetailsRef.current === detailsElement) {
      scheduleTimelineDetailsReveal(detailsElement);
    }
  }

  function revealTimelineDetailsFromSummary(summaryElement: HTMLElement): void {
    const detailsElement = summaryElement.closest("details");
    if (detailsElement instanceof HTMLDetailsElement) {
      revealOpenedTimelineDetails(detailsElement);
    }
  }

  function handleTimelineDetailsSummaryClick(
    event: ReactMouseEvent<HTMLElement>,
  ): void {
    revealTimelineDetailsFromSummary(event.currentTarget);
  }

  useEffect(() => {
    setActivityDisclosureById({});
  }, [props.session.id]);

  useEffect(() => {
    function handleResize(): void {
      const detailsElement = openedTimelineDetailsRef.current;
      if (detailsElement !== null && detailsElement.open) {
        scheduleTimelineDetailsReveal(detailsElement);
      }
    }

    window.addEventListener("resize", handleResize);
    window.visualViewport?.addEventListener("resize", handleResize);
    return () => {
      window.removeEventListener("resize", handleResize);
      window.visualViewport?.removeEventListener("resize", handleResize);
      cancelPendingAutoFollow();
      disarmTimelineDetailsReveal();
    };
  }, []);

  useLayoutEffect(() => {
    const scrollContainer = timelineScrollRef.current;
    const timelineContent = timelineContentRef.current;
    if (
      scrollContainer === null ||
      timelineContent === null ||
      typeof ResizeObserver === "undefined"
    ) {
      return;
    }

    const observer = new ResizeObserver(() => {
      if (scrollOwnerRef.current === "bottom") {
        scheduleTimelineAutoFollow(scrollContainer);
      }
    });
    // The inner wrapper reports aggregate descendant-height changes, including
    // content-visibility rows replacing intrinsic estimates with real heights.
    observer.observe(timelineContent);
    observer.observe(scrollContainer);
    return () => observer.disconnect();
  }, []);

  function markTimelineUserScrollIntent(
    direction: TimelineScrollDirection,
  ): void {
    userScrollIntentUntilRef.current =
      window.performance.now() + TIMELINE_USER_SCROLL_INTENT_WINDOW_MS;
    userScrollDirectionRef.current = direction;
    cancelPendingAutoFollow();
    const nextOwner = timelineScrollOwnerAfterUserIntent(
      scrollOwnerRef.current,
      direction,
    );
    if (scrollOwnerRef.current === "details") {
      disarmTimelineDetailsReveal();
    }
    scrollOwnerRef.current = nextOwner;
  }

  function handleTimelineWheelIntent(event: ReactWheelEvent<HTMLDivElement>) {
    lastTimelineScrollTopRef.current = event.currentTarget.scrollTop;
    markTimelineUserScrollIntent(
      event.deltaY < 0
        ? "away-from-end"
        : event.deltaY > 0
          ? "toward-end"
          : "unknown",
    );
  }

  function handleTimelineTouchStart(
    event: ReactTouchEvent<HTMLDivElement>,
  ): void {
    lastTimelineScrollTopRef.current = event.currentTarget.scrollTop;
    lastTimelineTouchYRef.current = event.touches[0]?.clientY ?? null;
  }

  function handleTimelineTouchMove(
    event: ReactTouchEvent<HTMLDivElement>,
  ): void {
    const currentY = event.touches[0]?.clientY;
    const previousY = lastTimelineTouchYRef.current;
    lastTimelineScrollTopRef.current = event.currentTarget.scrollTop;
    lastTimelineTouchYRef.current = currentY ?? null;
    markTimelineUserScrollIntent(
      currentY === undefined || previousY === null || currentY === previousY
        ? "unknown"
        : currentY > previousY
          ? "away-from-end"
          : "toward-end",
    );
  }

  function handleTimelinePointerIntent(
    event: ReactPointerEvent<HTMLDivElement>,
  ): void {
    const scrollContainer = event.currentTarget;
    const scrollbarGutter = Math.max(
      12,
      scrollContainer.offsetWidth - scrollContainer.clientWidth,
    );
    if (
      event.clientX >=
      scrollContainer.getBoundingClientRect().right - scrollbarGutter
    ) {
      lastTimelineScrollTopRef.current = scrollContainer.scrollTop;
      markTimelineUserScrollIntent("unknown");
    }
  }

  function handleTimelineKeyIntent(event: KeyboardEvent<HTMLDivElement>): void {
    if (!TIMELINE_SCROLL_KEYS.has(event.key)) {
      return;
    }
    const direction = timelineScrollDirectionForKey(event.key, event.shiftKey);
    if (direction !== undefined) {
      lastTimelineScrollTopRef.current = event.currentTarget.scrollTop;
      markTimelineUserScrollIntent(direction);
    }
  }

  function handleTimelineScroll(): void {
    const scrollContainer = timelineScrollRef.current;
    if (scrollContainer === null) {
      return;
    }

    const userIntent =
      window.performance.now() <= userScrollIntentUntilRef.current;
    let userDirection = userScrollDirectionRef.current;
    if (userIntent && userDirection === "unknown") {
      if (scrollContainer.scrollTop < lastTimelineScrollTopRef.current) {
        userDirection = "away-from-end";
      } else if (scrollContainer.scrollTop > lastTimelineScrollTopRef.current) {
        userDirection = "toward-end";
      }
      userScrollDirectionRef.current = userDirection;
    }
    lastTimelineScrollTopRef.current = scrollContainer.scrollTop;

    const followingBottom = isScrolledNearBottom(scrollContainer);
    const nextOwner = timelineScrollOwnerAfterScroll({
      owner: scrollOwnerRef.current,
      nearBottom: followingBottom,
      userIntent,
      userDirection,
    });
    scrollOwnerRef.current = nextOwner;

    if (followingBottom && nextOwner === "bottom") {
      // Reaching the end completes this gesture. A later deferred-height change
      // is layout settling, not evidence that the reader moved away.
      userScrollIntentUntilRef.current = 0;
      userScrollDirectionRef.current = "unknown";
      scheduleTimelineAutoFollow(scrollContainer);
      return;
    }
    if (nextOwner === "reader") {
      cancelPendingAutoFollow();
      return;
    }
    if (nextOwner === "bottom") {
      scheduleTimelineAutoFollow(scrollContainer);
    }
  }

  function handleActivityToggle(
    event: SyntheticEvent<HTMLDetailsElement>,
  ): void {
    if (event.target !== event.currentTarget) {
      return;
    }
    handleTimelineDetailsToggle(event);
  }

  function setManualActivityDisclosure(
    activityId: string,
    open: boolean,
  ): void {
    setActivityDisclosureById((current) => ({
      ...current,
      [activityId]: open,
    }));
  }

  function handleActivitySummaryClick(
    activityId: string,
    open: boolean,
    event: ReactMouseEvent<HTMLElement>,
  ): void {
    event.preventDefault();
    setManualActivityDisclosure(activityId, !open);
    handleTimelineDetailsSummaryClick(event);
  }

  function handleActivitySummaryKeyDown(
    activityId: string,
    open: boolean,
    event: KeyboardEvent<HTMLElement>,
  ): void {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      setManualActivityDisclosure(activityId, !open);
      revealTimelineDetailsFromSummary(event.currentTarget);
    }
  }

  function handleActivityFocus(activityId: string): void {
    setActivityDisclosureById((current) =>
      current[activityId] === true
        ? current
        : { ...current, [activityId]: true },
    );
  }

  function isActivityOpen(
    item: Extract<TimelinePresentationItem, { kind: "activity" }>,
  ): boolean {
    const manualDisclosure = activityDisclosureById[item.id];
    if (manualDisclosure !== undefined) {
      return manualDisclosure;
    }
    return shouldDefaultOpenActivityGroup({
      group: item,
      sessionStatus: props.session.status,
    });
  }

  return (
    <section className="timeline-shell" aria-label="Chat / Agent Timeline">
      <div
        className="timeline-scroll"
        ref={timelineScrollRef}
        onKeyDownCapture={handleTimelineKeyIntent}
        onPointerDownCapture={handleTimelinePointerIntent}
        onPointerMoveCapture={(event) => {
          if (event.buttons !== 0) {
            handleTimelinePointerIntent(event);
          }
        }}
        onScroll={handleTimelineScroll}
        onTouchStartCapture={handleTimelineTouchStart}
        onTouchMoveCapture={handleTimelineTouchMove}
        onTouchEndCapture={() => {
          lastTimelineTouchYRef.current = null;
        }}
        onTouchCancelCapture={() => {
          lastTimelineTouchYRef.current = null;
        }}
        onWheelCapture={handleTimelineWheelIntent}
      >
        <div className="timeline-content" ref={timelineContentRef}>
          {props.taskPlanning ? (
            <div className="state-banner waiting" role="status">
              Planning parallel tasks…
            </div>
          ) : null}
          {props.multitaskState && props.multitaskState.tasks.length > 0 ? (
            <TaskSessionPanel
              activeCount={props.multitaskState.activeCount}
              activeLimit={props.multitaskState.activeLimit}
              tasks={props.multitaskState.tasks}
            />
          ) : null}
          {!hasItems ? (
            <EmptyTimelineState
              status={props.session.status}
              backendMode={props.session.backendMode ?? "fake"}
            />
          ) : null}
          {props.session.status === "error" ||
          props.session.failureKind === "auth-required" ? (
            <div className="state-banner error">
              {props.session.failureKind === "auth-required" ? (
                <span>
                  OpenAI authentication required. Pi&apos;s OpenAI Codex
                  (ChatGPT subscription) login is no longer valid.
                  Authentication verification is pending until an explicit new
                  model prompt completes.
                </span>
              ) : (
                <span>This session is in an error state.</span>
              )}
              <div className="recovery-actions">
                {props.session.failureKind === "auth-required" ? (
                  <>
                    <IconButton
                      icon={History}
                      label="Re-authenticate with Pi"
                      onClick={props.onRepairOpenAiCodexAuth}
                    />
                    {props.session.sessionFile !== undefined ? (
                      <IconButton
                        icon={RotateCcw}
                        label="Check again / Resume"
                        loading={props.openAiCodexResumeInFlight}
                        onClick={props.onResumeAfterOpenAiCodexRepair}
                      />
                    ) : null}
                  </>
                ) : (
                  <>
                    {props.session.retryPrompt !== undefined &&
                    props.session.runtimeBacked ? (
                      <IconButton
                        icon={RotateCcw}
                        label="Retry prompt"
                        onClick={props.onRetrySession}
                      />
                    ) : null}
                    {props.session.sessionFile !== undefined ? (
                      <IconButton
                        icon={History}
                        label="Reopen saved session"
                        onClick={props.onRecoverSession}
                      />
                    ) : null}
                  </>
                )}
                <IconButton
                  icon={Copy}
                  label="Copy diagnostics"
                  onClick={props.onCopyDiagnostics}
                />
              </div>
            </div>
          ) : null}
          {props.session.status === "waiting" ? (
            <div className="state-banner waiting">
              This session is waiting for user input.
            </div>
          ) : null}

          {props.showAttachmentExamples ? <AttachmentExampleStrip /> : null}

          {(props.session.pendingExtensionUiRequests ?? []).map((request) => (
            <ExtensionUiCard
              key={request.id}
              request={request}
              onRespond={props.onRespondToExtensionUi}
            />
          ))}

          {presentationItems.map((item) => {
            if (item.kind === "activity") {
              return (
                <AgentActivityGroup
                  key={item.id}
                  group={item}
                  open={isActivityOpen(item)}
                  onGroupFocus={() => handleActivityFocus(item.id)}
                  onGroupSummaryClick={(event) =>
                    handleActivitySummaryClick(
                      item.id,
                      isActivityOpen(item),
                      event,
                    )
                  }
                  onGroupSummaryKeyDown={(event) =>
                    handleActivitySummaryKeyDown(
                      item.id,
                      isActivityOpen(item),
                      event,
                    )
                  }
                  onGroupToggle={handleActivityToggle}
                  onDetailsSummaryClick={handleTimelineDetailsSummaryClick}
                  onDetailsToggle={handleTimelineDetailsToggle}
                />
              );
            }

            return (
              <TimelineRow
                key={item.item.id}
                item={item.item}
                canSaveAnswer={props.session.runtimeBacked}
                onSaveAnswer={props.onSaveAnswer}
                onDetailsSummaryClick={handleTimelineDetailsSummaryClick}
                onDetailsToggle={handleTimelineDetailsToggle}
              />
            );
          })}
          {showPendingAgent ? (
            <PendingAgentRow session={props.session} />
          ) : null}
        </div>
      </div>
    </section>
  );
});

function hasActiveTimelineOutput(items: TimelineItem[]): boolean {
  return items.some(
    (item) =>
      (item.kind === "assistant" && item.streaming === true) ||
      (item.kind === "thinking" && item.streaming === true) ||
      (item.kind === "tool" && item.status === "running"),
  );
}

function PendingAgentRow(props: { session: SessionViewModel }): ReactElement {
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    const intervalId = window.setInterval(() => setNowMs(Date.now()), 1_000);
    return () => window.clearInterval(intervalId);
  }, []);

  const startedAt =
    props.session.workingStartedAtMs ?? props.session.updatedAtMs;
  const elapsedMs = Math.max(0, nowMs - startedAt);
  const showNoOutputNotice = elapsedMs >= NO_VISIBLE_OUTPUT_NOTICE_MS;
  const lastEvent = props.session.lastRuntimeEventLabel ?? "Prompt sent to Pi";

  return (
    <article className="timeline-row assistant-row pending-agent-row">
      <div className="assistant-avatar">π</div>
      <div className="assistant-message pending-agent-message">
        <span className="pending-agent-primary">
          <span className="spinner" aria-hidden="true" />
          <span>
            Agent is working… {formatElapsedSeconds(elapsedMs)} elapsed.
          </span>
        </span>
        <small>{lastEvent}</small>
        {showNoOutputNotice ? (
          <small>
            No visible output yet. Pi may still be thinking, waiting on the
            model, or running tools.
          </small>
        ) : null}
      </div>
    </article>
  );
}

function EmptyTimelineState(props: {
  status: SessionStatus;
  backendMode: "fake" | "real";
}): ReactElement {
  const copy =
    props.status === "waiting"
      ? "A pending input request will appear here once extension UI wiring exists."
      : props.backendMode === "real"
        ? "Send a prompt to the active real Pi session."
        : "Send a prompt to start a streamed assistant response.";

  return (
    <div className="empty-state">
      <div className="empty-icon">
        <SquarePen aria-hidden="true" size={28} strokeWidth={1.75} />
      </div>
      <h2>No messages yet</h2>
      <p>{copy}</p>
    </div>
  );
}

function ExtensionUiCard(props: {
  request: PendingExtensionUiRequest;
  onRespond(
    requestId: string,
    response: { confirmed: boolean } | { value: string } | { cancelled: true },
  ): Promise<void>;
}): ReactElement {
  const [value, setValue] = useState(props.request.prefill ?? "");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | undefined>();

  async function respond(
    response: { confirmed: boolean } | { value: string } | { cancelled: true },
  ): Promise<void> {
    setSubmitting(true);
    setError(undefined);
    try {
      await props.onRespond(props.request.id, response);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
      setSubmitting(false);
    }
  }

  return (
    <article
      className="extension-ui-card"
      aria-label={`Extension request: ${props.request.title}`}
    >
      <p className="eyebrow">Pi extension request</p>
      <h3>{props.request.title}</h3>
      {props.request.message ? <p>{props.request.message}</p> : null}
      {props.request.timeout !== undefined ? (
        <small>Pi owns this request timeout; answer before it expires.</small>
      ) : null}
      {props.request.method === "confirm" ? (
        <div className="extension-ui-actions">
          <IconButton
            icon={X}
            label="Decline"
            disabled={submitting}
            variant="outline"
            onClick={() => void respond({ confirmed: false })}
          />
          <IconButton
            icon={Check}
            label="Confirm"
            disabled={submitting}
            variant="solid"
            onClick={() => void respond({ confirmed: true })}
          />
        </div>
      ) : null}
      {props.request.method === "select" ? (
        <div className="extension-ui-actions">
          {(props.request.options ?? []).map((option) => (
            <Button
              key={option}
              disabled={submitting}
              onClick={() => void respond({ value: option })}
            >
              {option}
            </Button>
          ))}
          <IconButton
            icon={X}
            label="Cancel"
            disabled={submitting}
            onClick={() => void respond({ cancelled: true })}
          />
        </div>
      ) : null}
      {props.request.method === "input" || props.request.method === "editor" ? (
        <form
          className="extension-ui-form"
          onSubmit={(event) => {
            event.preventDefault();
            void respond({ value });
          }}
        >
          {props.request.method === "editor" ? (
            <textarea
              aria-label={`${props.request.title} value`}
              value={value}
              placeholder={props.request.placeholder}
              disabled={submitting}
              onChange={(event) => setValue(event.target.value)}
            />
          ) : (
            <input
              aria-label={`${props.request.title} value`}
              value={value}
              placeholder={props.request.placeholder}
              disabled={submitting}
              onChange={(event) => setValue(event.target.value)}
            />
          )}
          <div className="extension-ui-actions">
            <IconButton
              icon={X}
              label="Cancel"
              disabled={submitting}
              onClick={() => void respond({ cancelled: true })}
            />
            <IconButton
              icon={ArrowUp}
              label="Submit"
              loading={submitting}
              type="submit"
              variant="solid"
            />
          </div>
        </form>
      ) : null}
      {error ? (
        <p className="inline-error" role="alert">
          {error}
        </p>
      ) : null}
    </article>
  );
}

export function AgentActivityGroup(props: {
  group: Extract<TimelinePresentationItem, { kind: "activity" }>;
  open: boolean;
  onGroupFocus(): void;
  onGroupSummaryClick(event: ReactMouseEvent<HTMLElement>): void;
  onGroupSummaryKeyDown(event: KeyboardEvent<HTMLElement>): void;
  onGroupToggle(event: SyntheticEvent<HTMLDetailsElement>): void;
  onDetailsSummaryClick(event: ReactMouseEvent<HTMLElement>): void;
  onDetailsToggle(event: SyntheticEvent<HTMLDetailsElement>): void;
}): ReactElement {
  const { group } = props;
  const latest = latestActivityItem(group.items);
  const milestones = activityMilestones(group.items);
  const stateLabel = formatAgentActivityState(group.state);
  const stepCount = group.items.length;
  const milestoneCount = milestones.length;
  const ariaLabel = `Agent activity, ${milestoneCount} ${milestoneCount === 1 ? "milestone" : "milestones"} from ${stepCount} ${stepCount === 1 ? "step" : "steps"}, ${stateLabel}`;

  return (
    <article className={`agent-activity-row ${group.state}`}>
      <details
        className="agent-activity-group"
        open={props.open}
        onFocusCapture={() => {
          if (group.state !== "completed" && props.open) {
            props.onGroupFocus();
          }
        }}
        onToggle={props.onGroupToggle}
      >
        <summary
          aria-label={ariaLabel}
          onClick={props.onGroupSummaryClick}
          onKeyDown={props.onGroupSummaryKeyDown}
        >
          <ChevronRight
            aria-hidden="true"
            className="disclosure-chevron"
            size={16}
            strokeWidth={1.75}
          />
          <span className="agent-activity-copy">
            <span className="agent-activity-title">
              Agent activity · {formatInteger(milestoneCount)}{" "}
              {milestoneCount === 1 ? "milestone" : "milestones"}
            </span>
            {latest !== undefined ? (
              <span className="agent-activity-latest">
                Latest: {activitySemanticLabel(latest)}
              </span>
            ) : null}
          </span>
          <AgentActivityStatus state={group.state} />
        </summary>
        <ol className="agent-activity-steps" aria-label="Activity milestones">
          {milestones.map((milestone) => (
            <ActivityMilestoneRow
              key={milestone.id}
              milestone={milestone}
              onDetailsSummaryClick={props.onDetailsSummaryClick}
              onDetailsToggle={props.onDetailsToggle}
            />
          ))}
        </ol>
      </details>
    </article>
  );
}

function ActivityMilestoneRow(props: {
  milestone: ActivityMilestone;
  onDetailsSummaryClick(event: ReactMouseEvent<HTMLElement>): void;
  onDetailsToggle(event: SyntheticEvent<HTMLDetailsElement>): void;
}): ReactElement {
  const { milestone } = props;
  const visibleSubagent =
    milestone.items.length === 1 &&
    milestone.items[0]?.kind === "tool" &&
    milestone.items[0].subagentActivity !== undefined
      ? milestone.items[0]
      : undefined;
  const hasRawTrace = milestone.items.length > 0;

  return (
    <li className={`agent-activity-milestone ${milestone.state}`}>
      {visibleSubagent !== undefined ? (
        <>
          <div className="agent-activity-milestone-static">
            <ActivityMilestoneMark state={milestone.state} />
            <span>{activityMilestoneLabel(milestone)}</span>
            {milestone.state === "error" ? (
              <span className="agent-activity-error-label">Failed</span>
            ) : null}
          </div>
          <ol
            className="agent-activity-raw-trace"
            aria-label={`${activityMilestoneLabel(milestone)} activity`}
          >
            <AgentActivityStep
              item={visibleSubagent}
              onDetailsSummaryClick={props.onDetailsSummaryClick}
              onDetailsToggle={props.onDetailsToggle}
            />
          </ol>
        </>
      ) : hasRawTrace ? (
        <details onToggle={props.onDetailsToggle}>
          <summary onClick={props.onDetailsSummaryClick}>
            <ActivityMilestoneMark state={milestone.state} />
            <span>{activityMilestoneLabel(milestone)}</span>
            {milestone.state === "error" ? (
              <span className="agent-activity-error-label">Failed</span>
            ) : null}
            <ChevronRight
              aria-hidden="true"
              className="disclosure-chevron"
              size={16}
              strokeWidth={1.75}
            />
          </summary>
          <ol
            className="agent-activity-raw-trace"
            aria-label={`${activityMilestoneLabel(milestone)} raw trace`}
          >
            {milestone.items.map((item) => (
              <AgentActivityStep
                item={item}
                key={item.id}
                onDetailsSummaryClick={props.onDetailsSummaryClick}
                onDetailsToggle={props.onDetailsToggle}
              />
            ))}
          </ol>
        </details>
      ) : (
        <div className="agent-activity-milestone-static">
          <ActivityMilestoneMark state={milestone.state} />
          <span>{activityMilestoneLabel(milestone)}</span>
        </div>
      )}
    </li>
  );
}

function ActivityMilestoneMark(props: {
  state: AgentActivityState;
}): ReactElement {
  return (
    <span
      className={`agent-activity-step-mark ${props.state}`}
      aria-hidden="true"
    >
      {props.state === "error" ? "!" : props.state === "running" ? "▶" : "✓"}
    </span>
  );
}

function AgentActivityStatus(props: {
  state: AgentActivityState;
}): ReactElement {
  const Icon =
    props.state === "running"
      ? LoaderCircle
      : props.state === "error"
        ? CircleAlert
        : Check;
  return (
    <span className={`agent-activity-status ${props.state}`}>
      <Icon aria-hidden="true" size={14} strokeWidth={1.75} />
      {formatAgentActivityState(props.state)}
    </span>
  );
}

function AgentActivityStep(props: {
  item: ActivityTimelineItem;
  onDetailsSummaryClick(event: ReactMouseEvent<HTMLElement>): void;
  onDetailsToggle(event: SyntheticEvent<HTMLDetailsElement>): void;
}): ReactElement {
  if (props.item.kind === "thinking") {
    return (
      <li className="agent-activity-step thinking">
        <details
          className="agent-activity-thinking"
          onToggle={props.onDetailsToggle}
        >
          <summary onClick={props.onDetailsSummaryClick}>
            <ActivityStepMark item={props.item} />
            <span>{activityStepLabel(props.item)}</span>
            <ChevronRight
              aria-hidden="true"
              className="disclosure-chevron"
              size={16}
              strokeWidth={1.75}
            />
          </summary>
          <p>{props.item.content}</p>
        </details>
      </li>
    );
  }

  const summary = activityStepSummary(props.item);
  if (props.item.subagentActivity !== undefined) {
    return (
      <li className="agent-activity-step tool">
        <article
          className={`tool-card agent-activity-tool-card subagent-tool-card ${props.item.status}`}
        >
          <div className="subagent-tool-header">
            <ActivityStepMark item={props.item} />
            <span className="tool-copy">
              <span className="tool-title">
                {activityStepLabel(props.item)}
              </span>
              {summary !== undefined ? (
                <span className="tool-summary">{summary}</span>
              ) : null}
            </span>
            <ToolStatus status={props.item.status} />
          </div>
          <SubagentActivityView activity={props.item.subagentActivity} />
          <details
            className="subagent-raw-details"
            onToggle={props.onDetailsToggle}
          >
            <summary onClick={props.onDetailsSummaryClick}>
              Input / Output
              <ChevronRight
                aria-hidden="true"
                className="disclosure-chevron"
                size={16}
                strokeWidth={1.75}
              />
            </summary>
            <ToolDetails item={props.item} />
          </details>
        </article>
      </li>
    );
  }

  return (
    <li className="agent-activity-step tool">
      <article
        className={`tool-card agent-activity-tool-card ${props.item.status}`}
      >
        <details onToggle={props.onDetailsToggle}>
          <summary onClick={props.onDetailsSummaryClick}>
            <ActivityStepMark item={props.item} />
            <span className="tool-copy">
              <span className="tool-title">
                {activityStepLabel(props.item)}
              </span>
              {summary !== undefined ? (
                <span className="tool-summary">{summary}</span>
              ) : null}
            </span>
            <ToolStatus status={props.item.status} />
            <ChevronRight
              aria-hidden="true"
              className="disclosure-chevron"
              size={16}
              strokeWidth={1.75}
            />
          </summary>
          <ToolDetails item={props.item} />
        </details>
      </article>
    </li>
  );
}

export function SubagentActivityView(props: {
  activity: SubagentActivity;
}): ReactElement {
  const hasActiveRecency = props.activity.children.some(
    (child) =>
      child.lastObservedAtMs !== undefined &&
      (child.state === "Waiting for activity" ||
        child.state === "Activity observed"),
  );
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    if (!hasActiveRecency) return;
    const intervalId = window.setInterval(() => setNowMs(Date.now()), 1_000);
    return () => window.clearInterval(intervalId);
  }, [hasActiveRecency]);

  return (
    <section
      className="subagent-activity"
      role="region"
      aria-label="Subagent activity"
    >
      <header className="subagent-activity-heading">
        <strong>
          {formatSubagentMode(props.activity.mode)} ·{" "}
          {formatInteger(props.activity.children.length)}{" "}
          {props.activity.children.length === 1 ? "task" : "tasks"}
        </strong>
        <span>Read-only activity</span>
      </header>
      <ol className="subagent-list" role="list">
        {props.activity.children.map((child) => (
          <SubagentActivityRow child={child} key={child.index} nowMs={nowMs} />
        ))}
      </ol>
    </section>
  );
}

function SubagentActivityRow(props: {
  child: SubagentActivityChild;
  nowMs: number;
}): ReactElement {
  const { child } = props;
  return (
    <li
      className={`subagent-row ${subagentStateClass(child.state)}`}
      role="listitem"
      data-subagent-index={child.index}
    >
      <div className="subagent-row-summary">
        <span className="subagent-identity">
          <strong>{child.agent}</strong>
          {child.step === undefined ? null : <small>Step {child.step}</small>}
        </span>
        <span className="subagent-state">{child.state}</span>
        <span className="subagent-task">{child.task}</span>
        {child.latest === undefined ? null : (
          <span className="subagent-latest">Latest: {child.latest}</span>
        )}
        {child.lastObservedAtMs === undefined ? null : (
          <span className="subagent-recency">
            Last observed{" "}
            {child.state === "Waiting for activity" ||
            child.state === "Activity observed" ? (
              formatSubagentRecency(child.lastObservedAtMs, props.nowMs)
            ) : (
              <time dateTime={new Date(child.lastObservedAtMs).toISOString()}>
                {new Date(child.lastObservedAtMs).toLocaleTimeString()}
              </time>
            )}
          </span>
        )}
        {subagentTelemetry(child).length === 0 ? null : (
          <span className="subagent-telemetry">
            {subagentTelemetry(child).join(" · ")}
          </span>
        )}
      </div>
      <details className="subagent-history">
        <summary>View activity</summary>
        {child.history.length === 0 ? (
          <p>No public activity has been observed.</p>
        ) : (
          <ol role="list">
            {child.history.map((item, index) => (
              <li className={item.kind} key={`${item.kind}-${index}`}>
                {item.kind === "tool" ? (
                  <>
                    <strong>Tool</strong> {item.label}
                  </>
                ) : item.kind === "error" ? (
                  <>
                    <strong>Error</strong> {item.text}
                  </>
                ) : (
                  item.text
                )}
              </li>
            ))}
          </ol>
        )}
      </details>
    </li>
  );
}

function formatSubagentMode(mode: SubagentActivity["mode"]): string {
  return mode === "single"
    ? "Single"
    : mode === "parallel"
      ? "Parallel"
      : "Chain";
}

function subagentStateClass(state: SubagentActivityChild["state"]): string {
  return state.toLowerCase().replace(/\s+/g, "-");
}

function formatSubagentRecency(observedAtMs: number, nowMs: number): string {
  const seconds = Math.max(0, Math.floor((nowMs - observedAtMs) / 1_000));
  if (seconds < 5) return "just now";
  if (seconds < 60) return `${seconds}s ago`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  return `${Math.floor(minutes / 60)}h ago`;
}

function subagentTelemetry(child: SubagentActivityChild): string[] {
  const telemetry: string[] = [];
  if (child.completedTurns !== undefined) {
    telemetry.push(
      `${formatInteger(child.completedTurns)} completed ${child.completedTurns === 1 ? "turn" : "turns"}`,
    );
  }
  if (child.usage?.totalTokens !== undefined) {
    telemetry.push(`${formatInteger(child.usage.totalTokens)} tokens`);
  }
  if (child.model !== undefined) telemetry.push(child.model);
  return telemetry;
}

function ToolDetails(props: {
  item: Extract<TimelineItem, { kind: "tool" }>;
}): ReactElement {
  const sections = props.item.detailSections;
  if (sections === undefined || sections.length === 0) {
    return (
      <pre>
        <AutolinkedText text={props.item.details} />
      </pre>
    );
  }

  return (
    <div className="tool-detail-sections">
      {sections.map((section, index) => (
        <section
          className={`tool-detail-section ${section.tone ?? "default"}`}
          key={`${section.title}-${index}`}
        >
          <h4>{section.title}</h4>
          <pre>
            <AutolinkedText text={section.content} />
          </pre>
        </section>
      ))}
    </div>
  );
}

function ActivityStepMark(props: { item: ActivityTimelineItem }): ReactElement {
  if (props.item.kind === "thinking") {
    return (
      <span
        className={`agent-activity-step-mark ${props.item.streaming === true ? "running" : "success"}`}
        aria-hidden="true"
      >
        {props.item.streaming === true ? "◌" : "✓"}
      </span>
    );
  }

  const mark =
    props.item.status === "running"
      ? "▶"
      : props.item.status === "error"
        ? "!"
        : "✓";
  return (
    <span
      className={`agent-activity-step-mark ${props.item.status}`}
      aria-hidden="true"
    >
      {mark}
    </span>
  );
}

function formatAgentActivityState(state: AgentActivityState): string {
  switch (state) {
    case "running":
      return "working";
    case "error":
      return "failed";
    case "completed":
      return "completed";
  }
}

function TimelineRow(props: {
  item: TimelineItem;
  canSaveAnswer: boolean;
  onSaveAnswer(
    item: Extract<TimelineItem, { kind: "assistant" }>,
    returnFocus: HTMLButtonElement,
  ): void;
  onDetailsSummaryClick(event: ReactMouseEvent<HTMLElement>): void;
  onDetailsToggle(event: SyntheticEvent<HTMLDetailsElement>): void;
}): ReactElement {
  if (props.item.kind === "user") {
    return (
      <article className="timeline-row user-row">
        <div className="bubble user-bubble">
          <p>
            <AutolinkedText text={props.item.content} />
          </p>
          {props.item.attachments ? (
            <TimelineAttachmentGrid attachments={props.item.attachments} />
          ) : null}
          <time>{props.item.createdAt}</time>
        </div>
      </article>
    );
  }

  if (props.item.kind === "intervention") {
    const accessibleLabel = interventionAccessibleLabel(props.item);
    return (
      <article
        aria-label={accessibleLabel}
        className={`timeline-row user-row intervention-row ${props.item.status}`}
        data-intervention-kind={props.item.interventionKind}
        data-intervention-status={props.item.status}
      >
        <div className="bubble user-bubble intervention-bubble">
          <div className="intervention-meta">
            <strong>You</strong>
            <span>{interventionTypeLabel(props.item.interventionKind)}</span>
            <span className="intervention-status">
              {interventionStatusLabel(props.item.status)}
            </span>
          </div>
          <p>
            <AutolinkedText text={props.item.content} />
          </p>
          {props.item.attachments ? (
            <TimelineAttachmentGrid attachments={props.item.attachments} />
          ) : null}
          {props.item.failureMessage ? (
            <small className="intervention-failure">
              {props.item.failureMessage}
            </small>
          ) : null}
          <time>{props.item.createdAt}</time>
        </div>
      </article>
    );
  }

  if (props.item.kind === "assistant") {
    const assistantItem = props.item;
    return (
      <article className="timeline-row assistant-row">
        <div className="assistant-avatar">π</div>
        <div className="assistant-message">
          <MarkdownView markdown={props.item.content} />
          {props.item.streaming === true ? (
            <span
              className="stream-caret"
              aria-label="Assistant is streaming"
            />
          ) : null}
          <div className="assistant-message-footer">
            <time>{props.item.createdAt}</time>
            {props.item.streaming === true || !props.canSaveAnswer ? null : (
              <Button
                className="save-answer-button"
                size="sm"
                onClick={(event) =>
                  props.onSaveAnswer(assistantItem, event.currentTarget)
                }
              >
                Save as output
              </Button>
            )}
          </div>
        </div>
      </article>
    );
  }

  if (props.item.kind === "thinking") {
    return (
      <article className="thinking-row">
        <details onToggle={props.onDetailsToggle}>
          <summary onClick={props.onDetailsSummaryClick}>
            <ChevronRight
              aria-hidden="true"
              className="disclosure-chevron"
              size={16}
              strokeWidth={1.75}
            />
            {props.item.streaming ? "Thinking…" : "Thought process"}
          </summary>
          <p>{props.item.content}</p>
        </details>
      </article>
    );
  }

  if (props.item.kind === "tool") {
    if (props.item.subagentActivity !== undefined) {
      return (
        <article
          className={`tool-card subagent-tool-card ${props.item.status}`}
        >
          <div className="subagent-tool-header">
            <span className="tool-copy">
              <span className="tool-title">{props.item.title}</span>
              <span className="tool-summary">{props.item.summary}</span>
            </span>
            <ToolStatus status={props.item.status} />
          </div>
          <SubagentActivityView activity={props.item.subagentActivity} />
          <details
            className="subagent-raw-details"
            onToggle={props.onDetailsToggle}
          >
            <summary onClick={props.onDetailsSummaryClick}>
              Input / Output
              <ChevronRight
                aria-hidden="true"
                className="disclosure-chevron"
                size={16}
                strokeWidth={1.75}
              />
            </summary>
            <ToolDetails item={props.item} />
          </details>
        </article>
      );
    }
    return (
      <article className={`tool-card ${props.item.status}`}>
        <details onToggle={props.onDetailsToggle}>
          <summary onClick={props.onDetailsSummaryClick}>
            <span className="tool-copy">
              <span className="tool-title">{props.item.title}</span>
              <span className="tool-summary">{props.item.summary}</span>
            </span>
            <ToolStatus status={props.item.status} />
            <ChevronRight
              aria-hidden="true"
              className="disclosure-chevron"
              size={16}
              strokeWidth={1.75}
            />
          </summary>
          <ToolDetails item={props.item} />
        </details>
      </article>
    );
  }

  return (
    <article
      className={`diagnostic-message ${props.item.tone}`}
      role={props.item.tone === "error" ? "alert" : undefined}
    >
      <strong>{props.item.tone === "error" ? "Error" : "Diagnostic"}</strong>
      <span>{props.item.content}</span>
    </article>
  );
}

function ToolStatus(props: {
  status: Extract<TimelineItem, { kind: "tool" }>["status"];
}): ReactElement {
  const icon =
    props.status === "running"
      ? LoaderCircle
      : props.status === "error"
        ? CircleAlert
        : props.status === "success"
          ? Check
          : Wrench;
  const Icon = icon;
  return (
    <span className={`tool-status ${props.status}`}>
      <Icon aria-hidden="true" size={14} strokeWidth={1.75} />
      {formatToolStatus(props.status)}
    </span>
  );
}

function TimelineAttachmentGrid(props: {
  attachments: TimelineAttachment[];
}): ReactElement {
  return (
    <div className="timeline-attachments" aria-label="Sent attachments">
      {props.attachments.map((attachment) => (
        <span className="timeline-attachment" key={attachment.id}>
          {attachment.previewDataUrl ? (
            <img src={attachment.previewDataUrl} alt={attachment.fileName} />
          ) : null}
          <span>
            <strong>{attachment.fileName}</strong>
            <em>
              {attachment.sendMode === "imageInput"
                ? (attachment.mimeType ?? "Image")
                : "Referenced path"}
            </em>
          </span>
        </span>
      ))}
    </div>
  );
}

export function MarkdownView(props: { markdown: string }): ReactElement {
  const parserRef = useRef<
    ReturnType<typeof createIncrementalMarkdownParser> | undefined
  >(undefined);
  if (parserRef.current === undefined) {
    parserRef.current = createIncrementalMarkdownParser();
  }
  const blocks = useMemo(
    () => parserRef.current!.parse(props.markdown),
    [props.markdown],
  );

  if (blocks.length === 0) {
    return <p className="stream-placeholder">Waiting for assistant output…</p>;
  }

  return (
    <div className="markdown-body">
      {blocks.map((block, index) => (
        <MarkdownBlockView block={block} key={`${block.type}-${index}`} />
      ))}
    </div>
  );
}

function MarkdownBlockView(props: { block: MarkdownBlock }): ReactElement {
  switch (props.block.type) {
    case "heading": {
      const HeadingTag = `h${props.block.level}` as "h1" | "h2" | "h3";
      return (
        <HeadingTag>
          <InlineTokens tokens={props.block.children} />
        </HeadingTag>
      );
    }
    case "list":
      return (
        <ul>
          {props.block.items.map((item, index) => (
            <li key={index}>
              <InlineTokens tokens={item} />
            </li>
          ))}
        </ul>
      );
    case "quote":
      return (
        <blockquote>
          <InlineTokens tokens={props.block.children} />
        </blockquote>
      );
    case "code":
      return (
        <pre>
          <code>{props.block.code}</code>
        </pre>
      );
    case "table": {
      const table = props.block;
      return (
        <div className="markdown-table-scroll">
          <table>
            <thead>
              <tr>
                {table.header.map((cell, index) => (
                  <th
                    key={index}
                    style={{ textAlign: table.alignments[index] }}
                  >
                    <InlineTokens tokens={cell} />
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {table.rows.map((row, rowIndex) => (
                <tr key={rowIndex}>
                  {row.map((cell, cellIndex) => (
                    <td
                      key={cellIndex}
                      style={{
                        textAlign: table.alignments[cellIndex],
                      }}
                    >
                      <InlineTokens tokens={cell} />
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    }
    case "paragraph":
      return (
        <p>
          <InlineTokens tokens={props.block.children} />
        </p>
      );
  }
}

export function AutolinkedText(props: { text: string }): ReactElement {
  const tokens = useMemo(
    () => parsePlainTextAutolinks(props.text),
    [props.text],
  );
  return <InlineTokens tokens={tokens} />;
}

function InlineTokens(props: { tokens: InlineToken[] }): ReactElement {
  return (
    <>
      {props.tokens.map((token, index) => {
        if (token.type === "code") {
          return <code key={index}>{token.text}</code>;
        }
        if (token.type === "strong") {
          return (
            <strong key={index}>
              <InlineTokens tokens={token.children} />
            </strong>
          );
        }
        if (token.type === "link") {
          return (
            <a
              href={token.href}
              key={index}
              onClick={(event) => {
                event.preventDefault();
                if (isAllowedExternalHref(token.href)) {
                  window.open(token.href, "_blank", "noopener,noreferrer");
                }
              }}
              rel="noreferrer"
              target="_blank"
            >
              {token.text}
            </a>
          );
        }
        return <span key={index}>{token.text}</span>;
      })}
    </>
  );
}

type MenuNavigationKey = "ArrowDown" | "ArrowUp" | "Home" | "End";

function Composer(props: {
  value: string;
  isWorking: boolean;
  status: SessionStatus;
  canSend: boolean;
  canSendTask: boolean;
  canIntervene: boolean;
  isPlanningTask: boolean;
  knownExtensionCommand: string | undefined;
  error: string | null;
  pendingSubmissionRecovery: PendingComposerSubmissionRecovery | undefined;
  attachments: AttachmentDraft[];
  slashOpen: boolean;
  slashCommands: SlashCommand[];
  selectedModel: ModelOption | undefined;
  backendLabel: string;
  realModels: ChatModelSummary[];
  activeRealModel: ChatModelSummary | undefined;
  realThinkingLevels: string[];
  selectedSession: SessionViewModel;
  configurationPending: boolean;
  configurationUncertain: boolean;
  allowAttachments: boolean;
  multitaskMode: "sequential" | "parallel" | undefined;
  multitaskTasks: MultitaskTaskSummary[];
  multitaskSettings: ParallelWorkerSettings;
  multitaskDestination: "parent" | "newTaskSession";
  workerOverrides: ParallelWorkerSettings;
  onSetPromptDestination(destination: "parent" | "newTaskSession"): void;
  onSetWorkerOverrides(overrides: ParallelWorkerSettings): void;
  onUpdateWorkerDefaults(settings: ParallelWorkerSettings): void;
  onToggleMultitask(): void;
  onChange(value: string): void;
  onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>): void;
  onDismissSlashPicker(): void;
  onSend(): void;
  onSteer(): void;
  onFollowUp(): void;
  onRunExtensionCommand(): void;
  onRecoverPendingSubmission(): void;
  onDiscardPendingSubmission(): void;
  onAbort(): void;
  onPickAttachments(): void;
  onImportDroppedFileAttachments(files: File[]): void;
  onImportImageAttachments(files: File[]): void;
  onSetModel(provider: string, modelId: string): void;
  onSetThinking(level: string): void;
  onRemoveAttachment(id: string): void;
  onSelectCommand(command: SlashCommand): void;
}): ReactElement {
  const selectedModelSupportsImages =
    props.selectedSession.backendMode === "real"
      ? realModelSupportsImages(props.activeRealModel)
      : Boolean(props.selectedModel?.supportsImages);
  const hasImageWarning =
    props.attachments.some((attachment) => attachment.kind === "image") &&
    !selectedModelSupportsImages;
  const selectedRealModel =
    props.activeRealModel ??
    (props.selectedSession.modelLabel === undefined &&
    props.realModels.length === 1
      ? props.realModels[0]
      : undefined);
  const [dragActive, setDragActive] = useState(false);
  const [activeCommandIndex, setActiveCommandIndex] = useState(0);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const slashPickerId = useId();
  const composerErrorId = useId();
  const isActionPending = isLifecycleTransition(props.status);
  const hasSlashCommands = props.slashCommands.length > 0;
  const selectedCommandIndex = hasSlashCommands
    ? Math.min(activeCommandIndex, props.slashCommands.length - 1)
    : -1;

  useEffect(() => {
    setActiveCommandIndex(0);
  }, [props.slashCommands, props.slashOpen]);

  function handleDrop(event: DragEvent<HTMLElement>): void {
    event.preventDefault();
    setDragActive(false);
    const files = Array.from(event.dataTransfer.files);
    if (files.length > 0) {
      const imageFiles = files.filter(isSupportedDroppedImage);
      const fileAttachments = files.filter(
        (file) => !isSupportedDroppedImage(file),
      );
      if (fileAttachments.length > 0) {
        props.onImportDroppedFileAttachments(fileAttachments);
      }
      if (imageFiles.length > 0) {
        props.onImportImageAttachments(imageFiles);
      }
    }
  }

  function selectSlashCommand(command: SlashCommand): void {
    props.onSelectCommand(command);
    textareaRef.current?.focus();
  }

  function handleTextareaKeyDown(
    event: KeyboardEvent<HTMLTextAreaElement>,
  ): void {
    if (props.slashOpen) {
      if (event.key === "Escape") {
        event.preventDefault();
        props.onDismissSlashPicker();
        return;
      }

      if (hasSlashCommands) {
        const nextCommandIndex = nextSlashCommandIndex(
          event.key,
          selectedCommandIndex,
          props.slashCommands.length,
        );
        if (nextCommandIndex !== undefined) {
          event.preventDefault();
          setActiveCommandIndex(nextCommandIndex);
          return;
        }
        if (event.key === "Enter" && !event.nativeEvent.isComposing) {
          event.preventDefault();
          const command = props.slashCommands[selectedCommandIndex];
          if (command !== undefined) {
            selectSlashCommand(command);
          }
          return;
        }
      }
    }

    props.onKeyDown(event);
  }

  function handlePaste(event: ClipboardEvent<HTMLTextAreaElement>): void {
    importPastedImageAttachments(
      Array.from(event.clipboardData.files),
      () => event.preventDefault(),
      props.onImportImageAttachments,
    );
  }

  return (
    <footer
      className={`composer ${dragActive ? "drag-active" : ""}`}
      aria-label="Prompt composer"
      onDragEnter={(event) => {
        event.preventDefault();
        setDragActive(true);
      }}
      onDragOver={(event) => {
        event.preventDefault();
      }}
      onDragLeave={(event) => {
        if (event.currentTarget === event.target) {
          setDragActive(false);
        }
      }}
      onDrop={handleDrop}
    >
      <div className="composer-input-wrap">
        {props.allowAttachments && props.attachments.length > 0 ? (
          <AttachmentChipRow
            attachments={props.attachments}
            disabled={isActionPending}
            onRemove={props.onRemoveAttachment}
          />
        ) : null}
        <textarea
          aria-label="Prompt text"
          aria-activedescendant={
            props.slashOpen && selectedCommandIndex >= 0
              ? `${slashPickerId}-option-${selectedCommandIndex}`
              : undefined
          }
          aria-autocomplete="list"
          aria-controls={props.slashOpen ? slashPickerId : undefined}
          aria-describedby={props.error !== null ? composerErrorId : undefined}
          aria-expanded={props.slashOpen}
          aria-invalid={props.error !== null ? true : undefined}
          role="combobox"
          ref={textareaRef}
          onChange={(event) => {
            props.onChange(event.target.value);
          }}
          onKeyDown={handleTextareaKeyDown}
          onPaste={handlePaste}
          disabled={isActionPending}
          placeholder="Ask Pi…"
          rows={2}
          value={props.value}
        />
        {props.slashOpen ? (
          <SlashPicker
            activeCommandIndex={selectedCommandIndex}
            commands={props.slashCommands}
            id={slashPickerId}
            onSelect={selectSlashCommand}
          />
        ) : null}
        <div className="composer-meta">
          <div className="composer-meta-controls">
            {props.allowAttachments ? (
              <IconButton
                className="attachment-button"
                icon={Paperclip}
                label="Add attachments"
                disabled={isActionPending}
                onClick={props.onPickAttachments}
              />
            ) : null}
            {props.multitaskMode !== undefined ? (
              <MultitaskControl
                tasks={props.multitaskTasks}
                enabled={!isActionPending}
                mode={props.multitaskMode}
                onClick={props.onToggleMultitask}
                title={`Turn ${props.multitaskMode === "parallel" ? "off" : "on"} multitasking`}
              />
            ) : props.selectedSession.runtimeBacked ? (
              <MultitaskControl
                tasks={[]}
                enabled={false}
                title="Loading multitasking mode"
                unavailableMessage="Loading multitasking mode"
              />
            ) : (
              <MultitaskControl
                tasks={[]}
                enabled={false}
                title="Start Pi with a prompt to enable multitasking"
                unavailableMessage="Start Pi with a prompt to enable multitasking"
              />
            )}
            {props.multitaskMode === "parallel" ? (
              <ParallelPromptSettings
                destination={props.multitaskDestination}
                defaults={props.multitaskSettings}
                models={props.realModels}
                thinkingLevels={props.realThinkingLevels}
                overrides={props.workerOverrides}
                onSetDestination={props.onSetPromptDestination}
                onOverrideModel={(model) =>
                  props.onSetWorkerOverrides({
                    ...props.workerOverrides,
                    ...(model ? { model } : { model: undefined }),
                    // A model change must reset incompatible thinking in the
                    // same state update. A second callback would use stale
                    // props and erase the newly selected model.
                    thinkingLevel: undefined,
                  })
                }
                onOverrideThinking={(thinkingLevel) =>
                  props.onSetWorkerOverrides({
                    ...props.workerOverrides,
                    ...(thinkingLevel
                      ? { thinkingLevel }
                      : { thinkingLevel: undefined }),
                  })
                }
                onUpdateDefaults={props.onUpdateWorkerDefaults}
              />
            ) : props.multitaskMode === "sequential" ? (
              <span className="parallel-prompt-settings__destination">
                Work in parent
              </span>
            ) : null}
            {props.selectedSession.backendMode === "real" ? (
              <PiModelThinkingMenu
                disabled={
                  isActionPending ||
                  props.configurationPending ||
                  props.configurationUncertain
                }
                models={props.realModels}
                selectedModel={selectedRealModel}
                selectedThinking={props.selectedSession.thinkingLevel}
                thinkingLevels={props.realThinkingLevels}
                onSelectModel={props.onSetModel}
                onSelectThinking={props.onSetThinking}
              />
            ) : null}
          </div>
          {props.pendingSubmissionRecovery !== undefined ? (
            <span
              className="composer-status composer-error"
              id={composerErrorId}
              role="alert"
            >
              A previous send may have been accepted. Check session history
              before recovering its text. It will not be resent automatically.
              <Button
                variant="subtle"
                onClick={props.onRecoverPendingSubmission}
              >
                Recover text after checking history
              </Button>
              <Button
                variant="subtle"
                onClick={props.onDiscardPendingSubmission}
              >
                Discard recovery after checking history
              </Button>
            </span>
          ) : props.error !== null ? (
            <span
              className="composer-status composer-error"
              id={composerErrorId}
              role="alert"
            >
              {props.error}
            </span>
          ) : props.configurationUncertain ? (
            <span className="composer-status composer-error" role="alert">
              Pi configuration is unconfirmed. Model and thinking changes stay
              disabled. Restart Pi Deck, then select the saved session to resume
              it with a fresh Pi runtime; the change will not be resent
              automatically.
            </span>
          ) : props.configurationPending ? (
            <span className="composer-status" role="status">
              Updating Pi configuration…
            </span>
          ) : isActionPending ? (
            <span className="composer-status">
              {statusLabel(props.status)} · waiting for Pi confirmation…
            </span>
          ) : props.knownExtensionCommand !== undefined ? (
            <span className="composer-status composer-error" role="alert">
              {props.knownExtensionCommand} is an extension command. It runs
              immediately and cannot be queued.
            </span>
          ) : props.isPlanningTask ? (
            <span className="composer-status" role="status">
              Planning parallel tasks…
            </span>
          ) : props.isWorking ? (
            <span className="composer-status">
              Working in {props.backendLabel}…
            </span>
          ) : hasImageWarning ? (
            <span className="composer-status composer-error" role="alert">
              Selected model does not support image input.
            </span>
          ) : null}
          <span className="composer-spacer" />
          <div className="composer-meta-actions">
            {props.isWorking ? (
              <>
                {props.canSendTask ? (
                  <IconButton
                    className="send-button"
                    icon={ArrowUp}
                    label="Plan task"
                    aria-keyshortcuts="Enter"
                    shortcut="Enter"
                    size="lg"
                    variant="solid"
                    disabled={props.knownExtensionCommand !== undefined}
                    onClick={props.onSend}
                  />
                ) : null}
                <IconButton
                  icon={CornerUpLeft}
                  label="Steer"
                  size="lg"
                  variant="solid"
                  disabled={
                    !props.canIntervene ||
                    props.knownExtensionCommand !== undefined
                  }
                  onClick={props.onSteer}
                />
                <IconButton
                  icon={ListPlus}
                  label="Follow-up"
                  variant="outline"
                  disabled={
                    !props.canIntervene ||
                    props.knownExtensionCommand !== undefined
                  }
                  onClick={props.onFollowUp}
                />
                {props.knownExtensionCommand !== undefined ? (
                  <IconButton
                    icon={Play}
                    label="Run command now"
                    variant="outline"
                    disabled={!props.canIntervene}
                    onClick={props.onRunExtensionCommand}
                  />
                ) : null}
                <IconButton
                  icon={Square}
                  label="Abort"
                  variant="danger"
                  onClick={props.onAbort}
                />
              </>
            ) : (
              <IconButton
                className="send-button"
                icon={ArrowUp}
                label="Send"
                aria-keyshortcuts="Enter"
                shortcut="Enter"
                size="lg"
                variant="solid"
                disabled={!props.canSend}
                onClick={props.onSend}
              />
            )}
          </div>
        </div>
      </div>
    </footer>
  );
}

function AttachmentExampleStrip(): ReactElement {
  return (
    <section
      className="attachment-examples"
      aria-label="Attachment state examples"
    >
      <strong>Attachment state examples (not selected)</strong>
      <div className="attachment-row">
        {fakeAttachmentFixture.map((attachment) => (
          <span
            key={attachment.id}
            className={`attachment-chip example ${attachment.status !== "ready" ? "bad" : ""}`}
          >
            <strong>{attachment.fileName}</strong>
            <em>
              {attachment.kind === "image"
                ? attachment.mimeType
                : "Referenced path"}
            </em>
            {attachment.outsideProject ? <small>Outside project</small> : null}
            {attachment.status !== "ready" ? (
              <small>{attachment.status}</small>
            ) : null}
            {attachment.warning ? <small>{attachment.warning}</small> : null}
          </span>
        ))}
      </div>
    </section>
  );
}

function AttachmentChipRow(props: {
  attachments: AttachmentDraft[];
  disabled?: boolean;
  onRemove(id: string): void;
}): ReactElement {
  if (props.attachments.length === 0) {
    return <></>;
  }

  return (
    <div className="attachment-row">
      {props.attachments.map((attachment) => (
        <span
          key={attachment.id}
          className={`attachment-chip ${attachment.status !== "ready" ? "bad" : ""}`}
        >
          {attachment.previewDataUrl ? (
            <img src={attachment.previewDataUrl} alt="" />
          ) : null}
          <strong>{attachment.fileName}</strong>
          <em>
            {attachment.kind === "image"
              ? attachment.mimeType
              : "Referenced path"}
          </em>
          {attachment.outsideProject ? <small>Outside project</small> : null}
          {attachment.warning ? <small>{attachment.warning}</small> : null}
          <IconButton
            icon={X}
            label={`Remove ${attachment.fileName}`}
            size="sm"
            disabled={props.disabled}
            onClick={() => props.onRemove(attachment.id)}
          />
        </span>
      ))}
    </div>
  );
}

function SlashPicker(props: {
  activeCommandIndex: number;
  commands: SlashCommand[];
  id: string;
  onSelect(command: SlashCommand): void;
}): ReactElement {
  return (
    <div
      className="slash-picker"
      id={props.id}
      role="listbox"
      aria-label="Slash command picker"
    >
      {props.commands.length === 0 ? (
        <p>
          No active-worker commands match. TUI-only commands are not listed.
        </p>
      ) : (
        props.commands.map((command, index) => (
          <Button
            aria-selected={index === props.activeCommandIndex}
            id={`${props.id}-option-${index}`}
            key={command.name}
            role="option"
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => props.onSelect(command)}
          >
            <strong>{command.name}</strong>
            <span>{command.description}</span>
            <small>{command.source}</small>
          </Button>
        ))
      )}
    </div>
  );
}

function fakeSessionsForWorkspace(workspace: WorkspaceRef): SessionViewModel[] {
  const workingDirectory = defaultWorkingDirectory(workspace);
  return initialSessions
    .filter((session) => session.id !== "session-active")
    .map((session) => ({
      ...session,
      workspaceId: workspace.id,
      project: workspace.name,
      projectPath: workingDirectory ?? session.projectPath,
      ...(workingDirectory === undefined ? {} : { workingDirectory }),
      ...(workspace.defaultProjectId === undefined
        ? {}
        : { projectId: workspace.defaultProjectId }),
    }));
}

function fixtureSession(
  id: string,
  title: string,
  baseState: BaseSessionState,
  overlayPatch: Partial<SessionOverlays> = {},
  lastError?: string,
): SessionViewModel {
  const status = toSessionStatus(baseState, overlayPatch);
  const session: SessionViewModel = {
    id,
    workspaceId: "local-demo-workspace",
    workingDirectory: "Local demo project",
    title,
    project: "pi-deck",
    projectPath: "Local demo project",
    subtitle: selectSidebarIndicator({
      baseState,
      overlays: { ...emptyOverlays, ...overlayPatch },
    }).label,
    status,
    updatedAt: formatRelativeTime(
      appStartedAt - Math.floor(Math.random() * 4_000_000),
    ),
    updatedAtMs: appStartedAt - Math.floor(Math.random() * 4_000_000),
    baseState,
    overlays: { ...emptyOverlays, ...overlayPatch },
    runtimeBacked: false,
    timeline: lastError
      ? [
          {
            id: `${id}-error`,
            kind: "diagnostic",
            tone: "error",
            content: lastError,
            createdAt: "18:02",
          },
        ]
      : [],
  };
  if (lastError) {
    session.lastError = lastError;
  }
  return session;
}

function toSessionStatus(
  baseState: BaseSessionState,
  overlays: Partial<SessionOverlays>,
): SessionStatus {
  if (baseState === "error") {
    return "error";
  }
  if (baseState === "waitingForInput" || overlays.needsUserInput === true) {
    return "waiting";
  }
  if (baseState === "attaching") {
    return "starting";
  }
  if (baseState === "working") {
    return "working";
  }
  return "idle";
}

function isLifecycleTransition(status: SessionStatus): boolean {
  return (
    status === "starting" ||
    status === "sending" ||
    status === "aborting" ||
    status === "reconnecting"
  );
}

function isSessionBusy(
  session: Pick<SessionViewModel, "status" | "overlays">,
): boolean {
  return (
    isLifecycleTransition(session.status) ||
    session.status === "working" ||
    session.status === "waiting" ||
    session.overlays.retrying
  );
}

function canSubmitTaskPrompt(
  session: Pick<SessionViewModel, "status" | "overlays">,
  promptDestination: PromptDestination,
  hasPendingTaskSubmission: boolean,
  draft: string,
  loadReady: boolean,
): boolean {
  return (
    promptDestination === "newTaskSession" &&
    !hasPendingTaskSubmission &&
    draft.trim().length > 0 &&
    session.status !== "waiting" &&
    !isLifecycleTransition(session.status) &&
    !session.overlays.retrying &&
    loadReady
  );
}

function shouldReconcileSession(session: SessionViewModel): boolean {
  return shouldReconcileSessionInDomain(session);
}

function reconcileSessionWithRuntimeStatus(
  session: SessionViewModel,
  status: ChatRuntimeStatus,
): SessionViewModel {
  return reconcileSessionWithRuntimeStatusInDomain(session, status, {
    backendLabel,
    appendInfoDiagnostic: (reconciled, content) =>
      appendDiagnostic(reconciled, { tone: "info", content }),
    now: Date.now,
  });
}

function updateSessionByRuntimeId(
  sessions: SessionViewModel[],
  runtimeId: string,
  update: (session: SessionViewModel) => SessionViewModel,
): SessionViewModel[] {
  const index = sessions.findIndex((session) => session.id === runtimeId);
  if (index < 0) {
    return sessions;
  }
  const current = sessions[index];
  if (current === undefined) {
    return sessions;
  }
  const updated = update(current);
  if (updated === current) {
    return sessions;
  }
  const next = sessions.slice();
  next[index] = updated;
  return next;
}

/** The durable synthesis receipt is transport metadata, not user-facing copy. */
function stripInternalSynthesisDeliveryMarker(value: string): string {
  return value.replace(/^<!-- pi-deck-synthesis-delivery:v1:[^\s]+ -->\n?/, "");
}

function getRuntimeEventErrorMessage(
  event: ChatRuntimeEvent,
): string | undefined {
  const directError =
    getString(event, "error") ??
    getString(event, "errorMessage") ??
    getString(event, "finalError") ??
    getString(event, "message");
  if (directError !== undefined) {
    return directError;
  }

  const assistantEvent = getRecord(event, "assistantMessageEvent");
  return (
    getErrorMessageFromRecord(getRecord(event, "error")) ??
    getAssistantMessageEventErrorMessage(assistantEvent) ??
    getAssistantMessageErrorMessage(getRecord(event, "message")) ??
    getAssistantMessageErrorMessage(getFinalAssistantMessage(event))
  );
}

function isAuthenticatedModelCompletion(event: ChatRuntimeEvent): boolean {
  const status = getString(event, "status");
  if (status === "aborted" || status === "error" || status === "failed") {
    return false;
  }
  return isSuccessfulOpenAiCodexTerminalCompletion(
    getFinalAssistantMessage(event),
  );
}

function isSuccessfulModelCompletion(event: ChatRuntimeEvent): boolean {
  const assistant = getFinalAssistantMessage(event);
  return assistant !== undefined
    ? isSuccessfulTerminalAssistantCompletion(assistant)
    : isSuccessfulTerminalStatus(getString(event, "status"));
}

function hasRuntimeEventError(event: ChatRuntimeEvent): boolean {
  const status = getString(event, "status");
  const assistantEvent = getRecord(event, "assistantMessageEvent");
  return (
    status === "error" ||
    status === "failed" ||
    hasDirectRuntimeEventError(event) ||
    isAssistantMessageEventFailure(assistantEvent) ||
    isErrorAssistantMessage(getRecord(event, "message")) ||
    isErrorAssistantMessage(getRecordFromRecord(assistantEvent, "error")) ||
    isErrorAssistantMessage(getFinalAssistantMessage(event))
  );
}

function hasDirectRuntimeEventError(event: ChatRuntimeEvent): boolean {
  return (
    getString(event, "error") !== undefined ||
    getString(event, "errorMessage") !== undefined ||
    getString(event, "finalError") !== undefined ||
    getString(event, "message") !== undefined ||
    getErrorMessageFromRecord(getRecord(event, "error")) !== undefined
  );
}

function isAssistantMessageEventFailure(
  assistantEvent: Record<string, unknown> | undefined,
): boolean {
  if (getStringFromRecord(assistantEvent, "type") !== "error") {
    return false;
  }
  return (
    getStringFromRecord(assistantEvent, "reason") !== "aborted" &&
    getStringFromRecord(
      getRecordFromRecord(assistantEvent, "error"),
      "stopReason",
    ) !== "aborted"
  );
}

function isErrorAssistantMessage(
  message: Record<string, unknown> | undefined,
): boolean {
  const stopReason = getStringFromRecord(message, "stopReason");
  return (
    stopReason !== "aborted" &&
    (stopReason === "error" ||
      getAssistantMessageErrorMessage(message) !== undefined)
  );
}

function getAssistantMessageEventErrorMessage(
  assistantEvent: Record<string, unknown> | undefined,
): string | undefined {
  return (
    getErrorMessageFromRecord(getRecordFromRecord(assistantEvent, "error")) ??
    getAssistantMessageErrorMessage(
      getRecordFromRecord(assistantEvent, "message"),
    ) ??
    getAssistantMessageErrorMessage(
      getRecordFromRecord(assistantEvent, "partial"),
    ) ??
    getStringFromRecord(assistantEvent, "errorMessage")
  );
}

function getAssistantMessageErrorMessage(
  message: Record<string, unknown> | undefined,
): string | undefined {
  return (
    getStringFromRecord(message, "errorMessage") ??
    getStringFromRecord(message, "error") ??
    getErrorMessageFromRecord(getRecordFromRecord(message, "error"))
  );
}

function getErrorMessageFromRecord(
  error: Record<string, unknown> | undefined,
): string | undefined {
  return (
    getStringFromRecord(error, "errorMessage") ??
    getStringFromRecord(error, "message") ??
    getStringFromRecord(error, "error")
  );
}

function getFinalAssistantMessage(
  event: ChatRuntimeEvent,
): Record<string, unknown> | undefined {
  const messages = getArray(event, "messages");
  if (messages === undefined) {
    return undefined;
  }

  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (!message || typeof message !== "object" || Array.isArray(message)) {
      continue;
    }
    const record = message as Record<string, unknown>;
    if (getStringFromRecord(record, "role") === "assistant") {
      return record;
    }
  }

  return undefined;
}

function getString(event: ChatRuntimeEvent, key: string): string | undefined {
  const value = getUnknown(event, key);
  return typeof value === "string" ? value : undefined;
}

function getRecord(
  event: ChatRuntimeEvent,
  key: string,
): Record<string, unknown> | undefined {
  const value = getUnknown(event, key);
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function getStringFromRecord(
  record: Record<string, unknown> | undefined,
  key: string,
): string | undefined {
  const value = record?.[key];
  return typeof value === "string" ? value : undefined;
}

function getRecordFromRecord(
  record: Record<string, unknown> | undefined,
  key: string,
): Record<string, unknown> | undefined {
  return recordFromUnknown(record?.[key]);
}

function getNumberFromRecord(
  record: Record<string, unknown> | undefined,
  key: string,
): number | undefined {
  const value = record?.[key];
  return typeof value === "number" && Number.isFinite(value)
    ? value
    : undefined;
}

function recordFromUnknown(
  value: unknown,
): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function stringFromUnknown(value: unknown): string | undefined {
  if (typeof value === "string") {
    return value;
  }
  if (value && typeof value === "object" && !Array.isArray(value)) {
    return undefined;
  }
  return value === undefined || value === null ? undefined : String(value);
}

function firstString(...values: Array<string | undefined>): string | undefined {
  return values.find((value) => value !== undefined);
}

function firstNumber(...values: Array<number | undefined>): number | undefined {
  return values.find((value) => value !== undefined);
}

function getArray(event: ChatRuntimeEvent, key: string): unknown[] | undefined {
  const value = getUnknown(event, key);
  return Array.isArray(value) ? value : undefined;
}

function getNumber(event: ChatRuntimeEvent, key: string): number | undefined {
  const value = getUnknown(event, key);
  return typeof value === "number" && Number.isFinite(value)
    ? value
    : undefined;
}

function getBoolean(event: ChatRuntimeEvent, key: string): boolean | undefined {
  const value = getUnknown(event, key);
  return typeof value === "boolean" ? value : undefined;
}

function getUnknown(event: ChatRuntimeEvent, key: string): unknown {
  return (event as Record<string, unknown>)[key];
}

function isSupportedDroppedImage(file: File): boolean {
  return new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]).has(
    file.type,
  );
}

function importPastedImageAttachments(
  files: readonly File[],
  preventDefault: () => void,
  importImages: (files: File[]) => void,
): void {
  const imageFiles = files.filter(isSupportedDroppedImage);
  if (imageFiles.length === 0) return;
  preventDefault();
  importImages(imageFiles);
}

async function readDroppedImageFile(file: File): Promise<{
  fileName: string;
  mimeType: string;
  size: number;
  dataBase64: string;
}> {
  const dataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.addEventListener("load", () => {
      if (typeof reader.result === "string") {
        resolve(reader.result);
      } else {
        reject(new Error("Failed to read image data."));
      }
    });
    reader.addEventListener("error", () => reject(reader.error));
    reader.readAsDataURL(file);
  });
  const [, dataBase64] = dataUrl.split(",", 2);
  if (!dataBase64) {
    throw new Error("Failed to decode image data.");
  }
  return {
    fileName: file.name || `dropped-image-${Date.now()}`,
    mimeType: file.type,
    size: file.size,
    dataBase64,
  };
}

function statusLabel(status: SessionStatus): string {
  switch (status) {
    case "starting":
      return "Starting";
    case "sending":
      return "Sending";
    case "working":
      return "Working";
    case "aborting":
      return "Aborting";
    case "reconnecting":
      return "Reconnecting";
    case "waiting":
      return "Needs input";
    case "error":
      return "Error";
    case "idle":
      return "Idle";
  }
}

function loadSidebarVisiblePreference(): boolean {
  return globalThis.localStorage?.getItem("piDeck.sidebarVisible") !== "false";
}

function saveSidebarVisiblePreference(value: boolean): void {
  globalThis.localStorage?.setItem("piDeck.sidebarVisible", String(value));
}

function loadUsageStatsVisiblePreference(): boolean {
  return (
    globalThis.localStorage?.getItem("piDeck.usageStatsVisible") === "true"
  );
}

function saveUsageStatsVisiblePreference(value: boolean): void {
  globalThis.localStorage?.setItem("piDeck.usageStatsVisible", String(value));
}

function formatMessageTime(timestamp: number | undefined): string {
  if (timestamp === undefined) {
    return formatTime();
  }
  const date = new Date(
    timestamp > 10_000_000_000 ? timestamp : timestamp * 1000,
  );
  return new Intl.DateTimeFormat(undefined, {
    hour: "2-digit",
    minute: "2-digit",
  }).format(date);
}

function formatTime(): string {
  return new Intl.DateTimeFormat(undefined, {
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date());
}

function formatElapsedSeconds(elapsedMs: number): string {
  const seconds = Math.max(0, Math.floor(elapsedMs / 1_000));
  if (seconds < 60) {
    return `${seconds}s`;
  }
  const minutes = Math.floor(seconds / 60);
  return `${minutes}m ${seconds % 60}s`;
}

function formatRelativeTime(timestamp: number): string {
  const minutes = Math.max(1, Math.round((Date.now() - timestamp) / 60_000));
  if (minutes < 60) {
    return `${minutes}m ago`;
  }
  const hours = Math.round(minutes / 60);
  if (hours < 24) {
    return `${hours}h ago`;
  }
  const days = Math.round(hours / 24);
  return `${days}d ago`;
}

function formatReadableTimestamp(timestamp: number): string {
  return new Intl.DateTimeFormat(undefined, {
    year: "2-digit",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(timestamp));
}

function formatContextUsage(stats: UsageStats): string {
  if (stats.contextUsedTokens === undefined) {
    return stats.contextWindowTokens === undefined
      ? "unknown"
      : `unknown / ${formatInteger(stats.contextWindowTokens)}`;
  }
  if (
    stats.contextWindowTokens === undefined ||
    stats.contextWindowTokens <= 0
  ) {
    return formatInteger(stats.contextUsedTokens);
  }
  const percent = Math.min(
    999,
    Math.round((stats.contextUsedTokens / stats.contextWindowTokens) * 100),
  );
  return `${formatInteger(stats.contextUsedTokens)} / ${formatInteger(stats.contextWindowTokens)} (${percent}%)`;
}

function formatInteger(value: number): string {
  return new Intl.NumberFormat(undefined, { maximumFractionDigits: 0 }).format(
    value,
  );
}

function formatTokenPair(
  first: number | undefined,
  second: number | undefined,
  firstLabel: string,
  secondLabel: string,
): string {
  if (first === undefined && second === undefined) return "unavailable";
  return `${first === undefined ? "unavailable" : formatInteger(first)} ${firstLabel} / ${second === undefined ? "unavailable" : formatInteger(second)} ${secondLabel}`;
}

function formatCurrency(value: number | undefined): string {
  if (value === undefined) {
    return "unavailable";
  }
  return new Intl.NumberFormat(undefined, {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: value < 0.01 ? 4 : 2,
    maximumFractionDigits: value < 0.01 ? 4 : 2,
  }).format(value);
}

function createId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

function processCwdPlaceholder(mode: "fake" | "real"): string {
  return mode === "real"
    ? "Real Pi worker cwd unavailable"
    : "Local demo backend cwd unavailable";
}

function runtimeCapabilitiesFor(
  capabilitiesByRuntime: RuntimeCapabilitiesById,
  runtimeId: string,
): RuntimeCapabilities {
  return capabilitiesByRuntime[runtimeId] ?? {};
}

function updateRuntimeCapabilities(
  capabilitiesByRuntime: RuntimeCapabilitiesById,
  runtimeId: string,
  update: RuntimeCapabilities,
): RuntimeCapabilitiesById {
  return {
    ...capabilitiesByRuntime,
    [runtimeId]: {
      ...runtimeCapabilitiesFor(capabilitiesByRuntime, runtimeId),
      ...update,
    },
  };
}

export function findKnownExtensionCommand(
  text: string,
  commands: SlashCommand[],
): string | undefined {
  const command = text.trimStart().split(/\s+/, 1)[0];
  if (!command?.startsWith("/")) {
    return undefined;
  }
  const normalized = command.slice(1);
  return commands.find(
    (item) =>
      item.source === "extension" &&
      item.name.replace(/^\//, "") === normalized,
  )?.name;
}

function initialDraftMultitaskState(runtimeId: string): MultitaskStateEvent {
  return {
    runtimeId,
    mode: "sequential",
    settings: {},
    activeCount: 0,
    activeLimit: 10,
    tasks: [],
  };
}

function workflowOccurrenceSessionReference(
  occurrence: CanonicalNodeOccurrence,
): { runtimeId?: string | undefined; sessionFile?: string | undefined } {
  return {
    ...(occurrence.runtimeId === undefined
      ? {}
      : { runtimeId: occurrence.runtimeId }),
    ...(occurrence.sessionFile === undefined
      ? {}
      : { sessionFile: occurrence.sessionFile }),
  };
}

export const __rendererTestHooks = {
  initialDraftMultitaskState,
  sessionFromSnapshot,
  sessionFromSummary,
  formatSavedSessionRelativeTime,
  savedSessionTimeDescription,
  fakeSessionsForWorkspace,
  workflowOccurrenceSessionReference,
  executeCanonicalWorkflowMutation,
  upsertRuntimeSession,
  mergeSessionUsageFromSnapshot,
  composerDraftForSession,
  updateComposerDraft,
  clearComposerDraft,
  beginTaskSubmission,
  clearSubmittedTaskDraft,
  restoreFailedTaskDraft,
  shouldApplySubmissionResult,
  rejectedSubmissionTokensToRelease,
  mergePendingComposerRecoveries,
  restoreComposerDraftText,
  composerDraftPersistenceSnapshots,
  isEmptyComposerDraft,
  clearComposerDraftsForSessions,
  moveComposerDraft,
  hasComposerDraft,
  activitySourceSessions,
  activityInboxModelForPrimaryView,
  workspaceUsageRefreshRevision,
  activitySessionForItem,
  sessionForActivityItem,
  validateComposerInput,
  mergeAttachmentDrafts: (
    existing: AttachmentDraft[],
    incoming: AttachmentDraft[],
  ) => mergeAttachmentDrafts(existing, incoming).attachments,
  importPastedImageAttachments,
  isMissingSessionFileError,
  isDetachedRuntimeError,
  isSessionDeletable,
  forkSessionEligibility,
  canRenameSavedSession,
  canManageWorkspaceMembership,
  listProjectsIfAvailable,
  selectProjectIfAvailable,
  projectsForSwitcher,
  findKnownExtensionCommand,
  nextSlashCommandIndex,
  nextMenuItemIndex,
  buildRealSessionInbox,
  queueBadgeLabels,
  isSessionBusy,
  shouldReconcileSession,
  canSubmitTaskPrompt,
  reconcileSessionWithRuntimeStatus,
  mergeSessionUsageFromRuntimeStatus,
  updateSessionByRuntimeId,
  appendNonfatalDiagnostic,
  isPromptDeliveryUnconfirmedError,
  markPromptDeliveryUnconfirmed,
  settleFailedParentPromptSubmission,
  markPromptDeliveryFailed,
  eventHasUsageMetadata,
  currentSessionForSavedResume,
  resumedSessionForCurrentSavedRow,
  replaceResumedSession,
  removeSessionById,
  removeSessionsByIds,
  closeRuntimeInSessionState,
  savedSessionsForProject,
  savedSessionsForDeletedFiles,
  sessionDeletionConfirmation,
  sessionDeletionConfirmationMatches,
  sessionDeletionCleanupMatches,
  bulkDeletionConfirmation,
  bulkDeletionConfirmationMatches,
  deletionConfirmLabel,
  deletionConsequences,
  removeSavedSessionsForProject,
  replaceWorkspaceSavedRows,
  replaceWorkspaceTreeSavedRows,
  incomingRuntimeIdentityMigrations,
  migrateComposerDraftIdentities,
  mergeSessions,
  replaceWorkspaceDraft,
  initialWorkspaceDialogName,
  updateWorkspaceSessionLabels,
  archiveWorkspaceBlockReason,
  settleSequentialSessionImports,
  runBusyDialogTransaction,
  workingDirectoryForSession,
  runtimeCapabilitiesFor,
  updateRuntimeCapabilities,
  workflowModelChoicesFor,
  workflowThinkingChoicesFor,
  completeWorkflowBuilderSave,
  retainWorkflowBuilderSaveFailure,
  retainWorkflowBuilderDraft,
  withoutWorkflowBuilderEditor,
  agentWorkflowsForHome,
  activeWorkflowScopeChoices,
  workspaceRowsForProgressiveDisclosure,
  allWorkView,
  backToWorkView,
  defaultWorkspaceFor,
  newSessionWorkspaceOwnershipChoices,
  rehomeDraftSession,
  replaceSessionRouteId,
  sessionView,
  workflowPrimaryView,
  workOriginForPrimaryView,
  workScopeForNewSession,
  workspaceWorkView,
  workspaceForId,
  workspaceForSessionOwner,
  thinkingLevelsForModel,
  clampThinkingLevel,
  findComposerActiveRealModel,
  realModelSupportsImages,
  applyPiDefaultsToDraftSessions,
  draftModelConfigurationNeedsDiscovery,
  isCurrentWorkspaceModelConfigurationRequest,
  waitForLatestWorkspaceModelDiscovery,
  draftStartAttemptIsCurrent,
  recoverDraftStartFailure,
  modelDiscoveryRequestForWorkspace,
  draftSessionForWorkspace,
  draftSessionForProject,
  timelineBottomDistance,
  isScrolledNearBottom,
  shouldAutoFollowTimelineUpdate,
  timelineScrollDirectionForKey,
  timelineScrollOwnerAfterUserIntent,
  timelineScrollOwnerAfterScroll,
  timelineDetailsRevealScrollDelta,
  timelinePresentationItems,
  createTimelinePresentationProjector,
  getTimelineScrollMarker,
  activityMilestones,
  activityMilestoneLabel,
  formatAgentActivityState,
  shouldDefaultOpenActivityGroup,
  activitySemanticLabel,
  activityStepLabel,
  activityStepSummary,
  toolTimelineItemFromRuntimeEvent,
  toolDetailSectionsFromRuntimeEvent,
  shouldRefreshInterventionTranscript,
  normalizedSnapshotMessageId,
  timelineFromMessages,
  subagentArgsFromSnapshotMessages,
};
