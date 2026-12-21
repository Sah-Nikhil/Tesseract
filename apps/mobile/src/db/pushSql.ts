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

/**
 * v0.37.2 review round 2 (B2): the desktop's reason for a failed transcription, taken from an
 * ordinary push answer, only while the phone's row is still the pending revision that was sent.
 * A pull skips a row with something to push, so without this the answer is the only place a
 * reason (or its clear) recorded while the row was pending arrives, and its watermark is already
 * behind the phone's cursor. Run before `CLEAR_OBJECT_PUSH_SQL`, in the same transaction.
 */
export const APPLY_ACK_DESKTOP_ERROR_SQL =
  'UPDATE objects SET desktop_transcribe_error = ? WHERE id = ? AND modified_at = ? AND needs_push = 1';

/** `APPLY_ACK_DESKTOP_ERROR_SQL` for the answer's explicit null (the desktop cleared it). */
export const CLEAR_ACK_DESKTOP_ERROR_SQL =
  'UPDATE objects SET desktop_transcribe_error = NULL WHERE id = ? AND modified_at = ? AND needs_push = 1';

/** v0.37.2 review round 2 (B2): the desktop-owned reason a push answer carries, read from the
 *  answer as the push loop hands it over (`unknown`). Absent, or not a string or null: none. */
export function answerDesktopError(answer: unknown): { desktopTranscribeError?: string | null } {
  if (typeof answer !== 'object' || answer === null || !('desktopTranscribeError' in answer)) return {};
  const value = (answer as { desktopTranscribeError: unknown }).desktopTranscribeError;
  return typeof value === 'string' || value === null ? { desktopTranscribeError: value } : {};
}

/** Clear only metadata belonging to the revision acknowledged by the desktop. v0.37.2: and take
 *  the answer's desktop-owned reason (`desktopTranscribeError`; null clears, absent keeps). */
export async function acknowledgeObjectPush(
  execute: (sql: string, params: (string | number)[]) => Promise<{ rowsAffected?: number }>,
  id: string,
  modifiedAt: number,
  answer?: { desktopTranscribeError?: string | null },
): Promise<void> {
  const reason = answer?.desktopTranscribeError;
  if (typeof reason === 'string') await execute(APPLY_ACK_DESKTOP_ERROR_SQL, [reason, id, modifiedAt]);
  else if (reason === null) await execute(CLEAR_ACK_DESKTOP_ERROR_SQL, [id, modifiedAt]);
  const result = await execute(CLEAR_OBJECT_PUSH_SQL, [id, modifiedAt]);
  if ((result.rowsAffected ?? 0) === 0) return;
  await execute(DROP_SENT_CLEAR_SQL, [id]);
  await execute(DELETE_PUSH_REFUSAL_SQL, [pushRefusalKey(id)]);
}
