//! Approve/dismiss (v0.7 §5.2). This module — plus `insights::scan`'s single
//! `insert_insight`, and `insights::ties` for the Inbox's bulk answers and their undo — is
//! the entirety of what's allowed to touch `insights.status`;
//! approving is the *only* path from here to `relationships`/`object_tags`/`tags`/
//! `objects` (ADR-0003 made mechanical, D2).

use crate::commands::objects::now_ms;
use crate::insights::ties::TieSaid;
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
///
/// v0.20.6 (ADR-0031): dismissal is no longer uniformly a status flip. `collection_tag`
/// has to record *what* was declined, because its `dedupe_key` covers a set of Objects
/// that changes every time Sync files another one — see `dismiss_collection_tag`. Every
/// other kind still dismisses by status alone, and a kind added later gets the plain
/// path unless it opts in here.
pub(crate) fn dismiss_core(conn: &Connection, id: &str) -> Result<(), String> {
    let row: Option<(String, String)> = conn
        .query_row("SELECT kind, payload FROM insights WHERE id = ?1", [id], |r| {
            Ok((r.get(0)?, r.get(1)?))
        })
        .optional()
        .map_err(|e| e.to_string())?;
    if let Some((kind, payload_text)) = row {
        if kind == "collection_tag" {
            let payload: serde_json::Value =
                serde_json::from_str(&payload_text).map_err(|e| e.to_string())?;
            dismiss_collection_tag(conn, &payload)?;
        }
    }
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
        "relationship_suggestion" => {
            apply_relationship_suggestion(&tx, id, &payload, options)?;
        }
        "tag_duplicate" => apply_tag_duplicate(&tx, &payload, options)?,
        "import_placement" => apply_import_placement(&tx, &payload)?,
        "collection_tag" => apply_collection_tag(&tx, &payload)?,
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
        Some("link") => {
            create_relationship(tx, &Uuid::now_v7().to_string(), &a, &b, "duplicateOf", &TieSaid::default())
                .map(|_| ())
                .map_err(|e| e.to_string())
        }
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

/// v0.44: the Relationship takes the Insight's id, so a tie on the Inbox keeps its id when it is
/// approved, and what the suggestion said. Returns whether a row was made: the pair may already
/// have this very Relationship.
pub(super) fn apply_relationship_suggestion(
    tx: &Connection,
    id: &str,
    payload: &serde_json::Value,
    options: &ApproveOptions,
) -> Result<bool, String> {
    let from = payload.get("from").and_then(|v| v.as_str()).ok_or("malformed insight payload")?;
    let to = payload.get("to").and_then(|v| v.as_str()).ok_or("malformed insight payload")?;
    let default_type = payload.get("suggestedType").and_then(|v| v.as_str()).unwrap_or("relatedTo");
    let rtype = options.r#type.as_deref().unwrap_or(default_type);
    let mut said = TieSaid::from_payload(payload);
    if rtype != default_type {
        // The user picked another type: its own word and direction hold, not the found ones.
        said.kind = None;
        said.one_way = None;
    }
    create_relationship(tx, id, from, to, rtype, &said).map_err(|e| e.to_string())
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
    let collection_id = payload.get("collectionId").and_then(|v| v.as_str());
    for id in ids {
        let id = id.as_str().ok_or("malformed insight payload")?;
        tx.execute("UPDATE objects SET filed_by_user = 1 WHERE id = ?1", [id])
            .map_err(|e| e.to_string())?;
        // v0.20.6 (ADR-0031): approving an Import Review IS a user filing — it is one
        // of the four gestures CONTEXT.md lists under **Filing** — so it stamps the
        // Collection Tag like any other. Dismissing does not, because dismissing
        // declines to claim the placement at all (see the v0_13 dismiss test).
        if let Some(cid) = collection_id {
            crate::commands::tags::apply_collection_tag(tx, id, cid)?;
        }
    }
    // v0.15.3: safety net — the import batch already filed these into
    // `collectionId`'s box; "keep placement" only confirms the membership, but grow
    // the box in case it hasn't caught up (no-op if the Collection has no bounds yet).
    if let Some(collection_id) = collection_id {
        crate::commands::canvas::ensure_box_fits(tx, collection_id)?;
    }
    Ok(())
}

/// v0.20.6 (ADR-0031): approve a `collection_tag` suggestion — Sync noticed it had
/// filed these Objects into a Collection whose name is not yet a Tag on them.
///
/// This is the entire reason Sync does not stamp the Tag itself. A Collection is
/// "usually defined by one or more shared Tags" (CONTEXT.md), so if Sync both chose
/// the Collection *and* wrote its name back as a Tag, the next pass would read a
/// label Sync itself invented as evidence for the grouping that produced it — the
/// centroid would reinforce its own guess with no user input anywhere in the loop.
/// Routing it through an approval keeps ADR-0003's line intact: Sync mutates
/// placement, Insights only suggest, and vocabulary changes hands only on a yes.
fn apply_collection_tag(tx: &Transaction, payload: &serde_json::Value) -> Result<(), String> {
    let collection_id = payload
        .get("collectionId")
        .and_then(|v| v.as_str())
        .ok_or("malformed insight payload")?;
    let ids = payload
        .get("objectIds")
        .and_then(|v| v.as_array())
        .ok_or("malformed insight payload")?;
    for id in ids {
        let id = id.as_str().ok_or("malformed insight payload")?;
        // Re-reads the Collection's current name rather than trusting the payload's
        // `collectionName`: the card may have sat in the feed across a rename, and the
        // Tag the user is agreeing to is the one the box says today.
        crate::commands::tags::apply_collection_tag(tx, id, collection_id)?;
    }
    Ok(())
}

/// v0.20.6 (ADR-0031): dismissing a `collection_tag` suggestion writes a Tag opt-out
/// per (Object, Tag) pair instead of only flipping the row's status.
///
/// Every other kind can dismiss by status alone because its detector re-derives the
/// same `dedupe_key` next scan and `INSERT OR IGNORE` swallows it. This one cannot:
/// the key covers the *set* of Objects proposed, so the moment Sync files one more
/// Object into that Collection the set changes, the key changes, and a fresh card
/// would re-ask about every Object the user just said no to. An opt-out is the
/// answer the schema already has for "not this Tag on this Object" — it is what the
/// Inspector's tag ✕ writes — and the detector filters on it, so a dismissal is
/// durable, scoped to the pairs shown, and liftable by typing the tag by hand.
fn dismiss_collection_tag(conn: &Connection, payload: &serde_json::Value) -> Result<(), String> {
    let Some(collection_id) = payload.get("collectionId").and_then(|v| v.as_str()) else {
        return Ok(());
    };
    let name: Option<String> = conn
        .query_row("SELECT name FROM collections WHERE id = ?1", [collection_id], |r| r.get(0))
        .optional()
        .map_err(|e| e.to_string())?;
    // A Collection deleted while the card sat in the feed leaves nothing to opt out of.
    let Some(name) = name else { return Ok(()) };
    let Some(tag) = crate::commands::tags::tag_for_name(conn, &name)? else { return Ok(()) };

    let Some(ids) = payload.get("objectIds").and_then(|v| v.as_array()) else { return Ok(()) };
    for id in ids {
        let Some(id) = id.as_str() else { continue };
        conn.execute(
            "INSERT OR IGNORE INTO object_tag_optouts (object_id, tag_id, created_at) \
             VALUES (?1, ?2, ?3)",
            params![id, tag.id, now_ms()],
        )
        .map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// Same dedupe semantics as `commands::relationships::create_relationship` (D5's
/// UNIQUE(from,to,type) makes a repeat write a no-op), reimplemented here to take a
/// `Transaction` instead of a `State`.
/// Returns whether it made a row.
fn create_relationship(
    conn: &Connection,
    id: &str,
    from: &str,
    to: &str,
    rtype: &str,
    said: &TieSaid,
) -> rusqlite::Result<bool> {
    let existing: Option<String> = conn
        .query_row(
            "SELECT id FROM relationships WHERE from_object_id = ?1 AND to_object_id = ?2 AND type = ?3",
            params![from, to, rtype],
            |r| r.get(0),
        )
        .optional()?;
    if existing.is_none() {
        conn.execute(
            "INSERT INTO relationships (id, from_object_id, to_object_id, type, origin, created_at, \
             strength, one_way, kind, reason) VALUES (?1, ?2, ?3, ?4, 'ai_insight', ?5, ?6, ?7, ?8, ?9)",
            params![id, from, to, rtype, now_ms(), said.strength, said.one_way, said.kind, said.reason],
        )?;
    }
    Ok(existing.is_none())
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
    // v0.31.30 (ADR-0053): the loser's Objects now carry the survivor. Before the delete,
    // while the loser's links still name them; the phone drops the loser on its own.
    crate::commands::objects::touch_tag_members(conn, loser)?;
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
    // v0.31.30 (ADR-0053): the survivor gained the loser's tags. The loser is trashed
    // below, which moves its own `modified_at`.
    crate::commands::objects::touch_tag_links(conn, &[survivor])?;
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
    // v0.39 (ADR-0057): a drawing's picture and photos belong to its own scene, so they stay
    // with the loser: they come back if it is restored from the Trash and go when it is
    // purged. Moving them would also break migration 0026's unique indexes (one picture per
    // drawing, one photo per fileId) whenever both sides are drawings.
    conn.execute(
        "UPDATE attachments SET object_id = ?1 \
         WHERE object_id = ?2 AND rendered_from IS NULL AND drawing_file_id IS NULL",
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

    /// v0.39 (ADR-0057): merging two drawings, each with a picture and the same photo, must
    /// not trip migration 0026's unique indexes, and the loser's picture and photos stay with
    /// the loser (restore brings them back). A plain attachment still moves. Merging a drawing
    /// into a note leaves the drawing's rows behind too.
    #[test]
    fn v0_39_merge_objects_leaves_drawing_picture_and_photos_with_the_loser() {
        let v = TestVault::new();
        let loser = make_object(&v.conn, "canvas_drawing", "{}");
        let survivor = make_object(&v.conn, "canvas_drawing", "{}");
        let note = make_object(&v.conn, "note", "a note");
        for (i, obj) in [&loser, &survivor].iter().enumerate() {
            v.conn
                .execute(
                    "INSERT INTO attachments (id, object_id, file_path, mime_type, created_at, rendered_from) \
                     VALUES (?1, ?2, 'attachments/p.png', 'image/png', 0, 'fp')",
                    params![format!("pic{i}"), obj],
                )
                .unwrap();
            v.conn
                .execute(
                    "INSERT INTO attachments (id, object_id, file_path, mime_type, created_at, drawing_file_id) \
                     VALUES (?1, ?2, 'attachments/f.jpg', 'image/jpeg', 0, 'same-file')",
                    params![format!("photo{i}"), obj],
                )
                .unwrap();
        }
        v.conn
            .execute(
                "INSERT INTO attachments (id, object_id, file_path, mime_type, created_at) \
                 VALUES ('plain', ?1, 'attachments/x.pdf', 'application/pdf', 0)",
                [&loser],
            )
            .unwrap();

        merge_objects(&v.conn, &loser, &survivor).expect("merging two rendered drawings succeeds");

        let owner = |id: &str| -> String {
            v.conn.query_row("SELECT object_id FROM attachments WHERE id = ?1", [id], |r| r.get(0)).unwrap()
        };
        assert_eq!(owner("pic0"), loser, "the loser's picture stays with the loser");
        assert_eq!(owner("photo0"), loser, "the loser's photo stays with the loser");
        assert_eq!(owner("pic1"), survivor);
        assert_eq!(owner("photo1"), survivor);
        assert_eq!(owner("plain"), survivor, "an ordinary attachment still moves");

        // A drawing merged into a note: the merge succeeds and the drawing keeps its rows.
        let drawing = make_object(&v.conn, "canvas_drawing", "{}");
        v.conn
            .execute(
                "INSERT INTO attachments (id, object_id, file_path, mime_type, created_at, rendered_from) \
                 VALUES ('pic2', ?1, 'attachments/q.png', 'image/png', 0, 'fp')",
                [&drawing],
            )
            .unwrap();
        v.conn
            .execute(
                "INSERT INTO attachments (id, object_id, file_path, mime_type, created_at, drawing_file_id) \
                 VALUES ('photo2', ?1, 'attachments/g.jpg', 'image/jpeg', 0, 'other')",
                [&drawing],
            )
            .unwrap();
        merge_objects(&v.conn, &drawing, &note).unwrap();
        assert_eq!(owner("pic2"), drawing);
        assert_eq!(owner("photo2"), drawing, "restoring the drawing must find its photos");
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

    fn seed_collection_tag_insight(conn: &Connection, id: &str, objects: &[&str]) {
        conn.execute(
            "INSERT INTO collections (id, name, created_by, created_at) VALUES ('c1', 'Formula 1', 'sync', 0)",
            [],
        )
        .unwrap();
        let payload = serde_json::json!({
            "collectionId": "c1",
            "collectionName": "Formula 1",
            "objectIds": objects,
        });
        conn.execute(
            "INSERT INTO insights (id, kind, payload, dedupe_key, status, created_at) \
             VALUES (?1, 'collection_tag', ?2, ?1, 'pending', 0)",
            params![id, payload.to_string()],
        )
        .unwrap();
    }

    fn tag_names(conn: &Connection, object_id: &str) -> Vec<String> {
        crate::commands::tags::tags_for_object(conn, object_id)
            .unwrap()
            .into_iter()
            .map(|t| t.name)
            .collect()
    }

    /// v0.20.6 (ADR-0031): Sync's filings ask before they tag. Approving is what
    /// finally writes the Collection Tag onto every listed Object.
    #[test]
    fn v0_20_6_approve_collection_tag_stamps_every_member() {
        let mut v = TestVault::new();
        let a = make_object(&v.conn, "note", "A");
        let b = make_object(&v.conn, "note", "B");
        let c = make_object(&v.conn, "note", "C"); // not in this card
        seed_collection_tag_insight(&v.conn, "ins-ct", &[&a, &b]);

        approve_core(&mut v.conn, "ins-ct", &ApproveOptions { action: None, survivor_id: None, r#type: None })
            .unwrap();

        assert_eq!(tag_names(&v.conn, &a), vec!["formula 1".to_string()]);
        assert_eq!(tag_names(&v.conn, &b), vec!["formula 1".to_string()]);
        assert!(tag_names(&v.conn, &c).is_empty(), "an Object outside the card is untouched");
        let status: String =
            v.conn.query_row("SELECT status FROM insights WHERE id = 'ins-ct'", [], |r| r.get(0)).unwrap();
        assert_eq!(status, "approved");
    }

    /// The reason `dismiss_core` is no longer a plain status flip. This card's
    /// `dedupe_key` covers the *set* of Objects proposed, so it changes the moment Sync
    /// files one more into the Collection — relying on the key would re-ask about every
    /// Object the user just declined. An opt-out row is scoped to the pair and is what
    /// the detector filters on.
    #[test]
    fn v0_20_6_dismiss_collection_tag_writes_an_optout_per_pair() {
        let v = TestVault::new();
        let a = make_object(&v.conn, "note", "A");
        let b = make_object(&v.conn, "note", "B");
        seed_collection_tag_insight(&v.conn, "ins-ct2", &[&a, &b]);

        dismiss_core(&v.conn, "ins-ct2").unwrap();

        let status: String =
            v.conn.query_row("SELECT status FROM insights WHERE id = 'ins-ct2'", [], |r| r.get(0)).unwrap();
        assert_eq!(status, "dismissed");
        assert!(tag_names(&v.conn, &a).is_empty(), "dismissing writes no tag");

        let optouts: i64 = v
            .conn
            .query_row("SELECT COUNT(*) FROM object_tag_optouts", [], |r| r.get(0))
            .unwrap();
        assert_eq!(optouts, 2, "one per (Object, Tag) pair shown on the card");

        // And the refusal actually holds: a later filing into the same Collection must
        // not resurrect the tag.
        crate::commands::canvas::assign_to_collection_core(&v.conn, &a, Some("c1")).unwrap();
        assert!(tag_names(&v.conn, &a).is_empty(), "the opt-out outranks a subsequent filing");
    }

    /// Every other kind still dismisses by status alone — the new branch is opt-in.
    #[test]
    fn v0_20_6_dismiss_of_another_kind_writes_no_optout() {
        let v = TestVault::new();
        let a = make_object(&v.conn, "note", "A");
        let payload = serde_json::json!({ "objectIds": [a], "collectionId": "c1", "collectionName": "X" });
        v.conn
            .execute(
                "INSERT INTO insights (id, kind, payload, dedupe_key, status, created_at) \
                 VALUES ('ins-imp', 'import_placement', ?1, 'dk-imp', 'pending', 0)",
                [payload.to_string()],
            )
            .unwrap();

        dismiss_core(&v.conn, "ins-imp").unwrap();

        let optouts: i64 =
            v.conn.query_row("SELECT COUNT(*) FROM object_tag_optouts", [], |r| r.get(0)).unwrap();
        assert_eq!(optouts, 0);
    }

    /// v0.20.6 (ADR-0031): approving an Import Review is one of the four gestures
    /// CONTEXT.md lists under **Filing**, so it stamps the Collection Tag too.
    #[test]
    fn v0_20_6_approve_import_placement_stamps_the_collection_tag() {
        let mut v = TestVault::new();
        let a = make_object(&v.conn, "note", "A");
        v.conn
            .execute(
                "INSERT INTO collections (id, name, created_by, created_at) VALUES ('col1', 'Work Notes', 'user', 0)",
                [],
            )
            .unwrap();
        let payload = serde_json::json!({
            "batchId": "batch1", "collectionId": "col1",
            "collectionName": "Work Notes", "objectIds": [a],
        });
        v.conn
            .execute(
                "INSERT INTO insights (id, kind, payload, dedupe_key, status, created_at) \
                 VALUES ('ins-i3', 'import_placement', ?1, 'dk-i3', 'pending', 0)",
                [payload.to_string()],
            )
            .unwrap();

        approve_core(&mut v.conn, "ins-i3", &ApproveOptions { action: None, survivor_id: None, r#type: None })
            .unwrap();

        assert_eq!(tag_names(&v.conn, &a), vec!["work notes".to_string()]);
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
