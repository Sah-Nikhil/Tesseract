import { emit, expect, fail, inspect, open, openBoard, pass, rail, railButton, searchFor, sent, settled, test, withMock, type Page } from "./fixtures";
import { details, EMBEDDINGS, find, heading, settledPicture } from "./graph";

/**
 * The Graph screen. The drawing is a canvas, so these drive everything around it: the panel, links, and
 * the ways out and back. Where the camera goes is `lib/graph.test.ts`; what it looks like is a person's
 * call (`docs/records/user_test.md`).
 */

const VEC0 = "The virtual table takes the insert and drops the clause";
const REVIEW = "Three things that moved: the pairing rewrite";
const PAPER = "Retrieval-augmented generation for knowledge-intensive tasks";

const inPanel = (page: Page, name: string | RegExp) => details(page).getByRole("button", { name, exact: typeof name === "string" });
const overview = (page: Page) => expect(details(page).getByText("Your Vault")).toBeVisible();
const back = (page: Page) => page.getByRole("button", { name: "Back", exact: true });
const grouping = (page: Page) => page.getByRole("combobox", { name: "Group by" });
async function groupBy(page: Page, name: string) {
  await grouping(page).click();
  await page.getByRole("option", { name }).click();
  await expect(page.getByRole("listbox")).toHaveCount(0);
}
async function openGraph(page: Page) {
  await open(page);
  await expect(details(page)).toBeVisible();
}

test.use({ mainView: "graph" });

test("the panel lists places, a Collection and an Object's links, by each grouping, and keeps the selection", async ({ page }) => {
  await openGraph(page);
  await expect(inPanel(page, /^Inbox/)).toBeVisible();
  await inPanel(page, /^Research/).click();
  await expect(heading(page, "Research")).toBeVisible();
  await expect(details(page).getByText("In this Collection")).toBeVisible();
  await find(page, EMBEDDINGS);
  for (const list of ["Relationships", "Backlinks"])
    await expect(details(page).getByRole("list", { name: list }).getByRole("listitem")).toHaveCount(1);

  // Escape closes the link card first, and then steps back through what was selected.
  await inPanel(page, "Link").click();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("region", { name: "New Relationship" })).toHaveCount(0);
  await expect(heading(page, EMBEDDINGS)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(heading(page, "Research")).toBeVisible();
  await page.keyboard.press("Escape");
  await overview(page);

  await groupBy(page, "Collections");
  await expect(inPanel(page, /^Unfiled/)).toBeVisible();
  await expect(inPanel(page, /^Inbox/)).toHaveCount(0);
  await groupBy(page, "Relationships");
  await expect(inPanel(page, /^Most linked/)).toBeVisible();
  await find(page, EMBEDDINGS);
  await groupBy(page, "Overview");
  await expect(heading(page, EMBEDDINGS)).toBeVisible();

  // An Object on a Canvas that no longer exists can still be browsed to.
  await page.keyboard.press("Escape");
  await inPanel(page, /^Location unavailable/).click();
  await inPanel(page, "Screen recording: the pairing dialog").click();
  await expect(details(page).locator("dd").first()).toHaveText("Location unavailable");
});

test("every way out of the Graph leads back to what was selected", async ({ page }) => {
  await page.setViewportSize({ width: 1100, height: 420 }); // so that the panel has something to scroll
  await openGraph(page);
  await test.step("a Note: the grouping and the panel's scroll too", async () => {
    await groupBy(page, "Collections");
    await find(page, EMBEDDINGS);
    const scroller = details(page).locator("> div").last();
    await scroller.evaluate((el) => el.scrollTo(0, 60));
    const at = await scroller.evaluate((el) => el.scrollTop);
    expect(at).toBeGreaterThan(0);
    await inPanel(page, "Open").click();
    await expect(page.getByPlaceholder("Search notes")).toBeVisible();
    await back(page).click();
    await expect(heading(page, EMBEDDINGS)).toBeVisible();
    await expect(grouping(page)).toHaveText("Collections");
    await expect.poll(() => scroller.evaluate((el) => el.scrollTop)).toBe(at);
  });
  const backToGraph = page.getByRole("button", { name: "Back to Graph" });
  await test.step("a Collection in Folders", async () => {
    await page.keyboard.press("Escape");
    await inPanel(page, /^Research/).click();
    await inPanel(page, "Open in Folders").click();
    await expect(railButton(page, "Folders")).toHaveAttribute("aria-current", "page");
    await expect(page.locator(".content-row").filter({ hasText: EMBEDDINGS })).toBeVisible();
    await backToGraph.click();
    await expect(heading(page, "Research")).toBeVisible();
  });
  await test.step("a Canvas, also from two screens on", async () => {
    await find(page, "Field notes");
    await inPanel(page, "Open").click();
    await expect(page.locator(".canvas-crumbs")).toBeVisible();
    await searchFor(page, "vector");
    await backToGraph.click();
    await expect(heading(page, "Field notes")).toBeVisible();
    await expect(details(page).getByText("On this Canvas")).toBeVisible();
  });
  await test.step("a link written in a Note's text leads to that Note", async () => {
    await find(page, EMBEDDINGS);
    await inPanel(page, `Where the link to ${PAPER} comes from`).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Open source Note" }).click();
    await expect(page.getByPlaceholder("Search notes")).toBeVisible();
  });
});

test("Show in Graph in a Collection's Inspector opens on that Object, and Back returns to the Collection", async ({ page }) => {
  await open(page);
  await rail(page, "Folders");
  await page.getByText("Research", { exact: true }).first().click();
  const row = page.locator(".content-row").filter({ hasText: EMBEDDINGS });
  await row.click();
  await page.getByRole("complementary", { name: "Inspector" }).getByRole("button", { name: "Show in Graph" }).click();
  await expect(heading(page, EMBEDDINGS)).toBeVisible();
  await back(page).click();
  await expect(row).toBeVisible();
  await expect(page.locator(".folder-row.selected")).toContainText("Research");
  await rail(page, "Graph"); // from the rail there is nowhere to go back to
  await expect(details(page)).toBeVisible();
  await expect(back(page)).toHaveCount(0);
});

test.describe("with the Inbox as the main view", () => {
  test.use({ mainView: "inbox" });
  test("the Inspector's Show in Graph and Link fit beside their heading", async ({ page }) => {
    await openBoard(page);
    const inspector = await inspect(page, REVIEW);
    await settled(inspector);
    const at = async (name: string, role: "button" | "heading") => (await inspector.getByRole(role, { name, exact: true }).boundingBox())!;
    const [title, show, link, panel] = [
      await at("Relationships", "heading"),
      await at("Show in Graph", "button"),
      await at("Link", "button"),
      (await inspector.boundingBox())!,
    ];
    expect(show.x).toBeGreaterThan(title.x + title.width + 24);
    expect(link.x + link.width).toBeLessThanOrEqual(panel.x + panel.width - 8);
    expect(Math.abs(show.y - link.y)).toBeLessThan(2);
    await inspector.getByRole("button", { name: "Show in Graph" }).click();
    await expect(heading(page, REVIEW)).toBeVisible();
  });
});

test.describe("the view itself", () => {
  // Nothing moves by itself, so one pose is always the same pixels.
  test.use({ contextOptions: { reducedMotion: "reduce" } });

  test("Escape and Back bring back the view that was there: turned and zoomed by hand, or the whole Vault", async ({ page }) => {
    await openGraph(page);
    const whole = await settledPicture(page);
    await find(page, EMBEDDINGS);
    const focused = await settledPicture(page);
    await page.getByRole("button", { name: "Turn right" }).click();
    await page.getByRole("button", { name: "Zoom in" }).click();
    const steered = await settledPicture(page);
    expect(steered.equals(focused)).toBe(false);

    await inPanel(page, "Open").click();
    await back(page).click();
    await expect(heading(page, EMBEDDINGS)).toBeVisible();
    expect((await settledPicture(page)).equals(steered)).toBe(true);
    await inPanel(page, "Research").click();
    await expect(heading(page, "Research")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(heading(page, EMBEDDINGS)).toBeVisible();
    expect((await settledPicture(page)).equals(steered)).toBe(true);
    await page.keyboard.press("Escape");
    await overview(page);
    expect((await settledPicture(page)).equals(whole)).toBe(true);
  });

  test("a click on a point selects it, and picks the target while linking", async ({ page }) => {
    await openGraph(page);
    await settledPicture(page);
    /** Somewhere on the drawing that holds a point, other than those within 60px of `avoid`. */
    const point = (avoid: { x: number; y: number }[] = []) =>
      page.getByRole("img", { name: /^Graph of the Vault/ }).evaluate((el, skip) => {
        const box = el.getBoundingClientRect();
        for (let y = box.top + 30; y < box.bottom - 30; y += 7) {
          for (let x = box.left + 30; x < box.right - 30; x += 7) {
            if (skip.some((s) => Math.hypot(s.x - x, s.y - y) < 60)) continue;
            el.dispatchEvent(new PointerEvent("pointermove", { clientX: x, clientY: y, bubbles: true }));
            if ((el as HTMLElement).style.cursor === "pointer") return { x, y };
          }
        }
        throw new Error("no point found");
      }, avoid);
    const at = await point();
    await page.mouse.click(at.x, at.y);
    await expect(details(page).getByRole("heading", { level: 2 })).toBeVisible();

    await find(page, REVIEW);
    await inPanel(page, "Link").click();
    const chosen = page.getByRole("region", { name: "New Relationship" }).getByRole("button", { name: "Change" });
    // Points that can't be a target say so and leave the picker as it was.
    const tried: { x: number; y: number }[] = [];
    while (tried.length < 12 && !(await chosen.isVisible())) {
      const next = await point(tried);
      tried.push(next);
      await page.mouse.click(next.x, next.y);
      await pass(page, 100);
    }
    await expect(chosen).toBeVisible();
    await expect(heading(page, REVIEW)).toBeVisible();
  });
});

test("choosing from the panel by keyboard keeps the focus in it", async ({ page }) => {
  await openGraph(page);
  await inPanel(page, /^Research/).press("Enter");
  await expect(heading(page, "Research")).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(inPanel(page, "Open in Folders")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(details(page).getByText("Your Vault")).toBeFocused();
  await find(page, REVIEW);
  await inPanel(page, "Link").press("Enter");
  await expect(page.getByRole("combobox", { name: "Object to link to" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(inPanel(page, "Link")).toBeFocused();
});

test("names in the panel are never cut inside a word", async ({ page }) => {
  await openGraph(page);
  const tiles = details(page).locator("[data-graph-key^='object:']:visible").filter({ has: page.locator(".line-clamp-3") });
  await expect(tiles.first()).toBeVisible();
  // At 1100px the panel is under 330px, so tiles go two across and a word has room.
  const [first, second] = [(await tiles.nth(0).boundingBox())!, (await tiles.nth(1).boundingBox())!];
  expect(first.width).toBeGreaterThan(110);
  expect(second.y).toBe(first.y);
  const cut = await tiles.evaluateAll((els) =>
    els.flatMap((el) => {
      const text = [...el.lastElementChild!.childNodes].find((n) => n.nodeType === Node.TEXT_NODE)!;
      return [...text.textContent!.matchAll(/[A-Za-z]+/g)].flatMap((m) => {
        const range = document.createRange();
        range.setStart(text, m.index);
        range.setEnd(text, m.index + m[0].length);
        // The clamped last line reports its rectangles twice, so count lines, not rectangles.
        return new Set([...range.getClientRects()].map((b) => Math.round(b.top))).size > 1 ? [m[0]] : [];
      });
    }),
  );
  expect(cut).toEqual([]);
});

test("a link shows on both Objects and comes off both; one that fails stays open with the reason", async ({ page }) => {
  await openGraph(page);
  await find(page, REVIEW);
  await inPanel(page, "Link").click();
  const card = page.getByRole("region", { name: "New Relationship" });
  await card.getByRole("combobox", { name: "Object to link to" }).fill("virtual table");
  await card.getByRole("option", { name: VEC0 }).click();
  await card.getByRole("combobox", { name: "Relationship type" }).click();
  await page.getByRole("option", { name: "Part of" }).click();
  const disk = await fail(page, "create_relationship", "disk is full");
  await card.getByRole("button", { name: "Link", exact: true }).click();
  await expect(card.getByRole("alert")).toContainText("disk is full");
  await expect(details(page).getByText("Not linked to anything yet.")).toBeVisible();
  await disk.heal();
  await card.getByRole("button", { name: "Try again" }).click();
  await expect(card).toHaveCount(0);

  await details(page).getByRole("list", { name: "Relationships" }).getByRole("button", { name: `Part of ${VEC0}` }).click();
  await expect(heading(page, VEC0)).toBeVisible();
  const backlinks = details(page).getByRole("list", { name: "Backlinks" });
  await expect(backlinks.getByText(REVIEW)).toBeVisible();
  await backlinks.getByRole("button", { name: `Remove Relationship with ${REVIEW}` }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Remove" }).click();
  await expect(backlinks).toHaveCount(0);
  await find(page, REVIEW);
  await expect(details(page).getByText("Not linked to anything yet.")).toBeVisible();
});

test("Open shows an image, sends a PDF to the computer or says why not; what can't open is inspected", async ({ page }) => {
  await openGraph(page);
  await find(page, "Whiteboard: the two version counters");
  await inPanel(page, "Open").click();
  const image = page.locator(".board-lightbox");
  await expect(image).toBeVisible();
  await expect(async () => {
    await page.keyboard.press("Escape");
    await expect(image).toHaveCount(0, { timeout: 500 });
  }).toPass();
  await expect(heading(page, "Whiteboard: the two version counters")).toBeVisible();

  await find(page, PAPER);
  await inPanel(page, "Open").click();
  await expect.poll(() => sent(page, "open_attachment")).toEqual([{ objectId: "obj-pdf-rag" }]);
  await fail(page, "open_attachment", "its file is missing");
  await inPanel(page, "Open").click();
  await expect(page.locator("[data-sonner-toast]")).toContainText("its file is missing");

  await find(page, "Reviewer, Android release");
  await inPanel(page, "Inspect").click();
  const inspector = page.getByRole("complementary", { name: "Inspector" });
  await expect(inspector).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(inspector).toHaveCount(0);
  await expect(heading(page, "Reviewer, Android release")).toBeVisible();
});

test("the Graph follows the Vault: a trashed selection falls back to its place, a failed refresh keeps what is drawn", async ({ page }) => {
  await openGraph(page);
  await find(page, EMBEDDINGS);
  await withMock(page, (mock) => void mock.getCommand("delete_object")!({ id: "obj-note-embeddings" }));
  await emit(page, "objects-changed", { ids: ["obj-note-embeddings"] });
  await expect(heading(page, "Inbox")).toBeVisible();

  await fail(page, "vault_graph", "locked");
  await emit(page, "objects-changed", { ids: ["obj-note-embeddings"] });
  await pass(page, 10_000); // the query's own retries
  await expect(page.getByText("Couldn’t refresh the graph")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(inPanel(page, /^Research/)).toBeVisible();
});

test("auto-rotate stays as it was set, and a narrow window puts the panel behind Details", async ({ page }) => {
  await openGraph(page);
  await page.getByRole("button", { name: "Pause auto-rotate" }).click();
  await rail(page, "Notes");
  await rail(page, "Graph");
  await expect(page.getByRole("button", { name: "Start auto-rotate" })).toBeVisible();
  await page.getByRole("button", { name: "Graph settings" }).click();
  await expect(page.getByRole("switch", { name: /Auto-rotate/ })).not.toBeChecked();
  await page.keyboard.press("Escape");

  await page.setViewportSize({ width: 700, height: 600 });
  const toggle = page.getByRole("button", { name: "Details", exact: true });
  await expect(toggle).toBeVisible();
  await expect(details(page)).toBeHidden();
  await toggle.click();
  await expect(inPanel(page, /^Research/)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(details(page)).toBeHidden();
  await expect(toggle).toBeFocused();
});
