// v0.11 D2/§5.6 — tentap parity check, done before the rest of the Notes tab per
// the plan's own risk-ordering. `@10play/tentap-editor@0.7.4`'s bundled bridges
// (checked directly in node_modules, not assumed): StarterKit, bold, italic,
// strike, underline, history, heading, bulletList, orderedList, listItem,
// blockquote, code, tasklist, link, color, highlight, image, br, dropcursor,
// placeholder. There is NO Table bridge and NO way to register Tesseract's custom
// `wikilink` node type (v0.6) — both are genuine gaps, not an oversight.
//
// Update (v0.1.0): tentap upgraded 0.7.4 -> 1.0.1 (tiptap v2 -> v3) to fix an RN
// 0.85 native build failure. The bridge inventory above was audited against 0.7.4
// and has NOT been re-checked against 1.0.1 — the Table/wikilink gaps and the
// read-only fallback are assumed to still hold but need device verification.
// SUPPORTED_NODE_TYPES stays deliberately conservative (unknown type -> read-only),
// so a stale list can only ever over-restrict, never silently corrupt a document.
//
// Resolution (deliberately coarser than the plan's "per-node placeholder" idea):
// rather than splice individual unsupported nodes in place — which risks silently
// mangling a document if tentap's unknown-node handling turns out to error/drop on
// a real device I can't test against here — a note containing ANY unsupported node
// type opens fully read-only, with a banner naming what's missing. This guarantees
// "never silently dropped, never corrupted" at the cost of losing partial-edit
// granularity; flagged as a possible follow-up once this can be device-verified.
const SUPPORTED_NODE_TYPES = new Set([
  'doc',
  'paragraph',
  'text',
  'heading',
  'bulletList',
  'orderedList',
  'listItem',
  'taskList',
  'taskItem',
  'blockquote',
  'codeBlock',
  'image',
  'hardBreak',
]);

const UNSUPPORTED_LABELS: Record<string, string> = {
  table: 'tables',
  tableRow: 'tables',
  tableCell: 'tables',
  tableHeader: 'tables',
  wikilink: 'wikilinks',
};

function walk(node: unknown, found: Set<string>): void {
  if (!node || typeof node !== 'object') return;
  const obj = node as { type?: unknown; content?: unknown };
  if (typeof obj.type === 'string' && !SUPPORTED_NODE_TYPES.has(obj.type)) {
    found.add(UNSUPPORTED_LABELS[obj.type] ?? obj.type);
  }
  if (Array.isArray(obj.content)) {
    for (const child of obj.content) walk(child, found);
  }
}

/** Returns the set of human-readable reasons this note can't be edited on mobile
 * (empty = fully editable). `content` is a raw Tiptap JSON string or `null`. */
export function unsupportedContentReasons(content: string | null): string[] {
  if (!content) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch {
    return []; // not JSON (plain text) — nothing tentap-specific to worry about
  }
  const found = new Set<string>();
  walk(parsed, found);
  return Array.from(found);
}

/** Coerces a stored `content` string into the shape tentap's `initialContent`
 * expects. tentap types it `string | object` and routes the two very differently:
 * an object loads as a ProseMirror JSON doc, a string is parsed as **HTML**. Our
 * `content` column holds a Tiptap JSON *string*, so handing it over raw made tiptap
 * parse the JSON as HTML and flatten the document into a single paragraph of
 * literal `{"type":"doc",...}` text — which the next keystroke's autosave then
 * wrote back over the real content. Lives here rather than in the screen so it can
 * be unit-tested without tentap's native imports (same split as `moldParse.ts`). */
export function parseInitialContent(content: string | null): object | string {
  if (!content) return '';
  try {
    const parsed: unknown = JSON.parse(content);
    if (parsed && typeof parsed === 'object') return parsed;
  } catch {
    // Not JSON — plain text from a non-editor source (voice memo transcript,
    // bookmark text). Same fallback as flattenTiptap/unsupportedContentReasons.
  }
  return content;
}
