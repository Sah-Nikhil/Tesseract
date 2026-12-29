// v0.45.1 (ADR-0066): moving an Object to the Trash from the phone. Pure strings, so `scripts/lib/` runs
// them against a real SQLite engine with the phone's own schema (op-sqlite can't load in jest).
//
// The order of a delete: the row is hidden and a promise to send it is written in one transaction; Undo
// takes both back while it still can; a sync sends it once the time for Undo is over, and only then
// forgets the promise. Until it does, nothing the desktop says can bring the row back
// (`PULLED_DELETED_AT`), because the desktop doesn't know yet.

/** Binds (now, id). Only an Object that is here and not in the Trash. */
export const HIDE_OBJECT_SQL = 'UPDATE objects SET deleted_at = ? WHERE id = ? AND deleted_at IS NULL';
/** Binds (id, send after). */
export const PROMISE_TRASH_SQL = 'INSERT OR REPLACE INTO pending_trash (object_id, send_after) VALUES (?, ?)';

/** Undo. Binds (id), then (id). The first changes nothing once the desktop has been told. */
export const FORGET_TRASH_SQL = 'DELETE FROM pending_trash WHERE object_id = ?';
export const SHOW_OBJECT_SQL = 'UPDATE objects SET deleted_at = NULL WHERE id = ?';

/** The deletes a sync may send. Binds (now). `unsent`: the desktop may never have had this Object. */
export const DUE_TRASH_SQL =
  'SELECT t.object_id AS id, o.needs_push AS unsent FROM pending_trash t JOIN objects o ON o.id = t.object_id ' +
  'WHERE t.send_after <= ? ORDER BY t.send_after';

/** `deleted_at` when a row from the desktop is written over the phone's (`upsertFromServer`). */
export const PULLED_DELETED_AT =
  'CASE WHEN excluded.deleted_at IS NULL AND EXISTS (SELECT 1 FROM pending_trash WHERE object_id = excluded.id) ' +
  'THEN objects.deleted_at ELSE excluded.deleted_at END';
