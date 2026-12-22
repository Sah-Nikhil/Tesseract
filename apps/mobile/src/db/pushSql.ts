import { DROP_SENT_CLEAR_SQL } from './bookmarkCommentSql';
import { DELETE_PUSH_REFUSAL_SQL, pushRefusalKey } from './pushRefusalSql';

// v0.31.19: clearing `needs_push` names the version it is clearing.
//
// A run reads every row waiting to upload (`listPendingPush`), then pushes them one at a
// time. The clear afterwards said only `WHERE id = ?`, so an edit the user made to a row
// between that read and that row's own clear was marked synced without ever being sent:
// the push carried the old text, the flag went to 0, and nothing asked again.
//
// The window is one push round trip on a healthy run — small, but the awaits in a run
// interleave with the UI on one JS thread, so an edit can land in it. v0.31.14's watchdog
// makes it unbounded: the slot frees and a new run starts while the abandoned one keeps
// going and still reaches its own clears.
//
// Naming `modified_at` makes the clear miss a row the user has touched since. The flag
// stays set and the next run sends the newer version. Pure string, so `scripts/lib/` can
// run it against a real SQLite engine (op-sqlite can't load in jest).

/** Clears the push flag only while the row still holds the version that was pushed. */
export const CLEAR_OBJECT_PUSH_SQL = 'UPDATE objects SET needs_push = 0 WHERE id = ? AND modified_at = ?';

/**
 * The same guard for a file, keyed on `file_path` rather than a version.
 *
 * An attachment's bytes never change, so there is no newer version to lose — but
 * `file_path` names where the file lives **in the Vault that has it**, and a Vault switch
 * (v0.31.15, ADR-0051) re-marks every kept attachment to upload again. A run still in
 * flight across that switch — the watchdog gives up on a run that keeps going — would
 * otherwise clear the flag it had just set and store the path the file had in the Vault
 * the phone has left, so that file would never reach the new Vault at all.
 *
 * The switch sends `file_path` back to `local_path` for exactly this reason
 * (`db/vaultSwitchSql.ts`), so a clear that names the path it read misses the row.
 */
export const CLEAR_ATTACHMENT_PUSH_SQL =
  'UPDATE attachments SET needs_push = 0, file_path = ? WHERE id = ? AND file_path = ?';

/** Clear only metadata belonging to the revision acknowledged by the desktop. */
export async function acknowledgeObjectPush(
  execute: (sql: string, params: (string | number)[]) => Promise<{ rowsAffected?: number }>,
  id: string,
  modifiedAt: number,
): Promise<void> {
  const result = await execute(CLEAR_OBJECT_PUSH_SQL, [id, modifiedAt]);
  if ((result.rowsAffected ?? 0) === 0) return;
  await execute(DROP_SENT_CLEAR_SQL, [id]);
  await execute(DELETE_PUSH_REFUSAL_SQL, [pushRefusalKey(id)]);
}
