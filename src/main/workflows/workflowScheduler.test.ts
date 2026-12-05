import { describe, expect, it } from "vitest";
import {
  completeWorkflowOccurrence,
  createWorkflowRoleRun,
  startWorkflowOccurrence,
  type WorkflowRoleRun,
} from "./agentWorkflowRuntime.js";
import {
  createWorkflowRun,
  markWorkflowStepQueued,
  stopWorkflowRun,
} from "./workflowEngine.js";
import {
  renderWorkflowTranscript,
  workflowExecutionModelSetting,
  WorkflowOccurrenceScheduler,
  WorkflowScheduler,
  WORKFLOW_TRANSCRIPT_MAX_CHARS,
  type WorkflowCloseResult,
  type WorkflowRuntimeEventOwner,
  type WorkflowSessionSnapshot,
} from "./workflowScheduler.js";
import { WorkspaceRuntimeLifecycleConflictError } from "../workspaceRuntimeLifecycleGate.js";
import { WorkflowRuntimeOwnershipRegistry } from "../workflowRuntimeOwnership.js";
import type { AgentWorkflowDefinition } from "../../shared/agentWorkflowSchemas.js";
import type {
  WorkflowRun,
  WorkflowTemplate,
} from "../../shared/workflowSchemas.js";

describe("workflow execution model settings", () => {
  it("preserves the provider selected in the workflow builder", () => {
    expect(workflowExecutionModelSetting("anthropic/claude-sonnet-4")).toEqual({
      provider: "anthropic",
      modelId: "claude-sonnet-4",
    });
    expect(workflowExecutionModelSetting("local-model")).toEqual({
      modelId: "local-model",
    });
    expect(workflowExecutionModelSetting("inherit")).toBeUndefined();
  });
});

const template: WorkflowTemplate = {
  id: "00000000-0000-4000-8000-000000000001",
  name: "Linear",
  inputs: [],
  steps: [
    {
      id: "first",
      name: "First",
      kind: "agent",
      promptParts: [{ type: "text", text: "first prompt" }],
      inputPolicy: {
        includeWorkflowContext: false,
        includeParentFinalAnswer: false,
        includeParentSummary: false,
        includeParentTranscript: false,
      },
      startPolicy: "auto",
    },
    {
      id: "second",
      name: "Second",
      kind: "agent",
      promptParts: [
        { type: "stepOutput", stepId: "first", output: "finalAnswer" },
      ],
      inputPolicy: {
        includeWorkflowContext: false,
        includeParentFinalAnswer: false,
        includeParentSummary: false,
        includeParentTranscript: false,
      },
      startPolicy: "auto",
    },
  ],
  transitions: [
    {
      id: "always-1",
      fromStepId: "first",
      kind: "always",
      toStepId: "second",
    },
  ],
  createdAtMs: 1,
  updatedAtMs: 1,
};

const conditionTemplate: WorkflowTemplate = {
  ...template,
  id: "00000000-0000-4000-8000-000000000002",
  steps: [
    { ...template.steps[0]!, id: "source", name: "Source" },
    {
      ...template.steps[1]!,
      id: "yes",
      name: "Yes",
      promptParts: [{ type: "text", text: "yes" }],
    },
    {
      ...template.steps[1]!,
      id: "no",
      name: "No",
      promptParts: [{ type: "text", text: "no" }],
    },
  ],
  transitions: [
    {
      id: "condition-1",
      fromStepId: "source",
      kind: "condition",
      question: "Did it succeed?",
      routes: {
        yes: { kind: "step", stepId: "yes" },
        no: { kind: "step", stepId: "no" },
      },
      previewBeforeStart: false,
    },
  ],
};

function snapshot(
  runtimeId: string,
  prompt: string,
  answer?: string,
): WorkflowSessionSnapshot {
  return {
    runtimeId,
    state: {
      runtimeId,
      sessionId: `session-${runtimeId}`,
      sessionFile: `/tmp/${runtimeId}.jsonl`,
    },
    messages:
      answer === undefined
        ? []
        : [
            {
              id: `assistant-${runtimeId}`,
              role: "assistant",
              content: answer,
              createdAt: 2,
            },
          ],
  };
}

function setup(
  options: {
    capacity?: boolean;
    conditionAnswer?: string;
    delaySnapshot?: boolean;
  } = {},
) {
  const prompts: string[] = [];
  const persisted: WorkflowRun[] = [];
  const closed: string[] = [];
  const sessions = new Map<string, WorkflowSessionSnapshot>();
  let created = 0;
  let releaseSnapshot = () => undefined;
  const snapshotGate = options.delaySnapshot
    ? new Promise<void>((resolve) => {
        releaseSnapshot = resolve;
      })
    : Promise.resolve();
  const scheduler = new WorkflowScheduler({
    createSession: async () => {
      if (options.capacity && created > 0) {
        const error = new Error(
          "Maximum running session capacity (1) reached.",
        );
        error.name = "WorkerCapacityError";
        throw error;
      }
      const runtimeId = `runtime-${++created}`;
      const value = snapshot(runtimeId, "");
      sessions.set(runtimeId, value);
      return value;
    },
    prompt: async (runtimeId, text) => {
      prompts.push(text);
      const value = sessions.get(runtimeId)!;
      sessions.set(runtimeId, {
        ...value,
        messages: [
          {
            id: "a",
            role: "assistant",
            content: text.startsWith("You are a workflow condition judge.")
              ? (options.conditionAnswer ?? `answer ${runtimeId}`)
              : `answer ${runtimeId}`,
          },
        ],
      });
    },
    getSnapshot: async (runtimeId) => {
      await snapshotGate;
      return sessions.get(runtimeId)!;
    },
    closeSession: async (runtimeId) => {
      closed.push(runtimeId);
      return { shutdownConfirmed: true };
    },
    persist: async (run) => {
      persisted.push(run);
      return run;
    },
    emit: () => undefined,
    now: () => 10,
  });
  return { scheduler, prompts, persisted, closed, sessions, releaseSnapshot };
}

const lifecycleDefinition: AgentWorkflowDefinition = {
  format: "pi-deck.agent-workflow",
  schemaVersion: 2,
  id: "00000000-0000-4000-8000-000000000201",
  revision: 1,
  name: "Lifecycle queue",
  inputs: [],
  entryNodeId: "00000000-0000-4000-8000-000000000202",
  nodes: [
    {
      id: "00000000-0000-4000-8000-000000000202",
      name: "Work",
      role: "worker",
      config: { instructions: "work" },
    },
  ],
  relationships: [
    {
      id: "00000000-0000-4000-8000-000000000203",
      from: "00000000-0000-4000-8000-000000000202",
      to: { end: "completed" },
    },
  ],
};

const graphStoppedSiblingDefinition: AgentWorkflowDefinition = {
  format: "pi-deck.agent-workflow",
  schemaVersion: 2,
  id: "00000000-0000-4000-8000-000000000701",
  revision: 1,
  name: "Stopped sibling drain",
  inputs: [],
  entryNodeId: "00000000-0000-4000-8000-000000000702",
  nodes: [
    {
      id: "00000000-0000-4000-8000-000000000702",
      name: "Entry",
      role: "worker",
      config: { instructions: "entry" },
    },
    {
      id: "00000000-0000-4000-8000-000000000703",
      name: "Stop",
      role: "worker",
      config: { instructions: "stop" },
    },
    {
      id: "00000000-0000-4000-8000-000000000704",
      name: "Sibling",
      role: "worker",
      config: { instructions: "sibling" },
    },
  ],
  relationships: [
    {
      id: "00000000-0000-4000-8000-000000000705",
      from: "00000000-0000-4000-8000-000000000702",
      to: { nodeId: "00000000-0000-4000-8000-000000000703" },
    },
    {
      id: "00000000-0000-4000-8000-000000000706",
      from: "00000000-0000-4000-8000-000000000702",
      to: { nodeId: "00000000-0000-4000-8000-000000000704" },
    },
    {
      id: "00000000-0000-4000-8000-000000000707",
      from: "00000000-0000-4000-8000-000000000703",
      to: { end: "stopped" },
    },
  ],
};

const schedulerFanoutIds = {
  workflow: "00000000-0000-4800-8000-000000000801",
  fanout: "00000000-0000-4800-8000-000000000802",
  a: "00000000-0000-4800-8000-000000000803",
  b: "00000000-0000-4800-8000-000000000804",
  c: "00000000-0000-4800-8000-000000000805",
  d: "00000000-0000-4800-8000-000000000806",
  target: "00000000-0000-4800-8000-000000000807",
} as const;

function schedulerFanoutDefinition(
  workers: readonly string[],
  maxConcurrency: number,
  withSuccessor = false,
  completion: "all" | "any" = "all",
): AgentWorkflowDefinition {
  const nodes: AgentWorkflowDefinition["nodes"] = [
    {
      id: schedulerFanoutIds.fanout,
      name: "Fan out",
      role: "orchestrator",
      config: {
        mode: "fanout",
        agents: [...workers],
        maxConcurrency,
        completion,
      },
    },
    ...workers.map((id, index) => ({
      id,
      name: `Worker ${index + 1}`,
      role: "worker" as const,
      managedBy: schedulerFanoutIds.fanout,
      config: { instructions: `worker ${index + 1}` },
    })),
    ...(withSuccessor
      ? [
          {
            id: schedulerFanoutIds.target,
            name: "Successor",
            role: "worker" as const,
            config: { instructions: "successor" },
          },
        ]
      : []),
  ];
  const relationships: AgentWorkflowDefinition["relationships"] = withSuccessor
    ? [
        {
          id: "00000000-0000-4800-8000-000000000808",
          from: schedulerFanoutIds.fanout,
          to: { nodeId: schedulerFanoutIds.target },
        },
        {
          id: "00000000-0000-4800-8000-000000000809",
          from: schedulerFanoutIds.target,
          to: { end: "done" },
        },
      ]
    : [
        {
          id: "00000000-0000-4800-8000-000000000810",
          from: schedulerFanoutIds.fanout,
          to: { end: "done" },
        },
      ];
  return {
    format: "pi-deck.agent-workflow",
    schemaVersion: 2,
    id: schedulerFanoutIds.workflow,
    revision: 1,
    name: "Scheduler fan out",
    inputs: [],
    entryNodeId: schedulerFanoutIds.fanout,
    nodes,
    relationships,
  };
}

interface SchedulerFanoutFixtureOptions {
  closeSession?: (runtimeId: string) => Promise<WorkflowCloseResult>;
  getSnapshot?: (runtimeId: string) => Promise<WorkflowSessionSnapshot>;
  omitSessionFile?: (runtimeId: string) => boolean;
  onPrompt?: (runtimeId: string) => void;
}

function setupSchedulerFanoutFixture(
  definition: AgentWorkflowDefinition,
  options: SchedulerFanoutFixtureOptions = {},
) {
  const initial = createWorkflowRoleRun(definition, "workspace", {}, 1);
  let persisted: WorkflowRoleRun = initial;
  let nextRuntime = 0;
  const created: Array<{ runtimeId: string; occurrenceId: string }> = [];
  const prompted: string[] = [];
  const closed: string[] = [];
  const owners = new Map<string, WorkflowRuntimeEventOwner>();
  const releaseCounts = new Map<string, number>();
  const ownership = new WorkflowRuntimeOwnershipRegistry();
  const scheduler = new WorkflowOccurrenceScheduler({
    createSession: async (_workspaceId, request) => {
      if (request === undefined) throw new Error("Missing workflow ownership");
      const runtimeId = `runtime-${++nextRuntime}`;
      const claim = ownership.claim(runtimeId, {
        scheduler: "occurrence",
        runId: request.runId,
        itemId: request.itemId,
        itemKind: request.itemKind,
        workspaceId: "workspace",
        ...(request.ownerToken !== undefined
          ? { ownerToken: request.ownerToken }
          : {}),
      });
      created.push({ runtimeId, occurrenceId: request.itemId });
      owners.set(runtimeId, {
        runId: claim.metadata.runId,
        itemId: claim.metadata.itemId,
        itemKind: claim.metadata.itemKind,
        ...(claim.metadata.ownerToken !== undefined
          ? { ownerToken: claim.metadata.ownerToken }
          : {}),
      });
      return {
        runtimeId,
        state: {
          sessionId: `session-${runtimeId}`,
          ...(options.omitSessionFile?.(runtimeId)
            ? {}
            : { sessionFile: `/tmp/${runtimeId}.jsonl` }),
        },
        messages: [],
        workflowOwnershipClaim: {
          ...claim,
          release: () => {
            releaseCounts.set(
              runtimeId,
              (releaseCounts.get(runtimeId) ?? 0) + 1,
            );
            claim.release();
          },
        },
      };
    },
    prompt: async (runtimeId) => {
      prompted.push(runtimeId);
      options.onPrompt?.(runtimeId);
    },
    getSnapshot:
      options.getSnapshot ??
      (async (runtimeId) => ({
        runtimeId,
        state: {},
        messages: [{ role: "assistant", content: `output-${runtimeId}` }],
      })),
    closeSession: async (runtimeId) => {
      closed.push(runtimeId);
      return (
        (await options.closeSession?.(runtimeId)) ?? {
          shutdownConfirmed: true,
        }
      );
    },
    getRun: async () => structuredClone(persisted),
    persist: async (run) => {
      persisted = structuredClone(run);
      return structuredClone(persisted);
    },
    emit: () => undefined,
    now: () => 10,
  });
  return {
    initial,
    scheduler,
    created,
    prompted,
    closed,
    owners,
    releaseCounts,
    current: () => persisted,
  };
}

async function settlesBeforeTimeout(
  promise: Promise<void>,
  timeoutMs = 250,
): Promise<boolean> {
  return Promise.race([
    promise.then(() => true),
    new Promise<boolean>((resolve) =>
      setTimeout(() => resolve(false), timeoutMs),
    ),
  ]);
}

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

const stopTransitionDefinition: AgentWorkflowDefinition = {
  format: "pi-deck.agent-workflow",
  schemaVersion: 2,
  id: "00000000-0000-4000-8000-000000000301",
  revision: 1,
  name: "Stop transition",
  inputs: [],
  entryNodeId: "00000000-0000-4000-8000-000000000302",
  nodes: [
    {
      id: "00000000-0000-4000-8000-000000000302",
      name: "First",
      role: "worker",
      config: { instructions: "first" },
    },
    {
      id: "00000000-0000-4000-8000-000000000303",
      name: "Second",
      role: "worker",
      config: { instructions: "second" },
      execution: { model: "inherit", thinking: "inherit" },
    },
  ],
  relationships: [
    {
      id: "00000000-0000-4000-8000-000000000304",
      from: "00000000-0000-4000-8000-000000000302",
      to: { nodeId: "00000000-0000-4000-8000-000000000303" },
    },
    {
      id: "00000000-0000-4000-8000-000000000305",
      from: "00000000-0000-4000-8000-000000000303",
      to: { end: "completed" },
    },
  ],
};

const bindingFailureDefinition: AgentWorkflowDefinition = {
  format: "pi-deck.agent-workflow",
  schemaVersion: 2,
  id: "00000000-0000-4000-8000-000000000501",
  revision: 1,
  name: "Bound handoff",
  inputs: [],
  entryNodeId: "00000000-0000-4000-8000-000000000502",
  nodes: [
    {
      id: "00000000-0000-4000-8000-000000000502",
      name: "Source",
      role: "worker",
      config: { instructions: "source" },
    },
    {
      id: "00000000-0000-4000-8000-000000000503",
      name: "Target",
      role: "worker",
      inputBindings: [
        {
          sourceNodeId: "00000000-0000-4000-8000-000000000502",
          sourceValue: "finalOutput",
        },
      ],
      config: { instructions: "target" },
    },
  ],
  relationships: [
    {
      id: "00000000-0000-4000-8000-000000000504",
      from: "00000000-0000-4000-8000-000000000502",
      to: { nodeId: "00000000-0000-4000-8000-000000000503" },
    },
  ],
};

const impossibleJoinDefinition: AgentWorkflowDefinition = {
  format: "pi-deck.agent-workflow",
  schemaVersion: 2,
  id: "00000000-0000-4000-8000-000000000601",
  revision: 1,
  name: "Impossible explicit join",
  inputs: [],
  entryNodeId: "00000000-0000-4000-8000-000000000602",
  nodes: [
    {
      id: "00000000-0000-4000-8000-000000000602",
      name: "Branch",
      role: "decider",
      config: { question: "Use left?" },
    },
    {
      id: "00000000-0000-4000-8000-000000000603",
      name: "Left",
      role: "worker",
      config: { instructions: "left" },
    },
    {
      id: "00000000-0000-4000-8000-000000000604",
      name: "Right",
      role: "worker",
      config: { instructions: "right" },
    },
    {
      id: "00000000-0000-4000-8000-000000000605",
      name: "Join",
      role: "worker",
      inputBindings: [
        {
          sourceNodeId: "00000000-0000-4000-8000-000000000603",
          sourceValue: "finalOutput",
        },
        {
          sourceNodeId: "00000000-0000-4000-8000-000000000604",
          sourceValue: "finalOutput",
        },
      ],
      config: { instructions: "join" },
    },
  ],
  relationships: [
    {
      id: "00000000-0000-4000-8000-000000000606",
      from: "00000000-0000-4000-8000-000000000602",
      when: { equals: true },
      to: { nodeId: "00000000-0000-4000-8000-000000000603" },
    },
    {
      id: "00000000-0000-4000-8000-000000000607",
      from: "00000000-0000-4000-8000-000000000602",
      when: { equals: false },
      to: { nodeId: "00000000-0000-4000-8000-000000000604" },
    },
    {
      id: "00000000-0000-4000-8000-000000000608",
      from: "00000000-0000-4000-8000-000000000603",
      to: { nodeId: "00000000-0000-4000-8000-000000000605" },
    },
    {
      id: "00000000-0000-4000-8000-000000000609",
      from: "00000000-0000-4000-8000-000000000604",
      to: { nodeId: "00000000-0000-4000-8000-000000000605" },
    },
  ],
};

const malformedDecisionDefinition: AgentWorkflowDefinition = {
  format: "pi-deck.agent-workflow",
  schemaVersion: 2,
  id: "00000000-0000-4000-8000-000000000511",
  revision: 1,
  name: "Strict decision",
  inputs: [],
  entryNodeId: "00000000-0000-4000-8000-000000000512",
  nodes: [
    {
      id: "00000000-0000-4000-8000-000000000512",
      name: "Decide",
      role: "decider",
      config: { question: "Proceed?" },
    },
  ],
  relationships: [
    {
      id: "00000000-0000-4000-8000-000000000513",
      from: "00000000-0000-4000-8000-000000000512",
      when: { equals: true },
      to: { end: "yes" },
    },
    {
      id: "00000000-0000-4000-8000-000000000514",
      from: "00000000-0000-4000-8000-000000000512",
      when: { equals: false },
      to: { end: "no" },
    },
  ],
};

function setupOccurrenceLifecycle() {
  let available = true;
  let created = 0;
  let persisted: WorkflowRoleRun | undefined;
  let wake: (() => void) | undefined;
  let unsubscribed = 0;
  const prompts: string[] = [];
  const scheduler = new WorkflowOccurrenceScheduler({
    createSession: async () => {
      created += 1;
      if (created === 1) throw new WorkspaceRuntimeLifecycleConflictError();
      return {
        runtimeId: `runtime-${created}`,
        state: {
          sessionId: `session-${created}`,
          sessionFile: `/tmp/runtime-${created}.jsonl`,
        },
        messages: [],
      };
    },
    prompt: async (_runtimeId, text) => {
      prompts.push(text);
    },
    getSnapshot: async (runtimeId) => ({
      runtimeId,
      state: {},
      messages: [{ role: "assistant", content: "answer" }],
    }),
    closeSession: async () => ({ shutdownConfirmed: true }),
    persist: async (run) => {
      persisted = run;
      return run;
    },
    emit: () => undefined,
    now: () => 10,
    onWorkspaceRuntimeLifecycleAvailable: (_workspaceId, listener) => {
      wake = listener;
      return () => {
        unsubscribed += 1;
      };
    },
    isWorkspaceAvailable: async () => available,
  });
  return {
    scheduler,
    run: createWorkflowRoleRun(lifecycleDefinition, "workspace", {}, 1),
    setAvailable(value: boolean) {
      available = value;
    },
    get created() {
      return created;
    },
    get persisted() {
      return persisted;
    },
    get wake() {
      return wake;
    },
    prompts,
    get unsubscribed() {
      return unsubscribed;
    },
  };
}

describe("WorkflowScheduler", () => {
  it("keeps a step queued when workspace lifecycle ownership is busy", async () => {
    const persisted: WorkflowRun[] = [];
    const scheduler = new WorkflowScheduler({
      createSession: async () => {
        throw new WorkspaceRuntimeLifecycleConflictError();
      },
      prompt: async () => undefined,
      getSnapshot: async () => snapshot("unused", ""),
      closeSession: async () => ({ shutdownConfirmed: true }),
      persist: async (run) => {
        persisted.push(run);
        return run;
      },
      emit: () => undefined,
      now: () => 10,
    });
    const run = createWorkflowRun({
      template,
      workspaceId: "workspace",
      inputs: {},
      now: 1,
    });

    const result = await scheduler.schedule(run);

    expect(result.stepRuns[0]?.status).toBe("queued");
    expect(result.status).not.toBe("needsAttention");
    expect(persisted.at(-1)?.stepRuns[0]?.status).toBe("queued");
  });

  it("executes one linear step, captures output, and starts the always-after step", async () => {
    const fixture = setup();
    const run = createWorkflowRun({
      template,
      workspaceId: "workspace",
      inputs: {},
      now: 1,
    });
    await fixture.scheduler.schedule(run);
    await fixture.scheduler.handleRuntimeEvent({
      type: "agent_settled",
      runtimeId: "runtime-1",
      status: "completed",
    });

    expect(fixture.prompts).toEqual(["first prompt", "answer runtime-1"]);
    expect(fixture.persisted.at(-1)?.stepRuns).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          templateStepId: "first",
          status: "completed",
          finalAnswer: "answer runtime-1",
        }),
        expect.objectContaining({
          templateStepId: "second",
          status: "running",
          runtimeId: "runtime-2",
        }),
      ]),
    );
  });

  it("keeps workflow ownership through terminal snapshot persistence and internal close", async () => {
    let releases = 0;
    const phases: string[] = [];
    const persisted: WorkflowRun[] = [];
    const closed: string[] = [];
    let created = 0;
    const scheduler = new WorkflowScheduler({
      createSession: async (_workspaceId, ownership) => {
        expect(ownership).toMatchObject({
          scheduler: "legacy",
          itemKind: "step",
        });
        const runtimeId = `runtime-${++created}`;
        return {
          ...snapshot(runtimeId, ""),
          workflowOwnershipClaim: {
            runtimeId,
            metadata: {
              scheduler: "legacy",
              runId: ownership!.runId,
              itemId: ownership!.itemId,
              itemKind: ownership!.itemKind,
              workspaceId: "workspace",
            },
            markPhase: (phase) => {
              phases.push(`${runtimeId}:${phase}`);
            },
            updateSessionFile: () => undefined,
            release: () => {
              releases += 1;
            },
          },
        };
      },
      prompt: async () => undefined,
      getSnapshot: async (runtimeId) => {
        expect(releases).toBe(0);
        return {
          ...snapshot(runtimeId, ""),
          messages: [{ role: "assistant", content: "done" }],
        };
      },
      closeSession: async (runtimeId) => {
        expect(releases).toBe(0);
        closed.push(runtimeId);
        return { shutdownConfirmed: true };
      },
      persist: async (run) => {
        persisted.push(run);
        return run;
      },
      emit: () => undefined,
      now: () => 10,
    });
    const run = createWorkflowRun({
      template,
      workspaceId: "workspace",
      inputs: {},
      now: 1,
    });

    await scheduler.schedule(run);
    await scheduler.handleRuntimeEvent({
      type: "agent_settled",
      runtimeId: "runtime-1",
      status: "completed",
    });

    expect(persisted.at(-1)?.stepRuns).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          templateStepId: "first",
          status: "completed",
          finalAnswer: "done",
        }),
        expect.objectContaining({
          templateStepId: "second",
          status: "running",
          runtimeId: "runtime-2",
        }),
      ]),
    );
    expect(closed).toEqual(["runtime-1"]);
    expect(releases).toBe(1);
    expect(phases).toEqual(["runtime-1:terminal", "runtime-1:closing"]);
  });

  it("shutdown fails active legacy workflow work, closes internally, and releases once", async () => {
    let releases = 0;
    const phases: string[] = [];
    const persisted: WorkflowRun[] = [];
    const closed: string[] = [];
    const scheduler = new WorkflowScheduler({
      createSession: async (_workspaceId, ownership) => ({
        ...snapshot("runtime-shutdown", ""),
        workflowOwnershipClaim: {
          runtimeId: "runtime-shutdown",
          metadata: {
            scheduler: "legacy",
            runId: ownership!.runId,
            itemId: ownership!.itemId,
            itemKind: ownership!.itemKind,
            workspaceId: "workspace",
          },
          markPhase: (phase) => {
            phases.push(phase);
          },
          updateSessionFile: () => undefined,
          release: () => {
            releases += 1;
          },
        },
      }),
      prompt: async () => undefined,
      getSnapshot: async () => snapshot("runtime-shutdown", ""),
      closeSession: async (runtimeId) => {
        closed.push(runtimeId);
        return {
          shutdownConfirmed: false,
          error: new Error("adapter close failed"),
        };
      },
      persist: async (run) => {
        persisted.push(run);
        return run;
      },
      emit: () => undefined,
      now: () => 10,
    });
    const run = createWorkflowRun({
      template,
      workspaceId: "workspace",
      inputs: {},
      now: 1,
    });

    await scheduler.schedule(run);
    await scheduler.shutdown("appQuit");

    expect(persisted.at(-1)?.stepRuns[0]).toMatchObject({
      status: "failed",
      error: "Pi Deck shut down before the workflow step completed.",
    });
    expect(closed).toEqual(["runtime-shutdown"]);
    // Close rejection does not prove the child is gone.
    expect(releases).toBe(0);
    expect(phases).toEqual(["closing"]);
    await scheduler.handleRuntimeEvent({
      type: "worker_exit",
      runtimeId: "runtime-shutdown",
    });
    expect(releases).toBe(1);
  });

  it("persists a bounded transcript from the completed Pi snapshot", async () => {
    const fixture = setup();
    const run = createWorkflowRun({
      template,
      workspaceId: "workspace",
      inputs: {},
      now: 1,
    });
    await fixture.scheduler.schedule(run);
    fixture.sessions.set("runtime-1", {
      ...fixture.sessions.get("runtime-1")!,
      messages: [
        { role: "user", content: "first prompt" },
        { role: "assistant", content: "answer runtime-1" },
      ],
    });

    await fixture.scheduler.handleRuntimeEvent({
      type: "agent_settled",
      runtimeId: "runtime-1",
      status: "completed",
    });

    expect(fixture.persisted.at(-1)?.stepRuns).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          templateStepId: "first",
          transcript: "user: first prompt\nassistant: answer runtime-1",
        }),
      ]),
    );
  });

  it("bounds transcript handoffs and omits snapshots without text", () => {
    const transcript = renderWorkflowTranscript(
      Array.from({ length: 250 }, (_, index) => ({
        role: "assistant",
        content: `${index}:${"x".repeat(300)}`,
      })),
    );
    expect(transcript).toBeDefined();
    expect(transcript!.length).toBeLessThanOrEqual(
      WORKFLOW_TRANSCRIPT_MAX_CHARS,
    );
    expect(transcript).toContain("249:");
    expect(
      renderWorkflowTranscript([
        { role: "assistant", content: [{ type: "toolCall" }] },
      ]),
    ).toBeUndefined();
  });

  it("blocks unavailable referenced outputs before prompting Pi", async () => {
    const fixture = setup();
    const blockedTemplate: WorkflowTemplate = {
      ...template,
      steps: [
        {
          ...template.steps[0]!,
          inputPolicy: {
            ...template.steps[0]!.inputPolicy,
            includeParentFinalAnswer: true,
          },
        },
        template.steps[1]!,
      ],
    };
    const run = createWorkflowRun({
      template: blockedTemplate,
      workspaceId: "workspace",
      inputs: {},
      now: 1,
    });
    await fixture.scheduler.schedule(run);
    expect(fixture.prompts).toEqual([]);
    expect(fixture.persisted.at(-1)?.status).toBe("needsAttention");
    expect(fixture.persisted.at(-1)?.stepRuns[0]?.status).toBe("failed");
  });

  it("rejects an optional input referenced by a prompt before scheduling", () => {
    const fixture = setup();
    const optionalInputTemplate: WorkflowTemplate = {
      ...template,
      inputs: [
        { id: "context", label: "Context", type: "text", required: false },
      ],
      steps: [
        {
          ...template.steps[0]!,
          promptParts: [{ type: "workflowInput", inputId: "context" }],
        },
        template.steps[1]!,
      ],
    };

    expect(() =>
      createWorkflowRun({
        template: optionalInputTemplate,
        workspaceId: "workspace",
        inputs: {},
        now: 1,
      }),
    ).toThrow(/required.*context/i);
    expect(fixture.prompts).toEqual([]);
    expect(fixture.persisted).toEqual([]);
  });

  it("ignores a stale completion after the run is stopped", async () => {
    const fixture = setup();
    const run = createWorkflowRun({
      template,
      workspaceId: "workspace",
      inputs: {},
      now: 1,
    });
    await fixture.scheduler.schedule(run);
    const stopped = {
      ...run,
      status: "stopped" as const,
      updatedAtMs: 20,
    };

    await Promise.all([
      fixture.scheduler.update(stopped),
      fixture.scheduler.handleRuntimeEvent({
        type: "agent_settled",
        runtimeId: "runtime-1",
        status: "completed",
      }),
    ]);

    expect(fixture.prompts).toEqual(["first prompt"]);
    expect(fixture.persisted.at(-1)?.stepRuns[0]?.status).toBe("running");
    expect(fixture.persisted.at(-1)?.stepRuns[0]?.finalAnswer).toBeUndefined();
    expect(fixture.closed).toEqual(["runtime-1"]);
  });

  it.todo(
    "does not send a prompt when rendering exposes an unavailable upstream output",
  );

  it("reschedules a queued step when a workspace is restored", async () => {
    const fixture = setup();
    const run = createWorkflowRun({
      template,
      workspaceId: "workspace",
      inputs: {},
      now: 1,
    });
    const queued = markWorkflowStepQueued(run, run.stepRuns[0]!.id, 2);

    await fixture.scheduler.schedule(queued);

    expect(fixture.prompts).toEqual(["first prompt"]);
    expect(fixture.persisted.at(-1)?.stepRuns[0]).toMatchObject({
      templateStepId: "first",
      status: "running",
    });
  });

  it("persists a queued step when worker capacity is unavailable", async () => {
    const fixture = setup({ capacity: true });
    const run = createWorkflowRun({
      template,
      workspaceId: "workspace",
      inputs: {},
      now: 1,
    });
    await fixture.scheduler.schedule(run);
    await fixture.scheduler.handleRuntimeEvent({
      type: "agent_settled",
      runtimeId: "runtime-1",
      status: "completed",
    });
    const queued = fixture.persisted.find((item) =>
      item.stepRuns.some((step) => step.status === "queued"),
    );
    expect(
      queued?.stepRuns.find((step) => step.templateStepId === "second")?.status,
    ).toBe("queued");
    expect(fixture.scheduler.queuedWorkCount).toBe(1);
  });

  it("does not let a delayed completion overwrite a concurrent stop", async () => {
    const fixture = setup({ delaySnapshot: true });
    const run = createWorkflowRun({
      template,
      workspaceId: "workspace",
      inputs: {},
      now: 1,
    });
    await fixture.scheduler.schedule(run);
    const completion = fixture.scheduler.handleRuntimeEvent({
      type: "agent_settled",
      runtimeId: "runtime-1",
      status: "completed",
    });
    await Promise.resolve();
    const stopped = stopWorkflowRun(run, 20);
    await fixture.scheduler.update(stopped);
    fixture.releaseSnapshot();
    await completion;
    expect(fixture.persisted.some((item) => item.status === "completed")).toBe(
      false,
    );
    expect(fixture.persisted.some((item) => item.status === "stopped")).toBe(
      false,
    );
  });

  it("judges a condition with strict JSON and starts only the selected branch", async () => {
    const fixture = setup({
      conditionAnswer:
        '{"decision":"yes","rationale":"The result confirms success."}',
    });
    const run = createWorkflowRun({
      template: conditionTemplate,
      workspaceId: "workspace",
      inputs: {},
      now: 1,
    });
    await fixture.scheduler.schedule(run);
    await fixture.scheduler.handleRuntimeEvent({
      type: "agent_settled",
      runtimeId: "runtime-1",
      status: "completed",
    });
    await fixture.scheduler.handleRuntimeEvent({
      type: "agent_settled",
      runtimeId: "runtime-2",
      status: "completed",
    });
    const latest = fixture.persisted.at(-1)!;
    expect(latest.transitionRuns[0]).toMatchObject({
      decision: "yes",
      rationale: "The result confirms success.",
    });
    expect(
      latest.stepRuns.find((step) => step.templateStepId === "yes")?.status,
    ).toBe("running");
    expect(
      latest.stepRuns.find((step) => step.templateStepId === "no")?.status,
    ).toBe("skipped");
  });

  it("turns malformed condition output into attention without selecting a branch", async () => {
    const fixture = setup({ conditionAnswer: "yes, definitely" });
    const run = createWorkflowRun({
      template: conditionTemplate,
      workspaceId: "workspace",
      inputs: {},
      now: 1,
    });
    await fixture.scheduler.schedule(run);
    await fixture.scheduler.handleRuntimeEvent({
      type: "agent_settled",
      runtimeId: "runtime-1",
      status: "completed",
    });
    await fixture.scheduler.handleRuntimeEvent({
      type: "agent_settled",
      runtimeId: "runtime-2",
      status: "completed",
    });
    const latest = fixture.persisted.at(-1)!;
    expect(latest.status).toBe("needsAttention");
    expect(latest.transitionRuns[0]?.status).toBe("failed");
    expect(
      latest.stepRuns.find((step) => step.templateStepId === "yes")?.status,
    ).toBe("waiting");
  });
});

describe("WorkflowScheduler authoritative settlement", () => {
  it("ignores a non-retry agent_end until agent_settled snapshots the final answer", async () => {
    const fixture = setup();
    const run = createWorkflowRun({
      template,
      workspaceId: "workspace",
      inputs: {},
      now: 1,
    });
    await fixture.scheduler.schedule(run);
    fixture.sessions.set("runtime-1", {
      ...fixture.sessions.get("runtime-1")!,
      messages: [{ role: "assistant", content: "INTERMEDIATE ANSWER" }],
    });
    await fixture.scheduler.handleRuntimeEvent({
      type: "agent_end",
      runtimeId: "runtime-1",
      willRetry: false,
      status: "error",
      error: "intermediate overflow recovery",
    });
    expect(fixture.closed).toEqual([]);
    expect(fixture.prompts).toEqual(["first prompt"]);
    fixture.sessions.set("runtime-1", {
      ...fixture.sessions.get("runtime-1")!,
      messages: [{ role: "assistant", content: "FINAL SETTLED ANSWER" }],
    });
    await fixture.scheduler.handleRuntimeEvent({
      type: "agent_settled",
      runtimeId: "runtime-1",
    });
    expect(fixture.closed).toEqual(["runtime-1"]);
    expect(fixture.prompts).toEqual(["first prompt", "FINAL SETTLED ANSWER"]);
    expect(
      fixture.persisted.some((item) =>
        item.stepRuns.some(
          (step) => step.finalAnswer === "INTERMEDIATE ANSWER",
        ),
      ),
    ).toBe(false);
    expect(fixture.persisted.at(-1)?.stepRuns[0]?.finalAnswer).toBe(
      "FINAL SETTLED ANSWER",
    );
  });
});

describe("WorkflowOccurrenceScheduler Stop during automatic launch", () => {
  it("closes a known continuation during configuration and does not prompt it", async () => {
    let persisted = createWorkflowRoleRun(
      stopTransitionDefinition,
      "workspace",
      {},
      1,
    );
    let created = 0;
    const prompts: Array<{ runtimeId: string; text: string }> = [];
    const closed: string[] = [];
    const secondConfiguration = deferred();
    const releaseSecondConfiguration = deferred();
    const secondClosed = deferred();
    const releaseSecondClose = deferred();
    const ownership = new WorkflowRuntimeOwnershipRegistry();
    let secondReleases = 0;
    const scheduler = new WorkflowOccurrenceScheduler({
      createSession: async (_workspaceId, request) => {
        const runtimeId = `runtime-${++created}`;
        const claim = ownership.claim(runtimeId, {
          scheduler: "occurrence",
          runId: request!.runId,
          itemId: request!.itemId,
          itemKind: request!.itemKind,
          workspaceId: "workspace",
        });
        return {
          runtimeId,
          state: {
            sessionId: `session-${created}`,
            sessionFile: `/tmp/${runtimeId}.jsonl`,
          },
          messages: [],
          workflowOwnershipClaim:
            runtimeId === "runtime-2"
              ? {
                  ...claim,
                  release: () => {
                    secondReleases += 1;
                    claim.release();
                  },
                }
              : claim,
        };
      },
      configureSession: async (runtimeId) => {
        if (runtimeId === "runtime-2") {
          secondConfiguration.resolve();
          await releaseSecondConfiguration.promise;
        }
      },
      prompt: async (runtimeId, text) => {
        prompts.push({ runtimeId, text });
      },
      getSnapshot: async (runtimeId) => ({
        runtimeId,
        state: {},
        messages: [{ role: "assistant", content: `answer from ${runtimeId}` }],
      }),
      closeSession: async (runtimeId) => {
        closed.push(runtimeId);
        if (runtimeId === "runtime-2") {
          expect(ownership.isOwned(runtimeId)).toBe(true);
          secondClosed.resolve();
          await releaseSecondClose.promise;
        }
        return { shutdownConfirmed: true };
      },
      getRun: async () => structuredClone(persisted),
      persist: async (run) => {
        expect(run.revision).toBe(persisted.revision);
        persisted = { ...run, revision: persisted.revision + 1 };
        return structuredClone(persisted);
      },
      emit: () => undefined,
      now: () => 10,
    });

    await scheduler.schedule(persisted);
    const advance = scheduler.handleRuntimeEvent({
      type: "agent_settled",
      runtimeId: "runtime-1",
      status: "completed",
    });
    await secondConfiguration.promise;
    const stop = scheduler.stop(persisted.id, persisted.revision);

    await secondClosed.promise;
    expect(prompts.map((item) => item.runtimeId)).toEqual(["runtime-1"]);
    expect(ownership.get("runtime-2")?.phase).toBe("closing");
    expect(ownership.isOwned("runtime-2")).toBe(true);
    expect(secondReleases).toBe(0);

    releaseSecondConfiguration.resolve();
    releaseSecondClose.resolve();
    await Promise.all([advance, stop]);

    expect(prompts.map((item) => item.runtimeId)).toEqual(["runtime-1"]);
    expect(closed).toEqual(["runtime-1", "runtime-2"]);
    expect(ownership.isOwned("runtime-2")).toBe(false);
    expect(secondReleases).toBe(1);
    expect(persisted).toMatchObject({ status: "stopped" });
    expect(persisted.occurrences).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          status: "completed",
          output: "answer from runtime-1",
        }),
        expect.objectContaining({ status: "cancelled" }),
      ]),
    );
  });

  it("retires a session that finishes creation after Stop without prompting it", async () => {
    let persisted = createWorkflowRoleRun(
      stopTransitionDefinition,
      "workspace",
      {},
      1,
    );
    let created = 0;
    const prompts: string[] = [];
    const closed: string[] = [];
    const secondCreation = deferred();
    const releaseSecondCreation = deferred();
    const secondCloseStarted = deferred();
    const releaseSecondClose = deferred();
    const ownership = new WorkflowRuntimeOwnershipRegistry();
    let secondReleases = 0;
    const scheduler = new WorkflowOccurrenceScheduler({
      createSession: async (_workspaceId, request) => {
        const runtimeId = `runtime-${++created}`;
        if (runtimeId === "runtime-2") {
          secondCreation.resolve();
          await releaseSecondCreation.promise;
        }
        const claim = ownership.claim(runtimeId, {
          scheduler: "occurrence",
          runId: request!.runId,
          itemId: request!.itemId,
          itemKind: request!.itemKind,
          workspaceId: "workspace",
        });
        return {
          runtimeId,
          state: {
            sessionId: `session-${created}`,
            sessionFile: `/tmp/${runtimeId}.jsonl`,
          },
          messages: [],
          workflowOwnershipClaim:
            runtimeId === "runtime-2"
              ? {
                  ...claim,
                  release: () => {
                    secondReleases += 1;
                    claim.release();
                  },
                }
              : claim,
        };
      },
      configureSession: async () => undefined,
      prompt: async (runtimeId) => {
        prompts.push(runtimeId);
      },
      getSnapshot: async (runtimeId) => ({
        runtimeId,
        state: {},
        messages: [{ role: "assistant", content: `answer from ${runtimeId}` }],
      }),
      closeSession: async (runtimeId) => {
        closed.push(runtimeId);
        if (runtimeId === "runtime-2") {
          expect(ownership.isOwned(runtimeId)).toBe(true);
          secondCloseStarted.resolve();
          await releaseSecondClose.promise;
        }
        return { shutdownConfirmed: true };
      },
      getRun: async () => structuredClone(persisted),
      persist: async (run) => {
        expect(run.revision).toBe(persisted.revision);
        persisted = { ...run, revision: persisted.revision + 1 };
        return structuredClone(persisted);
      },
      emit: () => undefined,
      now: () => 10,
    });

    await scheduler.schedule(persisted);
    const advance = scheduler.handleRuntimeEvent({
      type: "agent_settled",
      runtimeId: "runtime-1",
      status: "completed",
    });
    await secondCreation.promise;
    const stop = scheduler.stop(persisted.id, persisted.revision);
    releaseSecondCreation.resolve();
    await secondCloseStarted.promise;

    expect(ownership.get("runtime-2")?.phase).toBe("closing");
    expect(ownership.isOwned("runtime-2")).toBe(true);
    expect(secondReleases).toBe(0);

    releaseSecondClose.resolve();
    await Promise.all([advance, stop]);

    expect(prompts).toEqual(["runtime-1"]);
    expect(closed).toEqual(["runtime-1", "runtime-2"]);
    expect(ownership.isOwned("runtime-2")).toBe(false);
    expect(secondReleases).toBe(1);
    expect(persisted).toMatchObject({ status: "stopped" });
    expect(persisted.occurrences).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          status: "completed",
          output: "answer from runtime-1",
        }),
        expect.objectContaining({ status: "cancelled" }),
      ]),
    );
  });

  it("keeps already submitted prompt work cancellable without treating close as a launch failure", async () => {
    let persisted = createWorkflowRoleRun(
      lifecycleDefinition,
      "workspace",
      {},
      1,
    );
    let created = 0;
    const prompts: string[] = [];
    const closed: string[] = [];
    const promptEntered = deferred();
    const releasePrompt = deferred();
    const runtimeClosed = deferred();
    const scheduler = new WorkflowOccurrenceScheduler({
      createSession: async () => {
        const runtimeId = `runtime-${++created}`;
        return {
          runtimeId,
          state: {
            sessionId: `session-${created}`,
            sessionFile: `/tmp/${runtimeId}.jsonl`,
          },
          messages: [],
        };
      },
      prompt: async (runtimeId) => {
        prompts.push(runtimeId);
        promptEntered.resolve();
        await releasePrompt.promise;
      },
      getSnapshot: async (runtimeId) => ({
        runtimeId,
        state: {},
        messages: [{ role: "assistant", content: "late answer" }],
      }),
      closeSession: async (runtimeId) => {
        closed.push(runtimeId);
        runtimeClosed.resolve();
        return { shutdownConfirmed: true };
      },
      getRun: async () => structuredClone(persisted),
      persist: async (run) => {
        expect(run.revision).toBe(persisted.revision);
        persisted = { ...run, revision: persisted.revision + 1 };
        return structuredClone(persisted);
      },
      emit: () => undefined,
      now: () => 10,
    });

    const scheduled = scheduler.schedule(persisted);
    await promptEntered.promise;
    const stop = scheduler.stop(persisted.id, persisted.revision);

    const stopped = await stop;
    expect(stopped.status).toBe("stopped");
    expect(persisted.status).toBe("stopped");
    await runtimeClosed.promise;
    expect(prompts).toEqual(["runtime-1"]);

    releasePrompt.resolve();
    await scheduled;

    expect(closed).toEqual(["runtime-1"]);
    expect(persisted).toMatchObject({ status: "stopped" });
    expect(persisted.occurrences[0]).toMatchObject({ status: "cancelled" });
  });
});

describe("WorkflowOccurrenceScheduler retry after Stop", () => {
  it("resumes a stopped retry, launches its replacement, and completes it", async () => {
    let persisted = createWorkflowRoleRun(
      lifecycleDefinition,
      "workspace",
      {},
      1,
    );
    let created = 0;
    const closed: string[] = [];
    const scheduler = new WorkflowOccurrenceScheduler({
      createSession: async () => {
        const runtimeId = `runtime-${++created}`;
        return {
          runtimeId,
          state: {
            sessionId: `session-${created}`,
            sessionFile: `/tmp/${runtimeId}.jsonl`,
          },
          messages: [],
        };
      },
      prompt: async () => undefined,
      getSnapshot: async (runtimeId) => ({
        runtimeId,
        state: {},
        messages: [{ role: "assistant", content: "replacement complete" }],
      }),
      closeSession: async (runtimeId) => {
        closed.push(runtimeId);
        return { shutdownConfirmed: true };
      },
      getRun: async () => structuredClone(persisted),
      persist: async (run) => {
        expect(run.revision).toBe(persisted.revision);
        persisted = { ...run, revision: persisted.revision + 1 };
        return persisted;
      },
      emit: () => undefined,
      now: () => 10,
    });

    const running = await scheduler.schedule(persisted);
    const original = running.occurrences[0]!;
    const stopped = await scheduler.stop(running.id, running.revision);
    expect(stopped).toMatchObject({ status: "stopped" });
    expect(stopped.occurrences).not.toContainEqual(
      expect.objectContaining({ status: "ready" }),
    );

    const resumed = await scheduler.retry(
      running.id,
      original.id,
      stopped.revision,
    );
    const replacement = resumed.occurrences.find((item) => item.attempt === 2)!;
    expect(resumed).toMatchObject({ status: "running" });
    expect(replacement).toMatchObject({
      status: "running",
      runtimeId: "runtime-2",
    });
    expect(closed).toEqual(["runtime-1"]);

    await scheduler.handleRuntimeEvent({
      type: "agent_settled",
      runtimeId: "runtime-2",
      status: "completed",
    });
    expect(persisted).toMatchObject({ status: "completed" });
    expect(persisted.occurrences).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: original.id, status: "skipped" }),
        expect.objectContaining({
          id: replacement.id,
          status: "completed",
          output: "replacement complete",
        }),
      ]),
    );
  });

  it("rejects a retry queued behind Stop's durable revision", async () => {
    let persisted = createWorkflowRoleRun(
      lifecycleDefinition,
      "workspace",
      {},
      1,
    );
    let created = 0;
    const closed: string[] = [];
    let releaseClose!: () => void;
    const closeGate = new Promise<void>((resolve) => {
      releaseClose = resolve;
    });
    let closing!: () => void;
    const closingStarted = new Promise<void>((resolve) => {
      closing = resolve;
    });
    const scheduler = new WorkflowOccurrenceScheduler({
      createSession: async () => {
        const runtimeId = `runtime-${++created}`;
        return {
          runtimeId,
          state: {
            sessionId: runtimeId,
            sessionFile: `/tmp/${runtimeId}.jsonl`,
          },
          messages: [],
        };
      },
      prompt: async () => undefined,
      getSnapshot: async () => ({
        runtimeId: "unused",
        state: {},
        messages: [],
      }),
      closeSession: async (runtimeId) => {
        closed.push(runtimeId);
        closing();
        await closeGate;
        return { shutdownConfirmed: true };
      },
      getRun: async () => structuredClone(persisted),
      persist: async (run) => {
        expect(run.revision).toBe(persisted.revision);
        persisted = { ...run, revision: persisted.revision + 1 };
        return persisted;
      },
      emit: () => undefined,
      now: () => 10,
    });

    const running = await scheduler.schedule(persisted);
    const original = running.occurrences[0]!;
    const stop = scheduler.stop(running.id, running.revision);
    await closingStarted;
    // This request observed the pre-stop revision but cannot enter the
    // serialized transition until Stop has committed.
    const staleRetry = scheduler.retry(
      running.id,
      original.id,
      running.revision,
    );
    releaseClose();
    const stopped = await stop;
    await expect(staleRetry).rejects.toThrow(
      `Workflow run changed before retry: expected revision ${running.revision}, found ${stopped.revision}.`,
    );

    // The serialized CAS rejects before retry creates or owns any replacement
    // session; Stop's original worker is the only session close.
    expect(created).toBe(1);
    expect(closed).toEqual(["runtime-1"]);
    expect(persisted).toMatchObject({ status: "stopped" });
    expect(persisted.occurrences).toEqual([
      expect.objectContaining({
        id: original.id,
        status: "cancelled",
        attempt: 1,
      }),
    ]);
    expect(persisted.occurrences).not.toContainEqual(
      expect.objectContaining({ status: "ready" }),
    );
  });
});

const humanAnswerDefinition: AgentWorkflowDefinition = {
  format: "pi-deck.agent-workflow",
  schemaVersion: 2,
  id: "00000000-0000-4000-8000-000000000401",
  revision: 1,
  name: "Human answer race",
  inputs: [],
  entryNodeId: "00000000-0000-4000-8000-000000000402",
  nodes: [
    {
      id: "00000000-0000-4000-8000-000000000402",
      name: "Confirm",
      role: "human",
      config: { interaction: "approval", prompt: "Continue?" },
    },
  ],
  relationships: [
    {
      id: "00000000-0000-4000-8000-000000000403",
      from: "00000000-0000-4000-8000-000000000402",
      when: { equals: true },
      to: { end: "approved" },
    },
    {
      id: "00000000-0000-4000-8000-000000000404",
      from: "00000000-0000-4000-8000-000000000402",
      when: { equals: false },
      to: { end: "rejected" },
    },
  ],
};

function setupHumanAnswerRace(
  options: {
    beforePersist?: () => Promise<void> | void;
  } = {},
) {
  let persisted = createWorkflowRoleRun(
    humanAnswerDefinition,
    "workspace",
    {},
    1,
  );
  const initial = structuredClone(persisted);
  const saves: WorkflowRoleRun[] = [];
  const scheduler = new WorkflowOccurrenceScheduler({
    createSession: async () => {
      throw new Error("Human answers route directly to an end state.");
    },
    prompt: async () => undefined,
    getSnapshot: async () => ({ runtimeId: "unused", state: {}, messages: [] }),
    closeSession: async () => ({ shutdownConfirmed: true }),
    getRun: async () => structuredClone(persisted),
    persist: async (run) => {
      await options.beforePersist?.();
      expect(run.revision).toBe(persisted.revision);
      saves.push(structuredClone(run));
      persisted = { ...run, revision: persisted.revision + 1 };
      return structuredClone(persisted);
    },
    emit: () => undefined,
    now: () => 10,
  });
  return { scheduler, initial, saves, current: () => persisted };
}

describe("WorkflowOccurrenceScheduler Stop and Human Answer races", () => {
  it("makes a Stop queued after Answer win before Answer reaches the durable boundary", async () => {
    const fixture = setupHumanAnswerRace();
    const human = fixture.initial.occurrences[0]!;
    const answer = fixture.scheduler.answerHuman(
      fixture.initial.id,
      human.id,
      true,
      fixture.initial.revision,
    );
    const stop = fixture.scheduler.stop(
      fixture.initial.id,
      fixture.initial.revision,
    );

    await expect(answer).rejects.toThrow(
      "Workflow run changed before answer: Stop was requested for this run.",
    );
    const stopped = await stop;

    expect(stopped).toMatchObject({ status: "stopped", revision: 2 });
    expect(stopped.occurrences).toContainEqual(
      expect.objectContaining({ id: human.id, status: "cancelled" }),
    );
    expect(fixture.saves).toHaveLength(1);
    expect(fixture.saves[0]?.occurrences).not.toContainEqual(
      expect.objectContaining({ id: human.id, output: true }),
    );
    expect(fixture.current().occurrences).not.toContainEqual(
      expect.objectContaining({ status: "ready" }),
    );
  });

  it("rejects an Answer queued behind Stop and leaves no work to resurrect", async () => {
    const fixture = setupHumanAnswerRace();
    const human = fixture.initial.occurrences[0]!;
    const stop = fixture.scheduler.stop(
      fixture.initial.id,
      fixture.initial.revision,
    );
    const answer = fixture.scheduler.answerHuman(
      fixture.initial.id,
      human.id,
      true,
      fixture.initial.revision,
    );

    const stopped = await stop;
    await expect(answer).rejects.toThrow(
      `Workflow run changed before answer: expected revision ${fixture.initial.revision}, found ${stopped.revision}.`,
    );
    expect(fixture.current()).toMatchObject({ status: "stopped" });
    expect(fixture.current().occurrences).toContainEqual(
      expect.objectContaining({ id: human.id, status: "cancelled" }),
    );
    expect(fixture.saves).toHaveLength(1);
  });

  it("applies a Stop queued while Answer is at its durable boundary instead of silently losing it", async () => {
    let releasePersist!: () => void;
    const persistGate = new Promise<void>((resolve) => {
      releasePersist = resolve;
    });
    let persistStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      persistStarted = resolve;
    });
    const fixture = setupHumanAnswerRace({
      beforePersist: async () => {
        persistStarted();
        await persistGate;
      },
    });
    const human = fixture.initial.occurrences[0]!;
    const answer = fixture.scheduler.answerHuman(
      fixture.initial.id,
      human.id,
      true,
      fixture.initial.revision,
    );
    await started;
    const stop = fixture.scheduler.stop(
      fixture.initial.id,
      fixture.initial.revision,
    );
    releasePersist();
    const [answered, stopped] = await Promise.all([answer, stop]);

    expect(answered).toMatchObject({ status: "completed", revision: 2 });
    expect(stopped).toMatchObject({ status: "stopped", revision: 3 });
    expect(fixture.saves).toHaveLength(2);
    expect(
      fixture.saves.filter(
        (run) =>
          run.status !== "stopped" &&
          run.occurrences.some(
            (item) => item.id === human.id && item.output === true,
          ),
      ),
    ).toHaveLength(1);
    expect(fixture.current().occurrences).not.toContainEqual(
      expect.objectContaining({ status: "ready" }),
    );
  });

  it("rejects a Stop from a future revision without persisting", async () => {
    const fixture = setupHumanAnswerRace();

    await expect(
      fixture.scheduler.stop(fixture.initial.id, fixture.initial.revision + 1),
    ).rejects.toThrow(
      `Workflow run changed before stop: expected revision ${fixture.initial.revision + 1}, found ${fixture.initial.revision}.`,
    );
    expect(fixture.saves).toHaveLength(0);
    expect(fixture.current()).toEqual(fixture.initial);
  });

  it("commits exactly one of two concurrent Answers", async () => {
    const fixture = setupHumanAnswerRace();
    const human = fixture.initial.occurrences[0]!;
    const answers = await Promise.allSettled([
      fixture.scheduler.answerHuman(
        fixture.initial.id,
        human.id,
        true,
        fixture.initial.revision,
      ),
      fixture.scheduler.answerHuman(
        fixture.initial.id,
        human.id,
        false,
        fixture.initial.revision,
      ),
    ]);

    expect(
      answers.filter((result) => result.status === "fulfilled"),
    ).toHaveLength(1);
    expect(
      answers.filter((result) => result.status === "rejected"),
    ).toHaveLength(1);
    expect(fixture.saves).toHaveLength(1);
    expect(fixture.current().occurrences).toContainEqual(
      expect.objectContaining({
        id: human.id,
        status: "completed",
        output: true,
      }),
    );
  });
});

describe("WorkflowOccurrenceScheduler authoritative settlement", () => {
  it("keeps a canonical Worker running through agent_end and completes from settled output", async () => {
    let persisted = createWorkflowRoleRun(
      lifecycleDefinition,
      "workspace",
      {},
      1,
    );
    const closed: string[] = [];
    let messages = [{ role: "assistant", content: "intermediate" }];
    const scheduler = new WorkflowOccurrenceScheduler({
      createSession: async () => ({
        runtimeId: "settled-runtime",
        state: { sessionFile: "/tmp/settled.jsonl" },
        messages: [],
      }),
      prompt: async () => undefined,
      getSnapshot: async (runtimeId) => ({ runtimeId, state: {}, messages }),
      closeSession: async (runtimeId) => {
        closed.push(runtimeId);
        return { shutdownConfirmed: true };
      },
      getRun: async () => structuredClone(persisted),
      persist: async (run) => {
        persisted = run;
        return run;
      },
      emit: () => undefined,
      now: () => 10,
    });
    await scheduler.schedule(persisted);
    await scheduler.handleRuntimeEvent({
      type: "agent_end",
      runtimeId: "settled-runtime",
      willRetry: false,
    });
    expect(persisted.occurrences[0]).toMatchObject({ status: "running" });
    expect(closed).toEqual([]);
    messages = [{ role: "assistant", content: "settled final" }];
    await scheduler.handleRuntimeEvent({
      type: "agent_settled",
      runtimeId: "settled-runtime",
    });
    expect(persisted.occurrences[0]).toMatchObject({
      status: "completed",
      output: "settled final",
    });
    expect(closed).toEqual(["settled-runtime"]);
  });

  it("persists graph stop then drains a concurrently owned sibling exactly once", async () => {
    let persisted = createWorkflowRoleRun(
      graphStoppedSiblingDefinition,
      "workspace",
      {},
      1,
    );
    const closed: string[] = [];
    let nextRuntime = 0;
    const scheduler = new WorkflowOccurrenceScheduler({
      createSession: async () => {
        nextRuntime += 1;
        return {
          runtimeId: `graph-runtime-${nextRuntime}`,
          state: { sessionFile: `/tmp/graph-${nextRuntime}.jsonl` },
          messages: [],
        };
      },
      prompt: async () => undefined,
      getSnapshot: async (runtimeId) => ({
        runtimeId,
        state: {},
        messages: [
          {
            role: "assistant",
            content: runtimeId === "graph-runtime-1" ? "entry" : "stop",
          },
        ],
      }),
      closeSession: async (runtimeId) => {
        closed.push(runtimeId);
        return { shutdownConfirmed: true };
      },
      getRun: async () => structuredClone(persisted),
      persist: async (run) => {
        persisted = run;
        return run;
      },
      emit: () => undefined,
      now: () => 10,
    });
    await scheduler.schedule(persisted);
    await scheduler.handleRuntimeEvent({
      type: "agent_settled",
      runtimeId: "graph-runtime-1",
    });
    expect(
      persisted.occurrences.filter((item) => item.status === "running"),
    ).toHaveLength(2);
    await scheduler.handleRuntimeEvent({
      type: "agent_settled",
      runtimeId: "graph-runtime-2",
    });
    expect(persisted.status).toBe("stopped");
    expect(
      persisted.occurrences.find(
        (item) => item.runtimeId === "graph-runtime-3",
      ),
    ).toBeUndefined();
    expect(closed).toEqual(
      expect.arrayContaining([
        "graph-runtime-1",
        "graph-runtime-2",
        "graph-runtime-3",
      ]),
    );
    await scheduler.handleRuntimeEvent({
      type: "agent_settled",
      runtimeId: "graph-runtime-3",
    });
    expect(closed.filter((id) => id === "graph-runtime-3")).toHaveLength(1);
  });
});

describe("WorkflowOccurrenceScheduler fan-out wakeups", () => {
  it("retains delayed close capacity until proof, then wakes a queued sibling", async () => {
    const closeStarted = deferred();
    const releaseClose = deferred();
    const secondStarted = deferred();
    const fixture = setupSchedulerFanoutFixture(
      schedulerFanoutDefinition(
        [schedulerFanoutIds.a, schedulerFanoutIds.b, schedulerFanoutIds.c],
        1,
      ),
      {
        closeSession: async (runtimeId) => {
          if (runtimeId === "runtime-1") {
            closeStarted.resolve();
            await releaseClose.promise;
          }
          return { shutdownConfirmed: true };
        },
        onPrompt: (runtimeId) => {
          if (runtimeId === "runtime-2") secondStarted.resolve();
        },
      },
    );

    const running = await fixture.scheduler.schedule(fixture.initial);
    const workerIds = [
      schedulerFanoutIds.a,
      schedulerFanoutIds.b,
      schedulerFanoutIds.c,
    ];
    expect(
      running.occurrences.filter(
        (item) => workerIds.includes(item.nodeId) && item.status === "running",
      ),
    ).toHaveLength(1);
    expect(
      running.occurrences.filter(
        (item) => workerIds.includes(item.nodeId) && item.status === "queued",
      ),
    ).toHaveLength(2);

    const completion = fixture.scheduler.handleRuntimeEvent({
      type: "agent_settled",
      runtimeId: "runtime-1",
    });
    await closeStarted.promise;
    await completion;

    expect(
      fixture
        .current()
        .occurrences.find((item) => item.nodeId === schedulerFanoutIds.b),
    ).toMatchObject({ status: "ready" });
    expect(fixture.releaseCounts.get("runtime-1")).toBeUndefined();

    releaseClose.resolve();
    expect(await settlesBeforeTimeout(secondStarted.promise)).toBe(true);
    expect(fixture.created).toEqual([
      expect.objectContaining({
        runtimeId: "runtime-1",
        occurrenceId: expect.any(String),
      }),
      expect.objectContaining({
        runtimeId: "runtime-2",
        occurrenceId: expect.any(String),
      }),
    ]);
    expect(
      fixture
        .current()
        .occurrences.find((item) => item.nodeId === schedulerFanoutIds.b),
    ).toMatchObject({ status: "running" });
    expect(
      fixture
        .current()
        .occurrences.find((item) => item.nodeId === schedulerFanoutIds.c),
    ).toMatchObject({ status: "queued" });
    expect(fixture.releaseCounts.get("runtime-1")).toBe(1);
  });

  it("wakes a queued sibling when a terminal close retry confirms exit", async () => {
    let closeAttempts = 0;
    const nextStarted = deferred();
    const fixture = setupSchedulerFanoutFixture(
      schedulerFanoutDefinition(
        [schedulerFanoutIds.a, schedulerFanoutIds.b, schedulerFanoutIds.c],
        1,
      ),
      {
        closeSession: async (runtimeId) => {
          if (runtimeId === "runtime-1") {
            closeAttempts += 1;
            return closeAttempts === 1
              ? {
                  shutdownConfirmed: false,
                  error: new Error("close proof not available yet"),
                }
              : { shutdownConfirmed: true };
          }
          return { shutdownConfirmed: true };
        },
        onPrompt: (runtimeId) => {
          if (runtimeId === "runtime-2") nextStarted.resolve();
        },
      },
    );

    await fixture.scheduler.schedule(fixture.initial);
    await fixture.scheduler.handleRuntimeEvent({
      type: "agent_settled",
      runtimeId: "runtime-1",
    });

    expect(
      fixture
        .current()
        .occurrences.find((item) => item.nodeId === schedulerFanoutIds.b),
    ).toMatchObject({ status: "ready" });
    expect(fixture.created).toHaveLength(1);

    await expect(
      fixture.scheduler.retryShutdown(fixture.initial.id),
    ).resolves.toMatchObject({
      status: "idle",
      pendingRuntimeCount: 0,
    });
    expect(await settlesBeforeTimeout(nextStarted.promise)).toBe(true);
    expect(fixture.created).toEqual([
      expect.objectContaining({ runtimeId: "runtime-1" }),
      expect.objectContaining({
        runtimeId: "runtime-2",
        occurrenceId: expect.any(String),
      }),
    ]);
    expect(fixture.prompted).toEqual(["runtime-1", "runtime-2"]);
    expect(fixture.closed).toEqual(["runtime-1", "runtime-1"]);
    expect(fixture.releaseCounts.get("runtime-1")).toBe(1);

    // A confirmed retry wakes the queued occurrence once; it does not create
    // another copy when the cleanup endpoint is called again.
    await fixture.scheduler.retryShutdown(fixture.initial.id);
    expect(fixture.created).toHaveLength(2);
  });

  it("does not wake a stopped run after terminal close retry confirmation", async () => {
    let closeAttempts = 0;
    const nextStarted = deferred();
    const fixture = setupSchedulerFanoutFixture(
      schedulerFanoutDefinition(
        [schedulerFanoutIds.a, schedulerFanoutIds.b],
        1,
      ),
      {
        closeSession: async (runtimeId) => {
          if (runtimeId === "runtime-1") {
            closeAttempts += 1;
            return closeAttempts === 1
              ? {
                  shutdownConfirmed: false,
                  error: new Error("close proof not available yet"),
                }
              : { shutdownConfirmed: true };
          }
          return { shutdownConfirmed: true };
        },
        onPrompt: (runtimeId) => {
          if (runtimeId === "runtime-2") nextStarted.resolve();
        },
      },
    );

    await fixture.scheduler.schedule(fixture.initial);
    await fixture.scheduler.handleRuntimeEvent({
      type: "agent_settled",
      runtimeId: "runtime-1",
    });
    const stopped = await fixture.scheduler.stop(
      fixture.initial.id,
      fixture.current().revision,
    );

    await expect(
      fixture.scheduler.retryShutdown(fixture.initial.id),
    ).resolves.toMatchObject({
      status: "idle",
      pendingRuntimeCount: 0,
    });
    expect(await settlesBeforeTimeout(nextStarted.promise, 50)).toBe(false);
    expect(fixture.created).toHaveLength(1);
    expect(stopped.status).toBe("stopped");
    expect(fixture.current().occurrences).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          nodeId: schedulerFanoutIds.b,
          status: "cancelled",
        }),
      ]),
    );
  });

  it("does not wake queued work after an allocation rollback cleanup retry", async () => {
    let closeAttempts = 0;
    const closeStarted = deferred();
    const fixture = setupSchedulerFanoutFixture(
      schedulerFanoutDefinition(
        [schedulerFanoutIds.a, schedulerFanoutIds.b, schedulerFanoutIds.c],
        2,
        false,
        "any",
      ),
      {
        omitSessionFile: (runtimeId) => runtimeId === "runtime-2",
        closeSession: async (runtimeId) => {
          if (runtimeId === "runtime-2") {
            closeAttempts += 1;
            closeStarted.resolve();
            return closeAttempts === 1
              ? {
                  shutdownConfirmed: false,
                  error: new Error("rollback close proof not available yet"),
                }
              : { shutdownConfirmed: true };
          }
          return { shutdownConfirmed: true };
        },
      },
    );

    const queued = await fixture.scheduler.schedule(fixture.initial);
    await closeStarted.promise;
    expect(queued.occurrences).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ runtimeId: "runtime-1", status: "running" }),
        expect.objectContaining({
          status: "ready",
          nodeId: schedulerFanoutIds.c,
        }),
      ]),
    );
    expect(fixture.created).toHaveLength(2);
    expect(fixture.prompted).toEqual(["runtime-1"]);

    await expect(
      fixture.scheduler.retryShutdown(fixture.initial.id),
    ).resolves.toMatchObject({
      status: "idle",
      pendingRuntimeCount: 0,
    });
    expect(fixture.created).toHaveLength(2);
    expect(fixture.prompted).toEqual(["runtime-1"]);
    expect(fixture.current().occurrences).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          status: "ready",
          nodeId: schedulerFanoutIds.c,
        }),
      ]),
    );
  });

  it("does not wake queued work when an allocation rollback worker exits", async () => {
    const unexpectedStart = deferred();
    const fixture = setupSchedulerFanoutFixture(
      schedulerFanoutDefinition(
        [schedulerFanoutIds.a, schedulerFanoutIds.b, schedulerFanoutIds.c],
        2,
        false,
        "any",
      ),
      {
        omitSessionFile: (runtimeId) => runtimeId === "runtime-2",
        closeSession: async (runtimeId) =>
          runtimeId === "runtime-2"
            ? {
                shutdownConfirmed: false,
                error: new Error("Rollback shutdown is unconfirmed"),
              }
            : { shutdownConfirmed: true },
        onPrompt: (runtimeId) => {
          if (runtimeId === "runtime-3") unexpectedStart.resolve();
        },
      },
    );
    await fixture.scheduler.schedule(fixture.initial);
    expect(fixture.created).toHaveLength(2);
    expect(fixture.prompted).toEqual(["runtime-1"]);
    const owner = fixture.owners.get("runtime-2");
    if (owner === undefined) throw new Error("Missing rollback worker owner");

    await fixture.scheduler.handleRuntimeEvent({
      type: "worker_exit",
      runtimeId: "runtime-2",
      workflowOwner: owner,
    });

    expect(
      fixture.scheduler.getShutdownStatus(fixture.initial.id),
    ).toMatchObject({
      status: "idle",
      pendingRuntimeCount: 0,
    });
    expect(await settlesBeforeTimeout(unexpectedStart.promise, 50)).toBe(false);
    expect(fixture.created).toHaveLength(2);
    expect(fixture.prompted).toEqual(["runtime-1"]);
    expect(fixture.releaseCounts.get("runtime-2")).toBe(1);
    expect(fixture.current().occurrences).toContainEqual(
      expect.objectContaining({
        nodeId: schedulerFanoutIds.c,
        status: "ready",
      }),
    );
  });

  it("serializes a worker_exit wake behind a sibling settlement", async () => {
    const siblingSnapshotStarted = deferred();
    const releaseSiblingSnapshot = deferred();
    const thirdStarted = deferred();
    const fixture = setupSchedulerFanoutFixture(
      schedulerFanoutDefinition(
        [schedulerFanoutIds.a, schedulerFanoutIds.b, schedulerFanoutIds.c],
        2,
      ),
      {
        getSnapshot: async (runtimeId) => {
          if (runtimeId === "runtime-2") {
            siblingSnapshotStarted.resolve();
            await releaseSiblingSnapshot.promise;
          }
          return {
            runtimeId,
            state: {},
            messages: [{ role: "assistant", content: `output-${runtimeId}` }],
          };
        },
        closeSession: async (runtimeId) =>
          runtimeId === "runtime-1"
            ? {
                shutdownConfirmed: false,
                error: new Error("close still pending"),
              }
            : { shutdownConfirmed: true },
        onPrompt: (runtimeId) => {
          if (runtimeId === "runtime-3") thirdStarted.resolve();
        },
      },
    );

    let siblingCompletion: Promise<void> | undefined;
    try {
      await fixture.scheduler.schedule(fixture.initial);
      await fixture.scheduler.handleRuntimeEvent({
        type: "agent_settled",
        runtimeId: "runtime-1",
      });
      siblingCompletion = fixture.scheduler.handleRuntimeEvent({
        type: "agent_settled",
        runtimeId: "runtime-2",
      });
      await siblingSnapshotStarted.promise;

      const owner = fixture.owners.get("runtime-1");
      if (owner === undefined) throw new Error("Missing first worker owner");
      await fixture.scheduler.handleRuntimeEvent({
        type: "worker_exit",
        runtimeId: "runtime-1",
        workflowOwner: owner,
      });

      // The first worker's exit releases its claim, but must not start the
      // queued sibling until the already-serialized second completion saves.
      expect(await settlesBeforeTimeout(thirdStarted.promise)).toBe(false);

      releaseSiblingSnapshot.resolve();
      await siblingCompletion;
      expect(await settlesBeforeTimeout(thirdStarted.promise)).toBe(true);
      await fixture.scheduler.handleRuntimeEvent({
        type: "agent_settled",
        runtimeId: "runtime-3",
      });

      expect(fixture.current().status).toBe("completed");
      expect(fixture.closed).toEqual(["runtime-1", "runtime-2", "runtime-3"]);
      expect(fixture.releaseCounts).toEqual(
        new Map([
          ["runtime-1", 1],
          ["runtime-2", 1],
          ["runtime-3", 1],
        ]),
      );
    } finally {
      releaseSiblingSnapshot.resolve();
      await siblingCompletion?.catch(() => undefined);
    }
  });

  it("completes all concurrently settled fan-out children before one successor", async () => {
    const workerRuntimes = ["runtime-1", "runtime-2", "runtime-3", "runtime-4"];
    const closeReleases = new Map(
      workerRuntimes.map((runtimeId) => [runtimeId, deferred()]),
    );
    const allWorkerClosesStarted = deferred();
    const successorStarted = deferred();
    let workerCloseCount = 0;
    const fixture = setupSchedulerFanoutFixture(
      schedulerFanoutDefinition(
        [
          schedulerFanoutIds.a,
          schedulerFanoutIds.b,
          schedulerFanoutIds.c,
          schedulerFanoutIds.d,
        ],
        4,
        true,
      ),
      {
        closeSession: async (runtimeId) => {
          const release = closeReleases.get(runtimeId);
          if (release !== undefined) {
            workerCloseCount += 1;
            if (workerCloseCount === workerRuntimes.length)
              allWorkerClosesStarted.resolve();
            await release.promise;
          }
          return { shutdownConfirmed: true };
        },
        onPrompt: (runtimeId) => {
          if (runtimeId === "runtime-5") successorStarted.resolve();
        },
      },
    );

    try {
      await fixture.scheduler.schedule(fixture.initial);
      const settlements = workerRuntimes.map((runtimeId) =>
        fixture.scheduler.handleRuntimeEvent({
          type: "agent_settled",
          runtimeId,
        }),
      );
      await allWorkerClosesStarted.promise;

      const fanout = fixture
        .current()
        .occurrences.find((item) => item.nodeId === schedulerFanoutIds.fanout);
      expect(fanout).toMatchObject({
        status: "completed",
        aggregation: workerRuntimes.map((runtimeId) => `output-${runtimeId}`),
      });
      expect(
        fixture
          .current()
          .occurrences.find(
            (item) => item.nodeId === schedulerFanoutIds.target,
          ),
      ).toMatchObject({ status: "ready" });
      expect(await settlesBeforeTimeout(successorStarted.promise, 50)).toBe(
        false,
      );

      for (const release of closeReleases.values()) release.resolve();
      expect(await settlesBeforeTimeout(successorStarted.promise)).toBe(true);
      await Promise.all(settlements);

      const targetOccurrence = fixture
        .current()
        .occurrences.find((item) => item.nodeId === schedulerFanoutIds.target);
      if (targetOccurrence === undefined)
        throw new Error("Missing successor occurrence");
      const successor = fixture.created.filter(
        (item) => item.occurrenceId === targetOccurrence.id,
      );
      expect(successor).toHaveLength(1);
      await fixture.scheduler.handleRuntimeEvent({
        type: "agent_settled",
        runtimeId: "runtime-5",
      });

      expect(fixture.current().status).toBe("completed");
      expect(
        fixture
          .current()
          .occurrences.filter((item) =>
            [
              schedulerFanoutIds.a,
              schedulerFanoutIds.b,
              schedulerFanoutIds.c,
              schedulerFanoutIds.d,
            ].includes(item.nodeId),
          ),
      ).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ status: "completed" }),
          expect.objectContaining({ status: "completed" }),
          expect.objectContaining({ status: "completed" }),
          expect.objectContaining({ status: "completed" }),
        ]),
      );
      expect(fixture.current().occurrences).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            nodeId: schedulerFanoutIds.fanout,
            aggregation: workerRuntimes.map(
              (runtimeId) => `output-${runtimeId}`,
            ),
          }),
          expect.objectContaining({
            nodeId: schedulerFanoutIds.target,
            status: "completed",
          }),
        ]),
      );
      for (const runtimeId of workerRuntimes)
        expect(fixture.releaseCounts.get(runtimeId)).toBe(1);
    } finally {
      for (const release of closeReleases.values()) release.resolve();
    }
  });
});

describe("WorkflowOccurrenceScheduler lifecycle conflicts", () => {
  it("refuses scheduler retry admission for an unresolved explicit join before creating a session", async () => {
    let persisted = createWorkflowRoleRun(
      impossibleJoinDefinition,
      "workspace",
      {},
      1,
    );
    const branch = persisted.occurrences[0]!;
    persisted = startWorkflowOccurrence(
      persisted,
      branch.id,
      "branch",
      undefined,
      2,
    );
    persisted = completeWorkflowOccurrence(persisted, branch.id, true, 3);
    const left = persisted.occurrences.find(
      (occurrence) =>
        occurrence.nodeId === "00000000-0000-4000-8000-000000000603",
    )!;
    persisted = startWorkflowOccurrence(
      persisted,
      left.id,
      "left",
      undefined,
      4,
    );
    persisted = completeWorkflowOccurrence(
      persisted,
      left.id,
      "left output",
      5,
    );
    const join = persisted.occurrences.find(
      (occurrence) =>
        occurrence.nodeId === "00000000-0000-4000-8000-000000000605",
    )!;
    let created = 0;
    let saved = 0;
    const scheduler = new WorkflowOccurrenceScheduler({
      createSession: async () => {
        created += 1;
        throw new Error("retry must not be admitted");
      },
      prompt: async () => undefined,
      getSnapshot: async (runtimeId) => ({
        runtimeId,
        state: {},
        messages: [],
      }),
      closeSession: async () => ({ shutdownConfirmed: true }),
      getRun: async () => structuredClone(persisted),
      persist: async (run) => {
        saved += 1;
        persisted = run;
        return run;
      },
      emit: () => undefined,
      now: () => 10,
    });

    await expect(
      scheduler.retry(persisted.id, join.id, persisted.revision),
    ).rejects.toThrow("Workflow input bindings are still unresolved");
    expect(join.resolvedInputBindings).toEqual([]);
    expect(created).toBe(0);
    expect(saved).toBe(0);
  });

  it("persists snapshot failures, closes internally, and releases workflow ownership", async () => {
    let releases = 0;
    const phases: string[] = [];
    const persisted: WorkflowRoleRun[] = [];
    const closed: string[] = [];
    const scheduler = new WorkflowOccurrenceScheduler({
      createSession: async (_workspaceId, ownership) => ({
        runtimeId: "runtime-owned",
        state: {
          sessionId: "session-owned",
          sessionFile: "/tmp/runtime-owned.jsonl",
        },
        messages: [],
        workflowOwnershipClaim: {
          runtimeId: "runtime-owned",
          metadata: {
            scheduler: "occurrence",
            runId: ownership!.runId,
            itemId: ownership!.itemId,
            itemKind: ownership!.itemKind,
            workspaceId: "workspace",
          },
          markPhase: (phase) => {
            phases.push(phase);
          },
          updateSessionFile: () => undefined,
          release: () => {
            releases += 1;
          },
        },
      }),
      prompt: async () => undefined,
      getSnapshot: async () => {
        expect(releases).toBe(0);
        throw new Error("snapshot unavailable");
      },
      closeSession: async (runtimeId) => {
        expect(releases).toBe(0);
        closed.push(runtimeId);
        return { shutdownConfirmed: true };
      },
      persist: async (run) => {
        persisted.push(run);
        return run;
      },
      emit: () => undefined,
      now: () => 10,
    });
    const run = createWorkflowRoleRun(lifecycleDefinition, "workspace", {}, 1);

    await scheduler.schedule(run);
    await scheduler.handleRuntimeEvent({
      type: "agent_settled",
      runtimeId: "runtime-owned",
      status: "completed",
    });

    expect(persisted.at(-1)?.occurrences[0]).toMatchObject({
      status: "failed",
      error: "snapshot unavailable",
    });
    expect(closed).toEqual(["runtime-owned"]);
    expect(releases).toBe(1);
    expect(phases).toEqual(["terminal", "closing"]);
  });

  it("turns malformed Decider text into a durable failure without routing", async () => {
    let persisted = createWorkflowRoleRun(
      malformedDecisionDefinition,
      "workspace",
      {},
      1,
    );
    const closed: string[] = [];
    const scheduler = new WorkflowOccurrenceScheduler({
      createSession: async () => ({
        runtimeId: "runtime-decision",
        state: {
          sessionId: "session-decision",
          sessionFile: "/tmp/runtime-decision.jsonl",
        },
        messages: [],
      }),
      prompt: async () => undefined,
      getSnapshot: async (runtimeId) => ({
        runtimeId,
        state: {},
        messages: [{ role: "assistant", content: "TRUE" }],
      }),
      closeSession: async (runtimeId) => {
        closed.push(runtimeId);
        return { shutdownConfirmed: true };
      },
      getRun: async () => structuredClone(persisted),
      persist: async (run) => {
        expect(run.revision).toBe(persisted.revision);
        persisted = { ...run, revision: persisted.revision + 1 };
        return structuredClone(persisted);
      },
      emit: () => undefined,
      now: () => 10,
    });

    await scheduler.schedule(persisted);
    await scheduler.handleRuntimeEvent({
      type: "agent_settled",
      runtimeId: "runtime-decision",
      status: "completed",
    });

    expect(persisted).toMatchObject({ status: "needsAttention" });
    expect(persisted.occurrences[0]).toMatchObject({
      status: "failed",
      error: "Decider returned malformed output; expected strict boolean.",
    });
    expect(persisted.terminalOutcome).toBeUndefined();
    expect(closed).toEqual(["runtime-decision"]);
  });

  it("rejects whitespace settled output before it can route a bound child", async () => {
    let persisted = createWorkflowRoleRun(
      bindingFailureDefinition,
      "workspace",
      {},
      1,
    );
    const prompts: string[] = [];
    const closed: string[] = [];
    let releases = 0;
    const scheduler = new WorkflowOccurrenceScheduler({
      createSession: async (_workspaceId, ownership) => ({
        runtimeId: "runtime-binding",
        state: {
          sessionId: "session-binding",
          sessionFile: "/tmp/runtime-binding.jsonl",
        },
        messages: [],
        workflowOwnershipClaim: {
          runtimeId: "runtime-binding",
          metadata: {
            scheduler: "occurrence",
            runId: ownership!.runId,
            itemId: ownership!.itemId,
            itemKind: ownership!.itemKind,
            workspaceId: "workspace",
          },
          markPhase: () => undefined,
          updateSessionFile: () => undefined,
          release: () => {
            releases += 1;
          },
        },
      }),
      prompt: async (_runtimeId, prompt) => {
        prompts.push(prompt);
      },
      getSnapshot: async (runtimeId) => ({
        runtimeId,
        state: {},
        messages: [{ role: "assistant", content: "   " }],
      }),
      closeSession: async (runtimeId) => {
        closed.push(runtimeId);
        return { shutdownConfirmed: true };
      },
      getRun: async () => structuredClone(persisted),
      persist: async (run) => {
        expect(run.revision).toBe(persisted.revision);
        persisted = { ...run, revision: persisted.revision + 1 };
        return structuredClone(persisted);
      },
      emit: () => undefined,
      now: () => 10,
    });

    await scheduler.schedule(persisted);
    await scheduler.handleRuntimeEvent({
      type: "agent_settled",
      runtimeId: "runtime-binding",
      status: "completed",
    });

    expect(prompts).toHaveLength(1);
    expect(persisted).toMatchObject({ status: "needsAttention" });
    expect(persisted.occurrences[0]).toMatchObject({
      status: "failed",
      error: "Pi returned no assistant result.",
    });
    expect(persisted.occurrences).toHaveLength(1);
    expect(closed).toEqual(["runtime-binding"]);
    expect(releases).toBe(1);
  });

  it("surfaces terminal persistence uncertainty without claiming a durable failure", async () => {
    let persisted = createWorkflowRoleRun(
      bindingFailureDefinition,
      "workspace",
      {},
      1,
    );
    const closed: string[] = [];
    let releases = 0;
    const scheduler = new WorkflowOccurrenceScheduler({
      createSession: async (_workspaceId, ownership) => ({
        runtimeId: "runtime-persist",
        state: {
          sessionId: "session-persist",
          sessionFile: "/tmp/runtime-persist.jsonl",
        },
        messages: [],
        workflowOwnershipClaim: {
          runtimeId: "runtime-persist",
          metadata: {
            scheduler: "occurrence",
            runId: ownership!.runId,
            itemId: ownership!.itemId,
            itemKind: ownership!.itemKind,
            workspaceId: "workspace",
          },
          markPhase: () => undefined,
          updateSessionFile: () => undefined,
          release: () => {
            releases += 1;
          },
        },
      }),
      prompt: async () => undefined,
      getSnapshot: async (runtimeId) => ({
        runtimeId,
        state: {},
        messages: [{ role: "assistant", content: "   " }],
      }),
      closeSession: async (runtimeId) => {
        closed.push(runtimeId);
        return { shutdownConfirmed: true };
      },
      getRun: async () => structuredClone(persisted),
      persist: async (run) => {
        if (run.occurrences[0]?.status === "failed")
          throw new Error("disk unavailable");
        expect(run.revision).toBe(persisted.revision);
        persisted = { ...run, revision: persisted.revision + 1 };
        return structuredClone(persisted);
      },
      emit: () => undefined,
      now: () => 10,
    });

    await scheduler.schedule(persisted);
    await expect(
      scheduler.handleRuntimeEvent({
        type: "agent_settled",
        runtimeId: "runtime-persist",
        status: "completed",
      }),
    ).rejects.toThrow(
      "Workflow transition persistence is uncertain: disk unavailable",
    );

    expect(persisted.occurrences[0]).toMatchObject({ status: "running" });
    expect(closed).toEqual(["runtime-persist"]);
    expect(releases).toBe(1);
  });

  it("keeps a committed terminal transition when its post-commit emit fails", async () => {
    let persisted = createWorkflowRoleRun(
      lifecycleDefinition,
      "workspace",
      {},
      1,
    );
    const saved: WorkflowRoleRun[] = [];
    const closed: string[] = [];
    const scheduler = new WorkflowOccurrenceScheduler({
      createSession: async () => ({
        runtimeId: "runtime-emit",
        state: {
          sessionId: "session-emit",
          sessionFile: "/tmp/runtime-emit.jsonl",
        },
        messages: [],
      }),
      prompt: async () => undefined,
      getSnapshot: async (runtimeId) => ({
        runtimeId,
        state: {},
        messages: [{ role: "assistant", content: [{ text: "done" }] }],
      }),
      closeSession: async (runtimeId) => {
        closed.push(runtimeId);
        return { shutdownConfirmed: true };
      },
      getRun: async () => structuredClone(persisted),
      persist: async (run) => {
        expect(run.revision).toBe(persisted.revision);
        persisted = { ...run, revision: persisted.revision + 1 };
        saved.push(structuredClone(persisted));
        return structuredClone(persisted);
      },
      emit: (run) => {
        if (run.occurrences[0]?.status === "completed")
          throw new Error("renderer unavailable");
      },
      now: () => 10,
    });

    await scheduler.schedule(persisted);
    await expect(
      scheduler.handleRuntimeEvent({
        type: "agent_settled",
        runtimeId: "runtime-emit",
        status: "completed",
      }),
    ).rejects.toThrow(
      "Workflow transition committed but notification failed: renderer unavailable",
    );

    expect(saved).toHaveLength(2);
    expect(persisted).toMatchObject({ status: "completed" });
    expect(persisted.occurrences[0]).toMatchObject({
      status: "completed",
      output: "done",
    });
    expect(closed).toEqual(["runtime-emit"]);
  });

  it("keeps a committed Running start owned after its emit fails, then handles exit and retry", async () => {
    let persisted = createWorkflowRoleRun(
      lifecycleDefinition,
      "workspace",
      {},
      1,
    );
    const prompts: string[] = [];
    const closed: string[] = [];
    let releases = 0;
    let startEmitFailures = 1;
    let created = 0;
    const scheduler = new WorkflowOccurrenceScheduler({
      createSession: async (_workspaceId, ownership) => {
        const runtimeId = `runtime-start-${++created}`;
        return {
          runtimeId,
          state: {
            sessionId: `session-${created}`,
            sessionFile: `/tmp/${runtimeId}.jsonl`,
          },
          messages: [],
          workflowOwnershipClaim: {
            runtimeId,
            metadata: {
              scheduler: "occurrence",
              runId: ownership!.runId,
              itemId: ownership!.itemId,
              itemKind: ownership!.itemKind,
              workspaceId: "workspace",
            },
            markPhase: () => undefined,
            updateSessionFile: () => undefined,
            release: () => {
              releases += 1;
            },
          },
        };
      },
      prompt: async (runtimeId) => {
        prompts.push(runtimeId);
      },
      getSnapshot: async (runtimeId) => ({
        runtimeId,
        state: {},
        messages: [],
      }),
      closeSession: async (runtimeId) => {
        closed.push(runtimeId);
        return { shutdownConfirmed: true };
      },
      getRun: async () => structuredClone(persisted),
      persist: async (run) => {
        expect(run.revision).toBe(persisted.revision);
        persisted = { ...run, revision: persisted.revision + 1 };
        return structuredClone(persisted);
      },
      emit: (run) => {
        if (run.occurrences[0]?.status === "running" && startEmitFailures--) {
          throw new Error("renderer unavailable during start");
        }
      },
      now: () => 10,
    });
    const first = persisted.occurrences[0]!;

    await expect(scheduler.schedule(persisted)).rejects.toThrow(
      "Workflow transition committed but notification failed: renderer unavailable during start",
    );
    expect(prompts).toEqual(["runtime-start-1"]);
    expect(persisted.occurrences[0]).toMatchObject({
      id: first.id,
      status: "running",
      runtimeId: "runtime-start-1",
    });
    expect(closed).toEqual([]);
    expect(releases).toBe(0);

    await scheduler.handleRuntimeEvent({
      type: "worker_exit",
      runtimeId: "runtime-start-1",
    });
    expect(persisted.occurrences[0]).toMatchObject({ status: "failed" });
    // worker_exit is proof of shutdown, so do not issue another close.
    expect(closed).toEqual([]);
    expect(releases).toBe(1);
    // A duplicate exit no longer has an owner and must not double-close it.
    await scheduler.handleRuntimeEvent({
      type: "worker_exit",
      runtimeId: "runtime-start-1",
    });
    expect(closed).toEqual([]);

    await scheduler.retry(
      persisted.id,
      persisted.occurrences[0]!.id,
      persisted.revision,
    );
    expect(prompts).toEqual(["runtime-start-1", "runtime-start-2"]);
    await scheduler.handleRuntimeEvent({
      type: "worker_exit",
      runtimeId: "runtime-start-2",
    });
    expect(closed).toEqual([]);
    expect(releases).toBe(2);
  });

  it("surfaces uncertainty when the compensating exit transition cannot persist after a start emit failure", async () => {
    let persisted = createWorkflowRoleRun(
      lifecycleDefinition,
      "workspace",
      {},
      1,
    );
    const closed: string[] = [];
    let releases = 0;
    const scheduler = new WorkflowOccurrenceScheduler({
      createSession: async (_workspaceId, ownership) => ({
        runtimeId: "runtime-start-persist",
        state: {
          sessionId: "session-start-persist",
          sessionFile: "/tmp/runtime-start-persist.jsonl",
        },
        messages: [],
        workflowOwnershipClaim: {
          runtimeId: "runtime-start-persist",
          metadata: {
            scheduler: "occurrence",
            runId: ownership!.runId,
            itemId: ownership!.itemId,
            itemKind: ownership!.itemKind,
            workspaceId: "workspace",
          },
          markPhase: () => undefined,
          updateSessionFile: () => undefined,
          release: () => {
            releases += 1;
          },
        },
      }),
      prompt: async () => undefined,
      getSnapshot: async (runtimeId) => ({
        runtimeId,
        state: {},
        messages: [],
      }),
      closeSession: async (runtimeId) => {
        closed.push(runtimeId);
        return { shutdownConfirmed: true };
      },
      getRun: async () => structuredClone(persisted),
      persist: async (run) => {
        if (run.occurrences[0]?.status === "failed")
          throw new Error("disk unavailable after committed start");
        persisted = { ...run, revision: persisted.revision + 1 };
        return structuredClone(persisted);
      },
      emit: (run) => {
        if (run.occurrences[0]?.status === "running")
          throw new Error("renderer unavailable during start");
      },
      now: () => 10,
    });

    await expect(scheduler.schedule(persisted)).rejects.toThrow(
      "Workflow transition committed but notification failed: renderer unavailable during start",
    );
    await expect(
      scheduler.handleRuntimeEvent({
        type: "worker_exit",
        runtimeId: "runtime-start-persist",
      }),
    ).rejects.toThrow(
      "Workflow transition persistence is uncertain: disk unavailable after committed start",
    );
    // The durable running record is not falsely rewritten in memory after the
    // rejected compensating write, but its runtime ownership is still released.
    expect(persisted.occurrences[0]).toMatchObject({ status: "running" });
    expect(closed).toEqual([]);
    expect(releases).toBe(1);
  });

  it("shutdown fails active canonical workflow work, closes internally, and releases once", async () => {
    let releases = 0;
    const phases: string[] = [];
    const persisted: WorkflowRoleRun[] = [];
    const closed: string[] = [];
    const scheduler = new WorkflowOccurrenceScheduler({
      createSession: async (_workspaceId, ownership) => ({
        runtimeId: "runtime-shutdown",
        state: {
          sessionId: "session-shutdown",
          sessionFile: "/tmp/runtime-shutdown.jsonl",
        },
        messages: [],
        workflowOwnershipClaim: {
          runtimeId: "runtime-shutdown",
          metadata: {
            scheduler: "occurrence",
            runId: ownership!.runId,
            itemId: ownership!.itemId,
            itemKind: ownership!.itemKind,
            workspaceId: "workspace",
          },
          markPhase: (phase) => {
            phases.push(phase);
          },
          updateSessionFile: () => undefined,
          release: () => {
            releases += 1;
          },
        },
      }),
      prompt: async () => undefined,
      getSnapshot: async (runtimeId) => snapshot(runtimeId, ""),
      closeSession: async (runtimeId) => {
        closed.push(runtimeId);
        return {
          shutdownConfirmed: false,
          error: new Error("adapter close failed"),
        };
      },
      persist: async (run) => {
        persisted.push(run);
        return run;
      },
      emit: () => undefined,
      now: () => 10,
    });
    const run = createWorkflowRoleRun(lifecycleDefinition, "workspace", {}, 1);

    await scheduler.schedule(run);
    await scheduler.shutdown("reset");

    expect(persisted.at(-1)?.occurrences[0]).toMatchObject({
      status: "failed",
      error: "Pi Deck reset before the workflow occurrence completed.",
    });
    expect(closed).toEqual(["runtime-shutdown"]);
    // Close rejection keeps the runtime ownership claim until worker_exit.
    expect(releases).toBe(0);
    expect(phases).toEqual(["closing"]);
    await scheduler.handleRuntimeEvent({
      type: "worker_exit",
      runtimeId: "runtime-shutdown",
    });
    expect(releases).toBe(1);
  });

  it("reschedules a lifecycle-conflict occurrence when the workspace is released", async () => {
    const fixture = setupOccurrenceLifecycle();

    const queued = await fixture.scheduler.schedule(fixture.run);

    expect(queued.occurrences[0]?.status).toBe("queued");
    expect(fixture.scheduler.queuedWorkCount).toBe(1);
    expect(fixture.created).toBe(1);
    expect(fixture.wake).toBeDefined();

    fixture.wake!();
    // The public release path waits behind the callback's serialized mutation,
    // making the test deterministic while still exercising the wake listener.
    await fixture.scheduler.releaseQueued("workspace");

    expect(fixture.created).toBe(2);
    expect(fixture.prompts).toHaveLength(1);
    expect(fixture.persisted?.occurrences[0]).toMatchObject({
      status: "running",
      runtimeId: "runtime-2",
    });
    expect(fixture.scheduler.queuedWorkCount).toBe(0);
    expect(fixture.unsubscribed).toBe(1);
  });

  it("leaves an archived lifecycle-conflict occurrence queued until restore", async () => {
    const fixture = setupOccurrenceLifecycle();
    fixture.setAvailable(false);

    const queued = await fixture.scheduler.schedule(fixture.run);
    expect(queued.occurrences[0]?.status).toBe("queued");

    const archived = await fixture.scheduler.schedule(queued);
    expect(archived.occurrences[0]?.status).toBe("queued");
    expect(fixture.created).toBe(1);

    fixture.wake!();
    await fixture.scheduler.releaseQueued("workspace");

    expect(fixture.created).toBe(1);
    expect(fixture.prompts).toEqual([]);
    expect(fixture.persisted?.occurrences[0]?.status).toBe("queued");
    expect(fixture.unsubscribed).toBe(0);

    fixture.setAvailable(true);
    const restored = await fixture.scheduler.schedule(fixture.persisted!);

    expect(fixture.created).toBe(2);
    expect(restored.occurrences[0]).toMatchObject({
      status: "running",
      runtimeId: "runtime-2",
    });
    expect(fixture.prompts).toHaveLength(1);
    expect(fixture.unsubscribed).toBe(1);
  });
});

// Retained shutdown is intentionally ephemeral: the durable run is stopped
// immediately, while the runtime claim/capacity slot survives until a strict
// close proof or worker_exit.
describe("workflow shutdown proof", () => {
  it("requires strict close proof, deduplicates repeated legacy Stop, and retries cleanup only", async () => {
    const ownership = new WorkflowRuntimeOwnershipRegistry();
    let persisted = createWorkflowRun({
      template,
      workspaceId: "workspace",
      inputs: {},
      now: 1,
    });
    let closeAttempts = 0;
    let claimReleaseCount = 0;
    const statusChanges: Array<{
      status: string;
      pendingRuntimeCount: number;
      workspaceId: string;
    }> = [];
    const scheduler = new WorkflowScheduler({
      createSession: async (_workspaceId, request) => {
        const runtimeId = "legacy-retained-runtime";
        const claim = ownership.claim(runtimeId, {
          scheduler: "legacy",
          ...request!,
          workspaceId: "workspace",
        });
        const originalRelease = claim.release;
        const wrappedClaim = {
          ...claim,
          release: () => {
            claimReleaseCount += 1;
            originalRelease();
          },
        };
        return {
          runtimeId,
          state: { sessionId: "legacy-session", sessionFile: "/tmp/legacy" },
          messages: [],
          workflowOwnershipClaim: wrappedClaim,
        };
      },
      prompt: async () => undefined,
      getSnapshot: async () => ({
        runtimeId: "legacy-retained-runtime",
        state: {},
        messages: [],
      }),
      closeSession: async () => {
        closeAttempts += 1;
        return closeAttempts === 1
          ? (undefined as never)
          : { shutdownConfirmed: true as const };
      },
      getRun: async () => persisted,
      persist: async (run) => {
        persisted = run;
        return run;
      },
      emit: () => undefined,
      onShutdownStatusChange: (status, workspaceId) =>
        statusChanges.push({
          status: status.status,
          pendingRuntimeCount: status.pendingRuntimeCount,
          workspaceId,
        }),
      now: () => 10,
    });

    const running = await scheduler.schedule(persisted);
    const stopped = stopWorkflowRun(running, 11);
    await scheduler.update(stopped);
    await new Promise<void>((resolve) => setTimeout(resolve, 0));

    expect(scheduler.getShutdownStatus(running.id)).toEqual({
      runId: running.id,
      status: "shutdown_pending",
      pendingRuntimeCount: 1,
    });
    expect(closeAttempts).toBe(1);
    expect(ownership.isOwned("legacy-retained-runtime")).toBe(true);

    await scheduler.update(stopped);
    expect(closeAttempts).toBe(1);

    await expect(scheduler.retryShutdown(running.id)).resolves.toEqual({
      runId: running.id,
      status: "idle",
      pendingRuntimeCount: 0,
    });
    expect(closeAttempts).toBe(2);
    expect(claimReleaseCount).toBe(1);
    expect(ownership.isOwned("legacy-retained-runtime")).toBe(false);
    expect(statusChanges).toEqual([
      {
        status: "idle",
        pendingRuntimeCount: 0,
        workspaceId: "workspace",
      },
    ]);

    await scheduler.handleRuntimeEvent({
      type: "worker_exit",
      runtimeId: "legacy-retained-runtime",
    });
    expect(closeAttempts).toBe(2);
    expect(claimReleaseCount).toBe(1);
  });

  it("notifies the renderer when a late worker_exit confirms retained shutdown", async () => {
    let persisted = createWorkflowRun({
      template,
      workspaceId: "workspace",
      inputs: {},
      now: 1,
    });
    const statusChanges: Array<{
      status: string;
      pendingRuntimeCount: number;
      workspaceId: string;
    }> = [];
    const scheduler = new WorkflowScheduler({
      createSession: async (_workspaceId, request) => ({
        runtimeId: "legacy-late-exit-runtime",
        state: { sessionFile: "/tmp/legacy-late-exit" },
        messages: [],
        workflowOwnershipClaim: {
          release: () => undefined,
          markPhase: () => undefined,
        },
      }),
      prompt: async () => undefined,
      getSnapshot: async () => ({
        runtimeId: "legacy-late-exit-runtime",
        state: {},
        messages: [],
      }),
      closeSession: async () => undefined as never,
      getRun: async () => persisted,
      persist: async (run) => {
        persisted = run;
        return run;
      },
      emit: () => undefined,
      onShutdownStatusChange: (status, workspaceId) =>
        statusChanges.push({
          status: status.status,
          pendingRuntimeCount: status.pendingRuntimeCount,
          workspaceId,
        }),
      now: () => 10,
    });

    const running = await scheduler.schedule(persisted);
    const stopped = stopWorkflowRun(running, 11);
    await scheduler.update(stopped);
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    expect(scheduler.getShutdownStatus(running.id).status).toBe(
      "shutdown_pending",
    );

    await scheduler.handleRuntimeEvent({
      type: "worker_exit",
      runtimeId: "legacy-late-exit-runtime",
    });

    expect(scheduler.getShutdownStatus(running.id)).toEqual({
      runId: running.id,
      status: "idle",
      pendingRuntimeCount: 0,
    });
    expect(statusChanges).toEqual([
      {
        status: "idle",
        pendingRuntimeCount: 0,
        workspaceId: "workspace",
      },
    ]);
  });

  it("retains canonical capacity across Stop until cleanup Retry confirms exit", async () => {
    const ownership = new WorkflowRuntimeOwnershipRegistry();
    let persisted = createWorkflowRoleRun(
      lifecycleDefinition,
      "workspace",
      {},
      1,
    );
    let closeAttempts = 0;
    let claimReleaseCount = 0;
    const scheduler = new WorkflowOccurrenceScheduler({
      createSession: async (_workspaceId, request) => {
        const runtimeId = "canonical-retained-runtime";
        const claim = ownership.claim(runtimeId, {
          scheduler: "occurrence",
          ...request!,
          workspaceId: "workspace",
        });
        return {
          runtimeId,
          state: {
            sessionId: "canonical-session",
            sessionFile: "/tmp/canonical-retained.jsonl",
          },
          messages: [],
          workflowOwnershipClaim: {
            ...claim,
            release: () => {
              claimReleaseCount += 1;
              claim.release();
            },
          },
        };
      },
      prompt: async () => undefined,
      getSnapshot: async () => ({
        runtimeId: "canonical-retained-runtime",
        state: {},
        messages: [],
      }),
      closeSession: async () => {
        closeAttempts += 1;
        return closeAttempts === 1
          ? (undefined as never)
          : { shutdownConfirmed: true as const };
      },
      getRun: async () => persisted,
      persist: async (run) => {
        persisted = { ...run, revision: run.revision + 1 };
        return persisted;
      },
      emit: () => undefined,
      now: () => 10,
    });

    const running = await scheduler.schedule(persisted);
    const stopped = await scheduler.stop(running.id, running.revision);
    expect(stopped.status).toBe("stopped");
    expect(closeAttempts).toBe(1);
    expect(scheduler.getShutdownStatus(running.id).status).toBe(
      "shutdown_pending",
    );
    expect(ownership.isOwned("canonical-retained-runtime")).toBe(true);

    await scheduler.stop(running.id, stopped.revision);
    expect(closeAttempts).toBe(1);

    await expect(scheduler.retryShutdown(running.id)).resolves.toMatchObject({
      status: "idle",
      pendingRuntimeCount: 0,
    });
    expect(closeAttempts).toBe(2);
    expect(claimReleaseCount).toBe(1);
    expect(ownership.isOwned("canonical-retained-runtime")).toBe(false);
  });

  it("lets the first terminal reservation win an agent_settled/worker_exit race", async () => {
    let persisted = createWorkflowRoleRun(
      lifecycleDefinition,
      "workspace",
      {},
      1,
    );
    let owner: WorkflowRuntimeEventOwner | undefined;
    const snapshotStarted = deferred();
    const releaseSnapshot = deferred();
    let closeAttempts = 0;
    const scheduler = new WorkflowOccurrenceScheduler({
      createSession: async (_workspaceId, request) => {
        owner = {
          runId: request!.runId,
          itemId: request!.itemId,
          itemKind: request!.itemKind,
          ownerToken: request!.ownerToken,
        };
        return {
          runtimeId: "terminal-race-runtime",
          state: { sessionFile: "/tmp/terminal-race.jsonl" },
          messages: [],
        };
      },
      prompt: async () => undefined,
      getSnapshot: async () => {
        snapshotStarted.resolve();
        await releaseSnapshot.promise;
        return {
          runtimeId: "terminal-race-runtime",
          state: {},
          messages: [{ role: "assistant", content: "settled output" }],
        };
      },
      closeSession: async () => {
        closeAttempts += 1;
        return { shutdownConfirmed: true as const };
      },
      getRun: async () => persisted,
      persist: async (run) => {
        persisted = { ...run, revision: run.revision + 1 };
        return persisted;
      },
      emit: () => undefined,
      now: () => 10,
    });

    await scheduler.schedule(persisted);
    const settled = scheduler.handleRuntimeEvent({
      type: "agent_settled",
      runtimeId: "terminal-race-runtime",
      workflowOwner: owner,
    });
    await snapshotStarted.promise;
    const exited = scheduler.handleRuntimeEvent({
      type: "worker_exit",
      runtimeId: "terminal-race-runtime",
      workflowOwner: owner,
    });
    releaseSnapshot.resolve();
    await Promise.all([settled, exited]);

    expect(persisted.occurrences[0]).toMatchObject({
      status: "completed",
      output: "settled output",
    });
    expect(closeAttempts).toBe(1);
  });

  it("rejects a stale owner event without settling a replacement runtime", async () => {
    let persisted = createWorkflowRoleRun(
      lifecycleDefinition,
      "workspace",
      {},
      1,
    );
    let owner: WorkflowRuntimeEventOwner | undefined;
    const scheduler = new WorkflowOccurrenceScheduler({
      createSession: async (_workspaceId, request) => {
        owner = {
          runId: request!.runId,
          itemId: request!.itemId,
          itemKind: request!.itemKind,
          ownerToken: request!.ownerToken,
        };
        return {
          runtimeId: "owner-race-runtime",
          state: { sessionFile: "/tmp/owner-race.jsonl" },
          messages: [],
        };
      },
      prompt: async () => undefined,
      getSnapshot: async () => ({
        runtimeId: "owner-race-runtime",
        state: {},
        messages: [{ role: "assistant", content: "valid output" }],
      }),
      closeSession: async () => ({ shutdownConfirmed: true as const }),
      getRun: async () => persisted,
      persist: async (run) => {
        persisted = { ...run, revision: run.revision + 1 };
        return persisted;
      },
      emit: () => undefined,
      now: () => 10,
    });

    await scheduler.schedule(persisted);
    await scheduler.handleRuntimeEvent({
      type: "agent_settled",
      runtimeId: "owner-race-runtime",
      workflowOwner: { ...owner!, ownerToken: "stale-owner-token" },
    });
    expect(persisted.occurrences[0]?.status).toBe("running");

    await scheduler.handleRuntimeEvent({
      type: "agent_settled",
      runtimeId: "owner-race-runtime",
      workflowOwner: owner,
    });
    expect(persisted.occurrences[0]?.status).toBe("completed");
  });
});
