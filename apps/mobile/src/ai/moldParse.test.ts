import { parseMold } from './moldParse';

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
