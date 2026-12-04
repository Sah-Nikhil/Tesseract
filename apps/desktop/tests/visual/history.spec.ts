import { expect } from "@playwright/test";
import { test, open, rail, unhandledCommands } from "./fixtures";

/**
 * v0.35 (ADR-0055): a Note's version history on the Notes screen — the panel, the
 * read-only preview in the editor's place, the empty state, and a restore through the
 * in-app confirm. Driven in the browser mock, so it proves the UI and the order of its
 * calls, not the Rust (`cargo test --lib v0_35_` covers that; `user_test.md` § v0.35
 * the real app).
 */

const SHOTS = "../../screenshots/desktop";

for (const theme of ["light", "dark"] as const) {
  test.describe(`history (${theme})`, () => {
    test.use({ theme });

    test(`v0_35 the history panel lists versions and previews one read-only (${theme})`, async ({ page }) => {
      await open(page);
      await rail(page, "Notes");
      await page.getByText("Three things that moved").first().click();
      await page.locator(".ProseMirror").first().waitFor();

      await page.getByTitle("Version history").click();
      const panel = page.getByRole("complementary", { name: "Version history" });
      await expect(panel).toBeVisible();
      await expect(panel.getByRole("button")).toHaveCount(5); // close + four versions
      await expect(panel.getByText("40 min ago")).toBeVisible();
      await expect(panel.getByText("Phone")).toBeVisible();
      await expect(panel.getByText("Before restore")).toBeVisible();
      await page.screenshot({ path: `${SHOTS}/notes-history-${theme}.png` });

      await panel.getByText("3 h ago").click();
      const preview = page.getByLabel("Version content (read-only)");
      await expect(preview).toContainText("Added on the train");
      await expect(preview.locator(".ProseMirror")).toHaveAttribute("contenteditable", "false");
      await expect(page.getByRole("button", { name: "Restore this version" })).toBeVisible();
      await page.screenshot({ path: `${SHOTS}/notes-history-preview-${theme}.png` });

      await page.getByRole("button", { name: "Back to current" }).click();
      await expect(preview).toHaveCount(0);
      await expect(page.locator(".ProseMirror").first()).toContainText("nothing above release 0.9.0");
      expect(await unhandledCommands(page)).toEqual([]);
    });
  });
}

test("v0_35 a note with no history says so", async ({ page }) => {
  await open(page);
  await rail(page, "Notes");
  await page.getByText("Cosine similarity over raw").first().click();
  await page.getByTitle("Version history").click();
  await expect(page.getByText("No earlier versions yet")).toBeVisible();
  await page.screenshot({ path: `${SHOTS}/notes-history-empty-dark.png` });
});

test("v0_35 restore asks first, then the editor comes back with the old text", async ({ page }) => {
  await open(page);
  await rail(page, "Notes");
  await page.getByText("Three things that moved").first().click();
  await page.locator(".ProseMirror").first().waitFor();
  await page.getByTitle("Version history").click();
  const panel = page.getByRole("complementary", { name: "Version history" });
  await panel.getByText("3 h ago").click();
  await page.getByRole("button", { name: "Restore this version" }).click();

  // The app's own ConfirmDialog, never window.confirm.
  const dialog = page.getByRole("alertdialog");
  await expect(dialog).toContainText("Restore the version from");
  await page.screenshot({ path: `${SHOTS}/notes-history-confirm-dark.png` });
  await dialog.getByRole("button", { name: "Restore" }).click();

  await expect(page.getByLabel("Version content (read-only)")).toHaveCount(0);
  const editor = page.locator(".ProseMirror").first();
  await expect(editor).toContainText("Added on the train");
  await expect(editor).toHaveAttribute("contenteditable", "true");
  // The text it replaced is in the history now, marked as such.
  await expect(panel.getByText("Before restore")).toHaveCount(2);
  await page.screenshot({ path: `${SHOTS}/notes-history-restored-dark.png` });
  expect(await unhandledCommands(page)).toEqual([]);
});

for (const theme of ["light", "dark"] as const) {
  test.describe(`history setting (${theme})`, () => {
    test.use({ theme });

    test(`v0_35 Settings has a version history length, 30 days by default (${theme})`, async ({ page }) => {
      await open(page);
      await rail(page, "Settings");
      const trigger = page.getByRole("combobox", { name: "Version history" });
      await trigger.scrollIntoViewIfNeeded();
      await expect(trigger).toHaveText("30 days");
      await trigger.click();
      await expect(page.getByRole("option")).toHaveText(["1 week", "30 days", "90 days", "1 year", "Forever"]);
      await page.screenshot({ path: `${SHOTS}/settings-version-history-${theme}.png` });
      await page.getByRole("option", { name: "Forever" }).click();
      await expect(trigger).toHaveText("Forever");
    });
  });
}

// --- v0.35 re-check (R1, R2): the restore against the real editor -----------------------

type MockWindow = Window & {
  __tesseract_mock: {
    getCommand: (cmd: string) => ((args: Record<string, unknown>) => unknown) | undefined;
    setCommand: (cmd: string, handler: (args: Record<string, unknown>) => unknown) => void;
  };
  __updateCalls?: number;
};

const NOTE = "Three things that moved";
const OTHER = "Cosine similarity over raw";

async function openHistoryAndPick(page: import("@playwright/test").Page, label: string) {
  await page.getByTitle("Version history").click();
  const panel = page.getByRole("complementary", { name: "Version history" });
  await panel.getByText(label).click();
  return panel;
}

test("v0_35 locking an untouched editor saves nothing, so a newer phone body is what the restore keeps", async ({ page }) => {
  await open(page);
  await rail(page, "Notes");
  await page.getByText(NOTE).first().click();
  await page.locator(".ProseMirror").first().waitFor();
  // A phone push lands while the desktop editor shows the older text (it doesn't reload).
  await page.evaluate(() => {
    const w = window as unknown as MockWindow;
    const update = w.__tesseract_mock.getCommand("update_object")!;
    update({
      id: "obj-note-review",
      patch: {
        content: JSON.stringify({
          type: "doc",
          content: [{ type: "paragraph", content: [{ type: "text", text: "PHONE-BODY written on the train" }] }],
        }),
      },
    });
    w.__updateCalls = 0;
    w.__tesseract_mock.setCommand("update_object", (a) => {
      w.__updateCalls = (w.__updateCalls ?? 0) + 1;
      return update(a);
    });
  });
  const panel = await openHistoryAndPick(page, "3 h ago");
  await page.getByRole("button", { name: "Restore this version" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Restore" }).click();
  await expect(page.locator(".ProseMirror").first()).toContainText("Added on the train");

  expect(await page.evaluate(() => (window as unknown as MockWindow).__updateCalls)).toBe(0);
  await panel.getByText("Just now").click();
  await expect(page.getByLabel("Version content (read-only)")).toContainText("PHONE-BODY");
});

/** Make every `update_object` wait, then fail or go through. */
async function slowSaves(page: import("@playwright/test").Page, mode: "fail" | "succeed", ms: number) {
  await page.evaluate(
    ([mode, ms]) => {
      const w = window as unknown as MockWindow;
      const update = w.__tesseract_mock.getCommand("update_object")!;
      w.__tesseract_mock.setCommand("update_object", (a) =>
        new Promise((resolve, reject) =>
          setTimeout(() => (mode === "fail" ? reject(new Error("disk full")) : resolve(update(a))), ms),
        ),
      );
    },
    [mode, ms] as const,
  );
}

/** While the restore is busy: the screen and the note must not change. */
async function tryToLeave(page: import("@playwright/test").Page) {
  await expect(page.getByRole("dialog", { name: "Restoring a version" })).toBeVisible();
  // Past the busy layer, straight to the row's handler: the logical guard must hold too.
  await page.getByText(OTHER).first().dispatchEvent("click");
  await page.keyboard.press("Alt+1"); // the rail shortcut to the Inbox
  await page.keyboard.press("Control+n"); // New note
}

test("v0_35 a failed final save stops the restore and keeps the draft, and the note can't be switched meanwhile", async ({ page }) => {
  await open(page);
  await rail(page, "Notes");
  await page.getByText(NOTE).first().click();
  const editor = page.locator(".ProseMirror").first();
  await editor.click();
  await page.keyboard.press("Control+End");
  await slowSaves(page, "fail", 1200);
  await page.keyboard.type(" DRAFT-KEEP-ME");
  const panel = await openHistoryAndPick(page, "3 h ago");
  await page.getByRole("button", { name: "Restore this version" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Restore" }).click();
  await tryToLeave(page);

  await expect(page.getByText("Couldn't restore this version")).toBeVisible({ timeout: 8000 });
  await expect(page.getByRole("dialog", { name: "Restoring a version" })).toHaveCount(0);
  await expect(page.getByPlaceholder("Search notes", { exact: false })).toBeVisible(); // still on Notes
  await page.getByRole("button", { name: "Back to current" }).click();
  await expect(editor).toContainText("DRAFT-KEEP-ME"); // the same note, its draft on screen
  await expect(editor).toHaveAttribute("contenteditable", "true");
  await expect(panel.getByText("Before restore")).toHaveCount(1); // nothing was restored
});

test("v0_35 a slow but successful save restores the same note, and its draft is the Before restore version", async ({ page }) => {
  await open(page);
  await rail(page, "Notes");
  await page.getByText(NOTE).first().click();
  const editor = page.locator(".ProseMirror").first();
  await editor.click();
  await page.keyboard.press("Control+End");
  await slowSaves(page, "succeed", 1200);
  await page.keyboard.type(" DRAFT-SAVED-FIRST");
  const panel = await openHistoryAndPick(page, "3 h ago");
  await page.getByRole("button", { name: "Restore this version" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Restore" }).click();
  await tryToLeave(page);

  await expect(page.getByText("Version restored")).toBeVisible({ timeout: 8000 });
  await expect(editor).toContainText("Added on the train"); // note A restored, still A on screen
  await panel.getByText("Just now").click();
  await expect(page.getByLabel("Version content (read-only)")).toContainText("DRAFT-SAVED-FIRST");
});

test("v0_35 a restore from the phone refreshes an open History panel at once", async ({ page }) => {
  await open(page);
  await rail(page, "Notes");
  await page.getByText(NOTE).first().click();
  await page.getByTitle("Version history").click();
  const panel = page.getByRole("complementary", { name: "Version history" });
  await expect(panel.getByText("Before restore")).toHaveCount(1);
  // What the desktop's history looks like after the phone's restore, then its event.
  await page.evaluate(() => {
    const w = window as unknown as MockWindow & {
      __tesseract_mock: { emit: (event: string, payload: unknown) => void };
    };
    const list = w.__tesseract_mock.getCommand("list_note_versions")!;
    w.__tesseract_mock.setCommand("list_note_versions", (a) => [
      {
        id: "ver-phone-restore",
        objectId: "obj-note-review",
        title: "Weekly review",
        createdAt: Date.now(),
        source: "restore",
        byteLen: 300,
      },
      ...(list(a) as unknown[]),
    ]);
    w.__tesseract_mock.emit("note-versions-changed", "obj-note-review");
  });
  // Well inside the panel's 15 s poll: the event did it.
  await expect(panel.getByText("Before restore")).toHaveCount(2, { timeout: 3000 });
});

// --- v0.35 final review (F1): a New note already on its way when a restore starts ---------

/** Make `create_object` answer after `ms`, as a slow Inbox placement or IPC would. */
async function slowCreate(page: import("@playwright/test").Page, ms: number) {
  await page.evaluate((ms) => {
    const w = window as unknown as MockWindow;
    const create = w.__tesseract_mock.getCommand("create_object")!;
    w.__tesseract_mock.setCommand("create_object", (a) => new Promise((resolve) => setTimeout(() => resolve(create(a)), ms)));
  }, ms);
}

test("v0_35 a New note finishing during a restore's failed save doesn't take the draft's editor away", async ({ page }) => {
  await open(page);
  await rail(page, "Notes");
  await page.getByText(NOTE).first().click();
  const editor = page.locator(".ProseMirror").first();
  await editor.click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type(" DRAFT-F1");
  await slowSaves(page, "fail", 3500);
  await slowCreate(page, 2000);
  await page.getByTitle("New note (Ctrl+N)").click(); // pending: lands while the restore saves
  await openHistoryAndPick(page, "3 h ago");
  await page.getByRole("button", { name: "Restore this version" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Restore" }).click();
  await expect(page.getByRole("dialog", { name: "Restoring a version" })).toBeVisible();

  await expect(page.getByText("Couldn't restore this version")).toBeVisible({ timeout: 10_000 });
  await page.getByRole("button", { name: "Back to current" }).click(); // still note A's preview
  await expect(editor).toContainText("DRAFT-F1");
  await expect(editor).toHaveAttribute("contenteditable", "true");
});

test("v0_35 a New note finishing during the confirm dialog stops the restore instead of restoring a note no longer on screen", async ({ page }) => {
  await open(page);
  await rail(page, "Notes");
  await page.getByText(NOTE).first().click();
  await page.locator(".ProseMirror").first().waitFor();
  await slowCreate(page, 600);
  await page.getByTitle("New note (Ctrl+N)").click();
  await openHistoryAndPick(page, "3 h ago");
  await page.getByRole("button", { name: "Restore this version" }).click();
  const dialog = page.getByRole("alertdialog");
  await expect(dialog).toBeVisible();
  await page.waitForTimeout(1500); // the New note lands and is opened behind the dialog
  await dialog.getByRole("button", { name: "Restore" }).click();

  await expect(page.getByText("another note is open now")).toBeVisible();
  await page.getByText(NOTE).first().click();
  const editor = page.locator(".ProseMirror").first();
  await expect(editor).toContainText("nothing above release 0.9.0"); // A was not restored
  await expect(editor).not.toContainText("Added on the train");
});

// --- v0.35 Amendment 3: the pending link-reconcile list, drained by the desktop -----------

type DrainWindow = MockWindow & {
  __tesseract_mock: { emit: (event: string, payload: unknown) => void };
  __pendingLinks?: string[];
  __reconciledPending?: Record<string, unknown>[];
};

const PHONE_BODY = "See [[tsr:obj-note-review|Weekly review]] and `[[tsr:obj-note-vec0|code]]`.";

/** What the phone's restore leaves in Rust: the body, and the note on the pending list. */
async function phoneRestoreLeavesPending(page: import("@playwright/test").Page) {
  await page.evaluate((body) => {
    const w = window as unknown as DrainWindow;
    w.__tesseract_mock.getCommand("update_object")!({ id: "obj-note-release", patch: { content: body } });
    w.__pendingLinks = ["obj-note-release"];
  }, PHONE_BODY);
}

async function reconciledPending(page: import("@playwright/test").Page) {
  await expect
    .poll(() => page.evaluate(() => ((window as unknown as DrainWindow).__reconciledPending ?? []).length), { timeout: 5000 })
    .toBeGreaterThan(0);
  return page.evaluate(() => (window as unknown as DrainWindow).__reconciledPending!);
}

const EXPECTED_CALL = {
  noteId: "obj-note-release",
  targetIds: ["obj-note-review"], // the code span is not a link
  expectedContent: PHONE_BODY,
  expectedFormat: "markdown",
};

test("v0_35 after a phone restore of a markdown note the desktop drains its pending links", async ({ page }) => {
  await open(page);
  await phoneRestoreLeavesPending(page);
  await page.evaluate(() => (window as unknown as DrainWindow).__tesseract_mock.emit("note-versions-changed", "obj-note-release"));
  expect(await reconciledPending(page)).toEqual([EXPECTED_CALL]);
  expect(await page.evaluate(() => (window as unknown as DrainWindow).__pendingLinks)).toEqual([]);
});

test("v0_35 a pending link reconcile left from before is drained when the desktop starts", async ({ page }) => {
  await page.addInitScript(() => {
    (window as unknown as { __pendingLinks: string[] }).__pendingLinks = ["obj-note-release"];
  });
  await open(page);
  const calls = await reconciledPending(page);
  expect(calls[0]?.noteId).toBe("obj-note-release");
  expect(calls[0]?.expectedFormat).toBe("markdown");
});

test("v0_35 the toolbar's Sync and a phone sync report drain pending links too", async ({ page }) => {
  await open(page);
  await phoneRestoreLeavesPending(page);
  await page.getByRole("button", { name: "Sync", exact: true }).click();
  expect(await reconciledPending(page)).toEqual([EXPECTED_CALL]);
  await page.evaluate(() => {
    const w = window as unknown as DrainWindow;
    w.__reconciledPending = [];
    w.__pendingLinks = ["obj-note-release"];
    w.__tesseract_mock.emit("device-report", "dev-1");
  });
  expect(await reconciledPending(page)).toEqual([EXPECTED_CALL]);
});

test("v0_35 an autosave reconciles its links against the body it just saved", async ({ page }) => {
  await open(page);
  await rail(page, "Notes");
  await page.getByText(NOTE).first().click();
  await page.evaluate(() => {
    const w = window as unknown as MockWindow & { __reconciled?: Record<string, unknown>[] };
    w.__reconciled = [];
    // Amendment 3: the autosave reconciles through `reconcile_pending_links` (the editor's
    // `reconcilePendingLinks`), which also clears the note's retry entry; `reconcile_wikilinks`
    // is no longer what the editor calls.
    w.__tesseract_mock.setCommand("reconcile_pending_links", (a) => {
      // Review r24 (P3): the body stored *when the call arrives*, so a reconcile sent before
      // its save landed can't pass by comparing against a row read later.
      const row = w.__tesseract_mock.getCommand("get_object")!({ id: "obj-note-review" }) as { content: string };
      w.__reconciled!.push({ ...a, storedAtCall: row.content });
      return a.expectedContent === row.content ? "applied" : "stale";
    });
  });
  const editor = page.locator(".ProseMirror").first();
  await editor.click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type(" AUTOSAVED");
  await expect
    .poll(() => page.evaluate(() => (window as unknown as { __reconciled: unknown[] }).__reconciled.length), { timeout: 5000 })
    .toBeGreaterThan(0);
  const [call, stored] = await page.evaluate(() => {
    const w = window as unknown as MockWindow & { __reconciled: Record<string, unknown>[] };
    const row = w.__tesseract_mock.getCommand("get_object")!({ id: "obj-note-review" }) as { content: string };
    return [w.__reconciled.at(-1)!, row.content] as const;
  });
  expect(call.expectedFormat).toBe("tiptap");
  expect(call.noteId).toBe("obj-note-review");
  expect(call.expectedContent).toBe(call.storedAtCall); // the body stored when the call arrived
  expect(call.expectedContent).toBe(stored); // exactly the body now stored
  expect(String(call.expectedContent)).toContain("AUTOSAVED");
});
