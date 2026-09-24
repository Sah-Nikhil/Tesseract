import { describe, expect, test } from "bun:test";
import {
  contentBlocks,
  deriveTitle,
  parseContent,
  summarize,
  wikilinkTargets,
  type TiptapNode,
} from "./tiptap";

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

  // v0.30.4: the cap used to be a bare `.slice(0, 80)`, so Timeline and Folders showed
  // "…the Timeline filter, the foregroun" — the string ended before CSS's ellipsis
  // could ever apply, and the cut read as a rendering bug.
  test("v0_30_4 summarize: a title cut at the cap ends in an ellipsis, not mid-word", () => {
    const long = "Three things that moved: the pairing rewrite, the Timeline filter, the foreground service";
    const raw = JSON.stringify({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: long }] }] });
    const { title } = summarize(raw);
    expect(title.length).toBeLessThanOrEqual(80);
    expect(title.endsWith("…")).toBe(true);
    expect(long.startsWith(title.slice(0, -1))).toBe(true);
  });

  test("v0_30_4 summarize: a title under the cap is returned untouched", () => {
    const raw = JSON.stringify({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Short" }] }] });
    expect(summarize(raw).title).toBe("Short");
  });

  test("v0_13 summarize: default contentFormat stays 'tiptap' (existing callers unaffected)", () => {
    const raw = JSON.stringify({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "hi" }] }] });
    expect(summarize(raw)).toEqual({ title: "hi", snippet: "" });
  });

  // v0.18: the Memo View renders one <p> per block, so unlike summarize it needs
  // every block back — not a title plus a squashed tail.
  test("v0_18 contentBlocks: returns every non-empty block in document order", () => {
    const raw = JSON.stringify({
      type: "doc",
      content: [
        { type: "paragraph", content: [{ type: "text", text: "So the idea is" }] },
        { type: "paragraph", content: [] }, // empty block, dropped
        { type: "paragraph", content: [{ type: "text", text: "we cache the previews" }] },
        { type: "paragraph", content: [{ type: "text", text: "and ship it Friday" }] },
      ],
    });
    expect(contentBlocks(raw)).toEqual([
      "So the idea is",
      "we cache the previews",
      "and ship it Friday",
    ]);
  });

  test("v0_18 contentBlocks: a transcript that never arrived reads as no blocks, not one empty one", () => {
    expect(contentBlocks(null)).toEqual([]);
    expect(contentBlocks("")).toEqual([]);
    expect(contentBlocks("", "markdown")).toEqual([]);
  });

  test("v0_18 contentBlocks: the v0.1 plain-text shim still yields one block", () => {
    // v0.11's mobile capture shim wrapped raw text; pre-shim rows are bare strings.
    expect(contentBlocks("just plain text")).toEqual(["just plain text"]);
  });
});
