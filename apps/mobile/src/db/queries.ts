import type {
  Attachment,
  Collection,
  ObjectSource,
  ObjectType,
  Tag,
  TagCount,
  TesseractObject,
  TranscriptBy,
  TranscriptionMode,
  TranscriptSegment,
  TypeCount,
} from '@tesseract/shared';
import { paragraphsDoc } from '@tesseract/shared';
import type { DB, Scalar, Transaction } from '@op-engineering/op-sqlite';

import { groupTypeCounts } from './collectionCounts';
import {
  APPLY_MOLD_SQL,
  APPLY_TRANSCRIPT_SQL,
  DRAFT_SUPERSEDED,
  EDIT_TRANSCRIPT_SQL,
  QUEUE_SHARED_CAPTURE_SQL,
  SUPERSEDE_DRAFTS_SQL,
  SYNCED_TAG_NAMES_COL,
  parseSyncedTagNames,
} from './pipelineSql';
import { PENDING_ATTACHMENTS_SQL, PENDING_BREAKDOWN_SQL, PENDING_OBJECTS_SQL } from './pendingSql';
import { CLEAR_COMMENT_SQL, COMMENT_CLEARED_COL, DROP_SENT_CLEAR_SQL, SET_COMMENT_SQL } from './bookmarkCommentSql';
import { CLEAR_ATTACHMENT_PUSH_SQL, CLEAR_OBJECT_PUSH_SQL } from './pushSql';
import {
  DELETE_PHONE_COPY_SQL,
  GET_PHONE_COPY_SQL,
  LIST_PHONE_COPIES_SQL,
  LIST_PHONE_COPY_RESCUES_SQL,
  PHONE_COPY_RESCUE_KEY_PREFIX,
  PUT_PHONE_COPY_SQL,
  REACHABLE_NOTE_SQL,
  phoneCopyKey,
  phoneCopyKeyPrefix,
  phoneCopyRescueKey,
} from './phoneCopySql';
import {
  DELETE_PUSH_REFUSAL_SQL,
  GET_PUSH_REFUSAL_SQL,
  PUT_PUSH_REFUSAL_SQL,
  REFUSED_ROW_UNCHANGED_SQL,
  pushRefusalKey,
} from './pushRefusalSql';
import { noteWriteGate } from '../lib/note-session';
import {
  encodePhoneCopy,
  parsePhoneCopy,
  phoneCopyFor,
  withoutPart,
  type PhoneCopyPart,
  type StoredPhoneCopy,
} from '../lib/phone-copy';
import { encodePushRefusal, parsePushRefusal, type PushRefusal } from '../lib/push-refusal';
import {
  deleteObjectKeepingCopies,
  parsePhoneCopyRescue,
  rescuePhoneCopies,
  type PhoneCopyRescue,
  type SqlExec,
} from '../lib/phone-copy-rescue';
import { uuidv7 } from '../lib/uuid';
import { parseTranscriptionMode } from '../lib/transcription-mode';
import { flattenTiptap } from './flatten';
import { nowMs } from './index';
import { ftsMatchQuery, keywordSearchSql, orderByIds } from './searchQuery';
import { staleIds, supersededTags } from './syncDiff';
import { TAGS_WITH_COUNTS_SQL, tagMembersSql } from './tagSql';
import type { DeletedCapture } from '../lib/stream-entries';
import { desktopFinalisesDraft, wordsChanged } from '../lib/transcript-diff';
import { desktopTranscriptTiming } from '../ai/pipelineTimings';
import { recordTiming } from '../ai/timingLog';
import { parseSegmentsColumn, segmentsColumn } from '../lib/transcript-segments';

const OBJECT_COLS =
  'id, type, title, ai_title, ai_summary, content, source, created_at, modified_at, ' +
  'primary_collection_id, pinned, list_pinned, canvas_id, canvas_x, canvas_y, deleted_at, ' +
  'ai_enriched_by, needs_push, pending_pipeline, draft_tags, content_format, duration_ms, ' +
  // v0.26 (ADR-0041): why the last attempt failed, in words. Local-only like
  // `pending_pipeline` beside it, and carried on every object read for the same
  // reason that one is — the Stream bubble has to say what went wrong, and a bubble
  // that knows a memo failed but not why is the state this phase exists to end.
  'pipeline_error, ' +
  // v0.31.10 (ADR-0049): who wrote the transcript. Synced, unlike the column above.
  'transcript_by, ' +
  // v0.31.31 (ADR-0054): the transcript's Whisper segments (JSON), synced with it.
  'transcript_segments';

// v0.18.2: a link's comment lives in its own table, so it rides along as a
// correlated subselect on the queries that render or push one. Deliberately NOT
// part of OBJECT_COLS: that constant is comma-split to build OBJECT_COLS_QUALIFIED,
// which a subselect containing commas would shred.
const BOOKMARK_COMMENT_COL =
  '(SELECT b.comment FROM object_ext_bookmark b WHERE b.object_id = objects.id) AS bookmark_comment';

// Same list, `o.`-qualified — needed when joining against `fts_objects`, which
// shares column names (title/ai_title/ai_summary/content_text) with `objects`.
const OBJECT_COLS_QUALIFIED = OBJECT_COLS.split(', ')
  .map((c) => `o.${c}`)
  .join(', ');

function rowToObject(row: Record<string, Scalar>): TesseractObject & {
  needsPush: boolean;
  pendingPipeline: string | null;
  pipelineError: string | null;
  draftTags: string[] | null;
} {
  return {
    id: row.id as string,
    type: row.type as ObjectType,
    title: (row.title as string) ?? null,
    aiTitle: (row.ai_title as string) ?? null,
    aiSummary: (row.ai_summary as string) ?? null,
    content: (row.content as string) ?? null,
    source: row.source as ObjectSource,
    createdAt: row.created_at as number,
    modifiedAt: row.modified_at as number,
    primaryCollectionId: (row.primary_collection_id as string) ?? null,
    pinned: !!row.pinned,
    listPinned: !!row.list_pinned,
    canvasId: (row.canvas_id as string) ?? null,
    canvasX: (row.canvas_x as number) ?? null,
    canvasY: (row.canvas_y as number) ?? null,
    deletedAt: (row.deleted_at as number) ?? null,
    aiEnrichedBy: (row.ai_enriched_by as 'mobile_draft' | 'desktop' | null) ?? null,
    // v0.13, ADR-0016: defaults 'tiptap' at the column level, so pre-migration rows
    // (and any row written before a server pull ever set it) still resolve sanely.
    contentFormat: (row.content_format as 'tiptap' | 'markdown' | null) ?? 'tiptap',
    // v0.16.1: voice memos only; null everywhere else and on pre-migration rows.
    durationMs: (row.duration_ms as number) ?? null,
    // v0.31.10 (ADR-0049): NULL on every row from before migration 12, which is final.
    transcriptBy: (row.transcript_by as TranscriptBy | null) ?? null,
    // v0.31.31 (ADR-0054): null when none, or when the column doesn't parse.
    transcriptSegments: parseSegmentsColumn(row.transcript_segments),
    // v0.18.2: present only on the queries that select BOOKMARK_COMMENT_COL. Left
    // `undefined` (not null) elsewhere, matching the desktop's `skip_serializing_if`
    // semantics — "this payload says nothing about the comment", never "there is none".
    extBookmark:
      row.bookmark_comment === undefined
        ? undefined
        : { comment: (row.bookmark_comment as string) ?? null },
    needsPush: !!row.needs_push,
    // v0.12: local-only pipeline/draft state (§migrations.ts's Migration 3 note) —
    // never part of the cross-platform TesseractObject shape, same bolt-on pattern
    // as `needsPush` above.
    pendingPipeline: (row.pending_pipeline as string) ?? null,
    // v0.26 (ADR-0041): ADR-0030's rule, applied to the phone — a job that gives up
    // records the reason, and the app volunteers it. NULL on every row written
    // before migration 10, which the UI renders as "reason not recorded" rather
    // than as "no failure".
    pipelineError: (row.pipeline_error as string) ?? null,
    draftTags: row.draft_tags ? (JSON.parse(row.draft_tags as string) as string[]) : null,
  };
}

/** D6: Capture Stream — everything captured through this surface, newest first.
 * Return type includes v0.12's `pendingPipeline`/`draftTags` bolt-ons — CaptureBubble
 * reads both to render the transcribe→mold→filed lifecycle (D7) — plus the two
 * sync-stage flags (`needsPush` from the row itself, `attachmentPending` via the
 * EXISTS subquery) the per-bubble sync indicator derives its state from. */
export async function listCaptureStream(
  db: DB,
  limit = 200,
): Promise<
  Array<
    TesseractObject & {
      needsPush: boolean;
      pendingPipeline: string | null;
      pipelineError: string | null;
      draftTags: string[] | null;
      attachmentPending: boolean;
      syncedTags: string[];
    }
  >
> {
  const r = await db.execute(
    // v0.30.6: `SYNCED_TAG_NAMES_COL` — a desktop-enriched memo's bubble shows the
    // Vault's tags, not the phone's draft (`lib/memo-bubble.ts`).
    `SELECT ${OBJECT_COLS}, ${BOOKMARK_COMMENT_COL}, ${SYNCED_TAG_NAMES_COL}, ` +
      'EXISTS(SELECT 1 FROM attachments a WHERE a.object_id = objects.id AND a.needs_push = 1) AS attachment_pending ' +
      `FROM objects WHERE source = 'capture_stream' AND deleted_at IS NULL ` +
      'ORDER BY created_at DESC LIMIT ?',
    [limit],
  );
  return r.rows.map((row) => ({
    ...rowToObject(row),
    attachmentPending: !!row.attachment_pending,
    syncedTags: parseSyncedTagNames(row.synced_tag_names),
  }));
}

/** v0.20.1 (ADR-0027): the Stream's Deletion Markers for captures currently in the
 * desktop's Trash — soft-deleted, so the row is still here (`deleted_at` rides the
 * `?since=` pull as a plain field update, ADR-0014) and a restore on the desktop
 * simply makes it a live bubble again on the next pull.
 *
 * Three columns and no more, on purpose. `listCaptureStream` above deliberately
 * keeps its `deleted_at IS NULL` filter rather than widening to carry both states,
 * so a deleted capture's title, content, transcript and draft tags are never even
 * SELECTed — the renderer cannot leak what it was never handed. That is the
 * ADR-0027 rule ("a marker is not a preview") enforced at the query, not by
 * remembering to branch in the component. */
export async function listTrashedStreamCaptures(db: DB, limit = 200): Promise<DeletedCapture[]> {
  const r = await db.execute(
    `SELECT id, type, created_at FROM objects ` +
      `WHERE source = 'capture_stream' AND deleted_at IS NOT NULL ` +
      'ORDER BY created_at DESC LIMIT ?',
    [limit],
  );
  return r.rows.map((row) => ({
    id: row.id as string,
    type: row.type as ObjectType,
    createdAt: row.created_at as number,
    state: 'trashed' as const,
  }));
}

/** The Markers for captures the desktop has since purged for good — the `objects`
 * row is gone, so this is the only surviving trace of them on the phone. */
export async function listPurgedStreamCaptures(db: DB, limit = 200): Promise<DeletedCapture[]> {
  const r = await db.execute(
    'SELECT object_id, type, created_at FROM stream_tombstones ORDER BY created_at DESC LIMIT ?',
    [limit],
  );
  return r.rows.map((row) => ({
    id: row.object_id as string,
    type: row.type as ObjectType,
    createdAt: row.created_at as number,
    state: 'purged' as const,
  }));
}

/** Everything still waiting to reach the desktop (the Disconnect warning's count).
 * v0.31.1: a photo or memo waiting with its file counts once (`db/pendingSql.ts`). */
export async function countPendingPush(db: DB): Promise<number> {
  const r = await db.execute(`SELECT (${PENDING_OBJECTS_SQL}) + (${PENDING_ATTACHMENTS_SQL}) AS n`);
  return (r.rows[0]?.n as number) ?? 0;
}

/** The same backlog `countPendingPush` sums, split by what is actually stuck
 *  (v0.19.3). A queued row and a queued binary fail for different reasons — a
 *  large attachment on a slow link looks identical to a broken connection unless
 *  the two are reported apart. v0.31.1: an Object whose file is still waiting is
 *  counted as the file only (`db/pendingSql.ts`). */
export async function countPendingBreakdown(
  db: DB,
): Promise<{ objects: number; attachments: number }> {
  const r = await db.execute(PENDING_BREAKDOWN_SQL);
  return {
    objects: (r.rows[0]?.objects as number) ?? 0,
    attachments: (r.rows[0]?.attachments as number) ?? 0,
  };
}

export async function getObject(db: DB, id: string): Promise<TesseractObject | null> {
  const r = await db.execute(
    `SELECT ${OBJECT_COLS}, ${BOOKMARK_COMMENT_COL} FROM objects WHERE id = ?`,
    [id],
  );
  return r.rows[0] ? rowToObject(r.rows[0]) : null;
}

/** v0.35: the two facts a phone restore needs about a note (`lib/note-restore.ts`):
 *  the `modifiedAt` the desktop's LWW check compares, and whether a local edit is
 *  still waiting to be pushed. Null when the note is not on the phone. */
export async function getNoteSyncState(
  db: DB,
  id: string,
): Promise<{ modifiedAt: number; needsPush: boolean } | null> {
  const r = await db.execute('SELECT modified_at, needs_push FROM objects WHERE id = ?', [id]);
  const row = r.rows[0];
  return row ? { modifiedAt: row.modified_at as number, needsPush: row.needs_push === 1 } : null;
}

export async function listObjectsByType(db: DB, type: ObjectType, limit = 500): Promise<TesseractObject[]> {
  const r = await db.execute(
    `SELECT ${OBJECT_COLS} FROM objects WHERE type = ? AND deleted_at IS NULL ` +
      'ORDER BY list_pinned DESC, modified_at DESC LIMIT ?',
    [type, limit],
  );
  return r.rows.map(rowToObject);
}

/** Rows with local edits not yet pushed (D4's push half reads this). Return type
 * includes `draftTags` — the push loop (api/sync.ts) reads it for a mobile_draft row. */
export async function listPendingPush(
  db: DB,
): Promise<Array<TesseractObject & { draftTags: string[] | null; commentCleared: boolean }>> {
  // v0.31.17: `comment_cleared` is the marker `setBookmarkComment` leaves when the user
  // empties a link's comment, so the push can send an explicit clear.
  const r = await db.execute(
    `SELECT ${OBJECT_COLS}, ${BOOKMARK_COMMENT_COL}, ${COMMENT_CLEARED_COL} FROM objects WHERE needs_push = 1`,
  );
  return r.rows.map((row) => ({ ...rowToObject(row), commentCleared: row.comment_cleared === 1 }));
}

/**
 * A capture made on the phone (D6/D7) — text note, photo, or voice memo. Client
 * generates the UUIDv7 id (crypto.randomUUID via expo-crypto's polyfill isn't
 * UUIDv7, so the caller passes one in — see lib/uuid.ts). Sets `needs_push=1`;
 * the sync engine's push half does the actual `POST /objects`.
 */
export async function createCapture(
  db: DB,
  input: {
    id: string;
    type: ObjectType;
    title: string | null;
    content: string | null;
    // v0.12 §5.2: a voice memo's raw WAV (transcription input, transient) plus the
    // stage that immediately queues it for the pipeline runner. Both optional —
    // note/image captures never set them.
    wavPath?: string;
    pendingPipeline?: string;
    // v0.18.2: a link capture's comment — the words typed around the URL. Written
    // to `object_ext_bookmark` after the row, and pushed as `IncomingObject.comment`.
    comment?: string | null;
    // v0.16.1: recorded length, voice memos only. Unlike wavPath/pendingPipeline
    // above this one IS pushed (it's a real cross-platform field, not local state).
    durationMs?: number;
    // v0.31: when the capture was made, if not now. A share spooled while the app was
    // closed drains later, and the Stream orders by `created_at`, so it takes the
    // moment it was shared. `modified_at` stays now: it is the sync's clock.
    createdAt?: number;
    // v0.31.11 (ADR-0050): a voice memo captured in `desktop` mode. The phone queues no
    // pipeline stage for it and the push tells the desktop to transcribe it
    // (`captureTranscription` in `lib/transcription-mode.ts` decides).
    transcriptBy?: 'desktop_pending';
    // v0.31.20 (ADR-0050): the transcription mode in force when this memo was captured, so
    // the transcribe step decides from it and not from the setting as it stands by then.
    // Mobile-local: never pushed.
    transcriptionModeAtCapture?: TranscriptionMode;
  },
): Promise<void> {
  const now = nowMs();
  const contentText = flattenTiptap(input.content);
  await db.execute(
    `INSERT INTO objects (id, type, title, content, source, created_at, modified_at, needs_push, content_text, wav_path, pending_pipeline, duration_ms, transcript_by, transcription_mode_at_capture) ` +
      'VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?)',
    [
      input.id,
      input.type,
      input.title,
      input.content,
      'capture_stream',
      input.createdAt ?? now,
      now,
      contentText,
      input.wavPath ?? null,
      input.pendingPipeline ?? null,
      input.durationMs ?? null,
      input.transcriptBy ?? null,
      input.transcriptionModeAtCapture ?? null,
    ],
  );
  if (input.comment) {
    await setBookmarkComment(db, input.id, input.comment);
  }
}

/**
 * v0.18.2: write (or clear, with `null`) a link's comment, and flag the row for
 * push. Mirrors desktop's `set_bookmark_comment_core`: blank deletes the row rather
 * than storing `''`, so "has a comment" is one condition on both sides.
 *
 * `needs_push=1` on the parent `objects` row is what actually carries it — the sync
 * push sends the comment as a field of the object payload, so the ext table has no
 * dirty flag of its own (same as `object_tags`).
 */
export async function setBookmarkComment(
  db: DB,
  id: string,
  comment: string | null,
): Promise<void> {
  // v0.35 (ADR-0055 amendment 2): every local writer of a row goes through the note
  // write gate; refused with `NoteRestoringError` while a phone restore holds it.
  return noteWriteGate.localWrite(id, () => setBookmarkCommentNow(db, id, comment));
}

async function setBookmarkCommentNow(db: DB, id: string, comment: string | null): Promise<void> {
  const trimmed = comment?.trim();
  if (trimmed) {
    await db.execute(SET_COMMENT_SQL, [id, trimmed]);
  } else {
    // v0.31.17: a NULL row, not no row, until the clear is pushed: it is how the push
    // tells "the user emptied this" (send `comment: ''`) from "never had one" (send
    // nothing). `clearNeedsPush` drops it once sent; reads see NULL either way.
    await db.execute(CLEAR_COMMENT_SQL, [id]);
  }
  await db.execute('UPDATE objects SET modified_at = ?, needs_push = 1 WHERE id = ?', [nowMs(), id]);
}

/** D11: title/content edits from the Notes tab. Always sets `needs_push=1`. */
export async function patchLocalObject(
  db: DB,
  id: string,
  patch: { title?: string | null; content?: string | null },
): Promise<void> {
  // v0.35 (ADR-0055 amendment 2): the note screen's body and title saves and the list
  // rename all land here, so this is where the note write gate stands. Refused with
  // `NoteRestoringError` while a phone restore holds the note; a write already running
  // when the restore starts finishes first (`hold` waits for it).
  return noteWriteGate.localWrite(id, () => patchLocalObjectNow(db, id, patch));
}

async function patchLocalObjectNow(
  db: DB,
  id: string,
  patch: { title?: string | null; content?: string | null },
): Promise<void> {
  const now = nowMs();
  if (patch.title !== undefined) {
    await db.execute('UPDATE objects SET title = ? WHERE id = ?', [patch.title, id]);
  }
  if (patch.content !== undefined) {
    const contentText = flattenTiptap(patch.content);
    await db.execute('UPDATE objects SET content = ?, content_text = ? WHERE id = ?', [
      patch.content,
      contentText,
      id,
    ]);
  }
  await db.execute('UPDATE objects SET modified_at = ?, needs_push = 1 WHERE id = ?', [now, id]);
}

/**
 * D4 pull half: upsert a row pulled from `GET /objects`. Rows with local unpushed
 * edits (`needs_push=1`) are skipped — the local edit wins until it's pushed
 * (push-first ordering in the sync engine makes this rare, D4).
 *
 * v0.15 Part A2: also reconciles per-object `object_tags`/`object_ext_task`/
 * `object_ext_contact` rows when the pulled payload carries them (`GET /objects`'s
 * enriched pull payload — see `list_since_core` on the desktop side). A response
 * that never carries these fields (the PATCH-409/POST-409 `current` row — those
 * come from `fetch_one`, not the enriched pull) leaves them `undefined`, which is
 * a plain "nothing to reconcile" no-op here, not an error — never treat `undefined`
 * as "the object now has zero tags."
 *
 * v0.31.1: returns true when the row's Collection wasn't on the phone, so its
 * membership was dropped (see below). The pull uses that to fetch the row again once
 * the Collection is here (`api/sync.ts`, `REPULL_KEY`).
 */
export async function upsertFromServer(
  db: DB,
  obj: TesseractObject,
  knownTagIds?: ReadonlySet<string>,
): Promise<boolean> {
  const existing = await db.execute('SELECT needs_push, transcript_by, content_text FROM objects WHERE id = ?', [
    obj.id,
  ]);
  const local = existing.rows[0];
  if (local && local.needs_push === 1) {
    return false;
  }
  const contentText = flattenTiptap(obj.content);

  // Everything below is ONE transaction. Un-transacted, this function was ~10
  // separate auto-commits per object — the row, its tag delete, two statements per
  // tag, the ext rows — against a page carrying up to 500 objects. The write set is
  // unchanged; only the number of commits is.
  //
  // Deliberately per-OBJECT, not per-page. The pull tolerates partial failure by
  // design so the cursor can always advance (see the tag note below); a page-wide
  // transaction would roll back 499 good rows for one bad one and hand back the
  // wedge this granularity exists to prevent.
  let dropped = false;
  await db.transaction(async (tx) => {
    dropped = await upsertFromServerInTx(tx, obj, contentText, knownTagIds);
  });

  // v0.31.10 (ADR-0049): the desktop's full-window transcript has just replaced this
  // phone's short-window draft. Quietly, but Diagnostics says how many words it
  // changed, so how often a draft was wrong stays measurable. After the commit, so a
  // rolled-back write records nothing; best-effort, like every timing record.
  if (local && desktopFinalisesDraft(local.transcript_by as TranscriptBy | null, obj.transcriptBy)) {
    recordTiming(
      desktopTranscriptTiming(obj.id, wordsChanged((local.content_text as string) ?? null, contentText), nowMs()),
    );
  }
  return dropped;
}

/**
 * v0.35 (final review F2/F3): write a phone restore's answer through the pull's own
 * write (`upsertFromServerInTx`), and say truthfully whether it was written.
 *
 * `upsertFromServer` checks `needs_push` with one statement and writes in a later
 * transaction, and returns a Collection-repair flag, not "written". Here the check and
 * the write share one transaction, and the row is read back afterwards with the same
 * columns `getObject` reads (mobile-only fields included), so the caller can seed the
 * note's query cache from what the database really holds. `written` is true only when
 * that read-back matches the answer's `modifiedAt` and content and has nothing to push.
 * A failed read-back after a committed write reports `local: null`.
 */
export async function applyRestoredNote(
  db: DB,
  obj: TesseractObject,
): Promise<{ written: boolean; local: TesseractObject | null }> {
  let skipped = false;
  await db.transaction(async (tx) => {
    const r = await tx.execute('SELECT needs_push FROM objects WHERE id = ?', [obj.id]);
    if (r.rows[0]?.needs_push === 1) {
      skipped = true;
      return;
    }
    await upsertFromServerInTx(tx, obj, flattenTiptap(obj.content));
  });
  let local: (TesseractObject & { needsPush: boolean }) | null;
  try {
    const r = await db.execute(`SELECT ${OBJECT_COLS}, ${BOOKMARK_COMMENT_COL} FROM objects WHERE id = ?`, [obj.id]);
    local = r.rows[0] ? rowToObject(r.rows[0]) : null;
  } catch {
    return { written: !skipped, local: null };
  }
  const matches =
    !!local && !local.needsPush && local.modifiedAt === obj.modifiedAt && local.content === obj.content;
  return { written: !skipped && matches, local };
}

/**
 * v0.35 round 10: take the desktop's row over a phone row whose push the desktop refused
 * (the user chose "Take the desktop's version" in History). Unlike every other server
 * write, this one replaces a row with `needs_push = 1`.
 *
 * Round 11: the phone's title and body, where they differ from the desktop's, are kept as
 * a phone copy (`lib/phone-copy.ts`, a `sync_meta` row) **in the same transaction** as the
 * write that replaces them, so no process death can leave the phone's text overwritten
 * with no copy, and the note screen offers it whether or not the phone can edit the
 * desktop's version. Throws (nothing committed, nothing copied) when the transaction
 * fails. Runs inside a restore-style hold, with the note's editor closed
 * (`lib/take-desktop-row.ts`). `local` is the row read back afterwards, or null when that
 * read failed.
 */
export async function applyDesktopRowOverPending(
  db: DB,
  obj: TesseractObject,
  setAsideAt: number = nowMs(),
): Promise<{ local: TesseractObject | null; copied: boolean }> {
  let copied = false;
  await db.transaction(async (tx) => {
    const r = await tx.execute('SELECT title, content, content_format FROM objects WHERE id = ?', [obj.id]);
    const row = r.rows[0];
    if (row) {
      const copy = phoneCopyFor(
        {
          title: (row.title as string | null | undefined) ?? null,
          content: (row.content as string | null | undefined) ?? null,
          contentFormat: (row.content_format as string | null | undefined) ?? null,
        },
        obj,
        setAsideAt,
      );
      if (copy) {
        await tx.execute(PUT_PHONE_COPY_SQL, [phoneCopyKey(obj.id, setAsideAt), encodePhoneCopy(copy)]);
        copied = true;
      }
    }
    await upsertFromServerInTx(tx, obj, flattenTiptap(obj.content));
    // Round 12: the conflict this resolves is over; the note screen stops pointing to History.
    await tx.execute(DELETE_PUSH_REFUSAL_SQL, [pushRefusalKey(obj.id)]);
  });
  try {
    const r = await db.execute(`SELECT ${OBJECT_COLS}, ${BOOKMARK_COMMENT_COL} FROM objects WHERE id = ?`, [obj.id]);
    return { local: r.rows[0] ? rowToObject(r.rows[0]) : null, copied };
  } catch {
    return { local: null, copied };
  }
}

/** v0.35 round 11: a note's phone copies, newest first (`lib/phone-copy.ts`). A value that
 *  no longer parses is left in place and skipped, never deleted unseen. */
export async function listPhoneCopies(db: DB, noteId: string): Promise<StoredPhoneCopy[]> {
  const prefix = phoneCopyKeyPrefix(noteId);
  const r = await db.execute(LIST_PHONE_COPIES_SQL, [prefix.length, prefix]);
  const out: StoredPhoneCopy[] = [];
  for (const row of r.rows) {
    const copy = parsePhoneCopy(row.value);
    if (copy) out.push({ key: row.key as string, copy });
  }
  return out;
}

/**
 * v0.35 round 11: one part of a phone copy was used (its save succeeded) or the whole copy
 * was discarded (`part` null). Read and written in one transaction, so two parts used one
 * after the other can't bring back the first.
 *
 * Round 13: false (nothing removed) when a part was "used" on a note that is no longer on
 * the phone: a save into a row that is gone writes nothing (`patchLocalObject` updates no
 * row), so the copy is all that holds that text. True when the copy is already gone (it
 * became a note of its own, `lib/phone-copy-rescue.ts`): nothing is left to remove.
 */
export async function removePhoneCopyPart(
  db: DB,
  noteId: string,
  key: string,
  part: PhoneCopyPart | null,
): Promise<boolean> {
  let removed = true;
  await db.transaction(async (tx) => {
    if (part === null) {
      await tx.execute(DELETE_PHONE_COPY_SQL, [key]);
      return;
    }
    const r = await tx.execute(GET_PHONE_COPY_SQL, [key]);
    const copy = parsePhoneCopy(r.rows[0]?.value);
    if (!copy) return;
    const owner = await tx.execute('SELECT 1 FROM objects WHERE id = ?', [noteId]);
    if (owner.rows.length === 0) {
      removed = false;
      return;
    }
    const next = withoutPart(copy, part);
    if (next) await tx.execute(PUT_PHONE_COPY_SQL, [key, encodePhoneCopy(next)]);
    else await tx.execute(DELETE_PHONE_COPY_SQL, [key]);
  });
  return removed;
}

function execIn(tx: { execute: DB['execute'] }): SqlExec {
  return (sql, params) => tx.execute(sql, params);
}

/**
 * v0.35 round 13: phone copies whose note is no longer on the phone become notes of their
 * own (`lib/phone-copy-rescue.ts`): every such copy, or only `noteId`'s. One transaction;
 * the note's absence is read inside it. Run at the end of each sync's tombstone step (for
 * a copy a build before round 13 orphaned) and from a missing note's screen. Returns the
 * new notes' ids.
 */
export async function rescueOrphanPhoneCopies(db: DB, noteId?: string): Promise<string[]> {
  let made: string[] = [];
  await db.transaction(async (tx) => {
    const exec = execIn(tx);
    const opts = { reason: 'deleted' as const, now: nowMs(), newId: uuidv7 };
    if (noteId === undefined) {
      made = await rescuePhoneCopies(exec, { kind: 'orphans' }, opts);
      return;
    }
    // v0.36 review: a note in the desktop's Trash counts as gone here too.
    const owner = await tx.execute(REACHABLE_NOTE_SQL, [noteId]);
    if (owner.rows.length > 0) return;
    made = await rescuePhoneCopies(exec, { kind: 'note', noteId }, opts);
  });
  return made;
}

/** v0.35 round 13: the marker of a note a phone copy became, or null. */
export async function getPhoneCopyRescue(db: DB, noteId: string): Promise<PhoneCopyRescue | null> {
  const r = await db.execute(GET_PHONE_COPY_SQL, [phoneCopyRescueKey(noteId)]);
  return parsePhoneCopyRescue(r.rows[0]?.value);
}

/** v0.35 round 13: the user read the rescued note's strip and dismissed it. */
export async function dismissPhoneCopyRescue(db: DB, noteId: string): Promise<void> {
  await db.execute(DELETE_PHONE_COPY_SQL, [phoneCopyRescueKey(noteId)]);
}

/**
 * v0.35 round 13: what a note that is no longer on the phone left behind: the notes its
 * phone copies became (while they are still on the phone), and copies not yet turned
 * into notes.
 */
export async function missingNoteLeftovers(
  db: DB,
  noteId: string,
): Promise<{ rescued: { id: string; title: string | null }[]; leftover: number }> {
  const markers = await db.execute(LIST_PHONE_COPY_RESCUES_SQL, [
    PHONE_COPY_RESCUE_KEY_PREFIX.length,
    PHONE_COPY_RESCUE_KEY_PREFIX,
  ]);
  const rescued: { id: string; title: string | null }[] = [];
  for (const row of markers.rows) {
    const marker = parsePhoneCopyRescue(row.value);
    if (!marker || marker.fromNoteId !== noteId) continue;
    const id = String(row.key).slice(PHONE_COPY_RESCUE_KEY_PREFIX.length);
    const r = await db.execute('SELECT title FROM objects WHERE id = ?', [id]);
    const note = r.rows[0];
    if (note) rescued.push({ id, title: (note.title as string | null | undefined) ?? null });
  }
  return { rescued, leftover: (await listPhoneCopies(db, noteId)).length };
}

async function upsertFromServerInTx(
  tx: Transaction,
  obj: TesseractObject,
  contentText: string | null,
  knownTagIds?: ReadonlySet<string>,
): Promise<boolean> {
  // v0.15 Part A: defensive against a same-pull-page race — Part A's reorder runs
  // `replaceCollections` before any object pull, so the referenced collection
  // should already exist locally; if it's still somehow absent, null the FK
  // column instead of letting op-sqlite's FK constraint abort the whole sync. See
  // docs/records/KNOWN_ISSUES.md §v0.15 — this was the mobile FK crash's root cause.
  //
  // v0.31.1: "the next cycle repairs it" was not true. The next cycle only re-sends
  // rows past the cursor, so an Object that isn't edited again stayed Unfiled for
  // good: a freshly paired phone's folders held only what the desktop had touched
  // since the pairing. The caller now re-pulls from here (`api/sync.ts`).
  let primaryCollectionId = obj.primaryCollectionId;
  let dropped = false;
  if (primaryCollectionId != null) {
    const coll = await tx.execute('SELECT 1 FROM collections WHERE id = ?', [primaryCollectionId]);
    if (coll.rows.length === 0) {
      primaryCollectionId = null;
      dropped = true;
    }
  }

  // Explicit column list rather than interpolating OBJECT_COLS (which also carries
  // v0.12's local-only pending_pipeline/draft_tags, and v0.26's pipeline_error) — a
  // server pull must never touch mobile-local pipeline state, so those columns are
  // deliberately absent from both the INSERT and the ON CONFLICT UPDATE below (left
  // as whatever they already are locally; default NULL on a genuinely first-seen
  // row).
  //
  // **This is why OBJECT_COLS must never be interpolated into a write.** It is a
  // read list and it grows: v0.26 added `pipeline_error` to it, and had that string
  // been spliced in here the pull would have blanked the reason a memo failed on
  // every cycle — silently, and only on rows the desktop happened to send back.
  await tx.execute(
    `INSERT INTO objects (
        id, type, title, ai_title, ai_summary, content, source, created_at, modified_at,
        primary_collection_id, pinned, list_pinned, canvas_id, canvas_x, canvas_y, deleted_at,
        ai_enriched_by, needs_push, content_text, content_format, duration_ms, transcript_by,
        transcript_segments
      ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) ` +
      'ON CONFLICT(id) DO UPDATE SET ' +
      'type=excluded.type, title=excluded.title, ai_title=excluded.ai_title, ai_summary=excluded.ai_summary, ' +
      'content=excluded.content, source=excluded.source, created_at=excluded.created_at, ' +
      'modified_at=excluded.modified_at, primary_collection_id=excluded.primary_collection_id, ' +
      'pinned=excluded.pinned, list_pinned=excluded.list_pinned, canvas_id=excluded.canvas_id, ' +
      'canvas_x=excluded.canvas_x, canvas_y=excluded.canvas_y, deleted_at=excluded.deleted_at, ' +
      'ai_enriched_by=excluded.ai_enriched_by, needs_push=0, content_text=excluded.content_text, ' +
      // COALESCE, not a plain overwrite: a pull that predates the desktop having
      // `duration_ms` (or any row the desktop hasn't been told about) must not blank
      // the local value. v0.31.12: the phone is no longer its only writer. A shared
      // voice note captured in `desktop` mode has none here (no `decode` step), the
      // desktop fills it from its own decode (`fill_missing_duration`), and this is
      // where it arrives. The desktop never replaces a length the phone pushed.
      'content_format=excluded.content_format, duration_ms=COALESCE(excluded.duration_ms, objects.duration_ms), ' +
      // v0.31.10 (ADR-0049): COALESCE for the same reason. An older desktop never
      // sends `transcriptBy`, and by the contract no desktop replaces a draft with
      // NULL, so a missing value keeps the local one (a draft stays labelled).
      'transcript_by=COALESCE(excluded.transcript_by, objects.transcript_by), ' +
      // v0.31.31 (ADR-0054): taken when the desktop sent the field (null clears: an edit,
      // or other words); an older desktop sends none, and the phone's own stay.
      'transcript_segments=CASE WHEN ? THEN excluded.transcript_segments ELSE objects.transcript_segments END',
    [
      obj.id,
      obj.type,
      obj.title,
      obj.aiTitle,
      obj.aiSummary,
      obj.content,
      obj.source,
      obj.createdAt,
      obj.modifiedAt,
      primaryCollectionId,
      obj.pinned ? 1 : 0,
      obj.listPinned ? 1 : 0,
      obj.canvasId,
      obj.canvasX,
      obj.canvasY,
      obj.deletedAt,
      obj.aiEnrichedBy,
      0,
      contentText,
      obj.contentFormat,
      obj.durationMs ?? null,
      obj.transcriptBy ?? null,
      segmentsColumn(obj.transcriptSegments),
      obj.transcriptSegments !== undefined ? 1 : 0,
    ],
  );

  // v0.15 Part A2: tag membership — targeted per-object delete+reinsert, NOT the
  // wholesale `replaceTags` cascade risk (that only touches the `tags` vocabulary
  // table). The tag ids themselves should already exist locally by this point —
  // Part A's reorder runs `replaceTags` before any object pull in the same cycle.
  //
  // v0.20: "should", not "must". If `replaceTags` failed this cycle its error is
  // caught into the run's `errors[]` and the pull continues regardless, so an
  // unknown tag id can still arrive here — and `INSERT OR IGNORE` does **not**
  // suppress a foreign-key violation (SQLite: IGNORE behaves as ABORT for FK
  // constraints), so it threw out of `runSyncInner` before the cursor commit and
  // wedged every later sync. Skipping the link is the same defensive shape as the
  // `primary_collection_id` guard above: the next cycle repairs it once the
  // vocabulary genuinely lands. A pull must always be able to advance the cursor.
  //
  // `knownTagIds`, when the caller supplies it, is that same existence check read
  // once for a whole pull instead of once per tag — `loadKnownTagIds` below. It is
  // optional because the 409-conflict callers (`pushObject`/`patchObject` handing
  // back `e.current`) run before the vocabulary is pulled and have no set to give;
  // they keep the per-tag SELECT, which is the identical predicate.
  if (obj.tags !== undefined) {
    await tx.execute('DELETE FROM object_tags WHERE object_id = ?', [obj.id]);
    for (const tag of obj.tags) {
      // v0.31.1: a skipped link is a dropped one too — re-pulled like a membership.
      if (knownTagIds !== undefined) {
        if (!knownTagIds.has(tag.id)) {
          dropped = true;
          continue;
        }
      } else {
        const known = await tx.execute('SELECT 1 FROM tags WHERE id = ?', [tag.id]);
        if (known.rows.length === 0) {
          dropped = true;
          continue;
        }
      }
      await tx.execute('INSERT OR IGNORE INTO object_tags (object_id, tag_id) VALUES (?, ?)', [obj.id, tag.id]);
    }
  }
  if (obj.extTask) {
    await tx.execute(
      'INSERT INTO object_ext_task (object_id, status, due_date) VALUES (?, ?, ?) ' +
        'ON CONFLICT(object_id) DO UPDATE SET status = excluded.status, due_date = excluded.due_date',
      [obj.id, obj.extTask.status, obj.extTask.dueDate],
    );
  }
  // v0.18.2: `undefined` means the payload said nothing (the PATCH/POST-409
  // `current` row comes from `fetch_one`, which does carry it — but a pre-v0.18.2
  // desktop never will). `null` inside the object DOES mean "cleared", so the two
  // cases are deliberately distinguished rather than collapsed to a falsy check.
  if (obj.extBookmark !== undefined && obj.extBookmark !== null) {
    if (obj.extBookmark.comment) {
      await tx.execute(
        'INSERT INTO object_ext_bookmark (object_id, comment) VALUES (?, ?) ' +
          'ON CONFLICT(object_id) DO UPDATE SET comment = excluded.comment',
        [obj.id, obj.extBookmark.comment],
      );
    } else {
      await tx.execute('DELETE FROM object_ext_bookmark WHERE object_id = ?', [obj.id]);
    }
  }
  if (obj.extContact) {
    await tx.execute(
      'INSERT INTO object_ext_contact (object_id, email, phone, handle) VALUES (?, ?, ?, ?) ' +
        'ON CONFLICT(object_id) DO UPDATE SET email = excluded.email, phone = excluded.phone, handle = excluded.handle',
      [obj.id, obj.extContact.email, obj.extContact.phone, obj.extContact.handle],
    );
  }
  return dropped;
}

/**
 * The local tag vocabulary as an id set, for `upsertFromServer`'s `knownTagIds`.
 * Read once per pull, immediately after `replaceTags` has landed this cycle's
 * vocabulary — nothing between that point and the end of the pull creates a tag,
 * so a snapshot is as accurate as the per-tag SELECT it replaces.
 *
 * The predicate it stands in for is load-bearing, not an optimisation: `INSERT OR
 * IGNORE` does **not** suppress a foreign-key violation, so linking an object to a
 * tag id this phone hasn't got throws out of the pull before the cursor commits and
 * wedges every later sync (docs/records/KNOWN_ISSUES.md § "Mobile sync wedged permanently on a
 * re-created tag id"). Skipping the link is what lets the next cycle repair it.
 */
export async function loadKnownTagIds(db: DB): Promise<Set<string>> {
  const r = await db.execute('SELECT id FROM tags');
  const ids = new Set<string>();
  for (const row of r.rows) {
    ids.add(row.id as string);
  }
  return ids;
}

// v0.26 (ADR-0041) D3: the one ordering expression for the transcription queue, and
// `lib/queue-reorder.ts`'s `sortQueue` must stay equal to it — the screen sorts in
// JS what this sorts in SQL, and a disagreement shows up as a row that jumps when
// the list refetches.
//
// `pipeline_priority` is NULL for every row until something is dragged, so
// COALESCE collapses to `created_at ASC`: exactly the order this query has always
// used, and exactly the order the Capture Stream shows. A pinned priority is in the
// same units (epoch ms), so a dragged row can land anywhere in that sequence
// including below rows that were never touched.
const PIPELINE_ORDER = 'ORDER BY COALESCE(pipeline_priority, created_at) ASC, created_at ASC';

/** v0.12 §5.2: rows with a pipeline stage still pending (transcribe/mold) — the
 * queue processes one memo at a time (D3's serial discipline). Excludes the
 * terminal `:failed` marker (D8) — those wait for an explicit manual retry
 * (`retryPipelineStage`, or v0.26's `retryAllStuckPipeline`) rather than being
 * picked up by the automatic scan.
 *
 * v0.26: two changes, and both are about not spinning. The order is now D3's
 * (above), and a row inside its backoff window is skipped rather than retried —
 * without that predicate the `for(;;)` in `pipeline.ts` would simply re-select the
 * row it just failed and burn the whole auto-retry budget in under a second, which
 * is fault 2 of the three this phase fixes. */
export async function listPendingPipeline(
  db: DB,
  now: number = nowMs(),
): Promise<
  {
    id: string;
    stage: string;
    wavPath: string | null;
    durationMs: number | null;
    modeAtCapture: TranscriptionMode;
  }[]
> {
  const r = await db.execute(
    `SELECT id, pending_pipeline, wav_path, duration_ms, transcription_mode_at_capture FROM objects WHERE pending_pipeline IS NOT NULL ` +
      `AND pending_pipeline NOT LIKE '%:failed' AND deleted_at IS NULL ` +
      // v0.30.6: a draft the desktop has already titled is not work.
      `AND NOT ${DRAFT_SUPERSEDED} ` +
      `AND (pipeline_next_at IS NULL OR pipeline_next_at <= ?) ${PIPELINE_ORDER}`,
    [now],
  );
  return r.rows.map((row) => ({
    id: row.id as string,
    stage: row.pending_pipeline as string,
    wavPath: (row.wav_path as string) ?? null,
    // v0.31.1: sizes the step's deadline (`stepDeadlineMs`).
    durationMs: (row.duration_ms as number) ?? null,
    // v0.31.20 (ADR-0050): the mode when the memo was captured, not the mode now. NULL
    // (a row from before the column) reads as `both`, the safe direction.
    modeAtCapture: parseTranscriptionMode(row.transcription_mode_at_capture),
  }));
}

/** v0.26: the earliest time a backed-off row becomes workable again, or null if
 * nothing is waiting. The drain uses it to sleep rather than return: it is holding a
 * foreground service and the whole point of that service is that waiting 30 seconds
 * is now something the phone can do. Without this, a backoff would mean "nothing
 * happens until the user next opens the app", which is the foreground-only
 * behaviour this phase exists to remove. */
export async function nextPipelineWakeAt(db: DB, now: number = nowMs()): Promise<number | null> {
  const r = await db.execute(
    'SELECT MIN(pipeline_next_at) AS at FROM objects WHERE pending_pipeline IS NOT NULL ' +
      `AND pending_pipeline NOT LIKE '%:failed' AND deleted_at IS NULL AND pipeline_next_at > ? ` +
      `AND NOT ${DRAFT_SUPERSEDED}`,
    [now],
  );
  return (r.rows[0]?.at as number) ?? null;
}

/** v0.26 (ADR-0041): a row of `/transcription-queue`. Everything still carrying a
 * pipeline stage, failed ones included — the screen's whole point is that the queue
 * stops being a thing nobody can see, so it shows the rows the automatic scan is
 * deliberately ignoring too. */
export interface PipelineQueueRow {
  id: string;
  stage: string;
  title: string | null;
  createdAt: number;
  durationMs: number | null;
  error: string | null;
  nextAt: number | null;
  startedAt: number | null;
  priority: number | null;
  /** The WAV is the only possible input to `transcribe`; without it the row is
   *  terminal no matter how many times it is retried. */
  hasWav: boolean;
}

export async function listPipelineQueue(db: DB, limit = 200): Promise<PipelineQueueRow[]> {
  const r = await db.execute(
    'SELECT id, pending_pipeline, title, ai_title, created_at, duration_ms, wav_path, ' +
      'pipeline_error, pipeline_next_at, pipeline_started_at, pipeline_priority ' +
      `FROM objects WHERE pending_pipeline IS NOT NULL AND deleted_at IS NULL ` +
      `AND NOT ${DRAFT_SUPERSEDED} ${PIPELINE_ORDER} LIMIT ?`,
    [limit],
  );
  return r.rows.map((row) => ({
    id: row.id as string,
    stage: row.pending_pipeline as string,
    // A memo in the queue has no transcript yet, so `ai_title` is normally null
    // too — the screen falls back to "Voice memo" and the capture time, which is
    // the same thing the desktop card now says (v0.26 step 9).
    title: ((row.title as string) ?? (row.ai_title as string)) ?? null,
    createdAt: row.created_at as number,
    durationMs: (row.duration_ms as number) ?? null,
    error: (row.pipeline_error as string) ?? null,
    nextAt: (row.pipeline_next_at as number) ?? null,
    startedAt: (row.pipeline_started_at as number) ?? null,
    priority: (row.pipeline_priority as number) ?? null,
    hasWav: !!row.wav_path,
  }));
}

/** The two counts the Stream's queue sheet and the Settings row show. Kept as one
 * statement rather than reading `listPipelineQueue` and counting in JS: both
 * surfaces refetch on a timer and neither needs the rows. */
export async function countPipelineQueue(db: DB): Promise<{ pending: number; failed: number }> {
  const r = await db.execute(
    'SELECT ' +
      `SUM(CASE WHEN pending_pipeline LIKE '%:failed' THEN 0 ELSE 1 END) AS pending, ` +
      `SUM(CASE WHEN pending_pipeline LIKE '%:failed' THEN 1 ELSE 0 END) AS failed ` +
      'FROM objects WHERE pending_pipeline IS NOT NULL AND deleted_at IS NULL ' +
      `AND NOT ${DRAFT_SUPERSEDED}`,
  );
  return {
    // SUM over zero rows is NULL, not 0.
    pending: (r.rows[0]?.pending as number) ?? 0,
    failed: (r.rows[0]?.failed as number) ?? 0,
  };
}

/** "Retry all failed" — the button that has to clear the four memos already stuck
 * in the live Vault (exit criterion 6). Resets every terminal row to its bare step
 * name and drops the backoff, so the next drain picks them all up.
 *
 * **`pipeline_error` is deliberately NOT cleared.** ADR-0030 Part 2: the reason is
 * cleared by success and only by success. Wiping it here would blank the screen at
 * the exact moment the user is trying to find out what went wrong, and if the retry
 * fails the same way they would have learnt nothing. */
export async function retryAllStuckPipeline(db: DB): Promise<number> {
  const r = await db.execute(
    'UPDATE objects SET pending_pipeline = substr(pending_pipeline, 1, instr(pending_pipeline, ' +
      "':') - 1), pipeline_next_at = NULL, pipeline_started_at = NULL " +
      `WHERE pending_pipeline LIKE '%:failed' AND deleted_at IS NULL`,
  );
  return r.rowsAffected;
}

/** D3: pin a row's position in the worked order. `lib/queue-reorder.ts` computes
 * the number; this only stores it. */
export async function setPipelinePriority(db: DB, id: string, priority: number): Promise<void> {
  await db.execute('UPDATE objects SET pipeline_priority = ? WHERE id = ?', [priority, id]);
}

/** Stamped at the top of a stage and cleared when it ends — what lets the queue
 * screen say "working on this one" without inventing a second source of truth. */
export async function markPipelineStarted(db: DB, id: string, at: number = nowMs()): Promise<void> {
  await db.execute('UPDATE objects SET pipeline_started_at = ? WHERE id = ?', [at, id]);
}

/** ADR-0030 applied to mobile: a stage that fails records WHY, alongside the stage
 * string the old bare `catch {}` was the only thing to write.
 *
 * `nextAt` is the backoff (`nextRetryDelayMs`); pass `null` for a terminal failure,
 * where there is nothing left to wait for. */
export async function recordPipelineFailure(
  db: DB,
  id: string,
  stage: string,
  reason: string,
  nextAt: number | null,
): Promise<void> {
  await db.execute(
    'UPDATE objects SET pending_pipeline = ?, pipeline_error = ?, pipeline_next_at = ?, ' +
      'pipeline_started_at = NULL WHERE id = ?',
    [stage, reason, nextAt, id],
  );
}

/** v0.26: the WAV this row points at is gone, so stop pointing at it.
 *
 * Without this, `wav_path` stays set on a row whose file no longer exists and
 * `listPipelineQueue`'s `hasWav` — which is what the row menu uses to decide whether
 * a retry is worth offering — reports a recording that is not there. The menu would
 * then offer a Retry that can only fast-fail again, which is the one thing the
 * terminal-on-first-attempt rule exists to avoid. Clearing the path makes `hasWav`
 * mean what its name says.
 *
 * Deliberately a separate statement from `recordPipelineFailure` rather than a fifth
 * parameter on it: every other failure must leave `wav_path` exactly alone, because
 * losing it is what makes a memo unrecoverable. */
export async function clearMissingWav(db: DB, id: string): Promise<void> {
  await db.execute('UPDATE objects SET wav_path = NULL WHERE id = ?', [id]);
}

/** Set (or clear, with `null`) the local pipeline stage marker directly (D8's
 * failure-bookkeeping — see `nextStageOnFailure`/`retryPipelineStage` for the two
 * writers that actually compute the string that goes here). */
export async function setPipelineStage(db: DB, id: string, stage: string | null): Promise<void> {
  await db.execute('UPDATE objects SET pending_pipeline = ? WHERE id = ?', [stage, id]);
}

/** D3 step 1 (transcribe): write the transcript (already Tiptap-wrapped by the
 * caller, matching v0.11's plain-text capture shim), clear the transient
 * `wav_path` (the file itself is deleted by the pipeline runner), advance to 'mold'.
 *
 * v0.31.10 (ADR-0049): and who wrote it — `'mobile_draft'` for a short-window
 * transcript the desktop will replace, NULL for a final one. v0.31.11: the caller
 * decides with `transcriptByAfterPhone`, which also asks the transcription mode.
 * v0.31.31: never over a transcript the user edited (`APPLY_TRANSCRIPT_SQL`). */
export async function applyTranscript(
  db: DB,
  id: string,
  contentJson: string,
  transcriptBy: 'mobile_draft' | null,
  segments: readonly TranscriptSegment[] = [],
): Promise<void> {
  const contentText = flattenTiptap(contentJson);
  await db.execute(APPLY_TRANSCRIPT_SQL, [contentJson, contentText, transcriptBy, segmentsColumn(segments), id]);
}

/** v0.31.31 (1a): save the user's edit of a memo's transcript — one paragraph per
 *  non-empty line, never the title (`EDIT_TRANSCRIPT_SQL`). Returns whether a row was
 *  written (false for a memo with no transcript, trashed, or not a memo). */
export async function setMemoTranscript(db: DB, id: string, paragraphs: readonly string[]): Promise<boolean> {
  if (paragraphs.length === 0) return false;
  const contentJson = paragraphsDoc(paragraphs);
  const res = await db.execute(EDIT_TRANSCRIPT_SQL, [contentJson, flattenTiptap(contentJson), nowMs(), id]);
  return (res.rowsAffected ?? 0) > 0;
}

/** v0.31 step 0 (decode, shared audio only): the shared file is now a 16 kHz WAV at
 * `wavPath`, the input `transcribe` expects, so the row moves on to it. The length is
 * known only now, because the sending app never says it; like a recorded memo's it is
 * pushed. Success clears the reason, as every step's success does. */
export async function applyDecodedAudio(db: DB, id: string, wavPath: string, durationMs: number): Promise<void> {
  await db.execute(
    "UPDATE objects SET wav_path = ?, duration_ms = ?, pending_pipeline = 'transcribe', needs_push = 1, " +
      'pipeline_error = NULL, pipeline_next_at = NULL, pipeline_started_at = NULL WHERE id = ?',
    [wavPath, Math.round(durationMs), id],
  );
}

/** v0.31: puts a shared voice note in the pipeline queue once its audio is attached
 * (`QUEUE_SHARED_CAPTURE_SQL` says why not before). */
export async function queueSharedCapture(db: DB, id: string, stage: string): Promise<void> {
  await db.execute(QUEUE_SHARED_CAPTURE_SQL, [stage, id]);
}

/** D3 step 2 (mold, D4): draft title/summary/tags, `ai_enriched_by='mobile_draft'`,
 * clears the pipeline stage — the object is now a filed-pending-sync draft.
 *
 * v0.30.6: unless the desktop's title arrived while the draft was running, in which
 * case only the stage is cleared (`APPLY_MOLD_SQL`, tested against SQLite in
 * `scripts/lib/draft-superseded.test.ts`). */
export async function applyMoldResult(
  db: DB,
  id: string,
  result: { title: string; summary: string; tags: string[] },
): Promise<void> {
  await db.execute(APPLY_MOLD_SQL, [result.title, result.summary, JSON.stringify(result.tags), id]);
}

/** v0.30.6: ends every drafting step whose title the desktop has already written
 * (`SUPERSEDE_DRAFTS_SQL`). The queue reads skip those rows already; this is what
 * takes them out of the database's queue state, so the Stream and the queue screen
 * stop carrying a step nothing is going to run. Returns how many it ended. */
export async function supersedeDesktopTitledDrafts(db: DB): Promise<number> {
  const r = await db.execute(SUPERSEDE_DRAFTS_SQL);
  return r.rowsAffected;
}

/** D8: the bubble's manual "retry" tap after the auto-retry cap — resets to the
 * bare step name (attempt 0), re-entering the automatic queue on the next run. */
export async function retryPipelineStage(db: DB, id: string): Promise<void> {
  const r = await db.execute('SELECT pending_pipeline FROM objects WHERE id = ?', [id]);
  const raw = r.rows[0]?.pending_pipeline as string | undefined;
  if (!raw) return;
  const step = raw.split(':')[0];
  // v0.26: drop the backoff too, or a manual retry on a row that failed 20 seconds
  // ago does nothing visible and looks like a dead button. The error string stays
  // (ADR-0030 Part 2) until a run actually succeeds.
  await db.execute(
    'UPDATE objects SET pending_pipeline = ?, pipeline_next_at = NULL, pipeline_started_at = NULL WHERE id = ?',
    [step, id],
  );
}

/** The flattened transcript for the mold step to read (already written by
 * `applyTranscript` above — this just reads it back without re-parsing the Tiptap
 * JSON a second time). */
export async function getContentText(db: DB, id: string): Promise<string> {
  const r = await db.execute('SELECT content_text FROM objects WHERE id = ?', [id]);
  return (r.rows[0]?.content_text as string) ?? '';
}

/** After a successful `POST`/`PATCH`, clear the push flag for that row. */
/** v0.31.19: `modifiedAt` is the version that was pushed, not the row's version now. An
 *  edit made while the push was out leaves the flag set, so the next run sends it
 *  (`db/pushSql.ts`). */
export async function clearNeedsPush(db: DB, id: string, modifiedAt: number): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.execute(CLEAR_OBJECT_PUSH_SQL, [id, modifiedAt]);
    // v0.31.17: a sent comment clear needs no marker any more (`setBookmarkComment`).
    // Unconditional: if an edit landed mid-push, it either set a comment (not NULL, kept)
    // or cleared it again, which the desktop already has from this push.
    await tx.execute(DROP_SENT_CLEAR_SQL, [id]);
    // v0.35 round 12: the desktop took a revision of this note, so a refusal recorded
    // earlier is over (its row was no newer). In the same transaction as the clear, so a
    // process death can't leave a record behind for a later edit to show.
    await tx.execute(DELETE_PUSH_REFUSAL_SQL, [pushRefusalKey(id)]);
  });
}

/**
 * v0.35 round 12: the desktop refused this note's push (`lib/push-refusal.ts`). The edit
 * stays pending; this only records it for the note screen, and only while the row still
 * holds the revision that was sent (`PUT_PUSH_REFUSAL_SQL`).
 */
export async function recordPushRefusal(
  db: DB,
  sent: { id: string; modifiedAt: number },
  desktop: { modifiedAt: number },
): Promise<void> {
  const value: PushRefusal = { sentModifiedAt: sent.modifiedAt, desktopModifiedAt: desktop.modifiedAt, at: nowMs() };
  await db.execute(PUT_PUSH_REFUSAL_SQL, [pushRefusalKey(sent.id), encodePushRefusal(value), sent.id, sent.modifiedAt]);
}

/** v0.35 round 12: a note's recorded refusal and its row's `modified_at` now, or null when
 *  none is recorded or the note is no longer pending. */
export async function getPushRefusal(
  db: DB,
  noteId: string,
): Promise<{ refusal: PushRefusal; rowModifiedAt: number } | null> {
  const r = await db.execute(GET_PUSH_REFUSAL_SQL, [noteId, pushRefusalKey(noteId)]);
  const row = r.rows[0];
  const refusal = row ? parsePushRefusal(row.value) : null;
  return refusal && row ? { refusal, rowModifiedAt: row.modified_at as number } : null;
}

/**
 * v0.35 round 12: a refused push of an Object that isn't a Note takes the desktop's row
 * (last-writer-wins, `lib/push-loop.ts`). One transaction, and only while the phone's row
 * is still the pending revision that was refused: an edit made since is pushed next run
 * instead. Until this commits the row stays pending, so a process death before it just
 * sends the row again. True when the desktop's row was written.
 */
export async function takeRefusedRow(db: DB, obj: TesseractObject, sentModifiedAt: number): Promise<boolean> {
  let taken = false;
  await db.transaction(async (tx) => {
    const r = await tx.execute(REFUSED_ROW_UNCHANGED_SQL, [obj.id, sentModifiedAt]);
    if (r.rows.length === 0) return;
    await upsertFromServerInTx(tx, obj, flattenTiptap(obj.content));
    taken = true;
  });
  return taken;
}

/** v0.20.1 (ADR-0027): copy what a Deletion Marker needs out of the local `objects`
 * row **before** `hardDeleteObject` destroys it. Must be called first — after the
 * delete there is nothing left to read, and desktop's tombstone payload carries only
 * `(objectId, purgedAt)`.
 *
 * `INSERT ... SELECT` rather than a read-then-write so the guards live in SQL and
 * the whole thing is one statement:
 *  - no matching row (a tombstone for something this phone never pulled, or a
 *    tombstone replayed after the marker already exists) inserts nothing;
 *  - `source = 'capture_stream'` keeps desktop-authored Objects out — the Stream is
 *    origin-filtered (ADR-0007), so an Object that was never a bubble must not
 *    become a marker;
 *  - `OR IGNORE` makes a repeated tombstone a no-op instead of a PK violation, which
 *    matters because step 5 re-pulls from the *old* cursor and legitimately sees the
 *    same tombstone twice. */
export async function recordStreamTombstone(db: DB, id: string, purgedAt: number): Promise<void> {
  await db.execute(
    'INSERT OR IGNORE INTO stream_tombstones (object_id, type, created_at, purged_at) ' +
      `SELECT id, type, created_at, ? FROM objects WHERE id = ? AND source = 'capture_stream'`,
    [purgedAt, id],
  );
}

/** D4 step 2: a tombstone pull hard-deletes the local row (idempotent — an
 * already-gone id is a no-op, `DELETE` affecting 0 rows is not an error).
 *
 * v0.35 round 13: one transaction (`deleteObjectKeepingCopies`): the note's phone copies,
 * text the desktop never got, first become notes of their own, then the row goes with its
 * refusal record. A process death leaves the row and its copies, or the new notes, never
 * copies with no note to reach them by. Returns the new notes' ids. */
export async function hardDeleteObject(db: DB, id: string): Promise<string[]> {
  let made: string[] = [];
  await db.transaction(async (tx) => {
    made = await deleteObjectKeepingCopies(execIn(tx), id, { now: nowMs(), newId: uuidv7 });
  });
  return made;
}

// --- Collections (Browse tab) ---

function rowToCollection(row: Record<string, Scalar>): Collection {
  const x = row.canvas_box_x as number | null;
  const y = row.canvas_box_y as number | null;
  const w = row.canvas_box_w as number | null;
  const h = row.canvas_box_h as number | null;
  return {
    id: row.id as string,
    name: row.name as string,
    createdBy: row.created_by as 'user' | 'sync',
    createdAt: row.created_at as number,
    canvasBox: x != null && y != null && w != null && h != null ? { x, y, w, h } : null,
  };
}

export async function listCollections(db: DB): Promise<Collection[]> {
  const r = await db.execute('SELECT * FROM collections ORDER BY name');
  return r.rows.map(rowToCollection);
}

/**
 * D4/v0.15 Part A: collections are pulled wholesale each sync cycle (small table,
 * no cursor) — upsert + targeted-stale-delete, NOT a wholesale `DELETE FROM
 * collections`. The old delete-all violated `objects.primary_collection_id`'s FK
 * (NO ACTION = restrict) the moment any local object was filed — caught into the
 * sync run's `errors[]` every cycle after the first (docs/records/KNOWN_ISSUES.md §v0.15).
 * Before deleting a stale (server no longer has it) collection row, any local
 * object still filed into it is un-filed first — mirrors desktop's own
 * pre-clear-before-delete discipline for the identical FK class
 * (docs/records/KNOWN_ISSUES.md §v0.8.5).
 */
export async function replaceCollections(db: DB, collections: Collection[]): Promise<void> {
  await db.transaction(async (tx) => {
    for (const c of collections) {
      await tx.execute(
        'INSERT INTO collections (id, name, created_by, created_at, canvas_box_x, canvas_box_y, canvas_box_w, canvas_box_h) ' +
          'VALUES (?, ?, ?, ?, ?, ?, ?, ?) ' +
          'ON CONFLICT(id) DO UPDATE SET name = excluded.name, created_by = excluded.created_by, ' +
          'created_at = excluded.created_at, canvas_box_x = excluded.canvas_box_x, ' +
          'canvas_box_y = excluded.canvas_box_y, canvas_box_w = excluded.canvas_box_w, ' +
          'canvas_box_h = excluded.canvas_box_h',
        [
          c.id,
          c.name,
          c.createdBy,
          c.createdAt,
          c.canvasBox?.x ?? null,
          c.canvasBox?.y ?? null,
          c.canvasBox?.w ?? null,
          c.canvasBox?.h ?? null,
        ],
      );
    }

    const existing = await tx.execute('SELECT id FROM collections');
    const stale = staleIds(
      existing.rows.map((r) => r.id as string),
      collections.map((c) => c.id),
    );
    if (stale.length > 0) {
      const placeholders = stale.map(() => '?').join(',');
      await tx.execute(
        `UPDATE objects SET primary_collection_id = NULL WHERE primary_collection_id IN (${placeholders})`,
        stale,
      );
      await tx.execute(`DELETE FROM collections WHERE id IN (${placeholders})`, stale);
    }
  });
}

// --- Attachments (D7 upload path; D4/§5.7 covers the lazy-download half) ---

function rowToAttachment(row: Record<string, Scalar>): Attachment & { localPath: string | null; downloaded: boolean } {
  return {
    id: row.id as string,
    objectId: row.object_id as string,
    filePath: row.file_path as string,
    mimeType: (row.mime_type as string) ?? null,
    extractedText: (row.extracted_text as string) ?? null,
    createdAt: row.created_at as number,
    localPath: (row.local_path as string) ?? null,
    downloaded: !!row.downloaded,
  };
}

/** D7: a phone-captured photo/voice-memo file, already on local disk — needs_push=1
 * so the sync engine's push loop uploads it via `PUT /attachments/:id`. */
export async function createLocalAttachment(
  db: DB,
  input: { id: string; objectId: string; localPath: string; mimeType: string },
): Promise<void> {
  await db.execute(
    'INSERT INTO attachments (id, object_id, file_path, mime_type, created_at, needs_push, local_path, downloaded) ' +
      'VALUES (?, ?, ?, ?, ?, 1, ?, 1)',
    [input.id, input.objectId, input.localPath, input.mimeType, nowMs(), input.localPath],
  );
}

export async function listPendingAttachmentPush(db: DB) {
  const r = await db.execute('SELECT * FROM attachments WHERE needs_push = 1');
  return r.rows.map(rowToAttachment);
}

/** v0.31.19: `pathAsRead` is the `file_path` the run saw before it uploaded. A Vault
 *  switch in the meantime has sent it back to `local_path`, so this clear misses and the
 *  file goes to the new Vault instead (`db/pushSql.ts`). */
export async function clearAttachmentNeedsPush(
  db: DB,
  id: string,
  serverPath: string,
  pathAsRead: string,
): Promise<void> {
  await db.execute(CLEAR_ATTACHMENT_PUSH_SQL, [serverPath, id, pathAsRead]);
}

export async function listAttachmentsForObject(db: DB, objectId: string) {
  const r = await db.execute('SELECT * FROM attachments WHERE object_id = ? ORDER BY created_at', [objectId]);
  return r.rows.map(rowToAttachment);
}

/** Batch lookup for bubble rendering — one query for a whole visible page rather
 * than one per bubble. Local-only (downloaded/just-captured) images resolve; a
 * server-only path (not yet downloaded) resolves to `null`, D4/§5.7's placeholder. */
export async function listPrimaryAttachmentPaths(db: DB, objectIds: string[]): Promise<Record<string, string | null>> {
  if (objectIds.length === 0) return {};
  const placeholders = objectIds.map(() => '?').join(',');
  const r = await db.execute(
    `SELECT object_id, local_path, downloaded, MIN(created_at) FROM attachments ` +
      `WHERE object_id IN (${placeholders}) GROUP BY object_id`,
    objectIds,
  );
  const out: Record<string, string | null> = {};
  for (const row of r.rows) {
    out[row.object_id as string] = row.downloaded ? (row.local_path as string) : null;
  }
  return out;
}

// --- Tags. D11: vocabulary (`listTagsWithCounts`/`replaceTags`) plus Browse's per-object
// on-demand fetch (`GET /objects/:id/tags`) for the Tag detail view. v0.15 Part A2
// closed the bulk-membership gap docs/records/KNOWN_ISSUES.md §v0.11 flagged — `GET /objects`'s
// enriched pull payload now carries each object's tags, reconciled into
// `object_tags` by `upsertFromServer` above, so a desktop-tagged note arrives
// pre-tagged on the phone without a per-object round trip. ---

/** v0.31.30: Browse's Tag list — every Tag with its count of live Objects, by name,
 *  the desktop's `list_tags_with_counts` (`db/tagSql.ts`). */
export async function listTagsWithCounts(db: DB): Promise<TagCount[]> {
  const r = await db.execute(TAGS_WITH_COUNTS_SQL);
  return r.rows.map((row) => ({
    id: row.id as string,
    name: row.name as string,
    count: row.count as number,
  }));
}

/** v0.31.30: one Tag's live Objects, newest edit first — what the desktop lists when a
 *  Tag is opened (`list_tag_members_core`). */
export async function listTagMembers(db: DB, tagId: string): Promise<TesseractObject[]> {
  const r = await db.execute(tagMembersSql(OBJECT_COLS), [tagId]);
  return r.rows.map(rowToObject);
}

/**
 * v0.15 Part A: upsert + targeted-stale-delete, same reasoning as
 * `replaceCollections` above — a wholesale `DELETE FROM tags` cascades (`ON
 * DELETE CASCADE`, `migrations.ts`) to `object_tags`, which would wipe every
 * per-object tag link Part A2's `upsertFromServer` just wrote for a page pulled
 * moments earlier, in the very same sync cycle. A tag id genuinely gone from the
 * server's vocabulary is still deleted — its cascade to local `object_tags` is
 * correct in that case (the server no longer considers that tag valid at all).
 *
 * v0.20: **a tag name can change id, and `tags.name` is UNIQUE.** The desktop
 * deletes and re-creates tag rows routinely — `sweep_orphaned_tags` drops a tag the
 * instant its last `object_tags` row goes and the next AI tag pass re-creates the
 * same name with a fresh UUIDv7; `merge_tags`/`delete_tag_core` do it too. Upserting
 * that new id **by id** while the phone still holds the old row under the same name
 * threw `UNIQUE constraint failed: tags.name`, which rolled the whole transaction
 * back — so the vocabulary froze, and the object pull immediately afterwards hit
 * `FOREIGN KEY constraint failed` inserting `object_tags` for the new id. That FK
 * error escapes `runSyncInner`, so the cursor never advanced and every sync failed
 * forever with a message that named the wrong table (docs/records/KNOWN_ISSUES.md §v0.20).
 *
 * So a superseded row is moved out of the way **before** the upserts (its name is
 * parked under a per-id sentinel), its `object_tags` memberships are re-pointed at
 * the new id, and only then is it deleted. Re-pointing rather than letting the
 * stale-delete cascade matters: the desktop does not bump `objects.modified_at`
 * when it re-tags, so a cascaded-away membership would never come back on the pull.
 * (v0.31.30, ADR-0053: a desktop tag change now moves `synced_at`, so the Object is
 * re-pulled; the re-pointing stays, since the phone may be paired to an older desktop.)
 */
export async function replaceTags(db: DB, tags: Tag[]): Promise<void> {
  await db.transaction(async (tx) => {
    const before = await tx.execute('SELECT id, name FROM tags');
    const superseded = supersededTags(
      before.rows.map((r) => ({ id: r.id as string, name: r.name as string })),
      tags,
    );

    // 1. Free the colliding names. The sentinel carries the row's own id, so two
    //    superseded rows can never collide with each other either.
    for (const { oldId } of superseded) {
      await tx.execute('UPDATE tags SET name = ? WHERE id = ?', [`~superseded:${oldId}`, oldId]);
    }

    // 2. Upsert the server's vocabulary — no name can collide now.
    for (const t of tags) {
      await tx.execute(
        'INSERT INTO tags (id, name) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET name = excluded.name',
        [t.id, t.name],
      );
    }

    // 3. Carry membership across the id change, then drop the old row.
    for (const { oldId, newId } of superseded) {
      await tx.execute(
        'INSERT OR IGNORE INTO object_tags (object_id, tag_id) SELECT object_id, ? FROM object_tags WHERE tag_id = ?',
        [newId, oldId],
      );
      await tx.execute('DELETE FROM tags WHERE id = ?', [oldId]);
    }

    // 4. Stale delete, recomputed after step 3 (those ids are already gone).
    const existing = await tx.execute('SELECT id FROM tags');
    const stale = staleIds(
      existing.rows.map((r) => r.id as string),
      tags.map((t) => t.id),
    );
    if (stale.length > 0) {
      const placeholders = stale.map(() => '?').join(',');
      await tx.execute(`DELETE FROM tags WHERE id IN (${placeholders})`, stale);
    }
  });
}

// --- Collections with member counts (Browse's Folder view, D1-of-v0.8 ported) ---

export interface CollectionWithCount extends Collection {
  memberCount: number;
  /** v0.24.8: what KINDS of thing are in here, for the folder tile's chips. Deliberately
   *  not `@tesseract/shared`'s `CollectionSummary`, which also carries `tags:
   *  TagCount[]` — the phone does not compute a per-Collection tag histogram, and a
   *  type that promises one would be a lie the typecheck can't catch. */
  typeCounts: TypeCount[];
}

/**
 * v0.24.8: the type histogram for EVERY Collection in one query, rather than one query
 * per folder. `COALESCE(…, '')` folds the unfiled Objects into a `''` bucket in the
 * same pass, so the Unfiled tile gets chips without a second round trip.
 *
 * Same `deleted_at IS NULL` guard as `member_count` above, which is what makes the
 * chips sum to the member count by construction — the reason neither app prints a
 * total beside them (v0.20 D16 on the desktop, v0.24.8 D6 here).
 */
async function typeCountsByCollection(db: DB): Promise<Record<string, TypeCount[]>> {
  const r = await db.execute(
    "SELECT COALESCE(primary_collection_id, '') AS cid, type, COUNT(*) AS n " +
      'FROM objects WHERE deleted_at IS NULL GROUP BY cid, type',
  );
  return groupTypeCounts(
    r.rows.map((row) => ({
      cid: row.cid as string,
      type: row.type as ObjectType,
      n: row.n as number,
    })),
  );
}

export async function listCollectionsWithCounts(db: DB): Promise<CollectionWithCount[]> {
  const r = await db.execute(
    `SELECT c.*, (SELECT COUNT(*) FROM objects o WHERE o.primary_collection_id = c.id AND o.deleted_at IS NULL) as member_count ` +
      'FROM collections c ORDER BY (c.created_by != \'user\'), c.name',
  );
  const byId = await typeCountsByCollection(db);
  return r.rows.map((row) => {
    const collection = rowToCollection(row);
    return {
      ...collection,
      memberCount: row.member_count as number,
      // A Collection with nothing in it has no histogram rows at all, so this is the
      // empty case, not a missing one — the tile renders its "empty" chip from it.
      typeCounts: byId[collection.id] ?? [],
    };
  });
}

/** v0.24.8: the same histogram for the Unfiled pseudo-folder — every Object with a NULL
 *  `primary_collection_id`. Kept beside `unfiledCount`, which is unchanged and still
 *  used for the tile's accessibility label. */
export async function unfiledTypeCounts(db: DB): Promise<TypeCount[]> {
  const byId = await typeCountsByCollection(db);
  return byId[''] ?? [];
}

export async function unfiledCount(db: DB): Promise<number> {
  const r = await db.execute(
    'SELECT COUNT(*) as n FROM objects WHERE primary_collection_id IS NULL AND deleted_at IS NULL',
  );
  return (r.rows[0]?.n as number) ?? 0;
}

// --- Settings preferences (v0.12 D2) — reuses sync_meta, the same small durable
// KV table api/sync.ts already uses for the pull cursor; one boolean doesn't
// warrant a dedicated settings table. ---

const WIFI_ONLY_KEY = 'tesseract.wifiOnlyDownloads';

/** D2: Wi-Fi-only model downloads, ON by default (mobile data is more often
 * metered) — absent key means default-on, not default-off. */
export async function getWifiOnlyPref(db: DB): Promise<boolean> {
  const r = await db.execute('SELECT value FROM sync_meta WHERE key = ?', [WIFI_ONLY_KEY]);
  const raw = r.rows[0]?.value;
  return raw === undefined ? true : raw === '1';
}

export async function setWifiOnlyPref(db: DB, value: boolean): Promise<void> {
  await db.execute(
    'INSERT INTO sync_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
    [WIFI_ONLY_KEY, value ? '1' : '0'],
  );
}

// --- Timeline (D5/§5.5, ported from desktop's v0.9 bucket logic) ---

/**
 * v0.24.10: the date filter is a WHERE clause, and that is the whole reason it is
 * here rather than a `.filter()` on the screen.
 *
 * `limit` caps the read at the newest N rows. Filtering *after* that read asks
 * "which of the newest 100 Objects are from March?", not "which Objects are from
 * March?" — so a Vault with more than `limit` recent captures renders March as
 * empty while March rows sit in the table. The failure is silent, correct-looking,
 * and gets worse the more the Vault is used.
 *
 * `range` is half-open `[from, to)` — see `lib/timeline-filter.ts`'s rule 1, which
 * is what lets the last millisecond of the final day be included without an
 * `endOfDay` anywhere. `null` means no date restriction and must not be turned
 * into a range with sentinel bounds.
 */
export async function listTimeline(
  db: DB,
  before: number | null,
  limit = 100,
  range: { from: number; to: number } | null = null,
): Promise<TesseractObject[]> {
  const where = ['deleted_at IS NULL'];
  const params: number[] = [];
  if (before !== null) {
    where.push('created_at < ?');
    params.push(before);
  }
  if (range !== null) {
    where.push('created_at >= ?');
    params.push(range.from);
    where.push('created_at < ?');
    params.push(range.to);
  }
  params.push(limit);

  const r = await db.execute(
    `SELECT ${OBJECT_COLS} FROM objects WHERE ${where.join(' AND ')} ORDER BY created_at DESC LIMIT ?`,
    params,
  );
  return r.rows.map(rowToObject);
}

// --- Search (v0.11 D10: local FTS5, keyword-only; v0.25: also the remote fallback) ---

export async function searchObjects(db: DB, query: string, limit = 100): Promise<TesseractObject[]> {
  // v0.25 D7: prefix matching, so `meet` finds `meeting`. See `ftsMatchQuery` for why
  // the `*` is safe to append and why this half deliberately diverges from the
  // desktop's FTS, which refuses prefixes on body text.
  const sanitized = ftsMatchQuery(query);
  if (!sanitized) return [];
  // v0.31.17: and a Bookmark's comment (`keywordSearchSql`, migration 13).
  const r = await db.execute(keywordSearchSql(OBJECT_COLS_QUALIFIED), [sanitized, sanitized, limit]);
  return r.rows.map(rowToObject);
}

/**
 * v0.25 (ADR-0037): resolve a ranked id list from `GET /search` against local rows.
 *
 * The desktop ranked these and sent nothing else — no titles, no content — so the whole
 * job here is "fetch and keep the order". `orderByIds` does the second half and is where
 * the two rules are documented: the desktop's order wins, and an id the phone has not
 * pulled yet drops out silently (the cursor lags by design, ADR-0028).
 *
 * Soft-deleted rows are excluded here as well as on the desktop. The desktop only ranks
 * live Objects, but a trash that arrived on the phone after the search was issued would
 * otherwise render as a result — and this is a read the user is staring at.
 */
export async function objectsByIds(db: DB, ids: string[]): Promise<TesseractObject[]> {
  if (ids.length === 0) return [];
  const placeholders = ids.map(() => '?').join(',');
  const r = await db.execute(
    `SELECT ${OBJECT_COLS} FROM objects WHERE id IN (${placeholders}) AND deleted_at IS NULL`,
    ids,
  );
  return orderByIds(r.rows.map(rowToObject), ids);
}

export async function listCollectionMembers(db: DB, collectionId: string | null): Promise<TesseractObject[]> {
  const r = await db.execute(
    `SELECT ${OBJECT_COLS} FROM objects WHERE deleted_at IS NULL AND ` +
      (collectionId === null ? 'primary_collection_id IS NULL' : 'primary_collection_id = ?') +
      ' ORDER BY modified_at DESC',
    collectionId === null ? [] : [collectionId],
  );
  return r.rows.map(rowToObject);
}
