import { describe, expect, test } from 'bun:test';

import {
  capitalizeFirstLetter,
  DEFAULT_HINDI_SCRIPT,
  learnRomanizations,
  normalizeDevanagari,
  offerOriginal,
  originalRepresents,
  transcriptViewOffer,
  userMemoWords,
  followsHindiScript,
  hasDevanagari,
  originalColumn,
  parseHindiScript,
  parseOriginalColumn,
  romanizeHindi,
  scriptFrozenByEdit,
  shownTranscript,
  timeOriginalByLines,
  recognizerTranscript,
  joinSplitPhrases,
} from './hindi-script';
import { transcriptLines } from './transcript';

describe('v0_37_1 the Hindi script setting', () => {
  test('v0_37_1 Latin by default; only "devanagari" picks Devanagari', () => {
    expect(DEFAULT_HINDI_SCRIPT).toBe('latin');
    expect(parseHindiScript('devanagari')).toBe('devanagari');
    expect(parseHindiScript('latin')).toBe('latin');
    expect(parseHindiScript('Devanagari')).toBe('latin');
    expect(parseHindiScript(undefined)).toBe('latin');
  });
});

describe('v0_37_1 the romanizer', () => {
  test('v0_37_1 natural Hinglish, not letter by letter: the inherent a is dropped where speech drops it', () => {
    expect(romanizeHindi('तुम क्या कर रहे हो')).toBe('tum kya kar rahe ho');
    expect(romanizeHindi('मतलब')).toBe('matlab');
    expect(romanizeHindi('अच्छा')).toBe('accha');
    expect(romanizeHindi('समझना करते लड़की')).toBe('samajhna karte ladki');
    expect(romanizeHindi('समझ बहुत सुबह')).toBe('samajh bahut subah');
  });

  test('v0_37_1 long vowels are doubled only in one-syllable words, where the length tells words apart', () => {
    expect(romanizeHindi('काम कम बात')).toBe('kaam kam baat');
    expect(romanizeHindi('ठीक नींद दूध')).toBe('theek neend doodh');
    expect(romanizeHindi('हमारा ज़रूरी')).toBe('hamara zaruri');
    expect(romanizeHindi('आज आदमी')).toBe('aaj aadmi');
  });

  test('v0_37_1 common words come from the word list, English loanwords in their English spelling', () => {
    expect(romanizeHindi('मैं नहीं हूँ')).toBe('main nahi hoon');
    expect(romanizeHindi('में है हैं')).toBe('mein hai hain');
    expect(romanizeHindi('कल मीटिंग है')).toBe('kal meeting hai');
    expect(romanizeHindi('मीटिंग्स')).toBe('meetings');
  });

  test('v0_37_1 English words, digits and punctuation pass through; dandas become full stops', () => {
    expect(romanizeHindi('Water the fern.')).toBe('Water the fern.');
    expect(romanizeHindi('मेरी train का PNR status check करो')).toBe('meri train ka PNR status check karo');
    expect(romanizeHindi('मैं ठीक हूँ। तुम?')).toBe('main theek hoon. tum?');
    expect(romanizeHindi('कल ३ बजे')).toBe('kal 3 baje');
    expect(romanizeHindi('पहली\nदूसरी')).toBe('pahli\ndusri');
  });

  test('v0_37_1 precomposed and decomposed nukta letters romanize alike', () => {
    expect(romanizeHindi('ज़्यादा')).toBe('zyada');
    expect(romanizeHindi('ज़्यादा')).toBe('zyada');
  });

  test('v0_37_1 व is w in everyday words and v where Hindi says v', () => {
    expect(romanizeHindi('वाला सवाल वो')).toBe('wala sawal wo');
    expect(romanizeHindi('विकास व्यवहार पूर्व')).toBe('vikas vyavhar purva');
    expect(romanizeHindi('स्वागत द्वारा')).toBe('swagat dwara');
  });

  test('v0_37_1 a joiner outside Hindi text is kept: emoji and Persian next to Hindi (fix round 1, S8)', () => {
    expect(romanizeHindi('\u0915\u0932 \u{1F469}\u200D\u{1F4BB}')).toBe('kal \u{1F469}\u200D\u{1F4BB}');
    expect(romanizeHindi('\u0915\u0932 \u0645\u06CC\u200C\u062E\u0648\u0627\u0647\u0645')).toBe(
      'kal \u0645\u06CC\u200C\u062E\u0648\u0627\u0647\u0645',
    );
    // Inside a Hindi word it is still dropped, as before.
    expect(romanizeHindi('\u0915\u094D\u200C\u0937')).toBe('ksh');
    // Fix round 2 (NEW-3): so is one ending a Hindi word, before a space, an emoji or nothing.
    expect(romanizeHindi('\u0915\u094D\u200D')).toBe('k');
    expect(romanizeHindi('\u0915\u094D\u200D \u{1F44D}')).toBe('k \u{1F44D}');
    expect(romanizeHindi('\u0915\u0932\u200C')).toBe('kal');
  });

  test('v0_37_1 Om romanizes on its own and inside a word (fix round 1, S9)', () => {
    expect(romanizeHindi('\u0950')).toBe('om');
    expect(romanizeHindi('\u0950\u0915\u093E\u0930')).toBe('omkar');
  });

  test('v0_37_1 word-local: romanizing lines one by one gives the romanized whole', () => {
    const a = 'मुझे लगता है ये प्रोजेक्ट';
    const b = 'लेट हो जाएगा';
    expect(`${romanizeHindi(a)} ${romanizeHindi(b)}`).toBe(romanizeHindi(`${a} ${b}`));
  });
});

describe('v0_37_1 round 3: capitals, personal spellings, learning, the original offered', () => {
  test('v0_37_1 only the first letter of a memo’s Latin text is a capital', () => {
    expect(capitalizeFirstLetter('kal milte hain. phir baat karenge')).toBe('Kal milte hain. phir baat karenge');
    expect(capitalizeFirstLetter('11:35 baje')).toBe('11:35 Baje');
    expect(capitalizeFirstLetter('मुझे')).toBe('मुझे');
    const s = shownTranscript({ text: '११ बजे मिलते हैं', segments: [{ startMs: 0, endMs: 1, text: '११' }, { startMs: 1, endMs: 2, text: 'बजे मिलते हैं' }] }, 'latin');
    expect(s.text).toBe('11 Baje milte hain');
    expect(s.segments?.map((x) => x.text)).toEqual(['11', 'Baje milte hain']);
    expect(shownTranscript({ text: 'मुझे', segments: null }, 'devanagari').text).toBe('मुझे');
  });

  test('v0_37_1 a personal spelling wins over the word list and the rules', () => {
    // Round 5: टेलीविजन is now read as "television" by the loanword layer, so the example is a
    // word the romanizer still spells phonetically.
    const overrides = new Map([[normalizeDevanagari('कूपन'), 'coupon']]);
    expect(romanizeHindi('कूपन देखो')).toBe('kupan dekho');
    expect(romanizeHindi('कूपन देखो', overrides)).toBe('coupon dekho');
    expect(originalRepresents({ text: 'कूपन देखो', segments: null }, 'Coupon dekho', overrides)).toBe(true);
    expect(originalRepresents({ text: 'कूपन देखो', segments: null }, 'kupan dekho', overrides)).toBe(true);
  });

  test('v0_37_1 a hand edit teaches only one-for-one spelling fixes of Hindi words', () => {
    // Round 5: the examples are words the romanizer still gets wrong (टेलीविजन and पुलिस, the
    // round 3 examples, are now read as English); the rule is unchanged.
    const original = 'कल कूपन पर सफेद की खबर थी';
    // kupan → coupon and saphed → safed are spelling fixes.
    expect(learnRomanizations(original, 'Kal coupon par safed ki khabar thi')).toEqual([
      { word: normalizeDevanagari('सफेद'), latin: 'safed' },
      { word: normalizeDevanagari('कूपन'), latin: 'coupon' },
    ]);
    // A word added or removed teaches nothing; a different word (kal → parso) is not a fix.
    expect(learnRomanizations(original, 'Kal raat coupon par safed ki khabar thi').map((l) => l.latin).sort()).toEqual(['coupon', 'safed']);
    expect(learnRomanizations(original, 'Parso kupan par saphed ki khabar thi')).toEqual([]);
    expect(learnRomanizations(original, 'Kal par saphed ki khabar thi')).toEqual([]);
    // The opening capital is not learned; a capitalised first word is stored in lower case.
    expect(learnRomanizations('कूपन देखो', 'Coupon dekho')).toEqual([{ word: normalizeDevanagari('कूपन'), latin: 'coupon' }]);
    // English already in Latin is never learned from.
    expect(learnRomanizations('मेरा laptop', 'Mera labtop')).toEqual([]);
  });

  test('v0_37_1 round 4: an edited memo offers its original and the way back; Latin always shows the edit', () => {
    const col = originalColumn('मुझे नहीं पता', null);
    expect(transcriptViewOffer('devanagari', col, 'user', null, 'mujhe nahi pata!')).toBe('show-original');
    expect(transcriptViewOffer('devanagari', col, 'user', 'original', 'मुझे नहीं पता')).toBe('back-to-edit');
    expect(transcriptViewOffer('latin', col, 'user', 'original', 'mujhe nahi pata!')).toBe('frozen');
    expect(transcriptViewOffer('devanagari', col, 'user', null, 'मुझे पता है')).toBe('frozen');
    expect(transcriptViewOffer('devanagari', col, null, null, 'mujhe')).toBeNull();
    const original = { text: 'मुझे नहीं पता', segments: null };
    expect(userMemoWords(original, 'mujhe nahi pata!', 'original', 'devanagari')).toBe('मुझे नहीं पता');
    expect(userMemoWords(original, 'mujhe nahi pata!', 'original', 'latin')).toBe('mujhe nahi pata!');
    expect(userMemoWords(original, 'mujhe nahi pata!', null, 'devanagari')).toBe('mujhe nahi pata!');
  });

  test('v0_37_1 the original is offered only for a Latin hand edit while Devanagari is chosen', () => {
    const col = originalColumn('मुझे नहीं पता', null);
    expect(offerOriginal('devanagari', col, 'user', 'mujhe nahi pata!')).toBe(true);
    expect(offerOriginal('latin', col, 'user', 'mujhe nahi pata!')).toBe(false);
    expect(offerOriginal('devanagari', col, null, 'mujhe nahi pata')).toBe(false);
    expect(offerOriginal('devanagari', col, 'user', 'मुझे नहीं पता!')).toBe(false);
    expect(offerOriginal('devanagari', null, 'user', 'mujhe nahi pata!')).toBe(false);
  });
});

describe('v0_37_1 a memo keeps what the recognizer wrote', () => {
  const segments = [
    { startMs: 0, endMs: 900, text: 'मुझे नहीं पता' },
    { startMs: 900, endMs: 2000, text: 'कल मिलते हैं' },
  ];

  test('v0_37_1 an original only for Devanagari text, read back exactly', () => {
    expect(hasDevanagari('Water the fern.')).toBe(false);
    expect(originalColumn('Water the fern.', [])).toBeNull();
    const col = originalColumn('मुझे नहीं पता कल मिलते हैं', segments);
    expect(col).not.toBeNull();
    expect(parseOriginalColumn(col)).toEqual({ text: 'मुझे नहीं पता कल मिलते हैं', segments });
    expect(parseOriginalColumn(originalColumn('कुछ नहीं', null))).toEqual({ text: 'कुछ नहीं', segments: null });
    expect(parseOriginalColumn('{nope')).toBeNull();
    expect(parseOriginalColumn(JSON.stringify({ text: 'English only', segments: null }))).toBeNull();
  });

  test('v0_37_1 the shown transcript follows the script, and its lines still match its words', () => {
    const original = { text: 'मुझे नहीं पता कल मिलते हैं', segments };
    const latin = shownTranscript(original, 'latin');
    // Round 3: the memo's first letter is a capital, on the text and on its first line.
    expect(latin.text).toBe('Mujhe nahi pata kal milte hain');
    expect(latin.segments?.map((s) => s.text)).toEqual(['Mujhe nahi pata', 'kal milte hain']);
    expect(transcriptLines([latin.text], latin.segments)).not.toBeNull();
    const deva = shownTranscript(original, 'devanagari');
    expect(deva).toEqual({ text: original.text, segments });
  });

  test('v0_37_1 a hand edit freezes the transcript; the screen says why', () => {
    const col = originalColumn('मुझे नहीं पता', null);
    expect(followsHindiScript(col, null)).toBe(true);
    expect(followsHindiScript(col, 'mobile_draft')).toBe(true);
    expect(followsHindiScript(col, 'user')).toBe(false);
    expect(followsHindiScript(null, 'desktop')).toBe(false);
    expect(scriptFrozenByEdit(col, 'user')).toBe(true);
    expect(scriptFrozenByEdit(null, 'user')).toBe(false);
    expect(scriptFrozenByEdit(col, 'desktop')).toBe(false);
  });
});

describe('v0_37_1 round 9: lines spread over an untimed original', () => {
  test('v0_37_1 in order, in proportion, as the desktop does', () => {
    const seg = (startMs: number, endMs: number, text: string) => ({ startMs, endMs, text });
    const o = { text: 'चैट जीपीटी खोलो अभी', segments: null };
    // "ChatGPT kholo abhi": one word fewer on the lines than in the original (the desktop's
    // `v0_37_1_round9_lines_spread_over_an_untimed_original_in_order` gives the same).
    const timed = timeOriginalByLines(o, [seg(0, 500, 'ChatGPT kholo'), seg(500, 900, 'abhi')]);
    expect(timed?.segments).toEqual([seg(0, 500, 'चैट जीपीटी खोलो'), seg(500, 900, 'अभी')]);
    expect(timeOriginalByLines(timed!, [seg(0, 9, 'x')])).toBeNull();
  });

  // Round 10 (tmp/review-v0.37.1-round9.md, finding 3): a proportional split cut the loanword
  // phrase `चैट जीपीटी` ("ChatGPT") in two, so the Latin lines read "Abhi chat" / "GPT kholo"
  // under the words "Abhi ChatGPT kholo", and the player dropped every time.
  test('v0_37_1 round 10: a loanword phrase is never cut in two; the Latin lines join to the words', () => {
    const seg = (startMs: number, endMs: number, text: string) => ({ startMs, endMs, text });
    const o = { text: 'अभी चैट जीपीटी खोलो', segments: null };
    expect(shownTranscript(o, 'latin').text).toBe('Abhi ChatGPT kholo');
    const timed = timeOriginalByLines(o, [seg(0, 500, 'Abhi'), seg(500, 1000, 'ChatGPT kholo')]);
    expect(timed?.segments).toEqual([seg(0, 500, 'अभी'), seg(500, 1000, 'चैट जीपीटी खोलो')]);
    const shown = shownTranscript(timed!, 'latin');
    expect(transcriptLines([shown.text], shown.segments)?.map((s) => s.text)).toEqual(['Abhi', 'ChatGPT kholo']);
    // The same lines in Devanagari (a peer showing that script) match the same way.
    expect(timeOriginalByLines(o, [seg(0, 500, 'अभी'), seg(500, 1000, 'चैट जीपीटी खोलो')])?.segments).toEqual(timed?.segments);
    // A peer whose lines themselves split the phrase (its older, pre-loanword spelling): the two
    // lines become one, spanning both times, so playback still has times that match the words.
    const joined = timeOriginalByLines(o, [seg(0, 500, 'Abhi chait'), seg(500, 1000, 'jipiti kholo')]);
    expect(joined?.segments).toEqual([seg(0, 1000, 'अभी चैट जीपीटी खोलो')]);
    const again = shownTranscript(joined!, 'latin');
    expect(transcriptLines([again.text], again.segments)?.map((s) => s.text)).toEqual(['Abhi ChatGPT kholo']);
    // Lines that are no shown form of these words time nothing.
    expect(timeOriginalByLines(o, [seg(0, 500, 'Water the'), seg(500, 1000, 'fern')])).toBeNull();
  });
});

// v0.37.1 round 11 (review of round 10, finding 7): lines whose boundary falls inside a phrase
// spelled as one (`चैट जीपीटी` → "ChatGPT") are joined wherever an original's lines are shown —
// the recognizer's own lines on the phone and the desktop's timing pass alike — so the shown
// lines always join to the shown words and the player keeps them.
describe('v0_37_1 round 11: shown lines never split a loanword phrase', () => {
  const ORIGINAL = 'अभी चैट जीपीटी खोलो';
  const split = [
    { startMs: 0, endMs: 500, text: 'अभी चैट' },
    { startMs: 500, endMs: 1000, text: 'जीपीटी खोलो' },
  ];
  test('v0_37_1 an original timed inside the phrase shows one line over both times, in both scripts', () => {
    const latin = shownTranscript({ text: ORIGINAL, segments: split, spellings: null }, 'latin');
    expect(latin.text).toBe('Abhi ChatGPT kholo');
    expect(latin.segments).toEqual([{ startMs: 0, endMs: 1000, text: 'Abhi ChatGPT kholo' }]);
    expect(transcriptLines([latin.text], latin.segments)).not.toBeNull();
    const deva = shownTranscript({ text: ORIGINAL, segments: split, spellings: null }, 'devanagari');
    expect(deva.segments).toEqual([{ startMs: 0, endMs: 1000, text: ORIGINAL }]);
  });
  test('v0_37_1 the recognizer lines a phone stores keep playback', () => {
    const shown = recognizerTranscript(ORIGINAL, split, 'latin');
    expect(transcriptLines([shown.text], shown.segments)).not.toBeNull();
  });
  test('v0_37_1 lines that split nothing are left alone', () => {
    const lines = [
      { startMs: 0, endMs: 500, text: 'अभी' },
      { startMs: 500, endMs: 1000, text: 'चैट जीपीटी खोलो' },
    ];
    expect(shownTranscript({ text: ORIGINAL, segments: lines, spellings: null }, 'latin').segments?.map((s) => s.text)).toEqual([
      'Abhi',
      'ChatGPT kholo',
    ]);
  });
});

// v0.37.1 round 12 (review of round 11, finding 7): a phrase spelled as one can be cut by two
// boundaries (`अभी चैट` / `जी पी` / `टी खोलो`). Comparing only neighbouring lines kept a boundary
// inside it, the Latin lines did not join to "Abhi ChatGPT kholo", and the player dropped every
// time. Every line the phrase crosses becomes one, in both joiners.
describe('v0_37_1 round 12: a phrase over three lines becomes one line', () => {
  const ORIGINAL = 'अभी चैट जी पी टी खोलो';
  const seg = (startMs: number, endMs: number, text: string) => ({ startMs, endMs, text });
  const three = [seg(0, 300, 'अभी चैट'), seg(300, 600, 'जी पी'), seg(600, 1000, 'टी खोलो'), seg(1000, 1500, 'अभी')];

  test('v0_37_1 shown lines join to the words, with one line over the phrase', () => {
    const latin = shownTranscript({ text: `${ORIGINAL} अभी`, segments: three, spellings: null }, 'latin');
    expect(latin.text).toBe('Abhi ChatGPT kholo abhi');
    expect(latin.segments).toEqual([seg(0, 1000, 'Abhi ChatGPT kholo'), seg(1000, 1500, 'abhi')]);
    expect(transcriptLines([latin.text], latin.segments)).not.toBeNull();
    const deva = shownTranscript({ text: `${ORIGINAL} अभी`, segments: three, spellings: null }, 'devanagari');
    expect(deva.segments).toEqual([seg(0, 1000, ORIGINAL), seg(1000, 1500, 'अभी')]);
  });

  test('v0_37_1 a peer whose lines cut the phrase twice still times the original', () => {
    const o = { text: ORIGINAL, segments: null };
    const timed = timeOriginalByLines(o, [seg(0, 300, 'Abhi chait'), seg(300, 600, 'ji pi'), seg(600, 1000, 'ti kholo')]);
    expect(timed?.segments).toEqual([seg(0, 1000, ORIGINAL)]);
  });

  test('v0_37_1 lines on either side of a phrase are left alone', () => {
    const lines = [seg(0, 300, 'अभी'), seg(300, 600, 'चैट जी पी टी'), seg(600, 1000, 'खोलो')];
    expect(joinSplitPhrases(lines).map((s) => s.text)).toEqual(['अभी', 'चैट जी पी टी', 'खोलो']);
  });
});
