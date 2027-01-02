import { boardCard, expect, FIXED_NOW, fitted, openBoard, open, rail, sent, settings, test, withMock, type Page } from "./fixtures";

/**
 * "Are you sure?" is drawn by the app, and only its own button goes ahead. These look at the command
 * behind the question, because Trash, Delete forever and Disconnect can't be taken back by closing a dialog.
 */

const dialog = (page: Page) => page.getByRole("alertdialog");
const answer = (page: Page, name: string) => dialog(page).getByRole("button", { name }).click();
const closed = (page: Page) => expect(dialog(page)).toHaveCount(0);

test("Delete forever asks with Cancel under the hand, and only the red button deletes", async ({ page }) => {
  await open(page);
  await rail(page, "Trash");
  const ask = () => page.getByTitle("Delete permanently now").first().click();
  await ask();
  await expect(dialog(page).getByRole("heading")).toHaveText(/^Permanently delete “.+”\?$/);
  await expect(dialog(page)).toContainText("This cannot be undone.");
  await expect(dialog(page).getByRole("button", { name: "Cancel" })).toBeFocused(); // Enter deletes nothing
  await page.keyboard.press("Escape");
  await closed(page);
  await ask();
  await answer(page, "Cancel");
  await closed(page);
  expect(await sent(page, "purge_object_now")).toEqual([]);
  await ask();
  await answer(page, "Delete forever");
  await expect.poll(() => sent(page, "purge_object_now")).toHaveLength(1);
});

test("Move to Trash asks on the Inbox and on a Custom Canvas: Enter goes ahead once, Cancel doesn't", async ({ page }) => {
  await openBoard(page);
  const ask = async () => {
    await page.locator(".board-card").first().click({ button: "right" });
    await page.getByRole("button", { name: "Move to Trash" }).click();
    await expect(dialog(page).getByRole("heading")).toHaveText(/^Move “.+” to Trash\?$/);
  };
  await ask();
  // It can be taken back, so the action has the focus. Shortcuts are off: a second Delete asks nothing more.
  await expect(dialog(page).getByRole("button", { name: "Move to Trash" })).toBeFocused();
  // Nothing may point at a description that isn't there, or a screen reader says nothing after the title.
  expect(
    await dialog(page).evaluate((el) => {
      const id = el.getAttribute("aria-describedby");
      return id === null || document.getElementById(id) !== null;
    }),
  ).toBe(true);
  await page.keyboard.press("Delete");
  await page.keyboard.press("Enter");
  await closed(page);
  await expect.poll(() => sent(page, "delete_object")).toHaveLength(1);

  await boardCard(page, "Field notes").dblclick();
  await expect(page.locator(".canvas-crumbs")).toContainText("Field notes");
  await fitted(page);
  await ask();
  await answer(page, "Cancel");
  await closed(page);
  expect(await sent(page, "delete_object")).toHaveLength(1);
  await ask();
  await answer(page, "Move to Trash");
  await expect.poll(() => sent(page, "delete_object")).toHaveLength(2);
});

test("a question opened from a menu leaves the page clickable", async ({ page }) => {
  await open(page);
  await rail(page, "Notes");
  await page.getByText("Cosine similarity over raw").first().click({ button: "right" });
  await page.getByRole("menuitem", { name: "Move to Trash" }).click();
  await answer(page, "Cancel");
  await closed(page);
  expect(await sent(page, "delete_object")).toEqual([]);
  // The menu and the question both lock the page; a lock left behind would swallow this click.
  await rail(page, "Trash");
  await expect(page.getByTitle("Delete permanently now").first()).toBeVisible();
});

test("Disconnect asks, and says so when the phone is in the middle of a sync", async ({ page }) => {
  await open(page);
  await settings(page, "Phone sync");
  const ask = () => page.getByRole("button", { name: "Disconnect", exact: true }).first().click();
  await ask();
  await expect(dialog(page)).toContainText("It stops syncing and needs a new pairing code to come back.");
  await expect(dialog(page).getByRole("button", { name: "Cancel" })).toBeFocused();
  await answer(page, "Cancel");
  await closed(page);

  await withMock(
    page,
    (mock, now) => {
      const phones = mock.getCommand("list_devices")!;
      mock.setCommand("list_devices", (a) =>
        (phones(a) as { name: string; revokedAt: number | null }[])
          .filter((d) => d.revokedAt === null)
          .map((d) => ({ ...d, name: "Pixel 8", lastSeenAt: now - 20_000, lastSyncAt: now - 20_000, lastSyncStatus: "syncing", pendingObjects: 2 })),
      );
    },
    FIXED_NOW.getTime(),
  );
  await rail(page, "Inbox");
  await settings(page, "Phone sync");
  await expect(async () => {
    await ask();
    await expect(dialog(page)).toContainText("This phone is syncing right now.", { timeout: 1000 });
  }).toPass();
  await expect(dialog(page).getByRole("button", { name: "Wait" })).toBeFocused(); // a stray Enter waits
  await answer(page, "Wait");
  await closed(page);
  expect(await sent(page, "revoke_device")).toEqual([]);
  await ask();
  await answer(page, "Disconnect anyway");
  await expect.poll(() => sent(page, "revoke_device")).toHaveLength(1);
});
