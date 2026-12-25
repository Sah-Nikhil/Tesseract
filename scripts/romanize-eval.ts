// v0.37.1 — scores the Hindi romanizer (packages/shared/src/hindi-script.ts) on the gold set
// (packages/shared/romanize/gold.json): word accuracy against natural Hinglish, with each gold
// word's accepted spellings. `bun scripts/romanize-eval.ts [--errors] [--baseline]`.
// Round 5: also the English-loanword gold set (gold-loanwords.json): recall on English words,
// and how many Hindi words the loanword layer wrongly turns into English (`--loanwords`,
// `--loan-errors`). The scoring itself is `scoreRows` / `scoreLoanwords`, which the gold-set
// tests also use.
import gold from '../packages/shared/romanize/gold.json';
import loanGold from '../packages/shared/romanize/gold-loanwords.json';
import learnCases from '../packages/shared/romanize/learn-cases.json';
import fleursSample from '../packages/shared/romanize/gold-fleurs-sample.json';
import numberFile from '../packages/shared/romanize/hi-numbers.json';
import placeFile from '../packages/shared/romanize/hi-places.json';
import {
  classifyCorrection,
  correctionCandidates,
  normalizeDevanagari,
  romanizeHindi,
  spellingSuggestions,
} from '../packages/shared/src/hindi-script';
import { phraseAt } from '../packages/shared/src/romanize-loanwords';

export interface GoldRow {
  id: string;
  split: string;
  source: string;
  hi: string;
  latin: string;
}

/** Lowercase, punctuation dropped, hyphens split: what counts as a word on both sides. */
export function words(s: string): string[] {
  return s
    .toLowerCase()
    .replace(/[-–—/]/g, ' ')
    .replace(/[.,!?;:"'()*’‘“”]/g, '')
    .split(/\s+/)
    .filter(Boolean);
}

/** Word alignment by edit distance; a gold word matches when the output word is one of its
 *  accepted spellings. `matched` is the gold word count minus every edit — substitutions,
 *  deletions AND insertions (fix round 1, S11: an inserted word used to cost nothing) — so
 *  `matched / total` is 1 − WER, floored at 0. */
export function scoreSentence(out: string, goldLatin: string): { matched: number; total: number; errors: string[] } {
  const o = words(out);
  const g = goldLatin.split(/\s+/).filter(Boolean).map((w) => words(w.replace(/\|/g, ' |')).join('').split('|'));
  const alts = goldLatin
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => w.toLowerCase().split('|').map((a) => words(a).join('')));
  void g;
  const n = o.length;
  const m = alts.length;
  const d: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = 0; i <= n; i++) d[i][0] = i;
  for (let j = 0; j <= m; j++) d[0][j] = j;
  const eq = (i: number, j: number) => alts[j].includes(o[i]);
  for (let i = 1; i <= n; i++)
    for (let j = 1; j <= m; j++)
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (eq(i - 1, j - 1) ? 0 : 1));
  let i = n;
  let j = m;
  let matched = 0;
  const errors: string[] = [];
  while (i > 0 || j > 0) {
    if (i > 0 && j > 0 && d[i][j] === d[i - 1][j - 1] + (eq(i - 1, j - 1) ? 0 : 1)) {
      if (eq(i - 1, j - 1)) matched++;
      else errors.push(`${o[i - 1]} ≠ ${alts[j - 1].join('|')}`);
      i--;
      j--;
    } else if (j > 0 && d[i][j] === d[i][j - 1] + 1) {
      errors.push(`(missing) ≠ ${alts[j - 1].join('|')}`);
      j--;
    } else {
      errors.push(`${o[i - 1]} (extra)`);
      i--;
    }
  }
  void matched;
  return { matched: Math.max(0, m - d[n][m]), total: m, errors: errors.reverse() };
}

export function scoreRows(rows: readonly GoldRow[], romanize: (s: string) => string) {
  let matched = 0;
  let total = 0;
  const perRow = rows.map((r) => {
    const out = romanize(r.hi);
    const s = scoreSentence(out, r.latin);
    matched += s.matched;
    total += s.total;
    return { row: r, out, ...s };
  });
  return { matched, total, accuracy: total === 0 ? 1 : matched / total, perRow };
}

export interface LoanRow {
  id: string;
  split: string;
  kind: string;
  hi: string;
  latin: string;
}

export const LOAN_ROWS = (loanGold as { rows: LoanRow[] }).rows;

/** Which gold words the output matched, by the same alignment as `scoreSentence`. */
function goldMatches(out: string, goldLatin: string): boolean[] {
  const o = words(out);
  const alts = goldLatin
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => w.toLowerCase().split('|').map((a) => words(a).join('')));
  const n = o.length;
  const m = alts.length;
  const d: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = 0; i <= n; i++) d[i][0] = i;
  for (let j = 0; j <= m; j++) d[0][j] = j;
  const eq = (i: number, j: number) => alts[j].includes(o[i]);
  for (let i = 1; i <= n; i++)
    for (let j = 1; j <= m; j++)
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (eq(i - 1, j - 1) ? 0 : 1));
  const matched = new Array<boolean>(m).fill(false);
  let i = n;
  let j = m;
  while (i > 0 && j > 0) {
    if (d[i][j] === d[i - 1][j - 1] + (eq(i - 1, j - 1) ? 0 : 1)) {
      matched[j - 1] = eq(i - 1, j - 1);
      i--;
      j--;
    } else if (d[i][j] === d[i][j - 1] + 1) j--;
    else i--;
  }
  return matched;
}

type Romanize = (text: string) => string;
const withLoanwords: Romanize = (t) => romanizeHindi(t);
const withoutLoanwords: Romanize = (t) => romanizeHindi(t, new Map(), { loanwords: false });

/**
 * Round 5. Recall: of the English words (tagged `@` in `latin`), how many come out in an
 * accepted English spelling. Precision: of the Hindi words (untagged Devanagari words in `hi`),
 * how many the loanword layer leaves alone — a word counts as anglicized when its romanization
 * with the layer differs from the romanizer's without it, or when a phrase takes it in. Accuracy
 * is the whole sentence's 1 − WER (S11: insertions count), with and without the layer.
 */
export function scoreLoanwords(rows: readonly LoanRow[], romanize: Romanize = withLoanwords) {
  let english = 0;
  let recalled = 0;
  let hindi = 0;
  let anglicized = 0;
  let matched = 0;
  let total = 0;
  const misses: string[] = [];
  const falseHits: string[] = [];
  const perRow = rows.map((r) => {
    const out = romanize(r.hi.replace(/@/g, ''));
    const s = scoreSentence(out, r.latin.replace(/@/g, ''));
    matched += s.matched;
    total += s.total;
    const goldWords = r.latin.split(/\s+/).filter(Boolean);
    const hits = goldMatches(out, r.latin.replace(/@/g, ''));
    goldWords.forEach((g, k) => {
      if (!g.startsWith('@')) return;
      english++;
      if (hits[k]) recalled++;
      else misses.push(`${r.id}: ${g.slice(1)}`);
    });
    // The Devanagari words in order, each with its tag.
    const tokens = [...r.hi.matchAll(/@?[\u0900-\u0963\u0971-\u097F][\u0900-\u0963\u0971-\u097F\u200C\u200D]*/g)].map((m) => ({
      word: m[0].replace(/^@/, ''),
      english: m[0].startsWith('@'),
    }));
    const norms = tokens.map((t) => normalizeDevanagari(t.word));
    const inPhrase = new Array<boolean>(tokens.length).fill(false);
    if (romanize === withLoanwords) {
      for (let i = 0; i < tokens.length; i++) {
        const p = phraseAt(norms, i);
        if (p) for (let k = i; k < i + p.length; k++) inPhrase[k] = true;
      }
    }
    tokens.forEach((t, k) => {
      if (t.english) return;
      hindi++;
      if (inPhrase[k] || romanize(t.word) !== withoutLoanwords(t.word)) {
        anglicized++;
        falseHits.push(`${r.id}: ${t.word} → ${romanize(t.word)}`);
      }
    });
    return { row: r, out, ...s };
  });
  return {
    english,
    recalled,
    recall: english === 0 ? 1 : recalled / english,
    hindi,
    anglicized,
    precision: hindi === 0 ? 1 : 1 - anglicized / hindi,
    accuracy: total === 0 ? 1 : matched / total,
    misses,
    falseHits,
    perRow,
  };
}

export interface LearnCase {
  hi: string;
  edit: string;
  kind: string;
  source: string;
  split: string;
}

export const LEARN_CASES = (learnCases as { cases: LearnCase[] }).cases;

/**
 * Round 6 (B-1): the learning classifier on its cases, through the whole path a hand edit takes
 * (`spellingSuggestions` on the one word). A false ask: a different word ('word' case) offered as
 * a spelling. A missed ask: a real spelling fix ('spelling' case) not offered.
 */
export function scoreLearning(cases: readonly LearnCase[] = LEARN_CASES) {
  const rows = cases.map((c) => {
    const asked = spellingSuggestions(c.hi, c.edit).length > 0;
    const candidate = correctionCandidates(c.hi, c.edit)[0];
    const verdict = candidate ? classifyCorrection(candidate.word, candidate.before, candidate.latin) : 'not a candidate';
    return { ...c, before: romanizeHindi(c.hi), asked, verdict };
  });
  const words = rows.filter((r) => r.kind === 'word');
  const spellings = rows.filter((r) => r.kind === 'spelling');
  return {
    words: words.length,
    falseAsks: words.filter((r) => r.asked),
    spellings: spellings.length,
    // v0.40: a word the romanizer now writes the way the user corrected it needs no question.
    missedAsks: spellings.filter((r) => !r.asked && r.before.toLowerCase() !== r.edit.toLowerCase()),
    rows,
  };
}

/**
 * Round 7 (review S2): the loanword layer on a fresh Hindi sample (`gold-fleurs-sample.json`):
 * every token not labelled as a loanword or a name is a Hindi word, kept Hindi when its
 * romanization with the layer equals the romanizer's without it. v0.40: a listed place in its
 * English spelling and a number in digits are meant to change, so they are not counted.
 */
export function scoreHindiSample(romanize: Romanize = withLoanwords) {
  const meant = new Set([...Object.keys(placeFile.places), ...Object.keys(numberFile.words)].map(normalizeDevanagari));
  const f = fleursSample as { rows: string[]; notHindi: string[] };
  const notHindi = new Set(f.notHindi);
  let hindi = 0;
  const anglicized: string[] = [];
  for (const row of f.rows) {
    for (const m of row.matchAll(/[\u0900-\u0963\u0971-\u097F][\u0900-\u0963\u0971-\u097F\u200C\u200D]*/g)) {
      if (notHindi.has(m[0]) || meant.has(normalizeDevanagari(m[0]))) continue;
      hindi++;
      if (romanize(m[0]) !== withoutLoanwords(m[0])) anglicized.push(`${m[0]} → ${romanize(m[0])}`);
    }
  }
  return { rows: f.rows.length, hindi, anglicized, precision: hindi === 0 ? 1 : 1 - anglicized.length / hindi };
}

/** The letter-by-letter baseline ADR-0060 warned about: every inherent "a" kept, no word list. */
export function naiveRomanize(text: string): string {
  return text.replace(/[ऀ-ॿ]+/g, (w) => {
    let out = '';
    const map: Record<string, string> = { '्': '', 'ं': 'n', 'ँ': 'n', 'ः': 'h', '।': '.', '़': '' };
    const cons: Record<string, string> = { क: 'k', ख: 'kh', ग: 'g', घ: 'gh', च: 'ch', छ: 'chh', ज: 'j', झ: 'jh', ट: 't', ठ: 'th', ड: 'd', ढ: 'dh', ण: 'n', त: 't', थ: 'th', द: 'd', ध: 'dh', न: 'n', प: 'p', फ: 'ph', ब: 'b', भ: 'bh', म: 'm', य: 'y', र: 'r', ल: 'l', व: 'v', श: 'sh', ष: 'sh', स: 's', ह: 'h', ङ: 'n', ञ: 'n' };
    const mat: Record<string, string> = { 'ा': 'a', 'ि': 'i', 'ी': 'i', 'ु': 'u', 'ू': 'u', 'ृ': 'ri', 'े': 'e', 'ै': 'ai', 'ो': 'o', 'ौ': 'au', 'ॉ': 'o', 'ॅ': 'e' };
    const vow: Record<string, string> = { अ: 'a', आ: 'aa', इ: 'i', ई: 'i', उ: 'u', ऊ: 'u', ऋ: 'ri', ए: 'e', ऐ: 'ai', ओ: 'o', औ: 'au', ऑ: 'o' };
    const chars = [...w.normalize('NFD')];
    for (let i = 0; i < chars.length; i++) {
      const ch = chars[i];
      if (cons[ch]) {
        out += cons[ch];
        let k = i + 1;
        if (chars[k] === '़') k++;
        if (!(chars[k] in mat) && chars[k] !== '्') out += 'a';
      } else if (mat[ch]) out += mat[ch];
      else if (vow[ch]) out += vow[ch];
      else if (ch in map) out += map[ch];
    }
    return out;
  });
}

function reportLoanwords(showErrors: boolean) {
  const groups: [string, (r: LoanRow) => boolean][] = [
    ['dev: English', (r) => r.split === 'dev' && r.kind === 'loan'],
    ['dev: Hindi only', (r) => r.split === 'dev' && r.kind === 'hindi'],
    ['test: English', (r) => r.split === 'test' && r.kind === 'loan'],
    ['test: Hindi only', (r) => r.split === 'test' && r.kind === 'hindi'],
  ];
  for (const [name, f] of groups) {
    const sel = LOAN_ROWS.filter(f);
    const on = scoreLoanwords(sel);
    const off = scoreLoanwords(sel, withoutLoanwords);
    console.log(
      `${name.padEnd(18)} rows ${String(sel.length).padStart(3)}  English recall ${(on.recall * 100).toFixed(1)}% (${on.recalled}/${on.english}; before ${(off.recall * 100).toFixed(1)}%)  Hindi kept ${(on.precision * 100).toFixed(2)}% (${on.hindi - on.anglicized}/${on.hindi})  words ${(on.accuracy * 100).toFixed(1)}% (before ${(off.accuracy * 100).toFixed(1)}%)`,
    );
    if (showErrors) {
      if (on.misses.length) console.log('    missed: ' + on.misses.map((m) => m + ' → ' + (on.perRow.find((p) => m.startsWith(p.row.id + ':'))?.out ?? '')).join('\n            '));
      if (on.falseHits.length) console.log('    anglicized: ' + on.falseHits.join('; '));
    }
  }
}

if (import.meta.main && process.argv.includes('--hindi-sample')) {
  const r = scoreHindiSample();
  console.log(`FLEURS sample: ${r.rows} sentences, ${r.hindi} Hindi words, anglicized ${r.anglicized.length} (${(r.precision * 100).toFixed(2)}% kept)`);
  for (const a of r.anglicized) console.log('  ' + a);
} else if (import.meta.main && process.argv.includes('--learn')) {
  for (const split of ['dev', 'test']) {
    const t = scoreLearning(LEARN_CASES.filter((c) => c.split === split));
    console.log(`${split}: word fixes ${t.words}, false asks ${t.falseAsks.length}; spelling fixes ${t.spellings}, missed asks ${t.missedAsks.length}`);
  }
  const r = scoreLearning();
  console.log(`all: word fixes ${r.words}: false asks ${r.falseAsks.length}; spelling fixes ${r.spellings}: missed asks ${r.missedAsks.length}`);
  for (const x of r.rows) console.log(`  [${x.kind}] ${x.hi} ${x.before} → ${x.edit}: ${x.asked ? 'ASK' : 'no'} (${x.verdict})`);
} else if (import.meta.main && (process.argv.includes('--loanwords') || process.argv.includes('--loan-errors'))) {
  reportLoanwords(process.argv.includes('--loan-errors'));
} else if (import.meta.main) {
  const rows = (gold as { rows: GoldRow[] }).rows;
  const showErrors = process.argv.includes('--errors');
  const split = process.argv.find((a) => a.startsWith('--split='))?.slice(8);
  const groups: [string, (r: GoldRow) => boolean][] = [
    ['dev', (r) => r.split === 'dev'],
    ['test (held out)', (r) => r.split === 'test'],
    ['test: hand-written', (r) => r.split === 'test' && r.source === 'hand'],
    ['test: mixed', (r) => r.split === 'test' && r.source === 'mixed'],
    ['test: FLEURS', (r) => r.split === 'test' && r.source.startsWith('fleurs')],
    ['all', () => true],
  ];
  for (const [name, f] of groups) {
    const sel = rows.filter(f);
    const ours = scoreRows(sel, romanizeHindi);
    const base = scoreRows(sel, naiveRomanize);
    console.log(
      `${name.padEnd(20)} rows ${String(sel.length).padStart(3)}  words ${String(ours.total).padStart(4)}  rules ${(ours.accuracy * 100).toFixed(1)}%  letter-by-letter ${(base.accuracy * 100).toFixed(1)}%`,
    );
  }
  if (showErrors) {
    const sel = rows.filter((r) => !split || r.split === split);
    for (const r of scoreRows(sel, romanizeHindi).perRow) {
      if (r.errors.length) console.log(`${r.row.id} [${r.row.split}] ${r.out}\n    ${r.errors.join('; ')}`);
    }
  }
}
