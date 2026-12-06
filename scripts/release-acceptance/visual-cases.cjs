const VISUAL_CASES = Object.freeze(
  [
    [
      "session-lifecycle.e2e.ts",
      "held ordinary prompt acknowledgement keeps recovery quarantined through reload",
    ],
    [
      "workflow-builder-ui.e2e.ts",
      "step picker stays within the viewport and keeps every role reachable",
    ],
    [
      "workflow-builder-ui.e2e.ts",
      "timed workflow status never overlaps Save or Cancel at supported widths",
    ],
    [
      "workflow-builder-ui.e2e.ts",
      "workflow builder remains interactive after renaming workflow and step",
    ],
    [
      "workflow-model-menu.e2e.ts",
      "workflow inspector model menus escape clipping and retain pointer and keyboard interactions",
    ],
    [
      "pi-deck.e2e.ts",
      "portalled model menus remain visible and selectable at supported viewport widths",
    ],
    [
      "pi-deck.e2e.ts",
      "bootstrap creates no saved session and the first draft send creates one",
    ],
    [
      "pi-deck.e2e.ts",
      "New Session draft shows and commits inline workspace ownership",
    ],
    [
      "pi-deck.e2e.ts",
      "Unified Work routes launch, scopes, origins, ownership, and runtimes",
    ],
    [
      "pi-deck.e2e.ts",
      "Unified Work search composes with scope and status while retaining keyboard Back state",
      2,
    ],
    [
      "saved-answers.e2e.ts",
      "a completed answer can be saved and reopened after app restart",
      3,
    ],
    [
      "pi-deck.e2e.ts",
      "Unified Work opens a saved sidebar row across workspaces through canonical resume",
    ],
    [
      "session-lifecycle.e2e.ts",
      "missed agent_end is repaired into visible Completed Work",
    ],
    [
      "session-lifecycle.e2e.ts",
      "prompt IPC rejection becomes Failed Work with retry controls",
    ],
    [
      "agent-workflows.e2e.ts",
      "Stop then Retry resumes a cancelled worker and completes its replacement",
    ],
    [
      "agent-workflows.e2e.ts",
      "a successful managed fan-out retry completes its orchestrator and run",
    ],
    [
      "agent-workflows.e2e.ts",
      "a non-empty unsupported workflow store leaves the shell usable and remains unchanged",
    ],
    [
      "workflow-builder-ui.e2e.ts",
      "double Save defers only a real create IPC response and keeps the persisted workflow route",
    ],
    [
      "workflow-builder-ui.e2e.ts",
      "workflow confirmations are native, modal, and visible at supported geometry",
    ],
    [
      "pi-deck.e2e.ts",
      "workspace management UI keeps Pi JSONL membership reversible and deletion explicit",
    ],
    [
      "agent-workflows.e2e.ts",
      "real context bridge presents generic start failures as unknown with Inspect runs",
    ],
  ].map(([file, title, launches = 1]) =>
    Object.freeze({ file, title, launches }),
  ),
);

if (VISUAL_CASES.reduce((total, item) => total + item.launches, 0) !== 24)
  throw new Error("VISUAL_LAUNCH_COUNT_INVALID");

const TEST_FILES = Object.freeze([
  ...new Set(VISUAL_CASES.map(({ file }) => file)),
]);

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function visualGrep() {
  return new RegExp(
    VISUAL_CASES.map(({ title }) => escapeRegExp(title)).join("|"),
  );
}

module.exports = { VISUAL_CASES, TEST_FILES, visualGrep };
