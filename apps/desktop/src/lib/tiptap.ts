// Tiptap doc helpers. `objects.content` holds a Tiptap JSON doc (v0.2+).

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

/** Sidebar row text: title + one-line snippet of the body after it. */
export function summarize(raw: string | null): { title: string; snippet: string } {
  const b = blocks(parseContent(raw));
  return {
    title: (b[0] ?? "").slice(0, 80),
    snippet: b.slice(1).join("  ").slice(0, 120),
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
