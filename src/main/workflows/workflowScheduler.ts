import { randomUUID } from "node:crypto";
import {
  markWorkflowStepCompleted,
  markWorkflowStepFailed,
  markWorkflowStepQueued,
  markWorkflowStepStarted,
  readyWorkflowSteps,
  resolveWorkflowCondition,
  failWorkflowCondition,
} from "./workflowEngine.js";
import {
  renderWorkflowPrompt,
  renderWorkflowOccurrencePrompt,
} from "./workflowPromptRenderer.js";
import {
  completeWorkflowOccurrence,
  failWorkflowOccurrence,
  queueWorkflowOccurrence,
  readyWorkflowOccurrences,
  startWorkflowOccurrence,
  startWorkflowOrchestrator,
  stopWorkflowRoleRun,
  retryWorkflowOccurrence,
  answerWorkflowHumanOccurrence,
  type WorkflowRoleRun,
} from "./agentWorkflowRuntime.js";
import type {
  WorkflowRun,
  WorkflowStepDefinition,
  WorkflowTransition,
} from "../../shared/workflowSchemas.js";
import { isWorkspaceRuntimeLifecycleConflictError } from "../workspaceRuntimeLifecycleGate.js";
import type {
  WorkflowRuntimeOwnershipClaim,
  WorkflowRuntimeOwnershipMetadata,
} from "../workflowRuntimeOwnership.js";
import { z } from "zod";
interface WorkflowMessage {
  role: string;
  content?: unknown;
  [key: string]: unknown;
}

export interface WorkflowRuntimeEventOwner {
  runId: string;
  itemId: string;
  itemKind: "step" | "condition" | "occurrence";
  ownerToken?: string | undefined;
}

export interface WorkflowRuntimeEvent {
  type: string;
  runtimeId: string;
  /** Main attaches the ownership observed at event-routing time when available. */
  workflowOwner?: WorkflowRuntimeEventOwner | undefined;
  [key: string]: unknown;
}

export interface WorkflowSessionSnapshot {
  runtimeId: string;
  state: {
    sessionId?: string | undefined;
    sessionFile?: string | undefined;
  };
  messages: WorkflowMessage[];
  workflowOwnershipClaim?: WorkflowRuntimeOwnershipClaim | undefined;
}

type WorkflowRuntimeOwnershipRequest = Omit<
  WorkflowRuntimeOwnershipMetadata,
  "workspaceId" | "sessionFile"
>;

export interface WorkflowShutdownStatus {
  runId: string;
  status: "idle" | "shutdown_pending";
  pendingRuntimeCount: number;
}

interface RetainedRuntimeOwner extends WorkflowRuntimeEventOwner {
  runtimeId: string;
  workspaceId: string;
  claim?: WorkflowRuntimeOwnershipClaim | undefined;
  released?: boolean | undefined;
}

export interface WorkflowSchedulerDependencies {
  createSession(
    workspaceId: string,
    ownership?: WorkflowRuntimeOwnershipRequest,
  ): Promise<WorkflowSessionSnapshot>;
  prompt(runtimeId: string, text: string): Promise<void>;
  getSnapshot(runtimeId: string): Promise<WorkflowSessionSnapshot>;
  /** Close result is authoritative: cleanup errors alone do not prove child exit. */
  closeSession(runtimeId: string): Promise<WorkflowCloseResult>;
  configureSession?(
    runtimeId: string,
    settings: {
      model?: { provider?: string; modelId?: string };
      thinkingLevel?: string;
    },
  ): Promise<void>;
  getRun?(runId: string): Promise<WorkflowRun>;
  persist(run: WorkflowRun): Promise<WorkflowRun>;
  emit(run: WorkflowRun): void;
  /** Ephemeral notification after a retained child is conclusively released. */
  onShutdownStatusChange?(
    status: WorkflowShutdownStatus,
    workspaceId: string,
  ): void;
  now?: () => number;
}

interface ActiveStep extends RetainedRuntimeOwner {
  /** Scheduler mutation generation that owns this runtime. */
  version: number;
  kind: "step" | "condition";
  stepRunId?: string;
  transitionRunId?: string;
}

export type WorkflowCloseResult =
  | { shutdownConfirmed: true; cleanupError?: unknown }
  | { shutdownConfirmed: false; error: unknown };

type RuntimeOwnership = { runtimeId: string; active: ActiveStep };

type ClosingRuntimeOwner = RetainedRuntimeOwner & {
  closePromise?: Promise<boolean> | undefined;
  closeAttempted?: boolean | undefined;
  /** Terminal settlement may wake this run after a later close retry. */
  wakeRun?: boolean | undefined;
};

interface ActiveOccurrence extends RetainedRuntimeOwner {
  occurrenceId: string;
}

/** A transition was not durably written, so callers must not claim failure settled. */
class WorkflowPersistenceError extends Error {
  constructor(readonly original: unknown) {
    super(
      `Workflow transition persistence is uncertain: ${original instanceof Error ? original.message : String(original)}`,
    );
    this.name = "WorkflowPersistenceError";
  }
}

/** Persistence committed; retrying or rolling it back after notification fails is unsafe. */
export class WorkflowPostCommitEmissionError extends Error {
  constructor(
    readonly original: unknown,
    /** Present only when the canonical start owns the exact committed record. */
    readonly committedRun?: WorkflowRoleRun,
  ) {
    super(
      `Workflow transition committed but notification failed: ${original instanceof Error ? original.message : String(original)}`,
    );
    this.name = "WorkflowPostCommitEmissionError";
  }
}

function isWorkflowDurabilityError(error: unknown): boolean {
  return (
    error instanceof WorkflowPersistenceError ||
    error instanceof WorkflowPostCommitEmissionError
  );
}

const conditionJudgeSchema = z
  .object({
    decision: z.enum(["yes", "no", "unsure"]),
    rationale: z.string().min(1).max(4_000),
  })
  .strict();

/**
 * Runs one ready agent step at a time. A Pi worker is deliberately treated as
 * a normal chat worker: it is created only when a step is selected and closed
 * after its terminal event, returning the capacity slot before the next step.
 */
export class WorkflowScheduler {
  private readonly runs = new Map<string, WorkflowRun>();
  private readonly activeByRuntime = new Map<string, ActiveStep>();
  /** Retains claims/capacity after a close that did not prove child exit. */
  private readonly closingByRuntime = new Map<string, ClosingRuntimeOwner>();
  /** Reserves the first terminal boundary before asynchronous snapshot work. */
  private readonly terminalByRuntime = new Map<string, ActiveStep>();
  private readonly pumping = new Set<string>();
  private readonly mutationTails = new Map<string, Promise<unknown>>();
  private readonly mutationVersions = new Map<string, number>();
  private readonly now: () => number;

  constructor(private readonly dependencies: WorkflowSchedulerDependencies) {
    this.now = dependencies.now ?? (() => Date.now());
  }

  /** Persisted allocation work that can resume without an owned runtime. */
  get queuedWorkCount(): number {
    let count = 0;
    for (const run of this.runs.values()) {
      count += run.stepRuns.filter((step) => step.status === "queued").length;
    }
    return count;
  }

  getShutdownStatus(runId: string): WorkflowShutdownStatus {
    const pendingRuntimeCount = [...this.closingByRuntime.values()].filter(
      (owner) => owner.runId === runId,
    ).length;
    return {
      runId,
      status: pendingRuntimeCount > 0 ? "shutdown_pending" : "idle",
      pendingRuntimeCount,
    };
  }

  async retryShutdown(runId: string): Promise<WorkflowShutdownStatus> {
    const attempts = [...this.closingByRuntime.values()].filter(
      (owner) => owner.runId === runId,
    );
    const closeAttempt = Promise.all(
      attempts.map((owner) =>
        this.closeAndReleaseQuietly(owner.runtimeId, owner, { retry: true }),
      ),
    );
    await Promise.race([
      closeAttempt,
      new Promise<void>((resolve) => setTimeout(resolve, 0)),
    ]);
    return this.getShutdownStatus(runId);
  }

  async schedule(run: WorkflowRun): Promise<WorkflowRun> {
    // Queued is an allocation outcome, not a durable pause. A run restored
    // after workspace recovery must get another allocation attempt without
    // waiting for an unrelated worker_exit event.
    const resumable = run.stepRuns.some((step) => step.status === "queued")
      ? {
          ...run,
          stepRuns: run.stepRuns.map((step) =>
            step.status === "queued"
              ? { ...step, status: "ready" as const, updatedAtMs: this.now() }
              : step,
          ),
        }
      : run;
    this.runs.set(resumable.id, resumable);
    this.mutationVersions.set(
      resumable.id,
      (this.mutationVersions.get(resumable.id) ?? 0) + 1,
    );
    if (isTerminalRun(resumable)) return resumable;
    return this.pump(resumable.id);
  }

  /** Apply a newly persisted stop/retry/approval mutation from IPC. */
  async update(run: WorkflowRun): Promise<WorkflowRun> {
    this.runs.set(run.id, run);
    this.mutationVersions.set(
      run.id,
      (this.mutationVersions.get(run.id) ?? 0) + 1,
    );
    // Any externally persisted mutation supersedes the runtime that was
    // started from the previous generation. This also prevents a retry or
    // approval update from leaving an old worker able to report completion.
    for (const [runtimeId, active] of this.activeByRuntime) {
      if (active.runId === run.id) {
        this.activeByRuntime.delete(runtimeId);
        this.terminalByRuntime.delete(runtimeId);
        // The durable mutation already settled the run. Child cleanup is a
        // separate best-effort boundary and must not block the IPC response.
        void this.closeAndReleaseQuietly(runtimeId, active);
      }
    }
    if (run.status === "stopped" || run.status === "failed") return run;
    return this.pump(run.id);
  }

  async handleRuntimeEvent(event: WorkflowRuntimeEvent): Promise<void> {
    // Pi 0.85 agent_end is an intermediate boundary (including non-retry
    // recovery); only agent_settled can classify a successful final snapshot.
    if (event.type === "agent_end") return;
    if (event.type !== "agent_settled" && event.type !== "worker_exit") return;

    const active = this.activeByRuntime.get(event.runtimeId);
    if (active === undefined) {
      const closing = this.closingByRuntime.get(event.runtimeId);
      if (
        event.type === "worker_exit" &&
        closing !== undefined &&
        eventMatchesOwner(event, closing)
      ) {
        this.confirmWorkerExit(closing);
        await this.pumpQueuedRuns();
        void this.pump(closing.runId).catch(() => undefined);
      }
      return;
    }
    if (!eventMatchesOwner(event, active)) return;

    // A terminal reservation is the linearization point. Duplicate terminal
    // events, and an exit arriving after settlement was accepted, cannot start
    // another transition or release a replacement owner.
    const reserved = this.terminalByRuntime.get(event.runtimeId);
    if (reserved !== undefined) {
      // The first terminal event owns the boundary. A concurrent exit is not
      // allowed to tear down the owner while its reserved settlement is still
      // reading/persisting the final snapshot; the first handler performs the
      // eventual close/release.
      return;
    }
    this.terminalByRuntime.set(event.runtimeId, active);
    active.claim?.markPhase("terminal");
    const ownership: RuntimeOwnership = { runtimeId: event.runtimeId, active };

    await this.serialize(active.runId, async () => {
      try {
        const run = await this.getOwnedRun(ownership);
        if (run === undefined) return;
        if (event.type === "worker_exit") {
          if (active.kind === "step" && active.stepRunId !== undefined) {
            await this.finishFailed(
              run,
              active.stepRunId,
              "The Pi worker exited before the workflow step completed.",
              ownership,
            );
          } else if (active.transitionRunId !== undefined) {
            await this.finishConditionFailed(
              run,
              active.transitionRunId,
              "The Pi worker exited before the condition judge completed.",
              ownership,
            );
          }
          return;
        }
        // agent_settled has no status payload. Classify the settled snapshot
        // below, including errors/aborts recorded in its final assistant.
        try {
          const snapshot = await this.dependencies.getSnapshot(event.runtimeId);
          const current = await this.getOwnedRun(ownership);
          if (current === undefined) return;
          const finalAssistant = findFinalAssistant(snapshot.messages);
          if (
            active.kind === "condition" &&
            active.transitionRunId !== undefined
          ) {
            if (
              finalAssistant?.error === true ||
              finalAssistant?.content === undefined
            ) {
              await this.finishConditionFailed(
                current,
                active.transitionRunId,
                finalAssistant?.errorMessage ??
                  "Condition judge returned no JSON result.",
                ownership,
              );
            } else {
              const parsed = parseConditionDecision(finalAssistant.content);
              if (parsed === undefined) {
                await this.finishConditionFailed(
                  current,
                  active.transitionRunId,
                  "Condition judge returned malformed output; expected strict yes/no/unsure JSON.",
                  ownership,
                );
              } else {
                const resolved = resolveWorkflowCondition(
                  current,
                  active.transitionRunId,
                  parsed.decision,
                  parsed.rationale,
                  this.now(),
                );
                await this.persistAndEmit(this.runsSet(resolved), ownership);
              }
            }
          } else if (active.stepRunId !== undefined) {
            if (
              finalAssistant?.error === true ||
              !finalAssistant?.content ||
              !finalAssistant.content.trim()
            ) {
              await this.finishFailed(
                current,
                active.stepRunId,
                finalAssistant?.errorMessage ??
                  "Pi returned no assistant result.",
                ownership,
              );
            } else {
              const transcript = renderWorkflowTranscript(snapshot.messages);
              const completed = markWorkflowStepCompleted(
                current,
                active.stepRunId,
                {
                  ...(finalAssistant.content !== undefined
                    ? { finalAnswer: finalAssistant.content }
                    : {}),
                  ...(transcript !== undefined ? { transcript } : {}),
                },
                this.now(),
              );
              await this.persistAndEmit(this.runsSet(completed), ownership);
            }
          }
        } catch (error) {
          if (isWorkflowDurabilityError(error)) throw error;
          const current = await this.getOwnedRun(ownership);
          if (current !== undefined) {
            if (
              active.kind === "condition" &&
              active.transitionRunId !== undefined
            ) {
              await this.finishConditionFailed(
                current,
                active.transitionRunId,
                error instanceof Error ? error.message : String(error),
                ownership,
              );
            } else if (active.stepRunId !== undefined) {
              await this.finishFailed(
                current,
                active.stepRunId,
                error instanceof Error ? error.message : String(error),
                ownership,
              );
            }
          }
        }
      } finally {
        if (this.terminalByRuntime.get(event.runtimeId) === active)
          this.terminalByRuntime.delete(event.runtimeId);
        const released = await this.releaseOwnership(ownership);
        if (released) {
          if (event.type === "worker_exit") {
            releaseRetainedOwner(active);
            await this.pumpQueuedRuns();
          } else {
            // Start cleanup after the durable result. Give an already-resolved
            // close proof one bounded turn so normal terminal handling
            // preserves its scheduling contract, but never wait on an
            // unresolved child close (a close that settles later continues the
            // pump below).
            const closePromise = this.closeAndReleaseQuietly(
              event.runtimeId,
              active,
            );
            const confirmed = await Promise.race([
              closePromise,
              new Promise<false>((resolve) =>
                setTimeout(() => resolve(false), 0),
              ),
            ]);
            if (confirmed) {
              await this.pump(active.runId).catch(() => undefined);
              await this.pumpQueuedRuns();
            }
          }
        }
      }
    });
  }

  private async pump(runId: string): Promise<WorkflowRun> {
    const existing = this.runs.get(runId);
    if (existing === undefined)
      throw new Error(`Unknown workflow run: ${runId}`);
    if (this.pumping.has(runId)) return existing;
    this.pumping.add(runId);
    try {
      const run = this.runs.get(runId)!;
      if (isTerminalRun(run) || run.status === "needsAttention") return run;
      // An unconfirmed close still consumes the runtime/capacity slot. Do not
      // admit same-run continuation or retry work until its exit is proven.
      if (
        [...this.closingByRuntime.values()].some((item) => item.runId === runId)
      )
        return run;
      if (
        [...this.activeByRuntime.values()].some((item) => item.runId === runId)
      ) {
        return run;
      }
      const step = readyWorkflowSteps(run)[0];
      const conditionEntry =
        step === undefined
          ? run.transitionRuns.find(
              (candidate) => candidate.status === "evaluating",
            )
          : undefined;
      if (step === undefined && conditionEntry === undefined) return run;
      const definition =
        step === undefined
          ? undefined
          : run.templateSnapshot.steps.find(
              (candidate) => candidate.id === step.templateStepId,
            );
      if (step !== undefined && definition === undefined) {
        return this.finishFailed(
          run,
          step.id,
          `Unknown workflow step: ${step.templateStepId}`,
        );
      }
      const version = this.mutationVersions.get(runId) ?? 0;

      const itemId = step?.id ?? conditionEntry!.id;
      const itemKind = step !== undefined ? "step" : "condition";
      const ownerToken = randomUUID();
      let session: WorkflowSessionSnapshot;
      try {
        session = await this.dependencies.createSession(run.workspaceId, {
          scheduler: "legacy",
          runId,
          itemId,
          itemKind,
          ownerToken,
        });
      } catch (error) {
        // A workspace lifecycle conflict is a transient archive boundary, not
        // a workflow failure. Preserve ready work until the workspace can be
        // scheduled again (for example after restore).
        if (isWorkspaceRuntimeLifecycleConflictError(error)) {
          if (step !== undefined) {
            const queued = markWorkflowStepQueued(run, step.id, this.now());
            return this.persistAndEmit(this.runsSet(queued));
          }
          return run;
        }
        // Capacity is intentionally not inferred from an arbitrary error. A
        // failed allocation is safe to leave queued; startup/configuration
        // errors are actionable and must not masquerade as queued work.
        if (isCapacityError(error) && step !== undefined) {
          const queued = markWorkflowStepQueued(run, step.id, this.now());
          return this.persistAndEmit(this.runsSet(queued));
        }
        if (step !== undefined) {
          return this.finishFailed(
            run,
            step.id,
            error instanceof Error ? error.message : String(error),
          );
        }
        return this.finishConditionFailed(
          run,
          conditionEntry!.id,
          error instanceof Error ? error.message : String(error),
        );
      }

      // Stopping a run can race worker allocation. Re-read persisted state and
      // check the mutation generation before recording any runtime metadata.
      const latest = this.dependencies.getRun
        ? await this.dependencies.getRun(runId)
        : this.runs.get(runId);
      if (
        latest === undefined ||
        latest.status === "stopped" ||
        version !== (this.mutationVersions.get(runId) ?? 0)
      ) {
        void this.closeAndReleaseQuietly(session.runtimeId, {
          runtimeId: session.runtimeId,
          runId,
          workspaceId: run.workspaceId,
          itemId,
          itemKind,
          ownerToken,
          claim: session.workflowOwnershipClaim,
        });
        if (latest !== undefined) this.runsSet(latest);
        return latest ?? run;
      }

      const sessionState = session.state;
      if (step !== undefined && definition !== undefined) {
        let renderedPrompt: string;
        try {
          renderedPrompt = renderWorkflowPrompt({
            ...(run.templateSnapshot.context !== undefined
              ? { workflowContext: run.templateSnapshot.context }
              : {}),
            step: definition,
            run: latest,
          });
        } catch (error) {
          void this.closeAndReleaseQuietly(session.runtimeId, {
            runtimeId: session.runtimeId,
            runId,
            workspaceId: run.workspaceId,
            itemId,
            itemKind,
            ownerToken,
            claim: session.workflowOwnershipClaim,
          });
          return this.finishFailed(
            latest,
            step.id,
            error instanceof Error ? error.message : String(error),
          );
        }
        const started = markWorkflowStepStarted(
          latest,
          step.id,
          this.now(),
          session.runtimeId,
        );
        const withMetadata: WorkflowRun = {
          ...started,
          stepRuns: started.stepRuns.map((candidate) =>
            candidate.id === step.id
              ? {
                  ...candidate,
                  renderedPrompt,
                  ...(typeof sessionState.sessionFile === "string"
                    ? { sessionFile: sessionState.sessionFile }
                    : {}),
                  ...(typeof sessionState.sessionId === "string"
                    ? { sessionId: sessionState.sessionId }
                    : {}),
                }
              : candidate,
          ),
        };
        const active: ActiveStep = {
          runtimeId: session.runtimeId,
          runId,
          workspaceId: run.workspaceId,
          itemId: step.id,
          itemKind: "step",
          ownerToken,
          version,
          kind: "step",
          stepRunId: step.id,
          claim: session.workflowOwnershipClaim,
        };
        this.activeByRuntime.set(session.runtimeId, active);
        let startEmissionError: WorkflowPostCommitEmissionError | undefined;
        try {
          await this.persistAndEmit(this.runsSet(withMetadata), {
            runtimeId: session.runtimeId,
            active,
          });
        } catch (error) {
          if (!(error instanceof WorkflowPostCommitEmissionError)) throw error;
          const committed = await this.getOwnedRun({
            runtimeId: session.runtimeId,
            active,
          });
          const committedStep = committed?.stepRuns.find(
            (candidate) => candidate.id === step.id,
          );
          if (committedStep?.status !== "running") throw error;
          startEmissionError = error;
        }
        try {
          const owned = await this.getOwnedRun({
            runtimeId: session.runtimeId,
            active,
          });
          if (owned === undefined) return this.runs.get(runId)!;
          await this.applyStepSettings(session.runtimeId, owned, definition);
          await this.dependencies.prompt(session.runtimeId, renderedPrompt);
          if (startEmissionError !== undefined) throw startEmissionError;
        } catch (error) {
          if (
            error instanceof WorkflowPostCommitEmissionError &&
            this.activeByRuntime.get(session.runtimeId) === active
          )
            throw error;
          const ownership = { runtimeId: session.runtimeId, active };
          const owned = await this.getOwnedRun(ownership);
          if (owned !== undefined) {
            await this.finishFailed(
              owned,
              step.id,
              error instanceof Error ? error.message : String(error),
              ownership,
            );
          }
          if (await this.releaseOwnership(ownership))
            void this.closeAndReleaseQuietly(session.runtimeId, active);
        }
      } else {
        const transition = run.templateSnapshot.transitions.find(
          (
            candidate,
          ): candidate is Extract<WorkflowTransition, { kind: "condition" }> =>
            candidate.id ===
              run.transitionRuns.find((item) => item.id === conditionEntry!.id)
                ?.templateTransitionId && candidate.kind === "condition",
        );
        if (transition === undefined) {
          void this.closeAndReleaseQuietly(session.runtimeId, {
            runtimeId: session.runtimeId,
            runId,
            workspaceId: run.workspaceId,
            itemId,
            itemKind,
            ownerToken,
            claim: session.workflowOwnershipClaim,
          });
          return this.finishConditionFailed(
            latest,
            conditionEntry!.id,
            "Unknown condition transition.",
          );
        }
        const source = latest.stepRuns.find(
          (candidate) => candidate.templateStepId === transition.fromStepId,
        );
        const prompt = renderConditionJudgePrompt(
          transition,
          source?.finalAnswer,
        );
        const active: ActiveStep = {
          runtimeId: session.runtimeId,
          runId,
          workspaceId: run.workspaceId,
          itemId: conditionEntry!.id,
          itemKind: "condition",
          ownerToken,
          version,
          kind: "condition",
          transitionRunId: conditionEntry!.id,
          claim: session.workflowOwnershipClaim,
        };
        this.activeByRuntime.set(session.runtimeId, active);
        try {
          const owned = await this.getOwnedRun({
            runtimeId: session.runtimeId,
            active,
          });
          if (owned === undefined) return this.runs.get(runId)!;
          await this.dependencies.prompt(session.runtimeId, prompt);
        } catch (error) {
          const ownership = { runtimeId: session.runtimeId, active };
          const owned = await this.getOwnedRun(ownership);
          if (owned !== undefined) {
            await this.finishConditionFailed(
              owned,
              conditionEntry!.id,
              error instanceof Error ? error.message : String(error),
              ownership,
            );
          }
          if (await this.releaseOwnership(ownership))
            await this.closeAndReleaseQuietly(session.runtimeId, active);
        }
      }
      return this.runs.get(runId)!;
    } finally {
      this.pumping.delete(runId);
    }
  }

  private async finishFailed(
    run: WorkflowRun,
    stepRunId: string,
    error: string,
    ownership?: RuntimeOwnership,
  ): Promise<WorkflowRun> {
    const failed = markWorkflowStepFailed(run, stepRunId, error, this.now());
    return this.persistAndEmit(this.runsSet(failed), ownership);
  }

  private async finishConditionFailed(
    run: WorkflowRun,
    transitionRunId: string,
    error: string,
    ownership?: RuntimeOwnership,
  ): Promise<WorkflowRun> {
    const failed = failWorkflowCondition(
      run,
      transitionRunId,
      error,
      this.now(),
    );
    return this.persistAndEmit(this.runsSet(failed), ownership);
  }

  private async applyStepSettings(
    runtimeId: string,
    run: WorkflowRun,
    definition: WorkflowStepDefinition,
  ): Promise<void> {
    const model = definition.modelOverride ?? run.templateSnapshot.defaultModel;
    const thinkingLevel =
      definition.thinkingOverride ?? run.templateSnapshot.defaultThinkingLevel;
    if (model === undefined && thinkingLevel === undefined) return;
    if (this.dependencies.configureSession === undefined) {
      throw new Error(
        "Workflow step settings cannot be applied by this Pi runtime.",
      );
    }
    await this.dependencies.configureSession(runtimeId, {
      ...(model !== undefined
        ? {
            model: {
              ...(model.provider !== undefined
                ? { provider: model.provider }
                : {}),
              ...(model.modelId !== undefined
                ? { modelId: model.modelId }
                : {}),
            },
          }
        : {}),
      ...(thinkingLevel !== undefined ? { thinkingLevel } : {}),
    });
  }

  private runsSet(run: WorkflowRun): WorkflowRun {
    this.runs.set(run.id, run);
    return run;
  }

  private async persistAndEmit(
    run: WorkflowRun,
    ownership?: RuntimeOwnership,
  ): Promise<WorkflowRun> {
    if (
      ownership !== undefined &&
      (await this.getOwnedRun(ownership)) === undefined
    ) {
      return this.runs.get(run.id) ?? run;
    }
    let persisted: WorkflowRun;
    try {
      persisted = await this.dependencies.persist(run);
    } catch (error) {
      // A rejected write is uncertain. Never manufacture a compensating
      // failure transition from the pre-write snapshot.
      throw new WorkflowPersistenceError(error);
    }
    // The persist call may have yielded to a stop/retry/update. Do not publish
    // or retain a terminal result that no longer owns the runtime mutation.
    if (ownership !== undefined && !this.isCurrentOwner(ownership)) {
      return this.runs.get(run.id) ?? persisted;
    }
    this.runs.set(persisted.id, persisted);
    try {
      this.dependencies.emit(persisted);
    } catch (error) {
      // Storage has already committed. Preserve the committed result and
      // surface notification uncertainty without writing a stale failure.
      throw new WorkflowPostCommitEmissionError(error);
    }
    return persisted;
  }

  private isCurrentOwner(ownership: RuntimeOwnership): boolean {
    return (
      this.activeByRuntime.get(ownership.runtimeId) === ownership.active &&
      (this.mutationVersions.get(ownership.active.runId) ?? 0) ===
        ownership.active.version
    );
  }

  private async getOwnedRun(
    ownership: RuntimeOwnership,
  ): Promise<WorkflowRun | undefined> {
    if (!this.isCurrentOwner(ownership)) return undefined;
    const current = this.dependencies.getRun
      ? await this.dependencies.getRun(ownership.active.runId)
      : this.runs.get(ownership.active.runId);
    if (
      !this.isCurrentOwner(ownership) ||
      current === undefined ||
      isTerminalRun(current)
    ) {
      return undefined;
    }
    this.runsSet(current);
    return current;
  }

  private async releaseOwnership(
    ownership: RuntimeOwnership,
  ): Promise<boolean> {
    if (!this.isCurrentOwner(ownership)) return false;
    this.activeByRuntime.delete(ownership.runtimeId);
    return true;
  }

  private serialize<T>(runId: string, operation: () => Promise<T>): Promise<T> {
    const previous = this.mutationTails.get(runId) ?? Promise.resolve();
    const result = previous.catch(() => undefined).then(operation);
    this.mutationTails.set(runId, result);
    void result
      .finally(() => {
        if (this.mutationTails.get(runId) === result)
          this.mutationTails.delete(runId);
      })
      .catch(() => undefined);
    return result;
  }

  private confirmWorkerExit(owner: RetainedRuntimeOwner): void {
    const closing = this.closingByRuntime.get(owner.runtimeId);
    if (closing !== undefined && !ownersMatch(closing, owner)) return;
    if (closing !== undefined) {
      this.closingByRuntime.delete(owner.runtimeId);
      releaseRetainedOwner(closing);
      this.notifyShutdownStatusChange(closing);
    }
  }

  private notifyShutdownStatusChange(owner: RetainedRuntimeOwner): void {
    try {
      this.dependencies.onShutdownStatusChange?.(
        this.getShutdownStatus(owner.runId),
        owner.workspaceId,
      );
    } catch {
      // Ephemeral renderer refresh must never alter the durable workflow or
      // prevent ownership release after confirmed child exit.
    }
  }

  async shutdown(reason: "appQuit" | "reset" = "appQuit"): Promise<void> {
    const message =
      reason === "reset"
        ? "Pi Deck reset before the workflow step completed."
        : "Pi Deck shut down before the workflow step completed.";
    const conditionMessage =
      reason === "reset"
        ? "Pi Deck reset before the condition judge completed."
        : "Pi Deck shut down before the condition judge completed.";
    for (const [runtimeId, active] of [...this.activeByRuntime.entries()]) {
      const ownership: RuntimeOwnership = { runtimeId, active };
      const run = await this.getOwnedRun(ownership);
      if (this.activeByRuntime.get(runtimeId) !== active) continue;
      this.activeByRuntime.delete(runtimeId);
      if (run !== undefined) {
        if (active.kind === "step" && active.stepRunId !== undefined) {
          await this.finishFailed(run, active.stepRunId, message);
        } else if (active.transitionRunId !== undefined) {
          await this.finishConditionFailed(
            run,
            active.transitionRunId,
            conditionMessage,
          );
        }
      }
      await this.closeAndReleaseQuietly(runtimeId, active);
    }
  }

  private async closeAndReleaseQuietly(
    runtimeId: string,
    owner: RetainedRuntimeOwner,
    options: { retry?: boolean } = {},
  ): Promise<boolean> {
    const existing = this.closingByRuntime.get(runtimeId);
    if (existing !== undefined) {
      if (!ownersMatch(existing, owner)) return false;
      if (existing.closePromise !== undefined) return existing.closePromise;
      if (existing.closeAttempted && options.retry !== true) return false;
      owner = existing;
    }
    owner.claim?.markPhase("closing");
    // Register before invoking close even for a pre-active allocation. Its
    // worker_exit is the only reliable proof of an unconfirmed child, and a
    // second caller must join this exact owner rather than overwrite it.
    const retained: ClosingRuntimeOwner = existing ?? { ...owner, runtimeId };
    this.closingByRuntime.set(runtimeId, retained);
    retained.closeAttempted = true;
    const attempt = (async (): Promise<boolean> => {
      let confirmed = false;
      try {
        const result = await this.dependencies.closeSession(runtimeId);
        // Strict close proof: undefined, malformed, and void compatibility
        // values are retained as unresolved, never treated as exit proof.
        confirmed = result?.shutdownConfirmed === true;
        if (confirmed) {
          const removed = this.closingByRuntime.get(runtimeId) === retained;
          if (removed) this.closingByRuntime.delete(runtimeId);
          releaseRetainedOwner(retained);
          if (removed) this.notifyShutdownStatusChange(retained);
        }
        return confirmed;
      } catch {
        // An exception is not evidence of exit. Keep the claim and closing slot
        // until worker_exit confirms it or Retry shutdown starts another attempt.
        return false;
      } finally {
        if (!confirmed && this.closingByRuntime.get(runtimeId) === retained)
          retained.closePromise = undefined;
      }
    })();
    retained.closePromise = attempt;
    return attempt;
  }

  private async pumpQueuedRuns(): Promise<void> {
    for (const run of this.runs.values()) {
      if (
        [...this.closingByRuntime.values()].some(
          (owner) => owner.runId === run.id,
        )
      )
        continue;
      if (run.stepRuns.some((step) => step.status === "queued")) {
        // A capacity release can make queued work runnable. Keep this best
        // effort and let the next explicit schedule retry if allocation still
        // fails.
        const ready = {
          ...run,
          stepRuns: run.stepRuns.map((step) =>
            step.status === "queued"
              ? { ...step, status: "ready" as const, updatedAtMs: this.now() }
              : step,
          ),
        };
        this.runsSet(ready);
        await this.pump(run.id);
      }
    }
  }
}

function ownersMatch(
  left: RetainedRuntimeOwner,
  right: RetainedRuntimeOwner | WorkflowRuntimeEventOwner,
): boolean {
  return (
    left.runId === right.runId &&
    left.itemId === right.itemId &&
    left.itemKind === right.itemKind &&
    (right.ownerToken === undefined || left.ownerToken === right.ownerToken)
  );
}

function eventMatchesOwner(
  event: WorkflowRuntimeEvent,
  owner: RetainedRuntimeOwner,
): boolean {
  return (
    event.workflowOwner === undefined || ownersMatch(owner, event.workflowOwner)
  );
}

function releaseRetainedOwner(owner: RetainedRuntimeOwner): void {
  if (owner.released === true) return;
  owner.released = true;
  owner.claim?.release();
}

function renderConditionJudgePrompt(
  transition: Extract<WorkflowTransition, { kind: "condition" }>,
  sourceAnswer: string | undefined,
): string {
  return [
    "You are a workflow condition judge.",
    "Answer the question using only the completed agent result below.",
    'Return exactly one JSON object with exactly these keys: {"decision":"yes"|"no"|"unsure","rationale":"brief explanation"}.',
    "Do not include markdown, code fences, or any other text.",
    `Question: ${transition.question}`,
    `Completed agent result: ${sourceAnswer ?? "(no result)"}`,
  ].join("\n");
}

function parseConditionDecision(
  content: string,
): { decision: "yes" | "no" | "unsure"; rationale: string } | undefined {
  try {
    const parsed = conditionJudgeSchema.safeParse(JSON.parse(content));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

function isTerminalRun(run: WorkflowRun): boolean {
  return ["completed", "failed", "stopped"].includes(run.status);
}

export function workflowExecutionModelSetting(
  value: string | undefined,
): { provider?: string; modelId?: string } | undefined {
  if (value === undefined || value === "inherit") return undefined;
  const separator = value.indexOf("/");
  return separator > 0
    ? {
        provider: value.slice(0, separator),
        modelId: value.slice(separator + 1),
      }
    : { modelId: value };
}

function isCapacityError(error: unknown): boolean {
  return (
    error instanceof Error &&
    (error.name === "WorkerCapacityError" ||
      (/capacity/i.test(error.message) &&
        /reached|maximum|limit/i.test(error.message)))
  );
}

function isArchivedWorkspaceError(error: unknown): boolean {
  return error instanceof Error && /workspace is archived/i.test(error.message);
}

interface FinalAssistant {
  content?: string;
  error?: boolean;
  errorMessage?: string;
}

/** Maximum persisted size for a step handoff transcript. */
export const WORKFLOW_TRANSCRIPT_MAX_CHARS = 32_000;
const WORKFLOW_TRANSCRIPT_MAX_MESSAGES = 200;

/**
 * Convert the Pi snapshot into a compact, human-readable handoff. Tool calls
 * and other non-text blocks are intentionally omitted because they cannot be
 * rendered reliably across Pi runtimes. An absent result remains absent so a
 * transcript prompt is blocked rather than claiming unsupported data.
 */
export function renderWorkflowTranscript(
  messages: WorkflowMessage[],
): string | undefined {
  const entries = messages.flatMap((message) => {
    const content = contentText(message.content);
    if (content === undefined || content.trim().length === 0) return [];
    const role = message.role.trim() || "unknown";
    return [`${role}: ${content}`];
  });
  if (entries.length === 0) return undefined;

  const omittedMessages = entries.length > WORKFLOW_TRANSCRIPT_MAX_MESSAGES;
  let transcript = entries.slice(-WORKFLOW_TRANSCRIPT_MAX_MESSAGES).join("\n");
  if (omittedMessages) transcript = `[Earlier messages omitted]\n${transcript}`;
  if (transcript.length <= WORKFLOW_TRANSCRIPT_MAX_CHARS) return transcript;

  const marker = "[Earlier transcript omitted]\n";
  return `${marker}${transcript.slice(-(WORKFLOW_TRANSCRIPT_MAX_CHARS - marker.length))}`;
}

function findFinalAssistant(
  messages: WorkflowMessage[],
): FinalAssistant | undefined {
  const message = [...messages]
    .reverse()
    .find((candidate) => candidate.role === "assistant");
  if (message === undefined) return undefined;
  const record = message as Record<string, unknown>;
  const content = contentText(message.content);
  const stopReason =
    typeof record.stopReason === "string" ? record.stopReason : undefined;
  const errorMessage =
    typeof record.errorMessage === "string" ? record.errorMessage : undefined;
  return {
    ...(content !== undefined ? { content } : {}),
    ...(stopReason === "error" || errorMessage !== undefined
      ? { error: true }
      : {}),
    ...(errorMessage !== undefined ? { errorMessage } : {}),
  };
}

/**
 * Small occurrence scheduler used by agentWorkflow callers.  It has a separate store
 * contract so the existing v1 IPC/store remains byte-for-byte compatible.
 * Unlike WorkflowScheduler it intentionally claims every ready occurrence;
 * worker capacity is the only concurrency limiter.
 */
export interface WorkflowOccurrenceSchedulerDependencies extends Omit<
  WorkflowSchedulerDependencies,
  "getRun" | "persist" | "emit"
> {
  getRun?(runId: string): Promise<WorkflowRoleRun>;
  persist(run: WorkflowRoleRun): Promise<WorkflowRoleRun>;
  emit(run: WorkflowRoleRun): void;
  /** A single archive-release wake-up; callers must not turn this into a timer. */
  onWorkspaceRuntimeLifecycleAvailable?(
    workspaceId: string,
    listener: () => void,
  ): () => void;
  /** Used to leave queued work untouched while its workspace is archived. */
  isWorkspaceAvailable?(workspaceId: string): Promise<boolean>;
}

export class WorkflowOccurrenceScheduler {
  private readonly runs = new Map<string, WorkflowRoleRun>();
  /** A runtime is owned by one occurrence; deleting it before mutation makes late events harmless. */
  private readonly active = new Map<string, ActiveOccurrence>();
  /** Live child claims retained after an unconfirmed close. */
  private readonly closing = new Map<string, ClosingRuntimeOwner>();
  /** Reserves the first terminal boundary before serialized snapshot work. */
  private readonly terminal = new Map<string, ActiveOccurrence>();
  private readonly now: () => number;
  /** Serialize read-modify-write transitions for each canonical run. */
  private readonly mutationTails = new Map<string, Promise<unknown>>();
  /** External child operations can be preempted by durable Stop. */
  private readonly preemptibleRunIds = new Set<string>();
  /** Stop mutations have their own tail when preempting child I/O. */
  private readonly stopMutationTails = new Map<string, Promise<unknown>>();
  /**
   * Stop is a cancellation intent, not an ordinary revision-fenced edit. Record
   * it synchronously so an Answer queued at the same revision that has not
   * begun its durable save loses to the queued Stop.
   */
  private readonly pendingStopRevisions = new Map<
    string,
    Map<number, number>
  >();
  /** Lifecycle-conflict queues are distinct from fan-out capacity queues in memory. */
  private readonly lifecycleQueued = new Map<string, Set<string>>();
  /** One bounded wake listener per workspace with queued allocation work. */
  private readonly lifecycleWakeUnsubscribers = new Map<string, () => void>();
  /** A release can race queue persistence; retry that missed boundary once. */
  private readonly lifecycleWakePending = new Set<string>();
  constructor(
    private readonly dependencies: WorkflowOccurrenceSchedulerDependencies,
  ) {
    this.now = dependencies.now ?? (() => Date.now());
  }

  /** Persisted allocation work that can resume without an owned runtime. */
  get queuedWorkCount(): number {
    let count = 0;
    for (const run of this.runs.values()) {
      count += run.occurrences.filter(
        (occurrence) => occurrence.status === "queued",
      ).length;
    }
    return count;
  }

  getShutdownStatus(runId: string): WorkflowShutdownStatus {
    const pendingRuntimeCount = [...this.closing.values()].filter(
      (owner) => owner.runId === runId,
    ).length;
    return {
      runId,
      status: pendingRuntimeCount > 0 ? "shutdown_pending" : "idle",
      pendingRuntimeCount,
    };
  }

  async retryShutdown(runId: string): Promise<WorkflowShutdownStatus> {
    const attempts = [...this.closing.values()].filter(
      (owner) => owner.runId === runId,
    );
    const closeAttempt = Promise.all(
      attempts.map((owner) =>
        this.closeAndReleaseQuietly(owner.runtimeId, owner, { retry: true }),
      ),
    );
    await Promise.race([
      closeAttempt,
      new Promise<void>((resolve) => setTimeout(resolve, 0)),
    ]);
    return this.getShutdownStatus(runId);
  }

  async schedule(run: WorkflowRoleRun): Promise<WorkflowRoleRun> {
    this.ensureLifecycleWake(run.workspaceId);
    return this.serialize(run.id, async () => {
      if (run.occurrences.some((item) => item.status === "queued")) {
        const available = await this.withPreemptibleBoundary(run.id, () =>
          this.workspaceAvailable(run.workspaceId),
        );
        if (!available) {
          if (this.runs.get(run.id)?.status !== "stopped")
            this.runs.set(run.id, run);
          const current = this.runs.get(run.id) ?? run;
          this.cleanupLifecycleWake(run.id, current);
          return current;
        }
      }
      const result = await this.scheduleCurrent(run);
      const current = this.runs.get(run.id);
      const final = current?.status === "stopped" ? current : result;
      this.cleanupLifecycleWake(run.id, final);
      return final;
    });
  }

  /**
   * Release one bounded batch of queued runs after an archive claim ends. The
   * mutation is serialized behind any in-flight allocation, so a release
   * cannot race the queue persistence that caused it. If the workspace is now
   * archived, no allocation is attempted and the listener remains for a later
   * restore/re-hydration boundary.
   */
  async releaseQueued(workspaceId: string): Promise<void> {
    const runIds = [...this.runs.values()]
      .filter(
        (run) =>
          run.workspaceId === workspaceId && this.hasLifecycleWakeQueue(run),
      )
      .map((run) => run.id);
    for (const runId of runIds) {
      await this.serialize(runId, async () => {
        const current = await this.current(runId);
        if (
          current === undefined ||
          current.workspaceId !== workspaceId ||
          !this.hasLifecycleWakeQueue(current)
        )
          return;
        if (!(await this.workspaceAvailable(workspaceId))) return;
        const result = await this.scheduleCurrent(current, {
          lifecycleOnly: true,
        });
        this.cleanupLifecycleWake(runId, result);
      });
    }
    // The archive may release before the allocation failure has been persisted.
    // Leave the listener in place and remember the boundary; the in-flight
    // schedule mutation will retry once it has persisted the lifecycle queue.
    if (runIds.length === 0) {
      if (this.lifecycleWakeUnsubscribers.has(workspaceId))
        this.lifecycleWakePending.add(workspaceId);
      return;
    }
    this.cleanupWorkspaceLifecycleWake(workspaceId);
  }

  private async scheduleCurrent(
    run: WorkflowRoleRun,
    options: { lifecycleOnly?: boolean } = {},
  ): Promise<WorkflowRoleRun> {
    const now = this.now();
    // Only scheduler-capacity queues are revived by a normal schedule. An
    // archive-release wake-up revives only occurrences explicitly remembered
    // as lifecycle-conflict queues; fan-out capacity remains orchestrator-owned.
    const lifecycleIds = this.lifecycleQueued.get(run.id);
    const resumable = {
      ...run,
      occurrences: run.occurrences.map((item) =>
        item.status === "queued" &&
        (options.lifecycleOnly === true
          ? lifecycleIds?.has(item.id) === true
          : !item.parentOrchestratorRunId || lifecycleIds?.has(item.id))
          ? { ...item, status: "ready" as const, updatedAtMs: now }
          : item,
      ),
      updatedAtMs: now,
    };
    this.runs.set(resumable.id, resumable);
    return this.pump(resumable.id);
  }
  /** Stops owned sessions before persisting cancellation, so late completions lose ownership. */
  async stop(
    runId: string,
    expectedRevision: number,
  ): Promise<WorkflowRoleRun> {
    const known = this.runs.get(runId);
    if (known !== undefined && known.revision < expectedRevision)
      throw new Error(
        `Workflow run changed before stop: expected revision ${expectedRevision}, found ${known.revision}.`,
      );
    const releaseStop = this.reserveStop(runId, expectedRevision);
    // Revoke every progress owner before waiting behind an in-flight prompt or
    // configuration mutation. Close requests start immediately, while an
    // unresolved child shutdown never holds this serialized mutation.
    this.startClosing(this.captureRunOwners(runId));
    const stopMutation = async (): Promise<WorkflowRoleRun> => {
      const run = await this.current(runId);
      if (!run) throw new Error(`Unknown workflow run: ${runId}`);
      // A Stop observed at an older revision is intentionally still applied.
      // An Answer may have linearized immediately before this Stop reached the
      // durable boundary; rejecting Stop in that case would silently lose the
      // user's cancellation request and allow newly routed work to continue.
      if (run.revision < expectedRevision)
        throw new Error(
          `Workflow run changed before stop: expected revision ${expectedRevision}, found ${run.revision}.`,
        );
      if (run.status === "stopped") {
        this.cleanupLifecycleWake(runId, run);
        return run;
      }
      const stopped = await this.save(stopWorkflowRoleRun(run, this.now()));
      this.cleanupLifecycleWake(runId, stopped);
      return stopped;
    };
    try {
      return await (this.preemptibleRunIds.has(runId)
        ? this.serializeStop(runId, stopMutation)
        : this.serialize(runId, stopMutation));
    } finally {
      releaseStop();
    }
  }
  /**
   * Resume a stopped run only when the caller observed its current durable
   * revision. The check sits inside per-run serialization, after Stop has
   * committed, so stale/concurrent retries cannot resurrect cancelled work.
   */
  async retry(
    runId: string,
    occurrenceId: string,
    expectedRevision: number,
  ): Promise<WorkflowRoleRun> {
    return this.serialize(runId, async () => {
      const run = await this.current(runId);
      if (!run) throw new Error(`Unknown workflow run: ${runId}`);
      if (run.revision !== expectedRevision) {
        throw new Error(
          `Workflow run changed before retry: expected revision ${expectedRevision}, found ${run.revision}.`,
        );
      }
      if (this.hasPendingStopAtOrBefore(runId, expectedRevision))
        throw new Error(
          "Workflow run changed before retry: Stop was requested for this run.",
        );
      if (this.hasClosingRun(runId))
        throw new Error(
          "Workflow runtime shutdown is still pending; retry shutdown before retrying this occurrence.",
        );
      const next = await this.save(
        retryWorkflowOccurrence(run, occurrenceId, this.now()),
      );
      return this.pump(next.id);
    });
  }
  async answerHuman(
    runId: string,
    occurrenceId: string,
    value: string | boolean,
    expectedRevision: number,
  ): Promise<WorkflowRoleRun> {
    return this.serialize(runId, async () => {
      const run = await this.current(runId);
      if (!run) throw new Error(`Unknown workflow run: ${runId}`);
      this.requireRevision(run, expectedRevision, "answer");
      if (this.hasPendingStopAtOrBefore(runId, expectedRevision))
        throw new Error(
          `Workflow run changed before answer: Stop was requested for this run.`,
        );
      const next = await this.save(
        answerWorkflowHumanOccurrence(run, occurrenceId, value, this.now()),
      );
      if (next.status === "stopped") await this.finalizeStoppedRun(next.id);
      return this.pump(next.id);
    });
  }
  async handleRuntimeEvent(event: WorkflowRuntimeEvent): Promise<void> {
    // agent_end is not final in Pi 0.85, even when willRetry is false.
    if (event.type === "agent_end") return;
    if (event.type !== "agent_settled" && event.type !== "worker_exit") return;

    const owner = this.active.get(event.runtimeId);
    if (!owner) {
      if (event.type === "worker_exit") {
        const closing = this.closing.get(event.runtimeId);
        if (closing !== undefined && eventMatchesOwner(event, closing)) {
          this.confirmWorkerExit(closing);
          if (closing.wakeRun) this.requestPump(closing.runId);
        }
      }
      return;
    }
    if (!eventMatchesOwner(event, owner)) return;

    // Reserve the first terminal boundary before any await. A queued sibling
    // terminal event cannot overwrite a graph Stop or create a new child.
    const reserved = this.terminal.get(event.runtimeId);
    if (reserved !== undefined) {
      // The first terminal event owns the boundary. A concurrent exit is not
      // allowed to tear down the owner while its reserved settlement is still
      // reading/persisting the final snapshot; the first handler performs the
      // eventual close/release.
      return;
    }
    this.terminal.set(event.runtimeId, owner);
    owner.claim?.markPhase("terminal");
    let pumpAfterTerminal = false;

    await this.serialize(owner.runId, async () => {
      try {
        const run = await this.current(owner.runId);
        if (!run) return;
        // Stop intent is recorded before its serialized mutation. A terminal
        // event that was accepted earlier must not commit/reroute ahead of it.
        if (this.hasStopIntent(run)) return;
        const occurrence = run.occurrences.find(
          (item) => item.id === owner.occurrenceId,
        );
        if (
          !occurrence ||
          occurrence.runtimeId !== event.runtimeId ||
          occurrence.status !== "running"
        )
          return;
        if (event.type === "worker_exit") {
          await this.save(
            failWorkflowOccurrence(
              run,
              occurrence.id,
              String(event.error ?? "Pi worker failed."),
              this.now(),
            ),
          );
          return;
        }
        const answer = findFinalAssistant(
          (
            await this.withPreemptibleBoundary(owner.runId, () =>
              this.dependencies.getSnapshot(event.runtimeId),
            )
          ).messages,
        );
        if (!answer?.content || !answer.content.trim() || answer.error) {
          await this.save(
            failWorkflowOccurrence(
              run,
              occurrence.id,
              answer?.errorMessage ?? "Pi returned no assistant result.",
              this.now(),
            ),
          );
          return;
        }
        if (occurrence.role === "decider") {
          const parsed = answer.content.trim();
          await this.save(
            parsed === "true" || parsed === "false"
              ? completeWorkflowOccurrence(
                  run,
                  occurrence.id,
                  parsed === "true",
                  this.now(),
                )
              : failWorkflowOccurrence(
                  run,
                  occurrence.id,
                  "Decider returned malformed output; expected strict boolean.",
                  this.now(),
                ),
          );
        } else {
          await this.save(
            completeWorkflowOccurrence(
              run,
              occurrence.id,
              answer.content,
              this.now(),
            ),
          );
        }
      } catch (error) {
        // A failed write leaves the prior durable state uncertain; a failed
        // post-commit emit has already committed the transition. Neither may
        // be converted into a second, potentially stale failure transition.
        if (isWorkflowDurabilityError(error)) throw error;
        const current = await this.current(owner.runId);
        const currentOccurrence = current?.occurrences.find(
          (item) => item.id === owner.occurrenceId,
        );
        if (
          currentOccurrence &&
          currentOccurrence.runtimeId === event.runtimeId &&
          currentOccurrence.status === "running"
        )
          await this.save(
            failWorkflowOccurrence(
              current!,
              currentOccurrence.id,
              error instanceof Error ? error.message : String(error),
              this.now(),
            ),
          );
      } finally {
        const finalRun = await this.current(owner.runId);
        if (finalRun?.status === "stopped")
          this.finalizeStoppedRun(owner.runId, event.runtimeId);
        if (this.terminal.get(event.runtimeId) === owner)
          this.terminal.delete(event.runtimeId);
        if (this.active.get(event.runtimeId) === owner) {
          this.active.delete(event.runtimeId);
          if (event.type === "worker_exit") {
            releaseRetainedOwner(owner);
            pumpAfterTerminal = true;
          } else {
            // Cleanup is independent from the serialized result transition.
            // Give an already-resolved close proof one bounded turn so normal
            // terminal handling preserves its scheduling contract, but never
            // wait on an unresolved child close.
            const closePromise = this.closeAndReleaseQuietly(
              event.runtimeId,
              owner,
              { wakeRun: true },
            );
            const confirmed = await Promise.race([
              closePromise,
              new Promise<false>((resolve) =>
                setTimeout(() => resolve(false), 0),
              ),
            ]);
            if (confirmed) pumpAfterTerminal = true;
          }
        }
      }
    });
    if (pumpAfterTerminal)
      await this.requestPump(owner.runId).catch(() => undefined);
    this.cleanupLifecycleWake(owner.runId);
  }
  private requireRevision(
    run: WorkflowRoleRun,
    expectedRevision: number,
    action: "stop" | "answer",
  ): void {
    if (run.revision !== expectedRevision)
      throw new Error(
        `Workflow run changed before ${action}: expected revision ${expectedRevision}, found ${run.revision}.`,
      );
  }
  private reserveStop(runId: string, revision: number): () => void {
    const revisions = this.pendingStopRevisions.get(runId) ?? new Map();
    revisions.set(revision, (revisions.get(revision) ?? 0) + 1);
    this.pendingStopRevisions.set(runId, revisions);
    return () => {
      const count = revisions.get(revision);
      if (count === undefined) return;
      if (count === 1) revisions.delete(revision);
      else revisions.set(revision, count - 1);
      if (revisions.size === 0) this.pendingStopRevisions.delete(runId);
    };
  }
  private hasPendingStopAtOrBefore(runId: string, revision: number): boolean {
    return [...(this.pendingStopRevisions.get(runId)?.keys() ?? [])].some(
      (stopRevision) => stopRevision <= revision,
    );
  }
  private hasStopIntent(run: WorkflowRoleRun): boolean {
    return this.hasPendingStopAtOrBefore(run.id, run.revision);
  }
  private hasClosingRun(runId: string): boolean {
    return [...this.closing.values()].some((owner) => owner.runId === runId);
  }

  /** Capture every live/queued-terminal owner before cancellation clears IDs. */
  private captureRunOwners(
    runId: string,
    sourceRuntimeId?: string,
  ): RetainedRuntimeOwner[] {
    const owners = new Map<string, RetainedRuntimeOwner>();
    for (const [runtimeId, owner] of this.active) {
      if (owner.runId !== runId || runtimeId === sourceRuntimeId) continue;
      this.active.delete(runtimeId);
      owners.set(runtimeId, owner);
    }
    for (const [runtimeId, owner] of this.terminal) {
      if (owner.runId !== runId || runtimeId === sourceRuntimeId) continue;
      this.terminal.delete(runtimeId);
      owners.set(runtimeId, owner);
    }
    // A terminal event may already have retired progress ownership and started
    // closing. Keep that exact owner in the set so repeated Stop is idempotent.
    for (const [runtimeId, owner] of this.closing) {
      if (owner.runId === runId && runtimeId !== sourceRuntimeId)
        owners.set(runtimeId, owner);
    }
    return [...owners.values()];
  }

  private startClosing(owners: readonly RetainedRuntimeOwner[]): void {
    // Invoke every close before observing any result. One gated child must not
    // prevent an independent sibling from being cancelled.
    for (const owner of owners)
      void this.closeAndReleaseQuietly(owner.runtimeId, owner);
  }

  /** Runs inside the current mutation; never calls public stop()/serialize(). */
  private finalizeStoppedRun(runId: string, sourceRuntimeId?: string): void {
    this.startClosing(this.captureRunOwners(runId, sourceRuntimeId));
  }

  private async closeActiveRuntime(
    runtimeId: string,
    owner: ActiveOccurrence,
  ): Promise<boolean> {
    if (this.active.get(runtimeId) !== owner) return false;
    this.active.delete(runtimeId);
    this.terminal.delete(runtimeId);
    void this.closeAndReleaseQuietly(runtimeId, owner);
    return true;
  }

  /** Queue a capacity wake behind every already-enqueued transition for a run. */
  private requestPump(runId: string): Promise<WorkflowRoleRun> {
    const result = this.serialize(runId, () => this.pump(runId));
    void result.catch(() => undefined);
    return result;
  }

  private serialize<T>(runId: string, operation: () => Promise<T>): Promise<T> {
    const previous = this.mutationTails.get(runId) ?? Promise.resolve();
    const result = previous.catch(() => undefined).then(operation);
    this.mutationTails.set(runId, result);
    void result
      .finally(() => {
        if (this.mutationTails.get(runId) === result)
          this.mutationTails.delete(runId);
      })
      .catch(() => undefined);
    return result;
  }
  private serializeStop<T>(
    runId: string,
    operation: () => Promise<T>,
  ): Promise<T> {
    const previous = this.stopMutationTails.get(runId) ?? Promise.resolve();
    const result = previous.catch(() => undefined).then(operation);
    this.stopMutationTails.set(runId, result);
    void result
      .finally(() => {
        if (this.stopMutationTails.get(runId) === result)
          this.stopMutationTails.delete(runId);
      })
      .catch(() => undefined);
    return result;
  }

  private async withPreemptibleBoundary<T>(
    runId: string,
    operation: () => Promise<T>,
  ): Promise<T> {
    this.preemptibleRunIds.add(runId);
    try {
      return await operation();
    } finally {
      this.preemptibleRunIds.delete(runId);
    }
  }

  private async pump(runId: string): Promise<WorkflowRoleRun> {
    let run = await this.current(runId);
    if (!run || ["stopped", "completed", "failed"].includes(run.status))
      return run!;
    // Retained closing claims consume capacity and block same-run retry or
    // continuation until exit is proven.
    if (this.hasClosingRun(runId)) return run;
    this.ensureLifecycleWake(run.workspaceId);
    let advanced = false;
    for (const occurrence of readyWorkflowOccurrences(run)) {
      if (occurrence.role === "orchestrator") {
        run = await this.save(
          startWorkflowOrchestrator(run, occurrence.id, this.now()),
        );
        advanced = true;
        continue;
      }
      if (occurrence.role === "human") continue;
      let runtimeId: string | undefined;
      let claim: WorkflowRuntimeOwnershipClaim | undefined;
      let owner: ActiveOccurrence | undefined;
      if (this.hasStopIntent(run)) return run;
      const ownerToken = randomUUID();
      const workspaceId = run.workspaceId;
      try {
        const session = await this.withPreemptibleBoundary(runId, () =>
          this.dependencies.createSession(workspaceId, {
            scheduler: "occurrence",
            runId,
            itemId: occurrence.id,
            itemKind: "occurrence",
            ownerToken,
          }),
        );
        runtimeId = session.runtimeId;
        claim = session.workflowOwnershipClaim;
        if (this.hasStopIntent(run)) {
          void this.closeAndReleaseQuietly(runtimeId, {
            runtimeId,
            runId,
            workspaceId,
            itemId: occurrence.id,
            itemKind: "occurrence",
            ownerToken,
            claim,
          });
          return run;
        }
        const sessionFile = session.state.sessionFile;
        if (typeof sessionFile !== "string" || !sessionFile.trim()) {
          throw new Error(
            "Workflow Pi session has no saved session file for reopening.",
          );
        }
        const prompt = renderWorkflowOccurrencePrompt(run, occurrence);
        // Own the allocated runtime before committing Running. If notification
        // fails after that commit, the current durable record still has an
        // owner that can prompt, receive worker_exit, or be stopped; never
        // close it as though the start had rolled back.
        owner = {
          runtimeId,
          runId,
          workspaceId,
          itemId: occurrence.id,
          itemKind: "occurrence",
          ownerToken,
          occurrenceId: occurrence.id,
          claim,
        };
        this.active.set(runtimeId, owner);
        let startEmissionError: WorkflowPostCommitEmissionError | undefined;
        try {
          run = await this.save(
            startWorkflowOccurrence(
              run,
              occurrence.id,
              runtimeId,
              session.state.sessionId,
              this.now(),
              sessionFile,
            ),
          );
        } catch (error) {
          if (!(error instanceof WorkflowPostCommitEmissionError)) throw error;
          // save() records its resolved persist result before emit(). Verify
          // that exact current durable transition rather than reconstructing
          // one from the stale ready snapshot.
          const committed = this.runs.get(runId);
          const committedOccurrence = committed?.occurrences.find(
            (item) => item.id === occurrence.id,
          );
          if (
            !committed ||
            committedOccurrence?.status !== "running" ||
            committedOccurrence.runtimeId !== runtimeId
          )
            throw error;
          run = committed;
          startEmissionError = new WorkflowPostCommitEmissionError(
            error.original,
            committed,
          );
        }
        if (this.hasStopIntent(run)) {
          await this.closeActiveRuntime(runtimeId, owner);
          return run;
        }
        const node = run.definition.nodes.find(
          (item) => item.id === occurrence.nodeId,
        );
        if (
          node &&
          node.role !== "human" &&
          node.role !== "orchestrator" &&
          node.execution &&
          this.dependencies.configureSession
        ) {
          const model = workflowExecutionModelSetting(node.execution.model);
          const thinkingLevel =
            node.execution.thinking === "inherit"
              ? undefined
              : node.execution.thinking;
          await this.withPreemptibleBoundary(runId, () =>
            this.dependencies.configureSession!(runtimeId!, {
              ...(model ? { model } : {}),
              ...(thinkingLevel ? { thinkingLevel } : {}),
            }),
          );
        }
        if (this.hasStopIntent(run)) {
          await this.closeActiveRuntime(runtimeId, owner);
          return run;
        }
        if (this.active.get(runtimeId) !== owner) return run;
        await this.withPreemptibleBoundary(runId, () =>
          this.dependencies.prompt(runtimeId!, prompt),
        );
        // The prompt is now owned and cancellable. Report the lost start
        // notification without abandoning the committed Running occurrence.
        if (startEmissionError) throw startEmissionError;
      } catch (error) {
        if (
          error instanceof WorkflowPostCommitEmissionError &&
          runtimeId &&
          owner &&
          this.active.get(runtimeId) === owner
        )
          throw error;
        if (runtimeId) {
          if (owner) await this.closeActiveRuntime(runtimeId, owner);
          else
            void this.closeAndReleaseQuietly(runtimeId, {
              runtimeId,
              runId,
              workspaceId,
              itemId: occurrence.id,
              itemKind: "occurrence",
              ownerToken,
              claim,
            });
        }
        // A save may have committed even though its emit failed, or may not
        // have reached storage at all. In either case the local pre-save `run`
        // is not safe material for a compensating failure transition.
        if (isWorkflowDurabilityError(error)) throw error;
        if (this.hasStopIntent(run)) return run;
        const lifecycleConflict =
          isWorkspaceRuntimeLifecycleConflictError(error) ||
          isArchivedWorkspaceError(error) ||
          (this.dependencies.isWorkspaceAvailable !== undefined &&
            !(await this.workspaceAvailable(run.workspaceId)));
        if (lifecycleConflict) {
          this.rememberLifecycleQueue(run.id, occurrence.id);
        } else {
          this.forgetLifecycleQueue(run.id, occurrence.id);
        }
        run = await this.save(
          isCapacityError(error) || lifecycleConflict
            ? queueWorkflowOccurrence(run, occurrence.id, this.now())
            : failWorkflowOccurrence(
                run,
                occurrence.id,
                error instanceof Error ? error.message : String(error),
                this.now(),
              ),
        );
      }
    }
    const result =
      advanced && readyWorkflowOccurrences(run).length > 0
        ? await this.pump(runId)
        : run;
    this.cleanupLifecycleWake(runId, result);
    return result;
  }

  private ensureLifecycleWake(workspaceId: string): void {
    if (
      this.lifecycleWakeUnsubscribers.has(workspaceId) ||
      this.dependencies.onWorkspaceRuntimeLifecycleAvailable === undefined
    )
      return;
    const unsubscribe = this.dependencies.onWorkspaceRuntimeLifecycleAvailable(
      workspaceId,
      () => {
        void this.releaseQueued(workspaceId).catch(() => undefined);
      },
    );
    this.lifecycleWakeUnsubscribers.set(workspaceId, unsubscribe);
  }

  private hasLifecycleWakeQueue(run: WorkflowRoleRun): boolean {
    const lifecycleIds = this.lifecycleQueued.get(run.id);
    return (
      lifecycleIds !== undefined &&
      run.occurrences.some(
        (item) => item.status === "queued" && lifecycleIds.has(item.id),
      )
    );
  }

  private rememberLifecycleQueue(runId: string, occurrenceId: string): void {
    const ids = this.lifecycleQueued.get(runId) ?? new Set<string>();
    ids.add(occurrenceId);
    this.lifecycleQueued.set(runId, ids);
    const run = this.runs.get(runId);
    if (run !== undefined) this.ensureLifecycleWake(run.workspaceId);
  }

  private forgetLifecycleQueue(runId: string, occurrenceId: string): void {
    const ids = this.lifecycleQueued.get(runId);
    if (ids === undefined) return;
    ids.delete(occurrenceId);
    if (ids.size === 0) this.lifecycleQueued.delete(runId);
  }

  private cleanupLifecycleWake(
    runId: string,
    run = this.runs.get(runId),
  ): void {
    if (run === undefined) return;
    const lifecycleIds = this.lifecycleQueued.get(runId);
    if (lifecycleIds !== undefined) {
      for (const occurrenceId of lifecycleIds) {
        const occurrence = run.occurrences.find(
          (item) => item.id === occurrenceId,
        );
        if (occurrence?.status !== "queued") lifecycleIds.delete(occurrenceId);
      }
      if (lifecycleIds.size === 0) this.lifecycleQueued.delete(runId);
    }
    if (!this.hasLifecycleWakeQueue(run)) {
      this.cleanupWorkspaceLifecycleWake(run.workspaceId);
      return;
    }
    if (this.lifecycleWakePending.delete(run.workspaceId)) {
      void this.releaseQueued(run.workspaceId).catch(() => undefined);
    }
  }

  private cleanupWorkspaceLifecycleWake(workspaceId: string): void {
    if (
      [...this.runs.values()].some(
        (run) =>
          run.workspaceId === workspaceId && this.hasLifecycleWakeQueue(run),
      )
    )
      return;
    this.lifecycleWakePending.delete(workspaceId);
    const unsubscribe = this.lifecycleWakeUnsubscribers.get(workspaceId);
    if (unsubscribe !== undefined) unsubscribe();
    this.lifecycleWakeUnsubscribers.delete(workspaceId);
  }

  private async workspaceAvailable(workspaceId: string): Promise<boolean> {
    if (this.dependencies.isWorkspaceAvailable === undefined) return true;
    try {
      return await this.dependencies.isWorkspaceAvailable(workspaceId);
    } catch {
      return false;
    }
  }

  private async current(id: string): Promise<WorkflowRoleRun | undefined> {
    const run = this.dependencies.getRun
      ? await this.dependencies.getRun(id)
      : this.runs.get(id);
    if (run) this.runs.set(id, run);
    return run;
  }
  private async save(run: WorkflowRoleRun): Promise<WorkflowRoleRun> {
    let saved: WorkflowRoleRun;
    try {
      saved = await this.dependencies.persist(run);
    } catch (error) {
      throw new WorkflowPersistenceError(error);
    }
    // Once persist resolves, this is the scheduler's current durable state.
    // Keep it before notifying so an emit failure cannot cause a later catch
    // to manufacture a stale rollback to failed/running.
    this.runs.set(saved.id, saved);
    try {
      this.dependencies.emit(saved);
    } catch (error) {
      throw new WorkflowPostCommitEmissionError(error);
    }
    return saved;
  }

  async shutdown(reason: "appQuit" | "reset" = "appQuit"): Promise<void> {
    const message =
      reason === "reset"
        ? "Pi Deck reset before the workflow occurrence completed."
        : "Pi Deck shut down before the workflow occurrence completed.";
    for (const [runtimeId, owner] of [...this.active.entries()]) {
      this.active.delete(runtimeId);
      this.terminal.delete(runtimeId);
      await this.serialize(owner.runId, async () => {
        const run = await this.current(owner.runId);
        const occurrence = run?.occurrences.find(
          (item) => item.id === owner.occurrenceId,
        );
        if (
          run !== undefined &&
          occurrence !== undefined &&
          occurrence.runtimeId === runtimeId &&
          occurrence.status === "running"
        ) {
          const failed = await this.save(
            failWorkflowOccurrence(run, occurrence.id, message, this.now()),
          );
          this.cleanupLifecycleWake(owner.runId, failed);
        }
      });
      await this.closeAndReleaseQuietly(runtimeId, owner);
    }
    for (const unsubscribe of this.lifecycleWakeUnsubscribers.values()) {
      unsubscribe();
    }
    this.lifecycleWakeUnsubscribers.clear();
    this.lifecycleWakePending.clear();
    this.lifecycleQueued.clear();
  }

  private confirmWorkerExit(owner: RetainedRuntimeOwner): void {
    const closing = this.closing.get(owner.runtimeId);
    if (closing !== undefined && !ownersMatch(closing, owner)) return;
    if (closing !== undefined) {
      this.closing.delete(owner.runtimeId);
      releaseRetainedOwner(closing);
      this.notifyShutdownStatusChange(closing);
    }
  }

  private notifyShutdownStatusChange(owner: RetainedRuntimeOwner): void {
    try {
      this.dependencies.onShutdownStatusChange?.(
        this.getShutdownStatus(owner.runId),
        owner.workspaceId,
      );
    } catch {
      // Ephemeral renderer refresh must never alter the durable workflow or
      // prevent ownership release after confirmed child exit.
    }
  }

  private async closeAndReleaseQuietly(
    runtimeId: string,
    owner: RetainedRuntimeOwner,
    options: { retry?: boolean; wakeRun?: boolean } = {},
  ): Promise<boolean> {
    const existing = this.closing.get(runtimeId);
    if (existing !== undefined) {
      if (!ownersMatch(existing, owner)) return false;
      if (existing.closePromise !== undefined) return existing.closePromise;
      if (existing.closeAttempted && options.retry !== true) return false;
      owner = existing;
    }
    owner.claim?.markPhase("closing");
    // Keep even a pre-active allocation discoverable by worker_exit. Such a
    // child can be cancelled while creation/configuration is still in flight.
    // Keep terminal cleanup's wake policy on the retained owner; retries must
    // not infer wake eligibility from their own cleanup options.
    const retained: ClosingRuntimeOwner = existing ?? {
      ...owner,
      runtimeId,
      wakeRun: options.wakeRun === true,
    };
    this.closing.set(runtimeId, retained);
    retained.closeAttempted = true;
    const attempt = (async (): Promise<boolean> => {
      let confirmed = false;
      try {
        const result = await this.dependencies.closeSession(runtimeId);
        // Only an explicit true is exit proof. Void/malformed results retain
        // capacity and the workflow claim until worker_exit or a later retry.
        confirmed = result?.shutdownConfirmed === true;
        if (confirmed) {
          const removed = this.closing.get(runtimeId) === retained;
          if (removed) this.closing.delete(runtimeId);
          releaseRetainedOwner(retained);
          if (removed) {
            this.notifyShutdownStatusChange(retained);
            if (retained.wakeRun) this.requestPump(retained.runId);
          }
        }
        return confirmed;
      } catch {
        return false;
      } finally {
        if (!confirmed && this.closing.get(runtimeId) === retained)
          retained.closePromise = undefined;
      }
    })();
    retained.closePromise = attempt;
    return attempt;
  }
}

function contentText(content: unknown): string | undefined {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return undefined;
  const text = content
    .map((part) => {
      if (typeof part === "string") return part;
      if (!part || typeof part !== "object") return "";
      const value = (part as Record<string, unknown>).text;
      return typeof value === "string" ? value : "";
    })
    .join("");
  return text.length > 0 ? text : undefined;
}
