import { expect, openBoard, searchFor, test, type Page } from "./fixtures";

/** What only a real layout can say about cards and boxes: heights, what covers what, and contrast. */

test("a box's name stays above other boxes and below cards", async ({ page }) => {
  await openBoard(page);
  const hits = await page.evaluate(() => {
    const [box, other] = document.querySelectorAll<HTMLElement>(".board-box");
    const label = box.querySelector<HTMLElement>(".box-label")!;
    const left = parseFloat(box.style.left);
    const top = parseFloat(box.style.top);
    // A second box dragged across the first one's name, with its own name well clear.
    Object.assign(other.style, { left: `${left - 200}px`, top: `${top - 100}px`, width: "600px", height: "400px" });
    const r = label.getBoundingClientRect();
    const hit = () => document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    const overBox = label.contains(hit());
    // A card dragged over that name still covers it.
    const card = document.querySelector<HTMLElement>(".board-card")!;
    Object.assign(card.style, { left: `${left}px`, top: `${top}px` });
    return { overBox, overCard: card.contains(hit()) };
  });
  expect(hits).toEqual({ overBox: true, overCard: true });
});

/**
 * Rust packs boxes with `nominal_card_h` (`commands/canvas.rs`) and can't see the CSS, so a bigger font
 * or line height clips the last row of a box with every Rust test green. Each card's text is filled to
 * its clamp and measured. The numbers are Rust's; change both together.
 */
test("a full Inbox card fits the height Rust reserves for it", async ({ page }) => {
  await openBoard(page);
  const heights = await page.evaluate(() => {
    const long = "Words long enough to wrap onto every line the clamp allows and then some ".repeat(5);
    const card = (text: string) =>
      Array.from(document.querySelectorAll<HTMLElement>(".board-card")).find((c) => (c.textContent ?? "").includes(text))!;
    const note = card("Three things that moved");
    const bookmark = card("adr.github.io");
    const canvas = card("Field notes");
    const plain = card("Garden plan");
    for (const c of [note, bookmark, plain])
      for (const el of c.querySelectorAll(".card-title, .card-snippet, .line-clamp-2, .line-clamp-3")) el.textContent = long;
    canvas.querySelector<HTMLElement>(".canvas-card-cover")!.style.height = "160px";
    return { note: note.offsetHeight, bookmark: bookmark.offsetHeight, canvas: canvas.offsetHeight, plain: plain.offsetHeight };
  });
  expect(heights.note).toBeLessThanOrEqual(137);
  expect(heights.bookmark).toBeLessThanOrEqual(285);
  expect(heights.canvas).toBeLessThanOrEqual(250);
  expect(heights.plain).toBeLessThanOrEqual(84);
  // And the text did reach its clamp, or the limits above prove nothing.
  expect(heights.note).toBeGreaterThan(125);
  expect(heights.bookmark).toBeGreaterThan(270);
});

test("a Search card fits a two-line title and a two-line snippet", async ({ page }) => {
  await openBoard(page);
  await searchFor(page, "the");
  const heights = await page.locator("p.line-clamp-2").first().evaluate((snippet) => {
    const title = snippet.previousElementSibling as HTMLElement;
    title.textContent = "A title long enough to wrap onto a second line and then some ".repeat(3);
    snippet.textContent = "A snippet long enough to wrap onto a second line and then some ".repeat(3);
    // Layout heights, not `clientHeight`, which would round a clipped pixel away.
    return [title, snippet].map((el) => parseFloat(getComputedStyle(el).height));
  });
  expect(heights).toEqual([40, 36]); // two whole lines each
});

/** Perceived lightness (OKLab L, 0 to 1) of an element's background, read back from a canvas. */
const lightness = (page: Page, selector: string) =>
  page.locator(selector).first().evaluate((el) => {
    const c = document.createElement("canvas").getContext("2d")!;
    c.fillStyle = getComputedStyle(el).backgroundColor;
    c.fillRect(0, 0, 1, 1);
    const [r, g, b] = [...c.getImageData(0, 0, 1, 1).data].map((v) => (v / 255) ** 2.2);
    return Math.cbrt(0.2126 * r + 0.7152 * g + 0.0722 * b);
  });

// Both themes: what is right differs between them.
for (const theme of ["dark", "light"] as const) {
  test.describe(theme, () => {
    test.use({ theme });
    test(`cards stand clear of their box, and black strokes are flipped only on a dark card (${theme})`, async ({ page }) => {
      await openBoard(page);
      const [card, box, canvas] = [await lightness(page, ".board-card"), await lightness(page, ".board-box"), await lightness(page, "body")];
      expect(card - box).toBeGreaterThan(theme === "dark" ? 0.06 : 0.03);
      expect(canvas - box).toBeGreaterThan(0.015);
      const drawing = page.locator(".board-card .card-drawing img").first();
      expect(decodeURIComponent((await drawing.getAttribute("src"))!).includes("invert(93%)")).toBe(theme === "dark");
    });
  });
}
