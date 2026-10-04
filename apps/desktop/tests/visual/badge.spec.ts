import { expect, open, test } from "./fixtures";

/**
 * v0.31.15: the Insights rail badge reads "99+" past 99 (`formatBadgeCount`), with the
 * exact count as its tooltip. The user saw "508" squeezed into the 14 px pill.
 */
test("v0_31_15 the Insights badge caps at 99+ and keeps the number as its tooltip", async ({ page }) => {
  await page.addInitScript(() => {
    const w = window as unknown as {
      __tesseract_mock?: { setCommand: (c: string, h: () => unknown) => void };
    };
    const install = window.setInterval(() => {
      if (!w.__tesseract_mock) return;
      window.clearInterval(install);
      w.__tesseract_mock.setCommand("pending_insights_count", () => 508);
      w.__tesseract_mock.setCommand("failed_jobs", () => []);
    }, 0);
  });
  await open(page);
  const badge = page.getByText("99+", { exact: true });
  await expect(badge).toBeVisible();
  await expect(badge).toHaveAttribute("title", "508");
  await page.locator("nav").screenshot({ path: "../../screenshots/desktop/rail-badge-99plus.png" });
});
