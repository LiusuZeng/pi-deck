import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createRequire } from "node:module";
import {
  assertVisualAudits,
  createVisualEnvironment,
  discover,
  parseVisualArguments,
  resolveTools,
  runLogged,
  validateVisualReport,
} from "./visual-capture.mjs";

const require = createRequire(import.meta.url);
const { VISUAL_CASES } = require("./visual-cases.cjs");
const repo = "/private/tmp/pi-deck-visual-capture-test";
const configFile = path.join(
  path.dirname(new URL(import.meta.url).pathname),
  "visual.config.cjs",
);

function validReport() {
  return {
    errors: [],
    suites: VISUAL_CASES.map(({ file, title }, index) => ({
      file: path.join(repo, "e2e", file),
      specs: [
        {
          id: `visual-${index}`,
          title,
          ok: true,
          tests: [
            {
              status: "expected",
              results: [
                { status: "passed", retry: 0, errors: [], attachments: [] },
              ],
            },
          ],
        },
      ],
      suites: [],
    })),
  };
}

function writeExpectedAudits(root, report) {
  const rows = validateVisualReport(report, repo);
  for (const row of rows) {
    const visualCase = VISUAL_CASES.find((item) => item.title === row.title);
    for (let ordinal = 1; ordinal <= visualCase.launches; ordinal += 1) {
      const trace = `${row.id}-${ordinal}.zip`;
      const attachmentName = `Electron visual trace ${row.id}-${ordinal}`;
      fs.writeFileSync(path.join(root, trace), "trace");
      fs.writeFileSync(
        path.join(root, `${row.id}-${ordinal}.json`),
        JSON.stringify({
          testId: row.id,
          file: row.file,
          title: row.title,
          launchOrdinal: ordinal,
          trace,
          attachmentName,
          traceStarted: true,
          traceStopped: true,
          closeSucceeded: true,
          outcome: "passed",
        }),
      );
      row.tests[0].results[0].attachments.push({ name: attachmentName });
    }
  }
  return rows;
}

test("capture opens its exclusive log before launching and retains child failure", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pi-deck-visual-log-"));
  const log = path.join(root, "child.log");
  try {
    const result = await runLogged(
      process.execPath,
      [
        "-e",
        "console.log('stdout'); console.error('stderr'); process.exitCode = 7",
      ],
      { cwd: root, env: {}, log },
    );
    assert.equal(result.code, 7);
    assert.equal(result.signal, null);
    assert.equal(fs.readFileSync(log, "utf8"), "stdout\nstderr\n");
    assert.equal(fs.statSync(log).mode & 0o777, 0o600);
    await assert.rejects(
      runLogged(process.execPath, ["-e", ""], { log }),
      /EEXIST/,
    );
    assert.equal(fs.readFileSync(log, "utf8"), "stdout\nstderr\n");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("visual discovery requires the exact maintained 21-case inventory", () => {
  assert.equal(
    validateVisualReport(validReport(), repo, { listed: true }).length,
    21,
  );
  const missing = validReport();
  missing.suites.pop();
  assert.throws(
    () => validateVisualReport(missing, repo, { listed: true }),
    /VISUAL_REPORT_MISSING_CASE/,
  );
  const duplicate = validReport();
  duplicate.suites.push(duplicate.suites[0]);
  assert.throws(
    () => validateVisualReport(duplicate, repo, { listed: true }),
    /VISUAL_REPORT_DUPLICATE_CASE/,
  );
});

test("failed discovery retains bounded Playwright diagnostics", async () => {
  const root = fs.mkdtempSync(
    path.join(os.tmpdir(), "pi-deck-visual-discovery-"),
  );
  const evidence = path.join(root, "evidence");
  fs.mkdirSync(evidence);
  try {
    await assert.rejects(
      discover(
        root,
        { playwrightCli: path.join(root, "missing-cli.js") },
        { evidence },
      ),
      /VISUAL_DISCOVERY_FAILED/,
    );
    assert.match(
      fs.readFileSync(path.join(evidence, "visual-discovery.log"), "utf8"),
      /missing-cli/,
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("visual capture rejects skipped, flaky, errored, and extra non-passing reports", () => {
  const skipped = validReport();
  skipped.suites[0].specs[0].tests[0].results[0].status = "skipped";
  assert.throws(
    () => validateVisualReport(skipped, repo),
    /VISUAL_REPORT_NON_PASS/,
  );

  const flaky = validReport();
  flaky.suites[0].specs[0].tests[0].results.push({
    status: "passed",
    retry: 1,
  });
  assert.throws(
    () => validateVisualReport(flaky, repo),
    /VISUAL_REPORT_RETRY_OR_RESULT_INVALID/,
  );

  const errored = validReport();
  errored.errors.push({ message: "reporter error" });
  assert.throws(
    () => validateVisualReport(errored, repo),
    /VISUAL_REPORT_ERRORS/,
  );

  const extra = validReport();
  extra.suites.push({
    file: path.join(repo, "e2e", "pi-deck.e2e.ts"),
    specs: [
      {
        id: "foreign",
        title: "unapproved",
        ok: false,
        tests: [{ status: "unexpected", results: [{ status: "failed" }] }],
      },
    ],
    suites: [],
  });
  assert.throws(
    () => validateVisualReport(extra, repo),
    /VISUAL_REPORT_EXTRA_CASE/,
  );
});

test("visual audits require 24 report-bound launches and trace attachments", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pi-deck-visual-audit-"));
  try {
    const report = validReport();
    const rows = writeExpectedAudits(root, report);
    assert.equal(assertVisualAudits(root, rows).length, 24);

    const mismatch = JSON.parse(
      fs.readFileSync(path.join(root, "visual-0-1.json")),
    );
    mismatch.testId = "foreign-id";
    fs.writeFileSync(
      path.join(root, "visual-0-1.json"),
      JSON.stringify(mismatch),
    );
    assert.throws(
      () => assertVisualAudits(root, rows),
      /VISUAL_AUDIT_IDENTITY_INVALID/,
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("visual audits reject a missing launch and a swallowed wrapper failure", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pi-deck-visual-audit-"));
  try {
    const report = validReport();
    const rows = writeExpectedAudits(root, report);
    fs.rmSync(path.join(root, "visual-0-1.json"));
    assert.throws(
      () => assertVisualAudits(root, rows),
      /VISUAL_AUDIT_COUNT_INVALID/,
    );

    writeExpectedAudits(root, report);
    const failed = JSON.parse(
      fs.readFileSync(path.join(root, "visual-0-1.json")),
    );
    failed.closeSucceeded = false;
    failed.outcome = "failed";
    fs.writeFileSync(
      path.join(root, "visual-0-1.json"),
      JSON.stringify(failed),
    );
    assert.throws(() => assertVisualAudits(root, rows), /VISUAL_AUDIT_FAILED/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("cold Electron resolution never executes the package loader", () => {
  const root = fs.mkdtempSync(
    path.join(os.tmpdir(), "pi-deck-visual-electron-"),
  );
  const sentinel = path.join(root, "electron-loaded");
  try {
    fs.mkdirSync(path.join(root, "node_modules", "electron"), {
      recursive: true,
    });
    fs.writeFileSync(path.join(root, "package.json"), "{}");
    fs.writeFileSync(
      path.join(root, "node_modules", "electron", "package.json"),
      '{"main":"index.js"}',
    );
    fs.writeFileSync(
      path.join(root, "node_modules", "electron", "index.js"),
      `require("node:fs").writeFileSync(${JSON.stringify(sentinel)}, "loaded");`,
    );
    assert.throws(() => resolveTools(root), /VISUAL_ELECTRON_NOT_PROVISIONED/);
    assert.equal(fs.existsSync(sentinel), false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

function loadWrappedElectron({ stopFails = false, closeFails = false }) {
  const root = fs.mkdtempSync(
    path.join(os.tmpdir(), "pi-deck-visual-wrapper-"),
  );
  const evidence = path.join(root, "evidence");
  fs.mkdirSync(path.join(evidence, "visual-captures"), { recursive: true });
  fs.mkdirSync(path.join(root, "e2e"), { recursive: true });
  fs.mkdirSync(path.join(root, "node_modules", "@playwright", "test"), {
    recursive: true,
  });
  fs.mkdirSync(path.join(root, "node_modules", "playwright"), {
    recursive: true,
  });
  fs.writeFileSync(path.join(root, "package.json"), "{}");
  fs.writeFileSync(
    path.join(root, "e2e", "playwright.config.ts"),
    "module.exports.default = { use: {} };",
  );
  fs.writeFileSync(
    path.join(root, "node_modules", "@playwright", "test", "index.js"),
    "let info; exports.defineConfig = value => value; exports.test = { info: () => info }; exports.setInfo = value => (info = value);",
  );
  fs.writeFileSync(
    path.join(root, "node_modules", "playwright", "index.js"),
    "let app; exports._electron = { launch: async () => app }; exports.setApp = value => (app = value);",
  );
  const localRequire = createRequire(path.join(root, "package.json"));
  const playwrightTest = localRequire("@playwright/test");
  const playwright = localRequire("playwright");
  const title = VISUAL_CASES[0].title;
  playwrightTest.setInfo({
    testId: "wrapper-spec",
    file: path.join(root, "e2e", VISUAL_CASES[0].file),
    title,
    attach: async () => {},
  });
  playwright.setApp({
    context: () => ({
      tracing: {
        start: async () => {},
        stop: async ({ path: trace }) => {
          if (stopFails) throw new Error("trace stop failed");
          fs.writeFileSync(trace, "trace");
        },
      },
    }),
    close: async () => {
      if (closeFails) throw new Error("close failed");
    },
  });
  const environment = {
    PD_VISUAL_REPO: process.env.PD_VISUAL_REPO,
    PD_VISUAL_EVIDENCE: process.env.PD_VISUAL_EVIDENCE,
    PD_VISUAL_LIST: process.env.PD_VISUAL_LIST,
  };
  process.env.PD_VISUAL_REPO = root;
  process.env.PD_VISUAL_EVIDENCE = evidence;
  delete process.env.PD_VISUAL_LIST;
  delete require.cache[configFile];
  require(configFile);
  return {
    electron: playwright._electron,
    auditDirectory: path.join(evidence, "visual-captures"),
    close() {
      delete require.cache[configFile];
      for (const [key, value] of Object.entries(environment)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      fs.rmSync(root, { recursive: true, force: true });
    },
  };
}

test("actual visual launch wrapper retains trace and close failures", async () => {
  for (const options of [{ stopFails: true }, { closeFails: true }]) {
    const fixture = loadWrappedElectron(options);
    try {
      const app = await fixture.electron.launch();
      assert.equal(fs.readdirSync(fixture.auditDirectory).length, 1);
      await assert.rejects(app.close(), /failed/);
      const audit = JSON.parse(
        fs.readFileSync(
          path.join(
            fixture.auditDirectory,
            fs.readdirSync(fixture.auditDirectory)[0],
          ),
        ),
      );
      assert.equal(audit.outcome, "failed");
      assert.equal(audit.traceStopped, !options.stopFails);
      assert.equal(audit.closeSucceeded, !options.closeFails);
    } finally {
      fixture.close();
    }
  }
});

test("visual CLI refuses provider flags and removes acceptance fixtures", () => {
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
    assert.equal(env.PD_ACCEPT_ROOT, undefined);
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
