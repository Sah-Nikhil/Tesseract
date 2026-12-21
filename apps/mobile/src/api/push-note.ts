import { PushConflictError } from '../lib/push-one';
import { pushOneNoteNow } from './sync';

/**
 * v0.35: send one note's pending changes now. Round 10: only this note is pushed
 * (`pushOneNoteNow`), never a whole sync, and the push's own result decides; a cleared
 * `needs_push` is not taken as proof of delivery. Throws unless the desktop took the row
 * (or nothing was pending), so a restore stops with "couldn't be sent". Round 11: a
 * desktop that refused the row (409, or a 200 with its own newer row) throws
 * `PushConflictError`, so the restore says the note changed on the desktop too instead of
 * "try again", and never restores over an edit that was never sent. History reads the
 * result itself (`loadHistoryAfterPush`).
 */
export async function pushNoteNow(noteId: string, generation?: number): Promise<void> {
  const result = await pushOneNoteNow(noteId, generation);
  if (result.kind === 'pushed' || result.kind === 'nothing') return;
  if (result.kind === 'conflict') throw new PushConflictError(result.current);
  throw new Error(`this note was not sent (${result.kind})`);
}
