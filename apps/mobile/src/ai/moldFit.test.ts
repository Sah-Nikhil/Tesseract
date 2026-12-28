import {
  buildMoldPrompt,
  fitMoldPrompt,
  keepStartAndEnd,
  MOLD_CONTEXT_TOKENS,
  MOLD_GAP,
  MOLD_PROMPT_TOKENS,
  MOLD_REPLY_TOKENS,
} from './moldFit';

/** Stands in for Qwen3's tokenizer at the rates measured with the real one (2026-12-29): about
 *  4 characters a token in English, about 1 in Devanagari. */
const count = (text: string): Promise<number> => {
  const wide = (text.match(/[^\u0000-\u007f]/g) ?? []).length;
  return Promise.resolve(Math.ceil((text.length - wide) / 4) + wide);
};
/** The most tokens a byte-level tokenizer can make of a text: one a byte. */
const worstCase = (text: string): number => new TextEncoder().encode(text).length;
const transcriptOf = (prompt: string): string => {
  const [before, after] = buildMoldPrompt('\u0000').split('\u0000');
  expect(prompt.startsWith(before)).toBe(true);
  expect(prompt.endsWith(after)).toBe(true);
  return prompt.slice(before.length, prompt.length - after.length);
};
const numbered = (sentence: string, n: number): string =>
  Array.from({ length: n }, (_, i) => `${i} ${sentence}`).join(' ');

const ENGLISH = numbered('the contractor still has not finished the wiring on the second floor.', 400);
const HINDI = numbered('ठेकेदार ने अभी तक दूसरी मंज़िल की वायरिंग पूरी नहीं की है।', 300);

describe('v0_45_1 fitMoldPrompt', () => {
  it('v0_45_1 leaves the whole reply its room in the context', () => {
    expect(MOLD_PROMPT_TOKENS + MOLD_REPLY_TOKENS).toBeLessThan(MOLD_CONTEXT_TOKENS);
  });

  it('v0_45_1 puts a short memo in whole, measured once', async () => {
    const counter = jest.fn(count);
    const memo = '  Buy milk.\nअंडे भी लाने हैं।  ';
    expect(await fitMoldPrompt(memo, counter)).toBe(buildMoldPrompt(memo));
    expect(counter).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['English', ENGLISH],
    ['Devanagari', HINDI],
    // The dense text is only at the two ends, which are the parts kept.
    ['mixed', HINDI.slice(0, 5000) + ENGLISH + HINDI.slice(-5000)],
  ])('v0_45_1 shortens a long %s memo to its start and end, using most of the room', async (_name, memo) => {
    const prompt = await fitMoldPrompt(memo, count);
    const tokens = await count(prompt);
    expect(tokens).toBeLessThanOrEqual(MOLD_PROMPT_TOKENS);
    expect(tokens).toBeGreaterThan(MOLD_PROMPT_TOKENS * 0.9);
    const [start, end] = transcriptOf(prompt).split(MOLD_GAP);
    expect(memo.startsWith(start)).toBe(true);
    expect(memo.endsWith(end)).toBe(true);
    expect(start.length).toBeGreaterThan(end.length * 2);
    expect(end.length).toBeGreaterThan(50);
  });

  it('v0_45_1 keeps a memo that fits exactly, and shortens one a token longer', async () => {
    const length = (text: string): Promise<number> => Promise.resolve(text.length);
    // One token a character, so the instructions alone take 1,300 or so of the room.
    const exact = 'a'.repeat(MOLD_PROMPT_TOKENS - buildMoldPrompt('').length);
    expect(await fitMoldPrompt(exact, length)).toBe(buildMoldPrompt(exact));
    const shortened = await fitMoldPrompt(`${exact}a`, length);
    expect(shortened).toContain(MOLD_GAP);
    expect(shortened.length).toBeLessThanOrEqual(MOLD_PROMPT_TOKENS);
  });

  it.each([
    ['rejects', () => Promise.reject(new Error('Context is busy'))],
    ['throws', () => { throw new Error('no such function'); }],
    ['returns no number', () => Promise.resolve(Number.NaN)],
    ['returns zero', () => Promise.resolve(0)],
    ['never comes under the limit', () => Promise.resolve(1_000_000)],
  ])('v0_45_1 when the tokenizer %s, still builds a prompt that fits in any language', async (_name, broken) => {
    const instructions = await count(buildMoldPrompt(''));
    for (const memo of [ENGLISH, HINDI, '👩‍👩‍👧'.repeat(3000)]) {
      const kept = transcriptOf(await fitMoldPrompt(memo, broken));
      expect(kept.length).toBeGreaterThan(300);
      expect(instructions + worstCase(kept)).toBeLessThanOrEqual(MOLD_PROMPT_TOKENS);
    }
    expect(await fitMoldPrompt('Buy milk.', broken)).toBe(buildMoldPrompt('Buy milk.'));
  });

  it('v0_45_1 falls back when the tokenizer fails partway', async () => {
    let calls = 0;
    const prompt = await fitMoldPrompt(HINDI, (text) => {
      if (++calls > 2) return Promise.reject(new Error('released'));
      return count(text);
    });
    expect(await count(prompt)).toBeLessThanOrEqual(MOLD_PROMPT_TOKENS);
    expect(transcriptOf(prompt).length).toBeGreaterThan(300);
  });
});

describe('v0_45_1 keepStartAndEnd', () => {
  it('v0_45_1 cuts between words when a space is near', () => {
    const words = new Set(ENGLISH.split(' '));
    for (let keep = 200; keep < 260; keep++) {
      for (const word of keepStartAndEnd(ENGLISH, keep).split(/\s+/)) {
        expect(word === '[...]' || words.has(word)).toBe(true);
      }
    }
  });

  it.each([
    ['an emoji', '😀'],
    ['a joined emoji', '👩‍👧'],
    ['a letter and its vowel sign', 'की'],
    ['a conjunct', 'क्षि'],
    ['a letter and a combining accent', 'e\u0301'],
  ])('v0_45_1 never cuts inside %s in text without spaces', (_name, unit) => {
    const text = unit.repeat(400);
    for (let keep = 40; keep < 80; keep++) {
      const kept = keepStartAndEnd(text, keep);
      const parts = kept.split(MOLD_GAP);
      expect(parts).toHaveLength(2);
      for (const part of parts) expect(part.split(unit).join('')).toBe('');
      expect(kept.length).toBeLessThanOrEqual(keep + MOLD_GAP.length);
    }
  });
});
