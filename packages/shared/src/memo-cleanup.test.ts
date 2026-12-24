import { describe, expect, test } from 'bun:test';
import { MEMO_CLEANUP_OPTIONS, PHONE_LEVEL_HINTS, heardTranscript, memoCleanupHint, parseMemoCleanup } from './memo-cleanup';

describe('v0_40 the clean-up levels', () => {
  test('v0_40 three levels named as on the phone, Balanced when nothing was chosen', () => {
    expect(MEMO_CLEANUP_OPTIONS.map((o) => o.label)).toEqual(['Fast', 'Balanced', 'Accurate']);
    expect([parseMemoCleanup(undefined), parseMemoCleanup('both'), parseMemoCleanup('fast')]).toEqual(['balanced', 'balanced', 'fast']);
    for (const o of MEMO_CLEANUP_OPTIONS) expect(memoCleanupHint(o.value)).toBe(o.hint);
  });

  test('v0_40 the phone names the same levels and says that the desktop finishes Accurate', () => {
    expect(Object.keys(PHONE_LEVEL_HINTS)).toEqual(MEMO_CLEANUP_OPTIONS.map((o) => o.value));
    expect(Object.keys(PHONE_LEVEL_HINTS).filter((l) => PHONE_LEVEL_HINTS[l as 'fast'].includes('desktop'))).toEqual(['accurate']);
    // No level names a model (the user's decision of 2026-12-24).
    for (const hint of Object.values(PHONE_LEVEL_HINTS)) expect(hint).not.toMatch(/whisper|sravaani|nemotron|parakeet|qwen/i);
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
