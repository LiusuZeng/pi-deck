import { randomUUID } from "node:crypto";
import {
  agentWorkflowDefinitionSchema,
  workflowRunEnvelopeSchema,
  canonicalNodeOccurrenceSchema,
  type AgentWorkflowDefinition,
  type AgentWorkflowNode,
  type AgentWorkflowRole,
  type WorkflowRunEnvelope,
  type CanonicalNodeOccurrence,
  type WorkflowNodeInputBinding,
  type WorkflowOccurrenceCreationSnapshot,
} from "../../shared/agentWorkflowSchemas.js";

export { agentWorkflowDefinitionSchema } from "../../shared/agentWorkflowSchemas.js";
export type { AgentWorkflowDefinition } from "../../shared/agentWorkflowSchemas.js";
/** Compatibility alias for callers introduced during the agentWorkflow branch. */
export type WorkflowRoleDefinition = AgentWorkflowDefinition;
/** Canonical persisted run contract lives in shared schemas; these aliases keep the runtime API stable. */
export const workflowOccurrenceSchema = canonicalNodeOccurrenceSchema;
export const workflowRoleRunSchema = workflowRunEnvelopeSchema;
export type WorkflowOccurrence = CanonicalNodeOccurrence;
export type WorkflowRoleRun = WorkflowRunEnvelope;

/** A start-specific rejection proven to occur before a run is persisted. */
export class WorkflowStartNotAcceptedError extends Error {
  readonly code = "WORKFLOW_START_NOT_ACCEPTED";

  constructor(message: string) {
    super(message);
    this.name = "WorkflowStartNotAcceptedError";
  }
}

export function createWorkflowRoleRun(
  definition: AgentWorkflowDefinition,
  workspaceId: string,
  inputs: Record<string, string> = {},
  now = Date.now(),
): WorkflowRoleRun {
  let parsed: AgentWorkflowDefinition;
  try {
    parsed = agentWorkflowDefinitionSchema.parse(definition);
  } catch (error) {
    throw new WorkflowStartNotAcceptedError(
      error instanceof Error
        ? error.message
        : "Workflow definition is invalid.",
    );
  }
  const inputIds = new Set(parsed.inputs.map((input) => input.id));
  for (const key of Object.keys(inputs))
    if (!inputIds.has(key))
      throw new WorkflowStartNotAcceptedError(`Unknown workflow input: ${key}`);
  const resolved = Object.fromEntries(
    parsed.inputs
      .map((input) => [input.id, inputs[input.id]])
      .filter(([, value]) => value !== undefined),
  ) as Record<string, string>;
  for (const input of parsed.inputs)
    if (input.required && !resolved[input.id]?.trim())
      throw new WorkflowStartNotAcceptedError(
        `Workflow input is required: ${input.id}`,
      );
  const entry = node(parsed, parsed.entryNodeId);
  const run = {
    id: randomUUID(),
    name: parsed.name,
    workspaceId,
    status: "waiting" as const,
    definition: structuredClone(parsed),
    inputs: resolved,
    revision: 1,
    occurrences: [
      newOccurrence(
        creationSnapshot(entry, {
          parentOccurrenceIds: [],
          context: [],
          iteration: 1,
        }),
        now,
      ),
    ],
    createdAtMs: now,
    updatedAtMs: now,
  };
  return derive(run, now);
}
export function readyWorkflowOccurrences(
  run: WorkflowRoleRun,
): WorkflowOccurrence[] {
  return run.status === "stopped"
    ? []
    : run.occurrences
        .filter((item) => item.status === "ready")
        .map((item) => structuredClone(item));
}
export function startWorkflowOccurrence(
  run: WorkflowRoleRun,
  occurrenceId: string,
  runtimeId: string,
  sessionId?: string,
  now = Date.now(),
  sessionFile?: string,
): WorkflowRoleRun {
  const occurrence = occurrenceOf(run, occurrenceId);
  if (
    !["worker", "decider"].includes(occurrence.role) ||
    occurrence.status !== "ready"
  )
    throw new Error(
      "Only ready Worker or Decider occurrences may own Pi sessions.",
    );
  return derive(
    patch(run, occurrenceId, {
      status: "running",
      runtimeId,
      ...(sessionId ? { sessionId } : {}),
      ...(sessionFile ? { sessionFile } : {}),
      startedAtMs: occurrence.startedAtMs ?? now,
      updatedAtMs: now,
    }),
    now,
  );
}
export function startWorkflowOrchestrator(
  run: WorkflowRoleRun,
  occurrenceId: string,
  now = Date.now(),
): WorkflowRoleRun {
  const occurrence = occurrenceOf(run, occurrenceId);
  if (occurrence.role !== "orchestrator" || occurrence.status !== "ready")
    throw new Error("Orchestrator occurrence is not ready.");
  const config = node(run.definition, occurrence.nodeId).config as Extract<
    AgentWorkflowNode,
    { role: "orchestrator" }
  >["config"];
  let next = patch(run, occurrenceId, {
    status: "running",
    startedAtMs: now,
    updatedAtMs: now,
  });
  let children = config.agents.map((id) =>
    newOccurrence(
      creationSnapshot(node(next.definition, id), {
        parentOccurrenceIds: [occurrence.id],
        parentOrchestratorRunId: occurrence.id,
        context: managedContext(next, occurrence),
        iteration: 1,
      }),
      now,
    ),
  );
  if (config.mode === "fanout")
    children = children.map((child, index) =>
      index < config.maxConcurrency
        ? child
        : { ...child, status: "queued" as const },
    );
  next = add(next, children);
  return derive(
    patch(next, occurrenceId, {
      managedChildren: children.map((child) => child.id),
      updatedAtMs: now,
    }),
    now,
  );
}
export function completeWorkflowOccurrence(
  run: WorkflowRoleRun,
  occurrenceId: string,
  value: string | boolean,
  now = Date.now(),
): WorkflowRoleRun {
  const occurrence = occurrenceOf(run, occurrenceId);
  if (occurrence.status !== "running")
    throw new Error("Workflow occurrence is not running.");
  if (occurrence.role === "decider" && typeof value !== "boolean")
    throw new Error("Decider occurrences must return a boolean.");
  if (occurrence.role === "worker" && typeof value !== "string")
    throw new Error("Worker occurrences must return text.");
  let next = patch(clearRuntimeId(run, occurrenceId), occurrenceId, {
    status: "completed",
    output: typeof value === "string" ? bound(value) : value,
    completedAtMs: now,
    updatedAtMs: now,
  });
  next = occurrence.parentOrchestratorRunId
    ? advanceOrchestrator(
        next,
        occurrence.parentOrchestratorRunId,
        occurrenceId,
        now,
      )
    : route(next, occurrenceId, now);
  return derive(next, now);
}
export function answerWorkflowHumanOccurrence(
  run: WorkflowRoleRun,
  occurrenceId: string,
  value: string | boolean,
  now = Date.now(),
): WorkflowRoleRun {
  const occurrence = occurrenceOf(run, occurrenceId);
  const role = node(run.definition, occurrence.nodeId);
  if (
    occurrence.role !== "human" ||
    occurrence.status !== "waitingHuman" ||
    role.role !== "human"
  )
    throw new Error("Human occurrence is not awaiting input.");
  if (role.config.interaction === "input" && typeof value !== "string")
    throw new Error("Human input requires text.");
  if (role.config.interaction === "approval" && typeof value !== "boolean")
    throw new Error("Human approval requires a boolean.");
  if (
    role.config.interaction === "choice" &&
    (typeof value !== "string" || !role.config.options.includes(value))
  )
    throw new Error("Human choice must be a configured option.");
  let next = patch(run, occurrenceId, {
    status: "completed",
    output: typeof value === "string" ? bound(value) : value,
    completedAtMs: now,
    updatedAtMs: now,
  });
  return derive(route(next, occurrenceId, now), now);
}
export function failWorkflowOccurrence(
  run: WorkflowRoleRun,
  occurrenceId: string,
  error: string,
  now = Date.now(),
): WorkflowRoleRun {
  const occurrence = occurrenceOf(run, occurrenceId);
  if (["completed", "cancelled", "skipped"].includes(occurrence.status))
    return run;
  const next = patch(clearRuntimeId(run, occurrenceId), occurrenceId, {
    status: "failed",
    error: bound(error, 4_000),
    updatedAtMs: now,
  });
  return derive(
    occurrence.parentOrchestratorRunId
      ? advanceOrchestrator(
          next,
          occurrence.parentOrchestratorRunId,
          occurrenceId,
          now,
        )
      : next,
    now,
  );
}
export function queueWorkflowOccurrence(
  run: WorkflowRoleRun,
  occurrenceId: string,
  now = Date.now(),
): WorkflowRoleRun {
  const occurrence = occurrenceOf(run, occurrenceId);
  if (occurrence.status !== "ready")
    throw new Error("Only ready occurrences may be queued.");
  return derive(
    patch(run, occurrenceId, { status: "queued", updatedAtMs: now }),
    now,
  );
}
export function retryWorkflowOccurrence(
  run: WorkflowRoleRun,
  occurrenceId: string,
  now = Date.now(),
): WorkflowRoleRun {
  const prior = occurrenceOf(run, occurrenceId);
  if (!["failed", "cancelled"].includes(prior.status))
    throw new Error("Only failed or cancelled occurrences may retry.");
  const workflowNode = node(run.definition, prior.nodeId);
  const maxAttempts =
    workflowNode.role === "human"
      ? undefined
      : workflowNode.execution?.maxAttempts;
  const logicalAttempts = run.occurrences.filter((item) =>
    sameLogicalOccurrence(item, prior),
  );
  const highestAttempt = Math.max(
    ...logicalAttempts.map((item) => item.attempt),
  );
  if (maxAttempts !== undefined && highestAttempt >= maxAttempts)
    throw new Error(`Retry budget exhausted after ${maxAttempts} attempts.`);
  // A malformed legacy envelope may retain more than one non-historical
  // attempt for a logical occurrence. Never make another replacement from an
  // older record; repair/retry must have one current owner and monotonically
  // unique attempt numbers.
  if (
    logicalAttempts.some(
      (item) =>
        item.id !== prior.id &&
        item.status !== "skipped" &&
        item.attempt > prior.attempt,
    )
  )
    throw new Error("Only the latest workflow occurrence attempt may retry.");
  const retryStatus = retryAdmissionStatus(run, prior);
  const parentBeforeRetry = prior.parentOrchestratorRunId
    ? occurrenceOf(run, prior.parentOrchestratorRunId)
    : undefined;
  const parentNode = parentBeforeRetry
    ? node(run.definition, parentBeforeRetry.nodeId)
    : undefined;
  if (isCompletedFanoutAny(parentBeforeRetry, parentNode))
    throw new Error("Cannot retry a child after its fan-out owner completed.");
  const retry = {
    ...newOccurrence(
      retryCreationSnapshot(run, prior),
      now,
      highestAttempt + 1,
    ),
    // Human checkpoints never enter scheduler admission. Retain the
    // checkpoint status so an explicit Stop -> Retry remains answerable.
    ...(workflowNode.role === "human" ? {} : { status: retryStatus }),
  };
  let next = add(
    {
      ...run,
      // A retry explicitly resumes a manually stopped envelope. This must be
      // part of the same durable transition as creating the replacement, so a
      // stopped run can never retain a dormant ready occurrence.
      ...(run.status === "stopped"
        ? {
            status: "waiting" as const,
            terminalOutcome: undefined,
            completedAtMs: undefined,
          }
        : {}),
      // A retry supersedes the failed attempt; historical output/error remains
      // preserved but no longer participates in terminal derivation.
      occurrences: run.occurrences.map((item) =>
        item.id === prior.id
          ? {
              ...withoutRuntimeId(item),
              status: "skipped" as const,
              updatedAtMs: now,
            }
          : item,
      ),
    },
    [retry],
  );
  if (parentBeforeRetry) {
    next = patch(next, parentBeforeRetry.id, {
      status: "running",
      error: undefined,
      completedAtMs: undefined,
      updatedAtMs: now,
    });
    // Recovery leaves a constrained fan-out queue dormant while its owner
    // remains running. Reconcile after appending the retry so the oldest
    // queued logical child, rather than the retry, receives free capacity.
    if (shouldReconcileFanoutRetry(parentBeforeRetry, parentNode, retryStatus))
      next = advanceOrchestrator(next, parentBeforeRetry.id, retry.id, now);
  }
  return derive(next, now);
}
export function stopWorkflowRoleRun(
  run: WorkflowRoleRun,
  now = Date.now(),
): WorkflowRoleRun {
  return {
    ...run,
    status: "stopped",
    occurrences: run.occurrences.map((item) =>
      ["ready", "queued", "running", "waitingHuman"].includes(item.status)
        ? {
            ...withoutRuntimeId(item),
            status: "cancelled" as const,
            updatedAtMs: now,
          }
        : item,
    ),
    updatedAtMs: now,
    completedAtMs: now,
  };
}

/** A retry replaces its skipped predecessor in the orchestrator's logical child set.
 * Fan-out slots belong to those current children, never historical attempts. */
function sameLogicalOccurrence(
  left: WorkflowOccurrence,
  right: WorkflowOccurrence,
): boolean {
  return (
    left.nodeId === right.nodeId &&
    left.parentOrchestratorRunId === right.parentOrchestratorRunId &&
    left.iteration === right.iteration
  );
}

function currentManagedWorkers(
  run: WorkflowRoleRun,
  orchestratorId: string,
  iteration: number,
): WorkflowOccurrence[] {
  return run.occurrences.filter(
    (item) =>
      item.parentOrchestratorRunId === orchestratorId &&
      item.iteration === iteration &&
      item.role === "worker" &&
      item.status !== "skipped",
  );
}

/** A retry is appended behind every current queued fan-out child.
 * Queue promotion preserves occurrence order, so retries cannot leapfrog it. */
function retryAdmissionStatus(
  run: WorkflowRoleRun,
  prior: WorkflowOccurrence,
): "ready" | "queued" {
  if (!prior.parentOrchestratorRunId) return "ready";
  const orchestrator = run.occurrences.find(
    (item) => item.id === prior.parentOrchestratorRunId,
  );
  if (!orchestrator) return "ready";
  const orchestratorNode = node(run.definition, orchestrator.nodeId);
  if (
    orchestratorNode.role !== "orchestrator" ||
    orchestratorNode.config.mode !== "fanout"
  )
    return "ready";
  const active = currentManagedWorkers(
    run,
    orchestrator.id,
    prior.iteration,
  ).filter(
    (item) =>
      item.id !== prior.id && ["ready", "running"].includes(item.status),
  ).length;
  const hasQueuedSibling = currentManagedWorkers(
    run,
    orchestrator.id,
    prior.iteration,
  ).some((item) => item.id !== prior.id && item.status === "queued");
  return active < orchestratorNode.config.maxConcurrency && !hasQueuedSibling
    ? "ready"
    : "queued";
}

function isCompletedFanoutAny(
  parent: WorkflowOccurrence | undefined,
  parentNode: AgentWorkflowNode | undefined,
): boolean {
  return (
    parent?.status === "completed" &&
    parentNode?.role === "orchestrator" &&
    parentNode.config.mode === "fanout" &&
    parentNode.config.completion === "any"
  );
}

/** Only a live or recoverable fan-out owner may release a dormant capacity queue. */
function shouldReconcileFanoutRetry(
  parent: WorkflowOccurrence,
  parentNode: AgentWorkflowNode | undefined,
  retryStatus: "ready" | "queued",
): boolean {
  return (
    retryStatus === "queued" &&
    ["running", "failed"].includes(parent.status) &&
    parentNode?.role === "orchestrator" &&
    parentNode.config.mode === "fanout"
  );
}

function advanceOrchestrator(
  run: WorkflowRoleRun,
  orchestratorId: string,
  childId: string,
  now: number,
): WorkflowRoleRun {
  const orchestrator = occurrenceOf(run, orchestratorId);
  // Fan-out `any` deliberately lets already-started siblings finish because the
  // runtime owns no session-cancellation primitive. Their terminal events must
  // not advance an Orchestrator that was completed by an earlier sibling.
  if (orchestrator.status !== "running") return run;
  const config = node(run.definition, orchestrator.nodeId).config as Extract<
    AgentWorkflowNode,
    { role: "orchestrator" }
  >["config"];
  const child = occurrenceOf(run, childId);
  const current = currentManagedWorkers(run, orchestratorId, child.iteration);
  if (
    child.status === "failed" &&
    !(config.mode === "fanout" && config.completion === "any")
  )
    return failWorkflowOccurrence(
      run,
      orchestratorId,
      `Managed ${child.role} failed: ${child.error ?? "unknown error"}`,
      now,
    );
  if (config.mode === "fanout") {
    const done = current.filter(
      (item) => item.role === "worker" && item.status === "completed",
    );
    const allDone = current.every((item) =>
      ["completed", "failed", "cancelled"].includes(item.status),
    );
    const allCompleted = current.every((item) => item.status === "completed");
    if (config.completion === "any" && allDone && done.length === 0)
      return failWorkflowOccurrence(
        run,
        orchestratorId,
        `No managed Worker completed successfully: ${child.error ?? "all workers stopped"}`,
        now,
      );
    if (
      (config.completion === "any" && done.length) ||
      (config.completion === "all" && allCompleted)
    ) {
      let next = patch(run, orchestratorId, {
        status: "completed",
        output: done.map((item) => String(item.output ?? "")),
        aggregation: done.map((item) => String(item.output ?? "")),
        completedAtMs: now,
        updatedAtMs: now,
      });
      next = {
        ...next,
        occurrences: next.occurrences.map((item) =>
          item.parentOrchestratorRunId === orchestratorId &&
          ["ready", "queued"].includes(item.status)
            ? { ...item, status: "skipped" as const, updatedAtMs: now }
            : item,
        ),
      };
      return route(next, orchestratorId, now);
    }
    const active = current.filter((item) =>
      ["ready", "running"].includes(item.status),
    ).length;
    if (active < config.maxConcurrency) {
      const queued = current.find(
        (item) => item.role === "worker" && item.status === "queued",
      );
      if (queued)
        return patch(run, queued.id, { status: "ready", updatedAtMs: now });
    }
    return run;
  }
  // Retries retain their skipped predecessor for history. The replacement is
  // the logical worker for this iteration, so only it can satisfy the loop.
  const workers = current;
  if (
    child.role === "worker" &&
    workers.length === config.agents.length &&
    workers.every((item) => item.status === "completed")
  ) {
    const deciderRole = node(run.definition, config.decider);
    const resolvedInputBindings = resolveInputBindings(
      run,
      config.decider,
      bindingScope(orchestratorId, child.iteration),
    );
    const decider = newOccurrence(
      creationSnapshot(deciderRole, {
        parentOccurrenceIds: uniqueIds([
          ...workers.map((item) => item.id),
          ...bindingSourceOccurrenceIds(resolvedInputBindings),
        ]),
        parentOrchestratorRunId: orchestratorId,
        context: [],
        resolvedInputBindings,
        iteration: child.iteration,
      }),
      now,
    );
    return add(
      patch(run, orchestratorId, {
        managedChildren: [...orchestrator.managedChildren, decider.id],
        aggregation: workers.map((item) => String(item.output ?? "")),
        updatedAtMs: now,
      }),
      [decider],
    );
  }
  if (child.role === "decider") {
    if (child.output === true) {
      let next = patch(run, orchestratorId, {
        status: "completed",
        output: orchestrator.aggregation,
        completedAtMs: now,
        updatedAtMs: now,
      });
      return route(next, orchestratorId, now);
    }
    if (child.iteration >= config.maxIterations)
      return failWorkflowOccurrence(
        run,
        orchestratorId,
        `Loop limit (${config.maxIterations}) reached.`,
        now,
      );
    const workersNext = config.agents.map((id) =>
      newOccurrence(
        creationSnapshot(node(run.definition, id), {
          parentOccurrenceIds: [child.id],
          parentOrchestratorRunId: orchestratorId,
          context: [
            ...orchestrator.aggregation,
            "Decider result: false",
            ...managedContext(run, orchestrator),
          ],
          iteration: child.iteration + 1,
        }),
        now,
      ),
    );
    return add(
      patch(run, orchestratorId, {
        managedChildren: [
          ...orchestrator.managedChildren,
          ...workersNext.map((item) => item.id),
        ],
        updatedAtMs: now,
      }),
      workersNext,
    );
  }
  return run;
}
function route(
  run: WorkflowRoleRun,
  sourceId: string,
  now: number,
): WorkflowRoleRun {
  const source = occurrenceOf(run, sourceId);
  const outgoing = run.definition.relationships.filter(
    (item) =>
      item.from === source.nodeId &&
      (item.when === undefined || item.when.equals === source.output),
  );
  let next = run;
  for (const relationship of outgoing) {
    if ("nodeId" in relationship.to) {
      const targetId = relationship.to.nodeId;
      // Explicit bindings turn converging relationships into a join.  Do not
      // create a partially-bound child when an earlier branch wins the race:
      // wait until every declared source has completed, then persist the exact
      // values on the one child occurrence.
      const scope = bindingScope(
        source.parentOrchestratorRunId,
        source.iteration,
        source.role === "orchestrator" ? source.id : undefined,
      );
      if (hasExplicitBindings(next, targetId)) {
        if (next.occurrences.some((item) => item.nodeId === targetId)) continue;
        if (!bindingsAreReady(next, targetId, scope)) {
          // A join may legitimately wait for a sibling which is still ready or
          // running. It must not, however, disappear when this activated
          // route selected a branch which can no longer produce one of its
          // declared inputs. Record that obligation durably rather than
          // allowing derive() to call the partial route a successful run.
          const unavailable = unavailableBindings(next, targetId, scope);
          if (unavailable.length > 0) {
            const target = node(next.definition, targetId);
            const failed = newOccurrence(
              creationSnapshot(target, {
                parentOccurrenceIds: [source.id],
                context: [],
                // An empty explicit snapshot is a durable unresolved-input
                // obligation. It is deliberately distinct from an unbound
                // node (which leaves this field undefined), so retries and
                // prompt rendering cannot inherit an incidental parent.
                resolvedInputBindings: [],
                iteration: 1,
              }),
              now,
            );
            next = add(next, [
              {
                ...failed,
                status: "failed",
                error: bound(
                  `Workflow input binding is unavailable: ${unavailable.join(", ")} cannot complete in this execution lineage. Retry or correct the selected route.`,
                  4_000,
                ),
                updatedAtMs: now,
              },
            ]);
          }
          continue;
        }
      }
      const resolvedInputBindings = resolveInputBindings(next, targetId, scope);
      next = add(next, [
        newOccurrence(
          creationSnapshot(node(next.definition, targetId), {
            parentOccurrenceIds: uniqueIds([
              source.id,
              ...bindingSourceOccurrenceIds(resolvedInputBindings),
            ]),
            context: [],
            resolvedInputBindings,
            iteration: 1,
          }),
          now,
        ),
      ]);
    } else {
      // Terminal labels are workflow business outcomes, not failure classifications.
      next = { ...next, terminalOutcome: relationship.to.end };
    }
  }
  return next;
}
function creationSnapshot(
  role: AgentWorkflowNode,
  input: Omit<WorkflowOccurrenceCreationSnapshot, "nodeId" | "role">,
): WorkflowOccurrenceCreationSnapshot {
  return {
    nodeId: role.id,
    role: role.role as AgentWorkflowRole,
    ...input,
  };
}

/** Copy every creation-time input from the replaced attempt, and nothing that
 * belongs to that attempt's execution. This is the sole retry clone boundary. */
function retryCreationSnapshot(
  run: WorkflowRoleRun,
  prior: WorkflowOccurrence,
): WorkflowOccurrenceCreationSnapshot {
  const target = node(run.definition, prior.nodeId);
  let resolvedInputBindings = prior.resolvedInputBindings;
  let parentOccurrenceIds = [...prior.parentOccurrenceIds];
  if (
    target.inputBindings !== undefined &&
    !hasCompleteBindingSnapshot(target, prior)
  ) {
    // Failed activated joins retain an empty snapshot as an obligation, not a
    // runnable partial child. A retry may only re-resolve it from this exact
    // iteration/container lineage; it can never borrow a direct parent.
    const scope = bindingScopeForOccurrence(run, prior);
    if (!bindingsAreReady(run, prior.nodeId, scope))
      throw new Error(
        "Workflow input bindings are still unresolved for this execution lineage.",
      );
    resolvedInputBindings = resolveInputBindings(run, prior.nodeId, scope);
    parentOccurrenceIds = uniqueIds([
      ...parentOccurrenceIds,
      ...bindingSourceOccurrenceIds(resolvedInputBindings),
    ]);
  }
  return {
    nodeId: prior.nodeId,
    role: prior.role,
    ...(prior.parentOrchestratorRunId
      ? { parentOrchestratorRunId: prior.parentOrchestratorRunId }
      : {}),
    parentOccurrenceIds,
    context: [...prior.context],
    ...(resolvedInputBindings !== undefined
      ? {
          resolvedInputBindings: resolvedInputBindings.map((binding) => ({
            ...binding,
          })),
        }
      : {}),
    iteration: prior.iteration,
  };
}

function hasCompleteBindingSnapshot(
  target: AgentWorkflowNode,
  occurrence: WorkflowOccurrence,
): boolean {
  if (target.inputBindings === undefined) return true;
  const resolved = occurrence.resolvedInputBindings;
  return (
    resolved !== undefined &&
    resolved.length === target.inputBindings.length &&
    resolved.every(
      (binding, index) =>
        binding.sourceNodeId === target.inputBindings![index]?.sourceNodeId &&
        binding.sourceValue === target.inputBindings![index]?.sourceValue,
    )
  );
}

function newOccurrence(
  snapshot: WorkflowOccurrenceCreationSnapshot,
  now: number,
  attempt = 1,
): WorkflowOccurrence {
  return {
    id: randomUUID(),
    nodeId: snapshot.nodeId,
    role: snapshot.role,
    ...(snapshot.parentOrchestratorRunId
      ? { parentOrchestratorRunId: snapshot.parentOrchestratorRunId }
      : {}),
    parentOccurrenceIds: [...snapshot.parentOccurrenceIds],
    context: snapshot.context.map((value) => bound(value)),
    ...(snapshot.resolvedInputBindings !== undefined
      ? {
          resolvedInputBindings: snapshot.resolvedInputBindings.map(
            (binding) => ({ ...binding, value: bound(binding.value) }),
          ),
        }
      : {}),
    iteration: snapshot.iteration,
    attempt,
    status: snapshot.role === "human" ? "waitingHuman" : "ready",
    managedChildren: [],
    aggregation: [],
    createdAtMs: now,
    updatedAtMs: now,
  };
}
function managedContext(
  run: WorkflowRoleRun,
  orchestrator: WorkflowOccurrence,
): string[] {
  const role = node(run.definition, orchestrator.nodeId);
  if (role.role !== "orchestrator") return [];
  const configured = role.config.input ? [role.config.input] : [];
  const parents = orchestrator.parentOccurrenceIds
    .map((id) => run.occurrences.find((item) => item.id === id)?.output)
    .flatMap((value) =>
      value === undefined ? [] : Array.isArray(value) ? value : [String(value)],
    );
  return [
    ...configured,
    ...(orchestrator.resolvedInputBindings?.map((binding) => binding.value) ??
      []),
    ...parents,
  ];
}

/** Resolve configured handoffs while the source occurrence output is still
 * available. The resulting immutable values are persisted on the child so a
 * retry/restart never depends on process memory or a later graph revision. */
function hasExplicitBindings(run: WorkflowRoleRun, nodeId: string): boolean {
  return node(run.definition, nodeId).inputBindings !== undefined;
}

type BindingScope = Pick<
  WorkflowOccurrence,
  "parentOrchestratorRunId" | "iteration"
> & {
  /** A fan-out successor resolves managed Workers from this exact completed container. */
  fanoutOrchestratorRunId?: string;
};
type ResolvedInputBinding = WorkflowNodeInputBinding & {
  value: string;
  sourceOccurrenceId?: string | undefined;
};

function bindingScope(
  parentOrchestratorRunId: string | undefined,
  iteration: number,
  fanoutOrchestratorRunId?: string,
): BindingScope {
  return {
    ...(parentOrchestratorRunId ? { parentOrchestratorRunId } : {}),
    ...(fanoutOrchestratorRunId ? { fanoutOrchestratorRunId } : {}),
    iteration,
  };
}

function bindingScopeForOccurrence(
  run: WorkflowRoleRun,
  occurrence: WorkflowOccurrence,
): BindingScope {
  // A routed fan-out successor has the completed container as a direct parent,
  // rather than as parentOrchestratorRunId. Retain that immutable container
  // when retrying an unresolved legacy/failed snapshot.
  const fanoutParent = occurrence.parentOccurrenceIds
    .map((id) => run.occurrences.find((item) => item.id === id))
    .find((parent) => {
      if (!parent || parent.role !== "orchestrator") return false;
      const parentNode = node(run.definition, parent.nodeId);
      return (
        parentNode.role === "orchestrator" &&
        parentNode.config.mode === "fanout"
      );
    });
  return bindingScope(
    occurrence.parentOrchestratorRunId,
    occurrence.iteration,
    fanoutParent?.id,
  );
}

function bindingCandidates(
  run: WorkflowRoleRun,
  binding: WorkflowNodeInputBinding,
  scope: BindingScope,
): WorkflowOccurrence[] {
  const sourceNode = node(run.definition, binding.sourceNodeId);
  const sourceOwner = sourceNode.managedBy
    ? node(run.definition, sourceNode.managedBy)
    : undefined;
  const fanoutSource =
    sourceOwner?.role === "orchestrator" &&
    sourceOwner.config.mode === "fanout";
  const sourceParentOrchestratorRunId = fanoutSource
    ? scope.fanoutOrchestratorRunId
    : scope.parentOrchestratorRunId;
  // A fan-out source is valid only when routing from its own completed
  // Orchestrator occurrence. This prevents a later/retried fan-out or a
  // reordered persisted occurrence array from changing a bound handoff.
  if (fanoutSource && !sourceParentOrchestratorRunId) return [];
  return run.occurrences
    .filter(
      (occurrence) =>
        occurrence.nodeId === binding.sourceNodeId &&
        occurrence.status === "completed" &&
        occurrence.output !== undefined &&
        occurrence.parentOrchestratorRunId === sourceParentOrchestratorRunId &&
        occurrence.iteration === scope.iteration,
    )
    .sort(
      // Never depend on persisted array order: recovery/import can reorder it.
      (left, right) =>
        right.attempt - left.attempt ||
        (right.completedAtMs ?? 0) - (left.completedAtMs ?? 0) ||
        right.createdAtMs - left.createdAtMs ||
        right.id.localeCompare(left.id),
    );
}

function bindingsAreReady(
  run: WorkflowRoleRun,
  nodeId: string,
  scope: BindingScope,
): boolean {
  return (node(run.definition, nodeId).inputBindings ?? []).every(
    (binding) => bindingCandidates(run, binding, scope).length > 0,
  );
}

/**
 * Only mark an activated join unavailable when every route to the missing
 * Worker has already become impossible in this execution scope. In particular,
 * a sibling that is merely ready/running (or a sequential predecessor that can
 * still route it) is not an error. This is deliberately runtime-local: old
 * immutable definition snapshots remain readable while selected conditional
 * branches become durable obligations only when they are actually activated.
 */
function unavailableBindings(
  run: WorkflowRoleRun,
  nodeId: string,
  scope: BindingScope,
): string[] {
  return (node(run.definition, nodeId).inputBindings ?? [])
    .filter(
      (binding) =>
        bindingCandidates(run, binding, scope).length === 0 &&
        !nodeCanStillOccur(run, binding.sourceNodeId, scope, new Set()),
    )
    .map((binding) => binding.sourceNodeId);
}

function nodeCanStillOccur(
  run: WorkflowRoleRun,
  nodeId: string,
  scope: BindingScope,
  visiting: Set<string>,
): boolean {
  if (visiting.has(nodeId)) return true;
  visiting.add(nodeId);
  try {
    const occurrences = run.occurrences.filter(
      (occurrence) =>
        occurrence.nodeId === nodeId &&
        occurrence.parentOrchestratorRunId === scope.parentOrchestratorRunId &&
        occurrence.iteration === scope.iteration,
    );
    // A completed source with output would have been found by
    // bindingCandidates. Any non-terminal source can still supply the join;
    // a failed source remains actionable through its explicit retry.
    if (
      occurrences.some(
        (occurrence) =>
          !["completed", "cancelled", "skipped"].includes(occurrence.status),
      )
    )
      return true;

    const incoming = run.definition.relationships.filter(
      (relationship) =>
        "nodeId" in relationship.to && relationship.to.nodeId === nodeId,
    );
    return incoming.some((relationship) =>
      relationshipCanStillRoute(run, relationship, scope, visiting),
    );
  } finally {
    visiting.delete(nodeId);
  }
}

function relationshipCanStillRoute(
  run: WorkflowRoleRun,
  relationship: AgentWorkflowDefinition["relationships"][number],
  scope: BindingScope,
  visiting: Set<string>,
): boolean {
  const sources = run.occurrences.filter(
    (occurrence) =>
      occurrence.nodeId === relationship.from &&
      occurrence.parentOrchestratorRunId === scope.parentOrchestratorRunId &&
      occurrence.iteration === scope.iteration,
  );
  if (sources.length === 0)
    return nodeCanStillOccur(run, relationship.from, scope, visiting);
  return sources.some((source) => {
    if (!["completed", "cancelled", "skipped"].includes(source.status))
      return true;
    return (
      source.status === "completed" &&
      (relationship.when === undefined ||
        relationship.when.equals === source.output)
    );
  });
}

function resolveInputBindings(
  run: WorkflowRoleRun,
  nodeId: string,
  scope: BindingScope,
): ResolvedInputBinding[] | undefined {
  const target = node(run.definition, nodeId);
  if (target.inputBindings === undefined) return undefined;
  return target.inputBindings.map((binding) => {
    const source = bindingCandidates(run, binding, scope)[0];
    if (source === undefined || source.output === undefined)
      throw new Error(
        `Workflow input binding is unavailable: ${binding.sourceNodeId} has not completed in this execution lineage.`,
      );
    const value = Array.isArray(source.output)
      ? source.output.join("\n")
      : String(source.output);
    if (!value.trim())
      throw new Error(
        `Workflow input binding is unavailable: ${binding.sourceNodeId} produced no final output.`,
      );
    return { ...binding, value: bound(value), sourceOccurrenceId: source.id };
  });
}

function bindingSourceOccurrenceIds(
  bindings: ResolvedInputBinding[] | undefined,
): string[] {
  return (
    bindings?.flatMap((binding) =>
      binding.sourceOccurrenceId ? [binding.sourceOccurrenceId] : [],
    ) ?? []
  );
}

function uniqueIds(ids: string[]): string[] {
  return [...new Set(ids)];
}
function node(
  definition: AgentWorkflowDefinition,
  id: string,
): AgentWorkflowNode {
  const result = definition.nodes.find((item) => item.id === id);
  if (!result) throw new Error(`Unknown workflow node: ${id}`);
  return result;
}
function occurrenceOf(run: WorkflowRoleRun, id: string): WorkflowOccurrence {
  const result = run.occurrences.find((item) => item.id === id);
  if (!result) throw new Error(`Unknown workflow occurrence: ${id}`);
  return result;
}
function clearRuntimeId(run: WorkflowRoleRun, id: string): WorkflowRoleRun {
  return {
    ...run,
    occurrences: run.occurrences.map((item) =>
      item.id === id ? withoutRuntimeId(item) : item,
    ),
  };
}
function withoutRuntimeId(
  occurrence: WorkflowOccurrence,
): Omit<WorkflowOccurrence, "runtimeId"> {
  const { runtimeId: _runtimeId, ...withoutRuntime } = occurrence;
  return withoutRuntime;
}
function patch(
  run: WorkflowRoleRun,
  id: string,
  changes: Partial<WorkflowOccurrence>,
): WorkflowRoleRun {
  return {
    ...run,
    occurrences: run.occurrences.map((item) =>
      item.id === id ? { ...item, ...changes } : item,
    ),
  };
}
function add(
  run: WorkflowRoleRun,
  occurrences: WorkflowOccurrence[],
): WorkflowRoleRun {
  return { ...run, occurrences: [...run.occurrences, ...occurrences] };
}
function bound(value: string, limit = 32_000): string {
  return value.length > limit ? value.slice(0, limit) : value;
}
function isNonFatalFanoutAnyFailure(
  run: WorkflowRoleRun,
  occurrence: WorkflowOccurrence,
): boolean {
  if (!occurrence.parentOrchestratorRunId) return false;
  const orchestrator = run.occurrences.find(
    (item) => item.id === occurrence.parentOrchestratorRunId,
  );
  if (
    orchestrator?.status !== "running" &&
    orchestrator?.status !== "completed"
  )
    return false;
  const role = node(run.definition, orchestrator.nodeId);
  return (
    role.role === "orchestrator" &&
    role.config.mode === "fanout" &&
    role.config.completion === "any"
  );
}
function derive(run: WorkflowRoleRun, now: number): WorkflowRoleRun {
  if (run.status === "stopped") return run;
  // A graph-directed stop is the same logical cancellation boundary as an
  // explicit Stop. Preserve the source's completed output/history, but cancel
  // every remaining executable or Human occurrence and clear process-local
  // runtime ids. Other business end labels intentionally keep their semantics.
  if (run.terminalOutcome === "stopped")
    return workflowRoleRunSchema.parse(
      stopWorkflowRoleRun(
        { ...run, status: "waiting", completedAtMs: run.completedAtMs },
        now,
      ),
    );
  const status = run.occurrences.some(
    (item) =>
      item.status === "failed" && !isNonFatalFanoutAnyFailure(run, item),
  )
    ? "needsAttention"
    : run.occurrences.some((item) => item.status === "waitingHuman")
      ? "needsAttention"
      : run.occurrences.some((item) =>
            ["ready", "queued", "running"].includes(item.status),
          )
        ? run.occurrences.some((item) => item.status === "running")
          ? "running"
          : "waiting"
        : "completed";
  return workflowRoleRunSchema.parse({
    ...run,
    status,
    updatedAtMs: now,
    ...(status === "completed"
      ? { completedAtMs: run.completedAtMs ?? now }
      : {}),
  });
}
