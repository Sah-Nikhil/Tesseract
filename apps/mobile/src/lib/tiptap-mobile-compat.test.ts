import { unsupportedContentReasons } from './tiptap-mobile-compat';

describe('v0_11 unsupportedContentReasons', () => {
  it('returns no reasons for a doc made only of tentap-supported nodes', () => {
    const doc = JSON.stringify({
      type: 'doc',
      content: [
        { type: 'heading', content: [{ type: 'text', text: 'Title' }] },
        {
          type: 'taskList',
          content: [{ type: 'taskItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'todo' }] }] }],
        },
        { type: 'image' },
      ],
    });
    expect(unsupportedContentReasons(doc)).toEqual([]);
  });

  it('flags a table anywhere in the tree', () => {
    const doc = JSON.stringify({
      type: 'doc',
      content: [
        { type: 'paragraph', content: [{ type: 'text', text: 'intro' }] },
        { type: 'table', content: [{ type: 'tableRow', content: [{ type: 'tableCell' }] }] },
      ],
    });
    expect(unsupportedContentReasons(doc)).toEqual(['tables']);
  });

  it('flags a wikilink node and does not duplicate the same reason twice', () => {
    const doc = JSON.stringify({
      type: 'doc',
      content: [
        { type: 'paragraph', content: [{ type: 'wikilink' }, { type: 'wikilink' }] },
      ],
    });
    expect(unsupportedContentReasons(doc)).toEqual(['wikilinks']);
  });

  it('reports both reasons when both are present', () => {
    const doc = JSON.stringify({
      type: 'doc',
      content: [{ type: 'table' }, { type: 'wikilink' }],
    });
    expect(unsupportedContentReasons(doc).sort()).toEqual(['tables', 'wikilinks']);
  });

  it('returns no reasons for null content', () => {
    expect(unsupportedContentReasons(null)).toEqual([]);
  });

  it('returns no reasons for non-JSON content (plain text bodies)', () => {
    expect(unsupportedContentReasons('a voice memo transcript')).toEqual([]);
  });
});
