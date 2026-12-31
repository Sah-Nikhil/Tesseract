import { cardText, hostOf, matchedDetail } from './object-card';

const base = {
  type: 'note' as const,
  title: null,
  aiTitle: null,
  aiSummary: null,
  content: null,
  durationMs: null,
  transcriptBy: null,
};
const doc = (...lines: string[]) =>
  JSON.stringify({ type: 'doc', content: lines.map((text) => ({ type: 'paragraph', content: [{ type: 'text', text }] })) });

describe('v0_45_1 what a card says', () => {
  test('v0_45_1 a few typed words are shown once, plain', () => {
    const words = 'Ask Meera for the beach house keys';
    expect(cardText({ ...base, title: words, content: doc(words) })).toEqual({ title: words, detail: null, plain: true });
    expect(cardText({ ...base, content: doc(words) })).toEqual({ title: words, detail: null, plain: true });
  });

  test('v0_45_1 a long line cut into a title is shown whole, not cut and then repeated', () => {
    const long = 'word '.repeat(30).trim();
    expect(cardText({ ...base, title: long.slice(0, 80), content: doc(long) })).toEqual({ title: long, detail: null, plain: true });
  });

  test('v0_45_1 a note with a title shows the rest of its text, or its summary', () => {
    const note = { ...base, title: 'Shelf', content: doc('Shelf', '92 cm wide') };
    expect(cardText(note)).toEqual({ title: 'Shelf', detail: '92 cm wide', plain: false });
    expect(cardText({ ...note, aiSummary: 'Kitchen measurements' }).detail).toBe('Kitchen measurements');
  });

  test('v0_45_1 an empty note still says what it is', () => {
    expect(cardText({ ...base, title: 'Later' })).toEqual({ title: 'Later', detail: 'Note', plain: false });
  });

  test('v0_45_1 a memo says how long it is and what it still waits for', () => {
    const memo = { ...base, type: 'voice_memo' as const, durationMs: 84_000 };
    expect(cardText({ ...memo, content: 'words' }).detail).toBe('1:24, voice memo');
    expect(cardText({ ...memo, content: 'words', pendingPipeline: 'mold' }).detail).toBe('1:24, voice memo');
    expect(cardText({ ...memo, pendingPipeline: 'transcribe:1' }).detail).toBe('1:24, not transcribed yet');
    expect(cardText({ ...memo, pendingPipeline: 'transcribe:failed' }).detail).toBe('1:24, couldn’t be transcribed');
    expect(cardText({ ...memo, transcriptBy: 'desktop_pending' }).detail).toBe('1:24, waiting for the desktop');
    const gaveUp = { ...memo, transcriptBy: 'desktop_pending' as const, desktopTranscribeError: 'the transcription engine is not installed' };
    expect(cardText(gaveUp).detail).toBe('1:24, couldn’t be transcribed');
    expect(cardText({ ...gaveUp, content: 'words' }).detail).toBe('1:24, voice memo');
    expect(cardText({ ...memo, durationMs: null }).detail).toBe('Voice memo');
  });

  test('v0_45_1 a link shows its site', () => {
    expect(cardText({ ...base, type: 'bookmark', title: 'Rice', content: 'https://www.rice.example/a?b' }).detail).toBe('rice.example');
    expect(hostOf('not a link')).toBeNull();
  });

  test('v0_45_1 a search result shows where the words are, without repeating the title', () => {
    const said = (o: Parameters<typeof cardText>[0], query: string) => matchedDetail(o, cardText(o), query);
    const plan = { ...base, title: 'Goa trip plan', content: doc('Goa trip plan', 'Thursday night train') };
    expect(said(plan, 'thurs')).toBe('Thursday night train');
    expect(said(plan, 'plan')).toBe('Thursday night train');
    const memo = { ...base, type: 'voice_memo' as const, title: 'Walk', durationMs: 84_000, content: 'ask about the keys' };
    expect(said(memo, 'keys')).toBe('ask about the keys');
    expect(said(memo, 'walk')).toBe('1:24, voice memo');
    // Typed words found through the summary the desktop wrote about them.
    const words = { ...base, content: doc('Cluly for mobile.'), aiSummary: 'An app that tracks a call' };
    expect(said(words, 'track')).toBe('An app that tracks a call');
    expect(said(words, 'mobile')).toBeNull();
  });

  test('v0_45_1 a drawing never shows its raw scene', () => {
    expect(cardText({ ...base, type: 'canvas_drawing', title: 'Plan', content: '{"elements":[]}' }).detail).toBe('Drawing');
  });
});
