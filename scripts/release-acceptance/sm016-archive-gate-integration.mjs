#!/usr/bin/env node
/**
 * Credential-free bare-Electron proof for the real acceptance-flow configure
 * entry points. It never loads Pi Deck, Pi, a provider, or a caller profile.
 */
import assert from "node:assert/strict";
import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));

export async function runArchiveEntryPointProof({
  repo,
  flow,
  omitSetup = false,
  requireInstallation = true,
}) {
  if (!repo || !["parallel", "sm016"].includes(flow))
    throw new Error("SM016_ARCHIVE_INTEGRATION_USAGE");
  const tooling = path.join(repo, "scripts", "release-acceptance");
  const runtime = await import(
    pathToFileURL(path.join(tooling, "parallel-runtime.mjs")).href
  );
  const launcher = await import(
    pathToFileURL(path.join(tooling, "electron-launch.mjs")).href
  );
  const environment = await import(
    pathToFileURL(path.join(tooling, "provider-free-environment.mjs")).href
  );
  const harness = await import(
    pathToFileURL(
      path.join(
        tooling,
        flow === "parallel"
          ? "parallel-live-harness.mjs"
          : "sm016-live-harness.mjs",
      ),
    ).href
  );
  const root = mkdtempSync(path.join(os.tmpdir(), `sm016-${flow}-entry-`));
  const evidence = path.join(root, "evidence");
  const privateRoot = path.join(evidence, "private");
  const sourceProfile = path.join(root, "synthetic-profile");
  mkdirSync(sourceProfile, { recursive: true, mode: 0o700 });
  writeFileSync(
    path.join(sourceProfile, "auth.json"),
    '{"token":"synthetic"}\n',
    {
      mode: 0o600,
    },
  );
  writeFileSync(
    path.join(sourceProfile, "settings.json"),
    '{"theme":"light"}\n',
    {
      mode: 0o600,
    },
  );
  mkdirSync(privateRoot, { recursive: true, mode: 0o700 });
  const { env, directories } = environment.createProviderFreeEnvironment({
    evidence,
    privateRoot,
    controlFile: path.join(privateRoot, "unused-control.json"),
    auditFile: path.join(evidence, "unused-audit.jsonl"),
    headlessAuditFile: path.join(evidence, "headless-policy-audit.jsonl"),
  });
  const setupProofPath = path.join(root, "synthetic-prevalidated-proof.json");
  writeFileSync(setupProofPath, '{"synthetic":true}\n', { mode: 0o600 });
  const unusedArchiveSetup = ({ evidence: output, privateRoot: owned }) => ({
    controlFile: path.join(owned, "unused-archive-control.json"),
    auditFile: path.join(output, "unused-archive-audit.jsonl"),
    releaseFile: path.join(owned, "unused-archive.release"),
  });
  const configuredFlow = harness.makeFlow(
    omitSetup ? { archiveSetup: unusedArchiveSetup } : {},
  );
  // The provider-free environment deliberately begins with fixture archive
  // bindings, so clear them before *every* real configure invocation. The
  // default setup boundary must be solely responsible for installing them.
  delete env.PD_ACCEPT_ARCHIVE_CONTROL;
  delete env.PD_ACCEPT_ARCHIVE_AUDIT;
  assert.equal(env.PD_ACCEPT_ARCHIVE_CONTROL, undefined);
  assert.equal(env.PD_ACCEPT_ARCHIVE_AUDIT, undefined);
  const configured = configuredFlow.configure({
    context: {
      repo,
      pi: path.join(root, "synthetic-pi-not-executed"),
      agentDir: sourceProfile,
      expectedHead: "synthetic-prevalidated-head",
      baseline: { head: "synthetic-prevalidated-head" },
      setupProofPath,
      setupProof: {
        finishedAt: new Date(0).toISOString(),
        repository: { distHashes: {} },
      },
    },
    launchEnv: env,
    evidence,
    privateRoot,
    userData: directories.userData,
  });
  assert.equal(env.PI_CODING_AGENT_DIR, path.join(privateRoot, "agent"));
  const archiveControl = path.join(privateRoot, "archive-control.json");
  const archiveAudit = path.join(evidence, "archive-response-audit.jsonl");
  if (omitSetup) {
    assert.equal(env.PD_ACCEPT_ARCHIVE_CONTROL, undefined);
    assert.equal(env.PD_ACCEPT_ARCHIVE_AUDIT, undefined);
    assert.equal(existsSync(archiveControl), false);
    assert.equal(existsSync(archiveAudit), false);
  } else {
    assert.equal(env.PD_ACCEPT_ARCHIVE_CONTROL, archiveControl);
    assert.equal(env.PD_ACCEPT_ARCHIVE_AUDIT, archiveAudit);
    assert.equal(existsSync(archiveControl), true);
    assert.equal(existsSync(archiveAudit), true);
  }
  assert.deepEqual(
    readFileSync(path.join(privateRoot, "agent", "settings.json")),
    readFileSync(path.join(sourceProfile, "settings.json")),
  );
  if (flow === "parallel") {
    const wrapper = path.join(privateRoot, "real-pi-with-probe");
    assert.equal(env.PI_DECK_SM016_PI_TARGET, wrapper);
    assert.equal(existsSync(wrapper), true);
    assert.match(readFileSync(wrapper, "utf8"), /native-parallel-probe\.ts/);
    assert.equal(
      env.PD_ACCEPT_CONTROL,
      path.join(privateRoot, "probe-control.json"),
    );
    assert.equal(
      env.PD_ACCEPT_AUDIT,
      path.join(evidence, "native-probe-audit.jsonl"),
    );
    assert.match(
      readFileSync(path.join(directories.userData, "settings.json"), "utf8"),
      /"maxRunningSessions":16/,
    );
  }
  const mainEntry = path.join(tooling, "electron-setup-fixture.cjs");
  const observation = await runtime.withProviderFreeElectron({
    repo,
    mainEntry,
    env,
    privateRoot,
    inspect: async (app) => {
      const page = await app.firstWindow();
      await page.waitForLoadState("domcontentloaded", { timeout: 15_000 });
      const installed = await app.evaluate(
        () => globalThis.__PI_DECK_ARCHIVE_RESPONSE_GATE_INSTALLED__ === true,
      );
      assert.equal(
        installed,
        requireInstallation,
        "the real flow setup did not install the preload gate",
      );
      const close = await page.evaluate(() =>
        window.setup.close("setup-parent-1"),
      );
      const archive = await page.evaluate(() =>
        window.setup.archive("setup-workspace"),
      );
      assert.deepEqual(close, {
        ok: true,
        data: { runtimeId: "setup-parent-1", fixture: "provider-free" },
      });
      assert.deepEqual(archive, {
        ok: true,
        data: { workspaceId: "setup-workspace", fixture: "provider-free" },
      });
      return { installed, close, archive };
    },
  });
  return { flow, omitSetup, configured: Boolean(configured), observation };
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const [repo, flow, mode] = process.argv.slice(2);
  const result = await runArchiveEntryPointProof({
    repo,
    flow,
    omitSetup: mode === "omitted",
  });
  process.stdout.write(`${JSON.stringify({ outcome: "passed", ...result })}\n`);
}
