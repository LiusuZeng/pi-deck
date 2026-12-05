import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import ts from "typescript";

const repo = fileURLToPath(new URL("../../", import.meta.url));
function configuration(real) {
  const code = ts.transpileModule(
    fs.readFileSync(path.join(repo, "e2e/playwright.config.ts"), "utf8"),
    { compilerOptions: { module: ts.ModuleKind.CommonJS } },
  ).outputText;
  const module = { exports: {} };
  vm.runInNewContext(code, {
    module,
    exports: module.exports,
    process: { env: real ? { PI_DECK_E2E_REAL_SMOKE: "1" } : {} },
    require: (name) => {
      assert.equal(name, "@playwright/test");
      return { defineConfig: (value) => value };
    },
  });
  return module.exports.default;
}
function hashes(root) {
  return Object.fromEntries(
    fs
      .readdirSync(root, { recursive: true })
      .sort()
      .flatMap((name) => {
        const file = path.join(root, name);
        return fs.statSync(file).isFile()
          ? [
              [
                name,
                createHash("sha256")
                  .update(fs.readFileSync(file))
                  .digest("hex"),
              ],
            ]
          : [];
      }),
  );
}

test("sequential real-reporter runs retain both stages without modifying earlier evidence", () => {
  const root = fs.mkdtempSync(
    path.join(fs.realpathSync(os.tmpdir()), "release-report-retention-"),
  );
  try {
    const home = path.join(root, "home");
    const configDir = path.join(root, "e2e");
    fs.mkdirSync(home, { mode: 0o700 });
    fs.mkdirSync(configDir, { mode: 0o700 });
    fs.writeFileSync(
      path.join(configDir, "retention.e2e.ts"),
      `
      const {test} = require(${JSON.stringify(path.join(repo, "node_modules/@playwright/test"))});
      const fs = require('node:fs');
      test('retains evidence', async ({}, info) => {
        const file = info.outputPath('retained.txt');
        fs.writeFileSync(file, 'synthetic evidence');
        await info.attach('retained', {path:file, contentType:'text/plain'});
      });
    `,
    );
    let fakeReports, fakeResults;
    for (const stage of ["fake", "real"]) {
      const config = configuration(stage === "real");
      assert.equal(config.outputDir, `../test-results/${stage}`);
      assert.equal(
        config.reporter[1][1].outputFolder,
        `playwright-report/${stage}`,
      );
      // Match the real repo layout: config/specs under e2e/, cwd at repo root.
      // outputDir resolves from configDir; HTML outputFolder resolves from cwd.
      // No configuration overrides, application, browser or Pi are involved.
      const configFile = path.join(configDir, "playwright.config.cjs");
      fs.writeFileSync(
        configFile,
        `module.exports = ${JSON.stringify(config)};\n`,
      );
      const result = spawnSync(
        process.execPath,
        [
          path.join(repo, "node_modules/@playwright/test/cli.js"),
          "test",
          "-c",
          configFile,
        ],
        {
          cwd: root,
          env: { PATH: process.env.PATH, HOME: home, TMPDIR: root, CI: "1" },
          encoding: "utf8",
          timeout: 45_000,
        },
      );
      assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
      assert.ok(
        fs.existsSync(path.join(root, `playwright-report/${stage}/index.html`)),
      );
      assert.ok(
        Object.keys(hashes(path.join(root, `test-results/${stage}`))).some(
          (file) => file.endsWith("retained.txt"),
        ),
      );
      if (stage === "fake") {
        fakeReports = hashes(path.join(root, "playwright-report/fake"));
        fakeResults = hashes(path.join(root, "test-results/fake"));
      }
    }
    assert.deepEqual(
      hashes(path.join(root, "playwright-report/fake")),
      fakeReports,
    );
    assert.deepEqual(hashes(path.join(root, "test-results/fake")), fakeResults);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
