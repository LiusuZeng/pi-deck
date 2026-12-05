import { contextBridge, ipcRenderer, webUtils } from "electron";
import { z, type ZodType } from "zod";
import {
  apiResponseSchema,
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
  chatPromptRequestSchema,
  chatResumeSessionRequestSchema,
  chatRespondToExtensionUiRequestSchema,
  chatSetModelRequestSchema,
  chatSetThinkingRequestSchema,
  chatRuntimeEventSchema,
  chatRuntimeStatusRequestSchema,
  chatRuntimeStatusSchema,
  chatCreateSessionRequestSchema,
  chatSnapshotRequestSchema,
  chatSnapshotSchema,
  diagnosticsSummarySchema,
  ipcChannels,
  multitaskModeRequestSchema,
  openPiCodexLoginResultSchema,
  multitaskModeUpdateRequestSchema,
  multitaskSettingsRequestSchema,
  multitaskSettingsSchema,
  multitaskSettingsUpdateRequestSchema,
  multitaskStateEventSchema,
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
  workspaceRemoveSessionRequestSchema,
  workspaceRenameSessionRequestSchema,
  workspaceRestoreSessionRequestSchema,
  workspaceRestoreRequestSchema,
  workspaceSelectRequestSchema,
  workspaceSessionMutationResultSchema,
  workspaceUpdateRequestSchema,
  workspaceUsageRequestSchema,
  workspaceUsageResultSchema,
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
  workflowGraphEventSchema,
  workflowGraphSnapshotRequestSchema,
  workflowGraphSnapshotSchema,
  workflowGraphSubscriptionRequestSchema,
  workflowCreateRequestSchema,
  workflowListRequestSchema,
  workflowScopedDefinitionSchema,
  workflowRunEnvelopeSchema,
  workflowUpdateRequestSchema,
} from "../shared/agentWorkflowSchemas.js";
import type {
  AppSettingsPatch,
  AttachmentAssignOwnerRequest,
  AttachmentImportImageRequest,
  AttachmentReleaseOwnerRequest,
  AttachmentReleaseRequest,
  ChatCreateSessionRequest,
  ChatInterventionRequest,
  ChatListSessionsResult,
  ChatPromptRequest,
  ChatPromptDeliveryResult,
  ChatRespondToExtensionUiRequest,
  ChatRuntimeEvent,
  CanonicalWorkflowStartResult,
  MultitaskModeRequest,
  MultitaskModeUpdateRequest,
  MultitaskSettingsRequest,
  MultitaskSettingsUpdateRequest,
  MultitaskStateEvent,
  PiDeckApi,
  SavedAnswerListRequest,
  SavedAnswerReadRequest,
  SavedAnswerReviewRequest,
  SavedAnswerRevealRequest,
  SavedAnswerSaveRequest,
  WorkspaceAddSessionRequest,
  WorkspaceArchiveSessionRequest,
  WorkspaceCreateRequest,
  WorkspaceListSessionsRequest,
  WorkspaceMoveSessionRequest,
  WorkspaceRemoveSessionRequest,
  WorkspaceRenameSessionRequest,
  WorkspaceRestoreSessionRequest,
  WorkspaceUpdateRequest,
  WorkspaceUsageRequest,
  WorkflowApproveGateRequest,
  WorkflowRetryConditionRequest,
  WorkflowOverrideConditionRequest,
  WorkflowCreateRequest,
  WorkflowCreateTemplateRequest,
  WorkflowListRequest,
  WorkflowUpdateRequest,
  WorkflowStartRunRequest,
  WorkflowUpdateTemplateRequest,
  WorkflowEvent,
} from "../shared/types.js";

function throwIpcError(errorPayload: {
  code: string;
  message: string;
  deliveryStatus?: "unknown" | undefined;
}): never {
  const error = new Error(errorPayload.message) as Error & {
    deliveryStatus?: "unknown";
  };
  error.name = errorPayload.code;
  if (errorPayload.deliveryStatus === "unknown") {
    error.deliveryStatus = "unknown";
  }
  throw error;
}

async function invokeValidated<TRequest, TResponse>(options: {
  channel: string;
  request: TRequest;
  responseSchema: ZodType<TResponse>;
}): Promise<TResponse> {
  const rawResponse: unknown = await ipcRenderer.invoke(
    options.channel,
    options.request,
  );
  const response = apiResponseSchema(options.responseSchema).parse(rawResponse);

  if (!response.ok) {
    throwIpcError(response.error);
  }

  return response.data;
}

function shouldHideAttachedSessionIdsForTest(): boolean {
  return (
    process.env.PI_DECK_E2E_TEST === "1" &&
    process.env.PI_DECK_TEST_HIDE_ATTACHED_SESSION_IDS === "1"
  );
}

async function listChatSessionsForRenderer(request?: {
  workspaceId?: string;
  projectId?: string;
}): Promise<ChatListSessionsResult> {
  const result = await invokeValidated({
    channel: ipcChannels.chatListSessions,
    request: chatListSessionsRequestSchema.parse(request),
    responseSchema: chatListSessionsResultSchema,
  });
  // This deliberately narrow E2E fault simulates a stale renderer-side list
  // response. It runs only with both test flags and parses the transformed
  // response again; the destructive command remains the real, validated IPC.
  if (!shouldHideAttachedSessionIdsForTest()) return result;
  return chatListSessionsResultSchema.parse({
    ...result,
    sessions: result.sessions.map(
      ({ attachedRuntimeId: _attached, ...session }) => session,
    ),
  });
}

/**
 * Context bridge promise rejections serialize Error objects down to their
 * message, dropping custom fields such as `deliveryStatus`. Return the
 * schema-validated uncertain-receipt outcome instead, while ordinary failures
 * keep the established rejection contract.
 */
async function invokeCanonicalWorkflowStart(
  request: unknown,
): Promise<CanonicalWorkflowStartResult> {
  try {
    const rawResponse: unknown = await ipcRenderer.invoke(
      ipcChannels.canonicalWorkflowStartRun,
      request,
    );
    const response = apiResponseSchema(workflowRunEnvelopeSchema).parse(
      rawResponse,
    );
    if (response.ok)
      return { status: "started", id: response.data.id, run: response.data };
    if (response.error.code === "WORKFLOW_START_NOT_ACCEPTED") {
      return { status: "notAccepted", message: response.error.message };
    }
    return { status: "unknown", message: response.error.message };
  } catch (error) {
    return {
      status: "unknown",
      message:
        error instanceof Error
          ? error.message
          : "Unable to confirm whether the workflow started.",
    };
  }
}

async function invokeDeliveryAwareChatCommand(
  channel: string,
  request: unknown,
): Promise<ChatPromptDeliveryResult> {
  const rawResponse: unknown = await ipcRenderer.invoke(channel, request);
  const response = apiResponseSchema(z.void()).parse(rawResponse);
  if (response.ok) return undefined;
  if (response.error.deliveryStatus === "unknown") {
    return { deliveryStatus: "unknown", message: response.error.message };
  }
  throwIpcError(response.error);
}

const api: PiDeckApi = Object.freeze({
  app: Object.freeze({
    getVersion: () =>
      invokeValidated({
        channel: ipcChannels.appGetVersion,
        request: undefined,
        responseSchema: z.string(),
      }),
    getDiagnosticsSummary: () =>
      invokeValidated({
        channel: ipcChannels.appGetDiagnosticsSummary,
        request: undefined,
        responseSchema: diagnosticsSummarySchema,
      }),
    getBootstrapState: () =>
      invokeValidated({
        channel: ipcChannels.appGetBootstrapState,
        request: undefined,
        responseSchema: appBootstrapStateSchema,
      }),
    openPiCodexLogin: () =>
      invokeValidated({
        channel: ipcChannels.appOpenPiCodexLogin,
        request: undefined,
        responseSchema: openPiCodexLoginResultSchema,
      }),
  }),
  settings: Object.freeze({
    get: () =>
      invokeValidated({
        channel: ipcChannels.settingsGet,
        request: undefined,
        responseSchema: appSettingsSchema,
      }),
    update: (patch: AppSettingsPatch) =>
      invokeValidated({
        channel: ipcChannels.settingsUpdate,
        request: appSettingsPatchSchema.parse(patch),
        responseSchema: appSettingsSchema,
      }),
  }),
  chat: Object.freeze({
    getSnapshot: (request?: { runtimeId?: string }) =>
      invokeValidated({
        channel: ipcChannels.chatGetSnapshot,
        request: chatSnapshotRequestSchema.parse(request),
        responseSchema: chatSnapshotSchema,
      }),
    getRuntimeStatus: (request: { runtimeId: string }) =>
      invokeValidated({
        channel: ipcChannels.chatGetRuntimeStatus,
        request: chatRuntimeStatusRequestSchema.parse(request),
        responseSchema: chatRuntimeStatusSchema,
      }),
    listSessions: (request?: { workspaceId?: string; projectId?: string }) =>
      listChatSessionsForRenderer(request),
    resumeSession: (request: {
      workspaceId?: string;
      projectId?: string;
      sessionFile: string;
    }) =>
      invokeValidated({
        channel: ipcChannels.chatResumeSession,
        request: chatResumeSessionRequestSchema.parse(request),
        responseSchema: chatSnapshotSchema,
      }),
    forkSession: (request: { workspaceId: string; sessionFile: string }) =>
      invokeValidated({
        channel: ipcChannels.chatForkSession,
        request: chatForkSessionRequestSchema.parse(request),
        responseSchema: chatSnapshotSchema,
      }),
    deleteSession: (request: {
      workspaceId?: string;
      projectId?: string;
      sessionFile: string;
    }) =>
      invokeValidated({
        channel: ipcChannels.chatDeleteSession,
        request: chatDeleteSessionRequestSchema.parse(request),
        responseSchema: chatDeleteSessionResultSchema,
      }),
    deleteAllSessions: (request?: {
      workspaceId?: string;
      projectId?: string;
    }) =>
      invokeValidated({
        channel: ipcChannels.chatDeleteAllSessions,
        request: chatDeleteAllSessionsRequestSchema.parse(request),
        responseSchema: chatDeleteAllSessionsResultSchema,
      }),
    listModels: (request: {
      runtimeId?: string;
      workspaceId?: string;
      projectId?: string;
    }) =>
      invokeValidated({
        channel: ipcChannels.chatListModels,
        request: chatListModelsRequestSchema.parse(request),
        responseSchema: chatListModelsResultSchema,
      }),
    listCommands: (request: { runtimeId: string }) =>
      invokeValidated({
        channel: ipcChannels.chatListCommands,
        request: chatListCommandsRequestSchema.parse(request),
        responseSchema: chatListCommandsResultSchema,
      }),
    setModel: (request: {
      runtimeId: string;
      provider: string;
      modelId: string;
    }) =>
      invokeValidated({
        channel: ipcChannels.chatSetModel,
        request: chatSetModelRequestSchema.parse(request),
        responseSchema: chatSnapshotSchema,
      }),
    setThinking: (request: { runtimeId: string; level: string }) =>
      invokeValidated({
        channel: ipcChannels.chatSetThinking,
        request: chatSetThinkingRequestSchema.parse(request),
        responseSchema: chatSnapshotSchema,
      }),
    prompt: (request: ChatPromptRequest) =>
      invokeDeliveryAwareChatCommand(
        ipcChannels.chatPrompt,
        chatPromptRequestSchema.parse(request),
      ),
    steer: (request: ChatInterventionRequest) =>
      invokeDeliveryAwareChatCommand(
        ipcChannels.chatSteer,
        chatInterventionRequestSchema.parse(request),
      ),
    followUp: (request: ChatInterventionRequest) =>
      invokeDeliveryAwareChatCommand(
        ipcChannels.chatFollowUp,
        chatInterventionRequestSchema.parse(request),
      ),
    abort: (request: { runtimeId: string }) =>
      invokeValidated({
        channel: ipcChannels.chatAbort,
        request: chatAbortRequestSchema.parse(request),
        responseSchema: z.void(),
      }),
    respondToExtensionUi: (request: ChatRespondToExtensionUiRequest) =>
      invokeValidated({
        channel: ipcChannels.chatRespondToExtensionUi,
        request: chatRespondToExtensionUiRequestSchema.parse(request),
        responseSchema: z.void(),
      }),
    closeSession: (request: { runtimeId: string }) =>
      invokeValidated({
        channel: ipcChannels.chatCloseSession,
        request: chatCloseSessionRequestSchema.parse(request),
        responseSchema: z.void(),
      }),
    createSession: (request?: ChatCreateSessionRequest) =>
      invokeValidated({
        channel: ipcChannels.chatCreateSession,
        request: chatCreateSessionRequestSchema.parse(request),
        responseSchema: chatSnapshotSchema,
      }),
    reset: () =>
      invokeValidated({
        channel: ipcChannels.chatReset,
        request: undefined,
        responseSchema: chatSnapshotSchema,
      }),
    onEvent: (listener: (event: ChatRuntimeEvent) => void) => {
      const wrapped = (_event: Electron.IpcRendererEvent, payload: unknown) => {
        const parsed = chatRuntimeEventSchema.safeParse(payload);
        if (!parsed.success) {
          console.warn("Dropping invalid chat IPC event", parsed.error);
          return;
        }
        // Paired with the schema-validated stale-list response above, this
        // E2E-only fault models a renderer that missed the attached-runtime
        // update. Main still receives real destructive IPC and returns its
        // validated partial result.
        if (shouldHideAttachedSessionIdsForTest()) return;
        listener(parsed.data);
      };
      ipcRenderer.on(ipcChannels.chatEvent, wrapped);
      return () => {
        ipcRenderer.off(ipcChannels.chatEvent, wrapped);
      };
    },
  }),
  multitask: Object.freeze({
    getMode: (request: MultitaskModeRequest) =>
      invokeValidated({
        channel: ipcChannels.multitaskGetMode,
        request: multitaskModeRequestSchema.parse(request),
        responseSchema: multitaskStateEventSchema,
      }),
    updateMode: (request: MultitaskModeUpdateRequest) =>
      invokeValidated({
        channel: ipcChannels.multitaskUpdateMode,
        request: multitaskModeUpdateRequestSchema.parse(request),
        responseSchema: multitaskStateEventSchema,
      }),
    getSettings: (request: MultitaskSettingsRequest) =>
      invokeValidated({
        channel: ipcChannels.multitaskGetSettings,
        request: multitaskSettingsRequestSchema.parse(request),
        responseSchema: multitaskSettingsSchema,
      }),
    updateSettings: (request: MultitaskSettingsUpdateRequest) =>
      invokeValidated({
        channel: ipcChannels.multitaskUpdateSettings,
        request: multitaskSettingsUpdateRequestSchema.parse(request),
        responseSchema: multitaskSettingsSchema,
      }),
    onState: (listener: (event: MultitaskStateEvent) => void) => {
      const wrapped = (_event: Electron.IpcRendererEvent, payload: unknown) => {
        const parsed = multitaskStateEventSchema.safeParse(payload);
        if (!parsed.success) {
          console.warn("Dropping invalid multitask IPC event", parsed.error);
          return;
        }
        listener(parsed.data);
      };
      ipcRenderer.on(ipcChannels.multitaskState, wrapped);
      return () => {
        ipcRenderer.off(ipcChannels.multitaskState, wrapped);
      };
    },
  }),
  projects: Object.freeze({
    list: () =>
      invokeValidated({
        channel: ipcChannels.projectList,
        request: undefined,
        responseSchema: projectListResultSchema,
      }),
    getActive: () =>
      invokeValidated({
        channel: ipcChannels.projectGetActive,
        request: undefined,
        responseSchema: projectListResultSchema,
      }),
    select: (request: { projectId: string }) =>
      invokeValidated({
        channel: ipcChannels.projectSelect,
        request: projectSelectRequestSchema.parse(request),
        responseSchema: projectListResultSchema,
      }),
    pickProject: () =>
      invokeValidated({
        channel: ipcChannels.projectPickFolder,
        request: undefined,
        responseSchema: pickProjectResultSchema,
      }),
  }),
  workspaces: Object.freeze({
    list: () =>
      invokeValidated({
        channel: ipcChannels.workspaceList,
        request: undefined,
        responseSchema: workspaceListResultSchema,
      }),
    getActive: () =>
      invokeValidated({
        channel: ipcChannels.workspaceGetActive,
        request: undefined,
        responseSchema: workspaceListResultSchema,
      }),
    create: (request: WorkspaceCreateRequest) =>
      invokeValidated({
        channel: ipcChannels.workspaceCreate,
        request: workspaceCreateRequestSchema.parse(request),
        responseSchema: workspaceListResultSchema,
      }),
    update: (request: WorkspaceUpdateRequest) =>
      invokeValidated({
        channel: ipcChannels.workspaceUpdate,
        request: workspaceUpdateRequestSchema.parse(request),
        responseSchema: workspaceListResultSchema,
      }),
    select: (request: { workspaceId: string }) =>
      invokeValidated({
        channel: ipcChannels.workspaceSelect,
        request: workspaceSelectRequestSchema.parse(request),
        responseSchema: workspaceListResultSchema,
      }),
    archive: (request: { workspaceId: string }) =>
      invokeValidated({
        channel: ipcChannels.workspaceArchive,
        request: workspaceArchiveRequestSchema.parse(request),
        responseSchema: workspaceListResultSchema,
      }),
    restore: (request: { workspaceId: string }) =>
      invokeValidated({
        channel: ipcChannels.workspaceRestore,
        request: workspaceRestoreRequestSchema.parse(request),
        responseSchema: workspaceListResultSchema,
      }),
    addSession: (request: WorkspaceAddSessionRequest) =>
      invokeValidated({
        channel: ipcChannels.workspaceAddSession,
        request: workspaceAddSessionRequestSchema.parse(request),
        responseSchema: workspaceSessionMutationResultSchema,
      }),
    moveSession: (request: WorkspaceMoveSessionRequest) =>
      invokeValidated({
        channel: ipcChannels.workspaceMoveSession,
        request: workspaceMoveSessionRequestSchema.parse(request),
        responseSchema: workspaceSessionMutationResultSchema,
      }),
    removeSession: (request: WorkspaceRemoveSessionRequest) =>
      invokeValidated({
        channel: ipcChannels.workspaceRemoveSession,
        request: workspaceRemoveSessionRequestSchema.parse(request),
        responseSchema: workspaceSessionMutationResultSchema,
      }),
    renameSession: (request: WorkspaceRenameSessionRequest) =>
      invokeValidated({
        channel: ipcChannels.workspaceRenameSession,
        request: workspaceRenameSessionRequestSchema.parse(request),
        responseSchema: workspaceSessionMutationResultSchema,
      }),
    archiveSession: (request: WorkspaceArchiveSessionRequest) =>
      invokeValidated({
        channel: ipcChannels.workspaceArchiveSession,
        request: workspaceArchiveSessionRequestSchema.parse(request),
        responseSchema: workspaceSessionMutationResultSchema,
      }),
    restoreSession: (request: WorkspaceRestoreSessionRequest) =>
      invokeValidated({
        channel: ipcChannels.workspaceRestoreSession,
        request: workspaceRestoreSessionRequestSchema.parse(request),
        responseSchema: workspaceSessionMutationResultSchema,
      }),
    listSessions: (request: WorkspaceListSessionsRequest) =>
      invokeValidated({
        channel: ipcChannels.workspaceListSessions,
        request: workspaceListSessionsRequestSchema.parse(request),
        responseSchema: chatListSessionsResultSchema,
      }),
    getUsage: (request: WorkspaceUsageRequest) =>
      invokeValidated({
        channel: ipcChannels.workspaceGetUsage,
        request: workspaceUsageRequestSchema.parse(request),
        responseSchema: workspaceUsageResultSchema,
      }),
    listUnassignedSessions: () =>
      invokeValidated({
        channel: ipcChannels.workspaceListUnassignedSessions,
        request: undefined,
        responseSchema: chatListSessionsResultSchema,
      }),
  }),
  savedAnswers: Object.freeze({
    save: (request: SavedAnswerSaveRequest) =>
      invokeValidated({
        channel: ipcChannels.savedAnswersSave,
        request: savedAnswerSaveRequestSchema.parse(request),
        responseSchema: savedAnswerSummarySchema,
      }),
    list: (request: SavedAnswerListRequest) =>
      invokeValidated({
        channel: ipcChannels.savedAnswersList,
        request: savedAnswerListRequestSchema.parse(request),
        responseSchema: savedAnswerListResultSchema,
      }),
    read: (request: SavedAnswerReadRequest) =>
      invokeValidated({
        channel: ipcChannels.savedAnswersRead,
        request: savedAnswerReadRequestSchema.parse(request),
        responseSchema: savedAnswerDetailSchema,
      }),
    review: (request: SavedAnswerReviewRequest) =>
      invokeValidated({
        channel: ipcChannels.savedAnswersReview,
        request: savedAnswerReviewRequestSchema.parse(request),
        responseSchema: savedAnswerDetailSchema,
      }),
    reveal: (request: SavedAnswerRevealRequest) =>
      invokeValidated({
        channel: ipcChannels.savedAnswersReveal,
        request: savedAnswerRevealRequestSchema.parse(request),
        responseSchema: savedAnswerRevealResultSchema,
      }),
  }),
  workflows: Object.freeze({
    listWorkflows: (request: WorkflowListRequest) =>
      invokeValidated({
        channel: ipcChannels.workflowListWorkflows,
        request: workflowListRequestSchema.parse(request),
        responseSchema: workflowScopedDefinitionSchema.array(),
      }),
    createWorkflow: (request: WorkflowCreateRequest) =>
      invokeValidated({
        channel: ipcChannels.workflowCreateWorkflow,
        request: workflowCreateRequestSchema.parse(request),
        responseSchema: workflowScopedDefinitionSchema,
      }),
    updateWorkflow: (request: WorkflowUpdateRequest) =>
      invokeValidated({
        channel: ipcChannels.workflowUpdateWorkflow,
        request: workflowUpdateRequestSchema.parse(request),
        responseSchema: workflowScopedDefinitionSchema,
      }),
    canonicalListRuns: (request?: { workspaceId?: string }) =>
      invokeValidated({
        channel: ipcChannels.canonicalWorkflowListRuns,
        request: canonicalWorkflowListRunsRequestSchema.parse(request),
        responseSchema: workflowRunEnvelopeSchema.array(),
      }),
    canonicalGetRun: (request: { runId: string }) =>
      invokeValidated({
        channel: ipcChannels.canonicalWorkflowGetRun,
        request: canonicalWorkflowGetRunRequestSchema.parse(request),
        responseSchema: workflowRunEnvelopeSchema,
      }),
    graphGetSnapshot: (request: { runId: string }) =>
      invokeValidated({
        channel: ipcChannels.workflowGraphGetSnapshot,
        request: workflowGraphSnapshotRequestSchema.parse(request),
        responseSchema: workflowGraphSnapshotSchema,
      }),
    graphSubscribe: (request: { runId: string }) =>
      invokeValidated({
        channel: ipcChannels.workflowGraphSubscribe,
        request: workflowGraphSubscriptionRequestSchema.parse(request),
        responseSchema: z.void(),
      }),
    graphUnsubscribe: (request: { runId: string }) =>
      invokeValidated({
        channel: ipcChannels.workflowGraphUnsubscribe,
        request: workflowGraphSubscriptionRequestSchema.parse(request),
        responseSchema: z.void(),
      }),
    onGraphEvent: (
      listener: (
        event: import("../shared/agentWorkflowSchemas.js").WorkflowGraphEvent,
      ) => void,
    ) => {
      const wrapped = (_event: Electron.IpcRendererEvent, payload: unknown) => {
        const parsed = workflowGraphEventSchema.safeParse(payload);
        if (parsed.success) listener(parsed.data);
      };
      ipcRenderer.on(ipcChannels.workflowGraphEvent, wrapped);
      return () => ipcRenderer.off(ipcChannels.workflowGraphEvent, wrapped);
    },
    canonicalStartRun: (request: {
      workflowId: string;
      workspaceId: string;
      inputs?: Record<string, string>;
    }) =>
      invokeCanonicalWorkflowStart(
        canonicalWorkflowStartRunRequestSchema.parse(request),
      ),
    canonicalStopRun: (request: { runId: string; expectedRevision: number }) =>
      invokeValidated({
        channel: ipcChannels.canonicalWorkflowStopRun,
        request: canonicalWorkflowStopRunRequestSchema.parse(request),
        responseSchema: workflowRunEnvelopeSchema,
      }),
    canonicalGetShutdownStatus: (request: { runId: string }) =>
      invokeValidated({
        channel: ipcChannels.canonicalWorkflowGetShutdownStatus,
        request: workflowShutdownStatusRequestSchema.parse(request),
        responseSchema: workflowShutdownStatusSchema,
      }),
    canonicalRetryShutdown: (request: { runId: string }) =>
      invokeValidated({
        channel: ipcChannels.canonicalWorkflowRetryShutdown,
        request: workflowShutdownStatusRequestSchema.parse(request),
        responseSchema: workflowShutdownStatusSchema,
      }),
    canonicalRetryOccurrence: (request: {
      runId: string;
      occurrenceId: string;
      expectedRevision: number;
    }) =>
      invokeValidated({
        channel: ipcChannels.canonicalWorkflowRetryOccurrence,
        request: canonicalWorkflowRetryOccurrenceRequestSchema.parse(request),
        responseSchema: workflowRunEnvelopeSchema,
      }),
    canonicalAnswerHuman: (request: {
      runId: string;
      occurrenceId: string;
      value: string | boolean;
      expectedRevision: number;
    }) =>
      invokeValidated({
        channel: ipcChannels.canonicalWorkflowAnswerHuman,
        request: canonicalWorkflowHumanAnswerRequestSchema.parse(request),
        responseSchema: workflowRunEnvelopeSchema,
      }),
    onCanonicalEvent: (
      listener: (
        event: import("../shared/agentWorkflowSchemas.js").CanonicalWorkflowEvent,
      ) => void,
    ) => {
      const wrapped = (_event: Electron.IpcRendererEvent, payload: unknown) => {
        const parsed = canonicalWorkflowEventSchema.safeParse(payload);
        if (parsed.success) listener(parsed.data);
      };
      ipcRenderer.on(ipcChannels.canonicalWorkflowEvent, wrapped);
      return () => ipcRenderer.off(ipcChannels.canonicalWorkflowEvent, wrapped);
    },
    getTemplate: (request: { templateId: string }) =>
      invokeValidated({
        channel: ipcChannels.workflowGetTemplate,
        request: workflowGetTemplateRequestSchema.parse(request),
        responseSchema: workflowTemplateSchema,
      }),
    listTemplates: () =>
      invokeValidated({
        channel: ipcChannels.workflowListTemplates,
        request: undefined,
        responseSchema: workflowTemplateListResultSchema,
      }),
    createTemplate: (request: WorkflowCreateTemplateRequest) =>
      invokeValidated({
        channel: ipcChannels.workflowCreateTemplate,
        request: workflowCreateTemplateRequestSchema.parse(request),
        responseSchema: workflowTemplateSchema,
      }),
    updateTemplate: (request: WorkflowUpdateTemplateRequest) =>
      invokeValidated({
        channel: ipcChannels.workflowUpdateTemplate,
        request: workflowUpdateTemplateRequestSchema.parse(request),
        responseSchema: workflowTemplateSchema,
      }),
    archiveTemplate: (request: { templateId: string }) =>
      invokeValidated({
        channel: ipcChannels.workflowArchiveTemplate,
        request: workflowArchiveTemplateRequestSchema.parse(request),
        responseSchema: workflowTemplateSchema,
      }),
    duplicateTemplate: (request: { templateId: string }) =>
      invokeValidated({
        channel: ipcChannels.workflowDuplicateTemplate,
        request: workflowDuplicateTemplateRequestSchema.parse(request),
        responseSchema: workflowTemplateSchema,
      }),
    listRuns: (request?: { workspaceId?: string }) =>
      invokeValidated({
        channel: ipcChannels.workflowListRuns,
        request: workflowListRunsRequestSchema.parse(request),
        responseSchema: workflowRunListResultSchema,
      }),
    getRun: (request: { runId: string }) =>
      invokeValidated({
        channel: ipcChannels.workflowGetRun,
        request: workflowGetRunRequestSchema.parse(request),
        responseSchema: workflowRunSchema,
      }),
    startRun: (request: WorkflowStartRunRequest) =>
      invokeValidated({
        channel: ipcChannels.workflowStartRun,
        request: workflowStartRunRequestSchema.parse(request),
        responseSchema: workflowRunSchema,
      }),
    stopRun: (request: { runId: string }) =>
      invokeValidated({
        channel: ipcChannels.workflowStopRun,
        request: workflowStopRunRequestSchema.parse(request),
        responseSchema: workflowRunSchema,
      }),
    getShutdownStatus: (request: { runId: string }) =>
      invokeValidated({
        channel: ipcChannels.workflowGetShutdownStatus,
        request: workflowShutdownStatusRequestSchema.parse(request),
        responseSchema: workflowShutdownStatusSchema,
      }),
    retryShutdown: (request: { runId: string }) =>
      invokeValidated({
        channel: ipcChannels.workflowRetryShutdown,
        request: workflowShutdownStatusRequestSchema.parse(request),
        responseSchema: workflowShutdownStatusSchema,
      }),
    retryStep: (request: { runId: string; stepRunId: string }) =>
      invokeValidated({
        channel: ipcChannels.workflowRetryStep,
        request: workflowRetryStepRequestSchema.parse(request),
        responseSchema: workflowRunSchema,
      }),
    retryCondition: (request: WorkflowRetryConditionRequest) =>
      invokeValidated({
        channel: ipcChannels.workflowRetryCondition,
        request: workflowRetryConditionRequestSchema.parse(request),
        responseSchema: workflowRunSchema,
      }),
    overrideCondition: (request: WorkflowOverrideConditionRequest) =>
      invokeValidated({
        channel: ipcChannels.workflowOverrideCondition,
        request: workflowOverrideConditionRequestSchema.parse(request),
        responseSchema: workflowRunSchema,
      }),
    approveGate: (request: WorkflowApproveGateRequest) =>
      invokeValidated({
        channel: ipcChannels.workflowApproveGate,
        request: workflowApproveGateRequestSchema.parse(request),
        responseSchema: workflowRunSchema,
      }),
    onEvent: (listener: (event: WorkflowEvent) => void) => {
      const wrapped = (_event: Electron.IpcRendererEvent, payload: unknown) => {
        const parsed = workflowEventSchema.safeParse(payload);
        if (!parsed.success) {
          console.warn("Dropping invalid workflow IPC event", parsed.error);
          return;
        }
        listener(parsed.data);
      };
      ipcRenderer.on(ipcChannels.workflowEvent, wrapped);
      return () => ipcRenderer.off(ipcChannels.workflowEvent, wrapped);
    },
  }),
  attachments: Object.freeze({
    pickFiles: (request: {
      projectPath?: string;
      workingDirectory?: string;
      ownerId: string;
      sessionId: string;
    }) =>
      invokeValidated({
        channel: ipcChannels.attachmentsPickFiles,
        request: attachmentPickerRequestSchema.parse(request),
        responseSchema: pickAttachmentsResultSchema,
      }),
    importDroppedFiles: (
      files: File[],
      request: {
        projectPath?: string;
        workingDirectory?: string;
        ownerId: string;
        sessionId: string;
      },
    ) => {
      const paths = files
        .map((file) => webUtils.getPathForFile(file))
        .filter((filePath) => filePath.length > 0);
      return invokeValidated({
        channel: ipcChannels.attachmentsImportDroppedFiles,
        request: attachmentImportDroppedFilesRequestSchema.parse({
          ...request,
          paths,
        }),
        responseSchema: pickAttachmentsResultSchema,
      });
    },
    importImages: (request: AttachmentImportImageRequest) =>
      invokeValidated({
        channel: ipcChannels.attachmentsImportImages,
        request: attachmentImportImageRequestSchema.parse(request),
        responseSchema: pickAttachmentsResultSchema,
      }),
    release: (request: AttachmentReleaseRequest) =>
      invokeValidated({
        channel: ipcChannels.attachmentsRelease,
        request: attachmentReleaseRequestSchema.parse(request),
        responseSchema: z.void(),
      }),
    releaseOwner: (request: AttachmentReleaseOwnerRequest) =>
      invokeValidated({
        channel: ipcChannels.attachmentsReleaseOwner,
        request: attachmentReleaseOwnerRequestSchema.parse(request),
        responseSchema: z.void(),
      }),
    assignOwner: (request: AttachmentAssignOwnerRequest) =>
      invokeValidated({
        channel: ipcChannels.attachmentsAssignOwner,
        request: attachmentAssignOwnerRequestSchema.parse(request),
        responseSchema: z.void(),
      }),
  }),
});

contextBridge.exposeInMainWorld("piDeck", api);
