// v0.45.1 (second review of ADR-0066): the desktop purged an Object that still holds something only this
// phone has: a Note's unsent text, or a recording or photo that never went up. Applying the tombstone would
// erase the only copy. Instead the Object goes on under a new id, as something the desktop has never seen,
// and the next sync sends it whole. The old id is gone, as the tombstone says.
//
// Not for a memo whose only news is a finished transcript: its audio was on the desktop and was purged there
// on purpose. Pure strings, run against real SQLite in `scripts/lib/tombstone-sql.test.ts`.

/** Binds (id). A row when the Object holds something the desktop never got. */
export const HOLDS_UNSENT_SQL =
  "SELECT 1 FROM objects o WHERE o.id = ? AND ((o.type = 'note' AND o.needs_push = 1) OR EXISTS " +
  '(SELECT 1 FROM attachments a WHERE a.object_id = o.id AND a.needs_push = 1 AND a.local_path IS NOT NULL))';

/** Every table that names an Object by a foreign key. The test compares this with the schema. */
export const OBJECT_CHILD_TABLES = [
  'object_ext_task',
  'object_ext_contact',
  'object_ext_bookmark',
  'attachments',
  'object_tags',
  'pending_trash',
] as const;

/**
 * Gives the Object a new id, in order, inside one transaction. Each binds (new id, old id).
 * It shows again unless this phone deleted it itself: then it stays hidden, and its delete goes on.
 */
export const MOVE_OBJECT_SQL: readonly string[] = [
  'UPDATE objects SET id = ?, needs_push = 1, primary_collection_id = NULL, ' +
    'deleted_at = CASE WHEN id IN (SELECT object_id FROM pending_trash) THEN deleted_at ELSE NULL END WHERE id = ?',
  ...OBJECT_CHILD_TABLES.map((table) => `UPDATE ${table} SET object_id = ? WHERE object_id = ?`),
];
/** The children point at the old id until their own statement. Holds for the transaction it runs in. */
export const DEFER_KEYS_SQL = 'PRAGMA defer_foreign_keys = ON';
/** Files that had gone up were purged with the Object: they go again. Binds (new id). */
export const SEND_FILES_AGAIN_SQL = 'UPDATE attachments SET needs_push = 1 WHERE object_id = ? AND local_path IS NOT NULL';
