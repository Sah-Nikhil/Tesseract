import { boardCard, expect, open, rail, shot, test, type Page } from "./fixtures";

/**
 * The Note editor, typed into: what CSS, the selection and the browser's own events decide. The commands
 * themselves are `lib/livePreview.test.ts`. The system clipboard and WebView2 are `user_test.md` § v0.34.
 */

/**
 * A key, and then the time the editor needs to hear of it: it learns where Home or End put the caret from
 * an event the browser sends a task later, and a key pressed before that would act on the old caret.
 */
async function press(page: Page, ...keys: string[]) {
  for (const key of keys) {
    await page.keyboard.press(key);
    await page.evaluate(() => new Promise((next) => requestAnimationFrame(() => requestAnimationFrame(next))));
  }
}
const type = (page: Page, text: string) => page.keyboard.type(text);
const editor = (page: Page) => page.locator(".ProseMirror").first();

/** Open a fixture Note and empty it. */
async function blankNote(page: Page) {
  await open(page);
  await rail(page, "Notes");
  await page.getByText("Cosine similarity over raw").first().click();
  await expect(editor(page)).toContainText("Subtract the mean");
  await editor(page).click();
  await press(page, "Control+a", "Backspace");
  await expect(editor(page)).toHaveText("");
  return editor(page);
}

/** Enter until the caret is out of every list. */
async function leaveLists(page: Page) {
  for (let i = 0; i < 6; i++) {
    const depth = await editor(page).evaluate(
      (el) => (el as HTMLElement & { editor: { state: { selection: { $from: { depth: number } } } } }).editor.state.selection.$from.depth,
    );
    if (depth === 1) return;
    await press(page, "Enter");
  }
  throw new Error("still inside a list after six Enters");
}
/** The marker drawn in front of the line with the caret. */
const marker = (page: Page) =>
  page.evaluate(() => {
    const el = document.querySelector(".ProseMirror .md-marker-line");
    return el && [el.tagName, el.getAttribute("data-md-marker"), getComputedStyle(el, "::before").content];
  });
const bullet = (page: Page, selector: string) =>
  editor(page).locator(selector).first().evaluate((el) => getComputedStyle(el).listStyleType);

test("markers show on the line with the caret, and lists show their bullets, numbers and letters", async ({ page }) => {
  const note = await blankNote(page);
  await test.step("a heading, its level changed from the keyboard", async () => {
    await type(page, "### Live preview");
    await expect(note.locator("h3")).toHaveText("Live preview");
    expect(await marker(page)).toEqual(["H3", "### ", '"### "']);
    await press(page, "Home", "Backspace");
    await expect(note.locator("h2")).toHaveText("Live preview");
    await press(page, "Backspace");
    await expect(note.locator("h1")).toHaveText("Live preview");
    await type(page, "#");
    await expect(note.locator("h2")).toHaveText("Live preview");
    await press(page, "Backspace", "Backspace");
    await expect(note.locator("p").first()).toHaveText("Live preview");
    await expect(note.locator("h1, h2, h3")).toHaveCount(0);
    expect(await marker(page)).toBeNull();
  });
  await test.step("a quote's marker goes with the focus", async () => {
    await press(page, "End", "Enter");
    await type(page, "> quoted");
    expect((await marker(page))?.[1]).toBe("> ");
    await page.getByPlaceholder("Search notes").click();
    await expect.poll(() => marker(page)).toBeNull();
    await note.click();
    await press(page, "Control+a", "Backspace");
  });
  await test.step("bullets by depth; Tab and Shift+Tab nest, and Backspace lifts an empty item out", async () => {
    await type(page, "- one");
    await press(page, "Enter");
    await type(page, "nested");
    await press(page, "Tab", "Enter");
    await type(page, "deeper");
    await press(page, "Tab");
    await expect(note.locator("ul ul ul li")).toHaveText("deeper");
    expect([await bullet(page, "> ul"), await bullet(page, "ul ul"), await bullet(page, "ul ul ul")]).toEqual(["disc", "circle", "square"]);
    await press(page, "Shift+Tab");
    await expect(note.locator("ul ul ul")).toHaveCount(0);
    await press(page, "Enter");
    await expect(note.locator("ul ul > li")).toHaveCount(3);
    await press(page, "Backspace");
    await expect(note.locator("ul ul > li")).toHaveCount(2);
    await expect(note.locator(":scope > ul > li")).toHaveCount(2);
    await leaveLists(page);
  });
  await test.step("numbers, letters and a star", async () => {
    await type(page, "1. first");
    await press(page, "Enter");
    await type(page, "second");
    await expect(note.locator("ol").first().locator("li")).toHaveCount(2);
    expect(await bullet(page, "ol:not([type])")).toBe("decimal");
    await press(page, "Enter");
    await leaveLists(page);
    await type(page, "a. alpha");
    await press(page, "Enter");
    await type(page, "beta");
    await expect(note.locator('ol[type="a"] li')).toHaveCount(2);
    expect(await bullet(page, 'ol[type="a"]')).toBe("lower-alpha");
    await press(page, "Enter");
    await leaveLists(page);
    await type(page, "* star");
    await expect(note.locator("ul").last().locator("li").last()).toHaveText("star");
    await shot(page, "editor-lists");
  });
});

test("a table made from pipes, an image that is selected before it is deleted, and a menu that is whole every time", async ({ page }) => {
  const note = await blankNote(page);
  const menu = page.locator(".ctx-menu");
  await test.step("the right-click menu: a second one once drew only its padding", async () => {
    await type(page, "Some words to right-click on.");
    const box = (await note.boundingBox())!;
    for (const dy of [10, 60, 30]) {
      await page.mouse.click(box.x + 40, box.y + dy, { button: "right" });
      await expect(menu.getByRole("button", { name: "Select all" })).toBeVisible();
      expect((await menu.boundingBox())!.height).toBeGreaterThan(60);
      if (dy !== 30) {
        await press(page, "Escape");
        await expect(menu).toHaveCount(0);
      }
    }
    await menu.getByRole("button", { name: "Select all" }).click();
    await expect.poll(() => page.evaluate(() => window.getSelection()?.toString())).toContain("Some words");
    await press(page, "Backspace");
  });
  await test.step("the table", async () => {
    await type(page, "| Name | Age |");
    await press(page, "Enter");
    await expect(note.locator("table th")).toHaveText(["Name", "Age"]);
    await type(page, "Ada");
    await press(page, "Tab");
    await type(page, "36");
    await expect(note.locator("table td")).toHaveText(["Ada", "36"]);
    await press(page, "Tab"); // in the last cell: another row
    await expect(note.locator("table tr")).toHaveCount(3);
    await expect(note.locator(".tableWrapper + p")).toHaveCount(1); // somewhere to go on typing
    await expect(note.locator("table td").first()).toHaveCSS("border-top", /^1px solid (?!rgba\(0, 0, 0, 0\))/);
    await note.locator("table td").first().click({ button: "right" });
    await menu.getByRole("button", { name: "Insert row below" }).click();
    await expect(note.locator("table tr")).toHaveCount(4);
    await note.locator("table th").last().click({ button: "right" });
    await menu.getByRole("button", { name: "Delete column" }).click();
    await expect(note.locator("table th")).toHaveText(["Name"]);
  });
  await test.step("the image", async () => {
    await note.locator(".tableWrapper + p").click();
    await type(page, "Above the image");
    await note.evaluate((el) => {
      const dt = new DataTransfer();
      dt.items.add(new File([new Uint8Array([137, 80, 78, 71])], "shot.png", { type: "image/png" }));
      el.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
    });
    const image = note.locator("img");
    await expect(image).toHaveCSS("border-top", /^1px solid/);
    await expect(image).not.toHaveCSS("border-top-left-radius", "0px");
    await press(page, "Control+End");
    if ((await note.locator("img + p").count()) === 0) await press(page, "Enter");
    await type(page, "Below the image");
    await expect(note.locator("img + p")).toHaveText("Below the image");
    await press(page, "Home", "Backspace");
    await expect(image).toHaveClass(/ProseMirror-selectednode/);
    await expect(image).toHaveCSS("outline-style", "solid");
    await press(page, "Backspace");
    await expect(image).toHaveCount(0);
    await expect(note).toContainText("Below the image");
    await press(page, "Control+z");
    await expect(image).toHaveCount(1);
  });
});

test("a Note edited in its card shows bullets and heading markers too", async ({ page }) => {
  await open(page);
  await boardCard(page, "Field notes").dblclick();
  const card = boardCard(page, "They never named a folder");
  await card.dblclick();
  const text = card.locator(".ProseMirror");
  await expect(text).toBeFocused();
  await press(page, "Control+End", "Enter");
  await type(page, "- bullet");
  await expect(text.locator("ul li").last()).toHaveText("bullet");
  await expect(text.locator("ul").last()).toHaveCSS("list-style-type", "disc");
  await press(page, "Enter", "Enter");
  await type(page, "## Card heading");
  await expect(text.locator("h2")).toHaveText("Card heading");
  await expect(text.locator(".md-marker-line")).toHaveAttribute("data-md-marker", "## ");
});
