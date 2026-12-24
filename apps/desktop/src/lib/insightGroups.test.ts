import { describe, expect, test } from "bun:test";
import type { Insight, InsightKind } from "@tesseract/shared";

import { defaultOpenKind, focusAfterRemoval, groupInsights, involvesObject } from "./insightGroups";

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

describe("v0_40_4 the Insights feed in groups", () => {
  test("v0_40_4 one group per kind present, the most useful first, empty kinds left out", () => {
    const groups = groupInsights([tag("t"), rel("r", 0.5), folder("c", "collection_tag"), dup("d", 0.9), folder("i", "import_placement")]);
    expect(groups.map((g) => g.label)).toEqual([
      "Imported folders",
      "Possible duplicates",
      "Related notes",
      "Tags from folders",
      "Duplicate tags",
    ]);
    expect(groupInsights([tag("t")]).map((g) => g.kind)).toEqual(["tag_duplicate"]);
    expect(groupInsights([])).toEqual([]);
  });

  test("v0_40_4 a kind the screen can't draw is not counted", () => {
    expect(groupInsights([make("x", "collection_suggestion", {})])).toEqual([]);
  });

  test("v0_40_4 pairs are listed most alike first, ties and the rest in the order they came", () => {
    const groups = groupInsights([dup("d1", 0.9), dup("d2", 0.97), dup("d3", 0.9), folder("c1", "collection_tag"), folder("c2", "collection_tag")]);
    expect(groups.map((g) => g.insights.map((i) => i.id))).toEqual([
      ["d2", "d1", "d3"],
      ["c1", "c2"],
    ]);
  });

  test("v0_40_4 coming from an Object keeps only what is about it, for every kind", () => {
    const all = [dup("d", 0.9), rel("r", 0.5), folder("i", "import_placement"), folder("c", "collection_tag"), tag("t")];
    for (const id of ["d", "r", "i", "c"]) {
      expect(all.filter((i) => involvesObject(i, `${id}-a`)).map((i) => i.id)).toEqual([id]);
    }
  });

  test("v0_40_4 the open group stays open when a more urgent kind arrives, and moves on when it empties", () => {
    const dups = groupInsights([dup("d", 0.9), rel("r", 0.5)]);
    expect(defaultOpenKind(null, dups)).toBe("duplicate");
    expect(defaultOpenKind("duplicate", groupInsights([folder("i", "import_placement"), dup("d", 0.9)]))).toBe("duplicate");
    expect(defaultOpenKind("duplicate", groupInsights([rel("r", 0.5)]))).toBe("relationship_suggestion");
    expect(defaultOpenKind("duplicate", [])).toBeNull();
  });

  test("v0_40_4 after an answer the keyboard goes to the next row, then the one above, then the next group", () => {
    const left = groupInsights([dup("d1", 0.9), dup("d2", 0.8), rel("r", 0.5)]);
    expect(focusAfterRemoval(left, { kind: "duplicate", index: 1 })).toEqual({ row: "d2" });
    expect(focusAfterRemoval(left, { kind: "duplicate", index: 2 })).toEqual({ row: "d2" });
    expect(focusAfterRemoval(groupInsights([rel("r", 0.5), tag("t")]), { kind: "duplicate", index: 0 })).toEqual({
      group: "relationship_suggestion",
    });
    expect(focusAfterRemoval(groupInsights([rel("r", 0.5)]), { kind: "tag_duplicate", index: 0 })).toEqual({
      group: "relationship_suggestion",
    });
    expect(focusAfterRemoval([], { kind: "duplicate", index: 0 })).toBeNull();
  });
});
