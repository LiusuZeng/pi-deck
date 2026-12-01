import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { profileHashes } from "./profile-admission.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const runtimeSource = fs.readFileSync(
  path.join(here, "parallel-runtime.mjs"),
  "utf8",
);

function sourceFunction(start, end) {
  const first = runtimeSource.indexOf(start);
  const last = runtimeSource.indexOf(end, first);
  assert(first >= 0 && last > first, `could not extract ${start}`);
  return runtimeSource.slice(first, last);
}

function completionCallback() {
  const source = sourceFunction(
    "function completeProfileAdmission(value) {",
    "\nasync function assertPostflight",
  );
  return new Function(
    "profileHashes",
    `let admissionComplete = false;
     ${source}
     return (value) => {
       completeProfileAdmission(value);
       return admissionComplete;
     };`,
  )(profileHashes);
}

function postflightCallback() {
  const source = sourceFunction(
    "async function assertPostflight(value) {",
    "\nexport function assertIsolatedProfile",
  ).replace("async function assertPostflight", "async function");
  return new Function(
    "assertPinnedCheckout",
    "sha256",
    "readFileSync",
    "profileHashes",
    "isDeepStrictEqual",
    "versionThroughObserver",
    `return (${source});`,
  )(
    () => {},
    (value) => value,
    (value) => value,
    profileHashes,
    isDeepStrictEqual,
    async () => {
      throw new Error("version probe must not run after rejected admission");
    },
  );
}

function mainCallback(ports) {
  const source = sourceFunction(
    "async function main() {",
    "\n\nasync function run() {",
  )
    .replace("async function main", "async function isolatedMain")
    .replace("await run();", "await run(() => { admissionComplete = true; });");
  return new Function(
    "ports",
    "path",
    `return async (state) => {
       let evidence = state.evidence;
       let summary = state.summary;
       let stage = state.stage;
       let context = state.context;
       let acceptanceFlow = state.acceptanceFlow;
       let admissionComplete = state.admissionComplete;
       const run = async (admit) => ports.run(admit);
       const captureFailure = ports.captureFailure;
       const closeOwnedElectron = ports.closeOwnedElectron;
       const assertPostflight = ports.assertPostflight;
       const listArtifactHashes = ports.listArtifactHashes;
       const privateFailureDetails = ports.privateFailureDetails;
       const writeFileSync = ports.writeFileSync;
       ${source}
       await isolatedMain();
       return { summary, stage };
     };`,
  )(ports, path);
}

function syntheticProfile(root) {
  const agentDir = path.join(root, "agent");
  fs.mkdirSync(agentDir, { mode: 0o700 });
  fs.writeFileSync(
    path.join(agentDir, "auth.json"),
    '{"token":"synthetic"}\n',
    {
      mode: 0o600,
    },
  );
  fs.writeFileSync(
    path.join(agentDir, "settings.json"),
    '{"theme":"light"}\n',
    {
      mode: 0o600,
    },
  );
  return agentDir;
}

test("runtime profile baseline and postflight use strict admission hashes", async () => {
  assert.doesNotMatch(runtimeSource, /hashOptionalFile|profileSettings/);
  assert.equal(
    [...runtimeSource.matchAll(/\bprofileHashes\(/g)].length,
    2,
    "only the runtime baseline and postflight may snapshot the caller profile",
  );
  assert(
    runtimeSource.indexOf("await acceptanceFlow?.configure?.(") <
      runtimeSource.indexOf("completeProfileAdmission(context);"),
    "profile baseline must follow configure admission",
  );

  const root = fs.mkdtempSync(path.join(os.tmpdir(), "runtime-profile-"));
  try {
    const agentDir = syntheticProfile(root);
    const baseline = {};
    assert.equal(completionCallback()({ agentDir, baseline }), true);
    assert.deepEqual(baseline.profileHashes, profileHashes(agentDir));

    const external = path.join(root, "external-settings.json");
    fs.writeFileSync(external, '{"theme":"external"}\n', { mode: 0o600 });
    fs.rmSync(path.join(agentDir, "settings.json"));
    fs.symlinkSync(external, path.join(agentDir, "settings.json"));

    assert.throws(
      () => completionCallback()({ agentDir, baseline: {} }),
      /PARALLEL_PROFILE_SETTINGS_NOT_REGULAR/,
    );
    await assert.rejects(
      postflightCallback()({
        repo: "repo",
        expectedHead: "head",
        packageJson: "package",
        mainEntry: "main",
        manifest: "manifest",
        pi: "pi",
        agentDir,
        baseline: {
          mainEntrySha256: "main",
          buildManifestSha256: "manifest",
          piEntrySha256: "pi",
          profileHashes: baseline.profileHashes,
        },
      }),
      /PARALLEL_PROFILE_SETTINGS_NOT_REGULAR/,
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("main skips provider and flow postflight after rejected admission", async () => {
  let cleanupCalls = 0;
  let captureCalls = 0;
  let versionPostflightCalls = 0;
  let flowPostflightCalls = 0;
  let diagnosticError;
  const rejected = new Error("PARALLEL_PROFILE_SETTINGS_NOT_REGULAR");
  const originalExitCode = process.exitCode;
  try {
    const result = await mainCallback({
      run: async () => {
        throw rejected;
      },
      captureFailure: async () => {
        captureCalls += 1;
      },
      closeOwnedElectron: async () => {
        cleanupCalls += 1;
      },
      assertPostflight: async () => {
        versionPostflightCalls += 1;
      },
      listArtifactHashes: () => ({}),
      privateFailureDetails: (error) => {
        diagnosticError = error;
        return { message: error.message };
      },
      writeFileSync: () => {},
    })({
      evidence: "/synthetic-evidence",
      stage: "preflight",
      context: {},
      admissionComplete: false,
      acceptanceFlow: {
        postflight: async () => {
          flowPostflightCalls += 1;
        },
      },
    });

    assert.equal(cleanupCalls, 1, "cleanup still runs");
    assert.equal(captureCalls, 1, "the original failure is captured");
    assert.equal(
      versionPostflightCalls,
      0,
      "provider version postflight is gated",
    );
    assert.equal(flowPostflightCalls, 0, "flow postflight is gated");
    assert.equal(diagnosticError, rejected, "the original failure is retained");
    assert.equal(
      result.summary.outcome,
      "failed",
      "failure is never relabeled",
    );
  } finally {
    process.exitCode = originalExitCode;
  }
});

test("main retains provider and flow postflight for admitted runs", async () => {
  let cleanupCalls = 0;
  let versionPostflightCalls = 0;
  let flowPostflightCalls = 0;
  const result = await mainCallback({
    run: async (admit) => {
      admit();
    },
    captureFailure: async () => {
      throw new Error("capture is only expected after a failed run");
    },
    closeOwnedElectron: async () => {
      cleanupCalls += 1;
    },
    assertPostflight: async () => {
      versionPostflightCalls += 1;
    },
    listArtifactHashes: () => ({}),
    privateFailureDetails: () => {
      throw new Error("no failure diagnostic is expected");
    },
    writeFileSync: () => {},
  })({
    evidence: "/synthetic-evidence",
    summary: {},
    stage: "preflight",
    context: {},
    admissionComplete: false,
    acceptanceFlow: {
      postflight: async () => {
        flowPostflightCalls += 1;
      },
    },
  });

  assert.equal(cleanupCalls, 1);
  assert.equal(versionPostflightCalls, 1);
  assert.equal(flowPostflightCalls, 1);
  assert.equal(result.summary.outcome, "passed");
});
