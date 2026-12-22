import { expect, open, rail, test, unhandledCommands } from "./fixtures";

/**
 * v0.37.2 (ADR-0061): who transcribes a phone memo is Phone or Desktop. The third value, Both
 * (the phone drafted, this desktop replaced the draft), is retired. Settings → AI models →
 * Voice memos offers the two, with a one-line hint for each.
 *
 * What the Rust core does with a stored or received "both" (read and written as "phone", the
 * one-time `config.json` migration, older phones' drafts still finalised) is
 * `cargo test v0_37_2`.
 */

test("v0_37_2 the transcription mode offers Phone and Desktop only, Phone by default", async ({ page }) => {
  await open(page);
  await rail(page, "Settings");
  await page.getByRole("button", { name: "AI models", exact: true }).click();
  const trigger = page.getByRole("combobox", { name: "Phone memos are transcribed by" });
  await trigger.scrollIntoViewIfNeeded();
  await expect(trigger).toHaveText("Phone");
  await expect(page.getByText("The phone transcribes at once. Its transcript is final.")).toBeVisible();
  await page.screenshot({ path: "../../screenshots/desktop/settings-transcription-mode.png" });
  await trigger.click();
  await expect(page.getByRole("option")).toHaveText(["Phone", "Desktop"]);
  await expect(page.getByRole("option", { name: "Both" })).toHaveCount(0);
  await page.getByRole("option", { name: "Desktop" }).click();
  await expect(trigger).toHaveText("Desktop");
  await expect(page.getByText("This desktop transcribes once the phone reaches it.")).toBeVisible();
  expect(await unhandledCommands(page)).toEqual([]);
});
