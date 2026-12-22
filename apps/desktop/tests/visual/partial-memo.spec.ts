import { expect, open, rail, test, unhandledCommands } from "./fixtures";

/**
 * v0.37 (ADR-0058, 2026-12-08 amendment): a Phone-mode memo whose transcription stopped early
 * arrives flagged `mobile_partial`. The Memo View labels it "Incomplete" and offers the
 * desktop's own "Transcribe again"; Settings → AI models → Voice memos holds the Vault-level
 * "Keep incomplete transcripts after" threshold the phone mirrors.
 *
 * What the Rust core does with the flag (no title while flagged, the refresh when it clears,
 * auto-accept, the hand-edit guard) is `cargo test v0_37_`.
 */

const PARTIAL = "So the plan for the garden is to put the tomatoes along the south wall and";

test("v0_37 an incomplete memo says so and offers Transcribe again", async ({ page }) => {
  await open(page);
  await page.locator(".board-card").filter({ hasText: "Garden plan" }).first().dblclick();
  await page.getByText(PARTIAL).waitFor();
  await expect(page.getByText("Incomplete", { exact: true })).toBeVisible();
  const again = page.getByRole("button", { name: "Transcribe again" });
  await expect(again).toBeEnabled();
  await page.screenshot({ path: "../../screenshots/desktop/memo-incomplete.png" });
  await again.click();
  await expect(page.getByText("Transcribing again on this computer")).toBeVisible();
  expect(await unhandledCommands(page)).toEqual([]);
});

test("v0_37 a complete memo has neither the label nor the button", async ({ page }) => {
  await open(page);
  await page.locator(".board-card").filter({ hasText: "Walk-and-talk" }).first().dblclick();
  await page.getByText("Okay so the point of point twelve").waitFor();
  await expect(page.getByText("Incomplete", { exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Transcribe again" })).toHaveCount(0);
});

test("v0_37 the threshold is a Voice memos setting with the five values", async ({ page }) => {
  await open(page);
  await rail(page, "Settings");
  await page.getByRole("button", { name: "AI models", exact: true }).click();
  const trigger = page.getByRole("combobox", { name: "Keep incomplete transcripts after" });
  await trigger.scrollIntoViewIfNeeded();
  await expect(trigger).toHaveText("24 hours");
  await trigger.click();
  for (const label of ["1 hour", "6 hours", "24 hours", "3 days", "Never"]) {
    await expect(page.getByRole("option", { name: label })).toBeVisible();
  }
  await page.screenshot({ path: "../../screenshots/desktop/settings-partial-accept-after.png" });
  await page.getByRole("option", { name: "3 days" }).click();
  await expect(trigger).toHaveText("3 days");
  expect(await unhandledCommands(page)).toEqual([]);
});
