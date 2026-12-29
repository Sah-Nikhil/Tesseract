import { File } from 'expo-file-system';

import { getDb } from '@/db';
import { sweepOrphanAudio } from '@/db/orphanAudio';
import { MEMOS_DIR, recorderLog, STATE_FILE, STATE_SPARE } from '@/lib/recorder-session';

/**
 * v0.37.2 (the user's decision of 2026-12-22): removes, once per install, the audio that memos
 * deleted before this version left in `files/memos`. The rule is `db/orphanAudio.ts`. Never
 * throws: a clean-up that could not run is due again at the next launch.
 */
export async function runOrphanAudioSweep(): Promise<void> {
  try {
    const db = await getDb();
    const done = await sweepOrphanAudio({
      query: async (sql, params = []) => (await db.execute(sql, params)).rows,
      list: () => (MEMOS_DIR.exists ? MEMOS_DIR.list().filter((f) => f instanceof File).map((f) => f.name) : []),
      // Both copies: one of them may be cut short (`recorder-session.ts`).
      recorderState: () => [STATE_FILE, STATE_SPARE].map((f) => (f.exists ? f.textSync() : '')).join('\n'),
      remove: (name) => new File(MEMOS_DIR, name).delete(),
    });
    if (done) recorderLog(`left-over audio: ${done.removed} removed, ${done.failed} failed, ${done.unexplained} kept with no deletion marker`);
  } catch (e) {
    recorderLog(`left-over audio not checked: ${e instanceof Error ? e.message : String(e)}`);
  }
}
