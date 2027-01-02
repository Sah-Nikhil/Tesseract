//! An old Vault, with something in every table, opened by this version. Each migration has its own
//! tests in `mod.rs`; this one is for the row a rebuild forgets to copy.

use super::*;
use crate::test_support::{embedding_vec, TestVault};
use rusqlite::types::Value;
use std::collections::BTreeMap;

/// The oldest schema whose Vaults are worth opening: before 0007 rebuilt `objects`, `canvases` and
/// `sync_jobs`, and 0014 rebuilt `insights`.
const OLD: i64 = 6;

/// Every stored value: table → (its columns at `OLD`, its rows).
type Contents = BTreeMap<String, (String, Vec<Vec<Value>>)>;

/// The tables of the open Vault, from the schema itself, without SQLite's own and the ones the
/// search and vector indexes keep behind them.
fn tables_and_columns(conn: &Connection) -> Vec<(String, String)> {
    conn.prepare(
        "SELECT t.name, (SELECT group_concat(quote(c.name), ', ') FROM pragma_table_info(t.name) c) \
         FROM pragma_table_list t WHERE t.schema = 'main' AND t.type IN ('table', 'virtual') \
         AND t.name NOT LIKE 'sqlite_%'",
    )
    .unwrap()
    .query_map([], |r| Ok((r.get(0)?, r.get::<_, String>(1)?.replace('\'', "\""))))
    .unwrap()
    .collect::<Result<_>>()
    .unwrap()
}

fn contents(conn: &Connection, tables: &[(String, String)]) -> Contents {
    tables
        .iter()
        .map(|(table, columns)| {
            let mut read = conn.prepare(&format!("SELECT {columns} FROM {table}")).unwrap();
            let width = read.column_count();
            let mut rows: Vec<Vec<Value>> = read
                .query_map([], |r| (0..width).map(|i| r.get(i)).collect())
                .unwrap()
                .collect::<Result<_>>()
                .unwrap();
            rows.sort_by_key(|row| format!("{row:?}"));
            (table.clone(), (columns.clone(), rows))
        })
        .collect()
}

fn found(conn: &Connection, word: &str) -> Vec<String> {
    conn.prepare(
        "SELECT o.id FROM fts_objects f JOIN objects o ON o.rowid = f.rowid WHERE fts_objects MATCH ?1 ORDER BY o.id",
    )
    .unwrap()
    .query_map([word], |r| r.get(0))
    .unwrap()
    .collect::<Result<_>>()
    .unwrap()
}

#[test]
fn an_old_vault_keeps_every_row_through_the_upgrade() {
    let mut v = TestVault::at_version(OLD);
    // `open` lays every box out again. This one already is, so it and its card stay as they are.
    use crate::sync::config::{BOX_PAD, HEADER, MIN_BOX_H, MIN_BOX_W};
    let (card_x, card_y) = (10.0 + BOX_PAD, 20.0 + HEADER + BOX_PAD);
    v.conn
        .execute_batch(&format!(
            "INSERT INTO canvases (id, kind, name, scene_json, created_at) VALUES ('inbox', 'inbox', 'Inbox', '[1]', 1);
             INSERT INTO collections VALUES ('garden', 'Garden', 'user', 2, 10, 20, {MIN_BOX_W}, {MIN_BOX_H});
             INSERT INTO tags VALUES ('t-garden', 'garden'), ('t-loose', 'loose');
             INSERT INTO objects
               (id, type, title, ai_title, ai_summary, content, source, created_at, modified_at, primary_collection_id,
                pinned, list_pinned, canvas_id, canvas_x, canvas_y, deleted_at, embedded_hash, embedded_hash_image,
                content_text, ai_enriched_by, content_format, duration_ms)
             VALUES
               ('gone', 'note', 'removed', NULL, NULL, NULL, 'inbox', 1, 1, NULL, 0, 0, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'tiptap', NULL),
               ('note', 'note', 'watering', 'irrigation', 'hosepipe', '# body', 'import', 3, 4, 'garden',
                0, 1, 'inbox', {card_x}, {card_y}, NULL, 'hash', 'image-hash', 'sprinkler', 'desktop', 'markdown', NULL),
               ('memo', 'voice_memo', 'errands', NULL, NULL, 'words', 'mobile', 5, 6, NULL,
                0, 0, 'inbox', 2000, 2000, NULL, NULL, NULL, 'postoffice', NULL, 'tiptap', 61000),
               ('trashed', 'task', 'old chore', NULL, NULL, NULL, 'inbox', 7, 8, NULL,
                0, 0, 'inbox', 0, 0, 9, NULL, NULL, 'dustbin', NULL, 'tiptap', NULL);
             DELETE FROM objects WHERE id = 'gone';
             INSERT INTO object_ext_task VALUES ('trashed', 'in_progress', 11);
             INSERT INTO object_ext_contact VALUES ('note', 'a@example.com', '123', '@a');
             INSERT INTO attachments VALUES ('file', 'memo', 'attachments/file.m4a', 'audio/mp4', 'heard', 12);
             INSERT INTO object_tags VALUES ('note', 't-garden', 'user'), ('memo', 't-loose', 'ai');
             INSERT INTO search_canvas_members VALUES ('inbox', 'note', 1, 2);
             INSERT INTO relationships VALUES ('link', 'note', 'memo', 'mentions', 'manual_wikilink', 13);
             INSERT INTO insights VALUES
               ('open', 'duplicate', '{{\"a\":1}}', 'key-1', 'pending', 14),
               ('answered', 'import_placement', '{{\"b\":2}}', 'key-2', 'dismissed', 15);
             INSERT INTO sync_jobs VALUES
               ('job-failed', 'note', 'title_summary', 'failed', 3, 16),
               ('job-waiting', 'memo', 'embed_text', 'pending', 0, 17);
             INSERT INTO object_tombstones VALUES ('purged', 18);
             INSERT INTO search_history VALUES ('query', 'watering', 19);"
        ))
        .unwrap();
    let vector = serde_json::to_string(&embedding_vec(&[(1, 1.0)])).unwrap();
    for (table, key, id) in [
        ("object_embeddings_text", "object_id", "note"),
        ("object_embeddings_image", "object_id", "note"),
        ("tag_embeddings", "tag_id", "t-garden"),
    ] {
        v.conn.execute(&format!("INSERT INTO {table} ({key}, embedding) VALUES (?1, ?2)"), [id, &vector]).unwrap();
    }

    let tables = tables_and_columns(&v.conn);
    let before = contents(&v.conn, &tables);
    for (table, (_, rows)) in &before {
        assert!(!rows.is_empty(), "{table} has no row above, so losing its rows would go unseen");
    }

    // Why a job failed is recorded since 0013, and `sync_jobs` has been rebuilt since.
    v.migrate_to(13);
    v.conn.execute("UPDATE sync_jobs SET last_error = 'no model', last_failed_at = 20 WHERE id = 'job-failed'", []).unwrap();

    // As the app opens it.
    let conn = open(&v.vault_path().join("test.db")).unwrap();

    let after = contents(&conn, &tables);
    for (table, (columns, rows)) in &before {
        assert_eq!(&after[table].1, rows, "{table} ({columns})");
    }
    let broken: i64 = conn.query_row("SELECT count(*) FROM pragma_foreign_key_check", [], |r| r.get(0)).unwrap();
    assert_eq!(broken, 0);
    let reason: (String, i64) = conn
        .query_row("SELECT last_error, last_failed_at FROM sync_jobs WHERE id = 'job-failed'", [], |r| Ok((r.get(0)?, r.get(1)?)))
        .unwrap();
    assert_eq!(reason, ("no model".to_string(), 20));

    // Text search finds the old words in all four places, and follows an edit made after the upgrade.
    for word in ["watering", "irrigation", "hosepipe", "sprinkler"] {
        assert_eq!(found(&conn, word), ["note"], "{word}");
    }
    assert_eq!(found(&conn, "postoffice"), ["memo"]);
    conn.execute("UPDATE objects SET title = 'pruning' WHERE id = 'note'", []).unwrap();
    assert_eq!((found(&conn, "pruning"), found(&conn, "watering")), (vec!["note".to_string()], vec![]));
}
