import { expect, open, rail, test, type Page } from "./fixtures";

/** v0.40.4: drawings on dark cards, one tooltip at a time, and cards that stand clear of their box. */

const tooltip = (page: Page) => page.getByRole("tooltip");
const thumb = (page: Page) => page.locator(".board-card .card-drawing img").first();

/** Perceived lightness (OKLab L, 0 to 1) of an element's background, read back from a canvas. */
const lightness = (page: Page, selector: string) =>
  page.locator(selector).first().evaluate((el) => {
    const c = document.createElement("canvas").getContext("2d")!;
    c.fillStyle = getComputedStyle(el).backgroundColor;
    c.fillRect(0, 0, 1, 1);
    const [r, g, b] = [...c.getImageData(0, 0, 1, 1).data].map((v) => (v / 255) ** 2.2);
    return Math.cbrt(0.2126 * r + 0.7152 * g + 0.0722 * b);
  });

for (const theme of ["dark", "light"] as const) {
  test.describe(theme, () => {
    test.use({ theme });

    test(`v0_40_4 a drawing's black strokes are flipped only on a dark card (${theme})`, async ({ page }) => {
      await open(page);
      const src = decodeURIComponent((await thumb(page).getAttribute("src"))!);
      expect(src.includes("invert(93%)")).toBe(theme === "dark");
      await page.waitForTimeout(400);
      await expect(page).toHaveScreenshot(`polish-inbox-${theme}.png`);
      await page.locator(".board-card").filter({ has: page.locator(".card-drawing img") }).first()
        .screenshot({ path: `../../screenshots/desktop/polish-drawing-${theme}.png` });
    });

    test(`v0_40_4 a card stands clear of its box, and the box of the canvas (${theme})`, async ({ page }) => {
      await open(page);
      await page.locator(".board-box").first().waitFor();
      const card = await lightness(page, ".board-card");
      const box = await lightness(page, ".board-box");
      const canvas = await lightness(page, "body");
      // It was 0.02 in dark, which nobody could see.
      expect(card - box).toBeGreaterThan(theme === "dark" ? 0.06 : 0.03);
      expect(canvas - box).toBeGreaterThan(0.015);
    });
  });
}

test("v0_40_4 a title inside a titled element shows one tooltip, and both titles come back", async ({ page }) => {
  await open(page);
  await rail(page, "Trash");
  // A pair of its own, so the test does not depend on which screen nests titles today.
  await page.evaluate(() => {
    const outer = document.createElement("div");
    outer.id = "outer";
    outer.title = "Outer";
    outer.style.cssText = "position:fixed;left:300px;top:300px;width:200px;height:100px;z-index:90";
    outer.innerHTML = '<div id="inner" title="Inner" style="width:60px;height:40px">x</div>';
    document.body.append(outer);
  });
  const titles = () =>
    page.evaluate(() => ["outer", "inner"].map((id) => document.getElementById(id)!.getAttribute("title")));

  await page.mouse.move(320, 310);
  await expect(tooltip(page)).toHaveText("Inner");
  expect(await titles()).toEqual([null, null]); // nothing left for Windows to show beside it

  await page.mouse.move(450, 380);
  await expect(tooltip(page)).toHaveText("Outer");
  expect(await titles()).toEqual([null, "Inner"]);

  await page.mouse.move(700, 600);
  await expect(tooltip(page)).toBeHidden();
  expect(await titles()).toEqual(["Outer", "Inner"]);
});

test("v0_40_4 a folder in the sidebar says what is in it; a card adds only what it left out", async ({ page }) => {
  await open(page);
  await rail(page, "Folders");
  // "Unfiled" comes first and is no folder, so it has no title.
  const row = page.locator(".folder-row[title]").first();
  await (await row.elementHandle()).hover();
  await expect(tooltip(page)).toHaveText(/^(Empty|\d+ [\s\S]+)Created by (you|Sync)$/);
  await page.waitForTimeout(200);
  await expect(page).toHaveScreenshot("polish-folder-tooltip.png");

  // A name that fits is not repeated in a tooltip.
  await page.mouse.move(5, 700);
  await page.locator(".collection-card-name").first().hover();
  await page.waitForTimeout(800);
  await expect(tooltip(page)).toBeHidden();
});
