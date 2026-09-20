import { open, rail, test, type Page } from "./fixtures";

/**
 * A recording of one pass through the app, for when a still does not carry it — the
 * Inspector sliding in, the canvas framing itself on arrival, a Settings pane change.
 *
 * Not a screenshot test: it asserts nothing and compares nothing. Playwright writes
 * the video into `test-results/`; `bun run tour` (in apps/desktop) is what asks for it.
 *
 * Skipped unless `TOUR` is set, rather than filtered with `grepInvert` in the config:
 * a config-level invert and a CLI `--grep` are ANDed, not overridden, so the pair
 * matches nothing at all and Playwright reports "No tests found" — which reads as a
 * broken spec file rather than as a filter doing its job.
 *
 * `test.use({ video })` is FILE-level and cannot sit inside a describe: video forces a
 * new worker, and Playwright refuses rather than silently ignoring it.
 */

test.use({ video: { mode: "on", size: { width: 1100, height: 720 } } });

test("a walk through every surface", async ({ page }) => {
  test.skip(!process.env.TOUR, "set TOUR=1 (bun run tour) to record the walkthrough");
  // Generous, because this one is paced for a viewer rather than for a diff.
  test.setTimeout(180_000);

  const beat = (ms = 1400) => page.waitForTimeout(ms);
  const visit = async (caption: string, settle = 1600) => {
    await rail(page, caption);
    await beat(settle);
  };
  const board = async (p: Page) => {
    await p.locator(".board-card").first().waitFor();
    await beat(1800); // the arrival fit
  };

  await open(page);
  await board(page);

  // The Inbox, then the panel that opens off a card.
  await page.locator(".board-card").first().click();
  await beat();
  await page.keyboard.press("Escape");
  await beat(800);

  // Into a Custom Canvas and back out, which is the route stack's whole point.
  await page.locator(".board-card").filter({ hasText: "Field notes" }).first().dblclick();
  await beat(2200);
  await rail(page, "Inbox");
  await beat(1200);

  await visit("Notes");
  await page.getByText("Cosine similarity over raw").first().click();
  await beat(2000);

  await visit("Folders");
  await page.getByText("Research", { exact: true }).first().click();
  await beat();
  await page.getByRole("tab", { name: "Tags" }).click();
  await beat();

  await visit("Timeline");
  await visit("Insights", 2200);
  await visit("Trash");

  await visit("Settings");
  for (const pane of ["AI models", "Phone sync", "Backup", "Job queue", "About"]) {
    await page.getByRole("button", { name: pane, exact: true }).click();
    await beat(1300);
  }

  // Finish where a person starts.
  await rail(page, "Inbox");
  await board(page);
});
