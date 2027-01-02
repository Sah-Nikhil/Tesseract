import { beforeBoot, emit, expect, fail, hold, open, rail, sent, test, withMock, type Page } from "./fixtures";
import {
  editorOf,
  expectStored,
  expectVersion,
  history,
  list,
  NOTE,
  NOTE_ID,
  notice,
  openNote,
  restoreOldVersion,
  restoring,
  stored,
  typeInNote,
} from "./notes";

/**
 * A Note's version history on screen, and a restore against the real editor: its last save, and a Note
 * that is being made meanwhile. What Rust keeps is `cargo test versions`; the order of a restore's steps
 * is `lib/noteHistory.test.ts`, and when links are read again `lib/linkDrain.test.ts`.
 */

const preview = (page: Page) => page.getByLabel("Version content (read-only)");
const OTHER = "Cosine similarity over raw";

test("the history lists versions and previews one read-only; a Note without any says so", async ({ page }) => {
  await openNote(page);
  await page.getByTitle("Version history").click();
  await expect(history(page).getByRole("button")).toHaveCount(5); // Close, and four versions
  for (const label of ["40 min ago", "Phone", "Before restore"]) await expect(history(page).getByText(label)).toBeVisible();
  await history(page).getByText("3 h ago").click();
  await expect(preview(page)).toContainText("Added on the train");
  await expect(preview(page).locator(".ProseMirror")).toHaveAttribute("contenteditable", "false");
  await page.getByRole("button", { name: "Back to current" }).click();
  await expect(preview(page)).toHaveCount(0);
  await expect(editorOf(page)).toContainText("nothing above release 0.9.0");

  await list(page).getByText(OTHER).first().click();
  await expect(page.getByText("No earlier versions yet")).toBeVisible();
});

test("a restore asks first, then the editor is back with the old text and the replaced one is in the history", async ({ page }) => {
  await openNote(page);
  await page.getByTitle("Version history").click();
  await history(page).getByText("3 h ago").click();
  await page.getByRole("button", { name: "Restore this version" }).click();
  const question = page.getByRole("alertdialog");
  await expect(question).toContainText("Restore the version from");
  await question.getByRole("button", { name: "Restore" }).click();
  await expect(preview(page)).toHaveCount(0);
  await expect(editorOf(page)).toContainText("Added on the train");
  await expect(editorOf(page)).toHaveAttribute("contenteditable", "true");
  await expect(history(page).getByText("Before restore")).toHaveCount(2);

  // One made by the phone shows at once, not at the panel's next look.
  await withMock(page, (mock, id) => {
    const versions = mock.getCommand("list_note_versions")!;
    mock.setCommand("list_note_versions", (a) => [
      { id: "ver-phone-restore", objectId: id, title: "Weekly review", createdAt: Date.now(), source: "restore", byteLen: 300 },
      ...(versions(a) as unknown[]),
    ]);
  }, NOTE_ID);
  const looks = (await sent(page, "list_note_versions")).length;
  await emit(page, "note-versions-changed", NOTE_ID);
  await expect.poll(async () => (await sent(page, "list_note_versions")).length, { timeout: 3000 }).toBeGreaterThan(looks);
  await expect(history(page).getByText("Before restore")).toHaveCount(3);
});

test("a restore with nothing typed saves nothing, so a newer phone text is what it keeps", async ({ page }) => {
  await openNote(page);
  // The phone wrote the Note and the app hasn't heard of it.
  await withMock(
    page,
    (mock, id) => mock.phoneEdit(id, { content: JSON.stringify({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "PHONE-BODY" }] }] }) }, { announce: false }),
    NOTE_ID,
  );
  await restoreOldVersion(page);
  await expect(editorOf(page)).toContainText("Added on the train");
  expect(await sent(page, "update_object")).toEqual([]);
  await expectVersion(page, "restore", "PHONE-BODY");
});

/** While the restore is busy, neither a click past its layer nor a shortcut leaves the Note. */
async function tryToLeave(page: Page) {
  await expect(restoring(page)).toBeVisible();
  await list(page).getByText(OTHER).first().dispatchEvent("click");
  await page.keyboard.press("Alt+1"); // the Inbox
  await page.keyboard.press("Control+n"); // a new Note
}

test("a last save that fails stops the restore and keeps the draft, and the Note can't be left meanwhile", async ({ page }) => {
  await openNote(page);
  await fail(page, "update_object");
  const save = await hold(page, "update_object");
  await typeInNote(page, " DRAFT-KEEP-ME");
  await restoreOldVersion(page);
  await tryToLeave(page);
  await save.release();
  await expect(notice(page, "Couldn't restore this version")).toBeVisible();
  await expect(restoring(page)).toHaveCount(0);
  await page.getByRole("button", { name: "Back to current" }).click();
  await expect(editorOf(page)).toContainText("DRAFT-KEEP-ME");
  await expect(editorOf(page)).toHaveAttribute("contenteditable", "true");
  await expect(history(page).getByText("Before restore")).toHaveCount(1); // nothing was restored
  expect(await sent(page, "create_object")).toEqual([]);
});

test("a slow last save lands first: the same Note is restored, and its draft is the version before", async ({ page }) => {
  await openNote(page);
  const save = await hold(page, "update_object");
  await typeInNote(page, " DRAFT-SAVED-FIRST");
  await restoreOldVersion(page);
  await tryToLeave(page);
  await save.release();
  await expect(notice(page, "Version restored")).toBeVisible();
  await expect(editorOf(page)).toContainText("Added on the train");
  await expectVersion(page, "restore", "DRAFT-SAVED-FIRST");
});

test("a new Note that is ready during a restore's failing save doesn't take the draft's editor away", async ({ page }) => {
  await openNote(page);
  const create = await hold(page, "create_object");
  await fail(page, "update_object");
  const save = await hold(page, "update_object");
  await typeInNote(page, " DRAFT-F1");
  await page.getByTitle("New note (Ctrl+N)").click();
  await create.reached();
  await restoreOldVersion(page);
  await expect(restoring(page)).toBeVisible();
  await create.release();
  await save.release();
  await expect(notice(page, "Couldn't restore this version")).toBeVisible();
  await page.getByRole("button", { name: "Back to current" }).click();
  await expect(editorOf(page)).toContainText("DRAFT-F1");
  await expect(editorOf(page)).toHaveAttribute("contenteditable", "true");
});

test("a new Note that opens behind the question stops the restore of the one it replaced", async ({ page }) => {
  await openNote(page);
  const create = await hold(page, "create_object");
  await page.getByTitle("New note (Ctrl+N)").click();
  await create.reached();
  await page.getByTitle("Version history").click();
  await history(page).getByText("3 h ago").click();
  await page.getByRole("button", { name: "Restore this version" }).click();
  const question = page.getByRole("alertdialog");
  await expect(question).toBeVisible();
  await create.release();
  await expect(preview(page)).toHaveCount(0); // the new Note is open behind it
  await question.getByRole("button", { name: "Restore" }).click();
  await expect(notice(page, "another note is open now")).toBeVisible();
  await list(page).getByText(NOTE).first().click();
  await expect(editorOf(page)).toContainText("nothing above release 0.9.0");
  expect(await stored(page)).not.toContain("Added on the train");
});

// --- Links in a Note that Rust couldn't read ------------------------------------------------------------

const MARKDOWN_ID = "obj-note-release";
const PHONE_BODY = "See [[tsr:obj-note-review|Weekly review]] and `[[tsr:obj-note-vec0|code]]`.";

test("links the phone left unread are read at the start, after its restore, on Sync and on its report", async ({ page }) => {
  await beforeBoot(
    page,
    (mock, [id, content]) => {
      void mock.getCommand("update_object")!({ id, patch: { content } });
      (window as unknown as { __pendingLinks: string[] }).__pendingLinks = [id];
    },
    [MARKDOWN_ID, PHONE_BODY] as const,
  );
  const reads = () => sent(page, "reconcile_pending_links");
  const leaveOne = () => page.evaluate((id) => void ((window as unknown as { __pendingLinks: string[] }).__pendingLinks = [id]), MARKDOWN_ID);
  await open(page);
  await expect.poll(reads).toEqual([
    { noteId: MARKDOWN_ID, targetIds: [NOTE_ID], expectedContent: PHONE_BODY, expectedFormat: "markdown" }, // code is no link
  ]);
  const again: (() => Promise<unknown>)[] = [
    () => emit(page, "note-versions-changed", MARKDOWN_ID),
    () => page.getByRole("button", { name: "Sync", exact: true }).click(),
    () => emit(page, "device-report", "dev-1"),
  ];
  for (const [i, trigger] of again.entries()) {
    await leaveOne();
    await trigger();
    await expect.poll(reads).toHaveLength(i + 2);
  }
});

test("an autosave reads the links of the text it has just saved", async ({ page }) => {
  await openNote(page);
  // What was stored when the read arrived: one sent before its save would meet the older text.
  const met = await page.evaluateHandle(() => [] as string[]);
  const mock = await page.evaluateHandle(() => (window as unknown as { __tesseract_mock: { stored: (id: string) => { content: string }; setCommand: (c: string, h: () => unknown) => void } }).__tesseract_mock);
  await page.evaluate(
    ({ mock, met, id }) => mock.setCommand("reconcile_pending_links", () => (met.push(mock.stored(id).content), "applied")),
    { mock, met, id: NOTE_ID },
  );
  await rail(page, "Notes");
  await list(page).getByText(NOTE).first().click();
  await typeInNote(page, " AUTOSAVED");
  await expectStored(page, "AUTOSAVED");
  await expect.poll(() => sent(page, "reconcile_pending_links")).toHaveLength(1);
  const [read] = await sent(page, "reconcile_pending_links");
  expect(read).toMatchObject({ noteId: NOTE_ID, expectedFormat: "tiptap", expectedContent: await stored(page) });
  expect(await met.jsonValue()).toEqual([await stored(page)]);
});
