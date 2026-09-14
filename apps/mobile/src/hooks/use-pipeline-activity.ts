import { useSyncExternalStore } from 'react';

import { currentPipelineMemo, isPipelineRunning, subscribePipelineActivity } from '@/ai/pipeline';

/**
 * Whether the transcription queue is draining right now, and which memo it is on
 * (v0.26, ADR-0041).
 *
 * A subscription rather than a poll, for the reason `use-sync-activity.ts` gives for
 * the sync dot: a short memo's stage is frequently over well inside the queue
 * screen's refetch interval, so a poll would report "working" for approximately none
 * of the stages it happened to land on — which is worse than not showing the state.
 *
 * Two hooks rather than one returning `{ running, memoId }`: a fresh object every
 * call is a new snapshot every render, and `useSyncExternalStore` would loop on it.
 */
export function usePipelineRunning(): boolean {
  return useSyncExternalStore(subscribePipelineActivity, isPipelineRunning, isPipelineRunning);
}

/** The Object id being worked right now, or null. */
export function usePipelineCurrentMemo(): string | null {
  return useSyncExternalStore(subscribePipelineActivity, currentPipelineMemo, currentPipelineMemo);
}
