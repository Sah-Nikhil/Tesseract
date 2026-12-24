import { emit, expect, open, rail, test, unhandledCommands, type Page } from "./fixtures";

/**
 * v0.40.4: Insights shows one suggestion at a time, and Background work only when asked for.
 *
 * Each test seeds its own suggestions and queue, so a kind can be looked at alone or with fifty
 * others. All names and texts here are invented.
 */

const SHOTS = "../../screenshots/desktop";

type Handler = (args: Record<string, unknown>) => unknown;
type Mock = { setCommand: (cmd: string, handler: Handler) => void; getCommand: (cmd: string) => Handler | undefined };
interface Answer {
  cmd: string;
  id: string;
  options?: unknown;
}
type SeedWindow = Window & { __tesseract_mock?: Mock; __answers?: Answer[]; __failAnswers?: boolean };

interface Counts {
  duplicate?: number;
  pictures?: number;
  related?: number;
  folders?: number;
  tags?: number;
  imports?: number;
}
const MANY: Counts = { duplicate: 30, related: 14, folders: 5, tags: 1, imports: 1 };

/** Replace the fixture's suggestions and queue before the app boots, and go to Insights. */
async function seed(page: Page, counts: Counts, opts: { failures?: number; waiting?: number } = {}) {
  await page.addInitScript(
    ({ counts: c, failures, waiting }) => {
      const w = window as SeedWindow;
      const now = Date.parse("2026-09-15T12:00:00Z");
      const DAY = 86_400_000;
      const TEXTS: [string, string][] = [
        ["Shop layout ideas", "The counter should face the door so people see it when they walk in. Shelves along the left wall, plants near the window."],
        ["Layout for the shop", "Counter facing the door. Shelves on the left wall. Ask about the lights above the window."],
        ["Packing list", "Charger, notebook, two pens, the blue jacket."],
        ["Trip packing", "Jacket, charger, notebook. Leave room for the books on the way back."],
        ["Paint colours for the small back room, with the samples that dried darker than the card", "The second sample is the closest. It dried darker on the north wall than on the card, so the tone above it is worth one more try before buying four litres. The skirting can stay white, and the door can wait until spring when the window can be left open. Nobody has asked for the ceiling yet, which is a relief."],
        ["Choosing a paint for north-facing rooms", ""],
        ["Bread schedule", "Mix at eight, fold at nine, shape before noon."],
        ["Weekend bread timings", "Start on Friday evening and bake on Saturday."],
      ];
      const nameOf = (n: number) => {
        const [title, text] = TEXTS[n % TEXTS.length];
        const round = Math.floor(n / TEXTS.length);
        return [round ? `${title} ${round + 1}` : title, text];
      };
      let next = 0;
      const id = () => `seed-${next++}`;
      const insight = (kind: string, n: number, payload: unknown) => ({
        id: `${kind}-${n}`,
        kind,
        payload,
        dedupeKey: `${kind}-${n}`,
        status: "pending",
        createdAt: now - n * 60_000,
      });
      const range = (n = 0) => Array.from({ length: n }, (_, i) => i);
      let insights = [
        ...range(c.pictures).map((n) =>
          insight("duplicate", 100 + n, {
            objectIds: ["obj-image-sketch", "obj-image-desk"],
            similarity: 0.99,
            space: "image",
          }),
        ),
        ...range(c.duplicate).map((n) =>
          insight("duplicate", n, { objectIds: [id(), id()], similarity: 0.97 - n * 0.01, space: "text" }),
        ),
        ...range(c.related).map((n) =>
          insight("relationship_suggestion", n, {
            from: id(),
            to: id(),
            suggestedType: "relatedTo",
            similarity: 0.8 - n * 0.01,
            evidence: ["same Collection", "shares tags: paint, rooms"],
          }),
        ),
        ...range(c.folders).map((n) =>
          insight("collection_tag", n, {
            collectionId: `col-${n}`,
            collectionName: ["Garden", "Travel", "Kitchen", "House", "Bikes"][n % 5],
            objectIds: range(6 - (n % 5)).map(id),
          }),
        ),
        ...range(c.tags).map((n) =>
          insight("tag_duplicate", n, {
            tagIds: ["tg-ai", "tg-research"],
            counts: { "tg-ai": 4, "tg-research": 1 },
            defaultSurvivorId: "tg-ai",
          }),
        ),
        ...range(c.imports).map((n) =>
          insight("import_placement", n, {
            batchId: "batch",
            collectionId: "col-shop",
            collectionName: "Shop",
            objectIds: range(3).map(id),
          }),
        ),
      ];

      const UNREADABLE =
        "unrecognised audio container: unsupported feature: core (probe): no suitable format reader found";
      const failure = (n: number, jobType: string, objectTitle: string, lastError: string) => ({
        id: `job-${n}`,
        jobType,
        objectId: `failed-${n}`,
        objectTitle,
        attempts: 5,
        lastError,
        lastFailedAt: now - n * 3_600_000,
      });
      const FAILED = [
        failure(1, "transcribe", "Morning walk", UNREADABLE),
        failure(2, "transcribe", "Shop measurements", UNREADABLE),
        failure(3, "transcribe", "Voice memo 14", UNREADABLE),
        failure(4, "transcribe", "Voice memo 15", UNREADABLE),
        failure(5, "transcribe", "Pocket recording", 'no speech found in the recording (2.9s of audio decoded; Whisper heard only "-")'),
        failure(6, "transcribe", "Bread timings", "could not read the recording: The system cannot find the file specified. (os error 2)"),
        failure(7, "extract_text", "Scanned receipt", "no extractable text in the attachment"),
      ].slice(0, failures);

      const install = window.setInterval(() => {
        const mock = w.__tesseract_mock;
        if (!mock) return;
        window.clearInterval(install);
        const getObject = mock.getCommand("get_object")!;
        mock.setCommand("get_object", (a) => {
          const objectId = a.id as string;
          if (!objectId.startsWith("seed-")) return getObject(a);
          const n = Number(objectId.slice(5));
          const [title, text] = nameOf(n);
          const memo = n % 8 === 1;
          const paragraphs = [memo ? "" : title, text].filter(Boolean);
          return {
            ...(getObject({ id: "obj-note-vec0" }) as object),
            id: objectId,
            type: memo ? "voice_memo" : "note",
            title,
            aiTitle: null,
            aiSummary: null,
            contentFormat: "tiptap",
            content: JSON.stringify({
              type: "doc",
              content: paragraphs.map((p) => ({ type: "paragraph", content: [{ type: "text", text: p }] })),
            }),
            // Every second one is newer than the one before it.
            createdAt: now - (n % 2 ? 1 : 3) * DAY,
            modifiedAt: now - DAY,
          };
        });
        mock.setCommand("list_insights", () => insights);
        mock.setCommand("pending_insights_count", () => insights.length);
        w.__answers = [];
        const answer =
          (cmd: string): Handler =>
          async (a) => {
            // As long as Rust would take: the next one is on screen by the time this fails.
            if (w.__failAnswers) {
              await new Promise((done) => setTimeout(done, 200));
              throw new Error("the Vault is busy");
            }
            w.__answers!.push({ cmd, id: a.id as string, options: a.options });
            insights = insights.filter((i) => i.id !== a.id);
            return null;
          };
        mock.setCommand("approve_insight", answer("approve"));
        mock.setCommand("dismiss_insight", answer("dismiss"));
        mock.setCommand("failed_jobs", () => FAILED);
        mock.setCommand("queue_summary", () => [
          { jobType: "embed_text", status: "done", count: 412 },
          { jobType: "title_summary", status: "done", count: 388 },
          { jobType: "transcribe", status: "done", count: 61 },
          { jobType: "caption", status: "done", count: 40 },
          { jobType: "fetch_link_preview", status: "done", count: 27 },
          { jobType: "embed_text", status: "pending", count: waiting },
          { jobType: "transcribe", status: "failed", count: FAILED.filter((f) => f.jobType === "transcribe").length },
          { jobType: "extract_text", status: "failed", count: FAILED.filter((f) => f.jobType === "extract_text").length },
        ]);
      }, 0);
    },
    { counts, failures: opts.failures ?? 7, waiting: opts.waiting ?? 0 },
  );
  await open(page);
  await rail(page, "Insights");
  await page.getByRole("heading", { name: "Insights", exact: true }).waitFor({ state: "attached" });
}

const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const current = (page: Page) => page.locator("[data-insight]").first();
const on = (page: Page, id: string) => expect(current(page)).toHaveAttribute("data-insight", id);
/** The Right key, from nowhere in particular: the way on that is there with and without the list. */
const goOn = async (page: Page) => {
  await current(page).waitFor();
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.keyboard.press("ArrowRight");
};
const answers = (page: Page) => page.evaluate(() => (window as SeedWindow).__answers!);
const work = (page: Page) => page.getByRole("complementary", { name: "Background work" });
/** The fade is over and every name has loaded. */
const settled = async (page: Page) => {
  await expect(page.getByText("…", { exact: true })).toHaveCount(0);
  await page.waitForTimeout(350);
};

/** The two cards are side by side, equally wide, inside the window, and nothing in them spills. */
async function pairFits(page: Page) {
  const cards = current(page).locator(".grid > :not([aria-hidden])");
  await expect(cards).toHaveCount(2);
  const [a, b] = [(await cards.nth(0).boundingBox())!, (await cards.nth(1).boundingBox())!];
  expect(Math.abs(a.y - b.y)).toBeLessThan(1);
  expect(Math.abs(a.width - b.width)).toBeLessThan(1.5);
  expect(b.x).toBeGreaterThan(a.x + a.width);
  const stage = (await current(page).boundingBox())!;
  expect(b.x + b.width).toBeLessThanOrEqual(stage.x + stage.width + 0.5);
  for (const c of [cards.nth(0), cards.nth(1)]) {
    expect(await c.evaluate((el) => el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight)).toBe(true);
  }
  return [a, b] as const;
}

for (const theme of ["dark", "light"] as const) {
  test.describe(theme, () => {
    test.use({ theme });

    test(`v0_40_4 fifty suggestions and seven failures: one calm pair, in ${theme}`, async ({ page }) => {
      await seed(page, MANY);
      await on(page, "duplicate-0");
      await expect(page.getByText("These two look alike")).toBeVisible();
      await expect(page.locator("[data-insight]")).toHaveCount(1);
      await expect(button(page, "7 didn't finish")).toBeVisible();
      await expect(work(page)).toHaveCount(0);
      await settled(page);
      const [a] = await pairFits(page);
      // A little above the middle of the window.
      expect(a.y + a.height / 2).toBeLessThan(360);
      expect(a.y + a.height / 2).toBeGreaterThan(220);
      await page.screenshot({ path: `${SHOTS}/insights-pair-${theme}.png` });

      await button(page, "Merge").click();
      await settled(page);
      await page.screenshot({ path: `${SHOTS}/insights-merge-${theme}.png` });
      expect(await unhandledCommands(page)).toEqual([]);
    });

    test(`v0_40_4 every other kind has its own picture, in ${theme}`, async ({ page }) => {
      await seed(page, { pictures: 1, related: 1, folders: 1, tags: 1, imports: 1 });
      for (const shot of ["pictures", "connection", "folder-tag", "twin-tags", "import"]) {
        await settled(page);
        await page.screenshot({ path: `${SHOTS}/insights-${shot}-${theme}.png` });
        await goOn(page);
      }
      await on(page, "duplicate-100");
    });
  });
}

/** Each answer, and exactly what is sent for it. */
const ANSWERS: { name: string; counts: Counts; press: (page: Page) => Promise<void>; sent: Answer }[] = [
  {
    name: "Link them",
    counts: { duplicate: 1 },
    press: (page) => button(page, "Link them").click(),
    sent: { cmd: "approve", id: "duplicate-0", options: { action: "link" } },
  },
  {
    name: "Merge keeps the newer one unless told otherwise",
    counts: { duplicate: 1 },
    press: async (page) => {
      await settled(page);
      await button(page, "Merge").click();
      await expect(page.getByText("The other object moves to Trash (15 days to restore it if this was a mistake).")).toBeVisible();
      await expect(page.getByRole("radio", { name: /^Layout for the shop.*Stays/ })).toBeChecked();
      await button(page, "Confirm merge").click();
    },
    sent: { cmd: "approve", id: "duplicate-0", options: { action: "merge", survivorId: "seed-1" } },
  },
  {
    name: "Merge keeps the card that was clicked",
    counts: { duplicate: 1 },
    press: async (page) => {
      await settled(page);
      await button(page, "Merge").click();
      await page.getByRole("radio", { name: /^Shop layout ideas/ }).click();
      await expect(page.getByRole("radio", { name: /^Layout for the shop.*To Trash/ })).not.toBeChecked();
      await button(page, "Confirm merge").click();
    },
    sent: { cmd: "approve", id: "duplicate-0", options: { action: "merge", survivorId: "seed-0" } },
  },
  {
    name: "Not the same",
    counts: { duplicate: 1 },
    press: (page) => button(page, "Not the same").click(),
    sent: { cmd: "dismiss", id: "duplicate-0" },
  },
  {
    name: "Connect them, with the type that was chosen",
    counts: { related: 1 },
    press: async (page) => {
      await expect(page.getByText("These two are in the same folder and share the tags paint and rooms")).toBeVisible();
      await page.getByRole("combobox", { name: "Relationship type" }).click();
      await page.getByRole("option", { name: "Part of" }).click();
      await button(page, "Connect them").click();
    },
    sent: { cmd: "approve", id: "relationship_suggestion-0", options: { type: "partOf" } },
  },
  {
    name: "Not connected",
    counts: { related: 1 },
    press: (page) => button(page, "Not connected").click(),
    sent: { cmd: "dismiss", id: "relationship_suggestion-0" },
  },
  {
    name: "Add tag",
    counts: { folders: 1 },
    press: async (page) => {
      await expect(page.getByText("6 things in Garden could be tagged garden")).toBeVisible();
      await expect(page.getByText("and 3 more")).toBeVisible();
      await button(page, "Add tag").click();
    },
    sent: { cmd: "approve", id: "collection_tag-0", options: {} },
  },
  {
    name: "Never for these",
    counts: { folders: 1 },
    press: (page) => button(page, "Never for these").click(),
    sent: { cmd: "dismiss", id: "collection_tag-0" },
  },
  {
    name: "Merge tags keeps the name that was picked",
    counts: { tags: 1 },
    press: async (page) => {
      await settled(page);
      const names = page.getByRole("radio");
      await expect(names.first()).toBeChecked();
      await names.nth(1).click();
      await expect(names.nth(1)).toContainText("1 use · Stays");
      await button(page, "Merge tags").click();
    },
    sent: { cmd: "approve", id: "tag_duplicate-0", options: { survivorId: "tg-research" } },
  },
  {
    name: "Keep both",
    counts: { tags: 1 },
    press: (page) => button(page, "Keep both").click(),
    sent: { cmd: "dismiss", id: "tag_duplicate-0" },
  },
  {
    name: "Keep placement",
    counts: { imports: 1 },
    press: async (page) => {
      await expect(page.getByText("3 notes imported into Shop")).toBeVisible();
      await button(page, "Keep placement (pin)").click();
    },
    sent: { cmd: "approve", id: "import_placement-0", options: {} },
  },
  {
    name: "Let Sync decide",
    counts: { imports: 1 },
    press: (page) => button(page, "Let Sync decide").click(),
    sent: { cmd: "dismiss", id: "import_placement-0" },
  },
];
for (const { name, counts, press, sent } of ANSWERS) {
  test(`v0_40_4 answer: ${name}`, async ({ page }) => {
    await seed(page, counts, { failures: 0 });
    await press(page);
    await expect(page.getByText("Nothing to suggest right now.", { exact: false })).toBeVisible();
    expect(await answers(page)).toEqual([sent]);
  });
}

test("v0_40_4 the arrows go through them without answering, and come round at either end", async ({ page }) => {
  await page.setViewportSize({ width: 860, height: 720 }); // no room for the list
  await seed(page, { duplicate: 2, related: 1 });
  await on(page, "duplicate-0");
  await button(page, "Next suggestion").click();
  await on(page, "duplicate-1");
  await page.keyboard.press("ArrowRight");
  await on(page, "relationship_suggestion-0");
  // An open list, or the field that opens it, keeps its own arrow keys.
  await page.getByRole("combobox", { name: "Relationship type" }).focus();
  await page.keyboard.press("ArrowRight");
  await on(page, "relationship_suggestion-0");
  await button(page, "Next suggestion").click();
  await on(page, "duplicate-0");
  await page.keyboard.press("ArrowLeft");
  await on(page, "relationship_suggestion-0");
  await page.keyboard.press("Alt+ArrowLeft");
  await on(page, "relationship_suggestion-0");
  expect(await answers(page)).toEqual([]);
});

test("v0_40_4 one suggestion alone has no arrows", async ({ page }) => {
  await seed(page, { duplicate: 1 });
  await on(page, "duplicate-0");
  await expect(button(page, "Next suggestion")).toHaveCount(0);
});

test("v0_40_4 choosing which one to keep: arrow keys pick, Escape cancels, nothing moves", async ({ page }) => {
  await seed(page, { duplicate: 3 });
  await settled(page);
  const [before] = await pairFits(page);
  await button(page, "Merge").focus();
  await page.keyboard.press("Enter");
  const newer = page.getByRole("radio", { name: /^Layout for the shop/ });
  await expect(newer).toBeFocused();
  const [during] = await pairFits(page);
  expect(Math.abs(during.y - before.y)).toBeLessThan(1);
  await page.keyboard.press("ArrowLeft");
  await expect(page.getByRole("radio", { name: /^Shop layout ideas/ })).toBeFocused();
  await expect(page.getByRole("radio", { name: /^Shop layout ideas/ })).toBeChecked();
  await on(page, "duplicate-0");
  await page.keyboard.press("Escape");
  await expect(button(page, "Merge")).toBeFocused();
  await expect(page.getByRole("radio")).toHaveCount(0);
  expect(await answers(page)).toEqual([]);
});

test("v0_40_4 after an answer the next one is there, and a second Enter does not answer it", async ({ page }) => {
  await seed(page, { duplicate: 3 });
  await button(page, "Not the same").focus();
  await page.keyboard.press("Enter");
  await on(page, "duplicate-1");
  await expect(page.locator("[data-insight=duplicate-1]")).toBeFocused();
  await page.keyboard.press("Enter");
  await page.waitForTimeout(300);
  await on(page, "duplicate-1");
  expect(await answers(page)).toHaveLength(1);
  // Tab goes on from there, into the pair.
  await page.keyboard.press("Tab");
  await expect(page.locator("[data-insight=duplicate-1] button").first()).toBeFocused();
  // The last in the list gives way to the first.
  await goOn(page);
  await on(page, "duplicate-2");
  await button(page, "Link them").click();
  await on(page, "duplicate-1");
});

test("v0_40_4 a double click or a held Enter answers one suggestion, not the next as well", async ({ page }) => {
  await seed(page, { duplicate: 4 });
  await settled(page);
  await button(page, "Link them").dblclick();
  await on(page, "duplicate-1");
  await page.waitForTimeout(300);
  expect(await answers(page)).toHaveLength(1);

  await button(page, "Link them").focus();
  await page.keyboard.down("Enter");
  await on(page, "duplicate-2");
  await page.keyboard.down("Enter"); // the same key, still held: a repeat
  await page.keyboard.down("Enter");
  await page.keyboard.up("Enter");
  await page.waitForTimeout(300);
  await on(page, "duplicate-2");
  expect(await answers(page)).toHaveLength(2);
});

test("v0_40_4 an answer that fails brings that pair back and says so, even the last one", async ({ page }) => {
  await seed(page, { duplicate: 2 });
  await page.evaluate(() => {
    (window as SeedWindow).__failAnswers = true;
  });
  await goOn(page);
  await on(page, "duplicate-1");
  await button(page, "Link them").click();
  await expect(page.getByRole("alert")).toHaveText("Couldn't apply — try again.");
  await on(page, "duplicate-1");
  // It belongs to that pair only.
  await goOn(page);
  await on(page, "duplicate-0");
  await expect(page.getByRole("alert")).toHaveCount(0);

  await page.evaluate(() => {
    (window as SeedWindow).__failAnswers = false;
  });
  await button(page, "Link them").click();
  await on(page, "duplicate-1");
  await page.evaluate(() => {
    (window as SeedWindow).__failAnswers = true;
  });
  await button(page, "Not the same").click();
  await expect(page.getByRole("alert")).toHaveText("Couldn't apply — try again.");
  await on(page, "duplicate-1");
  await settled(page);
  await page.screenshot({ path: `${SHOTS}/insights-failed-answer.png` });
});

test("v0_40_4 the next one fades in, and simply appears for someone who asked for no motion", async ({ page }) => {
  await seed(page, { duplicate: 2 });
  const animation = () => current(page).evaluate((el) => getComputedStyle(el).animationName);
  expect(await animation()).toBe("enter");
  await page.emulateMedia({ reducedMotion: "reduce" });
  expect(await animation()).toBe("none");
});

test("v0_40_4 a title opens the Inspector, and the panels take turns", async ({ page }) => {
  await seed(page, { duplicate: 1 });
  await button(page, "7 didn't finish").click();
  await expect(work(page)).toBeVisible();
  await button(page, "Shop layout ideas").click();
  await expect(page.getByRole("complementary", { name: "Inspector" })).toBeVisible();
  await expect(work(page)).toHaveCount(0);
  await button(page, "7 didn't finish").click();
  await expect(work(page)).toBeVisible();
  await expect(page.getByRole("complementary", { name: "Inspector" })).toHaveCount(0);
});

for (const [width, height] of [
  [800, 500],
  [668, 720], // the rail and a 600px pane
] as const) {
  test(`v0_40_4 at ${width}x${height} the cards shrink, and every answer is in reach`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await seed(page, { pictures: 1, duplicate: 3, related: 1, folders: 1, tags: 1, imports: 1 });
    for (const [n, id] of ["duplicate-100", "duplicate-0", "duplicate-1", "duplicate-2", "relationship_suggestion-0"].entries()) {
      await on(page, id);
      await settled(page);
      await pairFits(page);
      const last = (await button(page, "Next suggestion").boundingBox())!;
      expect(last.y + last.height).toBeLessThanOrEqual(height);
      if (n === 3) await page.screenshot({ path: `${SHOTS}/insights-pair-${width}.png` });
      await button(page, "Next suggestion").click();
    }
    // The kinds with one card.
    for (const shot of ["folder-tag", "twin-tags", "import"]) {
      await settled(page);
      const last = (await button(page, "Next suggestion").boundingBox())!;
      expect(last.y + last.height).toBeLessThanOrEqual(height);
      await page.screenshot({ path: `${SHOTS}/insights-${shot}-${width}.png` });
      await button(page, "Next suggestion").click();
    }
    // The panel lies over the pair here; it doesn't squeeze it.
    await button(page, "7 didn't finish").click();
    await page.waitForTimeout(300);
    await page.screenshot({ path: `${SHOTS}/insights-work-${width}.png` });
    await page.keyboard.press("Escape");
    await expect(work(page)).toHaveCount(0);
  });
}

test("v0_40_4 at 800x500 with the Inspector open the pair still fits", async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 500 });
  await seed(page, { related: 1, duplicate: 1 });
  await button(page, "Shop layout ideas").click();
  await expect(page.getByRole("complementary", { name: "Inspector" })).toBeVisible();
  await settled(page);
  await pairFits(page);
  await page.screenshot({ path: `${SHOTS}/insights-inspector-800.png` });
  await button(page, "Next suggestion").click();
  await settled(page);
  await pairFits(page);
});

test("v0_40_4 Background work opens when asked, takes the keyboard, and gives it back", async ({ page }) => {
  await seed(page, { duplicate: 1 });
  await expect(work(page)).toHaveCount(0);
  await button(page, "7 didn't finish").click();
  await expect(button(page, "Close Background work")).toBeFocused();
  await page.waitForTimeout(300);
  await page.screenshot({ path: `${SHOTS}/insights-work-open.png` });
  await page.keyboard.press("Escape");
  await expect(work(page)).toHaveCount(0);
  await expect(button(page, "7 didn't finish")).toBeFocused();
  await page.keyboard.press("Enter");
  await button(page, "Close Background work").click();
  await expect(work(page)).toHaveCount(0);
  // Left open, it is closed again on the way back.
  await button(page, "7 didn't finish").click();
  await rail(page, "Timeline");
  await rail(page, "Insights");
  await expect(button(page, "7 didn't finish")).toBeVisible();
  await expect(work(page)).toHaveCount(0);
});

test("v0_40_4 the corner names failures before waiting work, and nothing when there is neither", async ({ page }) => {
  await seed(page, { duplicate: 1 }, { failures: 1, waiting: 3 });
  await expect(button(page, "1 didn't finish")).toBeVisible();
  await expect(page.getByText("3 in progress")).toHaveCount(0);
});
test("v0_40_4 the corner says what is in progress when nothing failed", async ({ page }) => {
  await seed(page, { duplicate: 1 }, { failures: 0, waiting: 3 });
  await button(page, "3 in progress").click();
  await expect(work(page).getByText("Waiting")).toBeVisible();
});
test("v0_40_4 the corner is empty when everything is done", async ({ page }) => {
  await seed(page, { duplicate: 1 }, { failures: 0 });
  await on(page, "duplicate-0");
  await page.waitForTimeout(300);
  await expect(page.getByTitle("Background work")).toHaveCount(0);
});

test("v0_40_4 an empty feed: broken, then waiting, then really nothing", async ({ page }) => {
  await seed(page, {}, { failures: 7, waiting: 3 });
  await expect(page.getByText("Nothing to suggest, but 7 background jobs didn't finish, so part of this Vault was never read.")).toBeVisible();
  // Scanning again can't help here.
  await expect(button(page, "Look again")).toHaveCount(0);
  await page.waitForTimeout(300);
  await page.screenshot({ path: `${SHOTS}/insights-empty-failed.png` });
  await button(page, "See why").click();
  await expect(work(page)).toBeVisible();
});
test("v0_40_4 an empty feed with work waiting says so", async ({ page }) => {
  await seed(page, {}, { failures: 0, waiting: 1 });
  await expect(page.getByText("Nothing to suggest yet: 1 item is still being processed.")).toBeVisible();
  await expect(button(page, "Look again")).toHaveCount(0);
});
test("v0_40_4 an empty feed with nothing to do offers to look again", async ({ page }) => {
  await seed(page, {}, { failures: 0 });
  await expect(page.getByText("Nothing to suggest right now. Everything in this Vault has been read.")).toBeVisible();
  await page.waitForTimeout(300);
  await page.screenshot({ path: `${SHOTS}/insights-empty.png` });
  await button(page, "Look again").click();
  await expect(page.getByText("No new suggestions.")).toBeVisible();
});

test("v0_40_4 suggestions that didn't load are not called empty", async ({ page }) => {
  await page.addInitScript(() => {
    const install = window.setInterval(() => {
      const mock = (window as SeedWindow).__tesseract_mock;
      if (!mock) return;
      window.clearInterval(install);
      mock.setCommand("list_insights", () => {
        throw new Error("the Vault is busy");
      });
    }, 0);
  });
  await open(page);
  await rail(page, "Insights");
  await expect(page.getByText("Loading…")).toBeVisible();
  await expect(page.getByText(/^Couldn't load your suggestions/)).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText(/^Nothing to suggest/)).toHaveCount(0);
});

test("v0_40_4 failures: one line per reason, opening to the Objects and the original text", async ({ page }) => {
  await seed(page, MANY);
  await page.getByTitle("Background work").click();
  const panel = work(page);
  const unreadable = panel.getByRole("button", { name: /^The recording can't be read/ });
  await expect(unreadable).toHaveAttribute("aria-expanded", "false");
  await expect(unreadable).toContainText("4");
  for (const reason of ["No speech in the recording", "The file is missing", "No text found in the file"]) {
    await expect(panel.getByRole("button", { name: reason })).toBeVisible();
  }
  await expect(panel.getByText("Morning walk")).toHaveCount(0);

  await unreadable.focus();
  await page.keyboard.press("Enter");
  await expect(panel.getByText("Morning walk")).toBeVisible();
  await expect(panel.getByText("Voice memo 15")).toBeVisible();
  // Four identical texts are printed once.
  await expect(panel.getByText(/unrecognised audio container/)).toHaveCount(1);

  // Five finished job types are one line until asked for.
  const completed = panel.getByRole("button", { name: /^Completed/ });
  await expect(completed).toContainText("928");
  await expect(panel.getByText("Link previews")).toHaveCount(0);
  await completed.click();
  await expect(panel.getByText("Link previews")).toBeVisible();
});

test("v0_40_4 a single failure is shown in full, with nothing to open", async ({ page }) => {
  await seed(page, MANY, { failures: 1 });
  await page.getByTitle("Background work").click();
  const panel = work(page);
  await expect(panel.getByText("Morning walk")).toBeVisible();
  await expect(panel.getByText("The recording can't be read")).toBeVisible();
  await expect(panel.getByText(/unrecognised audio container/)).toBeVisible();
  await page.waitForTimeout(200);
  await panel.screenshot({ path: `${SHOTS}/background-work-one-failure.png` });
});

test("v0_40_4 from an Object's Inspector, only what is about that Object", async ({ page }) => {
  await open(page);
  await rail(page, "Inbox");
  await page.waitForTimeout(600); // the canvas fits its content first
  await page.locator(".board-card").filter({ hasText: "Cosine similarity over raw" }).first().click({ button: "right" });
  await page.getByText("Inspector", { exact: true }).first().click();
  await page.getByRole("button", { name: "Suggestions available" }).click();
  // Two of the fixture's five: a pair, and the folder it was imported into.
  await on(page, "ins-duplicate");
  await goOn(page);
  await on(page, "ins-import-placement");
  await goOn(page);
  await on(page, "ins-duplicate");
  await button(page, "Not the same").click();
  await button(page, "Let Sync decide").click();
  await expect(page.getByText(/^Nothing/)).toBeVisible();
  // The rest is still there for the whole feed.
  await rail(page, "Insights");
  await on(page, "ins-relationship");
});

test("v0_40_4 the Inbox's failed pill opens Insights with Background work already open", async ({ page }) => {
  await open(page);
  await page.locator(".board-pill-dock").getByText(/failed/).click();
  await expect(page.getByRole("heading", { name: "Background work" })).toBeVisible();
});

test("v0_40_4 the list names everything, shows the start of every kind, and picks what is on the right", async ({ page }) => {
  await seed(page, MANY);
  await settled(page);
  const list = page.getByRole("navigation", { name: "Suggestions" });
  for (const kind of ["Look-alikes", "Connections", "Tags", "Imports"]) {
    await expect(list.getByRole("heading", { name: kind })).toBeInViewport();
  }
  await expect(list.locator("[data-row]")).toHaveCount(4 + 4 + 4 + 1);
  await expect(button(page, "Next suggestion")).toHaveCount(0);

  await list.locator("[data-row=collection_tag-1]").click();
  await on(page, "collection_tag-1");
  await expect(list.locator("[aria-current=true]")).toHaveAttribute("data-row", "collection_tag-1");
  await page.keyboard.press("ArrowUp");
  await on(page, "collection_tag-0");
  await expect(list.locator("[data-row=collection_tag-0]")).toBeFocused();

  await list.getByRole("region", { name: "Look-alikes" }).getByRole("button", { name: "Show more" }).click();
  await expect(list.getByRole("region", { name: "Look-alikes" }).locator("[data-row]")).toHaveCount(30);
  expect(await answers(page)).toEqual([]);

  // Answering takes the row away and goes on to the next.
  await list.locator("[data-row=duplicate-2]").click();
  await button(page, "Not the same").click();
  await on(page, "duplicate-3");
  await expect(list.locator("[data-row=duplicate-2]")).toHaveCount(0);
});

test("v0_40_4 the list steps aside for one suggestion, and in a narrow window", async ({ page }) => {
  await seed(page, { duplicate: 2 });
  const list = page.getByRole("navigation", { name: "Suggestions" });
  await expect(list).toBeVisible();
  await page.setViewportSize({ width: 860, height: 720 });
  await expect(list).toHaveCount(0);
  await expect(button(page, "Next suggestion")).toBeVisible();
  await page.setViewportSize({ width: 1100, height: 720 });
  await expect(list).toBeVisible();
  await button(page, "Link them").click();
  await on(page, "duplicate-1");
  await expect(list).toHaveCount(0);
});

test("v0_40_4 leaving a merge half chosen forgets it, and the keys still go on", async ({ page }) => {
  await seed(page, { duplicate: 3 });
  await on(page, "duplicate-0");
  const top = async () => (await page.getByText("These two look alike").boundingBox())!.y;
  const before = await top();
  await button(page, "Merge").click();
  await page.locator("[data-row=duplicate-1]").click();
  await page.locator("[data-row=duplicate-0]").click();
  await expect(button(page, "Merge")).toBeVisible();
  expect(Math.abs((await top()) - before)).toBeLessThan(1);
  await page.keyboard.press("ArrowRight");
  await on(page, "duplicate-1");
  // The keyboard is on the name that is shown, not on the one that was clicked.
  await expect(page.locator("[data-row=duplicate-1]")).toBeFocused();
});

test("v0_40_4 the failure toast opens Background work every time, also when it was closed here", async ({ page }) => {
  await seed(page, { duplicate: 2 }, { failures: 7 });
  for (let i = 0; i < 2; i++) {
    await emit(page, "tesseract://jobs-failed", { count: 1, notified: false });
    await page.locator("[data-sonner-toast]").getByRole("button", { name: "Open" }).last().click();
    await expect(work(page)).toBeVisible();
    await button(page, "Close Background work").click();
    await expect(work(page)).toHaveCount(0);
    await expect(page.locator("[data-sonner-toast]")).toHaveCount(0);
  }
});

test("v0_40_4 an answer that fails late does not take away the pair being read", async ({ page }) => {
  await seed(page, { duplicate: 3 });
  await on(page, "duplicate-0");
  await page.evaluate(() => {
    const m = (window as SeedWindow).__tesseract_mock!;
    m.setCommand("approve_insight", () => new Promise((_, no) => setTimeout(() => no(new Error("late")), 900)));
  });
  await button(page, "Link them").click();
  await on(page, "duplicate-1");
  await page.locator("[data-row=duplicate-2]").click();
  const toast = page.locator("[data-sonner-toast]").filter({ hasText: "An answer couldn't be applied." });
  await expect(toast).toBeVisible();
  await on(page, "duplicate-2");
  await toast.getByRole("button", { name: "Show" }).click();
  await on(page, "duplicate-0");
  await expect(page.getByRole("alert")).toHaveText("Couldn't apply — try again.");
});

test("v0_40_4 'Review now' on the Sync warning goes to the import, with the failures closed", async ({ page }) => {
  await seed(page, { duplicate: 3 }, { failures: 7 });
  await on(page, "duplicate-0");
  await rail(page, "Inbox");
  await page.evaluate(() => {
    const m = (window as SeedWindow).__tesseract_mock!;
    // The import came in after Insights was looked at, so the list it kept is without it.
    const list = m.getCommand("list_insights")!;
    m.setCommand("list_insights", async (a) => {
      await new Promise((done) => setTimeout(done, 150));
      const payload = { batchId: "b", collectionId: "col-shop", collectionName: "Shop", objectIds: ["seed-0"] };
      const late = { id: "import_placement-0", kind: "import_placement", payload, dedupeKey: "late", status: "pending", createdAt: 1 };
      return [...((await list(a)) as unknown[]), late];
    });
    // Rust rejects with a plain string.
    // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors
    m.setCommand("run_sync", () => Promise.reject("UNREVIEWED_IMPORTS:1"));
  });
  await page.getByRole("button", { name: "Sync", exact: true }).click();
  await page.getByRole("button", { name: "Review now" }).click();
  await on(page, "import_placement-0");
  await expect(work(page)).toHaveCount(0);
});
