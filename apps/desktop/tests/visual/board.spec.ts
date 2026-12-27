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

/**
 * v0.30: the Background work pill with nothing broken — the state a healthy Vault is
 * in most of the time, and the only one of the pill's four that no other shot covers.
 * `board-inbox.png` has both counts (the fixture carries a failed caption), and
 * `board-empty.png` has the idle case where it renders nothing at all (D7).
 */
test("the Inbox with work in flight and nothing failed", async ({ page }) => {
  await page.addInitScript(() => {
    const install = window.setInterval(() => {
      const mock = (window as unknown as {
        __tesseract_mock?: { setCommand: (c: string, h: () => unknown) => void };
      }).__tesseract_mock;
      if (!mock) return;
      window.clearInterval(install);
      mock.setCommand("failed_jobs", () => []);
      mock.setCommand("queue_summary", () => [
        { jobType: "embed_text", status: "running", count: 1 },
        { jobType: "embed_text", status: "pending", count: 4 },
      ]);
    }, 0);
  });
  await open(page);
  await settled(page);
  await expect(page).toHaveScreenshot("board-work-in-flight.png");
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

test("v0_34 a box's name stays above other boxes and below cards", async ({ page }) => {
  await open(page);
  await settled(page);

  const hits = await page.evaluate(() => {
    const [box, other] = document.querySelectorAll<HTMLElement>(".board-box");
    const label = box.querySelector<HTMLElement>(".box-label")!;
    const left = parseFloat(box.style.left);
    const top = parseFloat(box.style.top);

    // A second box dragged across the first one's name, with its own name well clear.
    Object.assign(other.style, {
      left: `${left - 200}px`,
      top: `${top - 100}px`,
      width: "600px",
      height: "400px",
    });
    const r = label.getBoundingClientRect();
    const hit = () => document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    const overBox = label.contains(hit());

    // A card dragged over that name still covers it.
    const card = document.querySelector<HTMLElement>(".board-card")!;
    Object.assign(card.style, { left: `${left}px`, top: `${top}px` });
    const overCard = card.contains(hit());

    return { overBox, overCard };
  });

  expect(hits).toEqual({ overBox: true, overCard: true });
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

  /**
   * v0.30: this asserts before it photographs, and that is the point.
   *
   * `board-inbox-light.png` was a picture of the **dark** UI from the day it was
   * added until 2026-09-22, and nothing caught it: the baselines are gitignored, so
   * `toHaveScreenshot` writes rather than compares and a wrong-theme shot is a pass
   * forever. The cause was that the `theme` fixture writes `tesseract-theme`, which
   * is only the no-flash *mirror*, while `App.tsx` re-applies `config.json` the
   * moment `get_settings` resolves — so the mocked config's `theme: "dark"` won a
   * frame after boot. `mock/tauri.ts` now seeds its settings from the same key.
   *
   * The lesson generalises past this file: **in a suite whose baselines are
   * gitignored, anything that must be true needs an assertion, not a screenshot.**
   * A screenshot here is a thing to look at; only an `expect` can fail.
   */
  test("the Inbox in light", async ({ page }) => {
    await open(page);
    await settled(page);

    // The class the whole palette hangs off (`lib/theme.ts` toggles it on <html>).
    await expect(page.locator("html")).not.toHaveClass(/\bdark\b/);

    // And the resolved token, because the class is necessary and not sufficient —
    // a stylesheet that hardcoded a colour would still pass the check above.
    // `--background` is oklch(0.9821 0 0) light / oklch(0.1776 0 0) dark, so
    // lightness alone separates them with no parsing of the serialised form.
    const bgLightness = await page.evaluate(() => {
      const raw = getComputedStyle(document.documentElement)
        .getPropertyValue("--background")
        .trim();
      const m = /oklch\(\s*([0-9.]+)/.exec(raw);
      return m ? Number(m[1]) : NaN;
    });
    expect(bgLightness).toBeGreaterThan(0.5);

    // And what the rail is actually painted, which is the one thing the two checks
    // above still cannot see: they read a token, this reads the pixel value the
    // browser resolved for the element. `bg-background` on a nav that ended up dark
    // would mean a stylesheet was winning over the token, which is exactly the class
    // of bug `docs/records/KNOWN_ISSUES.md` warns about for the hand-rolled CSS files.
    // Deliberately a comparison and not a parse: Chromium serialises a computed
    // colour from an oklch token in a form that is not `rgb(...)`, so the first
    // version of this check matched nothing and asserted on an empty array. Equality
    // against `body` needs no parser and states the real invariant — the rail is
    // painted `--background`, the same as the page behind it.
    const [railBg, bodyBg] = await page.evaluate(() => {
      const nav = document.querySelector("nav");
      return [
        nav ? getComputedStyle(nav).backgroundColor : "NO NAV",
        getComputedStyle(document.body).backgroundColor,
      ];
    });
    expect(railBg).toBe(bodyBg);

    await expect(page).toHaveScreenshot("board-inbox-light.png");
  });

  /**
   * v0.30's own surfaces in light, because they are where this phase put new colour:
   * `--warn` on the failed zone and the pill's border, `--primary` on the badge, and
   * `--card` on a panel that now sits against `--background` rather than inside a
   * Settings page. A token that reads badly on a light ground would have shipped
   * unseen — before today nothing in this suite rendered light at all.
   */
  test("Insights and its Background work panel in light", async ({ page }) => {
    await open(page);
    await rail(page, "Insights");
    await page.getByTitle("Background work").click();
    await page.getByRole("heading", { name: "Background work" }).waitFor();
    await page.waitForTimeout(400);
    await expect(page).toHaveScreenshot("insights-light.png");
  });
});

/**
 * v0.40: Rust packs boxes with `nominal_card_h` (`commands/canvas.rs`) and cannot see the
 * CSS, so a bigger font or line height that makes a full card taller than that constant
 * clips the last row of a box with every Rust test still green. This fills each card's
 * text to its clamp and measures it. The numbers are Rust's; change both together.
 */
test("v0_40 a full Inbox card fits the height Rust reserves for it", async ({ page }) => {
  await open(page);
  await settled(page);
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
    return {
      note: note.offsetHeight,
      bookmark: bookmark.offsetHeight,
      canvas: canvas.offsetHeight,
      plain: plain.offsetHeight,
    };
  });
  expect(heights.note).toBeLessThanOrEqual(137);
  expect(heights.bookmark).toBeLessThanOrEqual(285);
  expect(heights.canvas).toBeLessThanOrEqual(250);
  expect(heights.plain).toBeLessThanOrEqual(84);
  // And the text did reach its clamp, or the limits above prove nothing.
  expect(heights.note).toBeGreaterThan(125);
  expect(heights.bookmark).toBeGreaterThan(270);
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

test("macOS port the lock keeps cards and boxes in place, and a drag moves the view instead", async ({ page }) => {
  await open(page);
  await settled(page);
  const lock = page.getByRole("button", { name: "Lock cards and boxes in place" });
  // Where the first card, or box, is on the canvas itself, whatever the view.
  const place = (selector: string) =>
    page.locator(selector).first().evaluate((el: HTMLElement) => `${el.style.left} ${el.style.top}`);
  const drag = async (selector: string) => {
    const b = (await page.locator(selector).first().boundingBox())!;
    const from = selector === ".board-box" ? { x: b.x + b.width - 6, y: b.y + 60 } : { x: b.x + 20, y: b.y + 12 };
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(from.x + 40, from.y + 30, { steps: 4 });
    await page.mouse.up();
    return { was: b, now: (await page.locator(selector).first().boundingBox())! };
  };

  await lock.click();
  await expect(lock).toHaveAttribute("aria-pressed", "true");
  for (const thing of [".board-card", ".board-box"]) {
    const before = await place(thing);
    const { was, now } = await drag(thing);
    expect(await place(thing)).toBe(before);
    expect(now.x - was.x).toBeCloseTo(40, 0);
  }

  // Still locked after the app opens again.
  await page.reload();
  await settled(page);
  await expect(lock).toHaveAttribute("aria-pressed", "true");

  await lock.click();
  for (const thing of [".board-card", ".board-box"]) {
    const before = await place(thing);
    await drag(thing);
    expect(await place(thing)).not.toBe(before);
  }
});

test("macOS port a double-click on a box zooms into it, and one on the empty canvas zooms back out", async ({ page }) => {
  await open(page);
  await settled(page);
  const board = (await page.locator(".board").boundingBox())!;
  const box = page.locator(".board-box").filter({ hasText: "Research" });
  const rest = () => page.waitForTimeout(500);
  const seen = async () => (await box.boundingBox())!;
  const everything = async () => {
    for (const el of await page.locator(".board-box, .board-card").all()) {
      const r = (await el.boundingBox())!;
      if (r.x < board.x || r.y < board.y || r.x + r.width > board.x + board.width || r.y + r.height > board.y + board.height) return false;
    }
    return true;
  };
  const edge = async () => {
    const b = await seen();
    return { x: b.x + b.width - 8, y: b.y + 40 };
  };

  const before = await seen();
  let at = await edge();
  await page.mouse.dblclick(at.x, at.y);
  await rest();
  const close = await seen();
  expect(close.width).toBeGreaterThan(before.width * 1.2);
  expect(close.x + close.width / 2).toBeCloseTo(board.x + board.width / 2, 0);
  expect(await everything()).toBe(false);

  // Any spot with nothing on it: a double-click on a card there would open the card.
  const empty = await page.evaluate(() => {
    const r = document.querySelector(".board")!.getBoundingClientRect();
    for (let y = r.top + 90; y < r.bottom - 60; y += 6)
      for (let x = r.left + 6; x < r.right; x += 6)
        if (document.elementFromPoint(x, y)?.classList.contains("board")) return { x, y };
    return null;
  });
  await page.mouse.dblclick(empty!.x, empty!.y);
  await rest();
  expect(await everything()).toBe(true);

  // Twice on the same box is in and out again, also while the canvas is locked.
  await page.getByRole("button", { name: "Lock cards and boxes in place" }).click();
  for (const out of [false, true]) {
    at = await edge();
    await page.mouse.dblclick(at.x, at.y);
    await rest();
    expect(await everything()).toBe(out);
  }

  // The toolbar floats over the canvas but isn't it.
  at = await edge();
  await page.mouse.dblclick(at.x, at.y);
  await rest();
  await page.locator(".board-toolbar").dblclick({ position: { x: 5, y: 5 } });
  await rest();
  expect(await everything()).toBe(false);
});

test("macOS port zooming out leaves the names of the boxes, and zooming in brings the notes back", async ({ page }) => {
  await open(page);
  await settled(page);
  // Two boxes inside Research, which nothing in the made-up Vault has.
  await page.evaluate(async () => {
    const box = [...document.querySelectorAll<HTMLElement>(".board-box")].find((b) => b.textContent?.includes("Research"))!;
    const [x, y, w, h] = [box.style.left, box.style.top, box.style.width, box.style.height].map(parseFloat);
    const { invoke } = (window as unknown as { __TAURI_INTERNALS__: { invoke: (c: string, a: object) => Promise<unknown> } }).__TAURI_INTERNALS__;
    for (const [i, name] of ["Retrieval", "Vector maths"].entries())
      await invoke("create_collection", { name, x: x + 24 + (i * (w - 24)) / 2, y: y + 64, w: (w - 72) / 2, h: h - 88 });
  });
  await rail(page, "Notes");
  await rail(page, "Inbox");
  await settled(page);
  const inner = page.locator(".board-box").filter({ hasText: "Vector maths" });
  const board = (await page.locator(".board").boundingBox())!;
  const detail = () => page.locator(".board-world").getAttribute("data-detail");
  const name = page.locator(".box-name").filter({ hasText: "Research" });
  const filed = page.locator(".board-card.boxed").first();
  const loose = page.locator(".board-card:not(.boxed)").first();
  const zoom = async (to: string, deltaY: number) => {
    await page.mouse.move(board.x + board.width / 2, board.y + board.height / 2);
    await page.keyboard.down("Control");
    for (let i = 0; i < 60 && (await detail()) !== to; i++) {
      await page.mouse.wheel(0, deltaY);
      await page.waitForTimeout(20);
    }
    await page.keyboard.up("Control");
    expect(await detail()).toBe(to);
    await page.waitForTimeout(250);
  };
  const seen = (l: typeof filed) => l.evaluate((el) => getComputedStyle(el).opacity);
  const textHeight = () => name.evaluate((el) => parseFloat(getComputedStyle(el).fontSize) * (el.getBoundingClientRect().width / (el as HTMLElement).offsetWidth));

  await zoom("titles", 20);
  expect(await seen(filed)).toBe("1");
  // Three lines at most: on a tall card the title once went on below its "…".
  const titles = await page.locator(".board-card .card-body").evaluateAll((els) => els.map((el) => parseFloat(getComputedStyle(el, "::after").height)));
  expect(titles.length).toBeGreaterThan(0);
  expect(Math.max(...titles)).toBeLessThanOrEqual(3 * 22 + 16);
  await expect(page).toHaveScreenshot("board-zoom-titles.png");
  await zoom("inner", 20);
  expect(await seen(inner)).toBe("1");
  await expect(page).toHaveScreenshot("board-zoom-inner.png");
  await zoom("boxes", 20);
  expect(await seen(filed)).toBe("0");
  expect(await seen(inner)).toBe("0");
  expect(await seen(loose)).toBe("1");
  // The name stays large enough to read, and inside its box.
  expect(await textHeight()).toBeGreaterThan(9);
  const box = (await page.locator(".board-box").filter({ hasText: "Research" }).boundingBox())!;
  const text = (await name.boundingBox())!;
  expect(text.x).toBeGreaterThanOrEqual(box.x);
  expect(text.x + text.width).toBeLessThanOrEqual(box.x + box.width);
  expect(text.y).toBeGreaterThanOrEqual(box.y - 1);
  expect(text.y + text.height).toBeLessThanOrEqual(box.y + box.height + 1);
  await expect(page).toHaveScreenshot("board-zoom-boxes.png");

  // A double-click where a hidden card lies reaches the box, and the notes come back.
  await page.mouse.dblclick(box.x + box.width / 2, box.y + box.height / 2);
  await page.waitForTimeout(500);
  expect(["titles", "full"]).toContain(await detail());
  expect(await seen(filed)).toBe("1");
});
