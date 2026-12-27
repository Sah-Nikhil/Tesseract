//! How Sync decides which notes belong together (ADR-0064).
//!
//! Three clues about every pair of notes are added up into one number, all from the small
//! embedding model that is already installed:
//!   1. **Meaning, read twice.** The vector Search uses, and a second reading of the same text
//!      made for sorting (`READING_PREFIX`). Both are mean-centred.
//!   2. **The topic map.** `topics.txt` names everyday topics. Each note gets a short profile of
//!      the topics it is nearest to, blended with the profiles of its closest notes, so a
//!      three-word note can borrow from a clearer one.
//!   3. **Shared names.** A capitalised word a few notes have in common.
//!
//! Notes are then joined pair by pair, best first, by the average over both groups. DBSCAN
//! chained instead: A near B near C put A and C together however far apart they were.
//!
//! Pure arithmetic: no database, no model, no clock.

use std::collections::{HashMap, HashSet};

/// The task prompt EmbeddingGemma documents for clustering.
pub const READING_PREFIX: &str = "task: clustering | query: ";
/// Two groups join while their notes are this alike on average.
pub const JOIN: f32 = 0.30;
/// A note leaves the box it is in only for one that suits it better by more than this.
pub const STAY: f32 = 0.05;
/// The matrix is n × n: past this many notes Sync uses the older method.
pub const MAX_NOTES: usize = 4000;

const DOC_SHARE: f32 = 0.3;
const NAME_WEIGHT: f32 = 0.15;
const TOPIC_WEIGHT: f32 = 0.6;
const TOPICS_KEPT: usize = 8;
const TOPIC_SHARPNESS: f32 = 0.05;
const BORROW: f32 = 0.4;
const BORROW_FROM: usize = 4;
/// A name in more than this share of the notes says nothing about any of them.
const NAME_COMMON: f32 = 0.12;

struct Topic {
    name: &'static str,
    hint: &'static str,
}

/// `area|name|hint` per line.
fn topics() -> Vec<Topic> {
    include_str!("topics.txt")
        .lines()
        .filter_map(|l| {
            let mut p = l.split('|').skip(1);
            Some(Topic { name: p.next()?, hint: p.next()? })
        })
        .collect()
}

/// What the small model is asked to read for each topic, without `READING_PREFIX`.
pub fn topic_inputs() -> Vec<String> {
    topics().iter().map(|t| format!("{}: {}", t.name, t.hint)).collect()
}

/// Eight lanes, so the compiler can vectorise it (a plain float sum has to stay in order).
fn dot(a: &[f32], b: &[f32]) -> f32 {
    let ((ac, a_rest), (bc, b_rest)) = (a.as_chunks::<8>(), b.as_chunks::<8>());
    let rest: f32 = a_rest.iter().zip(b_rest).map(|(x, y)| x * y).sum();
    let mut lanes = [0.0f32; 8];
    for (x, y) in ac.iter().zip(bc) {
        for k in 0..8 {
            lanes[k] += x[k] * y[k];
        }
    }
    lanes.iter().sum::<f32>() + rest
}

fn unit(v: &mut [f32]) {
    let len = dot(v, v).sqrt();
    if len > 1e-8 {
        v.iter_mut().for_each(|x| *x /= len);
    }
}

fn centred(vecs: &[Vec<f32>]) -> Vec<Vec<f32>> {
    let mut out = vecs.to_vec();
    super::mean_center(&mut out);
    out
}

/// Symmetric n × n numbers.
pub struct Matrix {
    n: usize,
    v: Vec<f32>,
}

impl Matrix {
    fn build(n: usize, f: impl Fn(usize, usize) -> f32) -> Self {
        let mut m = Matrix { n, v: vec![0.0; n * n] };
        for i in 0..n {
            for j in 0..=i {
                let s = f(i, j);
                m.set(i, j, s);
            }
        }
        m
    }
    pub fn at(&self, i: usize, j: usize) -> f32 {
        self.v[i * self.n + j]
    }
    fn set(&mut self, i: usize, j: usize, s: f32) {
        self.v[i * self.n + j] = s;
        self.v[j * self.n + i] = s;
    }
    /// How alike note `i` is to `others` on average, itself left out.
    pub fn mean_to(&self, i: usize, others: &[usize]) -> Option<f32> {
        let (sum, n) = others
            .iter()
            .filter(|&&j| j != i)
            .fold((0.0, 0usize), |(s, n), &j| (s + self.at(i, j), n + 1));
        (n > 0).then(|| sum / n as f32)
    }
}

/// Words that look like a name: a capital then small letters, not opening a sentence or a line.
fn capitalised(text: &str) -> HashSet<&str> {
    words(text)
        .filter(|&(at, w)| {
            let mut c = w.chars();
            let shaped = w.len() >= 3
                && c.next().is_some_and(|c| c.is_ascii_uppercase())
                && c.all(|c| c.is_ascii_lowercase());
            let before = text[..at].trim_end_matches(' ');
            shaped && !before.is_empty() && !(before.len() < at && before.ends_with(['.', '!', '?', ':'])) && !before.ends_with('\n')
        })
        .map(|(_, w)| w)
        .collect()
}

fn words(text: &str) -> impl Iterator<Item = (usize, &str)> {
    text.split(|c: char| !(c.is_alphanumeric() || c == '_'))
        .filter(|w| !w.is_empty())
        .map(move |w| (w.as_ptr() as usize - text.as_ptr() as usize, w))
}

/// The telling names in each note, and how many notes hold each name.
fn names<'a>(texts: &[&'a str]) -> (Vec<HashSet<&'a str>>, HashMap<&'a str, usize>) {
    let all: HashSet<&str> = texts.iter().flat_map(|&t| capitalised(t)).collect();
    let mut held: Vec<HashSet<&'a str>> = texts
        .iter()
        .map(|&t| words(t).map(|(_, w)| w).filter(|w| all.contains(w)).collect())
        .collect();
    let mut count: HashMap<&str, usize> = HashMap::new();
    for w in held.iter().flatten() {
        *count.entry(w).or_default() += 1;
    }
    let most = texts.len() as f32 * NAME_COMMON;
    for h in &mut held {
        h.retain(|w| count[w] >= 2 && count[w] as f32 <= most);
    }
    (held, count)
}

/// Each note's topic profile: its `TOPICS_KEPT` nearest topics, allowing for topics near
/// everything and notes near everything.
fn profiles(reading: &[Vec<f32>], topics: &[Vec<f32>]) -> Vec<Vec<f32>> {
    let (n, k) = (reading.len() as f32, topics.len() as f32);
    let s: Vec<Vec<f32>> = reading.iter().map(|r| topics.iter().map(|t| dot(r, t)).collect()).collect();
    let by_topic: Vec<f32> = (0..topics.len()).map(|j| s.iter().map(|r| r[j]).sum::<f32>() / n).collect();
    let by_note: Vec<f32> = s.iter().map(|r| r.iter().sum::<f32>() / k).collect();
    let overall = by_note.iter().sum::<f32>() / n;
    s.iter()
        .zip(&by_note)
        .map(|(row, mine)| {
            let z: Vec<f32> =
                row.iter().zip(&by_topic).map(|(x, t)| x - 0.5 * t - 0.5 * mine + 0.5 * overall).collect();
            let mut order: Vec<usize> = (0..z.len()).collect();
            order.sort_by(|&a, &b| z[b].total_cmp(&z[a]));
            let mut p = vec![0.0; z.len()];
            for &j in order.iter().take(TOPICS_KEPT) {
                p[j] = (z[j] / TOPIC_SHARPNESS).exp();
            }
            unit(&mut p);
            p
        })
        .collect()
}

pub struct Reading {
    pub alike: Matrix,
    profiles: Vec<Vec<f32>>,
}

/// Reads all the notes together. `doc` and `reading` are the two raw vectors of each note;
/// `topics` the vectors of `topic_inputs()`.
pub fn read(texts: &[&str], doc: &[Vec<f32>], reading: &[Vec<f32>], topics: &[Vec<f32>]) -> Reading {
    let n = texts.len();
    let own = profiles(reading, topics);
    let (x, y) = (centred(reading), centred(doc));
    let (held, count) = names(texts);
    let scale = (n.max(2) as f32).ln();
    let base = Matrix::build(n, |i, j| {
        let shared: f32 = if i == j {
            0.0
        } else {
            held[i].intersection(&held[j]).map(|w| (n as f32 / count[w] as f32).ln() / scale).sum()
        };
        (1.0 - DOC_SHARE) * dot(&x[i], &x[j]) + DOC_SHARE * dot(&y[i], &y[j]) + NAME_WEIGHT * shared.min(1.0)
    });
    let profiles: Vec<Vec<f32>> = (0..n)
        .map(|i| {
            let mut near: Vec<usize> = (0..n).filter(|&j| j != i).collect();
            near.sort_by(|&a, &b| base.at(i, b).total_cmp(&base.at(i, a)));
            let mut p = own[i].clone();
            for &j in near.iter().take(BORROW_FROM) {
                let w = BORROW * base.at(i, j).max(0.0);
                p.iter_mut().zip(&own[j]).for_each(|(a, b)| *a += w * b);
            }
            unit(&mut p);
            p
        })
        .collect();
    let alike = Matrix::build(n, |i, j| base.at(i, j) + TOPIC_WEIGHT * dot(&profiles[i], &profiles[j]));
    Reading { alike, profiles }
}

/// Average-linkage joining: the two most alike groups become one until none reach `stop`.
fn join(alike: &Matrix, ids: &[usize], stop: f32) -> Vec<Vec<usize>> {
    let m = ids.len();
    let mut groups: Vec<Vec<usize>> = ids.iter().map(|&i| vec![i]).collect();
    let mut s = Matrix::build(m, |a, b| alike.at(ids[a], ids[b]));
    let mut live: Vec<usize> = (0..m).collect();
    let best_of = |s: &Matrix, live: &[usize], a: usize| {
        live.iter().copied().filter(|&b| b != a).max_by(|&b, &c| s.at(a, b).total_cmp(&s.at(a, c)))
    };
    let mut best: Vec<Option<usize>> = (0..m).map(|a| best_of(&s, &live, a)).collect();
    loop {
        let top = live
            .iter()
            .filter_map(|&a| best[a].map(|b| (s.at(a, b), a, b)))
            .max_by(|x, y| x.0.total_cmp(&y.0));
        let Some((score, a, b)) = top else { break };
        if score < stop {
            break;
        }
        let (a, b) = (a.min(b), a.max(b));
        let (na, nb) = (groups[a].len() as f32, groups[b].len() as f32);
        live.retain(|&c| c != b);
        for &c in live.iter().filter(|&&c| c != a) {
            let v = (na * s.at(a, c) + nb * s.at(b, c)) / (na + nb);
            s.set(a, c, v);
        }
        let taken = std::mem::take(&mut groups[b]);
        groups[a].extend(taken);
        for i in 0..live.len() {
            let c = live[i];
            if c == a || best[c] == Some(a) || best[c] == Some(b) {
                best[c] = best_of(&s, &live, c);
            } else if best[c].is_some_and(|d| s.at(c, a) > s.at(c, d)) {
                best[c] = Some(a);
            }
        }
    }
    live.into_iter().map(|a| std::mem::take(&mut groups[a])).collect()
}

/// The groups of at least `least` among `ids`, biggest first.
pub fn groups(alike: &Matrix, ids: &[usize], least: usize) -> Vec<Vec<usize>> {
    let (mut out, small): (Vec<_>, Vec<_>) = join(alike, ids, JOIN).into_iter().partition(|g| g.len() >= least);
    // A note that only had a partner or two may still suit one of the groups. The next Sync
    // would put it there, so it goes there now.
    let mut left: Vec<usize> = small.into_iter().flatten().collect();
    loop {
        let suits = |i: usize| {
            (0..out.len())
                .filter_map(|g| alike.mean_to(i, &out[g]).map(|s| (g, s)))
                .max_by(|a, b| a.1.total_cmp(&b.1))
                .filter(|&(_, s)| s >= JOIN)
        };
        let best = left.iter().enumerate().filter_map(|(k, &i)| suits(i).map(|(g, s)| (k, g, s))).max_by(|a, b| a.2.total_cmp(&b.2));
        let Some((k, g, _)) = best else { break };
        out[g].push(left.swap_remove(k));
    }
    out.sort_by_key(|g| std::cmp::Reverse(g.len()));
    out
}

impl Reading {
    /// The topic these notes share most, as a box name, skipping names already `taken`
    /// (lower case). A box is called this until the generative model names it.
    pub fn heading(&self, members: &[usize], taken: &HashSet<String>) -> Option<&'static str> {
        let topics = topics();
        let mut share: Vec<(f32, &'static str)> = topics
            .iter()
            .enumerate()
            .map(|(k, t)| (members.iter().map(|&i| self.profiles[i][k]).sum(), t.name))
            .collect();
        share.sort_by(|a, b| b.0.total_cmp(&a.0));
        share.into_iter().take_while(|s| s.0 > 0.0).map(|s| s.1).find(|n| !taken.contains(&n.to_lowercase()))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn v0_45_topic_map_is_whole_and_names_each_topic_once() {
        let t = topics();
        assert_eq!(t.len(), include_str!("topics.txt").lines().count(), "a line without three parts is dropped silently");
        let names: HashSet<String> = t.iter().map(|t| t.name.to_lowercase()).collect();
        assert_eq!(names.len(), t.len());
        assert!(t.iter().all(|t| !t.hint.trim().is_empty()));
    }

    #[test]
    fn v0_45_a_chain_of_notes_is_not_one_group() {
        // Each note is close only to the next one along. DBSCAN makes one group of all six.
        let chain = Matrix::build(6, |i, j| if i == j { 1.0 } else if i.abs_diff(j) == 1 { 0.5 } else { -0.2 });
        let got = join(&chain, &[0, 1, 2, 3, 4, 5], JOIN);
        assert!(got.iter().all(|g| g.len() <= 2), "{got:?}");
    }

    #[test]
    fn v0_45_joining_takes_the_best_pair_first_and_averages() {
        // 0-1 tight, 2-3 tight; 1-2 are fairly close but the two pairs are not, on average.
        let m = Matrix::build(4, |i, j| match (i.max(j), i.min(j)) {
            (a, b) if a == b => 1.0,
            (1, 0) | (3, 2) => 0.9,
            (2, 1) => 0.6,
            _ => 0.1,
        });
        let mut got = join(&m, &[0, 1, 2, 3], JOIN);
        got.iter_mut().for_each(|g| g.sort_unstable());
        got.sort();
        assert_eq!(got, vec![vec![0, 1], vec![2, 3]]);
    }

    #[test]
    fn v0_45_a_leftover_joins_the_group_it_suits_at_once() {
        // 3 pairs up with 4, which nothing else is like; on its own it suits the three.
        let m = Matrix::build(5, |i, j| match (i.max(j), i.min(j)) {
            (a, b) if a == b => 1.0,
            (4, 3) => 0.7,
            (4, _) => -0.5,
            (3, _) => 0.4,
            _ => 0.9,
        });
        let mut got = groups(&m, &[0, 1, 2, 3, 4], 3);
        got[0].sort_unstable();
        assert_eq!(got, vec![vec![0, 1, 2, 3]]);
    }

    #[test]
    fn v0_45_a_name_is_a_capital_inside_a_sentence() {
        let got = capitalised("Paid Rohan for the villa. Tomorrow we meet Maya\nGoa was fun, OK with NASA and Jo: Later");
        assert_eq!(got, HashSet::from(["Rohan", "Maya"]));
    }

    #[test]
    fn v0_45_a_name_in_one_note_or_in_most_notes_says_nothing() {
        let mut t = vec!["with Rohan and Maya at home"; 4];
        t.extend(vec!["with Maya at home"; 29]);
        t.push("with Zara at home");
        let (held, _) = names(&t);
        assert_eq!(held[0], HashSet::from(["Rohan"]));
        assert!(held[33].is_empty());
    }
}
