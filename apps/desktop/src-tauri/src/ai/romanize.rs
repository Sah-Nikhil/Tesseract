//! v0.37.1 (ADR-0060, amended 2026-12-10): Hindi transcripts shown in Latin letters, with
//! Devanagari on request.
//!
//! The Rust copy of `packages/shared/src/hindi-script.ts`, reading the same rule table
//! (`packages/shared/romanize/hi-latin.json`) at compile time. The two must write exactly the
//! same text: `romanize-parity.json` holds what the TypeScript copy writes for every gold
//! sentence and edge case, and `v0_37_1_rust_romanizer_matches_the_typescript_one` checks this
//! copy against it. Change the rules in the JSON (or in both copies) and re-run
//! `bun run romanize:parity`.
//!
//! A voice memo whose recognizer text holds Devanagari keeps that text in
//! `objects.transcript_original` (`{ "text", "segments" }`); its `content` and
//! `transcript_segments` show it in the Vault's `hindiScript`. `rederive_one` / `rederive_all`
//! keep that true for every memo that follows the setting (an original, and not edited by hand),
//! without moving `modified_at` or `synced_at`: the phone runs the same rules on its own copy, so
//! a setting change never sends a rewritten memo through last-write-wins.

use super::cleanup::Clean;
use super::{loanwords, numbers};
use crate::models::TranscriptSegment;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::sync::OnceLock;

const RULES_JSON: &str = include_str!("../../../../../packages/shared/romanize/hi-latin.json");

/// The setting (`config.json` `hindiScript`), mirrored here as the column value.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HindiScript {
    Latin,
    Devanagari,
}

impl HindiScript {
    /// Anything but `"devanagari"` reads as Latin, the default.
    pub fn parse(raw: &str) -> HindiScript {
        if raw == "devanagari" {
            HindiScript::Devanagari
        } else {
            HindiScript::Latin
        }
    }
    pub fn as_str(self) -> &'static str {
        match self {
            HindiScript::Latin => "latin",
            HindiScript::Devanagari => "devanagari",
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RulesFile {
    consonants: HashMap<String, String>,
    vowels: HashMap<String, String>,
    matras: HashMap<String, String>,
    clusters: HashMap<String, String>,
    keep_final_a_after_cluster: Vec<String>,
    labials: Vec<String>,
    words: HashMap<String, String>,
}

struct Rules {
    consonants: HashMap<String, String>,
    vowels: HashMap<char, char>,
    matras: HashMap<char, char>,
    clusters: HashMap<String, String>,
    keep_final: HashSet<char>,
    labials: HashSet<char>,
    words: HashMap<String, String>,
}

fn first_char(s: &str) -> char {
    s.chars().next().unwrap_or('\0')
}

fn rules() -> &'static Rules {
    static RULES: OnceLock<Rules> = OnceLock::new();
    RULES.get_or_init(|| {
        let file: RulesFile = serde_json::from_str(RULES_JSON).expect("hi-latin.json is valid");
        Rules {
            consonants: file.consonants,
            vowels: file.vowels.into_iter().map(|(k, v)| (first_char(&k), first_char(&v))).collect(),
            matras: file.matras.into_iter().map(|(k, v)| (first_char(&k), first_char(&v))).collect(),
            clusters: file.clusters,
            keep_final: file.keep_final_a_after_cluster.iter().map(|s| first_char(s)).collect(),
            labials: file.labials.iter().map(|s| first_char(s)).collect(),
            words: file.words.into_iter().map(|(k, v)| (normalize_devanagari(&k), v)).collect(),
        }
    })
}

const NUKTA: char = '\u{093C}';
const VIRAMA: char = '\u{094D}';
const ANUSVARA: char = '\u{0902}';
const CANDRABINDU: char = '\u{0901}';
const VISARGA: char = '\u{0903}';

fn decompose(ch: char) -> Option<[char; 2]> {
    let base = match ch {
        '\u{0929}' => '\u{0928}',
        '\u{0931}' => '\u{0930}',
        '\u{0934}' => '\u{0933}',
        '\u{0958}' => '\u{0915}',
        '\u{0959}' => '\u{0916}',
        '\u{095A}' => '\u{0917}',
        '\u{095B}' => '\u{091C}',
        '\u{095C}' => '\u{0921}',
        '\u{095D}' => '\u{0922}',
        '\u{095E}' => '\u{092B}',
        '\u{095F}' => '\u{092F}',
        _ => return None,
    };
    Some([base, NUKTA])
}

/// `normalizeDevanagari`: nukta letters decomposed, joiners dropped, a repeated nasal kept once.
pub fn normalize_devanagari(word: &str) -> String {
    let mut out = String::with_capacity(word.len());
    for ch in word.chars() {
        if ch == '\u{200C}' || ch == '\u{200D}' {
            continue;
        }
        // Fix round 1 (S9): Om is the vowel O with a closing m, inside a word too ("omkar").
        let pieces: Vec<char> = if ch == '\u{0950}' {
            vec!['\u{0913}', '\u{092E}', VIRAMA]
        } else {
            match decompose(ch) {
                Some(p) => p.to_vec(),
                None => vec![ch],
            }
        };
        for p in pieces {
            let last = out.chars().last();
            if (p == ANUSVARA || p == CANDRABINDU) && (last == Some(ANUSVARA) || last == Some(CANDRABINDU)) {
                continue;
            }
            out.push(p);
        }
    }
    out
}

/// Whether the text holds any Devanagari.
pub fn has_devanagari(text: &str) -> bool {
    text.chars().any(|c| ('\u{0900}'..='\u{097F}').contains(&c))
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub(crate) enum Nasal {
    Anusvara,
    Candrabindu,
}

#[derive(Debug, Clone)]
pub(crate) struct Unit {
    pub(crate) c: Option<String>,
    pub(crate) v: Option<char>,
    pub(crate) inherent: bool,
    pub(crate) virama: bool,
    pub(crate) nasal: Option<Nasal>,
    pub(crate) visarga: bool,
    /// Round 5: the vowel sign or letter as written (ॉ and ो are both "o" to the rules, not to
    /// the loanword matcher); `None` for the inherent vowel.
    pub(crate) raw: Option<char>,
}

pub(crate) fn parse(word: &str) -> Vec<Unit> {
    let r = rules();
    let chars: Vec<char> = word.chars().collect();
    let mut units: Vec<Unit> = Vec::new();
    let mut i = 0;
    while i < chars.len() {
        let ch = chars[i];
        let one = ch.to_string();
        if r.consonants.contains_key(&one) {
            let mut c = one.clone();
            if chars.get(i + 1) == Some(&NUKTA) {
                let with = format!("{ch}{NUKTA}");
                if r.consonants.contains_key(&with) {
                    c = with;
                    i += 1;
                }
            }
            units.push(Unit { c: Some(c), v: Some('a'), inherent: true, virama: false, nasal: None, visarga: false, raw: None });
        } else if let Some(&m) = r.matras.get(&ch) {
            match units.last_mut() {
                Some(last) if last.c.is_some() && last.inherent && !last.virama => {
                    last.v = Some(m);
                    last.inherent = false;
                    last.raw = Some(ch);
                }
                _ => units.push(Unit { c: None, v: Some(m), inherent: false, virama: false, nasal: None, visarga: false, raw: Some(ch) }),
            }
        } else if let Some(&v) = r.vowels.get(&ch) {
            units.push(Unit { c: None, v: Some(v), inherent: false, virama: false, nasal: None, visarga: false, raw: Some(ch) });
        } else if ch == VIRAMA {
            if let Some(last) = units.last_mut() {
                if last.c.is_some() {
                    last.virama = true;
                    last.v = None;
                    last.inherent = false;
                }
            }
        } else if ch == ANUSVARA || ch == CANDRABINDU {
            if let Some(last) = units.last_mut() {
                last.nasal = Some(if ch == ANUSVARA { Nasal::Anusvara } else { Nasal::Candrabindu });
            }
        } else if ch == VISARGA {
            if let Some(last) = units.last_mut() {
                last.visarga = true;
            }
        }
        i += 1;
    }
    units
}

fn droppable(u: &Unit) -> bool {
    u.c.is_some() && u.inherent && u.v == Some('a') && u.nasal.is_none() && !u.visarga
}

pub(crate) fn delete_schwas(units: &mut [Unit]) {
    let r = rules();
    let n = units.len();
    if n > 1 && droppable(&units[n - 1]) {
        let base = first_char(units[n - 1].c.as_deref().unwrap_or(""));
        let prev = &units[n - 2];
        let keep = (prev.virama && r.keep_final.contains(&base))
            || (base == 'य' && matches!(prev.v, Some('i') | Some('I')));
        if !keep {
            units[n - 1].v = None;
        }
    }
    if n >= 3 {
        for i in (1..=n - 2).rev() {
            if !droppable(&units[i]) {
                continue;
            }
            if units[i - 1].v.is_none() {
                continue;
            }
            if units[i + 1].c.is_none() || units[i + 1].v.is_none() {
                continue;
            }
            units[i].v = None;
        }
    }
}

fn consonant_latin(units: &[Unit], i: usize) -> String {
    let r = rules();
    let u = &units[i];
    let c = u.c.as_deref().unwrap_or("");
    let prev = if i > 0 { units.get(i - 1) } else { None };
    if c == "व" {
        if u.virama && i + 1 < units.len() {
            return "v".into();
        }
        if let Some(p) = prev {
            if p.virama && p.c.as_deref() == Some("र") {
                return "v".into();
            }
            if p.virama {
                return "w".into();
            }
        }
        return match u.v {
            None | Some('i') | Some('I') | Some('R') | Some('E') => "v".into(),
            _ => "w".into(),
        };
    }
    if c == "फ" && u.v.is_none() {
        return "f".into();
    }
    r.consonants.get(c).cloned().unwrap_or_default()
}

fn render(units: &[Unit]) -> String {
    let r = rules();
    let voiced = units.iter().filter(|u| u.v.is_some()).count();
    let mut out = String::new();
    let mut skip_consonant = false;
    for i in 0..units.len() {
        let u = &units[i];
        let next = units.get(i + 1);
        if let Some(c) = u.c.as_deref() {
            let cluster = match next {
                Some(nx) if u.virama => nx.c.as_deref().and_then(|nc| r.clusters.get(&format!("{c}{VIRAMA}{nc}"))),
                _ => None,
            };
            if let Some(cl) = cluster {
                out.push_str(cl);
                skip_consonant = true;
            } else if skip_consonant {
                skip_consonant = false;
            } else {
                out.push_str(&consonant_latin(units, i));
            }
        }
        if let Some(v) = u.v {
            let closed_mono = voiced == 1 && i + 1 < units.len();
            let after_vowel = i > 0 && units[i - 1].v.is_some();
            match v {
                'a' => out.push('a'),
                'A' => {
                    let doubled = if u.c.is_none() { i == 0 } else { closed_mono };
                    out.push_str(if doubled { "aa" } else { "a" });
                }
                'I' => out.push_str(if closed_mono { "ee" } else { "i" }),
                'U' => out.push_str(if closed_mono { "oo" } else { "u" }),
                'R' => out.push_str("ri"),
                'E' => out.push_str("ai"),
                'O' => out.push_str("au"),
                'e' => out.push_str(if u.c.is_none() && after_vowel { "ye" } else { "e" }),
                other => out.push(other),
            }
        }
        if let Some(nasal) = u.nasal {
            let labial_next = nasal == Nasal::Anusvara
                && next
                    .and_then(|nx| nx.c.as_deref())
                    .map(|nc| r.labials.contains(&first_char(nc)))
                    .unwrap_or(false);
            out.push(if labial_next { 'm' } else { 'n' });
        }
        if u.visarga {
            out.push('h');
        }
    }
    out
}

/// Round 3 (2026-12-12): personal romanizations, normalised Devanagari word → the user's Latin
/// spelling (`romanize_overrides`, learned from hand edits). `RomanizeOverrides` in TypeScript.
pub type Overrides = HashMap<String, String>;

/// v0.40: cities, states and countries in their usual English spelling.
fn places() -> &'static HashMap<String, String> {
    #[derive(serde::Deserialize)]
    struct Places {
        places: HashMap<String, String>,
    }
    static PLACES: OnceLock<HashMap<String, String>> = OnceLock::new();
    PLACES.get_or_init(|| {
        let raw: Places = serde_json::from_str(include_str!("../../../../../packages/shared/romanize/hi-places.json"))
            .expect("packages/shared/romanize/hi-places.json must parse");
        raw.places.into_iter().map(|(k, v)| (normalize_devanagari(&k), v)).collect()
    })
}

fn no_overrides() -> &'static Overrides {
    static EMPTY: OnceLock<Overrides> = OnceLock::new();
    EMPTY.get_or_init(HashMap::new)
}

/// One Devanagari word in Latin letters. The order (round 5, as in TypeScript): the user's
/// learned spelling, the word list, an English loanword (`loanwords::loanword_for`), the rules.
fn romanize_word(word: &str, overrides: &Overrides, with_loanwords: bool) -> String {
    let r = rules();
    let w = normalize_devanagari(word);
    if w.is_empty() {
        return String::new();
    }
    if let Some(personal) = overrides.get(&w) {
        return personal.clone();
    }
    if let Some(known) = r.words.get(&w) {
        return known.clone();
    }
    if let Some(stem) = w.strip_suffix("्स") {
        if let Some(known) = r.words.get(stem) {
            return format!("{known}s");
        }
    }
    if with_loanwords {
        if let Some(place) = places().get(&w) {
            return place.clone();
        }
        if let Some(english) = loanwords::loanword_for(&w) {
            return english;
        }
    }
    let mut units = parse(&w);
    delete_schwas(&mut units);
    render(&units)
}

/// A letter or sign that belongs to a word (the block minus its punctuation and digits).
fn is_word_char(c: char) -> bool {
    matches!(c, '\u{0900}'..='\u{0963}' | '\u{0971}'..='\u{097F}')
}

fn is_joiner(c: char) -> bool {
    c == '\u{200C}' || c == '\u{200D}'
}

/// `romanizeHindi`: only Devanagari changes; dandas become full stops, Devanagari digits ASCII.
pub fn romanize_hindi(text: &str) -> String {
    romanize_hindi_with(text, no_overrides())
}

/// Text between Hindi words: dandas become full stops, Devanagari digits ASCII ones.
fn convert_other(text: &str) -> String {
    text.chars()
        .map(|ch| match ch {
            '\u{0964}' | '\u{0965}' | '\u{0970}' => '.',
            '\u{0966}'..='\u{096F}' => char::from(b'0' + (ch as u32 - 0x0966) as u8),
            other => other,
        })
        .collect()
}

/// Round 5 (`phraseFits`): whether a phrase may join `norms[i..i + length]`: separated by spaces
/// only, and none of the words has a learned spelling (which wins, word by word).
fn phrase_fits(norms: &[String], separators: &[String], i: usize, length: usize, overrides: &Overrides) -> bool {
    (i..i + length).all(|k| {
        !overrides.contains_key(&norms[k])
            && (k == i || (!separators[k].is_empty() && separators[k].chars().all(|c| c == ' ')))
    })
}

/// `romanizeHindi(text, overrides)`.
pub fn romanize_hindi_with(text: &str, overrides: &Overrides) -> String {
    romanize_hindi_opts(text, overrides, true)
}

/// `romanizeHindi(text, overrides, { loanwords })`: `false` is the romanizer before round 5
/// (no loanwords, no phrases), which round 6's `represents` accepts from older peers.
pub fn romanize_hindi_opts(text: &str, overrides: &Overrides, with_loanwords: bool) -> String {
    if !has_devanagari(text) {
        return text.to_string();
    }
    // Fix round 1 (S8): a joiner belongs to a word only after a Devanagari letter; one in an
    // emoji sequence or a Persian word next to Hindi is copied as it is. Fix round 2 (NEW-3):
    // one that ends a Hindi word goes with it (`normalize_devanagari` drops it) rather than
    // leaking into the Latin text.
    let mut words: Vec<String> = Vec::new();
    // separators[k] is the text before words[k]; the last entry is the text after the last word.
    let mut separators: Vec<String> = Vec::new();
    let mut gap = String::new();
    let mut word = String::new();
    for ch in text.chars() {
        if is_word_char(ch) || (is_joiner(ch) && !word.is_empty()) {
            word.push(ch);
            continue;
        }
        if !word.is_empty() {
            separators.push(std::mem::take(&mut gap));
            words.push(std::mem::take(&mut word));
        }
        gap.push(ch);
    }
    if !word.is_empty() {
        separators.push(std::mem::take(&mut gap));
        words.push(word);
    }
    separators.push(gap);
    let norms: Vec<String> = words.iter().map(|w| normalize_devanagari(w)).collect();
    let mut out = String::with_capacity(text.len());
    let mut after_number = false;
    let mut k = 0;
    while k < words.len() {
        // v0.40: number words, one or several ("दो हज़ार छब्बीस" → "2026").
        let number = if with_loanwords {
            numbers::number_at(&norms, &separators, k, &|w| overrides.contains_key(w))
        } else {
            None
        };
        // Two numbers in a row are a list ("12, 13 ko"), which nobody says a comma in.
        let spaces = !separators[k].is_empty() && separators[k].chars().all(|c| c == ' ');
        if number.is_some() && after_number && spaces {
            out.push_str(", ");
        } else {
            out.push_str(&convert_other(&separators[k]));
        }
        after_number = number.is_some();
        if with_loanwords {
            if let Some((length, output)) = number {
                out.push_str(&output);
                k += length;
                continue;
            }
            // Round 5: several words that are one English name ("चैट जीपीटी" → "ChatGPT").
            if let Some((length, output)) = loanwords::phrase_at(&norms, k) {
                if phrase_fits(&norms, &separators, k, length, overrides) {
                    out.push_str(&output);
                    k += length;
                    continue;
                }
            }
            // Round 13: a word and the Latin word after it that are one English name ("चाट GPT"
            // → "ChatGPT"); the Latin word is taken out of the text that follows.
            if !overrides.contains_key(&norms[k]) {
                let next_word = words.get(k + 1).map_or("", String::as_str);
                if let Some((output, consumed)) = loanwords::latin_phrase_at(&norms[k], &separators[k + 1], next_word) {
                    out.push_str(&output);
                    separators[k + 1].drain(..consumed);
                    k += 1;
                    continue;
                }
            }
        }
        out.push_str(&romanize_word(&words[k], overrides, with_loanwords));
        k += 1;
    }
    out.push_str(&convert_other(&separators[words.len()]));
    out
}

/// The text in the chosen script, word by word (no capital: see `TranscriptOriginal::shown_with`).
pub fn shown_text_with(text: &str, script: HindiScript, overrides: &Overrides) -> String {
    match script {
        HindiScript::Latin => romanize_hindi_with(text, overrides),
        HindiScript::Devanagari => text.to_string(),
    }
}

/// Round 3 (2026-12-12): `capitalizeFirstLetter` — the first letter, if it is a lower-case Latin
/// letter, in upper case; any other first letter (Devanagari, an existing capital) leaves it.
pub fn capitalize_first_letter(text: &str) -> String {
    for (i, ch) in text.char_indices() {
        if ch.is_ascii_lowercase() {
            let mut out = String::with_capacity(text.len());
            out.push_str(&text[..i]);
            out.push(ch.to_ascii_uppercase());
            out.push_str(&text[i + ch.len_utf8()..]);
            return out;
        }
        if ch.is_alphabetic() {
            return text.to_string();
        }
    }
    text.to_string()
}

// --- Learning the user's Latin corrections (round 3) ---------------------------------

/// `LEARN_MAX_DISTANCE`: how far a correction may be from the romanizer's spelling.
pub const LEARN_MAX_DISTANCE: f64 = 0.5;

/// v0.40 (`capitalizeSentences`): a capital on the first letter after ".", "?" or "!" and a space.
/// `start` says whether this text begins a sentence, and then whether the next one will, so lines
/// can be done one by one.
pub fn capitalize_sentences(text: &str, start: &mut bool) -> String {
    let mut out = String::with_capacity(text.len());
    let mut mark = false;
    for ch in text.chars() {
        if ch.is_whitespace() {
            *start |= std::mem::take(&mut mark);
        } else if ch.is_alphanumeric() {
            out.push(if *start { ch.to_ascii_uppercase() } else { ch });
            (*start, mark) = (false, false);
            continue;
        } else {
            mark = matches!(ch, '.' | '?' | '!');
        }
        out.push(ch);
    }
    *start |= mark;
    out
}

fn core(token: &str) -> &str {
    token.trim_matches(|c: char| !loanwords::is_word_character(c))
}

fn is_devanagari_word(s: &str) -> bool {
    !s.is_empty() && s.chars().all(|c| is_word_char(c) || is_joiner(c))
}

fn is_latin_word(s: &str) -> bool {
    let mut chars = s.chars();
    matches!(chars.next(), Some(c) if c.is_ascii_alphabetic())
        && chars.all(|c| c.is_ascii_alphabetic() || c == '\'' || c == '\u{2019}' || c == '-')
}

fn edit_distance(a: &[char], b: &[char]) -> usize {
    let mut d: Vec<usize> = (0..=b.len()).collect();
    for i in 1..=a.len() {
        let mut prev = d[0];
        d[0] = i;
        for j in 1..=b.len() {
            let tmp = d[j];
            d[j] = (d[j] + 1).min(d[j - 1] + 1).min(prev + usize::from(a[i - 1] != b[j - 1]));
            prev = tmp;
        }
    }
    d[b.len()]
}

/// `correctionCandidates`: the one-for-one corrections a hand edit makes to a memo's Latin
/// transcript, as (normalised Devanagari word, the romanizer's spelling in lower case, the
/// user's spelling). Same rule and order as the TypeScript copy; `romanize-memo-parity.json`
/// pins both. Round 6: only candidates; nothing is learned without the user's yes.
pub fn correction_candidates(original: &str, edited: &str, overrides: &Overrides) -> Vec<(String, String, String)> {
    let orig: Vec<&str> = original.split_whitespace().collect();
    // Round 5: a phrase the romanizer joins ("चैट जीपीटी" → "ChatGPT") is one derived word from
    // several original words, so it is never learned as one word's spelling. The learning rule
    // itself is unchanged.
    let mut gaps: Vec<String> = vec![String::new()];
    {
        let trimmed = original.trim();
        let mut in_word = false;
        let mut gap = String::new();
        for ch in trimmed.chars() {
            if ch.is_whitespace() {
                gap.push(ch);
                in_word = false;
            } else {
                if !in_word && !gap.is_empty() {
                    gaps.push(std::mem::take(&mut gap));
                }
                in_word = true;
            }
        }
    }
    let norms: Vec<String> = orig
        .iter()
        .map(|o| if is_devanagari_word(core(o)) { normalize_devanagari(core(o)) } else { String::new() })
        .collect();
    let joins = |i: usize, length: usize| {
        (i..i + length).all(|k| {
            (k == i || orig[k].chars().next().is_some_and(is_word_char))
                && (k + 1 == i + length || orig[k].chars().last().is_some_and(|c| is_word_char(c) || is_joiner(c)))
        })
    };
    let mut derived: Vec<(String, Option<usize>)> = Vec::new();
    let mut i = 0;
    while i < orig.len() {
        if let Some((length, output)) = loanwords::phrase_at(&norms, i) {
            if phrase_fits(&norms, &gaps, i, length, overrides) && joins(i, length) {
                derived.push((output, None));
                i += length;
                continue;
            }
        }
        // Round 13: "चाट GPT" is one derived word too, from a Devanagari word and a Latin one.
        if i + 1 < orig.len()
            && !norms[i].is_empty()
            && !overrides.contains_key(&norms[i])
            && orig[i].chars().last().is_some_and(|c| is_word_char(c) || is_joiner(c))
        {
            let after = format!("{}{}", gaps[i + 1], orig[i + 1]);
            if let Some((output, consumed)) = loanwords::latin_phrase_at(&norms[i], &after, "") {
                if consumed == gaps[i + 1].len() + core(orig[i + 1]).len() {
                    derived.push((output, None));
                    i += 2;
                    continue;
                }
            }
        }
        let r = romanize_hindi_with(orig[i], overrides);
        let parts: Vec<&str> = r.split_whitespace().collect();
        let single = parts.len() == 1;
        for p in parts {
            derived.push((p.to_string(), if single { Some(i) } else { None }));
        }
        i += 1;
    }
    let edited: Vec<&str> = edited.split_whitespace().collect();
    // Round 6 (N-1): the memo's capital sits on the first token that holds a letter ("11 Baje …").
    let first_letter = edited.iter().position(|t| t.chars().any(char::is_alphabetic));
    // Round 6 (N-5): keys computed once, and the unchanged words at both ends left out.
    let dk: Vec<String> = derived.iter().map(|w| core(&w.0).to_lowercase()).collect();
    let ek: Vec<String> = edited.iter().map(|t| core(t).to_lowercase()).collect();
    let mut lo = 0;
    while lo < dk.len() && lo < ek.len() && dk[lo] == ek[lo] {
        lo += 1;
    }
    let (mut hi_d, mut hi_e) = (dk.len(), ek.len());
    while hi_d > lo && hi_e > lo && dk[hi_d - 1] == ek[hi_e - 1] {
        hi_d -= 1;
        hi_e -= 1;
    }
    let (n, m) = (hi_d - lo, hi_e - lo);
    let mut d = vec![vec![0usize; m + 1]; n + 1];
    for (i, row) in d.iter_mut().enumerate() {
        row[0] = i;
    }
    for (j, cell) in d[0].iter_mut().enumerate() {
        *cell = j;
    }
    for i in 1..=n {
        for j in 1..=m {
            let same = dk[lo + i - 1] == ek[lo + j - 1];
            d[i][j] = (d[i - 1][j] + 1).min(d[i][j - 1] + 1).min(d[i - 1][j - 1] + usize::from(!same));
        }
    }
    let mut learned: Vec<(String, String, String)> = Vec::new();
    let (mut i, mut j) = (n, m);
    while i > 0 && j > 0 {
        let (di, ej) = (lo + i - 1, lo + j - 1);
        let same = dk[di] == ek[ej];
        if d[i][j] == d[i - 1][j - 1] + usize::from(!same) {
            if !same {
                if let Some(from) = derived[di].1 {
                    let o = core(orig[from]);
                    let before = core(&derived[di].0).to_string();
                    let mut after = core(edited[ej]).to_string();
                    if is_devanagari_word(o) && is_latin_word(&after) {
                        // The memo's opening capital is the romanizer's, not the user's spelling.
                        if Some(ej) == first_letter {
                            let rest: String = after.chars().skip(1).collect();
                            if rest == rest.to_lowercase() {
                                let first: String = after.chars().take(1).collect::<String>().to_lowercase();
                                after = format!("{first}{rest}");
                            }
                        }
                        let (b, a): (Vec<char>, Vec<char>) =
                            (before.to_lowercase().chars().collect(), after.to_lowercase().chars().collect());
                        let dist = edit_distance(&b, &a) as f64 / b.len().max(a.len()) as f64;
                        if dist <= LEARN_MAX_DISTANCE && a != b {
                            let w = normalize_devanagari(o);
                            let before = before.to_lowercase();
                            match learned.iter_mut().find(|(k, _, _)| *k == w) {
                                Some(entry) => {
                                    entry.1 = before;
                                    entry.2 = after;
                                }
                                None => learned.push((w, before, after)),
                            }
                        }
                    }
                }
            }
            i -= 1;
            j -= 1;
        } else if d[i][j] == d[i - 1][j] + 1 {
            i -= 1;
        } else {
            j -= 1;
        }
    }
    learned
}

/// Round 3's name for the candidates, as (word, spelling) pairs (the parity tests).
#[cfg(test)]
pub fn learn_romanizations(original: &str, edited: &str, overrides: &Overrides) -> Vec<(String, String)> {
    correction_candidates(original, edited, overrides).into_iter().map(|(w, _, l)| (w, l)).collect()
}

// --- Round 6: ask only when a correction looks like a spelling fix --------------------

/// `SHORT_WORD_LETTERS`.
pub const SHORT_WORD_LETTERS: usize = 3;

const COMMON_JSON: &str = include_str!("../../../../../packages/shared/romanize/hi-common.json");

/// `inflectionSplit`: (stem, ending) before Hindi's inflectional ending — a vowel then "n"
/// ("hain", "karein", "ladkon", not the "an" of "dukan"), or the final vowels and y.
pub fn inflection_split(latin: &str) -> (String, String) {
    let w = latin.to_lowercase();
    let vowelish = |c: char| matches!(c, 'a' | 'e' | 'i' | 'o' | 'u' | 'y');
    for (start, _) in w.char_indices() {
        let rest = &w[start..];
        let all_vowels = rest.chars().all(vowelish);
        let nasal = rest.strip_suffix('n').is_some_and(|p| {
            !p.is_empty() && p.chars().all(vowelish) && matches!(p.chars().last(), Some('e' | 'o' | 'i' | 'u'))
        });
        if all_vowels || nasal {
            return (w[..start].to_string(), rest.to_string());
        }
    }
    (w, String::new())
}

fn short_vowels(s: &str) -> String {
    s.replace("aa", "a").replace("ee", "i").replace("oo", "u")
}

/// `differOnlyInEnding`.
pub fn differ_only_in_ending(a: &str, b: &str) -> bool {
    let (x, y) = (inflection_split(a), inflection_split(b));
    x.1 != y.1 && short_vowels(&x.0) == short_vowels(&y.0)
}

/// `latinSkeleton`.
pub fn latin_skeleton(latin: &str) -> String {
    let s: String = latin.to_lowercase().chars().filter(|c| c.is_ascii_lowercase()).collect();
    let s = s.replace("cch", "ch").replace("ch", "C").replace("ph", "f").replace("sh", "s").replace('h', "");
    let s = s.replace(['z', 'j'], "s").replace('w', "v").replace(['q', 'c'], "k").replace('x', "ks");
    let mut out = String::new();
    for c in s.chars().filter(|c| !matches!(c, 'a' | 'e' | 'i' | 'o' | 'u')) {
        if !out.ends_with(c) {
            out.push(c);
        }
    }
    out
}

/// `knownForms`: each Latin spelling the word list and the rules give a common Hindi word, with
/// the words that have it.
fn known_forms() -> &'static HashMap<String, HashSet<String>> {
    static FORMS: OnceLock<HashMap<String, HashSet<String>>> = OnceLock::new();
    FORMS.get_or_init(|| {
        #[derive(Deserialize)]
        struct Common {
            words: Vec<String>,
        }
        let mut forms: HashMap<String, HashSet<String>> = HashMap::new();
        for (word, latin) in &rules().words {
            forms.entry(latin.to_lowercase()).or_default().insert(word.clone());
        }
        let common: Common = serde_json::from_str(COMMON_JSON).expect("hi-common.json is valid");
        for raw in common.words {
            let word = normalize_devanagari(&raw);
            forms.entry(romanize_hindi(&word).to_lowercase()).or_default().insert(word);
        }
        forms
    })
}

/// `classifyCorrection`: "ask" for a likely spelling fix, else why not ("short", "inflection",
/// "other-word", "different-word").
pub fn classify_correction(word: &str, before: &str, after: &str) -> &'static str {
    let (b, a) = (before.to_lowercase(), after.to_lowercase());
    let letters = |s: &str| s.chars().filter(|c| c.is_ascii_lowercase()).count();
    if letters(&b) <= SHORT_WORD_LETTERS || letters(&a) <= SHORT_WORD_LETTERS {
        return "short";
    }
    if differ_only_in_ending(&a, &b) {
        return "inflection";
    }
    // Another word, not this one written with or without its nukta.
    let bare = |w: &str| w.replace(NUKTA, "");
    if known_forms().get(&a).is_some_and(|others| others.iter().any(|w| bare(w) != bare(word))) {
        return "other-word";
    }
    if latin_skeleton(&a) != latin_skeleton(&b) {
        return "different-word";
    }
    "ask"
}

/// `spellingSuggestions`: the corrections worth asking about, as (word, spelling).
pub fn spelling_suggestions(original: &str, edited: &str, overrides: &Overrides) -> Vec<(String, String)> {
    correction_candidates(original, edited, overrides)
        .into_iter()
        .filter(|(w, b, l)| classify_correction(w, b, l) == "ask")
        .map(|(w, _, l)| (w, l))
        .collect()
}

/// Round 7: pinned spellings read leniently, like `parseOriginalColumn`: anything but a
/// non-empty object of strings is none (and never makes the whole original unreadable).
fn lenient_spellings<'de, D: serde::Deserializer<'de>>(d: D) -> Result<Option<BTreeMap<String, String>>, D::Error> {
    let v = Option::<serde_json::Value>::deserialize(d)?;
    let Some(serde_json::Value::Object(map)) = v else { return Ok(None) };
    let mut out = BTreeMap::new();
    for (k, v) in map {
        match v {
            serde_json::Value::String(s) => {
                out.insert(k, s);
            }
            _ => return Ok(None),
        }
    }
    Ok(Some(out).filter(|m| !m.is_empty()))
}

fn lenient_clean<'de, D: serde::Deserializer<'de>>(d: D) -> Result<Option<Clean>, D::Error> {
    let v = Option::<serde_json::Value>::deserialize(d)?;
    Ok(v.and_then(|v| serde_json::from_value(v).ok()))
}

/// What the recognizer wrote (`objects.transcript_original`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TranscriptOriginal {
    pub text: String,
    #[serde(default)]
    pub segments: Option<Vec<TranscriptSegment>>,
    /// Round 7 (review B2): the learned spellings that applied to this memo's words when it was
    /// transcribed (`spellings` in TypeScript); every later derivation of it uses these, never
    /// the current table, so learning or deleting a spelling changes no memo already written.
    #[serde(default, deserialize_with = "lenient_spellings", skip_serializing_if = "Option::is_none")]
    pub spellings: Option<BTreeMap<String, String>>,
    /// v0.40: the clean version (`ai::cleanup`), one entry per word of `text`; the memo shows it,
    /// and `text` stays what was heard. Read leniently: anything malformed is none.
    #[serde(default, deserialize_with = "lenient_clean", skip_serializing_if = "Option::is_none")]
    pub clean: Option<Clean>,
}

/// `sameTimings`: the same lines at the same times, whatever script their text is in.
pub fn same_timings(a: &[TranscriptSegment], b: &[TranscriptSegment]) -> bool {
    a.len() == b.len() && a.iter().zip(b).all(|(x, y)| x.start_ms == y.start_ms && x.end_ms == y.end_ms)
}

/// Round 9 (`timeOriginalByLines`): an untimed original given the lines a peer timed its shown
/// words with (an older peer's timing pass). `None` when the original is already timed, there are
/// no lines or words, or no timing keeps the memo's lines readable.
///
/// Round 10 (review of round 9, finding 3): the original's words are matched to the lines, not
/// spread by word count. A loanword phrase makes the counts differ (`चैट जीपीटी` is one word,
/// "ChatGPT"), and a proportional split could cut it in two: lines "Abhi chat" and "GPT kholo"
/// under the words "Abhi ChatGPT kholo", which the player rightly refuses, so every time was lost.
/// Each line now takes the run of the original's words that it is a shown form of
/// ([`TranscriptOriginal::represents`]), the run nearest the line's own word count first. Where a
/// line boundary still falls inside a phrase spelled as one (a peer whose lines split it), the two
/// lines are joined into one, spanning both times. The result is kept only when its Latin lines
/// join to exactly the memo's Latin words; otherwise `None`, and the memo shows its words untimed
/// rather than with lines that don't match them.
pub fn time_original_by_lines(
    original: &TranscriptOriginal,
    lines: &[TranscriptSegment],
    overrides: &Overrides,
) -> Option<TranscriptOriginal> {
    if original.segments.as_ref().is_some_and(|s| !s.is_empty()) {
        return None;
    }
    let words: Vec<&str> = original.text.split_whitespace().collect();
    let timed: Vec<&TranscriptSegment> = lines.iter().filter(|l| l.text.split_whitespace().next().is_some()).collect();
    let (n, m) = (words.len(), timed.len());
    if n == 0 || m == 0 || m > n {
        return None;
    }
    struct Align<'a> {
        words: &'a [&'a str],
        timed: &'a [&'a TranscriptSegment],
        spellings: &'a Option<BTreeMap<String, String>>,
        overrides: &'a Overrides,
        ends: Vec<usize>,
        failed: HashSet<(usize, usize)>,
    }
    impl Align<'_> {
        fn fits(&self, a: usize, b: usize, j: usize) -> bool {
            let part = TranscriptOriginal { text: self.words[a..b].join(" "), segments: None, spellings: self.spellings.clone(), clean: None };
            part.represents(&self.timed[j].text, self.overrides)
        }
        // `ends[j]`: where line j's run of words ends. A failed (line, start) pair is never tried again.
        fn align(&mut self, j: usize, a: usize) -> bool {
            let (n, m) = (self.words.len(), self.timed.len());
            if j == m {
                return a == n;
            }
            if self.failed.contains(&(j, a)) {
                return false;
            }
            let count = self.timed[j].text.split_whitespace().count();
            // At least one word for each line after this one; a loanword phrase joins a few words at most.
            let most = (n - a - (m - j - 1)).min(3 * count + 1);
            let mut lengths = Vec::new();
            let mut d = 0;
            while count + d <= most || count > d {
                if count + d <= most {
                    lengths.push(count + d);
                }
                if d > 0 && count > d && count - d <= most {
                    lengths.push(count - d);
                }
                d += 1;
            }
            for len in lengths {
                if j == m - 1 && a + len != n {
                    continue;
                }
                if self.fits(a, a + len, j) && self.align(j + 1, a + len) {
                    self.ends[j] = a + len;
                    return true;
                }
            }
            self.failed.insert((j, a));
            false
        }
    }
    let mut al = Align { words: &words, timed: &timed, spellings: &original.spellings, overrides, ends: vec![0; m], failed: HashSet::new() };
    if !al.align(0, 0) {
        return None;
    }
    let squash = |s: &str| s.split_whitespace().collect::<Vec<_>>().join(" ");
    let mut aligned: Vec<TranscriptSegment> = Vec::with_capacity(m);
    let mut start = 0;
    for (j, line) in timed.iter().enumerate() {
        let text = words[start..al.ends[j]].join(" ");
        start = al.ends[j];
        aligned.push(TranscriptSegment { start_ms: line.start_ms, end_ms: line.end_ms, text });
    }
    // A boundary inside a phrase spelled as one: the lines it crosses become one. Round 12 (review
    // of round 11, finding 7): through `join_split_phrases`, so a phrase over three or more lines
    // is caught (`joinSplitPhrases` in `timeOriginalByLines`).
    let segments = join_split_phrases(&aligned, &original.own_spellings());
    let result = TranscriptOriginal { segments: Some(segments), ..original.clone() };
    let (text, shown) = result.shown_own(HindiScript::Latin);
    let joined = shown.unwrap_or_default().iter().map(|s| s.text.as_str()).collect::<Vec<_>>().join(" ");
    (squash(&joined) == squash(&text)).then_some(result)
}

/// `pinSpellings`: the learned spellings among `overrides` that apply to `text`'s words.
pub fn pin_spellings(text: &str, overrides: &Overrides) -> Option<BTreeMap<String, String>> {
    if overrides.is_empty() {
        return None;
    }
    let mut words = HashSet::new();
    let mut word = String::new();
    for ch in text.chars().chain(std::iter::once(' ')) {
        if is_word_char(ch) || (is_joiner(ch) && !word.is_empty()) {
            word.push(ch);
        } else if !word.is_empty() {
            words.insert(normalize_devanagari(&std::mem::take(&mut word)));
        }
    }
    let pinned: BTreeMap<String, String> =
        overrides.iter().filter(|(w, _)| words.contains(*w)).map(|(w, l)| (w.clone(), l.clone())).collect();
    Some(pinned).filter(|m| !m.is_empty())
}

impl TranscriptOriginal {
    /// The original for a recognizer's output, or `None` when it has no Devanagari.
    pub fn of(text: &str, segments: Option<Vec<TranscriptSegment>>) -> Option<TranscriptOriginal> {
        if !has_devanagari(text) {
            return None;
        }
        Some(TranscriptOriginal { text: text.to_string(), segments: segments.filter(|s| !s.is_empty()), spellings: None, clean: None })
    }

    /// Round 7: the same, keeping the learned spellings that apply to its words now.
    pub fn pinned(text: &str, segments: Option<Vec<TranscriptSegment>>, overrides: &Overrides) -> Option<TranscriptOriginal> {
        Self::of(text, segments).map(|o| TranscriptOriginal { spellings: pin_spellings(text, overrides), ..o })
    }

    /// Round 7: this memo's pinned spellings, as `Overrides`.
    pub fn own_spellings(&self) -> Overrides {
        self.spellings.as_ref().map(|m| m.iter().map(|(k, v)| (k.clone(), v.clone())).collect()).unwrap_or_default()
    }

    /// The shown text and lines spelled with this memo's own pinned spellings.
    pub fn shown_own(&self, script: HindiScript) -> (String, Option<Vec<TranscriptSegment>>) {
        self.shown_with(script, &self.own_spellings())
    }

    /// Read back; anything malformed is no original, and so is a text with no Devanagari, unless it has a
    /// clean version (v0.40: a phone keeps what it heard in English beside it).
    pub fn parse(raw: &str) -> Option<TranscriptOriginal> {
        let o: TranscriptOriginal = serde_json::from_str(raw).ok()?;
        if !has_devanagari(&o.text) && o.clean.is_none() {
            return None;
        }
        Some(TranscriptOriginal { segments: o.segments.filter(|s| !s.is_empty()), ..o })
    }

    pub fn column(&self) -> Result<String, String> {
        serde_json::to_string(self).map_err(|e| e.to_string())
    }

    /// Fix round 1 (B1): whether `words` are this original shown in either script (whitespace and
    /// letter case aside: round 3's capital, an older device's lower case), spelt with or without
    /// the personal overrides — what a device that knows nothing of originals echoes back.
    /// Round 6 (S-2): word by word — each echoed word one of its original word's forms (the
    /// Devanagari, the romanizer's spelling with the current learned spellings, without them, or
    /// before round 5's loanwords); the whole text in those forms when the word counts differ.
    pub fn represents(&self, words: &str, overrides: &Overrides) -> bool {
        let squash = |s: &str| s.split_whitespace().collect::<Vec<_>>().join(" ").to_lowercase();
        let pinned = self.own_spellings();
        let forms = |t: &str| -> [String; 5] {
            [
                squash(&romanize_hindi_with(t, &pinned)),
                squash(&romanize_hindi_with(t, overrides)),
                squash(&romanize_hindi(t)),
                squash(&romanize_hindi_opts(t, no_overrides(), false)),
                squash(t),
            ]
        };
        let echo: Vec<String> = words.split_whitespace().map(str::to_lowercase).collect();
        if echo.is_empty() {
            return false;
        }
        let orig: Vec<&str> = self.text.split_whitespace().collect();
        if orig.len() == echo.len() && orig.iter().zip(&echo).all(|(o, e)| forms(o).contains(e)) {
            return true;
        }
        forms(&self.text).contains(&echo.join(" "))
            // v0.40: or its clean version, as an app that knows nothing of it echoes it.
            || self.clean_version().is_some_and(|c| c.represents(words, overrides))
    }

    /// The shown text and lines in the chosen script, with no personal overrides (tests).
    #[cfg(test)]
    pub fn shown(&self, script: HindiScript) -> (String, Option<Vec<TranscriptSegment>>) {
        self.shown_with(script, no_overrides())
    }

    /// v0.40 (`cleanVersion`): this original with its clean words in place of the heard ones, its
    /// lines keeping their times; `None` when it has none that fit its words.
    fn clean_version(&self) -> Option<TranscriptOriginal> {
        let words = &self.clean.as_ref()?.words;
        if words.len() != self.text.split_whitespace().count() {
            return None;
        }
        let join = |w: &[String]| w.iter().filter(|w| !w.is_empty()).map(String::as_str).collect::<Vec<_>>().join(" ");
        let text = join(words);
        if text.is_empty() {
            return None;
        }
        let segments = self.segments.as_ref().and_then(|segs| {
            let mut at = 0;
            let mut out = Vec::with_capacity(segs.len());
            for s in segs {
                let end = at + s.text.split_whitespace().count();
                let line = join(words.get(at..end)?);
                at = end;
                if !line.is_empty() {
                    out.push(TranscriptSegment { start_ms: s.start_ms, end_ms: s.end_ms, text: line });
                }
            }
            (at == words.len()).then_some(out)
        });
        Some(TranscriptOriginal { text, segments, spellings: self.spellings.clone(), clean: None })
    }

    /// `shownTranscript`: in Latin, the memo's first letter is a capital (round 3) — on the text
    /// and on the line holding that letter, so the lines still join to the text.
    pub fn shown_with(&self, script: HindiScript, overrides: &Overrides) -> (String, Option<Vec<TranscriptSegment>>) {
        // v0.40: an English memo's original (kept for its clean version) is Latin whatever the setting.
        let script = if has_devanagari(&self.text) { script } else { HindiScript::Latin };
        // v0.40: the clean version when there is one, with a capital after each full stop too.
        if let Some(clean) = self.clean_version() {
            let (text, segments) = clean.shown_with(script, overrides);
            // An English memo by an engine with punctuation of its own has its capitals already, and "9 a.m. we"
            // is no new sentence.
            if script == HindiScript::Devanagari || (!has_devanagari(&self.text) && crate::ai::cleanup::has_own_marks(&self.text)) {
                return (text, segments);
            }
            let mut start = false;
            let segments = segments.map(|segs| {
                segs.into_iter().map(|s| TranscriptSegment { text: capitalize_sentences(&s.text, &mut start), ..s }).collect()
            });
            return (capitalize_sentences(&text, &mut false), segments);
        }
        // Round 11 (review of round 10, finding 7): lines that split a phrase spelled as one are
        // joined first, in both scripts (`join_split_phrases`).
        let lines = self.segments.as_ref().map(|segs| join_split_phrases(segs, overrides));
        if script == HindiScript::Devanagari {
            return (self.text.clone(), lines);
        }
        let segments = lines.map(|segs| {
            let mut capitalized = false;
            segs.iter()
                .map(|s| {
                    let mut text = shown_text_with(&s.text, script, overrides);
                    if !capitalized && text.chars().any(char::is_alphabetic) {
                        capitalized = true;
                        text = capitalize_first_letter(&text);
                    }
                    TranscriptSegment { start_ms: s.start_ms, end_ms: s.end_ms, text }
                })
                .collect()
        });
        (capitalize_first_letter(&shown_text_with(&self.text, script, overrides)), segments)
    }
}

/// Round 11 (review of round 10, finding 7; `joinSplitPhrases`): an original's lines with every
/// boundary that falls inside a phrase spelled as one (`चैट जीपीटी` → "ChatGPT") removed — the two
/// lines become one, spanning both times. This desktop's timing pass and the phone's recognizer
/// can both cut such a phrase, and shown as they are the Latin lines ("Abhi chat" / "GPT kholo")
/// no longer join to the words ("Abhi ChatGPT kholo"), so the player refused every line. A
/// boundary is inside a phrase when the two lines romanized together differ from each romanized
/// alone. Lines that cut nothing are returned as they are.
pub fn join_split_phrases(segments: &[TranscriptSegment], overrides: &Overrides) -> Vec<TranscriptSegment> {
    let latin = |t: &str| {
        shown_text_with(t, HindiScript::Latin, overrides).split_whitespace().collect::<Vec<_>>().join(" ").to_lowercase()
    };
    let texts: Vec<&str> = segments.iter().map(|s| s.text.trim()).collect();
    // Round 12 (review of round 11, finding 7): a phrase can span three or more lines, so each
    // boundary is judged with enough words on each side to hold any phrase across it.
    let before = |k: usize| {
        let mut picked: Vec<&str> = Vec::new();
        let mut count = 0;
        for t in texts[..k].iter().rev() {
            if count >= PHRASE_REACH_WORDS {
                break;
            }
            if t.is_empty() {
                continue;
            }
            picked.insert(0, t);
            count += t.split_whitespace().count();
        }
        picked.join(" ")
    };
    let after = |k: usize| {
        let mut picked: Vec<&str> = Vec::new();
        let mut count = 0;
        for t in &texts[k..] {
            if count >= PHRASE_REACH_WORDS {
                break;
            }
            if t.is_empty() {
                continue;
            }
            picked.push(t);
            count += t.split_whitespace().count();
        }
        picked.join(" ")
    };
    let mut out: Vec<TranscriptSegment> = Vec::with_capacity(segments.len());
    for (k, s) in segments.iter().enumerate() {
        if let Some(last) = out.last_mut() {
            let (l, r) = (before(k), after(k));
            if !texts[k].is_empty() && !l.is_empty() && latin(&format!("{l} {r}")) != format!("{} {}", latin(&l), latin(&r)) {
                let a = last.text.trim().to_string();
                last.text = if a.is_empty() { texts[k].to_string() } else { format!("{a} {}", texts[k]) };
                last.end_ms = s.end_ms;
                continue;
            }
        }
        out.push(s.clone());
    }
    out
}

/// Round 12: the words on each side of a line boundary that decide whether a phrase crosses it
/// (`PHRASE_REACH_WORDS` in `hindi-script.ts`). The longest phrase in the table is four words.
pub const PHRASE_REACH_WORDS: usize = 8;

/// Round 4 (`userMemoWords`): the words an edited memo shows — its original while its view is
/// the original and Devanagari is chosen, else the user's kept edit.
pub fn user_memo_words<'a>(original: &'a TranscriptOriginal, user_edit: &'a str, view: Option<&str>, script: HindiScript) -> &'a str {
    if script == HindiScript::Devanagari && view == Some("original") {
        &original.text
    } else {
        user_edit
    }
}

// --- The setting, mirrored in the database --------------------------------------------

const SCRIPT_KEY: &str = "hindi_script";

/// The script the database's writers use: `vault_meta`'s copy of `config.json`'s
/// `hindiScript` (Latin when it was never written).
pub fn current_script(conn: &Connection) -> HindiScript {
    conn.query_row("SELECT value FROM vault_meta WHERE key = ?1", [SCRIPT_KEY], |r| r.get::<_, String>(0))
        .optional()
        .ok()
        .flatten()
        .map(|v| HindiScript::parse(&v))
        .unwrap_or(HindiScript::Latin)
}

/// Mirror the setting into the database. Returns whether it changed.
pub fn store_script(conn: &Connection, script: HindiScript) -> Result<bool, String> {
    if current_script(conn) == script
        && conn
            .query_row("SELECT 1 FROM vault_meta WHERE key = ?1", [SCRIPT_KEY], |_| Ok(()))
            .optional()
            .map_err(|e| e.to_string())?
            .is_some()
    {
        return Ok(false);
    }
    conn.execute(
        "INSERT INTO vault_meta (key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        params![SCRIPT_KEY, script.as_str()],
    )
    .map_err(|e| e.to_string())?;
    Ok(true)
}

// --- Keeping memos in the chosen script ------------------------------------------------

// --- Personal romanizations (round 3) --------------------------------------------------

/// The learned spellings (`romanize_overrides`), without deleted ones (round 6 tombstones).
pub fn load_overrides(conn: &Connection) -> Overrides {
    let Ok(mut stmt) = conn.prepare("SELECT word, latin FROM romanize_overrides WHERE deleted = 0") else {
        return Overrides::new();
    };
    let rows = stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)));
    match rows {
        Ok(rows) => rows.filter_map(Result::ok).collect(),
        Err(_) => Overrides::new(),
    }
}

/// One learned spelling, as the API and the phone carry it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RomanizeOverride {
    pub word: String,
    pub latin: String,
    pub updated_at: i64,
    /// Round 6: a deleted spelling (a tombstone that wins newest-first like a spelling). An
    /// older phone sends none: false.
    #[serde(default)]
    pub deleted: bool,
}

/// Store spellings and tombstones: per word, the newer `updated_at` wins (a tie to the incoming
/// one). Words are re-normalised and must be one Devanagari word; the Latin one Latin word.
/// Returns how many changed. Round 6: nothing is re-derived (learned spellings apply to new
/// memos only).
pub fn merge_overrides(conn: &Connection, incoming: &[RomanizeOverride]) -> Result<usize, String> {
    let mut changed = 0;
    for o in incoming {
        let word = normalize_devanagari(o.word.trim());
        if !is_devanagari_word(&word) || !is_latin_word(o.latin.trim()) {
            continue;
        }
        changed += conn
            .execute(
                "INSERT INTO romanize_overrides (word, latin, updated_at, deleted) VALUES (?1, ?2, ?3, ?4) \
                 ON CONFLICT(word) DO UPDATE SET latin = excluded.latin, updated_at = excluded.updated_at, deleted = excluded.deleted \
                 WHERE excluded.updated_at >= romanize_overrides.updated_at \
                   AND (excluded.latin IS NOT romanize_overrides.latin OR excluded.deleted IS NOT romanize_overrides.deleted \
                        OR excluded.updated_at > romanize_overrides.updated_at)",
                params![word, o.latin.trim(), o.updated_at, i64::from(o.deleted)],
            )
            .map_err(|e| e.to_string())?;
    }
    Ok(changed)
}

fn query_overrides(conn: &Connection, sql: &str) -> Result<Vec<RomanizeOverride>, String> {
    let mut stmt = conn.prepare(sql).map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |r| {
            Ok(RomanizeOverride { word: r.get(0)?, latin: r.get(1)?, updated_at: r.get(2)?, deleted: r.get::<_, i64>(3)? != 0 })
        })
        .map_err(|e| e.to_string())?;
    rows.collect::<rusqlite::Result<Vec<_>>>().map_err(|e| e.to_string())
}

/// Round 7 (review N3): `PUT /romanize-overrides`'s work — merge, then `notify` (the handler
/// emits `settings-changed`) only when something changed, so a replay of the same spellings is
/// silent. Answers with every spelling and tombstone.
pub fn merge_overrides_notify(
    conn: &Connection,
    incoming: &[RomanizeOverride],
    notify: &mut dyn FnMut(),
) -> Result<Vec<RomanizeOverride>, String> {
    if merge_overrides(conn, incoming)? > 0 {
        notify();
    }
    list_overrides(conn)
}

/// Every learned spelling and tombstone, for `GET /romanize-overrides`.
pub fn list_overrides(conn: &Connection) -> Result<Vec<RomanizeOverride>, String> {
    query_overrides(conn, "SELECT word, latin, updated_at, deleted FROM romanize_overrides ORDER BY word")
}

/// Round 6: the learned spellings for Settings, newest first.
pub fn list_learned_spellings(conn: &Connection) -> Result<Vec<RomanizeOverride>, String> {
    query_overrides(
        conn,
        "SELECT word, latin, updated_at, deleted FROM romanize_overrides WHERE deleted = 0 ORDER BY updated_at DESC, word",
    )
}

/// Round 6: the user said yes to "Always write <word> as '<spelling>'?". Used by memos
/// transcribed from now on; no memo is rewritten.
pub fn learn_spelling(conn: &Connection, word: &str, latin: &str, now: i64) -> Result<usize, String> {
    // Round 7 (review S4): a local choice always lands, after whatever the row holds — even a
    // tombstone another device's clock put ahead of this one.
    let stored: Option<i64> = conn
        .query_row("SELECT updated_at FROM romanize_overrides WHERE word = ?1", [normalize_devanagari(word)], |r| r.get(0))
        .optional()
        .map_err(|e| e.to_string())?;
    let at = stored.map_or(now, |t| now.max(t + 1));
    merge_overrides(conn, &[RomanizeOverride { word: word.to_string(), latin: latin.to_string(), updated_at: at, deleted: false }])
}

/// Round 6: delete a learned spelling (Settings): a tombstone the phone pulls.
pub fn forget_spelling(conn: &Connection, word: &str, now: i64) -> Result<usize, String> {
    conn.execute(
        "UPDATE romanize_overrides SET deleted = 1, updated_at = MAX(?1, updated_at + 1) WHERE word = ?2 AND deleted = 0",
        params![now, normalize_devanagari(word)],
    )
    .map_err(|e| e.to_string())
}

/// Round 6 (the user's decision of 2026-12-13, B-1 option c): the corrections a hand edit of a
/// memo still showing its derived Latin makes that look like spelling fixes, to ask about
/// (`memoSpellingSuggestions` on the phone). Call before the edit is saved; stores nothing.
pub fn memo_spelling_suggestions(conn: &Connection, id: &str, edited: &str) -> Result<Vec<(String, String)>, String> {
    let row: Option<(Option<String>, Option<String>, Option<String>)> = conn
        .query_row(
            "SELECT transcript_original, content, transcript_by FROM objects WHERE id = ?1 AND type = 'voice_memo' \
             AND transcript_original_stale = 0",
            [id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .optional()
        .map_err(|e| e.to_string())?;
    let Some((Some(raw), Some(content), by)) = row else {
        return Ok(Vec::new());
    };
    let Some(original) = TranscriptOriginal::parse(&raw) else {
        return Ok(Vec::new());
    };
    // Round 7 (review S3): the baseline is this memo's own spelling choices.
    let overrides = original.own_spellings();
    // Only an edit of the derived Latin: a frozen memo's second edit, or one shown in
    // Devanagari, is not a correction of the romanizer.
    let shown = crate::jobs::flatten_tiptap(&content);
    let latin = original.shown_with(HindiScript::Latin, &overrides).0;
    let squash = |s: &str| s.split_whitespace().collect::<Vec<_>>().join(" ").to_lowercase();
    if by.as_deref() == Some("user") || squash(&shown) != squash(&latin) {
        return Ok(Vec::new());
    }
    let read = original.clean_version().map_or(original.text, |c| c.text);
    Ok(spelling_suggestions(&read, edited, &overrides))
}

// --- Memos from before v0.37.1 (round 3) ------------------------------------------------

/// Round 3 (the user's decision of 2026-12-12): a memo transcribed before this phase whose
/// transcript is the recognizer's Devanagari and was never edited by hand gets that text (and its
/// lines) as its original, so it follows the setting like a new one. Idempotent (only memos with
/// no original) and resumable (one row at a time); no clock moves — `rederive_all` then shows it.
/// Returns how many it filled.
pub fn backfill_originals(conn: &Connection) -> Result<usize, String> {
    backfill_where(conn, None)
}

/// Round 6 (review N-7): the same for one memo, as a push arrives — a v0.37 phone's Devanagari
/// memo then follows the setting at once, not at the next Vault open.
pub fn backfill_one(conn: &Connection, id: &str) -> Result<usize, String> {
    backfill_where(conn, Some(id))
}

fn backfill_where(conn: &Connection, only: Option<&str>) -> Result<usize, String> {
    let rows: Vec<(String, String, Option<String>)> = {
        let mut stmt = conn
            .prepare(
                "SELECT id, content, transcript_segments FROM objects WHERE type = 'voice_memo' \
                 AND transcript_original IS NULL AND transcript_by IS NOT 'user' \
                 AND content GLOB '*[\u{0900}-\u{097F}]*' AND (?1 IS NULL OR id = ?1)",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([only], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, Option<String>>(2)?)))
            .map_err(|e| e.to_string())?;
        rows.collect::<rusqlite::Result<Vec<_>>>().map_err(|e| e.to_string())?
    };
    let mut filled = 0;
    for (id, content, segments) in rows {
        let text = crate::jobs::flatten_tiptap(&content);
        // The lines count only while they are exactly these words.
        let segs: Option<Vec<TranscriptSegment>> = segments.as_deref().and_then(|s| serde_json::from_str(s).ok());
        let squash = |s: &str| s.split_whitespace().collect::<Vec<_>>().join(" ");
        let segs = segs.filter(|v: &Vec<TranscriptSegment>| {
            squash(&v.iter().map(|x| x.text.as_str()).collect::<Vec<_>>().join(" ")) == squash(&text)
        });
        let Some(original) = TranscriptOriginal::of(&text, segs) else { continue };
        filled += conn
            .execute(
                "UPDATE objects SET transcript_original = ?1 WHERE id = ?2 AND transcript_original IS NULL \
                 AND transcript_by IS NOT 'user'",
                params![original.column()?, id],
            )
            .map_err(|e| e.to_string())?;
    }
    Ok(filled)
}

/// Re-derive one memo's shown transcript from its original, if it follows the setting (it has
/// an original and `transcript_by` is not `'user'`). Writes only when the text or lines differ,
/// and never moves `modified_at` or `synced_at`. Returns whether it wrote.
pub fn rederive_one(conn: &Connection, id: &str, script: HindiScript) -> Result<bool, String> {
    let row: Option<(Option<String>, Option<String>, Option<String>, Option<String>, Option<String>, Option<String>)> = conn
        .query_row(
            "SELECT transcript_original, content, transcript_segments, transcript_by, transcript_user_edit, transcript_view \
             FROM objects WHERE id = ?1 AND type = 'voice_memo' AND transcript_original_stale = 0",
            [id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?)),
        )
        .optional()
        .map_err(|e| e.to_string())?;
    let Some((Some(raw), content, segments, by, user_edit, view)) = row else {
        return Ok(false);
    };
    let Some(original) = TranscriptOriginal::parse(&raw) else {
        return Ok(false);
    };
    let (text, segs, paragraphs) = if by.as_deref() == Some("user") {
        // Round 4: an edited memo shows its kept edit, or its original (its view, in
        // Devanagari). One edited before round 4 has no kept edit and stays as it is.
        let Some(edit) = user_edit else { return Ok(false) };
        let words = user_memo_words(&original, &edit, view.as_deref(), script);
        // Round 6 (review N-4): while the original shows, so do its timed lines.
        let segs = if words == edit { None } else { original.segments.clone() };
        (words.to_string(), segs, words == edit)
    } else {
        // Round 7 (review B2): the memo's own pinned spellings, never the current table.
        let (t, s) = original.shown_own(script);
        (t, s, false)
    };
    let segs_json = match &segs {
        Some(s) => crate::jobs::segments_json(s)?,
        None => None,
    };
    let doc = if paragraphs {
        let lines: Vec<&str> = text.lines().map(str::trim).filter(|l| !l.is_empty()).collect();
        crate::jobs::wrap_paragraphs(&lines)
    } else {
        crate::jobs::wrap_plain_text(&text)
    };
    let same_doc = content.as_deref().map(crate::jobs::doc_paragraphs) == Some(crate::jobs::doc_paragraphs(&doc));
    if same_doc && segments == segs_json {
        return Ok(false);
    }
    conn.execute(
        "UPDATE objects SET content = ?1, transcript_segments = ?2 WHERE id = ?3",
        params![doc, segs_json, id],
    )
    .map_err(|e| e.to_string())?;
    // `content_text` (search) and the embedding follow the shown words — but only for a memo
    // already indexed: one whose embedding is held for the desktop's transcript (a draft,
    // ADR-0049) must stay held, and its own release indexes the words then.
    let indexed: bool = conn
        .query_row("SELECT content_text IS NOT NULL FROM objects WHERE id = ?1", [id], |r| r.get(0))
        .map_err(|e| e.to_string())?;
    if indexed {
        crate::jobs::enqueue_embed(conn, id).map_err(|e| e.to_string())?;
    }
    Ok(true)
}

/// Re-derive every memo that follows the setting. Returns how many changed.
pub fn rederive_all(conn: &Connection, script: HindiScript) -> Result<usize, String> {
    let ids: Vec<String> = {
        let mut stmt = conn
            .prepare(
                "SELECT id FROM objects WHERE type = 'voice_memo' AND transcript_original IS NOT NULL \
                 AND transcript_original_stale = 0 \
                 AND (transcript_by IS NOT 'user' OR transcript_user_edit IS NOT NULL)",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt.query_map([], |r| r.get::<_, String>(0)).map_err(|e| e.to_string())?;
        rows.collect::<rusqlite::Result<Vec<_>>>().map_err(|e| e.to_string())?
    };
    let mut changed = 0;
    for id in ids {
        if rederive_one(conn, &id, script)? {
            changed += 1;
        }
    }
    Ok(changed)
}

/// v0.37.1 fix round 1 (S7): Objects just restored from the Trash. A voice memo with an original
/// is brought to the current script, and one already indexed has its search text and embedding
/// refreshed — `enqueue_embed` skips trashed Objects, so a script change made while it was in the
/// Trash never reached its index.
pub fn refresh_restored(conn: &Connection, ids: &[String]) -> Result<(), String> {
    let script = current_script(conn);
    for id in ids {
        let row: Option<(bool, bool)> = conn
            .query_row(
                "SELECT transcript_original IS NOT NULL, content_text IS NOT NULL FROM objects \
                 WHERE id = ?1 AND type = 'voice_memo' AND deleted_at IS NULL",
                [id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        let Some((has_original, indexed)) = row else { continue };
        if !has_original {
            continue;
        }
        rederive_one(conn, id, script)?;
        if indexed {
            crate::jobs::enqueue_embed(conn, id).map_err(|e| e.to_string())?;
        }
    }
    Ok(())
}

/// The setting changed (or the Vault opened): mirror it and bring every memo in line.
pub fn apply_script(conn: &Connection, script: HindiScript) -> Result<usize, String> {
    store_script(conn, script)?;
    // Round 3: memos from before v0.37.1 first get their original (once; a no-op after).
    backfill_originals(conn)?;
    rederive_all(conn, script)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[derive(Deserialize)]
    struct ParityRow {
        input: String,
        output: String,
    }

    #[test]
    fn v0_37_1_rust_romanizer_matches_the_typescript_one() {
        let rows: Vec<ParityRow> =
            serde_json::from_str(include_str!("../../../../../packages/shared/romanize/romanize-parity.json")).unwrap();
        assert!(rows.len() >= 160, "the gold set and the edge cases");
        let mismatches: Vec<String> = rows
            .iter()
            .filter(|r| romanize_hindi(&r.input) != r.output)
            .map(|r| format!("{:?}: rust {:?}, ts {:?}", r.input, romanize_hindi(&r.input), r.output))
            .collect();
        assert!(mismatches.is_empty(), "{} differ:\n{}", mismatches.len(), mismatches.join("\n"));
    }

    #[test]
    fn v0_37_1_the_script_setting_and_the_original_column() {
        assert_eq!(HindiScript::parse("devanagari"), HindiScript::Devanagari);
        assert_eq!(HindiScript::parse("latin"), HindiScript::Latin);
        assert_eq!(HindiScript::parse("anything"), HindiScript::Latin);
        assert!(TranscriptOriginal::of("Water the fern.", None).is_none());
        let seg = |a, b, t: &str| TranscriptSegment { start_ms: a, end_ms: b, text: t.to_string() };
        let o = TranscriptOriginal::of("मुझे नहीं पता", Some(vec![seg(0, 900, "मुझे नहीं पता")])).unwrap();
        assert_eq!(TranscriptOriginal::parse(&o.column().unwrap()), Some(o.clone()));
        assert_eq!(TranscriptOriginal::parse("{nope"), None);
        assert_eq!(o.shown(HindiScript::Latin), ("Mujhe nahi pata".to_string(), Some(vec![seg(0, 900, "Mujhe nahi pata")])), "round 3: a capital");
        assert_eq!(o.shown(HindiScript::Devanagari).0, "मुझे नहीं पता");
    }

    use crate::commands::objects::{fetch_one, list_since_core, set_memo_transcript_core, upsert_object_core};
    use crate::jobs::{flatten_tiptap, wrap_plain_text, write_desktop_transcript};
    use crate::models::IncomingObject;
    use crate::test_support::TestVault;

    const HINDI: &str = "मुझे नहीं पता कल मिलते हैं";
    const LATIN: &str = "Mujhe nahi pata kal milte hain";

    fn memo(v: &TestVault, id: &str) {
        let push = IncomingObject {
            id: id.to_string(),
            r#type: "voice_memo".to_string(),
            title: Some("Voice memo (0:05)".to_string()),
            content: Some(wrap_plain_text("draft words")),
            source: "capture_stream".to_string(),
            created_at: 100,
            modified_at: 100,
            duration_ms: Some(5_000),
            transcript_by: Some("mobile_draft".to_string()),
            ..Default::default()
        };
        upsert_object_core(&v.conn, &push).unwrap();
    }

    fn row(v: &TestVault, id: &str) -> (String, Option<String>, Option<String>, i64, Option<i64>) {
        v.conn
            .query_row(
                "SELECT content, transcript_original, transcript_segments, modified_at, synced_at FROM objects WHERE id = ?1",
                [id],
                |r| Ok((flatten_tiptap(&r.get::<_, String>(0)?), r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
            )
            .unwrap()
    }

    #[test]
    fn v0_37_1_the_desktop_transcript_keeps_the_original_and_shows_the_setting() {
        let v = TestVault::new();
        memo(&v, "m1");
        write_desktop_transcript(&v.conn, "m1", HINDI, 1_000).unwrap();
        let (text, original, _, modified, synced) = row(&v, "m1");
        assert_eq!(text, LATIN, "Latin by default");
        assert_eq!(TranscriptOriginal::parse(original.as_deref().unwrap()).unwrap().text, HINDI);

        // The toggle re-derives on this copy only: no clock moves, so nothing is re-sent.
        assert_eq!(apply_script(&v.conn, HindiScript::Devanagari).unwrap(), 1);
        let (text, original_after, _, modified_after, synced_after) = row(&v, "m1");
        assert_eq!(text, HINDI);
        assert_eq!(original_after, original, "the original is never lost");
        assert_eq!((modified_after, synced_after), (modified, synced));
        assert_eq!(apply_script(&v.conn, HindiScript::Latin).unwrap(), 1);
        assert_eq!(row(&v, "m1").0, LATIN);
        assert_eq!(apply_script(&v.conn, HindiScript::Latin).unwrap(), 0, "nothing to do twice");

        // The memo screen and the phone's pull both see the original.
        assert_eq!(fetch_one(&v.conn, "m1").unwrap().transcript_original.flatten().unwrap().text, HINDI);
        let pulled = list_since_core(&v.conn, 0, "", 50).unwrap();
        assert_eq!(pulled.iter().find(|o| o.id == "m1").unwrap().transcript_original.clone().flatten().unwrap().text, HINDI);
    }

    #[test]
    fn v0_37_1_an_english_transcript_has_no_original_and_never_changes() {
        let v = TestVault::new();
        memo(&v, "m1");
        write_desktop_transcript(&v.conn, "m1", "Water the fern.", 1_000).unwrap();
        assert_eq!(row(&v, "m1").1, None);
        assert_eq!(apply_script(&v.conn, HindiScript::Devanagari).unwrap(), 0);
        assert_eq!(row(&v, "m1").0, "Water the fern.");
        assert_eq!(fetch_one(&v.conn, "m1").unwrap().transcript_original, Some(None), "an explicit none");
    }

    #[test]
    fn v0_37_1_a_push_stores_its_original_and_shows_it_in_the_desktops_script() {
        let v = TestVault::new();
        store_script(&v.conn, HindiScript::Devanagari).unwrap();
        let seg = |a, b, t: &str| TranscriptSegment { start_ms: a, end_ms: b, text: t.to_string() };
        let push = IncomingObject {
            id: "m1".to_string(),
            r#type: "voice_memo".to_string(),
            content: Some(wrap_plain_text(LATIN)),
            source: "capture_stream".to_string(),
            created_at: 100,
            modified_at: 200,
            transcript_segments: Some(Some(vec![seg(0, 900, "Mujhe nahi pata"), seg(900, 2000, "kal milte hain")])),
            transcript_original: Some(Some(TranscriptOriginal {
                text: HINDI.to_string(),
                segments: Some(vec![seg(0, 900, "मुझे नहीं पता"), seg(900, 2000, "कल मिलते हैं")]),
                spellings: None,
                clean: None,
            })),
            ..Default::default()
        };
        upsert_object_core(&v.conn, &push).unwrap();
        let (text, original, segments, _, _) = row(&v, "m1");
        assert_eq!(text, HINDI, "shown in this desktop's script, whatever the phone sent");
        assert!(original.is_some());
        assert!(segments.unwrap().contains("कल मिलते हैं"), "its lines too");

        // Newer words with no original (English, or an older phone): round 8 keeps the original,
        // marked stale, so it never re-derives over them and nothing is lost.
        let english = IncomingObject {
            content: Some(wrap_plain_text("Water the fern.")),
            modified_at: 300,
            transcript_segments: Some(None),
            transcript_original: None,
            ..push
        };
        upsert_object_core(&v.conn, &english).unwrap();
        let (text, original, _, _, _) = row(&v, "m1");
        assert_eq!(text, "Water the fern.");
        assert_eq!(original.as_deref().and_then(TranscriptOriginal::parse).map(|o| o.text).as_deref(), Some(HINDI));
        assert!(stale(&v, "m1"));
        assert_eq!(apply_script(&v.conn, HindiScript::Latin).unwrap(), 0);
        assert_eq!(row(&v, "m1").0, "Water the fern.");
    }

    #[test]
    fn v0_37_1_the_desktops_transcript_keeps_its_original_against_a_draft_push() {
        let v = TestVault::new();
        memo(&v, "m1");
        write_desktop_transcript(&v.conn, "m1", HINDI, 1_000).unwrap();
        let late_draft = IncomingObject {
            id: "m1".to_string(),
            r#type: "voice_memo".to_string(),
            content: Some(wrap_plain_text("kuch aur")),
            source: "capture_stream".to_string(),
            created_at: 100,
            modified_at: 5_000,
            transcript_by: Some("mobile_draft".to_string()),
            transcript_original: Some(Some(TranscriptOriginal { text: "कुछ और".to_string(), segments: None, spellings: None, clean: None })),
            ..Default::default()
        };
        upsert_object_core(&v.conn, &late_draft).unwrap();
        let (text, original, _, _, _) = row(&v, "m1");
        assert_eq!(text, LATIN);
        assert_eq!(TranscriptOriginal::parse(&original.unwrap()).unwrap().text, HINDI);
    }

    #[test]
    fn v0_37_1_a_hand_edit_freezes_the_transcript_and_keeps_the_original() {
        let v = TestVault::new();
        memo(&v, "m1");
        write_desktop_transcript(&v.conn, "m1", HINDI, 1_000).unwrap();
        set_memo_transcript_core(&v.conn, "m1", "mujhe nahi pata, kal milte hain!", 2_000).unwrap();
        assert_eq!(apply_script(&v.conn, HindiScript::Devanagari).unwrap(), 0);
        let (text, original, _, _, _) = row(&v, "m1");
        assert_eq!(text, "mujhe nahi pata, kal milte hain!", "the user's words stay");
        assert!(original.is_some(), "and the original is still there");
    }

    fn push(id: &str, modified_at: i64, words: &str, by: Option<&str>, original: Option<Option<TranscriptOriginal>>) -> IncomingObject {
        IncomingObject {
            id: id.to_string(),
            r#type: "voice_memo".to_string(),
            title: Some("Voice memo (0:05)".to_string()),
            content: Some(wrap_plain_text(words)),
            source: "capture_stream".to_string(),
            created_at: 100,
            modified_at,
            transcript_by: by.map(str::to_string),
            transcript_original: original,
            ..Default::default()
        }
    }

    fn hindi(text: &str) -> Option<Option<TranscriptOriginal>> {
        Some(Some(TranscriptOriginal { text: text.to_string(), segments: None, spellings: None, clean: None }))
    }

    /// v0.40 review: a phone that pulled a memo before the model was done and then renames it sends the
    /// unfinished clean version back; the finished one stays.
    #[test]
    fn v0_40_a_phone_never_undoes_a_finished_clean_up() {
        use crate::ai::cleanup::Clean;
        let v = TestVault::new();
        let with = |words: &[&str], pending| {
            let clean = words.first().map(|_| Clean { words: words.iter().map(|w| w.to_string()).collect(), pending });
            TranscriptOriginal { text: "मैं मैं आऊंगा".into(), segments: None, spellings: None, clean }
        };
        let finished = with(&["", "मैं", "आऊंगा।"], None);
        v.conn
            .execute(
                "INSERT INTO objects (id, type, source, created_at, modified_at, transcript_by, transcript_original) \
                 VALUES ('m', 'voice_memo', 'capture_stream', 1, 1, 'desktop', ?1)",
                [finished.column().unwrap()],
            )
            .unwrap();
        for sent in [with(&["मैं", "मैं", "आऊंगा।"], Some(0)), with(&[], None)] {
            let got = crate::commands::objects::incoming_original(&v.conn, &push("m", 2, "x", Some("desktop"), Some(Some(sent)))).unwrap();
            assert_eq!(TranscriptOriginal::parse(&got.column.unwrap()).unwrap().clean, finished.clean);
        }
        // Transcribed again at Fast since: there is none, and the phone's old one does not bring it back.
        v.conn.execute("UPDATE objects SET transcript_original = ?1 WHERE id = 'm'", [with(&[], None).column().unwrap()]).unwrap();
        let got = crate::commands::objects::incoming_original(&v.conn, &push("m", 3, "x", Some("desktop"), Some(Some(finished)))).unwrap();
        assert_eq!(TranscriptOriginal::parse(&got.column.unwrap()).unwrap().clean, None);
    }

    /// v0.40: what a phone heard in English is kept beside its clean version, and shows the same whatever the
    /// Hindi script. Without a clean version an English "original" is still none.
    #[test]
    fn v0_40_a_phones_english_memo_keeps_what_was_heard() {
        use crate::ai::cleanup::{by_rules, CleanupLevel};
        let v = TestVault::new();
        let heard = "we met at the office i liked it";
        let segments = Some(vec![seg(0, 900, "we met at the office"), seg(1900, 3000, "i liked it")]);
        let clean = by_rules(heard, segments.as_deref(), CleanupLevel::Balanced);
        let sent = |clean| Some(Some(TranscriptOriginal { text: heard.into(), segments: segments.clone(), spellings: None, clean }));
        let shown = "We met at the office I liked it.";
        crate::commands::objects::upsert_object_core(&v.conn, &push("e", 200, shown, None, sent(clean.clone()))).unwrap();
        for script in [HindiScript::Latin, HindiScript::Devanagari] {
            rederive_all(&v.conn, script).unwrap();
            assert_eq!(row(&v, "e").0, shown, "{script:?}");
        }
        assert_eq!(original_text(&v, "e").as_deref(), Some(heard));
        assert!(!stale(&v, "e"));
        crate::commands::objects::upsert_object_core(&v.conn, &push("n", 200, shown, None, sent(None))).unwrap();
        assert_eq!((row(&v, "n").0.as_str(), original_text(&v, "n")), (shown, None));
    }

    fn original_text(v: &TestVault, id: &str) -> Option<String> {
        row(v, id).1.as_deref().and_then(TranscriptOriginal::parse).map(|o| o.text)
    }

    fn stale(v: &TestVault, id: &str) -> bool {
        v.conn.query_row("SELECT transcript_original_stale FROM objects WHERE id = ?1", [id], |r| r.get::<_, i64>(0)).unwrap() == 1
    }

    fn by(v: &TestVault, id: &str) -> Option<String> {
        v.conn.query_row("SELECT transcript_by FROM objects WHERE id = ?1", [id], |r| r.get(0)).unwrap()
    }

    /// Fix round 1 (B1): an older phone knows nothing of originals. Its rename (the same words,
    /// in either script) keeps the stored original current. Round 8: its new words, or an
    /// explicit `null` with new words, keep it too, marked stale; nothing is deleted.
    #[test]
    fn v0_37_1_an_older_phones_rename_keeps_the_original_and_new_words_mark_it_stale() {
        let v = TestVault::new();
        upsert_object_core(&v.conn, &push("m1", 200, LATIN, None, hindi(HINDI))).unwrap();
        // A v0.37 phone renames it: no field, the Latin words it pulled.
        upsert_object_core(&v.conn, &IncomingObject { title: Some("Renamed".into()), ..push("m1", 300, LATIN, None, None) }).unwrap();
        assert_eq!(original_text(&v, "m1").as_deref(), Some(HINDI), "a rename keeps it");
        // The same words in the other script are still the same words.
        upsert_object_core(&v.conn, &push("m1", 400, HINDI, None, None)).unwrap();
        assert_eq!(original_text(&v, "m1").as_deref(), Some(HINDI));
        assert_eq!(row(&v, "m1").0, LATIN, "and shown in this desktop's script");
        assert!(!stale(&v, "m1"));
        // New words from it: kept, marked stale.
        upsert_object_core(&v.conn, &push("m1", 500, "Water the fern.", None, None)).unwrap();
        assert_eq!((row(&v, "m1").0.as_str(), original_text(&v, "m1").as_deref()), ("Water the fern.", Some(HINDI)));
        assert!(stale(&v, "m1"));
        // A v0.37.1 phone's explicit null with new words: the same.
        upsert_object_core(&v.conn, &push("m2", 200, LATIN, None, hindi(HINDI))).unwrap();
        upsert_object_core(&v.conn, &push("m2", 300, "Water the fern.", None, Some(None))).unwrap();
        assert_eq!(original_text(&v, "m2").as_deref(), Some(HINDI));
        assert!(stale(&v, "m2"));
        // A later explicit original replaces it and clears the mark.
        upsert_object_core(&v.conn, &push("m2", 400, LATIN, None, hindi(HINDI))).unwrap();
        assert!(!stale(&v, "m2"));
        assert_eq!(row(&v, "m2").0, LATIN);
    }

    /// Fix round 2 (NEW-1), the reviewer's second scenario: phone A (v0.37.1) records a Hindi
    /// memo and the desktop stores its original; phone B pulled the memo on v0.37, upgrades (its
    /// migration 18 leaves the column empty) and renames it, pushing an explicit null with the
    /// same words and no `transcriptBy`. The desktop keeps the original, in either script.
    #[test]
    fn v0_37_1_a_later_upgraded_phones_null_on_the_same_words_keeps_the_original() {
        let v = TestVault::new();
        upsert_object_core(&v.conn, &push("m1", 200, LATIN, None, hindi(HINDI))).unwrap();
        let rename = IncomingObject { title: Some("Renamed".into()), ..push("m1", 300, LATIN, None, Some(None)) };
        upsert_object_core(&v.conn, &rename).unwrap();
        assert_eq!(original_text(&v, "m1").as_deref(), Some(HINDI), "kept");
        upsert_object_core(&v.conn, &push("m1", 400, HINDI, None, Some(None))).unwrap();
        assert_eq!(original_text(&v, "m1").as_deref(), Some(HINDI), "the same words in Devanagari too");
        // So the pull serves it back to phone A, and a toggle still converts it.
        assert_eq!(apply_script(&v.conn, HindiScript::Devanagari).unwrap(), 1);
        assert_eq!(row(&v, "m1").0, HINDI);
    }

    /// Fix round 1 (B3): acceptance is about the recognizer's words. The same original arriving
    /// again in the other script (a phone that has not pulled the acceptance, renaming) is not a
    /// new cut-short transcript, on the last-write-wins path and on the transcript-only one.
    #[test]
    fn v0_37_1_an_accepted_partial_is_not_flagged_again_by_its_own_original_in_another_script() {
        let v = TestVault::new();
        upsert_object_core(&v.conn, &push("m1", 200, LATIN, Some("mobile_partial"), hindi(HINDI))).unwrap();
        assert_eq!(by(&v, "m1").as_deref(), Some("mobile_partial"));
        v.conn.execute("UPDATE objects SET transcript_by = NULL, transcript_flagged_at = NULL WHERE id = 'm1'", []).unwrap();
        // The phone, switched to Devanagari, renames it with its old mark.
        upsert_object_core(
            &v.conn,
            &IncomingObject { title: Some("Renamed".into()), ..push("m1", 300, HINDI, Some("mobile_partial"), hindi(HINDI)) },
        )
        .unwrap();
        assert_eq!(by(&v, "m1"), None, "still accepted (last-write-wins path)");
        // A rename here makes the row newer; the phone's push then reaches only the transcript.
        v.conn.execute("UPDATE objects SET title = 'Desk', modified_at = 10000 WHERE id = 'm1'", []).unwrap();
        upsert_object_core(&v.conn, &push("m1", 5000, HINDI, Some("mobile_partial"), hindi(HINDI))).unwrap();
        assert_eq!(by(&v, "m1"), None, "still accepted (transcript-only path)");
    }

    /// Fix round 1 (B3): two different originals that display alike (पिता and पीता are both
    /// "pita") are different words: a new cut-short re-run is flagged.
    #[test]
    fn v0_37_1_a_new_partial_that_only_displays_alike_is_flagged() {
        let v = TestVault::new();
        assert_eq!(romanize_hindi("पिता"), romanize_hindi("पीता"), "the collision this guards");
        upsert_object_core(&v.conn, &push("m1", 200, "pita", Some("mobile_partial"), hindi("पिता"))).unwrap();
        v.conn.execute("UPDATE objects SET transcript_by = NULL, transcript_flagged_at = NULL WHERE id = 'm1'", []).unwrap();
        upsert_object_core(&v.conn, &push("m1", 300, "pita", Some("mobile_partial"), hindi("पीता"))).unwrap();
        assert_eq!(by(&v, "m1").as_deref(), Some("mobile_partial"));
        assert_eq!(original_text(&v, "m1").as_deref(), Some("पीता"));
    }

    /// Fix round 1 (S1): the desktop's transcript of the same original keeps the phone draft's
    /// timed lines (in the original too, so a toggle still has them); an original that only
    /// displays alike is new words, and its stale lines go.
    #[test]
    fn v0_37_1_the_desktops_matching_transcript_keeps_the_phones_timed_original() {
        let v = TestVault::new();
        let seg = |a, b, t: &str| TranscriptSegment { start_ms: a, end_ms: b, text: t.to_string() };
        let timed = TranscriptOriginal {
            text: HINDI.to_string(),
            segments: Some(vec![seg(0, 900, "मुझे नहीं पता"), seg(900, 2000, "कल मिलते हैं")]),
            spellings: None,
            clean: None,
        };
        let draft = IncomingObject {
            transcript_segments: Some(Some(vec![seg(0, 900, "Mujhe nahi pata"), seg(900, 2000, "kal milte hain")])),
            ..push("m1", 200, LATIN, Some("mobile_draft"), Some(Some(timed.clone())))
        };
        upsert_object_core(&v.conn, &draft).unwrap();
        write_desktop_transcript(&v.conn, "m1", HINDI, 1_000).unwrap();
        let stored = TranscriptOriginal::parse(row(&v, "m1").1.as_deref().unwrap()).unwrap();
        assert_eq!(stored, timed, "the original keeps its lines");
        assert_eq!(apply_script(&v.conn, HindiScript::Devanagari).unwrap(), 1);
        assert!(row(&v, "m1").2.unwrap().contains("कल मिलते हैं"), "and a toggle still has them");

        let other = IncomingObject {
            transcript_segments: Some(Some(vec![seg(0, 900, "पिता")])),
            ..push("m2", 200, "पिता", Some("mobile_draft"), Some(Some(TranscriptOriginal { text: "पिता".into(), segments: Some(vec![seg(0, 900, "पिता")]), spellings: None, clean: None })))
        };
        upsert_object_core(&v.conn, &other).unwrap();
        apply_script(&v.conn, HindiScript::Latin).unwrap();
        write_desktop_transcript(&v.conn, "m2", "पीता", 1_000).unwrap();
        let (text, original, segments, _, _) = row(&v, "m2");
        assert_eq!(text, "Pita");
        assert_eq!(TranscriptOriginal::parse(&original.unwrap()).unwrap().text, "पीता");
        assert_eq!(segments, None, "the old lines timed other words");
    }

    /// Fix round 1 (S7): a memo trashed in Latin, the script switched, then restored: its search
    /// text follows the words it now shows.
    #[test]
    fn v0_37_1_restoring_a_memo_refreshes_its_search_text_in_the_current_script() {
        let v = TestVault::new();
        upsert_object_core(&v.conn, &push("m1", 200, LATIN, None, hindi(HINDI))).unwrap();
        crate::jobs::enqueue_embed(&v.conn, "m1").unwrap();
        let text = |v: &TestVault| -> String {
            v.conn.query_row("SELECT content_text FROM objects WHERE id = 'm1'", [], |r| r.get(0)).unwrap()
        };
        assert!(text(&v).contains("milte"));
        crate::commands::objects::delete_object_core(&v.conn, "m1").unwrap();
        apply_script(&v.conn, HindiScript::Devanagari).unwrap();
        crate::trash::restore_object_core(&v.conn, "m1").unwrap();
        assert!(text(&v).contains("मिलते"), "search text in Devanagari: {}", text(&v));
    }

    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct MemoParity {
        shown: Vec<ShownCase>,
        learn: Vec<LearnCase>,
        represents: Vec<RepresentsCase>,
        classify: Vec<ClassifyCase>,
        suggestions: Vec<SuggestionCase>,
        pinned: Vec<PinnedCase>,
        pinned_represents: Vec<PinnedRepresentsCase>,
        capitals: Vec<CapitalCase>,
    }
    #[derive(Deserialize)]
    struct PinnedCase {
        original: TranscriptOriginal,
        script: String,
        output: ShownOut,
    }
    #[derive(Deserialize)]
    struct PinnedRepresentsCase {
        original: TranscriptOriginal,
        words: String,
        output: bool,
    }
    #[derive(Deserialize)]
    struct CapitalCase {
        text: String,
        output: String,
    }
    #[derive(Deserialize)]
    struct ClassifyCase {
        word: String,
        before: String,
        latin: String,
        output: String,
    }
    #[derive(Deserialize)]
    struct SuggestionCase {
        original: String,
        edited: String,
        output: Vec<LearnedOut>,
    }
    #[derive(Deserialize)]
    struct ShownCase {
        original: TranscriptOriginal,
        script: String,
        overrides: Vec<(String, String)>,
        output: ShownOut,
    }
    #[derive(Deserialize)]
    struct ShownOut {
        text: String,
        segments: Option<Vec<TranscriptSegment>>,
    }
    #[derive(Deserialize)]
    struct LearnCase {
        original: String,
        edited: String,
        overrides: Vec<(String, String)>,
        output: Vec<LearnedOut>,
    }
    #[derive(Deserialize)]
    struct LearnedOut {
        word: String,
        latin: String,
    }
    #[derive(Deserialize)]
    struct RepresentsCase {
        original: TranscriptOriginal,
        words: String,
        overrides: Vec<(String, String)>,
        output: bool,
    }

    /// Round 3: the memo-level rules — the shown transcript (capital, overrides, lines),
    /// learning from a hand edit, `represents` — write exactly what the TypeScript copy writes.
    #[test]
    fn v0_37_1_rust_memo_rules_match_the_typescript_ones() {
        let p: MemoParity =
            serde_json::from_str(include_str!("../../../../../packages/shared/romanize/romanize-memo-parity.json")).unwrap();
        assert!(p.shown.len() >= 16 && p.learn.len() >= 10 && p.represents.len() >= 5);
        for c in &p.shown {
            let o: Overrides = c.overrides.iter().cloned().collect();
            let (text, segments) = c.original.shown_with(HindiScript::parse(&c.script), &o);
            assert_eq!((text.as_str(), &segments), (c.output.text.as_str(), &c.output.segments), "{:?} {}", c.original.text, c.script);
        }
        for c in &p.learn {
            let o: Overrides = c.overrides.iter().cloned().collect();
            let got = learn_romanizations(&c.original, &c.edited, &o);
            let want: Vec<(String, String)> = c.output.iter().map(|l| (l.word.clone(), l.latin.clone())).collect();
            assert_eq!(got, want, "{} -> {}", c.original, c.edited);
        }
        for c in &p.represents {
            let o: Overrides = c.overrides.iter().cloned().collect();
            assert_eq!(c.original.represents(&c.words, &o), c.output, "{}", c.words);
        }
        // Round 6: the learning classifier and the suggestions it leaves.
        assert!(p.classify.len() >= 80 && p.suggestions.len() >= 4);
        for c in &p.classify {
            assert_eq!(classify_correction(&c.word, &c.before, &c.latin), c.output, "{} {} -> {}", c.word, c.before, c.latin);
        }
        // Round 7: pinned spellings (review B2/B1) and the capital on mixed scripts (N2).
        assert!(p.pinned.len() >= 4 && p.pinned_represents.len() >= 3 && p.capitals.len() >= 5);
        for c in &p.pinned {
            let (text, segments) = c.original.shown_own(HindiScript::parse(&c.script));
            assert_eq!((text.as_str(), &segments), (c.output.text.as_str(), &c.output.segments), "{:?} {}", c.original.text, c.script);
        }
        for c in &p.pinned_represents {
            assert_eq!(c.original.represents(&c.words, &Overrides::new()), c.output, "{}", c.words);
        }
        for c in &p.capitals {
            assert_eq!(capitalize_first_letter(&c.text), c.output, "{}", c.text);
        }
        for c in &p.suggestions {
            let want: Vec<(String, String)> = c.output.iter().map(|l| (l.word.clone(), l.latin.clone())).collect();
            assert_eq!(spelling_suggestions(&c.original, &c.edited, &Overrides::new()), want, "{} -> {}", c.original, c.edited);
        }
    }

    /// Round 6 (the user's decision of 2026-12-13, B-1 option c): a desktop hand edit teaches
    /// nothing by itself; what looks like a spelling fix is offered (a grammar fix is not), a yes
    /// stores it, and it spells new memos only — no other memo is rewritten. A delete is a
    /// tombstone that syncs and stops it applying.
    #[test]
    fn v0_37_1_a_spelling_is_learned_only_on_yes_and_applies_to_new_memos() {
        let v = TestVault::new();
        upsert_object_core(&v.conn, &push("m1", 200, "Woh kal aaya kupan", None, hindi("वो कल आया कूपन"))).unwrap();
        upsert_object_core(&v.conn, &push("m2", 200, "Kupan dekho", None, hindi("कूपन देखो"))).unwrap();
        let edit = "Woh kal aayi coupon";
        let asked = memo_spelling_suggestions(&v.conn, "m1", edit).unwrap();
        assert_eq!(asked, vec![(normalize_devanagari("कूपन"), "coupon".to_string())], "aaya -> aayi is a different word");
        set_memo_transcript_core(&v.conn, "m1", edit, 1_000).unwrap();
        assert!(load_overrides(&v.conn).is_empty(), "nothing learned without a yes");
        learn_spelling(&v.conn, "कूपन", "coupon", 1_100).unwrap();
        assert_eq!(load_overrides(&v.conn).get(&normalize_devanagari("कूपन")).map(String::as_str), Some("coupon"));
        assert_eq!(row(&v, "m2").0, "Kupan dekho", "no memo is rewritten when a spelling is learned");
        // A new memo uses it.
        upsert_object_core(&v.conn, &push("m3", 200, "x", Some("mobile_draft"), None)).unwrap();
        write_desktop_transcript(&v.conn, "m3", "कूपन आया", 3_000).unwrap();
        assert_eq!(row(&v, "m3").0, "Coupon aaya");
        // The edited memo is the user's now: a second edit is no correction of the romanizer.
        assert!(memo_spelling_suggestions(&v.conn, "m1", "Woh kal aayi cupon").unwrap().is_empty());
        // A delete is a tombstone the phone pulls; new memos stop using it.
        forget_spelling(&v.conn, "कूपन", 3_500).unwrap();
        assert!(load_overrides(&v.conn).is_empty());
        let listed = list_overrides(&v.conn).unwrap();
        assert!(listed.len() == 1 && listed[0].deleted && listed[0].updated_at == 3_500);
        upsert_object_core(&v.conn, &push("m4", 200, "x", Some("mobile_draft"), None)).unwrap();
        write_desktop_transcript(&v.conn, "m4", "कूपन आया", 4_000).unwrap();
        assert_eq!(row(&v, "m4").0, "Kupan aaya");
        // An older spelling arriving later does not undo the delete; a newer one does.
        let o = |l: &str, t: i64, del: bool| RomanizeOverride { word: "कूपन".into(), latin: l.into(), updated_at: t, deleted: del };
        assert_eq!(merge_overrides(&v.conn, &[o("coupon", 3_400, false)]).unwrap(), 0);
        assert_eq!(merge_overrides(&v.conn, &[o("koopon", 3_600, false)]).unwrap(), 1);
        assert_eq!(load_overrides(&v.conn).get(&normalize_devanagari("कूपन")).map(String::as_str), Some("koopon"));
        assert_eq!(merge_overrides(&v.conn, &[o("koopon", 3_700, true)]).unwrap(), 1, "a phone's newer delete wins");
        assert!(list_learned_spellings(&v.conn).unwrap().is_empty());
    }

    /// Round 6 (review N-7): a v0.37 phone pushes a Hindi memo in Devanagari with no original; it
    /// gets its original on arrival and shows in the Vault's script at once (no Vault reopen). A
    /// hand-edited one is left alone.
    #[test]
    fn v0_37_1_an_old_phones_devanagari_push_follows_the_setting_at_once() {
        let v = TestVault::new();
        upsert_object_core(&v.conn, &push("old", 200, HINDI, None, None)).unwrap();
        assert_eq!(row(&v, "old").0, LATIN);
        assert_eq!(original_text(&v, "old").as_deref(), Some(HINDI));
        upsert_object_core(&v.conn, &push("edited", 200, HINDI, Some("user"), None)).unwrap();
        assert_eq!(row(&v, "edited").0, HINDI);
        assert_eq!(original_text(&v, "edited"), None);
    }

    /// Round 6 (review N-4): while an edited memo shows its original, it has the original's
    /// timed lines; back on the edit, none.
    #[test]
    fn v0_37_1_the_original_shows_with_its_timed_lines() {
        let v = TestVault::new();
        let seg = |a, b, t: &str| TranscriptSegment { start_ms: a, end_ms: b, text: t.to_string() };
        let segs = vec![seg(0, 900, "मुझे नहीं पता"), seg(900, 2000, "कल मिलते हैं")];
        let original = TranscriptOriginal { text: HINDI.to_string(), segments: Some(segs.clone()), spellings: None, clean: None };
        upsert_object_core(&v.conn, &push("m", 200, LATIN, None, Some(Some(original)))).unwrap();
        set_memo_transcript_core(&v.conn, "m", "Mujhe nahi pata!", 1_000).unwrap();
        apply_script(&v.conn, HindiScript::Devanagari).unwrap();
        crate::commands::objects::set_transcript_view_core(&v.conn, "m", "original", 2_000).unwrap();
        let stored: Vec<TranscriptSegment> = serde_json::from_str(row(&v, "m").2.as_deref().unwrap()).unwrap();
        assert_eq!(stored, segs);
        crate::commands::objects::set_transcript_view_core(&v.conn, "m", "edit", 3_000).unwrap();
        assert_eq!(row(&v, "m").2, None);
    }

    /// Round 7 (review B1): an older phone's push of the words this desktop already has — the
    /// user's edit, or a memo spelled with a since-deleted spelling — keeps the original.
    #[test]
    fn v0_37_1_an_older_phones_echo_of_the_same_words_keeps_the_original() {
        let v = TestVault::new();
        upsert_object_core(&v.conn, &push("m", 200, LATIN, None, hindi(HINDI))).unwrap();
        let edit = "Mujhe nahi pata, kal milte hain!";
        set_memo_transcript_core(&v.conn, "m", edit, 1_000).unwrap();
        // An unversioned older phone renames it, echoing the edited words and saying nothing of originals.
        upsert_object_core(&v.conn, &push("m", 5_000, edit, Some("user"), None)).unwrap();
        assert_eq!(original_text(&v, "m").as_deref(), Some(HINDI));
        // A memo spelled with a spelling the user has since deleted.
        learn_spelling(&v.conn, "कूपन", "coupon", 6_000).unwrap();
        upsert_object_core(&v.conn, &push("c", 200, "x", Some("mobile_draft"), None)).unwrap();
        write_desktop_transcript(&v.conn, "c", "कूपन देखो", 6_100).unwrap();
        assert_eq!(row(&v, "c").0, "Coupon dekho");
        forget_spelling(&v.conn, "कूपन", 6_200).unwrap();
        upsert_object_core(&v.conn, &push("c", 9_000, "Coupon dekho", Some("desktop"), None)).unwrap();
        assert_eq!(original_text(&v, "c").as_deref(), Some("कूपन देखो"));
        assert_eq!(row(&v, "c").0, "Coupon dekho");
    }

    /// Round 7 (review B2): learning or deleting a spelling never changes a memo already
    /// transcribed — not on a push, a Vault reopen (`rederive_all`) or a script round trip.
    #[test]
    fn v0_37_1_a_spelling_changes_no_existing_memo_on_push_reopen_or_round_trip() {
        let v = TestVault::new();
        upsert_object_core(&v.conn, &push("m", 200, "Kupan dekho", None, hindi("कूपन देखो"))).unwrap();
        learn_spelling(&v.conn, "कूपन", "coupon", 1_000).unwrap();
        upsert_object_core(&v.conn, &IncomingObject { title: Some("Renamed".into()), ..push("m", 2_000, "Kupan dekho", None, hindi("कूपन देखो")) }).unwrap();
        rederive_all(&v.conn, HindiScript::Latin).unwrap();
        apply_script(&v.conn, HindiScript::Devanagari).unwrap();
        apply_script(&v.conn, HindiScript::Latin).unwrap();
        assert_eq!(row(&v, "m").0, "Kupan dekho");
        // A memo transcribed with the spelling keeps it after the spelling is deleted.
        upsert_object_core(&v.conn, &push("n", 200, "x", Some("mobile_draft"), None)).unwrap();
        write_desktop_transcript(&v.conn, "n", "कूपन लाओ", 3_000).unwrap();
        assert_eq!(row(&v, "n").0, "Coupon lao");
        forget_spelling(&v.conn, "कूपन", 4_000).unwrap();
        rederive_all(&v.conn, HindiScript::Latin).unwrap();
        apply_script(&v.conn, HindiScript::Devanagari).unwrap();
        apply_script(&v.conn, HindiScript::Latin).unwrap();
        assert_eq!(row(&v, "n").0, "Coupon lao");
    }

    /// Round 7 (review S3): a spelling learned elsewhere doesn't hide a question on an older memo.
    #[test]
    fn v0_37_1_an_unrelated_learned_spelling_does_not_hide_a_question() {
        let v = TestVault::new();
        upsert_object_core(&v.conn, &push("m", 200, "Kupan par saphed", None, hindi("कूपन पर सफेद"))).unwrap();
        learn_spelling(&v.conn, "कूपन", "coupon", 1_000).unwrap();
        assert_eq!(
            memo_spelling_suggestions(&v.conn, "m", "Kupan par safed").unwrap(),
            vec![(normalize_devanagari("सफेद"), "safed".to_string())]
        );
    }

    /// Round 7 (review S1): a memo edited before round 4 (no kept edit): the phone's first "Show the
    /// original" sends the kept edit at the same transcript version; the desktop takes it and
    /// shows the original.
    #[test]
    fn v0_37_1_the_first_show_original_on_a_pre_round_4_edit_reaches_the_desktop() {
        let v = TestVault::new();
        upsert_object_core(&v.conn, &push("m", 200, LATIN, None, hindi(HINDI))).unwrap();
        let edit = "Mujhe nahi pata, kal milte hain!";
        set_memo_transcript_core(&v.conn, "m", edit, 1_000).unwrap();
        v.conn.execute("UPDATE objects SET transcript_user_edit = NULL WHERE id = 'm'", []).unwrap();
        let version: i64 = v.conn.query_row("SELECT phone_transcript_at FROM objects WHERE id = 'm'", [], |r| r.get(0)).unwrap();
        let phone = IncomingObject {
            transcript_version: Some(version),
            transcript_user_edit: Some(Some(edit.to_string())),
            transcript_view: Some(Some("original".to_string())),
            ..push("m", 5_000, edit, Some("user"), hindi(HINDI))
        };
        upsert_object_core(&v.conn, &phone).unwrap();
        let kept: (Option<String>, Option<String>) = v
            .conn
            .query_row("SELECT transcript_user_edit, transcript_view FROM objects WHERE id = 'm'", [], |r| Ok((r.get(0)?, r.get(1)?)))
            .unwrap();
        assert_eq!(kept, (Some(edit.to_string()), Some("original".to_string())));
        apply_script(&v.conn, HindiScript::Devanagari).unwrap();
        assert_eq!(row(&v, "m").0, HINDI);
    }

    /// Round 7 (review S4): a Yes on the desktop lands after a tombstone a phone's clock put
    /// ahead; (N3) a changed merge notifies, a replay of it does not.
    #[test]
    fn v0_37_1_a_local_yes_lands_after_a_tombstone_from_a_clock_ahead_and_merges_notify_once() {
        let v = TestVault::new();
        let o = |l: &str, t: i64, del: bool| RomanizeOverride { word: "कूपन".into(), latin: l.into(), updated_at: t, deleted: del };
        let mut notified = 0;
        merge_overrides_notify(&v.conn, &[o("coupon", 5_000, true)], &mut || notified += 1).unwrap();
        merge_overrides_notify(&v.conn, &[o("coupon", 5_000, true)], &mut || notified += 1).unwrap();
        assert_eq!(notified, 1, "a replay of the same spellings is silent");
        learn_spelling(&v.conn, "कूपन", "coupon", 3_000).unwrap();
        assert_eq!(load_overrides(&v.conn).get("कूपन").map(String::as_str), Some("coupon"));
        assert_eq!(list_overrides(&v.conn).unwrap()[0].updated_at, 5_001);
    }

    /// Round 7 (review N3): the route's handler emits `settings-changed` exactly when the merge
    /// notifies (the decision itself is tested above).
    #[test]
    fn v0_37_1_the_overrides_route_emits_settings_changed_when_the_merge_notifies() {
        // A Windows checkout can hold CRLF; the end of the function is found by an LF boundary.
        let src = include_str!("../server/handlers.rs").replace("\r\n", "\n");
        let start = src.find("pub(crate) async fn put_romanize_overrides").unwrap();
        let body = &src[start..start + src[start..].find("\n}\n").unwrap()];
        assert!(body.contains("merge_overrides_notify(conn, &body.overrides, &mut || changed = true)"));
        assert!(body.contains("if changed {") && body.contains("app.emit(crate::vault::SETTINGS_CHANGED_EVENT, ())"));
    }

    /// Round 8 (review of round 7, finding 1 on the desktop): after the revision-4 re-derive, an
    /// older phone's rename replaying round 6's words keeps the only original, marked stale.
    #[test]
    fn v0_37_1_round8_an_older_phones_rename_with_round_6_words_keeps_the_original() {
        let v = TestVault::new();
        let seg = |a, b, t: &str| TranscriptSegment { start_ms: a, end_ms: b, text: t.to_string() };
        let original = TranscriptOriginal { text: "कलम उठाओ".into(), segments: Some(vec![seg(0, 900, "कलम उठाओ")]), spellings: None, clean: None };
        upsert_object_core(&v.conn, &push("m", 200, "x", None, Some(Some(original.clone())))).unwrap();
        v.conn.execute("UPDATE objects SET content = ?1 WHERE id = 'm'", [wrap_plain_text("Column uthao")]).unwrap();
        rederive_all(&v.conn, HindiScript::Latin).unwrap();
        assert_eq!(row(&v, "m").0, "Kalam uthao");
        upsert_object_core(&v.conn, &IncomingObject { title: Some("Renamed".into()), ..push("m", 9_000, "Column uthao", None, None) }).unwrap();
        assert_eq!(TranscriptOriginal::parse(row(&v, "m").1.as_deref().unwrap()), Some(original));
        assert!(stale(&v, "m"));
        assert_eq!(row(&v, "m").0, "Column uthao");
        apply_script(&v.conn, HindiScript::Devanagari).unwrap();
        assert_eq!(row(&v, "m").0, "Column uthao", "nothing derives over the words while stale");
        // Served as null with the mark; the timing pass leaves the original alone.
        let served = fetch_one(&v.conn, "m").unwrap();
        assert_eq!((served.transcript_original, served.transcript_original_stale), (Some(None), Some(true)));
    }

    /// Round 8 (finding 2): a round-6 phone pushes the same original rebuilt without its pinned
    /// spellings; the stored pins stay.
    #[test]
    fn v0_37_1_round8_a_round_6_peer_keeps_the_stored_pins() {
        let v = TestVault::new();
        let pinned = TranscriptOriginal {
            text: "कूपन देखो".into(),
            segments: None,
            spellings: Some([("कूपन".to_string(), "coupon".to_string())].into_iter().collect()),
            clean: None,
        };
        upsert_object_core(&v.conn, &push("m", 200, "Coupon dekho", None, Some(Some(pinned.clone())))).unwrap();
        assert_eq!(row(&v, "m").0, "Coupon dekho");
        upsert_object_core(&v.conn, &IncomingObject { title: Some("Renamed".into()), ..push("m", 300, "Coupon dekho", None, hindi("कूपन देखो")) }).unwrap();
        assert_eq!(TranscriptOriginal::parse(row(&v, "m").1.as_deref().unwrap()).unwrap().spellings, pinned.spellings);
        rederive_all(&v.conn, HindiScript::Latin).unwrap();
        assert_eq!(row(&v, "m").0, "Coupon dekho");
    }

    /// Round 8 (finding 3): the same display with new timings and an explicit `null` is new words:
    /// kept stale, the new timings shown, nothing derived over them.
    #[test]
    fn v0_37_1_round8_the_same_words_with_new_timings_are_new_words() {
        let v = TestVault::new();
        let seg = |a, b, t: &str| TranscriptSegment { start_ms: a, end_ms: b, text: t.to_string() };
        let original = TranscriptOriginal { text: "कलम उठाओ".into(), segments: Some(vec![seg(0, 900, "कलम उठाओ")]), spellings: None, clean: None };
        upsert_object_core(&v.conn, &push("m", 200, "x", None, Some(Some(original)))).unwrap();
        let shown = row(&v, "m").0;
        let newer = IncomingObject {
            transcript_segments: Some(Some(vec![seg(300, 2_300, &shown)])),
            ..push("m", 9_000, &shown, Some("desktop"), Some(None))
        };
        upsert_object_core(&v.conn, &newer).unwrap();
        assert!(stale(&v, "m"));
        apply_script(&v.conn, HindiScript::Devanagari).unwrap();
        let (text, _, segments, _, _) = row(&v, "m");
        assert_eq!(text, shown);
        assert_eq!(serde_json::from_str::<Vec<TranscriptSegment>>(&segments.unwrap()).unwrap(), vec![seg(300, 2_300, &shown)]);
    }

    /// Round 8: a round-8 phone pushes its stale original as `null` with the mark; the desktop keeps
    /// its own copy and marks it stale, whatever the words.
    #[test]
    fn v0_37_1_round8_a_phones_stale_mark_keeps_the_desktops_original_stale() {
        let v = TestVault::new();
        upsert_object_core(&v.conn, &push("m", 200, LATIN, None, hindi(HINDI))).unwrap();
        let marked = IncomingObject { transcript_original_stale: Some(true), ..push("m", 300, LATIN, None, Some(None)) };
        upsert_object_core(&v.conn, &marked).unwrap();
        assert_eq!(original_text(&v, "m").as_deref(), Some(HINDI));
        assert!(stale(&v, "m"));
        // The desktop's own new transcript clears it.
        write_desktop_transcript(&v.conn, "m", HINDI, 1_000).unwrap();
        assert!(!stale(&v, "m"));
    }

    fn seg(a: i64, b: i64, t: &str) -> TranscriptSegment {
        TranscriptSegment { start_ms: a, end_ms: b, text: t.to_string() }
    }

    fn column_of(v: &TestVault, id: &str, col: &str) -> Option<String> {
        v.conn.query_row(&format!("SELECT {col} FROM objects WHERE id = ?1"), [id], |r| r.get(0)).unwrap()
    }

    /// Round 9 (review of round 8, finding 1): a same-id row arriving as another type (a note, no
    /// original) keeps the memo's original, its lines, pins, edit and view on the row, untouched.
    #[test]
    fn v0_37_1_round9_a_type_change_keeps_the_original_columns() {
        let v = TestVault::new();
        let original = TranscriptOriginal {
            text: "कूपन देखो".into(),
            segments: Some(vec![seg(0, 900, "कूपन देखो")]),
            spellings: Some([("कूपन".to_string(), "coupon".to_string())].into_iter().collect()),
            clean: None,
        };
        upsert_object_core(&v.conn, &push("m", 200, "Coupon dekho", None, Some(Some(original.clone())))).unwrap();
        let before = (column_of(&v, "m", "transcript_original"), column_of(&v, "m", "transcript_segments"));
        assert!(before.0.is_some() && before.1.is_some());
        let note = IncomingObject { r#type: "note".into(), ..push("m", 9_000, "Some note words", None, None) };
        upsert_object_core(&v.conn, &note).unwrap();
        let kind: String = v.conn.query_row("SELECT type FROM objects WHERE id = 'm'", [], |r| r.get(0)).unwrap();
        assert_eq!(kind, "note");
        assert_eq!((column_of(&v, "m", "transcript_original"), column_of(&v, "m", "transcript_segments")), before);
        assert_eq!(TranscriptOriginal::parse(&before.0.unwrap()), Some(original));
        assert!(!stale(&v, "m"));
    }

    /// Round 9 (finding 2): an older phone's new cut-short words (`mobile_partial`, no original) on a
    /// memo whose incomplete transcript was accepted stay marked Incomplete, though the desktop
    /// keeps its original (stale): the retained original is not the phone's.
    #[test]
    fn v0_37_1_round9_a_retained_original_never_hides_a_new_incomplete_transcript() {
        let v = TestVault::new();
        upsert_object_core(&v.conn, &push("m", 200, LATIN, None, hindi(HINDI))).unwrap();
        assert_eq!(by(&v, "m"), None);
        upsert_object_core(&v.conn, &push("m", 300, "Water the fern", Some("mobile_partial"), None)).unwrap();
        assert_eq!(by(&v, "m").as_deref(), Some("mobile_partial"));
        let flagged: Option<i64> = v.conn.query_row("SELECT transcript_flagged_at FROM objects WHERE id = 'm'", [], |r| r.get(0)).unwrap();
        assert!(flagged.is_some(), "the auto-accept clock runs");
        assert_eq!(original_text(&v, "m").as_deref(), Some(HINDI));
        assert!(stale(&v, "m"));
        // The transcript-only fallback (a rename here made the row newer) decides the same way.
        upsert_object_core(&v.conn, &push("n", 200, LATIN, None, hindi(HINDI))).unwrap();
        v.conn.execute("UPDATE objects SET modified_at = 5000, title = 'Renamed here' WHERE id = 'n'", []).unwrap();
        upsert_object_core(&v.conn, &push("n", 400, "Water the fern", Some("mobile_partial"), None)).unwrap();
        assert_eq!(by(&v, "n").as_deref(), Some("mobile_partial"));
        assert_eq!(original_text(&v, "n").as_deref(), Some(HINDI));
    }

    /// Round 9 (finding 3): a stale original and a kept edit at transcript version 20; the phone
    /// pushes the same edit at the same version with its explicit original: the mark clears.
    #[test]
    fn v0_37_1_round9_an_explicit_original_clears_the_mark_at_an_equal_version() {
        let v = TestVault::new();
        upsert_object_core(&v.conn, &push("m", 200, LATIN, None, hindi(HINDI))).unwrap();
        // Round 10: the version is the edit's time on the phone's clock, after the capture push
        // (200) stamped the memo, as in real use; the recovery now needs it at least as new as
        // the stored version.
        let edit = |modified_at, original| IncomingObject {
            transcript_version: Some(2_000),
            transcript_user_edit: Some(Some("Mujhe nahi pata, kal milenge".to_string())),
            ..push("m", modified_at, "Mujhe nahi pata, kal milenge", Some("user"), original)
        };
        upsert_object_core(&v.conn, &IncomingObject { transcript_original_stale: Some(true), ..edit(300, Some(None)) }).unwrap();
        assert!(stale(&v, "m"));
        assert_eq!(by(&v, "m").as_deref(), Some("user"));
        upsert_object_core(&v.conn, &IncomingObject { title: Some("Renamed".into()), ..edit(400, hindi(HINDI)) }).unwrap();
        assert!(!stale(&v, "m"), "the explicit original clears the mark");
        assert_eq!(original_text(&v, "m").as_deref(), Some(HINDI));
        assert_eq!(row(&v, "m").0, "Mujhe nahi pata, kal milenge", "the edit still shows");
    }

    /// Round 9 (finding 4): a peer `PATCH` writing new words into a voice memo marks its original
    /// stale (the push's rule), so a script change or a Vault reopen never puts the old words back;
    /// a `PATCH` with words the memo already shows keeps it current.
    #[test]
    fn v0_37_1_round9_a_peer_patch_with_new_words_marks_the_original_stale() {
        let v = TestVault::new();
        upsert_object_core(&v.conn, &push("m", 200, LATIN, None, hindi(HINDI))).unwrap();
        let patch = |words: &str| -> crate::server::handlers::PatchRequest {
            serde_json::from_value(serde_json::json!({ "content": wrap_plain_text(words), "modifiedAt": 9_000_000_000_000i64 })).unwrap()
        };
        crate::server::handlers::patch_object_write(&v.conn, "m", &patch(LATIN)).unwrap();
        assert!(!stale(&v, "m"));
        crate::server::handlers::patch_object_write(&v.conn, "m", &patch("Water the fern.")).unwrap();
        assert!(stale(&v, "m"));
        assert_eq!(original_text(&v, "m").as_deref(), Some(HINDI));
        apply_script(&v.conn, HindiScript::Devanagari).unwrap();
        rederive_all(&v.conn, HindiScript::Latin).unwrap();
        assert_eq!(row(&v, "m").0, "Water the fern.");
        let served = fetch_one(&v.conn, "m").unwrap();
        assert_eq!((served.transcript_original, served.transcript_original_stale), (Some(None), Some(true)));
    }

    /// Round 9 (finding 5): an older phone's timing lines added to the same words keep the original
    /// current, and the untimed original takes them; the script switch keeps the times.
    #[test]
    fn v0_37_1_round9_lines_added_to_the_same_words_keep_the_original_current() {
        let v = TestVault::new();
        upsert_object_core(&v.conn, &push("m", 200, LATIN, None, hindi(HINDI))).unwrap();
        assert_eq!(row(&v, "m").2, None);
        let lines = vec![seg(0, 1_000, "Mujhe nahi pata"), seg(1_000, 2_500, "kal milte hain")];
        upsert_object_core(&v.conn, &IncomingObject { transcript_segments: Some(Some(lines)), ..push("m", 300, LATIN, None, None) }).unwrap();
        assert!(!stale(&v, "m"));
        let original = TranscriptOriginal::parse(row(&v, "m").1.as_deref().unwrap()).unwrap();
        assert_eq!(original.segments, Some(vec![seg(0, 1_000, "मुझे नहीं पता"), seg(1_000, 2_500, "कल मिलते हैं")]));
        apply_script(&v.conn, HindiScript::Devanagari).unwrap();
        let (text, _, segments, _, _) = row(&v, "m");
        assert_eq!(text, HINDI);
        assert_eq!(serde_json::from_str::<Vec<TranscriptSegment>>(&segments.unwrap()).unwrap()[1], seg(1_000, 2_500, "कल मिलते हैं"));
    }

    #[test]
    fn v0_37_1_round9_lines_spread_over_an_untimed_original_in_order() {
        let o = TranscriptOriginal { text: "चैट जीपीटी खोलो अभी".into(), segments: None, spellings: None, clean: None };
        // "ChatGPT kholo abhi": one word fewer on the lines than in the original.
        let timed = time_original_by_lines(&o, &[seg(0, 500, "ChatGPT kholo"), seg(500, 900, "abhi")], no_overrides()).unwrap();
        assert_eq!(timed.segments, Some(vec![seg(0, 500, "चैट जीपीटी खोलो"), seg(500, 900, "अभी")]));
        assert_eq!(time_original_by_lines(&timed, &[seg(0, 9, "x")], no_overrides()), None, "a timed original keeps its own lines");
    }

    /// Round 10 (tmp/review-v0.37.1-round9.md, finding 3): a proportional split cut the loanword
    /// phrase `चैट जीपीटी` ("ChatGPT") in two, so the Latin lines read "Abhi chat" / "GPT kholo"
    /// under the words "Abhi ChatGPT kholo" and no line matched the words.
    #[test]
    fn v0_37_1_round10_a_loanword_phrase_is_never_cut_in_two() {
        let o = TranscriptOriginal { text: "अभी चैट जीपीटी खोलो".into(), segments: None, spellings: None, clean: None };
        assert_eq!(o.shown_own(HindiScript::Latin).0, "Abhi ChatGPT kholo");
        let timed = time_original_by_lines(&o, &[seg(0, 500, "Abhi"), seg(500, 1_000, "ChatGPT kholo")], no_overrides()).unwrap();
        assert_eq!(timed.segments, Some(vec![seg(0, 500, "अभी"), seg(500, 1_000, "चैट जीपीटी खोलो")]));
        assert_eq!(timed.shown_own(HindiScript::Latin).1, Some(vec![seg(0, 500, "Abhi"), seg(500, 1_000, "ChatGPT kholo")]));
        let deva = time_original_by_lines(&o, &[seg(0, 500, "अभी"), seg(500, 1_000, "चैट जीपीटी खोलो")], no_overrides()).unwrap();
        assert_eq!(deva.segments, timed.segments);
        // Lines that themselves split the phrase (a pre-loanword peer) become one line over both times.
        let joined = time_original_by_lines(&o, &[seg(0, 500, "Abhi chait"), seg(500, 1_000, "jipiti kholo")], no_overrides()).unwrap();
        assert_eq!(joined.segments, Some(vec![seg(0, 1_000, "अभी चैट जीपीटी खोलो")]));
        assert_eq!(joined.shown_own(HindiScript::Latin).1, Some(vec![seg(0, 1_000, "Abhi ChatGPT kholo")]));
        assert_eq!(time_original_by_lines(&o, &[seg(0, 500, "Water the"), seg(500, 1_000, "fern")], no_overrides()), None);
    }

    /// Round 3: learned spellings merge per word, the newer `updated_at` winning; nonsense is
    /// refused.
    #[test]
    fn v0_37_1_learned_spellings_merge_newest_first() {
        let v = TestVault::new();
        let o = |w: &str, l: &str, t: i64| RomanizeOverride { word: w.into(), latin: l.into(), updated_at: t, deleted: false };
        assert_eq!(merge_overrides(&v.conn, &[o("टेलीविजन", "television", 100)]).unwrap(), 1);
        assert_eq!(merge_overrides(&v.conn, &[o("टेलीविजन", "telly", 50)]).unwrap(), 0, "older loses");
        assert_eq!(merge_overrides(&v.conn, &[o("टेलीविजन", "TV", 200)]).unwrap(), 1, "newer wins");
        assert_eq!(merge_overrides(&v.conn, &[o("not hindi", "x", 300), o("कल", "two words", 300)]).unwrap(), 0);
        assert_eq!(list_overrides(&v.conn).unwrap(), vec![o(&normalize_devanagari("टेलीविजन"), "TV", 200)]);
    }

    /// Round 3 (the user's decision of 2026-12-12): memos from before v0.37.1 whose transcript is
    /// the recognizer's Devanagari get it as their original and follow the setting; a hand-edited
    /// one and an English one are left alone; running it again changes nothing; no clock moves.
    #[test]
    fn v0_37_1_old_devanagari_memos_are_converted_once() {
        let v = TestVault::new();
        let old = |id: &str, words: &str, by: Option<&str>, segs: Option<&str>| {
            v.conn
                .execute(
                    "INSERT INTO objects (id, type, source, created_at, modified_at, synced_at, content, transcript_by, transcript_segments) \
                     VALUES (?1, 'voice_memo', 'capture_stream', 1, 50, 60, ?2, ?3, ?4)",
                    params![id, wrap_plain_text(words), by, segs],
                )
                .unwrap();
        };
        old("hindi", HINDI, Some("desktop"), Some(r#"[{"startMs":0,"endMs":900,"text":"मुझे नहीं पता"},{"startMs":900,"endMs":2000,"text":"कल मिलते हैं"}]"#));
        old("edited", HINDI, Some("user"), None);
        old("english", "Water the fern.", None, None);
        assert_eq!(apply_script(&v.conn, HindiScript::Latin).unwrap(), 1);
        let (text, original, segments, modified, synced) = row(&v, "hindi");
        assert_eq!(text, LATIN);
        assert_eq!(TranscriptOriginal::parse(original.as_deref().unwrap()).unwrap().segments.unwrap().len(), 2, "its lines kept");
        assert!(segments.unwrap().contains("Mujhe nahi pata"));
        assert_eq!((modified, synced), (50, Some(60)), "no clock moved");
        assert_eq!((row(&v, "edited").0.as_str(), row(&v, "edited").1), (HINDI, None), "a hand edit is untouched");
        assert_eq!(row(&v, "english").1, None);
        assert_eq!(backfill_originals(&v.conn).unwrap(), 0, "once");
    }

    fn edit_and_view(v: &TestVault, id: &str) -> (Option<String>, Option<String>) {
        v.conn.query_row("SELECT transcript_user_edit, transcript_view FROM objects WHERE id = ?1", [id], |r| Ok((r.get(0)?, r.get(1)?))).unwrap()
    }

    /// Round 4 (the user's decision of 2026-12-12): "Show the original Devanagari" never loses
    /// the user's edit. The edit is kept; the view decides which shows; "Back to my edit" brings
    /// it back exactly, paragraphs included; Latin always shows the edit.
    #[test]
    fn v0_37_1_showing_the_original_keeps_the_users_edit_and_comes_back_to_it() {
        use crate::commands::objects::set_transcript_view_core;
        let v = TestVault::new();
        upsert_object_core(&v.conn, &push("m1", 200, LATIN, None, hindi(HINDI))).unwrap();
        let edit = "Mujhe nahi pata!\nKal milte hain, theek?";
        set_memo_transcript_core(&v.conn, "m1", edit, 1_000).unwrap();
        assert_eq!(edit_and_view(&v, "m1"), (Some(edit.to_string()), None));
        apply_script(&v.conn, HindiScript::Devanagari).unwrap();
        let shown = |v: &TestVault| crate::jobs::doc_paragraphs(&v.conn.query_row("SELECT content FROM objects WHERE id = 'm1'", [], |r| r.get::<_, String>(0)).unwrap()).join("\n");
        assert_eq!(shown(&v), edit, "the edit shows until the user asks for the original");
        let before = row(&v, "m1").3;
        set_transcript_view_core(&v.conn, "m1", "original", 2_000).unwrap();
        assert_eq!(shown(&v), HINDI);
        assert_eq!(edit_and_view(&v, "m1"), (Some(edit.to_string()), Some("original".to_string())), "the edit is kept");
        assert!(row(&v, "m1").3 > before, "a user choice: it syncs");
        apply_script(&v.conn, HindiScript::Latin).unwrap();
        assert_eq!(shown(&v), edit, "Latin shows the edit");
        apply_script(&v.conn, HindiScript::Devanagari).unwrap();
        assert_eq!(shown(&v), HINDI, "and Devanagari the chosen original again");
        set_transcript_view_core(&v.conn, "m1", "edit", 3_000).unwrap();
        assert_eq!(shown(&v), edit, "back to the edit, exactly");
        // A new hand edit while the original shows becomes the edit (in Devanagari).
        set_transcript_view_core(&v.conn, "m1", "original", 4_000).unwrap();
        set_memo_transcript_core(&v.conn, "m1", "मुझे पता है", 5_000).unwrap();
        assert_eq!(edit_and_view(&v, "m1"), (Some("मुझे पता है".to_string()), None));
        assert_eq!(shown(&v), "मुझे पता है");
    }

    /// Round 4: a memo edited before round 4 has no kept edit; showing its original first keeps
    /// the words it showed.
    #[test]
    fn v0_37_1_an_older_edit_is_kept_the_first_time_the_original_is_shown() {
        use crate::commands::objects::set_transcript_view_core;
        let v = TestVault::new();
        upsert_object_core(&v.conn, &push("m1", 200, LATIN, None, hindi(HINDI))).unwrap();
        v.conn.execute("UPDATE objects SET transcript_by = 'user', content = ?1 WHERE id = 'm1'", [wrap_plain_text("mujhe nahi pata!")]).unwrap();
        assert_eq!(edit_and_view(&v, "m1"), (None, None));
        apply_script(&v.conn, HindiScript::Devanagari).unwrap();
        assert_eq!(row(&v, "m1").0, "mujhe nahi pata!", "no kept edit: left as it is");
        set_transcript_view_core(&v.conn, "m1", "original", 2_000).unwrap();
        assert_eq!(row(&v, "m1").0, HINDI);
        set_transcript_view_core(&v.conn, "m1", "edit", 3_000).unwrap();
        assert_eq!(row(&v, "m1").0, "mujhe nahi pata!");
    }

    /// Round 4: the kept edit and the view sync. A v0.37.1 phone's values are stored; an older
    /// phone (no fields) keeps them on the same words — the edit or the original — and new words
    /// clear them.
    #[test]
    fn v0_37_1_the_kept_edit_and_the_view_sync_and_survive_an_older_phone() {
        let v = TestVault::new();
        store_script(&v.conn, HindiScript::Devanagari).unwrap();
        let edit = "mujhe nahi pata!";
        let mut p = push("m1", 300, HINDI, Some("user"), hindi(HINDI));
        p.transcript_user_edit = Some(Some(edit.to_string()));
        p.transcript_view = Some(Some("original".to_string()));
        upsert_object_core(&v.conn, &p).unwrap();
        assert_eq!(edit_and_view(&v, "m1"), (Some(edit.to_string()), Some("original".to_string())));
        assert_eq!(row(&v, "m1").0, HINDI);
        // An older phone renames it, sending the original it shows and no fields: both kept.
        let older = IncomingObject { title: Some("Renamed".into()), ..push("m1", 400, HINDI, Some("user"), None) };
        upsert_object_core(&v.conn, &older).unwrap();
        assert_eq!(edit_and_view(&v, "m1"), (Some(edit.to_string()), Some("original".to_string())));
        // The phone goes back to the edit.
        let mut back = push("m1", 500, edit, Some("user"), hindi(HINDI));
        back.transcript_user_edit = Some(Some(edit.to_string()));
        back.transcript_view = Some(None);
        upsert_object_core(&v.conn, &back).unwrap();
        assert_eq!(edit_and_view(&v, "m1"), (Some(edit.to_string()), None));
        assert_eq!(row(&v, "m1").0, edit);
        // An older phone's new words clear the kept edit.
        let mut new_words = push("m1", 600, "Water the fern.", Some("user"), None);
        new_words.transcript_version = Some(600);
        upsert_object_core(&v.conn, &new_words).unwrap();
        assert_eq!(edit_and_view(&v, "m1"), (None, None));
        assert_eq!(row(&v, "m1").0, "Water the fern.");
    }

    /// Round 10 (review of round 9, finding 1): an obsolete push (transcript version 1000) carrying
    /// the same kept edit and another explicit original never replaces the stored stale original
    /// of version 2000, its lines or its pins; neither does a push that carries no version.
    #[test]
    fn v0_37_1_round10_an_obsolete_push_never_replaces_the_saved_original() {
        let v = TestVault::new();
        let pinned = TranscriptOriginal {
            text: "कूपन देखो".into(),
            segments: Some(vec![seg(300, 2_000, "कूपन देखो")]),
            spellings: Some([("कूपन".to_string(), "coupon".to_string())].into_iter().collect()),
            clean: None,
        };
        upsert_object_core(&v.conn, &push("m", 200, "Coupon dekho", None, Some(Some(pinned.clone())))).unwrap();
        let words = "Mujhe nahi pata, kal milenge";
        let edit = |modified_at, version: Option<i64>, original| IncomingObject {
            transcript_version: version,
            transcript_user_edit: Some(Some(words.to_string())),
            ..push("m", modified_at, words, Some("user"), original)
        };
        upsert_object_core(&v.conn, &IncomingObject { transcript_original_stale: Some(true), ..edit(5_000, Some(2_000), Some(None)) })
            .unwrap();
        assert!(stale(&v, "m"));
        let saved = column_of(&v, "m", "transcript_original");
        assert_eq!(TranscriptOriginal::parse(saved.as_deref().unwrap()), Some(pinned));
        upsert_object_core(&v.conn, &edit(4_000, Some(1_000), hindi("पानी लाओ"))).unwrap();
        assert_eq!(column_of(&v, "m", "transcript_original"), saved, "the older version replaced nothing");
        assert!(stale(&v, "m"));
        let version: i64 = v.conn.query_row("SELECT phone_transcript_at FROM objects WHERE id = 'm'", [], |r| r.get(0)).unwrap();
        assert_eq!(version, 2_000);
        apply_script(&v.conn, HindiScript::Devanagari).unwrap();
        assert_eq!(row(&v, "m").0, words, "the older words are never shown");
        // A push with no version at all (and a row older than the stored version, so no other
        // rule takes it) is no evidence of the same edit either.
        upsert_object_core(&v.conn, &edit(1_500, None, hindi("पानी लाओ"))).unwrap();
        assert_eq!(column_of(&v, "m", "transcript_original"), saved);
        assert!(stale(&v, "m"));
    }

    /// Round 10 (finding 4): the desktop accepted `Water the fern` (owner NULL) and keeps a stale
    /// `कूपन देखो` original from earlier words. A new incomplete pass that shows `Coupon dekho` and
    /// supplies `कूपन देखो` is new cut-short words, on both write paths: it stays Incomplete.
    #[test]
    fn v0_37_1_round10_a_stale_original_never_hides_a_new_incomplete_transcript() {
        let v = TestVault::new();
        for id in ["m", "n"] {
            upsert_object_core(&v.conn, &push(id, 200, "Coupon dekho", None, hindi("कूपन देखो"))).unwrap();
            upsert_object_core(&v.conn, &push(id, 300, "Water the fern", None, None)).unwrap();
            assert!(stale(&v, id));
            assert_eq!(by(&v, id), None);
        }
        upsert_object_core(&v.conn, &push("m", 400, "Coupon dekho", Some("mobile_partial"), hindi("कूपन देखो"))).unwrap();
        assert_eq!(by(&v, "m").as_deref(), Some("mobile_partial"));
        // The transcript-only fallback (a rename here made the row newer) decides the same way.
        v.conn.execute("UPDATE objects SET modified_at = 5000, title = 'Renamed here' WHERE id = 'n'", []).unwrap();
        upsert_object_core(&v.conn, &push("n", 400, "Coupon dekho", Some("mobile_partial"), hindi("कूपन देखो"))).unwrap();
        assert_eq!(by(&v, "n").as_deref(), Some("mobile_partial"));
        // The very words accepted, arriving again with the mark, are still not flagged again.
        upsert_object_core(&v.conn, &push("o", 200, LATIN, None, hindi(HINDI))).unwrap();
        upsert_object_core(&v.conn, &push("o", 300, LATIN, Some("mobile_partial"), hindi(HINDI))).unwrap();
        assert_eq!(by(&v, "o"), None);
    }

    /// Round 10 (review of round 10, finding 3): a phone edit made before the phone's migration 17
    /// waits unpushed with no `transcriptVersion`; a later rename there gives the row a newer clock.
    /// It must never replace a newer edit made here, and its own words must not be lost either:
    /// the memo keeps the stored words, the rename still applies, and the phone's words become a
    /// Note, once, on both write paths.
    #[test]
    fn v0_37_1_round10_an_unversioned_phone_edit_never_replaces_a_stored_edit_and_is_kept() {
        let v = TestVault::new();
        let notes = |v: &TestVault| -> Vec<(String, String)> {
            let mut st = v.conn.prepare("SELECT title, content FROM objects WHERE type = 'note' ORDER BY created_at").unwrap();
            st.query_map([], |r| Ok((r.get::<_, String>(0)?, flatten_tiptap(&r.get::<_, String>(1)?)))).unwrap().map(Result::unwrap).collect()
        };
        let edit = |id: &str, modified_at, version: Option<i64>, words: &str| IncomingObject {
            transcript_version: version,
            transcript_user_edit: Some(Some(words.to_string())),
            ..push(id, modified_at, words, Some("user"), Some(None))
        };
        // The newer edit stored here (version 5000).
        upsert_object_core(&v.conn, &edit("m", 5_000, Some(5_000), "Desktop newer words")).unwrap();
        // The upgraded phone pushes its old pending edit with the rename's newer clock, no version.
        let legacy = IncomingObject { title: Some("Renamed on phone".into()), transcript_user_edit: None, ..edit("m", 6_000, None, "Phone older words") };
        upsert_object_core(&v.conn, &legacy).unwrap();
        assert_eq!(row(&v, "m").0, "Desktop newer words", "the stored edit is not replaced");
        let title: String = v.conn.query_row("SELECT title FROM objects WHERE id = 'm'", [], |r| r.get(0)).unwrap();
        assert_eq!(title, "Renamed on phone", "the rename still applies");
        let kept = notes(&v);
        assert_eq!(kept.len(), 1);
        assert_eq!(kept[0].0, "Phone edit not applied: Renamed on phone");
        assert!(kept[0].1.contains("Phone older words") && kept[0].1.contains("keeps the desktop's words"), "{}", kept[0].1);
        // The phone sees the desktop's words in the answer and takes them; a retry adds nothing.
        assert_eq!(flatten_tiptap(fetch_one(&v.conn, "m").unwrap().content.as_deref().unwrap()), "Desktop newer words");
        upsert_object_core(&v.conn, &legacy).unwrap();
        assert_eq!(notes(&v).len(), 1, "a retried push adds no second Note");
        // The same words with no version are no conflict.
        upsert_object_core(&v.conn, &edit("m", 6_500, None, "Desktop   newer words")).unwrap();
        assert_eq!(notes(&v).len(), 1);
        // The transcript-only path (the row is newer here) keeps the stored words the same way.
        upsert_object_core(&v.conn, &edit("n", 5_000, Some(5_000), "Desktop words of n")).unwrap();
        v.conn.execute("UPDATE objects SET modified_at = 9000 WHERE id = 'n'", []).unwrap();
        upsert_object_core(&v.conn, &edit("n", 7_000, None, "Phone words of n")).unwrap();
        assert_eq!(row(&v, "n").0, "Desktop words of n");
        assert!(notes(&v).iter().any(|(_, body)| body.contains("Phone words of n")));
        // A versioned edit still follows the version rule (newer wins), with no Note.
        upsert_object_core(&v.conn, &edit("m", 7_000, Some(7_000), "Phone newest words")).unwrap();
        assert_eq!(row(&v, "m").0, "Phone newest words");
        assert_eq!(notes(&v).len(), 2);
    }

    /// Round 10 (review of round 9, finding 2): a memo, then a same-id note `Water the fern.`, then
    /// a same-id memo with those words and no original field. The note's body is no transcript,
    /// so the memo's words are new: the kept Hindi original is stale and never derived over them.
    /// A memo returning with its original's own words keeps it current.
    #[test]
    fn v0_37_1_round10_a_memo_returning_from_a_note_never_shows_the_old_original() {
        let v = TestVault::new();
        for id in ["m", "n"] {
            upsert_object_core(&v.conn, &push(id, 200, LATIN, None, hindi(HINDI))).unwrap();
            let note = IncomingObject { r#type: "note".into(), ..push(id, 300, "Water the fern.", None, None) };
            upsert_object_core(&v.conn, &note).unwrap();
        }
        upsert_object_core(&v.conn, &push("m", 400, "Water the fern.", None, None)).unwrap();
        assert!(stale(&v, "m"));
        assert_eq!(original_text(&v, "m").as_deref(), Some(HINDI), "the original is kept");
        for script in [HindiScript::Latin, HindiScript::Devanagari, HindiScript::Latin] {
            apply_script(&v.conn, script).unwrap();
            rederive_all(&v.conn, script).unwrap();
            assert_eq!(row(&v, "m").0, "Water the fern.");
        }
        upsert_object_core(&v.conn, &push("n", 400, LATIN, None, None)).unwrap();
        assert!(!stale(&v, "n"));
    }

    /// Round 10 (finding 3): an older phone times `Abhi ChatGPT kholo` with the lines `Abhi` and
    /// `ChatGPT kholo`. The untimed original takes boundaries that keep `चैट जीपीटी` whole, so both
    /// scripts keep lines that join to the words; lines that split the phrase become one line.
    #[test]
    fn v0_37_1_round10_a_timing_pass_around_a_loanword_keeps_readable_lines() {
        let v = TestVault::new();
        let words = "Abhi ChatGPT kholo";
        let lines_of = |v: &TestVault| -> Vec<String> {
            let segs: Vec<TranscriptSegment> = serde_json::from_str(&row(v, "m").2.unwrap()).unwrap();
            segs.into_iter().map(|s| s.text).collect()
        };
        upsert_object_core(&v.conn, &push("m", 200, words, None, hindi("अभी चैट जीपीटी खोलो"))).unwrap();
        let lines = vec![seg(0, 500, "Abhi"), seg(500, 1_000, "ChatGPT kholo")];
        upsert_object_core(&v.conn, &IncomingObject { transcript_segments: Some(Some(lines)), ..push("m", 300, words, None, None) }).unwrap();
        assert!(!stale(&v, "m"));
        let original = TranscriptOriginal::parse(row(&v, "m").1.as_deref().unwrap()).unwrap();
        assert_eq!(original.segments, Some(vec![seg(0, 500, "अभी"), seg(500, 1_000, "चैट जीपीटी खोलो")]));
        rederive_all(&v.conn, HindiScript::Latin).unwrap();
        assert_eq!(row(&v, "m").0, words);
        assert_eq!(lines_of(&v), ["Abhi", "ChatGPT kholo"]);
        apply_script(&v.conn, HindiScript::Devanagari).unwrap();
        assert_eq!(lines_of(&v), ["अभी", "चैट जीपीटी खोलो"]);
        // Lines a pre-loanword peer split inside the phrase: one line over both times.
        let w = TestVault::new();
        upsert_object_core(&w.conn, &push("m", 200, words, None, hindi("अभी चैट जीपीटी खोलो"))).unwrap();
        let split = vec![seg(0, 500, "Abhi chait"), seg(500, 1_000, "jipiti kholo")];
        upsert_object_core(&w.conn, &IncomingObject { transcript_segments: Some(Some(split)), ..push("m", 300, "Abhi chait jipiti kholo", None, None) })
            .unwrap();
        assert!(!stale(&w, "m"));
        rederive_all(&w.conn, HindiScript::Latin).unwrap();
        assert_eq!(row(&w, "m").0, words);
        assert_eq!(lines_of(&w), [words]);
    }

    fn transcript_clock(v: &TestVault, id: &str) -> Option<i64> {
        v.conn.query_row("SELECT phone_transcript_at FROM objects WHERE id = ?1", [id], |r| r.get(0)).unwrap()
    }

    /// Round 11 (review of round 10, finding 3): a stored edit at version 100 shown as its
    /// original. An unversioned phone edit with a later row clock (500) is refused and kept as a
    /// Note; it must move neither the stored words' version nor the view, on either write path, so
    /// a genuine edit at version 400 made meanwhile still wins.
    #[test]
    fn v0_37_1_round11_a_refused_unversioned_edit_keeps_the_transcript_clock_and_view() {
        use crate::commands::objects::set_transcript_view_core;
        let v = TestVault::new();
        // Devanagari, where "Show the original" shows other words than the edit (Latin shows the edit).
        store_script(&v.conn, HindiScript::Devanagari).unwrap();
        let edit = |id: &str, modified_at, version: Option<i64>, words: &str| IncomingObject {
            transcript_version: version,
            transcript_user_edit: Some(Some(words.to_string())),
            ..push(id, modified_at, words, Some("user"), Some(None))
        };
        for id in ["m", "n"] {
            upsert_object_core(&v.conn, &push(id, 50, LATIN, None, hindi(HINDI))).unwrap();
            upsert_object_core(&v.conn, &IncomingObject { transcript_original: hindi(HINDI), ..edit(id, 100, Some(100), "Desktop words") }).unwrap();
            set_transcript_view_core(&v.conn, id, "original", 150).unwrap();
            assert_eq!(transcript_clock(&v, id), Some(100));
            assert_eq!(edit_and_view(&v, id).1.as_deref(), Some("original"));
        }
        // "n" takes the transcript-only path: a rename here made its row newer than the push.
        v.conn.execute("UPDATE objects SET modified_at = 9000 WHERE id = 'n'", []).unwrap();
        for id in ["m", "n"] {
            let legacy = IncomingObject { transcript_user_edit: None, transcript_view: None, ..edit(id, 500, None, "Phone older words") };
            upsert_object_core(&v.conn, &legacy).unwrap();
            assert_eq!(transcript_clock(&v, id), Some(100), "{id}: the refused edit moved the stored words' version");
            assert_eq!(edit_and_view(&v, id), (Some("Desktop words".to_string()), Some("original".to_string())), "{id}: view kept");
            assert_eq!(row(&v, id).0, HINDI, "{id}: still showing the original");
        }
        // A real edit at version 400, made while the old one waited, is newer than the stored 100.
        upsert_object_core(&v.conn, &edit("m", 600, Some(400), "Phone newest words")).unwrap();
        assert_eq!(row(&v, "m").0, "Phone newest words");
        upsert_object_core(&v.conn, &edit("n", 9_500, Some(400), "Phone newest words")).unwrap();
        assert_eq!(row(&v, "n").0, "Phone newest words");
    }

    /// Round 11 (review of round 10, finding 4): the phone pulled an untimed original; the desktop
    /// then timed it. The phone's newer hand edit carries the same original with no lines: the
    /// desktop's timings stay, and the edit is applied.
    #[test]
    fn v0_37_1_round11_the_same_original_without_lines_keeps_the_desktops_timings() {
        let v = TestVault::new();
        upsert_object_core(&v.conn, &push("m", 200, LATIN, None, hindi(HINDI))).unwrap();
        let content: String = v.conn.query_row("SELECT content FROM objects WHERE id = 'm'", [], |r| r.get(0)).unwrap();
        let timed = vec![seg(0, 900, "मुझे नहीं पता"), seg(900, 2_000, "कल मिलते हैं")];
        assert!(crate::memo_timings::apply(&v.conn, "m", &content, Some(HINDI), &timed).unwrap());
        let segments_of = |v: &TestVault| TranscriptOriginal::parse(row(v, "m").1.as_deref().unwrap()).unwrap().segments;
        assert_eq!(segments_of(&v), Some(timed.clone()));
        let edit = IncomingObject {
            transcript_version: Some(500),
            transcript_user_edit: Some(Some("Mujhe nahi pata!".to_string())),
            ..push("m", 500, "Mujhe nahi pata!", Some("user"), hindi(HINDI))
        };
        upsert_object_core(&v.conn, &edit).unwrap();
        assert_eq!(row(&v, "m").0, "Mujhe nahi pata!", "the edit applies");
        assert_eq!(segments_of(&v), Some(timed), "the desktop's timings of the same original stay");
        // Another original replaces the lines with its own (none).
        let other = IncomingObject {
            transcript_version: Some(600),
            transcript_user_edit: Some(Some("Paani lao".to_string())),
            ..push("m", 600, "Paani lao", Some("user"), hindi("पानी लाओ"))
        };
        upsert_object_core(&v.conn, &other).unwrap();
        assert_eq!(original_text(&v, "m").as_deref(), Some("पानी लाओ"));
        assert_eq!(segments_of(&v), None);
    }

    /// Round 11 (review of round 10, finding 5): the Note that keeps a refused unversioned edit
    /// is made once per memo and refused words, recorded by a receipt committed with it. A retry
    /// after the user renamed, edited or deleted that Note adds nothing and changes nothing; two
    /// memos with the same title and the same refused words each keep their own Note.
    #[test]
    fn v0_37_1_round11_the_kept_edit_note_is_made_once_per_memo_and_words() {
        let v = TestVault::new();
        let notes = |v: &TestVault| -> Vec<(String, String, String)> {
            let mut st = v.conn.prepare("SELECT id, title, content FROM objects WHERE type = 'note' ORDER BY created_at, id").unwrap();
            st.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, flatten_tiptap(&r.get::<_, String>(2)?))))
                .unwrap()
                .map(Result::unwrap)
                .collect()
        };
        let edit = |id: &str, modified_at, version: Option<i64>, words: &str| IncomingObject {
            transcript_version: version,
            transcript_user_edit: Some(Some(words.to_string())),
            ..push(id, modified_at, words, Some("user"), Some(None))
        };
        let legacy = |id: &str| IncomingObject { transcript_user_edit: None, ..edit(id, 6_000, None, "Phone older words") };
        for id in ["m", "twin"] {
            upsert_object_core(&v.conn, &edit(id, 5_000, Some(5_000), "Desktop newer words")).unwrap();
        }
        upsert_object_core(&v.conn, &legacy("m")).unwrap();
        let made = notes(&v);
        assert_eq!(made.len(), 1);
        let note_id = made[0].0.clone();
        // The user renames and edits the Note; the phone retries the same push.
        v.conn
            .execute("UPDATE objects SET title = 'My words', content = ?2 WHERE id = ?1", params![note_id, wrap_plain_text("Edited by me")])
            .unwrap();
        upsert_object_core(&v.conn, &legacy("m")).unwrap();
        assert_eq!(notes(&v), vec![(note_id.clone(), "My words".to_string(), "Edited by me".to_string())], "nothing added or changed");
        // Another memo with the same title and the same refused words gets its own Note.
        upsert_object_core(&v.conn, &legacy("twin")).unwrap();
        assert_eq!(notes(&v).len(), 2, "a second memo's words are never folded into the first memo's Note");
        // The user deletes the first Note for good; a retry does not bring it back.
        v.conn.execute("DELETE FROM objects WHERE id = ?1", [&note_id]).unwrap();
        upsert_object_core(&v.conn, &legacy("m")).unwrap();
        assert_eq!(notes(&v).len(), 1);
        // Other refused words of the same memo are another receipt.
        upsert_object_core(&v.conn, &IncomingObject { transcript_user_edit: None, ..edit("m", 6_500, None, "Phone other words") }).unwrap();
        assert_eq!(notes(&v).len(), 2);
        let receipts: i64 = v.conn.query_row("SELECT COUNT(*) FROM unapplied_edit_receipts", [], |r| r.get(0)).unwrap();
        assert_eq!(receipts, 3);
    }

    /// Round 11 (review of round 10, finding 6): a memo edited by hand to `Water the fern.`, then a
    /// same-id note, then a memo with those words and no original field. The kept edit is no echo
    /// across the type change: the Hindi original is stale and never derived over the words.
    #[test]
    fn v0_37_1_round11_a_kept_edit_is_no_echo_across_a_type_change() {
        let v = TestVault::new();
        upsert_object_core(&v.conn, &push("m", 200, LATIN, None, hindi(HINDI))).unwrap();
        set_memo_transcript_core(&v.conn, "m", "Water the fern.", 300).unwrap();
        assert_eq!(edit_and_view(&v, "m").0.as_deref(), Some("Water the fern."));
        let note = IncomingObject { r#type: "note".into(), ..push("m", 400, "Water the fern.", None, None) };
        upsert_object_core(&v.conn, &note).unwrap();
        // The memo returns as a phone's hand-edited memo with those words (no original field), so
        // nothing keeps the stored transcript: the original decides by the words alone.
        let back = IncomingObject { transcript_version: Some(500), ..push("m", 500, "Water the fern.", Some("user"), None) };
        upsert_object_core(&v.conn, &back).unwrap();
        assert!(stale(&v, "m"), "the old original no longer matches the returning words, so it offers no view");
        for script in [HindiScript::Latin, HindiScript::Devanagari, HindiScript::Latin] {
            apply_script(&v.conn, script).unwrap();
            rederive_all(&v.conn, script).unwrap();
            assert_eq!(row(&v, "m").0, "Water the fern.");
        }
    }

    /// Round 11 (review of round 10, finding 7): this desktop's own timing pass (a Whisper re-run
    /// aligned onto the original) can put a line boundary inside `चैट जीपीटी`. Rendered as is, the
    /// lines were `Abhi chat` / `GPT kholo` under the words `Abhi ChatGPT kholo`, and the player
    /// refused them. The lines that split a phrase spelled as one are joined, wherever lines are
    /// shown from an original, so the stored lines always join to the memo's words.
    #[test]
    fn v0_37_1_round11_a_desktop_timing_pass_never_splits_a_loanword_line() {
        let v = TestVault::new();
        let words = "Abhi ChatGPT kholo";
        upsert_object_core(&v.conn, &push("m", 200, words, None, hindi("अभी चैट जीपीटी खोलो"))).unwrap();
        let content: String = v.conn.query_row("SELECT content FROM objects WHERE id = 'm'", [], |r| r.get(0)).unwrap();
        let split = vec![seg(0, 500, "अभी चैट"), seg(500, 1_000, "जीपीटी खोलो")];
        assert!(crate::memo_timings::apply(&v.conn, "m", &content, Some("अभी चैट जीपीटी खोलो"), &split).unwrap());
        let lines = |v: &TestVault| -> Vec<String> {
            let segs: Vec<TranscriptSegment> = serde_json::from_str(&row(v, "m").2.unwrap()).unwrap();
            segs.into_iter().map(|s| s.text).collect()
        };
        assert_eq!(row(&v, "m").0, words);
        assert_eq!(lines(&v), [words], "one line over both times");
        let segs: Vec<TranscriptSegment> = serde_json::from_str(&row(&v, "m").2.unwrap()).unwrap();
        assert_eq!((segs[0].start_ms, segs[0].end_ms), (0, 1_000));
        apply_script(&v.conn, HindiScript::Devanagari).unwrap();
        assert_eq!(lines(&v), ["अभी चैट जीपीटी खोलो"]);
        // Rendering an original whose stored lines split the phrase (a phone's recognizer lines,
        // or a store from before this round) joins them the same way.
        let o = TranscriptOriginal { text: "अभी चैट जीपीटी खोलो".into(), segments: Some(split), spellings: None, clean: None };
        let (text, shown) = o.shown(HindiScript::Latin);
        assert_eq!(text, words);
        assert_eq!(shown.unwrap().iter().map(|s| s.text.as_str()).collect::<Vec<_>>(), [words]);
        // Lines that split nothing stay as they are.
        let ok = TranscriptOriginal { text: "अभी चैट जीपीटी खोलो".into(), segments: Some(vec![seg(0, 500, "अभी"), seg(500, 1_000, "चैट जीपीटी खोलो")]), spellings: None, clean: None };
        assert_eq!(ok.shown(HindiScript::Latin).1.unwrap().len(), 2);
    }

    /// Round 12 (review of round 11, finding 4): the same hand edit stored at version 100. An
    /// upgraded phone pushes it again with no version and a rename's row clock (300); that clock
    /// is no version of the words, so another phone's genuine edit at version 200 still wins. On
    /// both write paths.
    #[test]
    fn v0_37_1_round12_a_repeated_unversioned_edit_keeps_the_transcript_clock() {
        let v = TestVault::new();
        let edit = |id: &str, modified_at, version: Option<i64>, words: &str| IncomingObject {
            transcript_version: version,
            transcript_user_edit: Some(Some(words.to_string())),
            ..push(id, modified_at, words, Some("user"), Some(None))
        };
        for id in ["m", "n"] {
            upsert_object_core(&v.conn, &edit(id, 100, Some(100), "My hand edit")).unwrap();
            assert_eq!(transcript_clock(&v, id), Some(100));
        }
        // "n" takes the transcript-only path: its row is newer here than the push.
        v.conn.execute("UPDATE objects SET modified_at = 9000 WHERE id = 'n'", []).unwrap();
        for id in ["m", "n"] {
            let rename = IncomingObject { title: Some("Renamed".into()), transcript_user_edit: None, ..edit(id, 300, None, "My  hand edit") };
            upsert_object_core(&v.conn, &rename).unwrap();
            assert_eq!(transcript_clock(&v, id), Some(100), "{id}: the repeated edit moved the words' version");
            assert_eq!(row(&v, id).0.split_whitespace().collect::<Vec<_>>().join(" "), "My hand edit", "{id}: same words");
        }
        let title: String = v.conn.query_row("SELECT title FROM objects WHERE id = 'm'", [], |r| r.get(0)).unwrap();
        assert_eq!(title, "Renamed", "the rename still applies");
        upsert_object_core(&v.conn, &edit("m", 400, Some(200), "Other phone's edit")).unwrap();
        assert_eq!(row(&v, "m").0, "Other phone's edit");
        upsert_object_core(&v.conn, &edit("n", 9_500, Some(200), "Other phone's edit")).unwrap();
        assert_eq!(row(&v, "n").0, "Other phone's edit");
    }

    /// Round 12 (review of round 11, finding 5): a memo edited by hand here, then a same-id note,
    /// then the memo back with new words and no owner. The memo's old `transcript_by = 'user'` is no
    /// owner of the note's body: the incoming words are taken and the old original is marked stale.
    /// And a note pushed over a hand-edited memo is the note's body, never the old transcript.
    #[test]
    fn v0_37_1_round12_transcript_ownership_never_crosses_a_type_change() {
        let v = TestVault::new();
        upsert_object_core(&v.conn, &push("m", 200, LATIN, None, hindi(HINDI))).unwrap();
        set_memo_transcript_core(&v.conn, "m", "My hand edit", 300).unwrap();
        let note = IncomingObject { r#type: "note".into(), ..push("m", 400, "Water the fern.", None, None) };
        upsert_object_core(&v.conn, &note).unwrap();
        assert_eq!(row(&v, "m").0, "Water the fern.", "the note's body is taken");
        upsert_object_core(&v.conn, &push("m", 500, "Buy new pots", None, None)).unwrap();
        assert_eq!(row(&v, "m").0, "Buy new pots", "the returning memo's words are taken");
        assert!(stale(&v, "m"), "the old original no longer matches the words");
        assert_eq!(by(&v, "m"), None, "the memo returns with its own owner");
        // A note pushed over a hand-edited memo, with the memo's owner still on the phone's row.
        upsert_object_core(&v.conn, &push("k", 200, LATIN, None, hindi(HINDI))).unwrap();
        set_memo_transcript_core(&v.conn, "k", "My hand edit", 300).unwrap();
        let note_k = IncomingObject {
            r#type: "note".into(),
            transcript_version: Some(100),
            ..push("k", 400, "A note body", Some("user"), None)
        };
        upsert_object_core(&v.conn, &note_k).unwrap();
        assert_eq!(row(&v, "k").0, "A note body");
    }

    /// Round 12 (review of round 11, finding 7): a phrase spelled as one cut by two boundaries
    /// (`अभी चैट` / `जी पी` / `टी खोलो`). Every line it crosses becomes one: in the lines shown
    /// from an original, in this desktop's own timing pass, and in a peer's Latin lines timed onto
    /// the original. Lines on either side of the phrase stay. Mirrors `hindi-script.test.ts`.
    #[test]
    fn v0_37_1_round12_a_phrase_over_three_lines_becomes_one_line() {
        const ORIGINAL: &str = "अभी चैट जी पी टी खोलो";
        let lines_of = |segs: &[TranscriptSegment]| segs.iter().map(|s| s.text.clone()).collect::<Vec<_>>();
        let three = vec![seg(0, 300, "अभी चैट"), seg(300, 600, "जी पी"), seg(600, 1_000, "टी खोलो"), seg(1_000, 1_500, "अभी")];
        let o = TranscriptOriginal { text: format!("{ORIGINAL} अभी"), segments: Some(three.clone()), spellings: None, clean: None };
        let (text, shown) = o.shown(HindiScript::Latin);
        assert_eq!(text, "Abhi ChatGPT kholo abhi");
        assert_eq!(shown.unwrap(), vec![seg(0, 1_000, "Abhi ChatGPT kholo"), seg(1_000, 1_500, "abhi")]);
        assert_eq!(o.shown(HindiScript::Devanagari).1.unwrap(), vec![seg(0, 1_000, ORIGINAL), seg(1_000, 1_500, "अभी")]);

        // This desktop's timing pass with the same cuts stores one line over the phrase.
        let v = TestVault::new();
        let words = "Abhi ChatGPT kholo abhi";
        upsert_object_core(&v.conn, &push("m", 200, words, None, hindi(&format!("{ORIGINAL} अभी")))).unwrap();
        let content: String = v.conn.query_row("SELECT content FROM objects WHERE id = 'm'", [], |r| r.get(0)).unwrap();
        assert!(crate::memo_timings::apply(&v.conn, "m", &content, Some(&format!("{ORIGINAL} अभी")), &three).unwrap());
        let stored: Vec<TranscriptSegment> = serde_json::from_str(&row(&v, "m").2.unwrap()).unwrap();
        assert_eq!(row(&v, "m").0, words);
        assert_eq!(lines_of(&stored), ["Abhi ChatGPT kholo", "abhi"]);
        assert_eq!((stored[0].start_ms, stored[0].end_ms), (0, 1_000));

        // A peer whose Latin lines cut the phrase twice still times the untimed original.
        let w = TestVault::new();
        upsert_object_core(&w.conn, &push("m", 200, "Abhi ChatGPT kholo", None, hindi(ORIGINAL))).unwrap();
        let peer = vec![seg(0, 300, "Abhi chait"), seg(300, 600, "ji pi"), seg(600, 1_000, "ti kholo")];
        let timed = IncomingObject { transcript_segments: Some(Some(peer)), ..push("m", 300, "Abhi chait ji pi ti kholo", None, None) };
        upsert_object_core(&w.conn, &timed).unwrap();
        assert!(!stale(&w, "m"));
        let original = TranscriptOriginal::parse(row(&w, "m").1.as_deref().unwrap()).unwrap();
        assert_eq!(original.segments, Some(vec![seg(0, 1_000, ORIGINAL)]));

        // Lines on either side of the phrase are left alone.
        let apart = TranscriptOriginal {
            text: ORIGINAL.into(),
            segments: Some(vec![seg(0, 300, "अभी"), seg(300, 600, "चैट जी पी टी"), seg(600, 1_000, "खोलो")]),
            spellings: None,
            clean: None,
        };
        assert_eq!(lines_of(&apart.shown(HindiScript::Devanagari).1.unwrap()), ["अभी", "चैट जी पी टी", "खोलो"]);
    }

    /// Round 12 (review of round 11, finding 7): the phone pushes the same recognizer text with an
    /// empty list of lines (a phone that never had them). The desktop's timings of that text stay;
    /// another text's empty list stores no lines.
    #[test]
    fn v0_37_1_round12_the_same_original_with_empty_lines_keeps_the_desktops_timings() {
        let v = TestVault::new();
        upsert_object_core(&v.conn, &push("m", 200, LATIN, None, hindi(HINDI))).unwrap();
        let content: String = v.conn.query_row("SELECT content FROM objects WHERE id = 'm'", [], |r| r.get(0)).unwrap();
        let timed = vec![seg(0, 900, "मुझे नहीं पता"), seg(900, 2_000, "कल मिलते हैं")];
        assert!(crate::memo_timings::apply(&v.conn, "m", &content, Some(HINDI), &timed).unwrap());
        let segments_of = |v: &TestVault| TranscriptOriginal::parse(row(v, "m").1.as_deref().unwrap()).unwrap().segments;
        let with_empty_lines = |text: &str| Some(Some(TranscriptOriginal { text: text.to_string(), segments: Some(vec![]), spellings: None, clean: None }));
        let edit = IncomingObject {
            transcript_version: Some(500),
            transcript_user_edit: Some(Some("Mujhe nahi pata!".to_string())),
            ..push("m", 500, "Mujhe nahi pata!", Some("user"), with_empty_lines(HINDI))
        };
        upsert_object_core(&v.conn, &edit).unwrap();
        assert_eq!(row(&v, "m").0, "Mujhe nahi pata!", "the edit applies");
        assert_eq!(segments_of(&v), Some(timed), "segments [] of the same original erase nothing");
        let other = IncomingObject {
            transcript_version: Some(600),
            transcript_user_edit: Some(Some("Paani lao".to_string())),
            ..push("m", 600, "Paani lao", Some("user"), with_empty_lines("पानी लाओ"))
        };
        upsert_object_core(&v.conn, &other).unwrap();
        assert_eq!(original_text(&v, "m").as_deref(), Some("पानी लाओ"));
        assert!(segments_of(&v).is_none_or(|s| s.is_empty()), "another text carries no lines of the old one");
    }
}
