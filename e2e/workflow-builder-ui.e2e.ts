import { expect, test, type Page } from "@playwright/test";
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
    `#!/usr/bin/env node\nif (process.argv.includes("--version")) { console.log("v42.5.0"); process.exit(0); }\nif (process.argv.includes("--list-models")) { console.log("provider  model       context  max-out  thinking  images"); console.log("fake-provider  fake-model  128K     32K      yes       yes"); process.exit(0); }\nrequire(${JSON.stringify(path.join(repoRoot, "dist/main/pi/fakeRpc/fakeRpcServer.js"))});\n`,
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

test("timed workflow status never overlaps Save or Cancel at supported widths", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pi-deck-toast-bounds-"));
  const env = {
    PI_DECK_BACKEND: "real",
    PI_DECK_PI_BINARY: fakePiBinary(root),
    PI_DECK_PROJECT_CWD: root,
    PI_CODING_AGENT_DIR: path.join(root, "agent"),
    PI_DECK_HOME: path.join(root, "pideck-home"),
    PI_DECK_USER_DATA_DIR: path.join(root, "user-data"),
  };
  const { app, page } = await launch(env);
  try {
    await page.getByRole("button", { name: "Agent Workflows" }).click();
    for (const width of [900, 1200]) {
      await page.setViewportSize({ width, height: 760 });
      await page.getByRole("button", { name: /New workflow/i }).click();
      await page.getByLabel("Workflow name").fill(`Bounds ${width}`);
      await page
        .getByLabel("Focused role inspector")
        .getByLabel("Name")
        .fill("Check bounds");
      await page.getByLabel("Instructions").fill("Keep actions visible.");
      await page.getByRole("button", { name: "Save workflow" }).click();
      const toast = page.locator(".ui-status-message");
      await expect(toast).toBeVisible();
      await page.getByRole("button", { name: /New workflow/i }).click();
      const save = page.getByRole("button", { name: "Save workflow" });
      const cancel = page.getByRole("button", { name: "Cancel", exact: true });
      await expect(save).toBeVisible();
      await expect(cancel).toBeVisible();
      const [toastBox, saveBox, cancelBox] = await Promise.all([
        toast.boundingBox(),
        save.boundingBox(),
        cancel.boundingBox(),
      ]);
      expect(toastBox).not.toBeNull();
      expect(saveBox).not.toBeNull();
      expect(cancelBox).not.toBeNull();
      for (const actionBox of [saveBox!, cancelBox!]) {
        expect(
          toastBox!.x >= actionBox.x + actionBox.width ||
            toastBox!.x + toastBox!.width <= actionBox.x ||
            toastBox!.y >= actionBox.y + actionBox.height ||
            toastBox!.y + toastBox!.height <= actionBox.y,
        ).toBe(true);
      }
      await cancel.focus();
      await page.keyboard.press("Enter");
      await expect(
        page.getByRole("button", { name: /New workflow/i }),
      ).toBeVisible();

      // Timed dismissal must not resize the active surface. Collapsing this
      // row changed timeline scroll positions and native scrollbar hit targets.
      const dismissal = await toast.evaluate(async (element) => {
        const surface = document.querySelector(".workflow-surface");
        if (!surface) throw new Error("Missing workflow surface");
        const bounds = () => {
          const rect = surface.getBoundingClientRect();
          return { top: rect.top, height: rect.height };
        };
        const before = bounds();
        const focused = document.activeElement;
        for (const animation of element.getAnimations()) animation.finish();
        await new Promise<void>((resolve) =>
          requestAnimationFrame(() => resolve()),
        );
        return {
          before,
          after: bounds(),
          visibility: getComputedStyle(element).visibility,
          focusUnchanged: document.activeElement === focused,
        };
      });
      expect(dismissal.visibility).toBe("hidden");
      expect(dismissal.after).toEqual(dismissal.before);
      expect(dismissal.focusUnchanged).toBe(true);
    }
  } finally {
    await app.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("dirty workflow confirmation is a visible top-layer modal at minimum geometry", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pi-deck-builder-modal-"));
  const env = {
    PI_DECK_BACKEND: "real",
    PI_DECK_PI_BINARY: fakePiBinary(root),
    PI_DECK_PROJECT_CWD: root,
    PI_CODING_AGENT_DIR: path.join(root, "agent"),
    PI_DECK_HOME: path.join(root, "pideck-home"),
    PI_DECK_USER_DATA_DIR: path.join(root, "user-data"),
  };
  const { app, page } = await launch(env);
  try {
    await page.setViewportSize({ width: 900, height: 600 });
    await page.getByRole("button", { name: "Agent Workflows" }).click();
    await page.getByRole("button", { name: /New workflow/i }).click();
    await page.getByLabel("Workflow name").fill("Needs confirmation");
    const cancel = page.getByRole("button", { name: "Cancel", exact: true });
    await cancel.click();
    const dialog = page.getByRole("alertdialog", {
      name: "Discard unsaved changes?",
    });
    await expect(dialog).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Keep editing" }),
    ).toBeFocused();
    const box = await dialog.boundingBox();
    expect(box).not.toBeNull();
    expect(box!.y).toBeGreaterThanOrEqual(0);
    expect(box!.y + box!.height).toBeLessThanOrEqual(600);
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(cancel).toBeFocused();
  } finally {
    await app.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("workflow builder remains interactive after renaming workflow and step", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pi-deck-builder-ui-"));
  const env = {
    PI_DECK_BACKEND: "real",
    PI_DECK_PI_BINARY: fakePiBinary(root),
    PI_DECK_PROJECT_CWD: root,
    PI_CODING_AGENT_DIR: path.join(root, "agent"),
    PI_DECK_HOME: path.join(root, "pideck-home"),
    PI_DECK_USER_DATA_DIR: path.join(root, "user-data"),
  };
  const { app, page } = await launch(env);
  try {
    await page.getByRole("button", { name: "Agent Workflows" }).click();
    await page.getByRole("button", { name: /New workflow/i }).click();
    await page.getByLabel("Workflow name").fill("Release checklist");
    await page
      .getByLabel("Focused role inspector")
      .getByLabel("Name")
      .fill("Implement fix");
    await page.getByLabel("Instructions").fill("Fix the renderer.");
    const next = page.getByLabel("Choose the next workflow step");
    await expect(next).toBeEnabled();
    await page.getByRole("button", { name: "Save workflow" }).click();
    await expect(
      page.getByRole("heading", { name: "Release checklist" }),
    ).toBeVisible();
  } finally {
    await app.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});
