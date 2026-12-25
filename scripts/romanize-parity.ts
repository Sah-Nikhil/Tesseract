// v0.37.1 — writes packages/shared/romanize/romanize-parity.json: what the TypeScript romanizer
// (packages/shared/src/hindi-script.ts) writes for every gold-set sentence and a list of edge
// cases. The desktop's Rust copy (`ai::romanize`) must write exactly the same; its test reads
// this file. `bun run romanize:parity` after any change to the rules; `--check` fails when the
// file is stale (the TypeScript test runs it).
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import gold from '../packages/shared/romanize/gold.json';
import loanGold from '../packages/shared/romanize/gold-loanwords.json';
import learnCaseFile from '../packages/shared/romanize/learn-cases.json';
import cleanupCases from '../packages/shared/romanize/cleanup-cases.json';
import { cleanUpTranscript, grammarKey, stopImpossible } from '../packages/shared/src/cleanup';
import {
  capitalizeFirstLetter,
  classifyCorrection,
  correctionCandidates,
  learnRomanizations,
  spellingSuggestions,
  normalizeDevanagari,
  originalRepresents,
  romanizeHindi,
  shownTranscript,
} from '../packages/shared/src/hindi-script';

export const PARITY_PATH = join(import.meta.dir, '..', 'packages', 'shared', 'romanize', 'romanize-parity.json');
/** Round 3: the memo-level rules both copies must share — the shown transcript (capital,
 *  overrides, lines), learning from a hand edit, and `represents`. */
export const MEMO_PARITY_PATH = join(import.meta.dir, '..', 'packages', 'shared', 'romanize', 'romanize-memo-parity.json');

/** v0.40: the memo clean-up's rules (`cleanup.ts`, `ai::cleanup`). */
export const CLEANUP_PARITY_PATH = join(import.meta.dir, '..', 'packages', 'shared', 'romanize', 'cleanup-parity.json');

/** Inputs beyond the gold set: the shapes a transcript can take. */
export const EDGE_CASES: string[] = [
  '',
  'Water the fern.',
  'मैं ठीक हूँ। तुम कैसे हो?',
  'कल ३ बजे मिलते हैं॥',
  // Fix round 1 (N1): written as escapes, so the two spellings really differ in the file.
  '\u095B\u094D\u092F\u093E\u0926\u093E \u095B\u0930\u0942\u0930\u0940', // precomposed nukta letters
  '\u091C\u093C\u094D\u092F\u093E\u0926\u093E \u091C\u093C\u0930\u0942\u0930\u0940', // decomposed: base + nukta
  '\u0915\u0921\u093C\u0940 \u095C\u0940 \u095E\u094B\u0928', // more precomposed letters
  '\u0915\u094D\u200C\u0937 \u0915\u094D\u200D\u0937', // ZWNJ and ZWJ inside a word
  '\u0915\u0932 \u{1F469}\u200D\u{1F4BB}', // a joiner in an emoji next to Hindi stays (S8)
  '\u0915\u0932 \u0645\u06CC\u200C\u062E\u0648\u0627\u0647\u0645', // a Persian ZWNJ next to Hindi stays (S8)
  '\u0950 \u0950\u0915\u093E\u0930', // Om alone and inside a word (S9)
  '\u0915\u094D\u200D \u0915\u094D\u200D \u{1F44D} \u0915\u0932\u200C', // a joiner ending a Hindi word goes with it (round 2, NEW-3)
  'हैंं',
  'क्ष‍त्रिय', // a zero-width joiner inside a word
  'पहली पंक्ति\nदूसरी पंक्ति',
  'मीटिंग्स और रिपोर्ट्स',
  'स्वागत द्वारा व्यवहार पूर्व विकास वाला',
  'अच्छा बच्चा हफ्ता सफेद',
  'ि ं',
  'call पे बात करते हैं, okay?',
  'दुःख अंततः',
  'नमस्ते, आप कैसे हैं? 🙂',
  // Round 5: English loanwords, phrases, acronyms and the Hindi guard.
  'हमने चैट जीपीटी में डाला, फिर चैट\nजीपीटी और चैट, जीपीटी',
  'व्हाट्स  ऐप पर टेस्टर एक्ट का पीडीएफ और एआई वाला सीईओ',
  'लॉयर बिल्ड सेटअप रिक्वायरमेंट्स डिटेल्स एप्स क्लाइंट्स',
  'बस कल पर पुल मत आप सारी लेकर कामों वर्षों',
  'चैट',
  'जीपीटी',
  // v0.40: numbers in digits, and the words that must stay words.
  'बारह तेरह को, बाईस उन्तीस उन्नीस एकतीस और दो मार्च',
  'एक से सात तारीख, दो या तीन बजे, दो से पांच दिन, एक बात',
  'दो हज़ार छब्बीस में उन्नीस सौ सैंतालीस के पाँच सौ बीस',
  'पाँच लाख, एक करोड़ बीस लाख, बारह लाख पचास हज़ार, दो सौ करोड़, एक लाख एक सौ एक',
  'पाँच हज़ार दस हज़ार, पच्चीस हज़ार पाँच सौ, दो हज़ार दो सौ, एक सौ बीस हज़ार',
  'मुझे पाँच सौ दो, पाँच सौ दो रुपये दो, पाँच हज़ार दो',
  'साढ़े पाँच बजे, पौने एक बजे, सवा दस बजे, ढाई बजे, ढाई घंटे, साढ़े पाँच हज़ार, डेढ़ सौ',
  'नौ आठ सात छह पाँच चार तीन दो एक शून्य, एक दो तीन',
  'सौ प्रतिशत, सौ लोग, हज़ार लोग, शून्य, दस।',
  'एक january को, पाँच % बढ़ा, पाँच  %, दो\nबजे, दो  बजे, पाँच',
  'ग्यारह पैंतालीस बजे, दस ग्यारह बजे, दो हज़ार दो में, ग्यारह वीं सदी, दो वीं, अठारह सौ उन्नासी',
  'कोलकाता से मैसूर गया, सूरत अच्छी है',
  // v0.40 review: a hundred left over by a fraction or a vague count, and ranges, stay words.
  'साढ़े तीन सौ रुपये, सवा दो सौ रुपये, पौने दो सौ प्रतिशत, कई सौ रुपये, कुछ सौ रुपये, सौ रुपये',
  'तीन सौ चार सौ रुपये, पाँच सौ छह सौ लोग, एक हज़ार पाँच सौ छह सौ रुपये, पाँच सौ एक हज़ार रुपये, पाँच सौ बीस करोड़',
  'दो चार सौ रुपये, पाँच सात हज़ार, पाँच दस हज़ार, सबको दो दो हज़ार, पाँच पाँच सौ रुपये दो, दो तीन चार सौ',
  'पाँच छह हज़ार रुपये, सात आठ सौ रुपये, दस बारह हज़ार, पाँच हज़ार छह सौ, तीन पाँच हज़ार',
  // Round 13: the near match and a Latin word that finishes a name (the device memo of 2026-12-16).
  'अभी चाट GPT खोलो मुझे कल क्लाइन कॉल का सेट अप करना है और लॉयर ने रिक्वार्मेंट्स भेजी हैं',
  'चाट GPT, फिर चाट  GPT और चाट GPT4 इंसान अर्जुन करें',
  'चाट GPTजी खोलो, चाट GPTé चाट GPT\u0301 चाट GPT३ चाट GPT𐐀',
  'चाट GPT,खोलो चाट GPT।',
  // v0.37.2: ChatGPT with its letters misheard (device run 2026-12-22).
  'अभी चैट जीपीडी खोलो, चाट जीपीटी, चेट GPT और चैट जी पी डी, फिर जीपीडी और चाट खाते हैं',
];

/** Round 5: the loanword gold set's sentences, tags removed. */
export function loanGoldInputs(): string[] {
  return (loanGold as { rows: { hi: string }[] }).rows.map((r) => r.hi.replace(/@/g, ''));
}

/** v0.37.1 fix round 2 (NEW-4): the sha256 of the gold set's outputs (`goldOutputsHash`) at each
 *  `ROMANIZER_REVISION`. A change to what the romanizer writes fails the gold-set test until the
 *  revision is bumped and its hash added here, so phones re-derive in the new spelling. */
export const ROMANIZER_GOLD_HASH: Record<number, string> = {
  1: 'f72bbfeb1a4f996589e104a474f15915d8594d8cc26dbbcd7a9cc6d2fb76aebe',
  // 2 (round 3): the word-level output is unchanged; the memo capital and overrides are not in
  // this hash (they are in romanize-memo-parity.json).
  2: 'f72bbfeb1a4f996589e104a474f15915d8594d8cc26dbbcd7a9cc6d2fb76aebe',
  // 3 (round 5): English loanwords. From this revision the hash also covers the loanword gold
  // set (1 and 2 were taken over gold.json alone) and, since round 6 (review N-6; revision 3 had
  // not shipped), the memo-level shown text of romanize-memo-parity.json.
  3: 'b02b6dea1feff0cdc948455c6859d28f0bc1d2aa4f96fcb2cba38908ccc68560',
  // 4 (round 7): pinned spellings and the Hindi common-word guard.
  4: 'b822664d19a8f38c0797c0e0153d5ee19118641dd2814b9ce4179a056bd96a21',
  // 5 (round 11): lines that cut a phrase spelled as one are joined (`joinSplitPhrases`); the
  // shown text is unchanged, the memo parity's lines are not. Round 12 (revision 5 had not
  // shipped): a phrase over three or more lines too, and its memo parity case.
  5: 'dcca4f5c8dd062935e960e631f7bbc824b9c956a22ed41e39a3113e365a1b965',
  // 6 (round 13): the near match and Latin phrases. No gold-set sentence changes (the near match
  // touches no word of the Hindi gold sets, which a test checks); what changes is pinned by the
  // round 13 edge cases in romanize-parity.json. Bumped all the same, so phones re-derive.
  6: 'dcca4f5c8dd062935e960e631f7bbc824b9c956a22ed41e39a3113e365a1b965',
  // 7 (round 13 review): mixed-script phrase boundaries change only the edge cases.
  7: 'dcca4f5c8dd062935e960e631f7bbc824b9c956a22ed41e39a3113e365a1b965',
  // 8 (v0.37.2): misheard forms of ChatGPT; pinned by an edge case, no gold-set sentence changes.
  8: 'dcca4f5c8dd062935e960e631f7bbc824b9c956a22ed41e39a3113e365a1b965',
  // 9 (v0.40): numbers in digits, places and months in their English spelling.
  // The memo shown for an English original with a clean version is in this hash too (v0.40 had not shipped).
  9: 'cac370038b114718289f3144c287c3ac9c1d6399b9849d8e4d49b54a0cf5f6a7',
};

export function goldOutputsHash(): string {
  const inputs = [...(gold as { rows: { hi: string }[] }).rows.map((r) => r.hi), ...loanGoldInputs()];
  // Round 6 (review N-6): and the memo-level text a memo shows (the capital, learned spellings,
  // lines), so a change to `shownTranscript` also needs a new revision.
  const shown = JSON.stringify(memoParity().shown.map((c) => c.output));
  const outputs = inputs.map((hi) => romanizeHindi(hi)).join('\n') + '\n' + shown;
  return createHash('sha256').update(outputs).digest('hex');
}

export function parityRows(): { input: string; output: string }[] {
  const inputs = [...(gold as { rows: { hi: string }[] }).rows.map((r) => r.hi), ...loanGoldInputs(), ...EDGE_CASES];
  return inputs.map((input) => ({ input, output: romanizeHindi(input) }));
}

const OVERRIDES: [string, string][] = [
  [normalizeDevanagari('टेलीविजन'), 'television'],
  [normalizeDevanagari('पुलिस'), 'police'],
  [normalizeDevanagari('दिल्ली'), 'Delhi'],
  // Round 5: a learned spelling wins over a loanword, and over a phrase it is part of.
  [normalizeDevanagari('बिल्ड'), 'bild'],
  [normalizeDevanagari('जीपीटी'), 'jipiti'],
];
const seg = (startMs: number, endMs: number, text: string) => ({ startMs, endMs, text });

export function memoParity() {
  const overrides = new Map(OVERRIDES);
  const originals = [
    { text: 'मुझे नहीं पता कल मिलते हैं', segments: [seg(0, 900, 'मुझे नहीं पता'), seg(900, 2000, 'कल मिलते हैं')] },
    { text: '११ बजे टेलीविजन पर पुलिस', segments: [seg(0, 400, '११'), seg(400, 2000, 'बजे टेलीविजन पर पुलिस')] },
    { text: 'call पे दिल्ली की बात', segments: null },
    { text: 'कल 👩\u200D💻 मिलेंगे', segments: null },
    // Round 5: loanwords and a phrase inside a line, and a phrase across two lines (the text
    // joins it; round 11: so do the lines, which become one line over both times).
    { text: 'लॉयर ने चैट जीपीटी से ऐप बिल्ड किया', segments: [seg(0, 900, 'लॉयर ने चैट जीपीटी'), seg(900, 2000, 'से ऐप बिल्ड किया')] },
    { text: 'हमने चैट जीपीटी में डाला', segments: [seg(0, 900, 'हमने चैट'), seg(900, 2000, 'जीपीटी में डाला')] },
    // Round 12 (review of round 11, finding 7): a phrase across three lines becomes one line.
    {
      text: 'अभी चैट जी पी टी खोलो',
      segments: [seg(0, 300, 'अभी चैट'), seg(300, 600, 'जी पी'), seg(600, 1000, 'टी खोलो'), seg(1000, 1500, 'अभी')],
    },
    // v0.40: the clean version: words left out, full stops, capitals after them across lines, a line
    // with nothing left, a number across two lines; and one that does not fit its words is ignored.
    {
      text: 'umm मैं कल जाऊंगा वहां से दस बजे नहीं ग्यारह बजे खेल शुरू होगा',
      segments: [seg(0, 400, 'umm'), seg(400, 1200, 'मैं कल जाऊंगा'), seg(2000, 2600, 'वहां से दस बजे नहीं'), seg(2600, 4000, 'ग्यारह बजे खेल शुरू होगा')],
      clean: { words: ['', 'मैं', 'कल', 'जाऊंगा।', 'वहां', 'से', '', '', '', 'ग्यारह', 'बजे', 'खेल', 'शुरू', 'होगा।'] },
    },
    {
      text: 'so this is a test मुझे दो हज़ार छब्बीस में ठीक है क्या',
      segments: [seg(0, 900, 'so this is a test'), seg(900, 1500, 'मुझे दो हज़ार'), seg(1500, 3000, 'छब्बीस में ठीक है क्या')],
      clean: { words: ['So', 'this', 'is', 'a', 'test.', 'मुझे', 'दो', 'हज़ार', 'छब्बीस', 'में,', 'ठीक', 'है', 'क्या?'], pending: 4 },
    },
    { text: 'chat gpt खोलो', segments: null, clean: { words: ['ChatGPT', '', 'खोलो।'] } },
    { text: 'मैं कल जाऊंगा', segments: null, clean: { words: ['मैं', 'कल।'] } },
    { text: 'मैं कल', segments: null, clean: { words: ['', ''] } },
    // v0.40: an English memo from the phone: the same in either script, capitals included.
    {
      text: 'we met at the office it was good i think',
      segments: [seg(0, 900, 'we met at the office'), seg(1900, 3000, 'it was good i think')],
      clean: { words: ['we', 'met', 'at', 'the', 'office.', 'it', 'was', 'good', 'I', 'think.'] },
    },
  ];
  const shown = originals.flatMap((original) =>
    (['latin', 'devanagari'] as const).flatMap((script) =>
      [false, true].map((withOverrides) => ({
        original,
        script,
        overrides: withOverrides ? OVERRIDES : [],
        output: shownTranscript(original, script, withOverrides ? overrides : new Map()),
      })),
    ),
  );
  const learnCases: [string, string][] = [
    ['कल टेलीविजन पर पुलिस की खबर थी', 'Kal television par police ki khabar thi'],
    ['कल टेलीविजन पर पुलिस की खबर थी', 'Kal raat television par police ki khabar thi'],
    ['कल टेलीविजन पर पुलिस की खबर थी', 'Parso telivijan par pulis ki khabar thi'],
    ['टेलीविजन देखो', 'Television dekho'],
    ['मेरा laptop', 'Mera labtop'],
    ['थैंक्यू दिल्ली', 'thank you Dilli'],
    ['मैं दिल्ली गया', 'Main Delhi gaya'],
    // Round 5: a phrase is one derived word from two original ones, so it teaches nothing;
    // a loanword corrected by hand is learned like any spelling.
    ['हमने चैट जीपीटी में डाला', 'Humne ChatGPT mein dala'],
    ['हमने चैट जीपीटी में डाला', 'Humne Chat GPT mein dala'],
    ['लॉयर से बात की', 'Loyer se baat ki'],
    // Round 13: a Devanagari word and a Latin one joined into one name teach nothing either.
    ['अभी चाट GPT खोलो', 'Abhi ChatGPT kholo na'],
    ['चाट GPT\u0301 बहुत', 'Chaat GPT\u0301 bahoot'],
    // Round 6 (N-1): the capital sits on the first token with a letter; "Bajay" is not learned
    // as a capitalised spelling of बजे.
    ['११ बजे कूपन', '11 Bajay coupon'],
    ['मुझे सफेद कूपन चाहिए', 'Mujhe safed coupon chahiye'],
  ];
  const learn = learnCases.flatMap(([original, edited]) =>
    [false, true].map((withOverrides) => ({
      original,
      edited,
      overrides: withOverrides ? OVERRIDES : [],
      output: learnRomanizations(original, edited, withOverrides ? overrides : new Map()),
    })),
  );
  const representsCases: [string, string, [string, string][]][] = [
    ['टेलीविजन देखो', 'Television dekho', OVERRIDES],
    ['टेलीविजन देखो', 'telivijan dekho', OVERRIDES],
    ['टेलीविजन देखो', 'TELIVIJAN   DEKHO', OVERRIDES],
    ['टेलीविजन देखो', 'टेलीविजन देखो', OVERRIDES],
    ['टेलीविजन देखो', 'something else', OVERRIDES],
    // Round 6 (S-2): an echo spelled with an older set of learned spellings (only कूपन learned
    // then, सफेद too now), by the romanizer before round 5, or (still open) with a word's
    // earlier spelling.
    ['कल कूपन पर सफेद', 'Kal coupon par saphed', [[normalizeDevanagari('कूपन'), 'coupon'], [normalizeDevanagari('सफेद'), 'safed']]],
    ['लॉयर से बात', 'loyar se baat', []],
    ['चैट जीपीटी में डाला', 'chait jipiti mein dala', []],
    ['कल कूपन पर', 'Kal coupon par', [[normalizeDevanagari('कूपन'), 'cupon']]],
  ];
  const represents = [
    ...representsCases.map(([text, words, o]) => ({
      original: { text, segments: null },
      words,
      overrides: o,
      output: originalRepresents({ text, segments: null }, words, new Map(o)),
    })),
    // v0.40: an echo of the clean version, of the heard words, and of neither.
    ...['Main kal jaunga.', 'umm main kal jaunga', 'main kal'].map((words) => {
      const original = { text: 'umm मैं कल जाऊंगा', segments: null, clean: { words: ['', 'मैं', 'कल', 'जाऊंगा।'] } };
      return { original, words, overrides: [], output: originalRepresents(original, words) };
    }),
  ];
  // Round 6 (B-1): the classifier on every learning case, and suggestions from whole edits.
  const classify = (learnCaseFile as { cases: { hi: string; edit: string }[] }).cases.flatMap((c) =>
    correctionCandidates(c.hi, c.edit).map((k) => ({ ...k, output: classifyCorrection(k.word, k.before, k.latin) })),
  );
  const suggestionCases: [string, string][] = [
    ['वो कल आया था', 'Vah kal aayi thi'],
    ['बहुत अच्छा है', 'Bohot achha hai'],
    ['मेरी किताब दुकान से आई', 'Meri kitaab dukaan se aai'],
    ['वो लड़का है', 'Wo ladki hai'],
  ];
  const suggestions = suggestionCases.map(([original, edited]) => ({ original, edited, output: spellingSuggestions(original, edited) }));
  // Round 7 (review B2): an original with its own pinned spellings, shown with no table passed,
  // and recognized in an echo spelled with them after the table changed (review B1).
  const pinnedOriginals = [
    { text: 'कूपन पर सफेद', segments: [seg(0, 900, 'कूपन पर'), seg(900, 2000, 'सफेद')], spellings: { [normalizeDevanagari('कूपन')]: 'coupon' } },
    { text: 'कल कूपन', segments: null, spellings: null },
  ];
  const pinned = pinnedOriginals.flatMap((original) =>
    (['latin', 'devanagari'] as const).map((script) => ({ original, script, output: shownTranscript(original, script) })),
  );
  const pinnedRepresents = [
    { original: pinnedOriginals[0], words: 'Coupon par saphed', output: originalRepresents(pinnedOriginals[0], 'Coupon par saphed') },
    { original: pinnedOriginals[0], words: 'Kupan par saphed', output: originalRepresents(pinnedOriginals[0], 'Kupan par saphed') },
    { original: pinnedOriginals[0], words: 'Cupon par saphed', output: originalRepresents(pinnedOriginals[0], 'Cupon par saphed') },
  ];
  // Round 7 (review N2): the capital and the first letter on mixed scripts.
  const capitals = ['Ⅳ kupan', '\u{1D400} kupan', '११ kupan', 'कल kupan', '¿kupan?', ' kupan'].map((text) => ({ text, output: capitalizeFirstLetter(text) }));
  return { shown, learn, represents, classify, suggestions, pinned, pinnedRepresents, capitals };
}

/** One of `cleanup-cases.json`'s memos as its words, and where its pauses are: how many words come before
 *  each, and whether a sentence ends there. */
export function cleanupMemo(line: string): { lang: string; words: string[]; pauses: { at: number; ends: boolean }[] } {
  const words: string[] = [];
  const pauses: { at: number; ends: boolean }[] = [];
  for (const t of line.slice(4).split(' ')) {
    if (t === '|' || t === '/') pauses.push({ at: words.length, ends: t === '|' });
    else {
      words.push(t.replace(/,$/, ''));
      if (t.endsWith(',')) pauses.push({ at: words.length, ends: false });
    }
  }
  return { lang: line.slice(0, 2), words, pauses };
}

/** Timed lines of `words` with a second of silence at each of `at`. */
export function linesPausedAt(words: readonly string[], at: readonly number[]) {
  const cuts = [0, ...at, words.length];
  return cuts.slice(1).map((end, k) => seg(k * 3000, k * 3000 + 2000, words.slice(cuts[k], end).join(' ')));
}

/** v0.40: every written memo, its thinking pauses alone, and the shapes a transcript can take. */
export function cleanupParity() {
  const memos = (cleanupCases as { memos: string[] }).memos.map(cleanupMemo);
  const inputs = [
    ...memos.map((m) => ({ text: m.words.join(' '), segments: linesPausedAt(m.words, m.pauses.map((p) => p.at)) })),
    ...memos.map((m) => ({ text: m.words.join(' '), segments: linesPausedAt(m.words, m.pauses.filter((p) => !p.ends).map((p) => p.at)) })),
    { text: 'i’m in delhi and i think chat gpt is good', segments: null },
    { text: "i phone करूंगा a i और i i t की बात i'll see i pad i'd i'dd", segments: null },
    { text: '(delhi), chat gpt, और "goa". let’s go a little', segments: null },
    // Lines of other words, a mark already there, a line too short a pause, an empty line.
    { text: 'ठीक है अब चलो', segments: [seg(0, 1000, 'ठीक है'), seg(5000, 6000, 'चलो')] },
    { text: 'मैं घर जाऊंगा। मैं कल आऊंगा मैं परसों जाऊंगा', segments: [seg(0, 900, 'मैं घर जाऊंगा।'), seg(1700, 2500, 'मैं कल आऊंगा'), seg(3200, 4000, 'मैं परसों जाऊंगा')] },
    { text: 'मैं कल आऊंगा मैं परसों जाऊंगा', segments: [seg(0, 900, 'मैं कल आऊंगा'), seg(1599, 2500, 'मैं परसों जाऊंगा')] },
    { text: 'मैं कल आऊंगा मैं परसों जाऊंगा', segments: [seg(0, 900, 'मैं कल आऊंगा'), seg(1600, 1700, ''), seg(2500, 3500, 'मैं परसों जाऊंगा')] },
    { text: '  ', segments: null },
    { text: 'umm uh', segments: null },
    // v0.40, Accurate: hesitations, corrections, and an engine with marks of its own.
    ...[
      'मुझे तेरह plates चाहिए नहीं नहीं पंद्रह plates चाहिए',
      'कल सुबह दस बजे नहीं ग्यारह बजे मिलते हैं',
      'उसको पाँच सौ रुपये दे देना sorry छह सौ रुपये दे देना',
      'rohan को message करो नहीं नहीं rahul को message करो',
      'दो हज़ार रुपये नहीं तीन हज़ार रुपये भेजो उम्म ठीक है',
      'मुझे तेरह plates चाहिए पंद्रह नहीं',
      'दिल्ली में बारिश नहीं मुंबई में बारिश है',
      'सोमवार को meeting है sorry मंगलवार को meeting है',
      'ये अच्छा है नहीं नहीं बहुत अच्छा है',
      'So, um, I think we should go. Um, so we left.',
      'I left early, um. ER was closed, uh, all day… hmm',
      'I need 13 plates, no no, 15 plates. Uh. We met at 9 a.m. in delhi',
      'call rohan on monday i mean call rahul on monday',
      'she said "we are together." um "broken (tooth)."',
      // Review R4: marks around a correction and a hesitation, and a "no" that corrects nothing.
      "Meet me at 5 o'clock. No. 6 o'clock.",
      'I need 13 plates. No, no! 15 plates.',
      'I paid 500 rupees. Sorry! 600 rupees.',
      'See you Monday evening? No no. Tuesday evening.',
      'मुझे तेरह plates चाहिए। नहीं नहीं। पंद्रह plates चाहिए।',
      'Thirteen plates, no no, fifteen plates. Thanks.',
      'I said, thirteen plates— no, no— fifteen plates.',
      'He said "13 plates, no no, 15 plates."',
      'Dial 1 for no, 2 for yes, and 3 for maybe.',
      'One is no, two is yes.',
      'Five means no, six means maybe.',
      '5 votes, no, 6 votes yes.',
      'We need 5 plates, no, 6 plates.',
      'We have 5 rows no 6 rows.',
      'एक का मतलब नहीं दो का मतलब हाँ',
      'मैं एक बजे आया नहीं दो बजे आया',
      'press one if no two if you are not sure',
      'We need the, uh, store. Um. Then we left.',
      'I went to, um. The shop was closed.',
      'On March 3, 5 people, no, 6 people came.',
      'In 2025, 5 people, sorry, 6 people came.',
      'कमरा नंबर तीन, पाँच लोग, नहीं, छह लोग थे।',
      'Chapter 4, 10 pages, sorry, 12 pages.',
      'I bought 2 10 rupee notes, no, 20 rupee notes.',
      'कुल दो सौ पचास लोग नहीं तीन सौ लोग',
      'दो हज़ार पाँच सौ रुपये नहीं तीन हज़ार रुपये',
      'send twenty five plates no thirty plates',
      'कल साढ़े पाँच बजे नहीं छह बजे',
      'कमरा नंबर तीन पाँच लोग नहीं छह लोग थे',
      'it costs 5 point 5 dollars no 6 dollars',
      'two hundred and fifty plates no three hundred plates',
      'March 3, 5 people, no, 5 people.',
      "Is the meeting at 5 o'clock? No, 6 o'clock.",
      'Do you need 5 plates? No, 6 plates.',
      'क्या पाँच लोग आएंगे? नहीं नहीं, छह लोग आएंगे।',
      'He asked "5 plates?" No, 6 plates.',
      'So — um — I left early, um',
      'Uh, iPhone sales are up. He said "um" twice.',
    ].map((text) => ({ text, segments: null })),
    { text: 'umm मैं कल आऊंगा umm मैं परसों जाऊंगा', segments: [seg(0, 900, 'umm मैं कल आऊंगा umm'), seg(2000, 3000, 'मैं परसों जाऊंगा')] },
  ];
  const clean = inputs.map((i) => ({ ...i, words: cleanUpTranscript(i.text, i.segments)?.words ?? null, accurate: cleanUpTranscript(i.text, i.segments, { accurate: true })?.words ?? null }));
  const impossible = memos.flatMap((m) =>
    m.pauses.map(({ at }) => {
      const [before, after] = [m.words.slice(0, at).map(grammarKey), m.words.slice(at).map(grammarKey)];
      return { before: before.join(' '), after: after.join(' '), output: stopImpossible(before, after) };
    }),
  );
  return { clean, impossible };
}

export function cleanupParityJson(): string {
  return JSON.stringify(cleanupParity()) + '\n';
}

export function memoParityJson(): string {
  return JSON.stringify(memoParity(), null, 1) + '\n';
}

export function parityJson(): string {
  return JSON.stringify(parityRows(), null, 1) + '\n';
}

if (import.meta.main) {
  for (const [path, next] of [
    [PARITY_PATH, parityJson()],
    [MEMO_PARITY_PATH, memoParityJson()],
    [CLEANUP_PARITY_PATH, cleanupParityJson()],
  ] as const) {
    if (process.argv.includes('--check')) {
      const now = readFileSync(path, 'utf8').replace(/\r\n/g, '\n');
      if (now !== next) {
        console.error(`${path} is stale: run \`bun run romanize:parity\`.`);
        process.exit(1);
      }
      console.log(`${path} is up to date.`);
    } else {
      writeFileSync(path, next);
      console.log(`wrote ${path}`);
    }
  }
}
