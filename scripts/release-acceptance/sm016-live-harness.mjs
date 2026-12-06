#!/usr/bin/env node
/** Maintained authenticated SM-016 flow, run only through cli.mjs. */
import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  assistantMarkerEvidence,
  inspectPersistedSession,
} from "./sm016-persisted-jsonl.mjs";
import {
  configureArchiveFixture,
  validateUnarmedArchiveFixture,
} from "./sm016-archive-fixture.mjs";
import { runWithFlow, validateSetupProof } from "./parallel-runtime.mjs";
import * as identity from "./sm016-process-identity.mjs";
import * as profileAdmission from "./profile-admission.mjs";

const FLOW_TIMEOUT_MS = 240_000;
const DURABLE_STATUS_TIMEOUT_MS = 15_000;
const POLL_MS = 250;
const here = path.dirname(fileURLToPath(import.meta.url));
const sha256 = (value) => createHash("sha256").update(value).digest("hex");

export function makeFlow({
  archiveSetup = configureArchiveFixture,
  evidenceStage = collectAcknowledgementEvidence,
} = {}) {
  const parentMarker = `SM016_PARENT_${randomUUID()}`;
  const steerMarker = `SM016_STEER_${randomUUID()}`;
  const followUpMarker = `SM016_FOLLOW_UP_${randomUUID()}`;
  const steerAck = `SM016_STEER_ACK_${randomUUID()}`;
  const followUpAck = `SM016_FOLLOW_UP_ACK_${randomUUID()}`;
  const parentText = `${parentMarker}: Use the bash tool now to run exactly this harmless command in the current project: sleep 35; printf '%s\\n' '${parentMarker}' > sm016-parent-marker.txt. Do not answer before that command completes. After it completes, acknowledge this parent marker.`;
  const steerText = `${steerMarker}: after the active bash command ends, acknowledge ${steerAck}.`;
  const followUpText = `${followUpMarker}: after the active bash command ends, acknowledge ${followUpAck}.`;
  let sourceProfileHashes;
  let runProfileHashes;
  let workingProfile;
  let moduleHashes;
  let archiveFixture;
  let proof;
  return {
    configure({ context, launchEnv, evidence, privateRoot }) {
      if (!context.setupProof || !context.setupProofPath)
        throw new Error("SM016_SETUP_PROOF_CONTEXT_REQUIRED");
      proof = { path: context.setupProofPath };
      launchEnv.PI_DECK_SM016_ALLOWED_TEXTS = JSON.stringify([
        parentText,
        steerText,
        followUpText,
      ]);
      workingProfile = path.join(privateRoot, "agent");
      // admitProfile writes with O_EXCL and deliberately requires its
      // run-owned target directory to exist.
      mkdirSync(workingProfile, { mode: 0o700 });
      const admitted = profileAdmission.admitProfile(
        context.agentDir,
        workingProfile,
      );
      sourceProfileHashes = admitted.sourceHashes;
      runProfileHashes = admitted.runHashes;
      launchEnv.PI_CODING_AGENT_DIR = workingProfile;
      archiveFixture = archiveSetup({
        launchEnv,
        evidence,
        privateRoot,
      });
      moduleHashes = maintainedModuleHashes();
      return { archiveFixture, admitted };
    },
    async postflight(context) {
      validateSetupProof(context);
      if (
        JSON.stringify(profileAdmission.profileHashes(context.agentDir)) !==
        JSON.stringify(sourceProfileHashes)
      )
        throw new Error("SM016_SOURCE_PROFILE_MUTATED");
      if (
        JSON.stringify(profileAdmission.profileHashes(workingProfile)) !==
        JSON.stringify(runProfileHashes)
      )
        throw new Error("SM016_RUN_PROFILE_MUTATED");
      if (
        JSON.stringify(maintainedModuleHashes()) !==
        JSON.stringify(moduleHashes)
      )
        throw new Error("SM016_MODULE_MUTATED");
      validateUnarmedArchiveFixture(archiveFixture);
    },
    async run({
      page,
      context,
      evidence,
      summary,
      startedAt,
      capture,
      stage,
      mainResponseGateInstalled,
    }) {
      summary.sm = "SM-016";
      summary.setupProof = { sha256: sha256(readFileSync(proof.path)) };
      summary.archiveResponseGate = {
        installed: mainResponseGateInstalled,
        control: { sha256: archiveFixture.controlSha256, armed: false },
        audit: { sha256: archiveFixture.auditSha256 },
      };
      summary.profile = {
        ...summary.profile,
        sourceHashes: sourceProfileHashes,
        runHashes: runProfileHashes,
        runOwned: true,
      };
      summary.synthetic = Object.fromEntries(
        Object.entries({
          parent: parentText,
          steer: steerText,
          followUp: followUpText,
        }).map(([name, text]) => [name, { sha256: sha256(text) }]),
      );
      const composer = page.getByLabel("Prompt text");
      await page
        .getByLabel("Sessions", { exact: true })
        .getByRole("button", { name: "New session", exact: true })
        .click({ timeout: remaining(startedAt) });
      await composer.waitFor({
        state: "visible",
        timeout: remaining(startedAt),
      });
      stage("parent-active-tool");
      await composer.fill(parentText, { timeout: remaining(startedAt) });
      await page
        .getByRole("button", { name: "Send", exact: true })
        .click({ timeout: remaining(startedAt) });
      await until(startedAt, "actual bash tool start", async () => {
        const running = page.locator(".tool-card.running");
        return (
          (await running.count()) > 0 &&
          /bash/i.test((await running.first().textContent()) ?? "")
        );
      });
      await capture(page, "active-tool.png");
      stage("steer-ui");
      await submit(page, composer, "Steer", steerText, startedAt);
      stage("follow-up-ui");
      await submit(page, composer, "Follow-up", followUpText, startedAt);
      const steerRow = page.locator('[data-intervention-kind="steer"]', {
        hasText: steerText,
      });
      const followRow = page.locator('[data-intervention-kind="followUp"]', {
        hasText: followUpText,
      });
      await until(
        startedAt,
        "both queue receipts",
        async () =>
          (await steerRow.count()) === 1 &&
          (await followRow.count()) === 1 &&
          (await steerRow.getAttribute("data-intervention-status")) ===
            "queued" &&
          (await followRow.getAttribute("data-intervention-status")) ===
            "queued",
      );
      await capture(page, "queued.png");
      stage("consumption");
      await until(
        startedAt,
        "both consumed timeline receipts",
        async () =>
          (await steerRow.getAttribute("data-intervention-status")) ===
            "consumed" &&
          (await followRow.getAttribute("data-intervention-status")) ===
            "consumed",
      );
      const assistantTokens = { steer: steerAck, followUp: followUpAck };
      const { status, persisted, renderer } = await evidenceStage({
        page,
        startedAt,
        capture,
        nativeSessionDir: context.canonicalNativeSessions,
        userTexts: { steer: steerText, followUp: followUpText },
        assistantTokens,
        receipts: { steer: steerRow, followUp: followRow },
        stageDurableEvidence: () => stage("durable-evidence"),
      });
      summary.target = {
        runtimeId: status.runtimeId,
        backendMode: status.backendMode,
        session: persisted,
        renderer,
      };
      summary.rpc = validateRpcEvidence(
        path.join(evidence, "rpc-observer.jsonl"),
        { steer: steerText, followUp: followUpText },
        context.processHelper,
        startedAt,
      );
    },
  };
}

function validateRpcEvidence(logFile, texts, processHelper, startedAt) {
  const size = statSync(logFile).size;
  if (size > 64 * 1024 * 1024) throw new Error("SM016_RPC_EVIDENCE_TOO_LARGE");
  const lines = readFileSync(logFile, "utf8").split("\n").filter(Boolean);
  if (lines.length > 100_000)
    throw new Error("SM016_RPC_EVIDENCE_TOO_MANY_ROWS");
  const rows = [];
  for (const [index, line] of lines.entries()) {
    if (index % 100 === 0) remaining(startedAt);
    try {
      rows.push(JSON.parse(line));
    } catch {
      throw new Error("SM016_RPC_EVIDENCE_MALFORMED");
    }
  }
  remaining(startedAt);
  if (!identity.readProcessSnapshot(processHelper))
    throw new Error("SM016_PROCESS_IDENTITY_UNAVAILABLE");
  const actions = Object.entries({
    steer: "steering",
    follow_up: "followUp",
  }).map(([command, queueField]) => {
    const text = command === "steer" ? texts.steer : texts.followUp;
    const textSha256 = sha256(text);
    const request = rows.find(
      (row) =>
        row.event === "rpc_request" &&
        row.command === command &&
        row.synthetic === true &&
        row.textSha256 === textSha256,
    );
    if (!request || typeof request.instanceId !== "string")
      throw new Error("SM016_RPC_REQUEST_MISSING");
    if (
      !rows.some(
        (row) =>
          row.instanceId === request.instanceId &&
          row.event === "process_identity_ready" &&
          row.helperPath === processHelper.path &&
          row.helperSha256 === processHelper.sha256,
      ) ||
      rows.some(
        (row) =>
          row.instanceId === request.instanceId &&
          (row.event === "process_identity_unavailable" ||
            row.event === "process_identity_root_unavailable"),
      )
    )
      throw new Error("SM016_PROCESS_IDENTITY_UNAVAILABLE");
    if (
      !rows.some(
        (row) =>
          row.event === "rpc_response" &&
          row.instanceId === request.instanceId &&
          row.id === request.id &&
          row.command === command &&
          row.outcome === "success",
      )
    )
      throw new Error("SM016_RPC_RESPONSE_MISSING");
    const queues = rows.filter(
      (row) =>
        row.event === "queue_update" && row.instanceId === request.instanceId,
    );
    const enqueued = queues.findIndex(
      (row) =>
        row[queueField]?.present === true &&
        row[queueField]?.allowedTextHashes?.includes(textSha256),
    );
    const removed = queues.findIndex(
      (row, index) =>
        index > enqueued &&
        row[queueField]?.present === true &&
        !row[queueField]?.allowedTextHashes?.includes(textSha256),
    );
    if (enqueued < 0 || removed < 0)
      throw new Error("SM016_QUEUE_EVIDENCE_MISSING");
    return {
      command,
      textSha256,
      requestResponsePaired: true,
      queueEnqueued: true,
      queueRemoved: true,
    };
  });
  return { actions };
}

export async function collectAcknowledgementEvidence(
  {
    page,
    startedAt,
    capture,
    nativeSessionDir,
    userTexts,
    assistantTokens,
    receipts,
    stageDurableEvidence,
  },
  {
    selectedParent = readSelectedParent,
    observe = observeVisibleAcknowledgements,
    durableWait = waitForDurableConsumption,
  } = {},
) {
  const deadline = flowDeadline(startedAt);
  const expectedParent = await selectedParent(page, durableDeadline(startedAt));
  await until(startedAt, "visible assistant acknowledgement", () =>
    visibleAcknowledgements(page, deadline, assistantTokens),
  );
  const rendered = await observe({
    page,
    deadline,
    assistantTokens,
    receipts,
  });
  if (rendered === undefined)
    throw new Error("SM016_RENDERED_ACKNOWLEDGEMENT_MISSING");
  // Preserve this actual renderer observation before durable polling can alter it.
  await capture(page, "consumed.png");
  const sampledParent = await selectedParent(page, durableDeadline(startedAt));
  if (!sameParent(expectedParent, sampledParent))
    throw new Error("SM016_SELECTED_PARENT_CHANGED");
  stageDurableEvidence();
  const { status, persisted } = await durableWait({
    page,
    startedAt,
    nativeSessionDir,
    userTexts,
    assistantTokens,
    expectedStatus: sampledParent,
  });
  const renderer = compareRenderedAcknowledgements({
    nativeEvidence: {
      counts: persisted.assistantTokenCounts,
      boundaries: persisted.assistantMarkerBoundaries,
    },
    renderedEvidence: rendered.evidence,
  });
  return { status, persisted, renderer };
}

async function visibleAcknowledgements(page, deadline, assistantTokens) {
  const timeline = page.getByLabel("Chat / Agent Timeline");
  for (const token of Object.values(assistantTokens)) {
    const acknowledgement = timeline
      .locator(".assistant-message")
      .filter({ hasText: token });
    if (
      (await boundedPageCall(() => acknowledgement.count(), deadline)) === 0 ||
      !(await boundedPageCall(
        () => acknowledgement.first().isVisible(),
        deadline,
      ))
    )
      return false;
  }
  return true;
}

/** Freeze real visible DOM rows at the first complete acknowledgement boundary. */
export async function observeVisibleAcknowledgements({
  page,
  deadline,
  assistantTokens,
  receipts,
}) {
  if (!(await consumedReceipt(receipts.steer, deadline))) return undefined;
  if (!(await consumedReceipt(receipts.followUp, deadline))) return undefined;
  const assistantRows = await readVisibleAssistantRows(page, deadline);
  const evidence = assistantMarkerEvidence(
    assistantRows.map((text) => ({ role: "assistant", text })),
    assistantTokens,
  );
  return evidence.counts.steer >= 1 && evidence.counts.followUp >= 1
    ? { assistantRows, evidence }
    : undefined;
}

async function consumedReceipt(row, deadline) {
  return (
    (await boundedPageCall(() => row.count(), deadline)) === 1 &&
    (await boundedPageCall(() => row.isVisible(), deadline)) &&
    (await boundedPageCall(
      () => row.getAttribute("data-intervention-status"),
      deadline,
    )) === "consumed"
  );
}

export async function readVisibleAssistantRows(page, deadline) {
  const timeline = page.getByLabel("Chat / Agent Timeline");
  return boundedPageCall(
    () =>
      timeline.locator(".assistant-message").evaluateAll((rows) =>
        rows
          .filter((row) => {
            const style = getComputedStyle(row);
            const rect = row.getBoundingClientRect();
            return (
              style.display !== "none" &&
              style.visibility !== "hidden" &&
              style.visibility !== "collapse" &&
              (rect.width > 0 || rect.height > 0)
            );
          })
          .map((row) => row.innerText),
      ),
    deadline,
  );
}

/** Selected parent identity only; its native history is never renderer evidence. */
export async function readSelectedParent(page, deadline) {
  const parent = await boundedPageCall(
    () =>
      page.evaluate(async () => {
        const snapshot = await window.piDeck.chat.getSnapshot();
        const status = await window.piDeck.chat.getRuntimeStatus({
          runtimeId: snapshot.runtimeId,
        });
        return {
          snapshot: {
            runtimeId: snapshot.runtimeId,
            sessionFile: snapshot.state.sessionFile,
          },
          status: {
            runtimeId: status.runtimeId,
            backendMode: status.backendMode,
            state: status.state,
          },
        };
      }),
    deadline,
  );
  if (
    parent?.status?.backendMode !== "real" ||
    typeof parent.status.state?.sessionFile !== "string"
  )
    throw new Error("SM016_RUNTIME_STATE_MISSING_SESSION_FILE");
  if (
    parent.snapshot?.runtimeId !== parent.status.runtimeId ||
    parent.snapshot?.sessionFile !== parent.status.state.sessionFile
  )
    throw new Error("SM016_SELECTED_PARENT_MISMATCH");
  return parent.status;
}

function sameParent(left, right) {
  return (
    left.runtimeId === right.runtimeId &&
    left.state.sessionFile === right.state.sessionFile
  );
}

export async function waitForDurableConsumption(
  {
    page,
    startedAt,
    nativeSessionDir,
    userTexts,
    assistantTokens,
    expectedStatus,
  },
  {
    durableStatus = boundedDurableStatus,
    inspect = inspectPersistedSession,
    now = Date.now,
    sleep = (timeout) => new Promise((resolve) => setTimeout(resolve, timeout)),
  } = {},
) {
  const startedDurableWait = now();
  const deadline =
    startedDurableWait +
    Math.min(
      DURABLE_STATUS_TIMEOUT_MS,
      remaining(startedAt, startedDurableWait),
    );
  const status = expectedStatus ?? (await durableStatus(page, deadline));
  if (
    status?.backendMode !== "real" ||
    typeof status.state?.sessionFile !== "string"
  )
    throw new Error("SM016_RUNTIME_STATE_MISSING_SESSION_FILE");
  while (true) {
    if (now() >= deadline) throw new Error("SM016_DURABLE_CONSUMPTION_MISSING");
    const persisted = inspect({
      sessionFile: status.state.sessionFile,
      nativeSessionDir,
      userTexts,
      assistantTokens,
    });
    if (now() >= deadline) throw new Error("SM016_DURABLE_CONSUMPTION_MISSING");
    if (durableConsumptionDuplicated(persisted))
      throw new Error("SM016_DURABLE_CONSUMPTION_MISSING");
    if (durableConsumptionComplete(persisted)) return { status, persisted };
    const timeout = deadline - now();
    if (timeout <= 0) throw new Error("SM016_DURABLE_CONSUMPTION_MISSING");
    await sleep(Math.min(POLL_MS, timeout));
  }
}

function durableConsumptionComplete(persisted) {
  return (
    persisted.userTextCounts.steer === 1 &&
    persisted.userTextCounts.followUp === 1 &&
    persisted.assistantTokenCounts.steer >= 1 &&
    persisted.assistantTokenCounts.followUp >= 1
  );
}

function durableConsumptionDuplicated(persisted) {
  return (
    persisted.userTextCounts.steer > 1 || persisted.userTextCounts.followUp > 1
  );
}

/** Compare exact marker counts and assistant-message/row boundaries. */
export function compareRenderedAcknowledgements({
  nativeEvidence,
  renderedEvidence,
}) {
  if (!sameMarkerEvidence(nativeEvidence, renderedEvidence))
    throw new Error("SM016_RENDERED_ACKNOWLEDGEMENT_MISMATCH");
  return renderedEvidence;
}
function sameMarkerEvidence(left, right) {
  return JSON.stringify(left) === JSON.stringify(right);
}

export async function boundedDurableStatus(page, deadline) {
  return readSelectedParent(page, deadline);
}

async function boundedPageCall(operation, deadline) {
  const timeout = deadline - Date.now();
  if (timeout <= 0) throw new Error("SM016_RENDERER_OBSERVATION_TIMEOUT");
  let timer;
  try {
    return await Promise.race([
      operation(),
      new Promise((_, reject) => {
        timer = setTimeout(
          () => reject(new Error("SM016_RENDERER_OBSERVATION_TIMEOUT")),
          timeout,
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
export function maintainedModuleHashes() {
  return Object.fromEntries(
    [
      "sm016-live-harness.mjs",
      "sm016-persisted-jsonl.mjs",
      "sm016-archive-fixture.mjs",
      "archive-entrypoint-setup.mjs",
    ].map((name) => [name, sha256(readFileSync(path.join(here, name)))]),
  );
}
function submit(page, composer, name, text, startedAt) {
  return (async () => {
    const button = page.getByRole("button", { name, exact: true });
    await button.waitFor({ state: "visible", timeout: remaining(startedAt) });
    await composer.fill(text, { timeout: remaining(startedAt) });
    await until(startedAt, `${name} enabled`, () => button.isEnabled());
    await button.click({ timeout: remaining(startedAt) });
  })();
}
async function until(startedAt, label, predicate) {
  while (Date.now() - startedAt < FLOW_TIMEOUT_MS) {
    if (await predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  }
  throw new Error(
    `SM016_TIMEOUT_${label.toUpperCase().replaceAll(/[^A-Z0-9]+/g, "_")}`,
  );
}
function flowDeadline(startedAt) {
  remaining(startedAt);
  return startedAt + FLOW_TIMEOUT_MS;
}
function durableDeadline(startedAt) {
  return Date.now() + Math.min(DURABLE_STATUS_TIMEOUT_MS, remaining(startedAt));
}
function remaining(startedAt, now = Date.now()) {
  const value = FLOW_TIMEOUT_MS - (now - startedAt);
  if (value <= 0) throw new Error("SM016_FLOW_TIMEOUT");
  return value;
}
if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
)
  await runWithFlow(makeFlow());
