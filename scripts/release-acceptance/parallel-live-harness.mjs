#!/usr/bin/env node
// External one-shot Parallel release acceptance: native Pi, production
// planner/routing, and explicit native-extension gates/faults.
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { runWithFlow } from "./parallel-runtime.mjs";
import { launchProofInputHashes } from "./electron-launch.mjs";
import { configureArchiveEntryPoint } from "./archive-entrypoint-setup.mjs";
import { distributionHashes, validateProviderFreeProof } from "./contracts.mjs";
import { admitProfile, profileHashes } from "./profile-admission.mjs";
import {
  observeNativeInput,
  assertNativeKeys,
  photographTaskPanel,
} from "./headless-ui.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const directInvocation =
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
const cli = directInvocation
  ? parseHarnessArgs(process.argv.slice(2))
  : undefined;
const repo = cli?.repo;
const { expect: baseExpect } = directInvocation
  ? createRequire(path.join(repo, "package.json"))("@playwright/test")
  : {};
const expect = baseExpect?.configure({ timeout: 15_000 });
const hash = (value) => createHash("sha256").update(value).digest("hex");
const fileHash = (file) => hash(fs.readFileSync(file));
const setupProofPath = cli?.setupProof;
let setupProof;
const shellQuote = (value) => `'${value.replaceAll("'", "'\\''")}'`;
const runId = randomUUID();
const seedText = `Remember the project color is blue. This irrelevant diagnostic padding is not task context: ${randomUUID()} ${"irrelevant-padding ".repeat(300)}`;
let controlFile,
  auditFile,
  archiveControlFile,
  archiveAuditFile,
  privateRoot,
  workingProfile,
  profileSettingsBytes,
  frozen,
  evidence;
const gates = [];
const readRows = (file) =>
  fs.existsSync(file)
    ? fs
        .readFileSync(file, "utf8")
        .trim()
        .split("\n")
        .filter(Boolean)
        .map(JSON.parse)
    : [];
const matrix = {
  schema: 1,
  candidate: cli?.expectedHead ?? null,
  runId,
  cases: {},
  screenshots: {},
  controlled_native_fixtures: [
    "input hold <=15s before real provider work",
    "private Pi self-exit42 for four retry attempts",
    "native ctx.ui.confirm for waiting-parent",
    "verified owned Electron main SIGKILL for explicit crash/restart; not graceful active quit",
  ],
  production_test_routing_fixture: false,
};
const readAudit = () =>
  fs.existsSync(auditFile)
    ? fs
        .readFileSync(auditFile, "utf8")
        .trim()
        .split("\n")
        .filter(Boolean)
        .map(JSON.parse)
    : [];
const inputRows = (phase) =>
  readAudit().filter(
    (r) => r.phase === phase && JSON.stringify(r.eventNames) === '["input"]',
  );
function control(phase, holdStart) {
  const marker = `PARALLEL_ACCEPT_${phase}_${runId}`;
  const releaseFile = path.join(privateRoot, `${phase}.release`);
  fs.writeFileSync(
    controlFile,
    JSON.stringify({ runId, phase, holdStart, seedText, marker, releaseFile }),
    { mode: 0o600 },
  );
  const gate = { marker, releaseFile, expired: false };
  if (holdStart) {
    gate.timer = setInterval(() => {
      const held = readAudit().find(
        (r) => r.phase === phase && r.eventNames.includes("held"),
      );
      if (held && Date.now() - held.atMs >= 10_000) {
        gate.expired = true;
        clearInterval(gate.timer);
        fs.writeFileSync(
          releaseFile,
          "safety release: acceptance deadline missed\n",
          { mode: 0o600 },
        );
      }
    }, 50);
    gate.timer.unref();
    gates.push(gate);
  }
  gate.release = () => {
    clearInterval(gate.timer);
    if (!fs.existsSync(releaseFile))
      fs.writeFileSync(releaseFile, "release\n", { mode: 0o600 });
    assert.equal(
      gate.expired,
      false,
      "acceptance UI exceeded bounded native hold",
    );
  };
  return gate;
}
function saveMatrix() {
  fs.writeFileSync(
    path.join(evidence, "acceptance-matrix.json"),
    JSON.stringify(matrix, null, 2) + "\n",
    { mode: 0o600 },
  );
}
function jsonlFiles(root) {
  return fs
    .readdirSync(root, { withFileTypes: true })
    .flatMap((e) =>
      e.isDirectory()
        ? jsonlFiles(path.join(root, e.name))
        : e.name.endsWith(".jsonl")
          ? [path.join(root, e.name)]
          : [],
    );
}
function parseHarnessArgs(values) {
  const required = [
    "--repo",
    "--pi",
    "--agent-dir",
    "--evidence",
    "--expected-head",
    "--expected-pi-version",
    "--expected-pi-sha256",
    "--setup-proof",
  ];
  const parsed = {};
  for (let index = 0; index < values.length; index += 2) {
    const key = values[index];
    const value = values[index + 1];
    if (key === "--allow-provider") {
      if (value || parsed[key]) throw new Error("PARALLEL_USAGE");
      parsed[key] = true;
      index -= 1;
      continue;
    }
    if (!required.includes(key) || !value || parsed[key])
      throw new Error("PARALLEL_USAGE");
    parsed[key] = value;
  }
  if (!parsed["--allow-provider"] || required.some((key) => !parsed[key]))
    throw new Error("PARALLEL_USAGE_REQUIRES_ALLOW_PROVIDER");
  const repoPath = fs.realpathSync(parsed["--repo"]);
  const proofPath = fs.realpathSync(parsed["--setup-proof"]);
  if (
    !fs.statSync(proofPath).isFile() ||
    !/^[0-9a-f]{40,64}$/i.test(parsed["--expected-head"]) ||
    !/^\d+\.\d+\.\d+(?:[-+][A-Za-z0-9.-]+)?$/.test(
      parsed["--expected-pi-version"],
    ) ||
    !/^[0-9a-f]{64}$/i.test(parsed["--expected-pi-sha256"])
  )
    throw new Error("PARALLEL_USAGE");
  return {
    repo: repoPath,
    setupProof: proofPath,
    expectedHead: parsed["--expected-head"].toLowerCase(),
  };
}

let flowConfigurationOnly = false;
let flowArchiveSetup = configureArchiveEntryPoint;
export function makeFlow({
  configurationOnly = false,
  archiveSetup = configureArchiveEntryPoint,
} = {}) {
  flowConfigurationOnly = configurationOnly;
  flowArchiveSetup = archiveSetup;
  return flow;
}
const flow = {
  configure({
    context,
    launchEnv,
    evidence: output,
    privateRoot: owned,
    userData,
  }) {
    if (flowConfigurationOnly) {
      workingProfile = path.join(owned, "agent");
      fs.mkdirSync(workingProfile, { mode: 0o700 });
      const admitted = admitProfile(context.agentDir, workingProfile);
      const fixture = flowArchiveSetup({
        launchEnv,
        evidence: output,
        privateRoot: owned,
        control: {
          runId: "parallel-provider-free",
          armed: false,
          workspaceId: null,
          runtimeIds: [],
        },
      });
      launchEnv.PI_CODING_AGENT_DIR = workingProfile;
      return { fixture, admitted };
    }
    assert.equal(
      context.baseline.head,
      cli.expectedHead,
      "acceptance requires the caller-pinned clean HEAD",
    );
    assert.equal(context.expectedHead, context.baseline.head);
    matrix.candidate = context.baseline.head;
    setupProof = validateProviderFreeProof(
      JSON.parse(fs.readFileSync(setupProofPath, "utf8")),
      {
        expectedHead: context.baseline.head,
        expectedDistributionHashes: distributionHashes(
          path.join(context.repo, "dist"),
        ),
        expectedInputHashes: launchProofInputHashes(context.repo),
        now: Date.now(),
      },
    );
    matrix.setup_proof_sha256 = fileHash(setupProofPath);
    matrix.setup_proof_finished_at = setupProof.finishedAt;
    matrix.dist_hashes = setupProof.repository.distHashes;
    evidence = output;
    privateRoot = owned;
    workingProfile = path.join(privateRoot, "agent");
    fs.mkdirSync(workingProfile, { mode: 0o700 });
    const admittedProfile = admitProfile(context.agentDir, workingProfile);
    profileSettingsBytes = admittedProfile.settingsBytes;
    controlFile = path.join(privateRoot, "probe-control.json");
    auditFile = path.join(evidence, "native-probe-audit.jsonl");
    control("capacity", false);
    const probe = path.join(here, "native-parallel-probe.ts");
    const wrapper = path.join(privateRoot, "real-pi-with-probe");
    fs.writeFileSync(
      wrapper,
      `#!/bin/sh\nexec ${shellQuote(context.pi)} --extension ${shellQuote(probe)} "$@"\n`,
      { mode: 0o700 },
    );
    const archiveFixture = flowArchiveSetup({
      launchEnv,
      evidence,
      privateRoot,
      control: {
        runId,
        armed: false,
        workspaceId: null,
        runtimeIds: [],
      },
    });
    archiveControlFile = archiveFixture.controlFile;
    archiveAuditFile = archiveFixture.auditFile;
    Object.assign(launchEnv, {
      PI_CODING_AGENT_DIR: workingProfile,
      PI_DECK_SM016_PI_TARGET: wrapper,
      PD_ACCEPT_ROOT: evidence,
      PD_ACCEPT_CONTROL: controlFile,
      PD_ACCEPT_AUDIT: auditFile,
    });
    fs.writeFileSync(
      path.join(userData, "settings.json"),
      JSON.stringify({
        theme: "light",
        maxRunningSessions: 16,
        warmWorkerLimit: 1,
        enableLoginShellEnvCapture: false,
      }),
      { mode: 0o600 },
    );
    frozen = Object.fromEntries(
      [
        "parallel-live-harness.mjs",
        "parallel-runtime.mjs",
        "electron-launch.mjs",
        "restart-owned-electron.mjs",
        "headless-electron-policy.cjs",
        "headless-ui.mjs",
        "native-parallel-probe.ts",
        "archive-response-gate.cjs",
        "archive-entrypoint-setup.mjs",
        "sm016-rpc-observer.mjs",
        "sm016-process-identity.mjs",
        "sm016-process-snapshot.c",
      ].map((name) => [path.join(here, name), fileHash(path.join(here, name))]),
    );
    frozen[wrapper] = fileHash(wrapper);
    frozen[setupProofPath] = fileHash(setupProofPath);
    matrix.input_hashes = frozen;
    matrix.profile_is_run_owned_copy = true;
    matrix.source_profile_hashes = admittedProfile.sourceHashes;
    matrix.run_profile_hashes = admittedProfile.runHashes;
    saveMatrix();
  },
  async postflight(context) {
    for (const gate of gates) clearInterval(gate.timer);
    assert.deepEqual(
      distributionHashes(path.join(repo, "dist")),
      setupProof.repository.distHashes,
    );
    assert.deepEqual(
      JSON.parse(fs.readFileSync(setupProofPath, "utf8")).inputHashes,
      launchProofInputHashes(repo),
    );
    assert.deepEqual(
      profileHashes(context.agentDir),
      matrix.source_profile_hashes,
      "caller profile was modified",
    );
    for (const [file, expected] of Object.entries(frozen))
      assert.equal(fileHash(file), expected, "acceptance input changed");
    assert.equal(
      gates.some((g) => g.expired),
      false,
      "acceptance hold deadline missed",
    );
    assert.equal(
      readAudit().some((r) => r.eventNames.includes("timeout")),
      false,
      "native input gate timed out",
    );
    assert.equal(
      readRows(archiveAuditFile).some((r) =>
        ["gate-timeout", "control-invalid", "archive-invoked"].includes(
          r.event,
        ),
      ),
      false,
    );
    matrix.audit_artifacts = Object.fromEntries(
      [
        auditFile,
        archiveAuditFile,
        path.join(evidence, "rpc-observer.jsonl"),
      ].map((file) => [
        path.basename(file),
        {
          sha256: fileHash(file),
          bytes: fs.statSync(file).size,
          records: readRows(file).length,
        },
      ]),
    );
    matrix.postflight = {
      inputsUnchanged: true,
      nativeGateTimeouts: 0,
      responseGateTimeouts: 0,
    };
    saveMatrix();
  },
  async run(runtime) {
    let { page } = runtime;
    assert.equal(
      runtime.mainResponseGateInstalled,
      true,
      "external response gate must be installed before any provider acceptance flow",
    );
    const capture = async (name) => {
      await runtime.capture(page, `${name}.png`);
      matrix.screenshots[`${name}.png`] = fileHash(
        path.join(evidence, `${name}.png`),
      );
      saveMatrix();
    };
    const scope = `Release acceptance ${runId.slice(0, 8)}`;
    const sidebar = () => page.getByLabel("Sessions", { exact: true });
    const composer = () => page.getByLabel("Prompt text");
    const panel = () =>
      page.getByRole("region", { name: "Parallel task sessions" });
    const state = (id) =>
      page.evaluate(
        (runtimeId) => window.piDeck.multitask.getMode({ runtimeId }),
        id,
      );
    const status = (id) =>
      page.evaluate(
        (runtimeId) => window.piDeck.chat.getRuntimeStatus({ runtimeId }),
        id,
      );
    const subscribe = () =>
      page.evaluate(() => {
        window.__acceptanceStop?.();
        window.__acceptanceStates = [];
        window.__acceptanceStop = window.piDeck.multitask.onState((state) => {
          window.__acceptanceStates.push({
            runtimeId: state.runtimeId,
            activeCount: state.activeCount,
            tasks: state.tasks.map(
              ({ taskNumber, lifecycle, attempt, phase }) => ({
                taskNumber,
                lifecycle,
                attempt,
                phase,
              }),
            ),
          });
          if (window.__acceptanceStates.length > 3000)
            window.__acceptanceStates.shift();
        });
      });
    const archiveDialog = async () => {
      await page
        .getByRole("button", {
          name: `Workspace actions for ${scope}`,
          exact: true,
        })
        .click();
      await page
        .getByRole("menuitem", { name: "Archive workspace", exact: true })
        .click();
      const dialog = page.getByTestId("workspace-archive-dialog");
      await expect(dialog).toBeVisible();
      return dialog;
    };
    const blockArchive = async (name) => {
      const dialog = await archiveDialog();
      await expect(dialog).toContainText(
        name === "planning"
          ? "Wait for parallel task planning to finish"
          : "Finish private parallel tasks",
      );
      await expect(
        dialog.getByRole("button", { name: "Archive workspace", exact: true }),
      ).toBeDisabled();
      await capture(`archive-${name}`);
      await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
      matrix.cases[`archive-${name}`] = { blocked: true, reasonVisible: true };
      saveMatrix();
    };

    runtime.stage("workspace-setup");
    await page
      .getByRole("button", { name: "New workspace…", exact: true })
      .click();
    const workspaceDialog = page.getByTestId("workspace-create-dialog");
    await workspaceDialog.getByLabel("Workspace name").fill(scope);
    await workspaceDialog
      .getByRole("button", { name: "Create workspace", exact: true })
      .click();
    await expect(
      page.getByRole("button", { name: `Workspace: ${scope}`, exact: true }),
    ).toHaveAttribute("aria-current", "page");
    const workspaceId = await page.evaluate(
      async () =>
        (await window.piDeck.workspaces.getActive()).activeWorkspace.id,
    );

    const newParent = async (label) => {
      fs.writeFileSync(
        path.join(workingProfile, "settings.json"),
        profileSettingsBytes,
        { mode: 0o600 },
      );
      await sidebar()
        .getByRole("button", { name: "New session", exact: true })
        .click();
      await page.getByLabel("New session workspace").selectOption(workspaceId);
      await expect(
        page.getByRole("button", {
          name: "Parallel multitasking: Off",
          exact: true,
        }),
      ).toBeVisible();
      await expect(
        page.locator(".composer").getByText("Work in parent", { exact: true }),
      ).toBeVisible();
      await page
        .getByRole("button", {
          name: "Parallel multitasking: Off",
          exact: true,
        })
        .click();
      await expect(
        page.getByRole("button", {
          name: "Parallel multitasking: On",
          exact: true,
        }),
      ).toHaveAttribute("aria-pressed", "true");
      await expect(page.getByLabel("Prompt destination")).toHaveValue(
        "newTaskSession",
      );
      await page.getByLabel("Prompt destination").selectOption("parent");
      const ack = `PARENT_READY_${label}_${runId}`;
      const beforePrompts = readRows(
        path.join(evidence, "rpc-observer.jsonl"),
      ).filter(
        (r) => r.event === "rpc_request" && r.command === "prompt",
      ).length;
      await page.evaluate(() => {
        window.__overrideStates = [];
        window.__overrideStop = window.piDeck.multitask.onState((s) =>
          window.__overrideStates.push({
            id: s.runtimeId,
            tasks: s.tasks.length,
          }),
        );
      });
      await composer().fill(`${seedText}\nReply with exactly ${ack}.`);
      await page.getByRole("button", { name: "Send", exact: true }).click();
      await expect(
        page.locator(".assistant-message").filter({ hasText: ack }).first(),
      ).toBeVisible({ timeout: 90_000 });
      const snapshot = await page.evaluate(() =>
        window.piDeck.chat.getSnapshot(),
      );
      assert.equal(snapshot.backendMode, "real");
      assert.equal(snapshot.workspaceId, workspaceId);
      await expect
        .poll(
          async () => (await status(snapshot.runtimeId)).state.isAgentActive,
        )
        .toBe(false);
      await expect(page.getByLabel("Prompt destination")).toHaveValue(
        "newTaskSession",
      );
      assert.equal((await state(snapshot.runtimeId)).tasks.length, 0);
      assert.equal(
        await page.evaluate((id) => {
          window.__overrideStop();
          return window.__overrideStates.some(
            (s) => s.id === id && s.tasks > 0,
          );
        }, snapshot.runtimeId),
        false,
      );
      assert.equal(
        readRows(path.join(evidence, "rpc-observer.jsonl")).filter(
          (r) => r.event === "rpc_request" && r.command === "prompt",
        ).length - beforePrompts,
        1,
      );
      await page.evaluate(
        async (id) =>
          window.piDeck.chat.setThinking({ runtimeId: id, level: "high" }),
        snapshot.runtimeId,
      );
      const configured = await status(snapshot.runtimeId);
      assert.equal(configured.backendMode, "real");
      assert.equal(configured.state.thinkingLevel, "high");
      assert(
        configured.state.model &&
          typeof configured.state.model === "object" &&
          typeof configured.state.model.provider === "string" &&
          typeof configured.state.model.id === "string",
      );
      matrix.cases[`parent-${label}`] = {
        offByDefault: true,
        workInParentDefault: true,
        parallelPressed: true,
        overrideDeliveredToParent: true,
        overrideReset: true,
        noPrivateTaskForOverride: true,
      };
      saveMatrix();
      return configured;
    };
    const settings = async (id, model, thinkingLevel) => {
      await page.evaluate(
        async ({ runtimeId, model, thinkingLevel }) =>
          window.piDeck.multitask.updateSettings({
            runtimeId,
            settings: {
              ...(model ? { model } : {}),
              ...(thinkingLevel ? { thinkingLevel } : {}),
            },
          }),
        { runtimeId: id, model, thinkingLevel },
      );
    };
    const override = async (model, thinkingLevel) => {
      await page
        .getByRole("button", { name: "Parallel worker settings", exact: true })
        .click();
      await page
        .getByLabel("Worker model override")
        .selectOption(
          model ? JSON.stringify([model.provider, model.modelId]) : "",
        );
      await page
        .getByLabel("Worker thinking override")
        .selectOption(thinkingLevel ?? "");
      await page
        .getByRole("button", { name: "Parallel worker settings", exact: true })
        .click();
    };

    runtime.stage("capacity-production-planning");
    const parent = await newParent("capacity");
    const originalModel = {
      provider: parent.state.model.provider,
      modelId: parent.state.model.id,
    };
    const inventory = await page.evaluate(
      (runtimeId) => window.piDeck.chat.listModels({ runtimeId }),
      parent.runtimeId,
    );
    const alternate = inventory.models.find(
      (m) =>
        m.provider === originalModel.provider &&
        m.id !== originalModel.modelId &&
        m.reasoning === true &&
        m.thinkingLevelMap?.medium !== null,
    );
    assert(
      alternate,
      "need a second authenticated-provider model to distinguish setting precedence",
    );
    const persistentModel = {
      provider: alternate.provider,
      modelId: alternate.id,
    };
    await settings(parent.runtimeId, persistentModel, "medium");
    await override(originalModel, "low");
    await subscribe();
    const capacity = control("capacity", true);
    const prompt = `${capacity.marker}: Perform exactly twelve independent tasks, one for each integer 01 through 12; do not merge tasks. Each task must use bash to run sleep 35, then write its own integer to a unique acceptance-<integer>.txt file in this project's working directory. Each worker must perform the sleep itself before returning a concise result. Do not perform this work in the parent.`;
    await composer().fill(prompt);
    await page.getByRole("button", { name: "Send", exact: true }).click();
    await blockArchive("planning");
    // Both reordered readiness waits share the original 120s capacity budget.
    const capacityDeadline = Date.now() + 120_000;
    const capacityTimeout = () => {
      const remaining = capacityDeadline - Date.now();
      assert(remaining > 0, "capacity startup deadline exceeded");
      return remaining;
    };
    await expect
      .poll(() => inputRows("capacity").length, { timeout: capacityTimeout() })
      .toBeGreaterThan(0);
    const heldCapacityState = await state(parent.runtimeId);
    assert(heldCapacityState.tasks.some((t) => t.lifecycle === "starting"));
    assert(heldCapacityState.tasks.some((t) => t.lifecycle === "queued"));
    await blockArchive("starting-and-queued");
    assert(
      (await state(parent.runtimeId)).tasks.some(
        (t) => t.lifecycle === "starting",
      ),
    );
    capacity.release();
    await expect
      .poll(
        async () => {
          const s = await state(parent.runtimeId);
          return {
            count: s.tasks.length,
            active: s.activeCount,
            queued: s.tasks.filter((t) => t.lifecycle === "queued").length,
          };
        },
        { timeout: capacityTimeout() },
      )
      .toEqual({ count: 12, active: 10, queued: 2 });
    await expect
      .poll(
        async () =>
          (await state(parent.runtimeId)).tasks.filter(
            (t) => t.lifecycle === "running" && t.phase === "tool",
          ).length,
        { timeout: 30_000 },
      )
      .toBe(10);
    await expect(panel().getByRole("listitem")).toHaveCount(12);
    await expect(
      panel().locator('button,a,input,select,textarea,[role="button"]'),
    ).toHaveCount(0);
    await expect(composer()).toBeEnabled();
    await composer().fill("Unsent parent usability probe");
    await composer().fill("");
    await panel().getByRole("listitem").first().click();
    assert.equal(
      (await page.evaluate(() => window.piDeck.chat.getSnapshot())).runtimeId,
      parent.runtimeId,
    );
    await panel()
      .getByRole("listitem")
      .first()
      .evaluate((element) => element.focus());
    assert.equal(
      await panel()
        .getByRole("listitem")
        .first()
        .evaluate((element) => element.contains(document.activeElement)),
      false,
    );
    await observeNativeInput(page);
    await page.keyboard.press("Enter");
    await page.keyboard.press("Space");
    await assertNativeKeys(page);
    await expect(
      page
        .getByTestId(`session-actions-${parent.runtimeId}`)
        .locator("..")
        .locator(".session-item.active"),
    ).toHaveCount(1);
    await expect(page.locator(".workspace")).toHaveAttribute(
      "data-primary-view",
      "session",
    );
    matrix.capacityCamera = await photographTaskPanel({
      page,
      panel: panel(),
      capture,
      prefix: "capacity-running",
      assertInViewport: (row) => expect(row).toBeInViewport({ ratio: 1 }),
    });
    await blockArchive("running");
    for (const task of (await state(parent.runtimeId)).tasks) {
      for (const forbidden of [
        "runtimeId",
        "sessionId",
        "sessionFile",
        "messages",
        "prompt",
        "rawOutput",
        "transcript",
      ])
        assert.equal(Object.hasOwn(task, forbidden), false);
    }
    const observed = inputRows("capacity");
    assert.equal(observed.length, 10);
    for (const row of observed) {
      assert.equal(row.modelProvider, originalModel.provider);
      assert.equal(row.modelId, originalModel.modelId);
      assert.equal(row.thinkingLevel, "low");
      assert.equal(row.containsFullParentSeed, false);
      assert.equal(row.containsParentSeedPrefix, false);
      assert(row.contextSummaryBytes < row.seedBytes);
    }
    await expect(sidebar().locator(".session-item")).toHaveCount(1);
    await page.getByRole("button", { name: /^All Work/ }).click();
    await expect(page.locator(".activity-inbox-row")).toHaveCount(1);
    await page
      .getByRole("button", { name: `Workspace: ${scope}`, exact: true })
      .click();
    await expect(page.locator(".activity-inbox-row")).toHaveCount(1);
    const listed = await page.evaluate(
      (workspaceId) => window.piDeck.chat.listSessions({ workspaceId }),
      workspaceId,
    );
    assert.equal(listed.sessions.length, 1);
    assert.equal(jsonlFiles(runtime.context.canonicalNativeSessions).length, 1);
    matrix.cases.capacity = {
      planned: 12,
      active: 10,
      queued: 2,
      actualProviderToolPhase: 10,
      parentUsable: true,
      rowsInert: true,
      sidebarAndWorkParentOnly: true,
      nativeSessionFiles: 1,
      perPromptOverridesPersistentAndParent: true,
      summaryNotFullSeed: true,
      model: originalModel,
      persistentModel,
    };
    saveMatrix();

    runtime.stage("unfinished-parent-restart");
    const durable = listed.sessions[0];
    const beforeRestart = inputRows("capacity").length;
    const promptsBeforeRestart = readRows(
      path.join(evidence, "rpc-observer.jsonl"),
    ).filter((r) => r.event === "rpc_request" && r.command === "prompt").length;
    page = await runtime.relaunch();
    const anchor = page.getByTestId(`session-actions-${durable.sessionId}`);
    await expect(anchor).toHaveCount(1);
    await anchor
      .locator("..")
      .getByRole("button", { name: `Session: ${durable.title}`, exact: true })
      .click();
    await expect(
      page
        .locator(".assistant-message")
        .filter({ hasText: `PARENT_READY_capacity_${runId}` })
        .first(),
    ).toBeVisible();
    const activeActions = sidebar()
      .locator(".session-item-wrap")
      .filter({ has: page.locator(".session-item.active") })
      .locator('[data-testid^="session-actions-"]');
    await expect(activeActions).toHaveCount(1);
    const resumedRuntimeId = (
      await activeActions.getAttribute("data-testid")
    ).slice("session-actions-".length);
    const resumed = await page.evaluate(
      (runtimeId) => window.piDeck.chat.getSnapshot({ runtimeId }),
      resumedRuntimeId,
    );
    assert.equal(resumed.state.sessionFile, durable.sessionFile);
    const resumedState = await state(resumed.runtimeId);
    assert.equal(resumedState.activeCount, 0);
    assert.equal(resumedState.tasks.length, 12);
    assert(
      resumedState.tasks.every((task) => task.lifecycle === "interrupted"),
    );
    assert.equal(inputRows("capacity").length, beforeRestart);
    assert.equal(
      readRows(path.join(evidence, "rpc-observer.jsonl")).filter(
        (r) => r.event === "rpc_request" && r.command === "prompt",
      ).length,
      promptsBeforeRestart,
    );
    await observeNativeInput(page);
    matrix.restartCamera = await photographTaskPanel({
      page,
      panel: panel(),
      capture,
      prefix: "interrupted-restart",
      assertInViewport: (row) => expect(row).toBeInViewport({ ratio: 1 }),
    });
    matrix.cases.restart = {
      unfinished: 12,
      interrupted: 12,
      active: 0,
      noNewPrivateInputs: true,
      durableIdentityMatched: true,
      interruption: runtime.summary.restart,
      gracefulActiveQuitClaim: false,
    };
    saveMatrix();

    runtime.stage("native-worker-retry");
    const retryParent = await newParent("retry");
    await settings(retryParent.runtimeId, persistentModel, "medium");
    await override(undefined, undefined);
    await subscribe();
    const retry = control("retry", true);
    await composer().fill(
      `${retry.marker}: Exactly one independent task: write retry-acceptance.txt containing RETRY. This release acceptance deliberately makes the private native Pi process fail; report the terminal failure clearly if it cannot complete.`,
    );
    await page.getByRole("button", { name: "Send", exact: true }).click();
    await expect
      .poll(
        () =>
          readAudit().some(
            (r) => r.phase === "retry" && r.eventNames.includes("held"),
          ),
        { timeout: 120_000 },
      )
      .toBe(true);
    // A supported capacity setting makes the genuine retrying state stable.
    await page.evaluate(() =>
      window.piDeck.settings.update({ maxRunningSessions: 1 }),
    );
    retry.release();
    await expect
      .poll(async () =>
        (await state(retryParent.runtimeId)).tasks.map((t) => ({
          lifecycle: t.lifecycle,
          attempt: t.attempt,
        })),
      )
      .toEqual([{ lifecycle: "retrying", attempt: 1 }]);
    await blockArchive("retrying");
    await page.evaluate(() =>
      window.piDeck.settings.update({ maxRunningSessions: 16 }),
    );
    await expect
      .poll(() => inputRows("retry").length, { timeout: 120_000 })
      .toBe(4);
    await expect
      .poll(() =>
        page.evaluate(
          (id) =>
            window.__acceptanceStates.some(
              (s) =>
                s.runtimeId === id &&
                s.tasks.some(
                  (t) => t.lifecycle === "failed" && t.attempt === 4,
                ),
            ),
          retryParent.runtimeId,
        ),
      )
      .toBe(true);
    await expect(panel()).toHaveCount(0, { timeout: 120_000 });
    await expect
      .poll(
        async () => (await status(retryParent.runtimeId)).state.isAgentActive,
      )
      .toBe(false);
    const observerRows = readRows(path.join(evidence, "rpc-observer.jsonl"));
    for (const row of inputRows("retry")) {
      assert.equal(row.modelProvider, persistentModel.provider);
      assert.equal(row.modelId, persistentModel.modelId);
      assert.equal(row.thinkingLevel, "medium");
      assert(
        readAudit().some(
          (r) =>
            r.pid === row.pid &&
            r.phase === "retry" &&
            r.eventNames.includes("retry_exit"),
        ),
      );
      const owned = observerRows.find(
        (r) => r.event === "owned_process" && r.pid === row.pid,
      );
      assert(owned);
      assert(
        observerRows.some(
          (r) =>
            r.instanceId === owned.instanceId &&
            r.event === "child_exit" &&
            r.code === 42 &&
            r.signal === null,
        ),
      );
    }
    const retryTransitions = await page.evaluate(
      (id) => [
        ...new Set(
          window.__acceptanceStates
            .filter((s) => s.runtimeId === id)
            .flatMap((s) => s.tasks.map((t) => `${t.lifecycle}:${t.attempt}`)),
        ),
      ],
      retryParent.runtimeId,
    );
    for (const value of ["retrying:1", "retrying:2", "retrying:3", "failed:4"])
      assert(retryTransitions.includes(value));
    await capture("retry-reported");
    matrix.cases.retry = {
      attempts: 4,
      transitions: retryTransitions,
      fault: "native Pi self-exit42",
      terminalSynthesisAndRowsCleared: true,
      persistentOverridesParent: true,
    };
    saveMatrix();

    runtime.stage("native-waiting-parent-and-post-close-recheck");
    await page.evaluate(() =>
      window.piDeck.settings.update({ warmWorkerLimit: 4 }),
    );
    await newParent("waiting");
    await override(undefined, undefined);
    const attached = (
      await page.evaluate(
        (workspaceId) => window.piDeck.chat.listSessions({ workspaceId }),
        workspaceId,
      )
    ).sessions
      .map((s) => s.attachedRuntimeId)
      .filter(Boolean);
    assert(
      attached.length >= 2,
      "late recheck needs two actual idle attached parents",
    );
    for (const id of attached) {
      assert.equal((await status(id)).state.isAgentActive, false);
      await settings(id, undefined, undefined);
    }
    const waiting = control("waiting-parent", false);
    const archiveRelease = path.join(privateRoot, "archive.release");
    fs.writeFileSync(
      archiveControlFile,
      JSON.stringify({
        runId,
        armed: true,
        workspaceId,
        runtimeIds: attached,
        releaseFile: archiveRelease,
      }),
      { mode: 0o600 },
    );
    const dialog = await archiveDialog();
    await expect(
      dialog.getByRole("button", { name: "Archive workspace", exact: true }),
    ).toBeEnabled();
    await dialog
      .getByRole("button", { name: "Archive workspace", exact: true })
      .click();
    await expect
      .poll(() =>
        readRows(archiveAuditFile).some((r) => r.event === "gate-held"),
      )
      .toBe(true);
    const held = readRows(archiveAuditFile).find(
      (r) => r.event === "gate-held",
    );
    const surviving = attached.find((id) => id !== held.runtimeId);
    assert(surviving);
    const parentState = (await status(surviving)).state;
    await page.evaluate(
      ({ runtimeId, marker }) => {
        window.__acceptanceSubmission = window.piDeck.chat
          .prompt({
            runtimeId,
            text: `${marker}: Exactly one independent task: inspect the synthetic release acceptance state and return a concise result.`,
            destination: "newTaskSession",
          })
          .catch(() => undefined);
      },
      { runtimeId: surviving, marker: waiting.marker },
    );
    // Readiness must fit inside the existing genuine-response hold, not an
    // unrelated default poll timeout. The fixture still fails/releases at 15s.
    const archiveRemaining = 15_000 - (Date.now() - held.atMs);
    assert(archiveRemaining > 0, "archive response hold deadline exceeded");
    await expect
      .poll(
        async () =>
          (await state(surviving)).tasks.some(
            (task) => task.lifecycle === "waiting-parent",
          ),
        { timeout: archiveRemaining },
      )
      .toBe(true);
    await expect(dialog).toContainText("Finish private parallel tasks");
    await expect(
      page.getByText("Release acceptance private worker", { exact: true }),
    ).toHaveCount(0);
    const inherited = inputRows("waiting-parent");
    assert.equal(inherited.length, 1);
    assert(
      readAudit().some(
        (r) =>
          r.pid === inherited[0].pid &&
          r.eventNames.includes("waiting_parent_request"),
      ),
    );
    assert.equal(inherited[0].modelProvider, parentState.model.provider);
    assert.equal(inherited[0].modelId, parentState.model.id);
    assert.equal(inherited[0].thinkingLevel, parentState.thinkingLevel);
    fs.writeFileSync(archiveRelease, "release\n", { mode: 0o600 });
    await expect
      .poll(
        () =>
          readRows(archiveAuditFile).filter(
            (r) => r.event === "close-succeeded",
          ).length,
      )
      .toBe(attached.length);
    // Cancel becomes enabled only after the production action's finally block.
    await expect(
      dialog.getByRole("button", { name: "Cancel", exact: true }),
    ).toBeEnabled();
    await expect(
      page
        .locator(".composer-error")
        .filter({ hasText: "Finish private parallel tasks" }),
    ).toBeVisible();
    await expect(
      dialog.getByRole("button", { name: "Archive workspace", exact: true }),
    ).toBeVisible();
    await expect(
      dialog.getByRole("button", { name: "Archive workspace", exact: true }),
    ).toBeDisabled();
    await expect(dialog).toContainText("Finish private parallel tasks");
    const archiveRows = readRows(archiveAuditFile);
    assert.equal(archiveRows.filter((r) => r.event === "gate-held").length, 1);
    assert.equal(
      archiveRows.filter((r) => r.event === "gate-released").length,
      1,
    );
    const released = archiveRows.find((r) => r.event === "gate-released");
    assert.equal(released.runtimeId, held.runtimeId);
    assert.equal(released.responseSha256, held.responseSha256);
    assert(
      released.atMs >= inherited[0].atMs && released.atMs - held.atMs <= 15_000,
    );
    assert.equal(
      archiveRows.some((r) =>
        ["archive-invoked", "gate-timeout", "control-invalid"].includes(
          r.event,
        ),
      ),
      false,
    );
    assert(held.atMs < inherited[0].atMs);
    await capture("archive-waiting-parent-post-close-recheck");
    await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
    const workspaces = await page.evaluate(() =>
      window.piDeck.workspaces.list(),
    );
    assert(workspaces.workspaces.some((w) => w.id === workspaceId));
    matrix.cases.waitingParent = {
      nativeConfirmationRequest: true,
      blockedArchive: true,
      noDirectIntervention: true,
      inheritsParent: true,
    };
    matrix.cases.dialogRecheck = {
      initiallyEnabled: true,
      archiveActionInvoked: true,
      realIdleCloseCompletedBeforePrivateWork: true,
      allRealIdleClosesCompleted: attached.length,
      postClosePrivateTaskGuardBlockedArchive: true,
      actualArchiveIPCInvocations: 0,
      workspaceNotArchived: true,
      controlledTiming:
        "single actual close IPC response delivery held <=15s; handler and result unchanged",
    };
    assert.equal(
      readAudit().some((r) => r.eventNames.includes("timeout")),
      false,
    );
    matrix.featureChecksCompleted = true;
    saveMatrix();
    runtime.summary.acceptance = matrix;
  },
};
if (directInvocation) {
  const result = await runWithFlow(makeFlow());
  process.stdout.write(
    JSON.stringify({
      outcome: result?.outcome,
      acceptance: result?.acceptance?.featureChecksCompleted ?? false,
    }) + "\n",
  );
}
