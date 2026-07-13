// v0.11 §5.4: quick Capture Stream text input isn't a rich editor — it still needs
// to produce valid Tiptap JSON so the note round-trips identically when later
// opened in the mobile Notes tab (tentap) or on desktop. Minimal single-paragraph
// doc, same shape Tiptap's own `editor.getJSON()` would produce for plain text.
export function wrapPlainText(text: string): string {
  const trimmed = text.trim();
  return JSON.stringify({
    type: 'doc',
    content: [
      {
        type: 'paragraph',
        content: trimmed ? [{ type: 'text', text: trimmed }] : [],
      },
    ],
  });
}
