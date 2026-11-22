import { pushOneNoteNow } from './sync';

/**
 * v0.35: send one note's pending changes now. Round 10: only this note is pushed
 * (`pushOneNoteNow`), never a whole sync, and the push's own result decides; a cleared
 * `needs_push` is not taken as proof of delivery. Throws unless the desktop took the row
 * (or nothing was pending), so a restore stops with "couldn't be sent". History reads the
 * result itself (`loadHistoryAfterPush`).
 */
export async function pushNoteNow(noteId: string): Promise<void> {
  const result = await pushOneNoteNow(noteId);
  if (result.kind === 'pushed' || result.kind === 'nothing') return;
  throw new Error(`this note was not sent (${result.kind})`);
}
