import { flattenTiptap } from './flatten';

describe('v0_11 flattenTiptap', () => {
  it('extracts text from a simple paragraph doc', () => {
    const doc = JSON.stringify({
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Ferrari strategy' }] }],
    });
    expect(flattenTiptap(doc)).toBe('Ferrari strategy');
  });

  it('joins text across nested nodes (list items, headings)', () => {
    const doc = JSON.stringify({
      type: 'doc',
      content: [
        { type: 'heading', content: [{ type: 'text', text: 'Race notes' }] },
        {
          type: 'bulletList',
          content: [
            { type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Pit lap 12' }] }] },
            { type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Undercut worked' }] }] },
          ],
        },
      ],
    });
    expect(flattenTiptap(doc)).toBe('Race notes Pit lap 12 Undercut worked');
  });

  it('falls back to the trimmed raw string for non-JSON content', () => {
    expect(flattenTiptap('  a plain transcript, not Tiptap JSON  ')).toBe('a plain transcript, not Tiptap JSON');
  });

  it('returns an empty string for null content', () => {
    expect(flattenTiptap(null)).toBe('');
  });

  it('returns an empty string for a doc with no text nodes', () => {
    const doc = JSON.stringify({ type: 'doc', content: [{ type: 'paragraph', content: [] }] });
    expect(flattenTiptap(doc)).toBe('');
  });
});
