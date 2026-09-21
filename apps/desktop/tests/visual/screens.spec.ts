import { expect, open, rail, test, unhandledCommands, type Page } from "./fixtures";

/**
 * Every rail surface, one screenshot each, plus the second state each one has that a
 * first screenshot misses: a Folder with something selected, a note actually open, a
 * Trash row expanded into the canvas it came from.
 *
 * The rule for what earns a shot: a state a person can get into that looks different.
 * Not every permutation — a Collection with four members and one with five are the
 * same picture.
 */

/** Wait for a surface to have drawn, then let its entrance animation finish. */
async function ready(page: Page, marker: string) {
  await page.getByText(marker, { exact: false }).first().waitFor();
  await page.waitForTimeout(400);
}

/** The Notes sidebar is identified by its filter field, which is a placeholder — a
 *  placeholder is an attribute, never text, so `getByText` can never find one. */
async function notesReady(page: Page) {
  await page.getByPlaceholder("Search notes", { exact: false }).waitFor();
  await page.waitForTimeout(400);
}

test("Notes — the list", async ({ page }) => {
  await open(page);
  await rail(page, "Notes");
  await notesReady(page);
  await expect(page).toHaveScreenshot("notes-list.png");
});

test("Notes — a note open in the editor", async ({ page }) => {
  await open(page);
  await rail(page, "Notes");
  await notesReady(page);
  // `titleFor` derives a note's row label from its first line, not from
  // `objects.title` — so the text on screen is the note's opening sentence.
  await page.getByText("Cosine similarity over raw").first().click();
  await page.waitForTimeout(600); // TipTap mounts and parses the doc
  await expect(page).toHaveScreenshot("notes-editor.png");
});

test("Notes — a markdown note", async ({ page }) => {
  await open(page);
  await rail(page, "Notes");
  await notesReady(page);
  // v0.13/ADR-0016: stored as raw markdown, edited live through the same editor via
  // the load/save codec. It is a different code path, so it gets its own picture.
  await page.getByText("0.11.0", { exact: true }).first().click();
  await page.waitForTimeout(600);
  await expect(page).toHaveScreenshot("notes-editor-markdown.png");
});

test("Folders — the root pane", async ({ page }) => {
  await open(page);
  await rail(page, "Folders");
  // v0.20 D15: arriving at Folders always lands here — the Quick Open shelf and a
  // Recent list, answering "what do I actually use?" before "what is unfiled?".
  await ready(page, "Recent");
  await expect(page).toHaveScreenshot("folders-root.png");
});

test("Folders — a Collection's contents", async ({ page }) => {
  await open(page);
  await rail(page, "Folders");
  await ready(page, "Recent");
  await page.getByText("Research", { exact: true }).first().click();
  await page.waitForTimeout(400);
  await expect(page).toHaveScreenshot("folders-collection.png");
});

test("Folders — the Tags tab", async ({ page }) => {
  await open(page);
  await rail(page, "Folders");
  await ready(page, "Recent");
  await page.getByRole("tab", { name: "Tags" }).click();
  await page.waitForTimeout(400);
  await expect(page).toHaveScreenshot("folders-tags.png");
});

test("Timeline", async ({ page }) => {
  await open(page);
  await rail(page, "Timeline");
  await page.waitForTimeout(700);
  await expect(page).toHaveScreenshot("timeline.png");
});

test("Insights — one card of every kind", async ({ page }) => {
  await open(page);
  await rail(page, "Insights");
  // All five kinds the screen can draw are in the fixture Vault at once: duplicate,
  // relationship suggestion, duplicate tags, imported placement, Collection tag.
  await ready(page, "Possible duplicate");
  await expect(page).toHaveScreenshot("insights.png");
});

test("Trash", async ({ page }) => {
  await open(page);
  await rail(page, "Trash");
  await page.waitForTimeout(600);
  await expect(page).toHaveScreenshot("trash.png");
  expect(await unhandledCommands(page)).toEqual([]);
});

test("Search — the Ctrl+K popup", async ({ page }) => {
  await open(page);
  await page.locator("body").press("Control+k");
  await page.waitForTimeout(300);
  await page.keyboard.type("vec");
  await page.waitForTimeout(600); // the quick-search debounce
  await expect(page).toHaveScreenshot("search-popup.png");
});

test("Search — the results board", async ({ page }) => {
  await open(page);
  await page.locator("body").press("Control+k");
  await page.waitForTimeout(300);
  await page.keyboard.type("note");
  await page.waitForTimeout(600);
  await page.keyboard.press("Enter");
  await page.waitForTimeout(900);
  await expect(page).toHaveScreenshot("search-results.png");
});

test("the keyboard shortcuts sheet", async ({ page }) => {
  await open(page);
  // Its own binding, and the only way to this surface.
  await page.locator("body").press("Control+/");
  await page.waitForTimeout(400);
  await expect(page).toHaveScreenshot("shortcuts-help.png");
});
