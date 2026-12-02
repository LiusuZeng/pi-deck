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

  it("does not replay uncertain delivery and permits a new intent only after reconciliation", async () => {
    const transactions = new RuntimeConfigurationTransactions<Snapshot>();
    let calls = 0;
    const failed = transactions.submit(
      intent({
        execute: async () => {
          calls += 1;
          throw new Error("response lost");
        },
      }),
    );
    // This arrives before React can disable the menu. It must be rejected at
    // the transaction boundary rather than blindly replayed after the failure.
    const queuedBeforeFailure = transactions.submit(
      intent({
        execute: async () => {
          calls += 1;
          return { value: "must-not-replay" };
        },
      }),
    );
    await expect(failed).rejects.toThrow("response lost");
    await expect(queuedBeforeFailure).rejects.toBeInstanceOf(
      RuntimeConfigurationUncertainError,
    );

    await expect(transactions.submit(intent())).rejects.toBeInstanceOf(
      RuntimeConfigurationUncertainError,
    );
    expect(calls).toBe(1);

    transactions.reconcile("runtime-a");
    await transactions.submit(
      intent({
        execute: async () => {
          calls += 1;
          return { value: "reconciled-next-choice" };
        },
      }),
    );
    expect(calls).toBe(2);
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
