import { describe, expect, test } from 'bun:test';

import cases from '../romanize/cleanup-cases.json';
import { cleanUpTranscript, phoneCleanVersion, stopImpossible } from './cleanup';
import { followsHindiScript, parseOriginalColumn, recognizerTranscript, scriptFrozenByEdit, transcriptViewOffer } from './hindi-script';
import { heardTranscript } from './memo-cleanup';
import { SPEECH_CANDIDATES } from './speech-setup';

const lines = (...texts: string[]) => texts.map((text, i) => ({ startMs: i * 4000, endMs: i * 4000 + 2500, text }));
const clean = (...texts: string[]) => cleanUpTranscript(texts.join(' '), lines(...texts))!.words.filter(Boolean).join(' ');

describe('v0_40 full stops only where the grammar says a sentence ended', () => {
  test('v0_40 no thinking pause in the written memos gets a full stop', () => {
    const wrong: string[] = [];
    let found = 0;
    let ends = 0;
    for (const memo of cases.memos) {
      const parts = memo.slice(4).split(/(?<=,) | (?=[|/] )/);
      const kinds = parts.slice(1).map((p, i) => (parts[i].endsWith(',') ? ',' : p[0]));
      const texts = parts.map((p) => p.replace(/^[|/] /, '').replace(/,$/, ''));
      const words = cleanUpTranscript(texts.join(' '), lines(...texts))!.words;
      let at = 0;
      kinds.forEach((kind, i) => {
        at += texts[i].split(' ').length;
        const stop = /[.।]$/.test(words[at - 1]);
        if (kind === '|') {
          ends++;
          if (stop) found++;
        } else if (stop) wrong.push(memo);
      });
    }
    expect(wrong).toEqual([]);
    // Most real ends stay unmarked, the price of never guessing. The rules must still find some.
    expect(found / ends).toBeGreaterThan(0.2);
  });

  test('v0_40 a pause alone is not enough, on either side', () => {
    expect(clean('मैं कल दिल्ली जाऊंगा', 'मुझे टिकट बुक करनी है')).toBe('मैं कल दिल्ली जाऊंगा। मुझे टिकट बुक करनी है।');
    expect(clean('मैं कल दिल्ली जाऊंगा', 'और वहां से मुंबई जाऊंगा')).toBe('मैं कल दिल्ली जाऊंगा और वहां से मुंबई जाऊंगा।');
    expect(clean('मैं कल दिल्ली', 'मुझे टिकट बुक करनी है')).toBe('मैं कल दिल्ली मुझे टिकट बुक करनी है।');
    expect(clean('we have a meeting tomorrow', 'i need to prepare the slides')).toBe('we have a meeting tomorrow. I need to prepare the slides.');
    expect(clean('this is the book', 'i was talking about')).toBe('this is the book I was talking about.');
  });

  // One row a rule: before, after, and whether a sentence ends between them.
  const PAUSES: [string, string, string, boolean][] = [
    ['"ये है" points at what comes', 'सबसे बड़ी problem ये है', 'हम late हो जाएंगे', false],
    ['"अगर" after a finished clause opens the next', 'मैं घर पर हूँ अगर बारिश होती है', 'मैं नहीं आऊंगा', false],
    ['"चूँकि" with either nasal sign', 'चूँकि ये समस्या पहले नहीं थी', 'वो लोग शहर में रहते हैं', false],
    ['"जो" after a finished clause belongs to it', 'ये वही किताब है जो मुझे चाहिए थी', 'मैं कल ले लूंगा', true],
    ['"वो" can be the other half', 'जो लड़का वहां खड़ा है हंस रहा है', 'वो मेरा भाई है', false],
    ['a doer opens a sentence', 'मुझे कल जल्दी जाना है', 'राहुल ने भी यही बोला था', true],
    ['"जिसे राहुल ने" does not', 'मुझे वो किताब चाहिए', 'जिसे राहुल ने लिखा है', false],
    ['"और राहुल ने" does not', 'मुझे कल जल्दी जाना है', 'और राहुल ने भी यही बोला था', false],
    ['two words are not a sentence', 'मुझे कल जल्दी जाना है', 'मैं हूँ', false],
    ['"with" ends nothing', 'we walked there with', 'i need more of them', false],
    ['a clause can hang on "the report"', 'i finished the report', 'we need for monday', false],
    ['unless it has its own object', 'i finished the report', 'it has the wrong amount', true],
    ['who said it', 'surely i will excuse you', 'she cried out loud', false],
    ['"and yeah" is never part of the clause', 'we send the code to the phone', 'and yeah this is the plan', true],
    ['starting over', 'my brother told us about it', 'it was a good story', false],
  ];
  test.each(PAUSES)('v0_40 %s', (_, before, after, ends) => {
    const words = cleanUpTranscript(`${before} ${after}`, lines(before, after))!.words;
    expect(/[.।]$/.test(words[before.split(' ').length - 1])).toBe(ends);
  });

  test('v0_40 the model’s own full stop cannot stand before "कि"', () => {
    const at = (before: string, after: string) => stopImpossible(before.split(' '), after.split(' '));
    expect(at('मुझे वो बात बतानी है', 'कि मैं कल आऊंगा')).toBe(true);
    expect(at('मैं कल आऊंगा', 'तुम भी आना')).toBe(false);
  });

  test('v0_40 no pause, or lines of other words: only the end', () => {
    const words = 'मैं कल दिल्ली जाऊंगा मुझे टिकट बुक करनी है';
    expect(cleanUpTranscript(words, null)!.words.join(' ')).toBe(`${words}।`);
    expect(cleanUpTranscript(words, lines('मैं कल दिल्ली जाऊंगा', 'मुझे टिकट'))!.words.join(' ')).toBe(`${words}।`);
    const quick = [{ startMs: 0, endMs: 2000, text: 'मैं कल दिल्ली जाऊंगा' }, { startMs: 2699, endMs: 5000, text: 'मुझे टिकट बुक करनी है' }];
    expect(cleanUpTranscript(words, quick)!.words.join(' ')).toBe(`${words}।`);
  });

  test('v0_40 a transcript cut short gets no full stop at its end', () => {
    expect(phoneCleanVersion('i will call the', [], { languages: ['en'], complete: false, level: 'balanced', unpunctuated: true })!.words.join(' ')).toBe('I will call the');
    expect(phoneCleanVersion('i will call them', [], { languages: ['en'], complete: true, level: 'balanced', unpunctuated: true })!.words.join(' ')).toBe('I will call them.');
  });

  test('v0_40 a memo that may be in another language is left as heard', () => {
    expect(phoneCleanVersion('मी उद्या येईन', [], { languages: ['mr', 'en'], complete: true, level: 'balanced', unpunctuated: true })).toBeNull();
    expect(phoneCleanVersion('मैं कल आऊंगा', [], { languages: ['en', 'hi'], complete: true, level: 'balanced', unpunctuated: true })).not.toBeNull();
  });

  test('v0_40 only the speaker is a capital I', () => {
    expect(clean("i think i'll buy the i phone")).toBe("I think I'll buy the i phone.");
    expect(clean('chat gpt says a i is good')).toBe('ChatGPT says a i is good.');
  });
});

describe('v0_40 the phone tidies by its AI level', () => {
  const at = (level: 'fast' | 'balanced' | 'accurate', text: string, unpunctuated: boolean, languages = ['en', 'hi']) =>
    phoneCleanVersion(text, lines(text), { languages, complete: true, level, unpunctuated });
  const said = 'umm मुझे तेरह plates चाहिए नहीं नहीं पंद्रह plates चाहिए';

  test('v0_40 Fast keeps nothing beside the words, Balanced adds marks, Accurate also drops and asks for the AI', () => {
    expect(at('fast', said, true)).toBeNull();
    expect(at('balanced', said, true)).toEqual({ words: [...said.split(' ').slice(0, -1), 'चाहिए।'] });
    expect(at('accurate', said, true)).toEqual({ words: ['', 'मुझे', '', '', '', '', '', 'पंद्रह', 'plates', 'चाहिए।'], pending: 0 });
  });

  test('v0_40 a model with punctuation of its own is tidied only at Accurate, and keeps its marks', () => {
    const text = 'So, um, we met at 9 a.m. in Delhi. It was good.';
    expect([at('fast', text, false), at('balanced', text, false)]).toEqual([null, null]);
    const clean = at('accurate', text, false)!;
    expect(clean).toEqual({ words: ['So', '', 'we', 'met', 'at', '9', 'a.m.', 'in', 'Delhi.', 'It', 'was', 'good.'], pending: 0 });
    const shown = recognizerTranscript(text, lines(text), 'latin', undefined, clean);
    expect(shown.text).toBe('So we met at 9 a.m. in Delhi. It was good.');
    expect(heardTranscript(parseOriginalColumn(shown.original), 'latin', null)).toBe(text);
  });

  test('v0_40 what an engine wrote around a dropped word is put right', () => {
    const tidy = (...texts: string[]) => cleanUpTranscript(texts.join(' '), lines(...texts), { accurate: true })!.words.filter(Boolean).join(' ');
    expect(tidy('Um, so we left.')).toBe('So we left.');
    expect(tidy('I left early, um. ER was closed.')).toBe('I left early. ER was closed.');
    expect(tidy('she said "we are together." it is')).toBe('she said "we are together." it is.');
    // "umm" on either side of the pause does not hide the sentence's end.
    expect(tidy('मैं कल दिल्ली जाऊंगा umm', 'umm मुझे टिकट बुक करनी है')).toBe('मैं कल दिल्ली जाऊंगा। मुझे टिकट बुक करनी है।');
    expect(tidy('she said "we are together."', 'he left')).toBe('she said "we are together." he left.');
  });

  test('v0_40 a memo in another language is left alone at every level', () => {
    expect([at('balanced', 'um hola', true, ['es']), at('accurate', 'um hola', true, ['en', 'es'])]).toEqual([null, null]);
  });
});

describe('v0_40 what the phone stores for a model that writes no punctuation', () => {
  const said = ['we met rahul in delhi', 'i think it went well'];
  const store = (texts: string[], script: 'latin' | 'devanagari' = 'latin') => {
    const text = texts.join(' ');
    return recognizerTranscript(text, lines(...texts), script, undefined, phoneCleanVersion(text, lines(...texts), { languages: ['en', 'hi'], complete: true, level: 'balanced', unpunctuated: true }));
  };

  test('v0_40 an English memo shows the clean words, keeps the heard ones and its line times', () => {
    for (const script of ['latin', 'devanagari'] as const) {
      const stored = store(said, script);
      expect(stored.text).toBe('We met rahul in Delhi. I think it went well.');
      expect(stored.segments.map((s) => s.startMs)).toEqual([0, 4000]);
      expect(stored.segments.map((s) => s.text).join(' ')).toBe(stored.text);
      const original = parseOriginalColumn(stored.original)!;
      expect(original.text).toBe(said.join(' '));
      expect(heardTranscript(original, script, null)).toBe('We met rahul in delhi i think it went well');
      // The user's edit wins, and nothing about the Hindi script is offered for English.
      expect(heardTranscript(original, script, 'user')).toBeNull();
      expect(transcriptViewOffer(script, original, 'user', null, 'My words')).toBeNull();
      expect(transcriptViewOffer(script, original, null, null, stored.text, true)).toBeNull();
      expect([scriptFrozenByEdit(original, 'user'), followsHindiScript(original, null)]).toEqual([false, false]);
    }
  });

  test('v0_40 a Hindi memo keeps its clean-up in both scripts', () => {
    const hindi = ['मैं कल दिल्ली जाऊंगा', 'मुझे टिकट book करनी है'];
    expect(store(hindi).text).toBe('Main kal Delhi jaunga. Mujhe ticket book karni hai.');
    expect(store(hindi, 'devanagari').text).toBe('मैं कल दिल्ली जाऊंगा। मुझे टिकट book करनी है।');
    expect(heardTranscript(parseOriginalColumn(store(hindi).original), 'latin', null)).toBe('Main kal Delhi jaunga mujhe ticket book karni hai');
  });

  test('v0_40 without a clean version English is stored as it is, with no original', () => {
    expect(recognizerTranscript('We met. It went well.', [], 'latin')).toEqual({ text: 'We met. It went well.', segments: [], original: null });
    expect(parseOriginalColumn({ text: 'we met', segments: null })).toBeNull();
  });

  test('v0_40 only the models that write no punctuation are marked', () => {
    expect(SPEECH_CANDIDATES.filter((c) => c.writesPunctuation === false).map((c) => c.id)).toEqual(['tc-sravaani-1.0-q8_0', 'tc-sravaani-1.5-q8_0']);
  });
});
