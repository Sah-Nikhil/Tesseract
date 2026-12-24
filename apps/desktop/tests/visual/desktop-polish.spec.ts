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
  const tip = page.locator("[data-slot=tooltip-content]");
  // "Unfiled" comes first and is no folder.
  await page.locator(".folder-row").filter({ hasText: "Research" }).first().hover();
  await expect(tip).toContainText("Research");
  await expect(tip).toContainText("2 Notes");
  await expect(tip).toContainText("Created by Sync");
  await expect(tooltip(page).filter({ visible: true })).toHaveCount(1); // Radix's own, for screen readers
  await page.waitForTimeout(250);
  await expect(page).toHaveScreenshot("polish-folder-tooltip.png");

  // This card says "2 more", so it tells you what they are.
  await page.mouse.move(5, 700);
  await expect(tip).toHaveCount(0);
  const card = (name: string) => page.locator(".collection-card").filter({ hasText: name }).first();
  await card("Research").hover();
  await expect(tip).toContainText("1 Website");

  // This one names everything already, and its name fits.
  await page.mouse.move(5, 700);
  await expect(tip).toHaveCount(0);
  await card("Writing").locator(".collection-card-name").hover();
  await page.waitForTimeout(800);
  await expect(tip).toHaveCount(0);
  await expect(page.locator(".app-tooltip")).toBeHidden();
});

test("v0_40_4 focus never opens a folder's tooltip: not a closing menu's, not Tab's", async ({ page }) => {
  await open(page);
  await rail(page, "Folders");
  const tip = page.locator("[data-slot=tooltip-content]");
  await page.locator(".collection-card").filter({ hasText: "Research" }).first().click({ button: "right" });
  await page.getByRole("menuitem", { name: "Rename" }).waitFor();
  await page.mouse.move(700, 650);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menuitem", { name: "Rename" })).toHaveCount(0);
  await page.waitForTimeout(900);
  await expect(tip).toHaveCount(0);

  await page.locator(".folder-chevron").first().focus();
  await page.keyboard.press("Tab");
  await page.waitForTimeout(700);
  await expect(tip).toHaveCount(0);
});
