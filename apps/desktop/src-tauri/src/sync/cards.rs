//! Group cards (v0.49, ADR-0068): whole groups of notes the user is asked about at once. A card is
//! either a box a sort made that nobody has looked at, or a group of loose notes that is no box yet.
//!
//! **No card is stored.** Like the choices of one note (`choices`) they are worked out from what is
//! true now. What is stored is which boxes are unchecked, and what the user said no to (`RuledOut`);
//! `answers` writes both.

use super::grouping::Reading;
use super::readings::{self, Readings};
use super::{choices, config, load_objs, load_objs_bare, parts, projects, Obj};
use crate::commands::canvas::ensure_inbox;
use crate::vault::AppState;
use rusqlite::Connection;
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Manager};

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GroupCard {
    /// The box's id, or a name made of the notes: the same card has the same id every time.
    pub id: String,
    /// The unchecked box this is about. `None`: these notes are in no box.
    pub box_id: Option<String>,
    pub name: String,
    /// The box these loose notes plainly suit, if there is one.
    pub suggested_box: Option<String>,
    /// The one that fits the group least first.
    pub notes: Vec<CardNote>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CardNote {
    pub object_id: String,
    pub in_box: bool,
}

/// What the user has said no to: a note in a box, a group as a box.
pub(super) struct RuledOut {
    out: HashMap<String, HashSet<String>>,
    refused: Vec<HashSet<String>>,
}

impl RuledOut {
    pub(super) fn load(conn: &Connection) -> Result<Self, String> {
        let said = |e: rusqlite::Error| e.to_string();
        let pairs = |sql: &str| -> rusqlite::Result<Vec<(String, String)>> {
            conn.prepare(sql)?.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?.collect()
        };
        // An answer about a note holds for the words it was given for.
        let mut out: HashMap<String, HashSet<String>> = HashMap::new();
        let mut hash_now: HashMap<String, Option<String>> = HashMap::new();
        let rows: Vec<(String, String, String)> = conn
            .prepare("SELECT object_id, collection_id, text_hash FROM kept_out")
            .and_then(|mut s| s.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?.collect())
            .map_err(said)?;
        for (note, box_id, hash) in rows {
            if !hash_now.contains_key(&note) {
                hash_now.insert(note.clone(), words_hash(conn, &note)?);
            }
            if hash_now[&note].as_ref() == Some(&hash) {
                out.entry(note).or_default().insert(box_id);
            }
        }
        let mut refused: HashMap<String, HashSet<String>> = HashMap::new();
        for (group, note) in pairs("SELECT group_id, object_id FROM refused_groups").map_err(said)? {
            refused.entry(group).or_default().insert(note);
        }
        Ok(RuledOut { out, refused: refused.into_values().collect() })
    }

    /// Did the user take this note out of this box?
    pub(super) fn bars(&self, note: &str, box_id: &str) -> bool {
        self.out.get(note).is_some_and(|boxes| boxes.contains(box_id))
    }

    /// Do half or more of these notes come from one group the user refused?
    pub(super) fn refused<'a>(&self, notes: impl Iterator<Item = &'a str> + Clone) -> bool {
        let all = notes.clone().count();
        self.refused.iter().any(|group| notes.clone().filter(|n| group.contains(*n)).count() * 2 >= all)
    }
}

/// Says which words of a note an answer is for. `None`: it has none.
pub(super) fn words_hash(conn: &Connection, id: &str) -> Result<Option<String>, String> {
    let text = crate::jobs::embed_input_for(conn, id).map_err(|e| e.to_string())?;
    Ok(text.map(|t| readings::hash(t.trim())))
}

/// Comparing every note with every other is the slow part. The answer stays the same until a note
/// comes, goes or changes, whatever box the notes are in, so the cards and the choices share it.
pub(super) struct Compared {
    stamp: u64,
    pub(super) read: Reading,
    groups: Vec<Vec<usize>>,
}

pub(super) type Kept = Mutex<Option<Arc<Compared>>>;
pub(super) static KEPT: Kept = Mutex::new(None);

fn known(objs: &[Obj], readings: &Readings, kept: &Kept) -> Option<Arc<Compared>> {
    let stamp = readings.stamp(objs);
    kept.lock().unwrap().as_ref().filter(|k| k.stamp == stamp).cloned()
}

/// `None`: there is nothing to compare, or too much.
fn compare(objs: &[Obj], readings: &Readings, kept: &Kept) -> Option<Arc<Compared>> {
    let read = readings.read(objs)?;
    let new = Arc::new(Compared { stamp: readings.stamp(objs), groups: read.proposals(), read });
    *kept.lock().unwrap() = Some(new.clone());
    Some(new)
}

/// The notes with the comparison of them. Their vectors are only there if it had to be made now.
pub(super) fn compared(conn: &Connection, readings: &Readings, kept: &Kept) -> Result<(Vec<Obj>, Option<Arc<Compared>>), String> {
    let inbox = ensure_inbox(conn).map_err(|e| e.to_string())?;
    let objs = load_objs_bare(conn, &inbox)?;
    if let Some(known) = known(&objs, readings, kept) {
        return Ok((objs, Some(known)));
    }
    let objs = load_objs(conn, &inbox)?;
    let compared = compare(&objs, readings, kept);
    Ok((objs, compared))
}

/// The readings of every note, with the slow comparison done and kept, **without holding the
/// database**: in a large Vault it takes long enough to be felt by whatever waits for it.
pub(super) async fn compare_ahead(app: &AppHandle) -> Option<Readings> {
    // The cards and the choices are asked for together: the second waits and finds it done.
    static ONE_AT_A_TIME: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
    let _turn = ONE_AT_A_TIME.lock().await;
    let readings = readings::at_hand(app).await?;
    let objs = {
        let state = app.state::<AppState>();
        let guard = state.db.lock().unwrap();
        let conn = guard.as_ref()?;
        let inbox = ensure_inbox(conn).ok()?;
        if known(&load_objs_bare(conn, &inbox).ok()?, &readings, &KEPT).is_some() {
            return Some(readings);
        }
        load_objs(conn, &inbox).ok()?
    };
    compare(&objs, &readings, &KEPT);
    Some(readings)
}

/// Which box each note is in, whole boxes and the parts inside them, by number.
pub(super) struct Homes {
    pub(super) boxes: Vec<String>,
    pub(super) parts: Vec<String>,
    pub(super) now: Vec<Option<usize>>,
    pub(super) part: Vec<Option<usize>>,
}

impl Homes {
    pub(super) fn of(conn: &Connection, objs: &[Obj]) -> rusqlite::Result<Self> {
        fn number(known: &mut Vec<String>, id: &str) -> usize {
            known.iter().position(|b| b == id).unwrap_or_else(|| {
                known.push(id.to_string());
                known.len() - 1
            })
        }
        let nested = parts::inside(conn)?;
        let (mut boxes, mut inner) = (Vec::new(), Vec::new());
        let (now, part) = objs
            .iter()
            .map(|o| match o.coll.as_deref().map(|c| (c, nested.get(c))) {
                Some((part, Some((whole, _)))) => (Some(number(&mut boxes, whole)), Some(number(&mut inner, part))),
                Some((whole, None)) => (Some(number(&mut boxes, whole)), None),
                None => (None, None),
            })
            .unzip();
        Ok(Homes { boxes, parts: inner, now, part })
    }
}

/// The notes that may be on a card: not the user's own (filed, pinned, left loose), and not where
/// they are because of a tag or a project they name.
fn open_to_question(conn: &Connection, inbox: &str, objs: &[Obj], readings: &Readings) -> Result<Vec<bool>, String> {
    let said = |e: rusqlite::Error| e.to_string();
    let alone = choices::left_loose(conn, readings).map_err(said)?;
    let known = projects::load(conn).map_err(said)?;
    let (named, tags) = (super::boxes_by_tag(conn)?, super::written_tags(conn, inbox)?);
    Ok(objs
        .iter()
        .map(|o| {
            let Some(text) = readings.text_of(&o.id) else { return false };
            let tagged = tags.get(&o.id).is_some_and(|t| t.iter().any(|t| named.contains_key(t)));
            !o.membership_is_users() && !alone.contains(&o.id) && !tagged && projects::named(text, &known).is_none()
        })
        .collect())
}

/// Every card waiting for an answer, largest and clearest first. A note is on one at most.
pub(super) fn waiting(conn: &Connection, objs: &[Obj], homes: &Homes, compared: &Compared, readings: &Readings) -> Result<Vec<GroupCard>, String> {
    let open = open_to_question(conn, &ensure_inbox(conn).map_err(|e| e.to_string())?, objs, readings)?;
    let ruled_out = RuledOut::load(conn)?;
    let id = |i: usize| objs[i].id.as_str();
    let refused = |notes: &[usize]| ruled_out.refused(notes.iter().map(|&i| id(i)));
    let loose = |i: usize| open[i] && homes.now[i].is_none();
    let mut used = vec![false; objs.len()];

    // The boxes nobody has looked at, each with the loose notes that go with most of what is in it.
    let mut boxes: Vec<(usize, Vec<usize>)> = conn
        .prepare("SELECT collection_id FROM unchecked_boxes")
        .and_then(|mut s| s.query_map([], |r| r.get::<_, String>(0))?.collect::<rusqlite::Result<Vec<_>>>())
        .map_err(|e| e.to_string())?
        .iter()
        .filter_map(|b| homes.boxes.iter().position(|known| known == b))
        .map(|b| (b, (0..objs.len()).filter(|&i| open[i] && homes.now[i] == Some(b)).collect::<Vec<_>>()))
        .filter(|(_, notes)| !notes.is_empty())
        .collect();
    boxes.sort_by(|a, b| b.1.len().cmp(&a.1.len()).then_with(|| homes.boxes[a.0].cmp(&homes.boxes[b.0])));
    let mut found: Vec<(Option<usize>, Vec<usize>)> = Vec::new();
    for (b, mut notes) in boxes {
        let held = notes.len();
        if let Some(group) = compared.groups.iter().find(|g| g.iter().filter(|i| notes.contains(i)).count() * 2 > held) {
            notes.extend(group.iter().copied().filter(|&i| loose(i) && !used[i] && !ruled_out.bars(id(i), &homes.boxes[b])));
        }
        // Loose notes must not bring a group back that was refused.
        if refused(&notes) {
            notes.truncate(held);
        }
        notes.iter().for_each(|&i| used[i] = true);
        found.push((Some(b), notes));
    }

    let enough = |notes: &[usize], of: usize| notes.len() >= config::MIN_CLUSTER_SIZE && notes.len() * 2 >= of && !refused(notes);
    for group in &compared.groups {
        let notes: Vec<usize> = group.iter().copied().filter(|&i| loose(i) && !used[i]).collect();
        if enough(&notes, group.len()) {
            found.push((None, notes));
        }
    }

    let groups: Vec<Vec<usize>> = found.iter().map(|f| f.1.clone()).collect();
    let weighed = compared.read.weigh(&groups, &homes.now);
    let mut order: Vec<usize> = (0..found.len()).collect();
    order.sort_by(|&a, &b| {
        let size = groups[b].len().cmp(&groups[a].len());
        size.then(weighed[b].0.total_cmp(&weighed[a].0)).then_with(|| id(groups[a][0]).cmp(id(groups[b][0])))
    });

    let names: HashMap<String, String> = conn
        .prepare("SELECT id, name FROM collections")
        .and_then(|mut s| s.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?.collect())
        .map_err(|e| e.to_string())?;
    let mut asked: Vec<(Option<usize>, Option<usize>, Vec<usize>)> = Vec::new();
    for k in order {
        let (b, mut notes) = std::mem::take(&mut found[k]);
        let mut suggested = None;
        if let (None, Some(suits)) = (b, weighed[k].1) {
            // Not that box again for a note that was taken out of it: such a note is asked about by itself.
            let may: Vec<usize> = notes.iter().copied().filter(|&i| !ruled_out.bars(id(i), &homes.boxes[suits])).collect();
            if enough(&may, 0) {
                (suggested, notes) = (Some(suits), may);
            }
        }
        asked.push((b, suggested, notes));
    }
    // The note that fits its group least comes first: whoever says yes after one look has at least
    // looked at the likeliest mistake.
    let fits = compared.read.fits(&asked.iter().map(|a| a.2.clone()).collect::<Vec<_>>());
    for ((_, _, notes), fits) in asked.iter_mut().zip(fits) {
        let mut by_fit: Vec<(f32, usize)> = fits.into_iter().zip(notes.iter().copied()).collect();
        by_fit.sort_by(|a, b| a.0.total_cmp(&b.0).then_with(|| id(a.1).cmp(id(b.1))));
        *notes = by_fit.into_iter().map(|n| n.1).collect();
    }

    let mut taken: HashSet<String> = names.values().map(|n| n.to_lowercase()).collect();
    let mut out = Vec::new();
    for (b, suggested, notes) in asked {
        let name = match b {
            Some(b) => names.get(&homes.boxes[b]).cloned().unwrap_or_default(),
            None => {
                let heading = compared.read.heading(&notes, &taken).map(str::to_string);
                heading.or_else(|| (1..).map(|n| format!("Group {n}")).find(|n| !taken.contains(&n.to_lowercase()))).unwrap_or_default()
            }
        };
        taken.insert(name.to_lowercase());
        out.push(GroupCard {
            id: b.map_or_else(|| id_of(notes.iter().map(|&i| id(i))), |b| homes.boxes[b].clone()),
            box_id: b.map(|b| homes.boxes[b].clone()),
            name,
            suggested_box: suggested.map(|s| homes.boxes[s].clone()),
            notes: notes.iter().map(|&i| CardNote { object_id: objs[i].id.clone(), in_box: homes.now[i].is_some() }).collect(),
        });
    }
    Ok(out)
}

/// What a card about loose notes is called by: the same notes, the same id.
pub(super) fn id_of<'a>(notes: impl Iterator<Item = &'a str>) -> String {
    let mut ids: Vec<&str> = notes.collect();
    ids.sort_unstable();
    format!("loose-{:x}", Sha256::digest(ids.join("\n").as_bytes()))
}

/// The names of the loose groups shown so far, by card id: a yes that changes no name says `null`, and
/// the card may be one from before the last look.
static SHOWN: Mutex<Option<HashMap<String, String>>> = Mutex::new(None);

pub(super) fn name_shown<'a>(notes: impl Iterator<Item = &'a str>) -> Option<String> {
    SHOWN.lock().unwrap().as_ref()?.get(&id_of(notes)).cloned()
}

fn look(conn: &Connection, readings: &Readings, kept: &Kept) -> Result<Vec<GroupCard>, String> {
    let said = |e: rusqlite::Error| e.to_string();
    let (objs, Some(compared)) = compared(conn, readings, kept)? else { return Ok(Vec::new()) };
    let cards = waiting(conn, &objs, &Homes::of(conn, &objs).map_err(said)?, &compared, readings)?;
    let named = cards.iter().filter(|c| c.box_id.is_none()).map(|c| (c.id.clone(), c.name.clone()));
    SHOWN.lock().unwrap().get_or_insert_default().extend(named);
    Ok(cards)
}

/// Is there an unchecked box, or enough loose notes for a group?
fn anything_to_ask(conn: &Connection) -> rusqlite::Result<bool> {
    conn.query_row(
        "SELECT EXISTS (SELECT 1 FROM unchecked_boxes) \
         OR (SELECT COUNT(*) FROM objects WHERE deleted_at IS NULL AND primary_collection_id IS NULL AND pinned = 0 \
            AND canvas_id = (SELECT id FROM canvases WHERE kind = 'inbox')) >= ?1",
        [config::MIN_CLUSTER_SIZE as i64],
        |r| r.get(0),
    )
}

/// The groups waiting for a yes or a no. Never loads the generative model.
#[tauri::command]
pub async fn group_cards(app: AppHandle) -> Result<Vec<GroupCard>, String> {
    let state = app.state::<AppState>();
    if !state.db.lock().unwrap().as_ref().is_some_and(|c| anything_to_ask(c).unwrap_or(false)) {
        return Ok(Vec::new());
    }
    // `None`: the small model isn't installed, or the Vault is too large to compare.
    let Some(readings) = compare_ahead(&app).await else { return Ok(Vec::new()) };
    let guard = state.db.lock().unwrap();
    look(guard.as_ref().ok_or("vault not initialized")?, &readings, &KEPT)
}

/// For the tests of `answers`.
#[cfg(test)]
pub(super) use tests::{cards_now, group_of};

#[cfg(test)]
mod tests {
    use super::super::algorithmic_pass_with;
    use super::super::readings::{add, reword, vault};
    use super::*;
    use crate::commands::canvas::{assign_to_collection_core, merge_collections_core};
    use crate::test_support::TestVault;
    use rusqlite::params;

    pub(in crate::sync) fn cards_now(conn: &Connection, r: &Readings) -> Vec<GroupCard> {
        look(conn, r, &Kept::default()).unwrap()
    }

    /// So many more loose notes near topic `about`, each a little different.
    pub(in crate::sync) fn group_of(conn: &Connection, r: &mut Readings, about: usize, many: usize) -> Vec<String> {
        (0..many).map(|n| add(conn, r, &format!("about {about}, {n}"), &[(about, 1.0), (600 + about + n, 0.5)])).collect()
    }

    fn set(card: &GroupCard) -> HashSet<&str> {
        card.notes.iter().map(|n| n.object_id.as_str()).collect()
    }

    fn of(ids: &[String]) -> HashSet<&str> {
        ids.iter().map(String::as_str).collect()
    }

    /// The card with this note on it.
    fn on<'a>(cards: &'a [GroupCard], note: &str) -> Option<&'a GroupCard> {
        cards.iter().find(|c| c.notes.iter().any(|n| n.object_id == note))
    }

    fn box_of(conn: &Connection, id: &str) -> String {
        conn.query_row("SELECT primary_collection_id FROM objects WHERE id = ?1", [id], |r| r.get(0)).unwrap()
    }

    fn sorted_vault(about: &[usize], per: usize) -> (TestVault, Vec<String>, Readings) {
        let (v, ids, r) = vault(about, per);
        algorithmic_pass_with(&v.conn, Some(&r)).unwrap();
        (v, ids, r)
    }

    fn all_checked(v: &TestVault) {
        v.conn.execute("DELETE FROM unchecked_boxes", []).unwrap();
    }

    #[test]
    fn v0_49_a_box_a_sort_made_is_asked_about_and_an_old_one_never() {
        let (v, ids, r) = sorted_vault(&[0, 40, 90], 4);
        let cards = cards_now(&v.conn, &r);
        assert_eq!(cards.len(), 3);
        for notes in ids.chunks(4) {
            let (card, home) = (on(&cards, &notes[0]).unwrap(), box_of(&v.conn, &notes[0]));
            let name: String = v.conn.query_row("SELECT name FROM collections WHERE id = ?1", [&home], |r| r.get(0)).unwrap();
            assert_eq!((card.id.as_str(), card.box_id.as_deref(), &card.name), (home.as_str(), Some(home.as_str()), &name));
            assert_eq!(set(card), of(notes));
            assert!(card.notes.iter().all(|n| n.in_box) && card.suggested_box.is_none());
        }
        // Another sort is no new reason to ask, and none to stop asking.
        algorithmic_pass_with(&v.conn, Some(&r)).unwrap();
        assert_eq!(cards_now(&v.conn, &r), cards);
        // As in a Vault from before v0.49.
        all_checked(&v);
        assert!(cards_now(&v.conn, &r).is_empty());
        algorithmic_pass_with(&v.conn, Some(&r)).unwrap();
        assert!(cards_now(&v.conn, &r).is_empty());
    }

    #[test]
    fn v0_49_a_box_the_user_has_used_is_not_asked_about() {
        let (v, ids, r) = sorted_vault(&[0, 40, 90, 20], 4);
        let home = |n: usize| box_of(&v.conn, &ids[n]);
        let asked = || cards_now(&v.conn, &r).into_iter().filter_map(|c| c.box_id).collect::<HashSet<_>>();
        assert_eq!(asked().len(), 4);
        // The user files a note in the first, pins one in the second and files one in a part of the third.
        assign_to_collection_core(&v.conn, &ids[0], Some(&home(0))).unwrap();
        v.conn.execute("UPDATE objects SET pinned = 1 WHERE id = ?1", [&ids[4]]).unwrap();
        v.conn.execute("INSERT INTO collections (id, name, created_by, created_at, part_of, part) VALUES ('p', 'p', 'sync', 0, ?1, 'p')", [home(8)]).unwrap();
        assign_to_collection_core(&v.conn, &ids[8], Some("p")).unwrap();
        assert_eq!(asked(), HashSet::from([home(12)]));
        // Taking a note out says nothing about the box.
        assign_to_collection_core(&v.conn, &ids[13], None).unwrap();
        assert_eq!(asked(), HashSet::from([home(12)]));
        // Nor is the box that is left when the user merges two, though no note in it is filed by hand.
        let (v, ids, r) = sorted_vault(&[0, 40, 90, 20], 4);
        let home = |n: usize| box_of(&v.conn, &ids[n]);
        merge_collections_core(&v.conn, &home(0), &home(4)).unwrap();
        let asked: HashSet<_> = cards_now(&v.conn, &r).into_iter().filter_map(|c| c.box_id).collect();
        assert_eq!(asked, HashSet::from([home(8), home(12)]));
    }

    #[test]
    fn v0_49_loose_notes_of_one_subject_are_a_card_that_stays_the_same() {
        let (v, _, mut r) = sorted_vault(&[0, 40, 90], 4);
        all_checked(&v);
        let loose = group_of(&v.conn, &mut r, 60, 4);
        let cards = cards_now(&v.conn, &r);
        assert_eq!(cards.len(), 1);
        let first = &cards[0];
        assert_eq!((set(first), &first.box_id, &first.suggested_box), (of(&loose), &None, &None));
        assert!(first.notes.iter().all(|n| !n.in_box));
        assert_eq!(cards_now(&v.conn, &r), cards);
        assert_eq!(name_shown(loose.iter().rev().map(String::as_str)).as_deref(), Some(first.name.as_str()), "for a yes that keeps the name");
        // Its name is never that of a box, however it is written.
        v.conn.execute("INSERT INTO collections (id, name, created_by, created_at) VALUES ('same', ?1, 'user', 0)", [first.name.to_uppercase()]).unwrap();
        let again = cards_now(&v.conn, &r);
        assert_eq!(again[0].id, first.id);
        assert_ne!(again[0].name.to_lowercase(), first.name.to_lowercase());
        // Other notes, another card.
        add(&v.conn, &mut r, "one more", &[(60, 1.0), (700, 0.5)]);
        let more = cards_now(&v.conn, &r);
        assert_eq!((more.len(), more[0].notes.len()), (1, 5));
        assert_ne!(more[0].id, first.id);
    }

    #[test]
    fn v0_49_a_group_needs_three_loose_notes_and_half_of_it_loose() {
        for (per, loose, asks) in [(4, 3, false), (4, 4, true), (3, 3, true), (5, 4, false)] {
            let (v, ids, mut r) = sorted_vault(&[0, 40, 90], per);
            all_checked(&v);
            let more = group_of(&v.conn, &mut r, 0, loose);
            let cards = cards_now(&v.conn, &r);
            assert_eq!(cards.len(), usize::from(asks), "{loose} loose notes beside {per} in a box");
            if asks {
                // They plainly suit that box, so the card says so.
                assert_eq!((set(&cards[0]), &cards[0].suggested_box), (of(&more), &Some(box_of(&v.conn, &ids[0]))));
            }
        }
        let (v, _, mut r) = sorted_vault(&[0, 40, 90], 4);
        all_checked(&v);
        group_of(&v.conn, &mut r, 60, 2);
        assert!(cards_now(&v.conn, &r).is_empty(), "two notes are no group");
        // Nor are the two that are left of four.
        let more = group_of(&v.conn, &mut r, 60, 2);
        assert_eq!(cards_now(&v.conn, &r).len(), 1);
        v.conn.execute("UPDATE objects SET pinned = 1 WHERE id IN (?1, ?2)", params![more[0], more[1]]).unwrap();
        assert!(cards_now(&v.conn, &r).is_empty());
    }

    #[test]
    fn v0_49_loose_notes_like_an_unchecked_box_are_on_its_card() {
        let (v, ids, mut r) = sorted_vault(&[0, 40, 90], 4);
        let more = group_of(&v.conn, &mut r, 0, 2);
        let cards = cards_now(&v.conn, &r);
        assert_eq!(cards.len(), 3);
        let card = on(&cards, &ids[0]).unwrap();
        assert_eq!(set(card), of(&ids[..4]).union(&of(&more)).copied().collect());
        assert!(card.notes.iter().all(|n| n.in_box != more.contains(&n.object_id)));
        assert_eq!(cards[0].id, card.id, "the largest comes first");
    }

    #[test]
    fn v0_49_the_largest_card_comes_first_then_the_clearest() {
        let (v, _, mut r) = sorted_vault(&[0, 40, 90], 4);
        all_checked(&v);
        let small = group_of(&v.conn, &mut r, 100, 3);
        let vague: Vec<String> = (0..4).map(|n| add(&v.conn, &mut r, "vague", &[(60, 1.0), (640 + n, 0.8)])).collect();
        let clear: Vec<String> = (0..4).map(|n| add(&v.conn, &mut r, "clear", &[(20, 1.0), (650 + n, 0.1)])).collect();
        let cards = cards_now(&v.conn, &r);
        assert_eq!(cards.iter().map(set).collect::<Vec<_>>(), [of(&clear), of(&vague), of(&small)]);
    }

    #[test]
    fn v0_49_the_note_that_fits_a_group_least_comes_first() {
        let (v, ids, mut r) = sorted_vault(&[0, 40, 90], 4);
        // A sort put a note of the second subject among the first.
        let home = box_of(&v.conn, &ids[0]);
        v.conn.execute("UPDATE objects SET primary_collection_id = ?1 WHERE id = ?2", params![home, ids[6]]).unwrap();
        let cards = cards_now(&v.conn, &r);
        assert_eq!(on(&cards, &ids[0]).unwrap().notes[0].object_id, ids[6]);
        // Among loose notes too, and those that fit alike by id.
        all_checked(&v);
        let same: Vec<String> = (0..4).map(|_| add(&v.conn, &mut r, "the same", &[(60, 1.0)])).collect();
        let doubtful = add(&v.conn, &mut r, "nearly", &[(60, 1.0), (700, 0.9)]);
        let cards = cards_now(&v.conn, &r);
        let got: Vec<&str> = on(&cards, &doubtful).unwrap().notes.iter().map(|n| n.object_id.as_str()).collect();
        let want: Vec<&str> = std::iter::once(&doubtful).chain(&same).map(String::as_str).collect();
        assert_eq!(got, want);
    }

    #[test]
    fn v0_49_a_note_that_is_the_users_or_a_tags_or_a_projects_is_on_no_card() {
        type Way = (&'static str, fn(&TestVault, &mut Readings, &str));
        let ways: [Way; 6] = [
            ("filed", |v, _, id| assign_to_collection_core(&v.conn, id, Some("theirs")).unwrap()),
            ("pinned", |v, _, id| assert_eq!(v.conn.execute("UPDATE objects SET pinned = 1 WHERE id = ?1", [id]).unwrap(), 1)),
            ("left loose", |v, r, id| {
                v.conn.execute("INSERT INTO left_loose (object_id, text_hash) VALUES (?1, ?2)", params![id, r.hash_of(id)]).unwrap();
            }),
            ("tagged", |v, _, id| {
                v.conn.execute("INSERT INTO tags (id, name) VALUES ('t', 'theirs')", []).unwrap();
                v.conn.execute("INSERT INTO object_tags (object_id, tag_id, source) VALUES (?1, 't', 'user')", [id]).unwrap();
            }),
            ("of a project", |v, r, id| {
                v.conn.execute("INSERT INTO projects (word, name, collection_id) VALUES ('zephyr', 'Zephyr', 'theirs')", []).unwrap();
                reword(r, id, "a call about Zephyr");
            }),
            ("trashed", |v, _, id| assert_eq!(v.conn.execute("UPDATE objects SET deleted_at = 1 WHERE id = ?1", [id]).unwrap(), 1)),
        ];
        for (what, way) in ways {
            // A loose group of five, and an unchecked box of five.
            let (v, ids, mut r) = sorted_vault(&[0, 40, 90], 5);
            v.conn.execute("INSERT INTO collections (id, name, created_by, created_at) VALUES ('theirs', 'Theirs', 'user', 0)", []).unwrap();
            let loose = group_of(&v.conn, &mut r, 60, 5);
            assert!(on(&cards_now(&v.conn, &r), &loose[2]).is_some());
            way(&v, &mut r, &loose[2]);
            let cards = cards_now(&v.conn, &r);
            assert!(on(&cards, &loose[2]).is_none(), "{what}");
            assert_eq!(on(&cards, &loose[0]).unwrap().notes.len(), 4, "{what}: the others are still asked about");
            // `pinned` in a box checks the box, and `filed` takes the note out of it.
            if what != "pinned" {
                v.conn.execute_batch("DELETE FROM object_tags; DELETE FROM tags; DELETE FROM projects").unwrap();
                way(&v, &mut r, &ids[2]);
                let cards = cards_now(&v.conn, &r);
                assert!(on(&cards, &ids[2]).is_none(), "{what}, in an unchecked box");
                assert_eq!(on(&cards, &ids[0]).unwrap().notes.len(), 4, "{what}");
            }
        }
    }

    #[test]
    fn v0_49_no_note_is_asked_about_twice() {
        let (v, ids, mut r) = sorted_vault(&[0, 40, 90, 20, 100], 4);
        // Two old boxes, three unchecked ones; loose notes of an old, of an unchecked and of no box; one torn.
        for n in [0, 4] {
            v.conn.execute("DELETE FROM unchecked_boxes WHERE collection_id = ?1", [box_of(&v.conn, &ids[n])]).unwrap();
        }
        let loose: Vec<String> = [(0, 4), (90, 4), (60, 3)].into_iter().flat_map(|(about, many)| group_of(&v.conn, &mut r, about, many)).collect();
        let torn = add(&v.conn, &mut r, "torn", &[(0, 1.0), (40, 1.0), (500, 0.4)]);
        let cards = cards_now(&v.conn, &r);
        assert_eq!(cards.len(), 5);
        let all: Vec<&str> = cards.iter().flat_map(|c| &c.notes).map(|n| n.object_id.as_str()).collect();
        assert_eq!(all.iter().collect::<HashSet<_>>().len(), all.len());
        assert!(loose.iter().all(|l| all.contains(&l.as_str())));
        let asked: Vec<String> = choices::choose(&v.conn, &r, &Kept::default()).unwrap().into_iter().map(|c| c.object_id).collect();
        assert_eq!(asked, [torn], "only the note that is on no card");
    }

    #[test]
    fn v0_49_there_is_something_to_ask_with_an_unchecked_box_or_three_loose_notes() {
        let (v, ids, _) = sorted_vault(&[0, 40, 90], 4);
        assert!(anything_to_ask(&v.conn).unwrap());
        all_checked(&v);
        for (n, asks) in [(0, false), (4, false), (8, true)] {
            assign_to_collection_core(&v.conn, &ids[n], None).unwrap();
            assert_eq!(anything_to_ask(&v.conn).unwrap(), asks);
        }
    }

    #[test]
    fn v0_49_notes_that_only_moved_are_not_compared_again() {
        let (v, ids, mut r) = sorted_vault(&[0, 40, 90], 4);
        let kept = Kept::default();
        let first = compared(&v.conn, &r, &kept).unwrap().1.unwrap();
        assign_to_collection_core(&v.conn, &ids[0], None).unwrap();
        let (objs, again) = compared(&v.conn, &r, &kept).unwrap();
        assert!(Arc::ptr_eq(&first, &again.unwrap()) && objs.iter().all(|o| o.vec.is_empty()));
        // In the same order as when they are read whole: the groups are numbers.
        let whole = load_objs(&v.conn, &ensure_inbox(&v.conn).unwrap()).unwrap();
        assert_eq!(objs.iter().map(|o| &o.id).collect::<Vec<_>>(), whole.iter().map(|o| &o.id).collect::<Vec<_>>());
        // Other words, or one more note, and they are.
        reword(&mut r, &ids[1], "other words");
        let changed = compared(&v.conn, &r, &kept).unwrap().1.unwrap();
        assert!(!Arc::ptr_eq(&first, &changed));
        add(&v.conn, &mut r, "one more", &[(0, 1.0)]);
        assert!(!Arc::ptr_eq(&changed, &compared(&v.conn, &r, &kept).unwrap().1.unwrap()));
    }
}
