import { describe, expect, it } from 'bun:test';

import { ggufLanguages, nativeSpeechLanguage, transcribeCppHintLanguage } from './speech-language-hint';

// Nemotron 3.5's and SraVaani's `general.languages`, as their GGUFs list them (read from the
// files the lab pinned; `scripts/lib/gguf-languages.test.ts` reads the real headers).
const NEMOTRON = ['en-US', 'en-GB', 'es-US', 'es-ES', 'fr-FR', 'fr-CA', 'it-IT', 'pt-BR', 'pt-PT', 'nl-NL', 'de-DE', 'tr-TR', 'ru-RU', 'ar-AR', 'hi-IN', 'ja-JP'];
const SRAVAANI = ['as', 'bn', 'gu', 'hi', 'kn', 'ml', 'mr', 'ne', 'or', 'pa', 'sa', 'sd', 'ta', 'te', 'en'];

describe('v0_37 nativeSpeechLanguage: the memo code in the model’s own spelling', () => {
  it('a bare code becomes the first regional tag with that primary subtag', () => {
    expect(nativeSpeechLanguage(NEMOTRON, 'hi')).toBe('hi-IN');
    expect(nativeSpeechLanguage(NEMOTRON, 'en')).toBe('en-US'); // en-US is listed before en-GB
    expect(nativeSpeechLanguage(NEMOTRON, 'de')).toBe('de-DE');
    expect(nativeSpeechLanguage(NEMOTRON, 'pt')).toBe('pt-BR');
  });

  it('an exact entry wins, then case and _ vs - are ignored', () => {
    expect(nativeSpeechLanguage(SRAVAANI, 'hi')).toBe('hi');
    expect(nativeSpeechLanguage(NEMOTRON, 'en-GB')).toBe('en-GB');
    expect(nativeSpeechLanguage(NEMOTRON, 'en_gb')).toBe('en-GB');
    expect(nativeSpeechLanguage(['EN', 'en-US'], 'en')).toBe('EN');
  });

  it('a regional code never falls back to another region; no match sends the code unchanged', () => {
    expect(nativeSpeechLanguage(NEMOTRON, 'en-IN')).toBe('en-IN');
    expect(nativeSpeechLanguage(NEMOTRON, 'zz')).toBe('zz');
    expect(nativeSpeechLanguage([], 'hi')).toBe('hi');
  });

  it("'auto' is no hint", () => {
    expect(nativeSpeechLanguage(NEMOTRON, 'auto')).toBeUndefined();
  });
});

describe('v0_37 transcribeCppHintLanguage: what reaches the module', () => {
  it("'native' translates; 'none' and several languages send nothing", () => {
    expect(transcribeCppHintLanguage('hi', 'native', NEMOTRON)).toBe('hi-IN');
    expect(transcribeCppHintLanguage('hi', 'none', NEMOTRON)).toBeUndefined();
    expect(transcribeCppHintLanguage('auto', 'native', NEMOTRON)).toBeUndefined();
    expect(transcribeCppHintLanguage('', 'native', NEMOTRON)).toBeUndefined();
    expect(transcribeCppHintLanguage(undefined, 'native', NEMOTRON)).toBeUndefined();
  });

  it("'native' with an unreadable list sends the code unchanged (the behaviour before the setting)", () => {
    expect(transcribeCppHintLanguage('hi', 'native', null)).toBe('hi');
  });
});

// --- A minimal GGUF writer, for the parser's edge cases only --------------------------------

type Kv = [key: string, type: number, value: Uint8Array];
const u32 = (n: number) => {
  const b = new Uint8Array(4);
  new DataView(b.buffer).setUint32(0, n, true);
  return b;
};
const u64 = (n: number) => {
  const b = new Uint8Array(8);
  const v = new DataView(b.buffer);
  v.setUint32(0, n % 2 ** 32, true);
  v.setUint32(4, Math.floor(n / 2 ** 32), true);
  return b;
};
const cat = (...parts: Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((a, p) => a + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
};
const gstr = (s: string) => {
  const bytes = new TextEncoder().encode(s);
  return cat(u64(bytes.length), bytes);
};
const strArray = (xs: string[]) => cat(u32(8), u64(xs.length), ...xs.map(gstr));
function gguf(kvs: Kv[], version = 3): Uint8Array {
  return cat(
    new TextEncoder().encode('GGUF'),
    u32(version),
    u64(0),
    u64(kvs.length),
    ...kvs.map(([k, t, v]) => cat(gstr(k), u32(t), v)),
  );
}

describe('v0_37 ggufLanguages: general.languages from a GGUF header', () => {
  it('skips every value type before the key', () => {
    const head = gguf([
      ['general.architecture', 8, gstr('parakeet')],
      ['a.u8', 0, new Uint8Array([1])],
      ['a.i16', 3, new Uint8Array([1, 2])],
      ['a.f32', 6, u32(0)],
      ['a.bool', 7, new Uint8Array([1])],
      ['a.u64', 10, u64(5)],
      ['a.f64', 12, cat(u32(0), u32(0))],
      ['a.u32s', 9, cat(u32(4), u64(3), u32(1), u32(2), u32(3))],
      ['a.strs', 9, strArray(['x', 'yy'])],
      ['a.nested', 9, cat(u32(9), u64(1), strArray(['deep']))],
      ['general.languages', 9, strArray(['en-US', 'hi-IN'])],
      ['after', 8, gstr('ignored')],
    ]);
    expect(ggufLanguages(head)).toEqual(['en-US', 'hi-IN']);
  });

  it('decodes UTF-8 entries', () => {
    expect(ggufLanguages(gguf([['general.languages', 9, strArray(['français', '中文', '𝄞'])]]))).toEqual(['français', '中文', '𝄞']);
  });

  it('null when the key is missing, the bytes end first, or the value is not a string array', () => {
    expect(ggufLanguages(gguf([['general.name', 8, gstr('x')]]))).toBeNull();
    const full = gguf([['general.languages', 9, strArray(['en', 'hi'])]]);
    expect(ggufLanguages(full.subarray(0, full.length - 1))).toBeNull();
    expect(ggufLanguages(gguf([['general.languages', 8, gstr('en')]]))).toBeNull();
    expect(ggufLanguages(gguf([['general.languages', 9, cat(u32(4), u64(1), u32(7))]]))).toBeNull();
    // An unknown type before the key: the rest cannot be walked.
    expect(ggufLanguages(gguf([['weird', 99, new Uint8Array(4)], ['general.languages', 9, strArray(['en'])]]))).toBeNull();
  });

  it('null for bytes that are not a GGUF v2+', () => {
    expect(ggufLanguages(new Uint8Array(0))).toBeNull();
    expect(ggufLanguages(new TextEncoder().encode('RIFF....WAVEfmt ................'))).toBeNull();
    expect(ggufLanguages(gguf([['general.languages', 9, strArray(['en'])]], 1))).toBeNull();
  });

  it('reads a view into a larger buffer (a file read lands at an offset)', () => {
    const head = gguf([['general.languages', 9, strArray(['hi'])]]);
    const big = new Uint8Array(head.length + 7);
    big.set(head, 7);
    expect(ggufLanguages(big.subarray(7))).toEqual(['hi']);
  });
});
