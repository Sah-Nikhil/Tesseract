import { keepPreviousData, useQuery } from '@tanstack/react-query';

import { speechChangeGate, type SpeechChangeGate } from '@/ai/setup/changeGate';
import { currentSpeechQueueCount } from '@/ai/setup/setup';
import { usePipelineCurrentMemo } from './use-pipeline-activity';

export const SPEECH_CHANGE_GATE_KEY = ['speech-change-gate'] as const;

/**
 * v0.37 (ADR-0058, 2026-12-10): whether the speech model configuration may change now, and the
 * live line while it may not ("N memos still transcribing — …"). Polled every 2 s like the
 * queue screen, and read again the moment the queue starts or finishes a memo (the current
 * memo id is in the key), so the count steps down as each memo is done.
 */
export function useSpeechChangeGate(hasSelection: boolean): SpeechChangeGate & { count: number } {
  const memo = usePipelineCurrentMemo();
  const { data } = useQuery({
    queryKey: [...SPEECH_CHANGE_GATE_KEY, memo],
    // Unreadable counts as empty, as `runApply` does (`setup.ts`).
    queryFn: () => currentSpeechQueueCount().catch(() => 0),
    refetchInterval: 2000,
    // The key changes with the memo; keep the last count meanwhile so nothing flickers open.
    placeholderData: keepPreviousData,
  });
  // Before the first read the controls stay disabled (no line yet): opening them for the
  // moment the count takes would let a change through that the gate then refuses.
  if (data === undefined) return { locked: hasSelection, message: null, count: 0 };
  return { ...speechChangeGate(data, hasSelection), count: data };
}
