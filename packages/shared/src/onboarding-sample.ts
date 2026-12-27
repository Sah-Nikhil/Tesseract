import type { MemoCleanup } from './memo-cleanup';

/**
 * v0.43: the invented memo that both apps' onboarding shows beside the AI level (shared since v0.46).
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
