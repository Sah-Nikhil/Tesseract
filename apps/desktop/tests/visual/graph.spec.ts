import { emit, expect, open, rail, railButton, test, unhandledCommands, type Page } from "./fixtures";

/**
 * v0.42: the Graph screen. The drawing is a canvas, so these drive everything around it: the
 * panel, search, links, and the ways out and back. What the drawing itself looks like is a
 * person's call (`docs/records/user_test.md`).
 */

// A Note goes by its first line, not its stored title.
const EMBEDDINGS = "Cosine similarity over raw embeddings scores every pair high";
const VEC0 = "The virtual table takes the insert and drops the clause";
const REVIEW = "Three things that moved: the pairing rewrite";
const PAPER = "Retrieval-augmented generation for knowledge-intensive tasks";

const details = (page: Page) => page.getByRole("complementary", { name: "Graph details" });
const heading = (page: Page, name: string) => details(page).getByRole("heading", { level: 2, name });

// v0.42.1: only the main view is in the rail.
test.use({ mainView: "graph" });

async function openGraph(page: Page) {
  await open(page);
  await rail(page, "Graph");
  await details(page).waitFor();
}

async function find(page: Page, text: string) {
  // Shortcuts are off while a menu or a question is still closing.
  await expect(page.locator("[data-radix-focus-guard]")).toHaveCount(0);
  await page.keyboard.press("Control+k");
  await page.getByPlaceholder("Search your Vault…").fill(text);
  // The first row is the full search; the hits follow it.
  await page.getByRole("option", { name: text }).nth(1).click();
  await expect(heading(page, text)).toBeVisible();
}

for (const theme of ["dark", "light"] as const) {
  test.describe(theme, () => {
    test.use({ theme, contextOptions: { reducedMotion: "reduce" } });

    test(`v0_42 the overview, a Collection and an Object (${theme})`, async ({ page }) => {
      await openGraph(page);
      await expect(details(page).getByRole("button", { name: /^Inbox/ })).toBeVisible();
      await page.waitForTimeout(700);
      await page.screenshot({ path: `../../screenshots/desktop/graph-overview-${theme}.png` });

      await details(page).getByRole("button", { name: /^Research/ }).click();
      await expect(heading(page, "Research")).toBeVisible();
      await expect(details(page).getByText("In this Collection")).toBeVisible();
      await page.waitForTimeout(700);
      await page.screenshot({ path: `../../screenshots/desktop/graph-collection-${theme}.png` });

      await find(page, EMBEDDINGS);
      await expect(details(page).getByRole("list", { name: "Relationships" }).getByRole("listitem")).toHaveCount(1);
      await expect(details(page).getByRole("list", { name: "Backlinks" }).getByRole("listitem")).toHaveCount(1);
      await page.waitForTimeout(700);
      await page.screenshot({ path: `../../screenshots/desktop/graph-object-${theme}.png` });
      expect(await unhandledCommands(page)).toEqual([]);
    });
  });
}

test("v0_42 each grouping shows its own list and keeps the selection", async ({ page }) => {
  await openGraph(page);
  const group = async (name: string) => {
    await page.getByRole("combobox", { name: "Group by" }).click();
    await page.getByRole("option", { name }).click();
  };
  await group("Collections");
  await expect(details(page).getByRole("button", { name: /^Unfiled/ })).toBeVisible();
  await expect(details(page).getByRole("button", { name: /^Inbox/ })).toHaveCount(0);
  await group("Relationships");
  await expect(details(page).getByRole("button", { name: /^Most linked/ })).toBeVisible();
  await page.waitForTimeout(700);
  await page.screenshot({ path: "../../screenshots/desktop/graph-relationships.png" });
  await find(page, EMBEDDINGS);
  await group("Overview");
  await expect(heading(page, EMBEDDINGS)).toBeVisible();
});

test("v0_42 opening a Note and going Back restores the selection, grouping and panel scroll", async ({ page }) => {
  await openGraph(page);
  await page.getByRole("combobox", { name: "Group by" }).click();
  await page.getByRole("option", { name: "Collections" }).click();
  await find(page, EMBEDDINGS);
  const scroller = details(page).locator("> div").last();
  await scroller.evaluate((el) => el.scrollTo(0, 60));
  const scrolled = await scroller.evaluate((el) => el.scrollTop);

  await details(page).getByRole("button", { name: "Open", exact: true }).click();
  await page.getByPlaceholder("Search notes", { exact: false }).waitFor();
  await page.getByRole("button", { name: "Back", exact: true }).click();

  await expect(heading(page, EMBEDDINGS)).toBeVisible();
  await expect(page.getByRole("combobox", { name: "Group by" })).toHaveText("Collections");
  expect(await scroller.evaluate((el) => el.scrollTop)).toBe(scrolled);
});

test("v0_42 a place opened from Graph has a way back to it", async ({ page }) => {
  await openGraph(page);
  await details(page).getByRole("button", { name: /^Research/ }).click();
  await details(page).getByRole("button", { name: "Open in Folders" }).click();
  await expect(railButton(page, "Folders")).toHaveAttribute("aria-current", "page");
  await expect(page.locator(".content-row").filter({ hasText: EMBEDDINGS })).toBeVisible();
  await page.getByRole("button", { name: "Back to Graph" }).click();
  await expect(heading(page, "Research")).toBeVisible();

  await find(page, "Field notes");
  await details(page).getByRole("button", { name: "Open", exact: true }).click();
  await page.locator(".canvas-crumbs").waitFor();
  await page.getByRole("button", { name: "Back to Graph" }).click();
  await expect(heading(page, "Field notes")).toBeVisible();
  await expect(details(page).getByText("On this Canvas")).toBeVisible();
});

test("v0_42 Escape closes what is open, then steps back through what was selected", async ({ page }) => {
  await openGraph(page);
  await details(page).getByRole("button", { name: /^Research/ }).click();
  await find(page, EMBEDDINGS);
  await details(page).getByRole("button", { name: "Link", exact: true }).click();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("region", { name: "New Relationship" })).toHaveCount(0);
  await expect(heading(page, EMBEDDINGS)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(heading(page, "Research")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(details(page).getByText("Your Vault")).toBeVisible();
});

test.describe("with the Inbox as the main view", () => {
  test.use({ mainView: "inbox" });

  test("v0_42 Show in Graph in the Inspector opens Graph on that Object", async ({ page }) => {
    await open(page);
    await page.locator(".board-card").filter({ hasText: REVIEW }).first().click({ button: "right" });
    await page.getByRole("button", { name: "Inspect" }).or(page.getByRole("menuitem", { name: "Inspect" })).click();
    const inspector = page.getByRole("complementary", { name: "Inspector" });
    const show = inspector.getByRole("button", { name: "Show in Graph" });
    await show.waitFor();
    await page.waitForTimeout(300);
    // The heading, its count and both actions share one line of a 320px panel.
    const line = await inspector.getByRole("heading", { name: "Relationships" }).boundingBox();
    const link = await inspector.getByRole("button", { name: "Link", exact: true }).boundingBox();
    const panel = await inspector.boundingBox();
    const at = await show.boundingBox();
    expect(at!.x).toBeGreaterThan(line!.x + line!.width + 24);
    expect(link!.x + link!.width).toBeLessThanOrEqual(panel!.x + panel!.width - 8);
    expect(Math.abs(at!.y - link!.y)).toBeLessThan(2);
    await page.screenshot({ path: "../../screenshots/desktop/graph-inspector-entry.png" });
    await show.click();
    await expect(heading(page, REVIEW)).toBeVisible();
  });
});

test.describe("the view itself", () => {
  // Nothing animates, so one pose is always the same pixels.
  test.use({ contextOptions: { reducedMotion: "reduce" } });
  const picture = async (page: Page) => {
    await page.mouse.move(30, 600); // off the drawing: a hovered point is drawn differently
    const canvas = page.getByRole("img", { name: /^Graph of the Vault/ });
    // Settled once two in a row match: fonts and the panel's width arrive just after the screen.
    let last = await canvas.screenshot();
    for (let i = 0; i < 12; i++) {
      await page.waitForTimeout(150);
      const next = await canvas.screenshot();
      if (next.equals(last)) return next;
      last = next;
    }
    throw new Error("the drawing never settled");
  };

  test("v0_42 Back and Escape bring back a view that was turned and zoomed by hand", async ({ page }) => {
    await openGraph(page);
    await find(page, EMBEDDINGS);
    const focused = await picture(page);
    await page.getByRole("button", { name: "Turn right" }).click();
    await page.getByRole("button", { name: "Zoom in" }).click();
    const steered = await picture(page);
    expect(steered.equals(focused)).toBe(false);

    await details(page).getByRole("button", { name: "Open", exact: true }).click();
    await page.getByRole("button", { name: "Back", exact: true }).click();
    await expect(heading(page, EMBEDDINGS)).toBeVisible();
    expect((await picture(page)).equals(steered)).toBe(true);

    await details(page).getByRole("button", { name: "Research" }).click();
    await expect(heading(page, "Research")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(heading(page, EMBEDDINGS)).toBeVisible();
    expect((await picture(page)).equals(steered)).toBe(true);
  });

  test("v0_42 clearing an Object that Graph opened on shows the whole Vault", async ({ page }) => {
    await open(page);
    await rail(page, "Folders");
    await page.getByText("Research", { exact: true }).first().click();
    await page.locator(".content-row").filter({ hasText: EMBEDDINGS }).click();
    await page.getByRole("complementary", { name: "Inspector" }).getByRole("button", { name: "Show in Graph" }).click();
    await expect(heading(page, EMBEDDINGS)).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(details(page).getByText("Your Vault")).toBeVisible();
    // There was no overview to go back to, so it must be the one Fit all gives.
    const cleared = await picture(page);
    await page.getByRole("button", { name: "Fit all" }).click();
    expect((await picture(page)).equals(cleared)).toBe(true);
  });

  test("v0_42 Escape after changing the grouping frames the point where it is now", async ({ page }) => {
    const group = async (name: string) => {
      await page.getByRole("combobox", { name: "Group by" }).click();
      await page.getByRole("option", { name }).click();
      await expect(page.getByRole("listbox")).toHaveCount(0);
    };
    await openGraph(page);
    await group("Relationships");
    await find(page, EMBEDDINGS);
    const framed = await picture(page);

    await rail(page, "Notes");
    await rail(page, "Graph");
    await find(page, EMBEDDINGS);
    for (let i = 0; i < 4; i++) await page.getByRole("button", { name: "Zoom in" }).click();
    await find(page, REVIEW);
    await group("Relationships");
    await page.keyboard.press("Escape");
    await expect(heading(page, EMBEDDINGS)).toBeVisible();
    await expect(page.getByRole("combobox", { name: "Group by" })).toHaveText("Relationships");
    // The same drawing a fresh selection gets, not the zoomed-in camera from the Overview.
    expect((await picture(page)).equals(framed)).toBe(true);
  });

  test("v0_42 clearing the selection returns to the overview, also after Back", async ({ page }) => {
    await openGraph(page);
    const overview = await picture(page);
    await find(page, EMBEDDINGS);
    await page.keyboard.press("Escape");
    expect((await picture(page)).equals(overview)).toBe(true);

    await find(page, EMBEDDINGS);
    await details(page).getByRole("button", { name: "Open", exact: true }).click();
    await page.getByRole("button", { name: "Back", exact: true }).click();
    await expect(heading(page, EMBEDDINGS)).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(details(page).getByText("Your Vault")).toBeVisible();
    expect((await picture(page)).equals(overview)).toBe(true);
  });
});

test("v0_42 Show in Graph has a Back to the Collection it was opened from", async ({ page }) => {
  await open(page);
  await rail(page, "Folders");
  await page.getByText("Research", { exact: true }).first().click();
  const row = page.locator(".content-row").filter({ hasText: EMBEDDINGS });
  await row.click();
  await page.getByRole("complementary", { name: "Inspector" }).getByRole("button", { name: "Show in Graph" }).click();
  await expect(heading(page, EMBEDDINGS)).toBeVisible();
  await page.getByRole("button", { name: "Back", exact: true }).click();
  await expect(row).toBeVisible();
  await expect(page.locator(".folder-row.selected")).toContainText("Research");

  // From the rail there is nowhere to go back to.
  await rail(page, "Graph");
  await expect(page.getByRole("button", { name: "Back", exact: true })).toHaveCount(0);
});

test("v0_42 Back to Graph is still there two screens on", async ({ page }) => {
  await openGraph(page);
  await find(page, "Field notes");
  await details(page).getByRole("button", { name: "Open", exact: true }).click();
  await page.locator(".canvas-crumbs").waitFor();
  await page.keyboard.press("Control+k");
  await page.getByPlaceholder("Search your Vault…").fill("vector");
  await page.keyboard.press("Enter");
  await expect(railButton(page, "Search")).toHaveClass(/bg-accent-subtle/);
  await page.getByRole("button", { name: "Back to Graph" }).click();
  await expect(heading(page, "Field notes")).toBeVisible();
});

test("v0_42 choosing from the panel by keyboard keeps the focus in it", async ({ page }) => {
  await openGraph(page);
  await details(page).getByRole("button", { name: /^Research/ }).focus();
  await page.keyboard.press("Enter");
  await expect(heading(page, "Research")).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(details(page).getByRole("button", { name: "Open in Folders" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(details(page).getByText("Your Vault")).toBeFocused();

  await find(page, REVIEW);
  const link = details(page).getByRole("button", { name: "Link", exact: true });
  await link.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("combobox", { name: "Object to link to" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(link).toBeFocused();
});

test("v0_42 Objects on no known Canvas can be browsed to", async ({ page }) => {
  await openGraph(page);
  await details(page).getByRole("button", { name: /^Location unavailable/ }).click();
  await details(page).getByRole("button", { name: "Screen recording: the pairing dialog" }).click();
  await expect(heading(page, "Screen recording: the pairing dialog")).toBeVisible();
  await expect(details(page).locator("dd").first()).toHaveText("Location unavailable");
});

test("v0_42 names in the panel are never cut inside a word", async ({ page }) => {
  await openGraph(page);
  const tiles = details(page).locator("[data-graph-key^='object:']:visible").filter({ has: page.locator(".line-clamp-3") });
  await expect(tiles.first()).toBeVisible();
  // At 1100px the panel is under 330px, so tiles go two across and a word has room.
  const first = await tiles.nth(0).boundingBox();
  const second = await tiles.nth(1).boundingBox();
  expect(first!.width).toBeGreaterThan(110);
  expect(second!.y).toBe(first!.y);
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

test("v0_42 linking two Objects shows on both, and unlinking takes it off both", async ({ page }) => {
  await openGraph(page);
  await find(page, REVIEW);
  await details(page).getByRole("button", { name: "Link", exact: true }).click();
  const card = page.getByRole("region", { name: "New Relationship" });
  await card.getByRole("combobox", { name: "Object to link to" }).fill("virtual table");
  await card.getByRole("option", { name: VEC0 }).click();
  await card.getByRole("combobox", { name: "Relationship type" }).click();
  await page.getByRole("option", { name: "Part of" }).click();
  await page.screenshot({ path: "../../screenshots/desktop/graph-link.png" });
  await card.getByRole("button", { name: "Link", exact: true }).click();
  await expect(card).toHaveCount(0);

  const links = details(page).getByRole("list", { name: "Relationships" });
  await links.getByRole("button", { name: `Part of ${VEC0}` }).click();
  await expect(heading(page, VEC0)).toBeVisible();
  const backlinks = details(page).getByRole("list", { name: "Backlinks" });
  await expect(backlinks.getByText(REVIEW)).toBeVisible();

  await backlinks.getByRole("button", { name: `Remove Relationship with ${REVIEW}` }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Remove" }).click();
  await expect(backlinks).toHaveCount(0);
  await find(page, REVIEW);
  await expect(details(page).getByText("Not linked to anything yet.")).toBeVisible();
});

test.describe("the drawing", () => {
  test.use({ contextOptions: { reducedMotion: "reduce" } });

  /** Somewhere on the canvas that holds a point, other than those within 60px of `avoid`. */
  const pointOnCanvas = (page: Page, avoid: { x: number; y: number }[] = []) =>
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

  test("v0_42 a click on a point selects it, and picks the target while linking", async ({ page }) => {
    await openGraph(page);
    await page.waitForTimeout(400);
    const at = await pointOnCanvas(page);
    await page.mouse.click(at.x, at.y);
    await expect(details(page).getByRole("heading", { level: 2 })).toBeVisible();

    await find(page, REVIEW);
    await details(page).getByRole("button", { name: "Link", exact: true }).click();
    const card = page.getByRole("region", { name: "New Relationship" });
    // Points that can't be a target say so and leave the picker as it was.
    const tried: { x: number; y: number }[] = [];
    for (let i = 0; i < 12 && !(await card.getByRole("button", { name: "Change" }).isVisible()); i++) {
      const next = await pointOnCanvas(page, tried);
      tried.push(next);
      await page.mouse.click(next.x, next.y);
      await page.waitForTimeout(80);
    }
    await expect(card.getByRole("button", { name: "Change" })).toBeVisible();
    await expect(heading(page, REVIEW)).toBeVisible();
  });
});

test("v0_42 an Object with nothing to open shows the Inspector, an image its preview", async ({ page }) => {
  await openGraph(page);
  await find(page, "Reviewer, Android release");
  await details(page).getByRole("button", { name: "Inspect" }).click();
  await expect(page.getByRole("complementary", { name: "Inspector" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("complementary", { name: "Inspector" })).toHaveCount(0);
  await expect(heading(page, "Reviewer, Android release")).toBeVisible();

  await find(page, "Whiteboard: the two version counters");
  await details(page).getByRole("button", { name: "Open", exact: true }).click();
  await expect(page.locator(".board-lightbox")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.locator(".board-lightbox")).toHaveCount(0);
  await expect(heading(page, "Whiteboard: the two version counters")).toBeVisible();
});

test("v0_42 a failed link stays open with the reason and is never listed", async ({ page }) => {
  await openGraph(page);
  await page.evaluate(() => {
    const w = window as unknown as { __tesseract_mock: { setCommand: (c: string, h: () => unknown) => void } };
    w.__tesseract_mock.setCommand("create_relationship", () => {
      throw new Error("disk is full");
    });
  });
  await find(page, REVIEW);
  await details(page).getByRole("button", { name: "Link", exact: true }).click();
  const card = page.getByRole("region", { name: "New Relationship" });
  await card.getByRole("combobox", { name: "Object to link to" }).fill("virtual table");
  await card.getByRole("option", { name: VEC0 }).click();
  await card.getByRole("button", { name: "Link", exact: true }).click();
  await expect(card.getByRole("alert")).toContainText("disk is full");
  await expect(details(page).getByText("Not linked to anything yet.")).toBeVisible();
});

test("v0_42 a PDF opens through Rust, and one that can't says why", async ({ page }) => {
  await openGraph(page);
  const answer = (fail: boolean) =>
    page.evaluate((fail) => {
      const w = window as unknown as {
        __opened: unknown[];
        __tesseract_mock: { setCommand: (c: string, h: (a: Record<string, unknown>) => unknown) => void };
      };
      w.__opened = [];
      w.__tesseract_mock.setCommand("open_attachment", (a) =>
        fail ? Promise.reject(new Error("its file is missing")) : void w.__opened.push(a.objectId),
      );
    }, fail);
  await answer(false);
  await find(page, PAPER);
  await details(page).getByRole("button", { name: "Open", exact: true }).click();
  await expect
    .poll(() => page.evaluate(() => (window as unknown as { __opened: unknown[] }).__opened))
    .toEqual(["obj-pdf-rag"]);
  await answer(true);
  await details(page).getByRole("button", { name: "Open", exact: true }).click();
  await expect(page.locator("[data-sonner-toast]")).toContainText("its file is missing");
  expect(await unhandledCommands(page)).toEqual([]);
});

test("v0_42 a link written in a Note's text sends you to that Note", async ({ page }) => {
  await openGraph(page);
  await find(page, EMBEDDINGS);
  await details(page).getByRole("button", { name: `Where the link to ${PAPER} comes from` }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Open source Note" }).click();
  await page.getByPlaceholder("Search notes", { exact: false }).waitFor();
});

test("v0_42 trashing the selection falls back to the place it was in", async ({ page }) => {
  await openGraph(page);
  await find(page, EMBEDDINGS);
  await page.evaluate(async () => {
    const w = window as unknown as { __TAURI_INTERNALS__: { invoke: (c: string, a: unknown) => Promise<unknown> } };
    await w.__TAURI_INTERNALS__.invoke("delete_object", { id: "obj-note-embeddings" });
  });
  await emit(page, "objects-changed", { ids: ["obj-note-embeddings"] });
  await expect(heading(page, "Inbox")).toBeVisible();
});

test("v0_42 a failed refresh keeps the graph and offers a retry", async ({ page }) => {
  await openGraph(page);
  await page.evaluate(() => {
    const w = window as unknown as { __tesseract_mock: { setCommand: (c: string, h: () => unknown) => void } };
    w.__tesseract_mock.setCommand("vault_graph", () => {
      throw new Error("locked");
    });
  });
  await emit(page, "objects-changed", { ids: ["obj-note-embeddings"] });
  await expect(page.getByText("Couldn’t refresh the graph")).toBeVisible({ timeout: 15_000 });
  await expect(details(page).getByRole("button", { name: /^Research/ })).toBeVisible();
});

test("v0_42 the auto-rotate choice is remembered", async ({ page }) => {
  await openGraph(page);
  await page.getByRole("button", { name: "Pause auto-rotate" }).click();
  await rail(page, "Notes");
  await rail(page, "Graph");
  await expect(page.getByRole("button", { name: "Start auto-rotate" })).toBeVisible();
  await page.getByRole("button", { name: "Graph settings" }).click();
  await expect(page.getByRole("switch", { name: /Auto-rotate/ })).not.toBeChecked();
});

test("v0_42 a narrow window puts the panel behind Details", async ({ page }) => {
  await page.setViewportSize({ width: 700, height: 600 });
  await open(page);
  await rail(page, "Graph");
  const toggle = page.getByRole("button", { name: "Details", exact: true });
  await expect(toggle).toBeVisible();
  await expect(details(page)).toBeHidden();
  await toggle.click();
  await expect(details(page).getByRole("button", { name: /^Research/ })).toBeVisible();
  await page.screenshot({ path: "../../screenshots/desktop/graph-narrow.png" });
  await page.keyboard.press("Escape");
  await expect(details(page)).toBeHidden();
  await expect(toggle).toBeFocused();
});
