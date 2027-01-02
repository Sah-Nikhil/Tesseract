import { describe, expect, test } from "bun:test";
import { isNotFound } from "./api";
import { matchCollections, objectLabel, searchObjects } from "./search";
import type { TesseractObject } from "@tesseract/shared";

function obj(partial: Partial<TesseractObject> & { id: string }): TesseractObject {
  return {
    type: "note",
    title: null,
    aiTitle: null,
    aiSummary: null,
    content: null,
    source: "import",
    createdAt: 0,
    modifiedAt: 0,
    primaryCollectionId: null,
    pinned: false,
    listPinned: false,
    canvasId: null,
    canvasX: null,
    canvasY: null,
    deletedAt: null,
    aiEnrichedBy: null,
    contentFormat: "tiptap",
    durationMs: null,
    ...partial,
  };
}

describe("search", () => {
  test("v0_2 searchObjects: case-insensitive title match", () => {
    const objects = [obj({ id: "1", title: "Ferrari Strategy" }), obj({ id: "2", title: "McLaren notes" })];
    expect(searchObjects(objects, "ferrari").map((o) => o.id)).toEqual(["1"]);
  });

  test("v0_2 searchObjects: excludeId removes that object from results", () => {
    const objects = [obj({ id: "1", title: "Ferrari" }), obj({ id: "2", title: "Ferrari" })];
    expect(searchObjects(objects, "ferrari", { excludeId: "2" }).map((o) => o.id)).toEqual(["1"]);
  });

  test("v0_2 searchObjects: limit caps the result count", () => {
    const objects = [obj({ id: "1", title: "a" }), obj({ id: "2", title: "a" }), obj({ id: "3", title: "a" })];
    expect(searchObjects(objects, "a", { limit: 2 })).toHaveLength(2);
  });

  test("v0_2 searchObjects: empty query passes every object through", () => {
    const objects = [obj({ id: "1", title: "a" }), obj({ id: "2", title: "b" })];
    expect(searchObjects(objects, "").map((o) => o.id)).toEqual(["1", "2"]);
  });

  test("v0_2 objectLabel: fallback chain title -> aiTitle -> Untitled", () => {
    expect(objectLabel({ title: "T", aiTitle: "AI" })).toBe("T");
    expect(objectLabel({ title: null, aiTitle: "AI" })).toBe("AI");
    expect(objectLabel({ title: null, aiTitle: null })).toBe("Untitled");
  });
});

describe("v0_42_1 Collections in the search popup", () => {
  const named = (...names: string[]) => names.map((name) => ({ name }));
  const hits = (query: string, ...names: string[]) => matchCollections(named(...names), query).map((c) => c.name);

  test("v0_42_1 every word has to be in the name, in any case and order", () => {
    expect(hits("papers RESEARCH", "Research papers", "Research", "Papers")).toEqual(["Research papers"]);
    expect(hits("  ", "Research")).toEqual([]);
  });

  test("v0_42_1 names that start with the query go first, and three at most are listed", () => {
    expect(hits("re", "Old recipes", "Research", "Reading", "More reviews")).toEqual(["Reading", "Research", "More reviews"]);
  });
});

test("only Rust's own \"not found\" drops a result; an error that mentions the words doesn't", () => {
  expect(isNotFound("not found")).toBe(true); // what Tauri rejects with
  expect(isNotFound(new Error("not found"))).toBe(true);
  expect(isNotFound("command get_object not found")).toBe(false);
});
