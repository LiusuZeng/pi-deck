const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { createRequire } = require("node:module");
const { TEST_FILES, visualGrep } = require("./visual-cases.cjs");

const repo = process.env.PD_VISUAL_REPO;
const evidence = process.env.PD_VISUAL_EVIDENCE;
const listing = process.env.PD_VISUAL_LIST === "1";
if (!repo || !path.isAbsolute(repo)) throw new Error("PD_VISUAL_REPO_REQUIRED");
if (!listing && (!evidence || !path.isAbsolute(evidence)))
  throw new Error("PD_VISUAL_EVIDENCE_REQUIRED");

const requireCandidate = createRequire(path.join(repo, "package.json"));
const { defineConfig, test } = requireCandidate("@playwright/test");
const { _electron: electron } = requireCandidate("playwright");
const base = require(path.join(repo, "e2e", "playwright.config.ts")).default;
const originalLaunch = electron.launch.bind(electron);
let launchNumber = 0;

if (!listing) {
  electron.launch = async function visualLaunch(options) {
    const app = await originalLaunch(options);
    const info = test.info();
    const key = `${crypto
      .createHash("sha256")
      .update(info.testId)
      .digest("hex")
      .slice(0, 16)}-${++launchNumber}`;
    const captureRoot = path.join(evidence, "visual-captures");
    const tracePath = path.join(captureRoot, `${key}.zip`);
    const auditPath = path.join(captureRoot, `${key}.json`);
    const close = app.close.bind(app);
    const writeAudit = (audit) =>
      fs.writeFileSync(auditPath, `${JSON.stringify(audit, null, 2)}\n`, {
        flag: "wx",
        mode: 0o600,
      });
    const audit = (fields) => ({
      testId: info.testId,
      title: info.title,
      trace: path.basename(tracePath),
      ...fields,
    });

    try {
      await app.context().tracing.start({
        screenshots: true,
        snapshots: true,
        sources: false,
      });
    } catch (traceError) {
      let closeError;
      try {
        await close();
      } catch (error) {
        closeError = error;
      }
      writeAudit(
        audit({
          traceStarted: false,
          traceStopped: false,
          closeSucceeded: !closeError,
          outcome: "failed",
        }),
      );
      throw traceError || closeError;
    }

    let closing;
    app.close = function visualClose() {
      if (closing) return closing;
      closing = (async () => {
        let traceError;
        let closeError;
        try {
          await app.context().tracing.stop({ path: tracePath });
          await info.attach("Electron visual trace", {
            path: tracePath,
            contentType: "application/zip",
          });
        } catch (error) {
          traceError = error;
        }
        try {
          await close();
        } catch (error) {
          closeError = error;
        }
        writeAudit(
          audit({
            traceStarted: true,
            traceStopped: !traceError,
            closeSucceeded: !closeError,
            outcome: traceError || closeError ? "failed" : "passed",
          }),
        );
        if (traceError || closeError) throw traceError || closeError;
      })();
      return closing;
    };
    return app;
  };
}

const common = {
  ...base,
  testDir: path.join(repo, "e2e"),
  testMatch: TEST_FILES,
  grep: visualGrep(),
  retries: 0,
  workers: 1,
};

module.exports = defineConfig(
  listing
    ? common
    : {
        ...common,
        outputDir: path.join(evidence, "visual-test-results"),
        reporter: [
          ["list"],
          ["json", { outputFile: path.join(evidence, "visual-report.json") }],
          [
            "html",
            {
              open: "never",
              outputFolder: path.join(evidence, "visual-report"),
            },
          ],
        ],
        use: { ...base.use, trace: "off", screenshot: "on" },
      },
);
