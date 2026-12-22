// v0.37.1 round 5 (the user's decision of 2026-12-12): English words spoken inside Hindi are
// written in English in the Latin view.
import { describe, expect, test } from 'bun:test';

import data from '../romanize/hi-loanwords.json';
import en from '../romanize/en-words.json';
import { learnRomanizations, normalizeDevanagari, romanizeHindi, shownTranscript } from './hindi-script';
import { acronymFor, latinPhraseAt, loanwordFor, nearCandidate, nearMatch, phoneticMatch, phraseAt } from './romanize-loanwords';
import gold from '../romanize/gold.json';
import fleurs from '../romanize/gold-fleurs-sample.json';
import loanGold from '../romanize/gold-loanwords.json';

/** The user's phone memo of 2026-12-12, reconstructed from what the phone showed. */
const MEMO =
  'तो ये एक टेस्ट मेमो है और टेस्टर एक्ट के लिए एंड आज मेरी एक क्लाइंट कॉल हुई एक लॉयर के साथ जो एक एप बिल्ड करवाना चाहती है किताबों के लिए एंड उसने हमको अपना पूरा सेटअप ही दे दिया सारी रिक्वायरमेंट्स डिटेल्स सब कुछ और जब हमने ये चैट जीपीटी में डाला तो एक रफ कोर्ट जो मुझे मिला वो था दो से पांच दिन';

const n = normalizeDevanagari;

describe('v0_37_1 round 5: English loanwords in the Latin view', () => {
  test('v0_37_1 the phone memo: English words come out in English, Hindi words stay Hindi', () => {
    // What the phone showed before round 5 (the loanword layer off is exactly that).
    expect(romanizeHindi(MEMO, new Map(), { loanwords: false })).toBe(
      'toh ye ek test memo hai aur testar ekt ke liye end aaj meri ek client call hui ek loyar ke saath jo ek ep bild karwana chahti hai kitabon ke liye end usne humko apna pura setaap hi de diya sari rikwayarments ditels sab kuchh aur jab humne ye chait jipiti mein dala toh ek raf kort jo mujhe mila wo tha do se paanch din',
    );
    expect(romanizeHindi(MEMO)).toBe(
      'toh ye ek test memo hai aur Tesseract ke liye and aaj meri ek client call hui ek lawyer ke saath jo ek app build karwana chahti hai kitabon ke liye and usne humko apna pura setup hi de diya sari requirements details sab kuchh aur jab humne ye ChatGPT mein dala toh ek rough court jo mujhe mila wo tha do se paanch din',
    );
  });

  test('v0_37_1 Hindi words that sound like English stay Hindi (the guard and the rules)', () => {
    expect(romanizeHindi('है कल पर पुल मत बस थे तो मे में')).toBe('hai kal par pul mat bas the toh me mein');
    expect(romanizeHindi('आप सारी लेकर बाज़ार शेर जंगल कुल फूल समान बनाने काफी')).toBe(
      'aap sari lekar bazar sher jangal kul phool saman banane kaphi',
    );
    // A Hindi plural ending is never English ("वर्षों" is not "versions").
    expect(loanwordFor(n('वर्षों'))).toBeNull();
    expect(loanwordFor(n('कामों'))).toBeNull();
  });

  test('v0_37_1 the phonetic match spells out English words the curated table does not know', () => {
    for (const [hi, english] of [
      ['रिक्वायरमेंट्स', 'requirements'],
      ['डिटेल्स', 'details'],
      ['लॉयर', 'lawyer'],
      ['बिल्ड', 'build'],
      ['सेटअप', 'setup'],
      ['पीरियड', 'period'],
      ['वर्कआउट', 'workout'],
      ['नोटिफिकेशन', 'notification'],
      ['यूनिवर्सिटी', 'university'],
    ] as const) {
      expect(loanwordFor(n(hi))).toBe(english);
      expect(data.words[hi as keyof typeof data.words]).toBeUndefined();
    }
  });

  test('v0_37_1 acronyms are read from English letter names, only when they are known acronyms', () => {
    expect(acronymFor(n('जीपीटी'))).toBe('GPT');
    expect(acronymFor(n('पीडीएफ'))).toBe('PDF');
    expect(acronymFor(n('एआई'))).toBe('AI');
    expect(acronymFor(n('आईडी'))).toBe('ID');
    // बीवी (wife) spells B-V, which is no acronym.
    expect(acronymFor(n('बीवी'))).toBeNull();
    expect(romanizeHindi('बीवी')).toBe('bivi');
  });

  test('v0_37_2 ChatGPT is recognized when the model mishears its letters, only after "chat"', () => {
    // Device run 2026-12-22: the phone's model wrote "चैट जीपीडी" and the memo said "chat jipidi".
    expect(romanizeHindi('अभी चैट जीपीडी खोलो')).toBe('abhi ChatGPT kholo');
    for (const heard of ['चाट जीपीटी', 'चेट जीपीटी', 'चैट जीबीटी', 'चैट जी पी डी', 'चैटजीपीडी', 'चेट GPT'])
      expect(romanizeHindi(heard)).toBe('ChatGPT');
    // On its own a misheard form is not GPT, and chaat without it stays the food.
    expect(romanizeHindi('जीपीडी')).toBe('jipidi');
    expect(romanizeHindi('चाट खाते हैं')).toBe('chaat khate hain');
    // A comma between them means two words, not one name.
    expect(romanizeHindi('चैट, जीपीडी')).toBe('chat, jipidi');
  });

  test('v0_37_1 a phrase joins words separated by spaces only', () => {
    expect(romanizeHindi('चैट जीपीटी में')).toBe('ChatGPT mein');
    expect(romanizeHindi('चैट  जीपीटी')).toBe('ChatGPT');
    expect(romanizeHindi('चैट\nजीपीटी')).toBe('chat\nGPT');
    expect(romanizeHindi('चैट, जीपीटी')).toBe('chat, GPT');
    expect(phraseAt([n('टेस्टर'), n('एक्ट')], 0)).toEqual({ length: 2, output: 'Tesseract' });
    expect(phraseAt([n('टेस्टर')], 0)).toBeNull();
  });

  test('v0_37_1 a learned spelling still wins after loanword recognition (order: learned, word list, loanword, rules)', () => {
    // A loanword the user corrected by hand is learned like any spelling and then applied.
    const learned = learnRomanizations('लॉयर से बात की', 'Loyer se baat ki');
    expect(learned).toEqual([{ word: n('लॉयर'), latin: 'loyer' }]);
    const overrides = new Map(learned.map((l) => [l.word, l.latin]));
    expect(romanizeHindi('लॉयर से बात की', overrides)).toBe('loyer se baat ki');
    expect(romanizeHindi('लॉयर से बात की')).toBe('lawyer se baat ki');
    // A learned spelling of one of a phrase's words keeps the phrase apart.
    const jipiti = new Map([[n('जीपीटी'), 'jipiti']]);
    expect(romanizeHindi('चैट जीपीटी में', jipiti)).toBe('chat jipiti mein');
    // The word list still comes before the loanword layer ("मीटिंग" is in hi-latin.json).
    expect(romanizeHindi('मीटिंग्स')).toBe('meetings');
  });

  test('v0_37_1 a phrase is one derived word from several original ones, so it teaches nothing', () => {
    expect(learnRomanizations('हमने चैट जीपीटी में डाला', 'Humne ChatGPT mein dala')).toEqual([]);
    expect(learnRomanizations('हमने चैट जीपीटी में डाला', 'Humne Chat GPT mein dala')).toEqual([]);
    // Without the phrase, 'book' → 'Facebook' and 'phone' → 'iPhone' would look like spelling
    // fixes of बुक and फोन, and every later बुक would read 'facebook'.
    expect(learnRomanizations('फेस बुक पर', 'Facebook par')).toEqual([]);
    expect(learnRomanizations('आई फोन लिया', 'iPhone liya')).toEqual([]);
  });

  test('v0_37_1 a memo’s lines still join to its text when a phrase sits inside one line', () => {
    const shown = shownTranscript(
      {
        text: 'लॉयर ने चैट जीपीटी से ऐप बिल्ड किया',
        segments: [
          { startMs: 0, endMs: 900, text: 'लॉयर ने चैट जीपीटी' },
          { startMs: 900, endMs: 2000, text: 'से ऐप बिल्ड किया' },
        ],
      },
      'latin',
    );
    expect(shown.text).toBe('Lawyer ne ChatGPT se app build kiya');
    expect(shown.segments?.map((s) => s.text).join(' ')).toBe(shown.text);
  });

  test('v0_37_1 the data files agree: every phoneme spelling has one skeleton, every trusted word a pronunciation', () => {
    const keys = data.keys as Record<string, string>;
    const skeleton = (symbols: string) => [...symbols].map((s) => keys[s] ?? '').join('');
    for (const [code, alts] of Object.entries(data.phonemes as unknown as Record<string, [string, number][]>)) {
      const first = skeleton(alts[0][0]);
      for (const [alt] of alts) expect([code, skeleton(alt)]).toEqual([code, first]);
    }
    const words = new Set(en.words.map((l) => l.split(' ')[0]));
    for (const w of data.trusted) expect(words.has(w)).toBe(true);
    const levels = Object.values(en.levels as Record<string, number>);
    expect(Math.max(...levels)).toBe(en.words.length);
    expect(en.words.length).toBeGreaterThanOrEqual(20000);
    expect(en.words.length).toBeLessThanOrEqual(50000);
  });
});

/** The user's Hinglish memo from the device run of 2026-12-16 (F3), as the recognizer wrote it. */
const ROUND13_MEMO = 'अभी चाट GPT खोलो मुझे कल क्लाइन कॉल का सेट अप करना है और लॉयर ने रिक्वार्मेंट्स भेजी हैं';

/** Real Hindi words the near match could reach (each has a near-sounding English word, found by
 *  running `nearCandidate` over `hi-frequent.json`), plus everyday Hindi. None may change. */
const HINDI_NEAR_MISSES = ['करें', 'करों', 'करेन', 'कर्ण', 'करुँ', 'इंसान', 'अर्जुन', 'सबसे', 'प्रेयसी', 'मार्को'];
const EVERYDAY_HINDI = ['चाट', 'सेट', 'अप', 'कल', 'बस', 'मैथ्स', 'कलंक', 'बिंदु', 'संतान', 'मकान', 'किसान', 'जवान', 'पठान'];

describe('v0_37_1 round 13: English words the recognizer spelled loosely', () => {
  test('v0_37_1 the device memo: client, setup, requirements and ChatGPT come out in English', () => {
    expect(romanizeHindi(ROUND13_MEMO)).toBe(
      'abhi ChatGPT kholo mujhe kal client call ka setup karna hai aur lawyer ne requirements bheji hain',
    );
    expect(nearMatch(n('क्लाइन'))).toBe('client');
    expect(nearMatch(n('रिक्वार्मेंट्स'))).toBe('requirements');
    // The stored original is never touched: only the derived Latin changes.
    const original = { text: ROUND13_MEMO, segments: null };
    expect(shownTranscript(original, 'devanagari').text).toBe(ROUND13_MEMO);
  });

  test('v0_37_1 real Hindi words never change, however close an English word sounds', () => {
    for (const w of [...HINDI_NEAR_MISSES, ...EVERYDAY_HINDI]) {
      expect(nearMatch(n(w))).toBeNull();
    }
    // The guard is what keeps these Hindi: without it the near match would rewrite them.
    expect(nearCandidate(n('इंसान'))).toBe('innocent');
    expect(nearCandidate(n('अर्जुन'))).toBe('urgent');
    expect(romanizeHindi('इंसान अर्जुन करें')).toBe('insan arjun karen');
    // A short word may not change its vowel: "maths" is not "myths".
    expect(nearCandidate(n('मैथ्स'))).toBeNull();
    // A tie is a guess: nothing changes.
    expect(romanizeHindi('चाट खाओ, सेट करो, अप जाओ')).toBe('chaat khao, set karo, ap jao');
  });

  test('v0_37_1 no word of the Hindi gold sets is changed by the near match', () => {
    const changed: string[] = [];
    let words = 0;
    for (const f of [gold, fleurs, loanGold] as { rows: (string | { hi: string })[] }[]) {
      for (const r of f.rows) {
        const text = typeof r === 'string' ? r : r.hi;
        for (const m of text.replace(/@/g, '').matchAll(/[\u0900-\u0963\u0971-\u097F]+/g)) {
          const w = n(m[0]);
          words++;
          if (acronymFor(w) === null && phoneticMatch(w) === null && nearMatch(w) !== null) changed.push(`${m[0]}=${nearMatch(w)}`);
        }
      }
    }
    expect(words).toBeGreaterThan(5000);
    expect(changed).toEqual([]);
  });

  test('v0_37_1 a Latin word joins the Devanagari word before it only when it is the whole next word', () => {
    expect(latinPhraseAt(n('चाट'), ' GPT kholo')).toEqual({ output: 'ChatGPT', consumed: 4 });
    expect(latinPhraseAt(n('चाट'), ' gpt')).toEqual({ output: 'ChatGPT', consumed: 4 });
    expect(latinPhraseAt(n('चाट'), ' GPTs')).toBeNull();
    expect(latinPhraseAt(n('चाट'), '  GPT')).toBeNull();
    expect(romanizeHindi('चाट GPT, फिर चाट  GPT और चाट GPT4')).toBe('ChatGPT, phir chaat  GPT aur chaat GPT4');
    // A learned spelling of the word wins, as with every phrase.
    expect(romanizeHindi('चाट GPT', new Map([[n('चाट'), 'chat']]))).toBe('chat GPT');
    // One derived word from two original ones: it teaches no spelling.
    expect(learnRomanizations('अभी चाट GPT खोलो', 'Abhi ChatGPT kholo')).toEqual([]);
    expect(learnRomanizations('अभी चाट GPT खोलो', 'Abhi ChatGPT kholo na')).toEqual([]);
  });

  test('v0_37_1 mixed-script phrases stop at Unicode word boundaries', () => {
    expect(romanizeHindi('चाट GPTजी खोलो')).toBe('chaat GPTji kholo');
    expect(romanizeHindi('चाट GPTé चाट GPT\u0301 चाट GPT३ चाट GPT𐐀')).toBe('chaat GPTé chaat GPT\u0301 chaat GPT3 chaat GPT𐐀');
    expect(romanizeHindi('चाट GPT,खोलो चाट GPT।')).toBe('ChatGPT,kholo ChatGPT.');
    expect(learnRomanizations('चाट GPT\u0301 बहुत', 'Chaat GPT\u0301 bahoot')).toEqual([{ word: 'बहुत', latin: 'bahoot' }]);
  });
});
