import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { JSDOM } = require("jsdom");

const sourceRoot = new URL("../../src/renderer/", import.meta.url);

test("inert task-row navigation assertion uses the production session view discriminant", () => {
  const app = readFileSync(new URL("App.tsx", sourceRoot), "utf8");
  const view = readFileSync(new URL("primaryView.ts", sourceRoot), "utf8");
  const harness = readFileSync(
    new URL("./parallel-live-harness.mjs", import.meta.url),
    "utf8",
  );
  assert(app.includes("data-primary-view={primaryView.kind}"));
  assert(view.includes('kind: "session";'));
  assert(!view.includes('kind: "chat";'));
  const compactHarness = harness.replace(/\s+/g, " ").replaceAll('"', "'");
  assert(
    compactHarness.includes(
      "await expect(page.locator('.workspace')).toHaveAttribute( 'data-primary-view', 'session', );",
    ),
  );
  assert(
    !compactHarness.includes("toHaveAttribute( 'data-primary-view', 'chat'"),
  );
});

test("actual active-parent locator respects the source-defined sibling actions marker", async () => {
  const app = readFileSync(new URL("App.tsx", sourceRoot), "utf8");
  const render = app.slice(
    app.indexOf("function renderSession(session: SessionViewModel)"),
  );
  const buttonEnd = render.indexOf("</Button>");
  const actions = render.indexOf(
    "<span data-testid={`session-actions-${session.id}`}>",
  );
  assert(
    render.includes('<div className="session-item-wrap" key={session.id}>'),
  );
  assert(
    buttonEnd > 0 && actions > buttonEnd,
    "production actions marker follows the session button",
  );

  // Provider-free DOM fixture mirrors that verified source relationship.
  const dom = new JSDOM(
    `<div class="session-item-wrap"><button class="session-item active"></button><span data-testid="session-actions-parent"></span></div><div class="session-item-wrap"><button class="session-item"></button><span data-testid="session-actions-other"></span></div>`,
  );
  const doc = dom.window.document;
  const locator = (elements) => ({
    elements,
    locator(selector) {
      return locator(
        elements.flatMap((e) =>
          selector === ".."
            ? [e.parentElement]
            : [...e.querySelectorAll(selector)],
        ),
      );
    },
    getByTestId(id) {
      return locator(
        elements.flatMap((e) => [
          ...e.querySelectorAll(`[data-testid="${id}"]`),
        ]),
      );
    },
  });
  const page = {
    getByTestId(id) {
      return locator([...doc.querySelectorAll(`[data-testid="${id}"]`)]);
    },
    locator(selector) {
      return locator([...doc.querySelectorAll(selector)]);
    },
  };
  const expect = (value) => ({
    async toHaveCount(count) {
      assert.equal(value.elements.length, count);
    },
  });
  const harness = readFileSync(
    new URL("./parallel-live-harness.mjs", import.meta.url),
    "utf8",
  );
  const compactHarness = harness.replace(/\s+/g, " ").replaceAll('"', "'");
  assert(
    compactHarness.includes(
      "const activeActions = sidebar() .locator('.session-item-wrap') .filter({ has: page.locator('.session-item.active') }) .locator('[data-testid^='session-actions-']'); await expect(activeActions).toHaveCount(1);",
    ),
  );
  const activeParent = doc.querySelector(
    ".session-item-wrap:has(.session-item.active) [data-testid='session-actions-parent']",
  );
  assert.ok(activeParent);
  assert.equal(
    doc.querySelectorAll(
      ".session-item.active [data-testid^='session-actions-']",
    ).length,
    0,
    "the obsolete descendant selector cannot reach the sibling actions marker",
  );
  const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
  const old = new AsyncFunction(
    "page",
    "expect",
    "parent",
    "await expect(page.locator('.session-item.active').getByTestId(`session-actions-${parent.runtimeId}`)).toHaveCount(1);",
  );
  await assert.rejects(old(page, expect, { runtimeId: "parent" }), /0 !== 1/);
  dom.window.close();
});
