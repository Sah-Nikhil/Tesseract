/**
 * v0.40 (the user's decisions of 2026-12-23 and 24): the AI level, one meaning on both apps: which speech model
 * writes a memo, and how much it is tidied. A memo follows the level of the device that transcribed it. The
 * rules are `cleanup.ts` and the desktop's `ai::cleanup`; this is what the apps say about them. The desktop does
 * not choose a model by level yet, so its hints speak of the tidying alone.
 */
import { cleanVersion, shownTranscript, type HindiScript } from './hindi-script';
import type { TranscriptOriginal } from './schema';

export type MemoCleanup = 'fast' | 'balanced' | 'accurate';

export const DEFAULT_MEMO_CLEANUP: MemoCleanup = 'balanced';

/** The levels as setup and Settings show them: named like the phone's speed slider. */
export const MEMO_CLEANUP_OPTIONS: { value: MemoCleanup; label: string; hint: string }[] = [
  { value: 'fast', label: 'Fast', hint: 'No tidying: every word as you said it.' },
  { value: 'balanced', label: 'Balanced', hint: 'Adds full stops and capitals to Hindi memos, and spells names properly.' },
  { value: 'accurate', label: 'Accurate', hint: 'Also removes “umm” and repeats, applies spoken corrections, and adds missing full stops with AI.' },
];

/** Which memos the desktop's level is about: beside the level in Settings, and in full at first run. */
export const PHONE_HAS_ITS_LEVEL = 'Your phone has its own AI level.';
export const DESKTOP_LEVEL_SCOPE = `For memos transcribed on this computer. ${PHONE_HAS_ITS_LEVEL}`;

/** What the level does on the phone, model and tidying, in one line under its slider. */
export const PHONE_LEVEL_HINTS: Record<MemoCleanup, string> = {
  fast: 'The quickest model. Every word stays as you said it.',
  balanced: 'A more accurate model at a reasonable speed. Adds full stops, capitals and names.',
  accurate: 'The most accurate model. Also removes “umm” and applies your corrections; your desktop adds the rest after a sync.',
};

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
  if (!original || transcriptBy === 'user' || !cleanVersion(original)) return null;
  const heard = shownTranscript({ ...original, clean: null }, script).text;
  return heard === shownTranscript(original, script).text ? null : heard;
}
