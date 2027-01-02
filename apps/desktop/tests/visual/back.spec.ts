import { boardCard, expect, open, openBoard, rail, test, type Page } from "./fixtures";

/** Back from where things were opened. Which route is under which is `lib/routeStack.test.ts`. */

const back = (page: Page) => page.getByRole("button", { name: "Back", exact: true });
const search = (page: Page) => page.getByPlaceholder("Search notes");

test("a Note opened from a Custom Canvas goes Back to it; opened from the rail it has no Back", async ({ page }) => {
  await openBoard(page);
  await boardCard(page, "Field notes").dblclick();
  const card = boardCard(page, "They never named a folder");
  await card.click({ button: "right" });
  await page.getByRole("button", { name: "Open in editor" }).click();
  await expect(search(page)).toBeVisible();

  // Back stands in the corner, as far in as the buttons on the right, with the dates over the text
  // where there is room and beside Back where there isn't.
  const header = page.locator("main header").filter({ has: back(page) });
  const dates = header.getByText(/^Created/);
  const left = async (l: ReturnType<Page["locator"]>) => (await l.boundingBox())!.x;
  const edges = async () => {
    const [h, t] = [(await header.boundingBox())!, (await header.getByTitle("Move to Trash").boundingBox())!];
    return [(await left(back(page))) - h.x, h.x + h.width - (t.x + t.width)];
  };
  await page.setViewportSize({ width: 1600, height: 900 });
  await expect.poll(async () => Math.abs((await left(dates)) - (await left(page.locator(".ProseMirror").first())))).toBeLessThan(8);
  await page.setViewportSize({ width: 1000, height: 700 });
  await expect.poll(async () => (await left(dates)) - (await left(back(page))) - (await back(page).boundingBox())!.width).toBeCloseTo(10, 0);
  expect(await edges()).toEqual([12, 12]);

  await back(page).click();
  await expect(card).toBeVisible();
  await expect(search(page)).toHaveCount(0);

  await rail(page, "Notes");
  await page.getByText("Cosine similarity over raw").first().click();
  await expect(page.locator(".ProseMirror")).toBeVisible();
  await expect(back(page)).toHaveCount(0);
});

test("Folders: Back returns to the Collection a Note was opened in; the rail and the header's Back go to the start page", async ({ page }) => {
  await open(page);
  await rail(page, "Folders");
  const header = page.locator(".folders-content-header");
  const startPage = async () => {
    await expect(header).toContainText("Quick Open");
    await expect(header.getByRole("button", { name: "Back", exact: true })).toHaveCount(0);
  };
  const row = page.locator(".content-row").filter({ hasText: "The virtual table takes the insert" });
  const openResearch = async () => {
    await page.getByText("Research", { exact: true }).first().click();
    await expect(header).toContainText("Research");
  };
  await startPage();
  await openResearch();
  await row.dblclick();
  await expect(search(page)).toBeVisible();
  await back(page).click();
  await expect(header).toContainText("Research");
  await expect(row).toBeVisible();

  await rail(page, "Folders"); // also while a Collection is open here
  await startPage();
  await openResearch();
  await rail(page, "Inbox");
  await rail(page, "Folders");
  await startPage();
  await openResearch();
  await header.getByRole("button", { name: "Back", exact: true }).click();
  await startPage();
});
