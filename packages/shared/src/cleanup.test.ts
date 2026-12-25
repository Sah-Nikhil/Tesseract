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

  // The desktop's tests hold the same rows (`ai::cleanup`), and `cleanup-parity.json` pins the two.
  const accurate = (text: string, segments: ReturnType<typeof lines> | null = null) =>
    cleanUpTranscript(text, segments, { accurate: true })!.words.filter(Boolean).join(' ');

  test('v0_40 a correction leaves none of its marks', () => {
    for (const [heard, kept] of [
      ["Meet me at 5 o'clock. No. 6 o'clock.", "Meet me at 6 o'clock."],
      ['I need 13 plates. No, no! 15 plates.', 'I need 15 plates.'],
      ['I paid 500 rupees. Sorry! 600 rupees.', 'I paid 600 rupees.'],
      ['See you Monday evening. No no. Tuesday evening.', 'See you Tuesday evening.'],
      ['मुझे तेरह plates चाहिए। नहीं नहीं। पंद्रह plates चाहिए।', 'मुझे पंद्रह plates चाहिए।'],
      ['Thirteen plates, no no, fifteen plates. Thanks.', 'Fifteen plates. Thanks.'],
      ['Okay. Thirteen plates. No. Fifteen plates.', 'Okay. Fifteen plates.'],
      ['He said "13 plates, no no, 15 plates."', 'He said "13 plates, no no, 15 plates."'],
    ]) {
      expect(accurate(heard)).toBe(kept);
    }
  });

  test('v0_40 a "no" that may be an answer corrects nothing', () => {
    for (const heard of [
      'Dial 1 for no, 2 for yes, and 3 for maybe.',
      'One is no, two is yes.',
      'Five means no, six means maybe.',
      '5 votes, no, 6 votes yes.',
      'We have 5 rows no 6 rows.',
      // Without a mark anywhere the engine is taken for one that writes none.
      'एक का मतलब नहीं दो का मतलब हाँ',
      'एक के लिए नहीं दो के लिए ठीक है',
      'मैं एक बजे आया नहीं दो बजे आया',
      'press one if no two if you are not sure',
      'five means no six means nothing',
      'five votes no six votes yes',
    ]) {
      expect(accurate(heard).replace(/[.।]$/, '')).toBe(heard.replace(/\.$/, ''));
    }
    expect(accurate('We need 5 plates, no, 6 plates.')).toBe('We need 6 plates.');
    expect(accurate('we need five plates no six plates')).toBe('we need six plates.');
    expect(accurate('कल सुबह दस बजे नहीं ग्यारह बजे मिलते हैं')).toBe('कल सुबह ग्यारह बजे मिलते हैं।');
  });

  test('v0_40 a correction takes its own number and no other', () => {
    for (const [heard, kept] of [
      ['On March 3, 5 people, no, 6 people came.', 'On March 3, 6 people came.'],
      ['In 2025, 5 people, sorry, 6 people came.', 'In 2025, 6 people came.'],
      ['कमरा नंबर तीन, पाँच लोग, नहीं, छह लोग थे।', 'कमरा नंबर तीन, छह लोग थे।'],
      ['Chapter 4, 10 pages, sorry, 12 pages.', 'Chapter 4, 12 pages.'],
      ['I bought 2 10 rupee notes, no, 20 rupee notes.', 'I bought 2 20 rupee notes.'],
      ['कुल दो सौ पचास लोग नहीं तीन सौ लोग', 'कुल तीन सौ लोग।'],
      ['दो हज़ार पाँच सौ रुपये नहीं तीन हज़ार रुपये', 'तीन हज़ार रुपये।'],
      ['send twenty five plates no thirty plates', 'send thirty plates.'],
      ['कल साढ़े पाँच बजे नहीं छह बजे', 'कल छह बजे।'],
    ]) {
      expect(accurate(heard)).toBe(kept);
    }
    // Whether that is one number or two can't be told.
    for (const heard of [
      'कमरा नंबर तीन पाँच लोग नहीं छह लोग थे',
      'it costs 5 point 5 dollars no 6 dollars',
      'two hundred and fifty plates no three hundred plates',
      'March 3, 5 people, no, 5 people.',
    ]) {
      expect(accurate(heard).replace(/[.।]$/, '')).toBe(heard.replace(/\.$/, ''));
    }
  });

  test('v0_40 a question and its answer are no correction', () => {
    for (const heard of [
      "Is the meeting at 5 o'clock? No, 6 o'clock.",
      'Do you need 5 plates? No, 6 plates.',
      'See you Monday evening? No no. Tuesday evening.',
      'क्या पाँच लोग आएंगे? नहीं नहीं, छह लोग आएंगे।',
      'He asked "5 plates?" No, 6 plates.',
    ]) {
      expect(accurate(heard)).toBe(heard);
    }
  });

  test('v0_40 a hesitation leaves its neighbours right', () => {
    for (const [heard, kept] of [
      ['We need the, uh, store. Um. Then we left.', 'We need the store. Then we left.'],
      ['I went to, um. The shop was closed.', 'I went to the shop was closed.'],
      ['So — um — I left early, um', 'So — I left early.'],
      ['Uh, eBay sales are up. He said "um" twice.', 'eBay sales are up. He said "um" twice.'],
    ]) {
      expect(accurate(heard)).toBe(kept);
    }
  });

  // Made-up memos: a word that goes is a hesitation or part of a correction, and a mark that is not the
  // engine's own on that word comes from a hesitation that went, a pause or the memo's end.
  test('v0_40 no word is lost and no mark comes out of nowhere', () => {
    const WORDS = 'we need five six plates the shop I went to it was good no sorry um Uh for मैं कल घर जाऊंगा नहीं पाँच छह बजे उम्म है and 12 Rahul "so then" —'.split(' ');
    const TAILS = ['', '', '', '', ',', '.', '?', '…', '।', '!'];
    const HESITATIONS = ['um', 'uh', 'उम्म'];
    const letters = (w: string) => w.toLowerCase().replace(/[^\p{L}\p{M}\p{N}]/gu, '');
    const tail = (w: string) => /[.?!।॥…,;:]+$/.exec(w)?.[0] ?? '';
    let seed = 7;
    const next = (n: number) => {
      seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff;
      return (seed >> 16) % n;
    };
    let hesitations = 0;
    let corrected = 0;
    for (let round = 0; round < 10_000; round++) {
      const said: string[] = [];
      while (said.length < 4 + (round % 12)) said.push(WORDS[next(WORDS.length)]);
      // Every third memo holds a correction: "five plates no six plates".
      if (round % 3 === 0) said.push('five', 'plates', ...['sorry', 'no'].slice(next(2), 2).slice(0, 1), 'six', 'plates');
      const heard = round % 2 ? said : said.map((w) => w + TAILS[next(TAILS.length)]);
      const segments: { startMs: number; endMs: number; text: string }[] = [];
      for (let at = 0; at < heard.length; ) {
        const end = Math.min(heard.length, at + 1 + next(6));
        segments.push({ startMs: at * 1000, endMs: end * 1000 - (next(2) ? 900 : 0), text: heard.slice(at, end).join(' ') });
        at = end;
      }
      const words = cleanUpTranscript(heard.join(' '), segments, { accurate: true })?.words;
      if (!words) continue;
      const context = `${heard.join(' ')} -> ${words.filter(Boolean).join(' ')}`;
      expect(words.length).toBe(heard.length);
      const pauses = new Set<number>();
      let count = 0;
      segments.forEach((s, i) => {
        count += s.text.split(' ').length;
        if (segments[i + 1] && segments[i + 1].startMs - s.endMs >= 700) pauses.add(count);
      });
      const kept = words.flatMap((w, i) => (w ? [i] : []));
      kept.forEach((i, n) => {
        expect(letters(words[i])).toBe(letters(heard[i]));
        const mark = tail(words[i]);
        if (mark === tail(heard[i]) || mark === '') return;
        const until = kept[n + 1] ?? words.length;
        const between = heard.slice(i + 1, until);
        const passedOn = between.some((w) => HESITATIONS.includes(letters(w)) && tail(w) === mark);
        const atPause = [...pauses].some((p) => p > i && p <= until);
        if (!(passedOn || until === words.length || (mark !== ',' && atPause))) throw new Error(`"${mark}" on ${words[i]}: ${context}`);
      });
      // What went: a hesitation, the dash beside one, or a run that ends in "sorry" or "no".
      for (let i = 0; i < words.length; i++) {
        if (words[i]) continue;
        let end = i;
        while (end < words.length && !words[end]) end++;
        const run = heard.slice(i, end).map(letters);
        const rest = run.filter((w) => w && !HESITATIONS.includes(w));
        if (rest.length === 0) hesitations++;
        else {
          corrected++;
          if (!['sorry', 'no', 'नहीं'].includes(rest[rest.length - 1])) throw new Error(`lost ${run.join(' ')}: ${context}`);
        }
        i = end;
      }
    }
    // The memos have to reach the removals.
    expect(hesitations).toBeGreaterThan(3000);
    expect(corrected).toBeGreaterThan(1000);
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
