import { boardCard, expect, fail, hold, open, openBoard, pass, rail, test, withMock, type Page } from "./fixtures";
import {
  answerQuit,
  CARD_ID,
  clipboard,
  editorOf,
  expectClosed,
  expectStored,
  expectVersion,
  history,
  list,
  NOTE,
  notice,
  openCard,
  openNote,
  phoneEdit,
  quitQuestion,
  requestClose,
  stored,
  strip,
  typeAtEnd,
  typeThenPhoneEdit,
  versions,
} from "./notes";

/**
 * A Note edited in its card on a Canvas, while the phone writes it. A card has no strip to ask with:
 * it shows the phone's text, puts the typing in History and offers Keep mine in a notice.
 */

const OFFER = "Changed on your phone. The card shows";
const unseen = { id: CARD_ID, announce: false };
const cardEditor = (page: Page) => page.locator(".board-card .ProseMirror");
/** Escape closes the card's editor, which sends what it still holds. */
async function closeCard(page: Page) {
  await cardEditor(page).press("Escape");
  await expect(cardEditor(page)).toHaveCount(0);
}

test("a card can't save over a phone edit: its typing is in History before the notice, and Keep mine saves it", async ({ page }) => {
  await openBoard(page);
  await openCard(page);
  await typeThenPhoneEdit(page, " CARD-TYPING", "PHONE-CARD written on the phone", unseen);
  await expect(notice(page, OFFER)).toBeVisible();
  expect(await stored(page, CARD_ID)).toContain("PHONE-CARD");
  expect((await versions(page, "desktop", CARD_ID)).join()).toContain("CARD-TYPING"); // so closing the notice loses nothing
  await expect(notice(page, OFFER).locator("[data-close-button]")).toHaveCount(1);
  await expect(boardCard(page, "PHONE-CARD written on the phone")).toBeVisible();

  await rail(page, "Notes");
  await list(page).getByText("PHONE-CARD").first().click();
  await page.getByTitle("Version history").click();
  await expect(history(page).getByText("Unsaved typing")).toBeVisible();

  await notice(page, OFFER).getByRole("button", { name: "Keep mine" }).click();
  await expectStored(page, "CARD-TYPING", CARD_ID);
});

test("typing while a card's refusal is handled raises no second notice", async ({ page }) => {
  await openBoard(page);
  await openCard(page);
  const checkpoint = await hold(page, "checkpoint_note_version");
  await typeThenPhoneEdit(page, " FIRST", "PHONE-N6 written on the phone", unseen);
  await checkpoint.reached(); // the refusal is being handled
  await page.keyboard.type(" SECOND");
  await pass(page, 1000);
  await checkpoint.release();
  await expect(notice(page, OFFER)).toBeVisible();
  await pass(page, 1000);
  await expect(notice(page, OFFER)).toHaveCount(1);
  expect(await stored(page, CARD_ID)).toContain("PHONE-N6");
});

test("Keep mine never replaces a text it didn't offer; it asks again", async ({ page }) => {
  await openBoard(page);
  await openCard(page);
  await typeThenPhoneEdit(page, " R22-MINE", "PHONE-R22-B written on the phone", unseen);
  await expect(notice(page, OFFER)).toBeVisible();
  await phoneEdit(page, CARD_ID, "PHONE-R22-C written later", { announce: false }); // the card never shows it
  await notice(page, OFFER).getByRole("button", { name: "Keep mine" }).click();
  const again = notice(page, "The note changed again since");
  await expect(again).toBeVisible();
  expect(await stored(page, CARD_ID)).toContain("PHONE-R22-C");
  await expectVersion(page, "desktop", "R22-MINE", CARD_ID);
  // A fresh decision, about the text it now names.
  await again.getByRole("button", { name: "Keep mine" }).dispatchEvent("click"); // (sonner keeps an updated notice moving)
  await expectStored(page, "R22-MINE", CARD_ID);
  await expectVersion(page, "phone", "PHONE-R22-C", CARD_ID);
});

test("a conflict History can't take goes to the clipboard; with both failing it says so, and Copy typing tries again", async ({ page }) => {
  await openBoard(page);
  await openCard(page);
  await fail(page, "record_draft_version");
  const copy = await fail(page, "plugin:clipboard-manager|write_text", "clipboard busy");
  await typeThenPhoneEdit(page, " R15-CONFLICT", "PHONE-R15 written on the phone", unseen);
  const nowhere = notice(page, "couldn't be put in History or on the clipboard");
  const copied = notice(page, "your typing is on the clipboard");
  await expect(nowhere).toBeVisible();
  await expect(nowhere.locator("[data-close-button]")).toHaveCount(0); // closing it would lose the only copy
  await expect(copied).toHaveCount(0);
  await copy.heal();
  await nowhere.getByRole("button", { name: "Copy typing" }).click();
  await expect(copied).toBeVisible();
  await expect(copied.getByRole("button", { name: "Keep mine" })).toBeVisible();
  await expect(copied.locator("[data-close-button]")).toHaveCount(0); // the next copy would lose it
  expect(await clipboard(page)).toContain("R15-CONFLICT");
});

test("a card's refused save rescues the newest typing, not the older text that was refused", async ({ page }) => {
  await openBoard(page);
  await openCard(page);
  await fail(page, "record_draft_version"); // so the text goes to the clipboard, and stays held
  const save = await hold(page, "update_object", { only: 1 });
  await typeAtEnd(page, " R13-QUEUED");
  await save.reached();
  await phoneEdit(page, CARD_ID, "PHONE-R13 written on the phone", { announce: false });
  await page.keyboard.type(" R13-NEWER"); // only the card holds this when the refusal closes it
  await save.release();
  await expect(cardEditor(page)).toHaveCount(0);
  await expect.poll(() => clipboard(page)).toContain("R13-NEWER");

  await requestClose(page, "quit");
  await expect(quitQuestion(page)).toContainText("disk full");
  await answerQuit(page, "Copy text and quit");
  await expectClosed(page, ["quit:1"]);
  expect(await clipboard(page)).toContain("R13-QUEUED R13-NEWER");
});

test("a failed older save never comes back over a newer one that saved", async ({ page }) => {
  await openBoard(page);
  await openCard(page);
  const broken = await fail(page, "update_object");
  const first = await hold(page, "update_object", { until: "answer", only: 1 }); // it has failed; nobody knows yet
  await typeAtEnd(page, " R15-A");
  await first.reached();
  await page.keyboard.type(" R15-B");
  await pass(page, 1000); // queued behind the first
  await broken.heal();
  await first.release();
  await expectStored(page, "R15-A R15-B", CARD_ID);
  await closeCard(page);
  await pass(page, 1000);
  expect(await stored(page, CARD_ID)).toContain("R15-A R15-B");
});

test("a card refused after it closed keeps its newest text, not the refused one", async ({ page }) => {
  await openBoard(page);
  await openCard(page);
  const first = await hold(page, "update_object", { only: 1 });
  await typeAtEnd(page, " R16-A");
  await first.reached();
  await phoneEdit(page, CARD_ID, "PHONE-R16 written on the phone", { announce: false });
  await page.keyboard.type(" R16-B");
  await closeCard(page); // B is queued behind A
  await first.release();
  await expectVersion(page, "desktop", "R16-A R16-B", CARD_ID);
  expect(await stored(page, CARD_ID)).toContain("PHONE-R16");
});

test("while a closed card still saves, its Note stays shut; then it opens on the saved text", async ({ page }) => {
  await openBoard(page);
  await openCard(page);
  const first = await hold(page, "update_object", { until: "answer", only: 1 });
  await typeAtEnd(page, " A2-C1");
  await first.reached();
  await page.keyboard.type(" A2-C2");
  await closeCard(page);
  await rail(page, "Notes");
  await list(page).getByText("They never named a folder").first().click();
  await expect(page.getByText("Still saving this note.")).toBeVisible();
  await first.release();
  await expect(editorOf(page)).toContainText("A2-C1 A2-C2");

  // Typed on that text, kept over a phone edit on leaving, and nothing older lands after it.
  await editorOf(page).click();
  await typeThenPhoneEdit(page, " A2-D", "PHONE-A2 written on the phone", { id: CARD_ID });
  await expect(strip(page)).toBeVisible();
  await list(page).getByText(NOTE).first().click();
  await expectStored(page, "A2-D", CARD_ID);
  await pass(page, 1000);
  expect(await stored(page, CARD_ID)).toContain("A2-D");
  await expectVersion(page, "phone", "PHONE-A2", CARD_ID);
});

test("a closed card's text is what its Note reopens on, also while every read is slow", async ({ page }) => {
  await openNote(page); // so the Notes list is cached
  await rail(page, "Inbox");
  await openCard(page);
  await hold(page, "get_object");
  await hold(page, "list_objects");
  await typeAtEnd(page, " R21-CARD");
  await closeCard(page);
  await expectStored(page, "R21-CARD", CARD_ID);
  await rail(page, "Notes");
  await list(page).getByText("They never named a folder").first().click();
  await expect(editorOf(page)).toContainText("R21-CARD");
});

test("a markdown Note isn't edited in its card", async ({ page }) => {
  await open(page);
  await withMock(
    page,
    (mock, id) => void mock.getCommand("update_object")!({ id, patch: { contentFormat: "markdown", content: "They never named a folder. A **markdown** body." } }),
    CARD_ID,
  );
  await boardCard(page, "Field notes").dblclick();
  await boardCard(page, "They never named a folder").locator(".inline-note").click();
  await pass(page, 500);
  await expect(cardEditor(page)).toHaveCount(0);
});

test("a card's failing save stops the quit too, and Copy text and quit takes the card's text", async ({ page }) => {
  await openBoard(page);
  await openCard(page);
  await fail(page, "update_object");
  await typeAtEnd(page, " Q-CARD");
  await requestClose(page, "quit");
  await expect(quitQuestion(page)).toContainText("disk full");
  await answerQuit(page, "Copy text and quit");
  await expectClosed(page, ["quit:1"]);
  expect(await clipboard(page)).toContain("Q-CARD");
});

test("Copy text and quit takes a card's save that is still running", async ({ page }) => {
  await openBoard(page);
  await openCard(page);
  await hold(page, "update_object");
  await typeAtEnd(page, " R12-INFLIGHT");
  await requestClose(page, "quit");
  await pass(page, 11_000); // the quit waits ten seconds
  await expect(quitQuestion(page)).toContainText("taking longer");
  await answerQuit(page, "Copy text and quit");
  await expectClosed(page, ["quit:1"]);
  expect(await clipboard(page)).toContain("R12-INFLIGHT");
});

test("a card's last keystrokes are saved before a close finishes, and it can be edited again after a hide", async ({ page }) => {
  await openBoard(page);
  const card = await openCard(page);
  const save = await hold(page, "update_object");
  await typeAtEnd(page, " CARD-HIDE");
  await requestClose(page, "hide");
  await pass(page, 2000); // a hide waits under two seconds for a save
  await expectClosed(page, ["hide:1"]);
  await expect(cardEditor(page)).toHaveAttribute("contenteditable", "true");
  await save.release();
  await closeCard(page);
  await card.dblclick();
  await expect(cardEditor(page)).toBeFocused();

  await typeAtEnd(page, " CARD-CLOSE");
  await requestClose(page, "quit");
  await expectClosed(page, ["hide:1", "quit:2"]);
  expect(await stored(page, CARD_ID)).toContain("CARD-HIDE CARD-CLOSE");
});
