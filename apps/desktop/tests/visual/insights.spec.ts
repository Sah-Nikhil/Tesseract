import { expect, open, rail, test, unhandledCommands, type Page } from "./fixtures";

/**
 * v0.40.4: Insights and the failure list with a lot in them.
 *
 * The fixture Vault has one suggestion of every kind and one failed job, which is the state
 * where neither screen was ever too long. This is the one that was: 53 suggestions and seven
 * failures, four of them the same. All names here are invented.
 */

const SHOTS = "../../screenshots/desktop";

type Mock = {
  setCommand: (cmd: string, handler: (args: Record<string, unknown>) => unknown) => void;
  getCommand: (cmd: string) => ((args: Record<string, unknown>) => unknown) | undefined;
};
type SeedWindow = Window & { __tesseract_mock?: Mock; __objectReads?: string[]; __failAnswers?: boolean };

interface Counts {
  duplicate: number;
  related: number;
  folders: number;
  tags: number;
}
const MANY: Counts = { duplicate: 30, related: 16, folders: 6, tags: 1 };

/** Replace the fixture's suggestions and queue before the app boots. */
async function seed(page: Page, counts: Counts, opts: { failures?: number } = {}) {
  await page.addInitScript(
    ({ counts: c, failures }) => {
      const w = window as SeedWindow;
      const now = Date.parse("2026-09-15T12:00:00Z");
      const NAMES = [
        "Shop layout ideas",
        "Layout for the shop",
        "Packing list",
        "Trip packing",
        "Paint colours",
        "Paint colours for the small back room, with the samples that dried darker than the card",
        "Choosing a paint for north-facing rooms",
        "Bread schedule",
        "Weekend bread timings",
        "Bike repair notes",
      ];
      const nameOf = (id: string) => {
        const n = Number(id.split("-").pop());
        return n < NAMES.length ? NAMES[n] : `${NAMES[n % NAMES.length]} ${Math.floor(n / NAMES.length) + 1}`;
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
      const range = (n: number) => Array.from({ length: n }, (_, i) => i);
      let insights = [
        ...range(c.duplicate).map((n) =>
          insight("duplicate", n, { objectIds: [id(), id()], similarity: 0.97 - n * 0.01, space: "text" }),
        ),
        ...range(c.related).map((n) =>
          insight("relationship_suggestion", n, {
            from: id(),
            to: id(),
            suggestedType: "relatedTo",
            similarity: 0.8 - n * 0.01,
            evidence: ["paint", "rooms"],
          }),
        ),
        ...range(c.folders).map((n) =>
          insight("collection_tag", n, {
            collectionId: `col-${n}`,
            collectionName: ["Shop", "Travel", "Kitchen", "House", "Garden", "Bikes"][n % 6],
            objectIds: range(6 - (n % 5)).map(id),
          }),
        ),
        ...range(c.tags).map((n) =>
          insight("tag_duplicate", n, {
            tagIds: ["tg-ai", "tg-research"],
            counts: { "tg-ai": 4, "tg-research": 5 },
            defaultSurvivorId: "tg-research",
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
        w.__objectReads = [];
        mock.setCommand("get_object", (a) => {
          const objectId = a.id as string;
          if (!objectId.startsWith("seed-")) return getObject(a);
          w.__objectReads!.push(objectId);
          return { ...(getObject({ id: "obj-note-vec0" }) as object), id: objectId, title: nameOf(objectId), aiTitle: null };
        });
        mock.setCommand("list_insights", () => insights);
        mock.setCommand("pending_insights_count", () => insights.length);
        const answer = (a: Record<string, unknown>) => {
          if (w.__failAnswers) throw new Error("the Vault is busy");
          insights = insights.filter((i) => i.id !== a.id);
          return null;
        };
        mock.setCommand("approve_insight", answer);
        mock.setCommand("dismiss_insight", answer);
        mock.setCommand("failed_jobs", () => FAILED);
        mock.setCommand("queue_summary", () => [
          { jobType: "embed_text", status: "done", count: 412 },
          { jobType: "title_summary", status: "done", count: 388 },
          { jobType: "transcribe", status: "done", count: 61 },
          { jobType: "caption", status: "done", count: 40 },
          { jobType: "fetch_link_preview", status: "done", count: 27 },
          { jobType: "transcribe", status: "failed", count: FAILED.filter((f) => f.jobType === "transcribe").length },
          { jobType: "extract_text", status: "failed", count: FAILED.filter((f) => f.jobType === "extract_text").length },
        ]);
      }, 0);
    },
    { counts, failures: opts.failures ?? 7 },
  );
  await open(page);
  await rail(page, "Insights");
  await page.getByRole("heading", { name: "Insights", exact: true }).waitFor();
}

const group = (page: Page, name: string) => page.getByRole("button", { name: new RegExp(`^${name} \\d+$`) });
const reviews = (page: Page) => page.getByRole("button", { name: /^Review / });
const aside = (page: Page) => page.locator("aside").filter({ hasText: "Background work" });

for (const theme of ["dark", "light"] as const) {
  test.describe(theme, () => {
    test.use({ theme });

    test(`v0_40_4 53 suggestions and 7 failures fit in the window, in ${theme}`, async ({ page }) => {
      await seed(page, MANY);
      await expect(page.getByText("53 to review", { exact: true })).toBeVisible();
      await expect(reviews(page)).toHaveCount(3);

      // The goal: every group and every reason in the 720px window with nothing scrolled.
      const inWindow = async (name: string) => {
        const box = (await group(page, name).boundingBox())!;
        expect(box.y + box.height, name).toBeLessThanOrEqual(720);
      };
      for (const name of ["Possible duplicates", "Related notes", "Tags from folders", "Duplicate tags"]) await inWindow(name);
      await expect(page.getByText("Imported folders")).toHaveCount(0);
      const panel = aside(page);
      expect(await panel.evaluate((el) => el.scrollHeight <= el.clientHeight)).toBe(true);
      await expect(panel.getByRole("button", { name: "Retry failed jobs" })).toBeVisible();

      await page.waitForTimeout(400);
      await page.screenshot({ path: `${SHOTS}/insights-many-${theme}.png` });

      await reviews(page).nth(1).click();
      await panel.getByRole("button", { name: /^The recording can't be read/ }).click();
      await page.waitForTimeout(300);
      await page.screenshot({ path: `${SHOTS}/insights-many-open-${theme}.png` });
      expect(await unhandledCommands(page)).toEqual([]);
    });
  });
}

test("v0_40_4 at 800px wide the rows and the reasons still read, and every button is in reach", async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 720 });
  await seed(page, MANY);
  await expect(reviews(page)).toHaveCount(3);
  await page.waitForTimeout(400);
  await page.screenshot({ path: `${SHOTS}/insights-many-800.png` });
  await reviews(page).nth(1).click();
  await page.waitForTimeout(300);
  await page.screenshot({ path: `${SHOTS}/insights-many-open-800.png` });
  // A long name gives way: it doesn't run under the percentage, and the buttons stay inside
  // the feed's own column.
  for (const about of await page.locator("[data-insight] [id$='-about']").all()) {
    expect(await about.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  }
  const column = (await group(page, "Related notes").boundingBox())!;
  for (const button of await page.getByRole("button", { name: /^(Review|Close) / }).all()) {
    const box = (await button.boundingBox())!;
    expect(box.x + box.width).toBeLessThanOrEqual(column.x + column.width);
  }
});

test("v0_40_4 rows open one at a time, in pages, and only rows on screen are read", async ({ page }) => {
  await seed(page, MANY);
  await expect(reviews(page)).toHaveCount(3);
  const reads = () => page.evaluate(() => new Set((window as SeedWindow).__objectReads).size);
  await expect.poll(reads).toBe(6); // three pairs, not fifty-three suggestions
  await page.getByRole("button", { name: "Show 10 more" }).click();
  await expect(reviews(page)).toHaveCount(13);
  await expect.poll(reads).toBe(26);

  await reviews(page).nth(0).click();
  await expect(page.getByRole("button", { name: "Link as duplicates" })).toHaveCount(1);
  // One was opened, so index 3 is the fifth row.
  await reviews(page).nth(3).click();
  await expect(page.getByRole("button", { name: "Link as duplicates" })).toHaveCount(1);
  await expect(page.getByRole("button", { name: /^Close/ })).toHaveCount(1);
  await page.getByRole("button", { name: /^Close/ }).click();
  await expect(page.getByRole("button", { name: "Link as duplicates" })).toHaveCount(0);

  // The other kinds keep their own words.
  await group(page, "Tags from folders").click();
  await page.getByText("6 items filed into Shop").click();
  await expect(page.getByRole("button", { name: "Add tag" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Never for these" })).toBeVisible();
});

test("v0_40_4 by keyboard: open, dismiss, and land on the next row without it opening", async ({ page }) => {
  await seed(page, { duplicate: 2, related: 1, folders: 0, tags: 0 });
  await reviews(page).first().focus();
  await page.keyboard.press("Enter");
  // The same button closes it, so the keyboard has not moved.
  await expect(page.getByRole("button", { name: /^Close/ })).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(page.getByRole("button", { name: "Dismiss" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByText("2 to review", { exact: true })).toBeVisible();
  await expect(reviews(page).first()).toBeFocused();
  await expect(page.getByRole("button", { name: "Link as duplicates" })).toHaveCount(0);

  // The last one left has nothing to open: it is simply there.
  await page.keyboard.press("Enter");
  await page.getByRole("button", { name: "Link as duplicates" }).click();
  await expect(page.getByText("1 to review", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Link", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: /^(Review|Close) / })).toHaveCount(0);
  await page.waitForTimeout(200);
  await page.screenshot({ path: `${SHOTS}/insights-one-left.png` });
});

test("v0_40_4 an answer that fails brings the card back open and says so, even the last one", async ({ page }) => {
  await seed(page, { duplicate: 1, related: 0, folders: 0, tags: 0 });
  await page.evaluate(() => {
    (window as SeedWindow).__failAnswers = true;
  });
  await page.getByRole("button", { name: "Link as duplicates" }).click();
  await expect(page.getByRole("alert")).toHaveText("Couldn't apply — try again.");
  await expect(page.getByRole("button", { name: "Link as duplicates" })).toBeVisible();
});

test("v0_40_4 opened and closed groups are remembered while the app runs", async ({ page }) => {
  await seed(page, MANY);
  await group(page, "Possible duplicates").click();
  await group(page, "Duplicate tags").click();
  await rail(page, "Timeline");
  await rail(page, "Insights");
  await expect(group(page, "Possible duplicates")).toHaveAttribute("aria-expanded", "false");
  await expect(group(page, "Duplicate tags")).toHaveAttribute("aria-expanded", "true");
});

test("v0_40_4 failures: one line per reason, opening to the Objects and the original text", async ({ page }) => {
  await seed(page, MANY);
  const panel = aside(page);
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
  const panel = aside(page);
  await expect(panel.getByText("Morning walk")).toBeVisible();
  await expect(panel.getByText("The recording can't be read")).toBeVisible();
  await expect(panel.getByText(/unrecognised audio container/)).toBeVisible();
  await page.waitForTimeout(200);
  await panel.screenshot({ path: `${SHOTS}/background-work-one-failure.png` });
});

test("v0_40_4 from an Object's Inspector, everything about that Object is open", async ({ page }) => {
  await open(page);
  await rail(page, "Insights");
  // Closed here must not mean closed there: the user asked about this Object.
  await page.getByRole("button", { name: /^Imported folders/ }).click();
  await rail(page, "Inbox");
  await page.waitForTimeout(600); // the canvas fits its content first
  await page.locator(".board-card").filter({ hasText: "Cosine similarity over raw" }).first().click({ button: "right" });
  await page.getByText("Inspector", { exact: true }).first().click();
  await page.getByRole("button", { name: "Suggestions available" }).click();
  await expect(page.getByText("2 about this item", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: /^Imported folders/ })).toHaveAttribute("aria-expanded", "true");
  await expect(page.getByRole("button", { name: /^Possible duplicates/ })).toHaveAttribute("aria-expanded", "true");
  await expect(reviews(page)).toHaveCount(2);
  // And the whole feed is as it was left.
  await rail(page, "Insights");
  await expect(page.getByRole("button", { name: /^Imported folders/ })).toHaveAttribute("aria-expanded", "false");
});
