import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, it } from "vitest";

it("keeps the workspace New session action responsive and theme-token based", () => {
  const styles = readFileSync(
    resolve(process.cwd(), "src/renderer/styles.css"),
    "utf8",
  );

  expect(styles).toContain(
    ".activity-inbox-header {\n  display: flex;\n  align-items: flex-start;\n  justify-content: space-between;",
  );
  expect(styles).toContain(
    ".activity-inbox-header-action {\n  flex: 0 0 auto;\n  min-height: 36px;\n  border: 1px solid var(--color-border-strong);",
  );
  expect(styles).toContain(
    "color: var(--action-solid-fg);\n  background: var(--action-solid-bg);",
  );
  expect(styles).toContain(
    "button:focus-visible,\ninput:focus-visible,\ntextarea:focus-visible,\nselect:focus-visible,\nsummary:focus-visible {\n  outline: 2px solid var(--color-focus);\n  outline-offset: 2px;",
  );
  expect(styles).not.toContain(
    ".activity-inbox-header-action:focus-visible {\n  outline: none;",
  );
  expect(styles).toContain(
    ".activity-inbox-header {\n    flex-direction: column;\n    gap: 14px;\n  }",
  );
});

it("keeps timed status in workspace flow rather than over action surfaces", () => {
  const styles = readFileSync(
    resolve(process.cwd(), "src/renderer/styles.css"),
    "utf8",
  );
  const statusRule = styles.slice(
    styles.indexOf("/* Timed status belongs"),
    styles.indexOf("@keyframes status-message-dismiss"),
  );

  expect(statusRule).toContain("grid-row: 2;");
  expect(styles).toContain(
    "grid-template-rows: 48px auto minmax(0, 1fr) auto;",
  );
  expect(styles).toContain(
    ".session-surface {\n  display: grid;\n  grid-row: 3;",
  );
  expect(statusRule).not.toContain("position: fixed;");
  expect(statusRule).toContain("text-overflow: ellipsis;");
  const dismissal = styles.slice(
    styles.indexOf("@keyframes status-message-dismiss"),
    styles.indexOf(
      ".starter-page {",
      styles.indexOf("@keyframes status-message-dismiss"),
    ),
  );
  expect(dismissal).toContain("visibility: hidden;");
  expect(dismissal).toContain("opacity: 0;");
  expect(dismissal).not.toMatch(/(?:height|padding|border)/);
});

it("spins active Work row icons and disables the animation for reduced motion", () => {
  const styles = readFileSync(
    resolve(process.cwd(), "src/renderer/styles.css"),
    "utf8",
  );

  expect(styles).toContain(
    ".activity-inbox-row--inProgress .activity-inbox-status-icon--active {\n  animation: ui-control-spin 1.2s linear infinite;\n}",
  );
  expect(styles).toContain(
    '.ui-icon-button[data-loading="true"] svg,\n  .activity-inbox-row--inProgress .activity-inbox-status-icon--active {\n    animation: none;\n  }',
  );
});
