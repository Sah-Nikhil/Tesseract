//! v0.35 (ADR-0055): note version history.
//!
//! Every `note` Object keeps earlier versions of its content in `object_versions`
//! (migration 0025). Versions are written only here, by the Rust core:
//!
//! - **Recording.** Every write path that changes a Note's `content` calls
//!   [`record_version_if_due`] after the write: the new content becomes a version when
//!   the Note's newest version is [`VERSION_INTERVAL_MS`] old or older (or there is none)
//!   and the content differs from it. Autosave frequency is unchanged; this only decides
//!   which saves are kept. The writers are `patch_object_core_from` (the desktop's
//!   `update_object` and the phone's `PATCH /objects/:id`), `upsert_object_core` (the
//!   phone's push), `insert_object` (a Note created with content) and the Obsidian
//!   import. A test (`v0_35_every_note_content_writer_records_a_version`) scans the crate
//!   for a new writer that forgets.
//! - **Checkpoint.** `checkpoint_note_version` records the current content when it
//!   differs from the newest version, at any age. The Notes screen calls it when the user
//!   leaves a Note, after the editor's pending autosave has landed.
//! - **Restore** (desktop only) records the current content as a `restore` version, then
//!   writes the old one through the normal update path, so the phone gets it by Sync.
//! - **Retention.** `config.json` `versionHistoryDays`; [`prune_versions_core`] runs at
//!   startup and once a day ([`spawn_prune_loop`]).

use crate::commands::objects::{fetch_one, now_ms, patch_object_core_from};
use crate::models::{ObjectPatch, TesseractObject};
use crate::vault::AppState;
use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;
use std::collections::HashSet;
use tauri::{AppHandle, Manager, State};
use uuid::Uuid;

/// A new version is due once the newest is this old (ADR-0055: "every 5 minutes of
/// editing"). Saves in between overwrite the Note without leaving a version.
pub(crate) const VERSION_INTERVAL_MS: i64 = 5 * 60 * 1000;

const HOUR_MS: i64 = 60 * 60 * 1000;
const DAY_MS: i64 = 24 * HOUR_MS;

/// Where the edit that produced a version came from. Spelled exactly as the
/// `object_versions.source` CHECK and the shared `ObjectVersionSource` type.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum VersionSource {
    Desktop,
    Phone,
    /// The content a restore replaced.
    Restore,
}

impl VersionSource {
    /// What `objects.content_source` stores for a body this source wrote (migration
    /// 0025): a restore is a desktop write.
    pub(crate) fn content_source(self) -> &'static str {
        match self {
            VersionSource::Phone => "phone",
            VersionSource::Desktop | VersionSource::Restore => "desktop",
        }
    }

    fn as_str(self) -> &'static str {
        match self {
            VersionSource::Desktop => "desktop",
            VersionSource::Phone => "phone",
            VersionSource::Restore => "restore",
        }
    }
}

/// One row of a Note's history without its body. Mirrors `ObjectVersionSummary` in
/// `packages/shared/src/api.ts`; the phone reads it over HTTP, so the field names are
/// the contract.
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ObjectVersionSummary {
    pub id: String,
    pub object_id: String,
    pub title: Option<String>,
    pub created_at: i64,
    pub source: String,
    pub byte_len: i64,
    /// v0.36 (ADR-0055 Amendment 5): desktop typing a refused save couldn't write
    /// (`record_draft_core`), never the note's stored body. The desktop's History labels it
    /// "Unsaved typing". Additive on the HTTP contract (`isDraft`); the phone doesn't show it yet.
    pub is_draft: bool,
}

/// `GET /objects/:id/versions`'s body (`ObjectVersionsResponse`), newest first.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ObjectVersionsResponse {
    pub versions: Vec<ObjectVersionSummary>,
}

/// One version with its body (`ObjectVersionResponse`), encoded exactly as
/// `objects.content` is for that format.
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ObjectVersion {
    pub id: String,
    pub object_id: String,
    pub title: Option<String>,
    pub created_at: i64,
    pub source: String,
    pub byte_len: i64,
    pub content: String,
    pub content_format: String,
    /// v0.36 (ADR-0055 Amendment 5): see `ObjectVersionSummary::is_draft`.
    pub is_draft: bool,
}

/// The Note as stored, for the recorder. `None` when the Object is missing or is not a
/// Note — other types have no history (ADR-0055).
fn read_note(conn: &Connection, id: &str) -> rusqlite::Result<Option<(Option<String>, Option<String>, String)>> {
    conn.query_row(
        "SELECT type, title, content, content_format FROM objects WHERE id = ?1",
        [id],
        |r| Ok((r.get::<_, String>(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
    )
    .optional()
    .map(|row| row.and_then(|(kind, title, content, format)| (kind == "note").then_some((title, content, format))))
}

/// The newest version's time, body, format and title, if the Note has any — drafts left out
/// (v0.36, ADR-0055 Amendment 5): a draft was never the stored body, so it neither hides a
/// duplicate of the stored body nor restarts the 5-minute window.
type NewestVersion = (i64, String, String, Option<String>);
fn newest_version(conn: &Connection, object_id: &str) -> rusqlite::Result<Option<NewestVersion>> {
    conn.query_row(
        "SELECT created_at, content, content_format, title FROM object_versions WHERE object_id = ?1 AND is_draft = 0 \
         ORDER BY created_at DESC, id DESC LIMIT 1",
        [object_id],
        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
    )
    .optional()
}

/// The newest (non-draft) version's id when it holds exactly this title, body and format.
fn newest_version_exact(
    conn: &Connection,
    object_id: &str,
    title: Option<&str>,
    content: &str,
    format: &str,
) -> rusqlite::Result<Option<String>> {
    let newest: Option<(String, Option<String>, String, String)> = conn
        .query_row(
            "SELECT id, title, content, content_format FROM object_versions WHERE object_id = ?1 AND is_draft = 0 \
             ORDER BY created_at DESC, id DESC LIMIT 1",
            [object_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )
        .optional()?;
    Ok(newest.and_then(|(id, t, c, f)| (t.as_deref() == title && c == content && f == format).then_some(id)))
}

/// The newest draft's body, for the draft recorder's own duplicate check.
fn newest_draft(conn: &Connection, object_id: &str) -> rusqlite::Result<Option<(String, String)>> {
    conn.query_row(
        "SELECT content, content_format FROM object_versions WHERE object_id = ?1 AND is_draft = 1 \
         ORDER BY created_at DESC, id DESC LIMIT 1",
        [object_id],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )
    .optional()
}

/// v0.36 (ADR-0055 Amendment 5): `object_versions.is_draft` is in migration 0025, which is
/// unreleased; a Vault copy that ran an earlier 0025 (the test desktop's) lacks it. Added
/// here, once, when missing. Called by `db::open`; never fails the open.
pub(crate) fn ensure_draft_column(conn: &Connection) {
    let has = conn
        .prepare("SELECT 1 FROM pragma_table_info('object_versions') WHERE name = 'is_draft'")
        .and_then(|mut s| s.exists([]))
        .unwrap_or(true);
    if !has {
        if let Err(e) = conn.execute_batch("ALTER TABLE object_versions ADD COLUMN is_draft INTEGER NOT NULL DEFAULT 0") {
            eprintln!("[tesseract] could not add object_versions.is_draft: {e}");
        }
    }
}

fn insert_version(
    conn: &Connection,
    object_id: &str,
    title: Option<&str>,
    content: &str,
    content_format: &str,
    source: VersionSource,
    now: i64,
) -> rusqlite::Result<String> {
    insert_version_marked(conn, object_id, title, content, content_format, source, now, false)
}

#[allow(clippy::too_many_arguments)]
fn insert_version_marked(
    conn: &Connection,
    object_id: &str,
    title: Option<&str>,
    content: &str,
    content_format: &str,
    source: VersionSource,
    now: i64,
    draft: bool,
) -> rusqlite::Result<String> {
    let id = Uuid::now_v7().to_string();
    conn.execute(
        "INSERT INTO object_versions (id, object_id, title, content, content_format, source, byte_len, created_at, is_draft) \
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
        params![id, object_id, title, content, content_format, source.as_str(), content.len() as i64, now, draft],
    )?;
    Ok(id)
}

/// Whether to keep the Note's current content as a version.
#[derive(Clone, Copy, PartialEq, Eq)]
enum When {
    /// A save: only once the newest version is `VERSION_INTERVAL_MS` old.
    Due,
    /// Leaving the Note: whenever the content changed, at any age.
    Checkpoint,
}

fn record_at(conn: &Connection, object_id: &str, source: VersionSource, now: i64, when: When) -> rusqlite::Result<bool> {
    let Some((title, content, format)) = read_note(conn, object_id)? else {
        return Ok(false);
    };
    // An empty Note is not worth a version: a fresh "New note" saves an empty doc
    // before the first keystroke, and that would fill every history with blanks.
    // v0.36 (ADR-0055 Amendment 8): a Note with a title is not empty, even with no body, so a
    // title-only Note has history; only a Note with neither title nor body is skipped.
    let title_blank = title.as_deref().is_none_or(|t| t.trim().is_empty());
    let body_blank = content.as_deref().is_none_or(|c| is_blank(c, &format));
    if title_blank && body_blank {
        return Ok(false);
    }
    let content = content.unwrap_or_default();
    if let Some((at, newest, newest_format, newest_title)) = newest_version(conn, object_id)? {
        // Amendment 8: a title change on its own is a change.
        if newest == content && newest_format == format && newest_title == title {
            return Ok(false);
        }
        if when == When::Due && now - at < VERSION_INTERVAL_MS {
            return Ok(false);
        }
    }
    insert_version(conn, object_id, title.as_deref(), &content, &format, source, now)?;
    Ok(true)
}

/// Blank text, or a Tiptap document with no text and no image in it.
fn is_blank(content: &str, format: &str) -> bool {
    if content.trim().is_empty() {
        return true;
    }
    if format != "tiptap" {
        return false;
    }
    match serde_json::from_str::<serde_json::Value>(content) {
        Ok(doc) => !doc_has_substance(&doc),
        // Not JSON: a v0.1 plain-text note, which has text.
        Err(_) => false,
    }
}

fn doc_has_substance(node: &serde_json::Value) -> bool {
    if node.get("text").and_then(|t| t.as_str()).is_some_and(|t| !t.trim().is_empty()) {
        return true;
    }
    // Any leaf other than a paragraph or hard break carries something (an image, a
    // horizontal rule, a wikilink).
    let kind = node.get("type").and_then(|t| t.as_str()).unwrap_or("");
    let children = node.get("content").and_then(|c| c.as_array());
    match children {
        Some(kids) if !kids.is_empty() => kids.iter().any(doc_has_substance),
        _ => !matches!(kind, "doc" | "paragraph" | "hardBreak" | "text" | "heading" | ""),
    }
}

/// The one helper every writer of a Note's `content` calls after its write (ADR-0055).
/// Records the content now stored when it differs from the newest version and that
/// version is at least `VERSION_INTERVAL_MS` old, or there is none. Does nothing for
/// any other Object type, a missing Object, or an empty Note.
pub(crate) fn record_version_if_due(conn: &Connection, object_id: &str, source: VersionSource) -> rusqlite::Result<bool> {
    record_at(conn, object_id, source, now_ms(), When::Due)
}

/// `checkpoint_note_version`'s body: records the current content whenever it differs
/// from the newest version, regardless of age.
///
/// v0.35 review: labelled by whoever wrote the body (`objects.content_source`), not by the
/// desktop that happens to be leaving the Note. A phone edit that landed inside the
/// 5-minute window recorded no version of its own; leaving the Note on the desktop then
/// kept it as "Desktop". NULL (a body from before v0.35) reads as the desktop.
pub(crate) fn checkpoint_core(conn: &Connection, object_id: &str, now: i64) -> rusqlite::Result<bool> {
    let source = writer_source(conn, object_id)?;
    record_at(conn, object_id, source, now, When::Checkpoint)
}

/// Who wrote the Note's stored body, as a version label (`objects.content_source`; NULL, a
/// body from before v0.35, reads as the desktop).
fn writer_source(conn: &Connection, object_id: &str) -> rusqlite::Result<VersionSource> {
    let writer: Option<String> = conn
        .query_row("SELECT content_source FROM objects WHERE id = ?1", [object_id], |r| r.get(0))
        .optional()?
        .flatten();
    Ok(if writer.as_deref() == Some("phone") { VersionSource::Phone } else { VersionSource::Desktop })
}

/// The Objects a Tiptap-JSON Note body links to with `wikilink` nodes (`attrs.objectId`),
/// as `wikilinkTargets` in `lib/tiptap.ts` reads them for the editor's autosave.
///
/// `None` for a markdown body, on purpose (v0.35 re-check R3). Whether `[[tsr:id|label]]`
/// is a link there depends on the markdown grammar — not inside a code span or fence, not
/// with a malformed label — and the only parser that decides it the way the editor does is
/// the editor's own (`lib/markdown.ts`). A Rust re-implementation disagreed at exactly
/// those edges. So for markdown the desktop reconciles the restored body's links with that
/// parser, right after the restore, the same best-effort way every autosave does.
pub(crate) fn wikilink_targets(content: &str, format: &str) -> Option<Vec<String>> {
    if format == "markdown" {
        return None;
    }
    fn walk(node: &serde_json::Value, ids: &mut Vec<String>) {
        if node.get("type").and_then(|t| t.as_str()) == Some("wikilink") {
            if let Some(id) = node.pointer("/attrs/objectId").and_then(|v| v.as_str()) {
                if !ids.iter().any(|x| x == id) {
                    ids.push(id.to_string());
                }
            }
        }
        if let Some(kids) = node.get("content").and_then(|c| c.as_array()) {
            for k in kids {
                walk(k, ids);
            }
        }
    }
    let mut ids = Vec::new();
    if let Ok(doc) = serde_json::from_str::<serde_json::Value>(content) {
        walk(&doc, &mut ids);
    }
    Some(ids)
}

/// A Note's history, newest first. `"not found"` (which the HTTP layer turns into a 404)
/// for a missing Object, a purged one, or one that isn't a Note.
pub(crate) fn list_versions_core(conn: &Connection, object_id: &str) -> Result<Vec<ObjectVersionSummary>, String> {
    ensure_note(conn, object_id)?;
    let mut stmt = conn
        .prepare(
            "SELECT id, object_id, title, created_at, source, byte_len, is_draft FROM object_versions \
             WHERE object_id = ?1 ORDER BY created_at DESC, id DESC",
        )
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([object_id], |r| {
            Ok(ObjectVersionSummary {
                id: r.get(0)?,
                object_id: r.get(1)?,
                title: r.get(2)?,
                created_at: r.get(3)?,
                source: r.get(4)?,
                byte_len: r.get(5)?,
                is_draft: r.get(6)?,
            })
        })
        .map_err(|e| e.to_string())?;
    rows.collect::<rusqlite::Result<Vec<_>>>().map_err(|e| e.to_string())
}

/// One version with its body. `"not found"` unless the version belongs to this Note.
pub(crate) fn get_version_core(conn: &Connection, object_id: &str, version_id: &str) -> Result<ObjectVersion, String> {
    ensure_note(conn, object_id)?;
    conn.query_row(
        "SELECT id, object_id, title, created_at, source, byte_len, content, content_format, is_draft \
         FROM object_versions WHERE id = ?1 AND object_id = ?2",
        params![version_id, object_id],
        |r| {
            Ok(ObjectVersion {
                id: r.get(0)?,
                object_id: r.get(1)?,
                title: r.get(2)?,
                created_at: r.get(3)?,
                source: r.get(4)?,
                byte_len: r.get(5)?,
                content: r.get(6)?,
                content_format: r.get(7)?,
                is_draft: r.get(8)?,
            })
        },
    )
    .optional()
    .map_err(|e| e.to_string())?
    .ok_or_else(|| "not found".to_string())
}

fn ensure_note(conn: &Connection, object_id: &str) -> Result<(), String> {
    let kind: Option<String> = conn
        .query_row("SELECT type FROM objects WHERE id = ?1", [object_id], |r| r.get(0))
        .optional()
        .map_err(|e| e.to_string())?;
    match kind.as_deref() {
        Some("note") => Ok(()),
        _ => Err("not found".to_string()),
    }
}

/// Restore (desktop only, ADR-0055): the current content becomes a `restore` version,
/// then the old version is written through `patch_object_core_from` — the same path as
/// any desktop edit, so `modified_at` moves and the phone pulls it like one — and its
/// wikilinks are reconciled. One savepoint, so a failure leaves none of it.
///
/// The caller (the Notes screen) unmounts the editor and waits for its unmount save to
/// land **before** calling this: otherwise that save, arriving after, would overwrite
/// the restored content with what was on screen.
/// (Tests only since fix round 8: the command returns `RestoredNote`.)
#[cfg(test)]
pub(crate) fn restore_version_core(
    conn: &Connection,
    object_id: &str,
    version_id: &str,
    now: i64,
) -> Result<TesseractObject, String> {
    restore_version_kept_core(conn, object_id, version_id, now).map(|r| r.object)
}

/// What the desktop's `restore_note_version` returns (fix round 7 review, P3-1): the row as
/// restored, and the version the restore kept of the text it replaced ("Before restore"),
/// read from the same transaction — `None` when nothing was replaced (the note already held
/// that text). The frontend's success message says the replaced text is in History only
/// when this is set, instead of guessing from a read taken before the restore.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RestoredNote {
    pub object: TesseractObject,
    pub replaced_version_id: Option<String>,
}

/// `restore_version_core` with the kept version's id.
pub(crate) fn restore_version_kept_core(
    conn: &Connection,
    object_id: &str,
    version_id: &str,
    now: i64,
) -> Result<RestoredNote, String> {
    let (object, replaced_version_id) = restore_with_kept(conn, object_id, version_id, now, VersionSource::Desktop)?;
    Ok(RestoredNote { object, replaced_version_id })
}

/// `restore_version_core` with the restorer named: the restored body's
/// `content_source` (ADR-0055 amendment: a phone restore records the phone as its
/// writer). The replaced body is a `restore` version either way.
pub(crate) fn restore_version_core_from(
    conn: &Connection,
    object_id: &str,
    version_id: &str,
    now: i64,
    source: VersionSource,
) -> Result<TesseractObject, String> {
    restore_with_kept(conn, object_id, version_id, now, source).map(|(object, _)| object)
}

fn restore_with_kept(
    conn: &Connection,
    object_id: &str,
    version_id: &str,
    now: i64,
    source: VersionSource,
) -> Result<(TesseractObject, Option<String>), String> {
    let version = get_version_core(conn, object_id, version_id)?;
    let deleted_at: Option<i64> = conn
        .query_row("SELECT deleted_at FROM objects WHERE id = ?1", [object_id], |r| r.get(0))
        .map_err(|e| e.to_string())?;
    if deleted_at.is_some() {
        return Err("this note is in the Trash".to_string());
    }
    let Some((title, current, format)) = read_note(conn, object_id).map_err(|e| e.to_string())? else {
        return Err("not found".to_string());
    };
    // Amendment 8: a version that differs only in its title still restores (its title). A
    // title-only Note's NULL body was recorded as "" (`record_at`), so it compares as "" here
    // (review r23 P3: restoring the current title-only version rewrote the Note).
    if current.as_deref().unwrap_or("") == version.content && format == version.content_format && title == version.title {
        return Ok((fetch_one(conn, object_id)?, None));
    }
    // A savepoint (v0.35 review), so a restore inside another transaction still nests.
    crate::db::in_savepoint(conn, || {
        let replaced = Replaced { title: title.as_deref(), body: current.as_deref(), format: &format };
        restore_inner(conn, object_id, &version, replaced, now, source)
    })
}

/// Whether the history routes may answer (ADR-0055 amendment, 2026-11-17): not while the
/// unencrypted local-Wi-Fi fallback is on — the same rule, and the same switch, as
/// `/search` (ADR-0037, `search::remote_search_allowed`). A note's old bodies are as
/// private as a search query. Lifted for both when v0.22 encrypts the fallback.
pub(crate) fn history_allowed(allow_lan_fallback: bool) -> bool {
    crate::search::remote_search_allowed(allow_lan_fallback)
}

/// What `POST /objects/:id/versions/:versionId/restore` decided.
#[derive(Debug)]
pub(crate) enum PhoneRestore {
    /// Restored; the row as `GET /objects` returns it.
    Restored(TesseractObject),
    /// The phone's `modifiedAt` is older than the stored one: nothing written; the
    /// current row, for the 409 (as `PATCH /objects/:id` answers).
    Stale(TesseractObject),
    /// The Note is in the Trash: refused, as the desktop's restore refuses it.
    Trashed,
}

/// The phone's restore (ADR-0055 amendment): 404 (`"not found"`) for an unknown or
/// non-note Object or a version of another Note, refused for a trashed Note, the PATCH
/// route's last-write-wins check against the `modifiedAt` the phone last saw, then the
/// desktop's own restore with the phone as the restored body's writer — the replaced body
/// a `restore` version, one savepoint. Called with the database lock held, so the check
/// and the write can't be split by another request.
///
/// Wikilinks: a Tiptap JSON body's edges are reconciled inside the restore, as on the
/// desktop. A markdown body's are reconciled by the desktop UI right after, with the
/// editor's own parser (round 3, R3): the handler emits `note-versions-changed`, and
/// `App.tsx` runs `reconcileAfterPhoneRestore` (final review). Best-effort, like every
/// autosave's reconcile; it needs the desktop window's webview, which runs whenever the app
/// does (closing to the tray hides it, doesn't stop it).
pub(crate) fn phone_restore_core(
    conn: &Connection,
    object_id: &str,
    version_id: &str,
    client_modified_at: i64,
    now: i64,
) -> Result<PhoneRestore, String> {
    get_version_core(conn, object_id, version_id)?;
    let current = fetch_one(conn, object_id)?;
    if current.deleted_at.is_some() {
        return Ok(PhoneRestore::Trashed);
    }
    if current.modified_at > client_modified_at {
        return Ok(PhoneRestore::Stale(with_tags(conn, current)?));
    }
    let restored = restore_version_core_from(conn, object_id, version_id, now, VersionSource::Phone)?;
    Ok(PhoneRestore::Restored(with_tags(conn, restored)?))
}

/// `fetch_one` leaves `tags` empty; the phone's pull rows carry them (`list_since_core`),
/// and the phone writes this row into its database as it would a pulled one.
fn with_tags(conn: &Connection, mut obj: TesseractObject) -> Result<TesseractObject, String> {
    let mut tags = crate::commands::objects::tags_for_objects(conn, std::slice::from_ref(&obj.id))
        .map_err(|e| e.to_string())?;
    obj.tags = Some(tags.remove(&obj.id).unwrap_or_default());
    Ok(obj)
}

/// The Note as it stands before a restore: what becomes the `restore` version.
struct Replaced<'a> {
    title: Option<&'a str>,
    body: Option<&'a str>,
    format: &'a str,
}

fn restore_inner(
    tx: &Connection,
    object_id: &str,
    version: &ObjectVersion,
    replaced: Replaced,
    now: i64,
    source: VersionSource,
) -> Result<(TesseractObject, Option<String>), String> {
    let Replaced { title, body: current, format } = replaced;
    // Amendment 8: a title-only Note (no body) is kept too, as its title over an empty body.
    let titled = title.is_some_and(|t| !t.trim().is_empty());
    let kept = match current {
        Some(current) => Some(
            insert_version(tx, object_id, title, current, format, VersionSource::Restore, now).map_err(|e| e.to_string())?,
        ),
        None if titled => {
            Some(insert_version(tx, object_id, title, "", format, VersionSource::Restore, now).map_err(|e| e.to_string())?)
        }
        None => None,
    };
    if format != version.content_format.as_str() {
        // Not a field `ObjectPatch` carries: a format change is never an edit anywhere
        // else. Without it a markdown version restored into a note since stored as
        // Tiptap JSON (or the reverse) would be read with the wrong codec.
        tx.execute(
            "UPDATE objects SET content_format = ?1 WHERE id = ?2",
            params![version.content_format, object_id],
        )
        .map_err(|e| e.to_string())?;
    }
    let patch = ObjectPatch {
        title: Some(version.title.clone()),
        content: Some(version.content.clone()),
        ..Default::default()
    };
    patch_object_core_from(tx, object_id, &patch, source)?;
    // v0.35 review: the restored body's wikilinks become the Note's `manual_wikilink`
    // edges, as the editor's autosave would have made them. The remounted editor emits no
    // update for loading, so without this the graph kept describing the replaced text.
    // Targets that no longer exist (purged since) are skipped; the edge has an FK. A
    // markdown body's links are reconciled by the desktop with the editor's parser
    // (`wikilink_targets` says why), so its edges are left alone here.
    if let Some(found) = wikilink_targets(&version.content, &version.content_format) {
        // Purged targets and the note itself are skipped by the reconcile (final review F4).
        crate::commands::relationships::reconcile_wikilinks_core(tx, object_id, &found)?;
    } else {
        // Amendment 3: a markdown body's links are the desktop's to reconcile with the
        // editor's parser; the pending row commits with the body, so no event can be missed.
        crate::commands::relationships::queue_link_reconcile(tx, object_id, now).map_err(|e| e.to_string())?;
    }
    Ok((fetch_one(tx, object_id)?, kept))
}

/// Which versions the prune drops (ADR-0055), as a pure function of the rows so the rule
/// has tests without a clock. `rows` are `(id, object_id, created_at)` in any order.
///
/// Per Note: the newest version always stays. With a window (`days`), anything older
/// goes. What is left is thinned: every version from the last 24 hours, one per hour
/// for the last 7 days, one per day before that — the newest in each hour or day.
/// Buckets are fixed clock hours and UTC days (`created_at` divided down), not offsets
/// from `now`, so a version that survived one prune survives the next unless the window
/// passes it.
pub(crate) fn versions_to_prune(rows: &[(String, String, i64)], now: i64, days: Option<u32>) -> Vec<String> {
    let mut sorted: Vec<&(String, String, i64)> = rows.iter().collect();
    // Newest first within each Note; ties by id (UUIDv7, so creation order).
    sorted.sort_by(|a, b| a.1.cmp(&b.1).then(b.2.cmp(&a.2)).then(b.0.cmp(&a.0)));
    let cutoff = days.map(|d| now - i64::from(d) * DAY_MS);
    let mut drop = Vec::new();
    let mut current_note: Option<&str> = None;
    let mut seen: HashSet<(u8, i64)> = HashSet::new();
    for (id, object_id, at) in sorted {
        let bucket = if now - at <= DAY_MS {
            None
        } else if now - at <= 7 * DAY_MS {
            Some((0u8, at.div_euclid(HOUR_MS)))
        } else {
            Some((1u8, at.div_euclid(DAY_MS)))
        };
        if current_note != Some(object_id.as_str()) {
            // The newest version of this Note: kept whatever its age, and it holds its
            // bucket so an older one in the same hour or day doesn't join it.
            current_note = Some(object_id.as_str());
            seen.clear();
            if let Some(b) = bucket {
                seen.insert(b);
            }
            continue;
        }
        if cutoff.is_some_and(|c| *at < c) {
            drop.push(id.clone());
            continue;
        }
        if let Some(b) = bucket {
            if !seen.insert(b) {
                drop.push(id.clone());
            }
        }
    }
    drop
}

/// Apply `versions_to_prune` to the whole table. Returns how many versions went.
pub(crate) fn prune_versions_core(conn: &Connection, days: Option<u32>, now: i64) -> rusqlite::Result<usize> {
    let rows: Vec<(String, String, i64)> = {
        let mut stmt = conn.prepare("SELECT id, object_id, created_at FROM object_versions")?;
        let mapped = stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?;
        mapped.collect::<rusqlite::Result<Vec<_>>>()?
    };
    let doomed = versions_to_prune(&rows, now, days);
    if doomed.is_empty() {
        return Ok(0);
    }
    let tx = conn.unchecked_transaction()?;
    {
        let mut del = tx.prepare("DELETE FROM object_versions WHERE id = ?1")?;
        for id in &doomed {
            del.execute([id])?;
        }
    }
    tx.commit()?;
    Ok(doomed.len())
}

/// Prune once the Vault is open, then once a day (ADR-0055). Its own task, so the
/// 20-second embedding loop's cadence stays its own; a failed prune is logged and the
/// next day tries again — history that outlives its window is never worth failing over.
pub fn spawn_prune_loop(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        loop {
            let pruned = prune_now(&app);
            let wait = match pruned {
                // No Vault open yet (FirstRun, or still opening): look again soon.
                None => std::time::Duration::from_secs(30),
                Some(_) => std::time::Duration::from_secs(24 * 60 * 60),
            };
            tokio::time::sleep(wait).await;
        }
    });
}

/// One prune with the configured window. `None` when no Vault is open.
fn prune_now(app: &AppHandle) -> Option<usize> {
    // Config before the database lock: `read_config` takes its own lock.
    let days = crate::vault::read_config(app)?.version_history_days;
    let state = app.state::<AppState>();
    let guard = state.db.lock().unwrap();
    let conn = guard.as_ref()?;
    match prune_versions_core(conn, days, now_ms()) {
        Ok(n) => {
            if n > 0 {
                eprintln!("[tesseract] pruned {n} old note version(s)");
            }
            Some(n)
        }
        Err(e) => {
            eprintln!("[tesseract] could not prune note versions: {e}");
            Some(0)
        }
    }
}

macro_rules! with_conn {
    ($state:expr, $conn:ident => $body:block) => {{
        let guard = $state.db.lock().unwrap();
        let $conn = guard.as_ref().ok_or("vault not initialized")?;
        $body
    }};
}

#[tauri::command]
pub fn list_note_versions(state: State<AppState>, id: String) -> Result<Vec<ObjectVersionSummary>, String> {
    with_conn!(state, conn => { list_versions_core(conn, &id) })
}

#[tauri::command]
pub fn get_note_version(state: State<AppState>, id: String, version_id: String) -> Result<ObjectVersion, String> {
    with_conn!(state, conn => { get_version_core(conn, &id, &version_id) })
}

/// Called by the Notes screen when the user leaves a Note. Returns whether a version
/// was recorded.
#[tauri::command]
pub fn checkpoint_note_version(state: State<AppState>, id: String) -> Result<bool, String> {
    with_conn!(state, conn => { checkpoint_core(conn, &id, now_ms()).map_err(|e| e.to_string()) })
}

/// v0.36 (ADR-0055 Amendment 4, 2026-11-19): keep desktop typing that a save could not
/// write — a Canvas text card's or a note editor's save refused because the phone changed
/// the note (`note-changed-elsewhere`) — as a version labelled Desktop. Such a version was
/// never the note's stored body; the note keeps the phone's text and the user can restore
/// the typing from History. The note must exist, be a Note and not be in the Trash. A draft equal
/// to the newest draft records nothing (`None`). Fix round 21: a blank draft is recorded (it was
/// `None`, and the app then said the cleared typing was in History when it wasn't).
pub(crate) fn record_draft_core(conn: &Connection, object_id: &str, content: &str, now: i64) -> Result<Option<String>, String> {
    let row: Option<(String, Option<String>, String, Option<i64>)> = conn
        .query_row(
            "SELECT type, title, content_format, deleted_at FROM objects WHERE id = ?1",
            [object_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )
        .optional()
        .map_err(|e| e.to_string())?;
    let Some((kind, title, format, deleted_at)) = row else { return Err("not found".to_string()) };
    if kind != "note" {
        return Err("not found".to_string());
    }
    if deleted_at.is_some() {
        return Err("this note is in the Trash".to_string());
    }
    // Fix round 21 (review r20, P3-4): a blank draft is recorded too — refused typing that cleared
    // the note is still the user's intent, and "it's in History" must be true.
    if let Some((newest, newest_format)) = newest_draft(conn, object_id).map_err(|e| e.to_string())? {
        if newest == content && newest_format == format {
            return Ok(None);
        }
    }
    insert_version_marked(conn, object_id, title.as_deref(), content, &format, VersionSource::Desktop, now, true)
        .map(Some)
        .map_err(|e| e.to_string())
}

/// v0.36 (ADR-0055 Amendment 5a): leaving the Notes editor with "Changed on your phone" still
/// up keeps the desktop typing. One call, so it can be sent from a page that is going away:
/// the stored (phone's) body is checkpointed as a version labelled by its writer, then the
/// typing is written through the normal desktop update path (no base check: this is the
/// user's typing winning on purpose). Both in one savepoint.
/// What `keep_desktop_typing` returns (fix round 6): the row as written, and the version that
/// holds the text it replaced (the phone's), so ADR-0055 Amendment 6's "Use phone's version
/// instead" restores exactly that one — not a body the frontend remembered from an earlier
/// strip, which a second phone edit before the keep would have made stale.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KeptTyping {
    pub object: TesseractObject,
    /// Always set for a note (fix round 7: a blank replaced body gets a version of its own,
    /// review r6 P2-1); `Option` for the wire shape's stability.
    pub phone_version_id: Option<String>,
}

/// The newest non-draft version whose body is the note's stored body, if any.
fn version_holding_stored(conn: &Connection, object_id: &str) -> rusqlite::Result<Option<String>> {
    conn.query_row(
        "SELECT v.id FROM object_versions v JOIN objects o ON o.id = v.object_id \
         WHERE v.object_id = ?1 AND v.is_draft = 0 AND v.content = o.content AND v.content_format = o.content_format \
         ORDER BY v.created_at DESC, v.id DESC LIMIT 1",
        [object_id],
        |r| r.get(0),
    )
    .optional()
}

/// Fix round 20 (review r19, P2): a keep is conditional. `expected` lists the content hashes
/// (`commands::objects::content_hash`) of the bodies the keep was decided against — the phone's
/// body the strip showed, the editor's base, an earlier keep of the same note it follows. When
/// given, the keep is refused with `NOTE_CHANGED_ELSEWHERE`, nothing written and nothing
/// checkpointed, unless the stored body is one of them (or already equals the typing): a keep that
/// was queued or slow can no longer replace text another editor saved meanwhile. The frontend then
/// keeps the typing as a draft version ("Unsaved typing"). `None` or empty: unconditional (old
/// callers and tests).
pub(crate) fn keep_typing_core(
    conn: &Connection,
    object_id: &str,
    patch: &ObjectPatch,
    expected: Option<&[String]>,
    now: i64,
) -> Result<KeptTyping, String> {
    crate::db::in_savepoint(conn, || {
        let row: Option<(String, Option<i64>)> = conn
            .query_row("SELECT type, deleted_at FROM objects WHERE id = ?1", [object_id], |r| Ok((r.get(0)?, r.get(1)?)))
            .optional()
            .map_err(|e| e.to_string())?;
        match row {
            None => return Err("not found".to_string()),
            Some((kind, _)) if kind != "note" => return Err("not found".to_string()),
            Some((_, Some(_))) => return Err("this note is in the Trash".to_string()),
            _ => {}
        }
        if let Some(expected) = expected.filter(|e| !e.is_empty()) {
            let current: Option<String> = conn
                .query_row("SELECT content FROM objects WHERE id = ?1", [object_id], |r| r.get(0))
                .map_err(|e| e.to_string())?;
            let current = current.unwrap_or_default();
            let same = patch.content.as_deref() == Some(current.as_str());
            if !same && !expected.contains(&crate::commands::objects::content_hash(&current)) {
                return Err(crate::commands::objects::NOTE_CHANGED_ELSEWHERE.to_string());
            }
        }
        checkpoint_core(conn, object_id, now).map_err(|e| e.to_string())?;
        // The version holding the body about to be replaced: just recorded, or an older one
        // with the same text (the checkpoint skipped a duplicate). Same savepoint.
        // Fix round 7 (review r6, P2-1): a blank body (the phone cleared the note) is never
        // checkpointed, but ADR-0055 Amendment 6 still owes the user "Use phone's version
        // instead" — so it gets a version of its own here, and exactly that one is returned
        // (an older blank version could match the query too).
        let Some((title, stored, format)) = read_note(conn, object_id).map_err(|e| e.to_string())? else {
            return Err("not found".to_string());
        };
        let stored = stored.unwrap_or_default();
        let phone_version_id = if is_blank(&stored, &format) {
            // Review r24 (P3): since Amendment 8 a *titled* blank Note is checkpointed above (or
            // already is the newest version), so reuse that newest version when it holds exactly
            // this state instead of inserting a duplicate. An untitled blank body is still never
            // checkpointed and gets its own version here, as before.
            match newest_version_exact(conn, object_id, title.as_deref(), &stored, &format).map_err(|e| e.to_string())? {
                Some(id) => Some(id),
                None => {
                    let source = writer_source(conn, object_id).map_err(|e| e.to_string())?;
                    Some(
                        insert_version(conn, object_id, title.as_deref(), &stored, &format, source, now)
                            .map_err(|e| e.to_string())?,
                    )
                }
            }
        } else {
            version_holding_stored(conn, object_id).map_err(|e| e.to_string())?
        };
        let object = crate::commands::objects::patch_object_core(conn, object_id, patch)?;
        Ok(KeptTyping { object, phone_version_id })
    })
}

#[tauri::command]
pub fn keep_desktop_typing(
    state: State<AppState>,
    id: String,
    patch: ObjectPatch,
    expected: Option<Vec<String>>,
) -> Result<KeptTyping, String> {
    with_conn!(state, conn => { keep_typing_core(conn, &id, &patch, expected.as_deref(), now_ms()) })
}

#[tauri::command]
pub fn record_draft_version(state: State<AppState>, id: String, content: String) -> Result<Option<String>, String> {
    with_conn!(state, conn => { record_draft_core(conn, &id, &content, now_ms()) })
}

#[tauri::command]
pub fn restore_note_version(
    state: State<AppState>,
    id: String,
    version_id: String,
    op_id: Option<String>,
) -> Result<RestoredNote, String> {
    // Fix round 9 (review r8): the frontend can cancel a restore that hasn't started, or ask
    // what became of one whose answer it never got (`note_ops`).
    crate::note_ops::run_op(crate::note_ops::ops(), op_id.as_deref(), || {
        with_conn!(state, conn => { restore_version_kept_core(conn, &id, &version_id, now_ms()) })
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::commands::objects::{insert_object, patch_object_core, upsert_object_core};
    use crate::models::{IncomingObject, NewObject};
    use crate::test_support::{make_object, TestVault};

    fn doc(text: &str) -> String {
        serde_json::json!({
            "type": "doc",
            "content": [{ "type": "paragraph", "content": [{ "type": "text", "text": text }] }]
        })
        .to_string()
    }

    fn new_note(conn: &Connection, text: &str) -> String {
        insert_object(
            conn,
            &NewObject {
                r#type: "note".to_string(),
                title: Some(text.to_string()),
                content: Some(doc(text)),
                source: "note_editor".to_string(),
                canvas_id: None,
                canvas_x: None,
                canvas_y: None,
                content_format: None,
            },
        )
        .unwrap()
    }

    fn edit(conn: &Connection, id: &str, text: &str) {
        let patch = ObjectPatch { content: Some(doc(text)), ..Default::default() };
        patch_object_core(conn, id, &patch).unwrap();
    }

    /// `(content, source)` newest first.
    fn history(conn: &Connection, id: &str) -> Vec<(String, String)> {
        let mut stmt = conn
            .prepare(
                "SELECT content, source FROM object_versions WHERE object_id = ?1 \
                 ORDER BY created_at DESC, id DESC",
            )
            .unwrap();
        let rows = stmt.query_map([id], |r| Ok((r.get(0)?, r.get(1)?))).unwrap();
        rows.collect::<rusqlite::Result<Vec<_>>>().unwrap()
    }

    /// Make every version of a Note `ms` older, as if that much time had passed.
    fn age(conn: &Connection, id: &str, ms: i64) {
        conn.execute(
            "UPDATE object_versions SET created_at = created_at - ?1 WHERE object_id = ?2",
            params![ms, id],
        )
        .unwrap();
    }

    #[test]
    fn v0_35_a_save_records_a_version_only_once_the_newest_is_five_minutes_old() {
        let v = TestVault::new();
        let id = new_note(&v.conn, "first");
        assert_eq!(history(&v.conn, &id), vec![(doc("first"), "desktop".to_string())], "creation starts the history");

        edit(&v.conn, &id, "second");
        assert_eq!(history(&v.conn, &id).len(), 1, "a save within 5 minutes of the newest version leaves none");

        age(&v.conn, &id, VERSION_INTERVAL_MS - 1000);
        edit(&v.conn, &id, "third");
        assert_eq!(history(&v.conn, &id).len(), 1, "4m59s is not yet due");

        age(&v.conn, &id, 1000);
        edit(&v.conn, &id, "fourth");
        let h = history(&v.conn, &id);
        assert_eq!(h.len(), 2, "five minutes on, the save is kept");
        assert_eq!(h[0], (doc("fourth"), "desktop".to_string()), "the version is the content just saved");
    }

    #[test]
    fn v0_35_identical_content_is_never_recorded_twice() {
        let v = TestVault::new();
        let id = new_note(&v.conn, "same");
        age(&v.conn, &id, VERSION_INTERVAL_MS * 10);
        edit(&v.conn, &id, "same");
        assert_eq!(history(&v.conn, &id).len(), 1, "a due save of unchanged content records nothing");
        assert!(!checkpoint_core(&v.conn, &id, now_ms()).unwrap(), "nor does a checkpoint");
    }

    #[test]
    fn v0_35_a_checkpoint_records_a_changed_note_at_any_age() {
        let v = TestVault::new();
        let id = new_note(&v.conn, "one");
        edit(&v.conn, &id, "two");
        assert_eq!(history(&v.conn, &id).len(), 1);
        assert!(checkpoint_core(&v.conn, &id, now_ms()).unwrap(), "leaving the Note keeps the edit at once");
        assert_eq!(history(&v.conn, &id)[0], (doc("two"), "desktop".to_string()));
        assert!(!checkpoint_core(&v.conn, &id, now_ms()).unwrap(), "a second checkpoint has nothing new");
    }

    #[test]
    fn v0_35_other_types_and_empty_notes_have_no_history() {
        let v = TestVault::new();
        let memo = make_object(&v.conn, "voice_memo", "memo");
        edit(&v.conn, &memo, "transcript");
        assert!(!checkpoint_core(&v.conn, &memo, now_ms()).unwrap());
        assert_eq!(history(&v.conn, &memo).len(), 0, "only Notes keep versions (ADR-0055)");

        // A fresh "New note" (no title, an empty doc), as `Notes.tsx` creates one.
        let empty_doc = serde_json::json!({ "type": "doc", "content": [{ "type": "paragraph" }] }).to_string();
        let blank = untitled_note(&v.conn, Some(empty_doc.clone()));
        patch_object_core(&v.conn, &blank, &ObjectPatch { content: Some(empty_doc), ..Default::default() }).unwrap();
        assert!(!checkpoint_core(&v.conn, &blank, now_ms()).unwrap());
        assert_eq!(history(&v.conn, &blank).len(), 0, "a fresh empty Note is not a version");
        assert_eq!(list_versions_core(&v.conn, &blank).unwrap(), vec![]);
        // A blank title (spaces) is no title either.
        patch_object_core(&v.conn, &blank, &ObjectPatch { title: Some(Some("  ".into())), ..Default::default() }).unwrap();
        assert!(!checkpoint_core(&v.conn, &blank, now_ms()).unwrap());
        assert_eq!(history(&v.conn, &blank).len(), 0);
    }

    fn untitled_note(conn: &Connection, content: Option<String>) -> String {
        insert_object(
            conn,
            &NewObject {
                r#type: "note".to_string(),
                title: None,
                content,
                source: "note_editor".to_string(),
                canvas_id: None,
                canvas_x: None,
                canvas_y: None,
                content_format: None,
            },
        )
        .unwrap()
    }

    /// `(title, content)` newest first.
    fn titled_history(conn: &Connection, id: &str) -> Vec<(Option<String>, String)> {
        let mut stmt = conn
            .prepare("SELECT title, content FROM object_versions WHERE object_id = ?1 ORDER BY created_at DESC, id DESC")
            .unwrap();
        let rows = stmt.query_map([id], |r| Ok((r.get(0)?, r.get(1)?))).unwrap();
        rows.collect::<rusqlite::Result<Vec<_>>>().unwrap()
    }

    /// v0.36 (ADR-0055 Amendment 8): a Note with a title and no body has history. The 2026-11-23
    /// phone run named a new empty note and History said "No earlier versions yet".
    #[test]
    fn v0_36_a_title_only_note_has_history() {
        let v = TestVault::new();
        let empty_doc = serde_json::json!({ "type": "doc", "content": [{ "type": "paragraph" }] }).to_string();
        let id = untitled_note(&v.conn, Some(empty_doc.clone()));
        assert_eq!(history(&v.conn, &id).len(), 0);
        patch_object_core(&v.conn, &id, &ObjectPatch { title: Some(Some("Groceries".into())), ..Default::default() })
            .unwrap();
        assert_eq!(
            titled_history(&v.conn, &id),
            vec![(Some("Groceries".to_string()), empty_doc.clone())],
            "naming an empty note is its first version"
        );
        assert!(!checkpoint_core(&v.conn, &id, now_ms()).unwrap(), "and is not recorded twice");

        // A title-only Note with no body at all (NULL content) too, stored over an empty body.
        let bare = make_object(&v.conn, "note", "Bare");
        assert_eq!(titled_history(&v.conn, &bare), vec![(Some("Bare".to_string()), String::new())]);
    }

    /// v0.36 (ADR-0055 Amendment 8): a rename on its own is a change, and restoring a version
    /// that differs only in its title brings the title back.
    #[test]
    fn v0_36_a_rename_alone_is_a_version_and_restores() {
        let v = TestVault::new();
        let id = new_note(&v.conn, "same body");
        let first = list_versions_core(&v.conn, &id).unwrap()[0].id.clone();
        let rename = |t: &str| {
            patch_object_core(&v.conn, &id, &ObjectPatch { title: Some(Some(t.into())), ..Default::default() }).unwrap();
        };
        rename("Renamed");
        assert_eq!(history(&v.conn, &id).len(), 1, "a rename inside the 5-minute window waits");
        assert!(checkpoint_core(&v.conn, &id, now_ms()).unwrap(), "leaving the Note keeps the rename");
        assert_eq!(titled_history(&v.conn, &id)[0], (Some("Renamed".to_string()), doc("same body")));

        age(&v.conn, &id, VERSION_INTERVAL_MS);
        rename("Due rename");
        assert_eq!(titled_history(&v.conn, &id)[0].0.as_deref(), Some("Due rename"), "a due rename records at once");

        let restored = restore_version_core(&v.conn, &id, &first, now_ms() + 5).unwrap();
        assert_eq!(restored.title.as_deref(), Some("same body"), "a title-only difference still restores");
        assert_eq!(titled_history(&v.conn, &id)[0], (Some("Due rename".to_string()), doc("same body")));
    }

    /// v0.36 (ADR-0055 Amendment 8): a phone push that only renames records a Phone version;
    /// a refused (stale) rename records nothing.
    #[test]
    fn v0_36_a_phone_rename_alone_is_a_version() {
        let v = TestVault::new();
        let id = Uuid::now_v7().to_string();
        let t = now_ms();
        upsert_object_core(&v.conn, &phone_push(&id, "body", t)).unwrap();
        assert_eq!(history(&v.conn, &id).len(), 1);
        age(&v.conn, &id, VERSION_INTERVAL_MS);
        let renamed = IncomingObject { title: Some("Phone title".into()), ..phone_push(&id, "body", t + 10) };
        upsert_object_core(&v.conn, &renamed).unwrap();
        let h = titled_history(&v.conn, &id);
        assert_eq!(h.len(), 2, "the rename is a version");
        assert_eq!(h[0], (Some("Phone title".to_string()), doc("body")));
        assert_eq!(history(&v.conn, &id)[0].1, "phone");

        age(&v.conn, &id, VERSION_INTERVAL_MS);
        let stale = IncomingObject { title: Some("Stale".into()), ..phone_push(&id, "body", t) };
        upsert_object_core(&v.conn, &stale).unwrap();
        assert_eq!(titled_history(&v.conn, &id).len(), 2, "a refused push records nothing");
    }

    /// v0.36 (ADR-0055 Amendment 8): restoring over a title-only Note (no body) keeps it first.
    #[test]
    fn v0_36_restore_over_a_title_only_note_keeps_it() {
        let v = TestVault::new();
        let id = new_note(&v.conn, "words");
        let first = list_versions_core(&v.conn, &id).unwrap()[0].id.clone();
        v.conn.execute("UPDATE objects SET content = NULL, title = 'Only a title' WHERE id = ?1", [&id]).unwrap();
        restore_version_core(&v.conn, &id, &first, now_ms() + 5).unwrap();
        let h = titled_history(&v.conn, &id);
        assert_eq!(h[0], (Some("Only a title".to_string()), String::new()), "the title-only Note is kept");
    }

    /// Review r23 P3: restoring the version a title-only Note (NULL body) already shows writes
    /// nothing — its body was recorded as "", which must compare equal to NULL.
    #[test]
    fn v0_36_restoring_the_current_title_only_version_is_a_no_op() {
        let v = TestVault::new();
        let id = make_object(&v.conn, "note", "Bare");
        let current = list_versions_core(&v.conn, &id).unwrap()[0].id.clone();
        let before = fetch_one(&v.conn, &id).unwrap().modified_at;
        let out = restore_version_kept_core(&v.conn, &id, &current, now_ms() + 50_000).unwrap();
        assert_eq!(out.replaced_version_id, None, "nothing was replaced");
        assert_eq!(history(&v.conn, &id).len(), 1, "no Before-restore version");
        assert_eq!(fetch_one(&v.conn, &id).unwrap().modified_at, before, "the Note is not rewritten");
    }

    /// Review r24 P3: a desktop patch that repeats the current title is not a rename, so it
    /// records nothing, and the phone's deferred rename keeps its Phone label.
    #[test]
    fn v0_36_a_same_title_patch_does_not_take_a_phone_rename() {
        let v = TestVault::new();
        let id = Uuid::now_v7().to_string();
        upsert_object_core(&v.conn, &phone_push(&id, "body", now_ms())).unwrap();
        let renamed = IncomingObject { title: Some("Phone title".into()), ..phone_push(&id, "body", now_ms() + 10) };
        upsert_object_core(&v.conn, &renamed).unwrap();
        assert_eq!(history(&v.conn, &id).len(), 1, "the phone rename is deferred inside the window");
        age(&v.conn, &id, VERSION_INTERVAL_MS);
        patch_object_core(&v.conn, &id, &ObjectPatch { title: Some(Some("Phone title".into())), ..Default::default() }).unwrap();
        assert_eq!(history(&v.conn, &id).len(), 1, "a same-title patch records nothing");
        assert!(checkpoint_core(&v.conn, &id, now_ms()).unwrap());
        assert_eq!(history(&v.conn, &id)[0].1, "phone", "the phone's rename keeps its label");
    }

    /// Review r23 P3: a rename inside the 5-minute window is recorded by the next checkpoint
    /// under the renamer's name, not the body's writer — both directions.
    #[test]
    fn v0_36_a_deferred_rename_is_labelled_by_who_renamed() {
        let v = TestVault::new();
        // A desktop body, renamed on the phone.
        let id = Uuid::now_v7().to_string();
        let t = now_ms();
        upsert_object_core(&v.conn, &phone_push(&id, "body", t)).unwrap();
        patch_object_core(&v.conn, &id, &ObjectPatch { content: Some(doc("desk body")), ..Default::default() }).unwrap();
        assert!(checkpoint_core(&v.conn, &id, now_ms()).unwrap());
        assert_eq!(history(&v.conn, &id)[0].1, "desktop");
        let renamed = IncomingObject { title: Some("Phone title".into()), content: Some(doc("desk body")), ..phone_push(&id, "x", now_ms() + 10) };
        upsert_object_core(&v.conn, &renamed).unwrap();
        assert!(checkpoint_core(&v.conn, &id, now_ms()).unwrap());
        assert_eq!(titled_history(&v.conn, &id)[0].0.as_deref(), Some("Phone title"));
        assert_eq!(history(&v.conn, &id)[0].1, "phone", "the phone renamed it");

        // A phone body, renamed on the desktop.
        let id2 = Uuid::now_v7().to_string();
        upsert_object_core(&v.conn, &phone_push(&id2, "phone body", now_ms())).unwrap();
        patch_object_core(&v.conn, &id2, &ObjectPatch { title: Some(Some("Desk title".into())), ..Default::default() }).unwrap();
        assert!(checkpoint_core(&v.conn, &id2, now_ms()).unwrap());
        assert_eq!(titled_history(&v.conn, &id2)[0].0.as_deref(), Some("Desk title"));
        assert_eq!(history(&v.conn, &id2)[0].1, "desktop", "the desktop renamed it");

        // Re-saving the same title changes no label.
        upsert_object_core(&v.conn, &IncomingObject { title: Some("Desk title".into()), ..phone_push(&id2, "phone body", now_ms() + 20) }).unwrap();
        patch_object_core(&v.conn, &id2, &ObjectPatch { title: Some(Some("Desk title".into())), ..Default::default() }).unwrap();
        let src: String = v.conn.query_row("SELECT content_source FROM objects WHERE id = ?1", [&id2], |r| r.get(0)).unwrap();
        assert_eq!(src, "desktop");
    }

    fn phone_push(id: &str, text: &str, modified_at: i64) -> IncomingObject {
        IncomingObject {
            id: id.to_string(),
            r#type: "note".to_string(),
            title: Some(text.to_string()),
            content: Some(doc(text)),
            source: "capture_stream".to_string(),
            created_at: 1,
            modified_at,
            ..Default::default()
        }
    }

    /// v0.36 (ADR-0055 Amendment 4): refused desktop typing is kept as a Desktop version,
    /// and the note keeps the phone's text.
    #[test]
    fn v0_36_refused_typing_is_kept_as_a_desktop_version_and_the_note_is_untouched() {
        let v = TestVault::new();
        let id = Uuid::now_v7().to_string();
        upsert_object_core(&v.conn, &phone_push(&id, "phone text", now_ms())).unwrap();
        let recorded = record_draft_core(&v.conn, &id, &doc("desk typing"), now_ms() + 1).unwrap();
        assert!(recorded.is_some());
        assert_eq!(history(&v.conn, &id)[0], (doc("desk typing"), "desktop".to_string()));
        let stored = crate::commands::objects::fetch_one(&v.conn, &id).unwrap();
        assert_eq!(stored.content, Some(doc("phone text")), "the note keeps the phone's text");
        // Again with the same text: nothing new.
        assert_eq!(record_draft_core(&v.conn, &id, &doc("desk typing"), now_ms() + 2).unwrap(), None);
        // Fix round 21 (review r20, P3-4): typing that cleared the note is recorded too (it was
        // dropped while the app said it was in History); the same blank again is not repeated.
        let blank = record_draft_core(&v.conn, &id, &doc(""), now_ms() + 3).unwrap();
        assert!(blank.is_some(), "a cleared note's refused typing is kept");
        assert_eq!(history(&v.conn, &id)[0], (doc(""), "desktop".to_string()));
        assert_eq!(record_draft_core(&v.conn, &id, &doc(""), now_ms() + 4).unwrap(), None);
    }

    /// v0.36 (ADR-0055 Amendment 5b): a draft is marked, listed as one, and invisible to the
    /// duplicate check and the 5-minute window — so the phone's text isn't recorded twice
    /// around it (re-check R4).
    #[test]
    fn v0_36_drafts_are_marked_and_skipped_by_the_duplicate_check_and_the_window() {
        let v = TestVault::new();
        let id = Uuid::now_v7().to_string();
        let t = now_ms();
        upsert_object_core(&v.conn, &phone_push(&id, "phone text", t)).unwrap();
        assert_eq!(history(&v.conn, &id), vec![(doc("phone text"), "phone".to_string())]);
        let draft = record_draft_core(&v.conn, &id, &doc("desk typing"), t + 10_000).unwrap().unwrap();
        let listed = list_versions_core(&v.conn, &id).unwrap();
        assert!(listed[0].is_draft && listed[0].id == draft);
        assert!(!listed[1].is_draft);
        assert!(get_version_core(&v.conn, &id, &draft).unwrap().is_draft);
        // Leaving the note: the stored body equals the newest non-draft version, so nothing.
        assert!(!checkpoint_core(&v.conn, &id, t + 20_000).unwrap(), "the phone's text is not recorded twice");
        assert_eq!(history(&v.conn, &id).len(), 2);
        // The window is measured from the newest real version, not the draft: age only that.
        v.conn
            .execute(
                "UPDATE object_versions SET created_at = created_at - ?2 WHERE object_id = ?1 AND is_draft = 0",
                rusqlite::params![id, VERSION_INTERVAL_MS],
            )
            .unwrap();
        upsert_object_core(&v.conn, &phone_push(&id, "phone later", t + 3)).unwrap();
        assert!(
            history(&v.conn, &id).contains(&(doc("phone later"), "phone".to_string())),
            "a draft doesn't restart the window"
        );
    }

    /// v0.36 (ADR-0055 Amendment 5a): leaving the Notes editor with the strip up — the phone's
    /// text becomes a Phone version, then the desktop typing is the note's text. One call.
    #[test]
    fn v0_36_keep_typing_checkpoints_the_phone_text_then_saves_the_typing() {
        let v = TestVault::new();
        let id = Uuid::now_v7().to_string();
        let t = now_ms();
        upsert_object_core(&v.conn, &phone_push(&id, "first", t)).unwrap();
        age(&v.conn, &id, 1); // the next phone edit lands inside the window: no version of its own
        upsert_object_core(&v.conn, &phone_push(&id, "phone edit", t + 1)).unwrap();
        assert_eq!(history(&v.conn, &id).len(), 1);
        let patch = ObjectPatch { content: Some(doc("desk typing")), ..Default::default() };
        let saved = keep_typing_core(&v.conn, &id, &patch, None, t + 10_000).unwrap();
        assert_eq!(saved.object.content, Some(doc("desk typing")));
        // Fix round 6: it names the version holding the text it replaced.
        let kept = get_version_core(&v.conn, &id, saved.phone_version_id.as_deref().unwrap()).unwrap();
        assert_eq!(kept.content, doc("phone edit"));
        assert_eq!(kept.source, "phone");
        assert_eq!(history(&v.conn, &id)[0], (doc("phone edit"), "phone".to_string()), "the phone's text is in History");
        let writer: Option<String> =
            v.conn.query_row("SELECT content_source FROM objects WHERE id = ?1", [&id], |r| r.get(0)).unwrap();
        assert_eq!(writer.as_deref(), Some("desktop"));
        // A trashed note refuses, writing nothing.
        let note = new_note(&v.conn, "body");
        patch_object_core(&v.conn, &note, &ObjectPatch { deleted: Some(true), ..Default::default() }).unwrap();
        assert_eq!(keep_typing_core(&v.conn, &note, &patch, None, t).unwrap_err(), "this note is in the Trash");
    }

    /// Fix round 6 (review r5, P2-5): a second phone edit after the strip appeared — the keep
    /// names the version of the text it actually replaced, the newer one.
    #[test]
    fn v0_36_keep_typing_names_the_newest_phone_text_it_replaced() {
        let v = TestVault::new();
        let id = Uuid::now_v7().to_string();
        let t = now_ms();
        upsert_object_core(&v.conn, &phone_push(&id, "phone one", t)).unwrap();
        checkpoint_core(&v.conn, &id, t + 1).unwrap(); // the strip's checkpoint of "phone one"
        upsert_object_core(&v.conn, &phone_push(&id, "phone two", t + 2)).unwrap();
        let patch = ObjectPatch { content: Some(doc("desk typing")), ..Default::default() };
        let kept = keep_typing_core(&v.conn, &id, &patch, None, t + 10_000).unwrap();
        let version = get_version_core(&v.conn, &id, kept.phone_version_id.as_deref().unwrap()).unwrap();
        assert_eq!(version.content, doc("phone two"));
        // When the replaced text was already the newest version, that one is named.
        let again = ObjectPatch { content: Some(doc("desk again")), ..Default::default() };
        let id2 = Uuid::now_v7().to_string();
        upsert_object_core(&v.conn, &phone_push(&id2, "only phone", t)).unwrap();
        let first = list_versions_core(&v.conn, &id2).unwrap()[0].id.clone();
        let kept2 = keep_typing_core(&v.conn, &id2, &again, None, t + 10_000).unwrap();
        assert_eq!(kept2.phone_version_id.as_deref(), Some(first.as_str()));
    }

    /// Fix round 7 (review r6, P2-1): the phone cleared the note (blank markdown, or a Tiptap
    /// doc with no text). Blank bodies are never checkpointed, but the keep still names a
    /// version holding exactly that blank body — a new one, not an older blank — so "Use
    /// phone's version instead" can bring it back.
    #[test]
    fn v0_36_keep_typing_over_a_blank_phone_body_still_names_a_version() {
        let v = TestVault::new();
        let t = now_ms();
        let empty_doc = serde_json::json!({ "type": "doc", "content": [{ "type": "paragraph" }] }).to_string();
        for (format, blank) in [("tiptap", empty_doc.as_str()), ("markdown", "  
")] {
            let id = Uuid::now_v7().to_string();
            upsert_object_core(&v.conn, &phone_push(&id, "phone text", t)).unwrap();
            v.conn.execute("UPDATE objects SET content_format = ?1 WHERE id = ?2", params![format, id]).unwrap();
            // An older blank version exists (the query alone could pick it).
            insert_version(&v.conn, &id, None, blank, format, VersionSource::Desktop, t + 1).unwrap();
            upsert_object_core(
                &v.conn,
                &IncomingObject { content: Some(blank.to_string()), ..phone_push(&id, "x", t + 2) },
            )
            .unwrap();
            let patch = ObjectPatch { content: Some(doc("desk typing")), ..Default::default() };
            let kept = keep_typing_core(&v.conn, &id, &patch, None, t + 10_000).unwrap();
            let vid = kept.phone_version_id.expect("a blank phone body still gets a version");
            let version = get_version_core(&v.conn, &id, &vid).unwrap();
            assert_eq!(version.content, blank, "{format}");
            assert_eq!(version.content_format, format);
            assert_eq!(version.source, "phone", "{format}: labelled by its writer");
            assert_eq!(version.created_at, t + 10_000, "{format}: the keep's own version, not the older blank");
            // Review r24 (P3): a titled blank body is checkpointed (Amendment 8), and the keep
            // reuses that version instead of inserting the same state again.
            let same: i64 = v
                .conn
                .query_row(
                    "SELECT COUNT(*) FROM object_versions WHERE object_id = ?1 AND title = 'x' AND content = ?2",
                    params![id, blank],
                    |r| r.get(0),
                )
                .unwrap();
            assert_eq!(same, 1, "{format}: one version of the cleared note, not two");
            // And it restores.
            let restored = restore_version_core(&v.conn, &id, &vid, t + 20_000).unwrap();
            assert_eq!(restored.content.as_deref(), Some(blank));
        }
    }

    /// Fix round 8 (review r7, P3-1): the restore says which version holds the text it
    /// replaced, from its own transaction — and nothing when there was nothing to replace.
    #[test]
    fn v0_36_restore_names_the_version_it_kept_of_the_replaced_text() {
        let v = TestVault::new();
        let id = new_note(&v.conn, "old");
        let old = list_versions_core(&v.conn, &id).unwrap().last().map(|x| x.id.clone());
        let old = old.unwrap_or_else(|| {
            checkpoint_core(&v.conn, &id, now_ms()).unwrap();
            list_versions_core(&v.conn, &id).unwrap()[0].id.clone()
        });
        edit(&v.conn, &id, "typed since");
        let r = restore_version_kept_core(&v.conn, &id, &old, now_ms() + 10).unwrap();
        let kept = get_version_core(&v.conn, &id, r.replaced_version_id.as_deref().expect("the replaced text was kept")).unwrap();
        assert_eq!(kept.content, doc("typed since"));
        assert_eq!(kept.source, "restore");
        assert_eq!(r.object.content, Some(doc("old")));
        // Restoring the text the note already holds replaces nothing.
        let again = restore_version_kept_core(&v.conn, &id, &old, now_ms() + 20).unwrap();
        assert_eq!(again.replaced_version_id, None);
    }

    /// v0.36: a Vault copy that ran migration 0025 before `is_draft` existed gets it on open.
    #[test]
    fn v0_36_the_draft_column_is_added_to_an_older_0025() {
        let v = TestVault::new();
        // The table as the first 0025 created it (DROP COLUMN can't drop a CHECKed column).
        v.conn
            .execute_batch(
                "DROP TABLE object_versions; \
                 CREATE TABLE object_versions (id TEXT PRIMARY KEY, object_id TEXT NOT NULL, title TEXT, \
                 content TEXT NOT NULL, content_format TEXT NOT NULL, source TEXT NOT NULL, \
                 byte_len INTEGER NOT NULL, created_at INTEGER NOT NULL);",
            )
            .unwrap();
        ensure_draft_column(&v.conn);
        let has: bool = v
            .conn
            .prepare("SELECT 1 FROM pragma_table_info('object_versions') WHERE name = 'is_draft'")
            .unwrap()
            .exists([])
            .unwrap();
        assert!(has);
        ensure_draft_column(&v.conn); // and again: a no-op
    }

    #[test]
    fn v0_36_a_draft_version_needs_a_live_note() {
        let v = TestVault::new();
        assert_eq!(record_draft_core(&v.conn, "no-such-id", &doc("x"), 1).unwrap_err(), "not found");
        let image = make_object(&v.conn, "image", "p");
        assert_eq!(record_draft_core(&v.conn, &image, &doc("x"), 1).unwrap_err(), "not found");
        let note = new_note(&v.conn, "body");
        patch_object_core(&v.conn, &note, &ObjectPatch { deleted: Some(true), ..Default::default() }).unwrap();
        assert_eq!(record_draft_core(&v.conn, &note, &doc("x"), 1).unwrap_err(), "this note is in the Trash");
    }

    #[test]
    fn v0_35_phone_edits_record_phone_versions_through_sync() {
        let v = TestVault::new();
        let id = Uuid::now_v7().to_string();
        let t = now_ms();
        upsert_object_core(&v.conn, &phone_push(&id, "from phone", t)).unwrap();
        assert_eq!(history(&v.conn, &id), vec![(doc("from phone"), "phone".to_string())]);

        // The phone's later edit, once due.
        age(&v.conn, &id, VERSION_INTERVAL_MS);
        upsert_object_core(&v.conn, &phone_push(&id, "phone edit", t + 1)).unwrap();
        assert_eq!(history(&v.conn, &id)[0], (doc("phone edit"), "phone".to_string()));

        // A desktop edit not yet recorded, then a stale push the LWW check refuses: the
        // desktop's content must not be filed under the phone's name.
        edit(&v.conn, &id, "desktop edit");
        age(&v.conn, &id, VERSION_INTERVAL_MS);
        upsert_object_core(&v.conn, &phone_push(&id, "stale", t + 2)).unwrap();
        assert_eq!(history(&v.conn, &id).len(), 2, "a refused push records nothing");

        // The phone's `PATCH /objects/:id` body.
        let patch = ObjectPatch { content: Some(doc("patched on phone")), ..Default::default() };
        patch_object_core_from(&v.conn, &id, &patch, VersionSource::Phone).unwrap();
        assert_eq!(history(&v.conn, &id)[0], (doc("patched on phone"), "phone".to_string()));
    }

    #[test]
    fn v0_35_restore_keeps_what_it_replaced_then_writes_through_the_update_path() {
        let v = TestVault::new();
        let id = new_note(&v.conn, "old words");
        let old = list_versions_core(&v.conn, &id).unwrap()[0].id.clone();
        age(&v.conn, &id, VERSION_INTERVAL_MS);
        edit(&v.conn, &id, "new words");
        let before = fetch_one(&v.conn, &id).unwrap().modified_at;

        let restored = restore_version_core(&v.conn, &id, &old, now_ms() + 5).unwrap();
        assert_eq!(restored.content.as_deref(), Some(doc("old words").as_str()));
        assert_eq!(restored.title.as_deref(), Some("old words"), "the version's title comes back too");
        assert!(restored.modified_at >= before, "a content edit for the phone's pull");
        let h = history(&v.conn, &id);
        assert_eq!(h[0], (doc("new words"), "restore".to_string()), "the replaced content is kept first");
        assert_eq!(h.len(), 3);

        // Restoring what is already there writes nothing.
        let again = list_versions_core(&v.conn, &id).unwrap().last().unwrap().id.clone();
        restore_version_core(&v.conn, &id, &again, now_ms()).unwrap();
        assert_eq!(history(&v.conn, &id).len(), 3);
    }

    /// Why the Notes screen unmounts the editor and waits for its save before restoring:
    /// a save that lands after the restore puts the on-screen text back, and nothing on
    /// the Rust side can tell a late flush from a real edit. The UI's order is the guard
    /// (`lib/noteHistory.ts`'s `runRestore`, with its own test).
    #[test]
    fn v0_35_a_save_after_a_restore_overwrites_it_so_the_order_matters() {
        let v = TestVault::new();
        let id = new_note(&v.conn, "kept");
        let kept = list_versions_core(&v.conn, &id).unwrap()[0].id.clone();
        edit(&v.conn, &id, "on screen");
        restore_version_core(&v.conn, &id, &kept, now_ms()).unwrap();
        assert_eq!(fetch_one(&v.conn, &id).unwrap().content.as_deref(), Some(doc("kept").as_str()));
        // A late editor flush (what an editor left mounted would send on unmount):
        edit(&v.conn, &id, "on screen");
        assert_eq!(fetch_one(&v.conn, &id).unwrap().content.as_deref(), Some(doc("on screen").as_str()));
        assert!(
            history(&v.conn, &id).iter().any(|(c, s)| c == &doc("on screen") && s == "restore"),
            "the text a restore replaced is never lost"
        );
    }

    #[test]
    fn v0_35_restore_refuses_a_trashed_note_and_a_version_of_another_note() {
        let v = TestVault::new();
        let a = new_note(&v.conn, "a");
        let b = new_note(&v.conn, "b");
        let b_version = list_versions_core(&v.conn, &b).unwrap()[0].id.clone();
        assert_eq!(restore_version_core(&v.conn, &a, &b_version, now_ms()).unwrap_err(), "not found");
        let a_version = list_versions_core(&v.conn, &a).unwrap()[0].id.clone();
        edit(&v.conn, &a, "changed");
        patch_object_core(&v.conn, &a, &ObjectPatch { deleted: Some(true), ..Default::default() }).unwrap();
        assert_eq!(restore_version_core(&v.conn, &a, &a_version, now_ms()).unwrap_err(), "this note is in the Trash");
        assert_eq!(history(&v.conn, &a).len(), 1, "the Trash keeps the history (ADR-0055)");
    }

    #[test]
    fn v0_35_reads_are_404_for_unknown_objects_other_types_and_foreign_versions() {
        let v = TestVault::new();
        let note = new_note(&v.conn, "mine");
        let other = new_note(&v.conn, "other");
        let memo = make_object(&v.conn, "voice_memo", "memo");
        let other_version = list_versions_core(&v.conn, &other).unwrap()[0].id.clone();
        assert_eq!(list_versions_core(&v.conn, "no-such-id").unwrap_err(), "not found");
        assert_eq!(list_versions_core(&v.conn, &memo).unwrap_err(), "not found");
        assert_eq!(get_version_core(&v.conn, &note, &other_version).unwrap_err(), "not found");
        assert_eq!(get_version_core(&v.conn, &note, "no-such-version").unwrap_err(), "not found");
        // "not found" is exactly what `ApiError` turns into a 404.
        let e: crate::server::handlers::ApiError = "not found".to_string().into();
        assert_eq!(e.0, axum::http::StatusCode::NOT_FOUND);

        let mine = list_versions_core(&v.conn, &note).unwrap();
        let full = get_version_core(&v.conn, &note, &mine[0].id).unwrap();
        assert_eq!(full.content, doc("mine"));
        assert_eq!(full.byte_len, doc("mine").len() as i64);
    }

    /// The phone reads these over HTTP; the field names are the contract in
    /// `packages/shared/src/api.ts` (`ObjectVersionsResponse`, `ObjectVersionResponse`).
    #[test]
    fn v0_35_http_bodies_match_the_shared_contract() {
        let v = TestVault::new();
        let id = new_note(&v.conn, "shape");
        let list = ObjectVersionsResponse { versions: list_versions_core(&v.conn, &id).unwrap() };
        let json = serde_json::to_value(&list).unwrap();
        let row = json["versions"][0].as_object().unwrap();
        let mut keys: Vec<&str> = row.keys().map(String::as_str).collect();
        keys.sort();
        assert_eq!(keys, vec!["byteLen", "createdAt", "id", "isDraft", "objectId", "source", "title"]);
        let full = serde_json::to_value(get_version_core(&v.conn, &id, &list.versions[0].id).unwrap()).unwrap();
        let mut keys: Vec<&str> = full.as_object().unwrap().keys().map(String::as_str).collect();
        keys.sort();
        assert_eq!(
            keys,
            vec!["byteLen", "content", "contentFormat", "createdAt", "id", "isDraft", "objectId", "source", "title"]
        );
        assert_eq!(full["contentFormat"], "tiptap");
        assert_eq!(full["source"], "desktop");
    }

    /// Both routes sit in `authenticated()`, behind `auth_middleware` (whose token lookup
    /// filters `revoked_at IS NULL`), never in the public router beside `/pair`. The
    /// handlers need a running app, so this reads the router's source, as the tag-link
    /// scan does; `scripts/api-smoke.ps1` exercises them for real.
    #[test]
    fn v0_35_the_version_routes_require_a_paired_phone() {
        // v0.36 review (P2-4): checked on the files as they are and as a Windows checkout
        // (`core.autocrlf`) writes them, with CRLF line ends.
        let router = include_str!("../server/mod.rs");
        let handlers = include_str!("../server/handlers.rs");
        let crlf = |s: &str| s.replace("\r\n", "\n").replace('\n', "\r\n");
        for (router, handlers) in [(router.to_string(), handlers.to_string()), (crlf(router), crlf(handlers))] {
            check_version_routes(&router, &handlers);
        }
    }

    fn check_version_routes(router: &str, handlers: &str) {
        let src = router.replace("\r\n", "\n");
        let src = src.as_str();
        let authed = src.find("fn authenticated(").expect("authenticated router");
        // ...and that router really is wrapped in the auth middleware: its body ends with
        // that layer before the next function starts.
        let body_end = src[authed..].find("\n}\n").map(|i| authed + i).expect("end of authenticated()");
        assert!(
            src[authed..body_end].contains(".layer(middleware::from_fn_with_state(app, auth_middleware))"),
            "authenticated() must be layered with auth_middleware"
        );
        assert!(src.contains("caller_for_request(conn, req.headers()"), "auth_middleware decides through caller_for_request");
        let public = src.find("let public = Router::new()").expect("public router");
        for route in [
            "\"/objects/:id/versions\"",
            "\"/objects/:id/versions/:version_id\"",
            "\"/objects/:id/versions/:version_id/restore\"",
        ] {
            let at = src.find(route).unwrap_or_else(|| panic!("{route} is not routed"));
            assert!(at > authed, "{route} must be registered inside authenticated()");
            assert!(!(at > public && at < authed), "{route} must not be on the public router");
        }
        // ADR-0055 amendment: each history handler checks the cleartext gate first.
        let handlers = handlers.replace("\r\n", "\n");
        for name in ["fn list_object_versions(", "fn get_object_version(", "fn restore_object_version("] {
            let at = handlers.find(name).unwrap_or_else(|| panic!("{name} missing"));
            let body = &handlers[at..at + handlers[at..].find("\n}\n").unwrap()];
            assert!(body.contains("history_gate_for(&app)?;"), "{name} must refuse on the cleartext fallback");
        }
    }

    // --- v0.35 review fixes ---

    /// Make the next version insert fail, as a full disk or a constraint would.
    fn break_version_inserts(conn: &Connection) {
        conn.execute_batch(
            "CREATE TEMP TRIGGER v0_35_refuse_versions BEFORE INSERT ON object_versions \
             BEGIN SELECT RAISE(ABORT, 'v0_35 version refused'); END;",
        )
        .unwrap();
    }

    fn mend_version_inserts(conn: &Connection) {
        conn.execute_batch("DROP TRIGGER v0_35_refuse_versions").unwrap();
    }

    fn stored(conn: &Connection, id: &str) -> Option<(Option<String>, i64)> {
        conn.query_row("SELECT content, modified_at FROM objects WHERE id = ?1", [id], |r| Ok((r.get(0)?, r.get(1)?)))
            .optional()
            .unwrap()
    }

    #[test]
    fn v0_35_a_failed_version_rolls_back_the_desktop_save_with_it() {
        let v = TestVault::new();
        let id = new_note(&v.conn, "kept");
        age(&v.conn, &id, VERSION_INTERVAL_MS);
        let before = stored(&v.conn, &id);
        break_version_inserts(&v.conn);
        let patch = ObjectPatch { content: Some(doc("lost?")), ..Default::default() };
        assert!(patch_object_core(&v.conn, &id, &patch).is_err(), "the save reports the failure");
        assert_eq!(stored(&v.conn, &id), before, "content and modified_at roll back with the version");
        mend_version_inserts(&v.conn);
        patch_object_core(&v.conn, &id, &patch).unwrap();
        assert_eq!(history(&v.conn, &id)[0].0, doc("lost?"), "the retried save records its version");
    }

    #[test]
    fn v0_35_a_failed_version_rolls_back_a_phone_push_and_the_retry_records() {
        let v = TestVault::new();
        let id = Uuid::now_v7().to_string();
        let t = now_ms();
        break_version_inserts(&v.conn);
        assert!(upsert_object_core(&v.conn, &phone_push(&id, "first push", t)).is_err());
        assert_eq!(stored(&v.conn, &id), None, "no half-written row");
        mend_version_inserts(&v.conn);
        upsert_object_core(&v.conn, &phone_push(&id, "first push", t)).unwrap();
        assert_eq!(history(&v.conn, &id), vec![(doc("first push"), "phone".to_string())]);

        // An existing Note: the push's content must not stay committed without its version,
        // or the identical retry sees "unchanged" and skips recording for good.
        age(&v.conn, &id, VERSION_INTERVAL_MS);
        break_version_inserts(&v.conn);
        assert!(upsert_object_core(&v.conn, &phone_push(&id, "second push", t + 1)).is_err());
        assert_eq!(stored(&v.conn, &id).unwrap().0, Some(doc("first push")));
        mend_version_inserts(&v.conn);
        upsert_object_core(&v.conn, &phone_push(&id, "second push", t + 1)).unwrap();
        assert_eq!(history(&v.conn, &id)[0], (doc("second push"), "phone".to_string()), "the retry records");
    }

    #[test]
    fn v0_35_a_failed_version_leaves_no_created_note() {
        let v = TestVault::new();
        break_version_inserts(&v.conn);
        let input = NewObject {
            r#type: "note".to_string(),
            title: None,
            content: Some(doc("never half made")),
            source: "note_editor".to_string(),
            canvas_id: None,
            canvas_x: None,
            canvas_y: None,
            content_format: None,
        };
        assert!(insert_object(&v.conn, &input).is_err());
        let n: i64 = v.conn.query_row("SELECT COUNT(*) FROM objects WHERE type = 'note'", [], |r| r.get(0)).unwrap();
        assert_eq!(n, 0);
    }

    /// The writers' savepoint nests inside a caller's transaction (restore, the Obsidian
    /// import, a canvas import) instead of committing early or failing on `BEGIN`.
    #[test]
    fn v0_35_the_write_savepoint_nests_inside_an_outer_transaction() {
        let v = TestVault::new();
        let id = new_note(&v.conn, "outer");
        {
            let tx = v.conn.unchecked_transaction().unwrap();
            patch_object_core(&tx, &id, &ObjectPatch { content: Some(doc("inner")), ..Default::default() }).unwrap();
            assert_eq!(stored(&tx, &id).unwrap().0, Some(doc("inner")));
            // dropped without commit: rolls back
        }
        assert_eq!(stored(&v.conn, &id).unwrap().0, Some(doc("outer")), "nothing committed past the outer rollback");
    }

    #[test]
    fn v0_35_a_checkpoint_keeps_the_label_of_whoever_wrote_the_body() {
        let v = TestVault::new();
        let id = Uuid::now_v7().to_string();
        let t = now_ms();
        upsert_object_core(&v.conn, &phone_push(&id, "phone one", t)).unwrap();
        edit(&v.conn, &id, "desktop edit"); // not due: no version
        upsert_object_core(&v.conn, &phone_push(&id, "phone two", now_ms() + 10)).unwrap(); // not due either
        assert_eq!(history(&v.conn, &id).len(), 1);
        assert!(checkpoint_core(&v.conn, &id, now_ms()).unwrap());
        assert_eq!(history(&v.conn, &id)[0], (doc("phone two"), "phone".to_string()), "the phone wrote this body");

        edit(&v.conn, &id, "desktop again");
        assert!(checkpoint_core(&v.conn, &id, now_ms()).unwrap());
        assert_eq!(history(&v.conn, &id)[0], (doc("desktop again"), "desktop".to_string()));
    }

    fn linked_doc(text: &str, target: &str) -> String {
        serde_json::json!({
            "type": "doc",
            "content": [{ "type": "paragraph", "content": [
                { "type": "text", "text": text },
                { "type": "wikilink", "attrs": { "objectId": target, "label": "x" } }
            ]}]
        })
        .to_string()
    }

    fn wikilink_edges(conn: &Connection, from: &str) -> Vec<String> {
        let mut stmt = conn
            .prepare(
                "SELECT to_object_id FROM relationships WHERE from_object_id = ?1 \
                 AND origin = 'manual_wikilink' ORDER BY to_object_id",
            )
            .unwrap();
        let rows = stmt.query_map([from], |r| r.get(0)).unwrap();
        rows.collect::<rusqlite::Result<Vec<String>>>().unwrap()
    }

    #[test]
    fn v0_35_wikilink_targets_read_both_formats() {
        assert_eq!(wikilink_targets(&linked_doc("see ", "obj-a"), "tiptap"), Some(vec!["obj-a".to_string()]));
        assert_eq!(wikilink_targets("not json", "tiptap"), Some(vec![]));
        // Markdown is the editor parser's to read (R3): code spans, fences, bad labels.
        assert_eq!(wikilink_targets("`[[tsr:obj-a|A]]` and [[tsr:obj-b|B]]", "markdown"), None);
    }

    #[test]
    fn v0_35_restore_brings_back_the_versions_wikilinks() {
        let v = TestVault::new();
        let a = make_object(&v.conn, "note", "A");
        let b = make_object(&v.conn, "note", "B");
        let c = make_object(&v.conn, "note", "C");
        let id = untitled_note(&v.conn, None); // untitled: a titled note has a version from creation (Amendment 8)
        patch_object_core(&v.conn, &id, &ObjectPatch { content: Some(linked_doc("to ", &a)), ..Default::default() }).unwrap();
        crate::commands::relationships::reconcile_wikilinks_core(&v.conn, &id, std::slice::from_ref(&a)).unwrap();
        let old = list_versions_core(&v.conn, &id).unwrap()[0].id.clone();
        // The user relinks to B (the editor's autosave reconciles), and links C by hand.
        patch_object_core(&v.conn, &id, &ObjectPatch { content: Some(linked_doc("to ", &b)), ..Default::default() }).unwrap();
        crate::commands::relationships::reconcile_wikilinks_core(&v.conn, &id, std::slice::from_ref(&b)).unwrap();
        v.conn
            .execute(
                "INSERT INTO relationships (id, from_object_id, to_object_id, type, origin, created_at) \
                 VALUES ('manual-c', ?1, ?2, 'relatedTo', 'manual_picker', 1)",
                params![id, c],
            )
            .unwrap();
        assert_eq!(wikilink_edges(&v.conn, &id), vec![b.clone()]);

        restore_version_core(&v.conn, &id, &old, now_ms()).unwrap();
        assert_eq!(wikilink_edges(&v.conn, &id), vec![a.clone()], "the graph follows the restored body");
        let picker: i64 = v
            .conn
            .query_row("SELECT COUNT(*) FROM relationships WHERE id = 'manual-c'", [], |r| r.get(0))
            .unwrap();
        assert_eq!(picker, 1, "a hand-made link is not the wikilink pass's to remove");
    }

    #[test]
    fn v0_35_restore_skips_wikilink_targets_purged_since() {
        let v = TestVault::new();
        let a = make_object(&v.conn, "note", "A");
        let id = untitled_note(&v.conn, None); // untitled: a titled note has a version from creation (Amendment 8)
        let body = serde_json::json!({ "type": "doc", "content": [{ "type": "paragraph", "content": [
            { "type": "wikilink", "attrs": { "objectId": a, "label": "A" } },
            { "type": "wikilink", "attrs": { "objectId": "gone-id", "label": "Gone" } }
        ]}]})
        .to_string();
        patch_object_core(&v.conn, &id, &ObjectPatch { content: Some(body), ..Default::default() }).unwrap();
        let old = list_versions_core(&v.conn, &id).unwrap()[0].id.clone();
        edit(&v.conn, &id, "no links now");
        restore_version_core(&v.conn, &id, &old, now_ms()).expect("a purged target doesn't fail the restore");
        assert_eq!(wikilink_edges(&v.conn, &id), vec![a]);
    }

    /// R3: a markdown restore leaves the wikilink edges to the desktop, which reads the
    /// restored body with the editor's own parser right after; Rust must not invent edges
    /// from link-looking text in code (nor drop the hand-made ones).
    #[test]
    fn v0_35_a_markdown_restore_leaves_wikilink_edges_to_the_editors_parser() {
        let v = TestVault::new();
        let a = make_object(&v.conn, "note", "A");
        let c = make_object(&v.conn, "note", "C");
        let id = insert_object(
            &v.conn,
            &NewObject {
                r#type: "note".to_string(),
                title: Some("md".to_string()),
                content: Some(format!("example: `[[tsr:{a}|A]]`\n\n```\n[[tsr:{a}|A]]\n```\n")),
                source: "import".to_string(),
                canvas_id: None,
                canvas_x: None,
                canvas_y: None,
                content_format: Some("markdown".to_string()),
            },
        )
        .unwrap();
        let old = list_versions_core(&v.conn, &id).unwrap()[0].id.clone();
        patch_object_core(&v.conn, &id, &ObjectPatch { content: Some("plain now".to_string()), ..Default::default() })
            .unwrap();
        v.conn
            .execute(
                "INSERT INTO relationships (id, from_object_id, to_object_id, type, origin, created_at) \
                 VALUES ('manual-c', ?1, ?2, 'relatedTo', 'manual_picker', 1)",
                params![id, c],
            )
            .unwrap();
        restore_version_core(&v.conn, &id, &old, now_ms()).unwrap();
        assert!(wikilink_edges(&v.conn, &id).is_empty(), "no edge from links shown only as code");
        let picker: i64 =
            v.conn.query_row("SELECT COUNT(*) FROM relationships WHERE id = 'manual-c'", [], |r| r.get(0)).unwrap();
        assert_eq!(picker, 1);
    }

    /// R1, Rust half: a phone body that arrived inside the 5-minute window (so it has no
    /// version of its own) is what a restore keeps as "Before restore" — as long as the
    /// desktop doesn't save the editor's older text over it first, which the UI no longer
    /// does for an untouched editor (`history.spec.ts`).
    #[test]
    fn v0_35_a_restore_keeps_an_unversioned_phone_body_as_before_restore() {
        let v = TestVault::new();
        let id = Uuid::now_v7().to_string();
        let t = now_ms();
        upsert_object_core(&v.conn, &phone_push(&id, "old words", t)).unwrap();
        let old = list_versions_core(&v.conn, &id).unwrap()[0].id.clone();
        age(&v.conn, &id, VERSION_INTERVAL_MS);
        edit(&v.conn, &id, "desktop words"); // due: a version
        upsert_object_core(&v.conn, &phone_push(&id, "phone words", now_ms() + 10)).unwrap(); // not due
        assert_eq!(history(&v.conn, &id).len(), 2);
        restore_version_core(&v.conn, &id, &old, now_ms() + 20).unwrap();
        assert_eq!(history(&v.conn, &id)[0], (doc("phone words"), "restore".to_string()));
    }

    /// Real requests through an axum router whose middleware makes the auth middleware's
    /// decision (`server::caller_for_request`) against a real migrated Vault: no token and a
    /// revoked token are refused, a live one reads the history. `auth_middleware` is that
    /// call plus the `unauthorized` response; `v0_35_the_version_routes_require_a_paired_phone`
    /// checks the routes sit behind it.
    #[tokio::test]
    async fn v0_35_versions_refuse_a_missing_or_revoked_token() {
        use axum::extract::{Path as AxPath, Request, State as AxState};
        use axum::http::StatusCode;
        use axum::middleware::{from_fn_with_state, Next};
        use axum::response::{IntoResponse, Response};
        use std::sync::{Arc, Mutex};

        let v = TestVault::new();
        let note = new_note(&v.conn, "private");
        for (id, token, revoked) in [("dev-live", "live-token", None), ("dev-gone", "gone-token", Some(5_i64))] {
            v.conn
                .execute(
                    "INSERT INTO devices (id, name, platform, token_hash, token_prefix, created_at, revoked_at) \
                     VALUES (?1, 'phone', 'android', ?2, 'abcdef', 1, ?3)",
                    params![id, crate::pairing::hash_token(token), revoked],
                )
                .unwrap();
        }
        let conn = Arc::new(Mutex::new(crate::db::open(&v.vault_path().join("test.db")).unwrap()));

        async fn auth(AxState(db): AxState<Arc<Mutex<Connection>>>, req: Request, next: Next) -> Response {
            let caller = {
                let c = db.lock().unwrap();
                crate::server::caller_for_request(&c, req.headers(), now_ms())
            };
            match caller {
                Some(_) => next.run(req).await,
                None => StatusCode::UNAUTHORIZED.into_response(),
            }
        }
        let db = conn.clone();
        let app = axum::Router::new()
            .route(
                "/objects/:id/versions",
                axum::routing::get(move |AxPath(id): AxPath<String>| async move {
                    let c = db.lock().unwrap();
                    let versions = list_versions_core(&c, &id).unwrap();
                    axum::Json(ObjectVersionsResponse { versions }).into_response()
                }),
            )
            .layer(from_fn_with_state(conn.clone(), auth));
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}/objects/{note}/versions", listener.local_addr().unwrap());
        let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let client = reqwest::Client::new();

        let none = client.get(&url).send().await.unwrap();
        assert_eq!(none.status(), StatusCode::UNAUTHORIZED, "no token");
        let basic = client.get(&url).header("Authorization", "Basic live-token").send().await.unwrap();
        assert_eq!(basic.status(), StatusCode::UNAUTHORIZED, "not a Bearer token");
        let revoked = client.get(&url).bearer_auth("gone-token").send().await.unwrap();
        assert_eq!(revoked.status(), StatusCode::UNAUTHORIZED, "a revoked phone stays out (ADR-0032)");
        let unknown = client.get(&url).bearer_auth("guess").send().await.unwrap();
        assert_eq!(unknown.status(), StatusCode::UNAUTHORIZED);
        let live = client.get(&url).bearer_auth("live-token").send().await.unwrap();
        assert_eq!(live.status(), StatusCode::OK);
        let body: serde_json::Value = live.json().await.unwrap();
        assert_eq!(body["versions"].as_array().unwrap().len(), 1);
        server.abort();
    }

    // --- ADR-0055 amendment: the phone restores; history follows the search rule ---

    #[test]
    fn v0_35_history_is_refused_on_the_cleartext_fallback_like_search() {
        assert!(!history_allowed(true), "allowLanFallback on: refused");
        assert!(history_allowed(false), "Tailscale only: allowed");
        let refused = crate::server::handlers::history_gate(true).unwrap_err();
        assert_eq!(refused.0, axum::http::StatusCode::FORBIDDEN);
        assert_eq!(refused.1, "lan-fallback-is-cleartext", "the token the phone matches (shared contract)");
        assert!(crate::server::handlers::history_gate(false).is_ok());
        // Same switch as search, so the two can never disagree.
        for on in [true, false] {
            assert_eq!(history_allowed(on), crate::search::remote_search_allowed(on));
        }
    }

    #[test]
    fn v0_35_a_phone_restore_keeps_the_replaced_body_and_records_the_phone_as_writer() {
        let v = TestVault::new();
        let id = new_note(&v.conn, "old words");
        let old = list_versions_core(&v.conn, &id).unwrap()[0].id.clone();
        age(&v.conn, &id, VERSION_INTERVAL_MS);
        edit(&v.conn, &id, "new words");
        crate::commands::tags::add_tag_core(&v.conn, &id, "keep").unwrap();
        let seen = fetch_one(&v.conn, &id).unwrap().modified_at;

        let PhoneRestore::Restored(row) = phone_restore_core(&v.conn, &id, &old, seen, now_ms() + 5).unwrap() else {
            panic!("expected a restore");
        };
        assert_eq!(row.content.as_deref(), Some(doc("old words").as_str()));
        assert_eq!(row.tags.as_ref().map(|t| t.len()), Some(1), "the row carries its tags, as a pulled row does");
        assert_eq!(history(&v.conn, &id)[0], (doc("new words"), "restore".to_string()));
        let writer: Option<String> =
            v.conn.query_row("SELECT content_source FROM objects WHERE id = ?1", [&id], |r| r.get(0)).unwrap();
        assert_eq!(writer.as_deref(), Some("phone"));
        assert!(row.modified_at > seen, "a content edit the phone's next pull also sees");
    }

    #[test]
    fn v0_35_a_stale_phone_restore_writes_nothing() {
        let v = TestVault::new();
        let id = new_note(&v.conn, "old words");
        let old = list_versions_core(&v.conn, &id).unwrap()[0].id.clone();
        let seen = fetch_one(&v.conn, &id).unwrap().modified_at;
        age(&v.conn, &id, VERSION_INTERVAL_MS);
        edit(&v.conn, &id, "edited after the phone looked");
        let before = history(&v.conn, &id);
        let current = fetch_one(&v.conn, &id).unwrap();
        assert!(current.modified_at > seen);
        let PhoneRestore::Stale(row) = phone_restore_core(&v.conn, &id, &old, seen, now_ms()).unwrap() else {
            panic!("expected a conflict");
        };
        assert_eq!(row.content, current.content, "the 409 carries the current row");
        assert_eq!(history(&v.conn, &id), before, "nothing written");
        assert_eq!(fetch_one(&v.conn, &id).unwrap().content, current.content);
    }

    #[test]
    fn v0_35_a_phone_restore_is_404_for_strangers_and_refused_in_the_trash() {
        let v = TestVault::new();
        let a = new_note(&v.conn, "a");
        let b = new_note(&v.conn, "b");
        let memo = make_object(&v.conn, "voice_memo", "memo");
        let b_version = list_versions_core(&v.conn, &b).unwrap()[0].id.clone();
        let far_future = i64::MAX;
        assert_eq!(phone_restore_core(&v.conn, &a, &b_version, far_future, now_ms()).unwrap_err(), "not found");
        assert_eq!(phone_restore_core(&v.conn, "no-such", &b_version, far_future, now_ms()).unwrap_err(), "not found");
        assert_eq!(phone_restore_core(&v.conn, &memo, &b_version, far_future, now_ms()).unwrap_err(), "not found");
        let a_version = list_versions_core(&v.conn, &a).unwrap()[0].id.clone();
        edit(&v.conn, &a, "changed");
        patch_object_core(&v.conn, &a, &ObjectPatch { deleted: Some(true), ..Default::default() }).unwrap();
        assert!(matches!(phone_restore_core(&v.conn, &a, &a_version, far_future, now_ms()).unwrap(), PhoneRestore::Trashed));
        assert_eq!(history(&v.conn, &a).len(), 1, "nothing written");
    }

    /// The whole phone path over real HTTP: the auth decision, the cleartext gate, the
    /// restore core and the response mapping the production handlers use
    /// (`caller_for_request`, `history_gate`, `phone_restore_core`, `restore_response`),
    /// through an axum router on 127.0.0.1 against a real migrated Vault.
    #[tokio::test]
    async fn v0_35_the_phone_restores_over_http_with_the_gate_and_lww() {
        use axum::extract::{Path as AxPath, Request, State as AxState};
        use axum::http::StatusCode;
        use axum::middleware::{from_fn_with_state, Next};
        use axum::response::{IntoResponse, Response};
        use std::sync::atomic::{AtomicBool, Ordering};
        use std::sync::{Arc, Mutex};

        #[derive(Clone)]
        struct St {
            db: Arc<Mutex<Connection>>,
            lan: Arc<AtomicBool>,
        }

        let v = TestVault::new();
        let note = new_note(&v.conn, "old words");
        let old = list_versions_core(&v.conn, &note).unwrap()[0].id.clone();
        age(&v.conn, &note, VERSION_INTERVAL_MS);
        edit(&v.conn, &note, "new words");
        let other = new_note(&v.conn, "other");
        let foreign = list_versions_core(&v.conn, &other).unwrap()[0].id.clone();
        v.conn
            .execute(
                "INSERT INTO devices (id, name, platform, token_hash, token_prefix, created_at) \
                 VALUES ('dev', 'phone', 'android', ?1, 'abcdef', 1)",
                [crate::pairing::hash_token("tok")],
            )
            .unwrap();
        let st = St {
            db: Arc::new(Mutex::new(crate::db::open(&v.vault_path().join("test.db")).unwrap())),
            lan: Arc::new(AtomicBool::new(true)),
        };

        async fn auth(AxState(st): AxState<St>, req: Request, next: Next) -> Response {
            let ok = crate::server::caller_for_request(&st.db.lock().unwrap(), req.headers(), now_ms()).is_some();
            if ok { next.run(req).await } else { StatusCode::UNAUTHORIZED.into_response() }
        }
        async fn list(AxState(st): AxState<St>, AxPath(id): AxPath<String>) -> Response {
            if let Err(e) = crate::server::handlers::history_gate(st.lan.load(Ordering::SeqCst)) {
                return e.into_response();
            }
            let versions = list_versions_core(&st.db.lock().unwrap(), &id);
            match versions {
                Ok(versions) => axum::Json(ObjectVersionsResponse { versions }).into_response(),
                Err(e) => crate::server::handlers::ApiError::from(e).into_response(),
            }
        }
        async fn restore(
            AxState(st): AxState<St>,
            AxPath((id, vid)): AxPath<(String, String)>,
            axum::Json(req): axum::Json<crate::server::handlers::RestoreRequest>,
        ) -> Response {
            if let Err(e) = crate::server::handlers::history_gate(st.lan.load(Ordering::SeqCst)) {
                return e.into_response();
            }
            let outcome = phone_restore_core(&st.db.lock().unwrap(), &id, &vid, req.modified_at, now_ms());
            match outcome.map_err(crate::server::handlers::ApiError::from).and_then(crate::server::handlers::restore_response) {
                Ok(r) => r,
                Err(e) => e.into_response(),
            }
        }
        let app = axum::Router::new()
            .route("/objects/:id/versions", axum::routing::get(list))
            .route("/objects/:id/versions/:version_id/restore", axum::routing::post(restore))
            .layer(from_fn_with_state(st.clone(), auth))
            .with_state(st.clone());
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let c = reqwest::Client::new();
        let restore_url = |n: &str, vid: &str| format!("{base}/objects/{n}/versions/{vid}/restore");
        let current = || fetch_one(&st.db.lock().unwrap(), &note).unwrap();

        // The fallback on: all refused with the shared token, nothing written.
        let r = c.get(format!("{base}/objects/{note}/versions")).bearer_auth("tok").send().await.unwrap();
        assert_eq!(r.status(), StatusCode::FORBIDDEN);
        assert!(r.headers()["content-type"].to_str().unwrap().starts_with("application/json"));
        assert_eq!(r.text().await.unwrap(), r#"{"error":"lan-fallback-is-cleartext"}"#, "byte for byte what /search sends");
        let seen = current().modified_at;
        let body = serde_json::json!({ "modifiedAt": seen });
        let r = c.post(restore_url(&note, &old)).bearer_auth("tok").json(&body).send().await.unwrap();
        assert_eq!(r.status(), StatusCode::FORBIDDEN);
        assert_eq!(current().content, Some(doc("new words")));

        // Tailscale only from here.
        st.lan.store(false, Ordering::SeqCst);
        let r = c.post(restore_url(&note, &old)).json(&body).send().await.unwrap();
        assert_eq!(r.status(), StatusCode::UNAUTHORIZED, "no token");
        let r = c.post(restore_url(&note, &foreign)).bearer_auth("tok").json(&body).send().await.unwrap();
        assert_eq!(r.status(), StatusCode::NOT_FOUND, "another note's version");
        let r = c.post(restore_url("no-such", &old)).bearer_auth("tok").json(&body).send().await.unwrap();
        assert_eq!(r.status(), StatusCode::NOT_FOUND);
        let stale = serde_json::json!({ "modifiedAt": seen - 1 });
        let r = c.post(restore_url(&note, &old)).bearer_auth("tok").json(&stale).send().await.unwrap();
        assert_eq!(r.status(), StatusCode::CONFLICT, "a stale modifiedAt");
        assert!(r.headers()["content-type"].to_str().unwrap().starts_with("application/json"));
        let conflict: serde_json::Value = r.json().await.unwrap();
        assert!(conflict["error"].is_string(), "ConflictResponse.error, as the phone's 409 parser reads");
        assert_eq!(conflict["id"], note.as_str(), "the 409 carries the current row, as PATCH's does");
        assert_eq!(current().content, Some(doc("new words")));

        let r = c.post(restore_url(&note, &old)).bearer_auth("tok").json(&body).send().await.unwrap();
        assert_eq!(r.status(), StatusCode::OK);
        let row: serde_json::Value = r.json().await.unwrap();
        assert_eq!(row["content"], doc("old words"));
        assert_eq!(row["id"], note.as_str());
        assert!(row["tags"].is_array(), "GET /objects shape");
        assert!(row["modifiedAt"].as_i64().unwrap() > seen);
        let listed: serde_json::Value =
            c.get(format!("{base}/objects/{note}/versions")).bearer_auth("tok").send().await.unwrap().json().await.unwrap();
        assert_eq!(listed["versions"][0]["source"], "restore", "the replaced body is history now");
        server.abort();
    }

    /// Addendum: the phone parses every 409 one way and matches one 403 token, so PATCH and
    /// the restore share one 409 builder, and `/search` and history one refusal.
    #[tokio::test]
    async fn v0_35_restore_and_patch_send_the_same_409_and_search_and_history_the_same_403() {
        use axum::body::to_bytes;
        let v = TestVault::new();
        let id = new_note(&v.conn, "row");
        let row = fetch_one(&v.conn, &id).unwrap();
        let patch_409 = crate::server::handlers::conflict_response(&row);
        let restore_409 =
            crate::server::handlers::restore_response(PhoneRestore::Stale(row.clone())).unwrap();
        let mut bodies = Vec::new();
        for r in [patch_409, restore_409] {
            assert_eq!(r.status(), axum::http::StatusCode::CONFLICT);
            assert_eq!(r.headers()["content-type"], "application/json");
            let body: serde_json::Value = serde_json::from_slice(&to_bytes(r.into_body(), 1 << 20).await.unwrap()).unwrap();
            assert!(body["error"].is_string());
            assert_eq!(body["id"], id.as_str());
            bodies.push(body);
        }
        assert_eq!(bodies[0], bodies[1], "PATCH's 409 and the restore's are the same shape");

        let refusal = |e: crate::server::handlers::ApiError| async move {
            let r = axum::response::IntoResponse::into_response(e);
            (r.status(), r.headers()["content-type"].clone(), to_bytes(r.into_body(), 1 << 20).await.unwrap())
        };
        let history = refusal(crate::server::handlers::history_gate(true).unwrap_err()).await;
        let search = refusal(crate::server::handlers::cleartext_refusal()).await;
        assert_eq!(history, search);
        assert_eq!(history.0, axum::http::StatusCode::FORBIDDEN);
        assert_eq!(&history.2[..], br#"{"error":"lan-fallback-is-cleartext"}"#);
        // `/search` builds its refusal with that same function, and PATCH its 409.
        // v0.36 re-check (N4): on the file as it is and as a Windows (CRLF) checkout has it.
        let raw = include_str!("../server/handlers.rs");
        let crlf = raw.replace("\r\n", "\n").replace('\n', "\r\n");
        for source in [raw.to_string(), crlf] {
            let handlers = source.replace("\r\n", "\n");
            let search_fn = &handlers[handlers.find("pub(crate) async fn search(").unwrap()..];
            assert!(search_fn[..search_fn.find("\n}\n").unwrap()].contains("return Err(cleartext_refusal());"));
            // PATCH's stale check may live in the handler or in the write it delegates to.
            let patch_path: String = ["pub(crate) async fn patch_object(", "pub(crate) fn patch_object_write("]
                .iter()
                .filter_map(|name| {
                    handlers.find(name).map(|at| {
                        let f = &handlers[at..];
                        f[..f.find("\n}\n").unwrap()].to_string()
                    })
                })
                .collect();
            assert!(patch_path.contains("return Ok(conflict_response(&current));"), "PATCH's 409 uses conflict_response");
        }
    }

    /// Final review F4: the markdown restore's reconcile (targets read by the editor's parser
    /// on the desktop, sent to `reconcile_wikilinks`) skips a target purged since, still adds
    /// the valid one, still removes the obsolete wikilink edge, keeps a hand-made edge, and is
    /// one savepoint.
    #[test]
    fn v0_35_reconciling_a_restored_markdown_body_skips_purged_targets_and_finishes_the_diff() {
        let v = TestVault::new();
        let b = make_object(&v.conn, "note", "B");
        let c = make_object(&v.conn, "note", "C");
        let d = make_object(&v.conn, "note", "D");
        let id = insert_object(
            &v.conn,
            &NewObject {
                r#type: "note".to_string(),
                title: Some("md".to_string()),
                content: Some(format!("[[tsr:gone-a|A]] and [[tsr:{c}|C]]")),
                source: "import".to_string(),
                canvas_id: None,
                canvas_x: None,
                canvas_y: None,
                content_format: Some("markdown".to_string()),
            },
        )
        .unwrap();
        let old = list_versions_core(&v.conn, &id).unwrap()[0].id.clone();
        patch_object_core(&v.conn, &id, &ObjectPatch { content: Some(format!("[[tsr:{b}|B]]")), ..Default::default() })
            .unwrap();
        crate::commands::relationships::reconcile_wikilinks_core(&v.conn, &id, std::slice::from_ref(&b)).unwrap();
        v.conn
            .execute(
                "INSERT INTO relationships (id, from_object_id, to_object_id, type, origin, created_at)                  VALUES ('manual-d', ?1, ?2, 'relatedTo', 'manual_picker', 1)",
                params![id, d],
            )
            .unwrap();
        restore_version_core(&v.conn, &id, &old, now_ms()).unwrap();
        // What `markdownWikilinkTargets` returns for the restored body (purged A first),
        // plus the note itself, which a link to self must not become.
        let targets = vec!["gone-a".to_string(), c.clone(), id.clone()];
        crate::commands::relationships::reconcile_wikilinks_core(&v.conn, &id, &targets)
            .expect("a purged target is skipped, not a failure");
        assert_eq!(wikilink_edges(&v.conn, &id), vec![c], "C added, obsolete B removed, A and self skipped");
        let picker: i64 =
            v.conn.query_row("SELECT COUNT(*) FROM relationships WHERE id = 'manual-d'", [], |r| r.get(0)).unwrap();
        assert_eq!(picker, 1, "the hand-made edge stays");
    }

    /// F4: the reconcile is one unit — a failure part-way leaves the edges as they were.
    /// Two new targets, the second refused: without the savepoint the first one's edge
    /// stayed behind (and the obsolete edge, removed after the inserts, stayed too).
    #[test]
    fn v0_35_a_failed_reconcile_changes_no_edges() {
        let v = TestVault::new();
        let b = make_object(&v.conn, "note", "B");
        let c = make_object(&v.conn, "note", "C");
        let e = make_object(&v.conn, "note", "E");
        let id = untitled_note(&v.conn, None); // untitled: a titled note has a version from creation (Amendment 8)
        crate::commands::relationships::reconcile_wikilinks_core(&v.conn, &id, std::slice::from_ref(&b)).unwrap();
        v.conn
            .execute_batch(&format!(
                "CREATE TEMP TRIGGER v0_35_refuse_edges BEFORE INSERT ON relationships                  WHEN NEW.to_object_id = '{e}' BEGIN SELECT RAISE(ABORT, 'v0_35 edge refused'); END;"
            ))
            .unwrap();
        let targets = vec![c.clone(), e.clone()];
        assert!(crate::commands::relationships::reconcile_wikilinks_core(&v.conn, &id, &targets).is_err());
        v.conn.execute_batch("DROP TRIGGER v0_35_refuse_edges").unwrap();
        assert_eq!(wikilink_edges(&v.conn, &id), vec![b], "C's edge rolled back with the refused E");
    }

    /// R5-5: links parsed from a body that has since been replaced must not overwrite the
    /// newer body's edges. Read A (markdown, links X); B is committed and reconciled (Y);
    /// then A's delayed reconcile arrives — skipped. Same when B is a Tiptap restore.
    #[test]
    fn v0_35_a_reconcile_for_a_replaced_body_is_skipped() {
        use crate::commands::relationships::{reconcile_wikilinks_if_current, Reconciled};
        let v = TestVault::new();
        let x = make_object(&v.conn, "note", "X");
        let y = make_object(&v.conn, "note", "Y");
        let body_a = format!("links [[tsr:{x}|X]]");
        let id = insert_object(
            &v.conn,
            &NewObject {
                r#type: "note".to_string(),
                title: Some("md".to_string()),
                content: Some(body_a.clone()),
                source: "import".to_string(),
                canvas_id: None,
                canvas_x: None,
                canvas_y: None,
                content_format: Some("markdown".to_string()),
            },
        )
        .unwrap();
        let version_a = list_versions_core(&v.conn, &id).unwrap()[0].id.clone();
        // The handler read A and parsed [X]; now B lands and reconciles itself.
        let body_b = format!("now [[tsr:{y}|Y]]");
        patch_object_core(&v.conn, &id, &ObjectPatch { content: Some(body_b.clone()), ..Default::default() }).unwrap();
        let applied = reconcile_wikilinks_if_current(&v.conn, &id, std::slice::from_ref(&y), Some(&body_b), "markdown").unwrap();
        assert_eq!(applied, Reconciled::Applied);
        // A's delayed reconcile.
        let late = reconcile_wikilinks_if_current(&v.conn, &id, std::slice::from_ref(&x), Some(&body_a), "markdown").unwrap();
        assert_eq!(late, Reconciled::Stale);
        assert_eq!(wikilink_edges(&v.conn, &id), vec![y.clone()], "B's links stand");

        // Markdown replaced by a Tiptap restore, which reconciles inside Rust; a late
        // markdown reconcile for the old body is skipped too.
        let tiptap = serde_json::json!({ "type": "doc", "content": [{ "type": "paragraph", "content": [
            { "type": "wikilink", "attrs": { "objectId": y, "label": "Y" } }
        ]}]})
        .to_string();
        // Restore A over B, then write a Tiptap body and reconcile it as a restore would.
        restore_version_core(&v.conn, &id, &version_a, now_ms()).unwrap();
        v.conn.execute("UPDATE objects SET content_format = 'tiptap' WHERE id = ?1", [&id]).unwrap();
        patch_object_core(&v.conn, &id, &ObjectPatch { content: Some(tiptap.clone()), ..Default::default() }).unwrap();
        crate::commands::relationships::reconcile_wikilinks_core(&v.conn, &id, std::slice::from_ref(&y)).unwrap();
        let late_md = reconcile_wikilinks_if_current(&v.conn, &id, std::slice::from_ref(&x), Some(&body_a), "markdown").unwrap();
        assert_eq!(late_md, Reconciled::Stale, "same text would not do: the format changed");
        assert_eq!(wikilink_edges(&v.conn, &id), vec![y]);
    }

    // --- Amendment 3: the pending link-reconcile list ---

    fn pending(conn: &Connection) -> Vec<String> {
        crate::commands::relationships::list_pending_link_reconciles_core(conn).unwrap()
    }

    fn md_note(conn: &Connection, body: &str) -> String {
        insert_object(
            conn,
            &NewObject {
                r#type: "note".to_string(),
                title: Some("md".to_string()),
                content: Some(body.to_string()),
                source: "import".to_string(),
                canvas_id: None,
                canvas_x: None,
                canvas_y: None,
                content_format: Some("markdown".to_string()),
            },
        )
        .unwrap()
    }

    #[test]
    fn v0_35_a_markdown_restore_queues_its_links_in_the_same_transaction() {
        let v = TestVault::new();
        let x = make_object(&v.conn, "note", "X");
        let id = md_note(&v.conn, &format!("[[tsr:{x}|X]]"));
        let old = list_versions_core(&v.conn, &id).unwrap()[0].id.clone();
        patch_object_core(&v.conn, &id, &ObjectPatch { content: Some("plain".to_string()), ..Default::default() }).unwrap();
        assert_eq!(pending(&v.conn), vec![id.clone()], "a desktop save queues its links");
        crate::commands::relationships::reconcile_pending_links_core(&v.conn, &id, &[], Some("plain"), "markdown").unwrap();

        // Same transaction: if the pending row can't be written, the restored body isn't either.
        v.conn
            .execute_batch(
                "CREATE TEMP TRIGGER v0_35_refuse_pending BEFORE INSERT ON pending_link_reconciles                  BEGIN SELECT RAISE(ABORT, 'v0_35 pending refused'); END;",
            )
            .unwrap();
        let before = history(&v.conn, &id).len();
        assert!(restore_version_core(&v.conn, &id, &old, now_ms()).is_err());
        assert_eq!(fetch_one(&v.conn, &id).unwrap().content.as_deref(), Some("plain"), "the body rolled back too");
        assert_eq!(history(&v.conn, &id).len(), before, "and its Before restore version");
        v.conn.execute_batch("DROP TRIGGER v0_35_refuse_pending").unwrap();

        let seen = fetch_one(&v.conn, &id).unwrap().modified_at;
        assert!(matches!(phone_restore_core(&v.conn, &id, &old, seen, now_ms() + 5).unwrap(), PhoneRestore::Restored(_)));
        assert_eq!(pending(&v.conn), vec![id.clone()], "a phone restore of a markdown note is queued");

        // A Tiptap restore reconciles in Rust and queues nothing.
        let t = new_note(&v.conn, "tiptap");
        let t_old = list_versions_core(&v.conn, &t).unwrap()[0].id.clone();
        age(&v.conn, &t, VERSION_INTERVAL_MS);
        edit(&v.conn, &t, "tiptap edited");
        restore_version_core(&v.conn, &t, &t_old, now_ms()).unwrap();
        assert!(pending(&v.conn).contains(&id));
    }

    #[test]
    fn desktop_keep_queues_links_atomically_for_both_note_formats() {
        use crate::commands::relationships::{reconcile_pending_links_core, Reconciled};
        let v = TestVault::new();
        let a = make_object(&v.conn, "note", "A");
        let b = make_object(&v.conn, "note", "B");
        for markdown in [true, false] {
            let id = if markdown { md_note(&v.conn, "before") } else { new_note(&v.conn, "before") };
            let format = if markdown { "markdown" } else { "tiptap" };
            let body = if markdown { format!("[[tsr:{b}|B]]") } else {
                format!(r#"{{"type":"doc","content":[{{"type":"paragraph","content":[{{"type":"wikilink","attrs":{{"objectId":"{b}","label":"B"}}}}]}}]}}"#)
            };
            crate::commands::relationships::reconcile_wikilinks_core(&v.conn, &id, std::slice::from_ref(&a)).unwrap();
            let patch = ObjectPatch { content: Some(body.clone()), ..Default::default() };
            keep_typing_core(&v.conn, &id, &patch, None, now_ms()).unwrap();
            if !markdown {
                assert_eq!(wikilink_targets(&body, format), Some(vec![b.clone()]));
            }
            assert!(pending(&v.conn).contains(&id));
            assert_eq!(reconcile_pending_links_core(&v.conn, &id, std::slice::from_ref(&a), Some("before"), format).unwrap(), Reconciled::Stale);
            assert!(pending(&v.conn).contains(&id), "stale work must remain queued");
            assert_eq!(reconcile_pending_links_core(&v.conn, &id, std::slice::from_ref(&b), Some(&body), format).unwrap(), Reconciled::Applied);
            assert_eq!(wikilink_edges(&v.conn, &id), vec![b.clone()]);
            assert!(!pending(&v.conn).contains(&id));
        }
    }

    #[test]
    fn desktop_keep_rolls_back_if_its_link_retry_cannot_be_queued() {
        let v = TestVault::new();
        let id = md_note(&v.conn, "before");
        let before = history(&v.conn, &id).len();
        v.conn.execute_batch(
            "CREATE TEMP TRIGGER refuse_keep_link_queue BEFORE INSERT ON pending_link_reconciles \
             BEGIN SELECT RAISE(ABORT, 'queue unavailable'); END;",
        ).unwrap();
        let patch = ObjectPatch { content: Some("after".to_string()), ..Default::default() };
        assert!(keep_typing_core(&v.conn, &id, &patch, None, now_ms()).is_err());
        assert_eq!(fetch_one(&v.conn, &id).unwrap().content.as_deref(), Some("before"));
        assert_eq!(history(&v.conn, &id).len(), before);
        assert!(pending(&v.conn).is_empty());
    }

    #[test]
    fn v0_35_phone_edits_of_markdown_notes_are_queued_and_others_are_not() {
        let v = TestVault::new();
        let md = md_note(&v.conn, "first");
        let tiptap = new_note(&v.conn, "first");
        let patch = ObjectPatch { content: Some("phone words".to_string()), ..Default::default() };
        patch_object_core_from(&v.conn, &tiptap, &patch, VersionSource::Phone).unwrap();
        assert!(pending(&v.conn).is_empty(), "Tiptap: not queued (see the round-7 report)");
        patch_object_core_from(&v.conn, &md, &patch, VersionSource::Phone).unwrap();
        assert_eq!(pending(&v.conn), vec![md.clone()], "the phone's PATCH of a markdown note");

        let pushed = Uuid::now_v7().to_string();
        let mut push = phone_push(&pushed, "x", now_ms());
        push.content = Some("pushed [[tsr:abc|A]]".to_string());
        push.content_format = Some("markdown".to_string());
        upsert_object_core(&v.conn, &push).unwrap();
        assert!(pending(&v.conn).contains(&pushed), "the phone's push of a markdown note");
        // An identical re-push changes no body and queues nothing new.
        crate::commands::relationships::reconcile_pending_links_core(
            &v.conn,
            &pushed,
            &[],
            Some("pushed [[tsr:abc|A]]"),
            "markdown",
        )
        .unwrap();
        upsert_object_core(&v.conn, &push).unwrap();
        assert!(!pending(&v.conn).contains(&pushed));
    }

    #[test]
    fn v0_35_a_pending_note_is_cleared_only_by_a_reconcile_of_its_current_body() {
        use crate::commands::relationships::{reconcile_pending_links_core, Reconciled};
        let v = TestVault::new();
        let x = make_object(&v.conn, "note", "X");
        let y = make_object(&v.conn, "note", "Y");
        let body_a = format!("[[tsr:{x}|X]]");
        let id = md_note(&v.conn, &body_a);
        crate::commands::relationships::queue_link_reconcile(&v.conn, &id, 1).unwrap();
        let body_b = format!("[[tsr:{y}|Y]]");
        patch_object_core_from(&v.conn, &id, &ObjectPatch { content: Some(body_b.clone()), ..Default::default() }, VersionSource::Phone)
            .unwrap();
        // A drain that read A: stale, nothing changes, still pending.
        let stale = reconcile_pending_links_core(&v.conn, &id, std::slice::from_ref(&x), Some(&body_a), "markdown").unwrap();
        assert_eq!(stale, Reconciled::Stale);
        assert_eq!(pending(&v.conn), vec![id.clone()]);
        assert!(wikilink_edges(&v.conn, &id).is_empty());
        // Re-read B: applied and cleared together.
        let applied = reconcile_pending_links_core(&v.conn, &id, std::slice::from_ref(&y), Some(&body_b), "markdown").unwrap();
        assert_eq!(applied, Reconciled::Applied);
        assert!(pending(&v.conn).is_empty());
        assert_eq!(wikilink_edges(&v.conn, &id), vec![y]);
    }

    #[test]
    fn v0_35_purging_a_note_takes_its_pending_row() {
        let v = TestVault::new();
        let id = md_note(&v.conn, "body");
        crate::commands::relationships::queue_link_reconcile(&v.conn, &id, 1).unwrap();
        v.conn.execute("DELETE FROM object_versions WHERE object_id = ?1", [&id]).unwrap();
        v.conn.execute("DELETE FROM objects WHERE id = ?1", [&id]).unwrap();
        assert!(pending(&v.conn).is_empty(), "ON DELETE CASCADE");
    }

    // --- Retention (ADR-0055) ---

    const NOW: i64 = 1_800_000_000_000;

    fn rows(object_id: &str, ages_ms: &[i64]) -> Vec<(String, String, i64)> {
        ages_ms.iter().enumerate().map(|(i, a)| (format!("{object_id}-{i}"), object_id.to_string(), NOW - a)).collect()
    }

    fn sorted(mut v: Vec<String>) -> Vec<String> {
        v.sort();
        v
    }

    #[test]
    fn v0_35_prune_keeps_the_last_day_whole_and_drops_beyond_the_window() {
        let r = rows("n", &[0, HOUR_MS / 2, HOUR_MS / 3, 20 * HOUR_MS, 31 * DAY_MS, 40 * DAY_MS]);
        assert_eq!(sorted(versions_to_prune(&r, NOW, Some(30))), vec!["n-4", "n-5"], "only the two past 30 days go");
        assert!(versions_to_prune(&r, NOW, None).is_empty(), "forever keeps them (one per day each)");
        assert_eq!(sorted(versions_to_prune(&r, NOW, Some(7))), vec!["n-4", "n-5"]);
    }

    #[test]
    fn v0_35_prune_thins_to_one_per_hour_then_one_per_day() {
        let hour_start = (NOW - 3 * DAY_MS).div_euclid(HOUR_MS) * HOUR_MS; // inside the hourly band
        let old_day = (NOW - 20 * DAY_MS).div_euclid(DAY_MS) * DAY_MS;
        let r = vec![
            ("newest".to_string(), "n".to_string(), NOW),
            ("h-late".to_string(), "n".to_string(), hour_start + 50 * 60_000),
            ("h-early".to_string(), "n".to_string(), hour_start + 10 * 60_000),
            ("h-prev".to_string(), "n".to_string(), hour_start - 10 * 60_000),
            ("d-late".to_string(), "n".to_string(), old_day + 20 * HOUR_MS),
            ("d-early".to_string(), "n".to_string(), old_day + 2 * HOUR_MS),
        ];
        let dropped = sorted(versions_to_prune(&r, NOW, None));
        assert_eq!(dropped, vec!["d-early", "h-early"], "the newest in each hour / day stays");
        // Stable: pruning what is left drops nothing more.
        let left: Vec<_> = r.into_iter().filter(|(id, _, _)| !dropped.contains(id)).collect();
        assert!(versions_to_prune(&left, NOW, None).is_empty());
    }

    #[test]
    fn v0_35_prune_never_drops_a_notes_newest_version() {
        let r = [rows("a", &[400 * DAY_MS, 401 * DAY_MS]), rows("b", &[0])].concat();
        assert_eq!(versions_to_prune(&r, NOW, Some(7)), vec!["a-1"], "a's newest stays though past the window");
        assert_eq!(versions_to_prune(&rows("c", &[900 * DAY_MS]), NOW, Some(7)), Vec::<String>::new());
    }

    #[test]
    fn v0_35_prune_core_deletes_the_rows() {
        let v = TestVault::new();
        let id = new_note(&v.conn, "one");
        age(&v.conn, &id, VERSION_INTERVAL_MS);
        edit(&v.conn, &id, "two");
        age(&v.conn, &id, 60 * DAY_MS);
        edit(&v.conn, &id, "three"); // due again: three versions, two of them 60 days old
        assert_eq!(history(&v.conn, &id).len(), 3);
        assert_eq!(prune_versions_core(&v.conn, Some(30), now_ms()).unwrap(), 2);
        assert_eq!(history(&v.conn, &id), vec![(doc("three"), "desktop".to_string())]);
    }

    /// ADR-0055: every writer of a Note's `content` records through this module. Read
    /// from the source like `v0_31_30_every_tag_link_writer_moves_synced_at`: a function
    /// that writes `objects.content` must call `record_version_if_due` (or go through
    /// `patch_object_core_from`), or be one of the named writers that never write a Note.
    #[test]
    fn v0_35_every_note_content_writer_records_a_version() {
        fn rust_files(dir: &std::path::Path, out: &mut Vec<std::path::PathBuf>) {
            for entry in std::fs::read_dir(dir).unwrap() {
                let path = entry.unwrap().path();
                if path.is_dir() {
                    rust_files(&path, out);
                } else if path.extension().is_some_and(|e| e == "rs") {
                    out.push(path);
                }
            }
        }
        fn is_fn_header(line: &str) -> bool {
            let t = line.trim_start();
            let t = ["pub(crate) ", "pub(super) ", "pub "].iter().fold(t, |t, p| t.strip_prefix(p).unwrap_or(t));
            let t = t.strip_prefix("async ").unwrap_or(t);
            t.starts_with("fn ")
        }
        /// Does `body` write `objects.content`? Any spelling: an `UPDATE objects SET …`
        /// whose SET list (up to its WHERE) assigns the whole word `content`, an
        /// `INSERT INTO objects (…)` whose column list names it, or an upsert's
        /// `content = CASE`. Whole word, so `content_text` / `content_format` don't count.
        fn writes_content(body: &str) -> bool {
            fn assigns_content(set_list: &str) -> bool {
                let bytes = set_list.as_bytes();
                set_list.match_indices("content").any(|(i, _)| {
                    let before_ok = i == 0 || !(bytes[i - 1].is_ascii_alphanumeric() || bytes[i - 1] == b'_');
                    let after = set_list[i + "content".len()..].trim_start_matches([' ', '\\', '\n', '\r']);
                    before_ok && after.starts_with('=') && !after.starts_with("==")
                })
            }
            fn names_content(columns: &str) -> bool {
                columns.split(',').any(|c| c.trim().trim_matches(['\\', ' ', '\n', '\r']) == "content")
            }
            let flat = body.replace("\\\n", " ");
            flat.match_indices("UPDATE objects SET").any(|(i, m)| {
                let rest = &flat[i + m.len()..];
                assigns_content(&rest[..rest.find("WHERE").unwrap_or(rest.len().min(400))])
            }) || flat.match_indices("INSERT INTO objects (").any(|(i, m)| {
                let rest = &flat[i + m.len()..];
                names_content(&rest[..rest.find(')').unwrap_or(0)])
            }) || flat.contains("content = CASE")
        }
        // Writers whose rows are never Notes: a voice memo's transcript (the desktop's and
        // the user's correction), a PDF's extracted text (`extract_text` jobs, phase 0 of
        // `drain_inner`) and an image's caption (`store_caption` since v0.39, which writes
        // `content` only for an `image` Object; a drawing's reading goes to its picture).
        // Only voice memos change when the user switches the Hindi script.
        // v0.37.2: the two memo transcript writers' bodies moved into `_inner` functions, which
        // their savepoint wrappers call (review round 2).
        const NOT_NOTES: [&str; 8] = [
            "fn set_memo_transcript_core(",
            "fn set_memo_transcript_inner(",
            "fn write_desktop_transcript(",
            "fn write_desktop_transcript_inner(",
            "fn drain_inner(",
            "fn caption_one(",
            "fn rederive_one(",
            "fn store_caption(",
        ];

        let mut files = Vec::new();
        rust_files(&std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src"), &mut files);
        let mut writers = Vec::new();
        let mut missing = Vec::new();
        let mut not_atomic = Vec::new();
        for file in files {
            let text = std::fs::read_to_string(&file).unwrap();
            let test_mod = text
                .match_indices("#[cfg(test)]")
                .find(|(i, m)| text[i + m.len()..].trim_start().starts_with("mod "))
                .map(|(i, _)| i);
            let live = &text[..test_mod.unwrap_or(text.len())];
            let mut chunks: Vec<(String, String)> = vec![(String::new(), String::new())];
            for line in live.lines() {
                if line.trim_start().starts_with("//") {
                    continue;
                }
                if is_fn_header(line) {
                    chunks.push((line.trim().to_string(), String::new()));
                }
                let body = &mut chunks.last_mut().unwrap().1;
                body.push_str(line);
                body.push('\n');
            }
            for (header, body) in &chunks {
                if writes_content(body) {
                    let name = format!("{}: {header}", file.file_name().unwrap().to_string_lossy());
                    if NOT_NOTES.iter().any(|n: &&str| header.contains(n)) {
                        writers.push(name);
                        continue;
                    }
                    let records = body.contains("record_version_if_due(") || body.contains("patch_object_core_from(");
                    if !records {
                        missing.push(name.clone());
                    }
                    // v0.35 review: and atomically — the write and its version in one
                    // savepoint or transaction, opened here or by the one caller that
                    // wraps this function (`in_savepoint(conn, || <this fn>(…))`).
                    let fn_name = header
                        .split("fn ")
                        .nth(1)
                        .and_then(|r| r.split(['(', '<']).next())
                        .unwrap_or("")
                        .to_string();
                    let atomic_here = body.contains("in_savepoint(") || body.contains("transaction()");
                    let wrapped = chunks
                        .iter()
                        .any(|(_, b)| b.contains("in_savepoint(") && b.contains(&format!("{fn_name}(conn")));
                    if !atomic_here && !wrapped {
                        not_atomic.push(name.clone());
                    }
                    writers.push(name);
                }
            }
        }
        assert!(writers.len() >= 8, "found only {} content writers: {writers:#?}", writers.len());
        assert!(missing.is_empty(), "content writers that record no Note version (ADR-0055): {missing:#?}\nall: {writers:#?}");
        assert!(not_atomic.is_empty(), "content writers whose version isn't in the same savepoint: {not_atomic:#?}");
    }

    /// Fix round 20 (review r19, P2): the keep is a compare-and-swap too. A keep decided against
    /// the phone's body P is refused once another editor saved C over P — nothing written,
    /// nothing checkpointed — and goes through while P (or an expected earlier keep) is stored.
    #[test]
    fn v0_36_a_keep_is_refused_when_the_body_it_was_decided_against_was_replaced() {
        use crate::commands::objects::{content_hash, NOTE_CHANGED_ELSEWHERE};
        let v = TestVault::new();
        let id = crate::test_support::make_note(&v.conn, "n", "A");
        let p = "P from the phone".to_string();
        crate::commands::objects::patch_object_core(&v.conn, &id, &ObjectPatch { content: Some(p.clone()), ..Default::default() })
            .unwrap();
        let expected = vec![content_hash(&p), content_hash("A")];
        // Another editor saved C over P meanwhile: the queued keep of B must not replace it.
        crate::commands::objects::patch_object_core(&v.conn, &id, &ObjectPatch { content: Some("C".into()), ..Default::default() })
            .unwrap();
        let b = ObjectPatch { content: Some("B typed".into()), ..Default::default() };
        let versions_before = count_versions(&v.conn, &id);
        let err = keep_typing_core(&v.conn, &id, &b, Some(&expected), now_ms()).unwrap_err();
        assert_eq!(err, NOTE_CHANGED_ELSEWHERE);
        assert_eq!(stored_body(&v.conn, &id), "C", "C stays the note");
        assert_eq!(count_versions(&v.conn, &id), versions_before, "a refused keep checkpoints nothing");
        // With C expected (e.g. an earlier keep it follows), it goes through, C checkpointed first.
        let with_c = vec![content_hash("C")];
        keep_typing_core(&v.conn, &id, &b, Some(&with_c), now_ms() + 1).unwrap();
        assert_eq!(stored_body(&v.conn, &id), "B typed");
        // No expectation: the old unconditional keep.
        keep_typing_core(&v.conn, &id, &ObjectPatch { content: Some("D".into()), ..Default::default() }, None, now_ms() + 2).unwrap();
        assert_eq!(stored_body(&v.conn, &id), "D");
        // Typing equal to the stored body is never refused (nothing would be lost).
        let same = ObjectPatch { content: Some("D".into()), ..Default::default() };
        keep_typing_core(&v.conn, &id, &same, Some(&[content_hash("zzz")]), now_ms() + 3).unwrap();
    }

    fn stored_body(conn: &Connection, id: &str) -> String {
        conn.query_row("SELECT content FROM objects WHERE id = ?1", [id], |r| r.get::<_, Option<String>>(0)).unwrap().unwrap_or_default()
    }

    fn count_versions(conn: &Connection, id: &str) -> i64 {
        conn.query_row("SELECT COUNT(*) FROM object_versions WHERE object_id = ?1", [id], |r| r.get(0)).unwrap()
    }

}
