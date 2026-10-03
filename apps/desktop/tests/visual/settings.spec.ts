import { expect, open, rail, test, unhandledCommands } from "./fixtures";

/**
 * All seven Settings panes.
 *
 * Settings is where most of this app's surface area actually is — a model manager, a
 * pairing flow, a backup picker, an importer — and none of it is reachable from a
 * screenshot of the Inbox. One shot per pane, by the sidebar label, so adding a pane
 * and not adding a shot is visible in the diff.
 *
 * v0.30 (D3): there were eight. **Job queue** is gone — a queue is state, not
 * configuration, and it is now the Background work panel on Insights, shot by
 * `screens.spec.ts`. The two controls that stayed behind ("Rebuild AI tags", the
 * failure-notification switch) are at the bottom of **AI models**, so that pane's
 * shot is where they get looked at now.
 *
 * v0.30.4: **Appearance** became **General** (theme, link previews, tag suggestions,
 * and Startup & tray, which moved out of Phone sync).
 */

const PANES = [
  "General",
  "Keyboard",
  "AI models",
  "Phone sync",
  "Backup",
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

/**
 * v0.30 D4: the two controls the Job queue page left behind, which sit past the fold
 * of a pane that is mostly model rows. A viewport screenshot of "AI models" does not
 * contain them, so deleting the queue page without this shot would mean nothing had
 * ever photographed where they landed.
 */
test("Settings — what the Job queue page left behind", async ({ page }) => {
  await open(page);
  await rail(page, "Settings");
  await page.getByRole("button", { name: "AI models", exact: true }).click();
  await page.getByText("Rebuild AI tags", { exact: false }).scrollIntoViewIfNeeded();
  await page.waitForTimeout(400);
  await expect(page).toHaveScreenshot("settings-ai-models-bottom.png");
});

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

/**
 * v0.31.17: a saved number sits flush with its row's right edge. Apply is hidden but
 * keeps its space; placed after the field it left a gap the user read as the field
 * being out of line ("the position of the counter is offset"). It now goes first, so
 * the field lines up with every other control and Apply appears to its left.
 */
test("v0_31_17 a field with nothing to apply sits flush right", async ({ page }) => {
  await open(page);
  await rail(page, "Settings");
  await page.getByRole("button", { name: "Phone sync", exact: true }).click();
  const field = page.locator("#settings-max-devices");
  await field.waitFor();
  const controls = field.locator("xpath=..");
  const [f, c] = await Promise.all([field.boundingBox(), controls.boundingBox()]);
  expect(f && c && Math.abs(f.x + f.width - (c.x + c.width))).toBeLessThan(1);

  await field.fill("5");
  const apply = controls.getByRole("button", { name: "Apply" });
  await expect(apply).toBeVisible();
  const [a, f2] = await Promise.all([apply.boundingBox(), field.boundingBox()]);
  expect(a && f2 && a.x < f2.x).toBe(true);
  expect(f2?.x).toBe(f?.x); // the field didn't move when Apply showed
  await controls.locator("xpath=../..").screenshot({ path: "../../screenshots/desktop/settings-max-devices.png" });
});
