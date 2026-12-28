//! The user's answers to the group cards (`cards`, v0.49, ADR-0068): yes, no, and taking either back.
//!
//! An answer touches many rows: the notes, the boxes they leave and join, the neighbours a growing
//! box pushes aside, tags, what is remembered. So undo is not written answer by answer. `recorded`
//! looks at all of it before and after, and what differs is the undo (`Undo`). `take_back` then puts
//! each thing back **only if it is still as the answer left it**, so what the user did since stays.

use super::{all_bounds, below_everything, cards, config, make_room};
use crate::commands::canvas::{assign_to_collection_core, delete_collection_core, ensure_inbox, layout_box, next_spawn_spot_core, rename_collection_core};
use crate::commands::objects::{next_watermark, now_ms, touch_tag_links};
use crate::db::in_savepoint;
use crate::vault::AppState;
use rusqlite::{params, Connection, OptionalExtension, Row};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet, HashSet};
use tauri::State;
use uuid::Uuid;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Answered {
    pub collection_id: String,
    pub undo: Value,
}

#[derive(Debug, Serialize)]
pub struct Refused {
    pub undo: Value,
}

fn sql(e: rusqlite::Error) -> String {
    e.to_string()
}

fn has_box(conn: &Connection, id: &str) -> Result<bool, String> {
    conn.query_row("SELECT EXISTS (SELECT 1 FROM collections WHERE id = ?1)", [id], |r| r.get(0)).map_err(sql)
}

fn unchecked(conn: &Connection, id: &str) -> Result<bool, String> {
    conn.query_row("SELECT EXISTS (SELECT 1 FROM unchecked_boxes WHERE collection_id = ?1)", [id], |r| r.get(0)).map_err(sql)
}

fn whole_of(conn: &Connection, id: &str) -> Result<Option<String>, String> {
    conn.query_row("SELECT part_of FROM collections WHERE id = ?1", [id], |r| r.get(0)).optional().map(Option::flatten).map_err(sql)
}

/// Live notes in a box or in the boxes inside it; `users`: only those the user put or holds there.
fn holds_any(conn: &Connection, id: &str, users: bool) -> Result<bool, String> {
    conn.query_row(
        "SELECT EXISTS (SELECT 1 FROM objects o JOIN collections h ON h.id = o.primary_collection_id \
         WHERE (h.id = ?1 OR h.part_of = ?1) AND o.deleted_at IS NULL AND (NOT ?2 OR o.filed_by_user = 1 OR o.pinned = 1))",
        params![id, users],
        |r| r.get(0),
    )
    .map_err(sql)
}

/// Of these, the notes an answer may move: on the Inbox, and not filed, pinned or deleted by the
/// user since the card was drawn. With the box each is in.
fn still_open(conn: &Connection, inbox: &str, ids: &[String]) -> Result<Vec<(String, Option<String>)>, String> {
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for id in ids.iter().filter(|id| seen.insert(*id)) {
        let home: Option<Option<String>> = conn
            .query_row(
                "SELECT primary_collection_id FROM objects WHERE id = ?1 AND canvas_id = ?2 AND deleted_at IS NULL AND filed_by_user = 0 AND pinned = 0",
                [id, inbox],
                |r| r.get(0),
            )
            .optional()
            .map_err(sql)?;
        out.extend(home.map(|home| (id.clone(), home)));
    }
    Ok(out)
}

/// Yes. Returns the box the ticked notes are in now.
fn answer(conn: &Connection, box_id: Option<&str>, ticked: &[String], left: &[String], into: Option<&str>, name: Option<&str>) -> Result<String, String> {
    let inbox = ensure_inbox(conn).map_err(sql)?;
    let left: Vec<String> = left.iter().filter(|id| !ticked.contains(id)).cloned().collect();
    let (going, staying_out) = (still_open(conn, &inbox, ticked)?, still_open(conn, &inbox, &left)?);
    if going.is_empty() {
        return Err("none of these notes can be filed any more".into());
    }
    let before = all_bounds(conn).map_err(sql)?;
    let name = name.map(str::trim).filter(|n| !n.is_empty());
    let mut new = false;
    let target = match (into, box_id) {
        (Some(id), _) | (None, Some(id)) => {
            if !has_box(conn, id)? {
                return Err("this box is gone".into());
            }
            if let Some(name) = name.filter(|_| into.is_none()) {
                rename_collection_core(conn, id, name)?;
            }
            id.to_string()
        }
        (None, None) => {
            let shown = cards::name_shown(ticked.iter().chain(&left).map(String::as_str));
            let name = name.map(str::to_string).or(shown).ok_or("a new box needs a name")?;
            let id = Uuid::now_v7().to_string();
            conn.execute("INSERT INTO collections (id, name, created_by, created_at) VALUES (?1, ?2, 'sync', ?3)", params![id, name, now_ms()])
                .map_err(sql)?;
            new = true;
            id
        }
    };
    let was_unchecked = box_id.filter(|b| *b != target).map_or(Ok(false), |b| unchecked(conn, b))?;

    for (id, home) in &going {
        // A note in a box inside this one is where it belongs already: the user keeps it there.
        let part = home.as_deref().map_or(Ok(None), |h| whole_of(conn, h))?.filter(|whole| *whole == target);
        let to = if part.is_some() { home.as_deref() } else { Some(target.as_str()) };
        assign_to_collection_core(conn, id, to)?;
    }
    for b in [Some(target.as_str()), box_id].into_iter().flatten() {
        conn.execute("DELETE FROM unchecked_boxes WHERE collection_id = ?1", [b]).map_err(sql)?;
    }

    let mut out = Vec::new();
    for (id, home) in &staying_out {
        let Some(home) = home else { continue };
        let whole = whole_of(conn, home)?.unwrap_or_else(|| home.clone());
        if whole == target || *home == target || Some(whole.as_str()) == box_id {
            conn.execute(
                "UPDATE objects SET primary_collection_id = NULL, box_placed = 0, synced_at = ?1 WHERE id = ?2",
                params![next_watermark(conn)?, id],
            )
            .map_err(sql)?;
            out.push((id, whole));
        }
    }
    if let Some(b) = box_id.filter(|_| was_unchecked) {
        if !holds_any(conn, b, false)? {
            delete_collection_core(conn, b, false)?;
        }
    }
    for (id, _) in &staying_out {
        let Some(words) = cards::words_hash(conn, id)? else { continue };
        for b in [Some(target.as_str()), box_id].into_iter().flatten() {
            conn.execute(
                "INSERT INTO kept_out (object_id, collection_id, text_hash) SELECT ?1, id, ?3 FROM collections WHERE id = ?2 \
                 ON CONFLICT(object_id, collection_id) DO UPDATE SET text_hash = excluded.text_hash",
                params![id, b, words],
            )
            .map_err(sql)?;
        }
    }

    if new {
        // Only now: the notes going in no longer take up the space under everything.
        let (x, y) = below_everything(conn, &inbox, &before);
        conn.execute(
            "UPDATE collections SET canvas_box_x = ?1, canvas_box_y = ?2, canvas_box_w = ?3, canvas_box_h = ?4 WHERE id = ?5",
            params![x, y, config::MIN_BOX_W, config::MIN_BOX_H, target],
        )
        .map_err(sql)?;
        layout_box(conn, &target)?;
    }
    for whole in out.iter().map(|(_, whole)| whole).collect::<BTreeSet<_>>() {
        layout_box(conn, whole)?;
    }
    for (id, whole) in &out {
        // Its old spot is inside the box's frame, unless that box is gone.
        if has_box(conn, whole)? {
            let (x, y) = next_spawn_spot_core(conn, &inbox).map_err(sql)?;
            conn.execute("UPDATE objects SET canvas_x = ?1, canvas_y = ?2 WHERE id = ?3", params![x, y, id]).map_err(sql)?;
        }
    }
    make_room(conn, &inbox, &before)?;
    Ok(target)
}

/// No. The group is remembered; a box nobody has looked at is taken apart.
fn refuse(conn: &Connection, box_id: Option<&str>, notes: &[String]) -> Result<(), String> {
    if let Some(b) = box_id {
        if !unchecked(conn, b)? {
            return Err("this box is yours now, so it stays".into());
        }
        delete_collection_core(conn, b, false)?;
    }
    let group = Uuid::now_v7().to_string();
    let mut kept = 0;
    for id in notes {
        kept += conn
            .execute("INSERT OR IGNORE INTO refused_groups (group_id, object_id) SELECT ?1, id FROM objects WHERE id = ?2", [&group, id])
            .map_err(sql)?;
    }
    if kept == 0 {
        return Err("these notes are gone".into());
    }
    Ok(())
}

/// Where a note is and whose doing that is.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
struct Place {
    home: Option<String>,
    filed: bool,
    pinned: bool,
    trashed: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
struct Note {
    place: Place,
    placed: bool,
    x: Option<f64>,
    y: Option<f64>,
}

/// One row of `collections`, with what else belongs to a box.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
struct BoxRow {
    name: String,
    created_by: String,
    created_at: i64,
    bounds: [Option<f64>; 4],
    suggest_tags: bool,
    rank: Option<i64>,
    locked: bool,
    part_of: Option<String>,
    part: Option<String>,
    unchecked: bool,
    /// The live Inbox notes in it.
    holds: Vec<String>,
}

type Texts = Vec<Option<String>>;

/// Rows an answer writes or deletes whole, as text: table and columns.
const ROWS: [(&str, &[&str]); 4] = [
    ("kept_out", &["object_id", "collection_id", "text_hash"]),
    ("left_loose", &["object_id", "text_hash"]),
    ("refused_groups", &["group_id", "object_id"]),
    ("note_parts", &["object_id", "box_id", "text_hash", "part"]),
];

/// Everything an answer can change.
struct Everything {
    notes: BTreeMap<String, Note>,
    boxes: BTreeMap<String, BoxRow>,
    rows: Vec<BTreeSet<Texts>>,
    tagged: BTreeSet<(String, String)>,
    tags: BTreeSet<String>,
}

impl Everything {
    fn read(conn: &Connection) -> rusqlite::Result<Self> {
        let notes: BTreeMap<String, Note> = conn
            .prepare("SELECT id, primary_collection_id, filed_by_user, pinned, deleted_at IS NOT NULL, box_placed, canvas_x, canvas_y FROM objects")?
            .query_map([], |r| {
                let place = Place { home: r.get(1)?, filed: r.get(2)?, pinned: r.get(3)?, trashed: r.get(4)? };
                Ok((r.get(0)?, Note { place, placed: r.get(5)?, x: r.get(6)?, y: r.get(7)? }))
            })?
            .collect::<rusqlite::Result<_>>()?;
        let box_row = |r: &Row| {
            Ok((
                r.get(0)?,
                BoxRow {
                    name: r.get(1)?,
                    created_by: r.get(2)?,
                    created_at: r.get(3)?,
                    bounds: [r.get(4)?, r.get(5)?, r.get(6)?, r.get(7)?],
                    suggest_tags: r.get(8)?,
                    rank: r.get(9)?,
                    locked: r.get(10)?,
                    part_of: r.get(11)?,
                    part: r.get(12)?,
                    unchecked: r.get(13)?,
                    holds: Vec::new(),
                },
            ))
        };
        let mut boxes: BTreeMap<String, BoxRow> = conn
            .prepare(
                "SELECT id, name, created_by, created_at, canvas_box_x, canvas_box_y, canvas_box_w, canvas_box_h, suggest_tags, \
                 quick_open_rank, layout_locked, part_of, part, EXISTS (SELECT 1 FROM unchecked_boxes u WHERE u.collection_id = c.id) \
                 FROM collections c",
            )?
            .query_map([], box_row)?
            .collect::<rusqlite::Result<_>>()?;
        let held: Vec<(String, String)> = conn
            .prepare(
                "SELECT primary_collection_id, id FROM objects WHERE primary_collection_id IS NOT NULL AND deleted_at IS NULL \
                 AND canvas_id = (SELECT id FROM canvases WHERE kind = 'inbox') ORDER BY id",
            )?
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?
            .collect::<rusqlite::Result<_>>()?;
        for (b, note) in held {
            if let Some(b) = boxes.get_mut(&b) {
                b.holds.push(note);
            }
        }
        let rows = ROWS
            .iter()
            .map(|(table, columns)| {
                conn.prepare(&format!("SELECT {} FROM {table}", columns.join(", ")))?
                    .query_map([], |r| (0..columns.len()).map(|k| r.get(k)).collect())?
                    .collect()
            })
            .collect::<rusqlite::Result<_>>()?;
        let tagged = conn.prepare("SELECT object_id, tag_id FROM object_tags")?.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?.collect::<rusqlite::Result<_>>()?;
        let tags = conn.prepare("SELECT id FROM tags")?.query_map([], |r| r.get(0))?.collect::<rusqlite::Result<_>>()?;
        Ok(Everything { notes, boxes, rows, tagged, tags })
    }
}

/// Something before the answer (`was`) and after it (`is`). `None`: it wasn't there.
#[derive(Debug, Serialize, Deserialize)]
struct Change<T> {
    id: String,
    was: Option<T>,
    is: Option<T>,
}

#[derive(Debug, Serialize, Deserialize)]
struct Rows {
    gone: Vec<Texts>,
    came: Vec<Texts>,
}

/// What an answer changed. The UI keeps it as it is and hands it back.
#[derive(Debug, Serialize, Deserialize)]
struct Undo {
    notes: Vec<Change<Note>>,
    boxes: Vec<Change<BoxRow>>,
    /// As `ROWS`.
    rows: Vec<Rows>,
    /// Links (note, tag) the filing made, and the tags made for them.
    tagged: Vec<(String, String)>,
    tags: Vec<String>,
}

fn changes<T: Clone + PartialEq>(was: &BTreeMap<String, T>, is: &BTreeMap<String, T>) -> Vec<Change<T>> {
    let ids: BTreeSet<&String> = was.keys().chain(is.keys()).collect();
    ids.into_iter()
        .filter(|id| was.get(*id) != is.get(*id))
        .map(|id| Change { id: id.clone(), was: was.get(id).cloned(), is: is.get(id).cloned() })
        .collect()
}

/// Does `body` in one transaction and says how to take it back.
fn recorded<T>(conn: &Connection, body: impl FnOnce() -> Result<T, String>) -> Result<(T, Value), String> {
    in_savepoint(conn, || {
        // It may place notes the phone has just sent, which is no part of the answer.
        ensure_inbox(conn).map_err(sql)?;
        let was = Everything::read(conn).map_err(sql)?;
        let out = body()?;
        let is = Everything::read(conn).map_err(sql)?;
        let undo = Undo {
            notes: changes(&was.notes, &is.notes),
            boxes: changes(&was.boxes, &is.boxes),
            rows: (was.rows.iter().zip(&is.rows))
                .map(|(was, is)| Rows { gone: was.difference(is).cloned().collect(), came: is.difference(was).cloned().collect() })
                .collect(),
            tagged: is.tagged.difference(&was.tagged).cloned().collect(),
            tags: is.tags.difference(&was.tags).cloned().collect(),
        };
        Ok((out, serde_json::to_value(undo).map_err(|e| e.to_string())?))
    })
}

fn take_back(conn: &Connection, undo: Value) -> Result<(), String> {
    let undo: Undo = serde_json::from_value(undo).map_err(|e| format!("this answer can't be taken back: {e}"))?;
    if undo.rows.len() != ROWS.len() {
        return Err("this answer can't be taken back".into());
    }
    in_savepoint(conn, || {
        ensure_inbox(conn).map_err(sql)?;
        let now = Everything::read(conn).map_err(sql)?;

        // The notes that are still where the answer put them.
        let going_back: Vec<(&String, &Note)> = undo
            .notes
            .iter()
            .filter_map(|c| Some((&c.id, c.was.as_ref()?, c.is.as_ref()?)))
            .filter(|(id, was, is)| was.place != is.place && now.notes.get(*id).is_some_and(|n| n.place == is.place))
            .map(|(id, was, _)| (id, was))
            .collect();

        // A box the answer took away is made again when a note goes back into it.
        let mut wanted: BTreeSet<&str> = going_back.iter().filter(|(_, was)| !was.place.trashed).filter_map(|(_, was)| was.place.home.as_deref()).collect();
        let mut missing: Vec<(&String, &BoxRow)> =
            undo.boxes.iter().filter(|c| c.is.is_none() && !now.boxes.contains_key(&c.id)).filter_map(|c| Some((&c.id, c.was.as_ref()?))).collect();
        for (id, row) in &missing {
            if wanted.contains(id.as_str()) {
                wanted.extend(row.part_of.as_deref());
            }
        }
        missing.retain(|(id, _)| wanted.contains(id.as_str()));
        missing.sort_by_key(|(id, row)| (row.part_of.is_some(), *id));
        for (id, row) in &missing {
            put_box(conn, id, row)?;
        }

        // The place of each box and card, where neither has been touched since.
        let mut disturbed: BTreeSet<&str> = BTreeSet::new();
        for c in &undo.boxes {
            let (Some(was), Some(is), Some(cur)) = (&c.was, &c.is, now.boxes.get(&c.id)) else { continue };
            if cur.name == is.name && was.name != is.name {
                conn.execute("UPDATE collections SET name = ?1 WHERE id = ?2", params![was.name, c.id]).map_err(sql)?;
            }
            if cur.rank == is.rank && was.rank != is.rank {
                conn.execute("UPDATE collections SET quick_open_rank = ?1 WHERE id = ?2", params![was.rank, c.id]).map_err(sql)?;
            }
            if cur.bounds == is.bounds && cur.holds == is.holds {
                set_bounds(conn, &c.id, &was.bounds)?;
            } else {
                disturbed.insert(&c.id);
            }
        }
        for c in &undo.notes {
            let (Some(was), Some(is), Some(cur)) = (&c.was, &c.is, now.notes.get(&c.id)) else { continue };
            if was.place != is.place || cur.place != is.place || is.place.home.as_deref().is_some_and(|h| disturbed.contains(h)) {
                continue;
            }
            // A card the user has moved inside its box rides back with the box.
            let back = |was: Option<f64>, is: Option<f64>, cur: Option<f64>| match (was, is, cur) {
                (Some(was), Some(is), Some(cur)) if cur != is => Some(cur + was - is),
                _ => was,
            };
            let moved = (cur.x, cur.y) != (is.x, is.y);
            let pushed = is.place.home.as_ref().is_some_and(|h| undo.boxes.iter().any(|b| b.id == *h && corner(&b.was) != corner(&b.is)));
            if !moved || pushed {
                let (x, y) = (back(was.x, is.x, cur.x), back(was.y, is.y, cur.y));
                conn.execute("UPDATE objects SET canvas_x = ?1, canvas_y = ?2 WHERE id = ?3", params![x, y, c.id]).map_err(sql)?;
            }
        }

        let watermark = next_watermark(conn)?;
        for (id, was) in &going_back {
            // The box it came from may be gone by now: then it is loose.
            let home = match &was.place.home {
                Some(h) if has_box(conn, h)? => Some(h),
                _ => None,
            };
            conn.execute(
                "UPDATE objects SET primary_collection_id = ?1, filed_by_user = ?2, box_placed = ?3, canvas_x = ?4, canvas_y = ?5, synced_at = ?6 WHERE id = ?7",
                params![home, was.place.filed && home.is_some(), was.placed, was.x, was.y, watermark, id],
            )
            .map_err(sql)?;
        }

        // A box the answer made goes, with what a sort has put in it since; not if the user has.
        for c in undo.boxes.iter().filter(|c| c.was.is_none()) {
            if !has_box(conn, &c.id)? {
                continue;
            }
            if holds_any(conn, &c.id, true)? {
                disturbed.insert(&c.id);
            } else {
                delete_collection_core(conn, &c.id, false)?;
            }
        }

        for ((table, columns), rows) in ROWS.iter().zip(&undo.rows) {
            put_rows(conn, table, columns, rows)?;
        }
        for c in &undo.boxes {
            let (Some(was), marked) = (&c.was, c.is.as_ref().is_some_and(|is| is.unchecked)) else { continue };
            if was.unchecked && !marked && !holds_any(conn, &c.id, true)? {
                conn.execute("INSERT OR IGNORE INTO unchecked_boxes (collection_id) SELECT id FROM collections WHERE id = ?1", [&c.id]).map_err(sql)?;
            }
        }
        let back: HashSet<&String> = going_back.iter().map(|(id, _)| *id).collect();
        for (note, tag) in undo.tagged.iter().filter(|(note, _)| back.contains(note)) {
            if conn.execute("DELETE FROM object_tags WHERE object_id = ?1 AND tag_id = ?2", [note, tag]).map_err(sql)? > 0 {
                touch_tag_links(conn, &[note]).map_err(sql)?;
            }
        }
        super::sweep_orphaned_tags(conn, &undo.tags)?;

        // Boxes that changed in between, or didn't get all their notes back, are laid out afresh.
        for c in &undo.boxes {
            let left_it = |n: &String| c.is.as_ref().is_none_or(|is| !is.holds.contains(n));
            if c.was.as_ref().is_some_and(|was| was.holds.iter().any(|n| left_it(n) && !back.contains(n))) {
                disturbed.insert(&c.id);
            }
        }
        for b in disturbed {
            if has_box(conn, b)? {
                layout_box(conn, b)?;
            }
        }
        crate::commands::canvas::densify_quick_open(conn)
    })
}

fn corner(row: &Option<BoxRow>) -> Option<(Option<f64>, Option<f64>)> {
    row.as_ref().map(|r| (r.bounds[0], r.bounds[1]))
}

fn set_bounds(conn: &Connection, id: &str, b: &[Option<f64>; 4]) -> Result<(), String> {
    conn.execute(
        "UPDATE collections SET canvas_box_x = ?1, canvas_box_y = ?2, canvas_box_w = ?3, canvas_box_h = ?4 WHERE id = ?5",
        params![b[0], b[1], b[2], b[3], id],
    )
    .map(|_| ())
    .map_err(sql)
}

fn put_box(conn: &Connection, id: &str, row: &BoxRow) -> Result<(), String> {
    conn.execute(
        "INSERT INTO collections (id, name, created_by, created_at, suggest_tags, quick_open_rank, layout_locked, part_of, part) \
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, (SELECT id FROM collections WHERE id = ?8), ?9)",
        params![id, row.name, row.created_by, row.created_at, row.suggest_tags, row.rank, row.locked, row.part_of, row.part],
    )
    .map_err(sql)?;
    set_bounds(conn, id, &row.bounds)
}

/// Deletes the rows that came with an answer and brings back those that went, where the note and
/// box they are about are still there.
fn put_rows(conn: &Connection, table: &str, columns: &[&str], rows: &Rows) -> Result<(), String> {
    let fits = |row: &&Texts| row.len() == columns.len();
    let same: Vec<String> = columns.iter().enumerate().map(|(k, c)| format!("{c} IS ?{}", k + 1)).collect();
    for row in rows.came.iter().filter(fits) {
        conn.execute(&format!("DELETE FROM {table} WHERE {}", same.join(" AND ")), rusqlite::params_from_iter(row)).map_err(sql)?;
    }
    let there: Vec<String> = columns
        .iter()
        .enumerate()
        .filter_map(|(k, c)| match *c {
            // A note the user has filed since is not one to leave loose.
            "object_id" if table == "left_loose" => Some(format!("EXISTS (SELECT 1 FROM objects WHERE id = ?{} AND primary_collection_id IS NULL)", k + 1)),
            "object_id" => Some(format!("EXISTS (SELECT 1 FROM objects WHERE id = ?{})", k + 1)),
            "collection_id" | "box_id" => Some(format!("EXISTS (SELECT 1 FROM collections WHERE id = ?{})", k + 1)),
            _ => None,
        })
        .collect();
    let values: Vec<String> = (1..=columns.len()).map(|k| format!("?{k}")).collect();
    let put = format!("INSERT OR IGNORE INTO {table} ({}) SELECT {} WHERE {}", columns.join(", "), values.join(", "), there.join(" AND "));
    for row in rows.gone.iter().filter(fits) {
        conn.execute(&put, rusqlite::params_from_iter(row)).map_err(sql)?;
    }
    Ok(())
}

/// Yes: the ticked notes (`note_ids`) go into the card's own box, into another box (`into`), or into
/// a new one called `name`. The others (`left`) are loose, and never offered that box again.
#[tauri::command]
pub fn answer_group(
    state: State<AppState>,
    box_id: Option<String>,
    note_ids: Vec<String>,
    left: Vec<String>,
    into: Option<String>,
    name: Option<String>,
) -> Result<Answered, String> {
    let guard = state.db.lock().unwrap();
    let conn = guard.as_ref().ok_or("vault not initialized")?;
    let (collection_id, undo) = recorded(conn, || answer(conn, box_id.as_deref(), &note_ids, &left, into.as_deref(), name.as_deref()))?;
    Ok(Answered { collection_id, undo })
}

/// No: these notes are no group.
#[tauri::command]
pub fn refuse_group(state: State<AppState>, box_id: Option<String>, note_ids: Vec<String>) -> Result<Refused, String> {
    let guard = state.db.lock().unwrap();
    let conn = guard.as_ref().ok_or("vault not initialized")?;
    let (_, undo) = recorded(conn, || refuse(conn, box_id.as_deref(), &note_ids))?;
    Ok(Refused { undo })
}

/// Takes a yes or a no back.
#[tauri::command]
pub fn undo_group_answer(state: State<AppState>, undo: Value) -> Result<(), String> {
    let guard = state.db.lock().unwrap();
    take_back(guard.as_ref().ok_or("vault not initialized")?, undo)
}

#[cfg(test)]
mod tests {
    use super::super::cards::{cards_now, group_of, GroupCard, Kept};
    use super::super::readings::{add, reword, vault, Readings};
    use super::super::{algorithmic_pass_with, choices};
    use super::*;
    use crate::test_support::TestVault;

    type Said<'a> = (Option<&'a str>, &'a [String], &'a [String], Option<&'a str>, Option<&'a str>);

    fn yes(conn: &Connection, (box_id, ticked, left, into, name): Said) -> Result<(String, Value), String> {
        recorded(conn, || answer(conn, box_id, ticked, left, into, name))
    }

    fn no(conn: &Connection, box_id: Option<&str>, notes: &[String]) -> Result<Value, String> {
        recorded(conn, || refuse(conn, box_id, notes)).map(|r| r.1)
    }

    fn sort(v: &TestVault, r: &Readings) {
        algorithmic_pass_with(&v.conn, Some(r)).unwrap();
    }

    fn sorted_vault(about: &[usize], per: usize) -> (TestVault, Vec<String>, Readings) {
        let (v, ids, r) = vault(about, per);
        sort(&v, &r);
        (v, ids, r)
    }

    fn box_of(conn: &Connection, id: &str) -> Option<String> {
        conn.query_row("SELECT primary_collection_id FROM objects WHERE id = ?1", [id], |r| r.get(0)).unwrap()
    }

    fn filed(conn: &Connection, id: &str) -> bool {
        conn.query_row("SELECT filed_by_user FROM objects WHERE id = ?1", [id], |r| r.get(0)).unwrap()
    }

    fn count(conn: &Connection, what: &str) -> i64 {
        conn.query_row(&format!("SELECT COUNT(*) FROM {what}"), [], |r| r.get(0)).unwrap()
    }

    fn card_of(conn: &Connection, r: &Readings, note: &str) -> Option<GroupCard> {
        cards_now(conn, r).into_iter().find(|c| c.notes.iter().any(|n| n.object_id == note))
    }

    fn offered(conn: &Connection, r: &Readings, note: &str) -> Vec<String> {
        let all = choices::choose(conn, r, &Kept::default()).unwrap();
        all.into_iter().filter(|c| c.object_id == note).flat_map(|c| c.boxes).map(|b| b.id).collect()
    }

    /// Every row of every table an answer can touch, as text. Not `synced_at`: an undo is news for
    /// the phone like any other change.
    fn dump(conn: &Connection) -> Vec<String> {
        let mut out = Vec::new();
        for table in ["objects", "collections", "unchecked_boxes", "kept_out", "refused_groups", "left_loose", "note_parts", "object_tags", "tags", "insights"] {
            let columns: Vec<String> = conn
                .prepare(&format!("SELECT 'quote(' || name || ')' FROM pragma_table_info('{table}') WHERE name <> 'synced_at'"))
                .unwrap()
                .query_map([], |r| r.get(0))
                .unwrap()
                .collect::<rusqlite::Result<_>>()
                .unwrap();
            assert!(!columns.is_empty(), "{table}");
            let mut s = conn.prepare(&format!("SELECT {} FROM {table}", columns.join(" || ' ' || "))).unwrap();
            let rows = s.query_map([], |r| r.get::<_, String>(0)).unwrap();
            out.extend(rows.map(|r| format!("{table} {}", r.unwrap())));
        }
        out.sort();
        out
    }

    fn assert_same(now: &[String], was: &[String], what: &str) {
        let (new, gone): (Vec<_>, Vec<_>) = (now.iter().filter(|l| !was.contains(l)).collect(), was.iter().filter(|l| !now.contains(l)).collect());
        assert!(new.is_empty() && gone.is_empty() && now.len() == was.len(), "{what}\nis:  {new:#?}\nwas: {gone:#?}");
    }

    #[test]
    fn v0_49_a_yes_makes_the_box_and_its_notes_the_users() {
        let (v, ids, mut r) = sorted_vault(&[0, 40, 90], 4);
        let near = group_of(&v.conn, &mut r, 0, 1);
        let home = box_of(&v.conn, &ids[0]).unwrap();
        let ticked: Vec<String> = ids[..3].iter().chain(&near).cloned().collect();
        let (into, _) = yes(&v.conn, (Some(&home), &ticked, &ids[3..4], None, Some("  My subject "))).unwrap();
        assert_eq!(into, home);
        assert!(ticked.iter().all(|n| box_of(&v.conn, n).as_deref() == Some(home.as_str()) && filed(&v.conn, n)));
        assert_eq!(v.conn.query_row("SELECT name FROM collections WHERE id = ?1", [&home], |r| r.get::<_, String>(0)).unwrap(), "My subject");
        assert_eq!((box_of(&v.conn, &ids[3]), filed(&v.conn, &ids[3])), (None, false));
        assert_eq!(count(&v.conn, "unchecked_boxes"), 2, "the other two are still to be asked about");
        assert!(cards_now(&v.conn, &r).iter().all(|c| c.box_id.as_deref() != Some(home.as_str())));
        // The unticked note is a card on the canvas again, outside every box.
        let outside: bool = v
            .conn
            .query_row(
                "SELECT NOT EXISTS (SELECT 1 FROM collections c WHERE o.canvas_x BETWEEN c.canvas_box_x AND c.canvas_box_x + c.canvas_box_w \
                 AND o.canvas_y BETWEEN c.canvas_box_y AND c.canvas_box_y + c.canvas_box_h) FROM objects o WHERE id = ?1",
                [&ids[3]],
                |r| r.get(0),
            )
            .unwrap();
        assert!(outside);
    }

    #[test]
    fn v0_49_an_unticked_note_stays_out_of_that_box_until_its_words_change_or_the_user_files_it() {
        for ending in ["words", "filed"] {
            // Four boxes, so that single notes are asked about too.
            let (v, ids, mut r) = sorted_vault(&[0, 40, 90, 20], 5);
            // Unticked where it plainly belongs: every sort would put it back.
            let out = add(&v.conn, &mut r, "plain", &[(0, 1.0), (500, 0.4)]);
            let home = box_of(&v.conn, &ids[0]).unwrap();
            yes(&v.conn, (Some(&home), &ids[..5], std::slice::from_ref(&out), None, None)).unwrap();
            for _ in 0..2 {
                sort(&v, &r);
                assert_ne!(box_of(&v.conn, &out), Some(home.clone()));
                assert!(!offered(&v.conn, &r, &out).contains(&home));
                assert!(card_of(&v.conn, &r, &out).is_none_or(|c| c.box_id.as_deref() != Some(&home) && c.suggested_box.as_deref() != Some(&home)));
            }
            if ending == "words" {
                v.conn.execute("UPDATE objects SET title = 'other words' WHERE id = ?1", [&out]).unwrap();
                reword(&mut r, &out, "other words");
            } else {
                assign_to_collection_core(&v.conn, &out, Some(&home)).unwrap();
                assert_eq!(count(&v.conn, "kept_out"), 0);
                assign_to_collection_core(&v.conn, &out, None).unwrap();
            }
            assert!(offered(&v.conn, &r, &out).contains(&home), "{ending}");
            sort(&v, &r);
            assert_eq!(box_of(&v.conn, &out), Some(home), "{ending}");
        }
    }

    #[test]
    fn v0_49_a_group_with_an_unticked_note_is_not_suggested_that_box_for_it() {
        let (v, ids, mut r) = sorted_vault(&[0, 40, 90], 4);
        v.conn.execute("DELETE FROM unchecked_boxes", []).unwrap();
        let home = box_of(&v.conn, &ids[0]).unwrap();
        let loose = group_of(&v.conn, &mut r, 0, 5);
        let card = card_of(&v.conn, &r, &loose[4]).unwrap();
        assert_eq!((card.suggested_box.as_deref(), card.notes.len()), (Some(home.as_str()), 5));
        let words = cards::words_hash(&v.conn, &loose[4]).unwrap();
        v.conn.execute("INSERT INTO kept_out (object_id, collection_id, text_hash) VALUES (?1, ?2, ?3)", params![loose[4], home, words]).unwrap();
        let card = card_of(&v.conn, &r, &loose[0]).unwrap();
        assert_eq!((card.suggested_box.as_deref(), card.notes.len()), (Some(home.as_str()), 4));
        assert_eq!(card_of(&v.conn, &r, &loose[4]), None);
    }

    #[test]
    fn v0_49_a_yes_can_go_into_another_box() {
        let (v, ids, _) = sorted_vault(&[0, 40, 90], 4);
        let [mine, other] = [0, 4].map(|n| box_of(&v.conn, &ids[n]).unwrap());
        let (into, _) = yes(&v.conn, (Some(&mine), &ids[..3], &ids[3..4], Some(&other), Some("not used"))).unwrap();
        assert_eq!(into, other);
        assert!(ids[..3].iter().all(|n| box_of(&v.conn, n).as_deref() == Some(other.as_str()) && filed(&v.conn, n)));
        assert!(!filed(&v.conn, &ids[4]), "a note that was there already is as it was");
        assert!(!has_box(&v.conn, &mine).unwrap(), "nothing is left in the box the card was about");
        assert_eq!(count(&v.conn, "collections WHERE name = 'not used'"), 0);
        assert_eq!(box_of(&v.conn, &ids[3]), None);
        assert_eq!(count(&v.conn, "kept_out"), 1, "the one box that is left");
        assert_eq!(count(&v.conn, "unchecked_boxes"), 1, "the user has put notes in the other box");
    }

    #[test]
    fn v0_49_a_yes_to_loose_notes_makes_a_box_under_everything() {
        for name in [Some("Trips"), None] {
            let (v, _, mut r) = sorted_vault(&[0, 40, 90], 4);
            let loose = group_of(&v.conn, &mut r, 60, 4);
            let shown = card_of(&v.conn, &r, &loose[0]).unwrap();
            let floor: f64 = v.conn.query_row("SELECT MAX(canvas_box_y + canvas_box_h) FROM collections", [], |r| r.get(0)).unwrap();
            let (made, _) = yes(&v.conn, (None, &loose[..3], &loose[3..], None, name)).unwrap();
            let (called, y): (String, f64) =
                v.conn.query_row("SELECT name, canvas_box_y FROM collections WHERE id = ?1", [&made], |r| Ok((r.get(0)?, r.get(1)?))).unwrap();
            assert_eq!(called, name.unwrap_or(&shown.name));
            assert!(y >= floor, "{y} is not under {floor}");
            assert!(loose[..3].iter().all(|n| box_of(&v.conn, n).as_deref() == Some(made.as_str())));
            assert_eq!(count(&v.conn, "unchecked_boxes"), 3, "the user made this one");
            sort(&v, &r);
            assert_eq!(box_of(&v.conn, &loose[3]), None);
        }
    }

    #[test]
    fn v0_49_a_refused_group_is_not_asked_about_or_boxed_again() {
        for old_boxes in [true, false] {
            // With other boxes, and with none: a first sort must not bring it back either.
            let (v, ids, mut r) = sorted_vault(&[0, 40, 90], 4);
            for notes in ids.chunks(4).take(if old_boxes { 1 } else { 3 }) {
                let home = box_of(&v.conn, &notes[0]).unwrap();
                no(&v.conn, Some(&home), notes).unwrap();
                assert!(!has_box(&v.conn, &home).unwrap());
            }
            assert_eq!(super::super::no_box_yet(&v.conn).unwrap(), !old_boxes);
            for _ in 0..2 {
                assert!(ids[..4].iter().all(|n| box_of(&v.conn, n).is_none()));
                assert_eq!(card_of(&v.conn, &r, &ids[0]), None);
                sort(&v, &r);
            }
            // With four new notes it is still the same group, with five it is another question.
            group_of(&v.conn, &mut r, 0, 4);
            assert_eq!(card_of(&v.conn, &r, &ids[0]), None);
            add(&v.conn, &mut r, "a fifth", &[(0, 1.0), (700, 0.5)]);
            assert_eq!(card_of(&v.conn, &r, &ids[0]).unwrap().notes.len(), 9);
            sort(&v, &r);
            assert!(box_of(&v.conn, &ids[0]).is_some());
        }
    }

    #[test]
    fn v0_49_a_refused_loose_group_is_not_boxed() {
        let (v, _, mut r) = sorted_vault(&[0, 40, 90], 4);
        let loose = group_of(&v.conn, &mut r, 60, 4);
        let undo = no(&v.conn, None, &loose).unwrap();
        assert_eq!(card_of(&v.conn, &r, &loose[0]), None);
        sort(&v, &r);
        assert!(loose.iter().all(|n| box_of(&v.conn, n).is_none()));
        take_back(&v.conn, undo).unwrap();
        assert!(card_of(&v.conn, &r, &loose[0]).is_some());
        sort(&v, &r);
        assert!(loose.iter().all(|n| box_of(&v.conn, n).is_some()));
    }

    /// Five boxes with places, a shelf, a part, tags, a note in the Trash and one left loose.
    fn lived_in() -> (TestVault, Vec<String>, Readings, Vec<String>) {
        let (v, ids, mut r) = sorted_vault(&[0, 40, 90, 20, 100], 6);
        let homes: Vec<String> = ids.chunks(6).map(|c| box_of(&v.conn, &c[0]).unwrap()).collect();
        let c = &v.conn;
        c.execute("UPDATE collections SET quick_open_rank = 0 WHERE id = ?1", [&homes[0]]).unwrap();
        c.execute("UPDATE collections SET quick_open_rank = 1, suggest_tags = 1 WHERE id = ?1", [&homes[1]]).unwrap();
        c.execute("INSERT INTO collections (id, name, created_by, created_at, part_of, part) VALUES ('part', 'one: part', 'sync', 5, ?1, 'part')", [&homes[0]]).unwrap();
        c.execute("UPDATE objects SET primary_collection_id = 'part' WHERE id IN (?1, ?2)", [&ids[1], &ids[2]]).unwrap();
        c.execute("INSERT INTO note_parts (object_id, box_id, text_hash, part) VALUES (?1, ?2, 'h', 'part')", [&ids[1], &homes[0]]).unwrap();
        c.execute("UPDATE objects SET deleted_at = 5 WHERE id = ?1", [&ids[5]]).unwrap();
        c.execute("INSERT INTO tags (id, name) VALUES ('t', 'kept')", []).unwrap();
        c.execute("INSERT INTO object_tags (object_id, tag_id, source) VALUES (?1, 't', 'user')", [&ids[0]]).unwrap();
        for b in &homes {
            layout_box(c, b).unwrap();
        }
        let loose = group_of(c, &mut r, 60, 4);
        c.execute("INSERT INTO left_loose (object_id, text_hash) VALUES (?1, 'x')", [&loose[3]]).unwrap();
        ensure_inbox(c).unwrap();
        (v, ids, r, loose)
    }

    /// Each kind of answer on a Vault that has some of everything.
    fn every_answer(v: &TestVault, ids: &[String], loose: &[String]) -> Vec<(&'static str, Value)> {
        let home = |n: usize| box_of(&v.conn, &ids[n]);
        let (first, second) = (home(0).unwrap(), home(6).unwrap());
        let more: Vec<String> = ids[..4].iter().chain(loose).cloned().collect();
        let rest = &ids[4..5];
        let was = dump(&v.conn);
        let mut out = Vec::new();
        let mut keep = |what: &'static str, undo: Value| {
            assert_ne!(dump(&v.conn), was, "{what} does something");
            out.push((what, undo.clone()));
            take_back(&v.conn, undo).unwrap();
            assert_same(&dump(&v.conn), &was, what);
        };
        keep("yes", yes(&v.conn, (Some(&first), &more, rest, None, Some("Renamed"))).unwrap().1);
        keep("yes, all unticked but one", yes(&v.conn, (Some(&first), &ids[..1], &more[1..], None, None)).unwrap().1);
        keep("yes into another box", yes(&v.conn, (Some(&first), &more, rest, Some(&second), None)).unwrap().1);
        keep("yes to loose notes", yes(&v.conn, (None, loose, &[], None, Some("Trips"))).unwrap().1);
        keep("yes to loose notes into a box", yes(&v.conn, (None, &loose[..3], &loose[3..], Some(&second), None)).unwrap().1);
        keep("no", no(&v.conn, Some(&first), &more).unwrap());
        keep("no to loose notes", no(&v.conn, None, loose).unwrap());
        out
    }

    #[test]
    fn v0_49_undo_puts_every_row_back_as_it_was() {
        let (v, ids, _, loose) = lived_in();
        assert_eq!(every_answer(&v, &ids, &loose).len(), 7);
    }

    #[test]
    fn v0_49_undoing_twice_or_with_nonsense_does_nothing() {
        let (v, ids, _, loose) = lived_in();
        let was = dump(&v.conn);
        for (what, undo) in every_answer(&v, &ids, &loose) {
            take_back(&v.conn, undo).unwrap();
            assert_same(&dump(&v.conn), &was, what);
        }
        for nonsense in [Value::Null, serde_json::json!({}), serde_json::json!({ "notes": [], "boxes": [], "rows": [], "tagged": [], "tags": [] })] {
            assert!(take_back(&v.conn, nonsense).is_err());
            assert_same(&dump(&v.conn), &was, "nonsense");
        }
    }

    #[test]
    fn v0_49_undo_leaves_alone_what_the_user_did_since() {
        let (v, ids, _, loose) = lived_in();
        let [first, second, third] = [0, 6, 12].map(|n| box_of(&v.conn, &ids[n]).unwrap());
        let place = |id: &str| -> (Option<String>, bool, bool) {
            v.conn.query_row("SELECT primary_collection_id, filed_by_user, pinned FROM objects WHERE id = ?1", [id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?))).unwrap()
        };
        // Yes, then one note is moved on, one pinned, one trashed and the box renamed.
        let (_, undo) = yes(&v.conn, (Some(&first), &ids[..4], &[], None, Some("Answered"))).unwrap();
        assign_to_collection_core(&v.conn, &ids[0], Some(&third)).unwrap();
        v.conn.execute("UPDATE objects SET pinned = 1, box_placed = 1 WHERE id = ?1", [&ids[3]]).unwrap();
        v.conn.execute("UPDATE objects SET deleted_at = 9 WHERE id = ?1", [&ids[1]]).unwrap();
        rename_collection_core(&v.conn, &first, "Mine").unwrap();
        take_back(&v.conn, undo).unwrap();
        assert_eq!(place(&ids[0]), (Some(third.clone()), true, false));
        assert_eq!(place(&ids[3]), (Some(first.clone()), true, true));
        assert_eq!(place(&ids[1]).0.as_deref(), Some("part"), "in the Trash, still where it was");
        assert_eq!(place(&ids[2]), (Some("part".into()), false, false), "the untouched one went back");
        assert_eq!(v.conn.query_row("SELECT name FROM collections WHERE id = ?1", [&first], |r| r.get::<_, String>(0)).unwrap(), "Mine");
        assert_eq!(count(&v.conn, &format!("unchecked_boxes WHERE collection_id = '{first}'")), 0, "the user holds a note there");

        // No, then one of the notes is filed elsewhere: the box comes back without it.
        let refused = box_of(&v.conn, &ids[18]).unwrap();
        let undo = no(&v.conn, Some(&refused), &ids[18..24]).unwrap();
        assign_to_collection_core(&v.conn, &ids[18], Some(&second)).unwrap();
        take_back(&v.conn, undo).unwrap();
        assert_eq!(place(&ids[18]), (Some(second.clone()), true, false));
        assert!(ids[19..24].iter().all(|n| place(n) == (Some(refused.clone()), false, false)));
        assert_eq!(count(&v.conn, "refused_groups"), 0);

        // Yes to a new box, then the user files another note in it: the box stays, for that note.
        let (made, undo) = yes(&v.conn, (None, &loose[..3], &[], None, Some("Trips"))).unwrap();
        assign_to_collection_core(&v.conn, &ids[12], Some(&made)).unwrap();
        take_back(&v.conn, undo).unwrap();
        assert_eq!(place(&ids[12]), (Some(made), true, false));
        assert!(loose[..3].iter().all(|n| place(n) == (None, false, false)));
    }

    #[test]
    fn v0_49_undo_after_the_organiser_sorted_again_still_undoes() {
        let (v, _, mut r) = sorted_vault(&[0, 40, 90], 4);
        let loose = group_of(&v.conn, &mut r, 60, 4);
        let (made, undo) = yes(&v.conn, (None, &loose, &[], None, Some("Trips"))).unwrap();
        // The next sort files one more note there.
        let more = add(&v.conn, &mut r, "one more", &[(60, 1.0), (700, 0.4)]);
        sort(&v, &r);
        assert_eq!(box_of(&v.conn, &more), Some(made.clone()));
        take_back(&v.conn, undo).unwrap();
        assert!(!has_box(&v.conn, &made).unwrap());
        assert!(loose.iter().chain([&more]).all(|n| box_of(&v.conn, n).is_none()));
    }

    #[test]
    fn v0_49_an_answer_that_fails_changes_nothing() {
        let (v, ids, _, loose) = lived_in();
        let first = box_of(&v.conn, &ids[0]).unwrap();
        v.conn.execute("DELETE FROM unchecked_boxes WHERE collection_id = ?1", [&first]).unwrap();
        let was = dump(&v.conn);
        let gone = vec!["no such note".to_string()];
        assert!(yes(&v.conn, (Some(&first), &ids[..3], &[], Some("no such box"), None)).is_err());
        assert!(yes(&v.conn, (Some(&first), &gone, &ids[..3], None, None)).is_err(), "nothing ticked");
        assert!(yes(&v.conn, (None, &loose[..2], &[], None, Some(" "))).is_err(), "a box without a name");
        assert!(no(&v.conn, Some(&first), &ids[..3]).is_err(), "the user has answered for this box");
        assert!(no(&v.conn, None, &gone).is_err());
        // It fails at the very end, after all the rest is written.
        let late = recorded(&v.conn, || answer(&v.conn, Some(&first), &ids[..3], &ids[3..4], None, None).and_then(|_| Err::<(), _>("late".to_string())));
        assert!(late.is_err());
        assert_same(&dump(&v.conn), &was, "failed answers");
    }

    #[test]
    fn v0_49_an_answer_leaves_alone_what_the_user_filed_since_the_card_was_drawn() {
        let (v, ids, _) = sorted_vault(&[0, 40, 90], 4);
        let [first, second] = [0, 4].map(|n| box_of(&v.conn, &ids[n]).unwrap());
        assign_to_collection_core(&v.conn, &ids[0], Some(&second)).unwrap();
        assign_to_collection_core(&v.conn, &ids[3], Some(&second)).unwrap();
        yes(&v.conn, (Some(&first), &ids[..3], &ids[3..4], None, None)).unwrap();
        for n in [0, 3] {
            assert_eq!(box_of(&v.conn, &ids[n]).as_deref(), Some(second.as_str()));
        }
        assert_eq!(count(&v.conn, "kept_out"), 0);
    }

    #[test]
    fn v0_49_every_answer_and_every_undo_starts_a_sort() {
        let (v, ids, _, loose) = lived_in();
        let first = box_of(&v.conn, &ids[0]).unwrap();
        let events = |what: &str, n: i64| {
            assert!(count(&v.conn, "organiser_events") > 0, "{what} {n}");
            v.conn.execute("DELETE FROM organiser_events", []).unwrap();
        };
        events("the sort itself", 0);
        let asked: [(&str, &dyn Fn() -> Value); 3] = [
            ("yes", &|| yes(&v.conn, (Some(&first), &ids[..3], &[], None, None)).unwrap().1),
            ("no", &|| no(&v.conn, Some(&first), &ids[..5]).unwrap()),
            // Moves nothing: only the memory of it is new.
            ("no to loose notes", &|| no(&v.conn, None, &loose).unwrap()),
        ];
        for (what, ask) in asked {
            let undo = ask();
            events(what, 1);
            take_back(&v.conn, undo).unwrap();
            events(what, 2);
        }
    }
}
