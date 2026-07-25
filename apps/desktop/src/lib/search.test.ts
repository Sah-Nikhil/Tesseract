import { describe, expect, test } from "bun:test";
import { objectLabel, searchObjects } from "./search";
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
