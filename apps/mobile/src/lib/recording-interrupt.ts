// v0.37 (ADR-0058, 2026-12-12 amendment): a recording the app was killed in the middle of.
//
// Replaces the 2026-12-08 rule ("a cut-off recording becomes a memo"), whose rescue never
// found anything on the phone: it looked for `recording_<ms>_<uuid>.wav`, a name only
// audio-studio's unused `AudioFileHandler.createAudioFile` makes. Its recorder
// (`AudioRecorderManager.createRecordingFile`) names each working file `<filename>.wav` /
// `<filename>.m4a` in the app's files dir (`Paths.document`), a fresh random UUID per file
// unless the start options give a filename. Every recording now gives one (`partStem`), and is
// written down (`RecorderState`) before the native start, so a later launch knows what it was.
//
// **In doubt, keep the audio and show the card** (fix round 1, 2026-12-13). A part is
// discarded automatically only on unambiguous evidence that the user closed the app while
// THIS part was recording:
//  - Android's exit record (`ApplicationExitInfo`, API 30+) of the part's own process — same
//    pid, the app's main process, died after the part started, and carrying the part's token
//    in its process-state summary (set at the start, so a later process that reused the pid
//    never matches) — with `REASON_USER_REQUESTED` and a user-close description (a swipe's
//    "remove task", a force-stop's "… from pid N"). A package update, a component change, a
//    user switch (`REASON_USER_STOPPED`) or any other wording keeps it; or
//  - the task-removal marker our watch service writes when the user swipes the app away
//    (`RecorderTaskWatchService`), naming this part's token and pid, close to the file's last
//    write (audio-studio stops recording on task removal; the process may survive).
// Everything else — a crash, the low-memory killer, no record, Android 10 or older, a leftover
// from an earlier build (no pid, no token) — waits on the Stream as interrupted, with
// Resume / Finish / Discard.
//
// These are the pure decisions; `lib/recorder-session.ts` does the file and native work.

import { formatDuration } from '@tesseract/shared';

import { AUDIO_STUDIO_HEADER_BYTES, le32, MAX_WAV_DATA_BYTES, planWavRepair } from './wav-repair';

// ---------------------------------------------------------------------------------------------
// Exit reasons (android.app.ApplicationExitInfo, checked against android-36's android.jar)

export const EXIT_REASON = {
  UNKNOWN: 0,
  EXIT_SELF: 1,
  SIGNALED: 2,
  LOW_MEMORY: 3,
  CRASH: 4,
  CRASH_NATIVE: 5,
  ANR: 6,
  INITIALIZATION_FAILURE: 7,
  PERMISSION_CHANGE: 8,
  EXCESSIVE_RESOURCE_USAGE: 9,
  USER_REQUESTED: 10,
  USER_STOPPED: 11,
  DEPENDENCY_DIED: 12,
  OTHER: 13,
  FREEZER: 14,
  PACKAGE_STATE_CHANGE: 15,
  PACKAGE_UPDATED: 16,
} as const;

/** The name of an exit reason for a log line, `REASON_<n>` for one this list lacks. */
export function exitReasonName(reason: number): string {
  for (const [name, code] of Object.entries(EXIT_REASON)) if (code === reason) return name;
  return `REASON_${reason}`;
}

/** One `ApplicationExitInfo` record, as `DeviceProbe.recentExits` hands it over. */
export interface ExitRecord {
  pid: number;
  reason: number;
  /** Epoch ms when the process died. */
  timestamp: number;
  description: string | null;
  processName: string | null;
  /** `getProcessStateSummary()` as UTF-8: the token of the part that process was recording. */
  summary: string | null;
}

/** The task-removal marker (`files/recorder-task-removed`): written when the user swiped the
 *  app away while a part was recording. */
export interface TaskRemovedMarker {
  token: string;
  pid: number;
  /** Epoch ms of the swipe. */
  at: number;
}

/** Parse the marker file's three lines (token, pid, epoch ms); null for anything else. */
export function parseTaskRemovedMarker(text: string | null): TaskRemovedMarker | null {
  if (!text) return null;
  const [token, pid, at] = text.trim().split('\n').map((l) => l.trim());
  if (!token || !isPartToken(token) || !/^\d+$/.test(pid ?? '') || !/^\d+$/.test(at ?? '')) return null;
  return { token, pid: Number(pid), at: Number(at) };
}

/** Descriptions that name something other than the user closing this app. */
const NOT_A_USER_CLOSE = /\b(stop user|user \d+|pkg|package|install|update|uninstall|component|deps|appop|permission)\b/i;

/**
 * The record says the user closed the app: `REASON_USER_REQUESTED` with a swipe's
 * "remove task" or a force-stop's "from pid N" in its description, and nothing naming a
 * package, component or user change. `REASON_USER_STOPPED` is an Android user being stopped,
 * not the app being closed. Android does not promise the description's format, so anything
 * unrecognised is not a user close (the audio is kept).
 */
export function isUserCloseRecord(record: ExitRecord): boolean {
  if (record.reason !== EXIT_REASON.USER_REQUESTED) return false;
  const d = record.description ?? '';
  if (NOT_A_USER_CLOSE.test(d)) return false;
  return /\bremove task\b/i.test(d) || /\bfrom pid \d+\b/i.test(d);
}

/** What became of the part that was being recorded when recording ended without our stop. */
export interface KillVerdict {
  action: 'discard' | 'interrupt';
  /** For the log: the evidence, or why there was none. */
  why: string;
}

export interface KillProbe {
  /** `recentExits` returned null: Android below 11, or a build without the probe. */
  exits: ExitRecord[] | null;
  /** This process's pid now. */
  currentPid: number | null;
  marker: TaskRemovedMarker | null;
}

/** How close the file's last write must be to the swipe for the marker to count (audio-studio
 *  stops on task removal; a recording that went on writing was not swiped away). */
export const MARKER_TO_LAST_WRITE_MS = { before: 5_000, after: 10_000 } as const;

/**
 * Discard only on unambiguous evidence that the user closed the app while this part recorded
 * (see the file comment); anything else interrupts (keeps). `lastWriteAt` is the WAV's last
 * modification time.
 */
export function killVerdict(
  part: { pid: number | null; token: string | null; startedAt: number },
  lastWriteAt: number | null,
  probe: KillProbe,
  packageName: string | null,
): KillVerdict {
  if (part.pid === null || part.token === null) return { action: 'interrupt', why: 'no pid/token (earlier build or lost record)' };
  const m = probe.marker;
  if (m && m.token === part.token && m.pid === part.pid && lastWriteAt !== null) {
    if (lastWriteAt >= m.at - MARKER_TO_LAST_WRITE_MS.before && lastWriteAt <= m.at + MARKER_TO_LAST_WRITE_MS.after) {
      return { action: 'discard', why: `task removed (swipe) at ${new Date(m.at).toISOString()} while recording` };
    }
  }
  if (probe.exits === null) return { action: 'interrupt', why: 'no exit records (Android < 11 or no probe)' };
  if (part.pid === probe.currentPid) return { action: 'interrupt', why: 'recorded by this process, no swipe marker' };
  const own = probe.exits.filter(
    (e) =>
      e.pid === part.pid &&
      e.timestamp >= part.startedAt &&
      e.summary === part.token &&
      packageName !== null &&
      e.processName === packageName,
  );
  if (own.length === 0) return { action: 'interrupt', why: `no exit record bound to this part (pid ${part.pid}, token)` };
  const record = own.sort((a, b) => b.timestamp - a.timestamp)[0]!;
  const named = `${exitReasonName(record.reason)} pid ${record.pid}${record.description ? ` "${record.description}"` : ''}`;
  return isUserCloseRecord(record) ? { action: 'discard', why: `user close: ${named}` } : { action: 'interrupt', why: named };
}

// ---------------------------------------------------------------------------------------------
// File names

/** A memo/session client id, `makeClientId`'s shape: `<epoch ms>-<base36>`. */
const SESSION_ID = /^\d{10,16}-[0-9a-z]{1,16}$/;
const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const OWN_PART = /^tesseract-rec-(\d{10,16}-[0-9a-z]{1,16})-p(\d{1,4})$/;

export function isSessionId(id: string): boolean {
  return SESSION_ID.test(id);
}

/** Every part's file stem, also its token: `tesseract-rec-<memo id>-p<n>`. */
export function partStem(sessionId: string, index: number): string {
  return `tesseract-rec-${sessionId}-p${index}`;
}

function isPartToken(token: string): boolean {
  return OWN_PART.test(token);
}

/** The session and part of one of our working files, or null for anything else. */
export function parsePartName(name: string): { sessionId: string; index: number; ext: 'wav' | 'm4a' } | null {
  const m = /^(.+)\.(wav|m4a)$/.exec(name);
  const stem = m ? OWN_PART.exec(m[1]!) : null;
  if (!m || !stem) return null;
  return { sessionId: stem[1]!, index: Number(stem[2]), ext: m[2] as 'wav' | 'm4a' };
}

/** A WAV an earlier build left in the files dir: audio-studio's default `<uuid>.wav` (what the
 *  2026-12-12 phone run left), or the `recording_<ms>_<uuid>.wav` the old rescue looked for. */
export function isLegacyRecordingName(name: string): boolean {
  return new RegExp(`^(recording_\\d+_)?${UUID}\\.wav$`, 'i').test(name);
}

/** An earlier build's AAC: its own independent `<uuid>.m4a` (audio-studio draws a fresh UUID
 *  per file), so it is never paired with a WAV by name. */
export function isLegacyAacName(name: string): boolean {
  return new RegExp(`^${UUID}\\.m4a$`, 'i').test(name);
}

/** The temporary file a join writes in `memos/` before it is moved into place. */
export function joiningName(sessionId: string): string {
  return `${sessionId}.joining.wav`;
}

export function isJoiningName(name: string): boolean {
  const m = /^(.+)\.joining\.wav$/.exec(name);
  return m !== null && isSessionId(m[1]!);
}

// ---------------------------------------------------------------------------------------------
// Joining parts into one WAV

export interface WavPartHead {
  /** The file's first 44 bytes (fewer when the file is shorter). */
  head: Uint8Array;
  size: number;
}

export interface WavJoinPlan {
  /** The joined file's 44-byte header: the first part's format with the summed sizes. */
  header: Uint8Array;
  dataSize: number;
  riffSize: number;
  durationMs: number;
  /** Bytes to copy from each part, in order, starting at its byte 44. */
  copies: { index: number; offset: number; length: number }[];
}

/**
 * How to join audio-studio WAVs into one: each part's samples are its whole frames after the
 * header (the same count `planWavRepair` gives, so a part cut mid-sample drops the half
 * sample), and the joined header states their sum. Null when there is no part, a part is not
 * audio-studio's layout, the parts' formats differ (bytes 20–35: codec, channels, rate,
 * byte rate, block align, bits), or the sum does not fit a RIFF header.
 */
export function planWavJoin(parts: WavPartHead[]): WavJoinPlan | null {
  if (parts.length === 0) return null;
  const copies: WavJoinPlan['copies'] = [];
  let dataSize = 0;
  const first = parts[0]!.head;
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i]!;
    const plan = planWavRepair(part.head, part.size);
    if (!plan) return null;
    for (let b = 20; b < 36; b++) if (part.head[b] !== first[b]) return null;
    copies.push({ index: i, offset: AUDIO_STUDIO_HEADER_BYTES, length: plan.dataSize });
    dataSize += plan.dataSize;
  }
  if (dataSize > MAX_WAV_DATA_BYTES) return null;
  const header = first.slice(0, AUDIO_STUDIO_HEADER_BYTES);
  const riffSize = 36 + dataSize;
  header.set(le32(riffSize), 4);
  header.set(le32(dataSize), 40);
  const byteRate = new DataView(header.buffer, header.byteOffset, header.byteLength).getUint32(28, true);
  return { header, dataSize, riffSize, durationMs: Math.round((dataSize / byteRate) * 1000), copies };
}

// ---------------------------------------------------------------------------------------------
// The persisted state (`recorder-state.json` in the files dir)

export interface RecordingPart {
  /** The WAV's file name in the files dir. */
  wav: string;
  /** Its own AAC's file name, when known (an earlier build's AAC is never guessed). */
  m4a: string | null;
  /** The process that recorded it, null when unknown. */
  pid: number | null;
  /** The token set as that process's state summary (the part's stem), null when unknown. */
  token: string | null;
  startedAt: number;
  /** A finished part's length, from its header. */
  durationMs?: number;
  /** An earlier build's leftover (no pid, never discarded automatically). */
  legacy?: boolean;
}

/** Finish was chosen (or a normal stop happened): the memo is being made. Kept until the
 *  memo's database rows exist, so a kill at any point replays it with the same ids. */
export interface FinishingPlan {
  objectId: string;
  attachmentId: string;
  /** A single properly stopped part keeps its AAC as the memo's audio. */
  keepM4a: boolean;
  /** `placed`: the memo's file(s) are in `memos/`, the WAV header checked. */
  phase: 'pending' | 'placed';
  durationMs?: number;
  /** Which file in `memos/` is the memo's audio once placed. */
  audio?: 'm4a' | 'wav';
}

export interface RecorderSession {
  /** The memo's client id: `memos/<id>.wav` once finished. */
  id: string;
  /** When the first part started: the memo's date. */
  startedAt: number;
  /** Finished parts, oldest first. */
  parts: RecordingPart[];
  /** The part being recorded now; only on the active session. */
  live: RecordingPart | null;
  /** When the launch that found it cut off ran. */
  interruptedAt?: number;
  /** The highest part number ever given out: a part's stem is its token, so a number is never
   *  reused, even after that part was discarded (an old exit record or swipe marker must not
   *  match a newer part). */
  lastPart?: number;
  finishing?: FinishingPlan;
}

/** A file to delete again later (a delete failed): never adopted, retried at each settle. */
export interface PendingDelete {
  dir: 'work' | 'memos';
  name: string;
}

export interface RecorderState {
  v: 1;
  /** The recording audio-studio is (or was, when its process died) writing. */
  active: RecorderSession | null;
  /** Cut-off or finishing recordings, oldest first. */
  interrupted: RecorderSession[];
  pendingDeletes: PendingDelete[];
}

export const EMPTY_RECORDER_STATE: RecorderState = { v: 1, active: null, interrupted: [], pendingDeletes: [] };

const OBJECT_ID = new RegExp(`^${UUID}$`, 'i');

function num(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

/** A part names only files this session owns: our own `tesseract-rec-<this id>-p<n>.wav` (and
 *  its `.m4a`, same stem), or a legacy WAV/AAC by the exact earlier-build grammar. */
function validPart(p: unknown, sessionId: string): p is RecordingPart {
  if (!p || typeof p !== 'object') return false;
  const r = p as Record<string, unknown>;
  if (typeof r.wav !== 'string' || !(r.m4a === null || typeof r.m4a === 'string')) return false;
  if (!(r.pid === null || num(r.pid)) || !(r.token === null || typeof r.token === 'string') || !num(r.startedAt)) return false;
  if (r.durationMs !== undefined && !num(r.durationMs)) return false;
  if (r.legacy === true) {
    return isLegacyRecordingName(r.wav) && (r.m4a === null || isLegacyAacName(r.m4a)) && r.token === null && r.pid === null;
  }
  if (r.legacy !== undefined) return false;
  const own = parsePartName(r.wav);
  if (!own || own.ext !== 'wav' || own.sessionId !== sessionId) return false;
  const stem = r.wav.slice(0, -4);
  if (r.m4a !== null && r.m4a !== `${stem}.m4a`) return false;
  return r.token === null || r.token === stem;
}

function validFinishing(f: unknown): f is FinishingPlan {
  if (!f || typeof f !== 'object') return false;
  const r = f as Record<string, unknown>;
  return (
    typeof r.objectId === 'string' &&
    OBJECT_ID.test(r.objectId) &&
    typeof r.attachmentId === 'string' &&
    OBJECT_ID.test(r.attachmentId) &&
    typeof r.keepM4a === 'boolean' &&
    (r.phase === 'pending' || r.phase === 'placed') &&
    (r.durationMs === undefined || num(r.durationMs)) &&
    (r.audio === undefined || r.audio === 'm4a' || r.audio === 'wav')
  );
}

function validSession(s: unknown): s is RecorderSession {
  if (!s || typeof s !== 'object') return false;
  const r = s as Record<string, unknown>;
  if (typeof r.id !== 'string' || !isSessionId(r.id) || !num(r.startedAt) || !Array.isArray(r.parts)) return false;
  const id = r.id;
  if (!r.parts.every((p) => validPart(p, id))) return false;
  if (!(r.live === null || validPart(r.live, id))) return false;
  if (r.finishing !== undefined && !validFinishing(r.finishing)) return false;
  if (r.lastPart !== undefined && !num(r.lastPart)) return false;
  return r.interruptedAt === undefined || num(r.interruptedAt);
}

function validPendingDelete(p: unknown): p is PendingDelete {
  if (!p || typeof p !== 'object') return false;
  const r = p as Record<string, unknown>;
  if (typeof r.name !== 'string') return false;
  if (r.dir === 'work') return parsePartName(r.name) !== null || isLegacyRecordingName(r.name) || isLegacyAacName(r.name);
  if (r.dir === 'memos') return isJoiningName(r.name) || /^\d{10,16}-[0-9a-z]{1,16}\.(wav|m4a)$/.test(r.name);
  return false;
}

/**
 * The stored state, validated entry by entry: a session naming any file outside its own
 * grammar (a corrupt or foreign manifest) is quarantined — dropped from the state, so nothing
 * moves or deletes by its names — and its real audio is then found again by name
 * (`unclaimedFiles`). A torn or unreadable file reads as empty, with the same recovery.
 */
export function parseRecorderState(text: string | null): { state: RecorderState; quarantined: number } {
  if (!text) return { state: EMPTY_RECORDER_STATE, quarantined: 0 };
  try {
    const raw = JSON.parse(text) as Record<string, unknown>;
    if (raw?.v !== 1) return { state: EMPTY_RECORDER_STATE, quarantined: 1 };
    let quarantined = 0;
    let active: RecorderSession | null = null;
    if (raw.active !== null && raw.active !== undefined) {
      if (validSession(raw.active)) active = raw.active;
      else quarantined++;
    }
    const list = Array.isArray(raw.interrupted) ? raw.interrupted : [];
    const interrupted = list.filter((s): s is RecorderSession => {
      const ok = validSession(s);
      if (!ok) quarantined++;
      return ok;
    });
    const pd = Array.isArray(raw.pendingDeletes) ? raw.pendingDeletes : [];
    const pendingDeletes = pd.filter(validPendingDelete);
    quarantined += pd.length - pendingDeletes.length;
    return { state: { v: 1, active, interrupted, pendingDeletes }, quarantined };
  } catch {
    return { state: EMPTY_RECORDER_STATE, quarantined: 1 };
  }
}

/** Every files-dir name the state accounts for (parts' WAVs and AACs, pending deletes). */
export function claimedNames(state: RecorderState): Set<string> {
  const out = new Set<string>();
  const add = (p: RecordingPart) => {
    out.add(p.wav);
    if (p.m4a) out.add(p.m4a);
    if (!p.legacy) out.add(p.wav.replace(/\.wav$/, '.m4a'));
  };
  for (const s of [state.active, ...state.interrupted]) {
    if (!s) continue;
    s.parts.forEach(add);
    if (s.live) add(s.live);
  }
  for (const p of state.pendingDeletes) if (p.dir === 'work') out.add(p.name);
  return out;
}

/**
 * Working files in the files dir that no session accounts for: our own parts grouped by
 * session id (in part order), each legacy WAV on its own, and legacy AACs listed apart (their
 * names say nothing about which WAV they belong to). Only asked while the native recorder is
 * known to be closed, so none of them is being written.
 */
export function unclaimedFiles(
  names: string[],
  state: RecorderState,
): { groups: { sessionId: string | null; wavs: string[] }[]; strayAac: string[] } {
  const claimed = claimedNames(state);
  const ours = new Map<string, { index: number; name: string }[]>();
  const groups: { sessionId: string | null; wavs: string[] }[] = [];
  const strayAac: string[] = [];
  for (const name of names) {
    if (claimed.has(name)) continue;
    const part = parsePartName(name);
    if (part) {
      if (part.ext !== 'wav') continue;
      const list = ours.get(part.sessionId) ?? [];
      list.push({ index: part.index, name });
      ours.set(part.sessionId, list);
    } else if (isLegacyRecordingName(name)) {
      groups.push({ sessionId: null, wavs: [name] });
    } else if (isLegacyAacName(name)) {
      strayAac.push(name);
    }
  }
  for (const [sessionId, list] of ours) {
    groups.push({ sessionId, wavs: list.sort((a, b) => a.index - b.index).map((p) => p.name) });
  }
  return { groups, strayAac };
}

/** The parts' summed length. */
export function sessionDurationMs(session: RecorderSession): number {
  if (session.finishing?.durationMs !== undefined) return session.finishing.durationMs;
  return session.parts.reduce((sum, p) => sum + (p.durationMs ?? 0), 0);
}

/**
 * The next part's number: above every part the session names or ever gave out (`lastPart`),
 * and never one whose WAV or AAC is on disk (a part whose delete failed must not be appended to: audio-studio opens the WAV
 * in append mode and writes a second header).
 */
export function nextPartIndex(session: RecorderSession, occupied: (name: string) => boolean = () => false): number {
  let max = session.lastPart ?? 0;
  for (const p of [...session.parts, ...(session.live ? [session.live] : [])]) {
    const parsed = parsePartName(p.wav);
    if (parsed && parsed.index > max) max = parsed.index;
  }
  let n = max + 1;
  while (occupied(`${partStem(session.id, n)}.wav`) || occupied(`${partStem(session.id, n)}.m4a`)) n++;
  return n;
}

/** What one card shows. Resume is offered only before Finish began. */
export interface InterruptedCard {
  id: string;
  durationMs: number;
  /** False once Finish was tapped: what is left is Finish again or Discard. */
  canResume: boolean;
}

/** Whether a new recording has to wait for one of these (v0.40). One whose Finish was tapped and failed is
 *  decided; its card stays, but a recording that can never be saved must not take the mic with it. */
export function blocksNewRecording(cards: readonly InterruptedCard[]): boolean {
  return cards.some((c) => c.canResume);
}

export function cardFor(session: RecorderSession): InterruptedCard {
  return { id: session.id, durationMs: sessionDurationMs(session), canResume: !session.finishing };
}

/** The card's headline. */
export function interruptedLabel(durationMs: number): string {
  return `Recording interrupted at ${formatDuration(durationMs) ?? '0:00'}`;
}

/** v0.40 (user, 2026-12-24): one interrupted recording at a time, and no new one beside it. Said when
 *  the mic is tapped while one waits. */
export const INTERRUPTED_FIRST_TOAST = 'Resume, finish or discard the interrupted recording first.';
/** Said instead while one of the card's buttons is still at work. */
export const INTERRUPTED_BUSY_TOAST = 'Still working on the interrupted recording. Try again in a moment.';

/** The toast when the X on a resumed recording dropped only the new part. */
export const RESUMED_PART_DISCARDED_TOAST = 'Discarded the new part. The earlier recording is still below.';

/** The toast when a recording could not be finished or stopped cleanly and was kept. */
export const RECORDING_KEPT_TOAST = 'The recording was kept below. Try Finish again.';
