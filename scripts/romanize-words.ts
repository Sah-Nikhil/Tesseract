// v0.37.1 round 5 — writes packages/shared/romanize/en-words.json, the English word list the
// Hindi romanizer's loanword matcher reads (packages/shared/src/romanize-loanwords.ts and the
// desktop's `ai::romanize`). Each entry is an English word and its pronunciation(s) in a
// one-letter-per-phoneme code (below), so a Devanagari word can be matched to the English word
// it spells out ("लॉयर" → "lawyer").
//
// Sources (downloaded by hand into tmp/loanword-sources/, which is gitignored; only the derived
// list is committed):
// - CMU Pronouncing Dictionary (cmusphinx/cmudict, master), BSD-2-Clause-style licence,
//   https://github.com/cmusphinx/cmudict — the pronunciations.
// - SCOWL 2020.12.07 (Kevin Atkinson), permissive licence, http://wordlist.aspell.net — which
//   words are common: `english-words.*` and `american-words.*` up to size 35.
// Both licences are pinned in scripts/licences/upstream/ and listed in the third-party notices.
//
// `bun scripts/romanize-words.ts [<sources dir>]`; then `bun run romanize:parity`.
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import loan from '../packages/shared/romanize/hi-loanwords.json';

const ROOT = join(import.meta.dir, '..');
const SOURCES = process.argv[2] ?? join(ROOT, 'tmp', 'loanword-sources');
const OUT = join(ROOT, 'packages', 'shared', 'romanize', 'en-words.json');
/** SCOWL sizes kept: 10 (most common) to 35 (round 5: size 50 added 10,000 words and 220 KB for one more recalled word on the gold set). */
const LEVELS = [10, 20, 35];

/** ARPAbet → one letter. AH with stress 0 (schwa) and with stress 1/2 differ; other stress is
 *  dropped. A few sounds are written differently in Indian spelling depending on what follows,
 *  so they get their own letter: NG before K or G is N (बैंक "bank" has no separate g); AA
 *  before R is q (कार "car" has ा, AA elsewhere ॉ: डॉक्टर "doctor"); AO before R is Q (कोर्ट
 *  "court" has ो, AO elsewhere ॉ: कॉल "call"); AE before S, F, TH, or N/M + consonant is A, the
 *  British "bath" vowel Indian English keeps (डांस "dance", एडवांस "advance"); a word-final
 *  schwa is X (डेटा "data", वीज़ा "visa": always written ा). */
const CODE: Record<string, string> = {
  AA: 'a', AAR: 'q', AOR: 'Q', AEBATH: 'A', AHFINAL: 'X', AE: '@', AH0: 'x', AH: '^', AO: 'c', AW: 'W', AY: 'Y', EH: 'E', ER: 'R', EY: 'e',
  IH: 'I', IY: 'i', OW: 'o', OY: 'O', UH: 'U', UW: 'u',
  B: 'b', CH: 'C', D: 'd', DH: 'D', F: 'f', G: 'g', HH: 'h', JH: 'J', K: 'k', L: 'l', M: 'm',
  N: 'n', NG: 'G', P: 'p', R: 'r', S: 's', SH: 'S', T: 't', TH: 'T', V: 'v', W: 'w', Y: 'y',
  Z: 'z', ZH: 'Z',
};

export function encode(arpabet: string[]): string {
  let out = '';
  arpabet.forEach((p, i) => {
    const base = p.replace(/[0-9]$/, '');
    let c: string | undefined;
    const next = arpabet[i + 1]?.replace(/[0-9]$/, '');
    const after = arpabet[i + 2]?.replace(/[0-9]$/, '');
    const consonant = (q: string | undefined) => q !== undefined && !/^(AA|AE|AH|AO|AW|AY|EH|ER|EY|IH|IY|OW|OY|UH|UW)$/.test(q);
    if (base === 'AH' && p.endsWith('0') && i === arpabet.length - 1 && i > 0) c = CODE.AHFINAL;
    else if (base === 'AH') c = p.endsWith('0') ? CODE.AH0 : CODE.AH;
    else if (base === 'AO' && next === 'R') c = CODE.AOR;
    else if (
      base === 'AE' &&
      (next === 'S' || next === 'F' || next === 'TH' || ((next === 'N' || next === 'M') && consonant(after)))
    )
      c = CODE.AEBATH;
    else if (base === 'NG' && (arpabet[i + 1] === 'K' || arpabet[i + 1] === 'G')) c = CODE.N;
    else if (base === 'AA' && arpabet[i + 1] === 'R') c = CODE.AAR;
    else c = CODE[base];
    if (c === undefined) throw new Error(`unknown phoneme ${p}`);
    out += c;
  });
  return out;
}

function scowlFolder(): string {
  const top = join(SOURCES, 'scowl');
  const inner = readdirSync(top).find((d) => d.startsWith('scowl-'));
  if (!inner) throw new Error(`no scowl-* folder in ${top}`);
  return join(top, inner, 'final');
}

if (import.meta.main) {
  // The pronunciations, first two per word (cmudict lists variants as "word(2)").
  const prons = new Map<string, string[]>();
  for (const line of readFileSync(join(SOURCES, 'cmudict.dict'), 'utf8').split('\n')) {
    const m = /^([a-z]+)(?:\(\d+\))? ([A-Z0-9 ]+?)(?:\s+#.*)?$/.exec(line.trim());
    if (!m) continue;
    const list = prons.get(m[1]) ?? [];
    if (list.length < 2) {
      const code = encode(m[2].split(' '));
      if (!list.includes(code)) list.push(code);
    }
    prons.set(m[1], list);
  }
  for (const [w, p] of Object.entries(loan.pronunciations as Record<string, string>)) prons.set(w, [encode(p.split(' '))]);

  // Words in order of how common SCOWL says they are, then alphabetically.
  const final = scowlFolder();
  const order: string[] = [];
  const seen = new Set<string>();
  const add = (w: string) => {
    if (!seen.has(w) && prons.has(w)) {
      seen.add(w);
      order.push(w);
    }
  };
  // Trusted loanwords first (whatever their SCOWL size), so they win a tie.
  for (const w of loan.trusted) {
    if (!prons.has(w)) throw new Error(`trusted word "${w}" has no pronunciation (add it to pronunciations)`);
    add(w);
  }
  for (const level of LEVELS) {
    const words = new Set<string>();
    for (const list of ['english-words', 'american-words']) {
      const text = readFileSync(join(final, `${list}.${level}`), 'latin1');
      for (const w of text.split(/\r?\n/)) if (/^[a-z]{2,}$/.test(w)) words.add(w);
    }
    [...words].sort().forEach(add);
  }
  const lines = order.map((w) => [w, ...(prons.get(w) as string[])].join(' '));
  // Where each SCOWL size ends in the list (the trusted words come first, as size 0).
  const levels: Record<string, number> = {};
  levels['0'] = loan.trusted.filter((w, i, a) => a.indexOf(w) === i).length;
  {
    let count = levels['0'];
    const seen2 = new Set(loan.trusted);
    for (const level of LEVELS) {
      const words = new Set<string>();
      for (const list of ['english-words', 'american-words']) {
        const text = readFileSync(join(final, `${list}.${level}`), 'latin1');
        for (const w of text.split(/\r?\n/)) if (/^[a-z]{2,}$/.test(w) && prons.has(w) && !seen2.has(w)) words.add(w);
      }
      for (const w of words) seen2.add(w);
      count += words.size;
      levels[String(level)] = count;
    }
    if (count !== lines.length) throw new Error(`level ends ${count} != ${lines.length}`);
  }
  const out = {
    about:
      "v0.37.1 round 5 (ADR-0060): English words and their pronunciations for the Hindi romanizer's loanword matcher, most common first. Generated by scripts/romanize-words.ts from the CMU Pronouncing Dictionary (BSD-2-Clause style, Carnegie Mellon University) and SCOWL 2020.12.07 sizes 10-35 (Kevin Atkinson, permissive); both licences are in scripts/licences/upstream/. Do not edit by hand. Each entry: 'word code [code]', one letter per phoneme (see CODE in the script).",
    levels,
    words: lines,
  };
  writeFileSync(OUT, JSON.stringify(out, null, 0).replace('"words":[', '"words":[\n').replace(/","/g, '",\n"') + '\n');
  void encode;
  console.log(`wrote ${OUT}: ${lines.length} words`);
}
