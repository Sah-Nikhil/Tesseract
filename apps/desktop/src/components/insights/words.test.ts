import { describe, expect, test } from "bun:test";
import type { TesseractObject } from "@tesseract/shared";
import { cardText, folderTagLine, importLine, whyConnected } from "./words";

const doc = (...paragraphs: string[]) =>
  JSON.stringify({
    type: "doc",
    content: paragraphs.map((text) => ({ type: "paragraph", content: [{ type: "text", text }] })),
  });
const object = (o: Partial<TesseractObject> & Pick<TesseractObject, "type">) =>
  ({ title: null, aiTitle: null, aiSummary: null, content: null, contentFormat: "tiptap", ...o }) as TesseractObject;

describe("v0_40_4 why two Objects may be connected", () => {
  // The three forms `insights/scan.rs` writes.
  test("v0_40_4 each reason alone reads as a sentence", () => {
    expect(whyConnected(["same Collection"])).toBe("These two are in the same folder");
    expect(whyConnected(["shares tags: paint, rooms"])).toBe("These two share the tags paint and rooms");
    expect(whyConnected(['both linked to "Shop opening"'])).toBe("These two both link to “Shop opening”");
  });

  test("v0_40_4 several reasons make one sentence, and a long list of tags is cut", () => {
    expect(whyConnected(["same Collection", "shares tags: paint, rooms"])).toBe(
      "These two are in the same folder and share the tags paint and rooms",
    );
    expect(whyConnected(["same Collection", 'both linked to "Shop"'])).toBe(
      "These two are in the same folder and both link to “Shop”",
    );
    expect(whyConnected(["same Collection", "shares tags: a, b, c, d, e", 'both linked to "Shop"'])).toBe(
      "These two are in the same folder, share the tags a, b, c and 2 more, and both link to “Shop”",
    );
  });

  test("v0_40_4 a reason in an unknown form is not shown raw", () => {
    expect(whyConnected(["vec0", "embedding"])).toBe("These two seem to belong together");
    expect(whyConnected([])).toBe("These two seem to belong together");
    expect(whyConnected(["cosine 0.71", "same Collection"])).toBe("These two are in the same folder");
  });
});

describe("v0_40_4 the sentences about several Objects", () => {
  const payload = (n: number) => ({
    batchId: "b",
    collectionId: "c",
    collectionName: " Garden",
    objectIds: Array.from({ length: n }, (_, i) => `o${i}`),
  });
  test("v0_40_4 one thing and many", () => {
    expect(folderTagLine({ ...payload(6), collectionName: "Garden" })).toBe("6 things in Garden could be tagged garden");
    expect(folderTagLine({ ...payload(1), collectionName: "Garden" })).toBe("1 thing in Garden could be tagged garden");
    expect(folderTagLine(payload(2))).toEndWith("tagged garden");
    expect(importLine({ ...payload(1), collectionName: "Shop" })).toBe("1 note imported into Shop");
    expect(importLine({ ...payload(3), collectionName: "Shop" })).toBe("3 notes imported into Shop");
  });
});

describe("v0_40_4 the text on a card", () => {
  test("v0_40_4 a note shows what follows its title, then its summary, then nothing", () => {
    const note = object({ type: "note", content: doc("Packing list", "Charger, notebook", "Two pens") });
    expect(cardText(note)).toBe("Charger, notebook Two pens");
    const titleOnly = object({ type: "note", content: doc("Packing list") });
    expect(cardText(titleOnly)).toBeNull();
    // A first line too long for a title is still the title, not a text of its own.
    expect(cardText(object({ type: "note", content: doc("word ".repeat(80)) }))).toBeNull();
    expect(cardText({ ...titleOnly, aiSummary: "What to take." })).toBe("What to take.");
  });

  test("v0_40_4 a memo shows its transcript before its summary, without repeating the title", () => {
    const memo = { type: "voice_memo", title: "Shop layout", aiSummary: "Where the counter goes." } as const;
    expect(cardText(object({ ...memo, content: doc("Shop layout.", "The counter faces the door.") }))).toBe(
      "The counter faces the door.",
    );
    expect(cardText(object(memo))).toBe("Where the counter goes.");
  });

  test("v0_40_4 a bookmark never shows its address, and an image or drawing never its stored content", () => {
    const link = object({ type: "bookmark", title: "Bread", content: "https://example.com/bread" });
    expect(cardText(link)).toBeNull();
    expect(cardText({ ...link, extBookmark: { comment: null, pageDescription: "A slow loaf." } })).toBe("A slow loaf.");
    expect(cardText({ ...link, extBookmark: { comment: "Try this", pageDescription: "A slow loaf." } })).toBe("Try this");
    for (const type of ["image", "canvas_drawing", "custom_canvas"] as const) {
      expect(cardText(object({ type, title: "Shelf", content: "[{\"type\":\"rectangle\"}]" }))).toBeNull();
    }
  });
});
