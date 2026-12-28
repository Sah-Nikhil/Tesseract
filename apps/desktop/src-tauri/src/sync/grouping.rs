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
//! v0.47 (ADR-0066) adds a fourth: **what the generative model made of the note** (`Mind`), its
//! state just before it would have named a folder. It writes nothing and decides nothing alone.
//!
//! `Reading::sort` is the one engine. Every event that can change where notes belong (a note
//! arrived or changed, a box formed, the user moved something) ends in a run of it:
//!   1. **Temporary groups** (`crowds`, `draft`): two unlike ways of grouping, nine runs of each,
//!      and only notes that keep landing together form a group. One ties each note to its nearest
//!      few and cuts the web where it is thin (Louvain's method, good at whole groups in a large
//!      Vault); the other asks only whether notes are alike enough to share a group. Boxed and
//!      loose notes are decided together, so a new group can call a note out of an old box.
//!   2. **Checks** (`check`): a note stays only when it leans clearly to its own group over the
//!      next one; a group left with too few notes is dropped.
//!   3. **The auditor** (`place_loose`): goes over the groups that passed and puts in the loose
//!      notes that clearly belong to one of them.
//!
//! Steps 2 and 3 also ask what a group's own **keywords** say (`Keywords`). Every content word of
//! every note in the group counts by how much more often the group uses it than the rest of the
//! Vault does, and every note is looked at for those words. So a group that has just formed calls
//! in the notes that speak its language, out of another box or from the loose ones.
//!
//! v0.49 (ADR-0068) adds **a second group finder** (`Reading::proposals`). It joins freely instead
//! of asking eighteen runs to agree, so it finds more groups and is wrong more often. It needs the
//! generative model's clue; without it, step 1 above proposes the groups. What it finds
//! is only proposed: on a card the user answers (`cards`), or, in a Vault that has no box yet, as the
//! temporary groups `Reading::sort` starts from and checks.
//!
//! In a small Vault (`few`, `Bars::of`) each note is compared with an average it is a good part
//! of, so everything looks less alike than it is, and that is allowed for.
//!
//! What comes out is what gets a box. A note in the wrong box is worse than a loose one, so every
//! doubt ends in "loose".
//!
//! Pure arithmetic: no database, no model, no clock.

use std::collections::{BTreeMap, HashMap, HashSet};

/// The task prompt EmbeddingGemma documents for clustering.
pub const READING_PREFIX: &str = "task: clustering | query: ";
/// In what share of the votes notes must land together.
const AGREE: f32 = 0.6;
/// How alike notes must be to be worth each other's company, three opinions (`stand_together`),
/// and what share of the votes that way of grouping has; `cut_web` has the rest.
const STANDS: [f32; 3] = [0.15, 0.30, 0.45];
const STAND_VOTES: f32 = 0.6;
/// The most notes one note is tied to; each run takes up to two more.
const TIES: usize = 6;
/// A box keeps its name and place when this share of it is still together.
const SAME_BOX: f32 = 0.5;
/// How much the topic map counts.
const TOPIC_WEIGHT: f32 = 0.6;
/// How much the generative model's state of mind counts.
const MIND_WEIGHT: f32 = 0.5;
/// The directions of that state every note shares most, which say nothing and are turned down.
const MIND_COMMON: usize = 32;
/// How much the keywords add to likeness. A note that shares nothing with a group adds nothing.
const KEYWORD_WEIGHT: f32 = 0.15;
/// Softens the count of a word in a small group: one use in three notes is weak evidence.
const KEYWORD_SMOOTH: f32 = 0.3;
/// Dropping notes changes the groups the rest are measured against, so checks run again.
const CHECK_ROUNDS: usize = 4;
/// Sorting starts over from its own answer until nothing moves, so the next Sync moves nothing.
const SETTLE_ROUNDS: usize = 4;
/// Notes this much more alike than is usual in their box, in spreads, are a smaller group of it.
const INSIDE_ALIKE: f32 = 0.9;
const INSIDE_PAIR: f32 = 1.3;
/// The smaller groups must hold this share of the box between them, or the box is about one thing.
const INSIDE_LEAST: f32 = 0.3;
/// How much more alike than two notes usually are, in spreads. Of the lines found at medium or
/// above three in four were fair; of those between 2.3 and medium half were not, so a weak line
/// is only for a note that has just left a box.
const LINE_MEDIUM: f32 = 3.0;
const LINE_STRONG: f32 = 3.5;
/// A word in more than this share of the notes ties nothing together.
const LINE_COMMON: f32 = 0.05;
const LINES_PER_NOTE: usize = 2;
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

/// How alike two groups must be, on average over their notes, for `Reading::bunches` to join them.
const BUNCH_ALIKE: f32 = 0.25;
/// The fewest notes that are a group worth proposing.
const PROPOSED_LEAST: usize = 3;
/// The most that names can add to the likeness of two notes in `Reading::bunches`.
const NAMES_EARN_MOST: f32 = 0.60;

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

/// Words that carry no subject, English and the Hindi written in Latin letters that turns up
/// between it.
const FILLER: &str = include_str!("filler.txt");

/// "reels" and "reel", "baking" and "baked": near enough for counting.
pub(super) fn stem(word: &str) -> &str {
    ["ings", "ing", "ies", "ers", "er", "ed", "es", "s", "ly"]
        .iter()
        .find_map(|end| word.strip_suffix(end).filter(|w| w.chars().count() >= 3))
        .unwrap_or(word)
}

/// The content words of a text, lower case, in order, repeats included.
pub(super) fn content_words(text: &str) -> Vec<String> {
    static SKIP: std::sync::OnceLock<HashSet<&str>> = std::sync::OnceLock::new();
    let skip = SKIP.get_or_init(|| FILLER.split_whitespace().collect());
    text.split(|c: char| !c.is_alphabetic())
        .filter(|w| w.chars().count() >= 3)
        .map(str::to_lowercase)
        .filter(|w| !skip.contains(w.as_str()))
        .collect()
}

/// Every keyword of every note.
pub struct Keywords {
    /// Each note's words, by number, once each.
    of: Vec<Vec<usize>>,
    /// 0 for a word in every note, 1 for a word in one.
    rare: Vec<f32>,
    /// How many notes hold the word.
    count: Vec<f32>,
    /// The word as it was first met.
    word: Vec<String>,
}

/// A group and how many of its notes hold each word.
struct Group {
    notes: Vec<usize>,
    holds: HashMap<usize, f32>,
}

impl Keywords {
    fn read(texts: &[&str]) -> Self {
        let mut number: HashMap<String, usize> = HashMap::new();
        let mut count: Vec<f32> = Vec::new();
        let mut word: Vec<String> = Vec::new();
        let of: Vec<Vec<usize>> = texts
            .iter()
            .map(|t| {
                let mut own: BTreeMap<String, String> = BTreeMap::new();
                for w in content_words(t) {
                    own.entry(stem(&w).to_string()).or_insert(w);
                }
                own.into_iter()
                    .map(|(stem, w)| {
                        let k = *number.entry(stem).or_insert_with(|| {
                            count.push(0.0);
                            word.push(w);
                            count.len() - 1
                        });
                        count[k] += 1.0;
                        k
                    })
                    .collect()
            })
            .collect();
        let n = texts.len().max(2) as f32;
        let rare = count.iter().map(|c| (n / c).ln() / n.ln()).collect();
        Keywords { of, rare, count, word }
    }

    /// The most telling word two notes share, if it is one that few notes use.
    fn shared(&self, i: usize, j: usize) -> Option<&str> {
        let few = (self.of.len() as f32 * LINE_COMMON).max(3.0);
        self.of[i]
            .iter()
            .filter(|&&k| self.count[k] <= few && self.of[j].contains(&k))
            .max_by(|&&a, &&b| self.rare[a].total_cmp(&self.rare[b]).then(b.cmp(&a)))
            .map(|&k| self.word[k].as_str())
    }

    fn group(&self, notes: Vec<usize>) -> Group {
        let mut holds: HashMap<usize, f32> = HashMap::new();
        for &k in notes.iter().filter_map(|&i| self.of.get(i)).flatten() {
            *holds.entry(k).or_default() += 1.0;
        }
        Group { notes, holds }
    }

    /// How much note `i` uses the words that belong to this group, itself left out of the count.
    fn share(&self, i: usize, group: &Group) -> f32 {
        let Some(words) = self.of.get(i).filter(|w| !w.is_empty()) else { return 0.0 };
        let inside = f32::from(u8::from(group.notes.contains(&i)));
        let size = group.notes.len() as f32 - inside;
        if size == 0.0 {
            return 0.0;
        }
        let others = (self.of.len() as f32 - 1.0).max(1.0);
        let sum: f32 = words
            .iter()
            .filter_map(|k| Some((k, group.holds.get(k)? - inside)))
            .filter(|(_, held)| *held > 0.0)
            .map(|(&k, held)| {
                let usual = (self.count[k] - 1.0) / others * size;
                self.rare[k] * ((held + KEYWORD_SMOOTH) / (usual + KEYWORD_SMOOTH)).ln().max(0.0)
            })
            .sum();
        sum / (words.len() as f32).sqrt()
    }
}

/// What a note needs to be in a group: how well it must suit the group, and how much better than
/// any other group.
#[derive(Clone, Copy)]
struct Bars {
    fit: f32,
    lead: f32,
}

impl Bars {
    /// A larger Vault has more groups to be wrong about. Easier bars for a small one were tried and
    /// filed more notes, too many of them wrong.
    fn of(notes: usize) -> Self {
        let t = ((notes as f32 - 40.0) / 60.0).clamp(0.0, 1.0);
        Bars { fit: 0.35, lead: 0.10 + 0.05 * t }
    }
    /// For a note that is in that box already, so cards don't wander.
    fn at_home(self) -> Self {
        Bars { fit: self.fit - 0.10, lead: self.lead - 0.07 }
    }
}

/// How much better than any other box a note must suit one before it is filed there without
/// asking (ADR-0067). Below it the note stays loose and the user is offered boxes for it.
const SURE_LEAD: f32 = 0.30;
/// The most boxes a loose note is offered, and how far behind the best one another may be. Always
/// offering three showed as many and had the right one among them less often.
const CHOICES: usize = 5;
const CHOICE_NEAR: f32 = 0.25;
/// A box is also judged by the notes in it most like the one being filed: one box often holds
/// more than one subject.
const NEAREST: usize = 3;

/// A box a loose note could go into.
pub struct Offer {
    pub group: usize,
    /// How well it suits, for comparing one note's choices with another's.
    pub suits: f32,
    /// The boxes inside it, best first.
    pub parts: Vec<usize>,
}

/// How much less alike notes look for being few.
fn few(notes: usize) -> f32 {
    2.0 * (1.0 / (notes.max(2) as f32 - 1.0) - 1.0 / 30.0).max(0.0)
}

/// What the checks and the auditor judge by.
struct Judge<'a> {
    alike: &'a Matrix,
    keywords: &'a Keywords,
}

impl Judge<'_> {
    fn groups(&self, of: &[Option<usize>]) -> BTreeMap<usize, Group> {
        members(of).into_iter().map(|(g, notes)| (g, self.keywords.group(notes))).collect()
    }

    /// How well a note suits a group. `None`: there is nobody else in it.
    fn suits(&self, i: usize, group: &Group) -> Option<f32> {
        Some(self.alike.mean_to(i, &group.notes)? + KEYWORD_WEIGHT * self.keywords.share(i, group))
    }

    /// How high a box comes among those offered for a note.
    fn offers(&self, i: usize, group: &Group) -> Option<f32> {
        let mut near: Vec<f32> = group.notes.iter().filter(|&&j| j != i).map(|&j| self.alike.at(i, j)).collect();
        near.sort_by(|a, b| b.total_cmp(a));
        near.truncate(NEAREST);
        let nearest = near.iter().sum::<f32>() / near.len().max(1) as f32;
        let whole = self.alike.mean_to(i, &group.notes)?;
        Some((whole + nearest) / 2.0 + KEYWORD_WEIGHT * self.keywords.share(i, group))
    }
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

/// How alike the generative model's states of mind were at each two notes, in standard steps from
/// the average pair. `None` for a note it has not read yet.
struct Mind {
    alike: Matrix,
    read: Vec<bool>,
}

impl Mind {
    /// The states share a few strong directions that say "this is a note": the `MIND_COMMON`
    /// strongest are turned down, each to the geometric mean of itself and the first one kept.
    fn of(states: &[Option<&[f32]>]) -> Option<Self> {
        let have: Vec<usize> = (0..states.len()).filter(|&i| states[i].is_some()).collect();
        if have.len() < 4 {
            return None;
        }
        let mut x: Vec<Vec<f32>> = states.iter().flatten().map(|s| s.to_vec()).collect();
        let size = x[0].len();
        let mut mean = vec![0.0f32; size];
        x.iter().for_each(|r| mean.iter_mut().zip(r).for_each(|(m, v)| *m += v / have.len() as f32));
        x.iter_mut().for_each(|r| r.iter_mut().zip(&mean).for_each(|(v, m)| *v -= m));
        let n = have.len();
        let mut g = Matrix::build(n, |i, j| dot(&x[i], &x[j]));
        drop(x);
        let strong = strongest(&g, (MIND_COMMON + 1).min(n - 1));
        let kept = strong.last()?.0.max(0.0);
        for (size, way) in &strong[..strong.len() - 1] {
            let less = size - (size * kept).max(0.0).sqrt();
            for i in 0..n {
                for j in 0..n {
                    g.v[i * n + j] -= less * way[i] * way[j];
                }
            }
        }
        let long: Vec<f32> = (0..n).map(|i| g.at(i, i).max(1e-12).sqrt()).collect();
        let near = Matrix::build(n, |i, j| g.at(i, j) / (long[i] * long[j]));
        let (mean, step) = spread(&near, |_, _| true)?;
        let mut alike = Matrix { n: states.len(), v: vec![0.0; states.len() * states.len()] };
        for (a, &i) in have.iter().enumerate() {
            for (b, &j) in have.iter().enumerate() {
                alike.v[i * states.len() + j] = (near.at(a, b) - mean) / step;
            }
        }
        Some(Mind { alike, read: states.iter().map(Option::is_some).collect() })
    }

    /// Put on the scale of the other clues. A pair with an unread note keeps what it had.
    fn mix_into(&self, m: &mut Matrix) {
        let both = |i: usize, j: usize| self.read[i] && self.read[j];
        let Some((mean, step)) = spread(m, both) else { return };
        for i in 0..m.n {
            for j in 0..i {
                if both(i, j) {
                    let s = (1.0 - MIND_WEIGHT) * m.at(i, j) + MIND_WEIGHT * (self.alike.at(i, j) * step + mean);
                    m.set(i, j, s);
                }
            }
        }
    }
}

/// The mean of a matrix off its diagonal, and how far its numbers stray from it.
fn spread(m: &Matrix, count: impl Fn(usize, usize) -> bool) -> Option<(f32, f32)> {
    let pairs = || (0..m.n).flat_map(|i| (0..i).map(move |j| (i, j))).filter(|&(i, j)| count(i, j)).map(|(i, j)| f64::from(m.at(i, j)));
    let n = pairs().count() as f64;
    let mean = pairs().sum::<f64>() / n;
    let step = (pairs().map(|x| (x - mean).powi(2)).sum::<f64>() / n).sqrt();
    (n > 0.0 && step > 1e-5).then_some((mean as f32, step as f32))
}

/// The `k` strongest directions of a matrix of products, strongest first, with their sizes
/// (orthogonal iteration: plain arithmetic, and near enough for turning them down).
fn strongest(g: &Matrix, k: usize) -> Vec<(f32, Vec<f32>)> {
    let through = |v: &[f32]| -> Vec<f32> { g.v.chunks_exact(g.n).map(|row| dot(row, v)).collect() };
    let mut luck = Luck(0xA076_1D64_78BD_642F);
    let mut order: Vec<usize> = (0..g.n).collect();
    let mut q: Vec<Vec<f32>> = (0..k)
        .map(|_| {
            luck.shuffle(&mut order);
            order.iter().map(|&o| o as f32 + 0.5 - g.n as f32 / 2.0).collect()
        })
        .collect();
    for turn in 0..=40 {
        for a in 0..k {
            let (before, now) = q.split_at_mut(a);
            // Twice: once is not exact enough for the weak directions.
            for _ in 0..2 {
                for b in before.iter() {
                    let along = dot(b, &now[0]);
                    now[0].iter_mut().zip(b).for_each(|(x, y)| *x -= along * y);
                }
                unit(&mut now[0]);
            }
        }
        if turn < 40 {
            q = q.iter().map(|v| through(v)).collect();
        }
    }
    let mut out: Vec<(f32, Vec<f32>)> = q.into_iter().map(|v| (dot(&v, &through(&v)), v)).collect();
    out.sort_by(|a, b| b.0.total_cmp(&a.0));
    out
}

pub struct Reading {
    /// Meaning and names.
    base: Matrix,
    /// The topic map.
    topic: Matrix,
    profiles: Vec<Vec<f32>>,
    keywords: Keywords,
    mind: Option<Mind>,
    /// The notes that hold each telling name, in the names' alphabetical order.
    named: Vec<Vec<usize>>,
}

/// Reads all the notes together. `doc` and `reading` are the two raw vectors of each note;
/// `topics` the vectors of `topic_inputs()`; `states` the generative model's (`NoteReader`).
pub fn read(texts: &[&str], doc: &[Vec<f32>], reading: &[Vec<f32>], states: &[Option<&[f32]>], topics: &[Vec<f32>]) -> Reading {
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
    let mut named: BTreeMap<&str, Vec<usize>> = BTreeMap::new();
    for (i, names) in held.iter().enumerate() {
        names.iter().for_each(|w| named.entry(w).or_default().push(i));
    }
    Reading { base, topic, profiles, keywords: Keywords::read(texts), mind: Mind::of(states), named: named.into_values().collect() }
}

/// Average-linkage joining: the two most alike groups become one until none reach `stop`.
fn join(alike: impl Fn(usize, usize) -> f32, n: usize, stop: f32) -> Vec<Vec<usize>> {
    let mut groups: Vec<Vec<usize>> = (0..n).map(|i| vec![i]).collect();
    let mut s = Matrix::build(n, alike);
    let mut live: Vec<usize> = (0..n).collect();
    let best_of = |s: &Matrix, live: &[usize], a: usize| {
        live.iter().copied().filter(|&b| b != a).max_by(|&b, &c| s.at(a, b).total_cmp(&s.at(a, c)))
    };
    let mut best: Vec<Option<usize>> = (0..n).map(|a| best_of(&s, &live, a)).collect();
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
            let joined = (na * s.at(a, c) + nb * s.at(b, c)) / (na + nb);
            s.set(a, c, joined);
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

/// Every clue about how alike two of these notes are, on one scale: 0 is usual, 1 is a spread more.
fn on_one_scale(m: &Matrix) -> Option<Matrix> {
    let (usual, varies) = spread(m, |i, j| i != j)?;
    Some(Matrix::build(m.n, |i, j| (m.at(i, j) - usual) / varies))
}

/// The smaller groups inside one box, largest first; none when it is about one thing. The box's
/// own subject is taken out of every clue: the small model's readings, the generative model's
/// states when it was told the box (`reader_inputs_inside`), and shared words. A pair of notes
/// has to be more alike than a larger group.
pub fn inside(texts: &[&str], readings: &[Vec<f32>], states: &[Vec<Option<Vec<f32>>>]) -> Vec<Vec<usize>> {
    let n = texts.len();
    let keywords = Keywords::read(texts);
    let words = Matrix::build(n, |i, j| {
        keywords.of[i].iter().filter(|k| keywords.of[j].contains(k)).map(|&k| keywords.rare[k]).sum::<f32>().min(1.0)
    });
    let near = |v: &[Vec<f32>]| Matrix::build(n, |i, j| dot(&v[i], &v[j]));
    let mut clues = vec![on_one_scale(&words), on_one_scale(&near(&centred(readings)))];
    for states in states {
        // One note the model refused: the others lose this clue rather than be compared with nothing.
        clues.push(states.iter().cloned().collect::<Option<Vec<_>>>().and_then(|v| on_one_scale(&near(&centred(&v)))));
    }
    let clues: Vec<Matrix> = clues.into_iter().flatten().collect();
    if clues.is_empty() {
        return Vec::new();
    }
    let alike = Matrix::build(n, |i, j| clues.iter().map(|m| m.at(i, j)).sum::<f32>() / clues.len() as f32);
    let mut found = join(|i, j| alike.at(i, j), n, INSIDE_ALIKE);
    found.retain(|g| g.len() >= 3 || g.len() == 2 && alike.at(g[0], g[1]) >= INSIDE_PAIR);
    if found.len() < 2 || (found.iter().map(Vec::len).sum::<usize>() as f32) < INSIDE_LEAST * n as f32 {
        return Vec::new();
    }
    found.iter_mut().for_each(|g| g.sort_unstable());
    found.sort_by_key(|g| (std::cmp::Reverse(g.len()), g[0]));
    found
}

/// The groups of at least `least`, and with them the leftovers that suit one.
fn groups(alike: impl Fn(usize, usize) -> f32, n: usize, stop: f32, least: usize) -> Vec<Vec<usize>> {
    let (mut out, small): (Vec<_>, Vec<_>) = join(&alike, n, stop).into_iter().partition(|g| g.len() >= least);
    // A note that only had a partner or two may still suit one of the groups. The next Sync
    // would put it there, so it goes there now.
    let mut left: Vec<usize> = small.into_iter().flatten().collect();
    // Each leftover's sum over each group, kept up to date as notes go in.
    let mut sums: Vec<Vec<f32>> =
        left.iter().map(|&i| out.iter().map(|g| g.iter().map(|&j| alike(i, j)).sum()).collect()).collect();
    loop {
        let best = (0..left.len())
            .flat_map(|k| (0..out.len()).map(move |g| (k, g)))
            .map(|(k, g)| (k, g, sums[k][g] / out[g].len() as f32))
            .max_by(|a, b| a.2.total_cmp(&b.2));
        let Some((k, g, _)) = best.filter(|b| b.2 >= stop) else { break };
        let i = left.swap_remove(k);
        sums.swap_remove(k);
        out[g].push(i);
        for (&j, row) in left.iter().zip(&mut sums) {
            row[g] += alike(i, j);
        }
    }
    out
}

/// Repeatable luck (xorshift).
struct Luck(u64);

impl Luck {
    fn shuffle(&mut self, v: &mut [usize]) {
        for i in (1..v.len()).rev() {
            self.0 ^= self.0 << 13;
            self.0 ^= self.0 >> 7;
            self.0 ^= self.0 << 17;
            v.swap(i, (self.0 % (i as u64 + 1)) as usize);
        }
    }
}

/// Every note tied to the `ties` notes most like it; a tie counts both ways.
fn web(alike: &Matrix, ties: usize) -> Vec<BTreeMap<usize, f32>> {
    let mut out = vec![BTreeMap::new(); alike.n];
    for i in 0..alike.n {
        let mut near: Vec<usize> = (0..alike.n).filter(|&j| j != i).collect();
        near.sort_by(|&a, &b| alike.at(i, b).total_cmp(&alike.at(i, a)));
        for &j in near.iter().take(ties) {
            let w = alike.at(i, j).max(0.01);
            out[i].insert(j, w);
            out[j].insert(i, w);
        }
    }
    out
}

/// Louvain's method: a note joins the neighbours it has more ties to than luck would give, then
/// the groups do the same, until nothing gains. A larger `grain` makes smaller groups.
fn cut_web(mut web: Vec<BTreeMap<usize, f32>>, grain: f32, luck: &mut Luck) -> Vec<Vec<usize>> {
    let mut holds: Vec<Vec<usize>> = (0..web.len()).map(|i| vec![i]).collect();
    loop {
        let n = web.len();
        let ties: Vec<f32> = web.iter().map(|w| w.values().sum()).collect();
        let all: f32 = ties.iter().sum();
        let (mut of, mut total) = ((0..n).collect::<Vec<usize>>(), ties.clone());
        let mut order: Vec<usize> = (0..n).collect();
        let mut moved = false;
        for _ in 0..20 {
            let mut again = false;
            luck.shuffle(&mut order);
            for &i in &order {
                total[of[i]] -= ties[i];
                let mut to: BTreeMap<usize, f32> = BTreeMap::from([(of[i], 0.0)]);
                for (&j, w) in web[i].iter().filter(|(j, _)| **j != i) {
                    *to.entry(of[j]).or_default() += w;
                }
                let gain = |g: usize| to[&g] - grain * ties[i] * total[g] / all;
                let best = to.keys().copied().max_by(|&a, &b| gain(a).total_cmp(&gain(b))).unwrap_or(of[i]);
                if gain(best) > gain(of[i]) + 1e-6 {
                    of[i] = best;
                    again = true;
                    moved = true;
                }
                total[of[i]] += ties[i];
            }
            if !again {
                break;
            }
        }
        if !moved || all <= 0.0 {
            return holds;
        }
        let number = renumbered(&of);
        let (mut next, mut kept) = (vec![BTreeMap::new(); number.len()], vec![Vec::new(); number.len()]);
        for i in 0..n {
            let g = number[&of[i]];
            kept[g].append(&mut holds[i]);
            for (&j, w) in &web[i] {
                *next[g].entry(number[&of[j]]).or_insert(0.0) += w;
            }
        }
        (web, holds) = (next, kept);
    }
}

/// The other way of grouping (a constant Potts model): two notes in one group are worth how far
/// their likeness is above `bar`, and notes, then groups, move to where they are worth most.
/// It asks nothing about the rest of the Vault. Louvain's method does, and takes a subject that is
/// half of all the notes apart.
fn stand_together(alike: &Matrix, bar: f32, luck: &mut Luck) -> Vec<Vec<usize>> {
    let mut holds: Vec<Vec<usize>> = (0..alike.n).map(|i| vec![i]).collect();
    let mut worth = Matrix::build(alike.n, |i, j| if i == j { 0.0 } else { alike.at(i, j) - bar });
    loop {
        let n = worth.n;
        let mut of: Vec<usize> = (0..n).collect();
        let mut size = vec![1usize; n];
        let mut order: Vec<usize> = (0..n).collect();
        let mut moved = false;
        for _ in 0..20 {
            let mut again = false;
            luck.shuffle(&mut order);
            for &i in &order {
                let mut to = vec![0.0f32; n];
                for (j, w) in worth.v[i * n..(i + 1) * n].iter().enumerate().filter(|(j, _)| *j != i) {
                    to[of[j]] += w;
                }
                let own = to[of[i]];
                let best = (0..n).max_by(|&a, &b| to[a].total_cmp(&to[b])).filter(|&g| to[g] > own.max(0.0) + 1e-6);
                // Worth less than nothing here, and nothing anywhere else: a group of its own.
                let alone = || (own < -1e-6).then(|| size.iter().position(|&c| c == 0)).flatten();
                if let Some(g) = best.or_else(alone) {
                    size[of[i]] -= 1;
                    size[g] += 1;
                    of[i] = g;
                    again = true;
                    moved = true;
                }
            }
            if !again {
                break;
            }
        }
        if !moved {
            return holds;
        }
        let number = renumbered(&of);
        let (mut next, mut kept) = (Matrix { n: number.len(), v: vec![0.0; number.len().pow(2)] }, vec![Vec::new(); number.len()]);
        for i in 0..n {
            let g = number[&of[i]];
            kept[g].append(&mut holds[i]);
            for j in (0..n).filter(|&j| of[j] != of[i]) {
                next.v[g * number.len() + number[&of[j]]] += worth.at(i, j);
            }
        }
        (worth, holds) = (next, kept);
    }
}

fn renumbered(of: &[usize]) -> BTreeMap<usize, usize> {
    of.iter().copied().collect::<std::collections::BTreeSet<_>>().into_iter().enumerate().map(|(k, g)| (g, k)).collect()
}

/// How often each pair of notes lands in one group, over many runs of both ways of grouping.
fn crowds(alike: &Matrix, least: usize) -> Matrix {
    let n = alike.n;
    let grain = (n as f32 / 20.0).clamp(1.5, 4.0);
    let ties = (n / 5).clamp(2, TIES);
    let webs: Vec<_> = (0..3).map(|more| web(alike, ties + more)).collect();
    let runs: Vec<(f32, Vec<Vec<usize>>)> = std::thread::scope(|s| {
        let turns: Vec<_> = (0..3)
            .map(|turn| {
                let webs = &webs;
                s.spawn(move || {
                    let mut out = Vec::new();
                    for (k, bar) in STANDS.into_iter().enumerate() {
                        let mut luck = Luck(0x9E37_79B9_7F4A_7C15 ^ (turn * 3 + k + 1) as u64);
                        out.push((1.0 - STAND_VOTES, cut_web(webs[k].clone(), grain, &mut luck)));
                        out.push((STAND_VOTES, stand_together(alike, bar, &mut luck)));
                    }
                    out
                })
            })
            .collect();
        turns.into_iter().flat_map(|t| t.join().expect("pure arithmetic")).collect()
    });
    let mut m = Matrix { n, v: vec![0.0; n * n] };
    let turns = (runs.len() / 2) as f32;
    for (votes, found) in &runs {
        for g in found.iter().filter(|g| g.len() >= least) {
            for &i in g {
                for &j in g {
                    m.v[i * n + j] += votes / turns;
                }
            }
        }
    }
    m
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

/// Two notes in different boxes that have something to do with each other.
#[derive(Clone, Debug, PartialEq)]
pub struct Line {
    pub from: usize,
    pub to: usize,
    /// `from` was in `to`'s box until now.
    pub left: bool,
    /// How far above the usual likeness of two notes, in spreads.
    clear: f32,
    /// A telling word they share.
    pub word: Option<String>,
}

impl Line {
    /// From 0 to 1, to order suggestions by.
    pub fn likeness(&self) -> f32 {
        (self.clear / 5.0).clamp(0.0, 1.0)
    }

    /// As `relationships.strength` stores it.
    pub fn strength(&self) -> &'static str {
        match self.clear {
            c if c >= LINE_STRONG => "strong",
            c if c >= LINE_MEDIUM => "medium",
            _ => "weak",
        }
    }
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
/// whatever it is like. A group takes over the box that holds the user's own notes in it, or the
/// one it still is for the most part; any other gets a new number from `fresh` up. A note in no
/// group stays in its box if there still is one.
fn draft(agreed: &Matrix, home: &[Option<usize>], held: &[bool], fresh: usize, least: usize) -> Sorted {
    let n = home.len();
    let mut found = groups(|i, j| agreed.at(i, j), n, AGREE, least);
    found.sort_by_key(|g| (std::cmp::Reverse(g.len()), g.iter().min().copied()));
    let boxes = members(home);
    let mut claims: Vec<(usize, usize, usize, usize)> = Vec::new();
    for (g, notes) in found.iter().enumerate() {
        let mut from: BTreeMap<usize, (usize, usize)> = BTreeMap::new();
        for &i in notes {
            if let Some(b) = home[i] {
                let c = from.entry(b).or_default();
                c.0 += usize::from(held[i]);
                c.1 += 1;
            }
        }
        claims.extend(from.into_iter().filter(|(b, (own, all))| *own > 0 || *all as f32 >= SAME_BOX * boxes[b].len() as f32).map(|(b, (own, all))| (own, all, b, g)));
    }
    claims.sort_by_key(|&(own, all, b, g)| (std::cmp::Reverse((own, all)), b, g));
    let mut owner: Vec<Option<usize>> = vec![None; found.len()];
    let mut used: HashSet<usize> = HashSet::new();
    for (_, _, b, g) in claims {
        if owner[g].is_none() && used.insert(b) {
            owner[g] = Some(b);
        }
    }
    used.extend((0..n).filter(|&i| held[i]).filter_map(|i| home[i]));
    let mut next = home.iter().flatten().copied().max().map_or(fresh, |m| fresh.max(m + 1));
    let mut out: Sorted = home.iter().map(|b| b.filter(|b| used.contains(b))).collect();
    for (notes, owner) in found.into_iter().zip(owner) {
        let g = owner.unwrap_or_else(|| {
            next += 1;
            next - 1
        });
        notes.into_iter().filter(|&i| !held[i]).for_each(|i| out[i] = Some(g));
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

/// How well note `i` suits its own group, and the next best one.
fn lean(judge: &Judge, groups: &BTreeMap<usize, Group>, i: usize, own: usize) -> (f32, f32) {
    let next = groups.iter().filter(|(g, _)| **g != own).filter_map(|(_, group)| judge.suits(i, group)).fold(-1.0, f32::max);
    // On its own in the box: nothing says it is out of place.
    (judge.suits(i, &groups[&own]).unwrap_or(1.0), next)
}

/// Lets go of every note that does not lean clearly enough to the group it was put in.
fn check(judge: &Judge, mut of: Sorted, held: &[bool], least: usize, bars: Bars) -> Sorted {
    for _ in 0..CHECK_ROUNDS {
        let groups = judge.groups(&of);
        let out: Vec<usize> = (0..of.len())
            .filter(|&i| !held[i])
            .filter(|&i| {
                of[i].is_some_and(|g| {
                    let (own, next) = lean(judge, &groups, i, g);
                    own < bars.fit || own - next < bars.lead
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
fn place_loose(judge: &Judge, of: Sorted, held: &[bool], bars: Bars) -> Sorted {
    let groups = judge.groups(&of);
    (0..of.len())
        .map(|i| {
            if of[i].is_some() || held[i] {
                return of[i];
            }
            let mut near: Vec<(f32, usize)> =
                groups.iter().filter_map(|(&g, group)| Some((judge.suits(i, group)?, g))).collect();
            near.sort_by(|a, b| b.0.total_cmp(&a.0));
            let &(best, g) = near.first()?;
            let next = near.get(1).map_or(-1.0, |x| x.0);
            (best >= bars.fit && best - next >= bars.lead).then_some(g)
        })
        .collect()
}

/// Leaves loose every note that would go somewhere new without plainly belonging there. A group
/// that is not a box yet becomes one with the notes that are sure, if they are enough.
fn only_sure(judge: &Judge, mut of: Sorted, home: &[Option<usize>], held: &[bool], least: usize) -> Sorted {
    let groups = judge.groups(&of);
    let unsure: Vec<usize> = (0..of.len())
        .filter(|&i| !held[i] && of[i] != home[i])
        .filter(|&i| {
            of[i].is_some_and(|g| {
                let (own, next) = lean(judge, &groups, i, g);
                own - next < SURE_LEAD
            })
        })
        .collect();
    unsure.into_iter().for_each(|i| of[i] = None);
    drop_small(&mut of, held, least);
    of
}

/// Temporary groups, checks, auditor, over again until nothing moves.
fn settle(agreed: &Matrix, judge: &Judge, home: &[Option<usize>], held: &[bool], least: usize, bars: Bars) -> Vec<Place> {
    let fresh = home.iter().flatten().max().map_or(0, |m| m + 1);
    let mut now = home.to_vec();
    for _ in 0..SETTLE_ROUNDS {
        let temporary = draft(agreed, &now, held, fresh, least);
        let mut sure = check(judge, temporary.clone(), held, least, bars);
        let nearly = check(judge, temporary, held, least, bars.at_home());
        for i in 0..now.len() {
            if sure[i].is_none() && nearly[i].is_some() && nearly[i] == now[i] {
                sure[i] = nearly[i];
            }
        }
        drop_small(&mut sure, held, least);
        let next = place_loose(judge, sure, held, bars);
        let done = next == now;
        now = next;
        if done {
            break;
        }
    }
    only_sure(judge, now, home, held, least)
        .into_iter()
        .map(|g| match g {
            None => Place::Loose,
            Some(g) if g < fresh => Place::Box(g),
            Some(g) => Place::New(g),
        })
        .collect()
}

impl Reading {
    /// How alike every two notes are, by all the clues.
    fn alike(&self) -> Matrix {
        self.likeness(few(self.base.n))
    }

    /// The same with `lift` added to every pair.
    fn likeness(&self, lift: f32) -> Matrix {
        let mut m = Matrix::build(self.base.n, |i, j| self.base.at(i, j) + TOPIC_WEIGHT * self.topic.at(i, j) + lift);
        if let Some(mind) = &self.mind {
            mind.mix_into(&mut m);
        }
        m
    }

    /// Where every note belongs. `home` is the number of the box each is in now; a `held` note
    /// is the user's (or its project's) and stays there, or stays loose.
    pub fn sort(&self, home: &[Option<usize>], held: &[bool], least: usize) -> Vec<Place> {
        let alike = self.alike();
        let judge = Judge { alike: &alike, keywords: &self.keywords };
        settle(&crowds(&alike, least), &judge, home, held, least, Bars::of(self.base.n))
    }

    /// The groups worth proposing, largest first. **This is the one place that picks the group
    /// finder**; anything that returns groups of note numbers, each note in one at most, can stand
    /// here (ADR-0068). `bunches` is only as good as the engine's own votes when it has the
    /// generative model's clue, so without that clue the votes propose.
    pub fn proposals(&self) -> Vec<Vec<usize>> {
        let mut found = if self.mind.is_some() { self.bunches() } else { self.votes() };
        found.retain(|g| g.len() >= PROPOSED_LEAST);
        found.iter_mut().for_each(|g| g.sort_unstable());
        found.sort_by_key(|g| (std::cmp::Reverse(g.len()), g[0]));
        found
    }

    /// The temporary groups a sort starts from, before any check.
    fn votes(&self) -> Vec<Vec<usize>> {
        let agreed = crowds(&self.alike(), PROPOSED_LEAST);
        groups(|i, j| agreed.at(i, j), agreed.n, AGREE, PROPOSED_LEAST)
    }

    /// Average-linkage groups over all the clues, where a name has to **earn** more weight than
    /// `read` gave it: it ties the notes that hold it only as far as those notes are already more
    /// alike than notes usually are. A friend's name in five notes about five things says nothing;
    /// in five notes about one trip it holds the trip together.
    fn bunches(&self) -> Vec<Vec<usize>> {
        let mut m = self.likeness(0.0);
        let n = m.n;
        let before = Matrix::build(n, |i, j| if i == j { 0.0 } else { m.at(i, j) });
        let usual = spread(&before, |_, _| true).map_or(0.0, |s| s.0);
        let mut earned: HashMap<(usize, usize), f32> = HashMap::new();
        for notes in &self.named {
            let size = notes.len() as f32;
            let alike = notes.iter().filter_map(|&i| before.mean_to(i, notes)).sum::<f32>() / size;
            // Two notes prove little (a third of the weight), ten nearly all there is to prove.
            let weight = (alike - usual) * (size - 1.0) / (size + 1.0);
            if weight > 0.0 {
                for (k, &i) in notes.iter().enumerate() {
                    notes[..k].iter().for_each(|&j| *earned.entry((i, j)).or_default() += weight);
                }
            }
        }
        for ((i, j), weight) in earned {
            m.set(i, j, m.at(i, j) + weight.min(NAMES_EARN_MOST));
        }
        join(|i, j| m.at(i, j), n, BUNCH_ALIKE)
    }

    /// How well each note of each group suits the rest of that group, as the checks of a sort judge it.
    pub fn fits(&self, groups: &[Vec<usize>]) -> Vec<Vec<f32>> {
        let alike = self.alike();
        let judge = Judge { alike: &alike, keywords: &self.keywords };
        let of = |notes: &Vec<usize>| {
            let group = self.keywords.group(notes.clone());
            notes.iter().map(|&i| judge.suits(i, &group).unwrap_or(1.0)).collect()
        };
        groups.iter().map(of).collect()
    }

    /// For each of these groups, how alike its notes are, and the box it plainly suits: the one its
    /// notes suit best on average, by the same bars and the same lead a sort needs to file a note
    /// without asking. `now` is the box of every note.
    pub fn weigh(&self, groups: &[Vec<usize>], now: &[Option<usize>]) -> Vec<(f32, Option<usize>)> {
        let alike = self.alike();
        let judge = Judge { alike: &alike, keywords: &self.keywords };
        let (boxes, bars) = (judge.groups(now), Bars::of(self.base.n));
        let mean = |of: &mut dyn Iterator<Item = Option<f32>>| {
            let (sum, n) = of.flatten().fold((0.0f32, 0usize), |(sum, n), x| (sum + x, n + 1));
            (n > 0).then(|| sum / n as f32)
        };
        groups
            .iter()
            .map(|notes| {
                let clear = mean(&mut notes.iter().map(|&i| alike.mean_to(i, notes))).unwrap_or(0.0);
                let mut near: Vec<(f32, usize)> =
                    boxes.iter().filter_map(|(&b, held)| Some((mean(&mut notes.iter().map(|&i| judge.suits(i, held)))?, b))).collect();
                near.sort_by(|a, b| b.0.total_cmp(&a.0).then(a.1.cmp(&b.1)));
                let next = near.get(1).map_or(-1.0, |x| x.0);
                let sure = near.first().filter(|best| best.0 >= bars.fit && best.0 - next >= SURE_LEAD);
                (clear, sure.map(|best| best.1))
            })
            .collect()
    }

    /// The boxes each note without one could go into, best first: only those nearly as good as the
    /// best, so a clear case shows one or two and a hard one up to `CHOICES`. `now` is the box of
    /// every note as it stands, so what the user chose a moment ago counts already; `part` is the
    /// box inside it, if the note is in one. A box `barred` for a note is not looked at.
    pub fn choices(&self, now: &[Option<usize>], part: &[Option<usize>], barred: impl Fn(usize, usize) -> bool) -> Vec<Vec<Offer>> {
        let alike = self.alike();
        let judge = Judge { alike: &alike, keywords: &self.keywords };
        let (groups, parts) = (judge.groups(now), judge.groups(part));
        // Every note of a part is in the same box.
        let of = |p: &Group| p.notes.first().and_then(|&n| now[n]);
        let best_first = |i: usize, of: &mut dyn Iterator<Item = (usize, &Group)>| {
            let mut near: Vec<(f32, usize)> = of.filter_map(|(g, group)| Some((judge.offers(i, group)?, g))).collect();
            near.sort_by(|a, b| b.0.total_cmp(&a.0).then(a.1.cmp(&b.1)));
            near
        };
        (0..now.len())
            .map(|i| {
                if now[i].is_some() {
                    return Vec::new();
                }
                let near = best_first(i, &mut groups.iter().filter(|(&g, _)| !barred(i, g)).map(|(&g, group)| (g, group)));
                let best = near.first().map_or(0.0, |n| n.0);
                near.into_iter()
                    .take(CHOICES)
                    .take_while(|n| best - n.0 <= CHOICE_NEAR)
                    .map(|(suits, g)| {
                        let mut inside = parts.iter().filter(|(_, p)| of(p) == Some(g)).map(|(&p, group)| (p, group));
                        Offer { suits, group: g, parts: best_first(i, &mut inside).into_iter().map(|p| p.1).collect() }
                    })
                    .collect()
            })
            .collect()
    }

    /// The lines worth asking the user about, clearest first: from a note that has just left a box
    /// to the note there most like it, and between notes of different boxes that share a telling
    /// word and are far more alike than two notes usually are. `was` and `now` are each note's box
    /// before and after, by the same numbers.
    pub fn lines(&self, was: &[Option<usize>], now: &[Option<usize>]) -> Vec<Line> {
        let n = self.base.n;
        let alike = self.alike();
        let Some((usual, varies)) = spread(&alike, |i, j| i != j) else { return Vec::new() };
        let clear = |i: usize, j: usize| (alike.at(i, j) - usual) / varies;
        let line = |i: usize, j: usize, left: bool| Line {
            from: i,
            to: j,
            left,
            clear: clear(i, j),
            word: self.keywords.shared(i, j).map(str::to_string),
        };
        let clearest_first = |lines: &mut Vec<Line>| {
            lines.sort_by(|a, b| b.clear.total_cmp(&a.clear).then((a.from, a.to).cmp(&(b.from, b.to))));
        };

        let mut out: Vec<Line> = (0..n)
            .filter(|&i| was[i].is_some() && now[i].is_some() && was[i] != now[i])
            .filter_map(|i| {
                let nearest = (0..n).filter(|&j| j != i && now[j] == was[i]).max_by(|&a, &b| clear(i, a).total_cmp(&clear(i, b)))?;
                Some(line(i, nearest, true))
            })
            .filter(|l| l.word.is_some() || l.clear >= LINE_MEDIUM)
            .collect();
        clearest_first(&mut out);

        let mut near: Vec<Line> = (0..n)
            .flat_map(|i| (0..i).map(move |j| (i, j)))
            .filter(|&(i, j)| now[i] != now[j] && clear(i, j) >= LINE_MEDIUM)
            .map(|(i, j)| line(i, j, false))
            .filter(|l| l.word.is_some())
            .collect();
        clearest_first(&mut near);
        let mut ends = vec![0usize; n];
        out.iter().for_each(|l| {
            ends[l.from] += 1;
            ends[l.to] += 1;
        });
        for l in near {
            if ends[l.from] < LINES_PER_NOTE && ends[l.to] < LINES_PER_NOTE && !out.iter().any(|o| (o.from, o.to) == (l.to, l.from) || (o.from, o.to) == (l.from, l.to)) {
                ends[l.from] += 1;
                ends[l.to] += 1;
                out.push(l);
            }
        }
        out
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

    fn sorted(mut out: Vec<Vec<usize>>) -> Vec<Vec<usize>> {
        out.iter_mut().for_each(|g| g.sort_unstable());
        out.sort();
        out
    }

    #[test]
    fn v0_45_a_chain_of_notes_is_not_one_group() {
        // Each note is close only to the next one along. DBSCAN makes one group of all six.
        let chain = |i: usize, j: usize| if i == j { 1.0 } else if i.abs_diff(j) == 1 { 0.5 } else { -0.2 };
        let got = join(chain, 6, 0.3);
        assert!(got.iter().all(|g| g.len() <= 2), "{got:?}");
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
        assert_eq!(sorted(join(m, 4, 0.3)), vec![vec![0, 1], vec![2, 3]]);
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
        assert_eq!(sorted(groups(m, 5, 0.3, 3)), vec![vec![0, 1, 2, 3]]);
    }

    const STRICT: Bars = Bars { fit: 0.45, lead: 0.11 };

    /// Notes of one letter always land together, notes of two letters half the time.
    fn by_letter(s: &str) -> Matrix {
        let c: Vec<char> = s.chars().collect();
        Matrix::build(c.len(), |i, j| if c[i] == c[j] { 1.0 } else if c[i] == '?' || c[j] == '?' { 0.5 } else { 0.0 })
    }

    /// A judge that sees no words.
    fn by_likeness(m: &Matrix) -> Judge<'_> {
        static NONE: Keywords = Keywords { of: Vec::new(), rare: Vec::new(), count: Vec::new(), word: Vec::new() };
        Judge { alike: m, keywords: &NONE }
    }

    /// Sorts notes that are exactly as alike as they agree.
    fn sort(m: &Matrix, home: &[Option<usize>], held: &[bool]) -> Vec<Place> {
        settle(m, &by_likeness(m), home, held, 3, STRICT)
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
        let got = check(&by_likeness(&m), put.clone(), &[false; 7], 3, STRICT);
        assert_eq!(got, [Some(0), Some(0), Some(0), None, Some(1), Some(1), Some(1)]);
        // In its own box already, it may stay; held, it always does.
        assert_eq!(check(&by_likeness(&m), put.clone(), &[false; 7], 3, STRICT.at_home()), put);
        let mut held = [false; 7];
        held[3] = true;
        assert_eq!(check(&by_likeness(&m), put.clone(), &held, 3, STRICT), put);
    }

    #[test]
    fn v0_46_a_group_the_checks_leave_too_small_is_no_group() {
        let m = by_letter("aab");
        assert_eq!(check(&by_likeness(&m), vec![Some(0); 3], &[false; 3], 3, STRICT), [None; 3]);
        assert_eq!(check(&by_likeness(&m), vec![Some(0); 3], &[true, false, false], 3, STRICT), [Some(0), Some(0), None]);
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
        assert_eq!(place_loose(&by_likeness(&near(0.1)), put.clone(), &[false; 7], STRICT)[6], Some(0));
        assert_eq!(place_loose(&by_likeness(&near(0.6)), put.clone(), &[false; 7], STRICT)[6], None, "torn between two");
        let mut held = [false; 7];
        held[6] = true;
        assert_eq!(place_loose(&by_likeness(&near(0.1)), put, &held, STRICT)[6], None, "the user pinned it loose");
    }

    #[test]
    fn v0_48_only_a_sure_note_goes_somewhere_new() {
        // 6 is like the first three by 0.7, and like the others by `third`.
        let near = |third: f32| {
            Matrix::build(7, move |i, j| match (i.max(j), i.min(j)) {
                (a, b) if a == b => 1.0,
                (6, b) if b < 3 => 0.7,
                (6, _) => third,
                (a, b) if (a < 3) == (b < 3) => 0.9,
                _ => 0.0,
            })
        };
        let put = vec![Some(0), Some(0), Some(0), Some(1), Some(1), Some(1), Some(0)];
        let mut home = put.clone();
        home[6] = None;
        let go = |third: f32, home: &[Option<usize>], held: &[bool; 7]| only_sure(&by_likeness(&near(third)), put.clone(), home, held, 3)[6];
        assert_eq!(go(0.7 - SURE_LEAD - 0.01, &home, &[false; 7]), Some(0));
        assert_eq!(go(0.7 - SURE_LEAD + 0.01, &home, &[false; 7]), None);
        assert_eq!(go(0.7 - SURE_LEAD + 0.01, &put, &[false; 7]), Some(0), "in that box already");
        let mut held = [false; 7];
        held[6] = true;
        assert_eq!(go(0.7 - SURE_LEAD + 0.01, &home, &held), Some(0), "the user put it there");
        // A group nobody has a box for yet needs enough notes that are sure.
        let torn = Matrix::build(6, |i, j| if i == j { 1.0 } else if (i < 3) == (j < 3) { 0.6 } else if i.max(j) == 5 { 0.5 } else { 0.0 });
        let all = [Some(0), Some(0), Some(0), Some(1), Some(1), Some(1)];
        assert_eq!(only_sure(&by_likeness(&torn), all.to_vec(), &[None; 6], &[false; 6], 3), [Some(0), Some(0), Some(0), None, None, None]);
    }

    #[test]
    fn v0_48_a_box_is_offered_for_the_notes_in_it_that_are_most_like_this_one() {
        // Box 0 holds two subjects, and the loose note 8 is about the second. Box 1 is a little like all of it.
        let m = Matrix::build(9, |i, j| match (i.max(j), i.min(j)) {
            (a, b) if a == b => 1.0,
            (8, b) if b < 3 => -0.5,
            (8, b) if b < 6 => 0.8,
            (8, _) => 0.25,
            _ => 0.0,
        });
        let judge = by_likeness(&m);
        let (two, one) = (judge.keywords.group((0..6).collect()), judge.keywords.group(vec![6, 7]));
        assert!(judge.suits(8, &two) < judge.suits(8, &one));
        assert!(judge.offers(8, &two) > judge.offers(8, &one));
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

    #[test]
    fn v0_47_a_groups_own_words_count_and_everyones_words_do_not() {
        let mut t = vec!["filming a reel at home", "cut the reels at home", "reel cover at home", "another reel idea at home"];
        t.extend(vec!["rent due at home"; 8]);
        let k = Keywords::read(&t);
        let reels = k.group(vec![0, 1, 2]);
        assert!(k.share(3, &reels) > 0.2, "{}", k.share(3, &reels));
        assert_eq!(k.share(4, &reels), 0.0, "'home' is everyone's word");
        // A note is no evidence for itself.
        assert_eq!(k.share(0, &k.group(vec![0])), 0.0);
        assert_eq!(k.share(4, &k.group(vec![0, 4])), k.share(4, &k.group(vec![0])));
    }

    #[test]
    fn v0_47_a_new_groups_keywords_call_a_loose_note_in() {
        // Just short of alike enough to the first group. In so few notes a word says only a little.
        let m = Matrix::build(7, |i, j| match (i.max(j), i.min(j)) {
            (a, b) if a == b => 1.0,
            (6, b) if b < 3 => 0.44,
            (6, _) => 0.2,
            (a, b) if (a < 3) == (b < 3) => 0.9,
            _ => 0.0,
        });
        let put = vec![Some(0), Some(0), Some(0), Some(1), Some(1), Some(1), None];
        let said = |last: &'static str| {
            Keywords::read(&["reel hook", "reel music", "film the reel", "rent", "rent due", "pay rent", last])
        };
        let place = |k: &Keywords| place_loose(&Judge { alike: &m, keywords: k }, put.clone(), &[false; 7], STRICT)[6];
        assert_eq!(place(&said("dentist")), None);
        assert_eq!(place(&said("reels cover")), Some(0));
    }

    #[test]
    fn v0_47_words_are_cut_to_what_they_share() {
        assert_eq!(["reels", "reel", "baking", "baked", "bus", "ing"].map(stem), ["reel", "reel", "bak", "bak", "bus", "ing"]);
        assert_eq!(content_words("The 3 Reels, I think: reel-ideas!"), ["reels", "reel", "ideas"]);
    }

    #[test]
    fn v0_47_lines_join_notes_of_different_boxes_that_share_a_telling_word() {
        // Two subjects of six notes, and one note of the first that speaks of the second's harbour.
        let texts: Vec<String> = (0..12).map(|i| if i == 0 || i == 6 { format!("plain{i} the harbour at") } else { format!("plain{i}") }).collect();
        let texts: Vec<&str> = texts.iter().map(String::as_str).collect();
        let near: Vec<Vec<f32>> = (0..12)
            .map(|i| {
                let mut v = vec![0.0; 40];
                v[usize::from(i >= 6)] = 0.2;
                v[2 + i] = 1.0;
                if i == 0 || i == 6 {
                    v[30] = 2.0;
                }
                unit(&mut v);
                v
            })
            .collect();
        let topics: Vec<Vec<f32>> = (0..3).map(|k| near[k * 3].clone()).collect();
        let r = read(&texts, &near, &near, &[None; 12], &topics);
        let now: Vec<Option<usize>> = (0..12).map(|i| Some(usize::from(i >= 6))).collect();
        let lines = r.lines(&now, &now);
        assert_eq!(lines.iter().map(|l| (l.from.min(l.to), l.from.max(l.to), l.left)).collect::<Vec<_>>(), [(0, 6, false)]);
        assert_eq!((lines[0].strength(), lines[0].word.as_deref()), ("medium", Some("harbour")));
        // In one box they need no line.
        assert!(r.lines(&[Some(0); 12], &[Some(0); 12]).is_empty());
        // Moved from the second box to the first: the line leads back to the note there most like it.
        let mut was = now.clone();
        was[0] = Some(1);
        let lines = r.lines(&was, &now);
        assert_eq!((lines.len(), lines[0].from, lines[0].to, lines[0].left), (1, 0, 6, true));
    }

    #[test]
    fn v0_47_a_box_holds_the_groups_its_notes_fall_into_and_none_when_they_are_all_one_thing() {
        // `kind` is each note's matter; every note is also about the box's own subject.
        let look = |kind: &[usize]| {
            let vecs: Vec<Vec<f32>> = kind
                .iter()
                .enumerate()
                .map(|(i, &k)| {
                    let mut v = vec![0.0; 60];
                    v[0] = 5.0;
                    v[10 + i] = 1.0;
                    if k > 0 {
                        v[k] = 1.5;
                    }
                    unit(&mut v);
                    v
                })
                .collect();
            let texts = vec!["same words"; kind.len()];
            let states: Vec<Option<Vec<f32>>> = vecs.iter().cloned().map(Some).collect();
            let mut refused = states.clone();
            refused[0] = None;
            inside(&texts, &vecs, &[states, refused])
        };
        assert_eq!(look(&[1, 2, 1, 2, 1, 2, 1, 0]), [vec![0, 2, 4, 6], vec![1, 3, 5]]);
        assert!(look(&[0; 8]).is_empty(), "one thing, only from different sides");
        assert!(look(&[1, 1, 1, 0, 0, 0, 0, 0]).is_empty(), "one smaller group is no split");
    }

    /// Twenty noisy notes of four subjects. "Maya" is in four of one subject, "Rohan" in four of
    /// three subjects.
    fn noisy(mind: bool) -> Reading {
        let mut luck = 2u64;
        let mut vec = |subject: usize, noise: f32| {
            let mut v = vec![0.0f32; 24];
            v[subject] = 1.0;
            for x in &mut v {
                luck ^= luck << 13;
                luck ^= luck >> 7;
                luck ^= luck << 17;
                *x += noise * ((luck % 2001) as f32 / 1000.0 - 1.0);
            }
            unit(&mut v);
            v
        };
        let vecs: Vec<Vec<f32>> = (0..20).map(|i| vec(i % 4, 0.6)).collect();
        let topics: Vec<Vec<f32>> = (0..10).map(|k| vec(k, 0.3)).collect();
        let texts: Vec<&str> = (0..20)
            .map(|i| match i {
                0 | 4 | 8 | 12 => "a day with Maya",
                1 | 2 | 3 | 7 => "a call with Rohan",
                _ => "a day",
            })
            .collect();
        let states: Vec<Option<&[f32]>> = vecs.iter().map(|v| mind.then_some(&v[..20])).collect();
        read(&texts, &vecs, &vecs, &states, &topics)
    }

    #[test]
    fn v0_49_the_second_group_finder_gives_the_groups_of_the_one_that_was_measured() {
        // Written down from the measured code: the engine's votes, and method 11 with the generative
        // model's clue. The two disagree about four of these notes.
        let without = [vec![2, 3, 6, 10, 14, 18], vec![1, 5, 12, 13, 17], vec![0, 4, 8], vec![7, 9, 16], vec![11, 15, 19]];
        let with = [vec![2, 3, 6, 10, 14, 18], vec![1, 5, 13, 17], vec![7, 9, 16, 19], vec![0, 4, 8], vec![11, 12, 15]];
        assert_eq!(noisy(false).proposals(), without);
        assert_eq!(noisy(true).proposals(), with);
    }

    #[test]
    fn v0_49_a_name_earns_its_weight_only_among_notes_that_are_alike_already() {
        // Nine subjects of three notes, the first three only just alike, and three loners less alike
        // than two notes usually are.
        let one = |k: usize| {
            let mut v = vec![0.0f32; 80];
            v[k] = 1.0;
            v
        };
        let vecs: Vec<Vec<f32>> = (0..30)
            .map(|i| {
                let mut v = one(if i < 27 { i / 3 } else { 40 + i });
                v[40 + i] = if i < 3 { 5.0 } else { v[40 + i].max(0.3) };
                (27..30).filter(|&k| i >= 27 && k != i).for_each(|k| v[40 + k] = -0.3);
                unit(&mut v);
                v
            })
            .collect();
        let topics: Vec<Vec<f32>> = (1..9).chain(40..43).chain(67..70).map(one).collect();
        let look = |named: [usize; 3]| {
            let texts: Vec<&str> = (0..30).map(|i| if named.contains(&i) { "time with Maya" } else { "time" }).collect();
            sorted(read(&texts, &vecs, &vecs, &[None; 30], &topics).bunches().into_iter().filter(|g| g.len() > 1).collect())
        };
        // Held by one note only, so no name at all.
        let plain = look([99; 3]);
        assert_eq!(plain, (1..9).map(|k| vec![3 * k, 3 * k + 1, 3 * k + 2]).collect::<Vec<_>>());
        let mut with_the_first = plain.clone();
        with_the_first.insert(0, vec![0, 1, 2]);
        assert_eq!(look([0, 1, 2]), with_the_first, "they are a little alike, and the name settles it");
        assert_eq!(look([27, 28, 29]), plain, "three notes about three things stay apart");
        assert_eq!(look([3, 9, 28]), plain);
    }

    #[test]
    fn v0_49_a_note_is_judged_against_the_rest_of_its_group() {
        // The last note is of another subject than the other three.
        let read = two_subjects();
        let fits = read.fits(&[vec![0, 1, 2, 5]]);
        let least = (0..4).min_by(|&a, &b| fits[0][a].total_cmp(&fits[0][b]));
        assert_eq!(least, Some(3), "{fits:?}");
        assert_eq!(read.fits(&[vec![0]]), [[1.0]], "alone: nothing says it is out of place");
    }

    fn two_subjects() -> Reading {
        let vecs: Vec<Vec<f32>> = (0..8)
            .map(|i| {
                let mut v = vec![0.0; 20];
                (v[i / 4], v[10 + i]) = (1.0, 0.4);
                unit(&mut v);
                v
            })
            .collect();
        read(&["a note"; 8], &vecs, &vecs, &[None; 8], &[vecs[0].clone(), vecs[4].clone()])
    }
}
