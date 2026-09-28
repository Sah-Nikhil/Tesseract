import { expect, open, rail, test, unhandledCommands, type Page } from "./fixtures";

/**
 * v0.30.11: Settings → Backup.
 *
 * The mock can't see a USB SSD or a disk number; that is `backup.rs`'s tests and
 * `user_test.md` § v0.30.11. What it can check is what the pane does with the list
 * Rust hands it: a drive on the Vault's disk is never offered, and snapshot names in
 * both shapes Rust has written show as dates.
 */

async function openBackup(page: Page) {
  await open(page);
  await rail(page, "Settings");
  await page.getByRole("button", { name: "Backup", exact: true }).click();
}

/** Answer `list_removable_drives` with `drives` on this page. */
async function drivesAre(page: Page, drives: unknown[]) {
  await page.addInitScript((list) => {
    const w = window as unknown as {
      __tesseract_mock?: { setCommand: (c: string, h: () => unknown) => void };
    };
    const install = window.setInterval(() => {
      if (!w.__tesseract_mock) return;
      window.clearInterval(install);
      w.__tesseract_mock.setCommand("list_removable_drives", () => list);
    }, 0);
  }, drives);
}

const drive = (letter: string, name: string, holdsVault: boolean) => ({
  mountPoint: `${letter}:\\`,
  name,
  totalSpace: 1_000_163_246_080,
  availableSpace: 416_007_847_936,
  holdsVault,
});

test("v0_30_11 snapshot names show as dates, in both shapes Rust has written", async ({ page }) => {
  await openBackup(page);
  // The mock's first snapshot is `2026-09-14T22-05-00`, its last `2026-09-11-2205`
  // (the name before v0.30.11). Playwright runs in en-US, UTC.
  await expect(page.getByRole("cell", { name: /^Sep 14, 2026, 10:05\sPM$/ })).toBeVisible();
  await expect(page.getByRole("cell", { name: /^Sep 11, 2026, 10:05\sPM$/ })).toBeVisible();
  await expect(page.getByRole("cell", { name: /2026-09-1\d/ })).toHaveCount(0);
  expect(await unhandledCommands(page)).toEqual([]);
});

test("v0_30_11 a drive on the Vault's disk is not offered", async ({ page }) => {
  await drivesAre(page, [drive("E", "Extreme SSD", true)]);
  await openBackup(page);
  await expect(page.getByText("Only the drive holding your Vault is connected.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Back up now" })).toHaveCount(0);
});

test("v0_30_11 the other drive is offered when one holds the Vault", async ({ page }) => {
  await drivesAre(page, [drive("E", "Extreme SSD", true), drive("F", "BACKUP", false)]);
  await openBackup(page);
  const picker = page.getByRole("combobox", { name: "Backup drive" });
  await expect(picker).toHaveText("BACKUP (F:\\)");
  await picker.click();
  await expect(page.getByRole("option")).toHaveText(["BACKUP (F:\\)"]);
});

test("v0_30_11 with no drive at all it still says none is connected", async ({ page }) => {
  await drivesAre(page, []);
  await openBackup(page);
  await expect(page.getByText("No external drive connected.")).toBeVisible();
});
