import { SECTIONS, sectionForPath, VIEWS, viewForPath } from './sections';

describe('v0.45.1 sections and views', () => {
  it('v0.45.1 Home is the middle section, and the Vault is first, so a swipe to the right is free there', () => {
    expect(SECTIONS.map((s) => s.route)).toEqual(['vault', 'index', 'chat']);
  });

  it('v0.45.1 the + button is on Home and in the Vault, whatever view is open, and not in Chat', () => {
    const has = (path: string) => sectionForPath(path)?.capture ?? false;
    expect(['/', '/vault', '/vault/notes', '/vault/timeline?x=1'].map(has)).toEqual([true, true, true, true]);
    expect(has('/chat')).toBe(false);
  });

  it('v0.45.1 a screen opened over the sections is in none of them', () => {
    for (const path of ['/note/1', '/settings', '/search', '/memo/vault']) expect(sectionForPath(path)).toBeNull();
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
    expect(viewForPath('/vault/timeline/x').label).toBe('Timeline');
  });

  it('v0.45.1 the Stream is gone, and an old link to it opens the Vault', () => {
    expect(VIEWS.map((v) => v.label)).toEqual(['Folders', 'Notes', 'Tags', 'Timeline']);
    expect(viewForPath('/vault/stream').label).toBe('Folders');
  });
});
