import type { MemoCleanup } from './memo-cleanup';

/** v0.43: the invented things both apps' onboarding shows. One story, a trip, runs through every demo. */
export const MEMO_TITLE = 'Goa trip: night train and beach house';
export const MEMO_SUMMARY = 'Night train to Goa on Thursday. Check the beach house with Meera.';
export const MEMO_CLEAN = 'For the Goa trip we should take the night train on Thursday, and ask Meera about the beach house.';
export const NEW_NOTE = 'Ask Meera for the beach house keys';

/**
 * v0.43: the memo beside the AI level (shared since v0.46).
 * The same recording at each level: `+word` was changed by the level, `-word` is left out by it.
 */
export const MEMO_HEARD =
  'umm so for the goa trip we should take the night train on friday no sorry thursday and and ask meera about the beach house';

export const MEMO_AT: Record<MemoCleanup, string> = {
  fast: MEMO_HEARD,
  balanced:
    '+Umm, so for the +Goa trip we should take the night train on +Friday, no +sorry, +Thursday, and and ask +Meera about the beach +house.',
  accurate:
    '-umm -so +For the +Goa trip we should take the night train on -friday -no -sorry +Thursday, and -and ask +Meera about the beach +house.',
};
