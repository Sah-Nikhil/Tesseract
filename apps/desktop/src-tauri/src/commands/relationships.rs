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
#[tauri::command]
pub fn create_relationship(
    state: State<AppState>,
    from: String,
    to: String,
    r#type: String,
    origin: String,
) -> Result<Relationship, String> {
    conn!(state, c => {
        let existing: Option<String> = c
            .query_row(
                "SELECT id FROM relationships WHERE from_object_id = ?1 AND to_object_id = ?2 AND type = ?3",
                params![from, to, r#type],
                |r| r.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?;

        let id = match existing {
            Some(id) => id,
            None => {
                let id = Uuid::now_v7().to_string();
                c.execute(
                    "INSERT INTO relationships (id, from_object_id, to_object_id, type, origin, created_at) \
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                    params![id, from, to, r#type, origin, now_ms()],
                )
                .map_err(|e| e.to_string())?;
                id
            }
        };
        fetch_relationship(c, &id)
    })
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
pub(crate) fn update_relationship_type_core(conn: &Connection, id: &str, ty: &str) -> Result<(), String> {
    conn.execute(
        "UPDATE relationships SET type = ?1, \
           origin = CASE WHEN origin = 'manual_wikilink' AND ?1 <> type THEN 'manual_picker' ELSE origin END \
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
/// existing `manual_wikilink` edges — insert missing, delete removed. One transaction,
/// idempotent, so interleaved autosaves converge.
pub(crate) fn reconcile_wikilinks_core(
    conn: &Connection,
    note_id: &str,
    target_ids: &[String],
) -> Result<(), String> {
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
) -> Result<(), String> {
    conn!(state, c => { reconcile_wikilinks_core(c, &note_id, &target_ids) })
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
