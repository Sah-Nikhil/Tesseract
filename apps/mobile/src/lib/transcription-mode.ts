// v0.31.11 (ADR-0050) — who transcribes a memo recorded on this phone.
//
// One setting, three values: `both` (the phone drafts, the desktop finalises, ADR-0049),
// `phone` (the phone's transcript is final) and `desktop` (the phone transcribes
// nothing). The desktop's `config.json` is the source of truth and serves the value on
// `/health`; this phone mirrors it, and a change made here is sent to the desktop.
//
// **The memo carries the decision, not the setting.** The mode is read when a memo is
// captured and when the phone's transcribe step writes its result, and the memo is
// marked (`transcript_by`). A later mode change never rewrites a memo already marked.
//
// Pure, no native imports, so jest can reach it. The AsyncStorage half and the React
// hook are `transcription-mode-store.ts`; the network half is `api/client.ts`.

import { TRANSCRIPTION_MODES, type ObjectType, type TranscriptBy, type TranscriptionMode } from '@tesseract/shared';

import { isDraftWindow } from '../ai/whisperWindow';

export const DEFAULT_TRANSCRIPTION_MODE: TranscriptionMode = 'both';

/** Any value that is not one of the three modes reads as `both` (the contract's rule for
 *  `config.json`, applied to everything this phone reads: storage and `/health`). */
export function parseTranscriptionMode(raw: unknown): TranscriptionMode {
  return TRANSCRIPTION_MODES.find((m) => m === raw) ?? DEFAULT_TRANSCRIPTION_MODE;
}

/** What the phone knows. `pending` is a change made on this phone that the desktop has
 *  not confirmed yet: it applies here at once, and it is sent at the next contact. */
export interface ModeState {
  mode: TranscriptionMode;
  pending: boolean;
}

export const INITIAL_MODE_STATE: ModeState = { mode: DEFAULT_TRANSCRIPTION_MODE, pending: false };

/** The stored form. Anything unreadable is the default, never an error: a setting must
 *  not be able to stop a capture. */
export function parseStoredModeState(raw: string | null): ModeState {
  if (!raw) return INITIAL_MODE_STATE;
  try {
    const data: unknown = JSON.parse(raw);
    if (typeof data !== 'object' || data === null) return INITIAL_MODE_STATE;
    const d = data as Record<string, unknown>;
    return { mode: parseTranscriptionMode(d.mode), pending: d.pending === true };
  } catch {
    return INITIAL_MODE_STATE;
  }
}

export function serialiseModeState(state: ModeState): string {
  return JSON.stringify({ mode: state.mode, pending: state.pending });
}

/** The user picked a mode on this phone. Picking the one already in force changes
 *  nothing, so tapping the selected segment does not invent a change to send. */
export function chooseMode(state: ModeState, mode: TranscriptionMode): ModeState {
  return state.mode === mode ? state : { mode, pending: true };
}

/**
 * What to do with the mode a `/health` answer carried.
 *
 * - A pending change wins: it is the latest thing the user did, so the phone keeps its
 *   mode and `send` names what to `PUT` to the desktop.
 * - With nothing pending the phone adopts the desktop's value.
 * - A desktop older than v0.31.11 sends no mode (`undefined`): nothing to adopt, the
 *   phone keeps what it has.
 */
export function reconcile(
  local: ModeState,
  fromDesktop: unknown,
): { state: ModeState; send: TranscriptionMode | null } {
  if (local.pending) return { state: local, send: local.mode };
  if (fromDesktop === undefined || fromDesktop === null) return { state: local, send: null };
  const mode = parseTranscriptionMode(fromDesktop);
  return { state: mode === local.mode ? local : { mode, pending: false }, send: null };
}

/** After a `PUT` of `sent`. A failure stays pending. So does a success for a mode the
 *  user has since changed away from: the newer choice still has to be sent. */
export function afterSend(state: ModeState, sent: TranscriptionMode, ok: boolean): ModeState {
  if (!ok || !state.pending || state.mode !== sent) return state;
  return { mode: state.mode, pending: false };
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
}

/**
 * The one place a mode turns into what a fresh voice memo gets, for a recorded memo and
 * a shared voice note alike.
 *
 * `desktop`: no transcribe, decode or title stage at all (there is no transcript to
 * title from), the memo is marked for the desktop, and the WAV is not kept. `both` and
 * `phone` queue the phone's pipeline as before; they differ only in what the transcribe
 * step writes afterwards (`transcriptByAfterPhone`).
 */
export function captureTranscription(mode: TranscriptionMode, kind: CaptureKind): CaptureTranscription {
  if (mode === 'desktop') return { pendingPipeline: null, transcriptBy: 'desktop_pending', keepWav: false };
  return { pendingPipeline: kind === 'shared' ? 'decode' : 'transcribe', transcriptBy: null, keepWav: true };
}

/**
 * `transcript_by` for a transcript this phone has just made with `audioCtx`.
 *
 * `phone`: always final (NULL), short window included, so the desktop leaves it alone.
 * `both`: a short-window transcript is a draft the desktop replaces (ADR-0049).
 * `desktop` is answered like `both`: the phone only gets here for a memo queued before
 * the switch, and a user who wants the desktop's transcript gets it for that one too.
 */
export function transcriptByAfterPhone(mode: TranscriptionMode, audioCtx: number): 'mobile_draft' | null {
  if (mode === 'phone') return null;
  return isDraftWindow(audioCtx) ? 'mobile_draft' : null;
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
 * allowlist). Only the two marks the desktop acts on are sent: a draft to re-transcribe
 * and a memo waiting for the desktop. A final transcript omits the field.
 */
export function pushedTranscriptBy(
  type: ObjectType,
  transcriptBy: TranscriptBy | null | undefined,
): { transcriptBy?: 'mobile_draft' | 'desktop_pending' } {
  if (type !== 'voice_memo') return {};
  if (transcriptBy === 'mobile_draft' || transcriptBy === 'desktop_pending') return { transcriptBy };
  return {};
}

/**
 * Whether the desktop answered a marked push with a transcript of its own. It keeps a
 * `'desktop'` or `'user'` transcript over a draft or a waiting memo and returns the row
 * it kept; the phone then takes that row, because the pull's cursor may already be past
 * it (`api/sync.ts`, step 3b).
 */
export function desktopKeptItsTranscript(
  sent: TranscriptBy | null | undefined,
  stored: TranscriptBy | null | undefined,
): boolean {
  return sent != null && stored != null && stored !== sent;
}

// --- Settings ---

/** Phone / Both / Desktop, in the order the control shows them. */
export const TRANSCRIPTION_MODE_OPTIONS: { value: TranscriptionMode; label: string }[] = [
  { value: 'phone', label: 'Phone' },
  { value: 'both', label: 'Both' },
  { value: 'desktop', label: 'Desktop' },
];

const MODE_HINTS: Record<TranscriptionMode, string> = {
  phone: 'This phone only. Fastest, and the desktop never corrects it.',
  both: 'This phone shows a draft at once. The desktop replaces it.',
  desktop: 'The desktop only. Nothing to read until it has been reached, and no model needed here.',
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
  /** The user picked a mode on this phone. */
  choose(mode: TranscriptionMode): void;
  /** Changes whenever a local choice is made or confirmed. A `/health` answer requested
   *  under an older epoch describes the desktop before that, so `learn` ignores it. */
  epoch(): number;
  /** A `/health` answer's mode. Resolves to the mode to `PUT`, or null. */
  learn(fromDesktop: unknown, requestedAtEpoch: number): Promise<TranscriptionMode | null>;
  /** The outcome of a `PUT`. */
  sent(mode: TranscriptionMode, ok: boolean): void;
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
export function createTranscriptionModeStore(storage: ModeStorage): TranscriptionModeStore {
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
        if (changedBy === 'user') return;
        if (changedBy === 'desktop' && !stored.pending) return;
        set(stored.mode === state.mode && stored.pending === state.pending ? state : stored, false);
      })
      .catch(() => {});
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
      const next = chooseMode(state, mode);
      if (next === state) return;
      changedBy = 'user';
      epoch += 1;
      set(next, true);
    },
    epoch: () => epoch,
    async learn(fromDesktop, requestedAtEpoch) {
      await ready();
      const { state: next, send } = reconcile(state, fromDesktop);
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
    sent(mode, ok) {
      const next = afterSend(state, mode, ok);
      if (next === state) return;
      epoch += 1;
      set(next, true);
    },
  };
}
