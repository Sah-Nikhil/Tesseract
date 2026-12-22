// v0.37.1 (ADR-0060, 2026-12-10): the statements that keep a voice memo's Hindi transcript in the
// Vault's script. No native imports, for the reason `pipelineSql.ts` has none:
// `scripts/lib/hindi-script-sql.test.ts` runs them against a real SQLite engine.
import { TRANSCRIPT_KEPT } from './pipelineSql';

/** After a transcribe step wrote its words (`APPLY_TRANSCRIPT_SQL` /
 *  `APPLY_INCOMPLETE_TRANSCRIPT_SQL`): the recognizer's own text beside them, or NULL for an
 *  English transcript. Never on a transcript the user or the desktop owns — the step did not
 *  write those words, so their original is not this one. `COALESCE`, because `transcript_by` is
 *  NULL on a fresh memo and `NOT (NULL IN (…))` is NULL, which would match no row at all.
 *  Params: original JSON or null, id. */
export const APPLY_TRANSCRIPT_ORIGINAL_SQL = `UPDATE objects SET transcript_original = ?, transcript_original_stale = 0 WHERE id = ? AND NOT COALESCE(${TRANSCRIPT_KEPT}, 0)`;

/** The memos that follow the script setting: live or not, a voice memo with an original that
 *  nobody edited by hand. */
export const REDERIVE_CANDIDATES_SQL =
  'SELECT id, transcript_original, content_text, transcript_segments, transcript_by, transcript_user_edit, transcript_view FROM objects ' +
  "WHERE type = 'voice_memo' AND transcript_original IS NOT NULL AND transcript_original_stale = 0 " +
  // Round 4: an edited memo with a kept edit shows that edit or its original (its view).
  "AND (transcript_by IS NOT 'user' OR transcript_user_edit IS NOT NULL)";

/** One memo's words re-derived. Not a new version: no `modified_at`, no `needs_push` — the
 *  desktop derives its own copy the same way. Only while the row still has the original the
 *  plan read and is still not the user's, so an edit or a pull that landed in between wins.
 *  Params: content, content_text, segments, id, original. */
export const REDERIVE_TRANSCRIPT_SQL =
  'UPDATE objects SET content = ?, content_text = ?, transcript_segments = ? ' +
  "WHERE id = ? AND transcript_original IS ? AND transcript_original_stale = 0 AND transcript_by IS NOT 'user'";

/** Fix round 1 (S10): the `sync_meta` row that records the script of the last full re-derive. */
export const DERIVED_SCRIPT_KEY = 'tesseract.hindiScriptDerived';
export const GET_DERIVED_SCRIPT_SQL = `SELECT value FROM sync_meta WHERE key = '${DERIVED_SCRIPT_KEY}'`;
export const SET_DERIVED_SCRIPT_SQL =
  `INSERT INTO sync_meta (key, value) VALUES ('${DERIVED_SCRIPT_KEY}', ?) ` +
  'ON CONFLICT(key) DO UPDATE SET value = excluded.value';

// --- Round 3 (2026-12-12): personal romanizations and memos from before v0.37.1 -------------

/** Round 6: a deleted spelling (`deleted = 1`) is a tombstone that syncs; it is never applied. */
export const LOAD_OVERRIDES_SQL = 'SELECT word, latin FROM romanize_overrides WHERE deleted = 0';

/** Round 6: the learned spellings for Settings, newest first. */
export const LIST_OVERRIDES_SQL = 'SELECT word, latin, updated_at FROM romanize_overrides WHERE deleted = 0 ORDER BY updated_at DESC, word';

/** A spelling the user said yes to here, marked for the push. Round 7 (review S4): a local
 *  choice always lands, after whatever the row holds — its time is past the stored one even
 *  when another device's clock put that ahead. Params: word, latin, now. */
export const LEARN_OVERRIDE_SQL =
  'INSERT INTO romanize_overrides (word, latin, updated_at, needs_push, deleted) VALUES (?, ?, ?, 1, 0) ' +
  'ON CONFLICT(word) DO UPDATE SET latin = excluded.latin, ' +
  'updated_at = MAX(excluded.updated_at, romanize_overrides.updated_at + 1), needs_push = 1, deleted = 0';

/** Round 6: a spelling deleted here becomes a tombstone, marked for the push. Params: now, word. */
export const FORGET_OVERRIDE_SQL =
  'UPDATE romanize_overrides SET deleted = 1, updated_at = MAX(?, updated_at + 1), needs_push = 1 WHERE word = ? AND deleted = 0';

export const PENDING_OVERRIDES_SQL = 'SELECT word, latin, updated_at, deleted FROM romanize_overrides WHERE needs_push = 1';

/** Round 7 (review S4): the desktop took this exact spelling or delete — only that version stops
 *  being pending (one changed here while it was out stays pending). Params: word, latin,
 *  updated_at, deleted. */
export const ACK_SENT_OVERRIDE_SQL =
  'UPDATE romanize_overrides SET needs_push = 0 WHERE word = ? AND latin = ? AND updated_at = ? AND deleted = ? AND needs_push = 1';

/** A spelling (or a tombstone) the desktop serves: taken when newer than ours, or as new as ours
 *  when ours is not waiting to be sent; a pending choice made here at the same time stays (it
 *  goes out next, and the desktop takes it). Round 7 (review S4). Params: word, latin,
 *  updated_at, deleted. */
export const MERGE_SERVED_OVERRIDE_SQL =
  'INSERT INTO romanize_overrides (word, latin, updated_at, needs_push, deleted) VALUES (?, ?, ?, 0, ?) ' +
  'ON CONFLICT(word) DO UPDATE SET latin = excluded.latin, updated_at = excluded.updated_at, needs_push = 0, deleted = excluded.deleted ' +
  'WHERE excluded.updated_at > romanize_overrides.updated_at ' +
  'OR (excluded.updated_at = romanize_overrides.updated_at AND romanize_overrides.needs_push = 0)';

/** Round 3: memos from before v0.37.1 whose words are the recognizer's Devanagari and were never
 *  edited by hand: no original yet, Devanagari in the content. */
export const BACKFILL_CANDIDATES_SQL =
  "SELECT id, content, transcript_segments FROM objects WHERE type = 'voice_memo' " +
  "AND transcript_original IS NULL AND transcript_by IS NOT 'user' AND content GLOB '*[\u0900-\u097F]*'";

/** Params: original JSON, id. Only while still without an original and not the user's. */
export const BACKFILL_ORIGINAL_SQL =
  "UPDATE objects SET transcript_original = ? WHERE id = ? AND transcript_original IS NULL AND transcript_by IS NOT 'user'";

// --- Round 4 (2026-12-12): the user's edit kept beside the original ---------------------------

/** An edited memo's words re-derived from its kept edit and view. Only while the row still has
 *  the edit, view and original the plan read. Params: content, content_text, segments (round 6:
 *  the original's lines while it shows), id, edit, view,
 *  original. */
export const REDERIVE_USER_SQL =
  'UPDATE objects SET content = ?, content_text = ?, transcript_segments = ? ' +
  "WHERE id = ? AND transcript_by = 'user' AND transcript_user_edit IS ? AND transcript_view IS ? AND transcript_original IS ? " +
  'AND transcript_original_stale = 0';

/* Round 10: the kept edit is written with the words themselves (`EDIT_USER_TRANSCRIPT_SQL` in
 * `pipelineSql.ts`), never by a second statement. */

/** "Show the original Devanagari" / "Back to my edit": the view chosen (a user choice: a new
 *  version, pushed), the edit kept — copied from the words shown when it was never stored (an
 *  edit from before round 4). Params: the shown words, view (NULL | 'original'), now, id. */
export const SET_TRANSCRIPT_VIEW_SQL =
  'UPDATE objects SET transcript_user_edit = COALESCE(transcript_user_edit, ?), transcript_view = ?, ' +
  'modified_at = MAX(?, modified_at + 1), needs_push = 1 ' +
  "WHERE id = ? AND type = 'voice_memo' AND transcript_by = 'user' AND transcript_original IS NOT NULL " +
  'AND transcript_original_stale = 0 AND deleted_at IS NULL';
