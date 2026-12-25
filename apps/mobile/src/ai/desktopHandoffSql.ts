// The SQL of `desktopHandoff.ts`, with no native imports, so `scripts/lib/desktop-handoff.test.ts`
// can run it against a real SQLite engine.

/** A memo with no transcript, still waiting for this phone to decode or transcribe it (failed
 *  steps included). A memo that has text, whoever wrote it, is never touched. */
const WAITING_HERE =
  "type = 'voice_memo' AND deleted_at IS NULL AND transcript_by IS NULL AND content IS NULL " +
  "AND (pending_pipeline LIKE 'transcribe%' OR pending_pipeline LIKE 'decode%')";

/** Read before `HAND_TO_DESKTOP_SQL` clears them. */
export const HANDOFF_WAVS_SQL = `SELECT id, wav_path FROM objects WHERE ${WAITING_HERE} AND wav_path IS NOT NULL`;

/** The memo as `captureTranscription('desktop')` would have written it, and pushed again so the
 *  desktop hears of the mark. Param: now. */
export const HAND_TO_DESKTOP_SQL =
  "UPDATE objects SET transcript_by = 'desktop_pending', transcription_mode_at_capture = 'desktop', " +
  'pending_pipeline = NULL, wav_path = NULL, pipeline_error = NULL, pipeline_next_at = NULL, ' +
  'pipeline_started_at = NULL, pipeline_priority = NULL, needs_push = 1, modified_at = MAX(?, modified_at + 1) ' +
  `WHERE ${WAITING_HERE}`;
