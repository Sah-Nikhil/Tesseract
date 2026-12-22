// v0.37 (review of 2026-12-09, B1) — the one rule for deleting a memo's WAV once a step is
// done with it.
//
// Pure, with the query and the file delete injected, so `scripts/lib/wav-release.test.ts` runs
// it against a real SQLite engine (bun's) the way `queries.ts`'s `releaseWav` runs it against
// op-sqlite and expo-file-system, which no test can load.

import { WAV_IS_MEMO_AUDIO_SQL } from './pipelineSql';

/** Runs one read; resolves to its rows. */
export type ReadRows = (sql: string, params: unknown[]) => Promise<readonly unknown[]>;

/**
 * Deletes `wavPath` unless it is also one of the memo's attachments (`WAV_IS_MEMO_AUDIO_SQL`):
 * then the WAV is the recording itself — one rescued after an app kill, or an orphan with no
 * compressed copy — and deleting it would leave nothing to play or upload. Best effort: a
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
  try {
    remove(wavPath);
    return true;
  } catch {
    return false;
  }
}
