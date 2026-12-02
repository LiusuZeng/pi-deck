import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test, vi } from "vitest";
import { WorkspaceStore } from "./workspaceStore.js";
import type { ChatSessionSummary } from "../../shared/types.js";

async function temporaryHome(): Promise<{ root: string; home: string }> {
  const root = await fs.mkdtemp(
    path.join(os.tmpdir(), "pi-deck-workspace-store-"),
  );
  return { root, home: path.join(root, "home") };
}

function summary(
  sessionFile: string,
  title = "Cached session",
): ChatSessionSummary {
  return {
    id: sessionFile,
    sessionFile,
    title,
    updatedAtMs: 123,
    createdAtMs: 100,
    messageCount: 2,
    preview: "Cached preview",
  };
}

test("WorkspaceStore creates UUID workspaces, normalizes names, and archives the active workspace", async () => {
  const { home } = await temporaryHome();
  const store = new WorkspaceStore(home);
  const first = await store.create({ name: "  Product   planning  " });
  const second = await store.create({ name: "Product planning" });

  assert.match(
    first.id,
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
  );
  assert.equal(first.name, "Product planning");
  assert.equal((await store.list()).workspaces.length, 2);
  assert.equal((await store.getActiveWorkspace())?.id, second.id);

  await store.archive(second.id);
  const listed = await store.list();
  assert.equal(listed.workspaces.length, 1);
  assert.equal(listed.activeWorkspaceId, first.id);
  await assert.rejects(store.select(second.id), /archived/i);
});

test("WorkspaceStore serializes concurrent creates without rejecting or losing workspaces", async () => {
  const { home } = await temporaryHome();
  const store = new WorkspaceStore(home);

  const [first, second] = await Promise.all([
    store.create({ name: "First" }),
    store.create({ name: "Second" }),
  ]);

  const listed = await store.list();
  assert.deepEqual(
    new Set(listed.workspaces.map((workspace) => workspace.id)),
    new Set([first.id, second.id]),
  );
  assert.equal(listed.activeWorkspaceId, second.id);
});

test("WorkspaceStore applies queued archive to the latest accepted workspace state", async () => {
  const { home } = await temporaryHome();
  const store = new WorkspaceStore(home);
  const baseline = await store.create({ name: "Baseline" });
  const originalRename = fs.rename;
  let releaseRename!: () => void;
  let renameStarted!: () => void;
  const renameStartedPromise = new Promise<void>((resolve) => {
    renameStarted = resolve;
  });
  const renameReleasePromise = new Promise<void>((resolve) => {
    releaseRename = resolve;
  });
  const rename = vi.spyOn(fs, "rename");
  rename.mockImplementationOnce(async (oldPath, newPath) => {
    renameStarted();
    await renameReleasePromise;
    return originalRename(oldPath, newPath);
  });

  try {
    const createPromise = store.create({ name: "Concurrent accepted" });
    await renameStartedPromise;
    const archivePromise = store.archive(baseline.id);
    releaseRename();

    const [created] = await Promise.all([createPromise, archivePromise]);
    const listed = await store.list();
    assert.deepEqual(
      new Set(listed.workspaces.map((workspace) => workspace.id)),
      new Set([created.id]),
    );
    assert.equal(listed.archivedWorkspaces?.[0]?.id, baseline.id);
    assert.equal(listed.activeWorkspaceId, created.id);

    const persisted = JSON.parse(
      await fs.readFile(path.join(home, "workspaces.json"), "utf8"),
    ) as { workspaces: Array<{ id: string; archivedAtMs?: number }> };
    assert.equal(
      persisted.workspaces.some((workspace) => workspace.id === created.id),
      true,
    );
    assert.equal(
      persisted.workspaces.find((workspace) => workspace.id === baseline.id)
        ?.archivedAtMs !== undefined,
      true,
    );
  } finally {
    rename.mockRestore();
  }
});

test("WorkspaceStore serializes concurrent archive and restore", async () => {
  const { home } = await temporaryHome();
  const store = new WorkspaceStore(home);
  const workspace = await store.create({ name: "Concurrent archive" });
  const originalRename = fs.rename;
  let releaseRename!: () => void;
  let renameStarted!: () => void;
  const renameStartedPromise = new Promise<void>((resolve) => {
    renameStarted = resolve;
  });
  const renameReleasePromise = new Promise<void>((resolve) => {
    releaseRename = resolve;
  });
  const rename = vi.spyOn(fs, "rename");
  rename.mockImplementationOnce(async (oldPath, newPath) => {
    renameStarted();
    await renameReleasePromise;
    return originalRename(oldPath, newPath);
  });

  try {
    const archivePromise = store.archive(workspace.id);
    await renameStartedPromise;
    const restorePromise = store.restore(workspace.id);
    releaseRename();
    await Promise.all([archivePromise, restorePromise]);

    assert.equal(
      (await store.getWorkspace(workspace.id))?.archivedAtMs,
      undefined,
    );
    assert.equal((await store.getActiveWorkspace())?.id, workspace.id);
    const persisted = JSON.parse(
      await fs.readFile(path.join(home, "workspaces.json"), "utf8"),
    ) as { workspaces: Array<{ id: string; archivedAtMs?: number }> };
    assert.equal(
      persisted.workspaces.find((item) => item.id === workspace.id)
        ?.archivedAtMs,
      undefined,
    );
  } finally {
    rename.mockRestore();
  }
});

test("WorkspaceStore provides a stable, folderless default workspace", async () => {
  const { home } = await temporaryHome();
  const store = new WorkspaceStore(home);
  const first = await store.ensureDefaultWorkspace({ activate: true });
  const second = await store.ensureDefaultWorkspace();

  assert.equal(first.id, second.id);
  assert.equal(first.name, "Default workspace");
  assert.equal(first.isDefault, true);
  assert.equal(first.defaultProjectId, undefined);
  assert.equal((await store.list()).activeWorkspaceId, first.id);
  await assert.rejects(
    store.update({ workspaceId: first.id, name: "Renamed" }),
    /default workspace/i,
  );
  await assert.rejects(store.archive(first.id), /default workspace/i);
});

test("WorkspaceStore serializes concurrent default workspace creation", async () => {
  const { home } = await temporaryHome();
  const store = new WorkspaceStore(home);
  const originalRename = fs.rename;
  let releaseRename!: () => void;
  let renameStarted!: () => void;
  const renameStartedPromise = new Promise<void>((resolve) => {
    renameStarted = resolve;
  });
  const renameReleasePromise = new Promise<void>((resolve) => {
    releaseRename = resolve;
  });
  const rename = vi.spyOn(fs, "rename");
  rename.mockImplementationOnce(async (oldPath, newPath) => {
    renameStarted();
    await renameReleasePromise;
    return originalRename(oldPath, newPath);
  });

  try {
    const firstPromise = store.ensureDefaultWorkspace({ activate: true });
    await renameStartedPromise;
    const secondPromise = store.ensureDefaultWorkspace();
    releaseRename();

    const [first, second] = await Promise.all([firstPromise, secondPromise]);
    assert.equal(first.id, second.id);

    const listed = await store.list();
    assert.equal(
      listed.workspaces.filter((workspace) => workspace.isDefault === true)
        .length,
      1,
    );
    assert.equal(listed.activeWorkspaceId, first.id);

    const persisted = JSON.parse(
      await fs.readFile(path.join(home, "workspaces.json"), "utf8"),
    ) as { workspaces: Array<{ id: string; isDefault?: boolean }> };
    assert.deepEqual(
      persisted.workspaces
        .filter((workspace) => workspace.isDefault === true)
        .map((workspace) => workspace.id),
      [first.id],
    );
  } finally {
    rename.mockRestore();
  }
});

test("WorkspaceStore archives session membership without touching the Pi file", async () => {
  const { root, home } = await temporaryHome();
  const sessionFile = path.join(root, "session.jsonl");
  await fs.writeFile(sessionFile, "pi jsonl remains here\n");
  const store = new WorkspaceStore(home);
  const workspace = await store.create({ name: "Archive me" });
  await store.upsertSessionRef(workspace.id, summary(sessionFile));

  await store.archiveSession(workspace.id, sessionFile);
  assert.deepEqual(await store.getCachedSessionSummaries(workspace.id), []);
  const archived = await store.getCachedSessionSummaries(workspace.id, {
    includeArchived: true,
  });
  assert.equal(archived[0]?.archivedAtMs !== undefined, true);
  assert.equal(
    await fs.readFile(sessionFile, "utf8"),
    "pi jsonl remains here\n",
  );

  await store.restoreSession(workspace.id, sessionFile);
  assert.equal((await store.getCachedSessionSummaries(workspace.id)).length, 1);
});

test("WorkspaceStore persists session title overrides and preserves them on refresh", async () => {
  const { root, home } = await temporaryHome();
  const sessionFile = path.join(root, "renamed.jsonl");
  await fs.writeFile(sessionFile, "session\n");
  const store = new WorkspaceStore(home);
  const workspace = await store.create({ name: "Renamed sessions" });
  await store.upsertSessionRef(workspace.id, summary(sessionFile, "Generated"));

  await store.renameSession(sessionFile, "  My session  ");
  assert.equal(
    (await store.getCachedSessionSummaries(workspace.id))[0]?.title,
    "My session",
  );
  await store.upsertSessionRef(workspace.id, summary(sessionFile, "Refreshed"));
  assert.equal(
    (await store.getCachedSessionSummaries(workspace.id))[0]?.title,
    "My session",
  );
  const reloaded = new WorkspaceStore(home);
  assert.equal(
    (await reloaded.getCachedSessionSummaries(workspace.id))[0]?.titleOverride,
    "My session",
  );

  await assert.rejects(store.renameSession(sessionFile, "   "), /required/i);
  await assert.rejects(
    store.renameSession(sessionFile, "x".repeat(121)),
    /120 characters/i,
  );
  await store.archive(workspace.id);
  await assert.rejects(
    store.renameSession(sessionFile, "Archived"),
    /archived/i,
  );
});

test("WorkspaceStore persists durable completion metadata in cached summaries", async () => {
  const { root, home } = await temporaryHome();
  const sessionFile = path.join(root, "completed.jsonl");
  await fs.writeFile(sessionFile, "completed\n");
  const store = new WorkspaceStore(home);
  const workspace = await store.create({ name: "Completed" });

  await store.upsertSessionRef(workspace.id, {
    ...summary(sessionFile),
    completedAtMs: 456,
    messageCountIsComplete: false,
    updatedAtIsEstimated: true,
  });
  const cached = (await store.getCachedSessionSummaries(workspace.id))[0];
  assert.equal(cached?.completedAtMs, 456);
  assert.equal(cached?.messageCountIsComplete, false);
  assert.equal(cached?.updatedAtIsEstimated, true);
  const reloaded = new WorkspaceStore(home);
  const cachedAfterReload = (
    await reloaded.getCachedSessionSummaries(workspace.id)
  )[0];
  assert.equal(cachedAfterReload?.messageCountIsComplete, false);
  assert.equal(cachedAfterReload?.updatedAtIsEstimated, true);

  // A fresh repository summary is authoritative: a complete scan must clear
  // stale capped/estimated flags and an unavailable preview must not revive.
  await store.upsertSessionRefs(workspace.id, [
    {
      ...summary(sessionFile),
      updatedAtMs: 789,
      messageCount: 9,
      preview: undefined,
    },
  ]);
  const refreshed = (await store.getCachedSessionSummaries(workspace.id))[0];
  assert.equal(refreshed?.completedAtMs, undefined);
  assert.equal(refreshed?.messageCountIsComplete, undefined);
  assert.equal(refreshed?.updatedAtIsEstimated, undefined);
  assert.equal(refreshed?.preview, undefined);
  const refreshedAfterReload = (
    await new WorkspaceStore(home).getCachedSessionSummaries(workspace.id)
  )[0];
  assert.equal(refreshedAfterReload?.messageCountIsComplete, undefined);
  assert.equal(refreshedAfterReload?.updatedAtIsEstimated, undefined);
  assert.equal(refreshedAfterReload?.preview, undefined);

  // State-only snapshots are deliberately different: their omissions mean
  // "no evidence" and retain durable metadata already held by the cache.
  await store.upsertSessionRef(workspace.id, {
    ...summary(sessionFile),
    messageCount: 4,
    messageCountIsComplete: false,
    updatedAtIsEstimated: true,
    preview: "Uncertain tail preview",
  });
  await store.upsertSessionRefFromSnapshot({
    workspaceId: workspace.id,
    sessionFile,
    title: "Snapshot title only",
  });
  const snapshot = (await store.getCachedSessionSummaries(workspace.id))[0];
  assert.equal(snapshot?.messageCountIsComplete, false);
  assert.equal(snapshot?.updatedAtIsEstimated, true);
  assert.equal(snapshot?.preview, "Uncertain tail preview");
  const snapshotReloaded = (
    await new WorkspaceStore(home).getCachedSessionSummaries(workspace.id)
  )[0];
  assert.equal(snapshotReloaded?.preview, "Uncertain tail preview");
});

test("WorkspaceStore cascades archive and restores only cascade-owned sessions", async () => {
  const { root, home } = await temporaryHome();
  const firstFile = path.join(root, "first.jsonl");
  const secondFile = path.join(root, "second.jsonl");
  await fs.writeFile(firstFile, "first\n");
  await fs.writeFile(secondFile, "second\n");
  const store = new WorkspaceStore(home);
  const workspace = await store.create({ name: "Cascade" });
  await store.upsertSessionRef(workspace.id, summary(firstFile, "First"));
  await store.upsertSessionRef(workspace.id, summary(secondFile, "Second"));
  await store.archiveSession(workspace.id, firstFile);

  await store.archive(workspace.id);
  assert.equal((await store.list()).workspaces.length, 0);
  assert.equal((await store.list()).archivedWorkspaces?.length, 1);
  assert.equal(
    (
      await store.getCachedSessionSummaries(workspace.id, {
        includeArchived: true,
      })
    ).every((session) => session.archivedAtMs !== undefined),
    true,
  );

  await store.restore(workspace.id);
  const restored = await store.getCachedSessionSummaries(workspace.id);
  assert.deepEqual(
    restored.map((session) => session.title),
    ["Second"],
  );
  const all = await store.getCachedSessionSummaries(workspace.id, {
    includeArchived: true,
  });
  assert.equal(
    all.find((session) => session.title === "First")?.archivedAtMs !==
      undefined,
    true,
  );
});

test("WorkspaceStore refreshes archived session metadata without reopening the workspace", async () => {
  const { root, home } = await temporaryHome();
  const sessionFile = path.join(root, "archived.jsonl");
  await fs.writeFile(sessionFile, "session\n");
  const store = new WorkspaceStore(home);
  const workspace = await store.create({ name: "Archived metadata" });
  await store.upsertSessionRef(workspace.id, summary(sessionFile, "Old title"));
  await store.archive(workspace.id);

  await store.upsertSessionRefs(
    workspace.id,
    [summary(sessionFile, "Prompt-derived title")],
    { allowArchived: true },
  );

  const archived = await store.getCachedSessionSummaries(workspace.id, {
    includeArchived: true,
  });
  assert.equal(archived[0]?.title, "Prompt-derived title");
  assert.equal(archived[0]?.archivedAtMs !== undefined, true);
});

test("WorkspaceStore removes, rather than serializes, a cleared default project", async () => {
  const { home } = await temporaryHome();
  const store = new WorkspaceStore(home);
  const workspace = await store.create({
    name: "With a folder",
    defaultProjectId: "project-a",
  });

  await store.update({ workspaceId: workspace.id, defaultProjectId: null });
  assert.equal(
    (await store.getWorkspace(workspace.id))?.defaultProjectId,
    undefined,
  );
  const persisted = JSON.parse(
    await fs.readFile(path.join(home, "workspaces.json"), "utf8"),
  ) as { workspaces: Array<Record<string, unknown>> };
  assert.equal("defaultProjectId" in persisted.workspaces[0]!, false);
});

test("WorkspaceStore persists membership once by canonical file and projects cached summaries without I/O", async () => {
  const { root, home } = await temporaryHome();
  const sessions = path.join(root, "sessions");
  await fs.mkdir(sessions);
  const sessionFile = path.join(sessions, "one.jsonl");
  await fs.writeFile(sessionFile, "");
  const store = new WorkspaceStore(home);
  const left = await store.create({ name: "Left" });
  const right = await store.create({ name: "Right" });

  await store.upsertSessionRef(left.id, summary(sessionFile));
  await store.upsertSessionRef(right.id, summary(sessionFile, "Moved"));
  assert.equal((await store.getSessionRefs(left.id)).length, 0);
  assert.equal((await store.getSessionRefs(right.id)).length, 1);

  const readFile = vi.spyOn(fs, "readFile");
  assert.deepEqual(await store.getCachedSessionSummaries(right.id), [
    { ...summary(await fs.realpath(sessionFile), "Moved") },
  ]);
  assert.equal(readFile.mock.calls.length, 0);
  readFile.mockRestore();

  assert.equal(await store.removeSession(right.id, sessionFile), true);
  assert.equal(await store.removeSession(right.id, sessionFile), false);
  assert.equal((await store.getSessionRefs(right.id)).length, 0);
});

test("WorkspaceStore canonicalizes aliased membership and cwd for upsert, move, and lookup", async () => {
  const { root, home } = await temporaryHome();
  const project = path.join(root, "project");
  const projectAlias = path.join(root, "project-alias");
  const sessionFile = path.join(root, "session.jsonl");
  const sessionAlias = path.join(root, "session-alias.jsonl");
  await fs.mkdir(project);
  await fs.writeFile(sessionFile, "");
  await fs.symlink(project, projectAlias, "dir");
  await fs.symlink(sessionFile, sessionAlias);
  const canonicalProject = await fs.realpath(project);
  const canonicalSession = await fs.realpath(sessionFile);
  const store = new WorkspaceStore(home);
  const source = await store.create({ name: "Source" });
  const target = await store.create({ name: "Target" });

  await store.upsertSessionRef(source.id, {
    ...summary(sessionAlias),
    cwd: projectAlias,
  });
  const [stored] = await store.getSessionRefs(source.id);
  assert.equal(stored?.sessionFile, canonicalSession);
  assert.equal(stored?.cwd, projectAlias);
  assert.equal(stored?.canonicalCwd, canonicalProject);
  assert.equal(
    (await store.getSessionOwner(sessionAlias))?.workspaceId,
    source.id,
  );

  await store.moveSession(sessionAlias, target.id);
  assert.equal(
    (await store.getSessionOwner(sessionFile))?.workspaceId,
    target.id,
  );

  const storeFile = path.join(home, "workspaces.json");
  const legacy = JSON.parse(await fs.readFile(storeFile, "utf8")) as {
    sessionRefs: Array<{
      sessionFile: string;
      cwd?: string;
      canonicalCwd?: string;
    }>;
  };
  legacy.sessionRefs[0]!.sessionFile = sessionAlias;
  legacy.sessionRefs[0]!.cwd = projectAlias;
  delete legacy.sessionRefs[0]!.canonicalCwd;
  await fs.writeFile(storeFile, `${JSON.stringify(legacy)}\n`);

  const reloaded = new WorkspaceStore(home);
  const owner = await reloaded.getSessionOwner(sessionFile);
  assert.equal(owner?.workspaceId, target.id);
  assert.equal(owner?.sessionFile, canonicalSession);
  assert.equal(owner?.canonicalCwd, canonicalProject);
  await reloaded.moveSession(sessionFile, target.id);
  const normalized = JSON.parse(await fs.readFile(storeFile, "utf8")) as {
    sessionRefs: Array<{ sessionFile: string; canonicalCwd?: string }>;
  };
  assert.equal(normalized.sessionRefs[0]?.sessionFile, canonicalSession);
  assert.equal(normalized.sessionRefs[0]?.canonicalCwd, canonicalProject);
});

test("WorkspaceStore preserves a durable title across title-less model and thinking snapshots", async () => {
  const { root, home } = await temporaryHome();
  const store = new WorkspaceStore(home);
  const workspace = await store.create({ name: "Snapshots" });
  const sessionFile = path.join(root, "parent.jsonl");

  await store.upsertSessionRefFromSnapshot({
    workspaceId: workspace.id,
    sessionFile,
    sessionId: "parent-id",
    title: "Durable parent title",
    completedAtMs: 456,
    messageCount: 3,
  });
  // Model and thinking updates are state-only snapshots and have no title.
  await store.upsertSessionRefFromSnapshot({
    workspaceId: workspace.id,
    sessionFile,
    sessionId: "parent-id",
  });
  const preserved = await store.getSessionRefs(workspace.id);
  assert.equal(preserved[0]?.title, "Durable parent title");
  assert.equal(preserved[0]?.messageCount, 3);
  assert.equal(preserved[0]?.completedAtMs, 456);

  const newFile = path.join(root, "new-parent.jsonl");
  await store.upsertSessionRefFromSnapshot({
    workspaceId: workspace.id,
    sessionFile: newFile,
  });
  const canonicalNewFile = path.join(
    await fs.realpath(root),
    "new-parent.jsonl",
  );
  assert.equal(
    (await store.getSessionRefs(workspace.id)).find(
      (ref) => ref.sessionFile === canonicalNewFile,
    )?.title,
    "new-parent",
  );
});

test("WorkspaceStore validates an entire refresh batch before changing membership", async () => {
  const { root, home } = await temporaryHome();
  const store = new WorkspaceStore(home);
  const workspace = await store.create({ name: "Batch" });
  const validFile = path.join(root, "valid.jsonl");
  const invalid = {
    ...summary(path.join(root, "invalid.jsonl")),
    messageCount: -1,
  } as ChatSessionSummary;

  await assert.rejects(
    store.upsertSessionRefs(workspace.id, [summary(validFile), invalid]),
  );
  assert.deepEqual(await store.getSessionRefs(workspace.id), []);
});

test("WorkspaceStore rolls back a failed target claim and never replays it", async () => {
  const { root, home } = await temporaryHome();
  const store = new WorkspaceStore(home);
  const workspace = await store.create({ name: "Rollback" });
  const failedFile = path.join(root, "failed-claim.jsonl");
  const laterFile = path.join(root, "later-claim.jsonl");
  const writeFile = vi.spyOn(fs, "writeFile");
  writeFile.mockRejectedValueOnce(new Error("injected write failure"));

  await assert.rejects(
    store.claimUnassignedSessionRefFromSnapshot({
      workspaceId: workspace.id,
      sessionFile: failedFile,
    }),
    /injected write failure/,
  );
  assert.deepEqual(await store.getSessionRefs(workspace.id), []);

  await store.claimUnassignedSessionRefFromSnapshot({
    workspaceId: workspace.id,
    sessionFile: laterFile,
  });
  writeFile.mockRestore();

  const reloaded = new WorkspaceStore(home);
  const refs = await reloaded.getSessionRefs(workspace.id);
  assert.deepEqual(
    refs.map((ref) => ref.sessionFile),
    [path.join(await fs.realpath(root), "later-claim.jsonl")],
  );
});

test("WorkspaceStore keeps failed fork compensation durable across restart", async () => {
  const { root, home } = await temporaryHome();
  const store = new WorkspaceStore(home);
  const workspace = await store.create({ name: "Compensation" });
  const sessionFile = path.join(root, "failed-fork.jsonl");
  await store.upsertSessionRefFromSnapshot({
    workspaceId: workspace.id,
    sessionFile,
  });

  const writeFile = vi.spyOn(fs, "writeFile");
  writeFile.mockRejectedValueOnce(new Error("injected remove write failure"));
  await assert.rejects(
    store.removeSession(workspace.id, sessionFile),
    /injected remove write failure/,
  );
  assert.equal((await store.getSessionRefs(workspace.id)).length, 1);
  assert.equal(
    (await new WorkspaceStore(home).getSessionRefs(workspace.id)).length,
    1,
  );

  await store.removeSession(workspace.id, sessionFile);
  writeFile.mockRestore();
  assert.equal(
    (await new WorkspaceStore(home).getSessionRefs(workspace.id)).length,
    0,
  );
});

test("WorkspaceStore does not publish a claim when atomic rename fails", async () => {
  const { root, home } = await temporaryHome();
  const store = new WorkspaceStore(home);
  const workspace = await store.create({ name: "Rename rollback" });
  const sessionFile = path.join(root, "rename-failure.jsonl");
  const rename = vi.spyOn(fs, "rename");
  rename.mockRejectedValueOnce(new Error("injected rename failure"));

  await assert.rejects(
    store.claimUnassignedSessionRefFromSnapshot({
      workspaceId: workspace.id,
      sessionFile,
    }),
    /injected rename failure/,
  );
  rename.mockRestore();
  assert.deepEqual(await store.getSessionRefs(workspace.id), []);
  assert.deepEqual(
    await new WorkspaceStore(home).getSessionRefs(workspace.id),
    [],
  );
});

test("WorkspaceStore keeps a failed create out of memory and later saves", async () => {
  const { home } = await temporaryHome();
  const store = new WorkspaceStore(home);
  await store.create({ name: "Baseline" });
  const storeFile = path.join(home, "workspaces.json");
  const lastGood = await fs.readFile(storeFile, "utf8");
  const rename = vi.spyOn(fs, "rename");
  rename.mockRejectedValueOnce(new Error("injected create rename failure"));

  await assert.rejects(
    store.create({ name: "Rejected workspace" }),
    /injected create rename failure/,
  );
  rename.mockRestore();
  assert.equal(await fs.readFile(storeFile, "utf8"), lastGood);
  assert.deepEqual(
    (await store.list()).workspaces.map((workspace) => workspace.name),
    ["Baseline"],
  );

  await store.create({ name: "Accepted later" });
  const persisted = JSON.parse(await fs.readFile(storeFile, "utf8")) as {
    workspaces: Array<{ name: string }>;
  };
  assert.deepEqual(
    persisted.workspaces.map((workspace) => workspace.name).sort(),
    ["Accepted later", "Baseline"],
  );
});

test("WorkspaceStore keeps a failed archive out of memory and later saves", async () => {
  const { home } = await temporaryHome();
  const store = new WorkspaceStore(home);
  const workspace = await store.create({ name: "Archive failure" });
  const storeFile = path.join(home, "workspaces.json");
  const lastGood = await fs.readFile(storeFile, "utf8");
  const rename = vi.spyOn(fs, "rename");
  rename.mockRejectedValueOnce(new Error("injected archive rename failure"));

  await assert.rejects(
    store.archive(workspace.id),
    /injected archive rename failure/,
  );
  rename.mockRestore();
  assert.equal(await fs.readFile(storeFile, "utf8"), lastGood);
  assert.equal(
    (await store.getWorkspace(workspace.id))?.archivedAtMs,
    undefined,
  );

  await store.create({ name: "Accepted later" });
  const persisted = JSON.parse(await fs.readFile(storeFile, "utf8")) as {
    workspaces: Array<{ id: string; archivedAtMs?: number }>;
  };
  assert.equal(
    persisted.workspaces.find((item) => item.id === workspace.id)?.archivedAtMs,
    undefined,
  );
});

test("WorkspaceStore keeps a failed move out of memory and later saves", async () => {
  const { root, home } = await temporaryHome();
  const sessionFile = path.join(root, "move-failure.jsonl");
  await fs.writeFile(sessionFile, "session\n");
  const store = new WorkspaceStore(home);
  const source = await store.create({ name: "Source" });
  const target = await store.create({ name: "Target" });
  await store.upsertSessionRef(source.id, summary(sessionFile));
  const storeFile = path.join(home, "workspaces.json");
  const lastGood = await fs.readFile(storeFile, "utf8");
  const rename = vi.spyOn(fs, "rename");
  rename.mockRejectedValueOnce(new Error("injected move rename failure"));

  await assert.rejects(
    store.moveSession(sessionFile, target.id),
    /injected move rename failure/,
  );
  rename.mockRestore();
  assert.equal(await fs.readFile(storeFile, "utf8"), lastGood);
  assert.equal(
    (await store.getSessionOwner(sessionFile))?.workspaceId,
    source.id,
  );

  await store.create({ name: "Accepted later" });
  const persisted = JSON.parse(await fs.readFile(storeFile, "utf8")) as {
    sessionRefs: Array<{ sessionFile: string; workspaceId: string }>;
  };
  const canonicalSessionFile = path.join(
    await fs.realpath(root),
    "move-failure.jsonl",
  );
  assert.equal(
    persisted.sessionRefs.find(
      (ref) => ref.sessionFile === canonicalSessionFile,
    )?.workspaceId,
    source.id,
  );
});

test("WorkspaceStore preserves valid metadata after a transient read failure and retries loading", async () => {
  const { root, home } = await temporaryHome();
  const seeded = new WorkspaceStore(home);
  const workspace = await seeded.create({ name: "Preserved workspace" });
  const storeFile = path.join(home, "workspaces.json");
  const actualFs = await vi.importActual<typeof fs>("node:fs/promises");
  const original = await actualFs.readFile(storeFile, "utf8");

  const healthy = new WorkspaceStore(home);
  assert.equal((await healthy.list()).workspaces[0]?.id, workspace.id);

  let failuresRemaining = 1;
  const readFile = vi
    .spyOn(fs, "readFile")
    .mockImplementation(async (file, options) => {
      if (file === storeFile && failuresRemaining > 0) {
        failuresRemaining -= 1;
        const error = new Error("injected EIO") as NodeJS.ErrnoException;
        error.code = "EIO";
        throw error;
      }
      return await actualFs.readFile(file, options);
    });
  const rename = vi.spyOn(fs, "rename");
  rename.mockRejectedValueOnce(new Error("injected backup rename failure"));
  const recovering = new WorkspaceStore(home);
  try {
    await assert.rejects(recovering.list(), /injected EIO/);
    assert.equal(rename.mock.calls.length, 0);
    assert.equal(await actualFs.readFile(storeFile, "utf8"), original);
    assert.equal(
      (await actualFs.readdir(home)).some((file) =>
        file.startsWith("workspaces.json.corrupt-"),
      ),
      false,
    );
  } finally {
    readFile.mockRestore();
    rename.mockRestore();
  }

  assert.equal((await recovering.list()).workspaces[0]?.id, workspace.id);
});

test("WorkspaceStore refuses defaults until corrupt metadata is backed up", async () => {
  const { home } = await temporaryHome();
  const storeFile = path.join(home, "workspaces.json");
  await fs.mkdir(home, { recursive: true });
  await fs.writeFile(storeFile, "{ broken\n");
  const actualFs = await vi.importActual<typeof fs>("node:fs/promises");
  const original = await actualFs.readFile(storeFile, "utf8");

  const rename = vi.spyOn(fs, "rename");
  rename.mockRejectedValueOnce(new Error("injected backup rename failure"));
  const store = new WorkspaceStore(home);
  try {
    await assert.rejects(store.list(), /injected backup rename failure/);
    assert.equal(await actualFs.readFile(storeFile, "utf8"), original);
    assert.equal(
      (await actualFs.readdir(home)).some((file) =>
        file.startsWith("workspaces.json.corrupt-"),
      ),
      false,
    );
  } finally {
    rename.mockRestore();
  }

  assert.deepEqual(await store.list(), { workspaces: [] });
  assert.ok(
    (await actualFs.readdir(home)).some((file) =>
      file.startsWith("workspaces.json.corrupt-"),
    ),
  );
});

test("WorkspaceStore migrates legacy projects deterministically and is idempotent", async () => {
  const { root, home } = await temporaryHome();
  const sessionFile = path.join(root, "duplicate.jsonl");
  const diagnostics = { recordError: vi.fn() };
  const store = new WorkspaceStore(home, diagnostics as never);
  const now = 1_000;

  const result = await store.migrateLegacyProjects({
    activeProjectId: "active",
    projects: [
      {
        id: "older",
        displayName: "Older",
        createdAtMs: now,
        updatedAtMs: now,
        lastOpenedAtMs: 20,
      },
      {
        id: "active",
        displayName: "Active",
        createdAtMs: now,
        updatedAtMs: now,
        lastOpenedAtMs: 10,
      },
      {
        id: "archived",
        displayName: "Archived",
        createdAtMs: now,
        updatedAtMs: now,
        lastOpenedAtMs: 100,
        archivedAtMs: now,
      },
    ],
    sessionRefs: [
      {
        projectId: "older",
        sessionFile,
        addedAtMs: now,
        lastSeenAtMs: now,
        title: "Older copy",
      },
      {
        projectId: "active",
        sessionFile,
        addedAtMs: now,
        lastSeenAtMs: now,
        title: "Active copy",
      },
      {
        projectId: "archived",
        sessionFile: `${sessionFile}-ignored`,
        addedAtMs: now,
        lastSeenAtMs: now,
      },
    ],
  });

  assert.equal(result.workspaces.length, 2);
  assert.equal(result.activeWorkspace?.legacyProjectId, "active");
  const active = result.workspaces.find(
    (workspace) => workspace.legacyProjectId === "active",
  )!;
  assert.equal(
    (await store.getSessionRefs(active.id))[0]?.title,
    "Active copy",
  );
  assert.equal(diagnostics.recordError.mock.calls.length, 1);

  const replay = await store.migrateLegacyProjects({
    projects: [
      {
        id: "new",
        displayName: "Must not appear",
        createdAtMs: now,
        updatedAtMs: now,
        lastOpenedAtMs: now,
      },
    ],
    sessionRefs: [],
  });
  assert.equal(replay.workspaces.length, 2);
  assert.equal(await store.getWorkspaceByLegacyProjectId("new"), undefined);
});

test("WorkspaceStore creates an initial folderless migration workspace when no projects exist", async () => {
  const { home } = await temporaryHome();
  const store = new WorkspaceStore(home);
  const result = await store.migrateLegacyProjects({
    projects: [],
    sessionRefs: [],
    bootstrapWorkspace: { name: "  My    workspace " },
  });
  assert.equal(result.activeWorkspace?.name, "My workspace");
  assert.equal(result.activeWorkspace?.defaultProjectId, undefined);
});

async function createLegacyWorkspaceWithSession(): Promise<{
  root: string;
  home: string;
  store: WorkspaceStore;
  workspaceId: string;
  sessionFile: string;
}> {
  const { root, home } = await temporaryHome();
  const sessionFile = path.join(root, "legacy.jsonl");
  await fs.writeFile(sessionFile, "");
  const store = new WorkspaceStore(home);
  const migrated = await store.migrateLegacyProjects({
    activeProjectId: "legacy-project",
    projects: [
      {
        id: "legacy-project",
        displayName: "Legacy",
        createdAtMs: 1,
        updatedAtMs: 1,
        lastOpenedAtMs: 1,
      },
    ],
    sessionRefs: [
      {
        projectId: "legacy-project",
        sessionFile,
        addedAtMs: 1,
        lastSeenAtMs: 1,
      },
    ],
  });
  return {
    root,
    home,
    store,
    workspaceId: migrated.activeWorkspace!.id,
    sessionFile: await fs.realpath(sessionFile),
  };
}

test("WorkspaceStore persists a legacy removal exclusion and explicit re-add clears it", async () => {
  const { home, store, workspaceId, sessionFile } =
    await createLegacyWorkspaceWithSession();

  assert.equal(await store.removeSession(workspaceId, sessionFile), true);
  assert.equal(
    await store.isLegacySessionExcluded(workspaceId, sessionFile),
    true,
  );

  await store.upsertSessionRefs(workspaceId, [summary(sessionFile)]);
  assert.equal(await store.getSessionOwner(sessionFile), undefined);
  assert.equal(
    await store.isLegacySessionExcluded(workspaceId, sessionFile),
    true,
  );

  const reloaded = new WorkspaceStore(home);
  assert.equal(
    await reloaded.isLegacySessionExcluded(workspaceId, sessionFile),
    true,
  );
  await reloaded.upsertSessionRef(workspaceId, summary(sessionFile));
  assert.equal(
    await reloaded.isLegacySessionExcluded(workspaceId, sessionFile),
    false,
  );
  assert.equal(
    (await reloaded.getSessionOwner(sessionFile))?.workspaceId,
    workspaceId,
  );
});

test("WorkspaceStore tombstones legacy move sources and clears a move-back target", async () => {
  const { store, workspaceId, sessionFile } =
    await createLegacyWorkspaceWithSession();
  const other = await store.create({ name: "Other" });

  await store.moveSession(sessionFile, other.id);
  assert.equal(
    await store.isLegacySessionExcluded(workspaceId, sessionFile),
    true,
  );
  assert.equal(
    (await store.getSessionOwner(sessionFile))?.workspaceId,
    other.id,
  );

  await store.upsertSessionRefs(workspaceId, [summary(sessionFile)]);
  assert.equal(
    (await store.getSessionOwner(sessionFile))?.workspaceId,
    other.id,
  );

  await store.moveSession(sessionFile, workspaceId);
  assert.equal(
    await store.isLegacySessionExcluded(workspaceId, sessionFile),
    false,
  );
  assert.equal(
    (await store.getSessionOwner(sessionFile))?.workspaceId,
    workspaceId,
  );
});

test("WorkspaceStore reports archived workspace refs as assigned", async () => {
  const { store, workspaceId, sessionFile } =
    await createLegacyWorkspaceWithSession();
  await store.archive(workspaceId);

  assert.equal(
    (await store.getSessionOwner(sessionFile))?.workspaceId,
    workspaceId,
  );
});
