import { expect, type Page } from "@playwright/test";
import { test, open, rail } from "./fixtures";

/**
 * v0.34: the note editor behaves like Obsidian. These drive the real editor in the
 * browser mock — typing, not building docs — because every bug in the report was
 * one a green unit suite would not have shown: invisible bullets (CSS), a menu
 * drawn 10px tall (a stale measurement), markers that must appear only on the
 * active line. Each check is an `expect`; the screenshots are for looking at.
 *
 * Not covered here: the real Tauri clipboard (the mock's `read_text` returns a fixed
 * string) and the WebView2 renderer itself — `user_test.md` § v0.34 is for those.
 */

const SHOTS = "../../screenshots/desktop";

/**
 * A key press with a human-sized pause after it. ProseMirror learns about a caret
 * moved by Home/End from the browser's `selectionchange`, which arrives a task
 * later; Playwright's next key can land before it, and the editor then acts on the
 * old caret. People never type that fast, so the pause is the honest model.
 */
async function press(page: Page, key: string) {
  await page.keyboard.press(key);
  await page.waitForTimeout(40);
}

/** Enter until the caret is in a top-level paragraph (out of every list). */
async function leaveLists(page: Page) {
  for (let i = 0; i < 6; i++) {
    const depth = await page
      .locator(".ProseMirror")
      .first()
      .evaluate((el) => (el as HTMLElement & { editor: { state: { selection: { $from: { depth: number } } } } }).editor.state.selection.$from.depth);
    if (depth === 1) return;
    await press(page, "Enter");
  }
  throw new Error("still inside a list after six Enters");
}

/** Open a fixture note and empty it, leaving the caret in a blank editor. */
async function blankNote(page: Page) {
  await open(page);
  await rail(page, "Notes");
  await page.getByPlaceholder("Search notes", { exact: false }).waitFor();
  await page.getByText("Cosine similarity over raw").first().click();
  const pm = page.locator(".ProseMirror").first();
  await pm.waitFor();
  await pm.click();
  await press(page, "Control+a");
  await press(page, "Backspace");
  return pm;
}

const marker = (page: Page) =>
  page.evaluate(() => {
    const el = document.querySelector(".ProseMirror .md-marker-line");
    if (!el) return null;
    return {
      tag: el.tagName,
      attr: el.getAttribute("data-md-marker"),
      before: getComputedStyle(el, "::before").content,
    };
  });

const listStyle = (page: Page, selector: string) =>
  page.locator(selector).first().evaluate((el) => getComputedStyle(el).listStyleType);

for (const theme of ["dark", "light"] as const) {
  test.describe(`v0_34 note editor (${theme})`, () => {
    test.use({ theme });

    test(`v0_34 heading markers show on the active line and Backspace changes the level (${theme})`, async ({ page }) => {
      const pm = await blankNote(page);
      await page.keyboard.type("### Live preview");
      await expect(pm.locator("h3")).toHaveText("Live preview");
      expect(await marker(page)).toEqual({ tag: "H3", attr: "### ", before: '"### "' });
      await page.screenshot({ path: `${SHOTS}/v034-heading-marker-${theme}.png` });

      await press(page, "Home");
      await press(page, "Backspace");
      await expect(pm.locator("h2")).toHaveText("Live preview");
      expect((await marker(page))?.attr).toBe("## ");
      await press(page, "Backspace");
      await expect(pm.locator("h1")).toHaveText("Live preview");
      await page.keyboard.type("#");
      await expect(pm.locator("h2")).toHaveText("Live preview");
      await press(page, "Backspace");
      await press(page, "Backspace");
      await expect(pm.locator("p").first()).toHaveText("Live preview");
      expect(await pm.locator("h1, h2, h3").count()).toBe(0);
      expect(await marker(page)).toBeNull();

      // A quote shows `> ` on its line too; leaving the editor hides every marker.
      await press(page, "End");
      await press(page, "Enter");
      await page.keyboard.type("> quoted");
      expect((await marker(page))?.attr).toBe("> ");
      await page.getByPlaceholder("Search notes", { exact: false }).click();
      expect(await marker(page)).toBeNull();
    });

    test(`v0_34 lists show bullets, numbers and letters, and Tab nests them (${theme})`, async ({ page }) => {
      const pm = await blankNote(page);
      await page.keyboard.type("- one");
      await press(page, "Enter");
      await page.keyboard.type("nested");
      await press(page, "Tab");
      await press(page, "Enter");
      await page.keyboard.type("deeper");
      await press(page, "Tab");
      await expect(pm.locator("ul ul ul li")).toHaveText("deeper");
      expect(await listStyle(page, ".ProseMirror > ul")).toBe("disc");
      expect(await listStyle(page, ".ProseMirror ul ul")).toBe("circle");
      expect(await listStyle(page, ".ProseMirror ul ul ul")).toBe("square");
      await press(page, "Shift+Tab");
      await expect(pm.locator("ul ul ul")).toHaveCount(0);
      // Backspace at the start of an empty item lifts it out a level.
      // ("nested" and "deeper" are both second-level items now.)
      await press(page, "Enter");
      await expect(pm.locator("ul ul > li")).toHaveCount(3);
      await press(page, "Backspace");
      await expect(pm.locator("ul ul > li")).toHaveCount(2);
      await expect(pm.locator(":scope > ul > li")).toHaveCount(2);
      await leaveLists(page);

      await page.keyboard.type("1. first");
      await press(page, "Enter");
      await page.keyboard.type("second");
      await expect(pm.locator("ol").first().locator("li")).toHaveCount(2);
      expect(await listStyle(page, ".ProseMirror ol:not([type])")).toBe("decimal");
      await press(page, "Enter");
      await leaveLists(page);

      await page.keyboard.type("a. alpha");
      await press(page, "Enter");
      await page.keyboard.type("beta");
      await expect(pm.locator('ol[type="a"] li')).toHaveCount(2);
      expect(await listStyle(page, '.ProseMirror ol[type="a"]')).toBe("lower-alpha");
      await press(page, "Enter");
      await leaveLists(page);
      await page.keyboard.type("* star");
      await expect(pm.locator("ul").last().locator("li").last()).toHaveText("star");
      await page.screenshot({ path: `${SHOTS}/v034-lists-${theme}.png` });
    });

    test(`v0_34 | a | b | + Enter makes a table; Tab moves cells; right-click adds rows (${theme})`, async ({ page }) => {
      const pm = await blankNote(page);
      await page.keyboard.type("| Name | Age |");
      await press(page, "Enter");
      await expect(pm.locator("table th")).toHaveText(["Name", "Age"]);
      await expect(pm.locator("table tr")).toHaveCount(2);
      await page.keyboard.type("Ada");
      await press(page, "Tab");
      await page.keyboard.type("36");
      await expect(pm.locator("table td")).toHaveText(["Ada", "36"]);
      // Tab in the last cell adds a row (Tiptap's own rule, still reachable).
      await press(page, "Tab");
      await expect(pm.locator("table tr")).toHaveCount(3);
      // A line exists below the table to keep typing on.
      await expect(pm.locator(".tableWrapper + p")).toHaveCount(1);

      const border = await pm.locator("table td").first().evaluate((el) => {
        const cs = getComputedStyle(el);
        return { w: cs.borderTopWidth, style: cs.borderTopStyle, color: cs.borderTopColor };
      });
      expect(border.w).toBe("1px");
      expect(border.style).toBe("solid");
      expect(border.color).not.toMatch(/rgba\(0, 0, 0, 0\)|transparent/);

      await pm.locator("table td").first().click({ button: "right" });
      const menu = page.locator(".ctx-menu");
      await expect(menu.getByRole("button", { name: "Insert row below" })).toBeVisible();
      await expect(menu.getByRole("button", { name: "Delete column" })).toBeVisible();
      await page.screenshot({ path: `${SHOTS}/v034-table-menu-${theme}.png` });
      await menu.getByRole("button", { name: "Insert row below" }).click();
      await expect(pm.locator("table tr")).toHaveCount(4);
      await pm.locator("table th").last().click({ button: "right" });
      await menu.getByRole("button", { name: "Delete column" }).click();
      await expect(pm.locator("table th")).toHaveText(["Name"]);
    });

    test(`v0_34 the right-click menu in a note has its items every time (${theme})`, async ({ page }) => {
      const pm = await blankNote(page);
      await page.keyboard.type("Some words to right-click on.");
      const box = (await pm.boundingBox())!;
      // The bug: the second menu re-used a measurement of the first, removed one and
      // drew only its padding — an empty 10px bar.
      for (const dy of [10, 60, 30]) {
        await page.mouse.click(box.x + 40, box.y + dy, { button: "right" });
        const menu = page.locator(".ctx-menu");
        await expect(menu.getByRole("button", { name: "Select all" })).toBeVisible();
        const h = await menu.evaluate((el) => el.getBoundingClientRect().height);
        expect(h).toBeGreaterThan(60);
        if (dy === 60) await page.screenshot({ path: `${SHOTS}/v034-text-menu-${theme}.png` });
        await press(page, "Escape");
        await expect(menu).toHaveCount(0);
      }
      // Select all from the menu selects the note's text.
      await page.mouse.click(box.x + 40, box.y + 10, { button: "right" });
      await page.locator(".ctx-menu").getByRole("button", { name: "Select all" }).click();
      expect(await page.evaluate(() => window.getSelection()?.toString())).toContain("Some words");
    });

    test(`v0_34 an image is framed, and Backspace selects it before deleting it (${theme})`, async ({ page }) => {
      const pm = await blankNote(page);
      await page.keyboard.type("Above the image");
      // Paste an image the way the clipboard does; the mock's `save_attachment`
      // answers with a fixture attachment, drawn as a data-URI swatch.
      await pm.evaluate((el) => {
        const dt = new DataTransfer();
        dt.items.add(new File([new Uint8Array([137, 80, 78, 71])], "shot.png", { type: "image/png" }));
        el.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
      });
      const img = pm.locator("img");
      await expect(img).toHaveCount(1);
      const frame = await img.evaluate((el) => {
        const cs = getComputedStyle(el);
        return { w: cs.borderTopWidth, style: cs.borderTopStyle, radius: cs.borderTopLeftRadius };
      });
      expect(frame.w).toBe("1px");
      expect(frame.style).toBe("solid");
      expect(frame.radius).not.toBe("0px");

      // Make sure there is a line below the image, with text, caret at its start.
      await press(page, "Control+End");
      if ((await pm.locator("img + p").count()) === 0) await press(page, "Enter");
      await page.keyboard.type("Below the image");
      await press(page, "Home");
      await press(page, "Backspace");
      await expect(img).toHaveCount(1);
      await expect(img).toHaveClass(/ProseMirror-selectednode/);
      const outline = await img.evaluate((el) => getComputedStyle(el).outlineStyle);
      expect(outline).toBe("solid");
      await page.screenshot({ path: `${SHOTS}/v034-image-selected-${theme}.png` });
      await press(page, "Backspace");
      await expect(img).toHaveCount(0);
      await expect(pm).toContainText("Below the image");
      await press(page, "Control+z");
      await expect(pm.locator("img")).toHaveCount(1);
    });
  });
}

test("v0_34 a Canvas text card shows list bullets and heading markers too", async ({ page }) => {
  await open(page);
  await page.locator(".board-card").filter({ hasText: "Field notes" }).first().dblclick();
  const card = page.locator(".board-card").filter({ hasText: "They never named a folder" }).first();
  await card.waitFor();
  await card.dblclick();
  const pm = card.locator(".ProseMirror");
  await pm.waitFor();
  await press(page, "Control+End");
  await press(page, "Enter");
  await page.keyboard.type("- bullet");
  await expect(pm.locator("ul li").last()).toHaveText("bullet");
  expect(await pm.locator("ul").last().evaluate((el) => getComputedStyle(el).listStyleType)).toBe("disc");
  await press(page, "Enter");
  await press(page, "Enter");
  await page.keyboard.type("## Card heading");
  await expect(pm.locator("h2")).toHaveText("Card heading");
  expect(await pm.locator(".md-marker-line").getAttribute("data-md-marker")).toBe("## ");
  await page.screenshot({ path: `${SHOTS}/v034-canvas-card.png` });
});
