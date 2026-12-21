// v0.30.6 — the SQL that decides whether the phone's drafting step still has work.
//
// It lives here, with no native imports, for the reason `searchQuery.ts` does:
// `queries.ts` imports op-sqlite and can't be loaded by a test. These strings can, and
// `scripts/lib/draft-superseded.test.ts` runs them against a real SQLite engine.
//
// The race they settle: `applyTranscript` marks the memo for push the moment Whisper
// finishes, so the desktop has the transcript within a sync and writes a title in
// seconds, while the phone's own draft of that title (Qwen3, 30–60 s on the CPU) is
// still queued or running. The desktop's title wins either way (v0.12 D5; the push
// guard in `commands/objects.rs` refuses a draft over a desktop title). So once
// `ai_enriched_by` says `desktop`, the phone's drafting step is finished work.

/**
 * A drafting step (`mold`, `mold:1`, `mold:failed`) whose title the desktop has
 * already written.
 *
 * **`IS`, not `=`.** `ai_enriched_by` is NULL on every memo nothing has enriched yet —
 * which is every memo in the queue — and `NULL = 'desktop'` is NULL, so
 * `NOT (… AND ai_enriched_by = 'desktop')` would be NULL too and drop every fresh memo
 * from the queue without a sound. `IS` compares NULL as a value.
 */
export const DRAFT_SUPERSEDED = "(pending_pipeline LIKE 'mold%' AND ai_enriched_by IS 'desktop')";

/**
 * v0.37 (review of 2026-12-09, B1): whether a WAV is also one of the memo's attachments — its
 * only audio, as for a recording rescued after an app kill or an orphan with no compressed
 * copy. Such a WAV is never deleted after a step (`releaseWav`), whatever the step: the
 * attachment points at the same file, and deleting it deletes the recording. Params: object id,
 * the WAV path twice.
 */
export const WAV_IS_MEMO_AUDIO_SQL =
  'SELECT 1 FROM attachments WHERE object_id = ? AND (local_path = ? OR file_path = ?) LIMIT 1';

/**
 * v0.37 (ADR-0058 2026-12-08 amendment): a transcript write's new version — one step past the
 * row's, never the wall clock. One step is enough for a stale push ack (`CLEAR_OBJECT_PUSH_SQL`,
 * keyed on the version it sent) to miss the newer words. The wall clock would make the phone's
 * push the newest write on the desktop's last-write-wins, and a desktop rename the user made
 * after the capture would be taken back by the phone's copy of the title; the desktop orders the
 * phone's transcript fields by this version instead (`objects.phone_transcript_at`, migration
 * 0027), so the words still arrive.
 */
export const NEXT_PHONE_VERSION = 'COALESCE(modified_at, 0) + 1';

/**
 * v0.37 (ADR-0058, 2026-12-08): "Keep this text" on an incomplete memo. The mark goes (the
 * push then carries no `transcriptBy`, which clears it on the desktop and lets it title the
 * memo), the WAV kept for a re-run is released (the caller deletes the file), and the step
 * moves on to drafting the title here, as after a complete run. Only a memo still marked.
 */
export const KEEP_PARTIAL_TRANSCRIPT_SQL =
  `UPDATE objects SET transcript_by = NULL, needs_push = 1, modified_at = ${NEXT_PHONE_VERSION}, ` +
  "pending_pipeline = 'mold', pipeline_error = NULL, pipeline_next_at = NULL, pipeline_started_at = NULL, " +
  "wav_path = NULL WHERE id = ? AND transcript_by IS 'mobile_partial'";

/**
 * ADR-0030 applied to mobile: a failed step records its next stage and WHY. v0.37 (review of
 * 2026-12-09, N-b): only while the row is still at the stage the step started from. A hand edit
 * made while the step ran ends it (`EDIT_TRANSCRIPT_SQL`), and the failure must not put a
 * retry, with its reason, back under the user's words. Params: stage, reason, next-at, id,
 * the stage the step started from.
 */
export const RECORD_PIPELINE_FAILURE_SQL =
  'UPDATE objects SET pending_pipeline = ?, pipeline_error = ?, pipeline_next_at = ?, ' +
  'pipeline_started_at = NULL WHERE id = ? AND pending_pipeline IS ?';

/**
 * v0.37 (review of 2026-12-09, N-a): the pull's `transcript_edited_at` — the desktop's
 * `transcriptVersion` when it served one (the version of a 'user' transcript's words, on
 * either device), else the local value (an older desktop serves none). Pushed back with the
 * next 'user' push, so a rename here after pulling a desktop edit carries that edit's version.
 */
export const PULL_TRANSCRIPT_EDITED_AT_SQL = 'COALESCE(excluded.transcript_edited_at, objects.transcript_edited_at)';

/** A phone transcribe step (queued, retrying or failed). */
const TRANSCRIBE_STEP = "(pending_pipeline LIKE 'transcribe%')";

/**
 * v0.37 (ADR-0058, 2026-12-08): the pull's `transcript_by`. An absent value keeps the local
 * one (an older desktop sends none, and no desktop replaces a draft with NULL), except the
 * Incomplete mark: the desktop clears it — auto-accept, or after this phone's "Keep this
 * text" — by serving NULL, and that must clear it here too.
 *
 * v0.37 (review of 2026-12-09, S4): and the mark is never adopted onto a memo that no longer
 * has it here. The desktop only ever echoes the phone's own mark; serving it for a memo this
 * phone has completed or kept means a desktop that cannot clear it (one older than the mark,
 * which stores `COALESCE(pushed, stored)`), and adopting it would show "Incomplete" on a
 * finished memo with no actions left.
 *
 * `desktopKnowsMark`: whether the desktop this pull came from serves `partialAcceptAfter`
 * (`api/client.ts` `partialMarkKnownNow`). Without it the mark is kept against a NULL.
 */
export function pullTranscriptBySql(desktopKnowsMark: boolean): string {
  return (
    // v0.37.1 round 12 (review of round 11, finding 5): transcript ownership is a voice memo's. A
    // row that is a note here still carries the `transcript_by` of the memo it once was; a memo
    // arriving over it takes the desktop's owner as served (none included), never that leftover,
    // as the desktop does (`KEEP_TRANSCRIPT` only from memo to memo).
    "CASE WHEN objects.type <> 'voice_memo' AND excluded.type = 'voice_memo' THEN excluded.transcript_by " +
    "WHEN excluded.transcript_by IS 'mobile_partial' AND objects.transcript_by IS NOT 'mobile_partial' " +
    'THEN objects.transcript_by ' +
    // v0.37 (review of 2026-12-09, F1): a NULL clears the mark only from a desktop that knows it
    // (`desktopTakesPartialMark`). An older desktop was never sent the mark (`pushedTranscriptBy`)
    // and serves NULL for every final transcript; read as "accepted", it ended the kept step and
    // deleted the re-run's WAV seconds after the first sync, with nobody choosing.
    (desktopKnowsMark ? "WHEN excluded.transcript_by IS NULL AND objects.transcript_by IS 'mobile_partial' THEN NULL " : '') +
    'ELSE COALESCE(excluded.transcript_by, objects.transcript_by) END'
  );
}

/** The pull's `transcript_by` from a desktop that knows the Incomplete mark. */
export const PULL_TRANSCRIPT_BY_SQL = pullTranscriptBySql(true);

/**
 * v0.37: a memo saved Incomplete here (terminal step, WAV kept) that is no longer marked: the
 * desktop cleared the mark (auto-accept, or its own transcript), or the user corrected the text
 * by hand on either device (`'user'`), whatever error the step last recorded (review of
 * 2026-12-09, S2). Its step is over and its WAV is released (`releaseWav`).
 */
const ACCEPTED_ELSEWHERE =
  "(transcript_by IS NOT 'mobile_partial' AND pending_pipeline = 'transcribe:failed' " +
  "AND COALESCE(content_text, '') <> '')";
export const ACCEPTED_ELSEWHERE_WAVS_SQL =
  `SELECT id, wav_path FROM objects WHERE ${ACCEPTED_ELSEWHERE} AND wav_path IS NOT NULL AND deleted_at IS NULL`;
export const SUPERSEDE_ACCEPTED_ELSEWHERE_SQL =
  'UPDATE objects SET pending_pipeline = NULL, wav_path = NULL, pipeline_error = NULL, ' +
  'pipeline_next_at = NULL, pipeline_started_at = NULL, pipeline_priority = NULL ' +
  `WHERE ${ACCEPTED_ELSEWHERE} AND deleted_at IS NULL`;

/**
 * v0.37 (review of 2026-12-08, finding 2): a transcript the phone's own transcribe step must
 * never write over — the user's (ADR-0049) or the desktop's. The desktop can transcribe a memo
 * whose phone step is still queued (its recovery picks up untranscribed memos with synced audio),
 * and a pull then lands `'desktop'` text under the queued step. `IN` is NULL-safe here: a NULL
 * `transcript_by` is not kept.
 */
export const TRANSCRIPT_KEPT = "(transcript_by IN ('user', 'desktop'))";

/**
 * v0.37: a speech step (`decode` / `transcribe`, failed ones included) on a memo the desktop has
 * already transcribed is not work: the phone's run could only lose to the desktop's text.
 * `SUPERSEDE_DESKTOP_TRANSCRIBED_SQL` ends those steps each pass, after the runner has deleted
 * their WAVs (`desktopTranscribedWavs`).
 */
export const DESKTOP_TRANSCRIBED =
  "(transcript_by IS 'desktop' AND (pending_pipeline LIKE 'transcribe%' OR pending_pipeline LIKE 'decode%'))";

/** The WAVs of `DESKTOP_TRANSCRIBED` rows, read before the rows are cleared. */
export const DESKTOP_TRANSCRIBED_WAVS_SQL =
  `SELECT id, wav_path FROM objects WHERE ${DESKTOP_TRANSCRIBED} AND wav_path IS NOT NULL AND deleted_at IS NULL`;

/** Ends every `DESKTOP_TRANSCRIBED` step: no stage, no WAV, no reason (the memo has its
 *  transcript). The desktop also titles a memo it transcribed, so nothing is drafted here. */
export const SUPERSEDE_DESKTOP_TRANSCRIBED_SQL =
  'UPDATE objects SET pending_pipeline = NULL, wav_path = NULL, pipeline_error = NULL, ' +
  'pipeline_next_at = NULL, pipeline_started_at = NULL, pipeline_priority = NULL ' +
  `WHERE ${DESKTOP_TRANSCRIBED} AND deleted_at IS NULL`;

/**
 * Finishes every superseded drafting step: the stage goes, and with it the phone's
 * draft tags and the queue bookkeeping. The title, summary and tags the desktop sent
 * are untouched.
 *
 * Clearing `pipeline_error` here keeps the rule that only success clears it: the step
 * existed to produce a title, and the memo has one.
 */
export const SUPERSEDE_DRAFTS_SQL =
  'UPDATE objects SET pending_pipeline = NULL, draft_tags = NULL, pipeline_error = NULL, ' +
  'pipeline_next_at = NULL, pipeline_started_at = NULL, pipeline_priority = NULL ' +
  `WHERE ${DRAFT_SUPERSEDED} AND deleted_at IS NULL`;

/**
 * D3 step 2 (mold): writes the phone's draft, unless the desktop's title landed while
 * the draft was running — then only the stage is cleared. SQLite evaluates every `SET`
 * expression against the row as it was before the UPDATE, so each CASE sees the
 * original `ai_enriched_by` even though the same statement also assigns it.
 *
 * Before v0.30.6 this overwrote a desktop title with the phone's draft on the phone,
 * and the desktop (which refuses the draft) never sent its own back, because nothing
 * on its side had changed.
 *
 * Parameters: title, summary, draft tags JSON, now, id.
 */
export const APPLY_MOLD_SQL =
  'UPDATE objects SET ' +
  "ai_title = CASE WHEN ai_enriched_by IS 'desktop' THEN ai_title ELSE ? END, " +
  "ai_summary = CASE WHEN ai_enriched_by IS 'desktop' THEN ai_summary ELSE ? END, " +
  "draft_tags = CASE WHEN ai_enriched_by IS 'desktop' THEN NULL ELSE ? END, " +
  "needs_push = CASE WHEN ai_enriched_by IS 'desktop' THEN needs_push ELSE 1 END, " +
  "modified_at = CASE WHEN ai_enriched_by IS 'desktop' THEN modified_at ELSE MAX(?, modified_at + 1) END, " +
  "ai_enriched_by = CASE WHEN ai_enriched_by IS 'desktop' THEN ai_enriched_by ELSE 'mobile_draft' END, " +
  // v0.26: the pipeline is finished for this row, so all of its bookkeeping goes —
  // including the error, which is cleared here and in `applyTranscript` and nowhere
  // else (ADR-0030 Part 2).
  'pending_pipeline = NULL, pipeline_error = NULL, pipeline_next_at = NULL, ' +
  'pipeline_started_at = NULL, pipeline_priority = NULL ' +
  'WHERE id = ?';

/**
 * D3 step 1 (transcribe): writes the phone's transcript and moves the memo on to
 * `mold` — **unless the memo's transcript is the user's** (v0.31.31, ADR-0049: "user
 * edits win over both, and nothing automatic may overwrite it"). A user edit made on
 * the desktop reaches the phone by the pull while this memo can still be queued here
 * (a long queue, a phone offline for hours); then only the step's bookkeeping moves on
 * and `content`, `content_text` and `transcript_by` keep the user's values. As in
 * `APPLY_MOLD_SQL`, every CASE sees the row as it was before the UPDATE.
 *
 * `IS`, not `=`: `transcript_by` is NULL on most memos (a final phone transcript).
 *
 * v0.37: the desktop's transcript is kept the same way (`TRANSCRIPT_KEPT`, review finding 2): a
 * Both-mode draft that finishes after the desktop's text was pulled never replaces it.
 *
 * Parameters: content JSON, content text, transcript_by (`'mobile_draft'` or NULL),
 * segments JSON (or NULL; v0.31.31, ADR-0054 — kept with the user's words as they are), id.
 * Returns one row, `applied` (1 = the phone's words were written), or none for a missing memo.
 */
export const APPLY_TRANSCRIPT_SQL =
  'UPDATE objects SET ' +
  `content = CASE WHEN ${TRANSCRIPT_KEPT} THEN content ELSE ? END, ` +
  `content_text = CASE WHEN ${TRANSCRIPT_KEPT} THEN content_text ELSE ? END, ` +
  `transcript_by = CASE WHEN ${TRANSCRIPT_KEPT} THEN transcript_by ELSE ? END, ` +
  `transcript_segments = CASE WHEN ${TRANSCRIPT_KEPT} THEN transcript_segments ELSE ? END, ` +
  // v0.37 (review finding 1): new words are a new version. `modified_at` moves past whatever it
  // was (as the desktop's own edit does), in the same statement as `needs_push`, so the ack of a
  // push that went up before this write (`CLEAR_OBJECT_PUSH_SQL`, keyed on the version it sent)
  // misses this row and the new words go next run. A kept transcript is not new words.
  `needs_push = CASE WHEN ${TRANSCRIPT_KEPT} THEN needs_push ELSE 1 END, ` +
  `modified_at = CASE WHEN ${TRANSCRIPT_KEPT} THEN modified_at ELSE ${NEXT_PHONE_VERSION} END, ` +
  "wav_path = NULL, pending_pipeline = 'mold', " +
  // v0.26 (ADR-0030 Part 2, ADR-0041): success is the ONLY thing that clears the
  // reason. Nothing else writes NULL to `pipeline_error` — not the retry, not the bulk
  // retry — so a memo that finally transcribes is the only way the message goes away.
  'pipeline_error = NULL, pipeline_next_at = NULL, pipeline_started_at = NULL ' +
  'WHERE id = ? ' +
  // v0.37 (review of 2026-12-10, B1): whether the phone's words landed, read from the row as
  // this statement left it, so nothing can change in between. A kept transcript still names its
  // owner ('user' / 'desktop'); a written one names the phone's (NULL or 'mobile_draft'); a memo
  // that is gone returns no row. Only `applied = 1` may prove the model that made the text.
  `RETURNING (CASE WHEN ${TRANSCRIPT_KEPT} THEN 0 ELSE 1 END) AS applied`;

/**
 * v0.37 (plan step 4, the user's decision of 2026-12-08): a Phone-mode transcript the engine cut
 * short (transcribe.cpp `partial`). Nothing will replace it, so it is saved with a mark rather
 * than as final: the words and lines are written (never over the user's edit) and pushed, the
 * WAV is kept (`wav_path` untouched) so the step can run again, and the step ends as a terminal
 * failure whose reason is the mark (`INCOMPLETE_TRANSCRIPT_REASON`, read by `memoBubbleView`).
 * The ordinary retry (`retryPipelineStage`) re-runs it; a complete run then applies
 * `APPLY_TRANSCRIPT_SQL`, which clears the reason. Not handed to the desktop
 * (`HAND_TO_DESKTOP_SQL` takes only untranscribed memos). The mark is `transcript_by =
 * 'mobile_partial'` (v0.37 review finding 3), not the reason; the reason only says what the
 * first stop was. Params: content, content_text, segments, reason, id.
 */
export const APPLY_INCOMPLETE_TRANSCRIPT_SQL =
  'UPDATE objects SET ' +
  `content = CASE WHEN ${TRANSCRIPT_KEPT} THEN content ELSE ? END, ` +
  `content_text = CASE WHEN ${TRANSCRIPT_KEPT} THEN content_text ELSE ? END, ` +
  `transcript_segments = CASE WHEN ${TRANSCRIPT_KEPT} THEN transcript_segments ELSE ? END, ` +
  // The completeness of the saved text, independent of the step's latest error (review
  // finding 3): a re-run that fails for another reason replaces `pipeline_error` but leaves
  // this, so the bubble still says the text is incomplete. Local only: `pushedTranscriptBy`
  // never sends it, and a pull keeps it (`COALESCE`) unless the desktop sends its own owner.
  `transcript_by = CASE WHEN ${TRANSCRIPT_KEPT} THEN transcript_by ELSE 'mobile_partial' END, ` +
  `needs_push = CASE WHEN ${TRANSCRIPT_KEPT} THEN needs_push ELSE 1 END, ` +
  `modified_at = CASE WHEN ${TRANSCRIPT_KEPT} THEN modified_at ELSE ${NEXT_PHONE_VERSION} END, ` +
  // A kept (user or desktop) transcript is the memo's text: the step is finished, as a complete
  // run would finish it, and the runner deletes the WAV (`applyIncompleteTranscript` says so).
  `pending_pipeline = CASE WHEN ${TRANSCRIPT_KEPT} THEN 'mold' ELSE 'transcribe:failed' END, ` +
  `pipeline_error = CASE WHEN ${TRANSCRIPT_KEPT} THEN NULL ELSE ? END, ` +
  `wav_path = CASE WHEN ${TRANSCRIPT_KEPT} THEN NULL ELSE wav_path END, ` +
  'pipeline_next_at = NULL, pipeline_started_at = NULL ' +
  'WHERE id = ?';

/**
 * v0.31.31 (1a, the user's decision): the user edits a memo's transcript on the phone.
 * Writes the words and nothing they named — never `title` — marks them the user's
 * (ADR-0049: nothing automatic writes over them on either device), clears the timings
 * (ADR-0054: no line can be trusted after an edit) and queues the push. `modified_at`
 * moves past whatever it was, so the desktop's last-write-wins takes the edit; there the
 * AI title and summary are made again from the new words.
 *
 * Only a live voice memo with a transcript; anything else is left untouched (0 rows).
 *
 * Parameters: content JSON, content text, now, now (the words' version), id.
 */
export const EDIT_TRANSCRIPT_SQL =
  "UPDATE objects SET content = ?, content_text = ?, content_format = 'tiptap', " +
  "transcript_by = 'user', transcript_segments = NULL, " +
  'modified_at = MAX(?, modified_at + 1), needs_push = 1, ' +
  // v0.37 (review of 2026-12-09, N-a): the words' own version, the same value as the new
  // `modified_at` (every SET reads the old row). It stays when a later rename or pin moves
  // `modified_at`, and is pushed as `transcriptVersion`.
  'transcript_edited_at = MAX(?, modified_at + 1), ' +
  // v0.37 (review of 2026-12-09, S2): the user's words end any transcribe step still held
  // here — an Incomplete memo's kept step (failed, or a re-run queued) included — so no
  // "Transcribe failed" appears under the corrected text. The WAV is released by the caller
  // (`setMemoTranscript` → `releaseWav`), never when it is the memo's only audio.
  `pending_pipeline = CASE WHEN ${TRANSCRIBE_STEP} THEN NULL ELSE pending_pipeline END, ` +
  `pipeline_error = CASE WHEN ${TRANSCRIBE_STEP} THEN NULL ELSE pipeline_error END, ` +
  `pipeline_next_at = CASE WHEN ${TRANSCRIBE_STEP} THEN NULL ELSE pipeline_next_at END, ` +
  `wav_path = CASE WHEN ${TRANSCRIBE_STEP} THEN NULL ELSE wav_path END ` +
  "WHERE id = ? AND type = 'voice_memo' AND deleted_at IS NULL " +
  "AND content IS NOT NULL AND TRIM(content) <> ''";

/**
 * v0.37.1 round 10 (review of round 10, finding 2): the phone's hand edit as one statement:
 * `EDIT_TRANSCRIPT_SQL` and the kept edit beside the original (`transcript_user_edit`, the memo
 * back to showing it), together. They were two writes, and a push read between them sent the new
 * words with the previous kept edit at the new version; the second write then moved no clock, so
 * the push's acknowledgement cleared `needs_push` and that pair stayed on the desktop.
 *
 * Parameters: the edit's words (paragraphs joined by "\n"), content JSON, content text, now,
 * now, id.
 */
export const EDIT_USER_TRANSCRIPT_SQL =
  'UPDATE objects SET transcript_user_edit = ?, transcript_view = NULL, ' +
  EDIT_TRANSCRIPT_SQL.slice('UPDATE objects SET '.length);

/** The Vault's tag names for an Object, as last pulled, joined with the unit separator
 *  (a tag name is normalised kebab-case and can't contain it). A correlated subselect
 *  like `BOOKMARK_COMMENT_COL`, and for the same reason not part of `OBJECT_COLS`. */
export const SYNCED_TAG_NAMES_COL =
  '(SELECT group_concat(t.name, char(31)) FROM object_tags ot JOIN tags t ON t.id = ot.tag_id ' +
  'WHERE ot.object_id = objects.id) AS synced_tag_names';

/** Splits `SYNCED_TAG_NAMES_COL`'s value; `group_concat` has no defined order. */
export function parseSyncedTagNames(raw: unknown): string[] {
  if (typeof raw !== 'string' || raw === '') return [];
  return raw
    .split('\u001f')
    .filter((n) => n.length > 0)
    .sort();
}

/**
 * v0.31: queues a shared voice note for the pipeline, once its audio is in place.
 *
 * The drain creates the capture unqueued and runs this only after the attachment row
 * exists. Created already queued, the capture sat in the queue for the length of the
 * file move with no attachment, and a pipeline pass running then (the app launched by
 * "Open in Tesseract" starts one while the drain is still going) failed it for good as
 * "no longer on this device" (phone, 2026-09-28: one of two voice notes shared at once).
 * A transaction would not close that gap: op-sqlite has one connection, and the
 * pipeline's reads on it see uncommitted rows.
 *
 * Idempotent for a drain killed at any line: it only queues a memo nothing has queued
 * or transcribed yet, so a re-run after the pipeline has started (or finished, or
 * failed) changes nothing.
 *
 * Parameters: stage, id.
 */
export const QUEUE_SHARED_CAPTURE_SQL =
  'UPDATE objects SET pending_pipeline = ? ' +
  'WHERE id = ? AND pending_pipeline IS NULL AND content IS NULL AND deleted_at IS NULL';

/**
 * v0.37 (one-tap setup, ADR-0050): a Both-mode memo whose languages no model on this phone
 * transcribes is handed to the desktop, exactly as if it had been captured in Desktop mode:
 * `transcript_by = 'desktop_pending'`, the speech stage dropped, pushed again with a new
 * `modified_at` so the desktop's upsert takes the mark and queues its own transcription
 * (`queue_desktop_transcript`). Only a memo the phone has not transcribed (no text, no owner)
 * still waiting on a speech step (`transcribe` / `decode`, any attempt) changes, so a late
 * hand-off can never touch a transcript. The WAV is left on disk (deleting it is not this
 * statement's business, and a later setup may still want it); `pipeline_error` is cleared because
 * nothing failed.
 *
 * Parameters: modified_at (now), id.
 */
export const HAND_TO_DESKTOP_SQL =
  "UPDATE objects SET transcript_by = 'desktop_pending', needs_push = 1, modified_at = MAX(?, modified_at + 1), " +
  'pending_pipeline = NULL, pipeline_error = NULL, pipeline_next_at = NULL, pipeline_started_at = NULL, ' +
  'pipeline_priority = NULL ' +
  "WHERE id = ? AND (pending_pipeline LIKE 'transcribe%' OR pending_pipeline LIKE 'decode%') " +
  "AND transcript_by IS NULL AND COALESCE(content_text, '') = '' AND deleted_at IS NULL";
