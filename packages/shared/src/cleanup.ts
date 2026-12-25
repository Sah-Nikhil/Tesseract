/**
 * v0.40 (ADR-0062): tidying a transcript by rules: full stops, names and "I" where the engine writes none
 * (SraVaani), and at Accurate also "umm" and corrections made while speaking.
 *
 * The user's rule of 2026-12-24: a wrong full stop is far worse than a missing one. People pause to
 * think, so **a pause alone never ends a sentence**: the grammar on both sides of it must say so, and
 * in doubt there is no stop (`sentenceEndsAt`). The lists and their reasons are in
 * `packages/shared/romanize/hi-cleanup.json`; `ai::cleanup` on the desktop is the same rules, and
 * `cleanup-parity.json` pins the output both must produce (`bun run romanize:parity`).
 *
 * The words as heard are never changed. A clean version is one entry per word of them, kept in the
 * memo's `transcript_original.clean`, so its lines keep their times and "As heard" still works.
 */
import rules from '../romanize/hi-cleanup.json';
import common from '../romanize/hi-common.json';
import numbers from '../romanize/hi-numbers.json';
import places from '../romanize/hi-places.json';
import { normalizeDevanagari } from './devanagari';
import { capitalizeFirstLetter } from './hindi-script';
import type { TranscriptSegment } from './schema';
import type { SpeechPreference } from './speech-setup';

/** A pause this long may end a sentence; the engines' lines break at the same one (`kPauseMs`). */
const PAUSE_MS = 700;
/** How far after a pause the next sentence's verb is looked for. */
const VERB_REACH = 14;

const LETTER = /[\p{Alphabetic}\p{N}\u0900-\u0963\u0971-\u097F]/u;

/** A word for comparing: lower case, letters, signs and digits only. */
export function cleanupKey(word: string): string {
  return [...normalizeDevanagari(word)].filter((c) => LETTER.test(c)).join('').toLowerCase();
}

/** The same, with its apostrophes ("we're" is not "were") and one nasal sign (चूँकि is चूंकि). */
export function grammarKey(word: string): string {
  const plain = normalizeDevanagari(word).replace(/\u2019/g, "'").replace(/\u0901/g, '\u0902');
  return [...plain].filter((c) => c === "'" || LETTER.test(c)).join('').toLowerCase();
}

/** Each list of `stops` as a set of words and pairs of words. */
const lists = <K extends string>(o: Record<K, readonly string[]>) =>
  Object.fromEntries(
    Object.entries<readonly string[]>(o).map(([k, v]) => [k, new Set(v.map((w) => w.split(' ').map(grammarKey).join(' ')))]),
  ) as unknown as Record<K, ReadonlySet<string>>;
const HI = lists(rules.stops.hi);
const EN = lists(rules.stops.en);
const NOT_SPEAKER = new Set(rules.notSpeaker);
const NAMES = new Map<string, string>([
  ...Object.values(places.places as Record<string, string>).map((n) => [cleanupKey(n), n] as const),
  ...rules.names.map((n) => [cleanupKey(n), n] as const),
]);

/** `findLastIndex`, which the apps' TypeScript target does not have yet. */
function lastIndex<T>(list: readonly T[], is: (item: T, i: number) => boolean): number {
  for (let i = list.length - 1; i >= 0; i--) if (is(list[i], i)) return i;
  return -1;
}

const keySet = (...lists: (readonly string[])[]) => new Set(lists.flat().map(cleanupKey));
const NUMBERS = keySet(Object.keys(numbers.words), Object.keys(numbers.scales), rules.englishNumbers, ['सौ']);
const DAYS_AND_PLACES = new Set([...keySet(Object.keys(places.places), rules.days), ...NAMES.keys()]);
const HESITATIONS = keySet(rules.hesitations);
const COMMON = keySet(common.words);
const ANSWERS = keySet(rules.answers);
const TAKES_AN_ANSWER = keySet(rules.takesAnAnswer);
const SCALES = keySet(rules.scales);
const TENS = keySet(rules.tens);
/** "one" to "nine", what follows "twenty" in one number. */
const ONES = keySet(rules.englishNumbers.slice(0, 9));
const POINTS = keySet(rules.points);
const QUARTERS = keySet(Object.keys(numbers.quarters));
/** What starts a spoken correction, longest first, so "नहीं नहीं" is not read as two single ones. */
const CUES = [
  ...rules.strongCues.map((c) => ({ cue: c.split(' ').map(cleanupKey), strong: true })),
  ...rules.weakCues.map((c) => ({ cue: c.split(' ').map(cleanupKey), strong: false })),
].sort((a, b) => b.cue.length - a.cue.length);

const isDevanagari = (c: string | undefined) => c !== undefined && c >= '\u0900' && c <= '\u097F';
const isHindi = (key: string) => isDevanagari(key[0]);
const isAscii = (w: string) => /^[\x00-\x7F]*$/.test(w);
/** A mark may stand before a closing quote or bracket: `together."`. */
const endsWithMark = (w: string) => /[.?!।॥…,;:]["'”’)\]]*$/.test(w);
const stopped = (w: string) => `${w}${isDevanagari(w[w.length - 1]) ? '।' : '.'}`;

/** The word at `i`, or it and the next one, is in the list (which holds words and pairs). */
const listed = (list: ReadonlySet<string>, words: readonly string[], i: number) =>
  list.has(words[i]) || list.has(`${words[i]} ${words[i + 1]}`);

/** है, था, चाहिए, and the future: जाऊंगा, आएगी, करेंगे, मिलोगे. */
const hindiFinal = (w: string) => HI.finals.has(w) || /[\u0902ेएोओ](?:गा|गी|गे)$/.test(w);
const hindiVerb = (w: string) => hindiFinal(w) || HI.past.has(w) || HI.verbs.has(w);

/** Where the last word that opens a clause is, unless the clause before it was already complete ("ये वो
 *  किताब है जो मुझे चाहिए"). "जब" and "अगर" open the next sentence as easily, so they always wait. */
function waitingOpener(before: readonly string[]): number {
  const at = lastIndex(before, (_, i) => listed(HI.openers, before, i));
  return at > 0 && hindiFinal(before[at - 1]) && !listed(HI.ifs, before, at) ? -1 : at;
}

function hindiEnd(before: readonly string[], next: string): boolean {
  const n = before.length;
  if (n < 3 || !(hindiFinal(before[n - 1]) || HI.past.has(before[n - 1])) || HI.pointing.has(before[n - 2])) return false;
  for (let i = Math.max(0, n - 5); i < n; i++) if (listed(HI.frames, before, i)) return false;
  // "जो किताब मेज पर रखी है" and "अगर बारिश होती है" still wait for their other half.
  const opener = waitingOpener(before);
  if (opener < 0) return true;
  const rest = before.slice(opener + 1);
  const answered = rest.some((w) => HI.answers.has(w));
  return rest.filter(hindiFinal).length >= 2 && (answered || !HI.third.has(next));
}

const englishVerb = (words: readonly string[], i: number) =>
  EN.verbs.has(words[i]) || words[i].endsWith('ed') || (i > 0 && EN.starters.has(words[i - 1]));

function englishEnd(before: readonly string[], after: readonly string[]): boolean {
  const n = before.length;
  if (n < 4 || before.some(isHindi) || EN.never.has(before[n - 1]) || EN.verbs.has(before[n - 1])) return false;
  if (before.slice(-3).some((w) => EN.frames.has(w))) return false;
  const verb = before.findIndex((_, i) => englishVerb(before, i));
  if (verb < 0 || verb === n - 1) return false;
  // "when i get home" waits for its other half; "the app crashes when i upload a photo" does not.
  const opener = before.findIndex((w) => EN.openers.has(w));
  if (opener >= 0 && (opener < verb || !before.some((_, i) => i > opener + 1 && englishVerb(before, i)))) return false;
  if (listed(EN.resets, after, 0)) return true;
  // "the file | you sent me": a clause can hang on this noun, unless the next one has its own object.
  if (!before.slice(-4).some((w) => EN.heads.has(w))) return true;
  return EN.filled.has(after[2]) || (EN.be.has(after[1]) && !['i', 'we', 'you'].includes(after[0]) && !after[2].endsWith('ing'));
}

function starts(after: readonly string[]): boolean {
  if (after.length < 3) return false;
  // "राहुल ने बताया": a doer opens a sentence too, but not "जिसने" or "और राहुल ने".
  const doer = (after[1] === 'ने' || after[2] === 'ने') && !HI.openers.has(after[0]) && !HI.waits.has(after[0]);
  if (doer || listed(HI.starters, after, 0)) return after.slice(1, VERB_REACH).some(hindiVerb);
  if (listed(EN.resets, after, 0) || EN.starters.has(`${after[0]} ${after[1]}`)) return true;
  if (!EN.starters.has(after[0])) return false;
  // "surely i will | she said": who said it, not a new sentence.
  if (after[0] !== 'i' && EN.said.has(after[1])) return false;
  if (after[0] === 'there') return EN.be.has(after[1]);
  return after[0].includes("'") || ['please', 'lets', 'im', 'ive'].includes(after[0]) || EN.pronouns.has(after[0]) || EN.verbs.has(after[1]);
}

/** Whether a sentence ends between `before` (the words since the last full stop) and `after` (the
 *  words up to the next pause), given that there is a pause between them. Both as `grammarKey`s. */
export function sentenceEndsAt(before: readonly string[], after: readonly string[]): boolean {
  // "it … it was": the same word again is someone starting over.
  if (before.length === 0 || before[before.length - 1] === after[0] || !starts(after)) return false;
  return isHindi(before[before.length - 1]) ? hindiEnd(before, after[0]) : englishEnd(before, after);
}

/** Whether a full stop cannot stand between these words, wherever it came from (the desktop's AI model
 *  puts its own): the sentence visibly goes on. */
export function stopImpossible(before: readonly string[], after: readonly string[]): boolean {
  const n = before.length;
  if (n === 0 || after.length === 0) return false;
  const last = before[n - 1];
  if (HI.waits.has(after[0]) || HI.links.has(last) || EN.links.has(last)) return true;
  if (!isHindi(last)) return false;
  // "problem ये है | …", "मुझे लगता है | ये ठीक है".
  if (hindiFinal(last) && HI.pointing.has(before[n - 2])) return true;
  if (hindiFinal(last) && [2, 3].some((k) => n >= k && listed(HI.frames, before, n - k))) return true;
  const opener = waitingOpener(before);
  if (opener < 0) return false;
  const rest = before.slice(opener + 1);
  return rest.filter(hindiVerb).length < 2 && !rest.some((w) => HI.answers.has(w));
}

/** The listed name two neighbouring words spell, when it has a capital where the second begins
 *  ("chat gpt" → ChatGPT). Never a place: "let's go a little" is not Goa. */
function twoWordName(first: string, second: string): string | null {
  const a = cleanupKey(first);
  const b = cleanupKey(second);
  if (a.length < 2 || b === '' || !isAscii(first) || !isAscii(second) || endsWithMark(first)) return null;
  const name = NAMES.get(a + b);
  return name && isAscii(name) && /^[A-Z]/.test(name.slice(a.length)) ? name : null;
}

/** `name` in place of the letters of `word`, which keeps its brackets, quotes and marks. */
function renamed(word: string, name: string): string {
  const chars = [...word];
  const first = chars.findIndex((c) => LETTER.test(c));
  const last = lastIndex(chars, (c) => LETTER.test(c));
  return first < 0 ? name + word : chars.slice(0, first).join('') + name + chars.slice(last + 1).join('');
}

/** "i" and "i'm" are the speaker; the i of "i phone" or of a spelled-out "a i" is not. */
function speaker(words: readonly string[], i: number): string | null {
  const w = words[i];
  if (/^i['’](?:m|ll|ve|d)$/.test(w)) return `I${w.slice(1)}`;
  if (w !== 'i') return null;
  const lone = (x: string | undefined) => x !== undefined && /^[b-hj-z]$|^a$/i.test(x);
  const next = words[i + 1];
  if (next === 'i') return speaker(words, i + 1);
  if (lone(words[i - 1]) || (lone(next) && next !== 'a') || (next !== undefined && NOT_SPEAKER.has(next))) return null;
  return 'I';
}

const splitWords = (t: string) => t.split(/\s+/).filter(Boolean);

type Kind = 'number' | 'day-or-place' | 'other';
const kind = (w: string): Kind =>
  NUMBERS.has(w) || /^[0-9]+$/.test(w) ? 'number' : DAYS_AND_PLACES.has(w) ? 'day-or-place' : 'other';
const same = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((w, i) => w === b[i]);

const endsASentence = (w: string) => /[.?!।॥]["'”’)\]]*$/.test(w);
const MARKS = /[.?!।॥…,;:]+$/;
/** Whether the word opens or closes a quotation or a bracket. */
const hasQuote = (w: string) => /["“”()[\]]|^['‘]|['’]$/.test(w);
/** Whether the speaker broke off after this word, by a mark of the engine's. */
const breaksOff = (w: string) => endsWithMark(w) || /[-–—]$/.test(w);

const isDigits = (w: string) => /^[0-9]+$/.test(w);
/** Whether the numbers at `k - 1` and `k` are parts of one, as in "दो सौ" and "twenty five". Not across a mark, and
 *  not two in digits ("March 3, 5 people"). Null: it can't be told ("three five"). */
function oneNumber(raw: readonly string[], n: readonly string[], k: number): boolean | null {
  if (breaksOff(raw[k - 1]) || (isDigits(n[k - 1]) && isDigits(n[k]))) return false;
  return SCALES.has(n[k - 1]) || SCALES.has(n[k]) || (TENS.has(n[k - 1]) && ONES.has(n[k])) || null;
}

/** Where the number that ends or goes on at `from` starts, or -1 when it can't be told. */
function numberStart(raw: readonly string[], n: readonly string[], from: number): number {
  while (from > 0 && kind(n[from - 1]) === 'number') {
    const one = oneNumber(raw, n, from);
    if (one === null) return -1;
    if (!one) return from;
    from--;
  }
  if (from === 0 || breaksOff(raw[from - 1])) return from;
  // "साढ़े पाँच" is one number; "5 point 5" and "two hundred and fifty" are left alone.
  if (QUARTERS.has(n[from - 1])) return from - 1;
  return POINTS.has(n[from - 1]) || (n[from - 1] === 'and' && SCALES.has(n[from - 2])) ? -1 : from;
}

/** The words a spoken correction replaces, cue included, as [from, to): "X s, no, Y s" with the same words `s`
 *  said twice loses "X s, no". `raw` are the words as they stand, `ownMarks` whether their engine punctuates.
 *
 *  A plain "no" or "नहीं" is a cue only between two numbers, and only where it can't be an answer. With days
 *  and places it is how one says "not X, but Y"; "1 for no, 2 for yes" has the shape of a correction and is
 *  none; and after a question any "no" is its answer. In doubt every word stays: a correction missed is far better
 *  than words lost. */
function firstRepair(raw: readonly string[], ownMarks: boolean): [number, number] | null {
  const n = raw.map(cleanupKey);
  for (let i = 1; i < n.length; i++) {
    for (const { cue, strong } of CUES) {
      const after = i + cue.length;
      if (after >= n.length || !same(n.slice(i, after), cue)) continue;
      if (/\?["'”’)\]]*$/.test(raw[i - 1])) continue;
      const answers = TAKES_AN_ANSWER.has(n[i - 1]) || hindiVerb(grammarKey(raw[i - 1])) || (isAscii(n[i - 1]) && n[i - 1].endsWith('ed'));
      if (!strong && (answers || (ownMarks && !breaksOff(raw[i - 1])))) continue;
      let best: { same: number; from: number } | null = null;
      for (let a = 1; a <= 3; a++) {
        for (let b = 1; b <= 3; b++) {
          for (let s = 6; s >= 1; s--) {
            if (i < s + a || after + b + s > n.length || !same(n.slice(i - s, i), n.slice(after + b, after + b + s))) continue;
            // "5 votes no, 6 votes yes".
            if (ANSWERS.has(n[after + b + s])) continue;
            const x = n.slice(i - s - a, i - s);
            const y = n.slice(after, after + b);
            if (same(x, y) || x.some((w) => y.includes(w) && kind(w) !== 'number')) continue;
            const one = (w: readonly string[]) => (w.every((k) => kind(k) === kind(w[0])) ? kind(w[0]) : null);
            const whole = (from: number, to: number) => {
              for (let k = from + 1; k < to; k++) if (!oneNumber(raw, n, k)) return false;
              return true;
            };
            if (one(x) === 'number' && one(y) === 'number' && !(whole(i - s - a, i - s) && whole(after, after + b))) continue;
            const sameKind = one(x) === one(y) && (one(x) === 'number' || (one(x) === 'day-or-place' && strong));
            const named = strong && a === 1 && b === 1 && s >= 2 && kind(x[0]) === kind(y[0]) && !COMMON.has(x[0]) && !COMMON.has(y[0]);
            if ((sameKind || named) && (best === null || s > best.same)) best = { same: s, from: i - s - a };
          }
        }
      }
      if (best) {
        const from = kind(n[best.from]) === 'number' ? numberStart(raw, n, best.from) : best.from;
        if (from < 0) continue;
        // Half of a quotation would stay behind.
        if (raw.slice(from, after).some(hasQuote)) continue;
        return [from, after];
      }
    }
  }
  return null;
}

const isUpper = (c: string | undefined) => c !== undefined && /\p{Uppercase}/u.test(c);
const upperLater = (w: string) => [...w].slice(1).some(isUpper);
/** A capital at the start, unless the word has one of its own further on ("iPhone"). */
const withCapital = (w: string) => (upperLater(w) ? w : capitalizeFirstLetter(w));
const withoutCapital = (w: string) => (/^[A-Z]/.test(w) && !upperLater(w) ? w[0].toLowerCase() + w.slice(1) : w);

const opensWithACapital = (words: readonly string[], first: number) => {
  const before = lastIndex(words, (w, i) => i < first && w !== '');
  return isUpper([...words[first]][0]) && (before < 0 || endsASentence(words[before]));
};

/** The capital of the word after the ones left out, `last` being the last of them. It opens the sentence now when
 *  they did (`opened`), and no longer does when it stood after their full stop (`ended`) and none is left
 *  before it. */
function settleCapital(words: string[], last: number, opened: boolean, ended: boolean): void {
  const before = lastIndex(words, (w, i) => i < last && w !== '');
  const next = words.findIndex((w, i) => i > last && w !== '');
  if (next < 0) return;
  if (opened) words[next] = withCapital(words[next]);
  else if (ended && before >= 0 && !endsASentence(words[before])) {
    // Only words that are never names.
    const k = grammarKey(words[next]);
    const small = (EN.never.has(k) || EN.starters.has(k)) && !k.startsWith("i'") && k !== 'i';
    if (small || kind(cleanupKey(words[next])) === 'number') words[next] = withoutCapital(words[next]);
  }
}

/** A hesitation is said between two words, so an engine's marks around it belong to them: "So, um, I left" loses
 *  both commas, and "I left, um." keeps its full stop. */
function leaveOutHesitation(words: string[], i: number): void {
  const before = lastIndex(words, (w, k) => k < i && w !== '');
  const after = words.findIndex((w, k) => k > i && w !== '');
  const mark = MARKS.exec(words[i])?.[0] ?? '';
  const opened = opensWithACapital(words, i);
  let ended = endsASentence(mark);
  words[i] = '';
  if (before >= 0 && !endsASentence(words[before]) && cleanupKey(words[before]) !== '') {
    // "I went to, um. The shop": no sentence ends with "to".
    const k = grammarKey(words[before]);
    const canEnd = !EN.never.has(k) && !EN.links.has(k) && !HI.links.has(k);
    if (ended && canEnd) {
      words[before] = words[before].replace(MARKS, '') + mark;
      ended = false;
    } else if (words[before].endsWith(',') && (mark === ',' || ended || after < 0)) words[before] = words[before].slice(0, -1);
  }
  // "So — um — I left" keeps one dash.
  if (before >= 0 && after >= 0 && cleanupKey(words[before]) === '' && cleanupKey(words[after]) === '') words[after] = '';
  settleCapital(words, i, opened, ended);
}

/** Accurate's rules: hesitation sounds and corrected words left out ('').
 *
 *  What goes takes its own marks along, and what stays keeps the marks it had: the "." after a "No." ends no
 *  sentence once the "No." is gone. Only a hesitation differs (`leaveOutHesitation`). */
function dropHesitationsAndRepairs(words: string[], ownMarks: boolean): void {
  for (let i = 0; i < words.length; i++) {
    // "ER" and "UM" are names, not sounds; "Um" opens a sentence.
    if (HESITATIONS.has(cleanupKey(words[i])) && !upperLater(words[i]) && !hasQuote(words[i])) leaveOutHesitation(words, i);
  }
  for (;;) {
    const kept = words.flatMap((w, i) => (w === '' ? [] : [i]));
    const gone = firstRepair(kept.map((i) => words[i]), ownMarks);
    if (!gone) return;
    const [first, last] = [kept[gone[0]], kept[gone[1] - 1]];
    const ended = endsASentence(words[last]);
    const opened = opensWithACapital(words, first);
    words.fill('', first, last + 1);
    settleCapital(words, last, opened, ended);
  }
}

/** Whether the engine that wrote `text` punctuates. Its marks and capitals are then left as they are. */
export function hasOwnMarks(text: string): boolean {
  return splitWords(text).some((w) => endsASentence(w) || w.endsWith(','));
}

/**
 * The rules' clean version of a memo: one entry per word of `text`, '' for one left out or joined to its
 * neighbour ("chat gpt"). `segments` are the engine's timed lines of the same words; without them there are
 * no pauses, and only the memo's end gets a full stop. The capital after a full stop is added where the
 * transcript is shown (`capitalizeSentences`). `complete` false: the engine stopped early, so the last word ends
 * nothing. `accurate`: hesitation sounds and corrected words go too. Null: no words.
 */
export function cleanUpTranscript(
  text: string,
  segments: readonly TranscriptSegment[] | null | undefined,
  { complete = true, accurate = false }: { complete?: boolean; accurate?: boolean } = {},
): { words: string[] } | null {
  const words = splitWords(text);
  if (accurate) dropHesitationsAndRepairs(words, hasOwnMarks(text));
  if (words.every((w) => w === '')) return null;
  const heard = [...words];
  const stops = stopsAt(heard, segments ?? []);
  for (let i = 0; i < words.length; i++) {
    const pair = i + 1 < words.length ? twoWordName(words[i], words[i + 1]) : null;
    if (pair) {
      words[i] = renamed(words[i + 1], pair);
      words[++i] = '';
      continue;
    }
    const name = isAscii(words[i]) ? NAMES.get(cleanupKey(words[i])) : undefined;
    if (name && !name.includes(' ')) words[i] = renamed(words[i], name);
    else words[i] = speaker(heard, i) ?? words[i];
  }
  for (const at of stops) {
    const last = lastIndex(words, (w, i) => i < at && w !== '');
    if (last >= 0 && !endsWithMark(words[last])) words[last] = stopped(words[last]);
  }
  const end = lastIndex(words, (w) => w !== '');
  if (complete && !endsWithMark(words[end])) words[end] = stopped(words[end]);
  return { words };
}

/** How many words come before each full stop the pauses between `segments` allow. Words already left out
 *  ("umm") are not there for the grammar either. */
function stopsAt(words: readonly string[], segments: readonly TranscriptSegment[]): number[] {
  const counts = segments.map((s) => splitWords(s.text).length);
  // Lines that are not these words can't say where they pause.
  if (counts.reduce((a, b) => a + b, 0) !== words.length) return [];
  const pauses: number[] = [];
  let at = 0;
  for (let k = 0; k + 1 < segments.length; k++) {
    at += counts[k];
    if (at > 0 && at < words.length && segments[k + 1].startMs - segments[k].endMs >= PAUSE_MS && pauses[pauses.length - 1] !== at) pauses.push(at);
  }
  const said = (from: number, to?: number) => words.slice(from, to).filter((w) => w !== '').map(grammarKey);
  const out: number[] = [];
  let from = 0;
  pauses.forEach((p, k) => {
    from = Math.max(from, lastIndex(words, (w, i) => i < p - 1 && endsASentence(w)) + 1);
    if (!sentenceEndsAt(said(from, p), said(p, pauses[k + 1]))) return;
    out.push(p);
    from = p;
  });
  return out;
}

/**
 * What the phone's transcribe step keeps beside the words, by its AI level (the user's decision of
 * 2026-12-24: a memo follows the level of the device that wrote it).
 *
 * - Fast: nothing, every word as heard.
 * - Balanced: the rules, for an engine that writes no punctuation (`unpunctuated`).
 * - Accurate: "umm" and spoken corrections go as well, whatever the engine, and `pending` 0 asks the desktop's
 *   AI model to finish the memo once it arrives there. Without a desktop, or a model on it, this version stays.
 *
 * The rules know Hindi and English; a memo that may be in another language stays as it was heard.
 */
export function phoneCleanVersion(
  text: string,
  segments: readonly TranscriptSegment[],
  memo: { languages: readonly string[]; complete: boolean; level: SpeechPreference; unpunctuated: boolean },
): { words: string[]; pending?: number } | null {
  const accurate = memo.level === 'accurate';
  if (memo.level === 'fast' || !(accurate || memo.unpunctuated)) return null;
  if (!memo.languages.every((l) => l === 'hi' || l === 'en')) return null;
  // `phoneMemosKeepEveryWord`: the one switch for a phone memo's words, read by the desktop too.
  const clean = cleanUpTranscript(text, segments, { complete: memo.complete, accurate: accurate && !rules.phoneMemosKeepEveryWord });
  return clean && (accurate ? { ...clean, pending: 0 } : clean);
}
