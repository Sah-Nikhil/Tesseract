import { describe, expect, test } from "bun:test";
import { objectTypeCount, objectTypeLabel } from "./objectTypeLabel";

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
});
