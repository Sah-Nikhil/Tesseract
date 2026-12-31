import { expect, type Page } from "@playwright/test";
import { test, open, rail, unhandledCommands } from "./fixtures";

/**
 * v0.36: the desktop hears phone edits. A phone write lands in the mock's Vault and the
 * mock sends `objects-changed`, as Rust does after its guard is released
 * (`__tesseract_mock.phoneEdit`). Proves the UI's half — the Notes list refreshes with the
 * window untouched, a clean open note reloads in place, unsaved typing raises the strip,
 * and both buttons behave. The Rust half (each route announces, a no-op retry doesn't) is
 * `cargo test --lib v0_36_`; the real phone and desktop are `user_test.md` § v0.36.
 */

const SHOTS = "../../screenshots/desktop";
const NOTE = "Three things that moved";
const NOTE_ID = "obj-note-review";
const OTHER_ID = "obj-note-embeddings";

type MockWindow = Window & {
  __tesseract_mock: {
    getCommand: (cmd: string) => ((args: Record<string, unknown>) => unknown) | undefined;
    setCommand: (cmd: string, handler: (args: Record<string, unknown>) => unknown) => void;
    phoneEdit: (id: string, patch: Record<string, unknown>, opts?: { modifiedAt?: number; announce?: boolean }) => void;
  };
  __updateCalls?: number;
  __checkpoints?: number;
};

const doc = (text: string) =>
  JSON.stringify({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text }] }] });

async function phoneEdit(page: Page, id: string, text: string, opts: { modifiedAt?: number; announce?: boolean } = {}) {
  await page.evaluate(
    ([id, content, opts]) => (window as unknown as MockWindow).__tesseract_mock.phoneEdit(id, { content }, opts),
    [id, doc(text), opts] as const,
  );
}

/** Count `update_object` and `checkpoint_note_version` calls from here on. */
async function countCalls(page: Page) {
  await page.evaluate(() => {
    const w = window as unknown as MockWindow;
    const update = w.__tesseract_mock.getCommand("update_object")!;
    const checkpoint = w.__tesseract_mock.getCommand("checkpoint_note_version")!;
    w.__updateCalls = 0;
    w.__checkpoints = 0;
    w.__tesseract_mock.setCommand("update_object", (a) => {
      w.__updateCalls = (w.__updateCalls ?? 0) + 1;
      return update(a);
    });
    w.__tesseract_mock.setCommand("checkpoint_note_version", (a) => {
      w.__checkpoints = (w.__checkpoints ?? 0) + 1;
      return checkpoint(a);
    });
  });
}

const calls = (page: Page) =>
  page.evaluate(() => {
    const w = window as unknown as MockWindow;
    return { updates: w.__updateCalls ?? 0, checkpoints: w.__checkpoints ?? 0 };
  });

const storedContent = (page: Page, id: string) =>
  page.evaluate(
    (id) => ((window as unknown as MockWindow).__tesseract_mock.getCommand("get_object")!({ id }) as { content: string }).content,
    id,
  );

async function openNote(page: Page) {
  await open(page);
  await rail(page, "Notes");
  await page.getByText(NOTE).first().click();
  const editor = page.locator(".ProseMirror").first();
  await expect(editor).toContainText("nothing above release 0.9.0");
  return editor;
}

/** How long "Changed on your phone" may take. It always comes, but on GitHub's two-core machine it can need
 *  more than 3 s (2027-01-01: about 5 s with the page slowed ten times). */
const NOTICE_WAIT = 10_000;

/** Type into the open note, then let the phone write it within the 600 ms autosave wait. */
/**
 * Test-only (fix round 18 follow-up): pin the order "the phone's edit lands before the typing's
 * autosave reaches Rust", which these tests mean when they type and then send a phone edit. Under
 * load the 600 ms autosave could otherwise win the race and turn a refusal into a plain save.
 * Saves sent while the gate is shut wait, then run in order against the stored note when it opens.
 */
async function phoneFirstGate(page: Page): Promise<{ open: () => Promise<void> }> {
  await page.evaluate(() => {
    const w = window as unknown as MockWindow & { __openPhoneFirstGate?: () => void };
    const m = w.__tesseract_mock;
    const orig = m.getCommand("update_object")!;
    const waiting: (() => void)[] = [];
    const gate = (a: Record<string, unknown>) =>
      new Promise((resolve, reject) =>
        waiting.push(() => {
          Promise.resolve()
            .then(() => orig(a))
            .then(resolve, reject);
        }),
      );
    m.setCommand("update_object", gate);
    w.__openPhoneFirstGate = () => {
      if (m.getCommand("update_object") === gate) m.setCommand("update_object", orig);
      for (const run of waiting.splice(0)) run();
    };
  });
  return { open: () => page.evaluate(() => (window as unknown as { __openPhoneFirstGate: () => void }).__openPhoneFirstGate()) };
}

async function typeThenPhoneEdit(page: Page, editor: ReturnType<Page["locator"]>, typed: string, phone: string) {
  await editor.click();
  await page.keyboard.press("Control+End");
  const saveGate = await phoneFirstGate(page);
  await page.keyboard.type(typed);
  await phoneEdit(page, NOTE_ID, phone);
  await saveGate.open(); // saves sent while typing reach the note after the phone edit
}

test("v0_36 a phone edit reloads a clean open note in place and saves nothing", async ({ page }) => {
  const editor = await openNote(page);
  await countCalls(page);
  await phoneEdit(page, NOTE_ID, "PHONE-EDIT written on the train");
  await expect(editor).toContainText("PHONE-EDIT written on the train");
  await expect(editor).not.toContainText("nothing above release 0.9.0");
  await expect(page.getByRole("status", { name: "Changed on your phone" })).toHaveCount(0);
  // Well past the autosave wait: loading the phone's text is not an edit.
  await page.waitForTimeout(1000);
  expect((await calls(page)).updates).toBe(0);
  expect(await storedContent(page, NOTE_ID)).toContain("PHONE-EDIT");
  // And the editor is still the editor: typing after the reload saves on top of it.
  await editor.click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type(" desk");
  await expect.poll(async () => storedContent(page, NOTE_ID), { timeout: 3000 }).toContain("PHONE-EDIT written on the train desk");
  expect(await unhandledCommands(page)).toEqual([]);
});

test("v0_36 the Notes list shows a phone edit without a focus change, and the note opens with it", async ({ page }) => {
  await openNote(page);
  await phoneEdit(page, OTHER_ID, "PHONE-LIST changed while the window stayed in front");
  const list = page.locator("aside").first();
  await expect(list).toContainText("PHONE-LIST changed while the window stayed in front");
  // The device-run scenario: switch to that note — it opens with the phone's text.
  await list.getByText("PHONE-LIST").first().click();
  await expect(page.locator(".ProseMirror").first()).toContainText("PHONE-LIST changed while the window stayed in front");
  await page.screenshot({ path: `${SHOTS}/notes-phone-list-dark.png` });
});

for (const theme of ["light", "dark"] as const) {
  test.describe(`phone strip (${theme})`, () => {
    test.use({ theme });

    test(`v0_36 unsaved typing raises the strip; Keep mine keeps it and the phone's text is in History (${theme})`, async ({ page }) => {
      const editor = await openNote(page);
      await countCalls(page);
      await typeThenPhoneEdit(page, editor, " DESK-TYPING", "PHONE-KEEP written on the phone");
      const strip = page.getByRole("status", { name: "Changed on your phone" });
      await expect(strip).toBeVisible();
      await expect(editor).toContainText("DESK-TYPING");
      await expect(editor).not.toContainText("PHONE-KEEP");
      await page.screenshot({ path: `${SHOTS}/notes-phone-strip-${theme}.png` });
      // The phone's text was kept at once, and nothing typed was saved over it meanwhile.
      await expect.poll(async () => (await calls(page)).checkpoints).toBeGreaterThan(0);
      await page.waitForTimeout(1000);
      expect((await calls(page)).updates).toBe(0);
      expect(await storedContent(page, NOTE_ID)).toContain("PHONE-KEEP");

      await strip.getByRole("button", { name: "Keep mine" }).click();
      await expect(strip).toHaveCount(0);
      // "Your next save wins."
      await expect.poll(async () => storedContent(page, NOTE_ID), { timeout: 3000 }).toContain("DESK-TYPING");
      await expect(editor).toContainText("DESK-TYPING");

      // The phone's words are in the History, labelled Phone.
      await page.getByTitle("Version history").click();
      const panel = page.getByRole("complementary", { name: "Version history" });
      await panel.getByText("Just now").first().click();
      const preview = page.getByLabel("Version content (read-only)");
      await expect(preview).toContainText("PHONE-KEEP written on the phone");
      await expect(panel.getByRole("button").filter({ hasText: "Just now" }).first()).toContainText("Phone");
      expect(await unhandledCommands(page)).toEqual([]);
    });
  });
}

test("v0_36 Load phone's version asks first; Cancel keeps the typing, OK loads the phone's text", async ({ page }) => {
  const editor = await openNote(page);
  await countCalls(page);
  await typeThenPhoneEdit(page, editor, " DESK-DISCARD", "PHONE-LOAD written on the phone");
  const strip = page.getByRole("status", { name: "Changed on your phone" });
  await expect(strip).toBeVisible();

  await strip.getByRole("button", { name: "Load phone's version" }).click();
  const dialog = page.getByRole("alertdialog");
  await expect(dialog).toContainText("Replace your unsaved text with the phone's version?");
  await page.screenshot({ path: `${SHOTS}/notes-phone-load-confirm-dark.png` });
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(strip).toBeVisible();
  await expect(editor).toContainText("DESK-DISCARD");

  await strip.getByRole("button", { name: "Load phone's version" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Load phone's version" }).click();
  await expect(strip).toHaveCount(0);
  await expect(editor).toContainText("PHONE-LOAD written on the phone");
  await expect(editor).not.toContainText("DESK-DISCARD");
  // Nothing of the discarded typing reaches the Vault.
  await page.waitForTimeout(1000);
  expect(await storedContent(page, NOTE_ID)).not.toContain("DESK-DISCARD");
  expect(await storedContent(page, NOTE_ID)).toContain("PHONE-LOAD");
  expect(await unhandledCommands(page)).toEqual([]);
});

test("v0_36 a phone edit arriving mid-restore doesn't reload or remount the editor early, and the restore's older save is refused", async ({ page }) => {
  const editor = await openNote(page);
  // The restore's final save takes a while, so the phone's write lands while it is busy.
  // (Follow-up to round 19: pinned with a gate instead of a 2.5 s delay — under load the delayed
  // save could run before the simulated phone write, and the restore then had nothing to refuse.
  // Every save waits until the phone write is in and the mid-restore checks have run.)
  const saveGate = await phoneFirstGate(page);
  await editor.click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type(" DRAFT-BEFORE-RESTORE");
  await page.getByTitle("Version history").click();
  const panel = page.getByRole("complementary", { name: "Version history" });
  await panel.getByText("3 h ago").click();
  await page.getByRole("button", { name: "Restore this version" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Restore" }).click();
  await expect(page.getByRole("dialog", { name: "Restoring a version" })).toBeVisible();
  await phoneEdit(page, NOTE_ID, "PHONE-MID-RESTORE");
  // While the restore is still busy: no strip, and no editor (the hidden one included,
  // hence textContent) has loaded the phone's text.
  await page.waitForTimeout(600);
  await expect(page.getByRole("dialog", { name: "Restoring a version" })).toBeVisible();
  // By attribute, not role: the editor sits hidden behind the version preview during a
  // restore, and a role query skips hidden elements.
  // A one-shot count: `toHaveCount(0)` would retry until the remount removed a strip.
  expect(await page.locator('[aria-label="Changed on your phone"]').count()).toBe(0);
  const texts = await page.locator(".ProseMirror").evaluateAll((els) => els.map((e) => e.textContent ?? ""));
  expect(texts.some((t) => t.includes("PHONE-MID-RESTORE"))).toBe(false);
  await saveGate.open(); // now the restore's save reaches the note

  // v0.36 review (P2-1): the restore's final save was typed on the older body, so Rust
  // refuses it: the restore stops, nothing of the draft is written over the phone's text,
  // and the editor (draft kept) offers the strip.
  await expect(page.getByText("Couldn't restore this version: the phone changed this note")).toBeVisible({ timeout: 8000 });
  expect(await storedContent(page, NOTE_ID)).toContain("PHONE-MID-RESTORE");
  expect(await storedContent(page, NOTE_ID)).not.toContain("DRAFT-BEFORE-RESTORE");
  await page.getByRole("button", { name: "Back to current" }).click();
  await expect(editor).toContainText("DRAFT-BEFORE-RESTORE");
  await expect(page.getByRole("status", { name: "Changed on your phone" })).toBeVisible();
  await expect(editor).toHaveAttribute("contenteditable", "true");
});

// --- v0.36 review fixes -----------------------------------------------------------------

const FIXED = new Date("2026-09-15T12:00:00Z").getTime();

async function typeAndWaitForSave(page: Page, editor: ReturnType<Page["locator"]>, typed: string) {
  await editor.click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type(typed);
  await expect.poll(async () => storedContent(page, NOTE_ID), { timeout: 3000 }).toContain(typed.trim());
}

test("v0_36 a phone restore back to the text the editor opened with still reloads (review P1-1)", async ({ page }) => {
  const editor = await openNote(page);
  const opened = await storedContent(page, NOTE_ID);
  await typeAndWaitForSave(page, editor, " DESK-MORE");
  // The phone restores the version holding the opened text: the same body, a new write.
  await page.evaluate(
    ([id, content]) => (window as unknown as MockWindow).__tesseract_mock.phoneEdit(id, { content }),
    [NOTE_ID, opened] as const,
  );
  await expect(editor).not.toContainText("DESK-MORE");
  await expect(editor).toContainText("nothing above release 0.9.0");
  // And typing now saves on top of the restored text, not over it with the old one.
  await editor.click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type(" after");
  await expect.poll(async () => storedContent(page, NOTE_ID), { timeout: 3000 }).toContain("hardware. after");
  expect(await storedContent(page, NOTE_ID)).not.toContain("DESK-MORE");
});

test("v0_36 a phone with a skewed clock is still followed (review P1-2)", async ({ page }) => {
  const editor = await openNote(page);
  // Two minutes fast: the push keeps the phone's clock.
  await phoneEdit(page, NOTE_ID, "PHONE-FAST clock", { modifiedAt: FIXED + 120_000 });
  await expect(editor).toContainText("PHONE-FAST clock");
  // Then a phone restore, stamped by the desktop's clock: smaller, and newer.
  await phoneEdit(page, NOTE_ID, "PHONE-RESTORED on the desktop clock", { modifiedAt: FIXED - 60_000 });
  await expect(editor).toContainText("PHONE-RESTORED on the desktop clock");
  // A desktop save stamped below the phone's clock still counts as the editor's own.
  await editor.click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type(" desk");
  await expect.poll(async () => storedContent(page, NOTE_ID), { timeout: 3000 }).toContain("PHONE-RESTORED on the desktop clock desk");
  await page.waitForTimeout(500);
  expect(await page.locator('[aria-label="Changed on your phone"]').count()).toBe(0);
});

test("v0_36 a pending autosave can't save older text over a phone edit the screen hasn't heard of yet (review P2-1)", async ({ page }) => {
  const editor = await openNote(page);
  await countCalls(page);
  await editor.click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type(" DESK-RACE");
  // The phone's write lands, but its event hasn't reached the screen: the autosave fires
  // with the editor's old base and Rust refuses it.
  await phoneEdit(page, NOTE_ID, "PHONE-RACE landed first", { announce: false });
  const strip = page.getByRole("status", { name: "Changed on your phone" });
  await expect(strip).toBeVisible({ timeout: NOTICE_WAIT });
  expect(await storedContent(page, NOTE_ID)).toContain("PHONE-RACE landed first");
  await expect(editor).toContainText("DESK-RACE");
  await expect.poll(async () => (await calls(page)).checkpoints).toBeGreaterThan(0);
  // Keep mine: now based on the phone's body, the typing saves.
  await strip.getByRole("button", { name: "Keep mine" }).click();
  await expect.poll(async () => storedContent(page, NOTE_ID), { timeout: 3000 }).toContain("DESK-RACE");
});

test("v0_36 Ctrl+Z after a reload doesn't bring the old text back (review P2-2)", async ({ page }) => {
  const editor = await openNote(page);
  await typeAndWaitForSave(page, editor, " MY-WORD");
  await countCalls(page);
  await phoneEdit(page, NOTE_ID, "PHONE-UNDO-SAFE text");
  await expect(editor).toContainText("PHONE-UNDO-SAFE text");
  // The reload put the phone's text in History too.
  await expect.poll(async () => (await calls(page)).checkpoints).toBeGreaterThan(0);
  await editor.click();
  await page.keyboard.press("Control+z");
  await page.keyboard.press("Control+z");
  await page.waitForTimeout(1000);
  expect(await storedContent(page, NOTE_ID)).toContain("PHONE-UNDO-SAFE text");
  await expect(editor).toContainText("PHONE-UNDO-SAFE text");
});

test("v0_36 a burst of phone events refreshes the Notes list once (review P2-3)", async ({ page }) => {
  await openNote(page);
  await page.evaluate(() => {
    const w = window as unknown as MockWindow & { __listCalls?: number };
    const list = w.__tesseract_mock.getCommand("list_objects")!;
    w.__listCalls = 0;
    w.__tesseract_mock.setCommand("list_objects", (a) => {
      if (a.objectType === "note") w.__listCalls = (w.__listCalls ?? 0) + 1;
      return list(a);
    });
  });
  const listCalls = () => page.evaluate(() => (window as unknown as { __listCalls?: number }).__listCalls ?? 0);
  await phoneEdit(page, OTHER_ID, "PHONE-ONE");
  await page.waitForTimeout(800);
  expect(await listCalls()).toBe(1);
  for (const n of [1, 2, 3, 4]) await phoneEdit(page, OTHER_ID, `PHONE-BURST ${n}`);
  await page.waitForTimeout(800);
  expect(await listCalls()).toBe(2);
  await expect(page.locator("aside").first()).toContainText("PHONE-BURST 4");
});

test("v0_36 a Canvas text card can't save over a phone edit; its typing is in History before the toast, and Keep mine saves it (review P3-3, re-check N3/N6)", async ({ page }) => {
  await open(page);
  await page.locator(".board-card").filter({ hasText: "Field notes" }).first().dblclick();
  const card = page.locator(".board-card").filter({ hasText: "They never named a folder" }).first();
  await card.waitFor();
  await card.dblclick();
  const pm = card.locator(".ProseMirror");
  await pm.waitFor();
  await page.keyboard.press("Control+End");
  const saveGate = await phoneFirstGate(page);
  await page.keyboard.type(" CARD-TYPING");
  await phoneEdit(page, "obj-note-field", "PHONE-CARD written on the phone", { announce: false });
  await saveGate.open(); // saves sent while typing reach the note after the phone edit
  const toast = page.getByText("Changed on your phone. The card shows the phone's text; your typing is in the note's history.");
  await expect(toast).toBeVisible({ timeout: 3000 });
  expect(await storedContent(page, "obj-note-field")).toContain("PHONE-CARD");
  expect(await storedContent(page, "obj-note-field")).not.toContain("CARD-TYPING");
  // N3: the typing is already a Desktop version, so closing the toast would lose nothing.
  expect((await versionsOf(page, "obj-note-field", "desktop")).some((c) => c.includes("CARD-TYPING"))).toBe(true);
  // N6: one toast, however the card closed.
  await page.waitForTimeout(800);
  expect(await page.getByText("Changed on your phone. The card shows").count()).toBe(1);
  await expect(page.locator(".board-card").filter({ hasText: "PHONE-CARD written on the phone" }).first()).toBeVisible();
  await page.screenshot({ path: `${SHOTS}/canvas-card-phone-toast-dark.png` });
  await page.getByRole("button", { name: "Keep mine" }).click();
  await expect.poll(async () => storedContent(page, "obj-note-field"), { timeout: 3000 }).toContain("CARD-TYPING");
});

// Fix round 21 (review r20, P2-1; ADR-0055 Amendment 7): the phone's edit was never shown (no strip),
// so the keep after the refused save may not replace it — the phone's text stays the note and the
// typing is kept as unsaved typing in History. (Before: the typing replaced the unseen text.)
test("v0_36 leaving a note before its refused save: an unseen phone edit stays, the typing goes to History (Amendment 7)", async ({ page }) => {
  const editor = await openNote(page);
  await editor.click();
  await page.keyboard.press("Control+End");
  const saveGate = await phoneFirstGate(page);
  await page.keyboard.type(" DESK-LEAVE");
  await phoneEdit(page, NOTE_ID, "PHONE-LEAVE written on the phone", { announce: false });
  await saveGate.open(); // saves sent while typing reach the note after the phone edit
  // Straight to another note, before the autosave: the unmount flush is refused.
  await page.locator("aside").first().getByText("Cosine similarity over raw").first().click();
  await expect.poll(async () => (await versionsOf(page, NOTE_ID, "desktop")).some((c) => c.includes("DESK-LEAVE")), { timeout: 3000 }).toBe(true);
  expect(await storedContent(page, NOTE_ID)).toContain("PHONE-LEAVE");
  expect(await storedContent(page, NOTE_ID)).not.toContain("DESK-LEAVE");
  await expect(page.getByText("Saved your typing over the phone's change")).toHaveCount(0);
});

test("v0_36 a phone dismissing an insight refreshes the desktop's Insights screen (review P3-2)", async ({ page }) => {
  await open(page);
  await rail(page, "Insights");
  await page.waitForTimeout(500);
  const counts = await page.evaluate(() => {
    const w = window as unknown as MockWindow & { __insightLists?: number };
    const list = w.__tesseract_mock.getCommand("list_insights")!;
    w.__insightLists = 0;
    w.__tesseract_mock.setCommand("list_insights", (a) => {
      w.__insightLists = (w.__insightLists ?? 0) + 1;
      return list(a);
    });
    const pending = list({}) as { id: string }[];
    // What the phone's `POST /insights/:id/dismiss` does, then the event Rust sends.
    w.__tesseract_mock.getCommand("dismiss_insight")!({ id: pending[0].id });
    (w.__tesseract_mock as unknown as { emit: (e: string, p: unknown) => void }).emit("insights-changed", pending[0].id);
    return pending.length;
  });
  expect(counts).toBeGreaterThan(0);
  await expect
    .poll(() => page.evaluate(() => (window as unknown as { __insightLists?: number }).__insightLists ?? 0), { timeout: 3000 })
    .toBeGreaterThan(0);
});

// --- v0.36 re-check fixes and the reload signal (round 2) ------------------------------------

/** The bodies of a note's versions with this source label, newest first. */
async function versionsOf(page: Page, id: string, source: string): Promise<string[]> {
  return page.evaluate(
    ([id, source]) => {
      const w = window as unknown as MockWindow;
      const list = w.__tesseract_mock.getCommand("list_note_versions")!({ id }) as { id: string; source: string }[];
      return list
        .filter((v) => v.source === source)
        .map((v) => (w.__tesseract_mock.getCommand("get_note_version")!({ id, versionId: v.id }) as { content: string }).content);
    },
    [id, source] as const,
  );
}

test("v0_36 a refused autosave, then leaving the note: the typing is saved, the phone's text is in History (re-check N1, Amendment 5a)", async ({ page }) => {
  const editor = await openNote(page);
  await editor.click();
  await page.keyboard.press("Control+End");
  const saveGate = await phoneFirstGate(page);
  await page.keyboard.type(" DESK-AFTER-REFUSAL");
  await phoneEdit(page, NOTE_ID, "PHONE-N1 written on the phone", { announce: false });
  await saveGate.open(); // saves sent while typing reach the note after the phone edit
  // The autosave fires, is refused, and raises the strip: the held save is spent.
  await expect(page.getByRole("status", { name: "Changed on your phone" })).toBeVisible({ timeout: NOTICE_WAIT });
  // The user ignores the strip and opens another note.
  await page.locator("aside").first().getByText("Cosine similarity over raw").first().click();
  await expect.poll(async () => storedContent(page, NOTE_ID), { timeout: 3000 }).toContain("DESK-AFTER-REFUSAL");
  expect((await versionsOf(page, NOTE_ID, "phone")).some((c) => c.includes("PHONE-N1"))).toBe(true);
});

test("v0_36 pinning the open note while typing raises no strip (re-check N2)", async ({ page }) => {
  const editor = await openNote(page);
  await editor.click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type(" TYPING-WHILE-PINNING");
  // Within the autosave wait: the pin is a PATCH that stamps a new `modifiedAt`.
  await page.locator("aside").first().getByTitle("Pin to top").first().click();
  await page.waitForTimeout(1200);
  expect(await page.locator('[aria-label="Changed on your phone"]').count()).toBe(0);
  await expect.poll(async () => storedContent(page, NOTE_ID), { timeout: 3000 }).toContain("TYPING-WHILE-PINNING");
});

const HIGHLIGHT = "tesseract-phone-edit";
const GLOW_TOTAL = 1.5 * 650 + 1575 + 450;
const highlightOn = (page: Page) =>
  page.evaluate((name) => (CSS as unknown as { highlights: Map<string, unknown> }).highlights.has(name), HIGHLIGHT);
/** The glow's keyframes, read off the editor root's running animation. */
const glowOpacities = (page: Page) =>
  page.evaluate(() =>
    document
      .querySelector(".ProseMirror")!
      .getAnimations()
      .flatMap((a) => (a.effect as KeyframeEffect).getKeyframes())
      .map((k) => Number((k as unknown as Record<string, string>)["--tesseract-phone-edit-highlight-opacity"])),
  );

for (const theme of ["light", "dark"] as const) {
  test.describe(`reload signal (${theme})`, () => {
    test.use({ theme });

    test(`v0_36 a clean reload says "Updated from your phone" and the changed text glows, then clears (${theme})`, async ({ page }) => {
      const editor = await openNote(page);
      await phoneEdit(page, NOTE_ID, "PHONE-GLOW written on the train");
      await expect(editor).toContainText("PHONE-GLOW written on the train");
      await expect(page.getByText("Updated from your phone")).toBeVisible();
      expect(await highlightOn(page)).toBe(true);
      expect(await glowOpacities(page)).toEqual([0, 0.45, 0, 0.45, 0.45, 0]);
      // Near the first pulse's peak (650 ms × 0.5), so the picture shows the glow.
      await page.waitForTimeout(300);
      await page.screenshot({ path: `${SHOTS}/notes-phone-reload-glow-${theme}.png` });
      // Re-check 2 (R7): the link is used while the toast is surely up (8 s), not after the glow.
      await page.getByRole("button", { name: "Show history" }).click();
      await expect(page.getByRole("complementary", { name: "Version history" })).toBeVisible();
      await page.waitForTimeout(GLOW_TOTAL + 400);
      expect(await highlightOn(page)).toBe(false);
    });
  });
}

test("v0_36 with reduced motion the glow holds without pulsing; a click or a key clears it early", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  const editor = await openNote(page);
  await phoneEdit(page, NOTE_ID, "PHONE-STILL written on the train");
  await expect(editor).toContainText("PHONE-STILL");
  expect(await highlightOn(page)).toBe(true);
  expect(await glowOpacities(page)).toEqual([0.45, 0.45, 0]);
  await editor.click();
  expect(await highlightOn(page)).toBe(false);
  // And a key: another reload, then a keypress (the editor already has focus).
  await phoneEdit(page, NOTE_ID, "PHONE-STILL again");
  await expect(editor).toContainText("PHONE-STILL again");
  expect(await highlightOn(page)).toBe(true);
  await page.keyboard.press("ArrowLeft");
  expect(await highlightOn(page)).toBe(false);
});

test("v0_36 typing while a card's refusal is handled raises no second toast (re-check N6)", async ({ page }) => {
  await open(page);
  await page.locator(".board-card").filter({ hasText: "Field notes" }).first().dblclick();
  const card = page.locator(".board-card").filter({ hasText: "They never named a folder" }).first();
  await card.waitFor();
  await card.dblclick();
  await card.locator(".ProseMirror").waitFor();
  // A slow checkpoint keeps the refusal busy for a while.
  await page.evaluate(() => {
    const w = window as unknown as MockWindow;
    const checkpoint = w.__tesseract_mock.getCommand("checkpoint_note_version")!;
    w.__tesseract_mock.setCommand("checkpoint_note_version", (a) => new Promise((r) => setTimeout(() => r(checkpoint(a)), 900)));
  });
  await page.keyboard.press("Control+End");
  const saveGate = await phoneFirstGate(page);
  await page.keyboard.type(" FIRST");
  await phoneEdit(page, "obj-note-field", "PHONE-N6 written on the phone", { announce: false });
  await saveGate.open(); // saves sent while typing reach the note after the phone edit
  await page.waitForTimeout(750); // the autosave has fired and been refused
  await page.keyboard.type(" SECOND");
  await page.waitForTimeout(2500);
  expect(await page.getByText("Changed on your phone. The card shows").count()).toBe(1);
  expect(await storedContent(page, "obj-note-field")).toContain("PHONE-N6");
});

test("v0_36 if Rust can't take the typing on leaving, it goes to the clipboard, with a toast that stays (re-check N5)", async ({ page }) => {
  const editor = await openNote(page);
  await page.evaluate(() => {
    const w = window as unknown as MockWindow;
    w.__tesseract_mock.setCommand("keep_desktop_typing", () => {
      throw new Error("disk full");
    });
    // Fix round 5: a failed keep first tries a draft version; the clipboard is the last resort.
    w.__tesseract_mock.setCommand("record_draft_version", () => {
      throw new Error("disk full");
    });
  });
  await editor.click();
  await page.keyboard.press("Control+End");
  const saveGate = await phoneFirstGate(page);
  await page.keyboard.type(" DESK-CLIPBOARD");
  await phoneEdit(page, NOTE_ID, "PHONE-N5 written on the phone", { announce: false });
  await saveGate.open(); // saves sent while typing reach the note after the phone edit
  await page.locator("aside").first().getByText("Cosine similarity over raw").first().click();
  await expect(page.getByText("Couldn't keep your typing (")).toBeVisible({ timeout: 3000 });
  await expect(page.getByText("It's on the clipboard")).toBeVisible();
  const clip = await page.evaluate(
    () => (window as unknown as { __tesseract_mock: { getCommand: (c: string) => (a: unknown) => unknown } }).__tesseract_mock.getCommand("plugin:clipboard-manager|read_text")({}) as string,
  );
  expect(clip).toContain("DESK-CLIPBOARD");
});

// --- v0.36 re-check 2 fixes (round 3) ----------------------------------------------------------

/** Record every Tauri invoke the app makes from now on (command names, in order). */
async function recordInvokes(page: Page) {
  await page.evaluate(() => {
    const w = window as unknown as { __TAURI_INTERNALS__: { invoke: (cmd: string, args?: unknown) => unknown }; __invokes?: string[] };
    const real = w.__TAURI_INTERNALS__.invoke.bind(w.__TAURI_INTERNALS__);
    w.__invokes = [];
    w.__TAURI_INTERNALS__.invoke = (cmd: string, args?: unknown) => {
      w.__invokes!.push(cmd);
      return real(cmd, args);
    };
  });
}

test("v0_36 a save flushed on beforeunload sends its IPC without waiting a task (re-check 2 R1)", async ({ page }) => {
  const editor = await openNote(page);
  await editor.click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type(" QUIT-FLUSH");
  await recordInvokes(page);
  const sent = await page.evaluate(async () => {
    window.dispatchEvent(new Event("beforeunload"));
    // Microtasks only: a page being torn down gets no later task.
    for (let i = 0; i < 200; i++) await Promise.resolve();
    return (window as unknown as { __invokes: string[] }).__invokes;
  });
  expect(sent).toContain("update_object");
});

test("v0_36 leaving with the strip up on beforeunload sends one call at once (re-check 2 R1, Amendment 5a)", async ({ page }) => {
  const editor = await openNote(page);
  await editor.click();
  await page.keyboard.press("Control+End");
  const saveGate = await phoneFirstGate(page);
  await page.keyboard.type(" QUIT-STRIP");
  await phoneEdit(page, NOTE_ID, "PHONE-QUIT written on the phone", { announce: false });
  await saveGate.open(); // saves sent while typing reach the note after the phone edit
  await expect(page.getByRole("status", { name: "Changed on your phone" })).toBeVisible({ timeout: NOTICE_WAIT });
  await recordInvokes(page);
  const sent = await page.evaluate(() => {
    window.dispatchEvent(new Event("beforeunload"));
    // Not even a microtask: the call is made inside the handler.
    return (window as unknown as { __invokes: string[] }).__invokes.slice();
  });
  expect(sent).toEqual(["keep_desktop_typing"]);
  await expect.poll(async () => storedContent(page, NOTE_ID), { timeout: 3000 }).toContain("QUIT-STRIP");
  expect((await versionsOf(page, NOTE_ID, "phone")).some((c) => c.includes("PHONE-QUIT"))).toBe(true);
});

test("v0_36 the strip clears with unsaved typing: the typing is saved, even when leaving at once (re-check 2 R2)", async ({ page }) => {
  const editor = await openNote(page);
  const opened = await storedContent(page, NOTE_ID);
  await editor.click();
  await page.keyboard.press("Control+End");
  const saveGate = await phoneFirstGate(page);
  await page.keyboard.type(" DESK-R2");
  await phoneEdit(page, NOTE_ID, "PHONE-R2 written on the phone", { announce: false });
  await saveGate.open(); // saves sent while typing reach the note after the phone edit
  const strip = page.getByRole("status", { name: "Changed on your phone" });
  await expect(strip).toBeVisible({ timeout: NOTICE_WAIT });
  // The phone goes back to the text this typing was based on: the strip comes down.
  await page.evaluate(
    ([id, content]) => (window as unknown as MockWindow).__tesseract_mock.phoneEdit(id, { content }),
    [NOTE_ID, opened] as const,
  );
  await expect(strip).toHaveCount(0);
  await page.locator("aside").first().getByText("Cosine similarity over raw").first().click();
  await expect.poll(async () => storedContent(page, NOTE_ID), { timeout: 3000 }).toContain("DESK-R2");
});

test("v0_36 a refused save that settles after leaving doesn't overwrite the newer typing kept on leave (re-check 2 R3)", async ({ page }) => {
  const editor = await openNote(page);
  // Saves run at once but answer late, as an IPC queued behind others would.
  await page.evaluate(() => {
    const w = window as unknown as MockWindow;
    const update = w.__tesseract_mock.getCommand("update_object")!;
    w.__tesseract_mock.setCommand("update_object", (a) => {
      let out: unknown;
      let err: unknown;
      try {
        out = update(a);
      } catch (e) {
        err = e;
      }
      return new Promise((resolve, reject) => setTimeout(() => (err ? reject(err as Error) : resolve(out)), 1500));
    });
  });
  await editor.click();
  await page.keyboard.press("Control+End");
  const saveGate = await phoneFirstGate(page);
  await page.keyboard.type(" R3-FIRST");
  await phoneEdit(page, NOTE_ID, "PHONE-R3 written on the phone", { announce: false });
  await saveGate.open(); // saves sent while typing reach the note after the phone edit
  await page.waitForTimeout(800); // the autosave has run (refused), its answer still on the way
  // The event arrives: the strip goes up while that save is still unanswered.
  await page.evaluate(() =>
    (window as unknown as { __tesseract_mock: { emit: (e: string, p: unknown) => void } }).__tesseract_mock.emit("objects-changed", {
      ids: ["obj-note-review"],
    }),
  );
  await expect(page.getByRole("status", { name: "Changed on your phone" })).toBeVisible({ timeout: NOTICE_WAIT });
  await page.keyboard.type(" R3-SECOND");
  await page.locator("aside").first().getByText("Cosine similarity over raw").first().click();
  await expect.poll(async () => storedContent(page, NOTE_ID), { timeout: 3000 }).toContain("R3-SECOND");
  await page.waitForTimeout(2000); // the late refusal lands
  expect(await storedContent(page, NOTE_ID)).toContain("R3-FIRST R3-SECOND");
});

test("v0_36 Show history opens the note the phone changed, even after switching notes (re-check 2 R7)", async ({ page }) => {
  const editor = await openNote(page);
  await phoneEdit(page, NOTE_ID, "PHONE-R7 written on the train");
  await expect(editor).toContainText("PHONE-R7");
  await page.locator("aside").first().getByText("Cosine similarity over raw").first().click();
  await expect(page.locator(".ProseMirror").first()).toContainText("Subtract the mean");
  await page.getByRole("button", { name: "Show history" }).click();
  await expect(page.getByRole("complementary", { name: "Version history" })).toBeVisible();
  await expect(page.locator(".ProseMirror").first()).toContainText("PHONE-R7");
});

test("v0_36 a Toolbar change ends the glow (re-check 2 R8)", async ({ page }) => {
  const editor = await openNote(page);
  await phoneEdit(page, NOTE_ID, "PHONE-R8 written on the train");
  await expect(editor).toContainText("PHONE-R8");
  expect(await highlightOn(page)).toBe(true);
  await page.getByTitle("Bullet list").first().click();
  expect(await highlightOn(page)).toBe(false);
});

// Round 23 device run: Bold with only a caret changes the stored marks, not the text, and
// left the glow on.
test("v0_36 a Toolbar mark button with only a caret ends the glow too", async ({ page }) => {
  const editor = await openNote(page);
  await phoneEdit(page, NOTE_ID, "PHONE-BOLD written on the train");
  await expect(editor).toContainText("PHONE-BOLD");
  expect(await highlightOn(page)).toBe(true);
  const empty = await page.evaluate(() => window.getSelection()?.isCollapsed ?? true);
  expect(empty).toBe(true);
  await page.getByTitle(/^Bold/).first().click();
  expect(await highlightOn(page)).toBe(false);
});

test("v0_36 a card's refused typing shows in the note's History as Unsaved typing (Amendment 5b)", async ({ page }) => {
  await open(page);
  await page.locator(".board-card").filter({ hasText: "Field notes" }).first().dblclick();
  const card = page.locator(".board-card").filter({ hasText: "They never named a folder" }).first();
  await card.waitFor();
  await card.dblclick();
  await card.locator(".ProseMirror").waitFor();
  await page.keyboard.press("Control+End");
  const saveGate = await phoneFirstGate(page);
  await page.keyboard.type(" CARD-DRAFT");
  await phoneEdit(page, "obj-note-field", "PHONE-DRAFT written on the phone", { announce: false });
  await saveGate.open(); // saves sent while typing reach the note after the phone edit
  await expect(page.getByText("Changed on your phone. The card shows")).toBeVisible({ timeout: 3000 });
  const drafts = await page.evaluate(() => {
    const w = window as unknown as MockWindow;
    return (w.__tesseract_mock.getCommand("list_note_versions")!({ id: "obj-note-field" }) as { isDraft?: boolean }[]).filter(
      (v) => v.isDraft,
    ).length;
  });
  expect(drafts).toBe(1);
  await rail(page, "Notes");
  await page.locator("aside").first().getByText("PHONE-DRAFT").first().click();
  await page.getByTitle("Version history").click();
  const panel = page.getByRole("complementary", { name: "Version history" });
  await expect(panel.getByText("Unsaved typing")).toBeVisible();
  await page.screenshot({ path: `${SHOTS}/notes-history-unsaved-typing-dark.png` });
});

test("v0_36 if the card's typing can't go to History, it goes to the clipboard and the toast can't be closed (re-check 2 R5)", async ({ page }) => {
  await open(page);
  await page.evaluate(() => {
    const w = window as unknown as MockWindow;
    w.__tesseract_mock.setCommand("record_draft_version", () => {
      throw new Error("disk full");
    });
  });
  await page.locator(".board-card").filter({ hasText: "Field notes" }).first().dblclick();
  const card = page.locator(".board-card").filter({ hasText: "They never named a folder" }).first();
  await card.waitFor();
  await card.dblclick();
  await card.locator(".ProseMirror").waitFor();
  await page.keyboard.press("Control+End");
  const saveGate = await phoneFirstGate(page);
  await page.keyboard.type(" CARD-CLIP");
  await phoneEdit(page, "obj-note-field", "PHONE-R5 written on the phone", { announce: false });
  await saveGate.open(); // saves sent while typing reach the note after the phone edit
  const toast = page.locator("[data-sonner-toast]").filter({ hasText: "your typing is on the clipboard" });
  await expect(toast).toBeVisible({ timeout: 3000 });
  await expect(toast.locator("[data-close-button]")).toHaveCount(0);
  const clip = await page.evaluate(
    () => (window as unknown as { __tesseract_mock: { getCommand: (c: string) => (a: unknown) => unknown } }).__tesseract_mock.getCommand("plugin:clipboard-manager|read_text")({}) as string,
  );
  expect(clip).toContain("CARD-CLIP");
});

test("v0_36 a markdown note on a canvas isn't edited inline (re-check 2 R6)", async ({ page }) => {
  await open(page);
  // Make the card's note a markdown note, as an imported one would be.
  await page.evaluate(() => {
    const w = window as unknown as MockWindow;
    w.__tesseract_mock.getCommand("update_object")!({ id: "obj-note-field", patch: { contentFormat: "markdown", content: "They never named a folder. A **markdown** body." } });
  });
  await page.locator(".board-card").filter({ hasText: "Field notes" }).first().dblclick();
  const card = page.locator(".board-card").filter({ hasText: "They never named a folder" }).first();
  await card.waitFor();
  await card.locator(".inline-note").click();
  await page.waitForTimeout(300);
  expect(await card.locator(".ProseMirror").count()).toBe(0);
});

// --- v0.36 fix round 4 (device run 2026-11-19) -------------------------------------------------

test("v0_36 after leaving with the strip up, reopening the note shows the typing that was saved (device run bug 1)", async ({ page }) => {
  const editor = await openNote(page);
  await editor.click();
  await page.keyboard.press("Control+End");
  const saveGate = await phoneFirstGate(page);
  await page.keyboard.type(" DESK-REOPEN");
  // The phone's edit is announced while the typing is unsaved: the strip comes up.
  await phoneEdit(page, NOTE_ID, "PHONE-REOPEN written on the phone");
  await saveGate.open(); // saves sent while typing reach the note after the phone edit
  await expect(page.getByRole("status", { name: "Changed on your phone" })).toBeVisible({ timeout: NOTICE_WAIT });
  await page.locator("aside").first().getByText("Cosine similarity over raw").first().click();
  await expect.poll(async () => storedContent(page, NOTE_ID), { timeout: 3000 }).toContain("DESK-REOPEN");
  // Back to the note: the editor must show what is stored, not the phone's cached text.
  await page.locator("aside").first().getByText("DESK-REOPEN", { exact: false }).first().click();
  const reopened = page.locator(".ProseMirror").first();
  await expect(reopened).toContainText("DESK-REOPEN");
  await expect(reopened).not.toContainText("PHONE-REOPEN");
  // And the Notes list row shows it too.
  await expect(page.locator("aside").first()).not.toContainText("PHONE-REOPEN written");
});

/** Log the order in which saves and the close's finish reach "Rust". */
async function orderLog(page: Page) {
  await page.evaluate(() => {
    const w = window as unknown as MockWindow & { __order?: string[] };
    w.__order = [];
    for (const cmd of ["update_object", "keep_desktop_typing", "finish_close"]) {
      const real = w.__tesseract_mock.getCommand(cmd)!;
      w.__tesseract_mock.setCommand(cmd, (a) => {
        w.__order!.push(cmd);
        return real(a);
      });
    }
  });
}
const order = (page: Page) => page.evaluate(() => (window as unknown as { __order: string[] }).__order.slice());
/** ✕ / tray Quit / the updater's restart, through the mock's copy of Rust's close queue
 *  (fix round 13: one close at a time; each gets its seq when it starts). */
const requestClose = (page: Page, mode: "close" | "hide" | "quit" | "restart") =>
  page.evaluate(
    (mode) => (window as unknown as { __tesseract_mock: { requestClose: (m: string) => void } }).__tesseract_mock.requestClose(mode),
    mode,
  );

for (const mode of ["close", "hide", "quit"] as const) {
  test(`v0_36 a word typed just before closing (${mode}) is saved before the close finishes (device run bug 2)`, async ({ page }) => {
    const editor = await openNote(page);
    await orderLog(page);
    await editor.click();
    await page.keyboard.press("Control+End");
    await page.keyboard.type(" CLOSE-WORD");
    await requestClose(page, mode); // well inside the 600 ms autosave wait
    await expect.poll(async () => order(page), { timeout: 3000 }).toContain("finish_close");
    const seen = await order(page);
    expect(seen.indexOf("update_object")).toBeGreaterThanOrEqual(0);
    expect(seen.indexOf("update_object")).toBeLessThan(seen.indexOf("finish_close"));
    expect(await storedContent(page, NOTE_ID)).toContain("CLOSE-WORD");
    // Fix round 5 (review r4, P3-6): the modes differ. A hide leaves the editor on screen and
    // editable; a close or quit leaves it read-only (the window is going).
    await expect(editor).toHaveAttribute("contenteditable", mode === "hide" ? "true" : "false");
  });
}

test("v0_36 closing with the strip up keeps the typing over the phone's change before the close finishes (device run bug 3)", async ({ page }) => {
  const editor = await openNote(page);
  await editor.click();
  await page.keyboard.press("Control+End");
  const saveGate = await phoneFirstGate(page);
  await page.keyboard.type(" CLOSE-STRIP");
  await phoneEdit(page, NOTE_ID, "PHONE-CLOSE written on the phone");
  await saveGate.open(); // saves sent while typing reach the note after the phone edit
  await expect(page.getByRole("status", { name: "Changed on your phone" })).toBeVisible({ timeout: NOTICE_WAIT });
  await orderLog(page);
  await requestClose(page, "close");
  await expect.poll(async () => order(page), { timeout: 3000 }).toContain("finish_close");
  const seen = await order(page);
  expect(seen.indexOf("keep_desktop_typing")).toBeGreaterThanOrEqual(0);
  expect(seen.indexOf("keep_desktop_typing")).toBeLessThan(seen.indexOf("finish_close"));
  expect(await storedContent(page, NOTE_ID)).toContain("CLOSE-STRIP");
  expect((await versionsOf(page, NOTE_ID, "phone")).some((c) => c.includes("PHONE-CLOSE"))).toBe(true);
});

test("v0_36 a close with nothing unsaved finishes at once, and a refused save on close still keeps the typing", async ({ page }) => {
  const editor = await openNote(page);
  await orderLog(page);
  // A hide, so the editor stays editable for the second half (a close leaves it read-only).
  await requestClose(page, "hide");
  await expect.poll(async () => order(page), { timeout: 1000 }).toEqual(["finish_close"]);
  // Now the race: typing, the phone writes (not yet announced), then ✕ at once.
  await editor.click();
  await page.keyboard.press("Control+End");
  const saveGate = await phoneFirstGate(page);
  await page.keyboard.type(" CLOSE-RACE");
  await phoneEdit(page, NOTE_ID, "PHONE-CLOSE-RACE", { announce: false });
  await saveGate.open(); // saves sent while typing reach the note after the phone edit
  await requestClose(page, "close");
  await expect.poll(async () => (await order(page)).filter((c) => c === "finish_close").length, { timeout: 3000 }).toBe(2);
  expect(await storedContent(page, NOTE_ID)).toContain("CLOSE-RACE");
  expect((await versionsOf(page, NOTE_ID, "phone")).some((c) => c.includes("PHONE-CLOSE-RACE"))).toBe(true);
});

test("v0_36 a Canvas card's last keystrokes are saved before a close finishes", async ({ page }) => {
  await open(page);
  await page.locator(".board-card").filter({ hasText: "Field notes" }).first().dblclick();
  const card = page.locator(".board-card").filter({ hasText: "They never named a folder" }).first();
  await card.waitFor();
  await card.dblclick();
  await card.locator(".ProseMirror").waitFor();
  await orderLog(page);
  await page.keyboard.press("Control+End");
  await page.keyboard.type(" CARD-CLOSE");
  await requestClose(page, "quit");
  await expect.poll(async () => order(page), { timeout: 3000 }).toContain("finish_close");
  const seen = await order(page);
  expect(seen.indexOf("update_object")).toBeLessThan(seen.indexOf("finish_close"));
  expect(await storedContent(page, "obj-note-field")).toContain("CARD-CLOSE");
});

// --- v0.36 fix round 5 (Terra review + re-check 2026-11-21, review r4, ADR-0055 Amendment 6) ---

/** Saves run at once in "Rust" but answer late, as an IPC queued behind others would. */
async function lateAnswers(page: Page, cmd: string, ms: number) {
  await page.evaluate(
    ([cmd, ms]) => {
      const w = window as unknown as MockWindow;
      const real = w.__tesseract_mock.getCommand(cmd)!;
      w.__tesseract_mock.setCommand(cmd, (a) => {
        let out: unknown;
        let err: unknown;
        try {
          out = real(a);
        } catch (e) {
          err = e;
        }
        return new Promise((resolve, reject) => setTimeout(() => (err ? reject(err as Error) : resolve(out)), ms));
      });
    },
    [cmd, ms] as const,
  );
}

test("v0_36 an older queued save can't overwrite the typing kept on leaving (Terra P1)", async ({ page }) => {
  const editor = await openNote(page);
  await lateAnswers(page, "update_object", 2000);
  await editor.click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type(" Q-ONE");
  await page.waitForTimeout(800); // save 1 sent, its answer 2 s away
  await page.keyboard.type(" Q-TWO");
  await page.waitForTimeout(800); // save 2 queued behind it, holding "… Q-ONE Q-TWO"
  await page.keyboard.type(" Q-THREE");
  await phoneEdit(page, NOTE_ID, "PHONE-Q written on the phone");
  await expect(page.getByRole("status", { name: "Changed on your phone" })).toBeVisible({ timeout: NOTICE_WAIT });
  await page.locator("aside").first().getByText("Cosine similarity over raw").first().click();
  // Long enough for both queued saves to have had their turn.
  await page.waitForTimeout(3500);
  expect(await storedContent(page, NOTE_ID)).toContain("Q-ONE Q-TWO Q-THREE");
});

test("v0_36 Keep mine doesn't overwrite a second phone edit landing during the checkpoint (Terra P1)", async ({ page }) => {
  const editor = await openNote(page);
  await editor.click();
  await page.keyboard.press("Control+End");
  const saveGate = await phoneFirstGate(page);
  await page.keyboard.type(" KEEP-RACE");
  await phoneEdit(page, NOTE_ID, "PHONE-ONE written first");
  await saveGate.open(); // saves sent while typing reach the note after the phone edit
  const strip = page.getByRole("status", { name: "Changed on your phone" });
  await expect(strip).toBeVisible({ timeout: NOTICE_WAIT });
  // The next checkpoint (Keep mine's) is followed at once by a second, unannounced phone edit.
  await page.evaluate(
    ([id, second]) => {
      const w = window as unknown as MockWindow;
      const real = w.__tesseract_mock.getCommand("checkpoint_note_version")!;
      let armed = true;
      w.__tesseract_mock.setCommand("checkpoint_note_version", (a) => {
        const out = real(a);
        if (armed) {
          armed = false;
          w.__tesseract_mock.phoneEdit(id, { content: second }, { announce: false });
        }
        return out;
      });
    },
    [NOTE_ID, doc("PHONE-TWO written second")] as const,
  );
  await strip.getByRole("button", { name: "Keep mine" }).click();
  // The save is refused against the text the user chose about, and the strip offers the new one.
  await expect.poll(async () => storedContent(page, NOTE_ID), { timeout: 3000 }).toContain("PHONE-TWO");
  await page.waitForTimeout(800);
  expect(await storedContent(page, NOTE_ID)).not.toContain("KEEP-RACE");
  await expect(strip).toBeVisible();
  await expect.poll(async () => (await versionsOf(page, NOTE_ID, "phone")).some((c) => c.includes("PHONE-TWO"))).toBe(true);
});

test("v0_36 a failed keep on hide changes nothing on screen: strip up, typing unsaved, kept as a draft (Terra P1)", async ({ page }) => {
  const editor = await openNote(page);
  await page.evaluate(() => {
    const w = window as unknown as MockWindow;
    w.__tesseract_mock.setCommand("keep_desktop_typing", () => {
      throw new Error("disk full");
    });
  });
  await editor.click();
  await page.keyboard.press("Control+End");
  const saveGate = await phoneFirstGate(page);
  await page.keyboard.type(" DESK-HF");
  await phoneEdit(page, NOTE_ID, "PHONE-HF written on the phone");
  await saveGate.open(); // saves sent while typing reach the note after the phone edit
  const strip = page.getByRole("status", { name: "Changed on your phone" });
  await expect(strip).toBeVisible({ timeout: NOTICE_WAIT });
  await orderLog(page);
  await requestClose(page, "hide");
  await expect.poll(async () => order(page), { timeout: 3000 }).toContain("finish_close");
  await expect(strip).toBeVisible();
  await expect(editor).toContainText("DESK-HF");
  await expect(editor).toHaveAttribute("contenteditable", "true");
  expect(await storedContent(page, NOTE_ID)).toContain("PHONE-HF");
  expect((await versionsOf(page, NOTE_ID, "desktop")).some((c) => c.includes("DESK-HF"))).toBe(true);
  // Still unsaved: leaving now tries again (and, with keep still failing, keeps the draft).
  await expect(page.getByText("It's in the note's history as Unsaved typing")).toBeVisible();
});

// Fix round 20 (review r19): the keep after an unmounted refusal is conditional on the body it
// reads first; when that read fails it isn't sent blind — the typing is kept as unsaved typing in
// History instead, and the phone's text stays the note.
test("v0_36 a refused save after leaving keeps the typing even when the stored row can't be read (re-check P1-2)", async ({ page }) => {
  const editor = await openNote(page);
  await page.evaluate(() => {
    const w = window as unknown as MockWindow;
    w.__tesseract_mock.setCommand("get_object", () => {
      throw new Error("read failed");
    });
  });
  await lateAnswers(page, "update_object", 1200);
  await editor.click();
  await page.keyboard.press("Control+End");
  const saveGate = await phoneFirstGate(page);
  await page.keyboard.type(" READ-FAIL");
  await phoneEdit(page, NOTE_ID, "PHONE-RF from the phone", { announce: false });
  await saveGate.open(); // saves sent while typing reach the note after the phone edit
  await page.waitForTimeout(700); // the autosave ran and was refused; its answer is late
  await page.locator("aside").first().getByText("Cosine similarity over raw").first().click();
  await page.waitForTimeout(3500);
  const stored = await page.evaluate(
    (id) =>
      (
        (window as unknown as { __tesseract_mock: { getCommand: (c: string) => (a: unknown) => unknown } }).__tesseract_mock.getCommand(
          "list_objects",
        )({ objectType: "note" }) as { id: string; content: string }[]
      ).find((o) => o.id === id)!.content,
    NOTE_ID,
  );
  expect(stored).toContain("PHONE-RF");
  expect((await versionsOf(page, NOTE_ID, "desktop")).some((c) => c.includes("READ-FAIL"))).toBe(true);
});

test("v0_36 a phone edit ignored during a restore is looked at again when the restore fails (re-check P2)", async ({ page }) => {
  const editor = await openNote(page);
  await page.evaluate(() => {
    const w = window as unknown as MockWindow;
    const update = w.__tesseract_mock.getCommand("update_object")!;
    w.__tesseract_mock.setCommand("update_object", (a) =>
      new Promise((resolve, reject) =>
        setTimeout(() => {
          // The restore's final save fails for a reason of its own (not the phone).
          if ((a.patch as { content?: string }).content?.includes("DRAFT-R")) reject(new Error("disk full"));
          else resolve(update(a));
        }, 1500),
      ),
    );
  });
  await editor.click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type(" DRAFT-R");
  await page.getByTitle("Version history").click();
  const panel = page.getByRole("complementary", { name: "Version history" });
  await panel.getByText("3 h ago").click();
  await page.getByRole("button", { name: "Restore this version" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Restore" }).click();
  await expect(page.getByRole("dialog", { name: "Restoring a version" })).toBeVisible();
  await phoneEdit(page, NOTE_ID, "PHONE-DURING-RESTORE");
  await expect(page.getByText("Couldn't restore this version")).toBeVisible({ timeout: 8000 });
  await page.getByRole("button", { name: "Back to current" }).click();
  // The draft is unsaved and the phone wrote: the strip, without any further event.
  await expect(page.getByRole("status", { name: "Changed on your phone" })).toBeVisible({ timeout: NOTICE_WAIT });
  await expect(editor).toContainText("DRAFT-R");
});

test("v0_36 Search results show a phone edit without searching again (Terra P2)", async ({ page }) => {
  await open(page);
  await rail(page, "Search");
  const box = page.getByPlaceholder("Search", { exact: false }).first();
  await box.fill("Three things that moved");
  await box.press("Enter");
  await expect(page.getByText("1 result for")).toBeVisible({ timeout: 5000 });
  await expect(page.getByText("PHONE-SEARCH")).toHaveCount(0);
  await phoneEdit(page, NOTE_ID, "Three things that moved PHONE-SEARCH");
  // The result card shows the phone's text; the query box still holds the old query only.
  await expect(page.getByText("PHONE-SEARCH").first()).toBeVisible({ timeout: 3000 });
});

test("v0_36 typing while a close is held can't be lost: the editor is read-only (review r4, P2-4)", async ({ page }) => {
  const editor = await openNote(page);
  await lateAnswers(page, "update_object", 1200);
  await editor.click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type(" HELD-ONE");
  await orderLog(page);
  await requestClose(page, "close");
  await page.waitForTimeout(200); // the close is held, the save's answer still on the way
  await page.keyboard.type(" HELD-TWO");
  await expect.poll(async () => order(page), { timeout: 4000 }).toContain("finish_close");
  await expect(editor).not.toContainText("HELD-TWO");
  expect(await storedContent(page, NOTE_ID)).toContain("HELD-ONE");
});

test("v0_36 hiding with the strip up keeps the typing, and on showing offers the phone's version (Amendment 6)", async ({ page }) => {
  const editor = await openNote(page);
  await editor.click();
  await page.keyboard.press("Control+End");
  const saveGate = await phoneFirstGate(page);
  await page.keyboard.type(" HIDE-KEPT");
  await phoneEdit(page, NOTE_ID, "PHONE-HIDE written on the phone");
  await saveGate.open(); // saves sent while typing reach the note after the phone edit
  const strip = page.getByRole("status", { name: "Changed on your phone" });
  await expect(strip).toBeVisible({ timeout: NOTICE_WAIT });
  await orderLog(page);
  await requestClose(page, "hide");
  await expect.poll(async () => order(page), { timeout: 3000 }).toContain("finish_close");
  expect(await storedContent(page, NOTE_ID)).toContain("HIDE-KEPT");
  expect((await versionsOf(page, NOTE_ID, "phone")).some((c) => c.includes("PHONE-HIDE"))).toBe(true);
  await expect(strip).toHaveCount(0);
  await expect(editor).toHaveAttribute("contenteditable", "true");
  // Nothing said while hidden; the window comes back:
  await page.evaluate(() =>
    (window as unknown as { __tesseract_mock: { emit: (e: string, p: unknown) => void } }).__tesseract_mock.emit("window-shown", null),
  );
  const toast = page.locator("[data-sonner-toast]").filter({ hasText: "Your typing was kept over the phone's change" });
  await expect(toast).toBeVisible();
  await page.waitForTimeout(500); // past the toast's entry animation, for the picture
  await page.screenshot({ path: `${SHOTS}/notes-kept-on-hide-toast-dark.png` });
  await toast.getByRole("button", { name: "Use phone's version instead" }).click();
  await expect.poll(async () => storedContent(page, NOTE_ID), { timeout: 3000 }).toContain("PHONE-HIDE");
  await expect(editor).toContainText("PHONE-HIDE written on the phone");
  await expect(page.getByText("Updated from your phone")).toHaveCount(0);
  // Nothing lost: the typing is in History (the restore kept it as "Before restore").
  expect((await versionsOf(page, NOTE_ID, "restore")).some((c) => c.includes("HIDE-KEPT"))).toBe(true);
});

// Fix round 13: the second close is queued behind the first, which ends the app: it is moot.
test("v0_36 a second close while one runs keeps the typing once and finishes once (review r4, P3-1)", async ({ page }) => {
  const editor = await openNote(page);
  await editor.click();
  await page.keyboard.press("Control+End");
  const saveGate = await phoneFirstGate(page);
  await page.keyboard.type(" DOUBLE-CLOSE");
  await phoneEdit(page, NOTE_ID, "PHONE-DOUBLE");
  await saveGate.open(); // saves sent while typing reach the note after the phone edit
  await expect(page.getByRole("status", { name: "Changed on your phone" })).toBeVisible({ timeout: NOTICE_WAIT });
  await lateAnswers(page, "keep_desktop_typing", 500);
  await orderLog(page);
  await requestClose(page, "close");
  await requestClose(page, "close");
  await expect.poll(async () => order(page), { timeout: 4000 }).toContain("finish_close");
  await page.waitForTimeout(800);
  const seen = await order(page);
  expect(seen.filter((c) => c === "keep_desktop_typing").length).toBe(1);
  expect(seen.filter((c) => c === "finish_close").length).toBe(1);
});

test("v0_36 the app tells Rust it listens for close-requested (review r4, P3-2)", async ({ page }) => {
  await open(page);
  await expect
    .poll(() => page.evaluate(() => (window as unknown as { __listenerReady?: boolean }).__listenerReady === true))
    .toBe(true);
});

// --- v0.36 fix round 6 (Terra review of round 5) -----------------------------------------------

const showWindow = (page: Page) =>
  page.evaluate(() => (window as unknown as { __tesseract_mock: { showWindow: () => void } }).__tesseract_mock.showWindow());
const keptToast = (page: Page) =>
  page.locator("[data-sonner-toast]").filter({ hasText: "Your typing was kept over the phone's change" });

/** Strip up with unsaved typing, then a hide that keeps it; returns once the close finished. */
async function hideWithStrip(page: Page, typed: string, phone: string) {
  const editor = await openNote(page);
  await editor.click();
  await page.keyboard.press("Control+End");
  const saveGate = await phoneFirstGate(page);
  await page.keyboard.type(typed);
  await phoneEdit(page, NOTE_ID, phone);
  await saveGate.open(); // saves sent while typing reach the note after the phone edit
  await expect(page.getByRole("status", { name: "Changed on your phone" })).toBeVisible({ timeout: NOTICE_WAIT });
  return editor;
}

test("v0_36 Use phone's version saves typing done after the window came back, then restores (review r5, P1-1)", async ({ page }) => {
  const editor = await hideWithStrip(page, " HIDE-ONE", "PHONE-P11 written on the phone");
  await orderLog(page);
  await requestClose(page, "hide");
  await expect.poll(async () => order(page), { timeout: 3000 }).toContain("finish_close");
  await showWindow(page);
  await expect(keptToast(page)).toBeVisible();
  // More typing after the window is back, its save slow: it must not be lost or land late.
  await lateAnswers(page, "update_object", 1200);
  await editor.click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type(" AFTER-SHOW");
  await keptToast(page).getByRole("button", { name: "Use phone's version instead" }).click();
  await expect(page.getByText("The phone's version is back. Your typing is in the note's history (Before restore).")).toBeVisible({
    timeout: 6000,
  });
  await page.waitForTimeout(1500); // anything still in flight has landed by now
  const stored = await storedContent(page, NOTE_ID);
  expect(stored).toContain("PHONE-P11");
  expect(stored).not.toContain("AFTER-SHOW");
  // All the typing is recoverable: the restore kept it as "Before restore".
  // Both in one version, not side by side: on a busy computer the first can land where the click was.
  expect((await versionsOf(page, NOTE_ID, "restore")).some((c) => c.includes("HIDE-ONE") && c.includes("AFTER-SHOW"))).toBe(true);
  await expect(page.locator(".ProseMirror").first()).toContainText("PHONE-P11");
});

test("v0_36 tray Open while a hide is still keeping the typing still shows the toast (review r5, P2-1)", async ({ page }) => {
  await hideWithStrip(page, " OPEN-EARLY", "PHONE-P21 written on the phone");
  await lateAnswers(page, "keep_desktop_typing", 1200);
  await orderLog(page);
  await requestClose(page, "hide");
  await page.waitForTimeout(200);
  await showWindow(page); // the window is back before the keep has answered
  await expect(keptToast(page)).toBeVisible({ timeout: 4000 });
});

test("v0_36 a hide whose save hangs gives the editor back after the budget (review r5, P2-2)", async ({ page }) => {
  const editor = await openNote(page);
  await page.evaluate(() => {
    const w = window as unknown as MockWindow;
    w.__tesseract_mock.setCommand("update_object", () => new Promise(() => {})); // never answers
  });
  await editor.click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type(" HUNG");
  await orderLog(page);
  await requestClose(page, "hide");
  await expect(editor).toHaveAttribute("contenteditable", "false");
  await expect.poll(async () => order(page), { timeout: 4000 }).toContain("finish_close");
  await expect(editor).toHaveAttribute("contenteditable", "true");
});

test("v0_36 a Canvas card whose save hangs on a hide becomes editable again (review r5, P2-2)", async ({ page }) => {
  await open(page);
  await page.locator(".board-card").filter({ hasText: "Field notes" }).first().dblclick();
  const card = page.locator(".board-card").filter({ hasText: "They never named a folder" }).first();
  await card.waitFor();
  await card.dblclick();
  const pm = card.locator(".ProseMirror");
  await pm.waitFor();
  await page.evaluate(() => {
    const w = window as unknown as MockWindow;
    w.__tesseract_mock.setCommand("update_object", () => new Promise(() => {}));
  });
  await page.keyboard.press("Control+End");
  await page.keyboard.type(" CARD-HUNG");
  await orderLog(page);
  await requestClose(page, "hide");
  await expect.poll(async () => order(page), { timeout: 4000 }).toContain("finish_close");
  // The lock may have closed the card (it blurs); either way it must be editable again.
  if ((await pm.count()) === 0) await card.dblclick();
  await expect(card.locator(".ProseMirror")).toHaveAttribute("contenteditable", "true");
});

test("v0_36 a failed search-result refresh keeps the result and says so; a trashed one drops out (review r5, P2-4)", async ({ page }) => {
  await open(page);
  await rail(page, "Search");
  const box = page.getByPlaceholder("Search", { exact: false }).first();
  await box.fill("Three things that moved");
  await box.press("Enter");
  await expect(page.getByText("1 result for")).toBeVisible({ timeout: 5000 });
  const realGet = await page.evaluate(() => {
    const w = window as unknown as MockWindow & { __realGet?: unknown };
    w.__realGet = w.__tesseract_mock.getCommand("get_object");
    w.__tesseract_mock.setCommand("get_object", () => {
      throw new Error("IPC broke");
    });
    return true;
  });
  expect(realGet).toBe(true);
  await phoneEdit(page, NOTE_ID, "Three things that moved PHONE-P24");
  await expect(page.getByText("Couldn't refresh a search result after a phone change")).toBeVisible({ timeout: 3000 });
  await expect(page.getByText("1 result for")).toBeVisible();
  // Reads work again; the phone moves the note to the Trash: it drops out.
  await page.evaluate(() => {
    const w = window as unknown as MockWindow & { __realGet: (a: Record<string, unknown>) => unknown };
    w.__tesseract_mock.setCommand("get_object", (a) => w.__realGet(a));
    w.__tesseract_mock.phoneEdit("obj-note-review", { deletedAt: Date.UTC(2026, 8, 15, 12) });
  });
  await expect(page.getByText("0 results for")).toBeVisible({ timeout: 3000 });
});

// Fix round 20 (review r19): the keep was decided against PHONE-FIRST (the strip). A second phone
// edit since means the stored body is one the user never saw: the keep is refused, nothing
// replaces it, and the typing is in History as unsaved typing (no kept toast to undo).
test("v0_36 a second phone edit before the hide's keep wins; the typing goes to History (review r5, P2-5; round 20)", async ({ page }) => {
  await hideWithStrip(page, " P25-DESK", "PHONE-FIRST written on the phone");
  // The phone writes again before the hide (unannounced).
  await phoneEdit(page, NOTE_ID, "PHONE-SECOND written later", { announce: false });
  await orderLog(page);
  await requestClose(page, "hide");
  await expect.poll(async () => order(page), { timeout: 3000 }).toContain("finish_close");
  await showWindow(page);
  await expect.poll(async () => (await versionsOf(page, NOTE_ID, "desktop")).some((c) => c.includes("P25-DESK")), { timeout: 3000 }).toBe(true);
  expect(await storedContent(page, NOTE_ID)).toContain("PHONE-SECOND");
  expect(await storedContent(page, NOTE_ID)).not.toContain("P25-DESK");
  await expect(keptToast(page)).toHaveCount(0);
});

// --- v0.36 fix round 7 (Terra review of round 6; "one restore engine, two buttons") ----------

/** The command does its work (and answers) only after `ms` — a write that lands late. */
async function lateWrites(page: Page, cmd: string, ms: number) {
  await page.evaluate(
    ([cmd, ms]) => {
      const w = window as unknown as MockWindow;
      const real = w.__tesseract_mock.getCommand(cmd)!;
      w.__tesseract_mock.setCommand(
        cmd,
        (a) =>
          new Promise((resolve, reject) =>
            setTimeout(() => {
              try {
                resolve(real(a));
              } catch (e) {
                reject(e instanceof Error ? e : new Error(String(e)));
              }
            }, ms),
          ),
      );
    },
    [cmd, ms] as const,
  );
}

/** A note's strip up with typing, hidden to the tray, shown again: its toast is up. */
async function keptToastFor(page: Page, title: string, id: string, typed: string, phone: string) {
  await open(page);
  await rail(page, "Notes");
  await page.locator("aside").first().getByText(title).first().click();
  const editor = page.locator(".ProseMirror").first();
  await editor.click();
  await page.keyboard.press("Control+End");
  const saveGate = await phoneFirstGate(page);
  await page.keyboard.type(typed);
  await phoneEdit(page, id, phone);
  await saveGate.open(); // saves sent while typing reach the note after the phone edit
  await expect(page.getByRole("status", { name: "Changed on your phone" })).toBeVisible({ timeout: NOTICE_WAIT });
  await orderLog(page);
  await requestClose(page, "hide");
  await expect.poll(async () => order(page), { timeout: 3000 }).toContain("finish_close");
  await showWindow(page);
  await expect(keptToast(page)).toBeVisible();
  return editor;
}

const usePhoneVersion = (page: Page) => keptToast(page).getByRole("button", { name: "Use phone's version instead" }).click();
const restoredMessage = (page: Page) => page.getByText("The phone's version is back.", { exact: false });
/** Another note in the Notes list (not NOTE). */
const otherNote = (page: Page) => page.locator("aside").first().getByText("embeddings", { exact: false }).first();

test("v0_36 Use phone's version waits for the save a note sent as it was left (review r6, P1-1)", async ({ page }) => {
  const editor = await keptToastFor(page, NOTE, NOTE_ID, " R7-KEPT", "PHONE-R7A written on the phone");
  await lateWrites(page, "update_object", 1000);
  await editor.click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type(" R7-LEFT");
  // Leave the note at once: its unmount save is sent, and lands a second later.
  await otherNote(page).click();
  await usePhoneVersion(page);
  await expect(restoredMessage(page)).toBeVisible({ timeout: 6000 });
  await page.waitForTimeout(1500); // anything still in flight has landed
  const stored = await storedContent(page, NOTE_ID);
  expect(stored).toContain("PHONE-R7A");
  expect(stored).not.toContain("R7-LEFT");
  expect((await versionsOf(page, NOTE_ID, "restore")).some((c) => c.includes("R7-LEFT"))).toBe(true);
});

test("v0_36 Use phone's version waits for an open Canvas card's last save (review r6, P1-1)", async ({ page }) => {
  await keptToastFor(page, "They never named a folder", "obj-note-field", " R7-NOTE", "PHONE-R7C written on the phone");
  await rail(page, "Inbox");
  await page.locator(".board-card").filter({ hasText: "Field notes" }).first().dblclick();
  const card = page.locator(".board-card").filter({ hasText: "R7-NOTE" }).first();
  await card.waitFor();
  await card.dblclick();
  await card.locator(".ProseMirror").waitFor();
  await lateWrites(page, "update_object", 1000);
  await page.keyboard.press("Control+End");
  await page.keyboard.type(" R7-CARD");
  await usePhoneVersion(page);
  await expect(restoredMessage(page)).toBeVisible({ timeout: 6000 });
  await page.waitForTimeout(1500);
  const stored = await storedContent(page, "obj-note-field");
  expect(stored).toContain("PHONE-R7C");
  expect(stored).not.toContain("R7-CARD");
  expect((await versionsOf(page, "obj-note-field", "restore")).some((c) => c.includes("R7-CARD"))).toBe(true);
});

test("v0_36 a note can't be opened while its restore runs, and opens on the restored text (review r6, P1-1)", async ({ page }) => {
  await keptToastFor(page, NOTE, NOTE_ID, " R7-OPEN", "PHONE-R7O written on the phone");
  // Another note on screen; the restore itself is slow.
  await otherNote(page).click();
  const editor = page.locator(".ProseMirror").first();
  await expect(editor).not.toContainText("R7-OPEN");
  await lateWrites(page, "restore_note_version", 1200);
  await usePhoneVersion(page);
  await page.waitForTimeout(200);
  const list = page.locator("aside").first();
  await list.getByText(NOTE).first().click({ force: true });
  await page.waitForTimeout(300);
  // Read once, mid-restore (a retrying assertion would wait for the restore to end).
  expect(await editor.innerText()).not.toContain("R7-OPEN"); // not opened on the text being replaced
  await expect(restoredMessage(page)).toBeVisible({ timeout: 6000 });
  await list.getByText("PHONE-R7O", { exact: false }).first().click();
  await expect(editor).toContainText("PHONE-R7O written on the phone");
  await expect(page.getByText("Updated from your phone")).toHaveCount(0);
});

test("v0_36 a close can't give back an editor a restore is still saving (review r6, P1-2)", async ({ page }) => {
  test.setTimeout(30_000);
  const editor = await keptToastFor(page, NOTE, NOTE_ID, " R7-LOCK", "PHONE-R7L written on the phone");
  await editor.click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type(" R7-PENDING");
  // The restore's save hangs until released.
  await page.evaluate(() => {
    const w = window as unknown as MockWindow & { __releaseSave?: () => void };
    const real = w.__tesseract_mock.getCommand("update_object")!;
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => (release = r));
    w.__releaseSave = release;
    w.__tesseract_mock.setCommand("update_object", (a) => gate.then(() => real(a)));
  });
  await usePhoneVersion(page);
  await expect(editor).toHaveAttribute("contenteditable", "false");
  // A hide whose flush times out (the same hung save), then a quit that doesn't happen.
  await orderLog(page);
  await requestClose(page, "hide");
  await expect.poll(async () => order(page), { timeout: 4000 }).toContain("finish_close");
  await page.waitForTimeout(300);
  await expect(editor).toHaveAttribute("contenteditable", "false");
  // (Fix round 8 bounds the restore's save wait at 5 s. The close lock's own lifetime —
  // `releaseCloseLocks` after a quit that doesn't happen — is covered by `closeFlush.test.ts`,
  // `quitFlow.test.ts` and `editorLock.test.ts`.)
  await page.keyboard.type(" R7-LOST");
  await page.evaluate(() => (window as unknown as { __releaseSave: () => void }).__releaseSave());
  await expect(restoredMessage(page)).toBeVisible({ timeout: 6000 });
  const fresh = page.locator(".ProseMirror").first();
  await expect(fresh).toContainText("PHONE-R7L");
  await expect(fresh).toHaveAttribute("contenteditable", "true");
  expect((await versionsOf(page, NOTE_ID, "restore")).some((c) => c.includes("R7-PENDING"))).toBe(true);
  expect(await storedContent(page, NOTE_ID)).not.toContain("R7-LOST");
});

test("v0_36 a phone that cleared the note still gets the hide toast and its blank version back (review r6, P2-1)", async ({ page }) => {
  await keptToastFor(page, NOTE, NOTE_ID, " R7-BLANK", "");
  await usePhoneVersion(page);
  await expect(restoredMessage(page)).toBeVisible({ timeout: 6000 });
  await expect.poll(async () => storedContent(page, NOTE_ID)).not.toContain("R7-BLANK");
  expect((await versionsOf(page, NOTE_ID, "restore")).some((c) => c.includes("R7-BLANK"))).toBe(true);
});

test("v0_36 the hide toast still comes when the note was left before the keep returned (review r6, P2-4)", async ({ page }) => {
  await hideWithStrip(page, " R7-SWITCH", "PHONE-R7S written on the phone");
  await lateAnswers(page, "keep_desktop_typing", 2600);
  await orderLog(page);
  await requestClose(page, "hide");
  await expect.poll(async () => order(page), { timeout: 4000 }).toContain("finish_close"); // the budget ran out
  await showWindow(page);
  await otherNote(page).click();
  await expect(keptToast(page)).toBeVisible({ timeout: 4000 });
});

async function searchFor(page: Page, q: string) {
  const box = page.getByPlaceholder("Search", { exact: false }).first();
  await box.fill(q);
  await box.press("Enter");
}

test("v0_36 Search applies only the newest refresh of a result, and none to a newer search (review r6, P2-3)", async ({ page }) => {
  await open(page);
  await rail(page, "Search");
  await searchFor(page, "Three things that moved");
  await expect(page.getByText("1 result for")).toBeVisible({ timeout: 5000 });
  // A read of the first phone text answers late; the second's at once.
  await page.evaluate(() => {
    const w = window as unknown as MockWindow;
    const real = w.__tesseract_mock.getCommand("get_object")!;
    w.__tesseract_mock.setCommand("get_object", (a) => {
      const row = real(a) as { content?: string } | null;
      const slow = row?.content?.includes("SEARCH-ONE");
      const copy = row ? { ...row } : null;
      return new Promise((r) => setTimeout(() => r(copy), slow ? 1000 : 30));
    });
  });
  await phoneEdit(page, NOTE_ID, "Three things that moved SEARCH-ONE");
  await page.waitForTimeout(350); // past the 200 ms coalescing window
  await phoneEdit(page, NOTE_ID, "Three things that moved SEARCH-TWO");
  await expect(page.getByText("SEARCH-TWO").first()).toBeVisible({ timeout: 3000 });
  await page.waitForTimeout(1200); // the older read has answered
  await expect(page.getByText("SEARCH-TWO").first()).toBeVisible();
  await expect(page.getByText("SEARCH-ONE")).toHaveCount(0);
  // A read that says "gone" late, after a new search showed the result again: ignored.
  await page.evaluate(() => {
    const w = window as unknown as MockWindow;
    // Tauri rejects with Rust's error string, not an Error.
    // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors
    w.__tesseract_mock.setCommand("get_object", () => new Promise((_, reject) => setTimeout(() => reject("not found"), 800)));
  });
  await phoneEdit(page, NOTE_ID, "Three things that moved SEARCH-THREE");
  await page.waitForTimeout(250);
  await searchFor(page, "Three things that moved");
  await page.waitForTimeout(1200);
  await expect(page.getByText("1 result for")).toBeVisible();
});

test("v0_36 Search keeps a result when an unrelated error mentions 'not found' (review r6, P3-1)", async ({ page }) => {
  await open(page);
  await rail(page, "Search");
  await searchFor(page, "Three things that moved");
  await expect(page.getByText("1 result for")).toBeVisible({ timeout: 5000 });
  await page.evaluate(() => {
    const w = window as unknown as MockWindow;
    // Tauri rejects with a string; this one only mentions "not found".
    // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors
    w.__tesseract_mock.setCommand("get_object", () => Promise.reject("command get_object not found"));
  });
  await phoneEdit(page, NOTE_ID, "Three things that moved PHONE-P31");
  await expect(page.getByText("Couldn't refresh a search result after a phone change")).toBeVisible({ timeout: 3000 });
  await expect(page.getByText("1 result for")).toBeVisible();
});

// --- v0.36 fix round 8 (Terra review of round 7) -------------------------------------------------

/** `update_object` waits (writing nothing) until `window.__releaseSaves()`; then writes. */
async function gateSaves(page: Page) {
  await page.evaluate(() => {
    const w = window as unknown as MockWindow & { __releaseSaves?: () => void; __restores?: number };
    const real = w.__tesseract_mock.getCommand("update_object")!;
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => (release = r));
    w.__releaseSaves = release;
    w.__tesseract_mock.setCommand("update_object", (a) => gate.then(() => real(a)));
    const restore = w.__tesseract_mock.getCommand("restore_note_version")!;
    w.__restores = 0;
    w.__tesseract_mock.setCommand("restore_note_version", (a) => {
      w.__restores = (w.__restores ?? 0) + 1;
      return restore(a);
    });
  });
}
const releaseSaves = (page: Page) => page.evaluate(() => (window as unknown as { __releaseSaves: () => void }).__releaseSaves());
const restoresIssued = (page: Page) => page.evaluate(() => (window as unknown as { __restores?: number }).__restores ?? 0);

test("v0_36 a restore whose editor save never finishes gives up, issues nothing, and keeps the typing (review r7, P2-1)", async ({ page }) => {
  test.setTimeout(30_000);
  const editor = await keptToastFor(page, NOTE, NOTE_ID, " R8-KEPT", "PHONE-R8A written on the phone");
  await gateSaves(page);
  await editor.click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type(" R8-HUNG");
  await usePhoneVersion(page);
  await expect(page.getByText("a save of this note is still running, so nothing was restored", { exact: false })).toBeVisible({
    timeout: 8000,
  });
  // Usable again: no busy layer, the editor editable with the typing, another note opens.
  await expect(page.getByRole("dialog", { name: "Restoring a version" })).toHaveCount(0);
  await expect(editor).toHaveAttribute("contenteditable", "true");
  await expect(editor).toContainText("R8-HUNG");
  expect(await restoresIssued(page)).toBe(0);
  // The save lands late: it is the note's text; nothing old was written over it.
  await releaseSaves(page);
  await expect.poll(async () => storedContent(page, NOTE_ID), { timeout: 3000 }).toContain("R8-HUNG");
  await page.waitForTimeout(500);
  expect(await storedContent(page, NOTE_ID)).not.toContain("PHONE-R8A");
  expect(await restoresIssued(page)).toBe(0);
});

test("v0_36 a restore whose unmount save never finishes gives up; the app is usable and the note reopens on that save (review r7, P2-1)", async ({ page }) => {
  test.setTimeout(30_000);
  const editor = await keptToastFor(page, NOTE, NOTE_ID, " R8-KEPT", "PHONE-R8B written on the phone");
  await gateSaves(page);
  await editor.click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type(" R8-LEFT");
  await otherNote(page).click(); // the unmount save is sent, and hangs
  await usePhoneVersion(page);
  await expect(page.getByText("a save of this note is still running, so nothing was restored", { exact: false })).toBeVisible({
    timeout: 8000,
  });
  expect(await restoresIssued(page)).toBe(0);
  // The rest of the app works: the busy layer is gone and the rail navigates.
  await expect(page.getByRole("dialog", { name: "Restoring a version" })).toHaveCount(0);
  await rail(page, "Timeline");
  await rail(page, "Notes");
  // That note stays closed while its save runs…
  await page.locator("aside").first().getByText(NOTE).first().click();
  await expect(page.getByText("Still saving this note.", { exact: false })).toBeVisible();
  // …and opens on what the save wrote once it lands; nothing old is written over it.
  await releaseSaves(page);
  const reopened = page.locator(".ProseMirror").first();
  await expect(reopened).toContainText("R8-LEFT", { timeout: 4000 });
  await page.waitForTimeout(500);
  const stored = await storedContent(page, NOTE_ID);
  expect(stored).toContain("R8-LEFT");
  expect(stored).not.toContain("PHONE-R8B");
  expect(await restoresIssued(page)).toBe(0);
});

// --- v0.36 fix round 9 (Terra review of round 8): ask Rust what became of a timed-out restore ----

test("v0_36 a restore whose answer is lost is recovered from Rust's record (review r8, P2-2)", async ({ page }) => {
  test.setTimeout(45_000);
  await keptToastFor(page, NOTE, NOTE_ID, " R9-LOST", "PHONE-R9L written on the phone");
  // The restore runs at once, but its answer never reaches the page.
  await page.evaluate(() => {
    const w = window as unknown as MockWindow;
    const real = w.__tesseract_mock.getCommand("restore_note_version")!;
    w.__tesseract_mock.setCommand("restore_note_version", (a) => {
      real(a);
      return new Promise(() => {});
    });
  });
  await usePhoneVersion(page);
  // After the command's 15 s wait, Rust's record says it ran: adopted, not guessed.
  await expect(restoredMessage(page)).toBeVisible({ timeout: 20_000 });
  await expect(page.getByText("Your typing is in the note's history (Before restore).", { exact: false })).toBeVisible();
  await expect(page.locator(".ProseMirror").first()).toContainText("PHONE-R9L");
  await expect(page.locator(".ProseMirror").first()).toHaveAttribute("contenteditable", "true");
});

test("v0_36 a restore that hadn't started when it timed out is cancelled and can't overwrite later typing (review r8, P2-1)", async ({ page }) => {
  test.setTimeout(60_000);
  await keptToastFor(page, NOTE, NOTE_ID, " R9-EARLY", "PHONE-R9E written on the phone");
  // The command reaches "Rust" only after 20 s — past the engine's 15 s wait.
  await lateWrites(page, "restore_note_version", 20_000);
  await usePhoneVersion(page);
  await expect(page.getByText("the restore didn't start in time, so nothing was restored", { exact: false })).toBeVisible({
    timeout: 20_000,
  });
  // Released: the note is editable again; type and let it save.
  const editor = page.locator(".ProseMirror").first();
  await expect(editor).toHaveAttribute("contenteditable", "true");
  await editor.click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type(" R9-AFTER");
  await expect.poll(async () => storedContent(page, NOTE_ID), { timeout: 3000 }).toContain("R9-AFTER");
  // The delayed command arrives (at 20 s) and finds itself cancelled: it writes nothing.
  await page.waitForTimeout(6000);
  const stored = await storedContent(page, NOTE_ID);
  expect(stored).toContain("R9-AFTER");
  expect(stored).not.toContain("PHONE-R9E");
});

// --- v0.36 fix round 10 (Terra review of round 9, in-scope parts: slow or failing saves) -------

/** `update_object` fails with a disk error after `ms` (nothing written). */
async function failingSaves(page: Page, ms: number) {
  await page.evaluate((ms) => {
    const w = window as unknown as MockWindow;
    w.__tesseract_mock.setCommand(
      "update_object",
      () => new Promise((_, reject) => setTimeout(() => reject(new Error("disk full")), ms)),
    );
  }, ms);
}
const refusedForFailedSave = (page: Page) =>
  page.getByText("a save of this note didn't go through, so nothing was restored", { exact: false });

test("v0_36 a left note's save that fails during a restore keeps its text and stops the restore (review r9, in scope)", async ({ page }) => {
  const editor = await keptToastFor(page, NOTE, NOTE_ID, " R10-KEPT", "PHONE-R10A written on the phone");
  await failingSaves(page, 800);
  await editor.click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type(" R10-DISK");
  await otherNote(page).click(); // the unmount save is sent, and fails 0.8 s later
  await usePhoneVersion(page);
  await expect(refusedForFailedSave(page)).toBeVisible({ timeout: 6000 });
  // Nothing restored; the typing that never saved is in History as unsaved typing.
  expect(await storedContent(page, NOTE_ID)).not.toContain("PHONE-R10A");
  await expect.poll(async () => (await versionsOf(page, NOTE_ID, "desktop")).some((c) => c.includes("R10-DISK"))).toBe(true);
});

test("v0_36 a Canvas card's save that fails during a restore keeps its text and stops the restore (review r9, in scope)", async ({ page }) => {
  await keptToastFor(page, "They never named a folder", "obj-note-field", " R10-NOTE", "PHONE-R10C written on the phone");
  await rail(page, "Inbox");
  await page.locator(".board-card").filter({ hasText: "Field notes" }).first().dblclick();
  const card = page.locator(".board-card").filter({ hasText: "R10-NOTE" }).first();
  await card.waitFor();
  await card.dblclick();
  await card.locator(".ProseMirror").waitFor();
  await failingSaves(page, 800);
  await page.keyboard.press("Control+End");
  await page.keyboard.type(" R10-CARDFAIL");
  await usePhoneVersion(page); // the card closes and its save fails 0.8 s later
  await expect(refusedForFailedSave(page)).toBeVisible({ timeout: 6000 });
  expect(await storedContent(page, "obj-note-field")).not.toContain("PHONE-R10C");
  await expect
    .poll(async () => (await versionsOf(page, "obj-note-field", "desktop")).some((c) => c.includes("R10-CARDFAIL")))
    .toBe(true);
});

test("v0_36 a newer save queued behind a slow one lands before the restore writes (review r9, in scope)", async ({ page }) => {
  const editor = await keptToastFor(page, NOTE, NOTE_ID, " R10-KEPT", "PHONE-R10B written on the phone");
  await lateWrites(page, "update_object", 1500);
  await editor.click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type(" R10-ONE");
  await page.waitForTimeout(800); // its autosave is sent, and answers 1.5 s later
  await page.keyboard.type(" R10-TWO");
  await otherNote(page).click(); // the newer save queues behind it
  await usePhoneVersion(page);
  await expect(restoredMessage(page)).toBeVisible({ timeout: 8000 });
  expect(await storedContent(page, NOTE_ID)).toContain("PHONE-R10B");
  // The newest text landed first, and the restore kept it.
  expect((await versionsOf(page, NOTE_ID, "restore")).some((c) => c.includes("R10-ONE R10-TWO"))).toBe(true);
});

test("v0_36 a Canvas card's save slower than the restore's wait: the note reopens on the saved text (review r9, in scope)", async ({ page }) => {
  test.setTimeout(40_000);
  await keptToastFor(page, "They never named a folder", "obj-note-field", " R10-NOTE", "PHONE-R10S written on the phone");
  await rail(page, "Inbox");
  await page.locator(".board-card").filter({ hasText: "Field notes" }).first().dblclick();
  const card = page.locator(".board-card").filter({ hasText: "R10-NOTE" }).first();
  await card.waitFor();
  await card.dblclick();
  await card.locator(".ProseMirror").waitFor();
  await lateWrites(page, "update_object", 7000);
  await page.keyboard.press("Control+End");
  await page.keyboard.type(" R10-SLOW");
  await usePhoneVersion(page);
  await expect(page.getByText("a save of this note is still running, so nothing was restored", { exact: false })).toBeVisible({
    timeout: 8000,
  });
  await rail(page, "Notes");
  await page.locator("aside").first().getByText("They never named a folder").first().click();
  const editor = page.locator(".ProseMirror").first();
  await expect(editor).toContainText("R10-SLOW", { timeout: 6000 });
  expect(await storedContent(page, "obj-note-field")).not.toContain("PHONE-R10S");
});

// --- v0.36 fix round 11 (Terra review of round 10; quitting waits for saves, with a way out) ---

const closedSeqs = (page: Page) =>
  page.evaluate(() => ((window as unknown as { __closed?: { seq: unknown }[] }).__closed ?? []).map((c) => c.seq));
const quitPrompt = (page: Page) => page.getByRole("alertdialog").filter({ hasText: "Your notes aren't all saved" });

/** `update_object` fails (after 100 ms) until `window.__healSaves()`. */
async function brokenSaves(page: Page) {
  await page.evaluate(() => {
    const w = window as unknown as MockWindow & { __healSaves?: () => void };
    const real = w.__tesseract_mock.getCommand("update_object")!;
    let broken = true;
    w.__healSaves = () => (broken = false);
    w.__tesseract_mock.setCommand("update_object", (a) =>
      broken ? new Promise((_, reject) => setTimeout(() => reject(new Error("disk full")), 100)) : real(a),
    );
  });
}
const clipboard = (page: Page) =>
  page.evaluate(() => (window as unknown as MockWindow).__tesseract_mock.getCommand("plugin:clipboard-manager|read_text")!({}) as string);

async function typeInNote(page: Page, text: string) {
  const editor = await openNote(page);
  await editor.click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type(text);
  return editor;
}

test("v0_36 quitting waits for a slow save, saying so, then quits (review r10, P2-1)", async ({ page }) => {
  await typeInNote(page, " Q-SLOW");
  await lateWrites(page, "update_object", 3500);
  await requestClose(page, "quit");
  await expect(page.getByText("Saving your notes before quitting…")).toBeVisible();
  await page.waitForTimeout(3000); // past the old 1.8 s budget and Rust's old 2.5 s force
  expect(await closedSeqs(page)).toEqual([]);
  await expect.poll(async () => closedSeqs(page), { timeout: 4000 }).toEqual([1]);
  expect(await storedContent(page, NOTE_ID)).toContain("Q-SLOW");
  expect(await page.evaluate(() => (window as unknown as { __closeAcks?: unknown[] }).__closeAcks)).toEqual([1]);
});

test("v0_36 a failing save asks before quitting; Try again saves and quits (review r10, P2-1)", async ({ page }) => {
  await typeInNote(page, " Q-RETRY");
  await brokenSaves(page);
  await requestClose(page, "quit");
  await expect(quitPrompt(page)).toBeVisible({ timeout: 4000 });
  await expect(quitPrompt(page)).toContainText("disk full");
  expect(await closedSeqs(page)).toEqual([]);
  await page.evaluate(() => (window as unknown as { __healSaves: () => void }).__healSaves());
  await quitPrompt(page).getByRole("button", { name: "Try again" }).click();
  await expect.poll(async () => closedSeqs(page), { timeout: 4000 }).toEqual([1]);
  expect(await storedContent(page, NOTE_ID)).toContain("Q-RETRY");
});

test("v0_36 Copy text and quit puts the unsaved typing on the clipboard first (review r10, P2-1)", async ({ page }) => {
  await typeInNote(page, " Q-COPY");
  await brokenSaves(page);
  await requestClose(page, "close");
  await quitPrompt(page).getByRole("button", { name: "Copy text and quit" }).click();
  await expect.poll(async () => closedSeqs(page), { timeout: 4000 }).toEqual([1]);
  expect(await clipboard(page)).toContain("Q-COPY");
});

test("v0_36 Don't quit keeps the window, the editor editable and its text (review r10, P2-1)", async ({ page }) => {
  const editor = await typeInNote(page, " Q-STAY");
  await brokenSaves(page);
  await requestClose(page, "quit");
  await quitPrompt(page).getByRole("button", { name: "Don't quit" }).click();
  await expect(quitPrompt(page)).toHaveCount(0);
  await expect(page.getByText("Saving your notes before quitting…")).toHaveCount(0);
  expect(await closedSeqs(page)).toEqual([]);
  expect(await page.evaluate(() => (window as unknown as { __closeCancels?: unknown[] }).__closeCancels)).toEqual([1]);
  await expect(editor).toHaveAttribute("contenteditable", "true");
  await expect(editor).toContainText("Q-STAY");
});

test("v0_36 a Canvas card's failing save asks too, and Copy text takes the card's text (review r10, P2-1)", async ({ page }) => {
  await open(page);
  await page.locator(".board-card").filter({ hasText: "Field notes" }).first().dblclick();
  const card = page.locator(".board-card").filter({ hasText: "They never named a folder" }).first();
  await card.waitFor();
  await card.dblclick();
  await card.locator(".ProseMirror").waitFor();
  await brokenSaves(page);
  await page.keyboard.press("Control+End");
  await page.keyboard.type(" Q-CARD");
  await requestClose(page, "quit");
  await expect(quitPrompt(page)).toBeVisible({ timeout: 4000 });
  await quitPrompt(page).getByRole("button", { name: "Copy text and quit" }).click();
  await expect.poll(async () => closedSeqs(page), { timeout: 4000 }).toEqual([1]);
  expect(await clipboard(page)).toContain("Q-CARD");
});

test("v0_36 a failed clipboard keeps the question up and quits nothing (review r10, P2-1)", async ({ page }) => {
  await typeInNote(page, " Q-NOCLIP");
  await brokenSaves(page);
  await page.evaluate(() => {
    (window as unknown as MockWindow).__tesseract_mock.setCommand("plugin:clipboard-manager|write_text", () => {
      throw new Error("clipboard busy");
    });
  });
  await requestClose(page, "quit");
  await quitPrompt(page).getByRole("button", { name: "Copy text and quit" }).click();
  await expect(quitPrompt(page).getByRole("alert")).toContainText("Couldn't copy the text");
  await page.waitForTimeout(500);
  expect(await closedSeqs(page)).toEqual([]);
  await expect(quitPrompt(page)).toBeVisible();
});

test("v0_36 Load phone's version: typing during a slow checkpoint can't be lost unseen (review r10, P2-2)", async ({ page }) => {
  const editor = await openNote(page);
  await typeThenPhoneEdit(page, editor, " DESK-R11", "PHONE-R11 written on the phone");
  const strip = page.getByRole("status", { name: "Changed on your phone" });
  await expect(strip).toBeVisible();
  await lateAnswers(page, "checkpoint_note_version", 1500);
  await strip.getByRole("button", { name: "Load phone's version" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Load phone's version" }).click();
  // While the checkpoint is slow, the editor takes no typing.
  await expect(editor).toHaveAttribute("contenteditable", "false");
  await editor.click({ force: true });
  await page.keyboard.type(" TYPED-DURING");
  await expect(editor).toContainText("PHONE-R11 written on the phone", { timeout: 4000 });
  await expect(editor).toHaveAttribute("contenteditable", "true");
  await expect(editor).not.toContainText("TYPED-DURING");
});

// --- v0.36 fix round 12 (Terra review of round 11) ---------------------------------------------

test("v0_36 Copy text and quit takes a Canvas card's save that is still running (review r11, P2-1)", async ({ page }) => {
  test.setTimeout(40_000);
  await open(page);
  await page.locator(".board-card").filter({ hasText: "Field notes" }).first().dblclick();
  const card = page.locator(".board-card").filter({ hasText: "They never named a folder" }).first();
  await card.waitFor();
  await card.dblclick();
  await card.locator(".ProseMirror").waitFor();
  await lateWrites(page, "update_object", 15_000); // longer than the quit's 10 s wait
  await page.keyboard.press("Control+End");
  await page.keyboard.type(" R12-INFLIGHT");
  await requestClose(page, "quit");
  await expect(quitPrompt(page)).toBeVisible({ timeout: 13_000 });
  await expect(quitPrompt(page)).toContainText("taking longer");
  await quitPrompt(page).getByRole("button", { name: "Copy text and quit" }).click();
  await expect.poll(async () => closedSeqs(page), { timeout: 4000 }).toEqual([1]);
  expect(await clipboard(page)).toContain("R12-INFLIGHT");
});

test("v0_36 a left note whose save, draft and clipboard all fail keeps the app open (review r11, P2-2)", async ({ page }) => {
  const editor = await typeInNote(page, " R12-LOST");
  await page.evaluate(() => {
    const m = (window as unknown as MockWindow).__tesseract_mock;
    m.setCommand("update_object", () => new Promise((_, reject) => setTimeout(() => reject(new Error("disk full")), 300)));
    m.setCommand("record_draft_version", () => {
      throw new Error("disk full");
    });
    m.setCommand("plugin:clipboard-manager|write_text", () => {
      throw new Error("clipboard busy");
    });
  });
  await otherNote(page).click(); // the left note's save, its draft and the clipboard all fail
  await page.waitForTimeout(800);
  await requestClose(page, "quit");
  await expect(quitPrompt(page)).toBeVisible({ timeout: 4000 });
  await expect(quitPrompt(page)).toContainText("disk full");
  await page.waitForTimeout(300);
  expect(await closedSeqs(page)).toEqual([]);
  await quitPrompt(page).getByRole("button", { name: "Don't quit" }).click();
  await expect(quitPrompt(page)).toHaveCount(0);
  expect(await closedSeqs(page)).toEqual([]);
  void editor;
});

// --- v0.36 fix round 13 (closes run one at a time; Terra review of round 12) -----------------

const closed = (page: Page) =>
  page.evaluate(() => ((window as unknown as { __closed?: { seq: number; mode: string }[] }).__closed ?? []).map((c) => `${c.mode}:${c.seq}`));
const cancels = (page: Page) => page.evaluate(() => (window as unknown as { __closeCancels?: unknown[] }).__closeCancels ?? []);
const savingOverlay = (page: Page) => page.getByText("Saving your notes before quitting…");
/** Every later save fails (200 ms), and so does History's draft: a left note's text is held. */
async function savesAndDraftsFail(page: Page) {
  await page.evaluate(() => {
    const m = (window as unknown as MockWindow).__tesseract_mock;
    m.setCommand("update_object", () => new Promise((_, reject) => setTimeout(() => reject(new Error("disk full")), 200)));
    m.setCommand("record_draft_version", () => {
      throw new Error("disk full");
    });
  });
}

test("v0_36 hide then Quit: the hide finishes as a hide, then the Quit runs its own wait (round 13)", async ({ page }) => {
  await typeInNote(page, " R13-HIDEQUIT");
  await lateWrites(page, "update_object", 1200);
  await requestClose(page, "hide");
  await requestClose(page, "quit"); // while the hide still saves: queued, not joined
  await page.waitForTimeout(600);
  expect(await closed(page)).toEqual([]); // the hide still saves; the quit hasn't started
  // The hide ends as a hide; then the quit starts fresh (seq 2) — nothing left to wait for.
  await expect.poll(async () => closed(page), { timeout: 4000 }).toEqual(["hide:1", "quit:2"]);
  expect(await storedContent(page, NOTE_ID)).toContain("R13-HIDEQUIT");
});

test("v0_36 Quit then hide: Don't quit ends the quit, then the hide runs as a hide (round 13)", async ({ page }) => {
  const editor = await typeInNote(page, " R13-QUITHIDE");
  await brokenSaves(page);
  await requestClose(page, "quit");
  await expect(quitPrompt(page)).toBeVisible({ timeout: 4000 });
  await requestClose(page, "hide"); // ✕-to-tray while the question is up: waits its turn
  await page.waitForTimeout(300);
  expect(await closed(page)).toEqual([]);
  await quitPrompt(page).getByRole("button", { name: "Don't quit" }).click();
  await expect(quitPrompt(page)).toHaveCount(0);
  expect(await cancels(page)).toEqual([1]);
  await expect.poll(async () => closed(page), { timeout: 4000 }).toEqual(["hide:2"]);
  await expect(editor).toHaveAttribute("contenteditable", "true");
  await expect(editor).toContainText("R13-QUITHIDE");
});

test("v0_36 an updater restart during a quit's question gets its own question after Don't quit (round 13)", async ({ page }) => {
  await typeInNote(page, " R13-UPDATER");
  await brokenSaves(page);
  await requestClose(page, "quit");
  await expect(quitPrompt(page)).toBeVisible({ timeout: 4000 });
  await requestClose(page, "restart");
  await quitPrompt(page).getByRole("button", { name: "Don't quit" }).click();
  // The restart starts fresh: its own wait (the save still fails), then its own question.
  await expect(savingOverlay(page)).toBeVisible();
  await expect(quitPrompt(page)).toBeVisible({ timeout: 4000 });
  expect(await page.evaluate(() => (window as unknown as { __closeAcks?: unknown[] }).__closeAcks)).toEqual([1, 2]);
  await quitPrompt(page).getByRole("button", { name: "Copy text and quit" }).click();
  await expect.poll(async () => closed(page), { timeout: 4000 }).toEqual(["restart:2"]);
  expect(await clipboard(page)).toContain("R13-UPDATER");
});

test("v0_36 a Quit and a restart queued behind a quitting close are moot (round 13)", async ({ page }) => {
  await typeInNote(page, " R13-MOOT");
  await brokenSaves(page);
  await requestClose(page, "close");
  await expect(quitPrompt(page)).toBeVisible({ timeout: 4000 });
  await requestClose(page, "quit");
  await requestClose(page, "restart");
  await quitPrompt(page).getByRole("button", { name: "Copy text and quit" }).click();
  await expect.poll(async () => closed(page), { timeout: 4000 }).toEqual(["close:1"]);
  await page.waitForTimeout(500);
  expect(await closed(page)).toEqual(["close:1"]);
  await expect(quitPrompt(page)).toHaveCount(0);
});

test("v0_36 Don't quit, then a new ✕ starts a fresh close with its own question (round 13)", async ({ page }) => {
  await typeInNote(page, " R13-FRESH");
  await brokenSaves(page);
  await requestClose(page, "quit");
  await quitPrompt(page).getByRole("button", { name: "Don't quit" }).click();
  await expect(quitPrompt(page)).toHaveCount(0);
  await page.waitForTimeout(300);
  await expect(savingOverlay(page)).toHaveCount(0); // nothing came back by itself
  await requestClose(page, "close");
  await expect(quitPrompt(page)).toBeVisible({ timeout: 4000 });
  await page.evaluate(() => (window as unknown as { __healSaves: () => void }).__healSaves());
  await quitPrompt(page).getByRole("button", { name: "Try again" }).click();
  await expect.poll(async () => closed(page), { timeout: 4000 }).toEqual(["close:2"]);
  expect(await storedContent(page, NOTE_ID)).toContain("R13-FRESH");
});

test("v0_36 a stale finish is ignored: showing the window ends the hide, nothing hides (round 13)", async ({ page }) => {
  const editor = await typeInNote(page, " R13-STALE");
  await lateWrites(page, "update_object", 1000);
  await requestClose(page, "hide");
  await page.waitForTimeout(200);
  await showWindow(page); // tray Open while the hide still saves
  await page.waitForTimeout(1500); // the hide's save lands; its finish_close is stale
  expect(await closed(page)).toEqual([]);
  await expect(editor).toHaveAttribute("contenteditable", "true");
  expect(await storedContent(page, NOTE_ID)).toContain("R13-STALE");
  // The next close is a fresh one and works.
  await requestClose(page, "quit");
  await expect.poll(async () => closed(page), { timeout: 4000 }).toEqual(["quit:2"]);
});

test("v0_36 two left notes whose saves and drafts fail are both on the clipboard, and the quit's copy keeps both (review r12, P2-4)", async ({ page }) => {
  await typeInNote(page, " R13-FIRST");
  await savesAndDraftsFail(page);
  await otherNote(page).click(); // the first note is left: save, draft fail → clipboard
  const second = page.locator(".ProseMirror").first();
  await expect(second).not.toContainText("R13-FIRST");
  await second.click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type(" R13-SECOND");
  await page.locator("aside").first().getByText(NOTE).first().click(); // the second is left too
  await expect.poll(async () => clipboard(page), { timeout: 4000 }).toContain("R13-SECOND");
  const both = await clipboard(page);
  expect(both).toContain("R13-FIRST"); // the second rescue didn't overwrite the first
  expect(both).toContain(`=== ${NOTE}`); // each under its note's name
  // The clipboard isn't safe: the quit still asks, and its one copy keeps both.
  await page.evaluate(() => {
    const w = window as unknown as MockWindow & { __copies?: string[] };
    w.__tesseract_mock.setCommand("plugin:clipboard-manager|write_text", (a) => {
      (w.__copies ??= []).push(String(a.text));
      return null;
    });
  });
  await requestClose(page, "quit");
  await expect(quitPrompt(page)).toContainText("disk full", { timeout: 4000 });
  await quitPrompt(page).getByRole("button", { name: "Copy text and quit" }).click();
  await expect.poll(async () => closed(page), { timeout: 4000 }).toEqual(["quit:1"]);
  const copies = await page.evaluate(() => (window as unknown as { __copies?: string[] }).__copies ?? []);
  expect(copies).toHaveLength(1);
  expect(copies[0]).toContain("R13-FIRST");
  expect(copies[0]).toContain("R13-SECOND");
});

test("v0_36 a card's refused save rescues the newest typing, not the older queued text (review r12, P2-3)", async ({ page }) => {
  await open(page);
  await page.locator(".board-card").filter({ hasText: "Field notes" }).first().dblclick();
  const card = page.locator(".board-card").filter({ hasText: "They never named a folder" }).first();
  await card.waitFor();
  await card.dblclick();
  await card.locator(".ProseMirror").waitFor();
  await lateWrites(page, "update_object", 2500);
  await page.evaluate(() =>
    (window as unknown as MockWindow).__tesseract_mock.setCommand("record_draft_version", () => {
      throw new Error("disk full"); // the refusal's draft fails: the text goes to the clipboard, held
    }),
  );
  await page.keyboard.press("Control+End");
  await page.keyboard.type(" R13-QUEUED");
  // The autosave is sent 600 ms after the last key and answers 2.5 s later (refused). The newer
  // typing comes ~400 ms before that answer, so its own autosave (600 ms) hasn't run yet: only
  // the card holds it when the refusal closes the card.
  await page.waitForTimeout(2700);
  await page.keyboard.type(" R13-NEWER");
  await phoneEdit(page, "obj-note-field", "PHONE-R13 written on the phone", { announce: false });
  await expect(card.locator(".ProseMirror")).toHaveCount(0, { timeout: 3000 }); // refused: closed
  await expect.poll(async () => clipboard(page), { timeout: 3000 }).toContain("R13-NEWER");
  await requestClose(page, "quit");
  await expect(quitPrompt(page)).toContainText("disk full", { timeout: 4000 });
  await quitPrompt(page).getByRole("button", { name: "Copy text and quit" }).click();
  await expect.poll(async () => closed(page), { timeout: 4000 }).toEqual(["quit:1"]);
  const text = await clipboard(page);
  expect(text).toContain("R13-QUEUED");
  expect(text).toContain("R13-NEWER");
});

test("v0_36 Try again with a slow History retry comes back to a working question (review r12, P2-5)", async ({ page }) => {
  test.setTimeout(45_000);
  await typeInNote(page, " R13-RETRY");
  await savesAndDraftsFail(page);
  await otherNote(page).click(); // left: save and draft fail; held
  await page.waitForTimeout(800);
  await requestClose(page, "quit");
  await expect(quitPrompt(page)).toContainText("disk full", { timeout: 4000 });
  // History is now very slow: Try again's retry doesn't answer within the wait.
  await page.evaluate(() =>
    (window as unknown as MockWindow).__tesseract_mock.setCommand("record_draft_version", () => new Promise(() => {})),
  );
  await quitPrompt(page).getByRole("button", { name: "Try again" }).click();
  await expect(savingOverlay(page)).toBeVisible();
  await expect(quitPrompt(page)).toContainText("taking longer", { timeout: 13_000 });
  await quitPrompt(page).getByRole("button", { name: "Copy text and quit" }).click();
  await expect.poll(async () => closed(page), { timeout: 4000 }).toEqual(["quit:1"]);
  expect(await clipboard(page)).toContain("R13-RETRY");
});

// --- v0.36 fix round 14 (Terra review of round 13) -------------------------------------------

test("v0_36 a slow first rescue can't land over the later ones or the quit's copy (review r13, P2-1)", async ({ page }) => {
  test.setTimeout(45_000);
  await typeInNote(page, " R14-FIRST");
  await savesAndDraftsFail(page);
  // The first clipboard command is slow; every later one is quick.
  await page.evaluate(() => {
    const w = window as unknown as MockWindow & { __releaseFirst?: () => void; __clipCalls?: number };
    const real = w.__tesseract_mock.getCommand("plugin:clipboard-manager|write_text")!;
    w.__clipCalls = 0;
    w.__tesseract_mock.setCommand("plugin:clipboard-manager|write_text", (a) => {
      w.__clipCalls = (w.__clipCalls ?? 0) + 1;
      if (w.__clipCalls > 1) return real(a);
      return new Promise((resolve) => {
        w.__releaseFirst = () => resolve(real(a));
      });
    });
  });
  await otherNote(page).click(); // the first note is left: its rescue's clipboard write hangs
  await expect.poll(() => page.evaluate(() => (window as unknown as { __clipCalls?: number }).__clipCalls)).toBe(1);
  const second = page.locator(".ProseMirror").first();
  await expect(second).not.toContainText("R14-FIRST");
  await second.click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type(" R14-SECOND");
  await page.locator("aside").first().getByText(NOTE).first().click(); // the second rescue
  await page.waitForTimeout(600);
  await requestClose(page, "quit");
  // The hung rescue is a tracked write, so the quit waits it out (10 s), then asks.
  await expect(quitPrompt(page)).toBeVisible({ timeout: 13_000 });
  await quitPrompt(page).getByRole("button", { name: "Copy text and quit" }).click();
  await page.waitForTimeout(300);
  // The first write finally lands — after the others were asked for.
  await page.evaluate(() => (window as unknown as { __releaseFirst: () => void }).__releaseFirst());
  await expect.poll(async () => closed(page), { timeout: 4000 }).toEqual(["quit:1"]);
  await page.waitForTimeout(300);
  const text = await clipboard(page);
  expect(text).toContain("R14-FIRST");
  expect(text).toContain("R14-SECOND");
});

// --- v0.36 fix round 15 (Terra review of round 14) -------------------------------------------

async function openFieldCard(page: Page) {
  await open(page);
  await page.locator(".board-card").filter({ hasText: "Field notes" }).first().dblclick();
  const card = page.locator(".board-card").filter({ hasText: "They never named a folder" }).first();
  await card.waitFor();
  await card.dblclick();
  await card.locator(".ProseMirror").waitFor();
  return card;
}

test("v0_36 a failed older card save never comes back over a newer one that saved (review r14, P2-1)", async ({ page }) => {
  const card = await openFieldCard(page);
  // The first save hangs until it is failed by hand; every later one works.
  await page.evaluate(() => {
    const w = window as unknown as MockWindow & { __failFirst?: () => void };
    const real = w.__tesseract_mock.getCommand("update_object")!;
    let n = 0;
    w.__tesseract_mock.setCommand("update_object", (a) => {
      n += 1;
      if (n > 1) return real(a);
      return new Promise((_, reject) => {
        w.__failFirst = () => reject(new Error("disk full"));
      });
    });
  });
  await page.keyboard.press("Control+End");
  await page.keyboard.type(" R15-A");
  await page.waitForTimeout(800); // A's save is sent, and hangs
  await page.keyboard.type(" R15-B");
  await page.waitForTimeout(800); // B's save is queued behind A
  await page.evaluate(() => (window as unknown as { __failFirst: () => void }).__failFirst());
  await expect.poll(async () => storedContent(page, "obj-note-field"), { timeout: 3000 }).toContain("R15-B");
  // Leaving the card flushes whatever it still holds: never A over B.
  await card.locator(".ProseMirror").press("Escape");
  await expect(card.locator(".ProseMirror")).toHaveCount(0, { timeout: 3000 });
  await page.waitForTimeout(800);
  expect(await storedContent(page, "obj-note-field")).toContain("R15-B");
});

test("v0_36 a card conflict whose History and clipboard both fail says so, and Copy typing tries again (review r14, P3-1)", async ({ page }) => {
  const card = await openFieldCard(page);
  await page.evaluate(() => {
    const w = window as unknown as MockWindow & { __healClipboard?: () => void };
    const m = w.__tesseract_mock;
    const realClip = m.getCommand("plugin:clipboard-manager|write_text")!;
    m.setCommand("record_draft_version", () => {
      throw new Error("disk full");
    });
    m.setCommand("plugin:clipboard-manager|write_text", () => {
      throw new Error("clipboard busy");
    });
    w.__healClipboard = () => m.setCommand("plugin:clipboard-manager|write_text", realClip);
  });
  await phoneEdit(page, "obj-note-field", "PHONE-R15 written on the phone", { announce: false });
  await page.keyboard.press("Control+End");
  await page.keyboard.type(" R15-CONFLICT");
  const nowhere = page.locator("[data-sonner-toast]").filter({ hasText: "couldn't be put in History or on the clipboard" });
  await expect(nowhere).toBeVisible({ timeout: 4000 });
  await expect(page.locator("[data-sonner-toast]").filter({ hasText: "your typing is on the clipboard" })).toHaveCount(0);
  await page.evaluate(() => (window as unknown as { __healClipboard: () => void }).__healClipboard());
  await nowhere.getByRole("button", { name: "Copy typing" }).click();
  const copied = page.locator("[data-sonner-toast]").filter({ hasText: "your typing is on the clipboard" });
  await expect(copied).toBeVisible({ timeout: 3000 });
  await expect(copied.getByRole("button", { name: "Keep mine" })).toBeVisible();
  expect(await clipboard(page)).toContain("R15-CONFLICT");
  void card;
});

// --- v0.36 fix round 16 (full-pass reviews A2, B, C) ------------------------------------------

test("v0_36 a card refused after it closed keeps its newest queued text, not the refused one (full pass B, P2-1)", async ({ page }) => {
  const card = await openFieldCard(page);
  // The first save is held until released; then it reaches the (phone-changed) note and is refused.
  await page.evaluate(() => {
    const w = window as unknown as MockWindow & { __releaseA?: () => void };
    const real = w.__tesseract_mock.getCommand("update_object")!;
    let n = 0;
    w.__tesseract_mock.setCommand("update_object", (a) => {
      n += 1;
      if (n > 1) return real(a);
      return new Promise((resolve, reject) => {
        w.__releaseA = () => {
          try {
            resolve(real(a));
          } catch (e) {
            reject(e instanceof Error ? e : new Error(String(e)));
          }
        };
      });
    });
  });
  await page.keyboard.press("Control+End");
  await page.keyboard.type(" R16-A");
  await page.waitForTimeout(800); // A is sent, and held
  await phoneEdit(page, "obj-note-field", "PHONE-R16 written on the phone", { announce: false });
  await page.keyboard.type(" R16-B");
  await card.locator(".ProseMirror").press("Escape"); // B is queued behind A; the card closes
  await expect(card.locator(".ProseMirror")).toHaveCount(0, { timeout: 3000 });
  await page.evaluate(() => (window as unknown as { __releaseA: () => void }).__releaseA()); // A is refused
  await expect
    .poll(async () => (await versionsOf(page, "obj-note-field", "desktop")).some((c) => c.includes("R16-B")), { timeout: 4000 })
    .toBe(true);
  expect(await storedContent(page, "obj-note-field")).toContain("PHONE-R16"); // the phone's text stays the note
});

const reveals = (page: Page) => page.evaluate(() => (window as unknown as { __reveals?: number[] }).__reveals ?? []);
const windowHidden = (page: Page) => page.evaluate(() => (window as unknown as { __windowHidden?: boolean }).__windowHidden === true);

test("v0_36 tray Quit while hidden with a failing save shows the window for its question; Try again quits (full pass C, P2-1)", async ({ page }) => {
  const editor = await typeInNote(page, " R16-HIDDEN");
  await requestClose(page, "hide");
  await expect.poll(async () => closed(page), { timeout: 4000 }).toEqual(["hide:1"]);
  expect(await windowHidden(page)).toBe(true);
  await brokenSaves(page);
  // (In the app this typing would come before the hide; the mock's page stays usable.)
  await editor.click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type(" R16-MORE");
  await requestClose(page, "quit");
  await expect(quitPrompt(page)).toBeVisible({ timeout: 4000 });
  expect(await reveals(page)).toContain(2);
  expect(await windowHidden(page)).toBe(false);
  await page.evaluate(() => (window as unknown as { __healSaves: () => void }).__healSaves());
  await quitPrompt(page).getByRole("button", { name: "Try again" }).click();
  await expect.poll(async () => closed(page), { timeout: 4000 }).toEqual(["hide:1", "quit:2"]);
  expect(await storedContent(page, NOTE_ID)).toContain("R16-MORE");
});

test("v0_36 a Quit queued behind a hide shows the window for its question; Copy text and quit quits (full pass C, P2-1)", async ({ page }) => {
  await typeInNote(page, " R16-QUEUED");
  await brokenSaves(page);
  await requestClose(page, "hide");
  await requestClose(page, "quit"); // queued behind the hide
  await expect(quitPrompt(page)).toBeVisible({ timeout: 6000 });
  expect(await closed(page)).toEqual(["hide:1"]);
  expect(await reveals(page)).toEqual([2]);
  expect(await windowHidden(page)).toBe(false);
  await quitPrompt(page).getByRole("button", { name: "Copy text and quit" }).click();
  await expect.poll(async () => closed(page), { timeout: 4000 }).toEqual(["hide:1", "quit:2"]);
  expect(await clipboard(page)).toContain("R16-QUEUED");
});

test("v0_36 a hidden quit that waits 10 s shows the window first; Don't quit leaves it up and the queue empty (full pass C, P2-1)", async ({ page }) => {
  test.setTimeout(40_000);
  const editor = await typeInNote(page, " R16-SLOW");
  await requestClose(page, "hide");
  await expect.poll(async () => closed(page), { timeout: 4000 }).toEqual(["hide:1"]);
  await lateWrites(page, "update_object", 15_000);
  await editor.click();
  await page.keyboard.type(" R16-LATER");
  await requestClose(page, "quit");
  await expect(savingOverlay(page)).toBeVisible();
  await expect.poll(async () => reveals(page), { timeout: 2500 }).toEqual([2]); // after ~1 s, not 10
  expect(await windowHidden(page)).toBe(false);
  await expect(quitPrompt(page)).toContainText("taking longer", { timeout: 13_000 });
  await quitPrompt(page).getByRole("button", { name: "Don't quit" }).click();
  await expect(quitPrompt(page)).toHaveCount(0);
  expect(await cancels(page)).toEqual([2]);
  expect(await windowHidden(page)).toBe(false);
  // Nothing left waiting: the next close starts at once.
  await requestClose(page, "hide");
  await expect.poll(async () => closed(page), { timeout: 4000 }).toEqual(["hide:1", "hide:3"]);
});

test("v0_36 a quick quit never shows a hidden window (full pass C, P2-1)", async ({ page }) => {
  await typeInNote(page, " R16-QUICK");
  await requestClose(page, "hide");
  await expect.poll(async () => closed(page), { timeout: 4000 }).toEqual(["hide:1"]);
  await requestClose(page, "quit");
  await expect.poll(async () => closed(page), { timeout: 4000 }).toEqual(["hide:1", "quit:2"]);
  expect(await reveals(page)).toEqual([]);
});

test("v0_36 a stale Canvas save can't replace typing kept on leaving Notes (full pass A2)", async ({ page }) => {
  const card = await openFieldCard(page);
  // The card's first save commits at once, but its answer is held; the next save queues behind it.
  await page.evaluate(() => {
    const w = window as unknown as MockWindow & { __releaseC1?: () => void };
    const real = w.__tesseract_mock.getCommand("update_object")!;
    let n = 0;
    w.__tesseract_mock.setCommand("update_object", (a) => {
      n += 1;
      if (n > 1) return real(a);
      // Answered as Rust would: the row as it was stored then, not as it is when released.
      const out = structuredClone(real(a));
      return new Promise((resolve) => {
        w.__releaseC1 = () => resolve(out);
      });
    });
  });
  await page.keyboard.press("Control+End");
  await page.keyboard.type(" A2-C1");
  await page.waitForTimeout(800); // C1 is stored; its answer is held
  await page.keyboard.type(" A2-C");
  await card.locator(".ProseMirror").press("Escape"); // C queues behind C1; the card closes
  await expect(card.locator(".ProseMirror")).toHaveCount(0, { timeout: 3000 });
  // Fix round 20 (review r19): the note stays closed while the card's writes run — no editor
  // opens on C1 for the stale save C to land behind.
  await rail(page, "Notes");
  await page.locator("aside").first().getByText("They never named a folder").first().click();
  await expect(page.getByText("Still saving this note.")).toBeVisible({ timeout: 3000 });
  await page.evaluate(() => (window as unknown as { __releaseC1: () => void }).__releaseC1());
  // Once they settle it opens on C; then typing D, and the phone writes P before D is saved.
  const editor = page.locator(".ProseMirror").first();
  await expect(editor).toContainText("A2-C", { timeout: 4000 });
  expect(await storedContent(page, "obj-note-field")).toContain("A2-C");
  await editor.click();
  await page.keyboard.press("Control+End");
  const saveGate = await phoneFirstGate(page);
  await page.keyboard.type(" A2-D");
  await phoneEdit(page, "obj-note-field", "PHONE-A2 written on the phone");
  await saveGate.open(); // saves sent while typing reach the note after the phone edit
  await expect(page.getByRole("status", { name: "Changed on your phone" })).toBeVisible({ timeout: NOTICE_WAIT });
  // Leaving keeps D over P (P to History).
  await page.locator("aside").first().getByText(NOTE).first().click();
  await expect.poll(async () => storedContent(page, "obj-note-field"), { timeout: 3000 }).toContain("A2-D");
  await page.waitForTimeout(1000);
  expect(await storedContent(page, "obj-note-field")).toContain("A2-D"); // D not overwritten
  expect((await versionsOf(page, "obj-note-field", "phone")).some((c) => c.includes("PHONE-A2"))).toBe(true);
  // (A stale save landing after D is now impossible from here; the Rust compare-and-swap tests
  // `v0_36_a_stale_card_save_cant_replace_typing_kept_on_leaving_notes` and the conditional keep
  // cover it at the write.)
});

// --- v0.36 fix round 17 (Terra review of round 16) -------------------------------------------

for (const keepTiming of ["the keep answers at once", "the keep answers late"] as const) {
  test(`v0_36 a Notes save refused after leaving keeps the newest queued text, not the refused one (${keepTiming}, review r16)`, async ({ page }) => {
    const editor = await openNote(page);
    // The first save is held until released (then reaches the changed note and is refused).
    await page.evaluate(() => {
      const w = window as unknown as MockWindow & { __releaseA?: () => void; __updates?: number };
      const real = w.__tesseract_mock.getCommand("update_object")!;
      w.__updates = 0;
      w.__tesseract_mock.setCommand("update_object", (a) => {
        w.__updates = (w.__updates ?? 0) + 1;
        if (w.__updates > 1) return real(a);
        return new Promise((resolve, reject) => {
          w.__releaseA = () => {
            try {
              resolve(real(a));
            } catch (e) {
              reject(e instanceof Error ? e : new Error(String(e)));
            }
          };
        });
      });
    });
    if (keepTiming === "the keep answers late") await lateAnswers(page, "keep_desktop_typing", 800);
    await editor.click();
    await page.keyboard.press("Control+End");
    await page.keyboard.type(" R17-A");
    await page.waitForTimeout(800); // A is sent, and held
    await page.keyboard.type(" R17-B");
    await page.waitForTimeout(800); // B's autosave queues behind A
    await phoneEdit(page, NOTE_ID, "PHONE-R17 written on the phone", { announce: false }); // no strip yet
    await otherNote(page).click(); // leave before A answers
    await page.evaluate(() => (window as unknown as { __releaseA: () => void }).__releaseA()); // A refused
    // Fix round 21 (Amendment 7): the phone's edit was never shown, so it stays the note; the
    // NEWEST queued text (B, not the refused A) is what goes to History as unsaved typing.
    await expect
      .poll(async () => (await versionsOf(page, NOTE_ID, "desktop")).some((c) => c.includes("R17-B")), { timeout: 4000 })
      .toBe(true);
    await page.waitForTimeout(1200); // whatever was queued has had its turn
    expect(await storedContent(page, NOTE_ID)).toContain("PHONE-R17");
    expect(await storedContent(page, NOTE_ID)).not.toContain("R17-A");
    // The queued saves were dropped, not sent on the old base or over the kept text.
    expect(await page.evaluate(() => (window as unknown as { __updates: number }).__updates)).toBe(1);
  });
}

// --- v0.36 fix round 18 (Terra review of round 17) -------------------------------------------

test("v0_36 a hide's keep that resumes late writes nothing over newer text (review r17)", async ({ page }) => {
  test.setTimeout(30_000);
  const editor = await openNote(page);
  // Save A is held until released; keeps are counted.
  await page.evaluate(() => {
    const w = window as unknown as MockWindow & { __releaseA?: () => void; __keeps?: number };
    const m = w.__tesseract_mock;
    const realUpdate = m.getCommand("update_object")!;
    const realKeep = m.getCommand("keep_desktop_typing")!;
    let n = 0;
    w.__keeps = 0;
    m.setCommand("keep_desktop_typing", (a) => {
      w.__keeps = (w.__keeps ?? 0) + 1;
      return realKeep(a);
    });
    m.setCommand("update_object", (a) => {
      n += 1;
      if (n > 1) return realUpdate(a);
      return new Promise((resolve, reject) => {
        w.__releaseA = () => {
          try {
            resolve(realUpdate(a));
          } catch (e) {
            reject(e instanceof Error ? e : new Error(String(e)));
          }
        };
      });
    });
  });
  await editor.click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type(" R18-A");
  await page.waitForTimeout(800); // A is sent, and held
  await page.keyboard.type(" R18-B");
  await phoneEdit(page, NOTE_ID, "PHONE-R18 written on the phone");
  await expect(page.getByRole("status", { name: "Changed on your phone" })).toBeVisible({ timeout: NOTICE_WAIT });
  // ✕ to the tray: its keep waits for A, past the hide's budget; the hide goes ahead.
  await requestClose(page, "hide");
  await expect.poll(async () => closed(page), { timeout: 4000 }).toEqual(["hide:1"]);
  await showWindow(page);
  // Leave the note: the leave keeps B.
  await otherNote(page).click();
  await expect.poll(async () => storedContent(page, NOTE_ID), { timeout: 3000 }).toContain("R18-B");
  // Fix round 20: reopening waits while A (and the old hide's keep waiting on it) still run.
  await page.locator("aside").first().getByText(NOTE).first().click();
  await expect(page.getByText("Still saving this note.")).toBeVisible({ timeout: 3000 });
  // A answers: the old hide's keep resumes — and must write nothing; then the note opens.
  await page.evaluate(() => (window as unknown as { __releaseA: () => void }).__releaseA());
  const reopened = page.locator(".ProseMirror").first();
  await expect(reopened).toContainText("R18-B");
  await reopened.click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type(" R18-C");
  await expect.poll(async () => storedContent(page, NOTE_ID), { timeout: 3000 }).toContain("R18-C");
  await page.waitForTimeout(1200);
  expect(await storedContent(page, NOTE_ID)).toContain("R18-C");
  expect(await page.evaluate(() => (window as unknown as { __keeps: number }).__keeps)).toBe(1); // only the leave's keep
  expect((await versionsOf(page, NOTE_ID, "phone")).some((c) => c.includes("PHONE-R18"))).toBe(true);
});

test("v0_36 a timed-out hide's keep and the quit after it keep the typing once (review r17)", async ({ page }) => {
  test.setTimeout(30_000);
  const editor = await openNote(page);
  await page.evaluate(() => {
    const w = window as unknown as MockWindow & { __releaseA?: () => void; __keeps?: number };
    const m = w.__tesseract_mock;
    const realUpdate = m.getCommand("update_object")!;
    const realKeep = m.getCommand("keep_desktop_typing")!;
    let n = 0;
    w.__keeps = 0;
    m.setCommand("keep_desktop_typing", (a) => {
      w.__keeps = (w.__keeps ?? 0) + 1;
      return realKeep(a);
    });
    m.setCommand("update_object", (a) => {
      n += 1;
      if (n > 1) return realUpdate(a);
      return new Promise((resolve, reject) => {
        w.__releaseA = () => {
          try {
            resolve(realUpdate(a));
          } catch (e) {
            reject(e instanceof Error ? e : new Error(String(e)));
          }
        };
      });
    });
  });
  await editor.click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type(" R18Q-A");
  await page.waitForTimeout(800);
  await page.keyboard.type(" R18Q-B");
  await phoneEdit(page, NOTE_ID, "PHONE-R18Q written on the phone");
  await expect(page.getByRole("status", { name: "Changed on your phone" })).toBeVisible({ timeout: NOTICE_WAIT });
  await requestClose(page, "hide"); // its keep waits for A past the budget
  await expect.poll(async () => closed(page), { timeout: 4000 }).toEqual(["hide:1"]);
  await requestClose(page, "quit"); // a second keep for the same typing, also waiting for A
  await expect(savingOverlay(page)).toBeVisible();
  await page.evaluate(() => (window as unknown as { __releaseA: () => void }).__releaseA());
  await expect.poll(async () => closed(page), { timeout: 5000 }).toEqual(["hide:1", "quit:2"]);
  expect(await storedContent(page, NOTE_ID)).toContain("R18Q-B");
  expect(await page.evaluate(() => (window as unknown as { __keeps: number }).__keeps)).toBe(1); // only the owner wrote
});

// --- v0.36 fix round 19 (Terra review of round 18) -------------------------------------------

/** Strip up with typing A; a hide whose keep of A is held (past the hide budget); the window back;
 *  then typing B. `fail`: every keep fails (the held one when released). */
async function typeAfterHeldHideKeep(page: Page, fail: boolean) {
  const editor = await openNote(page);
  await editor.click();
  await page.keyboard.press("Control+End");
  const saveGate = await phoneFirstGate(page);
  await page.keyboard.type(" R19-A");
  await phoneEdit(page, NOTE_ID, "PHONE-R19 written on the phone");
  await saveGate.open();
  await expect(page.getByRole("status", { name: "Changed on your phone" })).toBeVisible({ timeout: NOTICE_WAIT });
  await page.evaluate((fail) => {
    const w = window as unknown as MockWindow & { __releaseKeep?: () => void; __keeps?: string[] };
    const m = w.__tesseract_mock;
    const real = m.getCommand("keep_desktop_typing")!;
    w.__keeps = [];
    m.setCommand("keep_desktop_typing", (a) => {
      const content = String((a.patch as { content?: string }).content ?? "");
      w.__keeps!.push(content);
      if (w.__keeps!.length > 1) {
        if (fail) throw new Error("disk full");
        return real(a);
      }
      return new Promise((resolve, reject) => {
        w.__releaseKeep = () => {
          if (fail) reject(new Error("disk full"));
          else resolve(real(a));
        };
      });
    });
  }, fail);
  await requestClose(page, "hide"); // keeps A; the keep is held past the budget
  await expect.poll(async () => closed(page), { timeout: 4000 }).toEqual(["hide:1"]);
  await showWindow(page);
  await editor.click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type(" R19-B");
  return editor;
}
const keeps = (page: Page) => page.evaluate(() => (window as unknown as { __keeps: string[] }).__keeps);
const releaseKeep = (page: Page) => page.evaluate(() => (window as unknown as { __releaseKeep: () => void }).__releaseKeep());

test("v0_36 typing after a timed-out hide's keep is kept when the note is left (review r18, a)", async ({ page }) => {
  await typeAfterHeldHideKeep(page, false);
  await otherNote(page).click(); // the hide's keep of A is still running
  await expect.poll(async () => (await keeps(page)).length, { timeout: 3000 }).toBeGreaterThanOrEqual(1);
  await releaseKeep(page);
  await expect.poll(async () => storedContent(page, NOTE_ID), { timeout: 4000 }).toContain("R19-B");
  const sent = await keeps(page);
  expect(sent).toHaveLength(2); // A, then B — B after A, so B is the note
  expect(sent[1]).toContain("R19-B");
  expect((await versionsOf(page, NOTE_ID, "phone")).some((c) => c.includes("PHONE-R19"))).toBe(true);
});

test("v0_36 typing after a timed-out hide's keep is kept before quitting (review r18, b)", async ({ page }) => {
  await typeAfterHeldHideKeep(page, false);
  await requestClose(page, "quit");
  await expect(savingOverlay(page)).toBeVisible();
  await page.waitForTimeout(500);
  expect(await closed(page)).toEqual(["hide:1"]); // not quitting over the unsent B
  await releaseKeep(page);
  await expect.poll(async () => closed(page), { timeout: 5000 }).toEqual(["hide:1", "quit:2"]);
  expect(await storedContent(page, NOTE_ID)).toContain("R19-B");
  expect((await keeps(page)).at(-1)).toContain("R19-B");
});

test("v0_36 typing after a timed-out hide's keep is rescued when every keep fails (review r18, c)", async ({ page }) => {
  await typeAfterHeldHideKeep(page, true);
  await otherNote(page).click();
  await releaseKeep(page); // A's keep fails (drafted); B's keep is sent after it, and fails too
  await expect
    .poll(async () => (await versionsOf(page, NOTE_ID, "desktop")).some((c) => c.includes("R19-B")), { timeout: 4000 })
    .toBe(true);
  expect((await versionsOf(page, NOTE_ID, "desktop")).some((c) => c.includes("R19-A"))).toBe(true);
});

test("v0_36 quit reports typing after a running keep as unsaved (review r18)", async ({ page }) => {
  test.setTimeout(60_000);
  await typeAfterHeldHideKeep(page, false);
  // Every later keep hangs too: the quit asks after 10 s, and Copy text and quit must carry B.
  await page.evaluate(() =>
    (window as unknown as MockWindow).__tesseract_mock.setCommand("keep_desktop_typing", (a) => {
      (window as unknown as { __keeps: string[] }).__keeps.push(String((a.patch as { content?: string }).content ?? ""));
      return new Promise(() => {});
    }),
  );
  await requestClose(page, "quit");
  await expect(quitPrompt(page)).toBeVisible({ timeout: 13_000 });
  await quitPrompt(page).getByRole("button", { name: "Copy text and quit" }).click();
  await expect.poll(async () => closed(page), { timeout: 4000 }).toEqual(["hide:1", "quit:2"]);
  expect(await clipboard(page)).toContain("R19-B");
});

// --- v0.36 fix round 20 (Terra review of round 19) -------------------------------------------

/** After `typeAfterHeldHideKeep`: the next keep (B's) is held too, until `__releaseB`. */
async function holdNextKeep(page: Page) {
  await page.evaluate(() => {
    const w = window as unknown as MockWindow & { __releaseB?: () => void; __keeps: string[] };
    const m = w.__tesseract_mock;
    const keepA = m.getCommand("keep_desktop_typing")!; // A's handler: A is already sent and held
    m.setCommand("keep_desktop_typing", (a) => {
      w.__keeps.push(String((a.patch as { content?: string }).content ?? ""));
      return new Promise((resolve, reject) => {
        w.__releaseB = () => {
          // Answered as Rust would: B's keep against the note as stored when it is released.
          m.setCommand("keep_desktop_typing", keepA);
          try {
            w.__keeps.pop(); // keepA counts it again
            resolve(keepA(a));
          } catch (e) {
            reject(e instanceof Error ? e : new Error(String(e)));
          }
        };
      });
    });
  });
}
const releaseB = (page: Page) => page.evaluate(() => (window as unknown as { __releaseB: () => void }).__releaseB());

test("v0_36 a chained keep can't land under a newer editor: the note stays closed until it settles (review r19)", async ({ page }) => {
  await typeAfterHeldHideKeep(page, false); // keep A held past the hide; B typed
  await holdNextKeep(page);
  await otherNote(page).click(); // leave: keep B, chained behind A
  await releaseKeep(page); // A lands; B is sent and held
  await expect.poll(async () => storedContent(page, NOTE_ID), { timeout: 3000 }).toContain("R19-A");
  // Reopen while B is still running: the note stays closed — no editor on A to save C over.
  await page.locator("aside").first().getByText(NOTE).first().click();
  await expect(page.getByText("Still saving this note.")).toBeVisible({ timeout: 3000 });
  await page.waitForTimeout(500);
  await expect(page.getByText("Still saving this note.")).toBeVisible();
  await releaseB(page); // B lands (it may replace exactly A, the keep it follows)
  const reopened = page.locator(".ProseMirror").first();
  await expect(reopened).toContainText("R19-B", { timeout: 4000 }); // opened on B, not A
  await reopened.click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type(" R20-C");
  await expect.poll(async () => storedContent(page, NOTE_ID), { timeout: 3000 }).toContain("R20-C");
  await page.waitForTimeout(800);
  expect(await storedContent(page, NOTE_ID)).toContain("R20-C"); // C stays current
});

test("v0_36 a chained keep whose note changed meanwhile is refused and kept as unsaved typing (review r19)", async ({ page }) => {
  await typeAfterHeldHideKeep(page, false);
  await holdNextKeep(page);
  await otherNote(page).click(); // keep B, chained behind A
  await releaseKeep(page); // A lands
  await expect.poll(async () => storedContent(page, NOTE_ID), { timeout: 3000 }).toContain("R19-A");
  // Something else writes the note before B lands (here the phone, unannounced).
  await phoneEdit(page, NOTE_ID, "PHONE-R20 written later", { announce: false });
  await releaseB(page); // B is refused: it was decided against A and the strip's text, not this
  await expect
    .poll(async () => (await versionsOf(page, NOTE_ID, "desktop")).some((c) => c.includes("R19-B")), { timeout: 4000 })
    .toBe(true);
  expect(await storedContent(page, NOTE_ID)).toContain("PHONE-R20");
  expect(await storedContent(page, NOTE_ID)).not.toContain("R19-B");
  // And the note opens on what is stored, not on B's optimistic text.
  await page.locator("aside").first().getByText("PHONE-R20").first().click(); // the list shows the stored title
  await expect(page.locator(".ProseMirror").first()).toContainText("PHONE-R20", { timeout: 4000 });
});

// --- v0.36 fix round 21 (Terra review of round 20) -------------------------------------------

test("v0_36 a save refused after leaving can't authorise phone edits it never saw: B then C stay (review r20, P2-1)", async ({ page }) => {
  const editor = await openNote(page);
  await page.evaluate(() => {
    const w = window as unknown as MockWindow & { __releaseA?: () => void };
    const real = w.__tesseract_mock.getCommand("update_object")!;
    let n = 0;
    w.__tesseract_mock.setCommand("update_object", (a) => {
      n += 1;
      if (n > 1) return real(a);
      return new Promise((resolve, reject) => {
        w.__releaseA = () => {
          try {
            resolve(real(a));
          } catch (e) {
            reject(e instanceof Error ? e : new Error(String(e)));
          }
        };
      });
    });
  });
  await editor.click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type(" R21-TYPED");
  await page.waitForTimeout(800); // the save is sent, and held
  await otherNote(page).click(); // leave before it answers
  await phoneEdit(page, NOTE_ID, "PHONE-R21-B written first", { announce: false });
  await phoneEdit(page, NOTE_ID, "PHONE-R21-C written second", { announce: false });
  await page.evaluate(() => (window as unknown as { __releaseA: () => void }).__releaseA()); // refused
  await expect
    .poll(async () => (await versionsOf(page, NOTE_ID, "desktop")).some((c) => c.includes("R21-TYPED")), { timeout: 4000 })
    .toBe(true);
  await page.waitForTimeout(500);
  expect(await storedContent(page, NOTE_ID)).toContain("PHONE-R21-C"); // C stays current
  expect(await storedContent(page, NOTE_ID)).not.toContain("R21-TYPED");
});

test("v0_36 a cleared note's refused typing is really in History (review r20, P3-4)", async ({ page }) => {
  const editor = await openNote(page);
  const draftsBefore = (await versionsOf(page, NOTE_ID, "desktop")).length;
  await editor.click();
  const saveGate = await phoneFirstGate(page);
  await page.keyboard.press("Control+A");
  await page.keyboard.press("Delete"); // the user clears the note
  await phoneEdit(page, NOTE_ID, "PHONE-R21-BLANK written on the phone", { announce: false });
  await saveGate.open();
  await otherNote(page).click(); // the refused save's keep is refused too (the phone edit was unseen)
  await expect(page.getByText("It's in the note's history as Unsaved typing")).toBeVisible({ timeout: 4000 });
  const drafts = await versionsOf(page, NOTE_ID, "desktop");
  expect(drafts.length).toBe(draftsBefore + 1); // a version exists for what the toast says
  expect(drafts.some((c) => !c.includes("nothing above release") && !c.includes("PHONE-R21-BLANK"))).toBe(true);
  expect(await storedContent(page, NOTE_ID)).toContain("PHONE-R21-BLANK");
});

test("v0_36 a closed card's saved text is what reopens, even when the refresh is slow (review r20, P3-3)", async ({ page }) => {
  // Notes first, so its list is cached; then the card.
  await openNote(page);
  const card = await openFieldCard(page);
  // From now on every read is slow (6 s): only what the save's own answer seeded can show sooner.
  await page.evaluate(() => {
    const m = (window as unknown as MockWindow).__tesseract_mock;
    for (const cmd of ["get_object", "list_objects"]) {
      const real = m.getCommand(cmd)!;
      m.setCommand(cmd, (a) => new Promise((resolve) => setTimeout(() => resolve(real(a)), 6000)));
    }
  });
  await page.keyboard.press("Control+End");
  await page.keyboard.type(" R21-CARD");
  await card.locator(".ProseMirror").press("Escape"); // closes; its save is sent and lands
  await page.waitForTimeout(1000);
  await rail(page, "Notes");
  await page.locator("aside").first().getByText("They never named a folder").first().click();
  await expect(page.locator(".ProseMirror").first()).toContainText("R21-CARD", { timeout: 2500 });
});

// --- v0.36 fix round 22 (Terra review of round 21) -------------------------------------------

test("v0_36 a card's Keep mine never replaces a body it didn't offer; it asks again (review r21, P2-1)", async ({ page }) => {
  const card = await openFieldCard(page);
  await page.keyboard.press("Control+End");
  const saveGate = await phoneFirstGate(page);
  await page.keyboard.type(" R22-MINE");
  await phoneEdit(page, "obj-note-field", "PHONE-R22-B written on the phone", { announce: false });
  await saveGate.open(); // the card's save is refused: B is what the card now shows
  const offer = page.locator("[data-sonner-toast]").filter({ hasText: "Changed on your phone. The card shows" });
  await expect(offer).toBeVisible({ timeout: 4000 });
  // Before Keep mine: the phone writes C, which the card never shows (its refresh is slow).
  await page.evaluate(() => {
    const m = (window as unknown as MockWindow).__tesseract_mock;
    const real = m.getCommand("list_canvas_objects");
    if (real) m.setCommand("list_canvas_objects", (a) => new Promise((r) => setTimeout(() => r(real(a)), 8000)));
  });
  await phoneEdit(page, "obj-note-field", "PHONE-R22-C written later", { announce: false });
  await offer.getByRole("button", { name: "Keep mine" }).click();
  const again = page.locator("[data-sonner-toast]").filter({ hasText: "The note changed again since" });
  await expect(again).toBeVisible({ timeout: 4000 });
  expect(await storedContent(page, "obj-note-field")).toContain("PHONE-R22-C"); // C stays current
  expect(await storedContent(page, "obj-note-field")).not.toContain("R22-MINE");
  expect((await versionsOf(page, "obj-note-field", "desktop")).some((c) => c.includes("R22-MINE"))).toBe(true);
  // A fresh decision about C: now Keep mine replaces C (C to History first).
  await again.getByRole("button", { name: "Keep mine" }).dispatchEvent("click"); // (sonner keeps an updated toast animating)
  await expect.poll(async () => storedContent(page, "obj-note-field"), { timeout: 3000 }).toContain("R22-MINE");
  expect((await versionsOf(page, "obj-note-field", "phone")).some((c) => c.includes("PHONE-R22-C"))).toBe(true);
  void card;
});
