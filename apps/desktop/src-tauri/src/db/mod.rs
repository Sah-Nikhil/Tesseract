use rusqlite::{Connection, Result};
use std::path::Path;
use std::sync::Once;

static VEC_INIT: Once = Once::new();

/// Register sqlite-vec's `vec0` as an auto-extension. Must run before opening any
/// connection that uses vec0 (ADR-0008/0012). Applies to all later connections.
fn register_sqlite_vec() {
    VEC_INIT.call_once(|| unsafe {
        rusqlite::ffi::sqlite3_auto_extension(Some(std::mem::transmute::<
            *const (),
            unsafe extern "C" fn(
                *mut rusqlite::ffi::sqlite3,
                *mut *mut i8,
                *const rusqlite::ffi::sqlite3_api_routines,
            ) -> i32,
        >(sqlite_vec::sqlite3_vec_init as *const ())));
    });
}

/// v0.17: `TestVault::at_version` opens a connection itself (it must stop the
/// migration loop short, which `open` cannot do) and still needs vec0 registered
/// first — the auto-extension is process-global and `Once`-guarded, so calling
/// this alongside `open` is free.
#[cfg(test)]
pub(crate) fn register_sqlite_vec_for_test() {
    register_sqlite_vec();
}

const MIGRATION_0001: &str = include_str!("migrations/0001_init.sql");
const MIGRATION_0002: &str = include_str!("migrations/0002_search.sql");
const MIGRATION_0003: &str = include_str!("migrations/0003_markdown.sql");
const MIGRATION_0004: &str = include_str!("migrations/0004_tag_provenance.sql");
const MIGRATION_0005: &str = include_str!("migrations/0005_voice_memo_title.sql");
const MIGRATION_0006: &str = include_str!("migrations/0006_duration.sql");
const MIGRATION_0007: &str = include_str!("migrations/0007_custom_canvas.sql");
const MIGRATION_0008: &str = include_str!("migrations/0008_bookmark_comment.sql");
const MIGRATION_0009: &str = include_str!("migrations/0009_box_placement.sql");
const MIGRATION_0010: &str = include_str!("migrations/0010_user_filing.sql");
const MIGRATION_0011: &str = include_str!("migrations/0011_quick_open.sql");
const MIGRATION_0012: &str = include_str!("migrations/0012_sync_watermark.sql");
const MIGRATION_0013: &str = include_str!("migrations/0013_job_last_error.sql");
const MIGRATION_0014: &str = include_str!("migrations/0014_collection_tag.sql");
const MIGRATION_0015: &str = include_str!("migrations/0015_devices.sql");
const MIGRATION_0016: &str = include_str!("migrations/0016_box_layout_lock.sql");
const MIGRATION_0017: &str = include_str!("migrations/0017_device_sync_report.sql");
const MIGRATION_0018: &str = include_str!("migrations/0018_transcribe_job.sql");
const MIGRATION_0019: &str = include_str!("migrations/0019_bookmark_page_description.sql");
const MIGRATION_0020: &str = include_str!("migrations/0020_transcript_by.sql");
const MIGRATION_0021: &str = include_str!("migrations/0021_ai_tags_seen_hash.sql");
const MIGRATION_0022: &str = include_str!("migrations/0022_tag_links_repull.sql");
// v0.31.31: 23, not 22 — v0.31.30's branch adds 0022 (see the file's header for the merge order).
const MIGRATION_0023: &str = include_str!("migrations/0023_transcript_segments.sql");
const MIGRATION_0024: &str = include_str!("migrations/0024_auto_timing_jobs.sql");
// v0.35 (ADR-0055): the unmerged v0.32-iroh-prototype branch also has a 0025; whichever
// merges second renumbers (see the file's header).
const MIGRATION_0025: &str = include_str!("migrations/0025_object_versions.sql");
// v0.39 (ADR-0057): a drawing's picture and photos on `attachments`.
const MIGRATION_0026: &str = include_str!("migrations/0026_drawing_attachments.sql");
// v0.37 (ADR-0058, 2026-12-08): incomplete phone transcripts.
const MIGRATION_0027: &str = include_str!("migrations/0027_partial_transcripts.sql");
// v0.37.1 (ADR-0060, 2026-12-10): a memo keeps what the recognizer wrote; `vault_meta`.
const MIGRATION_0028: &str = include_str!("migrations/0028_transcript_original.sql");
// v0.37.1 round 3 (ADR-0060, 2026-12-12): personal romanizations.
const MIGRATION_0029: &str = include_str!("migrations/0029_romanize_overrides.sql");
// v0.37.1 round 4 (ADR-0060, 2026-12-12): the user's edit kept beside the original.
const MIGRATION_0030: &str = include_str!("migrations/0030_transcript_user_edit.sql");
// v0.37.1 round 6 (ADR-0060, 2026-12-13): a learned spelling can be deleted (tombstones).
const MIGRATION_0031: &str = include_str!("migrations/0031_romanize_override_deletes.sql");
// v0.37.1 round 8 (ADR-0060, 2026-12-13): an original is kept and marked stale, never deleted.
const MIGRATION_0032: &str = include_str!("migrations/0032_transcript_original_stale.sql");
const MIGRATION_0033: &str = include_str!("migrations/0033_unapplied_edit_receipts.sql");
const MIGRATION_0034: &str = include_str!("migrations/0034_speech_languages.sql");
// v0.37.2: why the desktop could not transcribe a memo, served to the phone.
const MIGRATION_0035: &str = include_str!("migrations/0035_desktop_transcribe_error.sql");
// v0.44: strength, direction, word and reason of a found Relationship.
const MIGRATION_0036: &str = include_str!("migrations/0036_tie_details.sql");
// v0.45 (ADR-0064): the reading of each note Sync sorts by.
const MIGRATION_0037: &str = include_str!("migrations/0037_sort_readings.sql");

// v0.46 (ADR-0065): projects, and boxes inside a box.
const MIGRATION_0038: &str = include_str!("migrations/0038_box_parts.sql");

// v0.47 (ADR-0066): what the generative model made of each note.
const MIGRATION_0039: &str = include_str!("migrations/0039_note_minds.sql");

// v0.47 (ADR-0066): the events that make the organiser sort again.
const MIGRATION_0040: &str = include_str!("migrations/0040_organiser_events.sql");

// v0.48 (ADR-0067): the notes the user wants in no box.
const MIGRATION_0041: &str = include_str!("migrations/0041_left_loose.sql");

// v0.49 (ADR-0068): what the user said about whole groups of notes.
const MIGRATION_0042: &str = include_str!("migrations/0042_group_cards.sql");

/// Ordered migrations. `PRAGMA user_version` tracks the applied version (ADR/D3).
const MIGRATIONS: &[(i64, &str)] = &[
    (1, MIGRATION_0001),
    (2, MIGRATION_0002),
    (3, MIGRATION_0003),
    (4, MIGRATION_0004),
    (5, MIGRATION_0005),
    (6, MIGRATION_0006),
    (7, MIGRATION_0007),
    (8, MIGRATION_0008),
    (9, MIGRATION_0009),
    (10, MIGRATION_0010),
    (11, MIGRATION_0011),
    (12, MIGRATION_0012),
    (13, MIGRATION_0013),
    (14, MIGRATION_0014),
    (15, MIGRATION_0015),
    (16, MIGRATION_0016),
    (17, MIGRATION_0017),
    (18, MIGRATION_0018),
    (19, MIGRATION_0019),
    (20, MIGRATION_0020),
    (21, MIGRATION_0021),
    (22, MIGRATION_0022),
    (23, MIGRATION_0023),
    (24, MIGRATION_0024),
    (25, MIGRATION_0025),
    (26, MIGRATION_0026),
    (27, MIGRATION_0027),
    (28, MIGRATION_0028),
    (29, MIGRATION_0029),
    (30, MIGRATION_0030),
    (31, MIGRATION_0031),
    (32, MIGRATION_0032),
    (33, MIGRATION_0033),
    (34, MIGRATION_0034),
    (35, MIGRATION_0035),
    (36, MIGRATION_0036),
    (37, MIGRATION_0037),
    (38, MIGRATION_0038),
    (39, MIGRATION_0039),
    (40, MIGRATION_0040),
    (41, MIGRATION_0041),
    (42, MIGRATION_0042),
];

/// The newest schema version this build knows how to produce.
pub(crate) const LATEST_VERSION: i64 = 42;

/// Open (or create) the Vault DB, set pragmas, register vec0, run migrations, and
/// sanity-check that sqlite-vec actually loaded (fail loudly now, not in v0.4).
pub fn open(db_path: &Path) -> Result<Connection> {
    register_sqlite_vec();
    let mut conn = Connection::open(db_path)?;
    conn.pragma_update(None, "journal_mode", "WAL")?;
    // v0.36 fix round 4: wait up to 5 s for a lock held by another process instead of
    // failing at once. rusqlite already sets 5000 ms on every new connection
    // (`inner_connection.rs`), so this pins that default rather than changing behaviour; a
    // test fails if it ever becomes 0. Inside the app every query goes through one
    // `Mutex<Connection>`, so it only matters when something outside holds the file. The
    // device run's one "database is locked" (a card save while a test script read the Vault
    // every 3 s from another process) is unexplained: it wasn't a missing timeout, and in WAL a
    // reader doesn't block the writer. Seen only with that outside reader (review r4, P3-7).
    conn.busy_timeout(std::time::Duration::from_millis(BUSY_TIMEOUT_MS))?;
    conn.pragma_update(None, "foreign_keys", "ON")?;
    let was: i64 = conn.query_row("PRAGMA user_version", [], |r| r.get(0))?;
    run_migrations(&mut conn)?;
    // v0.36: a column added to the unreleased migration 0025 after some Vault copies ran it.
    crate::commands::versions::ensure_draft_column(&conn);
    // v0.35/v0.36 review (P1): the other objects added to 0025 after its first version.
    repair_migration_0025(&conn);
    // v0.24.7's card-height correction only reaches a box when something lays that
    // box out, and nothing does that on launch — so on the first run after the
    // upgrade every existing box would keep the old engine's too-short height
    // indefinitely, and the fix would look like it had not shipped. This is the
    // "something". It runs once, keyed off the schema version the file arrived
    // with, and it is deliberately NOT a migration: `layout_box` is Rust, and
    // re-deriving its arithmetic in SQL is exactly how the two would drift.
    if was < BOX_RELAYOUT_VERSION {
        relayout_every_box(&conn);
    }
    let _vec_version: String = conn.query_row("SELECT vec_version()", [], |r| r.get(0))?;
    Ok(conn)
}

/// v0.35/v0.36 review (P1, "Vaults that already ran the earlier migration 0025 never receive
/// the pending table"): migration 0025 is unreleased and grew after its first version — the
/// test desktop and dev Vaults ran an earlier copy and sit at `user_version` 25, so they
/// never run it again. Bring such a Vault up to the current 0025, idempotently, on every open:
///
/// - `objects.content_source` (v0.35 review round 2): who wrote a Note's body.
/// - `pending_link_reconciles` (Amendment 3): without it every drain fails and every write
///   that queues a Note (a markdown restore, a phone edit of a markdown Note) rolls back.
/// - `object_versions.is_draft` (v0.36) is repaired by `versions::ensure_draft_column`.
///
/// Only at version 25 or later, so a Vault below it gets the real migration first. Each
/// step is checked and logged on failure, never fatal: a Vault the user can't open is worse
/// than one feature failing loudly. Nothing to do once 0025 is released as it stands.
pub(crate) fn repair_migration_0025(conn: &Connection) {
    let version: i64 = conn.query_row("PRAGMA user_version", [], |r| r.get(0)).unwrap_or(0);
    if version < 25 {
        return;
    }
    let has_column = |table: &str, column: &str| -> bool {
        conn.prepare(&format!("SELECT 1 FROM pragma_table_info('{table}') WHERE name = ?1"))
            .and_then(|mut st| st.exists([column]))
            .unwrap_or(true)
    };
    if !has_column("objects", "content_source") {
        if let Err(e) = conn.execute_batch(
            "ALTER TABLE objects ADD COLUMN content_source TEXT CHECK (content_source IN ('desktop','phone'))",
        ) {
            eprintln!("[tesseract] could not add objects.content_source: {e}");
        }
    }
    if let Err(e) = conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS pending_link_reconciles ( \
           object_id TEXT PRIMARY KEY REFERENCES objects(id) ON DELETE CASCADE, \
           queued_at INTEGER NOT NULL \
         )",
    ) {
        eprintln!("[tesseract] could not create pending_link_reconciles: {e}");
    }
}

/// v0.36 fix round 4: how long a statement waits for another process's lock.
pub(crate) const BUSY_TIMEOUT_MS: u64 = 5000;

/// The schema version at which every box was re-laid-out once. A Vault that arrives
/// already at or past this has had the pass; one below it has not.
const BOX_RELAYOUT_VERSION: i64 = 16;

/// The one-time pass. Never fails the open: a box that will not lay out is a
/// cosmetic problem, and refusing to start the app over one would turn it into a
/// Vault the user cannot reach.
fn relayout_every_box(conn: &Connection) {
    match crate::commands::canvas::relayout_all_boxes(conn) {
        Ok(0) => {}
        Ok(n) => eprintln!("[tesseract] re-laid out {n} collection box(es) after the upgrade"),
        Err(e) => eprintln!("[tesseract] could not re-lay out boxes after the upgrade: {e}"),
    }
}

/// v0.35 review: what `in_savepoint` needs from a caller's error type, so writers that
/// return `String` errors and writers that return `rusqlite::Error` share one helper.
pub(crate) trait SavepointError {
    fn from_sql(e: rusqlite::Error) -> Self;
}

impl SavepointError for rusqlite::Error {
    fn from_sql(e: rusqlite::Error) -> Self {
        e
    }
}

impl SavepointError for String {
    fn from_sql(e: rusqlite::Error) -> Self {
        e.to_string()
    }
}

/// v0.35 review (ADR-0055): run `body` atomically on a `&Connection`.
///
/// A SAVEPOINT, not `BEGIN`: outside a transaction it opens one, inside one (restore,
/// the Obsidian import, a canvas import's `record_imports`) it nests, where a `BEGIN`
/// would fail with "cannot start a transaction within a transaction". On an error the
/// savepoint is rolled back and released, so the content write, `modified_at`, the jobs
/// and the Note version it records all land together or not at all.
pub(crate) fn in_savepoint<T, E: SavepointError>(
    conn: &Connection,
    body: impl FnOnce() -> std::result::Result<T, E>,
) -> std::result::Result<T, E> {
    conn.execute_batch("SAVEPOINT tesseract_write").map_err(E::from_sql)?;
    match body() {
        Ok(v) => {
            conn.execute_batch("RELEASE tesseract_write").map_err(E::from_sql)?;
            Ok(v)
        }
        Err(e) => {
            // Best effort: the original error is the one worth reporting.
            let _ = conn.execute_batch("ROLLBACK TO tesseract_write; RELEASE tesseract_write");
            Err(e)
        }
    }
}

fn run_migrations(conn: &mut Connection) -> Result<()> {
    run_migrations_to(conn, LATEST_VERSION)
}

/// Apply migrations up to and including `upto`, skipping any already applied.
///
/// v0.17: the `upto` bound exists for tests. A migration that *rebuilds* a table
/// (rather than `ALTER`-ing one) can only be verified by producing the real
/// pre-migration state, running it, and inspecting what survived — and every test
/// DB comes from `db::open`, which always migrates to head. `TestVault::at_version`
/// uses this to stop one short and then step forward deliberately. Nothing in the
/// app calls it with anything but `LATEST_VERSION`.
pub(crate) fn run_migrations_to(conn: &mut Connection, upto: i64) -> Result<()> {
    let mut version: i64 = conn.query_row("PRAGMA user_version", [], |r| r.get(0))?;
    for (n, sql) in MIGRATIONS {
        if *n > upto {
            break;
        }
        if version < *n {
            // v0.17: SQLite's documented procedure for "other kinds of table schema
            // changes" — FK enforcement OFF *outside* the transaction, rebuild,
            // `foreign_key_check`, commit, back ON.
            //
            // This is NOT belt-and-braces. With `foreign_keys = ON`, `DROP TABLE
            // objects` performs an implicit `DELETE FROM objects`, and that DELETE
            // FIRES EVERY `ON DELETE CASCADE` pointing at it — silently wiping
            // object_tags, attachments, relationships, object_ext_task and sync_jobs
            // before the drop completes. `PRAGMA defer_foreign_keys` does NOT prevent
            // this: it defers constraint *checking*, not referential *actions*. And a
            // plain `PRAGMA foreign_keys` is a documented no-op inside a transaction,
            // so it has to be set out here. Verified empirically while writing 0007.
            conn.pragma_update(None, "foreign_keys", "OFF")?;
            let applied = apply_migration(conn, *n, sql);
            // Restore enforcement whether or not the migration succeeded — leaving a
            // long-lived connection with FKs off would silently disable every cascade
            // in the app.
            let restored = conn.pragma_update(None, "foreign_keys", "ON");
            applied?;
            restored?;
            version = *n;
        }
    }
    Ok(())
}

/// One migration, in its own transaction, with a post-condition FK audit. Assumes
/// the caller has already disabled FK enforcement (see `run_migrations_to`).
fn apply_migration(conn: &mut Connection, n: i64, sql: &str) -> Result<()> {
    let tx = conn.transaction()?;
    // Main used 26 for drawings. Speech test builds used it for speech_languages.
    // Both histories share 27 through 33. At 34, apply whichever change is missing.
    let speech_vault = n == 34 && tx.query_row(
        "SELECT EXISTS(SELECT 1 FROM pragma_table_info('objects') WHERE name = 'speech_languages')",
        [],
        |row| row.get::<_, bool>(0),
    )?;
    tx.execute_batch(if speech_vault { MIGRATION_0026 } else { sql })?;
    // Commit the new columns and the one-time drawing pass together so a retry runs both.
    if n == 26 || speech_vault {
        crate::commands::drawings::resummarise_drawings(&tx).map_err(|e| {
            rusqlite::Error::SqliteFailure(
                rusqlite::ffi::Error::new(rusqlite::ffi::SQLITE_ABORT),
                Some(format!("migration {n}'s drawing pass failed: {e}")),
            )
        })?;
    }
    // With enforcement off, a migration that orphans a row would commit happily and
    // surface much later as corrupt data. Fail the migration instead — the
    // transaction rolls back and the Vault is left on the previous version.
    let violations: i64 =
        tx.query_row("SELECT count(*) FROM pragma_foreign_key_check", [], |r| r.get(0))?;
    if violations > 0 {
        return Err(rusqlite::Error::SqliteFailure(
            rusqlite::ffi::Error::new(rusqlite::ffi::SQLITE_CONSTRAINT),
            Some(format!("migration {n} left {violations} foreign key violation(s)")),
        ));
    }
    tx.pragma_update(None, "user_version", n)?;
    tx.commit()
}

#[cfg(test)]
mod tests {
    /// Migration 0025 as its first version ran (v0.35, before the review rounds): the
    /// history table and its index, and nothing else.
    const MIGRATION_0025_FIRST: &str = "
        CREATE TABLE object_versions (
          id             TEXT PRIMARY KEY,
          object_id      TEXT NOT NULL REFERENCES objects(id) ON DELETE CASCADE,
          title          TEXT,
          content        TEXT NOT NULL,
          content_format TEXT NOT NULL CHECK (content_format IN ('tiptap','markdown')),
          source         TEXT NOT NULL CHECK (source IN ('desktop','phone','restore')),
          byte_len       INTEGER NOT NULL,
          created_at     INTEGER NOT NULL
        );
        CREATE INDEX idx_object_versions_object ON object_versions(object_id, created_at DESC);
        PRAGMA user_version = 25;";

    /// Review P1: a Vault that ran the first 0025 (user_version 25, none of the later
    /// additions) is repaired when it is opened, and every later 0025 feature works on it.
    #[test]
    fn v0_35_a_vault_that_ran_the_first_migration_0025_is_repaired_on_open() {
        let v = crate::test_support::TestVault::at_version(24);
        v.conn.execute_batch(MIGRATION_0025_FIRST).unwrap();
        let has = |c: &Connection, sql: &str| -> bool { c.prepare(sql).unwrap().exists([]).unwrap() };
        assert!(!has(&v.conn, "SELECT 1 FROM sqlite_master WHERE name = 'pending_link_reconciles'"));
        assert!(!has(&v.conn, "SELECT 1 FROM pragma_table_info('objects') WHERE name = 'content_source'"));

        let conn = open(&v.vault_path().join("test.db")).unwrap();
        let uv: i64 = conn.query_row("PRAGMA user_version", [], |r| r.get(0)).unwrap();
        assert_eq!(uv, LATEST_VERSION);
        assert!(has(&conn, "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'pending_link_reconciles'"));
        assert!(has(&conn, "SELECT 1 FROM pragma_table_info('objects') WHERE name = 'content_source'"));
        assert!(has(&conn, "SELECT 1 FROM pragma_table_info('object_versions') WHERE name = 'is_draft'"));

        // The features work: a phone edit of a markdown note queues it and records its writer,
        // the drain's commands read and clear it, and a purge cascades.
        let id = crate::commands::objects::insert_object(
            &conn,
            &crate::models::NewObject {
                r#type: "note".to_string(),
                title: Some("md".to_string()),
                content: Some("first".to_string()),
                source: "import".to_string(),
                canvas_id: None,
                canvas_x: None,
                canvas_y: None,
                content_format: Some("markdown".to_string()),
            },
        )
        .unwrap();
        let patch = crate::models::ObjectPatch { content: Some("phone [[tsr:x|X]]".to_string()), ..Default::default() };
        crate::commands::objects::patch_object_core_from(&conn, &id, &patch, crate::commands::versions::VersionSource::Phone)
            .unwrap();
        let writer: Option<String> =
            conn.query_row("SELECT content_source FROM objects WHERE id = ?1", [&id], |r| r.get(0)).unwrap();
        assert_eq!(writer.as_deref(), Some("phone"));
        assert_eq!(crate::commands::relationships::list_pending_link_reconciles_core(&conn).unwrap(), vec![id.clone()]);
        crate::commands::relationships::reconcile_pending_links_core(&conn, &id, &[], Some("phone [[tsr:x|X]]"), "markdown")
            .unwrap();
        assert!(crate::commands::relationships::list_pending_link_reconciles_core(&conn).unwrap().is_empty());
        crate::commands::relationships::queue_link_reconcile(&conn, &id, 1).unwrap();
        conn.execute("DELETE FROM object_versions WHERE object_id = ?1", [&id]).unwrap();
        conn.execute("DELETE FROM objects WHERE id = ?1", [&id]).unwrap();
        assert!(crate::commands::relationships::list_pending_link_reconciles_core(&conn).unwrap().is_empty());

        // Idempotent: opening again changes nothing and fails nothing.
        drop(conn);
        let again = open(&v.vault_path().join("test.db")).unwrap();
        repair_migration_0025(&again);
        assert!(has(&again, "SELECT 1 FROM sqlite_master WHERE name = 'pending_link_reconciles'"));
    }

    use super::*;

    /// v0.36 fix round 4: a write waits for another process's lock instead of failing with
    /// "database is locked" (the device run's card save, while a script read the Vault).
    #[test]
    fn v0_36_a_write_waits_for_another_connections_lock() {
        let v = crate::test_support::TestVault::new();
        let path = v.vault_path().join("test.db");
        let app = open(&path).unwrap();
        let timeout: i64 = app.query_row("PRAGMA busy_timeout", [], |r| r.get(0)).unwrap();
        assert_eq!(timeout, BUSY_TIMEOUT_MS as i64);
        // Another connection holds the write lock for a moment.
        let other = Connection::open(&path).unwrap();
        other.execute_batch("BEGIN IMMEDIATE").unwrap();
        let releaser = std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_millis(300));
            other.execute_batch("COMMIT").unwrap();
        });
        app.execute("UPDATE canvases SET name = name", []).expect("waited for the lock, then wrote");
        releaser.join().unwrap();
    }
    use crate::test_support::TestVault;

    /// The `objects` rebuild in 0007 is the single highest-risk step in v0.17:
    /// 22 columns, 8 FK-referencing tables, 4 indexes, and 3 triggers feeding a
    /// rowid-keyed external-content FTS index. These five tests cover every way
    /// it can go wrong *silently* — a loud failure would surface on first launch
    /// anyway. All of them build the real pre-migration state at version 6 and
    /// then step forward, which is what `TestVault::at_version` exists for.
    ///
    /// Seeds one row with every one of the 22 columns non-NULL and distinguishable.
    fn seed_full_row(conn: &Connection, id: &str) {
        conn.execute(
            "INSERT INTO objects (
                id, type, title, ai_title, ai_summary, content, source, created_at, modified_at,
                primary_collection_id, pinned, list_pinned, canvas_id, canvas_x, canvas_y,
                deleted_at, embedded_hash, embedded_hash_image, content_text, ai_enriched_by,
                content_format, duration_ms
             ) VALUES (
                ?1, 'note', 'the title', 'the ai title', 'the ai summary', 'the content',
                'inbox', 111, 222, NULL, 1, 1, NULL, 12.5, -34.25,
                333, 'hash-text', 'hash-image', 'the content text', 'mobile_draft',
                'markdown', 4444
             )",
            [id],
        )
        .unwrap();
    }

    /// Catches a column-order slip or a dropped column in the `INSERT ... SELECT`.
    /// `embedded_hash`/`embedded_hash_image`/`content_text` matter most: none of
    /// them are in `COLS`, so nothing else in the suite would notice their loss —
    /// but losing the hashes silently re-embeds the whole Vault and losing
    /// content_text silently empties search.
    #[test]
    fn v0_17_migration_preserves_every_object_column() {
        let mut v = TestVault::at_version(6);
        seed_full_row(&v.conn, "obj-full");
        v.migrate_to(7);

        let row = v
            .conn
            .query_row(
                "SELECT type, title, ai_title, ai_summary, content, source, created_at, \
                 modified_at, pinned, list_pinned, canvas_x, canvas_y, deleted_at, \
                 embedded_hash, embedded_hash_image, content_text, ai_enriched_by, \
                 content_format, duration_ms FROM objects WHERE id = 'obj-full'",
                [],
                |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, String>(2)?,
                        r.get::<_, String>(3)?,
                        r.get::<_, String>(4)?,
                        r.get::<_, String>(5)?,
                        r.get::<_, i64>(6)?,
                        r.get::<_, i64>(7)?,
                        r.get::<_, i64>(8)?,
                        r.get::<_, i64>(9)?,
                        r.get::<_, f64>(10)?,
                        r.get::<_, f64>(11)?,
                        r.get::<_, i64>(12)?,
                        r.get::<_, String>(13)?,
                        r.get::<_, String>(14)?,
                        r.get::<_, String>(15)?,
                        r.get::<_, String>(16)?,
                        r.get::<_, String>(17)?,
                        r.get::<_, i64>(18)?,
                    ))
                },
            )
            .unwrap();

        assert_eq!(row.0, "note");
        assert_eq!(row.1, "the title");
        assert_eq!(row.2, "the ai title");
        assert_eq!(row.3, "the ai summary");
        assert_eq!(row.4, "the content");
        assert_eq!(row.5, "inbox");
        assert_eq!(row.6, 111);
        assert_eq!(row.7, 222);
        assert_eq!(row.8, 1);
        assert_eq!(row.9, 1);
        assert_eq!(row.10, 12.5);
        assert_eq!(row.11, -34.25);
        assert_eq!(row.12, 333);
        assert_eq!(row.13, "hash-text");
        assert_eq!(row.14, "hash-image");
        assert_eq!(row.15, "the content text");
        assert_eq!(row.16, "mobile_draft");
        assert_eq!(row.17, "markdown");
        assert_eq!(row.18, 4444);
    }

    /// Column *set* parity, independent of the value round-trip above: same names,
    /// same order, same declared types. A future migration that adds a column and
    /// forgets to carry it here fails on this rather than on a subtle behaviour bug.
    #[test]
    fn v0_17_migration_preserves_object_column_shape() {
        let before = {
            let v = TestVault::at_version(6);
            columns_of(&v.conn, "objects")
        };
        // v0.19: bounded at 8, not `new()` — 0009 legitimately ADDs a column, so this
        // test has to stop at the last version that claimed not to change the shape.
        // What it still guards is 0007's *rebuild*, which is the dangerous kind.
        let after = {
            let v = TestVault::at_version(8);
            columns_of(&v.conn, "objects")
        };
        assert_eq!(before, after, "0007 must not change the column set of `objects`");
        assert_eq!(before.len(), 22);
    }

    /// v0.19: 0009 appends exactly one column and leaves the other 22 untouched — an
    /// `ALTER TABLE ADD COLUMN`, not another rebuild.
    #[test]
    fn v0_19_migration_0009_appends_box_placed_only() {
        let before = {
            let v = TestVault::at_version(8);
            columns_of(&v.conn, "objects")
        };
        let after = {
            let v = TestVault::at_version(9);
            columns_of(&v.conn, "objects")
        };
        assert_eq!(after.len(), before.len() + 1);
        assert_eq!(after[..before.len()], before[..], "existing columns keep name, type and order");
        assert_eq!(after[before.len()].0, "box_placed");
    }

    /// v0.19.4 (ADR-0024): 0010 is additive in the same way 0009 was — one appended
    /// column on `objects`, one on `collections`, one new table. Pinned to version 9
    /// -> 10 rather than "head", so a future migration adding a column doesn't quietly
    /// make this assertion vacuous the way the 0009 test's `TestVault::new()` did.
    #[test]
    fn v0_19_4_migration_0010_appends_filing_columns_only() {
        let before = {
            let v = TestVault::at_version(9);
            columns_of(&v.conn, "objects")
        };
        let v = TestVault::at_version(10);
        let after = columns_of(&v.conn, "objects");

        assert_eq!(after.len(), before.len() + 1);
        assert_eq!(after[..before.len()], before[..], "existing columns keep name, type and order");
        assert_eq!(after[before.len()].0, "filed_by_user");

        let colls = columns_of(&v.conn, "collections");
        assert_eq!(colls.last().unwrap().0, "suggest_tags");
    }

    /// v0.20.2 (ADR-0028): 0012 is additive like 0009/0010, and — unlike 0010 — it
    /// backfills **nothing**. That is load-bearing: `MAX(modified_at, synced_at)` with
    /// `synced_at = 0` is exactly `modified_at`, so no existing row's pull watermark
    /// moves and no phone re-downloads the Vault on upgrade. A migration that "helpfully"
    /// seeded `synced_at = modified_at` would be a no-op today and would break that
    /// equivalence the first time anything read the columns apart.
    #[test]
    fn v0_20_2_migration_0012_appends_synced_at_and_backfills_nothing() {
        let before = {
            let v = TestVault::at_version(11);
            columns_of(&v.conn, "objects")
        };
        let mut v = TestVault::at_version(11);
        v.conn
            .execute(
                "INSERT INTO objects (id, type, source, created_at, modified_at) \
                 VALUES ('o1', 'note', 'capture_stream', 1, 4242)",
                [],
            )
            .unwrap();
        v.migrate_to(12);

        let after = columns_of(&v.conn, "objects");
        assert_eq!(after.len(), before.len() + 1);
        assert_eq!(after[..before.len()], before[..], "existing columns keep name, type and order");
        assert_eq!(after[before.len()].0, "synced_at");

        let (synced, watermark): (i64, i64) = v
            .conn
            .query_row(
                "SELECT synced_at, MAX(modified_at, synced_at) FROM objects WHERE id = 'o1'",
                [],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap();
        assert_eq!(synced, 0, "a pre-existing row is not backfilled");
        assert_eq!(watermark, 4242, "so its pull watermark is still exactly its modified_at");
    }

    /// The backfill is the whole risk of 0010: it rewrites `pinned` for every row.
    /// `pinned = box_placed` is only correct because `box_placed` has had exactly one
    /// writer since 0009 (`set_pinned`), so it is the sole surviving record of an
    /// *explicit* pin. This asserts each of the four populations lands where the
    /// migration header says it should.
    #[test]
    fn v0_19_4_migration_0010_backfill_separates_filing_from_pinning() {
        let mut v = TestVault::at_version(9);
        v.conn
            .execute(
                "INSERT INTO canvases (id, kind, name, created_at) VALUES ('cv', 'inbox', 'Inbox', 0)",
                [],
            )
            .unwrap();
        v.conn
            .execute(
                "INSERT INTO collections (id, name, created_by, created_at) \
                 VALUES ('c1', 'F1', 'user', 0)",
                [],
            )
            .unwrap();
        for (id, coll, pinned, box_placed) in [
            // Explicitly pinned by the user: the only population that stays pinned.
            ("explicit", Some("c1"), 1, 1),
            // Dropped into a box: pinned as a side effect of filing.
            ("filed", Some("c1"), 1, 0),
            // Pinned by a tag edit while sitting loose on the Inbox.
            ("tagged", None, 1, 0),
            // Dragged out of a box — the stranded "pinned-loose" population.
            ("stranded", None, 1, 0),
            // Never touched.
            ("untouched", None, 0, 0),
        ] {
            v.conn
                .execute(
                    "INSERT INTO objects (id, type, source, created_at, modified_at, canvas_id, \
                     primary_collection_id, pinned, box_placed) \
                     VALUES (?1, 'note', 'desktop', 0, 0, 'cv', ?2, ?3, ?4)",
                    rusqlite::params![id, coll, pinned, box_placed],
                )
                .unwrap();
        }

        v.migrate_to(10);

        let state = |id: &str| -> (i64, i64) {
            v.conn
                .query_row(
                    "SELECT pinned, filed_by_user FROM objects WHERE id = ?1",
                    [id],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .unwrap()
        };
        assert_eq!(state("explicit"), (1, 1), "an explicit Pin survives, and its filing is recorded");
        assert_eq!(state("filed"), (0, 1), "a dropped card keeps its box but rejoins Sync");
        assert_eq!(state("tagged"), (0, 0), "a tag edit must no longer cost Sync");
        assert_eq!(state("stranded"), (0, 0), "the pinned-loose population is freed");
        assert_eq!(state("untouched"), (0, 0), "an untouched object is unchanged");
    }

    fn columns_of(conn: &Connection, table: &str) -> Vec<(String, String)> {
        let mut stmt = conn
            .prepare(&format!("SELECT name, type FROM pragma_table_info('{table}') ORDER BY cid"))
            .unwrap();
        let rows = stmt
            .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))
            .unwrap();
        rows.collect::<rusqlite::Result<Vec<_>>>().unwrap()
    }

    /// Catches BOTH rowid drift and a missing/malformed trigger recreation. The
    /// rebuild reassigns rowids unless they're copied explicitly, and
    /// `search/mod.rs` joins `objects.rowid = fts_objects.rowid` directly — so a
    /// drift here returns the WRONG object for a search, which no other test sees.
    #[test]
    fn v0_17_fts_index_survives_objects_rebuild() {
        let mut v = TestVault::at_version(6);
        v.conn
            .execute(
                "INSERT INTO objects (id, type, title, source, created_at, modified_at, content_text) \
                 VALUES ('pre', 'note', 'Marathon', 'inbox', 1, 1, 'zebra crossing')",
                [],
            )
            .unwrap();
        let rowid_before: i64 = v
            .conn
            .query_row("SELECT rowid FROM objects WHERE id = 'pre'", [], |r| r.get(0))
            .unwrap();

        v.migrate_to(7);

        // rowid is stable across the rebuild...
        let rowid_after: i64 = v
            .conn
            .query_row("SELECT rowid FROM objects WHERE id = 'pre'", [], |r| r.get(0))
            .unwrap();
        assert_eq!(rowid_before, rowid_after, "rowids must be copied explicitly");

        // ...the pre-existing row is still findable, and the rowid join still
        // resolves to the SAME object (this is the join search/mod.rs makes).
        let hit: String = v
            .conn
            .query_row(
                "SELECT o.id FROM fts_objects f JOIN objects o ON o.rowid = f.rowid \
                 WHERE fts_objects MATCH 'zebra'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(hit, "pre");

        // ...the UPDATE trigger still re-indexes (delete-old-then-insert-new).
        v.conn
            .execute("UPDATE objects SET content_text = 'giraffe' WHERE id = 'pre'", [])
            .unwrap();
        let stale: i64 = v
            .conn
            .query_row("SELECT count(*) FROM fts_objects WHERE fts_objects MATCH 'zebra'", [], |r| {
                r.get(0)
            })
            .unwrap();
        assert_eq!(stale, 0, "update trigger must delete the OLD indexed values");
        let fresh: i64 = v
            .conn
            .query_row("SELECT count(*) FROM fts_objects WHERE fts_objects MATCH 'giraffe'", [], |r| {
                r.get(0)
            })
            .unwrap();
        assert_eq!(fresh, 1);

        // ...and the INSERT trigger still fires for genuinely new rows.
        v.conn
            .execute(
                "INSERT INTO objects (id, type, title, source, created_at, modified_at, content_text) \
                 VALUES ('post', 'note', 'After', 'inbox', 2, 2, 'okapi')",
                [],
            )
            .unwrap();
        let post: i64 = v
            .conn
            .query_row("SELECT count(*) FROM fts_objects WHERE fts_objects MATCH 'okapi'", [], |r| {
                r.get(0)
            })
            .unwrap();
        assert_eq!(post, 1);
    }

    /// Every one of the 8 FK relationships into `objects` (plus the 2 into
    /// `canvases`) must still resolve after both rebuilds.
    #[test]
    fn v0_17_fk_fan_in_intact() {
        let mut v = TestVault::at_version(6);
        v.conn
            .execute(
                "INSERT INTO canvases (id, kind, name, created_at) VALUES ('cv', 'inbox', 'Inbox', 1)",
                [],
            )
            .unwrap();
        v.conn
            .execute(
                "INSERT INTO objects (id, type, source, created_at, modified_at, canvas_id) \
                 VALUES ('a', 'note', 'inbox', 1, 1, 'cv')",
                [],
            )
            .unwrap();
        v.conn
            .execute(
                "INSERT INTO objects (id, type, source, created_at, modified_at, canvas_id) \
                 VALUES ('b', 'note', 'inbox', 1, 1, 'cv')",
                [],
            )
            .unwrap();
        v.conn
            .execute("INSERT INTO object_ext_task (object_id, status) VALUES ('a', 'todo')", [])
            .unwrap();
        v.conn
            .execute("INSERT INTO attachments (id, object_id, file_path, created_at) VALUES ('at', 'a', 'x.png', 1)", [])
            .unwrap();
        v.conn.execute("INSERT INTO tags (id, name) VALUES ('t', 'x')", []).unwrap();
        v.conn
            .execute("INSERT INTO object_tags (object_id, tag_id) VALUES ('a', 't')", [])
            .unwrap();
        v.conn
            .execute(
                "INSERT INTO relationships (id, from_object_id, to_object_id, type, origin, created_at) \
                 VALUES ('r', 'a', 'b', 'relatedTo', 'manual_picker', 1)",
                [],
            )
            .unwrap();
        v.conn
            .execute(
                "INSERT INTO sync_jobs (id, object_id, job_type, created_at) VALUES ('j', 'a', 'embed_text', 1)",
                [],
            )
            .unwrap();

        v.migrate_to(7);

        let violations: i64 = v
            .conn
            .query_row("SELECT count(*) FROM pragma_foreign_key_check", [], |r| r.get(0))
            .unwrap();
        assert_eq!(violations, 0, "foreign_key_check must be clean after the rebuilds");

        // The dependent rows themselves survived — a cascade misfiring during the
        // DROP would show up here rather than as an FK violation.
        for (table, expected) in [
            ("object_ext_task", 1),
            ("attachments", 1),
            ("object_tags", 1),
            ("relationships", 1),
            ("sync_jobs", 1),
            ("objects", 2),
            ("canvases", 1),
        ] {
            let n: i64 = v
                .conn
                .query_row(&format!("SELECT count(*) FROM {table}"), [], |r| r.get(0))
                .unwrap();
            assert_eq!(n, expected, "{table} lost rows across the rebuild");
        }
    }

    /// The point of the whole migration: the new type and the new canvas kind are
    /// accepted, and `object_ext_canvas`'s UNIQUE really does forbid two host
    /// Objects claiming one Canvas (D4 — an orphan canvas must be a constraint
    /// violation, not silent state).
    #[test]
    fn v0_17_custom_canvas_type_and_kind_accepted() {
        let v = TestVault::new();
        v.conn
            .execute(
                "INSERT INTO canvases (id, kind, name, created_at) VALUES ('cc', 'custom', 'Marathon', 1)",
                [],
            )
            .unwrap();
        v.conn
            .execute(
                "INSERT INTO objects (id, type, title, source, created_at, modified_at) \
                 VALUES ('host', 'custom_canvas', 'Marathon', 'inbox', 1, 1)",
                [],
            )
            .unwrap();
        v.conn
            .execute(
                "INSERT INTO object_ext_canvas (object_id, canvas_id, depth) VALUES ('host', 'cc', 1)",
                [],
            )
            .unwrap();

        // A second host Object for the same Canvas must be refused (D4).
        v.conn
            .execute(
                "INSERT INTO objects (id, type, source, created_at, modified_at) \
                 VALUES ('host2', 'custom_canvas', 'inbox', 1, 1)",
                [],
            )
            .unwrap();
        let dup = v.conn.execute(
            "INSERT INTO object_ext_canvas (object_id, canvas_id, depth) VALUES ('host2', 'cc', 1)",
            [],
        );
        assert!(dup.is_err(), "object_ext_canvas.canvas_id must be UNIQUE (D4)");

        // An unknown canvas kind is still refused — that CHECK was widened, not dropped.
        let bad_kind = v.conn.execute(
            "INSERT INTO canvases (id, kind, created_at) VALUES ('bad', 'saved_search', 1)",
            [],
        );
        assert!(bad_kind.is_err(), "canvases.kind keeps its CHECK");

        // v0.17.2's job type is pre-declared, so sub-phase (c) needs no rebuild.
        v.conn
            .execute(
                "INSERT INTO sync_jobs (id, object_id, job_type, created_at) \
                 VALUES ('j', 'host', 'fetch_link_preview', 1)",
                [],
            )
            .unwrap();
    }

    #[test]
    fn v0_1_migrations_apply_and_vec_loads() {
        let dir = std::env::temp_dir().join(format!("tesseract_test_{}", uuid::Uuid::now_v7()));
        std::fs::create_dir_all(&dir).unwrap();
        let conn = open(&dir.join("test.db")).unwrap();

        // sqlite-vec loaded
        let v: String = conn.query_row("SELECT vec_version()", [], |r| r.get(0)).unwrap();
        assert!(!v.is_empty());

        // migrations applied
        let uv: i64 = conn.query_row("PRAGMA user_version", [], |r| r.get(0)).unwrap();
        assert_eq!(uv, LATEST_VERSION);

        // core table and a vec0 virtual table are both usable
        conn.query_row("SELECT count(*) FROM objects", [], |r| r.get::<_, i64>(0)).unwrap();
        // v0.18.2: migration 0008's extension table
        conn.query_row("SELECT count(*) FROM object_ext_bookmark", [], |r| r.get::<_, i64>(0)).unwrap();
        // v0.31.3: migration 0019's page description beside the comment
        conn.query_row(
            "SELECT count(*) FROM object_ext_bookmark WHERE page_description IS NOT NULL",
            [],
            |r| r.get::<_, i64>(0),
        )
        .unwrap();
        // v0.31.10: migration 0020's transcript owner (ADR-0049), NULL on every row
        conn.query_row("SELECT count(*) FROM objects WHERE transcript_by IS NOT NULL", [], |r| {
            r.get::<_, i64>(0)
        })
        .unwrap();
        // v0.19: migration 0009's layout-ownership flag
        conn.query_row("SELECT count(*) FROM objects WHERE box_placed = 0", [], |r| r.get::<_, i64>(0))
            .unwrap();
        // v0.19.4: migration 0010's membership-ownership flag, tag opt-out table and
        // per-Collection suggestion switch (ADR-0024).
        conn.query_row("SELECT count(*) FROM objects WHERE filed_by_user = 0", [], |r| r.get::<_, i64>(0))
            .unwrap();
        conn.query_row("SELECT count(*) FROM object_tag_optouts", [], |r| r.get::<_, i64>(0)).unwrap();
        conn.query_row("SELECT count(*) FROM collections WHERE suggest_tags = 1", [], |r| {
            r.get::<_, i64>(0)
        })
        .unwrap();
        // v0.20: migration 0011's Quick Open rank. NULL for every existing row, so
        // the count of shelf members on a fresh Vault is zero, not an error.
        conn.query_row(
            "SELECT count(*) FROM collections WHERE quick_open_rank IS NOT NULL",
            [],
            |r| r.get::<_, i64>(0),
        )
        .unwrap();
        // v0.20.2: migration 0012's sync watermark. Zero on every row, and the pull's
        // expression index must exist under the name `list_since_core` depends on.
        conn.query_row("SELECT count(*) FROM objects WHERE synced_at = 0", [], |r| r.get::<_, i64>(0))
            .unwrap();
        let idx: i64 = conn
            .query_row(
                "SELECT count(*) FROM sqlite_master \
                 WHERE type = 'index' AND name = 'idx_objects_sync_watermark'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(idx, 1, "0012's expression index backs every mobile pull");
        conn.query_row("SELECT count(*) FROM object_embeddings_text", [], |r| r.get::<_, i64>(0)).unwrap();

        // v0.9: FTS5 index + search history are usable
        conn.query_row("SELECT count(*) FROM fts_objects", [], |r| r.get::<_, i64>(0)).unwrap();
        conn.query_row("SELECT count(*) FROM search_history", [], |r| r.get::<_, i64>(0)).unwrap();

        drop(conn);
        std::fs::remove_dir_all(&dir).ok();
    }

    /// v0.16.1: migration 5 must clear ONLY the machine-written "Voice memo (M:SS)"
    /// placeholder — a memo the user actually renamed keeps its title, and so does a
    /// non-voice_memo row that happens to be called that. Re-runs the migration's own
    /// statement (it's an idempotent UPDATE) against rows inserted after `open`,
    /// since a fresh Vault has no legacy rows to migrate.
    #[test]
    fn v0_16_1_migration_clears_only_placeholder_voice_memo_titles() {
        let dir = std::env::temp_dir().join(format!("tesseract_test_{}", uuid::Uuid::now_v7()));
        std::fs::create_dir_all(&dir).unwrap();
        let conn = open(&dir.join("test.db")).unwrap();

        let insert = |id: &str, type_: &str, title: &str| {
            conn.execute(
                "INSERT INTO objects (id, type, title, source, created_at, modified_at) \
                 VALUES (?1, ?2, ?3, 'capture_stream', 0, 0)",
                rusqlite::params![id, type_, title],
            )
            .unwrap();
        };
        insert("m1", "voice_memo", "Voice memo (0:12)");
        insert("m2", "voice_memo", "Voice memo (11:07)");
        insert("m3", "voice_memo", "Voice memo about the Ferrari strategy");
        insert("m4", "note", "Voice memo (0:12)");

        conn.execute_batch(MIGRATION_0005).unwrap();

        let title = |id: &str| -> Option<String> {
            conn.query_row("SELECT title FROM objects WHERE id = ?1", [id], |r| r.get(0))
                .unwrap()
        };
        assert_eq!(title("m1"), None, "placeholder must be cleared");
        assert_eq!(title("m2"), None, "two-digit minutes are the same placeholder shape");
        assert_eq!(
            title("m3").as_deref(),
            Some("Voice memo about the Ferrari strategy"),
            "a user-written title must survive"
        );
        assert_eq!(
            title("m4").as_deref(),
            Some("Voice memo (0:12)"),
            "the migration is scoped to type = 'voice_memo'"
        );

        drop(conn);
        std::fs::remove_dir_all(&dir).ok();
    }

    /// v0.9 §7 risk item: "FTS5 trigger correctness with external content — the
    /// classic pitfall (update = delete+insert against stored values)." Exercises
    /// insert/update/delete directly against the trigger triple, not just presence.
    #[test]
    fn v0_9_fts_triggers_track_insert_update_delete() {
        let dir = std::env::temp_dir().join(format!("tesseract_test_{}", uuid::Uuid::now_v7()));
        std::fs::create_dir_all(&dir).unwrap();
        let conn = open(&dir.join("test.db")).unwrap();

        let hit = |q: &str| -> i64 {
            conn.query_row(
                "SELECT COUNT(*) FROM fts_objects WHERE fts_objects MATCH ?1",
                [q],
                |r| r.get(0),
            )
            .unwrap()
        };

        conn.execute(
            "INSERT INTO objects (id, type, title, source, created_at, modified_at, content_text) \
             VALUES ('o1', 'note', 'Ferrari strategy', 'inbox', 0, 0, 'early pit stop notes')",
            [],
        )
        .unwrap();
        assert_eq!(hit("ferrari"), 1, "insert trigger should index the new row");
        assert_eq!(hit("mclaren"), 0);

        conn.execute("UPDATE objects SET title = 'McLaren strategy' WHERE id = 'o1'", [])
            .unwrap();
        assert_eq!(hit("ferrari"), 0, "update trigger must remove the OLD indexed title");
        assert_eq!(hit("mclaren"), 1, "update trigger must index the NEW title");

        conn.execute("DELETE FROM objects WHERE id = 'o1'", []).unwrap();
        assert_eq!(hit("mclaren"), 0, "delete trigger must remove the row from the index");

        drop(conn);
        std::fs::remove_dir_all(&dir).ok();
    }

    /// v0.13: `content_format` defaults `'tiptap'` for pre-existing insert paths, and
    /// the rebuilt `insights` table both accepts `'import_placement'` and preserves
    /// rows that existed under the old (narrower) CHECK.
    #[test]
    fn v0_13_content_format_default_and_insights_rebuild() {
        let dir = std::env::temp_dir().join(format!("tesseract_test_{}", uuid::Uuid::now_v7()));
        std::fs::create_dir_all(&dir).unwrap();
        let conn = open(&dir.join("test.db")).unwrap();

        conn.execute(
            "INSERT INTO objects (id, type, source, created_at, modified_at) \
             VALUES ('o1', 'note', 'inbox', 0, 0)",
            [],
        )
        .unwrap();
        let fmt: String =
            conn.query_row("SELECT content_format FROM objects WHERE id = 'o1'", [], |r| r.get(0)).unwrap();
        assert_eq!(fmt, "tiptap");

        conn.execute(
            "INSERT INTO insights (id, kind, payload, dedupe_key, created_at) \
             VALUES ('i1', 'duplicate', '{}', 'dk1', 0)",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO insights (id, kind, payload, dedupe_key, created_at) \
             VALUES ('i2', 'import_placement', '{}', 'dk2', 0)",
            [],
        )
        .unwrap();
        let count: i64 = conn.query_row("SELECT COUNT(*) FROM insights", [], |r| r.get(0)).unwrap();
        assert_eq!(count, 2, "pre-existing kind still inserts and the new kind is accepted");

        drop(conn);
        std::fs::remove_dir_all(&dir).ok();
    }

    /// v0.20.6 (ADR-0031): migration 0014's one-time backfill, verified against real
    /// pre-migration state — every filed Object gains its Collection's name as a Tag.
    ///
    /// Covers the four cases that make it more than a JOIN: a Collection whose name is
    /// not yet a Tag at all (the row has to be created), one that already is, an Object
    /// with an existing opt-out (never re-tagged, even by an upgrade), and a trashed
    /// Object (skipped).
    #[test]
    fn v0_20_6_migration_0014_backfills_collection_tags() {
        let mut v = crate::test_support::TestVault::at_version(13);
        let c = &v.conn;
        c.execute(
            "INSERT INTO collections (id, name, created_by, created_at) VALUES \
             ('c1', 'Formula 1', 'user', 0), ('c2', 'Rally', 'sync', 0), ('c3', 'Empty', 'user', 0)",
            [],
        )
        .unwrap();
        // 'rally' already exists as a Tag; 'formula 1' does not.
        c.execute("INSERT INTO tags (id, name) VALUES ('t-rally', 'rally')", []).unwrap();
        for (id, coll) in [("o1", "c1"), ("o2", "c1"), ("o3", "c2"), ("o4", "c2")] {
            c.execute(
                "INSERT INTO objects (id, type, source, created_at, modified_at, primary_collection_id) \
                 VALUES (?1, 'note', 'inbox', 100, 100, ?2)",
                rusqlite::params![id, coll],
            )
            .unwrap();
        }
        // o4 was explicitly opted out of 'rally'; o5 is unfiled; o6 is in the Trash.
        c.execute(
            "INSERT INTO object_tag_optouts (object_id, tag_id, created_at) VALUES ('o4', 't-rally', 0)",
            [],
        )
        .unwrap();
        c.execute(
            "INSERT INTO objects (id, type, source, created_at, modified_at) \
             VALUES ('o5', 'note', 'inbox', 100, 100)",
            [],
        )
        .unwrap();
        c.execute(
            "INSERT INTO objects (id, type, source, created_at, modified_at, primary_collection_id, deleted_at) \
             VALUES ('o6', 'note', 'inbox', 100, 100, 'c1', 500)",
            [],
        )
        .unwrap();

        v.migrate_to(14);
        let c = &v.conn;

        let names = |id: &str| -> Vec<String> {
            let mut stmt = c
                .prepare(
                    "SELECT t.name FROM tags t JOIN object_tags ot ON ot.tag_id = t.id \
                     WHERE ot.object_id = ?1 ORDER BY t.name",
                )
                .unwrap();
            let rows = stmt.query_map([id], |r| r.get::<_, String>(0)).unwrap();
            rows.map(|r| r.unwrap()).collect()
        };
        assert_eq!(names("o1"), vec!["formula 1".to_string()], "a name that was not yet a Tag is created");
        assert_eq!(names("o2"), vec!["formula 1".to_string()]);
        assert_eq!(names("o3"), vec!["rally".to_string()], "an existing Tag row is reused, not duplicated");
        assert!(names("o4").is_empty(), "an opt-out outranks the backfill");
        assert!(names("o5").is_empty(), "an unfiled Object gains nothing");
        assert!(names("o6").is_empty(), "a trashed Object is skipped");

        let rally_rows: i64 =
            c.query_row("SELECT COUNT(*) FROM tags WHERE name = 'rally'", [], |r| r.get(0)).unwrap();
        assert_eq!(rally_rows, 1, "tags.name is UNIQUE — a second row would be a runtime error");
        let empty_named: i64 = c
            .query_row("SELECT COUNT(*) FROM tags WHERE name = 'empty'", [], |r| r.get(0))
            .unwrap();
        assert_eq!(empty_named, 0, "a Collection holding nothing contributes no Tag");

        assert_eq!(
            c.query_row("SELECT COUNT(*) FROM object_tags WHERE source <> 'user'", [], |r| r
                .get::<_, i64>(0))
                .unwrap(),
            0,
            "the backfill writes user-sourced rows, so 'Strip and rebuild AI tags' cannot eat them"
        );

        // ADR-0028: tags ride the pull, so the rows that gained one must re-enter the
        // phone's window — and each needs a DISTINCT watermark, because a phone build
        // that sends no `sinceId` pages on a strictly-exclusive `since`.
        let bumped: i64 = c
            .query_row("SELECT COUNT(*) FROM objects WHERE synced_at > 0", [], |r| r.get(0))
            .unwrap();
        assert_eq!(bumped, 3, "o1, o2, o3 gained a Tag; o4/o5/o6 did not");
        let distinct: i64 = c
            .query_row("SELECT COUNT(DISTINCT synced_at) FROM objects WHERE synced_at > 0", [], |r| {
                r.get(0)
            })
            .unwrap();
        assert_eq!(distinct, 3, "no two backfilled rows share a watermark");
        let above_existing: i64 = c
            .query_row(
                "SELECT COUNT(*) FROM objects WHERE synced_at > 0 AND synced_at <= 100",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(above_existing, 0, "and every one leads the highest pre-existing watermark");

        // Part 1 of the same migration: the rebuilt CHECK accepts the new kind.
        c.execute(
            "INSERT INTO insights (id, kind, payload, dedupe_key, created_at) \
             VALUES ('i1', 'collection_tag', '{}', 'dk1', 0)",
            [],
        )
        .unwrap();
    }

    /// v0.14 D7: `object_tags.source` defaults `'user'` for a plain insert (the
    /// conservative default for pre-v0.14 rows going forward too), and the CHECK
    /// rejects anything outside `'user'|'import'|'ai'`.
    #[test]
    fn v0_14_object_tags_source_default_and_check() {
        let dir = std::env::temp_dir().join(format!("tesseract_test_{}", uuid::Uuid::now_v7()));
        std::fs::create_dir_all(&dir).unwrap();
        let conn = open(&dir.join("test.db")).unwrap();

        conn.execute(
            "INSERT INTO objects (id, type, source, created_at, modified_at) \
             VALUES ('o1', 'note', 'inbox', 0, 0)",
            [],
        )
        .unwrap();
        conn.execute("INSERT INTO tags (id, name) VALUES ('t1', 'ferrari')", []).unwrap();
        conn.execute(
            "INSERT INTO object_tags (object_id, tag_id) VALUES ('o1', 't1')",
            [],
        )
        .unwrap();
        let source: String =
            conn.query_row("SELECT source FROM object_tags WHERE object_id = 'o1'", [], |r| r.get(0)).unwrap();
        assert_eq!(source, "user", "pre-v0.14-style inserts default to 'user' provenance");

        conn.execute("INSERT INTO tags (id, name) VALUES ('t2', 'mclaren')", []).unwrap();
        let bad = conn.execute(
            "INSERT INTO object_tags (object_id, tag_id, source) VALUES ('o1', 't2', 'bogus')",
            [],
        );
        assert!(bad.is_err(), "CHECK must reject a source outside user/import/ai");

        drop(conn);
        std::fs::remove_dir_all(&dir).ok();
    }

    /// v0.21 / ADR-0032: 0015 adds `devices` and touches nothing that already
    /// existed. The second half is the part worth pinning — the migration runs on
    /// a Vault full of the user's data, and "adds a table" is exactly the claim
    /// that would go unnoticed if it were false.
    #[test]
    fn v0_21_migration_adds_devices_and_moves_nothing_else() {
        let mut v = TestVault::at_version(14);
        v.conn
            .execute(
                "INSERT INTO objects (id, type, source, created_at, modified_at) \
                 VALUES ('o1', 'note', 'inbox', 10, 10)",
                [],
            )
            .unwrap();
        v.conn.execute("INSERT INTO tags (id, name) VALUES ('t1', 'ferrari')", []).unwrap();
        v.conn
            .execute("INSERT INTO object_tags (object_id, tag_id) VALUES ('o1', 't1')", [])
            .unwrap();
        let before: Vec<(String, i64)> = ["objects", "tags", "object_tags", "collections"]
            .iter()
            .map(|t| {
                let n: i64 = v
                    .conn
                    .query_row(&format!("SELECT COUNT(*) FROM {t}"), [], |r| r.get(0))
                    .unwrap();
                ((*t).to_string(), n)
            })
            .collect();

        assert!(
            columns_of(&v.conn, "devices").is_empty(),
            "devices must not exist before 0015 — otherwise this test proves nothing"
        );
        v.migrate_to(15);

        let cols = columns_of(&v.conn, "devices");
        let names: Vec<&str> = cols.iter().map(|(n, _)| n.as_str()).collect();
        assert_eq!(
            names,
            vec![
                "id",
                "name",
                "platform",
                "token_hash",
                "token_prefix",
                "created_at",
                "last_seen_at",
                "revoked_at"
            ]
        );

        for (table, n) in before {
            let after: i64 = v
                .conn
                .query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |r| r.get(0))
                .unwrap();
            assert_eq!(after, n, "0015 must not touch `{table}`");
        }
        let watermark: i64 = v
            .conn
            .query_row("SELECT MAX(modified_at, synced_at) FROM objects WHERE id = 'o1'", [], |r| {
                r.get(0)
            })
            .unwrap();
        assert_eq!(watermark, 10, "and must not re-date a row into every phone's next pull");
    }

    /// v0.27: 0017 is four plain `ADD COLUMN`s, and the property that matters is
    /// what it leaves alone — an existing device keeps its credential and its row,
    /// and reports NULL until the phone next syncs. A backfill here (0 pending,
    /// status 'ok') would tell the Inbox pill that every phone ever paired is
    /// synced, which is a claim nothing has made.
    #[test]
    fn v0_27_migration_0017_adds_the_report_columns_and_keeps_the_device() {
        let mut v = TestVault::at_version(16);
        v.conn
            .execute(
                "INSERT INTO devices (id, name, platform, token_hash, token_prefix, created_at, last_seen_at)                  VALUES ('d1', 'Pixel 8', 'android', 'hash', 'abcdef', 100, 150)",
                [],
            )
            .unwrap();

        let before = columns_of(&v.conn, "devices");
        let before_names: Vec<&str> = before.iter().map(|(n, _)| n.as_str()).collect();
        assert!(
            !before_names.contains(&"last_sync_at"),
            "the columns must not exist before 0017 — otherwise this test proves nothing"
        );

        v.migrate_to(17);

        let names: Vec<String> = columns_of(&v.conn, "devices").into_iter().map(|(n, _)| n).collect();
        for col in ["last_sync_at", "last_sync_status", "pending_objects", "pending_attachments"] {
            assert!(names.contains(&col.to_string()), "0017 must add `{col}`");
        }

        let (hash, seen, sync): (String, Option<i64>, Option<i64>) = v
            .conn
            .query_row(
                "SELECT token_hash, last_seen_at, last_sync_at FROM devices WHERE id = 'd1'",
                [],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .unwrap();
        assert_eq!(hash, "hash", "an existing phone keeps working across the upgrade");
        assert_eq!(seen, Some(150));
        assert_eq!(sync, None, "and has reported nothing, which is not the same as 'ok'");
    }

    /// v0.31.26 (ADR-0052): 0021 adds `objects.ai_tags_seen_hash` and backfills nothing.
    /// NULL on an existing row is the point: every sparse Object is asked once more after
    /// the upgrade, then left alone until it is edited. A backfill from `embedded_hash`
    /// would mark Objects as asked that never were.
    #[test]
    fn v0_31_26_migration_0021_adds_the_seen_hash_and_backfills_nothing() {
        let mut v = TestVault::at_version(20);
        v.conn
            .execute(
                "INSERT INTO objects (id, type, source, created_at, modified_at, embedded_hash) \
                 VALUES ('o1', 'note', 'test', 1, 1, 'hash-text')",
                [],
            )
            .unwrap();
        let before: Vec<String> = columns_of(&v.conn, "objects").into_iter().map(|(n, _)| n).collect();
        assert!(
            !before.contains(&"ai_tags_seen_hash".to_string()),
            "the column must not exist before 0021, or this test proves nothing"
        );

        v.migrate_to(21);

        let (seen, hash): (Option<String>, String) = v
            .conn
            .query_row("SELECT ai_tags_seen_hash, embedded_hash FROM objects WHERE id = 'o1'", [], |r| {
                Ok((r.get(0)?, r.get(1)?))
            })
            .unwrap();
        assert_eq!(seen, None, "no backfill: the existing Object has not been asked yet");
        assert_eq!(hash, "hash-text", "and keeps its embedding hash");
    }

    /// v0.31.30 (ADR-0053): 0022 moves the pull watermark of every live Object that carries
    /// a tag (or had one removed by hand), once, so every paired phone re-pulls its links.
    /// Each value is above every existing watermark, at or above now, and unique, so a
    /// phone whose cursor is the newest watermark still sees every repaired row, and no
    /// pull has a tie to page through. Untagged and trashed Objects, and every
    /// `modified_at`, are left alone.
    #[test]
    fn v0_31_30_migration_0022_puts_every_tagged_object_on_the_next_pull() {
        let mut v = TestVault::at_version(21);
        let insert = |id: &str, modified: i64, synced: i64, deleted: Option<i64>| {
            v.conn
                .execute(
                    "INSERT INTO objects (id, type, source, created_at, modified_at, synced_at, deleted_at) \
                     VALUES (?1, 'note', 'test', 1, ?2, ?3, ?4)",
                    rusqlite::params![id, modified, synced, deleted],
                )
                .unwrap();
        };
        let ahead = crate::commands::objects::now_ms() + 60_000; // a filing burst ran ahead
        insert("tagged-b", 100, 0, None);
        insert("tagged-a", 200, 0, None);
        insert("opted-out", 300, 0, None);
        insert("plain", 400, 0, None);
        insert("trashed", 500, 0, Some(500));
        insert("newest", 600, ahead, None);
        v.conn.execute("INSERT INTO tags (id, name) VALUES ('t1', 'ferrari')", []).unwrap();
        for id in ["tagged-a", "tagged-b", "trashed"] {
            v.conn.execute("INSERT INTO object_tags (object_id, tag_id) VALUES (?1, 't1')", [id]).unwrap();
        }
        v.conn
            .execute("INSERT INTO object_tag_optouts (object_id, tag_id, created_at) VALUES ('opted-out', 't1', 1)", [])
            .unwrap();
        let before = crate::commands::objects::now_ms();

        v.migrate_to(22);

        let row = |id: &str| -> (i64, i64) {
            v.conn
                .query_row("SELECT modified_at, synced_at FROM objects WHERE id = ?1", [id], |r| {
                    Ok((r.get(0)?, r.get(1)?))
                })
                .unwrap()
        };
        let repaired: Vec<i64> = ["tagged-a", "tagged-b", "opted-out"].iter().map(|id| row(id).1).collect();
        for w in &repaired {
            assert!(*w > ahead, "above every existing watermark, even one ahead of the clock");
            assert!(*w >= before, "at or above now");
        }
        let mut unique = repaired.clone();
        unique.sort();
        unique.dedup();
        assert_eq!(unique.len(), 3, "one value per Object, no tie: {repaired:?}");
        assert_eq!(row("tagged-a").0, 200, "modified_at untouched");
        assert_eq!(row("plain"), (400, 0), "an untagged Object stays put");
        assert_eq!(row("trashed"), (500, 0), "a trashed one too");
        assert_eq!(row("newest"), (600, ahead));

        // The pull reads today's columns (0023 adds `transcript_segments`), so bring the
        // schema up to date first; no later migration moves `synced_at`.
        v.migrate_to(LATEST_VERSION);

        // A phone that pulled everything (its cursor is the newest watermark) gets exactly
        // the repaired rows, and paging one row at a time without the tiebreaker (an old
        // phone build) still reaches all three.
        let pulled = crate::commands::objects::list_since_core(&v.conn, ahead, "", 500).unwrap();
        let mut ids: Vec<&str> = pulled.iter().map(|o| o.id.as_str()).collect();
        ids.sort();
        assert_eq!(ids, vec!["opted-out", "tagged-a", "tagged-b"]);
        let mut cursor = ahead;
        let mut paged = 0;
        while let Some(o) = crate::commands::objects::list_since_core(&v.conn, cursor, "", 1).unwrap().pop() {
            cursor = crate::commands::objects::watermark_of(&v.conn, &o.id).unwrap();
            paged += 1;
        }
        assert_eq!(paged, 3);
    }

    /// v0.31.30: 0022 is one statement over the tagged rows; a Vault 25 times the real
    /// one's size (the test copy has about 200 Objects) migrates inside the bound.
    #[test]
    fn v0_31_30_migration_0022_is_cheap() {
        let mut v = TestVault::at_version(21);
        v.conn.execute("INSERT INTO tags (id, name) VALUES ('t1', 'ferrari')", []).unwrap();
        let tx = v.conn.transaction().unwrap();
        for i in 0..5000 {
            let id = format!("o{i:05}");
            tx.execute(
                "INSERT INTO objects (id, type, source, created_at, modified_at) VALUES (?1, 'note', 'test', 1, ?2)",
                rusqlite::params![id, i],
            )
            .unwrap();
            tx.execute("INSERT INTO object_tags (object_id, tag_id) VALUES (?1, 't1')", [&id]).unwrap();
        }
        tx.commit().unwrap();
        let before = crate::commands::objects::now_ms();
        let start = std::time::Instant::now();
        v.migrate_to(22);
        let took = start.elapsed();
        let (distinct, lowest): (i64, i64) = v
            .conn
            .query_row("SELECT COUNT(DISTINCT synced_at), MIN(synced_at) FROM objects", [], |r| {
                Ok((r.get(0)?, r.get(1)?))
            })
            .unwrap();
        assert_eq!(distinct, 5000);
        // Every watermark here is tiny (modified_at 0..5000), so only the clock keeps the
        // new values above a phone's cursor, which is a `serverTime` near now.
        assert!(lowest >= before, "at or above now ({lowest} < {before})");
        assert!(took < std::time::Duration::from_secs(3), "0022 took {took:?} for 5000 tagged Objects");
    }

    /// v0.31.31 (ADR-0054): 0023 adds `objects.transcript_segments` (NULL on every
    /// existing row) and the `segment_memo` job type, and its `sync_jobs` rebuild keeps
    /// every job with its failure reason (ADR-0030).
    #[test]
    fn v0_31_31_migration_0023_adds_segments_and_keeps_every_job() {
        let mut v = TestVault::at_version(21);
        v.conn
            .execute(
                "INSERT INTO objects (id, type, source, created_at, modified_at, content) \
                 VALUES ('m1', 'voice_memo', 'test', 1, 1, 'words')",
                [],
            )
            .unwrap();
        v.conn
            .execute(
                "INSERT INTO sync_jobs (id, object_id, job_type, status, attempts, created_at, last_error, last_failed_at) \
                 VALUES ('j1', 'm1', 'transcribe', 'failed', 3, 5, 'no audio slot', 6)",
                [],
            )
            .unwrap();
        let refused = v.conn.execute(
            "INSERT INTO sync_jobs (id, object_id, job_type, status, attempts, created_at) \
             VALUES ('j0', 'm1', 'segment_memo', 'pending', 0, 7)",
            [],
        );
        assert!(refused.is_err(), "the job type must not exist before 0023, or this test proves nothing");

        v.migrate_to(23);

        let segs: Option<String> =
            v.conn.query_row("SELECT transcript_segments FROM objects WHERE id = 'm1'", [], |r| r.get(0)).unwrap();
        assert_eq!(segs, None, "no backfill: no timings until something makes them");
        let (status, reason): (String, Option<String>) = v
            .conn
            .query_row("SELECT status, last_error FROM sync_jobs WHERE id = 'j1'", [], |r| Ok((r.get(0)?, r.get(1)?)))
            .unwrap();
        assert_eq!((status.as_str(), reason.as_deref()), ("failed", Some("no audio slot")));
        v.conn
            .execute(
                "INSERT INTO sync_jobs (id, object_id, job_type, status, attempts, created_at) \
                 VALUES ('j2', 'm1', 'segment_memo', 'pending', 0, 7)",
                [],
            )
            .unwrap();
    }

    /// v0.31.33 (ADR-0054 amended): 0024 adds `sync_jobs.auto`, 0 on every existing job
    /// (none of them was queued after a desktop transcript), and refuses anything but 0/1.
    #[test]
    fn v0_31_33_migration_0024_marks_no_existing_job_auto() {
        let mut v = TestVault::at_version(23);
        v.conn
            .execute(
                "INSERT INTO objects (id, type, source, created_at, modified_at, content) \
                 VALUES ('m1', 'voice_memo', 'test', 1, 1, 'words')",
                [],
            )
            .unwrap();
        v.conn
            .execute(
                "INSERT INTO sync_jobs (id, object_id, job_type, status, attempts, created_at, last_error, last_failed_at) \
                 VALUES ('j1', 'm1', 'segment_memo', 'failed', 3, 5, 'heard different words', 6)",
                [],
            )
            .unwrap();
        v.migrate_to(24);
        let (auto, reason): (i64, Option<String>) = v
            .conn
            .query_row("SELECT auto, last_error FROM sync_jobs WHERE id = 'j1'", [], |r| Ok((r.get(0)?, r.get(1)?)))
            .unwrap();
        assert_eq!((auto, reason.as_deref()), (0, Some("heard different words")));
        assert!(v
            .conn
            .execute(
                "INSERT INTO sync_jobs (id, object_id, job_type, status, attempts, created_at, auto) \
                 VALUES ('j2', 'm1', 'segment_memo', 'pending', 0, 7, 2)",
                [],
            )
            .is_err());
    }

    /// v0.37 (ADR-0060): 0034 adds `objects.speech_languages`, NULL on every existing memo
    /// (which the transcribe job reads as English, what those memos were transcribed in),
    /// and leaves the row otherwise untouched.
    #[test]
    fn v0_37_migration_0034_adds_speech_languages_and_backfills_nothing() {
        let mut v = TestVault::at_version(26);
        v.conn
            .execute(
                "INSERT INTO objects (id, type, source, created_at, modified_at, content)                  VALUES ('m1', 'voice_memo', 'test', 1, 1, 'words')",
                [],
            )
            .unwrap();
        v.conn.execute_batch(
            "INSERT INTO objects (id, type, source, created_at, modified_at, ai_title, ai_source)
             VALUES ('d1', 'canvas_drawing', 'test', 1, 1, 'A new drawing', 'words')",
        ).unwrap();
        let before = v.conn.prepare("SELECT speech_languages FROM objects").map(|_| ());
        assert!(before.is_err(), "the column must not exist before 0034, or this test proves nothing");

        v.migrate_to(34);

        let (langs, content): (Option<String>, Option<String>) = v
            .conn
            .query_row("SELECT speech_languages, content FROM objects WHERE id = 'm1'", [], |r| {
                Ok((r.get(0)?, r.get(1)?))
            })
            .unwrap();
        assert_eq!(langs, None, "no backfill: an existing memo stays English");
        assert_eq!(content.as_deref(), Some("words"));
        let uv: i64 = v.conn.query_row("PRAGMA user_version", [], |r| r.get(0)).unwrap();
        assert_eq!(uv, 34);
        let title: String = v.conn.query_row("SELECT ai_title FROM objects WHERE id = 'd1'", [], |r| r.get(0)).unwrap();
        assert_eq!(title, "A new drawing", "a Vault from main has already run the drawing pass");
    }

    /// v0.37.2: 0035 adds `objects.desktop_transcribe_error` and fills it by the live rule
    /// (`jobs::DESKTOP_TRANSCRIBE_ERROR_RULE`): only for `desktop_pending` memos with no pending
    /// transcribe job (of any age, review S1), the most recently failed job's reason; trashed
    /// memos too, without moving their clock (review S3). Live ones move `synced_at` strictly above
    /// now and every watermark, one value per row (review B1). `modified_at` never moves.
    #[test]
    fn v0_37_2_migration_0035_backfills_failed_transcriptions_for_the_pull() {
        let mut v = TestVault::at_version(34);
        v.conn
            .execute_batch(
                "INSERT INTO objects (id, type, source, created_at, modified_at, synced_at, deleted_at, transcript_by) VALUES
                   ('failed', 'voice_memo', 'test', 1, 10, 900, NULL, 'desktop_pending'),
                   ('wrong', 'voice_memo', 'test', 1, 11, 0, NULL, 'desktop_pending'),
                   ('retrying', 'voice_memo', 'test', 1, 12, 0, NULL, 'desktop_pending'),
                   ('latest', 'voice_memo', 'test', 1, 13, 0, NULL, 'desktop_pending'),
                   ('trashed', 'voice_memo', 'test', 1, 14, 0, 50, 'desktop_pending'),
                   ('phone', 'voice_memo', 'test', 1, 15, 0, NULL, NULL),
                   ('note', 'note', 'test', 1, 16, 0, NULL, NULL);
                 INSERT INTO sync_jobs (id, object_id, job_type, status, attempts, created_at, last_error, last_failed_at) VALUES
                   ('j1', 'failed', 'transcribe', 'failed', 3, 5, 'no speech found in the recording', 6),
                   ('j2', 'wrong', 'transcribe', 'failed', 1, 5, 'Couldn''t transcribe this memo in Hindi.', 6),
                   ('j3', 'retrying', 'transcribe', 'pending', 0, 5, 'the audio model is missing', 6),
                   ('j4', 'retrying', 'transcribe', 'failed', 1, 9, 'Couldn''t transcribe this memo in Hindi.', 10),
                   ('j5', 'latest', 'transcribe', 'failed', 3, 9, 'older failure', 6),
                   ('j6', 'latest', 'transcribe', 'failed', 3, 5, 'newest failure', 20),
                   ('j7', 'trashed', 'transcribe', 'failed', 1, 5, 'Couldn''t transcribe this memo in Hindi.', 6),
                   ('j8', 'phone', 'transcribe', 'failed', 3, 5, 'not left to the desktop', 6),
                   ('j9', 'note', 'embed_text', 'failed', 3, 5, 'not a memo', 6);",
            )
            .unwrap();
        assert!(
            v.conn.prepare("SELECT desktop_transcribe_error FROM objects").is_err(),
            "the column must not exist before 0035, or this test proves nothing"
        );
        let before = crate::commands::objects::next_watermark(&v.conn).unwrap();
        let now_before = crate::commands::objects::now_ms();

        v.migrate_to(35);

        let row = |id: &str| -> (Option<String>, i64, i64) {
            v.conn
                .query_row(
                    "SELECT desktop_transcribe_error, synced_at, modified_at FROM objects WHERE id = ?1",
                    [id],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
                )
                .unwrap()
        };
        let (failed, failed_at, failed_modified) = row("failed");
        let (wrong, wrong_at, _) = row("wrong");
        assert_eq!(failed.as_deref(), Some("no speech found in the recording"));
        assert_eq!(wrong.as_deref(), Some("Couldn't transcribe this memo in Hindi."));
        assert!(failed_at >= before && wrong_at >= before, "above every watermark, so the phone pulls them");
        assert!(failed_at > now_before && wrong_at > now_before, "strictly above a serverTime of now");
        assert_ne!(failed_at, wrong_at, "one value per row: no tie for the pull to page through");
        assert_eq!(failed_modified, 10, "not re-dated");
        assert_eq!(row("retrying"), (None, 0, 12), "an older pending job still means the desktop is trying");
        assert_eq!(row("latest").0.as_deref(), Some("newest failure"), "the most recently failed job, not the newest row");
        assert_eq!(
            row("trashed"),
            (Some("Couldn't transcribe this memo in Hindi.".to_string()), 0, 14),
            "kept for the restore, clock unmoved"
        );
        assert_eq!(row("phone"), (None, 0, 15), "only a memo the phone left to the desktop");
        assert_eq!(row("note"), (None, 0, 16));
        let uv: i64 = v.conn.query_row("PRAGMA user_version", [], |r| r.get(0)).unwrap();
        assert_eq!(uv, 35);

        // One rule: the live refresh agrees with the backfill on every row.
        for id in ["failed", "wrong", "retrying", "latest", "trashed", "phone"] {
            assert!(!crate::jobs::refresh_desktop_transcribe_error(&v.conn, id).unwrap(), "{id}: refresh disagrees");
        }
        let normalize = |s: &str| s.split_whitespace().collect::<Vec<_>>().join(" ");
        assert!(
            normalize(MIGRATION_0035).contains(&normalize(&crate::jobs::DESKTOP_TRANSCRIBE_ERROR_RULE.replace("{o}", "o"))),
            "migration 0035 must spell the rule exactly as jobs::DESKTOP_TRANSCRIBE_ERROR_RULE"
        );

        // Review S3: restoring the memo publishes its reason.
        // A phone's cursor is a `serverTime` (the wall clock at its last pull).
        let restore_from = crate::commands::objects::now_ms() - 1;
        crate::trash::restore_object_core(&v.conn, "trashed").unwrap();
        let pulled = crate::commands::objects::list_since_core(&v.conn, restore_from, "", 50).unwrap();
        let restored = pulled.iter().find(|o| o.id == "trashed").expect("the restore rides the next pull");
        assert_eq!(restored.desktop_transcribe_error.as_deref(), Some("Couldn't transcribe this memo in Hindi."));
    }

    /// v0.37.2 (review S4): the live lookup and the backfill read a memo's transcribe jobs through
    /// indexes (`idx_sync_jobs_transcribe` for the latest failure), with no scan or sort.
    #[test]
    fn v0_37_2_the_transcribe_error_rule_uses_its_index() {
        let v = TestVault::new();
        let sql = format!(
            "EXPLAIN QUERY PLAN SELECT {} FROM objects o WHERE o.id = 'x'",
            crate::jobs::DESKTOP_TRANSCRIBE_ERROR_RULE.replace("{o}", "o")
        );
        let plan: Vec<String> = v
            .conn
            .prepare(&sql)
            .unwrap()
            .query_map([], |r| r.get::<_, String>(3))
            .unwrap()
            .collect::<rusqlite::Result<_>>()
            .unwrap();
        // The latest failed job: the new index. The pending check: the pending-only dedup index.
        assert!(plan.iter().any(|l| l.starts_with("SEARCH f USING INDEX idx_sync_jobs_transcribe")), "{plan:?}");
        assert!(plan.iter().any(|l| l.starts_with("SEARCH p USING")), "{plan:?}");
        assert!(!plan.iter().any(|l| l.contains("SCAN") || l.contains("TEMP B-TREE")), "no scan, no sort: {plan:?}");
    }

    #[test]
    fn v0_37_1_migration_0034_upgrades_speech_vaults_without_losing_memos() {
        for version in 26..=33 {
            let mut v = TestVault::at_version(25);
            // Speech test builds used 26 for the language column and shared migrations 27 to 33.
            v.conn.execute_batch(MIGRATION_0034).unwrap();
            v.conn.pragma_update(None, "user_version", 26).unwrap();
            v.migrate_to(version);
            v.conn.execute_batch(
                r#"INSERT INTO objects (id, type, source, created_at, modified_at, speech_languages)
                   VALUES ('memo', 'voice_memo', 'test', 1, 1, '["hi"]');
                   INSERT INTO objects (id, type, source, created_at, modified_at, ai_title, content)
                   VALUES ('drawing', 'canvas_drawing', 'test', 1, 1, 'json title', '[]');"#,
            ).unwrap();

            if version == 33 {
                v.conn.execute_batch(
                    "CREATE TEMP TRIGGER fail_pass BEFORE UPDATE OF ai_title ON objects
                     BEGIN SELECT RAISE(ABORT, 'interrupted'); END;",
                ).unwrap();
                assert!(run_migrations_to(&mut v.conn, LATEST_VERSION).is_err());
                assert!(v.conn.prepare("SELECT rendered_from FROM attachments").is_err());
                let uv: i64 = v.conn.query_row("PRAGMA user_version", [], |r| r.get(0)).unwrap();
                assert_eq!(uv, 33);
                v.conn.execute_batch("DROP TRIGGER temp.fail_pass").unwrap();
            }
            v.migrate_to(LATEST_VERSION);
            let langs: String = v.conn.query_row("SELECT speech_languages FROM objects WHERE id = 'memo'", [], |r| r.get(0)).unwrap();
            assert_eq!(langs, r#"["hi"]"#);
            let title: Option<String> = v.conn.query_row("SELECT ai_title FROM objects WHERE id = 'drawing'", [], |r| r.get(0)).unwrap();
            assert_eq!(title, None);
            v.conn.prepare("SELECT rendered_from, drawing_file_id FROM attachments").unwrap();
            v.conn.prepare("SELECT attempt_rev FROM sync_jobs").unwrap();
            v.conn.prepare("SELECT edit_words FROM unapplied_edit_receipts").unwrap();
        }
    }

    /// v0.37 (ADR-0058, 2026-12-08): 0027 adds the two partial-transcript columns, NULL on
    /// every existing row, and changes nothing else.
    #[test]
    fn v0_37_migration_0027_adds_the_partial_transcript_columns_and_backfills_nothing() {
        let mut v = TestVault::at_version(26);
        v.conn
            .execute(
                "INSERT INTO objects (id, type, source, created_at, modified_at, content, transcript_by)                  VALUES ('m1', 'voice_memo', 'test', 1, 5, 'words', 'mobile_draft')",
                [],
            )
            .unwrap();
        assert!(
            v.conn.prepare("SELECT transcript_flagged_at FROM objects").is_err(),
            "the column must not exist before 0027, or this test proves nothing"
        );
        v.migrate_to(27);
        let (flagged, phone_at, modified, by): (Option<i64>, Option<i64>, i64, Option<String>) = v
            .conn
            .query_row(
                "SELECT transcript_flagged_at, phone_transcript_at, modified_at, transcript_by FROM objects WHERE id = 'm1'",
                [],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
            )
            .unwrap();
        assert_eq!((flagged, phone_at), (None, None));
        assert_eq!((modified, by.as_deref()), (5, Some("mobile_draft")));
        let uv: i64 = v.conn.query_row("PRAGMA user_version", [], |r| r.get(0)).unwrap();
        assert_eq!(uv, 27);
    }

    /// v0.37.1 (ADR-0060, 2026-12-10): 0028 adds `objects.transcript_original` (NULL on every
    /// existing row: memos from before stay as they are) and the empty `vault_meta` table.
    #[test]
    fn v0_37_1_migration_0028_adds_the_original_column_and_vault_meta() {
        let mut v = TestVault::at_version(27);
        v.conn
            .execute(
                "INSERT INTO objects (id, type, source, created_at, modified_at, content) \
                 VALUES ('m1', 'voice_memo', 'test', 1, 5, 'मुझे नहीं पता')",
                [],
            )
            .unwrap();
        assert!(
            v.conn.prepare("SELECT transcript_original FROM objects").is_err(),
            "the column must not exist before 0028, or this test proves nothing"
        );
        v.migrate_to(28);
        let (original, content): (Option<String>, Option<String>) = v
            .conn
            .query_row("SELECT transcript_original, content FROM objects WHERE id = 'm1'", [], |r| {
                Ok((r.get(0)?, r.get(1)?))
            })
            .unwrap();
        assert_eq!(original, None, "no backfill");
        assert_eq!(content.as_deref(), Some("मुझे नहीं पता"));
        let meta: i64 = v.conn.query_row("SELECT COUNT(*) FROM vault_meta", [], |r| r.get(0)).unwrap();
        assert_eq!(meta, 0);
        assert_eq!(crate::ai::romanize::current_script(&v.conn), crate::ai::romanize::HindiScript::Latin);
        let uv: i64 = v.conn.query_row("PRAGMA user_version", [], |r| r.get(0)).unwrap();
        assert_eq!(uv, 28);
    }

    /// v0.37.1 round 3: 0029 adds the empty `romanize_overrides` table.
    #[test]
    fn v0_37_1_migration_0029_adds_personal_romanizations() {
        let mut v = TestVault::at_version(28);
        assert!(v.conn.prepare("SELECT word FROM romanize_overrides").is_err(), "absent before 0029");
        v.migrate_to(29);
        let n: i64 = v.conn.query_row("SELECT COUNT(*) FROM romanize_overrides", [], |r| r.get(0)).unwrap();
        assert_eq!(n, 0);
        let uv: i64 = v.conn.query_row("PRAGMA user_version", [], |r| r.get(0)).unwrap();
        assert_eq!(uv, 29);
    }

    /// v0.37.1 round 4: 0030 adds the user's kept edit and the memo's view, NULL on every row.
    #[test]
    fn v0_37_1_migration_0030_keeps_the_users_edit_beside_the_original() {
        let mut v = TestVault::at_version(29);
        v.conn
            .execute(
                "INSERT INTO objects (id, type, source, created_at, modified_at, content, transcript_by) \
                 VALUES ('m1', 'voice_memo', 'test', 1, 5, 'mujhe', 'user')",
                [],
            )
            .unwrap();
        assert!(v.conn.prepare("SELECT transcript_user_edit FROM objects").is_err(), "absent before 0030");
        v.migrate_to(30);
        let row: (Option<String>, Option<String>, i64) = v
            .conn
            .query_row("SELECT transcript_user_edit, transcript_view, modified_at FROM objects WHERE id = 'm1'", [], |r| {
                Ok((r.get(0)?, r.get(1)?, r.get(2)?))
            })
            .unwrap();
        assert_eq!(row, (None, None, 5));
        let uv: i64 = v.conn.query_row("PRAGMA user_version", [], |r| r.get(0)).unwrap();
        assert_eq!(uv, 30);
    }

    /// v0.37.1 round 6: 0031 marks every existing learned spelling as not deleted.
    #[test]
    fn v0_37_1_migration_0031_keeps_learned_spellings_and_adds_tombstones() {
        let mut v = TestVault::at_version(30);
        v.conn
            .execute("INSERT INTO romanize_overrides (word, latin, updated_at) VALUES ('कूपन', 'coupon', 7)", [])
            .unwrap();
        assert!(v.conn.prepare("SELECT deleted FROM romanize_overrides").is_err(), "absent before 0031");
        v.migrate_to(31);
        let row: (String, i64, i64) = v
            .conn
            .query_row("SELECT latin, updated_at, deleted FROM romanize_overrides", [], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
            .unwrap();
        assert_eq!(row, ("coupon".to_string(), 7, 0));
        let uv: i64 = v.conn.query_row("PRAGMA user_version", [], |r| r.get(0)).unwrap();
        assert_eq!(uv, 31);
    }

    /// v0.37.1 round 8: 0032 adds the stale mark, 0 on every existing row.
    #[test]
    fn v0_37_1_migration_0032_adds_the_stale_mark_not_stale() {
        let mut v = TestVault::at_version(31);
        v.conn
            .execute(
                "INSERT INTO objects (id, type, source, created_at, modified_at, content, transcript_original) \
                 VALUES ('m1', 'voice_memo', 'test', 1, 5, 'x', '{\"text\":\"कल\",\"segments\":null}')",
                [],
            )
            .unwrap();
        assert!(v.conn.prepare("SELECT transcript_original_stale FROM objects").is_err(), "absent before 0032");
        v.migrate_to(32);
        let stale: i64 = v.conn.query_row("SELECT transcript_original_stale FROM objects WHERE id = 'm1'", [], |r| r.get(0)).unwrap();
        assert_eq!(stale, 0);
        let uv: i64 = v.conn.query_row("PRAGMA user_version", [], |r| r.get(0)).unwrap();
        assert_eq!(uv, 32);
    }

    /// v0.37.1 round 11: 0033 adds the kept-edit receipts, empty, keyed by memo and words, and
    /// touches no existing row.
    #[test]
    fn v0_37_1_migration_0033_adds_empty_unapplied_edit_receipts() {
        let mut v = TestVault::at_version(32);
        v.conn
            .execute("INSERT INTO objects (id, type, source, created_at, modified_at, content) VALUES ('m1', 'voice_memo', 'test', 1, 5, 'x')", [])
            .unwrap();
        assert!(v.conn.prepare("SELECT 1 FROM unapplied_edit_receipts").is_err(), "absent before 0033");
        v.migrate_to(33);
        let n: i64 = v.conn.query_row("SELECT COUNT(*) FROM unapplied_edit_receipts", [], |r| r.get(0)).unwrap();
        assert_eq!(n, 0);
        let insert = |words: &str| {
            v.conn.execute(
                "INSERT INTO unapplied_edit_receipts (memo_id, edit_words, note_id, created_at) VALUES ('m1', ?1, 'n1', 1)",
                [words],
            )
        };
        insert("a").unwrap();
        assert!(insert("a").is_err(), "one receipt per memo and words");
        insert("b").unwrap();
        let objects: i64 = v.conn.query_row("SELECT COUNT(*) FROM objects", [], |r| r.get(0)).unwrap();
        assert_eq!(objects, 1);
        let uv: i64 = v.conn.query_row("PRAGMA user_version", [], |r| r.get(0)).unwrap();
        assert_eq!(uv, 33);
        assert_eq!(LATEST_VERSION, 42);
    }

    /// v0.49: 0042 asks about no box that is there already, and changes no row.
    #[test]
    fn v0_49_migration_0042_marks_no_old_box_as_unchecked() {
        let mut v = TestVault::at_version(41);
        v.conn
            .execute_batch(
                "INSERT INTO collections (id, name, created_by, created_at) VALUES ('old', 'Old', 'sync', 1), ('mine', 'Mine', 'user', 1); \
                 INSERT INTO objects (id, type, source, created_at, modified_at, synced_at, primary_collection_id) VALUES ('n', 'note', 'test', 1, 5, 6, 'old'); \
                 DELETE FROM organiser_events",
            )
            .unwrap();
        v.migrate_to(42);
        for table in ["unchecked_boxes", "kept_out", "refused_groups", "organiser_events"] {
            let n: i64 = v.conn.query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |r| r.get(0)).unwrap();
            assert_eq!(n, 0, "{table}");
        }
        let kept: (i64, i64) = v.conn.query_row("SELECT modified_at, synced_at FROM objects WHERE id = 'n'", [], |r| Ok((r.get(0)?, r.get(1)?))).unwrap();
        assert_eq!(kept, (5, 6));
        // What is said about a box or a note goes with it.
        v.conn
            .execute_batch(
                "INSERT INTO unchecked_boxes VALUES ('old'); INSERT INTO kept_out VALUES ('n', 'old', 'h'); INSERT INTO refused_groups VALUES ('g', 'n'); \
                 DELETE FROM collections WHERE id = 'old'",
            )
            .unwrap_err();
        v.conn.execute_batch("UPDATE objects SET primary_collection_id = NULL; DELETE FROM collections WHERE id = 'old'; DELETE FROM objects").unwrap();
        for table in ["unchecked_boxes", "kept_out", "refused_groups"] {
            let n: i64 = v.conn.query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |r| r.get(0)).unwrap();
            assert_eq!(n, 0, "{table}");
        }
    }

    /// `token_hash` is what the auth middleware looks a request up by, so two
    /// devices sharing one is two devices that are the same device. The UNIQUE
    /// constraint is load-bearing, not decorative.
    #[test]
    fn v0_21_device_token_hash_is_unique() {
        let dir = std::env::temp_dir().join(format!("tesseract_test_{}", uuid::Uuid::now_v7()));
        std::fs::create_dir_all(&dir).unwrap();
        let conn = open(&dir.join("test.db")).unwrap();

        let insert = |id: &str, hash: &str| {
            conn.execute(
                "INSERT INTO devices (id, name, platform, token_hash, token_prefix, created_at) \
                 VALUES (?1, 'Phone', 'android', ?2, 'abc123', 0)",
                rusqlite::params![id, hash],
            )
        };
        insert("d1", "hash-a").unwrap();
        assert!(insert("d2", "hash-a").is_err(), "a token hash must identify one device");
        insert("d3", "hash-b").unwrap();

        drop(conn);
        std::fs::remove_dir_all(&dir).ok();
    }
}
