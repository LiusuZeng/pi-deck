import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import test from "node:test";
import ts from "typescript";

const root = new URL("../../", import.meta.url);

test("Vitest and node:test suites remain separate mandatory CI gates", () => {
  const { scripts } = JSON.parse(
    readFileSync(new URL("package.json", root), "utf8"),
  );
  const gates = scripts["verify:ci"].split(" && ");
  for (const gate of [
    "npm run format",
    "npm run typecheck",
    "npm test",
    "npm run build",
    "npm run check:built",
    "npm run test:release-tooling",
    "npm run check:site",
    "npm run smoke:real",
    "npm run test:e2e",
  ])
    assert.equal(gates.filter((value) => value === gate).length, 1, gate);
  assert.equal(
    scripts["test:release-tooling"],
    "npm run test:release-tooling:unit && node scripts/release-acceptance/cli.mjs proof",
  );
  assert.equal(
    scripts["test:release-tooling:unit"],
    "node --test scripts/release-acceptance/*.test.mjs scripts/release-acceptance/*.test.cjs scripts/release-integration/*.test.mjs && node scripts/release-acceptance/sm016-process-identity-self-test.mjs && node scripts/release-acceptance/sm016-observer-self-test.mjs",
  );
  assert.ok(!scripts["verify:ci"].includes("test:acceptance:parallel"));

  const code = ts.transpileModule(
    readFileSync(new URL("vitest.config.ts", root), "utf8"),
    {
      compilerOptions: { module: ts.ModuleKind.CommonJS },
    },
  ).outputText;
  const module = { exports: {} };
  vm.runInNewContext(code, {
    module,
    exports: module.exports,
    require: (name) => {
      assert.equal(name, "vitest/config");
      return {
        defineConfig: (value) => value,
        configDefaults: { exclude: ["default-exclusion"] },
      };
    },
  });
  const config = module.exports.default.test;
  assert.deepEqual(Array.from(config.include), [
    "src/**/*.test.{ts,tsx}",
    "scripts/**/*.test.mjs",
  ]);
  assert.deepEqual(Array.from(config.exclude), [
    "default-exclusion",
    "scripts/release-acceptance/**",
    "scripts/release-integration/**",
  ]);
});
