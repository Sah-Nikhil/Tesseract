import { expect, open, rail, test, unhandledCommands, type Page } from "./fixtures";

/**
 * v0.31.31: a memo's transcript can be edited on the Memo View, through its own save
 * path (`set_memo_transcript`), and the memo's title survives it — the bug that kept
 * the transcript read-only since v0.18 was the note editor renaming the memo after
 * its first line.
 *
 * The mock's handler does what the Rust core does to the row (one paragraph per line,
 * `transcriptBy: 'user'`); what the Rust does to the jobs, the search text and a later
 * phone push is `cargo test v0_31_31`.
 */

const TITLE = "Walk-and-talk: what 0.12 is for";
const FIRST = "Okay so the point of point twelve is verification, not features.";
const SECOND = "Work through the mobile test file from v0.24.5 down before anything new gets planned.";

async function openMemo(page: Page) {
  await open(page);
  await page.locator(".board-card").filter({ hasText: TITLE }).first().dblclick();
  await page.getByText(FIRST).waitFor();
}

test("v0_31_31 edit a memo's transcript: Save writes it, the title stays", async ({ page }) => {
  await openMemo(page);
  await expect(page.getByText("Edited", { exact: true })).toHaveCount(0);

  await page.getByRole("button", { name: "Edit", exact: true }).click();
  const box = page.getByRole("textbox", { name: "Transcript" });
  await expect(box).toBeFocused();
  await expect(box).toHaveValue(`${FIRST}\n\n${SECOND}`);
  const save = page.getByRole("button", { name: "Save", exact: true });
  await expect(save).toBeDisabled(); // nothing changed yet

  await box.fill(`So the point of 0.12 is verification, not features.\n\n${SECOND}`);
  await expect(save).toBeEnabled();
  await page.screenshot({ path: "../../screenshots/desktop/memo-transcript-editing.png" });
  await save.click();

  await expect(page.getByText("Transcript saved")).toBeVisible();
  await expect(box).toHaveCount(0);
  await expect(page.getByText("So the point of 0.12 is verification, not features.")).toBeVisible();
  await expect(page.getByText(FIRST)).toHaveCount(0);
  await expect(page.getByText("Edited", { exact: true })).toBeVisible();
  await expect(page.locator("header").getByText(TITLE)).toBeVisible();
  await page.screenshot({ path: "../../screenshots/desktop/memo-transcript-edited.png" });
  expect(await unhandledCommands(page)).toEqual([]);
});

test("v0_31_31 Cancel and Escape leave the transcript as it was", async ({ page }) => {
  await openMemo(page);
  const box = page.getByRole("textbox", { name: "Transcript" });

  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await box.fill("Something else entirely.");
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(box).toHaveCount(0);
  await expect(page.getByText(FIRST)).toBeVisible();

  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await box.fill("Something else entirely.");
  await box.press("Escape");
  await expect(box).toHaveCount(0);
  await expect(page.getByText(FIRST)).toBeVisible();
  await expect(page.getByText("Edited", { exact: true })).toHaveCount(0);
});

test("v0_31_31 an emptied transcript can't be saved; Ctrl+Enter saves a real edit", async ({ page }) => {
  await openMemo(page);
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  const box = page.getByRole("textbox", { name: "Transcript" });
  await box.fill("  \n\n ");
  await expect(page.getByRole("button", { name: "Save", exact: true })).toBeDisabled();
  await box.press("Control+Enter");
  await expect(box).toBeVisible(); // nothing to save, so still editing

  await box.fill("Water the fern.");
  await box.press("Control+Enter");
  await expect(box).toHaveCount(0);
  await expect(page.getByText("Water the fern.", { exact: true })).toBeVisible();
});

/**
 * v0.31.31 (ADR-0054): a memo with timings draws one line per Whisper segment, and a
 * click plays from that line and lights it. An edit clears the timings, so the lines
 * become paragraphs again.
 */
test("v0_31_31 a timed memo's lines play from where they start", async ({ page }) => {
  await openMemo(page);
  const lines = page.getByTestId("memo-lines").getByRole("button");
  await expect(lines).toHaveCount(2);
  await expect(page.locator('[aria-current="true"]')).toHaveCount(0); // nothing lit before anything plays
  await expect(lines.nth(1)).toHaveAttribute("title", "Play from 0:04");
  await lines.nth(1).click();
  await expect(lines.nth(1)).toHaveAttribute("aria-current", "true");
  await expect(lines.nth(0)).not.toHaveAttribute("aria-current", "true");
  await page.screenshot({ path: "../../screenshots/desktop/memo-lines.png" });

  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await page.getByRole("textbox", { name: "Transcript" }).fill("One line now.");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByTestId("memo-lines")).toHaveCount(0);
  await expect(page.getByText("One line now.", { exact: true })).toBeVisible();
});

/**
 * v0.31.31: opened from Search, the words the keyword half matched are marked and the
 * first is scrolled into view; opened from anywhere else, nothing is marked.
 */
test("v0_31_31 a memo opened from Search marks the words that matched", async ({ page }) => {
  await open(page);
  await page.locator("body").press("Control+k");
  await page.waitForTimeout(300);
  await page.keyboard.type("verification");
  await page.waitForTimeout(600);
  await page.keyboard.press("Enter");
  await page.locator(`[aria-label="${TITLE}"]`).first().waitFor();
  await page.locator(`[aria-label="${TITLE}"]`).first().dblclick();
  await page.getByText("Okay so the point").waitFor();
  const marks = page.locator("main mark");
  await expect(marks).toHaveCount(1);
  await expect(marks.first()).toHaveText("verification");
  await expect(marks.first()).toBeInViewport();
  await page.screenshot({ path: "../../screenshots/desktop/memo-search-marks.png" });

  await page.getByRole("button", { name: "Back", exact: true }).first().click();
  await rail(page, "Inbox");
  await page.locator(".board-card").filter({ hasText: TITLE }).first().dblclick();
  await page.getByText("Okay so the point").waitFor();
  await expect(page.locator("main mark")).toHaveCount(0);
});

/**
 * v0.31.31 (ADR-0054, 3f): older memos get timings only when the user starts a run from
 * Settings → AI models: the dialog says how many memos and about how long, Start shows
 * the bar with a Cancel (also in Insights → Background work), and Cancel stops it.
 */
test("v0_31_31 timings for older memos are started, shown and cancelled from Settings", async ({ page }) => {
  await open(page);
  await rail(page, "Settings");
  await page.getByRole("button", { name: "AI models", exact: true }).click();
  await page.getByRole("button", { name: "Find timings…" }).click();
  await expect(page.getByTestId("timings-estimate")).toHaveText("2 memos · 5 min of audio · under a minute");
  await page.waitForTimeout(400); // the dialog's fade-in
  await page.screenshot({ path: "../../screenshots/desktop/memo-timings-dialog.png" });
  await page.getByRole("button", { name: "Start", exact: true }).click();
  await expect(page.getByText("Finding timings for 2 memos in the background.")).toBeVisible();
  await expect(page.getByText("Finding timings · 0%")).toBeVisible();

  await rail(page, "Insights");
  await page.getByTitle("Background work").click();
  await expect(page.getByTestId("memo-timings-progress")).toBeVisible();
  await page.getByTestId("memo-timings-progress").getByRole("button", { name: "Cancel" }).click();
  await expect(page.getByText("Stopped. 0 memos got timings; 2 not reached.")).toBeVisible();
  expect(await unhandledCommands(page)).toEqual([]);
});