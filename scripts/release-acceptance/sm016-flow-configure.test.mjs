import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { makeFlow } from "./sm016-live-harness.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, "..", "..");

function syntheticProfile(root) {
  const profile = path.join(root, "profile");
  fs.mkdirSync(profile, { mode: 0o700 });
  fs.writeFileSync(path.join(profile, "auth.json"), '{"token":"synthetic"}\n', {
    mode: 0o600,
  });
  fs.writeFileSync(path.join(profile, "settings.json"), '{"theme":"light"}\n', {
    mode: 0o600,
  });
  return profile;
}

test("SM-016 makeFlow.configure creates admitProfile's required run directory", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sm016-flow-configure-"));
  try {
    const evidence = path.join(root, "evidence");
    const privateRoot = path.join(evidence, "private");
    fs.mkdirSync(privateRoot, { recursive: true, mode: 0o700 });
    const flow = makeFlow({ configurationOnly: true });
    flow.configure({
      context: {
        agentDir: syntheticProfile(root),
        setupProofPath: path.join(root, "proof.json"),
      },
      launchEnv: {},
      evidence,
      privateRoot,
    });
    assert.equal(
      fs.statSync(path.join(privateRoot, "agent")).isDirectory(),
      true,
    );
    assert.equal(
      fs.statSync(path.join(privateRoot, "agent", "auth.json")).mode & 0o777,
      0o600,
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("actual flow configuration is required to install the bare-Electron archive boundary", async () => {
  const { runArchiveEntryPointProof } =
    await import("./sm016-archive-gate-integration.mjs");
  for (const flow of ["parallel", "sm016"])
    await runArchiveEntryPointProof({ repo, flow });
  await assert.rejects(
    runArchiveEntryPointProof({
      repo,
      flow: "sm016",
      omitSetup: true,
      requireInstallation: true,
    }),
    /real flow setup did not install the preload gate/,
  );
});
