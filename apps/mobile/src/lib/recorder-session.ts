// v0.37 (ADR-0058, 2026-12-12 amendment; fix round 1, 2026-12-13): the file and native half
// of interrupted recordings. The rules are the pure `lib/recording-interrupt.ts`; this file
// applies them to the files audio-studio writes and to `recorder-state.json`, and logs every
// decision to logcat (`adb logcat -s TesseractShare`, lines starting `recorder:`).
//
// In doubt, the audio is kept and the card shown. Every transition that the next launch must
// know about is written to the state file **before** anything is started, moved or deleted,
// and a failed write aborts the operation with the files untouched. Finishing is a record of
// its own (`FinishingPlan`, with the memo's object and attachment ids) that lives until the
// memo's database rows exist: place the file(s) → the caller writes the rows → `ackFinishing`
// deletes the sources and only then forgets the record. A kill anywhere in between replays
// with the same ids. A delete that fails is remembered (`pendingDeletes`) and retried, never
// forgotten, so a part the user discarded is never adopted again.
//
// Every change to the state runs one at a time (`serial`): the mount's settle, a start, a stop
// and the card's buttons can all be in flight together.

import { Directory, File, Paths } from 'expo-file-system';

import { memoDurationMs, mp4DurationMs } from '@/lib/memo-duration';
import {
  blocksNewRecording,
  INTERRUPTED_FIRST_TOAST,
  cardFor,
  EMPTY_RECORDER_STATE,
  exitReasonName,
  isJoiningName,
  isLegacyAacName,
  isLegacyRecordingName,
  joiningName,
  killVerdict,
  nextPartIndex,
  parsePartName,
  parseRecorderState,
  parseTaskRemovedMarker,
  partStem,
  planWavJoin,
  unclaimedFiles,
  type ExitRecord,
  type InterruptedCard,
  type KillProbe,
  type PendingDelete,
  type RecorderSession,
  type RecorderState,
  type RecordingPart,
  type TaskRemovedMarker,
} from '@/lib/recording-interrupt';
import { uuidv7 } from '@/lib/uuid';
import { AUDIO_STUDIO_HEADER_BYTES, le32, MIN_RESCUE_MS, planWavRepair, recordedAtFromName } from '@/lib/wav-repair';
import {
  currentProcessId,
  readHardwareProfile,
  readRecentExits,
  setRecordingToken,
  startTaskWatch,
  stopTaskWatch,
} from '@modules/pipeline-service';
import { shareLog } from '@modules/share-intent';

/** Where memos keep their audio. */
export const MEMOS_DIR = new Directory(Paths.document, 'memos');

/** audio-studio's working folder: its default output directory is the app's files dir
 *  (`AudioRecorderManager.createRecordingFile`), which is expo's `Paths.document`. */
const WORK_DIR = Paths.document;

export const STATE_FILE = new File(Paths.document, 'recorder-state.json');
/** v0.45.1: the same record, written first. A process killed in the middle of a write damages one of the two,
 *  never both; once a memo's audio is in `memos/` the record is all that names it. */
export const STATE_SPARE = new File(Paths.document, 'recorder-state.spare.json');

/** Written by `RecorderTaskWatchService.onTaskRemoved` (pipeline-service). */
const MARKER_FILE = new File(Paths.document, 'recorder-task-removed');

/** How much of a part is copied per read when joining (1 MiB, ~33 s of 16 kHz mono). */
const JOIN_CHUNK = 1 << 20;

/** The process-state summary once no part is recording: matches no part's token. */
const IDLE_TOKEN = 'idle';

/** A memo made from a recording: its files, and the database ids its rows must have (the same
 *  on every replay, so a second delivery finds them instead of making a second memo). */
export type CapturedMemo = {
  /** Stable client id; also the audio filename stem. */
  clientId: string;
  objectId: string;
  attachmentId: string;
  /** The kept, listenable copy (the memo's audio): the M4A, or the WAV when the memo has
   *  none (an interrupted or joined recording). */
  localAudioPath: string;
  /** Raw WAV — transcription input. */
  wavPath: string;
  durationMs: number;
  recordedAt: number;
};

export function recorderLog(message: string): void {
  shareLog(`recorder: ${message}`);
}

function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

export function makeClientId(): string {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * Move `src` to `dest`, tolerating the move having already happened.
 *
 * expo-file-system's `File.move` defaults to `overwrite: false` and throws "Destination
 * already exists" rather than clobbering — right default, but it makes the call
 * non-idempotent, and finalising a recording is exactly the operation that can arrive twice
 * (`finalizeRef` in `useMemoRecorder`, and a replay after a kill). If the destination is there
 * and the source is gone, the earlier attempt already did this; that is success, not a
 * failure. `overwrite: true` would be the wrong fix — it would let a genuine second recording
 * quietly destroy the first one's audio.
 */
export async function moveOnce(src: File, dest: File): Promise<void> {
  if (!src.exists && dest.exists) return;
  await src.move(dest);
}

/** The m4a's own length in ms, from its `mvhd` box (`lib/memo-duration.ts`); null if it
 *  can't be read. A few small synchronous reads of box headers, never the audio. */
function m4aDurationMs(file: File): number | null {
  try {
    const size = file.size ?? 0;
    if (size <= 0) return null;
    const handle = file.open();
    try {
      return mp4DurationMs((offset, length) => {
        handle.offset = offset;
        return handle.readBytes(Math.max(0, Math.min(length, size - offset)));
      }, size);
    } finally {
      handle.close();
    }
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------------------------
// State

let queue: Promise<unknown> = Promise.resolve();

/** Run state changes one at a time, in call order. */
function serial<T>(fn: () => T | Promise<T>): Promise<T> {
  const run = queue.then(fn, fn);
  queue = run.catch(() => undefined);
  return run;
}

/** Recordings this process is finishing right now: never shown as cards, never cleaned. */
const inFlight = new Set<string>();

/** The stored record, or its spare when a write to it was cut short. Throws when it can't be read. */
function readStored(): { state: RecorderState; quarantined: number } {
  const read = (file: File) => {
    const text = file.exists ? file.textSync() : null;
    // A write killed right after it began leaves an empty file, which is not "nothing recorded".
    return text === '' ? { state: EMPTY_RECORDER_STATE, quarantined: 1 } : parseRecorderState(text);
  };
  const stored = read(STATE_FILE);
  if (stored.quarantined === 0 || !STATE_SPARE.exists) return stored;
  const spare = read(STATE_SPARE);
  return spare.quarantined === 0 ? spare : stored;
}

/** The last `readState` could not read the record, so what it returned says nothing about it. Every change
 *  reads right before it writes; `writeState` refuses to put that answer over the real record. */
let unread = false;

function readState(): RecorderState {
  unread = false;
  try {
    const { state, quarantined } = readStored();
    if (quarantined > 0) recorderLog(`state: ${quarantined} invalid entr${quarantined === 1 ? 'y' : 'ies'} quarantined; their audio is found by name`);
    return state;
  } catch (e) {
    unread = true;
    recorderLog(`state unreadable (${errText(e)}); nothing is written over it`);
    return EMPTY_RECORDER_STATE;
  }
}

/** Writes the state or throws: a transition the next launch must know about never goes ahead
 *  on a failed write (the caller aborts with the files untouched). */
function writeState(state: RecorderState): void {
  try {
    if (unread) throw new Error('the stored one could not be read');
    if (!state.active && state.interrupted.length === 0 && state.pendingDeletes.length === 0) {
      if (STATE_FILE.exists) STATE_FILE.delete();
      if (STATE_SPARE.exists) STATE_SPARE.delete();
      return;
    }
    const text = JSON.stringify(state);
    STATE_SPARE.write(text);
    STATE_FILE.write(text);
  } catch (e) {
    recorderLog(`state write failed: ${errText(e)}`);
    throw new Error('Could not save the recording state. The recording was kept.');
  }
}

/** For writes whose failure leaves nothing unsafe (a cleanup the next launch redoes). */
function tryWriteState(state: RecorderState): boolean {
  try {
    writeState(state);
    return true;
  } catch {
    return false;
  }
}

function workFile(name: string): File {
  return new File(WORK_DIR, name);
}

function memosFile(name: string): File {
  return new File(MEMOS_DIR, name);
}

function fileOf(p: PendingDelete): File {
  return p.dir === 'work' ? workFile(p.name) : memosFile(p.name);
}

/** Delete, or remember the name for a later retry. Returns the pending list to keep. */
function deleteOrDefer(pending: PendingDelete[], target: PendingDelete, why: string): PendingDelete[] {
  const file = fileOf(target);
  try {
    if (file.exists) {
      file.delete();
      recorderLog(`deleted ${target.name} (${why})`);
    }
    if (!file.exists) return pending.filter((p) => !(p.dir === target.dir && p.name === target.name));
  } catch (e) {
    recorderLog(`could not delete ${target.name} (${errText(e)}); retried later`);
  }
  return pending.some((p) => p.dir === target.dir && p.name === target.name) ? pending : [...pending, target];
}

/** Every work-dir file a part names (its WAV, its own AAC). */
function partFiles(part: RecordingPart): PendingDelete[] {
  const out: PendingDelete[] = [{ dir: 'work', name: part.wav }];
  if (part.m4a) out.push({ dir: 'work', name: part.m4a });
  else if (!part.legacy) out.push({ dir: 'work', name: part.wav.replace(/\.wav$/, '.m4a') });
  return out;
}

function readHead(file: File): { head: Uint8Array; size: number } {
  const size = file.size ?? 0;
  const handle = file.open();
  try {
    return { head: handle.readBytes(Math.min(AUDIO_STUDIO_HEADER_BYTES, size)), size };
  } finally {
    handle.close();
  }
}

/** Complete a WAV's header in place (audio-studio leaves both sizes 0 until its stop); its
 *  length in ms, or null when it is not audio-studio's layout or too long for a RIFF header
 *  (`planWavRepair`; such a file is left untouched). Throws on an I/O failure. */
function repairPart(file: File): number | null {
  const size = file.size ?? 0;
  const handle = file.open();
  try {
    const plan = planWavRepair(handle.readBytes(Math.min(AUDIO_STUDIO_HEADER_BYTES, size)), size);
    if (!plan) return null;
    if (plan.needsRepair) {
      handle.offset = 4;
      handle.writeBytes(le32(plan.riffSize));
      handle.offset = 40;
      handle.writeBytes(le32(plan.dataSize));
    }
    return plan.durationMs;
  } finally {
    handle.close();
  }
}

function lastWriteOf(file: File): number | null {
  try {
    const t = file.lastModified;
    return typeof t === 'number' && t > 0 ? t : null;
  } catch {
    return null;
  }
}

function readMarker(): TaskRemovedMarker | null {
  try {
    return MARKER_FILE.exists ? parseTaskRemovedMarker(MARKER_FILE.textSync()) : null;
  } catch {
    return null;
  }
}

function readProbe(marker: TaskRemovedMarker | null): KillProbe {
  const raw = readRecentExits(16);
  const exits: ExitRecord[] | null =
    raw?.map((e) => ({
      pid: e.pid,
      reason: e.reason,
      timestamp: e.timestamp,
      description: e.description ?? null,
      processName: e.processName ?? null,
      summary: e.summary ?? null,
    })) ?? null;
  const currentPid = currentProcessId();
  recorderLog(
    `exit records: ${
      exits === null
        ? 'unavailable'
        : exits.length === 0
          ? 'none'
          : exits
              .slice(0, 4)
              .map(
                (e) =>
                  `pid ${e.pid} ${exitReasonName(e.reason)} at ${new Date(e.timestamp).toISOString()}` +
                  `${e.description ? ` "${e.description}"` : ''}${e.summary ? ` [${e.summary}]` : ''}`,
              )
              .join('; ')
    }; this pid ${currentPid ?? '?'}; swipe marker ${marker ? `${marker.token} pid ${marker.pid}` : 'none'}`,
  );
  return { exits, currentPid, marker };
}

/** The recording's process-state token and swipe watch are dropped once its recorder is known
 *  closed, so a later exit or swipe of this process can never be read as this part's. */
export function releaseRecordingToken(): void {
  setRecordingToken(IDLE_TOKEN);
  stopTaskWatch();
}

/**
 * The part a recording ended without our stop: discarded only on the evidence `killVerdict`
 * accepts; otherwise kept, header completed. A part whose file holds no samples (≤ 44 bytes)
 * or is verified shorter than `MIN_RESCUE_MS` is dropped; anything unreadable is kept as it is.
 */
function settleCutPart(
  part: RecordingPart,
  probe: () => KillProbe,
  packageName: string | null,
  pending: PendingDelete[],
): { kept: RecordingPart | null; pending: PendingDelete[] } {
  const wav = workFile(part.wav);
  if (!wav.exists) {
    recorderLog(`cut-off part ${part.wav}: no WAV (the start never wrote one)${part.m4a && workFile(part.m4a).exists ? `; ${part.m4a} left alone` : ''}`);
    return { kept: null, pending };
  }
  const verdict = killVerdict(part, lastWriteOf(wav), probe(), packageName);
  recorderLog(`cut-off part ${part.wav} (${wav.size ?? 0} bytes): ${verdict.action} — ${verdict.why}`);
  if (verdict.action === 'discard') {
    for (const f of partFiles(part)) pending = deleteOrDefer(pending, f, 'the user closed the app while recording');
    return { kept: null, pending };
  }
  return keepCutPart(part, pending);
}

/** Keep a cut-off part (no discard evidence): drop it only when verified empty or short. */
function keepCutPart(part: RecordingPart, pending: PendingDelete[]): { kept: RecordingPart | null; pending: PendingDelete[] } {
  const wav = workFile(part.wav);
  let ms: number | null;
  try {
    ms = repairPart(wav);
  } catch (e) {
    recorderLog(`kept ${part.wav} unrepaired (${errText(e)}); repaired again at Finish`);
    return { kept: { ...part, durationMs: 0 }, pending };
  }
  const size = wav.size ?? 0;
  if ((ms === null && size <= AUDIO_STUDIO_HEADER_BYTES) || (ms !== null && ms < MIN_RESCUE_MS)) {
    recorderLog(`dropped ${part.wav}: ${ms === null ? 'no samples' : `${ms} ms, too short`}`);
    for (const f of partFiles(part)) pending = deleteOrDefer(pending, f, 'nothing worth keeping');
    return { kept: null, pending };
  }
  if (ms === null) {
    recorderLog(`kept ${part.wav} as it is: not a header this app can complete (or too long for one)`);
    return { kept: { ...part, durationMs: 0 }, pending };
  }
  recorderLog(`kept ${part.wav}: ${ms} ms, header completed`);
  return { kept: { ...part, durationMs: ms }, pending };
}

/** Move a dead or forgotten active session to the interrupted list (or drop it). */
function settleActive(state: RecorderState, probe: () => KillProbe, packageName: string | null, now: number): RecorderState {
  const session = state.active;
  if (!session) return state;
  let pending = state.pendingDeletes;
  const parts = [...session.parts];
  if (session.live) {
    const r = settleCutPart(session.live, probe, packageName, pending);
    pending = r.pending;
    if (r.kept) parts.push(r.kept);
  }
  const next: RecorderState = { ...state, active: null, pendingDeletes: pending };
  if (parts.length === 0) {
    recorderLog(`recording ${session.id}: nothing kept`);
    return next;
  }
  recorderLog(`recording ${session.id}: interrupted with ${parts.length} part(s)`);
  return { ...next, interrupted: [...next.interrupted, { ...session, parts, live: null, interruptedAt: now }] };
}

/** Files on disk no session names: our own parts whose state was lost, or an earlier build's
 *  WAV. Both are kept as cards (no pid, no token: never discarded); an earlier build's AAC is
 *  left alone (its name says nothing about its WAV). */
function adoptLoose(state: RecorderState, now: number): RecorderState {
  let names: string[] = [];
  try {
    names = new Directory(WORK_DIR)
      .list()
      .filter((e): e is File => e instanceof File)
      .map((f) => f.name);
  } catch (e) {
    recorderLog(`could not list the files dir: ${errText(e)}`);
    return state;
  }
  const { groups, strayAac } = unclaimedFiles(names, state);
  if (strayAac.length > 0) recorderLog(`earlier build's AAC left alone (no known WAV): ${strayAac.join(', ')}`);
  if (groups.length > 0) recorderLog(`unclaimed recordings: ${groups.map((g) => g.wavs.join('+')).join(', ')}`);
  let next = state;
  for (const group of groups) {
    const own = group.sessionId !== null;
    const parts: RecordingPart[] = [];
    for (const name of group.wavs) {
      const file = workFile(name);
      const lastWriteAt = lastWriteOf(file) ?? now;
      const base: RecordingPart = own
        ? { wav: name, m4a: null, pid: null, token: null, startedAt: 0 }
        : { wav: name, m4a: null, pid: null, token: null, startedAt: 0, legacy: true };
      if (!own) {
        // An earlier build's file: adopted only when it is audio-studio's layout and long
        // enough; otherwise left exactly where it is.
        let ms: number | null = null;
        try {
          ms = repairPart(file);
        } catch (e) {
          recorderLog(`leftover ${name}: unreadable (${errText(e)}); left alone`);
          continue;
        }
        if (ms === null || ms < MIN_RESCUE_MS) {
          recorderLog(`leftover ${name}: ${ms === null ? 'not audio-studio layout' : `${ms} ms, too short`}; left alone`);
          continue;
        }
        parts.push({ ...base, durationMs: ms, startedAt: lastWriteAt - ms });
        continue;
      }
      const r = keepCutPart(base, next.pendingDeletes);
      next = { ...next, pendingDeletes: r.pending };
      if (r.kept) parts.push({ ...r.kept, startedAt: lastWriteAt - (r.kept.durationMs ?? 0) });
    }
    if (parts.length === 0) continue;
    const first = parts[0]!;
    const startedAt = (first.legacy ? recordedAtFromName(first.wav) : null) ?? first.startedAt;
    const existing = group.sessionId !== null ? next.interrupted.find((s) => s.id === group.sessionId && !s.finishing) : undefined;
    if (existing) {
      const merged = [...existing.parts, ...parts].sort(
        (a, b) => (parsePartName(a.wav)?.index ?? 0) - (parsePartName(b.wav)?.index ?? 0),
      );
      next = { ...next, interrupted: next.interrupted.map((s) => (s === existing ? { ...s, parts: merged } : s)) };
      recorderLog(`added ${group.wavs.join('+')} to interrupted recording ${existing.id}`);
      continue;
    }
    if (group.sessionId !== null && (next.interrupted.some((s) => s.id === group.sessionId) || next.active?.id === group.sessionId)) {
      recorderLog(`unclaimed ${group.wavs.join('+')}: session ${group.sessionId} is finishing; left for the next launch`);
      continue;
    }
    const id = group.sessionId ?? makeClientId();
    recorderLog(`adopted ${group.wavs.join('+')} as interrupted recording ${id}`);
    next = { ...next, interrupted: [...next.interrupted, { id, startedAt, parts, live: null, interruptedAt: now }] };
  }
  return next;
}

/** Drop parts whose WAV is gone (and sessions with none left); a finishing session is kept —
 *  its parts may already be in `memos/`. */
function pruneMissing(state: RecorderState): RecorderState {
  const interrupted = state.interrupted
    .map((s) => (s.finishing ? s : { ...s, parts: s.parts.filter((p) => workFile(p.wav).exists) }))
    .filter((s) => {
      if (s.finishing || s.parts.length > 0) return true;
      recorderLog(`interrupted recording ${s.id}: its files are gone; forgotten`);
      return false;
    });
  return { ...state, interrupted };
}

/** Retry the deletes that failed before. */
function retryPendingDeletes(state: RecorderState): RecorderState {
  let pending = state.pendingDeletes;
  for (const p of state.pendingDeletes) pending = deleteOrDefer(pending, p, 'retrying an earlier delete');
  return { ...state, pendingDeletes: pending };
}

/** A join temp file no running finish owns (a finish killed mid-copy). */
function cleanJoinTemps(state: RecorderState): RecorderState {
  let names: string[] = [];
  try {
    if (!MEMOS_DIR.exists) return state;
    names = MEMOS_DIR.list()
      .filter((e): e is File => e instanceof File)
      .map((f) => f.name);
  } catch {
    return state;
  }
  let pending = state.pendingDeletes;
  for (const name of names) {
    if (!isJoiningName(name)) continue;
    if (inFlight.has(name.replace(/\.joining\.wav$/, ''))) continue;
    pending = deleteOrDefer(pending, { dir: 'memos', name }, 'a join that did not finish');
  }
  return { ...state, pendingDeletes: pending };
}

function visibleCards(state: RecorderState): InterruptedCard[] {
  // Oldest first: the Stream shows one at a time (v0.40). One whose Finish failed goes last, so it never
  // hides the one the mic is waiting for.
  return state.interrupted
    .filter((s) => !inFlight.has(s.id))
    .sort((a, b) => Number(!!a.finishing) - Number(!!b.finishing) || a.startedAt - b.startedAt)
    .map(cardFor);
}

/** The recordings waiting on the Stream (a synchronous read of the stored state). */
export function listInterrupted(): InterruptedCard[] {
  return visibleCards(readState());
}

/**
 * v0.45.1: whether any recording is not a memo yet: recording, cut off, or being saved right now (which
 * `listInterrupted` leaves out). Another Vault may be taken only on `none`. `unknown`: the record can't be
 * read, or part of it is damaged. `readState` calls that empty; here it must not be.
 */
export function recordingsLeft(): 'none' | 'some' | 'unknown' {
  try {
    const { state, quarantined } = readStored();
    if (quarantined > 0) return 'unknown';
    return state.active || state.interrupted.length > 0 ? 'some' : 'none';
  } catch {
    return 'unknown';
  }
}

export interface SettleResult {
  cards: InterruptedCard[];
  /** Finishing records left by an earlier process: replay them (`placeFinishing` → rows →
   *  `ackFinishing`). */
  replay: string[];
}

/**
 * At the Stream's mount. Only while the native recorder is **known** closed (`nativeClosed`
 * re-checks; an unreadable status counts as open, since cleaning up under a live recorder
 * would cut its file): a session still marked active belongs to a process that died, or to a
 * recording audio-studio stopped on its own (a swipe), and is settled by the evidence; then
 * files no session names are adopted. Otherwise only the stored cards are shown.
 */
export function settleRecorder(nativeClosed: () => boolean): Promise<SettleResult> {
  return serial(() => {
    let state = readState();
    if (unread) return { cards: [], replay: [] };
    if (!nativeClosed()) {
      recorderLog('settle deferred: the native recorder is open or its status is unreadable');
      return { cards: visibleCards(state), replay: [] };
    }
    const now = Date.now();
    const marker = readMarker();
    let probe: KillProbe | null = null;
    const getProbe = () => (probe ??= readProbe(marker));
    const packageName = readHardwareProfile()?.packageName ?? null;
    state = retryPendingDeletes(state);
    state = cleanJoinTemps(state);
    if (state.active) state = settleActive(state, getProbe, packageName, now);
    state = adoptLoose(state, now);
    state = pruneMissing(state);
    if (tryWriteState(state) && marker) {
      try {
        MARKER_FILE.delete();
      } catch {}
    }
    const replay = state.interrupted.filter((s) => s.finishing && !inFlight.has(s.id)).map((s) => s.id);
    recorderLog(`settled: ${state.interrupted.length} interrupted recording(s), ${replay.length} to finish`);
    return { cards: visibleCards(state), replay };
  });
}

// ---------------------------------------------------------------------------------------------
// A recording's life

/**
 * Write the recording down before the native start, so a kill at any point after this leaves
 * a record naming its files, pid and token. `resumeId` continues an interrupted recording (a
 * new part) in the same single write that takes it off the card list; otherwise a new session
 * `freshId`. Throws when the write fails (nothing is started) or a recording still marked
 * active cannot be settled because the recorder is not known to be closed. Null when the
 * recording to resume is gone.
 *
 * v0.40 (user, 2026-12-24): a new recording is refused (throws `INTERRUPTED_FIRST_TOAST`) while an
 * interrupted one waits, also one found only now. One being saved by Finish does not count, nor one Finish
 * could not save (`blocksNewRecording`).
 */
export function beginRecording(
  resumeId: string | null,
  freshId: string,
  nativeClosed: boolean,
): Promise<{ session: RecorderSession; stem: string } | null> {
  return serial(() => {
    const now = Date.now();
    const pid = currentProcessId();
    let state = readState();
    if (state.active) {
      if (!nativeClosed) {
        recorderLog(`start refused: ${state.active.id} is still marked active and the recorder may be open`);
        throw new Error('A recording is still open. Try again in a moment.');
      }
      // Never overwrite it, or its files would lose their record.
      recorderLog(`start found ${state.active.id} still marked active; settling it first`);
      const marker = readMarker();
      state = settleActive(state, () => readProbe(marker), readHardwareProfile()?.packageName ?? null, now);
    }
    let session: RecorderSession;
    if (resumeId) {
      const found = state.interrupted.find((s) => s.id === resumeId);
      if (!found || found.finishing) {
        recorderLog(`resume ${resumeId}: no such interrupted recording`);
        return null;
      }
      session = found;
      state = { ...state, interrupted: state.interrupted.filter((s) => s.id !== resumeId) };
    } else {
      if (blocksNewRecording(visibleCards(state))) {
        tryWriteState(state); // what was settled above
        recorderLog('start refused: an interrupted recording is waiting');
        throw new Error(INTERRUPTED_FIRST_TOAST);
      }
      session = { id: freshId, startedAt: now, parts: [], live: null };
    }
    const index = nextPartIndex(session, (name) => workFile(name).exists);
    const stem = partStem(session.id, index);
    const active: RecorderSession = {
      ...session,
      lastPart: index,
      live: { wav: `${stem}.wav`, m4a: `${stem}.m4a`, pid, token: stem, startedAt: now },
    };
    writeState({ ...state, active });
    const tokenSet = setRecordingToken(stem);
    const watching = startTaskWatch(stem);
    recorderLog(
      `${resumeId ? 'resume' : 'start'} ${session.id}: part ${stem} (pid ${pid ?? '?'}, token ${tokenSet ? 'set' : 'unset'}, ` +
        `swipe watch ${watching ? 'on' : 'off'}, ${session.parts.length} earlier part(s))`,
    );
    return { session: active, stem };
  });
}

/** The native start failed: forget the new part; a resumed recording goes back to waiting. */
export function abortRecording(): Promise<void> {
  return serial(() => {
    releaseRecordingToken();
    const state = readState();
    const session = state.active;
    if (!session) return;
    let pending = state.pendingDeletes;
    if (session.live) for (const f of partFiles(session.live)) pending = deleteOrDefer(pending, f, 'the start failed');
    const interrupted = session.parts.length > 0 ? [...state.interrupted, { ...session, live: null }] : state.interrupted;
    tryWriteState({ ...state, active: null, interrupted, pendingDeletes: pending });
    recorderLog(`start of ${session.id} failed; ${session.parts.length > 0 ? 'back to waiting' : 'forgotten'}`);
  });
}

/**
 * The X: the native recording stopped (known closed) and its new part is to be dropped. A
 * resumed recording keeps its earlier parts and waits again: `'kept-earlier'`. A delete that
 * fails is remembered and retried.
 */
export function dropActive(): Promise<'dropped' | 'kept-earlier'> {
  return serial(() => {
    const state = readState();
    const session = state.active;
    if (!session) return 'dropped';
    let pending = state.pendingDeletes;
    if (session.live) for (const f of partFiles(session.live)) pending = deleteOrDefer(pending, f, 'discarded');
    if (session.parts.length === 0) {
      tryWriteState({ ...state, active: null, pendingDeletes: pending });
      recorderLog(`discarded ${session.id}`);
      return 'dropped';
    }
    tryWriteState({ ...state, active: null, interrupted: [...state.interrupted, { ...session, live: null }], pendingDeletes: pending });
    recorderLog(`discarded the new part of ${session.id}; its ${session.parts.length} earlier part(s) wait again`);
    return 'kept-earlier';
  });
}

/**
 * The recorder is known closed but our stop gave no usable result (it threw, returned
 * nothing, or an orphan's stop reported too little): the part it was recording is kept as an
 * interrupted recording — header completed — unless its file is verified empty or short
 * (`verifyShort`). With no session marked active, `rec`'s files (an earlier build's orphan)
 * are handled the same way by name. Returns what happened.
 */
export function parkActive(opts: { verifyShort: boolean }, rec?: { fileUri: string } | null): Promise<'parked' | 'dropped' | 'none'> {
  return serial(() => {
    const now = Date.now();
    let state = readState();
    let session = state.active;
    if (!session || !session.live) {
      const name = rec?.fileUri ? new File(rec.fileUri).name : null;
      if (!name || !isLegacyRecordingName(name)) return 'none';
      session = {
        id: makeClientId(),
        startedAt: now,
        parts: [],
        live: { wav: name, m4a: null, pid: null, token: null, startedAt: now, legacy: true },
      };
    }
    const live = session.live!;
    let r: { kept: RecordingPart | null; pending: PendingDelete[] };
    if (opts.verifyShort) r = keepCutPart(live, state.pendingDeletes);
    else {
      let ms: number | null = null;
      try {
        ms = workFile(live.wav).exists ? repairPart(workFile(live.wav)) : null;
      } catch {}
      r = { kept: workFile(live.wav).exists ? { ...live, durationMs: ms ?? 0 } : null, pending: state.pendingDeletes };
    }
    const parts = r.kept ? [...session.parts, r.kept] : session.parts;
    state = {
      ...state,
      active: state.active?.id === session.id ? null : state.active,
      pendingDeletes: r.pending,
      interrupted: parts.length > 0 ? [...state.interrupted, { ...session, parts, live: null, interruptedAt: now }] : state.interrupted,
    };
    tryWriteState(state);
    recorderLog(`parked ${session.id}: ${parts.length > 0 ? `${parts.length} part(s) wait on the card` : 'nothing kept'}`);
    return parts.length > 0 ? 'parked' : 'dropped';
  });
}

/**
 * A stopped recording (a normal stop, or an orphan worth keeping) becomes a finishing record
 * before anything moves: its parts, and the memo's object and attachment ids. A fresh
 * recording keeps its finalised AAC as the memo's audio; a resumed one is joined. Throws when
 * the record cannot be written (the files are left where they are). Returns the session id.
 */
export function startFinishStopped(rec: { fileUri: string; compressedUri: string | null }, fallbackId: string): Promise<string> {
  return serial(() => {
    let state = readState();
    const stopped = new File(rec.fileUri);
    const stoppedName = stopped.name;
    const aacName = rec.compressedUri ? new File(rec.compressedUri).name : null;
    const session = state.active;
    let target: RecorderSession;
    if (session?.live && session.live.wav === stoppedName) {
      const last: RecordingPart = { ...session.live, m4a: aacName === session.live.m4a ? aacName : session.live.m4a };
      target = { ...session, parts: [...session.parts, last], live: null };
      state = { ...state, active: null };
    } else if (isLegacyRecordingName(stoppedName) || parsePartName(stoppedName)?.ext === 'wav') {
      // An orphan this record does not name (an earlier build's, or a lost record).
      const own = parsePartName(stoppedName);
      const id = own ? own.sessionId : fallbackId;
      if (state.interrupted.some((s) => s.id === id)) throw new Error('This recording is already waiting below.');
      const m4a = aacName && (own ? aacName === stoppedName.replace(/\.wav$/, '.m4a') : isLegacyAacName(aacName)) ? aacName : null;
      target = {
        id,
        startedAt: Date.now(),
        parts: [{ wav: stoppedName, m4a, pid: null, token: null, startedAt: Date.now(), ...(own ? {} : { legacy: true }) }],
        live: null,
      };
    } else {
      throw new Error('The recording is in a place this app does not manage; it was left where it is.');
    }
    const single = target.parts.length === 1;
    const keepM4a = single && aacName !== null && target.parts[0]!.m4a === aacName;
    const finishing = { objectId: uuidv7(), attachmentId: uuidv7(), keepM4a, phase: 'pending' as const };
    writeState({ ...state, interrupted: [...state.interrupted, { ...target, finishing }] });
    inFlight.add(target.id);
    recorderLog(`finishing ${target.id}: ${target.parts.length} part(s)${keepM4a ? ', with its AAC' : ''}`);
    return target.id;
  });
}

/** The card's Finish: the interrupted recording gets its finishing record (kept if one is
 *  already there, so a retry reuses its ids). Throws when it cannot be written. */
export function startFinishInterrupted(id: string): Promise<string | null> {
  return serial(() => {
    const state = readState();
    const session = state.interrupted.find((s) => s.id === id);
    if (!session) return null;
    inFlight.add(id);
    if (session.finishing) return id;
    const finishing = { objectId: uuidv7(), attachmentId: uuidv7(), keepM4a: false, phase: 'pending' as const };
    try {
      writeState({ ...state, interrupted: state.interrupted.map((s) => (s.id === id ? { ...s, finishing } : s)) });
    } catch (e) {
      inFlight.delete(id);
      throw e;
    }
    return id;
  });
}

async function yieldToUi(): Promise<void> {
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
}

function memoOf(session: RecorderSession): CapturedMemo {
  const f = session.finishing!;
  const wav = memosFile(`${session.id}.wav`);
  const m4a = memosFile(`${session.id}.m4a`);
  return {
    clientId: session.id,
    objectId: f.objectId,
    attachmentId: f.attachmentId,
    localAudioPath: f.audio === 'm4a' ? m4a.uri : wav.uri,
    wavPath: wav.uri,
    durationMs: f.durationMs ?? 0,
    recordedAt: session.startedAt,
  };
}

/** Join several parts into `memos/<id>.wav` through a temp file checked for its exact length;
 *  the temp is removed on any failure. The sources stay until `ackFinishing`. */
async function joinParts(session: RecorderSession, dest: File): Promise<number> {
  const files = session.parts.map((p) => workFile(p.wav));
  for (const f of files) {
    if (!f.exists) throw new Error('A part of this recording is missing.');
    if (repairPart(f) === null) throw new Error("A part of this recording can't be read.");
  }
  const plan = planWavJoin(files.map(readHead));
  if (!plan) throw new Error('The parts of this recording could not be joined.');
  const expected = AUDIO_STUDIO_HEADER_BYTES + plan.dataSize;
  const tmp = memosFile(joiningName(session.id));
  try {
    if (tmp.exists) tmp.delete();
    tmp.create();
    const out = tmp.open();
    try {
      out.writeBytes(plan.header);
      for (const copy of plan.copies) {
        const src = files[copy.index]!.open();
        try {
          src.offset = copy.offset;
          let left = copy.length;
          while (left > 0) {
            const n = Math.min(JOIN_CHUNK, left);
            const bytes = src.readBytes(n);
            if (bytes.length !== n) throw new Error('A part of this recording ended early.');
            out.writeBytes(bytes);
            left -= n;
            await yieldToUi();
          }
        } finally {
          src.close();
        }
      }
    } finally {
      out.close();
    }
    if ((tmp.size ?? 0) !== expected) throw new Error('The joined recording came out the wrong size.');
    await moveOnce(tmp, dest);
  } catch (e) {
    try {
      if (tmp.exists) tmp.delete();
    } catch {
      // Removed by the next settle (`cleanJoinTemps`).
    }
    throw e;
  }
  recorderLog(`joined ${files.length} parts into ${dest.name} (${plan.durationMs} ms)`);
  return plan.durationMs;
}

/**
 * Put the memo's file(s) in `memos/` and mark the record `placed`. Idempotent: a replay after
 * a kill finds the moves done (`moveOnce`) or a joined file already in place. A single part's
 * header is checked and completed before it moves (a repair that failed earlier is retried
 * here, and a header too long for RIFF stops the finish with the audio kept). Throws on any
 * failure, the record and the audio kept for the card's Finish.
 */
export function placeFinishing(id: string): Promise<CapturedMemo> {
  return serial(async () => {
    const state = readState();
    const session = state.interrupted.find((s) => s.id === id);
    if (!session?.finishing) throw new Error('That recording is no longer there.');
    inFlight.add(id);
    const f = session.finishing;
    if (f.phase === 'placed') return memoOf(session);
    MEMOS_DIR.create({ idempotent: true, intermediates: true });
    const dest = memosFile(`${id}.wav`);
    let wavMs: number | null = null;
    let audio: 'm4a' | 'wav' = 'wav';
    let fileMs: number | null = null;
    if (session.parts.length === 1) {
      const part = session.parts[0]!;
      const src = workFile(part.wav);
      if (src.exists) {
        wavMs = repairPart(src);
        if (wavMs === null) throw new Error("This recording's audio can't be read as it is; it was kept.");
        await moveOnce(src, dest);
      } else if (dest.exists) {
        const h = readHead(dest);
        wavMs = planWavRepair(h.head, h.size)?.durationMs ?? null;
      } else if (!(f.keepM4a && memosFile(`${id}.m4a`).exists)) {
        throw new Error("This recording's audio is missing.");
      }
      if (f.keepM4a && part.m4a) {
        const msrc = workFile(part.m4a);
        const mdest = memosFile(`${id}.m4a`);
        if (msrc.exists || mdest.exists) await moveOnce(msrc, mdest);
        if (mdest.exists) {
          audio = 'm4a';
          fileMs = m4aDurationMs(mdest);
        }
      }
    } else if (dest.exists) {
      const h = readHead(dest);
      const plan = planWavRepair(h.head, h.size);
      if (!plan || plan.needsRepair) throw new Error('A memo file with this name already exists.');
      wavMs = plan.durationMs;
    } else {
      wavMs = await joinParts(session, dest);
    }
    const durationMs = audio === 'm4a' ? memoDurationMs(fileMs, wavMs ?? 0) : (wavMs ?? 0);
    const placed: RecorderSession = { ...session, finishing: { ...f, phase: 'placed', durationMs, audio } };
    const now = readState();
    writeState({ ...now, interrupted: now.interrupted.map((s) => (s.id === id ? placed : s)) });
    recorderLog(`placed ${id}: ${audio === 'm4a' ? `${id}.m4a` : dest.name} (${durationMs} ms)`);
    return memoOf(placed);
  });
}

/**
 * The memo's rows exist: delete the sources (a failed delete is remembered and retried) and
 * forget the record. If this write fails, the next launch replays the delivery, which finds
 * the rows by their ids and ends here again.
 */
export function ackFinishing(id: string): Promise<void> {
  return serial(() => {
    const state = readState();
    const session = state.interrupted.find((s) => s.id === id);
    inFlight.delete(id);
    if (!session) return;
    let pending = state.pendingDeletes;
    for (const p of session.parts) for (const f of partFiles(p)) pending = deleteOrDefer(pending, f, 'the memo is saved');
    pending = deleteOrDefer(pending, { dir: 'memos', name: joiningName(id) }, 'the memo is saved');
    tryWriteState({ ...state, interrupted: state.interrupted.filter((s) => s.id !== id), pendingDeletes: pending });
    recorderLog(`finished ${id}`);
  });
}

/** A delivery failed: the record stays (its card's Finish retries with the same ids). */
export function releaseInFlight(id: string): void {
  inFlight.delete(id);
}

/**
 * The card's Discard: every file the recording owns goes — its parts, a join temp, and, when
 * Finish had begun but no memo row exists (`captureExists`), the memo files it placed. A memo
 * that does exist keeps its audio (the record is then only cleaned up). A failed delete is
 * remembered and retried, so the recording never comes back as a card.
 */
export function discardInterrupted(id: string, captureExists: (objectId: string) => Promise<boolean>): Promise<void> {
  return serial(async () => {
    const state = readState();
    const session = state.interrupted.find((s) => s.id === id);
    if (!session) return;
    const memoKept = session.finishing ? await captureExists(session.finishing.objectId) : false;
    let pending = state.pendingDeletes;
    for (const p of session.parts) for (const f of partFiles(p)) pending = deleteOrDefer(pending, f, 'discarded from the card');
    pending = deleteOrDefer(pending, { dir: 'memos', name: joiningName(id) }, 'discarded from the card');
    if (session.finishing && !memoKept) {
      pending = deleteOrDefer(pending, { dir: 'memos', name: `${id}.wav` }, 'discarded from the card');
      pending = deleteOrDefer(pending, { dir: 'memos', name: `${id}.m4a` }, 'discarded from the card');
    }
    const now = readState();
    tryWriteState({ ...now, interrupted: now.interrupted.filter((s) => s.id !== id), pendingDeletes: pending });
    inFlight.delete(id);
    recorderLog(`discarded interrupted recording ${id}${memoKept ? ' (its memo exists and keeps its audio)' : ''}`);
  });
}
