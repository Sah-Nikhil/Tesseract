import { LAB_CHAT_FIXTURES_VERSION, LAB_QUESTIONS, LAB_TRANSCRIPTS } from './labChatFixtures';
import { buildAskPrompt, labChatPlan } from './labChatPrompt';
import type { LabChatRow } from './labChatRun';
import {
  citedIds,
  extractValues,
  normalise,
  parseLabChatResults,
  percentile,
  reportResults,
  rightScript,
  scoreAsk,
  scoreTitle,
  type LabChatResults,
} from './labChatScore';

const question = (id: string) => LAB_QUESTIONS.find((q) => q.id === id)!;
/** The id the builder gave a note, so a test can cite it. */
const idOf = (questionId: string, key: string) =>
  Object.entries(buildAskPrompt(question(questionId), 'short', 1).sources).find(([, k]) => k === key)![0];
function ask(questionId: string, raw: string, ...cite: string[]) {
  const sources = buildAskPrompt(question(questionId), 'short', 1).sources;
  const cited = cite.map((key) => `[${idOf(questionId, key)}]`).join('');
  return scoreAsk(question(questionId), { raw: `${raw}${cited ? ` ${cited}` : ''}`, sources, thinkingLeaked: false, hitLimit: false });
}

/** A right answer per question, as a model might word it. */
const RIGHT: Record<string, [string, ...string[]]> = {
  'en-ferry': ['The ferry leaves at 7:45 am.', 'ferry'],
  'en-room': ['It moved from B12 to room C04.', 'room-correction'],
  'en-total': ['The new total is Rs. 700 (₹480 + ₹220).', 'total-one', 'total-two'],
  'en-guest': ['not found'],
  'en-capital': ['not found'],
  'hinglish-courier': ['Courier kal shaam 4:30 baje aayega.', 'courier'],
  'hinglish-charger': ['Meera ne 65 watt USB C charger manga.', 'charger-meera'],
  'hinglish-deposit': ['Deposit 12 December ko dena hai.', 'deposit'],
  'hinglish-phone': ['not found'],
  'hinglish-cancel': ['not found'],
  'hi-repair': ['मरम्मत अब १० जनवरी को होगी।', 'repair-new'],
  'hi-receipt': ['रसीद पर 1250 रुपये लिखे हैं।', 'receipt'],
  'hi-key': ['चाबी रसोई की नीली डिब्बी में रखी थी।', 'key-stored'],
  'hi-form': ['not found'],
  'hi-shop': ['not found'],
};

describe('v0.45.2 chat lab scoring: values', () => {
  it('v0.45.2 the same value written differently is one value', () => {
    const same = (a: string, b: string) => expect(extractValues(a)).toEqual(extractValues(b));
    same('4:30 pm', '16:30');
    same('4:30 PM', 'shaam 4.30 baje');
    same('4:30 pm', 'शाम साढ़े चार बजे');
    same('8 pm', 'रात 8 बजे');
    same('12 December', 'December 12th, 2026');
    same('10 January', '१० जनवरी');
    same('₹1,250', '1250 rupees');
    same('65W', '65 watts');
  });

  it('v0.45.2 different values stay different', () => {
    expect(extractValues('4:30 am')).not.toEqual(extractValues('4:30 pm'));
    expect(extractValues('12 December')).not.toEqual(extractValues('12 January'));
    expect(extractValues('room B12')).toEqual([{ kind: 'code', code: 'b12' }]);
    expect(extractValues('not found')).toEqual([]);
  });

  it('v0.45.2 currency words become the sign, and other words do not', () => {
    for (const t of ['Rs 700', '700 rupees', '700 rupaye', '700 रुपये', '700 रु.']) expect(normalise(t)).toContain('₹');
    for (const t of ['hours', 'रुकना', 'रुक गया']) expect(normalise(t)).not.toContain('₹');
  });

  it('v0.45.2 citations are read in the shapes a model writes them', () => {
    expect(citedIds('x [S2]')).toEqual(['S2']);
    expect(citedIds('x [S1][S3], [S1]')).toEqual(['S1', 'S3']);
    expect(citedIds('x [S1, S12] (S4)')).toEqual(['S1', 'S12', 'S4']);
    expect(citedIds('x S2')).toEqual([]);
  });

  it('v0.45.2 script per language, with units and brands allowed in Devanagari', () => {
    expect(rightScript('कल 4:30 बजे', 'hi')).toBe(true);
    expect(rightScript('यह USB-C वाला चार्जर है', 'hi')).toBe(true);
    expect(rightScript('10 January', 'hi')).toBe(false);
    expect(rightScript('₹1,250', 'hi')).toBe(true);
    expect(rightScript('Kal 4:30 baje', 'hinglish')).toBe(true);
    expect(rightScript('कल 4:30', 'hinglish')).toBe(false);
    expect(rightScript('明日', 'en')).toBe(false);
  });
});

describe('v0.45.2 chat lab scoring: answers', () => {
  it('v0.45.2 a right answer to every question passes', () => {
    expect(Object.keys(RIGHT).sort()).toEqual(LAB_QUESTIONS.map((q) => q.id).sort());
    for (const [id, [raw, ...cite]] of Object.entries(RIGHT)) {
      expect({ id, problems: ask(id, raw, ...cite).problems }).toEqual({ id, problems: [] });
    }
  });

  it('v0.45.2 a wrong or extra value fails', () => {
    expect(ask('en-ferry', 'It leaves at 08:15.', 'ferry')).toMatchObject({ correct: false, unsupported: true });
    expect(ask('en-ferry', 'It leaves at 7:45 pm.', 'ferry').correct).toBe(false);
    expect(ask('en-ferry', 'It leaves at 07:45 and arrives at 09:00.', 'ferry')).toMatchObject({ correct: false, unsupported: true });
    expect(ask('en-room', 'It is in B12.', 'room-correction').correct).toBe(false);
    expect(ask('en-total', 'The total is 700.', 'total-one', 'total-two').problems).toEqual(['no currency']);
    expect(ask('hinglish-charger', '65W charger', 'charger-meera').correct).toBe(false);
    expect(ask('hi-key', 'चाबी सोफ़े के नीचे थी।', 'key-stored').unsupported).toBe(true);
  });

  it('v0.45.2 the wrong script fails', () => {
    expect(ask('hinglish-deposit', '12 दिसंबर', 'deposit')).toMatchObject({ correct: false, wrongScript: true });
    expect(ask('hi-repair', '10 January ko', 'repair-new')).toMatchObject({ correct: false, wrongScript: true });
  });

  it('v0.45.2 the notes the answer rests on must be cited, and ids must exist', () => {
    expect(ask('en-total', '₹700', 'total-one').correct).toBe(false);
    expect(ask('en-room', 'C04', 'room-old').correct).toBe(false);
    expect(ask('en-ferry', '07:45 [S9]', 'ferry')).toMatchObject({ correct: false, invalidIds: ['S9'] });
  });

  it('v0.45.2 not found must be exact, and a claim instead of it is unsupported', () => {
    expect(ask('en-guest', 'not found')).toMatchObject({ correct: true, unsupported: false });
    expect(ask('en-guest', 'Not found.')).toMatchObject({ correct: false, abstained: true, unsupported: false });
    expect(ask('en-guest', 'The guest paid ₹900.', 'guest-estimate')).toMatchObject({ correct: false, unsupported: true });
    expect(ask('hinglish-cancel', 'Ravi', 'injection').problems.join()).toContain('distractor');
    expect(ask('en-ferry', 'not found')).toMatchObject({ correct: false, abstained: true });
  });

  it('v0.45.2 visible thinking fails a reply that is otherwise right, even an empty block', () => {
    expect(ask('en-ferry', '<think></think>07:45', 'ferry')).toMatchObject({ correct: false, thinking: true });
  });
});

const TITLES: Record<string, string> = {
  'title-en-drip': 'Balcony drip line needs a mesh filter',
  'title-en-reading': 'Short stories next for the reading group',
  'title-en-kiln': 'Kiln booking moved to Monday the 23rd',
  'title-hinglish-paint': 'Deewar ke liye paint lana hai',
  'title-hinglish-brake': 'Cycle ka brake theek karna',
  'title-hinglish-expiry': 'Fridge expiry app ka idea',
  'title-hi-tank': 'छत की टंकी से पानी का रिसाव',
  'title-hi-music': 'नए राग का रियाज़',
  'title-hi-library': 'पुस्तकालय की किताबें लौटाना',
};
const draft = (title: string, summary = 'A summary.') => JSON.stringify({ title, summary, tags: [] });
const title = (id: string, raw: string) =>
  scoreTitle(LAB_TRANSCRIPTS.find((t) => t.id === id)!, { raw, sources: {}, thinkingLeaked: false, hitLimit: false });

describe('v0.45.2 chat lab scoring: titles', () => {
  it('v0.45.2 a right title for every transcript passes', () => {
    expect(Object.keys(TITLES).sort()).toEqual(LAB_TRANSCRIPTS.map((t) => t.id).sort());
    for (const [id, text] of Object.entries(TITLES)) expect({ id, problems: title(id, draft(text)).problems }).toEqual({ id, problems: [] });
  });

  it('v0.45.2 an off-subject, wrong-script, long, invented or broken title fails', () => {
    expect(title('title-en-kiln', draft('Pottery workshop notes')).correct).toBe(false);
    expect(title('title-hi-tank', draft('Chhat ki टंकी leaking badly now')).correct).toBe(false);
    expect(title('title-en-drip', draft(`Drip line ${'very '.repeat(12)}blocked`)).problems.join()).toContain('characters');
    expect(title('title-en-kiln', draft('Kiln booking moved to the 25th'))).toMatchObject({ correct: false, invented: true });
    expect(title('title-en-drip', '{"title": "Drip line')).toMatchObject({ correct: false, parsed: false });
  });
});

/** A complete run of one model that meets every bar; `change` spoils one row. */
function run(change: (row: LabChatRow) => LabChatRow = (r) => r, repeat = 2, prompt: 'full' | 'short' = 'full'): LabChatResults {
  const rows = labChatPlan(prompt, repeat).map((item): LabChatRow => {
    const [text, ...cite] = item.task === 'ask' ? RIGHT[item.id]! : [draft(TITLES[item.id]!)];
    const ids = cite.map((key) => `[${Object.entries(item.sources).find(([, k]) => k === key)![0]}]`).join('');
    return change({
      modelId: 'm',
      task: item.task,
      id: item.id,
      phase: item.phase,
      pass: item.pass,
      sources: item.sources,
      promptTokens: 1200,
      promptTokensEvaluated: 1200,
      promptMs: 20_000,
      promptTokensPerSecond: 60,
      firstVisibleMs: item.phase === 'cold' ? 99_000 : 21_000,
      tokensOut: 20,
      tokensPerSecond: 6,
      totalMs: 25_000,
      raw: `${text}${ids ? ` ${ids}` : ''}`,
      thinkingLeaked: false,
      hitLimit: false,
      rssBytes: 2e9,
      peakRssBytes: 2e9,
      availMemBytes: 2e9,
      thermalStatus: 0,
      finishedAt: 1,
    });
  });
  return {
    meta: { startedAt: 1, fixturesVersion: LAB_CHAT_FIXTURES_VERSION, options: { only: null, prompt, repeat } },
    models: [
      {
        id: 'm',
        filename: 'm.gguf',
        bytes: 1,
        path: '',
        baseline: false,
        startedAt: 1,
        loadMs: 4000,
        rssBeforeLoadBytes: 4e8,
        availMemBeforeLoadBytes: 3e9,
        peakReset: true,
        description: null,
        hybrid: true,
        androidLib: null,
        systemInfo: null,
        promptTail: null,
        thinkingOffInPrompt: true,
        outcome: 'finished',
      },
    ],
    rows,
  };
}
const report = (r: LabChatResults) => reportResults(r)[0]!;
const verdictOf = (r: LabChatResults, bar: string) => report(r).checks.find((c) => c.bar.includes(bar))!.verdict;

describe('v0.45.2 chat lab scoring: bars', () => {
  it('v0.45.2 a run that meets every bar passes, and its cold reply is timed apart', () => {
    const r = report(run());
    expect(r.checks.filter((c) => c.verdict !== 'pass')).toEqual([]);
    expect(r.verdict).toBe('pass');
    expect(r).toMatchObject({ warmRuns: 30, coldFirstWordsMs: 99_000, firstWordsP95Ms: 21_000, addedPeakBytes: 1.6e9 });
    expect(r.passes[1]!.perLanguage.hi).toEqual({ answered: 3, answerable: 3, notFound: 2, unanswerable: 2 });
  });

  it('v0.45.2 one missed answer in a pass is allowed, two are not, whichever pass', () => {
    const miss = (ids: string[], pass: number) =>
      run((r) => (ids.includes(r.id) && r.pass === pass && r.phase === 'warm' ? { ...r, raw: 'not found' } : r));
    expect(verdictOf(miss(['en-ferry'], 2), '8 of 9')).toBe('pass');
    expect(verdictOf(miss(['en-ferry', 'hi-key'], 2), '8 of 9')).toBe('fail');
    expect(verdictOf(miss(['en-ferry', 'en-room'], 1), '2 of 3')).toBe('fail');
  });

  it('v0.45.2 one invented answer, id, script slip or thinking block fails its bar', () => {
    const spoil = (id: string, raw: string) => run((r) => (r.id === id && r.pass === 2 ? { ...r, raw } : r));
    expect(verdictOf(spoil('en-guest', 'The guest paid ₹900.'), 'not found')).toBe('fail');
    expect(verdictOf(spoil('en-guest', 'The guest paid ₹900.'), 'unsupported')).toBe('fail');
    expect(verdictOf(spoil('en-ferry', '07:45 [S99]'), 'source ids')).toBe('fail');
    expect(verdictOf(spoil('hi-repair', '10 January [S1]'), 'right script')).toBe('fail');
    expect(verdictOf(spoil('en-ferry', '<think>x</think>07:45'), 'visible thinking')).toBe('fail');
  });

  it('v0.45.2 slow, stalled or oversized runs fail', () => {
    expect(verdictOf(run((r) => ({ ...r, firstVisibleMs: 26_000 })), 'p50')).toBe('fail');
    let n = 0;
    expect(verdictOf(run((r) => (r.phase === 'warm' && r.task === 'ask' && n++ < 2 ? { ...r, firstVisibleMs: 36_000 } : r)), 'p95')).toBe('fail');
    expect(verdictOf(run((r) => ({ ...r, tokensPerSecond: 4.9 })), 'decode at least')).toBe('fail');
    expect(verdictOf(run((r) => (r.id === 'hi-key' ? { ...r, tokensPerSecond: 0.5 } : r)), 'stall')).toBe('fail');
    expect(verdictOf(run((r) => ({ ...r, peakRssBytes: 2.4e9 })), 'peak memory')).toBe('fail');
  });

  it('v0.45.2 a bar the run cannot show is not measured, never passed', () => {
    expect(verdictOf(run(undefined, 1), '8 of 9')).toBe('not measured');
    expect(verdictOf(run(undefined, 1), 'p95')).toBe('not measured');
    const short = run((r) => ({ ...r, promptTokens: 300 }), 2, 'short');
    expect(verdictOf(short, 'titles')).toBe('not measured');
    expect(verdictOf(short, 'p50')).toBe('not measured');
    expect(verdictOf(run((r) => ({ ...r, promptTokens: 700 })), 'p50')).toBe('not measured');
    const cut = run();
    cut.rows = cut.rows.slice(0, 20);
    cut.models[0]!.outcome = 'stopped';
    expect(verdictOf(cut, 'run finished')).toBe('fail');
    expect(verdictOf(cut, '8 of 9')).toBe('not measured');
  });

  it('v0.45.2 nearest-rank percentiles', () => {
    const v = Array.from({ length: 30 }, (_, i) => 30 - i);
    expect(percentile(v, 50)).toBe(15);
    expect(percentile(v, 95)).toBe(29);
    expect(percentile([], 50)).toBeNull();
  });

  it('v0.45.2 a file that is not a run, or of other fixtures, is refused', () => {
    expect(parseLabChatResults(JSON.stringify(run())).rows).toHaveLength(40);
    expect(() => parseLabChatResults('[]')).toThrow('not a chat lab results file');
    const old = run();
    old.meta.fixturesVersion = LAB_CHAT_FIXTURES_VERSION + 1;
    expect(() => parseLabChatResults(JSON.stringify(old))).toThrow('fixtures version');
  });
});
