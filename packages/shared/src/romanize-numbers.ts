/**
 * v0.40 (the user's decision of 2026-12-23): Hindi number words as digits, when a transcript is
 * shown in Latin letters ("बारह तेरह को" → "12, 13 ko"). The speech model writes numbers as
 * they are said; the original keeps them that way.
 *
 * From 10 up, and any number said in parts ("दो हज़ार छब्बीस" → 2026), always. 0 to 9 only where
 * it is clearly a date, a time or an amount: before a unit ("एक मार्च", never "एक बात"), or before
 * "से" and a number that becomes digits ("एक से सात तारीख"). Six or more single digits in a row are
 * a phone number. Clock times: "साढ़े पाँच बजे" → "5:30 baje".
 *
 * The desktop's `ai::numbers` is the same rule; `romanize-parity.json` pins both.
 */
import data from '../romanize/hi-numbers.json';
import { normalizeDevanagari } from './devanagari';

const set = (list: readonly string[]) => new Set(list.map(normalizeDevanagari));
const map = <T>(o: Record<string, T>) => new Map(Object.entries(o).map(([k, v]) => [normalizeDevanagari(k), v] as const));

const WORDS = map<number>(data.words);
const SCALES = map<number>(data.scales);
const HUNDRED = normalizeDevanagari(data.hundred);
const UNITS = set(data.units);
const HUNDRED_UNITS = set(data.hundredUnits);
const LATIN_UNITS = new Set(data.latinUnits);
const LINKS = set(data.links);
const CLOCK = set(data.clock);
const QUARTERS = map<number>(data.quarters);
const HALVES = map<string>(data.halves);
const ORDINALS = map<string>(data.ordinals);
const VAGUE = set(data.vagueCounts);
const TWO_FOLLOWS = set(data.twoFollows);
const SCALE_NAMES: Record<string, string> = data.scaleNames;

const SPACES = /^ +$/;

/** 10000 → "10,000", 1250000 → "12,50,000". Four digits stay plain: they are often years. */
function grouped(n: number): string {
  const s = String(n);
  if (s.length <= 4) return s;
  const head = s.slice(0, -3).replace(/\B(?=(\d\d)+$)/g, ',');
  return `${head},${s.slice(-3)}`;
}

/**
 * The number starting at `norms[k]` (normalised Devanagari words; `gaps[i]` is the text before
 * word i, and `gaps[norms.length]` the text after the last): how many words it takes and what it
 * is written as, or null when the words stay words. `keep` says a word has a learned spelling.
 */
export function numberAt(
  norms: readonly string[],
  gaps: readonly string[],
  k: number,
  keep: (word: string) => boolean = () => false,
): { length: number; output: string } | null {
  const joined = (i: number) => i < norms.length && SPACES.test(gaps[i]) && !keep(norms[i]);
  if (keep(norms[k])) return null;

  // Clock times said with a fraction, only before "बजे".
  if (HALVES.has(norms[k])) return joined(k + 1) && CLOCK.has(norms[k + 1]) ? { length: 1, output: HALVES.get(norms[k])! } : null;
  if (QUARTERS.has(norms[k])) {
    const hour = joined(k + 1) ? WORDS.get(norms[k + 1]) : undefined;
    if (hour === undefined || hour < 1 || hour > 12 || !joined(k + 2) || !CLOCK.has(norms[k + 2])) return null;
    const minutes = QUARTERS.get(norms[k])!;
    if (minutes > 0) return { length: 2, output: `${hour}:${minutes}` };
    return { length: 2, output: `${hour === 1 ? 12 : hour - 1}:${60 + minutes}` };
  }
  // "साढ़े पाँच हज़ार": the number after a fraction is not that number.
  if (k > 0 && SPACES.test(gaps[k]) && (QUARTERS.has(norms[k - 1]) || HALVES.has(norms[k - 1]))) return null;

  // What follows word `end - 1`: a unit in Devanagari or in Latin letters.
  const before = (end: number, units: ReadonlySet<string>) => {
    if (end < norms.length && SPACES.test(gaps[end])) return units.has(norms[end]);
    const latin = /^ *(%|[A-Za-z]+)/.exec(gaps[end] ?? '');
    return latin !== null && LATIN_UNITS.has(latin[1].toLowerCase());
  };

  const previous = k > 0 && SPACES.test(gaps[k]) ? norms[k - 1] : '';
  // A hundred alone is 100, but not what a fraction or a vague count left over: "साढ़े तीन सौ" is 350.
  if (norms[k] === HUNDRED) {
    return !WORDS.has(previous) && !VAGUE.has(previous) && before(k + 1, HUNDRED_UNITS) ? { length: 1, output: '100' } : null;
  }
  if (!WORDS.has(norms[k])) return null;
  // "पाँच छह हज़ार" is five or six thousand and "दो दो हज़ार" two thousand each, never 5 and 6000:
  // two counts before one "सौ" or scale stay in words, both of them.
  const multiplied = (i: number) => i < norms.length && WORDS.has(norms[i]) && joined(i + 1) && (norms[i + 1] === HUNDRED || SCALES.has(norms[i + 1]));
  if (multiplied(k) && WORDS.has(previous)) return null;

  // Digits said one by one.
  let run = 0;
  while ((run === 0 || joined(k + run)) && (WORDS.get(norms[k + run]) ?? 10) < 10) run++;
  if (run >= data.spelledDigits) return { length: run, output: norms.slice(k, k + run).map((w) => WORDS.get(w)).join('') };

  // "ग्यारह पैंतालीस बजे" is 11:45; "दस ग्यारह बजे" is ten or eleven.
  const hour = WORDS.get(norms[k])!;
  const minute = joined(k + 1) ? (WORDS.get(norms[k + 1]) ?? 0) : 0;
  if (hour >= 1 && hour <= 12 && minute > 12 && minute < 60 && joined(k + 2) && CLOCK.has(norms[k + 2])) {
    return { length: 2, output: `${hour}:${minute}` };
  }

  // One count, "पच्चीस" or "पाँच सौ बीस", and where it ends.
  const count = (i: number): { value: number; end: number } => {
    const value = WORDS.get(norms[i])!;
    if (value === 0 || !joined(i + 1) || norms[i + 1] !== HUNDRED) return { value, end: i + 1 };
    return tail(value * 100, i + 2);
  };
  // "दो" is also "give": "पाँच सौ दो" is 500 to give, unless a unit, a scale or a word like "में"
  // follows it ("दो हज़ार दो में"). A word with a "सौ" of its own starts the next number:
  // "तीन सौ चार सौ" is 300 to 400. With a scale the sizes tell: "पाँच सौ एक हज़ार" is 500 to 1000,
  // but nobody says 100 to 20,000, so "एक सौ बीस हज़ार" is 1,20,000.
  const tail = (value: number, i: number): { value: number; end: number } => {
    const own = multiplied(i) && (norms[i + 1] === HUNDRED || WORDS.get(norms[i])! * SCALES.get(norms[i + 1])! <= 10 * value);
    const more = joined(i) && !own ? (WORDS.get(norms[i]) ?? 0) : 0;
    const counted = more !== 2 || before(i + 1, UNITS) || (joined(i + 1) && (SCALES.has(norms[i + 1]) || TWO_FOLLOWS.has(norms[i + 1])));
    return more > 0 && counted ? { value: value + more, end: i + 1 } : { value, end: i };
  };

  let total = 0;
  let last = Infinity;
  let scales = 0;
  let end = k;
  let name = '';
  for (let i = k; ; ) {
    const c = count(i);
    const scale = joined(c.end) ? SCALES.get(norms[c.end]) : undefined;
    if (scale === undefined) {
      // The rest below the last scale: "दो हज़ार | छब्बीस".
      if (scales === 0) [total, end] = [c.value, c.end];
      else if (norms[i + 1] === HUNDRED && c.end > i + 1) [total, end] = [total + c.value, c.end];
      else ({ value: total, end } = tail(total, i));
      break;
    }
    // "पाँच हज़ार दस हज़ार" is two numbers.
    if (scale >= last || c.value === 0) {
      if (scales === 0) [total, end] = [c.value, c.end];
      break;
    }
    total += c.value * scale;
    end = c.end + 1;
    last = scale;
    scales++;
    name = `${c.value} ${SCALE_NAMES[scale] ?? ''}`;
    i = end;
    if (!joined(i) || !WORDS.has(norms[i])) break;
  }
  const words = end - k;
  if (words === 1 && joined(end) && multiplied(end)) return null;
  // "ग्यारह वीं सदी": the recognizer writes the ending apart.
  const ordinal = joined(end) ? ORDINALS.get(norms[end]) : undefined;
  if (ordinal !== undefined && total >= 5) return { length: words + 1, output: `${total}${ordinal}` };
  // "पाँच लाख" reads better as "5 lakh" than as "5,00,000".
  if (scales === 1 && SCALE_NAMES[last] !== undefined && total === Number(name.split(' ')[0]) * last) return { length: words, output: name };
  if (words === 1 && total < 10) {
    const linked = joined(k + 1) && LINKS.has(norms[k + 1]) && joined(k + 2) && numberAt(norms, gaps, k + 2, keep) !== null;
    if (!before(k + 1, UNITS) && !linked) return null;
  }
  return { length: words, output: grouped(total) };
}
