import { expect, open, rail, test, type Page } from "./fixtures";

/**
 * The light palette on the surfaces that have the most typography to get wrong.
 * `board.spec.ts` covers the Inbox and Insights in light; a person reading notes, filing
 * or changing a setting in light mode had no picture at all.
 */

test.use({ theme: "light" });

async function assertLight(page: Page) {
  expect(await page.evaluate(() => document.documentElement.classList.contains("dark"))).toBe(false);
}

test("Notes — a note open in the editor, in light", async ({ page }) => {
  await open(page);
  await rail(page, "Notes");
  await page.getByPlaceholder("Search notes", { exact: false }).waitFor();
  await page.getByText("Cosine similarity over raw").first().click();
  await page.mouse.move(700, 600); // Row actions show on hover; this is the row at rest.
  await page.waitForTimeout(600);
  await assertLight(page);
  await expect(page).toHaveScreenshot("notes-editor-light.png");
});

test("Folders — the root pane, in light", async ({ page }) => {
  await open(page);
  await rail(page, "Folders");
  await page.getByText("Recent", { exact: false }).first().waitFor();
  await page.waitForTimeout(400);
  await assertLight(page);
  await expect(page).toHaveScreenshot("folders-root-light.png");
});

test("Timeline, in light", async ({ page }) => {
  await open(page);
  await rail(page, "Timeline");
  await page.waitForTimeout(700);
  await assertLight(page);
  await expect(page).toHaveScreenshot("timeline-light.png");
});

test("Settings — General, in light", async ({ page }) => {
  await open(page);
  await rail(page, "Settings");
  await page.getByRole("heading", { name: "General" }).first().waitFor();
  await page.waitForTimeout(400);
  await assertLight(page);
  await expect(page).toHaveScreenshot("settings-general-light.png");
});

test("Search — the Ctrl+K popup, in light", async ({ page }) => {
  await open(page);
  await page.locator("body").press("Control+k");
  await page.waitForTimeout(300);
  await page.keyboard.type("vec");
  await page.waitForTimeout(600);
  await assertLight(page);
  await expect(page).toHaveScreenshot("search-popup-light.png");
});
