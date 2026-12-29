import type { DB } from '@op-engineering/op-sqlite';
import type { IncomingObject, PatchRequest, TesseractObject } from '@tesseract/shared';
import { SYNC_STATUS_RUNNING } from '@tesseract/shared';

import {
  api,
  ApiError,
  apiForPairing,
  checkCachedRoute,
  ConflictError,
  desktopTakesPartialMarkNow,
  isMissingRoute,
  partialMarkKnownNow,
  syncCompatibilityNow,
} from './client';
import { sendTrash } from '../lib/trash-send';
import { uuidv7 } from '../lib/uuid';
import { getDb } from '../db';
import {
  claimTrash,
  forgetTrash,
  keepRefusedText,
  listDueTrash,
  giveBackTrash,
  clearAttachmentNeedsPush,
  clearNeedsPush,
  applyTombstone,
  listPendingAttachmentPush,
  listPendingPush,
  loadKnownTagIds,
  recordPushRefusal,
  replaceCollections,
  rescueOrphanPhoneCopies,
  replaceTags,
  takeRefusedRow,
  applyKeptTranscript,
  ackSentOverrides,
  mergeServedOverrides,
  pendingOverrides,
  rederiveForScript,
  upsertFromServer,
} from '../db/queries';
import { commitPullPoint, pullStart } from '../lib/pull-cursor';
import { pullAllPages } from '../lib/pull-loop';
import { pushOneNote, type PushOneResult } from '../lib/push-one';
import { pushPendingRows } from '../lib/push-loop';
import { pushedContentFormat } from '../lib/phone-copy-rescue';
import { sendPendingSnapshot, noteWriteGate, storePulledRow } from '../lib/note-session';
import { commentPushField } from '../lib/bookmark-comment';
import {
  desktopKeptItsTranscript,
  pushedTranscriptBy,
  pushedTranscriptSegments,
  pushedTranscriptVersion,
} from '../lib/transcription-mode';
import { pushedSpeechLanguages } from '../db/speechLanguages';
import { answerDesktopError } from '../db/pushSql';
import { pushedTranscriptOriginal, pushedUserEditAndView } from '../lib/hindi-transcript';
import { hindiScriptStore } from '../lib/hindi-script-store';
import { rederiveQueue } from '../lib/rederive-queue';
import { isDesktopUnreachable, PairingChangedError, SyncRunSupersededError, type RunOwner } from '../lib/reachability';
import { isSyncPaused, SyncPausedError } from '../lib/sync-compat';
import {
  SYNC_WATCH_INTERVAL_MS,
  SyncStalledError,
  syncStalled,
  type SyncProgress,
} from '../lib/sync-watchdog';
import { deleteCachedAttachmentFiles } from './attachments';
import { reportSyncOutcome } from './sync-report';
import { adoptDataVaultIfUnset } from '../db/vault-switch';
import { LAST_SYNC_AT_KEY, LAST_SYNC_STATUS_KEY, recordSyncStatus } from '../db/syncStatusSql';
import { holdPulledPageForDeviceTest, type HoldFiles } from '../lib/pull-hold';
import { File as FsFile, Paths } from 'expo-file-system';
import { assertBound, bindToPairing, LocalVaultMismatchError } from '../db/pairingBound';
import { getCredentialGeneration, isCredentialCurrent, loadPairing } from '../lib/pairing-store';
import { msSince, syncTrace } from './sync-trace';

/** v0.37.1 round 10 (ADR-0059): what ends a run at once. No desktop anywhere (v0.31.8 (D)), or a
 *  desktop on another sync protocol: every later step would fail the same way, and the rows not
 *  yet sent keep `needs_push`. */
function endsRun(e: unknown): boolean {
  return isDesktopUnreachable(e) || isSyncPaused(e);
}

/** Whether a file is on the phone. One that can't be looked at counts as there: it may be the only copy. */
function fileIsHere(path: string): boolean {
  try {
    return new FsFile(path).exists;
  } catch {
    return true;
  }
}

/** `lib/pull-hold.ts`'s files, in the app's files dir. */
function deviceHoldFiles(): HoldFiles {
  return {
    dirUri: Paths.document.uri,
    exists: (name) => new FsFile(Paths.document, name).exists,
    remove: (name) => new FsFile(Paths.document, name).delete(),
  };
}

const CURSOR_KEY = 'tesseract.syncCursor';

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

/** v0.37.2 (review round 2): whether no run started since the abandonment that bumped the run
 *  number to `abandonedAt` (`runSync` bumps it again for every new run). */
function abandonmentStillCurrent(abandonedAt: number): boolean {
  return abandonedAt === runGeneration;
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
  const pairingGeneration = getCredentialGeneration();
  const run = watchForStall(gen, pairingGeneration, runSyncRecorded(gen)).then(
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
function watchForStall(gen: number, pairingGeneration: number, run: Promise<SyncResult>): Promise<SyncResult> {
  return new Promise<SyncResult>((resolve, reject) => {
    const watch = setInterval(() => {
      if (!syncStalled(progress, Date.now())) return;
      clearInterval(watch);
      const stalled = new SyncStalledError(progress.step);
      syncTrace(`run ${gen}: ${stalled.message}`);
      // The abandoned run may still finish; nothing it writes about itself counts now.
      runGeneration += 1;
      // v0.37.2 (review round 2): the status belongs to this abandonment; a run started since
      // owns the header, so the write is skipped once one has (`recordAbandoned`).
      void recordAbandoned(String(stalled), pairingGeneration, runGeneration);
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
async function recordAbandoned(status: string, pairingGeneration: number, abandonedAt: number): Promise<void> {
  try {
    const db = await getDb();
    await recordSyncStatus(db, status, Date.now(), () => isCredentialCurrent(pairingGeneration) && abandonmentStillCurrent(abandonedAt));
  } catch {
    // the trace line above still says it
  }
}

/** Record every attempt's outcome — a thrown transport error (desktop
 * unreachable) is an outcome too, not just a rejection to swallow. */
/**
 * v0.37.1 round 12 (review of round 11, finding 2): the pairing a run belongs to. Every request
 * the run sends is bound to its credential (`apiForPairing`) and every write it makes to its
 * Vault and credential (`bindToPairing`), so a re-pair mid-run (Start fresh or not) ends the run
 * with `PairingChangedError`: nothing of the previous Vault — a page, a cursor, an acknowledgement
 * or a retry — reaches the new one.
 */
interface RunPairing {
  generation: number;
  vaultId: string | undefined;
  db: DB;
  client: ReturnType<typeof apiForPairing>;
  /** v0.37.2 (review round 2): the run's ownership of what it starts, or undefined (no run). */
  owner?: RunOwner;
}

export async function pairingForRun(
  generation = getCredentialGeneration(),
  // v0.37.2 (review B3): for a sync run, whether it is still the current run. Every write it makes
  // checks this inside its own serialized transaction (`assertBound`), so a run the watch gave up
  // on never writes a page, an acknowledgement or a cursor after a newer run's.
  isRunCurrent?: () => boolean,
): Promise<RunPairing> {
  if (!isCredentialCurrent(generation)) throw new PairingChangedError();
  const pairing = await loadPairing();
  const db = await getDb();
  const binding = {
    // No pairing: no request can be sent either; an id no Vault has refuses every write.
    vaultId: pairing?.vaultId ?? '\u0000unpaired',
    isCurrent: () => isCredentialCurrent(generation),
    isRunCurrent,
  };
  if (pairing) await assertBound(db.execute, binding);
  return {
    generation,
    vaultId: pairing?.vaultId,
    db: bindToPairing(db, binding),
    // v0.37.2 (review round 2): the run's requests and the probes they send are its own too.
    client: apiForPairing(generation, isRunCurrent),
    owner: isRunCurrent,
  };
}

async function runSyncRecorded(gen: number): Promise<SyncResult> {
  // v0.31.15 (ADR-0051): a phone paired before the notes' Vault was recorded learns it
  // here, so a later pairing with another Vault knows to ask.
  mark(gen, 'load pairing');
  const generation = getCredentialGeneration();
  const run = await pairingForRun(generation, () => isCurrentRun(gen)).catch(async (e: unknown) => {
    if (e instanceof LocalVaultMismatchError && isCurrentRun(gen)) {
      const db = await getDb();
      // v0.37.2 (review round 2): checked again in the queued transaction, after its wait.
      await recordSyncStatus(db, e.message, Date.now(), () => isCredentialCurrent(generation) && isCurrentRun(gen));
    }
    throw e;
  });
  const { db, client } = run;
  if (run.vaultId) await adoptDataVaultIfUnset(run.vaultId, db);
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
  await checkCachedRoute(run.owner);
  // v0.27: say that a run has begun. This is the only way the desktop can ever show
  // "syncing right now" — it is not on this wire until the phone puts it there, and a
  // report sent only at the end could never tell an in-flight run from a finished one.
  // Deliberately NOT written to `sync_meta`: the phone has `isSyncing` for its own dot
  // and must not persist a status that a crash would leave behind.
  mark(gen, 'report running');
  await reportSyncOutcome(SYNC_STATUS_RUNNING, client);
  try {
    const result = await runSyncInner(gen, errors, run);
    const status = result.errors[0] ?? 'ok';
    // v0.31.14: a run the watch gave up on says nothing about itself any more.
    if (!isCurrentRun(gen)) return result;
    await setMeta(db, LAST_SYNC_AT_KEY, String(Date.now()));
    await setMeta(db, LAST_SYNC_STATUS_KEY, status);
    // v0.27 (ADR-0042): the same sentence the phone's own dot reads, sent on to the
    // desktop so its Inbox pill can stop guessing. After the local write, never
    // before — the phone's account of itself must survive a desktop that is gone.
    mark(gen, 'report outcome');
    await reportSyncOutcome(status, client);
    return result;
  } catch (e) {
    if (!isCurrentRun(gen)) {
      // v0.37.2 (review round 3, S3): the trace the device check reads.
      if (e instanceof SyncRunSupersededError) syncTrace(`run ${gen}: superseded, wrote nothing more (${e.message})`);
      throw e;
    }
    // Round 12: a run whose pairing has gone says nothing about itself: its status describes the
    // previous Vault, and the database it would be written to may already be the new one's.
    if (e instanceof PairingChangedError) throw e;
    await setMeta(db, LAST_SYNC_AT_KEY, String(Date.now()));
    const swallowed = errors.length > 0 ? ` (also: ${errors.join('; ')})` : '';
    // v0.37.1 round 10 (ADR-0059): a paused sync says only which device to update; it is the
    // status the Stream header and the desktop's Settings → Phone sync both show.
    const status = isSyncPaused(e) ? e.message : `${String(e)}${swallowed}`;
    await setMeta(db, LAST_SYNC_STATUS_KEY, status);
    // The failure path reports too, for the runs that failed for some *other* reason — a
    // conflict, a bad row, a full disk — where the desktop is right there and has no
    // other way to learn what went wrong. v0.31.8: not when the run ended because no
    // desktop could be found; that report could only fail, and could walk again to do it.
    if (!isDesktopUnreachable(e)) {
      mark(gen, 'report failure');
      await reportSyncOutcome(status, client);
    }
    throw e;
  }
}

/**
 * D4/v0.15 Part A: push-before-pull-cursor-commit. Order:
 *  1. Push every `needs_push=1` row (POST if never seen server-side is indistinguishable
 *     from PATCH at this layer — mobile always POSTs; the server's upsert-by-id makes a
 *     repeat POST of an already-existing row a safe no-op-if-identical / update otherwise).
 *  2. Push pending attachments. (The deletes made here go just before step 4, v0.45.1.)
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
 *  the single-note push (`pushOneNote`, v0.35 round 10). Async since v0.37: whether the
 *  Incomplete mark may go up depends on the desktop's `/health` answer. */
async function incomingFor(obj: PendingRow, owner?: RunOwner): Promise<IncomingObject> {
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
    // v0.37 (review of 2026-12-09, S4): the Incomplete mark only to a desktop that knows it.
    ...pushedTranscriptBy(
      obj.type,
      obj.transcriptBy,
      obj.transcriptBy === 'mobile_partial' && (await desktopTakesPartialMarkNow(owner)),
    ),
    // v0.31.31 (ADR-0054): the transcript's segments, when it has some.
    ...pushedTranscriptSegments(obj.type, obj.transcriptSegments),
    // v0.37 (review of 2026-12-09, N-a): the words' version, with a 'user' transcript.
    ...pushedTranscriptVersion(obj.type, obj.transcriptBy, obj.transcriptEditedAt),
    // v0.37 (ADR-0060): the memo's speech languages, fixed at capture, so the desktop
    // finalises it in them. Omitted for a memo from before the column (English).
    ...pushedSpeechLanguages(obj.type, obj.speechLanguagesColumn),
    // v0.37.1 (ADR-0060, 2026-12-10): the recognizer's own text, when the memo has one; the
    // desktop stores it beside the pushed transcript and shows it in its own script.
    ...pushedTranscriptOriginal(obj.type, obj.transcriptOriginal, obj.transcriptOriginalStale === true),
    // v0.37.1 round 4: the kept edit and the view.
    ...pushedUserEditAndView(obj.type, obj.transcriptUserEdit, obj.transcriptView),
    // v0.35 round 13: a markdown body says so, or a push that creates the row (a phone copy
    // kept as a note of its own, `lib/phone-copy-rescue.ts`) would store markdown text as
    // Tiptap. The desktop ignores it on an update, so a stored format never changes.
    ...pushedContentFormat(obj.contentFormat),
  };
}

type PendingRow = Awaited<ReturnType<typeof listPendingPush>>[number];

/**
 * v0.31.10: the desktop keeps its own transcript over a draft push and answers with the row it
 * kept. If that transcript was already pulled while this row waited to push (the pull skips
 * unpushed rows), the cursor is past it and no later pull brings it back, so the row is taken
 * after step 3. v0.31.11: the same for a `desktop_pending` memo pushed again (a rename) after
 * the desktop transcribed it. v0.37 (review of 2026-12-09, N-a): with both contents, so a
 * 'user' push answered with other 'user' words (the desktop's newer edit) is taken too. The
 * payload is the one sent. Returns the desktop's row when it kept its transcript.
 */
function keptTranscriptAnswer(incoming: IncomingObject | undefined, answer: unknown): TesseractObject | null {
  const stored = answer as TesseractObject | undefined;
  if (!incoming || !stored) return null;
  return desktopKeptItsTranscript(incoming.transcriptBy, stored.transcriptBy, incoming.content, stored.content) ? stored : null;
}

async function runSyncInner(gen: number, errors: string[], run: RunPairing): Promise<SyncResult> {
  // v0.37.1 round 12 (review of round 11, finding 2): this run's pairing, for every request and
  // write below (`pairingForRun`).
  const { db, client: api } = run;
  let pushed = 0;

  // 0. v0.37.1 round 10 (ADR-0059): sync only with a desktop on this phone's sync protocol.
  // Otherwise nothing is pushed or pulled: every unsent row and file keeps `needs_push`, the
  // cursor stays where it was, and the run's status names the device to update.
  mark(gen, 'check sync protocol');
  const compat = await syncCompatibilityNow(run.generation, run.owner);
  if (!compat.ok) throw new SyncPausedError(compat.update, (await loadPairing())?.desktopName);

  // 1. Push. v0.35 round 12: the loop and how it reads each answer are `lib/push-loop.ts`.
  // A 200 is not proof of delivery: the desktop answers 200 with its own newer row when its
  // last-writer-wins check refused the push (`refusedBy`), exactly as for a 409. A refused
  // Note stays pending (the pull then skips it, so nothing writes over the phone's text)
  // and its refusal is recorded for the note screen, which points to History; another
  // type takes the desktop's row after step 3. v0.31.8 (D): no desktop anywhere ends the
  // run (`pushPendingRows` throws); the unpushed rows keep `needs_push` for the next run.
  const pushStamp = noteWriteGate.pullStamp();
  const pending = await listPendingPush(db);
  // v0.37.1 round 11 (review finding 1): each with the revision that went up. Acknowledged only
  // when its answer is applied (step 3b), in the same transaction.
  const keptByDesktop: { obj: TesseractObject; sentModifiedAt: number }[] = [];
  // v0.37: what each row's push sent, for the kept-transcript check after delivery.
  const sentPayloads = new Map<string, IncomingObject>();
  const pushStep = await pushPendingRows(pending, {
    onRow: (n, total) => mark(gen, `push ${n}/${total}`),
    send: async (row) => {
      // v0.37.2 (review B3): a run the watch gave up on sends nothing more; `endsRun` ends it.
      if (!isCurrentRun(gen)) throw new SyncRunSupersededError();
      // A restore waits for a push already sent; an older snapshot must never be sent
      // after the restore has changed the note, even if the desktop clock is behind.
      return sendPendingSnapshot(noteWriteGate, pushStamp, row.id, async () => {
        const incoming = await incomingFor(row, run.owner);
        sentPayloads.set(row.id, incoming);
        return api.pushObject(incoming);
      });
    },
    conflictOf: (e) => (e instanceof ConflictError ? e.current : null),
    // v0.37.1 round 10: a protocol refusal mid-run (the desktop changed since the check) ends
    // the run like no desktop does; the rows not sent keep `needs_push`.
    isUnreachable: endsRun,
    // v0.31.19: the version that went up, not the row's version now. An edit the user
    // made while this push was out keeps its flag and goes next run (`db/pushSql.ts`).
    // v0.35 round 8: through the note write gate, which a restore's hold waits for.
    // v0.37.1 round 11 (review finding 1): not when the desktop answered with the transcript it
    // kept. That row stays pending until step 3b writes the answer and clears the flag together,
    // for this revision only; a hand edit saved in between is then neither replaced nor marked
    // sent, and a run that stops first sends the row again.
    delivered: async (row, answer) => {
      const stored = keptTranscriptAnswer(sentPayloads.get(row.id), answer);
      if (stored) {
        keptByDesktop.push({ obj: stored, sentModifiedAt: row.modifiedAt });
        return;
      }
      // v0.37.2 review round 2 (B2): the answer's desktop-owned reason goes in with the ack.
      await noteWriteGate.syncWrite(row.id, () => clearNeedsPush(db, row.id, row.modifiedAt, answerDesktopError(answer)));
    },
    keepRefused: async (row, current) => {
      syncTrace(`run ${gen}: push ${row.id} refused, desktop row is newer; kept pending`);
      await recordPushRefusal(db, row, current);
    },
  });
  errors.push(...pushStep.errors);
  pushed = pushStep.pushed;

  // 2. Push pending attachments (D4 step 4/D7) — after object rows exist
  // server-side (the attachment's `objectId` must already be there).
  let attachmentsPushed = 0;
  const pendingAttachments = await listPendingAttachmentPush(db);
  let uploadNo = 0;
  // v0.45.1: files that will never go up, for the deletes that wait for them (step 3c).
  // By Object: `waiting` for one that merely failed this time, which no other file's trouble excuses.
  const fileTroubles = new Map<string, Set<'too-big' | 'gone' | 'waiting'>>();
  for (const att of pendingAttachments) {
    uploadNo += 1;
    // v0.37.2 (review B3): nor uploads anything more.
    if (!isCurrentRun(gen)) throw new SyncRunSupersededError();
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
      if (endsRun(e)) throw e; // v0.31.8 (D), see the push loop
      const trouble = e instanceof ApiError && e.status === 413 ? 'too-big' : fileIsHere(att.localPath) ? 'waiting' : 'gone';
      fileTroubles.set(att.objectId, (fileTroubles.get(att.objectId) ?? new Set()).add(trouble));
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
    if (endsRun(e)) throw e; // v0.31.8 (D)
    errors.push(`tags: ${String(e)}`);
  }
  mark(gen, 'collections');
  try {
    const collections = await api.listCollections();
    await replaceCollections(db, collections);
  } catch (e) {
    if (endsRun(e)) throw e; // v0.31.8 (D)
    errors.push(`collections: ${String(e)}`);
  }

  // v0.37.1 round 3 (2026-12-12): the personal romanizations — this phone's new ones sent, the
  // desktop's merged (newer wins per word). Before the pull, so the rows it brings are derived
  // with them. An older desktop has no route (404): nothing to do. Never fails the run.
  mark(gen, 'romanize overrides');
  try {
    const pending = await pendingOverrides(db);
    const served = pending.length > 0 ? await api.putRomanizeOverrides({ overrides: pending }) : await api.listRomanizeOverrides();
    // Round 7 (review S4): exactly what was sent stops being pending; a choice made while it
    // was out stays pending and goes next time.
    if (pending.length > 0) await ackSentOverrides(db, pending);
    await mergeServedOverrides(db, served.overrides ?? []);
  } catch (e) {
    if (endsRun(e)) throw e;
    syncTrace(`run ${gen}: romanize overrides skipped: ${String(e)}`);
  }

  // v0.37.1 fix round 2 (NEW-5): the voice memos this run wrote from the desktop — the two
  // takes below and the pull (step 4) — the only ones an ordinary sync re-derives.
  const pulledMemoIds: string[] = [];
  // 3b. v0.31.10: rows whose marked push the desktop answered with its own transcript
  // (step 1). After step 3, so their Collection is here; before step 4, so a newer
  // pulled copy of the same row still lands last.
  // v0.37.1 round 11 (review finding 1): written and acknowledged together, only while the row
  // is still the revision sent (`applyKeptTranscript`). A failure leaves it pending, sent again.
  for (const { obj, sentModifiedAt } of keptByDesktop) {
    if (obj.type === 'voice_memo') pulledMemoIds.push(obj.id);
    try {
      const written = await noteWriteGate.syncWrite(obj.id, () =>
        applyKeptTranscript(db, obj, sentModifiedAt, partialMarkKnownNow()),
      );
      if (!written) syncTrace(`run ${gen}: push ${obj.id} answered with the desktop's transcript; edited since, kept`);
    } catch (e) {
      // v0.37.2 (review round 2): a superseded run stops here, not at its next fetch.
      if (e instanceof SyncRunSupersededError) throw e;
      errors.push(`kept ${obj.id}: ${String(e)}`);
    }
  }
  // v0.35 round 12: a refused push of another type than a Note takes the desktop's row
  // (last-writer-wins), here for the same reason: its Collection may only just have
  // arrived. Only while the phone's row is still the refused revision (`takeRefusedRow`);
  // a newer phone edit keeps its flag and is pushed next run. Through the write gate, as
  // every push-side write of a row is.
  for (const { row, current } of pushStep.takeDesktop) {
    if (current.type === 'voice_memo') pulledMemoIds.push(current.id);
    try {
      const taken = await noteWriteGate.syncWrite(row.id, () =>
        takeRefusedRow(db, current, row.modifiedAt, partialMarkKnownNow()),
      );
      syncTrace(`run ${gen}: push ${row.id} refused, desktop row is newer; ${taken ? 'took it' : 'edited since, kept'}`);
    } catch (e) {
      // Nothing committed: the row is still pending and is sent again next run.
      if (e instanceof SyncRunSupersededError) throw e; // v0.37.2 (review round 2)
      errors.push(`take ${row.id}: ${String(e)}`);
    }
  }

  // 3c. v0.45.1 (ADR-0066): the deletes made here. After step 3b, whose answers are from before the
  // delete and would bring the row back once its promise is gone; before the pull, whose rows then say so.
  const refusedNotes = new Set(pushStep.keptPending.map((row) => row.id));
  const trashStep = await sendTrash(await listDueTrash(db, Date.now()), {
    onItem: (n, total) => mark(gen, `trash ${n}/${total}`),
    wasRefused: (id) => refusedNotes.has(id),
    fileTrouble: (id) => {
      const troubles = fileTroubles.get(id);
      if (!troubles) return null;
      return troubles.has('too-big') ? 'too-big' : troubles.has('waiting') ? null : 'gone';
    },
    giveBack: (item) => giveBackTrash(db, item),
    keepRefusedText: (id) => keepRefusedText(db, id, uuidv7()),
    claim: (item) => claimTrash(db, item),
    send: (id) => {
      if (!isCurrentRun(gen)) throw new SyncRunSupersededError();
      return api.trashObject(id);
    },
    forget: (item) => forgetTrash(db, item),
    isTooOld: isMissingRoute,
    endsRun,
  });
  // First: the status shows one error, and these say what to do about it.
  errors.unshift(...trashStep.errors);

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
    fetchPage: async (since, sinceId) => {
      stamp = noteWriteGate.pullStamp();
      const page = await api.listObjectsSince(since, sinceId);
      // v0.37.2 (review round 3, S3): the test app's device hook for the superseded-run check; a
      // no-op anywhere else (`lib/pull-hold.ts`).
      await holdPulledPageForDeviceTest(deviceHoldFiles, (line) => syncTrace(`run ${gen}: ${line}`));
      return page;
    },
    store: async (obj) => {
      if (obj.type === 'voice_memo') pulledMemoIds.push(obj.id);
      return (await storePulledRow(noteWriteGate, stamp, obj.id, () => upsertFromServer(db, obj, knownTagIds, partialMarkKnownNow())))
        .repull;
    },
    onPage: (pageNo) => mark(gen, `pull page ${pageNo}`),
    // v0.31.14: a 500-row page on a slow phone is still progress, row by row.
    onRow: (pulled, pageNo) => {
      if (pulled % MARK_EVERY_ROWS === 0) mark(gen, `pull page ${pageNo}, ${pulled} stored`);
    },
  });
  const pulled = loop.pulled;
  // v0.37.1 (ADR-0060, 2026-12-10): the pulled memos (and any whose script changed while this
  // phone was away) shown in this phone's Hindi script. Its own copy only: no version, no push.
  // Never fails the run: a memo left in the other script is shown as stored, never wrong.
  try {
    await hindiScriptStore.ready();
    // Fix round 1 (S6, S10): through the one queue the setting change uses, and only the pulled
    // memos unless the last full pass was in another script.
    const rederived = await rederiveQueue.run(() =>
      rederiveForScript(db, () => hindiScriptStore.get().value, pulledMemoIds),
    );
    if (rederived > 0) syncTrace(`run ${gen}: ${rederived} Hindi transcript(s) shown in the current script`);
  } catch (e) {
    syncTrace(`run ${gen}: re-deriving Hindi transcripts failed: ${String(e)}`);
  }
  const serverTime = loop.serverTime ?? cursor;
  const repullFrom = loop.repullFrom;

  // 5. Tombstones — hard-delete the row AND its cached attachment files (D4 step 2/§5.7).
  // The bound transaction records the marker and deletes the Object before files are unlinked.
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
      const paths = await applyTombstone(db, t.objectId, t.purgedAt, fileIsHere);
      if (isCredentialCurrent(run.generation)) deleteCachedAttachmentFiles(paths);
    });
    if (!applied.applied) {
      tombstoneSkipped = true;
      continue;
    }
    deleted += 1;
    if (deleted % MARK_EVERY_ROWS === 0) mark(gen, `tombstones, ${deleted}/${tombstones.length}`);
  }
  // v0.35 round 13: a phone copy whose note is gone becomes a note of its own. A tombstone
  // does that for its own note, in its delete's transaction (`applyTombstone`); this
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
export async function pushOneNoteNow(noteId: string, generation?: number): Promise<PushOneResult> {
  // v0.37.1 round 12: bound to the pairing it starts under, like a sync run.
  const { db, client: api } = await pairingForRun(generation);
  return pushOneNote({
    loadPending: async () => (await listPendingPush(db)).find((r) => r.id === noteId) ?? null,
    send: async (row) => api.pushObject(await incomingFor(row)),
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
    await upsertFromServer(db, updated, undefined, partialMarkKnownNow());
  } catch (e) {
    if (e instanceof ConflictError) {
      await upsertFromServer(db, e.current, undefined, partialMarkKnownNow());
    } else {
      throw e;
    }
  }
}
