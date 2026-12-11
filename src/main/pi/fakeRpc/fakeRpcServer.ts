#!/usr/bin/env node
import childProcess from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { StringDecoder } from "node:string_decoder";
import type {
  JsonObject,
  PiMessage,
  PiState,
  RpcResponseRecord,
} from "../types.js";
import {
  createCancellationSubagentActivityFixture,
  createChainFailureSubagentActivityFixture,
  createMalformedSubagentActivityFixture,
  createOversizedSubagentActivityFixture,
  createParallelSubagentActivityFixture,
  createSingleSuccessSubagentActivityFixture,
  type SubagentActivityFixture,
} from "./subagentActivityFixture.js";

type PromptScenario =
  | "basic"
  | "tool"
  | "tool-heavy"
  | "tool-stream-scroll"
  | "tool-error"
  | "tool-error-extension-ui"
  | "extension-ui-error"
  | "queue"
  | "compaction"
  | "retry"
  | "extension-ui"
  | "extension-ui-terminal"
  | "error"
  | "delegate"
  | "routing"
  | "env-probe"
  | "subagent"
  | "all";

interface FakeOptions {
  malformedOnStart: boolean;
  exitAfterFirstCommand: boolean;
  exitAfterExtensionUiRequest: boolean;
  stderrOnStart: boolean;
  streamDelayMs: number;
  /** Delay prompt command success after the user turn is already recorded. */
  promptResponseDelayMs: number;
  /** Hold one accepted prompt response until a test-controlled release file. */
  promptResponseBarrierDir?: string;
  /** Keep accepted ordinary turns active until the test releases completion. */
  promptCompletionReleaseFile?: string;
  ignoredCommands: Set<string>;
  failedCommands: Set<string>;
  promptScenario: PromptScenario;
  /** Test-only selector for deterministic per-prompt provider failures. */
  promptErrorPrefix?: string;
  /** Fails the matching prompt only once across fake Pi processes. */
  promptErrorOnceFile?: string;
  /** Emits Pi's observed OpenAI Codex expired-token terminal failure. */
  openAiCodexAuthExpired: boolean;
  /** Shared marker makes fake auth expiry deterministic and recoverable. */
  openAiCodexAuthExpiredOnceFile?: string;
  dropCompletionEvents: boolean;
  /** Emit final message_update but omit agent_end for reconciliation E2E. */
  dropAgentEnd: boolean;
  extensionUiMethod: "select" | "confirm" | "input" | "editor";
  extensionUiAutoCompleteTimeoutMs: number;
  extraModel: boolean;
  textOnlyModel: boolean;
  collidingModels: boolean;
  /** Synthetic catalog for model-menu layout regressions. */
  largeModelCatalog: boolean;
  productionShaped: boolean;
  includeUsage: boolean;
  /** Omit only the reported dollar cost from otherwise complete fake usage. */
  omitUsageCost: boolean;
  /** Test-only complete response override for planner integration coverage. */
  responseText?: string;
  /** Emit reported usage on an aborted terminal event when requested. */
  abortWithUsage: boolean;
  /** Keep aborted usage in get_messages but omit it from agent_end. */
  abortFieldlessWithUsage: boolean;
  /** Emit a retrying usage-bearing terminal attempt before a final response. */
  plannerRetryWithUsage: boolean;
  /** Omit planner message ids while retaining terminal run identities. */
  plannerRetryIdlessUsage: boolean;
  /** Reuse a message id across retry attempts with distinct terminal runs. */
  plannerRetryReusedMessageId: boolean;
  /** Repeat one retry terminal event to verify duplicate-observation handling. */
  plannerRepeatTerminalObservation: boolean;
  /** Omit retry event ids while retaining a stable assistant message id. */
  plannerRetryWithoutTerminalIds: boolean;
  /** Omit the retry assistant timestamp along with its optional ids. */
  plannerRetryWithoutMessageTimestamp: boolean;
  /** Omit retry event messages while retaining usage in get_messages. */
  plannerRetryFieldlessTerminal: boolean;
  /** Omit final event messages while retaining usage in get_messages. */
  plannerFinalFieldlessTerminal: boolean;
  /** Fail the first planner get_messages call, then allow final reconciliation. */
  plannerFailFirstGetMessages: boolean;
  /** Put cumulative history in the final planner terminal event. */
  plannerTerminalHistory: boolean;
  /** Exit after a retry boundary before a final planner attempt starts. */
  plannerExitAfterRetry: boolean;
  /** Report usage on a fieldless terminal event rather than get_messages. */
  plannerFieldlessTerminalEventUsage: boolean;
  /** Exit immediately after that event so terminal transcript recovery fails. */
  plannerExitAfterTerminalEventUsage: boolean;
  /** Include plan content in agent_end but retain usage only in get_messages. */
  plannerTerminalWithoutUsage: boolean;
  /** Abort with a completed, usage-bearing planner response to test close races. */
  abortWithValidPlan: boolean;
  /** Emit a reported terminal event when parent cleanup sends SIGTERM. */
  sigtermAgentEndWithUsage: boolean;
  /** Delay that SIGTERM terminal event to exercise parent teardown ordering. */
  sigtermAgentEndDelayMs: number;
  /** Return provider-native mixed content and message-level timestamps. */
  structuredMessages: boolean;
  noSession: boolean;
  failTaskPromptRecordWhileActive: boolean;
  /** Signal after a prompt user turn is durable but before its RPC response. */
  promptReceiptSignalFile?: string;
  /** Exit after the ordinary prompt user turn is durable, before responding. */
  exitAfterPromptReceipt: boolean;
  /** Signal/exit after a queued follow-up becomes a durable user turn. */
  followUpReceiptSignalFile?: string;
  /** Test-only delay before a steering item becomes durable history. */
  consumeSteeringAfterMs: number;
  /** Delay an accepted intervention response while queue events still flow. */
  interventionResponseDelayMs: number;
  /**
   * Queue removal is followed by an intentionally stale get_messages result;
   * only the terminal refresh can observe the persisted id-less user turn.
   */
  interventionSnapshotRace: boolean;
  /** Exit after accepting an intervention, before delivery can be observed. */
  exitAfterInterventionReceipt: boolean;
  /** Persist the intervention's user turn before that transport-loss exit. */
  persistInterventionBeforeExit: boolean;
  exitAfterFollowUpReceipt: boolean;
  /** Model an already-active parent when this test barrier file exists. */
  activeOnStartMs: number;
  activeOnStartEnabledFile?: string;
  /** Clear the active-parent crash barrier once its follow-up is durable. */
  clearActiveOnStartEnabledFileAfterFollowUpReceipt: boolean;
  /** Emit a non-retry agent_end before the final settled response. */
  intermediateAgentEnd: boolean;
  /** Emits spaced, payload-free worker progress for Electron telemetry E2E. */
  taskSessionProgressFixture: boolean;
  /** Emits structured subagent phases for delegated-status renderer E2E. */
  delegatedStatusFixture: boolean;
  /** Marker files release extension-shaped subagent updates without time races. */
  subagentActivityBarrierDir?: string;
  sessionFile?: string;
  /** Native Pi-compatible source path for a new independent fake session. */
  forkSourceFile?: string;
  /** Test-only faulty-Pi override for the path reported by a native fork. */
  forkTargetFile?: string;
  /** Test-only override for native fork header provenance. */
  forkParentSession?: string;
  forkOmitsParentSession: boolean;
  /** Hold only native-fork get_state replies before registration. */
  forkGetStateDelayMs: number;
  /** Write when a native fork begins its pre-registration get_state call. */
  forkGetStateSignalFile?: string;
  /** Hold the first native-fork get_state until release-target exists. */
  forkStateBarrierDir?: string;
  /** Append the native-fork target path when that fake worker exits. */
  forkExitSignalFile?: string;
  /** Hold get_state replies so E2E can interleave ownership operations. */
  getStateDelayMs: number;
  /** Delay only the first generic get_state request across fake workers. */
  getStateDelayOnceFile?: string;
  /** Delay generic get_state only while this test-controlled marker exists. */
  getStateDelayEnabledFile?: string;
  /** Hold enabled generic get_state calls until release-get-state exists. */
  getStateBarrierDir?: string;
  /** Write when a generic get_state request begins. */
  getStateSignalFile?: string;
  /** Append every fake worker's session path when it exits. */
  exitSignalFile?: string;
  /** Ignore SIGTERM so lifecycle tests exercise SIGKILL escalation. */
  ignoreSigterm: boolean;
  /** Delay a cooperative SIGTERM exit for cleanup-ordering tests. */
  sigtermExitDelayMs: number;
  /** Signal that SIGTERM was received before a test-controlled exit barrier. */
  sigtermReceivedSignalFile?: string;
  /** Hold a cooperative SIGTERM exit until this test-controlled file exists. */
  sigtermExitWaitFile?: string;
  /** Hold snapshot history after fork ownership has been claimed. */
  getMessagesDelayMs: number;
  /** Hold only a native fork's final snapshot history. */
  forkGetMessagesDelayMs: number;
  /** Hold only a native fork's get_messages until release-snapshot exists. */
  forkGetMessagesBarrierDir?: string;
  /** Write when get_messages begins, for deterministic E2E interleaving. */
  getMessagesSignalFile?: string;
  /** Test-only override for the cwd reported by get_state. */
  getStateCwd?: string;
  workflowDecisions: boolean[];
  workflowDecisionStateFile?: string;
  /**
   * Provider-independent ordinary-prompt routing fixture. This deliberately
   * does not call the deck_delegate bridge: production routing owns task
   * planning, while this process remains a real Pi RPC transport.
   */
  taskRoutingFixture?: string;
  /** Append each gated private routing worker's session path on prompt start. */
  taskRoutingStartedFile?: string;
  /** Hold gated private routing workers until this shared release file exists. */
  taskRoutingReleaseFile?: string;
  fixtureTraceFile?: string;
}

const MAX_NODE_TIMEOUT_MS = 2_147_483_647;

type FakeCommandRecord = JsonObject & {
  id?: string;
  type?: string;
  command?: string;
  params?: JsonObject;
};

function parseOptions(argv: string[]): FakeOptions {
  const options: FakeOptions = {
    malformedOnStart: false,
    exitAfterFirstCommand: false,
    exitAfterExtensionUiRequest: false,
    stderrOnStart: false,
    streamDelayMs: 5,
    promptResponseDelayMs: 0,
    ignoredCommands: new Set<string>(),
    failedCommands: new Set<string>(),
    promptScenario: "basic",
    openAiCodexAuthExpired: false,
    dropCompletionEvents: false,
    dropAgentEnd: false,
    extensionUiMethod: "confirm",
    extensionUiAutoCompleteTimeoutMs: 5_000,
    extraModel: false,
    textOnlyModel: false,
    collidingModels: false,
    largeModelCatalog: false,
    productionShaped: false,
    includeUsage: false,
    omitUsageCost: false,
    abortWithUsage: false,
    abortFieldlessWithUsage: false,
    plannerRetryWithUsage: false,
    plannerRetryIdlessUsage: false,
    plannerRetryReusedMessageId: false,
    plannerRepeatTerminalObservation: false,
    plannerRetryWithoutTerminalIds: false,
    plannerRetryWithoutMessageTimestamp: false,
    plannerRetryFieldlessTerminal: false,
    plannerFinalFieldlessTerminal: false,
    plannerFailFirstGetMessages: false,
    plannerTerminalHistory: false,
    plannerExitAfterRetry: false,
    plannerFieldlessTerminalEventUsage: false,
    plannerExitAfterTerminalEventUsage: false,
    plannerTerminalWithoutUsage: false,
    abortWithValidPlan: false,
    sigtermAgentEndWithUsage: false,
    sigtermAgentEndDelayMs: 0,
    structuredMessages: false,
    noSession: false,
    failTaskPromptRecordWhileActive: false,
    exitAfterPromptReceipt: false,
    consumeSteeringAfterMs: 0,
    interventionResponseDelayMs: 0,
    interventionSnapshotRace: false,
    exitAfterInterventionReceipt: false,
    persistInterventionBeforeExit: false,
    exitAfterFollowUpReceipt: false,
    activeOnStartMs: 0,
    clearActiveOnStartEnabledFileAfterFollowUpReceipt: false,
    intermediateAgentEnd: false,
    taskSessionProgressFixture: false,
    delegatedStatusFixture: false,
    forkOmitsParentSession: false,
    forkGetStateDelayMs: 0,
    getStateDelayMs: 0,
    ignoreSigterm: false,
    sigtermExitDelayMs: 0,
    getMessagesDelayMs: 0,
    forkGetMessagesDelayMs: 0,
    workflowDecisions: [],
  };

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--malformed-on-start") {
      options.malformedOnStart = true;
    } else if (arg === "--exit-after-first-command") {
      options.exitAfterFirstCommand = true;
    } else if (arg === "--exit-after-extension-ui-request") {
      options.exitAfterExtensionUiRequest = true;
    } else if (arg === "--stderr-on-start") {
      options.stderrOnStart = true;
    } else if (arg === "--stream-delay-ms") {
      options.streamDelayMs = Number(argv[index + 1] ?? "5");
      index += 1;
    } else if (arg === "--delay-prompt-response-ms") {
      options.promptResponseDelayMs = Number(argv[index + 1] ?? "0");
      index += 1;
    } else if (arg === "--prompt-response-barrier-dir") {
      const barrierDir = argv[index + 1];
      if (barrierDir) options.promptResponseBarrierDir = barrierDir;
      index += 1;
    } else if (arg === "--prompt-completion-release-file") {
      const releaseFile = argv[index + 1];
      if (releaseFile) options.promptCompletionReleaseFile = releaseFile;
      index += 1;
    } else if (arg === "--ignore-command") {
      options.ignoredCommands.add(argv[index + 1] ?? "");
      index += 1;
    } else if (arg === "--fail-command") {
      options.failedCommands.add(argv[index + 1] ?? "");
      index += 1;
    } else if (arg === "--prompt-scenario") {
      const scenario = argv[index + 1] ?? "basic";
      if (isPromptScenario(scenario)) {
        options.promptScenario = scenario;
      }
      index += 1;
    } else if (arg === "--prompt-error-prefix") {
      const prefix = argv[index + 1];
      if (prefix) options.promptErrorPrefix = prefix;
      index += 1;
    } else if (arg === "--prompt-error-once-file") {
      const file = argv[index + 1];
      if (file) options.promptErrorOnceFile = file;
      index += 1;
    } else if (arg === "--openai-codex-auth-expired") {
      options.openAiCodexAuthExpired = true;
    } else if (arg === "--openai-codex-auth-expired-once-file") {
      const file = argv[index + 1];
      if (file) options.openAiCodexAuthExpiredOnceFile = file;
      index += 1;
    } else if (arg === "--drop-completion-events") {
      options.dropCompletionEvents = true;
    } else if (arg === "--drop-agent-end") {
      options.dropAgentEnd = true;
    } else if (arg === "--extension-ui-method") {
      const method = argv[index + 1];
      if (
        method === "select" ||
        method === "confirm" ||
        method === "input" ||
        method === "editor"
      ) {
        options.extensionUiMethod = method;
      }
      index += 1;
    } else if (arg === "--extension-ui-auto-complete-timeout-ms") {
      const timeout = Number(argv[index + 1]);
      if (
        Number.isSafeInteger(timeout) &&
        timeout >= 0 &&
        timeout <= MAX_NODE_TIMEOUT_MS
      ) {
        options.extensionUiAutoCompleteTimeoutMs = timeout;
      }
      index += 1;
    } else if (arg === "--extra-model") {
      options.extraModel = true;
    } else if (arg === "--text-only-model") {
      options.textOnlyModel = true;
    } else if (arg === "--colliding-models") {
      options.collidingModels = true;
    } else if (arg === "--large-model-catalog") {
      options.largeModelCatalog = true;
    } else if (arg === "--production-shaped") {
      options.productionShaped = true;
    } else if (arg === "--include-usage") {
      options.includeUsage = true;
    } else if (arg === "--omit-usage-cost") {
      options.omitUsageCost = true;
    } else if (arg === "--response-text") {
      options.responseText = argv[index + 1] ?? "";
      index += 1;
    } else if (arg === "--abort-with-usage") {
      options.abortWithUsage = true;
    } else if (arg === "--abort-with-fieldless-usage") {
      options.abortWithUsage = true;
      options.abortFieldlessWithUsage = true;
    } else if (arg === "--planner-retry-with-usage") {
      options.plannerRetryWithUsage = true;
    } else if (arg === "--planner-retry-idless-usage") {
      options.plannerRetryIdlessUsage = true;
    } else if (arg === "--planner-retry-reused-message-id") {
      options.plannerRetryReusedMessageId = true;
    } else if (arg === "--planner-repeat-terminal-observation") {
      options.plannerRepeatTerminalObservation = true;
    } else if (arg === "--planner-retry-without-terminal-ids") {
      options.plannerRetryWithoutTerminalIds = true;
    } else if (arg === "--planner-retry-without-message-timestamp") {
      options.plannerRetryWithoutMessageTimestamp = true;
    } else if (arg === "--planner-retry-fieldless-terminal") {
      options.plannerRetryFieldlessTerminal = true;
    } else if (arg === "--planner-final-fieldless-terminal") {
      options.plannerFinalFieldlessTerminal = true;
    } else if (arg === "--planner-fail-first-get-messages") {
      options.plannerFailFirstGetMessages = true;
    } else if (arg === "--planner-terminal-history") {
      options.plannerTerminalHistory = true;
    } else if (arg === "--planner-exit-after-retry") {
      options.plannerExitAfterRetry = true;
    } else if (arg === "--planner-fieldless-terminal-event-usage") {
      options.plannerFieldlessTerminalEventUsage = true;
    } else if (arg === "--planner-exit-after-terminal-event-usage") {
      options.plannerExitAfterTerminalEventUsage = true;
    } else if (arg === "--planner-terminal-without-usage") {
      options.plannerTerminalWithoutUsage = true;
    } else if (arg === "--abort-with-valid-plan") {
      options.abortWithValidPlan = true;
    } else if (arg === "--sigterm-agent-end-with-usage") {
      options.sigtermAgentEndWithUsage = true;
    } else if (arg === "--sigterm-agent-end-delay-ms") {
      const delay = Number(argv[index + 1]);
      if (
        Number.isSafeInteger(delay) &&
        delay >= 0 &&
        delay <= MAX_NODE_TIMEOUT_MS
      ) {
        options.sigtermAgentEndDelayMs = delay;
      }
      index += 1;
    } else if (arg === "--structured-messages") {
      options.structuredMessages = true;
    } else if (arg === "--no-session") {
      options.noSession = true;
    } else if (arg === "--fail-task-prompt-record-while-active") {
      options.failTaskPromptRecordWhileActive = true;
    } else if (arg === "--prompt-receipt-signal-file") {
      const file = argv[index + 1];
      if (file) options.promptReceiptSignalFile = file;
      index += 1;
    } else if (arg === "--exit-after-prompt-receipt") {
      options.exitAfterPromptReceipt = true;
    } else if (arg === "--follow-up-receipt-signal-file") {
      const file = argv[index + 1];
      if (file) options.followUpReceiptSignalFile = file;
      index += 1;
    } else if (arg === "--consume-steering-after-ms") {
      const delay = Number(argv[index + 1]);
      if (
        Number.isSafeInteger(delay) &&
        delay >= 0 &&
        delay <= MAX_NODE_TIMEOUT_MS
      ) {
        options.consumeSteeringAfterMs = delay;
      }
      index += 1;
    } else if (arg === "--delay-intervention-response-ms") {
      const delay = Number(argv[index + 1]);
      if (
        Number.isSafeInteger(delay) &&
        delay >= 0 &&
        delay <= MAX_NODE_TIMEOUT_MS
      ) {
        options.interventionResponseDelayMs = delay;
      }
      index += 1;
    } else if (arg === "--intervention-snapshot-race") {
      options.interventionSnapshotRace = true;
    } else if (arg === "--exit-after-intervention-receipt") {
      options.exitAfterInterventionReceipt = true;
    } else if (arg === "--persist-intervention-before-exit") {
      options.persistInterventionBeforeExit = true;
    } else if (arg === "--exit-after-follow-up-receipt") {
      options.exitAfterFollowUpReceipt = true;
    } else if (arg === "--active-on-start-ms") {
      const delay = Number(argv[index + 1]);
      if (
        Number.isSafeInteger(delay) &&
        delay >= 0 &&
        delay <= MAX_NODE_TIMEOUT_MS
      )
        options.activeOnStartMs = delay;
      index += 1;
    } else if (arg === "--active-on-start-enabled-file") {
      const file = argv[index + 1];
      if (file) options.activeOnStartEnabledFile = file;
      index += 1;
    } else if (
      arg === "--clear-active-on-start-enabled-file-after-follow-up-receipt"
    ) {
      options.clearActiveOnStartEnabledFileAfterFollowUpReceipt = true;
    } else if (arg === "--intermediate-agent-end") {
      options.intermediateAgentEnd = true;
    } else if (arg === "--task-session-progress-fixture") {
      options.taskSessionProgressFixture = true;
    } else if (arg === "--delegated-status-fixture") {
      options.delegatedStatusFixture = true;
    } else if (arg === "--subagent-activity-barrier-dir") {
      const directory = argv[index + 1];
      if (directory) options.subagentActivityBarrierDir = directory;
      index += 1;
    } else if (arg === "--session") {
      const sessionFile = argv[index + 1];
      if (sessionFile) {
        options.sessionFile = sessionFile;
      }
      index += 1;
    } else if (arg === "--fork") {
      const sourceFile = argv[index + 1];
      if (sourceFile) {
        options.forkSourceFile = sourceFile;
      }
      index += 1;
    } else if (arg === "--fork-target") {
      const targetFile = argv[index + 1];
      if (targetFile) options.forkTargetFile = targetFile;
      index += 1;
    } else if (arg === "--fork-parent-session") {
      const parentSession = argv[index + 1];
      if (parentSession) options.forkParentSession = parentSession;
      index += 1;
    } else if (arg === "--fork-omit-parent-session") {
      options.forkOmitsParentSession = true;
    } else if (arg === "--fork-delay-get-state-ms") {
      const delay = Number(argv[index + 1]);
      if (Number.isSafeInteger(delay) && delay >= 0) {
        options.forkGetStateDelayMs = delay;
      }
      index += 1;
    } else if (arg === "--fork-get-state-signal-file") {
      const signalFile = argv[index + 1];
      if (signalFile) options.forkGetStateSignalFile = signalFile;
      index += 1;
    } else if (arg === "--fork-state-barrier-dir") {
      const barrierDir = argv[index + 1];
      if (barrierDir) options.forkStateBarrierDir = barrierDir;
      index += 1;
    } else if (arg === "--fork-exit-signal-file") {
      const signalFile = argv[index + 1];
      if (signalFile) options.forkExitSignalFile = signalFile;
      index += 1;
    } else if (arg === "--ignore-sigterm") {
      options.ignoreSigterm = true;
    } else if (arg === "--sigterm-exit-delay-ms") {
      const delay = Number(argv[index + 1]);
      if (Number.isSafeInteger(delay) && delay >= 0) {
        options.sigtermExitDelayMs = delay;
      }
      index += 1;
    } else if (arg === "--sigterm-received-signal-file") {
      const signalFile = argv[index + 1];
      if (signalFile) options.sigtermReceivedSignalFile = signalFile;
      index += 1;
    } else if (arg === "--sigterm-exit-wait-file") {
      const waitFile = argv[index + 1];
      if (waitFile) options.sigtermExitWaitFile = waitFile;
      index += 1;
    } else if (arg === "--delay-get-state-ms") {
      const delay = Number(argv[index + 1]);
      if (Number.isSafeInteger(delay) && delay >= 0) {
        options.getStateDelayMs = delay;
      }
      index += 1;
    } else if (arg === "--delay-get-state-once-file") {
      const markerFile = argv[index + 1];
      if (markerFile) options.getStateDelayOnceFile = markerFile;
      index += 1;
    } else if (arg === "--delay-get-state-enabled-file") {
      const markerFile = argv[index + 1];
      if (markerFile) options.getStateDelayEnabledFile = markerFile;
      index += 1;
    } else if (arg === "--get-state-barrier-dir") {
      const barrierDir = argv[index + 1];
      if (barrierDir) options.getStateBarrierDir = barrierDir;
      index += 1;
    } else if (arg === "--get-state-signal-file") {
      const signalFile = argv[index + 1];
      if (signalFile) options.getStateSignalFile = signalFile;
      index += 1;
    } else if (arg === "--exit-signal-file") {
      const signalFile = argv[index + 1];
      if (signalFile) options.exitSignalFile = signalFile;
      index += 1;
    } else if (arg === "--delay-get-messages-ms") {
      const delay = Number(argv[index + 1]);
      if (Number.isSafeInteger(delay) && delay >= 0) {
        options.getMessagesDelayMs = delay;
      }
      index += 1;
    } else if (arg === "--fork-delay-get-messages-ms") {
      const delay = Number(argv[index + 1]);
      if (Number.isSafeInteger(delay) && delay >= 0) {
        options.forkGetMessagesDelayMs = delay;
      }
      index += 1;
    } else if (arg === "--fork-get-messages-barrier-dir") {
      const barrierDir = argv[index + 1];
      if (barrierDir) options.forkGetMessagesBarrierDir = barrierDir;
      index += 1;
    } else if (arg === "--get-messages-signal-file") {
      const signalFile = argv[index + 1];
      if (signalFile) options.getMessagesSignalFile = signalFile;
      index += 1;
    } else if (arg === "--get-state-cwd") {
      const cwd = argv[index + 1];
      if (cwd) options.getStateCwd = cwd;
      index += 1;
    } else if (arg === "--workflow-decisions") {
      const decisions = (argv[index + 1] ?? "").split(",");
      if (
        decisions.every(
          (decision) => decision === "true" || decision === "false",
        )
      ) {
        options.workflowDecisions = decisions.map(
          (decision) => decision === "true",
        );
      }
      index += 1;
    } else if (arg === "--workflow-decision-state-file") {
      const stateFile = argv[index + 1];
      if (stateFile) options.workflowDecisionStateFile = stateFile;
      index += 1;
    } else if (arg === "--task-routing-fixture") {
      const fixture = argv[index + 1];
      if (fixture) options.taskRoutingFixture = fixture;
      index += 1;
    } else if (arg === "--task-routing-started-file") {
      const startedFile = argv[index + 1];
      if (startedFile) options.taskRoutingStartedFile = startedFile;
      index += 1;
    } else if (arg === "--task-routing-release-file") {
      const releaseFile = argv[index + 1];
      if (releaseFile) options.taskRoutingReleaseFile = releaseFile;
      index += 1;
    } else if (arg === "--fixture-trace-file") {
      const traceFile = argv[index + 1];
      if (traceFile) options.fixtureTraceFile = traceFile;
      index += 1;
    }
  }

  return options;
}

function isPromptScenario(value: string): value is PromptScenario {
  return [
    "basic",
    "tool",
    "tool-heavy",
    "tool-stream-scroll",
    "tool-error",
    "tool-error-extension-ui",
    "extension-ui-error",
    "queue",
    "compaction",
    "retry",
    "extension-ui",
    "extension-ui-terminal",
    "error",
    "delegate",
    "routing",
    "env-probe",
    "subagent",
    "all",
  ].includes(value);
}

function commandName(command: FakeCommandRecord): string {
  if (typeof command.command === "string") {
    return command.command;
  }
  if (
    typeof command.type === "string" &&
    command.type !== "command" &&
    command.type !== "response"
  ) {
    return command.type;
  }
  return "";
}

function commandParams(command: FakeCommandRecord): JsonObject {
  if (
    command.params &&
    typeof command.params === "object" &&
    !Array.isArray(command.params)
  ) {
    return command.params;
  }

  const params: JsonObject = {};
  for (const [key, value] of Object.entries(command)) {
    if (key !== "id" && key !== "type" && key !== "command") {
      params[key] = value;
    }
  }
  return params;
}

class FakeRpcServer {
  private readonly decoder = new StringDecoder("utf8");
  private readonly options = parseOptions(process.argv.slice(2));
  private readonly sessionFile = this.resolveSessionFile();
  private readonly shouldPersistSessionFile =
    !this.options.noSession &&
    Boolean(
      this.options.sessionFile ||
      this.options.forkSourceFile ||
      process.env.PI_CODING_AGENT_DIR,
    );
  private buffer = "";
  private firstCommandSeen = false;
  private promptCounter = 0;
  private plannerGetMessagesFailed = false;
  private steeringReceiptCounter = 0;
  private workflowDecisionIndex = 0;
  private currentTimers: NodeJS.Timeout[] = [];
  private forkStateBarrierStarted = false;
  private forkStateBarrierTimer: NodeJS.Timeout | undefined;
  private promptResponseBarrierUsed = false;
  private promptResponseBarrierWatcher: fs.FSWatcher | undefined;
  private promptResponseBarrierPoll: NodeJS.Timeout | undefined;
  private agentActive = false;
  private currentModel = this.options.collidingModels
    ? "claude-opus-4-5"
    : "fake-model";
  private currentProvider = this.options.collidingModels
    ? "anthropic"
    : this.options.openAiCodexAuthExpired
      ? "openai-codex"
      : this.options.productionShaped
        ? "anthropic"
        : "fake-provider";
  private currentThinkingLevel = "medium";
  private pendingExtensionUi:
    | {
        id: string;
        assistantId: string;
        promptText: string;
        timer: NodeJS.Timeout;
      }
    | undefined;
  private readonly steering: string[] = [];
  private readonly followUp: string[] = [];
  private interventionSnapshotRaceStage:
    | "awaiting-queued-snapshot"
    | "awaiting-removed-snapshot"
    | "complete"
    | undefined;
  private interventionSnapshotRaceText: string | undefined;

  private traceFixture(event: string): void {
    const traceFile = this.options.fixtureTraceFile;
    if (!traceFile) return;
    fs.mkdirSync(path.dirname(traceFile), { recursive: true });
    fs.appendFileSync(traceFile, `${event}\n`);
  }

  /** Deterministic test-only parent-extension stand-in for bridge E2E tests. */
  private exerciseDelegationBridge(task: string): void {
    this.traceFixture("deck_delegate");
    const endpoint = process.env.DECK_DELEGATE_ENDPOINT;
    const token = process.env.DECK_DELEGATE_CAPABILITY;
    if (!endpoint?.startsWith("unix:") || !token) return;
    const socket = net.createConnection({ path: endpoint.slice(5) });
    const callId = `fake-delegate-${this.promptCounter}`;
    let authenticated = false;
    let buffer = "";
    socket.on("connect", () =>
      socket.write(
        `${JSON.stringify({ version: 1, type: "authenticate", token })}\n`,
      ),
    );
    socket.on("data", (chunk: Buffer) => {
      buffer += chunk.toString("utf8");
      for (;;) {
        const newline = buffer.indexOf("\n");
        if (newline < 0) return;
        const line = buffer.slice(0, newline);
        buffer = buffer.slice(newline + 1);
        try {
          const message = JSON.parse(line) as {
            type?: string;
            outcome?: string;
            handoff?: { summary?: string };
          };
          if (!authenticated && message.type === "authenticated") {
            authenticated = true;
            socket.write(
              `${JSON.stringify({ version: 1, type: "delegate", toolCallId: callId, payload: { task, name: "Fake delegated task", parentRuntimeId: process.env.DECK_DELEGATE_PARENT_RUNTIME } })}\n`,
            );
          } else if (message.type === "child-result") {
            this.write({
              type: "custom",
              customType: "deck_delegate",
              content:
                message.handoff?.summary ?? message.outcome ?? "Child finished",
            });
            socket.destroy();
          }
        } catch {
          socket.destroy();
        }
      }
    });
    socket.on("error", () => undefined);
  }
  private messages: PiMessage[] = [
    {
      id: "msg_system_1",
      role: "system",
      content: "Fake RPC ready",
      createdAt: 1,
    },
  ];

  private modelDisplayName(modelId: string): string {
    if (this.options.collidingModels) {
      if (modelId === "claude-opus-4-5") return "Claude Opus 4.5";
      if (modelId === "global.anthropic.claude-opus-4-5-20251101-v1:0") {
        return "Claude Opus 4.5";
      }
      if (modelId === "claude-opus-4-5-20251101") {
        return "claude-opus-4-5-20251101";
      }
    }
    if (this.options.productionShaped) {
      return modelId === "fake-model-2" ? "GPT-5 Codex" : "Claude Sonnet 4.5";
    }
    return modelId === "fake-model-2" ? "Fake model 2" : "Fake model";
  }

  private modelDisplayProvider(modelId: string): string {
    if (this.options.collidingModels) {
      if (modelId === "global.anthropic.claude-opus-4-5-20251101-v1:0") {
        return "llm-gateway-bedrock";
      }
      return "anthropic";
    }
    if (this.options.productionShaped) {
      return modelId === "fake-model-2" ? "openai" : "anthropic";
    }
    return "fake-provider";
  }

  start(): void {
    const recordForkExit = (): void => {
      const signalFile =
        this.options.forkSourceFile && this.options.forkExitSignalFile
          ? this.options.forkExitSignalFile
          : this.options.exitSignalFile;
      if (!signalFile) return;
      try {
        fs.appendFileSync(signalFile, `${this.sessionFile}\n`);
      } catch {
        // Exit diagnostics must never hold a fake worker open.
      }
    };
    process.once("exit", recordForkExit);
    process.once("exit", () => this.cancelPromptResponseBarrier());
    // Node's default SIGTERM termination does not reliably run userland exit
    // listeners through every Electron-spawned wrapper. Test barriers can
    // prove mutation occurred after close requested exit but before worker_exit.
    if (this.options.ignoreSigterm) {
      process.on("SIGTERM", () => {
        // Intentionally empty; PiWorker must not mistake signal delivery for exit.
      });
    } else if (
      this.options.forkExitSignalFile ||
      this.options.exitSignalFile ||
      this.options.sigtermExitDelayMs > 0 ||
      this.options.sigtermReceivedSignalFile !== undefined ||
      this.options.sigtermExitWaitFile !== undefined ||
      this.options.sigtermAgentEndWithUsage ||
      this.options.sigtermAgentEndDelayMs > 0
    ) {
      process.once("SIGTERM", () => {
        if (this.options.sigtermReceivedSignalFile !== undefined) {
          try {
            fs.writeFileSync(
              this.options.sigtermReceivedSignalFile,
              "received\n",
            );
          } catch {
            // Test diagnostics must never prevent worker shutdown.
          }
        }
        this.cancelPromptResponseBarrier();
        for (const timer of this.currentTimers) clearTimeout(timer);
        this.currentTimers = [];
        this.agentActive = false;
        const exit = () => process.exit(0);
        const finish = () => {
          if (this.options.sigtermAgentEndWithUsage) {
            const assistantMessage: PiMessage = {
              id: `assistant_sigterm_${this.promptCounter}`,
              role: "assistant",
              content: "Cancelled after reported usage.",
              createdAt: Date.now(),
              usage: {
                inputTokens: 100,
                outputTokens: 10,
                cacheReadTokens: 5,
                cacheWriteTokens: 0,
                totalTokens: 115,
                ...(this.options.omitUsageCost ? {} : { totalCostUsd: 0.05 }),
              },
            };
            this.messages.push(assistantMessage);
            this.write({
              type: "agent_end",
              runId: `run_${this.promptCounter}`,
              status: "aborted",
              messages: [assistantMessage as unknown as JsonObject],
            });
            this.write({ type: "agent_settled" });
          }
          if (this.options.sigtermExitWaitFile !== undefined) {
            const wait = setInterval(() => {
              if (fs.existsSync(this.options.sigtermExitWaitFile!)) {
                clearInterval(wait);
                exit();
              }
            }, 5);
            return;
          }
          setTimeout(exit, this.options.sigtermExitDelayMs);
        };
        setTimeout(finish, this.options.sigtermAgentEndDelayMs);
      });
    }
    this.ensurePersistedSessionRecord();
    this.rehydratePersistedMessages();
    if (this.options.stderrOnStart) {
      process.stderr.write("fake-rpc: deterministic stderr diagnostic\n");
    }
    if (this.options.malformedOnStart) {
      process.stdout.write("{ this is not valid json }\n");
    }

    process.stdin.on("data", (chunk: Buffer) => this.onData(chunk));
    process.stdin.on("end", () => {
      this.buffer += this.decoder.end();
      if (this.buffer.trim().length > 0) {
        this.handleLine(this.buffer);
      }
    });
    process.stdin.resume();
    this.startActiveParentIfEnabled();
  }

  private startActiveParentIfEnabled(): void {
    if (
      this.options.activeOnStartMs <= 0 ||
      (this.options.activeOnStartEnabledFile !== undefined &&
        !fs.existsSync(this.options.activeOnStartEnabledFile))
    )
      return;
    this.agentActive = true;
    this.currentTimers.push(
      setTimeout(() => {
        // A queued follow-up becomes the next durable user turn only when the
        // pre-existing active parent settles, matching Pi's queue boundary.
        if (this.consumeQueuedFollowUp()) return;
        this.agentActive = false;
        this.write({ type: "agent_end", runId: "run_preexisting_parent" });
        this.write({ type: "agent_settled" });
      }, this.options.activeOnStartMs),
    );
  }

  private resolveSessionFile(): string {
    if (this.options.sessionFile) {
      return path.resolve(this.options.sessionFile);
    }
    if (this.options.forkSourceFile && this.options.forkTargetFile) {
      return path.resolve(this.options.forkTargetFile);
    }
    const agentDir = process.env.PI_CODING_AGENT_DIR;
    if (agentDir) {
      return path.join(
        path.resolve(agentDir),
        "sessions",
        "--fake-rpc--",
        `fake-session-${Date.now()}-${process.pid}.jsonl`,
      );
    }
    return this.options.forkSourceFile
      ? path.join(
          process.cwd(),
          `fake-session-${Date.now()}-${process.pid}.jsonl`,
        )
      : path.join(process.cwd(), "fake-session.jsonl");
  }

  private ensurePersistedSessionRecord(): void {
    if (!this.shouldPersistSessionFile) {
      return;
    }
    try {
      fs.mkdirSync(path.dirname(this.sessionFile), { recursive: true });
      if (fs.existsSync(this.sessionFile)) return;
      const sourceFile = this.options.forkSourceFile;
      if (sourceFile) {
        // This fixture models Pi's CLI --fork boundary: a fresh target header
        // plus every non-header source record. Pi Deck itself never copies
        // JSONL; this is only the deterministic fake Pi implementation.
        const sourceLines = fs
          .readFileSync(path.resolve(sourceFile), "utf8")
          .split(/\r?\n/)
          .filter((line) => line.trim().length > 0);
        const copiedRecords = sourceLines.filter((line) => {
          try {
            const record = JSON.parse(line) as { type?: unknown };
            return record.type !== "session";
          } catch {
            return false;
          }
        });
        fs.writeFileSync(
          this.sessionFile,
          [
            JSON.stringify({
              type: "session",
              version: 3,
              id: path.basename(this.sessionFile, ".jsonl"),
              timestamp: new Date().toISOString(),
              cwd: process.cwd(),
              ...(this.options.forkOmitsParentSession
                ? {}
                : {
                    parentSession: path.resolve(
                      this.options.forkParentSession ?? sourceFile,
                    ),
                  }),
            }),
            ...copiedRecords,
          ].join("\n") + "\n",
        );
        return;
      }
      fs.writeFileSync(
        this.sessionFile,
        `${JSON.stringify({
          type: "session",
          version: 3,
          id: path.basename(this.sessionFile, ".jsonl"),
          timestamp: new Date().toISOString(),
          cwd: process.cwd(),
        })}\n`,
      );
    } catch (error) {
      // A requested native fork has no meaningful state without its source.
      // Let the process fail like Pi does rather than silently reusing an
      // unrelated target/history. Ordinary fake persistence stays best-effort.
      if (this.options.forkSourceFile) throw error;
    }
  }

  /**
   * The real Pi RPC process reconstructs get_messages from --session. Mirror
   * that behavior so a fake real-mode resume exercises the same snapshot path
   * after the worker (and app) have restarted.
   */
  private rehydratePersistedMessages(): void {
    if (
      (!this.options.sessionFile && !this.options.forkSourceFile) ||
      !fs.existsSync(this.sessionFile)
    ) {
      return;
    }
    try {
      const messages: PiMessage[] = [];
      for (const line of fs
        .readFileSync(this.sessionFile, "utf8")
        .split(/\r?\n/)) {
        if (line.trim().length === 0) {
          continue;
        }
        const record = JSON.parse(line) as unknown;
        if (!record || typeof record !== "object" || Array.isArray(record)) {
          continue;
        }
        const message = (record as { message?: unknown }).message;
        if (
          !message ||
          typeof message !== "object" ||
          Array.isArray(message) ||
          typeof (message as { role?: unknown }).role !== "string"
        ) {
          continue;
        }
        messages.push(message as PiMessage);
      }
      if (messages.length > 0) {
        this.messages = messages;
        this.promptCounter = messages.filter(
          (message) => message.role === "user",
        ).length;
      }
    } catch {
      // A damaged fixture should retain the deterministic new-session state.
    }
  }

  private appendPersistedMessage(message: PiMessage): boolean {
    if (!this.shouldPersistSessionFile) {
      return false;
    }
    try {
      this.ensurePersistedSessionRecord();
      fs.appendFileSync(
        this.sessionFile,
        `${JSON.stringify({
          type: "message",
          id: `record_${message.id ?? `${message.role}_${this.messages.length}`}`,
          timestamp: new Date(
            typeof message.createdAt === "number"
              ? message.createdAt
              : typeof message.timestamp === "number"
                ? message.timestamp
                : Date.now(),
          ).toISOString(),
          message,
        })}\n`,
      );
      return true;
    } catch {
      // Fake persistence is best-effort and should not break RPC tests.
      return false;
    }
  }

  private onData(chunk: Buffer): void {
    this.buffer += this.decoder.write(chunk);
    let lfIndex = this.buffer.indexOf("\n");
    while (lfIndex !== -1) {
      const line = this.buffer.slice(0, lfIndex).replace(/\r$/, "");
      this.buffer = this.buffer.slice(lfIndex + 1);
      this.handleLine(line);
      lfIndex = this.buffer.indexOf("\n");
    }
  }

  private handleLine(line: string): void {
    let command: FakeCommandRecord;
    try {
      command = JSON.parse(line) as FakeCommandRecord;
    } catch (error) {
      this.write({
        type: "error",
        message: error instanceof Error ? error.message : String(error),
      });
      return;
    }

    if (this.options.exitAfterFirstCommand && !this.firstCommandSeen) {
      this.firstCommandSeen = true;
      process.exit(42);
      return;
    }
    this.firstCommandSeen = true;

    const name = commandName(command);
    if (name === "extension_ui_response") {
      this.handleExtensionUiResponse(command);
      return;
    }
    if (this.options.ignoredCommands.has(name)) {
      return;
    }
    if (this.options.failedCommands.has(name)) {
      this.respond(
        command.id,
        name,
        undefined,
        `Fake RPC configured to fail command: ${name}`,
      );
      return;
    }
    if (
      name === "get_messages" &&
      this.options.plannerFailFirstGetMessages &&
      !this.plannerGetMessagesFailed
    ) {
      this.plannerGetMessagesFailed = true;
      this.respond(
        command.id,
        name,
        undefined,
        "Fake RPC configured to fail first planner get_messages command.",
      );
      return;
    }

    switch (name) {
      case "get_state": {
        const forkGetState = this.options.forkSourceFile !== undefined;
        if (forkGetState && this.options.forkGetStateSignalFile) {
          fs.writeFileSync(
            this.options.forkGetStateSignalFile,
            `${this.sessionFile}\n`,
          );
        }
        if (
          forkGetState &&
          this.options.forkStateBarrierDir !== undefined &&
          !this.forkStateBarrierStarted
        ) {
          this.forkStateBarrierStarted = true;
          this.holdForkStateAtBarrier(command.id, name);
          break;
        }
        const delayOnce =
          !forkGetState && this.options.getStateDelayOnceFile !== undefined
            ? (() => {
                try {
                  const descriptor = fs.openSync(
                    this.options.getStateDelayOnceFile,
                    "wx",
                  );
                  fs.closeSync(descriptor);
                  return true;
                } catch {
                  return false;
                }
              })()
            : false;
        const genericDelayEnabled =
          this.options.getStateDelayEnabledFile !== undefined &&
          fs.existsSync(this.options.getStateDelayEnabledFile);
        // Latch the request's barrier choice before publishing readiness. A
        // consumer may remove the enable marker immediately upon this signal;
        // that must affect only later requests, never release this one.
        if (!forkGetState && this.options.getStateSignalFile) {
          fs.writeFileSync(
            this.options.getStateSignalFile,
            `${this.sessionFile}\n`,
          );
        }
        if (
          !forkGetState &&
          genericDelayEnabled &&
          this.options.getStateBarrierDir !== undefined
        ) {
          this.holdGetStateAtBarrier(command.id, name);
          break;
        }
        const delay = forkGetState
          ? this.options.forkGetStateDelayMs
          : delayOnce || genericDelayEnabled
            ? this.options.getStateDelayMs
            : 0;
        if (delay > 0) {
          setTimeout(
            () => this.respond(command.id, name, this.getState()),
            delay,
          );
        } else {
          this.respond(command.id, name, this.getState());
        }
        break;
      }
      case "get_messages": {
        if (this.options.getMessagesSignalFile) {
          fs.writeFileSync(
            this.options.getMessagesSignalFile,
            `${this.sessionFile}\n`,
          );
        }
        const forkGetMessages = this.options.forkSourceFile !== undefined;
        if (
          forkGetMessages &&
          this.options.forkGetMessagesBarrierDir !== undefined
        ) {
          this.holdForkMessagesAtBarrier(command.id, name);
          break;
        }
        // Capture history before crossing the test barrier. The intervention
        // race fixture mutates durable history immediately after writing this
        // response, matching a get_messages read that began before Pi's async
        // message_start persistence finished.
        const messages = [...this.messages];
        const respond = () => {
          this.respond(command.id, name, { messages });
          this.advanceInterventionSnapshotRaceAfterSnapshot();
        };
        const delay =
          forkGetMessages && this.options.forkGetMessagesDelayMs > 0
            ? this.options.forkGetMessagesDelayMs
            : this.options.getMessagesDelayMs;
        if (delay > 0) {
          setTimeout(respond, delay);
        } else {
          respond();
        }
        break;
      }
      case "get_session_stats":
        this.respond(command.id, name, this.getSessionStats());
        break;
      case "prompt":
        this.handlePrompt(command);
        break;
      case "steer":
        this.handleIntervention(command, "steer");
        break;
      case "follow_up":
        this.handleIntervention(command, "follow_up");
        break;
      case "abort":
        this.handleAbort(command);
        break;
      case "get_available_models":
        this.respond(command.id, name, {
          models: this.options.largeModelCatalog
            ? Array.from({ length: 236 }, (_, index) => ({
                id: `synthetic-model-${index}`,
                name: `Synthetic catalog model ${index}`,
                provider: "synthetic-provider",
                reasoning: true,
                input: ["text", "image"],
              }))
            : this.options.collidingModels
              ? [
                  {
                    id: "claude-opus-4-5",
                    name: this.modelDisplayName("claude-opus-4-5"),
                    provider: this.modelDisplayProvider("claude-opus-4-5"),
                    reasoning: true,
                    input: ["text", "image"],
                  },
                  {
                    id: "global.anthropic.claude-opus-4-5-20251101-v1:0",
                    name: this.modelDisplayName(
                      "global.anthropic.claude-opus-4-5-20251101-v1:0",
                    ),
                    provider: this.modelDisplayProvider(
                      "global.anthropic.claude-opus-4-5-20251101-v1:0",
                    ),
                    reasoning: true,
                    input: ["text", "image"],
                  },
                  {
                    id: "claude-opus-4-5-20251101",
                    name: this.modelDisplayName("claude-opus-4-5-20251101"),
                    provider: this.modelDisplayProvider(
                      "claude-opus-4-5-20251101",
                    ),
                    reasoning: true,
                    input: ["text", "image"],
                  },
                ]
              : [
                  {
                    id: "fake-model",
                    name: this.modelDisplayName("fake-model"),
                    provider: this.modelDisplayProvider("fake-model"),
                    reasoning: true,
                    thinkingLevelMap: {
                      minimal: "minimal",
                      xhigh: "xhigh",
                      max: "max",
                    },
                    input: this.options.textOnlyModel
                      ? ["text"]
                      : ["text", "image"],
                  },
                  ...(this.options.extraModel
                    ? [
                        {
                          id: "fake-model-2",
                          name: this.modelDisplayName("fake-model-2"),
                          provider: this.modelDisplayProvider("fake-model-2"),
                          reasoning: true,
                          input: ["text", "image"],
                        },
                      ]
                    : []),
                ],
        });
        break;
      case "get_available_thinking_levels":
        this.respond(command.id, name, {
          levels: ["off", "minimal", "low", "medium", "high", "xhigh", "max"],
        });
        break;
      case "set_model": {
        const params = commandParams(command);
        if (typeof params.modelId === "string") {
          this.currentModel = params.modelId;
        }
        if (typeof params.provider === "string") {
          this.currentProvider = params.provider;
        }
        this.respond(command.id, name, {
          id: this.currentModel,
          name: this.modelDisplayName(this.currentModel),
          provider: this.currentProvider,
          reasoning: true,
          input: this.options.textOnlyModel ? ["text"] : ["text", "image"],
        });
        break;
      }
      case "set_thinking_level": {
        const params = commandParams(command);
        if (typeof params.level === "string") {
          this.currentThinkingLevel = params.level;
        }
        this.respond(command.id, name);
        break;
      }
      case "get_commands":
        this.respond(command.id, name, {
          commands: [
            {
              name: "review",
              description: "Review the current change with the active worker.",
              source: "prompt",
            },
            {
              name: "skill:frontend-polish",
              description: "Apply frontend polish checklist to the prompt.",
              source: "skill",
            },
            {
              name: "fake-worker-command",
              description: "Command discovered from the active fake Pi worker.",
              source: "extension",
            },
          ],
        });
        break;
      default:
        this.respond(
          command.id,
          name || "unknown",
          undefined,
          `Fake RPC does not implement command: ${name || "<missing>"}`,
        );
        break;
    }
  }

  private getState(): PiState {
    return {
      sessionId: this.shouldPersistSessionFile
        ? path.basename(this.sessionFile, ".jsonl")
        : "fake-session-1",
      sessionFile: this.sessionFile,
      cwd: this.options.getStateCwd ?? process.cwd(),
      model: this.options.productionShaped
        ? {
            id: this.currentModel,
            name: this.modelDisplayName(this.currentModel),
            provider: this.currentProvider,
            contextWindow: 128000,
          }
        : this.currentModel,
      provider: this.currentProvider,
      thinkingLevel: this.currentThinkingLevel,
      isStreaming: this.agentActive,
    };
  }

  private getSessionStats(): JsonObject {
    const usageMessages = this.messages
      .map((message) => message.usage)
      .filter(
        (usage): usage is Record<string, unknown> =>
          Boolean(usage) && typeof usage === "object" && !Array.isArray(usage),
      );
    // An omitted provider usage block is unknown, not an authoritative zero.
    if (usageMessages.length === 0) return {};
    const number = (usage: Record<string, unknown>, keys: string[]): number => {
      for (const key of keys) {
        const value = usage[key];
        if (typeof value === "number" && Number.isFinite(value) && value >= 0) {
          return value;
        }
      }
      return 0;
    };
    const totals: {
      input: number;
      output: number;
      cacheRead: number;
      cacheWrite: number;
      cost: number;
    } = usageMessages.reduce<{
      input: number;
      output: number;
      cacheRead: number;
      cacheWrite: number;
      cost: number;
    }>(
      (acc, usage) => {
        acc.input += number(usage, ["inputTokens", "input"]);
        acc.output += number(usage, ["outputTokens", "output"]);
        acc.cacheRead += number(usage, ["cacheReadTokens", "cacheRead"]);
        acc.cacheWrite += number(usage, ["cacheWriteTokens", "cacheWrite"]);
        acc.cost += number(usage, ["totalCostUsd", "cost"]);
        return acc;
      },
      { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 },
    );
    const total =
      totals.input + totals.output + totals.cacheRead + totals.cacheWrite;
    return {
      tokens: {
        input: totals.input,
        output: totals.output,
        cacheRead: totals.cacheRead,
        cacheWrite: totals.cacheWrite,
        total,
      },
      cost: totals.cost,
      contextUsage: {
        tokens: totals.input + totals.cacheRead + totals.cacheWrite,
        contextWindow: 128000,
      },
    };
  }

  private handlePrompt(command: FakeCommandRecord): void {
    const params = commandParams(command);
    const text =
      typeof params.message === "string"
        ? params.message
        : typeof params.text === "string"
          ? params.text
          : "";
    const recordedTaskPrompt = this.decodeTaskSessionPrompt(text);
    if (
      recordedTaskPrompt !== undefined &&
      this.options.failTaskPromptRecordWhileActive &&
      this.agentActive
    ) {
      this.respond(
        command.id,
        "prompt",
        undefined,
        "Fake RPC configured to reject task-session prompt records while active.",
      );
      this.traceFixture("task_session_prompt_record_rejected_while_active");
      return;
    }
    const userText = recordedTaskPrompt ?? text;
    const userMessage: PiMessage = {
      id: `msg_user_${this.promptCounter + 1}`,
      role: "user",
      content: this.options.structuredMessages
        ? [
            { type: "text", text: userText },
            { type: "fixture-metadata", value: "preserve" },
          ]
        : userText,
      createdAt: Date.now(),
    };
    this.messages.push(userMessage);
    const persisted = this.appendPersistedMessage(userMessage);
    this.signalReceipt(this.options.promptReceiptSignalFile, "prompt");
    if (this.options.exitAfterPromptReceipt) {
      // Do not claim an accepted receipt unless the fixture persisted it first.
      if (!persisted) {
        process.stderr.write(
          "fake-rpc: prompt was not durably persisted before crash injection\n",
        );
        process.exit(1);
      }
      // The durable user turn was accepted before the RPC acknowledgement was
      // lost. This deliberately models a transport disconnect, not rejection.
      process.exit(42);
    }
    if (recordedTaskPrompt !== undefined) {
      this.promptCounter += 1;
      this.respondPrompt(command.id);
      this.traceFixture("task_session_prompt_recorded");
      return;
    }
    const images = params.images;
    if (Array.isArray(images) && images.length > 0)
      this.traceFixture(`prompt_images:${images.length}`);
    if (this.options.promptScenario === "routing") {
      this.traceFixture("ordinary_prompt");
      const synthesisMarker = text.match(
        /<!-- pi-deck-synthesis-delivery:v1:([^\s]+) -->/,
      )?.[1];
      if (synthesisMarker)
        this.traceFixture(`synthesis_dispatch:${synthesisMarker}`);
    }
    this.promptCounter += 1;
    const assistantId = `msg_assistant_${this.promptCounter}`;
    this.agentActive = true;

    this.respondPrompt(command.id);
    this.write({
      type: "agent_start",
      runId: `run_${this.promptCounter}`,
      messageId: assistantId,
    });

    if (this.options.intermediateAgentEnd) {
      // Pi may recover after an agent_end without scheduling an automatic retry.
      // Keep the final response pending so E2E can verify Deck waits for settle.
      this.traceFixture("intermediate_agent_end");
      this.write({ type: "agent_end", willRetry: false });
    }

    if (this.options.plannerRetryWithUsage) {
      this.completeRetryingPlannerPrompt(assistantId, text);
      return;
    }

    if (
      this.options.promptScenario === "delegate" &&
      !this.isDirectHandlingOverride(text)
    ) {
      this.exerciseDelegationBridge(text);
    }

    const authExpired = this.shouldEmitOpenAiCodexAuthExpiry();
    if (this.shouldFailPrompt(text) || authExpired) {
      const errorMessage = authExpired
        ? "Provided authentication token is expired."
        : "Usage limit reached for fake provider.";
      const timestamp = Date.now();
      const failedAssistant = {
        id: assistantId,
        role: "assistant",
        content: [],
        api: "openai-completions",
        provider: this.currentProvider,
        model: this.currentModel,
        responseId: assistantId,
        usage: this.options.includeUsage
          ? {
              inputTokens: 100,
              outputTokens: 10,
              cacheReadTokens: 5,
              cacheWriteTokens: 0,
              totalTokens: 115,
              ...(this.options.omitUsageCost ? {} : { totalCostUsd: 0.05 }),
            }
          : {
              input: 0,
              output: 0,
              cacheRead: 0,
              cacheWrite: 0,
              totalTokens: 0,
              cost: {
                input: 0,
                output: 0,
                cacheRead: 0,
                cacheWrite: 0,
                total: 0,
              },
            },
        stopReason: "error",
        errorMessage,
        createdAt: timestamp,
        timestamp,
      };
      // A terminal provider failure is a real assistant turn. Keep the fake
      // RPC's live and durable session views aligned with its terminal event.
      const persistedFailedAssistant = failedAssistant as unknown as PiMessage;
      this.messages.push(persistedFailedAssistant);
      this.appendPersistedMessage(persistedFailedAssistant);
      this.agentActive = false;
      // Mirror Pi 0.81's assistant-stream failure and terminal event shapes,
      // rather than the legacy fixture-only status/error fields.
      this.write({
        type: "message_update",
        message: failedAssistant,
        assistantMessageEvent: {
          type: "error",
          reason: "error",
          error: failedAssistant,
        },
      });
      this.write({
        type: "agent_end",
        messages: [failedAssistant],
        willRetry: false,
      });
      this.write({ type: "agent_settled" });
      return;
    }

    if (this.options.promptScenario === "subagent") {
      this.emitSubagentActivityScenarioEvents(assistantId, text);
      return;
    }

    const isExtensionUiScenario =
      this.options.promptScenario === "extension-ui" ||
      this.options.promptScenario === "extension-ui-terminal" ||
      this.options.promptScenario === "tool-error-extension-ui" ||
      this.options.promptScenario === "extension-ui-error" ||
      this.options.promptScenario === "all";
    const promptScenarioDelayMs = this.emitPromptScenarioEvents(assistantId);
    if (this.options.promptScenario === "extension-ui-error") {
      const id = "ext_fake_dialog_1";
      // Retain the pending request after the terminal event so an E2E response
      // exercises Pi Deck's acknowledgement path instead of being rejected by
      // the fixture as no longer pending.
      const timer = setTimeout(() => {
        if (this.pendingExtensionUi?.id === id) {
          this.pendingExtensionUi = undefined;
        }
      }, this.options.extensionUiAutoCompleteTimeoutMs);
      this.pendingExtensionUi = { id, assistantId, promptText: text, timer };
      const errorMessage =
        "Fake provider failed after requesting extension input.";
      const failedAssistant = {
        role: "assistant",
        content: [],
        api: "openai-completions",
        provider: this.currentProvider,
        model: this.currentModel,
        responseId: assistantId,
        stopReason: "error",
        errorMessage,
        timestamp: Date.now(),
      };
      // Mirror Pi's provider-failure sequence: the assistant error update
      // precedes its fieldless terminal agent_end while the dialog overlaps it.
      this.currentTimers.push(
        setTimeout(
          () => {
            this.agentActive = false;
            this.write({
              type: "message_update",
              message: failedAssistant,
              assistantMessageEvent: {
                type: "error",
                reason: "error",
                error: failedAssistant,
              },
            });
            this.write({
              type: "agent_end",
              messages: [failedAssistant],
              willRetry: false,
            });
            this.write({ type: "agent_settled" });
          },
          Math.max(1, this.options.streamDelayMs),
        ),
      );
      return;
    }
    if (isExtensionUiScenario) {
      const id = "ext_fake_dialog_1";
      const terminalBeforeResponse =
        this.options.promptScenario === "extension-ui-terminal";
      const timer = setTimeout(() => {
        if (this.pendingExtensionUi?.id === id) {
          this.pendingExtensionUi = undefined;
          if (!terminalBeforeResponse) this.completePrompt(assistantId, text);
        }
      }, this.options.extensionUiAutoCompleteTimeoutMs);
      this.pendingExtensionUi = { id, assistantId, promptText: text, timer };
      if (terminalBeforeResponse) {
        this.currentTimers.push(
          setTimeout(
            () => {
              const assistantMessage: PiMessage = {
                id: assistantId,
                role: "assistant",
                content: "Completed before extension acknowledgement.",
                provider: this.currentProvider,
                model: this.currentModel,
                stopReason: "stop",
                createdAt: Date.now(),
              };
              this.messages.push(assistantMessage);
              this.appendPersistedMessage(assistantMessage);
              this.agentActive = false;
              this.write({
                type: "message_update",
                messageId: assistantId,
                role: "assistant",
                content: "Completed before extension acknowledgement.",
                done: true,
              });
              this.write({
                type: "agent_end",
                runId: `run_${this.promptCounter}`,
                status: "completed",
                messages: [assistantMessage as unknown as JsonObject],
                willRetry: false,
              });
              this.write({ type: "agent_settled" });
            },
            Math.max(1, this.options.streamDelayMs),
          ),
        );
      }
      return;
    }
    // This fixture's progress is driven entirely by get_messages requests:
    // no timer can accidentally make the parent terminal before the explicit
    // pre-persistence snapshot barrier has been crossed.
    if (this.options.interventionSnapshotRace) return;
    if (
      this.gateTaskRoutingCompletion(text, () =>
        this.completePrompt(assistantId, text, promptScenarioDelayMs),
      )
    )
      return;
    this.completePrompt(assistantId, text, promptScenarioDelayMs);
  }

  private gateTaskRoutingCompletion(
    text: string,
    complete: () => void,
  ): boolean {
    const startedFile = this.options.taskRoutingStartedFile;
    const releaseFile = this.options.taskRoutingReleaseFile;
    if (
      this.options.promptScenario !== "routing" ||
      !startedFile ||
      !releaseFile ||
      !/^Parent context:\n[\s\S]+\n\nOriginal request:\n[\s\S]+\n\nAssigned task:\n/.test(
        text,
      )
    )
      return false;

    // Each private process appends once only after it has accepted the prompt
    // and emitted agent_start. The E2E can therefore observe the scheduler's
    // complete first wave without relying on how quickly fake streams finish.
    fs.mkdirSync(path.dirname(startedFile), { recursive: true });
    fs.appendFileSync(startedFile, `${this.sessionFile}\n`);
    if (fs.existsSync(releaseFile)) {
      complete();
      return true;
    }

    const releasePoll = setInterval(() => {
      if (!fs.existsSync(releaseFile)) return;
      clearInterval(releasePoll);
      this.currentTimers = this.currentTimers.filter(
        (timer) => timer !== releasePoll,
      );
      complete();
    }, 5);
    this.currentTimers.push(releasePoll);
    return true;
  }

  private shouldEmitOpenAiCodexAuthExpiry(): boolean {
    if (!this.options.openAiCodexAuthExpired) return false;
    const marker = this.options.openAiCodexAuthExpiredOnceFile;
    if (!marker) return true;
    try {
      fs.mkdirSync(path.dirname(marker), { recursive: true });
      fs.writeFileSync(marker, "expired\\n", { flag: "wx" });
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
      throw error;
    }
  }

  private shouldFailPrompt(text: string): boolean {
    if (this.options.promptScenario === "error") return true;
    if (
      this.options.promptErrorPrefix === undefined ||
      !text.startsWith(this.options.promptErrorPrefix)
    )
      return false;
    const onceFile = this.options.promptErrorOnceFile;
    if (!onceFile) return true;
    try {
      fs.writeFileSync(onceFile, "failed\\n", { flag: "wx" });
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
      throw error;
    }
  }

  private decodeTaskSessionPrompt(text: string): string | undefined {
    const prefix = "/deck-task-prompt ";
    if (!text.startsWith(prefix)) return undefined;
    try {
      const payload: unknown = JSON.parse(
        Buffer.from(text.slice(prefix.length).trim(), "base64url").toString(
          "utf8",
        ),
      );
      const prompt = (payload as { prompt?: unknown }).prompt;
      return typeof prompt === "string" && prompt.trim()
        ? prompt.trim()
        : undefined;
    } catch {
      return undefined;
    }
  }

  /**
   * The fake delegate scenario models the explicit user override in Deck's
   * delegate instruction. Keeping it here makes the GUI acceptance path
   * deterministic without asking a model to interpret the prompt.
   */
  private isDirectHandlingOverride(text: string): boolean {
    return /\bhandle(?:\s+this)?\s+directly\b/i.test(text);
  }

  private environmentProbeResponse(): string {
    const result = childProcess.spawnSync("aws", ["--version"], {
      encoding: "utf8",
      timeout: 5000,
    });
    if (result.error) {
      return `AWS probe failed: ${result.error.message}`;
    }
    if (result.status !== 0) {
      return `AWS probe failed: ${(result.stderr || result.stdout || `exit ${result.status}`).trim()}`;
    }
    return `AWS probe succeeded: ${(result.stdout || result.stderr).trim()}`;
  }

  private completeRetryingPlannerPrompt(
    assistantId: string,
    text: string,
  ): void {
    this.currentTimers.push(
      setTimeout(
        () => {
          const retryAssistant: PiMessage = {
            ...(this.options.plannerRetryIdlessUsage
              ? {}
              : {
                  id: this.options.plannerRetryReusedMessageId
                    ? assistantId
                    : `${assistantId}_retry_1`,
                }),
            role: "assistant",
            content: "Retryable planner failure.",
            stopReason: "error",
            ...(this.options.plannerRetryWithoutMessageTimestamp
              ? {}
              : { createdAt: Date.now() }),
            usage: {
              inputTokens: 100,
              outputTokens: 10,
              cacheReadTokens: 5,
              cacheWriteTokens: 0,
              totalTokens: 115,
              ...(this.options.omitUsageCost ? {} : { totalCostUsd: 0.05 }),
            },
          };
          this.messages.push(retryAssistant);
          this.appendPersistedMessage(retryAssistant);
          const retryTerminalEvent = {
            type: "agent_end" as const,
            ...(this.options.plannerRetryWithoutTerminalIds
              ? {}
              : { runId: `planner-retry-${this.promptCounter}` }),
            ...(this.options.plannerRetryFieldlessTerminal
              ? {}
              : { messages: [retryAssistant as unknown as JsonObject] }),
            willRetry: true,
          };
          this.traceFixture("intermediate_agent_end");
          this.write(retryTerminalEvent);
          if (this.options.plannerRepeatTerminalObservation) {
            this.write(retryTerminalEvent);
          }
          if (this.options.plannerExitAfterRetry) {
            // Leave a small RPC window so the planner can retrieve the retry
            // transcript, then model the failure before a final agent_end.
            setTimeout(
              () => process.exit(0),
              Math.max(1, this.options.streamDelayMs),
            );
            return;
          }
          this.write({ type: "auto_retry_start", attempt: 1, maxAttempts: 2 });
          this.completePrompt(assistantId, text);
        },
        Math.max(1, this.options.streamDelayMs),
      ),
    );
  }

  private completePrompt(
    assistantId: string,
    text: string,
    initialDelayMs = 0,
  ): void {
    const releaseFile = this.options.promptCompletionReleaseFile;
    if (releaseFile && !fs.existsSync(releaseFile)) {
      const releasePoll = setInterval(() => {
        if (!fs.existsSync(releaseFile)) return;
        clearInterval(releasePoll);
        this.currentTimers = this.currentTimers.filter(
          (timer) => timer !== releasePoll,
        );
        this.completePrompt(assistantId, text, initialDelayMs);
      }, 5);
      // abort/close already clear all currentTimers, including this barrier.
      this.currentTimers.push(releasePoll);
      return;
    }
    const decision = this.workflowDecision(text);
    const chunks =
      decision !== undefined
        ? [String(decision)]
        : this.options.responseText !== undefined
          ? [this.options.responseText]
          : text.includes("Task-session synthesis for:")
            ? ["Synthesis observed:\n", text]
            : this.options.promptScenario === "routing"
              ? [
                  "Ordinary routing fixture accepted ",
                  `(${this.options.taskRoutingFixture ?? "default"}).`,
                ]
              : this.options.promptScenario === "env-probe"
                ? [this.environmentProbeResponse()]
                : this.options.productionShaped
                  ? [
                      "I’ll review the workspace",
                      " and summarize the next steps.",
                    ]
                  : ["Fake response", " to: ", text || "(empty prompt)"];
    let accumulated = "";
    chunks.forEach((chunk, index) => {
      this.currentTimers.push(
        setTimeout(
          () => {
            accumulated += chunk;
            this.write({
              type: "message_update",
              messageId: assistantId,
              role: "assistant",
              delta: chunk,
              content: accumulated,
              done: false,
            });
          },
          initialDelayMs + this.options.streamDelayMs * (index + 1),
        ),
      );
    });
    this.currentTimers.push(
      setTimeout(
        () => {
          this.agentActive = false;
          const completedAt = Date.now();
          const assistantMessage: PiMessage = {
            ...(this.options.plannerRetryIdlessUsage
              ? {}
              : { id: assistantId }),
            role: "assistant",
            content: this.options.structuredMessages
              ? [
                  { type: "thinking", text: "fixture reasoning is not copy" },
                  { type: "text", text: accumulated },
                  { type: "fixture-metadata", value: "preserve" },
                ]
              : accumulated,
            // Provider attribution is required to verify an OpenAI Codex
            // credential repair; another provider's success must not clear it.
            provider: this.currentProvider,
            model: this.currentModel,
            // Persist Pi's authoritative terminal result so snapshot recovery
            // cannot mistake this completed turn for a streamed partial.
            stopReason: "stop",
            ...(this.options.structuredMessages
              ? { timestamp: completedAt }
              : { createdAt: completedAt }),
            ...(this.options.includeUsage
              ? {
                  usage: {
                    inputTokens: 100,
                    outputTokens: 10,
                    cacheReadTokens: 5,
                    cacheWriteTokens: 0,
                    totalTokens: 115,
                    ...(this.options.omitUsageCost
                      ? {}
                      : { totalCostUsd: 0.05 }),
                  },
                }
              : {}),
          };
          this.messages.push(assistantMessage);
          this.appendPersistedMessage(assistantMessage);
          if (!this.options.dropCompletionEvents) {
            this.write({
              type: "message_update",
              messageId: assistantId,
              role: "assistant",
              content: accumulated,
              done: true,
            });
            if (!this.options.dropAgentEnd) {
              const terminalAssistant = this.options.plannerTerminalWithoutUsage
                ? (() => {
                    const compact = { ...assistantMessage };
                    delete compact.usage;
                    return compact;
                  })()
                : assistantMessage;
              this.write({
                type: "agent_end",
                runId: `run_${this.promptCounter}`,
                status: "completed",
                ...(this.options.plannerFieldlessTerminalEventUsage &&
                this.options.includeUsage
                  ? {
                      usage: {
                        inputTokens: 100,
                        outputTokens: 10,
                        cacheReadTokens: 5,
                        cacheWriteTokens: 0,
                        totalTokens: 115,
                        ...(this.options.omitUsageCost
                          ? {}
                          : { totalCostUsd: 0.05 }),
                      },
                    }
                  : {}),
                ...(this.options.productionShaped &&
                !this.options.plannerFinalFieldlessTerminal
                  ? {
                      messages: this.options.plannerTerminalHistory
                        ? (this.messages as unknown as JsonObject[])
                        : [terminalAssistant as unknown as JsonObject],
                      willRetry: false,
                    }
                  : {}),
              });
              if (this.options.plannerExitAfterTerminalEventUsage) {
                // Let the event flush, then make a follow-up get_messages RPC
                // fail exactly as a teardown race would.
                setTimeout(() => process.exit(0), 0);
                return;
              }
            }
            // Pi consumes queued follow-ups as new user turns only after the
            // active turn ends. Persist that turn before the next settlement so
            // history probes exercise the real receipt boundary.
            if (this.consumeQueuedFollowUp()) return;
            this.write({ type: "agent_settled" });
          }
        },
        initialDelayMs + this.options.streamDelayMs * (chunks.length + 1),
      ),
    );
  }

  private workflowDecision(text: string): boolean | undefined {
    if (!text.includes("Return exactly true or false, with no other text."))
      return undefined;
    const stateFile = this.options.workflowDecisionStateFile;
    const index = stateFile
      ? this.allocateWorkflowDecisionIndex(stateFile)
      : this.workflowDecisionIndex;
    const decision = this.options.workflowDecisions[index];
    if (decision === undefined) return undefined;
    if (!stateFile) this.workflowDecisionIndex += 1;
    return decision;
  }

  /** Allocate across independent fake Pi processes without duplicate decisions. */
  private allocateWorkflowDecisionIndex(stateFile: string): number {
    const lockFile = `${stateFile}.lock`;
    let lock: number | undefined;
    while (lock === undefined) {
      try {
        lock = fs.openSync(lockFile, "wx");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);
      }
    }
    try {
      const index =
        Number.parseInt(fs.readFileSync(stateFile, "utf8"), 10) || 0;
      fs.writeFileSync(stateFile, String(index + 1));
      return index;
    } finally {
      fs.closeSync(lock);
      fs.unlinkSync(lockFile);
    }
  }

  private emitPromptScenarioEvents(assistantId: string): number {
    const scenario = this.options.promptScenario;
    const shouldEmit = (target: PromptScenario): boolean =>
      scenario === target ||
      scenario === "all" ||
      (scenario === "tool-error-extension-ui" &&
        (target === "tool-error" || target === "extension-ui")) ||
      ((scenario === "extension-ui-error" ||
        scenario === "extension-ui-terminal") &&
        target === "extension-ui");

    if (this.options.delegatedStatusFixture) {
      const delayMs = Math.max(1, this.options.streamDelayMs);
      const results = (states: string[]) =>
        states.map((status, index) => ({
          agent: `fixture-${index + 1}`,
          status,
        }));
      const update = (
        toolCallId: string,
        parentPhase: string,
        states: string[],
      ): JsonObject => ({
        type: "tool_execution_update",
        toolCallId,
        toolName: "subagent",
        partialResult: {
          content: [
            {
              type: "text",
              text: `Delegated fixture phase: ${parentPhase}`,
            },
          ],
          details: {
            mode: "parallel",
            parentPhase,
            results: results(states),
          },
        },
      });
      this.currentTimers.push(
        setTimeout(() => {
          this.write({
            type: "tool_execution_start",
            toolCallId: "delegated_status_primary",
            toolName: "subagent",
            args: { tasks: [{}, {}, {}] },
          });
          this.write({
            type: "tool_execution_start",
            toolCallId: "delegated_status_independent",
            toolName: "subagent",
            args: { tasks: [{}] },
          });
        }, delayMs),
        setTimeout(() => {
          this.write(
            update("delegated_status_primary", "running-children", [
              "completed",
              "running",
              "running",
            ]),
          );
          this.write(
            update("delegated_status_independent", "running-children", [
              "running",
            ]),
          );
        }, delayMs * 2),
        setTimeout(
          () =>
            this.write(
              update("delegated_status_primary", "processing", [
                "completed",
                "completed",
                "failed",
              ]),
            ),
          delayMs * 3,
        ),
        setTimeout(
          () =>
            this.write(
              update("delegated_status_primary", "synthesizing", [
                "completed",
                "completed",
                "failed",
              ]),
            ),
          delayMs * 4,
        ),
        setTimeout(
          () =>
            this.write({
              type: "tool_execution_end",
              toolCallId: "delegated_status_primary",
              toolName: "subagent",
              status: "completed",
              result: {
                content: [{ type: "text", text: "Primary handoff complete" }],
                details: {
                  mode: "parallel",
                  parentPhase: "completed",
                  results: results(["completed", "completed", "failed"]),
                },
              },
            }),
          delayMs * 5,
        ),
        setTimeout(
          () =>
            this.write({
              type: "tool_execution_end",
              toolCallId: "delegated_status_independent",
              toolName: "subagent",
              status: "error",
              isError: true,
              result: {
                content: [
                  { type: "text", text: "Independent delegation failed" },
                ],
                details: {
                  mode: "parallel",
                  parentPhase: "failed",
                  results: results(["failed"]),
                },
              },
            }),
          delayMs * 6,
        ),
      );
      return delayMs * 6;
    }

    if (this.options.taskSessionProgressFixture) {
      const delayMs = Math.max(1, this.options.streamDelayMs);
      this.currentTimers.push(
        setTimeout(
          () =>
            this.write({
              type: "tool_execution_start",
              toolCallId: "task_progress_tool",
              toolName: "read",
              args: { path: "private/never-forwarded" },
            }),
          delayMs,
        ),
        setTimeout(
          () =>
            this.write({
              type: "tool_execution_update",
              toolCallId: "task_progress_tool",
              toolName: "read",
              output: "private tool output never forwarded",
            }),
          delayMs * 2,
        ),
        setTimeout(
          () =>
            this.write({
              type: "tool_execution_end",
              toolCallId: "task_progress_tool",
              toolName: "read",
              status: "completed",
              output: "private tool output never forwarded",
            }),
          delayMs * 3,
        ),
      );
      return delayMs * 3;
    }

    if (shouldEmit("queue")) {
      this.steering.splice(0, this.steering.length, "Queued steering fixture");
      this.followUp.splice(
        0,
        this.followUp.length,
        "Queued follow-up fixture one",
        "Queued follow-up fixture two",
      );
      this.emitQueueUpdate();
    }

    if (shouldEmit("compaction")) {
      this.write({ type: "compaction_start", reason: "fake-fixture" });
      this.write({ type: "compaction_end", status: "completed" });
    }

    if (shouldEmit("retry")) {
      this.write({ type: "auto_retry_start", attempt: 1, maxAttempts: 2 });
      this.write({ type: "auto_retry_end", attempt: 1, status: "recovered" });
    }

    if (scenario === "tool-heavy") {
      this.write({
        type: "message_update",
        messageId: `thinking_${assistantId}`,
        assistantMessageEvent: {
          type: "thinking_delta",
          content: "Inspecting project files before answering.",
        },
        done: true,
      });
      [
        {
          id: "tool_fake_read",
          name: "read",
          args: { path: "src/renderer/App.tsx" },
          output: "read App.tsx",
        },
        {
          id: "tool_fake_search",
          name: "search",
          args: { pattern: "TimelineRow" },
          output: "found timeline renderer",
        },
        ...Array.from({ length: 56 }, (_, index) => ({
          id: `tool_fake_read_${index + 1}`,
          name: "read",
          args: { path: `src/renderer/fixture-${index + 1}.ts` },
          output: `read fixture file ${index + 1}`,
        })),
        {
          id: "tool_fake_bash",
          name: "bash",
          args: { command: "npm test -- --run src/renderer/App.test.ts" },
          output: "renderer tests passed",
          stdout: "renderer tests passed",
          exitCode: 0,
        },
      ].forEach((tool) => {
        this.write({
          type: "tool_execution_start",
          toolCallId: tool.id,
          toolName: tool.name,
          args: tool.args,
        });
        this.write({
          type: "tool_execution_end",
          toolCallId: tool.id,
          toolName: tool.name,
          args: tool.args,
          status: "completed",
          output: tool.output,
          ...("stdout" in tool && typeof tool.stdout === "string"
            ? { stdout: tool.stdout }
            : {}),
          ...("stderr" in tool && typeof tool.stderr === "string"
            ? { stderr: tool.stderr }
            : {}),
          ...("exitCode" in tool && typeof tool.exitCode === "number"
            ? { exitCode: tool.exitCode }
            : {}),
        });
      });
    }

    if (scenario === "tool-stream-scroll") {
      return this.emitToolStreamScrollScenarioEvents(assistantId);
    }

    const toolFailed =
      scenario === "tool-error" || scenario === "tool-error-extension-ui";
    if (shouldEmit("tool") || toolFailed) {
      const fixtureToolName = toolFailed ? "bash" : "read";
      const fixtureToolArgs = toolFailed
        ? { command: "npm test -- --run fake-failure.test.ts" }
        : undefined;
      this.write({
        type: "tool_execution_start",
        toolCallId: "tool_fake_1",
        toolName: fixtureToolName,
        ...(fixtureToolArgs ? { args: fixtureToolArgs } : {}),
      });
      this.write({
        type: "tool_execution_update",
        toolCallId: "tool_fake_1",
        toolName: fixtureToolName,
        ...(fixtureToolArgs ? { args: fixtureToolArgs } : {}),
        output: "partial tool output",
      });
      this.write({
        type: "tool_execution_end",
        toolCallId: "tool_fake_1",
        toolName: fixtureToolName,
        ...(fixtureToolArgs ? { args: fixtureToolArgs } : {}),
        status: toolFailed ? "error" : "completed",
        isError: toolFailed,
        output: toolFailed
          ? "fake tool failed"
          : "final tool output https://example.com/tool-output",
        ...(toolFailed
          ? { stderr: "fake command failed on stderr", exitCode: 1 }
          : {}),
      });
    }

    if (shouldEmit("extension-ui")) {
      const method = this.options.extensionUiMethod;
      this.write({
        type: "extension_ui_request",
        id: "ext_fake_dialog_1",
        messageId: assistantId,
        method,
        title: this.options.productionShaped
          ? "Workspace approval"
          : `Fake ${method}`,
        ...(method === "confirm"
          ? {
              message: this.options.productionShaped
                ? "Allow Pi to continue with this workspace action?"
                : "Approve fake extension UI request?",
            }
          : {}),
        ...(method === "select" ? { options: ["Allow", "Block"] } : {}),
        ...(method === "input" ? { placeholder: "Type a fake value" } : {}),
        ...(method === "editor" ? { prefill: "Fake editable text" } : {}),
        timeout: this.options.extensionUiAutoCompleteTimeoutMs,
      });
      if (this.options.exitAfterExtensionUiRequest) {
        // Let the request flush before simulating a backend that dies while
        // its extension input is still pending.
        this.currentTimers.push(
          setTimeout(() => process.exit(42), this.options.streamDelayMs),
        );
      }
    }

    return 0;
  }

  private emitToolStreamScrollScenarioEvents(assistantId: string): number {
    const delayMs = Math.max(1, this.options.streamDelayMs);
    let tick = 0;
    const schedule = (record: JsonObject): void => {
      tick += 1;
      this.currentTimers.push(
        setTimeout(() => this.write(record), delayMs * tick),
      );
    };

    schedule({
      type: "message_update",
      messageId: `thinking_${assistantId}`,
      assistantMessageEvent: {
        type: "thinking_delta",
        content: "Following a long stream of tool activity.",
      },
      done: true,
    });

    Array.from({ length: 18 }, (_, index) => {
      const toolIndex = index + 1;
      const toolName = toolIndex % 2 === 0 ? "search" : "read";
      const args =
        toolName === "search"
          ? { pattern: `scroll-fixture-${toolIndex}` }
          : { path: `src/renderer/scroll-fixture-${toolIndex}.ts` };
      schedule({
        type: "tool_execution_start",
        toolCallId: `tool_scroll_${toolIndex}`,
        toolName,
        args,
      });
      schedule({
        type: "tool_execution_end",
        toolCallId: `tool_scroll_${toolIndex}`,
        toolName,
        args,
        status: "completed",
        output: `${toolName} scroll fixture ${toolIndex}`,
      });
    });

    const commandArgs = { command: "node scripts/long-running-output.js" };
    schedule({
      type: "tool_execution_start",
      toolCallId: "tool_scroll_streaming_command",
      toolName: "bash",
      args: commandArgs,
    });
    Array.from({ length: 8 }, (_, index) => {
      const lineCount = index + 1;
      const stdout = Array.from(
        { length: lineCount },
        (_, lineIndex) => `streamed stdout line ${lineIndex + 1}`,
      ).join("\n");
      schedule({
        type: "tool_execution_update",
        toolCallId: "tool_scroll_streaming_command",
        toolName: "bash",
        args: commandArgs,
        stdout,
        output: stdout,
      });
    });
    schedule({
      type: "tool_execution_end",
      toolCallId: "tool_scroll_streaming_command",
      toolName: "bash",
      args: commandArgs,
      status: "completed",
      stdout:
        "streamed stdout line 1\nstreamed stdout line 2\nstreamed stdout line 3",
      output: "streamed command completed",
      exitCode: 0,
    });

    return delayMs * (tick + 1);
  }

  private emitSubagentActivityScenarioEvents(
    assistantId: string,
    promptText: string,
  ): void {
    const selected = this.selectSubagentActivityFixture(promptText);
    const { fixture, kind } = selected;

    // Production Pi persists the assistant tool call and its toolResult as
    // messages while also streaming tool_execution_* events. Keeping both
    // paths lets E2E prove live updates and snapshot restoration independently.
    const toolCallMessage = {
      id: `msg_subagent_call_${this.promptCounter}`,
      role: "assistant",
      content: [
        {
          type: "toolCall",
          id: fixture.toolCallId,
          name: "subagent",
          arguments: fixture.args,
        },
      ],
      provider: this.currentProvider,
      model: this.currentModel,
      stopReason: "toolUse",
      createdAt: Date.now(),
    } as unknown as PiMessage;
    this.messages.push(toolCallMessage);
    this.appendPersistedMessage(toolCallMessage);

    this.write({
      type: "tool_execution_start",
      toolCallId: fixture.toolCallId,
      toolName: "subagent",
      args: fixture.args,
    });

    const emitPartial = (index: number): void => {
      const partialResult = fixture.partialResults[index];
      if (partialResult === undefined) return;
      this.write({
        type: "tool_execution_update",
        toolCallId: fixture.toolCallId,
        toolName: "subagent",
        args: fixture.args,
        partialResult,
      });
    };
    const finish = (): void => {
      const toolResultMessage = {
        id: `msg_subagent_result_${this.promptCounter}`,
        role: "toolResult",
        toolCallId: fixture.toolCallId,
        toolName: "subagent",
        content: fixture.result.content,
        details: fixture.result.details,
        isError: fixture.isError,
        createdAt: Date.now(),
      } as unknown as PiMessage;
      this.messages.push(toolResultMessage);
      this.appendPersistedMessage(toolResultMessage);
      this.write({
        type: "tool_execution_end",
        toolCallId: fixture.toolCallId,
        toolName: "subagent",
        args: fixture.args,
        result: fixture.result,
        isError: fixture.isError,
      });
      this.completePrompt(assistantId, promptText);
    };

    if (kind === "parallel") {
      this.afterSubagentFixtureBarrier("parallel-update-1", () => {
        emitPartial(0);
        this.afterSubagentFixtureBarrier("parallel-update-2", () => {
          emitPartial(1);
          this.afterSubagentFixtureBarrier("parallel-finish", finish);
        });
      });
      return;
    }
    if (kind === "single") {
      this.afterSubagentFixtureBarrier("single-update-1", () => {
        emitPartial(0);
        this.afterSubagentFixtureBarrier("single-update-2", () => {
          emitPartial(1);
          this.afterSubagentFixtureBarrier("single-finish", finish);
        });
      });
      return;
    }
    if (kind === "cancellation") {
      this.afterSubagentFixtureBarrier("cancellation-update", () => {
        emitPartial(0);
        // Deliberately remain pending. handleAbort emits only the parent
        // terminal events, matching an interrupted tool call that never
        // publishes tool_execution_end.
      });
      return;
    }
    if (kind === "malformed") {
      this.afterSubagentFixtureBarrier("malformed-update", () => {
        emitPartial(0);
        this.afterSubagentFixtureBarrier("malformed-finish", finish);
      });
      return;
    }
    if (kind === "oversized") {
      this.afterSubagentFixtureBarrier("oversized-update", () => {
        emitPartial(0);
        this.afterSubagentFixtureBarrier("oversized-finish", finish);
      });
      return;
    }

    this.afterSubagentFixtureBarrier("chain-update-1", () => {
      emitPartial(0);
      this.afterSubagentFixtureBarrier("chain-finish", finish);
    });
  }

  private selectSubagentActivityFixture(promptText: string): {
    fixture: SubagentActivityFixture;
    kind:
      | "single"
      | "parallel"
      | "chain"
      | "cancellation"
      | "malformed"
      | "oversized";
  } {
    const id = this.promptCounter;
    if (/\bcancell(?:ation|able)\b|\babort\b/i.test(promptText)) {
      return {
        fixture: createCancellationSubagentActivityFixture(
          `tool_subagent_cancellation_${id}`,
        ),
        kind: "cancellation",
      };
    }
    if (/\bmalformed\b|\bunsupported\b/i.test(promptText)) {
      return {
        fixture: createMalformedSubagentActivityFixture(
          `tool_subagent_malformed_${id}`,
        ),
        kind: "malformed",
      };
    }
    if (/\boversized\b/i.test(promptText)) {
      return {
        fixture: createOversizedSubagentActivityFixture(
          `tool_subagent_oversized_${id}`,
        ),
        kind: "oversized",
      };
    }
    if (/\bchain\b/i.test(promptText)) {
      return {
        fixture: createChainFailureSubagentActivityFixture(
          `tool_subagent_chain_${id}`,
        ),
        kind: "chain",
      };
    }
    if (/\bsingle\b/i.test(promptText)) {
      return {
        fixture: createSingleSuccessSubagentActivityFixture(
          `tool_subagent_single_${id}`,
        ),
        kind: "single",
      };
    }
    return {
      fixture: createParallelSubagentActivityFixture(
        `tool_subagent_parallel_${id}`,
      ),
      kind: "parallel",
    };
  }

  private afterSubagentFixtureBarrier(
    markerName: string,
    callback: () => void,
  ): void {
    const directory = this.options.subagentActivityBarrierDir;
    if (directory === undefined) {
      this.currentTimers.push(
        setTimeout(callback, Math.max(1, this.options.streamDelayMs)),
      );
      return;
    }

    const marker = path.join(directory, markerName);
    const waitForMarker = (): void => {
      if (fs.existsSync(marker)) {
        callback();
        return;
      }
      this.currentTimers.push(setTimeout(waitForMarker, 5));
    };
    waitForMarker();
  }

  private handleExtensionUiResponse(command: FakeCommandRecord): void {
    const id = typeof command.id === "string" ? command.id : undefined;
    const pending = this.pendingExtensionUi;
    if (id === undefined || pending === undefined || pending.id !== id) {
      return;
    }
    clearTimeout(pending.timer);
    this.pendingExtensionUi = undefined;
    // These fixtures have already emitted their terminal event. Accepting the
    // late dialog response must not manufacture another completion. The
    // success fixture also emits one duplicate acknowledgement so renderer
    // idempotence is exercised through real IPC.
    if (this.options.promptScenario === "extension-ui-error") return;
    if (this.options.promptScenario === "extension-ui-terminal") {
      this.write({ type: "extension_ui_response_sent", requestId: id });
      return;
    }
    this.completePrompt(pending.assistantId, pending.promptText);
  }

  private signalReceipt(file: string | undefined, kind: string): void {
    if (!file) return;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.appendFileSync(file, `${kind}\n`);
  }

  /** Consume exactly one queued follow-up as Pi's next durable user turn. */
  private consumeQueuedFollowUp(): boolean {
    const text = this.followUp.shift();
    if (text === undefined) return false;
    const userMessage: PiMessage = {
      id: `msg_user_${this.promptCounter + 1}`,
      role: "user",
      content: text,
      createdAt: Date.now(),
    };
    this.messages.push(userMessage);
    const persisted = this.appendPersistedMessage(userMessage);
    const synthesisMarker = text.match(
      /<!-- pi-deck-synthesis-delivery:v1:([0-9a-f-]+) -->/i,
    )?.[1];
    if (synthesisMarker)
      this.traceFixture(`synthesis_dispatch:${synthesisMarker}`);
    // A crash fixture cannot claim a receipt for a turn that never reached its
    // session history. Fail loudly instead of weakening the receipt boundary.
    if (
      !persisted &&
      (this.options.exitAfterFollowUpReceipt ||
        this.options.clearActiveOnStartEnabledFileAfterFollowUpReceipt)
    ) {
      process.stderr.write(
        "fake-rpc: queued follow_up was not durably persisted before crash injection\n",
      );
      process.exit(1);
    }
    this.signalReceipt(this.options.followUpReceiptSignalFile, "follow_up");
    // Consume this crash-only barrier at the durable receipt boundary, rather
    // than startup: other runtime initialization can legitimately precede the
    // parent attach that owns this queued follow-up.
    if (
      this.options.clearActiveOnStartEnabledFileAfterFollowUpReceipt &&
      this.options.activeOnStartEnabledFile !== undefined
    ) {
      fs.rmSync(this.options.activeOnStartEnabledFile, { force: true });
    }
    if (this.options.exitAfterFollowUpReceipt) process.exit(42);
    this.emitQueueUpdate();
    this.promptCounter += 1;
    const assistantId = `msg_assistant_${this.promptCounter}`;
    this.agentActive = true;
    this.write({
      type: "agent_start",
      runId: `run_${this.promptCounter}`,
      messageId: assistantId,
    });
    this.completePrompt(assistantId, text);
    return true;
  }

  private handleIntervention(
    command: FakeCommandRecord,
    kind: "steer" | "follow_up",
  ): void {
    const params = commandParams(command);
    const message =
      typeof params.message === "string"
        ? params.message
        : typeof params.text === "string"
          ? params.text
          : "";
    if (kind === "steer") {
      this.steering.push(message);
    } else {
      this.followUp.push(message);
    }
    if (this.options.exitAfterInterventionReceipt) {
      this.emitQueueUpdate();
      // The fake worker has accepted and reported the queue update, but exits
      // before its command response. This is a post-dispatch disconnect, so
      // Deck must preserve an uncertain receipt rather than offer a safe retry.
      if (this.options.persistInterventionBeforeExit) {
        const userMessage: PiMessage = {
          id: `msg_intervention_${this.promptCounter + 1}`,
          role: "user",
          content: message,
          createdAt: Date.now(),
        };
        // Do not add it to this worker's live history: the transport-loss
        // test must first show an unconfirmed local receipt. A resumed worker
        // reloads the persisted turn and supplies the reconciliation evidence.
        this.appendPersistedMessage(userMessage);
      }
      setTimeout(() => process.exit(42), 25);
      return;
    }
    if (this.options.interventionResponseDelayMs > 0) {
      // The first event is emitted before the response deadline. The second
      // is intentionally released after the late acknowledgement so E2E can
      // prove queue reconciliation neither retries nor duplicates either kind.
      this.emitQueueUpdate();
      this.traceFixture(`intervention-delay:${kind}:queue-before-response`);
      const timer = setTimeout(() => {
        this.currentTimers = this.currentTimers.filter(
          (item) => item !== timer,
        );
        this.respond(command.id, kind);
        this.traceFixture(`intervention-delay:${kind}:response-after-timeout`);
        this.emitQueueUpdate();
        this.traceFixture(`intervention-delay:${kind}:queue-after-response`);
      }, this.options.interventionResponseDelayMs);
      this.currentTimers.push(timer);
      return;
    }
    this.respond(command.id, kind);
    this.emitQueueUpdate();
    if (kind === "steer" && this.options.interventionSnapshotRace) {
      this.interventionSnapshotRaceText = message;
      this.interventionSnapshotRaceStage = "awaiting-queued-snapshot";
      this.traceFixture("intervention-race:queue-added");
      return;
    }
    if (kind === "steer" && this.options.consumeSteeringAfterMs > 0) {
      this.currentTimers.push(
        setTimeout(
          () => this.consumeQueuedSteering(),
          this.options.consumeSteeringAfterMs,
        ),
      );
    }
  }

  private advanceInterventionSnapshotRaceAfterSnapshot(): void {
    if (this.interventionSnapshotRaceStage === "awaiting-queued-snapshot") {
      this.traceFixture("intervention-race:queued-snapshot");
      this.steering.shift();
      this.interventionSnapshotRaceStage = "awaiting-removed-snapshot";
      this.emitQueueUpdate();
      this.traceFixture("intervention-race:queue-removed");
      return;
    }
    if (this.interventionSnapshotRaceStage !== "awaiting-removed-snapshot") {
      return;
    }

    this.traceFixture("intervention-race:pre-persistence-snapshot");
    this.interventionSnapshotRaceStage = "complete";
    const text = this.interventionSnapshotRaceText ?? "";
    const userMessage = {
      role: "user",
      content: text,
      createdAt: Date.now(),
    } satisfies PiMessage;
    this.messages.push(userMessage);
    this.appendPersistedMessage(userMessage);
    this.traceFixture("intervention-race:persisted-idless-user");

    const assistantMessage: PiMessage = {
      id: `msg_assistant_${this.promptCounter}`,
      role: "assistant",
      content: "Applied the steering instruction.",
      provider: this.currentProvider,
      model: this.currentModel,
      stopReason: "stop",
      createdAt: Date.now(),
    };
    this.messages.push(assistantMessage);
    this.appendPersistedMessage(assistantMessage);
    this.agentActive = false;
    this.write({
      type: "agent_end",
      messages: [assistantMessage as unknown as JsonObject],
      willRetry: false,
    });
    this.write({ type: "agent_settled" });
    this.traceFixture("intervention-race:terminal");
  }

  private consumeQueuedSteering(): void {
    const text = this.steering.shift();
    if (text === undefined) return;
    this.steeringReceiptCounter += 1;
    const userMessage: PiMessage = {
      id: `msg_user_steering_${this.steeringReceiptCounter}`,
      role: "user",
      content: text,
      createdAt: Date.now(),
    };
    this.messages.push(userMessage);
    this.appendPersistedMessage(userMessage);
    this.emitQueueUpdate();
  }

  private holdForkStateAtBarrier(
    commandId: string | undefined,
    command: string,
  ): void {
    const barrierDir = this.options.forkStateBarrierDir!;
    if (!fs.existsSync(this.sessionFile)) {
      this.respond(
        commandId,
        command,
        undefined,
        "Fake native fork target was not created before get_state",
      );
      return;
    }
    fs.mkdirSync(barrierDir, { recursive: true });
    fs.writeFileSync(
      path.join(barrierDir, "target-created"),
      `${fs.realpathSync(this.sessionFile)}\n`,
    );

    const releaseFile = path.join(barrierDir, "release-target");
    const awaitRelease = (): void => {
      this.forkStateBarrierTimer = undefined;
      if (fs.existsSync(releaseFile)) {
        this.respond(commandId, command, this.getState());
        return;
      }
      this.forkStateBarrierTimer = setTimeout(awaitRelease, 5);
    };
    awaitRelease();
  }

  private cancelForkStateBarrier(): void {
    if (this.forkStateBarrierTimer === undefined) return;
    clearTimeout(this.forkStateBarrierTimer);
    this.forkStateBarrierTimer = undefined;
  }

  private holdGetStateAtBarrier(
    commandId: string | undefined,
    command: string,
  ): void {
    const barrierDir = this.options.getStateBarrierDir!;
    fs.mkdirSync(barrierDir, { recursive: true });
    const releaseFile = path.join(barrierDir, "release-get-state");
    let released = false;
    const release = (): void => {
      if (released || !fs.existsSync(releaseFile)) return;
      released = true;
      watcher.close();
      this.respond(commandId, command, this.getState());
    };
    const watcher = fs.watch(barrierDir, release);
    // Close the subscribe/check race if release was created just before watch.
    release();
  }

  private holdForkMessagesAtBarrier(
    commandId: string | undefined,
    command: string,
  ): void {
    const barrierDir = this.options.forkGetMessagesBarrierDir!;
    fs.mkdirSync(barrierDir, { recursive: true });
    fs.writeFileSync(
      path.join(barrierDir, "snapshot-started"),
      `${fs.realpathSync(this.sessionFile)}\n`,
    );
    const releaseFile = path.join(barrierDir, "release-snapshot");
    let released = false;
    const release = (): void => {
      if (released || !fs.existsSync(releaseFile)) return;
      released = true;
      watcher.close();
      this.respond(commandId, command, { messages: this.messages });
    };
    const watcher = fs.watch(barrierDir, release);
    // Close the subscribe/check race if release was created just before watch.
    release();
  }

  private handleAbort(command: FakeCommandRecord): void {
    const pendingExtensionUi = this.pendingExtensionUi;
    if (pendingExtensionUi) {
      clearTimeout(pendingExtensionUi.timer);
      this.pendingExtensionUi = undefined;
    }
    this.cancelForkStateBarrier();
    this.cancelPromptResponseBarrier();
    for (const timer of this.currentTimers) {
      clearTimeout(timer);
    }
    this.currentTimers = [];
    this.agentActive = false;
    this.respond(command.id, "abort");
    const assistantMessage: PiMessage | undefined =
      (this.options.abortWithUsage && this.options.includeUsage) ||
      this.options.abortWithValidPlan
        ? {
            id: `assistant_abort_${this.promptCounter}`,
            role: "assistant",
            content: this.options.abortWithValidPlan
              ? (this.options.responseText ?? "")
              : "Aborted after reported usage.",
            createdAt: Date.now(),
            ...(this.options.includeUsage
              ? {
                  usage: {
                    inputTokens: 100,
                    outputTokens: 10,
                    cacheReadTokens: 5,
                    cacheWriteTokens: 0,
                    totalTokens: 115,
                    ...(this.options.omitUsageCost
                      ? {}
                      : { totalCostUsd: 0.05 }),
                  },
                }
              : {}),
          }
        : undefined;
    if (assistantMessage) this.messages.push(assistantMessage);
    this.write({
      type: "agent_end",
      runId: `run_${this.promptCounter}`,
      status: this.options.abortWithValidPlan ? "completed" : "aborted",
      ...(assistantMessage &&
      (!this.options.abortFieldlessWithUsage || this.options.abortWithValidPlan)
        ? { messages: [assistantMessage as unknown as JsonObject] }
        : {}),
    });
    this.write({ type: "agent_settled" });
  }

  private emitQueueUpdate(): void {
    this.write({
      type: "queue_update",
      steering: [...this.steering],
      followUp: [...this.followUp],
    });
  }

  private respondPrompt(id: string | undefined): void {
    if (
      this.options.promptResponseBarrierDir !== undefined &&
      !this.promptResponseBarrierUsed
    ) {
      this.promptResponseBarrierUsed = true;
      this.holdPromptResponseAtBarrier(id);
      return;
    }
    if (this.options.promptResponseDelayMs > 0) {
      const timer = setTimeout(() => {
        this.currentTimers = this.currentTimers.filter(
          (item) => item !== timer,
        );
        this.respond(id, "prompt");
      }, this.options.promptResponseDelayMs);
      this.currentTimers.push(timer);
      return;
    }
    this.respond(id, "prompt");
  }

  private holdPromptResponseAtBarrier(id: string | undefined): void {
    const barrierDir = this.options.promptResponseBarrierDir!;
    fs.mkdirSync(barrierDir, { recursive: true });
    fs.writeFileSync(path.join(barrierDir, "prompt-response-held"), "held\n");
    const releaseFile = path.join(barrierDir, "release-prompt-response");
    let released = false;
    const release = (): void => {
      if (released || !fs.existsSync(releaseFile)) return;
      released = true;
      this.cancelPromptResponseBarrier();
      this.respond(id, "prompt");
    };

    // fs.watch is only a latency hint: its callback can be lost and the watcher
    // can error. The release file remains the authoritative barrier condition.
    try {
      const watcher = fs.watch(barrierDir, release);
      this.promptResponseBarrierWatcher = watcher;
      watcher.once("error", () => {
        if (this.promptResponseBarrierWatcher === watcher) {
          this.promptResponseBarrierWatcher = undefined;
        }
        try {
          watcher.close();
        } catch {
          // Polling below remains responsible for observing the release file.
        }
      });
    } catch {
      // Polling below keeps the release condition usable if fs.watch cannot open.
    }
    this.promptResponseBarrierPoll = setInterval(release, 5);
    // Close the subscribe/check race if the test released before watch started.
    release();
  }

  private cancelPromptResponseBarrier(): void {
    const watcher = this.promptResponseBarrierWatcher;
    this.promptResponseBarrierWatcher = undefined;
    if (this.promptResponseBarrierPoll !== undefined) {
      clearInterval(this.promptResponseBarrierPoll);
      this.promptResponseBarrierPoll = undefined;
    }
    try {
      watcher?.close();
    } catch {
      // Test-only watcher cleanup must never impede fake-worker shutdown.
    }
  }

  private respond(
    id: string | undefined,
    command: string,
    data?: unknown,
    error?: string,
  ): void {
    const response: RpcResponseRecord = error
      ? {
          type: "response",
          ...(id ? { id } : {}),
          command,
          success: false,
          error,
        }
      : {
          type: "response",
          ...(id ? { id } : {}),
          command,
          success: true,
          ...(data === undefined ? {} : { data: data as never }),
        };
    this.write(response as unknown as JsonObject);
  }

  private write(record: JsonObject): void {
    process.stdout.write(`${JSON.stringify(record)}\n`);
  }
}

new FakeRpcServer().start();
