//! Obsidian vault import (v0.13, D7/D8/D13). One Tauri command
//! (`import_obsidian_vault`) wrapping a testable core (`import_obsidian_core`) —
//! the `commands::canvas::import_files_core` precedent: one transaction, walk the
//! source tree, write everything, commit or roll back as a unit.
//!
//! Two passes over the vault's `.md` files: pass 1 creates every note Object (with
//! its folder→Collection placement and tags) and builds a `resolve::LinkIndex`;
//! pass 2 re-parses each note's wikilinks against that index (now that every note
//! has an id) and rewrites the stored body to the `tsr:`/`tsr-att:` micro-syntax
//! (D3/D12). Placement/tag writes are direct SQL (D13) — never
//! `assign_to_collection_core`/`add_tag_core`, which pin; imported notes stay
//! unpinned until reviewed via the Insights tab (D8).

pub mod parse;
pub mod resolve;

use crate::commands::canvas::ensure_inbox;
use crate::commands::objects::now_ms;
use crate::vault::AppState;
use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::Ordering;
use tauri::{AppHandle, Emitter, Manager};
use uuid::Uuid;
use walkdir::WalkDir;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportProgressRust {
    pub phase: String, // 'scanning' | 'notes' | 'links' | 'attachments' | 'done'
    pub done: usize,
    pub total: usize,
    pub current_file: Option<String>,
}

/// Mirrors `@tesseract/shared` `ImportSummary` exactly.
#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportSummaryRust {
    pub batch_id: String,
    pub notes_imported: usize,
    pub collections_created: usize,
    pub tags_applied: usize,
    pub attachments_copied: usize,
    pub links_resolved: usize,
    pub links_unresolved: usize,
    pub files_skipped: usize,
}

/// Guarded by `AppState.import_running` (mirrors `sync_running`'s swap-and-check —
/// see `sync::run_sync`), so a second import can't start mid-transaction.
#[tauri::command]
pub async fn import_obsidian_vault(app: AppHandle, vault_path: String) -> Result<ImportSummaryRust, String> {
    let state = app.state::<AppState>();
    if state.import_running.swap(true, Ordering::SeqCst) {
        return Err("import already running".into());
    }
    let result = run_import(&app, &vault_path).await;
    app.state::<AppState>().import_running.store(false, Ordering::SeqCst);
    result
}

async fn run_import(app: &AppHandle, vault_path: &str) -> Result<ImportSummaryRust, String> {
    let tesseract_vault = app
        .state::<AppState>()
        .vault
        .lock()
        .unwrap()
        .clone()
        .ok_or("vault not initialized")?;
    let obsidian_root = PathBuf::from(vault_path);
    let batch_id = Uuid::now_v7().to_string();

    let app_for_progress = app.clone();
    let mut last_emit = std::time::Instant::now();
    let on_progress = move |progress: ImportProgressRust| {
        let is_done = progress.phase == "done";
        if is_done || last_emit.elapsed().as_millis() > 250 {
            last_emit = std::time::Instant::now();
            let _ = app_for_progress.emit("obsidian-import-progress", progress);
        }
    };

    let state = app.state::<AppState>();
    let guard = state.db.lock().unwrap();
    let conn = guard.as_ref().ok_or("vault not initialized")?;
    import_obsidian_core(conn, &tesseract_vault, &obsidian_root, &batch_id, on_progress)
}

/// A `.md` file found under the vault root, with the path bits later steps need.
struct MdEntry {
    abs_path: PathBuf,
    /// Forward-slash relative path, no extension — the LinkIndex key and (minus its
    /// last segment) the Collection name.
    rel_no_ext: String,
    /// `rel_no_ext`'s directory portion; empty for vault-root files (D13: no Collection).
    folder: String,
    /// Filename stem — the imported note's title (D11: title never re-derived after).
    stem: String,
}

struct PendingNote {
    object_id: String,
    /// Frontmatter-stripped body as written in pass 1 — re-parsed for wikilinks in
    /// pass 2 once every note has an id to resolve against.
    body: String,
}

fn mime_for_ext(ext: &str) -> Option<&'static str> {
    match ext {
        "png" => Some("image/png"),
        "jpg" | "jpeg" => Some("image/jpeg"),
        "gif" => Some("image/gif"),
        "webp" => Some("image/webp"),
        "bmp" => Some("image/bmp"),
        "svg" => Some("image/svg+xml"),
        _ => None,
    }
}

fn find_or_create_tag(conn: &Connection, name: &str) -> Result<String, String> {
    let existing: Option<String> = conn
        .query_row("SELECT id FROM tags WHERE name = ?1", [name], |r| r.get(0))
        .optional()
        .map_err(|e| e.to_string())?;
    match existing {
        Some(id) => Ok(id),
        None => {
            let id = Uuid::now_v7().to_string();
            conn.execute("INSERT INTO tags (id, name) VALUES (?1, ?2)", params![id, name])
                .map_err(|e| e.to_string())?;
            Ok(id)
        }
    }
}

/// The testable core (no `AppHandle` needed — `TestVault` + a real temp fixture
/// vault on disk is enough). One `unchecked_transaction()` for the whole import
/// (`commands::canvas::import_files_core` precedent): any failure rolls back the
/// batch rather than leaving half-imported notes.
pub(crate) fn import_obsidian_core(
    conn: &Connection,
    tesseract_vault: &Path,
    obsidian_root: &Path,
    batch_id: &str,
    mut on_progress: impl FnMut(ImportProgressRust),
) -> Result<ImportSummaryRust, String> {
    let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;

    // --- Walk: collect .md files and every other file (candidate image embeds),
    // skipping .obsidian/, .trash/, and any other dotfile/dotdir (both happen to be
    // dotdirs, so one name-based rule covers both).
    let mut md_entries: Vec<MdEntry> = Vec::new();
    let mut image_files: HashMap<String, PathBuf> = HashMap::new();

    let walker = WalkDir::new(obsidian_root)
        .into_iter()
        .filter_entry(|e| e.file_name().to_str().map(|s| !s.starts_with('.')).unwrap_or(true));
    for entry in walker {
        let Ok(entry) = entry else { continue };
        if !entry.file_type().is_file() {
            continue;
        }
        let path = entry.path();
        let rel = path.strip_prefix(obsidian_root).unwrap_or(path);
        let rel_str = rel.to_string_lossy().replace('\\', "/");
        let ext = path
            .extension()
            .and_then(|e| e.to_str())
            .map(|s| s.to_ascii_lowercase())
            .unwrap_or_default();
        if ext == "md" {
            let rel_no_ext = rel.with_extension("").to_string_lossy().replace('\\', "/");
            let folder = match rel_no_ext.rfind('/') {
                Some(pos) => rel_no_ext[..pos].to_string(),
                None => String::new(),
            };
            let stem = path.file_stem().and_then(|s| s.to_str()).unwrap_or("Untitled").to_string();
            md_entries.push(MdEntry { abs_path: path.to_path_buf(), rel_no_ext, folder, stem });
        } else {
            image_files.insert(rel_str, path.to_path_buf());
        }
    }
    on_progress(ImportProgressRust {
        phase: "scanning".to_string(),
        done: md_entries.len(),
        total: md_entries.len(),
        current_file: None,
    });

    // --- Pass 1: create every note Object, its folder→Collection placement + tags.
    let inbox_id = ensure_inbox(&tx).map_err(|e| e.to_string())?;
    let mut collections_cache: HashMap<String, String> = HashMap::new();
    let mut collections_created = 0usize;
    let mut collection_members: HashMap<String, Vec<String>> = HashMap::new();
    let mut notes_for_index: Vec<(String, String)> = Vec::new();
    let mut pending: Vec<PendingNote> = Vec::new();
    let mut tags_applied = 0usize;

    for (i, entry) in md_entries.iter().enumerate() {
        on_progress(ImportProgressRust {
            phase: "notes".to_string(),
            done: i,
            total: md_entries.len(),
            current_file: Some(entry.rel_no_ext.clone()),
        });

        let raw = std::fs::read_to_string(&entry.abs_path)
            .map_err(|e| format!("{}: {e}", entry.abs_path.display()))?;
        let (frontmatter, body) = parse::split_frontmatter(&raw);
        let body = body.to_string();
        let mask = parse::code_mask(&body);

        let mut raw_tags: Vec<String> = Vec::new();
        if let Some(fm) = frontmatter {
            raw_tags.extend(parse::frontmatter_tags(fm));
        }
        raw_tags.extend(parse::inline_tags(&body, &mask));

        let collection_id: Option<String> = if entry.folder.is_empty() {
            None
        } else if let Some(id) = collections_cache.get(&entry.folder) {
            Some(id.clone())
        } else {
            let existing: Option<String> = tx
                .query_row(
                    "SELECT id FROM collections WHERE name = ?1 AND created_by = 'user'",
                    [&entry.folder],
                    |r| r.get(0),
                )
                .optional()
                .map_err(|e| e.to_string())?;
            let id = match existing {
                Some(id) => id,
                None => {
                    let id = Uuid::now_v7().to_string();
                    tx.execute(
                        "INSERT INTO collections (id, name, created_by, created_at) VALUES (?1, ?2, 'user', ?3)",
                        params![id, entry.folder, now_ms()],
                    )
                    .map_err(|e| e.to_string())?;
                    collections_created += 1;
                    id
                }
            };
            collections_cache.insert(entry.folder.clone(), id.clone());
            Some(id)
        };

        // D13: direct write, never assign_to_collection_core (which pins). Foldered
        // notes share the inbox canvas (their box lives on it); root notes stay
        // canvas_id NULL — ensure_inbox's own NULL backfill grids them below.
        let object_id = Uuid::now_v7().to_string();
        let now = now_ms();
        let canvas_id_for_insert = collection_id.as_ref().map(|_| inbox_id.clone());
        tx.execute(
            "INSERT INTO objects (id, type, title, content, source, created_at, modified_at, \
             primary_collection_id, canvas_id, content_format) \
             VALUES (?1, 'note', ?2, ?3, 'import', ?4, ?4, ?5, ?6, 'markdown')",
            params![object_id, entry.stem, body, now, collection_id, canvas_id_for_insert],
        )
        .map_err(|e| e.to_string())?;

        if let Some(cid) = &collection_id {
            collection_members.entry(cid.clone()).or_default().push(object_id.clone());
        }

        // D13: direct write, never add_tag_core (which pins).
        for raw_tag in &raw_tags {
            let name = crate::commands::tags::normalize(raw_tag);
            if name.is_empty() {
                continue;
            }
            let tag_id = find_or_create_tag(&tx, &name)?;
            let changed = tx
                .execute(
                    "INSERT OR IGNORE INTO object_tags (object_id, tag_id) VALUES (?1, ?2)",
                    params![object_id, tag_id],
                )
                .map_err(|e| e.to_string())?;
            if changed > 0 {
                tags_applied += 1;
            }
        }

        notes_for_index.push((object_id.clone(), entry.rel_no_ext.clone()));
        pending.push(PendingNote { object_id, body });
    }

    // --- Canvas geometry: grid-place new Collection boxes below existing Inbox
    // content (materialize's cascade — sync::mod's box-creation precedent), then
    // grid this batch's members inside each box (place_object_in_box's per-member math).
    {
        let content_bottom: f64 = tx
            .query_row(
                "SELECT COALESCE(MAX(canvas_y), 0) FROM objects WHERE canvas_id = ?1 AND deleted_at IS NULL",
                [&inbox_id],
                |r| r.get(0),
            )
            .unwrap_or(0.0);
        let mut cursor = (100.0f64, content_bottom + crate::sync::config::CELL_H + 120.0);
        const COLS: usize = 4;
        const HEADER: f64 = 40.0;

        for (collection_id, member_ids) in &collection_members {
            if member_ids.is_empty() {
                continue;
            }
            let existing_bounds: Option<(f64, f64, f64, f64)> = tx
                .query_row(
                    "SELECT canvas_box_x, canvas_box_y, canvas_box_w, canvas_box_h FROM collections WHERE id = ?1",
                    [collection_id],
                    |r| {
                        Ok((
                            r.get::<_, Option<f64>>(0)?,
                            r.get::<_, Option<f64>>(1)?,
                            r.get::<_, Option<f64>>(2)?,
                            r.get::<_, Option<f64>>(3)?,
                        ))
                    },
                )
                .optional()
                .map_err(|e| e.to_string())?
                .and_then(|(x, y, w, h)| match (x, y, w, h) {
                    (Some(x), Some(y), Some(w), Some(h)) => Some((x, y, w, h)),
                    _ => None,
                });

            let (bx, by, bw) = match existing_bounds {
                Some((x, y, w, _h)) => (x, y, w),
                None => {
                    let rows = member_ids.len().div_ceil(COLS).max(1);
                    let bw = COLS as f64 * crate::sync::config::CELL_W + 2.0 * crate::sync::config::BOX_PAD;
                    let bh = rows as f64 * crate::sync::config::CELL_H + HEADER + 2.0 * crate::sync::config::BOX_PAD;
                    if cursor.0 + bw > 100.0 + 3.0 * (bw + crate::sync::config::BOX_PAD) {
                        cursor.0 = 100.0;
                        cursor.1 += bh + crate::sync::config::BOX_PAD + 60.0;
                    }
                    let (x, y) = cursor;
                    cursor.0 += bw + crate::sync::config::BOX_PAD + 40.0;
                    tx.execute(
                        "UPDATE collections SET canvas_box_x=?1, canvas_box_y=?2, canvas_box_w=?3, canvas_box_h=?4 WHERE id=?5",
                        params![x, y, bw, bh, collection_id],
                    )
                    .map_err(|e| e.to_string())?;
                    (x, y, bw)
                }
            };

            let cols_inner =
                ((bw - 2.0 * crate::sync::config::BOX_PAD) / crate::sync::config::CELL_W).floor().max(1.0) as usize;
            let placeholders: Vec<String> =
                member_ids.iter().enumerate().map(|(i, _)| format!("?{}", i + 2)).collect();
            let sql = format!(
                "SELECT COUNT(*) FROM objects WHERE primary_collection_id = ?1 AND deleted_at IS NULL AND id NOT IN ({})",
                placeholders.join(",")
            );
            let mut existing_count: i64 = {
                let mut stmt = tx.prepare(&sql).map_err(|e| e.to_string())?;
                let mut p: Vec<&dyn rusqlite::ToSql> = vec![collection_id];
                for id in member_ids {
                    p.push(id);
                }
                stmt.query_row(p.as_slice(), |r| r.get(0)).map_err(|e| e.to_string())?
            };

            for member_id in member_ids {
                let slot = existing_count as usize;
                let col = slot % cols_inner;
                let row = slot / cols_inner;
                let x = bx + crate::sync::config::BOX_PAD + col as f64 * crate::sync::config::CELL_W;
                let y = by + HEADER + crate::sync::config::BOX_PAD + row as f64 * crate::sync::config::CELL_H;
                tx.execute(
                    "UPDATE objects SET canvas_x = ?1, canvas_y = ?2 WHERE id = ?3",
                    params![x, y, member_id],
                )
                .map_err(|e| e.to_string())?;
                existing_count += 1;
            }
        }
    }

    // Root-level (Inbox) notes were left canvas_id NULL — ensure_inbox's own
    // one-shot backfill grids them, same mechanism the v0.11 phone-push path reuses.
    ensure_inbox(&tx).map_err(|e| e.to_string())?;

    // --- Pass 2: resolve wikilinks/embeds now that every note has an id, rewrite
    // bodies, THEN enqueue embed/enrichment jobs (content is final at this point).
    let link_index = resolve::LinkIndex::build(&notes_for_index);
    let image_entries: Vec<(String, String)> =
        image_files.keys().map(|k| (k.clone(), k.clone())).collect();
    let image_index = resolve::LinkIndex::build(&image_entries);

    let mut links_resolved = 0usize;
    let mut links_unresolved = 0usize;
    let mut attachments_copied = 0usize;
    let mut files_skipped = 0usize;
    let total_pending = pending.len();

    for (i, note) in pending.iter().enumerate() {
        on_progress(ImportProgressRust {
            phase: "links".to_string(),
            done: i,
            total: total_pending,
            current_file: None,
        });

        let mask = parse::code_mask(&note.body);
        let refs = parse::wikilink_refs(&note.body, &mask);
        let mut resolutions: Vec<(parse::WikilinkRef, parse::Resolution)> = Vec::with_capacity(refs.len());

        for r in refs {
            if r.embed {
                let resolved_path = image_index.resolve(&r.target);
                let resolution = match resolved_path.and_then(|p| image_files.get(&p).map(|abs| (p, abs.clone()))) {
                    Some((rel_path, abs_path)) => {
                        let ext = Path::new(&rel_path)
                            .extension()
                            .and_then(|e| e.to_str())
                            .map(|s| s.to_ascii_lowercase())
                            .unwrap_or_default();
                        match mime_for_ext(&ext) {
                            Some(mime) => {
                                on_progress(ImportProgressRust {
                                    phase: "attachments".to_string(),
                                    done: attachments_copied,
                                    total: 0,
                                    current_file: Some(rel_path.clone()),
                                });
                                match crate::commands::attachments::persist_attachment_from_path(
                                    &tx,
                                    tesseract_vault,
                                    &note.object_id,
                                    &abs_path,
                                    mime,
                                ) {
                                    Ok(att) => {
                                        attachments_copied += 1;
                                        parse::Resolution::ImageAttachment(att.id)
                                    }
                                    Err(_) => {
                                        files_skipped += 1;
                                        parse::Resolution::Unresolved
                                    }
                                }
                            }
                            None => {
                                files_skipped += 1; // non-image embed target — skipped, not "unresolved" (D4 is note-link semantics)
                                parse::Resolution::Unresolved
                            }
                        }
                    }
                    None => {
                        files_skipped += 1; // embed target not among the vault's files
                        parse::Resolution::Unresolved
                    }
                };
                resolutions.push((r, resolution));
            } else {
                match link_index.resolve(&r.target) {
                    Some(target_id) => {
                        tx.execute(
                            "INSERT OR IGNORE INTO relationships (id, from_object_id, to_object_id, type, origin, created_at) \
                             VALUES (?1, ?2, ?3, 'relatedTo', 'manual_wikilink', ?4)",
                            params![Uuid::now_v7().to_string(), note.object_id, target_id, now_ms()],
                        )
                        .map_err(|e| e.to_string())?;
                        links_resolved += 1;
                        resolutions.push((r, parse::Resolution::Note(target_id)));
                    }
                    None => {
                        links_unresolved += 1;
                        resolutions.push((r, parse::Resolution::Unresolved));
                    }
                }
            }
        }

        let rewritten = parse::rewrite_body(&note.body, &resolutions);
        tx.execute("UPDATE objects SET content = ?1 WHERE id = ?2", params![rewritten, note.object_id])
            .map_err(|e| e.to_string())?;

        crate::jobs::enqueue_embed(&tx, &note.object_id).map_err(|e| e.to_string())?;
        crate::jobs::enqueue_embed_image(&tx, &note.object_id).map_err(|e| e.to_string())?;
        crate::jobs::enqueue_enrichment(&tx, &note.object_id).map_err(|e| e.to_string())?;
    }

    // --- One `import_placement` insight per touched Collection (D8) — never per note.
    for (collection_id, member_ids) in &collection_members {
        if member_ids.is_empty() {
            continue;
        }
        let collection_name: String = tx
            .query_row("SELECT name FROM collections WHERE id = ?1", [collection_id], |r| r.get(0))
            .map_err(|e| e.to_string())?;
        let payload = serde_json::json!({
            "batchId": batch_id,
            "collectionId": collection_id,
            "collectionName": collection_name,
            "objectIds": member_ids,
        });
        let dedupe_key = format!("import_placement:{batch_id}:{collection_id}");
        tx.execute(
            "INSERT OR IGNORE INTO insights (id, kind, payload, dedupe_key, status, created_at) \
             VALUES (?1, 'import_placement', ?2, ?3, 'pending', ?4)",
            params![Uuid::now_v7().to_string(), payload.to_string(), dedupe_key, now_ms()],
        )
        .map_err(|e| e.to_string())?;
    }

    tx.commit().map_err(|e| e.to_string())?;

    on_progress(ImportProgressRust {
        phase: "done".to_string(),
        done: total_pending,
        total: total_pending,
        current_file: None,
    });

    Ok(ImportSummaryRust {
        batch_id: batch_id.to_string(),
        notes_imported: pending.len(),
        collections_created,
        tags_applied,
        attachments_copied,
        links_resolved,
        links_unresolved,
        files_skipped,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::TestVault;

    struct FixtureVault {
        dir: PathBuf,
    }

    impl FixtureVault {
        fn new() -> Self {
            let dir = std::env::temp_dir().join(format!("tesseract_obsidian_fixture_{}", Uuid::now_v7()));
            std::fs::create_dir_all(&dir).unwrap();
            Self { dir }
        }

        fn write(&self, rel_path: &str, content: &str) {
            let path = self.dir.join(rel_path);
            if let Some(parent) = path.parent() {
                std::fs::create_dir_all(parent).unwrap();
            }
            std::fs::write(path, content).unwrap();
        }

        fn path(&self) -> &Path {
            &self.dir
        }
    }

    impl Drop for FixtureVault {
        fn drop(&mut self) {
            std::fs::remove_dir_all(&self.dir).ok();
        }
    }

    fn run_import(v: &TestVault, fixture: &FixtureVault, batch_id: &str) -> ImportSummaryRust {
        import_obsidian_core(&v.conn, v.vault_path(), fixture.path(), batch_id, |_| {}).unwrap()
    }

    #[test]
    fn v0_13_import_creates_one_collection_per_folder_not_per_note() {
        let v = TestVault::new();
        let fx = FixtureVault::new();
        fx.write("Projects/Work/One.md", "first note");
        fx.write("Projects/Work/Two.md", "second note");

        let summary = run_import(&v, &fx, "batch1");
        assert_eq!(summary.notes_imported, 2);
        assert_eq!(summary.collections_created, 1, "one Collection per folder, not per note");

        let count: i64 = v
            .conn
            .query_row("SELECT COUNT(*) FROM collections WHERE name = 'Projects/Work'", [], |r| r.get(0))
            .unwrap();
        assert_eq!(count, 1);
    }

    #[test]
    fn v0_13_root_level_note_has_no_collection_and_is_unpinned() {
        let v = TestVault::new();
        let fx = FixtureVault::new();
        fx.write("RootNote.md", "lives in Inbox");

        run_import(&v, &fx, "batch1");

        let (coll, pinned): (Option<String>, i64) = v
            .conn
            .query_row(
                "SELECT primary_collection_id, pinned FROM objects WHERE title = 'RootNote'",
                [],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap();
        assert_eq!(coll, None, "root-level notes land in Inbox unfiled");
        assert_eq!(pinned, 0);
    }

    #[test]
    fn v0_13_foldered_note_is_placed_but_unpinned() {
        let v = TestVault::new();
        let fx = FixtureVault::new();
        fx.write("Area/Note.md", "body");

        run_import(&v, &fx, "batch1");

        let (coll, pinned): (Option<String>, i64) = v
            .conn
            .query_row("SELECT primary_collection_id, pinned FROM objects WHERE title = 'Note'", [], |r| {
                Ok((r.get(0)?, r.get(1)?))
            })
            .unwrap();
        assert!(coll.is_some(), "D13: placement is a direct write, still applied");
        assert_eq!(pinned, 0, "D13: placement never pins (unlike assign_to_collection_core)");
    }

    #[test]
    fn v0_13_tags_attached_without_pinning() {
        let v = TestVault::new();
        let fx = FixtureVault::new();
        fx.write("Tagged.md", "---\ntags: [alpha]\n---\nbody with #beta inline");

        let summary = run_import(&v, &fx, "batch1");
        assert_eq!(summary.tags_applied, 2);

        let pinned: i64 = v.conn.query_row("SELECT pinned FROM objects WHERE title = 'Tagged'", [], |r| r.get(0)).unwrap();
        assert_eq!(pinned, 0, "D13: tag attachment never pins (unlike add_tag_core)");

        let tag_count: i64 = v
            .conn
            .query_row("SELECT COUNT(*) FROM tags WHERE name IN ('alpha', 'beta')", [], |r| r.get(0))
            .unwrap();
        assert_eq!(tag_count, 2);
    }

    #[test]
    fn v0_13_nested_tag_stored_flat() {
        let v = TestVault::new();
        let fx = FixtureVault::new();
        fx.write("Nested.md", "filed under #a/b");

        run_import(&v, &fx, "batch1");

        let count: i64 = v.conn.query_row("SELECT COUNT(*) FROM tags WHERE name = 'a/b'", [], |r| r.get(0)).unwrap();
        assert_eq!(count, 1, "D6: nested tags stored as a single flat 'a/b' tag row");
    }

    #[test]
    fn v0_13_wikilink_creates_deduped_relationship() {
        let v = TestVault::new();
        let fx = FixtureVault::new();
        fx.write("Target.md", "the target note");
        fx.write("Source.md", "see [[Target]] and again [[Target]]");

        let summary = run_import(&v, &fx, "batch1");
        assert_eq!(summary.links_resolved, 2, "both occurrences resolve");

        let count: i64 =
            v.conn.query_row("SELECT COUNT(*) FROM relationships WHERE origin = 'manual_wikilink'", [], |r| r.get(0)).unwrap();
        assert_eq!(count, 1, "UNIQUE(from,to,type) dedupes the repeated reference to one row");

        let content: String = v.conn.query_row("SELECT content FROM objects WHERE title = 'Source'", [], |r| r.get(0)).unwrap();
        assert!(content.contains("[[tsr:"), "resolved links are rewritten to the tsr: micro-syntax");
    }

    #[test]
    fn v0_13_unresolved_wikilink_leaves_body_untouched_and_no_relationship() {
        let v = TestVault::new();
        let fx = FixtureVault::new();
        fx.write("Lonely.md", "a link to [[Nowhere]] that doesn't exist");

        let summary = run_import(&v, &fx, "batch1");
        assert_eq!(summary.links_unresolved, 1);

        let count: i64 = v.conn.query_row("SELECT COUNT(*) FROM relationships", [], |r| r.get(0)).unwrap();
        assert_eq!(count, 0);

        let content: String = v.conn.query_row("SELECT content FROM objects WHERE title = 'Lonely'", [], |r| r.get(0)).unwrap();
        assert_eq!(content, "a link to [[Nowhere]] that doesn't exist");
    }

    #[test]
    fn v0_13_image_embed_copies_attachment_and_rewrites_body() {
        let v = TestVault::new();
        let fx = FixtureVault::new();
        fx.write("Note.md", "see ![[photo.png]] above");
        fx.write("photo.png", "fake png bytes");

        let summary = run_import(&v, &fx, "batch1");
        assert_eq!(summary.attachments_copied, 1);

        let att_count: i64 = v.conn.query_row("SELECT COUNT(*) FROM attachments", [], |r| r.get(0)).unwrap();
        assert_eq!(att_count, 1);

        let content: String = v.conn.query_row("SELECT content FROM objects WHERE title = 'Note'", [], |r| r.get(0)).unwrap();
        assert!(content.contains("tsr-att://"), "embed rewritten to tsr-att: micro-syntax, got: {content}");
    }

    #[test]
    fn v0_13_one_insight_per_collection_with_correct_object_ids() {
        let v = TestVault::new();
        let fx = FixtureVault::new();
        fx.write("Area/One.md", "a");
        fx.write("Area/Two.md", "b");
        fx.write("RootNote.md", "c"); // no collection — no insight for it

        run_import(&v, &fx, "batch1");

        let count: i64 =
            v.conn.query_row("SELECT COUNT(*) FROM insights WHERE kind = 'import_placement'", [], |r| r.get(0)).unwrap();
        assert_eq!(count, 1, "one insight per touched Collection, not per note, and none for root notes");

        let payload: String =
            v.conn.query_row("SELECT payload FROM insights WHERE kind = 'import_placement'", [], |r| r.get(0)).unwrap();
        let v: serde_json::Value = serde_json::from_str(&payload).unwrap();
        let object_ids = v["objectIds"].as_array().unwrap();
        assert_eq!(object_ids.len(), 2);
    }

    #[test]
    fn v0_13_import_enqueues_embed_and_enrichment_jobs() {
        let v = TestVault::new();
        let fx = FixtureVault::new();
        fx.write("Note.md", "some real body text for embedding");

        run_import(&v, &fx, "batch1");

        let embed_jobs: i64 = v
            .conn
            .query_row("SELECT COUNT(*) FROM sync_jobs WHERE job_type = 'embed_text' AND status = 'pending'", [], |r| r.get(0))
            .unwrap();
        assert_eq!(embed_jobs, 1, "content is final before enqueue_embed runs (pass 2, after link rewrite)");
    }
}
