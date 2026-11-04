// Tiptap doc helpers. `objects.content` holds a Tiptap JSON doc (v0.2+ notes) or,
// for v0.13 `contentFormat: 'markdown'` notes, a raw markdown string.

import type { ContentFormat } from "@tesseract/shared";

export type TiptapNode = {
  type?: string;
  text?: string;
  content?: TiptapNode[];
  [k: string]: unknown;
};

export const EMPTY_DOC: TiptapNode = {
  type: "doc",
  content: [{ type: "paragraph" }],
};

/** Parse stored content into a Tiptap doc, with a v0.1 plain-text shim. */
export function parseContent(raw: string | null): TiptapNode {
  if (!raw) return EMPTY_DOC;
  try {
    const doc = JSON.parse(raw) as TiptapNode;
    if (doc && typeof doc === "object" && doc.type === "doc") return doc;
  } catch {
    // not JSON — fall through to the shim
  }
  return {
    type: "doc",
    content: [
      { type: "paragraph", content: raw ? [{ type: "text", text: raw }] : [] },
    ],
  };
}

/** Flatten a block node to its plain text. */
function blockText(node: TiptapNode): string {
  if (node.type === "text") return node.text ?? "";
  if (Array.isArray(node.content)) return node.content.map(blockText).join("");
  return "";
}

/** Non-empty block texts of a doc, in order. */
function blocks(doc: TiptapNode): string[] {
  return (doc.content ?? [])
    .map(blockText)
    .map((s) => s.trim())
    .filter(Boolean);
}

/** Apple-Notes-style title: first non-empty text line, ~80 chars (D2). */
export function deriveTitle(doc: TiptapNode): string {
  return (blocks(doc)[0] ?? "").slice(0, 80);
}

// v0.13: a light syntax strip for markdown-format notes' sidebar/snippet text —
// not a real parser (that's markdown.ts's job for the editor round-trip), just
// enough to keep `#`/`**`/`[[tsr:...]]`/etc out of list rows and search snippets.
function stripMarkdownLine(line: string): string {
  return line
    .replace(/^#{1,6}\s+/, "")
    .replace(/^>\s?/, "")
    .replace(/^[-*+]\s+(\[[ xX]\]\s+)?/, "")
    .replace(/^\d+\.\s+/, "")
    .replace(/^```.*$/, "")
    .replace(/\[\[tsr:[^|\]]+\|([^\]]*)\]\]/g, "$1")
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[*_~`]/g, "")
    .trim();
}

function markdownBlocks(raw: string): string[] {
  return raw
    .split(/\n+/)
    .map(stripMarkdownLine)
    .filter(Boolean);
}

/**
 * Stored content as plain-text blocks, in document order, empties dropped.
 *
 * v0.18: `summarize` used to inline this and keep it private, because the only
 * consumer wanted "first block + the rest squashed to one line". A Voice Memo's
 * transcript needs the same flattening but rendered whole, one paragraph per
 * block — same codec, different presentation, so it becomes a named export
 * rather than a second walk of the doc that could drift from this one.
 */
export function contentBlocks(
  raw: string | null,
  contentFormat: ContentFormat = "tiptap",
): string[] {
  return contentFormat === "markdown" ? markdownBlocks(raw ?? "") : blocks(parseContent(raw));
}

/** Cut `s` to at most `max` characters, ending in "…" when anything was dropped. A
 *  bare slice left "the foregroun" in every list row, because CSS's ellipsis only
 *  appears when the *box* overflows and a pre-cut string never does. */
function capWithEllipsis(s: string, max: number): string {
  return s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s;
}

/** Sidebar row text: title + one-line snippet of the body after it. */
export function summarize(
  raw: string | null,
  contentFormat: ContentFormat = "tiptap",
  titleMax = 80,
): { title: string; snippet: string } {
  const b = contentBlocks(raw, contentFormat);
  return {
    title: capWithEllipsis(b[0] ?? "", titleMax),
    snippet: capWithEllipsis(b.slice(1).join("  "), 120),
  };
}

/** Every `wikilink` node's `objectId` in the doc, for D2's save-time reconciliation. */
export function wikilinkTargets(doc: TiptapNode): string[] {
  const ids: string[] = [];
  const walk = (node: TiptapNode) => {
    if (node.type === "wikilink") {
      const attrs = node.attrs as { objectId?: string } | undefined;
      if (typeof attrs?.objectId === "string") ids.push(attrs.objectId);
    }
    node.content?.forEach(walk);
  };
  walk(doc);
  return ids;
}
