import {
  app,
  BrowserWindow,
  dialog,
  nativeTheme,
  shell,
  session,
  nativeImage,
  webContents,
  type OpenDialogOptions,
} from "electron";
import { randomUUID } from "node:crypto";
import { constants as fsConstants } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { initializeMacOSDockIcon, resolveAppIconPath } from "./appIcon.js";
import { initializeAppIdentity } from "./appIdentity.js";
import {
  chatRuntimeHasActiveWork,
  consumeHiddenWindowDialogOutcome,
  QuitLifecycleCoordinator,
  RendererCrashRecovery,
  withTimeoutResult,
  type CrashRecoveryOutcome,
  type QuitActivitySummary,
  type QuitDialogOutcome,
  type QuitRequestSource,
} from "./appLifecycle.js";
import {
  appBootstrapStateSchema,
  appSettingsPatchSchema,
  appSettingsSchema,
  attachmentAssignOwnerRequestSchema,
  attachmentImportDroppedFilesRequestSchema,
  attachmentImportImageRequestSchema,
  attachmentPickerRequestSchema,
  attachmentReleaseOwnerRequestSchema,
  attachmentReleaseRequestSchema,
  chatAbortRequestSchema,
  chatCloseSessionRequestSchema,
  chatInterventionRequestSchema,
  chatCreateSessionRequestSchema,
  chatDeleteAllSessionsRequestSchema,
  chatDeleteAllSessionsResultSchema,
  chatDeleteSessionRequestSchema,
  chatDeleteSessionResultSchema,
  chatForkSessionRequestSchema,
  chatListCommandsRequestSchema,
  chatListCommandsResultSchema,
  chatListModelsRequestSchema,
  chatListModelsResultSchema,
  chatListSessionsRequestSchema,
  chatListSessionsResultSchema,
  chatMessageSchema,
  chatPromptRequestSchema,
  chatResumeSessionRequestSchema,
  chatRespondToExtensionUiRequestSchema,
  chatSetModelRequestSchema,
  chatSetThinkingRequestSchema,
  chatRuntimeEventSchema,
  chatRuntimeStatusRequestSchema,
  chatRuntimeStatusSchema,
  chatSnapshotRequestSchema,
  chatSnapshotSchema,
  diagnosticsSummarySchema,
  ipcChannels,
  noPayloadSchema,
  openPiCodexLoginResultSchema,
  pendingExtensionUiRequestSchema,
  pickAttachmentsResultSchema,
  pickProjectResultSchema,
  projectListResultSchema,
  projectSelectRequestSchema,
  savedAnswerDetailSchema,
  savedAnswerListRequestSchema,
  savedAnswerListResultSchema,
  savedAnswerReadRequestSchema,
  savedAnswerReviewRequestSchema,
  savedAnswerRevealRequestSchema,
  savedAnswerRevealResultSchema,
  savedAnswerSaveRequestSchema,
  savedAnswerSummarySchema,
  workspaceAddSessionRequestSchema,
  workspaceArchiveSessionRequestSchema,
  workspaceArchiveRequestSchema,
  workspaceCreateRequestSchema,
  workspaceListResultSchema,
  workspaceListSessionsRequestSchema,
  workspaceMoveSessionRequestSchema,
  workspaceUsageRequestSchema,
  workspaceUsageResultSchema,
  workspaceRemoveSessionRequestSchema,
  workspaceRenameSessionRequestSchema,
  workspaceRestoreSessionRequestSchema,
  workspaceRestoreRequestSchema,
  workspaceSelectRequestSchema,
  workspaceSessionMutationResultSchema,
  workspaceUpdateRequestSchema,
  multitaskModeRequestSchema,
  multitaskModeUpdateRequestSchema,
  multitaskSettingsRequestSchema,
  multitaskSettingsSchema,
  multitaskSettingsUpdateRequestSchema,
  multitaskStateEventSchema,
} from "../shared/ipcSchemas.js";
import {
  workflowApproveGateRequestSchema,
  workflowArchiveTemplateRequestSchema,
  workflowCreateTemplateRequestSchema,
  workflowDuplicateTemplateRequestSchema,
  workflowEventSchema,
  workflowGetRunRequestSchema,
  workflowGetTemplateRequestSchema,
  workflowListRunsRequestSchema,
  workflowRetryStepRequestSchema,
  workflowRetryConditionRequestSchema,
  workflowOverrideConditionRequestSchema,
  workflowRunListResultSchema,
  workflowRunSchema,
  workflowStartRunRequestSchema,
  workflowStopRunRequestSchema,
  workflowTemplateDefinitionSchema,
  workflowTemplateListResultSchema,
  workflowTemplateSchema,
  workflowUpdateTemplateRequestSchema,
} from "../shared/workflowSchemas.js";
import {
  canonicalWorkflowEventSchema,
  canonicalWorkflowGetRunRequestSchema,
  canonicalWorkflowHumanAnswerRequestSchema,
  canonicalWorkflowListRunsRequestSchema,
  workflowShutdownStatusRequestSchema,
  workflowShutdownStatusSchema,
  canonicalWorkflowOccurrenceRequestSchema,
  canonicalWorkflowRetryOccurrenceRequestSchema,
  canonicalWorkflowStartRunRequestSchema,
  canonicalWorkflowStopRunRequestSchema,
  workflowCreateRequestSchema,
  workflowDefinitionSchema,
  workflowGraphSnapshotRequestSchema,
  workflowGraphSnapshotSchema,
  workflowGraphSubscriptionRequestSchema,
  workflowListRequestSchema,
  workflowScopedDefinitionSchema,
  workflowRunEnvelopeSchema,
  workflowUpdateRequestSchema,
  type WorkflowRunEnvelope,
} from "../shared/agentWorkflowSchemas.js";
import { deriveWorkflowGraphSnapshot } from "./workflows/workflowGraphSnapshot.js";
import { WorkflowGraphSubscriptions } from "./workflows/workflowGraphSubscriptions.js";
import type {
  AppBootstrapState,
  AppSettings,
  AttachmentDraft,
  ChatCommandSummary,
  ChatDeleteAllSessionsResult,
  ChatDeleteSessionResult,
  ChatListCommandsResult,
  ChatListSessionsResult,
  ChatRespondToExtensionUiRequest,
  ChatRuntimeStatus,
  ChatSessionSummary,
  ChatSnapshot,
  PickAttachmentsResult,
  PendingExtensionUiRequestDto,
  ProjectRef,
  PickProjectResult,
  WorkspaceListResult,
  WorkspaceRef,
  WorkflowRun,
} from "../shared/types.js";
import { DiagnosticsService } from "./diagnostics/diagnostics.js";
import { acquireMetadataOwnership } from "./metadataOwnership.js";
import { SavedAnswerService } from "./outputs/savedAnswerService.js";
import { selectCompletedAssistantAnswer } from "./outputs/savedAnswerSelection.js";
import { ForkCleanupJournal } from "./forkCleanupJournal.js";
import { ExtensionUiRequestRegistry } from "./extensionUiRequestRegistry.js";
import { registerValidatedIpc } from "./ipc/registerIpc.js";
import { coercePreDispatchPromptError } from "./promptDeliveryErrors.js";
import {
  discoverPiModels,
  discoverPiRuntimeModelResponses,
  discoverPiRuntimeModels,
  recoverPiRuntimeModelDiscovery,
} from "./pi/modelDiscovery.js";
import { JsonlRpcNotificationTimeoutError } from "./pi/jsonlClient.js";
import { SinglePiAdapter } from "./pi/piAdapter.js";
import {
  runtimeTotalTokensFromSessionStats,
  runtimeUsageFromSources,
} from "./pi/runtimeUsage.js";
import { WorkerCapacity, WorkerCapacityError } from "./pi/workerCapacity.js";
import { selectAvailableRuntime } from "./runtimeSelection.js";
import {
  readPiSessionSummary,
  scanSessionRepository,
  validatePiSession,
  validatePiSessionFile,
} from "./pi/sessionRepository.js";
import type { PiMessage, PiState, PromptInput } from "./pi/types.js";
import {
  chatSnapshotPersistenceFields,
  deriveChatSnapshotMetadata,
} from "./chatSnapshotMetadata.js";
import { readChatSnapshotInputs } from "./chatSnapshotRead.js";
import { captureLoginShellEnv } from "./platform/piEnvironment.js";
import { openPiCodexLoginTerminal } from "./platform/openPiCodexLogin.js";
import type {
  AppPiSettings,
  EffectivePiConfigResult,
} from "./platform/piEnvironment.js";
import { RealChatLaunchConfigCache } from "./platform/realChatLaunchConfigCache.js";
import {
  buildContentSecurityPolicy,
  buildSecureWebPreferences,
  isAllowedExternalUrl,
  isCanonicalPathInside,
  shouldAllowNavigation,
} from "./security.js";
import { ProjectStore, resolvePiDeckHome } from "./projects/projectStore.js";
import {
  canonicalFilesystemPath,
  canonicalProjectPath,
  canonicalSessionFilePath,
  canonicalSessionFilePathSync,
} from "./filesystemIdentity.js";
import { startProgressiveStartup } from "./progressiveStartup.js";
import {
  WorkspaceStore,
  type WorkspaceRecord,
} from "./workspaces/workspaceStore.js";
import { recoverMissingWorkspaceSessionRefs } from "./workspaces/workspaceSessionRecovery.js";
import { WorkspaceUsageStore } from "./workspaces/workspaceUsage.js";
import { WorkspaceRuntimeLifecycleGate } from "./workspaceRuntimeLifecycleGate.js";
import { WorkspaceRuntimeShutdownTombstones } from "./workspaceRuntimeShutdownTombstones.js";
import {
  BlockedSessionCandidateTracker,
  enterSessionAttachmentTeardown,
  filterBlockedSessionCandidates,
  SessionAttachmentGate,
  SessionDiscoveryGate,
  type SessionAttachmentLease,
  type SessionDiscoveryKind,
} from "./sessionDiscoveryGate.js";
import {
  WorkflowRuntimeOwnershipRegistry,
  type WorkflowRuntimeOwnershipClaim,
  type WorkflowRuntimeOwnershipMetadata,
} from "./workflowRuntimeOwnership.js";
import {
  assertNoWorkflowRuntimesForReset,
  assertRuntimeNotWorkflowOwned as assertRuntimeNotWorkflowOwnedForRegistry,
  assertSessionFileNotWorkflowOwned as assertSessionFileNotWorkflowOwnedForRegistry,
  assertWorkspaceNotWorkflowOwned,
  chatSessionIsBusyForMutation,
  workflowRuntimeMutationBlockedMessage,
} from "./workflowRuntimeDestructiveGuards.js";
import { SettingsStore } from "./settings/settingsStore.js";
import { RuntimeConfigurationTransactionQueue } from "./runtimeConfigurationTransaction.js";
import {
  applyThemePreference,
  effectiveWindowBackground,
  updateWindowBackground,
} from "./theme.js";
import { formatCanonicalFileReference } from "./attachments.js";
import { MultitaskStateStore } from "./multitask/multitaskStateStore.js";
import {
  DelegationBridgeServer,
  type DelegateRequest,
} from "./multitask/delegationBridgeServer.js";
import {
  writeDeckDelegateAcceptanceHarness,
  writeDeckDelegateExtension,
  DECK_DELEGATE_CAPABILITY_ENV,
  DECK_DELEGATE_ENDPOINT_ENV,
  DECK_DELEGATE_PARENT_RUNTIME_ENV,
} from "./multitask/deckDelegateExtensionGenerator.js";
import {
  MultitaskSupervisor,
  type ChildWorkerCallbacks,
  type ParentTaskNotification,
} from "./multitask/multitaskSupervisor.js";
import { PersistedRuntimeResumeGuard } from "./multitask/persistedRuntimeResumeGuard.js";
import {
  TaskSessionOrchestrator,
  taskSessionProgressForWorkerEventType,
  taskSessionTelemetryForWorkerEventType,
  type PersistedTaskSessionTask,
  type TaskSessionLaunch,
  type TaskSessionWorkerSettings,
} from "./multitask/taskSessionOrchestrator.js";
import {
  matchesSynthesisDeliveryReceipt,
  type SynthesisDelivery,
} from "./multitask/taskSessionSynthesisDelivery.js";
import {
  boundedBestEffort,
  collectTaskSessionTerminalData,
} from "./multitask/taskSessionTerminalData.js";
import { TaskSessionMainStateStore } from "./multitask/taskSessionMainStateStore.js";
import {
  boundedParentContext,
  buildTaskSessionPlannerPrompt,
  fallbackTaskSessionPlan,
  parseTaskSessionPlannerResponse,
  resolveTaskSessionPlannerTimeoutMs,
  TASK_SESSION_PLANNER_MAX_TASKS,
} from "./multitask/taskSessionPlanner.js";
import {
  recordTaskSessionPromptAfterParentIdle,
  resolveTaskSessionPromptRecordTimeoutMs,
} from "./multitask/taskSessionParentRecorder.js";
import { deliverWithAttachmentConsumption } from "./attachmentDelivery.js";
import {
  approveWorkflowStep,
  createWorkflowRun,
  retryWorkflowStep,
  retryWorkflowCondition,
  overrideWorkflowCondition,
  stopWorkflowRun,
} from "./workflows/workflowEngine.js";
import {
  rehydrateWorkflowRuns as rehydratePersistedWorkflowRuns,
  rehydrateCanonicalWorkflowRuns,
} from "./workflows/workflowRehydration.js";
import { WorkflowStore } from "./workflows/workflowStore.js";
import { createWorkflowRoleRun } from "./workflows/agentWorkflowRuntime.js";
import { startCanonicalWorkflowRun } from "./workflows/canonicalWorkflowStart.js";
import {
  initializeWorkflows,
  requireAgentWorkflows,
  type WorkflowInitialization,
} from "./workflows/workflowAvailability.js";
import {
  WorkflowOccurrenceScheduler,
  WorkflowScheduler,
  type WorkflowRuntimeEvent,
  type WorkflowCloseResult,
  type WorkflowShutdownStatus,
} from "./workflows/workflowScheduler.js";
import { forwardWorkflowRuntimeEvent } from "./workflows/workflowRuntimeEventRouter.js";
import {
  AttachmentSelectionStore,
  type AttachmentSelectionEntry,
} from "./attachmentSelectionStore.js";
import {
  assertImagePromptPermitted,
  decodeImageBase64,
  inspectImage,
  MAX_IMAGE_BYTES,
  MAX_IMAGE_DIMENSION,
  type SupportedImageMimeType,
} from "./imagePolicy.js";
import {
  assertChatResumeWorkspaceOwnership,
  claimUnassignedChatResumeWorkspace,
  resolveChatCreationWorkspaceId,
  resolveChatResumeWorkspace,
  withChatResumeOwnershipTransaction,
} from "./chatWorkspaceOwnership.js";
import {
  authorizeRendererChatProject as authorizeChatSessionProject,
  projectForWorkspaceSession as projectForWorkspaceChatSession,
  requireOpenChatWorkspace,
  resolveChatCreationContext as resolveChatSessionCreationContext,
  resolveWorkspaceProject as resolveChatWorkspaceProject,
  resolveWorkspaceRepositoryProject as resolveChatWorkspaceRepositoryProject,
  type ChatSessionAccessPorts,
} from "./chatSessionAccess.js";

export { resolveChatCreationWorkspaceId } from "./chatWorkspaceOwnership.js";

const isDev = process.env.VITE_DEV_SERVER_URL !== undefined;

const managedRuntimeProjectId = "pi-deck:managed-runtime-context";
const managedRuntimeDirectoryName = "runtime-context";
const managedRuntimeProjectBrand = Symbol("managedRuntimeProject");

type ManagedRuntimeProjectRef = ProjectRef & {
  readonly [managedRuntimeProjectBrand]: true;
};

let mainWindow: BrowserWindow | undefined;
let settingsStore: SettingsStore | undefined;
let projectStore: ProjectStore | undefined;
let workspaceStore: WorkspaceStore | undefined;
let workspaceUsageStore: WorkspaceUsageStore | undefined;
let savedAnswerService: SavedAnswerService | undefined;
let forkCleanupJournal: ForkCleanupJournal | undefined;
let metadataOwnershipRelease: (() => Promise<void>) | undefined;
let workflowInitialization: WorkflowInitialization<WorkflowStore> | undefined;
const realChatLaunchConfigCache = new RealChatLaunchConfigCache();
let loginShellEnvCaptureCache:
  | {
      key: string;
      result: Awaited<ReturnType<typeof captureLoginShellEnv>>;
    }
  | undefined;
let diagnostics: DiagnosticsService | undefined;
let multitaskStateStore: MultitaskStateStore | undefined;
let taskSessionStateStore: TaskSessionMainStateStore | undefined;
// Snapshot reads happen often. A persisted session is rehydrated exactly once
// when attached; later reads must not close live private children.
const multitaskRuntimeResumeGuard = new PersistedRuntimeResumeGuard();
let delegationBridge: DelegationBridgeServer | undefined;
let delegationCredentials: { socketPath: string } | undefined;
let multitaskSupervisor:
  | MultitaskSupervisor<
      string,
      string,
      { close(): Promise<void>; provideInput(input: string): Promise<void> }
    >
  | undefined;
const delegateCalls = new Map<
  string,
  { connectionId: string; toolCallId: string }
>();
let nextDelegatedTaskNumber = 1;
let taskSessionOrchestrator:
  | TaskSessionOrchestrator<string, { close(): Promise<void> }>
  | undefined;
const taskSessionSettings = new Map<string, TaskSessionWorkerSettings>();
const taskSessionSynthesisTails = new Map<string, Promise<void>>();
type TaskSessionPlannerRun = {
  cancelled: boolean;
  cancel(): void;
  /** Resolves after terminal usage recording and private-worker close finish. */
  cleanup: Promise<void>;
  /** Gracefully end an active turn so its terminal usage remains observable. */
  abortWorker?: () => Promise<void>;
  closeWorker?: () => Promise<void>;
};
// Planner workers are not task-session workers, so they need their own parent
// ownership registry for close/delete races and allocation timeouts.
const taskSessionPlannerRuns = new Map<string, Set<TaskSessionPlannerRun>>();
let taskSessionPlannerWorkerObserver:
  | ((worker: ReturnType<SinglePiAdapter["createWorker"]>) => void)
  | undefined;
type ChatBackendMode = "fake" | "real";

let chatAdapter: SinglePiAdapter | undefined;
let chatAdapterPromise: Promise<SinglePiAdapter> | undefined;
let chatWorkerCapacity: WorkerCapacity | undefined;
let maxRunningWorkers = 1;
let chatRuntimeId: string | undefined;
let chatBackendMode: ChatBackendMode | undefined;
const chatRuntimeIds = new Set<string>();
const chatRuntimeModes = new Map<string, ChatBackendMode>();
// Both configuration fields share this per-runtime queue. This is the backend
// ordering boundary; renderer freshness checks cannot order IPC delivery.
const chatRuntimeConfigurationTransactions =
  new RuntimeConfigurationTransactionQueue();
const chatWorkerCwds = new Map<string, string>();
const chatRuntimeSessionFiles = new Map<string, string>();
const chatRuntimeProjectIds = new Map<string, string>();
const chatRuntimeWorkspaceIds = new Map<string, string>();
// A failed close remains archive-blocking until the old adapter confirms exit;
// the tracker also keeps that proof race-safe across reset teardown.
const chatRuntimeShutdownFailures = new WorkspaceRuntimeShutdownTombstones();
const chatSessionFileLocks = new Map<string, string>();
const chatSessionResumePromises = new Map<string, Promise<ChatSnapshot>>();
const chatSessionResumeWorkspaceIds = new Map<string, string>();
const chatSessionMutationReservations = new Set<string>();
// A failed fork keeps both source and target serialized until the child exit
// event has proved it cannot write either session any longer.
const retainedForkReservationFiles = new Set<string>();
type PendingFailedForkCleanup = {
  sourceSessionFile: string;
  transactionId: string;
  target?: {
    /** Canonical target path validated while the fork worker was still live. */
    sessionFile: string;
    /** Exact durable Pi identity observed for that canonical target. */
    sessionId: string;
    /** Canonical source path recorded in the target's native Pi header. */
    parentSession: string;
    /** Canonical repository directory used for live/restart-equivalent scans. */
    sessionDir: string;
    /** Same boundary persisted with the source reservation. */
    sourceReservationCreatedAtMs: number;
    workspaceId: string;
    projectId?: string;
    promoted: boolean;
    validationDiagnosticRecorded?: boolean;
  };
  exitConfirmed?: boolean;
  retryPromise?: Promise<void> | undefined;
  retryTimer?: NodeJS.Timeout | undefined;
};
const pendingFailedForkCleanups = new Map<string, PendingFailedForkCleanup>();
// worker_exit can precede a cancelled fork's catch continuation. Preserve that
// proof while its spawned-but-unregistered worker is still pending.
const confirmedPendingChatAttachmentExits = new Set<string>();
const chatWorkspaceMutationReservations = new Set<string>();
const workspaceRuntimeLifecycle = new WorkspaceRuntimeLifecycleGate();
const workflowRuntimeOwnership = new WorkflowRuntimeOwnershipRegistry();
// A single-delete transaction may detach Pi before filesystem removal commits.
// Its worker-exit event must not revoke retryable composer selections.
const attachmentPreservingRuntimeClosures = new Set<string>();
const extensionUiTimeoutGraceMs = 1_000;
const pendingExtensionUiRequests =
  new ExtensionUiRequestRegistry<PendingExtensionUiRequestDto>({
    timeoutGraceMs: extensionUiTimeoutGraceMs,
    onTimeout: (runtimeId, requestId) => {
      sendChatEventToRenderer({
        type: "extension_ui_request_timeout",
        runtimeId,
        requestId,
      });
    },
  });
let chatWorkerCreationTail: Promise<void> = Promise.resolve();
// Serializes every Pi session discovery/attach/fork registration transaction.
// The lock begins before native fork inventory and ends only after durable
// ownership plus runtime identity registration, eliminating inventory TOCTOU.
const chatSessionAttachmentGate = new SessionAttachmentGate();
const chatSessionDiscoveryGate = new SessionDiscoveryGate(
  chatSessionAttachmentGate,
);
// Reset/quit increment this before queueing their own attachment barrier. An
// operation that began before that boundary may unwind, but can never publish
// a runtime or durable target claim after it.
let chatSessionAttachmentGeneration = 0;
type ChatLifecyclePhase = "running" | "draining" | "replacing" | "stopped";
type ChatLifecycleOperation = {
  generation: number;
  cancelled: boolean;
  abortController: AbortController;
  completion: Promise<void>;
  complete: () => void;
};
// This is the single lifecycle transaction shared by ordinary creation,
// resume, fork, bootstrap model discovery, and reset replacement creation.
// A destructive boundary first
// cancels every operation in the current generation, then waits for each one
// and every spawned-but-unregistered worker before releasing the old adapter.
let chatLifecyclePhase: ChatLifecyclePhase = "running";
const chatLifecycleOperations = new Set<ChatLifecycleOperation>();
let chatLifecycleTeardownPromise: Promise<void> | undefined;
let activeChatReset: Promise<ChatSnapshot> | undefined;
let chatLifecycleStopRequested = false;
type PendingChatAttachmentWorker = {
  adapter: SinglePiAdapter;
  closePromise?: Promise<void>;
};
// A worker exists in its adapter immediately after spawn, before it is safe to
// put it in runtime maps. Keep that otherwise invisible interval owned so a
// destructive boundary can close and await it rather than orphaning Pi.
const pendingChatAttachmentWorkers = new Map<
  string,
  PendingChatAttachmentWorker
>();
let chatEventUnsubscribe: (() => void) | undefined;
let selectedRealProjectCwd: string | undefined;
let testProjectPickQueue: string[] | undefined;

let workflowScheduler: WorkflowScheduler | undefined;
let workflowOccurrenceScheduler: WorkflowOccurrenceScheduler | undefined;
let backendInitializationPromise: Promise<void> | undefined;
let backendInitializationPending = true;
const processStartedAtMs = Date.now();

const appLifecycle = new QuitLifecycleCoordinator({
  inspectActivity: inspectQuitActivity,
  confirmQuit: showActiveWorkQuitDialog,
  cleanup: async () => {
    await closeChatWorker({ shutdownWorkflowRuntimes: true });
    await metadataOwnershipRelease?.();
    metadataOwnershipRelease = undefined;
  },
  requestFinalQuit: () => app.quit(),
  recordDiagnostic: (message) => {
    diagnostics?.recordError(message);
    console.error(message);
  },
});

const rendererCrashRecovery = new RendererCrashRecovery({
  reloadRenderer: reloadMainRenderer,
  showFallback: showRendererRecoveryDialog,
  recreateRenderer: recreateMainWindowAfterCrash,
  stopWorkAndQuit: async () => {
    await appLifecycle.requestQuit("renderer-crash", { confirmed: true });
  },
  isStopping: () => appLifecycle.isStopping,
  recordDiagnostic: (message) => {
    diagnostics?.recordError(message);
    console.error(message);
  },
});

const maxImportedImageBytes = MAX_IMAGE_BYTES;
const maxPromptImages = 10;
const maxReferencedFileWarningBytes = 100 * 1024 * 1024;
const maxRetainedAttachmentPayloadBytes = 64 * 1024 * 1024;
const attachmentSelections = new AttachmentSelectionStore({
  // This is the encoded base64 string retained in main, not the decoded image
  // size. Keep it well below Electron's practical process-memory headroom.
  maxSelections: 100,
  maxRetainedBytes: maxRetainedAttachmentPayloadBytes,
  ttlMs: 10 * 60 * 1_000,
});

async function bootstrap(): Promise<void> {
  const userDataOverride = process.env.PI_DECK_USER_DATA_DIR;
  if (userDataOverride !== undefined && userDataOverride.trim().length > 0) {
    app.setPath("userData", path.resolve(userDataOverride));
  }

  initializeAppIdentity(app);
  await app.whenReady();

  if (process.platform === "darwin") {
    const dock = app.dock;
    if (dock) {
      initializeMacOSDockIcon({
        platform: process.platform,
        dock,
        iconPath: resolveAppIconPath({
          isDev,
          appPath: app.getAppPath(),
          mainDirectory: __dirname,
        }),
        nativeImage,
      });
    }
  }

  const diagnosticsService = new DiagnosticsService(
    app.getVersion(),
    app.getPath("userData"),
  );
  diagnostics = diagnosticsService;
  const settings = new SettingsStore(
    app.getPath("userData"),
    diagnosticsService,
  );
  settingsStore = settings;
  // Theme is the one persisted dependency that must precede first paint.
  await settings.loadIfNeeded();
  applyAppTheme(await settings.get());
  nativeTheme.on("updated", () => {
    updateWindowBackground(mainWindow, nativeTheme);
  });

  const piDeckHome = resolvePiDeckHome(process.env);
  const metadataOwnership = await acquireMetadataOwnership(piDeckHome);
  metadataOwnershipRelease = metadataOwnership.release;

  const projects = new ProjectStore(piDeckHome, diagnosticsService);
  projectStore = projects;
  const multitask = new MultitaskStateStore(app.getPath("userData"));
  multitaskStateStore = multitask;
  const taskSessions = new TaskSessionMainStateStore(
    app.getPath("userData"),
    diagnosticsService,
  );
  taskSessionStateStore = taskSessions;
  const workspacesStore = new WorkspaceStore(piDeckHome, diagnosticsService);
  workspaceStore = workspacesStore;
  const usageStore = new WorkspaceUsageStore(piDeckHome);
  workspaceUsageStore = usageStore;
  savedAnswerService = new SavedAnswerService(piDeckHome);
  const failedForkCleanup = new ForkCleanupJournal(
    piDeckHome,
    diagnosticsService,
  );
  forkCleanupJournal = failedForkCleanup;

  const startup = startProgressiveStartup({
    startedAtMs: processStartedAtMs,
    now: Date.now,
    schedule: (callback) => setImmediate(callback),
    prepareShell: () => {
      configureCsp();
      registerIpcHandlers(settings, diagnosticsService);
      createMainWindow();
      app.on("activate", () => {
        if (
          !appLifecycle.isStopping &&
          BrowserWindow.getAllWindows().length === 0
        ) {
          createMainWindow();
        }
      });
    },
    initializeBackend: async () => {
      await Promise.all([
        diagnosticsService.initialize(),
        multitask.loadIfNeeded(),
        taskSessions.loadIfNeeded(),
        projects.loadIfNeeded(),
        workspacesStore.loadIfNeeded(),
        usageStore.loadIfNeeded(),
        failedForkCleanup.loadIfNeeded(),
      ]);

      if (chatLifecycleStopRequested) return;
      const initializedWorkflows = await initializeWorkflows(async () => {
        const store = new WorkflowStore(piDeckHome, diagnosticsService);
        await store.loadIfNeeded();
        return store;
      });
      if (chatLifecycleStopRequested) return;
      workflowInitialization = initializedWorkflows;
      if (initializedWorkflows.status === "available") {
        workflowScheduler = createWorkflowScheduler(
          settings,
          diagnosticsService,
        );
        workflowOccurrenceScheduler = createWorkflowOccurrenceScheduler(
          settings,
          diagnosticsService,
        );
      } else {
        diagnosticsService.recordError(initializedWorkflows.diagnostic);
      }

      // Reconstruct target blocks from source-only reservations before legacy
      // migration or default-workspace bootstrap can adopt cached children.
      // Recovery only compensates after the recorded child PID is proved absent.
      await failedForkCleanup.recoverSourceTargetsAfterRestart(
        workspacesStore,
        projects,
      );
      // A durable target reservation can outlive a crash after its workspace
      // claim persisted but before fork registration committed. Remove only
      // that stale metadata; the journal continues to block the target.
      await failedForkCleanup.removeTargetRefsAfterRestart(
        workspacesStore,
        projects,
      );
      if (chatLifecycleStopRequested) return;
      const hadWorkspaceMetadata =
        (await workspacesStore.list()).workspaces.length > 0;
      if (chatLifecycleStopRequested) return;
      await migrateLegacyProjectsToWorkspaces();
      if (chatLifecycleStopRequested) return;
      await workspacesStore.ensureDefaultWorkspace({
        activate: !hadWorkspaceMetadata,
      });
      if (chatLifecycleStopRequested) return;
      await startDelegationBridge();
      if (chatLifecycleStopRequested) return;
      await ensureChatAdapter(settings, diagnosticsService);
      if (chatLifecycleStopRequested) return;
      await rehydrateWorkflowRuns();
    },
  });

  backendInitializationPromise = startup.backendReady
    .then((timings) => {
      if (process.env.PI_DECK_STARTUP_METRICS === "1") {
        console.info(
          `[startup] shell-ready=${timings.shellReadyMs}ms backend-ready=${timings.backendReadyMs}ms`,
        );
      }
    })
    .finally(() => {
      backendInitializationPending = false;
    });
  await backendInitializationPromise;
}

function createMainWindow(): BrowserWindow {
  const preloadPath = path.join(__dirname, "../preload/index.js");
  const window = new BrowserWindow({
    width: 1200,
    height: 800,
    minWidth: 900,
    minHeight: 600,
    title: "Pi Deck",
    icon: resolveAppIconPath({
      isDev,
      appPath: app.getAppPath(),
      mainDirectory: __dirname,
    }),
    backgroundColor: effectiveWindowBackground(nativeTheme),
    show: process.env.PI_DECK_E2E_HIDE_WINDOWS !== "1",
    webPreferences: buildSecureWebPreferences(preloadPath),
  });

  const appOrigin = isDev
    ? new URL(process.env.VITE_DEV_SERVER_URL as string).origin
    : "file://";

  mainWindow = window;

  window.webContents.setWindowOpenHandler(({ url }) => {
    if (isAllowedExternalUrl(url)) {
      void shell.openExternal(url);
    }
    return { action: "deny" };
  });

  window.webContents.on("will-navigate", (event, targetUrl) => {
    if (!shouldAllowNavigation(targetUrl, appOrigin)) {
      event.preventDefault();
      if (isAllowedExternalUrl(targetUrl)) {
        void shell.openExternal(targetUrl);
      }
    }
  });

  registerDevReloadShortcut(window);

  window.on("close", (event) => {
    if (appLifecycle.allowsExit || !isLastOpenWindow(window)) return;
    event.preventDefault();
    void appLifecycle.requestQuit("last-window");
  });

  window.on("closed", () => {
    if (mainWindow === window) mainWindow = undefined;
  });

  window.webContents.on("render-process-gone", (_event, details) => {
    if (
      appLifecycle.allowsExit ||
      window.isDestroyed() ||
      mainWindow !== window
    )
      return;
    void rendererCrashRecovery.handleCrash(
      `${details.reason} (exit code ${details.exitCode})`,
    );
  });

  if (isDev) {
    void window.loadURL(process.env.VITE_DEV_SERVER_URL as string);
  } else {
    void window.loadFile(path.join(__dirname, "../renderer/index.html"));
  }
  return window;
}

function isLastOpenWindow(window: BrowserWindow): boolean {
  return (
    BrowserWindow.getAllWindows().filter(
      (candidate) => !candidate.isDestroyed() && candidate !== window,
    ).length === 0
  );
}

function applyAppTheme(settings: AppSettings): void {
  applyThemePreference(nativeTheme, settings.theme);
  updateWindowBackground(mainWindow, nativeTheme);
}

function registerDevReloadShortcut(window: BrowserWindow): void {
  if (!isDev) {
    return;
  }

  window.webContents.on("before-input-event", (event, input) => {
    const isReloadKey = input.key.toLowerCase() === "r" || input.key === "F5";
    const hasReloadModifier = input.key === "F5" || input.meta || input.control;
    if (input.type !== "keyDown" || !isReloadKey || !hasReloadModifier) {
      return;
    }

    event.preventDefault();
    if (input.shift) {
      window.webContents.reloadIgnoringCache();
      return;
    }
    window.webContents.reload();
  });
}

function configureCsp(): void {
  const csp = buildContentSecurityPolicy(isDev);
  session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
    callback({
      responseHeaders: {
        ...details.responseHeaders,
        "Content-Security-Policy": [csp],
      },
    });
  });
}

function registerIpcHandlers(
  store: SettingsStore,
  diagnosticsService: DiagnosticsService,
): void {
  registerValidatedIpc({
    channel: ipcChannels.appGetVersion,
    requestSchema: noPayloadSchema,
    responseSchema: z.string(),
    diagnostics: diagnosticsService,
    handler: () => app.getVersion(),
  });

  registerValidatedIpc({
    channel: ipcChannels.appGetDiagnosticsSummary,
    requestSchema: noPayloadSchema,
    responseSchema: diagnosticsSummarySchema,
    diagnostics: diagnosticsService,
    handler: async () => diagnosticsService.getSummary(await store.get()),
  });

  registerValidatedIpc({
    channel: ipcChannels.appGetBootstrapState,
    requestSchema: noPayloadSchema,
    responseSchema: appBootstrapStateSchema,
    diagnostics: diagnosticsService,
    handler: async () => {
      const backendReady = backendInitializationPromise;
      if (backendReady === undefined) {
        throw new Error("Pi Deck backend initialization has not started.");
      }
      await backendReady;
      return getAppBootstrapState(store, diagnosticsService);
    },
  });

  registerValidatedIpc({
    channel: ipcChannels.appOpenPiCodexLogin,
    requestSchema: noPayloadSchema,
    responseSchema: openPiCodexLoginResultSchema,
    diagnostics: diagnosticsService,
    handler: async () => {
      if (resolveChatBackendMode() !== "real") {
        throw new Error(
          "Pi OpenAI Codex login is available when using real Pi.",
        );
      }
      const launch = await resolveRealChatLaunchConfig(store);
      await openPiCodexLoginTerminal({
        piBinary: launch.effective.config.piBinary,
        agentDir: launch.effective.config.agentDir,
      });
      return { opened: true };
    },
  });

  registerValidatedIpc({
    channel: ipcChannels.settingsGet,
    requestSchema: noPayloadSchema,
    responseSchema: appSettingsSchema,
    diagnostics: diagnosticsService,
    handler: async () => store.get(),
  });

  registerValidatedIpc({
    channel: ipcChannels.settingsUpdate,
    requestSchema: appSettingsPatchSchema,
    responseSchema: appSettingsSchema,
    diagnostics: diagnosticsService,
    handler: async (patch) => {
      const updated = await store.update(patch);
      applyAppTheme(updated);
      // App settings are an explicit configuration generation boundary.
      realChatLaunchConfigCache.clear();
      loginShellEnvCaptureCache = undefined;
      maxRunningWorkers = updated.maxRunningSessions;
      taskSessionOrchestrator?.scheduleAll();
      return updated;
    },
  });

  // Demo Slice chat bridge. Fake remains the default; PI_DECK_BACKEND=real
  // enables the narrow real `pi --mode rpc` vertical slice.
  registerValidatedIpc({
    channel: ipcChannels.chatGetSnapshot,
    requestSchema: chatSnapshotRequestSchema,
    responseSchema: chatSnapshotSchema,
    diagnostics: diagnosticsService,
    handler: async (request) =>
      getChatSnapshot(store, diagnosticsService, request?.runtimeId),
  });

  registerValidatedIpc({
    channel: ipcChannels.chatGetRuntimeStatus,
    requestSchema: chatRuntimeStatusRequestSchema,
    responseSchema: chatRuntimeStatusSchema,
    diagnostics: diagnosticsService,
    handler: async ({ runtimeId }) => getChatRuntimeStatus(runtimeId),
  });

  registerValidatedIpc({
    channel: ipcChannels.chatListSessions,
    requestSchema: chatListSessionsRequestSchema,
    responseSchema: chatListSessionsResultSchema,
    diagnostics: diagnosticsService,
    handler: async (request) =>
      request?.workspaceId
        ? listWorkspaceChatSessions(store, request.workspaceId)
        : listChatSessions(
            store,
            await authorizeRendererChatProject(request?.projectId),
          ),
  });

  registerValidatedIpc({
    channel: ipcChannels.chatResumeSession,
    requestSchema: chatResumeSessionRequestSchema,
    responseSchema: chatSnapshotSchema,
    diagnostics: diagnosticsService,
    handler: async ({ workspaceId, projectId, sessionFile }) =>
      withChatLifecycleOperation((lifecycleOperation) =>
        withChatResumeOwnershipTransaction({
          gate: chatSessionAttachmentGate,
          generation: lifecycleOperation.generation,
          assertActive: () =>
            assertChatLifecycleOperationActive(lifecycleOperation),
          assertAvailable: async () => {
            const canonical =
              (await safeRealpath(sessionFile)) ?? path.resolve(sessionFile);
            await assertForkCleanupTargetAvailable(canonical, "attached");
            if (
              chatSessionMutationReservations.has(canonical) ||
              chatSessionMutationReservations.has(path.resolve(sessionFile))
            ) {
              throw new Error("Session is already being changed.");
            }
          },
          operation: async (attachmentLease) => {
            if (workspaceId !== undefined) {
              // Explicit workspace requests retain their membership and
              // archived / unknown-workspace validation. A project hint must
              // not bypass it.
              const project = await projectForWorkspaceSession(
                workspaceId,
                sessionFile,
              );
              assertChatLifecycleOperationActive(lifecycleOperation);
              return resumeChatSession(
                store,
                diagnosticsService,
                sessionFile,
                project,
                workspaceId,
                { attachmentLease },
                lifecycleOperation,
              );
            }

            // Legacy ownership resolution, project authorization, validation,
            // and the eventual default claim are one transaction with startup
            // discovery. Whichever queued first establishes the durable owner.
            const requestedProject =
              await authorizeRendererChatProject(projectId);
            const ownership = await resolveChatResumeWorkspace(
              ensureWorkspaceStore(),
              sessionFile,
            );
            const project =
              ownership.source === "existing"
                ? await projectForWorkspaceSession(
                    ownership.workspaceId,
                    sessionFile,
                  )
                : (requestedProject ??
                  (resolveChatBackendMode() === "real"
                    ? await resolveWorkspaceProject(ownership.workspaceId)
                    : undefined));
            assertChatLifecycleOperationActive(lifecycleOperation);
            return resumeChatSession(
              store,
              diagnosticsService,
              sessionFile,
              project,
              ownership.workspaceId,
              {
                attachmentLease,
                ...(ownership.source === "default"
                  ? { claimUnassignedWorkspace: true }
                  : {}),
              },
              lifecycleOperation,
            );
          },
        }),
      ),
  });

  registerValidatedIpc({
    channel: ipcChannels.chatForkSession,
    requestSchema: chatForkSessionRequestSchema,
    responseSchema: chatSnapshotSchema,
    diagnostics: diagnosticsService,
    handler: async ({ workspaceId, sessionFile }) =>
      forkChatSession(store, diagnosticsService, sessionFile, workspaceId),
  });

  registerValidatedIpc({
    channel: ipcChannels.chatDeleteSession,
    requestSchema: chatDeleteSessionRequestSchema,
    responseSchema: chatDeleteSessionResultSchema,
    diagnostics: diagnosticsService,
    handler: async ({ workspaceId, projectId, sessionFile }) => {
      const project = workspaceId
        ? await projectForWorkspaceSession(workspaceId, sessionFile)
        : await authorizeRendererChatProject(projectId);
      return deleteChatSession(
        store,
        diagnosticsService,
        sessionFile,
        project,
        workspaceId,
      );
    },
  });

  registerValidatedIpc({
    channel: ipcChannels.chatDeleteAllSessions,
    requestSchema: chatDeleteAllSessionsRequestSchema,
    responseSchema: chatDeleteAllSessionsResultSchema,
    diagnostics: diagnosticsService,
    handler: async (request) =>
      request?.workspaceId
        ? deleteAllWorkspaceChatSessions(
            store,
            diagnosticsService,
            request.workspaceId,
          )
        : deleteAllChatSessions(
            store,
            diagnosticsService,
            await authorizeRendererChatProject(request?.projectId),
          ),
  });

  registerValidatedIpc({
    channel: ipcChannels.chatListModels,
    requestSchema: chatListModelsRequestSchema,
    responseSchema: chatListModelsResultSchema,
    diagnostics: diagnosticsService,
    handler: async ({ runtimeId, workspaceId, projectId }) =>
      listChatModels(
        store,
        diagnosticsService,
        runtimeId,
        workspaceId
          ? await resolveWorkspaceProject(workspaceId, projectId)
          : await authorizeRendererChatProject(projectId),
      ),
  });

  registerValidatedIpc({
    channel: ipcChannels.chatListCommands,
    requestSchema: chatListCommandsRequestSchema,
    responseSchema: chatListCommandsResultSchema,
    diagnostics: diagnosticsService,
    handler: async ({ runtimeId }) =>
      listChatCommands(store, diagnosticsService, runtimeId),
  });

  registerValidatedIpc({
    channel: ipcChannels.chatSetModel,
    requestSchema: chatSetModelRequestSchema,
    responseSchema: chatSnapshotSchema,
    diagnostics: diagnosticsService,
    handler: async ({ runtimeId, provider, modelId }) =>
      setChatModel(store, diagnosticsService, runtimeId, provider, modelId),
  });

  registerValidatedIpc({
    channel: ipcChannels.chatSetThinking,
    requestSchema: chatSetThinkingRequestSchema,
    responseSchema: chatSnapshotSchema,
    diagnostics: diagnosticsService,
    handler: async ({ runtimeId, level }) =>
      setChatThinking(store, diagnosticsService, runtimeId, level),
  });

  registerValidatedIpc({
    channel: ipcChannels.chatPrompt,
    requestSchema: chatPromptRequestSchema,
    responseSchema: z.void(),
    diagnostics: diagnosticsService,
    handler: async ({
      runtimeId,
      text,
      attachments,
      attachmentOwnerId,
      destination,
      workerOverrides,
    }) => {
      const adapter = await ensureChatAdapter(store, diagnosticsService);
      const activeRuntimeId = resolveActiveChatRuntimeId(adapter, runtimeId);
      if (destination === "newTaskSession") {
        const orchestrator = getTaskSessionOrchestrator(activeRuntimeId);
        if (orchestrator.state(activeRuntimeId).mode !== "parallel") {
          throw new Error(
            "New task sessions are available only in Parallel mode.",
          );
        }
        const taskAttachments = attachments ?? [];
        await deliverWithAttachmentConsumption({
          store: attachmentSelections,
          ownerId: attachmentOwnerId,
          selectedPathTokens: taskAttachments.map(
            (attachment) => attachment.selectedPathToken,
          ),
          deliver: async () => {
            const taskInput = await buildPromptInputWithImagePolicy(
              store,
              adapter,
              activeRuntimeId,
              text,
              taskAttachments,
              attachmentOwnerId,
            );
            await orchestrator.submit(
              activeRuntimeId,
              text,
              toTaskSessionSettings(workerOverrides),
              { input: taskInput } satisfies TaskSessionPromptRuntimeContext,
            );
            enqueueTaskSessionPromptRecord(adapter, activeRuntimeId, text);
          },
        });
        return undefined;
      }
      const promptAttachments = attachments ?? [];
      assertChatRuntimeSessionNotMutating(
        activeRuntimeId,
        "sending a prompt to it",
      );
      await deliverWithAttachmentConsumption({
        store: attachmentSelections,
        ownerId: attachmentOwnerId,
        selectedPathTokens: promptAttachments.map(
          (attachment) => attachment.selectedPathToken,
        ),
        deliver: async () =>
          queueTaskSessionParentTurn(activeRuntimeId, async () => {
            // Check again when the serialized parent turn actually runs. A
            // prompt queued before a fork must not append while Pi reads the
            // source JSONL for its native --fork worker.
            assertChatRuntimeSessionNotMutating(
              activeRuntimeId,
              "sending a prompt to it",
            );
            const input = await buildPromptInputWithImagePolicy(
              store,
              adapter,
              activeRuntimeId,
              text,
              promptAttachments,
              attachmentOwnerId,
            ).catch(coercePreDispatchPromptError);
            await adapter.prompt(activeRuntimeId, input);
          }),
      });
      return undefined;
    },
  });

  registerValidatedIpc({
    channel: ipcChannels.chatSteer,
    requestSchema: chatInterventionRequestSchema,
    responseSchema: z.void(),
    diagnostics: diagnosticsService,
    handler: async ({ runtimeId, text, attachments, attachmentOwnerId }) => {
      const adapter = await ensureChatAdapter(store, diagnosticsService);
      const activeRuntimeId = resolveActiveChatRuntimeId(adapter, runtimeId);
      assertChatRuntimeSessionNotMutating(activeRuntimeId, "steering it");
      const promptAttachments = attachments ?? [];
      await deliverWithAttachmentConsumption({
        store: attachmentSelections,
        ownerId: attachmentOwnerId,
        selectedPathTokens: promptAttachments.map(
          (attachment) => attachment.selectedPathToken,
        ),
        deliver: async () => {
          const input = await buildPromptInputWithImagePolicy(
            store,
            adapter,
            activeRuntimeId,
            text,
            promptAttachments,
            attachmentOwnerId,
          ).catch(coercePreDispatchPromptError);
          assertChatRuntimeSessionNotMutating(activeRuntimeId, "steering it");
          await adapter.steer(activeRuntimeId, input);
        },
      });
      return undefined;
    },
  });

  registerValidatedIpc({
    channel: ipcChannels.chatFollowUp,
    requestSchema: chatInterventionRequestSchema,
    responseSchema: z.void(),
    diagnostics: diagnosticsService,
    handler: async ({ runtimeId, text, attachments, attachmentOwnerId }) => {
      const adapter = await ensureChatAdapter(store, diagnosticsService);
      const activeRuntimeId = resolveActiveChatRuntimeId(adapter, runtimeId);
      assertChatRuntimeSessionNotMutating(
        activeRuntimeId,
        "queuing follow-up work",
      );
      const promptAttachments = attachments ?? [];
      await deliverWithAttachmentConsumption({
        store: attachmentSelections,
        ownerId: attachmentOwnerId,
        selectedPathTokens: promptAttachments.map(
          (attachment) => attachment.selectedPathToken,
        ),
        deliver: async () =>
          // Follow-ups share the parent turn queue with synthesis. Steer is
          // intentionally not queued: it is an intervention in the live turn.
          queueTaskSessionParentTurn(activeRuntimeId, async () => {
            assertChatRuntimeSessionNotMutating(
              activeRuntimeId,
              "queuing follow-up work",
            );
            await adapter.followUp(
              activeRuntimeId,
              await buildPromptInputWithImagePolicy(
                store,
                adapter,
                activeRuntimeId,
                text,
                promptAttachments,
                attachmentOwnerId,
              ).catch(coercePreDispatchPromptError),
            );
          }),
      });
      return undefined;
    },
  });

  registerValidatedIpc({
    channel: ipcChannels.chatAbort,
    requestSchema: chatAbortRequestSchema,
    responseSchema: z.void(),
    diagnostics: diagnosticsService,
    handler: async ({ runtimeId }) => {
      const adapter = await ensureChatAdapter(store, diagnosticsService);
      const activeRuntimeId = resolveActiveChatRuntimeId(adapter, runtimeId);
      assertChatRuntimeSessionNotMutating(activeRuntimeId, "aborting it");
      await adapter.abort(activeRuntimeId);
      return undefined;
    },
  });

  registerValidatedIpc({
    channel: ipcChannels.chatRespondToExtensionUi,
    requestSchema: chatRespondToExtensionUiRequestSchema,
    responseSchema: z.void(),
    diagnostics: diagnosticsService,
    handler: async (request) => {
      await respondToExtensionUi(store, diagnosticsService, request);
      return undefined;
    },
  });

  registerValidatedIpc({
    channel: ipcChannels.chatCloseSession,
    requestSchema: chatCloseSessionRequestSchema,
    responseSchema: z.void(),
    diagnostics: diagnosticsService,
    handler: async ({ runtimeId }) => {
      const adapter = await ensureChatAdapter(store, diagnosticsService);
      const activeRuntimeId = resolveActiveChatRuntimeId(adapter, runtimeId);
      assertRuntimeNotWorkflowOwned(activeRuntimeId, "closing this session");
      assertChatRuntimeSessionNotMutating(activeRuntimeId, "closing it");
      const status = await getChatRuntimeStatus(activeRuntimeId);
      if (status.state.isAgentActive) {
        throw new Error("Finish the active turn before closing this session.");
      }
      // Persist the latest session title/preview before an internal idle
      // shutdown. Without this read, a restored row can fall back to the
      // generated JSONL filename instead of the user's first prompt.
      try {
        await getChatSnapshotForRuntime(
          adapter,
          activeRuntimeId,
          chatRuntimeModes.get(activeRuntimeId) ?? resolveChatBackendMode(),
        );
      } catch (error) {
        diagnosticsService.recordError(
          `Could not refresh session metadata before closing runtime ${activeRuntimeId}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
      await closeAttachedChatRuntime(adapter, activeRuntimeId);
      return undefined;
    },
  });

  registerValidatedIpc({
    channel: ipcChannels.chatCreateSession,
    requestSchema: chatCreateSessionRequestSchema,
    responseSchema: chatSnapshotSchema,
    diagnostics: diagnosticsService,
    handler: async (request) =>
      withChatLifecycleOperation(async (lifecycleOperation) => {
        const { project, workspaceId } = await resolveChatCreationContext(
          request?.workspaceId,
          request?.projectId,
        );
        assertChatLifecycleOperationActive(lifecycleOperation);
        return createChatSessionSnapshot(
          store,
          diagnosticsService,
          project,
          workspaceId,
          request?.multitaskMode,
          undefined,
          lifecycleOperation,
        );
      }),
  });

  registerValidatedIpc({
    channel: ipcChannels.chatReset,
    requestSchema: noPayloadSchema,
    responseSchema: chatSnapshotSchema,
    diagnostics: diagnosticsService,
    handler: async () => resetChatSession(store, diagnosticsService),
  });

  registerValidatedIpc({
    channel: ipcChannels.multitaskGetMode,
    requestSchema: multitaskModeRequestSchema,
    responseSchema: multitaskStateEventSchema,
    diagnostics: diagnosticsService,
    handler: async ({ runtimeId }) => taskSessionState(runtimeId),
  });

  registerValidatedIpc({
    channel: ipcChannels.multitaskUpdateMode,
    requestSchema: multitaskModeUpdateRequestSchema,
    responseSchema: multitaskStateEventSchema,
    diagnostics: diagnosticsService,
    handler: async ({ runtimeId, mode }) => {
      const orchestrator = getTaskSessionOrchestrator(runtimeId);
      const legacySupervisor = await getMultitaskSupervisor(runtimeId);
      orchestrator.setMode(runtimeId, mode);
      legacySupervisor.setMode(runtimeId, mode);
      await Promise.all([
        persistTaskSession(runtimeId),
        persistMultitaskSupervisor(runtimeId),
      ]);
      emitTaskSessionState(runtimeId);
      return taskSessionState(runtimeId);
    },
  });

  registerValidatedIpc({
    channel: ipcChannels.multitaskGetSettings,
    requestSchema: multitaskSettingsRequestSchema,
    responseSchema: multitaskSettingsSchema,
    diagnostics: diagnosticsService,
    handler: async ({ runtimeId }) => {
      getTaskSessionOrchestrator(runtimeId);
      return fromTaskSessionSettings(taskSessionSettings.get(runtimeId));
    },
  });

  registerValidatedIpc({
    channel: ipcChannels.multitaskUpdateSettings,
    requestSchema: multitaskSettingsUpdateRequestSchema,
    responseSchema: multitaskSettingsSchema,
    diagnostics: diagnosticsService,
    handler: async ({ runtimeId, settings }) => {
      const orchestrator = getTaskSessionOrchestrator(runtimeId);
      const storedSettings = toTaskSessionSettings(settings);
      taskSessionSettings.set(runtimeId, storedSettings);
      orchestrator.updateWorkerSettings(runtimeId, storedSettings);
      const sessionFile = chatRuntimeSessionFiles.get(runtimeId);
      if (sessionFile)
        await taskSessionStateStore?.setSettings(sessionFile, storedSettings);
      emitTaskSessionState(runtimeId);
      await persistTaskSession(runtimeId);
      return fromTaskSessionSettings(storedSettings);
    },
  });

  registerValidatedIpc({
    channel: ipcChannels.projectList,
    requestSchema: noPayloadSchema,
    responseSchema: projectListResultSchema,
    diagnostics: diagnosticsService,
    handler: async () => ensureProjectStore().list(),
  });

  registerValidatedIpc({
    channel: ipcChannels.projectGetActive,
    requestSchema: noPayloadSchema,
    responseSchema: projectListResultSchema,
    diagnostics: diagnosticsService,
    handler: async () => ensureProjectStore().list(),
  });

  registerValidatedIpc({
    channel: ipcChannels.projectSelect,
    requestSchema: projectSelectRequestSchema,
    responseSchema: projectListResultSchema,
    diagnostics: diagnosticsService,
    handler: async ({ projectId }) => {
      const project = await ensureProjectStore().selectProject(projectId);
      selectedRealProjectCwd = project.canonicalPath;
      return ensureProjectStore().list();
    },
  });

  registerValidatedIpc({
    channel: ipcChannels.projectPickFolder,
    requestSchema: noPayloadSchema,
    responseSchema: pickProjectResultSchema,
    diagnostics: diagnosticsService,
    handler: async (): Promise<PickProjectResult> => {
      const testProjectPath = nextTestProjectPickPath();
      if (testProjectPath !== undefined) {
        return pickProjectByPathForTest(testProjectPath, store);
      }

      const options: OpenDialogOptions = {
        title: "Open Pi Deck Project",
        properties: ["openDirectory"],
      };
      const result = mainWindow
        ? await dialog.showOpenDialog(mainWindow, options)
        : await dialog.showOpenDialog(options);

      if (result.canceled || result.filePaths.length === 0) {
        return { selected: false } as const;
      }

      const selectedPath = result.filePaths[0] as string;
      const canonicalPath = await fs.realpath(selectedPath);
      selectedRealProjectCwd = canonicalPath;
      await store.update({ projectCwd: canonicalPath });
      const project =
        await ensureProjectStore().upsertAndActivateProject(canonicalPath);
      return { selected: true, project };
    },
  });

  registerValidatedIpc({
    channel: ipcChannels.workspaceList,
    requestSchema: noPayloadSchema,
    responseSchema: workspaceListResultSchema,
    diagnostics: diagnosticsService,
    handler: projectWorkspaceListResult,
  });

  registerValidatedIpc({
    channel: ipcChannels.workspaceGetActive,
    requestSchema: noPayloadSchema,
    responseSchema: workspaceListResultSchema,
    diagnostics: diagnosticsService,
    handler: projectWorkspaceListResult,
  });

  registerValidatedIpc({
    channel: ipcChannels.workspaceCreate,
    requestSchema: workspaceCreateRequestSchema,
    responseSchema: workspaceListResultSchema,
    diagnostics: diagnosticsService,
    handler: async (request) => {
      if (request.defaultProjectId !== undefined) {
        await ensureProjectStore().resolveAuthorizedProject(
          request.defaultProjectId,
        );
      }
      await ensureWorkspaceStore().create(request);
      return projectWorkspaceListResult();
    },
  });

  registerValidatedIpc({
    channel: ipcChannels.workspaceUpdate,
    requestSchema: workspaceUpdateRequestSchema,
    responseSchema: workspaceListResultSchema,
    diagnostics: diagnosticsService,
    handler: async (request) => {
      if (typeof request.defaultProjectId === "string") {
        await ensureProjectStore().resolveAuthorizedProject(
          request.defaultProjectId,
        );
      }
      await ensureWorkspaceStore().update(request);
      return projectWorkspaceListResult();
    },
  });

  registerValidatedIpc({
    channel: ipcChannels.workspaceSelect,
    requestSchema: workspaceSelectRequestSchema,
    responseSchema: workspaceListResultSchema,
    diagnostics: diagnosticsService,
    handler: async ({ workspaceId }) => {
      const workspace = await ensureWorkspaceStore().select(workspaceId);
      if (workspace.defaultProjectId !== undefined) {
        try {
          const project = await ensureProjectStore().selectProject(
            workspace.defaultProjectId,
          );
          selectedRealProjectCwd = project.canonicalPath;
        } catch (error) {
          diagnosticsService.recordError(
            `Selected workspace ${workspace.id}, but its default working folder is unavailable: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      }
      return projectWorkspaceListResult();
    },
  });

  registerValidatedIpc({
    channel: ipcChannels.workspaceArchive,
    requestSchema: workspaceArchiveRequestSchema,
    responseSchema: workspaceListResultSchema,
    diagnostics: diagnosticsService,
    handler: async ({ workspaceId }) =>
      withChatWorkspaceMutation(workspaceId, async () => {
        await assertWorkspaceForkCleanupTargetsAvailable(
          workspaceId,
          "archived",
        );
        assertWorkspaceNotWorkflowOwned(
          workflowRuntimeOwnership,
          workspaceId,
          "archiving this workspace",
        );
        if (
          [...chatRuntimeWorkspaceIds.entries()].some(
            ([runtimeId, ownerWorkspaceId]) =>
              ownerWorkspaceId === workspaceId && chatRuntimeIds.has(runtimeId),
          ) ||
          chatRuntimeShutdownFailures.isWorkspaceBlocked(workspaceId) ||
          [...chatSessionResumeWorkspaceIds.values()].some(
            (ownerWorkspaceId) => ownerWorkspaceId === workspaceId,
          )
        ) {
          throw new Error(
            "Close attached sessions before archiving this workspace.",
          );
        }
        await ensureWorkspaceStore().archive(workspaceId);
        return projectWorkspaceListResult();
      }),
  });

  registerValidatedIpc({
    channel: ipcChannels.workspaceRestore,
    requestSchema: workspaceRestoreRequestSchema,
    responseSchema: workspaceListResultSchema,
    diagnostics: diagnosticsService,
    handler: async ({ workspaceId }) => {
      await assertWorkspaceForkCleanupTargetsAvailable(workspaceId, "restored");
      await ensureWorkspaceStore().restore(workspaceId);
      // Workspace restoration is also a workflow lifecycle boundary. Runs
      // retained while the workspace was archived may be waiting or queued;
      // schedule them before returning so the renderer does not need a relaunch
      // (or a second workflow action) to resume them.
      await rehydrateWorkflowRuns(workspaceId);
      return projectWorkspaceListResult();
    },
  });

  registerValidatedIpc({
    channel: ipcChannels.workspaceAddSession,
    requestSchema: workspaceAddSessionRequestSchema,
    responseSchema: workspaceSessionMutationResultSchema,
    diagnostics: diagnosticsService,
    handler: async ({ workspaceId, sessionFile }) =>
      addSessionToWorkspace(store, workspaceId, sessionFile),
  });

  registerValidatedIpc({
    channel: ipcChannels.workspaceMoveSession,
    requestSchema: workspaceMoveSessionRequestSchema,
    responseSchema: workspaceSessionMutationResultSchema,
    diagnostics: diagnosticsService,
    handler: async ({ sessionFile, toWorkspaceId }) => {
      const canonical = await canonicalSessionFilePath(sessionFile);
      await assertForkCleanupTargetAvailable(canonical, "moved");
      assertSessionFileNotWorkflowOwned(canonical, "moving this session");
      return withChatSessionMutation(
        canonical,
        "Close the attached session before moving it to another workspace.",
        async () => {
          await requireOpenWorkspace(toWorkspaceId);
          const moved = await ensureWorkspaceStore().moveSession(
            canonical,
            toWorkspaceId,
          );
          return {
            workspaceId: moved.workspaceId,
            sessionFile: moved.sessionFile,
          };
        },
      );
    },
  });

  registerValidatedIpc({
    channel: ipcChannels.workspaceRemoveSession,
    requestSchema: workspaceRemoveSessionRequestSchema,
    responseSchema: workspaceSessionMutationResultSchema,
    diagnostics: diagnosticsService,
    handler: async ({ workspaceId, sessionFile }) => {
      const canonical = await canonicalSessionFilePath(sessionFile);
      await assertForkCleanupTargetAvailable(canonical, "removed");
      assertSessionFileNotWorkflowOwned(canonical, "removing this session");
      return withChatSessionMutation(
        canonical,
        "Close the attached session before removing it from a workspace.",
        async () => {
          await ensureWorkspaceStore().removeSession(workspaceId, canonical);
          return { workspaceId, sessionFile: canonical };
        },
      );
    },
  });

  registerValidatedIpc({
    channel: ipcChannels.workspaceArchiveSession,
    requestSchema: workspaceArchiveSessionRequestSchema,
    responseSchema: workspaceSessionMutationResultSchema,
    diagnostics: diagnosticsService,
    handler: async ({ workspaceId, sessionFile }) => {
      const canonical = await canonicalSessionFilePath(sessionFile);
      await assertForkCleanupTargetAvailable(canonical, "archived");
      assertSessionFileNotWorkflowOwned(canonical, "archiving this session");
      return withChatSessionMutation(
        canonical,
        "Finish the attached session before archiving it.",
        () => ensureWorkspaceStore().archiveSession(workspaceId, canonical),
      );
    },
  });

  registerValidatedIpc({
    channel: ipcChannels.workspaceRestoreSession,
    requestSchema: workspaceRestoreSessionRequestSchema,
    responseSchema: workspaceSessionMutationResultSchema,
    diagnostics: diagnosticsService,
    handler: async ({ workspaceId, sessionFile }) => {
      const canonical = await canonicalSessionFilePath(sessionFile);
      await assertForkCleanupTargetAvailable(canonical, "restored");
      return ensureWorkspaceStore().restoreSession(workspaceId, canonical);
    },
  });

  registerValidatedIpc({
    channel: ipcChannels.workspaceRenameSession,
    requestSchema: workspaceRenameSessionRequestSchema,
    responseSchema: workspaceSessionMutationResultSchema,
    diagnostics: diagnosticsService,
    handler: async ({ sessionFile, title }) => {
      const canonical = await canonicalSessionFilePath(sessionFile);
      await assertForkCleanupTargetAvailable(canonical, "renamed");
      return ensureWorkspaceStore().renameSession(canonical, title);
    },
  });

  registerValidatedIpc({
    channel: ipcChannels.workspaceListSessions,
    requestSchema: workspaceListSessionsRequestSchema,
    responseSchema: chatListSessionsResultSchema,
    diagnostics: diagnosticsService,
    handler: async ({ workspaceId, includeArchived }) =>
      listWorkspaceChatSessions(store, workspaceId, {
        ...(includeArchived !== undefined ? { includeArchived } : {}),
        discoverLegacySessions: false,
      }),
  });

  registerValidatedIpc({
    channel: ipcChannels.workspaceGetUsage,
    requestSchema: workspaceUsageRequestSchema,
    responseSchema: workspaceUsageResultSchema,
    diagnostics: diagnosticsService,
    handler: async ({ workspaceId }) => getWorkspaceUsage(workspaceId),
  });

  registerValidatedIpc({
    channel: ipcChannels.workspaceListUnassignedSessions,
    requestSchema: noPayloadSchema,
    responseSchema: chatListSessionsResultSchema,
    diagnostics: diagnosticsService,
    handler: async () => listUnassignedWorkspaceSessions(store),
  });

  registerValidatedIpc({
    channel: ipcChannels.savedAnswersSave,
    requestSchema: savedAnswerSaveRequestSchema,
    responseSchema: savedAnswerSummarySchema,
    diagnostics: diagnosticsService,
    handler: async ({
      requestId,
      runtimeId,
      assistantText,
      assistantMessageId,
      title,
      target,
    }) => {
      const snapshot = await getChatSnapshot(
        store,
        diagnosticsService,
        runtimeId,
      );
      const selectedContent = selectCompletedAssistantAnswer({
        isAgentActive: snapshot.state.isAgentActive === true,
        messages: snapshot.messages,
        assistantText,
        ...(assistantMessageId === undefined ? {} : { assistantMessageId }),
      });
      const workspaceId = chatRuntimeWorkspaceIds.get(runtimeId);
      if (
        workspaceId === undefined ||
        (snapshot.workspaceId !== undefined &&
          snapshot.workspaceId !== workspaceId)
      ) {
        throw new Error("Chat runtime has no valid workspace ownership.");
      }
      await requireOpenWorkspace(workspaceId);
      return ensureSavedAnswerService().save({
        requestId,
        workspaceId,
        source: { kind: "normal-parent", runtimeId },
        title,
        content: selectedContent,
        ...(target === undefined ? {} : { target }),
      });
    },
  });

  registerValidatedIpc({
    channel: ipcChannels.savedAnswersList,
    requestSchema: savedAnswerListRequestSchema,
    responseSchema: savedAnswerListResultSchema,
    diagnostics: diagnosticsService,
    handler: async ({ workspaceId, query }) => {
      if (workspaceId !== undefined) await requireOpenWorkspace(workspaceId);
      const listed = await ensureWorkspaceStore().list();
      const workspaceIds =
        workspaceId === undefined
          ? listed.workspaces.map((workspace) => workspace.id)
          : [workspaceId];
      return ensureSavedAnswerService().list({
        workspaceIds,
        ...(query === undefined ? {} : { query }),
      });
    },
  });

  registerValidatedIpc({
    channel: ipcChannels.savedAnswersRead,
    requestSchema: savedAnswerReadRequestSchema,
    responseSchema: savedAnswerDetailSchema,
    diagnostics: diagnosticsService,
    handler: async ({ workspaceId, outputId, revisionId }) => {
      await requireOpenWorkspace(workspaceId);
      return ensureSavedAnswerService().read(workspaceId, outputId, revisionId);
    },
  });

  registerValidatedIpc({
    channel: ipcChannels.savedAnswersReview,
    requestSchema: savedAnswerReviewRequestSchema,
    responseSchema: savedAnswerDetailSchema,
    diagnostics: diagnosticsService,
    handler: async (request) => {
      await requireOpenWorkspace(request.workspaceId);
      return ensureSavedAnswerService().review(request);
    },
  });

  registerValidatedIpc({
    channel: ipcChannels.savedAnswersReveal,
    requestSchema: savedAnswerRevealRequestSchema,
    responseSchema: savedAnswerRevealResultSchema,
    diagnostics: diagnosticsService,
    handler: async ({ workspaceId, outputId }) => {
      await requireOpenWorkspace(workspaceId);
      const directory = await ensureSavedAnswerService().reveal(
        workspaceId,
        outputId,
      );
      shell.showItemInFolder(path.join(directory, "output.json"));
      return { revealed: true as const };
    },
  });

  registerValidatedIpc({
    channel: ipcChannels.workflowListWorkflows,
    requestSchema: workflowListRequestSchema,
    responseSchema: workflowScopedDefinitionSchema.array(),
    diagnostics: diagnosticsService,
    handler: async ({ workspaceId }) => {
      await requireOpenWorkspace(workspaceId);
      const workflowStore = ensureWorkflowStore();
      return Promise.all(
        (await workflowStore.listWorkflows(workspaceId)).map(
          async (workflow) => ({
            workflow,
            scopeWorkspaceId:
              (await workflowStore.getWorkflowScope(workflow.id)) ?? null,
          }),
        ),
      );
    },
  });

  registerValidatedIpc({
    channel: ipcChannels.workflowCreateWorkflow,
    requestSchema: workflowCreateRequestSchema,
    responseSchema: workflowScopedDefinitionSchema,
    diagnostics: diagnosticsService,
    handler: async ({ workspaceId, scopeWorkspaceId, workflow }) => {
      await requireOpenWorkspace(workspaceId);
      if (scopeWorkspaceId !== undefined && scopeWorkspaceId !== null)
        await requireOpenWorkspace(scopeWorkspaceId);
      // Preserve the old IPC behavior for callers that omit this new field.
      const scope =
        scopeWorkspaceId === undefined ? workspaceId : scopeWorkspaceId;
      const saved = await ensureWorkflowStore().createWorkflow(
        workflow,
        scope ?? undefined,
      );
      return { workflow: saved, scopeWorkspaceId: scope ?? null };
    },
  });

  registerValidatedIpc({
    channel: ipcChannels.workflowUpdateWorkflow,
    requestSchema: workflowUpdateRequestSchema,
    responseSchema: workflowScopedDefinitionSchema,
    diagnostics: diagnosticsService,
    handler: async ({ workspaceId, scopeWorkspaceId, workflow }) => {
      await requireOpenWorkspace(workspaceId);
      const workflowStore = ensureWorkflowStore();
      const existingScope = await workflowStore.getWorkflowScope(workflow.id);
      // An archived scope cannot be selected anew, but an existing saved scope
      // remains editable so archiving never strands its workflow document.
      if (
        scopeWorkspaceId !== undefined &&
        scopeWorkspaceId !== null &&
        scopeWorkspaceId !== existingScope
      )
        await requireOpenWorkspace(scopeWorkspaceId);
      const saved = await workflowStore.updateWorkflow(
        workflow,
        workspaceId,
        scopeWorkspaceId,
      );
      return {
        workflow: saved,
        scopeWorkspaceId:
          scopeWorkspaceId === undefined
            ? ((await workflowStore.getWorkflowScope(saved.id)) ?? null)
            : scopeWorkspaceId,
      };
    },
  });

  registerValidatedIpc({
    channel: ipcChannels.workflowGetTemplate,
    requestSchema: workflowGetTemplateRequestSchema,
    responseSchema: workflowTemplateSchema,
    diagnostics: diagnosticsService,
    handler: async ({ templateId }) => {
      const template = await ensureWorkflowStore().getTemplate(templateId);
      if (template.workspaceId !== undefined)
        await requireOpenWorkspace(template.workspaceId);
      return template;
    },
  });

  registerValidatedIpc({
    channel: ipcChannels.workflowListTemplates,
    requestSchema: noPayloadSchema,
    responseSchema: workflowTemplateListResultSchema,
    diagnostics: diagnosticsService,
    handler: async () => {
      const workspaceId = (await ensureWorkspaceStore().getActiveWorkspace())
        ?.id;
      if (workspaceId !== undefined) await requireOpenWorkspace(workspaceId);
      return {
        templates: await ensureWorkflowStore().listTemplates(workspaceId),
      };
    },
  });

  registerValidatedIpc({
    channel: ipcChannels.workflowCreateTemplate,
    requestSchema: workflowCreateTemplateRequestSchema,
    responseSchema: workflowTemplateSchema,
    diagnostics: diagnosticsService,
    handler: async (definition) => {
      if (definition.workspaceId !== undefined)
        await requireOpenWorkspace(definition.workspaceId);
      return ensureWorkflowStore().createTemplate(definition);
    },
  });

  registerValidatedIpc({
    channel: ipcChannels.workflowUpdateTemplate,
    requestSchema: workflowUpdateTemplateRequestSchema,
    responseSchema: workflowTemplateSchema,
    diagnostics: diagnosticsService,
    handler: async ({ templateId, ...definition }) => {
      if (definition.workspaceId !== undefined)
        await requireOpenWorkspace(definition.workspaceId);
      const current = await ensureWorkflowStore().getTemplate(templateId);
      if (current.workspaceId !== undefined)
        await requireOpenWorkspace(current.workspaceId);
      return ensureWorkflowStore().updateTemplate(templateId, definition);
    },
  });

  registerValidatedIpc({
    channel: ipcChannels.workflowArchiveTemplate,
    requestSchema: workflowArchiveTemplateRequestSchema,
    responseSchema: workflowTemplateSchema,
    diagnostics: diagnosticsService,
    handler: async ({ templateId }) => {
      const template = await ensureWorkflowStore().getTemplate(templateId);
      if (template.workspaceId !== undefined)
        await requireOpenWorkspace(template.workspaceId);
      return ensureWorkflowStore().archiveTemplate(templateId);
    },
  });

  registerValidatedIpc({
    channel: ipcChannels.workflowDuplicateTemplate,
    requestSchema: workflowDuplicateTemplateRequestSchema,
    responseSchema: workflowTemplateSchema,
    diagnostics: diagnosticsService,
    handler: async ({ templateId }) => {
      const template = await ensureWorkflowStore().getTemplate(templateId);
      if (template.workspaceId !== undefined)
        await requireOpenWorkspace(template.workspaceId);
      return ensureWorkflowStore().duplicateTemplate(templateId);
    },
  });

  registerValidatedIpc({
    channel: ipcChannels.canonicalWorkflowListRuns,
    requestSchema: canonicalWorkflowListRunsRequestSchema,
    responseSchema: workflowRunEnvelopeSchema.array(),
    diagnostics: diagnosticsService,
    handler: async (request) => {
      const workspaceId =
        request?.workspaceId ??
        (await ensureWorkspaceStore().getActiveWorkspace())?.id;
      if (!workspaceId)
        throw new Error("No workspace is selected for workflow runs.");
      await requireOpenWorkspace(workspaceId);
      return ensureWorkflowStore().listWorkflowRuns(workspaceId);
    },
  });
  registerValidatedIpc({
    channel: ipcChannels.canonicalWorkflowGetRun,
    requestSchema: canonicalWorkflowGetRunRequestSchema,
    responseSchema: workflowRunEnvelopeSchema,
    diagnostics: diagnosticsService,
    handler: async ({ runId }) => {
      const run = await ensureWorkflowStore().getWorkflowRun(runId);
      await requireOpenWorkspace(run.workspaceId);
      return run;
    },
  });
  registerValidatedIpc({
    channel: ipcChannels.workflowGraphGetSnapshot,
    requestSchema: workflowGraphSnapshotRequestSchema,
    responseSchema: workflowGraphSnapshotSchema,
    diagnostics: diagnosticsService,
    handler: async ({ runId }) => {
      const run = await ensureWorkflowStore().getWorkflowRun(runId);
      await requireOpenWorkspace(run.workspaceId);
      return deriveWorkflowGraphSnapshot(run.definition, run);
    },
  });
  registerValidatedIpc({
    channel: ipcChannels.workflowGraphSubscribe,
    requestSchema: workflowGraphSubscriptionRequestSchema,
    responseSchema: z.void(),
    diagnostics: diagnosticsService,
    handler: async ({ runId }, event) => {
      const run = await ensureWorkflowStore().getWorkflowRun(runId);
      await requireOpenWorkspace(run.workspaceId);
      const senderId = event.sender.id;
      if (!graphRunSubscriptions.hasSender(senderId))
        event.sender.once("destroyed", () =>
          graphRunSubscriptions.removeSender(senderId),
        );
      graphRunSubscriptions.subscribe(senderId, runId, run.workspaceId);
    },
  });
  registerValidatedIpc({
    channel: ipcChannels.workflowGraphUnsubscribe,
    requestSchema: workflowGraphSubscriptionRequestSchema,
    responseSchema: z.void(),
    diagnostics: diagnosticsService,
    handler: async ({ runId }, event) => {
      graphRunSubscriptions.unsubscribe(event.sender.id, runId);
    },
  });
  registerValidatedIpc({
    channel: ipcChannels.canonicalWorkflowStartRun,
    requestSchema: canonicalWorkflowStartRunRequestSchema,
    responseSchema: workflowRunEnvelopeSchema,
    diagnostics: diagnosticsService,
    handler: async ({ workflowId, workspaceId, inputs }) =>
      withChatWorkspaceCreation(workspaceId, () =>
        startCanonicalWorkflowRun({
          createAndPersistRun: async () => {
            const definition =
              await ensureWorkflowStore().getWorkflowForWorkspace(
                workflowId,
                workspaceId,
              );
            const run = createWorkflowRoleRun(definition, workspaceId, inputs);
            return ensureWorkflowStore().createWorkflowRun(run);
          },
          emitCommittedRun: emitCanonicalWorkflowRunEvent,
          schedule: (run) => ensureWorkflowOccurrenceScheduler().schedule(run),
          recordNotificationWarning: (message) =>
            diagnosticsService.recordError(message),
        }),
      ),
  });
  registerValidatedIpc({
    channel: ipcChannels.canonicalWorkflowStopRun,
    requestSchema: canonicalWorkflowStopRunRequestSchema,
    responseSchema: workflowRunEnvelopeSchema,
    diagnostics: diagnosticsService,
    handler: async ({ runId, expectedRevision }) => {
      const run = await ensureWorkflowStore().getWorkflowRun(runId);
      await requireOpenWorkspace(run.workspaceId);
      return ensureWorkflowOccurrenceScheduler().stop(runId, expectedRevision);
    },
  });
  registerValidatedIpc({
    channel: ipcChannels.canonicalWorkflowGetShutdownStatus,
    requestSchema: workflowShutdownStatusRequestSchema,
    responseSchema: workflowShutdownStatusSchema,
    diagnostics: diagnosticsService,
    handler: async ({ runId }) => {
      const run = await ensureWorkflowStore().getWorkflowRun(runId);
      await requireOpenWorkspace(run.workspaceId);
      return ensureWorkflowOccurrenceScheduler().getShutdownStatus(runId);
    },
  });
  registerValidatedIpc({
    channel: ipcChannels.canonicalWorkflowRetryShutdown,
    requestSchema: workflowShutdownStatusRequestSchema,
    responseSchema: workflowShutdownStatusSchema,
    diagnostics: diagnosticsService,
    handler: async ({ runId }) => {
      const run = await ensureWorkflowStore().getWorkflowRun(runId);
      await requireOpenWorkspace(run.workspaceId);
      return ensureWorkflowOccurrenceScheduler().retryShutdown(runId);
    },
  });
  registerValidatedIpc({
    channel: ipcChannels.canonicalWorkflowRetryOccurrence,
    requestSchema: canonicalWorkflowRetryOccurrenceRequestSchema,
    responseSchema: workflowRunEnvelopeSchema,
    diagnostics: diagnosticsService,
    handler: async ({ runId, occurrenceId, expectedRevision }) => {
      const run = await ensureWorkflowStore().getWorkflowRun(runId);
      await requireOpenWorkspace(run.workspaceId);
      return ensureWorkflowOccurrenceScheduler().retry(
        runId,
        occurrenceId,
        expectedRevision,
      );
    },
  });
  registerValidatedIpc({
    channel: ipcChannels.canonicalWorkflowAnswerHuman,
    requestSchema: canonicalWorkflowHumanAnswerRequestSchema,
    responseSchema: workflowRunEnvelopeSchema,
    diagnostics: diagnosticsService,
    handler: async ({ runId, occurrenceId, value, expectedRevision }) => {
      const run = await ensureWorkflowStore().getWorkflowRun(runId);
      await requireOpenWorkspace(run.workspaceId);
      return ensureWorkflowOccurrenceScheduler().answerHuman(
        runId,
        occurrenceId,
        value,
        expectedRevision,
      );
    },
  });

  registerValidatedIpc({
    channel: ipcChannels.workflowListRuns,
    requestSchema: workflowListRunsRequestSchema,
    responseSchema: workflowRunListResultSchema,
    diagnostics: diagnosticsService,
    handler: async (request) => {
      const workspaceId =
        request?.workspaceId ??
        (await ensureWorkspaceStore().getActiveWorkspace())?.id;
      if (workspaceId === undefined)
        throw new Error("No workspace is selected for workflow runs.");
      await requireOpenWorkspace(workspaceId);
      return { runs: await ensureWorkflowStore().listRuns(workspaceId) };
    },
  });

  registerValidatedIpc({
    channel: ipcChannels.workflowGetRun,
    requestSchema: workflowGetRunRequestSchema,
    responseSchema: workflowRunSchema,
    diagnostics: diagnosticsService,
    handler: async ({ runId }) => {
      const run = await ensureWorkflowStore().getRun(runId);
      await requireOpenWorkspace(run.workspaceId);
      return run;
    },
  });

  registerValidatedIpc({
    channel: ipcChannels.workflowStartRun,
    requestSchema: workflowStartRunRequestSchema,
    responseSchema: workflowRunSchema,
    diagnostics: diagnosticsService,
    handler: async ({ templateId, workspaceId, inputs }) => {
      const template = await ensureWorkflowStore().getTemplate(templateId);
      const resolvedWorkspaceId = await resolveWorkflowWorkspaceId(
        workspaceId,
        template.workspaceId,
      );
      return withChatWorkspaceCreation(resolvedWorkspaceId, async () => {
        await validateWorkflowPaths(
          template,
          inputs,
          await resolveWorkspaceProject(resolvedWorkspaceId),
        );
        const run = createWorkflowRun({
          template,
          workspaceId: resolvedWorkspaceId,
          inputs,
        });
        const persisted = await ensureWorkflowStore().createRun(run);
        emitWorkflowRunEvent(persisted);
        return ensureWorkflowScheduler().schedule(persisted);
      });
    },
  });

  registerValidatedIpc({
    channel: ipcChannels.workflowStopRun,
    requestSchema: workflowStopRunRequestSchema,
    responseSchema: workflowRunSchema,
    diagnostics: diagnosticsService,
    handler: async ({ runId }) => {
      const run = await ensureWorkflowStore().getRun(runId);
      await requireOpenWorkspace(run.workspaceId);
      const updated = await ensureWorkflowStore().updateRun(
        stopWorkflowRun(run),
      );
      emitWorkflowRunEvent(updated);
      return ensureWorkflowScheduler().update(updated);
    },
  });

  registerValidatedIpc({
    channel: ipcChannels.workflowGetShutdownStatus,
    requestSchema: workflowShutdownStatusRequestSchema,
    responseSchema: workflowShutdownStatusSchema,
    diagnostics: diagnosticsService,
    handler: async ({ runId }) => {
      const run = await ensureWorkflowStore().getRun(runId);
      await requireOpenWorkspace(run.workspaceId);
      return ensureWorkflowScheduler().getShutdownStatus(runId);
    },
  });

  registerValidatedIpc({
    channel: ipcChannels.workflowRetryShutdown,
    requestSchema: workflowShutdownStatusRequestSchema,
    responseSchema: workflowShutdownStatusSchema,
    diagnostics: diagnosticsService,
    handler: async ({ runId }) => {
      const run = await ensureWorkflowStore().getRun(runId);
      await requireOpenWorkspace(run.workspaceId);
      return ensureWorkflowScheduler().retryShutdown(runId);
    },
  });

  registerValidatedIpc({
    channel: ipcChannels.workflowRetryStep,
    requestSchema: workflowRetryStepRequestSchema,
    responseSchema: workflowRunSchema,
    diagnostics: diagnosticsService,
    handler: async ({ runId, stepRunId }) => {
      const run = await ensureWorkflowStore().getRun(runId);
      await requireOpenWorkspace(run.workspaceId);
      const updated = await ensureWorkflowStore().updateRun(
        retryWorkflowStep(run, stepRunId),
      );
      emitWorkflowRunEvent(updated);
      return ensureWorkflowScheduler().update(updated);
    },
  });

  registerValidatedIpc({
    channel: ipcChannels.workflowRetryCondition,
    requestSchema: workflowRetryConditionRequestSchema,
    responseSchema: workflowRunSchema,
    diagnostics: diagnosticsService,
    handler: async ({ runId, transitionRunId }) => {
      const run = await ensureWorkflowStore().getRun(runId);
      await requireOpenWorkspace(run.workspaceId);
      const updated = await ensureWorkflowStore().updateRun(
        retryWorkflowCondition(run, transitionRunId),
      );
      emitWorkflowRunEvent(updated);
      return ensureWorkflowScheduler().update(updated);
    },
  });

  registerValidatedIpc({
    channel: ipcChannels.workflowOverrideCondition,
    requestSchema: workflowOverrideConditionRequestSchema,
    responseSchema: workflowRunSchema,
    diagnostics: diagnosticsService,
    handler: async ({ runId, transitionRunId, decision, rationale }) => {
      const run = await ensureWorkflowStore().getRun(runId);
      await requireOpenWorkspace(run.workspaceId);
      const updated = await ensureWorkflowStore().updateRun(
        overrideWorkflowCondition(run, transitionRunId, decision, rationale),
      );
      emitWorkflowRunEvent(updated);
      return ensureWorkflowScheduler().update(updated);
    },
  });

  registerValidatedIpc({
    channel: ipcChannels.workflowApproveGate,
    requestSchema: workflowApproveGateRequestSchema,
    responseSchema: workflowRunSchema,
    diagnostics: diagnosticsService,
    handler: async ({ runId, stepRunId, action }) => {
      const run = await ensureWorkflowStore().getRun(runId);
      await requireOpenWorkspace(run.workspaceId);
      const updated = await ensureWorkflowStore().updateRun(
        approveWorkflowStep(run, stepRunId, action),
      );
      emitWorkflowRunEvent(updated);
      return ensureWorkflowScheduler().update(updated);
    },
  });

  registerValidatedIpc({
    channel: ipcChannels.attachmentsPickFiles,
    requestSchema: attachmentPickerRequestSchema,
    responseSchema: pickAttachmentsResultSchema,
    diagnostics: diagnosticsService,
    handler: async (request): Promise<PickAttachmentsResult> => {
      const options: OpenDialogOptions = {
        title: "Select files for Pi Deck",
        properties: ["openFile", "multiSelections"],
      };
      const result = mainWindow
        ? await dialog.showOpenDialog(mainWindow, options)
        : await dialog.showOpenDialog(options);

      if (result.canceled || result.filePaths.length === 0) {
        return { selected: false } as const;
      }

      const requestedWorkingDirectory =
        request.workingDirectory ?? request.projectPath;
      const projectRoot = requestedWorkingDirectory
        ? await safeRealpath(requestedWorkingDirectory)
        : undefined;

      return {
        selected: true,
        attachments: await buildAttachmentDrafts(
          [...new Set(result.filePaths)],
          projectRoot,
          request.ownerId,
          request.sessionId,
        ),
      };
    },
  });

  registerValidatedIpc({
    channel: ipcChannels.attachmentsImportDroppedFiles,
    requestSchema: attachmentImportDroppedFilesRequestSchema,
    responseSchema: pickAttachmentsResultSchema,
    diagnostics: diagnosticsService,
    handler: async (request): Promise<PickAttachmentsResult> => {
      const requestedWorkingDirectory =
        request.workingDirectory ?? request.projectPath;
      const projectRoot = requestedWorkingDirectory
        ? await safeRealpath(requestedWorkingDirectory)
        : undefined;
      const uniquePaths = [
        ...new Set(request.paths.map((filePath) => path.resolve(filePath))),
      ];
      return {
        selected: true,
        attachments: await buildAttachmentDrafts(
          uniquePaths,
          projectRoot,
          request.ownerId,
          request.sessionId,
        ),
      };
    },
  });

  registerValidatedIpc({
    channel: ipcChannels.attachmentsImportImages,
    requestSchema: attachmentImportImageRequestSchema,
    responseSchema: pickAttachmentsResultSchema,
    diagnostics: diagnosticsService,
    handler: (request): PickAttachmentsResult => ({
      selected: true,
      attachments: importImageAttachmentDrafts(
        request.images,
        request.ownerId,
        request.sessionId,
      ),
    }),
  });

  registerValidatedIpc({
    channel: ipcChannels.attachmentsRelease,
    requestSchema: attachmentReleaseRequestSchema,
    responseSchema: z.void(),
    diagnostics: diagnosticsService,
    handler: ({ selectedPathTokens, ownerId }) => {
      attachmentSelections.releaseOwned(ownerId, selectedPathTokens);
      return undefined;
    },
  });

  registerValidatedIpc({
    channel: ipcChannels.attachmentsReleaseOwner,
    requestSchema: attachmentReleaseOwnerRequestSchema,
    responseSchema: z.void(),
    diagnostics: diagnosticsService,
    handler: ({ ownerId }) => {
      attachmentSelections.releaseOwner(ownerId);
      return undefined;
    },
  });

  registerValidatedIpc({
    channel: ipcChannels.attachmentsAssignOwner,
    requestSchema: attachmentAssignOwnerRequestSchema,
    responseSchema: z.void(),
    diagnostics: diagnosticsService,
    handler: ({
      selectedPathTokens,
      previousOwnerId,
      previousSessionId,
      ownerId,
      sessionId,
    }) => {
      attachmentSelections.assignOwner(
        selectedPathTokens,
        previousOwnerId,
        previousSessionId,
        ownerId,
        sessionId,
      );
      attachmentPreservingRuntimeClosures.delete(previousSessionId);
      return undefined;
    },
  });
}

function ensureProjectStore(): ProjectStore {
  if (projectStore === undefined) {
    throw new Error("Project store is not initialized");
  }
  return projectStore;
}

function ensureWorkspaceStore(): WorkspaceStore {
  if (workspaceStore === undefined) {
    throw new Error("Workspace store is not initialized");
  }
  return workspaceStore;
}

function ensureWorkspaceUsageStore(): WorkspaceUsageStore {
  if (workspaceUsageStore === undefined) {
    throw new Error("Workspace usage store is not initialized");
  }
  return workspaceUsageStore;
}

function ensureSavedAnswerService(): SavedAnswerService {
  if (savedAnswerService === undefined) {
    throw new Error("Saved answers storage is not initialized");
  }
  return savedAnswerService;
}

function ensureForkCleanupJournal(): ForkCleanupJournal {
  if (forkCleanupJournal === undefined) {
    throw new Error("Failed fork cleanup journal is unavailable.");
  }
  return forkCleanupJournal;
}

async function assertForkCleanupTargetAvailable(
  sessionFile: string,
  action:
    | "attached"
    | "imported"
    | "forked"
    | "moved"
    | "removed"
    | "archived"
    | "restored"
    | "renamed"
    | "deleted",
): Promise<void> {
  if (await ensureForkCleanupJournal().blocks(sessionFile)) {
    throw new Error(
      `This fork target is awaiting durable cleanup and cannot be ${action} yet.`,
    );
  }
}

async function assertWorkspaceForkCleanupTargetsAvailable(
  workspaceId: string,
  action: "archived" | "restored",
): Promise<void> {
  for (const ref of await ensureWorkspaceStore().getSessionRefs(workspaceId)) {
    await assertForkCleanupTargetAvailable(ref.sessionFile, action);
  }
}

function retainFailedForkReservations(
  runtimeId: string,
  sourceSessionFile: string,
  transactionId: string,
  target?: PendingFailedForkCleanup["target"],
): void {
  retainedForkReservationFiles.add(sourceSessionFile);
  if (target !== undefined) {
    retainedForkReservationFiles.add(target.sessionFile);
  }
  pendingFailedForkCleanups.set(runtimeId, {
    sourceSessionFile,
    transactionId,
    ...(target !== undefined ? { target } : {}),
  });
  if (confirmedPendingChatAttachmentExits.has(runtimeId)) {
    void retryFailedForkCleanupAfterExit(runtimeId);
  }
}

async function waitForConfirmedForkCleanups(): Promise<void> {
  await Promise.all(
    [...pendingFailedForkCleanups.values()].flatMap((pending) =>
      pending.exitConfirmed === true && pending.retryPromise !== undefined
        ? [pending.retryPromise]
        : [],
    ),
  );
}

/**
 * Live worker-exit cleanup has the same authority boundary as restart
 * recovery: only the one, still-canonical child observed at fork time may be
 * promoted or have refs removed. A worker-exit proof does not authorize a
 * changed or ambiguous file.
 */
async function validatePendingFailedForkCleanupTarget(
  pending: PendingFailedForkCleanup,
): Promise<string | undefined> {
  const target = pending.target;
  if (target === undefined) return undefined;
  try {
    const inventory = await scanSessionRepository({
      sessionDir: target.sessionDir,
    });
    const candidates = new Set<string>();
    for (const summary of inventory.sessions) {
      if (
        summary.sessionFile === target.parentSession ||
        summary.createdAtMs === undefined ||
        summary.createdAtMs < target.sourceReservationCreatedAtMs
      ) {
        continue;
      }
      const validation = await validatePiSessionFile({
        sessionFile: summary.sessionFile,
        sessionDir: target.sessionDir,
      });
      if (validation.ok && validation.parentSession === target.parentSession) {
        candidates.add(validation.sessionFile);
      }
    }
    const uniqueCandidates = [...candidates].sort();
    if (
      uniqueCandidates.length !== 1 ||
      uniqueCandidates[0] !== target.sessionFile
    ) {
      // Restart recovery blocks every provenance match before declining an
      // ambiguous claim. Do the same before retaining this live transaction:
      // otherwise a replacement child (or the extra ambiguous children) can
      // attach or mutate until this process exits and recovery runs.
      const journal = ensureForkCleanupJournal();
      for (const sessionFile of uniqueCandidates) {
        await journal.blockDiscoveredTarget({
          sessionFile,
          sourceSessionFile: pending.sourceSessionFile,
          transactionId: pending.transactionId,
          workspaceId: target.workspaceId,
          ...(target.projectId !== undefined
            ? { projectId: target.projectId }
            : {}),
        });
        // Journal blocks are the authoritative cross-operation guard; retain
        // the mutation reservations too, so a concurrent in-process request
        // cannot pass a pre-existing attachment/mutation gate while this
        // terminal failed transaction remains alive.
        retainedForkReservationFiles.add(sessionFile);
        chatSessionMutationReservations.add(sessionFile);
      }
      if (uniqueCandidates.length !== 1) {
        return "repository no longer has exactly one plausible child";
      }
      return "repository's unique child no longer matches the validated target";
    }
    const validation = await validatePiSessionFile({
      sessionFile: target.sessionFile,
      sessionDir: target.sessionDir,
    });
    if (
      !validation.ok ||
      validation.sessionFile !== target.sessionFile ||
      validation.parentSession !== target.parentSession
    ) {
      return "target path or native parent provenance changed";
    }
    const summary = await readPiSessionSummary({
      sessionFile: target.sessionFile,
      sessionDir: target.sessionDir,
    });
    if (summary.summary?.sessionId !== target.sessionId) {
      return "target durable identity changed";
    }
    return undefined;
  } catch {
    return "target repository validation could not complete";
  }
}

function retainFailedForkCleanupAfterInvalidExitTarget(
  pending: PendingFailedForkCleanup,
  reason: string,
): void {
  if (pending.target?.validationDiagnosticRecorded === true) return;
  if (pending.target !== undefined) {
    pending.target.validationDiagnosticRecorded = true;
  }
  // One fixed-size diagnostic per retained transaction avoids unbounded error
  // growth if an integration emits duplicate worker_exit events.
  diagnostics?.recordError(
    `Fork cleanup ${pending.transactionId} remains retained after worker exit: ${reason}.`,
  );
}

async function retryFailedForkCleanupAfterExit(
  runtimeId: string,
): Promise<void> {
  const pending = pendingFailedForkCleanups.get(runtimeId);
  if (pending === undefined) return;
  pending.exitConfirmed = true;
  if (pending.retryPromise !== undefined) {
    await pending.retryPromise;
    return;
  }
  const retry = (async () => {
    const journal = ensureForkCleanupJournal();
    if (pending.target !== undefined) {
      const invalidTargetReason =
        await validatePendingFailedForkCleanupTarget(pending);
      if (invalidTargetReason !== undefined) {
        // Do not promote, remove refs, complete the journal, or release either
        // reservation. This is deliberately terminal for this observed exit;
        // restart recovery retains the same fail-closed authority boundary.
        retainFailedForkCleanupAfterInvalidExitTarget(
          pending,
          invalidTargetReason,
        );
        return;
      }
      if (!pending.target.promoted) {
        await journal.promoteSourceToTarget({
          sessionFile: pending.target.sessionFile,
          sourceSessionFile: pending.sourceSessionFile,
          transactionId: pending.transactionId,
          discoveredSessionId: pending.target.sessionId,
          workspaceId: pending.target.workspaceId,
          ...(pending.target.projectId !== undefined
            ? { projectId: pending.target.projectId }
            : {}),
        });
        pending.target.promoted = true;
      }
      await journal.retryAfterConfirmedExit(
        pending.target.sessionFile,
        ensureWorkspaceStore(),
        projectStore,
      );
      if (await journal.blocks(pending.target.sessionFile)) {
        // A confirmed exit makes retry safe, not infallible. Keep every
        // reservation while a transient store/journal failure is retried.
        pending.retryTimer ??= setTimeout(() => {
          pending.retryTimer = undefined;
          void retryFailedForkCleanupAfterExit(runtimeId);
        }, 250);
        pending.retryTimer.unref();
        return;
      }
      retainedForkReservationFiles.delete(pending.target.sessionFile);
      chatSessionMutationReservations.delete(pending.target.sessionFile);
    } else {
      const released = await journal.completeSourceAfterConfirmedExit({
        sourceSessionFile: pending.sourceSessionFile,
        transactionId: pending.transactionId,
        childRuntimeId: runtimeId,
        confirmedByOwningProcess: true,
      });
      if (!released && (await journal.blocks(pending.sourceSessionFile))) {
        // The only remaining form is an unknown pre-spawn/spawn gap. Do not
        // retry or silently clear it: restart-safe repair requires an operator
        // to prove there was no surviving native child.
        diagnostics?.recordError(
          `Fork reservation ${pending.transactionId} remains blocked because child identity was not durably recorded before failure. Explicit safe journal repair is required for ${pending.sourceSessionFile}.`,
        );
        return;
      }
    }
    retainedForkReservationFiles.delete(pending.sourceSessionFile);
    chatSessionMutationReservations.delete(pending.sourceSessionFile);
    pendingFailedForkCleanups.delete(runtimeId);
    confirmedPendingChatAttachmentExits.delete(runtimeId);
    untrackPendingChatAttachmentWorker(runtimeId);
  })().catch((error) => {
    diagnostics?.recordError(
      `Failed to retry confirmed fork cleanup for ${runtimeId}: ${error instanceof Error ? error.message : String(error)}`,
    );
    pending.retryTimer ??= setTimeout(() => {
      pending.retryTimer = undefined;
      void retryFailedForkCleanupAfterExit(runtimeId);
    }, 250);
    pending.retryTimer.unref();
  });
  pending.retryPromise = retry;
  try {
    await retry;
  } finally {
    if (pending.retryPromise === retry) pending.retryPromise = undefined;
  }
}

function ensureWorkflowStore(): WorkflowStore {
  return requireAgentWorkflows(workflowInitialization);
}

function ensureWorkflowOccurrenceScheduler(): WorkflowOccurrenceScheduler {
  requireAgentWorkflows(workflowInitialization);
  if (workflowOccurrenceScheduler === undefined)
    throw new Error("Workflow occurrence scheduler is not initialized");
  return workflowOccurrenceScheduler;
}

function ensureWorkflowScheduler(): WorkflowScheduler {
  requireAgentWorkflows(workflowInitialization);
  if (workflowScheduler === undefined) {
    throw new Error("Workflow scheduler is not initialized");
  }
  return workflowScheduler;
}

async function rehydrateWorkflowRuns(workspaceId?: string): Promise<void> {
  if (workflowInitialization?.status !== "available") {
    return;
  }
  const store = ensureWorkflowStore();
  const scheduler = ensureWorkflowScheduler();
  await rehydratePersistedWorkflowRuns(
    await store.listRuns(),
    {
      resolveWorkspace: (workspaceId) => resolveWorkspaceProject(workspaceId),
      updateRun: (run) => store.updateRun(run),
      schedule: (run) => scheduler.schedule(run),
      emit: (run) => emitWorkflowRunEvent(run),
      recordError: (message) => diagnostics?.recordError(message),
    },
    Date.now(),
    workspaceId,
  );
  await rehydrateCanonicalWorkflowRuns(
    await store.listWorkflowRuns(),
    {
      resolveWorkspace: (id) => resolveWorkspaceProject(id),
      updateRun: (run) => store.updateWorkflowRun(run),
      schedule: (run) => ensureWorkflowOccurrenceScheduler().schedule(run),
      emit: emitCanonicalWorkflowRunEvent,
      recordError: (message) => diagnostics?.recordError(message),
    },
    Date.now(),
    workspaceId,
  );
}

function createWorkflowScheduler(
  store: SettingsStore,
  diagnosticsService: DiagnosticsService,
): WorkflowScheduler {
  return new WorkflowScheduler({
    createSession: async (workspaceId, ownership) => {
      let workflowOwnershipClaim: WorkflowRuntimeOwnershipClaim | undefined;
      const snapshot = await createChatSessionSnapshot(
        store,
        diagnosticsService,
        undefined,
        workspaceId,
        "sequential",
        ownership === undefined
          ? undefined
          : (runtimeId) => {
              workflowOwnershipClaim = claimWorkflowRuntimeOwnership(
                runtimeId,
                {
                  ...ownership,
                  workspaceId,
                },
              );
              return workflowOwnershipClaim;
            },
      );
      return {
        runtimeId: snapshot.runtimeId,
        state: snapshot.state,
        messages: snapshot.messages,
        workflowOwnershipClaim,
      };
    },
    prompt: async (runtimeId, text) => {
      const adapter = chatAdapter;
      if (adapter === undefined || !adapter.hasRuntime(runtimeId)) {
        throw new Error(
          `Workflow chat runtime is no longer attached: ${runtimeId}`,
        );
      }
      await adapter.prompt(runtimeId, { text });
    },
    getSnapshot: async (runtimeId) => {
      const adapter = chatAdapter;
      if (adapter === undefined || !adapter.hasRuntime(runtimeId)) {
        throw new Error(
          `Workflow chat runtime is no longer attached: ${runtimeId}`,
        );
      }
      const snapshot = await getChatSnapshotForRuntime(
        adapter,
        runtimeId,
        chatRuntimeModes.get(runtimeId) ?? resolveChatBackendMode(),
      );
      return {
        runtimeId: snapshot.runtimeId,
        state: snapshot.state,
        messages: snapshot.messages,
      };
    },
    closeSession: async (runtimeId) => closeWorkflowAttachedRuntime(runtimeId),
    configureSession: async (runtimeId, settings) => {
      const adapter = chatAdapter;
      if (adapter === undefined || !adapter.hasRuntime(runtimeId)) {
        throw new Error(
          `Workflow chat runtime is no longer attached: ${runtimeId}`,
        );
      }
      if (settings.model !== undefined) {
        await adapter.request(runtimeId, "set_model", settings.model);
      }
      if (settings.thinkingLevel !== undefined) {
        await adapter.request(runtimeId, "set_thinking_level", {
          level: settings.thinkingLevel,
        });
      }
      const state = await adapter.getRuntimeStatus(runtimeId);
      const modelId = typeof state.model === "string" ? state.model : undefined;
      const provider =
        typeof state.provider === "string" ? state.provider : undefined;
      if (
        settings.model?.modelId !== undefined &&
        modelId !== settings.model.modelId
      ) {
        throw new Error(
          `Pi did not apply workflow model override: ${settings.model.modelId}`,
        );
      }
      if (
        settings.model?.provider !== undefined &&
        provider !== settings.model.provider
      ) {
        throw new Error(
          `Pi did not apply workflow provider override: ${settings.model.provider}`,
        );
      }
      if (
        settings.thinkingLevel !== undefined &&
        state.thinkingLevel !== settings.thinkingLevel
      ) {
        throw new Error(
          `Pi did not apply workflow thinking override: ${settings.thinkingLevel}`,
        );
      }
    },
    getRun: (runId) => ensureWorkflowStore().getRun(runId),
    persist: (run) => ensureWorkflowStore().updateRun(run),
    emit: emitWorkflowRunEvent,
    onShutdownStatusChange: (status, workspaceId) =>
      emitWorkflowShutdownStatusEvent("legacy", status, workspaceId),
  });
}

function createWorkflowOccurrenceScheduler(
  store: SettingsStore,
  diagnosticsService: DiagnosticsService,
): WorkflowOccurrenceScheduler {
  return new WorkflowOccurrenceScheduler({
    createSession: async (workspaceId, ownership) => {
      let workflowOwnershipClaim: WorkflowRuntimeOwnershipClaim | undefined;
      const snapshot = await createChatSessionSnapshot(
        store,
        diagnosticsService,
        undefined,
        workspaceId,
        "sequential",
        ownership === undefined
          ? undefined
          : (runtimeId) => {
              workflowOwnershipClaim = claimWorkflowRuntimeOwnership(
                runtimeId,
                {
                  ...ownership,
                  workspaceId,
                },
              );
              return workflowOwnershipClaim;
            },
      );
      return {
        runtimeId: snapshot.runtimeId,
        state: snapshot.state,
        messages: snapshot.messages,
        workflowOwnershipClaim,
      };
    },
    prompt: async (runtimeId, text) => {
      const adapter = chatAdapter;
      if (adapter === undefined || !adapter.hasRuntime(runtimeId)) {
        throw new Error(
          `Workflow chat runtime is no longer attached: ${runtimeId}`,
        );
      }
      await adapter.prompt(runtimeId, { text });
    },
    getSnapshot: async (runtimeId) => {
      const adapter = chatAdapter;
      if (adapter === undefined || !adapter.hasRuntime(runtimeId)) {
        throw new Error(
          `Workflow chat runtime is no longer attached: ${runtimeId}`,
        );
      }
      const snapshot = await getChatSnapshotForRuntime(
        adapter,
        runtimeId,
        chatRuntimeModes.get(runtimeId) ?? resolveChatBackendMode(),
      );
      return {
        runtimeId: snapshot.runtimeId,
        state: snapshot.state,
        messages: snapshot.messages,
      };
    },
    closeSession: async (runtimeId) => closeWorkflowAttachedRuntime(runtimeId),
    configureSession: async (runtimeId, settings) => {
      const adapter = chatAdapter;
      if (adapter === undefined || !adapter.hasRuntime(runtimeId)) {
        throw new Error(
          `Workflow chat runtime is no longer attached: ${runtimeId}`,
        );
      }
      if (settings.model !== undefined) {
        await adapter.request(runtimeId, "set_model", settings.model);
      }
      if (settings.thinkingLevel !== undefined) {
        await adapter.request(runtimeId, "set_thinking_level", {
          level: settings.thinkingLevel,
        });
      }
      const state = await adapter.getRuntimeStatus(runtimeId);
      const modelId = typeof state.model === "string" ? state.model : undefined;
      const provider =
        typeof state.provider === "string" ? state.provider : undefined;
      if (
        settings.model?.modelId !== undefined &&
        modelId !== settings.model.modelId
      ) {
        throw new Error(
          `Pi did not apply workflow model override: ${settings.model.modelId}`,
        );
      }
      if (
        settings.model?.provider !== undefined &&
        provider !== settings.model.provider
      ) {
        throw new Error(
          `Pi did not apply workflow provider override: ${settings.model.provider}`,
        );
      }
      if (
        settings.thinkingLevel !== undefined &&
        state.thinkingLevel !== settings.thinkingLevel
      ) {
        throw new Error(
          `Pi did not apply workflow thinking override: ${settings.thinkingLevel}`,
        );
      }
    },
    getRun: (runId) => ensureWorkflowStore().getWorkflowRun(runId),
    persist: (run) => ensureWorkflowStore().updateWorkflowRun(run),
    emit: emitCanonicalWorkflowRunEvent,
    onShutdownStatusChange: (status, workspaceId) =>
      emitWorkflowShutdownStatusEvent("canonical", status, workspaceId),
    onWorkspaceRuntimeLifecycleAvailable: (workspaceId, listener) =>
      workspaceRuntimeLifecycle.onCreationAvailable(workspaceId, listener),
    isWorkspaceAvailable: async (workspaceId) => {
      try {
        await requireOpenWorkspace(workspaceId);
        return true;
      } catch {
        return false;
      }
    },
  });
}

async function validateWorkflowPaths(
  template: import("../shared/workflowSchemas.js").WorkflowTemplate,
  inputs: Record<string, string>,
  project: ProjectRef,
): Promise<void> {
  const values = [
    ...(template.context?.relevantPaths ?? []),
    ...template.inputs
      .filter((input) => input.type === "path")
      .map((input) => inputs[input.id] ?? input.defaultValue)
      .filter((value): value is string => value !== undefined),
  ];
  for (const value of values) {
    const resolved = path.isAbsolute(value)
      ? path.resolve(value)
      : path.resolve(project.canonicalPath, value);
    const canonical = await safeRealpath(resolved);
    if (
      canonical === undefined ||
      !isCanonicalPathInside(canonical, project.canonicalPath)
    ) {
      throw new Error(
        `Workflow path is unavailable or outside its authorized workspace project: ${value}`,
      );
    }
  }
}

async function resolveWorkflowWorkspaceId(
  requestedWorkspaceId: string | undefined,
  templateWorkspaceId: string | undefined,
): Promise<string> {
  if (
    requestedWorkspaceId !== undefined &&
    templateWorkspaceId !== undefined &&
    requestedWorkspaceId !== templateWorkspaceId
  ) {
    throw new Error(
      "Workflow template is authorized for a different workspace.",
    );
  }
  const workspaceId =
    templateWorkspaceId ??
    requestedWorkspaceId ??
    (await ensureWorkspaceStore().getActiveWorkspace())?.id;
  if (workspaceId === undefined) {
    throw new Error("No workspace is selected for this workflow run.");
  }
  await requireOpenWorkspace(workspaceId);
  return workspaceId;
}

async function migrateLegacyProjectsToWorkspaces(): Promise<void> {
  const projects = ensureProjectStore();
  const listed = await projects.list();
  if (listed.projects.length === 0) {
    // Project activation happens lazily during local-only bootstrap. Do not
    // seal an empty migration before that compatibility project exists.
    return;
  }
  const refs = (
    await Promise.all(
      listed.projects.map(async (project) => {
        const refs = await projects.getSessionRefs(project.id);
        const attachable = [];
        for (const ref of refs) {
          if (!(await ensureForkCleanupJournal().blocks(ref.sessionFile))) {
            attachable.push({ ...ref, projectId: project.id });
          }
        }
        return attachable;
      }),
    )
  ).flat();
  await ensureWorkspaceStore().migrateLegacyProjects({
    ...(listed.activeProjectId
      ? { activeProjectId: listed.activeProjectId }
      : {}),
    projects: listed.projects.map((project) => ({
      id: project.id,
      displayName: project.displayName,
      createdAtMs: project.lastOpenedAt,
      updatedAtMs: project.lastOpenedAt,
      lastOpenedAtMs: project.lastOpenedAt,
    })),
    sessionRefs: refs,
  });
}

async function projectWorkspaceListResult(): Promise<WorkspaceListResult> {
  const [listedWorkspaces, listedProjects] = await Promise.all([
    ensureWorkspaceStore().list(),
    ensureProjectStore().list(),
  ]);
  const projectsById = new Map(
    listedProjects.projects.map((project) => [project.id, project]),
  );
  const toRef = (workspace: WorkspaceRecord): WorkspaceRef => {
    const defaultProject = workspace.defaultProjectId
      ? projectsById.get(workspace.defaultProjectId)
      : undefined;
    return {
      id: workspace.id,
      name: workspace.name,
      ...(workspace.isDefault ? { isDefault: true } : {}),
      ...(workspace.defaultProjectId
        ? { defaultProjectId: workspace.defaultProjectId }
        : {}),
      ...(defaultProject ? { defaultProject } : {}),
      lastOpenedAt: workspace.lastOpenedAtMs,
    };
  };
  return {
    ...(listedWorkspaces.activeWorkspaceId
      ? { activeWorkspaceId: listedWorkspaces.activeWorkspaceId }
      : {}),
    ...(listedWorkspaces.activeWorkspace
      ? { activeWorkspace: toRef(listedWorkspaces.activeWorkspace) }
      : {}),
    workspaces: listedWorkspaces.workspaces.map(toRef),
    ...(listedWorkspaces.archivedWorkspaces?.length
      ? {
          archivedWorkspaces: listedWorkspaces.archivedWorkspaces.map(toRef),
        }
      : {}),
  };
}

function chatSessionAccessPorts(): ChatSessionAccessPorts {
  return {
    workspace: ensureWorkspaceStore(),
    project: ensureProjectStore(),
    resolveManagedProject: resolveManagedRuntimeProject,
    isRealBackend: () => resolveChatBackendMode() === "real",
  };
}

async function requireOpenWorkspace(
  workspaceId: string,
): Promise<WorkspaceRecord> {
  return requireOpenChatWorkspace(chatSessionAccessPorts(), workspaceId);
}

async function resolveChatCreationContext(
  requestedWorkspaceId: string | undefined,
  requestedProjectId: string | undefined,
): Promise<{ workspaceId: string; project?: ProjectRef }> {
  return resolveChatSessionCreationContext(
    chatSessionAccessPorts(),
    requestedWorkspaceId,
    requestedProjectId,
  );
}

async function resolveWorkspaceProject(
  workspaceId: string,
  requestedProjectId?: string,
): Promise<ProjectRef> {
  return resolveChatWorkspaceProject(
    chatSessionAccessPorts(),
    workspaceId,
    requestedProjectId,
  );
}

async function resolveWorkspaceRepositoryProject(
  workspaceId: string,
): Promise<ProjectRef> {
  return resolveChatWorkspaceRepositoryProject(
    chatSessionAccessPorts(),
    workspaceId,
  );
}

async function resolveManagedRuntimeProject(): Promise<ManagedRuntimeProjectRef> {
  const piDeckHome = resolvePiDeckHome(process.env);
  await fs.mkdir(piDeckHome, { recursive: true, mode: 0o700 });
  const canonicalHome = await canonicalFilesystemPath(piDeckHome);
  const runtimeDirectory = path.join(piDeckHome, managedRuntimeDirectoryName);

  try {
    await fs.mkdir(runtimeDirectory, { mode: 0o700 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") {
      throw error;
    }
  }

  const runtimeStat = await fs.lstat(runtimeDirectory);
  if (runtimeStat.isSymbolicLink() || !runtimeStat.isDirectory()) {
    throw new Error(
      "Pi Deck's managed runtime context is not a safe directory.",
    );
  }
  const canonicalRuntimeDirectory =
    await canonicalFilesystemPath(runtimeDirectory);
  if (!isCanonicalPathInside(canonicalRuntimeDirectory, canonicalHome)) {
    throw new Error(
      "Pi Deck's managed runtime context resolved outside its application data directory.",
    );
  }
  await fs.chmod(canonicalRuntimeDirectory, 0o700);

  return {
    id: managedRuntimeProjectId,
    path: canonicalRuntimeDirectory,
    canonicalPath: canonicalRuntimeDirectory,
    displayName: "Pi Deck managed runtime",
    lastOpenedAt: 0,
    [managedRuntimeProjectBrand]: true,
  };
}

function isManagedRuntimeProject(
  project: ProjectRef | undefined,
): project is ManagedRuntimeProjectRef {
  return (
    project !== undefined &&
    (project as Partial<ManagedRuntimeProjectRef>)[
      managedRuntimeProjectBrand
    ] === true
  );
}

async function addSessionToWorkspace(
  settings: SettingsStore,
  workspaceId: string,
  sessionFile: string,
): Promise<{ workspaceId: string; sessionFile: string }> {
  return withChatSessionDiscovery(undefined, (assertActive) =>
    addSessionToWorkspaceUnderLease(
      settings,
      workspaceId,
      sessionFile,
      assertActive,
    ),
  );
}

async function addSessionToWorkspaceUnderLease(
  settings: SettingsStore,
  workspaceId: string,
  sessionFile: string,
  assertActive: () => void,
): Promise<{ workspaceId: string; sessionFile: string }> {
  const canonical = await canonicalSessionFilePath(sessionFile);
  return withChatSessionMutation(
    canonical,
    "Finish the attached session before changing its workspace.",
    async () => {
      const project = await resolveWorkspaceRepositoryProject(workspaceId);
      const launch = await resolveRealChatLaunchConfig(settings, project);
      const sessionDir = launch.effective.config.sessionDir;
      if (sessionDir === undefined) {
        throw new Error("No Pi session directory is configured.");
      }
      const validation = await validatePiSessionFile({
        sessionFile,
        sessionDir,
      });
      if (!validation.ok) {
        throw new Error(
          `Session is not eligible for workspace import: ${validation.reason}.`,
        );
      }
      await assertForkCleanupTargetAvailable(
        validation.sessionFile,
        "imported",
      );
      const stat = await fs.stat(validation.sessionFile);
      const refreshed = await readPiSessionSummary({
        sessionFile: validation.sessionFile,
        sessionDir,
      });
      assertActive();
      const result = await ensureWorkspaceStore().upsertSessionRef(
        workspaceId,
        refreshed.summary ?? {
          id: validation.sessionFile,
          sessionFile: validation.sessionFile,
          cwd: validation.cwd,
          title: path.basename(validation.sessionFile, ".jsonl"),
          updatedAtMs: stat.mtimeMs,
          createdAtMs: stat.birthtimeMs,
          messageCount: 0,
        },
      );
      const usageRecovery =
        await ensureWorkspaceUsageStore().refreshSessionFileUsage({
          workspaceId: result.workspaceId,
          sessionFile: result.sessionFile,
          source: "session",
        });
      for (const diagnostic of usageRecovery.diagnostics) {
        diagnostics?.recordError(diagnostic);
      }
      return {
        workspaceId: result.workspaceId,
        sessionFile: result.sessionFile,
      };
    },
  );
}

async function listUnassignedWorkspaceSessions(
  settings: SettingsStore,
): Promise<ChatListSessionsResult> {
  return withChatSessionDiscovery("unassigned", (assertActive) =>
    listUnassignedWorkspaceSessionsUnderLease(settings, assertActive),
  );
}

async function listUnassignedWorkspaceSessionsUnderLease(
  settings: SettingsStore,
  assertActive: () => void,
): Promise<ChatListSessionsResult> {
  const workspace = await ensureWorkspaceStore().getActiveWorkspace();
  if (workspace === undefined) {
    throw new Error("No active workspace is selected.");
  }
  const project = await resolveWorkspaceRepositoryProject(workspace.id);
  const launch = await resolveRealChatLaunchConfig(settings, project);
  const sessionDir = launch.effective.config.sessionDir;
  if (sessionDir === undefined) {
    return {
      projectCwd: launch.projectCwd,
      workspaceId: workspace.id,
      projectId: launch.projectId,
      sessions: [],
      diagnostics: ["No Pi session directory is configured."],
    };
  }
  const scanned = await scanSessionRepository({
    sessionDir,
    maxDepth: 4,
    maxFiles: 20_000,
    maxTotalBytes: 250 * 1024 * 1024,
    maxWallTimeMs: 15_000,
  });
  assertActive();
  const attachableSessions = await filterForkCleanupBlockedSessions(
    scanned.sessions,
    scanned.diagnostics,
    "unassigned session discovery",
  );
  assertActive();
  const sessionsWithOwners = await Promise.all(
    attachableSessions.map(async (session) => ({
      session,
      owner: await ensureWorkspaceStore().getSessionOwner(session.sessionFile),
    })),
  );
  assertActive();
  return {
    projectCwd: launch.projectCwd,
    workspaceId: workspace.id,
    projectId: launch.projectId,
    sessionDir,
    sessions: sessionsWithOwners.flatMap(({ session, owner }) =>
      owner === undefined ? [session] : [],
    ),
    diagnostics: scanned.diagnostics,
  };
}

/**
 * Convert a renderer-supplied project ID into a main-owned project record.
 *
 * The ID is an opaque key, even though P0 records currently use canonical
 * paths as IDs. Only ProjectStore decides which root it maps to; downstream
 * chat code receives a record and never a renderer string. Fake mode has no
 * project-scoped filesystem work and keeps its synthetic demo project
 * compatibility, so it intentionally discards this optional hint.
 */
async function authorizeRendererChatProject(
  projectId?: string,
): Promise<ProjectRef | undefined> {
  return authorizeChatSessionProject(chatSessionAccessPorts(), projectId);
}

/**
 * Build the first renderer payload strictly from local stores. In particular,
 * do not call ensureChatAdapter(), resolveRealChatLaunchConfig(), or
 * listChatSessions() here: each can eventually start Pi or scan its session
 * repository. The renderer asks for a fresh list only after this shell paints.
 */
async function getAppBootstrapState(
  store: SettingsStore,
  diagnosticsService: DiagnosticsService,
): Promise<AppBootstrapState> {
  return withChatSessionDiscovery(undefined, (assertActive) =>
    getAppBootstrapStateUnderLease(store, diagnosticsService, assertActive),
  );
}

async function getAppBootstrapStateUnderLease(
  store: SettingsStore,
  diagnosticsService: DiagnosticsService,
  assertActive: () => void,
): Promise<AppBootstrapState> {
  const settings = await store.get();
  const projects = ensureProjectStore();
  const listedProjects = await projects.list();
  const explicitProject = hasBootstrapProjectOverride(settings);
  const mode = resolveChatBackendMode();
  const needsProjectActivation =
    explicitProject || listedProjects.activeProject === undefined;
  const project =
    !needsProjectActivation && listedProjects.activeProject !== undefined
      ? listedProjects.activeProject
      : mode === "real"
        ? await projects.upsertAndActivateProject(
            await resolveBootstrapProjectCwd(settings),
          )
        : projectRefFromCwd(await resolveBootstrapProjectCwd(settings));
  const projectList =
    mode === "real" && needsProjectActivation
      ? await projects.list()
      : listedProjects;
  const workspaceStateBeforeMigration = await ensureWorkspaceStore().list();
  const shouldKeepDefaultWorkspaceActive =
    workspaceStateBeforeMigration.workspaces.length === 0 ||
    workspaceStateBeforeMigration.activeWorkspace?.isDefault === true;
  if (mode === "real") {
    assertActive();
    await migrateLegacyProjectsToWorkspaces();
  }
  assertActive();
  await ensureWorkspaceStore().ensureDefaultWorkspace({
    activate: shouldKeepDefaultWorkspaceActive,
  });
  let activeWorkspace = await ensureWorkspaceStore().getActiveWorkspace();
  if (activeWorkspace === undefined) {
    activeWorkspace = await ensureWorkspaceStore().ensureDefaultWorkspace({
      activate: true,
    });
  }
  const workspaceList = await projectWorkspaceListResult();
  const cachedSessions =
    mode === "real"
      ? await filterForkCleanupBlockedSessions(
          await ensureWorkspaceStore().getCachedSessionSummaries(
            activeWorkspace.id,
          ),
          [],
          "bootstrap workspace cache",
        )
      : [];
  assertActive();

  return {
    backendMode: mode,
    version: app.getVersion(),
    settings,
    diagnostics: diagnosticsService.getSummary(settings),
    project,
    projects: projectList.projects,
    workspace:
      workspaceList.activeWorkspace ??
      workspaceList.workspaces.find((item) => item.id === activeWorkspace.id),
    workspaces: workspaceList.workspaces,
    ...(workspaceList.archivedWorkspaces
      ? { archivedWorkspaces: workspaceList.archivedWorkspaces }
      : {}),
    cachedSessions,
  };
}

function hasBootstrapProjectOverride(_settings: AppSettings): boolean {
  // Persisted settings.projectCwd is only a fallback when ProjectStore has no
  // active project. Treating it as explicit would undo a recent-project switch
  // on every restart.
  return (
    selectedRealProjectCwd !== undefined ||
    (process.env.PI_DECK_PROJECT_CWD?.trim().length ?? 0) > 0
  );
}

function projectRefFromCwd(cwd: string): ProjectRef {
  return {
    id: cwd,
    path: cwd,
    canonicalPath: cwd,
    displayName: path.basename(cwd) || cwd,
    lastOpenedAt: Date.now(),
  };
}

async function resolveBootstrapProjectCwd(
  settings: AppSettings,
): Promise<string> {
  const requested =
    selectedRealProjectCwd ??
    process.env.PI_DECK_PROJECT_CWD ??
    settings.projectCwd ??
    process.cwd();
  return canonicalProjectPath(requested);
}

function nextTestProjectPickPath(): string | undefined {
  const singlePath = process.env.PI_DECK_TEST_PICK_PROJECT_CWD;
  if (singlePath !== undefined && singlePath.trim().length > 0) {
    return singlePath;
  }

  const pathQueue = process.env.PI_DECK_TEST_PICK_PROJECT_CWDS;
  if (pathQueue === undefined || pathQueue.trim().length === 0) {
    return undefined;
  }

  if (testProjectPickQueue === undefined) {
    const parsed = JSON.parse(pathQueue) as unknown;
    testProjectPickQueue = Array.isArray(parsed)
      ? parsed.filter((item): item is string => typeof item === "string")
      : [];
  }

  return testProjectPickQueue.shift();
}

async function pickProjectByPathForTest(
  projectPath: string,
  store: SettingsStore,
): Promise<PickProjectResult> {
  if (projectPath === "__cancel__") {
    return { selected: false } as const;
  }
  const canonicalPath = await fs.realpath(projectPath);
  selectedRealProjectCwd = canonicalPath;
  await store.update({ projectCwd: canonicalPath });
  const project =
    await ensureProjectStore().upsertAndActivateProject(canonicalPath);
  return { selected: true, project };
}

async function ensureChatAdapter(
  store: SettingsStore,
  diagnosticsService: DiagnosticsService,
): Promise<SinglePiAdapter> {
  if (chatAdapter !== undefined) {
    return chatAdapter;
  }
  if (chatAdapterPromise !== undefined) {
    return chatAdapterPromise;
  }

  const initialization = initializeChatAdapter(store, diagnosticsService);
  chatAdapterPromise = initialization;
  try {
    return await initialization;
  } finally {
    if (chatAdapterPromise === initialization) {
      chatAdapterPromise = undefined;
    }
  }
}

async function startDelegationBridge(): Promise<void> {
  const bridge = new DelegationBridgeServer({
    stateDir: path.join(app.getPath("userData"), "delegate-bridge"),
    // The bridge binds parentId from the capability; this is the only place
    // extension mode queries obtain their runtime's live manager state.
    getParentMode: (parentRuntimeId) => {
      try {
        return multitaskSupervisor?.mode(parentRuntimeId) ?? "sequential";
      } catch {
        return "sequential";
      }
    },
  });
  const credentials = await bridge.start();
  delegationBridge = bridge;
  delegationCredentials = { socketPath: credentials.socketPath };
  bridge.onDelegate((request) => void handleDelegateRequest(request));
  bridge.onInputResponse((response) => void handleDelegateInput(response));
}

async function deckDelegateExtensionPath(): Promise<string> {
  const output = path.join(
    app.getPath("userData"),
    "extensions",
    "deck-delegate.ts",
  );
  await writeDeckDelegateExtension(output);
  return output;
}

async function deckDelegateHarnessPath(
  delegateExtensionPath: string,
): Promise<string | undefined> {
  if (process.env.PI_DECK_E2E_DELEGATE_HARNESS !== "1") return undefined;
  const output = path.join(
    app.getPath("userData"),
    "extensions",
    "deck-delegate-acceptance-harness.ts",
  );
  await writeDeckDelegateAcceptanceHarness(output, delegateExtensionPath);
  return output;
}

function delegateEnvironment(
  base: NodeJS.ProcessEnv,
  parentRuntimeId: string,
): NodeJS.ProcessEnv {
  const credentials = delegationCredentials;
  const capability = delegationBridge?.registerParent(parentRuntimeId);
  if (!credentials || !capability)
    throw new Error("Delegation bridge is not available.");
  return {
    ...base,
    [DECK_DELEGATE_ENDPOINT_ENV]: `unix:${credentials.socketPath}`,
    [DECK_DELEGATE_CAPABILITY_ENV]: capability,
    [DECK_DELEGATE_PARENT_RUNTIME_ENV]: parentRuntimeId,
  };
}

async function handleDelegateRequest(request: DelegateRequest): Promise<void> {
  // Authentication capability, not untrusted payload, binds this connection.
  const payload = request.payload;
  const parentId = request.parentId;
  const supervisor = multitaskSupervisor;
  if (!parentId || !supervisor || !delegationBridge) {
    delegationBridge?.sendChildResult({
      connectionId: request.connectionId,
      toolCallId: request.toolCallId,
      outcome: "failed",
      handoff: {
        summary: "Parallel multitasking is not enabled for this parent.",
      },
    });
    return;
  }
  if (!isMultitaskMode(parentId, "parallel") || !chatRuntimeIds.has(parentId)) {
    delegationBridge?.sendChildResult({
      connectionId: request.connectionId,
      toolCallId: request.toolCallId,
      outcome: "failed",
      handoff: {
        summary: "Parallel multitasking is not enabled for this parent.",
      },
    });
    return;
  }
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    delegationBridge.sendChildResult({
      connectionId: request.connectionId,
      toolCallId: request.toolCallId,
      outcome: "failed",
      handoff: { summary: "Invalid delegate action." },
    });
    return;
  }
  const inputAction = payload as {
    action?: unknown;
    taskNumber?: unknown;
    input?: unknown;
  };
  if (inputAction.action === "provide_input") {
    if (
      !Number.isSafeInteger(inputAction.taskNumber) ||
      (inputAction.taskNumber as number) < 1 ||
      typeof inputAction.input !== "string" ||
      !inputAction.input.trim()
    ) {
      delegationBridge.sendChildResult({
        connectionId: request.connectionId,
        toolCallId: request.toolCallId,
        outcome: "failed",
        handoff: { summary: "A task number and input are required." },
      });
      return;
    }
    try {
      await supervisor.provideInput(
        parentId,
        inputAction.taskNumber as number,
        inputAction.input,
      );
      delegationBridge.sendChildResult({
        connectionId: request.connectionId,
        toolCallId: request.toolCallId,
        outcome: "completed",
        handoff: {
          summary: `Input delivered to task #${inputAction.taskNumber}.`,
        },
      });
    } catch (error) {
      delegationBridge.sendChildResult({
        connectionId: request.connectionId,
        toolCallId: request.toolCallId,
        outcome: "failed",
        handoff: {
          summary:
            error instanceof Error ? error.message : "Unable to deliver input.",
        },
      });
    }
    return;
  }
  const productTaskState = taskSessionOrchestrator?.state(parentId);
  if (
    (productTaskState?.tasks.length ?? 0) > 0 ||
    legacyNonterminalTaskCount(parentId) >= 10
  ) {
    delegationBridge.sendChildResult({
      connectionId: request.connectionId,
      toolCallId: request.toolCallId,
      outcome: "failed",
      handoff: {
        summary:
          "The compatibility bridge cannot bypass this parent's 10-task limit or run beside product task sessions.",
      },
    });
    return;
  }
  if (typeof (payload as { task?: unknown }).task !== "string") {
    delegationBridge.sendChildResult({
      connectionId: request.connectionId,
      toolCallId: request.toolCallId,
      outcome: "failed",
      handoff: { summary: "Invalid delegate task." },
    });
    return;
  }
  const task = (payload as { task: string; name?: unknown }).task.trim();
  const name =
    typeof (payload as { name?: unknown }).name === "string"
      ? (payload as { name: string }).name.trim()
      : "Delegated task";
  if (!task || task.length > 16_000 || name.length > 256) {
    delegationBridge.sendChildResult({
      connectionId: request.connectionId,
      toolCallId: request.toolCallId,
      outcome: "failed",
      handoff: { summary: "Delegate task exceeds Deck limits." },
    });
    return;
  }
  const number = nextDelegatedTaskNumber++;
  try {
    delegateCalls.set(`${parentId}:${number}`, {
      connectionId: request.connectionId,
      toolCallId: request.toolCallId,
    });
    supervisor.enqueue(parentId, {
      number,
      name: name || "Delegated task",
      brief: { text: task },
    });
  } catch (error) {
    delegateCalls.delete(`${parentId}:${number}`);
    delegationBridge.sendChildResult({
      connectionId: request.connectionId,
      toolCallId: request.toolCallId,
      outcome: "failed",
      handoff: {
        summary:
          error instanceof Error ? error.message : "Unable to queue child.",
      },
    });
  }
}

async function initializeChatAdapter(
  store: SettingsStore,
  diagnosticsService: DiagnosticsService,
): Promise<SinglePiAdapter> {
  const mode = resolveChatBackendMode();
  maxRunningWorkers = (await store.get()).maxRunningSessions;
  const adapter = new SinglePiAdapter();
  const capacity = new WorkerCapacity(() => adapter.workerCount());
  const unsubscribe = adapter.onEvent((event) => {
    const parsed = chatRuntimeEventSchema.safeParse(event);
    if (!parsed.success) {
      diagnosticsService.recordError(
        `Dropping invalid chat event: ${parsed.error.message}`,
      );
      return;
    }
    // Private delegated workers share the adapter only for capacity and RPC;
    // their events/transcript identities never cross into renderer chat state.
    if (chatRuntimeIds.has(parsed.data.runtimeId)) {
      // A timed-out response write may still be queued in Pi's stdin. Do not
      // surface any subsequent dialogs from that quarantined worker as
      // actionable while its teardown waits for actual process exit.
      if (trackExtensionUiRuntimeEvent(parsed.data)) {
        sendChatEventToRenderer(parsed.data);
      }
      if (parsed.data.type === "agent_end") {
        void adapter
          .getMessages(parsed.data.runtimeId)
          .then((messages) =>
            recordRuntimeMessagesUsage({
              runtimeId: parsed.data.runtimeId,
              messages,
              source: "session",
            }),
          )
          .catch((error) => {
            diagnosticsService.recordError(
              `Failed to record usage for ${parsed.data.runtimeId}: ${error instanceof Error ? error.message : String(error)}`,
            );
          });
      }
    }
    // Workflow handling runs before worker-exit cleanup. agent_end needs the
    // live worker to read its final transcript; worker_exit itself is handled
    // as a terminal workflow failure before the adapter forgets the worker.
    const ownership = workflowRuntimeOwnership.get(parsed.data.runtimeId);
    void forwardWorkflowRuntimeEvent(parsed.data as WorkflowRuntimeEvent, {
      legacy: workflowScheduler,
      canonical: workflowOccurrenceScheduler,
      ...(ownership === undefined
        ? {}
        : {
            owner: {
              runId: ownership.runId,
              itemId: ownership.itemId,
              itemKind: ownership.itemKind,
              ...(ownership.ownerToken === undefined
                ? {}
                : { ownerToken: ownership.ownerToken }),
            },
          }),
    }).catch((error) => {
      diagnosticsService.recordError(
        `Workflow runtime event handling failed for ${parsed.data.runtimeId}: ${error instanceof Error ? error.message : String(error)}`,
      );
    });
    if (parsed.data.type === "worker_exit") {
      // Fork compensation may only run after this terminal event. Preserve an
      // early proof for a cancelled pre-registration fork whose catch has not
      // yet installed its compensation record.
      if (pendingChatAttachmentWorkers.has(parsed.data.runtimeId)) {
        confirmedPendingChatAttachmentExits.add(parsed.data.runtimeId);
      }
      void retryFailedForkCleanupAfterExit(parsed.data.runtimeId);
      chatRuntimeShutdownFailures.confirmExit(parsed.data.runtimeId);
      // PiWorker's adapter listener removes the exact exited worker after
      // forwarding this event. Do not delete by runtime id here: an old exit
      // must never erase a replacement that reused that id.
      const preserveAttachments = attachmentPreservingRuntimeClosures.has(
        parsed.data.runtimeId,
      );
      forgetChatRuntime(parsed.data.runtimeId, {
        preserveAttachments,
        shutdownConfirmed: true,
      });
      taskSessionOrchestrator?.scheduleAll();
    }
  });

  // Creating an adapter only installs routing and capacity bookkeeping. A
  // worker is created by an explicit create/resume/send path, never merely by
  // making the app interactive.
  chatBackendMode = mode;
  chatEventUnsubscribe = unsubscribe;
  chatWorkerCapacity = capacity;
  chatAdapter = adapter;
  taskSessionOrchestrator = new TaskSessionOrchestrator({
    plan: (parentId, prompt, runtimeContext) =>
      planTaskSession(adapter, store, parentId, prompt, runtimeContext),
    resolveWorkerSettings: ({ parentId, parentSettings, promptSettings }) => ({
      ...parentSettings,
      ...taskSessionSettings.get(parentId),
      ...promptSettings,
    }),
    createWorker: (launch) => createTaskSessionWorker(adapter, store, launch),
    hasGlobalCapacity: (parentId) =>
      capacityAvailable() && legacyNonterminalTaskCount(parentId) === 0,
    isCapacityUnavailable: (error) => error instanceof WorkerCapacityError,
    synthesize: (input) => synthesizeTaskSession(adapter, input),
    hasSynthesisDelivery: ({ parentId, delivery }) =>
      parentHasSynthesisDelivery(adapter, parentId, delivery),
    // This awaitable path is the synthesis outbox write-ahead barrier. Normal
    // state projection remains best-effort, but no parent report crosses the
    // external Pi boundary until this durable snapshot succeeds.
    persistSynthesisDelivery: async (parentId, state) => {
      const sessionFile = chatRuntimeSessionFiles.get(parentId);
      if (!sessionFile || !taskSessionStateStore)
        throw new Error("Parent synthesis state has no durable session store.");
      await taskSessionStateStore.set(sessionFile, state);
    },
    onState: (parentId) => {
      emitTaskSessionState(parentId);
      void persistTaskSession(parentId).catch((error) => {
        diagnostics?.recordError(
          `Failed to persist task-session state for ${parentId}: ${error instanceof Error ? error.message : String(error)}`,
        );
      });
    },
  });
  multitaskSupervisor = new MultitaskSupervisor({
    hasCapacity: () => capacityAvailable(),
    createWorker: (launch) =>
      createDelegatedChild(
        adapter,
        store,
        launch.parentId,
        launch.task,
        launch.callbacks,
      ),
    onParentNotification: (notification) =>
      handleMultitaskNotification(notification),
  });
  return adapter;
}

async function createChatWorker(
  adapter: SinglePiAdapter,
  store: SettingsStore,
  mode: ChatBackendMode,
  capacity: WorkerCapacity,
  project: ProjectRef | undefined,
  workspaceId: string,
  lifecycleOperation: ChatLifecycleOperation,
  initialMultitaskMode: "sequential" | "parallel" = "sequential",
  onRegistered?: (runtimeId: string) => void,
): Promise<ChatWorkerSpec> {
  const workerSpec = await spawnChatAttachmentWorker(
    lifecycleOperation,
    adapter,
    async () =>
      mode === "real"
        ? createRealChatWorker(adapter, store, capacity, project, workspaceId)
        : createFakeChatWorker(adapter, store, capacity, workspaceId),
  );
  const runtimeId = workerSpec.worker.runtimeId;
  try {
    assertChatLifecycleOperationActive(lifecycleOperation);
    registerChatWorker(workerSpec, mode, initialMultitaskMode);
    onRegistered?.(runtimeId);
    return workerSpec;
  } catch (error) {
    try {
      await closeAttachedChatRuntime(adapter, runtimeId);
    } catch (cleanupError) {
      diagnostics?.recordError(
        `Failed to clean up chat worker ${runtimeId} after registration failure: ${cleanupError instanceof Error ? cleanupError.message : String(cleanupError)}`,
      );
    }
    throw error;
  } finally {
    untrackPendingChatAttachmentWorker(runtimeId);
  }
}

type ChatSessionAttachmentLease = SessionAttachmentLease;

async function enterChatSessionAttachment(
  generation = chatSessionAttachmentGeneration,
): Promise<ChatSessionAttachmentLease> {
  return chatSessionAttachmentGate.enter(generation);
}

function assertChatSessionDiscoveryActive(generation: number): void {
  if (
    generation !== chatSessionAttachmentGeneration ||
    (chatLifecyclePhase !== "running" && chatLifecyclePhase !== "replacing")
  ) {
    throw chatLifecycleCancelledError();
  }
}

async function withChatSessionDiscovery<T>(
  kind: SessionDiscoveryKind | undefined,
  operation: (assertActive: () => void) => Promise<T>,
): Promise<T> {
  const generation = chatSessionAttachmentGeneration;
  return chatSessionDiscoveryGate.run({
    ...(kind !== undefined ? { kind } : {}),
    generation,
    assertActive: () => assertChatSessionDiscoveryActive(generation),
    operation,
  });
}

function chatLifecycleCancelledError(): Error {
  return new Error(
    "Chat session attachment was cancelled by reset or application shutdown.",
  );
}

function beginChatLifecycleOperation(
  options: { replacement?: boolean } = {},
): ChatLifecycleOperation {
  if (
    chatLifecyclePhase !== "running" &&
    !(options.replacement === true && chatLifecyclePhase === "replacing")
  ) {
    throw chatLifecycleCancelledError();
  }
  let complete: (() => void) | undefined;
  const operation: ChatLifecycleOperation = {
    generation: chatSessionAttachmentGeneration,
    cancelled: false,
    abortController: new AbortController(),
    completion: new Promise<void>((resolve) => {
      complete = resolve;
    }),
    complete: (): void => complete?.(),
  };
  chatLifecycleOperations.add(operation);
  return operation;
}

function finishChatLifecycleOperation(operation: ChatLifecycleOperation): void {
  chatLifecycleOperations.delete(operation);
  operation.complete();
}

function assertChatLifecycleOperationActive(
  operation: ChatLifecycleOperation,
): void {
  if (
    operation.cancelled ||
    operation.generation !== chatSessionAttachmentGeneration ||
    (chatLifecyclePhase !== "running" && chatLifecyclePhase !== "replacing")
  ) {
    throw chatLifecycleCancelledError();
  }
}

async function withChatLifecycleOperation<T>(
  operation: (lifecycleOperation: ChatLifecycleOperation) => Promise<T>,
  options: { replacement?: boolean } = {},
): Promise<T> {
  const lifecycleOperation = beginChatLifecycleOperation(options);
  try {
    return await operation(lifecycleOperation);
  } finally {
    finishChatLifecycleOperation(lifecycleOperation);
  }
}

function assertChatSessionAttachmentActive(generation: number): void {
  if (generation !== chatSessionAttachmentGeneration) {
    throw chatLifecycleCancelledError();
  }
}

function trackPendingChatAttachmentWorker(
  adapter: SinglePiAdapter,
  runtimeId: string,
): void {
  pendingChatAttachmentWorkers.set(runtimeId, { adapter });
}

async function spawnChatAttachmentWorker(
  lifecycleOperation: ChatLifecycleOperation,
  adapter: SinglePiAdapter,
  create: () => Promise<ChatWorkerSpec>,
  afterSpawned?: (workerSpec: ChatWorkerSpec) => Promise<void>,
): Promise<ChatWorkerSpec> {
  return serializeChatWorkerCreation(async () => {
    assertChatLifecycleOperationActive(lifecycleOperation);
    let workerSpec: ChatWorkerSpec | undefined;
    try {
      workerSpec = await create();
      // This synchronous publication closes the post-spawn/pre-registration
      // hole: reset/quit can now await this worker even before the caller gets
      // its promise continuation.
      trackPendingChatAttachmentWorker(adapter, workerSpec.worker.runtimeId);
      // Fork transactions need child identity durable before a reset/quit can
      // observe cancellation and close this just-spawned worker.
      await afterSpawned?.(workerSpec);
      assertChatLifecycleOperationActive(lifecycleOperation);
      return workerSpec;
    } catch (error) {
      if (workerSpec !== undefined) {
        try {
          await closePendingChatAttachmentWorker(
            workerSpec.worker.runtimeId,
            pendingChatAttachmentWorkers.get(workerSpec.worker.runtimeId) ?? {
              adapter,
            },
          );
        } finally {
          untrackPendingChatAttachmentWorker(workerSpec.worker.runtimeId);
        }
      }
      throw error;
    }
  });
}

function untrackPendingChatAttachmentWorker(runtimeId: string): void {
  pendingChatAttachmentWorkers.delete(runtimeId);
}

async function closePendingChatAttachmentWorker(
  runtimeId: string,
  pending: PendingChatAttachmentWorker,
): Promise<void> {
  pending.closePromise ??= (async () => {
    try {
      if (pending.adapter.hasRuntime(runtimeId)) {
        await pending.adapter.closeSession(runtimeId);
      }
    } catch (error) {
      diagnostics?.recordError(
        `Failed to close pending chat attachment worker ${runtimeId}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  })();
  await pending.closePromise;
}

async function closePendingChatAttachmentWorkers(): Promise<void> {
  await Promise.all(
    [...pendingChatAttachmentWorkers.entries()].map(([runtimeId, pending]) =>
      closePendingChatAttachmentWorker(runtimeId, pending),
    ),
  );
}

async function serializeChatWorkerCreation<T>(
  create: () => Promise<T>,
): Promise<T> {
  const previous = chatWorkerCreationTail;
  let release: (() => void) | undefined;
  chatWorkerCreationTail = new Promise<void>((resolve) => {
    release = resolve;
  });
  await previous;
  try {
    return await create();
  } finally {
    release?.();
  }
}

function legacyNonterminalTaskCount(parentId: string): number {
  try {
    return (multitaskSupervisor?.state(parentId).tasks ?? []).filter(
      (task) =>
        task.status === "queued" ||
        task.status === "running" ||
        task.status === "waiting-input",
    ).length;
  } catch {
    return 0;
  }
}

function capacityAvailable(): boolean {
  const capacity = chatWorkerCapacity;
  const adapter = chatAdapter;
  // The capacity allocator remains authoritative at spawn time. This cheap
  // preflight only prevents a queued child from competing with active parent UI.
  return (
    capacity !== undefined &&
    adapter !== undefined &&
    adapter.workerCount() < maxRunningWorkers
  );
}

function registerChatWorker(
  workerSpec: ChatWorkerSpec,
  mode: ChatBackendMode,
  initialMultitaskMode: "sequential" | "parallel" = "sequential",
): void {
  const runtimeId = workerSpec.worker.runtimeId;
  chatRuntimeId = runtimeId;
  chatRuntimeIds.add(runtimeId);
  chatRuntimeModes.set(runtimeId, mode);
  chatWorkerCwds.set(runtimeId, workerSpec.cwd);
  if (workerSpec.projectId !== undefined) {
    chatRuntimeProjectIds.set(runtimeId, workerSpec.projectId);
  }
  chatRuntimeWorkspaceIds.set(runtimeId, workerSpec.workspaceId);
  taskSessionOrchestrator?.addParent(runtimeId, {
    mode: initialMultitaskMode,
    ...(taskSessionSettings.has(runtimeId)
      ? { workerSettings: taskSessionSettings.get(runtimeId)! }
      : {}),
  });
  multitaskSupervisor?.addParent(runtimeId, {
    mode: initialMultitaskMode,
    maxQueuedTasks: 100,
  });
}

function getChatWorkerCapacity(): WorkerCapacity {
  if (chatWorkerCapacity === undefined) {
    throw new Error("Chat worker capacity is not initialized");
  }
  return chatWorkerCapacity;
}

function trackExtensionUiRuntimeEvent(
  event: z.infer<typeof chatRuntimeEventSchema>,
): boolean {
  if (event.type !== "extension_ui_request") return true;
  if (pendingExtensionUiRequests.isRuntimeQuarantined(event.runtimeId)) {
    return false;
  }
  const request = normalizePendingExtensionUiRequest(event);
  if (request === undefined) return true;

  pendingExtensionUiRequests.register(event.runtimeId, request);
  return true;
}

function normalizePendingExtensionUiRequest(
  event: z.infer<typeof chatRuntimeEventSchema>,
): PendingExtensionUiRequestDto | undefined {
  const method = getExtensionUiDialogMethod(event.method);
  const requestId = typeof event.id === "string" ? event.id : undefined;
  if (method === undefined || requestId === undefined) return undefined;
  const params =
    event.params &&
    typeof event.params === "object" &&
    !Array.isArray(event.params)
      ? (event.params as Record<string, unknown>)
      : undefined;
  const stringField = (name: string): string | undefined => {
    const value = event[name] ?? params?.[name];
    return typeof value === "string" ? value : undefined;
  };
  const timeout =
    typeof event.timeout === "number" &&
    Number.isFinite(event.timeout) &&
    event.timeout >= 0
      ? event.timeout
      : undefined;
  const rawOptions = event.options ?? params?.options;
  const options = Array.isArray(rawOptions)
    ? rawOptions.filter((value): value is string => typeof value === "string")
    : undefined;
  const parsed = pendingExtensionUiRequestSchema.safeParse({
    id: requestId,
    method,
    title: stringField("title") ?? method,
    ...(stringField("message") !== undefined
      ? { message: stringField("message") }
      : {}),
    ...(options !== undefined ? { options } : {}),
    ...(stringField("placeholder") !== undefined
      ? { placeholder: stringField("placeholder") }
      : {}),
    ...(stringField("prefill") !== undefined
      ? { prefill: stringField("prefill") }
      : {}),
    ...(timeout !== undefined ? { timeout } : {}),
  });
  return parsed.success ? parsed.data : undefined;
}

async function respondToExtensionUi(
  store: SettingsStore,
  diagnosticsService: DiagnosticsService,
  request: ChatRespondToExtensionUiRequest,
): Promise<void> {
  const adapter = await ensureChatAdapter(store, diagnosticsService);
  if (
    !chatRuntimeIds.has(request.runtimeId) ||
    !adapter.hasRuntime(request.runtimeId)
  ) {
    throw new Error(
      `Extension UI runtime is no longer attached: ${request.runtimeId}`,
    );
  }
  const pending = pendingExtensionUiRequests.peek(
    request.runtimeId,
    request.requestId,
  );
  if (pending === undefined) {
    throw new Error(
      `Extension UI request ${request.requestId} is no longer pending for this runtime. It may have timed out or already been answered.`,
    );
  }
  if (!isValidExtensionUiResponse(pending.method, request.response)) {
    throw new Error(
      `Invalid response for Pi extension UI ${pending.method} request.`,
    );
  }

  // Claim before the asynchronous write. A timeout or duplicate response can
  // no longer race this authorized response and later resurrect stale UI.
  const claimed = pendingExtensionUiRequests.claim(
    request.runtimeId,
    request.requestId,
  );
  if (claimed === undefined) {
    throw new Error(
      `Extension UI request ${request.requestId} is no longer pending for this runtime. It may have timed out or already been answered.`,
    );
  }
  try {
    assertChatRuntimeSessionNotMutating(
      request.runtimeId,
      "responding to its extension request",
    );
    await adapter.respondToExtensionUi(request.runtimeId, {
      id: request.requestId,
      ...request.response,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    diagnosticsService.recordError(
      `Failed to write extension UI response ${request.requestId} for ${request.runtimeId}: ${message}`,
    );
    if (error instanceof JsonlRpcNotificationTimeoutError) {
      // Node may still deliver the queued bytes after this deadline. Every
      // dialog for this worker is therefore unsafe, including one received
      // after this claim was superseded. Hide them all until actual exit.
      pendingExtensionUiRequests.quarantineRuntime(request.runtimeId);
      sendChatEventToRenderer({
        type: "extension_ui_response_delivery_unknown",
        runtimeId: request.runtimeId,
        requestId: request.requestId,
        message:
          "Pi stopped accepting the extension response. Its delivery status is unknown, so the session is being closed instead of retrying.",
      });
    } else if (pendingExtensionUiRequests.restore(claimed) === "restored") {
      // Immediate write failures remain actionable only while the original
      // request is still live and no newer event reused its id.
      sendChatEventToRenderer({
        type: "extension_ui_response_failed",
        runtimeId: request.runtimeId,
        requestId: request.requestId,
        message: `Could not deliver extension UI response: ${message}`,
      });
    }
    throw error;
  }

  // Runtime teardown or a newer same-id request can invalidate this response
  // while the write is in flight. Only the exact live claim may clear UI.
  if (pendingExtensionUiRequests.complete(claimed)) {
    sendChatEventToRenderer({
      type: "extension_ui_response_sent",
      runtimeId: request.runtimeId,
      requestId: request.requestId,
    });
  }
}

function getExtensionUiDialogMethod(
  value: unknown,
): "select" | "confirm" | "input" | "editor" | undefined {
  return value === "select" ||
    value === "confirm" ||
    value === "input" ||
    value === "editor"
    ? value
    : undefined;
}

function isValidExtensionUiResponse(
  method: "select" | "confirm" | "input" | "editor",
  response: ChatRespondToExtensionUiRequest["response"],
): boolean {
  if ("cancelled" in response) return true;
  return method === "confirm" ? "confirmed" in response : "value" in response;
}

function clearPendingExtensionUiRequests(runtimeId: string): void {
  pendingExtensionUiRequests.clearRuntime(runtimeId);
}

function sendChatEventToRenderer(
  event: z.infer<typeof chatRuntimeEventSchema>,
): void {
  const window = mainWindow;
  if (
    window === undefined ||
    window.isDestroyed() ||
    window.webContents.isDestroyed()
  ) {
    return;
  }
  window.webContents.send(ipcChannels.chatEvent, event);
}

function emitWorkflowRunEvent(run: WorkflowRun): void {
  const event = workflowEventSchema.parse({
    type: "workflow_run_updated",
    runId: run.id,
    status: run.status,
  });
  const window = mainWindow;
  if (
    window === undefined ||
    window.isDestroyed() ||
    window.webContents.isDestroyed()
  ) {
    return;
  }
  window.webContents.send(ipcChannels.workflowEvent, event);
}

function emitWorkflowShutdownStatusEvent(
  scheduler: "legacy" | "canonical",
  status: WorkflowShutdownStatus,
  workspaceId: string,
): void {
  const payload = {
    type: "workflow_shutdown_status_changed" as const,
    workspaceId,
    ...status,
  };
  const event =
    scheduler === "canonical"
      ? canonicalWorkflowEventSchema.parse(payload)
      : workflowEventSchema.parse(payload);
  const window = mainWindow;
  if (
    window === undefined ||
    window.isDestroyed() ||
    window.webContents.isDestroyed()
  ) {
    return;
  }
  window.webContents.send(
    scheduler === "canonical"
      ? ipcChannels.canonicalWorkflowEvent
      : ipcChannels.workflowEvent,
    event,
  );
}

function resolveChatBackendMode(): ChatBackendMode {
  return process.env.PI_DECK_BACKEND === "real" ? "real" : "fake";
}

function assertChatRuntimeSessionNotMutating(
  runtimeId: string,
  action: string,
): void {
  const sessionFile = chatRuntimeSessionFiles.get(runtimeId);
  if (
    sessionFile !== undefined &&
    chatSessionMutationReservations.has(sessionFile)
  ) {
    throw new Error(`Finish changing this session before ${action}.`);
  }
}

function chatSessionIsBusy(canonicalSessionFile: string): boolean {
  return chatSessionIsBusyForMutation({
    canonicalSessionFile,
    sessionFileLocks: chatSessionFileLocks,
    sessionResumePromises: chatSessionResumePromises,
    sessionMutationReservations: chatSessionMutationReservations,
    workflowRuntimeOwnership,
  });
}

/**
 * Bulk deletion may close an idle attached runtime just like single deletion.
 * A lock alone means only that a runtime is attached, not that it is doing
 * work. Unknown/adapting states remain conservatively skipped.
 */
async function chatSessionIsBusyForBulkDeletion(
  canonicalSessionFile: string,
  options: { allowCurrentReservation?: boolean } = {},
): Promise<boolean> {
  if (
    chatSessionResumePromises.has(canonicalSessionFile) ||
    (!options.allowCurrentReservation &&
      chatSessionMutationReservations.has(canonicalSessionFile)) ||
    workflowRuntimeOwnership.isSessionFileOwned(canonicalSessionFile)
  ) {
    return true;
  }
  const runtimeId = chatSessionFileLocks.get(canonicalSessionFile);
  if (runtimeId === undefined) return false;
  if (workflowRuntimeOwnership.isOwned(runtimeId)) return true;
  try {
    const hasPrivateTasks =
      taskSessionOrchestrator
        ?.state(runtimeId)
        .tasks.some(
          (task) =>
            task.lifecycle !== "completed" &&
            task.lifecycle !== "failed" &&
            task.lifecycle !== "interrupted",
        ) === true || legacyNonterminalTaskCount(runtimeId) > 0;
    if (hasPrivateTasks) return true;
  } catch {
    // Task bookkeeping between lifecycle transitions is not proof of idleness.
    return true;
  }
  const adapter = chatAdapter;
  if (adapter === undefined || !adapter.hasRuntime(runtimeId)) return true;
  try {
    const status = await adapter.getRuntimeStatus(runtimeId);
    const record = status as Record<string, unknown>;
    const isStreaming =
      typeof record.isStreaming === "boolean" ? record.isStreaming : undefined;
    if (
      chatRuntimeHasActiveWork({
        ...(status.isAgentActive === undefined
          ? {}
          : { isAgentActive: status.isAgentActive }),
        ...(isStreaming === undefined ? {} : { isStreaming }),
      })
    ) {
      return true;
    }
    // Pi has historically omitted one of these fields. Treat a status with no
    // explicit idle signal as busy rather than closing potentially live work.
    return status.isAgentActive !== false && isStreaming !== false;
  } catch {
    return true;
  }
}

function assertRuntimeNotWorkflowOwned(
  runtimeId: string,
  action: string,
): void {
  assertRuntimeNotWorkflowOwnedForRegistry(
    workflowRuntimeOwnership,
    runtimeId,
    action,
  );
}

function assertSessionFileNotWorkflowOwned(
  sessionFile: string,
  action: string,
): void {
  assertSessionFileNotWorkflowOwnedForRegistry(
    workflowRuntimeOwnership,
    sessionFile,
    action,
  );
}

function claimWorkflowRuntimeOwnership(
  runtimeId: string,
  metadata: WorkflowRuntimeOwnershipMetadata,
): WorkflowRuntimeOwnershipClaim {
  return workflowRuntimeOwnership.claim(runtimeId, metadata);
}

async function shutdownWorkflowSchedulers(
  reason: "appQuit" | "reset",
): Promise<void> {
  await workflowOccurrenceScheduler?.shutdown(reason);
  await workflowScheduler?.shutdown(reason);
}

async function withChatSessionMutation<T>(
  canonicalSessionFile: string,
  message: string,
  operation: () => Promise<T>,
  options: { allowAttached?: boolean; reservationAlreadyHeld?: boolean } = {},
): Promise<T> {
  if (
    (!options.reservationAlreadyHeld &&
      chatSessionMutationReservations.has(canonicalSessionFile)) ||
    chatSessionResumePromises.has(canonicalSessionFile) ||
    (options.allowAttached !== true &&
      chatSessionFileLocks.has(canonicalSessionFile))
  ) {
    throw new Error(message);
  }
  if (!options.reservationAlreadyHeld) {
    chatSessionMutationReservations.add(canonicalSessionFile);
  }
  try {
    return await operation();
  } finally {
    if (!options.reservationAlreadyHeld) {
      chatSessionMutationReservations.delete(canonicalSessionFile);
    }
  }
}

async function withChatWorkspaceMutation<T>(
  workspaceId: string,
  operation: () => Promise<T>,
): Promise<T> {
  if (chatWorkspaceMutationReservations.has(workspaceId)) {
    throw new Error("Workspace is already being changed.");
  }
  chatWorkspaceMutationReservations.add(workspaceId);
  try {
    return await workspaceRuntimeLifecycle.withArchive(workspaceId, operation);
  } finally {
    chatWorkspaceMutationReservations.delete(workspaceId);
  }
}

/**
 * Hold the workspace runtime claim through open-workspace validation, worker
 * spawn/registration, and the initial durable snapshot/task persistence.
 * Workflow schedulers and direct chat creation share this seam.
 */
async function withChatWorkspaceCreation<T>(
  workspaceId: string,
  operation: () => Promise<T>,
): Promise<T> {
  return workspaceRuntimeLifecycle.withCreation(workspaceId, async () => {
    await requireOpenWorkspace(workspaceId);
    return operation();
  });
}

function resolveActiveChatRuntimeId(
  adapter: SinglePiAdapter,
  requestedRuntimeId: string,
): string {
  const selection = selectAvailableRuntime({
    requestedRuntimeId,
    hasRuntime: (runtimeId) =>
      chatRuntimeIds.has(runtimeId) && adapter.hasRuntime(runtimeId),
  });

  if (selection.reason === "requested" && selection.runtimeId !== undefined) {
    return selection.runtimeId;
  }

  // Do not redirect a stale renderer request to another active session. An
  // abort, close, or prompt against the wrong conversation is worse than a
  // recoverable error in the originating session.
  forgetChatRuntime(requestedRuntimeId);
  diagnostics?.recordError(
    `Renderer requested stale chat runtime ${requestedRuntimeId}; action rejected.`,
  );
  throw new Error(
    `Chat runtime is no longer attached: ${requestedRuntimeId}. Reopen the saved session or create a new session.`,
  );
}

/** Scheduler-only close proof. A cleanup exception is diagnostic, not exit proof. */
async function closeWorkflowAttachedRuntime(
  runtimeId: string,
): Promise<WorkflowCloseResult> {
  const adapter = chatAdapter;
  if (adapter === undefined || !adapter.hasRuntime(runtimeId))
    return { shutdownConfirmed: true };
  try {
    await closeAttachedChatRuntime(adapter, runtimeId);
    return !adapter.hasRuntime(runtimeId)
      ? { shutdownConfirmed: true }
      : {
          shutdownConfirmed: false,
          error: new Error("Pi runtime remains attached after close."),
        };
  } catch (error) {
    if (!adapter.hasRuntime(runtimeId))
      return { shutdownConfirmed: true, cleanupError: error };
    return { shutdownConfirmed: false, error };
  }
}

async function closeAttachedChatRuntime(
  adapter: SinglePiAdapter,
  runtimeId: string,
  options: { preserveAttachments?: boolean } = {},
): Promise<void> {
  if (options.preserveAttachments === true) {
    attachmentPreservingRuntimeClosures.add(runtimeId);
  }
  const workspaceId = chatRuntimeWorkspaceIds.get(runtimeId);
  if (workspaceId !== undefined) {
    chatRuntimeShutdownFailures.beginClose(runtimeId, workspaceId);
  }
  let cleanupError: unknown;
  const attempt = async (operation: () => Promise<void>): Promise<void> => {
    try {
      await operation();
    } catch (error) {
      cleanupError ??= error;
    }
  };
  // Ancillary scheduler/bridge cleanup is best-effort, but it must never
  // prevent the authoritative child close from being attempted.
  await attempt(async () => {
    delegationBridge?.removeParent(runtimeId);
    // A deleted session freezes its usage snapshot immediately after this
    // close path. Wait for any SIGTERM terminal usage before dropping parent
    // ownership, or that final private-planner work would be excluded.
    await cancelTaskSessionPlanners(runtimeId);
    await taskSessionOrchestrator?.removeParent(runtimeId);
    await multitaskSupervisor?.removeParent(runtimeId);
  });
  await attempt(async () => {
    if (adapter.hasRuntime(runtimeId)) await adapter.closeSession(runtimeId);
  });
  const closed = !adapter.hasRuntime(runtimeId);
  // Map cleanup must not depend on a cooperative child process. If shutdown
  // itself fails, retain workspace ownership so archive remains blocked until
  // the worker's eventual worker_exit event proves it is gone.
  if (!closed && workspaceId !== undefined) {
    chatRuntimeShutdownFailures.markCloseFailed(runtimeId, workspaceId);
  }
  chatRuntimeShutdownFailures.finishClose(runtimeId, closed);
  if (closed) {
    forgetChatRuntime(runtimeId, {
      ...options,
      shutdownConfirmed: true,
    });
  }
  if (cleanupError !== undefined) throw cleanupError;
}

function forgetChatRuntime(
  runtimeId: string,
  options: {
    preserveAttachments?: boolean;
    shutdownConfirmed?: boolean;
  } = {},
): void {
  const preserveAttachments =
    options.preserveAttachments === true ||
    attachmentPreservingRuntimeClosures.has(runtimeId);
  if (options.shutdownConfirmed === true) {
    chatRuntimeShutdownFailures.confirmExit(runtimeId);
  }
  if (!preserveAttachments) {
    attachmentSelections.releaseSession(runtimeId);
  }
  clearPendingExtensionUiRequests(runtimeId);
  // forgetChatRuntime runs only after adapter ownership has ended (normally
  // from worker_exit), so a quarantined runtime may now accept a reused id.
  pendingExtensionUiRequests.releaseRuntime(runtimeId);
  chatRuntimeConfigurationTransactions.retire(runtimeId);
  chatRuntimeIds.delete(runtimeId);
  chatRuntimeModes.delete(runtimeId);
  chatWorkerCwds.delete(runtimeId);
  const sessionFile = chatRuntimeSessionFiles.get(runtimeId);
  if (
    sessionFile !== undefined &&
    chatSessionFileLocks.get(sessionFile) === runtimeId
  ) {
    chatSessionFileLocks.delete(sessionFile);
  }
  chatRuntimeSessionFiles.delete(runtimeId);
  chatRuntimeProjectIds.delete(runtimeId);
  chatRuntimeWorkspaceIds.delete(runtimeId);
  multitaskRuntimeResumeGuard.forget(runtimeId);
  delegationBridge?.removeParent(runtimeId);
  for (const [key, call] of delegateCalls) {
    if (key.startsWith(`${runtimeId}:`)) {
      delegationBridge?.sendChildResult({
        ...call,
        outcome: "cancelled",
        handoff: { summary: "Parent session closed." },
      });
      delegateCalls.delete(key);
    }
  }
  // This can also be reached from an unsolicited parent worker_exit, where
  // there is no caller to await. closeAttachedChatRuntime handles the normal
  // close/delete path before it clears accounting ownership.
  void cancelTaskSessionPlanners(runtimeId);
  void taskSessionOrchestrator?.removeParent(runtimeId);
  taskSessionSettings.delete(runtimeId);
  taskSessionSynthesisTails.delete(runtimeId);
  void multitaskSupervisor?.removeParent(runtimeId);
  if (chatRuntimeId === runtimeId) {
    chatRuntimeId = undefined;
  }
}

interface TaskSessionPromptRuntimeContext {
  input: PromptInput;
}

interface ChatWorkerSpec {
  worker: ReturnType<SinglePiAdapter["createWorker"]>;
  cwd: string;
  projectId?: string;
  workspaceId: string;
}

function toTaskSessionSettings(
  settings:
    | {
        model?: { provider: string; modelId: string } | undefined;
        thinkingLevel?: string | undefined;
      }
    | undefined,
): TaskSessionWorkerSettings {
  if (!settings) return {};
  return {
    ...(settings.model ? { model: JSON.stringify(settings.model) } : {}),
    ...(settings.thinkingLevel
      ? { thinkingLevel: settings.thinkingLevel }
      : {}),
  };
}

function getTaskSessionOrchestrator(
  runtimeId: string,
): NonNullable<typeof taskSessionOrchestrator> {
  const orchestrator = taskSessionOrchestrator;
  const adapter = chatAdapter;
  if (
    !orchestrator ||
    !adapter ||
    !chatRuntimeIds.has(runtimeId) ||
    !adapter.hasRuntime(runtimeId)
  ) {
    throw new Error(`Chat runtime is no longer attached: ${runtimeId}`);
  }
  orchestrator.state(runtimeId);
  return orchestrator;
}

async function planTaskSession(
  adapter: SinglePiAdapter,
  store: SettingsStore,
  parentId: string,
  prompt: string,
  runtimeContext?: unknown,
): Promise<{
  contextSummary: string;
  tasks: { generatedName: string; brief: string }[];
}> {
  // Deliberately isolated: deterministic routing tests never create or consult
  // a planner worker.
  const fixturePath = taskRoutingFixturePath();
  if (fixturePath) {
    const fixture: unknown = JSON.parse(await fs.readFile(fixturePath, "utf8"));
    const tasks = (fixture as { tasks?: unknown }).tasks;
    if (
      Array.isArray(tasks) &&
      tasks.length > 0 &&
      tasks.length <= TASK_SESSION_PLANNER_MAX_TASKS
    ) {
      const plan = {
        contextSummary: "Test fixture task-session context.",
        tasks: tasks.map((task, index) => {
          const name = (task as { name?: unknown }).name;
          const cleanName =
            typeof name === "string"
              ? name
                  .replace(/[\r\n]+/g, " ")
                  .trim()
                  .slice(0, 96)
              : `Task ${index + 1}`;
          return {
            generatedName: cleanName || `Task ${index + 1}`,
            brief:
              `Complete ${cleanName || `task ${index + 1}`} for the requested work.`.slice(
                0,
                512,
              ),
          };
        }),
      };
      ensureTaskSessionStillParallel(parentId);
      return plan;
    }
    throw new Error(
      `Task-session fixture must contain one to ${TASK_SESSION_PLANNER_MAX_TASKS} tasks.`,
    );
  }

  const parentContext = boundedParentContext(
    await adapter.getMessages(parentId),
  );
  try {
    const response = await runTaskSessionPlanner(
      adapter,
      store,
      parentId,
      buildTaskSessionPlannerPrompt({ originalPrompt: prompt, parentContext }),
      taskSessionPromptContext(runtimeContext)?.input.images,
    );
    const plan = parseTaskSessionPlannerResponse(response);
    ensureTaskSessionStillParallel(parentId);
    return plan;
  } catch (error) {
    if (
      error instanceof Error &&
      error.message === "New task sessions are available only in Parallel mode."
    ) {
      throw error;
    }
    if (
      error instanceof Error &&
      error.message === "Planner inherited model/thinking setup failed."
    ) {
      diagnostics?.recordError(
        "Task-session planner could not inherit the parent model/thinking configuration.",
      );
    }
    // Planning must never turn a new-task submission into parent execution.
    const plan = fallbackTaskSessionPlan(prompt, parentContext);
    ensureTaskSessionStillParallel(parentId);
    return plan;
  }
}

function enqueueTaskSessionPromptRecord(
  adapter: SinglePiAdapter,
  parentId: string,
  prompt: string,
): void {
  assertChatRuntimeSessionNotMutating(parentId, "recording task-session work");
  void queueTaskSessionParentTurn(parentId, () => {
    assertChatRuntimeSessionNotMutating(
      parentId,
      "recording task-session work",
    );
    return recordTaskSessionPromptAfterParentIdle(adapter, parentId, prompt, {
      timeoutMs: resolveTaskSessionPromptRecordTimeoutMs(),
    });
  }).catch((error) => {
    diagnostics?.recordError(
      `Failed to record task-session prompt for parent ${parentId}: ${error instanceof Error ? error.message : String(error)}`,
    );
  });
}

function taskSessionPromptContext(
  value: unknown,
): TaskSessionPromptRuntimeContext | undefined {
  if (!value || typeof value !== "object") return undefined;
  const input = (value as { input?: unknown }).input;
  if (!input || typeof input !== "object") return undefined;
  return typeof (input as { text?: unknown }).text === "string"
    ? (value as TaskSessionPromptRuntimeContext)
    : undefined;
}

function taskRoutingFixturePath(): string | undefined {
  return process.env.NODE_ENV === "test" &&
    process.env.PI_DECK_E2E_TASK_SESSION_ACCEPTANCE === "1"
    ? process.env.PI_DECK_TEST_TASK_ROUTING_FIXTURE
    : undefined;
}

function ensureTaskSessionStillParallel(parentId: string): void {
  if (
    getTaskSessionOrchestrator(parentId).state(parentId).mode !== "parallel"
  ) {
    throw new Error("New task sessions are available only in Parallel mode.");
  }
}

async function cancelTaskSessionPlanners(parentId: string): Promise<void> {
  const runs = [...(taskSessionPlannerRuns.get(parentId) ?? [])];
  for (const run of runs) run.cancel();
  // Closing/deleting a parent must not freeze or discard its session before a
  // cooperative child has published its terminal usage. Do not let a broken
  // child stall the destructive lifecycle forever, though: each planner's
  // normal cleanup already gives accounting the same bounded window.
  await Promise.all(
    runs.map((run) =>
      withTimeoutResult(
        run.cleanup,
        TASK_SESSION_PLANNER_CLEANUP_TIMEOUT_MS,
        undefined,
      ),
    ),
  );
}

function resolveFakeRpcServerPath(): string {
  const testOverride = process.env.PI_DECK_TEST_FAKE_RPC_SERVER;
  if (process.env.NODE_ENV === "test" && testOverride) return testOverride;
  return path.join(__dirname, "pi/fakeRpc/fakeRpcServer.js");
}

/** Extract terminal assistant rows without retaining them beyond this event. */
function terminalPlannerMessages(event: { messages?: unknown }): PiMessage[] {
  if (!Array.isArray(event.messages)) return [];
  return event.messages.filter(
    (message): message is PiMessage =>
      message !== null &&
      typeof message === "object" &&
      !Array.isArray(message) &&
      (message as { role?: unknown }).role === "assistant",
  );
}

/** Keep only bounded reported-usage fields; planner output remains private. */
const PLANNER_USAGE_FIELDS = [
  "input",
  "inputTokens",
  "promptTokens",
  "prompt_tokens",
  "output",
  "outputTokens",
  "completionTokens",
  "completion_tokens",
  "cacheRead",
  "cacheReadTokens",
  "cache_read",
  "cache_read_tokens",
  "cacheWrite",
  "cacheWriteTokens",
  "cache_write",
  "cache_write_tokens",
  "totalTokens",
  "total",
  "cost",
  "costUsd",
  "totalCostUsd",
  "total_cost_usd",
] as const;

function plannerUsageMessage(message: PiMessage): PiMessage {
  const usageMessage: PiMessage = { role: message.role };
  if (typeof message.id === "string") usageMessage.id = message.id;
  for (const field of ["usage", ...PLANNER_USAGE_FIELDS]) {
    if (field in message) usageMessage[field] = message[field];
  }
  return usageMessage;
}

function plannerMessageHasReportedUsage(message: PiMessage): boolean {
  const record = message as Record<string, unknown>;
  const usage = record.usage;
  const source =
    usage && typeof usage === "object" && !Array.isArray(usage)
      ? (usage as Record<string, unknown>)
      : record;
  return PLANNER_USAGE_FIELDS.some((field) => Object.hasOwn(source, field));
}

/** Capture usage that Pi reports directly on a fieldless terminal event. */
function terminalPlannerEventUsage(
  event: Record<string, unknown>,
): PiMessage | undefined {
  const usageMessage: PiMessage = { role: "assistant" };
  if (Object.hasOwn(event, "usage")) usageMessage.usage = event.usage;
  for (const field of PLANNER_USAGE_FIELDS) {
    if (Object.hasOwn(event, field)) usageMessage[field] = event[field];
  }
  return plannerMessageHasReportedUsage(usageMessage)
    ? usageMessage
    : undefined;
}

function plannerUsageMessageKey(
  message: PiMessage,
  terminalObservationId: string,
  index: number,
): string {
  // A provider can reuse a message id across distinct retry attempts. The
  // terminal run/event identity keeps those attempts distinct while a repeat
  // observation of the same event retains its idempotent key.
  if (typeof message.id === "string")
    return `terminal:${terminalObservationId}:id:${message.id}:message:${index}`;
  // Message ids are optional, so retain the same attempt identity for id-less
  // messages without deriving identity from private planner content.
  return `terminal:${terminalObservationId}:message:${index}`;
}

function plannerTerminalObservationId(
  event: { id?: unknown; runId?: unknown; messageId?: unknown },
  messages: readonly PiMessage[],
  fallbackAttempt: number,
): string {
  if (typeof event.runId === "string") return `run:${event.runId}`;
  if (typeof event.messageId === "string") return `message:${event.messageId}`;
  // Runtime events have their own optional stable id. Prefer it before an
  // assistant row so duplicate id-less retry notifications remain one attempt.
  if (typeof event.id === "string") return `event:${event.id}`;
  // The final row represents this terminal observation. Its timestamp is
  // stable across a repeated id-less notification, yet does not retain private
  // planner content. Prefer it to allocating a new fallback attempt.
  const message = messages.at(-1);
  if (message !== undefined) {
    const timestamp = message.createdAt ?? message.timestamp;
    const hasTimestamp =
      typeof timestamp === "string" || typeof timestamp === "number";
    if (typeof message.id === "string")
      return hasTimestamp
        ? `message:${message.id}:at:${timestamp}`
        : `message:${message.id}`;
    if (hasTimestamp) return `message:at:${timestamp}`;
    // Some adapters omit every event/message identity field. A bounded usage
    // snapshot is still stable across a repeated notification, unlike the
    // fallback sequence number. Later cumulative transcript reconciliation
    // retains genuinely distinct same-usage attempts by their positions.
    if (plannerMessageHasReportedUsage(message))
      return `usage:${JSON.stringify(plannerUsageMessage(message))}`;
  }
  // Well-formed Pi terminal events carry a run or message id. Preserve
  // distinct malformed retry boundaries without deriving identity from usage.
  return `attempt:${fallbackAttempt}`;
}

// Planner results must not become a fallback merely because accounting I/O is
// slow. Keep a finite cleanup wait after the terminal response was captured.
const TASK_SESSION_PLANNER_USAGE_RECORD_TIMEOUT_MS = 5_000;
// Abort keeps the private Pi process alive long enough to fetch a fieldless
// terminal turn. Fall back to process close if Pi does not acknowledge it.
const TASK_SESSION_PLANNER_ABORT_GRACE_MS = 5_000;
// Once a fieldless terminal event is received, its worker remains alive only
// for this bounded get_messages collection before ordinary cleanup closes it.
const TASK_SESSION_PLANNER_TERMINAL_COLLECTION_TIMEOUT_MS = 5_000;
const TASK_SESSION_PLANNER_CLEANUP_TIMEOUT_MS =
  TASK_SESSION_PLANNER_ABORT_GRACE_MS +
  TASK_SESSION_PLANNER_TERMINAL_COLLECTION_TIMEOUT_MS +
  TASK_SESSION_PLANNER_USAGE_RECORD_TIMEOUT_MS;

async function runTaskSessionPlanner(
  adapter: SinglePiAdapter,
  store: SettingsStore,
  parentId: string,
  plannerPrompt: string,
  images?: PromptInput["images"],
): Promise<string> {
  const capacity = getChatWorkerCapacity();
  const parentMode = chatRuntimeModes.get(parentId);
  const cwd = chatWorkerCwds.get(parentId);
  const projectId = chatRuntimeProjectIds.get(parentId);
  // Parent teardown clears the runtime maps before a private child is always
  // guaranteed to have stopped. Retain only the accounting owner, not planner
  // content, so a terminal usage event that races that teardown is not lost.
  const plannerWorkspaceId = chatRuntimeWorkspaceIds.get(parentId);
  const plannerSessionFile = chatRuntimeSessionFiles.get(parentId);
  const plannerUsageOwner = {
    ...(plannerWorkspaceId !== undefined
      ? { workspaceId: plannerWorkspaceId }
      : {}),
    ...(plannerSessionFile !== undefined
      ? { sessionFile: plannerSessionFile }
      : {}),
    ...(workspaceUsageStore !== undefined
      ? { usageStore: workspaceUsageStore }
      : {}),
  };
  if (!parentMode || !cwd)
    throw new Error("Task-session parent is no longer attached.");

  const runs = taskSessionPlannerRuns.get(parentId) ?? new Set();
  taskSessionPlannerRuns.set(parentId, runs);
  let resolvePlannerCleanup: () => void = () => undefined;
  const plannerCleanup = new Promise<void>((resolve) => {
    resolvePlannerCleanup = resolve;
  });
  let plannerCancelCloseTimer: NodeJS.Timeout | undefined;
  let plannerAbortRequested = false;
  let plannerTerminalCollections = 0;
  const run: TaskSessionPlannerRun = {
    cancelled: false,
    cleanup: plannerCleanup,
    cancel: () => {
      run.cancelled = true;
      // A direct close sends SIGTERM and can make a fieldless agent_end's
      // get_messages RPC lose its only reported usage. Ask Pi to abort the
      // active turn first; it remains available through its terminal event.
      // A non-responsive Pi still receives the ordinary bounded close.
      if (run.abortWorker !== undefined && !plannerAbortRequested) {
        plannerAbortRequested = true;
        void run.abortWorker().catch(() => {
          void run.closeWorker?.().catch(() => undefined);
        });
        plannerCancelCloseTimer = setTimeout(() => {
          // A fieldless terminal event must retain its worker until its
          // get_messages snapshot settles. That collection has its own finite
          // deadline and closes the worker through normal cleanup.
          if (plannerTerminalCollections === 0)
            void run.closeWorker?.().catch(() => undefined);
        }, TASK_SESSION_PLANNER_ABORT_GRACE_MS);
        return;
      }
      if (run.abortWorker === undefined) {
        void run.closeWorker?.().catch(() => undefined);
      }
    },
  };
  runs.add(run);
  const timeoutMs = resolveTaskSessionPlannerTimeoutMs();
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      run.cancel();
      reject(new Error(`Task-session planner timed out after ${timeoutMs}ms.`));
    }, timeoutMs);
  });
  let plannerUsageRecording: Promise<void> | undefined;
  const usageTranscriptCollections = new Set<Promise<void>>();
  const operation = (async (): Promise<string> => {
    let worker: ReturnType<SinglePiAdapter["createWorker"]> | undefined;
    try {
      // The deadline starts before allocation and remains in force through
      // inherited configuration, prompt delivery, and terminal-event waiting.
      while (!worker) {
        if (
          run.cancelled ||
          !chatRuntimeIds.has(parentId) ||
          !adapter.hasRuntime(parentId)
        )
          throw new Error("Task-session planner was cancelled.");
        try {
          worker = await capacity.allocate(
            async () => (await store.get()).maxRunningSessions,
            () =>
              parentMode === "fake"
                ? adapter.createWorker({
                    command: process.execPath,
                    args: [
                      resolveFakeRpcServerPath(),
                      "--stream-delay-ms",
                      "10",
                      "--no-session",
                      "--include-usage",
                    ],
                    cwd,
                    env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
                  })
                : createRealDelegatedWorker(adapter, store, cwd, projectId),
          );
        } catch (error) {
          if (!(error instanceof WorkerCapacityError)) throw error;
          await new Promise((resolve) => setTimeout(resolve, 100));
        }
      }
      const plannerWorker = worker;
      run.abortWorker = () => plannerWorker.abort();
      run.closeWorker = () => adapter.closeSession(plannerWorker.runtimeId);
      taskSessionPlannerWorkerObserver?.(plannerWorker);
      if (run.cancelled) {
        run.cancel();
        throw new Error("Task-session planner was cancelled.");
      }
      const parentState = await adapter.getRuntimeStatus(parentId);
      try {
        const parentModel = runtimeModelSelection(parentState);
        if (parentModel) {
          await plannerWorker.request("set_model", parentModel);
        }
        if (typeof parentState.thinkingLevel === "string") {
          await plannerWorker.request("set_thinking_level", {
            level: parentState.thinkingLevel,
          });
        }
      } catch (error) {
        // This label is safe for diagnostics and distinguishes inherited setup
        // from an invalid planner response or an ordinary prompt failure.
        throw new Error("Planner inherited model/thinking setup failed.", {
          cause: error,
        });
      }
      if (run.cancelled) throw new Error("Task-session planner was cancelled.");
      return await new Promise<string>((resolve, reject) => {
        let settled = false;
        let unsubscribe: () => void = () => undefined;
        // Pi may emit an agent_end for a failed attempt before automatically
        // retrying. Retain only each attempt's compact usage record, then
        // replace the private-worker snapshot with the cumulative set.
        const capturedUsageMessages = new Map<string, PiMessage>();
        // Direct terminal events are captured before a teardown can make
        // get_messages unavailable. A later transcript reconciliation must
        // recognize those same rows rather than count them a second time.
        const eventUsageFingerprints = new Map<string, string>();
        const pendingEventUsageFingerprints = new Map<string, number>();
        // A fieldless retry can be captured from get_messages before its row
        // reappears in a later cumulative terminal event. Keep just its usage
        // fingerprint occurrence so that history observation is not another
        // usage contribution; planner text remains private.
        const pendingTranscriptUsageFingerprints = new Map<string, number>();
        const reconciledTranscriptKeys = new Set<string>();
        // A final agent_end may include cumulative assistant history. Remember
        // which older history rows were matched to a prior terminal event so a
        // repeated notification cannot turn that already-accounted retry into
        // a new usage contribution.
        const reconciledTerminalHistoryKeys = new Set<string>();
        let terminalAttempt = 0;
        const scheduleUsageRecording = () => {
          // Persistence deliberately continues outside the planner response
          // deadline so an accounting stall cannot turn an otherwise valid
          // plan into a fallback. Serialize replacements so a late retry
          // observation cannot overwrite a cumulative final snapshot.
          plannerUsageRecording = (plannerUsageRecording ?? Promise.resolve())
            .then(() =>
              recordPrivateWorkerMessagesUsage({
                parentId,
                childRuntimeId: plannerWorker.runtimeId,
                messages: [...capturedUsageMessages.values()],
                ...plannerUsageOwner,
              }),
            )
            .catch((error) =>
              diagnostics?.recordError(
                `Failed to record private planner usage for ${plannerWorker.runtimeId}: ${error instanceof Error ? error.message : String(error)}`,
              ),
            );
        };
        const usageFingerprint = (message: PiMessage): string => {
          const { id: _id, ...withoutId } = plannerUsageMessage(message);
          return JSON.stringify(withoutId);
        };
        const captureUsageMessage = (
          key: string,
          message: PiMessage,
          fromTerminalEvent = false,
        ) => {
          if (!plannerMessageHasReportedUsage(message)) return;
          const usageMessage = plannerUsageMessage(message);
          const previous = capturedUsageMessages.get(key);
          if (JSON.stringify(previous) === JSON.stringify(usageMessage)) return;
          if (fromTerminalEvent) {
            const previousFingerprint = eventUsageFingerprints.get(key);
            if (previousFingerprint !== undefined) {
              const count =
                pendingEventUsageFingerprints.get(previousFingerprint);
              if (count === 1)
                pendingEventUsageFingerprints.delete(previousFingerprint);
              else if (count !== undefined)
                pendingEventUsageFingerprints.set(
                  previousFingerprint,
                  count - 1,
                );
            }
            const fingerprint = usageFingerprint(usageMessage);
            eventUsageFingerprints.set(key, fingerprint);
            pendingEventUsageFingerprints.set(
              fingerprint,
              (pendingEventUsageFingerprints.get(fingerprint) ?? 0) + 1,
            );
          }
          capturedUsageMessages.set(key, usageMessage);
          scheduleUsageRecording();
        };
        const captureUsage = (
          messages: readonly PiMessage[],
          terminalObservationId: string,
          skipTerminalMessage = false,
        ) => {
          // Pi normally sends the terminal assistant row alone, but some
          // transports send cumulative history. Older rows can describe a
          // retry already captured from its own agent_end; match them before
          // retaining any otherwise-unobserved history usage. The newest row
          // remains this event's own terminal attempt, even when its reported
          // totals equal an earlier retry.
          const terminalIndex = messages.length - 1;
          for (const [index, message] of messages.entries()) {
            const usageMessage = plannerUsageMessage(message);
            const historyKey = `terminal-history:${terminalObservationId}:${index}`;
            if (index < terminalIndex) {
              if (reconciledTerminalHistoryKeys.has(historyKey)) continue;
              const fingerprint = usageFingerprint(usageMessage);
              const pending =
                pendingEventUsageFingerprints.get(fingerprint) ?? 0;
              if (pending > 0) {
                // Keep the prior event's pending fingerprint for the later
                // cumulative transcript reconciliation. This history row is
                // already accounted, but get_messages still contains it too.
                reconciledTerminalHistoryKeys.add(historyKey);
                continue;
              }
              const transcriptPending =
                pendingTranscriptUsageFingerprints.get(fingerprint) ?? 0;
              if (transcriptPending > 0) {
                if (transcriptPending === 1)
                  pendingTranscriptUsageFingerprints.delete(fingerprint);
                else
                  pendingTranscriptUsageFingerprints.set(
                    fingerprint,
                    transcriptPending - 1,
                  );
                reconciledTerminalHistoryKeys.add(historyKey);
                continue;
              }
            } else if (skipTerminalMessage) {
              // Top-level agent_end usage is the authoritative record for the
              // newest assistant row. Retain older history rows, which can be
              // the only evidence for an earlier fieldless retry, without
              // counting the final attempt twice.
              continue;
            }
            captureUsageMessage(
              plannerUsageMessageKey(
                usageMessage,
                terminalObservationId,
                index,
              ),
              usageMessage,
              true,
            );
          }
        };
        const captureTranscriptUsage = (messages: readonly PiMessage[]) => {
          // get_messages is cumulative. Match direct terminal observations from
          // its tail: a final event and a prior retry can report identical usage
          // values, but the final terminal row is always the newest one.
          // Stable transcript positions preserve distinct id-less/reused-id
          // retries while repeated observations remain idempotent without
          // retaining planner content.
          for (let index = messages.length - 1; index >= 0; index -= 1) {
            const message = messages[index]!;
            if (!plannerMessageHasReportedUsage(message)) continue;
            const key = `transcript:${index}`;
            if (
              capturedUsageMessages.has(key) ||
              reconciledTranscriptKeys.has(key)
            )
              continue;
            const fingerprint = usageFingerprint(message);
            const pending = pendingEventUsageFingerprints.get(fingerprint) ?? 0;
            if (pending > 0) {
              if (pending === 1)
                pendingEventUsageFingerprints.delete(fingerprint);
              else pendingEventUsageFingerprints.set(fingerprint, pending - 1);
              reconciledTranscriptKeys.add(key);
              continue;
            }
            captureUsageMessage(key, message);
            pendingTranscriptUsageFingerprints.set(
              fingerprint,
              (pendingTranscriptUsageFingerprints.get(fingerprint) ?? 0) + 1,
            );
          }
        };
        const collectTerminalMessages = async (): Promise<PiMessage[]> => {
          plannerTerminalCollections += 1;
          let collectionTimer: NodeJS.Timeout | undefined;
          try {
            return await new Promise<PiMessage[]>(
              (resolveMessages, rejectMessages) => {
                collectionTimer = setTimeout(
                  () =>
                    rejectMessages(
                      new Error(
                        "Timed out collecting planner terminal messages.",
                      ),
                    ),
                  TASK_SESSION_PLANNER_TERMINAL_COLLECTION_TIMEOUT_MS,
                );
                void plannerWorker.getMessages().then(
                  (messages) => {
                    if (collectionTimer !== undefined)
                      clearTimeout(collectionTimer);
                    collectionTimer = undefined;
                    resolveMessages(messages);
                  },
                  (error) => {
                    if (collectionTimer !== undefined)
                      clearTimeout(collectionTimer);
                    collectionTimer = undefined;
                    rejectMessages(error);
                  },
                );
              },
            );
          } finally {
            if (collectionTimer !== undefined) clearTimeout(collectionTimer);
            plannerTerminalCollections -= 1;
          }
        };
        const collectUsageTranscript = (phase: "retry" | "terminal") => {
          const collection = collectTerminalMessages()
            .then(captureTranscriptUsage)
            .catch((error) =>
              diagnostics?.recordError(
                `Failed to collect private planner ${phase} usage for ${plannerWorker.runtimeId}: ${error instanceof Error ? error.message : String(error)}`,
              ),
            );
          usageTranscriptCollections.add(collection);
          void collection.finally(() =>
            usageTranscriptCollections.delete(collection),
          );
        };
        const finish = (fn: () => void) => {
          if (settled) return false;
          settled = true;
          unsubscribe();
          fn();
          return true;
        };
        unsubscribe = plannerWorker.onEvent((event) => {
          if (event.type === "agent_end") {
            // A cancellation/parent-close can dispose the worker before a
            // follow-up getMessages RPC resolves. Pi terminal events sometimes
            // carry the final assistant turn, so capture that authoritative
            // reported usage synchronously while it is still available.
            const terminalMessages = terminalPlannerMessages(
              event as unknown as { messages?: unknown },
            );
            const terminalObservationId = plannerTerminalObservationId(
              event as { runId?: unknown; messageId?: unknown },
              terminalMessages,
              ++terminalAttempt,
            );
            // Pi can report the authoritative usage directly on agent_end.
            // Capture that compact snapshot synchronously, before cleanup can
            // make get_messages unavailable. When both shapes are supplied,
            // the terminal event is authoritative for that attempt; recording
            // its assistant row too would count the same model turn twice.
            const eventUsage = terminalPlannerEventUsage(
              event as Record<string, unknown>,
            );
            if (eventUsage !== undefined) {
              // A combined payload can still contain cumulative retry history.
              // Only its newest assistant row is represented by eventUsage;
              // preserve the prior rows before this worker can disappear.
              captureUsage(terminalMessages, terminalObservationId, true);
              captureUsage([eventUsage], `${terminalObservationId}:event`);
            } else if (terminalMessages.length > 0) {
              captureUsage(terminalMessages, terminalObservationId);
            }
            // Event payloads can contain the private response but omit its
            // usage. Reconcile that compact event with Pi's authoritative
            // transcript before teardown; otherwise a successful plan could
            // silently drop provider-reported usage.
            const needsTranscript =
              terminalMessages.length === 0 ||
              terminalMessages.some(
                (message) => !plannerMessageHasReportedUsage(message),
              );
            // An agent_end with willRetry is an attempt boundary, not the
            // planner's terminal result. It needs the same transcript
            // reconciliation as a final fieldless event: the next attempt may
            // never start because cancellation or worker exit can follow it.
            if ((event as { willRetry?: unknown }).willRetry === true) {
              if (needsTranscript) collectUsageTranscript("retry");
              return;
            }
            if (!finish(() => undefined)) return;
            const eventResponse = piMessageText(terminalMessages.at(-1));
            if (!needsTranscript) {
              // Even a usage-bearing final event needs a bounded cumulative
              // reconciliation: an earlier fieldless retry collection may have
              // failed, and its reported usage is only present in this snapshot.
              collectUsageTranscript("terminal");
              if (run.cancelled) {
                reject(new Error("Task-session planner was cancelled."));
                return;
              }
              resolve(eventResponse);
              return;
            }
            // Cancellation asks Pi to abort before closing its RPC transport.
            // Keep that transport alive for this bounded snapshot: fieldless
            // terminal events, and content-bearing events without usage, need
            // get_messages to retain authoritative accounting evidence.
            if (plannerCancelCloseTimer !== undefined) {
              clearTimeout(plannerCancelCloseTimer);
              plannerCancelCloseTimer = undefined;
            }
            void (async () => {
              const messages = await collectTerminalMessages();
              // The transcript is cumulative, including prior retries. Its
              // stable compact-row reconciliation preserves every distinct
              // attempt and suppresses rows already captured from agent_end.
              captureTranscriptUsage(messages);
              if (run.cancelled)
                throw new Error("Task-session planner was cancelled.");
              return terminalMessages.length > 0
                ? eventResponse
                : piMessageText(messages.at(-1));
            })().then(resolve, (error) => {
              // The event already supplied a complete plan. An accounting
              // reconciliation failure is diagnostic-only and must not
              // reroute it into a fallback; fieldless terminals still need
              // transcript content to produce a response.
              if (terminalMessages.length > 0 && !run.cancelled) {
                diagnostics?.recordError(
                  `Failed to collect private planner terminal usage for ${plannerWorker.runtimeId}: ${error instanceof Error ? error.message : String(error)}`,
                );
                resolve(eventResponse);
                return;
              }
              reject(error);
            });
          } else if (event.type === "worker_exit") {
            finish(() =>
              reject(
                new Error("Planner worker exited before returning a plan."),
              ),
            );
          }
        });
        void plannerWorker
          .prompt({
            text: plannerPrompt,
            ...(images && images.length > 0
              ? { images: structuredClone(images) }
              : {}),
          })
          .catch((error) => finish(() => reject(error)));
      });
    } catch (error) {
      // Rejecting before a terminal response must also release any worker that
      // was allocated while the asynchronous cleanup continuation is pending.
      run.cancel();
      throw error;
    }
  })();
  // Keep a timed-out allocation registered until it resolves, so a late worker
  // is immediately closed rather than escaping parent cleanup. Once terminal
  // messages are captured, accounting has its own bounded cleanup window;
  // the caller may use the plan without waiting for unrelated filesystem I/O.
  void operation
    // A cancelled/failed planner can still have captured reported usage.
    // Account and await that bounded write before close regardless of whether
    // the planner response resolved successfully.
    .finally(async () => {
      // Terminal/retry reconciliation is deliberately asynchronous when the
      // response itself is complete. Before teardown, retain each bounded
      // transcript RPC and include its resulting cumulative snapshot.
      const transcriptCollections = [...usageTranscriptCollections];
      if (transcriptCollections.length > 0) {
        await withTimeoutResult(
          Promise.allSettled(transcriptCollections),
          TASK_SESSION_PLANNER_TERMINAL_COLLECTION_TIMEOUT_MS,
          undefined,
        );
      }
      const recording = plannerUsageRecording;
      if (recording === undefined) return;
      let settled = false;
      void recording.finally(() => {
        settled = true;
      });
      await withTimeoutResult(
        recording,
        TASK_SESSION_PLANNER_USAGE_RECORD_TIMEOUT_MS,
        undefined,
      );
      if (!settled) {
        diagnostics?.recordError(
          `Timed out recording private planner usage for ${run.closeWorker ? "worker" : "unallocated planner"}.`,
        );
      }
    })
    .finally(async () => {
      if (plannerCancelCloseTimer !== undefined) {
        clearTimeout(plannerCancelCloseTimer);
        plannerCancelCloseTimer = undefined;
      }
      await run.closeWorker?.().catch(() => undefined);
      runs.delete(run);
      if (runs.size === 0) taskSessionPlannerRuns.delete(parentId);
      resolvePlannerCleanup();
    })
    .catch(() => undefined);
  try {
    return await Promise.race([operation, timeout]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function createTaskSessionWorker(
  adapter: SinglePiAdapter,
  store: SettingsStore,
  launch: TaskSessionLaunch<string>,
): Promise<{ close(): Promise<void> }> {
  const testBehavior = await taskSessionFixtureBehavior(launch.taskNumber);
  const capacity = getChatWorkerCapacity();
  const parentMode = chatRuntimeModes.get(launch.parentId);
  const cwd = chatWorkerCwds.get(launch.parentId);
  const projectId = chatRuntimeProjectIds.get(launch.parentId);
  if (!parentMode || !cwd)
    throw new Error("Task-session parent is no longer attached.");
  const worker = await capacity.allocate(
    async () => (await store.get()).maxRunningSessions,
    () =>
      parentMode === "fake"
        ? adapter.createWorker({
            command: process.execPath,
            args: [
              path.join(__dirname, "pi/fakeRpc/fakeRpcServer.js"),
              "--stream-delay-ms",
              "10",
              "--no-session",
            ],
            cwd,
            env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
          })
        : createRealDelegatedWorker(adapter, store, cwd, projectId),
  );
  let ended = false;
  worker.onEvent((event) => {
    if (ended) return;
    // The event payload is private child-worker data. Only the allowlisted
    // event type reaches the task-session status projection.
    const progress = taskSessionProgressForWorkerEventType(event.type);
    const telemetry = taskSessionTelemetryForWorkerEventType(event.type);
    // One reducer update/publish per private event. Payloads remain private.
    if (telemetry || progress)
      launch.callbacks.telemetry({
        ...telemetry,
        ...(progress ? { progress } : {}),
      });
    if (event.type === "extension_ui_request")
      launch.callbacks.waitingForParent();
    if (event.type === "worker_exit") {
      ended = true;
      launch.callbacks.failed(
        new Error("Private task worker exited before completing."),
      );
      return;
    }
    if (event.type === "agent_end") {
      ended = true;
      if (testBehavior?.lifecycle === "interrupted") {
        // Test-only crash fixture: retain a running trace until app teardown so
        // restart recovery can prove that no private worker is resumed.
        return;
      }
      void collectTaskSessionTerminalData({
        getMessages: () => worker.getMessages(),
        getSessionStats: () => worker.getSessionStats(),
      })
        .then(({ messages, sessionStats }) => {
          const totalTokens = runtimeTotalTokensFromSessionStats(sessionStats);
          // Only Pi's explicit token counters are authoritative; context-window
          // metadata or absent stats remains pending, while an explicit zero is zero.
          if (totalTokens !== undefined)
            launch.callbacks.telemetry({ reportedTotalTokens: totalTokens });
          void recordPrivateWorkerMessagesUsage({
            parentId: launch.parentId,
            childRuntimeId: worker.runtimeId,
            messages,
          }).catch((error) =>
            diagnostics?.recordError(
              `Failed to record private task usage for ${worker.runtimeId}: ${error instanceof Error ? error.message : String(error)}`,
            ),
          );
          if (
            testBehavior?.lifecycle === "failed" &&
            launch.attempt <= testBehavior.attempts
          ) {
            launch.callbacks.failed(
              new Error(
                `Configured task failure on attempt ${launch.attempt}.`,
              ),
            );
            return;
          }
          const last = messages.at(-1);
          const failure = piMessageFailure(last);
          if (failure) {
            launch.callbacks.failed(new Error(failure));
            return;
          }
          launch.callbacks.completed({
            summary: conciseTaskHandoff(piMessageText(last)),
          });
        })
        .catch((error) => launch.callbacks.failed(error));
    }
  });
  try {
    const parentState = await adapter.getRuntimeStatus(launch.parentId);
    const configuredModel = decodeTaskSessionModel(
      launch.request.workerSettings.model,
    );
    const provider = configuredModel?.provider;
    const modelId = configuredModel?.modelId;
    const parentModel = runtimeModelSelection(parentState);
    const selectedProvider = provider ?? parentModel?.provider;
    const selectedModelId = modelId ?? parentModel?.modelId;
    if (selectedProvider && selectedModelId)
      await worker.request("set_model", {
        provider: selectedProvider,
        modelId: selectedModelId,
      });
    const thinkingLevel =
      launch.request.workerSettings.thinkingLevel ??
      (typeof parentState.thinkingLevel === "string"
        ? parentState.thinkingLevel
        : undefined);
    if (thinkingLevel)
      await worker.request("set_thinking_level", { level: thinkingLevel });
    const taskInput = taskSessionPromptContext(
      launch.request.runtimeContext,
    )?.input;
    const attachmentContext = taskInput
      ? taskInput.text.startsWith(launch.request.originalPrompt)
        ? taskInput.text.slice(launch.request.originalPrompt.length).trim()
        : taskInput.text
      : "";
    await worker.prompt({
      text: `Parent context:\n${launch.request.contextSummary}\n\nOriginal request:\n${launch.request.originalPrompt}\n\nAssigned task:\n${launch.request.brief}${attachmentContext ? `\n\nAttachment context:\n${attachmentContext}` : ""}`,
      ...(taskInput?.images && taskInput.images.length > 0
        ? { images: structuredClone(taskInput.images) }
        : {}),
    });
  } catch (error) {
    await adapter.closeSession(worker.runtimeId).catch(() => undefined);
    throw error;
  }
  return { close: () => adapter.closeSession(worker.runtimeId) };
}

async function taskSessionFixtureBehavior(
  taskNumber: number,
): Promise<
  | { lifecycle: "completed" | "failed" | "interrupted"; attempts: number }
  | undefined
> {
  const fixturePath = taskRoutingFixturePath();
  if (!fixturePath) return undefined;
  try {
    const fixture: unknown = JSON.parse(await fs.readFile(fixturePath, "utf8"));
    const task = (fixture as { tasks?: unknown[] }).tasks?.[taskNumber - 1];
    if (!task || typeof task !== "object") return undefined;
    const lifecycle = (task as { lifecycle?: unknown }).lifecycle;
    if (
      lifecycle !== "completed" &&
      lifecycle !== "failed" &&
      lifecycle !== "interrupted"
    )
      return undefined;
    const configuredAttempts = (task as { attempts?: unknown }).attempts;
    return {
      lifecycle,
      attempts:
        typeof configuredAttempts === "number" &&
        Number.isSafeInteger(configuredAttempts) &&
        configuredAttempts > 0
          ? Math.min(configuredAttempts, 4)
          : lifecycle === "failed"
            ? 4
            : 1,
    };
  } catch {
    return undefined;
  }
}

function queueTaskSessionParentTurn(
  parentId: string,
  turn: () => Promise<void>,
): Promise<void> {
  const previous = taskSessionSynthesisTails.get(parentId) ?? Promise.resolve();
  const queued = previous.catch(() => undefined).then(turn);
  taskSessionSynthesisTails.set(parentId, queued);
  void queued
    .finally(() => {
      if (taskSessionSynthesisTails.get(parentId) === queued) {
        taskSessionSynthesisTails.delete(parentId);
      }
    })
    .catch(() => undefined);
  return queued;
}

function agentEndFailure(event: unknown): string | undefined {
  if (!event || typeof event !== "object") return undefined;
  const messages = (event as { messages?: unknown }).messages;
  return Array.isArray(messages)
    ? piMessageFailure(messages.at(-1))
    : undefined;
}

function piMessageFailure(message: unknown): string | undefined {
  if (!message || typeof message !== "object") return undefined;
  const errorMessage = (message as { errorMessage?: unknown }).errorMessage;
  if (typeof errorMessage === "string" && errorMessage.trim())
    return conciseTaskHandoff(errorMessage);
  const stopReason = (message as { stopReason?: unknown }).stopReason;
  return stopReason === "error" || stopReason === "aborted"
    ? `Task ended with ${stopReason}.`
    : undefined;
}

function piMessageText(message: unknown): string {
  if (!message || typeof message !== "object") return "";
  const content = (message as { content?: unknown }).content;
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((part) => {
      if (typeof part === "string") return part;
      if (!part || typeof part !== "object") return "";
      const text = (part as { text?: unknown }).text;
      return typeof text === "string" ? text : "";
    })
    .join("");
}

function conciseTaskHandoff(value: string) {
  const singleLine = value
    .replace(/\u0000/g, "")
    .replace(/[\r\n]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return singleLine.slice(0, 1_024) || "Task completed.";
}

/**
 * Pi's session-history RPC is the acknowledgement authority for the outbox.
 * RPC success/agent completion are deliberately not receipts: Pi may have
 * durably appended the marked user turn before either reaches this process.
 */
async function parentHasSynthesisDelivery(
  adapter: SinglePiAdapter,
  parentId: string,
  delivery: SynthesisDelivery,
): Promise<boolean> {
  if (!chatRuntimeIds.has(parentId) || !adapter.hasRuntime(parentId))
    throw new Error("Parent is unavailable for synthesis receipt inspection.");
  const messages = await adapter.getMessages(parentId);
  return messages.some((message) =>
    message.role === "user"
      ? matchesSynthesisDeliveryReceipt(message.content, delivery)
      : false,
  );
}

async function synthesizeTaskSession(
  adapter: SinglePiAdapter,
  input: {
    parentId: string;
    originalPrompt: string;
    contextSummary: string;
    tasks: readonly PersistedTaskSessionTask[];
    delivery: SynthesisDelivery;
    markDispatched(): Promise<void>;
  },
): Promise<void> {
  // A fork reserves its source before any asynchronous preflight. Reject here
  // as well as inside the serialized turn so a completed child can neither
  // enqueue nor later begin a parent synthesis while Pi reads --fork input.
  assertChatRuntimeSessionNotMutating(
    input.parentId,
    "synthesizing task results into it",
  );
  if (
    !chatRuntimeIds.has(input.parentId) ||
    !adapter.hasRuntime(input.parentId)
  )
    throw new Error("Parent is unavailable for task-session synthesis.");
  const synthesis = async (): Promise<void> => {
    // A turn can have been queued before the fork reservation. It must check
    // at dispatch time, not only when it was initially enqueued.
    assertChatRuntimeSessionNotMutating(
      input.parentId,
      "synthesizing task results into it",
    );
    if (!adapter.hasRuntime(input.parentId))
      throw new Error("Parent is unavailable for task-session synthesis.");
    // The final probe is serialized with every other parent turn. It closes
    // the crash/restart window between recovery's first probe and dispatch.
    if (
      await parentHasSynthesisDelivery(adapter, input.parentId, input.delivery)
    )
      return;
    const worker = adapter.getWorker(input.parentId);
    const text = input.delivery.payload;
    // Status remains preflight: a transient inspection failure must not spend
    // a bounded delivery attempt. Subscribe before the persistence barrier so
    // a settling active turn cannot leave a stale follow-up queued behind it.
    const status = await adapter.getRuntimeStatus(input.parentId);
    const active = status.isAgentActive === true || status.isStreaming === true;
    const settlementWait = (waitForSettled: boolean) => {
      let finished = false;
      let cancel: () => void = () => undefined;
      const settled = new Promise<void>((resolve, reject) => {
        let sawAgentEnd = false;
        let latestAgentFailure: string | undefined;
        let unsubscribe: () => void = () => undefined;
        const timeout = setTimeout(
          () => {
            finish(() => reject(new Error("Parent synthesis timed out.")));
          },
          Number(process.env.PI_DECK_TASK_SYNTHESIS_TIMEOUT_MS ?? 180_000),
        );
        const finish = (complete: () => void) => {
          if (finished) return;
          finished = true;
          clearTimeout(timeout);
          unsubscribe();
          complete();
        };
        cancel = () => finish(resolve);
        unsubscribe = worker.onEvent((event) => {
          if (event.type === "agent_end") {
            sawAgentEnd = true;
            latestAgentFailure = agentEndFailure(event);
            if (!waitForSettled) {
              if (latestAgentFailure)
                finish(() => reject(new Error(latestAgentFailure)));
              else finish(resolve);
            }
          } else if (event.type === "agent_settled") {
            if (!sawAgentEnd)
              finish(() =>
                reject(new Error("Parent synthesis settled without a report.")),
              );
            else if (latestAgentFailure)
              finish(() => reject(new Error(latestAgentFailure)));
            else finish(resolve);
          } else if (event.type === "worker_exit")
            finish(() =>
              reject(new Error("Parent closed before synthesis completed.")),
            );
        });
      });
      return { settled, cancel, isSettled: () => finished };
    };
    const activeWait = active ? settlementWait(true) : undefined;
    // The observed parent can fail while its reservation write is in flight.
    // Its result only selects prompt vs follow-up; the new prompt owns delivery
    // settlement, so avoid an unhandled rejection from that superseded turn.
    void activeWait?.settled.catch(() => undefined);
    // This is the sole parent-boundary crossing. All availability/status/
    // receipt work above is preflight and must not consume bounded sends.
    await input.markDispatched();
    const followUp = active && !activeWait?.isSettled();
    const wait = followUp ? activeWait! : settlementWait(false);
    try {
      if (followUp) await adapter.followUp(input.parentId, { text });
      else await adapter.prompt(input.parentId, { text });
      await wait.settled;
      // A successful RPC and terminal event are not an acknowledgement. Pi's
      // durable transcript must contain this exact marker before outbox state
      // can be advanced to delivered.
      if (
        !(await parentHasSynthesisDelivery(
          adapter,
          input.parentId,
          input.delivery,
        ))
      )
        throw new Error("Parent synthesis settled without a durable receipt.");
    } catch (error) {
      wait.cancel();
      throw error;
    }
  };
  await queueTaskSessionParentTurn(input.parentId, synthesis);
}

async function createDelegatedChild(
  adapter: SinglePiAdapter,
  store: SettingsStore,
  parentId: string,
  task: { brief: { text: string } },
  callbacks: ChildWorkerCallbacks,
): Promise<{
  close(): Promise<void>;
  provideInput(input: string): Promise<void>;
}> {
  const capacity = getChatWorkerCapacity();
  const parentMode = chatRuntimeModes.get(parentId);
  const cwd = chatWorkerCwds.get(parentId);
  const projectId = chatRuntimeProjectIds.get(parentId);
  if (!parentMode || !cwd)
    throw new Error("Delegating parent is no longer attached.");
  const worker = await capacity.allocate(
    async () => (await store.get()).maxRunningSessions,
    () => {
      if (parentMode === "fake") {
        return adapter.createWorker({
          command: process.execPath,
          args: [
            path.join(__dirname, "pi/fakeRpc/fakeRpcServer.js"),
            "--stream-delay-ms",
            "10",
            "--no-session",
          ],
          cwd,
          env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
        });
      }
      return createRealDelegatedWorker(adapter, store, cwd, projectId);
    },
  );
  let ended = false;
  worker.onEvent((event) => {
    if (ended) return;
    if (event.type === "extension_ui_request") callbacks.inputNeeded();
    if (event.type === "worker_exit") {
      ended = true;
      callbacks.failed({ summary: "Child exited without a result." });
      return;
    }
    if (event.type === "agent_end") {
      ended = true;
      void worker
        .getMessages()
        .then((messages) => {
          void recordPrivateWorkerMessagesUsage({
            parentId,
            childRuntimeId: worker.runtimeId,
            messages,
          }).catch((error) =>
            diagnostics?.recordError(
              `Failed to record delegated task usage for ${worker.runtimeId}: ${error instanceof Error ? error.message : String(error)}`,
            ),
          );
          const last = messages.at(-1);
          const failure = piMessageFailure(last);
          if (failure) callbacks.failed({ summary: failure });
          else
            callbacks.completed({
              summary: conciseTaskHandoff(piMessageText(last)),
            });
        })
        .catch(() =>
          callbacks.failed({ summary: "Child exited without a result." }),
        );
    }
  });
  try {
    await worker.prompt({ text: task.brief.text });
  } catch (error) {
    await adapter.closeSession(worker.runtimeId).catch(() => undefined);
    throw error;
  }
  return {
    close: () => adapter.closeSession(worker.runtimeId),
    provideInput: (input) => worker.steer({ text: input }),
  };
}

async function createRealDelegatedWorker(
  adapter: SinglePiAdapter,
  store: SettingsStore,
  cwd: string,
  projectId: string | undefined,
): Promise<ReturnType<SinglePiAdapter["createWorker"]>> {
  const project =
    projectId === managedRuntimeProjectId
      ? await resolveManagedRuntimeProject()
      : projectId
        ? await ensureProjectStore().resolveAuthorizedProject(projectId)
        : undefined;
  const launch = await resolveRealChatLaunchConfig(store, project);
  return adapter.createWorker({
    command: launch.effective.config.piBinary,
    args: ["--mode", "rpc", ...launch.effective.workerArgs, "--no-session"],
    cwd: launch.projectCwd,
    env: launch.effective.config.env,
    requestTimeoutMs: Number(process.env.PI_DECK_REAL_RPC_TIMEOUT_MS ?? 30_000),
    commandProtocol: "type-field",
  });
}

function handleDelegateInput(response: {
  parentId: string;
  connectionId: string;
  toolCallId: string;
  input: string;
}): void {
  const entry = [...delegateCalls.entries()].find(
    ([, call]) =>
      call.connectionId === response.connectionId &&
      call.toolCallId === response.toolCallId,
  );
  if (!entry || !entry[0].startsWith(`${response.parentId}:`)) return;
  const number = Number(entry[0].slice(response.parentId.length + 1));
  void multitaskSupervisor
    ?.provideInput(response.parentId, number, response.input)
    .catch(() => undefined);
}

function handleMultitaskNotification(
  notification: ParentTaskNotification<string>,
): void {
  const key = `${notification.parentId}:${notification.task.number}`;
  const call = delegateCalls.get(key);
  const bridge = delegationBridge;
  if (notification.type === "task-status") {
    bridge?.sendChildLifecycle({
      connectionId: call?.connectionId ?? "",
      toolCallId: call?.toolCallId ?? "",
      taskNumber: notification.task.number,
      status: notification.task.status,
    });
  } else {
    const outcome =
      notification.task.status === "completed"
        ? "completed"
        : notification.task.status === "cancelled"
          ? "cancelled"
          : "failed";
    bridge?.sendChildResult({
      connectionId: call?.connectionId ?? "",
      toolCallId: call?.toolCallId ?? "",
      outcome,
      handoff: notification.handoff,
    });
    delegateCalls.delete(key);
  }
  const supervisor = multitaskSupervisor;
  if (supervisor) {
    try {
      supervisor.state(notification.parentId);
      emitTaskSessionState(notification.parentId);
    } catch {
      // The parent may have been removed while a child notification was queued.
    }
    void persistMultitaskSupervisor(notification.parentId);
  }
}

async function createFakeChatWorker(
  adapter: SinglePiAdapter,
  store: SettingsStore,
  capacity: WorkerCapacity,
  workspaceId: string,
): Promise<ChatWorkerSpec> {
  const fakeRpcPath = path.join(__dirname, "pi/fakeRpc/fakeRpcServer.js");
  const cwd = process.cwd();
  const runtimeId = randomUUID();
  return capacity.allocate(
    async () => (await store.get()).maxRunningSessions,
    () => {
      const worker = adapter.createWorker({
        runtimeId,
        command: process.execPath,
        args: [
          fakeRpcPath,
          "--stream-delay-ms",
          "120",
          ...(process.env.PI_DECK_FAKE_DELEGATE_SCENARIO === "1"
            ? ["--prompt-scenario", "delegate"]
            : []),
        ],
        cwd,
        env: {
          ...delegateEnvironment(process.env, runtimeId),
          ELECTRON_RUN_AS_NODE: "1",
        },
      });
      return { worker, cwd, workspaceId };
    },
  );
}

async function createRealChatWorker(
  adapter: SinglePiAdapter,
  store: SettingsStore,
  capacity: WorkerCapacity,
  project: ProjectRef | undefined,
  workspaceId: string,
): Promise<ChatWorkerSpec> {
  const launch = await resolveRealChatLaunchConfig(store, project);
  const runtimeId = randomUUID();
  return capacity.allocate(
    async () => (await store.get()).maxRunningSessions,
    async () => {
      const worker = adapter.createWorker({
        runtimeId,
        command: launch.effective.config.piBinary,
        args: await realParentWorkerArgs(launch.effective.workerArgs),
        cwd: launch.projectCwd,
        env: delegateEnvironment(launch.effective.config.env, runtimeId),
        requestTimeoutMs: Number(
          process.env.PI_DECK_REAL_RPC_TIMEOUT_MS ?? 30_000,
        ),
        commandProtocol: "type-field",
      });
      return {
        worker,
        cwd: launch.projectCwd,
        projectId: launch.projectId,
        workspaceId,
      };
    },
  );
}

async function realParentWorkerArgs(
  workerArgs: readonly string[],
): Promise<string[]> {
  const delegateExtension = await deckDelegateExtensionPath();
  const harnessExtension = await deckDelegateHarnessPath(delegateExtension);
  return [
    "--mode",
    "rpc",
    ...workerArgs,
    "--extension",
    delegateExtension,
    ...(harnessExtension ? ["--extension", harnessExtension] : []),
  ];
}

async function createRealForkWorker(
  adapter: SinglePiAdapter,
  store: SettingsStore,
  capacity: WorkerCapacity,
  canonicalSourceSessionFile: string,
  project: ProjectRef | undefined,
  workspaceId: string,
  beforeNativeSpawn?: () => Promise<void>,
): Promise<ChatWorkerSpec> {
  const launch = await resolveRealChatLaunchConfig(store, project);
  const runtimeId = randomUUID();
  return capacity.allocate(
    async () => (await store.get()).maxRunningSessions,
    async () => {
      // The caller records durable source-only ownership before this callback
      // can run. Mark the launch boundary immediately before ChildProcess
      // creation so a thrown spawn can never be mistaken for no spawn.
      await beforeNativeSpawn?.();
      const worker = adapter.createWorker({
        runtimeId,
        command: launch.effective.config.piBinary,
        // Pi's native CLI fork creates and owns the new JSONL. Never copy or
        // rewrite history in Pi Deck, and never issue RPC clone/fork against
        // the source runtime because those commands rebind it in place.
        args: [
          ...(await realParentWorkerArgs(launch.effective.workerArgs)),
          "--fork",
          canonicalSourceSessionFile,
        ],
        cwd: launch.projectCwd,
        env: delegateEnvironment(launch.effective.config.env, runtimeId),
        requestTimeoutMs: Number(
          process.env.PI_DECK_REAL_RPC_TIMEOUT_MS ?? 30_000,
        ),
        commandProtocol: "type-field",
      });
      return {
        worker,
        cwd: launch.projectCwd,
        projectId: launch.projectId,
        workspaceId,
      };
    },
  );
}

async function createRealResumeWorker(
  adapter: SinglePiAdapter,
  store: SettingsStore,
  capacity: WorkerCapacity,
  sessionFile: string,
  project: ProjectRef | undefined,
  workspaceId: string,
): Promise<ChatWorkerSpec> {
  const launch = await resolveRealChatLaunchConfig(store, project);
  const sessionDir = launch.effective.config.sessionDir;
  if (sessionDir === undefined) {
    throw new Error("No Pi session directory is configured.");
  }
  const validation = isManagedRuntimeProject(project)
    ? await validatePiSessionFile({ sessionFile, sessionDir })
    : await validatePiSession({
        sessionFile,
        sessionDir,
        projectCwd: launch.projectCwd,
      });
  if (!validation.ok) {
    throw new Error(
      `Session is not eligible for resume: ${validation.reason}.`,
    );
  }
  const canonicalSessionFile = validation.sessionFile;
  const runtimeId = randomUUID();
  return capacity.allocate(
    async () => (await store.get()).maxRunningSessions,
    async () => {
      const worker = adapter.createWorker({
        runtimeId,
        command: launch.effective.config.piBinary,
        args: [
          ...(await realParentWorkerArgs(launch.effective.workerArgs)),
          "--session",
          canonicalSessionFile,
        ],
        cwd: launch.projectCwd,
        env: delegateEnvironment(launch.effective.config.env, runtimeId),
        requestTimeoutMs: Number(
          process.env.PI_DECK_REAL_RPC_TIMEOUT_MS ?? 30_000,
        ),
        commandProtocol: "type-field",
      });
      return {
        worker,
        cwd: launch.projectCwd,
        projectId: launch.projectId,
        workspaceId,
      };
    },
  );
}

async function resolveRealChatLaunchConfig(
  store: SettingsStore,
  requestedProject?: ProjectRef,
): Promise<{
  appSettings: AppPiSettings;
  projectId: string;
  projectCwd: string;
  effective: EffectivePiConfigResult;
}> {
  const settings = await store.get();
  const appSettings = applyRealBackendEnvOverrides(settings);
  const project = await resolveRealChatProject(settings, requestedProject);
  const shellEnv = await resolveCachedLoginShellEnvCapture(
    settings.enableLoginShellEnvCapture !== false,
  );
  const effective = await realChatLaunchConfigCache.resolve({
    appSettings,
    env: shellEnv.env,
    projectCwd: project.canonicalPath,
  });
  return {
    appSettings,
    projectId: project.id,
    projectCwd: project.canonicalPath,
    effective: {
      ...effective,
      diagnostics: [...shellEnv.diagnostics, ...effective.diagnostics],
    },
  };
}

async function resolveCachedLoginShellEnvCapture(
  enabled: boolean,
): Promise<Awaited<ReturnType<typeof captureLoginShellEnv>>> {
  const key = JSON.stringify({
    enabled,
    shell: process.env.SHELL,
    home: process.env.HOME,
    path: process.env.PATH,
    piBinary: process.env.PI_DECK_PI_BINARY,
    agentDir: process.env.PI_CODING_AGENT_DIR,
    sessionDir: process.env.PI_CODING_AGENT_SESSION_DIR,
  });
  if (loginShellEnvCaptureCache?.key === key) {
    return loginShellEnvCaptureCache.result;
  }
  const result = await captureLoginShellEnv({
    enabled,
    baseEnv: process.env,
  });
  loginShellEnvCaptureCache = { key, result };
  return result;
}

function applyRealBackendEnvOverrides(settings: AppSettings): AppPiSettings {
  const appPiSettings: AppPiSettings = {};
  if (settings.piBinaryPath !== undefined) {
    appPiSettings.piBinaryPath = settings.piBinaryPath;
  }
  if (settings.agentDir !== undefined) {
    appPiSettings.agentDir = settings.agentDir;
  }
  if (settings.sessionDir !== undefined) {
    appPiSettings.sessionDir = settings.sessionDir;
  }
  if (settings.images !== undefined) {
    appPiSettings.images = {
      ...(settings.images.blockImages !== undefined
        ? { blockImages: settings.images.blockImages }
        : {}),
      ...(settings.images.autoResize !== undefined
        ? { autoResize: settings.images.autoResize }
        : {}),
    };
  }

  const piBinaryOverride = process.env.PI_DECK_PI_BINARY;
  if (piBinaryOverride !== undefined && piBinaryOverride.trim().length > 0) {
    appPiSettings.piBinaryPath = piBinaryOverride;
  }
  return appPiSettings;
}

async function resolveRealChatProject(
  settings: AppSettings,
  requestedProject?: ProjectRef,
): Promise<ProjectRef> {
  const projects = ensureProjectStore();
  if (requestedProject !== undefined) {
    if (isManagedRuntimeProject(requestedProject)) {
      // Managed contexts are constructed and revalidated in main. They are
      // intentionally absent from ProjectStore and cannot be named by a
      // renderer-supplied projectId.
      return resolveManagedRuntimeProject();
    }
    // Revalidate immediately before configuration/model discovery or spawn.
    // The object originated at the IPC boundary, but the project can still be
    // removed or moved while an earlier request is waiting on async work.
    return projects.resolveAuthorizedProject(requestedProject.id);
  }

  const activeProject = await projects.getActiveProject();
  const hasExplicitBootstrapOverride =
    selectedRealProjectCwd !== undefined ||
    (process.env.PI_DECK_PROJECT_CWD?.trim().length ?? 0) > 0;
  if (!hasExplicitBootstrapOverride && activeProject !== undefined) {
    return projects.resolveAuthorizedProject(activeProject.id);
  }

  const requested =
    selectedRealProjectCwd ??
    process.env.PI_DECK_PROJECT_CWD ??
    settings.projectCwd ??
    process.cwd();
  const canonical = await canonicalProjectPath(requested);
  // Bootstrap/settings/environment are main-process configuration, not a
  // renderer grant. Register once, then still validate the canonical root
  // before any model scan or worker creation.
  const project = await projects.upsertAndActivateProject(canonical);
  return projects.resolveAuthorizedProject(project.id);
}

async function resetChatSession(
  store: SettingsStore,
  diagnosticsService: DiagnosticsService,
): Promise<ChatSnapshot> {
  // Reset is a single transaction, including its replacement. Coalescing
  // overlapping IPC calls prevents a second reset from tearing down the only
  // replacement worker the first reset is permitted to create.
  if (activeChatReset !== undefined) return activeChatReset;
  const reset = (async (): Promise<ChatSnapshot> => {
    assertNoWorkflowRuntimesForReset(workflowRuntimeOwnership);
    await closeChatWorker();
    if (chatLifecycleStopRequested) throw chatLifecycleCancelledError();
    assertNoWorkflowRuntimesForReset(workflowRuntimeOwnership);
    chatLifecyclePhase = "replacing";
    try {
      return await withChatLifecycleOperation(
        async (lifecycleOperation) => {
          const { project, workspaceId } = await resolveChatCreationContext(
            undefined,
            undefined,
          );
          assertChatLifecycleOperationActive(lifecycleOperation);
          return createChatSessionSnapshot(
            store,
            diagnosticsService,
            project,
            workspaceId,
            "sequential",
            undefined,
            lifecycleOperation,
          );
        },
        { replacement: true },
      );
    } finally {
      // A failed replacement is retryable; quit keeps the lifecycle stopped.
      if (!chatLifecycleStopRequested) chatLifecyclePhase = "running";
    }
  })();
  activeChatReset = reset;
  try {
    return await reset;
  } finally {
    if (activeChatReset === reset) activeChatReset = undefined;
  }
}

async function closeChatWorker(
  options: { shutdownWorkflowRuntimes?: boolean } = {},
): Promise<void> {
  // A concurrent quit/reset joins the same boundary. In particular, it must
  // not open a second attachment lease behind an operation the first boundary
  // is waiting to cancel.
  chatLifecycleStopRequested ||= options.shutdownWorkflowRuntimes === true;
  if (chatLifecycleTeardownPromise !== undefined) {
    return chatLifecycleTeardownPromise;
  }
  chatLifecyclePhase = "draining";
  const teardownGeneration = ++chatSessionAttachmentGeneration;
  for (const operation of chatLifecycleOperations) {
    operation.cancelled = true;
    operation.abortController.abort(chatLifecycleCancelledError());
  }
  const teardown = closeChatWorkerGeneration(options, teardownGeneration);
  chatLifecycleTeardownPromise = teardown;
  try {
    await teardown;
  } finally {
    if (chatLifecycleTeardownPromise === teardown) {
      chatLifecycleTeardownPromise = undefined;
    }
  }
}

async function closeChatWorkerGeneration(
  options: { shutdownWorkflowRuntimes?: boolean },
  teardownGeneration: number,
): Promise<void> {
  // Queue the destructive barrier synchronously before yielding to worker
  // shutdown. New attachments are rejected while draining; old attachments
  // are cancelled and every pending worker is closed to unwind in-flight RPC.
  const attachmentLease = await enterSessionAttachmentTeardown({
    gate: chatSessionAttachmentGate,
    generation: teardownGeneration,
    closePendingWorkers: closePendingChatAttachmentWorkers,
    closeRegisteredWorkers: async () => {
      // A registered worker can be waiting on get_state/get_messages while its
      // snapshot holds the old attachment lease. Its exit is the cancellation
      // signal that lets the snapshot unwind, so close it before awaiting the
      // queued barrier rather than deadlocking both sides of reset/quit.
      const activeAdapter = chatAdapter;
      if (activeAdapter === undefined) return;
      await Promise.all(
        [...chatRuntimeIds].map((runtimeId) =>
          activeAdapter.closeSession(runtimeId).catch((error) => {
            diagnostics?.recordError(
              `Failed to close chat worker ${runtimeId} at lifecycle boundary: ${error instanceof Error ? error.message : String(error)}`,
            );
          }),
        ),
      );
    },
  });
  try {
    // No operation can be added while draining. Keep rechecking pending
    // workers because a pre-boundary spawn may publish just as teardown starts.
    await Promise.all([...chatLifecycleOperations].map((op) => op.completion));
    await closePendingChatAttachmentWorkers();
    await chatWorkerCreationTail;
    if (
      options.shutdownWorkflowRuntimes === true ||
      chatLifecycleStopRequested
    ) {
      await shutdownWorkflowSchedulers("appQuit");
    }
    const adapter = chatAdapter;
    const runtimeIds = [...chatRuntimeIds];
    const runtimeWorkspaceIds = new Map(chatRuntimeWorkspaceIds);
    const trackedRuntimeIds = new Set(
      [...runtimeWorkspaceIds.keys()].filter((runtimeId) =>
        runtimeIds.includes(runtimeId),
      ),
    );
    for (const runtimeId of trackedRuntimeIds) {
      const workspaceId = runtimeWorkspaceIds.get(runtimeId);
      if (workspaceId !== undefined) {
        // Provision the tombstone before the normal listener and runtime maps are
        // detached. A late exit can then be proven by a watcher on this adapter.
        chatRuntimeShutdownFailures.beginClose(runtimeId, workspaceId);
      }
    }

    let shutdownWatcher: (() => void) | undefined;
    const disposeShutdownWatcherIfSettled = (): void => {
      if (
        shutdownWatcher !== undefined &&
        [...trackedRuntimeIds].every(
          (runtimeId) => !chatRuntimeShutdownFailures.has(runtimeId),
        )
      ) {
        const dispose = shutdownWatcher;
        shutdownWatcher = undefined;
        dispose();
      }
    };
    if (adapter !== undefined && trackedRuntimeIds.size > 0) {
      shutdownWatcher = chatRuntimeShutdownFailures.watchAdapter(
        (listener) => adapter.onEvent(listener),
        trackedRuntimeIds,
        disposeShutdownWatcherIfSettled,
      );
    }

    // Reset/quit has no parent left to mediate child work: retire bridge calls
    // and await private child shutdown before releasing parent bookkeeping.
    await Promise.all(
      runtimeIds.map(async (runtimeId) => {
        delegationBridge?.removeParent(runtimeId);
        await cancelTaskSessionPlanners(runtimeId);
        await taskSessionOrchestrator?.removeParent(runtimeId);
        await multitaskSupervisor?.removeParent(runtimeId);
      }),
    );
    delegateCalls.clear();
    chatEventUnsubscribe?.();
    chatEventUnsubscribe = undefined;
    chatAdapter = undefined;
    chatWorkerCapacity = undefined;
    chatRuntimeId = undefined;
    chatBackendMode = undefined;
    chatRuntimeIds.clear();
    chatRuntimeModes.clear();
    chatWorkerCwds.clear();
    chatRuntimeSessionFiles.clear();
    chatRuntimeProjectIds.clear();
    chatRuntimeWorkspaceIds.clear();
    // Failed shutdown tombstones intentionally survive reset/adapter teardown so
    // an unconfirmed worker can never make its workspace appear archivable.
    // Keep file locks too until every child has actually exited below.
    chatSessionResumePromises.clear();
    chatSessionResumeWorkspaceIds.clear();
    // Failed-fork source/target reservations outlive reset until worker_exit
    // drives their confirmed compensation.
    for (const sessionFile of [...chatSessionMutationReservations]) {
      if (!retainedForkReservationFiles.has(sessionFile)) {
        chatSessionMutationReservations.delete(sessionFile);
      }
    }
    chatWorkspaceMutationReservations.clear();
    attachmentPreservingRuntimeClosures.clear();
    for (const runtimeId of runtimeIds) {
      attachmentSelections.releaseSession(runtimeId);
    }
    // chat:reset and application shutdown discard every renderer draft as well
    // as attached runtimes; no selection payload may survive that boundary.
    attachmentSelections.clear();
    for (const runtimeId of [...pendingExtensionUiRequests.keys()]) {
      clearPendingExtensionUiRequests(runtimeId);
    }

    if (adapter === undefined) {
      for (const runtimeId of trackedRuntimeIds) {
        chatRuntimeShutdownFailures.finishClose(runtimeId, false);
      }
      return;
    }
    if (runtimeIds.length === 0) return;

    await Promise.all(
      runtimeIds.map(async (runtimeId) => {
        let closed = false;
        try {
          await adapter.closeSession(runtimeId);
          closed = true;
        } catch (error) {
          const message =
            error instanceof Error ? error.message : String(error);
          diagnostics?.recordError(
            `Failed to close chat worker ${runtimeId}: ${message}`,
          );
          const workspaceId = runtimeWorkspaceIds.get(runtimeId);
          if (workspaceId !== undefined) {
            chatRuntimeShutdownFailures.markCloseFailed(runtimeId, workspaceId);
          }
        } finally {
          chatRuntimeShutdownFailures.finishClose(runtimeId, closed);
          // closeSession resolves only after PiWorker observed actual exit. A
          // timed-out Extension UI reply is delivery-unknown until this point;
          // retain its quarantine if close failed so an old queued reply cannot
          // authorize dialogs on a reused runtime id.
          if (closed) pendingExtensionUiRequests.releaseRuntime(runtimeId);
          disposeShutdownWatcherIfSettled();
        }
      }),
    );
    disposeShutdownWatcherIfSettled();
    // worker_exit starts compensation before closeSession resolves; do not let
    // quit cross its final persistence boundary before that callback finishes.
    await waitForConfirmedForkCleanups();
    // closeSession resolves only after PiWorker observed terminal child exit.
    // It is now safe to release target attachment locks during reset.
    chatSessionFileLocks.clear();
  } finally {
    chatLifecyclePhase = "stopped";
    attachmentLease.release();
  }
}

async function listChatModels(
  store: SettingsStore,
  diagnosticsService: DiagnosticsService,
  runtimeId?: string,
  project?: ProjectRef,
): Promise<z.infer<typeof chatListModelsResultSchema>> {
  if (runtimeId === undefined) {
    if (resolveChatBackendMode() === "fake") {
      const activeModel = {
        id: "fake-model",
        name: "Fake model",
        provider: "fake",
        reasoning: true,
        input: ["text", "image"],
        contextWindow: 128_000,
      };
      return {
        models: [activeModel],
        activeModel,
        thinkingLevel: "medium",
        thinkingLevels: [
          "off",
          "minimal",
          "low",
          "medium",
          "high",
          "xhigh",
          "max",
        ],
      };
    }
    // Own discovery before async launch resolution, even when no chat runtime
    // exists yet. Reset/quit cancels its child and awaits this whole operation.
    return withChatLifecycleOperation(async (operation) => {
      const launch = await resolveRealChatLaunchConfig(store, project);
      assertChatLifecycleOperationActive(operation);
      const options = {
        command: launch.effective.config.piBinary,
        args: launch.effective.workerArgs,
        cwd: launch.projectCwd,
        env: launch.effective.config.env,
        signal: operation.abortController.signal,
      };
      try {
        const discovery = await discoverPiRuntimeModels({
          ...options,
          requestTimeoutMs: Number(
            process.env.PI_DECK_REAL_RPC_TIMEOUT_MS ?? 30_000,
          ),
        });
        assertChatLifecycleOperationActive(operation);
        return chatListModelsResultSchema.parse(discovery);
      } catch (error) {
        // Cancellation is not a discovery failure. Never spawn a fallback
        // behind the destructive boundary, including after launch resolution.
        assertChatLifecycleOperationActive(operation);
        diagnosticsService.recordError(
          `Pi runtime model discovery failed; preserving successful RPC fields: ${error instanceof Error ? error.message : String(error)}`,
        );
        const recovered = await recoverPiRuntimeModelDiscovery(
          error,
          async () => {
            diagnosticsService.recordError(
              "Pi runtime model inventory was unavailable; falling back to --list-models.",
            );
            try {
              const models = await discoverPiModels(options);
              assertChatLifecycleOperationActive(operation);
              return models;
            } catch (fallbackError) {
              diagnosticsService.recordError(
                `Pi --list-models fallback failed: ${fallbackError instanceof Error ? fallbackError.message : String(fallbackError)}`,
              );
              throw fallbackError;
            }
          },
        );
        assertChatLifecycleOperationActive(operation);
        return chatListModelsResultSchema.parse(recovered);
      }
    });
  }

  const adapter = await ensureChatAdapter(store, diagnosticsService);
  const activeRuntimeId = resolveActiveChatRuntimeId(adapter, runtimeId);
  try {
    return chatListModelsResultSchema.parse(
      await discoverPiRuntimeModelResponses((command) =>
        adapter.request(activeRuntimeId, command),
      ),
    );
  } catch (error) {
    diagnosticsService.recordError(
      `Active Pi runtime model discovery failed; preserving successful RPC fields: ${error instanceof Error ? error.message : String(error)}`,
    );
    return withChatLifecycleOperation(async (operation) => {
      const recovered = await recoverPiRuntimeModelDiscovery(
        error,
        async () => {
          diagnosticsService.recordError(
            "Active Pi runtime model inventory was unavailable; falling back to --list-models.",
          );
          try {
            const launch = await resolveRealChatLaunchConfig(store, project);
            assertChatLifecycleOperationActive(operation);
            const models = await discoverPiModels({
              command: launch.effective.config.piBinary,
              args: launch.effective.workerArgs,
              cwd: launch.projectCwd,
              env: launch.effective.config.env,
              signal: operation.abortController.signal,
            });
            assertChatLifecycleOperationActive(operation);
            return models;
          } catch (fallbackError) {
            diagnosticsService.recordError(
              `Pi --list-models fallback failed: ${fallbackError instanceof Error ? fallbackError.message : String(fallbackError)}`,
            );
            throw fallbackError;
          }
        },
      );
      assertChatLifecycleOperationActive(operation);
      return chatListModelsResultSchema.parse(recovered);
    });
  }
}

async function listChatCommands(
  store: SettingsStore,
  diagnosticsService: DiagnosticsService,
  runtimeId: string,
): Promise<ChatListCommandsResult> {
  const adapter = await ensureChatAdapter(store, diagnosticsService);
  const activeRuntimeId = resolveActiveChatRuntimeId(adapter, runtimeId);
  const response = await adapter.request(activeRuntimeId, "get_commands");
  return { commands: normalizeChatCommands(response) };
}

function normalizeChatCommands(response: unknown): ChatCommandSummary[] {
  const rawCommands =
    response &&
    typeof response === "object" &&
    !Array.isArray(response) &&
    Array.isArray((response as { commands?: unknown }).commands)
      ? (response as { commands: unknown[] }).commands
      : Array.isArray(response)
        ? response
        : [];

  return rawCommands.flatMap((item): ChatCommandSummary[] => {
    if (typeof item === "string") {
      return [{ name: item, source: "extension", insertText: item }];
    }
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      return [];
    }
    const record = item as Record<string, unknown>;
    const rawName = firstString(record.name, record.command, record.id);
    if (rawName === undefined || isTuiOnlyCommand(rawName)) {
      return [];
    }
    const name = rawName.startsWith("/") ? rawName : `/${rawName}`;
    const description = firstString(
      record.description,
      record.summary,
      record.title,
    );
    const source = normalizeCommandSource(
      firstString(record.source, record.type, record.kind),
    );
    const insertText = firstString(record.insertText, record.text, name);
    return [
      {
        name,
        ...(description !== undefined ? { description } : {}),
        source,
        ...(insertText !== undefined ? { insertText } : {}),
      },
    ];
  });
}

function firstString(...values: unknown[]): string | undefined {
  for (const value of values) {
    if (typeof value === "string" && value.trim().length > 0) {
      return value;
    }
  }
  return undefined;
}

function normalizeCommandSource(
  source: string | undefined,
): ChatCommandSummary["source"] {
  const value = source?.toLowerCase().replace(/[\s_-]+/g, " ");
  if (value?.includes("skill")) {
    return "skill";
  }
  if (value?.includes("prompt") || value?.includes("template")) {
    return "prompt template";
  }
  return "extension";
}

function isTuiOnlyCommand(name: string): boolean {
  return ["/settings", "/hotkeys", "/help"].includes(name.trim());
}

async function setChatModel(
  store: SettingsStore,
  diagnosticsService: DiagnosticsService,
  runtimeId: string,
  provider: string,
  modelId: string,
): Promise<ChatSnapshot> {
  const adapter = await ensureChatAdapter(store, diagnosticsService);
  const activeRuntimeId = resolveActiveChatRuntimeId(adapter, runtimeId);
  return chatRuntimeConfigurationTransactions.run(activeRuntimeId, async () => {
    // Recheck inside the shared transaction, not just when IPC arrives: a
    // queued model/thinking request must not mutate a worker that began a turn
    // or was retired while an earlier configuration request was completing.
    const currentRuntimeId = resolveActiveChatRuntimeId(
      adapter,
      activeRuntimeId,
    );
    assertChatRuntimeSessionNotMutating(currentRuntimeId, "changing its model");
    await adapter.request(currentRuntimeId, "set_model", { provider, modelId });
    return getChatSnapshotForRuntime(
      adapter,
      currentRuntimeId,
      chatRuntimeModes.get(currentRuntimeId) ?? resolveChatBackendMode(),
      { skipMessages: true },
    );
  });
}

async function setChatThinking(
  store: SettingsStore,
  diagnosticsService: DiagnosticsService,
  runtimeId: string,
  level: string,
): Promise<ChatSnapshot> {
  const adapter = await ensureChatAdapter(store, diagnosticsService);
  const activeRuntimeId = resolveActiveChatRuntimeId(adapter, runtimeId);
  return chatRuntimeConfigurationTransactions.run(activeRuntimeId, async () => {
    const currentRuntimeId = resolveActiveChatRuntimeId(
      adapter,
      activeRuntimeId,
    );
    assertChatRuntimeSessionNotMutating(
      currentRuntimeId,
      "changing its thinking level",
    );
    await adapter.request(currentRuntimeId, "set_thinking_level", { level });
    return getChatSnapshotForRuntime(
      adapter,
      currentRuntimeId,
      chatRuntimeModes.get(currentRuntimeId) ?? resolveChatBackendMode(),
      { skipMessages: true },
    );
  });
}

async function listChatSessions(
  store: SettingsStore,
  project?: ProjectRef,
): Promise<ChatListSessionsResult> {
  return withChatSessionDiscovery("project", (assertActive) =>
    listChatSessionsUnderLease(store, project, assertActive),
  );
}

async function listChatSessionsUnderLease(
  store: SettingsStore,
  project: ProjectRef | undefined,
  assertActive: () => void,
  blockedCandidates?: BlockedSessionCandidateTracker,
): Promise<ChatListSessionsResult> {
  const mode = resolveChatBackendMode();
  if (mode !== "real") {
    return {
      projectCwd: process.cwd(),
      ...(project ? { projectId: project.id } : {}),
      sessions: [],
      diagnostics: [
        "Session repository scanning is only enabled in real Pi mode.",
      ],
    };
  }

  const launch = await resolveRealChatLaunchConfig(store, project);
  const sessionDir = launch.effective.config.sessionDir;
  if (sessionDir === undefined) {
    return {
      projectCwd: launch.projectCwd,
      projectId: launch.projectId,
      sessions: [],
      diagnostics: ["No Pi session directory is configured."],
    };
  }

  const scanResults = [
    await scanSessionRepository({
      sessionDir,
      projectCwd: launch.projectCwd,
      maxDepth: 4,
      maxFiles: 20_000,
      maxTotalBytes: 250 * 1024 * 1024,
      maxWallTimeMs: 15_000,
    }),
  ];
  const candidateDir = launch.effective.projectSessionDirCandidate;
  if (
    candidateDir !== undefined &&
    candidateDir !== sessionDir &&
    process.env.PI_DECK_SCAN_PROJECT_SESSION_DIR_CANDIDATE === "1"
  ) {
    scanResults.push(
      await scanSessionRepository({
        sessionDir: candidateDir,
        projectCwd: launch.projectCwd,
        maxDepth: 3,
        maxFiles: 5_000,
        maxTotalBytes: 100 * 1024 * 1024,
        maxWallTimeMs: 5_000,
      }),
    );
  }

  assertActive();
  const diagnostics = scanResults.flatMap((result) => result.diagnostics);
  const sessionsByFile = new Map<
    string,
    ChatListSessionsResult["sessions"][number]
  >();
  for (const result of scanResults) {
    for (const session of result.sessions) {
      if (await ensureForkCleanupJournal().blocks(session.sessionFile)) {
        await recordBlockedSessionCandidate(
          blockedCandidates,
          session.sessionFile,
        );
        diagnostics.push("Fork cleanup blocks project session discovery.");
        continue;
      }
      sessionsByFile.set(session.sessionFile, session);
    }
  }
  assertActive();
  await mergeProjectSessionRefs(
    launch.projectId,
    launch.projectCwd,
    sessionsByFile,
    diagnostics,
    assertActive,
    blockedCandidates,
  );
  const sessions = [...sessionsByFile.values()].sort(
    (a, b) => b.updatedAtMs - a.updatedAtMs,
  );
  if (candidateDir !== undefined && candidateDir !== sessionDir) {
    diagnostics.push(
      process.env.PI_DECK_SCAN_PROJECT_SESSION_DIR_CANDIDATE === "1"
        ? `Scanned opted-in project sessionDir candidate: ${candidateDir}`
        : `Project sessionDir candidate not scanned without opt-in: ${candidateDir}`,
    );
  }

  return {
    projectCwd: launch.projectCwd,
    projectId: launch.projectId,
    sessionDir,
    sessions: sessions.map((session) => {
      const attachedRuntimeId = chatSessionFileLocks.get(session.sessionFile);
      return attachedRuntimeId ? { ...session, attachedRuntimeId } : session;
    }),
    diagnostics,
  };
}

async function listWorkspaceChatSessions(
  settings: SettingsStore,
  workspaceId: string,
  options: {
    discoverLegacySessions?: boolean;
    includeArchived?: boolean;
  } = {},
): Promise<ChatListSessionsResult> {
  return withChatSessionDiscovery("workspace", (assertActive) =>
    listWorkspaceChatSessionsUnderLease(
      settings,
      workspaceId,
      options,
      assertActive,
    ),
  );
}

async function listWorkspaceChatSessionsUnderLease(
  settings: SettingsStore,
  workspaceId: string,
  options: {
    discoverLegacySessions?: boolean;
    includeArchived?: boolean;
  },
  assertActive: () => void,
  blockedCandidates?: BlockedSessionCandidateTracker,
): Promise<ChatListSessionsResult> {
  const storedWorkspace =
    await ensureWorkspaceStore().getWorkspace(workspaceId);
  if (storedWorkspace === undefined) {
    throw new Error(`Unknown workspace: ${workspaceId}`);
  }
  if (
    storedWorkspace.archivedAtMs !== undefined &&
    options.includeArchived !== true
  ) {
    throw new Error(`Workspace is archived: ${workspaceId}`);
  }
  const workspace = storedWorkspace;
  const sessionListOptions =
    options.includeArchived === undefined
      ? {}
      : { includeArchived: options.includeArchived };
  const diagnostics: string[] = [];
  let recoverySessionDirResolved = false;
  let recoverySessionDir: string | undefined;
  const resolveRecoverySessionDir = async (): Promise<string | undefined> => {
    if (!recoverySessionDirResolved) {
      recoverySessionDir = await resolveWorkspaceSessionDir(
        settings,
        workspace,
        diagnostics,
        "recovery",
      );
      recoverySessionDirResolved = true;
    }
    return recoverySessionDir;
  };
  await recoverMissingWorkspaceSessionRefs({
    store: ensureWorkspaceStore(),
    workspace,
    includeArchived: options.includeArchived === true,
    sessionDir: resolveRecoverySessionDir,
    diagnostics,
    assertActive,
    isSessionBlocked: (sessionFile) =>
      ensureForkCleanupJournal().blocks(sessionFile),
  });
  let refs = await ensureWorkspaceStore().getCachedSessionSummaries(
    workspace.id,
    sessionListOptions,
  );
  refs = await filterForkCleanupBlockedSessions(
    refs,
    diagnostics,
    "workspace cache",
    blockedCandidates,
  );
  assertActive();
  // Compatibility migration: existing directory-backed projects historically
  // discovered sessions by cwd instead of persisting explicit membership. Keep
  // migrated workspaces in sync with newly discovered files, but never reclaim
  // a session that the user explicitly moved to another workspace.
  if (
    workspace.archivedAtMs === undefined &&
    workspace.legacyProjectId !== undefined &&
    options.discoverLegacySessions !== false
  ) {
    try {
      const project = await ensureProjectStore().resolveAuthorizedProject(
        workspace.legacyProjectId,
      );
      const legacy = await listChatSessionsUnderLease(
        settings,
        project,
        assertActive,
      );
      diagnostics.push(...legacy.diagnostics);
      const attachableLegacySessions = [];
      for (const legacySession of legacy.sessions) {
        if (
          await ensureForkCleanupJournal().blocks(legacySession.sessionFile)
        ) {
          diagnostics.push("Fork cleanup blocks legacy session discovery.");
        } else {
          attachableLegacySessions.push(legacySession);
        }
      }
      assertActive();
      if (attachableLegacySessions.length > 0) {
        // The store applies discovery atomically: refresh current membership,
        // claim only unassigned files, preserve legacy-removal exclusions, and
        // never transfer a ref already owned by another workspace.
        assertActive();
        await ensureWorkspaceStore().upsertSessionRefs(
          workspace.id,
          attachableLegacySessions,
        );
        assertActive();
        refs = await filterForkCleanupBlockedSessions(
          await ensureWorkspaceStore().getCachedSessionSummaries(
            workspace.id,
            sessionListOptions,
          ),
          diagnostics,
          "workspace cache",
        );
      }
    } catch (error) {
      // Reset/shutdown cancellation must abort the whole transaction. Treating
      // it as a recoverable scan error would allow later cache writes.
      assertActive();
      diagnostics.push(
        `Legacy working-folder session discovery failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
  refs = await refreshWorkspaceSessionSummaries(
    settings,
    workspace,
    refs,
    options.includeArchived === true,
    diagnostics,
    assertActive,
    recoverySessionDirResolved ? recoverySessionDir : undefined,
  );
  const sessions: ChatListSessionsResult["sessions"] = [];
  for (const ref of refs) {
    assertActive();
    const canonical = await safeRealpath(ref.sessionFile);
    if (canonical === undefined) {
      assertActive();
      await ensureWorkspaceStore().markSessionMissing(
        workspace.id,
        ref.sessionFile,
      );
      diagnostics.push(
        `Workspace session ref is missing or unreadable and was hidden: ${ref.sessionFile}`,
      );
      continue;
    }
    const attachedRuntimeId = chatSessionFileLocks.get(canonical);
    sessions.push({
      ...ref,
      id: canonical,
      sessionFile: canonical,
      ...(attachedRuntimeId ? { attachedRuntimeId } : {}),
    });
  }
  assertActive();
  await recoverWorkspaceSessionUsage(
    workspace.id,
    sessions.map((session) => session.sessionFile),
    diagnostics,
  );
  await recordWorkspaceForkCleanupTargetCandidates(
    blockedCandidates,
    workspace.id,
  );
  assertActive();
  const defaultProject = workspace.defaultProjectId
    ? await ensureProjectStore()
        .resolveAuthorizedProject(workspace.defaultProjectId)
        .catch(() => undefined)
    : undefined;
  return {
    projectCwd:
      defaultProject?.canonicalPath ?? sessions[0]?.cwd ?? process.cwd(),
    workspaceId: workspace.id,
    ...(defaultProject ? { projectId: defaultProject.id } : {}),
    sessions: sessions.sort(
      (left, right) => right.updatedAtMs - left.updatedAtMs,
    ),
    diagnostics,
  };
}

async function resolveWorkspaceSessionDir(
  settings: SettingsStore,
  workspace: WorkspaceRecord,
  diagnostics: string[],
  purpose: string,
): Promise<string | undefined> {
  if (resolveChatBackendMode() !== "real") {
    return undefined;
  }
  try {
    const project =
      workspace.archivedAtMs === undefined
        ? await resolveWorkspaceRepositoryProject(workspace.id)
        : workspace.defaultProjectId === undefined
          ? await resolveManagedRuntimeProject()
          : await ensureProjectStore()
              .resolveAuthorizedProject(workspace.defaultProjectId)
              .catch(() => resolveManagedRuntimeProject());
    const launch = await resolveRealChatLaunchConfig(settings, project);
    return launch.effective.config.sessionDir;
  } catch (error) {
    diagnostics.push(
      `Workspace session ${purpose} unavailable: ${error instanceof Error ? error.message : String(error)}`,
    );
    return undefined;
  }
}

/**
 * Refresh metadata for explicit workspace members without scanning every Pi
 * session. The cache is populated when a runtime is first created, so a
 * process exit or crash can leave a filename-like title behind even though
 * the JSONL already contains the user's first prompt.
 */
async function refreshWorkspaceSessionSummaries(
  settings: SettingsStore,
  workspace: WorkspaceRecord,
  refs: ChatSessionSummary[],
  includeArchived: boolean,
  diagnostics: string[],
  assertActive: () => void,
  resolvedSessionDir?: string,
): Promise<ChatSessionSummary[]> {
  if (refs.length === 0 || resolveChatBackendMode() !== "real") {
    return refs;
  }

  const sessionDir =
    resolvedSessionDir ??
    (await resolveWorkspaceSessionDir(
      settings,
      workspace,
      diagnostics,
      "metadata refresh",
    ));
  if (sessionDir === undefined) {
    return refs;
  }

  const refreshed: ChatSessionSummary[] = [];
  const refreshBatchSize = 8;
  for (let index = 0; index < refs.length; index += refreshBatchSize) {
    const batch = refs.slice(index, index + refreshBatchSize);
    const results = await Promise.all(
      batch.map((ref) =>
        readPiSessionSummary({ sessionFile: ref.sessionFile, sessionDir }),
      ),
    );
    for (const result of results) {
      diagnostics.push(...result.diagnostics);
      if (result.summary !== undefined) {
        refreshed.push(result.summary);
      }
    }
  }
  if (refreshed.length === 0) {
    return refs;
  }

  try {
    assertActive();
    const attachable = await filterForkCleanupBlockedSessions(
      refreshed,
      diagnostics,
      "workspace metadata refresh",
    );
    assertActive();
    if (attachable.length === 0) return refs;
    await ensureWorkspaceStore().upsertSessionRefs(workspace.id, attachable, {
      ...(workspace.archivedAtMs !== undefined ? { allowArchived: true } : {}),
    });
    assertActive();
    return filterForkCleanupBlockedSessions(
      await ensureWorkspaceStore().getCachedSessionSummaries(workspace.id, {
        includeArchived,
      }),
      diagnostics,
      "workspace cache",
    );
  } catch (error) {
    assertActive();
    diagnostics.push(
      `Workspace session metadata refresh could not be saved: ${error instanceof Error ? error.message : String(error)}`,
    );
    return refs;
  }
}

async function recordBlockedSessionCandidate(
  tracker: BlockedSessionCandidateTracker | undefined,
  sessionFile: string,
): Promise<void> {
  if (tracker === undefined) return;
  tracker.record(
    (await safeRealpath(sessionFile)) ??
      (await canonicalSessionPathForMissingFile(sessionFile)),
  );
}

/**
 * Restart recovery removes stale target membership, so workspace delete-all
 * cannot learn that protected target from its ordinary ref-only discovery.
 * Journal target inventory contributes only an unavailable count; it never
 * enters the mutable session list or authorizes a delete. Recheck after
 * canonicalization because durable cleanup may complete across that await.
 */
async function recordWorkspaceForkCleanupTargetCandidates(
  tracker: BlockedSessionCandidateTracker | undefined,
  workspaceId: string,
): Promise<void> {
  if (tracker === undefined) return;
  const journal = ensureForkCleanupJournal();
  const targetSessionFiles =
    await journal.blockedTargetSessionFilesForWorkspace(workspaceId);
  for (const sessionFile of targetSessionFiles) {
    const canonical =
      (await safeRealpath(sessionFile)) ??
      (await canonicalSessionPathForMissingFile(sessionFile));
    if (await journal.blocks(sessionFile)) {
      tracker.record(canonical);
    }
  }
}

async function filterForkCleanupBlockedSessions<
  T extends { sessionFile: string },
>(
  sessions: readonly T[],
  diagnostics: string[],
  context: string,
  blockedCandidates?: BlockedSessionCandidateTracker,
): Promise<T[]> {
  const { attachable, blocked } = await filterBlockedSessionCandidates(
    sessions,
    (sessionFile) => ensureForkCleanupJournal().blocks(sessionFile),
  );
  for (const session of blocked) {
    await recordBlockedSessionCandidate(blockedCandidates, session.sessionFile);
    diagnostics.push(`Fork cleanup blocks ${context}.`);
  }
  return attachable;
}

async function recoverWorkspaceSessionUsage(
  workspaceId: string,
  sessionFiles: readonly string[],
  diagnostics: string[],
): Promise<void> {
  if (resolveChatBackendMode() !== "real" || sessionFiles.length === 0) return;
  const usageStore = ensureWorkspaceUsageStore();
  const recoveryBatchSize = 2;
  for (let index = 0; index < sessionFiles.length; index += recoveryBatchSize) {
    const results = await Promise.all(
      sessionFiles.slice(index, index + recoveryBatchSize).map((sessionFile) =>
        usageStore.refreshSessionFileUsage({
          workspaceId,
          sessionFile,
          source: "session",
        }),
      ),
    );
    for (const result of results) {
      diagnostics.push(...result.diagnostics);
    }
  }
}

async function getWorkspaceUsage(
  workspaceId: string,
): Promise<z.infer<typeof workspaceUsageResultSchema>> {
  const refs = await ensureWorkspaceStore().getSessionRefs(workspaceId);
  const sessionFiles = refs
    .filter((ref) => ref.missingSinceMs === undefined)
    .map((ref) => ref.sessionFile);
  const usage = await ensureWorkspaceUsageStore().getWorkspaceUsage({
    workspaceId,
    sessionFiles,
  });
  return { workspaceId, usage, diagnostics: [] };
}

async function recordSessionUsageForDeletion(
  workspaceId: string,
  sessionFile: string,
): Promise<void> {
  const usageStore = ensureWorkspaceUsageStore();
  const result = await usageStore.refreshSessionFileUsage({
    workspaceId,
    sessionFile,
    source: "session",
  });
  if (result.diagnostics.length > 0) {
    for (const diagnostic of result.diagnostics) {
      diagnostics?.recordError(diagnostic);
    }
  }
  await usageStore.freezeSessionUsage({
    workspaceId,
    sessionFile,
  });
}

async function projectForWorkspaceSession(
  workspaceId: string,
  sessionFile: string,
): Promise<ProjectRef> {
  return projectForWorkspaceChatSession(
    chatSessionAccessPorts(),
    workspaceId,
    sessionFile,
  );
}

async function mergeProjectSessionRefs(
  projectId: string,
  projectCwd: string,
  sessionsByFile: Map<string, ChatListSessionsResult["sessions"][number]>,
  diagnostics: string[],
  assertActive: () => void,
  blockedCandidates?: BlockedSessionCandidateTracker,
): Promise<void> {
  const store = projectStore;
  if (store === undefined) {
    return;
  }

  const refs = await store.getSessionRefs(projectId);
  const missingSessionFiles: string[] = [];
  for (const ref of refs) {
    if (await ensureForkCleanupJournal().blocks(ref.sessionFile)) {
      sessionsByFile.delete(ref.sessionFile);
      await recordBlockedSessionCandidate(blockedCandidates, ref.sessionFile);
      diagnostics.push("Fork cleanup blocks cached project session.");
      continue;
    }
    if (sessionsByFile.has(ref.sessionFile)) {
      continue;
    }
    const canonical = await safeRealpath(ref.sessionFile);
    if (canonical === undefined) {
      missingSessionFiles.push(ref.sessionFile);
      diagnostics.push(
        `Project session ref is missing or unreadable and was hidden: ${ref.sessionFile}`,
      );
      continue;
    }
    sessionsByFile.set(canonical, {
      id: canonical,
      sessionFile: canonical,
      ...(ref.sessionId ? { sessionId: ref.sessionId } : {}),
      ...(ref.cwd ? { cwd: ref.cwd } : { cwd: projectCwd }),
      title: ref.title ?? path.basename(canonical, ".jsonl"),
      updatedAtMs: ref.lastKnownUpdatedAtMs ?? ref.lastSeenAtMs,
      ...(ref.createdAtMs ? { createdAtMs: ref.createdAtMs } : {}),
      ...(ref.completedAtMs !== undefined
        ? { completedAtMs: ref.completedAtMs }
        : {}),
      messageCount: ref.messageCount ?? 0,
      ...(ref.preview ? { preview: ref.preview } : {}),
    });
  }

  assertActive();
  await store.upsertSessionRefs(projectId, [...sessionsByFile.values()], {
    missingSessionFiles,
  });
}

async function deleteChatSession(
  store: SettingsStore,
  diagnosticsService: DiagnosticsService,
  sessionFile: string,
  project?: ProjectRef,
  workspaceId?: string,
  requireIdleAttached = false,
): Promise<ChatDeleteSessionResult> {
  const mode = resolveChatBackendMode();
  if (mode !== "real") {
    throw new Error(
      "Deleting saved sessions is only available in real Pi mode.",
    );
  }

  const launch = await resolveRealChatLaunchConfig(store, project);
  const sessionDir = launch.effective.config.sessionDir;
  if (sessionDir === undefined) {
    throw new Error("No Pi session directory is configured.");
  }
  const validation = isManagedRuntimeProject(project)
    ? await validatePiSessionFile({ sessionFile, sessionDir })
    : await validatePiSession({
        sessionFile,
        sessionDir,
        projectCwd: launch.projectCwd,
      });
  if (!validation.ok) {
    throw new Error(
      `Session is not eligible for deletion: ${validation.reason}.`,
    );
  }
  const canonicalSessionFile = validation.sessionFile;
  await assertForkCleanupTargetAvailable(canonicalSessionFile, "deleted");

  return withChatSessionMutation(
    canonicalSessionFile,
    "Finish the attached or resuming session before deleting it.",
    async () => {
      assertSessionFileNotWorkflowOwned(
        canonicalSessionFile,
        "deleting this session",
      );
      const lockedRuntimeId = chatSessionFileLocks.get(canonicalSessionFile);
      if (lockedRuntimeId !== undefined) {
        assertRuntimeNotWorkflowOwned(lockedRuntimeId, "deleting this session");
        // Recheck within the mutation reservation only for bulk deletion. A
        // direct single-delete confirmation intentionally discloses and may
        // stop active work; bulk skips it instead.
        if (
          requireIdleAttached &&
          (await chatSessionIsBusyForBulkDeletion(canonicalSessionFile, {
            allowCurrentReservation: true,
          }))
        ) {
          throw new Error(
            "Finish the attached or resuming session before deleting it.",
          );
        }
        // Closing must precede removal so Pi cannot keep writing the session
        // while it is moved. Keep the composer's generation alive until file
        // removal commits.
        await closeRuntimeForDeletedSession(lockedRuntimeId, true);
      }

      const deletionWorkspaceId =
        workspaceId ??
        (await workspaceStore?.getSessionOwner(canonicalSessionFile))
          ?.workspaceId;
      if (deletionWorkspaceId !== undefined) {
        await recordSessionUsageForDeletion(
          deletionWorkspaceId,
          canonicalSessionFile,
        );
      }
      await removePersistedPiSessionFile(
        launch.projectId,
        canonicalSessionFile,
        diagnosticsService,
        deletionWorkspaceId,
      );
      if (lockedRuntimeId !== undefined) {
        attachmentPreservingRuntimeClosures.delete(lockedRuntimeId);
        attachmentSelections.releaseSession(lockedRuntimeId);
      }
      return { deleted: true, sessionFile: canonicalSessionFile };
    },
    { allowAttached: true },
  );
}

async function closeRuntimeForDeletedSession(
  runtimeId: string,
  preserveAttachments = false,
): Promise<void> {
  const adapter = chatAdapter;
  if (adapter === undefined) {
    forgetChatRuntime(runtimeId, {
      preserveAttachments,
      shutdownConfirmed: true,
    });
    return;
  }
  await closeAttachedChatRuntime(adapter, runtimeId, { preserveAttachments });
}

async function deleteAllChatSessions(
  store: SettingsStore,
  diagnosticsService: DiagnosticsService,
  project?: ProjectRef,
): Promise<ChatDeleteAllSessionsResult> {
  const blockedCandidates = new BlockedSessionCandidateTracker();
  const listed = await withChatSessionDiscovery("project", (assertActive) =>
    listChatSessionsUnderLease(store, project, assertActive, blockedCandidates),
  );
  if (listed.sessions.length === 0) {
    return {
      deleted: true,
      deletedCount: 0,
      skippedCount: blockedCandidates.count,
      deletedSessionFiles: [],
    };
  }
  const launch = await resolveRealChatLaunchConfig(store, project);
  const sessionDir = launch.effective.config.sessionDir;
  const deletedSessionFiles: string[] = [];
  let deletedCount = 0;
  let skippedCount = blockedCandidates.count;

  for (const session of listed.sessions) {
    try {
      if (sessionDir === undefined) {
        skippedCount += 1;
        continue;
      }
      const validation = await validatePiSession({
        sessionFile: session.sessionFile,
        sessionDir,
        projectCwd: launch.projectCwd,
      });
      if (!validation.ok) {
        skippedCount += 1;
        continue;
      }
      const canonicalSessionFile = validation.sessionFile;
      await assertForkCleanupTargetAvailable(canonicalSessionFile, "deleted");
      if (await chatSessionIsBusyForBulkDeletion(canonicalSessionFile)) {
        skippedCount += 1;
        continue;
      }
      const result = await deleteChatSession(
        store,
        diagnosticsService,
        canonicalSessionFile,
        project,
        undefined,
        true,
      );
      deletedSessionFiles.push(result.sessionFile);
      deletedCount += 1;
    } catch (error) {
      // A single unexpected validation/I/O failure must not hide the prefix
      // already removed. Return its exact completed subset so the renderer
      // releases only those owners and retains every skipped draft.
      skippedCount += 1;
      diagnosticsService.recordError(
        `Failed to delete saved Pi session ${session.sessionFile}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  return { deleted: true, deletedCount, skippedCount, deletedSessionFiles };
}

async function deleteAllWorkspaceChatSessions(
  store: SettingsStore,
  diagnosticsService: DiagnosticsService,
  workspaceId: string,
): Promise<ChatDeleteAllSessionsResult> {
  // Destructive operations must use explicit membership only. A refresh may
  // discover legacy sessions, but delete-all must never adopt new files as a
  // side effect immediately before deleting them.
  const blockedCandidates = new BlockedSessionCandidateTracker();
  const listed = await withChatSessionDiscovery("workspace", (assertActive) =>
    listWorkspaceChatSessionsUnderLease(
      store,
      workspaceId,
      { discoverLegacySessions: false },
      assertActive,
      blockedCandidates,
    ),
  );
  const deletedSessionFiles: string[] = [];
  let skippedCount = blockedCandidates.count;
  for (const session of listed.sessions) {
    if (await chatSessionIsBusyForBulkDeletion(session.sessionFile)) {
      skippedCount += 1;
      continue;
    }
    try {
      const project = await projectForWorkspaceSession(
        workspaceId,
        session.sessionFile,
      );
      const result = await deleteChatSession(
        store,
        diagnosticsService,
        session.sessionFile,
        project,
        workspaceId,
        true,
      );
      deletedSessionFiles.push(result.sessionFile);
    } catch (error) {
      skippedCount += 1;
      diagnosticsService.recordError(
        `Failed to delete workspace session ${session.sessionFile}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
  return {
    deleted: true,
    deletedCount: deletedSessionFiles.length,
    skippedCount,
    deletedSessionFiles,
  };
}

async function removePersistedPiSessionFile(
  projectId: string,
  sessionFile: string,
  diagnosticsService: DiagnosticsService,
  workspaceId?: string,
): Promise<void> {
  try {
    await trashOrRemoveFile(sessionFile);
  } catch (error) {
    // Some platform trash APIs can report an error after moving the file. Do
    // not make the renderer retain a dead row/owner in that case, but never
    // infer removal from a permission or other unreadable-path failure.
    if (!(await isSessionFileMissing(sessionFile))) {
      throw error;
    }
    diagnosticsService.recordError(
      `Pi session file ${sessionFile} was removed despite a trash error: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  chatSessionFileLocks.delete(sessionFile);
  try {
    await Promise.all([
      multitaskStateStore?.delete(sessionFile),
      taskSessionStateStore?.delete(sessionFile),
    ]);
  } catch (error) {
    diagnosticsService.recordError(
      `Failed to remove multitask state for deleted Pi session ${sessionFile}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  // A detached saved-row composer uses the canonical session file as its
  // owner. Revoke it only after removal is confirmed; failed validation and
  // per-file bulk failures leave that owner intact for retry.
  attachmentSelections.releaseSession(sessionFile);
  if (projectId !== managedRuntimeProjectId) {
    try {
      await projectStore?.removeSessionRef(projectId, sessionFile);
    } catch (error) {
      // Disk deletion is already final. The next list scan removes a stale cache
      // ref, so record this persistence failure without falsely reporting that
      // the session is still available to the renderer.
      diagnosticsService.recordError(
        `Failed to remove deleted Pi session cache ref ${sessionFile}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
  if (workspaceId !== undefined) {
    try {
      await workspaceStore?.removeSession(workspaceId, sessionFile);
    } catch (error) {
      diagnosticsService.recordError(
        `Failed to remove deleted workspace session ref ${sessionFile}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
}

async function isSessionFileMissing(sessionFile: string): Promise<boolean> {
  try {
    await fs.lstat(sessionFile);
    return false;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT";
  }
}

async function crashForkAtTestPhase(
  phase:
    | "before-spawn"
    | "after-spawn-before-child-record"
    | "after-target-discovery",
): Promise<void> {
  if (process.env.PI_DECK_TEST_CRASH_FORK_PHASE !== phase) return;
  const signalFile = process.env.PI_DECK_TEST_CRASH_FORK_SIGNAL_FILE;
  if (signalFile !== undefined) {
    await fs.mkdir(path.dirname(signalFile), { recursive: true });
    await fs.writeFile(signalFile, `${phase}\n`);
  }
  // This is deliberately opt-in and exists only for deterministic
  // crash/restart coverage of the durable fork journal phases.
  process.exit(86);
}

async function trashOrRemoveFile(filePath: string): Promise<void> {
  const forcedFailurePath = process.env.PI_DECK_TEST_FAIL_SESSION_DELETE_PATH;
  if (
    forcedFailurePath !== undefined &&
    path.resolve(forcedFailurePath) === path.resolve(filePath)
  ) {
    throw new Error("Forced session deletion failure for lifecycle testing.");
  }
  try {
    await shell.trashItem(filePath);
  } catch {
    await fs.rm(filePath, { force: true });
  }
}

async function forkChatSession(
  store: SettingsStore,
  diagnosticsService: DiagnosticsService,
  sessionFile: string,
  workspaceId: string,
): Promise<ChatSnapshot> {
  // Capture before any authorization/configuration await. Reset/quit can then
  // invalidate a request that was submitted first but had not yet queued its
  // attachment lease.
  const attachmentGeneration = chatSessionAttachmentGeneration;
  const lifecycleOperation = beginChatLifecycleOperation();
  if (resolveChatBackendMode() !== "real") {
    finishChatLifecycleOperation(lifecycleOperation);
    throw new Error("Session fork is only available in real Pi mode.");
  }

  // Reserve synchronously, before authorization/configuration awaits. Cover
  // both a renderer spelling and its local canonical target: runtime maps use
  // the latter, while validation deliberately accepts only a real Pi path.
  const requestedSourceSessionFile = path.resolve(sessionFile);
  const initialCanonicalSourceSessionFile =
    canonicalSessionPathSync(sessionFile);
  const sourceReservationKeys = new Set([
    requestedSourceSessionFile,
    initialCanonicalSourceSessionFile,
  ]);
  if (
    [...sourceReservationKeys].some(
      (file) =>
        chatSessionMutationReservations.has(file) ||
        chatSessionResumePromises.has(file),
    )
  ) {
    finishChatLifecycleOperation(lifecycleOperation);
    throw new Error("Finish the active or changing session before forking it.");
  }
  for (const file of sourceReservationKeys) {
    chatSessionMutationReservations.add(file);
  }
  let sessionAttachmentLease: ChatSessionAttachmentLease | undefined;
  try {
    const project = await projectForWorkspaceSession(workspaceId, sessionFile);
    assertChatSessionAttachmentActive(attachmentGeneration);
    const launch = await resolveRealChatLaunchConfig(store, project);
    assertChatSessionAttachmentActive(attachmentGeneration);
    const sessionDir = launch.effective.config.sessionDir;
    if (sessionDir === undefined) {
      throw new Error("No Pi session directory is configured.");
    }
    const validation = isManagedRuntimeProject(project)
      ? await validatePiSessionFile({ sessionFile, sessionDir })
      : await validatePiSession({
          sessionFile,
          sessionDir,
          projectCwd: launch.projectCwd,
        });
    assertChatSessionAttachmentActive(attachmentGeneration);
    if (!validation.ok) {
      throw new Error(
        `Session is not eligible for fork: ${validation.reason}.`,
      );
    }
    assertChatSessionAttachmentActive(attachmentGeneration);
    const canonicalSourceSessionFile = validation.sessionFile;
    // Do this before entering the attachment gate or allocating a worker. A
    // target left by failed compensation is not a safe source for another fork.
    await assertForkCleanupTargetAvailable(
      canonicalSourceSessionFile,
      "forked",
    );
    // Every revalidation of the child must retain the same project rule as
    // initial preflight, not merely prove repository containment.
    const validateForkTarget = (candidate: string) =>
      isManagedRuntimeProject(project)
        ? validatePiSessionFile({ sessionFile: candidate, sessionDir })
        : validatePiSession({
            sessionFile: candidate,
            sessionDir,
            projectCwd: launch.projectCwd,
          });
    // A parent runtime is keyed by the validator's canonical path. Add that
    // key before any more awaits even if the initial spelling traversed an
    // alias, and retain every key until the native fork worker is done.
    if (
      !sourceReservationKeys.has(canonicalSourceSessionFile) &&
      chatSessionMutationReservations.has(canonicalSourceSessionFile)
    ) {
      throw new Error(
        "Finish the active or changing session before forking it.",
      );
    }
    sourceReservationKeys.add(canonicalSourceSessionFile);
    chatSessionMutationReservations.add(canonicalSourceSessionFile);

    return await withChatWorkspaceCreation(workspaceId, () =>
      withChatSessionMutation(
        canonicalSourceSessionFile,
        "Finish the active or changing session before forking it.",
        async () => {
          await assertChatResumeWorkspaceOwnership(
            ensureWorkspaceStore(),
            workspaceId,
            canonicalSourceSessionFile,
          );
          assertChatSessionAttachmentActive(attachmentGeneration);
          assertSessionFileNotWorkflowOwned(
            canonicalSourceSessionFile,
            "forking this session",
          );
          const adapter = await ensureChatAdapter(store, diagnosticsService);
          assertChatSessionAttachmentActive(attachmentGeneration);
          const sourceRuntimeId = chatSessionFileLocks.get(
            canonicalSourceSessionFile,
          );
          let sourceSessionId: string | undefined;
          if (sourceRuntimeId !== undefined) {
            const sourceStatus = await getChatRuntimeStatus(sourceRuntimeId);
            assertChatSessionAttachmentActive(attachmentGeneration);
            if (sourceStatus.state.isAgentActive) {
              throw new Error("Finish the active session before forking it.");
            }
            if (pendingExtensionUiRequests.has(sourceRuntimeId)) {
              throw new Error(
                "Respond to the pending extension request before forking this session.",
              );
            }
            if (
              legacyNonterminalTaskCount(sourceRuntimeId) > 0 ||
              taskSessionSynthesisTails.has(sourceRuntimeId)
            ) {
              throw new Error(
                "Finish queued task work before forking this session.",
              );
            }
            sourceSessionId = sourceStatus.state.sessionId;
          }
          // The validated Pi header is the durable source identity. Runtime
          // state is only a freshness check and must agree when it provides an
          // ID, otherwise a stale worker could bypass target-ID validation.
          const durableSourceSessionId = (
            await readPiSessionSummary({
              sessionFile: canonicalSourceSessionFile,
              sessionDir,
            })
          ).summary?.sessionId;
          assertChatSessionAttachmentActive(attachmentGeneration);
          if (
            durableSourceSessionId === undefined ||
            durableSourceSessionId.length === 0
          ) {
            throw new Error(
              "The source Pi session does not expose a durable identity and cannot be forked safely.",
            );
          }
          if (
            sourceSessionId !== undefined &&
            sourceSessionId !== durableSourceSessionId
          ) {
            throw new Error(
              "The attached Pi runtime does not match the persisted source session identity.",
            );
          }
          sourceSessionId = durableSourceSessionId;
          // Registration is globally exclusive from target inventory through
          // durable claim and runtime lock publication. Discovery and resume
          // paths use the same gate before attaching a session.
          sessionAttachmentLease =
            await enterChatSessionAttachment(attachmentGeneration);
          assertChatSessionAttachmentActive(attachmentGeneration);
          // Native Pi chooses the target filename. Record the complete
          // pre-fork inventory so a faulty worker cannot return an unowned,
          // pre-existing JSONL as though it had just created it.
          const preForkSessionFiles =
            await capturePiSessionFileInventory(sessionDir);
          assertChatSessionAttachmentActive(attachmentGeneration);

          // This write is the native-fork point of no return: a parent crash
          // before Pi names its child must still block every source mutation.
          const cleanupJournal = ensureForkCleanupJournal();
          const forkTransactionId = randomUUID();
          const forkReservationCreatedAtMs = Date.now();
          const canonicalSessionDir = await fs.realpath(sessionDir);
          await cleanupJournal.reserveSource({
            sourceSessionFile: canonicalSourceSessionFile,
            transactionId: forkTransactionId,
            sessionDir: canonicalSessionDir,
            createdAtMs: forkReservationCreatedAtMs,
            workspaceId,
            ...(project.id !== managedRuntimeProjectId
              ? { projectId: project.id }
              : {}),
          });
          let spawnAttempted = false;
          let spawnedRuntimeId: string | undefined;
          let workerSpec: ChatWorkerSpec;
          try {
            await crashForkAtTestPhase("before-spawn");
            workerSpec = await spawnChatAttachmentWorker(
              lifecycleOperation,
              adapter,
              () =>
                createRealForkWorker(
                  adapter,
                  store,
                  getChatWorkerCapacity(),
                  canonicalSourceSessionFile,
                  project,
                  workspaceId,
                  async () => {
                    spawnAttempted = true;
                  },
                ),
              async (spawned) => {
                spawnedRuntimeId = spawned.worker.runtimeId;
                // A crash in this deliberate gap has no durable PID and must
                // stay source-blocked. Otherwise persist child identity before
                // lifecycle cancellation can close this worker.
                await crashForkAtTestPhase("after-spawn-before-child-record");
                await cleanupJournal.recordSpawnedSource({
                  sourceSessionFile: canonicalSourceSessionFile,
                  transactionId: forkTransactionId,
                  childRuntimeId: spawnedRuntimeId,
                  ...(spawned.worker.pid !== undefined
                    ? { childPid: spawned.worker.pid }
                    : {}),
                });
              },
            );
          } catch (error) {
            // Capacity/configuration rejection before createWorker is proven
            // pre-spawn and can release this transaction. Any attempted spawn
            // remains durable because its child identity may be unknowable.
            if (!spawnAttempted) {
              await cleanupJournal
                .releaseUnspawnedSource(
                  canonicalSourceSessionFile,
                  forkTransactionId,
                )
                .catch((releaseError) => {
                  diagnosticsService.recordError(
                    `Failed to release unspawned fork reservation ${forkTransactionId}: ${releaseError instanceof Error ? releaseError.message : String(releaseError)}`,
                  );
                });
            } else if (spawnedRuntimeId !== undefined) {
              retainFailedForkReservations(
                spawnedRuntimeId,
                canonicalSourceSessionFile,
                forkTransactionId,
              );
            }
            throw error;
          }
          const runtimeId = workerSpec.worker.runtimeId;
          let forkSessionFile: string | undefined;
          let durableForkTargetSessionId: string | undefined;
          let forkTargetDiscovered = false;
          let forkTargetReserved = false;
          let forkTargetPromoted = false;
          try {
            // Read and validate state before the normal snapshot path can
            // register its session lock. A fork worker is untrusted at this
            // boundary: it must name a new valid, currently-unlocked target.
            assertChatSessionAttachmentActive(attachmentGeneration);
            await cleanupJournal.recordTargetDiscovery({
              sourceSessionFile: canonicalSourceSessionFile,
              transactionId: forkTransactionId,
            });
            const forkState = await adapter.getState(runtimeId);
            assertChatSessionAttachmentActive(attachmentGeneration);
            const preflightSessionFile = forkState.sessionFile;
            const preflightSessionId = forkState.sessionId;
            if (
              typeof preflightSessionFile !== "string" ||
              typeof preflightSessionId !== "string" ||
              preflightSessionId.length === 0
            ) {
              throw new Error(
                "This Pi version did not report a canonical fork session identity. Update Pi and try again.",
              );
            }
            const targetValidation =
              await validateForkTarget(preflightSessionFile);
            assertChatSessionAttachmentActive(attachmentGeneration);
            if (!targetValidation.ok) {
              throw new Error(
                `Pi fork returned an ineligible target session: ${targetValidation.reason}.`,
              );
            }
            forkSessionFile = targetValidation.sessionFile;
            await assertForkCleanupTargetAvailable(forkSessionFile, "attached");
            if (forkSessionFile === canonicalSourceSessionFile) {
              throw new Error("Pi fork reused the source session file.");
            }
            if (preForkSessionFiles.has(forkSessionFile)) {
              throw new Error(
                "Pi fork returned a target session that existed before the fork began.",
              );
            }
            // Native Pi v3 records the exact fork source in the first JSONL
            // header. Canonicalize it in the repository boundary and require
            // it to name this source before claiming the fresh target.
            if (targetValidation.parentSession !== canonicalSourceSessionFile) {
              throw new Error(
                "Pi fork target does not identify the requested source session.",
              );
            }
            const durableTargetSummary = (
              await readPiSessionSummary({
                sessionFile: forkSessionFile,
                sessionDir,
              })
            ).summary;
            const durableTargetSessionId = durableTargetSummary?.sessionId;
            assertChatSessionAttachmentActive(attachmentGeneration);
            if (
              durableTargetSessionId === undefined ||
              durableTargetSessionId.length === 0 ||
              durableTargetSessionId !== preflightSessionId
            ) {
              throw new Error(
                "Pi fork returned a target whose runtime and persisted identities do not match.",
              );
            }
            if (durableTargetSessionId === sourceSessionId) {
              throw new Error("Pi fork reused the source session identity.");
            }
            durableForkTargetSessionId = durableTargetSessionId;
            const existingTargetRuntimeId =
              chatSessionFileLocks.get(forkSessionFile);
            if (
              chatSessionMutationReservations.has(forkSessionFile) ||
              chatSessionResumePromises.has(forkSessionFile) ||
              (existingTargetRuntimeId !== undefined &&
                existingTargetRuntimeId !== runtimeId)
            ) {
              throw new Error("Pi fork returned a target already being used.");
            }
            if (preflightSessionId === sourceSessionId) {
              throw new Error("Pi fork reused the source session identity.");
            }
            // Only a fresh, provenance-validated target is recoverable. A
            // worker can name an existing or foreign file before this point;
            // never turn that untrusted spelling into cleanup ownership.
            forkTargetDiscovered = true;

            // Reserve synchronously before journal persistence can yield.
            // The journal's matching ephemeral target block survives a failed
            // promotion write, closing the attach/mutation gap in this process.
            chatSessionMutationReservations.add(forkSessionFile);
            forkTargetReserved = true;
            const targetPromotion = {
              sessionFile: forkSessionFile,
              sourceSessionFile: canonicalSourceSessionFile,
              transactionId: forkTransactionId,
              discoveredSessionId: durableTargetSessionId,
              workspaceId,
              ...(project.id !== managedRuntimeProjectId
                ? { projectId: project.id }
                : {}),
            };
            await cleanupJournal.blockDiscoveredTarget(targetPromotion);
            // Atomically replace the source-only entry with source+target
            // compensation. Separate complete/reserve writes would recreate
            // the crash window this transaction is designed to close.
            await cleanupJournal.promoteSourceToTarget(targetPromotion);
            forkTargetPromoted = true;
            await crashForkAtTestPhase("after-target-discovery");
            assertChatSessionAttachmentActive(attachmentGeneration);
            // Claim first, then register the worker. This single ownership
            // seam and reservation prevent default-workspace discovery, import,
            // or resume from attaching/assigning the just-created target while
            // its initial snapshot is still asynchronous.
            assertChatSessionAttachmentActive(attachmentGeneration);
            await ensureWorkspaceStore().claimUnassignedSessionRefFromSnapshot(
              {
                workspaceId,
                sessionFile: forkSessionFile,
                sessionId: durableTargetSessionId,
                ...(durableTargetSummary?.cwd
                  ? { cwd: durableTargetSummary.cwd }
                  : typeof forkState.cwd === "string"
                    ? { cwd: forkState.cwd }
                    : {}),
                ...(durableTargetSummary?.title
                  ? { title: durableTargetSummary.title }
                  : {}),
                ...(durableTargetSummary?.updatedAtMs !== undefined
                  ? { updatedAtMs: durableTargetSummary.updatedAtMs }
                  : {}),
                ...(durableTargetSummary?.completedAtMs !== undefined
                  ? { completedAtMs: durableTargetSummary.completedAtMs }
                  : {}),
                ...(durableTargetSummary?.messageCount !== undefined
                  ? { messageCount: durableTargetSummary.messageCount }
                  : {}),
                ...(durableTargetSummary?.preview
                  ? { preview: durableTargetSummary.preview }
                  : {}),
              },
              { requireUnassigned: true },
            );
            assertChatSessionAttachmentActive(attachmentGeneration);
            // The claim may itself yield. Re-read the first header immediately
            // before registration so a newly-created but unrelated child can
            // never cross the durable ownership boundary.
            const claimedTargetValidation =
              await validateForkTarget(forkSessionFile);
            assertChatSessionAttachmentActive(attachmentGeneration);
            if (
              !claimedTargetValidation.ok ||
              claimedTargetValidation.sessionFile !== forkSessionFile ||
              claimedTargetValidation.parentSession !==
                canonicalSourceSessionFile
            ) {
              throw new Error(
                "Pi fork target changed its native source provenance while starting.",
              );
            }
            // Ownership is now durable and the target reservation is held;
            // only now may this worker enter runtime registration maps.
            assertChatSessionAttachmentActive(attachmentGeneration);
            registerChatWorker(workerSpec, "real");
            assertChatSessionAttachmentActive(attachmentGeneration);

            const snapshot = await getChatSnapshotForRuntime(
              adapter,
              runtimeId,
              "real",
              {
                attachmentLeaseHeld: true,
                // Revalidate the same target immediately before generic
                // snapshot registration/persistence. A worker that changes
                // state between preflight and get_messages must not claim a
                // different workspace-owned session.
                beforeSessionRegistration: async ({ sessionFile, state }) => {
                  assertChatSessionAttachmentActive(attachmentGeneration);
                  if (
                    sessionFile !== forkSessionFile ||
                    state.sessionId !== durableTargetSessionId
                  ) {
                    throw new Error(
                      "Pi fork changed its target identity while starting.",
                    );
                  }
                  const currentTarget = await readPiSessionSummary({
                    sessionFile,
                    sessionDir,
                  });
                  assertChatSessionAttachmentActive(attachmentGeneration);
                  if (
                    currentTarget.summary?.sessionId !== durableTargetSessionId
                  ) {
                    throw new Error(
                      "Pi fork changed its persisted target identity while starting.",
                    );
                  }
                  const currentTargetValidation =
                    await validateForkTarget(sessionFile);
                  assertChatSessionAttachmentActive(attachmentGeneration);
                  if (
                    !currentTargetValidation.ok ||
                    currentTargetValidation.sessionFile !== forkSessionFile ||
                    currentTargetValidation.parentSession !==
                      canonicalSourceSessionFile
                  ) {
                    throw new Error(
                      "Pi fork changed its native source provenance while starting.",
                    );
                  }
                  const owner =
                    await ensureWorkspaceStore().getSessionOwner(sessionFile);
                  assertChatSessionAttachmentActive(attachmentGeneration);
                  if (owner?.workspaceId !== workspaceId) {
                    throw new Error(
                      "Pi fork target ownership changed while starting.",
                    );
                  }
                  if (!chatSessionMutationReservations.has(sessionFile)) {
                    throw new Error("Pi fork target reservation was lost.");
                  }
                },
                assertLifecycleActive: () =>
                  assertChatSessionAttachmentActive(attachmentGeneration),
              },
            );
            assertChatSessionAttachmentActive(attachmentGeneration);
            const returnedSessionFile = snapshot.state.sessionFile;
            const returnedSessionId = snapshot.state.sessionId;
            if (
              typeof returnedSessionFile !== "string" ||
              typeof returnedSessionId !== "string" ||
              returnedSessionId.length === 0
            ) {
              throw new Error(
                "This Pi version did not report a canonical fork session identity. Update Pi and try again.",
              );
            }
            const returnedCanonical =
              await canonicalSessionFilePath(returnedSessionFile);
            assertChatSessionAttachmentActive(attachmentGeneration);
            if (
              returnedCanonical !== forkSessionFile ||
              returnedSessionId !== durableTargetSessionId
            ) {
              throw new Error(
                "Pi fork changed its target identity while starting.",
              );
            }
            if (returnedCanonical === canonicalSourceSessionFile) {
              // getChatSnapshotForRuntime registers the returned file before
              // we can reject it. Restore the source lock so closing this
              // faulty fork cannot leave an attached source unlocked.
              if (sourceRuntimeId !== undefined) {
                chatSessionFileLocks.set(
                  canonicalSourceSessionFile,
                  sourceRuntimeId,
                );
              } else if (
                chatSessionFileLocks.get(canonicalSourceSessionFile) ===
                runtimeId
              ) {
                chatSessionFileLocks.delete(canonicalSourceSessionFile);
              }
              throw new Error("Pi fork reused the source session file.");
            }
            if (returnedSessionId === sourceSessionId) {
              throw new Error("Pi fork reused the source session identity.");
            }
            // getChatSnapshotForRuntime has already registered this canonical
            // target and persisted its normal workspace/project reference.
            assertChatSessionAttachmentActive(attachmentGeneration);
            await cleanupJournal.complete(forkSessionFile);
            assertChatSessionAttachmentActive(attachmentGeneration);
            return snapshot;
          } catch (error) {
            // Reserve both sides before asking the child to close. worker_exit
            // can race closeAndWait's continuation; this publication gives the
            // event callback the exact durable target to compensate.
            const discoveredForkTarget =
              !forkTargetDiscovered ||
              forkSessionFile === undefined ||
              durableForkTargetSessionId === undefined
                ? undefined
                : {
                    sessionFile: forkSessionFile,
                    sessionId: durableForkTargetSessionId,
                    parentSession: canonicalSourceSessionFile,
                    sessionDir: canonicalSessionDir,
                    sourceReservationCreatedAtMs: forkReservationCreatedAtMs,
                    workspaceId,
                    ...(project.id !== managedRuntimeProjectId
                      ? { projectId: project.id }
                      : {}),
                    promoted: forkTargetPromoted,
                  };
            retainFailedForkReservations(
              runtimeId,
              canonicalSourceSessionFile,
              forkTransactionId,
              discoveredForkTarget,
            );
            try {
              await closeAttachedChatRuntime(adapter, runtimeId);
            } catch (cleanupError) {
              diagnosticsService.recordError(
                `Failed to clean up fork worker ${runtimeId}: ${cleanupError instanceof Error ? cleanupError.message : String(cleanupError)}`,
              );
            }
            const pendingCleanup = pendingFailedForkCleanups.get(runtimeId);
            if (pendingCleanup !== undefined) {
              // closeAndWait can observe OS exit before its RPC transport
              // publishes worker_exit. Await only a retry the callback itself
              // started; never initiate compensation from this path.
              if (pendingCleanup.exitConfirmed === true) {
                await pendingCleanup.retryPromise;
              }
              if (pendingFailedForkCleanups.has(runtimeId)) {
                throw new Error(
                  "Failed fork cleanup is retained until the child exit is confirmed.",
                );
              }
            }
            if (
              discoveredForkTarget !== undefined &&
              (await ensureForkCleanupJournal().blocks(
                discoveredForkTarget.sessionFile,
              ))
            ) {
              throw new Error("Failed fork cleanup is retained for retry.");
            }
            if (attachmentGeneration !== chatSessionAttachmentGeneration) {
              throw new Error(
                "Chat session attachment was cancelled by reset or application shutdown.",
              );
            }
            throw error;
          } finally {
            if (
              forkTargetReserved &&
              forkSessionFile !== undefined &&
              !retainedForkReservationFiles.has(forkSessionFile)
            ) {
              chatSessionMutationReservations.delete(forkSessionFile);
            }
            if (!pendingFailedForkCleanups.has(runtimeId)) {
              untrackPendingChatAttachmentWorker(runtimeId);
            }
          }
        },
        {
          allowAttached: true,
          reservationAlreadyHeld: true,
        },
      ),
    );
  } finally {
    sessionAttachmentLease?.release();
    for (const file of sourceReservationKeys) {
      if (!retainedForkReservationFiles.has(file)) {
        chatSessionMutationReservations.delete(file);
      }
    }
    finishChatLifecycleOperation(lifecycleOperation);
  }
}

async function resumeChatSession(
  store: SettingsStore,
  diagnosticsService: DiagnosticsService,
  sessionFile: string,
  project: ProjectRef | undefined,
  workspaceId: string,
  options: {
    claimUnassignedWorkspace?: boolean;
    attachmentLease?: ChatSessionAttachmentLease;
  } = {},
  lifecycleOperation: ChatLifecycleOperation,
): Promise<ChatSnapshot> {
  const attachmentGeneration = lifecycleOperation.generation;
  assertChatLifecycleOperationActive(lifecycleOperation);
  if (resolveChatBackendMode() !== "real") {
    throw new Error("Session resume is only available in real Pi mode.");
  }

  const launch = await resolveRealChatLaunchConfig(store, project);
  assertChatLifecycleOperationActive(lifecycleOperation);
  const sessionDir = launch.effective.config.sessionDir;
  if (sessionDir === undefined) {
    throw new Error("No Pi session directory is configured.");
  }
  const validation = isManagedRuntimeProject(project)
    ? await validatePiSessionFile({ sessionFile, sessionDir })
    : await validatePiSession({
        sessionFile,
        sessionDir,
        projectCwd: launch.projectCwd,
      });
  if (!validation.ok) {
    throw new Error(
      `Session is not eligible for resume: ${validation.reason}.`,
    );
  }
  const canonicalSessionFile = validation.sessionFile;
  assertChatLifecycleOperationActive(lifecycleOperation);
  await assertForkCleanupTargetAvailable(canonicalSessionFile, "attached");
  assertChatLifecycleOperationActive(lifecycleOperation);

  const mode = chatBackendMode ?? "real";
  const pendingResume = chatSessionResumePromises.get(canonicalSessionFile);
  if (pendingResume !== undefined) {
    return pendingResume;
  }

  let resolvePending!: (snapshot: ChatSnapshot) => void;
  let rejectPending!: (error: unknown) => void;
  const resumePromise = new Promise<ChatSnapshot>((resolve, reject) => {
    resolvePending = resolve;
    rejectPending = reject;
  });
  chatSessionResumePromises.set(canonicalSessionFile, resumePromise);
  chatSessionResumeWorkspaceIds.set(canonicalSessionFile, workspaceId);
  if (chatSessionMutationReservations.has(canonicalSessionFile)) {
    chatSessionResumePromises.delete(canonicalSessionFile);
    chatSessionResumeWorkspaceIds.delete(canonicalSessionFile);
    throw new Error("Session is already being changed.");
  }
  const ownsAttachmentLease = options.attachmentLease === undefined;
  const sessionAttachmentLease =
    options.attachmentLease ??
    (await enterChatSessionAttachment(attachmentGeneration));

  try {
    assertChatSessionAttachmentActive(attachmentGeneration);
    await assertForkCleanupTargetAvailable(canonicalSessionFile, "attached");
    assertChatSessionAttachmentActive(attachmentGeneration);
    await withChatWorkspaceCreation(workspaceId, async () => {
      if (chatSessionMutationReservations.has(canonicalSessionFile)) {
        throw new Error("Session is already being changed.");
      }
      if (chatWorkspaceMutationReservations.has(workspaceId)) {
        throw new Error("Workspace is already being changed.");
      }
      // The handler validates membership before this async path begins. The
      // lifecycle claim rechecks it before ownership persistence or spawn so
      // an archive that completed in the meantime cannot receive a runtime.
      if (options.claimUnassignedWorkspace === true) {
        await claimUnassignedChatResumeWorkspace(
          ensureWorkspaceStore(),
          workspaceId,
          canonicalSessionFile,
        );
      } else {
        await assertChatResumeWorkspaceOwnership(
          ensureWorkspaceStore(),
          workspaceId,
          canonicalSessionFile,
        );
      }

      const adapter = await ensureChatAdapter(store, diagnosticsService);
      const attachedRuntimeId = chatSessionFileLocks.get(canonicalSessionFile);
      const snapshot =
        attachedRuntimeId !== undefined
          ? await getChatSnapshotForRuntime(adapter, attachedRuntimeId, mode, {
              attachmentLeaseHeld: true,
            })
          : await attachRealResumeWorker(
              adapter,
              store,
              getChatWorkerCapacity(),
              canonicalSessionFile,
              project,
              workspaceId,
              attachmentGeneration,
              lifecycleOperation,
            );
      assertChatSessionAttachmentActive(attachmentGeneration);
      if (attachedRuntimeId !== undefined) {
        chatRuntimeId = attachedRuntimeId;
      }
      resolvePending(snapshot);
    });
  } catch (error) {
    rejectPending(error);
  } finally {
    if (ownsAttachmentLease) {
      sessionAttachmentLease.release();
    }
    if (chatSessionResumePromises.get(canonicalSessionFile) === resumePromise) {
      chatSessionResumePromises.delete(canonicalSessionFile);
    }
    if (
      chatSessionResumeWorkspaceIds.get(canonicalSessionFile) === workspaceId
    ) {
      chatSessionResumeWorkspaceIds.delete(canonicalSessionFile);
    }
  }
  return resumePromise;
}

async function attachRealResumeWorker(
  adapter: SinglePiAdapter,
  store: SettingsStore,
  capacity: WorkerCapacity,
  canonicalSessionFile: string,
  project: ProjectRef | undefined,
  workspaceId: string,
  attachmentGeneration: number,
  lifecycleOperation: ChatLifecycleOperation,
): Promise<ChatSnapshot> {
  return withChatWorkspaceCreation(workspaceId, async () => {
    assertChatSessionAttachmentActive(attachmentGeneration);
    const workerSpec = await spawnChatAttachmentWorker(
      lifecycleOperation,
      adapter,
      () =>
        createRealResumeWorker(
          adapter,
          store,
          capacity,
          canonicalSessionFile,
          project,
          workspaceId,
        ),
    );
    const runtimeId = workerSpec.worker.runtimeId;

    try {
      assertChatSessionAttachmentActive(attachmentGeneration);
      registerChatWorker(workerSpec, "real");
      chatRuntimeSessionFiles.set(runtimeId, canonicalSessionFile);
      chatSessionFileLocks.set(canonicalSessionFile, runtimeId);

      const snapshot = await getChatSnapshotForRuntime(
        adapter,
        runtimeId,
        "real",
        {
          attachmentLeaseHeld: true,
          // Validate before generic registration can replace the provisional
          // requested-file lock or persist a different session's ownership.
          beforeSessionRegistration: ({ sessionFile }) => {
            assertChatSessionAttachmentActive(attachmentGeneration);
            if (sessionFile !== canonicalSessionFile) {
              throw new Error(
                `Pi resume opened a different session. Requested ${canonicalSessionFile}, got ${sessionFile}.`,
              );
            }
          },
        },
      );
      const returnedSessionFile = snapshot.state.sessionFile;
      if (typeof returnedSessionFile !== "string") {
        throw new Error(
          "This Pi version did not report the resumed session file. Update Pi and try again, or resume this session from the Pi CLI.",
        );
      }
      const returnedCanonical =
        await canonicalSessionFilePath(returnedSessionFile);
      if (returnedCanonical !== canonicalSessionFile) {
        throw new Error(
          `Pi resume opened a different session. Requested ${canonicalSessionFile}, got ${returnedCanonical}.`,
        );
      }
      chatRuntimeSessionFiles.set(runtimeId, canonicalSessionFile);
      chatSessionFileLocks.set(canonicalSessionFile, runtimeId);
      return snapshot;
    } catch (error) {
      await closeRuntimeForDeletedSession(runtimeId);
      throw error;
    } finally {
      untrackPendingChatAttachmentWorker(runtimeId);
    }
  });
}

async function createChatSessionSnapshot(
  store: SettingsStore,
  diagnosticsService: DiagnosticsService,
  project: ProjectRef | undefined,
  workspaceId: string,
  initialMultitaskMode: "sequential" | "parallel" = "sequential",
  claimWorkflowOwnership?: (
    runtimeId: string,
  ) => WorkflowRuntimeOwnershipClaim | undefined,
  lifecycleOperation?: ChatLifecycleOperation,
): Promise<ChatSnapshot> {
  const operation = lifecycleOperation ?? beginChatLifecycleOperation();
  const ownsOperation = lifecycleOperation === undefined;
  let sessionAttachmentLease: ChatSessionAttachmentLease | undefined;
  try {
    assertChatLifecycleOperationActive(operation);
    sessionAttachmentLease = await enterChatSessionAttachment(
      operation.generation,
    );
    assertChatLifecycleOperationActive(operation);
    return await withChatWorkspaceCreation(workspaceId, async () => {
      assertChatLifecycleOperationActive(operation);
      const adapter = await ensureChatAdapter(store, diagnosticsService);
      assertChatLifecycleOperationActive(operation);
      const mode = chatBackendMode ?? resolveChatBackendMode();
      const resolvedProject =
        project ??
        (mode === "real"
          ? await resolveWorkspaceProject(workspaceId)
          : undefined);
      assertChatLifecycleOperationActive(operation);
      let workflowOwnershipClaim: WorkflowRuntimeOwnershipClaim | undefined;
      const workerSpec = await createChatWorker(
        adapter,
        store,
        mode,
        getChatWorkerCapacity(),
        resolvedProject,
        workspaceId,
        operation,
        initialMultitaskMode,
        (runtimeId) => {
          workflowOwnershipClaim = claimWorkflowOwnership?.(runtimeId);
        },
      );
      const runtimeId = workerSpec.worker.runtimeId;
      try {
        const snapshot = await getChatSnapshotForRuntime(
          adapter,
          runtimeId,
          mode,
          {
            skipMessages: true,
            attachmentLeaseHeld: true,
            assertLifecycleActive: () =>
              assertChatLifecycleOperationActive(operation),
          },
        );
        assertChatLifecycleOperationActive(operation);
        await persistMultitaskSupervisor(runtimeId);
        assertChatLifecycleOperationActive(operation);
        if (typeof snapshot.state.sessionFile === "string") {
          workflowOwnershipClaim?.updateSessionFile(snapshot.state.sessionFile);
        }
        return snapshot;
      } catch (error) {
        try {
          await closeAttachedChatRuntime(adapter, runtimeId);
        } catch (cleanupError) {
          diagnosticsService.recordError(
            `Failed to clean up newly created chat worker ${runtimeId}: ${cleanupError instanceof Error ? cleanupError.message : String(cleanupError)}`,
          );
        }
        workflowOwnershipClaim?.release();
        if (
          operation.cancelled ||
          operation.generation !== chatSessionAttachmentGeneration
        ) {
          throw chatLifecycleCancelledError();
        }
        throw error;
      }
    });
  } finally {
    sessionAttachmentLease?.release();
    if (ownsOperation) finishChatLifecycleOperation(operation);
  }
}

async function getChatSnapshot(
  store: SettingsStore,
  diagnosticsService: DiagnosticsService,
  requestedRuntimeId?: string,
): Promise<ChatSnapshot> {
  const adapter = await ensureChatAdapter(store, diagnosticsService);
  const mode = chatBackendMode ?? resolveChatBackendMode();
  const runtimeId = requestedRuntimeId ?? chatRuntimeId;
  if (runtimeId === undefined) {
    throw new Error(`${mode} chat runtime failed to initialize`);
  }
  if (!chatRuntimeIds.has(runtimeId) || !adapter.hasRuntime(runtimeId)) {
    forgetChatRuntime(runtimeId);
    throw new Error(`Chat runtime is no longer attached: ${runtimeId}`);
  }
  return getChatSnapshotForRuntime(adapter, runtimeId, mode);
}

async function getChatRuntimeStatus(
  requestedRuntimeId: string,
): Promise<ChatRuntimeStatus> {
  // A status read must not initialize a replacement worker for a stale runtime.
  const adapter = chatAdapter;
  if (adapter === undefined) {
    throw new Error(
      `Chat runtime is no longer attached: ${requestedRuntimeId}`,
    );
  }
  const runtimeId = resolveActiveChatRuntimeId(adapter, requestedRuntimeId);
  const mode = chatRuntimeModes.get(runtimeId) ?? resolveChatBackendMode();
  // Do not replace this with getChatSnapshot: status reconciliation must never
  // transfer get_messages/history across RPC or Electron IPC.
  const [state, sessionStats] = await Promise.all([
    adapter.getRuntimeStatus(runtimeId),
    boundedBestEffort(
      adapter.getSessionStats(runtimeId),
      Number(process.env.PI_DECK_SESSION_STATS_TIMEOUT_MS ?? 1500),
    ),
  ]);
  const usage = runtimeUsageFromSources(state, sessionStats);
  if (usage !== undefined) {
    void recordRuntimeCumulativeUsage(runtimeId, state, usage).catch(
      (error) => {
        diagnostics?.recordError(
          `Failed to record cumulative usage for ${runtimeId}: ${error instanceof Error ? error.message : String(error)}`,
        );
      },
    );
  }
  return {
    runtimeId,
    backendMode: mode,
    state: compactRuntimeStatusState(state, runtimeId),
    ...(usage !== undefined ? { usage } : {}),
  };
}

function compactRuntimeStatusState(
  state: PiState,
  runtimeId: string,
): ChatRuntimeStatus["state"] {
  const record = state as Record<string, unknown>;
  const isAgentActive = Boolean(
    state.isAgentActive ??
    (typeof record.isStreaming === "boolean" ? record.isStreaming : false),
  );
  const model = compactRuntimeStatusModel(state.model);
  return {
    ...(typeof state.sessionId === "string"
      ? { sessionId: state.sessionId }
      : {}),
    ...(typeof state.sessionFile === "string"
      ? { sessionFile: state.sessionFile }
      : {}),
    ...(typeof state.cwd === "string"
      ? { cwd: state.cwd ?? chatWorkerCwds.get(runtimeId) }
      : chatWorkerCwds.get(runtimeId) !== undefined
        ? { cwd: chatWorkerCwds.get(runtimeId) }
        : {}),
    ...(model !== undefined ? { model } : {}),
    ...(typeof state.provider === "string" ? { provider: state.provider } : {}),
    ...(typeof state.thinkingLevel === "string"
      ? { thinkingLevel: state.thinkingLevel }
      : {}),
    isAgentActive,
  };
}

function compactRuntimeStatusModel(
  model: unknown,
): ChatRuntimeStatus["state"]["model"] | undefined {
  if (typeof model === "string") {
    return model;
  }
  if (!model || typeof model !== "object" || Array.isArray(model)) {
    return undefined;
  }
  const record = model as Record<string, unknown>;
  const compact = {
    ...(typeof record.id === "string" ? { id: record.id } : {}),
    ...(typeof record.name === "string" ? { name: record.name } : {}),
    ...(typeof record.provider === "string"
      ? { provider: record.provider }
      : {}),
    ...(typeof record.contextWindow === "number" &&
    Number.isFinite(record.contextWindow) &&
    record.contextWindow >= 0
      ? { contextWindow: record.contextWindow }
      : {}),
  };
  return Object.keys(compact).length > 0 ? compact : undefined;
}

async function recordRuntimeCumulativeUsage(
  runtimeId: string,
  state: PiState,
  usage: NonNullable<ChatRuntimeStatus["usage"]>,
): Promise<void> {
  const workspaceId = chatRuntimeWorkspaceIds.get(runtimeId);
  const sessionFile =
    chatRuntimeSessionFiles.get(runtimeId) ??
    (typeof state.sessionFile === "string" ? state.sessionFile : undefined);
  if (workspaceId === undefined || sessionFile === undefined) return;
  await ensureWorkspaceUsageStore().recordRuntimeUsage({
    workspaceId,
    sessionFile,
    usage,
  });
}

async function recordRuntimeMessagesUsage(options: {
  runtimeId: string;
  messages: readonly PiMessage[];
  source: "session" | "parallel" | "workflow";
  ownerSessionFile?: string;
}): Promise<void> {
  const workspaceId = chatRuntimeWorkspaceIds.get(options.runtimeId);
  if (workspaceId === undefined) return;
  const sessionFile =
    options.ownerSessionFile ?? chatRuntimeSessionFiles.get(options.runtimeId);
  await ensureWorkspaceUsageStore().recordSessionMessagesUsage({
    workspaceId,
    ...(sessionFile !== undefined ? { sessionFile } : {}),
    sessionKey:
      options.source === "session"
        ? (sessionFile ?? options.runtimeId)
        : options.runtimeId,
    source: options.source,
    messages: options.messages,
  });
}

async function recordPrivateWorkerMessagesUsage(options: {
  parentId: string;
  childRuntimeId: string;
  messages: readonly PiMessage[];
  /** Captured before parent teardown can clear its runtime ownership maps. */
  workspaceId?: string;
  sessionFile?: string;
  usageStore?: WorkspaceUsageStore;
}): Promise<void> {
  const workspaceId =
    options.workspaceId ?? chatRuntimeWorkspaceIds.get(options.parentId);
  const sessionFile =
    options.sessionFile ?? chatRuntimeSessionFiles.get(options.parentId);
  if (workspaceId === undefined) return;
  await (
    options.usageStore ?? ensureWorkspaceUsageStore()
  ).recordSessionMessagesUsage({
    workspaceId,
    ...(sessionFile !== undefined ? { sessionFile } : {}),
    sessionKey: `${options.parentId}:private:${options.childRuntimeId}`,
    source: "parallel",
    messages: options.messages,
  });
}

async function getChatSnapshotForRuntime(
  adapter: SinglePiAdapter,
  runtimeId: string,
  fallbackMode: ChatBackendMode,
  options: {
    skipMessages?: boolean;
    beforeSessionRegistration?: (input: {
      sessionFile: string;
      state: PiState;
    }) => Promise<void> | void;
    onSessionPersisted?: (sessionFile: string) => void;
    assertLifecycleActive?: () => void;
    attachmentLeaseHeld?: boolean;
  } = {},
): Promise<ChatSnapshot> {
  if (options.attachmentLeaseHeld !== true) {
    return withChatSessionDiscovery(undefined, (assertActive) =>
      getChatSnapshotForRuntime(adapter, runtimeId, fallbackMode, {
        ...options,
        attachmentLeaseHeld: true,
        assertLifecycleActive: () => {
          assertActive();
          options.assertLifecycleActive?.();
        },
      }),
    );
  }
  const mode = chatRuntimeModes.get(runtimeId) ?? fallbackMode;
  const projectId = chatRuntimeProjectIds.get(runtimeId);
  const workspaceId = chatRuntimeWorkspaceIds.get(runtimeId);
  if (workspaceId === undefined) {
    throw new Error(`Chat runtime has no workspace ownership: ${runtimeId}`);
  }
  const { state, messages } = await readChatSnapshotInputs(
    adapter,
    runtimeId,
    options,
  );
  options.assertLifecycleActive?.();
  let canonicalSessionFile: string | undefined;
  if (typeof state.sessionFile === "string") {
    const resolvedSessionFile = await safeRealpath(state.sessionFile);
    options.assertLifecycleActive?.();
    canonicalSessionFile =
      resolvedSessionFile ??
      (await canonicalSessionPathForMissingFile(state.sessionFile));
    options.assertLifecycleActive?.();
    await options.beforeSessionRegistration?.({
      sessionFile: canonicalSessionFile,
      state,
    });
    options.assertLifecycleActive?.();
    const lockedRuntimeId = chatSessionFileLocks.get(canonicalSessionFile);
    if (lockedRuntimeId !== undefined && lockedRuntimeId !== runtimeId) {
      throw new Error(
        `Pi runtime reported a session already attached by ${lockedRuntimeId}.`,
      );
    }
    options.assertLifecycleActive?.();
    chatRuntimeSessionFiles.set(runtimeId, canonicalSessionFile);
    chatSessionFileLocks.set(canonicalSessionFile, runtimeId);
    options.assertLifecycleActive?.();
    // Model/thinking updates intentionally omit get_messages. Merge their
    // state-only data only when Pi supplies a real sessionName; never turn an
    // empty metadata read into a filename title or a zero-message transcript.
    const metadata = deriveChatSnapshotMetadata({
      state,
      messages,
      ...(options.skipMessages ? { skipMessages: true } : {}),
    });
    const hasTranscript = metadata.kind === "messages";
    if (workspaceId !== undefined) {
      options.assertLifecycleActive?.();
      await workspaceStore?.upsertSessionRefFromSnapshot({
        workspaceId,
        sessionFile: canonicalSessionFile,
        ...(typeof state.sessionId === "string"
          ? { sessionId: state.sessionId }
          : {}),
        ...(typeof state.cwd === "string" ? { cwd: state.cwd } : {}),
        ...chatSnapshotPersistenceFields(metadata),
      });
      options.onSessionPersisted?.(canonicalSessionFile);
      options.assertLifecycleActive?.();
    }
    if (
      projectId !== undefined &&
      projectId !== managedRuntimeProjectId &&
      (hasTranscript || metadata.title !== undefined)
    ) {
      options.assertLifecycleActive?.();
      await projectStore?.upsertSessionRefFromSnapshot({
        projectId,
        sessionFile: canonicalSessionFile,
        ...(typeof state.sessionId === "string"
          ? { sessionId: state.sessionId }
          : {}),
        ...(typeof state.cwd === "string" ? { cwd: state.cwd } : {}),
        ...chatSnapshotPersistenceFields(metadata),
      });
      options.assertLifecycleActive?.();
    }
  }

  if (!options.skipMessages && messages.length > 0) {
    void recordRuntimeMessagesUsage({
      runtimeId,
      messages,
      source: "session",
      ...(canonicalSessionFile !== undefined
        ? { ownerSessionFile: canonicalSessionFile }
        : {}),
    }).catch((error) => {
      diagnostics?.recordError(
        `Failed to reconcile resumed usage for ${runtimeId}: ${error instanceof Error ? error.message : String(error)}`,
      );
    });
  }

  await reconcileMultitaskRuntime(runtimeId, state.sessionFile);
  options.assertLifecycleActive?.();
  return {
    runtimeId,
    backendMode: mode,
    workspaceId,
    ...(projectId !== undefined ? { projectId } : {}),
    state: {
      ...state,
      ...(canonicalSessionFile !== undefined
        ? { sessionFile: canonicalSessionFile }
        : {}),
      cwd: state.cwd ?? chatWorkerCwds.get(runtimeId),
    },
    messages: messages.map((message) => chatMessageSchema.parse(message)),
    // Copy the main-owned authorization queue synchronously after runtime
    // ownership has been validated. A renderer can recover the same request,
    // but cannot add one or answer anything absent from this queue.
    ...(pendingExtensionUiRequests.has(runtimeId)
      ? {
          pendingExtensionUiRequests:
            pendingExtensionUiRequests.snapshot(runtimeId),
        }
      : {}),
  };
}

async function safeRealpath(filePath: string): Promise<string | undefined> {
  try {
    return await fs.realpath(filePath);
  } catch {
    return undefined;
  }
}

/**
 * Fork source reservations must cover an attached runtime before any await.
 * `realpathSync` is limited to this local, already user-selected session path;
 * invalid paths retain their resolved key and are rejected by normal validation.
 */
function canonicalSessionPathSync(filePath: string): string {
  return canonicalSessionFilePathSync(filePath);
}

/** Capture every existing JSONL path before native Pi creates a fork target. */
async function capturePiSessionFileInventory(
  sessionDir: string,
): Promise<Set<string>> {
  const root = await fs.realpath(sessionDir);
  const files = new Set<string>();
  const visit = async (directory: string): Promise<void> => {
    const entries = await fs.readdir(directory, { withFileTypes: true });
    await Promise.all(
      entries.map(async (entry) => {
        const candidate = path.join(directory, entry.name);
        if (entry.isDirectory()) {
          await visit(candidate);
        } else if (entry.isFile() && entry.name.endsWith(".jsonl")) {
          // A regular path can disappear while scanning; it cannot be a
          // pre-existing target unless it remains canonical at preflight.
          const canonical = await safeRealpath(candidate);
          if (canonical !== undefined) files.add(canonical);
        }
      }),
    );
  };
  await visit(root);
  return files;
}

/** Canonicalize a Pi destination even while Pi has not created its JSONL yet. */
async function canonicalSessionPathForMissingFile(
  filePath: string,
): Promise<string> {
  const resolved = path.resolve(filePath);
  const canonicalDirectory = await safeRealpath(path.dirname(resolved));
  return canonicalDirectory === undefined
    ? resolved
    : path.join(canonicalDirectory, path.basename(resolved));
}

async function resolvePromptImageSettings(
  store: SettingsStore,
  runtimeId: string,
): Promise<{ blockImages: boolean; autoResize: boolean }> {
  if (chatRuntimeModes.get(runtimeId) !== "real") {
    // Fake mode has no Pi settings files, but retains Pi's safe defaults.
    return { blockImages: false, autoResize: true };
  }
  const projectId = chatRuntimeProjectIds.get(runtimeId);
  const project =
    projectId === undefined
      ? undefined
      : projectId === managedRuntimeProjectId
        ? await resolveManagedRuntimeProject()
        : await ensureProjectStore().resolveAuthorizedProject(projectId);
  const launch = await resolveRealChatLaunchConfig(store, project);
  return launch.effective.config.imageSettings;
}

async function activeModelForRuntime(
  adapter: SinglePiAdapter,
  runtimeId: string,
): Promise<unknown> {
  const [state, response] = await Promise.all([
    adapter.getState(runtimeId),
    adapter.request(runtimeId, "get_available_models"),
  ]);
  const models =
    response &&
    typeof response === "object" &&
    !Array.isArray(response) &&
    Array.isArray((response as { models?: unknown }).models)
      ? (response as { models: unknown[] }).models
      : [];
  const activeModel = models.find((candidate) =>
    modelMatchesState(candidate, state),
  );
  return activeModel ?? null;
}

function modelMatchesState(model: unknown, state: PiState): boolean {
  if (!model || typeof model !== "object" || Array.isArray(model)) return false;
  const candidate = model as { id?: unknown; provider?: unknown };
  const stateModel =
    typeof state.model === "string"
      ? state.model
      : state.model &&
          typeof state.model === "object" &&
          !Array.isArray(state.model)
        ? (state.model as { id?: unknown }).id
        : undefined;
  const stateProvider =
    typeof state.provider === "string"
      ? state.provider
      : state.model &&
          typeof state.model === "object" &&
          !Array.isArray(state.model)
        ? (state.model as { provider?: unknown }).provider
        : undefined;
  if (typeof candidate.id !== "string" || typeof stateModel !== "string") {
    return false;
  }
  return (
    candidate.id === stateModel ||
    (typeof candidate.provider === "string" &&
      typeof stateProvider === "string" &&
      `${candidate.provider}/${candidate.id}` === stateModel)
  );
}

async function buildPromptInputWithImagePolicy(
  store: SettingsStore,
  adapter: SinglePiAdapter,
  runtimeId: string,
  text: string,
  attachments: NonNullable<
    z.infer<typeof chatPromptRequestSchema>["attachments"]
  >,
  attachmentOwnerId: string | undefined,
): Promise<PromptInput> {
  const imageAttachments = attachments.filter(
    (attachment) => attachment.sendMode === "imageInput",
  );
  if (imageAttachments.length > maxPromptImages) {
    throw new Error(`A prompt may contain at most ${maxPromptImages} images.`);
  }

  const imageSettings =
    imageAttachments.length > 0
      ? await resolvePromptImageSettings(store, runtimeId)
      : undefined;
  if (imageSettings !== undefined) {
    assertImagePromptPermitted(imageSettings, undefined);
    assertImagePromptPermitted(
      imageSettings,
      await activeModelForRuntime(adapter, runtimeId),
    );
  }
  return buildPromptInput(
    text,
    attachments,
    imageSettings?.autoResize ?? false,
    chatWorkerCwds.get(runtimeId),
    runtimeId,
    attachmentOwnerId,
  );
}

async function buildPromptInput(
  text: string,
  attachments: NonNullable<
    z.infer<typeof chatPromptRequestSchema>["attachments"]
  >,
  autoResize: boolean,
  projectRoot: string | undefined,
  sessionId: string,
  ownerId: string | undefined,
): Promise<PromptInput> {
  const imageInputs: NonNullable<PromptInput["images"]> = [];
  const pathReferences: string[] = [];

  for (const attachment of attachments) {
    if (ownerId === undefined) {
      throw new Error(
        "Attachment owner generation is missing; reselect the attachment and retry.",
      );
    }
    const selection = attachmentSelections.getOwned(
      attachment.selectedPathToken,
      ownerId,
      sessionId,
    );
    if (selection === undefined) {
      throw new Error(
        "Attachment is no longer available in this session; reselect it and retry.",
      );
    }

    if (attachment.sendMode === "imageInput") {
      if (selection.kind !== "image") {
        throw new Error("Selected attachment is not an image.");
      }
      const data = selection.imageDataBase64
        ? decodeImageBase64(selection.imageDataBase64)
        : selection.filePath
          ? await readImageAttachment(selection.filePath)
          : undefined;
      if (data === undefined) {
        throw new Error(
          "Image attachment is no longer available; reselect it and retry.",
        );
      }
      // Re-inspect at send time: a local path may have changed since selection,
      // and renderer MIME values are never authoritative.
      imageInputs.push(prepareImageForPrompt(data, autoResize));
    } else {
      if (selection.filePath === undefined) {
        throw new Error(
          "Referenced attachment is no longer available; reselect it and retry.",
        );
      }
      await assertAttachmentReadable(selection.filePath);
      pathReferences.push(
        formatCanonicalFileReference(selection.filePath, projectRoot),
      );
    }
  }

  const referencedPaths = pathReferences
    .map((filePath) => `- ${filePath}`)
    .join("\n");
  const promptText = referencedPaths
    ? `${text}\n\nReferenced file paths:\n${referencedPaths}`
    : text;

  return {
    text: promptText,
    ...(imageInputs.length > 0 ? { images: imageInputs } : {}),
  };
}

async function readImageAttachment(
  filePath: string,
): Promise<Buffer | undefined> {
  await assertAttachmentReadable(filePath);
  const stat = await fs.stat(filePath);
  if (stat.size > maxImportedImageBytes) {
    throw new Error("Image is too large to send; choose an image under 20 MB.");
  }
  return fs.readFile(filePath);
}

function prepareImageForPrompt(
  data: Buffer,
  autoResize: boolean,
): { mimeType: SupportedImageMimeType; dataBase64: string } {
  const inspected = inspectImage(data);
  if (
    !autoResize ||
    (inspected.width <= MAX_IMAGE_DIMENSION &&
      inspected.height <= MAX_IMAGE_DIMENSION)
  ) {
    return {
      mimeType: inspected.mimeType,
      dataBase64: data.toString("base64"),
    };
  }

  // Electron's decoder is used only after our byte/dimension preflight. PNG
  // output is deliberate: it is supported by all image-input providers and
  // avoids preserving an animated GIF's ambiguous frame semantics.
  const image = nativeImage.createFromBuffer(data);
  if (image.isEmpty()) {
    throw new Error("Image could not be decoded for resizing.");
  }
  const scale = Math.min(
    MAX_IMAGE_DIMENSION / inspected.width,
    MAX_IMAGE_DIMENSION / inspected.height,
  );
  const resized = image.resize({
    width: Math.max(1, Math.round(inspected.width * scale)),
    height: Math.max(1, Math.round(inspected.height * scale)),
  });
  const output = resized.toPNG();
  inspectImage(output);
  return { mimeType: "image/png", dataBase64: output.toString("base64") };
}

function importImageAttachmentDrafts(
  images: z.infer<typeof attachmentImportImageRequestSchema>["images"],
  ownerId: string,
  sessionId: string,
): AttachmentDraft[] {
  // Check count and the bytes of strings main would retain before decoding any
  // image. A full quota must not be able to trigger another 200 MB decode
  // burst merely to discover that it cannot be kept.
  const selections: AttachmentSelectionEntry[] = images.map((image) => ({
    token: randomUUID(),
    record: {
      ownerId,
      sessionId,
      kind: "image",
      imageDataBase64: image.dataBase64,
    },
  }));
  attachmentSelections.assertCanAddMany(selections);

  const drafts: AttachmentDraft[] = [];
  for (let index = 0; index < images.length; index += 1) {
    const image = images[index]!;
    const selection = selections[index]!;
    // Decode and inspect every image before retaining any base64 string. The
    // store's batch admission is atomic, so a malformed later item cannot
    // leave earlier items from the same renderer request resident in main.
    const data = decodeImageBase64(image.dataBase64);
    const inspected = inspectImage(data);
    selection.record.mimeType = inspected.mimeType;
    selection.record.size = data.length;
    drafts.push({
      id: randomUUID(),
      selectedPathToken: selection.token,
      fileName: image.fileName,
      displayPath: image.fileName,
      mimeType: inspected.mimeType,
      size: data.length,
      kind: "image",
      sendMode: "imageInput",
      outsideProject: false,
      status: "ready",
      previewDataUrl: `data:${inspected.mimeType};base64,${image.dataBase64}`,
    });
  }

  attachmentSelections.addMany(selections);
  return drafts;
}

async function inspectImageFile(
  filePath: string,
): Promise<ReturnType<typeof inspectImage> | undefined> {
  try {
    const handle = await fs.open(filePath, "r");
    try {
      const header = Buffer.alloc(64 * 1024);
      const { bytesRead } = await handle.read(header, 0, header.length, 0);
      return inspectImage(header.subarray(0, bytesRead));
    } finally {
      await handle.close();
    }
  } catch {
    return undefined;
  }
}

async function assertAttachmentReadable(filePath: string): Promise<void> {
  const status = await getFileStatus(filePath);
  if (status !== "ready") {
    throw new Error(`Attachment is ${status}: ${filePath}`);
  }
}

interface PreparedAttachmentDraft {
  draft: AttachmentDraft;
  selection?: AttachmentSelectionEntry;
}

/**
 * Stage every file before adding any authority record, so a quota failure in a
 * multi-select cannot leave unreachable tokens from earlier files behind.
 */
async function buildAttachmentDrafts(
  filePaths: readonly string[],
  projectRoot: string | undefined,
  ownerId: string,
  sessionId: string,
): Promise<AttachmentDraft[]> {
  const prepared = await Promise.all(
    filePaths.map((filePath) =>
      prepareAttachmentDraft(filePath, projectRoot, ownerId, sessionId),
    ),
  );
  attachmentSelections.addMany(
    prepared.flatMap((item) => (item.selection ? [item.selection] : [])),
  );
  return prepared.map((item) => item.draft);
}

async function prepareAttachmentDraft(
  filePath: string,
  projectRoot: string | undefined,
  ownerId: string,
  sessionId: string,
): Promise<PreparedAttachmentDraft> {
  const canonicalPath = await safeRealpath(filePath);
  const status = canonicalPath ? await getFileStatus(canonicalPath) : "missing";
  const extension = path.extname(filePath).toLowerCase();
  // A filename is only a hint. Read a bounded header so a renamed image is
  // accepted and a disguised image is never sent under its claimed MIME type.
  const sniffedImage =
    canonicalPath && status === "ready"
      ? await inspectImageFile(canonicalPath)
      : undefined;
  const kind: AttachmentDraft["kind"] = sniffedImage
    ? "image"
    : isLikelyTextPath(extension)
      ? "textFile"
      : "binaryFile";
  const outsideProject = Boolean(
    projectRoot &&
    canonicalPath &&
    !isCanonicalPathInside(canonicalPath, projectRoot),
  );
  const stat = canonicalPath ? await statIfReadable(canonicalPath) : undefined;
  const warning = attachmentWarning({ outsideProject, kind, stat });

  const selectedPathToken = randomUUID();
  return {
    draft: {
      id: randomUUID(),
      selectedPathToken,
      fileName: path.basename(filePath),
      displayPath: filePath,
      ...(sniffedImage ? { mimeType: sniffedImage.mimeType } : {}),
      ...(stat ? { size: stat.size } : {}),
      kind,
      sendMode: kind === "image" ? "imageInput" : "pathReference",
      outsideProject,
      status,
      ...(warning ? { warning } : {}),
    },
    ...(canonicalPath && status === "ready"
      ? {
          selection: {
            token: selectedPathToken,
            record: {
              ownerId,
              sessionId,
              filePath: canonicalPath,
              kind,
              ...(sniffedImage ? { mimeType: sniffedImage.mimeType } : {}),
            },
          },
        }
      : {}),
  };
}

function attachmentWarning(options: {
  outsideProject: boolean;
  kind: AttachmentDraft["kind"];
  stat?: { size: number } | undefined;
}): string | undefined {
  if (
    options.kind === "image" &&
    options.stat !== undefined &&
    options.stat.size > maxImportedImageBytes
  ) {
    return "Image is over 20 MB and will be blocked before send.";
  }
  if (
    options.kind !== "image" &&
    options.stat?.size !== undefined &&
    options.stat.size > maxReferencedFileWarningBytes
  ) {
    return "Large files are referenced by path only; Pi may choose not to inspect them.";
  }
  if (options.outsideProject) {
    return "Outside selected project; the model may see an absolute local path.";
  }
  if (options.kind === "binaryFile") {
    return "Binary/unknown files are referenced by path only.";
  }
  return undefined;
}

async function getFileStatus(
  filePath: string,
): Promise<"ready" | "missing" | "unreadable"> {
  try {
    await fs.access(filePath, fsConstants.R_OK);
    return "ready";
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return code === "ENOENT" ? "missing" : "unreadable";
  }
}

async function statIfReadable(
  filePath: string,
): Promise<{ size: number } | undefined> {
  try {
    return await fs.stat(filePath);
  } catch {
    return undefined;
  }
}

function isImagePath(extension: string): boolean {
  return (
    getImageMimeType(extension) !== undefined ||
    new Set([".avif", ".bmp", ".heic", ".tif", ".tiff"]).has(extension)
  );
}

function getImageMimeType(extension: string): string | undefined {
  switch (extension) {
    case ".png":
      return "image/png";
    case ".jpg":
    case ".jpeg":
      return "image/jpeg";
    case ".webp":
      return "image/webp";
    case ".gif":
      return "image/gif";
    default:
      return undefined;
  }
}

function isLikelyTextPath(extension: string): boolean {
  return new Set([
    ".c",
    ".cpp",
    ".css",
    ".go",
    ".h",
    ".html",
    ".java",
    ".js",
    ".json",
    ".jsx",
    ".md",
    ".py",
    ".rs",
    ".ts",
    ".tsx",
    ".txt",
    ".yaml",
    ".yml",
  ]).has(extension);
}

async function inspectQuitActivity(): Promise<QuitActivitySummary> {
  let activeChats = 0;
  let privateTasks = 0;
  let pendingOperations =
    chatLifecycleOperations.size +
    pendingChatAttachmentWorkers.size +
    chatSessionResumePromises.size +
    taskSessionSynthesisTails.size +
    pendingFailedForkCleanups.size +
    chatSessionDiscoveryGate.pendingCount +
    (workflowScheduler?.queuedWorkCount ?? 0) +
    (workflowOccurrenceScheduler?.queuedWorkCount ?? 0) +
    (backendInitializationPending ? 1 : 0) +
    pendingExtensionUiRequests.pendingCount +
    (activeChatReset === undefined ? 0 : 1);
  const adapter = chatAdapter;

  for (const runtimeId of chatRuntimeIds) {
    if (workflowRuntimeOwnership.isOwned(runtimeId)) continue;
    if (adapter === undefined || !adapter.hasRuntime(runtimeId)) {
      pendingOperations += 1;
      continue;
    }
    const status = await boundedBestEffort(
      Promise.resolve().then(() => adapter.getRuntimeStatus(runtimeId)),
      1_000,
    );
    if (status === undefined) {
      // An unresponsive owned child is conservatively treated as pending work.
      pendingOperations += 1;
    } else if (chatRuntimeHasActiveWork(status)) {
      // Merely attaching an idle saved chat is harmless and must not turn an
      // ordinary close into a destructive-work warning.
      activeChats += 1;
    }

    try {
      privateTasks +=
        taskSessionOrchestrator
          ?.state(runtimeId)
          .tasks.filter(
            (task) =>
              task.lifecycle !== "completed" &&
              task.lifecycle !== "failed" &&
              task.lifecycle !== "interrupted",
          ).length ?? 0;
    } catch {
      // The parent may be between worker exit and bookkeeping removal.
    }
    privateTasks += legacyNonterminalTaskCount(runtimeId);
  }
  for (const runs of taskSessionPlannerRuns.values()) {
    privateTasks += [...runs].filter((run) => !run.cancelled).length;
  }

  return {
    activeChats,
    privateTasks,
    workflowRuntimes: workflowRuntimeOwnership.ownedRuntimeIds().length,
    pendingOperations,
  };
}

async function showActiveWorkQuitDialog(
  activity: QuitActivitySummary,
  source: QuitRequestSource,
): Promise<QuitDialogOutcome> {
  const testOutcome = consumeHiddenWindowDialogOutcome(
    process.env,
    "PI_DECK_E2E_QUIT_DIALOG_RESPONSES",
    "quit",
  );
  if (testOutcome !== undefined) return testOutcome as QuitDialogOutcome;

  const parts = [
    activity.activeChats > 0 ? `${activity.activeChats} active chat(s)` : "",
    activity.privateTasks > 0 ? `${activity.privateTasks} private task(s)` : "",
    activity.workflowRuntimes > 0
      ? `${activity.workflowRuntimes} workflow runtime(s)`
      : "",
    activity.pendingOperations > 0
      ? `${activity.pendingOperations} pending operation(s)`
      : "",
  ].filter(Boolean);
  const detail = `${parts.join(", ")} will be stopped. Saved history remains available, but interrupted computation does not resume automatically.`;
  const options = {
    type: "warning" as const,
    title: "Quit Pi Deck?",
    message:
      source === "last-window"
        ? "Closing the last window will quit Pi Deck and stop active work."
        : "Quitting Pi Deck will stop active work.",
    detail,
    buttons: ["Cancel", "Quit and Stop Work"],
    defaultId: 0,
    cancelId: 0,
    noLink: true,
  };
  const window = mainWindow;
  const result =
    window !== undefined && !window.isDestroyed()
      ? await dialog.showMessageBox(window, options)
      : await dialog.showMessageBox(options);
  return result.response === 1 ? "quit" : "cancel";
}

async function showRendererRecoveryDialog(
  details: string,
): Promise<CrashRecoveryOutcome> {
  const testOutcome = consumeHiddenWindowDialogOutcome(
    process.env,
    "PI_DECK_E2E_CRASH_DIALOG_RESPONSES",
    "recover",
  );
  if (testOutcome !== undefined) return testOutcome as CrashRecoveryOutcome;

  const options = {
    type: "error" as const,
    title: "Pi Deck UI stopped",
    message: "The Pi Deck interface could not recover automatically.",
    detail: `Main-process work is still owned by Pi Deck (${details}). Recover the UI, or stop work and quit safely. Unsent drafts may be lost.`,
    buttons: ["Recover UI", "Stop Work and Quit"],
    defaultId: 0,
    cancelId: 0,
    noLink: true,
  };
  const window = mainWindow;
  const result =
    window !== undefined && !window.isDestroyed()
      ? await dialog.showMessageBox(window, options)
      : await dialog.showMessageBox(options);
  return result.response === 1 ? "quit" : "recover";
}

async function reloadMainRenderer(): Promise<boolean> {
  const window = mainWindow;
  if (
    window === undefined ||
    window.isDestroyed() ||
    window.webContents.isDestroyed()
  ) {
    return false;
  }
  let finished: (() => void) | undefined;
  let gone: (() => void) | undefined;
  const loaded = new Promise<boolean>((resolve) => {
    finished = () => resolve(true);
    gone = () => resolve(false);
    window.webContents.once("did-finish-load", finished);
    window.webContents.once("render-process-gone", gone);
    try {
      window.webContents.reload();
    } catch {
      resolve(false);
    }
  });
  try {
    return await withTimeoutResult(loaded, 10_000, false);
  } finally {
    if (finished !== undefined)
      window.webContents.removeListener("did-finish-load", finished);
    if (gone !== undefined)
      window.webContents.removeListener("render-process-gone", gone);
  }
}

async function recreateMainWindowAfterCrash(): Promise<void> {
  // This synchronous fence and create are one event-loop turn: once cleanup is
  // pending, no replacement BrowserWindow can be allocated behind it.
  if (appLifecycle.isStopping) return;
  const oldWindow = mainWindow;
  const replacement = createMainWindow();
  oldWindow?.destroy();
  const loaded = new Promise<boolean>((resolve) => {
    replacement.webContents.once("did-finish-load", () => resolve(true));
    replacement.webContents.once("render-process-gone", () => resolve(false));
  });
  const ready = await withTimeoutResult(loaded, 10_000, false);
  if (appLifecycle.isStopping) {
    if (!replacement.isDestroyed()) replacement.destroy();
    return;
  }
  if (!ready) {
    throw new Error("The replacement renderer did not become ready.");
  }
}

export const __testing = {
  configureWorkspaceListing(options: {
    projectStore: ProjectStore;
    workspaceStore: WorkspaceStore;
    workspaceUsageStore: WorkspaceUsageStore;
    forkCleanupJournal: ForkCleanupJournal;
  }): () => void {
    const previous = {
      projectStore,
      workspaceStore,
      workspaceUsageStore,
      forkCleanupJournal,
    };
    projectStore = options.projectStore;
    workspaceStore = options.workspaceStore;
    workspaceUsageStore = options.workspaceUsageStore;
    forkCleanupJournal = options.forkCleanupJournal;
    return () => {
      projectStore = previous.projectStore;
      workspaceStore = previous.workspaceStore;
      workspaceUsageStore = previous.workspaceUsageStore;
      forkCleanupJournal = previous.forkCleanupJournal;
    };
  },
  listWorkspaceChatSessions,
};

app.on("before-quit", (event) => {
  if (appLifecycle.allowsExit) return;
  // Every external request remains blocked behind the same dialog/cleanup
  // transaction. Only requestFinalQuit re-enters after the barrier completes.
  event.preventDefault();
  void appLifecycle.requestQuit("application");
});

app.on("window-all-closed", () => {
  // Pi Deck owns local agent subprocesses. Closing the last window should end
  // the app and trigger before-quit cleanup on macOS too, rather than leaving
  // real/fake Pi workers running in the background.
  app.quit();
});

if (
  !(
    process.env.NODE_ENV === "test" &&
    (process.env.PI_DECK_MAIN_TEST_IMPORT === "1" ||
      process.env.PI_DECK_SKIP_BOOTSTRAP_FOR_TESTS === "1")
  )
) {
  bootstrap().catch((error: unknown) => {
    const message =
      error instanceof Error ? (error.stack ?? error.message) : String(error);
    diagnostics?.recordError(`Fatal startup error: ${message}`);
    console.error(message);
    // Keep the metadata lease held until the normal quit cleanup barrier closes
    // workers/workflow runtimes and releases ownership. Releasing here would let a
    // second process acquire PI_DECK_HOME while this failed startup is still alive.
    void appLifecycle.requestQuit("application", { confirmed: true });
  });
}
export const __taskSessionPlannerTestHooks = {
  configurePlannerRuntime(options: {
    adapter: SinglePiAdapter;
    workspaceUsageStore: WorkspaceUsageStore;
    parentId: string;
    cwd: string;
    workspaceId: string;
    sessionFile: string;
    mode?: ChatBackendMode;
    onPlannerWorkerCreated?: (
      worker: ReturnType<SinglePiAdapter["createWorker"]>,
    ) => void;
  }): void {
    chatAdapter = options.adapter;
    chatWorkerCapacity = new WorkerCapacity(() =>
      options.adapter.workerCount(),
    );
    workspaceUsageStore = options.workspaceUsageStore;
    taskSessionPlannerWorkerObserver = options.onPlannerWorkerCreated;
    chatRuntimeIds.add(options.parentId);
    chatRuntimeModes.set(options.parentId, options.mode ?? "fake");
    chatWorkerCwds.set(options.parentId, options.cwd);
    chatRuntimeWorkspaceIds.set(options.parentId, options.workspaceId);
    chatRuntimeSessionFiles.set(options.parentId, options.sessionFile);
    taskSessionOrchestrator = {
      state: () => ({ mode: "parallel" }),
      removeParent: async () => undefined,
    } as unknown as NonNullable<typeof taskSessionOrchestrator>;
  },
  clearPlannerUsageOwnership(parentId: string): void {
    chatRuntimeWorkspaceIds.delete(parentId);
    chatRuntimeSessionFiles.delete(parentId);
  },
  async resetPlannerRuntime(parentId: string): Promise<void> {
    await cancelTaskSessionPlanners(parentId);
    taskSessionPlannerRuns.delete(parentId);
    chatRuntimeIds.delete(parentId);
    chatRuntimeModes.delete(parentId);
    chatWorkerCwds.delete(parentId);
    chatRuntimeWorkspaceIds.delete(parentId);
    chatRuntimeSessionFiles.delete(parentId);
    chatRuntimeProjectIds.delete(parentId);
    taskSessionOrchestrator = undefined;
    taskSessionPlannerWorkerObserver = undefined;
    chatAdapter = undefined;
    chatWorkerCapacity = undefined;
    workspaceUsageStore = undefined;
  },
  planTaskSession,
  runTaskSessionPlanner,
  cancelPlannerRuntime: cancelTaskSessionPlanners,
  closePlannerParent(parentId: string): Promise<void> {
    const adapter = chatAdapter;
    if (adapter === undefined) {
      throw new Error("Planner test runtime is not attached.");
    }
    return closeAttachedChatRuntime(adapter, parentId);
  },
};

// Subscriptions belong to a specific renderer webContents and retain the
// workspace authorized at registration. They are never a global run-ID list.
const graphRunSubscriptions = new WorkflowGraphSubscriptions();
function emitCanonicalWorkflowRunEvent(run: WorkflowRunEnvelope): void {
  mainWindow?.webContents.send(ipcChannels.canonicalWorkflowEvent, {
    type: "workflow_occurrence_run_updated",
    run,
  });
  // Full run envelopes remain a compatibility event; graph events are sent to
  // every authorized subscriber, including auxiliary windows.
  graphRunSubscriptions.publish(
    run,
    deriveWorkflowGraphSnapshot(run.definition, run),
    (senderId) => webContents.fromId(senderId),
  );
}

async function getMultitaskSupervisor(
  runtimeId: string,
): Promise<NonNullable<typeof multitaskSupervisor>> {
  const adapter = chatAdapter;
  const supervisor = multitaskSupervisor;
  if (
    adapter === undefined ||
    supervisor === undefined ||
    !chatRuntimeIds.has(runtimeId) ||
    !adapter.hasRuntime(runtimeId)
  ) {
    throw new Error(`Chat runtime is no longer attached: ${runtimeId}`);
  }
  // state() also verifies that this is an attached parent, rather than a child.
  supervisor.state(runtimeId);
  return supervisor;
}

function isMultitaskMode(
  runtimeId: string,
  mode: "parallel" | "sequential",
): boolean {
  try {
    return multitaskSupervisor?.mode(runtimeId) === mode;
  } catch {
    return false;
  }
}

async function reconcileMultitaskRuntime(
  runtimeId: string,
  sessionFile: unknown,
): Promise<void> {
  if (typeof sessionFile !== "string") return;
  const canonical = await canonicalSessionFilePath(sessionFile);
  chatRuntimeSessionFiles.set(runtimeId, canonical);
  const saved = taskSessionStateStore?.get(canonical);
  const savedSettings = taskSessionStateStore?.getSettings(canonical);
  if (savedSettings) taskSessionSettings.set(runtimeId, savedSettings);
  const orchestrator = taskSessionOrchestrator;
  if (orchestrator) {
    try {
      orchestrator.addParent(runtimeId, {
        mode: saved?.mode ?? "sequential",
        ...(taskSessionSettings.has(runtimeId)
          ? { workerSettings: taskSessionSettings.get(runtimeId)! }
          : {}),
      });
    } catch {
      /* registered at worker creation */
    }
    // Recovery only marks retained private work interrupted; it never starts it.
    if (
      multitaskRuntimeResumeGuard.claim(runtimeId, saved !== undefined) &&
      saved
    ) {
      orchestrator.restore(runtimeId, saved);
    }
  }
  // The authenticated bridge remains independent transport coverage.
  const legacySaved = multitaskStateStore?.get(canonical);
  const supervisor = multitaskSupervisor;
  if (supervisor) {
    try {
      supervisor.addParent(runtimeId, {
        mode: legacySaved?.mode ?? "sequential",
        maxQueuedTasks: 100,
      });
    } catch {
      /* registered */
    }
    if (
      multitaskRuntimeResumeGuard.claim(
        `${runtimeId}:legacy`,
        legacySaved !== undefined,
      ) &&
      legacySaved
    ) {
      await supervisor.resume(runtimeId, legacySaved);
    }
  }
}

function taskSessionState(
  runtimeId: string,
): z.infer<typeof multitaskStateEventSchema> {
  const state = getTaskSessionOrchestrator(runtimeId).state(runtimeId);
  const usedTaskNumbers = new Set(state.tasks.map((task) => task.taskNumber));
  let legacyTasks: Array<
    z.infer<typeof multitaskStateEventSchema>["tasks"][number]
  > = [];
  try {
    legacyTasks = (multitaskSupervisor?.state(runtimeId).tasks ?? []).map(
      (task) => {
        let taskNumber = task.number;
        while (usedTaskNumbers.has(taskNumber)) taskNumber += 1_000_000;
        usedTaskNumbers.add(taskNumber);
        const lifecycle =
          task.status === "waiting-input"
            ? "waiting-parent"
            : task.status === "cancelled"
              ? "interrupted"
              : task.status;
        return {
          taskNumber,
          generatedName: task.name,
          brief: task.name,
          lifecycle,
          attempt: 1,
          elapsedMs: 0,
        };
      },
    );
  } catch {
    // The compatibility bridge may already be detached from this parent.
  }
  const legacyActiveCount = legacyTasks.filter((task) =>
    ["starting", "running", "retrying", "waiting-parent"].includes(
      task.lifecycle,
    ),
  ).length;
  return multitaskStateEventSchema.parse({
    runtimeId,
    mode: state.mode,
    settings: fromTaskSessionSettings(taskSessionSettings.get(runtimeId)),
    activeCount: state.activeCount + legacyActiveCount,
    activeLimit: state.activeLimit,
    tasks: [...state.tasks, ...legacyTasks],
  });
}

function runtimeModelSelection(
  state: PiState,
): { provider: string; modelId: string } | undefined {
  if (
    state.model &&
    typeof state.model === "object" &&
    !Array.isArray(state.model)
  ) {
    const provider = (state.model as { provider?: unknown }).provider;
    const modelId = (state.model as { id?: unknown }).id;
    if (typeof provider === "string" && typeof modelId === "string")
      return { provider, modelId };
  }
  return typeof state.provider === "string" && typeof state.model === "string"
    ? { provider: state.provider, modelId: state.model }
    : undefined;
}

function decodeTaskSessionModel(
  value: string | undefined,
): { provider: string; modelId: string } | undefined {
  if (!value) return undefined;
  try {
    const parsed: unknown = JSON.parse(value);
    if (
      parsed &&
      typeof parsed === "object" &&
      typeof (parsed as { provider?: unknown }).provider === "string" &&
      typeof (parsed as { modelId?: unknown }).modelId === "string"
    )
      return parsed as { provider: string; modelId: string };
  } catch {
    // Migrate the initial provider:model persisted representation.
  }
  const separator = value.indexOf(":");
  return separator > 0
    ? {
        provider: value.slice(0, separator),
        modelId: value.slice(separator + 1),
      }
    : undefined;
}

function fromTaskSessionSettings(
  settings: TaskSessionWorkerSettings | undefined,
): { model?: { provider: string; modelId: string }; thinkingLevel?: string } {
  const model = decodeTaskSessionModel(settings?.model);
  return {
    ...(model ? { model } : {}),
    ...(settings?.thinkingLevel
      ? { thinkingLevel: settings.thinkingLevel }
      : {}),
  };
}

function emitTaskSessionState(runtimeId: string): void {
  let state: z.infer<typeof multitaskStateEventSchema>;
  try {
    state = taskSessionState(runtimeId);
  } catch {
    return;
  }
  if (
    mainWindow &&
    !mainWindow.isDestroyed() &&
    !mainWindow.webContents.isDestroyed()
  )
    mainWindow.webContents.send(ipcChannels.multitaskState, state);
}

async function persistTaskSession(runtimeId: string): Promise<void> {
  const sessionFile = chatRuntimeSessionFiles.get(runtimeId);
  const orchestrator = taskSessionOrchestrator;
  if (sessionFile && orchestrator)
    await taskSessionStateStore?.set(
      sessionFile,
      orchestrator.exportState(runtimeId),
    );
}

async function persistMultitaskSupervisor(runtimeId: string): Promise<void> {
  const sessionFile = chatRuntimeSessionFiles.get(runtimeId);
  if (sessionFile && multitaskSupervisor)
    await multitaskStateStore?.set(
      sessionFile,
      multitaskSupervisor.exportState(runtimeId),
    );
}
