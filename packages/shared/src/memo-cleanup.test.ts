import { describe, expect, test } from 'bun:test';
import { MEMO_CLEANUP_OPTIONS, heardTranscript, memoCleanupHint, parseMemoCleanup } from './memo-cleanup';

describe('v0_40 the clean-up levels', () => {
  test('v0_40 three levels named as on the phone, Balanced when nothing was chosen', () => {
    expect(MEMO_CLEANUP_OPTIONS.map((o) => o.label)).toEqual(['Fast', 'Balanced', 'Accurate']);
    expect([parseMemoCleanup(undefined), parseMemoCleanup('both'), parseMemoCleanup('fast')]).toEqual(['balanced', 'balanced', 'fast']);
    for (const o of MEMO_CLEANUP_OPTIONS) expect(memoCleanupHint(o.value)).toBe(o.hint);
  });

  test('v0_40 the words as heard are offered only when the memo shows other ones', () => {
    const text = 'umm मैं कल जाऊंगा';
    const clean = { words: ['', 'मैं', 'कल', 'जाऊंगा।'] };
    expect(heardTranscript({ text, segments: null, clean }, 'latin', 'desktop')).toBe('Umm main kal jaunga');
    expect(heardTranscript({ text, segments: null, clean }, 'devanagari', 'desktop')).toBe(text);
    expect(heardTranscript({ text, segments: null, clean }, 'latin', 'user')).toBeNull();
    expect(heardTranscript({ text, segments: null }, 'latin', 'desktop')).toBeNull();
    expect(heardTranscript({ text, segments: null, clean: { words: text.split(' ') } }, 'latin', 'desktop')).toBeNull();
    expect(heardTranscript(null, 'latin', 'desktop')).toBeNull();
  });
});
