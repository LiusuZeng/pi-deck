import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { EventEmitter } from "node:events";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  assertPassedProof,
  createEvidenceRoot,
  parseCliArgs,
  repositoryRoot,
  runAcceptance,
  runChildStage,
} from "./cli.mjs";

const head = "a".repeat(40);
const hash = "b".repeat(64);

function parallelArgs(extra = [], command = "parallel") {
  return [
    command,
    "--pi",
    "/private/pi",
    "--allow-provider",
    "--agent-dir",
    "/private/profile",
    "--expected-head",
    head,
    "--expected-pi-version",
    "1.2.3",
    "--expected-pi-sha256",
    hash,
    ...extra,
  ];
}

function temporaryDirectory(t) {
  const directory = mkdtempSync(path.join(os.tmpdir(), "pi-deck-cli-test-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
}

test("help and no arguments return usage without entering a release flow", () => {
  const cli = path.join(
    repositoryRoot,
    "scripts",
    "release-acceptance",
    "cli.mjs",
  );
  for (const args of [[], ["--help"], ["proof", "--help"]]) {
    const output = execFileSync(process.execPath, [cli, ...args], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    assert.match(output, /^Usage:/);
  }
});

test("strict parser accepts only the maintained command contracts", () => {
  assert.deepEqual(parseCliArgs([]), { help: true });
  assert.deepEqual(parseCliArgs(["proof", "--help"]), { help: true });
  assert.deepEqual(parseCliArgs(["proof", "--evidence", "/private/out"]), {
    command: "proof",
    evidenceBase: "/private/out",
  });
  const parsed = parseCliArgs(parallelArgs(["--evidence", "/private/out"]));
  assert.equal(parsed.command, "parallel");
  assert.equal(parseCliArgs(parallelArgs([], "sm016")).command, "sm016");
  assert.equal(parsed.expectedHead, head);
  assert.equal(parsed.expectedPiSha256, hash);

  for (const values of [
    ["proof", "--unknown"],
    ["proof", "--evidence"],
    ["proof", "--evidence", "/one", "--evidence", "/two"],
    ["parallel", "--allow-provider"],
    parallelArgs(["--allow-provider"]),
    parallelArgs(["unexpected"]),
    parallelArgs(["--expected-head", "not-a-sha"]),
  ])
    assert.throws(() => parseCliArgs(values), /RELEASE_CLI_USAGE/);
});

test("evidence roots are fresh, owner-only, and cannot be inside the checkout", (t) => {
  const base = temporaryDirectory(t);
  const first = createEvidenceRoot({ evidenceBase: base });
  const second = createEvidenceRoot({ evidenceBase: base });
  assert.notEqual(first, second);
  assert.equal(lstatSync(first).mode & 0o777, 0o700);
  assert.equal(lstatSync(path.join(first, "private")).mode & 0o777, 0o700);
  assert.throws(
    () => createEvidenceRoot({ evidenceBase: repositoryRoot }),
    /RELEASE_CLI_EVIDENCE_INSIDE_REPOSITORY/,
  );
  const privateRepo = path.join(base, "repo");
  const inside = path.join(privateRepo, "new", "evidence");
  mkdirSync(privateRepo);
  assert.throws(
    () => createEvidenceRoot({ evidenceBase: inside, repo: privateRepo }),
    /RELEASE_CLI_EVIDENCE_INSIDE_REPOSITORY/,
  );
  assert.equal(existsSync(inside), false);
});

test("child launcher uses Node, a new session, and exclusive private files", async (t) => {
  const root = temporaryDirectory(t);
  mkdirSync(path.join(root, "private"), { mode: 0o700 });
  let call;
  const spawnImpl = (command, args, options) => {
    call = { command, args, options };
    const child = new EventEmitter();
    queueMicrotask(() => child.emit("close", 0, null));
    return child;
  };
  await runChildStage({
    name: "fixture",
    script: "/private/stage.mjs",
    args: ["--one", "two"],
    root,
    spawnImpl,
    env: { SAFE: "1" },
  });
  assert.equal(call.command, process.execPath);
  assert.deepEqual(call.args, ["/private/stage.mjs", "--one", "two"]);
  assert.equal(call.options.detached, true);
  assert.equal(call.options.shell, false);
  assert.deepEqual(call.options.stdio.slice(0, 1), ["ignore"]);
  assert.equal(call.options.cwd, repositoryRoot);
  assert.deepEqual(call.options.env, { SAFE: "1" });
  for (const name of ["fixture.stdout.log", "fixture.stderr.log"])
    assert.equal(
      lstatSync(path.join(root, "private", name)).mode & 0o777,
      0o600,
    );

  await assert.rejects(
    runChildStage({
      name: "exit",
      script: "/private/stage.mjs",
      args: [],
      root,
      spawnImpl: () => {
        const child = new EventEmitter();
        queueMicrotask(() => child.emit("close", 7, null));
        return child;
      },
    }),
    (error) =>
      error.message === "RELEASE_CLI_EXIT_EXIT_7" && error.exitCode === 7,
  );
  await assert.rejects(
    runChildStage({
      name: "signal",
      script: "/private/stage.mjs",
      args: [],
      root,
      spawnImpl: () => {
        const child = new EventEmitter();
        queueMicrotask(() => child.emit("close", null, "SIGTERM"));
        return child;
      },
    }),
    /RELEASE_CLI_SIGNAL_SIGNALED/,
  );
  await assert.rejects(
    runChildStage({
      name: "spawn-error",
      script: "/private/stage.mjs",
      args: [],
      root,
      spawnImpl: () => {
        const child = new EventEmitter();
        queueMicrotask(() => child.emit("error", new Error("private detail")));
        return child;
      },
    }),
    /RELEASE_CLI_SPAWN-ERROR_SPAWN_FAILED/,
  );
});

test("parallel stages are ordered and append allow-provider only for the internal parser", async (t) => {
  const root = temporaryDirectory(t);
  const calls = [];
  const parsed = parseCliArgs(parallelArgs());
  await runAcceptance(parsed, {
    assertPlatform: () => {},
    assertEnvironment: () => {},
    validateCheckout: (value) => assert.equal(value, head),
    createEvidence: () => root,
    runStage: async (spec) => calls.push(spec),
    verifyProof: (value) => path.join(value, "proof", "proof.json"),
  });
  assert.deepEqual(
    calls.map((call) => call.name),
    ["build-validation", "provider-free-proof", "parallel-live"],
  );
  assert.deepEqual(calls[0].args, ["--validate-only", "--deep"]);
  assert.deepEqual(calls[1].args, [repositoryRoot, path.join(root, "proof")]);
  assert.equal(calls[2].args.at(-1), "--allow-provider");
  assert.deepEqual(calls[2].args.slice(-3), [
    "--setup-proof",
    path.join(root, "proof", "proof.json"),
    "--allow-provider",
  ]);
});

test("SM-016 uses the same mandatory build and provider-free proof stages", async (t) => {
  const root = temporaryDirectory(t);
  const calls = [];
  await runAcceptance(parseCliArgs(parallelArgs([], "sm016")), {
    assertPlatform: () => {},
    assertEnvironment: () => {},
    validateCheckout: (value) => assert.equal(value, head),
    createEvidence: () => root,
    runStage: async (spec) => calls.push(spec),
    verifyProof: () => path.join(root, "proof", "proof.json"),
  });
  assert.deepEqual(
    calls.map((call) => call.name),
    ["build-validation", "provider-free-proof", "sm016-live"],
  );
  assert.equal(calls[2].args.at(-1), "--allow-provider");
  assert.equal(
    calls[2].args[calls[2].args.indexOf("--evidence") + 1],
    path.join(root, "sm016"),
  );
});

test("a preflight failure prevents the provider-enabled harness", async (t) => {
  const root = temporaryDirectory(t);
  const calls = [];
  await assert.rejects(
    runAcceptance(parseCliArgs(parallelArgs()), {
      assertPlatform: () => {},
      assertEnvironment: () => {},
      validateCheckout: () => {},
      createEvidence: () => root,
      runStage: async (spec) => {
        calls.push(spec.name);
        if (spec.name === "provider-free-proof")
          throw new Error("RELEASE_CLI_PROVIDER_FREE_PROOF_EXIT_1");
      },
      verifyProof: () => {
        throw new Error("should not verify");
      },
    }),
    /PROVIDER_FREE_PROOF_EXIT_1/,
  );
  assert.deepEqual(calls, ["build-validation", "provider-free-proof"]);
});

test("proof ignores only CI's Pi binary while auth and fixture overrides stay fail-closed", async () => {
  const environment = { PI_DECK_PI_BINARY: "/ci/pi", SAFE: "1" };
  const calls = [];
  const deps = {
    environment,
    assertPlatform: () => {},
    createEvidence: () => "/private/output",
    runStage: async (spec) => calls.push(spec),
    verifyProof: () => "/private/output/proof/proof.json",
  };
  await runAcceptance(parseCliArgs(["proof"]), deps);
  assert.deepEqual(calls[0].env, { SAFE: "1" });
  assert.equal(
    environment.PI_DECK_PI_BINARY,
    "/ci/pi",
    "caller environment is not mutated",
  );
  await assert.rejects(
    runAcceptance(parseCliArgs(parallelArgs()), deps),
    /INHERITED_TEST_OR_ROUTING_ENV/,
  );
  await assert.rejects(
    runAcceptance(parseCliArgs(parallelArgs([], "sm016")), deps),
    /INHERITED_TEST_OR_ROUTING_ENV/,
  );
  for (const name of [
    "PI_DECK_E2E_HIDE_WINDOWS",
    "PI_DECK_TEST_FAKE",
    "NODE_OPTIONS",
  ])
    await assert.rejects(
      runAcceptance(parseCliArgs(["proof"]), {
        ...deps,
        environment: { ...environment, [name]: "1" },
      }),
      /INHERITED_TEST_OR_ROUTING_ENV/,
    );
});

test("proof receipts require a regular passed outcome", (t) => {
  const root = temporaryDirectory(t);
  const proofDir = path.join(root, "proof");
  mkdirSync(proofDir);
  const proof = path.join(proofDir, "proof.json");
  writeFileSync(proof, JSON.stringify({ outcome: "passed" }));
  chmodSync(proof, 0o600);
  assert.equal(assertPassedProof(root), proof);
  writeFileSync(proof, JSON.stringify({ outcome: "failed" }));
  assert.throws(() => assertPassedProof(root), /RELEASE_CLI_PROOF_NOT_PASSED/);
  writeFileSync(proof, "not json");
  assert.throws(() => assertPassedProof(root), /RELEASE_CLI_PROOF_INVALID/);
  assert.equal(readFileSync(proof, "utf8"), "not json");
});
