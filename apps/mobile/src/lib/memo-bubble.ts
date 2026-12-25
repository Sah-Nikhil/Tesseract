// v0.30.6 — what a voice memo's Stream bubble shows, decided in one pure place.
//
// Two faults lived in `CaptureBubble`'s branching, and both came from the same
// habit: the bubble rendered the phone's queue stage *instead of* the memo.
//
//  1. **The transcript was hidden until the title was drafted.** `applyTranscript`
//     writes the text and moves the stage to `mold`; the bubble then showed only
//     "Drafting title & tags…" for the 30–60 s Qwen3 takes on this phone, with no
//     transcript and no player, although both already existed.
//  2. **A memo the desktop had already titled still said "Drafting".** The transcript
//     is pushed the moment Whisper finishes, the desktop titles it in seconds, and the
//     title comes back on the next pull — while the phone's own draft of the same
//     title is still running. The desktop's title wins either way (v0.12 D5, and the
//     push guard in `commands/objects.rs`), so once it has landed the phone's drafting
//     step has nothing left to do, and the bubble must not say it is doing it.
//
// No native imports, so jest can reach it (the `moldParse.ts` split).

// Relative, not `@/`: jest resolves this file too, and every other tested module
// here imports its siblings relatively.
import { isWrongScriptMessage, type TranscriptBy } from '@tesseract/shared';

import { needsWhisper, parseStage, type PipelineStep } from '../ai/pipelineStage';

export type AiEnrichedBy = 'mobile_draft' | 'desktop' | null;

export interface MemoBubbleInput {
  /** The mobile-local `pending_pipeline` stage, e.g. `transcribe`, `mold:1`, `mold:failed`. */
  stage: string | null;
  aiEnrichedBy: AiEnrichedBy;
  whisperReady: boolean;
  qwenReady: boolean;
  hasTranscript: boolean;
  /** The phone's own draft tags (mobile-local, never updated by a pull). */
  draftTags: string[] | null;
  /** The tags the Vault holds for this Object, as last pulled. */
  syncedTags: string[];
  /** v0.31.10: who wrote the transcript (`transcript_by`). */
  transcriptBy: TranscriptBy | null;
  /** v0.37: why no installed speech model may transcribe this memo (its capture languages are
   *  not covered), or null. Shown on the waiting line, which still opens AI setup. */
  speechWaitReason?: string | null;
  /** v0.37.2 fix round (review S2): the one-tap action offered with that reason ("Add Hindi in
   *  AI setup"), or null. Only shown together with a reason. */
  speechWaitAction?: string | null;
  /** v0.37: the stored `pipeline_error`, so a saved-but-incomplete transcript
   *  (`INCOMPLETE_TRANSCRIPT_REASON`) can be told from a failure. */
  pipelineError?: string | null;
  /** v0.37.2: the desktop's reason for a transcription it gave up on (`desktopTranscribeError`,
   *  pulled), or null. */
  desktopTranscribeError?: string | null;
}

export type MemoStatus =
  | { kind: 'working'; step: PipelineStep }
  | { kind: 'failed'; step: PipelineStep }
  /** v0.37: the transcript is saved but the engine stopped early; a tap transcribes again. */
  | { kind: 'incomplete'; step: PipelineStep }
  /** v0.37.1: the transcript stayed in a script none of the memo's languages use, so nothing was
   *  stored. A plain line ("Couldn't transcribe this memo in Hindi.") and "Transcribe again". */
  | { kind: 'wrongScript'; step: PipelineStep }
  | { kind: 'needsModel'; step: PipelineStep; reason?: string; action?: string };

export interface MemoBubbleView {
  /** The one line under the memo saying what the phone is still doing, or null. */
  status: MemoStatus | null;
  /** `transcript` shows the text; `noTranscript` says there is none; `hidden` draws
   *  nothing because the status line ("Transcribing…") already answers it;
   *  `waitingForDesktop` (v0.31.11) says the desktop is the one that will write it;
   *  `desktopFailed` (v0.37.2) says the desktop tried and gave up (`desktopFailureText`). */
  body: 'transcript' | 'noTranscript' | 'hidden' | 'waitingForDesktop' | 'desktopFailed';
  tags: string[];
  /** Whether `tags` are the phone's ungrounded draft (drawn with the draft dot). */
  draftTags: boolean;
  /** v0.31.10: whether the shown transcript is the phone's draft ("Draft" label). */
  draftTranscript: boolean;
  /** v0.37: whether the shown transcript is marked incomplete ("Incomplete" label). */
  incompleteTranscript: boolean;
  /** v0.37 (ADR-0058, 2026-12-08): whether to offer "Transcribe again" / "Keep this text":
   *  the text is Incomplete and the step is not running (first stop or a failed re-run). */
  incompleteActions: boolean;
}

/**
 * v0.37 (plan step 4, the user's decision of 2026-12-08): the reason a Phone-mode memo's
 * cut-short transcript is saved with (`APPLY_INCOMPLETE_TRANSCRIPT_SQL`). It says what stopped
 * the run; the mark itself is `transcript_by = 'mobile_partial'`, which a later failed re-run
 * leaves in place while it replaces this reason with its own (review finding 3).
 */
export const INCOMPLETE_TRANSCRIPT_REASON =
  'The transcription stopped early, so the saved text may be incomplete. The recording is kept.';

/** Whether the saved transcript is marked incomplete (`'mobile_partial'`), whatever the step's
 *  latest error says. */
export function isIncompleteTranscript(transcriptBy: TranscriptBy | null | undefined, hasTranscript: boolean): boolean {
  return hasTranscript && transcriptBy === 'mobile_partial';
}

/** Whether the step's failure is only the first stop that saved the incomplete text (not a red
 *  failure): a failed transcribe step whose reason is still `INCOMPLETE_TRANSCRIPT_REASON`. */
export function isIncompleteTranscriptMark(stage: string | null, pipelineError: string | null | undefined): boolean {
  if (stage === null || pipelineError !== INCOMPLETE_TRANSCRIPT_REASON) return false;
  const { step, failed } = parseStage(stage);
  return failed && step === 'transcribe';
}

/** v0.37.1: whether the step failed because the transcript stayed in the wrong script
 *  (`WrongScriptError`): a plain line, not a red failure. */
export function isWrongScriptMark(stage: string | null, pipelineError: string | null | undefined): boolean {
  if (stage === null || !isWrongScriptMessage(pipelineError)) return false;
  const { step, failed } = parseStage(stage);
  return failed && step === 'transcribe';
}

/**
 * v0.31.10 (ADR-0049): whether a memo's transcript gets the "Draft" label: it is this
 * phone's short-window transcript, which the desktop will replace with its own. The
 * label goes when the desktop's arrives. Nothing to label without a transcript.
 */
export function isDraftTranscript(transcriptBy: TranscriptBy | null | undefined, hasTranscript: boolean): boolean {
  return hasTranscript && transcriptBy === 'mobile_draft';
}

/** v0.31.11 (ADR-0050): what a memo left for the desktop says where its transcript
 *  will be, in the Stream bubble and on the memo screen. */
export const WAITING_FOR_DESKTOP_LABEL = 'Waiting for the desktop to transcribe';

/**
 * v0.31.11 (ADR-0050): a memo captured in `desktop` mode that the desktop has not
 * transcribed yet. ADR-0043's rule about labels: say who the transcript is waiting on,
 * not "No transcript" (one is coming) and not a retry (there is nothing on this phone
 * to retry). Once a transcript exists the mark no longer matters.
 */
export function isWaitingForDesktop(transcriptBy: TranscriptBy | null | undefined, hasTranscript: boolean): boolean {
  return !hasTranscript && transcriptBy === 'desktop_pending';
}

/** v0.37.2: what a memo says when the desktop gave up on transcribing it (any reason but a
 *  wrong script, which says so in its own words). */
export const DESKTOP_FAILED_LABEL = "The desktop couldn't transcribe this memo.";

/** v0.37.2: the way out of a wrong-script failure. The phone has no way to ask the desktop to
 *  run a memo again, so it points there: the desktop's Memo View shows the message with its own
 *  "Transcribe again" (`MemoView.tsx`, `wrongScript`). */
export const DESKTOP_RETRY_HINT = 'Transcribe it again on the desktop.';

/** v0.37.2 review round 2 (S6): the way out of any other failure. The desktop's Memo View has no
 *  per-memo button for it; the failed job is retried from Insights → Background work's "Retry
 *  failed jobs" (`JobQueueView.tsx`), and the launch retry runs it again too. */
export const DESKTOP_RETRY_FAILED_HINT = 'Retry it on the desktop: Insights → Background work → Retry failed jobs.';

/** The hint under `desktopFailureText(reason)`. */
export function desktopRetryHint(reason: string): string {
  return isWrongScriptMessage(reason) ? DESKTOP_RETRY_HINT : DESKTOP_RETRY_FAILED_HINT;
}

/** Longest desktop reason shown as it is; longer ones are server output, not a sentence. */
const READABLE_REASON_MAX = 100;

/**
 * v0.37.2: the desktop's reason as a short sentence ("No speech found in the recording."), or
 * null when it is not one a person can read: empty, several lines, long, or carrying markup,
 * JSON or a path (a model server's raw output). The job's reasons are lower-case fragments.
 */
export function readableDesktopReason(reason: string | null | undefined): string | null {
  const text = (reason ?? '').trim().replace(/\.+$/, '');
  if (text === '' || text.length > READABLE_REASON_MAX || /[\n\r{}<>[\]\\/`|]/.test(text) || /https?:/i.test(text)) {
    return null;
  }
  return `${text.charAt(0).toUpperCase()}${text.slice(1)}.`;
}

/**
 * v0.37.2: the line a memo the desktop gave up on shows in place of its transcript. A
 * wrong-script failure is the desktop's exact message ("Couldn't transcribe this memo in
 * Hindi."), the same words the desktop and a Phone-mode memo show; any other failure is
 * `DESKTOP_FAILED_LABEL`, followed by the reason when it reads as a sentence.
 */
export function desktopFailureText(reason: string): string {
  if (isWrongScriptMessage(reason)) return reason.trim();
  const readable = readableDesktopReason(reason);
  return readable ? `${DESKTOP_FAILED_LABEL} ${readable}` : DESKTOP_FAILED_LABEL;
}

/**
 * v0.37.2 review round 2 (S8): the desktop's reason, when a surface should show it — one rule for
 * the Stream bubble and the memo screen. Only for a memo the phone left to the desktop
 * (`desktop_pending`, the requested scope; the desktop serves it for no other memo either), only
 * while there is no transcript, and never while this phone has a speech step of its own on the memo
 * (queued, running or failed): that line is the truer one, as in the bubble's waiting rule.
 */
export function desktopFailureFor(memo: {
  transcriptBy: TranscriptBy | null | undefined;
  hasTranscript: boolean;
  /** The mobile-local `pending_pipeline`. */
  stage: string | null | undefined;
  desktopTranscribeError: string | null | undefined;
}): string | null {
  if (memo.transcriptBy !== 'desktop_pending' || memo.hasTranscript || !memo.desktopTranscribeError) return null;
  if (memo.stage != null && needsWhisper(parseStage(memo.stage).step)) return null;
  return memo.desktopTranscribeError;
}

/** The line a memo shows in place of a transcript it does not have. v0.37.2: a failure the
 *  desktop reported (already passed through `desktopFailureFor`) wins over waiting for it. */
export function missingTranscriptLabel(
  transcriptBy: TranscriptBy | null | undefined,
  fallback: string,
  desktopFailure?: string | null,
): string {
  if (desktopFailure) return `${desktopFailureText(desktopFailure)} ${desktopRetryHint(desktopFailure)}`;
  return isWaitingForDesktop(transcriptBy, false) ? WAITING_FOR_DESKTOP_LABEL : fallback;
}

/** About four lines of a Stream bubble. */
export const PREVIEW_CHARS = 180;
export const PREVIEW_LINES = 4;
/** A text this much longer than the preview is shown whole: "Read more" would take the same room as
 *  the words it hides. */
const PREVIEW_SLACK_CHARS = 60;

/**
 * v0.40 (the user's request of 2026-12-23): what the Stream shows of a transcript, or of a note with no
 * title. A long one is cut at a word, or after four short lines, and ends in "…"; the rest is on its
 * own screen. The text itself is cut, not only its lines, so a list of long memos never lays out
 * words it does not show.
 */
export function streamPreview(full: string): { text: string; cut: boolean } {
  const lines = full.split('\n').filter((l) => l.trim() !== '');
  const text = lines.slice(0, PREVIEW_LINES).join('\n');
  const moreLines = lines.length > PREVIEW_LINES;
  if (!moreLines && text.length <= PREVIEW_CHARS + PREVIEW_SLACK_CHARS) return { text: full, cut: false };
  let words = text;
  if (text.length > PREVIEW_CHARS) {
    const head = text.slice(0, PREVIEW_CHARS + 1);
    const space = head.search(/\s\S*$/);
    // No space near the end (Japanese, a long address): cut there, but never inside a letter.
    words = space > (PREVIEW_CHARS * 2) / 3 ? head.slice(0, space) : [...head].slice(0, -1).join('');
  }
  return { text: `${words.replace(/[\s.,;:!?…।]+$/, '')}…`, cut: true };
}

/** True when the desktop has written this memo's title, which is the only thing the
 *  phone's drafting step (`mold`) produces that survives a sync (v0.23 plan). */
export function draftSupersededByDesktop(stage: string | null, aiEnrichedBy: AiEnrichedBy): boolean {
  return stage !== null && parseStage(stage).step === 'mold' && aiEnrichedBy === 'desktop';
}

export function memoBubbleView(input: MemoBubbleInput): MemoBubbleView {
  const { stage, aiEnrichedBy } = input;

  let status: MemoStatus | null = null;
  if (stage !== null && !draftSupersededByDesktop(stage, aiEnrichedBy)) {
    const { step, failed } = parseStage(stage);
    const modelReady = needsWhisper(step) ? input.whisperReady : input.qwenReady;
    status = failed
      ? isIncompleteTranscript(input.transcriptBy, input.hasTranscript) &&
        isIncompleteTranscriptMark(stage, input.pipelineError)
        ? { kind: 'incomplete', step }
        : isWrongScriptMark(stage, input.pipelineError)
          ? { kind: 'wrongScript', step }
          : { kind: 'failed', step }
      : !modelReady
        ? needsWhisper(step) && input.speechWaitReason
          ? input.speechWaitAction
            ? { kind: 'needsModel', step, reason: input.speechWaitReason, action: input.speechWaitAction }
            : { kind: 'needsModel', step, reason: input.speechWaitReason }
          : { kind: 'needsModel', step }
        : { kind: 'working', step };
  }

  // v0.31.11: a memo left for the desktop has no stage, so no status line, no retry
  // and no Whisper download to offer. Behind the phone's own transcribing line on
  // purpose: if this phone is somehow working on it, that is the truer thing to say.
  // v0.37.2: a failure the desktop reported replaces the waiting line (and "No transcript"):
  // the desktop tried and gave up, so nothing is coming until someone transcribes it again.
  const body: MemoBubbleView['body'] = input.hasTranscript
    ? 'transcript'
    : status !== null && needsWhisper(status.step)
      ? 'hidden'
      : desktopFailureFor({
            transcriptBy: input.transcriptBy,
            hasTranscript: input.hasTranscript,
            stage,
            desktopTranscribeError: input.desktopTranscribeError,
          })
        ? 'desktopFailed'
        : isWaitingForDesktop(input.transcriptBy, input.hasTranscript)
          ? 'waitingForDesktop'
          : 'noTranscript';

  // Tags follow whoever wrote the title. A desktop-enriched memo shows the Vault's
  // tags, because the desktop replaces the phone's draft tags (v0.12 D5) and the
  // draft column is phone-only, so it never learns that. A memo nothing has enriched
  // shows none, as it always did.
  const tags =
    aiEnrichedBy === 'desktop' ? input.syncedTags : aiEnrichedBy === 'mobile_draft' ? (input.draftTags ?? []) : [];

  return {
    status,
    body,
    tags,
    draftTags: aiEnrichedBy === 'mobile_draft',
    draftTranscript: body === 'transcript' && isDraftTranscript(input.transcriptBy, input.hasTranscript),
    // The label follows the saved text, not the step: a re-run that failed for another reason
    // shows its failure line under the still-incomplete text.
    incompleteTranscript: body === 'transcript' && isIncompleteTranscript(input.transcriptBy, input.hasTranscript),
    incompleteActions:
      body === 'transcript' &&
      isIncompleteTranscript(input.transcriptBy, input.hasTranscript) &&
      (status?.kind === 'incomplete' || status?.kind === 'failed' || status?.kind === 'wrongScript'),
  };
}
