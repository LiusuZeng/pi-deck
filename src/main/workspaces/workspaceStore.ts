import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { chatSessionSummarySchema } from "../../shared/ipcSchemas.js";
import type { ChatSessionSummary } from "../../shared/types.js";
import type { DiagnosticsRecorder } from "../diagnostics/diagnostics.js";
import {
  canonicalProjectPath,
  canonicalSessionFilePath,
} from "../filesystemIdentity.js";

const workspaceRecordSchema = z
  .object({
    id: z.string().uuid(),
    name: z.string().min(1).max(120),
    // The built-in default bucket is a directory-independent workspace for
    // sessions that have not been explicitly grouped. Older metadata files
    // omit this field and continue to represent named workspaces.
    isDefault: z.boolean().optional(),
    defaultProjectId: z.string().min(1).optional(),
    legacyProjectId: z.string().min(1).optional(),
    // Optional for v1 compatibility: old workspaces.json files have no
    // exclusions, while migrated legacy workspaces can remember a deliberate
    // removal without modifying Pi's JSONL file.
    legacyExcludedSessionFiles: z.array(z.string().min(1)).optional(),
    createdAtMs: z.number(),
    updatedAtMs: z.number(),
    lastOpenedAtMs: z.number(),
    archivedAtMs: z.number().optional(),
  })
  .strict();

const workspaceSessionRefSchema = z
  .object({
    workspaceId: z.string().uuid(),
    sessionFile: z.string().min(1),
    sessionId: z.string().min(1).optional(),
    cwd: z.string().min(1).optional(),
    canonicalCwd: z.string().min(1).optional(),
    title: z.string().min(1).optional(),
    titleOverride: z.string().min(1).max(120).optional(),
    preview: z.string().min(1).optional(),
    addedAtMs: z.number(),
    lastSeenAtMs: z.number(),
    lastKnownUpdatedAtMs: z.number().optional(),
    createdAtMs: z.number().optional(),
    completedAtMs: z.number().optional(),
    messageCount: z.number().int().min(0).optional(),
    messageCountIsComplete: z.boolean().optional(),
    updatedAtIsEstimated: z.boolean().optional(),
    missingSinceMs: z.number().optional(),
    archivedAtMs: z.number().optional(),
    // Set only when the containing workspace archive cascaded to this ref.
    // An independently archived session leaves this unset so restoring the
    // workspace does not unexpectedly make it visible again.
    archivedByWorkspaceId: z.string().uuid().optional(),
  })
  .strict();

const workspaceStoreFileV1Schema = z
  .object({
    version: z.literal(1),
    activeWorkspaceId: z.string().uuid().optional(),
    projectsMigrationCompletedAtMs: z.number().optional(),
    workspaces: z.array(workspaceRecordSchema),
    sessionRefs: z.array(workspaceSessionRefSchema),
  })
  .strict()
  .superRefine((value, ctx) => {
    const workspaceIds = new Set<string>();
    for (const [index, workspace] of value.workspaces.entries()) {
      if (workspaceIds.has(workspace.id)) {
        ctx.addIssue({
          code: "custom",
          message: `Duplicate workspace id: ${workspace.id}`,
          path: ["workspaces", index, "id"],
        });
      }
      workspaceIds.add(workspace.id);
      const exclusions = workspace.legacyExcludedSessionFiles ?? [];
      if (new Set(exclusions).size !== exclusions.length) {
        ctx.addIssue({
          code: "custom",
          message: "Duplicate legacy session exclusions are not allowed.",
          path: ["workspaces", index, "legacyExcludedSessionFiles"],
        });
      }
    }
    if (
      value.activeWorkspaceId !== undefined &&
      !workspaceIds.has(value.activeWorkspaceId)
    ) {
      ctx.addIssue({
        code: "custom",
        message: "Active workspace does not exist.",
        path: ["activeWorkspaceId"],
      });
    }
    const sessionFiles = new Set<string>();
    for (const [index, ref] of value.sessionRefs.entries()) {
      if (!workspaceIds.has(ref.workspaceId)) {
        ctx.addIssue({
          code: "custom",
          message: "Session reference points to an unknown workspace.",
          path: ["sessionRefs", index, "workspaceId"],
        });
      }
      if (sessionFiles.has(ref.sessionFile)) {
        ctx.addIssue({
          code: "custom",
          message: `A session file may belong to only one workspace: ${ref.sessionFile}`,
          path: ["sessionRefs", index, "sessionFile"],
        });
      }
      sessionFiles.add(ref.sessionFile);
      const owner = value.workspaces.find(
        (workspace) => workspace.id === ref.workspaceId,
      );
      if (owner?.legacyExcludedSessionFiles?.includes(ref.sessionFile)) {
        ctx.addIssue({
          code: "custom",
          message: "A workspace cannot exclude one of its assigned sessions.",
          path: ["sessionRefs", index, "sessionFile"],
        });
      }
    }
  });

const createWorkspaceInputSchema = z
  .object({
    name: z.string(),
    defaultProjectId: z.string().min(1).optional(),
  })
  .strict();

const updateWorkspaceInputSchema = z
  .object({
    workspaceId: z.string().uuid(),
    name: z.string().optional(),
    defaultProjectId: z.string().min(1).nullable().optional(),
  })
  .strict()
  .refine(
    (value) => value.name !== undefined || value.defaultProjectId !== undefined,
    "At least one workspace property must be updated.",
  );

const legacyProjectRecordSchema = z
  .object({
    id: z.string().min(1),
    displayName: z.string().min(1),
    createdAtMs: z.number(),
    updatedAtMs: z.number(),
    lastOpenedAtMs: z.number(),
    archivedAtMs: z.number().optional(),
  })
  .strict();

const legacyProjectSessionRefSchema = z
  .object({
    projectId: z.string().min(1),
    sessionFile: z.string().min(1),
    sessionId: z.string().min(1).optional(),
    cwd: z.string().min(1).optional(),
    canonicalCwd: z.string().min(1).optional(),
    title: z.string().min(1).optional(),
    titleOverride: z.string().min(1).max(120).optional(),
    preview: z.string().min(1).optional(),
    addedAtMs: z.number(),
    lastSeenAtMs: z.number(),
    lastKnownUpdatedAtMs: z.number().optional(),
    createdAtMs: z.number().optional(),
    completedAtMs: z.number().optional(),
    messageCount: z.number().int().min(0).optional(),
    messageCountIsComplete: z.boolean().optional(),
    updatedAtIsEstimated: z.boolean().optional(),
    missingSinceMs: z.number().optional(),
  })
  .strict();

const legacyProjectMigrationInputSchema = z
  .object({
    activeProjectId: z.string().min(1).optional(),
    projects: z.array(legacyProjectRecordSchema),
    sessionRefs: z.array(legacyProjectSessionRefSchema),
    bootstrapWorkspace: z
      .object({
        name: z.string(),
        defaultProjectId: z.string().min(1).optional(),
      })
      .strict()
      .optional(),
  })
  .strict();

export type WorkspaceRecord = z.infer<typeof workspaceRecordSchema>;
export type WorkspaceSessionRef = z.infer<typeof workspaceSessionRefSchema>;
export type WorkspaceStoreFileV1 = z.infer<typeof workspaceStoreFileV1Schema>;
export type CreateWorkspaceInput = z.input<typeof createWorkspaceInputSchema>;
export type UpdateWorkspaceInput = z.input<typeof updateWorkspaceInputSchema>;
export type LegacyProjectRecord = z.infer<typeof legacyProjectRecordSchema>;
export type LegacyProjectSessionRef = z.infer<
  typeof legacyProjectSessionRefSchema
>;
export type LegacyProjectMigrationInput = z.input<
  typeof legacyProjectMigrationInputSchema
>;

/** Local store projection; the integration layer owns the public IPC DTO. */
export interface WorkspaceListResult {
  activeWorkspaceId?: string;
  activeWorkspace?: WorkspaceRecord;
  workspaces: WorkspaceRecord[];
  archivedWorkspaces?: WorkspaceRecord[];
}

export interface WorkspaceSessionMutationResult {
  workspaceId: string;
  sessionFile: string;
  previousWorkspaceId?: string;
}

export const defaultWorkspaceName = "Default workspace";

const emptyStore = (): WorkspaceStoreFileV1 => ({
  version: 1,
  workspaces: [],
  sessionRefs: [],
});

/**
 * Durable, app-owned workspace metadata. Session JSONL files are deliberately
 * never opened, moved, or deleted by this store; callers validate them before
 * adding a membership and refresh the cache with repository summaries.
 */
export class WorkspaceStore {
  readonly storeFile: string;
  private state: WorkspaceStoreFileV1 = emptyStore();
  private loaded = false;
  private loadPromise: Promise<void> | undefined;
  private persistQueue: Promise<void> = Promise.resolve();
  private generation = 0;
  private persistedGeneration = 0;

  constructor(
    private readonly piDeckHome: string,
    private readonly diagnostics?: DiagnosticsRecorder,
  ) {
    this.storeFile = path.join(piDeckHome, "workspaces.json");
  }

  async loadIfNeeded(): Promise<void> {
    if (this.loaded) return;
    if (this.loadPromise) {
      await this.loadPromise;
      return;
    }
    this.loadPromise = this.load();
    try {
      await this.loadPromise;
    } finally {
      this.loadPromise = undefined;
    }
  }

  async list(): Promise<WorkspaceListResult> {
    await this.loadIfNeeded();
    return this.listSync();
  }

  async getActiveWorkspace(): Promise<WorkspaceRecord | undefined> {
    await this.loadIfNeeded();
    const workspace = this.getActiveWorkspaceSync();
    return workspace ? cloneWorkspace(workspace) : undefined;
  }

  async getWorkspace(
    workspaceId: string,
  ): Promise<WorkspaceRecord | undefined> {
    const id = z.string().uuid().parse(workspaceId);
    await this.loadIfNeeded();
    const workspace = this.state.workspaces.find(
      (workspace) => workspace.id === id,
    );
    return workspace ? cloneWorkspace(workspace) : undefined;
  }

  async getWorkspaceByLegacyProjectId(
    legacyProjectId: string,
  ): Promise<WorkspaceRecord | undefined> {
    const id = z.string().min(1).parse(legacyProjectId);
    await this.loadIfNeeded();
    const workspace = this.state.workspaces.find(
      (workspace) => workspace.legacyProjectId === id,
    );
    return workspace ? cloneWorkspace(workspace) : undefined;
  }

  /**
   * Ensure the built-in directory-independent workspace exists. Creation is
   * intentionally separate from `create()` so user-created workspaces never
   * become the implicit default by accident.
   */
  async ensureDefaultWorkspace(
    options: { activate?: boolean } = {},
  ): Promise<WorkspaceRecord> {
    await this.loadIfNeeded();
    return this.transact(() => {
      const existing = this.state.workspaces.find(
        (workspace) => workspace.isDefault === true,
      );
      if (existing !== undefined) {
        const shouldActivate =
          options.activate === true &&
          this.state.activeWorkspaceId !== existing.id;
        if (!shouldActivate && existing.archivedAtMs === undefined) {
          return {
            next: this.state,
            result: cloneWorkspace(existing),
            changed: false,
          };
        }

        const now = Date.now();
        const index = this.requireWorkspaceIndex(existing.id);
        const restored: WorkspaceRecord = {
          ...existing,
          ...(existing.archivedAtMs !== undefined
            ? { archivedAtMs: undefined }
            : {}),
          updatedAtMs: now,
          lastOpenedAtMs: options.activate ? now : existing.lastOpenedAtMs,
        };
        return {
          next: {
            ...this.state,
            ...(options.activate ? { activeWorkspaceId: existing.id } : {}),
            workspaces: replaceAt(this.state.workspaces, index, restored),
          },
          result: cloneWorkspace(restored),
          changed: true,
        };
      }

      const now = Date.now();
      const workspace: WorkspaceRecord = {
        id: randomUUID(),
        name: defaultWorkspaceName,
        isDefault: true,
        createdAtMs: now,
        updatedAtMs: now,
        lastOpenedAtMs: now,
      };
      return {
        next: {
          ...this.state,
          ...(options.activate ? { activeWorkspaceId: workspace.id } : {}),
          workspaces: [...this.state.workspaces, workspace],
        },
        result: cloneWorkspace(workspace),
        changed: true,
      };
    });
  }

  async create(input: CreateWorkspaceInput): Promise<WorkspaceRecord> {
    const parsed = createWorkspaceInputSchema.parse(input);
    const name = normalizeWorkspaceName(parsed.name);
    await this.loadIfNeeded();
    const now = Date.now();
    const workspace: WorkspaceRecord = {
      id: randomUUID(),
      name,
      ...(parsed.defaultProjectId
        ? { defaultProjectId: parsed.defaultProjectId }
        : {}),
      createdAtMs: now,
      updatedAtMs: now,
      lastOpenedAtMs: now,
    };
    await this.commit((state) => ({
      ...state,
      activeWorkspaceId: workspace.id,
      workspaces: [...state.workspaces, workspace],
    }));
    return cloneWorkspace(workspace);
  }

  async update(input: UpdateWorkspaceInput): Promise<WorkspaceRecord> {
    const parsed = updateWorkspaceInputSchema.parse(input);
    const name =
      parsed.name === undefined
        ? undefined
        : normalizeWorkspaceName(parsed.name);
    await this.loadIfNeeded();
    const index = this.requireOpenWorkspaceIndex(parsed.workspaceId);
    const existing = this.state.workspaces[index]!;
    if (existing.isDefault === true) {
      throw new Error(
        "The default workspace cannot be renamed or assigned a folder.",
      );
    }
    const { defaultProjectId: _defaultProjectId, ...withoutDefaultProjectId } =
      existing;
    const base =
      parsed.defaultProjectId === null ? withoutDefaultProjectId : existing;
    const now = Date.now();
    const next: WorkspaceRecord = {
      ...base,
      ...(name === undefined ? {} : { name }),
      ...(parsed.defaultProjectId === undefined
        ? {}
        : parsed.defaultProjectId === null
          ? {}
          : { defaultProjectId: parsed.defaultProjectId }),
      updatedAtMs: now,
    };
    await this.commit((state) => {
      const index = this.requireOpenWorkspaceIndex(parsed.workspaceId, state);
      const existing = state.workspaces[index]!;
      const {
        defaultProjectId: _defaultProjectId,
        ...withoutDefaultProjectId
      } = existing;
      const base =
        parsed.defaultProjectId === null ? withoutDefaultProjectId : existing;
      const next: WorkspaceRecord = {
        ...base,
        ...(name === undefined ? {} : { name }),
        ...(parsed.defaultProjectId === undefined
          ? {}
          : parsed.defaultProjectId === null
            ? {}
            : { defaultProjectId: parsed.defaultProjectId }),
        updatedAtMs: now,
      };
      return {
        ...state,
        workspaces: replaceAt(state.workspaces, index, next),
      };
    });
    return cloneWorkspace(next);
  }

  async select(workspaceId: string): Promise<WorkspaceRecord> {
    const id = z.string().uuid().parse(workspaceId);
    await this.loadIfNeeded();
    const index = this.requireOpenWorkspaceIndex(id);
    const existing = this.state.workspaces[index]!;
    const now = Date.now();
    const next = {
      ...existing,
      updatedAtMs: now,
      lastOpenedAtMs: now,
    };
    await this.commit((state) => {
      const index = this.requireOpenWorkspaceIndex(id, state);
      const existing = state.workspaces[index]!;
      const next = {
        ...existing,
        updatedAtMs: now,
        lastOpenedAtMs: now,
      };
      return {
        ...state,
        activeWorkspaceId: id,
        workspaces: replaceAt(state.workspaces, index, next),
      };
    });
    return cloneWorkspace(next);
  }

  async archive(workspaceId: string): Promise<WorkspaceRecord> {
    const id = z.string().uuid().parse(workspaceId);
    await this.loadIfNeeded();
    return this.transact(() => {
      const index = this.requireOpenWorkspaceIndex(id);
      const existing = this.state.workspaces[index]!;
      if (existing.isDefault === true) {
        throw new Error("The default workspace cannot be archived.");
      }
      const now = Date.now();
      const archived = {
        ...existing,
        updatedAtMs: now,
        archivedAtMs: now,
      };
      const workspaces = replaceAt(this.state.workspaces, index, archived);
      const sessionRefs = this.state.sessionRefs.map((ref) =>
        ref.workspaceId === id && ref.archivedAtMs === undefined
          ? {
              ...ref,
              archivedAtMs: now,
              archivedByWorkspaceId: id,
            }
          : ref,
      );
      const nextActiveWorkspaceId =
        this.state.activeWorkspaceId === id
          ? workspaces
              .filter((workspace) => workspace.archivedAtMs === undefined)
              .sort(
                (left, right) => right.lastOpenedAtMs - left.lastOpenedAtMs,
              )[0]?.id
          : this.state.activeWorkspaceId;
      return {
        next: {
          ...this.state,
          ...(nextActiveWorkspaceId
            ? { activeWorkspaceId: nextActiveWorkspaceId }
            : { activeWorkspaceId: undefined }),
          workspaces,
          sessionRefs,
        },
        result: cloneWorkspace(archived),
        changed: true,
      };
    });
  }

  /** Restore a workspace and only the session refs archived by its cascade. */
  async restore(workspaceId: string): Promise<WorkspaceRecord> {
    const id = z.string().uuid().parse(workspaceId);
    await this.loadIfNeeded();
    return this.transact(() => {
      const index = this.requireWorkspaceIndex(id);
      const existing = this.state.workspaces[index]!;
      if (existing.isDefault === true) {
        throw new Error("The default workspace cannot be restored.");
      }
      if (existing.archivedAtMs === undefined) {
        return {
          next: this.state,
          result: cloneWorkspace(existing),
          changed: false,
          persistIfDirty: true,
        };
      }
      const now = Date.now();
      const { archivedAtMs: _archivedAtMs, ...withoutArchive } = existing;
      const restored = {
        ...withoutArchive,
        updatedAtMs: now,
        lastOpenedAtMs: now,
      };
      const sessionRefs = this.state.sessionRefs.map((ref) => {
        if (ref.archivedByWorkspaceId !== id) return ref;
        const {
          archivedAtMs: _sessionArchivedAtMs,
          archivedByWorkspaceId: _sessionArchivedByWorkspaceId,
          ...withoutCascadeArchive
        } = ref;
        return withoutCascadeArchive;
      });
      return {
        next: {
          ...this.state,
          activeWorkspaceId: id,
          workspaces: replaceAt(this.state.workspaces, index, restored),
          sessionRefs,
        },
        result: cloneWorkspace(restored),
        changed: true,
      };
    });
  }

  async upsertSessionRef(
    workspaceId: string,
    summary: ChatSessionSummary,
  ): Promise<WorkspaceSessionMutationResult> {
    return this.upsertSessionRefs(workspaceId, [summary], {
      clearLegacyExclusions: true,
    }).then((results) => results[0]!);
  }

  /**
   * Apply a repository refresh in one transaction. The final state is checked
   * against the strict schema before it replaces in-memory metadata.
   */
  async upsertSessionRefs(
    workspaceId: string,
    summaries: readonly ChatSessionSummary[],
    options: {
      missingSessionFiles?: readonly string[];
      /** Set only for an explicit add; automatic legacy discovery must not clear removals. */
      clearLegacyExclusions?: boolean;
      /** Permit metadata-only refreshes for refs in an archived workspace. */
      allowArchived?: boolean;
      /** Recovery must only update refs still owned by this workspace and still marked missing. */
      requireMissingRefs?: boolean;
    } = {},
  ): Promise<WorkspaceSessionMutationResult[]> {
    const id = z.string().uuid().parse(workspaceId);
    const parsedSummaries = summaries.map((summary) =>
      chatSessionSummarySchema.parse(summary),
    );
    const missing = (options.missingSessionFiles ?? []).map((file) =>
      z.string().min(1).parse(file),
    );
    const [canonicalSummaries, canonicalMissing] = await Promise.all([
      Promise.all(
        parsedSummaries.map(async (summary) => ({
          summary,
          sessionFile: await canonicalSessionFilePath(summary.sessionFile),
          canonicalCwd: summary.cwd
            ? await canonicalProjectPath(summary.cwd)
            : undefined,
        })),
      ),
      Promise.all(missing.map(canonicalSessionFilePath)),
    ]);
    ensureDistinct(
      canonicalSummaries.map((item) => item.sessionFile),
      "session summaries",
    );
    await this.loadIfNeeded();
    const now = Date.now();
    const buildMutation = (state: WorkspaceStoreFileV1) => {
      const targetWorkspaceIndex =
        options.allowArchived === true
          ? this.requireWorkspaceIndex(id, state)
          : this.requireOpenWorkspaceIndex(id, state);
      const refs = [...state.sessionRefs];
      let workspaces = state.workspaces;
      let workspaceChanged = false;
      const byFile = new Map(
        refs.map((ref, index) => [ref.sessionFile, index]),
      );
      const targetLegacyExclusions = new Set(
        workspaces[targetWorkspaceIndex]?.legacyExcludedSessionFiles ?? [],
      );
      const results: WorkspaceSessionMutationResult[] = [];
      let changed = false;
      for (const { summary, sessionFile, canonicalCwd } of canonicalSummaries) {
        const existingIndex = byFile.get(sessionFile);
        const existing =
          existingIndex === undefined ? undefined : refs[existingIndex];
        // Missing-ref recovery is a focused revalidation of an existing explicit
        // membership. If the ref was intentionally removed or moved while the
        // filesystem check was in flight, do not recreate or steal it.
        if (
          options.requireMissingRefs === true &&
          (existing === undefined ||
            existing.workspaceId !== id ||
            existing.missingSinceMs === undefined)
        ) {
          continue;
        }
        // Batched upserts are repository discovery, not an explicit user move.
        // They may refresh refs already owned by the target or claim unassigned
        // files, but must not undo a legacy removal or steal another workspace's
        // membership. Explicit upsertSessionRef/moveSession clear tombstones.
        if (
          options.clearLegacyExclusions !== true &&
          (targetLegacyExclusions.has(sessionFile) ||
            (existing !== undefined && existing.workspaceId !== id))
        ) {
          continue;
        }
        const candidate = sessionRefFromSummary(
          id,
          sessionFile,
          summary,
          existing,
          now,
          canonicalCwd,
        );
        if (existing && sameSessionRefData(existing, candidate)) {
          results.push({
            workspaceId: id,
            sessionFile,
            ...(existing.workspaceId === id
              ? {}
              : { previousWorkspaceId: existing.workspaceId }),
          });
          continue;
        }
        if (existingIndex === undefined) {
          byFile.set(sessionFile, refs.length);
          refs.push(candidate);
        } else {
          refs[existingIndex] = candidate;
        }
        if (
          options.clearLegacyExclusions === true &&
          existing?.workspaceId !== undefined &&
          existing.workspaceId !== id
        ) {
          const sourceIndex = workspaces.findIndex(
            (workspace) => workspace.id === existing.workspaceId,
          );
          const source = sourceIndex < 0 ? undefined : workspaces[sourceIndex];
          if (source?.legacyProjectId !== undefined) {
            const nextSource = addLegacySessionExclusion(
              source,
              sessionFile,
              now,
            );
            if (nextSource !== source) {
              workspaces = replaceAt(workspaces, sourceIndex, nextSource);
              workspaceChanged = true;
            }
          }
        }
        changed = true;
        results.push({
          workspaceId: id,
          sessionFile,
          ...(existing && existing.workspaceId !== id
            ? { previousWorkspaceId: existing.workspaceId }
            : {}),
        });
      }
      for (const sessionFile of canonicalMissing) {
        const index = byFile.get(sessionFile);
        const existing = index === undefined ? undefined : refs[index];
        if (
          index !== undefined &&
          existing?.workspaceId === id &&
          existing.missingSinceMs === undefined
        ) {
          refs[index] = { ...existing, missingSinceMs: now };
          changed = true;
        }
      }
      if (options.clearLegacyExclusions === true) {
        const target = workspaces[targetWorkspaceIndex]!;
        const nextTarget = removeLegacySessionExclusions(
          target,
          canonicalSummaries.map((item) => item.sessionFile),
          now,
        );
        if (nextTarget !== target) {
          workspaces = replaceAt(workspaces, targetWorkspaceIndex, nextTarget);
          workspaceChanged = true;
        }
      }
      return {
        next: {
          ...state,
          sessionRefs: refs,
          workspaces,
        },
        results,
        changed: changed || workspaceChanged,
      };
    };
    const initial = buildMutation(this.state);
    if (initial.changed) {
      await this.commit((state) => buildMutation(state).next);
    } else {
      await this.persistIfDirty();
    }
    return initial.results;
  }

  async upsertSessionRefFromSnapshot(options: {
    workspaceId: string;
    sessionFile: string;
    sessionId?: string;
    cwd?: string;
    title?: string;
    updatedAtMs?: number;
    completedAtMs?: number;
    messageCount?: number;
    messageCountIsComplete?: boolean;
    updatedAtIsEstimated?: boolean;
    preview?: string;
  }): Promise<WorkspaceSessionMutationResult> {
    const workspaceId = z.string().uuid().parse(options.workspaceId);
    const sessionFile = await canonicalOrResolved(
      z.string().min(1).parse(options.sessionFile),
    );
    await this.loadIfNeeded();
    const existing = this.state.sessionRefs.find(
      (ref) => ref.sessionFile === sessionFile,
    );
    const metadataOnly =
      options.completedAtMs === undefined && options.messageCount === undefined;
    const summary = sessionSummaryFromSnapshot(sessionFile, {
      ...options,
      ...(options.updatedAtMs !== undefined
        ? {}
        : existing?.lastKnownUpdatedAtMs !== undefined
          ? { updatedAtMs: existing.lastKnownUpdatedAtMs }
          : {}),
      ...(metadataOnly && existing?.completedAtMs !== undefined
        ? { completedAtMs: existing.completedAtMs }
        : {}),
      ...(options.messageCount !== undefined
        ? {}
        : existing?.messageCount !== undefined
          ? { messageCount: existing.messageCount }
          : {}),
      ...(options.messageCountIsComplete !== undefined
        ? {}
        : existing?.messageCountIsComplete !== undefined
          ? { messageCountIsComplete: existing.messageCountIsComplete }
          : {}),
      ...(options.updatedAtIsEstimated !== undefined
        ? {}
        : existing?.updatedAtIsEstimated !== undefined
          ? { updatedAtIsEstimated: existing.updatedAtIsEstimated }
          : {}),
      ...(options.preview !== undefined
        ? {}
        : existing?.preview !== undefined
          ? { preview: existing.preview }
          : {}),
    });
    return this.upsertSessionRef(workspaceId, summary);
  }

  /**
   * Claim a session only while it is unassigned. Unlike upsertSessionRef, this
   * never moves an existing membership, so resume fallback cannot overwrite a
   * concurrent explicit move. The owner check and in-memory state update are
   * synchronous within this mutation seam.
   */
  async claimUnassignedSessionRefFromSnapshot(
    options: {
      workspaceId: string;
      sessionFile: string;
      sessionId?: string;
      cwd?: string;
      title?: string;
      updatedAtMs?: number;
      completedAtMs?: number;
      messageCount?: number;
      messageCountIsComplete?: boolean;
      updatedAtIsEstimated?: boolean;
      preview?: string;
    },
    claimOptions: { requireUnassigned?: boolean } = {},
  ): Promise<WorkspaceSessionMutationResult> {
    const workspaceId = z.string().uuid().parse(options.workspaceId);
    const sessionFile = await canonicalOrResolved(
      z.string().min(1).parse(options.sessionFile),
    );
    const summary = sessionSummaryFromSnapshot(sessionFile, options);
    const canonicalCwd = options.cwd
      ? await canonicalProjectPath(options.cwd)
      : undefined;
    await this.loadIfNeeded();
    // Build, persist, and publish the claim inside one serialized transaction.
    // A rejected write leaves both this.state and every later candidate free
    // of this target, rather than letting a future unrelated write revive it.
    return this.transact(() => {
      this.requireOpenWorkspaceIndex(workspaceId);
      const existing = this.state.sessionRefs.find(
        (ref) => ref.sessionFile === sessionFile,
      );
      if (existing !== undefined) {
        if (claimOptions.requireUnassigned === true) {
          throw new Error(
            `Session is already assigned to a workspace: ${sessionFile}`,
          );
        }
        return {
          next: this.state,
          result: {
            workspaceId: existing.workspaceId,
            sessionFile,
            ...(existing.workspaceId !== workspaceId
              ? { previousWorkspaceId: existing.workspaceId }
              : {}),
          },
          changed: false,
        };
      }
      const now = Date.now();
      const refs = [
        ...this.state.sessionRefs,
        sessionRefFromSummary(
          workspaceId,
          sessionFile,
          summary,
          undefined,
          now,
          canonicalCwd,
        ),
      ];
      return {
        next: { ...this.state, sessionRefs: refs },
        result: { workspaceId, sessionFile },
        changed: true,
      };
    });
  }

  async moveSession(
    sessionFile: string,
    toWorkspaceId: string,
  ): Promise<WorkspaceSessionMutationResult> {
    const targetId = z.string().uuid().parse(toWorkspaceId);
    const canonical = await canonicalOrResolved(
      z.string().min(1).parse(sessionFile),
    );
    await this.loadIfNeeded();
    return this.transact<WorkspaceSessionMutationResult>(() => {
      const targetWorkspaceIndex = this.requireOpenWorkspaceIndex(targetId);
      const index = this.state.sessionRefs.findIndex(
        (ref) => ref.sessionFile === canonical,
      );
      if (index < 0)
        throw new Error(`Session is not assigned to a workspace: ${canonical}`);
      const existing = this.state.sessionRefs[index]!;
      const now = Date.now();
      let workspaces = this.state.workspaces;
      const target = workspaces[targetWorkspaceIndex]!;
      if (existing.workspaceId === targetId) {
        const nextTarget = removeLegacySessionExclusions(
          target,
          [canonical],
          now,
        );
        if (nextTarget === target) {
          return {
            next: this.state,
            result: { workspaceId: targetId, sessionFile: canonical },
            changed: false,
            persistIfDirty: true,
          };
        }
        return {
          next: {
            ...this.state,
            workspaces: replaceAt(workspaces, targetWorkspaceIndex, nextTarget),
          },
          result: { workspaceId: targetId, sessionFile: canonical },
          changed: true,
        };
      }
      const sourceWorkspaceIndex = workspaces.findIndex(
        (workspace) => workspace.id === existing.workspaceId,
      );
      const source =
        sourceWorkspaceIndex < 0 ? undefined : workspaces[sourceWorkspaceIndex];
      if (source?.archivedAtMs !== undefined) {
        throw new Error(
          "Restore the source workspace before moving its session.",
        );
      }
      if (source?.legacyProjectId !== undefined) {
        const nextSource = addLegacySessionExclusion(source, canonical, now);
        if (nextSource !== source) {
          workspaces = replaceAt(workspaces, sourceWorkspaceIndex, nextSource);
        }
      }
      const updatedTarget = workspaces[targetWorkspaceIndex]!;
      const nextTarget = removeLegacySessionExclusions(
        updatedTarget,
        [canonical],
        now,
      );
      if (nextTarget !== updatedTarget) {
        workspaces = replaceAt(workspaces, targetWorkspaceIndex, nextTarget);
      }
      return {
        next: {
          ...this.state,
          workspaces,
          sessionRefs: replaceAt(this.state.sessionRefs, index, {
            ...existing,
            workspaceId: targetId,
            missingSinceMs: undefined,
          }),
        },
        result: {
          workspaceId: targetId,
          sessionFile: canonical,
          previousWorkspaceId: existing.workspaceId,
        },
        changed: true,
      };
    });
  }

  async removeSession(
    workspaceId: string,
    sessionFile: string,
  ): Promise<boolean> {
    const id = z.string().uuid().parse(workspaceId);
    const canonical = await canonicalOrResolved(
      z.string().min(1).parse(sessionFile),
    );
    await this.loadIfNeeded();
    // Removal is used as failed-fork compensation. Publish it only after the
    // replacement file is durable, otherwise the old reference remains both
    // in memory and on disk for a later retry.
    return this.transact(() => {
      const workspaceIndex = this.state.workspaces.findIndex(
        (workspace) => workspace.id === id,
      );
      const workspace =
        workspaceIndex < 0 ? undefined : this.state.workspaces[workspaceIndex];
      const nextRefs = this.state.sessionRefs.filter(
        (ref) => !(ref.workspaceId === id && ref.sessionFile === canonical),
      );
      if (nextRefs.length === this.state.sessionRefs.length) {
        return { next: this.state, result: false, changed: false };
      }
      const nextWorkspace =
        workspace?.legacyProjectId === undefined
          ? workspace
          : addLegacySessionExclusion(workspace, canonical, Date.now());
      return {
        next: {
          ...this.state,
          sessionRefs: nextRefs,
          ...(nextWorkspace !== undefined && nextWorkspace !== workspace
            ? {
                workspaces: replaceAt(
                  this.state.workspaces,
                  workspaceIndex,
                  nextWorkspace,
                ),
              }
            : {}),
        },
        result: true,
        changed: true,
      };
    });
  }

  async renameSession(
    sessionFile: string,
    title: string,
  ): Promise<WorkspaceSessionMutationResult> {
    const canonical = await canonicalOrResolved(
      z.string().min(1).parse(sessionFile),
    );
    const normalizedTitle = normalizeSessionTitleOverride(title);
    await this.loadIfNeeded();
    return this.transact(() => {
      const index = this.state.sessionRefs.findIndex(
        (ref) => ref.sessionFile === canonical,
      );
      if (index < 0) {
        throw new Error(`Session is not assigned to a workspace: ${canonical}`);
      }
      const existing = this.state.sessionRefs[index]!;
      this.requireOpenWorkspaceIndex(existing.workspaceId);
      const result = {
        workspaceId: existing.workspaceId,
        sessionFile: canonical,
      };
      if (existing.titleOverride === normalizedTitle) {
        return {
          next: this.state,
          result,
          changed: false,
          persistIfDirty: true,
        };
      }
      return {
        next: {
          ...this.state,
          sessionRefs: replaceAt(this.state.sessionRefs, index, {
            ...existing,
            titleOverride: normalizedTitle,
          }),
        },
        result,
        changed: true,
      };
    });
  }

  async archiveSession(
    workspaceId: string,
    sessionFile: string,
  ): Promise<WorkspaceSessionMutationResult> {
    const id = z.string().uuid().parse(workspaceId);
    const canonical = await canonicalOrResolved(
      z.string().min(1).parse(sessionFile),
    );
    await this.loadIfNeeded();
    return this.transact(() => {
      this.requireOpenWorkspaceIndex(id);
      const index = this.state.sessionRefs.findIndex(
        (ref) => ref.workspaceId === id && ref.sessionFile === canonical,
      );
      if (index < 0) {
        throw new Error(
          `Session is not assigned to this workspace: ${canonical}`,
        );
      }
      const existing = this.state.sessionRefs[index]!;
      const result = { workspaceId: id, sessionFile: canonical };
      if (existing.archivedAtMs !== undefined) {
        return {
          next: this.state,
          result,
          changed: false,
          persistIfDirty: true,
        };
      }
      return {
        next: {
          ...this.state,
          sessionRefs: replaceAt(this.state.sessionRefs, index, {
            ...existing,
            archivedAtMs: Date.now(),
            archivedByWorkspaceId: undefined,
          }),
        },
        result,
        changed: true,
      };
    });
  }

  async restoreSession(
    workspaceId: string,
    sessionFile: string,
  ): Promise<WorkspaceSessionMutationResult> {
    const id = z.string().uuid().parse(workspaceId);
    const canonical = await canonicalOrResolved(
      z.string().min(1).parse(sessionFile),
    );
    await this.loadIfNeeded();
    return this.transact(() => {
      this.requireOpenWorkspaceIndex(id);
      const index = this.state.sessionRefs.findIndex(
        (ref) => ref.workspaceId === id && ref.sessionFile === canonical,
      );
      if (index < 0) {
        throw new Error(
          `Session is not assigned to this workspace: ${canonical}`,
        );
      }
      const existing = this.state.sessionRefs[index]!;
      const result = { workspaceId: id, sessionFile: canonical };
      if (existing.archivedAtMs === undefined) {
        return {
          next: this.state,
          result,
          changed: false,
          persistIfDirty: true,
        };
      }
      const {
        archivedAtMs: _archivedAtMs,
        archivedByWorkspaceId: _archivedByWorkspaceId,
        ...restored
      } = existing;
      return {
        next: {
          ...this.state,
          sessionRefs: replaceAt(this.state.sessionRefs, index, restored),
        },
        result,
        changed: true,
      };
    });
  }

  async markSessionMissing(
    workspaceId: string,
    sessionFile: string,
  ): Promise<void> {
    const id = z.string().uuid().parse(workspaceId);
    const canonical = await canonicalOrResolved(
      z.string().min(1).parse(sessionFile),
    );
    await this.loadIfNeeded();
    const index = this.state.sessionRefs.findIndex(
      (ref) => ref.workspaceId === id && ref.sessionFile === canonical,
    );
    const existing = index < 0 ? undefined : this.state.sessionRefs[index];
    if (!existing || existing.missingSinceMs !== undefined) {
      await this.persistIfDirty();
      return;
    }
    const now = Date.now();
    await this.commit((state) => {
      const index = state.sessionRefs.findIndex(
        (ref) => ref.workspaceId === id && ref.sessionFile === canonical,
      );
      const existing = index < 0 ? undefined : state.sessionRefs[index];
      if (!existing || existing.missingSinceMs !== undefined) return state;
      return {
        ...state,
        sessionRefs: replaceAt(state.sessionRefs, index, {
          ...existing,
          missingSinceMs: now,
        }),
      };
    });
  }

  async getSessionRefs(workspaceId: string): Promise<WorkspaceSessionRef[]> {
    const id = z.string().uuid().parse(workspaceId);
    await this.loadIfNeeded();
    return this.state.sessionRefs
      .filter((ref) => ref.workspaceId === id)
      .map((ref) => ({ ...ref }));
  }

  /** Searches every stored ref, including refs owned by archived workspaces. */
  async getSessionOwner(
    sessionFile: string,
  ): Promise<WorkspaceSessionRef | undefined> {
    const canonical = await canonicalOrResolved(
      z.string().min(1).parse(sessionFile),
    );
    await this.loadIfNeeded();
    const ref = this.state.sessionRefs.find(
      (item) => item.sessionFile === canonical,
    );
    return ref ? { ...ref } : undefined;
  }

  /** True when a migrated legacy workspace must not re-adopt the file by cwd. */
  async isLegacySessionExcluded(
    workspaceId: string,
    sessionFile: string,
  ): Promise<boolean> {
    const id = z.string().uuid().parse(workspaceId);
    const canonical = await canonicalOrResolved(
      z.string().min(1).parse(sessionFile),
    );
    await this.loadIfNeeded();
    return (
      this.state.workspaces
        .find((workspace) => workspace.id === id)
        ?.legacyExcludedSessionFiles?.includes(canonical) ?? false
    );
  }

  /** Return cache only; this deliberately does not touch Pi session files. */
  async getCachedSessionSummaries(
    workspaceId: string,
    options: { includeArchived?: boolean } = {},
  ): Promise<ChatSessionSummary[]> {
    const id = z.string().uuid().parse(workspaceId);
    await this.loadIfNeeded();
    return this.state.sessionRefs
      .filter(
        (ref) =>
          ref.workspaceId === id &&
          ref.missingSinceMs === undefined &&
          (options.includeArchived === true || ref.archivedAtMs === undefined),
      )
      .map(toCachedSummary)
      .sort((left, right) => right.updatedAtMs - left.updatedAtMs);
  }

  /**
   * Import one immutable ProjectStore snapshot. Once marked complete this is a
   * no-op, making restarts and callers' defensive retries safe.
   */
  async migrateLegacyProjects(
    input: LegacyProjectMigrationInput,
  ): Promise<WorkspaceListResult> {
    const parsed = legacyProjectMigrationInputSchema.parse(input);
    const projects = parsed.projects.filter(
      (project) => project.archivedAtMs === undefined,
    );
    const projectIds = new Set(projects.map((project) => project.id));
    const sessionRefs = parsed.sessionRefs.filter((ref) =>
      projectIds.has(ref.projectId),
    );
    const canonicalRefs = await Promise.all(
      sessionRefs.map(async (ref) => ({
        ...ref,
        sessionFile: await canonicalSessionFilePath(ref.sessionFile),
        ...(ref.cwd
          ? { canonicalCwd: await canonicalProjectPath(ref.cwd) }
          : ref.canonicalCwd
            ? { canonicalCwd: await canonicalProjectPath(ref.canonicalCwd) }
            : {}),
      })),
    );
    await this.loadIfNeeded();
    if (this.state.projectsMigrationCompletedAtMs !== undefined)
      return this.listSync();

    const now = Date.now();
    const workspaces: WorkspaceRecord[] = projects.map((project) => ({
      id: randomUUID(),
      name: normalizeWorkspaceName(project.displayName),
      defaultProjectId: project.id,
      legacyProjectId: project.id,
      createdAtMs: project.createdAtMs,
      updatedAtMs: project.updatedAtMs,
      lastOpenedAtMs: project.lastOpenedAtMs,
    }));
    if (workspaces.length === 0 && parsed.bootstrapWorkspace) {
      workspaces.push({
        id: randomUUID(),
        name: normalizeWorkspaceName(parsed.bootstrapWorkspace.name),
        ...(parsed.bootstrapWorkspace.defaultProjectId
          ? { defaultProjectId: parsed.bootstrapWorkspace.defaultProjectId }
          : {}),
        createdAtMs: now,
        updatedAtMs: now,
        lastOpenedAtMs: now,
      });
    }
    const workspaceByProjectId = new Map(
      workspaces.flatMap((workspace) =>
        workspace.legacyProjectId
          ? [[workspace.legacyProjectId, workspace] as const]
          : [],
      ),
    );
    const winners = new Map<string, LegacyProjectSessionRef>();
    for (const ref of canonicalRefs) {
      const previous = winners.get(ref.sessionFile);
      if (!previous) {
        winners.set(ref.sessionFile, ref);
        continue;
      }
      const winner = chooseLegacyRef(
        ref,
        previous,
        parsed.activeProjectId,
        projects,
      );
      const discarded = winner === ref ? previous : ref;
      winners.set(ref.sessionFile, winner);
      this.diagnostics?.recordError(
        `Discarded duplicate legacy session membership for ${ref.sessionFile} from project ${discarded.projectId}.`,
      );
    }
    const refs: WorkspaceSessionRef[] = [...winners.values()].flatMap((ref) => {
      const workspace = workspaceByProjectId.get(ref.projectId);
      if (!workspace) return [];
      return [
        {
          workspaceId: workspace.id,
          sessionFile: ref.sessionFile,
          ...(ref.sessionId ? { sessionId: ref.sessionId } : {}),
          ...(ref.cwd ? { cwd: ref.cwd } : {}),
          ...(ref.canonicalCwd ? { canonicalCwd: ref.canonicalCwd } : {}),
          ...(ref.title ? { title: ref.title } : {}),
          ...(ref.titleOverride ? { titleOverride: ref.titleOverride } : {}),
          ...(ref.preview ? { preview: ref.preview } : {}),
          addedAtMs: ref.addedAtMs,
          lastSeenAtMs: ref.lastSeenAtMs,
          ...(ref.lastKnownUpdatedAtMs !== undefined
            ? { lastKnownUpdatedAtMs: ref.lastKnownUpdatedAtMs }
            : {}),
          ...(ref.createdAtMs !== undefined
            ? { createdAtMs: ref.createdAtMs }
            : {}),
          ...(ref.completedAtMs !== undefined
            ? { completedAtMs: ref.completedAtMs }
            : {}),
          ...(ref.messageCount !== undefined
            ? { messageCount: ref.messageCount }
            : {}),
          ...(ref.messageCountIsComplete !== undefined
            ? { messageCountIsComplete: ref.messageCountIsComplete }
            : {}),
          ...(ref.updatedAtIsEstimated !== undefined
            ? { updatedAtIsEstimated: ref.updatedAtIsEstimated }
            : {}),
          ...(ref.missingSinceMs !== undefined
            ? { missingSinceMs: ref.missingSinceMs }
            : {}),
        },
      ];
    });
    const activeWorkspaceId =
      workspaceByProjectId.get(parsed.activeProjectId ?? "")?.id ??
      workspaces[0]?.id;
    await this.commit((state) => {
      if (state.projectsMigrationCompletedAtMs !== undefined) return state;
      return {
        ...state,
        ...(state.activeWorkspaceId
          ? { activeWorkspaceId: state.activeWorkspaceId }
          : activeWorkspaceId
            ? { activeWorkspaceId }
            : {}),
        projectsMigrationCompletedAtMs: now,
        workspaces: [...state.workspaces, ...workspaces],
        sessionRefs: [...state.sessionRefs, ...refs],
      };
    });
    return this.listSync();
  }

  private async load(): Promise<void> {
    await fs.mkdir(this.piDeckHome, { recursive: true, mode: 0o700 });
    let raw: string;
    try {
      raw = await fs.readFile(this.storeFile, "utf8");
    } catch (error) {
      if (!isMissingFile(error)) {
        this.diagnostics?.recordError(
          `Pi Deck workspace metadata could not be read; existing metadata was preserved: ${errorToMessage(error)}`,
        );
        throw error;
      }
      this.state = emptyStore();
      this.generation += 1;
      await this.persist();
      this.loaded = true;
      return;
    }

    let parsed: WorkspaceStoreFileV1;
    try {
      parsed = workspaceStoreFileV1Schema.parse(JSON.parse(raw));
    } catch (error) {
      const backup = `${this.storeFile}.corrupt-${Date.now()}`;
      this.diagnostics?.recordError(
        `Pi Deck workspace metadata was invalid; preserving it before defaults are applied: ${errorToMessage(error)}`,
      );
      try {
        await fs.rename(this.storeFile, backup);
      } catch (backupError) {
        this.diagnostics?.recordError(
          `Could not preserve invalid Pi Deck workspace metadata; defaults were not applied: ${errorToMessage(backupError)}`,
        );
        throw backupError;
      }
      this.diagnostics?.recordError(
        `Corrupt Pi Deck workspace metadata moved to ${backup}`,
      );
      this.state = emptyStore();
      this.generation += 1;
      await this.persist();
      this.loaded = true;
      return;
    }

    this.state = await normalizeWorkspaceStoreFilesystemIdentities(parsed);
    if (JSON.stringify(this.state) !== JSON.stringify(parsed)) {
      // Persist on the next normal mutation/no-op flush; a migration write
      // failure must not classify otherwise valid metadata as corrupt.
      this.generation += 1;
    }
    this.loaded = true;
  }

  private listSync(): WorkspaceListResult {
    const activeWorkspace = this.getActiveWorkspaceSync();
    const workspaces = this.state.workspaces
      .filter((workspace) => workspace.archivedAtMs === undefined)
      .sort((left, right) => right.lastOpenedAtMs - left.lastOpenedAtMs)
      .map(cloneWorkspace);
    const archivedWorkspaces = this.state.workspaces
      .filter((workspace) => workspace.archivedAtMs !== undefined)
      .sort(
        (left, right) => (right.archivedAtMs ?? 0) - (left.archivedAtMs ?? 0),
      )
      .map(cloneWorkspace);
    return {
      ...(this.state.activeWorkspaceId
        ? { activeWorkspaceId: this.state.activeWorkspaceId }
        : {}),
      ...(activeWorkspace
        ? { activeWorkspace: cloneWorkspace(activeWorkspace) }
        : {}),
      workspaces,
      ...(archivedWorkspaces.length > 0 ? { archivedWorkspaces } : {}),
    };
  }

  private getActiveWorkspaceSync(): WorkspaceRecord | undefined {
    const id = this.state.activeWorkspaceId;
    if (!id) return undefined;
    const workspace = this.state.workspaces.find((item) => item.id === id);
    return workspace?.archivedAtMs === undefined ? workspace : undefined;
  }

  private requireOpenWorkspaceIndex(
    workspaceId: string,
    state: WorkspaceStoreFileV1 = this.state,
  ): number {
    const index = this.requireWorkspaceIndex(workspaceId, state);
    if (state.workspaces[index]!.archivedAtMs !== undefined) {
      throw new Error(`Workspace is archived: ${workspaceId}`);
    }
    return index;
  }

  private requireWorkspaceIndex(
    workspaceId: string,
    state: WorkspaceStoreFileV1 = this.state,
  ): number {
    const index = state.workspaces.findIndex(
      (workspace) => workspace.id === workspaceId,
    );
    if (index < 0) throw new Error(`Unknown workspace: ${workspaceId}`);
    return index;
  }

  private async commit(
    operation: (state: WorkspaceStoreFileV1) => WorkspaceStoreFileV1,
  ): Promise<void> {
    const transaction = this.persistQueue
      .catch(() => undefined)
      .then(async () => {
        const candidate = workspaceStoreFileV1Schema.parse(
          operation(this.state),
        );
        await this.writeStoreFile(candidate);
        this.state = candidate;
        this.generation += 1;
        this.persistedGeneration = this.generation;
      });
    this.persistQueue = transaction.then(
      () => undefined,
      () => undefined,
    );
    return transaction;
  }

  private async transact<T>(
    operation: () => {
      next: WorkspaceStoreFileV1;
      result: T;
      changed: boolean;
      persistIfDirty?: boolean;
    },
  ): Promise<T> {
    const transaction = this.persistQueue
      .catch(() => undefined)
      .then(async () => {
        // Every mutation is serialized before publication. Rebuild if an
        // in-memory change occurred while persistence was in flight so a
        // candidate never replaces a newer accepted state.
        for (;;) {
          const stateBeforeTransaction = JSON.stringify(this.state);
          const { next, result, changed, persistIfDirty } = operation();
          if (!changed) {
            if (persistIfDirty && this.persistedGeneration < this.generation) {
              const generation = this.generation;
              await this.writeStoreFile(this.state);
              this.persistedGeneration = Math.max(
                this.persistedGeneration,
                generation,
              );
            }
            return result;
          }
          const candidate = workspaceStoreFileV1Schema.parse(next);
          await this.writeStoreFile(candidate);
          if (JSON.stringify(this.state) !== stateBeforeTransaction) continue;
          this.state = candidate;
          this.generation += 1;
          this.persistedGeneration = this.generation;
          return result;
        }
      });
    // Keep the queue usable after a rejected caller-visible transaction.
    this.persistQueue = transaction.then(
      () => undefined,
      () => undefined,
    );
    return transaction;
  }

  private async persistIfDirty(): Promise<void> {
    if (this.persistedGeneration < this.generation) await this.persist();
  }

  private async persist(): Promise<void> {
    this.persistQueue = this.persistQueue
      .catch(() => undefined)
      .then(async () => {
        const generation = this.generation;
        await this.writeStoreFile(this.state);
        this.persistedGeneration = Math.max(
          this.persistedGeneration,
          generation,
        );
      });
    return this.persistQueue;
  }

  private async writeStoreFile(candidate: WorkspaceStoreFileV1): Promise<void> {
    await fs.mkdir(this.piDeckHome, { recursive: true, mode: 0o700 });
    const tempFile = `${this.storeFile}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    try {
      await fs.writeFile(tempFile, `${JSON.stringify(candidate, null, 2)}\n`, {
        mode: 0o600,
      });
      await fs.rename(tempFile, this.storeFile);
    } catch (error) {
      await fs.rm(tempFile, { force: true }).catch(() => undefined);
      throw error;
    }
  }
}

function normalizeWorkspaceName(raw: string): string {
  const normalized = raw.trim().replace(/\s+/g, " ");
  if (!normalized) throw new Error("Workspace name is required.");
  if (normalized.length > 120)
    throw new Error("Workspace name must be 120 characters or fewer.");
  return normalized;
}

function normalizeSessionTitleOverride(raw: string): string {
  const normalized = raw.trim();
  if (!normalized) throw new Error("Session title is required.");
  if (normalized.length > 120)
    throw new Error("Session title must be 120 characters or fewer.");
  return normalized;
}

function cloneWorkspace(workspace: WorkspaceRecord): WorkspaceRecord {
  return {
    ...workspace,
    ...(workspace.legacyExcludedSessionFiles
      ? {
          legacyExcludedSessionFiles: [...workspace.legacyExcludedSessionFiles],
        }
      : {}),
  };
}

function addLegacySessionExclusion(
  workspace: WorkspaceRecord,
  sessionFile: string,
  now: number,
): WorkspaceRecord {
  if (
    workspace.legacyProjectId === undefined ||
    workspace.legacyExcludedSessionFiles?.includes(sessionFile)
  ) {
    return workspace;
  }
  return {
    ...workspace,
    legacyExcludedSessionFiles: [
      ...(workspace.legacyExcludedSessionFiles ?? []),
      sessionFile,
    ],
    updatedAtMs: now,
  };
}

function removeLegacySessionExclusions(
  workspace: WorkspaceRecord,
  sessionFiles: readonly string[],
  now: number,
): WorkspaceRecord {
  const exclusions = workspace.legacyExcludedSessionFiles;
  if (exclusions === undefined || sessionFiles.length === 0) return workspace;
  const removed = new Set(sessionFiles);
  const nextExclusions = exclusions.filter(
    (sessionFile) => !removed.has(sessionFile),
  );
  if (nextExclusions.length === exclusions.length) return workspace;
  const {
    legacyExcludedSessionFiles: _legacyExcludedSessionFiles,
    ...withoutExclusions
  } = workspace;
  return {
    ...withoutExclusions,
    ...(nextExclusions.length > 0
      ? { legacyExcludedSessionFiles: nextExclusions }
      : {}),
    updatedAtMs: now,
  };
}

function sessionSummaryFromSnapshot(
  sessionFile: string,
  options: {
    sessionId?: string;
    cwd?: string;
    title?: string;
    updatedAtMs?: number;
    completedAtMs?: number;
    messageCount?: number;
    messageCountIsComplete?: boolean;
    updatedAtIsEstimated?: boolean;
    preview?: string;
  },
): ChatSessionSummary {
  return chatSessionSummarySchema.parse({
    id: sessionFile,
    sessionFile,
    // State-only model/thinking snapshots omit title. Preserve a prior durable
    // title through sessionRefFromSummary; only a new reference uses basename.
    title: options.title ?? "",
    updatedAtMs: options.updatedAtMs ?? Date.now(),
    messageCount: options.messageCount ?? 0,
    ...(options.messageCountIsComplete !== undefined
      ? { messageCountIsComplete: options.messageCountIsComplete }
      : {}),
    ...(options.updatedAtIsEstimated !== undefined
      ? { updatedAtIsEstimated: options.updatedAtIsEstimated }
      : {}),
    ...(options.sessionId ? { sessionId: options.sessionId } : {}),
    ...(options.cwd ? { cwd: options.cwd } : {}),
    ...(options.preview ? { preview: options.preview } : {}),
    ...(options.completedAtMs !== undefined
      ? { completedAtMs: options.completedAtMs }
      : {}),
  });
}

function sessionRefFromSummary(
  workspaceId: string,
  sessionFile: string,
  summary: ChatSessionSummary,
  existing: WorkspaceSessionRef | undefined,
  now: number,
  canonicalCwd: string | undefined,
): WorkspaceSessionRef {
  return {
    workspaceId,
    sessionFile,
    ...(summary.sessionId
      ? { sessionId: summary.sessionId }
      : existing?.sessionId
        ? { sessionId: existing.sessionId }
        : {}),
    ...(summary.cwd
      ? { cwd: summary.cwd, canonicalCwd }
      : existing?.cwd
        ? {
            cwd: existing.cwd,
            ...(existing.canonicalCwd
              ? { canonicalCwd: existing.canonicalCwd }
              : {}),
          }
        : {}),
    title:
      summary.title || existing?.title || path.basename(sessionFile, ".jsonl"),
    ...(summary.titleOverride
      ? { titleOverride: summary.titleOverride }
      : existing?.titleOverride
        ? { titleOverride: existing.titleOverride }
        : {}),
    // Repository summaries are authoritative: an omitted preview means the
    // fresh scan could not establish one, not that a stale cached preview is
    // still valid. Metadata-only snapshots pre-populate their retained fields
    // in upsertSessionRefFromSnapshot before arriving here.
    ...(summary.preview ? { preview: summary.preview } : {}),
    ...(existing?.archivedAtMs !== undefined
      ? { archivedAtMs: existing.archivedAtMs }
      : {}),
    ...(existing?.archivedByWorkspaceId !== undefined
      ? { archivedByWorkspaceId: existing.archivedByWorkspaceId }
      : {}),
    addedAtMs: existing?.addedAtMs ?? now,
    lastSeenAtMs: now,
    lastKnownUpdatedAtMs: summary.updatedAtMs,
    ...(summary.createdAtMs !== undefined
      ? { createdAtMs: summary.createdAtMs }
      : existing?.createdAtMs !== undefined
        ? { createdAtMs: existing.createdAtMs }
        : {}),
    ...(summary.completedAtMs !== undefined
      ? { completedAtMs: summary.completedAtMs }
      : {}),
    messageCount: summary.messageCount,
    // Accuracy fields describe this repository result. Do not revive a prior
    // capped/estimated qualification when a fresh complete result omits it.
    ...(summary.messageCountIsComplete !== undefined
      ? { messageCountIsComplete: summary.messageCountIsComplete }
      : {}),
    ...(summary.updatedAtIsEstimated !== undefined
      ? { updatedAtIsEstimated: summary.updatedAtIsEstimated }
      : {}),
  };
}

function toCachedSummary(ref: WorkspaceSessionRef): ChatSessionSummary {
  return {
    id: ref.sessionFile,
    sessionFile: ref.sessionFile,
    ...(ref.sessionId ? { sessionId: ref.sessionId } : {}),
    ...(ref.cwd ? { cwd: ref.cwd } : {}),
    title:
      ref.titleOverride ??
      ref.title ??
      path.basename(ref.sessionFile, ".jsonl"),
    ...(ref.titleOverride ? { titleOverride: ref.titleOverride } : {}),
    updatedAtMs: ref.lastKnownUpdatedAtMs ?? ref.lastSeenAtMs,
    ...(ref.createdAtMs !== undefined ? { createdAtMs: ref.createdAtMs } : {}),
    ...(ref.completedAtMs !== undefined
      ? { completedAtMs: ref.completedAtMs }
      : {}),
    messageCount: ref.messageCount ?? 0,
    ...(ref.messageCountIsComplete !== undefined
      ? { messageCountIsComplete: ref.messageCountIsComplete }
      : {}),
    ...(ref.updatedAtIsEstimated !== undefined
      ? { updatedAtIsEstimated: ref.updatedAtIsEstimated }
      : {}),
    ...(ref.preview ? { preview: ref.preview } : {}),
    ...(ref.archivedAtMs !== undefined
      ? { archivedAtMs: ref.archivedAtMs }
      : {}),
  };
}

function sameSessionRefData(
  existing: WorkspaceSessionRef,
  candidate: WorkspaceSessionRef,
): boolean {
  return (
    existing.workspaceId === candidate.workspaceId &&
    existing.sessionFile === candidate.sessionFile &&
    existing.sessionId === candidate.sessionId &&
    existing.cwd === candidate.cwd &&
    existing.canonicalCwd === candidate.canonicalCwd &&
    existing.title === candidate.title &&
    existing.titleOverride === candidate.titleOverride &&
    existing.preview === candidate.preview &&
    existing.lastKnownUpdatedAtMs === candidate.lastKnownUpdatedAtMs &&
    existing.createdAtMs === candidate.createdAtMs &&
    existing.completedAtMs === candidate.completedAtMs &&
    existing.messageCount === candidate.messageCount &&
    existing.messageCountIsComplete === candidate.messageCountIsComplete &&
    existing.updatedAtIsEstimated === candidate.updatedAtIsEstimated &&
    existing.missingSinceMs === undefined
  );
}

function chooseLegacyRef(
  left: LegacyProjectSessionRef,
  right: LegacyProjectSessionRef,
  activeProjectId: string | undefined,
  projects: readonly LegacyProjectRecord[],
): LegacyProjectSessionRef {
  if (left.projectId === activeProjectId) return left;
  if (right.projectId === activeProjectId) return right;
  const opened = new Map(
    projects.map((project) => [project.id, project.lastOpenedAtMs]),
  );
  const leftOpened = opened.get(left.projectId) ?? Number.NEGATIVE_INFINITY;
  const rightOpened = opened.get(right.projectId) ?? Number.NEGATIVE_INFINITY;
  if (leftOpened !== rightOpened)
    return leftOpened > rightOpened ? left : right;
  return left.projectId.localeCompare(right.projectId) <= 0 ? left : right;
}

function replaceAt<T>(items: readonly T[], index: number, replacement: T): T[] {
  return [...items.slice(0, index), replacement, ...items.slice(index + 1)];
}

function ensureDistinct(values: readonly string[], label: string): void {
  if (new Set(values).size !== values.length)
    throw new Error(`Duplicate ${label} are not allowed in one batch.`);
}

async function normalizeWorkspaceStoreFilesystemIdentities(
  state: WorkspaceStoreFileV1,
): Promise<WorkspaceStoreFileV1> {
  const normalizedRefs = await Promise.all(
    state.sessionRefs.map(async (ref) => ({
      ...ref,
      sessionFile: await canonicalSessionFilePath(ref.sessionFile),
      ...(ref.cwd
        ? { canonicalCwd: await canonicalProjectPath(ref.cwd) }
        : ref.canonicalCwd
          ? { canonicalCwd: await canonicalProjectPath(ref.canonicalCwd) }
          : {}),
    })),
  );
  const refsByIdentity = new Map<string, WorkspaceSessionRef>();
  for (const ref of normalizedRefs) {
    const existing = refsByIdentity.get(ref.sessionFile);
    if (existing === undefined || ref.lastSeenAtMs > existing.lastSeenAtMs) {
      refsByIdentity.set(ref.sessionFile, ref);
    }
  }
  const refs = [...refsByIdentity.values()];
  const assignedByWorkspace = new Map<string, Set<string>>();
  for (const ref of refs) {
    const assigned = assignedByWorkspace.get(ref.workspaceId) ?? new Set();
    assigned.add(ref.sessionFile);
    assignedByWorkspace.set(ref.workspaceId, assigned);
  }
  const workspaces = await Promise.all(
    state.workspaces.map(async (workspace) => {
      const exclusions = await Promise.all(
        (workspace.legacyExcludedSessionFiles ?? []).map(
          canonicalSessionFilePath,
        ),
      );
      const assigned = assignedByWorkspace.get(workspace.id);
      const normalizedExclusions = [...new Set(exclusions)].filter(
        (sessionFile) => !assigned?.has(sessionFile),
      );
      const {
        legacyExcludedSessionFiles: _legacyExcludedSessionFiles,
        ...withoutExclusions
      } = workspace;
      return {
        ...withoutExclusions,
        ...(normalizedExclusions.length > 0
          ? { legacyExcludedSessionFiles: normalizedExclusions }
          : {}),
      };
    }),
  );
  return workspaceStoreFileV1Schema.parse({
    ...state,
    workspaces,
    sessionRefs: refs,
  });
}

const canonicalOrResolved = canonicalSessionFilePath;

function isMissingFile(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    error.code === "ENOENT"
  );
}

function errorToMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
