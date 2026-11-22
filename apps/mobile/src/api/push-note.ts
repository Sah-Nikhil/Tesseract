import { getDb } from '../db';
import { getNoteSyncState } from '../db/queries';
import { runSync } from './sync';

/**
 * v0.35: send one note's pending changes now, through the normal sync push (and so
 * through the note write gate). A run already in flight is joined (`runSync`), and it may
 * have read its push list before this note's last save, so a second run goes once if the
 * note is still waiting. Callers re-read `needs_push` afterwards; a still-set flag means
 * the push did not get through. Used before a restore and before opening History
 * (ADR-0055 amendment 3).
 */
export async function pushNoteNow(noteId: string): Promise<void> {
  await runSync();
  const after = await getNoteSyncState(await getDb(), noteId);
  if (after?.needsPush) await runSync();
}
