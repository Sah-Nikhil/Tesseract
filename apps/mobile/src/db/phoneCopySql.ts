// v0.35 round 11: where the phone keeps its own version of a note after "Take the
// desktop's version" (`lib/phone-copy.ts`). Pure strings, so `scripts/lib/` can run them
// against a real SQLite engine with the phone's own schema (op-sqlite can't load in jest).
//
// A copy is a `sync_meta` row, not a column or a table: it is written in the same
// transaction as the desktop's row that replaces the phone's (`applyDesktopRowOverPending`),
// so a process death can never leave the phone's text overwritten with no copy kept, and
// no migration is needed. One row per copy, keyed by note and time, so taking the desktop's
// version twice keeps both phone versions instead of the second replacing the first.

/** Every copy's key starts with this. */
export const PHONE_COPY_KEY_PREFIX = 'tesseract.phoneCopy.';

/** The keys of one note's copies start with this. The trailing dot keeps note `n1`'s
 *  copies apart from note `n10`'s. */
export function phoneCopyKeyPrefix(noteId: string): string {
  return `${PHONE_COPY_KEY_PREFIX}${noteId}.`;
}

/** One copy's key. The time is zero-padded so the keys sort in time order. */
export function phoneCopyKey(noteId: string, setAsideAt: number): string {
  return `${phoneCopyKeyPrefix(noteId)}${String(Math.max(0, Math.floor(setAsideAt))).padStart(15, '0')}`;
}

/** Write one copy (key, JSON value). */
export const PUT_PHONE_COPY_SQL =
  'INSERT INTO sync_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value';

/** One note's copies, newest first. Binds (prefix length, prefix). */
export const LIST_PHONE_COPIES_SQL = 'SELECT key, value FROM sync_meta WHERE substr(key, 1, ?) = ? ORDER BY key DESC';

/** One copy's current value (read again before a part is removed). */
export const GET_PHONE_COPY_SQL = 'SELECT value FROM sync_meta WHERE key = ?';

/** Remove one copy (used in full, or discarded). */
export const DELETE_PHONE_COPY_SQL = 'DELETE FROM sync_meta WHERE key = ?';

// --- v0.35 round 13: a copy whose note is gone ------------------------------------------
//
// Round 12 kept a copy when its note was hard-deleted (a desktop purge's tombstone), but
// the only screen that offered it was the note's own, which needs the note's row: the copy
// stayed on the phone, unreachable. Pairing with another Vault did the same to a copy whose
// note had already synced, and "Start fresh" left every copy behind as hidden text. Now a
// copy that is about to lose its note becomes a note of its own (`lib/phone-copy-rescue.ts`),
// in the same transaction as the delete, with a marker row that says where it came from.

/** The note id a copy's key belongs to, or null for a key that isn't a copy's. The time
 *  suffix is always 15 digits (`phoneCopyKey`), so the split doesn't depend on the id. */
export function phoneCopyOwnerId(key: string): string | null {
  if (!key.startsWith(PHONE_COPY_KEY_PREFIX)) return null;
  const rest = key.slice(PHONE_COPY_KEY_PREFIX.length);
  const dot = rest.length - 16;
  if (dot < 1 || rest[dot] !== '.' || !/^\d{15}$/.test(rest.slice(dot + 1))) return null;
  return rest.slice(0, dot);
}

/** Every rescued note's marker key starts with this. Not a copy key: the character after
 *  `phoneCopy` is `R`, not the copy prefix's `.`. */
export const PHONE_COPY_RESCUE_KEY_PREFIX = 'tesseract.phoneCopyRescued.';

/** The marker of the note a copy became (keyed by that new note's id). */
export function phoneCopyRescueKey(noteId: string): string {
  return `${PHONE_COPY_RESCUE_KEY_PREFIX}${noteId}`;
}

/** What a rescue needs of a copy's note: its title and body (the parts a copy leaves out
 *  were the same as these when it was taken), and whether a Vault switch that keeps the
 *  unsent keeps it. Binds (note id). Mirrors `UNSENT_OBJECT` in `vaultSwitchSql.ts`. */
export const RESCUE_OWNER_SQL =
  'SELECT title, content, content_format, ' +
  '(needs_push = 1 OR id IN (SELECT object_id FROM attachments WHERE needs_push = 1)) AS unsent, ' +
  // v0.36 review: a note in the desktop's Trash is out of the phone's reach too.
  // v0.45.1: but not one this phone is still deleting, which Undo can bring back with its copy.
  '(deleted_at IS NOT NULL AND id NOT IN (SELECT object_id FROM pending_trash)) AS trashed ' +
  'FROM objects WHERE id = ?';

/** Whether a note is still on the phone where its screens can reach it (not gone, not in
 *  the desktop's Trash). Binds (note id). */
export const REACHABLE_NOTE_SQL = 'SELECT 1 FROM objects WHERE id = ? AND deleted_at IS NULL';

/** The note a copy becomes: a phone note waiting to be pushed, like a capture, but not a
 *  Stream bubble (`note_editor`, the desktop's own source for notes written in the editor).
 *  Binds (id, title, content, content_format, created_at, modified_at, content_text). */
export const INSERT_RESCUED_NOTE_SQL =
  'INSERT INTO objects (id, type, title, content, content_format, source, created_at, modified_at, needs_push, content_text) ' +
  "VALUES (?, 'note', ?, ?, ?, 'note_editor', ?, ?, 1, ?)";

/** Write a rescue marker (key, JSON value). */
export const PUT_PHONE_COPY_RESCUE_SQL = PUT_PHONE_COPY_SQL;

/** Every rescue marker. Binds (prefix length, prefix). */
export const LIST_PHONE_COPY_RESCUES_SQL = 'SELECT key, value FROM sync_meta WHERE substr(key, 1, ?) = ?';

/** How many copies the phone holds (pairing with another Vault counts them as unsent). */
export const COUNT_PHONE_COPIES_SQL = `SELECT COUNT(*) AS n FROM sync_meta WHERE substr(key, 1, ${PHONE_COPY_KEY_PREFIX.length}) = '${PHONE_COPY_KEY_PREFIX}'`;
