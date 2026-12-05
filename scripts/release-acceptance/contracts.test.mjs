import assert from "node:assert/strict";
import {
  mkdtempSync,
  mkdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  assertNoTestEnvironment,
  distributionHashes,
  resolveDeveloperTools,
  PROVIDER_FREE_PROOF_SCHEMA_VERSION,
  validateProviderFreeProof,
} from "./contracts.mjs";

test("developer tools resolve only installed binaries and never installation shims", () => {
  const files = new Set([
    "/Developer/usr/bin/python3",
    "/Developer/usr/bin/clang",
  ]);
  const options = {
    env: {},
    selectDirectory: () => "/Developer",
    isExecutable: (file) => files.has(file),
    isDirectory: (file) => file === "/Developer/SDKs/MacOSX.sdk",
  };
  assert.deepEqual(resolveDeveloperTools(options), {
    python: "/Developer/usr/bin/python3",
    compiler: "/Developer/usr/bin/clang",
    sdk: "/Developer/SDKs/MacOSX.sdk",
  });
  assert.throws(
    () => resolveDeveloperTools({ ...options, isDirectory: () => false }),
    /DEVELOPER_TOOLS_REQUIRED/,
  );
  files.delete("/Developer/usr/bin/clang");
  files.add("/Developer/Toolchains/XcodeDefault.xctoolchain/usr/bin/clang");
  assert.match(
    resolveDeveloperTools(options).compiler,
    /Toolchains\/XcodeDefault/,
  );
  files.delete("/Developer/usr/bin/python3");
  assert.throws(
    () => resolveDeveloperTools(options),
    /DEVELOPER_TOOLS_REQUIRED/,
  );
  assert.throws(
    () =>
      resolveDeveloperTools({
        ...options,
        selectDirectory: () => {
          throw new Error("not installed");
        },
      }),
    /DEVELOPER_TOOLS_REQUIRED/,
  );
});

const head = "a".repeat(40);
const dist = { "main/app.js": "b".repeat(64) };
const inputs = { "release-acceptance/contracts.mjs": "c".repeat(64) };
const now = Date.parse("2026-12-01T12:00:00.000Z");

function archiveEntryPointProofs() {
  const observation = {
    installed: true,
    close: {
      ok: true,
      data: { runtimeId: "setup-parent-1", fixture: "provider-free" },
    },
    archive: {
      ok: true,
      data: { workspaceId: "setup-workspace", fixture: "provider-free" },
    },
  };
  return [
    { flow: "parallel", omitSetup: false, configured: true, observation },
    {
      flow: "sm016",
      omitSetup: false,
      configured: true,
      observation: structuredClone(observation),
    },
    { flow: "sm016", omittedSetupRejected: true },
  ];
}

function proof() {
  return {
    schemaVersion: PROVIDER_FREE_PROOF_SCHEMA_VERSION,
    outcome: "passed",
    repository: {
      head,
      dirty: false,
      statusSha256:
        "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
      distHashes: structuredClone(dist),
    },
    inputHashes: structuredClone(inputs),
    providerFree: true,
    acceptanceEvidence: false,
    productionAppLoaded: false,
    appValidationClaimed: false,
    archiveEntryPointProofs: archiveEntryPointProofs(),
    headlessChecks: {
      windowsHidden: true,
      nativeDialogGuardsInstalled: true,
      nativeInputDelivery: true,
    },
    detachedSession: { pid: 123, sid: 123, pgid: 123 },
    startedAt: "2026-12-01T11:59:00.000Z",
    finishedAt: "2026-12-01T11:59:30.000Z",
  };
}

function validate(value) {
  return validateProviderFreeProof(value, {
    expectedHead: head,
    expectedDistributionHashes: dist,
    expectedInputHashes: inputs,
    now,
  });
}

test("proof claims installed dialog guards, never an unexercised real dialog rejection", () => {
  const value = proof();
  delete value.headlessChecks.nativeDialogGuardsInstalled;
  value.headlessChecks.nativeDialogsBlocked = true;
  assert.throws(() => validate(value));
  const uninstalled = proof();
  uninstalled.headlessChecks.nativeDialogGuardsInstalled = false;
  assert.throws(() => validate(uninstalled));
});

test("provider-free proof binds exact head, distribution, and inputs", () => {
  assert.strictEqual(validate(proof()).outcome, "passed");
  for (const mutate of [
    (value) => (value.repository.head = "e".repeat(40)),
    (value) => (value.repository.distHashes["main/app.js"] = "e".repeat(64)),
    (value) =>
      (value.inputHashes["release-acceptance/contracts.mjs"] = "e".repeat(64)),
  ]) {
    const value = proof();
    mutate(value);
    assert.throws(() => validate(value));
  }
});

test("provider-free proof requires positive and negative real archive setup evidence", () => {
  assert.strictEqual(validate(proof()).outcome, "passed");
  for (const mutate of [
    (value) => delete value.archiveEntryPointProofs,
    (value) => (value.archiveEntryPointProofs = []),
    (value) => value.archiveEntryPointProofs.pop(),
    (value) => (value.archiveEntryPointProofs[0].flow = "sm016"),
    (value) => (value.archiveEntryPointProofs[1].configured = false),
    (value) => (value.archiveEntryPointProofs[1].observation.installed = false),
    (value) =>
      (value.archiveEntryPointProofs[0].observation.close.data.runtimeId =
        "other-parent"),
    (value) => delete value.archiveEntryPointProofs[0].observation.archive,
    (value) => (value.archiveEntryPointProofs[2].omittedSetupRejected = false),
    (value) => (value.archiveEntryPointProofs[2].unexpected = true),
  ]) {
    const value = proof();
    mutate(value);
    assert.throws(() => validate(value));
  }
});

test("provider-free proof rejects absent, stale, and non-production claims", () => {
  for (const mutate of [
    (value) => delete value.repository.distHashes,
    (value) => delete value.inputHashes,
    (value) => (value.finishedAt = "2026-12-01T11:00:00.000Z"),
    (value) => (value.outcome = "failed"),
    (value) => (value.providerFree = false),
    (value) => (value.acceptanceEvidence = true),
    (value) => (value.productionAppLoaded = true),
    (value) => (value.appValidationClaimed = true),
    (value) => (value.headlessChecks.windowsHidden = false),
    (value) => (value.detachedSession.pgid = 99),
    (value) => (value.repository.dirty = true),
    (value) => (value.repository.statusSha256 = "e".repeat(64)),
  ]) {
    const value = proof();
    mutate(value);
    assert.throws(() => validate(value));
  }
});

test("distribution hashes reject symlinks and support optional missing roots", () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "pi-deck-contracts-"));
  try {
    assert.equal(
      distributionHashes(path.join(root, "missing"), { optional: true }),
      null,
    );
    mkdirSync(path.join(root, "dist", "main"), { recursive: true });
    writeFileSync(path.join(root, "dist", "main", "app.js"), "app");
    assert.deepEqual(Object.keys(distributionHashes(path.join(root, "dist"))), [
      "main/app.js",
    ]);
    symlinkSync("main/app.js", path.join(root, "dist", "linked.js"));
    assert.throws(() => distributionHashes(path.join(root, "dist")), /SYMLINK/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("test, dialog, and fake-routing environment inheritance is refused", () => {
  assert.doesNotThrow(() => assertNoTestEnvironment({ PATH: "/usr/bin" }));
  for (const env of [
    { PI_DECK_E2E_HIDE_WINDOWS: "1" },
    { PI_DECK_TEST_FAKE: "1" },
    { DECK_DELEGATE_FAKE: "1" },
    { NODE_OPTIONS: "--require fake" },
    { ELECTRON_RUN_AS_NODE: "1" },
    { PI_DECK_BACKEND: "fake" },
  ])
    assert.throws(() => assertNoTestEnvironment(env));
});
