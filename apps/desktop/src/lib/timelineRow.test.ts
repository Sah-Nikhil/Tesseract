import { describe, expect, test } from "bun:test";
import type { TesseractObject } from "@tesseract/shared";
import { previewFor } from "./timelineRow";

const doc = (...paragraphs: string[]) =>
  JSON.stringify({
    type: "doc",
    content: paragraphs.map((text) => ({ type: "paragraph", content: [{ type: "text", text }] })),
  });

const row = (o: Partial<TesseractObject> & Pick<TesseractObject, "type">) =>
  ({ title: null, aiTitle: null, aiSummary: null, content: null, contentFormat: "tiptap", ...o }) as TesseractObject;

describe("v0_40_4 the line under a Timeline row's title", () => {
  test("v0_40_4 a note shows what follows its first line, and nothing when that is all of it", () => {
    expect(previewFor(row({ type: "note", content: doc("Packing list", "Charger, notebook", "Two pens") }))).toBe(
      "Charger, notebook Two pens",
    );
    expect(previewFor(row({ type: "note", content: doc("Packing list") }))).toBeNull();
    expect(previewFor(row({ type: "note" }))).toBeNull();
    // A first line too long for a title is still the title, not a preview of itself.
    expect(previewFor(row({ type: "note", content: doc("word ".repeat(80)) }))).toBeNull();
  });

  test("v0_40_4 a memo shows its transcript, then its summary, then nothing", () => {
    const memo = { type: "voice_memo", title: "Shop layout", aiSummary: "Where the counter goes." } as const;
    expect(previewFor(row({ ...memo, content: doc("The counter should face the door.") }))).toBe(
      "The counter should face the door.",
    );
    expect(previewFor(row(memo))).toBe("Where the counter goes.");
    expect(previewFor(row({ type: "voice_memo" }))).toBeNull();
  });

  test("v0_40_4 the title is never repeated, whatever its case or full stop", () => {
    expect(previewFor(row({ type: "voice_memo", title: "Call the plumber", content: doc("Call the plumber.") }))).toBeNull();
    expect(
      previewFor(row({ type: "idea", title: "Window seat", content: doc("window seat", "With drawers under it.") })),
    ).toBe("With drawers under it.");
    // A line that only starts like the title is a different sentence, and stays whole.
    expect(previewFor(row({ type: "idea", title: "Window", content: doc("Window seat with drawers") }))).toBe(
      "Window seat with drawers",
    );
  });

  test("v0_40_4 a link shows the user's comment, else the page's description, never its address", () => {
    const link = { type: "bookmark", title: "Paint guide", content: "https://example.com/paint" } as const;
    const pageDescription = "How to choose paint for small rooms.";
    expect(previewFor(row({ ...link, extBookmark: { comment: "For the hall", pageDescription } }))).toBe("For the hall");
    expect(previewFor(row({ ...link, extBookmark: { comment: null, pageDescription } }))).toBe(pageDescription);
    expect(previewFor(row(link))).toBeNull();
  });

  test("v0_40_4 a drawing's scene and a picture's caption are not shown", () => {
    expect(previewFor(row({ type: "canvas_drawing", title: "Plan", content: '[{"type":"rectangle"}]' }))).toBeNull();
    expect(previewFor(row({ type: "image", title: "Shelf", content: "A shelf with three books on it." }))).toBeNull();
  });
});
