//! v0.40 (the user's decision of 2026-12-23): Hindi number words as digits, when a transcript is
//! shown in Latin letters ("बारह तेरह को" → "12, 13 ko").
//!
//! The same rule as `packages/shared/src/romanize-numbers.ts`, from the same data file, step for
//! step; the reasons are written there. `romanize-parity.json` pins both.

use std::collections::{HashMap, HashSet};
use std::sync::OnceLock;

use serde::Deserialize;

use super::romanize::normalize_devanagari;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Raw {
    words: HashMap<String, u64>,
    hundred: String,
    scales: HashMap<String, u64>,
    scale_names: HashMap<String, String>,
    units: Vec<String>,
    latin_units: Vec<String>,
    hundred_units: Vec<String>,
    links: Vec<String>,
    clock: Vec<String>,
    quarters: HashMap<String, i64>,
    halves: HashMap<String, String>,
    ordinals: HashMap<String, String>,
    vague_counts: Vec<String>,
    two_follows: Vec<String>,
    spelled_digits: usize,
}

struct Data {
    words: HashMap<String, u64>,
    hundred: String,
    scales: HashMap<String, u64>,
    scale_names: HashMap<u64, String>,
    units: HashSet<String>,
    latin_units: HashSet<String>,
    hundred_units: HashSet<String>,
    links: HashSet<String>,
    clock: HashSet<String>,
    quarters: HashMap<String, i64>,
    halves: HashMap<String, String>,
    ordinals: HashMap<String, String>,
    vague_counts: HashSet<String>,
    two_follows: HashSet<String>,
    spelled_digits: usize,
}

fn data() -> &'static Data {
    static DATA: OnceLock<Data> = OnceLock::new();
    DATA.get_or_init(|| {
        fn map<T>(m: HashMap<String, T>) -> HashMap<String, T> {
            m.into_iter().map(|(k, v)| (normalize_devanagari(&k), v)).collect()
        }
        let set = |l: Vec<String>| -> HashSet<String> { l.iter().map(|w| normalize_devanagari(w)).collect() };
        let raw: Raw = serde_json::from_str(include_str!("../../../../../packages/shared/romanize/hi-numbers.json"))
            .expect("packages/shared/romanize/hi-numbers.json must parse");
        Data {
            words: map(raw.words),
            hundred: normalize_devanagari(&raw.hundred),
            scales: map(raw.scales),
            scale_names: raw.scale_names.into_iter().filter_map(|(k, v)| Some((k.parse().ok()?, v))).collect(),
            units: set(raw.units),
            latin_units: raw.latin_units.into_iter().collect(),
            hundred_units: set(raw.hundred_units),
            links: set(raw.links),
            clock: set(raw.clock),
            quarters: map(raw.quarters),
            halves: map(raw.halves),
            ordinals: map(raw.ordinals),
            vague_counts: set(raw.vague_counts),
            two_follows: set(raw.two_follows),
            spelled_digits: raw.spelled_digits,
        }
    })
}

/// 10000 → "10,000", 1250000 → "12,50,000". Four digits stay plain: they are often years.
fn grouped(n: u64) -> String {
    let s = n.to_string();
    if s.len() <= 4 {
        return s;
    }
    let (head, tail) = s.split_at(s.len() - 3);
    let mut out = String::new();
    for (i, c) in head.chars().enumerate() {
        if i > 0 && (head.len() - i).is_multiple_of(2) {
            out.push(',');
        }
        out.push(c);
    }
    format!("{out},{tail}")
}

/// The words being read, with the text between them.
struct Reader<'a> {
    d: &'static Data,
    norms: &'a [String],
    gaps: &'a [String],
    keep: &'a dyn Fn(&str) -> bool,
}

impl Reader<'_> {
    fn spaced(&self, i: usize) -> bool {
        !self.gaps[i].is_empty() && self.gaps[i].chars().all(|c| c == ' ')
    }

    /// Whether word `i` follows the one before it through spaces only and may be part of a number.
    fn joined(&self, i: usize) -> bool {
        i < self.norms.len() && self.spaced(i) && !(self.keep)(&self.norms[i])
    }

    fn word(&self, i: usize) -> Option<u64> {
        self.d.words.get(self.norms.get(i)?).copied()
    }

    /// Whether a unit follows word `end - 1`, in Devanagari or in Latin letters.
    fn before(&self, end: usize, units: &HashSet<String>) -> bool {
        if end < self.norms.len() && self.spaced(end) {
            return units.contains(&self.norms[end]);
        }
        let rest = self.gaps[end].trim_start_matches(' ');
        let latin: String = if rest.starts_with('%') {
            "%".to_string()
        } else {
            rest.chars().take_while(char::is_ascii_alphabetic).collect::<String>().to_ascii_lowercase()
        };
        self.d.latin_units.contains(&latin)
    }

    /// One count, "पच्चीस" or "पाँच सौ बीस", and where it ends.
    fn count(&self, i: usize) -> (u64, usize) {
        let value = self.word(i).unwrap_or(0);
        if value == 0 || !self.joined(i + 1) || self.norms[i + 1] != self.d.hundred {
            return (value, i + 1);
        }
        self.tail(value * 100, i + 2)
    }

    /// Whether word `i` is a count with a "सौ" or a scale of its own.
    fn multiplied(&self, i: usize) -> bool {
        self.word(i).is_some()
            && self.joined(i + 1)
            && (self.norms[i + 1] == self.d.hundred || self.d.scales.contains_key(&self.norms[i + 1]))
    }

    /// `value` plus the number word at `i`, if there is one. "दो" is also "give". A word with a "सौ" of
    /// its own starts the next number ("तीन सौ चार सौ"), and one with a scale when the sizes make a range.
    fn tail(&self, value: u64, i: usize) -> (u64, usize) {
        let own = self.multiplied(i)
            && self.d.scales.get(&self.norms[i + 1]).is_none_or(|&s| self.word(i).unwrap_or(0) * s <= 10 * value);
        let more = if self.joined(i) && !own { self.word(i).unwrap_or(0) } else { 0 };
        let counted = more != 2
            || self.before(i + 1, &self.d.units)
            || (self.joined(i + 1)
                && (self.d.scales.contains_key(&self.norms[i + 1]) || self.d.two_follows.contains(&self.norms[i + 1])));
        if more > 0 && counted {
            (value + more, i + 1)
        } else {
            (value, i)
        }
    }

    fn number_at(&self, k: usize) -> Option<(usize, String)> {
        let d = self.d;
        let first = &self.norms[k];
        if (self.keep)(first) {
            return None;
        }
        let clock = |i: usize| self.joined(i) && d.clock.contains(&self.norms[i]);
        if let Some(half) = d.halves.get(first) {
            return clock(k + 1).then(|| (1, half.clone()));
        }
        if let Some(&minutes) = d.quarters.get(first) {
            let hour = if self.joined(k + 1) { self.word(k + 1)? } else { return None };
            if !(1..=12).contains(&hour) || !clock(k + 2) {
                return None;
            }
            if minutes > 0 {
                return Some((2, format!("{hour}:{minutes}")));
            }
            return Some((2, format!("{}:{}", if hour == 1 { 12 } else { hour - 1 }, 60 + minutes)));
        }
        if k > 0 && self.spaced(k) && (d.quarters.contains_key(&self.norms[k - 1]) || d.halves.contains_key(&self.norms[k - 1])) {
            return None;
        }
        let previous = if k > 0 && self.spaced(k) { Some(&self.norms[k - 1]) } else { None };
        let counted_before = previous.and_then(|p| d.words.get(p)).copied();
        // A hundred alone is 100, but not what a fraction or a vague count left over: "साढ़े तीन सौ" is 350.
        if *first == d.hundred {
            let alone = counted_before.is_none() && !previous.is_some_and(|p| d.vague_counts.contains(p));
            return (alone && self.before(k + 1, &d.hundred_units)).then(|| (1, "100".to_string()));
        }
        let hour = self.word(k)?;
        // "पाँच छह हज़ार" is five or six thousand and "दो दो हज़ार" two thousand each, never 5 and
        // 6000: two counts before one "सौ" or scale stay in words, both of them.
        if self.multiplied(k) && counted_before.is_some() {
            return None;
        }

        // Digits said one by one.
        let mut run = 0;
        while (run == 0 || self.joined(k + run)) && self.word(k + run).is_some_and(|v| v < 10) {
            run += 1;
        }
        if run >= d.spelled_digits {
            return Some((run, (k..k + run).filter_map(|i| self.word(i)).map(|v| v.to_string()).collect()));
        }

        // "ग्यारह पैंतालीस बजे" is 11:45; "दस ग्यारह बजे" is ten or eleven.
        let minute = if self.joined(k + 1) { self.word(k + 1).unwrap_or(0) } else { 0 };
        if (1..=12).contains(&hour) && (13..60).contains(&minute) && clock(k + 2) {
            return Some((2, format!("{hour}:{minute}")));
        }

        let (mut total, mut last, mut scales, mut end) = (0u64, u64::MAX, 0usize, k);
        let mut only = 0u64;
        let mut i = k;
        loop {
            let (value, after) = self.count(i);
            let scale = if self.joined(after) { d.scales.get(&self.norms[after]).copied() } else { None };
            let Some(scale) = scale else {
                // The rest below the last scale: "दो हज़ार | छब्बीस".
                if scales == 0 {
                    (total, end) = (value, after);
                } else if self.norms.get(i + 1) == Some(&d.hundred) && after > i + 1 {
                    (total, end) = (total + value, after);
                } else {
                    (total, end) = self.tail(total, i);
                }
                break;
            };
            // "पाँच हज़ार दस हज़ार" is two numbers.
            if scale >= last || value == 0 {
                if scales == 0 {
                    (total, end) = (value, after);
                }
                break;
            }
            total += value * scale;
            end = after + 1;
            last = scale;
            scales += 1;
            only = value;
            i = end;
            if !self.joined(i) || self.word(i).is_none() {
                break;
            }
        }
        let words = end - k;
        if words == 1 && self.joined(end) && self.multiplied(end) {
            return None;
        }
        // "ग्यारह वीं सदी": the recognizer writes the ending apart.
        if let Some(ordinal) = self.joined(end).then(|| d.ordinals.get(&self.norms[end])).flatten().filter(|_| total >= 5) {
            return Some((words + 1, format!("{total}{ordinal}")));
        }
        if scales == 1 && total == only * last {
            if let Some(name) = d.scale_names.get(&last) {
                return Some((words, format!("{only} {name}")));
            }
        }
        if words == 1 && total < 10 {
            let linked = self.joined(k + 1)
                && d.links.contains(&self.norms[k + 1])
                && self.joined(k + 2)
                && self.number_at(k + 2).is_some();
            if !self.before(k + 1, &d.units) && !linked {
                return None;
            }
        }
        Some((words, grouped(total)))
    }
}

/// `numberAt`: the number starting at `norms[k]` (normalised Devanagari words; `gaps[i]` is the
/// text before word i, and `gaps[norms.len()]` the text after the last): how many words it takes
/// and what it is written as, or `None` when the words stay words. `keep` says a word has a
/// learned spelling.
pub fn number_at(norms: &[String], gaps: &[String], k: usize, keep: &dyn Fn(&str) -> bool) -> Option<(usize, String)> {
    Reader { d: data(), norms, gaps, keep }.number_at(k)
}

#[cfg(test)]
mod tests {
    use crate::ai::romanize::{romanize_hindi, romanize_hindi_with, Overrides};

    #[test]
    fn v0_40_numbers_dates_and_amounts_become_digits() {
        for (said, shown) in [
            ("बारह तेरह को और एक मार्च को", "12, 13 ko aur 1 March ko"),
            ("एक से सात तारीख को", "1 se 7 tarikh ko"),
            ("दो हज़ार छब्बीस", "2026"),
            ("एक करोड़ बीस लाख", "1,20,00,000"),
            ("पाँच लाख", "5 lakh"),
            ("तीन सौ चार सौ रुपये", "300, 400 rupye"),
            ("एक हज़ार पाँच सौ छह सौ रुपये", "1500, 600 rupye"),
            ("पाँच सौ बीस करोड़", "520 crore"),
            ("पाँच सौ एक हज़ार रुपये", "500, 1000 rupye"),
            ("एक सौ बीस हज़ार", "1,20,000"),
            ("साढ़े पाँच बजे", "5:30 baje"),
            ("पौने एक बजे", "12:45 baje"),
            ("नौ आठ सात छह पाँच चार", "987654"),
        ] {
            assert_eq!(romanize_hindi(said), shown);
        }
    }

    #[test]
    fn v0_40_words_that_are_not_clearly_numbers_stay_words() {
        for (said, shown) in [
            ("एक बात बताओ", "ek baat batao"),
            ("मुझे पाँच सौ दो", "mujhe 500 do"),
            ("साढ़े पाँच हज़ार", "sadhe paanch hazar"),
            ("सौ लोग", "sau log"),
            ("साढ़े तीन सौ रुपये", "sadhe teen sau rupye"),
            ("कई सौ रुपये", "kai sau rupye"),
            ("पाँच छह हज़ार रुपये", "paanch chhah hazar rupye"),
            ("दस बारह हज़ार रुपये", "das barah hazar rupye"),
            ("सबको दो दो हज़ार रुपये", "sabko do do hazar rupye"),
            ("थक गया हूँ", "thak gaya hoon"),
        ] {
            assert_eq!(romanize_hindi(said), shown);
        }
    }

    #[test]
    fn v0_40_a_learned_spelling_beats_the_digits() {
        let mine: Overrides = [("छब्बीस".to_string(), "chhabbis".to_string())].into();
        assert_eq!(romanize_hindi_with("छब्बीस चौबीस", &mine), "chhabbis 24");
    }

    #[test]
    fn v0_40_places_are_spelled_as_usual_but_gaya_is_not_one() {
        assert_eq!(romanize_hindi("कोलकाता से मैसूर गया"), "Kolkata se Mysore gaya");
    }
}
