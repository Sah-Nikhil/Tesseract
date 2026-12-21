// v0.37.1 round 6 (the user's decision of 2026-12-13, review B-1 option c): a correction is asked
// about only when it looks like a spelling fix; nothing is learned without a yes.
import { describe, expect, test } from 'bun:test';

import {
  answerSpellingAsk,
  classifyCorrection,
  correctionCandidates,
  latinSkeleton,
  normalizeDevanagari as n,
  originalRepresents,
  romanizeHindi,
  spellingQuestion,
  spellingSuggestions,
} from './hindi-script';

const verdict = (hi: string, edit: string) => {
  const c = correctionCandidates(hi, edit)[0];
  return c ? classifyCorrection(c.word, c.before, c.latin) : 'not a candidate';
};

describe('v0_37_1 round 6: ask only when it looks like a spelling fix', () => {
  test('v0_37_1 the review’s table of misheard words is never offered as a spelling', () => {
    // Derived Latin → the user's edit, from tmp/review-v0.37.1-round3.md B-1.
    expect(spellingSuggestions('वो कल आया था', 'Vah kal aayi thi')).toEqual([]);
    expect(spellingSuggestions('राम का किताब', 'Ram ki kitab')).toEqual([]);
    expect(spellingSuggestions('मैं घर हूँ', 'Mein ghar hoon')).toEqual([]);
    expect(spellingSuggestions('मेज से उठाओ', 'Mej pe uthao')).toEqual([]);
    expect(spellingSuggestions('वो लोग यहाँ है', 'Vo log yahan hain')).toEqual([]);
    expect(spellingSuggestions('वो कल आया', 'Wo kal gaya')).toEqual([]);
    expect(spellingSuggestions('उसने खाना खाया', 'Usne khana banaya')).toEqual([]);
    expect(spellingSuggestions('वो लड़का है', 'Wo ladki hai')).toEqual([]);
    expect(spellingSuggestions('की के', 'Ke ki')).toEqual([]);
  });

  test('v0_37_1 each rule names why: short words, endings, other words, different sounds', () => {
    expect(verdict('था', 'thi')).toBe('short');
    expect(verdict('लड़का', 'ladki')).toBe('inflection');
    expect(verdict('जाता', 'jaati')).toBe('inflection');
    expect(verdict('आया', 'gaya')).toBe('other-word');
    expect(verdict('तुम्हारा', 'hamara')).toBe('different-word');
    expect(verdict('बहुत', 'bohot')).toBe('ask');
    expect(verdict('दुकान', 'dukaan')).toBe('ask');
    // The same word with or without its nukta is not "another word".
    expect(verdict('ज़्यादा', 'jyada')).toBe('ask');
    expect(latinSkeleton('accha')).toBe(latinSkeleton('achha'));
    expect(latinSkeleton('aaya')).not.toBe(latinSkeleton('gaya'));
  });

  test('v0_37_1 likely spelling fixes are offered, with the question both apps show', () => {
    expect(spellingSuggestions('बहुत अच्छा है', 'Bohot achha hai')).toEqual([
      { word: n('अच्छा'), latin: 'achha' },
      { word: n('बहुत'), latin: 'bohot' },
    ]);
    expect(spellingQuestion('पूजा', 'Puja')).toBe('Always write पूजा as ‘Puja’?');
  });

  test('v0_37_1 the opening capital is undone on the first token with a letter, not token 1 (review N-1)', () => {
    // "11 Bajay" must not become the capitalised spelling "Bajay" of बजे.
    expect(correctionCandidates('११ बजे कूपन', '11 Bajay coupon').find((c) => c.word === n('बजे'))?.latin).toBe('bajay');
    expect(spellingSuggestions('११ बजे कूपन', '11 Bajay coupon')).toEqual([{ word: n('कूपन'), latin: 'coupon' }]);
  });

  test('v0_37_1 an echo spelled with an older set of learned spellings still represents the original (review S-2)', () => {
    const original = { text: 'कल कूपन पर सफेद', segments: null };
    const both = new Map([
      [n('कूपन'), 'coupon'],
      [n('सफेद'), 'safed'],
    ]);
    // Shown when only कूपन was learned; सफेद learned since.
    expect(originalRepresents(original, 'Kal coupon par saphed', both)).toBe(true);
    // The romanizer before round 5 (an older phone's echo).
    expect(originalRepresents({ text: 'लॉयर से बात', segments: null }, 'loyar se baat')).toBe(true);
    expect(originalRepresents({ text: 'चैट जीपीटी में', segments: null }, 'chait jipiti mein')).toBe(true);
    // New words are still new words; a word re-learned with another spelling stays the known limit.
    expect(originalRepresents(original, 'Kal coupon par kaala', both)).toBe(false);
    expect(originalRepresents(original, 'Kal coupon par saphed', new Map([[n('कूपन'), 'cupon']]))).toBe(false);
    expect(romanizeHindi('सफेद')).toBe('saphed');
  });
});

describe('v0_37_1 round 7: answering a spelling question', () => {
  const asks = [
    { word: 'बहुत', latin: 'bohot' },
    { word: 'अच्छा', latin: 'achha' },
  ];
  test('v0_37_1 a failed Yes keeps the question; a stored Yes or a No removes it (review S6)', async () => {
    const failed = await answerSpellingAsk(asks, asks[0], true, () => Promise.reject(new Error('disk full')));
    expect(failed.asks).toEqual(asks);
    expect(failed.kept).toBe(false);
    expect(failed.error).toBe('disk full');
    const stored: string[] = [];
    const yes = await answerSpellingAsk(asks, asks[0], true, (a) => {
      stored.push(a.word);
      return Promise.resolve();
    });
    expect(yes).toEqual({ asks: [asks[1]], kept: true, error: null });
    expect(stored).toEqual(['बहुत']);
    const no = await answerSpellingAsk(asks, asks[1], false, () => Promise.reject(new Error('never called')));
    expect(no).toEqual({ asks: [asks[0]], kept: false, error: null });
  });
});
