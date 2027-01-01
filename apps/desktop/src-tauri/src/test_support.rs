//! Shared scaffolding for inline `#[cfg(test)]` modules (test-only, never built into
//! the app). Every phase test gets a real migrated SQLite DB (WAL, sqlite-vec, FTS5)
//! via `TestVault` — no Tauri runtime, no AI models. Embeddings are seeded directly
//! into the vec0 tables (`seed_embedding`/`embedding_vec`) so v0.4/v0.7 tests never
//! touch `ensure_embedder`/`drain_*`/anything taking `AppHandle`.

use crate::commands::objects::insert_object;
use crate::models::NewObject;
use rusqlite::Connection;
use std::path::{Path, PathBuf};

/// Tauri's mock app links a dialog function that only version 6 of Windows' common controls has,
/// and Windows loads version 5 into a program whose manifest doesn't ask for 6. `tauri-build`
/// gives the app that manifest; the test program gets it through this linker directive. Without
/// it no test starts at all (`STATUS_ENTRYPOINT_NOT_FOUND`).
#[cfg(all(windows, target_env = "msvc"))]
#[used]
#[link_section = ".drectve"]
static COMMON_CONTROLS_6: [u8; COMMON_CONTROLS_6_DIRECTIVE.len()] = *COMMON_CONTROLS_6_DIRECTIVE;
#[cfg(all(windows, target_env = "msvc"))]
const COMMON_CONTROLS_6_DIRECTIVE: &[u8; 168] = b" /MANIFESTDEPENDENCY:\"type='win32' name='Microsoft.Windows.Common-Controls' version='6.0.0.0' processorArchitecture='*' publicKeyToken='6595b64144ccf1df' language='*'\" ";

/// EmbeddingGemma dimension (`sync::config::EMBED_DIM`) — the vec0 tables are
/// declared `FLOAT[768]`, so any vector written through `write_embedding` must match.
pub(crate) const EMBED_DIM: usize = 768;

pub(crate) struct TestVault {
    dir: PathBuf,
    pub conn: Connection,
}

impl TestVault {
    /// A Vault at the newest schema version.
    ///
    /// The migrations run once per test run, and every test gets a copy of the file they made:
    /// replaying all of them for each test took most of the suite's time (60 s, now 10 s). A test
    /// of the migrations themselves starts from `at_version`, which never uses the copy.
    pub fn new() -> Self {
        static MIGRATED: std::sync::OnceLock<Vec<u8>> = std::sync::OnceLock::new();
        let dir = std::env::temp_dir().join(format!("tesseract_test_{}", uuid::Uuid::now_v7()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::create_dir_all(dir.join("attachments")).unwrap();
        let db = dir.join("test.db");
        let migrated = MIGRATED.get_or_init(|| {
            let conn = crate::db::open(&db).unwrap();
            conn.query_row("PRAGMA wal_checkpoint(TRUNCATE)", [], |_| Ok(())).unwrap();
            conn.close().unwrap();
            std::fs::read(&db).unwrap()
        });
        std::fs::write(&db, migrated).unwrap();
        let conn = crate::db::open(&db).unwrap();
        // No test survives a power cut, so none needs to wait for the disk.
        conn.pragma_update(None, "synchronous", "OFF").unwrap();
        Self { dir, conn }
    }

    /// v0.17: a Vault stopped at schema version `upto` instead of head.
    ///
    /// Needed because a table-*rebuild* migration can only be verified against
    /// real pre-migration state — seed rows at `n-1`, step to `n`, assert what
    /// survived. `db::open` always migrates to head, so there was previously no
    /// way to construct that state at all. Step forward with `migrate_to`.
    pub fn at_version(upto: i64) -> Self {
        let dir = std::env::temp_dir().join(format!("tesseract_test_{}", uuid::Uuid::now_v7()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::create_dir_all(dir.join("attachments")).unwrap();
        crate::db::register_sqlite_vec_for_test();
        let mut conn = Connection::open(dir.join("test.db")).unwrap();
        conn.pragma_update(None, "journal_mode", "WAL").unwrap();
        conn.pragma_update(None, "foreign_keys", "ON").unwrap();
        crate::db::run_migrations_to(&mut conn, upto).unwrap();
        Self { dir, conn }
    }

    /// Apply migrations up to `upto` against an already-open TestVault.
    pub fn migrate_to(&mut self, upto: i64) {
        crate::db::run_migrations_to(&mut self.conn, upto).unwrap();
    }

    pub fn vault_path(&self) -> &Path {
        &self.dir
    }
}

impl Drop for TestVault {
    fn drop(&mut self) {
        // Windows won't delete an open file and `.ok()` hides the failure,
        // so the DB must close before its directory is removed.
        drop(std::mem::replace(&mut self.conn, Connection::open_in_memory().unwrap()));
        std::fs::remove_dir_all(&self.dir).ok();
    }
}

/// Insert an Object of any type with a title, no content. Returns the new id.
pub(crate) fn make_object(conn: &Connection, r#type: &str, title: &str) -> String {
    insert_object(
        conn,
        &NewObject {
            r#type: r#type.to_string(),
            title: Some(title.to_string()),
            content: None,
            source: "test".to_string(),
            canvas_id: None,
            canvas_x: None,
            canvas_y: None,
            content_format: None,
        },
    )
    .unwrap()
}

/// Insert a `note` Object with a Tiptap-JSON-or-plain-text `content` body.
pub(crate) fn make_note(conn: &Connection, title: &str, content: &str) -> String {
    insert_object(
        conn,
        &NewObject {
            r#type: "note".to_string(),
            title: Some(title.to_string()),
            content: Some(content.to_string()),
            source: "test".to_string(),
            canvas_id: None,
            canvas_x: None,
            canvas_y: None,
            content_format: None,
        },
    )
    .unwrap()
}

/// v0.13: insert a `note` Object with an explicit `content_format` ('tiptap' |
/// 'markdown') and `source` (import tests need `source: "import"`).
pub(crate) fn make_note_with_format(
    conn: &Connection,
    title: &str,
    content: &str,
    content_format: &str,
    source: &str,
) -> String {
    insert_object(
        conn,
        &NewObject {
            r#type: "note".to_string(),
            title: Some(title.to_string()),
            content: Some(content.to_string()),
            source: source.to_string(),
            canvas_id: None,
            canvas_x: None,
            canvas_y: None,
            content_format: Some(content_format.to_string()),
        },
    )
    .unwrap()
}

/// Write a text embedding directly into `object_embeddings_text`, bypassing the
/// embedder subprocess entirely — how sync/insights tests run with no models
/// installed. `vec` must be `EMBED_DIM` long.
pub(crate) fn seed_embedding(conn: &Connection, object_id: &str, vec: &[f32]) {
    crate::jobs::write_embedding(conn, object_id, vec).unwrap();
}

/// Build an `EMBED_DIM`-long vector with the given `(index, value)` entries set,
/// zero elsewhere — lets a test control cosine similarity between two vectors
/// precisely without hand-writing 768 floats.
pub(crate) fn embedding_vec(entries: &[(usize, f32)]) -> Vec<f32> {
    let mut v = vec![0.0f32; EMBED_DIM];
    for &(i, val) in entries {
        v[i] = val;
    }
    v
}

/// v0.39: a synthetic drawing shaped like Excalidraw 0.18's element array (made for the
/// tests, no real drawing's content): a named frame, a rectangle with a bound label, a free
/// label, an erased label, a 260-point freedraw stroke with long decimals, an arrow with a
/// bound label, a photo (`image` with a `fileId`), an ellipse and an erased stroke. 18,165
/// characters, like the real "Clevani Hero Flow" (17,578) that overflowed the embedder on
/// 2026-12-06.
pub(crate) const DRAWING_SCENE: &str = include_str!("../fixtures/drawings/v0_39_scene.json");

/// v0.39: a PNG as far as `save_drawing_picture` checks: the signature, then anything.
pub(crate) const FAKE_PNG: &[u8] = b"\x89PNG\r\n\x1a\nnot really pixels";

/// v0.39: insert a `canvas_drawing` Object whose `content` is an Excalidraw element array.
pub(crate) fn make_drawing(conn: &Connection, title: &str, content: &str) -> String {
    insert_object(
        conn,
        &NewObject {
            r#type: "canvas_drawing".to_string(),
            title: Some(title.to_string()),
            content: Some(content.to_string()),
            source: "test".to_string(),
            canvas_id: None,
            canvas_x: None,
            canvas_y: None,
            content_format: None,
        },
    )
    .unwrap()
}
