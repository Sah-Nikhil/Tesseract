/**
 * v0.37.1 round 5 (ADR-0060, the user's decision of 2026-12-12) — English words spoken inside
 * Hindi. A speech model writes them in Devanagari ("लॉयर", "बिल्ड", "रिक्वायरमेंट्स"); letter by
 * letter they come out as "loyar", "bild", "rikwayarments". When a transcript is shown in Latin
 * letters, these are written back in English ("lawyer", "build", "requirements"). The stored
 * original is never touched; this only changes the Latin view.
 *
 * Four layers, all data in `packages/shared/romanize/hi-loanwords.json` (and the English word
 * list in `en-words.json`), all read by the desktop's Rust copy (`ai::romanize`) too:
 *
 * 1. `words` — a curated table, Devanagari spelling → English (brands, short common words a
 *    phonetic match can't be trusted with: "एंड" "and", "एप" "app", "रफ" "rough").
 * 2. `hindi` — the guard: Hindi words that sound like English ones stay Hindi ("बस", "कल",
 *    "पर", "पुल"). Layers 3 and 4 never touch them.
 * 3. Acronyms — a word that spells English letter names ("जीपीटी" G-P-T) and is a known acronym.
 * 4. The phonetic match — the word's sounds are aligned with the pronunciation of each English
 *    word sharing its consonant skeleton (`en-words.json`, from the CMU Pronouncing Dictionary
 *    and SCOWL); a full match at cost ≤ `maxCost` wins, the cheapest and then most common first.
 *    Short words need more: three strong consonants, two with an English-only vowel sign (ॉ, ॅ),
 *    or one when the English word is on the `trusted` list of everyday loanwords.
 *
 * `phrases` join several Devanagari words into one English one ("चैट जीपीटी" → "ChatGPT"); see
 * `phraseAt`. Everything is deterministic and depends only on the word (or the phrase's words).
 */
import data from '../romanize/hi-loanwords.json';
import en from '../romanize/en-words.json';
import frequent from '../romanize/hi-frequent.json';
import { VIRAMA, deleteSchwas, normalizeDevanagari, parse } from './devanagari';

type Alt = [string, number];

const normalizedMap = (o: Record<string, string>) =>
  new Map(Object.entries(o).map(([k, v]) => [normalizeDevanagari(k), v]));

const CONSONANTS = normalizedMap(data.sounds.consonants);
const VOWEL_SIGNS = normalizedMap({ ...data.sounds.vowels, ...data.sounds.matras });
const PHONEMES = data.phonemes as unknown as Record<string, Alt[]>;
const KEYS: Record<string, string> = data.keys;
const STRONG = new Set([...data.strong]);
const GLIDE_AFTER = new Set([...data.glideAfter]);
const MAX_COST = data.maxCost as [number, number][];
const MAX_LEVEL = data.maxLevel as [number, number][];
/** Where each SCOWL size ends in `en-words.json` (size 0: the trusted words). */
const LEVEL_ENDS: [number, number][] = Object.entries(en.levels as Record<string, number>)
  .map(([level, end]): [number, number] => [Number(level), end])
  .sort((a, b) => a[1] - b[1]);
/** Round 13: the near match's settings (`near` in the JSON; see `nearMatch`). */
const NEAR = data.near as unknown as {
  vowelCost: number;
  finalDropCost: number;
  englishVowels: string;
  hindiVowels: string;
  finalDrop: string;
  minStrong: number;
  minStrongVowel: number;
  maxCost: [number, number][];
  maxLevel: number;
};
const NEAR_ENGLISH_VOWELS = new Set([...NEAR.englishVowels]);
const NEAR_HINDI_VOWELS = new Set([...NEAR.hindiVowels]);
const NEAR_FINAL_DROP = new Set([...NEAR.finalDrop]);
/** Which near edits an alignment may make: none (layer 4), a dropped final t or d, or that and
 *  vowel changes (words with at least `near.minStrongVowel` strong consonants). */
export type NearMode = 'off' | 'drop' | 'all';
/** A pronounced inherent vowel (or अ), and one Hindi leaves silent (`deleteSchwas`). */
const INHERENT = 'a';
const SILENT = '_';

const CURATED: Map<string, string> = normalizedMap(data.words);
const HINDI = new Set(data.hindi.map(normalizeDevanagari));
/** Hindi plural endings no English word has ("कामों", "वर्षों"): such a word is Hindi. */
const HINDI_ENDINGS = data.hindiEndings.map(normalizeDevanagari);
const TRUSTED = new Set(data.trusted);
const ACRONYMS = new Map(data.acronyms.map((a) => [a.toUpperCase(), a]));
/** Letter names, longest first, then in code-point order (the Rust copy sorts the same way). */
const LETTERS: [string, string][] = [...normalizedMap(data.letters)].sort((a, b) =>
  [...b[0]].length - [...a[0]].length || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0),
);

/** The sounds of one normalised Devanagari word, one symbol per sound (`sounds` in the JSON):
 *  consonants, vowels, `N` for a nasal sign, `a` for an inherent vowel Hindi says (and for अ)
 *  and `_` for one it leaves silent — read with the romanizer's own units and schwa rules, so
 *  "समुद्र" keeps its spoken "a" (s-a-m…) and cannot pass for "smoother". */
export function devanagariSounds(word: string): string {
  const units = parse(word);
  deleteSchwas(units);
  let out = '';
  units.forEach((u, i) => {
    if (u.c !== null) out += CONSONANTS.get(u.c) ?? '';
    if (u.inherent) {
      // A consonant's own "a" before a vowel letter is not said: the vowel letter is the
      // syllable's vowel ("सेटअप" is set-up, "वर्कआउट" work-out).
      const next = units[i + 1];
      const beforeVowelLetter = next !== undefined && next.c === null && next.raw !== null;
      out += u.v === null || beforeVowelLetter ? SILENT : INHERENT;
    } else if (u.raw !== null) {
      out += VOWEL_SIGNS.get(u.raw) ?? '';
    }
    if (u.nasal !== null) out += 'N';
  });
  return out;
}

/** The consonant skeleton both sides are indexed by: sounds through `keys`, the rest dropped,
 *  a repeated key letter kept once. */
function skeleton(symbols: string): string {
  let out = '';
  for (const s of symbols) {
    const k = KEYS[s];
    if (k !== undefined && out[out.length - 1] !== k) out += k;
  }
  return out;
}

/** A pronunciation's skeleton: each phoneme's first spelling (every spelling of a phoneme has the
 *  same skeleton; a test checks it). */
function pronunciationSkeleton(code: string): string {
  let symbols = '';
  for (const p of code) symbols += PHONEMES[p][0][0];
  return skeleton(symbols);
}

/** Whether `alt` is spelled at `sounds[i]`: a silent inherent vowel stands for "a" too. */
function spelledAt(sounds: string, i: number, alt: string): boolean {
  if (i + alt.length > sounds.length) return false;
  for (let k = 0; k < alt.length; k++) {
    const s = sounds[i + k];
    if (s !== alt[k] && !(s === SILENT && alt[k] === INHERENT)) return false;
  }
  return true;
}

/** The cheapest alignment of a word's sounds with a pronunciation, or Infinity. Skipping a
 *  silent inherent vowel costs nothing, a spoken one `schwaCost`, a doubled consonant
 *  `geminationCost`, a य written after i or e (the glide of "पीरियड" period, "प्लेयर" player)
 *  nothing; each phoneme costs the spelling used. The first and last phonemes are always spelled
 *  (no English word loses its first or last sound: "इसपर" is not "whisper", "डेट" not "data"). */
export function alignmentCost(sounds: string, code: string, near: NearMode = 'off'): number {
  const n = sounds.length;
  const m = code.length;
  const w = m + 1;
  const cost = new Array<number>((n + 1) * w).fill(Infinity);
  cost[0] = 0;
  for (let i = 0; i <= n; i++) {
    for (let j = 0; j <= m; j++) {
      const c = cost[i * w + j];
      if (c === Infinity) continue;
      if (near !== 'off' && j < m) {
        // Round 13, the near match (`nearMatch`): an English vowel heard as another vowel
        // ("रिक्वार्मेंट्स", requirements with "aa" for "ai-er"), and a final t or d left unsaid
        // ("क्लाइन", client). Consonants still have to match exactly.
        if (near === 'all' && NEAR_ENGLISH_VOWELS.has(code[j]) && i < n && NEAR_HINDI_VOWELS.has(sounds[i])) {
          const k = (i + 1) * w + j + 1;
          if (c + NEAR.vowelCost < cost[k]) cost[k] = c + NEAR.vowelCost;
        }
        // The dropped t or d must close a consonant cluster ("klain(t)"), as Indian English drops it.
        const cluster = j > 0 && !NEAR_ENGLISH_VOWELS.has(code[j - 1]) && code[j - 1] !== 'R';
        if (j === m - 1 && cluster && NEAR_FINAL_DROP.has(code[j]) && c + NEAR.finalDropCost < cost[i * w + j + 1]) {
          cost[i * w + j + 1] = c + NEAR.finalDropCost;
        }
      }
      if (i < n) {
        const skip = sounds[i] === SILENT ? 0 : sounds[i] === INHERENT ? data.schwaCost : Infinity;
        if (c + skip < cost[(i + 1) * w + j]) cost[(i + 1) * w + j] = c + skip;
        if (sounds[i] === 'y' && i > 0 && GLIDE_AFTER.has(sounds[i - 1]) && c < cost[(i + 1) * w + j]) {
          cost[(i + 1) * w + j] = c;
        }
        if (i > 0 && STRONG.has(sounds[i]) && sounds[i] === sounds[i - 1]) {
          const g = c + data.geminationCost;
          if (g < cost[(i + 1) * w + j]) cost[(i + 1) * w + j] = g;
        }
      }
      if (j < m) {
        for (const [alt, ac] of PHONEMES[code[j]]) {
          if (alt === '' && (j === 0 || j === m - 1)) continue;
          if (spelledAt(sounds, i, alt)) {
            const k = (i + alt.length) * w + j + 1;
            if (c + ac < cost[k]) cost[k] = c + ac;
          }
        }
      }
    }
  }
  return cost[n * w + m];
}

interface Lexicon {
  words: string[];
  prons: string[][];
  bySkeleton: Map<string, number[]>;
}

let lexicon: Lexicon | null = null;

/** Built on first use: about 40,000 words, indexed by skeleton. */
function getLexicon(): Lexicon {
  if (lexicon) return lexicon;
  const words: string[] = [];
  const prons: string[][] = [];
  const bySkeleton = new Map<string, number[]>();
  for (const line of en.words) {
    const [word, ...codes] = line.split(' ');
    const idx = words.length;
    words.push(word);
    prons.push(codes);
    const seen = new Set<string>();
    for (const code of codes) {
      const key = pronunciationSkeleton(code);
      if (seen.has(key)) continue;
      seen.add(key);
      const list = bySkeleton.get(key);
      if (list) list.push(idx);
      else bySkeleton.set(key, [idx]);
    }
  }
  lexicon = { words, prons, bySkeleton };
  return lexicon;
}

/** How common an English word is: its SCOWL size (10 most common … 50), 0 for a trusted word. */
function levelOf(idx: number): number {
  for (const [level, end] of LEVEL_ENDS) if (idx < end) return level;
  return Infinity;
}

/** The largest value of a `[strong consonants, value]` table that `strong` reaches, else `fallback`. */
function byStrong(table: readonly [number, number][], strong: number, fallback: number): number {
  let v = fallback;
  for (const [min, value] of table) if (strong >= min) v = value;
  return v;
}

let frequentHindi: Set<string> | null = null;

/** Round 7 (review S2): whether a word is a common Hindi word (`hi-frequent.json`, ~12,000 words
 *  from a Hindi frequency list). Built on first use. */
export function isFrequentHindi(word: string): boolean {
  frequentHindi ??= new Set((frequent as { words: string[] }).words);
  return frequentHindi.has(word);
}

/** Round 7 (review S2): a common Hindi word is never matched to an English sound-alike ("कलम" is
 *  not "column", "निडर" not "neither", "मटर" not "mutter"), unless the evidence that it is the
 *  English word is strong (`frequentGuard`): the English word is an everyday loanword on the
 *  trusted list ("फोन" phone), or the spelling has an English-only vowel sign (ॉ, ॅ). The
 *  curated table, acronyms and phrases come first and are never guarded. */
function frequentGuarded(word: string, trusted: boolean, marked: boolean, strong: number): boolean {
  const g = data.frequentGuard;
  if (!isFrequentHindi(word)) return false;
  if (g.exceptTrusted && trusted) return false;
  if (g.exceptMarked && marked) return false;
  return strong < g.exceptStrongAtLeast;
}

/** Layer 4: the English word a Devanagari word spells out, if one matches well enough: a
 *  word with few strong consonants must match exactly (`maxCost`) and, unless trusted, be a
 *  common English word (`maxLevel`), since short words collide with Hindi most. */
export function phoneticMatch(word: string): string | null {
  const sounds = devanagariSounds(word);
  // Strong consonants, a doubled one counted once ("सम्मान" has three: s, m, n).
  let strong = 0;
  let previous = '';
  for (const s of sounds) {
    if (STRONG.has(s) && s !== previous) strong++;
    previous = s;
  }
  const marked = data.markers.some((m) => word.includes(m));
  const lex = getLexicon();
  const candidates = lex.bySkeleton.get(skeleton(sounds));
  if (!candidates) return null;
  let best: string | null = null;
  let bestRank: [number, number, number] | null = null;
  for (const idx of candidates) {
    const english = lex.words[idx];
    const trusted = TRUSTED.has(english);
    if (frequentGuarded(word, trusted, marked, strong)) continue;
    const need = trusted ? data.minStrongTrusted : marked ? data.minStrongWithMarker : data.minStrong;
    if (strong < need) continue;
    let cost = Infinity;
    for (const code of lex.prons[idx]) cost = Math.min(cost, alignmentCost(sounds, code));
    if (cost > byStrong(MAX_COST, strong, trusted ? data.maxCostShortTrusted : 0)) continue;
    if (!trusted && levelOf(idx) > byStrong(MAX_LEVEL, strong, MAX_LEVEL[0][1])) continue;
    const rank: [number, number, number] = [cost, trusted ? 0 : 1, idx];
    if (
      bestRank === null ||
      rank[0] < bestRank[0] ||
      (rank[0] === bestRank[0] && (rank[1] < bestRank[1] || (rank[1] === bestRank[1] && rank[2] < bestRank[2])))
    ) {
      best = english;
      bestRank = rank;
    }
  }
  return best;
}

/**
 * Layer 5 (round 13, the user's decision of 2026-12-16): the near match, for an English word the
 * recognizer spelled loosely ("क्लाइन" client, "रिक्वार्मेंट्स" requirements). Tried only when
 * layers 1–4 found nothing. The alignment may hear one English vowel as another
 * (`near.vowelCost` each) and drop a final t or d (`near.finalDropCost`); consonants must match
 * exactly. It is stricter than layer 4 everywhere else:
 * - never a common Hindi word (`hi-frequent.json`), whatever the evidence;
 * - at least `near.minStrong` strong consonants;
 * - total cost within `near.maxCost` for the word's strength;
 * - the English word is trusted or among the most common (`near.maxLevel`);
 * - exactly one English word at the best cost: a tie is a guess, so nothing changes.
 * Vowel changes need `near.minStrongVowel` strong consonants: a short word with its vowel changed
 * is too often another word ("मैथ्स" maths is not "myths").
 */
export function nearMatch(word: string): string | null {
  return isFrequentHindi(word) ? null : nearCandidate(word);
}

/** `nearMatch` without the common-Hindi-word guard. Exported for the tests, which run it over
 *  real Hindi words to show how rarely it fires on Hindi at all. */
export function nearCandidate(word: string): string | null {
  const sounds = devanagariSounds(word);
  let strong = 0;
  let previous = '';
  for (const s of sounds) {
    if (STRONG.has(s) && s !== previous) strong++;
    previous = s;
  }
  if (strong < NEAR.minStrong) return null;
  const limit = byStrong(NEAR.maxCost, strong, -1);
  if (limit < 0) return null;
  const mode: NearMode = strong >= NEAR.minStrongVowel ? 'all' : 'drop';
  const lex = getLexicon();
  const key = skeleton(sounds);
  // A dropped final t or d is missing from the word's skeleton too.
  const keys = new Set([key]);
  for (const p of NEAR_FINAL_DROP) {
    const k = KEYS[PHONEMES[p][0][0]];
    if (k !== undefined && !key.endsWith(k)) keys.add(key + k);
  }
  let bestCost = Infinity;
  let bestWords = new Set<string>();
  for (const k of keys) {
    for (const idx of lex.bySkeleton.get(k) ?? []) {
      const english = lex.words[idx];
      if (!TRUSTED.has(english) && levelOf(idx) > NEAR.maxLevel) continue;
      let cost = Infinity;
      for (const code of lex.prons[idx]) cost = Math.min(cost, alignmentCost(sounds, code, mode));
      if (cost > limit || cost > bestCost) continue;
      if (cost < bestCost) {
        bestCost = cost;
        bestWords = new Set();
      }
      bestWords.add(english);
    }
  }
  return bestWords.size === 1 ? [...bestWords][0] : null;
}

/** Layer 3: a word made only of English letter names that spell a known acronym ("पीडीएफ" PDF). */
export function acronymFor(word: string): string | null {
  const found = (i: number, acc: string): string | null => {
    if (i === word.length) return acc.length >= 2 ? ACRONYMS.get(acc) ?? null : null;
    for (const [name, letter] of LETTERS) {
      if (word.startsWith(name, i)) {
        const r = found(i + name.length, acc + letter);
        if (r !== null) return r;
      }
    }
    return null;
  };
  return found(0, '');
}

/** Layers 1–4 for one normalised Devanagari word, or null when it isn't an English loanword. */
export function loanwordFor(word: string): string | null {
  const curated = CURATED.get(word);
  if (curated !== undefined) return curated;
  if (word.endsWith(VIRAMA + 'स')) {
    const stem = CURATED.get(word.slice(0, -2));
    if (stem !== undefined) return stem + 's';
  }
  if (HINDI.has(word) || HINDI_ENDINGS.some((e) => word.endsWith(e))) return null;
  return acronymFor(word) ?? phoneticMatch(word) ?? nearMatch(word);
}

const PHRASES: Map<string, { words: string[]; output: string }[]> = (() => {
  const all = (data.phrases as [string, string][]).map(([hi, output]) => ({
    words: hi.split(' ').map(normalizeDevanagari),
    output,
  }));
  // Longest first; equal lengths keep the file's order.
  const sorted = all.map((p, i) => ({ p, i })).sort((a, b) => b.p.words.length - a.p.words.length || a.i - b.i);
  const byFirst = new Map<string, { words: string[]; output: string }[]>();
  for (const { p } of sorted) {
    const list = byFirst.get(p.words[0]);
    if (list) list.push(p);
    else byFirst.set(p.words[0], [p]);
  }
  return byFirst;
})();

/** Round 13: phrases of one Devanagari word and the Latin word after it ("चाट GPT" → "ChatGPT"),
 *  for a recognizer that wrote half a name in Latin letters. `[Devanagari, Latin, output]`. */
const LATIN_PHRASES: Map<string, { latin: string; output: string }[]> = (() => {
  const byWord = new Map<string, { latin: string; output: string }[]>();
  for (const [hi, latin, output] of data.latinPhrases as [string, string, string][]) {
    const w = normalizeDevanagari(hi);
    const list = byWord.get(w);
    if (list) list.push({ latin, output });
    else byWord.set(w, [{ latin, output }]);
  }
  return byWord;
})();

const WORD_START = /^[\p{L}\p{M}\p{N}]/u;

/** Round 13: a Latin phrase starting at the normalised Devanagari `word`, when `after` (the text
 *  after it) starts with one space and the phrase's Latin word (any letter case). The word must
 *  end before any Unicode letter, mark or number. When `after` ends there, check the next
 *  Devanagari word too, since the display tokenizer puts it in a separate array. */
export function latinPhraseAt(word: string, after: string, nextDevanagariWord = ''): { output: string; consumed: number } | null {
  for (const p of LATIN_PHRASES.get(word) ?? []) {
    const end = 1 + p.latin.length;
    if (after[0] !== ' ' || after.slice(1, end).toLowerCase() !== p.latin.toLowerCase()) continue;
    if (WORD_START.test(after.slice(end) || nextDevanagariWord)) continue;
    return { output: p.output, consumed: end };
  }
  return null;
}

/** A phrase starting at `words[i]` (normalised Devanagari words, in order): how many words it
 *  takes and the English it is written as. */
export function phraseAt(words: readonly string[], i: number): { length: number; output: string } | null {
  for (const p of PHRASES.get(words[i]) ?? []) {
    if (i + p.words.length > words.length) continue;
    if (p.words.every((w, k) => words[i + k] === w)) return { length: p.words.length, output: p.output };
  }
  return null;
}
