export class RuntimeConfigurationRetiredError extends Error {
  constructor(runtimeId: string) {
    super(`Chat runtime is no longer attached: ${runtimeId}.`);
    this.name = "RuntimeConfigurationRetiredError";
  }
}

export class RuntimeConfigurationUncertainError extends Error {
  constructor(runtimeId: string) {
    super(
      `The last configuration change for ${runtimeId} was not confirmed. Reconcile the session before trying again.`,
    );
    this.name = "RuntimeConfigurationUncertainError";
  }
}

type RuntimeQueue = {
  generation: number;
  pending: number;
  retired: boolean;
  uncertain: boolean;
  tail: Promise<void>;
};

export type ConfigurationIntent<Result> = {
  runtimeId: string;
  workspaceId: string;
  execute(): Promise<Result>;
  isRuntimeCurrent(): boolean;
  onPendingChange?(pending: boolean): void;
  onConfirmed(
    result: Result,
    options: {
      /** True only for the newest successfully confirmed workspace intent. */
      ownsWorkspaceDefaults: boolean;
      intentOrder: number;
    },
  ): void;
  onUncertain(error: unknown): void;
  onFailure(error: unknown): void;
};

/**
 * A renderer-side serialization and freshness boundary for both model and
 * thinking changes. Main has its own queue because renderer response ordering
 * alone cannot order RPC delivery.
 */
export class RuntimeConfigurationTransactions<Result> {
  private nextIntentOrder = 0;
  private readonly queues = new Map<string, RuntimeQueue>();
  private readonly latestWorkspaceSuccess = new Map<string, number>();

  submit(intent: ConfigurationIntent<Result>): Promise<Result> {
    const queue = this.queueFor(intent.runtimeId);
    const intentOrder = ++this.nextIntentOrder;
    const generation = queue.generation;

    if (queue.retired || !intent.isRuntimeCurrent()) {
      return Promise.reject(
        new RuntimeConfigurationRetiredError(intent.runtimeId),
      );
    }
    if (queue.uncertain) {
      return Promise.reject(
        new RuntimeConfigurationUncertainError(intent.runtimeId),
      );
    }

    queue.pending += 1;
    intent.onPendingChange?.(true);
    const previous = queue.tail;
    const completion = previous.then(async () => {
      this.assertLive(intent.runtimeId, queue, generation, intent);
      if (queue.uncertain) {
        throw new RuntimeConfigurationUncertainError(intent.runtimeId);
      }
      try {
        const result = await intent.execute();
        this.assertLive(intent.runtimeId, queue, generation, intent);
        const latestSuccess = this.latestWorkspaceSuccess.get(
          intent.workspaceId,
        );
        const ownsWorkspaceDefaults =
          latestSuccess === undefined || intentOrder > latestSuccess;
        if (ownsWorkspaceDefaults) {
          this.latestWorkspaceSuccess.set(intent.workspaceId, intentOrder);
        }
        intent.onConfirmed(result, { ownsWorkspaceDefaults, intentOrder });
        return result;
      } catch (error) {
        // An IPC rejection can occur after Pi has received a mutation. Do not
        // replay it or let later queued choices claim a state we cannot prove.
        if (
          !(error instanceof RuntimeConfigurationUncertainError) &&
          this.isLive(intent.runtimeId, queue, generation, intent)
        ) {
          queue.uncertain = true;
          intent.onUncertain(error);
          intent.onFailure(error);
        }
        throw error;
      } finally {
        queue.pending -= 1;
        if (
          queue.pending === 0 &&
          this.isLive(intent.runtimeId, queue, generation, intent)
        ) {
          intent.onPendingChange?.(false);
        }
      }
    });
    queue.tail = completion.then(
      () => undefined,
      () => undefined,
    );
    return completion;
  }

  /** Retiring a runtime rejects queued work and discards late completions. */
  retire(runtimeId: string): void {
    const queue = this.queues.get(runtimeId);
    if (queue === undefined) return;
    queue.generation += 1;
    queue.retired = true;
  }

  /** Retire every queue whose runtime is absent from the current session set. */
  retireMissing(liveRuntimeIds: ReadonlySet<string>): void {
    for (const runtimeId of this.queues.keys()) {
      if (!liveRuntimeIds.has(runtimeId)) this.retire(runtimeId);
    }
  }

  /** An authoritative snapshot permits new explicit choices after uncertainty. */
  reconcile(runtimeId: string): void {
    const queue = this.queues.get(runtimeId);
    if (queue !== undefined && !queue.retired) {
      queue.uncertain = false;
    }
  }

  private queueFor(runtimeId: string): RuntimeQueue {
    let queue = this.queues.get(runtimeId);
    if (queue === undefined) {
      queue = {
        generation: 0,
        pending: 0,
        retired: false,
        uncertain: false,
        tail: Promise.resolve(),
      };
      this.queues.set(runtimeId, queue);
    }
    return queue;
  }

  private assertLive(
    runtimeId: string,
    queue: RuntimeQueue,
    generation: number,
    intent: ConfigurationIntent<Result>,
  ): void {
    if (!this.isLive(runtimeId, queue, generation, intent)) {
      throw new RuntimeConfigurationRetiredError(runtimeId);
    }
  }

  private isLive(
    _runtimeId: string,
    queue: RuntimeQueue,
    generation: number,
    intent: ConfigurationIntent<Result>,
  ): boolean {
    return (
      !queue.retired &&
      queue.generation === generation &&
      intent.isRuntimeCurrent()
    );
  }
}
