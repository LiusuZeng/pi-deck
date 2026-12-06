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
const launchOrdinals = new Map();

if (!listing) {
  electron.launch = async function visualLaunch(options) {
    const info = test.info();
    const launchOrdinal = (launchOrdinals.get(info.testId) || 0) + 1;
    launchOrdinals.set(info.testId, launchOrdinal);
    const key = `${crypto
      .createHash("sha256")
      .update(info.testId)
      .digest("hex")
      .slice(0, 16)}-${launchOrdinal}`;
    const captureRoot = path.join(evidence, "visual-captures");
    const tracePath = path.join(captureRoot, `${key}.zip`);
    const auditPath = path.join(captureRoot, `${key}.json`);
    const attachmentName = `Electron visual trace ${key}`;
    const writeAudit = (audit, exclusive = false) =>
      fs.writeFileSync(auditPath, `${JSON.stringify(audit, null, 2)}\n`, {
        ...(exclusive ? { flag: "wx" } : {}),
        mode: 0o600,
      });
    const audit = (fields) => ({
      testId: info.testId,
      file: path.resolve(info.file),
      title: info.title,
      launchOrdinal,
      trace: path.basename(tracePath),
      attachmentName,
      traceStarted: false,
      traceStopped: false,
      closeSucceeded: false,
      outcome: "pending",
      ...fields,
    });

    writeAudit(audit(), true);
    let app;
    try {
      app = await originalLaunch(options);
    } catch (error) {
      writeAudit(audit({ outcome: "failed" }));
      throw error;
    }
    const close = app.close.bind(app);
    try {
      await app.context().tracing.start({
        screenshots: true,
        snapshots: true,
        sources: false,
      });
      writeAudit(audit({ traceStarted: true }));
    } catch (traceError) {
      let closeError;
      try {
        await close();
      } catch (error) {
        closeError = error;
      }
      writeAudit(audit({ closeSucceeded: !closeError, outcome: "failed" }));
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
          await info.attach(attachmentName, {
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
