import { describe, expect, it } from "vitest";
import type { AgentWorkflowDefinition } from "../../shared/agentWorkflowSchemas.js";
import {
  createWorkflowRoleRun,
  type WorkflowRoleRun,
} from "./agentWorkflowRuntime.js";
import { startCanonicalWorkflowRun } from "./canonicalWorkflowStart.js";
import { WorkflowOccurrenceScheduler } from "./workflowScheduler.js";

const definition: AgentWorkflowDefinition = {
  format: "pi-deck.agent-workflow",
  schemaVersion: 2,
  id: "00000000-0000-4000-8000-000000000701",
  revision: 1,
  name: "Canonical start",
  inputs: [],
  entryNodeId: "00000000-0000-4000-8000-000000000702",
  nodes: [
    {
      id: "00000000-0000-4000-8000-000000000702",
      name: "Work",
      role: "worker",
      config: { instructions: "work" },
    },
  ],
  relationships: [
    {
      id: "00000000-0000-4000-8000-000000000703",
      from: "00000000-0000-4000-8000-000000000702",
      to: { end: "completed" },
    },
  ],
};

describe("startCanonicalWorkflowRun", () => {
  it("returns the committed running run after create and start notifications fail", async () => {
    let persisted: WorkflowRoleRun | undefined;
    let creates = 0;
    let sessionCreates = 0;
    const prompts: string[] = [];
    const warnings: string[] = [];
    const notificationEmitter = (run: WorkflowRoleRun) => {
      if (run.status === "waiting")
        throw new Error("create notification unavailable");
      if (run.occurrences[0]?.status === "running")
        throw new Error("running notification unavailable");
    };
    const scheduler = new WorkflowOccurrenceScheduler({
      createSession: async () => {
        sessionCreates += 1;
        return {
          runtimeId: "runtime-canonical-start",
          state: {
            sessionId: "session-canonical-start",
            sessionFile: "/tmp/canonical-start.jsonl",
          },
          messages: [],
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
      closeSession: async () => ({ shutdownConfirmed: true }),
      persist: async (run) => {
        persisted = { ...run, revision: (persisted?.revision ?? 1) + 1 };
        return structuredClone(persisted);
      },
      emit: notificationEmitter,
      now: () => 10,
    });

    const result = await startCanonicalWorkflowRun({
      createAndPersistRun: async () => {
        creates += 1;
        persisted = createWorkflowRoleRun(definition, "workspace", {}, 1);
        return persisted;
      },
      // Main passes this same emitter to both committed-notification sites.
      emitCommittedRun: notificationEmitter,
      schedule: (run) => scheduler.schedule(run),
      recordNotificationWarning: (message) => {
        warnings.push(message);
        // Diagnostics are not allowed to erase the already committed result.
        throw new Error("diagnostics unavailable");
      },
    });

    expect(creates).toBe(1);
    expect(sessionCreates).toBe(1);
    expect(prompts).toEqual(["runtime-canonical-start"]);
    expect(result).toMatchObject({
      id: persisted?.id,
      status: "running",
      revision: 2,
      occurrences: [
        { status: "running", runtimeId: "runtime-canonical-start" },
      ],
    });
    // The resolved IPC contract returns the known run rather than rejecting
    // and leaving the renderer with an enabled retry that would make a second
    // create/prompt side effect.
    expect(warnings).toEqual([
      expect.stringContaining("create notification unavailable"),
      expect.stringContaining("running notification unavailable"),
    ]);
  });

  it("keeps scheduler persistence uncertainty as a rejected start", async () => {
    const persisted = createWorkflowRoleRun(definition, "workspace", {}, 1);
    const scheduler = new WorkflowOccurrenceScheduler({
      createSession: async () => ({
        runtimeId: "runtime-persistence-error",
        state: {
          sessionId: "session-persistence-error",
          sessionFile: "/tmp/persistence-error.jsonl",
        },
        messages: [],
      }),
      prompt: async () => undefined,
      getSnapshot: async (runtimeId) => ({
        runtimeId,
        state: {},
        messages: [],
      }),
      closeSession: async () => ({ shutdownConfirmed: true }),
      persist: async () => {
        throw new Error("disk unavailable");
      },
      emit: () => undefined,
      now: () => 10,
    });

    await expect(
      startCanonicalWorkflowRun({
        createAndPersistRun: async () => persisted,
        emitCommittedRun: () => undefined,
        schedule: (run) => scheduler.schedule(run),
        recordNotificationWarning: () => undefined,
      }),
    ).rejects.toThrow(
      "Workflow transition persistence is uncertain: disk unavailable",
    );
  });
});
