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
  await page.mouse.move(700, 600); // Row actions show on hover; this is the row at rest.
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
  await page.mouse.move(700, 600);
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

test("Insights — one group of every kind", async ({ page }) => {
  await open(page);
  await rail(page, "Insights");
  // All five kinds the screen can draw are in the fixture Vault at once: duplicate,
  // relationship suggestion, duplicate tags, imported placement, Collection tag. Many of
  // each, and the open cards, are in `insights.spec.ts` (v0.40.4).
  await ready(page, "Possible duplicate");
  await expect(page).toHaveScreenshot("insights.png");
});

/**
 * v0.30 (ADR-0045): the state the whole phase exists for — nothing to show, and a
 * reason. The fixture queue has two `embed_text` pending, one `summarize` pending and
 * one failed caption, so the feed being empty is *not* the same as the Vault being
 * idle, and the sentence has to say which.
 */
test("Insights — an empty feed, with work still queued", async ({ page }) => {
  await page.addInitScript(() => {
    const install = window.setInterval(() => {
      const mock = (window as unknown as {
        __tesseract_mock?: { setCommand: (c: string, h: () => unknown) => void };
      }).__tesseract_mock;
      if (!mock) return;
      window.clearInterval(install);
      mock.setCommand("list_insights", () => []);
      mock.setCommand("pending_insights_count", () => 0);
    }, 0);
  });
  await open(page);
  await rail(page, "Insights");
  await ready(page, "Background work");
  await expect(page).toHaveScreenshot("insights-empty-with-queue.png");
});

/**
 * v0.30 D2's risk, and the reason it is a screenshot rather than an assertion: three
 * columns at the default 1100px window leave the feed about 432px, ~384px of content
 * inside its `p-6`. A `RelationshipCard` is the widest thing that can land there
 * (radio labels plus two Object previews), so this is the shot that says whether the
 * measurement survives contact.
 */
test("Insights — the feed between the panel and an open Inspector", async ({ page }) => {
  await open(page);
  await rail(page, "Insights");
  await ready(page, "Possible duplicate");
  // Open the Inspector from a RelationshipCard's own preview — that card is the
  // widest thing the feed can draw, and it has to stay usable in what is left.
  // Deliberately a title from the *feed*: the first draft clicked the failed job's
  // Object title, which now appears in the Background work panel too, so `.first()`
  // matched the panel, nothing opened, and the shot showed two columns while
  // claiming to show three.
  // `getByText`, not `getByRole`: `ObjectPreview`'s title is an underlined div with
  // an `onClick`, so it has no role at all. v0.40.4: the card is behind its group and row.
  await page.getByRole("button", { name: /^Related notes/ }).click();
  await page.getByRole("button", { name: /^Review .*llama\.cpp server flags/ }).click();
  await page.getByText("llama.cpp server flags", { exact: true }).first().click();
  await page.waitForTimeout(700);
  await expect(page).toHaveScreenshot("insights-three-columns.png");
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
  await page.keyboard.type("the");
  await page.waitForTimeout(600);
  await page.keyboard.press("Enter");
  await page.waitForTimeout(900);
  await expect(page).toHaveScreenshot("search-results.png");
});

test("v0_34 a Search card fits a two-line title and a two-line snippet", async ({ page }) => {
  await open(page);
  await page.locator("body").press("Control+k");
  await page.waitForTimeout(300);
  await page.keyboard.type("the");
  await page.waitForTimeout(600);
  await page.keyboard.press("Enter");
  await page.waitForTimeout(900);

  const heights = await page.evaluate(() => {
    const snippet = document.querySelector<HTMLElement>("p.line-clamp-2")!;
    const title = snippet.previousElementSibling as HTMLElement;
    title.textContent = "A title long enough to wrap onto a second line and then some ".repeat(3);
    snippet.textContent = "A snippet long enough to wrap onto a second line and then some ".repeat(3);
    // Layout heights, not `clientHeight`, which would round a clipped pixel away.
    return [title, snippet].map((el) => parseFloat(getComputedStyle(el).height));
  });

  // Two whole lines each: 20px and 18px.
  expect(heights).toEqual([40, 36]);
});

test("the keyboard shortcuts sheet", async ({ page }) => {
  await open(page);
  // Its own binding, and the only way to this surface.
  await page.locator("body").press("Control+/");
  await page.waitForTimeout(400);
  await expect(page).toHaveScreenshot("shortcuts-help.png");
});
