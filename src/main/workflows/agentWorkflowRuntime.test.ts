import { describe, expect, it } from "vitest";
import {
  answerWorkflowHumanOccurrence,
  completeWorkflowOccurrence,
  createWorkflowRoleRun,
  WorkflowStartNotAcceptedError,
  failWorkflowOccurrence,
  readyWorkflowOccurrences,
  retryWorkflowOccurrence,
  startWorkflowOccurrence,
  startWorkflowOrchestrator,
  stopWorkflowRoleRun,
  type WorkflowRoleDefinition,
} from "./agentWorkflowRuntime.js";
import { renderWorkflowOccurrencePrompt } from "./workflowPromptRenderer.js";

const ids = {
  workflow: "00000000-0000-4000-8000-000000000001",
  fan: "00000000-0000-4000-8000-000000000002",
  a: "00000000-0000-4000-8000-000000000003",
  b: "00000000-0000-4000-8000-000000000004",
  c: "00000000-0000-4000-8000-000000000005",
  after: "00000000-0000-4000-8000-000000000006",
  plan: "00000000-0000-4000-8000-000000000007",
  review: "00000000-0000-4000-8000-000000000008",
  deliver: "00000000-0000-4000-8000-000000000009",
  worker: "00000000-0000-4000-8000-000000000010",
  loop: "00000000-0000-4000-8000-000000000011",
  work: "00000000-0000-4000-8000-000000000012",
  ready: "00000000-0000-4000-8000-000000000013",
  pick: "00000000-0000-4000-8000-000000000014",
  end: "00000000-0000-4000-8000-000000000015",
  fanAfter: "00000000-0000-4000-8000-000000000016",
  planReview: "00000000-0000-4000-8000-000000000017",
  reviewDeliver: "00000000-0000-4000-8000-000000000018",
} as const;

const base = {
  format: "pi-deck.agent-workflow" as const,
  schemaVersion: 2 as const,
  id: ids.workflow,
  revision: 1,
  name: "Workflow",
  inputs: [],
  relationships: [],
};

function fanoutDefinition(
  completion: "all" | "any",
  maxConcurrency = 2,
): WorkflowRoleDefinition {
  return {
    ...base,
    entryNodeId: ids.fan,
    nodes: [
      {
        id: ids.fan,
        name: "Fan",
        role: "orchestrator",
        config: {
          mode: "fanout",
          agents: [ids.a, ids.b],
          maxConcurrency,
          completion,
        },
      },
      ...[
        { id: ids.a, name: "a" },
        { id: ids.b, name: "b" },
      ].map(({ id, name }) => ({
        id,
        name: name.toUpperCase(),
        role: "worker" as const,
        managedBy: ids.fan,
        config: { instructions: name },
      })),
      {
        id: ids.after,
        name: "After",
        role: "worker",
        config: { instructions: "after" },
      },
    ],
    relationships: [
      { id: ids.fanAfter, from: ids.fan, to: { nodeId: ids.after } },
    ],
  };
}

describe("agentWorkflow occurrence runtime", () => {
  it("rejects unsupported timeout seconds with the schema migration guidance", () => {
    const definition = fanoutDefinition("all");
    definition.nodes[1] = {
      ...definition.nodes[1]!,
      execution: { timeoutSeconds: 60 },
    } as never;

    expect(() => createWorkflowRoleRun(definition, "workspace")).toThrow(
      "Timeout seconds is not supported. Remove timeoutSeconds before saving or importing this workflow.",
    );
  });

  it("marks input rejection as known before any run can be persisted", () => {
    const definition = {
      ...fanoutDefinition("all"),
      inputs: [
        {
          id: "target",
          label: "Target",
          type: "text" as const,
          required: true,
        },
      ],
    };
    expect(() => createWorkflowRoleRun(definition, "workspace", {})).toThrow(
      WorkflowStartNotAcceptedError,
    );
  });

  it("captures only configured upstream outputs in a durable ordered binding snapshot", () => {
    const definition: WorkflowRoleDefinition = {
      ...base,
      entryNodeId: ids.plan,
      nodes: [
        {
          id: ids.plan,
          name: "Plan",
          role: "worker",
          config: { instructions: "plan" },
        },
        {
          id: ids.review,
          name: "Review",
          role: "worker",
          config: { instructions: "review" },
        },
        {
          id: ids.deliver,
          name: "Deliver",
          role: "worker",
          inputBindings: [
            {
              sourceNodeId: ids.plan,
              sourceValue: "finalOutput",
              label: "Selected plan",
            },
            {
              sourceNodeId: ids.review,
              sourceValue: "finalOutput",
              label: "Selected review",
            },
          ],
          config: { instructions: "deliver" },
        },
      ],
      relationships: [
        { id: ids.planReview, from: ids.plan, to: { nodeId: ids.review } },
        // The direct edge races the review path; explicit bindings make this a
        // join rather than creating a partially-bound Deliver occurrence.
        { id: ids.fanAfter, from: ids.plan, to: { nodeId: ids.deliver } },
        {
          id: ids.reviewDeliver,
          from: ids.review,
          to: { nodeId: ids.deliver },
        },
      ],
    };
    let run = createWorkflowRoleRun(definition, "workspace");
    const plan = run.occurrences[0]!;
    run = startWorkflowOccurrence(run, plan.id, "plan-runtime");
    run = completeWorkflowOccurrence(run, plan.id, "chosen plan");
    const review = run.occurrences.find((item) => item.nodeId === ids.review)!;
    expect(run.occurrences.some((item) => item.nodeId === ids.deliver)).toBe(
      false,
    );
    run = startWorkflowOccurrence(run, review.id, "review-runtime");
    run = completeWorkflowOccurrence(run, review.id, "incidental review");
    const deliver = run.occurrences.find(
      (item) => item.nodeId === ids.deliver,
    )!;
    expect(deliver.resolvedInputBindings).toEqual([
      {
        sourceNodeId: ids.plan,
        sourceValue: "finalOutput",
        label: "Selected plan",
        value: "chosen plan",
        sourceOccurrenceId: plan.id,
      },
      {
        sourceNodeId: ids.review,
        sourceValue: "finalOutput",
        label: "Selected review",
        value: "incidental review",
        sourceOccurrenceId: review.id,
      },
    ]);
    const prompt = renderWorkflowOccurrencePrompt(run, deliver);
    expect(prompt).toContain("Selected plan:\nchosen plan");
    expect(prompt).toContain("Selected review:\nincidental review");

    run = startWorkflowOccurrence(
      run,
      deliver.id,
      "deliver-runtime",
      "deliver-session",
      10,
      "/tmp/deliver-session.jsonl",
    );
    run = failWorkflowOccurrence(run, deliver.id, "temporary failure", 11);
    const failed = run.occurrences.find((item) => item.id === deliver.id)!;
    run = retryWorkflowOccurrence(run, deliver.id, 12);
    const retry = run.occurrences.at(-1)!;
    // A standalone retry clones the complete creation snapshot, while all
    // execution/session state remains local to the failed attempt.
    expect({
      nodeId: retry.nodeId,
      role: retry.role,
      parentOccurrenceIds: retry.parentOccurrenceIds,
      parentOrchestratorRunId: retry.parentOrchestratorRunId,
      context: retry.context,
      resolvedInputBindings: retry.resolvedInputBindings,
      iteration: retry.iteration,
    }).toEqual({
      nodeId: failed.nodeId,
      role: failed.role,
      parentOccurrenceIds: failed.parentOccurrenceIds,
      parentOrchestratorRunId: failed.parentOrchestratorRunId,
      context: failed.context,
      resolvedInputBindings: failed.resolvedInputBindings,
      iteration: failed.iteration,
    });
    expect(retry).toMatchObject({
      attempt: 2,
      status: "ready",
      createdAtMs: 12,
      updatedAtMs: 12,
    });
    expect(retry.id).not.toBe(failed.id);
    expect(renderWorkflowOccurrencePrompt(run, retry)).toContain(
      "Selected plan:\nchosen plan",
    );
    // The retry owns a deep-cloned snapshot rather than aliases into the
    // historical attempt retained for audit/restart.
    expect(retry.parentOccurrenceIds).not.toBe(failed.parentOccurrenceIds);
    expect(retry.context).not.toBe(failed.context);
    expect(retry.resolvedInputBindings).not.toBe(failed.resolvedInputBindings);
    retry.parentOccurrenceIds.push(ids.end);
    expect(failed.parentOccurrenceIds).not.toContain(ids.end);
    for (const field of [
      "runtimeId",
      "sessionId",
      "sessionFile",
      "output",
      "error",
      "startedAtMs",
      "completedAtMs",
    ])
      expect(retry).not.toHaveProperty(field);
  });
  it("bounds a stored Worker output and its immutable handoff snapshot", () => {
    const source = "00000000-0000-4000-8000-000000000091";
    const target = "00000000-0000-4000-8000-000000000092";
    const definition: WorkflowRoleDefinition = {
      ...base,
      entryNodeId: source,
      nodes: [
        {
          id: source,
          name: "Source",
          role: "worker",
          config: { instructions: "source" },
        },
        {
          id: target,
          name: "Target",
          role: "worker",
          inputBindings: [{ sourceNodeId: source, sourceValue: "finalOutput" }],
          config: { instructions: "target" },
        },
      ],
      relationships: [
        {
          id: "00000000-0000-4000-8000-000000000093",
          from: source,
          to: { nodeId: target },
        },
      ],
    };
    let run = createWorkflowRoleRun(definition, "workspace", {}, 1);
    const occurrence = run.occurrences[0]!;
    run = startWorkflowOccurrence(run, occurrence.id, "source", undefined, 2);
    run = completeWorkflowOccurrence(run, occurrence.id, "x".repeat(32_001), 3);

    expect(run.occurrences[0]?.output).toHaveLength(32_000);
    expect(
      run.occurrences.find((item) => item.nodeId === target)
        ?.resolvedInputBindings?.[0]?.value,
    ).toHaveLength(32_000);
  });

  it("records an activated join as actionable when a selected conditional branch cannot supply one required Worker", () => {
    const choice = "00000000-0000-4000-8000-000000000101";
    const left = "00000000-0000-4000-8000-000000000102";
    const right = "00000000-0000-4000-8000-000000000103";
    const join = "00000000-0000-4000-8000-000000000104";
    const definition: WorkflowRoleDefinition = {
      ...base,
      entryNodeId: choice,
      nodes: [
        {
          id: choice,
          name: "Choose branch",
          role: "decider",
          config: { question: "Use the left branch?" },
        },
        {
          id: left,
          name: "Left",
          role: "worker",
          config: { instructions: "left" },
        },
        {
          id: right,
          name: "Right",
          role: "worker",
          config: { instructions: "right" },
        },
        {
          id: join,
          name: "Join",
          role: "worker",
          inputBindings: [
            { sourceNodeId: left, sourceValue: "finalOutput" },
            { sourceNodeId: right, sourceValue: "finalOutput" },
          ],
          config: { instructions: "combine" },
        },
      ],
      relationships: [
        {
          id: "00000000-0000-4000-8000-000000000105",
          from: choice,
          when: { equals: true },
          to: { nodeId: left },
        },
        {
          id: "00000000-0000-4000-8000-000000000106",
          from: choice,
          when: { equals: false },
          to: { nodeId: right },
        },
        {
          id: "00000000-0000-4000-8000-000000000107",
          from: left,
          to: { nodeId: join },
        },
        {
          id: "00000000-0000-4000-8000-000000000108",
          from: right,
          to: { nodeId: join },
        },
        {
          id: "00000000-0000-4000-8000-000000000109",
          from: join,
          to: { end: "done" },
        },
      ],
    };

    for (const [decision, selected, unavailable] of [
      [true, left, right],
      [false, right, left],
    ] as const) {
      let run = createWorkflowRoleRun(definition, "workspace", {}, 1);
      const decider = run.occurrences[0]!;
      run = startWorkflowOccurrence(run, decider.id, "decider", undefined, 2);
      run = completeWorkflowOccurrence(run, decider.id, decision, 3);
      const selectedOccurrence = run.occurrences.find(
        (item) => item.nodeId === selected,
      )!;
      run = startWorkflowOccurrence(
        run,
        selectedOccurrence.id,
        "worker",
        undefined,
        4,
      );
      run = completeWorkflowOccurrence(
        run,
        selectedOccurrence.id,
        "selected output",
        5,
      );

      expect(run.status).toBe("needsAttention");
      const failedJoin = run.occurrences.find((item) => item.nodeId === join)!;
      expect(failedJoin).toMatchObject({
        status: "failed",
        // An empty explicit snapshot is persisted as an unresolved obligation,
        // rather than allowing retry/prompt fallback to the selected parent.
        resolvedInputBindings: [],
        error: expect.stringContaining(unavailable),
      });
      expect(() => renderWorkflowOccurrencePrompt(run, failedJoin)).toThrow(
        "explicit input bindings are unresolved",
      );
      expect(() => retryWorkflowOccurrence(run, failedJoin.id, 6)).toThrow(
        "Workflow input bindings are still unresolved",
      );
      expect(run.occurrences.some((item) => item.nodeId === unavailable)).toBe(
        false,
      );
    }
  });

  it("records the same unavailable binding obligation after Human approval", () => {
    const approval = "00000000-0000-4000-8000-000000000111";
    const approved = "00000000-0000-4000-8000-000000000112";
    const rejected = "00000000-0000-4000-8000-000000000113";
    const join = "00000000-0000-4000-8000-000000000114";
    const definition: WorkflowRoleDefinition = {
      ...base,
      entryNodeId: approval,
      nodes: [
        {
          id: approval,
          name: "Approve",
          role: "human",
          config: { interaction: "approval", prompt: "Continue?" },
        },
        {
          id: approved,
          name: "Approved work",
          role: "worker",
          config: { instructions: "approved" },
        },
        {
          id: rejected,
          name: "Rejected work",
          role: "worker",
          config: { instructions: "rejected" },
        },
        {
          id: join,
          name: "Join",
          role: "worker",
          inputBindings: [
            { sourceNodeId: approved, sourceValue: "finalOutput" },
            { sourceNodeId: rejected, sourceValue: "finalOutput" },
          ],
          config: { instructions: "combine" },
        },
      ],
      relationships: [
        {
          id: "00000000-0000-4000-8000-000000000115",
          from: approval,
          when: { equals: true },
          to: { nodeId: approved },
        },
        {
          id: "00000000-0000-4000-8000-000000000116",
          from: approval,
          when: { equals: false },
          to: { nodeId: rejected },
        },
        {
          id: "00000000-0000-4000-8000-000000000117",
          from: approved,
          to: { nodeId: join },
        },
        {
          id: "00000000-0000-4000-8000-000000000118",
          from: rejected,
          to: { nodeId: join },
        },
      ],
    };
    let run = createWorkflowRoleRun(definition, "workspace", {}, 1);
    run = answerWorkflowHumanOccurrence(run, run.occurrences[0]!.id, true, 2);
    const selected = run.occurrences.find((item) => item.nodeId === approved)!;
    run = startWorkflowOccurrence(run, selected.id, "approved", undefined, 3);
    run = completeWorkflowOccurrence(run, selected.id, "approved output", 4);

    expect(run).toMatchObject({ status: "needsAttention" });
    expect(run.occurrences.find((item) => item.nodeId === join)).toMatchObject({
      status: "failed",
      error: expect.stringContaining(rejected),
    });

    const choiceDefinition = structuredClone(definition);
    const choiceNode = choiceDefinition.nodes.find(
      (item) => item.id === approval,
    );
    if (!choiceNode || choiceNode.role !== "human") throw new Error("fixture");
    choiceNode.config = {
      interaction: "choice",
      prompt: "Choose a branch",
      options: ["approved", "rejected"],
    };
    choiceDefinition.relationships = choiceDefinition.relationships.map(
      (relationship) =>
        relationship.from !== approval
          ? relationship
          : {
              ...relationship,
              when: {
                equals:
                  relationship.when?.equals === true ? "approved" : "rejected",
              },
            },
    );
    let choiceRun = createWorkflowRoleRun(choiceDefinition, "workspace", {}, 1);
    choiceRun = answerWorkflowHumanOccurrence(
      choiceRun,
      choiceRun.occurrences[0]!.id,
      "approved",
      2,
    );
    const choiceSelected = choiceRun.occurrences.find(
      (item) => item.nodeId === approved,
    )!;
    choiceRun = startWorkflowOccurrence(
      choiceRun,
      choiceSelected.id,
      "choice-approved",
      undefined,
      3,
    );
    choiceRun = completeWorkflowOccurrence(
      choiceRun,
      choiceSelected.id,
      "approved output",
      4,
    );
    expect(choiceRun).toMatchObject({ status: "needsAttention" });
    expect(
      choiceRun.occurrences.find((item) => item.nodeId === join),
    ).toMatchObject({
      status: "failed",
      error: expect.stringContaining(rejected),
    });
  });

  it("resolves fan-out Worker bindings from the routed container and persists their lineage", () => {
    const definition = fanoutDefinition("all");
    const after = definition.nodes.find((item) => item.id === ids.after);
    if (!after) throw new Error("fixture");
    after.inputBindings = [
      { sourceNodeId: ids.b, sourceValue: "finalOutput", label: "B" },
      { sourceNodeId: ids.a, sourceValue: "finalOutput", label: "A" },
    ];
    let run = createWorkflowRoleRun(definition, "workspace", {}, 1);
    const fan = run.occurrences[0]!;
    run = startWorkflowOrchestrator(run, fan.id, 2);
    const workers = readyWorkflowOccurrences(run);
    // Complete in the opposite configured order: the target follows its
    // declared binding order, not timing or persisted occurrence order.
    run = startWorkflowOccurrence(run, workers[1]!.id, "b", undefined, 3);
    run = completeWorkflowOccurrence(run, workers[1]!.id, "from B", 4);
    run = startWorkflowOccurrence(run, workers[0]!.id, "a", undefined, 5);
    run = completeWorkflowOccurrence(run, workers[0]!.id, "from A", 6);
    const target = run.occurrences.find((item) => item.nodeId === ids.after)!;
    expect(target.parentOccurrenceIds).toContain(fan.id);
    expect(target.resolvedInputBindings).toEqual([
      expect.objectContaining({
        sourceNodeId: ids.b,
        value: "from B",
        sourceOccurrenceId: workers[1]!.id,
      }),
      expect.objectContaining({
        sourceNodeId: ids.a,
        value: "from A",
        sourceOccurrenceId: workers[0]!.id,
      }),
    ]);
    const reordered = { ...run, occurrences: [...run.occurrences].reverse() };
    const started = startWorkflowOccurrence(
      reordered,
      target.id,
      "target",
      undefined,
      7,
    );
    const failed = failWorkflowOccurrence(started, target.id, "retry", 8);
    const retry = retryWorkflowOccurrence(failed, target.id, 9).occurrences.at(
      -1,
    )!;
    expect(retry.resolvedInputBindings).toEqual(target.resolvedInputBindings);
  });

  it("renders the configured first managed context without an Orchestrator output", () => {
    const definition = fanoutDefinition("all");
    const orchestrator = definition.nodes.find((node) => node.id === ids.fan);
    if (!orchestrator || orchestrator.role !== "orchestrator")
      throw new Error("fixture");
    orchestrator.config.input = "shared orchestration input";
    let run = createWorkflowRoleRun(definition, "workspace", {});
    run = startWorkflowOrchestrator(run, run.occurrences[0].id);
    const child = run.occurrences.find((item) => item.nodeId === ids.a);
    if (!child) throw new Error("fixture");
    expect(renderWorkflowOccurrencePrompt(run, child)).toContain(
      "shared orchestration input",
    );
    run = startWorkflowOccurrence(run, child.id, "child-runtime");
    run = failWorkflowOccurrence(run, child.id, "retry managed child");
    run = retryWorkflowOccurrence(run, child.id);
    const retry = run.occurrences.at(-1)!;
    expect(retry.context).toEqual(child.context);
    expect(renderWorkflowOccurrencePrompt(run, retry)).toContain(
      "shared orchestration input",
    );
  });

  it("captures an unbound Plan output for a Fan child and preserves it on retry", () => {
    const planOutput = "unique unbound Plan output for Fan context";
    const definition: WorkflowRoleDefinition = {
      ...base,
      entryNodeId: ids.plan,
      nodes: [
        {
          id: ids.plan,
          name: "Plan",
          role: "worker",
          config: { instructions: "plan" },
        },
        {
          id: ids.fan,
          name: "Fan",
          role: "orchestrator",
          // Intentionally no inputBindings: managedContext must capture the
          // routed Plan output from the Fan's parent occurrence instead.
          config: {
            mode: "fanout",
            agents: [ids.work],
            maxConcurrency: 1,
            completion: "all",
          },
        },
        {
          id: ids.work,
          name: "Work",
          role: "worker",
          managedBy: ids.fan,
          config: { instructions: "work" },
        },
      ],
      relationships: [
        { id: ids.planReview, from: ids.plan, to: { nodeId: ids.fan } },
      ],
    };
    let run = createWorkflowRoleRun(definition, "workspace", {}, 1);
    const plan = run.occurrences[0]!;
    run = startWorkflowOccurrence(run, plan.id, "plan", undefined, 2);
    run = completeWorkflowOccurrence(run, plan.id, planOutput, 3);
    const fan = readyWorkflowOccurrences(run)[0]!;
    expect(
      definition.nodes.find((item) => item.id === ids.fan),
    ).not.toHaveProperty("inputBindings");
    expect(fan.resolvedInputBindings).toBeUndefined();
    run = startWorkflowOrchestrator(run, fan.id, 4);
    const child = readyWorkflowOccurrences(run)[0]!;
    // The child's sole direct parent is the still-running Fan. If this test
    // passed via prompt-renderer fallback, Fan would need an output, which it
    // deliberately does not have.
    expect(
      run.occurrences.find((item) => item.id === fan.id)?.output,
    ).toBeUndefined();
    expect(child.parentOccurrenceIds).toEqual([fan.id]);
    expect(child.context).toEqual([planOutput]);
    expect(renderWorkflowOccurrencePrompt(run, child)).toContain(
      `Context:\n${planOutput}`,
    );

    run = startWorkflowOccurrence(run, child.id, "work", undefined, 5);
    run = failWorkflowOccurrence(run, child.id, "retry managed child", 6);
    run = retryWorkflowOccurrence(run, child.id, 7);
    const retry = run.occurrences.at(-1)!;
    expect(run.occurrences.find((item) => item.id === child.id)).toMatchObject({
      status: "skipped",
    });
    expect(retry).toMatchObject({
      attempt: 2,
      context: child.context,
      parentOccurrenceIds: child.parentOccurrenceIds,
      parentOrchestratorRunId: child.parentOrchestratorRunId,
      iteration: child.iteration,
    });
    expect(renderWorkflowOccurrencePrompt(run, retry)).toContain(
      `Context:\n${planOutput}`,
    );
  });

  it("passes an immutable bound source to fan-out and loop managed children", () => {
    const exercise = (mode: "fanout" | "loop") => {
      const orchestratorId = mode === "fanout" ? ids.fan : ids.loop;
      const definition: WorkflowRoleDefinition = {
        ...base,
        entryNodeId: ids.plan,
        nodes: [
          {
            id: ids.plan,
            name: "Plan",
            role: "worker",
            config: { instructions: "plan" },
          },
          {
            id: orchestratorId,
            name: mode,
            role: "orchestrator",
            inputBindings: [
              { sourceNodeId: ids.plan, sourceValue: "finalOutput" },
            ],
            config:
              mode === "fanout"
                ? {
                    mode: "fanout",
                    agents: [ids.work],
                    maxConcurrency: 1,
                    completion: "all",
                  }
                : {
                    mode: "loop",
                    agents: [ids.work],
                    decider: ids.ready,
                    maxIterations: 2,
                  },
          },
          {
            id: ids.work,
            name: "Work",
            role: "worker",
            managedBy: orchestratorId,
            config: { instructions: "work" },
          },
          ...(mode === "loop"
            ? [
                {
                  id: ids.ready,
                  name: "Ready",
                  role: "decider" as const,
                  managedBy: orchestratorId,
                  config: { question: "ready?" },
                },
              ]
            : []),
        ],
        relationships: [
          {
            id: ids.planReview,
            from: ids.plan,
            to: { nodeId: orchestratorId },
          },
        ],
      };
      let run = createWorkflowRoleRun(definition, "workspace", {}, 1);
      const plan = run.occurrences[0]!;
      run = startWorkflowOccurrence(run, plan.id, "plan", undefined, 2);
      run = completeWorkflowOccurrence(run, plan.id, `${mode} source`, 3);
      const orchestrator = readyWorkflowOccurrences(run)[0]!;
      expect(orchestrator.resolvedInputBindings?.[0]?.value).toBe(
        `${mode} source`,
      );
      run = startWorkflowOrchestrator(run, orchestrator.id, 4);
      const child = readyWorkflowOccurrences(run)[0]!;
      expect(renderWorkflowOccurrencePrompt(run, child)).toContain(
        `${mode} source`,
      );
      run = startWorkflowOccurrence(
        run,
        child.id,
        `${mode}-child`,
        undefined,
        5,
      );
      run = failWorkflowOccurrence(run, child.id, "retry managed child", 6);
      run = retryWorkflowOccurrence(run, child.id, 7);
      const retry = run.occurrences.at(-1)!;
      expect(retry.context).toEqual(child.context);
      expect(renderWorkflowOccurrencePrompt(run, retry)).toContain(
        `${mode} source`,
      );
    };
    exercise("fanout");
    exercise("loop");
  });

  it("resolves a managed loop-decider binding in its owning iteration", () => {
    const definition: WorkflowRoleDefinition = {
      ...base,
      entryNodeId: ids.loop,
      nodes: [
        {
          id: ids.loop,
          name: "Loop",
          role: "orchestrator",
          config: {
            mode: "loop",
            agents: [ids.work],
            decider: ids.ready,
            maxIterations: 2,
          },
        },
        {
          id: ids.work,
          name: "Work",
          role: "worker",
          managedBy: ids.loop,
          config: { instructions: "work" },
        },
        {
          id: ids.ready,
          name: "Ready",
          role: "decider",
          managedBy: ids.loop,
          inputBindings: [
            {
              sourceNodeId: ids.work,
              sourceValue: "finalOutput",
              label: "Work",
            },
          ],
          config: { question: "ready?" },
        },
      ],
      relationships: [],
    };
    let run = createWorkflowRoleRun(definition, "workspace", {}, 1);
    const loop = run.occurrences[0]!;
    run = startWorkflowOrchestrator(run, loop.id, 2);
    const work = readyWorkflowOccurrences(run)[0]!;
    run = startWorkflowOccurrence(run, work.id, "work", undefined, 3);
    run = completeWorkflowOccurrence(run, work.id, "iteration one", 4);
    const decider = readyWorkflowOccurrences(run)[0]!;
    expect(decider.resolvedInputBindings).toEqual([
      {
        sourceNodeId: ids.work,
        sourceValue: "finalOutput",
        label: "Work",
        value: "iteration one",
        sourceOccurrenceId: work.id,
      },
    ]);
    expect(decider.parentOccurrenceIds).toContain(work.id);
    expect(renderWorkflowOccurrencePrompt(run, decider)).toContain(
      "Work:\niteration one",
    );
  });

  it("retains the saved Pi session file on a running occurrence", () => {
    const definition: WorkflowRoleDefinition = {
      ...base,
      entryNodeId: ids.worker,
      nodes: [
        {
          id: ids.worker,
          name: "Worker",
          role: "worker",
          config: { instructions: "do" },
        },
      ],
      relationships: [
        { id: ids.end, from: ids.worker, to: { end: "completed" } },
      ],
    };
    let run = createWorkflowRoleRun(definition, "workspace");
    run = startWorkflowOccurrence(
      run,
      run.occurrences[0].id,
      "runtime",
      "session",
      2,
      "/tmp/workflow-session.jsonl",
    );
    expect(run.occurrences[0]).toMatchObject({
      runtimeId: "runtime",
      sessionId: "session",
      sessionFile: "/tmp/workflow-session.jsonl",
    });
  });

  it("keeps sessionFile but removes the live runtime when an occurrence closes", () => {
    const definition: WorkflowRoleDefinition = {
      ...base,
      entryNodeId: ids.worker,
      nodes: [
        {
          id: ids.worker,
          name: "Worker",
          role: "worker",
          config: { instructions: "do" },
        },
      ],
      relationships: [
        { id: ids.end, from: ids.worker, to: { end: "completed" } },
      ],
    };
    const start = () => {
      let run = createWorkflowRoleRun(definition, "workspace");
      return startWorkflowOccurrence(
        run,
        run.occurrences[0].id,
        "runtime",
        "session",
        2,
        "/tmp/workflow-session.jsonl",
      );
    };

    const completedStart = start();
    const completed = completeWorkflowOccurrence(
      completedStart,
      completedStart.occurrences[0].id,
      "done",
    );
    expect(completed.occurrences[0]).toMatchObject({
      sessionFile: "/tmp/workflow-session.jsonl",
    });
    expect(completed.occurrences[0]).not.toHaveProperty("runtimeId");

    const failedStart = start();
    const failed = failWorkflowOccurrence(
      failedStart,
      failedStart.occurrences[0].id,
      "failed",
    );
    expect(failed.occurrences[0]).toMatchObject({
      sessionFile: "/tmp/workflow-session.jsonl",
    });
    expect(failed.occurrences[0]).not.toHaveProperty("runtimeId");

    const stopped = stopWorkflowRoleRun(start());
    expect(stopped.occurrences[0]).toMatchObject({
      status: "cancelled",
      sessionFile: "/tmp/workflow-session.jsonl",
    });
    expect(stopped.occurrences[0]).not.toHaveProperty("runtimeId");
  });

  it("supersedes a failed attempt so a retry can complete the run", () => {
    const definition: WorkflowRoleDefinition = {
      ...base,
      entryNodeId: ids.worker,
      nodes: [
        {
          id: ids.worker,
          name: "Worker",
          role: "worker",
          config: { instructions: "do" },
        },
      ],
      relationships: [
        { id: ids.end, from: ids.worker, to: { end: "completed" } },
      ],
    };
    let run = createWorkflowRoleRun(definition, "workspace");
    run = startWorkflowOccurrence(run, run.occurrences[0].id, "runtime");
    run = failWorkflowOccurrence(run, run.occurrences[0].id, "failed");
    run = retryWorkflowOccurrence(run, run.occurrences[0].id);
    const retry = run.occurrences.at(-1)!;
    run = startWorkflowOccurrence(run, retry.id, "retry-runtime");
    run = completeWorkflowOccurrence(run, retry.id, "done");
    expect(run.status).toBe("completed");
    expect(run.occurrences[0].status).toBe("skipped");
  });

  it("completes a fan-out after a failed child succeeds on retry", () => {
    const definition = fanoutDefinition("all");
    definition.nodes = definition.nodes.filter((item) => item.id !== ids.after);
    definition.relationships = [
      { id: ids.end, from: ids.fan, to: { end: "done" } },
    ];
    let run = createWorkflowRoleRun(definition, "workspace", {}, 1);
    const fan = run.occurrences[0]!;
    run = startWorkflowOrchestrator(run, fan.id, 2);
    const [a, b] = readyWorkflowOccurrences(run);
    run = startWorkflowOccurrence(run, a!.id, "a", undefined, 3);
    run = startWorkflowOccurrence(run, b!.id, "b", undefined, 4);
    run = failWorkflowOccurrence(run, a!.id, "first attempt failed", 5);
    expect(run).toMatchObject({ status: "needsAttention" });

    run = retryWorkflowOccurrence(run, a!.id, 6);
    const retry = run.occurrences.at(-1)!;
    expect(run.occurrences.find((item) => item.id === a!.id)).toMatchObject({
      attempt: 1,
      status: "skipped",
      error: "first attempt failed",
    });
    run = completeWorkflowOccurrence(run, b!.id, "B", 7);
    run = startWorkflowOccurrence(run, retry.id, "a-retry", undefined, 8);
    run = completeWorkflowOccurrence(run, retry.id, "A retry", 9);

    expect(run.occurrences.find((item) => item.id === fan.id)).toMatchObject({
      status: "completed",
      output: ["B", "A retry"],
    });
    expect(run).toMatchObject({ status: "completed", terminalOutcome: "done" });
  });

  it("requires every current all-fan-out child to succeed after retry", () => {
    const definition = fanoutDefinition("all");
    definition.nodes = definition.nodes.filter((item) => item.id !== ids.after);
    definition.relationships = [
      { id: ids.end, from: ids.fan, to: { end: "done" } },
    ];
    let run = createWorkflowRoleRun(definition, "workspace", {}, 1);
    const fan = run.occurrences[0]!;
    run = startWorkflowOrchestrator(run, fan.id, 2);
    const [a, b] = readyWorkflowOccurrences(run);
    run = startWorkflowOccurrence(run, a!.id, "a", undefined, 3);
    run = startWorkflowOccurrence(run, b!.id, "b", undefined, 4);
    run = failWorkflowOccurrence(run, a!.id, "a failed", 5);
    run = failWorkflowOccurrence(run, b!.id, "b failed", 6);
    expect(run).toMatchObject({ status: "needsAttention" });

    run = retryWorkflowOccurrence(run, a!.id, 7);
    const aRetry = run.occurrences.at(-1)!;
    run = startWorkflowOccurrence(run, aRetry.id, "a-retry", undefined, 8);
    run = completeWorkflowOccurrence(run, aRetry.id, "A retry", 9);

    expect(run.occurrences.find((item) => item.id === fan.id)).toMatchObject({
      status: "running",
    });
    expect(run).toMatchObject({ status: "needsAttention" });
    expect(run.terminalOutcome).toBeUndefined();
    expect(run.occurrences.find((item) => item.id === b!.id)).toMatchObject({
      status: "failed",
      error: "b failed",
    });

    run = retryWorkflowOccurrence(run, b!.id, 10);
    const bRetry = run.occurrences.at(-1)!;
    run = startWorkflowOccurrence(run, bRetry.id, "b-retry", undefined, 11);
    run = completeWorkflowOccurrence(run, bRetry.id, "B retry", 12);

    expect(run.occurrences.find((item) => item.id === fan.id)).toMatchObject({
      status: "completed",
      output: ["A retry", "B retry"],
    });
    expect(run).toMatchObject({ status: "completed", terminalOutcome: "done" });
    expect(
      run.occurrences
        .filter((item) => item.parentOrchestratorRunId === fan.id)
        .map((item) => [
          item.nodeId,
          item.attempt,
          item.status,
          item.output,
          item.error,
        ]),
    ).toEqual([
      [ids.a, 1, "skipped", undefined, "a failed"],
      [ids.b, 1, "skipped", undefined, "b failed"],
      [ids.a, 2, "completed", "A retry", undefined],
      [ids.b, 2, "completed", "B retry", undefined],
    ]);
  });

  it("promotes an older queued all-fan-out sibling before its retry", () => {
    const definition = fanoutDefinition("all", 1);
    definition.nodes = definition.nodes.filter((item) => item.id !== ids.after);
    definition.relationships = [
      { id: ids.end, from: ids.fan, to: { end: "done" } },
    ];
    let run = createWorkflowRoleRun(definition, "workspace", {}, 1);
    const fan = run.occurrences[0]!;
    run = startWorkflowOrchestrator(run, fan.id, 2);
    const a = readyWorkflowOccurrences(run)[0]!;
    const b = run.occurrences.find((item) => item.nodeId === ids.b)!;
    expect(b.status).toBe("queued");

    run = startWorkflowOccurrence(run, a.id, "a", undefined, 3);
    run = failWorkflowOccurrence(run, a.id, "a failed", 4);
    expect(run.occurrences.find((item) => item.id === fan.id)).toMatchObject({
      status: "failed",
    });
    expect(run.occurrences.find((item) => item.id === b.id)).toMatchObject({
      status: "queued",
    });

    run = retryWorkflowOccurrence(run, a.id, 5);
    const retry = run.occurrences.at(-1)!;
    expect(run.occurrences.find((item) => item.id === fan.id)).toMatchObject({
      status: "running",
    });
    expect(run.occurrences.find((item) => item.id === b.id)).toMatchObject({
      status: "ready",
    });
    expect(retry).toMatchObject({ attempt: 2, status: "queued" });
    expect(() =>
      startWorkflowOccurrence(run, retry.id, "retry-too-early", undefined, 6),
    ).toThrow("Only ready Worker or Decider occurrences may own Pi sessions.");

    run = startWorkflowOccurrence(run, b.id, "b", undefined, 6);
    run = completeWorkflowOccurrence(run, b.id, "B", 7);
    expect(run.occurrences.find((item) => item.id === retry.id)).toMatchObject({
      status: "ready",
    });
    run = startWorkflowOccurrence(run, retry.id, "a-retry", undefined, 8);
    run = completeWorkflowOccurrence(run, retry.id, "A retry", 9);

    expect(run.occurrences.find((item) => item.id === fan.id)).toMatchObject({
      status: "completed",
      output: ["B", "A retry"],
    });
    expect(run).toMatchObject({ status: "completed", terminalOutcome: "done" });
    expect(
      run.occurrences
        .filter((item) => item.parentOrchestratorRunId === fan.id)
        .map((item) => [item.attempt, item.status, item.output, item.error]),
    ).toEqual([
      [1, "skipped", undefined, "a failed"],
      [1, "completed", "B", undefined],
      [2, "completed", "A retry", undefined],
    ]);
  });

  it("keeps a retried fan-out any child outstanding beside a failed sibling", () => {
    let run = createWorkflowRoleRun(
      fanoutDefinition("any"),
      "workspace",
      {},
      1,
    );
    run = startWorkflowOrchestrator(run, run.occurrences[0]!.id, 2);
    const [a, b] = readyWorkflowOccurrences(run);
    run = startWorkflowOccurrence(run, a!.id, "a", undefined, 3);
    run = startWorkflowOccurrence(run, b!.id, "b", undefined, 4);
    run = failWorkflowOccurrence(run, a!.id, "a failed", 5);
    run = retryWorkflowOccurrence(run, a!.id, 6);
    const retry = run.occurrences.at(-1)!;
    run = failWorkflowOccurrence(run, b!.id, "b failed", 7);

    expect(
      run.occurrences.find((item) => item.nodeId === ids.fan),
    ).toMatchObject({ status: "running" });
    expect(run.status).toBe("running");
    run = startWorkflowOccurrence(run, retry.id, "a-retry", undefined, 8);
    run = completeWorkflowOccurrence(run, retry.id, "A retry", 9);

    expect(
      run.occurrences.find((item) => item.nodeId === ids.fan),
    ).toMatchObject({ status: "completed", output: ["A retry"] });
    expect(run.status).toBe("waiting");
  });

  it("keeps an older queued any-fan-out sibling ahead of its retry", () => {
    const definition = fanoutDefinition("any", 1);
    definition.nodes = definition.nodes.filter((item) => item.id !== ids.after);
    definition.relationships = [
      { id: ids.end, from: ids.fan, to: { end: "done" } },
    ];
    let run = createWorkflowRoleRun(definition, "workspace", {}, 1);
    const fan = run.occurrences[0]!;
    run = startWorkflowOrchestrator(run, fan.id, 2);
    const a = readyWorkflowOccurrences(run)[0]!;
    const b = run.occurrences.find((item) => item.nodeId === ids.b)!;
    const activeChildren = () =>
      run.occurrences.filter(
        (item) =>
          item.parentOrchestratorRunId === fan.id &&
          ["ready", "running"].includes(item.status),
      );

    run = startWorkflowOccurrence(run, a.id, "a", undefined, 3);
    run = failWorkflowOccurrence(run, a.id, "a failed", 4);
    expect(activeChildren()).toEqual([
      expect.objectContaining({ id: b.id, status: "ready" }),
    ]);

    run = retryWorkflowOccurrence(run, a.id, 5);
    const retry = run.occurrences.at(-1)!;
    expect(retry).toMatchObject({ attempt: 2, status: "queued" });
    expect(activeChildren()).toEqual([
      expect.objectContaining({ id: b.id, status: "ready" }),
    ]);
    expect(() =>
      startWorkflowOccurrence(run, retry.id, "retry-too-early", undefined, 6),
    ).toThrow("Only ready Worker or Decider occurrences may own Pi sessions.");

    run = startWorkflowOccurrence(run, b.id, "b", undefined, 6);
    run = failWorkflowOccurrence(run, b.id, "b failed", 7);
    expect(activeChildren()).toEqual([
      expect.objectContaining({ id: retry.id, status: "ready" }),
    ]);
    run = startWorkflowOccurrence(run, retry.id, "a-retry", undefined, 8);
    run = completeWorkflowOccurrence(run, retry.id, "A retry", 9);

    expect(run.occurrences.find((item) => item.id === fan.id)).toMatchObject({
      status: "completed",
      output: ["A retry"],
    });
    expect(run).toMatchObject({ status: "completed", terminalOutcome: "done" });
    expect(
      run.occurrences
        .filter((item) => item.parentOrchestratorRunId === fan.id)
        .map((item) => [item.attempt, item.status, item.output, item.error]),
    ).toEqual([
      [1, "skipped", undefined, "a failed"],
      [1, "failed", undefined, "b failed"],
      [2, "completed", "A retry", undefined],
    ]);
  });

  it("does not reopen a completed any-fan-out owner for a late sibling retry", () => {
    const definition = fanoutDefinition("any");
    let run = createWorkflowRoleRun(definition, "workspace", {}, 1);
    const fan = run.occurrences[0]!;
    run = startWorkflowOrchestrator(run, fan.id, 2);
    const [a, b] = readyWorkflowOccurrences(run);
    run = startWorkflowOccurrence(run, a!.id, "a", undefined, 3);
    run = startWorkflowOccurrence(run, b!.id, "b", undefined, 4);
    run = completeWorkflowOccurrence(run, a!.id, "A", 5);
    run = failWorkflowOccurrence(run, b!.id, "b failed", 6);

    expect(run.occurrences.find((item) => item.id === fan.id)).toMatchObject({
      status: "completed",
      output: ["A"],
    });
    const occurrenceCount = run.occurrences.length;
    expect(() => retryWorkflowOccurrence(run, b!.id, 7)).toThrow(
      "Cannot retry a child after its fan-out owner completed.",
    );
    expect(run.occurrences).toHaveLength(occurrenceCount);
    expect(run.occurrences.find((item) => item.id === fan.id)).toMatchObject({
      status: "completed",
      output: ["A"],
    });
  });

  it("fails fan-out any when its retried logical worker also fails", () => {
    let run = createWorkflowRoleRun(
      fanoutDefinition("any"),
      "workspace",
      {},
      1,
    );
    run = startWorkflowOrchestrator(run, run.occurrences[0]!.id, 2);
    const [a, b] = readyWorkflowOccurrences(run);
    run = startWorkflowOccurrence(run, a!.id, "a", undefined, 3);
    run = startWorkflowOccurrence(run, b!.id, "b", undefined, 4);
    run = failWorkflowOccurrence(run, a!.id, "a failed", 5);
    run = retryWorkflowOccurrence(run, a!.id, 6);
    const retry = run.occurrences.at(-1)!;
    run = failWorkflowOccurrence(run, b!.id, "b failed", 7);
    run = startWorkflowOccurrence(run, retry.id, "a-retry", undefined, 8);
    run = failWorkflowOccurrence(run, retry.id, "retry failed", 9);

    expect(
      run.occurrences.find((item) => item.nodeId === ids.fan),
    ).toMatchObject({ status: "failed" });
    expect(run.status).toBe("needsAttention");
  });

  it("uses only a successful retry to advance a loop worker", () => {
    const definition: WorkflowRoleDefinition = {
      ...base,
      entryNodeId: ids.loop,
      nodes: [
        {
          id: ids.loop,
          name: "Loop",
          role: "orchestrator",
          config: {
            mode: "loop",
            agents: [ids.work],
            decider: ids.ready,
            maxIterations: 1,
          },
        },
        {
          id: ids.work,
          name: "Work",
          role: "worker",
          managedBy: ids.loop,
          config: { instructions: "work" },
        },
        {
          id: ids.ready,
          name: "Ready",
          role: "decider",
          managedBy: ids.loop,
          config: { question: "ready?" },
        },
      ],
      relationships: [{ id: ids.end, from: ids.loop, to: { end: "done" } }],
    };
    let run = createWorkflowRoleRun(definition, "workspace", {}, 1);
    const loop = run.occurrences[0]!;
    run = startWorkflowOrchestrator(run, loop.id, 2);
    const first = readyWorkflowOccurrences(run)[0]!;
    run = startWorkflowOccurrence(run, first.id, "work", undefined, 3);
    run = failWorkflowOccurrence(run, first.id, "first attempt failed", 4);
    run = retryWorkflowOccurrence(run, first.id, 5);
    const retry = run.occurrences.at(-1)!;
    run = startWorkflowOccurrence(run, retry.id, "work-retry", undefined, 6);
    run = completeWorkflowOccurrence(run, retry.id, "retry output", 7);

    expect(run.occurrences.find((item) => item.id === first.id)?.status).toBe(
      "skipped",
    );
    const decider = readyWorkflowOccurrences(run)[0]!;
    expect(decider).toMatchObject({ role: "decider", iteration: 1 });
    run = startWorkflowOccurrence(run, decider.id, "decider", undefined, 8);
    run = completeWorkflowOccurrence(run, decider.id, true, 9);
    expect(run.occurrences.find((item) => item.id === loop.id)).toMatchObject({
      status: "completed",
      output: ["retry output"],
    });
    expect(run).toMatchObject({ status: "completed", terminalOutcome: "done" });
  });

  it("resumes a stopped run with a cancelled managed child retry", () => {
    const context = "stopped managed child context";
    const definition = fanoutDefinition("all");
    const fanNode = definition.nodes.find((item) => item.id === ids.fan);
    if (!fanNode || fanNode.role !== "orchestrator") throw new Error("fixture");
    fanNode.config.input = context;
    let run = createWorkflowRoleRun(definition, "workspace", {}, 1);
    const fan = run.occurrences[0]!;
    run = startWorkflowOrchestrator(run, fan.id, 2);
    const child = readyWorkflowOccurrences(run)[0]!;
    run = startWorkflowOccurrence(run, child.id, "work", undefined, 3);
    run = stopWorkflowRoleRun(run, 4);
    expect(run).toMatchObject({ status: "stopped", completedAtMs: 4 });

    run = retryWorkflowOccurrence(run, child.id, 5);
    const original = run.occurrences.find((item) => item.id === child.id)!;
    const retry = run.occurrences.at(-1)!;
    expect(original).toMatchObject({ status: "skipped", attempt: 1 });
    expect(retry).toMatchObject({
      status: "ready",
      attempt: 2,
      context: [context],
      parentOccurrenceIds: child.parentOccurrenceIds,
      parentOrchestratorRunId: child.parentOrchestratorRunId,
      iteration: child.iteration,
    });
    expect(renderWorkflowOccurrencePrompt(run, retry)).toContain(
      `Context:\n${context}`,
    );
    expect(run).toMatchObject({ status: "running" });
    expect(run.completedAtMs).toBeUndefined();
    expect(readyWorkflowOccurrences(run)).toEqual([retry]);
    expect(retry.runtimeId).toBeUndefined();
    expect(retry.sessionId).toBeUndefined();
    expect(retry.sessionFile).toBeUndefined();
  });

  it("resumes every stopped all-fan-out child and completes from current retries", () => {
    const definition = fanoutDefinition("all");
    definition.nodes = definition.nodes.filter((item) => item.id !== ids.after);
    definition.relationships = [
      { id: ids.end, from: ids.fan, to: { end: "done" } },
    ];
    let run = createWorkflowRoleRun(definition, "workspace", {}, 1);
    const fan = run.occurrences[0]!;
    run = startWorkflowOrchestrator(run, fan.id, 2);
    const [a, b] = readyWorkflowOccurrences(run);
    run = startWorkflowOccurrence(run, a!.id, "a", undefined, 3);
    run = stopWorkflowRoleRun(run, 4);
    expect(run).toMatchObject({ status: "stopped", completedAtMs: 4 });
    expect(
      run.occurrences
        .filter((item) => item.parentOrchestratorRunId === fan.id)
        .map((item) => [item.id, item.attempt, item.status]),
    ).toEqual([
      [a!.id, 1, "cancelled"],
      [b!.id, 1, "cancelled"],
    ]);

    run = retryWorkflowOccurrence(run, a!.id, 5);
    run = retryWorkflowOccurrence(run, b!.id, 6);
    const aRetry = run.occurrences.find(
      (item) => item.nodeId === ids.a && item.attempt === 2,
    )!;
    const bRetry = run.occurrences.find(
      (item) => item.nodeId === ids.b && item.attempt === 2,
    )!;
    expect(run).toMatchObject({ status: "running", completedAtMs: undefined });
    expect(readyWorkflowOccurrences(run)).toEqual([aRetry, bRetry]);

    run = startWorkflowOccurrence(run, aRetry.id, "a-retry", undefined, 7);
    run = completeWorkflowOccurrence(run, aRetry.id, "A retry", 8);
    run = startWorkflowOccurrence(run, bRetry.id, "b-retry", undefined, 9);
    run = completeWorkflowOccurrence(run, bRetry.id, "B retry", 10);

    expect(run.occurrences.find((item) => item.id === fan.id)).toMatchObject({
      status: "completed",
      output: ["A retry", "B retry"],
    });
    expect(
      run.occurrences
        .filter((item) => item.parentOrchestratorRunId === fan.id)
        .map((item) => [item.attempt, item.status, item.output]),
    ).toEqual([
      [1, "skipped", undefined],
      [1, "skipped", undefined],
      [2, "completed", "A retry"],
      [2, "completed", "B retry"],
    ]);
    expect(run).toMatchObject({ status: "completed", terminalOutcome: "done" });
  });

  it("advances a stopped loop exactly once from its current worker retry", () => {
    const definition: WorkflowRoleDefinition = {
      ...base,
      entryNodeId: ids.loop,
      nodes: [
        {
          id: ids.loop,
          name: "Loop",
          role: "orchestrator",
          config: {
            mode: "loop",
            agents: [ids.work],
            decider: ids.ready,
            maxIterations: 1,
          },
        },
        {
          id: ids.work,
          name: "Work",
          role: "worker",
          managedBy: ids.loop,
          config: { instructions: "work" },
        },
        {
          id: ids.ready,
          name: "Ready",
          role: "decider",
          managedBy: ids.loop,
          config: { question: "ready?" },
        },
      ],
      relationships: [{ id: ids.end, from: ids.loop, to: { end: "done" } }],
    };
    let run = createWorkflowRoleRun(definition, "workspace", {}, 1);
    const loop = run.occurrences[0]!;
    run = startWorkflowOrchestrator(run, loop.id, 2);
    const first = readyWorkflowOccurrences(run)[0]!;
    run = startWorkflowOccurrence(run, first.id, "work", undefined, 3);
    run = stopWorkflowRoleRun(run, 4);
    expect(run.occurrences.find((item) => item.id === first.id)).toMatchObject({
      status: "cancelled",
      attempt: 1,
    });

    run = retryWorkflowOccurrence(run, first.id, 5);
    const retry = run.occurrences.at(-1)!;
    run = startWorkflowOccurrence(run, retry.id, "work-retry", undefined, 6);
    run = completeWorkflowOccurrence(run, retry.id, "retry output", 7);

    const deciders = readyWorkflowOccurrences(run).filter(
      (item) => item.role === "decider",
    );
    expect(deciders).toHaveLength(1);
    const decider = deciders[0]!;
    run = startWorkflowOccurrence(run, decider.id, "decider", undefined, 8);
    run = completeWorkflowOccurrence(run, decider.id, true, 9);

    expect(run.occurrences.find((item) => item.id === loop.id)).toMatchObject({
      status: "completed",
      output: ["retry output"],
    });
    expect(
      run.occurrences
        .filter((item) => item.parentOrchestratorRunId === loop.id)
        .filter((item) => item.role === "worker")
        .map((item) => [item.attempt, item.status, item.output]),
    ).toEqual([
      [1, "skipped", undefined],
      [2, "completed", "retry output"],
    ]);
    expect(run).toMatchObject({ status: "completed", terminalOutcome: "done" });
  });

  it("enforces persisted maxAttempts while retaining the failed attempt for projection", () => {
    const definition: WorkflowRoleDefinition = {
      ...base,
      entryNodeId: ids.worker,
      nodes: [
        {
          id: ids.worker,
          name: "Worker",
          role: "worker",
          config: { instructions: "do" },
          execution: { maxAttempts: 2 },
        },
      ],
      relationships: [],
    };
    let run = createWorkflowRoleRun(definition, "workspace");
    run = startWorkflowOccurrence(run, run.occurrences[0]!.id, "runtime");
    run = failWorkflowOccurrence(run, run.occurrences[0]!.id, "failed");
    run = retryWorkflowOccurrence(run, run.occurrences[0]!.id);
    const retry = run.occurrences.at(-1)!;
    run = startWorkflowOccurrence(run, retry.id, "retry-runtime");
    run = failWorkflowOccurrence(run, retry.id, "failed again");
    expect(() => retryWorkflowOccurrence(run, retry.id)).toThrow(
      "Retry budget exhausted after 2 attempts.",
    );
  });

  it("uses the highest persisted logical attempt for malformed legacy retry history", () => {
    const definition: WorkflowRoleDefinition = {
      ...base,
      entryNodeId: ids.worker,
      nodes: [
        {
          id: ids.worker,
          name: "Worker",
          role: "worker",
          config: { instructions: "do" },
          execution: { maxAttempts: 3 },
        },
      ],
      relationships: [],
    };
    const initial = createWorkflowRoleRun(definition, "workspace", {}, 1);
    const first = { ...initial.occurrences[0]!, status: "failed" as const };
    const legacySecond = {
      ...first,
      id: "00000000-0000-4000-8000-000000000099",
      attempt: 2,
      status: "cancelled" as const,
      createdAtMs: 2,
    };
    const malformed = { ...initial, occurrences: [first, legacySecond] };
    expect(() => retryWorkflowOccurrence(malformed, first.id)).toThrow(
      "Only the latest workflow occurrence attempt may retry.",
    );
    const retried = retryWorkflowOccurrence(malformed, legacySecond.id, 3);
    expect(retried.occurrences.at(-1)).toMatchObject({
      attempt: 3,
      status: "ready",
    });
    const exhausted = {
      ...retried,
      occurrences: retried.occurrences.map((item) =>
        item.attempt === 3 ? { ...item, status: "failed" as const } : item,
      ),
    };
    expect(() =>
      retryWorkflowOccurrence(exhausted, exhausted.occurrences.at(-1)!.id),
    ).toThrow("Retry budget exhausted after 3 attempts.");
  });

  it("records named terminal outcomes without treating rejection as a failure", () => {
    const definition: WorkflowRoleDefinition = {
      ...base,
      entryNodeId: ids.worker,
      nodes: [
        {
          id: ids.worker,
          name: "Worker",
          role: "worker",
          config: { instructions: "do" },
        },
      ],
      relationships: [
        { id: ids.end, from: ids.worker, to: { end: "rejected" } },
      ],
    };
    let run = createWorkflowRoleRun(definition, "workspace");
    const occurrence = run.occurrences[0];
    run = startWorkflowOccurrence(run, occurrence.id, "runtime", "session");
    run = completeWorkflowOccurrence(run, occurrence.id, "done");
    expect(run).toMatchObject({
      status: "completed",
      terminalOutcome: "rejected",
    });
  });

  it("maps only the stopped terminal outcome to stopped", () => {
    const definition: WorkflowRoleDefinition = {
      ...base,
      entryNodeId: ids.worker,
      nodes: [
        {
          id: ids.worker,
          name: "Worker",
          role: "worker",
          config: { instructions: "do" },
        },
      ],
      relationships: [
        { id: ids.end, from: ids.worker, to: { end: "stopped" } },
      ],
    };
    let run = createWorkflowRoleRun(definition, "workspace");
    run = startWorkflowOccurrence(
      run,
      run.occurrences[0].id,
      "runtime",
      "session",
    );
    run = completeWorkflowOccurrence(run, run.occurrences[0].id, "done");
    expect(run).toMatchObject({
      status: "stopped",
      terminalOutcome: "stopped",
    });
  });
  it("cancels every residual occurrence for graph-directed stopped only", () => {
    const definition: WorkflowRoleDefinition = {
      ...base,
      entryNodeId: ids.worker,
      nodes: [
        {
          id: ids.worker,
          name: "Stopping worker",
          role: "worker",
          config: { instructions: "stop" },
        },
        {
          id: ids.c,
          name: "Sibling worker",
          role: "worker",
          config: { instructions: "sibling" },
        },
        {
          id: ids.after,
          name: "Sibling human",
          role: "human",
          config: { interaction: "input", prompt: "approve" },
        },
      ],
      relationships: [
        { id: ids.plan, from: ids.worker, to: { nodeId: ids.c } },
        { id: ids.review, from: ids.worker, to: { nodeId: ids.after } },
        { id: ids.end, from: ids.worker, to: { end: "stopped" } },
      ],
    };
    let run = createWorkflowRoleRun(definition, "workspace", {}, 1);
    const source = run.occurrences[0]!;
    run = {
      ...run,
      occurrences: [
        source,
        {
          ...source,
          id: ids.c,
          nodeId: ids.c,
          status: "running",
          runtimeId: "sibling-runtime",
        },
        {
          ...source,
          id: ids.after,
          nodeId: ids.after,
          role: "human",
          status: "waitingHuman",
        },
      ],
    };
    run = startWorkflowOccurrence(
      run,
      source.id,
      "source-runtime",
      "session",
      2,
    );
    run = completeWorkflowOccurrence(run, source.id, "source output", 3);
    expect(run.status).toBe("stopped");
    expect(run.occurrences.find((item) => item.id === source.id)).toMatchObject(
      {
        status: "completed",
        output: "source output",
      },
    );
    expect(run.occurrences.filter((item) => item.id !== source.id)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: ids.c, status: "cancelled" }),
        expect.objectContaining({ id: ids.after, status: "cancelled" }),
      ]),
    );
    expect(
      run.occurrences.find((item) => item.id === ids.c),
    ).not.toHaveProperty("runtimeId");
  });

  it("uses boolean deciders and records each bounded loop occurrence", () => {
    const definition: WorkflowRoleDefinition = {
      ...base,
      entryNodeId: ids.loop,
      nodes: [
        {
          id: ids.loop,
          name: "Loop",
          role: "orchestrator",
          config: {
            mode: "loop",
            agents: [ids.work],
            decider: ids.ready,
            maxIterations: 2,
            input: "loop shared context",
          },
        },
        {
          id: ids.work,
          name: "Work",
          role: "worker",
          managedBy: ids.loop,
          config: { instructions: "work" },
        },
        {
          id: ids.ready,
          name: "Ready",
          role: "decider",
          managedBy: ids.loop,
          config: { question: "done?" },
        },
      ],
    };
    let run = createWorkflowRoleRun(definition, "workspace", {}, 1);
    const orchestration = readyWorkflowOccurrences(run)[0]!;
    run = startWorkflowOrchestrator(run, orchestration.id, 2);
    let work = readyWorkflowOccurrences(run)[0]!;
    run = startWorkflowOccurrence(run, work.id, "r1", "s1", 3);
    run = completeWorkflowOccurrence(run, work.id, "first", 4);
    let decider = readyWorkflowOccurrences(run)[0]!;
    run = startWorkflowOccurrence(run, decider.id, "r2", "s2", 5);
    expect(() =>
      completeWorkflowOccurrence(run, decider.id, "unsure", 6),
    ).toThrow("boolean");
    run = completeWorkflowOccurrence(run, decider.id, false, 6);
    work = readyWorkflowOccurrences(run)[0]!;
    expect(work.iteration).toBe(2);
    expect(renderWorkflowOccurrencePrompt(run, work)).toContain("first");
    expect(renderWorkflowOccurrencePrompt(run, work)).toContain(
      "Decider result: false",
    );
    expect(renderWorkflowOccurrencePrompt(run, work)).toContain(
      "loop shared context",
    );
    run = startWorkflowOccurrence(run, work.id, "r3", "s3", 7);
    run = completeWorkflowOccurrence(run, work.id, "second", 8);
    decider = readyWorkflowOccurrences(run)[0]!;
    run = startWorkflowOccurrence(run, decider.id, "r4", "s4", 9);
    run = completeWorkflowOccurrence(run, decider.id, true, 10);
    expect(run.status).toBe("completed");
    expect(
      run.occurrences.filter((item) => item.nodeId === ids.work),
    ).toHaveLength(2);
  });

  it("preserves loop re-iteration context when retrying a managed child", () => {
    const definition: WorkflowRoleDefinition = {
      ...base,
      entryNodeId: ids.loop,
      nodes: [
        {
          id: ids.loop,
          name: "Loop",
          role: "orchestrator",
          config: {
            mode: "loop",
            agents: [ids.work],
            decider: ids.ready,
            maxIterations: 2,
            input: "loop shared context",
          },
        },
        {
          id: ids.work,
          name: "Work",
          role: "worker",
          managedBy: ids.loop,
          config: { instructions: "work" },
        },
        {
          id: ids.ready,
          name: "Ready",
          role: "decider",
          managedBy: ids.loop,
          config: { question: "done?" },
        },
      ],
    };
    let run = createWorkflowRoleRun(definition, "workspace", {}, 1);
    const orchestration = readyWorkflowOccurrences(run)[0]!;
    run = startWorkflowOrchestrator(run, orchestration.id, 2);
    let work = readyWorkflowOccurrences(run)[0]!;
    run = startWorkflowOccurrence(run, work.id, "r1", "s1", 3);
    run = completeWorkflowOccurrence(run, work.id, "first", 4);
    const decider = readyWorkflowOccurrences(run)[0]!;
    run = startWorkflowOccurrence(run, decider.id, "r2", "s2", 5);
    run = completeWorkflowOccurrence(run, decider.id, false, 6);
    work = readyWorkflowOccurrences(run)[0]!;
    expect(work.context).toEqual(
      expect.arrayContaining([
        "first",
        "Decider result: false",
        "loop shared context",
      ]),
    );
    run = startWorkflowOccurrence(run, work.id, "r3", "s3", 7);
    run = failWorkflowOccurrence(run, work.id, "retry second iteration", 8);
    run = retryWorkflowOccurrence(run, work.id, 9);
    const retry = run.occurrences.at(-1)!;
    expect(retry.context).toEqual(work.context);
    expect(renderWorkflowOccurrencePrompt(run, retry)).toContain("first");
    expect(renderWorkflowOccurrencePrompt(run, retry)).toContain(
      "Decider result: false",
    );
    expect(renderWorkflowOccurrencePrompt(run, retry)).toContain(
      "loop shared context",
    );
  });

  it("pauses Human input, approval, and choice without a Pi session", () => {
    const definition: WorkflowRoleDefinition = {
      ...base,
      entryNodeId: ids.pick,
      nodes: [
        {
          id: ids.pick,
          name: "Pick",
          role: "human",
          config: { interaction: "choice", prompt: "Pick", options: ["a"] },
        },
      ],
      relationships: [
        {
          id: ids.end,
          from: ids.pick,
          when: { equals: "a" },
          to: { end: "done" },
        },
      ],
    };
    let run = createWorkflowRoleRun(definition, "workspace", {}, 1);
    const human = run.occurrences[0]!;
    expect(human.status).toBe("waitingHuman");
    expect(human.sessionId).toBeUndefined();
    run = answerWorkflowHumanOccurrence(run, human.id, "a", 2);
    expect(run.occurrences[0]?.output).toBe("a");
    expect(run.status).toBe("completed");
  });

  it("keeps a stopped Human retry answerable and routes it to completion", () => {
    const definition: WorkflowRoleDefinition = {
      ...base,
      entryNodeId: ids.pick,
      nodes: [
        {
          id: ids.pick,
          name: "Pick",
          role: "human",
          config: { interaction: "approval", prompt: "Approve?" },
        },
      ],
      relationships: [
        {
          id: ids.end,
          from: ids.pick,
          when: { equals: true },
          to: { end: "approved" },
        },
        {
          id: ids.fanAfter,
          from: ids.pick,
          when: { equals: false },
          to: { end: "rejected" },
        },
      ],
    };
    let run = createWorkflowRoleRun(definition, "workspace", {}, 1);
    const original = run.occurrences[0]!;
    run = stopWorkflowRoleRun(run, 2);
    run = retryWorkflowOccurrence(run, original.id, 3);
    const retry = run.occurrences.at(-1)!;
    expect(run.status).toBe("needsAttention");
    expect(retry).toMatchObject({ attempt: 2, status: "waitingHuman" });
    expect(readyWorkflowOccurrences(run)).toEqual([]);
    run = answerWorkflowHumanOccurrence(run, retry.id, true, 4);
    expect(run).toMatchObject({
      status: "completed",
      terminalOutcome: "approved",
    });
    expect(run.occurrences).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: original.id, status: "skipped" }),
        expect.objectContaining({
          id: retry.id,
          status: "completed",
          output: true,
        }),
      ]),
    );
  });

  it("completes all fan-out children within bounded concurrency and routes once", () => {
    const definition: WorkflowRoleDefinition = {
      ...base,
      entryNodeId: ids.fan,
      nodes: [
        {
          id: ids.fan,
          name: "Fan",
          role: "orchestrator",
          config: {
            mode: "fanout",
            agents: [ids.a, ids.b, ids.c],
            maxConcurrency: 2,
            completion: "all",
          },
        },
        ...[
          { id: ids.a, name: "a" },
          { id: ids.b, name: "b" },
          { id: ids.c, name: "c" },
        ].map(({ id, name }) => ({
          id,
          name: name.toUpperCase(),
          role: "worker" as const,
          managedBy: ids.fan,
          config: { instructions: name },
        })),
        {
          id: ids.after,
          name: "After",
          role: "worker",
          config: { instructions: "after" },
        },
      ],
      relationships: [
        { id: ids.fanAfter, from: ids.fan, to: { nodeId: ids.after } },
      ],
    };
    let run = createWorkflowRoleRun(definition, "workspace", {}, 1);
    run = startWorkflowOrchestrator(run, run.occurrences[0]!.id, 2);
    let ready = readyWorkflowOccurrences(run);
    expect(ready.map((item) => item.nodeId).sort()).toEqual([ids.a, ids.b]);
    for (const [index, child] of ready.entries())
      run = startWorkflowOccurrence(
        run,
        child.id,
        child.nodeId,
        undefined,
        3 + index,
      );
    run = completeWorkflowOccurrence(run, ready[0]!.id, "A", 5);
    ready = readyWorkflowOccurrences(run);
    expect(ready.map((item) => item.nodeId)).toEqual([ids.c]);
    run = startWorkflowOccurrence(run, ready[0]!.id, "c", undefined, 6);
    const b = run.occurrences.find(
      (item) => item.nodeId === ids.b && item.status === "running",
    )!;
    run = completeWorkflowOccurrence(run, b.id, "B", 7);
    run = completeWorkflowOccurrence(run, ready[0]!.id, "C", 8);
    expect(run.status).toBe("waiting");
    expect(
      run.occurrences.filter((item) => item.nodeId === ids.after),
    ).toHaveLength(1);
    expect(readyWorkflowOccurrences(run).map((item) => item.nodeId)).toEqual([
      ids.after,
    ]);
  });

  it("finishes fan-out any once and ignores a late running sibling completion", () => {
    const definition: WorkflowRoleDefinition = {
      ...base,
      entryNodeId: ids.fan,
      nodes: [
        {
          id: ids.fan,
          name: "Fan",
          role: "orchestrator",
          config: {
            mode: "fanout",
            agents: [ids.a, ids.b, ids.c],
            maxConcurrency: 2,
            completion: "any",
          },
        },
        ...[
          { id: ids.a, name: "a" },
          { id: ids.b, name: "b" },
          { id: ids.c, name: "c" },
        ].map(({ id, name }) => ({
          id,
          name: name.toUpperCase(),
          role: "worker" as const,
          managedBy: ids.fan,
          config: { instructions: name },
        })),
        {
          id: ids.after,
          name: "After",
          role: "worker",
          config: { instructions: "after" },
        },
      ],
      relationships: [
        { id: ids.fanAfter, from: ids.fan, to: { nodeId: ids.after } },
      ],
    };
    let run = createWorkflowRoleRun(definition, "workspace", {}, 1);
    run = startWorkflowOrchestrator(run, run.occurrences[0]!.id, 2);
    const [a, b] = readyWorkflowOccurrences(run);
    run = startWorkflowOccurrence(run, a!.id, "a", undefined, 3);
    run = startWorkflowOccurrence(run, b!.id, "b", undefined, 4);
    run = completeWorkflowOccurrence(run, a!.id, "A", 5);
    const fan = run.occurrences.find((item) => item.nodeId === ids.fan)!;
    expect(fan.status).toBe("completed");
    expect(fan.output).toEqual(["A"]);
    expect(run.occurrences.find((item) => item.nodeId === ids.c)?.status).toBe(
      "skipped",
    );
    expect(
      run.occurrences.filter((item) => item.nodeId === ids.after),
    ).toHaveLength(1);
    run = completeWorkflowOccurrence(run, b!.id, "B", 6);
    expect(run.occurrences.find((item) => item.id === fan.id)?.output).toEqual([
      "A",
    ]);
    expect(
      run.occurrences.filter((item) => item.nodeId === ids.after),
    ).toHaveLength(1);
    expect(run.occurrences.find((item) => item.id === b!.id)?.status).toBe(
      "completed",
    );
    expect(run.status).toBe("waiting");
    expect(() => completeWorkflowOccurrence(run, b!.id, "again", 7)).toThrow(
      "not running",
    );
  });

  it("keeps a late any fan-out sibling failure as history without downgrading the run", () => {
    let run = createWorkflowRoleRun(
      fanoutDefinition("any"),
      "workspace",
      {},
      1,
    );
    run = startWorkflowOrchestrator(run, run.occurrences[0]!.id, 2);
    const [a, b] = readyWorkflowOccurrences(run);
    run = startWorkflowOccurrence(run, a!.id, "a", undefined, 3);
    run = startWorkflowOccurrence(run, b!.id, "b", undefined, 4);
    run = completeWorkflowOccurrence(run, a!.id, "A", 5);

    const fan = run.occurrences.find((item) => item.nodeId === ids.fan)!;
    expect(fan.output).toEqual(["A"]);
    expect(
      run.occurrences.filter((item) => item.nodeId === ids.after),
    ).toHaveLength(1);

    run = failWorkflowOccurrence(run, b!.id, "late failure", 6);
    expect(run.status).toBe("waiting");
    expect(run.occurrences.find((item) => item.id === b!.id)).toMatchObject({
      status: "failed",
      error: "late failure",
    });
    expect(run.occurrences.find((item) => item.id === fan.id)?.output).toEqual([
      "A",
    ]);
    expect(
      run.occurrences.filter((item) => item.nodeId === ids.after),
    ).toHaveLength(1);

    run = failWorkflowOccurrence(run, b!.id, "duplicate late failure", 7);
    expect(run.status).toBe("waiting");
    expect(run.occurrences.find((item) => item.id === b!.id)?.error).toBe(
      "duplicate late failure",
    );
  });

  it("allows a running sibling to satisfy fan-out any after an earlier failure", () => {
    let run = createWorkflowRoleRun(
      fanoutDefinition("any"),
      "workspace",
      {},
      1,
    );
    run = startWorkflowOrchestrator(run, run.occurrences[0]!.id, 2);
    const [a, b] = readyWorkflowOccurrences(run);
    run = startWorkflowOccurrence(run, a!.id, "a", undefined, 3);
    run = startWorkflowOccurrence(run, b!.id, "b", undefined, 4);

    run = failWorkflowOccurrence(run, a!.id, "first failed", 5);
    expect(
      run.occurrences.find((item) => item.nodeId === ids.fan)?.status,
    ).toBe("running");
    expect(run.status).toBe("running");

    run = completeWorkflowOccurrence(run, b!.id, "B", 6);
    expect(
      run.occurrences.find((item) => item.nodeId === ids.fan),
    ).toMatchObject({ status: "completed", output: ["B"] });
    expect(
      run.occurrences.filter((item) => item.nodeId === ids.after),
    ).toHaveLength(1);
    expect(run.status).toBe("waiting");
  });

  it("fails fan-out any when every managed worker fails", () => {
    let run = createWorkflowRoleRun(
      fanoutDefinition("any"),
      "workspace",
      {},
      1,
    );
    run = startWorkflowOrchestrator(run, run.occurrences[0]!.id, 2);
    const [a, b] = readyWorkflowOccurrences(run);
    run = startWorkflowOccurrence(run, a!.id, "a", undefined, 3);
    run = startWorkflowOccurrence(run, b!.id, "b", undefined, 4);
    run = failWorkflowOccurrence(run, a!.id, "a failed", 5);
    run = failWorkflowOccurrence(run, b!.id, "b failed", 6);

    expect(run.status).toBe("needsAttention");
    expect(
      run.occurrences.find((item) => item.nodeId === ids.fan)?.status,
    ).toBe("failed");
    expect(
      run.occurrences.filter((item) => item.nodeId === ids.after),
    ).toHaveLength(0);
  });

  it("keeps all fan-out failures needing attention", () => {
    let run = createWorkflowRoleRun(
      fanoutDefinition("all"),
      "workspace",
      {},
      1,
    );
    run = startWorkflowOrchestrator(run, run.occurrences[0]!.id, 2);
    const [a] = readyWorkflowOccurrences(run);
    run = startWorkflowOccurrence(run, a!.id, "a", undefined, 3);
    run = failWorkflowOccurrence(run, a!.id, "failure", 4);

    expect(run.status).toBe("needsAttention");
    expect(
      run.occurrences.find((item) => item.nodeId === ids.fan)?.status,
    ).toBe("failed");
    expect(
      run.occurrences.filter((item) => item.nodeId === ids.after),
    ).toHaveLength(0);
  });

  it("fans out workers with distinct child occurrences", () => {
    const definition: WorkflowRoleDefinition = {
      ...base,
      entryNodeId: ids.fan,
      nodes: [
        {
          id: ids.fan,
          name: "Fan",
          role: "orchestrator",
          config: {
            mode: "fanout",
            agents: [ids.a, ids.b],
            maxConcurrency: 1,
            completion: "all",
          },
        },
        {
          id: ids.a,
          name: "A",
          role: "worker",
          managedBy: ids.fan,
          config: { instructions: "a" },
        },
        {
          id: ids.b,
          name: "B",
          role: "worker",
          managedBy: ids.fan,
          config: { instructions: "b" },
        },
      ],
    };
    let run = createWorkflowRoleRun(definition, "workspace", {}, 1);
    run = startWorkflowOrchestrator(run, run.occurrences[0]!.id, 2);
    const a = readyWorkflowOccurrences(run)[0]!;
    expect(
      run.occurrences.filter((item) => item.status === "ready"),
    ).toHaveLength(1);
    run = startWorkflowOccurrence(run, a.id, "a", undefined, 3);
    run = completeWorkflowOccurrence(run, a.id, "A", 4);
    const b = readyWorkflowOccurrences(run)[0]!;
    expect(a.id).not.toBe(b.id);
    run = startWorkflowOccurrence(run, b.id, "b", undefined, 5);
    run = completeWorkflowOccurrence(run, b.id, "B", 6);
    expect(run.status).toBe("completed");
  });
});
