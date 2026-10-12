import { describe, expect, test } from 'bun:test';
import {
  activeLineIndex,
  canSaveTranscript,
  editedParagraphs,
  markTerms,
  paragraphsDoc,
  transcriptDraft,
  transcriptLines,
} from './transcript';

describe('memo transcript editing', () => {
  test('v0_31_31 the editor opens on the paragraphs and saves them back unchanged', () => {
    const paragraphs = ['Queue growth test.', 'Water the fern.'];
    const draft = transcriptDraft(paragraphs);
    expect(draft).toBe('Queue growth test.\n\nWater the fern.');
    expect(editedParagraphs(draft)).toEqual(paragraphs);
    expect(canSaveTranscript(paragraphs, draft)).toBe(false);
  });

  test('v0_31_31 one paragraph per non-empty line, trimmed, as Rust splits it', () => {
    expect(editedParagraphs('  One. \r\n\r\n\nTwo.\n   \nThree.')).toEqual(['One.', 'Two.', 'Three.']);
  });

  test('v0_31_31 whitespace alone is not a change; a word or a new paragraph is', () => {
    const paragraphs = ['Water the fern.'];
    expect(canSaveTranscript(paragraphs, '  Water the fern.  \n\n')).toBe(false);
    expect(canSaveTranscript(paragraphs, 'Water the firm.')).toBe(true);
    expect(canSaveTranscript(paragraphs, 'Water the\nfern.')).toBe(true);
  });

  test("v0_31_31 an empty edit can't be saved, even over an empty transcript", () => {
    expect(canSaveTranscript(['Water the fern.'], ' \n \n')).toBe(false);
    expect(canSaveTranscript([], '')).toBe(false);
  });

  test("v0_31_31 a saved edit is the desktop's document shape", () => {
    // Same keys in the same order as Rust's `wrap_paragraphs` (serde_json sorts keys,
    // so compare parsed values, not strings).
    expect(JSON.parse(paragraphsDoc(['One.', 'Two.']))).toEqual({
      type: 'doc',
      content: [
        { type: 'paragraph', content: [{ type: 'text', text: 'One.' }] },
        { type: 'paragraph', content: [{ type: 'text', text: 'Two.' }] },
      ],
    });
  });
});

describe('tappable lines (ADR-0054)', () => {
  const segs = [
    { startMs: 0, endMs: 1800, text: ' Queue growth test.' },
    { startMs: 1800, endMs: 3200, text: 'Water the fern. ' },
  ];

  test('v0_31_31 segments that are exactly the transcript are its lines', () => {
    const lines = transcriptLines(['Queue growth test.  Water the fern.'], segs);
    expect(lines?.map((l) => l.text)).toEqual(['Queue growth test.', 'Water the fern.']);
    expect(lines?.[1].startMs).toBe(1800);
  });

  test("v0_31_31 no segments, or segments of other words, give no lines to tap", () => {
    expect(transcriptLines(['Queue growth test. Water the fern.'], null)).toBeNull();
    expect(transcriptLines(['Queue growth test. Water the fern.'], [])).toBeNull();
    expect(transcriptLines(['Queue growth test. Water the firm.'], segs)).toBeNull();
    expect(transcriptLines([], segs)).toBeNull();
  });

  test('v0_31_31 the playing line is the last one started', () => {
    const lines = [
      { startMs: 0, endMs: 1000, text: 'a' },
      { startMs: 1000, endMs: 2000, text: 'b' },
    ];
    expect(activeLineIndex(lines, 0)).toBe(0);
    expect(activeLineIndex(lines, 1500)).toBe(1);
    expect(activeLineIndex([{ startMs: 500, endMs: 900, text: 'a' }], 100)).toBe(-1);
  });
});

describe("a search's words", () => {
  test('v0_31_31 whole words and prefixes are marked, case and accents aside', () => {
    const pieces = markTerms('Meeting Zoë at the café; meet', [
      { text: 'meet', prefix: true },
      { text: 'zoe', prefix: false },
      { text: 'cafe', prefix: false },
    ]);
    expect(pieces).toEqual([
      { text: 'Meeting', mark: true },
      { text: ' ', mark: false },
      { text: 'Zoë', mark: true },
      { text: ' at the ', mark: false },
      { text: 'café', mark: true },
      { text: '; ', mark: false },
      { text: 'meet', mark: true },
    ]);
    expect(pieces.map((p) => p.text).join('')).toBe('Meeting Zoë at the café; meet');
  });

  test('v0_31_31 a whole-word term does not mark a longer word; no terms marks nothing', () => {
    expect(markTerms('go going', [{ text: 'go', prefix: false }])).toEqual([
      { text: 'go', mark: true },
      { text: ' going', mark: false },
    ]);
    expect(markTerms('water', [])).toEqual([{ text: 'water', mark: false }]);
    expect(markTerms('', [{ text: 'a', prefix: true }])).toEqual([]);
  });
});
