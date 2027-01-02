import { boardCard, expect, hold, open, rail, withMock, type Page } from "./fixtures";

/** Notes, the phone writing to them, and closing the app, for the specs about unsaved typing. */

export const NOTE = "Three things that moved";
export const NOTE_ID = "obj-note-review";
export const OTHER_ID = "obj-note-embeddings";
/** The Note on the Custom Canvas "Field notes", which is edited in its card. */
export const CARD_ID = "obj-note-field";

const doc = (text: string) => JSON.stringify({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text }] }] });

/** The phone writes this Note. `announce: false`: the write landed, but the app hasn't heard of it yet. */
export const phoneEdit = (page: Page, id: string, text: string, opts: { announce?: boolean } = {}) =>
  withMock(page, (mock, [id, content, opts]) => mock.phoneEdit(id, { content }, opts), [id, doc(text), opts] as const);

/** The Note's text as the Vault holds it now. */
export const stored = (page: Page, id = NOTE_ID) => withMock(page, (mock, id) => mock.stored(id)?.content ?? "", id);
export const expectStored = (page: Page, text: string, id = NOTE_ID) => expect.poll(() => stored(page, id)).toContain(text);

/** The texts in a Note's history that carry this label, newest first. */
export const versions = (page: Page, source: "phone" | "desktop" | "restore", id = NOTE_ID) =>
  withMock(page, (mock, [id, source]) => mock.versions(id).filter((v) => v.source === source).map((v) => v.content), [id, source] as const);
export const expectVersion = (page: Page, source: "phone" | "desktop" | "restore", text: string, id = NOTE_ID) =>
  expect.poll(async () => (await versions(page, source, id)).filter((v) => v.includes(text)).length, `a ${source} version with “${text}”`).toBeGreaterThan(0);

export const editorOf = (page: Page) => page.locator(".ProseMirror").first();
export const list = (page: Page) => page.locator("aside").first();
export const strip = (page: Page) => page.getByRole("status", { name: "Changed on your phone" });
export const history = (page: Page) => page.getByRole("complementary", { name: "Version history" });
/** A notice, by some of its text. */
export const notice = (page: Page, text: string) => page.locator("[data-sonner-toast]").filter({ hasText: text });

export async function openNote(page: Page) {
  await open(page);
  await rail(page, "Notes");
  await list(page).getByText(NOTE).first().click();
  await expect(editorOf(page)).toContainText("nothing above release 0.9.0");
  return editorOf(page);
}
/** Leave the open Note for another one in the list. */
export const leaveNote = (page: Page) => list(page).getByText("embeddings").first().click();

/** Type at the end of the open Note. Its autosave is 600 ms behind the last key. */
export async function typeInNote(page: Page, text: string) {
  await editorOf(page).click();
  await typeAtEnd(page, text);
}
/** Type at the end of whichever editor has the caret. */
export async function typeAtEnd(page: Page, text: string) {
  await page.keyboard.press("Control+End");
  // The editor learns of the new caret a task after the key, and would type at the old one before that.
  await page.evaluate(() => new Promise((next) => requestAnimationFrame(() => requestAnimationFrame(next))));
  await page.keyboard.type(text);
}

/** Type, and have the phone write the Note before any save of that typing reaches the Vault. */
export async function typeThenPhoneEdit(page: Page, typed: string, phone: string, opts: { id?: string; announce?: boolean } = {}) {
  const saves = await hold(page, "update_object");
  await typeAtEnd(page, typed);
  await phoneEdit(page, opts.id ?? NOTE_ID, phone, opts);
  await saves.release();
}
/** The open Note has unsaved typing, and says the phone changed it. */
export async function raiseStrip(page: Page, typed: string, phone: string) {
  await editorOf(page).click();
  await typeThenPhoneEdit(page, typed, phone);
  await expect(strip(page)).toBeVisible();
}

/** Open "Field notes" and start editing the Note in its card. */
export async function openCard(page: Page, text = "They never named a folder") {
  await boardCard(page, "Field notes").dblclick();
  const card = boardCard(page, text);
  await card.dblclick();
  await expect(card.locator(".ProseMirror")).toBeFocused();
  return card;
}

/** Restore the three hours old version from the history panel. */
export async function restoreOldVersion(page: Page) {
  await page.getByTitle("Version history").click();
  await history(page).getByText("3 h ago").click();
  await page.getByRole("button", { name: "Restore this version" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Restore" }).click();
}
export const restoring = (page: Page) => page.getByRole("dialog", { name: "Restoring a version" });

// --- Closing -----------------------------------------------------------------------------------

/** ✕ (`hide` or `close`), tray Quit, or the updater's restart. */
export const requestClose = (page: Page, mode: "close" | "hide" | "quit" | "restart") =>
  withMock(page, (mock, mode) => mock.requestClose(mode), mode);
export const showWindow = (page: Page) => withMock(page, (mock) => mock.showWindow());
/** The closes carried out so far, as `mode:number`. */
export const closed = (page: Page) =>
  page.evaluate(() => ((window as unknown as { __closed?: { seq: number; mode: string }[] }).__closed ?? []).map((c) => `${c.mode}:${c.seq}`));
export const expectClosed = (page: Page, closes: string[]) => expect.poll(() => closed(page)).toEqual(closes);
/** The order in which these commands were sent. */
export const order = (page: Page, ...commands: string[]) =>
  withMock(page, (mock, commands) => mock.sent.map((s) => s.cmd).filter((c) => commands.includes(c)), commands);

export const quitQuestion = (page: Page) => page.getByRole("alertdialog").filter({ hasText: "Your notes aren't all saved" });
export const answerQuit = (page: Page, button: "Try again" | "Copy text and quit" | "Don't quit") =>
  quitQuestion(page).getByRole("button", { name: button }).click();
export const clipboard = (page: Page) =>
  withMock(page, (mock) => String(mock.getCommand("plugin:clipboard-manager|read_text")!({})));
