#!/usr/bin/env node
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import {
  observeNativeInput,
  assertNativeKeys,
  photographTaskPanel,
} from "./headless-ui.mjs";
import { fileURLToPath } from "node:url";
import {
  launchProofInputHashes,
  privateFailureDetails,
} from "./electron-launch.mjs";
import {
  withProviderFreeElectron,
  assertHeadlessElectron,
} from "./parallel-runtime.mjs";
import { createProviderFreeEnvironment } from "./provider-free-environment.mjs";
import { runArchiveEntryPointProof } from "./sm016-archive-gate-integration.mjs";
import {
  assertDetachedProcess,
  assertNoTestEnvironment,
  distributionHashes,
  PROVIDER_FREE_PROOF_SCHEMA_VERSION,
  validateProviderFreeProof,
} from "./contracts.mjs";

import { createEvidenceLeaf } from "./evidence-directory.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const [repoArg, evidenceArg] = process.argv.slice(2);
assert(
  repoArg && evidenceArg && process.argv.length === 4,
  "Usage: node provider-free-preflight.mjs <repo> <new-evidence-directory>",
);
assertNoTestEnvironment();
const detachedSession = assertDetachedProcess();
const repo = fs.realpathSync(repoArg);
const expect = createRequire(path.join(repo, "package.json"))(
  "@playwright/test",
).expect.configure({ timeout: 5000 });
const git = (...args) =>
  execFileSync("git", ["-C", repo, ...args], { encoding: "utf8" }).trim();
const status = git("status", "--porcelain=v1", "--untracked-files=all");
const repository = {
  head: git("rev-parse", "HEAD"),
  dirty: status.length > 0,
  statusSha256: createHash("sha256").update(status).digest("hex"),
};
const evidence = createEvidenceLeaf(evidenceArg, repo);
const privateRoot = path.join(evidence, "private");
const controlFile = path.join(privateRoot, "control.json");
const auditFile = path.join(evidence, "archive-response-audit.jsonl");
const releaseFile = path.join(privateRoot, "release");
const { env } = createProviderFreeEnvironment({
  evidence,
  privateRoot,
  controlFile,
  auditFile,
  headlessAuditFile: path.join(evidence, "headless-policy-audit.jsonl"),
});
const control = {
  runId: randomUUID(),
  armed: false,
  workspaceId: "setup-workspace",
  runtimeIds: ["setup-parent-1", "setup-parent-2"],
  releaseFile,
};
fs.writeFileSync(controlFile, JSON.stringify(control), {
  mode: 0o600,
  flag: "wx",
});
const mainEntry = path.join(here, "electron-setup-fixture.cjs");
const inputs = launchProofInputHashes(repo);
const distHashes = distributionHashes(path.join(repo, "dist"), {
  optional: true,
});
const receipt = path.join(evidence, "proof.json");
const result = {
  schemaVersion: PROVIDER_FREE_PROOF_SCHEMA_VERSION,
  outcome: "failed",
  repository: { ...repository, distHashes },
  detachedSession,
  startedAt: new Date().toISOString(),
  inputHashes: inputs,
  providerFree: true,
  acceptanceEvidence: false,
  productionAppLoaded: false,
  appValidationClaimed: false,
};
const rows = () =>
  fs.existsSync(auditFile)
    ? fs
        .readFileSync(auditFile, "utf8")
        .trim()
        .split("\n")
        .filter(Boolean)
        .map(JSON.parse)
    : [];
async function until(predicate) {
  const end = Date.now() + 5000;
  while (Date.now() < end) {
    if (await predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error("Provider-free setup predicate timed out");
}
let child;
try {
  // Exercise the actual configure entry points, not their low-level fixture
  // helper. Every case owns a bounded Playwright Electron lifecycle; synthetic
  // profiles exist only to satisfy admission and cannot reach Pi/providers.
  result.archiveEntryPointProofs = [];
  for (const flow of ["parallel", "sm016"])
    result.archiveEntryPointProofs.push(
      await runArchiveEntryPointProof({ repo, flow }),
    );
  // This is the regression control for the original false proof: removing the
  // setup call from an actual flow must visibly fail the installation check.
  await assert.rejects(
    runArchiveEntryPointProof({ repo, flow: "sm016", omitSetup: true }),
    /real flow setup did not install the preload gate/,
  );
  result.archiveEntryPointProofs.push({
    flow: "sm016",
    omittedSetupRejected: true,
  });
  await withProviderFreeElectron({
    repo,
    mainEntry,
    env,
    privateRoot,
    inspect: async (app, relaunch) => {
      child = app.process();
      const first = await app.firstWindow();
      await first.waitForLoadState("domcontentloaded", { timeout: 15000 });
      assert.equal(
        await first.evaluate(() => typeof window.setup?.close),
        "function",
      );
      const headless = await assertHeadlessElectron(app);
      assert.equal(
        await app.evaluate(({ dialog }) =>
          [
            "showMessageBox",
            "showMessageBoxSync",
            "showErrorBox",
            "showOpenDialog",
            "showSaveDialog",
          ].every((name) => {
            const descriptor = Object.getOwnPropertyDescriptor(dialog, name);
            return (
              descriptor &&
              descriptor.configurable === false &&
              descriptor.writable === false &&
              typeof descriptor.value === "function"
            );
          }),
        ),
        true,
      );
      first.setDefaultTimeout(5000);
      await observeNativeInput(first);
      await first.locator("#keys").focus();
      await first.keyboard.press("Enter");
      await first.keyboard.press("Space");
      await until(() =>
        first.evaluate(
          () =>
            window.inputReceipts.filter(
              (event) => event.type === "keydown" && event.trusted,
            ).length === 2,
        ),
      );
      assert.deepEqual(
        await first.evaluate(() =>
          window.inputReceipts
            .filter((event) => event.type === "keydown")
            .map((event) => event.key),
        ),
        ["Enter", " "],
      );
      await assertNativeKeys(first);
      await first.locator("#scroll").hover();
      await first.mouse.wheel(0, 200);
      await until(() =>
        first.evaluate(
          () =>
            document.querySelector("#scroll").scrollTop > 0 &&
            window.inputReceipts.some(
              (event) => event.type === "wheel" && event.trusted,
            ),
        ),
      );
      await photographTaskPanel({
        page: first,
        panel: first.getByRole("region", { name: "Parallel task sessions" }),
        prefix: "provider-free-panel",
        assertInViewport: (row) => expect(row).toBeInViewport({ ratio: 1 }),
        capture: (name) =>
          first.screenshot({ path: path.join(evidence, name + ".png") }),
      });
      await assertHeadlessElectron(app);
      fs.writeFileSync(
        controlFile,
        JSON.stringify({ ...control, armed: true }),
        { mode: 0o600 },
      );
      try {
        await first.evaluate(() => {
          window.__resolved = false;
          window.__pending = window.setup
            .close("setup-parent-1")
            .then((value) => {
              window.__resolved = true;
              return value;
            });
        });
        await until(() => rows().some((row) => row.event === "gate-held"));
        assert.deepEqual(
          await app.evaluate(() => globalThis.__setup.closeCalls),
          ["setup-parent-1"],
        );
        assert.equal(await first.evaluate(() => window.__resolved), false);
      } finally {
        fs.writeFileSync(releaseFile, "release\n", { mode: 0o600 });
      }
      assert.deepEqual(await first.evaluate(() => window.__pending), {
        ok: true,
        data: { runtimeId: "setup-parent-1", fixture: "provider-free" },
      });
      assert.deepEqual(
        await first.evaluate(() => window.setup.close("setup-parent-2")),
        {
          ok: true,
          data: { runtimeId: "setup-parent-2", fixture: "provider-free" },
        },
      );
      assert.deepEqual(
        await first.evaluate(() => window.setup.archive("setup-workspace")),
        {
          ok: true,
          data: { workspaceId: "setup-workspace", fixture: "provider-free" },
        },
      );
      const events = rows();
      assert.equal(events.filter((r) => r.event === "gate-held").length, 1);
      assert.equal(events.filter((r) => r.event === "gate-released").length, 1);
      assert.equal(
        events.filter((r) => r.event === "close-succeeded").length,
        2,
      );
      assert.equal(
        events.filter((r) => r.event === "archive-invoked").length,
        1,
      );
      assert.equal(
        events.some((r) =>
          ["gate-timeout", "control-invalid"].includes(r.event),
        ),
        false,
      );
      const held = events.find((r) => r.event === "gate-held");
      const released = events.find((r) => r.event === "gate-released");
      assert.equal(held.responseSha256, released.responseSha256);
      assert.equal(held.runtimeId, released.runtimeId);
      const electronVersion = await app.evaluate(
        () => process.versions.electron,
      );
      const reopened = await relaunch();
      assert.deepEqual(reopened.interruption.receipt, {
        kind: "controlled-crash",
        code: null,
        signal: "SIGKILL",
      });
      child = reopened.app.process();
      const second = await reopened.app.firstWindow();
      second.setDefaultTimeout(5000);
      await second.waitForLoadState("domcontentloaded", { timeout: 15000 });
      await observeNativeInput(second);
      await second.locator("#keys").focus();
      await second.keyboard.press("Enter");
      await second.keyboard.press("Space");
      await assertNativeKeys(second);
      await photographTaskPanel({
        page: second,
        panel: second.getByRole("region", { name: "Parallel task sessions" }),
        prefix: "provider-free-relaunch-panel",
        assertInViewport: (row) => expect(row).toBeInViewport({ ratio: 1 }),
        capture: (name) =>
          second.screenshot({ path: path.join(evidence, name + ".png") }),
      });
      const afterRelaunch = await assertHeadlessElectron(reopened.app);
      return {
        headless,
        afterRelaunch,
        controlledInterruption: reopened.interruption,
        nativeInput: {
          trustedEnterSpace: true,
          trustedWheelAndDisplacement: true,
        },
        bareElectronIPCExercised: true,
        originalHandlerCompletedBeforeHold: true,
        unchangedReplyAfterRelease: true,
        oneShot: true,
        archiveForwardedNotBlocked: true,
        electronVersion,
        pid: child.pid,
      };
    },
  });
  assert.equal(child.exitCode, 0);
  assert.equal(child.signalCode, null);
  assert.deepEqual(launchProofInputHashes(repo), inputs);
  assert.deepEqual(
    distributionHashes(path.join(repo, "dist"), { optional: true }),
    distHashes,
  );
  assert.deepEqual(
    {
      head: git("rev-parse", "HEAD"),
      dirty:
        git("status", "--porcelain=v1", "--untracked-files=all").length > 0,
      statusSha256: createHash("sha256")
        .update(git("status", "--porcelain=v1", "--untracked-files=all"))
        .digest("hex"),
    },
    repository,
  );
  assert.equal(fs.readFileSync(env.PD_ACCEPT_HEADLESS_AUDIT, "utf8"), "");
  result.headlessChecks = {
    windowsHidden: true,
    // Descriptor/installation checks above, not a claim that a real native
    // dialog was attempted. Blocking behavior is exercised by offline mocks.
    nativeDialogGuardsInstalled: true,
    nativeInputDelivery: true,
  };
  result.outcome = "passed";
  result.finishedAt = new Date().toISOString();
  // A runtime-consumable proof must pass the same strict consumer used before
  // authenticated flow configuration. Dirty or unbuilt standalone proofs stay
  // supported, but cannot be consumed by that clean, built runtime contract.
  if (!repository.dirty && distHashes !== null)
    validateProviderFreeProof(result, {
      expectedHead: repository.head,
      expectedDistributionHashes: distHashes,
      expectedInputHashes: inputs,
      now: Date.parse(result.finishedAt),
      maxAgeMs: 0,
    });
} catch (error) {
  result.outcome = "failed";
  process.exitCode = 1;
  fs.writeFileSync(
    path.join(privateRoot, "failure-details.json"),
    JSON.stringify(privateFailureDetails(error), null, 2),
    { mode: 0o600, flag: "wx" },
  );
}
result.finishedAt ??= new Date().toISOString();
fs.writeFileSync(receipt, JSON.stringify(result, null, 2) + "\n", {
  mode: 0o600,
  flag: "wx",
});
process.stdout.write(
  JSON.stringify({
    outcome: result.outcome,
    providerFree: true,
    acceptanceEvidence: false,
  }) + "\n",
);
