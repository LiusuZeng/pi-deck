#!/usr/bin/env node
/**
 * Credential-free bare-Electron proof for the real acceptance-flow configure
 * entry points. It never loads Pi Deck, Pi, a provider, or a caller profile.
 */
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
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
  const { env } = environment.createProviderFreeEnvironment({
    evidence,
    privateRoot,
    controlFile: path.join(privateRoot, "unused-control.json"),
    auditFile: path.join(evidence, "unused-audit.jsonl"),
    headlessAuditFile: path.join(evidence, "headless-policy-audit.jsonl"),
  });
  const archiveSetup = omitSetup ? () => undefined : undefined;
  const configuredFlow = harness.makeFlow({
    configurationOnly: true,
    ...(archiveSetup ? { archiveSetup } : {}),
  });
  const configured = configuredFlow.configure({
    context: {
      agentDir: sourceProfile,
      setupProofPath: path.join(root, "unused-proof.json"),
    },
    launchEnv: env,
    evidence,
    privateRoot,
  });
  assert.equal(env.PI_CODING_AGENT_DIR, path.join(privateRoot, "agent"));
  if (omitSetup) {
    delete env.PD_ACCEPT_ARCHIVE_CONTROL;
    delete env.PD_ACCEPT_ARCHIVE_AUDIT;
  }
  assert.deepEqual(
    readFileSync(path.join(privateRoot, "agent", "settings.json")),
    readFileSync(path.join(sourceProfile, "settings.json")),
  );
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
