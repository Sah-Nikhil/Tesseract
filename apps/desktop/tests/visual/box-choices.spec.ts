import { expect, open, rail, test, unhandledCommands, type Page } from "./fixtures";

/**
 * v0.48 (ADR-0067): choosing a box for a loose note. The fixture has two, "Weekly review" and the
 * release task, each offered Shipping, Writing and Research. That a choice changes what the next
 * note is offered is Rust's, and tested there.
 */

const card = (page: Page, id: string) => page.locator(`.board-card[data-card-id="${id}"]`);
const panel = (page: Page) => page.getByRole("complementary", { name: "What this is tied to" });
const choices = (page: Page) => page.getByRole("region", { name: "Where it could go" });
const pill = (page: Page) => page.getByRole("button", { name: /to file$/ });
const homeOf = (page: Page, id: string) =>
  page.evaluate(
    (id) =>
      (window as unknown as { __tesseract_mock: { getCommand: (c: string) => (a: object) => { id: string; primaryCollectionId: string | null }[] } })
        .__tesseract_mock.getCommand("list_canvas_objects")({ canvasId: "cnv-inbox" })
        .find((o) => o.id === id)?.primaryCollectionId,
    id,
  );

async function board(page: Page) {
  await open(page);
  await card(page, "obj-note-review").waitFor();
  await page.waitForTimeout(600);
}

test("v0_48 one click files a loose note, and Undo puts it back where it was", async ({ page }) => {
  await board(page);
  await expect(pill(page)).toHaveText("2 to file");
  const before = await card(page, "obj-note-review").boundingBox();
  await card(page, "obj-note-review").click();
  await expect(choices(page).locator(".box-choice")).toHaveCount(3);
  await expect(page).toHaveScreenshot("box-choices.png");
  await choices(page).locator(".box-choice").nth(1).click();
  await expect(panel(page)).toHaveCount(0);
  await expect(pill(page)).toHaveText("1 to file");
  expect(await homeOf(page, "obj-note-review")).toBe("col-writing");

  await page.getByRole("button", { name: "Undo" }).click();
  await expect(pill(page)).toHaveText("2 to file");
  expect(await homeOf(page, "obj-note-review")).toBeNull();
  expect(await card(page, "obj-note-review").boundingBox()).toEqual(before);
  expect(await unhandledCommands(page)).toEqual([]);
});

test("v0_48 the pill goes through the notes one by one, with the number keys", async ({ page }) => {
  await board(page);
  await pill(page).click();
  await expect(choices(page)).toContainText("2 left");
  await expect(panel(page).getByRole("heading", { level: 2 })).toContainText("Three things that moved");
  await page.keyboard.press("3");
  await expect(panel(page).getByRole("heading", { level: 2 })).toContainText("Install 0.11.0");
  await expect(choices(page)).toContainText("1 left");
  await page.keyboard.press("9");
  await page.keyboard.press("1");
  await expect(panel(page)).toHaveCount(0);
  await expect(pill(page)).toHaveCount(0);
  expect(await homeOf(page, "obj-note-review")).toBe("col-research");
  expect(await homeOf(page, "obj-task-release")).toBe("col-shipping");
});

test("v0_48 it goes on to the next note while ties are hidden, and stops when closed", async ({ page }) => {
  await page.addInitScript(() => window.localStorage.setItem("tesseract-show-ties", "0"));
  await board(page);
  await pill(page).click();
  await page.keyboard.press("1");
  await expect(panel(page).getByRole("heading", { level: 2 })).toContainText("Install 0.11.0");
  await expect(choices(page)).toContainText("1 left");
  await page.keyboard.press("Escape");
  await expect(panel(page)).toHaveCount(0);
  await expect(pill(page)).toHaveText("1 to file");
  await card(page, "obj-task-release").click();
  await expect(choices(page)).not.toContainText("left");
});

test("v0_48 a new box, another box, and leaving it loose are answers too", async ({ page }) => {
  await board(page);
  await card(page, "obj-note-review").click();
  await choices(page).getByRole("button", { name: "New box…" }).click();
  // A digit in the name is a digit, not a choice.
  await page.getByPlaceholder("e.g. Recipes").pressSequentially("Plan 2");
  await page.getByRole("button", { name: "Create and file" }).click();
  await expect(page.locator(".box-name", { hasText: "Plan 2" })).toHaveCount(1);
  expect(await homeOf(page, "obj-note-review")).toMatch(/^col-new/);
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(page.locator(".box-name", { hasText: "Plan 2" })).toHaveCount(0);

  await card(page, "obj-note-review").click();
  await choices(page).getByRole("button", { name: "Leave loose" }).click();
  await expect(pill(page)).toHaveText("1 to file");
  expect(await homeOf(page, "obj-note-review")).toBeNull();
  await page.keyboard.press("Control+z");
  await expect(pill(page)).toHaveText("2 to file");
  expect(await unhandledCommands(page)).toEqual([]);
});

test("v0_48 a box inside a box is one click", async ({ page }) => {
  await open(page);
  await page.evaluate(() => {
    const c = (window as unknown as { __tesseract_mock: { getCommand: (c: string) => (a: object) => { id: string; partOf?: string }[] } }).__tesseract_mock;
    const make = c.getCommand("create_collection") as unknown as (a: object) => { partOf?: string };
    for (const name of ["Vectors", "Papers"]) make({ name, x: 900, y: 420, w: 200, h: 120 }).partOf = "col-research";
  });
  await rail(page, "Notes");
  await rail(page, "Inbox");
  await card(page, "obj-note-review").waitFor();
  await page.waitForTimeout(600);
  await pill(page).click();
  const inside = page.getByRole("group", { name: "Inside Research" });
  await expect(inside.getByRole("button")).toHaveText(["Vectors", "Papers"]);
  await expect(page).toHaveScreenshot("box-choices-parts.png");
  await inside.getByRole("button", { name: "Papers" }).click();
  await expect(page.getByText("Filed in Research › Papers")).toBeVisible();
  expect(await homeOf(page, "obj-note-review")).toMatch(/^col-new/);
});

test.describe("light", () => {
  test.use({ theme: "light" });
  test("v0_48 the choices in light, in a narrow window", async ({ page }) => {
    await page.setViewportSize({ width: 800, height: 500 });
    await board(page);
    await pill(page).click();
    await expect(choices(page)).toBeVisible();
    await page.waitForTimeout(400);
    const [zoom, dock] = [await page.locator(".canvas-zoom-pill").boundingBox(), await page.locator(".board-pill-dock").boundingBox()];
    expect(zoom!.x + zoom!.width).toBeLessThanOrEqual(dock!.x);
    await expect(page).toHaveScreenshot("box-choices-light.png");
  });
});
