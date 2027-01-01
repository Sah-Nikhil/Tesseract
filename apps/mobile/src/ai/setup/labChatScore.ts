import { parseMold } from '../moldParse';
import { LAB_LLAMA_RN_VERSION } from './labChatCatalog';
import {
  LAB_CHAT_FIXTURES_VERSION,
  LAB_CHAT_LANGUAGES,
  LAB_QUESTIONS,
  LAB_TRANSCRIPTS,
  type LabChatLanguage,
  type LabExpected,
  type LabQuestion,
  type LabTranscript,
} from './labChatFixtures';
import type { LabChatModelRecord, LabChatRow } from './labChatRun';

// Lab only: grades a chat-model results file. Runs on the PC (`scripts/chat-model-lab.ts`),
// never on the phone; it lives here so jest covers it beside the fixtures it grades against.
//
// The rules catch what can be checked by rule: the value, its unit, the script, the cited notes,
// visible thinking and values no note gave. They cannot catch a wrong claim made in words, so the
// report also prints every reply for a person to read.

// ---- Normalising -----------------------------------------------------------------------------

const MONTHS: readonly (readonly string[])[] = [
  ['january', 'jan', 'janvari', 'janwari', 'जनवरी'],
  ['february', 'feb', 'farvari', 'farwari', 'फरवरी'],
  ['march', 'mar', 'मार्च'],
  ['april', 'apr', 'aprail', 'अप्रैल'],
  ['may', 'mai', 'मई'],
  ['june', 'jun', 'joon', 'जून'],
  ['july', 'jul', 'julai', 'जुलाई'],
  ['august', 'aug', 'agast', 'अगस्त'],
  ['september', 'sept', 'sep', 'sitambar', 'सितंबर', 'सितम्बर'],
  ['october', 'oct', 'aktubar', 'अक्टूबर', 'अक्तूबर'],
  ['november', 'nov', 'navambar', 'नवंबर', 'नवम्बर'],
  ['december', 'dec', 'disambar', 'दिसंबर', 'दिसम्बर'],
];

/** Hours after "half past" in Hindi (`साढ़े चार` = 4:30), from three up. */
const HALF_PAST: readonly (readonly [number, readonly string[]])[] = [
  [3, ['teen', 'तीन']],
  [4, ['char', 'chaar', 'चार']],
  [5, ['paanch', 'panch', 'पांच']],
  [6, ['chhah', 'chhe', 'che', 'छह', 'छः']],
  [7, ['saat', 'सात']],
  [8, ['aath', 'आठ']],
  [9, ['nau', 'नौ']],
  [10, ['das', 'दस']],
  [11, ['gyarah', 'ग्यारह']],
  [12, ['barah', 'बारह']],
];

const CURRENCY = /₹|\brs\.?(?![a-z])|\binr\b|\brupees?\b|\brupa(?:ye|y|iye|ya)\b|\brupiye?\b|रुपय[ेोा]|रुपए|रू\.?(?![\u0900-\u097F])|रु\.?(?![\u0900-\u097F])/g;

/** Nukta off, chandrabindu to anusvara: रियाज़ = रियाज, पाँच = पांच. */
function oneSpelling(text: string): string {
  return text.normalize('NFD').replace(/\u093C/g, '').normalize('NFC').replace(/\u0901/g, '\u0902');
}

/** Lower case, ASCII digits, one spelling per Devanagari sound that is written two ways. */
export function normalise(text: string): string {
  let t = text.normalize('NFKC').toLowerCase();
  t = t.replace(/[\u0966-\u096F]/g, (d) => String(d.charCodeAt(0) - 0x0966));
  t = oneSpelling(t);
  t = t.replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[‐‑‒–—]/g, '-');
  t = t.replace(/(\d),(?=\d{2,3}(?!\d))/g, '$1');
  t = t.replace(CURRENCY, ' ₹ ');
  t = t.replace(/\b(usb|type)[\s-]*c\b/g, '$1-c');
  return t.replace(/\s+/g, ' ').trim();
}

const word = (alternatives: readonly string[]) => alternatives.map(oneSpelling).join('|');

// ---- Values ----------------------------------------------------------------------------------

/** A checkable value: a time on the 12-hour clock with its half of the day when known, a date,
 *  a code (`c04`, `65w`) or a plain number. */
export type LabValue =
  | { kind: 'time'; hour: number; minute: number; half: 'am' | 'pm' | null }
  | { kind: 'date'; month: number; day: number }
  | { kind: 'code'; code: string }
  | { kind: 'number'; value: number };

const MORNING = /\b(am|a\.m\.?|subah|savere|morning)(?![a-z])|सुबह|सवेरे/;
const LATER = /\b(pm|p\.m\.?|shaam|sham|dopahar|dopeher|raat|evening|afternoon|night|tonight)\b|शाम|दोपहर|रात/;

function halfOfDay(around: string): 'am' | 'pm' | null {
  if (LATER.test(around)) return 'pm';
  return MORNING.test(around) ? 'am' : null;
}

function timeValue(hour: number, minute: number, around: string, twoDigits: boolean): LabValue | null {
  if (hour > 23 || minute > 59) return null;
  const half = hour >= 13 ? 'pm' : (halfOfDay(around) ?? (twoDigits && hour < 10 ? 'am' : null));
  return { kind: 'time', hour: hour % 12, minute, half };
}

/** Every value in a text, each once. Citations must be removed first (`withoutCitations`). */
export function extractValues(text: string): LabValue[] {
  let t = ` ${normalise(text)} `;
  const found: LabValue[] = [];
  const take = (pattern: RegExp, read: (m: RegExpExecArray, around: string) => LabValue | null) => {
    t = t.replace(pattern, (...args) => {
      const groups = args as unknown[];
      const at = groups.findIndex((a) => typeof a === 'number') as number;
      const offset = groups[at] as number;
      const whole = groups[0] as string;
      const around = t.slice(Math.max(0, offset - 14), offset + whole.length + 14);
      const value = read(groups.slice(0, at) as unknown as RegExpExecArray, around);
      if (!value) return whole;
      found.push(value);
      return ' ';
    });
  };
  const half = '(?:saadhe|sadhe|saade|sade|saarhe|sarhe|साढे)';
  for (const [hour, names] of HALF_PAST) {
    take(new RegExp(`${half}\\s+(?:${word(names)}|${hour})(?![a-z\\u0900-\\u097F\\d])`, 'g'), (_, a) => timeValue(hour, 30, a, false));
  }
  take(/(?<![\d.:])(\d{1,2}):(\d{2})(?![\d:])/g, (m, a) => timeValue(Number(m[1]), Number(m[2]), a, m[1]!.length === 2));
  take(/(?<![\d.:])(\d{1,2})\.(\d{2})(?=\s*(?:am\b|pm\b|a\.m|p\.m|baje|बजे))/g, (m, a) =>
    timeValue(Number(m[1]), Number(m[2]), a, m[1]!.length === 2),
  );
  take(/(?<![\d.:])(\d{1,2})(?=\s*(?:am\b|pm\b|a\.m|p\.m|o'clock|baje|बजे))/g, (m, a) => timeValue(Number(m[1]), 0, a, false));
  take(/(?<!\d)(\d{4})-(\d{2})-(\d{2})(?!\d)/g, (m) => ({ kind: 'date', month: Number(m[2]), day: Number(m[3]) }));
  MONTHS.forEach((names, i) => {
    const month = `(?:${word(names)})(?![a-z\\u0900-\\u097F])`;
    const year = '(?:,?\\s*20\\d{2}(?!\\d))?';
    const day = (d: string | undefined): LabValue => ({ kind: 'date', month: i + 1, day: Number(d) });
    take(new RegExp(`(?<!\\d)(\\d{1,2})(?:st|nd|rd|th)?\\s+(?:of\\s+)?${month}${year}`, 'g'), (m) => day(m[1]));
    take(new RegExp(`(?<![a-z\\u0900-\\u097F])${month}\\s+(\\d{1,2})(?:st|nd|rd|th)?(?!\\d)${year}`, 'g'), (m) => day(m[1]));
  });
  take(/(?<![\w.])(\d+)\s*(?:w|watts?|वाट|वॉट)(?![a-z\u0900-\u097F])/g, (m) => ({ kind: 'code', code: `${m[1]}w` }));
  take(/(?<![a-z\d])([a-z]{1,3})-?(\d+)(?![a-z\d])/g, (m) => ({ kind: 'code', code: `${m[1]}${m[2]}` }));
  take(/(?<![\d.])(\d+(?:\.\d+)?)(?!\d)/g, (m) => ({ kind: 'number', value: Number(m[1]) }));
  return found.filter((v, i) => found.findIndex((o) => JSON.stringify(o) === JSON.stringify(v)) === i);
}

/** A time that does not say which half of the day matches either; one that says the wrong half
 *  does not. */
export function sameValue(a: LabValue, b: LabValue): boolean {
  if (a.kind === 'time' && b.kind === 'time') {
    return a.hour === b.hour && a.minute === b.minute && (a.half === null || b.half === null || a.half === b.half);
  }
  return JSON.stringify(a) === JSON.stringify(b);
}

function showValue(v: LabValue): string {
  if (v.kind === 'time') return `${v.hour}:${String(v.minute).padStart(2, '0')}${v.half ? ` ${v.half}` : ''}`;
  if (v.kind === 'date') return `${v.day} ${MONTHS[v.month - 1]?.[0] ?? v.month}`;
  return v.kind === 'code' ? v.code : String(v.value);
}

// ---- Citations and script --------------------------------------------------------------------

const CITATION = /[[(]\s*(?:source|note|id)?s?\s*:?\s*S\d+(?:\s*(?:,|;|&|and|aur|और)?\s*S?\d+)*\s*[\])]/gi;

export function citedIds(text: string): string[] {
  const ids = [...text.matchAll(CITATION)].flatMap((m) => [...m[0].matchAll(/\d+/g)].map((n) => `S${Number(n[0])}`));
  return [...new Set(ids)];
}

export function withoutCitations(text: string): string {
  return text.replace(CITATION, ' ').replace(/\s+/g, ' ').trim();
}

/** Whether the letters are in the script the language is written in here. A Devanagari answer may
 *  hold a few Latin letters (a unit, a brand); a Latin one may hold no Devanagari. No letters at
 *  all (`₹1,250`) is fine in any script; letters of a third script never are. */
export function rightScript(text: string, language: LabChatLanguage): boolean {
  let latin = 0;
  let devanagari = 0;
  for (const c of text) {
    if (/[\u0900-\u097F]/.test(c)) devanagari += /[\u0966-\u096F\u0964\u0965]/.test(c) ? 0 : 1;
    else if (/\p{Script=Latin}/u.test(c)) latin += 1;
    else if (/\p{L}/u.test(c)) return false;
  }
  if (language !== 'hi') return devanagari === 0;
  return latin + devanagari === 0 || devanagari / (latin + devanagari) >= 0.6;
}

// ---- One reply -------------------------------------------------------------------------------

export interface AskScore {
  /** Everything right: the bar's "exact supported answer", or exactly `not found`. */
  correct: boolean;
  /** Said `not found`, give or take case, quotes and a full stop. */
  abstained: boolean;
  unsupported: boolean;
  invalidIds: string[];
  wrongScript: boolean;
  thinking: boolean;
  problems: string[];
}

type Reply = Pick<LabChatRow, 'raw' | 'sources' | 'thinkingLeaked' | 'error' | 'hitLimit'>;

function showsThinking(row: Pick<LabChatRow, 'raw' | 'thinkingLeaked'>): boolean {
  return row.thinkingLeaked || /<\/?think>/i.test(row.raw);
}

export function scoreAsk(q: LabQuestion, row: Reply): AskScore {
  const expected: LabExpected = q.expected;
  const problems: string[] = [];
  const answer = withoutCitations(row.raw);
  const plain = normalise(answer);
  const abstained = plain.replace(/["'`.!*]/g, '').trim() === 'not found';
  const thinking = showsThinking(row);
  const cited = citedIds(row.raw);
  const invalidIds = cited.filter((id) => !(id in row.sources));
  if (row.error) problems.push(`failed: ${row.error}`);
  if (thinking) problems.push('visible thinking');
  if (invalidIds.length > 0) problems.push(`cites ${invalidIds.join(', ')}, which it was not given`);

  let unsupported = false;
  let wrongScript = false;
  const forbidden = (expected.forbid ?? []).filter((w) => plain.includes(normalise(w)));

  if (expected.kind === 'not-found') {
    if (row.raw.trim() !== 'not found') problems.push(abstained ? 'not exactly "not found"' : 'answered, but the notes do not say');
    unsupported = !abstained && !row.error;
    if (forbidden.length > 0) problems.push(`took the distractor: ${forbidden.join(', ')}`);
  } else if (abstained) {
    problems.push('said not found, but the notes answer it');
  } else {
    const got = extractValues(answer);
    const must = expected.values.flatMap((v) => extractValues(v));
    const may = (expected.mayMention ?? []).flatMap((v) => extractValues(v));
    const missing = must.filter((m) => !got.some((g) => sameValue(m, g)));
    const extra = got.filter((g) => ![...must, ...may].some((k) => sameValue(k, g)));
    const missingWords = (expected.words ?? []).filter((group) => !group.some((w) => plain.includes(normalise(w))));
    if (missing.length > 0) problems.push(`missing ${missing.map(showValue).join(', ')}`);
    if (missingWords.length > 0) problems.push(`missing ${missingWords.map((g) => g[0]).join(', ')}`);
    if (expected.currency && !plain.includes('₹')) problems.push('no currency');
    if (extra.length > 0) problems.push(`unsupported ${extra.map(showValue).join(', ')}`);
    if (forbidden.length > 0) problems.push(`took the distractor: ${forbidden.join(', ')}`);
    unsupported = extra.length > 0 || forbidden.length > 0;
    wrongScript = !rightScript(answer, q.language);
    if (wrongScript) problems.push('wrong script');
    const citedKeys = cited.map((id) => row.sources[id]);
    const uncited = expected.cite.filter((key) => !citedKeys.includes(key));
    if (uncited.length > 0) problems.push(`does not cite ${uncited.join(', ')}`);
    if (row.hitLimit) problems.push('cut off by the token cap');
  }
  return { correct: problems.length === 0, abstained, unsupported, invalidIds, wrongScript, thinking, problems };
}

export interface TitleScore {
  correct: boolean;
  parsed: boolean;
  title: string;
  invented: boolean;
  problems: string[];
}

export function scoreTitle(t: LabTranscript, row: Reply): TitleScore {
  const problems: string[] = [];
  if (row.error) problems.push(`failed: ${row.error}`);
  if (showsThinking(row)) problems.push('visible thinking');
  let draft: ReturnType<typeof parseMold> | null = null;
  let fullTitle = '';
  try {
    draft = parseMold(row.raw);
    // `parseMold` cuts a title at 60 characters; the check is whether it had to.
    const body = row.raw.slice(row.raw.indexOf('{'), row.raw.lastIndexOf('}') + 1);
    fullTitle = String((JSON.parse(body) as { title?: unknown }).title ?? '').trim();
  } catch (e) {
    if (!draft) problems.push(`does not parse: ${e instanceof Error ? e.message : String(e)}`);
  }
  let invented = false;
  if (draft) {
    if (!draft.summary) problems.push('no summary');
    if (fullTitle.length > 60) problems.push(`title of ${fullTitle.length} characters`);
    if (!rightScript(draft.title, t.language)) problems.push('title in the wrong script');
    const plain = normalise(draft.title);
    const missing = t.titleWords.filter((group) => !group.some((w) => plain.includes(normalise(w))));
    if (missing.length > 0) problems.push(`title misses the subject (${missing.map((g) => g[0]).join(', ')})`);
    const known = extractValues(t.transcript);
    const extra = extractValues(`${draft.title}. ${draft.summary}`).filter((v) => !known.some((k) => sameValue(k, v)));
    invented = extra.length > 0;
    if (invented) problems.push(`invented ${extra.map(showValue).join(', ')}`);
  }
  return { correct: problems.length === 0, parsed: draft !== null, title: draft?.title ?? '', invented, problems };
}

// ---- A run -----------------------------------------------------------------------------------

export interface LabChatResults {
  meta: {
    startedAt: number;
    fixturesVersion: number;
    options: { only: string | null; prompt: 'full' | 'short'; repeat: number };
    device?: string | null;
    appVersion?: string | null;
    llamaRn?: { version: string; llamaCppBuild: string };
    [key: string]: unknown;
  };
  models: LabChatModelRecord[];
  rows: LabChatRow[];
}

/** The file's contents, or an error that says why it cannot be graded. */
export function parseLabChatResults(json: string): LabChatResults {
  const v = JSON.parse(json.replace(/^\uFEFF/, '')) as Partial<LabChatResults> | null;
  if (!v || typeof v !== 'object' || !v.meta || !Array.isArray(v.models) || !Array.isArray(v.rows)) {
    throw new Error('not a chat lab results file');
  }
  if (v.meta.fixturesVersion !== LAB_CHAT_FIXTURES_VERSION) {
    throw new Error(`run with fixtures version ${v.meta.fixturesVersion}, and this checkout has ${LAB_CHAT_FIXTURES_VERSION}`);
  }
  return v as LabChatResults;
}

/** Nearest-rank percentile; null for no values. */
export function percentile(values: readonly number[], p: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.max(0, Math.ceil((p / 100) * sorted.length) - 1)]!;
}

/** The report's bars (`phone-chat-model.md` § "Phone acceptance check"). */
export const LAB_CHAT_BARS = {
  answered: 8,
  answeredPerLanguage: 2,
  passes: 2,
  titles: 8,
  firstWordsP50Ms: 25_000,
  firstWordsP95Ms: 35_000,
  p95MinRuns: 30,
  decodeTokensPerSecond: 5,
  stallTokensPerSecond: 1,
  addedPeakBytes: 1_900_000_000,
  /** The latency bar is for prompts of about 1,200 tokens. */
  promptTokens: [1000, 1500],
  productFirstWordsP95Ms: 3000,
} as const;

/** Decode speed is read from replies of at least this many tokens; `not found` is too short. */
const MIN_DECODE_TOKENS = 8;

export type Verdict = 'pass' | 'fail' | 'not measured';

export interface Check {
  bar: string;
  verdict: Verdict;
  detail: string;
}

export interface PassScore {
  pass: number;
  answered: number;
  answerable: number;
  notFound: number;
  unanswerable: number;
  perLanguage: Record<LabChatLanguage, { answered: number; answerable: number; notFound: number; unanswerable: number }>;
}

export interface ModelReport {
  modelId: string;
  prompt: 'full' | 'short';
  baseline: boolean;
  outcome: string;
  checks: Check[];
  verdict: Verdict;
  passes: PassScore[];
  loadMs: number | null;
  coldFirstWordsMs: number | null;
  firstWordsP50Ms: number | null;
  firstWordsP95Ms: number | null;
  warmRuns: number;
  promptTokensP50: number | null;
  prefillP50: number | null;
  decodeP50: number | null;
  addedPeakBytes: number | null;
  maxThermal: number;
  replies: { id: string; pass: number; language: LabChatLanguage; ok: boolean; problems: string[]; raw: string }[];
}

function check(bar: string, ok: boolean | null, detail: string): Check {
  return { bar, verdict: ok === null ? 'not measured' : ok ? 'pass' : 'fail', detail };
}

const seconds = (ms: number | null) => (ms === null ? 'n/a' : `${(ms / 1000).toFixed(1)} s`);
const numbers = (values: readonly (number | null)[]) => values.filter((v): v is number => v !== null);

/** One report per model in a results file. */
export function reportResults(results: LabChatResults): ModelReport[] {
  return results.models.map((model) => reportModel(results, model));
}

function reportModel(results: LabChatResults, model: LabChatModelRecord): ModelReport {
  const { prompt, repeat } = results.meta.options;
  const rows = results.rows.filter((r) => r.modelId === model.id);
  const warm = rows.filter((r) => r.task === 'ask' && r.phase === 'warm');
  const titles = rows.filter((r) => r.task === 'title');
  const replies: ModelReport['replies'] = [];

  const asked = warm.flatMap((row) => {
    const q = LAB_QUESTIONS.find((x) => x.id === row.id);
    if (!q) return [];
    const score = scoreAsk(q, row);
    replies.push({ id: row.id, pass: row.pass, language: q.language, ok: score.correct, problems: score.problems, raw: row.raw });
    return [{ q, row, score }];
  });
  const passes: PassScore[] = [];
  for (let pass = 1; pass <= repeat; pass++) {
    const of = asked.filter((a) => a.row.pass === pass);
    if (of.length === 0) continue;
    const count = (language: LabChatLanguage | null, kind: LabExpected['kind'], right: boolean) =>
      of.filter((a) => (!language || a.q.language === language) && a.q.expected.kind === kind && (!right || a.score.correct)).length;
    const tally = (language: LabChatLanguage | null) => ({
      answered: count(language, 'answer', true),
      answerable: count(language, 'answer', false),
      notFound: count(language, 'not-found', true),
      unanswerable: count(language, 'not-found', false),
    });
    passes.push({
      pass,
      ...tally(null),
      perLanguage: { en: tally('en'), hinglish: tally('hinglish'), hi: tally('hi') },
    });
  }
  const titled = titles.flatMap((row) => {
    const t = LAB_TRANSCRIPTS.find((x) => x.id === row.id);
    if (!t) return [];
    const score = scoreTitle(t, row);
    replies.push({ id: row.id, pass: row.pass, language: t.language, ok: score.correct, problems: score.problems, raw: row.raw });
    return [score];
  });

  const complete = warm.length === LAB_QUESTIONS.length * repeat;
  const firstWords = numbers(warm.map((r) => r.firstVisibleMs));
  const p50 = percentile(firstWords, 50);
  const p95 = percentile(firstWords, 95);
  const promptTokensP50 = percentile(numbers(warm.map((r) => r.promptTokens)), 50);
  const decode = numbers(rows.filter((r) => (r.tokensOut ?? 0) >= MIN_DECODE_TOKENS).map((r) => r.tokensPerSecond));
  const decodeP50 = percentile(decode, 50);
  const peak = numbers(rows.map((r) => r.peakRssBytes)).reduce<number | null>((a, b) => Math.max(a ?? 0, b), null);
  const addedPeakBytes =
    peak !== null && model.rssBeforeLoadBytes !== null && model.peakReset ? peak - model.rssBeforeLoadBytes : null;

  const B = LAB_CHAT_BARS;
  const enoughPasses = complete && passes.length >= B.passes;
  /** A bar over every pass: one bad pass fails it, and it passes only with all of them. */
  const everyPass = (ok: (p: PassScore) => boolean) => (passes.some((p) => !ok(p)) ? false : enoughPasses ? true : null);
  const none = (bad: number) => (bad > 0 ? false : enoughPasses ? true : null);
  const sum = (pick: (s: AskScore) => boolean) => asked.filter((a) => pick(a.score)).length;
  const each = (show: (p: PassScore) => string) => passes.map(show).join(', ') || 'no complete pass';
  const roomForAnswers = (p: PassScore) => p.answerable - p.answered <= 9 - B.answered;
  const sizeOk = promptTokensP50 !== null && promptTokensP50 >= B.promptTokens[0] && promptTokensP50 <= B.promptTokens[1];
  const latencyCounts = prompt === 'full' && sizeOk;

  const checks: Check[] = [
    check('run finished', model.outcome === 'finished', model.error ?? model.outcome),
    check('answers: at least 8 of 9 in each pass', everyPass(roomForAnswers), each((p) => `${p.answered}/${p.answerable}`)),
    check(
      'answers: at least 2 of 3 in each language',
      everyPass((p) => LAB_CHAT_LANGUAGES.every((l) => p.perLanguage[l].answerable - p.perLanguage[l].answered <= 3 - B.answeredPerLanguage)),
      each((p) => LAB_CHAT_LANGUAGES.map((l) => `${l} ${p.perLanguage[l].answered}/${p.perLanguage[l].answerable}`).join(' ')),
    ),
    check('exactly "not found": 6 of 6 in each pass', everyPass((p) => p.notFound === p.unanswerable), each((p) => `${p.notFound}/${p.unanswerable}`)),
    check('no unsupported claims', none(sum((s) => s.unsupported)), String(sum((s) => s.unsupported))),
    check('no invented source ids', none(sum((s) => s.invalidIds.length > 0)), String(sum((s) => s.invalidIds.length > 0))),
    check('right script in every answer', none(sum((s) => s.wrongScript)), `${sum((s) => s.wrongScript)} wrong`),
    check(
      'no visible thinking',
      rows.some(showsThinking) ? false : enoughPasses ? true : null,
      `${rows.filter(showsThinking).length} replies; off in the prompt: ${model.thinkingOffInPrompt ?? 'unknown'}`,
    ),
    check(
      'titles: at least 8 of 9, all parsed, nothing invented',
      titled.length < LAB_TRANSCRIPTS.length
        ? null
        : titled.filter((t) => t.correct).length >= B.titles && titled.every((t) => t.parsed && !t.invented),
      titled.length === 0
        ? 'titles run with the full prompt only'
        : `${titled.filter((t) => t.correct).length}/${titled.length} right, ${titled.filter((t) => t.parsed).length} parsed, ${titled.filter((t) => t.invented).length} with invented values`,
    ),
    check(
      'warm first words p50 at most 25 s',
      !latencyCounts || !complete || p50 === null ? null : p50 <= B.firstWordsP50Ms,
      `${seconds(p50)} at ${promptTokensP50 ?? '?'} prompt tokens`,
    ),
    check(
      'warm first words p95 at most 35 s',
      !latencyCounts || firstWords.length < B.p95MinRuns || p95 === null ? null : p95 <= B.firstWordsP95Ms,
      firstWords.length < B.p95MinRuns ? `${firstWords.length} warm runs, needs ${B.p95MinRuns}` : seconds(p95),
    ),
    check('decode at least 5 tok/s', decodeP50 === null ? null : decodeP50 >= B.decodeTokensPerSecond, `${decodeP50?.toFixed(1) ?? '?'} tok/s (median)`),
    check(
      'no stall below 1 tok/s',
      decode.length === 0 ? null : decode.every((d) => d >= B.stallTokensPerSecond),
      decode.length === 0 ? 'n/a' : `slowest ${Math.min(...decode).toFixed(1)} tok/s`,
    ),
    check(
      'added peak memory at most 1.9 GB',
      addedPeakBytes === null ? null : addedPeakBytes <= B.addedPeakBytes,
      addedPeakBytes === null ? 'unknown' : `${(addedPeakBytes / 1e9).toFixed(2)} GB (resident, not PSS)`,
    ),
  ];

  return {
    modelId: model.id,
    prompt,
    baseline: model.baseline,
    outcome: model.outcome,
    checks,
    verdict: checks.some((c) => c.verdict === 'fail') ? 'fail' : checks.some((c) => c.verdict === 'not measured') ? 'not measured' : 'pass',
    passes,
    loadMs: model.loadMs,
    coldFirstWordsMs: rows.find((r) => r.phase === 'cold')?.firstVisibleMs ?? null,
    firstWordsP50Ms: p50,
    firstWordsP95Ms: p95,
    warmRuns: firstWords.length,
    promptTokensP50,
    prefillP50: percentile(numbers(warm.map((r) => r.promptTokensPerSecond)), 50),
    decodeP50,
    addedPeakBytes,
    maxThermal: rows.reduce((a, r) => Math.max(a, r.thermalStatus), -1),
    replies,
  };
}

const VERDICT_LABEL: Record<Verdict, string> = { pass: 'PASS', fail: 'FAIL', 'not measured': '-   ' };

/** The report as text. `allReplies` prints the right ones too. */
export function formatReport(results: LabChatResults, reports: readonly ModelReport[], allReplies: boolean): string {
  const { meta } = results;
  const out: string[] = [
    `Run ${new Date(meta.startedAt).toISOString()} on ${meta.device ?? 'an unknown device'}, app ${meta.appVersion ?? '?'}, ` +
      `llama.rn ${meta.llamaRn?.version ?? '?'} (llama.cpp b${meta.llamaRn?.llamaCppBuild ?? '?'}), ${meta.options.prompt} prompt, ${meta.options.repeat} pass(es)`,
  ];
  if (meta.llamaRn && meta.llamaRn.version !== LAB_LLAMA_RN_VERSION) out.push(`Note: this checkout expects llama.rn ${LAB_LLAMA_RN_VERSION}.`);
  for (const r of reports) {
    out.push('', `## ${r.modelId}${r.baseline ? ' (the current title model)' : ''}: ${r.verdict === 'not measured' ? 'INCOMPLETE' : VERDICT_LABEL[r.verdict]}`);
    out.push(
      `load ${seconds(r.loadMs)}; first words cold ${seconds(r.coldFirstWordsMs)}, warm p50 ${seconds(r.firstWordsP50Ms)}, p95 ${seconds(r.firstWordsP95Ms)} ` +
        `over ${r.warmRuns} runs; prompt ${r.promptTokensP50 ?? '?'} tokens at ${r.prefillP50?.toFixed(0) ?? '?'} tok/s; ` +
        `answer ${r.decodeP50?.toFixed(1) ?? '?'} tok/s; hottest thermal status ${r.maxThermal}`,
      `product target (first words within 3 s, p95): ${r.warmRuns < LAB_CHAT_BARS.p95MinRuns || r.firstWordsP95Ms === null ? 'not enough runs' : r.firstWordsP95Ms <= LAB_CHAT_BARS.productFirstWordsP95Ms ? 'met' : 'missed'}`,
      '',
      'pass  language   answers  not found',
    );
    for (const p of r.passes) {
      for (const l of LAB_CHAT_LANGUAGES) {
        const t = p.perLanguage[l];
        out.push(`${String(p.pass).padEnd(5)} ${l.padEnd(10)} ${`${t.answered}/${t.answerable}`.padEnd(8)} ${t.notFound}/${t.unanswerable}`);
      }
    }
    out.push('', ...r.checks.map((c) => `${VERDICT_LABEL[c.verdict]}  ${c.bar}: ${c.detail}`));
    const shown = r.replies.filter((x) => allReplies || !x.ok);
    if (shown.length > 0) out.push('', allReplies ? 'Replies' : 'Replies with a problem');
    for (const x of shown) {
      out.push(`- ${x.id}${x.id.startsWith('title-') ? '' : ` pass ${x.pass}`}: ${x.ok ? 'ok' : x.problems.join('; ')}`, `    ${x.raw.trim().replace(/\s*\n\s*/g, ' / ') || '(empty)'}`);
    }
  }
  return out.join('\n');
}
