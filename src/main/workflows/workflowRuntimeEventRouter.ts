import type {
  WorkflowRuntimeEvent,
  WorkflowRuntimeEventOwner,
} from "./workflowScheduler.js";

export interface WorkflowRuntimeEventSink {
  handleRuntimeEvent(event: WorkflowRuntimeEvent): Promise<void>;
}

/**
 * The production adapter event boundary shared by Electron routing and
 * provider-free integration tests. Both scheduler forms receive the same
 * event concurrently; neither sink is allowed to delay the other.
 */
export function forwardWorkflowRuntimeEvent(
  event: WorkflowRuntimeEvent,
  options: {
    legacy?: WorkflowRuntimeEventSink | undefined;
    canonical?: WorkflowRuntimeEventSink | undefined;
    owner?: WorkflowRuntimeEventOwner | undefined;
  },
): Promise<void> {
  const routed =
    options.owner === undefined
      ? event
      : { ...event, workflowOwner: options.owner };
  return Promise.all(
    [options.legacy, options.canonical]
      .filter((sink): sink is WorkflowRuntimeEventSink => sink !== undefined)
      .map((sink) => sink.handleRuntimeEvent(routed)),
  ).then(() => undefined);
}
