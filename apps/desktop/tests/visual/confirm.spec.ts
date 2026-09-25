import { expect, open, rail, test, type Page } from "./fixtures";

/**
 * v0.30.8: "are you sure?" is drawn by the app (`components/ConfirmDialog.tsx`), not by
 * Windows. Until then `lib/confirm.ts` called the dialog plugin's `confirm`, which in
 * the real app is a grey system message box and in this mock resolved `true` without
 * drawing anything, so no spec had ever seen a confirm.
 *
 * Unlike the other visual specs these also assert behaviour, because the dialog now
 * decides whether a delete runs: each wraps the command behind the confirm in a counter.
 */

/** Replace `commands` with handlers that only count their calls into `window.__calls`. */
async function countCalls(page: Page, commands: string[]) {
  await page.addInitScript((names) => {
    const w = window as unknown as {
      __calls: Record<string, number>;
      __tesseract_mock?: { setCommand: (c: string, h: () => unknown) => void };
    };
    w.__calls = {};
    const install = window.setInterval(() => {
      if (!w.__tesseract_mock) return;
      window.clearInterval(install);
      for (const name of names) {
        w.__tesseract_mock.setCommand(name, () => {
          w.__calls[name] = (w.__calls[name] ?? 0) + 1;
          return null;
        });
      }
    }, 0);
  }, commands);
}

const calls = (page: Page, command: string) =>
  page.evaluate((c) => (window as unknown as { __calls: Record<string, number> }).__calls[c] ?? 0, command);

test("v0_30_8 a permanent delete asks in the app, and only the red button deletes", async ({ page }) => {
  await countCalls(page, ["purge_object_now"]);
  await open(page);
  await rail(page, "Trash");
  await page.getByTitle("Delete permanently now").first().waitFor();

  await page.getByTitle("Delete permanently now").first().click();
  const dialog = page.getByRole("alertdialog");
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("heading")).toHaveText(/^Permanently delete “.+”\?$/);
  await expect(dialog).toContainText("This cannot be undone.");
  // danger: Cancel holds the focus, so Enter can't delete anything.
  await expect(dialog.getByRole("button", { name: "Cancel" })).toBeFocused();
  await page.waitForTimeout(300); // the zoom-in finishes
  await expect(page).toHaveScreenshot("confirm-danger.png");

  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await page.getByTitle("Delete permanently now").first().click();
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toBeHidden();
  expect(await calls(page, "purge_object_now")).toBe(0);

  await page.getByTitle("Delete permanently now").first().click();
  await dialog.getByRole("button", { name: "Delete forever" }).click();
  await expect(dialog).toBeHidden();
  expect(await calls(page, "purge_object_now")).toBe(1);
});

test.describe("light theme", () => {
  test.use({ theme: "light" });

  test("v0_30_8 Move to Trash from a card's menu: Enter confirms, as the native box did", async ({ page }) => {
    await countCalls(page, ["delete_object"]);
    await open(page);
    await page.locator(".board-card").first().waitFor();
    await page.waitForTimeout(600);

    await page.locator(".board-card").first().click({ button: "right" });
    await page.getByRole("button", { name: "Move to Trash" }).click();
    const dialog = page.getByRole("alertdialog");
    await expect(dialog.getByRole("heading")).toHaveText(/^Move “.+” to Trash\?$/);
    // Recoverable: the action holds the focus.
    await expect(dialog.getByRole("button", { name: "Move to Trash" })).toBeFocused();
    // No description here, so Radix's default aria-describedby would name an element
    // that doesn't exist, and a screen reader would announce nothing after the title.
    const describedByDangles = await dialog.evaluate((el) => {
      const id = el.getAttribute("aria-describedby");
      return id !== null && document.getElementById(id) === null;
    });
    expect(describedByDangles).toBe(false);
    await page.waitForTimeout(300);
    await expect(page).toHaveScreenshot("confirm-trash-light.png");

    // Shortcuts stay off under the dialog: a second Delete must not queue a second ask.
    await page.keyboard.press("Delete");
    await page.keyboard.press("Enter");
    await expect(dialog).toBeHidden();
    expect(await calls(page, "delete_object")).toBe(1);
  });
});

test("v0_30_8 a card on a Custom Canvas asks before it goes to Trash, as on the Inbox", async ({ page }) => {
  // v0.3 D8. Until v0.30.8 this screen trashed the card with no question at all.
  await countCalls(page, ["delete_object"]);
  await open(page);
  await page.locator(".board-card").filter({ hasText: "Field notes" }).first().dblclick();
  await page.waitForTimeout(900);

  await page.locator(".board-card").first().click({ button: "right" });
  await page.getByRole("button", { name: "Move to Trash" }).click();
  const dialog = page.getByRole("alertdialog");
  await expect(dialog.getByRole("heading")).toHaveText(/^Move “.+” to Trash\?$/);
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toBeHidden();
  expect(await calls(page, "delete_object")).toBe(0);

  await page.locator(".board-card").first().click({ button: "right" });
  await page.getByRole("button", { name: "Move to Trash" }).click();
  await dialog.getByRole("button", { name: "Move to Trash" }).click();
  await expect(dialog).toBeHidden();
  expect(await calls(page, "delete_object")).toBe(1);
});

test("v0_30_8 a confirm opened from a Radix menu leaves the page clickable", async ({ page }) => {
  await countCalls(page, ["delete_object"]);
  await open(page);
  await rail(page, "Notes");
  await page.getByPlaceholder("Search notes", { exact: false }).waitFor();
  await page.waitForTimeout(400);

  await page.getByText("Cosine similarity over raw").first().click({ button: "right" });
  await page.getByRole("menuitem", { name: "Move to Trash" }).click();
  const dialog = page.getByRole("alertdialog");
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toBeHidden();
  expect(await calls(page, "delete_object")).toBe(0);

  // Radix's menu and dialog both lock the body; if the menu's lock outlived the
  // dialog, every click after this one would fall through to nothing.
  expect(await page.evaluate(() => getComputedStyle(document.body).pointerEvents)).not.toBe("none");
  await rail(page, "Trash");
  await page.getByTitle("Delete permanently now").first().waitFor();
});
