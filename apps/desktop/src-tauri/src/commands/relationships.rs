use crate::commands::objects::now_ms;
use crate::models::{Relationship, RelationshipList, RelationshipPeer};
use crate::vault::AppState;
use rusqlite::{params, Connection, OptionalExtension, Row};
use tauri::State;
use uuid::Uuid;

macro_rules! conn {
    ($state:expr, $c:ident => $body:block) => {{
        let guard = $state.db.lock().unwrap();
        let $c = guard.as_ref().ok_or("vault not initialized")?;
        $body
    }};
}

fn row_to_relationship(row: &Row) -> rusqlite::Result<Relationship> {
    Ok(Relationship {
        id: row.get(0)?,
        from_object_id: row.get(1)?,
        to_object_id: row.get(2)?,
        r#type: row.get(3)?,
        origin: row.get(4)?,
        created_at: row.get(5)?,
        peer: RelationshipPeer {
            id: row.get(6)?,
            title: row.get(7)?,
            ai_title: row.get(8)?,
            r#type: row.get(9)?,
        },
    })
}

/// Create an edge (D5: `UNIQUE(from_object_id, to_object_id, type)` makes the second
/// mechanism's write a no-op). Returns the existing row on conflict rather than erroring,
/// since "same edge via a second mechanism" is expected, not exceptional.
///
/// v0.42: both ends must be live, and different, at the moment of the write. The picker's
/// list can be older than a trash on the phone or in another view, and an edge to a trashed
/// Object is hidden from every screen, so it would look as if the save had been lost.
pub(crate) fn create_relationship_core(
    conn: &Connection,
    from: &str,
    to: &str,
    ty: &str,
    origin: &str,
) -> Result<Relationship, String> {
    if from == to {
        return Err("An Object can't be linked to itself.".to_string());
    }
    crate::db::in_savepoint(conn, || {
        for id in [from, to] {
            let live: bool = conn
                .query_row(
                    "SELECT EXISTS(SELECT 1 FROM objects WHERE id = ?1 AND deleted_at IS NULL)",
                    [id],
                    |r| r.get(0),
                )
                .map_err(|e| e.to_string())?;
            if !live {
                return Err("One of these Objects is in the Trash or no longer exists.".to_string());
            }
        }
        let existing: Option<String> = conn
            .query_row(
                "SELECT id FROM relationships WHERE from_object_id = ?1 AND to_object_id = ?2 AND type = ?3",
                params![from, to, ty],
                |r| r.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?;

        let id = match existing {
            Some(id) => id,
            None => {
                let id = Uuid::now_v7().to_string();
                conn.execute(
                    "INSERT INTO relationships (id, from_object_id, to_object_id, type, origin, created_at) \
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                    params![id, from, to, ty, origin, now_ms()],
                )
                .map_err(|e| e.to_string())?;
                id
            }
        };
        fetch_relationship(conn, &id)
    })
}

#[tauri::command]
pub fn create_relationship(
    state: State<AppState>,
    from: String,
    to: String,
    r#type: String,
    origin: String,
) -> Result<Relationship, String> {
    conn!(state, c => { create_relationship_core(c, &from, &to, &r#type, &origin) })
}

#[tauri::command]
pub fn delete_relationship(state: State<AppState>, id: String) -> Result<(), String> {
    conn!(state, c => {
        c.execute("DELETE FROM relationships WHERE id = ?1", [&id])
            .map_err(|e| e.to_string())?;
        Ok(())
    })
}

/// D7: retype an edge after creation (picker chooses type up front; the Inspector is
/// the precision tool for changing it later).
///
/// v0.31.1: retyping a `manual_wikilink` edge makes it hand-set (`manual_picker`).
/// `reconcile_wikilinks_core` owns only `relatedTo` wikilink edges, so a retyped one used
/// to look missing to the next autosave, which added a second, `relatedTo` edge beside
/// it. Now the retyped edge is the user's, like a picker link: the chip no longer adds
/// or removes it.
///
/// v0.44: a found Relationship's word and direction described the old type, so a new type drops
/// them and the Inbox shows the type's own.
pub(crate) fn update_relationship_type_core(conn: &Connection, id: &str, ty: &str) -> Result<(), String> {
    conn.execute(
        "UPDATE relationships SET type = ?1, \
           origin = CASE WHEN origin = 'manual_wikilink' AND ?1 <> type THEN 'manual_picker' ELSE origin END, \
           kind = CASE WHEN ?1 <> type THEN NULL ELSE kind END, \
           one_way = CASE WHEN ?1 <> type THEN NULL ELSE one_way END \
         WHERE id = ?2",
        params![ty, id],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub fn update_relationship_type(
    state: State<AppState>,
    id: String,
    r#type: String,
) -> Result<(), String> {
    conn!(state, c => { update_relationship_type_core(c, &id, &r#type) })
}

/// Peer is always the `to` side here — this is used right after creating an edge,
/// where the caller already knows the `from` side.
fn fetch_relationship(c: &Connection, id: &str) -> Result<Relationship, String> {
    c.query_row(
        "SELECT r.id, r.from_object_id, r.to_object_id, r.type, r.origin, r.created_at, \
         o.id, o.title, o.ai_title, o.type \
         FROM relationships r JOIN objects o ON o.id = r.to_object_id \
         WHERE r.id = ?1",
        [id],
        row_to_relationship,
    )
    .map_err(|e| e.to_string())
}

/// v0.11 D11 amendment: shared by the desktop IPC command and the read-only
/// `GET /objects/:id/relationships` (added past v0.10's original contract — mobile
/// renders backlinks read-only in v0.11, no relationship editing — see
/// docs/records/KNOWN_ISSUES.md §v0.10/§v0.11). Outgoing + incoming edges, joined with the peer
/// Object's summary (title/ai_title/type), excluding trashed peers.
pub(crate) fn list_relationships_core(conn: &Connection, object_id: &str) -> Result<RelationshipList, String> {
    let mut out_stmt = conn
        .prepare(
            "SELECT r.id, r.from_object_id, r.to_object_id, r.type, r.origin, r.created_at, \
             o.id, o.title, o.ai_title, o.type \
             FROM relationships r JOIN objects o ON o.id = r.to_object_id \
             WHERE r.from_object_id = ?1 AND o.deleted_at IS NULL",
        )
        .map_err(|e| e.to_string())?;
    let outgoing = out_stmt
        .query_map([object_id], row_to_relationship)
        .map_err(|e| e.to_string())?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|e| e.to_string())?;

    let mut in_stmt = conn
        .prepare(
            "SELECT r.id, r.from_object_id, r.to_object_id, r.type, r.origin, r.created_at, \
             o.id, o.title, o.ai_title, o.type \
             FROM relationships r JOIN objects o ON o.id = r.from_object_id \
             WHERE r.to_object_id = ?1 AND o.deleted_at IS NULL",
        )
        .map_err(|e| e.to_string())?;
    let incoming = in_stmt
        .query_map([object_id], row_to_relationship)
        .map_err(|e| e.to_string())?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|e| e.to_string())?;

    Ok(RelationshipList { outgoing, incoming })
}

#[tauri::command]
pub fn list_relationships(
    state: State<AppState>,
    object_id: String,
) -> Result<RelationshipList, String> {
    conn!(state, c => { list_relationships_core(c, &object_id) })
}

/// D2: after each autosave, diff the note's `wikilink` node targets against its
/// existing `manual_wikilink` edges — insert missing, delete removed. Idempotent, so
/// interleaved autosaves converge.
///
/// v0.35 final review (F4): one savepoint (until then it was claimed, never opened: a
/// failed insert left the earlier inserts in and the removals undone), and targets that
/// aren't Objects any more (purged, or never were) and the note itself are skipped
/// rather than failing the whole pass on `relationships`' foreign key. A restored
/// markdown version can link to a Note purged since; its other links must still land.
pub(crate) fn reconcile_wikilinks_core(
    conn: &Connection,
    note_id: &str,
    target_ids: &[String],
) -> Result<(), String> {
    crate::db::in_savepoint(conn, || {
        let mut live: Vec<String> = Vec::new();
        for t in target_ids {
            if t == note_id || live.contains(t) {
                continue;
            }
            let exists: bool = conn
                .query_row("SELECT EXISTS(SELECT 1 FROM objects WHERE id = ?1)", [t], |r| r.get(0))
                .map_err(|e| e.to_string())?;
            if exists {
                live.push(t.clone());
            }
        }
        reconcile_live_targets(conn, note_id, &live)
    })
}

/// What `reconcile_wikilinks_if_current` did.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Reconciled {
    Applied,
    /// The stored body is no longer the one the targets were parsed from: nothing changed.
    Stale,
}

/// v0.35 round-5 re-check (R5-5): `reconcile_wikilinks_core`, only if the Note's stored body
/// is still the one the caller parsed the targets from (`expected_content` and
/// `expected_format`, compared exactly), checked in the same savepoint and under the same
/// database lock as the diff. Targets parsed from a body that has since been replaced — a
/// slow event handler, a desktop save, another restore, a markdown body replaced by a Tiptap
/// one — would otherwise overwrite the newer body's edges with stale ones.
pub(crate) fn reconcile_wikilinks_if_current(
    conn: &Connection,
    note_id: &str,
    target_ids: &[String],
    expected_content: Option<&str>,
    expected_format: &str,
) -> Result<Reconciled, String> {
    crate::db::in_savepoint(conn, || {
        let stored: Option<(Option<String>, String)> = conn
            .query_row("SELECT content, content_format FROM objects WHERE id = ?1", [note_id], |r| {
                Ok((r.get(0)?, r.get(1)?))
            })
            .optional()
            .map_err(|e| e.to_string())?;
        let current = matches!(&stored, Some((content, format))
            if content.as_deref() == expected_content && format == expected_format);
        if !current {
            return Ok(Reconciled::Stale);
        }
        reconcile_wikilinks_core(conn, note_id, target_ids)?;
        Ok(Reconciled::Applied)
    })
}

/// v0.35 Amendment 3: put a Note on the pending link-reconcile list (or move its time on).
/// Called inside the transaction of a body change Rust can't reconcile itself — a markdown
/// restore, a phone edit of a markdown Note — so the body and its "links are stale" mark
/// commit together or not at all.
pub(crate) fn queue_link_reconcile(conn: &Connection, note_id: &str, now: i64) -> rusqlite::Result<()> {
    conn.execute(
        "INSERT INTO pending_link_reconciles (object_id, queued_at) VALUES (?1, ?2) \
         ON CONFLICT(object_id) DO UPDATE SET queued_at = excluded.queued_at",
        params![note_id, now],
    )?;
    Ok(())
}

/// Queue the Note if its stored body is markdown (the only format Rust leaves to the editor's
/// parser). Returns whether it queued.
pub(crate) fn queue_if_markdown(conn: &Connection, note_id: &str, now: i64) -> rusqlite::Result<bool> {
    let format: Option<String> = conn
        .query_row(
            "SELECT content_format FROM objects WHERE id = ?1 AND type = 'note'",
            [note_id],
            |r| r.get(0),
        )
        .optional()?;
    if format.as_deref() == Some("markdown") {
        queue_link_reconcile(conn, note_id, now)?;
        return Ok(true);
    }
    Ok(false)
}

/// Queue any Note whose desktop body changed, including Tiptap notes.
pub(crate) fn queue_if_note(conn: &Connection, note_id: &str, now: i64) -> rusqlite::Result<bool> {
    let is_note: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM objects WHERE id = ?1 AND type = 'note')",
        [note_id],
        |r| r.get(0),
    )?;
    if is_note {
        queue_link_reconcile(conn, note_id, now)?;
    }
    Ok(is_note)
}

pub(crate) fn list_pending_link_reconciles_core(conn: &Connection) -> Result<Vec<String>, String> {
    let mut stmt = conn
        .prepare("SELECT object_id FROM pending_link_reconciles ORDER BY queued_at, object_id")
        .map_err(|e| e.to_string())?;
    let rows = stmt.query_map([], |r| r.get::<_, String>(0)).map_err(|e| e.to_string())?;
    rows.collect::<rusqlite::Result<Vec<_>>>().map_err(|e| e.to_string())
}

/// The drain's step for one Note: `reconcile_wikilinks_if_current`, and — in the same
/// savepoint — remove the Note from the pending list only if that reconcile applied against
/// the current body. "Stale" keeps the row; the desktop reads the body again and retries.
pub(crate) fn reconcile_pending_links_core(
    conn: &Connection,
    note_id: &str,
    target_ids: &[String],
    expected_content: Option<&str>,
    expected_format: &str,
) -> Result<Reconciled, String> {
    crate::db::in_savepoint(conn, || {
        let outcome = reconcile_wikilinks_if_current(conn, note_id, target_ids, expected_content, expected_format)?;
        if outcome == Reconciled::Applied {
            conn.execute("DELETE FROM pending_link_reconciles WHERE object_id = ?1", [note_id])
                .map_err(|e| e.to_string())?;
        }
        Ok(outcome)
    })
}

fn reconcile_live_targets(conn: &Connection, note_id: &str, target_ids: &[String]) -> Result<(), String> {
    let mut stmt = conn
        .prepare(
            "SELECT to_object_id FROM relationships \
             WHERE from_object_id = ?1 AND type = 'relatedTo' AND origin = 'manual_wikilink'",
        )
        .map_err(|e| e.to_string())?;
    let existing: Vec<String> = stmt
        .query_map([note_id], |r| r.get::<_, String>(0))
        .map_err(|e| e.to_string())?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|e| e.to_string())?;
    drop(stmt);

    // v0.31.1: a chip adds its edge only if the note links to that target in no way
    // at all — a retyped (hand-set) edge, a picker link or an Insight link already
    // stands for it, and a second edge beside it was the duplicate.
    let linked = |target: &str| -> Result<bool, String> {
        conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM relationships WHERE from_object_id = ?1 AND to_object_id = ?2)",
            params![note_id, target],
            |r| r.get(0),
        )
        .map_err(|e| e.to_string())
    };
    for target in target_ids {
        if !existing.contains(target) && !linked(target)? {
            let id = Uuid::now_v7().to_string();
            conn.execute(
                "INSERT OR IGNORE INTO relationships \
                 (id, from_object_id, to_object_id, type, origin, created_at) \
                 VALUES (?1, ?2, ?3, 'relatedTo', 'manual_wikilink', ?4)",
                params![id, note_id, target, now_ms()],
            )
            .map_err(|e| e.to_string())?;
        }
    }
    for target in &existing {
        if !target_ids.contains(target) {
            conn.execute(
                "DELETE FROM relationships \
                 WHERE from_object_id = ?1 AND to_object_id = ?2 \
                 AND type = 'relatedTo' AND origin = 'manual_wikilink'",
                params![note_id, target],
            )
            .map_err(|e| e.to_string())?;
        }
    }
    Ok(())
}

#[tauri::command]
pub fn reconcile_wikilinks(
    state: State<AppState>,
    note_id: String,
    target_ids: Vec<String>,
    expected_content: Option<String>,
    expected_format: String,
) -> Result<Reconciled, String> {
    // R5-5: every caller says which body it parsed (the editor: the body it just saved; a
    // restore: the restored body), so stale targets can't overwrite a newer body's edges.
    conn!(state, c => {
        reconcile_wikilinks_if_current(c, &note_id, &target_ids, expected_content.as_deref(), &expected_format)
    })
}

/// v0.35 Amendment 3: the Notes whose wikilinks the desktop still has to reconcile.
#[tauri::command]
pub fn list_pending_link_reconciles(state: State<AppState>) -> Result<Vec<String>, String> {
    conn!(state, c => { list_pending_link_reconciles_core(c) })
}

/// v0.35 Amendment 3: reconcile a pending Note's links and clear it, only if `expected_*` is
/// still its stored body ("applied"); otherwise change nothing and keep it ("stale").
#[tauri::command]
pub fn reconcile_pending_links(
    state: State<AppState>,
    note_id: String,
    target_ids: Vec<String>,
    expected_content: Option<String>,
    expected_format: String,
) -> Result<Reconciled, String> {
    conn!(state, c => {
        reconcile_pending_links_core(c, &note_id, &target_ids, expected_content.as_deref(), &expected_format)
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::{make_object, TestVault};

    fn edges(v: &TestVault, from: &str) -> Vec<(String, String)> {
        let mut stmt = v
            .conn
            .prepare("SELECT type, origin FROM relationships WHERE from_object_id = ?1 ORDER BY type")
            .unwrap();
        stmt.query_map([from], |r| Ok((r.get(0)?, r.get(1)?)))
            .unwrap()
            .map(|r| r.unwrap())
            .collect()
    }

    fn relationship_count(v: &TestVault) -> i64 {
        v.conn.query_row("SELECT COUNT(*) FROM relationships", [], |r| r.get(0)).unwrap()
    }

    /// v0.42: a trashed, missing or identical endpoint is refused and writes nothing, on
    /// either side, even when the same edge is already stored.
    #[test]
    fn v0_42_create_relationship_needs_two_live_objects() {
        let v = TestVault::new();
        let a = make_object(&v.conn, "note", "A");
        let b = make_object(&v.conn, "note", "B");
        let trashed = make_object(&v.conn, "note", "Trashed");
        create_relationship_core(&v.conn, &a, &trashed, "blocks", "manual_picker").unwrap();
        v.conn.execute("UPDATE objects SET deleted_at = 1 WHERE id = ?1", [&trashed]).unwrap();

        for (from, to) in [(&a, &trashed), (&trashed, &a)] {
            for ty in ["blocks", "relatedTo"] {
                assert!(create_relationship_core(&v.conn, from, to, ty, "manual_picker").is_err());
            }
        }
        let missing = "gone".to_string();
        for (from, to) in [(&a, &missing), (&missing, &a), (&a, &a)] {
            assert!(create_relationship_core(&v.conn, from, to, "relatedTo", "manual_picker").is_err());
        }
        assert_eq!(relationship_count(&v), 1, "a refused link must leave no row");

        create_relationship_core(&v.conn, &a, &b, "relatedTo", "manual_picker").unwrap();
        assert_eq!(relationship_count(&v), 2);
    }

    /// v0.42: a repeat returns the stored row with the origin it was first made with; the
    /// reverse direction and another type are Relationships of their own.
    #[test]
    fn v0_42_a_repeated_link_keeps_its_first_origin() {
        let v = TestVault::new();
        let a = make_object(&v.conn, "note", "A");
        let b = make_object(&v.conn, "note", "B");
        let first = create_relationship_core(&v.conn, &a, &b, "relatedTo", "ai_insight").unwrap();
        let again = create_relationship_core(&v.conn, &a, &b, "relatedTo", "manual_picker").unwrap();
        assert_eq!((again.id, again.origin.as_str()), (first.id, "ai_insight"));
        assert_eq!(relationship_count(&v), 1);

        create_relationship_core(&v.conn, &b, &a, "relatedTo", "manual_picker").unwrap();
        create_relationship_core(&v.conn, &a, &b, "partOf", "manual_picker").unwrap();
        assert_eq!(relationship_count(&v), 3);
    }

    /// v0.31.1: retype a chip's edge, autosave again: still one edge, the retyped one.
    /// Then remove the chip: the retyped (now hand-set) edge stays.
    #[test]
    fn v0_31_1_retyping_a_wikilink_edge_leaves_one_link() {
        let v = TestVault::new();
        let note = make_object(&v.conn, "note", "N");
        let peer = make_object(&v.conn, "note", "peer");
        reconcile_wikilinks_core(&v.conn, &note, &[peer.clone()]).unwrap();
        let id: String = v
            .conn
            .query_row("SELECT id FROM relationships WHERE from_object_id = ?1", [&note], |r| r.get(0))
            .unwrap();

        update_relationship_type_core(&v.conn, &id, "partOf").unwrap();
        reconcile_wikilinks_core(&v.conn, &note, &[peer.clone()]).unwrap();
        assert_eq!(edges(&v, &note), vec![("partOf".into(), "manual_picker".into())]);

        reconcile_wikilinks_core(&v.conn, &note, &[]).unwrap();
        assert_eq!(edges(&v, &note), vec![("partOf".into(), "manual_picker".into())]);
    }

    /// v0.31.1: an Obsidian frontmatter link (`partOf`, `manual_wikilink`, no chip in the
    /// body) is not touched by an edit that has no chips.
    #[test]
    fn v0_31_1_frontmatter_part_of_links_survive_an_edit() {
        let v = TestVault::new();
        let note = make_object(&v.conn, "note", "N");
        let group = make_object(&v.conn, "note", "group");
        v.conn
            .execute(
                "INSERT INTO relationships (id, from_object_id, to_object_id, type, origin, created_at) \
                 VALUES ('fm', ?1, ?2, 'partOf', 'manual_wikilink', 0)",
                params![note, group],
            )
            .unwrap();
        reconcile_wikilinks_core(&v.conn, &note, &[]).unwrap();
        assert_eq!(edges(&v, &note), vec![("partOf".into(), "manual_wikilink".into())]);
    }

    /// v0.11 D11: `list_relationships_core` backs both the desktop IPC command and
    /// the read-only `GET /objects/:id/relationships` — outgoing/incoming split,
    /// trashed peers excluded.
    #[test]
    fn v0_11_list_relationships_core_splits_outgoing_incoming_and_excludes_trashed() {
        let v = TestVault::new();
        let a = make_object(&v.conn, "note", "A");
        let b = make_object(&v.conn, "note", "B");
        let trashed = make_object(&v.conn, "note", "Trashed peer");
        v.conn
            .execute("UPDATE objects SET deleted_at = 1 WHERE id = ?1", [&trashed])
            .unwrap();

        v.conn
            .execute(
                "INSERT INTO relationships (id, from_object_id, to_object_id, type, origin, created_at) \
                 VALUES ('r1', ?1, ?2, 'relatedTo', 'manual_picker', 0)",
                params![a, b],
            )
            .unwrap();
        v.conn
            .execute(
                "INSERT INTO relationships (id, from_object_id, to_object_id, type, origin, created_at) \
                 VALUES ('r2', ?1, ?2, 'relatedTo', 'manual_picker', 0)",
                params![b, a],
            )
            .unwrap();
        v.conn
            .execute(
                "INSERT INTO relationships (id, from_object_id, to_object_id, type, origin, created_at) \
                 VALUES ('r3', ?1, ?2, 'relatedTo', 'manual_picker', 0)",
                params![a, trashed],
            )
            .unwrap();

        let list = list_relationships_core(&v.conn, &a).unwrap();
        assert_eq!(list.outgoing.len(), 1, "trashed peer's edge must be excluded from outgoing");
        assert_eq!(list.outgoing[0].id, "r1");
        assert_eq!(list.incoming.len(), 1);
        assert_eq!(list.incoming[0].id, "r2");
    }

    fn outgoing_wikilinks(conn: &Connection, note_id: &str) -> Vec<String> {
        let mut stmt = conn
            .prepare(
                "SELECT to_object_id FROM relationships \
                 WHERE from_object_id = ?1 AND type = 'relatedTo' AND origin = 'manual_wikilink' \
                 ORDER BY to_object_id",
            )
            .unwrap();
        let mut out: Vec<String> =
            stmt.query_map([note_id], |r| r.get::<_, String>(0)).unwrap().map(|r| r.unwrap()).collect();
        out.sort();
        out
    }

    #[test]
    fn v0_6_reconcile_inserts_missing_edges() {
        let v = TestVault::new();
        let note = make_object(&v.conn, "note", "N");
        let a = make_object(&v.conn, "note", "A");
        let b = make_object(&v.conn, "note", "B");

        reconcile_wikilinks_core(&v.conn, &note, &[a.clone(), b.clone()]).unwrap();

        assert_eq!(outgoing_wikilinks(&v.conn, &note), {
            let mut expected = vec![a, b];
            expected.sort();
            expected
        });
    }

    #[test]
    fn v0_6_reconcile_deletes_removed_edges() {
        let v = TestVault::new();
        let note = make_object(&v.conn, "note", "N");
        let a = make_object(&v.conn, "note", "A");
        let b = make_object(&v.conn, "note", "B");

        reconcile_wikilinks_core(&v.conn, &note, &[a.clone(), b.clone()]).unwrap();
        reconcile_wikilinks_core(&v.conn, &note, &[a.clone()]).unwrap();

        assert_eq!(outgoing_wikilinks(&v.conn, &note), vec![a]);
    }

    #[test]
    fn v0_6_reconcile_idempotent() {
        let v = TestVault::new();
        let note = make_object(&v.conn, "note", "N");
        let a = make_object(&v.conn, "note", "A");

        reconcile_wikilinks_core(&v.conn, &note, &[a.clone()]).unwrap();
        reconcile_wikilinks_core(&v.conn, &note, &[a.clone()]).unwrap();
        reconcile_wikilinks_core(&v.conn, &note, &[a.clone()]).unwrap();

        assert_eq!(outgoing_wikilinks(&v.conn, &note), vec![a]);
    }

    #[test]
    fn v0_6_reconcile_preserves_non_wikilink_origin_edges() {
        let v = TestVault::new();
        let note = make_object(&v.conn, "note", "N");
        let peer = make_object(&v.conn, "note", "peer");

        // A sync-origin edge to the same peer, created outside reconcile's scope.
        v.conn
            .execute(
                "INSERT INTO relationships (id, from_object_id, to_object_id, type, origin, created_at) \
                 VALUES ('rel1', ?1, ?2, 'relatedTo', 'ai_insight', 0)",
                params![note, peer],
            )
            .unwrap();

        // reconcile with an empty target list — should not touch the ai_insight edge.
        reconcile_wikilinks_core(&v.conn, &note, &[]).unwrap();

        let count: i64 = v
            .conn
            .query_row("SELECT COUNT(*) FROM relationships WHERE id = 'rel1'", [], |r| r.get(0))
            .unwrap();
        assert_eq!(count, 1, "reconcile must only touch manual_wikilink-origin edges");
    }

    #[test]
    fn v0_6_relationship_unique_index_dedupes() {
        let v = TestVault::new();
        let a = make_object(&v.conn, "note", "A");
        let b = make_object(&v.conn, "note", "B");

        for _ in 0..2 {
            v.conn
                .execute(
                    "INSERT OR IGNORE INTO relationships (id, from_object_id, to_object_id, type, origin, created_at) \
                     VALUES (?1, ?2, ?3, 'relatedTo', 'manual_picker', 0)",
                    params![uuid::Uuid::now_v7().to_string(), a, b],
                )
                .unwrap();
        }
        let count: i64 = v
            .conn
            .query_row("SELECT COUNT(*) FROM relationships WHERE from_object_id = ?1 AND to_object_id = ?2", [&a, &b], |r| {
                r.get(0)
            })
            .unwrap();
        assert_eq!(count, 1, "UNIQUE(from,to,type) should dedupe a repeat edge");
    }
}
