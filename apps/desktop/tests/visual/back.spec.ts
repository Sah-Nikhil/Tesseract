import { expect, open, rail, test } from "./fixtures";

/**
 * v0.31.16: a note opened from a Custom Canvas has a Back that returns to that canvas
 * (the v0.17 box). Until now Notes had no Back at all, so the only way out was the
 * rail, which lands on the Inbox. Found failing on the test desktop 2026-09-29 and
 * again 2026-10-02.
 */
test("v0_31_16 a note opened from a Custom Canvas goes Back to that canvas", async ({ page }) => {
  await open(page);
  await page.locator(".board-card").filter({ hasText: "Field notes" }).first().dblclick();
  const note = page.locator(".board-card").filter({ hasText: "They never named a folder" }).first();
  await note.waitFor();
  await page.waitForTimeout(400);

  // Double-click edits a note card in place; "Open in editor" is the way to Notes.
  await note.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Open in editor" }).or(page.getByRole("button", { name: "Open in editor" })).click();
  await page.getByPlaceholder("Search notes", { exact: false }).waitFor();
  const back = page.getByRole("button", { name: "Back", exact: true });
  await expect(back).toBeVisible();
  await page.screenshot({ path: "../../screenshots/desktop/notes-back-from-canvas.png" });

  // v0.40.4: Back is in the corner of the pane, as far in as the buttons on the right.
  const header = page.locator("main header").filter({ has: back });
  const edges = async () => {
    const [h, b, t] = [(await header.boundingBox())!, (await back.boundingBox())!, (await header.getByTitle("Move to Trash").boundingBox())!];
    return [b.x - h.x, h.x + h.width - (t.x + t.width)];
  };
  expect(await edges()).toEqual([12, 12]);
  // The dates stand over the text with the room for it, and beside Back without.
  const dates = header.getByText(/^Created/);
  await page.setViewportSize({ width: 1600, height: 900 });
  const text = (await page.locator(".tiptap, .ProseMirror").first().boundingBox())!;
  expect(Math.abs((await dates.boundingBox())!.x - text.x)).toBeLessThan(8);
  await page.setViewportSize({ width: 1000, height: 700 });
  const b = (await back.boundingBox())!;
  expect((await dates.boundingBox())!.x).toBeCloseTo(b.x + b.width + 10, 0);
  expect(await edges()).toEqual([12, 12]);

  await back.click();
  await expect(page.locator(".board-card").filter({ hasText: "They never named a folder" }).first()).toBeVisible();
  await expect(page.getByPlaceholder("Search notes", { exact: false })).toHaveCount(0);
});

test("v0_31_16 Notes opened from the rail has no Back", async ({ page }) => {
  await open(page);
  await rail(page, "Notes");
  await page.getByPlaceholder("Search notes", { exact: false }).waitFor();
  await page.getByText("Cosine similarity over raw").first().click();
  await page.waitForTimeout(400);
  await expect(page.getByRole("button", { name: "Back", exact: true })).toHaveCount(0);
});

/**
 * v0.31.24: Back from a note opened inside a Collection returns to that Collection. The
 * Folders route kept no selection, so Back remounted Folders on its root (found on the test
 * desktop 2026-10-04).
 */
test("v0_31_24 a note opened inside a Collection goes Back to that Collection", async ({ page }) => {
  await open(page);
  await rail(page, "Folders");
  await page.getByText("Recent", { exact: false }).first().waitFor();
  await page.getByText("Research", { exact: true }).first().click();
  const row = page.getByText("The virtual table takes the insert", { exact: false }).first();
  await row.waitFor();
  await page.waitForTimeout(300);

  await row.dblclick();
  await page.getByPlaceholder("Search notes", { exact: false }).waitFor();
  await page.getByRole("button", { name: "Back", exact: true }).click();

  await expect(page.getByText("The virtual table takes the insert", { exact: false }).first()).toBeVisible();
  await expect(page.getByText("Cosine similarity over raw", { exact: false }).first()).toBeVisible();
  await page.screenshot({ path: "../../screenshots/desktop/folders-back-to-collection.png" });
});

/**
 * v0.31.25: the rail's Folders opens the start page even while a Collection is open in
 * Folders. The route was reset, but the screen wasn't remounted, so the Collection stayed
 * (found on the test desktop 2026-10-04; the user chose the start page).
 */
test("v0_31_25 the Folders rail leaves an open Collection for the start page", async ({ page }) => {
  await open(page);
  await rail(page, "Folders");
  await page.getByText("Research", { exact: true }).first().click();
  await page.getByText("The virtual table takes the insert", { exact: false }).first().waitFor();
  await rail(page, "Folders");
  await expect(page.getByText("Recent", { exact: false }).first()).toBeVisible();
  await expect(page.getByText(/\d+ object\(s\)/)).toHaveCount(0);
});

test("v0_31_24 the Folders rail still opens on the root", async ({ page }) => {
  await open(page);
  await rail(page, "Folders");
  await page.getByText("Research", { exact: true }).first().click();
  await page.getByText("The virtual table takes the insert", { exact: false }).first().waitFor();
  await rail(page, "Inbox");
  await rail(page, "Folders");
  await expect(page.getByText("Recent", { exact: false }).first()).toBeVisible();
});

/** v0.40: an open Collection, tag or Unfiled has a Back in its header, to the start page. */
test("v0_40 Back in the Folders header returns to the start page", async ({ page }) => {
  await open(page);
  await rail(page, "Folders");
  const header = page.locator(".folders-content-header");
  const back = header.getByRole("button", { name: "Back", exact: true });
  await expect(header.getByText("Quick Open")).toBeVisible();
  await expect(back).toHaveCount(0);

  await page.getByText("Research", { exact: true }).first().click();
  await expect(header.getByText("Research", { exact: true })).toBeVisible();
  await page.screenshot({ path: "../../screenshots/desktop/folders-header-back.png" });
  await back.click();
  await expect(header.getByText("Quick Open")).toBeVisible();
  await expect(back).toHaveCount(0);
});
