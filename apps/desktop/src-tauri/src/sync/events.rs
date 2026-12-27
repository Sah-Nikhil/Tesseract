//! Sorting when something happens (v0.47, ADR-0066). The triggers of migration 0040 write every
//! event that can change where notes belong: a note is ready, the user filed, pinned or tagged
//! one, a box formed, went or was renamed. When things have been quiet for a moment the organiser
//! sorts again, which is the same work the Sync button does (`organise`), without the Tags.
//!
//! **Every event starts the same whole sort.** Looking only at the notes an event names was
//! tried: it found no better places and moved more notes about. The sort is arithmetic over
//! readings already made, so it takes well under a second; the generative model is only loaded
//! when a box is new or has grown.
//!
//! A box that forms during a sort is an event too, so its keywords are tried on every other note
//! in the next one. That ends by itself: a sort that changes nothing makes no event.

use crate::commands::objects::now_ms;
use crate::jobs::FlagGuard;
use crate::tray::{TraySyncResult, SYNC_FINISHED_EVENT};
use crate::vault::AppState;
use rusqlite::{Connection, OptionalExtension};
use tauri::{AppHandle, Emitter, Manager};

/// Wait until nothing has happened for this long: the user may be filing a handful of notes.
const QUIET_MS: i64 = 60_000;
/// But not longer than this after the first of them.
const LATEST_MS: i64 = 10 * 60_000;

/// The last event so far.
pub(super) fn newest(conn: &Connection) -> i64 {
    conn.query_row("SELECT COALESCE(MAX(seq), 0) FROM organiser_events", [], |r| r.get(0)).unwrap_or(0)
}

/// Everything up to `seen` has been sorted for.
pub(super) fn done(conn: &Connection, seen: i64) -> rusqlite::Result<()> {
    conn.execute("DELETE FROM organiser_events WHERE seq <= ?1", [seen]).map(|_| ())
}

fn due(conn: &Connection, now: i64) -> rusqlite::Result<bool> {
    let times: Option<(i64, i64)> = conn
        .query_row("SELECT MIN(at), MAX(at) FROM organiser_events HAVING COUNT(*) > 0", [], |r| Ok((r.get(0)?, r.get(1)?)))
        .optional()?;
    Ok(times.is_some_and(|(first, last)| now - last >= QUIET_MS || now - first >= LATEST_MS))
}

/// A turn of the background loop. Off unless the user switched it on (`organiseByItself`):
/// ADR-0003 has Sync wait for its button, and this is the exception the user can choose.
pub(crate) async fn follow(app: &AppHandle) {
    if !crate::vault::read_config(app).is_some_and(|c| c.organise_by_itself) {
        return;
    }
    let state = app.state::<AppState>();
    {
        let guard = state.db.lock().unwrap();
        let Some(conn) = guard.as_ref() else { return };
        // Imported notes wait for the user's word before they are sorted, here as in Sync.
        if !due(conn, now_ms()).unwrap_or(false) || super::check_unreviewed_imports(conn, None).is_err() {
            return;
        }
    }
    let Some(_running) = FlagGuard::claim(&state.sync_running) else { return };
    match super::organise(app, false).await {
        Ok((pass, ..)) if pass.moved > 0 || pass.new_clusters > 0 => {
            let _ = app.emit(SYNC_FINISHED_EVENT, TraySyncResult { message: said(&pass), notified: false });
        }
        Ok(_) => {}
        Err(e) => eprintln!("[organiser] {e}"),
    }
}

/// What the user is told. Nothing is said when nothing moved.
fn said(pass: &super::PassOutcome) -> String {
    let some = |n: usize, one: &str, more: &str| if n == 1 { format!("1 {one}") } else { format!("{n} {more}") };
    let moved = format!("Sorted {}", some(pass.moved, "note", "notes"));
    match pass.new_clusters {
        0 => moved,
        n => format!("{moved}, {}", some(n, "new box", "new boxes")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::{make_object, TestVault};

    fn kinds(conn: &Connection) -> Vec<String> {
        let mut s = conn.prepare("SELECT kind FROM organiser_events ORDER BY seq").unwrap();
        let rows = s.query_map([], |r| r.get(0)).unwrap();
        rows.collect::<rusqlite::Result<_>>().unwrap()
    }

    #[test]
    fn v0_47_what_the_user_does_is_an_event_and_what_sync_does_is_not() {
        let v = TestVault::new();
        let id = make_object(&v.conn, "note", "n");
        done(&v.conn, newest(&v.conn)).unwrap();
        let run = |sql: &str| v.conn.execute_batch(&sql.replace("$", &format!("'{id}'"))).unwrap();

        run("INSERT INTO collections (id, name, created_by, created_at) VALUES ('c', 'C', 'sync', 0)");
        assert_eq!(kinds(&v.conn), ["box_formed"]);
        done(&v.conn, newest(&v.conn)).unwrap();

        run("UPDATE objects SET primary_collection_id = 'c', synced_at = 5 WHERE id = $");
        run("UPDATE collections SET name = 'Named by the model' WHERE id = 'c'");
        run("INSERT INTO tags (id, name) VALUES ('t', 'trip'), ('u', 'mine')");
        run("INSERT INTO object_tags (object_id, tag_id, source) VALUES ($, 't', 'ai')");
        assert!(kinds(&v.conn).is_empty(), "{:?}", kinds(&v.conn));

        run("INSERT INTO object_tags (object_id, tag_id, source) VALUES ($, 'u', 'user')");
        run("UPDATE objects SET filed_by_user = 1 WHERE id = $");
        run("UPDATE objects SET primary_collection_id = NULL WHERE id = $");
        run("UPDATE objects SET deleted_at = 9 WHERE id = $");
        assert_eq!(kinds(&v.conn), ["tags", "note_filed", "note_gone"], "the same thing twice is one event, at its last place");
        run("DELETE FROM organiser_events; DELETE FROM collections WHERE id = 'c'");
        assert_eq!(kinds(&v.conn), ["box_gone"]);
    }

    #[test]
    fn v0_47_events_wait_for_a_quiet_moment_but_not_for_ever() {
        let v = TestVault::new();
        v.conn.execute_batch("DELETE FROM organiser_events").unwrap();
        assert!(!due(&v.conn, i64::MAX).unwrap(), "nothing happened");
        let at = |kind: &str, at: i64| v.conn.execute("INSERT INTO organiser_events (kind, what, at) VALUES (?1, 'x', ?2)", rusqlite::params![kind, at]).unwrap();
        at("tags", 1_000);
        assert!(!due(&v.conn, 1_000 + QUIET_MS - 1).unwrap());
        assert!(due(&v.conn, 1_000 + QUIET_MS).unwrap());
        at("note_filed", LATEST_MS);
        assert!(!due(&v.conn, LATEST_MS + 1).unwrap());
        assert!(due(&v.conn, LATEST_MS + 1_000).unwrap(), "the first has waited long enough");
        // An event that comes during a sort is kept for the next.
        let seen = newest(&v.conn);
        at("box_formed", LATEST_MS);
        done(&v.conn, seen).unwrap();
        assert_eq!(kinds(&v.conn), ["box_formed"]);
    }
}
