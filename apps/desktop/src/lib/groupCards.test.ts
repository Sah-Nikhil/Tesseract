import { describe, expect, test } from "bun:test";
import type { CanvasObject, Collection } from "@tesseract/shared";
import type { NoteGroup } from "./api";
import { afterYes, boxesOf, isSkipped, lineOf, liveGroup, nameToSend, nextQuestion, notesCount, otherBoxes, splitTicks, stillMoving, waitingLabel } from "./groupCards";

const group = (over: Partial<NoteGroup> = {}): NoteGroup => ({
  id: "g",
  boxId: null,
  name: "Allotment",
  suggestedBox: null,
  notes: ["a", "b", "c"].map((objectId) => ({ objectId, inBox: false })),
  ...over,
});
const loose = new Map<string, string | null>([["a", null], ["b", null], ["c", null]]);
const ids = (g: NoteGroup | null) => g?.notes.map((n) => n.objectId);
const boxes = new Map([["box", {}], ["other", {}], ["part", { partOf: "box" }]]);

describe("v0_49 what waits", () => {
  test("v0_49 the pill counts groups and notes, and says one as one", () => {
    expect(waitingLabel(3, 12)).toBe("3 groups, 12 to file");
    expect(waitingLabel(1, 0)).toBe("1 group");
    expect(waitingLabel(0, 12)).toBe("12 to file");
    expect(waitingLabel(0, 0)).toBe("");
    expect(notesCount(1)).toBe("1 note");
    expect(notesCount(7)).toBe("7 notes");
  });

  test("v0_49 groups come before notes, and the note just answered doesn't come again", () => {
    const notes = [{ objectId: "x" }, { objectId: "y" }];
    expect(nextQuestion([group()], notes, new Set())).toEqual({ kind: "group", group: group() });
    expect(nextQuestion([], notes, new Set(), "x")).toEqual({ kind: "note", id: "y" });
    expect(nextQuestion([], [{ objectId: "x" }], new Set(), "x")).toBeNull();
  });

  test("v0_49 a skipped group is passed over under any id, until it has a note that wasn't on the card", () => {
    const skipped = new Set(["a", "b", "c"]);
    expect(isSkipped(group({ id: "renamed", notes: group().notes.slice(1) }), skipped)).toBe(true);
    expect(nextQuestion([group()], [{ objectId: "x" }], skipped)).toEqual({ kind: "note", id: "x" });
    const grown = group({ notes: [...group().notes, { objectId: "d", inBox: false }] });
    expect(nextQuestion([grown], [], skipped)).toEqual({ kind: "group", group: grown });
  });
});

describe("v0_49 the group on the board now", () => {
  test("v0_49 a note that was filed or trashed is off the card", () => {
    expect(ids(liveGroup(group(), loose, boxes))).toEqual(["a", "b", "c"]);
    expect(ids(liveGroup(group(), new Map([...loose, ["b", "other"]]), boxes))).toEqual(["a", "c"]);
    expect(ids(liveGroup(group(), new Map([["a", null], ["c", null]]), boxes))).toEqual(["a", "c"]);
  });

  test("v0_49 one loose note is no group, one note in an unchecked box still is a question", () => {
    expect(liveGroup(group(), new Map([["a", null]]), boxes)).toBeNull();
    const boxed = group({ boxId: "box", notes: [{ objectId: "a", inBox: true }, { objectId: "b", inBox: false }] });
    expect(ids(liveGroup(boxed, new Map([["a", "box"], ["b", null]]), boxes))).toEqual(["a", "b"]);
    expect(ids(liveGroup(boxed, new Map([["a", "box"], ["b", "other"]]), boxes))).toEqual(["a"]);
    // Dragged out of the box: it isn't the note the card said was in it.
    expect(liveGroup(boxed, new Map([["a", null], ["b", "other"]]), boxes)).toBeNull();
    expect(liveGroup(boxed, new Map([["a", "box"], ["b", null]]), new Map())).toBeNull();
    // In a box inside the unchecked one it is in it as well.
    expect(ids(liveGroup(boxed, new Map([["a", "part"], ["b", null]]), boxes))).toEqual(["a", "b"]);
  });

  test("v0_49 a suggested box that is gone, or is the box itself, is not offered", () => {
    expect(liveGroup(group({ suggestedBox: "other" }), loose, boxes)?.suggestedBox).toBe("other");
    expect(liveGroup(group({ suggestedBox: "deleted" }), loose, boxes)?.suggestedBox).toBeNull();
    const own = group({ boxId: "box", suggestedBox: "box" });
    expect(liveGroup(own, loose, boxes)?.suggestedBox).toBeNull();
  });
});

describe("v0_49 the answer", () => {
  test("v0_49 only notes on the card are sent, ticked and unticked apart", () => {
    expect(splitTicks(group(), new Set(["b", "gone"]))).toEqual({ noteIds: ["a", "c"], left: ["b"] });
  });

  test("v0_49 a new box always gets a name, one that has a name only a changed one", () => {
    expect(nameToSend(group(), " Garden 2 ")).toBe("Garden 2");
    expect(nameToSend(group(), "  ")).toBe("Allotment");
    const boxed = group({ boxId: "box" });
    expect(nameToSend(boxed, "Garden 2")).toBe("Garden 2");
    expect(nameToSend(boxed, "Allotment ")).toBeNull();
    expect(nameToSend(boxed, "  ")).toBeNull();
  });

  test("v0_49 after a yes the board knows where each note is, and one in a part stays in it", () => {
    const at = new Map([["a", "part"], ["b", null], ["c", "box"], ["d", "box"]]);
    expect(afterYes({ noteIds: ["a", "b", "c"], left: ["d"] }, "box", at, boxes)).toEqual([["b", "box"], ["d", null]]);
    expect(afterYes({ noteIds: ["a", "b"], left: [] }, "other", at, boxes)).toEqual([["a", "other"], ["b", "other"]]);
  });

  test("v0_49 the other boxes come by name, and a part says whose it is", () => {
    const box = (id: string, name: string, partOf?: string) => [id, { id, name, partOf } as Collection] as const;
    const all = new Map([box("w", "Writing"), box("r", "Research"), box("p", "Papers", "r"), box("s", "Shipping")]);
    expect(otherBoxes(all, new Set(["s"]), (c) => c.name)).toEqual([
      { id: "r", name: "Research" },
      { id: "p", name: "Research › Papers" },
      { id: "w", name: "Writing" },
    ]);
  });
});

describe("v0_49 the line under a title", () => {
  const object = (over: Partial<CanvasObject>) => ({ type: "note", content: null, contentFormat: "markdown", title: null, aiSummary: null, ...over }) as CanvasObject;
  test("v0_49 a note says its second line, anything else its first", () => {
    const content = "Beans\n\nTwo rows along the fence.";
    expect(lineOf(object({ content }))).toBe("Two rows along the fence.");
    expect(lineOf(object({ type: "voice_memo", content }))).toBe("Beans Two rows along the fence.");
  });
  test("v0_49 a drawing's scene is never shown as text, and a link says its remark first", () => {
    expect(lineOf(object({ type: "canvas_drawing", content: '[{"type":"text"}]' }))).toBe("");
    expect(lineOf(object({ type: "bookmark", content: "https://example.com" }))).toBe("https://example.com");
    expect(lineOf(object({ type: "bookmark", content: "https://example.com", extBookmark: { comment: "Read this" } }))).toBe("Read this");
  });
});

describe("v0_49 which box a card is in", () => {
  const rows = (box: string | null) => [{ id: "a", primaryCollectionId: box }];
  test("v0_49 a move counts at once, and a refetch from before it doesn't undo it", () => {
    expect(boxesOf(rows(null), new Map([["a", { box: "new", was: null }]])).get("a")).toBe("new");
  });
  test("v0_49 what the phone or Sync does afterwards wins", () => {
    const moved = new Map([["a", { box: "new", was: null }]]);
    expect(boxesOf(rows("phone"), moved).get("a")).toBe("phone");
    // Dropped then, so that the old value coming back doesn't bring the move back.
    expect(stillMoving(rows("phone"), moved).size).toBe(0);
    expect(stillMoving(rows(null), moved)).toBe(moved);
    expect(stillMoving([], moved).size).toBe(0);
  });
});
