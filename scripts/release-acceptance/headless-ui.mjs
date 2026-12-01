import assert from "node:assert/strict";

// Metadata-only observers: never prevent events or manufacture input/scroll.
export async function observeNativeInput(page) {
  await page.evaluate(() => {
    window.__releaseInputStop?.();
    window.__releaseInput = [];
    const observe = (event) => {
      if (event.type === "keydown" && !["Enter", " "].includes(event.key))
        return;
      window.__releaseInput.push({
        type: event.type,
        trusted: event.isTrusted,
        ...(event.type === "wheel"
          ? { deltaY: event.deltaY }
          : { key: event.key }),
      });
      if (window.__releaseInput.length > 128) window.__releaseInput.shift();
    };
    window.addEventListener("keydown", observe, true);
    window.addEventListener("wheel", observe, { capture: true, passive: true });
    window.__releaseInputStop = () => {
      window.removeEventListener("keydown", observe, true);
      window.removeEventListener("wheel", observe, true);
    };
  });
}

export async function assertNativeKeys(page) {
  await page.waitForFunction(
    () =>
      window.__releaseInput?.filter(
        (event) => event.type === "keydown" && event.trusted,
      ).length >= 2,
  );
  assert.deepEqual(
    await page.evaluate(() =>
      window.__releaseInput
        .filter((event) => event.type === "keydown")
        .map(({ key, trusted }) => ({ key, trusted })),
    ),
    [
      { key: "Enter", trusted: true },
      { key: " ", trusted: true },
    ],
  );
}

export async function photographTaskPanel({
  page,
  panel,
  capture,
  assertInViewport,
  prefix,
}) {
  const timeline = page.locator(".timeline-scroll");
  const first = panel.getByRole("listitem").first();
  const last = panel.getByRole("listitem").last();
  // Native upward wheel establishes reader ownership. Programmatic scrolling
  // does not, and the production follow controller can legitimately undo it.
  const wheel = async (deltaY) => {
    const before = await page.evaluate(() => window.__releaseInput.length);
    await timeline.hover();
    await page.mouse.wheel(0, deltaY);
    await page.waitForFunction(
      ({ before, sign }) =>
        window.__releaseInput
          .slice(before)
          .some(
            (event) =>
              event.type === "wheel" &&
              event.trusted &&
              Math.sign(event.deltaY) === sign,
          ),
      { before, sign: Math.sign(deltaY) },
    );
  };
  await wheel(-100000);
  await assertInViewport(first);
  await capture(`${prefix}-top`);
  await assertInViewport(first);
  const deltaY = await last.evaluate((element) => {
    const viewport = element.closest(".timeline-scroll");
    if (!viewport) throw new Error("Task panel has no timeline viewport");
    const clip = viewport.getBoundingClientRect();
    return Math.max(
      0,
      element.getBoundingClientRect().bottom -
        Math.min(clip.bottom, innerHeight) +
        4,
    );
  });
  if (deltaY > 0) await wheel(deltaY);
  await assertInViewport(last);
  await capture(`${prefix}-bottom`);
  await assertInViewport(last);
  return { trustedWheel: true, firstAndLastFullyInViewport: true };
}
