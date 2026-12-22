import rules from '../romanize/hi-latin.json';

/**
 * v0.37.1 — spelling a Devanagari word the one way the romanizer's tables know it, and reading it into
 * units (consonant + vowel) with Hindi's silent vowels marked. Shared by
 * `hindi-script.ts` (the romanizer) and `romanize-loanwords.ts` (round 5's English loanwords);
 * the desktop's `ai::romanize::normalize_devanagari` is the same.
 */

export const NUKTA = '़';
export const VIRAMA = '्';
export const ANUSVARA = 'ं';
export const CANDRABINDU = 'ँ';
export const VISARGA = 'ः';

/** Precomposed nukta letters (and the three composable ones) as base + nukta, the one spelling
 *  the rules know. Unicode's normal forms already decompose U+0958–U+095F; this does it without
 *  a normaliser so the Rust copy can do exactly the same. */
const DECOMPOSE: Record<string, string> = {
  '\u0929': 'न' + NUKTA,
  '\u0931': 'र' + NUKTA,
  '\u0934': 'ळ' + NUKTA,
  '\u0958': 'क' + NUKTA,
  '\u0959': 'ख' + NUKTA,
  '\u095A': 'ग' + NUKTA,
  '\u095B': 'ज' + NUKTA,
  '\u095C': 'ड' + NUKTA,
  '\u095D': 'ढ' + NUKTA,
  '\u095E': 'फ' + NUKTA,
  '\u095F': 'य' + NUKTA,
};

/** One word, spelled the way the rules expect: nukta letters decomposed, joiners dropped, a
 *  repeated nasal sign kept once ("हैंं" is "हैं"). */
export function normalizeDevanagari(word: string): string {
  let out = '';
  for (const ch of word) {
    if (ch === '\u200C' || ch === '\u200D') continue;
    // Fix round 1 (S9): Om is the vowel O with a closing m, so it romanizes inside a word too
    // ("\u0950\u0915\u093E\u0930" is "omkar"), not only on its own.
    const piece = ch === '\u0950' ? '\u0913\u092E\u094D' : DECOMPOSE[ch] ?? ch;
    const last = out.slice(-1);
    if ((piece === ANUSVARA || piece === CANDRABINDU) && (last === ANUSVARA || last === CANDRABINDU)) continue;
    out += piece;
  }
  return out;
}

// --- Units (moved here from hindi-script.ts in round 5, unchanged but for `raw`) -------

export type VowelCode = 'a' | 'A' | 'i' | 'I' | 'u' | 'U' | 'R' | 'e' | 'E' | 'o' | 'O';

export const CONSONANTS: Record<string, string> = rules.consonants;
const VOWELS = rules.vowels as Record<string, VowelCode>;
const MATRAS = rules.matras as Record<string, VowelCode>;
const KEEP_FINAL = new Set(rules.keepFinalAAfterCluster);

export interface Unit {
  /** The consonant as the rules spell it (base, or base + nukta); null for an independent vowel. */
  c: string | null;
  /** The vowel; null once deleted (schwa) or after a virama. */
  v: VowelCode | null;
  inherent: boolean;
  virama: boolean;
  nasal: 'anusvara' | 'candrabindu' | null;
  visarga: boolean;
  /** Round 5: the vowel sign or letter as written (ॉ and ो are both "o" to the rules, not to the
   *  loanword matcher); null for the inherent vowel. */
  raw: string | null;
}

export function parse(word: string): Unit[] {
  const units: Unit[] = [];
  const chars = [...word];
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i];
    const last = units[units.length - 1];
    if (CONSONANTS[ch] !== undefined) {
      const c = chars[i + 1] === NUKTA && CONSONANTS[ch + NUKTA] !== undefined ? ch + NUKTA : ch;
      if (c.length > 1) i++;
      units.push({ c, v: 'a', inherent: true, virama: false, nasal: null, visarga: false, raw: null });
    } else if (MATRAS[ch] !== undefined) {
      if (last && last.c !== null && last.inherent && !last.virama) {
        last.v = MATRAS[ch];
        last.inherent = false;
        last.raw = ch;
      } else {
        units.push({ c: null, v: MATRAS[ch], inherent: false, virama: false, nasal: null, visarga: false, raw: ch });
      }
    } else if (VOWELS[ch] !== undefined) {
      units.push({ c: null, v: VOWELS[ch], inherent: false, virama: false, nasal: null, visarga: false, raw: ch });
    } else if (ch === VIRAMA) {
      if (last && last.c !== null) {
        last.virama = true;
        last.v = null;
        last.inherent = false;
      }
    } else if (ch === ANUSVARA || ch === CANDRABINDU) {
      if (last) last.nasal = ch === ANUSVARA ? 'anusvara' : 'candrabindu';
    } else if (ch === VISARGA) {
      if (last) last.visarga = true;
    }
    // Anything else (a stray nukta, an unknown sign) is skipped.
  }
  return units;
}

/** Hindi drops the inherent "a" where speech does: at the end of a word, and between two
 *  consonants when a vowel comes before and a full vowel after (V C a C V), scanned right to left
 *  so two neighbouring vowels are never both dropped. */
export function deleteSchwas(units: Unit[]): void {
  const n = units.length;
  const droppable = (u: Unit) => u.c !== null && u.inherent && u.v === 'a' && u.nasal === null && !u.visarga;
  if (n > 1 && droppable(units[n - 1])) {
    const last = units[n - 1];
    const prev = units[n - 2];
    const base = (last.c as string)[0];
    const keep = (prev.virama && KEEP_FINAL.has(base)) || (base === 'य' && (prev.v === 'i' || prev.v === 'I'));
    if (!keep) last.v = null;
  }
  for (let i = n - 2; i >= 1; i--) {
    const u = units[i];
    if (!droppable(u)) continue;
    const prev = units[i - 1];
    const next = units[i + 1];
    if (prev.v === null) continue;
    if (next.c === null || next.v === null) continue;
    u.v = null;
  }
}
