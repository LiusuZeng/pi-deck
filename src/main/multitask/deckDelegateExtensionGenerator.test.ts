import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";
import { afterEach, describe, expect, it } from "vitest";
import {
  DECK_DELEGATE_CAPABILITY_ENV,
  DECK_DELEGATE_ENDPOINT_ENV,
  DECK_DELEGATE_EXTENSION_SOURCE,
  DECK_DELEGATE_LEGACY_TOOL_ENV,
  DECK_DELEGATE_PROTOCOL_VERSION,
  writeDeckDelegateAcceptanceHarness,
  writeDeckDelegateExtension,
} from "./deckDelegateExtensionGenerator.js";

const directories: string[] = [];
afterEach(async () => {
  await Promise.all(
    directories
      .splice(0)
      .map((dir) => fs.rm(dir, { recursive: true, force: true })),
  );
});

type HarnessHandler = (event: any, context?: any) => any;

function createHarnessPi() {
  const handlers = new Map<string, HarnessHandler>();
  const tools: Array<{ name: string }> = [];
  const messages: Array<Record<string, unknown>> = [];
  return {
    handlers,
    tools,
    messages,
    on(event: string, handler: HarnessHandler) {
      handlers.set(event, handler);
      return () => handlers.delete(event);
    },
    registerTool(tool: { name: string }) {
      tools.push(tool);
    },
    getAllTools() {
      return tools;
    },
    sendMessage(message: Record<string, unknown>) {
      messages.push(message);
    },
  };
}

async function loadGeneratedHarness(
  directory: string,
  environment: Record<string, string | undefined>,
): Promise<(pi: ReturnType<typeof createHarnessPi>) => void> {
  const delegate = path.join(directory, "delegate.ts");
  const harness = path.join(directory, "harness.ts");
  const bundle = path.join(directory, `harness-${Math.random()}.mjs`);
  await fs.mkdir(path.join(directory, "node_modules", "typebox"), {
    recursive: true,
  });
  await Promise.all([
    fs.writeFile(
      delegate,
      "export function createDeckDelegateTool() { return { execute: async () => ({ content: [] }) }; }\n",
    ),
    fs.writeFile(
      path.join(directory, "node_modules", "typebox", "package.json"),
      JSON.stringify({
        name: "typebox",
        type: "module",
        exports: "./index.js",
      }),
    ),
    fs.writeFile(
      path.join(directory, "node_modules", "typebox", "index.js"),
      "export const Type = { Object: (properties) => ({ type: 'object', properties }) };\n",
    ),
  ]);
  await writeDeckDelegateAcceptanceHarness(harness, delegate);
  await build({
    bundle: true,
    format: "esm",
    outfile: bundle,
    platform: "node",
    entryPoints: [harness],
  });

  const keys = Object.keys(environment);
  const previous = new Map(keys.map((key) => [key, process.env[key]]));
  for (const key of keys) {
    const value = environment[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  try {
    const loaded = (await import(pathToFileURL(bundle).href)).default;
    return loaded as (pi: ReturnType<typeof createHarnessPi>) => void;
  } finally {
    for (const key of keys) {
      const value = previous.get(key);
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

async function waitFor(
  condition: () => boolean | Promise<boolean>,
  message: string,
): Promise<void> {
  const deadline = performance.now() + 2_000;
  while (!(await condition())) {
    if (performance.now() >= deadline) throw new Error(message);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

describe("Deck delegate extension source generator", () => {
  it("writes a self-contained Pi extension with an opt-in compatibility tool", async () => {
    const directory = await fs.mkdtemp(
      path.join(os.tmpdir(), "pi-deck-extension-"),
    );
    directories.push(directory);
    const output = path.join(directory, "generated", "deck-delegate.ts");

    await writeDeckDelegateExtension(output);

    expect(await fs.readFile(output, "utf8")).toBe(
      DECK_DELEGATE_EXTENSION_SOURCE,
    );
    expect(DECK_DELEGATE_EXTENSION_SOURCE).toContain(
      'from "@earendil-works/pi-coding-agent"',
    );
    expect(DECK_DELEGATE_EXTENSION_SOURCE).toContain('from "typebox"');
    expect(DECK_DELEGATE_EXTENSION_SOURCE).toContain('name: "deck_delegate"');
    expect(DECK_DELEGATE_LEGACY_TOOL_ENV).toBe(
      "PI_DECK_ENABLE_LEGACY_DELEGATE_BRIDGE",
    );
    expect(DECK_DELEGATE_EXTENSION_SOURCE).toContain(
      'process.env[DECK_DELEGATE_LEGACY_TOOL_ENV] === "1"',
    );
    expect(DECK_DELEGATE_EXTENSION_SOURCE).toContain(
      "pi.registerTool(createDeckDelegateTool(pi))",
    );
    expect(DECK_DELEGATE_EXTENSION_SOURCE).not.toMatch(
      /from ["'][^"']*pi-deck/,
    );
  });

  it("writes an opt-in harness that calls the generated tool without fake RPC", async () => {
    const directory = await fs.mkdtemp(
      path.join(os.tmpdir(), "pi-deck-extension-"),
    );
    directories.push(directory);
    const delegate = path.join(directory, "deck-delegate.ts");
    const harness = path.join(directory, "deck-delegate-harness.ts");

    await writeDeckDelegateAcceptanceHarness(harness, delegate);

    const source = await fs.readFile(harness, "utf8");
    expect(source).toContain(`from ${JSON.stringify(delegate)}`);
    expect(source).toContain("createDeckDelegateTool(pi).execute");
    expect(source).toContain("PI_DECK_E2E_INVOKE_DECK_DELEGATE");
    expect(source).toContain("PI_DECK_E2E_ASSERT_DECK_DELEGATE_ABSENT");
    expect(source).toContain("PI_DECK_E2E_ACTIVE_PARENT_TOOL");
    expect(source).toContain("PI_DECK_E2E_ACTIVE_PARENT_FIXTURE");
    expect(source).toContain("if (activeParentFixture)");
    expect(source).toContain("deck_e2e_parent_active_barrier");
    expect(source).toContain("pi.registerTool(parentActiveTool)");
    expect(source).toContain('pi.on("agent_start"');
    expect(source).toContain('pi.on("before_provider_request"');
    expect(source).toContain('.execute("pi-deck-e2e-active-parent"');
    expect(source).toContain("if (barrier) await barrier");
    expect(source).not.toContain("await parentActiveTool.execute");
    expect(source).toContain("ctx.signal");
    expect(source).toContain("PI_DECK_E2E_PARENT_ACTIVE_RELEASE_FILE");
    expect(source).toContain("Math.min(requestedParentActiveLimit, 45000)");
    expect(source).toContain("finally");
    expect(source).not.toContain("deck-e2e-parent-active-sleep");
    expect(source).not.toContain('action: "handled"');
    expect(source).toContain("pi.getAllTools()");
    expect(source).toContain("PI_DECK_E2E_DECK_DELEGATE_NOT_REGISTERED");
  });

  it("executes the generated active-parent fixture only when explicitly enabled", async () => {
    const directory = await fs.mkdtemp(
      path.join(os.tmpdir(), "pi-deck-generated-harness-"),
    );
    directories.push(directory);
    const marker = path.join(directory, "marker.log");
    const release = path.join(directory, "release");

    const inactive = await loadGeneratedHarness(
      path.join(directory, "inactive"),
      {
        PI_DECK_E2E_ACTIVE_PARENT_FIXTURE: undefined,
        PI_DECK_E2E_PARENT_ACTIVE_MARKER_FILE: marker,
        PI_DECK_E2E_PARENT_ACTIVE_RELEASE_FILE: release,
        PI_DECK_E2E_PARENT_ACTIVE_DELAY_MS: "20",
      },
    );
    const inactivePi = createHarnessPi();
    inactive(inactivePi);
    expect(inactivePi.tools).toEqual([]);
    expect([...inactivePi.handlers.keys()]).toEqual(["before_agent_start"]);
    await inactivePi.handlers.get("before_agent_start")?.({
      prompt: "PI_DECK_E2E_ASSERT_DECK_DELEGATE_ABSENT",
    });
    expect(inactivePi.messages).toContainEqual(
      expect.objectContaining({ content: "PI_DECK_E2E_DECK_DELEGATE_ABSENT" }),
    );

    const active = await loadGeneratedHarness(path.join(directory, "active"), {
      PI_DECK_E2E_ACTIVE_PARENT_FIXTURE: "1",
      PI_DECK_E2E_PARENT_ACTIVE_MARKER_FILE: marker,
      PI_DECK_E2E_PARENT_ACTIVE_RELEASE_FILE: release,
      // Release is coordinated, not raced against a 20 ms filesystem deadline.
      PI_DECK_E2E_PARENT_ACTIVE_DELAY_MS: "45000",
    });
    const activePi = createHarnessPi();
    active(activePi);
    expect(activePi.tools).toEqual([]);
    expect([...activePi.handlers.keys()]).toEqual([
      "input",
      "agent_start",
      "before_provider_request",
      "before_agent_start",
    ]);

    const input = activePi.handlers.get("input")!;
    const agentStart = activePi.handlers.get("agent_start")!;
    const beforeProvider = activePi.handlers.get("before_provider_request")!;
    expect(input({ text: "ordinary prompt" })).toEqual({ action: "continue" });
    expect(activePi.tools).toEqual([]);
    expect(
      agentStart({}, { signal: new AbortController().signal }),
    ).toBeUndefined();
    await beforeProvider({});

    expect(input({ text: "PI_DECK_E2E_ACTIVE_PARENT_TOOL" })).toEqual({
      action: "continue",
    });
    expect(activePi.tools.map((tool) => tool.name)).toEqual([
      "deck_e2e_parent_active_barrier",
    ]);
    const controller = new AbortController();
    // Calling this synchronously models Pi publishing the actual agent_start
    // after its handlers return; this fixture must not await the barrier here.
    expect(agentStart({}, { signal: controller.signal })).toBeUndefined();
    const provider = beforeProvider({});
    let providerFinished = false;
    void Promise.resolve(provider).then(() => {
      providerFinished = true;
    });
    try {
      await waitFor(
        () =>
          fs
            .readFile(marker, "utf8")
            .then((contents) => contents.includes("tool-started"))
            .catch(() => false),
        "generated barrier did not start",
      );
      expect(providerFinished).toBe(false);
      await fs.writeFile(release, "release\n");
      await provider;
      expect(providerFinished).toBe(true);
      expect((await fs.readFile(marker, "utf8")).trim().split("\n")).toEqual([
        "tool-started",
        "tool-released",
      ]);
    } finally {
      controller.abort();
      await provider;
    }

    const bounded = await loadGeneratedHarness(
      path.join(directory, "bounded"),
      {
        PI_DECK_E2E_ACTIVE_PARENT_FIXTURE: "1",
        PI_DECK_E2E_PARENT_ACTIVE_MARKER_FILE: path.join(
          directory,
          "bounded.log",
        ),
        PI_DECK_E2E_PARENT_ACTIVE_RELEASE_FILE: path.join(
          directory,
          "never-release",
        ),
        PI_DECK_E2E_PARENT_ACTIVE_DELAY_MS: "90000",
      },
    );
    const boundedPi = createHarnessPi();
    bounded(boundedPi);
    const originalNow = Date.now;
    const originalSetInterval = globalThis.setInterval;
    const originalClearInterval = globalThis.clearInterval;
    let now = 0;
    let poll: (() => void) | undefined;
    let timerCleared = false;
    const boundedController = new AbortController();
    let providerWait: Promise<void> | undefined;
    Date.now = () => now;
    globalThis.setInterval = ((callback: () => void) => {
      poll = callback;
      return 1 as unknown as ReturnType<typeof setInterval>;
    }) as typeof setInterval;
    globalThis.clearInterval = (() => {
      timerCleared = true;
    }) as typeof clearInterval;
    try {
      const boundedInput = boundedPi.handlers.get("input")!;
      boundedInput({ text: "PI_DECK_E2E_ACTIVE_PARENT_TOOL" });
      boundedPi.handlers.get("agent_start")!(
        {},
        { signal: boundedController.signal },
      );
      providerWait = boundedPi.handlers.get("before_provider_request")!({});
      await waitFor(
        () => poll !== undefined,
        "bounded barrier did not install its timer",
      );
      expect(poll).toBeTypeOf("function");
      now = 45_000;
      poll!();
      await expect(providerWait).resolves.toBeUndefined();
      expect(timerCleared).toBe(true);
    } finally {
      boundedController.abort();
      await providerWait;
      Date.now = originalNow;
      globalThis.setInterval = originalSetInterval;
      globalThis.clearInterval = originalClearInterval;
    }

    const brokenMarkers = await loadGeneratedHarness(
      path.join(directory, "broken"),
      {
        PI_DECK_E2E_ACTIVE_PARENT_FIXTURE: "1",
        PI_DECK_E2E_PARENT_ACTIVE_MARKER_FILE: path.join(
          directory,
          "missing",
          "marker.log",
        ),
        PI_DECK_E2E_PARENT_ACTIVE_RELEASE_FILE: path.join(
          directory,
          "missing-release",
        ),
        PI_DECK_E2E_PARENT_ACTIVE_DELAY_MS: "45000",
      },
    );
    const brokenPi = createHarnessPi();
    brokenMarkers(brokenPi);
    let abortListener: (() => void) | undefined;
    let removedAbortListener = false;
    const signal = {
      aborted: false,
      addEventListener(_event: string, listener: () => void) {
        abortListener = listener;
      },
      removeEventListener(_event: string, listener: () => void) {
        removedAbortListener = listener === abortListener;
      },
    } as unknown as AbortSignal;
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on("unhandledRejection", onUnhandled);
    try {
      brokenPi.handlers.get("input")!({
        text: "PI_DECK_E2E_ACTIVE_PARENT_TOOL",
      });
      brokenPi.handlers.get("agent_start")!({}, { signal });
      const abortedProvider = brokenPi.handlers.get("before_provider_request")!(
        {},
      );
      await waitFor(
        () => abortListener !== undefined,
        "abort listener was not installed",
      );
      expect(removedAbortListener).toBe(false);
      (signal as { aborted: boolean }).aborted = true;
      abortListener!();
      await expect(abortedProvider).resolves.toBeUndefined();
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(removedAbortListener).toBe(true);
      expect(unhandled).toEqual([]);
    } finally {
      (signal as { aborted: boolean }).aborted = true;
      abortListener?.();
      process.off("unhandledRejection", onUnhandled);
    }
  });

  it("documents and enforces the versioned, capability-gated JSONL contract", () => {
    expect(DECK_DELEGATE_PROTOCOL_VERSION).toBe(1);
    expect(DECK_DELEGATE_ENDPOINT_ENV).toBe("DECK_DELEGATE_ENDPOINT");
    expect(DECK_DELEGATE_CAPABILITY_ENV).toBe("DECK_DELEGATE_CAPABILITY");
    expect(DECK_DELEGATE_EXTENSION_SOURCE).toContain('type: "delegate"');
    expect(DECK_DELEGATE_EXTENSION_SOURCE).toContain('type: "lifecycle"');
    expect(DECK_DELEGATE_EXTENSION_SOURCE).toContain('type: "result"');
    expect(DECK_DELEGATE_EXTENSION_SOURCE).toContain("MAX_LINE_BYTES");
    expect(DECK_DELEGATE_EXTENSION_SOURCE).toContain(
      'signal.addEventListener("abort"',
    );
    expect(DECK_DELEGATE_EXTENSION_SOURCE).toContain("socket.destroy()");
    expect(DECK_DELEGATE_EXTENSION_SOURCE).toContain(
      'JSON.stringify(value) + "\\n"',
    );
    expect(DECK_DELEGATE_EXTENSION_SOURCE).not.toContain(
      'JSON.stringify(value) + "\\\\n"',
    );
  });

  it("queries capability-bound mode before every agent start and injects only parallel defaults", () => {
    expect(DECK_DELEGATE_EXTENSION_SOURCE).toContain(
      'pi.on("before_agent_start"',
    );
    expect(DECK_DELEGATE_EXTENSION_SOURCE).toContain('type: "mode-query"');
    expect(DECK_DELEGATE_EXTENSION_SOURCE).toContain('type: "mode-state"');
    expect(DECK_DELEGATE_EXTENSION_SOURCE).toContain(
      'registerCommand("deck-task-prompt"',
    );
    expect(DECK_DELEGATE_EXTENSION_SOURCE).toContain(
      'appendEntry("deck_task_prompt"',
    );
    expect(DECK_DELEGATE_EXTENSION_SOURCE).not.toContain(
      "deck-e2e-parent-active-sleep",
    );
    expect(DECK_DELEGATE_EXTENSION_SOURCE).not.toContain(
      "PI_DECK_E2E_PARENT_ACTIVE_MARKER_FILE",
    );
    expect(DECK_DELEGATE_EXTENSION_SOURCE).toContain(
      "queryMode(config.endpoint, config.capability)",
    );
    expect(DECK_DELEGATE_EXTENSION_SOURCE).toContain(
      "manages Parallel mode task-session planning and routing outside this parent turn",
    );
    expect(DECK_DELEGATE_EXTENSION_SOURCE).toContain(
      "Do not call deck_delegate for ordinary user prompts",
    );
    expect(DECK_DELEGATE_EXTENSION_SOURCE).toContain(
      "Parallel mode is off. Do not call deck_delegate",
    );
    expect(DECK_DELEGATE_EXTENSION_SOURCE).not.toContain(
      "assistant-text parsing",
    );
  });

  it("proactively relays child input-needed and results through Pi", () => {
    expect(DECK_DELEGATE_EXTENSION_SOURCE).toContain("pi.sendMessage");
    expect(DECK_DELEGATE_EXTENSION_SOURCE).toContain(
      'event.status === "waiting-input"',
    );
    expect(DECK_DELEGATE_EXTENSION_SOURCE).toContain("relay(pi, message)");
    expect(DECK_DELEGATE_EXTENSION_SOURCE).toContain('"provide_input"');
    expect(DECK_DELEGATE_EXTENSION_SOURCE).toContain("taskNumber");
  });
});
