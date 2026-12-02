export class RuntimeConfigurationRetiredError extends Error {
  constructor(runtimeId: string) {
    super(`Chat runtime is no longer attached: ${runtimeId}.`);
    this.name = "RuntimeConfigurationRetiredError";
  }
}

export class RuntimeConfigurationUncertainError extends Error {
  constructor(runtimeId: string) {
    super(
      `The last configuration change for ${runtimeId} was not confirmed. Attach a fresh Pi runtime before trying again.`,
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

export type WorkspaceConfigurationIntent = {
  workspaceId: string;
  intentOrder: number;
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

  /**
   * Reserve the default-promotion order when first-send dispatches a real
   * draft runtime. Unmaterialized draft edits deliberately do not use this
   * seam: they are local snapshots until startup has confirmed them.
   */
  beginWorkspaceMaterialization(
    workspaceId: string,
  ): WorkspaceConfigurationIntent {
    return this.reserveWorkspaceIntent(workspaceId);
  }

  /**
   * Records a successfully confirmed attached choice or materialization.
   * Failed intents deliberately do not advance this watermark, preserving the
   * last known-good defaults.
   */
  confirmWorkspaceDefaults(intent: WorkspaceConfigurationIntent): boolean {
    const latestSuccess = this.latestWorkspaceSuccess.get(intent.workspaceId);
    if (latestSuccess !== undefined && intent.intentOrder <= latestSuccess) {
      return false;
    }
    this.latestWorkspaceSuccess.set(intent.workspaceId, intent.intentOrder);
    return true;
  }

  submit(intent: ConfigurationIntent<Result>): Promise<Result> {
    const queue = this.queueFor(intent.runtimeId);
    const workspaceIntent = this.reserveWorkspaceIntent(intent.workspaceId);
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
      // Every queued exit, including checks made before execute(), must settle
      // pending accounting. Otherwise a rejected predecessor can leave a
      // successor permanently busy when it reaches the uncertainty/live guard.
      try {
        this.assertLive(intent.runtimeId, queue, generation, intent);
        if (queue.uncertain) {
          throw new RuntimeConfigurationUncertainError(intent.runtimeId);
        }
        const result = await intent.execute();
        this.assertLive(intent.runtimeId, queue, generation, intent);
        const ownsWorkspaceDefaults =
          this.confirmWorkspaceDefaults(workspaceIntent);
        intent.onConfirmed(result, {
          ownsWorkspaceDefaults,
          intentOrder: workspaceIntent.intentOrder,
        });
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
        if (queue.pending === 0) {
          // Consumers must independently ignore a retired UI, but they still
          // need the terminal pending notification for accounting cleanup.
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

  private reserveWorkspaceIntent(
    workspaceId: string,
  ): WorkspaceConfigurationIntent {
    return { workspaceId, intentOrder: ++this.nextIntentOrder };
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
