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

const MIGRATION_0001: &str = include_str!("migrations/0001_init.sql");
const MIGRATION_0002: &str = include_str!("migrations/0002_search.sql");
const MIGRATION_0003: &str = include_str!("migrations/0003_markdown.sql");
const MIGRATION_0004: &str = include_str!("migrations/0004_tag_provenance.sql");
const MIGRATION_0005: &str = include_str!("migrations/0005_voice_memo_title.sql");
const MIGRATION_0006: &str = include_str!("migrations/0006_duration.sql");

/// Ordered migrations. `PRAGMA user_version` tracks the applied version (ADR/D3).
const MIGRATIONS: &[(i64, &str)] = &[
    (1, MIGRATION_0001),
    (2, MIGRATION_0002),
    (3, MIGRATION_0003),
    (4, MIGRATION_0004),
    (5, MIGRATION_0005),
    (6, MIGRATION_0006),
];

/// Open (or create) the Vault DB, set pragmas, register vec0, run migrations, and
/// sanity-check that sqlite-vec actually loaded (fail loudly now, not in v0.4).
pub fn open(db_path: &Path) -> Result<Connection> {
    register_sqlite_vec();
    let mut conn = Connection::open(db_path)?;
    conn.pragma_update(None, "journal_mode", "WAL")?;
    conn.pragma_update(None, "foreign_keys", "ON")?;
    run_migrations(&mut conn)?;
    let _vec_version: String = conn.query_row("SELECT vec_version()", [], |r| r.get(0))?;
    Ok(conn)
}

fn run_migrations(conn: &mut Connection) -> Result<()> {
    let mut version: i64 = conn.query_row("PRAGMA user_version", [], |r| r.get(0))?;
    for (n, sql) in MIGRATIONS {
        if version < *n {
            let tx = conn.transaction()?;
            tx.execute_batch(sql)?;
            tx.pragma_update(None, "user_version", *n)?;
            tx.commit()?;
            version = *n;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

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
        assert_eq!(uv, 6);

        // core table and a vec0 virtual table are both usable
        conn.query_row("SELECT count(*) FROM objects", [], |r| r.get::<_, i64>(0)).unwrap();
        conn.query_row("SELECT count(*) FROM object_embeddings_text", [], |r| r.get::<_, i64>(0)).unwrap();

        // v0.9: FTS5 index + search history are usable
        conn.query_row("SELECT count(*) FROM fts_objects", [], |r| r.get::<_, i64>(0)).unwrap();
        conn.query_row("SELECT count(*) FROM search_history", [], |r| r.get::<_, i64>(0)).unwrap();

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

        std::fs::remove_dir_all(&dir).ok();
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

        std::fs::remove_dir_all(&dir).ok();
    }
}
