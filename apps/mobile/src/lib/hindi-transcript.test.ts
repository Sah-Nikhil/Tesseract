import { originalColumn } from '@tesseract/shared';

import {
  overridesFingerprint,
  planBackfill,
  planRederive,
  pulledOriginal,
  pulledUserEditAndView,
  pushedTranscriptOriginal,
  pushedUserEditAndView,
} from './hindi-transcript';

// No spread or array destructuring: they make babel emit a runtime helper, which this workspace may not resolve.

const HINDI = 'मुझे नहीं पता कल मिलते हैं';
const LATIN = 'Mujhe nahi pata kal milte hain';
const SEGMENTS = [
  { startMs: 0, endMs: 900, text: 'मुझे नहीं पता' },
  { startMs: 900, endMs: 2000, text: 'कल मिलते हैं' },
];

describe('v0_37_1 the push and the pull carry a memo’s original', () => {
  it('v0_37_1 every voice memo pushes its original or an explicit null; other types nothing (fix round 1, B1)', () => {
    const original = { text: HINDI, segments: SEGMENTS };
    expect(pushedTranscriptOriginal('voice_memo', original)).toEqual({ transcriptOriginal: original });
    expect(pushedTranscriptOriginal('voice_memo', null)).toEqual({ transcriptOriginal: null });
    expect(pushedTranscriptOriginal('note', original)).toEqual({});
  });

  it('v0_37_1 the pull stores an original a desktop serves; round 8: it never deletes one', () => {
    const local = originalColumn(HINDI, SEGMENTS);
    const pull = (served: Parameters<typeof pulledOriginal>[1], words: string, column: string | null = local, stale?: boolean) =>
      pulledOriginal('voice_memo', served, stale, { column, words: LATIN }, words, undefined);
    expect(pull({ text: HINDI, segments: SEGMENTS }, LATIN, null)).toEqual({ column: originalColumn(HINDI, SEGMENTS), stale: 0 });
    // Fix round 2 (NEW-1): an explicit null on the words the original shows: kept, current.
    expect(pull(null, LATIN)).toEqual({ column: local, stale: 0 });
    // Round 8: new words keep it too, marked stale; so does an "original" with no Devanagari.
    expect(pull(null, 'Water the fern.')).toEqual({ column: local, stale: 1 });
    expect(pull({ text: 'English words', segments: null }, 'English words')).toEqual({ column: local, stale: 1 });
    // A served stale mark keeps ours, marked.
    expect(pull(null, LATIN, local, true)).toEqual({ column: local, stale: 1 });
    expect(pulledOriginal('note', { text: HINDI, segments: null }, undefined, { column: null }, HINDI, undefined)).toEqual({ column: null, stale: 0 });
  });

  it('v0_37_1 an older desktop echoing the same words keeps the local original current; new words mark it stale', () => {
    const local = originalColumn(HINDI, SEGMENTS);
    const pull = (words: string, column: string | null = local) => pulledOriginal('voice_memo', undefined, undefined, { column }, words, undefined);
    expect(pull(LATIN)).toEqual({ column: local, stale: 0 });
    expect(pull(HINDI)).toEqual({ column: local, stale: 0 });
    expect(pull('Water the fern.')).toEqual({ column: local, stale: 1 });
    expect(pull(LATIN, null)).toEqual({ column: null, stale: 0 });
  });

  it('v0_40 an English memo keeps what was heard beside its clean version, whatever the desktop knows of it', () => {
    const text = 'we met at the office i liked it';
    const original = { text, segments: null, clean: { words: ['we', 'met', 'at', 'the', 'office.', 'I', 'liked', 'it.'] } };
    const shown = 'We met at the office. I liked it.';
    const column = originalColumn(text, null, null, original.clean);
    expect(pushedTranscriptOriginal('voice_memo', original)).toEqual({ transcriptOriginal: original });
    const pull = (served: Parameters<typeof pulledOriginal>[1], words: string) =>
      pulledOriginal('voice_memo', served, undefined, { column, words: shown }, words, undefined);
    // This build's desktop serves it back; an older one reads it as none and echoes the shown words.
    expect(pull(original, shown)).toEqual({ column, stale: 0 });
    expect(pull(null, shown)).toEqual({ column, stale: 0 });
    // New words: what was heard no longer belongs to them.
    expect(pull(null, 'Water the fern.')).toEqual({ column, stale: 1 });
    const row = { id: 'm', transcript_original: column, content_text: 'x', transcript_segments: null };
    expect(planRederive([row], 'devanagari').map((u) => u.contentText)).toEqual([shown]);
  });

  it('v0_37_1 round 8: a stale original is pushed as null with the mark', () => {
    const original = { text: HINDI, segments: SEGMENTS };
    expect(pushedTranscriptOriginal('voice_memo', original, true)).toEqual({ transcriptOriginal: null, transcriptOriginalStale: true });
  });
});

describe('v0_37_1 which memos a script change rewrites', () => {
  const row = (contentText: string, segments: string | null) => ({
    id: 'm',
    transcript_original: originalColumn(HINDI, SEGMENTS),
    content_text: contentText,
    transcript_segments: segments,
  });

  it('v0_37_1 a Devanagari memo is rewritten in Latin, words and lines', () => {
    const plan = planRederive([row(HINDI, JSON.stringify(SEGMENTS))], 'latin');
    expect(plan).toHaveLength(1);
    expect(plan[0].contentText).toBe(LATIN);
    expect(JSON.parse(plan[0].segments ?? '[]').map((s: { text: string }) => s.text)).toEqual(['Mujhe nahi pata', 'kal milte hain']);
    expect(JSON.parse(plan[0].content).content[0].content[0].text).toBe(LATIN);
  });

  it('v0_37_1 a memo already in the script is left alone, and back to Devanagari restores the original', () => {
    const latin = planRederive([row(HINDI, JSON.stringify(SEGMENTS))], 'latin')[0];
    expect(planRederive([row(latin.contentText, latin.segments)], 'latin')).toEqual([]);
    const back = planRederive([row(latin.contentText, latin.segments)], 'devanagari');
    expect(back[0].contentText).toBe(HINDI);
    expect(JSON.parse(back[0].segments ?? '[]')).toEqual(SEGMENTS);
  });

  it('v0_37_1 an unreadable original is never acted on', () => {
    expect(planRederive([{ id: 'm', transcript_original: '{nope', content_text: HINDI, transcript_segments: null }], 'latin')).toEqual([]);
  });
});

describe('v0_37_1 round 3 on the phone', () => {
  it('v0_37_1 round 7: a memo is spelled with its own pinned spellings, never the current table; the fingerprint follows the spellings', () => {
    // Round 5: a word the romanizer still spells phonetically (टेलीविजन is now read as English).
    const row = { id: 'm', transcript_original: originalColumn('कूपन देखो', null), content_text: 'कूपन देखो', transcript_segments: null };
    expect(planRederive([row], 'latin')[0].contentText).toBe('Kupan dekho');
    const pinned = { ...row, transcript_original: originalColumn('कूपन देखो', null, { कूपन: 'coupon' }) };
    expect(planRederive([pinned], 'latin')[0].contentText).toBe('Coupon dekho');
    const overrides = new Map([['कूपन', 'coupon']]);
    expect(overridesFingerprint(new Map())).not.toBe(overridesFingerprint(overrides));
    expect(overridesFingerprint(overrides)).toBe(overridesFingerprint(new Map([['कूपन', 'coupon']])));
    expect(overridesFingerprint(overrides)).not.toBe(overridesFingerprint(new Map([['कूपन', 'cupon']])));
  });

  it('v0_37_1 an old Devanagari memo gets its words and matching lines as its original; English nothing', () => {
    const segs = JSON.stringify(SEGMENTS);
    const doc = JSON.stringify({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: HINDI }] }] });
    expect(planBackfill([{ id: 'm', content: doc, transcript_segments: segs }])).toEqual([{ id: 'm', original: originalColumn(HINDI, SEGMENTS) }]);
    expect(planBackfill([{ id: 'm', content: doc, transcript_segments: '[{"startMs":0,"endMs":1,"text":"other"}]' }])).toEqual([
      { id: 'm', original: originalColumn(HINDI, null) },
    ]);
    const en = JSON.stringify({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Water' }] }] });
    expect(planBackfill([{ id: 'e', content: en, transcript_segments: null }])).toEqual([]);
  });
});

describe('v0_37_1 round 4: the kept edit and the view travel', () => {
  it('v0_37_1 every voice memo pushes its kept edit and view; other types nothing', () => {
    expect(pushedUserEditAndView('voice_memo', 'mujhe!', 'original')).toEqual({ transcriptUserEdit: 'mujhe!', transcriptView: 'original' });
    expect(pushedUserEditAndView('voice_memo', null, null)).toEqual({ transcriptUserEdit: null, transcriptView: null });
    expect(pushedUserEditAndView('note', 'x', 'original')).toEqual({});
  });

  it('v0_37_1 the pull keeps our edit and view on the same words and drops them for new ones', () => {
    const local = { edit: 'mujhe nahi pata!', view: 'original', original: originalColumn(HINDI, null) };
    expect(pulledUserEditAndView('voice_memo', undefined, undefined, local, HINDI)).toEqual({ edit: 'mujhe nahi pata!', view: 'original' });
    expect(pulledUserEditAndView('voice_memo', null, null, local, 'mujhe nahi pata!')).toEqual({ edit: 'mujhe nahi pata!', view: null });
    expect(pulledUserEditAndView('voice_memo', undefined, undefined, local, 'Water the fern.')).toEqual({ edit: null, view: null });
    expect(pulledUserEditAndView('voice_memo', 'new edit', 'original', local, 'anything')).toEqual({ edit: 'new edit', view: 'original' });
  });
});

// v0.37.1 round 12 (review of round 11, finding 7): the desktop serves this phone's original with
// an empty list of lines (a peer that never had them). The same recognizer text keeps the lines
// this phone has for it; only another text replaces them.
describe('v0_37_1 round 12: the same original served with no lines keeps the phone’s timings', () => {
  it('v0_37_1 segments [] for the same text keep the stored lines', () => {
    const local = originalColumn(HINDI, SEGMENTS);
    const pulled = pulledOriginal('voice_memo', { text: HINDI, segments: [] }, undefined, { column: local, words: LATIN }, LATIN, undefined);
    expect(pulled).toEqual({ column: originalColumn(HINDI, SEGMENTS), stale: 0 });
  });
  it('v0_37_1 segments [] for another text carry no lines of this one', () => {
    const local = originalColumn(HINDI, SEGMENTS);
    const pulled = pulledOriginal('voice_memo', { text: 'पानी लाओ', segments: [] }, undefined, { column: local, words: LATIN }, 'Paani lao', undefined);
    expect(pulled.column).toBe(originalColumn('पानी लाओ', []));
  });
});
