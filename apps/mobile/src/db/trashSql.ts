// v0.45.1 (ADR-0066): moving an Object to the Trash from the phone. Pure strings, so `scripts/lib/` runs
// them against a real SQLite engine with the phone's own schema (op-sqlite can't load in jest).
//
// The life of a delete:
//   1. the row is hidden and a promise to send it is written, in one transaction;
//   2. Undo takes both back, only while the promise is unclaimed and the row is still hidden by it;
//   3. when the time for Undo is over a sync claims the promise, asks the desktop, and only then forgets it.
// `send_after` names one delete: a card deleted, brought back and deleted again has a new one, so a late
// answer about the first can't settle the second. While a promise stands, no row from a desktop that
// doesn't know yet brings the Object back (`PULLED_DELETED_AT`).

/** Binds (now, id). Only an Object that is here and not in the Trash. */
export const HIDE_OBJECT_SQL = 'UPDATE objects SET deleted_at = ? WHERE id = ? AND deleted_at IS NULL';
/** Binds (id, send after, now). */
export const PROMISE_TRASH_SQL =
  'INSERT OR REPLACE INTO pending_trash (object_id, send_after, hidden_at, claimed) VALUES (?, ?, ?, 0)';

/** Undo. Binds (id). Changes nothing once the desktop is being told, or has deleted it itself. */
export const TAKE_BACK_TRASH_SQL =
  'DELETE FROM pending_trash WHERE object_id = ? AND claimed = 0 ' +
  'AND hidden_at = (SELECT deleted_at FROM objects WHERE id = pending_trash.object_id)';
/** After `TAKE_BACK_TRASH_SQL` changed a row. Binds (id). */
export const SHOW_OBJECT_SQL = 'UPDATE objects SET deleted_at = NULL WHERE id = ?';

/** The deletes a sync may send. Binds (now). `unsent`: its row has changes the desktop hasn't taken.
 *  `files`: a recording or photo of it is still only here. */
export const DUE_TRASH_SQL =
  'SELECT t.object_id AS id, t.send_after, o.needs_push AS unsent, ' +
  'EXISTS (SELECT 1 FROM attachments a WHERE a.object_id = o.id AND a.needs_push = 1 AND a.local_path IS NOT NULL) AS files ' +
  'FROM pending_trash t JOIN objects o ON o.id = t.object_id ' +
  'WHERE t.claimed = 1 OR t.send_after <= ? ORDER BY t.send_after';

/** Just before the desktop is asked. Binds (id, send after, unsent as it was read). Changes nothing if Undo
 *  was first, or if the row got something new to send since (a transcript that just finished). */
export const CLAIM_TRASH_SQL =
  'UPDATE pending_trash SET claimed = 1 WHERE object_id = ? AND send_after = ? ' +
  'AND (SELECT needs_push FROM objects WHERE id = pending_trash.object_id) = ?';
/** A delete that can never go through is given up. Binds (id, send after). Like Undo, not over a delete the
 *  desktop made itself; a promise from before step 26 doesn't say which one hid the row. */
export const GIVE_BACK_TRASH_SQL =
  'DELETE FROM pending_trash WHERE object_id = ? AND send_after = ? ' +
  'AND (hidden_at IS NULL OR hidden_at = (SELECT deleted_at FROM objects WHERE id = pending_trash.object_id))';
/** After the desktop took it. Binds (id, send after). */
export const FORGET_TRASH_SQL = 'DELETE FROM pending_trash WHERE object_id = ? AND send_after = ?';

/** `deleted_at` when a row from the desktop is written over the phone's (`upsertFromServer`). */
export const PULLED_DELETED_AT =
  'CASE WHEN excluded.deleted_at IS NULL AND EXISTS (SELECT 1 FROM pending_trash WHERE object_id = excluded.id) ' +
  'THEN objects.deleted_at ELSE excluded.deleted_at END';

/**
 * A deleted Note whose phone text the desktop refused (it was changed there too). The desktop's Trash
 * would hold only the desktop's text, so the phone's goes there as a Note of its own: a hidden, unsent
 * copy with a promise of its own. `KEEP` binds (new id, id); `PROMISE` binds (new id, id); `SETTLE` binds
 * (id), after which the first Note has nothing left to send and takes the desktop's row.
 */
export const KEEP_REFUSED_TEXT_SQL =
  'INSERT INTO objects (id, type, title, content, content_format, source, created_at, modified_at, deleted_at, needs_push, content_text) ' +
  "SELECT ?, type, title, content, content_format, 'note_editor', created_at, modified_at, deleted_at, 1, content_text " +
  'FROM objects WHERE id = ? AND needs_push = 1';
export const PROMISE_REFUSED_TEXT_SQL =
  'INSERT INTO pending_trash (object_id, send_after, hidden_at, claimed) ' +
  'SELECT ?, send_after, hidden_at, 1 FROM pending_trash WHERE object_id = ?';
export const SETTLE_REFUSED_SQL = 'UPDATE objects SET needs_push = 0 WHERE id = ?';

/** Deletes the desktop hasn't taken, without those already counted as an unsent row or file. */
export const PENDING_DELETES_SQL =
  'SELECT COUNT(*) FROM pending_trash t JOIN objects o ON o.id = t.object_id WHERE o.needs_push = 0 AND NOT EXISTS ' +
  '(SELECT 1 FROM attachments a WHERE a.object_id = o.id AND a.needs_push = 1)';
