import { BuildInfo, initLlama, type LlamaContext } from 'llama.rn';
import Constants from 'expo-constants';
import { File } from 'expo-file-system';
import { chipKey, ramClassGb } from '@tesseract/shared';

import { holdPipeline, isPipelineRunning, releasePipeline } from '@/ai/pipeline';
import { labDirectory, readHardwareProfile, readMemorySnapshot, resetPeakRss } from '@modules/pipeline-service';
import { shareLog } from '@modules/share-intent';

import { createStepAbort, isStepAborted } from '../stepAbort';
import { QWEN3_TITLES } from './artifacts';
import { isLabBuild, labFile } from './labBenchmark';
import { claimLab, releaseLab } from './labBusy';
import {
  LAB_CHAT_MODELS,
  LAB_LLAMA_RN_VERSION,
  labChatResultsName,
  type LabChatModel,
  type LabChatOptions,
} from './labChatCatalog';
import { LAB_CHAT_FIXTURES_VERSION } from './labChatFixtures';
import { LAB_CHAT_CONTEXT_TOKENS, labChatPlan } from './labChatPrompt';
import {
  LAB_CHAT_LIMITS,
  LAB_CHAT_SAMPLING,
  runChatModel,
  type LabChatModelRecord,
  type LabChatRow,
} from './labChatRun';
import { artifactFile, statFile } from './resolver';

// Lab only: which on-device text model could answer questions over notes and draft memo titles
// (`tmp/research/mobile-sections/phone-chat-model.md`, runbook `docs/ops/chat-model-lab.md`).
//
// **Lab builds only**, by the speech benchmark's gate (`isLabBuild`: a bundle built with
// `EXPO_PUBLIC_TESSERACT_LAB=1` *and* an app id ending in `.test`). Nothing in the app reads its
// results or loads these models anywhere else.
//
// Every model in `labChatCatalog.ts` whose file is in the lab folder is loaded once, asked the
// invented questions of `labChatFixtures.ts` and released before the next. The file
// `chat-results-<startedAt>.json` is rewritten after every reply, so a run that dies keeps what
// it had; an earlier run's file is never touched. The phone never grades itself:
// `scripts/chat-model-lab.ts` does, on the PC.

/** A load past this ends the run once the native call returns (it cannot be interrupted). */
const LOAD_LIMIT_MS = 180_000;
const LOW_MEMORY_WAIT_MS = 120_000;
const PIPELINE_WAIT_MS = 60_000;
/** Resident memory this app has without a model is a few hundred MB. More than this at the start
 *  means one is still loaded: a transcription that ran out of time and has not let go yet. */
const MODEL_FREE_RSS_BYTES = 900 * 2 ** 20;
/** `PowerManager.THERMAL_STATUS_CRITICAL`. */
const THERMAL_CRITICAL = 4;

/** llama.rn's context settings. `n_batch` is one physical batch, so a stop during the prompt
 *  takes effect within 512 tokens instead of after all of them. */
const CONTEXT = {
  n_ctx: LAB_CHAT_CONTEXT_TOKENS,
  n_batch: 512,
  n_ubatch: 512,
  n_parallel: 1,
  n_gpu_layers: 0,
  // A prompt that does not fit must fail, not lose its middle.
  ctx_shift: false,
} as const;

function trace(line: string): void {
  shareLog(`chat-bench: ${line}`);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function kb(v: number | null | undefined): number | null {
  return v == null ? null : v * 1024;
}

/** The pushed file, else (for the title model) the copy the app installed. Size must match. */
function modelFile(model: LabChatModel, labDir: string): File | null {
  const pushed = new File(labDir, model.filename);
  if (statFile(pushed)?.size === model.bytes) return pushed;
  if (!model.baseline) return null;
  const installed = artifactFile(QWEN3_TITLES);
  return statFile(installed)?.size === model.bytes ? installed : null;
}

let stopRun: (() => void) | null = null;

/** The Stop button: ends the reply being written, releases the model and ends the run. */
export function stopLabChatBenchmark(): void {
  stopRun?.();
}

async function waitForMemory(log: (line: string) => void): Promise<void> {
  for (let waited = 0; readMemorySnapshot()?.lowMemory; waited += 10_000) {
    if (waited >= LOW_MEMORY_WAIT_MS) throw new Error('The phone stayed low on memory for 2 minutes; stopped.');
    log('low memory: waiting');
    await sleep(10_000);
  }
  if ((readHardwareProfile()?.thermalStatus ?? -1) >= THERMAL_CRITICAL) throw new Error('The phone is too hot; stopped.');
}

export async function runLabChatBenchmark(
  say: (line: string) => void,
  options: LabChatOptions,
): Promise<{ resultsPath: string; rows: number }> {
  if (!isLabBuild()) throw new Error('Not a lab build.');
  if (!claimLab()) throw new Error('A benchmark is already running.');
  const abort = createStepAbort();
  let stopReason = 'stopped by hand';
  stopRun = () => abort.abort();
  const log = (line: string) => {
    trace(line);
    say(line);
  };
  // Held before the wait, so nothing new starts while the queue finishes what it is on.
  holdPipeline();
  try {
    for (let waited = 0; isPipelineRunning(); waited += 1000) {
      if (waited >= PIPELINE_WAIT_MS) throw new Error('The transcription queue is working. Try again when it is idle.');
      abort.throwIfAborted();
      await sleep(1000);
    }
    const startRss = kb(readMemorySnapshot()?.vmRssKb);
    if (startRss !== null && startRss > MODEL_FREE_RSS_BYTES) {
      throw new Error(`The app already uses ${Math.round(startRss / 2 ** 20)} MiB, so a model may still be loaded. Force-stop it and start again.`);
    }
    const labPath = labDirectory();
    if (!labPath) throw new Error('No lab folder (external app storage unavailable).');
    const labDir = labPath.startsWith('file:') ? labPath : `file://${labPath}`;

    const present: { model: LabChatModel; file: File }[] = [];
    const skipped: { id: string; reason: string }[] = [];
    for (const model of LAB_CHAT_MODELS) {
      if (options.only && model.id !== options.only) continue;
      const file = modelFile(model, labDir);
      if (file) {
        present.push({ model, file });
        continue;
      }
      const size = statFile(new File(labDir, model.filename))?.size;
      const reason = size == null ? 'not in the lab folder' : `the file has ${size} bytes, not ${model.bytes}`;
      skipped.push({ id: model.id, reason });
      log(`skip ${model.id}: ${reason}`);
    }
    if (present.length === 0) throw new Error(`No chat model files to run. Push one to ${labPath}`);

    const hw = readHardwareProfile();
    const startedAt = Date.now();
    const meta = {
      startedAt,
      finishedAt: null as number | null,
      fixturesVersion: LAB_CHAT_FIXTURES_VERSION,
      options: { only: options.only ?? null, prompt: options.prompt, repeat: options.repeat },
      device: hw ? `${hw.manufacturer ?? ''} ${hw.model ?? ''}`.trim() : null,
      packageName: hw?.packageName ?? null,
      appVersion: Constants.expoConfig?.version ?? null,
      chip: hw ? chipKey(hw.socManufacturer, hw.socModel, hw.hardware) : null,
      ramGb: ramClassGb(hw?.totalMem ?? null),
      totalMemBytes: hw?.totalMem ?? null,
      sdkInt: hw?.sdkInt ?? null,
      cpuCores: hw?.cpuCores ?? null,
      llamaRn: { version: LAB_LLAMA_RN_VERSION, llamaCppBuild: BuildInfo.number, llamaCppCommit: BuildInfo.commit },
      context: CONTEXT,
      sampling: LAB_CHAT_SAMPLING,
      limits: { ...LAB_CHAT_LIMITS, loadMs: LOAD_LIMIT_MS },
      threads: "llama.rn's default (4 on an 8-core phone, on its fastest cores)",
      skipped,
    };
    const models: LabChatModelRecord[] = [];
    const rows: LabChatRow[] = [];
    const results = labFile(labDir, labChatResultsName(startedAt));
    const flush = () => results.write(JSON.stringify({ meta, models, rows }, null, 2));

    const items = labChatPlan(options.prompt, options.repeat);
    log(`${present.length} model(s), ${items.length} replies each, ${options.prompt} prompt`);

    for (const { model, file } of present) {
      await waitForMemory(log);
      abort.throwIfAborted();
      const peakReset = resetPeakRss();
      const before = readMemorySnapshot();
      const record: LabChatModelRecord = {
        id: model.id,
        filename: model.filename,
        bytes: model.bytes,
        path: file.uri,
        baseline: model.baseline === true,
        startedAt: Date.now(),
        loadMs: null,
        rssBeforeLoadBytes: kb(before?.vmRssKb),
        availMemBeforeLoadBytes: before?.availMem ?? null,
        peakReset,
        description: null,
        hybrid: null,
        androidLib: null,
        systemInfo: null,
        promptTail: null,
        thinkingOffInPrompt: null,
        outcome: 'running',
      };
      models.push(record);
      flush();
      log(`load ${model.id}…`);
      const loadTimer = setTimeout(() => {
        stopReason = `loading ${model.id} took more than ${LOAD_LIMIT_MS / 1000} s`;
        abort.abort();
      }, LOAD_LIMIT_MS);
      let done = 0;
      try {
        await runChatModel<LlamaContext>({
          load: () => initLlama({ model: file.uri, ...CONTEXT }).finally(() => clearTimeout(loadTimer)),
          items,
          abort,
          onLoaded: async (ctx, loadMs) => {
            record.loadMs = loadMs;
            record.description = ctx.model.desc;
            record.hybrid = ctx.model.is_hybrid;
            record.androidLib = ctx.androidLib ?? null;
            record.systemInfo = ctx.systemInfo;
            // Without this, llama.rn falls back to a plain template and ignores enable_thinking.
            if (!ctx.isJinjaSupported()) throw new Error("llama.rn cannot run this file's chat template");
            const rendered = await ctx.getFormattedChat(items[0]!.messages, null, { jinja: true, enable_thinking: false });
            record.promptTail = rendered.prompt.slice(-80);
            record.thinkingOffInPrompt = /<think>\s*<\/think>\s*$/.test(rendered.prompt);
            log(`loaded in ${loadMs} ms; thinking off in the prompt: ${record.thinkingOffInPrompt ? 'yes' : 'NO'}`);
            flush();
          },
          beforeItem: () => waitForMemory(log),
          onRow: (measured) => {
            const after = readMemorySnapshot();
            const row: LabChatRow = {
              modelId: model.id,
              ...measured,
              rssBytes: kb(after?.vmRssKb),
              peakRssBytes: kb(after?.vmHwmKb),
              availMemBytes: after?.availMem ?? null,
              thermalStatus: readHardwareProfile()?.thermalStatus ?? -1,
              finishedAt: Date.now(),
            };
            rows.push(row);
            flush();
            done += 1;
            const secs = (ms: number | null) => (ms === null ? '?' : (ms / 1000).toFixed(1));
            log(
              `${done}/${items.length} ${row.id} (${row.phase}): ${row.promptTokens ?? '?'} tokens, first words ${secs(row.firstVisibleMs)} s, ` +
                `${row.tokensPerSecond?.toFixed(1) ?? '?'} tok/s, total ${secs(row.totalMs)} s${row.error ? `, FAILED: ${row.error}` : ''}`,
            );
          },
        });
        record.outcome = 'finished';
      } catch (e) {
        const stopped = isStepAborted(e);
        record.outcome = stopped ? 'stopped' : 'failed';
        record.error = stopped ? stopReason : e instanceof Error ? e.message : String(e);
        flush();
        if (stopped) throw new Error(stopReason);
        // This model is out; its context is released, so the next one can still run.
        log(`${model.id} failed: ${record.error}`);
      } finally {
        clearTimeout(loadTimer);
      }
      flush();
    }
    meta.finishedAt = Date.now();
    flush();
    log(`done: ${rows.length} rows -> ${results.uri}`);
    return { resultsPath: results.uri, rows: rows.length };
  } catch (e) {
    const reason = isStepAborted(e) ? stopReason : e instanceof Error ? e.message : String(e);
    trace(`stopped: ${reason}`);
    throw new Error(reason);
  } finally {
    stopRun = null;
    releaseLab();
    releasePipeline();
  }
}
