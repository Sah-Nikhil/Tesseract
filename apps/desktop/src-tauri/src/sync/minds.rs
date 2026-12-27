//! What the generative model makes of each note (v0.47, ADR-0066): read once per note text by
//! `models_host::NoteReader`, kept in `note_minds`, used by `grouping` as one clue among others.
//!
//! The background loop reads new notes when nothing else is going on, so Sync finds them ready.
//! A note without one is sorted by the other clues; nothing waits for this.

use super::readings::hash;
use crate::vault::AppState;
use rusqlite::{params, Connection, OptionalExtension};
use std::sync::atomic::Ordering;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Manager};

/// How long Sync waits for notes the background has not got to.
const SYNC_WAIT: Duration = Duration::from_secs(45);
/// How long one background turn may take before the other jobs get theirs.
const TURN: Duration = Duration::from_mins(1);
/// The background leaves a note alone until it has not changed for this long: loading the model
/// for every pause in the typing would keep the computer busy for nothing.
const AT_REST_MS: i64 = 60_000;

pub(super) fn stored(conn: &Connection, id: &str, text_hash: &str) -> rusqlite::Result<Option<Vec<f32>>> {
    conn.query_row(
        "SELECT scale, state FROM note_minds WHERE object_id = ?1 AND text_hash = ?2",
        [id, text_hash],
        |r| Ok((r.get::<_, f64>(0)?, r.get::<_, Vec<u8>>(1)?)),
    )
    .optional()
    // Empty: the model refused this text.
    .map(|row| row.map(|(scale, state)| unpack(scale, &state)).filter(|state| !state.is_empty()))
}

fn store(conn: &Connection, id: &str, text_hash: &str, state: &[f32]) -> rusqlite::Result<()> {
    let (scale, packed) = pack(state);
    // A note deleted meanwhile must not fail the rest.
    conn.execute(
        "INSERT INTO note_minds (object_id, text_hash, scale, state) \
         SELECT id, ?2, ?3, ?4 FROM objects WHERE id = ?1 \
         ON CONFLICT(object_id) DO UPDATE SET text_hash = excluded.text_hash, scale = excluded.scale, state = excluded.state",
        params![id, text_hash, scale, packed],
    )?;
    Ok(())
}

fn pack(state: &[f32]) -> (f64, Vec<u8>) {
    let most = state.iter().fold(0.0f32, |m, x| m.max(x.abs())).max(f32::MIN_POSITIVE);
    let bytes = state.iter().flat_map(|x| ((x / most * f32::from(i16::MAX)).round() as i16).to_le_bytes()).collect();
    (f64::from(most), bytes)
}

fn unpack(scale: f64, bytes: &[u8]) -> Vec<f32> {
    let step = scale as f32 / f32::from(i16::MAX);
    bytes.as_chunks::<2>().0.iter().map(|b| f32::from(i16::from_le_bytes(*b)) * step).collect()
}

/// The Inbox notes with words the model has not read and that last changed by `until`, newest first.
fn waiting(conn: &Connection, until: i64) -> Result<Vec<(String, String)>, String> {
    let inbox = super::ensure_inbox(conn).map_err(|e| e.to_string())?;
    let rows: Vec<(String, Option<String>)> = conn
        .prepare(
            "SELECT o.id, m.text_hash FROM objects o LEFT JOIN note_minds m ON m.object_id = o.id \
             WHERE o.deleted_at IS NULL AND o.canvas_id = ?1 AND o.modified_at <= ?2 ORDER BY o.created_at DESC, o.id",
        )
        .and_then(|mut s| s.query_map(params![inbox, until], |r| Ok((r.get(0)?, r.get(1)?)))?.collect())
        .map_err(|e| e.to_string())?;
    let mut out = Vec::new();
    for (id, read) in rows {
        let Some(text) = crate::jobs::embed_input_for(conn, &id).map_err(|e| e.to_string())? else { continue };
        let text = text.trim().to_string();
        if !text.is_empty() && read.as_deref() != Some(&hash(&text)) {
            out.push((id, text));
        }
    }
    Ok(out)
}

/// A turn of the background loop.
pub(crate) async fn read_in_background(app: &AppHandle) -> usize {
    read_waiting(app, TURN, crate::commands::objects::now_ms() - AT_REST_MS).await
}

/// What Sync still needs.
pub(super) async fn read_for_sync(app: &AppHandle) -> usize {
    read_waiting(app, SYNC_WAIT, i64::MAX).await
}

/// The model's state after each of `inputs`, then puts the model away. `None` inside: refused.
/// `None` when the model isn't installed or stopped halfway.
pub(super) async fn read_all(app: &AppHandle, inputs: Vec<String>) -> Option<Vec<Option<Vec<f32>>>> {
    let state = app.state::<AppState>();
    let mut slot = state.reader.lock().await;
    if slot.is_none() {
        *slot = crate::ai::make_reader(app);
    }
    let reader = slot.as_ref()?;
    crate::jobs::make_room_for(app, "reading").await;
    let asked = inputs.len();
    let mut out = Vec::with_capacity(asked);
    for input in inputs {
        match reader.read(input).await {
            Ok(state) => out.push(state.ok()),
            Err(e) => {
                eprintln!("[minds] stopped: {e}");
                break;
            }
        }
    }
    if let Some(reader) = slot.take() {
        reader.shutdown().await;
    }
    (out.len() == asked).then_some(out)
}

/// Reads what is waiting, for at most `limit`, then puts the model away. Returns how many notes
/// were read. Does nothing when the generative model isn't installed.
async fn read_waiting(app: &AppHandle, limit: Duration, until: i64) -> usize {
    let state = app.state::<AppState>();
    let in_sync = state.sync_running.load(Ordering::SeqCst);
    let Some(Ok(waiting)) = state.db.lock().unwrap().as_ref().map(|c| waiting(c, until)) else { return 0 };
    if waiting.is_empty() {
        return 0;
    }
    let mut slot = state.reader.lock().await;
    if slot.is_none() {
        *slot = crate::ai::make_reader(app);
    }
    if slot.is_none() {
        return 0;
    }
    // `make_room_for` locks every slot but the one named, so this one may stay locked.
    crate::jobs::make_room_for(app, "reading").await;
    let (begun, mut read) = (Instant::now(), 0);
    for (id, text) in waiting {
        // A Sync that starts meanwhile needs the memory; it reads what it needs itself.
        if begun.elapsed() > limit || !in_sync && state.sync_running.load(Ordering::SeqCst) {
            break;
        }
        let Some(reader) = slot.as_ref() else { break };
        match reader.read(crate::models_host::reader_input(&text)).await {
            Ok(Ok(mind)) => {
                let guard = state.db.lock().unwrap();
                let Some(conn) = guard.as_ref() else { break };
                if store(conn, &id, &hash(&text), &mind).is_ok() {
                    read += 1;
                }
            }
            Ok(Err(refused)) => {
                eprintln!("[minds] a note was refused: {refused}");
                let _ = state.db.lock().unwrap().as_ref().map(|c| store(c, &id, &hash(&text), &[]));
            }
            Err(e) => {
                eprintln!("[minds] stopped: {e}");
                break;
            }
        }
    }
    if let Some(reader) = slot.take() {
        reader.shutdown().await;
    }
    read
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::{make_object, TestVault};

    #[test]
    fn v0_47_a_state_survives_being_stored_with_its_few_huge_numbers() {
        // Qwen's states hold a number or two hundreds of times larger than the rest.
        let state: Vec<f32> = (0..4096).map(|i| if i == 7 { 900.0 } else { (i as f32 * 0.37).sin() * 3.0 }).collect();
        let (scale, bytes) = pack(&state);
        assert_eq!(bytes.len(), 8192);
        assert!(state.iter().zip(unpack(scale, &bytes)).all(|(a, b)| (a - b).abs() < 0.02));
        assert_eq!(unpack(pack(&[0.0; 3]).0, &pack(&[0.0; 3]).1), [0.0; 3]);
    }

    #[test]
    fn v0_47_a_note_waits_to_be_read_until_its_words_are_and_again_when_they_change() {
        let v = TestVault::new();
        let inbox = crate::commands::canvas::ensure_inbox(&v.conn).unwrap();
        let id = make_object(&v.conn, "note", "first words");
        v.conn.execute("UPDATE objects SET canvas_id = ?1 WHERE id = ?2", params![inbox, id]).unwrap();
        let new = waiting(&v.conn, i64::MAX).unwrap();
        assert_eq!(new.len(), 1);
        store(&v.conn, &id, &hash(&new[0].1), &[1.0, -2.0]).unwrap();
        assert!(waiting(&v.conn, i64::MAX).unwrap().is_empty());
        assert!(stored(&v.conn, &id, &hash(&new[0].1)).unwrap().is_some());
        v.conn.execute("UPDATE objects SET title = 'other words' WHERE id = ?1", [&id]).unwrap();
        assert_eq!(waiting(&v.conn, i64::MAX).unwrap().len(), 1);
        assert!(stored(&v.conn, &id, "another hash").unwrap().is_none());
        assert!(waiting(&v.conn, 0).unwrap().is_empty(), "still being written");
        // Refused is remembered, and is no reading.
        let hash = hash(&waiting(&v.conn, i64::MAX).unwrap()[0].1);
        store(&v.conn, &id, &hash, &[]).unwrap();
        assert!(waiting(&v.conn, i64::MAX).unwrap().is_empty() && stored(&v.conn, &id, &hash).unwrap().is_none());
        store(&v.conn, "gone", "h", &[1.0]).unwrap();
    }
}
