import { leakedThinking, parseMold } from './moldParse';

describe('v0_31_1 leakedThinking', () => {
  it("ignores the empty <think></think> pair Qwen3 answers /no_think with", () => {
    expect(leakedThinking('<think>\n\n</think>\n\n{"title":"T"}')).toBe(false);
    expect(leakedThinking('{"title":"T"}')).toBe(false);
    expect(leakedThinking('{"title":"T"}', '')).toBe(false);
  });

  it('flags a block with reasoning in it, or one cut off by the token limit', () => {
    expect(leakedThinking('<think>The user wants a title…</think>{"title":"T"}')).toBe(true);
    expect(leakedThinking('<think>The user wants a title and I should')).toBe(true);
    expect(leakedThinking('{"title":"T"}', 'reasoning here')).toBe(true);
  });
});

describe('v0_12 parseMold', () => {
  it('parses a clean JSON object', () => {
    const out = parseMold('{"title": "Ferrari pit call", "summary": "Pitted too early.", "tags": ["f1", "strategy"]}');
    expect(out).toEqual({ title: 'Ferrari pit call', summary: 'Pitted too early.', tags: ['f1', 'strategy'] });
  });

  it('strips a <think> block before the JSON', () => {
    const out = parseMold('<think>reasoning about the memo</think>{"title": "T", "summary": "S", "tags": []}');
    expect(out.title).toBe('T');
    expect(out.tags).toEqual([]);
  });

  it('strips markdown code fences', () => {
    const out = parseMold('```json\n{"title": "T", "summary": "S", "tags": ["a"]}\n```');
    expect(out.title).toBe('T');
    expect(out.tags).toEqual(['a']);
  });

  it('caps tags at 4 and drops non-string entries', () => {
    const out = parseMold(
      '{"title": "T", "summary": "S", "tags": ["a", "b", "c", "d", "e", 3, null]}',
    );
    expect(out.tags).toEqual(['a', 'b', 'c', 'd']);
  });

  it('truncates an overlong title to 60 characters', () => {
    const longTitle = 'x'.repeat(80);
    const out = parseMold(`{"title": "${longTitle}", "summary": "S", "tags": []}`);
    expect(out.title.length).toBe(60);
  });

  it('defaults tags to an empty array when absent', () => {
    const out = parseMold('{"title": "T", "summary": "S"}');
    expect(out.tags).toEqual([]);
  });

  it('throws when no JSON object is found', () => {
    expect(() => parseMold('not json at all')).toThrow('No JSON object found');
  });

  it('throws when the title is missing or empty', () => {
    expect(() => parseMold('{"title": "", "summary": "S", "tags": []}')).toThrow('missing a usable title');
  });
});
