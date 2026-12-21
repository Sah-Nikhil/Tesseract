import { speechDecodeLanguage } from '@tesseract/shared';

import { memoSpeechLanguages, pushedSpeechLanguages, speechLanguagesColumn } from './speechLanguages';

describe("v0_37 a memo's speech languages (ADR-0060)", () => {
  test('v0_37 the capture writes the choice as a clean JSON array', () => {
    expect(speechLanguagesColumn(['en'])).toBe('["en"]');
    // Display order, no repeats, unknown codes dropped: the desktop reads the same shape.
    expect(speechLanguagesColumn(['hi', 'en', 'hi', 'xx'])).toBe('["en","hi"]');
    // An empty choice is English, never an empty array the desktop would have to guess at.
    expect(speechLanguagesColumn([])).toBe('["en"]');
  });

  test('v0_37 a memo from before the column, or a damaged value, reads as English', () => {
    expect(memoSpeechLanguages(null)).toEqual(['en']);
    expect(memoSpeechLanguages(undefined)).toEqual(['en']);
    expect(memoSpeechLanguages('')).toEqual(['en']);
    expect(memoSpeechLanguages('not json')).toEqual(['en']);
    expect(memoSpeechLanguages('"hi"')).toEqual(['en']);
    expect(memoSpeechLanguages('["zz"]')).toEqual(['en']);
  });

  test('v0_37 the stored languages come back as captured and decide the decode language', () => {
    const one = memoSpeechLanguages(speechLanguagesColumn(['hi']));
    const two = memoSpeechLanguages(speechLanguagesColumn(['en', 'hi']));
    expect(one).toEqual(['hi']);
    expect(two).toEqual(['en', 'hi']);
    // One language is forced; several mean Whisper detects; an old memo stays English.
    expect(speechDecodeLanguage(one)).toBe('hi');
    expect(speechDecodeLanguage(two)).toBe('auto');
    expect(speechDecodeLanguage(memoSpeechLanguages(null))).toBe('en');
  });

  test('v0_37 the push carries a voice memo s languages and nothing else', () => {
    expect(pushedSpeechLanguages('voice_memo', '["en","hi"]')).toEqual({ speechLanguages: ['en', 'hi'] });
    expect(pushedSpeechLanguages('voice_memo', '["hi"]')).toEqual({ speechLanguages: ['hi'] });
    // A memo from before the column sends nothing: the desktop then reads English, as before,
    // and its COALESCE keeps anything it already stored.
    expect(pushedSpeechLanguages('voice_memo', null)).toEqual({});
    expect(pushedSpeechLanguages('note', '["hi"]')).toEqual({});
  });
});
