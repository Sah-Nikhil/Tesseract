import { desktopFinalisesDraft, transcriptWords, wordsChanged } from './transcript-diff';

// No array destructuring / spread in this file (see ai/pipelineTimings.test.ts).

describe('v0_31_10 transcriptWords', () => {
  test('v0_31_10 lower-cases and drops punctuation and extra spaces', () => {
    expect(transcriptWords('  Buy milk.  Then, CALL Sam! ').join(' ')).toBe('buy milk then call sam');
  });

  test('v0_31_10 has no words for empty text', () => {
    expect(transcriptWords(null)).toHaveLength(0);
    expect(transcriptWords('')).toHaveLength(0);
    expect(transcriptWords(' ... ')).toHaveLength(0);
  });
});

describe('v0_31_10 wordsChanged', () => {
  test('v0_31_10 is 0 when only case and punctuation differ', () => {
    expect(wordsChanged('Queue growth test. Water the fern.', 'queue growth test, water the fern')).toBe(0);
  });

  test('v0_31_10 counts a replaced word once', () => {
    expect(wordsChanged('Short chair test.', 'Short share test.')).toBe(1);
  });

  test('v0_31_10 counts an invented tail word once', () => {
    expect(wordsChanged('Water the fern. Please.', 'Water the fern.')).toBe(1);
  });

  test('v0_31_10 counts a repeated sentence the desktop dropped by its length', () => {
    expect(
      wordsChanged(
        'Short chair test. Pick up the dry cleaning on Friday. Short chair test.',
        'Short chair test. Pick up the dry cleaning on Friday.',
      ),
    ).toBe(3);
  });

  test('v0_31_10 counts a whole wrong transcript word by word', () => {
    // The 2026-09-30 case: "I'm going to go." for "Queue growth test. Water the fern."
    expect(wordsChanged("I'm going to go.", 'Queue growth test. Water the fern.')).toBe(6);
  });

  test('v0_31_10 counts every word when one side is empty', () => {
    expect(wordsChanged(null, 'Water the fern.')).toBe(3);
    expect(wordsChanged('Water the fern.', '')).toBe(3);
    expect(wordsChanged(null, null)).toBe(0);
  });
});

describe('v0_31_10 desktopFinalisesDraft', () => {
  test('v0_31_10 only a desktop transcript arriving over a phone draft', () => {
    expect(desktopFinalisesDraft('mobile_draft', 'desktop')).toBe(true);
    expect(desktopFinalisesDraft('desktop', 'desktop')).toBe(false);
    expect(desktopFinalisesDraft(null, 'desktop')).toBe(false);
    expect(desktopFinalisesDraft('mobile_draft', 'mobile_draft')).toBe(false);
    expect(desktopFinalisesDraft('mobile_draft', undefined)).toBe(false);
    expect(desktopFinalisesDraft('mobile_draft', 'user')).toBe(false);
  });
});
