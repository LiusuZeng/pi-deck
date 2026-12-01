import { createHash } from "node:crypto";
import { appendFile, readFile, realpath } from "node:fs/promises";
import { basename, dirname, isAbsolute, relative, resolve } from "node:path";
import type {
  ExtensionAPI,
  ExtensionContext,
  InputEvent,
} from "@earendil-works/pi-coding-agent";

type Phase = "capacity" | "retry" | "waiting-parent" | "restart";
type Control = {
  runId: string;
  phase: Phase;
  holdStart: boolean;
  seedText: string;
  marker: string;
  releaseFile: string;
};
type Ports = {
  env: NodeJS.ProcessEnv;
  argv: readonly string[];
  pid: number;
  now: () => number;
  sleep: (ms: number) => Promise<void>;
  processExit: (code: number) => void;
};

const MAX_HOLD_MS = 15_000;
const nativePorts: Ports = {
  env: process.env,
  argv: process.argv,
  pid: process.pid,
  now: Date.now,
  sleep: (ms) => new Promise((resolveSleep) => setTimeout(resolveSleep, ms)),
  processExit: (code) => process.exit(code),
};

function sha256(text: string) {
  return createHash("sha256").update(text).digest("hex");
}
function bytes(text: string) {
  return Buffer.byteLength(text, "utf8");
}
function fail(message: string): never {
  throw new Error(`Acceptance probe: ${message}`);
}
function inside(root: string, target: string) {
  const part = relative(root, target);
  return part === "" || (!part.startsWith("..") && !isAbsolute(part));
}

async function ownedPath(
  root: string,
  value: unknown,
  label: string,
  existing = false,
) {
  if (typeof value !== "string" || !isAbsolute(value))
    fail(`${label} must be an absolute path`);
  try {
    const actual = await realpath(value);
    if (!inside(root, actual)) fail(`${label} is outside PD_ACCEPT_ROOT`);
    return value;
  } catch (error: any) {
    if (existing || error?.code !== "ENOENT") throw error;
    const parent = await realpath(dirname(value));
    if (
      !inside(root, parent) ||
      !inside(root, resolve(parent, basename(value)))
    )
      fail(`${label} parent is outside PD_ACCEPT_ROOT`);
    return value;
  }
}

async function loadControl(ports: Ports) {
  const rootValue = ports.env.PD_ACCEPT_ROOT;
  if (!rootValue || !isAbsolute(rootValue))
    fail("PD_ACCEPT_ROOT must be an absolute path");
  const root = await realpath(rootValue);
  const controlFile = await ownedPath(
    root,
    ports.env.PD_ACCEPT_CONTROL,
    "PD_ACCEPT_CONTROL",
    true,
  );
  const auditFile = await ownedPath(
    root,
    ports.env.PD_ACCEPT_AUDIT,
    "PD_ACCEPT_AUDIT",
  );
  let value: unknown;
  try {
    value = JSON.parse(await readFile(controlFile, "utf8"));
  } catch {
    fail("control is not valid JSON");
  }
  if (!value || typeof value !== "object") fail("control must be an object");
  const control = value as Partial<Control>;
  if (
    typeof control.runId !== "string" ||
    !control.runId ||
    (control.phase !== "capacity" &&
      control.phase !== "retry" &&
      control.phase !== "waiting-parent" &&
      control.phase !== "restart") ||
    typeof control.holdStart !== "boolean" ||
    typeof control.seedText !== "string" ||
    typeof control.marker !== "string" ||
    !control.marker
  )
    fail("control has invalid fields");
  await ownedPath(root, control.releaseFile, "releaseFile");
  return { control: control as Control, auditFile };
}

function privatePrompt(text: string) {
  const contextPrefix = "Parent context:\n";
  const originalDivider = "\n\nOriginal request:\n";
  const taskDivider = "\n\nAssigned task:\n";
  if (!text.startsWith(contextPrefix)) return;
  const originalAt = text.indexOf(originalDivider, contextPrefix.length);
  if (originalAt < 0) return;
  const taskAt = text.indexOf(taskDivider, originalAt + originalDivider.length);
  if (taskAt < 0) return;
  return {
    contextSummary: text.slice(contextPrefix.length, originalAt),
    originalRequest: text.slice(originalAt + originalDivider.length, taskAt),
  };
}

export function createNativeParallelProbe(
  pi: Pick<ExtensionAPI, "on" | "getThinkingLevel">,
  ports: Ports = nativePorts,
) {
  let waitingParentArmed = false;
  let waitingParentBarrier: Promise<void> | undefined;

  pi.on("input", async (event: InputEvent, ctx: ExtensionContext) => {
    if (!ports.argv.includes("--no-session"))
      return { action: "continue" as const };
    const parsed = privatePrompt(event.text);
    if (!parsed) return { action: "continue" as const };
    const { control, auditFile } = await loadControl(ports);
    if (!parsed.originalRequest.includes(control.marker))
      return { action: "continue" as const };
    const record = (eventNames: string[]) =>
      appendFile(
        auditFile,
        `${JSON.stringify({
          runId: control.runId,
          phase: control.phase,
          pid: ports.pid,
          atMs: ports.now(),
          promptSha256: sha256(event.text),
          originalRequestSha256: sha256(parsed.originalRequest),
          contextSummarySha256: sha256(parsed.contextSummary),
          contextSummaryBytes: bytes(parsed.contextSummary),
          containsFullParentSeed: parsed.contextSummary.includes(
            control.seedText,
          ),
          containsParentSeedPrefix: parsed.contextSummary.includes(
            control.seedText.slice(0, 128),
          ),
          seedBytes: bytes(control.seedText),
          modelProvider: ctx.model?.provider ?? null,
          modelId: ctx.model?.id ?? null,
          thinkingLevel: pi.getThinkingLevel(),
          eventNames,
        })}\n`,
      );
    await record(["input"]);
    if (control.holdStart) {
      await record(["input", "held"]);
      const started = ports.now();
      while (true) {
        try {
          await readFile(control.releaseFile);
          await record(["input", "released"]);
          break;
        } catch (error: any) {
          if (error?.code !== "ENOENT") throw error;
          if (ports.now() - started >= MAX_HOLD_MS) {
            await record(["input", "timeout"]);
            fail("owned release file was not created before timeout");
          }
          await ports.sleep(50);
        }
      }
    }
    if (control.phase === "retry") {
      await record(["input", "retry_exit"]);
      ports.processExit(42);
      return { action: "continue" as const };
    }
    if (control.phase === "waiting-parent") {
      await record(["input", "waiting_parent_request"]);
      waitingParentArmed = true;
      return { action: "continue" as const };
    }
    return { action: "continue" as const };
  });

  pi.on("agent_start", (_event, ctx) => {
    if (!waitingParentArmed) return;
    waitingParentArmed = false;
    const signal = ctx.signal;
    let confirmation: Promise<boolean>;
    try {
      confirmation = Promise.resolve(
        ctx.ui.confirm(
          "Release acceptance private worker",
          "Awaiting primary acceptance cleanup.",
          { signal },
        ),
      );
    } catch (error) {
      confirmation = Promise.reject(error);
    }
    const barrier = new Promise<void>((resolveBarrier, rejectBarrier) => {
      let settled = false;
      let onAbort = () => {};
      const cleanup = () => signal?.removeEventListener("abort", onAbort);
      const release = () => {
        if (settled) return;
        settled = true;
        cleanup();
        resolveBarrier();
      };
      const fail = (error: unknown) => {
        if (settled) return;
        settled = true;
        cleanup();
        rejectBarrier(error);
      };
      onAbort = () => release();
      if (signal?.aborted) release();
      else signal?.addEventListener("abort", onAbort, { once: true });
      confirmation.then(
        () => release(),
        (error) => {
          if (
            signal?.aborted ||
            (error instanceof Error && error.name === "AbortError")
          )
            release();
          else fail(error);
        },
      );
    });
    waitingParentBarrier = barrier;
    // before_provider_request observes the same promise; this branch only
    // marks a detached rejection as handled until that hook consumes it.
    void barrier.catch(() => undefined);
  });

  pi.on("before_provider_request", async () => {
    const barrier = waitingParentBarrier;
    waitingParentBarrier = undefined;
    if (barrier) await barrier;
  });
}

export default function nativeParallelProbe(pi: ExtensionAPI) {
  createNativeParallelProbe(pi);
}
