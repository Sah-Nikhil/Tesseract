//! Approve/dismiss (v0.7 §5.2). This module — plus `insights::scan`'s single
//! `insert_insight` — is the entirety of what's allowed to touch `insights.status`;
//! approving is the *only* path from here to `relationships`/`object_tags`/`tags`/
//! `objects` (ADR-0003 made mechanical, D2).

use crate::commands::objects::now_ms;
use crate::models::{ApproveOptions, Insight};
use crate::vault::AppState;
use rusqlite::{params, Connection, OptionalExtension, Transaction};
use tauri::State;
use uuid::Uuid;

macro_rules! conn {
    ($state:expr, $c:ident => $body:block) => {{
        let guard = $state.db.lock().unwrap();
        let $c = guard.as_ref().ok_or("vault not initialized")?;
        $body
    }};
}

/// v0.10 D11: shared by the desktop IPC command and `GET /insights?status=pending`
/// (the only status the API contract exposes, matching the IPC command's own scope).
pub(crate) fn list_pending_core(conn: &Connection) -> Result<Vec<Insight>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT id, kind, payload, dedupe_key, status, created_at FROM insights \
             WHERE status = 'pending' ORDER BY created_at DESC",
        )
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, String>(3)?,
                r.get::<_, String>(4)?,
                r.get::<_, i64>(5)?,
            ))
        })
        .map_err(|e| e.to_string())?;
    let mut out = Vec::new();
    for row in rows {
        let (id, kind, payload_text, dedupe_key, status, created_at) = row.map_err(|e| e.to_string())?;
        let payload = serde_json::from_str(&payload_text).map_err(|e| e.to_string())?;
        out.push(Insight { id, kind, payload, dedupe_key, status, created_at });
    }
    Ok(out)
}

#[tauri::command]
pub fn list_insights(state: State<AppState>) -> Result<Vec<Insight>, String> {
    conn!(state, c => { list_pending_core(c) })
}

#[tauri::command]
pub fn pending_insights_count(state: State<AppState>) -> Result<i64, String> {
    conn!(state, c => {
        c.query_row("SELECT COUNT(*) FROM insights WHERE status = 'pending'", [], |r| r.get(0))
            .map_err(|e| e.to_string())
    })
}

/// v0.10 D11: shared by the desktop IPC command and `POST /insights/:id/dismiss`.
pub(crate) fn dismiss_core(conn: &Connection, id: &str) -> Result<(), String> {
    conn.execute("UPDATE insights SET status = 'dismissed' WHERE id = ?1", [id])
        .map_err(|e| e.to_string())?;
    Ok(())
}

/// D3: dismiss is cheap and reversible-by-not-mattering — status flip, nothing else.
#[tauri::command]
pub fn dismiss_insight(state: State<AppState>, id: String) -> Result<(), String> {
    conn!(state, c => { dismiss_core(c, &id) })
}

/// v0.10 D11: shared by the desktop IPC command and `POST /insights/:id/approve` —
/// takes `&mut Connection` directly (rather than a Tauri `State`) so the HTTP
/// handler, which already holds the lock guard, can call it without a second lock.
/// Apply the insight's action and mark it approved, in one transaction (§5.2: never
/// approved-but-unapplied).
pub(crate) fn approve_core(
    conn: &mut Connection,
    id: &str,
    options: &ApproveOptions,
) -> Result<(), String> {
    let (kind, payload_text, status): (String, String, String) = conn
        .query_row(
            "SELECT kind, payload, status FROM insights WHERE id = ?1",
            [id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .map_err(|e| e.to_string())?;
    if status != "pending" {
        return Err("insight is not pending".to_string());
    }
    let payload: serde_json::Value = serde_json::from_str(&payload_text).map_err(|e| e.to_string())?;

    let tx = conn.transaction().map_err(|e| e.to_string())?;
    match kind.as_str() {
        "duplicate" => apply_duplicate(&tx, &payload, options)?,
        "relationship_suggestion" => apply_relationship_suggestion(&tx, &payload, options)?,
        "tag_duplicate" => apply_tag_duplicate(&tx, &payload, options)?,
        "import_placement" => apply_import_placement(&tx, &payload)?,
        other => return Err(format!("unsupported insight kind: {other}")),
    }
    tx.execute("UPDATE insights SET status = 'approved' WHERE id = ?1", [id])
        .map_err(|e| e.to_string())?;
    tx.commit().map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub fn approve_insight(
    state: State<AppState>,
    id: String,
    options: ApproveOptions,
) -> Result<(), String> {
    let mut guard = state.db.lock().unwrap();
    let conn = guard.as_mut().ok_or("vault not initialized")?;
    approve_core(conn, &id, &options)
}

fn pair_from_payload(payload: &serde_json::Value, field: &str) -> Result<(String, String), String> {
    let arr = payload.get(field).and_then(|v| v.as_array()).ok_or("malformed insight payload")?;
    let a = arr.first().and_then(|v| v.as_str()).ok_or("malformed insight payload")?.to_string();
    let b = arr.get(1).and_then(|v| v.as_str()).ok_or("malformed insight payload")?.to_string();
    Ok((a, b))
}

/// D7: "Link" creates a `duplicateOf` edge; "Merge…" (default) runs the merge.
fn apply_duplicate(tx: &Transaction, payload: &serde_json::Value, options: &ApproveOptions) -> Result<(), String> {
    let (a, b) = pair_from_payload(payload, "objectIds")?;
    match options.action.as_deref() {
        Some("link") => create_relationship(tx, &a, &b, "duplicateOf", "ai_insight").map_err(|e| e.to_string()),
        _ => {
            let survivor = options.survivor_id.clone().ok_or("survivorId required to merge")?;
            if survivor != a && survivor != b {
                return Err("survivorId must be one of the pair".to_string());
            }
            let loser = if survivor == a { b } else { a };
            merge_objects(tx, &loser, &survivor).map_err(|e| e.to_string())
        }
    }
}

fn apply_relationship_suggestion(
    tx: &Transaction,
    payload: &serde_json::Value,
    options: &ApproveOptions,
) -> Result<(), String> {
    let from = payload.get("from").and_then(|v| v.as_str()).ok_or("malformed insight payload")?;
    let to = payload.get("to").and_then(|v| v.as_str()).ok_or("malformed insight payload")?;
    let default_type = payload.get("suggestedType").and_then(|v| v.as_str()).unwrap_or("relatedTo");
    let rtype = options.r#type.as_deref().unwrap_or(default_type);
    create_relationship(tx, from, to, rtype, "ai_insight").map_err(|e| e.to_string())
}

fn apply_tag_duplicate(tx: &Transaction, payload: &serde_json::Value, options: &ApproveOptions) -> Result<(), String> {
    let (a, b) = pair_from_payload(payload, "tagIds")?;
    let default_survivor = payload
        .get("defaultSurvivorId")
        .and_then(|v| v.as_str())
        .map(str::to_string)
        .unwrap_or_else(|| a.clone());
    let survivor = options.survivor_id.clone().unwrap_or(default_survivor);
    if survivor != a && survivor != b {
        return Err("survivorId must be one of the pair".to_string());
    }
    let loser = if survivor == a { b } else { a };
    merge_tags(tx, &loser, &survivor).map_err(|e| e.to_string())
}

/// D8: fully payload-driven, no `ApproveOptions` input — "keep placement" confirms
/// the folder→Collection placement the import proposed for every Object in the batch.
/// No array-bind in rusqlite (SQLite has none either); a plain loop of individual
/// UPDATEs matches this codebase's simple-over-clever SQL style
/// (`commands::objects.rs`).
///
/// v0.19.4 (ADR-0024): writes `filed_by_user`, not `pinned`. Approving an Import
/// Review says "yes, this Collection is right for these notes" — a filing decision.
/// It never meant "and never let the AI look at them again", but `pinned` was the
/// only column available, so that is what it did. Sync now leaves their Collection
/// alone and everything else about them stays live.
fn apply_import_placement(tx: &Transaction, payload: &serde_json::Value) -> Result<(), String> {
    let ids = payload
        .get("objectIds")
        .and_then(|v| v.as_array())
        .ok_or("malformed insight payload")?;
    for id in ids {
        let id = id.as_str().ok_or("malformed insight payload")?;
        tx.execute("UPDATE objects SET filed_by_user = 1 WHERE id = ?1", [id])
            .map_err(|e| e.to_string())?;
    }
    // v0.15.3: safety net — the import batch already filed these into
    // `collectionId`'s box; "keep placement" only confirms the membership, but grow
    // the box in case it hasn't caught up (no-op if the Collection has no bounds yet).
    if let Some(collection_id) = payload.get("collectionId").and_then(|v| v.as_str()) {
        crate::commands::canvas::ensure_box_fits(tx, collection_id)?;
    }
    Ok(())
}

/// Same dedupe semantics as `commands::relationships::create_relationship` (D5's
/// UNIQUE(from,to,type) makes a repeat write a no-op), reimplemented here to take a
/// `Transaction` instead of a `State`.
fn create_relationship(conn: &Connection, from: &str, to: &str, rtype: &str, origin: &str) -> rusqlite::Result<()> {
    let existing: Option<String> = conn
        .query_row(
            "SELECT id FROM relationships WHERE from_object_id = ?1 AND to_object_id = ?2 AND type = ?3",
            params![from, to, rtype],
            |r| r.get(0),
        )
        .optional()?;
    if existing.is_none() {
        conn.execute(
            "INSERT INTO relationships (id, from_object_id, to_object_id, type, origin, created_at) \
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![Uuid::now_v7().to_string(), from, to, rtype, origin, now_ms()],
        )?;
    }
    Ok(())
}

/// D8: shared tag-merge helper — repoint `object_tags`, drop the loser tag + its
/// embedding. Reused verbatim by v0.8's manual tag-merge UI (IMPLEMENTATION_PLAN
/// v0.7/v0.8 both reference this SQL).
///
/// v0.14 D7: carries `source` across the repoint (`SELECT ... source FROM ...`)
/// instead of defaulting it — a merge must not launder an `'ai'`/`'import'` row into
/// looking human-authored (or vice versa), or the re-tag action's strip would
/// mis-classify it afterward.
pub fn merge_tags(conn: &Connection, loser: &str, survivor: &str) -> rusqlite::Result<()> {
    conn.execute(
        "INSERT OR IGNORE INTO object_tags (object_id, tag_id, source) \
         SELECT object_id, ?1, source FROM object_tags WHERE tag_id = ?2",
        params![survivor, loser],
    )?;
    conn.execute("DELETE FROM object_tags WHERE tag_id = ?1", [loser])?;
    conn.execute("DELETE FROM tag_embeddings WHERE tag_id = ?1", [loser])?;
    conn.execute("DELETE FROM tags WHERE id = ?1", [loser])?;
    Ok(())
}

/// D7: union tags, repoint relationships/attachments from loser to survivor, then
/// (v0.8.5 D8) soft-delete the loser into Trash instead of hard-deleting it —
/// restorable for 15 days, same as any other delete. Repointing already emptied the
/// loser's own relationships/attachments; its embeddings and any `object_tags` rows
/// not copied to the survivor are left alone (D3: a trashed Object keeps its state)
/// so restoring it brings back a stub, not a blank row.
pub fn merge_objects(conn: &Connection, loser: &str, survivor: &str) -> rusqlite::Result<()> {
    // v0.14 D7: carry `source` across the repoint too (same reasoning as `merge_tags`).
    conn.execute(
        "INSERT OR IGNORE INTO object_tags (object_id, tag_id, source) \
         SELECT ?1, tag_id, source FROM object_tags WHERE object_id = ?2",
        params![survivor, loser],
    )?;
    // Collisions with an existing survivor edge (same peer+type) are dropped rather
    // than erroring.
    conn.execute(
        "UPDATE OR IGNORE relationships SET from_object_id = ?1 WHERE from_object_id = ?2",
        params![survivor, loser],
    )?;
    conn.execute(
        "UPDATE OR IGNORE relationships SET to_object_id = ?1 WHERE to_object_id = ?2",
        params![survivor, loser],
    )?;
    // A loser<->survivor edge repoints to a self-loop; drop it (relationships have no such check).
    conn.execute(
        "DELETE FROM relationships WHERE from_object_id = ?1 AND to_object_id = ?1",
        [survivor],
    )?;
    conn.execute(
        "UPDATE attachments SET object_id = ?1 WHERE object_id = ?2",
        params![survivor, loser],
    )?;
    conn.execute(
        "UPDATE objects SET deleted_at = ?1, modified_at = ?1 WHERE id = ?2",
        params![now_ms(), loser],
    )?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::{make_object, TestVault};

    #[test]
    fn v0_7_merge_tags_moves_memberships_no_dup() {
        let v = TestVault::new();
        let obj = make_object(&v.conn, "note", "A");
        v.conn.execute("INSERT INTO tags (id, name) VALUES ('loser', 'ferrari')", []).unwrap();
        v.conn.execute("INSERT INTO tags (id, name) VALUES ('survivor', 'f1')", []).unwrap();
        v.conn
            .execute("INSERT INTO object_tags (object_id, tag_id) VALUES (?1, 'loser')", [&obj])
            .unwrap();

        merge_tags(&v.conn, "loser", "survivor").unwrap();

        let tags: Vec<String> = {
            let mut stmt = v.conn.prepare("SELECT tag_id FROM object_tags WHERE object_id = ?1").unwrap();
            stmt.query_map([&obj], |r| r.get::<_, String>(0)).unwrap().map(|r| r.unwrap()).collect()
        };
        assert_eq!(tags, vec!["survivor".to_string()]);
        let loser_gone: i64 = v.conn.query_row("SELECT COUNT(*) FROM tags WHERE id = 'loser'", [], |r| r.get(0)).unwrap();
        assert_eq!(loser_gone, 0);
    }

    /// v0.14 D7: `merge_tags` must carry the row's `source` across the repoint, not
    /// silently default it to `'user'` — an AI-sourced tag surviving a merge must
    /// still be strippable by the re-tag action afterward.
    #[test]
    fn v0_14_merge_tags_preserves_source() {
        let v = TestVault::new();
        let obj = make_object(&v.conn, "note", "A");
        v.conn.execute("INSERT INTO tags (id, name) VALUES ('loser', 'ferrari')", []).unwrap();
        v.conn.execute("INSERT INTO tags (id, name) VALUES ('survivor', 'f1')", []).unwrap();
        v.conn
            .execute(
                "INSERT INTO object_tags (object_id, tag_id, source) VALUES (?1, 'loser', 'ai')",
                [&obj],
            )
            .unwrap();

        merge_tags(&v.conn, "loser", "survivor").unwrap();

        let source: String = v
            .conn
            .query_row("SELECT source FROM object_tags WHERE object_id = ?1 AND tag_id = 'survivor'", [&obj], |r| r.get(0))
            .unwrap();
        assert_eq!(source, "ai", "merge must not launder an ai-sourced tag into looking user-authored");
    }

    #[test]
    fn v0_7_merge_objects_moves_edges_tags_attachments() {
        let v = TestVault::new();
        let loser = make_object(&v.conn, "note", "loser");
        let survivor = make_object(&v.conn, "note", "survivor");
        let peer = make_object(&v.conn, "note", "peer");

        v.conn.execute("INSERT INTO tags (id, name) VALUES ('t1', 'ferrari')", []).unwrap();
        v.conn
            .execute("INSERT INTO object_tags (object_id, tag_id) VALUES (?1, 't1')", [&loser])
            .unwrap();
        v.conn
            .execute(
                "INSERT INTO relationships (id, from_object_id, to_object_id, type, origin, created_at) \
                 VALUES ('rel1', ?1, ?2, 'relatedTo', 'manual_picker', 0)",
                params![loser, peer],
            )
            .unwrap();
        v.conn
            .execute(
                "INSERT INTO attachments (id, object_id, file_path, mime_type, created_at) \
                 VALUES ('att1', ?1, 'attachments/x.png', 'image/png', 0)",
                [&loser],
            )
            .unwrap();

        merge_objects(&v.conn, &loser, &survivor).unwrap();

        let tag_moved: i64 = v
            .conn
            .query_row(
                "SELECT COUNT(*) FROM object_tags WHERE object_id = ?1 AND tag_id = 't1'",
                [&survivor],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(tag_moved, 1, "tags should be unioned onto the survivor");

        let edge_from: String =
            v.conn.query_row("SELECT from_object_id FROM relationships WHERE id = 'rel1'", [], |r| r.get(0)).unwrap();
        assert_eq!(edge_from, survivor, "the loser's edges should repoint to the survivor");

        let att_owner: String =
            v.conn.query_row("SELECT object_id FROM attachments WHERE id = 'att1'", [], |r| r.get(0)).unwrap();
        assert_eq!(att_owner, survivor);

        let loser_deleted_at: Option<i64> =
            v.conn.query_row("SELECT deleted_at FROM objects WHERE id = ?1", [&loser], |r| r.get(0)).unwrap();
        assert!(loser_deleted_at.is_some(), "the loser should be soft-deleted into Trash (D8)");
    }

    /// v0.14 D7: `merge_objects` must also carry `source` across the repoint.
    #[test]
    fn v0_14_merge_objects_preserves_tag_source() {
        let v = TestVault::new();
        let loser = make_object(&v.conn, "note", "loser");
        let survivor = make_object(&v.conn, "note", "survivor");

        v.conn.execute("INSERT INTO tags (id, name) VALUES ('t1', 'ferrari')", []).unwrap();
        v.conn
            .execute(
                "INSERT INTO object_tags (object_id, tag_id, source) VALUES (?1, 't1', 'import')",
                [&loser],
            )
            .unwrap();

        merge_objects(&v.conn, &loser, &survivor).unwrap();

        let source: String = v
            .conn
            .query_row(
                "SELECT source FROM object_tags WHERE object_id = ?1 AND tag_id = 't1'",
                [&survivor],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(source, "import");
    }

    #[test]
    fn v0_7_approve_duplicate_applies_merge() {
        let mut v = TestVault::new();
        let a = make_object(&v.conn, "note", "A");
        let b = make_object(&v.conn, "note", "B");
        let payload = serde_json::json!({ "objectIds": [a, b], "similarity": 0.99, "space": "text" });
        v.conn
            .execute(
                "INSERT INTO insights (id, kind, payload, dedupe_key, status, created_at) \
                 VALUES ('ins1', 'duplicate', ?1, 'dk1', 'pending', 0)",
                [payload.to_string()],
            )
            .unwrap();

        let options = ApproveOptions { action: None, survivor_id: Some(a.clone()), r#type: None };
        approve_core(&mut v.conn, "ins1", &options).unwrap();

        let status: String = v.conn.query_row("SELECT status FROM insights WHERE id = 'ins1'", [], |r| r.get(0)).unwrap();
        assert_eq!(status, "approved");
        let b_deleted_at: Option<i64> =
            v.conn.query_row("SELECT deleted_at FROM objects WHERE id = ?1", [&b], |r| r.get(0)).unwrap();
        assert!(b_deleted_at.is_some(), "approving a duplicate merge (default action) should soft-delete the loser");
    }

    fn pinned(conn: &Connection, id: &str) -> i64 {
        conn.query_row("SELECT pinned FROM objects WHERE id = ?1", [id], |r| r.get(0)).unwrap()
    }

    fn filed(conn: &Connection, id: &str) -> i64 {
        conn.query_row("SELECT filed_by_user FROM objects WHERE id = ?1", [id], |r| r.get(0))
            .unwrap()
    }

    #[test]
    fn v0_13_approve_import_placement_pins_only_listed_objects() {
        let mut v = TestVault::new();
        let a = make_object(&v.conn, "note", "A");
        let b = make_object(&v.conn, "note", "B");
        let c = make_object(&v.conn, "note", "C"); // not in this batch
        let payload = serde_json::json!({
            "batchId": "batch1",
            "collectionId": "col1",
            "collectionName": "Projects/Work",
            "objectIds": [a, b],
        });
        v.conn
            .execute(
                "INSERT INTO insights (id, kind, payload, dedupe_key, status, created_at) \
                 VALUES ('ins-import', 'import_placement', ?1, 'dk-import', 'pending', 0)",
                [payload.to_string()],
            )
            .unwrap();

        let options = ApproveOptions { action: None, survivor_id: None, r#type: None };
        approve_core(&mut v.conn, "ins-import", &options).unwrap();

        let status: String =
            v.conn.query_row("SELECT status FROM insights WHERE id = 'ins-import'", [], |r| r.get(0)).unwrap();
        assert_eq!(status, "approved");
        // v0.19.4 (ADR-0024): approving confirms the *placement*, so it writes
        // `filed_by_user`. It must NOT pin — that would silence tag suggestions on a
        // freshly imported note, which is the opposite of what an import wants.
        assert_eq!(filed(&v.conn, &a), 1, "objectIds member must be marked user-filed");
        assert_eq!(filed(&v.conn, &b), 1, "objectIds member must be marked user-filed");
        assert_eq!(filed(&v.conn, &c), 0, "object outside the batch must be untouched");
        assert_eq!(pinned(&v.conn, &a), 0, "approving a placement is filing, not pinning");
    }

    #[test]
    fn v0_13_dismiss_import_placement_leaves_objects_unpinned() {
        let v = TestVault::new();
        let a = make_object(&v.conn, "note", "A");
        let b = make_object(&v.conn, "note", "B");
        let payload = serde_json::json!({
            "batchId": "batch2",
            "collectionId": "col2",
            "collectionName": "Projects/Other",
            "objectIds": [a, b],
        });
        v.conn
            .execute(
                "INSERT INTO insights (id, kind, payload, dedupe_key, status, created_at) \
                 VALUES ('ins-import-2', 'import_placement', ?1, 'dk-import-2', 'pending', 0)",
                [payload.to_string()],
            )
            .unwrap();

        dismiss_core(&v.conn, "ins-import-2").unwrap();

        let status: String =
            v.conn.query_row("SELECT status FROM insights WHERE id = 'ins-import-2'", [], |r| r.get(0)).unwrap();
        assert_eq!(status, "dismissed");
        assert_eq!(pinned(&v.conn, &a), 0, "dismiss must not pin — left unpinned, counts as reviewed (D8)");
        assert_eq!(pinned(&v.conn, &b), 0);
        assert_eq!(filed(&v.conn, &a), 0, "nor claim the placement it declined to confirm");
    }
}
