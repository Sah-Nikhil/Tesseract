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

test("v0_31_24 the Folders rail still opens on the root", async ({ page }) => {
  await open(page);
  await rail(page, "Folders");
  await page.getByText("Research", { exact: true }).first().click();
  await page.getByText("The virtual table takes the insert", { exact: false }).first().waitFor();
  await rail(page, "Inbox");
  await rail(page, "Folders");
  await expect(page.getByText("Recent", { exact: false }).first()).toBeVisible();
});
