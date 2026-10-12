use crate::commands::objects::{row_to_object, touch_tag_links, touch_tag_members, COLS};
use crate::models::{ObjectWithTags, Tag, TagCount, TesseractObject};
use crate::vault::AppState;
use rusqlite::{params, Connection, OptionalExtension};
use tauri::State;
use uuid::Uuid;

macro_rules! conn {
    ($state:expr, $c:ident => $body:block) => {{
        let guard = $state.db.lock().unwrap();
        let $c = guard.as_ref().ok_or("vault not initialized")?;
        $body
    }};
}

/// v0.13: `pub(crate)` so the Obsidian importer (`obsidian::mod`) can apply the
/// exact same tag-name normalization for its direct (non-pinning) tag writes (D13).
pub(crate) fn normalize(name: &str) -> String {
    name.trim().to_lowercase()
}

pub(crate) fn tags_for_object(conn: &Connection, object_id: &str) -> rusqlite::Result<Vec<Tag>> {
    let mut stmt = conn.prepare(
        "SELECT t.id, t.name FROM tags t \
         JOIN object_tags ot ON ot.tag_id = t.id \
         WHERE ot.object_id = ?1 ORDER BY t.name",
    )?;
    let rows = stmt.query_map([object_id], |r| Ok(Tag { id: r.get(0)?, name: r.get(1)? }))?;
    rows.collect()
}

/// v0.8 §5.2/5.3: bundle each Object with its tags in one round trip, for the
/// Folder/Tag content lists that render tag chips per row.
pub(crate) fn with_tags(conn: &Connection, objects: Vec<TesseractObject>) -> rusqlite::Result<Vec<ObjectWithTags>> {
    objects
        .into_iter()
        .map(|object| {
            let tags = tags_for_object(conn, &object.id)?;
            Ok(ObjectWithTags { object, tags })
        })
        .collect()
}

/// v0.11 D11 amendment: shared by the desktop IPC command and `GET /tags` (added
/// past v0.10's original contract — see docs/records/KNOWN_ISSUES.md §v0.10/§v0.11).
pub(crate) fn list_tags_core(conn: &Connection) -> Result<Vec<Tag>, String> {
    let mut stmt = conn
        .prepare("SELECT id, name FROM tags ORDER BY name")
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |r| Ok(Tag { id: r.get(0)?, name: r.get(1)? }))
        .map_err(|e| e.to_string())?;
    rows.collect::<rusqlite::Result<Vec<_>>>().map_err(|e| e.to_string())
}

#[tauri::command]
pub fn list_tags(state: State<AppState>) -> Result<Vec<Tag>, String> {
    conn!(state, c => { list_tags_core(c) })
}

#[tauri::command]
pub fn list_object_tags(state: State<AppState>, object_id: String) -> Result<Vec<Tag>, String> {
    conn!(state, c => { tags_for_object(c, &object_id).map_err(|e| e.to_string()) })
}

/// v0.8 §5.2: the Tag browser — every tag with its live usage count.
#[tauri::command]
pub fn list_tags_with_counts(state: State<AppState>) -> Result<Vec<TagCount>, String> {
    conn!(state, c => {
        let mut stmt = c
            .prepare(
                "SELECT t.id, t.name, COUNT(o.id) FROM tags t \
                 LEFT JOIN object_tags ot ON ot.tag_id = t.id \
                 LEFT JOIN objects o ON o.id = ot.object_id AND o.deleted_at IS NULL \
                 GROUP BY t.id, t.name ORDER BY t.name",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |r| Ok(TagCount { id: r.get(0)?, name: r.get(1)?, count: r.get(2)? }))
            .map_err(|e| e.to_string())?;
        rows.collect::<rusqlite::Result<Vec<_>>>().map_err(|e| e.to_string())
    })
}

/// v0.8 §5.2: a tag's live members, newest edit first.
///
/// v0.31.1: an `EXISTS`, not a `JOIN`. `COLS` names its columns bare, and since
/// `object_tags` gained its own `source` column a join made `source` ambiguous: the
/// query failed on every tag and the Tags tab said "Nothing here." under "15 object(s)".
pub(crate) fn list_tag_members_core(conn: &Connection, tag_id: &str) -> Result<Vec<TesseractObject>, String> {
    let sql = format!(
        "SELECT {COLS} FROM objects o \
         WHERE o.deleted_at IS NULL \
           AND EXISTS (SELECT 1 FROM object_tags ot WHERE ot.object_id = o.id AND ot.tag_id = ?1) \
         ORDER BY o.modified_at DESC"
    );
    let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([tag_id], row_to_object)
        .map_err(|e| e.to_string())?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|e| e.to_string())?;
    Ok(rows)
}

/// v0.8 §5.2: a tag's member list, with tag chips per row.
#[tauri::command]
pub fn list_tag_members(state: State<AppState>, tag_id: String) -> Result<Vec<ObjectWithTags>, String> {
    // v0.20.2: the Tags tab renders the same `ContentRow` as the Folders tab, so it
    // needs the same thumbnail attach — see `attach_thumbnails`.
    let vault = state.vault.lock().unwrap().clone().ok_or("vault not initialized")?;
    conn!(state, c => {
        let mut rows = list_tag_members_core(c, &tag_id)?;
        crate::commands::objects::attach_thumbnails(c, &vault, &mut rows)?;
        with_tags(c, rows).map_err(|e| e.to_string())
    })
}

/// v0.8 D5: identity-preserving rename (same normalization as creation). Colliding
/// with an existing tag name routes to the D8 merge helper instead of erroring —
/// renaming *to* a name that already exists is a merge, not a name clash.
pub(crate) fn rename_tag_core(conn: &Connection, id: &str, name: &str) -> Result<Tag, String> {
    let normalized = normalize(name);
    if normalized.is_empty() {
        return Err("tag name cannot be empty".to_string());
    }
    let existing: Option<String> = conn
        .query_row(
            "SELECT id FROM tags WHERE name = ?1 AND id != ?2",
            params![normalized, id],
            |r| r.get(0),
        )
        .optional()
        .map_err(|e| e.to_string())?;
    if let Some(survivor) = existing {
        crate::insights::actions::merge_tags(conn, id, &survivor).map_err(|e| e.to_string())?;
        return Ok(Tag { id: survivor, name: normalized });
    }
    conn.execute("UPDATE tags SET name = ?1 WHERE id = ?2", params![normalized, id])
        .map_err(|e| e.to_string())?;
    // D5: name is the embedded text — drop the stale vector so the next Sync's
    // tag-suggestion pass (which only embeds tags missing one) regenerates it.
    conn.execute("DELETE FROM tag_embeddings WHERE tag_id = ?1", [id])
        .map_err(|e| e.to_string())?;
    Ok(Tag { id: id.to_string(), name: normalized })
}

#[tauri::command]
pub fn rename_tag(state: State<AppState>, id: String, name: String) -> Result<Tag, String> {
    conn!(state, c => { rename_tag_core(c, &id, &name) })
}

/// v0.8 §5.3: manual multi-select merge — the exact D8 helper approving a v0.7
/// `tag_duplicate` Insight uses, reused verbatim (plan §8 item 6).
#[tauri::command]
pub fn merge_tags(state: State<AppState>, loser_id: String, survivor_id: String) -> Result<(), String> {
    conn!(state, c => {
        crate::insights::actions::merge_tags(c, &loser_id, &survivor_id).map_err(|e| e.to_string())
    })
}

/// v0.8 §5.3: vocabulary-wide delete — removes the label from every Object. Deliberately
/// does NOT pin (this isn't a per-object classification edit, D6 only covers those) —
/// flagged in the plan as worth revisiting if it surprises in use.
pub(crate) fn delete_tag_core(conn: &Connection, id: &str) -> Result<(), String> {
    // v0.31.30 (ADR-0053): while the links still say who carried it. The phone would
    // drop them anyway once the tag leaves `GET /tags`; the re-pull makes it certain.
    touch_tag_members(conn, id).map_err(|e| e.to_string())?;
    conn.execute("DELETE FROM object_tags WHERE tag_id = ?1", [id]).map_err(|e| e.to_string())?;
    conn.execute("DELETE FROM tag_embeddings WHERE tag_id = ?1", [id]).map_err(|e| e.to_string())?;
    conn.execute("DELETE FROM tags WHERE id = ?1", [id]).map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub fn delete_tag(state: State<AppState>, id: String) -> Result<(), String> {
    conn!(state, c => { delete_tag_core(c, &id) })
}

/// v0.19.4 (ADR-0024): adding a tag no longer pins.
///
/// D6 used to set `pinned = 1` here, so curating tags — the most ordinary thing a
/// user does to an Object — silently opted it out of AI filing forever. Tagging is
/// now just data.
///
/// What it *does* do is clear any opt-out on this (object, tag) pair: the user has
/// changed their mind about a tag they previously removed, so the AI is allowed an
/// opinion about it again.
pub(crate) fn add_tag_core(conn: &Connection, object_id: &str, name: &str) -> Result<Tag, String> {
    let normalized = normalize(name);
    if normalized.is_empty() {
        return Err("tag name cannot be empty".to_string());
    }
    let existing: Option<String> = conn
        .query_row("SELECT id FROM tags WHERE name = ?1", [&normalized], |r| r.get(0))
        .optional()
        .map_err(|e| e.to_string())?;
    let tag_id = match existing {
        Some(id) => id,
        None => {
            let id = Uuid::now_v7().to_string();
            conn.execute("INSERT INTO tags (id, name) VALUES (?1, ?2)", params![id, normalized])
                .map_err(|e| e.to_string())?;
            id
        }
    };
    // v0.14 D7: a manual add is always user-sourced provenance.
    let linked = conn
        .execute(
            "INSERT OR IGNORE INTO object_tags (object_id, tag_id, source) VALUES (?1, ?2, 'user')",
            params![object_id, tag_id],
        )
        .map_err(|e| e.to_string())?;
    if linked > 0 {
        touch_tag_links(conn, &[object_id]).map_err(|e| e.to_string())?; // ADR-0053
    }
    conn.execute(
        "DELETE FROM object_tag_optouts WHERE object_id = ?1 AND tag_id = ?2",
        params![object_id, tag_id],
    )
    .map_err(|e| e.to_string())?;
    Ok(Tag { id: tag_id, name: normalized })
}

#[tauri::command]
pub fn add_tag(state: State<AppState>, object_id: String, name: String) -> Result<Tag, String> {
    conn!(state, c => { add_tag_core(c, &object_id, &name) })
}

/// v0.20.6 (ADR-0031): find-or-create the Tag named after a Collection.
///
/// Split out of `add_tag_core` because the *vocabulary* half is shared and the
/// *claim* half is not. Both normalize a name and create the `tags` row if it is
/// new; only a hand-typed tag lifts an opt-out.
pub(crate) fn tag_for_name(conn: &Connection, name: &str) -> Result<Option<Tag>, String> {
    let normalized = normalize(name);
    if normalized.is_empty() {
        return Ok(None);
    }
    let existing: Option<String> = conn
        .query_row("SELECT id FROM tags WHERE name = ?1", [&normalized], |r| r.get(0))
        .optional()
        .map_err(|e| e.to_string())?;
    let id = match existing {
        Some(id) => id,
        None => {
            let id = Uuid::now_v7().to_string();
            conn.execute("INSERT INTO tags (id, name) VALUES (?1, ?2)", params![id, normalized])
                .map_err(|e| e.to_string())?;
            id
        }
    };
    Ok(Some(Tag { id, name: normalized }))
}

/// v0.20.6 (ADR-0031): stamp a Collection's name onto an Object as a Tag.
///
/// The single writer of a **Collection Tag** (CONTEXT.md). What it produces is an
/// ordinary `source='user'` row — there is no marker distinguishing it from a tag
/// typed by hand, deliberately, so that rename/merge/strip/opt-out and the mobile
/// pull all keep working without knowing this feature exists.
///
/// Two behaviours that are NOT `add_tag_core`'s, and are the whole reason this is a
/// separate function:
///
///   1. **An opt-out wins, and is left standing.** `add_tag_core` clears the opt-out
///      because typing a tag is the user changing their mind about that exact tag.
///      Filing is not: it is a claim about *where the Object lives*, and inferring a
///      vocabulary reversal from it would resurrect a tag the user deleted on purpose
///      every time they dragged the card. Leaving the row in place also makes the
///      escape hatch permanent — remove the tag once and no future filing re-adds it.
///   2. **It returns `Ok(None)` rather than erroring** when there is nothing to do
///      (empty/whitespace Collection name, or an opt-out). Filing must never fail
///      because of a tag: `assign_to_collection_core` has already moved the Object
///      and re-laid its box by the time this runs.
pub(crate) fn apply_collection_tag(
    conn: &Connection,
    object_id: &str,
    collection_id: &str,
) -> Result<Option<Tag>, String> {
    let name: Option<String> = conn
        .query_row("SELECT name FROM collections WHERE id = ?1", [collection_id], |r| r.get(0))
        .optional()
        .map_err(|e| e.to_string())?;
    let Some(name) = name else { return Ok(None) };
    let Some(tag) = tag_for_name(conn, &name)? else { return Ok(None) };

    let opted_out: bool = conn
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM object_tag_optouts WHERE object_id = ?1 AND tag_id = ?2)",
            params![object_id, tag.id],
            |r| r.get(0),
        )
        .map_err(|e| e.to_string())?;
    if opted_out {
        return Ok(None);
    }

    let linked = conn
        .execute(
            "INSERT OR IGNORE INTO object_tags (object_id, tag_id, source) VALUES (?1, ?2, 'user')",
            params![object_id, tag.id],
        )
        .map_err(|e| e.to_string())?;
    // ADR-0053. Filing has already moved `synced_at`; a second, later watermark keeps the
    // rule "a tag-link writer moves `synced_at`" true without trusting every caller.
    if linked > 0 {
        touch_tag_links(conn, &[object_id]).map_err(|e| e.to_string())?;
    }
    Ok(Some(tag))
}

/// v0.21.4: the counterpart to `apply_collection_tag` — drop the stamp a Collection
/// left on an Object when the Object is dragged **out** of it.
///
/// This did not exist before, and its absence became load-bearing the moment a tag
/// naming a Collection started causing filing: the stamp from a drag-in would re-file
/// the Object on the next Sync, so dragging a card out of a box could never remove it.
/// Filing wrote a tag; the tag caused filing.
///
/// Deliberately narrow. It fires only on an explicit un-file (`assign_to_collection`
/// with `None`) and only for the Collection being left — moving A → B still leaves both
/// stamps, which is what ADR-0031's "a drag never silently deletes vocabulary" is
/// actually protecting. No opt-out is recorded: you did not reject the tag, you moved
/// the Object, and re-filing later should stamp it again.
pub(crate) fn remove_collection_tag(
    conn: &Connection,
    object_id: &str,
    collection_id: &str,
) -> Result<(), String> {
    let name: Option<String> = conn
        .query_row("SELECT name FROM collections WHERE id = ?1", [collection_id], |r| r.get(0))
        .optional()
        .map_err(|e| e.to_string())?;
    let Some(name) = name else { return Ok(()) };
    let Some(tag) = tag_for_name(conn, &name)? else { return Ok(()) };

    let unlinked = conn
        .execute(
            "DELETE FROM object_tags WHERE object_id = ?1 AND tag_id = ?2",
            params![object_id, tag.id],
        )
        .map_err(|e| e.to_string())?;
    if unlinked > 0 {
        touch_tag_links(conn, &[object_id]).map_err(|e| e.to_string())?; // ADR-0053
    }
    // The stamp may have been this tag's only membership; leaving it behind would keep
    // dead vocabulary in the tag-suggestion grounding set (v0.15 Part C's lesson).
    crate::sync::sweep_orphaned_tags(conn, &[tag.id])?;
    Ok(())
}

/// v0.19.4 (ADR-0024): removal no longer pins either — it records an opt-out instead.
///
/// Once a tag edit stops pinning, the Object stays a normal Sync candidate, and
/// `suggest_tags_pass_scoped` would be free to put the tag the user just deleted
/// straight back on the next pass. That loop is worse than the pin it replaces, so
/// the removal is remembered and every `source='ai'` tag write honours it.
///
/// Scoped to this (object, tag) pair on purpose: taking `#ferrari` off one note says
/// nothing about the next one.
pub(crate) fn remove_tag_core(conn: &Connection, object_id: &str, tag_id: &str) -> Result<(), String> {
    let unlinked = conn
        .execute(
            "DELETE FROM object_tags WHERE object_id = ?1 AND tag_id = ?2",
            params![object_id, tag_id],
        )
        .map_err(|e| e.to_string())?;
    if unlinked > 0 {
        touch_tag_links(conn, &[object_id]).map_err(|e| e.to_string())?; // ADR-0053
    }
    conn.execute(
        "INSERT OR IGNORE INTO object_tag_optouts (object_id, tag_id, created_at) \
         VALUES (?1, ?2, ?3)",
        params![object_id, tag_id, crate::commands::objects::now_ms()],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub fn remove_tag(state: State<AppState>, object_id: String, tag_id: String) -> Result<(), String> {
    conn!(state, c => { remove_tag_core(c, &object_id, &tag_id) })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::{make_object, TestVault};

    /// v0.11 D11: `list_tags_core` backs both the desktop IPC command and
    /// `GET /tags` — the whole vocabulary, alphabetical.
    #[test]
    fn v0_11_list_tags_core_returns_vocabulary_alphabetically() {
        let v = TestVault::new();
        assert_eq!(list_tags_core(&v.conn).unwrap().len(), 0, "empty vault has no tags");

        v.conn.execute("INSERT INTO tags (id, name) VALUES ('t1', 'mclaren')", []).unwrap();
        v.conn.execute("INSERT INTO tags (id, name) VALUES ('t2', 'ferrari')", []).unwrap();

        let tags = list_tags_core(&v.conn).unwrap();
        let names: Vec<&str> = tags.iter().map(|t| t.name.as_str()).collect();
        assert_eq!(names, vec!["ferrari", "mclaren"], "ordered by name, not insertion");
    }

    #[test]
    fn v0_8_add_tag_normalizes_and_pins() {
        let v = TestVault::new();
        let obj = make_object(&v.conn, "note", "A");
        let tag = add_tag_core(&v.conn, &obj, "  Formula 1  ").unwrap();
        assert_eq!(tag.name, "formula 1".trim().to_lowercase());

        let after = crate::commands::objects::fetch_one(&v.conn, &obj).unwrap();
        assert!(
            !after.pinned,
            "ADR-0024: tagging is curation, not a decision to opt out of Sync (was D6)"
        );
    }

    /// v0.19.4 (ADR-0024): removing a tag no longer pins, so the Object stays a Sync
    /// candidate — which means the next tag pass would happily put the tag straight
    /// back. The opt-out row is what stops that loop, and adding the tag again by hand
    /// clears it (the user changed their mind).
    #[test]
    fn v0_19_4_removing_a_tag_records_an_optout_and_re_adding_clears_it() {
        let v = TestVault::new();
        let obj = make_object(&v.conn, "note", "A");
        let tag = add_tag_core(&v.conn, &obj, "ferrari").unwrap();

        remove_tag_core(&v.conn, &obj, &tag.id).unwrap();
        assert!(!crate::commands::objects::fetch_one(&v.conn, &obj).unwrap().pinned);
        assert_eq!(optouts(&v.conn, &obj), 1, "the removal is remembered");

        // An AI-sourced write must now refuse this exact pair.
        let wrote = crate::sync::insert_ai_tag(&v.conn, &obj, &tag.id).unwrap();
        assert!(!wrote, "Sync must not re-add a tag the user deleted");

        add_tag_core(&v.conn, &obj, "ferrari").unwrap();
        assert_eq!(optouts(&v.conn, &obj), 0, "re-adding by hand lifts the opt-out");
        assert!(
            crate::sync::insert_ai_tag(&v.conn, &obj, &tag.id).is_ok(),
            "and the AI is allowed an opinion again"
        );
    }

    /// The opt-out is per (object, tag): taking a tag off one note says nothing about
    /// any other note.
    #[test]
    fn v0_19_4_tag_optout_is_scoped_to_one_object() {
        let v = TestVault::new();
        let a = make_object(&v.conn, "note", "A");
        let b = make_object(&v.conn, "note", "B");
        let tag = add_tag_core(&v.conn, &a, "ferrari").unwrap();
        remove_tag_core(&v.conn, &a, &tag.id).unwrap();

        assert!(!crate::sync::insert_ai_tag(&v.conn, &a, &tag.id).unwrap());
        assert!(crate::sync::insert_ai_tag(&v.conn, &b, &tag.id).unwrap(), "B is unaffected");
    }

    fn make_collection(conn: &Connection, id: &str, name: &str) {
        conn.execute(
            "INSERT INTO collections (id, name, created_by, created_at) VALUES (?1, ?2, 'user', 0)",
            params![id, name],
        )
        .unwrap();
    }

    fn tag_names(conn: &Connection, object_id: &str) -> Vec<String> {
        tags_for_object(conn, object_id).unwrap().into_iter().map(|t| t.name).collect()
    }

    /// v0.20.6 (ADR-0031): the Collection's name lands as an ordinary tag, normalized
    /// the same way a typed one is, with `source='user'` — there is deliberately no
    /// marker distinguishing a Collection Tag from a hand-typed one.
    #[test]
    fn v0_20_6_apply_collection_tag_stamps_the_collection_name() {
        let v = TestVault::new();
        let obj = make_object(&v.conn, "note", "A");
        make_collection(&v.conn, "c1", "  Formula 1  ");

        let tag = apply_collection_tag(&v.conn, &obj, "c1").unwrap().expect("a tag");
        assert_eq!(tag.name, "formula 1", "normalized exactly like a typed tag");
        assert_eq!(tag_names(&v.conn, &obj), vec!["formula 1".to_string()]);

        let source: String = v
            .conn
            .query_row(
                "SELECT source FROM object_tags WHERE object_id = ?1 AND tag_id = ?2",
                params![obj, tag.id],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(source, "user", "filing is a user gesture, so the provenance is the user's");
    }

    /// The rule the user chose: an explicit "not this tag on this note" outranks an
    /// incidental filing. Note the contrast with `add_tag_core` directly above, which
    /// *does* lift the opt-out — typing the tag is changing your mind about the tag;
    /// dragging the card is not.
    #[test]
    fn v0_20_6_apply_collection_tag_honours_an_optout_and_leaves_it_standing() {
        let v = TestVault::new();
        let obj = make_object(&v.conn, "note", "A");
        make_collection(&v.conn, "c1", "Formula 1");

        let tag = add_tag_core(&v.conn, &obj, "Formula 1").unwrap();
        remove_tag_core(&v.conn, &obj, &tag.id).unwrap();
        assert_eq!(optouts(&v.conn, &obj), 1);

        assert!(apply_collection_tag(&v.conn, &obj, "c1").unwrap().is_none(), "no tag written");
        assert!(tag_names(&v.conn, &obj).is_empty());
        assert_eq!(optouts(&v.conn, &obj), 1, "and the opt-out survives — the escape hatch is permanent");
    }

    /// Filing must never fail because of a tag: `assign_to_collection_core` has already
    /// moved the Object and re-laid its box by the time this runs.
    #[test]
    fn v0_20_6_apply_collection_tag_is_a_no_op_for_a_blank_or_missing_collection() {
        let v = TestVault::new();
        let obj = make_object(&v.conn, "note", "A");
        make_collection(&v.conn, "blank", "   ");

        assert!(apply_collection_tag(&v.conn, &obj, "blank").unwrap().is_none());
        assert!(apply_collection_tag(&v.conn, &obj, "does-not-exist").unwrap().is_none());
        assert!(tag_names(&v.conn, &obj).is_empty());
        assert_eq!(list_tags_core(&v.conn).unwrap().len(), 0, "and no empty tag is created");
    }

    /// Two Collections whose names normalize identically must share one tag row —
    /// `tags.name` is UNIQUE, so a second insert would be a runtime error.
    #[test]
    fn v0_20_6_apply_collection_tag_reuses_an_existing_tag_row() {
        let v = TestVault::new();
        let a = make_object(&v.conn, "note", "A");
        let b = make_object(&v.conn, "note", "B");
        make_collection(&v.conn, "c1", "Formula 1");
        make_collection(&v.conn, "c2", "FORMULA 1");

        let t1 = apply_collection_tag(&v.conn, &a, "c1").unwrap().unwrap();
        let t2 = apply_collection_tag(&v.conn, &b, "c2").unwrap().unwrap();
        assert_eq!(t1.id, t2.id);
        assert_eq!(list_tags_core(&v.conn).unwrap().len(), 1);
    }

    fn optouts(conn: &Connection, object_id: &str) -> i64 {
        conn.query_row(
            "SELECT COUNT(*) FROM object_tag_optouts WHERE object_id = ?1",
            [object_id],
            |r| r.get(0),
        )
        .unwrap()
    }

    /// v0.14 D7: a manual `add_tag` is always `source='user'` provenance.
    #[test]
    fn v0_14_add_tag_source_is_user() {
        let v = TestVault::new();
        let obj = make_object(&v.conn, "note", "A");
        let tag = add_tag_core(&v.conn, &obj, "ferrari").unwrap();

        let source: String = v
            .conn
            .query_row(
                "SELECT source FROM object_tags WHERE object_id = ?1 AND tag_id = ?2",
                params![obj, tag.id],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(source, "user");
    }

    /// v0.31.1: the Tags tab's member list, on the real schema (where `object_tags`
    /// has a `source` column of its own). A `JOIN` here failed with "ambiguous column".
    #[test]
    fn v0_31_1_a_tags_members_are_listed() {
        let v = TestVault::new();
        let a = make_object(&v.conn, "note", "A");
        let b = make_object(&v.conn, "note", "B");
        let tag = add_tag_core(&v.conn, &a, "ferrari").unwrap();
        add_tag_core(&v.conn, &b, "ferrari").unwrap();
        make_object(&v.conn, "note", "untagged");

        let members = list_tag_members_core(&v.conn, &tag.id).unwrap();
        let mut ids: Vec<_> = members.iter().map(|o| o.id.clone()).collect();
        ids.sort();
        let mut want = vec![a, b];
        want.sort();
        assert_eq!(ids, want);
    }

    #[test]
    fn v0_8_rename_tag_collision_merges() {
        let v = TestVault::new();
        let obj = make_object(&v.conn, "note", "A");
        v.conn.execute("INSERT INTO tags (id, name) VALUES ('t1', 'ferrari')", []).unwrap();
        v.conn.execute("INSERT INTO tags (id, name) VALUES ('t2', 'f1')", []).unwrap();
        v.conn.execute("INSERT INTO object_tags (object_id, tag_id) VALUES (?1, 't1')", [&obj]).unwrap();

        let result = rename_tag_core(&v.conn, "t1", "f1").unwrap();
        assert_eq!(result.id, "t2", "renaming into an existing name should route to merge, survivor wins");

        let t1_gone: i64 = v.conn.query_row("SELECT COUNT(*) FROM tags WHERE id = 't1'", [], |r| r.get(0)).unwrap();
        assert_eq!(t1_gone, 0);
    }

    #[test]
    fn v0_8_rename_tag_drops_stale_embedding() {
        let v = TestVault::new();
        v.conn.execute("INSERT INTO tags (id, name) VALUES ('t1', 'ferrari')", []).unwrap();
        v.conn
            .execute("INSERT INTO tag_embeddings (tag_id, embedding) VALUES ('t1', ?1)", [
                serde_json::to_string(&vec![0.0f32; 768]).unwrap(),
            ])
            .unwrap();

        rename_tag_core(&v.conn, "t1", "mclaren").unwrap();

        let count: i64 =
            v.conn.query_row("SELECT COUNT(*) FROM tag_embeddings WHERE tag_id = 't1'", [], |r| r.get(0)).unwrap();
        assert_eq!(count, 0, "D5: renaming should drop the stale vector so the next Sync regenerates it");
    }

    #[test]
    fn v0_8_delete_tag_removes_memberships_without_pinning() {
        let v = TestVault::new();
        let obj = make_object(&v.conn, "note", "A");
        v.conn.execute("INSERT INTO tags (id, name) VALUES ('t1', 'ferrari')", []).unwrap();
        v.conn.execute("INSERT INTO object_tags (object_id, tag_id) VALUES (?1, 't1')", [&obj]).unwrap();

        delete_tag_core(&v.conn, "t1").unwrap();

        let membership: i64 =
            v.conn.query_row("SELECT COUNT(*) FROM object_tags WHERE tag_id = 't1'", [], |r| r.get(0)).unwrap();
        assert_eq!(membership, 0);
        let after = crate::commands::objects::fetch_one(&v.conn, &obj).unwrap();
        assert!(!after.pinned, "vocabulary-wide delete deliberately does not pin (v0.8 §5.3)");
    }

    // --- v0.31.30 (ADR-0053): a tag-link writer moves `synced_at` ---

    /// Every Object's pull watermark back to 1000, as if the phone had pulled them all.
    fn pulled(conn: &Connection) {
        conn.execute("UPDATE objects SET modified_at = 1000, synced_at = 0", []).unwrap();
    }

    fn moved(conn: &Connection, id: &str) -> bool {
        crate::commands::objects::watermark_of(conn, id).unwrap() > 1000
    }

    fn tag_id(conn: &Connection, name: &str) -> String {
        conn.query_row("SELECT id FROM tags WHERE name = ?1", [name], |r| r.get(0)).unwrap()
    }

    /// A case sets up a Vault, calls `pulled`, makes one write, and names the Objects
    /// whose watermark must move and those whose must not.
    type Case = fn(&TestVault) -> (Vec<String>, Vec<String>);

    #[test]
    fn v0_31_30_every_tag_link_write_reaches_the_phone() {
        let cases: Vec<(&str, Case)> = vec![
            ("add_tag_core", |v| {
                let (a, b) = (make_object(&v.conn, "note", "A"), make_object(&v.conn, "note", "B"));
                pulled(&v.conn);
                add_tag_core(&v.conn, &a, "ferrari").unwrap();
                (vec![a], vec![b])
            }),
            ("add_tag_core, already there", |v| {
                let a = make_object(&v.conn, "note", "A");
                add_tag_core(&v.conn, &a, "ferrari").unwrap();
                pulled(&v.conn);
                add_tag_core(&v.conn, &a, "Ferrari").unwrap();
                (vec![], vec![a])
            }),
            ("remove_tag_core", |v| {
                let a = make_object(&v.conn, "note", "A");
                let t = add_tag_core(&v.conn, &a, "ferrari").unwrap();
                pulled(&v.conn);
                remove_tag_core(&v.conn, &a, &t.id).unwrap();
                (vec![a], vec![])
            }),
            ("remove_tag_core, not there", |v| {
                let (a, b) = (make_object(&v.conn, "note", "A"), make_object(&v.conn, "note", "B"));
                let t = add_tag_core(&v.conn, &a, "ferrari").unwrap();
                pulled(&v.conn);
                remove_tag_core(&v.conn, &b, &t.id).unwrap();
                (vec![], vec![a, b])
            }),
            ("delete_tag_core", |v| {
                let (a, b, c) =
                    (make_object(&v.conn, "note", "A"), make_object(&v.conn, "note", "B"), make_object(&v.conn, "note", "C"));
                let t = add_tag_core(&v.conn, &a, "ferrari").unwrap();
                add_tag_core(&v.conn, &b, "ferrari").unwrap();
                add_tag_core(&v.conn, &c, "other").unwrap();
                pulled(&v.conn);
                delete_tag_core(&v.conn, &t.id).unwrap();
                (vec![a, b], vec![c])
            }),
            ("apply_collection_tag", |v| {
                let a = make_object(&v.conn, "note", "A");
                make_collection(&v.conn, "c1", "Racing");
                pulled(&v.conn);
                apply_collection_tag(&v.conn, &a, "c1").unwrap().expect("a tag");
                (vec![a], vec![])
            }),
            ("remove_collection_tag", |v| {
                let a = make_object(&v.conn, "note", "A");
                make_collection(&v.conn, "c1", "Racing");
                apply_collection_tag(&v.conn, &a, "c1").unwrap();
                pulled(&v.conn);
                remove_collection_tag(&v.conn, &a, "c1").unwrap();
                (vec![a], vec![])
            }),
            ("insights::actions::merge_tags", |v| {
                let (a, b) = (make_object(&v.conn, "note", "A"), make_object(&v.conn, "note", "B"));
                add_tag_core(&v.conn, &a, "f1").unwrap();
                add_tag_core(&v.conn, &b, "formula 1").unwrap();
                let (loser, survivor) = (tag_id(&v.conn, "f1"), tag_id(&v.conn, "formula 1"));
                pulled(&v.conn);
                crate::insights::actions::merge_tags(&v.conn, &loser, &survivor).unwrap();
                // B already carried the survivor; nothing about B changed.
                (vec![a], vec![b])
            }),
            ("rename_tag_core into an existing name (a merge)", |v| {
                let (a, b) = (make_object(&v.conn, "note", "A"), make_object(&v.conn, "note", "B"));
                let t = add_tag_core(&v.conn, &a, "f1").unwrap();
                add_tag_core(&v.conn, &b, "formula 1").unwrap();
                pulled(&v.conn);
                rename_tag_core(&v.conn, &t.id, "Formula 1").unwrap();
                (vec![a], vec![b])
            }),
            ("insights::actions::merge_objects", |v| {
                let (loser, survivor) = (make_object(&v.conn, "note", "L"), make_object(&v.conn, "note", "S"));
                add_tag_core(&v.conn, &loser, "ferrari").unwrap();
                pulled(&v.conn);
                crate::insights::actions::merge_objects(&v.conn, &loser, &survivor).unwrap();
                (vec![survivor], vec![])
            }),
            ("sync::insert_ai_tag", |v| {
                let a = make_object(&v.conn, "note", "A");
                let t = add_tag_core(&v.conn, &a, "ferrari").unwrap();
                remove_tag_core(&v.conn, &a, &t.id).unwrap(); // opted out
                let b = make_object(&v.conn, "note", "B");
                pulled(&v.conn);
                assert!(crate::sync::insert_ai_tag(&v.conn, &b, &t.id).unwrap());
                assert!(!crate::sync::insert_ai_tag(&v.conn, &a, &t.id).unwrap());
                (vec![b], vec![a])
            }),
        ];
        for (name, case) in cases {
            let v = TestVault::new();
            let (must, must_not) = case(&v);
            for id in &must {
                assert!(moved(&v.conn, id), "{name}: the Object's watermark must move, or the phone keeps its old tags");
                let modified: i64 =
                    v.conn.query_row("SELECT modified_at FROM objects WHERE id = ?1", [id], |r| r.get(0)).unwrap();
                assert_eq!(modified, 1000, "{name}: a tag is not a content edit (ADR-0028)");
            }
            for id in &must_not {
                assert!(!moved(&v.conn, id), "{name}: an Object whose tags didn't change stays put");
            }
        }
    }
}
