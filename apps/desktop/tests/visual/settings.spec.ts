import { expect, open, rail, test, unhandledCommands } from "./fixtures";

/**
 * All eight Settings panes.
 *
 * Settings is where most of this app's surface area actually is — a model manager, a
 * pairing flow, a backup picker, a job-queue inspector, an importer — and none of it
 * is reachable from a screenshot of the Inbox. One shot per pane, by the sidebar
 * label, so adding a pane and not adding a shot is visible in the diff.
 */

const PANES = [
  "Appearance",
  "Keyboard",
  "AI models",
  "Phone sync",
  "Backup",
  "Job queue",
  "Import",
  "About",
] as const;

for (const pane of PANES) {
  test(`Settings — ${pane}`, async ({ page }) => {
    await open(page);
    await rail(page, "Settings");
    await page.getByRole("button", { name: pane, exact: true }).click();
    await page.waitForTimeout(500);
    await expect(page).toHaveScreenshot(
      `settings-${pane.toLowerCase().replace(/\s+/g, "-")}.png`,
    );
  });
}

test("Settings — the pairing QR", async ({ page }) => {
  await open(page);
  await rail(page, "Settings");
  await page.getByRole("button", { name: "Phone sync", exact: true }).click();
  await page.waitForTimeout(400);
  // Every call mints a fresh code and discards the last one (ADR-0032), which is why
  // this is an explicit click rather than something the pane does on mount. The
  // fixture QR is drawn, not encoded — see `mock/vault.ts` for why.
  await page.getByRole("button", { name: /pairing code/i }).click();
  await page.waitForTimeout(600);
  await expect(page).toHaveScreenshot("settings-pairing-qr.png");
  expect(await unhandledCommands(page)).toEqual([]);
});
