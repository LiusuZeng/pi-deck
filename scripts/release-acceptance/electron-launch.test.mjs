import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import {
  acceptanceElectronArgs,
  archiveResponsePreload,
  headlessPreload,
  launchProofInputHashes,
  privateFailureDetails,
} from "./electron-launch.mjs";

test("native preload precedes unchanged main entry instead of using NODE_OPTIONS", () => {
  assert.deepEqual(acceptanceElectronArgs("/portable/dist/main/main.js"), [
    "-r",
    headlessPreload,
    "-r",
    archiveResponsePreload,
    "/portable/dist/main/main.js",
  ]);
  assert.throws(() => acceptanceElectronArgs("relative.js"));
});
test("proof input hashes use logical keys and bind harness, production source, and runtime inputs", () => {
  const repo = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "..",
    "..",
  );
  const inputs = launchProofInputHashes(repo);
  assert.match(
    inputs["release-acceptance/electron-launch.mjs"],
    /^[0-9a-f]{64}$/,
  );
  assert.match(
    inputs["release-acceptance/sm016-process-snapshot.c"],
    /^[0-9a-f]{64}$/,
  );
  for (const name of [
    "archive-entrypoint-setup.mjs",
    "parallel-live-harness.mjs",
    "sm016-live-harness.mjs",
    "sm016-archive-gate-integration.mjs",
  ])
    assert.match(inputs[`release-acceptance/${name}`], /^[0-9a-f]{64}$/);
  assert.match(inputs["production-source/main/main.ts"], /^[0-9a-f]{64}$/);
  assert.match(inputs["production/package.json"], /^[0-9a-f]{64}$/);
  assert.match(inputs["runtime/node"], /^[0-9a-f]{64}$/);
  assert.match(inputs["runtime/electron"], /^[0-9a-f]{64}$/);
  assert.match(inputs["runtime/playwright-core"], /^[0-9a-f]{64}$/);
  assert.equal(
    Object.keys(inputs).some((key) => path.isAbsolute(key)),
    false,
  );
});
test("private exception evidence retains useful bounded diagnostics", () => {
  const error = new Error("fixture failed");
  error.code = "ERR_ASSERTION";
  assert.equal(privateFailureDetails(error).message, "fixture failed");
  assert.equal(privateFailureDetails(error).code, "ERR_ASSERTION");
  assert(privateFailureDetails(error).stack.includes("fixture failed"));
  assert.equal(
    privateFailureDetails({
      message: "x".repeat(10000),
      stack: "x".repeat(20000),
    }).message.length,
    8192,
  );
  assert.equal(
    privateFailureDetails({ stack: "x".repeat(20000) }).stack.length,
    16384,
  );
});
