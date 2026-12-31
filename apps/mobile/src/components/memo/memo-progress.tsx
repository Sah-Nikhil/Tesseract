// v0.45.1: what this phone still owes a memo, and what can be done about it, on the memo's own page. It was
// under each memo in the Stream, the only place with "Transcribe again" and "Keep this text", until the Stream
// went. What to say is `lib/memo-bubble.ts`'s.

import { useQueryClient } from '@tanstack/react-query';
import { useRouter } from 'expo-router';
import { useState } from 'react';
import { partialAcceptHint } from '@tesseract/shared';

import { View } from '@/tw';
import { runPipelineQueue } from '@/ai/pipeline';
import { missingModelLabel, needsWhisper, stageLabel } from '@/ai/pipelineStage';
import { ADD_LANGUAGES_PARAM, coverageIncludes, uncoveredMemoPrompt } from '@/ai/setup/memoCoverage';
import { Button } from '@/components/ui/button';
import { Text } from '@/components/ui/text';
import { getDb } from '@/db';
import { keepPartialTranscript, retryPipelineStage, type getMemo } from '@/db/queries';
import { useCaptureRefresh } from '@/hooks/use-capture';
import { useModelReadiness, useSetupLanguages } from '@/hooks/useModels';
import { memoBubbleView, type MemoBubbleView } from '@/lib/memo-bubble';
import { usePartialAcceptAfter } from '@/lib/partial-accept-store';
import { showToast } from '@/lib/toast';

type Memo = NonNullable<Awaited<ReturnType<typeof getMemo>>>;

/** How the memo stands, and why it can't go on by itself when no installed model covers its languages. */
export function useMemoView(memo: Memo | null | undefined, hasTranscript: boolean) {
  const readiness = useModelReadiness();
  const setupLanguages = useSetupLanguages();
  if (!memo) return null;
  // The rule the queue itself uses, so this never offers setup for a model the queue would take.
  const covered = coverageIncludes(readiness.speechCoverage, memo.speechLanguages);
  const wait = !covered && readiness.speechId !== null ? uncoveredMemoPrompt(memo.speechLanguages, setupLanguages) : null;
  const view = memoBubbleView({
    stage: memo.pendingPipeline,
    aiEnrichedBy: memo.aiEnrichedBy,
    whisperReady: covered,
    qwenReady: readiness.titles,
    hasTranscript,
    draftTags: memo.draftTags,
    syncedTags: memo.syncedTags,
    transcriptBy: memo.transcriptBy ?? null,
    speechWaitReason: wait?.reason ?? null,
    speechWaitAction: wait?.actionLabel ?? null,
    pipelineError: memo.pipelineError,
    desktopTranscribeError: memo.desktopTranscribeError ?? null,
  });
  return { view, addLanguages: wait?.addLanguages ?? [] };
}

export function MemoProgress({ memo, view, addLanguages }: { memo: Memo; view: MemoBubbleView; addLanguages: readonly string[] }) {
  const router = useRouter();
  const qc = useQueryClient();
  const { refresh, syncThenRefresh } = useCaptureRefresh();
  const { value: acceptAfter } = usePartialAcceptAfter();
  const [busy, setBusy] = useState(false);
  const { status } = view;
  if (!status && !view.incompleteActions) return null;

  const act = (work: () => Promise<unknown>) => {
    if (busy) return;
    setBusy(true);
    const show = () => {
      void qc.invalidateQueries({ queryKey: ['note', memo.id] });
      refresh();
    };
    void work()
      .then(() => {
        show();
        // Minutes, for a long memo. The page reads the memo again meanwhile; the button is free at once.
        void runPipelineQueue()
          .catch(() => {})
          .then(() => {
            show();
            syncThenRefresh();
          });
      })
      .catch((e: unknown) => showToast(`That didn't work: ${String(e)}`))
      .finally(() => setBusy(false));
  };
  const again = () => act(async () => retryPipelineStage(await getDb(), memo.id));
  const keep = () => act(async () => keepPartialTranscript(await getDb(), memo.id));
  const setUp = () =>
    addLanguages.length > 0
      ? router.push({ pathname: '/ai-setup', params: { [ADD_LANGUAGES_PARAM]: addLanguages.join(',') } })
      : router.push('/ai-setup');

  const box = (text: string, buttons: React.ReactNode, title?: string, hint?: string | null) => (
    <View className="mb-5 bg-accent-subtle px-4 py-3" style={{ borderRadius: 20 }}>
      {title ? <Text variant="bodyStrong" className="text-danger-text">{title}</Text> : null}
      <Text variant="detail" selectable>{text}</Text>
      {buttons ? <View className="mt-2.5 flex-row flex-wrap gap-2">{buttons}</View> : null}
      {hint ? <Text variant="caption" className="mt-2">{hint}</Text> : null}
    </View>
  );
  const againButton = <Button label="Transcribe again" size="sm" onPress={again} disabled={busy} />;

  if (view.incompleteActions) {
    return box(
      memo.pipelineError ?? 'The transcription stopped early.',
      <>
        {againButton}
        <Button label="Keep this text" size="sm" variant="ghost" onPress={keep} disabled={busy} />
      </>,
      undefined,
      partialAcceptHint(acceptAfter),
    );
  }
  switch (status?.kind) {
    // Not a red failure: what happened in plain words, and the retry the user can choose.
    case 'wrongScript':
    case 'incomplete':
      return box(memo.pipelineError ?? 'Couldn’t transcribe this memo.', againButton);
    case 'failed':
      return box(
        memo.pipelineError ?? 'Reason not recorded.',
        <Button label="Try again" size="sm" onPress={again} disabled={busy} />,
        `${stageLabel(status.step)} failed`,
      );
    case 'needsModel':
      return box(
        status.reason ?? missingModelLabel(status.step),
        <Button label={status.action ?? 'Open AI setup'} size="sm" onPress={setUp} />,
      );
    case 'working':
      return (
        <Text variant="detail" className="mb-4" accessibilityLiveRegion="polite">
          {needsWhisper(status.step) ? 'Transcribing…' : 'Writing a title and tags…'}
        </Text>
      );
    default:
      return null;
  }
}
