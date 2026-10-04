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
import type { TranscriptBy } from '@tesseract/shared';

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
}

export type MemoStatus =
  | { kind: 'working'; step: PipelineStep }
  | { kind: 'failed'; step: PipelineStep }
  | { kind: 'needsModel'; step: PipelineStep };

export interface MemoBubbleView {
  /** The one line under the memo saying what the phone is still doing, or null. */
  status: MemoStatus | null;
  /** `transcript` shows the text; `noTranscript` says there is none; `hidden` draws
   *  nothing because the status line ("Transcribing…") already answers it;
   *  `waitingForDesktop` (v0.31.11) says the desktop is the one that will write it. */
  body: 'transcript' | 'noTranscript' | 'hidden' | 'waitingForDesktop';
  tags: string[];
  /** Whether `tags` are the phone's ungrounded draft (drawn with the draft dot). */
  draftTags: boolean;
  /** v0.31.10: whether the shown transcript is the phone's draft ("Draft" label). */
  draftTranscript: boolean;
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

/** The line a memo shows in place of a transcript it does not have. */
export function missingTranscriptLabel(transcriptBy: TranscriptBy | null | undefined, fallback: string): string {
  return isWaitingForDesktop(transcriptBy, false) ? WAITING_FOR_DESKTOP_LABEL : fallback;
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
      ? { kind: 'failed', step }
      : !modelReady
        ? { kind: 'needsModel', step }
        : { kind: 'working', step };
  }

  // v0.31.11: a memo left for the desktop has no stage, so no status line, no retry
  // and no Whisper download to offer. Behind the phone's own transcribing line on
  // purpose: if this phone is somehow working on it, that is the truer thing to say.
  const body: MemoBubbleView['body'] = input.hasTranscript
    ? 'transcript'
    : status !== null && needsWhisper(status.step)
      ? 'hidden'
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
  };
}
