import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  WorkflowStore,
  type WorkflowStoreFileSystem,
  UnsupportedWorkflowStoreVersionError,
} from "./workflowStore.js";
import { createWorkflowRun } from "./workflowEngine.js";
import { createWorkflowRoleRun } from "./agentWorkflowRuntime.js";
import {
  renderWorkflowOccurrencePrompt,
  renderWorkflowPrompt,
} from "./workflowPromptRenderer.js";
import { workflowExecutionModelSetting } from "./workflowScheduler.js";
import {
  workflowTemplateSchema,
  type WorkflowTemplate,
  type WorkflowTemplateDefinition,
} from "../../shared/workflowSchemas.js";

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(
    dirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })),
  );
});
const legacyDefinition: WorkflowTemplateDefinition = {
  name: "Legacy",
  inputs: [],
  steps: [
    {
      id: "work",
      name: "Work",
      kind: "agent",
      promptParts: [{ type: "text", text: "Do the work" }],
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
};
async function fresh(
  fileSystem?: WorkflowStoreFileSystem,
): Promise<WorkflowStore> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "pi-deck-workflow-"));
  dirs.push(dir);
  return new WorkflowStore(dir, undefined, () => 123, fileSystem);
}
function templateDefinition({
  id: _id,
  createdAtMs: _createdAtMs,
  updatedAtMs: _updatedAtMs,
  ...definition
}: WorkflowTemplate): WorkflowTemplateDefinition {
  return definition;
}

type MigrationFault =
  | "backup-write"
  | "backup-link"
  | "backup-sync"
  | "backup-directory-sync"
  | "candidate-write"
  | "candidate-temp-sync"
  | "rename-before"
  | "rename-after"
  | "candidate-sync"
  | "directory-sync"
  | "candidate-reread";

function fileSystemWithMigrationFault(
  storeFile: string,
  fault: MigrationFault,
): WorkflowStoreFileSystem {
  let candidatePublished = false;
  const fails = (operation: "write" | "link" | "sync" | "read", file: string) =>
    (fault === "backup-write" &&
      operation === "write" &&
      file.includes(".v1-backup-")) ||
    (fault === "backup-link" &&
      operation === "link" &&
      file.includes(".v1-backup-")) ||
    (fault === "backup-sync" &&
      operation === "sync" &&
      file.includes(".v1-backup-") &&
      !file.includes(".tmp-")) ||
    (fault === "candidate-write" &&
      operation === "write" &&
      file.startsWith(`${storeFile}.tmp-`)) ||
    (fault === "candidate-temp-sync" &&
      operation === "sync" &&
      file.startsWith(`${storeFile}.tmp-`)) ||
    (fault === "backup-directory-sync" &&
      operation === "sync" &&
      file === path.dirname(storeFile) &&
      !candidatePublished) ||
    (fault === "candidate-sync" &&
      operation === "sync" &&
      file === storeFile) ||
    (fault === "directory-sync" &&
      operation === "sync" &&
      file === path.dirname(storeFile) &&
      candidatePublished) ||
    (fault === "candidate-reread" &&
      operation === "read" &&
      file === storeFile &&
      candidatePublished);
  const fail = (
    operation: "write" | "link" | "sync" | "read",
    file: string,
  ) => {
    if (fails(operation, file))
      throw new Error(`injected ${fault} failure at ${operation}: ${file}`);
  };
  return {
    ...fs,
    writeFile: async (...args) => {
      fail("write", String(args[0]));
      return fs.writeFile(...args);
    },
    link: async (...args) => {
      fail("link", String(args[1]));
      return fs.link(...args);
    },
    rename: async (...args) => {
      if (fault === "rename-before" && String(args[1]) === storeFile)
        throw new Error(`injected rename failure: ${storeFile}`);
      await fs.rename(...args);
      if (String(args[1]) === storeFile) {
        candidatePublished = true;
        if (fault === "rename-after")
          throw new Error(`injected post-rename failure: ${storeFile}`);
      }
    },
    readFile: async (...args) => {
      fail("read", String(args[0]));
      return fs.readFile(...args);
    },
    open: async (file, flags) => {
      const handle = await fs.open(file, flags);
      return {
        sync: async () => {
          fail("sync", file);
          await handle.sync();
        },
        close: () => handle.close(),
      };
    },
  };
}
const nativeWorkflowId = "00000000-0000-4000-8000-000000000001";
const nativeWorkerId = "00000000-0000-4000-8000-000000000002";
const agentWorkflowDefinition = () => ({
  format: "pi-deck.agent-workflow" as const,
  schemaVersion: 2 as const,
  id: nativeWorkflowId,
  revision: 1,
  name: "Native",
  description: "",
  inputs: [],
  entryNodeId: nativeWorkerId,
  nodes: [
    {
      id: nativeWorkerId,
      name: "Worker",
      role: "worker" as const,
      config: { instructions: "work" },
    },
  ],
  relationships: [],
});

describe("WorkflowStore agentWorkflow migration foundation", () => {
  it("persists native agentWorkflow workflows without v1 roles or templates", async () => {
    const store = await fresh();
    await store.createWorkflow(agentWorkflowDefinition());
    const disk = JSON.parse(await fs.readFile(store.storeFile, "utf8"));
    expect(disk).toMatchObject({
      version: 3,
      workflows: [agentWorkflowDefinition()],
      occurrences: [],
      legacyRuns: [],
    });
    expect(JSON.stringify(disk)).not.toContain('"roles"');
    expect(JSON.stringify(disk)).not.toContain('"templates"');
  });

  it("validates and updates canonical agentWorkflow workflows without coercing them to v1", async () => {
    const store = await fresh();
    await store.createWorkflow(agentWorkflowDefinition());
    await expect(
      store.createWorkflow(agentWorkflowDefinition()),
    ).rejects.toThrow(`Workflow already exists: ${nativeWorkflowId}`);
    await expect(
      store.updateWorkflow({
        ...agentWorkflowDefinition(),
        name: "Updated native",
        revision: 2,
      }),
    ).resolves.toMatchObject({ name: "Updated native", revision: 2 });
    await expect(
      store.updateWorkflow({
        ...agentWorkflowDefinition(),
        entryNodeId: "missing",
      }),
    ).rejects.toThrow(/Entry node/);
  });

  it("filters scoped workflows while retaining global definitions and rejects cross-workspace updates", async () => {
    const store = await fresh();
    const global = {
      ...agentWorkflowDefinition(),
      id: "00000000-0000-4000-8000-000000000003",
    };
    const scoped = {
      ...agentWorkflowDefinition(),
      id: "00000000-0000-4000-8000-000000000004",
    };
    await store.createWorkflow(global);
    await store.createWorkflow(scoped, "workspace-a");

    expect(
      (await store.listWorkflows("workspace-a")).map(({ id }) => id),
    ).toEqual([global.id, scoped.id]);
    expect(
      (await store.listWorkflows("workspace-b")).map(({ id }) => id),
    ).toEqual([global.id]);
    await expect(
      store.updateWorkflow({ ...scoped, revision: 2 }, "workspace-b"),
    ).rejects.toThrow("not available in this workspace");
    await store.updateWorkflow(
      { ...scoped, revision: 2 },
      "workspace-a",
      "workspace-b",
    );
    expect(await store.getWorkflowScope(scoped.id)).toBe("workspace-b");
    await store.updateWorkflow({ ...scoped, revision: 3 }, "workspace-b", null);
    expect(await store.getWorkflowScope(scoped.id)).toBeUndefined();
    expect(
      JSON.stringify(await fs.readFile(store.storeFile, "utf8")),
    ).not.toContain('"workspaceId"');
  });

  it("backs up v1, migrates templates to nodes, and preserves runs unchanged", async () => {
    const source = await fresh();
    const legacy = await source.createTemplate(legacyDefinition);
    const run = createWorkflowRun({
      template: legacy,
      workspaceId: "workspace",
      inputs: {},
    });
    const v1 = { version: 1, templates: [legacy], runs: [run] };
    const raw = `\n${JSON.stringify(v1, null, 2)}\n`;
    await fs.writeFile(source.storeFile, raw);
    const migrated = new WorkflowStore(
      path.dirname(source.storeFile),
      undefined,
      () => 123,
    );
    const workflow = await migrated.getWorkflow(legacy.id);
    expect(workflow.nodes).toMatchObject([
      { role: "worker", config: { instructions: "Do the work" } },
    ]);
    // Definitions enter the canonical collection, while v1 run snapshots stay
    // available through the explicit compatibility boundary rather than being
    // forged into occurrence envelopes.
    expect(
      (await migrated.listWorkflows("workspace")).map(({ id }) => id),
    ).toEqual([legacy.id]);
    for (const node of workflow.nodes)
      expect(node.id).toMatch(/^[0-9a-f-]{36}$/i);
    for (const relationship of workflow.relationships)
      expect(relationship.id).toMatch(/^[0-9a-f-]{36}$/i);
    expect(await migrated.getRun(run.id)).toEqual(run);
    expect(await migrated.listRuns("workspace")).toEqual([run]);
    const directory = path.dirname(source.storeFile);
    const backup = "workflows.json.v1-backup-123";
    expect(await fs.readdir(directory)).toContain(backup);
    expect(await fs.readFile(path.join(directory, backup), "utf8")).toBe(raw);
    const migratedBytes = await fs.readFile(source.storeFile, "utf8");
    const disk = JSON.parse(migratedBytes);
    expect(disk.legacyRuns).toEqual([run]);
    expect(disk.occurrences).toEqual([]);

    const restarted = new WorkflowStore(directory, undefined, () => 123);
    expect(await restarted.getWorkflow(legacy.id)).toEqual(workflow);
    expect(await fs.readFile(source.storeFile, "utf8")).toBe(migratedBytes);
    expect(
      (await fs.readdir(directory)).filter((name) =>
        name.startsWith("workflows.json.v1-backup-"),
      ),
    ).toEqual([backup]);
  });

  it("round-trips exactly representable v1 text and execution settings", async () => {
    const store = await fresh();
    const template = workflowTemplateSchema.parse({
      ...legacyDefinition,
      id: "00000000-0000-4000-8000-000000000011",
      createdAtMs: 1,
      updatedAtMs: 1,
      steps: [
        {
          ...legacyDefinition.steps[0]!,
          promptParts: [
            { type: "text", text: "  first" },
            { type: "text", text: " second  " },
          ],
          modelOverride: { provider: "provider", modelId: "model/with/slash" },
          thinkingOverride: "high",
        },
      ],
    });
    const legacyRun = createWorkflowRun({
      template,
      workspaceId: "workspace",
      inputs: {},
    });
    await fs.writeFile(
      store.storeFile,
      JSON.stringify({ version: 1, templates: [template], runs: [] }),
    );

    const migrated = new WorkflowStore(path.dirname(store.storeFile));
    const workflow = await migrated.getWorkflow(template.id);
    expect(workflow.nodes[0]).toMatchObject({
      config: { instructions: "first second" },
      execution: { model: "provider/model/with/slash", thinking: "high" },
    });
    expect(
      workflowExecutionModelSetting(workflow.nodes[0]!.execution?.model),
    ).toEqual({ provider: "provider", modelId: "model/with/slash" });
    const canonicalRun = createWorkflowRoleRun(workflow, "workspace");
    expect(
      renderWorkflowOccurrencePrompt(
        canonicalRun,
        canonicalRun.occurrences[0]!,
      ),
    ).toBe(
      renderWorkflowPrompt({
        step: template.steps[0]!,
        run: legacyRun,
      }),
    );
  });

  it("preserves representable execution overrides through legacy get/list updates and restart", async () => {
    const store = await fresh();
    const templates = [
      workflowTemplateSchema.parse({
        ...legacyDefinition,
        id: "00000000-0000-4000-8000-000000000018",
        createdAtMs: 1,
        updatedAtMs: 1,
        steps: [
          {
            ...legacyDefinition.steps[0]!,
            modelOverride: {
              provider: "provider",
              modelId: "model/with/slash",
            },
            thinkingOverride: "high",
          },
        ],
      }),
      workflowTemplateSchema.parse({
        ...legacyDefinition,
        id: "00000000-0000-4000-8000-000000000019",
        createdAtMs: 1,
        updatedAtMs: 1,
        steps: [
          {
            ...legacyDefinition.steps[0]!,
            modelOverride: { modelId: "model-only" },
          },
        ],
      }),
      workflowTemplateSchema.parse({
        ...legacyDefinition,
        id: "00000000-0000-4000-8000-000000000020",
        createdAtMs: 1,
        updatedAtMs: 1,
        steps: [
          {
            ...legacyDefinition.steps[0]!,
            modelOverride: { provider: "provider", modelId: "inherit" },
          },
        ],
      }),
    ];
    await fs.writeFile(
      store.storeFile,
      JSON.stringify({ version: 1, templates, runs: [] }),
    );

    const migrated = new WorkflowStore(path.dirname(store.storeFile));
    const fromGet = await migrated.getTemplate(templates[0]!.id);
    const listed = await migrated.listTemplates();
    const fromList = listed.find(
      (template) => template.id === templates[1]!.id,
    );
    const reservedQualified = listed.find(
      (template) => template.id === templates[2]!.id,
    );
    expect(fromGet.steps[0]).toMatchObject({
      modelOverride: { provider: "provider", modelId: "model/with/slash" },
      thinkingOverride: "high",
    });
    expect(fromList?.steps[0]).toMatchObject({
      modelOverride: { modelId: "model-only" },
    });
    expect(reservedQualified?.steps[0]).toMatchObject({
      modelOverride: { provider: "provider", modelId: "inherit" },
    });

    await migrated.updateTemplate(fromGet.id, templateDefinition(fromGet));
    await migrated.updateTemplate(fromList!.id, templateDefinition(fromList!));
    await migrated.updateTemplate(
      reservedQualified!.id,
      templateDefinition(reservedQualified!),
    );

    const restarted = new WorkflowStore(path.dirname(store.storeFile));
    expect(
      (await restarted.getTemplate(templates[0]!.id)).steps[0],
    ).toMatchObject({
      modelOverride: { provider: "provider", modelId: "model/with/slash" },
      thinkingOverride: "high",
    });
    expect(
      (await restarted.listTemplates()).find(
        (template) => template.id === templates[1]!.id,
      )?.steps[0],
    ).toMatchObject({ modelOverride: { modelId: "model-only" } });
    expect(
      (await restarted.listTemplates()).find(
        (template) => template.id === templates[2]!.id,
      )?.steps[0],
    ).toMatchObject({
      modelOverride: { provider: "provider", modelId: "inherit" },
    });
  });

  it("does not expose unrepresentable canonical execution settings through legacy APIs", async () => {
    const store = await fresh();
    const unsafe = [
      {
        id: "00000000-0000-4000-8000-000000000021",
        nodeId: "00000000-0000-4000-8000-000000000022",
        execution: { maxAttempts: 2 },
      },
      {
        id: "00000000-0000-4000-8000-000000000023",
        nodeId: "00000000-0000-4000-8000-000000000024",
        execution: { model: "inherit" },
      },
      {
        id: "00000000-0000-4000-8000-000000000025",
        nodeId: "00000000-0000-4000-8000-000000000026",
        execution: { thinking: "inherit" },
      },
    ].map(({ id, nodeId, execution }) => {
      const workflow = agentWorkflowDefinition();
      return {
        ...workflow,
        id,
        entryNodeId: nodeId,
        nodes: [{ ...workflow.nodes[0]!, id: nodeId, execution }],
      };
    });
    for (const workflow of unsafe) await store.createWorkflow(workflow);

    expect(await store.listTemplates()).toEqual([]);
    for (const workflow of unsafe)
      await expect(store.getTemplate(workflow.id)).rejects.toThrow(
        `Unknown workflow template: ${workflow.id}`,
      );
  });

  it("round-trips model-only and provider-qualified reserved inherit settings", async () => {
    const store = await fresh();
    const templates = [
      workflowTemplateSchema.parse({
        ...legacyDefinition,
        id: "00000000-0000-4000-8000-000000000012",
        createdAtMs: 1,
        updatedAtMs: 1,
        steps: [
          {
            ...legacyDefinition.steps[0]!,
            modelOverride: { modelId: "model" },
          },
        ],
      }),
      workflowTemplateSchema.parse({
        ...legacyDefinition,
        id: "00000000-0000-4000-8000-000000000013",
        createdAtMs: 1,
        updatedAtMs: 1,
        steps: [
          {
            ...legacyDefinition.steps[0]!,
            modelOverride: { provider: "provider", modelId: "inherit" },
          },
        ],
      }),
    ];
    await fs.writeFile(
      store.storeFile,
      JSON.stringify({ version: 1, templates, runs: [] }),
    );

    const migrated = new WorkflowStore(path.dirname(store.storeFile));
    const workflows = await migrated.listWorkflows();
    expect(
      workflowExecutionModelSetting(
        workflows.find((item) => item.id === templates[0]!.id)?.nodes[0]
          ?.execution?.model,
      ),
    ).toEqual({ modelId: "model" });
    expect(
      workflowExecutionModelSetting(
        workflows.find((item) => item.id === templates[1]!.id)?.nodes[0]
          ?.execution?.model,
      ),
    ).toEqual({ provider: "provider", modelId: "inherit" });
  });

  it("rejects incompatible v1 stores without backup, corruption fallback, or replacement", async () => {
    const condition = (previewBeforeStart: boolean, unsure = false) => ({
      steps: [
        legacyDefinition.steps[0]!,
        { ...legacyDefinition.steps[0]!, id: "next" },
      ],
      transitions: [
        {
          id: "condition",
          fromStepId: "work",
          kind: "condition" as const,
          question: "Continue?",
          previewBeforeStart,
          routes: {
            yes: { kind: "step" as const, stepId: "next" },
            ...(unsure ? { unsure: { kind: "stop" as const } } : {}),
          },
        },
      ],
    });
    const cases: Array<[string, Partial<WorkflowTemplateDefinition>, RegExp]> =
      [
        [
          "input default",
          {
            inputs: [
              {
                id: "topic",
                label: "Topic",
                type: "text",
                required: false,
                defaultValue: "default",
              },
            ],
          },
          /input topic has a default value/,
        ],
        [
          "workflow input interpolation",
          {
            steps: [
              {
                ...legacyDefinition.steps[0]!,
                promptParts: [{ type: "workflowInput", inputId: "topic" }],
              },
            ],
            inputs: [
              { id: "topic", label: "Topic", type: "text", required: false },
            ],
          },
          /prompt interpolation/,
        ],
        [
          "step output interpolation",
          {
            steps: [
              legacyDefinition.steps[0]!,
              {
                ...legacyDefinition.steps[0]!,
                id: "next",
                promptParts: [
                  {
                    type: "stepOutput",
                    stepId: "work",
                    output: "finalAnswer",
                  },
                ],
              },
            ],
            transitions: [
              {
                id: "next",
                fromStepId: "work",
                kind: "always",
                toStepId: "next",
              },
            ],
          },
          /prompt interpolation/,
        ],
        [
          "context",
          { context: { objective: "do work", relevantPaths: [] } },
          /workflow context/,
        ],
        [
          "default model",
          { defaultModel: { modelId: "model" } },
          /default model/,
        ],
        [
          "default thinking level",
          { defaultThinkingLevel: "high" },
          /default thinking level/,
        ],
        ...(
          [
            "includeWorkflowContext",
            "includeParentFinalAnswer",
            "includeParentSummary",
            "includeParentTranscript",
          ] as const
        ).map(
          (policy) =>
            [
              `policy ${policy}`,
              {
                steps: [
                  {
                    ...legacyDefinition.steps[0]!,
                    inputPolicy: {
                      ...legacyDefinition.steps[0]!.inputPolicy,
                      [policy]: true,
                    },
                  },
                ],
              },
              /input\/context policy/,
            ] as [string, Partial<WorkflowTemplateDefinition>, RegExp],
        ),
        [
          "provider only",
          {
            steps: [
              {
                ...legacyDefinition.steps[0]!,
                modelOverride: { provider: "provider" },
              },
            ],
          },
          /provider-only/,
        ],
        [
          "provider delimiter collision",
          {
            steps: [
              {
                ...legacyDefinition.steps[0]!,
                modelOverride: { provider: "a/b", modelId: "c" },
              },
            ],
          },
          /cannot round-trip/,
        ],
        [
          "ambiguous model-only delimiter",
          {
            steps: [
              {
                ...legacyDefinition.steps[0]!,
                modelOverride: { modelId: "a/b" },
              },
            ],
          },
          /ambiguous/,
        ],
        [
          "reserved model-only inherit",
          {
            steps: [
              {
                ...legacyDefinition.steps[0]!,
                modelOverride: { modelId: "inherit" },
              },
            ],
          },
          /reserved model value inherit/,
        ],
        [
          "reserved thinking inherit",
          {
            steps: [
              { ...legacyDefinition.steps[0]!, thinkingOverride: "inherit" },
            ],
          },
          /reserved thinking value inherit/,
        ],
        [
          "condition without unsure route",
          condition(false),
          /three-state routing/,
        ],
        [
          "condition with unsure route",
          condition(false, true),
          /three-state routing/,
        ],
        ["condition preview", condition(true), /three-state routing/],
      ];
    for (const [label, definition, reason] of cases) {
      const store = await fresh();
      const template = workflowTemplateSchema.parse({
        ...legacyDefinition,
        ...definition,
        id: "00000000-0000-4000-8000-000000000010",
        createdAtMs: 1,
        updatedAtMs: 1,
      });
      const original = JSON.stringify({
        version: 1,
        templates: [template],
        runs: [],
      });
      await fs.writeFile(store.storeFile, original);
      await expect(store.listWorkflows(), label).rejects.toThrow(reason);
      expect(await fs.readFile(store.storeFile, "utf8"), label).toBe(original);
      const files = await fs.readdir(path.dirname(store.storeFile));
      expect(
        files.some(
          (name) => name.includes("v1-backup") || name.includes(".corrupt-"),
        ),
        label,
      ).toBe(false);
    }
  });

  it("preflights the complete v1 store before creating a backup or converting a neighbor", async () => {
    const store = await fresh();
    const compatible = workflowTemplateSchema.parse({
      ...legacyDefinition,
      id: "00000000-0000-4000-8000-000000000014",
      createdAtMs: 1,
      updatedAtMs: 1,
    });
    const incompatible = workflowTemplateSchema.parse({
      ...legacyDefinition,
      id: "00000000-0000-4000-8000-000000000015",
      createdAtMs: 1,
      updatedAtMs: 1,
      defaultThinkingLevel: "high",
    });
    const original = JSON.stringify({
      version: 1,
      templates: [compatible, incompatible],
      runs: [],
    });
    await fs.writeFile(store.storeFile, original);

    await expect(store.listWorkflows()).rejects.toThrow(
      /default thinking level/,
    );
    expect(await fs.readFile(store.storeFile, "utf8")).toBe(original);
    expect(await fs.readdir(path.dirname(store.storeFile))).not.toContain(
      "workflows.json.v1-backup-123",
    );
    expect(
      (store as unknown as { state: { workflows: unknown[] } }).state.workflows,
    ).toEqual([]);
  });

  it("keeps the v1 source and private candidate on pre-publication filesystem failures", async () => {
    const faults: MigrationFault[] = [
      "backup-write",
      "backup-link",
      "backup-sync",
      "backup-directory-sync",
      "candidate-write",
      "candidate-temp-sync",
      "rename-before",
    ];
    for (const fault of faults) {
      const source = await fresh();
      const template = workflowTemplateSchema.parse({
        ...legacyDefinition,
        id: "00000000-0000-4000-8000-000000000016",
        createdAtMs: 1,
        updatedAtMs: 1,
      });
      const original = JSON.stringify({
        version: 1,
        templates: [template],
        runs: [],
      });
      await fs.writeFile(source.storeFile, original);
      const failed = new WorkflowStore(
        path.dirname(source.storeFile),
        undefined,
        () => 123,
        fileSystemWithMigrationFault(source.storeFile, fault),
      );

      await expect(failed.listWorkflows(), fault).rejects.toThrow(
        /Could not migrate v1 workflow metadata safely/,
      );
      expect(await fs.readFile(source.storeFile, "utf8"), fault).toBe(original);
      expect(
        (failed as unknown as { state: { workflows: unknown[] } }).state
          .workflows,
        fault,
      ).toEqual([]);
      expect(
        (await fs.readdir(path.dirname(source.storeFile))).some((name) =>
          name.includes(".corrupt-"),
        ),
        fault,
      ).toBe(false);
      const restarted = new WorkflowStore(path.dirname(source.storeFile));
      expect(await restarted.getWorkflow(template.id), fault).toMatchObject({
        id: template.id,
      });
    }
  });

  it("reports post-publication filesystem uncertainty without publishing an empty in-memory store", async () => {
    const faults: MigrationFault[] = [
      "rename-after",
      "candidate-sync",
      "directory-sync",
      "candidate-reread",
    ];
    for (const fault of faults) {
      const source = await fresh();
      const template = workflowTemplateSchema.parse({
        ...legacyDefinition,
        id: "00000000-0000-4000-8000-000000000017",
        createdAtMs: 1,
        updatedAtMs: 1,
      });
      await fs.writeFile(
        source.storeFile,
        JSON.stringify({ version: 1, templates: [template], runs: [] }),
      );
      const failed = new WorkflowStore(
        path.dirname(source.storeFile),
        undefined,
        () => 123,
        fileSystemWithMigrationFault(source.storeFile, fault),
      );

      await expect(failed.listWorkflows(), fault).rejects.toThrow(
        /on-disk outcome/,
      );
      expect(
        (failed as unknown as { state: { workflows: unknown[] } }).state
          .workflows,
        fault,
      ).toEqual([]);
      expect(
        JSON.parse(await fs.readFile(source.storeFile, "utf8")),
        fault,
      ).toMatchObject({
        version: 3,
        workflows: [{ id: template.id }],
      });
      expect(
        (await fs.readdir(path.dirname(source.storeFile))).some((name) =>
          name.includes(".corrupt-"),
        ),
        fault,
      ).toBe(false);
      const restarted = new WorkflowStore(path.dirname(source.storeFile));
      expect(await restarted.getWorkflow(template.id), fault).toMatchObject({
        id: template.id,
      });
    }
  });

  it("rejects incompatible legacy creates and updates without changing disk or restart state", async () => {
    const store = await fresh();
    const template = await store.createTemplate(legacyDefinition);
    const original = await fs.readFile(store.storeFile, "utf8");

    await expect(
      store.createTemplate({
        ...legacyDefinition,
        defaultModel: { modelId: "model" },
      }),
    ).rejects.toThrow(/default model/);
    expect(await fs.readFile(store.storeFile, "utf8")).toBe(original);
    expect(
      (
        await new WorkflowStore(path.dirname(store.storeFile)).listTemplates()
      ).map((item) => item.id),
    ).toEqual([template.id]);

    await expect(
      store.updateTemplate(template.id, {
        ...legacyDefinition,
        steps: [
          {
            ...legacyDefinition.steps[0]!,
            modelOverride: { provider: "only-provider" },
          },
        ],
      }),
    ).rejects.toThrow(/provider-only model override/);
    expect(await fs.readFile(store.storeFile, "utf8")).toBe(original);
    await expect(
      new WorkflowStore(path.dirname(store.storeFile)).getTemplate(template.id),
    ).resolves.toMatchObject({
      steps: [{ promptParts: [{ type: "text", text: "Do the work" }] }],
    });
  });

  it("preserves a legacy template workspace scope during migration", async () => {
    const store = await fresh();
    const template = await store.createTemplate({
      ...legacyDefinition,
      workspaceId: "workspace-a",
    });
    await fs.writeFile(
      store.storeFile,
      JSON.stringify({ version: 1, templates: [template], runs: [] }),
    );
    const migrated = new WorkflowStore(path.dirname(store.storeFile));
    expect(
      (await migrated.listWorkflows("workspace-a")).map(({ id }) => id),
    ).toEqual([template.id]);
    expect(await migrated.listWorkflows("workspace-b")).toEqual([]);
  });

  it("migrates approval before a non-entry legacy step without disconnecting it", async () => {
    const store = await fresh();
    const template = await store.createTemplate({
      ...legacyDefinition,
      steps: [
        ...legacyDefinition.steps,
        {
          ...legacyDefinition.steps[0]!,
          id: "review",
          name: "Review",
          startPolicy: "manualApproval",
        },
      ],
      transitions: [
        {
          id: "to-review",
          fromStepId: "work",
          kind: "always",
          toStepId: "review",
        },
      ],
    });
    await fs.writeFile(
      store.storeFile,
      JSON.stringify({ version: 1, templates: [template], runs: [] }),
    );
    const migrated = new WorkflowStore(
      path.dirname(store.storeFile),
      undefined,
      () => 123,
    );
    const workflow = await migrated.getWorkflow(template.id);
    expect(workflow.nodes.some((node) => node.role === "human")).toBe(true);
    expect(workflow.entryNodeId).toMatch(/^[0-9a-f-]{36}$/i);
    for (const node of workflow.nodes)
      expect(node.id).toMatch(/^[0-9a-f-]{36}$/i);
    for (const relationship of workflow.relationships)
      expect(relationship.id).toMatch(/^[0-9a-f-]{36}$/i);
  });

  it("persists canonical run envelopes across reload without fabricating legacy history", async () => {
    const store = await fresh();
    const definition = agentWorkflowDefinition();
    await store.createWorkflow(definition, "workspace");
    const run = await store.createWorkflowRun(
      createWorkflowRoleRun(definition, "workspace"),
    );
    const reloaded = new WorkflowStore(path.dirname(store.storeFile));
    expect(await reloaded.getWorkflowRun(run.id)).toEqual(run);
    expect(await reloaded.listRuns("workspace")).toEqual([]);
  });

  it("rejects stale canonical run writes with a durable revision precondition", async () => {
    const store = await fresh();
    const definition = agentWorkflowDefinition();
    const run = await store.createWorkflowRun(
      createWorkflowRoleRun(definition, "workspace"),
    );
    const stopped = await store.updateWorkflowRun({
      ...run,
      status: "stopped",
      occurrences: run.occurrences.map((occurrence) => ({
        ...occurrence,
        status: "cancelled" as const,
      })),
      completedAtMs: 2,
      updatedAtMs: 2,
    });

    await expect(
      store.updateWorkflowRun({ ...run, updatedAtMs: 3 }),
    ).rejects.toThrow(
      `Workflow run revision conflict: expected ${run.revision}, found ${stopped.revision}.`,
    );
    expect(await store.getWorkflowRun(run.id)).toEqual(stopped);
  });

  it("persists resolved explicit handoffs for restart recovery", async () => {
    const store = await fresh();
    const definition = agentWorkflowDefinition();
    const initial = createWorkflowRoleRun(definition, "workspace");
    const run = {
      ...initial,
      occurrences: initial.occurrences.map((occurrence) => ({
        ...occurrence,
        resolvedInputBindings: [
          {
            sourceNodeId: nativeWorkerId,
            sourceValue: "finalOutput" as const,
            label: "Saved source",
            value: "bounded saved output",
          },
        ],
      })),
    };
    await store.createWorkflowRun(run);
    const restarted = new WorkflowStore(path.dirname(store.storeFile));
    expect(
      (await restarted.getWorkflowRun(run.id)).occurrences[0]!
        .resolvedInputBindings,
    ).toEqual(run.occurrences[0]!.resolvedInputBindings);
  });

  it("migrates v2 node identities, preserves snapshots and legacy runs, and backs up raw data", async () => {
    const store = await fresh();
    const definition = {
      ...agentWorkflowDefinition(),
      id: "workflow-00000000-0000-4000-8000-000000000005",
      entryNodeId: "plan",
      nodes: [
        {
          id: "plan",
          name: "Duplicate",
          role: "worker" as const,
          config: { instructions: "plan" },
        },
        {
          id: "deliver",
          name: "Duplicate",
          role: "worker" as const,
          config: { instructions: "deliver" },
          inputBindings: [
            { sourceNodeId: "plan", sourceValue: "finalOutput" as const },
          ],
        },
      ],
      relationships: [
        { id: "plan-deliver", from: "plan", to: { nodeId: "deliver" } },
      ],
    };
    const canonicalRunDefinition = {
      ...definition,
      id: "00000000-0000-4000-8000-000000000005",
      entryNodeId: nativeWorkerId,
      nodes: definition.nodes.map((node, index) => ({
        ...node,
        id:
          index === 0 ? nativeWorkerId : "00000000-0000-4000-8000-000000000006",
        ...(node.inputBindings
          ? {
              inputBindings: node.inputBindings.map((binding) => ({
                ...binding,
                sourceNodeId: nativeWorkerId,
              })),
            }
          : {}),
      })),
      relationships: [
        {
          id: "00000000-0000-4000-8000-000000000007",
          from: nativeWorkerId,
          to: { nodeId: "00000000-0000-4000-8000-000000000006" },
        },
      ],
    };
    const run = createWorkflowRoleRun(canonicalRunDefinition, "workspace");
    const legacyRoleRun = {
      ...run,
      definition,
      occurrences: run.occurrences.map((occurrence) => ({
        ...occurrence,
        nodeId: "plan",
      })),
    };
    const legacyRun = createWorkflowRun({
      template: await store.createTemplate(legacyDefinition),
      workspaceId: "workspace",
      inputs: {},
    });
    const source = {
      version: 2,
      workflows: [definition],
      occurrences: [],
      runs: [legacyRoleRun],
      legacyRuns: [legacyRun],
      workflowScopes: { [definition.id]: "workspace" },
    };
    const raw = JSON.stringify(source);
    await fs.writeFile(store.storeFile, raw);

    const migrated = new WorkflowStore(
      path.dirname(store.storeFile),
      undefined,
      () => 123,
    );
    const workflow = (await migrated.listWorkflows())[0]!;
    expect(workflow.id).not.toBe(definition.id);
    expect(workflow.id).toMatch(/^[0-9a-f-]{36}$/i);
    const ids = new Set(workflow.nodes.map((node) => node.id));
    expect([...ids]).toHaveLength(2);
    for (const id of ids) expect(id).toMatch(/^[0-9a-f-]{36}$/i);
    expect(workflow.entryNodeId).toBe(workflow.nodes[0]!.id);
    expect(workflow.relationships[0]).toMatchObject({
      from: workflow.nodes[0]!.id,
      to: { nodeId: workflow.nodes[1]!.id },
    });
    expect(workflow.relationships[0]!.id).toMatch(/^[0-9a-f-]{36}$/i);
    expect(workflow.nodes[1]!.inputBindings).toEqual([
      { sourceNodeId: workflow.nodes[0]!.id, sourceValue: "finalOutput" },
    ]);
    const migratedRun = await migrated.getWorkflowRun(run.id);
    expect(migratedRun.id).toBe(run.id);
    expect(migratedRun.occurrences[0]!.nodeId).toBe(
      migratedRun.definition.entryNodeId,
    );
    // Legacy IDs map once per workflow, including immutable run snapshots;
    // duplicate display labels are never consulted for this resolution.
    expect(migratedRun.definition.nodes.map((node) => node.id)).toEqual(
      workflow.nodes.map((node) => node.id),
    );
    const renamed = await migrated.updateWorkflow(
      {
        ...workflow,
        revision: 2,
        nodes: workflow.nodes.map((node, index) => ({
          ...node,
          name: index === 0 ? "Renamed duplicate" : node.name,
        })),
      },
      "workspace",
    );
    expect(renamed.nodes[0]!.id).toBe(workflow.nodes[0]!.id);
    expect(
      (await migrated.getWorkflowRun(run.id)).definition.nodes[0]!.name,
    ).toBe("Duplicate");
    expect(await migrated.getRun(legacyRun.id)).toEqual(legacyRun);
    expect(
      await fs.readFile(`${store.storeFile}.v2-node-id-backup-123`, "utf8"),
    ).toBe(raw);
    expect(JSON.parse(await fs.readFile(store.storeFile, "utf8")).version).toBe(
      3,
    );

    const reloaded = new WorkflowStore(
      path.dirname(store.storeFile),
      undefined,
      () => 123,
    );
    expect(await reloaded.getWorkflow(workflow.id)).toEqual(renamed);
    expect(await fs.readdir(path.dirname(store.storeFile))).not.toContain(
      "workflows.json.v2-node-id-backup-123-2",
    );
  });

  it("preserves malformed v3 data byte-for-byte and rejects it", async () => {
    const store = await fresh();
    const original = JSON.stringify({
      version: 3,
      workflows: [
        { workspaceId: "workspace", definition: agentWorkflowDefinition() },
      ],
      runs: [],
    });
    await fs.writeFile(store.storeFile, original);

    await expect(store.listWorkflows()).rejects.toBeInstanceOf(
      UnsupportedWorkflowStoreVersionError,
    );
    expect(await fs.readFile(store.storeFile, "utf8")).toBe(original);
    expect(await fs.readdir(path.dirname(store.storeFile))).not.toContain(
      "workflows.json.v3-backup-123",
    );
  });

  it("preserves legacy timeout definitions with explicit recovery guidance", async () => {
    const store = await fresh();
    const original = JSON.stringify({
      version: 3,
      workflows: [
        {
          ...agentWorkflowDefinition(),
          nodes: [
            {
              ...agentWorkflowDefinition().nodes[0],
              execution: { timeoutSeconds: 60 },
            },
          ],
        },
      ],
      occurrences: [],
      runs: [],
      legacyRuns: [],
      workflowScopes: {},
    });
    await fs.writeFile(store.storeFile, original);

    await expect(store.listWorkflows()).rejects.toThrow(
      "Workflow metadata contains unsupported Timeout seconds. Remove each execution.timeoutSeconds value before reopening Pi Deck; timeout limits cannot be enforced.",
    );
    expect(await fs.readFile(store.storeFile, "utf8")).toBe(original);
  });

  it("preserves malformed v3 and future stores byte-for-byte and rejects them", async () => {
    const store = await fresh();
    const malformedV3 = '{"version":3,"workflows":[]}';
    await fs.writeFile(store.storeFile, malformedV3);

    await expect(store.listWorkflows()).rejects.toBeInstanceOf(
      UnsupportedWorkflowStoreVersionError,
    );
    expect(await fs.readFile(store.storeFile, "utf8")).toBe(malformedV3);

    const futureStore = '{"version":4,"workflows":[],"runs":[]}';
    await fs.writeFile(store.storeFile, futureStore);
    const reloaded = new WorkflowStore(path.dirname(store.storeFile));
    await expect(reloaded.listWorkflows()).rejects.toBeInstanceOf(
      UnsupportedWorkflowStoreVersionError,
    );
    expect(await fs.readFile(store.storeFile, "utf8")).toBe(futureStore);
  });

  it("retains ordinary v3 persistence and corrupt-file fallback with an injected filesystem", async () => {
    const store = await fresh(fs);
    await store.createWorkflow(agentWorkflowDefinition());
    const directory = path.dirname(store.storeFile);
    await expect(
      new WorkflowStore(directory, undefined, () => 123, fs).getWorkflow(
        nativeWorkflowId,
      ),
    ).resolves.toEqual(agentWorkflowDefinition());

    await fs.writeFile(store.storeFile, "not-json");
    const recovered = new WorkflowStore(directory, undefined, () => 123, fs);
    expect(await recovered.listWorkflows()).toEqual([]);
    expect(
      (await fs.readdir(directory)).some((name) =>
        name.startsWith("workflows.json.corrupt-"),
      ),
    ).toBe(true);
    expect(
      JSON.parse(await fs.readFile(store.storeFile, "utf8")),
    ).toMatchObject({
      version: 3,
      workflows: [],
    });
  });
});
