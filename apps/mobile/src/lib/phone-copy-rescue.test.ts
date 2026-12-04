import { phoneCopyKey, phoneCopyOwnerId, phoneCopyRescueKey, PHONE_COPY_KEY_PREFIX } from '../db/phoneCopySql';
import {
  encodePhoneCopyRescue,
  missingNoteMessage,
  parsePhoneCopyRescue,
  pushedContentFormat,
  rescueMessage,
  rescuedNoteFor,
  rescuedNoteLinkLabel,
} from './phone-copy-rescue';

function doc(text: string): string {
  return JSON.stringify({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] });
}

const OWNER = { title: 'Desktop title', content: doc('desktop words'), contentFormat: 'tiptap' };

describe("v0_35 round 13: the phone's version a copy becomes", () => {
  it('takes both parts from a copy that holds both', () => {
    const note = rescuedNoteFor(
      { setAsideAt: 1, desktopModifiedAt: 2, title: { value: 'Phone title' }, body: { content: doc('phone words'), format: 'tiptap' } },
      OWNER,
    );
    expect(note).toEqual({ title: 'Phone title', content: doc('phone words'), contentFormat: 'tiptap', contentText: 'phone words' });
  });

  it("takes the note's body for a title-only copy, and the note's title for a body-only copy", () => {
    expect(rescuedNoteFor({ setAsideAt: 1, desktopModifiedAt: 2, title: { value: 'Phone title' } }, OWNER)).toMatchObject({
      title: 'Phone title',
      content: OWNER.content,
      contentText: 'desktop words',
    });
    expect(
      rescuedNoteFor({ setAsideAt: 1, desktopModifiedAt: 2, body: { content: '# md', format: 'markdown' } }, OWNER),
    ).toEqual({ title: 'Desktop title', content: '# md', contentFormat: 'markdown', contentText: '# md' });
  });

  it("keeps a copy's cleared title cleared, never the note's", () => {
    expect(rescuedNoteFor({ setAsideAt: 1, desktopModifiedAt: 2, title: { value: null } }, OWNER).title).toBeNull();
  });

  it('with no note left, a part the copy left out is empty', () => {
    expect(rescuedNoteFor({ setAsideAt: 1, desktopModifiedAt: 2, title: { value: 'Only a title' } }, null)).toEqual({
      title: 'Only a title',
      content: null,
      contentFormat: 'tiptap',
      contentText: '',
    });
  });
});

describe('v0_35 round 13: copy keys and rescue markers', () => {
  it("reads a copy key's note id back, whatever the id holds", () => {
    expect(phoneCopyOwnerId(phoneCopyKey('0199-abc', 1_700_000_000_000))).toBe('0199-abc');
    expect(phoneCopyOwnerId(phoneCopyKey('a.b.c', 5))).toBe('a.b.c');
    expect(phoneCopyOwnerId('tesseract.syncCursor')).toBeNull();
    expect(phoneCopyOwnerId(`${PHONE_COPY_KEY_PREFIX}n1.123`)).toBeNull();
    expect(phoneCopyOwnerId(phoneCopyRescueKey('r1'))).toBeNull();
  });

  it('round-trips a marker and refuses one with no note id', () => {
    const marker = { fromNoteId: 'n1', reason: 'vault-switch' as const, at: 9 };
    expect(parsePhoneCopyRescue(encodePhoneCopyRescue(marker))).toEqual(marker);
    expect(parsePhoneCopyRescue('{"reason":"deleted"}')).toBeNull();
    expect(parsePhoneCopyRescue('nope')).toBeNull();
    expect(parsePhoneCopyRescue(JSON.stringify({ fromNoteId: 'n1', reason: 'odd' }))).toEqual({
      fromNoteId: 'n1',
      reason: 'deleted',
      at: 0,
    });
  });

  it('says where the note came from and what a missing note left', () => {
    expect(rescueMessage({ fromNoteId: 'n', reason: 'deleted', at: 0 })).toContain('deleted on your desktop');
    expect(rescueMessage({ fromNoteId: 'n', reason: 'vault-switch', at: 0 })).toContain('paired with another Vault');
    expect(missingNoteMessage({ rescued: 0, leftover: 0 })).not.toContain('version');
    expect(missingNoteMessage({ rescued: 1, leftover: 0 })).toContain('separate note');
    expect(missingNoteMessage({ rescued: 0, leftover: 1 })).toContain('still holds');
  });

  // v0.36 review (P3): an untitled rescued note's link read `Open “[object Object]”`.
  it('v0_36 labels a link to an untitled rescued note with the note fallback', () => {
    expect(rescuedNoteLinkLabel(null)).toBe('Open “New note”');
    expect(rescuedNoteLinkLabel('  ')).toBe('Open “New note”');
    expect(rescuedNoteLinkLabel('Groceries')).toBe('Open “Groceries”');
    expect(rescuedNoteLinkLabel(null)).not.toContain('object');
  });
});

describe('v0_35 round 13: the push names a markdown body', () => {
  it('sends contentFormat only for markdown, so a created row keeps its format', () => {
    expect(pushedContentFormat('markdown')).toEqual({ contentFormat: 'markdown' });
    expect(pushedContentFormat('tiptap')).toEqual({});
    expect(pushedContentFormat(null)).toEqual({});
  });
});
