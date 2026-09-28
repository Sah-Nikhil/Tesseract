// v0.12 D3/D8: `pending_pipeline` is a small string state machine — NULL (idle/
// done), 'transcribe' | 'mold' (the current step), with an optional ':<n>' attempt
// suffix after a failure, or the terminal ':failed' once D8's auto-retry cap (3) is
// exhausted and the bubble must show a manual retry button instead of retrying
// silently. Kept as pure string logic (no DB/native imports) so it's unit-testable
// like the rest of this repo's pure-logic seams (uuid.ts, timeline-buckets.ts, ...).

export const MAX_AUTO_RETRIES = 3;

/** v0.31: `decode` comes first for a voice memo shared from another app. Recorded
 *  memos arrive with a 16 kHz WAV already; a shared one arrives as whatever the
 *  sending app used (`.opus`, `.m4a`, `.mp3`), and `decode` turns it into that WAV.
 *  To the user it is part of transcription, so every label treats it as one. */
export type PipelineStep = 'decode' | 'transcribe' | 'mold';

/** Whether this step ends in Whisper. Every "transcribe or mold?" question in the
 *  app asks this, so `decode` never needs a branch of its own there. */
export function needsWhisper(step: PipelineStep): boolean {
  return step !== 'mold';
}

export interface ParsedStage {
  step: PipelineStep;
  attempts: number;
  failed: boolean;
}

export function parseStage(raw: string): ParsedStage {
  const parts = raw.split(':');
  const step = parts[0] as PipelineStep;
  const suffix = parts[1];
  if (suffix === 'failed') {
    return { step, attempts: MAX_AUTO_RETRIES, failed: true };
  }
  return { step, attempts: suffix ? Number(suffix) : 0, failed: false };
}

/** Next stage string after a failed attempt at the current step — bumps the
 * attempt counter, or flips to the terminal ':failed' marker once the auto-retry
 * cap is hit (D8). */
export function nextStageOnFailure(raw: string): string {
  const parsed = parseStage(raw);
  const attempts = parsed.attempts + 1;
  return attempts >= MAX_AUTO_RETRIES ? `${parsed.step}:failed` : `${parsed.step}:${attempts}`;
}

// --- v0.26 (ADR-0041) ---

/** Backoff after a failed attempt, keyed on the attempt count the failure produced
 * (i.e. what `nextStageOnFailure` just wrote: 1, then 2).
 *
 * This exists because `pipeline.ts`'s `for(;;)` had no delay at all: a stage that
 * fails fast — a native OOM inside `initWhisper`, a truncated WAV — walked
 * `transcribe` → `transcribe:1` → `transcribe:2` → `transcribe:failed` in about a
 * second, spending the entire auto-retry budget before the user could look at the
 * screen. Three attempts inside one second are not three attempts; they are one
 * attempt repeated, because nothing about the phone changed between them.
 *
 * 30 s then 2 min, and no further: attempt 3 is terminal, so there is nothing to
 * wait for. Arithmetic, which is why it lives in this file — the no-native-imports
 * pure seam the suite can actually reach. */
export function nextRetryDelayMs(attempts: number): number {
  if (attempts <= 0) return 0;
  if (attempts >= MAX_AUTO_RETRIES) return 0;
  return attempts === 1 ? 30_000 : 120_000;
}

/** How a step is named to the user. One spelling, shared by the Stream bubble and
 * the queue screen — they disagreed by construction while each had its own inline
 * ternary. */
export function stageLabel(step: PipelineStep): string {
  return needsWhisper(step) ? 'Transcription' : 'Drafting';
}

/** v0.30.3: what the Stream bubble says when the model this step needs is not
 * downloaded. It said "Tap to set up transcription" for both steps, so a memo that was
 * already transcribed and waiting only on the drafting model (Qwen3) claimed its
 * transcription was missing. */
export function missingModelLabel(step: PipelineStep): string {
  return needsWhisper(step)
    ? 'Tap to set up transcription'
    : 'Transcribed · Drafting model missing, tap to download';
}

/** The reason a `transcribe` row whose WAV is gone fails **terminally**, first
 * attempt, with no backoff.
 *
 * whisper.rn takes 16 kHz PCM and there is no m4a decoder on the phone, so the
 * surviving compressed copy is useless as input and the file cannot be retried into
 * existence. Burning three attempts and two backoffs on it is theatre — and worse
 * than theatre, because it puts a row in the queue that looks like it is still
 * being worked on. */
export const MISSING_WAV_REASON = 'The recording is no longer on this device.';

/** What the foreground notification says while a memo is being worked.
 *
 * `remaining` counts everything still queued **including** the memo named, so
 * "1 left" is the last one rather than an off-by-one promise of more work. A count
 * is the honest thing to show: the memo has no title yet — that is what the mold
 * step is for — so naming it individually would mean showing a UUID, which is
 * precisely the "gibberish" this phase is fixing elsewhere. */
export function queueNotificationText(step: PipelineStep, remaining: number): string {
  const what = needsWhisper(step) ? 'Transcribing a voice memo' : 'Drafting a title and tags';
  if (remaining <= 1) return what;
  return `${what} · ${remaining - 1} more queued`;
}

/** A thrown value turned into something worth storing in `pipeline_error`.
 *
 * The old code was a bare `catch {}` — the error was discarded, nothing was logged,
 * and the only trace left anywhere was a red bubble with no reason on it. Anything
 * is better than that, but not anything will do: `String(e)` on a plain object
 * yields "[object Object]", which is a reason-shaped string carrying no reason. */
export function describeFailure(e: unknown): string {
  if (e instanceof Error && e.message) return e.message;
  if (typeof e === 'string' && e.length > 0) return e;
  return 'Unknown failure.';
}

/** v0.31: the reason a `decode` row fails terminally, on the first attempt. The shared
 * file is the only copy of that audio on the phone; if it is gone there is nothing a
 * retry could decode. Same reasoning as `MISSING_WAV_REASON`. */
export const MISSING_SHARED_AUDIO_REASON = 'The shared audio file is no longer on this device.';
