import { expect, fail, hold, pass, rail, sent, test, withMock, type Page } from "./fixtures";
import {
  answerQuit,
  CARD_ID,
  clipboard,
  closed,
  editorOf,
  expectClosed,
  expectStored,
  expectVersion,
  leaveNote,
  list,
  NOTE,
  NOTE_ID,
  notice,
  openCard,
  openNote,
  order,
  phoneEdit,
  quitQuestion,
  raiseStrip,
  requestClose,
  showWindow,
  stored,
  strip,
  typeAtEnd,
  typeInNote,
  versions,
} from "./notes";

/**
 * Hiding, closing and quitting with a Note open: nothing typed is lost, and nothing quits over it.
 * The order of closes is Rust's (`cargo test close`); the quit's waiting, asking and deadlines are
 * `lib/quitFlow.test.ts`; the restore behind "Use phone's version" is `lib/noteRestore.test.ts`.
 */

const kept = (page: Page) => notice(page, "Your typing was kept over the phone's change");
const usePhoneVersion = (page: Page) => kept(page).getByRole("button", { name: "Use phone's version instead" }).click();
const restored = (page: Page) => notice(page, "The phone's version is back.");
const savingOverlay = (page: Page) => page.getByText("Saving your notes before quitting…");

/** Hide the window with the strip up, and bring it back: the notice offers the phone's version. */
async function keptOnHide(page: Page, typed: string, phone: string) {
  await raiseStrip(page, typed, phone);
  await requestClose(page, "hide");
  await expectClosed(page, ["hide:1"]);
  await showWindow(page);
  await expect(kept(page)).toBeVisible();
}

test("a word typed just before a hide or a close is saved before it finishes, and a held close takes no typing", async ({ page }) => {
  const editor = await openNote(page);
  await requestClose(page, "hide");
  await expectClosed(page, ["hide:1"]); // nothing to save

  await typeInNote(page, " HIDE-WORD");
  await requestClose(page, "hide"); // inside the autosave's wait
  await expectClosed(page, ["hide:1", "hide:2"]);
  expect(await order(page, "update_object", "finish_close")).toEqual(["finish_close", "update_object", "finish_close"]);
  expect(await stored(page)).toContain("HIDE-WORD");
  await expect(editor).toHaveAttribute("contenteditable", "true"); // the window comes back

  const save = await hold(page, "update_object");
  await typeInNote(page, " CLOSE-WORD");
  await requestClose(page, "close");
  await save.reached();
  await expect(editor).toHaveAttribute("contenteditable", "false");
  await page.keyboard.type(" TOO-LATE");
  await save.release();
  await expectClosed(page, ["hide:1", "hide:2", "close:3"]);
  expect(await stored(page)).toContain("CLOSE-WORD");
  await expect(editor).not.toContainText("TOO-LATE");
  await expect(editor).toHaveAttribute("contenteditable", "false"); // the window is going
});

test("closing with the strip up keeps the typing over the phone's text before it finishes", async ({ page }) => {
  await openNote(page);
  await raiseStrip(page, " CLOSE-STRIP", "PHONE-CLOSE written on the phone");
  await requestClose(page, "close");
  await expectClosed(page, ["close:1"]);
  expect(await order(page, "keep_desktop_typing", "finish_close")).toEqual(["keep_desktop_typing", "finish_close"]);
  expect(await stored(page)).toContain("CLOSE-STRIP");
  await expectVersion(page, "phone", "PHONE-CLOSE");
});

test("a page going away sends its unsaved text from inside the event, with the strip up too", async ({ page }) => {
  await openNote(page);
  /** What was sent before the event returned to the browser, which gives a dying page no later task. */
  const unload = () =>
    withMock(page, async (mock) => {
      const from = mock.sent.length;
      window.dispatchEvent(new Event("beforeunload"));
      for (let i = 0; i < 200; i++) await Promise.resolve();
      return mock.sent.slice(from).map((s) => s.cmd);
    });
  await typeInNote(page, " QUIT-FLUSH");
  expect(await unload()).toContain("update_object");
  await expectStored(page, "QUIT-FLUSH");

  await raiseStrip(page, " QUIT-STRIP", "PHONE-QUIT written on the phone");
  expect((await unload())[0]).toBe("keep_desktop_typing");
  await expectStored(page, "QUIT-STRIP");
  await expectVersion(page, "phone", "PHONE-QUIT");
});

// --- Quitting waits, and asks ------------------------------------------------------------------

test("a quit waits for a slow save, asks about a failing one, and Don't quit leaves everything as it was", async ({ page }) => {
  const editor = await openNote(page);
  await test.step("Don't quit gives the editor back, and nothing comes back by itself", async () => {
    await typeInNote(page, " Q-STAY");
    const broken = await fail(page, "update_object");
    await requestClose(page, "quit");
    await expect(quitQuestion(page)).toContainText("disk full");
    await answerQuit(page, "Don't quit");
    await expect(quitQuestion(page)).toHaveCount(0);
    await expect(editor).toHaveAttribute("contenteditable", "true");
    await expect(editor).toContainText("Q-STAY");
    await pass(page, 1000);
    await expect(savingOverlay(page)).toHaveCount(0);
    expect(await sent(page, "cancel_close")).toEqual([{ seq: 1 }]);
    await broken.heal();
  });
  await test.step("the next close starts afresh, and Try again saves and quits", async () => {
    const broken = await fail(page, "update_object");
    await typeInNote(page, " Q-RETRY");
    await requestClose(page, "close");
    await expect(quitQuestion(page)).toBeVisible();
    expect(await closed(page)).toEqual([]);
    await broken.heal();
    const slow = await hold(page, "update_object");
    await answerQuit(page, "Try again");
    await expect(savingOverlay(page)).toBeVisible();
    await pass(page, 3000); // past a hide's budget, and past Rust's wait for an app that never answered
    expect(await closed(page)).toEqual([]);
    await slow.release();
    await expectClosed(page, ["close:2"]);
    expect(await sent(page, "close_ack")).toEqual([{ seq: 1 }, { seq: 2 }]);
    expect(await stored(page)).toContain("Q-STAY Q-RETRY");
  });
});

test("Copy text and quit quits only once the text is on the clipboard", async ({ page }) => {
  await openNote(page);
  await fail(page, "update_object");
  const copy = await fail(page, "plugin:clipboard-manager|write_text", "clipboard busy");
  await typeInNote(page, " Q-COPY");
  await requestClose(page, "quit");
  await answerQuit(page, "Copy text and quit");
  await expect(quitQuestion(page).getByRole("alert")).toContainText("Couldn't copy the text");
  await pass(page, 500);
  expect(await closed(page)).toEqual([]);
  await copy.heal();
  await answerQuit(page, "Copy text and quit");
  await expectClosed(page, ["quit:1"]);
  expect(await clipboard(page)).toContain("Q-COPY");
});

test("a quit from the tray shows the hidden window for its question", async ({ page }) => {
  await openNote(page);
  const hidden = () => page.evaluate(() => (window as unknown as { __windowHidden?: boolean }).__windowHidden);
  await requestClose(page, "hide");
  await expectClosed(page, ["hide:1"]);
  expect(await hidden()).toBe(true);
  const broken = await fail(page, "update_object");
  await typeInNote(page, " R16-MORE");
  await requestClose(page, "quit");
  await expect(quitQuestion(page)).toBeVisible();
  expect(await hidden()).toBe(false);
  await broken.heal();
  await answerQuit(page, "Try again");
  await expectClosed(page, ["hide:1", "quit:2"]);
  expect(await stored(page)).toContain("R16-MORE");
});

// --- Hiding with the strip up, and "Use phone's version instead" -------------------------------

test("a hide whose keep fails changes nothing on screen, and the typing is in History", async ({ page }) => {
  const editor = await openNote(page);
  await fail(page, "keep_desktop_typing");
  await raiseStrip(page, " DESK-HF", "PHONE-HF written on the phone");
  await requestClose(page, "hide");
  await expectClosed(page, ["hide:1"]);
  await expect(strip(page)).toBeVisible();
  await expect(editor).toContainText("DESK-HF");
  await expect(editor).toHaveAttribute("contenteditable", "true");
  await expect(notice(page, "It's in the note's history as Unsaved typing")).toBeVisible();
  expect(await stored(page)).toContain("PHONE-HF");
  await expectVersion(page, "desktop", "DESK-HF");
});

test("a second phone edit before the hide's keep stays, and the typing goes to History", async ({ page }) => {
  await openNote(page);
  await raiseStrip(page, " P25-DESK", "PHONE-FIRST written on the phone");
  await phoneEdit(page, NOTE_ID, "PHONE-SECOND written later", { announce: false });
  await requestClose(page, "hide");
  await expectClosed(page, ["hide:1"]);
  await showWindow(page);
  await expectVersion(page, "desktop", "P25-DESK");
  expect(await stored(page)).toContain("PHONE-SECOND");
  await expect(kept(page)).toHaveCount(0);
});

test("Use phone's version saves what was typed after the window came back, then restores", async ({ page }) => {
  const editor = await openNote(page);
  await keptOnHide(page, " HIDE-ONE", "PHONE-P11 written on the phone");
  await expect(strip(page)).toHaveCount(0);
  await expect(editor).toHaveAttribute("contenteditable", "true");
  expect(await stored(page)).toContain("HIDE-ONE");
  await expectVersion(page, "phone", "PHONE-P11");

  const save = await hold(page, "update_object");
  await typeInNote(page, " AFTER-SHOW");
  await usePhoneVersion(page);
  await save.reached();
  await save.release();
  await expect(restored(page)).toContainText("Your typing is in the note's history (Before restore).");
  await pass(page, 1000);
  expect(await stored(page)).toContain("PHONE-P11");
  // Both in one version: "side by side" would mean one of them landed after the restore.
  await expectVersion(page, "restore", "HIDE-ONE AFTER-SHOW");
  await expect(editorOf(page)).toContainText("PHONE-P11");
  expect(await page.getByText("Updated from your phone").count()).toBe(0); // the person asked for it
});

test("the offer still comes when the Note was left before the hide's keep answered", async ({ page }) => {
  await openNote(page);
  await raiseStrip(page, " R7-SWITCH", "PHONE-R7S written on the phone");
  const keep = await hold(page, "keep_desktop_typing", { until: "answer" });
  await requestClose(page, "hide");
  await keep.reached();
  await pass(page, 2000);
  await expectClosed(page, ["hide:1"]);
  await showWindow(page);
  await leaveNote(page);
  await keep.release();
  await expect(kept(page)).toBeVisible();
});

test("Use phone's version waits for an open card's last save", async ({ page }) => {
  await openNote(page);
  await list(page).getByText("They never named a folder").first().click();
  await editorOf(page).click();
  const saves = await hold(page, "update_object");
  await typeAtEnd(page, " R7-NOTE");
  await phoneEdit(page, CARD_ID, "PHONE-R7C written on the phone");
  await saves.release();
  await expect(strip(page)).toBeVisible();
  await requestClose(page, "hide");
  await expectClosed(page, ["hide:1"]);
  await showWindow(page);

  await rail(page, "Inbox");
  await openCard(page, "R7-NOTE");
  const save = await hold(page, "update_object");
  await typeAtEnd(page, " R7-CARD");
  await usePhoneVersion(page);
  await save.reached();
  await save.release();
  await expect(restored(page)).toBeVisible();
  await pass(page, 1000);
  expect(await stored(page, CARD_ID)).toContain("PHONE-R7C");
  await expectVersion(page, "restore", "R7-NOTE R7-CARD", CARD_ID);
});

test("a Note can't be opened while it is being restored, and opens on the restored text", async ({ page }) => {
  await openNote(page);
  await keptOnHide(page, " R7-OPEN", "PHONE-R7O written on the phone");
  await leaveNote(page);
  await expect(editorOf(page)).toContainText("Subtract the mean");
  const restore = await hold(page, "restore_note_version");
  await usePhoneVersion(page);
  await restore.reached();
  await list(page).getByText(NOTE).first().dispatchEvent("click"); // past the layer that covers the window
  await pass(page, 300);
  expect(await editorOf(page).innerText()).not.toContain("R7-OPEN"); // read once: later it may open
  await restore.release();
  await expect(restored(page)).toBeVisible();
  await list(page).getByText("PHONE-R7O").first().click();
  await expect(editorOf(page)).toContainText("PHONE-R7O written on the phone");
});

// --- A restore that meets other saves of the Note ------------------------------------------------

test("a left Note's save that fails during a restore keeps its text and stops the restore", async ({ page }) => {
  await openNote(page);
  await keptOnHide(page, " R10-KEPT", "PHONE-R10A written on the phone");
  await fail(page, "update_object");
  const save = await hold(page, "update_object");
  await typeInNote(page, " R10-DISK");
  await leaveNote(page);
  await usePhoneVersion(page);
  await save.release();
  await expect(notice(page, "a save of this note didn't go through, so nothing was restored")).toBeVisible();
  expect(await stored(page)).not.toContain("PHONE-R10A");
  await expectVersion(page, "desktop", "R10-DISK");
});

test("a card's save that fails during a restore keeps its text and stops the restore", async ({ page }) => {
  await openNote(page);
  await list(page).getByText("They never named a folder").first().click();
  await editorOf(page).click();
  const saves = await hold(page, "update_object");
  await typeAtEnd(page, " R10-NOTE");
  await phoneEdit(page, CARD_ID, "PHONE-R10C written on the phone");
  await saves.release();
  await expect(strip(page)).toBeVisible();
  await requestClose(page, "hide");
  await expectClosed(page, ["hide:1"]);
  await showWindow(page);
  await rail(page, "Inbox");
  await openCard(page, "R10-NOTE");
  await fail(page, "update_object");
  const save = await hold(page, "update_object");
  await typeAtEnd(page, " R10-CARDFAIL");
  await usePhoneVersion(page);
  await save.reached();
  await save.release();
  await expect(notice(page, "so nothing was restored")).toBeVisible();
  expect(await stored(page, CARD_ID)).not.toContain("PHONE-R10C");
  await expectVersion(page, "desktop", "R10-CARDFAIL", CARD_ID);
});

test("a newer save queued behind a slow one lands before the restore writes", async ({ page }) => {
  await openNote(page);
  await keptOnHide(page, " R10-KEPT", "PHONE-R10B written on the phone");
  const first = await hold(page, "update_object", { only: 1 });
  await typeInNote(page, " R10-ONE");
  await first.reached();
  await page.keyboard.type(" R10-TWO");
  await leaveNote(page);
  await usePhoneVersion(page);
  await first.release();
  await expect(restored(page)).toBeVisible();
  expect(await stored(page)).toContain("PHONE-R10B");
  await expectVersion(page, "restore", "R10-ONE R10-TWO");
});

// --- A hide that gave up waiting, and what comes after it ------------------------------------------

test("a hide's keep that resumes late writes nothing over newer text", async ({ page }) => {
  await openNote(page);
  const save = await hold(page, "update_object", { only: 1 });
  await typeInNote(page, " R18-A");
  await save.reached();
  await page.keyboard.type(" R18-B");
  await phoneEdit(page, NOTE_ID, "PHONE-R18 written on the phone");
  await expect(strip(page)).toBeVisible();
  await requestClose(page, "hide"); // its keep waits for A, longer than the hide does
  await pass(page, 2000);
  await expectClosed(page, ["hide:1"]);
  await showWindow(page);
  await leaveNote(page); // and this keeps B
  await expectStored(page, "R18-B");
  // The Note stays shut while A and the old keep behind it still run.
  await list(page).getByText(NOTE).first().click();
  await expect(page.getByText("Still saving this note.")).toBeVisible();
  await save.release();
  await expect(editorOf(page)).toContainText("R18-B");
  await typeInNote(page, " R18-C");
  await expectStored(page, "R18-C");
  await pass(page, 1000);
  expect(await stored(page)).toContain("R18-C");
  expect(await sent(page, "keep_desktop_typing")).toHaveLength(1); // only the one on leaving
  await expectVersion(page, "phone", "PHONE-R18");
});

test("a timed-out hide's keep and the quit after it keep the typing once", async ({ page }) => {
  await openNote(page);
  const save = await hold(page, "update_object", { only: 1 });
  await typeInNote(page, " R18Q-A");
  await save.reached();
  await page.keyboard.type(" R18Q-B");
  await phoneEdit(page, NOTE_ID, "PHONE-R18Q written on the phone");
  await expect(strip(page)).toBeVisible();
  await requestClose(page, "hide");
  await pass(page, 2000);
  await expectClosed(page, ["hide:1"]);
  await requestClose(page, "quit"); // a second keep of the same typing
  await expect(savingOverlay(page)).toBeVisible();
  await save.release();
  await expectClosed(page, ["hide:1", "quit:2"]);
  expect(await stored(page)).toContain("R18Q-B");
  expect(await sent(page, "keep_desktop_typing")).toHaveLength(1);
});

/** The strip is up with A typed; a hide's keep of A is held past the hide; the window is back and B is typed. */
async function typeAfterHeldKeep(page: Page) {
  await openNote(page);
  await raiseStrip(page, " R19-A", "PHONE-R19 written on the phone");
  const keep = await hold(page, "keep_desktop_typing", { only: 1 });
  await requestClose(page, "hide");
  await keep.reached();
  await pass(page, 2000);
  await expectClosed(page, ["hide:1"]);
  await showWindow(page);
  await typeInNote(page, " R19-B");
  return keep;
}

test("typing after a timed-out hide's keep is kept when the Note is left", async ({ page }) => {
  const keepA = await typeAfterHeldKeep(page);
  await leaveNote(page);
  await keepA.release();
  await expectStored(page, "R19-A R19-B");
  const kept = (await sent(page, "keep_desktop_typing")).map((a) => String((a.patch as { content: string }).content));
  expect(kept).toHaveLength(2); // A, then B after it, so B is the Note
  expect(kept[1]).toContain("R19-B");
  await expectVersion(page, "phone", "PHONE-R19");
});

test("typing after a timed-out hide's keep is kept before quitting", async ({ page }) => {
  const keepA = await typeAfterHeldKeep(page);
  await requestClose(page, "quit");
  await expect(savingOverlay(page)).toBeVisible();
  await pass(page, 500);
  expect(await closed(page)).toEqual(["hide:1"]);
  await keepA.release();
  await expectClosed(page, ["hide:1", "quit:2"]);
  expect(await stored(page)).toContain("R19-A R19-B");
});

test("typing after a timed-out hide's keep is in History when every keep fails", async ({ page }) => {
  const keepA = await typeAfterHeldKeep(page);
  await withMock(page, (mock) =>
    mock.setCommand("keep_desktop_typing", () => {
      throw new Error("disk full");
    }),
  );
  await phoneEdit(page, NOTE_ID, "PHONE-R19-LATER", { announce: false }); // so the held keep is refused
  await leaveNote(page);
  await keepA.release();
  await expectVersion(page, "desktop", "R19-A R19-B");
  expect((await versions(page, "desktop")).some((v) => v.includes("R19-A") && !v.includes("R19-B"))).toBe(true);
  expect(await stored(page)).toContain("PHONE-R19-LATER");
});

test("a quit reports typing after a running keep as unsaved", async ({ page }) => {
  await typeAfterHeldKeep(page);
  await requestClose(page, "quit");
  await pass(page, 11_000);
  await expect(quitQuestion(page)).toContainText("taking longer");
  await answerQuit(page, "Copy text and quit");
  await expectClosed(page, ["hide:1", "quit:2"]);
  expect(await clipboard(page)).toContain("R19-B");
});

test("while one keep waits behind another the Note stays shut, and then opens on the newer one", async ({ page }) => {
  const keepA = await typeAfterHeldKeep(page);
  await leaveNote(page); // B's keep waits behind A's
  const keepB = await hold(page, "keep_desktop_typing", { only: 1 });
  await keepA.release();
  await expectStored(page, "R19-A");
  await keepB.reached();
  await list(page).getByText(NOTE).first().click();
  await expect(page.getByText("Still saving this note.")).toBeVisible();
  await pass(page, 500);
  await expect(page.getByText("Still saving this note.")).toBeVisible();
  await keepB.release();
  await expect(editorOf(page)).toContainText("R19-B");
  await typeInNote(page, " R20-C");
  await expectStored(page, "R19-B R20-C");
  await pass(page, 1000);
  expect(await stored(page)).toContain("R20-C");
});
