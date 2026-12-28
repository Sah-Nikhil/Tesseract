import { emit, expect, open, test, unhandledCommands, type Page } from "./fixtures";

/**
 * v0.49: checking a whole group of notes at once. The fixture (`tesseract-mock-groups`) has three: seven
 * loose notes, two loose notes that may belong in Research, and Writing, a box nobody has checked, with
 * two notes in it and one beside it. Two more notes wait for a box of their own, as in v0.48.
 */

type Row = { id: string; primaryCollectionId: string | null };
type Box = { id: string; name: string };
type Mock = {
  __tesseract_mock: {
    getCommand: (c: string) => (a: object) => unknown;
    setCommand: (c: string, h: (a: object) => unknown) => void;
  };
  __sent: object[];
};

/** As Rust gives them: the one that fits least first. */
const PLOT = ["choir", "shed", "rota", "water", "soil", "seeds", "beans"].map((n) => `obj-plot-${n}`);

const card = (page: Page, id: string) => page.locator(`.board-card[data-card-id="${id}"]`);
const panel = (page: Page) => page.getByRole("complementary", { name: "Notes to check" });
const single = (page: Page) => page.getByRole("region", { name: "Where it could go" });
const pill = (page: Page) => page.locator(".board-pill-dock .board-pill").filter({ hasText: /group|to file/ });
const name = (page: Page) => panel(page).getByRole("textbox", { name: /^Box name/ });
const rows = (page: Page) => panel(page).getByRole("listitem");
const yes = (page: Page) => panel(page).getByRole("button", { name: /^Yes, one box/ });
const button = (page: Page, said: string) => panel(page).getByRole("button", { name: said, exact: true });
const putInResearch = (page: Page) => button(page, "Put in Research 2");
const undoButton = (page: Page) => page.getByRole("button", { name: "Undo" }).first();

const all = <T,>(page: Page, command: string, args: object = {}) =>
  page.evaluate(([c, a]) => (window as unknown as Mock).__tesseract_mock.getCommand(c)(a), [command, args] as const) as Promise<T>;
const homeOf = async (page: Page, id: string) =>
  (await all<Row[]>(page, "list_canvas_objects", { canvasId: "cnv-inbox" })).find((o) => o.id === id)?.primaryCollectionId;
const boxNamed = async (page: Page, said: string) => (await all<Box[]>(page, "list_collections")).find((c) => c.name === said);
/** What the screen sent with `command`. */
async function listen(page: Page, command: string) {
  await page.evaluate((c) => {
    const w = window as unknown as Mock;
    const real = w.__tesseract_mock.getCommand(c);
    w.__sent = [];
    w.__tesseract_mock.setCommand(c, (a) => {
      w.__sent.push(a);
      return real(a);
    });
  }, command);
  return () => page.evaluate(() => (window as unknown as Mock).__sent);
}

async function board(page: Page) {
  await page.addInitScript(() => window.localStorage.setItem("tesseract-mock-groups", "1"));
  await open(page);
  await card(page, "obj-plot-beans").waitFor();
  await page.waitForTimeout(600);
}
async function enterSendsNothing(page: Page, sent: () => Promise<object[]>, n: number) {
  await page.keyboard.press("Enter");
  await page.waitForTimeout(250);
  expect(await sent()).toHaveLength(n);
}
/** The first group's card, opened at the pill. */
async function firstCard(page: Page) {
  await board(page);
  await pill(page).click();
  await expect(rows(page)).toHaveCount(7);
  await page.waitForTimeout(400);
}

test("v0_49 the pill counts both, and goes through the groups and then the notes", async ({ page }) => {
  await board(page);
  await expect(pill(page)).toHaveText("3 groups, 2 to file");
  await pill(page).click();
  await expect(name(page)).toHaveValue("Allotment");
  await expect(panel(page)).toContainText("3 groups left");
  await page.waitForTimeout(400);
  await expect(page).toHaveScreenshot("group-card.png");
  await yes(page).click();
  await expect(name(page)).toHaveValue("Search quality");
  await expect(pill(page)).toHaveText("2 groups, 2 to file");
  await button(page, "Yes, a new box").click();
  await expect(name(page)).toHaveValue("Writing");
  await expect(panel(page)).toContainText("1 group left");
  await yes(page).click();
  await expect(single(page)).toContainText("2 left");
  await expect(pill(page)).toHaveText("2 to file");
  await page.keyboard.press("1");
  await expect(single(page)).toContainText("1 left");
  await page.keyboard.press("1");
  await expect(single(page)).toHaveCount(0);
  await expect(pill(page)).toHaveCount(0);
  expect(await homeOf(page, "obj-ship-check")).toBe("col-writing");
  expect(await homeOf(page, "obj-task-release")).toBe("col-shipping");
  expect(await unhandledCommands(page)).toEqual([]);
});

test("v0_49 one note unticked, the others become a box, and Undo puts all of it back", async ({ page }) => {
  await firstCard(page);
  const before = await all<Row[]>(page, "list_canvas_objects", { canvasId: "cnv-inbox" });
  const sent = await listen(page, "answer_group");
  await expect(card(page, "obj-plot-choir")).toHaveClass(/\blit\b/);
  await panel(page).getByRole("checkbox", { name: "Choir, spring concert" }).uncheck();
  await expect(card(page, "obj-plot-choir")).not.toHaveClass(/\blit\b/);
  await expect(card(page, "obj-plot-beans")).toHaveClass(/\blit\b/);
  await expect(rows(page).first()).toContainText("Stays loose");
  await expect(yes(page)).toHaveText("Yes, one box 6");
  await yes(page).click();
  await expect(page.getByText("Filed 6 notes in Allotment")).toBeVisible();
  const box = (await boxNamed(page, "Allotment"))!;
  expect(await sent()).toEqual([{ boxId: null, noteIds: PLOT.slice(1), left: ["obj-plot-choir"], into: null, name: "Allotment" }]);
  expect(await homeOf(page, "obj-plot-beans")).toBe(box.id);
  expect(await homeOf(page, "obj-plot-choir")).toBeNull();
  // The next card is open already, and its answer isn't the one taken back.
  await expect(name(page)).toHaveValue("Search quality");
  await undoButton(page).click();
  await expect(pill(page)).toHaveText("3 groups, 2 to file");
  expect(await boxNamed(page, "Allotment")).toBeUndefined();
  expect(await all<Row[]>(page, "list_canvas_objects", { canvasId: "cnv-inbox" })).toEqual(before);
  await expect(name(page)).toHaveValue("Search quality");
});

test("v0_49 the notes stay in the order they came in, the doubtful ones in view at the top", async ({ page }) => {
  await firstCard(page);
  await expect(panel(page)).toContainText("The ones that may not fit are at the top.");
  const order = () => rows(page).evaluateAll((all) => all.map((li) => (li as HTMLElement).dataset.noteId));
  expect(await order()).toEqual(PLOT);
  await expect(rows(page).first()).toBeInViewport({ ratio: 1 });
  // Ticks and a note that leaves change nothing about it.
  await panel(page).getByRole("checkbox").nth(2).uncheck();
  await all(page, "delete_object", { id: "obj-plot-shed" });
  await emit(page, "objects-changed", { ids: ["obj-plot-shed"] });
  await expect(rows(page)).toHaveCount(6);
  expect(await order()).toEqual(PLOT.filter((id) => id !== "obj-plot-shed"));
});

test("v0_49 the box it may belong in is a button of its own, any other is in the list", async ({ page }) => {
  await firstCard(page);
  await expect(panel(page).getByRole("button", { name: /^Put in/ })).toHaveCount(0);
  const sent = await listen(page, "answer_group");
  await panel(page).getByRole("combobox", { name: "Put in" }).click();
  await page.getByRole("option", { name: "Shipping" }).click();
  await expect(page.getByText("Filed 7 notes in Shipping")).toBeVisible();
  await expect(name(page)).toHaveValue("Search quality");
  await panel(page).getByRole("combobox", { name: "Another box" }).click();
  await expect(page.getByRole("option")).toHaveText(["Shipping", "Writing"]);
  await page.keyboard.press("Escape");
  await expect(panel(page)).toBeVisible();
  await putInResearch(page).click();
  await expect(page.getByText("Filed 2 notes in Research")).toBeVisible();
  expect(await sent()).toEqual([
    { boxId: null, noteIds: PLOT, left: [], into: "col-shipping", name: null },
    { boxId: null, noteIds: ["obj-read-chunks", "obj-read-rerank"], left: [], into: "col-research", name: null },
  ]);
  // Two answers, taken back one after the other from the keyboard.
  await expect(name(page)).toHaveValue("Writing");
  await page.keyboard.press("Control+z");
  await expect(pill(page)).toHaveText("2 groups, 2 to file");
  expect(await homeOf(page, "obj-read-chunks")).toBeNull();
  await page.keyboard.press("Control+z");
  await expect(pill(page)).toHaveText("3 groups, 2 to file");
  expect(await homeOf(page, "obj-plot-beans")).toBeNull();
  expect(await unhandledCommands(page)).toEqual([]);
});

test("v0_49 Enter is no answer on a card nobody touched", async ({ page }) => {
  await firstCard(page);
  const sent = await listen(page, "answer_group");
  const list = panel(page).getByRole("list", { name: "Notes" });
  const heading = panel(page).getByRole("heading", { name: "Do these belong together?" });
  const enterDoesNothing = () => enterSendsNothing(page, sent, 0);
  const again = async () => {
    await page.keyboard.press("Escape");
    await expect(panel(page)).toHaveCount(0);
    // From the keyboard: the message about the answer lies over the pill.
    await pill(page).focus();
    await page.keyboard.press("Enter");
    await expect(heading).toBeFocused();
  };
  // On the heading, in the name field as it was offered, and on a tick that is only passed.
  await enterDoesNothing();
  await page.keyboard.press("Tab");
  await expect(name(page)).toBeFocused();
  await enterDoesNothing();
  await page.keyboard.press("Tab");
  await enterDoesNothing();
  // Each of these is a look at the card. The answer itself is held back, so that one card does for all.
  await page.evaluate(() => {
    const w = window as unknown as Mock;
    w.__tesseract_mock.setCommand("answer_group", (a) => {
      w.__sent.push(a);
      throw new Error("held back");
    });
  });
  const answers = async (n: number) => {
    await page.keyboard.press("Enter");
    await expect.poll(async () => (await sent()).length).toBe(n);
  };
  await page.keyboard.press("Space");
  await answers(1);
  await again();
  await enterSendsNothing(page, sent, 1);
  await panel(page).getByRole("button", { name: /^Soil test/ }).click();
  await heading.focus();
  await answers(2);
  await again();
  await enterSendsNothing(page, sent, 2);
  await card(page, "obj-plot-beans").click();
  await heading.focus();
  await answers(3);
  await page.setViewportSize({ width: 1100, height: 500 });
  await again();
  await enterSendsNothing(page, sent, 3);
  await list.hover();
  await page.mouse.wheel(0, 60);
  await expect.poll(() => list.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
  await answers(4);
  await again();
  await enterSendsNothing(page, sent, 4);
  await name(page).fill("Plot 9");
  await answers(5);
  expect((await sent()).at(-1)).toMatchObject({ name: "Plot 9" });
  // The button needs none of that.
  await again();
  await yes(page).focus();
  await answers(6);
});

test("v0_49 with a box it may belong in, that box is the first answer and the one Enter gives", async ({ page }) => {
  await firstCard(page);
  await button(page, "Not now").click();
  await expect(name(page)).toHaveValue("Search quality");
  await expect(yes(page)).toHaveCount(0);
  await expect(panel(page).locator(".group-answers :is(button, [role=combobox])")).toHaveText(["Put in Research 2", "Yes, a new box", "Another box…", "No, not a group", "Not now"]);
  await expect(putInResearch(page)).toHaveAttribute("data-variant", "default");
  await expect(panel(page).locator(".group-answers [data-variant=default]")).toHaveCount(1);
  await page.waitForTimeout(400);
  await expect(page).toHaveScreenshot("group-suggested.png");
  // Nothing on the buttons is cut off.
  for (const b of await panel(page).locator(".group-answers button").all()) expect(await b.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  const sent = await listen(page, "answer_group");
  await panel(page).getByRole("button", { name: /^Chunk size/ }).click();
  await panel(page).getByRole("heading", { name: "Do these belong together?" }).focus();
  await page.keyboard.press("Enter");
  await expect(page.getByText("Filed 2 notes in Research")).toBeVisible();
  await undoButton(page).click();
  await expect(pill(page)).toHaveText("3 groups, 2 to file");
  // A name typed in is meant for a new box.
  await page.keyboard.press("Escape");
  await card(page, "obj-read-chunks").click();
  await name(page).fill("Reading");
  await page.keyboard.press("Enter");
  await expect(page.getByText("Filed 2 notes in Reading")).toBeVisible();
  const notes = { boxId: null, noteIds: ["obj-read-chunks", "obj-read-rerank"], left: [] };
  expect(await sent()).toEqual([{ ...notes, into: "col-research", name: null }, { ...notes, into: null, name: "Reading" }]);
});

test("v0_49 a click on a loose card opens the group it waits in", async ({ page }) => {
  await board(page);
  const sent = await listen(page, "answer_group");
  const lookedAt = panel(page).locator("li.looked");
  const zoom = await page.locator(".zoom-value").textContent();
  const at = await card(page, "obj-plot-shed").boundingBox();
  await card(page, "obj-plot-shed").click();
  await expect(name(page)).toHaveValue("Allotment");
  await expect(lookedAt).toHaveAttribute("data-note-id", "obj-plot-shed");
  await expect(card(page, "obj-plot-shed")).toHaveClass(/\bpicked\b/);
  // Only this group, and the board stays put with the card beside the panel, for a double click.
  await expect(panel(page)).not.toContainText("left");
  await page.waitForTimeout(400);
  expect(await page.locator(".zoom-value").textContent()).toBe(zoom);
  expect(await card(page, "obj-plot-shed").boundingBox()).toEqual(at);
  const side = (await panel(page).boundingBox())!;
  expect(side.x + side.width <= at!.x || at!.x + at!.width <= side.x).toBe(true);
  await expect(page).toHaveScreenshot("group-from-card.png");
  // That click was no look at the card.
  await page.keyboard.press("Enter");
  await page.waitForTimeout(250);
  expect(await sent()).toEqual([]);
  // One of another group opens that one. A card in the box with the mark doesn't: the mark does.
  await page.keyboard.press("Escape");
  await card(page, "obj-ship-check").click();
  await expect(name(page)).toHaveValue("Writing");
  await expect(lookedAt).toHaveAttribute("data-note-id", "obj-ship-check");
  await card(page, "obj-read-rerank").click();
  await expect(name(page)).toHaveValue("Search quality");
  await page.keyboard.press("Escape");
  await expect(panel(page)).toHaveCount(0);
  await card(page, "obj-idea-stream").click();
  await expect(panel(page)).toHaveCount(0);
});

test("v0_49 no group: its notes are asked about one by one, and Undo makes it a group again", async ({ page }) => {
  await firstCard(page);
  const sent = await listen(page, "refuse_group");
  await button(page, "No, not a group").click();
  await expect(name(page)).toHaveValue("Search quality");
  expect(await sent()).toEqual([{ boxId: null, noteIds: PLOT }]);
  await expect(pill(page)).toHaveText("2 groups, 9 to file");
  await undoButton(page).click();
  await expect(pill(page)).toHaveText("3 groups, 2 to file");
});

test("v0_49 not now passes over a group until the next time", async ({ page }) => {
  await firstCard(page);
  await button(page, "Not now").click();
  await expect(name(page)).toHaveValue("Search quality");
  await expect(panel(page)).toContainText("2 groups left");
  await button(page, "No, not a group").click();
  // Not the first group again, though it still waits.
  await expect(name(page)).toHaveValue("Writing");
  await expect(pill(page)).toHaveText("2 groups, 4 to file");
  await button(page, "Not now").click();
  await expect(single(page)).toContainText("4 left");
  await page.keyboard.press("Escape");
  await expect(page.locator(".tie-panel")).toHaveCount(0);
  await pill(page).click();
  await expect(name(page)).toHaveValue("Allotment");
});

test("v0_49 the name takes digits, Enter answers from the field, and Escape closes", async ({ page }) => {
  await firstCard(page);
  await expect(panel(page).getByRole("heading", { name: "Do these belong together?" })).toBeFocused();
  await expect(panel(page).getByRole("heading", { name: "Do these belong together?" })).toHaveAccessibleDescription("Allotment, 7 notes, 3 left The ones that may not fit are at the top.");
  // Tab leads from the heading to the name, the first tick and the first title.
  await page.keyboard.press("Tab");
  await expect(name(page)).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(panel(page).getByRole("checkbox").first()).toBeFocused();
  await page.keyboard.press("Space");
  await expect(yes(page)).toHaveText("Yes, one box 6");
  await page.keyboard.press("Space");
  await name(page).fill("");
  await name(page).pressSequentially("Plot 123");
  await expect(name(page)).toHaveValue("Plot 123");
  await expect(rows(page)).toHaveCount(7);
  await page.keyboard.press("Enter");
  await expect(page.getByText("Filed 7 notes in Plot 123")).toBeVisible();
  await expect(page.locator(".box-name", { hasText: "Plot 123" })).toHaveCount(1);
  await expect(name(page)).toHaveValue("Search quality");
  await expect(panel(page).getByRole("heading", { name: "Do these belong together?" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(panel(page)).toHaveCount(0);
  await expect(pill(page)).toHaveText("2 groups, 2 to file");
});

test("v0_49 a click on a title shows the note and keeps the ticks", async ({ page }) => {
  await firstCard(page);
  await panel(page).getByRole("checkbox").nth(1).uncheck();
  // The whole group is far out; the one note is shown close by.
  await expect(page.locator(".zoom-value")).not.toHaveText("100%");
  await panel(page).getByRole("button", { name: /^Watering rota/ }).click();
  await expect(page.locator(".zoom-value")).toHaveText("100%");
  await page.waitForTimeout(400);
  await expect(card(page, "obj-plot-rota")).toHaveClass(/\bpicked\b/);
  await expect(card(page, "obj-plot-rota")).toBeInViewport({ ratio: 1 });
  await expect(panel(page).getByRole("checkbox").nth(1)).not.toBeChecked();
  // Nor does a click on one of its cards, or on the empty canvas.
  await card(page, "obj-plot-seeds").click();
  await expect(card(page, "obj-plot-seeds")).toHaveClass(/\bpicked\b/);
  await page.mouse.click(100, 600);
  await expect(yes(page)).toHaveText("Yes, one box 6");
  // None ticked is no answer.
  for (const box of await panel(page).getByRole("checkbox").all()) await box.uncheck();
  await expect(yes(page)).toBeDisabled();
  await expect(panel(page).getByRole("combobox", { name: "Put in" })).toBeDisabled();
  await expect(button(page, "No, not a group")).toBeEnabled();
});

test("v0_49 an unchecked box has a mark, and is checked from there", async ({ page }) => {
  await board(page);
  const mark = page.getByRole("button", { name: "Check the box Writing" });
  await expect(page.locator(".box-check")).toHaveCount(1);
  await page.waitForTimeout(400);
  await expect(page).toHaveScreenshot("group-mark.png");
  const sent = await listen(page, "answer_group");
  await mark.click();
  await expect(rows(page)).toHaveCount(3);
  await expect(panel(page)).not.toContainText("left");
  await expect(rows(page).filter({ hasText: "Release checklist" })).toContainText("Not in the box yet");
  await panel(page).getByRole("checkbox", { name: "0.11.0" }).uncheck();
  await expect(rows(page).filter({ hasText: "0.11.0" })).toContainText("Comes out of the box");
  await name(page).fill("Essays");
  await page.waitForTimeout(400);
  await expect(page).toHaveScreenshot("group-mark-open.png");
  await yes(page).click();
  // Only this one was asked for.
  await expect(page.locator(".tie-panel")).toHaveCount(0);
  await expect(mark).toHaveCount(0);
  await expect(page.locator(".box-name", { hasText: "Essays" })).toHaveCount(1);
  expect(await sent()).toEqual([{ boxId: "col-writing", noteIds: ["obj-idea-stream", "obj-ship-check"], left: ["obj-note-release"], into: null, name: "Essays" }]);
  expect(await homeOf(page, "obj-note-release")).toBeNull();
  await undoButton(page).click();
  await expect(mark).toHaveCount(1);
  expect(await homeOf(page, "obj-note-release")).toBe("col-writing");
  expect(await unhandledCommands(page)).toEqual([]);
});

test("v0_49 a note filed or trashed meanwhile leaves the open card and isn't sent", async ({ page }) => {
  await firstCard(page);
  await panel(page).getByRole("checkbox", { name: "Soil test" }).uncheck();
  const sent = await listen(page, "answer_group");
  // As the phone does it: the database changes, and Rust says so.
  await all(page, "assign_to_collection", { objectId: "obj-plot-beans", collectionId: "col-research" });
  await all(page, "delete_object", { id: "obj-plot-shed" });
  await emit(page, "objects-changed", { ids: ["obj-plot-beans", "obj-plot-shed"] });
  await expect(rows(page)).toHaveCount(5);
  await expect(panel(page).getByRole("checkbox", { name: "Soil test" })).not.toBeChecked();
  await yes(page).click();
  await expect(name(page)).toHaveValue("Search quality");
  const [answer] = (await sent()) as { noteIds: string[]; left: string[] }[];
  expect([answer.noteIds, answer.left]).toEqual([["obj-plot-choir", "obj-plot-rota", "obj-plot-water", "obj-plot-seeds"], ["obj-plot-soil"]]);
  // Down to one note it is no group any more, and the next one comes by itself.
  await all(page, "delete_object", { id: "obj-read-chunks" });
  await emit(page, "objects-changed", { ids: ["obj-read-chunks"] });
  await expect(name(page)).toHaveValue("Writing");
});

test("v0_49 closing while an answer is on its way opens nothing more, and a failed one keeps the card", async ({ page }) => {
  await firstCard(page);
  await page.evaluate(() => {
    const m = (window as unknown as Mock).__tesseract_mock;
    const real = m.getCommand("answer_group");
    m.setCommand("answer_group", () => {
      m.setCommand("answer_group", (a) => new Promise((done) => setTimeout(() => done(real(a)), 500)));
      throw new Error("the Vault is busy");
    });
  });
  await panel(page).getByRole("checkbox").first().uncheck();
  await yes(page).click();
  await expect(page.getByText("Couldn’t save that: Error: the Vault is busy")).toBeVisible();
  await expect(yes(page)).toHaveText("Yes, one box 6");
  await yes(page).click();
  await page.keyboard.press("Escape");
  await expect(page.getByText("Filed 6 notes in Allotment")).toBeVisible();
  await expect(pill(page)).toHaveText("2 groups, 2 to file");
  await expect(panel(page)).toHaveCount(0);
  // The same while the next question is being fetched.
  await pill(page).click();
  await expect(name(page)).toHaveValue("Search quality");
  await page.evaluate(() => {
    const m = (window as unknown as Mock).__tesseract_mock;
    const real = m.getCommand("group_cards");
    m.setCommand("group_cards", (a) => new Promise((done) => setTimeout(() => done(real(a)), 600)));
  });
  await button(page, "Not now").click();
  await page.keyboard.press("Escape");
  await expect(panel(page)).toHaveCount(0);
  await page.waitForTimeout(900);
  await expect(panel(page)).toHaveCount(0);
});

test("v0_49 the longer pill keeps clear of the zoom pill, with its words and without", async ({ page }) => {
  await board(page);
  // The rail takes 68 px of the window.
  for (const [width, words] of [[68 + 845, true], [68 + 842, false]] as const) {
    await page.setViewportSize({ width, height: 600 });
    const label = pill(page).locator(".board-pill-label");
    await expect.poll(async () => (await label.boundingBox())!.width > 2).toBe(words);
    const [zoom, dock] = [await page.locator(".canvas-zoom-pill").boundingBox(), await page.locator(".board-pill-dock").boundingBox()];
    expect(zoom!.x + zoom!.width).toBeLessThanOrEqual(dock!.x);
    await expect(pill(page)).toHaveAccessibleName("3 groups, 2 to file");
  }
});

test.describe("light", () => {
  test.use({ theme: "light" });
  test("v0_49 the card in light, in a narrow window: only the list scrolls", async ({ page }) => {
    await page.setViewportSize({ width: 800, height: 500 });
    await firstCard(page);
    await expect(rows(page).first()).toBeInViewport({ ratio: 1 });
    const list = panel(page).getByRole("list", { name: "Notes" });
    expect(await list.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);
    for (const b of [yes(page), button(page, "No, not a group"), button(page, "Not now")]) await expect(b).toBeInViewport({ ratio: 1 });
    expect(await panel(page).evaluate((el) => el.scrollHeight <= el.clientHeight)).toBe(true);
    const [zoom, dock] = [await page.locator(".canvas-zoom-pill").boundingBox(), await page.locator(".board-pill-dock").boundingBox()];
    expect(zoom!.x + zoom!.width).toBeLessThanOrEqual(dock!.x);
    await expect(page).toHaveScreenshot("group-card-light.png");
    // Still there and in view with the list at its end.
    await rows(page).last().scrollIntoViewIfNeeded();
    await expect(rows(page).last()).toBeInViewport();
    await expect(yes(page)).toBeInViewport({ ratio: 1 });
  });
});
