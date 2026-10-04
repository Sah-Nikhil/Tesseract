import type { ObjectType } from '@tesseract/shared';

import { TYPE_META, hasNoMobileViewer, openRouteFor, rowLabel } from './object-display';

// Every Object Type, read off the map that `Record<ObjectType, …>` forces to be total.
const ALL_TYPES = Object.keys(TYPE_META) as ObjectType[];

describe('v0_20_8 openRouteFor', () => {
  it('gives every Object Type a route — nothing is inert on tap', () => {
    // This is the regression. Browse, Search and Timeline used to gate on an
    // `isOpenable` that admitted only note + custom_canvas, so tapping a photo, a
    // memo, a bookmark or a PDF did nothing, silently, on all three screens.
    for (const type of ALL_TYPES) {
      expect(openRouteFor(type, 'abc')).toMatch(/^\/(note|image|memo)\/abc$/);
    }
  });

  it('sends the two file-backed types to their own screens', () => {
    expect(openRouteFor('image', 'abc')).toBe('/image/abc');
    expect(openRouteFor('voice_memo', 'abc')).toBe('/memo/abc');
  });

  it('sends prose and link types to the general detail screen', () => {
    expect(openRouteFor('note', 'abc')).toBe('/note/abc');
    expect(openRouteFor('bookmark', 'abc')).toBe('/note/abc');
    expect(openRouteFor('website', 'abc')).toBe('/note/abc');
    expect(openRouteFor('custom_canvas', 'abc')).toBe('/note/abc');
  });

  it('never routes a voice memo into the note editor', () => {
    // /note/[id] treats a transcript as ordinary prose and hands it to tentap as
    // EDITABLE content — the same class of mistake v0.18.1 fixed for Bookmarks.
    expect(openRouteFor('voice_memo', 'abc')).not.toContain('/note/');
  });
});

describe('v0_20_8 hasNoMobileViewer', () => {
  it('names the binary types the phone cannot render', () => {
    expect(hasNoMobileViewer('pdf')).toBe(true);
    expect(hasNoMobileViewer('video')).toBe(true);
    expect(hasNoMobileViewer('canvas_drawing')).toBe(true);
  });

  it('does not claim the types that DO have a renderer', () => {
    expect(hasNoMobileViewer('note')).toBe(false);
    expect(hasNoMobileViewer('bookmark')).toBe(false);
    expect(hasNoMobileViewer('custom_canvas')).toBe(false);
  });

  it('never fires for a type routed away from /note/[id]', () => {
    // The flag only guards that screen; a type it can't see must not set it.
    expect(hasNoMobileViewer('image')).toBe(false);
    expect(hasNoMobileViewer('voice_memo')).toBe(false);
  });

  it('every flagged type still has a human label for the banner', () => {
    for (const type of ALL_TYPES) {
      if (hasNoMobileViewer(type)) expect(TYPE_META[type].label.length).toBeGreaterThan(0);
    }
  });
});

describe('v0_20_8 rowLabel', () => {
  const base = { title: null, aiTitle: null, type: 'note' as ObjectType };

  it('prefers a user title, then the AI title', () => {
    expect(rowLabel({ title: 'Mine', aiTitle: 'Theirs', type: 'note' })).toBe('Mine');
    expect(rowLabel({ title: null, aiTitle: 'Theirs', type: 'note' })).toBe('Theirs');
  });

  it('falls back without leaking the internal id for a Canvas', () => {
    expect(rowLabel({ title: null, aiTitle: null, type: 'custom_canvas' })).toBe('Canvas');
  });

  // v0.31.1: the desktop's words, not the raw type in brackets.
  it('v0_31_1 an untitled Object is named as on the desktop', () => {
    expect(rowLabel(base)).toBe('New note');
    expect(rowLabel({ title: null, aiTitle: null, type: 'voice_memo' })).toBe('Voice memo');
    expect(rowLabel({ title: null, aiTitle: null, type: 'pdf' })).toBe('PDF');
    for (const type of ALL_TYPES) {
      expect(rowLabel({ title: null, aiTitle: null, type })).not.toMatch(/^\(|_/);
    }
  });
});
