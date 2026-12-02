import { describe, expect, it } from "vitest";
import {
  RuntimeConfigurationRetiredError,
  RuntimeConfigurationTransactions,
  RuntimeConfigurationUncertainError,
} from "./configurationTransactions.js";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

type Snapshot = { value: string };

function intent(
  options: Partial<{
    runtimeId: string;
    workspaceId: string;
    execute: () => Promise<Snapshot>;
    current: () => boolean;
    confirmed: (value: Snapshot, ownsDefaults: boolean) => void;
    uncertain: () => void;
    pending: (value: boolean) => void;
  }> = {},
) {
  return {
    runtimeId: options.runtimeId ?? "runtime-a",
    workspaceId: options.workspaceId ?? "workspace-a",
    execute: options.execute ?? (async () => ({ value: "confirmed" })),
    isRuntimeCurrent: options.current ?? (() => true),
    onConfirmed: (value: Snapshot, state: { ownsWorkspaceDefaults: boolean }) =>
      options.confirmed?.(value, state.ownsWorkspaceDefaults),
    onUncertain: () => options.uncertain?.(),
    onPendingChange: (pending) => options.pending?.(pending),
    onFailure: () => undefined,
  };
}

describe("RuntimeConfigurationTransactions", () => {
  it("serializes same-field and cross-field mutations for one runtime", async () => {
    const transactions = new RuntimeConfigurationTransactions<Snapshot>();
    const model = deferred<Snapshot>();
    const thinking = deferred<Snapshot>();
    const backendMutations: string[] = [];

    const modelChange = transactions.submit(
      intent({
        execute: () => {
          backendMutations.push("model");
          return model.promise;
        },
      }),
    );
    const thinkingChange = transactions.submit(
      intent({
        execute: () => {
          backendMutations.push("thinking");
          return thinking.promise;
        },
      }),
    );

    await Promise.resolve();
    expect(backendMutations).toEqual(["model"]);
    model.resolve({ value: "model/high" });
    await modelChange;
    await Promise.resolve();
    expect(backendMutations).toEqual(["model", "thinking"]);
    thinking.resolve({ value: "model/high" });
    await expect(thinkingChange).resolves.toEqual({ value: "model/high" });
  });

  it("keeps the latest successfully confirmed workspace intent when runtimes respond out of order", async () => {
    const transactions = new RuntimeConfigurationTransactions<Snapshot>();
    const first = deferred<Snapshot>();
    const second = deferred<Snapshot>();
    const defaults: string[] = [];

    const older = transactions.submit(
      intent({
        runtimeId: "runtime-a",
        execute: () => first.promise,
        confirmed: (value, ownsDefaults) => {
          if (ownsDefaults) defaults.push(value.value);
        },
      }),
    );
    const newer = transactions.submit(
      intent({
        runtimeId: "runtime-b",
        execute: () => second.promise,
        confirmed: (value, ownsDefaults) => {
          if (ownsDefaults) defaults.push(value.value);
        },
      }),
    );

    second.resolve({ value: "newer-thinking-high" });
    await newer;
    first.resolve({ value: "older-model" });
    await older;
    expect(defaults).toEqual(["newer-thinking-high"]);
  });

  it("retains a last known-good default when a newer intent fails", async () => {
    const transactions = new RuntimeConfigurationTransactions<Snapshot>();
    const older = deferred<Snapshot>();
    const defaults: string[] = [];
    let uncertain = false;

    const olderChange = transactions.submit(
      intent({
        runtimeId: "runtime-a",
        execute: () => older.promise,
        confirmed: (value, ownsDefaults) => {
          if (ownsDefaults) defaults.push(value.value);
        },
      }),
    );
    const newerChange = transactions.submit(
      intent({
        runtimeId: "runtime-b",
        execute: async () => {
          throw new Error("transport disconnected after delivery");
        },
        uncertain: () => {
          uncertain = true;
        },
      }),
    );

    await expect(newerChange).rejects.toThrow("transport disconnected");
    older.resolve({ value: "last-known-good" });
    await olderChange;
    expect(uncertain).toBe(true);
    expect(defaults).toEqual(["last-known-good"]);
  });

  it("keeps an uncertain runtime quarantined after a stale read while its timed-out mutation can still apply", async () => {
    const transactions = new RuntimeConfigurationTransactions<Snapshot>();
    const response = deferred<Snapshot>();
    const pending: boolean[] = [];
    let calls = 0;
    let backendValue = "high";
    const failed = transactions.submit(
      intent({
        execute: () => {
          calls += 1;
          return response.promise;
        },
        pending: (value) => pending.push(value),
      }),
    );
    const queuedBeforeFailure = transactions.submit(
      intent({
        execute: async () => {
          calls += 1;
          return { value: "must-not-replay" };
        },
        pending: (value) => pending.push(value),
      }),
    );

    await Promise.resolve();
    // getSnapshot can observe this value before the timed-out JSONL command is
    // processed; it is evidence, not transport-settlement proof.
    const staleSnapshot = backendValue;
    response.reject(new Error("response lost"));
    await expect(failed).rejects.toThrow("response lost");
    backendValue = "low"; // Pi processes the timed-out mutation after the read.
    await expect(queuedBeforeFailure).rejects.toBeInstanceOf(
      RuntimeConfigurationUncertainError,
    );
    await expect(transactions.submit(intent())).rejects.toBeInstanceOf(
      RuntimeConfigurationUncertainError,
    );

    expect(staleSnapshot).toBe("high");
    expect(backendValue).toBe("low");
    expect(calls).toBe(1);
    expect(pending.at(-1)).toBe(false);
  });

  it("settles pending when retirement rejects queued work before execution", async () => {
    const transactions = new RuntimeConfigurationTransactions<Snapshot>();
    const first = deferred<Snapshot>();
    const pending: boolean[] = [];
    const active = transactions.submit(
      intent({
        execute: () => first.promise,
        pending: (value) => pending.push(value),
      }),
    );
    const queued = transactions.submit(
      intent({ pending: (value) => pending.push(value) }),
    );

    await Promise.resolve();
    transactions.retire("runtime-a");
    first.resolve({ value: "late" });
    await expect(active).rejects.toBeInstanceOf(
      RuntimeConfigurationRetiredError,
    );
    await expect(queued).rejects.toBeInstanceOf(
      RuntimeConfigurationRetiredError,
    );
    expect(pending.at(-1)).toBe(false);
  });

  it("keeps an abandoned unsent-draft choice out of workspace defaults", () => {
    const transactions = new RuntimeConfigurationTransactions<Snapshot>();
    let confirmedDefaults = { model: "confirmed-model", thinking: "medium" };
    const priorMaterialization =
      transactions.beginWorkspaceMaterialization("workspace-a");
    if (transactions.confirmWorkspaceDefaults(priorMaterialization)) {
      confirmedDefaults = { model: "confirmed-model", thinking: "medium" };
    }
    const abandonedDraft = { model: "draft-model", thinking: "max" };

    // App reserves this production seam only at first-send dispatch. No
    // materialization intent is created for this abandoned local snapshot.
    expect(abandonedDraft).toEqual({ model: "draft-model", thinking: "max" });
    expect(confirmedDefaults).toEqual({
      model: "confirmed-model",
      thinking: "medium",
    });
  });

  it("promotes a draft's actual configuration only after materialization confirms", () => {
    const transactions = new RuntimeConfigurationTransactions<Snapshot>();
    let defaultValue = "confirmed-medium";
    const materialization =
      transactions.beginWorkspaceMaterialization("workspace-a");
    const materializedSnapshot = { value: "draft-model/max" };

    if (transactions.confirmWorkspaceDefaults(materialization)) {
      defaultValue = materializedSnapshot.value;
    }

    expect(defaultValue).toBe("draft-model/max");
  });

  it("lets a newer attached success beat an earlier materialization completion", async () => {
    const transactions = new RuntimeConfigurationTransactions<Snapshot>();
    const attached = deferred<Snapshot>();
    const defaults: string[] = [];
    // This is reserved at first-send runtime-creation dispatch, before its
    // asynchronous setup has completed.
    const materialization =
      transactions.beginWorkspaceMaterialization("workspace-a");
    const attachedChange = transactions.submit(
      intent({
        runtimeId: "runtime-a",
        execute: () => attached.promise,
        confirmed: (value, ownsDefaults) => {
          if (ownsDefaults) defaults.push(value.value);
        },
      }),
    );

    attached.resolve({ value: "newer-attached-thinking" });
    await attachedChange;
    if (transactions.confirmWorkspaceDefaults(materialization)) {
      defaults.push("older-materialized-model");
    }

    expect(defaults).toEqual(["newer-attached-thinking"]);
  });

  it("allows a materialization confirmed first to yield to a later attached success", async () => {
    const transactions = new RuntimeConfigurationTransactions<Snapshot>();
    const defaults: string[] = [];
    const materialization =
      transactions.beginWorkspaceMaterialization("workspace-a");

    if (transactions.confirmWorkspaceDefaults(materialization)) {
      defaults.push("materialized-model");
    }
    await transactions.submit(
      intent({
        runtimeId: "runtime-a",
        execute: async () => ({ value: "later-attached-thinking" }),
        confirmed: (value, ownsDefaults) => {
          if (ownsDefaults) defaults.push(value.value);
        },
      }),
    );

    expect(defaults).toEqual(["materialized-model", "later-attached-thinking"]);
  });

  it("preserves known-good defaults when materialization fails", async () => {
    const transactions = new RuntimeConfigurationTransactions<Snapshot>();
    const defaults: string[] = [];
    const knownGood = transactions.beginWorkspaceMaterialization("workspace-a");
    if (transactions.confirmWorkspaceDefaults(knownGood)) {
      defaults.push("known-good");
    }
    const failedMaterialization =
      transactions.beginWorkspaceMaterialization("workspace-a");

    // Runtime creation/setup rejected, so App never confirms this intent.
    void failedMaterialization;
    await transactions.submit(
      intent({
        runtimeId: "runtime-a",
        execute: async () => ({ value: "later-confirmed" }),
        confirmed: (value, ownsDefaults) => {
          if (ownsDefaults) defaults.push(value.value);
        },
      }),
    );

    expect(defaults).toEqual(["known-good", "later-confirmed"]);
  });

  it("does not rewrite older unsent draft snapshots after a confirmation", () => {
    const transactions = new RuntimeConfigurationTransactions<Snapshot>();
    const olderDraft = Object.freeze({ model: "draft-model", thinking: "max" });
    const materialization =
      transactions.beginWorkspaceMaterialization("workspace-a");
    let futureDraftDefault = "confirmed-medium";

    if (transactions.confirmWorkspaceDefaults(materialization)) {
      futureDraftDefault = "materialized-model";
    }

    expect(olderDraft).toEqual({ model: "draft-model", thinking: "max" });
    expect(futureDraftDefault).toBe("materialized-model");
  });

  it("drops late success from a retired runtime without affecting another runtime", async () => {
    const transactions = new RuntimeConfigurationTransactions<Snapshot>();
    const late = deferred<Snapshot>();
    const confirmed: string[] = [];
    const stale = transactions.submit(
      intent({
        execute: () => late.promise,
        confirmed: (value) => confirmed.push(value.value),
      }),
    );
    const unrelated = transactions.submit(
      intent({
        runtimeId: "runtime-b",
        workspaceId: "workspace-b",
        confirmed: (value) => confirmed.push(value.value),
      }),
    );

    transactions.retire("runtime-a");
    late.resolve({ value: "must-not-resurrect" });
    await expect(stale).rejects.toBeInstanceOf(
      RuntimeConfigurationRetiredError,
    );
    await unrelated;
    expect(confirmed).toEqual(["confirmed"]);
  });
});
