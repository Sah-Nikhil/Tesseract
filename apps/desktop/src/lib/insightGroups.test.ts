import { describe, expect, test } from "bun:test";
import type { Insight, InsightKind } from "@tesseract/shared";

import { inOrder, involvesObject, listGroups, pairOf, placeIn, stepIn } from "./insightGroups";

const make = (id: string, kind: InsightKind, payload: unknown): Insight => ({
  id,
  kind,
  payload,
  dedupeKey: id,
  status: "pending",
  createdAt: 0,
});
const dup = (id: string, similarity: number) =>
  make(id, "duplicate", { objectIds: [`${id}-a`, `${id}-b`], similarity, space: "text" });
const rel = (id: string, similarity: number) =>
  make(id, "relationship_suggestion", { from: `${id}-a`, to: `${id}-b`, suggestedType: "relatedTo", similarity, evidence: [] });
const tag = (id: string) => make(id, "tag_duplicate", { tagIds: ["t1", "t2"], counts: {}, defaultSurvivorId: "t1" });
const folder = (id: string, kind: "import_placement" | "collection_tag") =>
  make(id, kind, { collectionId: "c", collectionName: "Shop", objectIds: [`${id}-a`] });

const ids = (list: readonly Insight[]) => list.map((i) => i.id);

describe("v0_40_4 which suggestions Insights shows, and in what order", () => {
  test("v0_40_4 kind by kind, pairs most alike first, ties and the rest in the order they came", () => {
    const all = [
      tag("t"),
      rel("r1", 0.5),
      folder("i", "import_placement"),
      dup("d1", 0.9),
      folder("c1", "collection_tag"),
      dup("d2", 0.97),
      dup("d3", 0.9),
      folder("c2", "collection_tag"),
      rel("r2", 0.6),
    ];
    expect(ids(inOrder(all))).toEqual(["d2", "d1", "d3", "r2", "r1", "c1", "c2", "t", "i"]);
  });

  test("v0_40_4 a kind the screen can't draw is left out", () => {
    expect(inOrder([make("x", "collection_suggestion", {})])).toEqual([]);
  });

  test("v0_40_4 the two Objects of a pair, and none for the other kinds", () => {
    expect(pairOf(dup("d", 1))).toEqual(["d-a", "d-b"]);
    expect(pairOf(rel("r", 1))).toEqual(["r-a", "r-b"]);
    expect(pairOf(tag("t"))).toEqual([]);
    expect(pairOf(folder("i", "import_placement"))).toEqual([]);
  });

  test("v0_40_4 coming from an Object keeps only what is about it, for every kind", () => {
    const all = [dup("d", 0.9), rel("r", 0.5), folder("i", "import_placement"), folder("c", "collection_tag"), tag("t")];
    for (const id of ["d", "r", "i", "c"]) {
      expect(ids(all.filter((i) => involvesObject(i, `${id}-a`)))).toEqual([id]);
    }
  });

  test("v0_40_4 a changed list keeps the suggestion on screen, wherever it moved to", () => {
    const list = [dup("new", 0.99), dup("a", 0.9), dup("b", 0.8)];
    expect(placeIn(list, { id: "a", index: 0 })).toEqual({ id: "a", index: 1 });
  });

  test("v0_40_4 an answered one gives its place to the next, the last to the first, the only one to none", () => {
    const list = [dup("a", 0.9), dup("c", 0.7)];
    expect(placeIn(list, { id: "b", index: 1 })).toEqual({ id: "c", index: 1 });
    expect(placeIn(list, { id: "d", index: 2 })).toEqual({ id: "a", index: 0 });
    expect(placeIn([], { id: "a", index: 0 })).toBeNull();
  });

  test("v0_40_4 going past either end comes round to the other", () => {
    const list = [dup("a", 0.9), dup("b", 0.8), dup("c", 0.7)];
    expect(stepIn(list, 0, 1)).toEqual({ id: "b", index: 1 });
    expect(stepIn(list, 2, 1)).toEqual({ id: "a", index: 0 });
    expect(stepIn(list, 0, -1)).toEqual({ id: "c", index: 2 });
  });
});

test("v0_40_4 the list has a heading per kind, one for both kinds of tag, and none that is empty", () => {
  const groups = listGroups([
    make("twin", "tag_duplicate", {}),
    make("import", "import_placement", {}),
    make("folder", "collection_tag", {}),
    make("alike", "duplicate", { similarity: 0.9 }),
    make("closer", "duplicate", { similarity: 0.95 }),
  ]);
  expect(groups.map((g) => [g.label, g.insights.map((i) => i.id)])).toEqual([
    ["Look-alikes", ["closer", "alike"]],
    ["Tags", ["folder", "twin"]],
    ["Imports", ["import"]],
  ]);
});
