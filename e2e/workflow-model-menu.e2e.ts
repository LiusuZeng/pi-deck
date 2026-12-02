import { expect, test, type Locator, type Page } from "@playwright/test";
import { _electron as electron, type ElectronApplication } from "playwright";
import electronPath from "electron";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const repoRoot = path.resolve(__dirname, "..");
const mainEntry = path.join(repoRoot, "dist/main/main.js");

function fakePiBinary(root: string): string {
  const binary = path.join(root, "fake-pi.js");
  fs.writeFileSync(
    binary,
    `#!/usr/bin/env node
if (process.argv.includes("--version")) { console.log("v42.5.0"); process.exit(0); }
if (process.argv.includes("--list-models")) { console.log("provider  model       context  max-out  thinking  images"); console.log("synthetic-provider  synthetic-model-0  128K     32K      yes       yes"); process.exit(0); }
process.argv.push("--large-model-catalog");
require(${JSON.stringify(path.join(repoRoot, "dist/main/pi/fakeRpc/fakeRpcServer.js"))});
`,
    { mode: 0o755 },
  );
  return binary;
}

async function launch(
  env: NodeJS.ProcessEnv,
): Promise<{ app: ElectronApplication; page: Page }> {
  const app = await electron.launch({
    executablePath: electronPath as unknown as string,
    args: [mainEntry],
    cwd: repoRoot,
    env: { ...process.env, PI_DECK_E2E_HIDE_WINDOWS: "1", ...env },
  });
  const page = await app.firstWindow();
  await page.waitForLoadState("domcontentloaded");
  await expect(
    page.locator('.workspace[data-load-state="ready"]'),
  ).toBeVisible();
  return { app, page };
}

async function expectWithinViewport(
  selector: Locator,
  width: number,
): Promise<void> {
  const box = await selector.boundingBox();
  if (box === null) throw new Error("Portalled menu has no bounding box");
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.y).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(width);
  expect(box.y + box.height).toBeLessThanOrEqual(800);
}

test("workflow inspector model menus escape clipping and retain pointer and keyboard interactions", async () => {
  const root = fs.mkdtempSync(
    path.join(os.tmpdir(), "pi-deck-e2e-workflow-model-menu-"),
  );
  const env = {
    PI_DECK_BACKEND: "real",
    PI_DECK_PI_BINARY: fakePiBinary(root),
    PI_DECK_PROJECT_CWD: path.join(root, "project"),
    PI_CODING_AGENT_DIR: path.join(root, "agent"),
    PI_DECK_HOME: path.join(root, "pideck-home"),
    PI_DECK_USER_DATA_DIR: path.join(root, "user-data"),
  };
  fs.mkdirSync(env.PI_DECK_PROJECT_CWD, { recursive: true });
  const { app, page } = await launch(env);
  try {
    await page.setViewportSize({ width: 900, height: 800 });
    await page.getByRole("button", { name: "Agent Workflows" }).click();
    await page.getByRole("button", { name: /New workflow/i }).click();

    const inspector = page.getByLabel("Focused role inspector");
    const advanced = inspector.locator("summary", {
      hasText: "Advanced execution settings",
    });
    await advanced.scrollIntoViewIfNeeded();
    await advanced.click();
    const configuration = inspector.locator(".pi-configuration-trigger");
    await expect(configuration).toBeVisible();
    await configuration.click();

    const primaryMenu = page.getByRole("menu", {
      name: "Model and thinking options",
    });
    await expect(primaryMenu).toBeVisible();
    await primaryMenu.locator(".pi-configuration-option.model").click();
    const modelMenu = page.getByRole("menu", { name: "Available Pi models" });
    await expect(modelMenu).toBeVisible();
    await expectWithinViewport(primaryMenu, 900);
    await expectWithinViewport(modelMenu, 900);

    // The menu remains bounded after a live resize, not only on its first
    // placement inside the scrollable workflow inspector.
    await page.setViewportSize({ width: 1200, height: 800 });
    await expectWithinViewport(primaryMenu, 1200);
    await expectWithinViewport(modelMenu, 1200);

    const finalModel = modelMenu.locator(
      '[data-model-id="synthetic-model-235"]',
    );
    await finalModel.scrollIntoViewIfNeeded();
    await expect(finalModel).toBeVisible();
    await finalModel.click();
    await expect(configuration).toHaveAttribute(
      "data-model-provider",
      "synthetic-provider",
    );
    await expect(configuration).toHaveAttribute(
      "data-model-id",
      "synthetic-model-235",
    );

    // Outside clicks still close both portalled layers rather than treating
    // the inspector's clipped DOM boundary as outside.
    await configuration.click();
    await primaryMenu.locator(".pi-configuration-option.model").click();
    await expect(modelMenu).toBeVisible();
    await page.mouse.click(4, 4);
    await expect(primaryMenu).toBeHidden();
    await expect(modelMenu).toBeHidden();

    // Keyboard opening, submenu-back, and primary-close keep focus at the
    // workflow caller after the portalled interaction.
    await configuration.click();
    const modelTrigger = primaryMenu.locator(".pi-configuration-option.model");
    await modelTrigger.focus();
    await modelTrigger.press("ArrowRight");
    await expect(modelMenu).toBeVisible();
    await expect(modelMenu.getByRole("menuitemradio").first()).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(modelTrigger).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(configuration).toBeFocused();

    // At the compact breakpoint the inspector is a focus-trapping dialog,
    // while these controls are still portalled to body.
    await page.setViewportSize({ width: 720, height: 800 });
    const card = page.locator(".agent-workflow-step-card").first();
    await card.click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    const compactConfiguration = dialog.locator(".pi-configuration-trigger");
    await expect(compactConfiguration).toBeVisible();
    await compactConfiguration.click();
    const compactModelTrigger = primaryMenu.locator(
      ".pi-configuration-option.model",
    );
    await compactModelTrigger.click();
    await expect(modelMenu).toBeVisible();

    await modelMenu.getByRole("menuitemradio").last().focus();
    await page.keyboard.press("Tab");
    await expect(
      dialog.getByRole("button", { name: "Close inspector" }),
    ).toBeFocused();
    await primaryMenu.getByRole("menuitemradio").first().focus();
    await page.keyboard.press("Shift+Tab");
    await expect
      .poll(() =>
        page.evaluate(
          () => document.activeElement?.closest('[role="dialog"]') !== null,
        ),
      )
      .toBe(true);

    await modelMenu.getByRole("menuitemradio").first().focus();
    await page.keyboard.press("Escape");
    await expect(compactModelTrigger).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(compactConfiguration).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(card).toBeFocused();
  } finally {
    await app.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});
