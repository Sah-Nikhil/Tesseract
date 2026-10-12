/**
 * v0.31.31 — a voice memo's transcript on screen: editing it, drawing it as tappable
 * lines, and marking a search's words in it. Shared by both apps' memo screens, and pure,
 * so it has tests (`transcript.test.ts`).
 */
import type { MatchTerm, TranscriptSegment } from './schema';

// --- Editing ------------------------------------------------------------------------

/** The text an edit opens with: the paragraphs, a blank line between each. */
export function transcriptDraft(paragraphs: readonly string[]): string {
  return paragraphs.join('\n\n');
}

/** One paragraph per non-empty line, trimmed — what both apps save, and exactly the
 *  desktop's `set_memo_transcript_core` split. */
export function editedParagraphs(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);
}

/** Whether saving `text` would change the transcript. An empty edit is never saveable:
 *  a transcript can be corrected, not deleted. */
export function canSaveTranscript(paragraphs: readonly string[], text: string): boolean {
  const next = editedParagraphs(text);
  if (next.length === 0) return false;
  return next.length !== paragraphs.length || next.some((p, i) => p !== paragraphs[i]);
}

/** The Tiptap document an edit is saved as: one paragraph per entry. The phone writes it
 *  itself; the desktop's Rust builds the same shape (`jobs::wrap_paragraphs`). */
export function paragraphsDoc(paragraphs: readonly string[]): string {
  return JSON.stringify({
    type: 'doc',
    content: paragraphs.map((text) => ({ type: 'paragraph', content: [{ type: 'text', text }] })),
  });
}

// --- Lines you can tap (ADR-0054) ---------------------------------------------------

const squash = (s: string) => s.split(/\s+/).filter(Boolean).join(' ');

/**
 * The lines to draw for a transcript: its segments, when it has them and their texts are
 * exactly its words (whitespace aside) — the invariant every writer keeps. Anything else
 * (no segments, an older desktop, segments that don't match) is `null`, and the screen
 * draws the paragraphs with nothing to tap, rather than seek to the wrong place.
 */
export function transcriptLines(
  paragraphs: readonly string[],
  segments: readonly TranscriptSegment[] | null | undefined,
): TranscriptSegment[] | null {
  if (!segments || segments.length === 0) return null;
  const words = squash(paragraphs.join(' '));
  const timed = squash(segments.map((s) => s.text).join(' '));
  if (words === '' || words !== timed) return null;
  return segments.map((s) => ({ ...s, text: s.text.trim() }));
}

/** The line playing at `positionMs`: the last one starting at or before it. */
export function activeLineIndex(lines: readonly TranscriptSegment[], positionMs: number): number {
  let found = -1;
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].startMs <= positionMs) found = i;
    else break;
  }
  return found;
}

// --- A search's words (v0.31.31) ----------------------------------------------------

/** Lowercase, accents removed — FTS5's `unicode61` tokenizer folds the same way. The`n *  Unicode-property patterns are built on first use, not as literals at module load: this`n *  file is part of the phone's bundle, which never calls these. */
function fold(s: string): string {
  return s.normalize('NFD').replace(new RegExp('\\p{M}+', 'gu'), '').toLowerCase();
}

export interface MarkedPiece {
  text: string;
  mark: boolean;
}

/**
 * `text` cut into pieces, the words a search matched marked. A word is a run of letters
 * and digits (the tokenizer's unit); it is marked when it equals a term, or starts with
 * a `prefix` term. The pieces join back to `text` exactly.
 */
export function markTerms(text: string, terms: readonly MatchTerm[] | null | undefined): MarkedPiece[] {
  if (!terms || terms.length === 0 || text === '') return text === '' ? [] : [{ text, mark: false }];
  const folded = terms.map((t) => ({ text: fold(t.text), prefix: t.prefix })).filter((t) => t.text !== '');
  const out: MarkedPiece[] = [];
  const push = (piece: string, mark: boolean) => {
    if (piece === '') return;
    const last = out[out.length - 1];
    if (last && last.mark === mark) last.text += piece;
    else out.push({ text: piece, mark });
  };
  const re = new RegExp('[\\p{L}\\p{N}]+', 'gu');
  let at = 0;
  for (const m of text.matchAll(re)) {
    const start = m.index ?? 0;
    push(text.slice(at, start), false);
    const word = fold(m[0]);
    const hit = folded.some((t) => (t.prefix ? word.startsWith(t.text) : word === t.text));
    push(m[0], hit);
    at = start + m[0].length;
  }
  push(text.slice(at), false);
  return out;
}
