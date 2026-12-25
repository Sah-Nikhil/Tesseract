/**
 * v0.37.1 (ADR-0060, amended 2026-12-10) — which script a Hindi transcript is shown in, and the
 * romanizer that writes it in Latin letters ("Hinglish": "kya kar rahe ho", not IAST).
 *
 * Speech models write Hindi in Devanagari. A memo keeps that text as the recognizer wrote it
 * (`objects.transcript_original`, set only when it holds Devanagari) and shows a transcript
 * derived from it in the Vault's `hindiScript`: Latin by default, Devanagari on request. English
 * words, names written in Latin, digits and punctuation pass through untouched. The same rules
 * run in Rust on the desktop (`ai::romanize`), from the same data file
 * (`packages/shared/romanize/hi-latin.json`); `romanize-parity.json` pins the output both must
 * produce (`bun run romanize:parity`).
 *
 * Deterministic. A word's romanization depends on its neighbours only in a phrase spelled as one
 * ("चैट जीपीटी") and in a number (v0.40); `joinSplitPhrases` joins the lines such a run crosses, so
 * romanizing the lines one by one still gives the romanized whole — the invariant the transcript's
 * tappable lines rely on (`transcriptLines`).
 */
import rules from '../romanize/hi-latin.json';
import common from '../romanize/hi-common.json';
import places from '../romanize/hi-places.json';
import { CONSONANTS, NUKTA, type Unit, VIRAMA, deleteSchwas, normalizeDevanagari, parse } from './devanagari';
import { hasOwnMarks } from './cleanup';
import { latinPhraseAt, loanwordFor, phraseAt } from './romanize-loanwords';
import { numberAt } from './romanize-numbers';
import type { TranscriptOriginal, TranscriptSegment } from './schema';

export { normalizeDevanagari } from './devanagari';

/**
 * v0.37.1 fix round 2 (NEW-4): the romanizer's revision. **Bump it with any change to what the
 * romanizer writes** (the rules in `hi-latin.json` or the code here and in `ai::romanize`).
 * The phone records the script *and* this revision after a full re-derive
 * (`tesseract.hindiScriptDerived`, `rederiveForScript`), so a bump makes its next sync re-derive
 * every memo in the new spelling, as the desktop does at every Vault open. The gold-set test
 * pins the outputs of each revision (`ROMANIZER_GOLD_HASH` in `scripts/romanize-parity.ts`) and
 * fails until it is bumped. (Known limit: an older phone that echoes words romanized by an
 * earlier revision no longer "represents" the original and drops it on the desktop.)
 */
export const ROMANIZER_REVISION = 9;
// 2 (round 3, 2026-12-12): a memo's Latin text starts with a capital, and personal overrides
// (learned Latin corrections) are applied. Phones re-derive (and back-fill old memos) once.
// 3 (round 5, 2026-12-12): English loanwords spelled in Devanagari are written in English
// ("लॉयर" → "lawyer", "चैट जीपीटी" → "ChatGPT"; `romanize-loanwords.ts`).
// 4 (round 7, 2026-12-13): each memo is spelled with the learned spellings pinned to its
// original when it was transcribed (`spellings`), never the current table; the Hindi
// common-word guard. Phones re-derive once (a memo from rounds 3–6 has no pin: plain spelling).
// 5 (round 11, 2026-12-14): an original's lines are shown with any boundary inside a phrase
// spelled as one joined (`joinSplitPhrases`), so lines the recognizer or a timing pass cut inside
// "ChatGPT" play again. Words unchanged; phones re-derive once to store the joined lines.
// 6 (round 13, 2026-12-16): the near match writes English words the recognizer spelled loosely
// in English ("क्लाइन" → "client", "रिक्वार्मेंट्स" → "requirements"), "सेट अप" is "setup", and
// "चाट GPT" is "ChatGPT" (`latinPhrases`). Phones re-derive once.
// 7 (round 13 review): mixed-script phrases stop at Unicode word boundaries.
// 8 (v0.37.2, device run 2026-12-22): misheard forms of ChatGPT ("चैट जीपीडी") are written as it.

// --- The setting ---------------------------------------------------------------------

export type HindiScript = 'latin' | 'devanagari';
export const DEFAULT_HINDI_SCRIPT: HindiScript = 'latin';
export const HINDI_SCRIPTS: readonly HindiScript[] = ['latin', 'devanagari'];

/** Anything that isn't a known value reads as the default (Latin). */
export function parseHindiScript(raw: unknown): HindiScript {
  return raw === 'devanagari' ? 'devanagari' : DEFAULT_HINDI_SCRIPT;
}

/** The phone's `PUT` for the setting (the transcription mode's rules, ADR-0050). */
export const HINDI_SCRIPT_PATH = '/settings/hindi-script';

export interface HindiScriptRequest {
  value: HindiScript;
  changedAt?: number;
}

export interface HindiScriptResponse {
  value: HindiScript;
  changedAt: number;
}

/** The two values with the labels both apps' controls show (each in its own script). */
export const HINDI_SCRIPT_OPTIONS: { value: HindiScript; label: string }[] = [
  { value: 'latin', label: 'Latin' },
  { value: 'devanagari', label: 'देवनागरी' },
];

/** The one-line hint under the control. */
export function hindiScriptHint(v: HindiScript): string {
  return v === 'latin'
    ? 'Hindi as you would type it: “kya kar rahe ho”. Edited transcripts stay as you wrote them.'
    : 'Hindi in Devanagari: “क्या कर रहे हो”. Edited transcripts stay as you wrote them.';
}

// --- Detecting Devanagari ------------------------------------------------------------

const DEVANAGARI = /[ऀ-ॿ]/;

/** Whether `text` holds any Devanagari — only then does a memo keep an original. */
export function hasDevanagari(text: string | null | undefined): boolean {
  return typeof text === 'string' && DEVANAGARI.test(text);
}

// --- The romanizer -------------------------------------------------------------------

const CLUSTERS: Record<string, string> = rules.clusters;
const LABIALS = new Set(rules.labials);
const WORDS: Map<string, string> = new Map(
  Object.entries(rules.words as Record<string, string>).map(([k, v]) => [normalizeDevanagari(k), v]),
);

/** v0.40: cities, states and countries in their usual English spelling. */
const PLACES: Map<string, string> = new Map(
  Object.entries(places.places as Record<string, string>).map(([k, v]) => [normalizeDevanagari(k), v]),
);

function consonantLatin(units: Unit[], i: number): string {
  const u = units[i];
  const c = u.c as string;
  const prev = units[i - 1];
  if (c === 'व') {
    if (u.virama && i + 1 < units.length) return 'v';
    if (prev && prev.virama && prev.c === 'र') return 'v';
    if (prev && prev.virama) return 'w';
    if (u.v === null) return 'v';
    if (u.v === 'i' || u.v === 'I' || u.v === 'R' || u.v === 'E') return 'v';
    return 'w';
  }
  // फ closing a syllable (no vowel of its own: "हफ्ता", "अफवाह") is said, and written, "f".
  if (c === 'फ' && u.v === null) return 'f';
  return CONSONANTS[c];
}

function render(units: Unit[]): string {
  const voiced = units.filter((u) => u.v !== null).length;
  let out = '';
  let skipConsonant = false;
  for (let i = 0; i < units.length; i++) {
    const u = units[i];
    const next = units[i + 1];
    if (u.c !== null) {
      if (u.virama && next && next.c !== null && CLUSTERS[u.c + VIRAMA + next.c] !== undefined) {
        out += CLUSTERS[u.c + VIRAMA + next.c];
        skipConsonant = true;
      } else if (skipConsonant) {
        skipConsonant = false;
      } else {
        out += consonantLatin(units, i);
      }
    }
    if (u.v !== null) {
      const closedMono = voiced === 1 && i < units.length - 1;
      const afterVowel = i > 0 && units[i - 1].v !== null;
      switch (u.v) {
        case 'a':
          out += 'a';
          break;
        case 'A':
          out += u.c === null ? (i === 0 ? 'aa' : 'a') : closedMono ? 'aa' : 'a';
          break;
        case 'I':
          out += closedMono ? 'ee' : 'i';
          break;
        case 'U':
          out += closedMono ? 'oo' : 'u';
          break;
        case 'R':
          out += 'ri';
          break;
        case 'E':
          out += 'ai';
          break;
        case 'O':
          out += 'au';
          break;
        case 'e':
          out += u.c === null && afterVowel ? 'ye' : 'e';
          break;
        default:
          out += u.v;
      }
    }
    if (u.nasal !== null) {
      const labialNext = u.nasal === 'anusvara' && next && next.c !== null && LABIALS.has(next.c[0]);
      out += labialNext ? 'm' : 'n';
    }
    if (u.visarga) out += 'h';
  }
  return out;
}

/**
 * Round 3 (the user's decision of 2026-12-12): personal romanizations — a Devanagari word
 * (normalised, `normalizeDevanagari`) and the Latin spelling the user corrected it to
 * ("टेलीविजन" → "television"), learned from hand edits (`learnRomanizations`), synced through
 * the desktop. They win over the word list and the rules.
 */
export type RomanizeOverrides = ReadonlyMap<string, string>;

const NO_OVERRIDES: RomanizeOverrides = new Map();

/**
 * One Devanagari word (letters and signs only) in Latin letters. The order (round 5, documented
 * in ADR-0060's 2026-12-12 amendment and pinned by tests): the user's learned spelling, the word
 * list (`hi-latin.json`), an English loanword (`loanwordFor`: curated table, Hindi guard,
 * acronym, phonetic match), then the rules. A learned spelling therefore always wins, including
 * over a loanword the user corrected ("कम" read as "come" and edited back to "kam").
 */
function romanizeWord(word: string, overrides: RomanizeOverrides = NO_OVERRIDES, loanwords = true): string {
  const w = normalizeDevanagari(word);
  if (w === '') return '';
  const personal = overrides.get(w);
  if (personal !== undefined) return personal;
  const known = WORDS.get(w);
  if (known !== undefined) return known;
  // A loanword with the English plural spelled on ("मीटिंग्स"): the known word plus "s".
  if (w.endsWith('्स')) {
    const stem = WORDS.get(w.slice(0, -2));
    if (stem !== undefined) return stem + 's';
  }
  if (loanwords) {
    const place = PLACES.get(w);
    if (place !== undefined) return place;
    const english = loanwordFor(w);
    if (english !== null) return english;
  }
  const units = parse(w);
  deleteSchwas(units);
  return render(units);
}

const DIGITS = '०१२३४५६७८९';
// A run of Devanagari letters and signs (the block minus its punctuation and digits), plus the
// two joiners. Built on first use, like transcript.ts's patterns.
let wordPattern: RegExp | null = null;
let otherPattern: RegExp | null = null;

/** Text between Hindi words: dandas become full stops, Devanagari digits ASCII ones. */
function convertOther(text: string): string {
  otherPattern ??= /[\u0964\u0965\u0966-\u096F\u0970]/g;
  return text.replace(otherPattern, (m) => {
    const d = DIGITS.indexOf(m);
    return d >= 0 ? String(d) : '.';
  });
}

const SPACES_ONLY = /^ +$/;

/** Round 5: whether `phraseAt` may join the words `norms[i..i+length]`: they are separated by
 *  spaces only, and none of them has a learned spelling (which wins, word by word). */
function phraseFits(
  norms: readonly string[],
  separators: readonly string[],
  i: number,
  length: number,
  overrides: RomanizeOverrides,
): boolean {
  for (let k = i; k < i + length; k++) {
    if (overrides.has(norms[k])) return false;
    if (k > i && !SPACES_ONLY.test(separators[k])) return false;
  }
  return true;
}

/** Options for scoring only (`scripts/romanize-eval.ts`): `loanwords: false` is the romanizer
 *  before round 5. Everything that shows a transcript uses the default. */
export interface RomanizeOptions {
  loanwords?: boolean;
}

/**
 * Hindi in Latin letters. Only Devanagari changes: each word goes through the exception list
 * (common words and English loanwords spelled in Devanagari), then the rules. The danda and
 * double danda become full stops, Devanagari digits become ASCII ones, and everything else —
 * English words, spaces, line breaks, punctuation — is copied as it is.
 */
export function romanizeHindi(
  text: string,
  overrides: RomanizeOverrides = NO_OVERRIDES,
  options: RomanizeOptions = {},
): string {
  if (!hasDevanagari(text)) return text;
  const loanwords = options.loanwords !== false;
  // Fix round 1 (S8): a joiner belongs to a word only after a Devanagari letter; one in an
  // emoji sequence or a Persian word next to Hindi is copied as it is. Fix round 2 (NEW-3): one
  // that ends a Hindi word (nothing left to join) is still the word's, and goes with it rather
  // than leaking into the Latin text.
  wordPattern ??= /[\u0900-\u0963\u0971-\u097F][\u0900-\u0963\u0971-\u097F\u200C\u200D]*/g;
  const words: string[] = [];
  // separators[k] is the text before words[k]; the last entry is the text after the last word.
  const separators: string[] = [];
  let last = 0;
  for (const m of text.matchAll(wordPattern)) {
    separators.push(text.slice(last, m.index));
    words.push(m[0]);
    last = m.index + m[0].length;
  }
  separators.push(text.slice(last));
  const norms = loanwords ? words.map(normalizeDevanagari) : [];
  let out = '';
  let afterNumber = false;
  for (let k = 0; k < words.length; k++) {
    // v0.40: number words, one or several ("दो हज़ार छब्बीस" → "2026").
    const number = loanwords ? numberAt(norms, separators, k, (w) => overrides.has(w)) : null;
    // Two numbers in a row are a list ("12, 13 ko"), which nobody says a comma in.
    out += number && afterNumber && SPACES_ONLY.test(separators[k]) ? ', ' : convertOther(separators[k]);
    afterNumber = number !== null;
    if (number) {
      out += number.output;
      k += number.length - 1;
      continue;
    }
    // Round 5: several words that are one English name ("चैट जीपीटी" → "ChatGPT").
    const phrase = loanwords ? phraseAt(norms, k) : null;
    if (phrase && phraseFits(norms, separators, k, phrase.length, overrides)) {
      out += phrase.output;
      k += phrase.length - 1;
      continue;
    }
    // Round 13: a word and the Latin word after it that are one English name ("चाट GPT" →
    // "ChatGPT"); the Latin word is taken out of the text that follows.
    const latin = loanwords && !overrides.has(norms[k]) ? latinPhraseAt(norms[k], separators[k + 1], words[k + 1]) : null;
    if (latin) {
      out += latin.output;
      separators[k + 1] = separators[k + 1].slice(latin.consumed);
      continue;
    }
    out += romanizeWord(words[k], overrides, loanwords);
  }
  return out + convertOther(separators[words.length]);
}

// --- A memo's original and the transcript it shows ------------------------------------

/** The text in the chosen script, word by word (no capital added: see `shownTranscript`). */
export function shownText(text: string, script: HindiScript, overrides: RomanizeOverrides = NO_OVERRIDES): string {
  return script === 'latin' ? romanizeHindi(text, overrides) : text;
}

/** Round 7 (review N2): what counts as a letter for the capital and the learning rule, the same
 *  on both copies — Unicode's Alphabetic property, per code point (Rust's `char::is_alphabetic`). */
const ALPHABETIC = /\p{Alphabetic}/u;
export function hasLetter(text: string): boolean {
  for (const ch of text) if (ALPHABETIC.test(ch)) return true;
  return false;
}

/** Round 3 (the user's decision of 2026-12-12): the first letter of the text, if it is a
 *  lower-case Latin letter, in upper case ("Kal milte hain"). Only the first; sentences after
 *  it are left as they are. Round 7: any other letter first (Devanagari, "Ⅳ", "𝐀") leaves it. */
export function capitalizeFirstLetter(text: string): string {
  let i = 0;
  for (const ch of text) {
    if (ch >= 'a' && ch <= 'z') return text.slice(0, i) + ch.toUpperCase() + text.slice(i + 1);
    if (ALPHABETIC.test(ch)) return text;
    i += ch.length;
  }
  return text;
}

/** Round 7 (review B2): the learned spellings among `overrides` that apply to `text`'s words,
 *  sorted by word — what a memo keeps with its original when it is transcribed. Null: none. */
export function pinSpellings(text: string, overrides: RomanizeOverrides): Record<string, string> | null {
  if (overrides.size === 0) return null;
  const words = new Set<string>();
  for (const m of text.matchAll(/[\u0900-\u0963\u0971-\u097F][\u0900-\u0963\u0971-\u097F\u200C\u200D]*/g)) {
    words.add(normalizeDevanagari(m[0]));
  }
  const pinned = [...overrides].filter(([w]) => words.has(w)).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return pinned.length > 0 ? Object.fromEntries(pinned) : null;
}

/** Round 7: an original's pinned spellings as a map (empty when it has none). */
export function originalSpellings(original: TranscriptOriginal): RomanizeOverrides {
  return original.spellings ? new Map(Object.entries(original.spellings)) : NO_OVERRIDES;
}

/** v0.40: a capital on the first letter after ".", "?" or "!" and a space. `start` says whether this
 *  text begins a sentence, and comes back saying whether the next will, so lines can be done one by
 *  one. The desktop's `capitalize_sentences` is the same rule. */
export function capitalizeSentences(text: string, start: boolean): { text: string; start: boolean } {
  let out = '';
  let mark = false;
  for (const ch of text) {
    if (/\s/.test(ch)) {
      start ||= mark;
      mark = false;
    } else if (/[\p{Alphabetic}\p{N}]/u.test(ch)) {
      out += start && ch >= 'a' && ch <= 'z' ? ch.toUpperCase() : ch;
      start = false;
      mark = false;
      continue;
    } else mark = ch === '.' || ch === '?' || ch === '!';
    out += ch;
  }
  return { text: out, start: start || mark };
}

/** v0.40: this original with its clean words in place of the heard ones, its lines keeping their
 *  times; null when it has none that fit its words. The desktop's `clean_version` is the same. */
export function cleanVersion(original: TranscriptOriginal): TranscriptOriginal | null {
  const count = (t: string) => t.split(/\s+/).filter(Boolean).length;
  const words = original.clean?.words;
  if (!words || words.length !== count(original.text)) return null;
  const join = (w: readonly string[]) => w.filter(Boolean).join(' ');
  const text = join(words);
  if (text === '') return null;
  let segments: TranscriptSegment[] | null = null;
  if (original.segments) {
    let at = 0;
    const lines = original.segments.map((s) => {
      const from = at;
      at += count(s.text);
      return { ...s, text: join(words.slice(from, at)) };
    });
    if (at === words.length) segments = lines.filter((l) => l.text !== '');
  }
  return { text, segments, spellings: original.spellings ?? null };
}

function parseClean(raw: unknown): TranscriptOriginal['clean'] {
  if (typeof raw !== 'object' || raw === null) return null;
  const c = raw as { words?: unknown; pending?: unknown };
  if (!Array.isArray(c.words) || !c.words.every((w) => typeof w === 'string')) return null;
  const words = c.words;
  return typeof c.pending === 'number' ? { words, pending: c.pending } : { words };
}

/** The transcript a memo shows: its original's text and lines, in the chosen script. In
 *  Latin the memo's first letter is a capital (round 3) — on the text, and on the line that
 *  holds that letter, so the lines still join to the text exactly. Round 7 (review B2): spelled
 *  with the memo's own pinned spellings unless others are passed (tests), so learning or deleting
 *  a spelling never changes a memo already transcribed. */
export function shownTranscript(
  original: TranscriptOriginal,
  script: HindiScript,
  overrides: RomanizeOverrides = originalSpellings(original),
): { text: string; segments: TranscriptSegment[] | null } {
  // v0.40: an English memo's original (kept for its clean version) is Latin whatever the setting.
  if (script !== 'latin' && !hasDevanagari(original.text)) return shownTranscript(original, 'latin', overrides);
  // v0.40: the clean version when there is one, with a capital after each full stop too.
  const clean = cleanVersion(original);
  if (clean) {
    const shown = shownTranscript(clean, script, overrides);
    // An English memo by an engine with punctuation of its own has its capitals already, and "9 a.m. we" is
    // no new sentence.
    if (script !== 'latin' || (!hasDevanagari(original.text) && hasOwnMarks(original.text))) return shown;
    let start = false;
    const segments = shown.segments?.map((s) => {
      const c = capitalizeSentences(s.text, start);
      start = c.start;
      return { ...s, text: c.text };
    });
    return { text: capitalizeSentences(shown.text, false).text, segments: segments ?? null };
  }
  const word = (t: string) => shownText(t, script, overrides);
  // Round 11 (review of round 10, finding 7): lines that split a phrase spelled as one are joined
  // first, in both scripts, so the lines stay the same lines whichever script shows them.
  const lines = original.segments ? joinSplitPhrases(original.segments, overrides) : null;
  if (script !== 'latin') {
    return { text: original.text, segments: lines };
  }
  let segments: TranscriptSegment[] | null = null;
  if (lines) {
    let capitalized = false;
    segments = lines.map((s) => {
      const text = word(s.text);
      if (capitalized || !hasLetter(text)) return { ...s, text };
      capitalized = true;
      return { ...s, text: capitalizeFirstLetter(text) };
    });
  }
  return { text: capitalizeFirstLetter(word(original.text)), segments };
}

/** Round 12: how many words on each side of a line boundary decide whether a phrase spelled as one
 *  crosses it. The longest phrase in the loanword table is four words; this leaves room. */
export const PHRASE_REACH_WORDS = 8;

/**
 * Round 11 (review of round 10, finding 7): an original's lines with every boundary that falls
 * inside a phrase spelled as one (`चैट जीपीटी` → "ChatGPT") removed: the two lines become one,
 * spanning both times. The recognizer's own lines (the phone's transcribe step) and the desktop's
 * timing pass can both cut such a phrase, and shown as they are the Latin lines ("Abhi chat" /
 * "GPT kholo") no longer join to the words ("Abhi ChatGPT kholo"), so the player refused every
 * line. A boundary is inside a phrase when the words around it romanized together differ from
 * each side romanized alone; every line a phrase crosses becomes one. Lines that cut nothing are
 * returned as they are. The desktop's `join_split_phrases` is the same rule.
 */
export function joinSplitPhrases(
  segments: readonly TranscriptSegment[],
  overrides: RomanizeOverrides = NO_OVERRIDES,
): TranscriptSegment[] {
  const latin = (t: string) => shownText(t, 'latin', overrides).split(/\s+/).filter(Boolean).join(' ').toLowerCase();
  const texts = segments.map((s) => s.text.trim());
  // Round 12 (review of round 11, finding 7): a phrase can span three or more lines (`अभी चैट` /
  // `जी पी` / `टी खोलो`), and comparing only two neighbouring lines missed it. Each boundary is
  // judged with enough words on each side to hold any phrase across it (`PHRASE_REACH_WORDS`).
  const words = (from: number, to: number, step: 1 | -1) => {
    const picked: string[] = [];
    let count = 0;
    for (let k = from; k !== to && count < PHRASE_REACH_WORDS; k += step) {
      if (texts[k] === '') continue;
      if (step === 1) picked.push(texts[k]);
      else picked.unshift(texts[k]);
      count += texts[k].split(/\s+/).length;
    }
    return picked.join(' ');
  };
  const out: TranscriptSegment[] = [];
  for (let k = 0; k < segments.length; k++) {
    const last = out[out.length - 1];
    const before = words(k - 1, -1, -1);
    const after = words(k, segments.length, 1);
    if (last && texts[k] !== '' && before !== '' && latin(`${before} ${after}`) !== `${latin(before)} ${latin(after)}`) {
      const a = last.text.trim();
      last.text = a === '' ? texts[k] : `${a} ${texts[k]}`;
      last.endMs = segments[k].endMs;
    } else out.push({ ...segments[k] });
  }
  return out;
}

/** Fix round 1 (B1): whether `words` are this original shown in either script (whitespace and
 *  letter case aside, so the round-3 capital and an older device's lower case both count) —
 *  what a device that knows nothing of originals echoes back. Round 6 (S-2): compared word by
 *  word, each echoed word being one of its original word's forms — the Devanagari, the
 *  romanizer's spelling with the current learned spellings, without them, or before round 5's
 *  loanwords — so an echo spelled with an older set of learned spellings, or by an older
 *  romanizer, still counts. When the word counts differ (a joined phrase), the whole text is
 *  compared in those forms. The desktop's `TranscriptOriginal::represents` is the same rule. */
export function originalRepresents(
  original: TranscriptOriginal,
  words: string,
  overrides: RomanizeOverrides = NO_OVERRIDES,
): boolean {
  const split = (s: string) => s.split(/\s+/).filter(Boolean);
  // Round 7: the memo's own pinned spellings too.
  const pinned = originalSpellings(original);
  const forms = (t: string) =>
    [
      romanizeHindi(t, pinned),
      romanizeHindi(t, overrides),
      romanizeHindi(t),
      romanizeHindi(t, NO_OVERRIDES, { loanwords: false }),
      t,
    ].map((f) => split(f).join(' ').toLowerCase());
  const echo = split(words).map((w) => w.toLowerCase());
  if (echo.length === 0) return false;
  const orig = split(original.text);
  if (orig.length === echo.length && orig.every((o, k) => forms(o).includes(echo[k]))) return true;
  if (forms(original.text).includes(echo.join(' '))) return true;
  // v0.40: or its clean version, as an app that knows nothing of it echoes it.
  const clean = cleanVersion(original);
  return clean !== null && originalRepresents(clean, words, overrides);
}

// --- Learning the user's Latin corrections (round 3) ---------------------------------

const DEVANAGARI_WORD = /^[\u0900-\u0963\u0971-\u097F\u200C\u200D]+$/;
const HINDI_START = /^[\u0900-\u0963\u0971-\u097F]/;
const HINDI_END = /[\u0900-\u0963\u0971-\u097F\u200C\u200D]$/;
const LATIN_WORD = /^[A-Za-z][A-Za-z'\u2019-]*$/;
const EDGE_PUNCTUATION = /^[^\p{L}\p{M}\p{N}]+|[^\p{L}\p{M}\p{N}]+$/gu;

function core(token: string): string {
  return token.replace(EDGE_PUNCTUATION, '');
}

function editDistance(a: string, b: string): number {
  const d: number[] = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    let prev = d[0];
    d[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = d[j];
      d[j] = Math.min(d[j] + 1, d[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = tmp;
    }
  }
  return d[b.length];
}

/** How far a correction may be from the romanizer's spelling and still count as a spelling
 *  fix ("telivijan" → "television" is 0.4): a different word ("kal" → "parso") is not one. */
export const LEARN_MAX_DISTANCE = 0.5;

/** A learned correction: the normalised Devanagari word and the user's Latin spelling. */
export interface LearnedRomanization {
  word: string;
  latin: string;
}

/** One correction a hand edit makes to a memo's derived Latin: the normalised Devanagari word,
 *  the romanizer's spelling of it, and the user's. */
export interface CorrectionCandidate {
  word: string;
  before: string;
  latin: string;
}

/**
 * Round 3 (the user's decision of 2026-12-12): the corrections a hand edit makes to a memo's
 * Latin transcript, word for word. The edit is aligned with the romanizer's output for the
 * original (word-level edit distance); only substitutions count — a word added or removed is
 * not a spelling fix — and only where the original word is one Devanagari word, the new word
 * one Latin word, and the two spellings are close (`LEARN_MAX_DISTANCE`). The memo's opening
 * capital is not learned. The desktop's `ai::romanize::correction_candidates` is the same rule
 * (`romanize-memo-parity.json` pins both). Round 6: these are only candidates; nothing is learned
 * without the user's yes (`spellingSuggestions`).
 */
export function correctionCandidates(
  originalText: string,
  editedText: string,
  overrides: RomanizeOverrides = NO_OVERRIDES,
): CorrectionCandidate[] {
  const orig = originalText.split(/\s+/).filter(Boolean);
  // The romanizer's words, each knowing the original word it came from (-1: one of several).
  // Round 5: a phrase the romanizer joins ("चैट जीपीटी" → "ChatGPT") is one derived word from
  // several original words, so it is never learned as one word's spelling.
  const derived: { text: string; from: number }[] = [];
  const pieces = originalText.trim() === '' ? [] : originalText.trim().split(/(\s+)/);
  const norms = orig.map((o) => (DEVANAGARI_WORD.test(core(o)) ? normalizeDevanagari(core(o)) : ''));
  const gaps = orig.map((_, i) => (i === 0 ? '' : pieces[2 * i - 1]));
  // Inside a phrase the words touch only through spaces, as `romanizeHindi` requires.
  const joins = (i: number, length: number) => {
    for (let k = i; k < i + length; k++) {
      if (k > i && !HINDI_START.test(orig[k])) return false;
      if (k < i + length - 1 && !HINDI_END.test(orig[k])) return false;
    }
    return true;
  };
  for (let i = 0; i < orig.length; i++) {
    const phrase = phraseAt(norms, i);
    if (phrase && phraseFits(norms, gaps, i, phrase.length, overrides) && joins(i, phrase.length)) {
      derived.push({ text: phrase.output, from: -1 });
      i += phrase.length - 1;
      continue;
    }
    // Round 13: "चाट GPT" is one derived word too, from a Devanagari word and a Latin one.
    if (i + 1 < orig.length && norms[i] !== '' && !overrides.has(norms[i]) && HINDI_END.test(orig[i])) {
      const latin = latinPhraseAt(norms[i], gaps[i + 1] + orig[i + 1]);
      if (latin && latin.consumed === gaps[i + 1].length + core(orig[i + 1]).length) {
        derived.push({ text: latin.output, from: -1 });
        i += 1;
        continue;
      }
    }
    const parts = romanizeHindi(orig[i], overrides).split(/\s+/).filter(Boolean);
    parts.forEach((p) => derived.push({ text: p, from: parts.length === 1 ? i : -1 }));
  }
  const edited = editedText.split(/\s+/).filter(Boolean);
  // Round 6 (N-1): the memo's capital sits on the first token that holds a letter ("11 Baje …").
  const firstLetter = edited.findIndex((t) => hasLetter(t));
  // Round 6 (N-5): keys computed once, and the unchanged words at both ends left out of the
  // alignment (an edit usually changes a few words of a long memo).
  const dk = derived.map((w) => core(w.text).toLowerCase());
  const ek = edited.map((t) => core(t).toLowerCase());
  let lo = 0;
  while (lo < dk.length && lo < ek.length && dk[lo] === ek[lo]) lo++;
  let hiD = dk.length;
  let hiE = ek.length;
  while (hiD > lo && hiE > lo && dk[hiD - 1] === ek[hiE - 1]) {
    hiD--;
    hiE--;
  }
  const n = hiD - lo;
  const m = hiE - lo;
  const d: number[][] = Array.from({ length: n + 1 }, (_, i) => Array.from({ length: m + 1 }, (_, j) => (i === 0 ? j : j === 0 ? i : 0)));
  for (let i = 1; i <= n; i++)
    for (let j = 1; j <= m; j++)
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (dk[lo + i - 1] === ek[lo + j - 1] ? 0 : 1));
  const learned = new Map<string, CorrectionCandidate>();
  let i = n;
  let j = m;
  while (i > 0 && j > 0) {
    const di = lo + i - 1;
    const ej = lo + j - 1;
    const same = dk[di] === ek[ej];
    if (d[i][j] === d[i - 1][j - 1] + (same ? 0 : 1)) {
      if (!same) {
        const from = derived[di].from;
        const o = from >= 0 ? core(orig[from]) : '';
        const before = core(derived[di].text);
        let after = core(edited[ej]);
        if (from >= 0 && DEVANAGARI_WORD.test(o) && LATIN_WORD.test(after)) {
          // The memo's opening capital is the romanizer's, not the user's spelling.
          if (ej === firstLetter && after.slice(1) === after.slice(1).toLowerCase()) after = after[0].toLowerCase() + after.slice(1);
          const dist = editDistance(before.toLowerCase(), after.toLowerCase()) / Math.max(before.length, after.length);
          if (dist <= LEARN_MAX_DISTANCE && after.toLowerCase() !== before.toLowerCase()) {
            const word = normalizeDevanagari(o);
            learned.set(word, { word, before: before.toLowerCase(), latin: after });
          }
        }
      }
      i--;
      j--;
    } else if (d[i][j] === d[i - 1][j] + 1) {
      i--;
    } else {
      j--;
    }
  }
  return [...learned.values()];
}

/** Round 3's name for the candidates, as (word, spelling) pairs. */
export function learnRomanizations(
  originalText: string,
  editedText: string,
  overrides: RomanizeOverrides = NO_OVERRIDES,
): LearnedRomanization[] {
  return correctionCandidates(originalText, editedText, overrides).map(({ word, latin }) => ({ word, latin }));
}

// --- Round 6: ask only when a correction looks like a spelling fix --------------------

/** Why a correction is or isn't offered as a spelling (`classifyCorrection`). */
export type CorrectionVerdict = 'ask' | 'short' | 'inflection' | 'other-word' | 'different-word';

/** Words this short are almost always a different word the recognizer misheard ("tha" →
 *  "thi", "ki" → "ke"), never a spelling worth a question. */
export const SHORT_WORD_LETTERS = 3;

/** A Latin word split before Hindi's inflectional ending: a final nasal ending ("hain",
 *  "karein", "ladkon": a vowel then "n", but not the "an"/"aan" of "dukan") and the final vowels
 *  (and y). "ladka" is "ladk" + "a", "aaya" is "" + "aaya". */
export function inflectionSplit(latin: string): { stem: string; ending: string } {
  const w = latin.toLowerCase();
  const m = /(?:[aeiouy]*(?:ei|ai|e|o|i|u)n|[aeiouy]+)$/.exec(w);
  return m ? { stem: w.slice(0, m.index), ending: m[0] } : { stem: w, ending: '' };
}

/** Vowel length set aside ("jaat" ~ "jat", "pooj" ~ "puj"), for comparing stems. */
function shortVowels(s: string): string {
  return s.replace(/aa/g, 'a').replace(/ee/g, 'i').replace(/oo/g, 'u');
}

/** Whether two spellings are one stem with different Hindi endings: "ladka"/"ladki",
 *  "jata"/"jaati", "karo"/"karein" — a different form of the word, not a different spelling. */
export function differOnlyInEnding(a: string, b: string): boolean {
  const x = inflectionSplit(a);
  const y = inflectionSplit(b);
  return x.ending !== y.ending && shortVowels(x.stem) === shortVowels(y.stem);
}

/** A Latin word's sound skeleton: every h dropped (kh → k, jaghon ~ jagahon), ph → f, the s/z/j/sh family
 *  merged (telivijan ~ television), w → v, q and hard c → k, vowels dropped, doubles once.
 *  Two spellings of one word share it ("pooja"/"puja", "bahut"/"bohot", "accha"/"achha"); two
 *  different words rarely do ("aaya"/"gaya", "kal"/"parso"). */
export function latinSkeleton(latin: string): string {
  let s = latin.toLowerCase().replace(/[^a-z]/g, '');
  s = s.replace(/cch/g, 'ch').replace(/ch/g, 'C').replace(/ph/g, 'f').replace(/sh/g, 's');
  s = s.replace(/h/g, '');
  s = s.replace(/[zj]/g, 's').replace(/w/g, 'v').replace(/q/g, 'k').replace(/c/g, 'k').replace(/x/g, 'ks');
  s = s.replace(/[aeiou]/g, '');
  return s.replace(/(.)\1+/g, '$1');
}

let otherWordForms: Map<string, Set<string>> | null = null;

/** Every Latin spelling the word list and the rules give a common Hindi word, with the words
 *  that have it: `hi-latin.json`'s word list and `hi-common.json` (Hindi words from this repo's
 *  own gold sentences). Built on first use. */
function knownForms(): Map<string, Set<string>> {
  if (otherWordForms) return otherWordForms;
  const forms = new Map<string, Set<string>>();
  const add = (latin: string, word: string) => {
    const key = latin.toLowerCase();
    const set = forms.get(key) ?? new Set<string>();
    set.add(word);
    forms.set(key, set);
  };
  for (const [word, latin] of WORDS) add(latin, word);
  for (const raw of (common as { words: string[] }).words) {
    const word = normalizeDevanagari(raw);
    add(romanizeHindi(word), word);
  }
  otherWordForms = forms;
  return forms;
}

/**
 * Round 6 (the user's decision of 2026-12-13, B-1 option c): whether a correction of one
 * Devanagari word's Latin spelling looks like a spelling fix worth asking about, or a different
 * word the recognizer misheard, which is silently not learned. In order: either spelling has
 * `SHORT_WORD_LETTERS` letters or fewer ('short'); the two differ only in Hindi's inflectional
 * ending ('inflection': ladka → ladki, aaya → aayi); the new spelling is how the word list or the
 * rules write another common Hindi word ('other-word': main → mein, aaya → gaya); the sound
 * skeletons differ ('different-word': kal → parso). Otherwise 'ask'. The desktop's
 * `classify_correction` is the same.
 */
export function classifyCorrection(word: string, before: string, after: string): CorrectionVerdict {
  const b = before.toLowerCase();
  const a = after.toLowerCase();
  if (b.replace(/[^a-z]/g, '').length <= SHORT_WORD_LETTERS || a.replace(/[^a-z]/g, '').length <= SHORT_WORD_LETTERS) return 'short';
  if (differOnlyInEnding(a, b)) return 'inflection';
  // Another word, not this one written with or without its nukta (ज्यादा is ज़्यादा).
  const bare = (w: string) => w.split(NUKTA).join('');
  const others = knownForms().get(a);
  if (others && [...others].some((w) => bare(w) !== bare(word))) return 'other-word';
  if (latinSkeleton(a) !== latinSkeleton(b)) return 'different-word';
  return 'ask';
}

/** Round 6: the corrections of a hand edit worth asking about ("Always write पूजा as 'Puja'?");
 *  nothing is learned without the user's yes. */
export function spellingSuggestions(
  originalText: string,
  editedText: string,
  overrides: RomanizeOverrides = NO_OVERRIDES,
): LearnedRomanization[] {
  return correctionCandidates(originalText, editedText, overrides)
    .filter((c) => classifyCorrection(c.word, c.before, c.latin) === 'ask')
    .map(({ word, latin }) => ({ word, latin }));
}

/** The question a device shows for one suggestion. */
export function spellingQuestion(word: string, latin: string): string {
  return `Always write ${word} as ‘${latin}’?`;
}

/**
 * Round 7 (review S6): one answer to a spelling question. No removes it; Yes removes it only once
 * the spelling is stored — a failed write keeps the question (the memo is already the user's,
 * so saving again could not bring it back). `error` is the failure, to show.
 */
export async function answerSpellingAsk<T extends { word: string }>(
  asks: readonly T[],
  ask: T,
  keep: boolean,
  learn: (ask: T) => Promise<unknown>,
): Promise<{ asks: T[]; kept: boolean; error: string | null }> {
  const without = asks.filter((x) => x.word !== ask.word);
  if (!keep) return { asks: without, kept: false, error: null };
  try {
    await learn(ask);
    return { asks: without, kept: true, error: null };
  } catch (e) {
    return { asks: [...asks], kept: false, error: e instanceof Error ? e.message : typeof e === 'string' ? e : 'unknown error' };
  }
}

/** Round 6: the answers, the confirmation, and the Settings list of learned spellings. */
export const SPELLING_YES = 'Yes';
export const SPELLING_NO = 'No';
export const SPELLING_KEPT = 'Spelling kept for new memos';
export const LEARNED_SPELLINGS_LABEL = 'Learned spellings';
export const LEARNED_SPELLINGS_HINT =
  'When you fix how a Hindi word is spelled, Tesseract asks whether to keep it. Kept spellings apply to memos transcribed afterwards.';
export const LEARNED_SPELLINGS_EMPTY = 'None yet.';
export const FORGET_SPELLING_ACTION = 'Delete';

/** What a transcribe step stores for a recognizer's output: the shown text and lines in the
 *  chosen script, and the original's column (null for English with no clean version, which shows as it
 *  is). `clean` (v0.40): the clean version the step made of it (`cleanUpTranscript`). */
export function recognizerTranscript(
  text: string,
  segments: readonly TranscriptSegment[],
  script: HindiScript,
  overrides: RomanizeOverrides = NO_OVERRIDES,
  clean: TranscriptOriginal['clean'] = null,
): { text: string; segments: TranscriptSegment[]; original: string | null } {
  // Round 7 (review B2): the spellings that apply now are kept with the memo.
  const spellings = pinSpellings(text, overrides);
  const original = originalColumn(text, segments, spellings, clean);
  if (original === null) return { text, segments: [...segments], original: null };
  const shown = shownTranscript({ text, segments: segments.length > 0 ? [...segments] : null, spellings, clean }, script);
  return { text: shown.text, segments: shown.segments ?? [], original };
}

/** The column's value for a recognizer's output: JSON when the text holds Devanagari, or has a clean
 *  version (v0.40: the words as heard are kept beside it), else null (an English transcript shows as it
 *  is in either script). A peer from before that reads an English original as none and keeps the words. */
export function originalColumn(
  text: string,
  segments: readonly TranscriptSegment[] | null | undefined,
  spellings: Record<string, string> | null | undefined = null,
  clean: TranscriptOriginal['clean'] = null,
): string | null {
  if (!hasDevanagari(text) && !clean) return null;
  const segs = segments && segments.length > 0 ? segments.map((s) => ({ startMs: s.startMs, endMs: s.endMs, text: s.text })) : null;
  // Round 7: the pinned spellings only when there are any (the column is unchanged otherwise).
  return JSON.stringify({
    text,
    segments: segs,
    ...(spellings && Object.keys(spellings).length > 0 ? { spellings } : {}),
    ...(clean ? { clean } : {}),
  });
}

/** Round 7: an original as its column, pinned spellings included. */
export function originalToColumn(original: TranscriptOriginal): string | null {
  return originalColumn(original.text, original.segments, original.spellings, original.clean);
}

/** The column read back; anything malformed reads as no original (the memo then shows its
 *  stored transcript as it is, which is never wrong, only not convertible). */
export function parseOriginalColumn(raw: unknown): TranscriptOriginal | null {
  let v: unknown = raw;
  if (typeof raw === 'string') {
    if (raw === '') return null;
    try {
      v = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  if (typeof v !== 'object' || v === null) return null;
  const o = v as { text?: unknown; segments?: unknown; spellings?: unknown; clean?: unknown };
  const clean = parseClean(o.clean);
  if (typeof o.text !== 'string' || (!hasDevanagari(o.text) && !clean)) return null;
  let segments: TranscriptSegment[] | null = null;
  if (Array.isArray(o.segments) && o.segments.length > 0) {
    const ok = o.segments.every(
      (s) =>
        typeof s === 'object' &&
        s !== null &&
        typeof (s as TranscriptSegment).startMs === 'number' &&
        typeof (s as TranscriptSegment).endMs === 'number' &&
        typeof (s as TranscriptSegment).text === 'string',
    );
    if (ok) segments = o.segments as TranscriptSegment[];
  }
  // Round 7: pinned spellings, kept only when every entry is a string; otherwise none.
  let spellings: Record<string, string> | null = null;
  if (typeof o.spellings === 'object' && o.spellings !== null && !Array.isArray(o.spellings)) {
    const entries = Object.entries(o.spellings as Record<string, unknown>);
    if (entries.length > 0 && entries.every(([, l]) => typeof l === 'string')) spellings = Object.fromEntries(entries) as Record<string, string>;
  }
  return { text: o.text, segments, ...(spellings ? { spellings } : {}), ...(clean ? { clean } : {}) };
}

/** Whether a memo's transcript follows the script setting: it has an original and nobody
 *  edited it by hand. A hand edit (`'user'`) freezes the words the user saw and saved. */
export function followsHindiScript(original: unknown, transcriptBy: string | null | undefined): boolean {
  return transcriptBy !== 'user' && hasDevanagari(parseOriginalColumn(original)?.text);
}

/** The sentence a memo screen shows under a hand-edited Hindi transcript, which the script
 *  setting no longer changes. */
export const FROZEN_SCRIPT_NOTE =
  'You edited this transcript, so it stays as you wrote it. The Hindi script setting doesn’t change it.';

/** Round 3, changed by round 4 (the user's decision of 2026-12-12): with Devanagari chosen, a
 *  memo edited in Latin offers its original, and while the original shows, the way back. The
 *  user's edit is never lost: it is kept in `transcript_user_edit`, and which of the two a memo
 *  shows is its synced `transcript_view` (no confirmation needed). */
export const OFFER_ORIGINAL_NOTE = 'You edited this in Latin. Show the original Devanagari instead?';
export const OFFER_ORIGINAL_ACTION = 'Show the original Devanagari';
export const SHOWING_ORIGINAL_NOTE = 'Showing the original Devanagari. Your Latin edit is kept.';
export const BACK_TO_EDIT_ACTION = 'Back to my edit';

/** Round 4: a memo's chosen view — its edit (stored as NULL) or the recognizer's original. */
export type TranscriptView = 'edit' | 'original';

export function parseTranscriptView(raw: unknown): TranscriptView {
  return raw === 'original' ? 'original' : 'edit';
}

/** What the memo screen offers under an edited Hindi transcript (round 4): the original
 *  (Devanagari chosen, a Latin edit showing), the way back to the edit (the original showing),
 *  the plain frozen note (any other edited Hindi memo), or nothing. */
export function transcriptViewOffer(
  script: HindiScript,
  original: unknown,
  transcriptBy: string | null | undefined,
  view: unknown,
  shownWords: string | null | undefined,
  stale: unknown = false,
): 'show-original' | 'back-to-edit' | 'frozen' | 'stale' | null {
  // Round 8: an original that no longer matches the words offers nothing; the memo says why. (The
  // desktop serves a stale original as `null` with the mark, so the mark alone decides.)
  // v0.40: an English original (kept for its clean version) has no script to offer.
  const english = parseOriginalColumn(original);
  if (english && !hasDevanagari(english.text)) return null;
  if (stale === true) return 'stale';
  if (!scriptFrozenByEdit(original, transcriptBy)) return null;
  if (script === 'devanagari' && parseTranscriptView(view) === 'original') return 'back-to-edit';
  if (script === 'devanagari' && !hasDevanagari(shownWords ?? '')) return 'show-original';
  return 'frozen';
}

/** Round 8: what a memo whose original no longer matches its words says, in place of the
 *  script offers (both apps). */
export const STALE_ORIGINAL_NOTE =
  'These words came from an earlier version of this memo. Its original Devanagari is kept, but no longer matches, so the Hindi script setting doesn’t change it.';

/** Round 8: two transcripts' timings are the same — the same lines at the same times, whatever
 *  script their text is in. `null`/empty is no lines. */
export function sameTimings(a: readonly TranscriptSegment[] | null | undefined, b: readonly TranscriptSegment[] | null | undefined): boolean {
  const x = a ?? [];
  const y = b ?? [];
  return x.length === y.length && x.every((s, i) => s.startMs === y[i].startMs && s.endMs === y[i].endMs);
}

/** Round 9 (`time_original_by_lines` on the desktop): an untimed original given the lines a peer
 *  timed its shown words with (an older peer's timing pass). `null` when the original is already
 *  timed, there are no lines or words, or no timing keeps the memo's lines readable.
 *
 *  Round 10 (review of round 9, finding 3): the original's words are matched to the lines, not
 *  spread by word count. A loanword phrase makes the counts differ (`चैट जीपीटी` is one word,
 *  "ChatGPT"), and a proportional split could cut it in two: lines "Abhi chat" and "GPT kholo"
 *  under the words "Abhi ChatGPT kholo", which the player rightly refuses, so every time was
 *  lost. Each line now takes the run of the original's words that it is a shown form of
 *  (`originalRepresents`), the run nearest the line's own word count first. Where a line
 *  boundary still falls inside a phrase that is spelled as one (a peer whose lines split it),
 *  the two lines are joined into one, spanning both times. The result is kept only when its
 *  Latin lines join to exactly the memo's Latin words; otherwise `null`, and the memo shows its
 *  words untimed rather than with lines that don't match them. */
export function timeOriginalByLines(
  original: TranscriptOriginal,
  lines: readonly TranscriptSegment[],
  overrides: RomanizeOverrides = NO_OVERRIDES,
): TranscriptOriginal | null {
  if (original.segments && original.segments.length > 0) return null;
  const split = (s: string) => s.split(/\s+/).filter(Boolean);
  const words = split(original.text);
  const timed = lines.filter((l) => split(l.text).length > 0);
  const n = words.length;
  const m = timed.length;
  if (n === 0 || m === 0 || m > n) return null;
  const spellings = original.spellings ?? null;
  const fits = (a: number, b: number, j: number) =>
    originalRepresents({ text: words.slice(a, b).join(' '), segments: null, spellings }, timed[j].text, overrides);
  // ends[j]: where line j's run of words ends. A failed (line, start) pair is never tried again.
  const ends: number[] = [];
  const failed = new Set<number>();
  const align = (j: number, a: number): boolean => {
    if (j === m) return a === n;
    const key = j * (n + 1) + a;
    if (failed.has(key)) return false;
    const count = split(timed[j].text).length;
    // At least one word for each line after this one; a loanword phrase joins a few words at most.
    const most = Math.min(n - a - (m - j - 1), 3 * count + 1);
    const lengths: number[] = [];
    for (let d = 0; count + d <= most || count - d >= 1; d++) {
      if (count + d <= most) lengths.push(count + d);
      if (d > 0 && count - d >= 1 && count - d <= most) lengths.push(count - d);
    }
    for (const len of lengths) {
      if (j === m - 1 && a + len !== n) continue;
      if (fits(a, a + len, j) && align(j + 1, a + len)) {
        ends[j] = a + len;
        return true;
      }
    }
    failed.add(key);
    return false;
  };
  if (!align(0, 0)) return null;
  let start = 0;
  const aligned: TranscriptSegment[] = timed.map((line, j) => {
    const text = words.slice(start, ends[j]).join(' ');
    start = ends[j];
    return { startMs: line.startMs, endMs: line.endMs, text };
  });
  // A boundary inside a phrase spelled as one: the lines it crosses become one. Round 12 (review of
  // round 11, finding 7): through `joinSplitPhrases`, so a phrase over three or more lines is caught.
  const segments = joinSplitPhrases(aligned, originalSpellings(original));
  const result: TranscriptOriginal = { ...original, segments };
  const shown = shownTranscript(result, 'latin');
  const joined = (shown.segments ?? []).map((s) => s.text).join(' ');
  return split(joined).join(' ') === split(shown.text).join(' ') ? result : null;
}

/** Round 4: the words an edited memo shows — the original while the memo's view is the original
 *  and Devanagari is chosen, else the user's edit. The desktop's `user_memo_words` is the same. */
export function userMemoWords(original: TranscriptOriginal, userEdit: string, view: unknown, script: HindiScript): string {
  return script === 'devanagari' && parseTranscriptView(view) === 'original' ? original.text : userEdit;
}

/** Whether to offer the original (round 3's rule, kept for callers): `transcriptViewOffer` says
 *  'show-original'. */
export function offerOriginal(
  script: HindiScript,
  original: unknown,
  transcriptBy: string | null | undefined,
  shownWords: string | null | undefined,
): boolean {
  return transcriptViewOffer(script, original, transcriptBy, null, shownWords) === 'show-original';
}

/** Whether to show `FROZEN_SCRIPT_NOTE`: an edited memo whose recognizer text was Hindi. */
export function scriptFrozenByEdit(original: unknown, transcriptBy: string | null | undefined): boolean {
  return transcriptBy === 'user' && hasDevanagari(parseOriginalColumn(original)?.text);
}
