import { boardCard, expect, fitted, inspect, open, openBoard, pass, rail, searchFor, settled, test, type Page } from "./fixtures";

/**
 * A small window (800 by 600) with a side panel open. The spacing is the same at every width; something
 * steps aside instead: a list beside the content, the words on a toolbar.
 */

test.use({ viewport: { width: 800, height: 600 } });

const box = async (page: Page, selector: string) => (await page.locator(selector).first().boundingBox())!;
const right = (r: { x: number; width: number }) => r.x + r.width;

test("a canvas's toolbar keeps its words while there is room, drops them when there isn't, and never lies under the path", async ({ page }) => {
  await page.setViewportSize({ width: 1100, height: 720 });
  await openBoard(page);
  const toolbar = page.locator(".board-toolbar");
  const sync = toolbar.getByRole("button", { name: "Sync", exact: true });
  const inside = async (selector: string, by: number) => {
    const [board, it] = [await box(page, ".board"), await box(page, selector)];
    expect(it.x).toBeGreaterThanOrEqual(board.x + by);
    expect(right(it)).toBeLessThanOrEqual(right(board) - by);
  };
  const inspector = await inspect(page, "Cosine similarity");
  await settled(inspector);
  await expect(sync).not.toHaveAttribute("title");
  const word = (await sync.locator(".tb-word").elementHandle());
  await word.evaluate((el) => (el.textContent = "Syncing…")); // as wide as it gets
  await inside(".board-toolbar", 8);
  await word.evaluate((el) => (el.textContent = "Sync"));

  await page.setViewportSize({ width: 800, height: 600 });
  for (const name of ["Note", "Image", "PDF", "Bookmark", "Drawing", "Canvas", "Box", "Sync"]) {
    const button = toolbar.getByRole("button", { name, exact: true });
    await expect(button).toHaveAttribute("title", name);
    expect((await button.boundingBox())!.width).toBeLessThan(40);
  }
  await inside(".board-toolbar", 0);
  await inside(".board-pill-dock", 0);
  const zoom = await page.locator(".canvas-zoom-pill").boundingBox();
  if (zoom) expect(right(zoom)).toBeLessThanOrEqual((await box(page, ".board-pill-dock")).x);

  // On a Custom Canvas the path is there too, and an opening Inspector pushes the toolbar down a row.
  await page.setViewportSize({ width: 1100, height: 720 });
  await rail(page, "Inbox");
  await fitted(page);
  await boardCard(page, "Field notes").dblclick();
  await expect(page.locator(".canvas-crumbs")).toContainText("Field notes");
  await fitted(page);
  await settled(await inspect(page, "Write the second"));
  const [path, bar] = [await box(page, ".canvas-crumbs"), await box(page, ".board-toolbar")];
  expect(bar.y >= path.y + path.height || bar.x >= right(path)).toBe(true);
});

test("the lists of Notes, Folders and Insights step aside for the Inspector, and a memo's title keeps its header", async ({ page }) => {
  await open(page);
  await rail(page, "Notes");
  const search = page.getByPlaceholder("Search notes");
  await page.getByText("Cosine similarity over raw").first().click();
  await page.getByTitle("Show Inspector").click();
  await expect(search).toBeHidden();
  expect((await box(page, ".ProseMirror")).width).toBeGreaterThanOrEqual(360);
  await page.getByTitle("Hide Inspector").click();
  await expect(search).toBeVisible();

  await rail(page, "Folders");
  await page.getByText("Research", { exact: true }).first().click();
  await page.locator(".content-row").first().click();
  await expect(page.locator(".folders-sidebar")).toBeHidden();
  expect((await box(page, ".content-row")).width).toBeGreaterThanOrEqual(360);
  await page.getByTitle("Close").first().click();
  await expect(page.locator(".folders-sidebar")).toBeVisible();

  await rail(page, "Insights");
  const work = page.getByRole("heading", { name: "Background work" });
  await page.getByTitle("Background work").click();
  await expect(work).toBeVisible();
  await page.getByRole("button", { name: /^Cosine similarity over raw/ }).click();
  const inspector = page.getByRole("complementary", { name: "Inspector" });
  await expect(inspector).toBeVisible();
  await expect(work).toHaveCount(0);
  await settled(inspector);
  expect((await box(page, "[data-insight]")).width).toBeGreaterThanOrEqual(360);

  await rail(page, "Inbox");
  await fitted(page);
  await boardCard(page, "Walk-and-talk").dblclick({ position: { x: 100, y: 12 } });
  const header = page.locator("header").first();
  await expect(header).toContainText("2026");
  await page.getByTitle("Show Inspector").click();
  await expect(header).not.toContainText("2026");
  expect(await header.locator("strong").evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
});

test("Search stays inside the window: the cards on its board, and the popup at its smallest", async ({ page }) => {
  await open(page);
  await searchFor(page, "the");
  const cards = page.locator("[tabindex='0'][aria-label].absolute");
  await expect.poll(() => cards.count()).toBeGreaterThan(4);
  expect(Math.max(...(await cards.evaluateAll((els) => els.map((e) => e.getBoundingClientRect().right))))).toBeLessThanOrEqual(800);

  await page.setViewportSize({ width: 800, height: 500 });
  await page.keyboard.press("Control+k");
  const popup = page.getByRole("dialog");
  await popup.getByPlaceholder("Search your Vault…").fill("the");
  await expect(popup.getByRole("option").nth(3)).toBeVisible();
  await pass(page, 500);
  await settled(popup);
  const r = (await popup.boundingBox())!;
  expect(r.y).toBeGreaterThanOrEqual(0);
  expect(r.y + r.height).toBeLessThanOrEqual(500);
});
