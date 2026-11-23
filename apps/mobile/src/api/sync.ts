import type { DB } from '@op-engineering/op-sqlite';
import type { IncomingObject, PatchRequest, TesseractObject } from '@tesseract/shared';
import { SYNC_STATUS_RUNNING } from '@tesseract/shared';

import { api, checkCachedRoute, ConflictError } from './client';
import { getDb } from '../db';
import {
  clearAttachmentNeedsPush,
  clearNeedsPush,
  hardDeleteObject,
  listPendingAttachmentPush,
  listPendingPush,
  loadKnownTagIds,
  recordPushRefusal,
  recordStreamTombstone,
  replaceCollections,
  rescueOrphanPhoneCopies,
  replaceTags,
  takeRefusedRow,
  upsertFromServer,
} from '../db/queries';
import { commitPullPoint, pullStart } from '../lib/pull-cursor';
import { pullAllPages } from '../lib/pull-loop';
import { pushOneNote, type PushOneResult } from '../lib/push-one';
import { pushPendingRows } from '../lib/push-loop';
import { pushedContentFormat } from '../lib/phone-copy-rescue';
import { noteWriteGate, storePulledRow } from '../lib/note-session';
import { commentPushField } from '../lib/bookmark-comment';
import { desktopKeptItsTranscript, pushedTranscriptBy, pushedTranscriptSegments } from '../lib/transcription-mode';
import { isDesktopUnreachable } from '../lib/reachability';
import {
  SYNC_WATCH_INTERVAL_MS,
  SyncStalledError,
  syncStalled,
  type SyncProgress,
} from '../lib/sync-watchdog';
import { deleteCachedAttachmentFiles } from './attachments';
import { reportSyncOutcome } from './sync-report';
import { adoptDataVaultIfUnset } from '../db/vault-switch';
import { loadPairing } from '../lib/pairing-store';
import { msSince, syncTrace } from './sync-trace';

const CURSOR_KEY = 'tesseract.syncCursor';
const LAST_SYNC_AT_KEY = 'tesseract.lastSyncAt';
const LAST_SYNC_STATUS_KEY = 'tesseract.lastSyncStatus';

// v0.11 D4 — a plain in-memory + AsyncStorage-backed cursor would need another
// dependency; op-sqlite already gives us a durable KV surface via a one-row table,
// simplest option at this scale (a single cursor value, not a real settings store).
async function getCursor(db: DB): Promise<number> {
  const r = await db.execute('SELECT value FROM sync_meta WHERE key = ?', [CURSOR_KEY]);
  const raw = r.rows[0]?.value;
  return typeof raw === 'string' ? Number(raw) : 0;
}

async function setCursor(db: DB, value: number): Promise<void> {
  await db.execute(
    'INSERT INTO sync_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
    [CURSOR_KEY, String(value)],
  );
}

// v0.31.1: where the next object pull must start again, if a page stored rows without
// a Collection or tag the phone didn't have yet. Absent when nothing was dropped.
const REPULL_KEY = 'tesseract.repullFrom';

async function getRepullFrom(db: DB): Promise<number | null> {
  const r = await db.execute('SELECT value FROM sync_meta WHERE key = ?', [REPULL_KEY]);
  const raw = r.rows[0]?.value;
  return typeof raw === 'string' && raw !== '' ? Number(raw) : null;
}

async function setRepullFrom(db: DB, value: number | null): Promise<void> {
  if (value === null) await db.execute('DELETE FROM sync_meta WHERE key = ?', [REPULL_KEY]);
  else await setMeta(db, REPULL_KEY, String(value));
}

async function setMeta(db: DB, key: string, value: string): Promise<void> {
  await db.execute(
    'INSERT INTO sync_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
    [key, value],
  );
}

export interface SyncResult {
  pulled: number;
  pushed: number;
  attachmentsPushed: number;
  tombstonesApplied: number;
  errors: string[];
}

export interface LastSyncInfo {
  at: number | null; // ms epoch of the last completed attempt (success or failure)
  status: string | null; // 'ok' | first error string of that attempt
}

/** Sync-status UI reads this (Stream header). Written at the end of every
 * `runSync` attempt — including transport failures, which is exactly the case
 * the UI most needs to surface. */
export async function getLastSyncInfo(): Promise<LastSyncInfo> {
  const db = await getDb();
  const r = await db.execute('SELECT key, value FROM sync_meta WHERE key IN (?, ?)', [
    LAST_SYNC_AT_KEY,
    LAST_SYNC_STATUS_KEY,
  ]);
  const kv = Object.fromEntries(r.rows.map((row) => [row.key as string, row.value as string]));
  const rawAt = kv[LAST_SYNC_AT_KEY];
  return { at: rawAt ? Number(rawAt) : null, status: kv[LAST_SYNC_STATUS_KEY] ?? null };
}

// Overlapping triggers (on-capture, on-foreground, the 60s interval) coalesce
// into the one in-flight run instead of racing two push loops over the same
// `needs_push` rows.
let inFlight: Promise<SyncResult> | null = null;

// v0.19.3: `inFlight` also answers "is it syncing right now?" for the Stream's
// status dot. A subscription rather than a poll because a sync is often over in
// well under a second — the status query's 4s refetch would miss most runs, and the
// blue "working" state is the one the user is most likely to be staring at.
type SyncActivityListener = () => void;
const activityListeners = new Set<SyncActivityListener>();

/** Whether a sync run is in flight. Together with `subscribeSyncActivity` this is
 *  a `useSyncExternalStore` pair — see `hooks/use-sync-activity.ts`. */
export function isSyncing(): boolean {
  return inFlight !== null;
}

export function subscribeSyncActivity(listener: SyncActivityListener): () => void {
  activityListeners.add(listener);
  return () => {
    activityListeners.delete(listener);
  };
}

function emitSyncActivity(): void {
  // `.forEach`, not `for…of`: iterating a Set makes babel emit a runtime helper,
  // and `@babel/runtime` isn't hoisted into apps/mobile under bun's flattened
  // layout (see CLAUDE.md § Testing).
  activityListeners.forEach((listener) => {
    listener();
  });
}

// v0.31.14: which run is current, and how far it got. A run the watch gave up on keeps
// going in the background (nothing can cancel an await from outside), so everything it
// would write about itself checks it is still current first: the cursor, Last error.
/** A long page or tombstone list marks progress every this many rows. */
const MARK_EVERY_ROWS = 50;

let runGeneration = 0;
let progress: SyncProgress = { at: 0, step: 'idle', transferring: false };

function isCurrentRun(gen: number): boolean {
  return gen === runGeneration;
}

/** Marks a step of run `gen`: the watch's evidence that the run is moving, and a trace
 *  line. `transferring` exempts a file transfer from the watch. */
function mark(gen: number, step: string, transferring = false): void {
  if (!isCurrentRun(gen)) return;
  progress = { at: Date.now(), step, transferring };
  syncTrace(`run ${gen}: ${step}`);
}

export function runSync(): Promise<SyncResult> {
  if (inFlight) return inFlight;
  const gen = ++runGeneration;
  const startedAt = Date.now();
  mark(gen, 'start');
  const run = watchForStall(gen, runSyncRecorded(gen)).then(
    (result) => {
      syncTrace(`run ${gen} done after ${msSince(startedAt)}: ${result.errors[0] ?? 'ok'}`);
      return result;
    },
    (e: unknown) => {
      syncTrace(`run ${gen} failed after ${msSince(startedAt)}: ${String(e)}`);
      throw e;
    },
  );
  const current = run.finally(() => {
    if (inFlight === current) inFlight = null;
    emitSyncActivity();
  });
  inFlight = current;
  emitSyncActivity();
  return current;
}

/**
 * v0.31.14: the run, or a `SyncStalledError` once it has marked no step for
 * `SYNC_STALL_MS` outside a file transfer. Either way the slot frees, so the next
 * trigger starts a fresh run instead of joining one that may never end (2026-10-01:
 * 4+ minutes of "Syncing…", and Disconnect's "Sync first" waited on it the whole time).
 */
function watchForStall(gen: number, run: Promise<SyncResult>): Promise<SyncResult> {
  return new Promise<SyncResult>((resolve, reject) => {
    const watch = setInterval(() => {
      if (!syncStalled(progress, Date.now())) return;
      clearInterval(watch);
      const stalled = new SyncStalledError(progress.step);
      syncTrace(`run ${gen}: ${stalled.message}`);
      // The abandoned run may still finish; nothing it writes about itself counts now.
      runGeneration += 1;
      void recordAbandoned(String(stalled));
      reject(stalled);
    }, SYNC_WATCH_INTERVAL_MS);
    run.then(
      (result) => {
        clearInterval(watch);
        resolve(result);
      },
      (e: unknown) => {
        clearInterval(watch);
        reject(e);
      },
    );
  });
}

/** Last error for a run the watch gave up on: the header must not keep reading the run
 *  before it. Best effort, like every other status write. */
async function recordAbandoned(status: string): Promise<void> {
  try {
    const db = await getDb();
    await setMeta(db, LAST_SYNC_AT_KEY, String(Date.now()));
    await setMeta(db, LAST_SYNC_STATUS_KEY, status);
  } catch {
    // the trace line above still says it
  }
}

/** Record every attempt's outcome — a thrown transport error (desktop
 * unreachable) is an outcome too, not just a rejection to swallow. */
async function runSyncRecorded(gen: number): Promise<SyncResult> {
  const db = await getDb();
  // v0.31.15 (ADR-0051): a phone paired before the notes' Vault was recorded learns it
  // here, so a later pairing with another Vault knows to ask.
  mark(gen, 'load pairing');
  const pairing = await loadPairing();
  if (pairing) await adoptDataVaultIfUnset(pairing.vaultId, db).catch(() => {});
  // 2026-07-31: the errors array is owned here, not inside `runSyncInner`, so a
  // throw further down still reports what was already caught-and-continued above
  // it. Steps 1-3 swallow their failures by design (a failed push retries next
  // cycle), and for a full release that meant the phone displayed a downstream
  // `FOREIGN KEY constraint failed` while the `UNIQUE constraint failed: tags.name`
  // that actually caused it was never written anywhere — see docs/records/KNOWN_ISSUES.md
  // § "Mobile sync wedged permanently on a re-created tag id". This string is the
  // only diagnostic the phone has.
  const errors: string[] = [];
  // v0.31.8 (B): before anything leans on the cached address, make sure it still
  // answers. Without this the report below went to an address that died with airplane
  // mode and waited on it.
  mark(gen, 'check cached route');
  await checkCachedRoute();
  // v0.27: say that a run has begun. This is the only way the desktop can ever show
  // "syncing right now" — it is not on this wire until the phone puts it there, and a
  // report sent only at the end could never tell an in-flight run from a finished one.
  // Deliberately NOT written to `sync_meta`: the phone has `isSyncing` for its own dot
  // and must not persist a status that a crash would leave behind.
  mark(gen, 'report running');
  await reportSyncOutcome(SYNC_STATUS_RUNNING);
  try {
    const result = await runSyncInner(gen, errors);
    const status = result.errors[0] ?? 'ok';
    // v0.31.14: a run the watch gave up on says nothing about itself any more.
    if (!isCurrentRun(gen)) return result;
    await setMeta(db, LAST_SYNC_AT_KEY, String(Date.now()));
    await setMeta(db, LAST_SYNC_STATUS_KEY, status);
    // v0.27 (ADR-0042): the same sentence the phone's own dot reads, sent on to the
    // desktop so its Inbox pill can stop guessing. After the local write, never
    // before — the phone's account of itself must survive a desktop that is gone.
    mark(gen, 'report outcome');
    await reportSyncOutcome(status);
    return result;
  } catch (e) {
    if (!isCurrentRun(gen)) throw e;
    await setMeta(db, LAST_SYNC_AT_KEY, String(Date.now()));
    const swallowed = errors.length > 0 ? ` (also: ${errors.join('; ')})` : '';
    const status = `${String(e)}${swallowed}`;
    await setMeta(db, LAST_SYNC_STATUS_KEY, status);
    // The failure path reports too, for the runs that failed for some *other* reason — a
    // conflict, a bad row, a full disk — where the desktop is right there and has no
    // other way to learn what went wrong. v0.31.8: not when the run ended because no
    // desktop could be found; that report could only fail, and could walk again to do it.
    if (!isDesktopUnreachable(e)) {
      mark(gen, 'report failure');
      await reportSyncOutcome(status);
    }
    throw e;
  }
}

/**
 * D4/v0.15 Part A: push-before-pull-cursor-commit. Order:
 *  1. Push every `needs_push=1` row (POST if never seen server-side is indistinguishable
 *     from PATCH at this layer — mobile always POSTs; the server's upsert-by-id makes a
 *     repeat POST of an already-existing row a safe no-op-if-identical / update otherwise).
 *  2. Push pending attachments.
 *  3. Pull + replace tag vocabulary, then Collections (`/tags`, `/collections` —
 *     small tables, wholesale upsert). **Must run before step 4** — an object
 *     pulled in step 4 can reference a Collection/tag id that doesn't exist locally
 *     yet on a first sync, or after desktop filed a memo into a brand-new
 *     Collection; pulling+replacing these first means step 4's rows and Part A2's
 *     per-object tag links always resolve against vocabulary that's already
 *     there — this ordering is the actual fix for the FK crash (docs/records/KNOWN_ISSUES.md
 *     §v0.15), not just an optimization. Tags-before-Collections vs. the reverse
 *     doesn't matter to each other, only that both precede step 4.
 *  4. Pull `/objects?since=cursor` (paginate on `nextCursor` while present) —
 *     `upsertFromServer` also reconciles each object's `object_tags`/ext rows now
 *     (Part A2).
 *  5. Pull `/tombstones?since=cursor` — hard-delete matching local rows. Staying
 *     after the object pull is correct: a tombstone for a row just pulled should
 *     still delete it.
 *  6. Store the envelope's `serverTime` as the new cursor — never a locally computed
 *     timestamp, to avoid clock skew corrupting the cursor (same reasoning as D7's
 *     server-side rule).
 * A failed push retries next cycle (its `needs_push` flag is simply still set).
 */
/** The push payload for one pending row. This literal IS the push allowlist: a
 *  mobile-local column never gets added to it (D3/§6). Shared by the sync push loop and
 *  the single-note push (`pushOneNote`, v0.35 round 10). */
function incomingFor(obj: PendingRow): IncomingObject {
  return {
    id: obj.id,
    type: obj.type,
    title: obj.title,
    content: obj.content,
    source: obj.source,
    createdAt: obj.createdAt,
    modifiedAt: obj.modifiedAt,
    // v0.16.1: null for every non-memo capture; the server COALESCEs so a null
    // never clears what's already stored.
    durationMs: obj.durationMs,
    // v0.18.2: a link's comment. Same COALESCE-don't-clobber contract as
    // durationMs on the server, so sending `undefined` for a non-bookmark (or
    // for a bookmark with no comment) can never blank a desktop-written one.
    // v0.31.17: except a clear the user made here, sent as `''`.
    ...commentPushField(obj.extBookmark?.comment, obj.commentCleared),
    // v0.12 D4-D6: the on-device draft, when this row has one. `pendingPipeline`/
    // `wavPath` are deliberately absent here — this literal IS the push allowlist,
    // so a mobile-local-only column simply never gets added to it (D3/§6).
    ...(obj.aiEnrichedBy === 'mobile_draft'
      ? {
          aiTitle: obj.aiTitle,
          aiSummary: obj.aiSummary,
          aiEnrichedBy: obj.aiEnrichedBy,
          draftTags: obj.draftTags ?? [],
        }
      : {}),
    // v0.31.10 (ADR-0049): a short-window transcript is a draft the desktop
    // re-transcribes. v0.31.11 (ADR-0050): and a memo captured in `desktop` mode
    // is one it transcribes from nothing. Only those two marks are ever sent; a
    // final transcript omits the field.
    ...pushedTranscriptBy(obj.type, obj.transcriptBy),
    // v0.31.31 (ADR-0054): the transcript's segments, when it has some.
    ...pushedTranscriptSegments(obj.type, obj.transcriptSegments),
    // v0.35 round 13: a markdown body says so, or a push that creates the row (a phone copy
    // kept as a note of its own, `lib/phone-copy-rescue.ts`) would store markdown text as
    // Tiptap. The desktop ignores it on an update, so a stored format never changes.
    ...pushedContentFormat(obj.contentFormat),
  };
}

type PendingRow = Awaited<ReturnType<typeof listPendingPush>>[number];

async function runSyncInner(gen: number, errors: string[]): Promise<SyncResult> {
  const db = await getDb();
  let pushed = 0;

  // 1. Push. v0.35 round 12: the loop and how it reads each answer are `lib/push-loop.ts`.
  // A 200 is not proof of delivery: the desktop answers 200 with its own newer row when its
  // last-writer-wins check refused the push (`refusedBy`), exactly as for a 409. A refused
  // Note stays pending (the pull then skips it, so nothing writes over the phone's text)
  // and its refusal is recorded for the note screen, which points to History; another
  // type takes the desktop's row after step 3. v0.31.8 (D): no desktop anywhere ends the
  // run (`pushPendingRows` throws); the unpushed rows keep `needs_push` for the next run.
  const pending = await listPendingPush(db);
  const keptByDesktop: TesseractObject[] = [];
  const pushStep = await pushPendingRows(pending, {
    onRow: (n, total) => mark(gen, `push ${n}/${total}`),
    send: (row) => api.pushObject(incomingFor(row)),
    conflictOf: (e) => (e instanceof ConflictError ? e.current : null),
    isUnreachable: isDesktopUnreachable,
    // v0.31.19: the version that went up, not the row's version now. An edit the user
    // made while this push was out keeps its flag and goes next run (`db/pushSql.ts`).
    // v0.35 round 8: through the note write gate, which a restore's hold waits for.
    delivered: (row) => noteWriteGate.syncWrite(row.id, () => clearNeedsPush(db, row.id, row.modifiedAt)),
    keepRefused: async (row, current) => {
      syncTrace(`run ${gen}: push ${row.id} refused, desktop row is newer; kept pending`);
      await recordPushRefusal(db, row, current);
    },
  });
  errors.push(...pushStep.errors);
  pushed = pushStep.pushed;
  for (const { row, answer } of pushStep.delivered) {
    // v0.31.10: the desktop keeps its own transcript over a draft push and answers
    // with the row it kept. If that transcript was already pulled while this row
    // waited to push (the pull skips unpushed rows), the cursor is past it and no
    // later pull brings it back, so the row is taken after step 3 below.
    // v0.31.11: the same for a `desktop_pending` memo pushed again (a rename) after
    // the desktop transcribed it.
    const stored = answer as TesseractObject | undefined;
    if (desktopKeptItsTranscript(incomingFor(row).transcriptBy, stored?.transcriptBy)) {
      keptByDesktop.push(stored as TesseractObject);
    }
  }

  // 2. Push pending attachments (D4 step 4/D7) — after object rows exist
  // server-side (the attachment's `objectId` must already be there).
  let attachmentsPushed = 0;
  const pendingAttachments = await listPendingAttachmentPush(db);
  let uploadNo = 0;
  for (const att of pendingAttachments) {
    uploadNo += 1;
    if (!att.localPath) continue;
    // The route is found before the transfer starts; only the transfer is exempt.
    mark(gen, `upload ${uploadNo}/${pendingAttachments.length}`);
    try {
      // v0.31.12: by path, never by bytes. Reading the file to send it put a 150 MB
      // video in the app's 256 MB heap and every run ended in OutOfMemoryError.
      const uploaded = await api.putAttachment(att.id, att.objectId, att.localPath, att.mimeType, () =>
        mark(gen, `uploading ${uploadNo}/${pendingAttachments.length}`, true),
      );
      // v0.31.19: `att.filePath` is the path this run read. A Vault switch during the
      // upload has reset it, and the clear then misses, so the file goes to the new
      // Vault rather than being marked as sent to the old one (`db/pushSql.ts`).
      await clearAttachmentNeedsPush(db, att.id, uploaded.filePath, att.filePath);
      attachmentsPushed += 1;
    } catch (e) {
      if (isDesktopUnreachable(e)) throw e; // v0.31.8 (D), see the push loop
      errors.push(`attachment ${att.id}: ${String(e)}`);
    }
  }

  // 3. Tag vocabulary + Collections — MUST run before step 4's object pull (see
  // the doc comment above; this ordering is the FK-crash fix, docs/records/KNOWN_ISSUES.md §v0.15).
  mark(gen, 'tags');
  try {
    const tags = await api.listTags();
    await replaceTags(db, tags);
  } catch (e) {
    if (isDesktopUnreachable(e)) throw e; // v0.31.8 (D)
    errors.push(`tags: ${String(e)}`);
  }
  mark(gen, 'collections');
  try {
    const collections = await api.listCollections();
    await replaceCollections(db, collections);
  } catch (e) {
    if (isDesktopUnreachable(e)) throw e; // v0.31.8 (D)
    errors.push(`collections: ${String(e)}`);
  }

  // 3b. v0.31.10: rows whose marked push the desktop answered with its own transcript
  // (step 1). After step 3, so their Collection is here; before step 4, so a newer
  // pulled copy of the same row still lands last.
  for (const obj of keptByDesktop) {
    await upsertFromServer(db, obj);
  }
  // v0.35 round 12: a refused push of another type than a Note takes the desktop's row
  // (last-writer-wins), here for the same reason: its Collection may only just have
  // arrived. Only while the phone's row is still the refused revision (`takeRefusedRow`);
  // a newer phone edit keeps its flag and is pushed next run. Through the write gate, as
  // every push-side write of a row is.
  for (const { row, current } of pushStep.takeDesktop) {
    try {
      const taken = await noteWriteGate.syncWrite(row.id, () => takeRefusedRow(db, current, row.modifiedAt));
      syncTrace(`run ${gen}: push ${row.id} refused, desktop row is newer; ${taken ? 'took it' : 'edited since, kept'}`);
    } catch (e) {
      // Nothing committed: the row is still pending and is sent again next run.
      errors.push(`take ${row.id}: ${String(e)}`);
    }
  }

  // 4. Pull objects, paginating on nextCursor. `upsertFromServer` reconciles each
  // object's tags/ext rows too (Part A2) — safe now that step 3 already landed
  // the vocabulary those tag ids reference.
  //
  // Read that vocabulary once, here, rather than letting `upsertFromServer` re-ask
  // per tag: the check is "does this phone have this tag id yet", nothing after
  // step 3 creates a tag, and at ~3 tags an object over a 500-row page it was two
  // thousand statements answering one question. Step 3 failing is not a reason to
  // skip it — the set then reflects whatever vocabulary the phone actually has,
  // which is exactly what the per-tag SELECT would have reported too.
  const knownTagIds = await loadKnownTagIds(db);
  const cursor = await getCursor(db);
  // v0.31.1: start earlier when the last run stored rows without a Collection or tag
  // it didn't have yet (`lib/pull-cursor.ts`). Tombstones still read from `cursor`.
  // v0.20.2 (ADR-0028): the pages run on the composite `(watermark, id)` cursor; only
  // `serverTime` is durable (step 6). v0.35 round 8: the loop is `lib/pull-loop.ts`, and a
  // skipped row on a page that began inside a tied watermark is fetched again next run
  // from a watermark strictly below the tie (`repairPointFor`).
  // v0.35 (ADR-0055 amendment 2): the stamp is taken before each request, so a row from a
  // page that was already on its way when a phone restore changed the note is skipped
  // (and its page fetched again next run) instead of writing the pre-restore row over it.
  // A row of a note a restore holds right now is skipped the same way.
  let stamp = noteWriteGate.pullStamp();
  const loop = await pullAllPages({
    since: pullStart(cursor, await getRepullFrom(db)),
    fetchPage: (since, sinceId) => {
      stamp = noteWriteGate.pullStamp();
      return api.listObjectsSince(since, sinceId);
    },
    store: async (obj) =>
      (await storePulledRow(noteWriteGate, stamp, obj.id, () => upsertFromServer(db, obj, knownTagIds))).repull,
    onPage: (pageNo) => mark(gen, `pull page ${pageNo}`),
    // v0.31.14: a 500-row page on a slow phone is still progress, row by row.
    onRow: (pulled, pageNo) => {
      if (pulled % MARK_EVERY_ROWS === 0) mark(gen, `pull page ${pageNo}, ${pulled} stored`);
    },
  });
  const pulled = loop.pulled;
  const serverTime = loop.serverTime ?? cursor;
  const repullFrom = loop.repullFrom;

  // 5. Tombstones — hard-delete the row AND its cached attachment files (D4 step 2/§5.7).
  // v0.20.1 (ADR-0027): `recordStreamTombstone` runs FIRST and the order is
  // load-bearing — it copies the type and capture time out of the row so the Capture
  // Stream can keep a Deletion Marker where the bubble was, and both are unreachable
  // once `hardDeleteObject` has run (desktop's tombstone carries only the id and the
  // purge time). It writes nothing for an Object this phone never held or that never
  // came from the Stream, so no branch is needed here.
  mark(gen, 'tombstones');
  // v0.35 round 8: a tombstone for a note a restore holds (or changed after this list was
  // asked for) is not applied now: the restore would write the row straight back. The
  // tombstone list reads from the committed cursor, so this run then leaves the cursor
  // where it was (step 6) and the next run sees the tombstone again.
  const tombstoneStamp = noteWriteGate.pullStamp();
  const tombstones = await api.listTombstonesSince(cursor);
  let deleted = 0;
  let tombstoneSkipped = false;
  for (const t of tombstones) {
    const applied = await noteWriteGate.pulledWrite(t.objectId, tombstoneStamp, async () => {
      await recordStreamTombstone(db, t.objectId, t.purgedAt);
      await deleteCachedAttachmentFiles(db, t.objectId);
      await hardDeleteObject(db, t.objectId);
    });
    if (!applied.applied) {
      tombstoneSkipped = true;
      continue;
    }
    deleted += 1;
    if (deleted % MARK_EVERY_ROWS === 0) mark(gen, `tombstones, ${deleted}/${tombstones.length}`);
  }
  // v0.35 round 13: a phone copy whose note is gone becomes a note of its own. A tombstone
  // does that for its own note, in its delete's transaction (`hardDeleteObject`); this
  // catches a copy left with no note some other way (a build before round 13). Never fails
  // the sync: on an error the copies stay where they are and the next run tries again.
  try {
    const kept = await rescueOrphanPhoneCopies(db);
    if (kept.length > 0) syncTrace(`run ${gen}: ${kept.length} phone copies of gone notes kept as notes`);
  } catch (e) {
    syncTrace(`run ${gen}: keeping phone copies of gone notes failed: ${String(e)}`);
  }

  // 6. Commit the cursor last, after everything above succeeded. v0.31.14: not by a run
  // the watch gave up on; a newer run may already have moved it further.
  if (!isCurrentRun(gen)) return { pulled, pushed, attachmentsPushed, tombstonesApplied: tombstones.length, errors };
  // v0.31.19: repair point first, cursor second, and the order is the whole point —
  // `lib/pull-cursor.ts` says why a death between the two statements must not be able to
  // leave an advanced cursor behind an unrecorded repair point.
  await commitPullPoint(
    { cursor: tombstoneSkipped ? cursor : serverTime, repullFrom },
    { repullFrom: (v) => setRepullFrom(db, v), cursor: (v) => setCursor(db, v) },
  );

  return { pulled, pushed, attachmentsPushed, tombstonesApplied: tombstones.length, errors };
}

/**
 * v0.35 round 10: push one note's pending changes, through the note write gate, and
 * report the push's own result (`lib/push-one.ts`). A 409 changes nothing locally: the
 * phone's edit stays pending for the caller to surface. Used by History and restore
 * instead of a full sync, so neither touches other notes.
 */
export async function pushOneNoteNow(noteId: string): Promise<PushOneResult> {
  const db = await getDb();
  return pushOneNote({
    loadPending: async () => (await listPendingPush(db)).find((r) => r.id === noteId) ?? null,
    send: (row) => api.pushObject(incomingFor(row)),
    clear: (row) => noteWriteGate.syncWrite(noteId, () => clearNeedsPush(db, row.id, row.modifiedAt)),
    conflictOf: (e) => (e instanceof ConflictError ? e.current : null),
    isUnreachable: isDesktopUnreachable,
    // Round 12: the same record a background sync leaves, for the note screen.
    recordRefusal: (row, current) => recordPushRefusal(db, row, current),
  });
}

/** D11: apply a mobile edit — LWW check happens server-side (409 -> take server row). */
export async function pushPatch(db: DB, id: string, patch: PatchRequest): Promise<void> {
  try {
    const updated = await api.patchObject(id, patch);
    await upsertFromServer(db, updated);
  } catch (e) {
    if (e instanceof ConflictError) {
      await upsertFromServer(db, e.current);
    } else {
      throw e;
    }
  }
}
