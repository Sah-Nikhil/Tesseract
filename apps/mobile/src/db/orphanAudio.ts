// v0.37.2 (the user's decision of 2026-12-22) — one clean-up of the audio left behind by memos
// deleted before this version.
//
// The phone keeps two files for a memo in `files/memos`: the attachment's, and the WAV kept for
// transcription. Until v0.37.2 a permanent delete that arrived before the transcription was done
// removed only the first (`DELETED_OBJECT_FILES_SQL`). A file is deleted here only on evidence
// that its memo was: its Deletion Marker (`stream_tombstones`). A file nothing refers to and no
// marker explains is kept, because it could be a recording that never became a memo.
//
// Pure apart from what it is handed, so `scripts/lib/orphan-audio.test.ts` runs it on bun's SQLite.

/** Set once the clean-up has run to its end. */
export const ORPHAN_AUDIO_SWEPT_KEY = 'tesseract.orphanAudioSwept';

/** A recording's file name starts with the time it began; its memo is dated when it ended (or at
 *  the same moment, since v0.37). Longer than this apart, they are not matched. */
export const MAX_GAP_MS = 6 * 3_600_000;
/** The two times are read from the clock one after the other, in either order. */
const CLOCK_SLACK_MS = 2_000;

/** `files/memos` names: `<ms>-<random>.wav|.m4a` (the recorder) and `<object id>.wav` (a decoded
 *  shared recording). Anything else is left alone. */
const RECORDED = /^((\d{10,16})-[0-9a-z]{1,16})\.(wav|m4a)$/;
const DECODED = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.wav$/;

export interface MemoMark {
  id: string;
  createdAt: number;
  deleted: boolean;
}

export const baseName = (path: string): string => path.split(/[?#]/)[0].split('/').pop() ?? '';

/**
 * The names to delete. `referenced`: the file names any row still uses. `memos`: every voice memo
 * on the phone and every deleted one's marker. A recorded file is a deleted memo's when the two
 * are each other's nearest in time: the first memo at or after the file, and the last recording at
 * or before the memo. The phone records one memo at a time, so its order settles which is whose.
 */
export function deletedMemoAudio(names: readonly string[], referenced: ReadonlySet<string>, memos: readonly MemoMark[]): string[] {
  const live = new Set(memos.filter((m) => !m.deleted).map((m) => m.id));
  const deleted = new Set(memos.filter((m) => m.deleted && !live.has(m.id)).map((m) => m.id));
  const byTime = memos.filter((m) => live.has(m.id) !== m.deleted).sort((a, b) => a.createdAt - b.createdAt);
  const usedStems = new Set([...referenced].map((n) => RECORDED.exec(n)?.[1]).filter((s) => s !== undefined));
  const starts = [...new Set([...names, ...referenced].map((n) => RECORDED.exec(n)?.[2]).filter((s) => s !== undefined))]
    .map(Number)
    .sort((a, b) => a - b);

  return names.filter((name) => {
    if (referenced.has(name)) return false;
    const decoded = DECODED.exec(name);
    if (decoded) return deleted.has(decoded[1]);
    const recorded = RECORDED.exec(name);
    // Its other copy is still in use: the same recording belongs to a memo that exists.
    if (!recorded || usedStems.has(recorded[1])) return false;
    const start = Number(recorded[2]);
    const memo = byTime.find((m) => m.createdAt >= start - CLOCK_SLACK_MS);
    if (!memo?.deleted || memo.createdAt - start > MAX_GAP_MS) return false;
    return start === starts.filter((s) => s - CLOCK_SLACK_MS <= memo.createdAt).pop();
  });
}

type Row = Record<string, unknown>;
export interface SweepDeps {
  query: (sql: string, params?: string[]) => Promise<readonly Row[]>;
  /** The file names in `files/memos`. */
  list: () => string[];
  /** The recorder's state file, '' when there is none. Throws when it can't be read. */
  recorderState: () => string;
  remove: (name: string) => void;
}

const FILES_SQL =
  'SELECT local_path AS path FROM attachments WHERE local_path IS NOT NULL ' +
  'UNION SELECT file_path FROM attachments UNION SELECT wav_path FROM objects WHERE wav_path IS NOT NULL';
const MEMOS_SQL =
  "SELECT id, created_at, 0 AS deleted FROM objects WHERE type = 'voice_memo' " +
  "UNION ALL SELECT object_id, created_at, 1 FROM stream_tombstones WHERE type = 'voice_memo'";

/**
 * Runs once per install. Throws, deleting nothing more and staying due for the next launch, when
 * anything it decides from can't be read. Resolves to the counts, or null when it had already run.
 */
export async function sweepOrphanAudio(deps: SweepDeps): Promise<{ removed: number; failed: number; unexplained: number } | null> {
  const done = await deps.query('SELECT value FROM sync_meta WHERE key = ?', [ORPHAN_AUDIO_SWEPT_KEY]);
  if (done.length > 0) return null;

  const usedNow = async () => new Set((await deps.query(FILES_SQL)).map((r) => baseName(String(r.path))).filter((n) => n !== ''));
  // A recording the recorder still has to finish or offer is named in its state file.
  const recorder = deps.recorderState();
  const names = deps.list().filter((n) => !recorder.includes(n.replace(/\.[^.]+$/, '')));
  const used = await usedNow();
  const memos = (await deps.query(MEMOS_SQL)).map((r) => ({
    id: String(r.id),
    createdAt: Number(r.created_at),
    deleted: Number(r.deleted) === 1,
  }));

  const doomed = deletedMemoAudio(names, used, memos);
  // Read again right before deleting: a sync may have brought a memo back meanwhile.
  const stillUsed = doomed.length > 0 ? await usedNow() : used;
  let removed = 0;
  let failed = 0;
  for (const name of doomed) {
    if (stillUsed.has(name)) continue;
    try {
      deps.remove(name);
      removed += 1;
    } catch {
      failed += 1;
    }
  }
  // One that could not be deleted leaves the clean-up due for the next launch.
  if (failed === 0) {
    await deps.query("INSERT INTO sync_meta (key, value) VALUES (?, '1') ON CONFLICT(key) DO UPDATE SET value = excluded.value", [
      ORPHAN_AUDIO_SWEPT_KEY,
    ]);
  }
  return { removed, failed, unexplained: names.filter((n) => !used.has(n) && !doomed.includes(n)).length };
}
