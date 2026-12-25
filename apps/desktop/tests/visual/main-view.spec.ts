import { expect, open, rail, railButton, test, unhandledCommands, type Page } from "./fixtures";

/**
 * v0.42.1: the Inbox or the Graph as the main view, and the create bar that stands in for the
 * Inbox's top bar while the Graph is.
 */

const EMBEDDINGS = "Cosine similarity over raw embeddings scores every pair high";
const details = (page: Page) => page.getByRole("complementary", { name: "Graph details" });
const heading = (page: Page, name: string) => details(page).getByRole("heading", { level: 2, name });
const bar = (page: Page) => page.getByRole("dialog", { name: "Add to your Vault" });
const captions = (page: Page) => page.locator("nav").first().getByRole("button").allInnerTexts();
const pickFiles = (page: Page, ...paths: string[]) =>
  page.evaluate((p) => localStorage.setItem("tesseract-mock-picked", JSON.stringify(p)), paths);

/** Search, while the Graph is the live screen. The first row is the full search; the hits follow. */
async function find(page: Page, text: string) {
  // Shortcuts are off while a menu or a question is still closing.
  await expect(page.locator("[data-radix-focus-guard]")).toHaveCount(0);
  await page.keyboard.press("Control+k");
  await page.getByPlaceholder("Search your Vault…").fill(text);
  await page.getByRole("option", { name: text }).nth(1).click();
  await expect(heading(page, text)).toBeVisible();
}

test("v0_42_1 away from the Graph, search opens a Note and lists Collections too", async ({ page }) => {
  await open(page);
  const search = async (text: string, row: string) => {
    await page.keyboard.press("Control+k");
    await page.getByPlaceholder("Search your Vault…").fill(text);
    await expect(page.getByText("Results show in the Graph")).toHaveCount(0);
    // Not the first row, which is always the full search.
    await page.getByRole("option").nth(1).waitFor();
    await page.getByRole("option", { name: row }).last().click();
  };
  await search("Research", "Research Collection");
  await expect(page.locator(".folder-row.selected")).toContainText("Research");
  // Folders is the screen already, and still has to move.
  await search("Shipping", "Shipping Collection");
  await expect(page.locator(".folder-row.selected")).toContainText("Shipping");
  await search(EMBEDDINGS, EMBEDDINGS);
  await expect(page.getByPlaceholder("Search notes", { exact: false })).toBeVisible();
  // Escape gives the caret back to the Note.
  const editor = page.locator(".ProseMirror").first();
  await editor.click();
  await page.keyboard.press("Control+k");
  await expect(page.getByPlaceholder("Search your Vault…")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(editor).toBeFocused();
});

test("v0_42_1 Settings swaps the main view, and only that one is in the rail", async ({ page }) => {
  await open(page);
  expect((await captions(page))[0]).toContain("Inbox");
  expect((await captions(page)).join()).not.toContain("Graph");

  await rail(page, "Settings");
  await page.getByRole("radio", { name: "Graph as the main view" }).click();
  await expect(railButton(page, "Graph")).toBeVisible();
  expect((await captions(page))[0]).toContain("Graph");
  expect((await captions(page)).join()).not.toContain("Inbox");
  await page.screenshot({ path: "../../screenshots/desktop/settings-main-view.png" });

  await page.keyboard.press("Alt+1");
  await expect(details(page)).toBeVisible();
  await expect(railButton(page, "Graph")).toHaveAttribute("aria-current", "page");

  await rail(page, "Settings");
  await page.getByRole("radio", { name: "Inbox as the main view" }).click();
  await expect(railButton(page, "Inbox")).toBeVisible();
  await page.keyboard.press("Alt+1");
  await expect(page.locator(".board-toolbar")).toBeVisible();
  expect(await unhandledCommands(page)).toEqual([]);
});

test("v0_42_1 with the Inbox as main, Ctrl+N still makes a Note at once", async ({ page }) => {
  await open(page);
  await expect(page.locator(".board-toolbar")).toBeVisible();
  await page.keyboard.press("Control+n");
  await page.getByPlaceholder("Search notes", { exact: false }).waitFor();
  await expect(bar(page)).toHaveCount(0);
});

test.describe("with the Graph as main", () => {
  test.use({ mainView: "graph" });

  test("v0_42_1 the app opens on the Graph and never draws the Inbox", async ({ page }) => {
    await page.addInitScript(() => {
      new MutationObserver(() => {
        if (document.querySelector(".board-toolbar")) (window as unknown as { sawInbox: boolean }).sawInbox = true;
      }).observe(document, { childList: true, subtree: true });
    });
    await open(page);
    await expect(details(page)).toBeVisible();
    expect(await page.evaluate(() => (window as unknown as { sawInbox?: boolean }).sawInbox)).toBeUndefined();
  });

  for (const theme of ["dark", "light"] as const) {
    test.describe(theme, () => {
      test.use({ theme });
      test(`v0_42_1 Ctrl+N offers everything the Inbox's top bar has (${theme})`, async ({ page }) => {
        await open(page);
        await details(page).waitFor();
        await page.waitForTimeout(700);
        await page.screenshot({ path: `../../screenshots/desktop/graph-main-${theme}.png` });
        // New is an icon alone, so its tooltip has to name it and its keys.
        await page.getByRole("button", { name: "New", exact: true }).hover();
        await expect(page.getByRole("tooltip")).toHaveText("New (Ctrl+N)");
        await page.screenshot({ path: `../../screenshots/desktop/graph-new-tooltip-${theme}.png` });
        await page.keyboard.press("Control+n");
        await expect(bar(page)).toBeVisible();
        const rows = await bar(page).getByRole("option").allInnerTexts();
        expect(rows.map((r) => r.split("\n")[0])).toEqual([
          "Note", "Image", "PDF", "Bookmark", "Drawing", "Canvas", "Box", "Sync",
        ]);
        await page.waitForTimeout(300);
        await page.screenshot({ path: `../../screenshots/desktop/create-bar-${theme}.png` });
        await page.keyboard.press("Escape");
        await expect(bar(page)).toHaveCount(0);
        await page.getByRole("button", { name: "New", exact: true }).click();
        await expect(bar(page)).toBeVisible();
      });
    });
  }

  test("v0_42_1 a Note opens its editor and Back returns to the Graph", async ({ page }) => {
    await open(page);
    await details(page).waitFor();
    await page.keyboard.press("Control+n");
    await page.keyboard.press("Enter");
    await page.getByPlaceholder("Search notes", { exact: false }).waitFor();
    await page.getByRole("button", { name: "Back", exact: true }).click();
    await expect(details(page)).toBeVisible();
  });

  test("v0_42_1 a Bookmark asks for its link, and the new point is selected", async ({ page }) => {
    await open(page);
    await details(page).waitFor();
    await page.keyboard.press("Control+n");
    await page.getByRole("combobox").fill("link");
    await page.keyboard.press("Enter");
    const link = page.getByRole("textbox", { name: "Add bookmark" });
    await link.fill("not a link");
    await page.keyboard.press("Enter");
    await expect(page.getByRole("alert")).toHaveText("That isn't a web address.");
    await page.screenshot({ path: "../../screenshots/desktop/create-bar-bookmark.png" });
    await link.fill("https://example.com/desk");
    await page.keyboard.press("Enter");
    await expect(heading(page, "example.com/desk")).toBeVisible();
    // Escape leads back to where the person was.
    await page.keyboard.press("Escape");
    await expect(details(page).getByText("Your Vault")).toBeVisible();
  });

  test("v0_42_1 Escape in a question goes back to the list, then closes", async ({ page }) => {
    await open(page);
    await details(page).waitFor();
    await page.keyboard.press("Control+n");
    await page.getByRole("option", { name: "Canvas" }).click();
    await expect(page.getByRole("textbox", { name: "New canvas" })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("option", { name: "Canvas" })).toBeVisible();
    await expect(page.getByRole("combobox")).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
  });

  test("v0_42_1 a Canvas and a Box are selected once made", async ({ page }) => {
    await open(page);
    await details(page).waitFor();
    await page.keyboard.press("Control+n");
    await page.getByRole("option", { name: "Canvas" }).click();
    await page.getByRole("textbox", { name: "New canvas" }).fill("Marathon plan");
    await page.keyboard.press("Enter");
    await expect(heading(page, "Marathon plan")).toBeVisible();
    // "New box" has its own shortcut, which opens on the question.
    await page.keyboard.press("Control+Shift+B");
    await page.getByRole("textbox", { name: "New box" }).fill("Recipes");
    await page.keyboard.press("Enter");
    await expect(heading(page, "Recipes")).toBeVisible();
  });

  test("v0_42_1 several images light up together and are listed first", async ({ page }) => {
    await open(page);
    await details(page).waitFor();
    await find(page, EMBEDDINGS);

    await pickFiles(page, "C:/Pics/desk.png", "C:/Pics/broken.png", "C:/Pics/lamp.png", "C:/Pics/chair.png");
    await page.keyboard.press("Control+n");
    await page.getByRole("option", { name: "Image" }).click();
    const added = details(page).getByRole("button", { name: /^Just added/ });
    await expect(added).toContainText("3");
    await expect(page.getByText("Added 3 images")).toBeVisible();
    await expect(page.getByText("Couldn’t add broken.png")).toBeVisible();
    await page.waitForTimeout(900);
    await page.screenshot({ path: "../../screenshots/desktop/graph-just-added.png" });

    // One of them, back to the group, and back to where the person was before.
    await details(page).getByRole("button", { name: /lamp\.png/ }).first().click();
    await expect(heading(page, "lamp.png")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(added).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(heading(page, EMBEDDINGS)).toBeVisible();
    expect(await unhandledCommands(page)).toEqual([]);
  });

  test("v0_42_1 Just added is in sight from a scrolled overview, and Escape scrolls back", async ({ page }) => {
    await page.setViewportSize({ width: 1100, height: 420 });
    await open(page);
    await details(page).waitFor();
    const scroller = details(page).locator("> div").last();
    await scroller.evaluate((el) => el.scrollTo(0, 300));
    expect(await scroller.evaluate((el) => el.scrollTop)).toBe(300);
    await pickFiles(page, "C:/Pics/desk.png", "C:/Pics/lamp.png");
    await page.keyboard.press("Control+n");
    await page.getByRole("option", { name: "Image" }).click();
    await expect(details(page).getByRole("button", { name: /^Just added/ })).toBeInViewport();
    await page.keyboard.press("Escape");
    await expect.poll(() => scroller.evaluate((el) => el.scrollTop)).toBe(300);
  });

  test("v0_42_1 on an open Canvas a file that fails doesn't stop the others", async ({ page }) => {
    await open(page);
    await details(page).getByRole("button", { name: /^Inbox/ }).click();
    await details(page).getByRole("button", { name: "Open Inbox" }).click();
    await expect(page.locator(".board-toolbar")).toBeVisible();
    await pickFiles(page, "C:/Pics/broken.png", "C:/Pics/desk.png", "C:/Pics/lamp.png");
    await page.keyboard.press("Control+n");
    await page.getByRole("option", { name: "Image" }).click();
    await expect(page.getByText("Added 2 images")).toBeVisible();
    await expect(page.getByText("Couldn’t add broken.png")).toBeVisible();
    await expect(page.locator(".board-card").filter({ hasText: "lamp.png" })).toBeVisible();
  });

  test("v0_42_1 Escape gives the caret back to the Note being written", async ({ page }) => {
    await open(page);
    await rail(page, "Notes");
    await page.getByText("Cosine similarity over raw").first().click();
    const editor = page.locator(".ProseMirror").first();
    await editor.click();
    await page.keyboard.press("Control+n");
    await expect(bar(page)).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(bar(page)).toHaveCount(0);
    await expect(editor).toBeFocused();
  });

  test("v0_42_1 what was made just before leaving is selected on the way back", async ({ page }) => {
    await open(page);
    await details(page).waitFor();
    // Hold the snapshot back, so the new point isn't in it when the person leaves.
    await page.evaluate(() => {
      const w = window as unknown as {
        release: () => void;
        __TAURI_INTERNALS__: { invoke: (cmd: string, ...rest: unknown[]) => Promise<unknown> };
      };
      const invoke = w.__TAURI_INTERNALS__.invoke;
      const gate = new Promise<void>((open) => (w.release = open));
      w.__TAURI_INTERNALS__.invoke = async (cmd, ...rest) => {
        if (cmd === "vault_graph") await gate;
        return invoke(cmd, ...rest);
      };
    });
    await details(page).getByRole("button", { name: /^Inbox/ }).click();
    await page.keyboard.press("Control+n");
    await page.getByRole("option", { name: "Bookmark" }).click();
    await page.getByRole("textbox", { name: "Add bookmark" }).fill("https://example.com/desk");
    await page.keyboard.press("Enter");
    await expect(page.getByText("Added bookmark")).toBeVisible();
    await details(page).getByRole("button", { name: "Open Inbox" }).click();
    await expect(page.locator(".board-toolbar")).toBeVisible();
    await page.evaluate(() => (window as unknown as { release: () => void }).release());
    await page.getByRole("button", { name: "Back to Graph" }).click();
    await expect(heading(page, "example.com/desk")).toBeVisible();
  });

  test("v0_42_1 on another screen it says what was added and offers to show it", async ({ page }) => {
    await open(page);
    await rail(page, "Folders");
    await pickFiles(page, "C:/Pics/desk.png");
    await page.keyboard.press("Control+n");
    await page.getByRole("option", { name: "Image" }).click();
    await expect(page.getByText("Added image")).toBeVisible();
    await expect(details(page)).toHaveCount(0);
    await page.getByRole("button", { name: "Show", exact: true }).click();
    await expect(heading(page, "desk.png")).toBeVisible();
  });

  test("v0_42_1 on a Custom Canvas the bar adds there and offers no Box", async ({ page }) => {
    await open(page);
    await details(page).waitFor();
    await find(page, "Field notes");
    await details(page).getByRole("button", { name: "Open", exact: true }).click();
    await page.locator(".canvas-crumbs").waitFor();
    await expect(railButton(page, "Graph")).toHaveAttribute("aria-current", "page");
    await page.keyboard.press("Control+n");
    await expect(bar(page).getByText("Lands on this Canvas", { exact: true })).toBeVisible();
    await expect(bar(page).getByRole("option", { name: "Box" })).toHaveCount(0);
    await page.keyboard.press("Escape");
    // The breadcrumb still leads to the Inbox, which has a way back.
    await page.locator(".canvas-crumbs").getByText("Inbox").click();
    await expect(page.locator(".board-toolbar")).toBeVisible();
    await page.getByRole("button", { name: "Back to Graph" }).click();
    await expect(details(page)).toBeVisible();
  });

  test("v0_42_1 there is one search, and on the Graph it moves to the result", async ({ page }) => {
    await open(page);
    await details(page).waitFor();
    await expect(page.getByRole("button", { name: "Find in graph" })).toHaveCount(0);

    // Words from inside the Note, which the Graph's own finder never looked at.
    await rail(page, "Search");
    await page.getByPlaceholder("Search your Vault…").fill("Subtract the mean");
    await page.getByRole("option").nth(1).waitFor();
    await page.waitForTimeout(300);
    await page.screenshot({ path: "../../screenshots/desktop/graph-search.png" });
    await page.getByRole("option").nth(1).click();
    await expect(heading(page, EMBEDDINGS)).toBeVisible();

    await page.keyboard.press("Control+k");
    await page.getByPlaceholder("Search your Vault…").fill("Research");
    await page.getByRole("option", { name: "Research Collection" }).click();
    await expect(heading(page, "Research")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(heading(page, EMBEDDINGS)).toBeVisible();
  });

  test.describe("standing still", () => {
    test.use({ contextOptions: { reducedMotion: "reduce" } });
    test("v0_42_1 searching for the selected point brings it back into view", async ({ page }) => {
      const picture = async () => {
        await page.mouse.move(5, 5);
        await page.waitForTimeout(500);
        return page.locator("canvas").first().screenshot();
      };
      await open(page);
      await find(page, EMBEDDINGS);
      const framed = await picture();
      for (let i = 0; i < 4; i++) await page.getByRole("button", { name: "Zoom in" }).click();
      expect((await picture()).equals(framed)).toBe(false);
      await find(page, EMBEDDINGS);
      expect((await picture()).equals(framed)).toBe(true);
      await page.keyboard.press("Escape");
      await expect(details(page).getByText("Your Vault")).toBeVisible();
    });
  });

  test("v0_42_1 the phone sync pill and its panel are on the Graph too", async ({ page }) => {
    await open(page);
    const pill = page.getByRole("button", { name: /^Phone sync:/ });
    await expect(pill).toBeInViewport();
    await pill.click();
    await expect(page.getByRole("button", { name: "Sync now" }).first()).toBeVisible();
    await page.waitForTimeout(300);
    await page.screenshot({ path: "../../screenshots/desktop/graph-phone-sync.png" });
    // Escape closes the panel and nothing behind it.
    await page.keyboard.press("Escape");
    await expect(page.getByRole("button", { name: "Sync now" })).toHaveCount(0);

    // A short strip cuts the pill's text, never the controls.
    await page.setViewportSize({ width: 700, height: 600 });
    await expect(pill).toBeInViewport({ ratio: 1 });
    await expect(page.getByRole("button", { name: "Fit all" })).toBeInViewport({ ratio: 1 });
    await page.screenshot({ path: "../../screenshots/desktop/graph-phone-sync-narrow.png" });

    await pill.click();
    await page.getByRole("button", { name: "Open phone sync settings" }).click();
    await expect(page.getByRole("heading", { name: "Phone sync" })).toBeVisible();
  });

  test("v0_42_1 Sync runs from the header and keeps running across screens", async ({ page }) => {
    await open(page);
    await details(page).waitFor();
    await page.evaluate(() => {
      const w = window as unknown as {
        finishSync: () => void;
        __tesseract_mock: { setCommand: (name: string, run: () => unknown) => void };
      };
      w.__tesseract_mock.setCommand(
        "run_sync",
        // A Tauri command rejects with the plain string Rust returned.
        // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors
        () => new Promise((_, reject) => (w.finishSync = () => reject("UNREVIEWED_IMPORTS:2"))),
      );
    });
    await page.getByRole("button", { name: "Sync", exact: true }).click();
    await expect(page.getByRole("button", { name: "Syncing…" })).toBeDisabled();
    await rail(page, "Notes");
    await rail(page, "Graph");
    await expect(page.getByRole("button", { name: "Syncing…" })).toBeDisabled();
    await rail(page, "Notes");
    await page.evaluate(() => (window as unknown as { finishSync: () => void }).finishSync());
    // The question about unreviewed imports is asked wherever the person is by then.
    await expect(page.getByRole("alertdialog")).toContainText("2 imported folders are still unpinned");
    await page.getByRole("button", { name: "Review now" }).click();
    await expect(railButton(page, "Insights")).toHaveAttribute("aria-current", "page");
  });
});
