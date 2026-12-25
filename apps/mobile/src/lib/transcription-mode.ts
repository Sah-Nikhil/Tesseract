// v0.31.11 (ADR-0050) — who transcribes a memo recorded on this phone.
//
// One setting, two values since v0.37.2 (ADR-0061): `phone` (the phone's transcript is
// final) and `desktop` (the phone transcribes nothing). The third, `both` (the phone
// drafted a short memo, the desktop finalised it, ADR-0049), is retired: a stored or
// received `both` reads as `phone`. The desktop's `config.json` is the source of truth
// and serves the value on `/health`; this phone mirrors it, and a change made here is
// sent to the desktop.
//
// **The memo carries the decision, not the setting.** The mode is read when a memo is
// captured and recorded on it (`transcription_mode_at_capture`). A later mode change
// never rewrites a memo already captured — except v0.37.2's one-time migration of
// queued Both-mode memos to Phone (phone migration 23).
//
// Pure, no native imports, so jest can reach it. The AsyncStorage half and the React
// hook are `transcription-mode-store.ts`; the network half is `api/client.ts`.

import {
  normalizeTranscriptionMode,
  RETIRED_TRANSCRIPTION_MODE,
  type ObjectType,
  type TranscriptBy,
  type TranscriptionMode,
  type TranscriptSegment,
} from '@tesseract/shared';

/** v0.37.2 (ADR-0061): `phone`, which is what every Both user moved to (it was `both`). */
export const DEFAULT_TRANSCRIPTION_MODE: TranscriptionMode = 'phone';

/** Any value that is not one of the modes reads as the default (the contract's rule for
 *  `config.json`, applied to everything this phone reads: storage, `/health` and the
 *  memo's `transcription_mode_at_capture`). v0.37.2: the retired `both` — from storage
 *  written before the update, a queued memo, or a desktop that has not been updated —
 *  reads as `phone`. */
export function parseTranscriptionMode(raw: unknown): TranscriptionMode {
  return normalizeTranscriptionMode(raw) ?? DEFAULT_TRANSCRIPTION_MODE;
}

/** What the phone knows. `pending` is a change made on this phone that the desktop has
 *  not confirmed yet: it applies here at once, and it is sent at the next contact. */
export interface ModeState {
  mode: TranscriptionMode;
  pending: boolean;
  /** v0.31.22: when this value was chosen, epoch ms — by the user on this phone, or by
   *  the desktop if this phone adopted it. 0 means "not known", which loses to any
   *  stamped change. */
  changedAt: number;
}

export const INITIAL_MODE_STATE: ModeState = { mode: DEFAULT_TRANSCRIPTION_MODE, pending: false, changedAt: 0 };

/** Every field, for the identity-stable returns below: the store compares states by
 *  reference, so a new object with the same contents is a re-render for nothing. */
function sameState(a: ModeState, b: ModeState): boolean {
  return a.mode === b.mode && a.pending === b.pending && a.changedAt === b.changedAt;
}

/** The stored form. Anything unreadable is the default, never an error: a setting must
 *  not be able to stop a capture. */
export function parseStoredModeState(raw: string | null): ModeState {
  if (!raw) return INITIAL_MODE_STATE;
  try {
    const data: unknown = JSON.parse(raw);
    if (typeof data !== 'object' || data === null) return INITIAL_MODE_STATE;
    const d = data as Record<string, unknown>;
    return {
      mode: parseTranscriptionMode(d.mode),
      pending: d.pending === true,
      changedAt: typeof d.changedAt === 'number' && d.changedAt > 0 ? d.changedAt : 0,
    };
  } catch {
    return INITIAL_MODE_STATE;
  }
}

/** v0.37.2 (ADR-0061): whether the stored state still names the retired `both`, so the store
 *  rewrites it once as `phone` (same `pending`, same `changedAt`: a re-stamped migration would
 *  beat a newer real choice made on the desktop meanwhile). */
export function isLegacyStoredMode(raw: string | null): boolean {
  if (!raw) return false;
  try {
    const data: unknown = JSON.parse(raw);
    return typeof data === 'object' && data !== null && (data as Record<string, unknown>).mode === RETIRED_TRANSCRIPTION_MODE;
  } catch {
    return false;
  }
}

export function serialiseModeState(state: ModeState): string {
  return JSON.stringify({ mode: state.mode, pending: state.pending, changedAt: state.changedAt });
}

/** The user picked a mode on this phone. Picking the one already in force changes
 *  nothing, so tapping the selected segment does not invent a change to send.
 *
 *  v0.31.22: `now` is when they picked it, and it is what decides a conflict with the
 *  desktop. Passed in rather than read here, so this stays pure and so the React Compiler
 *  never sees a `Date.now()` on a render path. */
export function chooseMode(state: ModeState, mode: TranscriptionMode, now: number): ModeState {
  return state.mode === mode ? state : { mode, pending: true, changedAt: now };
}

/**
 * What to do with the mode a `/health` answer carried.
 *
 * v0.31.22: **the newer change wins**, and `desktopChangedAt` is what makes that
 * decidable. Until this phase any pending change won on reconnect, on the stated grounds
 * that it was "the latest thing the user did" (ADR-0050) — which is false for exactly the
 * case the ordering exists for: a mode chosen on the phone while the desktop was
 * unreachable, and then a different one chosen on the desktop afterwards.
 *
 * - A pending change wins while it is at least as new as the desktop's. A tie goes to the
 *   phone: the two choices cannot be ordered, and treating it as a loss would leave the
 *   change pending and re-sent on every probe for ever.
 * - Otherwise the phone adopts the desktop's value, pending change and all.
 * - A desktop older than v0.31.11 sends no mode (`undefined`): nothing to adopt. One older
 *   than v0.31.22 sends no time, which reads as 0, so any stamped local change wins — and
 *   an unstamped one ties and still wins, which is v0.31.11's behaviour unchanged.
 *
 * Two clocks are being compared, so a phone whose clock is behind can lose a change it
 * really did make later. That is the cost of ordering this at all; see
 * `vault.rs::transcription_mode_changed_at`.
 */
export function reconcile(
  local: ModeState,
  fromDesktop: unknown,
  desktopChangedAt?: number,
): { state: ModeState; send: TranscriptionMode | null } {
  if (fromDesktop === undefined || fromDesktop === null) {
    return { state: local, send: local.pending ? local.mode : null };
  }
  const mode = parseTranscriptionMode(fromDesktop);
  const desktopAt = typeof desktopChangedAt === 'number' && desktopChangedAt > 0 ? desktopChangedAt : 0;
  if (local.pending && local.changedAt >= desktopAt) return { state: local, send: local.mode };
  const adopted: ModeState =
    mode === local.mode
      ? { mode: local.mode, pending: false, changedAt: Math.max(local.changedAt, desktopAt) }
      : { mode, pending: false, changedAt: desktopAt };
  return { state: sameState(local, adopted) ? local : adopted, send: null };
}

/** What the desktop answered a `PUT` with: the mode as stored once it had judged the
 *  write (v0.31.22). `ok: false` is any failure to get an answer. */
export interface SendOutcome {
  ok: boolean;
  stored?: { mode: TranscriptionMode; changedAt: number };
}

/**
 * After a `PUT` of `sent`. A failure stays pending. So does a success for a mode the user
 * has since changed away from: the newer choice still has to be sent.
 *
 * v0.31.22: the answer carries the value that won. If this phone's change lost to a newer
 * desktop one, the phone adopts the winner here — staying pending would re-send a change
 * the desktop has already refused, on every probe, for ever.
 */
export function afterSend(state: ModeState, sent: TranscriptionMode, outcome: SendOutcome): ModeState {
  if (!outcome.ok || !state.pending || state.mode !== sent) return state;
  const stored = outcome.stored;
  if (stored && stored.mode !== sent) return { mode: stored.mode, pending: false, changedAt: stored.changedAt };
  return { mode: state.mode, pending: false, changedAt: stored?.changedAt ?? state.changedAt };
}

/**
 * The mode this phone acts on. An iPhone has no speech model it can run (`checkDevice` declares
 * no runtime there), so its memos always go to the desktop: `phone`, the default and what an
 * Android phone on the same Vault may have chosen, would leave them waiting for a model for
 * ever. The stored, Vault-wide setting is left alone.
 */
export function modeForPlatform(mode: TranscriptionMode, os: string): TranscriptionMode {
  return os === 'ios' ? 'desktop' : mode;
}

// --- What a mode makes the phone do with a memo ---

export type CaptureKind =
  /** Recorded here: a 16 kHz WAV is on disk beside the kept m4a. */
  | 'recorded'
  /** Shared from another app: one audio file, no WAV until `decode` makes one. */
  | 'shared';

export interface CaptureTranscription {
  /** The first pipeline stage, or null when this phone does none of it. */
  pendingPipeline: 'transcribe' | 'decode' | null;
  /** `transcript_by` as written at capture. */
  transcriptBy: 'desktop_pending' | null;
  /** Whether the recorder's raw WAV is kept (it is only ever Whisper's input). */
  keepWav: boolean;
  /** v0.31.20: the mode this plan was made from, written on the memo
   *  (`transcription_mode_at_capture`) so the transcribe step decides from it rather than
   *  from whatever the setting says by the time it runs. */
  modeAtCapture: TranscriptionMode;
}

/**
 * The one place a mode turns into what a fresh voice memo gets, for a recorded memo and
 * a shared voice note alike.
 *
 * `desktop`: no transcribe, decode or title stage at all (there is no transcript to
 * title from), the memo is marked for the desktop, and the WAV is not kept. `phone`
 * queues the phone's pipeline, and its transcript is final (v0.37.2: always; until then
 * `both` queued the same pipeline and marked a short-window transcript as a draft).
 */
export function captureTranscription(mode: TranscriptionMode, kind: CaptureKind): CaptureTranscription {
  if (mode === 'desktop') {
    return { pendingPipeline: null, transcriptBy: 'desktop_pending', keepWav: false, modeAtCapture: mode };
  }
  return {
    pendingPipeline: kind === 'shared' ? 'decode' : 'transcribe',
    transcriptBy: null,
    keepWav: true,
    modeAtCapture: mode,
  };
}

/**
 * v0.37 (the user's decision of 2026-12-08): whether a transcript is saved with an
 * "incomplete" mark, its WAV kept so the step can run again (`APPLY_INCOMPLETE_TRANSCRIPT_SQL`),
 * instead of being applied normally. A cut-short transcript in Phone mode — since v0.37.2 every
 * transcript this phone makes (until then a Both-mode one was a draft the desktop replaced);
 * `desktop` mode never transcribes here.
 */
export function keepsWavForRerun(mode: TranscriptionMode, incomplete: boolean): boolean {
  return incomplete && mode === 'phone';
}

/**
 * Whether the raw WAV may be deleted at capture. Only when the mode does not keep it,
 * and never when it is the memo's one audio file: the recorder hands back the WAV as
 * the listenable copy when no compressed one was produced, and that file is what plays
 * and what the desktop receives.
 */
export function shouldDiscardWav(plan: CaptureTranscription, wavPath: string, audioPath: string): boolean {
  return !plan.keepWav && wavPath !== '' && wavPath !== audioPath;
}

// --- The push ---

/**
 * The `transcriptBy` a push carries, as a fragment of `IncomingObject` (`api/sync.ts`'s
 * allowlist). Only the marks the desktop acts on are sent: a draft to re-transcribe (since
 * v0.37.2 only a draft made before the update, still in flight; the desktop finalises it), a
 * memo waiting for the desktop, and (v0.31.31) a transcript the user edited, which the
 * desktop takes over its own and re-titles. A final transcript omits the field.
 */
export function pushedTranscriptBy(
  type: ObjectType,
  transcriptBy: TranscriptBy | null | undefined,
  desktopTakesPartial = false,
): { transcriptBy?: 'mobile_draft' | 'desktop_pending' | 'user' | 'mobile_partial' } {
  if (type !== 'voice_memo') return {};
  if (transcriptBy === 'mobile_draft' || transcriptBy === 'desktop_pending' || transcriptBy === 'user') {
    return { transcriptBy };
  }
  // v0.37 (ADR-0058, 2026-12-08): and the Incomplete mark, so the desktop shows the text
  // labelled and makes no title or summary from it. Its absence later (complete or kept)
  // clears it there.
  // v0.37 (review of 2026-12-09, S4): only to a desktop that knows the mark
  // (`desktopTakesPartialMark`). An older one stores `COALESCE(pushed, stored)` and could never
  // clear it, so a memo completed or kept here would stay marked there — and on this phone's
  // next pull. To such a desktop the text goes up as an ordinary final transcript, as before
  // the mark existed.
  if (transcriptBy === 'mobile_partial' && desktopTakesPartial) return { transcriptBy };
  return {};
}

/**
 * v0.37 (review of 2026-12-09, S4): whether the desktop that answered `/health` understands
 * the Incomplete mark. Every desktop that does serves `partialAcceptAfter` (the setting that
 * clears it), and no older one does. An unparsed body says nothing, so it counts as no.
 */
export function desktopTakesPartialMark(health: { partialAcceptAfter?: unknown } | null | undefined): boolean {
  return typeof health?.partialAcceptAfter === 'string';
}

/**
 * v0.37 (review of 2026-12-09, N-a): the version of the words a push carries — only with a
 * `'user'` transcript, and only when known (`transcript_edited_at`: this phone's edit, or the
 * desktop's version it pulled). The desktop keeps its own later edit of the words against a
 * push whose version is not newer, even when the push wins last-write-wins for a rename. An
 * older desktop ignores the field.
 */
export function pushedTranscriptVersion(
  type: ObjectType,
  transcriptBy: TranscriptBy | null | undefined,
  editedAt: number | null | undefined,
): { transcriptVersion?: number } {
  if (type !== 'voice_memo' || transcriptBy !== 'user') return {};
  return typeof editedAt === 'number' && editedAt > 0 ? { transcriptVersion: editedAt } : {};
}

/**
 * v0.31.31 (ADR-0054): the segments a push carries — a memo's, only when it has some.
 * Never `null`: a phone that hasn't pulled the desktop's timings yet must not clear them;
 * an edit clears them on the desktop by its `'user'` mark instead.
 */
export function pushedTranscriptSegments(
  type: ObjectType,
  segments: readonly TranscriptSegment[] | null | undefined,
): { transcriptSegments?: TranscriptSegment[] } {
  if (type !== 'voice_memo' || !segments || segments.length === 0) return {};
  return { transcriptSegments: [...segments] };
}

/**
 * Whether the desktop answered a marked push with a transcript of its own. It keeps a
 * `'desktop'` or `'user'` transcript over a draft or a waiting memo and returns the row
 * it kept; the phone then takes that row, because the pull's cursor may already be past
 * it (`api/sync.ts`, step 3b).
 *
 * v0.31.31: and a **`'user'`** transcript whatever the push carried — an unmarked one
 * too. The desktop keeps a user's edit against every push (ADR-0049), but a final phone
 * transcript is pushed unmarked and with the memo's capture-time `modifiedAt`, older
 * than the edit, so the desktop changes nothing, no later pull brings the edit back,
 * and without this the phone would show its own words over the user's for good.
 */
export function desktopKeptItsTranscript(
  sent: TranscriptBy | null | undefined,
  stored: TranscriptBy | null | undefined,
  sentContent?: string | null,
  storedContent?: string | null,
): boolean {
  // v0.37 (review of 2026-12-09, N-a): a 'user' push the desktop answered with other 'user'
  // words: it kept its own newer edit (`transcriptVersion` not newer). Taken now, because the
  // push may have won last-write-wins with this phone's clock and the pull's cursor may already
  // be past the row.
  if (stored === 'user' && sent === 'user') {
    return sentContent !== undefined && storedContent !== undefined && sentContent !== storedContent;
  }
  if (stored === 'user') return sent !== 'user';
  // v0.37 (review of 2026-12-09, N1): and a `'desktop'` transcript after an unmarked push. The
  // desktop's "Transcribe again" can land while this phone's complete re-run waits to push; the
  // pull skips the unpushed row and moves its cursor past the desktop's write, and the desktop
  // keeps its words against the push. Without this each device would show different complete
  // text for good. A row taken here is skipped if it was changed again meanwhile (`needs_push`).
  if (stored === 'desktop') return true;
  return sent != null && stored != null && stored !== sent;
}

// --- Settings ---

/** Phone / Desktop, in the order the control shows them (v0.37.2: Both is retired). */
export const TRANSCRIPTION_MODE_OPTIONS: { value: TranscriptionMode; label: string }[] = [
  { value: 'phone', label: 'Phone' },
  { value: 'desktop', label: 'Desktop' },
];

const MODE_HINTS: Record<TranscriptionMode, string> = {
  phone: 'This phone transcribes at once, offline. Its transcript is final.',
  desktop: 'The desktop transcribes once it is reached. No model needed here.',
};

export function transcriptionModeHint(mode: TranscriptionMode): string {
  return MODE_HINTS[mode];
}

export const PENDING_MODE_NOTE = 'This change will be sent to the desktop when it is next reached.';

// --- The store ---

export interface ModeStorage {
  read(): Promise<string | null>;
  write(value: string): Promise<void>;
}

export interface TranscriptionModeStore {
  /** The current state. Same object until it changes (`useSyncExternalStore`). */
  get(): ModeState;
  subscribe(listener: () => void): () => void;
  /** Resolves once the stored state has been read, or after `READY_TIMEOUT_MS`. Never
   *  rejects and never hangs: a capture waits on it. */
  ready(): Promise<void>;
  /** The user picked a mode on this phone. Stamped with `Date.now()` (v0.31.22). */
  choose(mode: TranscriptionMode): void;
  /** Changes whenever a local choice is made or confirmed. A `/health` answer requested
   *  under an older epoch describes the desktop before that, so `learn` ignores it. */
  epoch(): number;
  /** A `/health` answer's mode, and when the desktop says it was chosen (v0.31.22).
   *  Resolves to the mode to `PUT`, or null. */
  learn(fromDesktop: unknown, requestedAtEpoch: number, desktopChangedAt?: number, isCurrent?: () => boolean): Promise<TranscriptionMode | null>;
  /** The outcome of a `PUT`, including the value the desktop kept (v0.31.22). */
  sent(mode: TranscriptionMode, outcome: SendOutcome): void;
}

/** How long a caller waits for the stored state. The read takes milliseconds; this is
 *  for a storage call that never settles, which must not hold up a recording. */
export const READY_TIMEOUT_MS = 1000;

/**
 * The mode store over an injected storage, so jest runs it against a fake.
 *
 * The state applies in memory at once and is written behind it, best effort: a failed
 * write costs the setting at the next launch and nothing now. A stored state that is
 * read late (after `ready` timed out) still lands, unless something newer happened in
 * the meantime: a choice made here, or a desktop value adopted over a stored state with
 * nothing pending.
 */
export function createTranscriptionModeStore(
  storage: ModeStorage,
  /** v0.31.22: when a local choice happened. Injected so a test can fix it; production
   *  passes nothing and gets the wall clock. */
  now: () => number = () => Date.now(),
): TranscriptionModeStore {
  let state: ModeState = INITIAL_MODE_STATE;
  let epoch = 0;
  let changedBy: 'user' | 'desktop' | null = null;
  let hydration: Promise<void> | null = null;
  const listeners = new Set<() => void>();

  const set = (next: ModeState, persist: boolean): void => {
    if (next === state) return;
    state = next;
    if (persist) void storage.write(serialiseModeState(next)).catch(() => {});
    // `.forEach`, not `for…of`: see `api/sync.ts`'s note on babel runtime helpers.
    listeners.forEach((listener) => {
      listener();
    });
  };

  const hydrate = (): Promise<void> => {
    hydration ??= storage
      .read()
      .then((raw) => {
        const stored = parseStoredModeState(raw);
        // Both returns below mean a newer state was already written over the stored one.
        if (changedBy === 'user') return;
        if (changedBy === 'desktop' && !stored.pending) return;
        // v0.37.2: compared on every field, the stamp included. Until the default became `phone`
        // a stored state never matched the initial one in mode and pending while differing in its
        // stamp; now a stored `phone` with a stamp did, and the stamp was dropped (read as 0, so
        // any desktop value would have beaten a real choice made here).
        set(sameState(stored, state) ? state : stored, false);
        // v0.37.2 (ADR-0061): the one-time migration. A stored `both` was read as `phone`
        // above; writing it back means the retired value is gone after the first launch.
        // Idempotent: the next read finds `phone`.
        if (isLegacyStoredMode(raw)) void storage.write(serialiseModeState(state)).catch(() => {});
      })
      .catch(() => { hydration = null; });
    return hydration;
  };

  const ready = (): Promise<void> =>
    new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, READY_TIMEOUT_MS);
      void hydrate().then(() => {
        clearTimeout(timer);
        resolve();
      });
    });

  return {
    get: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    ready,
    choose(mode) {
      const next = chooseMode(state, mode, now());
      if (next === state) return;
      changedBy = 'user';
      epoch += 1;
      set(next, true);
    },
    epoch: () => epoch,
    async learn(fromDesktop, requestedAtEpoch, desktopChangedAt, isCurrent = () => true) {
      await ready();
      if (!isCurrent()) return null;
      const { state: next, send } = reconcile(state, fromDesktop, desktopChangedAt);
      if (send !== null) return send;
      // Asked before the last local change was made or confirmed: the answer may be the
      // desktop's value from before it, and adopting it would undo that change.
      if (requestedAtEpoch !== epoch) return null;
      if (next !== state) {
        changedBy ??= 'desktop';
        set(next, true);
      }
      return null;
    },
    sent(mode, outcome) {
      const next = afterSend(state, mode, outcome);
      if (next === state) return;
      epoch += 1;
      set(next, true);
    },
  };
}
