import type { WorkflowRunEnvelope } from "../../shared/agentWorkflowSchemas.js";
import { WorkflowPostCommitEmissionError } from "./workflowScheduler.js";

export interface CanonicalWorkflowStartDependencies {
  /** Creates and durably persists the new run before any notification. */
  createAndPersistRun(): Promise<WorkflowRunEnvelope>;
  /** Delivers a notification for an already committed run. */
  emitCommittedRun(run: WorkflowRunEnvelope): void;
  schedule(run: WorkflowRunEnvelope): Promise<WorkflowRunEnvelope>;
  recordNotificationWarning(message: string): void;
}

/**
 * Starts one canonical run without turning a committed start into a retryable
 * IPC failure when only renderer notification delivery failed.
 */
export async function startCanonicalWorkflowRun(
  dependencies: CanonicalWorkflowStartDependencies,
): Promise<WorkflowRunEnvelope> {
  const persisted = await dependencies.createAndPersistRun();
  try {
    dependencies.emitCommittedRun(persisted);
  } catch (error) {
    recordNotificationWarning(dependencies, persisted, error);
  }

  try {
    return await dependencies.schedule(persisted);
  } catch (error) {
    if (
      !(error instanceof WorkflowPostCommitEmissionError) ||
      error.committedRun === undefined
    )
      throw error;
    recordNotificationWarning(dependencies, error.committedRun, error.original);
    return error.committedRun;
  }
}

function recordNotificationWarning(
  dependencies: CanonicalWorkflowStartDependencies,
  run: WorkflowRunEnvelope,
  error: unknown,
): void {
  // Recording a warning is observability only; a diagnostics sink failure must
  // not hide the run ID/revision that was already committed and started.
  try {
    dependencies.recordNotificationWarning(
      `Canonical workflow start committed run ${run.id}, but renderer notification failed: ${describeError(error)}`,
    );
  } catch {
    // The committed result remains the truthful start outcome.
  }
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
