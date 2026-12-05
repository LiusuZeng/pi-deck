import { describe, expect, it } from "vitest";
import { spawnFakeRpc } from "../../test/fakeRpcHarness.js";
import {
  createWorkflowRoleRun,
  type WorkflowRoleRun,
} from "./agentWorkflowRuntime.js";
import { createWorkflowRun } from "./workflowEngine.js";
import {
  forwardWorkflowRuntimeEvent,
  type WorkflowRuntimeEventSink,
} from "./workflowRuntimeEventRouter.js";
import {
  WorkflowOccurrenceScheduler,
  WorkflowScheduler,
  type WorkflowRuntimeEventOwner,
  type WorkflowSessionSnapshot,
} from "./workflowScheduler.js";
import type { AgentWorkflowDefinition } from "../../shared/agentWorkflowSchemas.js";
import type { WorkflowTemplate } from "../../shared/workflowSchemas.js";

const legacyTemplate: WorkflowTemplate = {
  id: "00000000-0000-4000-8000-000000000801",
  name: "Router legacy",
  inputs: [],
  steps: [
    {
      id: "step",
      name: "Step",
      kind: "agent",
      promptParts: [{ type: "text", text: "route this legacy step" }],
      inputPolicy: {
        includeWorkflowContext: false,
        includeParentFinalAnswer: false,
        includeParentSummary: false,
        includeParentTranscript: false,
      },
      startPolicy: "auto",
    },
  ],
  transitions: [],
  createdAtMs: 1,
  updatedAtMs: 1,
};

const canonicalDefinition: AgentWorkflowDefinition = {
  format: "pi-deck.agent-workflow",
  schemaVersion: 2,
  id: "00000000-0000-4000-8000-000000000802",
  revision: 1,
  name: "Router canonical",
  inputs: [],
  entryNodeId: "00000000-0000-4000-8000-000000000803",
  nodes: [
    {
      id: "00000000-0000-4000-8000-000000000803",
      name: "Worker",
      role: "worker",
      config: { instructions: "route this canonical occurrence" },
    },
  ],
  relationships: [],
};

type RpcSession = ReturnType<typeof spawnFakeRpc>;

function rpcDependencies(
  runtimeId: string,
  client: RpcSession,
  onOwner: (owner: WorkflowRuntimeEventOwner) => void,
) {
  const ownerFor = (request: {
    runId: string;
    itemId: string;
    itemKind: "step" | "condition" | "occurrence";
    ownerToken?: string;
  }): WorkflowRuntimeEventOwner => {
    const owner = {
      runId: request.runId,
      itemId: request.itemId,
      itemKind: request.itemKind,
      ...(request.ownerToken === undefined
        ? {}
        : { ownerToken: request.ownerToken }),
    } satisfies WorkflowRuntimeEventOwner;
    onOwner(owner);
    return owner;
  };
  const snapshot = async (): Promise<WorkflowSessionSnapshot> => {
    const state = await client.request<Record<string, unknown>>("get_state");
    const history = await client.request<
      Record<string, unknown> | Array<Record<string, unknown>>
    >("get_messages");
    const messages = Array.isArray(history)
      ? history
      : Array.isArray(history.messages)
        ? history.messages
        : [];
    return {
      runtimeId,
      state: {
        sessionId:
          typeof state.sessionId === "string" ? state.sessionId : undefined,
        sessionFile:
          typeof state.sessionFile === "string"
            ? state.sessionFile
            : `/tmp/${runtimeId}.jsonl`,
      },
      messages,
    };
  };
  return {
    createSession: async (
      _workspaceId: string,
      request: {
        runId: string;
        itemId: string;
        itemKind: "step" | "condition" | "occurrence";
        ownerToken?: string;
      },
    ) => {
      // Capture the same owner data the production main router reads from its
      // registry. The scheduler itself still remains the runtime authority.
      ownerFor(request);
      return {
        ...(await snapshot()),
        runtimeId,
        workflowOwnershipClaim: undefined,
      };
    },
    prompt: async (_runtimeId: string, text: string) => {
      await client.request("prompt", { message: text });
    },
    getSnapshot: snapshot,
    closeSession: async () => {
      client.close();
      return { shutdownConfirmed: true as const };
    },
    persist: async <T extends WorkflowRunLike>(run: T) => run,
    emit: () => undefined,
  };
}

type WorkflowRunLike = WorkflowRoleRun | ReturnType<typeof createWorkflowRun>;

describe("workflow runtime event router", () => {
  it("routes production-shaped fake RPC settlements to both scheduler forms", async () => {
    const legacyClient = spawnFakeRpc(["--production-shaped"]);
    const canonicalClient = spawnFakeRpc(["--production-shaped"]);
    let legacyOwner: WorkflowRuntimeEventOwner | undefined;
    let canonicalOwner: WorkflowRuntimeEventOwner | undefined;
    let legacyRun = createWorkflowRun({
      template: legacyTemplate,
      workspaceId: "workspace",
      inputs: {},
      now: 1,
    });
    let canonicalRun = createWorkflowRoleRun(
      canonicalDefinition,
      "workspace",
      {},
      1,
    );
    const legacyScheduler = new WorkflowScheduler({
      ...rpcDependencies("legacy-runtime", legacyClient, (owner) => {
        legacyOwner = owner;
      }),
      getRun: async () => legacyRun,
      persist: async (run) => {
        legacyRun = run as typeof legacyRun;
        return legacyRun;
      },
    });
    const canonicalScheduler = new WorkflowOccurrenceScheduler({
      ...rpcDependencies("canonical-runtime", canonicalClient, (owner) => {
        canonicalOwner = owner;
      }),
      getRun: async () => canonicalRun,
      persist: async (run) => {
        canonicalRun = run as typeof canonicalRun;
        return canonicalRun;
      },
    });
    const routePromises: Promise<void>[] = [];
    let resolveSettled!: () => void;
    let rejectSettled!: (error: unknown) => void;
    const allSettled = new Promise<void>((resolve, reject) => {
      resolveSettled = resolve;
      rejectSettled = reject;
    });
    const attach = (
      client: RpcSession,
      runtimeId: string,
      owner: () => WorkflowRuntimeEventOwner | undefined,
    ): void => {
      client.typedOn("event", (event) => {
        if (event.type !== "agent_settled") return;
        const routed = forwardWorkflowRuntimeEvent(
          { ...event, runtimeId },
          {
            legacy: legacyScheduler,
            canonical: canonicalScheduler,
            owner: owner(),
          },
        );
        routePromises.push(routed);
        void routed.then(() => {
          if (
            legacyRun.stepRuns[0]?.status === "completed" &&
            canonicalRun.occurrences[0]?.status === "completed"
          )
            resolveSettled();
        }, rejectSettled);
      });
    };
    attach(legacyClient, "legacy-runtime", () => legacyOwner);
    attach(canonicalClient, "canonical-runtime", () => canonicalOwner);

    try {
      await legacyScheduler.schedule(legacyRun);
      await canonicalScheduler.schedule(canonicalRun);
      await allSettled;
      await Promise.all(routePromises);
      expect(legacyRun.stepRuns[0]?.finalAnswer).toContain(
        "review the workspace",
      );
      expect(canonicalRun.occurrences[0]?.output).toContain(
        "review the workspace",
      );
    } finally {
      legacyClient.close();
      canonicalClient.close();
    }
  });

  it("does not let one scheduler sink block its independent sibling", async () => {
    const calls: string[] = [];
    const held = new Promise<void>(() => undefined);
    const legacy: WorkflowRuntimeEventSink = {
      handleRuntimeEvent: async () => {
        calls.push("legacy");
        await held;
      },
    };
    const canonical: WorkflowRuntimeEventSink = {
      handleRuntimeEvent: async () => {
        calls.push("canonical");
      },
    };
    const routed = forwardWorkflowRuntimeEvent(
      { type: "agent_settled", runtimeId: "runtime" },
      { legacy, canonical },
    );
    expect(calls).toEqual(["legacy", "canonical"]);
    // Keep the intentionally held sink from producing an unhandled promise;
    // the production router deliberately leaves the event promise observable.
    expect(routed).toBeInstanceOf(Promise);
  });
});
