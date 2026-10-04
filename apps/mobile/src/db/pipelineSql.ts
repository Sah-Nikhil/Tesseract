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
 * Parameters: title, summary, draft tags JSON, id.
 */
export const APPLY_MOLD_SQL =
  'UPDATE objects SET ' +
  "ai_title = CASE WHEN ai_enriched_by IS 'desktop' THEN ai_title ELSE ? END, " +
  "ai_summary = CASE WHEN ai_enriched_by IS 'desktop' THEN ai_summary ELSE ? END, " +
  "draft_tags = CASE WHEN ai_enriched_by IS 'desktop' THEN NULL ELSE ? END, " +
  "needs_push = CASE WHEN ai_enriched_by IS 'desktop' THEN needs_push ELSE 1 END, " +
  "ai_enriched_by = CASE WHEN ai_enriched_by IS 'desktop' THEN ai_enriched_by ELSE 'mobile_draft' END, " +
  // v0.26: the pipeline is finished for this row, so all of its bookkeeping goes —
  // including the error, which is cleared here and in `applyTranscript` and nowhere
  // else (ADR-0030 Part 2).
  'pending_pipeline = NULL, pipeline_error = NULL, pipeline_next_at = NULL, ' +
  'pipeline_started_at = NULL, pipeline_priority = NULL ' +
  'WHERE id = ?';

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
