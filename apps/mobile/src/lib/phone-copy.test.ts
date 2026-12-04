import type { TesseractObject } from '@tesseract/shared';

import {
  canUsePhoneBody,
  encodePhoneCopy,
  parsePhoneCopy,
  phoneCopyBodyText,
  phoneCopyFor,
  phoneCopyMessage,
  withoutPart,
  type PhoneCopy,
} from './phone-copy';

function doc(...paragraphs: string[]): string {
  return JSON.stringify({
    type: 'doc',
    content: paragraphs.map((text) => ({ type: 'paragraph', content: [{ type: 'text', text }] })),
  });
}

const TABLE_DOC = JSON.stringify({
  type: 'doc',
  content: [{ type: 'table', content: [{ type: 'tableRow', content: [{ type: 'tableCell', content: [] }] }] }],
});

const DESKTOP = {
  title: 'Desktop title',
  content: doc('desktop words'),
  modifiedAt: 900,
} as Pick<TesseractObject, 'title' | 'content' | 'modifiedAt'>;

describe("v0_35 round 11: what of the phone's version is kept", () => {
  it('keeps the title and the body when both differ (finding 3: the title was dropped)', () => {
    const copy = phoneCopyFor({ title: 'Phone title', content: doc('phone words'), contentFormat: 'tiptap' }, DESKTOP, 5);
    expect(copy).toEqual({
      setAsideAt: 5,
      desktopModifiedAt: 900,
      title: { value: 'Phone title' },
      body: { content: doc('phone words'), format: 'tiptap' },
    });
  });

  it('keeps only the part that differs', () => {
    expect(
      phoneCopyFor({ title: 'Phone title', content: DESKTOP.content, contentFormat: 'tiptap' }, DESKTOP, 5),
    ).toEqual({ setAsideAt: 5, desktopModifiedAt: 900, title: { value: 'Phone title' } });
    expect(
      phoneCopyFor({ title: DESKTOP.title, content: doc('phone words'), contentFormat: 'tiptap' }, DESKTOP, 5)?.title,
    ).toBeUndefined();
  });

  it('keeps nothing when the phone says what the desktop says', () => {
    expect(phoneCopyFor({ title: DESKTOP.title, content: DESKTOP.content, contentFormat: 'tiptap' }, DESKTOP, 5)).toBeNull();
    // An empty title and no title are the same thing.
    expect(
      phoneCopyFor({ title: '', content: DESKTOP.content, contentFormat: 'tiptap' }, { ...DESKTOP, title: null }, 5),
    ).toBeNull();
  });

  it("keeps a phone note's missing title as a value when the desktop added one", () => {
    expect(phoneCopyFor({ title: null, content: DESKTOP.content, contentFormat: 'tiptap' }, DESKTOP, 5)?.title).toEqual({
      value: null,
    });
  });

  it('keeps the body format the phone row had', () => {
    expect(phoneCopyFor({ title: DESKTOP.title, content: '# md', contentFormat: 'markdown' }, DESKTOP, 5)?.body).toEqual({
      content: '# md',
      format: 'markdown',
    });
  });
});

describe('v0_35 round 11: a stored copy reads back safely', () => {
  it('round-trips', () => {
    const copy: PhoneCopy = {
      setAsideAt: 5,
      desktopModifiedAt: 900,
      title: { value: null },
      body: { content: doc('a'), format: 'tiptap' },
    };
    expect(parsePhoneCopy(encodePhoneCopy(copy))).toEqual(copy);
  });

  it('drops what is malformed instead of offering garbage', () => {
    expect(parsePhoneCopy('not json')).toBeNull();
    expect(parsePhoneCopy(42)).toBeNull();
    expect(parsePhoneCopy(JSON.stringify({ setAsideAt: 1 }))).toBeNull();
    expect(parsePhoneCopy(JSON.stringify({ title: { value: 7 }, body: { content: 'x' } }))).toEqual({
      setAsideAt: 0,
      desktopModifiedAt: 0,
      body: { content: 'x', format: 'tiptap' },
    });
  });
});

describe('v0_35 round 11: using a part removes only that part', () => {
  const both: PhoneCopy = {
    setAsideAt: 5,
    desktopModifiedAt: 900,
    title: { value: 'T' },
    body: { content: doc('a'), format: 'tiptap' },
  };

  it('leaves the other part to offer', () => {
    expect(withoutPart(both, 'title')).toEqual({ setAsideAt: 5, desktopModifiedAt: 900, body: both.body });
    expect(withoutPart(both, 'body')).toEqual({ setAsideAt: 5, desktopModifiedAt: 900, title: both.title });
  });

  it('is gone once nothing is left', () => {
    expect(withoutPart(withoutPart(both, 'title')!, 'body')).toBeNull();
  });

  it('never changes the copy it was given', () => {
    withoutPart(both, 'title');
    expect(both.title).toEqual({ value: 'T' });
  });
});

describe('v0_35 round 11: the phone text stays reachable on a read-only note (finding 1)', () => {
  it('goes back into the editor only on an editable note with a body the phone editor supports', () => {
    const plain = { content: doc('phone words'), format: 'tiptap' as const };
    expect(canUsePhoneBody(plain, true)).toBe(true);
    // The desktop's version made the note read-only on the phone: no editor to put it in.
    expect(canUsePhoneBody(plain, false)).toBe(false);
    // A body tentap would mangle, or a markdown body, is never put into the editor.
    expect(canUsePhoneBody({ content: TABLE_DOC, format: 'tiptap' }, true)).toBe(false);
    expect(canUsePhoneBody({ content: '# md', format: 'markdown' }, true)).toBe(false);
  });

  it('is always readable as words, whatever the format', () => {
    expect(phoneCopyBodyText({ content: doc('first', 'second'), format: 'tiptap' })).toContain('first');
    expect(phoneCopyBodyText({ content: doc('first', 'second'), format: 'tiptap' })).toContain('second');
    expect(phoneCopyBodyText({ content: '# md body', format: 'markdown' })).toBe('# md body');
    expect(phoneCopyBodyText({ content: null, format: 'tiptap' })).toBe('');
  });

  it('says what is kept, and says when it can only be read', () => {
    const both: PhoneCopy = {
      setAsideAt: 5,
      desktopModifiedAt: 900,
      title: { value: 'T' },
      body: { content: doc('a'), format: 'tiptap' },
    };
    expect(phoneCopyMessage(both, { bodyUsable: true, more: 0 })).toMatch(/title and text are kept/);
    expect(phoneCopyMessage(both, { bodyUsable: false, more: 0 })).toMatch(/can only be read and selected/);
    expect(phoneCopyMessage(withoutPart(both, 'body')!, { bodyUsable: false, more: 0 })).toMatch(/title is kept/);
    expect(phoneCopyMessage(withoutPart(both, 'body')!, { bodyUsable: false, more: 0 })).not.toMatch(/only be read/);
    expect(phoneCopyMessage(both, { bodyUsable: true, more: 2 })).toMatch(/2 older versions are kept too/);
  });
});
