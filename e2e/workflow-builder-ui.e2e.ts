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

test("workflow confirmations are native, modal, and visible at supported geometry", async () => {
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
  const assertGeometryAndBackdrop = async (
    dialog: ReturnType<Page["getByRole"]>,
    width: number,
    height: number,
    blocked: ReturnType<Page["getByRole"]>,
  ) => {
    await expect(dialog).toBeVisible();
    expect(
      await dialog.evaluate(
        (element) =>
          element instanceof HTMLDialogElement &&
          element.open &&
          element.matches(":modal"),
      ),
    ).toBe(true);
    const box = await dialog.boundingBox();
    expect(box).not.toBeNull();
    expect(box!.x).toBeGreaterThanOrEqual(0);
    expect(box!.y).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width).toBeLessThanOrEqual(width);
    expect(box!.y + box!.height).toBeLessThanOrEqual(height);
    const blockedBox = await blocked.boundingBox();
    expect(blockedBox).not.toBeNull();
    expect(
      await page.evaluate(
        ({ x, y }) => {
          const target = document.elementFromPoint(x, y);
          return !document
            .querySelector(".workflow-heading-actions")
            ?.contains(target);
        },
        {
          x: blockedBox!.x + blockedBox!.width / 2,
          y: blockedBox!.y + blockedBox!.height / 2,
        },
      ),
    ).toBe(true);
    await page.mouse.click(
      blockedBox!.x + blockedBox!.width / 2,
      blockedBox!.y + blockedBox!.height / 2,
    );
    await expect(dialog).toBeVisible();
  };
  try {
    await page.getByRole("button", { name: "Agent Workflows" }).click();
    for (const { width, height } of [
      { width: 900, height: 600 },
      { width: 1200, height: 800 },
    ]) {
      await page.setViewportSize({ width, height });
      await page.getByRole("button", { name: /New workflow/i }).click();
      await page
        .getByLabel("Workflow name")
        .fill(`Needs confirmation ${width}`);

      // A body-portalled model menu is open before the confirmation. Opening
      // the native modal closes/blocks that portal rather than leaving it over
      // the decision surface.
      await page.getByText("Advanced execution settings").click();
      const modelConfiguration = page.getByLabel(
        /Model and thinking\. Current model/,
      );
      await modelConfiguration.focus();
      await page.keyboard.press("Enter");
      const modelPortal = page.getByLabel("Model and thinking options");
      await expect(modelPortal).toBeVisible();
      const cancel = page.getByRole("button", { name: "Cancel", exact: true });
      await cancel.focus();
      await page.keyboard.press("Enter");
      const dirtyDialog = page.getByRole("alertdialog", {
        name: "Discard unsaved changes?",
      });
      await assertGeometryAndBackdrop(dirtyDialog, width, height, cancel);
      await expect(
        page.getByRole("button", { name: "Keep editing" }),
      ).toBeFocused();
      await page.keyboard.press("Shift+Tab");
      await expect(
        page.getByRole("button", { name: "Discard changes" }),
      ).toBeFocused();
      await page.keyboard.press("Tab");
      await expect(
        page.getByRole("button", { name: "Keep editing" }),
      ).toBeFocused();
      // Keyboard confirmation does not produce an outside pointer event, so
      // the existing portal remains mounted. The native top layer must still
      // block it from receiving pointer interaction or stealing dialog focus.
      expect(
        await modelPortal.evaluate((portal) => {
          const bounds = portal.getBoundingClientRect();
          const target = document.elementFromPoint(
            bounds.left + bounds.width / 2,
            bounds.top + bounds.height / 2,
          );
          return !portal.contains(target);
        }),
      ).toBe(true);
      await page.keyboard.press("Escape");
      await expect(dirtyDialog).toBeHidden();
      await expect(cancel).toBeFocused();

      await page.getByRole("button", { name: "Cancel", exact: true }).click();
      await page.getByRole("button", { name: "Discard changes" }).click();
      await page.getByRole("button", { name: /New workflow/i }).click();
      // Make the Build surface genuinely scrollable before raising the JSON
      // conflict. The focused name field remains editable after scrolling,
      // which exercises native dialog geometry from a long, scrolled editor.
      for (let index = 0; index < 12; index += 1) {
        await page.getByRole("button", { name: "+ Add step" }).click();
        await page.getByRole("menuitem", { name: /Add agent task/ }).click();
      }
      await page.getByRole("tab", { name: "JSON" }).click();
      const json = page.getByLabel("Workflow JSON draft");
      const newerJson = {
        ...(await json.evaluate((element) =>
          JSON.parse((element as HTMLTextAreaElement).value),
        )),
        name: `Unapplied JSON ${width}`,
      };
      await json.fill(JSON.stringify(newerJson, null, 2));
      await page.getByRole("tab", { name: "BUILD" }).click();
      const name = page.getByLabel("Workflow name");
      await name.focus();
      const scrollTop = await page
        .locator(".workflow-surface")
        .evaluate((surface) => {
          surface.scrollTop = surface.scrollHeight;
          return surface.scrollTop;
        });
      expect(scrollTop).toBeGreaterThan(0);
      await name.evaluate((input, suffix) => {
        Object.getOwnPropertyDescriptor(
          HTMLInputElement.prototype,
          "value",
        )!.set!.call(input, `${input.value}${suffix}`);
        input.dispatchEvent(new Event("input", { bubbles: true }));
        input.dispatchEvent(new Event("change", { bubbles: true }));
      }, `Blocked Build ${width}`);
      const jsonDialog = page.getByRole("alertdialog", {
        name: "Resolve JSON draft before editing Build",
      });
      await assertGeometryAndBackdrop(jsonDialog, width, height, name);
      const keepEditingJson = page.getByRole("button", {
        name: "Keep editing JSON",
      });
      await expect(keepEditingJson).toBeFocused();
      await page.keyboard.press("Shift+Tab");
      await expect(
        page.getByRole("button", { name: "Discard JSON draft" }),
      ).toBeFocused();
      await page.keyboard.press("Tab");
      await expect(keepEditingJson).toBeFocused();
      await page.keyboard.press("Escape");
      await expect(jsonDialog).toBeHidden();
      await expect(name).toBeFocused();
      await page.getByRole("tab", { name: "JSON" }).click();
      await expect(json).toHaveValue(/Unapplied JSON/);

      await page.getByRole("button", { name: "Cancel", exact: true }).click();
      await page.getByRole("button", { name: "Discard changes" }).click();
    }
  } finally {
    await app.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("double Save defers only a real create IPC response and keeps the persisted workflow route", async () => {
  const root = fs.mkdtempSync(
    path.join(os.tmpdir(), "pi-deck-builder-double-save-"),
  );
  const home = path.join(root, "pideck-home");
  const storeFile = path.join(home, "workflows.json");
  const { app, page } = await launch({
    // The local fake Pi keeps this provider-free. workflows:create still uses
    // the registered validated main-process handler and WorkflowStore; all
    // persistence assertions read that actual store file, never a mocked list.
    PI_DECK_BACKEND: "real",
    PI_DECK_PI_BINARY: fakePiBinary(root),
    PI_DECK_PROJECT_CWD: root,
    PI_CODING_AGENT_DIR: path.join(root, "agent"),
    PI_DECK_HOME: home,
    PI_DECK_USER_DATA_DIR: path.join(root, "user-data"),
  });
  try {
    await app.evaluate(({ ipcMain }) => {
      type InvokeHandler = (...args: unknown[]) => unknown;
      const handlers = (
        ipcMain as unknown as { _invokeHandlers: Map<string, InvokeHandler> }
      )._invokeHandlers;
      const original = handlers.get("workflows:create");
      if (!original)
        throw new Error("Missing validated workflows:create handler");
      let release!: () => void;
      const responseGate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const observed = {
        invocations: 0,
        originalOutcomes: [] as boolean[],
        release,
      };
      (
        globalThis as unknown as {
          __workflowBuilderDeferredCreate: typeof observed;
        }
      ).__workflowBuilderDeferredCreate = observed;
      handlers.set("workflows:create", (...args) => {
        observed.invocations += 1;
        // Run the original validated handler and real WorkflowStore immediately.
        // Only its renderer response remains deferred.
        const response = Promise.resolve().then(() => original(...args));
        response.then(
          () => observed.originalOutcomes.push(true),
          () => observed.originalOutcomes.push(false),
        );
        return response.then(
          async (value) => {
            await responseGate;
            return value;
          },
          async (error) => {
            await responseGate;
            throw error;
          },
        );
      });
    });

    await page.getByRole("button", { name: "Agent Workflows" }).click();
    await page.getByRole("button", { name: "New workflow" }).click();
    await page.getByLabel("Workflow name").fill("Deferred canonical workflow");
    const save = page.getByRole("button", {
      name: "Save workflow",
      exact: true,
    });
    // Deliver both activations in one renderer turn, before React can paint
    // the disabled button. This is the real repeated-activation race.
    await save.evaluate((button) => {
      (button as HTMLButtonElement).click();
      (button as HTMLButtonElement).click();
    });

    // A synchronous App fence permits exactly one real IPC request. A mocked
    // list would miss both the validated handler and atomic disk persistence.
    await expect
      .poll(() =>
        app.evaluate(
          () =>
            (
              globalThis as unknown as {
                __workflowBuilderDeferredCreate: { invocations: number };
              }
            ).__workflowBuilderDeferredCreate.invocations,
        ),
      )
      .toBe(1);
    await expect
      .poll(() => {
        if (!fs.existsSync(storeFile)) return [];
        return JSON.parse(fs.readFileSync(storeFile, "utf8")).workflows.map(
          (workflow: { name: string }) => workflow.name,
        );
      })
      .toEqual(["Deferred canonical workflow"]);
    await expect
      .poll(() =>
        app.evaluate(
          () =>
            (
              globalThis as unknown as {
                __workflowBuilderDeferredCreate: {
                  originalOutcomes: boolean[];
                };
              }
            ).__workflowBuilderDeferredCreate.originalOutcomes,
        ),
      )
      .toEqual([true]);

    await app.evaluate(() =>
      (
        globalThis as unknown as {
          __workflowBuilderDeferredCreate: { release(): void };
        }
      ).__workflowBuilderDeferredCreate.release(),
    );
    await expect(
      page.getByRole("heading", { name: "Deferred canonical workflow" }),
    ).toBeVisible();
    expect(
      JSON.parse(fs.readFileSync(storeFile, "utf8")).workflows.map(
        (workflow: { name: string }) => workflow.name,
      ),
    ).toEqual(["Deferred canonical workflow"]);
    await expect(page.locator(".workflow-error")).toHaveCount(0);
    await expect(page.getByText(/workflow already exists/i)).toHaveCount(0);
  } finally {
    await app.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("step picker stays within the viewport and keeps every role reachable", async () => {
  const root = fs.mkdtempSync(
    path.join(os.tmpdir(), "pi-deck-step-picker-bounds-"),
  );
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
    const add = page.getByRole("button", {
      name: "+ Add step",
      exact: true,
    });
    const picker = page.getByRole("menu", { name: "Choose step type" });
    let stepCount = 1;
    for (const { width, height } of [
      { width: 900, height: 600 },
      { width: 1200, height: 800 },
      { width: 560, height: 600 },
    ]) {
      await page.setViewportSize({ width, height });
      await add.click();
      await expect(picker).toBeVisible();
      await expect(picker.getByRole("menuitem")).toHaveCount(4);
      const bounds = await picker.evaluate((menu) => {
        const rect = menu.getBoundingClientRect();
        return {
          menu: {
            left: rect.left,
            top: rect.top,
            right: rect.right,
            bottom: rect.bottom,
          },
          items: Array.from(menu.querySelectorAll('[role="menuitem"]')).map(
            (item) => {
              const itemRect = item.getBoundingClientRect();
              return {
                left: itemRect.left,
                top: itemRect.top,
                right: itemRect.right,
                bottom: itemRect.bottom,
              };
            },
          ),
          viewport: { width: window.innerWidth, height: window.innerHeight },
        };
      });
      expect(bounds.menu.left).toBeGreaterThanOrEqual(0);
      expect(bounds.menu.top).toBeGreaterThanOrEqual(0);
      expect(bounds.menu.right).toBeLessThanOrEqual(bounds.viewport.width);
      expect(bounds.menu.bottom).toBeLessThanOrEqual(bounds.viewport.height);
      for (const item of bounds.items) {
        expect(item.top).toBeGreaterThanOrEqual(bounds.menu.top);
        expect(item.bottom).toBeLessThanOrEqual(bounds.menu.bottom);
      }

      await page.getByRole("heading", { name: "New agent workflow" }).click();
      await expect(picker).toBeHidden();
      for (const index of width === 900 ? [0, 1, 2, 3] : [3]) {
        await add.focus();
        await page.keyboard.press("ArrowUp");
        const item = picker.getByRole("menuitem").nth(index);
        await page.keyboard.press("Home");
        for (let offset = 0; offset < index; offset += 1)
          await page.keyboard.press("ArrowDown");
        await expect(item).toBeFocused();
        await page.keyboard.press("Enter");
        await expect(picker).toBeHidden();
        await expect
          .poll(() => page.locator(".agent-workflow-step-card").count())
          .toBeGreaterThan(stepCount);
        stepCount = await page.locator(".agent-workflow-step-card").count();
      }
    }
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
