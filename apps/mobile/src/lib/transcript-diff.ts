// v0.31.10 (ADR-0049) — how much the desktop's transcript changed the phone's draft.
//
// A short memo's phone transcript is a draft; the desktop re-transcribes it on the full
// Whisper window and its text replaces the draft quietly. Diagnostics records how many
// words it changed, so how often drafts were wrong stays measurable after the fact.
//
// Pure, no native imports, so jest can pin it (`db/queries.ts` calls it on a pull).

import type { TranscriptBy } from '@tesseract/shared';

/** Lower-case words, punctuation dropped: "Buy milk." and "buy milk" are the same two
 *  words, so a changed full stop or capital is not counted as a changed word. */
export function transcriptWords(text: string | null): string[] {
  if (!text) return [];
  const normalised = text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
  return normalised === '' ? [] : normalised.split(' ');
}

/**
 * Words changed between two transcripts: the fewest words inserted, deleted or
 * replaced to turn `before` into `after` (a word-level edit distance). One wrong word
 * is 1, an invented tail word is 1, a sentence said twice and dropped is its length.
 */
export function wordsChanged(before: string | null, after: string | null): number {
  const a = transcriptWords(before);
  const b = transcriptWords(after);
  if (a.length === 0) return b.length;
  if (b.length === 0) return a.length;
  // One row of the edit-distance table at a time; transcripts are short.
  let prev: number[] = [];
  for (let j = 0; j <= b.length; j++) prev.push(j);
  for (let i = 1; i <= a.length; i++) {
    const row: number[] = [i];
    for (let j = 1; j <= b.length; j++) {
      const replace = (prev[j - 1] ?? 0) + (a[i - 1] === b[j - 1] ? 0 : 1);
      const del = (prev[j] ?? 0) + 1;
      const ins = (row[j - 1] ?? 0) + 1;
      row.push(Math.min(replace, del, ins));
    }
    prev = row;
  }
  return prev[b.length] ?? 0;
}

/** Whether a pull is replacing this phone's draft transcript with the desktop's final
 *  one: the moment Diagnostics records `wordsChanged`. A 'user' transcript, a second
 *  pull of the same desktop row, or an older desktop sending nothing is not it. */
export function desktopFinalisesDraft(
  local: TranscriptBy | null | undefined,
  incoming: TranscriptBy | null | undefined,
): boolean {
  return local === 'mobile_draft' && incoming === 'desktop';
}
