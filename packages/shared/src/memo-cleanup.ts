/**
 * v0.40 (the user's decisions of 2026-12-23): how much a Hindi memo the desktop transcribes is cleaned
 * up. The rules are the desktop's (`ai::cleanup`, `memo_cleanup`); this is what both apps say about it.
 */
import { cleanVersion, hasDevanagari, shownTranscript, type HindiScript } from './hindi-script';
import type { TranscriptOriginal } from './schema';

export type MemoCleanup = 'fast' | 'balanced' | 'accurate';

export const DEFAULT_MEMO_CLEANUP: MemoCleanup = 'balanced';

/** The levels as setup and Settings show them: named like the phone's speed slider. */
export const MEMO_CLEANUP_OPTIONS: { value: MemoCleanup; label: string; hint: string }[] = [
  { value: 'fast', label: 'Fast', hint: 'No clean-up: every word as you said it.' },
  { value: 'balanced', label: 'Balanced', hint: 'Adds full stops and capitals, and spells names properly.' },
  { value: 'accurate', label: 'Accurate', hint: 'Also removes “umm” and repeats, and applies corrections you make while speaking.' },
];

export function parseMemoCleanup(raw: unknown): MemoCleanup {
  return MEMO_CLEANUP_OPTIONS.find((o) => o.value === raw)?.value ?? DEFAULT_MEMO_CLEANUP;
}

export function memoCleanupHint(level: MemoCleanup): string {
  return MEMO_CLEANUP_OPTIONS.find((o) => o.value === level)!.hint;
}

export const SHOW_AS_HEARD = 'As heard';
export const SHOW_CLEANED = 'Cleaned up';

/** The memo's words as heard, in the chosen script, when the memo shows a clean version of them;
 *  null when there is nothing else to show (no clean version, the same words, or the user's edit). */
export function heardTranscript(
  original: TranscriptOriginal | null | undefined,
  script: HindiScript,
  transcriptBy: string | null | undefined,
): string | null {
  if (!original || transcriptBy === 'user' || !hasDevanagari(original.text) || !cleanVersion(original)) return null;
  const heard = shownTranscript({ ...original, clean: null }, script).text;
  return heard === shownTranscript(original, script).text ? null : heard;
}
