import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  OutputLibraryStore,
  type OutputLibraryStoreHooks,
} from "./outputLibraryStore.js";
import { SavedAnswerService } from "./savedAnswerService.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(
    roots
      .splice(0)
      .map((root) => fs.rm(root, { recursive: true, force: true })),
  );
});

async function fixture() {
  const home = await fs.mkdtemp(
    path.join(os.tmpdir(), "pi-deck-saved-answer-"),
  );
  roots.push(home);
  return { home, service: new SavedAnswerService(home) };
}

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((next) => {
    resolve = next;
  });
  return { promise, resolve };
}

function serviceWithStoreHooks(home: string, hooks: OutputLibraryStoreHooks) {
  const service = new SavedAnswerService(home);
  (service as unknown as { store: OutputLibraryStore }).store =
    new OutputLibraryStore(path.join(home, "saved-answers"), () => 100, hooks);
  return service;
}

async function installLegacyAttemptFixture(
  home: string,
  attemptId: string,
  fixture: "old-attempt-saved-historic" | "old-attempt-preparing",
): Promise<Record<string, unknown>> {
  const attemptPath = path.join(
    home,
    "saved-answers",
    ".staging",
    attemptId,
    "attempt.json",
  );
  const current = JSON.parse(await fs.readFile(attemptPath, "utf8")) as Record<
    string,
    unknown
  >;
  const historic = JSON.parse(
    await fs.readFile(
      new URL(`./fixtures/${fixture}/attempt.json`, import.meta.url),
      "utf8",
    ),
  ) as Record<string, unknown>;
  const legacy = {
    ...historic,
    attemptId: current.attemptId,
    workspaceId: current.workspaceId,
    source: current.source,
    target: current.target,
    createdAtMs: current.createdAtMs,
    ...(historic.state === "saved" && current.receipt !== undefined
      ? { receipt: current.receipt }
      : {}),
  };
  await fs.writeFile(attemptPath, `${JSON.stringify(legacy)}\n`);
  return legacy;
}

function saveInput(
  overrides: Partial<Parameters<SavedAnswerService["save"]>[0]> = {},
) {
  return {
    requestId: randomUUID(),
    workspaceId: randomUUID(),
    source: { kind: "normal-parent" as const, runtimeId: "parent-runtime" },
    title: "Useful answer",
    content: "# Exact answer\n\n<script>never execute</script>\n",
    ...overrides,
  };
}

describe("SavedAnswerService", () => {
  it("saves, lists, and reads exact text after a service restart", async () => {
    const { home, service } = await fixture();
    const input = saveInput();
    const saved = await service.save(input);

    const restarted = new SavedAnswerService(home);
    await expect(restarted.list(input.workspaceId)).resolves.toMatchObject({
      items: [{ outputId: saved.outputId, origin: "manual-save" }],
      warnings: [],
    });
    await expect(
      restarted.read(input.workspaceId, saved.outputId),
    ).resolves.toMatchObject({
      title: input.title,
      content: input.content,
    });
  });

  it("searches body text and preserves review state across immutable revisions", async () => {
    const { home, service } = await fixture();
    const workspaceId = randomUUID();
    const firstInput = saveInput({
      workspaceId,
      content: "A migration plan containing the distinctive phrase blue heron.",
    });
    const first = await service.save(firstInput);

    const otherWorkspaceId = randomUUID();
    const other = await service.save(
      saveInput({
        workspaceId: otherWorkspaceId,
        title: "A second plan",
        content: "Another blue heron result in a different workspace.",
      }),
    );
    await expect(
      service.list({ workspaceIds: [workspaceId], query: "BLUE heron" }),
    ).resolves.toMatchObject({ items: [{ outputId: first.outputId }] });
    const globalResults = await service.list({
      workspaceIds: [workspaceId, otherWorkspaceId],
      query: "blue heron",
    });
    expect(globalResults.items.map((item) => item.outputId).sort()).toEqual(
      [first.outputId, other.outputId].sort(),
    );
    const reviewed = await service.review({
      workspaceId,
      outputId: first.outputId,
      revisionId: first.revisionId,
      action: "changes-requested",
      note: "Add a rollback section.",
    });
    expect(reviewed.reviewState).toBe("changes-requested");

    const second = await service.save(
      saveInput({
        workspaceId,
        title: first.title,
        content: `${firstInput.content}\n\n## Rollback\nReverse each step.`,
        target: {
          outputId: first.outputId,
          expectedRevisionId: first.revisionId,
        },
      }),
    );
    expect(second.outputId).toBe(first.outputId);
    expect(second.displayNumber).toBe(2);
    expect(second.reviewState).toBe("unreviewed");

    const restarted = new SavedAnswerService(home);
    const latest = await restarted.read(workspaceId, first.outputId);
    expect(latest).toMatchObject({
      revisionCount: 2,
      selectedDisplayNumber: 2,
      selectedRevisionId: second.revisionId,
      currentRevisionId: second.revisionId,
      reviewState: "unreviewed",
    });
    const original = await restarted.read(
      workspaceId,
      first.outputId,
      first.revisionId,
    );
    expect(original).toMatchObject({
      content: firstInput.content,
      selectedRevisionId: first.revisionId,
      currentRevisionId: second.revisionId,
      reviewState: "changes-requested",
    });
    expect(original.reviews).toContainEqual(
      expect.objectContaining({ note: "Add a rollback section." }),
    );

    const third = await service.save(
      saveInput({
        workspaceId,
        content: "Revision based on the original answer.",
        target: {
          outputId: first.outputId,
          expectedRevisionId: original.currentRevisionId,
        },
      }),
    );
    expect(third).toMatchObject({
      outputId: first.outputId,
      displayNumber: 3,
    });

    const preparedTarget = {
      outputId: first.outputId,
      expectedRevisionId: third.revisionId,
    };
    await service.save(
      saveInput({
        workspaceId,
        content: "Concurrent revision.",
        target: preparedTarget,
      }),
    );
    await expect(
      service.save(
        saveInput({
          workspaceId,
          content: "Stale revision candidate.",
          target: preparedTarget,
        }),
      ),
    ).rejects.toThrow(/newer revision/i);
  });

  it("preserves concurrent review events across service instances", async () => {
    const { home, service } = await fixture();
    const input = saveInput();
    const saved = await service.save(input);
    const second = new SavedAnswerService(home);

    await Promise.all([
      service.review({
        workspaceId: input.workspaceId,
        outputId: saved.outputId,
        revisionId: saved.revisionId,
        action: "note",
        note: "First reviewer note",
      }),
      second.review({
        workspaceId: input.workspaceId,
        outputId: saved.outputId,
        revisionId: saved.revisionId,
        action: "note",
        note: "Second reviewer note",
      }),
    ]);

    const detail = await service.read(input.workspaceId, saved.outputId);
    expect(detail.reviews.map((event) => event.note).sort()).toEqual([
      "First reviewer note",
      "Second reviewer note",
    ]);
  });

  it("serializes a same-request save across service instances", async () => {
    const { home } = await fixture();
    const input = saveInput();
    const staged = deferred();
    const release = deferred();
    const first = serviceWithStoreHooks(home, {
      afterStagingBeforeLock: async () => {
        staged.resolve();
        await release.promise;
      },
    });
    const secondBlockedOnAttempt = deferred();
    const second = serviceWithStoreHooks(home, {
      onAttemptLockContended: (attemptId) => {
        if (attemptId === input.requestId) secondBlockedOnAttempt.resolve();
      },
    });

    const firstSave = first.save(input);
    await staged.promise;
    const secondSave = second.save(input);
    await secondBlockedOnAttempt.promise;
    try {
      await expect(
        fs.readdir(path.join(home, "saved-answers", "outputs")),
      ).resolves.toEqual([]);
      release.resolve();

      const [firstReceipt, secondReceipt] = await Promise.all([
        firstSave,
        secondSave,
      ]);
      expect(secondReceipt).toEqual(firstReceipt);
      await expect(
        fs.readdir(path.join(home, "saved-answers", "outputs")),
      ).resolves.toEqual([firstReceipt.outputId]);
      await expect(
        second.read(input.workspaceId, firstReceipt.outputId),
      ).resolves.toMatchObject({
        revisionCount: 1,
        selectedRevisionId: firstReceipt.revisionId,
      });
      await expect(
        fs.readdir(path.join(home, "saved-answers", ".manual-inputs")),
      ).resolves.toEqual([]);
    } finally {
      release.resolve();
    }
  });

  it("does not deadlock same-service same-request saves", async () => {
    const { home } = await fixture();
    const input = saveInput();
    const staged = deferred();
    const release = deferred();
    const service = serviceWithStoreHooks(home, {
      afterStagingBeforeLock: async () => {
        staged.resolve();
        await release.promise;
      },
    });

    const first = service.save(input);
    await staged.promise;
    const second = service.save(input);
    try {
      await Promise.resolve();
      release.resolve();
      await expect(Promise.all([first, second])).resolves.toEqual([
        expect.objectContaining({ displayNumber: 1 }),
        expect.objectContaining({ displayNumber: 1 }),
      ]);
    } finally {
      release.resolve();
    }
  });

  it("rejects a same request id with different manual text", async () => {
    const { service } = await fixture();
    const input = saveInput();
    const saved = await service.save(input);

    await expect(
      service.save({ ...input, content: "Different text." }),
    ).rejects.toThrow("Output attempt identity is already in use.");
    await expect(
      service.read(input.workspaceId, saved.outputId),
    ).resolves.toMatchObject({
      revisionCount: 1,
      content: input.content,
    });
  });

  it("replays a hashless historic receipt without binding retry text", async () => {
    const { home, service } = await fixture();
    const input = saveInput();
    const saved = await service.save(input);
    const legacy = await installLegacyAttemptFixture(
      home,
      input.requestId,
      "old-attempt-saved-historic",
    );
    expect(legacy).not.toHaveProperty("contentSha256");

    const replay = await service.save({
      ...input,
      content: "New retry text must not replace the historical answer.",
    });

    expect(replay).toMatchObject(saved);
    await expect(
      service.read(input.workspaceId, saved.outputId),
    ).resolves.toMatchObject({
      revisionCount: 1,
      content: input.content,
    });
    await expect(
      fs.readFile(
        path.join(
          home,
          "saved-answers",
          ".staging",
          input.requestId,
          "attempt.json",
        ),
        "utf8",
      ),
    ).resolves.not.toContain("contentSha256");
  });

  it("recovers a hashless historic preparing attempt only from committed evidence", async () => {
    const { home, service } = await fixture();
    const input = saveInput();
    const crashing = serviceWithStoreHooks(home, {
      afterCommitBeforeReceipt: () => {
        throw new Error("receipt boundary");
      },
    });

    await expect(crashing.save(input)).rejects.toThrow("receipt boundary");
    const legacy = await installLegacyAttemptFixture(
      home,
      input.requestId,
      "old-attempt-preparing",
    );
    expect(legacy).not.toHaveProperty("contentSha256");
    const [outputId] = await fs.readdir(
      path.join(home, "saved-answers", "outputs"),
    );
    const original = JSON.parse(
      await fs.readFile(
        path.join(home, "saved-answers", "outputs", outputId!, "output.json"),
        "utf8",
      ),
    ) as { currentRevisionId: string };

    const replay = await service.save({
      ...input,
      content: "New retry text must not replace proven historical bytes.",
    });

    expect(replay).toMatchObject({
      outputId,
      revisionId: original.currentRevisionId,
      displayNumber: 1,
    });
    await expect(
      service.read(input.workspaceId, outputId!),
    ).resolves.toMatchObject({
      revisionCount: 1,
      content: input.content,
    });
  });

  it("fails closed for a hashless historic preparing attempt without evidence", async () => {
    const { home, service } = await fixture();
    const input = saveInput();
    const interrupted = serviceWithStoreHooks(home, {
      afterStagingBeforeLock: () => {
        throw new Error("before publication");
      },
    });

    await expect(interrupted.save(input)).rejects.toThrow("before publication");
    const legacy = await installLegacyAttemptFixture(
      home,
      input.requestId,
      "old-attempt-preparing",
    );
    expect(legacy).not.toHaveProperty("contentSha256");

    await expect(
      service.save({ ...input, content: "Unverified replacement text." }),
    ).rejects.toThrow(
      "Legacy saved-answer request has no content identity and no recoverable publication evidence.",
    );
    await expect(
      fs.readdir(path.join(home, "saved-answers", "outputs")),
    ).resolves.toEqual([]);
    await expect(
      fs.access(
        path.join(
          home,
          "saved-answers",
          ".manual-inputs",
          `${input.requestId}.md`,
        ),
      ),
    ).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("retains durable bytes across an interleaved two-service cleanup failure", async () => {
    const { home } = await fixture();
    const input = saveInput();
    const sourcePath = path.join(
      home,
      "saved-answers",
      ".manual-inputs",
      `${input.requestId}.md`,
    );
    const cleanupEntered = deferred();
    const releaseCleanup = deferred();
    const secondBlockedOnAttempt = deferred();
    const first = new SavedAnswerService(home);
    const second = serviceWithStoreHooks(home, {
      onAttemptLockContended: (attemptId) => {
        if (attemptId === input.requestId) secondBlockedOnAttempt.resolve();
      },
    });
    const actualFs = await vi.importActual<typeof fs>("node:fs/promises");
    let cleanupFailed = false;
    vi.spyOn(fs, "rm").mockImplementation(async (target, options) => {
      if (!cleanupFailed && target === sourcePath) {
        cleanupFailed = true;
        cleanupEntered.resolve();
        await releaseCleanup.promise;
        throw new Error("manual source cleanup failed");
      }
      await actualFs.rm(target, options);
    });
    try {
      const firstSave = first.save(input);
      await cleanupEntered.promise;
      await expect(fs.readFile(sourcePath, "utf8")).resolves.toBe(
        input.content,
      );
      const replaySave = second.save(input);
      await secondBlockedOnAttempt.promise;
      releaseCleanup.resolve();

      await expect(firstSave).rejects.toThrow("manual source cleanup failed");
      const replay = await replaySave;
      expect(cleanupFailed).toBe(true);
      await expect(
        fs.readdir(path.join(home, "saved-answers", "outputs")),
      ).resolves.toEqual([replay.outputId]);
      await expect(
        second.read(input.workspaceId, replay.outputId),
      ).resolves.toMatchObject({
        revisionCount: 1,
        selectedRevisionId: replay.revisionId,
        content: input.content,
      });
      await expect(
        fs.readdir(path.join(home, "saved-answers", ".manual-inputs")),
      ).resolves.toEqual([]);
      expect(
        JSON.parse(
          await fs.readFile(
            path.join(
              home,
              "saved-answers",
              ".staging",
              input.requestId,
              "attempt.json",
            ),
            "utf8",
          ),
        ),
      ).toMatchObject({
        state: "saved",
        receipt: {
          outputId: replay.outputId,
          revisionId: replay.revisionId,
          displayNumber: 1,
        },
      });
    } finally {
      releaseCleanup.resolve();
      vi.restoreAllMocks();
    }
  });

  it("replays a normal receipt as its acknowledged revision after head advancement", async () => {
    const { service } = await fixture();
    const input = saveInput();
    const first = await service.save(input);
    const latest = await service.save(
      saveInput({
        workspaceId: input.workspaceId,
        content: "A later saved answer revision.",
        target: {
          outputId: first.outputId,
          expectedRevisionId: first.revisionId,
        },
      }),
    );

    const replay = await service.save(input);

    expect(replay).toMatchObject({
      outputId: first.outputId,
      revisionId: first.revisionId,
      displayNumber: first.displayNumber,
    });
    await expect(
      service.read(input.workspaceId, first.outputId),
    ).resolves.toMatchObject({
      currentRevisionId: latest.revisionId,
      selectedRevisionId: latest.revisionId,
    });
    await expect(service.list(input.workspaceId)).resolves.toMatchObject({
      items: [expect.objectContaining({ revisionId: latest.revisionId })],
    });
  });

  it("replays a recovered receipt as its acknowledged revision after head advancement", async () => {
    const { home, service } = await fixture();
    const input = saveInput();
    const crashing = serviceWithStoreHooks(home, {
      afterCommitBeforeReceipt: () => {
        throw new Error("receipt boundary");
      },
    });

    await expect(crashing.save(input)).rejects.toThrow("receipt boundary");
    const [outputId] = await fs.readdir(
      path.join(home, "saved-answers", "outputs"),
    );
    expect(outputId).toBeDefined();
    const originalHead = JSON.parse(
      await fs.readFile(
        path.join(home, "saved-answers", "outputs", outputId!, "output.json"),
        "utf8",
      ),
    ) as { currentRevisionId: string };
    const latest = await service.save(
      saveInput({
        workspaceId: input.workspaceId,
        content: "A later saved answer revision.",
        target: {
          outputId: outputId!,
          expectedRevisionId: originalHead.currentRevisionId,
        },
      }),
    );

    const replay = await service.save(input);

    expect(replay).toMatchObject({
      outputId,
      revisionId: originalHead.currentRevisionId,
      displayNumber: 1,
    });
    await expect(
      service.read(input.workspaceId, replay.outputId),
    ).resolves.toMatchObject({
      currentRevisionId: latest.revisionId,
      selectedRevisionId: latest.revisionId,
    });
    await expect(service.list(input.workspaceId)).resolves.toMatchObject({
      items: [expect.objectContaining({ revisionId: latest.revisionId })],
    });
  });

  it("keeps listing and reads scoped to the owning workspace", async () => {
    const { service } = await fixture();
    const input = saveInput();
    const saved = await service.save(input);
    const otherWorkspaceId = randomUUID();

    await expect(service.list(otherWorkspaceId)).resolves.toMatchObject({
      items: [],
    });
    await expect(
      service.read(otherWorkspaceId, saved.outputId),
    ).rejects.toThrow(/does not belong/);
  });

  it("blocks display, review, and reveal after coherent package mutation", async () => {
    const { home, service } = await fixture();
    const input = saveInput();
    const saved = await service.save(input);
    const contentPath = path.join(
      home,
      "saved-answers",
      "outputs",
      saved.outputId,
      "revisions",
      saved.revisionId,
      "files",
      "answer.md",
    );
    const changed = "changed";
    await fs.writeFile(contentPath, changed);
    const revisionPath = path.join(
      home,
      "saved-answers",
      "outputs",
      saved.outputId,
      "revisions",
      saved.revisionId,
      "revision.json",
    );
    const manifest = JSON.parse(await fs.readFile(revisionPath, "utf8")) as {
      files: Array<{ path: string; size: number; sha256: string }>;
    };
    manifest.files[0] = {
      ...manifest.files[0]!,
      size: Buffer.byteLength(changed),
      sha256: createHash("sha256").update(changed).digest("hex"),
    };
    await fs.writeFile(revisionPath, `${JSON.stringify(manifest, null, 2)}\n`);

    await expect(
      service.read(input.workspaceId, saved.outputId),
    ).rejects.toThrow(/missing or damaged/);
    await expect(
      service.review({
        workspaceId: input.workspaceId,
        outputId: saved.outputId,
        revisionId: saved.revisionId,
        action: "accepted",
      }),
    ).rejects.toThrow(/damaged/i);
    await expect(
      service.reveal(input.workspaceId, saved.outputId),
    ).rejects.toThrow(/damaged/i);
    const listed = await service.list(input.workspaceId);
    expect(listed.items).toEqual([]);
    expect(listed.warnings).toHaveLength(1);
  });

  it("rejects a symlinked manual staging directory without writing outside the library", async () => {
    const { home, service } = await fixture();
    await service.initialize();
    const outside = path.join(home, "outside-staging");
    await fs.mkdir(outside);
    await fs.symlink(
      outside,
      path.join(home, "saved-answers", ".manual-inputs"),
    );

    await expect(service.save(saveInput())).rejects.toThrow(/not trusted/);
    expect(await fs.readdir(outside)).toEqual([]);
  });

  it("reports a previously initialized library as unavailable when its root disappears", async () => {
    const { home, service } = await fixture();
    await service.initialize();
    await fs.rm(path.join(home, "saved-answers"), {
      recursive: true,
      force: true,
    });

    await expect(new SavedAnswerService(home).initialize()).rejects.toThrow(
      /storage is missing/,
    );
  });
});
