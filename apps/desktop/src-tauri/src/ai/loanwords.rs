//! v0.37.1 round 5 (ADR-0060, the user's decision of 2026-12-12): English words spoken inside
//! Hindi, written back in English when a transcript is shown in Latin letters ("लॉयर" →
//! "lawyer", "चैट जीपीटी" → "ChatGPT"). The stored original is never touched.
//!
//! The Rust copy of `packages/shared/src/romanize-loanwords.ts`, reading the same data at
//! compile time: `hi-loanwords.json` (sounds, phoneme spellings, the curated table, the Hindi
//! guard, acronyms, phrases, thresholds) and `en-words.json` (English words with CMU
//! pronunciations, most common first). `romanize-parity.json` and `romanize-memo-parity.json`
//! pin that both copies write the same text. Layers, in order: the curated table, the Hindi
//! guard (and Hindi plural endings), acronyms spelled in English letter names, and the phonetic
//! match of the word's sounds against each English word sharing its consonant skeleton.

use super::romanize::{delete_schwas, normalize_devanagari, parse};
use regex::Regex;
use serde::Deserialize;
use std::collections::{HashMap, HashSet};
use std::sync::OnceLock;

const LOANWORDS_JSON: &str = include_str!("../../../../../packages/shared/romanize/hi-loanwords.json");
const EN_WORDS_JSON: &str = include_str!("../../../../../packages/shared/romanize/en-words.json");
// Round 7 (review S2): common Hindi words (FrequencyWords, CC BY-SA 4.0), never matched to an
// English sound-alike without strong evidence.
const FREQUENT_JSON: &str = include_str!("../../../../../packages/shared/romanize/hi-frequent.json");

const INHERENT: char = 'a';
const SILENT: char = '_';
const VIRAMA_S: &str = "\u{094D}\u{0938}";

#[derive(Deserialize)]
struct SoundsFile {
    consonants: HashMap<String, String>,
    vowels: HashMap<String, String>,
    matras: HashMap<String, String>,
}

#[derive(Deserialize, Clone, Copy)]
#[serde(rename_all = "camelCase")]
struct FrequentGuard {
    except_trusted: bool,
    except_marked: bool,
    except_strong_at_least: usize,
}

/// Round 13: the near match's settings (`near` in the JSON; see `near_match`).
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct NearFile {
    vowel_cost: u32,
    final_drop_cost: u32,
    english_vowels: String,
    hindi_vowels: String,
    final_drop: String,
    min_strong: usize,
    min_strong_vowel: usize,
    max_cost: Vec<(usize, u32)>,
    max_level: u32,
}

struct Near {
    vowel_cost: u32,
    final_drop_cost: u32,
    english_vowels: HashSet<char>,
    hindi_vowels: HashSet<char>,
    final_drop: HashSet<char>,
    min_strong: usize,
    min_strong_vowel: usize,
    max_cost: Vec<(usize, u32)>,
    max_level: u32,
}

/// `NearMode`: which near edits an alignment may make — none (layer 4), a dropped final t or d,
/// or that and vowel changes.
#[derive(Clone, Copy, PartialEq, Eq)]
pub enum NearMode {
    Off,
    Drop,
    All,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct LoanFile {
    frequent_guard: FrequentGuard,
    near: NearFile,
    latin_phrases: Vec<(String, String, String)>,
    sounds: SoundsFile,
    phonemes: HashMap<String, Vec<(String, u32)>>,
    keys: HashMap<String, String>,
    strong: String,
    glide_after: String,
    hindi_endings: Vec<String>,
    markers: Vec<String>,
    max_cost: Vec<(usize, u32)>,
    max_cost_short_trusted: u32,
    max_level: Vec<(usize, u32)>,
    gemination_cost: u32,
    schwa_cost: u32,
    min_strong: usize,
    min_strong_with_marker: usize,
    min_strong_trusted: usize,
    trusted: Vec<String>,
    words: HashMap<String, String>,
    phrases: Vec<(String, String)>,
    letters: HashMap<String, String>,
    acronyms: Vec<String>,
    hindi: Vec<String>,
}

#[derive(Deserialize)]
struct EnFile {
    levels: HashMap<String, usize>,
    words: Vec<String>,
}

struct Phrase {
    words: Vec<String>,
    output: String,
}

struct Data {
    frequent_guard: FrequentGuard,
    near: Near,
    /// Round 13: (Latin word, output) by normalised Devanagari word, in the file's order.
    latin_phrases: HashMap<String, Vec<(String, String)>>,
    consonants: HashMap<String, String>,
    vowel_signs: HashMap<char, String>,
    phonemes: HashMap<char, Vec<(Vec<char>, u32)>>,
    keys: HashMap<char, char>,
    strong: HashSet<char>,
    glide_after: HashSet<char>,
    hindi_endings: Vec<String>,
    markers: Vec<String>,
    max_cost: Vec<(usize, u32)>,
    max_cost_short_trusted: u32,
    max_level: Vec<(usize, u32)>,
    gemination_cost: u32,
    schwa_cost: u32,
    min_strong: usize,
    min_strong_with_marker: usize,
    min_strong_trusted: usize,
    trusted: HashSet<String>,
    curated: HashMap<String, String>,
    hindi: HashSet<String>,
    acronyms: HashMap<String, String>,
    /// Letter names, longest first, then in code-point order (as the TypeScript copy sorts).
    letters: Vec<(String, String)>,
    /// Phrases by first word, longest first, equal lengths in the file's order.
    phrases: HashMap<String, Vec<Phrase>>,
}

fn first_char(s: &str) -> char {
    s.chars().next().unwrap_or('\0')
}

fn data() -> &'static Data {
    static DATA: OnceLock<Data> = OnceLock::new();
    DATA.get_or_init(|| {
        let f: LoanFile = serde_json::from_str(LOANWORDS_JSON).expect("hi-loanwords.json is valid");
        let norm_map = |m: HashMap<String, String>| -> HashMap<String, String> {
            m.into_iter().map(|(k, v)| (normalize_devanagari(&k), v)).collect()
        };
        let mut vowel_signs = HashMap::new();
        for (k, v) in f.sounds.vowels.into_iter().chain(f.sounds.matras) {
            vowel_signs.insert(first_char(&normalize_devanagari(&k)), v);
        }
        let mut letters: Vec<(String, String)> = norm_map(f.letters).into_iter().collect();
        letters.sort_by(|a, b| b.0.chars().count().cmp(&a.0.chars().count()).then_with(|| a.0.cmp(&b.0)));
        let mut all: Vec<(usize, Phrase)> = f
            .phrases
            .into_iter()
            .enumerate()
            .map(|(i, (hi, output))| (i, Phrase { words: hi.split(' ').map(normalize_devanagari).collect(), output }))
            .collect();
        all.sort_by(|a, b| b.1.words.len().cmp(&a.1.words.len()).then(a.0.cmp(&b.0)));
        let mut phrases: HashMap<String, Vec<Phrase>> = HashMap::new();
        for (_, p) in all {
            phrases.entry(p.words[0].clone()).or_default().push(p);
        }
        let mut latin_phrases: HashMap<String, Vec<(String, String)>> = HashMap::new();
        for (hi, latin, output) in f.latin_phrases {
            latin_phrases.entry(normalize_devanagari(&hi)).or_default().push((latin, output));
        }
        let n = f.near;
        Data {
            frequent_guard: f.frequent_guard,
            near: Near {
                vowel_cost: n.vowel_cost,
                final_drop_cost: n.final_drop_cost,
                english_vowels: n.english_vowels.chars().collect(),
                hindi_vowels: n.hindi_vowels.chars().collect(),
                final_drop: n.final_drop.chars().collect(),
                min_strong: n.min_strong,
                min_strong_vowel: n.min_strong_vowel,
                max_cost: n.max_cost,
                max_level: n.max_level,
            },
            latin_phrases,
            consonants: norm_map(f.sounds.consonants),
            vowel_signs,
            phonemes: f
                .phonemes
                .into_iter()
                .map(|(k, alts)| (first_char(&k), alts.into_iter().map(|(a, c)| (a.chars().collect(), c)).collect()))
                .collect(),
            keys: f.keys.into_iter().map(|(k, v)| (first_char(&k), first_char(&v))).collect(),
            strong: f.strong.chars().collect(),
            glide_after: f.glide_after.chars().collect(),
            hindi_endings: f.hindi_endings.iter().map(|e| normalize_devanagari(e)).collect(),
            markers: f.markers,
            max_cost: f.max_cost,
            max_cost_short_trusted: f.max_cost_short_trusted,
            max_level: f.max_level,
            gemination_cost: f.gemination_cost,
            schwa_cost: f.schwa_cost,
            min_strong: f.min_strong,
            min_strong_with_marker: f.min_strong_with_marker,
            min_strong_trusted: f.min_strong_trusted,
            trusted: f.trusted.into_iter().collect(),
            curated: norm_map(f.words),
            hindi: f.hindi.iter().map(|h| normalize_devanagari(h)).collect(),
            acronyms: f.acronyms.into_iter().map(|a| (a.to_uppercase(), a)).collect(),
            letters,
            phrases,
        }
    })
}

/// `devanagariSounds`: one symbol per sound, read with the romanizer's own units and schwa
/// rules; `a` for an inherent vowel Hindi says, `_` for one it leaves silent.
pub fn devanagari_sounds(word: &str) -> Vec<char> {
    let d = data();
    let mut units = parse(word);
    delete_schwas(&mut units);
    let mut out = Vec::new();
    for (i, u) in units.iter().enumerate() {
        if let Some(c) = &u.c {
            if let Some(s) = d.consonants.get(c) {
                out.extend(s.chars());
            }
        }
        if u.inherent {
            // A consonant's own "a" before a vowel letter is not said ("सेटअप" is set-up).
            let before_vowel_letter = units.get(i + 1).is_some_and(|n| n.c.is_none() && n.raw.is_some());
            out.push(if u.v.is_none() || before_vowel_letter { SILENT } else { INHERENT });
        } else if let Some(r) = u.raw {
            if let Some(s) = d.vowel_signs.get(&r) {
                out.extend(s.chars());
            }
        }
        if u.nasal.is_some() {
            out.push('N');
        }
    }
    out
}

fn skeleton(symbols: impl IntoIterator<Item = char>) -> String {
    let d = data();
    let mut out = String::new();
    for s in symbols {
        if let Some(&k) = d.keys.get(&s) {
            if !out.ends_with(k) {
                out.push(k);
            }
        }
    }
    out
}

fn pronunciation_skeleton(code: &[char]) -> String {
    let d = data();
    skeleton(code.iter().flat_map(|p| d.phonemes[p][0].0.iter().copied()))
}

fn spelled_at(sounds: &[char], i: usize, alt: &[char]) -> bool {
    i + alt.len() <= sounds.len()
        && alt.iter().enumerate().all(|(k, &a)| sounds[i + k] == a || (sounds[i + k] == SILENT && a == INHERENT))
}

const INF: u32 = u32::MAX / 2;

/// `alignmentCost`: the cheapest alignment of a word's sounds with a pronunciation, or `INF`.
pub fn alignment_cost(sounds: &[char], code: &[char]) -> u32 {
    alignment_cost_near(sounds, code, NearMode::Off)
}

/// `alignmentCost(sounds, code, near)`: round 13's near edits too (see `near_match`).
pub fn alignment_cost_near(sounds: &[char], code: &[char], near: NearMode) -> u32 {
    let d = data();
    let (n, m) = (sounds.len(), code.len());
    let w = m + 1;
    let mut cost = vec![INF; (n + 1) * w];
    cost[0] = 0;
    for i in 0..=n {
        for j in 0..=m {
            let c = cost[i * w + j];
            if c >= INF {
                continue;
            }
            if near != NearMode::Off && j < m {
                // An English vowel heard as another vowel, and a final t or d left unsaid.
                // Consonants still have to match exactly.
                if near == NearMode::All
                    && d.near.english_vowels.contains(&code[j])
                    && i < n
                    && d.near.hindi_vowels.contains(&sounds[i])
                {
                    let t = &mut cost[(i + 1) * w + j + 1];
                    *t = (*t).min(c + d.near.vowel_cost);
                }
                // The dropped t or d must close a consonant cluster ("klain(t)").
                let cluster = j > 0 && !d.near.english_vowels.contains(&code[j - 1]) && code[j - 1] != 'R';
                if j + 1 == m && cluster && d.near.final_drop.contains(&code[j]) {
                    let t = &mut cost[i * w + j + 1];
                    *t = (*t).min(c + d.near.final_drop_cost);
                }
            }
            if i < n {
                let skip = match sounds[i] {
                    SILENT => Some(0),
                    INHERENT => Some(d.schwa_cost),
                    _ => None,
                };
                if let Some(s) = skip {
                    let t = &mut cost[(i + 1) * w + j];
                    *t = (*t).min(c + s);
                }
                if sounds[i] == 'y' && i > 0 && d.glide_after.contains(&sounds[i - 1]) {
                    let t = &mut cost[(i + 1) * w + j];
                    *t = (*t).min(c);
                }
                if i > 0 && d.strong.contains(&sounds[i]) && sounds[i] == sounds[i - 1] {
                    let t = &mut cost[(i + 1) * w + j];
                    *t = (*t).min(c + d.gemination_cost);
                }
            }
            if j < m {
                for (alt, ac) in &d.phonemes[&code[j]] {
                    if alt.is_empty() && (j == 0 || j + 1 == m) {
                        continue;
                    }
                    if spelled_at(sounds, i, alt) {
                        let t = &mut cost[(i + alt.len()) * w + j + 1];
                        *t = (*t).min(c + ac);
                    }
                }
            }
        }
    }
    cost[n * w + m]
}

struct Lexicon {
    words: Vec<String>,
    prons: Vec<Vec<Vec<char>>>,
    by_skeleton: HashMap<String, Vec<usize>>,
    /// (SCOWL size, end index), by end.
    level_ends: Vec<(u32, usize)>,
}

fn lexicon() -> &'static Lexicon {
    static LEXICON: OnceLock<Lexicon> = OnceLock::new();
    LEXICON.get_or_init(|| {
        let f: EnFile = serde_json::from_str(EN_WORDS_JSON).expect("en-words.json is valid");
        let mut words = Vec::with_capacity(f.words.len());
        let mut prons = Vec::with_capacity(f.words.len());
        let mut by_skeleton: HashMap<String, Vec<usize>> = HashMap::new();
        for line in &f.words {
            let mut parts = line.split(' ');
            let word = parts.next().unwrap_or_default().to_string();
            let codes: Vec<Vec<char>> = parts.map(|c| c.chars().collect()).collect();
            let idx = words.len();
            let mut seen = HashSet::new();
            for code in &codes {
                let key = pronunciation_skeleton(code);
                if seen.insert(key.clone()) {
                    by_skeleton.entry(key).or_default().push(idx);
                }
            }
            words.push(word);
            prons.push(codes);
        }
        let mut level_ends: Vec<(u32, usize)> =
            f.levels.into_iter().map(|(l, end)| (l.parse().unwrap_or(u32::MAX), end)).collect();
        level_ends.sort_by_key(|&(_, end)| end);
        Lexicon { words, prons, by_skeleton, level_ends }
    })
}

fn level_of(idx: usize) -> u32 {
    lexicon().level_ends.iter().find(|&&(_, end)| idx < end).map(|&(l, _)| l).unwrap_or(u32::MAX)
}

fn by_strong(table: &[(usize, u32)], strong: usize, fallback: u32) -> u32 {
    table.iter().filter(|&&(min, _)| strong >= min).map(|&(_, v)| v).next_back().unwrap_or(fallback)
}

/// `isFrequentHindi`: a common Hindi word (`hi-frequent.json`).
pub fn is_frequent_hindi(word: &str) -> bool {
    static FREQUENT: OnceLock<HashSet<String>> = OnceLock::new();
    FREQUENT
        .get_or_init(|| {
            #[derive(Deserialize)]
            struct Frequent {
                words: Vec<String>,
            }
            let f: Frequent = serde_json::from_str(FREQUENT_JSON).expect("hi-frequent.json is valid");
            f.words.into_iter().collect()
        })
        .contains(word)
}

/// `frequentGuarded`: a common Hindi word is not matched to an English sound-alike unless the
/// English word is trusted, the spelling has an English-only vowel sign, or the word is long.
fn frequent_guarded(word: &str, trusted: bool, marked: bool, strong: usize) -> bool {
    let g = data().frequent_guard;
    if !is_frequent_hindi(word) || (g.except_trusted && trusted) || (g.except_marked && marked) {
        return false;
    }
    strong < g.except_strong_at_least
}

/// `phoneticMatch`: the English word a Devanagari word spells out, if one matches well enough.
pub fn phonetic_match(word: &str) -> Option<String> {
    let d = data();
    let sounds = devanagari_sounds(word);
    let mut strong = 0;
    let mut previous = '\0';
    for &s in &sounds {
        if d.strong.contains(&s) && s != previous {
            strong += 1;
        }
        previous = s;
    }
    let marked = d.markers.iter().any(|m| word.contains(m.as_str()));
    let lex = lexicon();
    let candidates = lex.by_skeleton.get(&skeleton(sounds.iter().copied()))?;
    let mut best: Option<(u32, u8, usize)> = None;
    for &idx in candidates {
        let english = &lex.words[idx];
        let trusted = d.trusted.contains(english);
        if frequent_guarded(word, trusted, marked, strong) {
            continue;
        }
        let need = if trusted {
            d.min_strong_trusted
        } else if marked {
            d.min_strong_with_marker
        } else {
            d.min_strong
        };
        if strong < need {
            continue;
        }
        let cost = lex.prons[idx].iter().map(|code| alignment_cost(&sounds, code)).min().unwrap_or(INF);
        if cost > by_strong(&d.max_cost, strong, if trusted { d.max_cost_short_trusted } else { 0 }) {
            continue;
        }
        if !trusted && level_of(idx) > by_strong(&d.max_level, strong, d.max_level[0].1) {
            continue;
        }
        let rank = (cost, u8::from(!trusted), idx);
        if best.is_none_or(|b| rank < b) {
            best = Some(rank);
        }
    }
    best.map(|(_, _, idx)| lex.words[idx].clone())
}

/// `nearMatch` (round 13, layer 5): an English word the recognizer spelled loosely ("क्लाइन"
/// client, "रिक्वार्मेंट्स" requirements), tried only when layers 1–4 found nothing. Never a
/// common Hindi word; see `near_candidate` for the rest of the rule.
pub fn near_match(word: &str) -> Option<String> {
    if is_frequent_hindi(word) {
        return None;
    }
    near_candidate(word)
}

/// `nearCandidate`: the near match without the common-Hindi-word guard. At least
/// `near.minStrong` strong consonants (vowel changes need `near.minStrongVowel`), a cost within
/// `near.maxCost`, an English word that is trusted or at most SCOWL size `near.maxLevel`, and
/// exactly one English word at the best cost.
pub fn near_candidate(word: &str) -> Option<String> {
    let d = data();
    let sounds = devanagari_sounds(word);
    let mut strong = 0;
    let mut previous = '\0';
    for &s in &sounds {
        if d.strong.contains(&s) && s != previous {
            strong += 1;
        }
        previous = s;
    }
    if strong < d.near.min_strong {
        return None;
    }
    let limit = d.near.max_cost.iter().filter(|&&(min, _)| strong >= min).map(|&(_, v)| v).next_back()?;
    let mode = if strong >= d.near.min_strong_vowel { NearMode::All } else { NearMode::Drop };
    let lex = lexicon();
    let key = skeleton(sounds.iter().copied());
    // A dropped final t or d is missing from the word's skeleton too.
    let mut keys = vec![key.clone()];
    let mut drops: Vec<char> = d.near.final_drop.iter().copied().collect();
    drops.sort_unstable();
    for p in drops {
        if let Some(&k) = d.phonemes.get(&p).and_then(|alts| alts[0].0.first()).and_then(|s| d.keys.get(s)) {
            let extended = format!("{key}{k}");
            if !key.ends_with(k) && !keys.contains(&extended) {
                keys.push(extended);
            }
        }
    }
    let mut best_cost = INF;
    let mut best_words: HashSet<&str> = HashSet::new();
    for k in &keys {
        for &idx in lex.by_skeleton.get(k).map(Vec::as_slice).unwrap_or(&[]) {
            let english = lex.words[idx].as_str();
            if !d.trusted.contains(english) && level_of(idx) > d.near.max_level {
                continue;
            }
            let cost = lex.prons[idx].iter().map(|code| alignment_cost_near(&sounds, code, mode)).min().unwrap_or(INF);
            if cost > limit || cost > best_cost {
                continue;
            }
            if cost < best_cost {
                best_cost = cost;
                best_words.clear();
            }
            best_words.insert(english);
        }
    }
    if best_words.len() == 1 {
        best_words.into_iter().next().map(str::to_string)
    } else {
        None
    }
}

/// A Unicode letter, mark or number, matching the TypeScript phrase and correction boundaries.
pub(super) fn is_word_character(ch: char) -> bool {
    static WORD_CHARACTER: OnceLock<Regex> = OnceLock::new();
    if ch.is_ascii() {
        return ch.is_ascii_alphanumeric();
    }
    WORD_CHARACTER
        .get_or_init(|| Regex::new(r"[\p{L}\p{M}\p{N}]").expect("valid Unicode word categories"))
        .is_match(ch.encode_utf8(&mut [0; 4]))
}

/// `latinPhraseAt` (round 13): a phrase of the normalised Devanagari `word` and the Latin word
/// after it ("चाट GPT" → "ChatGPT"). If `after` ends at the Latin word, check the next
/// Devanagari word too. Returns the phrase and how many bytes of `after` it consumes.
pub fn latin_phrase_at(word: &str, after: &str, next_devanagari_word: &str) -> Option<(String, usize)> {
    let list = data().latin_phrases.get(word)?;
    list.iter().find_map(|(latin, output)| {
        let end = 1 + latin.len();
        let fits = after.starts_with(' ')
            && after.get(1..end).is_some_and(|s| s.eq_ignore_ascii_case(latin))
            && !after[end..]
                .chars()
                .next()
                .or_else(|| next_devanagari_word.chars().next())
                .is_some_and(is_word_character);
        fits.then(|| (output.clone(), end))
    })
}

/// `acronymFor`: a word made only of English letter names that spell a known acronym.
pub fn acronym_for(word: &str) -> Option<String> {
    fn found(d: &Data, word: &str, i: usize, acc: &str) -> Option<String> {
        if i == word.len() {
            return if acc.len() >= 2 { d.acronyms.get(acc).cloned() } else { None };
        }
        for (name, letter) in &d.letters {
            if word[i..].starts_with(name.as_str()) {
                if let Some(r) = found(d, word, i + name.len(), &format!("{acc}{letter}")) {
                    return Some(r);
                }
            }
        }
        None
    }
    found(data(), word, 0, "")
}

/// `loanwordFor`: layers 1–5 for one normalised Devanagari word.
pub fn loanword_for(word: &str) -> Option<String> {
    let d = data();
    if let Some(c) = d.curated.get(word) {
        return Some(c.clone());
    }
    if let Some(stem) = word.strip_suffix(VIRAMA_S) {
        if let Some(c) = d.curated.get(stem) {
            return Some(format!("{c}s"));
        }
    }
    if d.hindi.contains(word) || d.hindi_endings.iter().any(|e| word.ends_with(e.as_str())) {
        return None;
    }
    acronym_for(word).or_else(|| phonetic_match(word)).or_else(|| near_match(word))
}

/// `phraseAt`: a phrase starting at `words[i]` (normalised Devanagari words, in order): how many
/// words it takes and the English it is written as.
pub fn phrase_at(words: &[String], i: usize) -> Option<(usize, String)> {
    let list = data().phrases.get(words.get(i)?)?;
    list.iter()
        .find(|p| i + p.words.len() <= words.len() && p.words.iter().enumerate().all(|(k, w)| &words[i + k] == w))
        .map(|p| (p.words.len(), p.output.clone()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ai::romanize::{learn_romanizations, romanize_hindi, romanize_hindi_with, Overrides};

    const MEMO: &str = "तो ये एक टेस्ट मेमो है और टेस्टर एक्ट के लिए एंड आज मेरी एक क्लाइंट कॉल हुई एक लॉयर के साथ जो एक एप बिल्ड करवाना चाहती है किताबों के लिए एंड उसने हमको अपना पूरा सेटअप ही दे दिया सारी रिक्वायरमेंट्स डिटेल्स सब कुछ और जब हमने ये चैट जीपीटी में डाला तो एक रफ कोर्ट जो मुझे मिला वो था दो से पांच दिन";

    #[test]
    fn v0_37_1_round5_the_phone_memo_shows_english_words_in_english() {
        assert_eq!(
            romanize_hindi(MEMO),
            "toh ye ek test memo hai aur Tesseract ke liye and aaj meri ek client call hui ek lawyer ke saath jo ek app build karwana chahti hai kitabon ke liye and usne humko apna pura setup hi de diya sari requirements details sab kuchh aur jab humne ye ChatGPT mein dala toh ek rough court jo mujhe mila wo tha do se paanch din"
        );
    }

    /// Round 13: the device memo of 2026-12-16 (F3), as the recognizer wrote it.
    const ROUND13_MEMO: &str =
        "अभी चाट GPT खोलो मुझे कल क्लाइन कॉल का सेट अप करना है और लॉयर ने रिक्वार्मेंट्स भेजी हैं";

    #[test]
    fn v0_37_1_round13_loosely_spelled_english_words_come_out_in_english() {
        assert_eq!(
            romanize_hindi(ROUND13_MEMO),
            "abhi ChatGPT kholo mujhe kal client call ka setup karna hai aur lawyer ne requirements bheji hain"
        );
        assert_eq!(near_match(&normalize_devanagari("क्लाइन")).as_deref(), Some("client"));
        assert_eq!(near_match(&normalize_devanagari("रिक्वार्मेंट्स")).as_deref(), Some("requirements"));
        assert_eq!(latin_phrase_at(&normalize_devanagari("चाट"), " gpt kholo", ""), Some(("ChatGPT".to_string(), 4)));
        assert_eq!(latin_phrase_at(&normalize_devanagari("चाट"), " GPTs", ""), None);
        assert_eq!(romanize_hindi("चाट GPT, फिर चाट  GPT और चाट GPT4"), "ChatGPT, phir chaat  GPT aur chaat GPT4");
        assert!(learn_romanizations("अभी चाट GPT खोलो", "Abhi ChatGPT kholo na", &Overrides::new()).is_empty());
    }

    #[test]
    fn v0_37_1_round13_real_hindi_words_never_change() {
        for w in [
            "करें", "करों", "करेन", "कर्ण", "करुँ", "इंसान", "अर्जुन", "सबसे", "प्रेयसी", "मार्को", "चाट", "सेट", "अप", "कल",
            "बस", "मैथ्स", "कलंक", "बिंदु", "संतान", "मकान", "किसान", "जवान", "पठान",
        ] {
            assert_eq!(near_match(&normalize_devanagari(w)), None, "{w} must stay Hindi");
        }
        // The common-word guard is what keeps these Hindi.
        assert_eq!(near_candidate(&normalize_devanagari("इंसान")).as_deref(), Some("innocent"));
        assert_eq!(romanize_hindi("इंसान अर्जुन करें"), "insan arjun karen");
        assert_eq!(near_candidate(&normalize_devanagari("मैथ्स")), None, "a short word keeps its vowel");
        assert_eq!(romanize_hindi("चाट खाओ, सेट करो, अप जाओ"), "chaat khao, set karo, ap jao");
    }

    #[test]
    fn v0_37_1_round7_common_hindi_words_stay_hindi() {
        // Review S2's sentences.
        assert_eq!(romanize_hindi("मैंने कलम उठाई"), "maine kalam uthai");
        assert_eq!(romanize_hindi("वह निडर है"), "woh nidar hai");
        assert_eq!(romanize_hindi("मैंने मटर खरीदे"), "maine matar kharide");
        assert!(is_frequent_hindi(&normalize_devanagari("कलम")));
        // A trusted loanword in the list still reads as English.
        assert_eq!(romanize_hindi("फोन"), "phone");
    }

    #[test]
    fn v0_37_1_round8_marked_vowel_loanwords_get_their_english_spelling() {
        // Review of round 7, finding 4: the ॉ exception let the phonetic matcher pick the wrong
        // English word for these common borrowings; the curated table now spells them.
        assert_eq!(romanize_hindi("कमीज़ का कॉलर साफ करो"), "kamiz ka collar saaf karo");
        assert_eq!(romanize_hindi("वह हॉस्टल में रहता है"), "woh hostel mein rahta hai");
        assert_eq!(romanize_hindi("स्क्रॉल करके नीचे जाओ"), "scroll karke niche jao");
        assert_eq!(loanword_for(&normalize_devanagari("वॉल्ट")).as_deref(), Some("vault"));
        assert_eq!(loanword_for(&normalize_devanagari("वॉन")).as_deref(), Some("Von"));
    }

    #[test]
    fn v0_37_1_round5_hindi_homographs_stay_hindi() {
        assert_eq!(romanize_hindi("है कल पर पुल मत बस थे तो मे में"), "hai kal par pul mat bas the toh me mein");
        // These need the guard: each sounds like a common English word.
        assert_eq!(romanize_hindi("आप सारी लेकर बाज़ार शेर जंगल"), "aap sari lekar bazar sher jangal");
        assert_eq!(loanword_for(&normalize_devanagari("वर्षों")), None);
        assert_eq!(loanword_for(&normalize_devanagari("आप")), None);
        assert_eq!(acronym_for(&normalize_devanagari("जीपीटी")).as_deref(), Some("GPT"));
        assert_eq!(acronym_for(&normalize_devanagari("बीवी")), None);
    }

    #[test]
    fn v0_37_1_round5_a_learned_spelling_wins_after_loanword_recognition() {
        let learned = learn_romanizations("लॉयर से बात की", "Loyer se baat ki", &Overrides::new());
        assert_eq!(learned, vec![(normalize_devanagari("लॉयर"), "loyer".to_string())]);
        let overrides: Overrides = learned.into_iter().collect();
        assert_eq!(romanize_hindi_with("लॉयर से बात की", &overrides), "loyer se baat ki");
        let jipiti: Overrides = [(normalize_devanagari("जीपीटी"), "jipiti".to_string())].into_iter().collect();
        assert_eq!(romanize_hindi_with("चैट जीपीटी में", &jipiti), "chat jipiti mein");
        assert!(learn_romanizations("हमने चैट जीपीटी में डाला", "Humne ChatGPT mein dala", &Overrides::new()).is_empty());
        // Without the phrase, "book" -> "Facebook" would be learned as a spelling of बुक.
        assert!(learn_romanizations("फेस बुक पर", "Facebook par", &Overrides::new()).is_empty());
        assert!(learn_romanizations("आई फोन लिया", "iPhone liya", &Overrides::new()).is_empty());
        assert_eq!(romanize_hindi("चैट\nजीपीटी"), "chat\nGPT");
    }
}
