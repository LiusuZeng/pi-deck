import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { admitProfile } from "./profile-admission.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
const validSettings = '{"theme":"light"}\n';

async function fixture() {
  const root = await mkdtemp(
    path.join(os.tmpdir(), "parallel-profile-admission-"),
  );
  const source = path.join(root, "source");
  const target = path.join(root, "target");
  fs.mkdirSync(source, { mode: 0o700 });
  fs.mkdirSync(target, { mode: 0o700 });
  fs.writeFileSync(path.join(source, "auth.json"), '{"token":"synthetic"}\n', {
    mode: 0o600,
  });
  fs.writeFileSync(path.join(source, "settings.json"), validSettings, {
    mode: 0o600,
  });
  return { root, source, target };
}

test("profile admission requires regular non-symlink auth and settings fixtures", async (t) => {
  for (const name of ["auth.json", "settings.json"]) {
    await t.test(`rejects missing ${name}`, async () => {
      const testFixture = await fixture();
      try {
        fs.rmSync(path.join(testFixture.source, name));
        assert.throws(
          () => admitProfile(testFixture.source, testFixture.target),
          new RegExp(
            `PARALLEL_PROFILE_${name.replace(/\.json$/, "").toUpperCase()}_REQUIRED`,
          ),
        );
      } finally {
        await rm(testFixture.root, { recursive: true, force: true });
      }
    });

    await t.test(`rejects symlink ${name}`, async () => {
      const testFixture = await fixture();
      try {
        const external = path.join(testFixture.root, `external-${name}`);
        fs.writeFileSync(external, "synthetic\n", { mode: 0o600 });
        fs.rmSync(path.join(testFixture.source, name));
        fs.symlinkSync(external, path.join(testFixture.source, name));
        assert.throws(
          () => admitProfile(testFixture.source, testFixture.target),
          /NOT_REGULAR/,
        );
      } finally {
        await rm(testFixture.root, { recursive: true, force: true });
      }
    });

    await t.test(`rejects nonregular ${name}`, async () => {
      const testFixture = await fixture();
      try {
        fs.rmSync(path.join(testFixture.source, name));
        fs.mkdirSync(path.join(testFixture.source, name), { mode: 0o700 });
        assert.throws(
          () => admitProfile(testFixture.source, testFixture.target),
          /NOT_REGULAR/,
        );
      } finally {
        await rm(testFixture.root, { recursive: true, force: true });
      }
    });
  }
});

test("profile admission copies only synthetic snapshots into the run-owned profile", async () => {
  const testFixture = await fixture();
  try {
    const auth = fs.readFileSync(path.join(testFixture.source, "auth.json"));
    const settings = fs.readFileSync(
      path.join(testFixture.source, "settings.json"),
    );
    const models = '{"models":["synthetic"]}\n';
    fs.writeFileSync(path.join(testFixture.source, "models.json"), models, {
      mode: 0o600,
    });

    const admitted = admitProfile(testFixture.source, testFixture.target);
    assert.deepEqual(admitted.sourceHashes, {
      "auth.json": hash(auth),
      "settings.json": hash(settings),
      "models.json": hash(models),
    });
    assert.deepEqual(admitted.runHashes, admitted.sourceHashes);
    assert.deepEqual(admitted.settingsBytes, settings);
    for (const [name, bytes] of [
      ["auth.json", auth],
      ["settings.json", settings],
      ["models.json", Buffer.from(models)],
    ]) {
      const target = path.join(testFixture.target, name);
      assert.deepEqual(fs.readFileSync(target), bytes);
      assert.equal(fs.statSync(target).mode & 0o777, 0o600);
    }
    fs.writeFileSync(path.join(testFixture.source, "auth.json"), "changed\n");
    assert.deepEqual(
      fs.readFileSync(path.join(testFixture.target, "auth.json")),
      auth,
      "the private target keeps its admitted byte snapshot",
    );
  } finally {
    await rm(testFixture.root, { recursive: true, force: true });
  }
});

test("profile admission leaves models optional but rejects extension or package settings", async (t) => {
  await t.test("models.json is optional", async () => {
    const testFixture = await fixture();
    try {
      const admitted = admitProfile(testFixture.source, testFixture.target);
      assert.deepEqual(Object.keys(admitted.sourceHashes), [
        "auth.json",
        "settings.json",
      ]);
    } finally {
      await rm(testFixture.root, { recursive: true, force: true });
    }
  });

  for (const settings of [
    '{"extensions":["/outside/run-owned-profile"]}',
    '{"provider":{"packagePath":"/outside/run-owned-profile"}}',
  ]) {
    await t.test(`rejects ${settings}`, async () => {
      const testFixture = await fixture();
      try {
        fs.writeFileSync(
          path.join(testFixture.source, "settings.json"),
          settings,
        );
        assert.throws(
          () => admitProfile(testFixture.source, testFixture.target),
          /SETTINGS_EXTERNAL_CODE_CONFIGURATION/,
        );
      } finally {
        await rm(testFixture.root, { recursive: true, force: true });
      }
    });
  }
});

test("the runtime postflight callback receives context and checks caller hashes", async () => {
  const source = fs.readFileSync(
    path.join(here, "parallel-live-harness.mjs"),
    "utf8",
  );
  const start = source.indexOf("async postflight(");
  const end = source.indexOf("\n  async run(runtime)", start);
  assert(
    start >= 0 && end > start,
    "postflight callback must remain in the flow",
  );
  const method = source.slice(start, end).trim().replace(/,$/, "");
  const callbackSource = method.replace(/^async postflight/, "async function");
  const makeCallback = new Function(
    "assert",
    "gates",
    "distributionHashes",
    "repo",
    "setupProof",
    "fs",
    "setupProofPath",
    "launchProofInputHashes",
    "profileHashes",
    "matrix",
    "frozen",
    "fileHash",
    "readAudit",
    "readRows",
    "archiveAuditFile",
    "auditFile",
    "evidence",
    "path",
    "saveMatrix",
    `return (${callbackSource});`,
  );
  const root = await mkdtemp(path.join(os.tmpdir(), "parallel-postflight-"));
  try {
    const setupProofPath = path.join(root, "setup-proof.json");
    const auditFile = path.join(root, "native-probe-audit.jsonl");
    const archiveAuditFile = path.join(root, "archive-response-audit.jsonl");
    const rpcObserver = path.join(root, "rpc-observer.jsonl");
    for (const file of [
      setupProofPath,
      auditFile,
      archiveAuditFile,
      rpcObserver,
    ])
      fs.writeFileSync(
        file,
        file === setupProofPath ? '{"inputHashes":{}}' : "",
      );
    const callerHashes = {
      "auth.json": "synthetic-auth",
      "settings.json": "synthetic-settings",
    };
    let profileChecks = 0;
    let saved = 0;
    const callback = makeCallback(
      assert,
      [],
      () => ({}),
      "synthetic-repo",
      { repository: { distHashes: {} } },
      fs,
      setupProofPath,
      () => ({}),
      (rootPath) => {
        assert.equal(rootPath, "synthetic-caller-profile");
        profileChecks += 1;
        return callerHashes;
      },
      { source_profile_hashes: callerHashes },
      {},
      () => "synthetic-hash",
      () => [],
      () => [],
      archiveAuditFile,
      auditFile,
      root,
      path,
      () => {
        saved += 1;
      },
    );
    await callback({
      agentDir: "synthetic-caller-profile",
      repo: "synthetic-repo",
      setupProofPath,
    });
    assert.equal(profileChecks, 1);
    assert.equal(saved, 1);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
