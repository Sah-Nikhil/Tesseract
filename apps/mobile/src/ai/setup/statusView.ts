// One-tap AI setup: what the status line says, as a pure function of the stored state, the
// runtime state and what is installed. Shared by the setup screen and Settings.

import {
  SPEECH_LANGUAGES,
  speechCandidate,
  speechErrorKeyName,
  speechLanguageGapNotes,
  type SpeechLanguage,
  type SpeechPick,
  type SpeechPreference,
  type SpeechRuntimeBuild,
  type SpeechWaitSource,
} from '@tesseract/shared';

import { phoneArtifact, QWEN3_TITLES, type TitlesDecision } from './artifacts';
import { remainingQueueBytes, speechUnavailableNow, type SetupState } from './setupState';
import type { QueueWait, SetupRuntime } from './setupStore';
import type { ModelOffer, SetupOffer } from './modelOffer';
import type { SpeedOffer } from './speedTuning';

export const PREFERENCE_OPTIONS: { value: SpeechPreference; label: string }[] = [
  { value: 'fast', label: 'Fast' },
  { value: 'balanced', label: 'Balanced' },
  { value: 'accurate', label: 'Accurate' },
];

/** The one-line trade-off under the slider. */
export function preferenceHint(p: SpeechPreference): string {
  switch (p) {
    case 'fast':
      return 'Transcripts arrive soonest; a smaller model may miss more words.';
    case 'accurate':
      return 'The most accurate model this phone can run; long memos take longer.';
    default:
      return 'The most accurate model that still keeps waits reasonable on this phone.';
  }
}

/** The language picker's choices (ADR-0060). */
export const LANGUAGE_OPTIONS: readonly SpeechLanguage[] = SPEECH_LANGUAGES;

/** Toggle one language in the picker. The last one cannot be turned off: transcription needs a
 *  language, and an empty choice would silently mean English anyway. Display order is kept. */
export function toggleLanguage(chosen: readonly string[], code: string): string[] {
  if (chosen.includes(code)) return chosen.length > 1 ? chosen.filter((c) => c !== code) : [...chosen];
  return SPEECH_LANGUAGES.map((l) => l.code).filter((c) => c === code || chosen.includes(c));
}

/** Plain-language notes under the picker for what the choice means today. */
export function languageNotes(chosen: readonly string[]): string[] {
  const notes: string[] = [];
  if (chosen.length > 1) {
    notes.push('With more than one language, each memo’s language is detected on its own. Short memos are sometimes detected wrongly.');
  }
  if (chosen.includes('hi')) {
    // ADR-0060: no model is offered for mixed speech until it is measured on real mixed memos;
    // say so rather than let it look supported. v0.37.1: the script is the Settings choice.
    notes.push(
      'Memos that mix Hindi and English in one sentence aren’t supported yet. Hindi is shown in Latin letters unless you choose Devanagari in Settings.',
    );
  }
  return notes;
}

/**
 * v0.37: the chosen languages this build has no model for, said under the picker before
 * Continue ("Hindi needs transcribe.cpp, whose build in this app has not been measured yet.").
 * From the catalog, the lab rows and the declared runtime builds (`phoneRuntimeBuildsHere()`,
 * which reads the CPU but loads nothing), so it needs no device check.
 */
export function languageRuntimeNotes(chosen: readonly string[], runtimes: readonly SpeechRuntimeBuild[]): string[] {
  const notes = speechLanguageGapNotes({ languages: chosen, runtimes });
  return notes.length > 0 ? [...notes, 'Offline transcription won’t be set up for that choice yet.'] : [];
}

/** The first line a no-fit setup says, in status and in the onboarding toast. */
export const UNAVAILABLE_LEAD = 'Offline transcription is not available on this phone:';

/** v0.37: the toast after Continue / Apply when no model fits the choice, or null. Read from
 *  the stored verdict, so it is the same sentence Settings shows. */
export function unavailableToast(state: SetupState): string | null {
  const u = speechUnavailableNow(state);
  return u ? `${UNAVAILABLE_LEAD} ${u.reasons[0] ?? ''}`.trim() : null;
}

/** "574 MB" / "1.8 GB". */
export function formatBytes(bytes: number): string {
  if (bytes <= 0) return '0 MB';
  return bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : `${Math.round(bytes / 1e6)} MB`;
}

const WAIT_TEXT: Record<QueueWait, string> = {
  wifi: 'Waiting for Wi-Fi.',
  memory: 'Waiting: the phone is low on memory.',
  offline: 'Waiting for a connection.',
};

/** The suggestion card: a switch the phone's own memos point to (plan step 6), or a better model
 *  for the user's languages (v0.40). */
export interface OfferView {
  /** The offer this card is drawn from. The buttons hand exactly this to their handlers, so a
   *  tap acts on the suggestion whose label it showed, never on a newer one in the store. */
  offer: SetupOffer;
  title: string;
  lines: string[];
  acceptLabel: string;
  declineLabel: string;
}

const PREFERENCE_NAME: Record<SpeechPreference, string> = { fast: 'Fast', balanced: 'Balanced', accurate: 'Accurate' };

export function speedOfferView(offer: SpeedOffer): OfferView {
  const current = speechCandidate(offer.activeId)?.label ?? offer.activeId;
  const offered = speechCandidate(offer.candidateId)?.label ?? offer.candidateId;
  const slower = offer.factor > 1;
  // The card shows rounded seconds; when they read the same, "slower" or "faster" would
  // contradict the numbers (an offer can stand at factor 1 when another model's own memos or a
  // similar phone's estimate decide it).
  const sameShown = seconds(offer.current.waitSec) === seconds(offer.current.estimateSec);
  const download = offer.pick.downloadBytes > 0 ? ` It downloads ${formatBytes(offer.pick.downloadBytes)}.` : '';
  return {
    offer,
    title: sameShown
      ? 'Your memos suggest another model'
      : slower
        ? 'This phone is slower than expected'
        : 'This phone is faster than expected',
    lines: [
      `Your last ${offer.memos} memos took about ${seconds(offer.current.waitSec)} per minute of audio with ${current} ` +
        `(${WAIT_SOURCE_TEXT['your-memos']}). Setup expected about ${seconds(offer.current.estimateSec)} ` +
        `(${WAIT_SOURCE_TEXT[offer.current.estimateSource]}).`,
      `${offered} fits ${PREFERENCE_NAME[offer.preference]} better: about ${seconds(offer.offered.waitSec)} per minute ` +
        `(${WAIT_SOURCE_TEXT[offer.offered.source]}).${download}`,
      'Nothing changes unless you switch.',
    ],
    acceptLabel: `Switch to ${offered}`,
    declineLabel: `Keep ${current}`,
  };
}

function languageList(keys: readonly string[]): string {
  const names = keys.map(speechErrorKeyName);
  return names.length <= 1 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1] ?? ''}`;
}

/** v0.40: only what the lab measured is claimed, and no figure that would read as a promise. */
export function modelOfferView(offer: ModelOffer): OfferView {
  const active = speechCandidate(offer.activeId);
  const current = active?.label ?? offer.activeId;
  const offered = speechCandidate(offer.candidateId)?.label ?? offer.candidateId;
  const { why } = offer;
  const reason =
    why.kind === 'newer-version'
      ? `${offered} is a newer version of ${current}.`
      : `In our tests, ${offered} got fewer words wrong in ${languageList(why.better)} than ${current}` +
        `${why.worse.length > 0 ? `, and more in ${languageList(why.worse)}` : ''}.`;
  const bytes = offer.pick.downloadBytes;
  return {
    offer,
    title: `A ${why.kind === 'newer-version' ? 'newer' : 'better'} speech model is available`,
    lines: [
      `${reason} ${bytes > 0 ? `It downloads ${formatBytes(bytes)}.` : 'It is already on this phone.'}`,
      ...(active?.perLineTimings === true && !offer.pick.perLineTimings ? [NO_TIMINGS_LINE] : []),
      'Nothing changes unless you switch.',
    ],
    acceptLabel: `Switch to ${offered}`,
    declineLabel: `Keep ${current}`,
  };
}

function offerView(offer: SetupOffer): OfferView {
  return offer.kind === 'speed' ? speedOfferView(offer) : modelOfferView(offer);
}

export interface SetupStatusView {
  /** Short state, e.g. "Downloading Whisper small · 42%". */
  headline: string;
  /** Explanations: chosen capabilities, notes from the ranker, errors. */
  lines: string[];
  remainingBytes: number;
  /** 0..1 for the artifact downloading now, or null. */
  progress: number | null;
  /** A failed job the user can retry. */
  canRetry: boolean;
  /** Wi-Fi-only is what holds the queue. */
  waitingForWifi: boolean;
  /** A suggested switch, or null. */
  offer: OfferView | null;
}

/** v0.37.1: why a chosen model is not downloading while the desktop transcribes. A later switch
 *  to Phone or Both queues it on its own (`followMode`). */
export const DESKTOP_MODE_LINE =
  'Memos are transcribed by your desktop, so nothing downloads. Choose Phone or Both under “Transcribed by” in Settings and this model downloads.';

/** Said whenever the chosen model returns no per-line start times (plan, "Ranking rules"). */
export const NO_TIMINGS_LINE = 'This model doesn’t mark where each line starts, so tapping a line to play it won’t work.';

/** The label beside every expected wait (plan step 6): where the figure comes from. */
export const WAIT_SOURCE_TEXT: Record<SpeechWaitSource, string> = {
  'phone-model': 'measured on your phone model',
  'similar-phones': 'estimated from similar phones',
  'your-memos': 'measured from your memos',
  'scaled-from-memos': 'estimated from your memos',
};

function seconds(sec: number): string {
  return `${Math.max(1, Math.round(sec))} s`;
}

function pickLines(pick: SpeechPick | null): string[] {
  if (!pick) return [];
  if (pick.kind === 'unavailable') return [UNAVAILABLE_LEAD, ...pick.reasons];
  const label = speechCandidate(pick.candidateId)?.label ?? pick.candidateId;
  const source = pick.waitSource ? ` (${WAIT_SOURCE_TEXT[pick.waitSource]})` : '';
  const wait = pick.expectedWaitMs !== null ? ` About ${seconds(pick.expectedWaitMs / 1000)} for a one-minute memo${source}.` : '';
  const timings = pick.perLineTimings ? [] : [NO_TIMINGS_LINE];
  return [`Transcription: ${label}.${wait}`, ...timings, ...pick.notes];
}

function titleLine(t: TitlesDecision | null): string | null {
  if (!t) return null;
  if (t.include) return 'Titles & summaries: Qwen3 1.7B.';
  switch (t.reason) {
    case 'unmeasured':
      return 'Titles & summaries: not measured on this phone yet. You can still download them below.';
    case 'no-fit':
      return 'Titles & summaries: this phone does not have the memory for them; your desktop writes them.';
    case 'no-space':
      return 'Titles & summaries: not enough free space.';
    default:
      return null;
  }
}

export function setupStatusView(input: {
  state: SetupState;
  runtime: SetupRuntime;
  activeSpeechId: string | null;
  titlesInstalled: boolean;
}): SetupStatusView {
  const { state, runtime, activeSpeechId, titlesInstalled } = input;
  const remainingBytes = remainingQueueBytes(state, runtime.staged);
  const failed = state.jobs.find((j) => j.status === 'failed');
  const lines = [...pickLines(runtime.speechPick)];
  // v0.37: the stored verdict when this process has no fresh pick (a relaunch, Settings opened
  // later): a Hindi setup with no model in this build keeps saying so.
  const unavailable = runtime.speechPick ? (runtime.speechPick.kind === 'unavailable' ? runtime.speechPick : null) : speechUnavailableNow(state);
  if (!runtime.speechPick && unavailable) lines.push(UNAVAILABLE_LEAD, ...unavailable.reasons);
  // The ranker's pick lives in memory only; after a relaunch the stored selection still has to
  // carry the tap-to-play warning.
  const chosen = runtime.speechPick ? null : speechCandidate(state.selection?.speechId);
  if (chosen && chosen.perLineTimings !== true) lines.push(NO_TIMINGS_LINE);
  const t = titleLine(runtime.titles);
  if (t) lines.push(t);
  if (runtime.notice) lines.push(runtime.notice);
  for (const j of state.jobs) {
    if (j.error) lines.push(`${phoneArtifact(j.artifactId)?.filename ?? j.artifactId}: ${j.error}`);
  }

  const activeLabel = activeSpeechId ? (speechCandidate(activeSpeechId)?.label ?? activeSpeechId) : null;
  if (unavailable && activeLabel) lines.push(`${activeLabel} keeps transcribing the memos it can.`);
  let headline: string;
  let progress: number | null = null;
  if (runtime.phase === 'checking') {
    headline = 'Checking this phone…';
  } else if (runtime.activeArtifactId && runtime.activity) {
    const a = phoneArtifact(runtime.activeArtifactId);
    const name = a?.id === QWEN3_TITLES.id ? 'Qwen3 1.7B' : (speechCandidate(a?.id)?.label ?? a?.filename ?? '');
    if (runtime.activity === 'verifying') {
      headline = `Checking ${name}…`;
    } else {
      progress = a ? Math.min(1, (runtime.staged[a.id] ?? 0) / a.bytes) : null;
      headline = `Downloading ${name} · ${Math.round((progress ?? 0) * 100)}%`;
    }
  } else if (runtime.waiting && state.jobs.length > 0) {
    headline = WAIT_TEXT[runtime.waiting];
  } else if (failed) {
    headline = 'A download stopped.';
  } else if (state.jobs.length > 0) {
    headline = 'Queued.';
  } else if (unavailable) {
    // Short enough for the Settings row (28 characters).
    headline = 'No model for your languages';
  } else if (activeLabel && runtime.speedOffer) {
    // Short enough for the Settings row, which drops a headline over 28 characters.
    const offer = runtime.speedOffer;
    if (offer.kind === 'speed') headline = 'A better model fits';
    else headline = offer.why.kind === 'newer-version' ? 'A newer model is available' : 'A better model is available';
  } else if (activeLabel) {
    headline = `Ready · ${activeLabel}${titlesInstalled ? ' and titles' : ''}`;
  } else if (state.onboarding === 'skipped' || state.onboarding === 'pending') {
    headline = 'Not set up. Memos are saved and wait for a model.';
  } else {
    headline = 'No transcription model on this phone.';
    // v0.37.1 (device run N1, 2026-12-16): Apply in Desktop mode records the choice and queues
    // nothing, by design (`capabilityNeeds`: the desktop transcribes). The screen said only "No
    // transcription model", and three taps of Apply looked broken. Say why, and what starts it.
    if (state.selection?.mode === 'desktop' && state.selection.speechId) lines.unshift(DESKTOP_MODE_LINE);
  }

  return {
    headline,
    lines,
    remainingBytes,
    progress,
    canRetry: failed !== undefined,
    waitingForWifi: runtime.waiting === 'wifi' && state.jobs.length > 0,
    offer: runtime.speedOffer ? offerView(runtime.speedOffer) : null,
  };
}
