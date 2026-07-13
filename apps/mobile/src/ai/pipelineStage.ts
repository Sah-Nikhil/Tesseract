// v0.12 D3/D8: `pending_pipeline` is a small string state machine — NULL (idle/
// done), 'transcribe' | 'mold' (the current step), with an optional ':<n>' attempt
// suffix after a failure, or the terminal ':failed' once D8's auto-retry cap (3) is
// exhausted and the bubble must show a manual retry button instead of retrying
// silently. Kept as pure string logic (no DB/native imports) so it's unit-testable
// like the rest of this repo's pure-logic seams (uuid.ts, timeline-buckets.ts, ...).

export const MAX_AUTO_RETRIES = 3;

export type PipelineStep = 'transcribe' | 'mold';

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
