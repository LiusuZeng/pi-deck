import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createRequire } from "node:module";
import {
  assertVisualAudits,
  createVisualEnvironment,
  parseVisualArguments,
  validateVisualReport,
} from "./visual-capture.mjs";

const { VISUAL_CASES } = createRequire(import.meta.url)("./visual-cases.cjs");
const repo = "/private/tmp/pi-deck-visual-capture-test";

function validReport() {
  return {
    errors: [],
    suites: VISUAL_CASES.map(({ file, title }) => ({
      file: path.join(repo, "e2e", file),
      specs: [
        {
          title,
          ok: true,
          tests: [{ results: [{ status: "passed", retry: 0, errors: [] }] }],
        },
      ],
      suites: [],
    })),
  };
}

test("visual report selection accepts exactly the maintained 21 passed cases", () => {
  assert.equal(validateVisualReport(validReport(), repo).length, 21);
  const missing = validReport();
  missing.suites.pop();
  assert.throws(
    () => validateVisualReport(missing, repo),
    /VISUAL_REPORT_MISSING_CASE/,
  );
  const extra = validReport();
  extra.suites.push({
    file: path.join(repo, "e2e", "pi-deck.e2e.ts"),
    specs: [{ title: "unapproved", ok: true, tests: [] }],
    suites: [],
  });
  assert.throws(
    () => validateVisualReport(extra, repo),
    /VISUAL_REPORT_EXTRA_CASE/,
  );
  const retry = validReport();
  retry.suites[0].specs[0].tests[0].results.push({
    status: "passed",
    retry: 1,
  });
  assert.throws(
    () => validateVisualReport(retry, repo),
    /VISUAL_REPORT_RETRY_OR_RESULT_INVALID/,
  );
  const reportError = validReport();
  reportError.errors.push({ message: "reporter error" });
  assert.throws(
    () => validateVisualReport(reportError, repo),
    /VISUAL_REPORT_ERRORS/,
  );
});

test("a swallowed Electron close rejection remains fatal from its retained audit", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pi-deck-visual-audit-"));
  try {
    fs.writeFileSync(path.join(root, "trace.zip"), "trace");
    fs.writeFileSync(
      path.join(root, "caught-close.json"),
      JSON.stringify({
        testId: "caught-by-test",
        title: VISUAL_CASES[0].title,
        trace: "trace.zip",
        traceStarted: true,
        traceStopped: true,
        closeSucceeded: false,
        outcome: "failed",
      }),
    );
    assert.throws(() => assertVisualAudits(root), /VISUAL_AUDIT_FAILED/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("visual CLI refuses provider flags and creates a private provider-free environment", () => {
  assert.throws(
    () =>
      parseVisualArguments([
        "--list",
        "--repo",
        "/candidate",
        "--allow-provider",
      ]),
    /VISUAL_ARGUMENT_INVALID/,
  );
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pi-deck-visual-env-"));
  const prior = process.env.OPENAI_API_KEY;
  process.env.OPENAI_API_KEY = "ambient-secret";
  try {
    const env = createVisualEnvironment({
      evidence: path.join(root, "evidence"),
      privateRoot: path.join(root, "private"),
      listing: false,
    });
    assert.equal(env.OPENAI_API_KEY, undefined);
    assert.equal(env.PI_DECK_BACKEND, undefined);
    assert.equal(env.HOME.startsWith(root), true);
    assert.equal(env.TMPDIR.startsWith(root), true);
    assert.equal(fs.statSync(env.HOME).mode & 0o777, 0o700);
    assert.equal(fs.statSync(env.TMPDIR).mode & 0o777, 0o700);
  } finally {
    if (prior === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = prior;
    fs.rmSync(root, { recursive: true, force: true });
  }
});
