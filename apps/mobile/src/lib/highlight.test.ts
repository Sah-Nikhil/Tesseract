import { excerptAround, highlightSegments } from './highlight';

const matched = (text: string, query: string) =>
  highlightSegments(text, query)
    .filter((s) => s.match)
    .map((s) => s.text);

describe('v0_35 highlightSegments', () => {
  it('v0_35 marks a word, whatever its case', () => {
    expect(matched('The Pairing rewrite', 'pairing')).toEqual(['Pairing']);
  });

  it('v0_35 marks a whole word from a prefix, as keyword search does', () => {
    expect(matched('a meeting today', 'meet')).toEqual(['meeting']);
  });

  it('v0_35 does not mark text in the middle of a word', () => {
    expect(matched('repairing it', 'pair')).toEqual([]);
  });

  it('v0_35 marks every word of the query', () => {
    expect(matched('the pairing rewrite', 'rewrite pairing')).toEqual(['pairing', 'rewrite']);
  });

  it('v0_35 keeps all the text, in order', () => {
    const text = 'Three things: the pairing rewrite, then pairing again.';
    expect(highlightSegments(text, 'pairing').map((s) => s.text).join('')).toBe(text);
  });

  it('v0_35 treats a query as text, not as a pattern', () => {
    expect(matched('aaa today', 'a+')).toEqual([]);
    expect(matched('costs a+b today', 'a+b')).toEqual(['a+b']);
    expect(() => highlightSegments('anything', '(*[')).not.toThrow();
  });

  it('v0_35 returns the text unmarked for an empty query or no match', () => {
    expect(highlightSegments('some text', '  ')).toEqual([{ text: 'some text', match: false }]);
    expect(highlightSegments('some text', 'other')).toEqual([{ text: 'some text', match: false }]);
  });

  // SQLite's default FTS tokenizer ignores accents, so these rows really are search results.
  it('v0_35 marks a word whose accents differ from the query, and keeps the original text', () => {
    expect(highlightSegments('the café menu', 'cafe')).toEqual([
      { text: 'the ', match: false },
      { text: 'café', match: true },
      { text: ' menu', match: false },
    ]);
    expect(highlightSegments('the cafe menu', 'café')).toEqual([
      { text: 'the ', match: false },
      { text: 'cafe', match: true },
      { text: ' menu', match: false },
    ]);
  });

  it('v0_35 keeps a separately encoded accent inside the marked word', () => {
    const decomposed = 'cafe\u0301 menu';
    expect(highlightSegments(decomposed, 'cafe')).toEqual([
      { text: 'cafe\u0301', match: true },
      { text: ' menu', match: false },
    ]);
  });

  it('v0_35 rebuilds the exact text around accented matches', () => {
    const text = 'Crème brûlée, then Éclair';
    expect(highlightSegments(text, 'creme eclair').map((x) => x.text).join('')).toBe(text);
  });
});

describe('v0_35 excerptAround', () => {
  it('v0_35 leaves the text alone when the match is already near the start', () => {
    expect(excerptAround('the pairing rewrite', 'pairing')).toBe('the pairing rewrite');
  });

  it('v0_35 starts near a later match, at a word boundary', () => {
    const text = 'One long opening sentence about nothing much, and then the pairing rewrite.';
    const out = excerptAround(text, 'pairing');
    expect(out.startsWith('…')).toBe(true);
    expect(out).toContain('pairing rewrite.');
    expect(text.endsWith(out.slice(1))).toBe(true);
    expect(text[text.length - out.length]).toBe(' ');
  });

  it('v0_35 starts near a later match whose accents differ from the query', () => {
    const text = 'One long opening sentence about nothing much, and then the café menu.';
    expect(excerptAround(text, 'cafe')).toContain('café menu.');
    expect(excerptAround(text, 'cafe').startsWith('…')).toBe(true);
  });

  it('v0_35 leaves the text alone with no match', () => {
    expect(excerptAround('nothing here at all', 'pairing')).toBe('nothing here at all');
  });
});
