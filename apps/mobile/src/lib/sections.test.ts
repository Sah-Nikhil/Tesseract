import { SECTIONS, VIEWS, viewForPath } from './sections';

describe('v0.45.1 sections and views', () => {
  it('v0.45.1 Home is the middle section', () => {
    expect(SECTIONS.map((s) => s.route)).toEqual(['vault', 'index', 'chat']);
  });

  it('v0.45.1 every view is found from its own address', () => {
    for (const view of VIEWS) expect(viewForPath(view.href)).toBe(view);
  });

  it('v0.45.1 the Vault opens on Folders, and an unknown address does too', () => {
    for (const path of ['/vault', '/vault/', '/', '/note/1', '/vault/nothing']) {
      expect(viewForPath(path).label).toBe('Folders');
    }
  });

  it('v0.45.1 a query or a longer address does not hide the view', () => {
    expect(viewForPath('/vault/notes?x=1').label).toBe('Notes');
    expect(viewForPath('/vault/stream/x').label).toBe('Stream');
  });
});
