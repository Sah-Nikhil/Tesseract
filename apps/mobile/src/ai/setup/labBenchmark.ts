import { Directory, File } from 'expo-file-system';
import {
  chipKey,
  PHONE_SPEECH_RUNTIME,
  ramClassGb,
  speechCandidate,
  type TranscribeCppCpuVariant,
  type TranscribeCppLanguageHint,
} from '@tesseract/shared';

import { holdPipeline, isPipelineRunning, releasePipeline } from '@/ai/pipeline';
import {
  labDirectory,
  readHardwareProfile,
  readMemorySnapshot,
  resetPeakRss,
  sha256OfFile,
} from '@modules/pipeline-service';
import { shareLog } from '@modules/share-intent';

import { claimLab, isLabBusy, releaseLab } from './labBusy';
import {
  isTooSlow,
  LAB_CATALOG,
  LAB_TOO_SLOW_FACTOR,
  LAB_VAD_MODEL,
  labClipLanguage,
  labRunFileNames,
  labRuntimeName,
  labSupportsLanguage,
  whisperRnDefaultThreads,
  type LabEngine,
  type LabEntry,
} from './labCatalog';
import { MAX_PIECE_SECS, MAX_WHOLE_SECS } from '../memoPieces';
import { transcribeCpp } from '../transcribeCpp';
import { LAB_ENGINE_RUNNERS, type LabRun } from './labEngines';
import { artifactFile, statFile } from './resolver';

// One-tap AI setup, implementation step 2 ("Measure candidates"): a lab harness that runs every
// model in the lab catalog (`labCatalog.ts`) whose file is in the lab folder over a fixed clip
// set, and records what the phone itself can report: load and compute time, and the process's
// peak resident memory (VmHWM). Whisper rows go through `runWhisper` — the exact load, window,
// decoder settings and repeat filter the pipeline ships; Parakeet and transcribe.cpp rows go
// through `labEngines.ts`, with the same thread count Whisper gets.
//
// **Lab builds only.** It appears only when the bundle was built with
// `EXPO_PUBLIC_TESSERACT_LAB=1` *and* the app id ends in `.test` (the "Tesseract Test" app), so a
// release build never shows it. It reads everything from the app's external lab folder, which
// adb can write without root:
//   /sdcard/Android/data/<package>/files/lab/{fixtures.json, *.wav, <model files>}
// and writes `results-<startedAt>.json` (the rows `tmp/ai-setup-benchmark/score.py` reads) and
// `meta-<startedAt>.json` beside them; an earlier run's files are never overwritten. The results
// file is rewritten after every row, so a model that kills the app still leaves the rows before
// it. Each clip carries its language (`language`, missing = English); every engine is given it,
// and a model that does not list the language skips that clip (`skipped: 'language'`), so
// score.py can report word error per language. Every row is also logged as one `bench:` line (`adb logcat -s TesseractShare`), and the run
// ends with one `bench: done:` line. Word error rates are computed off the phone by score.py
// against the fixture references; the phone never grades itself.
//
// The models are pushed one at a time by `tmp/ai-setup-benchmark/run-lab.ps1` (the phone has no
// room for all of them), so a run normally finds one model and runs it.

export function isLabBuild(): boolean {
  if (process.env.EXPO_PUBLIC_TESSERACT_LAB !== '1') return false;
  const pkg = readHardwareProfile()?.packageName;
  return typeof pkg === 'string' && pkg.endsWith('.test');
}

interface FixtureCase {
  file: string;
  reference: string;
  durationSeconds: number;
  kind: string;
  /** ISO 639-1; missing means English (fixtures from before Hindi clips). */
  language?: string;
}

export interface BenchRow {
  modelId: string;
  engine: LabEngine;
  family: string;
  quant: string;
  tier: number;
  modelBytes: number;
  clip: string;
  kind: string;
  /** The clip's language, which the engine was told to decode in. */
  language: string;
  transcript: string;
  /** Null for a skipped or failed clip. */
  loadMs: number | null;
  computeMs: number | null;
  /** VmHWM after the run, bytes; null when /proc could not be read. */
  peakRssBytes: number | null;
  /** Whether VmHWM was reset before this run. False: the peak includes earlier runs. */
  peakReset: boolean;
  rssBeforeBytes: number | null;
  availMemBeforeBytes: number | null;
  audioSeconds: number | null;
  /** Whisper only; null for the other engines. */
  audioCtx: number | null;
  droppedRepeats: number | null;
  segmentsCount: number | null;
  /** VAD-chunked rows only: the lines, one per piece ({startMs, endMs, text}). */
  segments?: LabRun['segments'];
  /** transcribe.cpp rows (production module, plan step 4): the exact build and CPU variant the
   *  run loaded, the line source, a decode that stopped early, and the module's own times. */
  runtimeBuild?: string;
  libraryVariant?: TranscribeCppCpuVariant;
  lineSource?: string;
  partial?: boolean;
  languageIgnored?: boolean;
  /** The language-hint mode the clip ran with (`hint=`, else production's) and the exact hint
   *  string sent (null = none). With `languageIgnored`: a `native` row on Nemotron must show
   *  `hintSent: 'hi-IN'` / `'en-US'` and `languageIgnored: false`. */
  languageHint?: TranscribeCppLanguageHint;
  hintSent?: string | null;
  /** How many pieces the clip was cut into (`meta.maxPieceSeconds`). */
  pieces?: number;
  nativeLoadMs?: number;
  nativeComputeMs?: number;
  backend: string | null;
  /** Threads passed to the engine; null = the engine's own default (Whisper always). */
  threads: number | null;
  thermalStatus: number;
  finishedAt: number;
  /** Set when the clip was not run: the model's first clip was too slow, or the model does not
   *  list the clip's language. */
  skipped?: 'too-slow' | 'language';
  /** Set when the clip failed (load or transcription); the rest of the model is skipped. */
  error?: string;
}

function trace(line: string): void {
  shareLog(`bench: ${line}`);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** The model file for an entry: pushed into the lab folder, else (for a shipping candidate) the
 *  copy the app installed. */
function modelFileFor(entry: LabEntry, labDir: string): File | null {
  const pushed = new File(labDir, entry.filename);
  if (statFile(pushed)?.size === entry.bytes) return pushed;
  const shipping = entry.shippingId ? speechCandidate(entry.shippingId) : null;
  if (shipping) {
    const installed = artifactFile(shipping.artifact);
    if (statFile(installed)?.size === entry.bytes) return installed;
  }
  return null;
}

interface HashCacheRecord {
  size: number;
  mtime: number | null;
  sha256: string;
}

const HASH_CACHE = 'hash-cache.json';

/**
 * A file in the lab folder that this run may write. expo-file-system checks a write against the
 * file itself, and a file that does not exist yet on external storage reads as unreadable, so
 * `new File(dir, name).write()` is refused ("Missing 'READ' permission", lab run 1 lost its
 * results that way). Creating it through the folder checks the folder instead, which the app
 * owns; after that the plain write works.
 */
export function labFile(labDir: string, name: string): File {
  const f = new File(labDir, name);
  if (!f.exists) new Directory(labDir).createFile(name, 'application/json');
  return new File(labDir, name);
}

/** Hashes already computed for files in the lab folder, keyed by URI and valid only while size
 *  and mtime match, so a re-run does not spend minutes re-hashing a 1 GB model. */
function readHashCache(labDir: string): Record<string, HashCacheRecord> {
  try {
    const f = new File(labDir, HASH_CACHE);
    return f.exists ? (JSON.parse(f.textSync()) as Record<string, HashCacheRecord>) : {};
  } catch {
    return {};
  }
}

async function verifiedHash(file: File, cache: Record<string, HashCacheRecord>): Promise<string | null> {
  const st = statFile(file);
  const cached = cache[file.uri];
  if (st && cached && cached.size === st.size && cached.mtime === st.mtime && st.mtime !== null) {
    return cached.sha256;
  }
  const hash = (await sha256OfFile(file.uri))?.toLowerCase() ?? null;
  if (hash && st) cache[file.uri] = { size: st.size, mtime: st.mtime, sha256: hash };
  return hash;
}

/** Whether any lab run (this one or the chat-model benchmark) is going. */
export function isLabBenchmarkRunning(): boolean {
  return isLabBusy();
}

/**
 * Run every lab model present in the lab folder over every fixture clip. Refuses while the
 * transcription queue is working (two models resident at once would corrupt both the memo and
 * the measurement), and waits out memory pressure between clips.
 */
/** `only`: run just this catalog entry even when other entries' files are present. Two entries
 *  can share a file (a `noTimestamps` decode variant), so the file alone can't say which to run.
 *  `variant`: force the transcribe.cpp CPU build for this process (`armv8` / `dotprod`);
 *  absent, the module's auto choice. `hint`: the transcribe.cpp language-hint mode (`native` /
 *  `none`); absent, what production uses for each model (`labLanguageHint`). */
export async function runLabBenchmark(
  say: (line: string) => void,
  { only, variant, hint }: { only?: string; variant?: TranscribeCppCpuVariant; hint?: TranscribeCppLanguageHint } = {},
): Promise<{ resultsPath: string; rows: number }> {
  if (isLabBusy()) throw new Error('A benchmark is already running.');
  if (!isLabBuild()) throw new Error('Not a lab build.');
  if (isPipelineRunning()) {
    trace('stopped: the transcription queue is working');
    throw new Error('The transcription queue is working. Try again when it is idle.');
  }
  claimLab();
  const log = (line: string) => {
    trace(line);
    say(line);
  };
  try {
    const labPath = labDirectory();
    if (!labPath) throw new Error('No lab folder (external app storage unavailable).');
    const labDir = labPath.startsWith('file:') ? labPath : `file://${labPath}`;
    holdPipeline();
    const fixturesFile = new File(labDir, 'fixtures.json');
    if (!fixturesFile.exists) throw new Error(`Push fixtures.json and the clips to ${labPath}`);
    const fixtures = JSON.parse(fixturesFile.textSync().replace(/^﻿/, '')) as {
      source?: string;
      split?: string;
      cases: FixtureCase[];
    };
    const hw = readHardwareProfile();
    const threads = whisperRnDefaultThreads(hw?.cpuCores ?? null);
    const startedAt = Date.now();
    const names = labRunFileNames(startedAt);
    const meta = {
      device: hw ? `${hw.manufacturer ?? ''} ${hw.model ?? ''}`.trim() : null,
      packageName: hw?.packageName ?? null,
      chip: hw ? chipKey(hw.socManufacturer, hw.socModel, hw.hardware) : null,
      socManufacturer: hw?.socManufacturer ?? null,
      socModel: hw?.socModel ?? null,
      ramGb: ramClassGb(hw?.totalMem ?? null),
      totalMemBytes: hw?.totalMem ?? null,
      sdkInt: hw?.sdkInt ?? null,
      cpuCores: hw?.cpuCores ?? null,
      runtime: PHONE_SPEECH_RUNTIME,
      engineVersions: {} as Record<string, string | null>,
      threads,
      threadsRule:
        "whisper.rn's default (cores == 4 ? 2 : min(4, cores)); passed explicitly to Parakeet and transcribe.cpp, left to whisper.rn for Whisper. Null: cores unknown, each engine's own default.",
      decode: {
        'whisper.rn/whisper': `runWhisper: language=<clip language> translate=false temperature=0 greedy audioCtx=audioCtxFor(wavSeconds) dropRepeatedSegments threads=whisper.rn default`,
        'whisper.rn/parakeet': 'initParakeet useGpu=false; transcribe audioCtx=0 (model default) maxThreads=threads; no language option',
        'transcribe.cpp': `production TranscribeCpp module via runTranscribeCpp (the transcribe step's runner): load variant=${variant ?? 'auto'} threads=threads; transcribe languageHint=${hint ?? 'production'} (native: <clip language> in the GGUF's general.languages spelling; none: no language; production: the shipping candidate's mode, else native) (rejected hint -> re-run without, languageIgnored); word-grouped lines; releaseUntilIdle; per-clip step abort at max(120 s, ${LAB_TOO_SLOW_FACTOR} x audio + 60 s)`,
        'whisper.rn/whisper-vadchunk': `Silero VAD (${LAB_VAD_MODEL.filename}, minSilence 300 ms) -> pieces merged under 0.8 s gaps, max 18 s, prev-end cuts (vadChunkPlan.ts) -> transcribeData per piece: language=<clip language> translate=false temperature=0 maxContext=0 audioCtx=0 noTimestamps=<entry> threads=whisper.rn default; one line per piece; no repeat filter`,
      },
      /** transcribe.cpp, as in the app: a clip over `maxWholeSeconds` is cut into pieces of at most
       *  `maxPieceSeconds`. */
      maxWholeSeconds: MAX_WHOLE_SECS,
      maxPieceSeconds: MAX_PIECE_SECS,
      tooSlowRule: `first clip run computeMs > ${LAB_TOO_SLOW_FACTOR} x audio length -> the model's remaining clips are skipped`,
      languageRule: "a clip whose language the model's catalog entry does not list is skipped (skipped: 'language')",
      clipLanguages: [...new Set(fixtures.cases.map((c) => labClipLanguage(c)))],
      samples: `${fixtures.source ?? 'fixtures.json'}${fixtures.split ? ` (${fixtures.split})` : ''}`,
      startedAt,
      models: [] as { id: string; engine: LabEngine; sha256: string; bytes: number; path: string }[],
      skippedModels: [] as { id: string; reason: string }[],
      only: only ?? null,
      /** transcribe.cpp (production module): the variant asked for, what each model loaded and
       *  the module's version and CPU info, read after the runs (`version()` loads a library). */
      transcribeCpp: {
        requestedVariant: variant ?? 'auto',
        /** The `hint=` asked for; 'production' = each model's shipping mode (`labLanguageHint`). */
        requestedHint: hint ?? 'production',
        loaded: [] as { id: string; libraryVariant: string | null; runtimeBuild: string | null }[],
        version: null as string | null,
        info: null as unknown,
      },
      /** Whisper entries decoded without timestamp tokens (labCatalog `noTimestamps`). */
      noTimestampsIds: LAB_CATALOG.filter((e) => e.noTimestamps).map((e) => e.id),
      /** The VAD model the VAD-chunked rows used (labCatalog `LAB_VAD_MODEL`). */
      vadModel: { filename: LAB_VAD_MODEL.filename, sha256: LAB_VAD_MODEL.sha256, bytes: LAB_VAD_MODEL.bytes },
    };
    for (const engine of Object.keys(LAB_ENGINE_RUNNERS) as LabEngine[]) {
      const runner = LAB_ENGINE_RUNNERS[engine];
      meta.engineVersions[engine] = runner.unavailableReason() ? null : (runner.version() ?? labRuntimeName(engine));
    }
    log(`device ${meta.device} chip ${meta.chip} ${meta.ramGb} GB sdk ${meta.sdkInt} cores ${meta.cpuCores} threads ${threads ?? 'default'}`);

    const hashCache = readHashCache(labDir);
    const models: { entry: LabEntry; file: File }[] = [];
    for (const entry of LAB_CATALOG) {
      if (only && entry.id !== only) continue;
      const file = modelFileFor(entry, labDir);
      if (!file) continue; // Not pushed: the normal case for all but one model.
      const unavailable = LAB_ENGINE_RUNNERS[entry.engine].unavailableReason();
      if (unavailable) {
        log(`skip ${entry.id}: ${unavailable}`);
        meta.skippedModels.push({ id: entry.id, reason: unavailable });
        continue;
      }
      if (entry.vadChunk) {
        // The VAD model is pushed once beside the models and verified like them.
        const vadFile = new File(labDir, LAB_VAD_MODEL.filename);
        const vadHash = statFile(vadFile)?.size === LAB_VAD_MODEL.bytes ? await verifiedHash(vadFile, hashCache) : null;
        if (vadHash !== LAB_VAD_MODEL.sha256) {
          const reason = `${LAB_VAD_MODEL.filename} missing from the lab folder or its sha256 does not match`;
          log(`skip ${entry.id}: ${reason}`);
          meta.skippedModels.push({ id: entry.id, reason });
          continue;
        }
      }
      log(`verify ${entry.id}…`);
      const hash = await verifiedHash(file, hashCache);
      if (hash !== entry.sha256) {
        const reason = `sha256 ${hash ?? 'unavailable'} does not match the catalog`;
        log(`skip ${entry.id}: ${reason}`);
        meta.skippedModels.push({ id: entry.id, reason });
        continue;
      }
      models.push({ entry, file });
      meta.models.push({ id: entry.id, engine: entry.engine, sha256: entry.sha256, bytes: entry.bytes, path: file.uri });
    }
    try {
      labFile(labDir, HASH_CACHE).write(JSON.stringify(hashCache, null, 2));
    } catch {
      // A cache that can't be written costs only a re-hash next run.
    }
    if (models.length === 0) throw new Error('No lab model files to run.');

    const results = labFile(labDir, names.results);
    const metaFile = labFile(labDir, names.meta);
    metaFile.write(JSON.stringify(meta, null, 2));
    const rows: BenchRow[] = [];
    const flush = () => results.write(JSON.stringify(rows, null, 2));

    for (const { entry, file } of models) {
      const runner = LAB_ENGINE_RUNNERS[entry.engine];
      const engineThreads =
        entry.engine === 'whisper.rn/whisper' || entry.engine === 'whisper.rn/whisper-vadchunk' ? null : threads;
      let stopReason: { skipped?: 'too-slow'; error?: string } | null = null;
      let ranOne = false;
      for (const clip of fixtures.cases) {
        const language = labClipLanguage(clip);
        const base = {
          modelId: entry.id,
          engine: entry.engine,
          family: entry.family,
          quant: entry.quant,
          tier: entry.tier,
          modelBytes: entry.bytes,
          clip: clip.file,
          kind: clip.kind,
          language,
          threads: engineThreads,
        };
        const notRun = !labSupportsLanguage(entry, language)
          ? { skipped: 'language' as const }
          : stopReason?.skipped
            ? { skipped: stopReason.skipped }
            : stopReason
              ? { error: `skipped after: ${stopReason.error}` }
              : null;
        if (notRun) {
          const row: BenchRow = {
            ...base,
            transcript: '',
            loadMs: null,
            computeMs: null,
            peakRssBytes: null,
            peakReset: false,
            rssBeforeBytes: null,
            availMemBeforeBytes: null,
            audioSeconds: null,
            audioCtx: null,
            droppedRepeats: null,
            segmentsCount: null,
            backend: null,
            thermalStatus: readHardwareProfile()?.thermalStatus ?? -1,
            finishedAt: Date.now(),
            ...notRun,
          };
          rows.push(row);
          trace(JSON.stringify(row));
          continue;
        }
        let waited = 0;
        while (readMemorySnapshot()?.lowMemory) {
          if (waited >= 120_000) throw new Error('The phone stayed low on memory for 2 minutes; stopped.');
          log('low memory: waiting');
          await sleep(10_000);
          waited += 10_000;
        }
        const wav = new File(labDir, clip.file);
        if (!wav.exists) throw new Error(`Missing clip ${clip.file}`);
        const peakReset = resetPeakRss();
        const before = readMemorySnapshot();
        let run: LabRun | null = null;
        let error: string | null = null;
        try {
          run = await runner.run(entry, file.uri, wav.uri, engineThreads, language, {
            ...(variant ? { variant } : {}),
            ...(hint ? { hint } : {}),
          });
        } catch (e) {
          error = e instanceof Error ? e.message : String(e);
        }
        const after = readMemorySnapshot();
        const row: BenchRow = {
          ...base,
          transcript: run?.transcript ?? '',
          loadMs: run?.loadMs ?? null,
          computeMs: run?.computeMs ?? null,
          peakRssBytes: after?.vmHwmKb != null ? after.vmHwmKb * 1024 : null,
          peakReset,
          rssBeforeBytes: before?.vmRssKb != null ? before.vmRssKb * 1024 : null,
          availMemBeforeBytes: before?.availMem ?? null,
          audioSeconds: run?.audioSeconds ?? null,
          audioCtx: run?.audioCtx ?? null,
          droppedRepeats: run?.droppedRepeats ?? null,
          segmentsCount: run ? (run.segments?.length ?? null) : null,
          // VAD rows keep their lines, so the PC can check each line's start against the clip.
          ...(entry.vadChunk ? { segments: run?.segments ?? null } : {}),
          ...(run?.runtimeBuild
            ? {
                runtimeBuild: run.runtimeBuild,
                libraryVariant: run.libraryVariant,
                lineSource: run.lineSource,
                partial: run.partial,
                languageIgnored: run.languageIgnored,
                languageHint: run.languageHint,
                hintSent: run.hintSent,
                pieces: run.pieces,
                nativeLoadMs: run.nativeLoadMs,
                nativeComputeMs: run.nativeComputeMs,
              }
            : {}),
          backend: run?.backend ?? null,
          thermalStatus: readHardwareProfile()?.thermalStatus ?? -1,
          finishedAt: Date.now(),
          ...(error ? { error } : {}),
        };
        rows.push(row);
        trace(JSON.stringify(row));
        flush();
        if (error) {
          say(`${entry.id} ${clip.file}: failed: ${error}`);
          stopReason = { error };
          continue;
        }
        say(
          `${entry.id} ${clip.file}: load ${row.loadMs} ms, compute ${row.computeMs} ms, peak ${row.peakRssBytes === null ? '?' : Math.round(row.peakRssBytes / 2 ** 20)} MiB`,
        );
        // The cutoff reads the model's first clip that actually ran (a clip skipped for its
        // language does not count), whatever its language.
        const firstRun = !ranOne;
        ranOne = true;
        if (firstRun && run && isTooSlow(run.computeMs, run.audioSeconds)) {
          log(`${entry.id}: first clip took ${run.computeMs} ms for ${run.audioSeconds.toFixed(1)} s of audio; skipping its other clips`);
          stopReason = { skipped: 'too-slow' };
        }
      }
      flush();
      if (entry.engine === 'transcribe.cpp') {
        const ran = rows.find((r) => r.modelId === entry.id && r.runtimeBuild);
        meta.transcribeCpp.loaded.push({
          id: entry.id,
          libraryVariant: ran?.libraryVariant ?? null,
          runtimeBuild: ran?.runtimeBuild ?? null,
        });
      }
    }

    if (meta.transcribeCpp.loaded.some((l) => l.libraryVariant)) {
      // Safe now: a variant is loaded, so `version()` cannot pick another one.
      meta.transcribeCpp.version = transcribeCpp.version();
      meta.transcribeCpp.info = transcribeCpp.info();
      meta.engineVersions['transcribe.cpp'] = meta.transcribeCpp.version;
    }
    flush();
    metaFile.write(JSON.stringify({ ...meta, finishedAt: Date.now() }, null, 2));
    log(`done: ${rows.length} rows -> ${results.uri}`);
    return { resultsPath: results.uri, rows: rows.length };
  } catch (e) {
    // run-lab.ps1 waits for `bench: done:` or `bench: stopped:`; without this line a failed run
    // would leave it waiting until its timeout.
    trace(`stopped: ${e instanceof Error ? e.message : String(e)}`);
    throw e;
  } finally {
    releaseLab();
    releasePipeline();
  }
}
