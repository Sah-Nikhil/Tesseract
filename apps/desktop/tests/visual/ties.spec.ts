import { expect, open, rail, test, unhandledCommands, type Page } from "./fixtures";

/**
 * v0.44: ties on the Inbox. The fixture's "vec0" note has two: one that waits for approval (a one-way
 * "Led to", to the llama page) and one that was approved. These assert; the pictures are to look at.
 */

const card = (page: Page, id: string) => page.locator(`.board-card[data-card-id="${id}"]`);
const panel = (page: Page) => page.getByRole("complementary", { name: "What this is tied to" });

async function board(page: Page) {
  await open(page);
  await card(page, "obj-note-vec0").waitFor();
  await page.waitForTimeout(600);
}

test("v0_44 a click shows what a card is tied to, and nothing is drawn before it", async ({ page }) => {
  await board(page);
  await expect(page.locator(".tie-layer")).toHaveCount(0);
  await card(page, "obj-note-vec0").click();
  await expect(panel(page).locator(".tie-row")).toHaveCount(2);
  await expect(page.locator(".tie-layer .stroke")).toHaveCount(2);
  await expect(page).toHaveScreenshot("ties-card.png");

  // Something tied to nothing puts it away, as do Escape and the empty canvas.
  await card(page, "obj-note-release").click();
  await expect(panel(page)).toHaveCount(0);
  await card(page, "obj-note-vec0").click();
  await page.keyboard.press("Escape");
  await expect(panel(page)).toHaveCount(0);
  expect(await unhandledCommands(page)).toEqual([]);
});

test("v0_44 approving and denying, each with one Undo, agree with Insights", async ({ page }) => {
  await board(page);
  const pending = panel(page).locator(".tie-number.pending");
  await card(page, "obj-note-vec0").click();
  await expect(pending).toHaveCount(1);
  await panel(page).getByRole("button", { name: /^Approve:/ }).click();
  await expect(pending).toHaveCount(0);
  await expect(panel(page).locator(".tie-row")).toHaveCount(2);
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(pending).toHaveCount(1);

  await panel(page).getByRole("button", { name: /^Deny:/ }).click();
  await expect(panel(page).locator(".tie-row")).toHaveCount(1);
  await rail(page, "Insights");
  await expect(page.getByText("Tag", { exact: false }).first()).toBeVisible();
  const left = await page.evaluate(
    () =>
      (window as unknown as { __tesseract_mock: { getCommand: (c: string) => (a: object) => { kind: string }[] } }).__tesseract_mock
        .getCommand("list_insights")({})
        .filter((i) => i.kind === "relationship_suggestion").length,
  );
  expect(left).toBe(0);
  // Back on the board, the keyboard's Undo brings it back as it was: waiting.
  await rail(page, "Inbox");
  await card(page, "obj-note-vec0").waitFor();
  await page.waitForTimeout(600);
  await page.locator(".board").click({ position: { x: 30, y: 620 } });
  await page.keyboard.press("Control+z");
  await expect(page.getByText("Undid: Remove 1 tie")).toBeVisible();
  await page.waitForTimeout(200);
  await card(page, "obj-note-vec0").click();
  await expect(pending).toHaveCount(1);
});

test("v0_44 a line can be answered where it is", async ({ page }) => {
  await board(page);
  await card(page, "obj-note-vec0").click();
  await page.locator(".tie-number.on-line.pending").hover();
  await page.locator(".tie-card").getByRole("button", { name: /^Approve:/ }).click();
  await expect(page.locator(".tie-number.on-line.pending")).toHaveCount(0);
});

test("v0_44 the canvas menu removes ties after asking, and one Undo brings them back", async ({ page }) => {
  await board(page);
  const menu = () => page.locator(".board").click({ button: "right", position: { x: 30, y: 620 } });
  await menu();
  await page.getByRole("button", { name: /^Remove all AI ties/ }).click();
  await expect(page.getByRole("alertdialog")).toBeVisible();
  await page.getByRole("button", { name: "Cancel" }).click();
  await menu();
  await page.getByRole("button", { name: /^Remove all AI ties/ }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Remove" }).click();
  await card(page, "obj-note-vec0").click();
  await expect(panel(page)).toHaveCount(0);
  await page.getByRole("button", { name: "Undo" }).click();
  await page.waitForTimeout(200);
  await card(page, "obj-note-vec0").click();
  await expect(panel(page).locator(".tie-row")).toHaveCount(2);
});

test("v0_44 with Show ties off a click picks nothing, and that is kept", async ({ page }) => {
  await board(page);
  await page.getByRole("button", { name: "How to read the lines" }).click();
  await page.getByRole("switch").click();
  await page.keyboard.press("Escape");
  await card(page, "obj-note-vec0").click();
  await expect(panel(page)).toHaveCount(0);
  await page.reload();
  await card(page, "obj-note-vec0").waitFor();
  await page.waitForTimeout(600);
  await card(page, "obj-note-vec0").click();
  await expect(panel(page)).toHaveCount(0);
});

test("v0_44 a drag still moves a card and a pan the canvas, and neither picks", async ({ page }) => {
  await board(page);
  const c = card(page, "obj-note-vec0");
  const before = (await c.boundingBox())!;
  await page.mouse.move(before.x + 40, before.y + 20);
  await page.mouse.down();
  await page.mouse.move(before.x + 70, before.y + 45, { steps: 4 });
  await page.mouse.up();
  await expect(panel(page)).toHaveCount(0);
  expect((await c.boundingBox())!.x).toBeGreaterThan(before.x + 20);
  // The right-click menu and the double-click that opens a card are as they were.
  await c.click({ button: "right" });
  await expect(page.getByText("Open in editor")).toBeVisible();
  await page.keyboard.press("Escape");
  await c.dblclick();
  await expect(page.locator(".ProseMirror").first()).toBeVisible();
});
