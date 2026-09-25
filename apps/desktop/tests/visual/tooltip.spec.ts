import { expect, open, rail, test, type Page } from "./fixtures";

/**
 * v0.30.9 (ADR-0047): `components/TooltipLayer.tsx` draws every `title=` in the app's
 * style. Headless Chromium never draws a system tooltip, so "Windows' box doesn't
 * appear" is checked the only way it can be: the `title` attribute is off the element
 * while the mouse rests on it, which is what the system tooltip needs to exist.
 */

const tooltip = (page: Page) => page.getByRole("tooltip");

async function box(page: Page, selector: string) {
  const b = await page.locator(selector).first().boundingBox();
  if (!b) throw new Error(`no box for ${selector}`);
  return b;
}

test("v0_30_9 a title shows as the app's tooltip after 500 ms, and the element is left as it was", async ({ page }) => {
  await open(page);
  await rail(page, "Trash");
  const restore = await page.getByTitle("Restore").first().elementHandle();
  const purge = await page.getByTitle("Delete permanently now").first().elementHandle();

  await restore.hover();
  // Lifted at once, so the system tooltip never gets its turn; ours waits.
  expect(await restore.getAttribute("title")).toBeNull();
  // An icon button keeps its accessible name while its title is off.
  expect(await restore.getAttribute("aria-label")).toBe("Restore");
  await page.waitForTimeout(250);
  await expect(tooltip(page)).toBeHidden();

  await expect(tooltip(page)).toHaveText("Restore");
  const button = (await restore.boundingBox())!;
  const tip = (await tooltip(page).boundingBox())!;
  expect(tip.y).toBeGreaterThanOrEqual(button.y + button.height); // below
  await page.waitForTimeout(200); // the zoom-in finishes
  await expect(page).toHaveScreenshot("tooltip-dark.png");

  // A neighbour opens at once, with no second wait.
  await purge.hover();
  await expect(tooltip(page)).toHaveText("Delete permanently now", { timeout: 150 });

  // Leaving puts everything back.
  const empty = await box(page, "text=Select an item to preview.");
  await page.mouse.move(empty.x + 10, empty.y + 60);
  await expect(tooltip(page)).toBeHidden();
  expect(await restore.getAttribute("title")).toBe("Restore");
  expect(await restore.getAttribute("aria-label")).toBeNull();
  expect(await purge.getAttribute("title")).toBe("Delete permanently now");
});

test("v0_30_9 a button with its own text gets no aria-label from its title", async ({ page }) => {
  await open(page);
  await rail(page, "Trash");
  const empty = await page.getByTitle("Permanently delete everything in Trash").elementHandle();
  await empty.hover();
  await expect(tooltip(page)).toHaveText("Permanently delete everything in Trash");
  // Its name stays "Empty Trash", its visible text.
  expect(await empty.getAttribute("aria-label")).toBeNull();
});

test("v0_30_9 near the bottom edge it opens above, and a click hides it until the mouse leaves", async ({ page }) => {
  await open(page);
  await page.locator(".board-card").first().waitFor();
  const pill = await page.locator(".board-pill-dock [title]").filter({ hasText: "Pixel 8" }).first().elementHandle();
  await pill.hover();
  await expect(tooltip(page)).toBeVisible();
  const pillBox = (await pill.boundingBox())!;
  const tip = (await tooltip(page).boundingBox())!;
  expect(tip.y + tip.height).toBeLessThanOrEqual(pillBox.y);

  await page.mouse.down();
  await page.mouse.up();
  await expect(tooltip(page)).toBeHidden();
  await page.waitForTimeout(700);
  await expect(tooltip(page)).toBeHidden();
});

test("v0_30_9 the drawing editor gets the app's tooltips too, including Excalidraw's toolbar", async ({ page }) => {
  // `App.tsx` returns early for the drawing editor, so a layer mounted inside App never
  // existed here; it lives in `main.tsx` for that reason. Excalidraw's tool buttons use
  // `title`, so they get the app's tooltip like everything else.
  await open(page);
  await page.locator(".board-card").filter({ hasText: "canvas drawing" }).first().dblclick();
  const hand = page.locator(".excalidraw [title^='Hand']").first();
  await hand.waitFor();
  await hand.hover();
  await expect(tooltip(page)).toHaveText(/^Hand/);
});

test.describe("light theme", () => {
  test.use({ theme: "light" });

  test("v0_30_9 the rail's tooltips open to the right", async ({ page }) => {
    await open(page);
    await page.locator(".board-card").first().waitFor();
    await page.waitForTimeout(600);
    const notes = page.locator("nav").first().getByRole("button").filter({ hasText: "Notes" }).first();
    await notes.hover();
    await expect(tooltip(page)).toHaveText("Notes");
    const button = (await notes.boundingBox())!;
    const tip = (await tooltip(page).boundingBox())!;
    expect(tip.x).toBeGreaterThanOrEqual(button.x + button.width);
    // Centred on the button, so it points at "Notes" and not at the entry below it.
    expect(Math.abs(tip.y + tip.height / 2 - (button.y + button.height / 2))).toBeLessThanOrEqual(1);
    await page.waitForTimeout(200);
    await expect(page).toHaveScreenshot("tooltip-rail-light.png");
  });
});
