import { wrapPlainText } from './tiptap';
import { flattenTiptap } from '../db/flatten';

describe('v0_11 wrapPlainText', () => {
  it('wraps text in a single-paragraph Tiptap doc', () => {
    const json = JSON.parse(wrapPlainText('Ferrari strategy'));
    expect(json).toEqual({
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Ferrari strategy' }] }],
    });
  });

  it('trims surrounding whitespace', () => {
    const json = JSON.parse(wrapPlainText('  padded  '));
    expect(json.content[0].content[0].text).toBe('padded');
  });

  it('produces an empty paragraph (no text node) for blank input', () => {
    const json = JSON.parse(wrapPlainText('   '));
    expect(json).toEqual({ type: 'doc', content: [{ type: 'paragraph', content: [] }] });
  });

  it('output round-trips through flattenTiptap back to the original text', () => {
    // Cross-check against the sibling module rather than re-deriving the JSON
    // shape by hand — an independent way to catch a shape mismatch between the
    // two directions of this conversion.
    expect(flattenTiptap(wrapPlainText('round trip me'))).toBe('round trip me');
  });
});
