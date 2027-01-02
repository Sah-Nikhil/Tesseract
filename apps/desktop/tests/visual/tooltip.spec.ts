import { boardCard, expect, open, openBoard, pass, rail, test, type Page } from "./fixtures";

/**
 * `components/TooltipLayer.tsx` draws every `title=`, and a folder's tip says what is in it. Headless
 * Chromium never draws the system's tooltip, so "it doesn't show" is checked by its cause: the `title`
 * is off the element while the mouse rests on it.
 */

const tooltip = (page: Page) => page.getByRole("tooltip");
/** Long enough for any tooltip to have opened. */
const waited = (page: Page) => pass(page, 1000);

test("a title shows after half a second below its button, at once on the next, and both are left as they were", async ({ page }) => {
  await open(page);
  await rail(page, "Trash");
  // By element: a lifted title can't be found by its title.
  const restore = (await page.getByTitle("Restore").first().elementHandle());
  const purge = (await page.getByTitle("Delete permanently now").first().elementHandle());
  await restore.hover();
  expect(await restore.getAttribute("title")).toBeNull();
  expect(await restore.getAttribute("aria-label")).toBe("Restore"); // an icon button keeps its name
  await expect(tooltip(page)).toBeHidden();
  await pass(page, 500);
  await expect(tooltip(page)).toHaveText("Restore");
  const [button, tip] = [(await restore.boundingBox())!, (await tooltip(page).boundingBox())!];
  expect(tip.y).toBeGreaterThanOrEqual(button.y + button.height);

  // The neighbour's is shown before its half second could be over.
  const shown = page.evaluate(
    () =>
      new Promise<number>((done) => {
        const tip = document.querySelector<HTMLElement>("[role=tooltip]")!;
        let from = 0;
        document.addEventListener("pointerover", () => (from ||= performance.now()), true);
        const look = () => {
          if (from && !tip.hidden && tip.textContent === "Delete permanently now") done(performance.now() - from);
          else requestAnimationFrame(look);
        };
        look();
      }),
  );
  await purge.hover();
  expect(await shown).toBeLessThan(400);

  await page.mouse.move(700, 600);
  await expect(tooltip(page)).toBeHidden();
  expect(await restore.getAttribute("title")).toBe("Restore");
  expect(await restore.getAttribute("aria-label")).toBeNull();
  expect(await purge.getAttribute("title")).toBe("Delete permanently now");

  // A button with words of its own keeps them as its name.
  const empty = (await page.getByTitle("Permanently delete everything in Trash").elementHandle());
  await empty.hover();
  await expect(tooltip(page)).toHaveText("Permanently delete everything in Trash");
  expect(await empty.getAttribute("aria-label")).toBeNull();
});

test("a tooltip opens beside the rail and above the bottom edge, goes on a click, and is there in the Drawing editor", async ({ page }) => {
  await openBoard(page);
  const notes = page.locator("nav").first().getByRole("button").filter({ hasText: "Notes" });
  await notes.hover();
  await expect(tooltip(page)).toHaveText("Notes");
  const [entry, beside] = [(await notes.boundingBox())!, (await tooltip(page).boundingBox())!];
  expect(beside.x).toBeGreaterThanOrEqual(entry.x + entry.width);
  // Centred on the entry, so it points at it and not at the one below.
  expect(Math.abs(beside.y + beside.height / 2 - (entry.y + entry.height / 2))).toBeLessThanOrEqual(1);

  const pill = page.locator(".board-pill-dock").getByText("Pixel 8").first();
  await pill.hover();
  await expect(tooltip(page)).toContainText("Pixel 8");
  expect((await tooltip(page).boundingBox())!.y + (await tooltip(page).boundingBox())!.height).toBeLessThanOrEqual((await pill.boundingBox())!.y);
  await page.mouse.down();
  await page.mouse.up();
  await expect(tooltip(page)).toBeHidden();
  await waited(page);
  await expect(tooltip(page)).toBeHidden();
  await page.keyboard.press("Escape");

  // Drawn outside App, which returns early for this editor.
  await boardCard(page, "Drawing").dblclick();
  await page.locator(".excalidraw [title^='Hand']").first().hover();
  await expect(tooltip(page)).toHaveText(/^Hand/);
});

test("a title inside a titled element shows one tooltip, and both titles come back", async ({ page }) => {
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
  const titles = () => page.evaluate(() => ["outer", "inner"].map((id) => document.getElementById(id)!.getAttribute("title")));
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

test("a folder's tip says what is in it, a card's only what the card left out, and the focus opens neither", async ({ page }) => {
  await open(page);
  await rail(page, "Folders");
  const tip = page.locator("[data-slot=tooltip-content]");
  const card = (name: string) => page.locator(".collection-card").filter({ hasText: name }).first();
  const away = async () => {
    await page.mouse.move(5, 700);
    await expect(tip).toHaveCount(0);
  };
  await page.locator(".folder-row").filter({ hasText: "Research" }).first().hover();
  for (const says of ["Research", "2 Notes", "Created by Sync"]) await expect(tip).toContainText(says);
  await expect(tooltip(page).filter({ visible: true })).toHaveCount(1); // one, and Radix's own for screen readers
  await away();
  await card("Research").hover(); // "2 more", so it says which
  await expect(tip).toContainText("1 Website");
  await away();
  await card("Writing").locator(".collection-card-name").hover(); // names everything already, and its name fits
  await waited(page);
  await expect(tip).toHaveCount(0);
  await expect(page.locator(".app-tooltip")).toBeHidden();

  // A closing menu gives the focus back to the card.
  await card("Research").click({ button: "right" });
  await expect(page.getByRole("menuitem", { name: "Rename" })).toBeVisible();
  await page.mouse.move(700, 650);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menuitem", { name: "Rename" })).toHaveCount(0);
  await waited(page);
  await expect(tip).toHaveCount(0);
  await page.locator(".folder-chevron").first().focus();
  await page.keyboard.press("Tab");
  await waited(page);
  await expect(tip).toHaveCount(0);
});
