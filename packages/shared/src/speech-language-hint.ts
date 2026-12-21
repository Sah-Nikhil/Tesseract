// v0.37 (2026-12-10): how a memo's language reaches a transcribe.cpp model.
//
// transcribe.cpp accepts a language hint only when it equals one entry of the GGUF's
// `general.languages` byte for byte, and otherwise rejects it (the module then re-runs without a
// hint and reports `languageIgnored`). Setup stores ISO 639-1 codes (`en`, `hi`); some GGUFs
// spell theirs as regional tags: Nemotron 3.5 lists `en-US`, `en-GB`, `hi-IN`, `de-DE`, …, so
// every lab-10 Nemotron clip ran without its hint. SraVaani and Whisper list bare codes.
//
// This file reads the model's own list from its GGUF header (the module does not expose it) and
// translates the memo's code to that spelling. Whether a candidate is given the translated hint
// or none at all is its `languageHint` setting (`speech-setup.ts`), chosen per language from
// measurements, because a hint can make a model better or worse.
//
// Pure, no platform imports: the phone reads the header bytes (`expo-file-system`) and hands
// them here; bun and jest test it.

import type { TranscribeCppLanguageHint } from './speech-setup';

/**
 * The model's own spelling of `language`, from its advertised list (T3 Code's
 * `nativeSpeechLanguage`, apps/server/src/speech/nativeLanguage.ts). In order: the exact entry;
 * an entry equal ignoring case and `_` vs `-`; for a bare code, the first entry whose primary
 * subtag matches (`hi` → `hi-IN`, `en` → `en-US` before `en-GB`). No match, or an empty list:
 * the code unchanged, so the module still decides (and reports `languageIgnored` when it
 * rejects it). `'auto'` means no hint: undefined.
 */
export function nativeSpeechLanguage(advertised: readonly string[], language: string): string | undefined {
  if (language === 'auto') return undefined;
  const tag = (value: string) => value.toLowerCase().replace(/_/g, '-');
  const wanted = tag(language);
  return (
    advertised.find((entry) => entry === language) ??
    advertised.find((entry) => tag(entry) === wanted) ??
    (wanted.includes('-') ? undefined : advertised.find((entry) => tag(entry).split('-', 1)[0] === wanted)) ??
    language
  );
}

/**
 * The exact string handed to the module as the language hint, or undefined for no hint:
 * - `language` 'auto' or empty (several chosen languages): no hint, whatever the mode;
 * - mode `'none'`: no hint;
 * - mode `'native'`: `nativeSpeechLanguage(advertised, language)`; an unreadable list (null)
 *   sends the code unchanged, as before this setting existed.
 */
export function transcribeCppHintLanguage(
  language: string | null | undefined,
  mode: TranscribeCppLanguageHint,
  advertised: readonly string[] | null,
): string | undefined {
  if (!language || language === 'auto' || mode === 'none') return undefined;
  return nativeSpeechLanguage(advertised ?? [], language);
}

/** How many bytes of a GGUF to read for `ggufLanguages`. `general.*` keys come first in every
 *  file converted so far (`general.languages` ends before byte 1,700 in Nemotron, SraVaani,
 *  Parakeet v3 and Whisper large-v3-turbo); the tokenizer arrays that follow are large. */
export const GGUF_LANGUAGES_HEAD_BYTES = 64 * 1024;

const GGUF_MAGIC = [0x47, 0x47, 0x55, 0x46]; // "GGUF"
/** Fixed sizes of GGUF's scalar value types (gguf.h `gguf_type`). */
const SCALAR_BYTES: Readonly<Record<number, number>> = { 0: 1, 1: 1, 2: 2, 3: 2, 4: 4, 5: 4, 6: 4, 7: 1, 10: 8, 11: 8, 12: 8 };
const TYPE_STRING = 8;
const TYPE_ARRAY = 9;

/** A short read: the key was not within the bytes given. */
class Truncated extends Error {}

function utf8(bytes: Uint8Array): string {
  // Hand-rolled so it runs on Hermes without TextDecoder; invalid sequences become U+FFFD.
  let out = '';
  let i = 0;
  while (i < bytes.length) {
    const b = bytes[i] ?? 0;
    if (b < 0x80) {
      out += String.fromCharCode(b);
      i += 1;
      continue;
    }
    // Continuation bytes after a lead byte: 110xxxxx → 1, 1110xxxx → 2, 11110xxx → 3.
    const extra = b >= 0xc0 && b < 0xe0 ? 1 : b >= 0xe0 && b < 0xf0 ? 2 : b >= 0xf0 && b < 0xf8 ? 3 : 0;
    let cp = extra === 1 ? b & 0x1f : extra === 2 ? b & 0x0f : b & 0x07;
    let ok = extra > 0;
    for (let k = 1; ok && k <= extra; k++) {
      const c = bytes[i + k];
      if (c === undefined || (c & 0xc0) !== 0x80) ok = false;
      else cp = (cp << 6) | (c & 0x3f);
    }
    if (!ok || cp > 0x10ffff) {
      out += '�';
      i += 1;
      continue;
    }
    out += String.fromCodePoint(cp);
    i += extra + 1;
  }
  return out;
}

/**
 * The GGUF's `general.languages` (an array of strings), read from the start of the file. Null
 * when the bytes are not a GGUF, the key is absent, it is not a string array, or it lies beyond
 * the bytes given. Never throws: the caller then sends the code unchanged.
 */
export function ggufLanguages(head: Uint8Array): string[] | null {
  try {
    if (head.length < 24 || GGUF_MAGIC.some((m, i) => head[i] !== m)) return null;
    const view = new DataView(head.buffer, head.byteOffset, head.byteLength);
    let pos = 4;
    const need = (n: number) => {
      if (pos + n > head.length) throw new Truncated();
    };
    const u32 = (): number => {
      need(4);
      const v = view.getUint32(pos, true);
      pos += 4;
      return v;
    };
    // u64 as two u32 halves (no BigInt needed); a length past 2^53 is no real file.
    const u64 = (): number => {
      const lo = u32();
      const hi = u32();
      return hi * 2 ** 32 + lo;
    };
    const str = (): string => {
      const n = u64();
      need(n);
      const s = utf8(head.subarray(pos, pos + n));
      pos += n;
      return s;
    };
    const skip = (type: number): void => {
      const fixed = SCALAR_BYTES[type];
      if (fixed !== undefined) {
        need(fixed);
        pos += fixed;
      } else if (type === TYPE_STRING) {
        const n = u64();
        need(n);
        pos += n;
      } else if (type === TYPE_ARRAY) {
        const inner = u32();
        const count = u64();
        const innerFixed = SCALAR_BYTES[inner];
        if (innerFixed !== undefined) {
          need(innerFixed * count);
          pos += innerFixed * count;
        } else {
          for (let i = 0; i < count; i++) skip(inner);
        }
      } else {
        throw new Truncated(); // unknown type: the rest cannot be walked
      }
    };

    const version = u32();
    if (version < 2) return null; // v1 used 32-bit lengths; nothing transcribe.cpp loads
    u64(); // tensor count
    const kvCount = u64();
    for (let i = 0; i < kvCount; i++) {
      const key = str();
      const type = u32();
      if (key !== 'general.languages') {
        skip(type);
        continue;
      }
      if (type !== TYPE_ARRAY) return null;
      const inner = u32();
      const count = u64();
      if (inner !== TYPE_STRING) return null;
      const out: string[] = [];
      for (let k = 0; k < count; k++) out.push(str());
      return out;
    }
    return null;
  } catch {
    return null;
  }
}
