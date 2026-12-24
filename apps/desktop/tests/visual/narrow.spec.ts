import { expect, open, rail, test, type Page } from "./fixtures";

/**
 * v0.40: a small window (800x600) with a side panel open. The spacing is the same at every
 * width; something steps aside instead: a list beside the content, the words on a toolbar.
 */

test.use({ viewport: { width: 800, height: 600 } });

const inspectCard = async (page: Page, text: string) => {
  await page.locator(".board-card").first().waitFor();
  await page.waitForTimeout(600);
  await page.locator(".board-card").filter({ hasText: text }).first().click({ button: "right", position: { x: 20, y: 12 } });
  await page.getByText("Inspector", { exact: true }).first().click();
  await page.waitForTimeout(500);
};

const box = async (page: Page, selector: string) => (await page.locator(selector).first().boundingBox())!;

test("v0_40 Insights: the Background work panel gives its room to the Inspector and comes back", async ({ page }) => {
  await open(page);
  await rail(page, "Insights");
  const panel = page.getByRole("heading", { name: "Background work" });
  await expect(panel).toBeVisible();
  await page.getByRole("button", { name: /^Related notes/ }).click();
  await page.getByRole("button", { name: /^Review .*llama\.cpp server flags/ }).click();
  await page.getByText("llama.cpp server flags", { exact: true }).first().click();
  await expect(panel).toHaveCount(0);
  // The feed's own column: a group, without the page padding around it.
  const card = page.locator("section").filter({ has: page.getByRole("button", { name: /^Possible duplicates/ }) });
  expect((await card.boundingBox())!.width).toBeGreaterThanOrEqual(360);
  await page.getByTitle("Close").first().click();
  await expect(panel).toBeVisible();
});

test("v0_40 Inbox: the toolbar drops its words, keeps its names, and nothing overlaps", async ({ page }) => {
  await open(page);
  await inspectCard(page, "Cosine similarity");
  const board = await box(page, ".board");
  const inside = (r: { x: number; width: number }) => r.x >= board.x && r.x + r.width <= board.x + board.width;

  const toolbar = await box(page, ".board-toolbar");
  expect(inside(toolbar)).toBe(true);
  for (const name of ["Note", "Image", "PDF", "Bookmark", "Drawing", "Canvas", "Box", "Sync"]) {
    const button = page.locator(".board-toolbar").getByRole("button", { name, exact: true });
    await expect(button).toHaveAttribute("title", name);
    expect((await button.boundingBox())!.width).toBeLessThan(40);
  }

  const dock = await box(page, ".board-pill-dock");
  expect(inside(dock)).toBe(true);
  const zoom = await page.locator(".canvas-zoom-pill").boundingBox();
  if (zoom) expect(zoom.x + zoom.width).toBeLessThanOrEqual(dock.x);
  await expect(page).toHaveScreenshot("narrow-inbox-inspector.png");
});

test("v0_40 Inbox: words stay on the toolbar while there is room, also while it syncs", async ({ page }) => {
  await page.setViewportSize({ width: 1100, height: 720 });
  await open(page);
  await inspectCard(page, "Cosine similarity");
  const button = page.locator(".board-toolbar").getByRole("button", { name: "Sync", exact: true });
  await expect(button).not.toHaveAttribute("title");
  await button.locator(".tb-word").evaluate((el) => (el.textContent = "Syncing…"));
  const board = await box(page, ".board");
  const toolbar = await box(page, ".board-toolbar");
  expect(toolbar.x).toBeGreaterThanOrEqual(board.x + 8);
  expect(toolbar.x + toolbar.width).toBeLessThanOrEqual(board.x + board.width - 8);
});

test("v0_40 Notes and Folders: the list steps aside for the Inspector and comes back", async ({ page }) => {
  await open(page);
  await rail(page, "Notes");
  const search = page.getByPlaceholder("Search notes", { exact: false });
  await search.waitFor();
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
});

test("v0_40 Search: no card on the board is cut at the window's edge", async ({ page }) => {
  await open(page);
  await page.locator("body").press("Control+k");
  await page.waitForTimeout(300);
  await page.keyboard.type("the");
  await page.waitForTimeout(600);
  await page.keyboard.press("Enter");
  await page.waitForTimeout(900);
  const rights = await page.locator("[tabindex='0'][aria-label].absolute").evaluateAll((els) => els.map((e) => e.getBoundingClientRect().right));
  expect(rights.length).toBeGreaterThan(4);
  expect(Math.max(...rights)).toBeLessThanOrEqual(800);
});

test("v0_40 a Custom Canvas: the toolbar drops a row when an opening Inspector pushes it under the breadcrumb", async ({ page }) => {
  await page.setViewportSize({ width: 1100, height: 720 });
  await open(page);
  await page.locator(".board-card").first().waitFor();
  await page.waitForTimeout(600);
  await page.locator(".board-card").filter({ hasText: "Field notes" }).first().dblclick();
  await page.waitForTimeout(700);
  await inspectCard(page, "Write the second");
  const crumbs = await box(page, ".canvas-crumbs");
  const toolbar = await box(page, ".board-toolbar");
  expect(toolbar.y >= crumbs.y + crumbs.height || toolbar.x >= crumbs.x + crumbs.width).toBe(true);
});

test("v0_40 a Voice Memo: the title keeps the header when the Inspector is open", async ({ page }) => {
  await open(page);
  await page.locator(".board-card").first().waitFor();
  await page.waitForTimeout(600);
  await page.locator(".board-card").filter({ hasText: "Walk-and-talk" }).first().dblclick({ position: { x: 100, y: 12 } });
  const title = page.locator("header strong").first();
  await expect(page.locator("header")).toContainText("2026");
  await page.getByTitle("Show Inspector").click();
  await expect(page.locator("header").first()).not.toContainText("2026");
  expect(await title.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
});

test("v0_40 the Ctrl+K popup stays inside the smallest window with its results", async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 500 });
  await open(page);
  await page.locator("body").press("Control+k");
  await page.waitForTimeout(300);
  await page.keyboard.type("the");
  await page.getByText("to close").waitFor();
  await page.waitForTimeout(600);
  const popup = await box(page, '[role="dialog"]');
  expect(popup.y).toBeGreaterThanOrEqual(0);
  expect(popup.y + popup.height).toBeLessThanOrEqual(500);
});
