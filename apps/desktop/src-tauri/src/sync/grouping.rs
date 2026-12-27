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
//! v0.46 (ADR-0065): a group is only an idea until it has been checked. `Reading::sort` runs
//!   1. **Temporary groups** (`draft`): the joining is done six times, trusting the clues
//!      differently each time (`VIEWS`), and notes that kept landing together form a group.
//!      Boxed and loose notes are decided together, so a new group can call a note out of an old
//!      box it never suited.
//!   2. **Checks** (`check`): a note stays only when it leans clearly to its own group over the
//!      next one; a group left with too few notes is dropped.
//!   3. **The auditor** (`place_loose`): goes over the groups that passed and puts in the loose
//!      notes that clearly belong to one of them.
//!
//! What comes out is what gets a box. A note in the wrong box is worse than a loose one, so every
//! doubt ends in "loose".
//!
//! Pure arithmetic: no database, no model, no clock.

use std::collections::{BTreeMap, HashMap, HashSet};

/// The task prompt EmbeddingGemma documents for clustering.
pub const READING_PREFIX: &str = "task: clustering | query: ";
/// The six ways of looking: how much the topic map counts, and how alike two groups must then
/// be on average to join.
const VIEWS: [(f32, f32); 6] = [(0.6, 0.30), (0.6, 0.45), (0.3, 0.20), (0.3, 0.30), (0.0, 0.05), (0.0, 0.12)];
/// The share of `VIEWS` in which notes must land together, on average, to share a box.
const AGREE: f32 = 0.6;
/// Notes already in one box count as this much more agreed on, so cards don't wander.
const STAY: f32 = 0.2;
/// How much the topic map counts when a group is checked.
const CHECK_TOPIC: f32 = 0.6;
/// What a note needs to stay in a temporary group: how alike it is to the others there, and how
/// much more than to any other group.
const FIT: (f32, f32) = (0.35, 0.10);
/// The same for a note that is in that box already.
const FIT_HOME: (f32, f32) = (0.25, 0.0);
/// The same for a loose note the auditor puts in: nobody grouped it, so it has to be plainer.
const FIT_LOOSE: (f32, f32) = (0.5, 0.2);
/// Dropping notes changes the groups the rest are measured against, so checks run again.
const CHECK_ROUNDS: usize = 4;
/// Sorting starts over from its own answer until nothing moves, so the next Sync moves nothing.
const SETTLE_ROUNDS: usize = 4;
/// The matrix is n × n: past this many notes Sync uses the older method.
pub const MAX_NOTES: usize = 4000;

const DOC_SHARE: f32 = 0.3;
const NAME_WEIGHT: f32 = 0.15;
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
    fn at(&self, i: usize, j: usize) -> f32 {
        self.v[i * self.n + j]
    }
    fn set(&mut self, i: usize, j: usize, s: f32) {
        self.v[i * self.n + j] = s;
        self.v[j * self.n + i] = s;
    }
    /// How alike note `i` is to `others` on average, itself left out.
    fn mean_to(&self, i: usize, others: &[usize]) -> Option<f32> {
        let (sum, n) = others
            .iter()
            .filter(|&&j| j != i)
            .fold((0.0, 0usize), |(s, n), &j| (s + self.at(i, j), n + 1));
        (n > 0).then(|| sum / n as f32)
    }
}

/// Words that look like a name: a capital then small letters, not opening a sentence or a line.
pub(super) fn capitalised(text: &str) -> HashSet<&str> {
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

pub(super) fn words(text: &str) -> impl Iterator<Item = (usize, &str)> {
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
    /// Meaning and names.
    base: Matrix,
    /// The topic map.
    topic: Matrix,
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
    let topic = Matrix::build(n, |i, j| dot(&profiles[i], &profiles[j]));
    Reading { base, topic, profiles }
}

/// The likeness of two groups that may never become one.
const NEVER: f32 = -9.0;

/// Average-linkage joining: the two most alike groups become one until none reach `stop`.
/// Each starting group comes with its owner, if it has one; two owned groups never join.
fn join<O: Copy>(alike: impl Fn(usize, usize) -> f32, start: Vec<(Vec<usize>, Option<O>)>, stop: f32) -> Vec<(Vec<usize>, Option<O>)> {
    let mut groups = start;
    let m = groups.len();
    let mut s = Matrix::build(m, |a, b| {
        let ((ga, oa), (gb, ob)) = (&groups[a], &groups[b]);
        if a == b || oa.is_some() && ob.is_some() {
            return NEVER;
        }
        let sum: f32 = ga.iter().flat_map(|&i| gb.iter().map(move |&j| (i, j))).map(|(i, j)| alike(i, j)).sum();
        sum / (ga.len() * gb.len()) as f32
    });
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
        let (na, nb) = (groups[a].0.len() as f32, groups[b].0.len() as f32);
        live.retain(|&c| c != b);
        for &c in live.iter().filter(|&&c| c != a) {
            let (x, y) = (s.at(a, c), s.at(b, c));
            s.set(a, c, if x == NEVER || y == NEVER { NEVER } else { (na * x + nb * y) / (na + nb) });
        }
        let (taken, owner) = std::mem::take(&mut groups[b]);
        groups[a].0.extend(taken);
        groups[a].1 = groups[a].1.or(owner);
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

/// The groups worth a box: those of at least `least`, and those that have an owner.
fn groups<O: Copy>(alike: impl Fn(usize, usize) -> f32, start: Vec<(Vec<usize>, Option<O>)>, stop: f32, least: usize) -> Vec<(Vec<usize>, Option<O>)> {
    let (mut out, small): (Vec<_>, Vec<_>) =
        join(&alike, start, stop).into_iter().partition(|(g, owner)| owner.is_some() || g.len() >= least);
    // A note that only had a partner or two may still suit one of the groups. The next Sync
    // would put it there, so it goes there now.
    let mut left: Vec<usize> = small.into_iter().flat_map(|(g, _)| g).collect();
    // Each leftover's sum over each group, kept up to date as notes go in.
    let mut sums: Vec<Vec<f32>> =
        left.iter().map(|&i| out.iter().map(|(g, _)| g.iter().map(|&j| alike(i, j)).sum()).collect()).collect();
    loop {
        let best = (0..left.len())
            .flat_map(|k| (0..out.len()).map(move |g| (k, g)))
            .map(|(k, g)| (k, g, sums[k][g] / out[g].0.len() as f32))
            .max_by(|a, b| a.2.total_cmp(&b.2));
        let Some((k, g, _)) = best.filter(|b| b.2 >= stop) else { break };
        let i = left.swap_remove(k);
        sums.swap_remove(k);
        out[g].0.push(i);
        for (&j, row) in left.iter().zip(&mut sums) {
            row[g] += alike(i, j);
        }
    }
    out
}

/// Where a note ends up.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Place {
    /// In the box with this number, as the caller numbered them.
    Box(usize),
    /// In a new group; the same number means the same group.
    New(usize),
    Loose,
}

/// The box or new group of each note, by number.
type Sorted = Vec<Option<usize>>;

fn members(of: &[Option<usize>]) -> BTreeMap<usize, Vec<usize>> {
    let mut out: BTreeMap<usize, Vec<usize>> = BTreeMap::new();
    for (i, g) in of.iter().enumerate() {
        if let Some(g) = g {
            out.entry(*g).or_default().push(i);
        }
    }
    out
}

/// Temporary groups. `home` is the box each note is in now, and a `held` note stays in it
/// whatever it is like. A group that forms round a held note is that note's box; any other group
/// takes over the box most of it came from, or gets a new number from `fresh` up.
fn draft(agreed: &Matrix, home: &[Option<usize>], held: &[bool], fresh: usize, least: usize) -> Sorted {
    let n = home.len();
    let alike = |i: usize, j: usize| agreed.at(i, j) + if home[i].is_some() && home[i] == home[j] { STAY } else { 0.0 };
    let mut owned: BTreeMap<usize, Vec<usize>> = BTreeMap::new();
    let mut start = Vec::new();
    for i in 0..n {
        match home[i] {
            Some(b) if held[i] => owned.entry(b).or_default().push(i),
            _ if held[i] => {}
            _ => start.push((vec![i], None)),
        }
    }
    let mut used: HashSet<usize> = owned.keys().copied().collect();
    start.extend(owned.into_iter().map(|(b, g)| (g, Some(b))));
    let mut found = groups(alike, start, AGREE, least);
    found.sort_by_key(|(g, _)| (std::cmp::Reverse(g.len()), g.iter().min().copied()));

    let mut claims: Vec<(usize, usize, usize)> = Vec::new();
    for (g, (notes, owner)) in found.iter().enumerate() {
        if owner.is_none() {
            let mut from: BTreeMap<usize, usize> = BTreeMap::new();
            notes.iter().filter_map(|&i| home[i]).for_each(|b| *from.entry(b).or_default() += 1);
            claims.extend(from.into_iter().map(|(b, count)| (count, b, g)));
        }
    }
    claims.sort_by_key(|&(count, b, g)| (std::cmp::Reverse(count), b, g));
    for (_, b, g) in claims {
        if found[g].1.is_none() && used.insert(b) {
            found[g].1 = Some(b);
        }
    }
    let mut next = home.iter().flatten().copied().max().map_or(fresh, |m| fresh.max(m + 1));
    let mut out: Sorted = (0..n).map(|i| home[i].filter(|_| held[i])).collect();
    for (notes, owner) in found {
        let g = owner.unwrap_or_else(|| {
            next += 1;
            next - 1
        });
        notes.into_iter().for_each(|i| out[i] = Some(g));
    }
    out
}

/// Drops groups of fewer than `least` notes, unless one of them is held there.
fn drop_small(of: &mut Sorted, held: &[bool], least: usize) {
    for notes in members(of).into_values() {
        if notes.len() < least && !notes.iter().any(|&i| held[i]) {
            notes.into_iter().for_each(|i| of[i] = None);
        }
    }
}

/// How alike note `i` is to its group on average, and to the next best one.
fn lean(alike: &Matrix, groups: &BTreeMap<usize, Vec<usize>>, i: usize, own: usize) -> (f32, f32) {
    let next = groups
        .iter()
        .filter(|(g, _)| **g != own)
        .filter_map(|(_, notes)| alike.mean_to(i, notes))
        .fold(-1.0, f32::max);
    // On its own in the box: nothing says it is out of place.
    (alike.mean_to(i, &groups[&own]).unwrap_or(1.0), next)
}

/// Lets go of every note that does not lean clearly enough to the group it was put in.
fn check(alike: &Matrix, mut of: Sorted, held: &[bool], least: usize, (fit, lead): (f32, f32)) -> Sorted {
    for _ in 0..CHECK_ROUNDS {
        let groups = members(&of);
        let out: Vec<usize> = (0..of.len())
            .filter(|&i| !held[i])
            .filter(|&i| {
                of[i].is_some_and(|g| {
                    let (own, next) = lean(alike, &groups, i, g);
                    own < fit || own - next < lead
                })
            })
            .collect();
        if out.is_empty() {
            break;
        }
        out.into_iter().for_each(|i| of[i] = None);
        drop_small(&mut of, held, least);
    }
    of
}

/// The auditor: a loose note that is plainly about one group's subject goes in.
fn place_loose(alike: &Matrix, of: Sorted, held: &[bool]) -> Sorted {
    let groups = members(&of);
    (0..of.len())
        .map(|i| {
            if of[i].is_some() || held[i] {
                return of[i];
            }
            let mut near: Vec<(f32, usize)> =
                groups.iter().filter_map(|(&g, notes)| Some((alike.mean_to(i, notes)?, g))).collect();
            near.sort_by(|a, b| b.0.total_cmp(&a.0));
            let &(best, g) = near.first()?;
            let next = near.get(1).map_or(-1.0, |x| x.0);
            (best >= FIT_LOOSE.0 && best - next >= FIT_LOOSE.1).then_some(g)
        })
        .collect()
}

/// Temporary groups, checks, auditor, over again until nothing moves.
fn settle(agreed: &Matrix, alike: &Matrix, home: &[Option<usize>], held: &[bool], least: usize) -> Vec<Place> {
    let fresh = home.iter().flatten().max().map_or(0, |m| m + 1);
    let mut now = home.to_vec();
    for _ in 0..SETTLE_ROUNDS {
        let temporary = draft(agreed, &now, held, fresh, least);
        let mut sure = check(alike, temporary.clone(), held, least, FIT);
        let nearly = check(alike, temporary, held, least, FIT_HOME);
        for i in 0..now.len() {
            if sure[i].is_none() && nearly[i].is_some() && nearly[i] == now[i] {
                sure[i] = nearly[i];
            }
        }
        drop_small(&mut sure, held, least);
        let next = place_loose(alike, sure, held);
        let done = next == now;
        now = next;
        if done {
            break;
        }
    }
    now.into_iter()
        .map(|g| match g {
            None => Place::Loose,
            Some(g) if g < fresh => Place::Box(g),
            Some(g) => Place::New(g),
        })
        .collect()
}

impl Reading {
    /// How often each pair of notes lands in one group, over `VIEWS`.
    fn agreed(&self, least: usize) -> Matrix {
        let n = self.base.n;
        let views: Vec<Vec<Vec<usize>>> = std::thread::scope(|s| {
            let runs = VIEWS.map(|(topic, stop)| {
                s.spawn(move || {
                    let alike = |i: usize, j: usize| self.base.at(i, j) + topic * self.topic.at(i, j);
                    let alone = (0..n).map(|i| (vec![i], None::<()>)).collect();
                    groups(alike, alone, stop, least).into_iter().map(|(g, _)| g).collect()
                })
            });
            runs.into_iter().map(|r| r.join().expect("pure arithmetic")).collect()
        });
        let mut m = Matrix { n, v: vec![0.0; n * n] };
        for g in views.iter().flatten() {
            for &i in g {
                for &j in g {
                    m.v[i * n + j] += 1.0 / VIEWS.len() as f32;
                }
            }
        }
        m
    }

    /// Where every note belongs. `home` is the number of the box each is in now; a `held` note
    /// is the user's (or its project's) and stays there, or stays loose.
    pub fn sort(&self, home: &[Option<usize>], held: &[bool], least: usize) -> Vec<Place> {
        let alike = Matrix::build(self.base.n, |i, j| self.base.at(i, j) + CHECK_TOPIC * self.topic.at(i, j));
        settle(&self.agreed(least), &alike, home, held, least)
    }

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

    fn alone(n: usize) -> Vec<(Vec<usize>, Option<usize>)> {
        (0..n).map(|i| (vec![i], None)).collect()
    }

    fn sorted(found: Vec<(Vec<usize>, Option<usize>)>) -> Vec<Vec<usize>> {
        let mut out: Vec<Vec<usize>> = found.into_iter().map(|(g, _)| g).collect();
        out.iter_mut().for_each(|g| g.sort_unstable());
        out.sort();
        out
    }

    #[test]
    fn v0_45_a_chain_of_notes_is_not_one_group() {
        // Each note is close only to the next one along. DBSCAN makes one group of all six.
        let chain = |i: usize, j: usize| if i == j { 1.0 } else if i.abs_diff(j) == 1 { 0.5 } else { -0.2 };
        let got = join(chain, alone(6), 0.3);
        assert!(got.iter().all(|(g, _)| g.len() <= 2), "{got:?}");
    }

    #[test]
    fn v0_45_joining_takes_the_best_pair_first_and_averages() {
        // 0-1 tight, 2-3 tight; 1-2 are fairly close but the two pairs are not, on average.
        let m = |i: usize, j: usize| match (i.max(j), i.min(j)) {
            (a, b) if a == b => 1.0,
            (1, 0) | (3, 2) => 0.9,
            (2, 1) => 0.6,
            _ => 0.1,
        };
        assert_eq!(sorted(join(m, alone(4), 0.3)), vec![vec![0, 1], vec![2, 3]]);
    }

    #[test]
    fn v0_45_a_leftover_joins_the_group_it_suits_at_once() {
        // 3 pairs up with 4, which nothing else is like; on its own it suits the three.
        let m = |i: usize, j: usize| match (i.max(j), i.min(j)) {
            (a, b) if a == b => 1.0,
            (4, 3) => 0.7,
            (4, _) => -0.5,
            (3, _) => 0.4,
            _ => 0.9,
        };
        assert_eq!(sorted(groups(m, alone(5), 0.3, 3)), vec![vec![0, 1, 2, 3]]);
    }

    /// Notes of one letter always land together, notes of two letters half the time.
    fn by_letter(s: &str) -> Matrix {
        let c: Vec<char> = s.chars().collect();
        Matrix::build(c.len(), |i, j| if c[i] == c[j] { 1.0 } else if c[i] == '?' || c[j] == '?' { 0.5 } else { 0.0 })
    }

    /// Sorts notes that are exactly as alike as they agree.
    fn sort(m: &Matrix, home: &[Option<usize>], held: &[bool]) -> Vec<Place> {
        settle(m, m, home, held, 3)
    }

    #[test]
    fn v0_46_a_note_that_fits_only_half_the_time_stays_loose() {
        let got = sort(&by_letter("aaabbb?"), &[None; 7], &[false; 7]);
        assert!(got[..6].iter().all(|p| matches!(p, Place::New(_))) && got[0] != got[3], "{got:?}");
        assert_eq!(got[6], Place::Loose);
    }

    #[test]
    fn v0_46_loose_notes_can_call_a_note_out_of_an_old_box() {
        // The first `b` sits in box 7 with the a's; two loose b's make a group with it.
        let got = sort(&by_letter("aaabbb"), &[Some(7), Some(7), Some(7), Some(7), None, None], &[false; 6]);
        assert_eq!(got[..3], [Place::Box(7); 3]);
        assert!(matches!(got[3], Place::New(_)) && got[3] == got[4] && got[4] == got[5], "{got:?}");
    }

    #[test]
    fn v0_46_a_held_note_stays_and_its_box_gets_the_notes_like_it() {
        let home = [Some(1), None, None, Some(2), None];
        let got = sort(&by_letter("aaabb"), &home, &[true, false, false, true, false]);
        assert_eq!(got, [Place::Box(1), Place::Box(1), Place::Box(1), Place::Box(2), Place::Box(2)]);
        // Two boxes the user filed into are never made one, however alike they are.
        assert_eq!(sort(&by_letter("aa"), &[Some(1), Some(2)], &[true, true]), [Place::Box(1), Place::Box(2)]);
        // Pinned loose is loose for good, and no reason to box the others.
        assert_eq!(sort(&by_letter("aaa"), &[None; 3], &[true, false, false]), [Place::Loose; 3]);
    }

    #[test]
    fn v0_46_a_check_lets_go_of_a_note_torn_between_two_groups() {
        // 3 was grouped with the first three, and is nearly as much like the other three.
        let m = Matrix::build(7, |i, j| match (i.max(j), i.min(j)) {
            (a, b) if a == b => 1.0,
            (3, _) => 0.60,
            (_, 3) => 0.55,
            (a, b) if (a < 3) == (b < 3) => 0.9,
            _ => 0.0,
        });
        let put = vec![Some(0), Some(0), Some(0), Some(0), Some(1), Some(1), Some(1)];
        let got = check(&m, put.clone(), &[false; 7], 3, FIT);
        assert_eq!(got, [Some(0), Some(0), Some(0), None, Some(1), Some(1), Some(1)]);
        // In its own box already, it may stay; held, it always does.
        assert_eq!(check(&m, put.clone(), &[false; 7], 3, FIT_HOME), put);
        let mut held = [false; 7];
        held[3] = true;
        assert_eq!(check(&m, put.clone(), &held, 3, FIT), put);
    }

    #[test]
    fn v0_46_a_group_the_checks_leave_too_small_is_no_group() {
        let m = by_letter("aab");
        assert_eq!(check(&m, vec![Some(0); 3], &[false; 3], 3, FIT), [None; 3]);
        assert_eq!(check(&m, vec![Some(0); 3], &[true, false, false], 3, FIT), [Some(0), Some(0), None]);
    }

    #[test]
    fn v0_46_the_auditor_places_only_a_note_plainly_of_one_group() {
        let near = |third: f32| {
            Matrix::build(7, move |i, j| match (i.max(j), i.min(j)) {
                (a, b) if a == b => 1.0,
                (6, b) if b < 3 => 0.7,
                (6, _) => third,
                (a, b) if (a < 3) == (b < 3) => 0.9,
                _ => 0.0,
            })
        };
        let put = vec![Some(0), Some(0), Some(0), Some(1), Some(1), Some(1), None];
        assert_eq!(place_loose(&near(0.1), put.clone(), &[false; 7])[6], Some(0));
        assert_eq!(place_loose(&near(0.6), put.clone(), &[false; 7])[6], None, "torn between two");
        let mut held = [false; 7];
        held[6] = true;
        assert_eq!(place_loose(&near(0.1), put, &held)[6], None, "the user pinned it loose");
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
