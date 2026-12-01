import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createProviderFreeEnvironment } from "./provider-free-environment.mjs";

const environmentKeys = [
  "PATH",
  "HOME",
  "XDG_CONFIG_HOME",
  "XDG_CACHE_HOME",
  "XDG_DATA_HOME",
  "TMPDIR",
  "TMP",
  "TEMP",
  "LANG",
  "PD_SETUP_HOME",
  "PD_ACCEPT_ROOT",
  "PD_ACCEPT_ARCHIVE_CONTROL",
  "PD_ACCEPT_ARCHIVE_AUDIT",
  "PD_ACCEPT_HEADLESS_AUDIT",
];

test("provider-free environment is an offline allowlist with private run directories", () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "pi-deck-provider-free-"));
  const original = Object.fromEntries(
    ["PATH", "HOME", "LANG", "OPENAI_API_KEY", "PI_DECK_BACKEND"].map(
      (name) => [name, process.env[name]],
    ),
  );
  try {
    Object.assign(process.env, {
      PATH: "/ambient/bin",
      HOME: "/ambient/home",
      LANG: "ambient-locale",
      OPENAI_API_KEY: "ambient-provider-credential",
      PI_DECK_BACKEND: "fake",
    });
    const evidence = path.join(root, "evidence");
    const privateRoot = path.join(evidence, "private");
    const controlFile = path.join(privateRoot, "control.json");
    const auditFile = path.join(evidence, "archive-response-audit.jsonl");
    const headlessAuditFile = path.join(
      evidence,
      "headless-policy-audit.jsonl",
    );
    const { directories, env } = createProviderFreeEnvironment({
      evidence,
      privateRoot,
      controlFile,
      auditFile,
      headlessAuditFile,
    });

    assert.deepEqual(Object.keys(env).sort(), [...environmentKeys].sort());
    assert.deepEqual(directories, {
      home: path.join(privateRoot, "home"),
      config: path.join(privateRoot, "config"),
      cache: path.join(privateRoot, "cache"),
      data: path.join(privateRoot, "data"),
      tmp: path.join(privateRoot, "tmp"),
      userData: path.join(privateRoot, "user-data"),
    });
    assert.deepEqual(env, {
      PATH: [
        path.dirname(process.execPath),
        "/usr/bin",
        "/bin",
        "/usr/sbin",
        "/sbin",
      ].join(path.delimiter),
      HOME: directories.home,
      XDG_CONFIG_HOME: directories.config,
      XDG_CACHE_HOME: directories.cache,
      XDG_DATA_HOME: directories.data,
      TMPDIR: directories.tmp,
      TMP: directories.tmp,
      TEMP: directories.tmp,
      LANG: "en_US.UTF-8",
      PD_SETUP_HOME: directories.userData,
      PD_ACCEPT_ROOT: evidence,
      PD_ACCEPT_ARCHIVE_CONTROL: controlFile,
      PD_ACCEPT_ARCHIVE_AUDIT: auditFile,
      PD_ACCEPT_HEADLESS_AUDIT: headlessAuditFile,
    });
    for (const directory of [privateRoot, ...Object.values(directories)]) {
      assert.equal(existsSync(directory), true, `${directory} was not created`);
      assert.equal(statSync(directory).isDirectory(), true);
      assert.equal(statSync(directory).mode & 0o777, 0o700);
    }
    for (const name of [
      "OPENAI_API_KEY",
      "PI_DECK_BACKEND",
      "NODE_OPTIONS",
      "USER",
    ])
      assert.equal(env[name], undefined, `${name} crossed the boundary`);
  } finally {
    for (const [name, value] of Object.entries(original)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    rmSync(root, { recursive: true, force: true });
  }
});
