import { describe, expect, test } from "bun:test";
import { deriveTitle, parseContent, summarize, wikilinkTargets, type TiptapNode } from "./tiptap";

describe("tiptap", () => {
  test("v0_2 parseContent: v0.1 plain-text shim wraps into a paragraph doc", () => {
    const doc = parseContent("just plain text");
    expect(doc.type).toBe("doc");
    expect(doc.content?.[0]?.type).toBe("paragraph");
    expect(doc.content?.[0]?.content?.[0]).toEqual({ type: "text", text: "just plain text" });
  });

  test("v0_2 parseContent: null content falls back to EMPTY_DOC", () => {
    const doc = parseContent(null);
    expect(doc).toEqual({ type: "doc", content: [{ type: "paragraph" }] });
  });

  test("v0_2 parseContent: valid Tiptap JSON passes through unchanged", () => {
    const raw = JSON.stringify({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "hi" }] }] });
    const doc = parseContent(raw);
    expect(doc.content?.[0]?.content?.[0]).toEqual({ type: "text", text: "hi" });
  });

  test("v0_2 deriveTitle: first non-empty block, capped at 80 chars", () => {
    const long = "x".repeat(120);
    const doc: TiptapNode = {
      type: "doc",
      content: [
        { type: "paragraph", content: [] }, // empty block, skipped
        { type: "paragraph", content: [{ type: "text", text: long }] },
      ],
    };
    const title = deriveTitle(doc);
    expect(title.length).toBe(80);
    expect(title).toBe(long.slice(0, 80));
  });

  test("v0_2 summarize: title is first block, snippet is the following blocks joined", () => {
    const raw = JSON.stringify({
      type: "doc",
      content: [
        { type: "paragraph", content: [{ type: "text", text: "Ferrari strategy" }] },
        { type: "paragraph", content: [{ type: "text", text: "early pit stop notes" }] },
      ],
    });
    const { title, snippet } = summarize(raw);
    expect(title).toBe("Ferrari strategy");
    expect(snippet).toBe("early pit stop notes");
  });

  test("v0_6 wikilinkTargets: collects every wikilink node's objectId, depth-first", () => {
    const doc: TiptapNode = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            { type: "wikilink", attrs: { objectId: "a" } },
            { type: "text", text: " and " },
            { type: "wikilink", attrs: { objectId: "b" } },
          ],
        },
        {
          type: "blockquote",
          content: [{ type: "paragraph", content: [{ type: "wikilink", attrs: { objectId: "c" } }] }],
        },
      ],
    };
    expect(wikilinkTargets(doc)).toEqual(["a", "b", "c"]);
  });

  test("v0_6 wikilinkTargets: doc with no wikilinks returns empty array", () => {
    expect(wikilinkTargets(parseContent("plain"))).toEqual([]);
  });

  test("v0_13 summarize: markdown format strips syntax instead of treating the raw string as one text block", () => {
    const { title, snippet } = summarize("# Ferrari strategy\n\nEarly **pit stop** notes", "markdown");
    expect(title).toBe("Ferrari strategy");
    expect(snippet).toBe("Early pit stop notes");
  });

  test("v0_13 summarize: default contentFormat stays 'tiptap' (existing callers unaffected)", () => {
    const raw = JSON.stringify({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "hi" }] }] });
    expect(summarize(raw)).toEqual({ title: "hi", snippet: "" });
  });
});
