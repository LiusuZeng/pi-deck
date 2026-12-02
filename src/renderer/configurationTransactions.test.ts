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

  it("orders attached and draft workspace defaults by explicit choice, not completion", async () => {
    const transactions = new RuntimeConfigurationTransactions<Snapshot>();
    const olderModel = deferred<Snapshot>();
    const defaults: string[] = [];
    const attachedModel = transactions.submit(
      intent({
        runtimeId: "runtime-a",
        execute: () => olderModel.promise,
        confirmed: (value, ownsDefaults) => {
          if (ownsDefaults) defaults.push(value.value);
        },
      }),
    );

    const draftModel = transactions.beginWorkspaceIntent("workspace-a");
    if (transactions.confirmWorkspaceDefaults(draftModel)) {
      defaults.push("draft-model");
    }
    olderModel.resolve({ value: "older-attached-model" });
    await attachedModel;

    const attachedThinking = await transactions.submit(
      intent({
        runtimeId: "runtime-b",
        execute: async () => ({ value: "newer-attached-thinking" }),
        confirmed: (value, ownsDefaults) => {
          if (ownsDefaults) defaults.push(value.value);
        },
      }),
    );
    expect(attachedThinking).toEqual({ value: "newer-attached-thinking" });

    // A later failed model choice has no confirmation and cannot erase the
    // last known-good thinking default.
    await expect(
      transactions.submit(
        intent({
          runtimeId: "runtime-b",
          execute: async () => {
            throw new Error("newer model request failed");
          },
        }),
      ),
    ).rejects.toThrow("newer model request failed");
    expect(defaults).toEqual(["draft-model", "newer-attached-thinking"]);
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
