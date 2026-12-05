import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { makeFlow } from "./sm016-live-harness.mjs";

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

test("SM-016 postflight invokes the real proof validator rather than an undefined binding", async () => {
  await assert.rejects(makeFlow().postflight({}), /SM016_SETUP_PROOF_INVALID/);
});

test("SM-016 makeFlow.configure creates admitProfile's required run directory", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sm016-flow-configure-"));
  try {
    const evidence = path.join(root, "evidence");
    const privateRoot = path.join(evidence, "private");
    fs.mkdirSync(privateRoot, { recursive: true, mode: 0o700 });
    const setupProofPath = path.join(root, "proof.json");
    fs.writeFileSync(setupProofPath, '{"synthetic":true}\n', { mode: 0o600 });
    const launchEnv = {};
    const flow = makeFlow();
    flow.configure({
      context: {
        agentDir: syntheticProfile(root),
        setupProofPath,
        setupProof: { synthetic: true },
      },
      launchEnv,
      evidence,
      privateRoot,
    });
    assert.equal(
      launchEnv.PD_ACCEPT_ARCHIVE_CONTROL,
      path.join(privateRoot, "archive-control.json"),
    );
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
