import { expect, pass, type Page } from "./fixtures";

/** The Graph's panel and drawing, for the specs that open it. */

/** A Note goes by its first line, not by its stored title. */
export const EMBEDDINGS = "Cosine similarity over raw embeddings scores every pair high";

export const details = (page: Page) => page.getByRole("complementary", { name: "Graph details" });
export const heading = (page: Page, name: string) => details(page).getByRole("heading", { level: 2, name });

/** Search while the Graph is on screen: it moves to the hit. The first row is the full search. */
export async function find(page: Page, text: string) {
  // Shortcuts are off while a menu or a question is still closing.
  await expect(page.locator("[data-radix-focus-guard]")).toHaveCount(0);
  await page.keyboard.press("Control+k");
  await page.getByPlaceholder("Search your Vault…").fill(text);
  await page.getByRole("option", { name: text }).nth(1).click();
  await expect(heading(page, text)).toBeVisible();
}

/** The drawing once two looks in a row are the same: fonts and the panel's width arrive just after the screen. */
export async function settledPicture(page: Page) {
  await page.mouse.move(30, 600); // off the drawing: a hovered point is drawn differently
  const drawing = page.getByRole("img", { name: /^Graph of the Vault/ });
  let last = await drawing.screenshot();
  for (let i = 0; i < 12; i++) {
    await pass(page, 150);
    const next = await drawing.screenshot();
    if (next.equals(last)) return next;
    last = next;
  }
  throw new Error("the drawing never settled");
}
