import type { DB } from '@op-engineering/op-sqlite';

import { nowMs } from '@/db';
import { releaseWav } from '@/db/queries';

import { HANDOFF_WAVS_SQL, HAND_TO_DESKTOP_SQL } from './desktopHandoffSql';

/** iOS: memos queued for this phone's own transcription (recorded before `modeForPlatform`
 *  sent them to the desktop) can never run here, so they are left to the desktop instead.
 *  Returns the WAVs it deleted. */
export async function handQueuedMemosToDesktop(db: DB): Promise<string[]> {
  const rows = (await db.execute(HANDOFF_WAVS_SQL)).rows;
  await db.execute(HAND_TO_DESKTOP_SQL, [nowMs()]);
  const released: string[] = [];
  for (const row of rows) {
    const path = row.wav_path as string;
    if (await releaseWav(db, row.id as string, path)) released.push(path);
  }
  return released;
}
