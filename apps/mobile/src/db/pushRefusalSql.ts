// v0.35 round 12: the record that the desktop refused a note's pending push
// (`lib/push-refusal.ts`). Pure strings, so `scripts/lib/` can run them against a real
// SQLite engine with the phone's own schema (op-sqlite can't load in jest).
//
// A `sync_meta` row per note, like the phone copies (`phoneCopySql.ts`): no migration, and
// the guards live in SQL, so a refusal can't be recorded for a revision the phone no longer
// holds, and a record can't outlive the pending edit it describes.

/** Every refusal record's key starts with this. */
export const PUSH_REFUSAL_KEY_PREFIX = 'tesseract.pushRefused.';

export function pushRefusalKey(noteId: string): string {
  return `${PUSH_REFUSAL_KEY_PREFIX}${noteId}`;
}

/**
 * Record a refusal, only while the note still holds the refused revision and it is still
 * pending. A user edit that landed while the push was out (a newer `modified_at`), a take
 * of the desktop's row (`needs_push = 0`) or a tombstone (no row) makes it write nothing.
 * Binds (key, value, note id, the `modifiedAt` that was sent).
 */
export const PUT_PUSH_REFUSAL_SQL =
  'INSERT INTO sync_meta (key, value) SELECT ?, ? ' +
  'WHERE EXISTS (SELECT 1 FROM objects WHERE id = ? AND needs_push = 1 AND modified_at = ?) ' +
  'ON CONFLICT(key) DO UPDATE SET value = excluded.value';

/**
 * A note's refusal record with the row's current `modified_at`, only while the note is
 * still pending. A record left behind by anything that cleared the flag reads as nothing.
 * Binds (key, note id).
 */
export const GET_PUSH_REFUSAL_SQL =
  'SELECT m.value AS value, o.modified_at AS modified_at FROM sync_meta m ' +
  'JOIN objects o ON o.id = ? WHERE m.key = ? AND o.needs_push = 1';

/** Forget a note's refusal (its push was taken, the desktop's row was taken, or the note
 *  is gone). Binds (key). */
export const DELETE_PUSH_REFUSAL_SQL = 'DELETE FROM sync_meta WHERE key = ?';

/**
 * Whether a refused push of another Object type may take the desktop's row: only while
 * the row still holds the revision that was refused and is still pending. A newer phone
 * edit is pushed next run instead. Binds (id, the `modifiedAt` that was sent).
 */
export const REFUSED_ROW_UNCHANGED_SQL = 'SELECT 1 FROM objects WHERE id = ? AND needs_push = 1 AND modified_at = ?';
