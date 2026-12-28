// v0.37 (review of 2026-12-09, B1) — the one rule for deleting a memo's WAV once a step is
// done with it.
//
// Pure, with the query and the file delete injected, so `scripts/lib/wav-release.test.ts` runs
// it against a real SQLite engine (bun's) the way `queries.ts`'s `releaseWav` runs it against
// op-sqlite and expo-file-system, which no test can load.

import { WAV_IS_MEMO_AUDIO_SQL } from './pipelineSql';

/**
 * v0.37.2 (device run 2026-12-22): every file a permanently deleted Object leaves behind, read
 * before its row goes: its attachments' files and the WAV kept for transcription (`wav_path`).
 * The WAV was missed until then, so a memo whose transcription had failed for good was deleted
 * on the desktop and its audio stayed on the phone. Never a file another Object still uses.
 * Parameters: the Object's id, four times.
 */
export const DELETED_OBJECT_FILES_SQL =
  'SELECT path FROM (' +
  'SELECT local_path AS path FROM attachments WHERE object_id = ? AND local_path IS NOT NULL ' +
  "UNION SELECT wav_path AS path FROM objects WHERE id = ? AND wav_path IS NOT NULL AND wav_path <> ''" +
  ') f WHERE NOT EXISTS (SELECT 1 FROM attachments a WHERE a.object_id <> ? AND a.local_path = f.path) ' +
  'AND NOT EXISTS (SELECT 1 FROM objects o WHERE o.id <> ? AND o.wav_path = f.path)';

/** Runs one read; resolves to its rows. */
export type ReadRows = (sql: string, params: unknown[]) => Promise<readonly unknown[]>;

/**
 * Deletes `wavPath` unless it is also one of the memo's attachments (`WAV_IS_MEMO_AUDIO_SQL`):
 * then the WAV is the recording itself — one rescued after an app kill, or an orphan with no
 * compressed copy — and deleting it would leave nothing to play or upload. A memo with no
 * attachment at all keeps its WAV for the same reason: the app died after writing the memo's row
 * and before its attachment's, which the recorder writes at the next launch. Best effort: a
 * failed delete wastes space and blocks nothing. Resolves to whether it deleted.
 */
export async function releaseWavUnlessAudio(
  read: ReadRows,
  remove: (path: string) => void,
  objectId: string,
  wavPath: string | null | undefined,
): Promise<boolean> {
  if (!wavPath) return false;
  const rows = await read(WAV_IS_MEMO_AUDIO_SQL, [objectId, wavPath, wavPath]);
  if (rows.length > 0) return false;
  if ((await read('SELECT 1 FROM attachments WHERE object_id = ? LIMIT 1', [objectId])).length === 0) return false;
  try {
    remove(wavPath);
    return true;
  } catch {
    return false;
  }
}
