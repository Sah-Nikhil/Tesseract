import { emit, expect, fail, hold, open, pass, rail, searchFor, sent, test, withMock, type Page } from "./fixtures";
import {
  editorOf,
  expectStored,
  expectVersion,
  history,
  leaveNote,
  list,
  NOTE,
  NOTE_ID,
  notice,
  openNote,
  OTHER_ID,
  phoneEdit,
  raiseStrip,
  restoreOldVersion,
  restoring,
  stored,
  strip,
  typeInNote,
  typeThenPhoneEdit,
} from "./notes";

/**
 * The phone writes a Note while the desktop has it open. Here because they need the real editor, its
 * undo history, focus and the order its effects run in. What a refused save does with its text is
 * `lib/keepTyping.test.ts`; which phone edits count as news is `lib/phoneEdits.test.ts`; what Rust
 * refuses is `cargo test versions`. Cards are in `phone-edits-cards.spec.ts`, closing in `closing.spec.ts`.
 */

test("a phone edit reloads a clean open Note in place, and typing goes on from there", async ({ page }) => {
  const editor = await openNote(page);
  const opened = await stored(page);

  await test.step("loading the phone's text is not an edit, so nothing is saved", async () => {
    await phoneEdit(page, NOTE_ID, "PHONE-EDIT written on the train");
    await expect(editor).toContainText("PHONE-EDIT written on the train");
    await expect(editor).not.toContainText("nothing above release 0.9.0");
    await expect(strip(page)).toHaveCount(0);
    await pass(page, 1000); // well past the autosave
    expect(await sent(page, "update_object")).toEqual([]);
  });
  await test.step("what is typed next is saved on top of it", async () => {
    await typeInNote(page, " desk");
    await expectStored(page, "PHONE-EDIT written on the train desk");
  });
  await test.step("a phone restore back to the text the editor opened with is an edit too", async () => {
    await withMock(page, (mock, [id, content]) => mock.phoneEdit(id, { content }), [NOTE_ID, opened] as const);
    await expect(editor).toContainText("nothing above release 0.9.0");
    await typeInNote(page, " after");
    await expectStored(page, "hardware. after");
    expect(await stored(page)).not.toContain("PHONE-EDIT");
  });
  await test.step("a burst of edits refreshes the list once, and the Note opens on the last", async () => {
    const reads = async () => (await sent(page, "list_objects")).filter((a) => a.objectType === "note").length;
    await pass(page, 1000);
    const before = await reads();
    for (const n of [1, 2, 3, 4]) await phoneEdit(page, OTHER_ID, `PHONE-BURST ${n}`);
    await expect(list(page)).toContainText("PHONE-BURST 4");
    await pass(page, 1000);
    expect(await reads()).toBe(before + 1);
    await list(page).getByText("PHONE-BURST 4").first().click();
    await expect(editorOf(page)).toContainText("PHONE-BURST 4");
  });
});

test("unsaved typing raises the strip; Keep mine keeps it, and the phone's text is in History", async ({ page }) => {
  const editor = await openNote(page);
  await raiseStrip(page, " DESK-TYPING", "PHONE-KEEP written on the phone");
  await expect(editor).toContainText("DESK-TYPING");
  await expect(editor).not.toContainText("PHONE-KEEP");
  // The phone's text is safe at once, and nothing is saved over it while the question is open.
  await expectVersion(page, "phone", "PHONE-KEEP");
  const saves = (await sent(page, "update_object")).length;
  await page.keyboard.type(" AND-MORE");
  await pass(page, 1000);
  expect((await sent(page, "update_object")).length).toBe(saves);
  expect(await stored(page)).toContain("PHONE-KEEP");

  await strip(page).getByRole("button", { name: "Keep mine" }).click();
  await expect(strip(page)).toHaveCount(0);
  await expectStored(page, "DESK-TYPING AND-MORE");

  await page.getByTitle("Version history").click();
  const newest = history(page).getByRole("button").filter({ hasText: "Just now" }).first();
  await expect(newest).toContainText("Phone");
  await newest.click();
  await expect(page.getByLabel("Version content (read-only)")).toContainText("PHONE-KEEP written on the phone");
});

test("Load phone's version asks first, and takes no typing while it loads", async ({ page }) => {
  const editor = await openNote(page);
  await raiseStrip(page, " DESK-DISCARD", "PHONE-LOAD written on the phone");
  const load = strip(page).getByRole("button", { name: "Load phone's version" });
  const question = page.getByRole("alertdialog");

  await load.click();
  await expect(question).toContainText("Replace your unsaved text with the phone's version?");
  await question.getByRole("button", { name: "Cancel" }).click();
  await expect(strip(page)).toBeVisible();
  await expect(editor).toContainText("DESK-DISCARD");

  // The phone's text goes to History first. Typing during a slow one would be lost unseen.
  const checkpoint = await hold(page, "checkpoint_note_version");
  await load.click();
  await question.getByRole("button", { name: "Load phone's version" }).click();
  await checkpoint.reached();
  await expect(editor).toHaveAttribute("contenteditable", "false");
  await editor.click({ force: true });
  await page.keyboard.type(" TYPED-DURING");
  await checkpoint.release();
  await expect(strip(page)).toHaveCount(0);
  await expect(editor).toHaveText("PHONE-LOAD written on the phone");
  await expect(editor).toHaveAttribute("contenteditable", "true");
  await pass(page, 1000);
  expect(await stored(page)).toContain("PHONE-LOAD");
  expect(await stored(page)).not.toContain("DESK-DISCARD");
});

test("a phone edit during a restore reloads nothing early, and the restore's older save is refused", async ({ page }) => {
  const editor = await openNote(page);
  const saves = await hold(page, "update_object");
  await typeInNote(page, " DRAFT-BEFORE-RESTORE");
  await restoreOldVersion(page);
  await expect(restoring(page)).toBeVisible();
  await phoneEdit(page, NOTE_ID, "PHONE-MID-RESTORE");
  await pass(page, 600);
  await expect(restoring(page)).toBeVisible();
  // Read once, and hidden elements too: the editor sits behind the version's preview.
  expect(await page.locator('[aria-label="Changed on your phone"]').count()).toBe(0);
  expect((await page.locator(".ProseMirror").allTextContents()).join()).not.toContain("PHONE-MID-RESTORE");
  await saves.release();

  await expect(page.getByText("Couldn't restore this version: the phone changed this note")).toBeVisible();
  expect(await stored(page)).toContain("PHONE-MID-RESTORE");
  await page.getByRole("button", { name: "Back to current" }).click();
  await expect(editor).toContainText("DRAFT-BEFORE-RESTORE");
  await expect(editor).toHaveAttribute("contenteditable", "true");
  await expect(strip(page)).toBeVisible();
});

test("a phone edit ignored during a restore is looked at again when the restore fails", async ({ page }) => {
  const editor = await openNote(page);
  const broken = await fail(page, "update_object");
  const saves = await hold(page, "update_object");
  await typeInNote(page, " DRAFT-R");
  await restoreOldVersion(page);
  await expect(restoring(page)).toBeVisible();
  await phoneEdit(page, NOTE_ID, "PHONE-DURING-RESTORE");
  await expect(list(page)).toContainText("PHONE-DURING-RESTORE"); // the editor has been told, and ignored it
  await saves.release();
  await expect(page.getByText("Couldn't restore this version")).toBeVisible();
  await page.getByRole("button", { name: "Back to current" }).click();
  // Nothing more is announced.
  await expect(strip(page)).toBeVisible();
  await expect(editor).toContainText("DRAFT-R");
  await broken.heal();
});

test("an autosave can't save older text over a phone edit the screen hasn't heard of", async ({ page }) => {
  const editor = await openNote(page);
  await editor.click();
  await typeThenPhoneEdit(page, " DESK-RACE", "PHONE-RACE landed first", { announce: false });
  await expect(strip(page)).toBeVisible(); // from the refused save alone
  expect(await stored(page)).toContain("PHONE-RACE landed first");
  await expect(editor).toContainText("DESK-RACE");
  await expectVersion(page, "phone", "PHONE-RACE");
  // Keep mine is based on the phone's text, so the next save goes through.
  await strip(page).getByRole("button", { name: "Keep mine" }).click();
  await expectStored(page, "DESK-RACE");
});

test("Keep mine doesn't overwrite a second phone edit that lands while it works", async ({ page }) => {
  await openNote(page);
  await raiseStrip(page, " KEEP-RACE", "PHONE-ONE written first");
  const checkpoint = await hold(page, "checkpoint_note_version", { until: "answer", only: 1 });
  await strip(page).getByRole("button", { name: "Keep mine" }).click();
  await checkpoint.reached();
  await phoneEdit(page, NOTE_ID, "PHONE-TWO written second", { announce: false });
  await checkpoint.release();
  // Refused against the text the person decided about; the strip offers the new one.
  await expectVersion(page, "phone", "PHONE-TWO");
  await expect(strip(page)).toBeVisible();
  await pass(page, 1000);
  expect(await stored(page)).toContain("PHONE-TWO");
  expect(await stored(page)).not.toContain("KEEP-RACE");
});

test("Ctrl+Z after a reload doesn't bring the old text back", async ({ page }) => {
  const editor = await openNote(page);
  await typeInNote(page, " MY-WORD");
  await expectStored(page, "MY-WORD");
  await phoneEdit(page, NOTE_ID, "PHONE-UNDO-SAFE text");
  await expect(editor).toContainText("PHONE-UNDO-SAFE text");
  await expectVersion(page, "phone", "PHONE-UNDO-SAFE");
  await editor.click();
  await page.keyboard.press("Control+z");
  await page.keyboard.press("Control+z");
  await pass(page, 1000);
  await expect(editor).toHaveText("PHONE-UNDO-SAFE text");
  expect(await stored(page)).toContain("PHONE-UNDO-SAFE text");
});

// --- Leaving a Note with typing the phone's edit is in the way of ---------------------------------

test("leaving before the refused save: a phone edit nobody saw stays, and the typing goes to History", async ({ page }) => {
  const editor = await openNote(page);
  await editor.click();
  const saves = await hold(page, "update_object");
  await page.keyboard.type(" DESK-LEAVE");
  await phoneEdit(page, NOTE_ID, "PHONE-LEAVE written on the phone", { announce: false });
  await saves.release();
  await leaveNote(page);
  await expectVersion(page, "desktop", "DESK-LEAVE");
  expect(await stored(page)).toContain("PHONE-LEAVE");
  await expect(page.getByText("Saved your typing over the phone's change")).toHaveCount(0);
});

test("leaving with the strip up keeps the typing, and the Note reopens on it", async ({ page }) => {
  await openNote(page);
  await raiseStrip(page, " DESK-REOPEN", "PHONE-REOPEN written on the phone");
  await leaveNote(page);
  await expectStored(page, "DESK-REOPEN");
  await expectVersion(page, "phone", "PHONE-REOPEN");
  // Not on the phone's text, which the caches still held.
  await list(page).getByText("DESK-REOPEN").first().click();
  await expect(editorOf(page)).toContainText("DESK-REOPEN");
  await expect(editorOf(page)).not.toContainText("PHONE-REOPEN");
  await expect(list(page)).not.toContainText("PHONE-REOPEN written");
});

test("when the strip clears by itself the typing behind it is saved, also when leaving at once", async ({ page }) => {
  await openNote(page);
  const opened = await stored(page);
  await editorOf(page).click();
  // Not announced, so the strip comes from the refused autosave, which has spent the pending save.
  await typeThenPhoneEdit(page, " DESK-R2", "PHONE-R2 written on the phone", { announce: false });
  await expect(strip(page)).toBeVisible();
  // The phone goes back to the text this typing was based on.
  await withMock(page, (mock, [id, content]) => mock.phoneEdit(id, { content }), [NOTE_ID, opened] as const);
  await expect(strip(page)).toHaveCount(0);
  await leaveNote(page);
  await expectStored(page, "DESK-R2");
});

test("a refusal that answers after leaving doesn't overwrite the newer typing kept on leaving", async ({ page }) => {
  await openNote(page);
  const answer = await hold(page, "update_object", { until: "answer", only: 1 });
  await editorOf(page).click();
  await phoneEdit(page, NOTE_ID, "PHONE-R3 written on the phone", { announce: false });
  await typeInNote(page, " R3-FIRST");
  await answer.reached(); // refused, but the app doesn't know yet
  await emit(page, "objects-changed", { ids: [NOTE_ID] });
  await expect(strip(page)).toBeVisible();
  await page.keyboard.type(" R3-SECOND");
  await leaveNote(page);
  await expectStored(page, "R3-FIRST R3-SECOND");
  await answer.release();
  await pass(page, 1000);
  expect(await stored(page)).toContain("R3-FIRST R3-SECOND");
  expect(await sent(page, "keep_desktop_typing")).toHaveLength(1); // the refused text isn't kept after it
});

test("an older save still in the queue can't overwrite the typing kept on leaving", async ({ page }) => {
  await openNote(page);
  const first = await hold(page, "update_object", { until: "answer", only: 1 });
  await typeInNote(page, " Q-ONE");
  await first.reached();
  await page.keyboard.type(" Q-TWO");
  await pass(page, 1000); // queued behind the first
  await page.keyboard.type(" Q-THREE");
  await phoneEdit(page, NOTE_ID, "PHONE-Q written on the phone");
  await expect(strip(page)).toBeVisible();
  await leaveNote(page);
  await expectStored(page, "Q-ONE Q-TWO Q-THREE");
  await first.release();
  await pass(page, 1000);
  expect(await stored(page)).toContain("Q-ONE Q-TWO Q-THREE");
  expect(await sent(page, "update_object")).toHaveLength(1); // dropped, not left to Rust to refuse
});

test("a save refused after leaving keeps the newest typing, not the refused one's", async ({ page }) => {
  await openNote(page);
  const first = await hold(page, "update_object", { only: 1 });
  await typeInNote(page, " R17-A");
  await first.reached();
  await page.keyboard.type(" R17-B");
  await pass(page, 1000); // queued behind the first
  await phoneEdit(page, NOTE_ID, "PHONE-R17 written on the phone", { announce: false });
  await leaveNote(page);
  await first.release();
  await expectVersion(page, "desktop", "R17-B");
  await pass(page, 1000);
  expect(await stored(page)).toContain("PHONE-R17");
  // The queued saves were dropped, not sent on the old base or over the kept text.
  expect(await sent(page, "update_object")).toHaveLength(1);
});

test("a save refused after leaving can't replace phone edits it never saw", async ({ page }) => {
  await openNote(page);
  const save = await hold(page, "update_object", { only: 1 });
  await typeInNote(page, " R21-TYPED");
  await save.reached();
  await leaveNote(page);
  await phoneEdit(page, NOTE_ID, "PHONE-R21-B written first", { announce: false });
  await phoneEdit(page, NOTE_ID, "PHONE-R21-C written second", { announce: false });
  await save.release();
  await expectVersion(page, "desktop", "R21-TYPED");
  await pass(page, 1000);
  expect(await stored(page)).toContain("PHONE-R21-C");
});

// --- Saying so -----------------------------------------------------------------------------------

const HIGHLIGHT = "tesseract-phone-edit";
const glows = (page: Page) =>
  page.evaluate((name) => (CSS as unknown as { highlights: Map<string, unknown> }).highlights.has(name), HIGHLIGHT);
/** The glow's keyframes, read off the editor's running animation. */
const glowKeyframes = (page: Page) =>
  page.evaluate(() =>
    document
      .querySelector(".ProseMirror")!
      .getAnimations()
      .flatMap((a) => (a.effect as KeyframeEffect).getKeyframes())
      .map((k) => Number((k as unknown as Record<string, string>)["--tesseract-phone-edit-highlight-opacity"])),
  );

test("a reload says so, and the new text glows until it is clicked, typed in or formatted", async ({ page }) => {
  const editor = await openNote(page);
  const edit = async (text: string) => {
    await phoneEdit(page, NOTE_ID, text);
    await expect(editor).toHaveText(text);
    await expect.poll(() => glows(page)).toBe(true);
  };
  await edit("PHONE-GLOW written on the train");
  await expect(notice(page, "Updated from your phone")).toBeVisible();
  expect(await glowKeyframes(page)).toEqual([0, 0.45, 0, 0.45, 0.45, 0]);
  await pass(page, 4000);
  await expect.poll(() => glows(page)).toBe(false); // over by itself

  await edit("PHONE-GLOW once more");
  // Each of these ends it at once: read straight away, or its own end would pass for it.
  // With only a caret, Bold changes what comes next and not the text. It ends the glow all the same.
  await page.getByTitle(/^Bold/).first().click();
  expect(await glows(page)).toBe(false);
  await edit("PHONE-GLOW again");
  await page.getByTitle("Bullet list").first().click();
  expect(await glows(page)).toBe(false);
  await pass(page, 1000); // that list is saved, so the next edit reloads

  await page.emulateMedia({ reducedMotion: "reduce" });
  await edit("PHONE-STILL written on the train");
  expect(await glowKeyframes(page)).toEqual([0.45, 0.45, 0]);
  await editor.click();
  expect(await glows(page)).toBe(false);
  await edit("PHONE-STILL again");
  await page.keyboard.press("ArrowLeft");
  expect(await glows(page)).toBe(false);

  // The notice's link leads to the Note it is about, also from another Note.
  await leaveNote(page);
  await expect(editor).toContainText("Subtract the mean");
  await page.getByRole("button", { name: "Show history" }).last().click();
  await expect(history(page)).toBeVisible();
  await expect(editor).toContainText("PHONE-STILL again");
});

test("open search results and suggestions follow the phone", async ({ page }) => {
  await open(page);
  await searchFor(page, NOTE);
  await expect(page.getByText("1 result for")).toBeVisible();

  await test.step("a changed Note shows its new text without searching again", async () => {
    await phoneEdit(page, NOTE_ID, `${NOTE} PHONE-SEARCH`);
    await expect(page.getByText("PHONE-SEARCH").first()).toBeVisible();
  });
  await test.step("a result that can't be read stays, and that is said", async () => {
    const reads = await fail(page, "get_object", "IPC broke");
    await phoneEdit(page, NOTE_ID, `${NOTE} PHONE-P24`);
    await expect(notice(page, "Couldn't refresh a search result after a phone change")).toBeVisible();
    await expect(page.getByText("1 result for")).toBeVisible();
    await reads.heal();
  });
  await test.step("a Note the phone moved to Trash drops out", async () => {
    await withMock(page, (mock, id) => mock.phoneEdit(id, { deletedAt: Date.now() } as object), NOTE_ID);
    await expect(page.getByText("0 results for")).toBeVisible();
  });
  await test.step("a suggestion the phone dismissed leaves Insights", async () => {
    await rail(page, "Insights");
    await expect(page.getByText("These two look alike")).toBeVisible();
    const before = (await sent(page, "list_insights")).length;
    await emit(page, "insights-changed", "ins-1");
    await expect.poll(async () => (await sent(page, "list_insights")).length).toBeGreaterThan(before);
  });
});

test("search shows only the newest read of a result, and an old one can't touch a newer search", async ({ page }) => {
  await open(page);
  await searchFor(page, NOTE);
  const first = await hold(page, "get_object", { until: "answer", only: 1 });
  await phoneEdit(page, NOTE_ID, `${NOTE} SEARCH-ONE`);
  await first.reached();
  await phoneEdit(page, NOTE_ID, `${NOTE} SEARCH-TWO`);
  await expect(page.getByText("SEARCH-TWO").first()).toBeVisible();
  await first.release();
  await pass(page, 500);
  await expect(page.getByText("SEARCH-TWO").first()).toBeVisible();
  await expect(page.getByText("SEARCH-ONE")).toHaveCount(0);

  // A read that says "gone", answering after a new search has shown the result again.
  const reads = await fail(page, "get_object", "not found");
  const gone = await hold(page, "get_object", { until: "answer", only: 1 });
  await phoneEdit(page, NOTE_ID, `${NOTE} SEARCH-THREE`);
  await gone.reached();
  const field = page.getByPlaceholder("Search", { exact: false }).first();
  const searches = (await sent(page, "run_search")).length;
  await field.fill(`${NOTE} `);
  await field.press("Enter");
  await expect.poll(async () => (await sent(page, "run_search")).length).toBeGreaterThan(searches);
  await expect(page.getByText("1 result for")).toBeVisible();
  await gone.release();
  await pass(page, 500);
  await expect(page.getByText("1 result for")).toBeVisible();
  await reads.heal();
});
