import { beforeBoot, emit, expect, fail, hold, inspect, open, openBoard, pass, rail, sent, settled, shot, test, withMock, type Page } from "./fixtures";

/**
 * Insights shows one suggestion at a time, and Background work only when asked for. Each test seeds its
 * own suggestions and queue. What an answer does to the Vault is `cargo test insights`.
 */

interface Counts {
  duplicate?: number;
  pictures?: number;
  related?: number;
  folders?: number;
  tags?: number;
  imports?: number;
}
const MANY: Counts = { duplicate: 30, related: 14, folders: 5, tags: 1, imports: 1 };
const ONE_OF_EACH: Counts = { duplicate: 1, related: 1, folders: 1, tags: 1, imports: 1 };

/** Replace the fixture's suggestions and queue before the app starts, and go to Insights. */
async function seed(page: Page, counts: Counts, { failures = 7, waiting = 0 } = {}) {
  await beforeBoot(
    page,
    (mock, { c, failures, waiting }) => {
      const now = Date.parse("2026-09-15T12:00:00Z");
      const DAY = 86_400_000;
      const TEXTS = [
        ["Shop layout ideas", "The counter should face the door so people see it when they walk in. Shelves along the left wall, plants near the window."],
        ["Layout for the shop", "Counter facing the door. Shelves on the left wall. Ask about the lights above the window."],
        ["Packing list", "Charger, notebook, two pens, the blue jacket."],
        ["Trip packing", "Jacket, charger, notebook. Leave room for the books on the way back."],
        ["Paint colours for the small back room, with the samples that dried darker than the card", "The second sample is the closest. It dried darker on the north wall than on the card, so the tone above it is worth one more try before buying four litres. The skirting can stay white, and the door can wait until spring when the window can be left open. Nobody has asked for the ceiling yet, which is a relief."],
        ["Choosing a paint for north-facing rooms", ""],
        ["Bread schedule", "Mix at eight, fold at nine, shape before noon."],
        ["Weekend bread timings", "Start on Friday evening and bake on Saturday."],
      ];
      let next = 0;
      const id = () => `seed-${next++}`;
      const range = (n = 0) => Array.from({ length: n }, (_, i) => i);
      const some = (n: number | undefined, kind: string, payload: (n: number) => object, from = 0) =>
        range(n).map((i) => {
          const key = `${kind}-${from + i}`;
          return { id: key, kind, payload: payload(i), dedupeKey: key, status: "pending", createdAt: now - i * 60_000 };
        });
      let insights = [
        ...some(c.pictures, "duplicate", () => ({ objectIds: ["obj-image-sketch", "obj-image-desk"], similarity: 0.99, space: "image" }), 100),
        ...some(c.duplicate, "duplicate", (n) => ({ objectIds: [id(), id()], similarity: 0.97 - n * 0.01, space: "text" })),
        ...some(c.related, "relationship_suggestion", (n) => ({
          from: id(),
          to: id(),
          suggestedType: "relatedTo",
          similarity: 0.8 - n * 0.01,
          evidence: ["same Collection", "shares tags: paint, rooms"],
        })),
        ...some(c.folders, "collection_tag", (n) => ({
          collectionId: `col-${n}`,
          collectionName: ["Garden", "Travel", "Kitchen", "House", "Bikes"][n % 5],
          objectIds: range(6 - (n % 5)).map(id),
        })),
        ...some(c.tags, "tag_duplicate", () => ({ tagIds: ["tg-ai", "tg-research"], counts: { "tg-ai": 4, "tg-research": 1 }, defaultSurvivorId: "tg-ai" })),
        ...some(c.imports, "import_placement", () => ({ batchId: "batch", collectionId: "col-shop", collectionName: "Shop", objectIds: range(3).map(id) })),
      ];
      mock.setCommand("list_insights", () => insights);
      mock.setCommand("pending_insights_count", () => insights.length);
      for (const command of ["approve_insight", "dismiss_insight"])
        mock.setCommand(command, (a) => {
          insights = insights.filter((i) => i.id !== a.id);
          return null;
        });
      const getObject = mock.getCommand("get_object")!;
      mock.setCommand("get_object", (a) => {
        const n = Number(/^seed-(\d+)$/.exec(a.id as string)?.[1] ?? NaN);
        if (Number.isNaN(n)) return getObject(a);
        const [name, text] = TEXTS[n % TEXTS.length];
        const round = Math.floor(n / TEXTS.length);
        const title = round ? `${name} ${round + 1}` : name;
        const memo = n % 8 === 1;
        return {
          ...(getObject({ id: "obj-note-vec0" }) as object),
          id: a.id,
          type: memo ? "voice_memo" : "note",
          title,
          content: JSON.stringify({
            type: "doc",
            content: [memo ? "" : title, text].filter(Boolean).map((t) => ({ type: "paragraph", content: [{ type: "text", text: t }] })),
          }),
          createdAt: now - (n % 2 ? 1 : 3) * DAY, // every second one is newer than the one before it
          modifiedAt: now - DAY,
        };
      });

      const UNREADABLE = "unrecognised audio container: unsupported feature: core (probe): no suitable format reader found";
      const failed = [
        ["transcribe", "Morning walk", UNREADABLE],
        ["transcribe", "Shop measurements", UNREADABLE],
        ["transcribe", "Voice memo 14", UNREADABLE],
        ["transcribe", "Voice memo 15", UNREADABLE],
        ["transcribe", "Pocket recording", 'no speech found in the recording (2.9s of audio decoded; Whisper heard only "-")'],
        ["transcribe", "Bread timings", "could not read the recording: The system cannot find the file specified. (os error 2)"],
        ["extract_text", "Scanned receipt", "no extractable text in the attachment"],
      ]
        .slice(0, failures)
        .map(([jobType, objectTitle, lastError], n) => ({ id: `job-${n}`, jobType, objectId: `failed-${n}`, objectTitle, attempts: 5, lastError, lastFailedAt: now - n * 3_600_000 }));
      mock.setCommand("failed_jobs", () => failed);
      const finished = { embed_text: 412, title_summary: 388, transcribe: 61, caption: 40, fetch_link_preview: 27 };
      mock.setCommand("queue_summary", () => [
        ...Object.entries(finished).map(([jobType, count]) => ({ jobType, status: "done", count })),
        { jobType: "embed_text", status: "pending", count: waiting },
        ...["transcribe", "extract_text"].map((jobType) => ({ jobType, status: "failed", count: failed.filter((f) => f.jobType === jobType).length })),
      ]);
    },
    { c: counts, failures, waiting },
  );
  await open(page);
  await rail(page, "Insights");
  await expect(page.getByRole("heading", { name: "Insights", exact: true })).toBeAttached();
}

const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const current = (page: Page) => page.locator("[data-insight]").first();
const on = (page: Page, id: string) => expect(current(page)).toHaveAttribute("data-insight", id);
const row = (page: Page, id: string) => page.locator(`[data-row=${id}]`);
const list = (page: Page) => page.getByRole("navigation", { name: "Suggestions" });
const work = (page: Page) => page.getByRole("complementary", { name: "Background work" });
const inspector = (page: Page) => page.getByRole("complementary", { name: "Inspector" });
const radio = (page: Page, name: RegExp) => page.getByRole("radio", { name });
/** What was answered so far, oldest first. */
const answers = (page: Page) =>
  withMock(page, (mock) => mock.sent.filter((s) => /^(approve|dismiss)_insight$/.test(s.cmd)).map((s) => [s.cmd.split("_")[0], s.args.id, s.args.options]));
/** Every name has loaded, and the next one has faded in. */
const shown = async (page: Page) => {
  await expect(page.getByText("…", { exact: true })).toHaveCount(0);
  await settled(current(page));
};
/** The Right key with the focus nowhere in particular: the way on that is there with and without the list. */
const goOn = async (page: Page) => {
  await expect(current(page)).toBeVisible();
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.keyboard.press("ArrowRight");
};

/** The two cards are side by side, equally wide, inside the window, and nothing in them spills. */
async function pairFits(page: Page) {
  const cards = current(page).locator(".grid > :not([aria-hidden])");
  await expect(cards).toHaveCount(2);
  const [a, b, stage] = [(await cards.nth(0).boundingBox())!, (await cards.nth(1).boundingBox())!, (await current(page).boundingBox())!];
  expect(Math.abs(a.y - b.y)).toBeLessThan(1);
  expect(Math.abs(a.width - b.width)).toBeLessThan(1.5);
  expect(b.x).toBeGreaterThan(a.x + a.width);
  expect(b.x + b.width).toBeLessThanOrEqual(stage.x + stage.width + 0.5);
  expect(await cards.evaluateAll((els) => els.every((el) => el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight))).toBe(true);
  return a;
}

// --- Answering ------------------------------------------------------------------------------------

test("each kind has its answers, and sends exactly what was chosen", async ({ page }) => {
  await seed(page, { ...ONE_OF_EACH, duplicate: 4, related: 2, folders: 2, tags: 2, imports: 2 }, { failures: 0 });
  /** Answer the one on screen, and check what was sent for it. */
  const answer = async (id: string, press: () => Promise<unknown>, sent: [string, unknown?]) => {
    await row(page, id).click().catch(() => undefined); // the last one has no list
    await on(page, id);
    await shown(page);
    await press();
    await expect.poll(async () => (await answers(page)).at(-1)).toEqual([sent[0], id, sent[1]]);
    await expect(page.locator(`[data-insight=${id}]`)).toHaveCount(0);
  };
  const says = (text: string) => expect(page.getByText(text)).toBeVisible();

  await answer("duplicate-0", () => button(page, "Link them").click(), ["approve", { action: "link" }]);
  await answer("duplicate-3", () => button(page, "Not the same").click(), ["dismiss"]);
  await test.step("Merge keeps the newer one unless told otherwise, and says where the other goes", async () => {
    await answer(
      "duplicate-1",
      async () => {
        await button(page, "Merge").click();
        await says("The other object moves to Trash (15 days to restore it if this was a mistake).");
        await expect(radio(page, /Stays/)).toBeChecked();
        await expect(radio(page, /^Trip packing.*Stays/)).toBeChecked(); // the newer
        await button(page, "Confirm merge").click();
      },
      ["approve", { action: "merge", survivorId: "seed-3" }],
    );
    await answer(
      "duplicate-2",
      async () => {
        await button(page, "Merge").click();
        await radio(page, /^Paint colours/).click();
        await expect(radio(page, /^Choosing a paint.*To Trash/)).not.toBeChecked();
        await button(page, "Confirm merge").click();
      },
      ["approve", { action: "merge", survivorId: "seed-4" }],
    );
  });
  await answer(
    "relationship_suggestion-0",
    async () => {
      await says("These two are in the same folder and share the tags paint and rooms");
      await page.getByRole("combobox", { name: "Relationship type" }).click();
      await page.getByRole("option", { name: "Part of" }).click();
      await button(page, "Connect them").click();
    },
    ["approve", { type: "partOf" }],
  );
  await answer("relationship_suggestion-1", () => button(page, "Not connected").click(), ["dismiss"]);
  await answer(
    "collection_tag-0",
    async () => {
      await says("6 things in Garden could be tagged garden");
      await says("and 3 more");
      await button(page, "Add tag").click();
    },
    ["approve", {}],
  );
  await answer("collection_tag-1", () => button(page, "Never for these").click(), ["dismiss"]);
  await answer(
    "tag_duplicate-0",
    async () => {
      const names = page.getByRole("radio");
      await expect(names.first()).toBeChecked();
      await names.nth(1).click();
      await expect(names.nth(1)).toContainText("1 use · Stays");
      await button(page, "Merge tags").click();
    },
    ["approve", { survivorId: "tg-research" }],
  );
  await answer("tag_duplicate-1", () => button(page, "Keep both").click(), ["dismiss"]);
  await answer(
    "import_placement-0",
    async () => {
      await says("3 notes imported into Shop");
      await button(page, "Keep placement (pin)").click();
    },
    ["approve", {}],
  );
  await on(page, "import_placement-1"); // alone now: no list, and no arrows either
  await expect(button(page, "Next suggestion")).toHaveCount(0);
  await button(page, "Let Sync decide").click();
  await expect.poll(async () => (await answers(page)).at(-1)).toEqual(["dismiss", "import_placement-1", undefined]);
  await expect(page.getByText("Nothing to suggest right now.")).toBeVisible();
});

test("one press answers one suggestion: not a second Enter, a double click or a held key", async ({ page }) => {
  await seed(page, { duplicate: 5 });
  await button(page, "Not the same").press("Enter");
  await on(page, "duplicate-1");
  await expect(page.locator("[data-insight=duplicate-1]")).toBeFocused();
  await page.keyboard.press("Enter");
  await pass(page, 500);
  await on(page, "duplicate-1");
  await page.keyboard.press("Tab"); // goes on from there, into the pair
  await expect(page.locator("[data-insight=duplicate-1] button").first()).toBeFocused();
  expect(await answers(page)).toHaveLength(1);

  await shown(page);
  await button(page, "Link them").dblclick();
  await on(page, "duplicate-2");
  await pass(page, 500);
  expect(await answers(page)).toHaveLength(2);

  await button(page, "Link them").focus();
  await page.keyboard.down("Enter");
  await on(page, "duplicate-3");
  await page.keyboard.down("Enter"); // the same key, still held: a repeat
  await page.keyboard.up("Enter");
  await pass(page, 500);
  await on(page, "duplicate-3");
  expect(await answers(page)).toHaveLength(3);
  await goOn(page); // the last gives way to the first
  await on(page, "duplicate-4");
  await button(page, "Link them").click();
  await on(page, "duplicate-3");
});

test("an answer that fails brings that pair back and says so, and doesn't take away the one being read", async ({ page }) => {
  await seed(page, { duplicate: 3 });
  const busy = await fail(page, "approve_insight", "the Vault is busy");
  await goOn(page);
  await on(page, "duplicate-1");
  await button(page, "Link them").click();
  await expect(page.getByRole("alert")).toHaveText("Couldn't apply — try again.");
  await on(page, "duplicate-1");
  await goOn(page); // it belongs to that pair only
  await on(page, "duplicate-2");
  await expect(page.getByRole("alert")).toHaveCount(0);

  const answer = await hold(page, "approve_insight");
  await button(page, "Link them").click();
  await answer.reached();
  await on(page, "duplicate-0");
  await row(page, "duplicate-1").click(); // reading another by the time it fails
  await answer.release();
  const toast = page.locator("[data-sonner-toast]").filter({ hasText: "An answer couldn't be applied." });
  await expect(toast).toBeVisible();
  await on(page, "duplicate-1");
  await toast.getByRole("button", { name: "Show" }).click();
  await on(page, "duplicate-2");
  await expect(page.getByRole("alert")).toHaveText("Couldn't apply — try again.");

  await busy.heal();
  await button(page, "Link them").click();
  await button(page, "Link them").click();
  await on(page, "duplicate-1"); // the last one: nothing else to go to
  await fail(page, "dismiss_insight", "the Vault is busy");
  await button(page, "Not the same").click();
  await expect(page.getByRole("alert")).toHaveText("Couldn't apply — try again.");
  await on(page, "duplicate-1");
});

test("choosing which one to keep: arrow keys pick, Escape cancels, nothing moves, and leaving forgets it", async ({ page }) => {
  await seed(page, { duplicate: 3 });
  await shown(page);
  const before = await pairFits(page);
  const still = async () => expect(Math.abs((await pairFits(page)).y - before.y)).toBeLessThan(1);
  await button(page, "Merge").press("Enter");
  await expect(radio(page, /^Layout for the shop/)).toBeFocused();
  await still();
  await page.keyboard.press("ArrowLeft");
  await expect(radio(page, /^Shop layout ideas/)).toBeFocused();
  await expect(radio(page, /^Shop layout ideas/)).toBeChecked();
  await on(page, "duplicate-0");
  await page.keyboard.press("Escape");
  await expect(button(page, "Merge")).toBeFocused();
  await expect(page.getByRole("radio")).toHaveCount(0);

  await button(page, "Merge").click();
  await row(page, "duplicate-1").click();
  await row(page, "duplicate-0").click();
  await expect(button(page, "Merge")).toBeVisible();
  await shown(page);
  await still();
  await page.keyboard.press("ArrowRight");
  await on(page, "duplicate-1");
  await expect(row(page, "duplicate-1")).toBeFocused(); // on the name that is shown, not the one that was clicked
  expect(await answers(page)).toEqual([]);
});

// --- Going through them -----------------------------------------------------------------------------

test("fifty suggestions are one calm pair beside a list that starts every kind and picks what is shown", async ({ page }) => {
  await seed(page, MANY);
  await on(page, "duplicate-0");
  await expect(page.locator("[data-insight]")).toHaveCount(1);
  await expect(button(page, "7 didn't finish")).toBeVisible();
  await expect(work(page)).toHaveCount(0);
  await shown(page);
  const card = await pairFits(page);
  const middle = card.y + card.height / 2; // a little above the middle of the window
  expect(middle).toBeGreaterThan(220);
  expect(middle).toBeLessThan(360);
  await shot(page, "insights-pair");

  for (const kind of ["Look-alikes", "Connections", "Tags", "Imports"]) await expect(list(page).getByRole("heading", { name: kind })).toBeInViewport();
  await expect(list(page).locator("[data-row]")).toHaveCount(4 + 4 + 4 + 1);
  await expect(button(page, "Next suggestion")).toHaveCount(0);
  await row(page, "collection_tag-1").click();
  await on(page, "collection_tag-1");
  await expect(list(page).locator("[aria-current=true]")).toHaveAttribute("data-row", "collection_tag-1");
  await page.keyboard.press("ArrowUp");
  await on(page, "collection_tag-0");
  await expect(row(page, "collection_tag-0")).toBeFocused();
  const alike = list(page).getByRole("region", { name: "Look-alikes" });
  await alike.getByRole("button", { name: "Show more" }).click();
  await expect(alike.locator("[data-row]")).toHaveCount(30);
  expect(await answers(page)).toEqual([]);

  await row(page, "duplicate-2").click(); // answering takes the row away and goes on to the next
  await button(page, "Not the same").click();
  await on(page, "duplicate-3");
  await expect(row(page, "duplicate-2")).toHaveCount(0);
});

test("without room for the list the arrows go through them, and come round at either end", async ({ page }) => {
  await seed(page, { duplicate: 2, related: 1 });
  await expect(list(page)).toBeVisible();
  await page.setViewportSize({ width: 860, height: 720 });
  await expect(list(page)).toHaveCount(0);
  const next = button(page, "Next suggestion");
  await on(page, "duplicate-0");
  await next.click();
  await on(page, "duplicate-1");
  await page.keyboard.press("ArrowRight");
  await on(page, "relationship_suggestion-0");
  // A list, or the field that opens it, keeps its own arrow keys.
  await page.getByRole("combobox", { name: "Relationship type" }).press("ArrowRight");
  await on(page, "relationship_suggestion-0");
  await next.click();
  await on(page, "duplicate-0");
  await page.keyboard.press("ArrowLeft");
  await on(page, "relationship_suggestion-0");
  await page.keyboard.press("Alt+ArrowLeft");
  await on(page, "relationship_suggestion-0");
  expect(await answers(page)).toEqual([]);

  // The next one fades in, and simply appears for someone who asked for no motion.
  await expect(current(page)).toHaveCSS("animation-name", "enter");
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect(current(page)).toHaveCSS("animation-name", "none");
});

test("in the smallest windows the cards shrink and every answer is in reach, with the Inspector open too", async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 500 });
  await seed(page, { ...ONE_OF_EACH, pictures: 1, duplicate: 3 });
  const pairs = ["duplicate-100", "duplicate-0", "duplicate-1", "duplicate-2", "relationship_suggestion-0"];
  const next = button(page, "Next suggestion");
  for (const [width, height] of [[800, 500], [668, 720]]) {
    await page.setViewportSize({ width, height }); // the second is the rail and a 600px pane
    for (const id of [...pairs, "collection_tag-0", "tag_duplicate-0", "import_placement-0"]) {
      await on(page, id);
      await shown(page);
      if (pairs.includes(id)) await pairFits(page);
      const last = (await next.boundingBox())!;
      expect(last.y + last.height).toBeLessThanOrEqual(height);
      await next.click();
    }
    await button(page, "7 didn't finish").click(); // over the pair, which it doesn't squeeze
    await pairFits(page);
    await page.keyboard.press("Escape");
    await expect(work(page)).toHaveCount(0);
  }
  await page.setViewportSize({ width: 800, height: 500 });
  await next.click();
  await button(page, "Shop layout ideas").click();
  await settled(inspector(page));
  await shown(page);
  await pairFits(page);
});

// --- Background work ----------------------------------------------------------------------------------

test("Background work opens when asked, takes the keyboard and gives it back, and takes turns with the Inspector", async ({ page }) => {
  await seed(page, { duplicate: 2 });
  const opener = button(page, "7 didn't finish");
  await expect(work(page)).toHaveCount(0);
  await opener.click();
  await expect(button(page, "Close Background work")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(work(page)).toHaveCount(0);
  await expect(opener).toBeFocused();
  await page.keyboard.press("Enter");
  await button(page, "Close Background work").click();
  await expect(work(page)).toHaveCount(0);

  await opener.click();
  await button(page, "Shop layout ideas").click();
  await expect(inspector(page)).toBeVisible();
  await expect(work(page)).toHaveCount(0);
  await opener.click();
  await expect(work(page)).toBeVisible();
  await expect(inspector(page)).toHaveCount(0);
  await rail(page, "Timeline"); // left open, it is closed again on the way back
  await rail(page, "Insights");
  await expect(opener).toBeVisible();
  await expect(work(page)).toHaveCount(0);

  // The failure notice opens it every time, also right after it was closed here.
  for (let i = 0; i < 2; i++) {
    await emit(page, "tesseract://jobs-failed", { count: 1, notified: false });
    await page.locator("[data-sonner-toast]").getByRole("button", { name: "Open" }).last().click();
    await expect(work(page)).toBeVisible();
    await button(page, "Close Background work").click();
    await expect(work(page)).toHaveCount(0);
    await expect(page.locator("[data-sonner-toast]")).toHaveCount(0);
  }
});

test("failures are one line per reason, opening to the Objects and the original text; a single one is shown in full", async ({ page }) => {
  await seed(page, MANY);
  await page.getByTitle("Background work").click();
  const panel = work(page);
  const unreadable = panel.getByRole("button", { name: /^The recording can't be read/ });
  await expect(unreadable).toHaveAttribute("aria-expanded", "false");
  await expect(unreadable).toContainText("4");
  for (const reason of ["No speech in the recording", "The file is missing", "No text found in the file"])
    await expect(panel.getByRole("button", { name: reason })).toBeVisible();
  await expect(panel.getByText("Morning walk")).toHaveCount(0);
  await unreadable.press("Enter");
  await expect(panel.getByText("Morning walk")).toBeVisible();
  await expect(panel.getByText("Voice memo 15")).toBeVisible();
  await expect(panel.getByText(/unrecognised audio container/)).toHaveCount(1); // four identical texts, once
  const completed = panel.getByRole("button", { name: /^Completed/ });
  await expect(completed).toContainText("928");
  await expect(panel.getByText("Link previews")).toHaveCount(0);
  await completed.click();
  await expect(panel.getByText("Link previews")).toBeVisible();

  await withMock(page, (mock) => {
    const failed = mock.getCommand("failed_jobs")!;
    mock.setCommand("failed_jobs", (a) => (failed(a) as unknown[]).slice(0, 1));
  });
  await rail(page, "Inbox");
  // The Inbox's pill leads to Insights with the panel open already.
  await page.locator(".board-pill-dock").getByText(/failed/).click();
  await expect(panel.getByText("Morning walk")).toBeVisible();
  await expect(panel.getByText("The recording can't be read")).toBeVisible();
  await expect(panel.getByText(/unrecognised audio container/)).toBeVisible();
});

test("the corner and an empty feed name failures first, then waiting work, and then nothing", async ({ page }) => {
  await seed(page, {}, { failures: 7, waiting: 3 });
  const corner = page.getByTitle("Background work");
  const again = button(page, "Look again");
  const queue = async (failures: number, waiting: number) => {
    await withMock(
      page,
      (mock, [failures, waiting]) => {
        const [failed, queue] = [mock.getCommand("failed_jobs")!, mock.getCommand("queue_summary")!];
        mock.setCommand("failed_jobs", (a) => (failed(a) as unknown[]).slice(0, failures));
        mock.setCommand("queue_summary", (a) =>
          (queue(a) as { status: string; count: number }[]).map((q) => (q.status === "pending" ? { ...q, count: waiting } : q.status === "failed" ? { ...q, count: 0 } : q)),
        );
      },
      [failures, waiting] as const,
    );
    await rail(page, "Inbox");
    await rail(page, "Insights");
  };
  await expect(page.getByText("Nothing to suggest, but 7 background jobs didn't finish, so part of this Vault was never read.")).toBeVisible();
  await expect(corner).toHaveText("7 didn't finish");
  await expect(again).toHaveCount(0); // looking again can't help here
  await button(page, "See why").click();
  await expect(work(page)).toBeVisible();

  await queue(0, 1);
  await expect(page.getByText("Nothing to suggest yet: 1 item is still being processed.")).toBeVisible();
  await expect(again).toHaveCount(0);
  await corner.click();
  await expect(work(page).getByText("Waiting")).toBeVisible();

  await queue(0, 0);
  await expect(page.getByText("Nothing to suggest right now. Everything in this Vault has been read.")).toBeVisible();
  await expect(corner).toHaveCount(0);
  await again.click();
  await expect(page.getByText("No new suggestions.")).toBeVisible();
});

test("suggestions that didn't load are not called empty", async ({ page }) => {
  await open(page);
  await fail(page, "list_insights", "the Vault is busy");
  await rail(page, "Insights");
  await expect(page.getByText("Loading…")).toBeVisible();
  await pass(page, 10_000); // the query's own retries
  await expect(page.getByText(/^Couldn't load your suggestions/)).toBeVisible();
  await expect(page.getByText(/^Nothing to suggest/)).toHaveCount(0);
});

// --- Arriving from elsewhere ----------------------------------------------------------------------------

test("from an Object's Inspector, only what is about that Object", async ({ page }) => {
  await openBoard(page);
  await (await inspect(page, "Cosine similarity over raw")).getByRole("button", { name: "Suggestions available" }).click();
  // Two of the fixture's five: a pair, and the folder it was imported into.
  for (const id of ["ins-duplicate", "ins-import-placement", "ins-duplicate"]) {
    await on(page, id);
    await goOn(page);
  }
  await goOn(page);
  await button(page, "Not the same").click();
  await button(page, "Let Sync decide").click();
  await expect(page.getByText(/^Nothing/)).toBeVisible();
  await rail(page, "Insights"); // the rest is still there for the whole feed
  await on(page, "ins-relationship");
});

test("Review now on the Sync warning goes to the import, also one the list hasn't heard of", async ({ page }) => {
  await seed(page, { duplicate: 3 });
  await on(page, "duplicate-0");
  await rail(page, "Inbox");
  await withMock(page, (mock) => {
    const list = mock.getCommand("list_insights")!;
    const payload = { batchId: "b", collectionId: "col-shop", collectionName: "Shop", objectIds: ["seed-0"] };
    mock.setCommand("list_insights", (a) => [
      ...(list(a) as unknown[]),
      { id: "import_placement-0", kind: "import_placement", payload, dedupeKey: "late", status: "pending", createdAt: 1 },
    ]);
  });
  await fail(page, "run_sync", "UNREVIEWED_IMPORTS:1");
  const list = await hold(page, "list_insights");
  await page.getByRole("button", { name: "Sync", exact: true }).click();
  await page.getByRole("button", { name: "Review now" }).click();
  await list.reached();
  await list.release();
  await on(page, "import_placement-0");
  await expect(work(page)).toHaveCount(0);
  expect(await sent(page, "approve_insight")).toEqual([]);
});
