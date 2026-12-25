// v0.37.1 — the romanizer measured on its gold set, and the Rust parity file kept fresh.
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';

import gold from '../../packages/shared/romanize/gold.json';
import { romanizeHindi } from '../../packages/shared/src/hindi-script';
import { CLEANUP_PARITY_PATH, cleanupParityJson, goldOutputsHash, MEMO_PARITY_PATH, memoParityJson, PARITY_PATH, parityJson, ROMANIZER_GOLD_HASH } from '../romanize-parity';
import { ROMANIZER_REVISION } from '../../packages/shared/src/hindi-script';
import {
  type GoldRow,
  LEARN_CASES,
  LOAN_ROWS,
  naiveRomanize,
  scoreHindiSample,
  scoreLearning,
  scoreLoanwords,
  scoreRows,
  scoreSentence,
} from '../romanize-eval';

const rows = (gold as { rows: GoldRow[] }).rows;

describe('v0_37_1 the romanizer on the gold set', () => {
  test('v0_37_1 the gold set is big enough and split into dev and held-out rows', () => {
    expect(rows.length).toBeGreaterThanOrEqual(150);
    expect(rows.filter((r) => r.split === 'test').length).toBeGreaterThanOrEqual(100);
    expect(new Set(rows.map((r) => r.id)).size).toBe(rows.length);
  });

  // The scores when the rules were written (2026-12-10): dev 97.6 %, held out 95.0 %, FLEURS
  // (formal, many English loanwords and names in Devanagari) 88.5 %, letter by letter 53.7 %.
  // The floors sit a little under them, so a change that makes it worse fails here.
  test('v0_37_1 held-out word accuracy stays at or above 94 %, far above letter by letter', () => {
    const test_ = rows.filter((r) => r.split === 'test');
    const ours = scoreRows(test_, romanizeHindi);
    expect(ours.accuracy).toBeGreaterThanOrEqual(0.94);
    expect(scoreRows(rows.filter((r) => r.split === 'dev'), romanizeHindi).accuracy).toBeGreaterThanOrEqual(0.96);
    expect(scoreRows(test_.filter((r) => r.source.startsWith('fleurs')), romanizeHindi).accuracy).toBeGreaterThanOrEqual(0.87);
    expect(scoreRows(test_, naiveRomanize).accuracy).toBeLessThan(0.6);
  });

  test('v0_37_1 what the romanizer writes changes only with a new ROMANIZER_REVISION (fix round 2, NEW-4)', () => {
    // A change to the rules re-spells memos; phones re-derive only when the revision moves.
    // Bump `ROMANIZER_REVISION` and add its hash to `ROMANIZER_GOLD_HASH`.
    expect(goldOutputsHash()).toBe(ROMANIZER_GOLD_HASH[ROMANIZER_REVISION]);
  });

  test('v0_37_1 an inserted or a missing word costs accuracy, like a wrong one (fix round 1, S11)', () => {
    expect(scoreSentence('kal', 'kal')).toMatchObject({ matched: 1, total: 1 });
    expect(scoreSentence('kal unexpected', 'kal').matched).toBe(0);
    expect(scoreSentence('kal milte', 'kal milte hain').matched).toBe(2);
    expect(scoreSentence('kal milte hai', 'kal milte hain|hai').matched).toBe(3);
    const test_ = rows.filter((r) => r.split === 'test');
    const padded = scoreRows(test_, (s) => `${romanizeHindi(s)} unexpected`);
    expect(padded.accuracy).toBeLessThan(scoreRows(test_, romanizeHindi).accuracy - 0.1);
  });

  test('v0_37_1 romanize-memo-parity.json is what the TypeScript memo rules write (round 3; the Rust test reads it)', () => {
    expect(readFileSync(MEMO_PARITY_PATH, 'utf8').replace(/\r\n/g, '\n')).toBe(memoParityJson());
  });

  test('v0_40 cleanup-parity.json is what the TypeScript clean-up writes (the Rust test reads it)', () => {
    expect(readFileSync(CLEANUP_PARITY_PATH, 'utf8').replace(/\r\n/g, '\n')).toBe(cleanupParityJson());
  });

  test('v0_37_1 romanize-parity.json is what the TypeScript romanizer writes (the Rust test reads it)', () => {
    // A Windows checkout may have turned the file's line ends into CRLF.
    expect(readFileSync(PARITY_PATH, 'utf8').replace(/\r\n/g, '\n')).toBe(parityJson());
  });
});

describe('v0_37_1 round 5: English loanwords on their gold set', () => {
  const loan = (split: string) => LOAN_ROWS.filter((r) => r.split === split && r.kind === 'loan');
  const hindi = (split: string) => LOAN_ROWS.filter((r) => r.split === split && r.kind === 'hindi');

  test('v0_37_1 the loanword gold set has 150+ English sentences and 100+ Hindi-only ones, split dev / held out', () => {
    expect(LOAN_ROWS.filter((r) => r.kind === 'loan').length).toBeGreaterThanOrEqual(150);
    expect(LOAN_ROWS.filter((r) => r.kind === 'hindi').length).toBeGreaterThanOrEqual(100);
    expect(loan('test').length).toBeGreaterThanOrEqual(100);
    expect(hindi('test').length).toBeGreaterThanOrEqual(50);
    expect(new Set(LOAN_ROWS.map((r) => r.id)).size).toBe(LOAN_ROWS.length);
  });

  // Measured when round 5 was built (2026-12-12): held-out English recall 87.5 % (35.0 % before),
  // dev 97.0 %; Hindi words kept 100 % (362 in Hindi-only sentences, 470 in mixed ones). The
  // floors sit a little under, so a change that anglicizes Hindi or loses English fails here.
  test('v0_37_1 English words come back in English; no Hindi word is anglicized (≥ 99 %)', () => {
    const testLoan = scoreLoanwords(loan('test'));
    expect(testLoan.recall).toBeGreaterThanOrEqual(0.85);
    expect(testLoan.precision).toBeGreaterThanOrEqual(0.99);
    expect(scoreLoanwords(loan('dev')).recall).toBeGreaterThanOrEqual(0.95);
    const negatives = scoreLoanwords(hindi('test'));
    expect(negatives.hindi).toBeGreaterThanOrEqual(300);
    expect(negatives.precision).toBeGreaterThanOrEqual(0.99);
    expect(scoreLoanwords(hindi('dev')).precision).toBeGreaterThanOrEqual(0.99);
  });

  test('v0_37_1 an anglicized Hindi word and an English word left phonetic both count against the scores', () => {
    const row = { id: 'x', split: 'test', kind: 'loan', hi: 'मेरा @लॉयर बस', latin: 'mera @lawyer bas' };
    expect(scoreLoanwords([row])).toMatchObject({ english: 1, recalled: 1, hindi: 2, anglicized: 0 });
    // The layer off: the English word is missed, no Hindi word changes.
    const off = scoreLoanwords([row], (t) => romanizeHindi(t, new Map(), { loanwords: false }));
    expect(off).toMatchObject({ recalled: 0, anglicized: 0 });
    // A romanizer that turns a Hindi word English is caught.
    const bad = scoreLoanwords([row], (t) => romanizeHindi(t).replace('bas', 'bus'));
    expect(bad.anglicized).toBe(1);
  });
});

describe('v0_37_1 round 6: the learning classifier on its cases', () => {
  // Measured when round 6 was built (2026-12-13): no false ask in 70 different-word corrections
  // (45 dev, 25 held out); 11 missed asks in 50 spelling fixes (6 of 30 dev, 5 of 20 held out —
  // English loanwords, a renamed place, vowel-length-only fixes). Asking wrongly is the error
  // the user ranked worst (it would learn on a careless yes), so the floor is none.
  test('v0_37_1 no different word is offered as a spelling; most spelling fixes are', () => {
    expect(LEARN_CASES.filter((c) => c.kind === 'word').length).toBeGreaterThanOrEqual(60);
    expect(LEARN_CASES.filter((c) => c.kind === 'spelling').length).toBeGreaterThanOrEqual(40);
    const all = scoreLearning();
    expect(all.falseAsks.map((r) => `${r.hi} → ${r.edit}`)).toEqual([]);
    const test_ = scoreLearning(LEARN_CASES.filter((c) => c.split === 'test'));
    expect(test_.missedAsks.length / test_.spellings).toBeLessThanOrEqual(0.3);
    expect(all.missedAsks.length / all.spellings).toBeLessThanOrEqual(0.25);
  });
});

describe('v0_37_1 round 7: the Hindi common-word guard (review S2)', () => {
  // Measured 2026-12-13 on 200 FLEURS Hindi test sentences not in gold.json: with the guard,
  // no Hindi word anglicized (without it, सफर "journey" became "suffer").
  test('v0_37_1 a fresh Hindi sample keeps ≥ 99 % of its Hindi words, and the reviewer’s sentences stay Hindi', () => {
    const r = scoreHindiSample();
    expect(r.rows).toBe(200);
    expect(r.hindi).toBeGreaterThan(4000);
    expect(r.precision).toBeGreaterThanOrEqual(0.99);
    expect(r.anglicized).toEqual([]);
    expect(romanizeHindi('मैंने कलम उठाई')).toBe('maine kalam uthai');
    expect(romanizeHindi('वह निडर है')).toBe('woh nidar hai');
    expect(romanizeHindi('मैंने मटर खरीदे')).toBe('maine matar kharide');
  });

  // Round 8 (review of round 7, finding 4): the ॉ exception let the phonetic matcher pick the
  // wrong English word for common borrowings; the curated table now spells them.
  test('v0_37_1 round 8: marked-vowel loanwords get their English spelling, not a sound-alike', () => {
    expect(romanizeHindi('कमीज़ का कॉलर साफ करो')).toBe('kamiz ka collar saaf karo');
    expect(romanizeHindi('वह हॉस्टल में रहता है')).toBe('woh hostel mein rahta hai');
    expect(romanizeHindi('स्क्रॉल करके नीचे जाओ')).toBe('scroll karke niche jao');
    expect(romanizeHindi('वॉल्ट')).toBe('vault');
  });
});

