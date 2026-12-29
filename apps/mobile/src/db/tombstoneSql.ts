// v0.45.1 (reviews of ADR-0066): the desktop purged an Object that still holds something only this phone has:
// a Note's unsent text, or a recording or photo that never went up. Applying the tombstone would erase the
// only copy, so it is not applied: the Object stays, under its own id, marked to be sent whole again. The
// desktop takes it as new and forgets the purge (`upsert_object_core`).
//
// It keeps its id on purpose. An open editor, a running transcription, a recording's finishing record and
// the attachment on the desktop all know the Object by it (an earlier version gave it a new one).
//
// Not for a memo whose only news is a finished transcript: its audio was on the desktop and was purged there
// on purpose. Pure strings, run against real SQLite in `scripts/lib/tombstone-sql.test.ts`.

/** Binds (id). A row when it is a Note with text the desktop never took. */
export const UNSENT_NOTE_SQL = "SELECT 1 FROM objects WHERE id = ? AND type = 'note' AND needs_push = 1";
/** Binds (id). The files that never went up. One that is no longer on the phone holds nothing. */
export const UNSENT_FILES_SQL =
  'SELECT local_path AS path FROM attachments WHERE object_id = ? AND needs_push = 1 AND local_path IS NOT NULL';

/** Both bind (id). The Object shows again unless this phone deleted it itself: then its delete goes on. */
export const KEEP_PURGED_OBJECT_SQL =
  'UPDATE objects SET needs_push = 1, ' +
  'deleted_at = CASE WHEN id IN (SELECT object_id FROM pending_trash) THEN deleted_at ELSE NULL END WHERE id = ?';
/** Files that had gone up were purged with it: they go again. */
export const SEND_FILES_AGAIN_SQL = 'UPDATE attachments SET needs_push = 1 WHERE object_id = ? AND local_path IS NOT NULL';

/** Binds (id, purgedAt). A row when this phone already kept the Object through this purge: it is listed again by
 *  a desktop that doesn't forget purges, and by then the Object is sent and nothing else would save it. */
export const PURGE_ALREADY_KEPT_SQL = 'SELECT 1 FROM kept_purges WHERE object_id = ? AND purged_at >= ?';
/** Binds (id, purgedAt). */
export const REMEMBER_KEPT_PURGE_SQL = 'INSERT OR REPLACE INTO kept_purges (object_id, purged_at) VALUES (?, ?)';
