import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  makeRunEnvironment,
  assertIsolatedProfile,
  prepareEvidenceDirectory,
} from "./parallel-runtime.mjs";

test("normal profiles remain forbidden through a symlinked default directory", (t) => {
  const root = realpathSync(
    mkdtempSync(path.join(os.tmpdir(), "profile-default-")),
  );
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const target = path.join(root, "actual-agent");
  mkdirSync(target);
  mkdirSync(path.join(root, ".pi"));
  symlinkSync(target, path.join(root, ".pi", "agent"));
  assert.throws(
    () => assertIsolatedProfile(target, root),
    /NORMAL_PROFILE_REFUSED/,
  );
  assert.throws(
    () => assertIsolatedProfile(path.join(target, "nested"), root),
    /NORMAL_PROFILE_REFUSED/,
  );
  assert.doesNotThrow(() =>
    assertIsolatedProfile(path.join(root, "actual-agent-isolated"), root),
  );
});

function environment(root, sourceEnv) {
  return makeRunEnvironment({
    pi: path.join(root, "pi"),
    agentDir: path.join(root, "provided-private-agent"),
    observerLog: path.join(root, "evidence", "rpc-observer.jsonl"),
    observerRegistry: path.join(root, "private", "observer.jsonl"),
    allowedTexts: ["controlled acceptance input"],
    project: path.join(root, "private", "project"),
    evidenceRoot: path.join(root, "evidence"),
    privateRoot: path.join(root, "private"),
    appHome: path.join(root, "private", "app-home"),
    userData: path.join(root, "private", "user-data"),
    nativeSessions: path.join(root, "private", "native-sessions"),
    processHelper: {
      path: path.join(root, "private", "snapshot"),
      sha256: "a".repeat(64),
      root: path.join(root, "private"),
    },
    sourceEnv,
  });
}

test("run environment is an allowlist with private home and profile roots", () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "pi-deck-runtime-env-"));
  try {
    const sourceEnv = {
      LANG: "en_US.UTF-8",
      HOME: "/caller/home",
      PATH: "/caller/bin",
      OPENAI_API_KEY: "secret",
      ANTHROPIC_API_KEY: "secret",
      PI_API_KEY: "secret",
      ARBITRARY_PROVIDER_CREDENTIAL: "secret",
      NODE_OPTIONS: "--require /caller/unsafe.js",
      PD_ACCEPT_CONTROL: "/caller/control",
      UNLISTED_VALUE: "must-not-cross-boundary",
    };
    const before = structuredClone(sourceEnv);
    const env = environment(root, sourceEnv);

    assert.deepEqual(sourceEnv, before, "caller environment was mutated");
    assert.equal(env.LANG, "en_US.UTF-8");
    for (const name of [
      "OPENAI_API_KEY",
      "ANTHROPIC_API_KEY",
      "PI_API_KEY",
      "ARBITRARY_PROVIDER_CREDENTIAL",
      "NODE_OPTIONS",
      "PD_ACCEPT_CONTROL",
      "UNLISTED_VALUE",
    ])
      assert.equal(
        env[name],
        undefined,
        `${name} crossed the environment boundary`,
      );
    assert.notEqual(env.HOME, sourceEnv.HOME);
    assert.notEqual(env.PATH, sourceEnv.PATH);

    const privateRoot = path.join(root, "private");
    assert.equal(env.HOME, path.join(privateRoot, "home"));
    assert.equal(env.XDG_CONFIG_HOME, path.join(privateRoot, "config"));
    assert.equal(env.XDG_CACHE_HOME, path.join(privateRoot, "cache"));
    assert.equal(env.XDG_DATA_HOME, path.join(privateRoot, "data"));
    assert.equal(env.TMPDIR, path.join(privateRoot, "tmp"));
    assert.equal(env.TMP, env.TMPDIR);
    assert.equal(env.TEMP, env.TMPDIR);
    assert.deepEqual(env.PATH.split(path.delimiter), [
      path.dirname(process.execPath),
      "/usr/bin",
      "/bin",
      "/usr/sbin",
      "/sbin",
    ]);
    assert.ok(
      !env.PATH.includes("/caller/bin"),
      "never inherit a caller-controlled search path",
    );
    const tools = execFileSync(
      "/bin/sh",
      ["-c", "command -v node; command -v sleep; command -v cat"],
      {
        env,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
        timeout: 1000,
      },
    )
      .trim()
      .split("\n");
    assert.equal(tools[0], process.execPath);
    assert.match(tools[1], /\/sleep$/);
    assert.match(tools[2], /\/cat$/);
    assert.equal(env.PI_DECK_HOME, path.join(privateRoot, "app-home"));
    assert.equal(
      env.PI_CODING_AGENT_DIR,
      path.join(root, "provided-private-agent"),
    );
    assert.equal(
      env.PI_CODING_AGENT_SESSION_DIR,
      path.join(privateRoot, "native-sessions"),
    );
    assert.equal(env.PD_ACCEPT_ROOT, path.join(root, "evidence"));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("inside evidence paths are rejected before directory creation, including symlink ancestors", () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "pi-deck-runtime-path-"));
  try {
    const repo = path.join(root, "checkout");
    const outside = path.join(root, "outside");
    mkdirSync(repo);
    mkdirSync(outside);
    symlinkSync(repo, path.join(outside, "checkout-link"));
    const evidence = path.join(outside, "checkout-link", "new-evidence");

    assert.throws(
      () => prepareEvidenceDirectory(evidence, repo),
      /EVIDENCE_INSIDE_REPOSITORY/,
    );
    assert.equal(existsSync(evidence), false, "rejected path was created");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a trusted outside base gets a fresh private run directory", () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "pi-deck-runtime-path-"));
  try {
    const repo = path.join(root, "checkout");
    const evidence = path.join(root, "evidence");
    mkdirSync(repo);

    const first = prepareEvidenceDirectory(evidence, repo);
    const second = prepareEvidenceDirectory(evidence, repo);
    assert.notEqual(first, second);
    assert.equal(path.dirname(first), realpathSync(evidence));
    assert.equal(existsSync(first), true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
