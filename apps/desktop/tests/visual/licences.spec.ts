import { expect, open, rail, test, unhandledCommands, type Page } from "./fixtures";

/**
 * v0.36.1 (ADR-0056): Settings → About → Third-party licences, in both themes. The row on
 * About, the list it opens, a search for libopus with its row expanded onto the BSD-3
 * text, and the message a build without the notices file shows instead of a list.
 *
 * The mock answers `third_party_licences` with six fixture rows (`mock/vault.ts`); the
 * real file comes from `scripts/third-party-notices.ts`, which this cannot see.
 */

const shot = (name: string) => `../../screenshots/desktop/${name}.png`;

async function openAbout(page: Page) {
  await open(page);
  await rail(page, "Settings");
  await page.getByRole("button", { name: "About", exact: true }).click();
}

for (const theme of ["light", "dark"] as const) {
  test.describe(`${theme}`, () => {
    test.use({ theme });

    test(`v0_36_1 the licence list opens from About, searches and expands (${theme})`, async ({ page }) => {
      await openAbout(page);
      const row = page.getByText("Third-party licences", { exact: true });
      await expect(row).toBeVisible();
      await page.waitForTimeout(300);
      await page.screenshot({ path: shot(`v0361-licences-about-row-${theme}`) });

      await page.getByRole("button", { name: "View third-party licences" }).click();
      await expect(page.getByRole("heading", { name: "Third-party licences" })).toBeVisible();
      await expect(page.getByRole("status")).toHaveText("6 components");
      await page.waitForTimeout(300);
      await page.screenshot({ path: shot(`v0361-licences-list-${theme}`) });

      await page.getByLabel("Search components and licences").fill("libopus");
      await expect(page.getByRole("status")).toHaveText("1 of 6");
      const libopus = page.getByRole("button", { name: /libopus/ });
      await libopus.click();
      await expect(libopus).toHaveAttribute("aria-expanded", "true");
      await expect(page.getByText("COPYING", { exact: true })).toBeVisible();
      await expect(page.getByText(/Redistributions in binary form must reproduce/)).toBeVisible();
      await page.mouse.move(0, 0);
      await page.waitForTimeout(300);
      await page.screenshot({ path: shot(`v0361-licences-libopus-expanded-${theme}`) });

      await page.getByRole("button", { name: "About", exact: true }).last().click();
      await expect(page.getByText("Third-party licences", { exact: true })).toBeVisible();
      expect(await unhandledCommands(page)).toEqual([]);
    });

    test(`v0_36_1 a build without the notices file shows why, not an empty list (${theme})`, async ({ page }) => {
      await openAbout(page);
      const reason =
        "The licence list is not in this build. Builds made without the installer (test builds) leave it out; reinstalling Tesseract restores it.";
      await page.evaluate((msg) => {
        (
          window as unknown as {
            __tesseract_mock: { setCommand: (c: string, h: () => unknown) => void };
          }
        ).__tesseract_mock.setCommand("third_party_licences", () => {
          // Real Tauri rejects with the bare string; the mock wraps any throw in an Error,
          // and the view reads both the same way.
          throw new Error(msg);
        });
      }, reason);
      await page.getByRole("button", { name: "View third-party licences" }).click();
      await expect(page.locator("p[role=alert]").filter({ hasText: reason })).toBeVisible();
      // apps/desktop/CLAUDE.md: a failed load is toasted too, not only shown inline.
      await expect(page.locator("[data-sonner-toast]").filter({ hasText: reason })).toBeVisible();
      await expect(page.getByLabel("Search components and licences")).toBeDisabled();
      await page.waitForTimeout(300);
      await page.screenshot({ path: shot(`v0361-licences-missing-${theme}`) });
    });
  });
}
