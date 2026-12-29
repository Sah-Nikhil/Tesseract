import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { useLocalSearchParams, useRouter } from 'expo-router';
import type { TranscribeCppCpuVariant, TranscribeCppLanguageHint } from '@tesseract/shared';

import { View, ScrollView } from '@/tw';
import { Bloom } from '@/components/ui/bloom';
import { Button } from '@/components/ui/button';
import { Group, GroupRow } from '@/components/ui/group';
import { EmptyState } from '@/components/ui/primitives';
import { ScreenHeader } from '@/components/ui/screen-header';
import { Text } from '@/components/ui/text';
import { formatMs, formatTimingLine, isTimedStep, memoTotalMs } from '@/ai/pipelineTimings';
import { clearTimings, getTimings, hydrateTimings, subscribeTimings } from '@/ai/timingLog';
import { formatScriptCheckLine, formatScriptCounts } from '@/ai/scriptChecks';
import { getScriptChecks, hydrateScriptChecks, subscribeScriptChecks } from '@/ai/scriptCheckLog';
import { isLabBenchmarkRunning, isLabBuild, runLabBenchmark } from '@/ai/setup/labBenchmark';
import { labHintParam, labVariantParam } from '@/ai/setup/labCatalog';
import { runLabChatBenchmark, stopLabChatBenchmark } from '@/ai/setup/labChatBenchmark';
import { labChatParams, type LabChatOptions } from '@/ai/setup/labChatCatalog';

/**
 * v0.30.4 — Settings → About → Diagnostics.
 *
 * v0.21.2's pipeline timings: what the last transcribe/mold runs actually cost, on
 * this phone. They live in the app rather than logcat because the app is
 * daily-driven as a release APK on a device that is not tethered to anything; a
 * `console.log` you can only read over USB measures the debug build, which is not
 * the build that feels slow.
 *
 * They used to be a section of Settings itself, between the queue and About. The
 * settings declutter moved them here: tokens per second and "<think> LEAKED" are a
 * developer's readout, and nobody configuring the app needs to scroll past them.
 */
export default function DiagnosticsScreen() {
  const router = useRouter();
  // Lab builds only: `tesseract://diagnostics?run=1` starts the benchmark without a tap, so
  // `tmp/ai-setup-benchmark/run-lab.ps1` can drive a run over adb.
  // `&only=<lab id>` runs just that catalog entry (run-lab.ps1 passes the one it pushed).
  // `&variant=armv8|dotprod` forces transcribe.cpp's CPU build (run-lab.ps1 -Variant);
  // `&hint=native|none` sets its language-hint mode (run-lab.ps1 -Hint).
  // `?run=chat` starts the chat-model benchmark instead, with `&only=<model id>`,
  // `&prompt=short|full` and `&repeat=<n>` (`docs/ops/chat-model-lab.md`).
  const { run, only, variant, hint, prompt, repeat } = useLocalSearchParams<{
    run?: string;
    only?: string;
    variant?: string;
    hint?: string;
    prompt?: string;
    repeat?: string;
  }>();
  const timings = useSyncExternalStore(subscribeTimings, getTimings);
  const scriptChecks = useSyncExternalStore(subscribeScriptChecks, getScriptChecks);

  useEffect(() => {
    void hydrateTimings();
    void hydrateScriptChecks();
  }, []);

  // Newest first, so the first timed record's memo is the most recent run. v0.31.10:
  // timed, because a "desktop transcript" line can land for an older memo later.
  const latestMemoId = timings.find(isTimedStep)?.memoId;
  const latestTotal = latestMemoId ? memoTotalMs(timings, latestMemoId) : 0;

  return (
    <View className="flex-1 bg-background">
      <Bloom />
      <ScreenHeader title="Diagnostics" onBack={() => router.back()} />

      <ScrollView
        className="flex-1"
        contentContainerClassName="px-4 pb-16 pt-1"
        showsVerticalScrollIndicator={false}
      >
        {timings.length === 0 ? (
          <EmptyState
            icon="speedometer-outline"
            message="No timings yet"
            hint="Transcribe a voice memo to see how long each step took."
            className="pt-[72px]"
          />
        ) : (
          <Group
            label="Pipeline timings"
            footnote="Load: reading the model into memory. Compute: running it."
            className="mb-6"
          >
            <GroupRow>
              {/* The headline number, at display weight. This readout exists to
                  answer one question — how long did the last memo take — and an
                  earlier layout buried that answer above forty log lines. */}
              <Text variant="overline">Last memo, both steps</Text>
              <Text variant="title" className="mb-3 mt-0.5">
                {formatMs(latestTotal)}
              </Text>

              {timings.map((t) => (
                <View
                  key={`${t.memoId}-${t.step}-${t.finishedAt}`}
                  className="border-t border-hairline-bottom py-1.5"
                >
                  <Text variant="mono">{formatTimingLine(t)}</Text>
                </View>
              ))}

              <Button
                label="Clear timings"
                size="sm"
                variant="ghost"
                onPress={clearTimings}
                className="mt-3"
              />
            </GroupRow>
          </Group>
        )}
        {/* v0.37.2 (the user's decision of 2026-12-21): memos first decoded in a script none of
            their languages use (Hindi heard as Urdu). The numbers decide whether the script
            converter is worth building, so they are never cleared with the timings. */}
        {scriptChecks.since !== null ? (
          <Group
            label="Wrong-script transcripts"
            footnote="Memos first written in a script none of their languages use, and how each ended."
            className="mb-6"
          >
            <GroupRow>
              <Text variant="overline">Since {new Date(scriptChecks.since).toLocaleDateString()}</Text>
              <Text className="mb-2 mt-0.5">{formatScriptCounts(scriptChecks.counts)}</Text>
              {scriptChecks.recent.map((e) => (
                <View key={`${e.memoId}-${e.at}`} className="border-t border-hairline-bottom py-1.5">
                  <Text variant="mono">{formatScriptCheckLine(e)}</Text>
                </View>
              ))}
            </GroupRow>
          </Group>
        ) : null}
        {isLabBuild() ? <LabBenchmarkGroup
            autoStart={run === '1'}
            only={only}
            variant={labVariantParam(variant).variant}
            variantError={labVariantParam(variant).error}
            hint={labHintParam(hint)}
          /> : null}
        {isLabBuild() ? <LabChatGroup autoStart={run === 'chat'} only={only} prompt={prompt} repeat={repeat} /> : null}
      </ScrollView>
    </View>
  );
}

/**
 * One-tap AI setup's lab harness (`ai/setup/labBenchmark.ts`). Lab builds only: built with
 * `EXPO_PUBLIC_TESSERACT_LAB=1` and installed as the `.test` app. `autoStart` (the
 * `?run=1` deep link) starts one run when the screen opens; a second link while a run is going
 * is ignored.
 */
function LabBenchmarkGroup({
  autoStart,
  only,
  variant,
  variantError,
  hint,
}: {
  autoStart: boolean;
  only?: string;
  variant?: TranscribeCppCpuVariant;
  /** The deep link asked for a CPU build this app does not ship: shown, and nothing starts. */
  variantError?: string;
  hint?: TranscribeCppLanguageHint;
}) {
  const [lines, setLines] = useState<string[]>(variantError ? [variantError] : []);
  const [running, setRunning] = useState(false);
  const autoStarted = useRef(false);
  const start = () => {
    if (isLabBenchmarkRunning()) return;
    setRunning(true);
    setLines([]);
    const say = (line: string) => setLines((prev) => [...prev.slice(-30), line]);
    // A tap runs every model present; the deep link's `only` limits the run to one entry, its
    // `variant` forces transcribe.cpp's CPU build and its `hint` the language-hint mode. A link
    // with an unsupported `variant` never starts; a tap after it runs the plain, untargeted set.
    void runLabBenchmark(
      say,
      autoStart && !variantError ? { ...(only ? { only } : {}), ...(variant ? { variant } : {}), ...(hint ? { hint } : {}) } : {},
    )
      .catch((e: unknown) => say(`stopped: ${e instanceof Error ? e.message : String(e)}`))
      .finally(() => setRunning(false));
  };
  useEffect(() => {
    if (!autoStart || autoStarted.current || variantError) return;
    autoStarted.current = true;
    // Out of the effect body: the run sets state, which an effect must not do synchronously.
    const timer = setTimeout(start, 0);
    return () => clearTimeout(timer);
  }, [autoStart, only, variant, variantError, hint]);
  return (
    <Group
      label="Lab benchmark"
      footnote="Runs every lab model in the lab folder (Whisper, Parakeet, transcribe.cpp) over its clips. Keep the screen on."
      className="mb-6"
    >
      <GroupRow>
        <Button label={running ? 'Running…' : 'Run benchmark'} size="sm" disabled={running} onPress={start} />
        {lines.map((line, i) => (
          <Text key={`${i}-${line}`} variant="mono" className="mt-1.5">
            {line}
          </Text>
        ))}
      </GroupRow>
    </Group>
  );
}

/** What a tap runs: every model present, the full prompt, one pass. */
const CHAT_DEFAULTS: LabChatOptions = { prompt: 'full', repeat: 1 };

/**
 * The chat-model benchmark (`ai/setup/labChatBenchmark.ts`), lab builds only like the group above.
 * `autoStart` (the `?run=chat` deep link) starts one run when the screen opens; a link with a
 * parameter that is not known shows why and starts nothing.
 */
function LabChatGroup({
  autoStart,
  only,
  prompt,
  repeat,
}: {
  autoStart: boolean;
  only?: string;
  prompt?: string;
  repeat?: string;
}) {
  const { options, error } = useMemo(
    (): { options?: LabChatOptions; error?: string } => (autoStart ? labChatParams({ only, prompt, repeat }) : {}),
    [autoStart, only, prompt, repeat],
  );
  const [lines, setLines] = useState<string[]>(error ? [error] : []);
  const [running, setRunning] = useState(false);
  const autoStarted = useRef(false);
  const start = (options: LabChatOptions) => {
    if (isLabBenchmarkRunning()) return;
    setRunning(true);
    setLines([]);
    const say = (line: string) => setLines((prev) => [...prev.slice(-30), line]);
    void runLabChatBenchmark(say, options)
      .catch((e: unknown) => say(`stopped: ${e instanceof Error ? e.message : String(e)}`))
      .finally(() => setRunning(false));
  };
  useEffect(() => {
    if (!autoStart || !options || autoStarted.current) return;
    autoStarted.current = true;
    const timer = setTimeout(() => start(options), 0);
    return () => clearTimeout(timer);
  }, [autoStart, options]);
  return (
    <Group
      label="Lab chat models"
      footnote="Asks every chat model in the lab folder invented questions over invented notes. Keep the screen on."
      className="mb-6"
    >
      <GroupRow>
        <Button
          label={running ? 'Running…' : 'Run chat benchmark'}
          size="sm"
          disabled={running}
          onPress={() => start(options ?? CHAT_DEFAULTS)}
        />
        {running ? <Button label="Stop" size="sm" variant="ghost" onPress={stopLabChatBenchmark} className="mt-2" /> : null}
        {lines.map((line, i) => (
          <Text key={`${i}-${line}`} variant="mono" className="mt-1.5">
            {line}
          </Text>
        ))}
      </GroupRow>
    </Group>
  );
}
