export class RuntimeConfigurationRetiredError extends Error {
  constructor(runtimeId: string) {
    super(`Chat runtime is no longer attached: ${runtimeId}.`);
    this.name = "RuntimeConfigurationRetiredError";
  }
}

type RuntimeQueue = {
  generation: number;
  retired: boolean;
  tail: Promise<void>;
};

/**
 * The authoritative backend transaction boundary for set_model and
 * set_thinking_level. Renderer ordering is insufficient because two IPC calls
 * can otherwise mutate one Pi worker in transport order rather than intent
 * order.
 */
export class RuntimeConfigurationTransactionQueue {
  private readonly queues = new Map<string, RuntimeQueue>();

  run<T>(runtimeId: string, operation: () => Promise<T>): Promise<T> {
    const queue = this.queueFor(runtimeId);
    const generation = queue.generation;
    const completion = queue.tail.then(async () => {
      this.assertLive(runtimeId, queue, generation);
      const result = await operation();
      this.assertLive(runtimeId, queue, generation);
      return result;
    });
    queue.tail = completion.then(
      () => undefined,
      () => undefined,
    );
    return completion;
  }

  retire(runtimeId: string): void {
    const queue = this.queues.get(runtimeId);
    if (queue === undefined) return;
    queue.generation += 1;
    queue.retired = true;
  }

  private queueFor(runtimeId: string): RuntimeQueue {
    let queue = this.queues.get(runtimeId);
    if (queue === undefined) {
      queue = { generation: 0, retired: false, tail: Promise.resolve() };
      this.queues.set(runtimeId, queue);
    }
    return queue;
  }

  private assertLive(
    runtimeId: string,
    queue: RuntimeQueue,
    generation: number,
  ): void {
    if (queue.retired || queue.generation !== generation) {
      throw new RuntimeConfigurationRetiredError(runtimeId);
    }
  }
}
