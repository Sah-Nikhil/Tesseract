import { boardCard, expect, hold, open, rail, railButton, sent, settings, test, withMock, type Page } from "./fixtures";
import { details, EMBEDDINGS, find, heading, settledPicture } from "./graph";

/** The Inbox or the Graph as the main view, and the create bar that stands in for the Inbox's top bar. */

const bar = (page: Page) => page.getByRole("dialog", { name: "Add to your Vault" });
const captions = (page: Page) => page.locator("nav").first().getByRole("button").allInnerTexts();
const toolbar = (page: Page) => page.locator(".board-toolbar");
const searchNotes = (page: Page) => page.getByPlaceholder("Search notes");
const searchVault = (page: Page) => page.getByPlaceholder("Search your Vault…");

/** Ctrl+N, a row, and its answer where it asks for one. */
async function create(page: Page, row: string, answer?: [field: string, text: string]) {
  await expect(page.locator("[data-radix-focus-guard]")).toHaveCount(0);
  await page.keyboard.press("Control+n");
  await bar(page).getByRole("option", { name: row }).click();
  if (!answer) return;
  await page.getByRole("textbox", { name: answer[0] }).fill(answer[1]);
  await page.keyboard.press("Enter");
}
/** Add images; the computer's file picker returns these names. */
async function addImages(page: Page, ...names: string[]) {
  await page.evaluate((p) => localStorage.setItem("tesseract-mock-picked", JSON.stringify(p)), names.map((n) => `C:/Pics/${n}`));
  await create(page, "Image");
}

test("Settings swaps the main view, and only that one is in the rail; on the Inbox Ctrl+N makes a Note at once", async ({ page }) => {
  await open(page);
  const only = async (view: string, other: string) => {
    await expect(railButton(page, view)).toBeVisible();
    expect((await captions(page))[0]).toContain(view);
    expect((await captions(page)).join()).not.toContain(other);
  };
  await only("Inbox", "Graph");
  await settings(page, "General");
  await page.getByRole("radio", { name: "Graph as the main view" }).click();
  await only("Graph", "Inbox");
  await page.keyboard.press("Alt+1");
  await expect(details(page)).toBeVisible();
  await expect(railButton(page, "Graph")).toHaveAttribute("aria-current", "page");

  await settings(page, "General");
  await page.getByRole("radio", { name: "Inbox as the main view" }).click();
  await only("Inbox", "Graph");
  await page.keyboard.press("Alt+1");
  await expect(toolbar(page)).toBeVisible();
  await page.keyboard.press("Control+n");
  await expect(searchNotes(page)).toBeVisible();
  await expect(bar(page)).toHaveCount(0);
});

test("away from the Graph, search opens what it finds, and Escape gives the caret back to the Note", async ({ page }) => {
  await open(page);
  const search = async (text: string, row: string) => {
    await page.keyboard.press("Control+k");
    await searchVault(page).fill(text);
    await expect(page.getByText("Results show in the Graph")).toHaveCount(0);
    await page.getByRole("option").nth(1).waitFor(); // the first row is always the full search
    await page.getByRole("option", { name: row }).last().click();
  };
  await search("Research", "Research Collection");
  await expect(page.locator(".folder-row.selected")).toContainText("Research");
  await search("Shipping", "Shipping Collection"); // Folders is the screen already, and still has to move
  await expect(page.locator(".folder-row.selected")).toContainText("Shipping");
  await search(EMBEDDINGS, EMBEDDINGS);
  await expect(searchNotes(page)).toBeVisible();
  const editor = page.locator(".ProseMirror").first();
  await editor.click();
  await page.keyboard.press("Control+k");
  await expect(searchVault(page)).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(editor).toBeFocused();
});

test.describe("with the Graph as the main view", () => {
  test.use({ mainView: "graph" });

  test("the app opens on the Graph, never draws the Inbox, and New offers everything its top bar has", async ({ page }) => {
    await page.addInitScript(() => {
      new MutationObserver(() => {
        if (document.querySelector(".board-toolbar")) (window as unknown as { sawInbox: boolean }).sawInbox = true;
      }).observe(document, { childList: true, subtree: true });
    });
    await open(page);
    await expect(details(page)).toBeVisible();
    expect(await page.evaluate(() => (window as unknown as { sawInbox?: boolean }).sawInbox)).toBeUndefined();

    const add = page.getByRole("button", { name: "New", exact: true });
    await add.hover();
    await expect(page.getByRole("tooltip")).toHaveText("New (Ctrl+N)"); // an icon alone
    await add.click();
    await expect(bar(page).getByRole("option")).toHaveText([/^Note/, /^Image/, /^PDF/, /^Bookmark/, /^Drawing/, /^Canvas/, /^Box/, /^Sync/]);
    // Escape in a question goes back to the list, and then closes.
    await bar(page).getByRole("option", { name: "Canvas" }).click();
    await expect(page.getByRole("textbox", { name: "New canvas" })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("combobox")).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(bar(page)).toHaveCount(0);

    await page.keyboard.press("Control+n");
    await page.keyboard.press("Enter"); // the first row, a Note
    await expect(searchNotes(page)).toBeVisible();
    await page.getByRole("button", { name: "Back", exact: true }).click();
    await expect(details(page)).toBeVisible();
  });

  test("a Bookmark, a Canvas and a Box are selected once made, and Escape leads back", async ({ page }) => {
    await open(page);
    await expect(details(page)).toBeVisible();
    await create(page, "Bookmark", ["Add bookmark", "not a link"]);
    await expect(page.getByRole("alert")).toHaveText("That isn't a web address.");
    await page.getByRole("textbox", { name: "Add bookmark" }).fill("https://example.com/desk");
    await page.keyboard.press("Enter");
    await expect(heading(page, "example.com/desk")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(details(page).getByText("Your Vault")).toBeVisible();

    await create(page, "Canvas", ["New canvas", "Marathon plan"]);
    await expect(heading(page, "Marathon plan")).toBeVisible();
    await page.keyboard.press("Control+Shift+B"); // the question for a box, with no list before it
    await page.getByRole("textbox", { name: "New box" }).fill("Recipes");
    await page.keyboard.press("Enter");
    await expect(heading(page, "Recipes")).toBeVisible();
  });

  test("several images light up together and are listed first, also from a scrolled panel; Escape goes back", async ({ page }) => {
    await open(page);
    await find(page, EMBEDDINGS);
    await addImages(page, "desk.png", "broken.png", "lamp.png", "chair.png");
    const added = details(page).getByRole("button", { name: /^Just added/ });
    await expect(added).toContainText("3");
    await expect(page.getByText("Added 3 images")).toBeVisible();
    await expect(page.getByText("Couldn’t add broken.png")).toBeVisible();
    await details(page).getByRole("button", { name: /lamp\.png/ }).first().click();
    await expect(heading(page, "lamp.png")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(added).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(heading(page, EMBEDDINGS)).toBeVisible();
    await page.keyboard.press("Escape");

    await page.setViewportSize({ width: 1100, height: 420 });
    const scroller = details(page).locator("> div").last();
    await expect(details(page).getByText("Your Vault")).toBeVisible();
    await scroller.evaluate((el) => el.scrollTo(0, 300));
    expect(await scroller.evaluate((el) => el.scrollTop)).toBe(300);
    await addImages(page, "sofa.png", "rug.png");
    await expect(added).toBeInViewport();
    await page.keyboard.press("Escape");
    await expect.poll(() => scroller.evaluate((el) => el.scrollTop)).toBe(300);
  });

  test("on an open Canvas the bar adds there, offers no Box inside a Canvas, and one broken file doesn't stop the others", async ({ page }) => {
    await open(page);
    await find(page, "Field notes");
    await details(page).getByRole("button", { name: "Open", exact: true }).click();
    const path = page.locator(".canvas-crumbs");
    await expect(path).toBeVisible();
    await expect(railButton(page, "Graph")).toHaveAttribute("aria-current", "page");
    await page.keyboard.press("Control+n");
    await expect(bar(page).getByText("Lands on this Canvas", { exact: true })).toBeVisible();
    await expect(bar(page).getByRole("option", { name: "Box" })).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(bar(page)).toHaveCount(0);
    await path.getByText("Inbox").click(); // the path still leads to the Inbox, which has a way back
    await expect(toolbar(page)).toBeVisible();
    await page.getByRole("button", { name: "Back to Graph" }).click();
    await expect(heading(page, "Field notes")).toBeVisible();

    await page.keyboard.press("Escape");
    await details(page).getByRole("button", { name: /^Inbox/ }).click();
    await details(page).getByRole("button", { name: "Open Inbox" }).click();
    await expect(toolbar(page)).toBeVisible();
    await addImages(page, "broken.png", "desk.png", "lamp.png");
    await expect(page.getByText("Added 2 images")).toBeVisible();
    await expect(page.getByText("Couldn’t add broken.png")).toBeVisible();
    await expect(boardCard(page, "lamp.png")).toBeVisible();
  });

  test("the bar gives the caret back to the Note being written; on another screen it offers to show what was added", async ({ page }) => {
    await open(page);
    await rail(page, "Notes");
    await page.getByText("Cosine similarity over raw").first().click();
    const editor = page.locator(".ProseMirror").first();
    await editor.click();
    await page.keyboard.press("Control+n");
    await expect(bar(page)).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(editor).toBeFocused();

    await rail(page, "Folders");
    await addImages(page, "desk.png");
    await expect(page.getByText("Added image")).toBeVisible();
    await expect(details(page)).toHaveCount(0);
    await page.getByRole("button", { name: "Show", exact: true }).click();
    await expect(heading(page, "desk.png")).toBeVisible();
  });

  test("what was made just before leaving is selected on the way back", async ({ page }) => {
    await open(page);
    await details(page).getByRole("button", { name: /^Inbox/ }).click();
    const graph = await hold(page, "vault_graph"); // so the new point isn't in it when the person leaves
    await create(page, "Bookmark", ["Add bookmark", "https://example.com/desk"]);
    await expect(page.getByText("Added bookmark")).toBeVisible();
    await details(page).getByRole("button", { name: "Open Inbox" }).click();
    await expect(toolbar(page)).toBeVisible();
    await graph.release();
    await page.getByRole("button", { name: "Back to Graph" }).click();
    await expect(heading(page, "example.com/desk")).toBeVisible();
  });

  test.describe("standing still", () => {
    test.use({ contextOptions: { reducedMotion: "reduce" } });
    test("there is one search: on the Graph it moves to the result, and brings the selected point back into view", async ({ page }) => {
      await open(page);
      await expect(details(page)).toBeVisible();
      // Words from inside the Note, which the Graph's own finder never looked at.
      await rail(page, "Search");
      await searchVault(page).fill("Subtract the mean");
      await page.getByRole("option").nth(1).click();
      await expect(heading(page, EMBEDDINGS)).toBeVisible();
      const framed = await settledPicture(page);
      for (let i = 0; i < 4; i++) await page.getByRole("button", { name: "Zoom in" }).click();
      expect((await settledPicture(page)).equals(framed)).toBe(false);
      await find(page, EMBEDDINGS);
      expect((await settledPicture(page)).equals(framed)).toBe(true);

      await page.keyboard.press("Control+k");
      await searchVault(page).fill("Research");
      await page.getByRole("option", { name: "Research Collection" }).click();
      await expect(heading(page, "Research")).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(heading(page, EMBEDDINGS)).toBeVisible();
    });
  });

  test("the phone's pill and its panel are on the Graph, and Sync keeps running across screens", async ({ page }) => {
    await open(page);
    const pill = page.getByRole("button", { name: /^Phone sync:/ });
    const syncNow = page.getByRole("button", { name: "Sync now" });
    await pill.click();
    await expect(syncNow).toBeVisible();
    await page.keyboard.press("Escape"); // the panel, and nothing behind it
    await expect(syncNow).toHaveCount(0);
    await expect(details(page)).toBeVisible();
    await page.setViewportSize({ width: 700, height: 600 }); // the pill's text is cut, never the controls
    await expect(pill).toBeInViewport({ ratio: 1 });
    await expect(page.getByRole("button", { name: "Fit all" })).toBeInViewport({ ratio: 1 });
    await pill.click();
    await page.getByRole("button", { name: "Open phone sync settings" }).click();
    await expect(page.getByRole("heading", { name: "Phone sync" })).toBeVisible();
    await page.setViewportSize({ width: 1100, height: 720 });

    await withMock(page, (mock) =>
      mock.setCommand("run_sync", () => {
        throw new Error("UNREVIEWED_IMPORTS:2");
      }),
    );
    const sync = await hold(page, "run_sync");
    await rail(page, "Graph");
    await page.getByRole("button", { name: "Sync", exact: true }).click();
    const running = page.getByRole("button", { name: "Syncing…" });
    await expect(running).toBeDisabled();
    await rail(page, "Notes");
    await rail(page, "Graph");
    await expect(running).toBeDisabled();
    await rail(page, "Notes");
    await sync.release();
    // Its question is asked wherever the person is by then.
    await expect(page.getByRole("alertdialog")).toContainText("2 imported folders are still unpinned");
    await page.getByRole("button", { name: "Review now" }).click();
    await expect(railButton(page, "Insights")).toHaveAttribute("aria-current", "page");
    expect(await sent(page, "run_sync")).toHaveLength(1);
  });
});
