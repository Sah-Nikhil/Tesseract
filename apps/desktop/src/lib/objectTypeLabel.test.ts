import { describe, expect, test } from "bun:test";
import { folderContents, objectTypeCount, objectTypeLabel, unbrokenCounts } from "./objectTypeLabel";

describe("v0_34 objectTypeLabel", () => {
  test("v0_34 a stored type reads as a name, never the raw value", () => {
    expect(objectTypeLabel("note")).toBe("Note");
    expect(objectTypeLabel("pdf")).toBe("PDF");
    expect(objectTypeLabel("voice_memo")).toBe("Voice memo");
    expect(objectTypeLabel("research_paper")).toBe("Research paper");
  });

  test("v0_34 a type this build does not know still loses its underscores", () => {
    expect(objectTypeLabel("some_new_type")).toBe("some new type");
  });

  test("v0_34 a count pluralises the label, including the one that ends in s", () => {
    expect(objectTypeCount("pdf", 1)).toBe("1 PDF");
    expect(objectTypeCount("note", 2)).toBe("2 Notes");
    expect(objectTypeCount("custom_canvas", 2)).toBe("2 Canvases");
  });

  test("v0_40_4 a folder's contents: the first kinds, then how many items are left", () => {
    const counts = [
      { type: "note", count: 3 },
      { type: "image", count: 2 },
      { type: "pdf", count: 1 },
      { type: "voice_memo", count: 4 },
    ];
    expect(folderContents(counts, 2)).toEqual({
      short: "3 Notes · 2 Images · 5 more",
      full: "3 Notes · 2 Images · 1 PDF · 4 Voice memos",
    });
    const few = folderContents(counts.slice(0, 2), 2);
    expect(few.short).toBe(few.full); // nothing for a tooltip to add
    expect(folderContents([], 2)).toEqual({ short: "", full: "" });
    expect(unbrokenCounts("1 PDF · 4 Voice memos")).toBe("1\u00a0PDF · 4\u00a0Voice\u00a0memos");
  });
});
