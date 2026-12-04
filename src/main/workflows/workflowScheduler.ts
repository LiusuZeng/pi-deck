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

export interface WorkflowRuntimeEvent {
  type: string;
  runtimeId: string;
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
  now?: () => number;
}

interface ActiveStep {
  runId: string;
  /** Scheduler mutation generation that owns this runtime. */
  version: number;
  kind: "step" | "condition";
  stepRunId?: string;
  transitionRunId?: string;
  claim?: WorkflowRuntimeOwnershipClaim | undefined;
}

export type WorkflowCloseResult =
  | { shutdownConfirmed: true; cleanupError?: unknown }
  | { shutdownConfirmed: false; error: unknown };

type RuntimeOwnership = { runtimeId: string; active: ActiveStep };

interface ActiveOccurrence {
  runId: string;
  occurrenceId: string;
  claim?: WorkflowRuntimeOwnershipClaim | undefined;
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
  private readonly closingByRuntime = new Map<
    string,
    Pick<ActiveStep, "claim">
  >();
  private readonly pumping = new Set<string>();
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
        await this.closeAndReleaseQuietly(runtimeId, active);
      }
    }
    if (run.status === "stopped" || run.status === "failed") return run;
    return this.pump(run.id);
  }

  async handleRuntimeEvent(event: WorkflowRuntimeEvent): Promise<void> {
    const active = this.activeByRuntime.get(event.runtimeId);
    if (active === undefined) {
      const closing = this.closingByRuntime.get(event.runtimeId);
      if (event.type === "worker_exit" && closing !== undefined) {
        this.closingByRuntime.delete(event.runtimeId);
        closing.claim?.release();
      }
      if (event.type === "worker_exit") await this.pumpQueuedRuns();
      return;
    }

    // Pi 0.85 agent_end is an intermediate boundary (including non-retry
    // recovery); only agent_settled can classify a successful final snapshot.
    if (event.type === "agent_end") return;
    if (event.type !== "agent_settled" && event.type !== "worker_exit") return;
    active.claim?.markPhase("terminal");
    const ownership: RuntimeOwnership = { runtimeId: event.runtimeId, active };
    const run = await this.getOwnedRun(ownership);
    if (run === undefined) {
      const released = await this.releaseOwnership(ownership);
      if (released) await this.closeAndReleaseQuietly(event.runtimeId, active);
      return;
    }

    if (event.type === "worker_exit") {
      try {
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
      } finally {
        const released = await this.releaseOwnership(ownership);
        if (released) active.claim?.release();
      }
      await this.pumpQueuedRuns();
      return;
    }
    // agent_settled has no status payload. Classify the settled snapshot below,
    // including errors/aborts recorded in its final assistant message.

    try {
      const snapshot = await this.dependencies.getSnapshot(event.runtimeId);
      // A stop/retry/update may have removed ownership while the snapshot was
      // being read. Never apply an old completion to that newer mutation.
      const current = await this.getOwnedRun(ownership);
      if (current === undefined) return;
      const finalAssistant = findFinalAssistant(snapshot.messages);
      if (active.kind === "condition" && active.transitionRunId !== undefined) {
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
            finalAssistant?.errorMessage ?? "Pi returned no assistant result.",
            ownership,
          );
        } else {
          const transcript = renderWorkflowTranscript(snapshot.messages);
          const completed = markWorkflowStepCompleted(
            current,
            active.stepRunId,
            {
              ...(finalAssistant?.content !== undefined
                ? { finalAnswer: finalAssistant.content }
                : {}),
              ...(transcript !== undefined ? { transcript } : {}),
            },
            this.now(),
          );
          await this.persistAndEmit(this.runsSet(completed), ownership);
          // The final answer is persisted before close can emit worker_exit.
        }
      }
    } catch (error) {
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
    } finally {
      const released = await this.releaseOwnership(ownership);
      if (released) {
        await this.closeAndReleaseQuietly(event.runtimeId, active);
        await this.pump(run.id);
        await this.pumpQueuedRuns();
      }
    }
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

      let session: WorkflowSessionSnapshot;
      try {
        session = await this.dependencies.createSession(run.workspaceId, {
          scheduler: "legacy",
          runId,
          itemId: step?.id ?? conditionEntry!.id,
          itemKind: step !== undefined ? "step" : "condition",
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
        await this.closeAndReleaseQuietly(session.runtimeId, {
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
          await this.closeAndReleaseQuietly(session.runtimeId, {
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
          runId,
          version,
          kind: "step",
          stepRunId: step.id,
          claim: session.workflowOwnershipClaim,
        };
        this.activeByRuntime.set(session.runtimeId, active);
        await this.persistAndEmit(this.runsSet(withMetadata), {
          runtimeId: session.runtimeId,
          active,
        });
        try {
          const owned = await this.getOwnedRun({
            runtimeId: session.runtimeId,
            active,
          });
          if (owned === undefined) return this.runs.get(runId)!;
          await this.applyStepSettings(session.runtimeId, owned, definition);
          await this.dependencies.prompt(session.runtimeId, renderedPrompt);
        } catch (error) {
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
            await this.closeAndReleaseQuietly(session.runtimeId, active);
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
          await this.closeAndReleaseQuietly(session.runtimeId, {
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
          runId,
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
    const persisted = await this.dependencies.persist(run);
    // The persist call may have yielded to a stop/retry/update. Do not publish
    // or retain a terminal result that no longer owns the runtime mutation.
    if (ownership !== undefined && !this.isCurrentOwner(ownership)) {
      return this.runs.get(run.id) ?? persisted;
    }
    this.runs.set(persisted.id, persisted);
    this.dependencies.emit(persisted);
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
    owner: { claim?: WorkflowRuntimeOwnershipClaim | undefined },
  ): Promise<boolean> {
    owner.claim?.markPhase("closing");
    // Register before awaiting close even for a pre-active allocation. Its
    // worker_exit is the only reliable proof that an unconfirmed child died.
    this.closingByRuntime.set(runtimeId, owner);
    try {
      const result = await this.dependencies.closeSession(runtimeId);
      // Production adapters must return WorkflowCloseResult. Keep historical
      // in-process fakes compatible while treating real false/throws as live.
      const confirmed = result?.shutdownConfirmed !== false;
      if (confirmed) {
        this.closingByRuntime.delete(runtimeId);
        owner.claim?.release();
      }
      return confirmed;
    } catch {
      // An exception is not evidence of exit. Keep the claim and closing slot
      // until worker_exit confirms it or Retry shutdown attempts another close.
      return false;
    }
  }

  private async pumpQueuedRuns(): Promise<void> {
    for (const run of this.runs.values()) {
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
  private readonly closing = new Map<
    string,
    Pick<ActiveOccurrence, "claim"> & { runId?: string }
  >();
  private readonly now: () => number;
  /** Serialize read-modify-write transitions for each canonical run. */
  private readonly mutationTails = new Map<string, Promise<unknown>>();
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

  async schedule(run: WorkflowRoleRun): Promise<WorkflowRoleRun> {
    this.ensureLifecycleWake(run.workspaceId);
    return this.serialize(run.id, async () => {
      if (
        run.occurrences.some((item) => item.status === "queued") &&
        !(await this.workspaceAvailable(run.workspaceId))
      ) {
        this.runs.set(run.id, run);
        this.cleanupLifecycleWake(run.id, run);
        return run;
      }
      const result = await this.scheduleCurrent(run);
      this.cleanupLifecycleWake(run.id);
      return result;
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
    const releaseStop = this.reserveStop(runId, expectedRevision);
    const preemptiveClose = this.current(runId)
      .then(async (observed) => {
        if (
          observed !== undefined &&
          observed.revision >= expectedRevision &&
          observed.status !== "stopped"
        )
          await this.cancelActiveRun(runId);
      })
      .catch(() => undefined);
    try {
      return await this.serialize(runId, async () => {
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
          await this.drainClosingRun(runId);
          return run;
        }
        await preemptiveClose;
        await this.cancelActiveRun(runId);
        const stopped = await this.save(stopWorkflowRoleRun(run, this.now()));
        this.cleanupLifecycleWake(runId, stopped);
        return stopped;
      });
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
        if (closing) {
          this.closing.delete(event.runtimeId);
          closing.claim?.release();
        }
      }
      return;
    }
    owner.claim?.markPhase("terminal");
    this.active.delete(event.runtimeId);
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
        let answer: FinalAssistant | undefined;
        try {
          answer = findFinalAssistant(
            (await this.dependencies.getSnapshot(event.runtimeId)).messages,
          );
        } catch (error) {
          await this.save(
            failWorkflowOccurrence(
              run,
              occurrence.id,
              error instanceof Error ? error.message : String(error),
              this.now(),
            ),
          );
          return;
        }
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
          if (parsed !== "true" && parsed !== "false")
            await this.save(
              failWorkflowOccurrence(
                run,
                occurrence.id,
                "Decider returned malformed output; expected strict boolean.",
                this.now(),
              ),
            );
          else
            await this.save(
              completeWorkflowOccurrence(
                run,
                occurrence.id,
                parsed === "true",
                this.now(),
              ),
            );
        } else
          await this.save(
            completeWorkflowOccurrence(
              run,
              occurrence.id,
              answer.content,
              this.now(),
            ),
          );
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
          await this.finalizeStoppedRun(owner.runId, event.runtimeId);
        if (event.type === "worker_exit") owner.claim?.release();
        else await this.closeAndReleaseQuietly(event.runtimeId, owner);
        await this.pump(owner.runId);
      }
    });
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
  private async cancelActiveRun(runId: string): Promise<void> {
    const owned = [...this.active.entries()].filter(
      ([, owner]) => owner.runId === runId,
    );
    for (const [runtimeId, owner] of owned) {
      await this.closeActiveRuntime(runtimeId, owner);
    }
  }

  /** Runs inside the current mutation; never calls public stop()/serialize(). */
  private async finalizeStoppedRun(
    runId: string,
    sourceRuntimeId?: string,
  ): Promise<void> {
    const siblings = [...this.active.entries()].filter(
      ([runtimeId, owner]) =>
        runtimeId !== sourceRuntimeId && owner.runId === runId,
    );
    // Remove ownership before the first await so queued sibling events cannot
    // route new work after the stopped transition has linearized.
    for (const [runtimeId] of siblings) this.active.delete(runtimeId);
    // Start every close before waiting for any one child. Main close may wait
    // for exit, so serial draining could leave later siblings still executing.
    await Promise.all(
      siblings.map(([runtimeId, owner]) =>
        this.closeAndReleaseQuietly(runtimeId, owner),
      ),
    );
  }

  private async drainClosingRun(runId: string): Promise<void> {
    for (const [runtimeId, owner] of [...this.closing.entries()]) {
      if (owner.runId === runId)
        await this.closeAndReleaseQuietly(runtimeId, owner);
    }
  }
  private async closeActiveRuntime(
    runtimeId: string,
    owner: ActiveOccurrence,
  ): Promise<boolean> {
    if (this.active.get(runtimeId) !== owner) return false;
    this.active.delete(runtimeId);
    await this.closeAndReleaseQuietly(runtimeId, owner);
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
  private async pump(runId: string): Promise<WorkflowRoleRun> {
    let run = await this.current(runId);
    if (!run || ["stopped", "completed", "failed"].includes(run.status))
      return run!;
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
      try {
        const session = await this.dependencies.createSession(run.workspaceId, {
          scheduler: "occurrence",
          runId,
          itemId: occurrence.id,
          itemKind: "occurrence",
        });
        runtimeId = session.runtimeId;
        claim = session.workflowOwnershipClaim;
        if (this.hasStopIntent(run)) {
          await this.closeAndReleaseQuietly(runtimeId, { claim });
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
          runId,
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
          await this.dependencies.configureSession(runtimeId, {
            ...(model ? { model } : {}),
            ...(thinkingLevel ? { thinkingLevel } : {}),
          });
        }
        if (this.hasStopIntent(run)) {
          await this.closeActiveRuntime(runtimeId, owner);
          return run;
        }
        if (this.active.get(runtimeId) !== owner) return run;
        await this.dependencies.prompt(runtimeId, prompt);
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
          else await this.closeAndReleaseQuietly(runtimeId, { claim });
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

  private async closeAndReleaseQuietly(
    runtimeId: string,
    owner: { claim?: WorkflowRuntimeOwnershipClaim | undefined },
  ): Promise<boolean> {
    owner.claim?.markPhase("closing");
    // Keep even a pre-active allocation discoverable by worker_exit. Such a
    // child can be cancelled while creation/configuration is still in flight.
    this.closing.set(runtimeId, owner);
    try {
      const result = await this.dependencies.closeSession(runtimeId);
      const confirmed = result?.shutdownConfirmed !== false;
      if (confirmed) {
        this.closing.delete(runtimeId);
        owner.claim?.release();
      }
      return confirmed;
    } catch {
      // Keep live ownership on cleanup/close failure until worker_exit.
      return false;
    }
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
