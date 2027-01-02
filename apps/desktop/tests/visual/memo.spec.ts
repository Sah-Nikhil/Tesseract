import { boardCard, expect, fail, open, rail, searchFor, sent, settings, shot, test, withMock, type Page } from "./fixtures";

/**
 * A Voice Memo's page: editing the transcript, its timed lines, and what it says when the words need
 * an explanation (incomplete, wrong script, cleaned up, Hindi letters). What Rust stores and decides is
 * `cargo test`; the words and spellings themselves are `packages/shared`.
 */

const MEMO = "obj-memo-standup";
const TITLE = "Walk-and-talk: what 0.12 is for";
const FIRST = "Okay so the point of point twelve is verification, not features.";
const SECOND = "Work through the mobile test file from v0.24.5 down before anything new gets planned.";

/** Serve the memo with other fields; `text` becomes its transcript. */
const memoIs = (page: Page, fields: Record<string, unknown> & { text?: string }) =>
  withMock(
    page,
    (mock, [id, { text, ...fields }]) => {
      const get = mock.getCommand("get_object")!;
      const content = text === undefined ? {} : { content: JSON.stringify({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text }] }] }) };
      mock.setCommand("get_object", (a) => {
        const o = get(a) as { id: string };
        return o.id === id ? { ...o, transcriptSegments: null, ...content, ...fields } : o;
      });
    },
    [MEMO, fields] as const,
  );
const openMemo = (page: Page, title = TITLE) => boardCard(page, title).dblclick();
const edit = (page: Page) => page.getByRole("button", { name: "Edit", exact: true }).click();
const save = (page: Page) => page.getByRole("button", { name: "Save", exact: true });
const box = (page: Page) => page.getByRole("textbox", { name: "Transcript" });

test("editing a transcript: Cancel, Escape and an emptied one change nothing; Save and Ctrl+Enter keep the title", async ({ page }) => {
  await open(page);
  await openMemo(page);
  for (const leave of ["Cancel", "Escape"]) {
    await edit(page);
    await expect(box(page)).toBeFocused();
    await expect(box(page)).toHaveValue(`${FIRST}\n\n${SECOND}`);
    await expect(save(page)).toBeDisabled(); // nothing changed yet
    await box(page).fill("Something else entirely.");
    if (leave === "Cancel") await page.getByRole("button", { name: "Cancel", exact: true }).click();
    else await box(page).press("Escape");
    await expect(box(page)).toHaveCount(0);
    await expect(page.getByText(FIRST)).toBeVisible();
  }
  await edit(page);
  await box(page).fill("  \n\n ");
  await expect(save(page)).toBeDisabled();
  await box(page).press("Control+Enter");
  await expect(box(page)).toBeVisible();
  await expect(page.getByText("Edited", { exact: true })).toHaveCount(0);

  await box(page).fill(`So the point of 0.12 is verification.\n\n${SECOND}`);
  await save(page).click();
  await expect(page.getByText("Transcript saved")).toBeVisible();
  await expect(page.getByText("So the point of 0.12 is verification.")).toBeVisible();
  await expect(page.getByText("Edited", { exact: true })).toBeVisible();
  // The note editor would have renamed the memo after its first line.
  await expect(page.locator("header").getByText(TITLE)).toBeVisible();

  await edit(page);
  await box(page).fill("Water the fern.");
  await box(page).press("Control+Enter");
  await expect(box(page)).toHaveCount(0);
  await expect(page.getByText("Water the fern.", { exact: true })).toBeVisible();
});

test("a timed memo's lines play from where they start; an edit clears the timings", async ({ page }) => {
  await open(page);
  await openMemo(page);
  const lines = page.getByTestId("memo-lines").getByRole("button");
  await expect(lines).toHaveCount(2);
  await expect(page.locator('[aria-current="true"]')).toHaveCount(0);
  await expect(lines.nth(1)).toHaveAttribute("title", "Play from 0:04");
  await lines.nth(1).click();
  // Sooner than playing from the start would get there.
  await expect(lines.nth(1)).toHaveAttribute("aria-current", "true", { timeout: 2000 });
  await expect(lines.nth(0)).not.toHaveAttribute("aria-current", "true");

  await edit(page);
  await box(page).fill("One line now.");
  await save(page).click();
  await expect(page.getByText("One line now.", { exact: true })).toBeVisible();
  await expect(page.getByTestId("memo-lines")).toHaveCount(0);
});

test("a memo opened from Search marks the words that matched; opened from the Inbox, nothing", async ({ page }) => {
  await open(page);
  await searchFor(page, "verification");
  await page.locator(`[aria-label="${TITLE}"]`).first().dblclick();
  const marks = page.locator("main mark");
  await expect(marks).toHaveText(["verification"]);
  await expect(marks).toBeInViewport();
  await rail(page, "Inbox");
  await openMemo(page);
  await expect(page.getByText("Okay so the point")).toBeVisible();
  await expect(marks).toHaveCount(0);
});

test("only a memo that stopped early, or ended in the wrong script, says so and offers Transcribe again", async ({ page }) => {
  await open(page);
  const notices = [page.getByText("Incomplete", { exact: true }), page.getByTestId("memo-wrong-script"), page.getByTestId("memo-script-frozen")];
  const again = page.getByRole("button", { name: "Transcribe again" });
  await test.step("a plain memo has no notice", async () => {
    await openMemo(page);
    await expect(page.getByText(FIRST)).toBeVisible();
    for (const notice of [...notices, again]) await expect(notice).toHaveCount(0);
  });
  await test.step("the phone stopped halfway", async () => {
    await rail(page, "Inbox");
    await openMemo(page, "Garden plan");
    await expect(page.getByText("put the tomatoes along the south wall and")).toBeVisible();
    await expect(notices[0]).toBeVisible();
    await again.click();
    await expect(page.getByText("Transcribing again on this computer")).toBeVisible();
  });
  await test.step("its words came out in a script none of its languages use, so none were kept", async () => {
    const message = "Couldn't transcribe this memo in Hindi.";
    await memoIs(page, { content: null, transcriptOriginal: null, transcriptBy: "desktop_pending" });
    await withMock(
      page,
      (mock, [id, lastError]) =>
        mock.setCommand("failed_jobs_for_object", ({ objectId }) =>
          objectId === id ? [{ id: "job-1", jobType: "transcribe", objectId, objectTitle: "Walk-and-talk", attempts: 1, lastError, lastFailedAt: 0 }] : [],
        ),
      [MEMO, message] as const,
    );
    await rail(page, "Inbox");
    await openMemo(page);
    await expect(notices[1]).toContainText(message);
    await expect(page.getByText("No transcript.")).toHaveCount(0);
    await notices[1].getByRole("button", { name: "Transcribe again" }).click();
    await expect.poll(async () => (await sent(page, "transcribe_memo_again")).at(-1)).toMatchObject({ id: MEMO });
  });
});

test("a cleaned memo shows its words as heard on request", async ({ page }) => {
  await open(page);
  await memoIs(page, {
    text: "Kal subah 11 baje milte hain.",
    transcriptBy: "desktop",
    transcriptOriginal: {
      text: "umm कल सुबह दस बजे नहीं ग्यारह बजे मिलते हैं",
      segments: null,
      clean: { words: ["", "कल", "सुबह", "", "", "", "ग्यारह", "बजे", "मिलते", "हैं।"] },
    },
  });
  await openMemo(page);
  await expect(page.getByText("Kal subah 11 baje milte hain.")).toBeVisible();
  await page.getByRole("button", { name: "As heard" }).click();
  await expect(page.getByTestId("memo-heard")).toHaveText("Umm kal subah 10 baje nahi 11 baje milte hain");
  await page.getByRole("button", { name: "Cleaned up" }).click();
  await expect(page.getByText("Kal subah 11 baje milte hain.")).toBeVisible();
  await expect(page.getByTestId("memo-heard")).toHaveCount(0);
});

const devanagari = (page: Page) =>
  withMock(page, (mock) => {
    const settings = mock.getCommand("get_settings")!;
    mock.setCommand("get_settings", (a) => ({ ...(settings(a) as object), hindiScript: "devanagari" }));
  });

test("an edited Hindi memo: Latin chosen says the setting leaves it alone; Devanagari chosen offers the original and back", async ({ page }) => {
  const original = "मुझे कल सब्ज़ी लेनी है";
  const mine = "mujhe kal sabzi leni hai!";
  await open(page);
  await memoIs(page, { text: mine, transcriptBy: "user", transcriptOriginal: { text: original, segments: null }, transcriptUserEdit: mine, transcriptView: null });
  const offer = page.getByTestId("memo-offer-original");
  await openMemo(page);
  await expect(page.getByTestId("memo-script-frozen")).toHaveText(
    "You edited this transcript, so it stays as you wrote it. The Hindi script setting doesn’t change it.",
  );
  await expect(offer).toHaveCount(0);

  await rail(page, "Inbox");
  await devanagari(page);
  await withMock(
    page,
    (mock, [id, original, mine]) => {
      // What Rust shows: the original while that is the view that was chosen.
      let view: string | null = null;
      const doc = (text: string) => JSON.stringify({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text }] }] });
      const get = mock.getCommand("get_object")!;
      mock.setCommand("get_object", (a) => {
        const o = get(a) as { id: string };
        return o.id === id ? { ...o, content: doc(view ? original : mine), transcriptView: view } : o;
      });
      mock.setCommand("set_transcript_view", (a) => void (view = a.view === "original" ? "original" : null));
    },
    [MEMO, original, mine] as const,
  );
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await rail(page, "Settings"); // so the setting is read again
  await rail(page, "Inbox");
  await openMemo(page);
  await expect(offer).toContainText("You edited this in Latin. Show the original Devanagari instead?");
  await offer.getByRole("button", { name: "Show the original Devanagari" }).click();
  await expect(page.getByRole("alertdialog")).toHaveCount(0); // nothing is lost, so nothing is asked
  await expect(page.getByText(original)).toBeVisible();
  await expect(offer).toContainText("Showing the original Devanagari. Your Latin edit is kept.");
  await shot(page, "memo-showing-original");
  await offer.getByRole("button", { name: "Back to my edit" }).click();
  await expect(page.getByText(mine)).toBeVisible();
  expect((await sent(page, "set_transcript_view")).map((a) => a.view)).toEqual(["original", "edit"]);
});

test("a memo whose original no longer matches its words says so and offers nothing", async ({ page }) => {
  await open(page);
  await devanagari(page);
  await memoIs(page, { text: "Column uthao", transcriptBy: "user", transcriptOriginal: null, transcriptOriginalStale: true, transcriptUserEdit: "Column uthao", transcriptView: null });
  await openMemo(page);
  await expect(page.getByTestId("memo-original-stale")).toContainText("earlier version of this memo");
  await expect(page.getByTestId("memo-offer-original")).toHaveCount(0);
  await expect(page.getByTestId("memo-script-frozen")).toHaveCount(0);
});

test("a spelling fix is asked about after the save and a misheard word is not; a Yes that fails is asked again", async ({ page }) => {
  await open(page);
  await memoIs(page, { text: "Bahut accha hai wo kal aaya", transcriptBy: null, transcriptOriginal: { text: "बहुत अच्छा है वो कल आया", segments: null } });
  await openMemo(page);
  await edit(page);
  await box(page).fill("Bohot achha hai wo kal aayi");
  await save(page).click();
  const asks = page.getByTestId("memo-spelling-ask");
  // "aaya" to "aayi" is another word, so only the two spellings are asked about.
  await expect(asks).toHaveCount(2);
  await expect(asks.nth(0)).toContainText("Always write अच्छा as ‘achha’?");
  await expect(asks.nth(1)).toContainText("Always write बहुत as ‘bohot’?");

  const store = await fail(page, "learn_spelling", "database is locked");
  await asks.nth(0).getByRole("button", { name: "Yes" }).click();
  await expect(page.getByText("Couldn't keep the spelling")).toBeVisible();
  await expect(asks).toHaveCount(2);
  await store.heal();
  await asks.nth(0).getByRole("button", { name: "Yes" }).click();
  await expect(page.getByText("Spelling kept for new memos")).toBeVisible();
  await expect(asks).toHaveCount(1);
  await asks.getByRole("button", { name: "No" }).click();
  await expect(asks).toHaveCount(0);

  await settings(page, "AI models");
  const list = page.getByTestId("learned-spellings");
  await expect(list).toContainText("अच्छा → achha");
  await expect(list).not.toContainText("bohot");
  await list.getByRole("button", { name: "Delete" }).click();
  await expect(list).toContainText("None yet.");
});
