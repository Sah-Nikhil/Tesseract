import { expect, open, rail, test, type Page } from "./fixtures";

/**
 * The surfaces that are not rail entries: a Custom Canvas, the full-screen drawing
 * editor, a Voice Memo, and First run.
 *
 * Each is reached by opening something, which is the only way a person reaches them
 * too — `App.tsx`'s route stack has no URL to deep-link with.
 */

async function boardReady(page: Page) {
  await page.locator(".board-card").first().waitFor();
  await page.waitForTimeout(600);
}

test("a Custom Canvas", async ({ page }) => {
  await open(page);
  await boardReady(page);
  // v0.17/ADR-0020: full-screen but WITH the rail — a Custom Canvas is a browsing
  // surface, not a modal editor like the drawing one below. The breadcrumb is
  // computed server-side, so it is part of what this shot is checking.
  await page.locator(".board-card").filter({ hasText: "Field notes" }).first().dblclick();
  await page.waitForTimeout(900);
  await expect(page).toHaveScreenshot("custom-canvas.png");
});

test("the drawing editor", async ({ page }) => {
  await open(page);
  await boardReady(page);
  await page.locator(".board-card").filter({ hasText: "Drawing" }).first().dblclick();
  // Excalidraw is a large lazy chunk and mounts its own canvas element.
  await page.waitForTimeout(2500);
  await expect(page).toHaveScreenshot("drawing-editor.png");
});

test("a Voice Memo", async ({ page }) => {
  await open(page);
  await boardReady(page);
  // v0.18: opens like a note rather than falling through to the OS audio player.
  await page.locator(".board-card").filter({ hasText: "voice memo" }).first().dblclick();
  await page.waitForTimeout(900);
  await expect(page).toHaveScreenshot("memo-view.png");
});

test("First run", async ({ page }) => {
  // The one screen that cannot be reached from a Vault that exists: `App.tsx` renders
  // it instead of everything else when `vault_status` is false. Overriding the command
  // is how a spec gets a state the fixture data cannot express.
  await page.addInitScript(() => {
    const install = window.setInterval(() => {
      const mock = (window as unknown as {
        __tesseract_mock?: { setCommand: (c: string, h: () => unknown) => void };
      }).__tesseract_mock;
      if (!mock) return;
      window.clearInterval(install);
      mock.setCommand("vault_status", () => false);
    }, 0);
  });
  await page.goto("/");
  await page.getByRole("heading", { name: "Welcome to Tesseract" }).waitFor();
  await page.waitForTimeout(4000); // the logo builds itself (v0.43)
  await expect(page).toHaveScreenshot("first-run.png");
});

test("an empty Vault", async ({ page }) => {
  // What a new user sees after choosing a folder, and the state every empty-state
  // string in the app was written for. Nothing else in this suite renders one.
  await page.addInitScript(() => {
    const install = window.setInterval(() => {
      const mock = (window as unknown as {
        __tesseract_mock?: { setCommand: (c: string, h: () => unknown) => void };
      }).__tesseract_mock;
      if (!mock) return;
      window.clearInterval(install);
      mock.setCommand("list_canvas_objects", () => []);
      mock.setCommand("list_collections", () => []);
      mock.setCommand("list_objects", () => []);
      mock.setCommand("list_insights", () => []);
      mock.setCommand("pending_insights_count", () => 0);
      mock.setCommand("list_trash", () => []);
      mock.setCommand("failed_jobs", () => []);
      // v0.30 D7: and the queue, or an "empty Vault" renders a pill saying three
      // jobs are in progress. This shot is also the only one that photographs the
      // idle state — the pill must render nothing at all here.
      mock.setCommand("queue_summary", () => []);
      mock.setCommand("list_timeline", () => []);
      mock.setCommand("timeline_entries", () => []);
      mock.setCommand("list_collections_with_counts", () => ({
        collections: [],
        unfiledCount: 0,
      }));
    }, 0);
  });
  await open(page);
  await page.waitForTimeout(900);
  await expect(page).toHaveScreenshot("board-empty.png");

  await rail(page, "Timeline");
  await page.waitForTimeout(600);
  await expect(page).toHaveScreenshot("timeline-empty.png");
});
