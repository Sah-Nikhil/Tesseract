import { emit, expect, open, rail, test, unhandledCommands, type Page } from "./fixtures";

/**
 * The Inbox — the landing surface, and the one screen with a Canvas under it.
 *
 * `CanvasSurface` frames its own content on arrival (v0.19.8) after a ~120ms settle,
 * because cards and boxes are two independent queries. Every shot here waits for a
 * card to be on screen and then for that fit to have happened, or the baseline is a
 * picture of a canvas mid-zoom.
 */

async function settled(page: Page) {
  await page.locator(".board-card").first().waitFor();
  // The fit runs on a timer the surface owns; there is no event for it.
  await page.waitForTimeout(600);
}

test("the Inbox board", async ({ page }) => {
  await open(page);
  await settled(page);

  // Every Object Type with its own card body is on this board, so this one shot is
  // also the card gallery: note, bookmark with a thumbnail, voice memo, task,
  // Custom Canvas, image, drawing, plus two Collection boxes.
  await expect(page).toHaveScreenshot("board-inbox.png");

  // A command with no handler resolves `null`, and a screen that got `null` renders
  // an empty state that looks deliberate. Nothing else would catch that.
  expect(await unhandledCommands(page)).toEqual([]);
});

test("a card's Inspector", async ({ page }) => {
  await open(page);
  await settled(page);
  await page.locator(".board-card").first().click();
  await page.waitForTimeout(400); // the panel slides in from the right
  await expect(page).toHaveScreenshot("board-inspector.png");
});

test("a card's right-click menu", async ({ page }) => {
  await open(page);
  await settled(page);
  await page.locator(".board-card").first().click({ button: "right" });
  await expect(page).toHaveScreenshot("board-card-menu.png");
});

test("a box's right-click menu", async ({ page }) => {
  await open(page);
  await settled(page);
  await page.locator(".board-box").first().click({ button: "right" });
  await expect(page).toHaveScreenshot("board-box-menu.png");
});

test("a phone asks to pair", async ({ page }) => {
  await open(page);
  await settled(page);
  // ADR-0032: `POST /pair` blocks on this dialog, on whichever screen is open — the
  // Rust side shows the window and emits. There is no other way to reach it.
  await emit(page, "pairing-request", {
    requestId: "req-1",
    deviceName: "Pixel 8",
    platform: "android",
    remoteAddr: "100.92.14.9",
  });
  await page.getByText("Pixel 8").first().waitFor();
  await expect(page).toHaveScreenshot("board-pairing-request.png");
});

// `test.use` is a file/describe-level declaration, never a statement inside a test —
// Playwright throws rather than applying it, which is easy to miss because the error
// arrives as a failing screenshot.
test.describe("light theme", () => {
  test.use({ theme: "light" });

  test("the Inbox in light", async ({ page }) => {
    await open(page);
    await settled(page);
    await expect(page).toHaveScreenshot("board-inbox-light.png");
  });
});

test("the rail reaches every surface", async ({ page }) => {
  await open(page);
  // Not a screenshot: a smoke test that each rail entry mounts something. A screen
  // that throws on mount leaves the rail up and the pane blank, which photographs as
  // a deliberate empty state on every one of the shots below.
  for (const caption of ["Notes", "Folders", "Timeline", "Insights", "Settings", "Trash"]) {
    await rail(page, caption);
    await expect(page.getByText(caption, { exact: false }).first()).toBeVisible();
  }
  expect(await unhandledCommands(page)).toEqual([]);
});
