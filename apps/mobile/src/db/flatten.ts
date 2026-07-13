// v0.11 D10: plain-text flatten of a Note's Tiptap JSON `content`, for local FTS5
// indexing (`content_text` column). Desktop's own `content_text` (computed by
// `apps/desktop/src-tauri/src/jobs/mod.rs`'s `flatten_tiptap`) is a DB-internal
// column — never exposed over the sync API — so mobile computes its own copy from
// the `content` field it already receives, mirroring desktop's logic exactly so
// keyword search coverage matches.
function collectText(node: unknown, out: string[]): void {
  if (!node || typeof node !== 'object') return;
  const obj = node as { text?: unknown; content?: unknown };
  if (typeof obj.text === 'string') {
    out.push(obj.text);
  }
  if (Array.isArray(obj.content)) {
    for (const child of obj.content) collectText(child, out);
  }
}

export function flattenTiptap(content: string | null): string {
  if (!content) return '';
  try {
    const parsed: unknown = JSON.parse(content);
    const out: string[] = [];
    collectText(parsed, out);
    return out.join(' ').trim();
  } catch {
    // Non-JSON content (voice memo transcripts, bookmark/website text, image
    // captions) is already plain text — same fallback as desktop's flatten_tiptap.
    return content.trim();
  }
}
