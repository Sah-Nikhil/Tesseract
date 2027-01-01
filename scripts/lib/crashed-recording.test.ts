// v0.37 (ADR-0058, 2026-12-12 amendment) — a recording the app was killed in the middle of.
//
// `fixtures/crashed-recording.wav` is a real file in the layout @siteed/audio-studio 3.2.1
// leaves behind (written once by tmp/tcpp-wiring/scripts/make_crash_fixture.py, not built
// here): its 44-byte header with the RIFF and data sizes still 0, 1.5 s of 16 kHz mono PCM16,
// and one stray trailing byte.
//
// The 2026-12-08 rescue looked for `recording_<ms>_<uuid>.wav` and found nothing on the phone
// (2026-12-12 run): audio-studio's recorder names its files `<filename>.wav` / `.m4a`, a UUID
// unless the start options give a filename. Now every recording gives one and is written down
// before its start; however the process ended, a paused card offers Resume / Finish / Discard
// (v0.45.3; before that, a close by the user discarded it). The decisions are the pure
// `apps/mobile/src/lib/recording-interrupt.ts`; the file work (`lib/recorder-session.ts`)
// and the native exit-reason probe (pipeline-service `DeviceProbe.kt`) are checked for their
// wiring here, because neither can load outside the phone.

import { describe, expect, test } from "bun:test";
import { closeSync, copyFileSync, mkdtempSync, openSync, readdirSync, readFileSync, readSync, rmSync, statSync, writeFileSync, writeSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { wavDurationSeconds } from "../../apps/mobile/src/ai/whisperWindow";
import {
  EMPTY_RECORDER_STATE,
  EXIT_REASON,
  exitReasonName,
  interruptedLabel,
  isLegacyAacName,
  isLegacyRecordingName,
  nextPartIndex,
  parsePartName,
  parseRecorderState,
  partStem,
  planWavJoin,
  sessionDurationMs,
  unclaimedFiles,
  type RecorderState,
} from "../../apps/mobile/src/lib/recording-interrupt";
import {
  audioMimeForPath,
  AUDIO_STUDIO_HEADER_BYTES,
  le32,
  MAX_WAV_DATA_BYTES,
  MIN_RESCUE_MS,
  planWavRepair,
  recordedAtFromName,
  repairedHeader,
} from "../../apps/mobile/src/lib/wav-repair";

const FIXTURE = join(import.meta.dir, "fixtures", "crashed-recording.wav");
const ROOT = join(import.meta.dir, "..", "..");
const MOBILE = join(ROOT, "apps", "mobile");
const SRC = join(MOBILE, "src");
const read = (path: string) => readFileSync(path, "utf8").replace(/\r\n/g, "\n");

describe("v0_37 the cut-off WAV's header", () => {
  test("v0_37 the fixture is what audio-studio leaves: sizes 0, samples on disk", () => {
    const bytes = new Uint8Array(readFileSync(FIXTURE));
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    expect(bytes.length).toBe(48_045);
    expect(view.getUint32(4, true)).toBe(0);
    expect(view.getUint32(40, true)).toBe(0);
  });

  test("v0_37 the plan rewrites both sizes from the file length, in whole frames", () => {
    const bytes = new Uint8Array(readFileSync(FIXTURE));
    const plan = planWavRepair(bytes.subarray(0, AUDIO_STUDIO_HEADER_BYTES), bytes.length);
    expect(plan).toEqual({ needsRepair: true, riffSize: 36 + 48_000, dataSize: 48_000, durationMs: 1500 });
    expect(plan!.durationMs).toBeGreaterThanOrEqual(MIN_RESCUE_MS);
    const fixed = repairedHeader(bytes, plan!);
    expect(planWavRepair(fixed, bytes.length)?.needsRepair).toBe(false);
    const other = fixed.slice();
    other.set(new TextEncoder().encode("LIST"), 36);
    expect(planWavRepair(other, bytes.length)).toBeNull();
  });

  test("v0_37 applied like the phone applies it, the file reads as 1.5 s of audio", () => {
    const dir = mkdtempSync(join(tmpdir(), "crashed-recording-"));
    try {
      const copy = join(dir, `${partStem("1796600000000-abc12345", 1)}.wav`);
      copyFileSync(FIXTURE, copy);
      const size = statSync(copy).size;
      const plan = planWavRepair(new Uint8Array(readFileSync(copy)).subarray(0, 44), size)!;
      const fd = openSync(copy, "r+");
      writeSync(fd, le32(plan.riffSize), 0, 4, 4);
      writeSync(fd, le32(plan.dataSize), 0, 4, 40);
      closeSync(fd);
      const after = new Uint8Array(readFileSync(copy));
      const view = new DataView(after.buffer, after.byteOffset, after.byteLength);
      expect(view.getUint32(4, true)).toBe(48_036);
      expect(view.getUint32(40, true)).toBe(48_000);
      expect(wavDurationSeconds(after.subarray(0, 44), size)).toBeCloseTo(1.5, 3);
      expect(after.subarray(44, 44 + 48_000)).toEqual(new Uint8Array(readFileSync(FIXTURE)).subarray(44, 44 + 48_000));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("v0_37 finding the recording: audio-studio names it after our filename", () => {
  test("v0_37 audio-studio's recorder writes <filename>.wav/.m4a in its files dir, not recording_<ms>_<uuid>", () => {
    const src = read(join(MOBILE, "node_modules/@siteed/audio-studio/android/src/main/java/net/siteed/audiostudio/AudioRecorderManager.kt"));
    const fn = src.slice(src.indexOf("private fun createRecordingFile"));
    expect(fn.indexOf('config.outputDirectory?.let { File(it) } ?: filesDir')).toBeGreaterThan(0);
    expect(fn.indexOf("config.filename?.let")).toBeGreaterThan(0);
    expect(fn.indexOf('?: UUID.randomUUID().toString()')).toBeGreaterThan(0);
    expect(fn.indexOf('return File(baseDir, "$baseFilename.$extension")')).toBeGreaterThan(0);
    // The start path uses it (the `recording_` name is only `AudioFileHandler.createAudioFile`'s).
    expect(src.includes("audioFile = createRecordingFile(recordingConfig)")).toBe(true);
    expect(src.includes("compressedFile = createRecordingFile(recordingConfig, isCompressed = true)")).toBe(true);
  });

  test("v0_37 every recording starts under a part name of ours, written down first", () => {
    const hook = read(join(SRC, "hooks/useMemoRecorder.ts"));
    expect(hook.includes("rescueCrashedRecordings")).toBe(false);
    const open = hook.slice(hook.indexOf("const openRecording"), hook.indexOf("const start = useCallback"));
    const begin = open.indexOf("await beginRecording(resumeId, makeClientId(), nativeKnownClosed())");
    const native = open.indexOf("await studio.startRecording({");
    expect(begin).toBeGreaterThan(0);
    expect(native).toBeGreaterThan(begin);
    expect(open.includes("filename: begun.stem,")).toBe(true);
    expect(open.includes("await abortRecording()")).toBe(true);
    // Fix round 1 (B4): rows before the record is forgotten, in that order.
    const deliver = hook.slice(hook.indexOf("const deliver = useCallback"), hook.indexOf("const recoverOrphan"));
    const place = deliver.indexOf("await placeFinishing(id)");
    const rows = deliver.indexOf("await onMemo(memo)");
    const ack = deliver.indexOf("await ackFinishing(id)");
    expect(place).toBeGreaterThan(0);
    expect(rows).toBeGreaterThan(place);
    expect(ack).toBeGreaterThan(rows);
    // B6/B7: the orphan path cleans up only once the recorder is known closed, and keeps a
    // result-less stop's part instead of deleting it by name.
    const orphan = hook.slice(hook.indexOf("const recoverOrphan"), hook.indexOf("const recoverAndReport"));
    expect(orphan.includes("if (!nativeKnownClosed()) return 'still-open'")).toBe(true);
    expect(orphan.includes("dropActive")).toBe(false);
    expect(orphan.includes("new File(uri).delete()")).toBe(false);
    expect(orphan.includes("await parkActive({ verifyShort: false })")).toBe(true);
    const status = hook.slice(hook.indexOf("function nativeKnownClosed"), hook.indexOf("export type MemoRecorderOptions"));
    expect(status.includes("} catch {\n    return false\n  }")).toBe(true);
    const mount = hook.slice(hook.indexOf("const settleAndReplay"));
    expect(mount.includes("settleRecorder(nativeKnownClosed)")).toBe(true);
    // The capture code writes the memo with the record's ids and only what is missing.
    const stream = read(join(SRC, "hooks/use-capture.ts"));
    expect(stream.includes("const have = ids ? await captureRowsExist(db, objectId, attachmentId)")).toBe(true);
    expect(stream.includes("if (!have.object) await createCapture(db, {")).toBe(true);
    expect(stream.includes("if (!have.attachment) await createLocalAttachment(db, {")).toBe(true);
  });

  test("v0_37 part names and an earlier build's leftovers are told apart from memo files", () => {
    expect(partStem("1796600000000-abc12345", 2)).toBe("tesseract-rec-1796600000000-abc12345-p2");
    expect(parsePartName("tesseract-rec-1796600000000-abc12345-p2.wav")).toEqual({ sessionId: "1796600000000-abc12345", index: 2, ext: "wav" });
    expect(parsePartName("tesseract-rec-1796600000000-abc12345-p2.m4a")?.ext).toBe("m4a");
    expect(parsePartName("1796600000000-abc12345.wav")).toBeNull();
    // audio-studio's default name (what the 2026-12-12 run left) and the old rescue's pattern.
    expect(isLegacyRecordingName("0d1f2e3a-1b2c-4d5e-8f90-a1b2c3d4e5f6.wav")).toBe(true);
    expect(isLegacyRecordingName("recording_1796600000000_0d1f2e3a-1b2c-4d5e-8f90-a1b2c3d4e5f6.wav")).toBe(true);
    expect(isLegacyRecordingName("0d1f2e3a-1b2c-4d5e-8f90-a1b2c3d4e5f6.m4a")).toBe(false);
    expect(isLegacyRecordingName("1796600000000-abc12345.wav")).toBe(false); // a memo's own WAV
    expect(isLegacyRecordingName("tesseract.db")).toBe(false);
    expect(recordedAtFromName("recording_1796600000000_0d1f2e3a-1b2c-4d5e-8f90-a1b2c3d4e5f6.wav")).toBe(1_796_600_000_000);
    expect(recordedAtFromName("0d1f2e3a-1b2c-4d5e-8f90-a1b2c3d4e5f6.wav")).toBeNull();
  });

  test("v0_37 files no session names are grouped as recordings; named ones are not", () => {
    const state: RecorderState = {
      v: 1,
      active: null,
      pendingDeletes: [{ dir: "work", name: `${partStem("1796600000007-gone", 1)}.wav` }],
      interrupted: [
        {
          id: "1796600000000-s1",
          startedAt: 1,
          parts: [{ wav: `${partStem("1796600000000-s1", 1)}.wav`, m4a: `${partStem("1796600000000-s1", 1)}.m4a`, pid: 7, token: partStem("1796600000000-s1", 1), startedAt: 1, durationMs: 1500 }],
          live: null,
        },
      ],
    };
    const names = [
      `${partStem("1796600000000-s1", 1)}.wav`, // claimed
      `${partStem("1796600000000-s1", 1)}.m4a`, // claimed
      `${partStem("1796600000007-gone", 1)}.wav`, // a delete that failed: never adopted again
      `${partStem("1796600000008-lost", 2)}.wav`,
      `${partStem("1796600000008-lost", 1)}.wav`,
      `${partStem("1796600000008-lost", 1)}.m4a`,
      "0d1f2e3a-1b2c-4d5e-8f90-a1b2c3d4e5f6.wav",
      "9e8d7c6b-1b2c-4d5e-8f90-a1b2c3d4e5f6.m4a",
      "recorder-state.json",
      "tesseract.db",
    ];
    expect(unclaimedFiles(names, state)).toEqual({
      groups: [
        { sessionId: null, wavs: ["0d1f2e3a-1b2c-4d5e-8f90-a1b2c3d4e5f6.wav"] },
        { sessionId: "1796600000008-lost", wavs: [`${partStem("1796600000008-lost", 1)}.wav`, `${partStem("1796600000008-lost", 2)}.wav`] },
      ],
      // SF5: an earlier build's AAC has its own UUID; never paired with a WAV by name.
      strayAac: ["9e8d7c6b-1b2c-4d5e-8f90-a1b2c3d4e5f6.m4a"],
    });
    expect(isLegacyAacName("9e8d7c6b-1b2c-4d5e-8f90-a1b2c3d4e5f6.m4a")).toBe(true);
  });
});

describe("v0_37 how the app ended is written to the log", () => {
  test("v0_45_3 an exit reason has a name", () => {
    expect([exitReasonName(EXIT_REASON.USER_REQUESTED), exitReasonName(EXIT_REASON.CRASH), exitReasonName(99)]).toEqual(["USER_REQUESTED", "CRASH", "REASON_99"]);
  });

  test("v0_37 the native probe is in pipeline-service, wired through, and not in transcribe-cpp", () => {
    const kt = join(MOBILE, "modules/pipeline-service/android/src/main/java/expo/modules/pipelineservice");
    const probeKt = read(join(kt, "DeviceProbe.kt"));
    expect(probeKt.includes("if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) return null")).toBe(true);
    expect(probeKt.includes("am.getHistoricalProcessExitReasons(context.packageName, 0, max.coerceIn(1, 32))")).toBe(true);
    for (const field of ['"pid" to info.pid', '"reason" to info.reason', '"timestamp" to info.timestamp.toDouble()', '"description" to info.description', '"processName" to info.processName']) {
      expect(probeKt.includes(field)).toBe(true);
    }
    expect(probeKt.includes("fun processId(): Int = android.os.Process.myPid()")).toBe(true);
    expect(probeKt.includes('"summary" to info.processStateSummary?.toString(Charsets.UTF_8)')).toBe(true);
    expect(probeKt.includes("am.setProcessStateSummary(bytes)")).toBe(true);
    // v0.45.3: the service that reported a swipe is gone, with the rule it served.
    expect(readdirSync(kt).includes("RecorderTaskWatchService.kt")).toBe(false);
    for (const f of ["android/app/src/main/AndroidManifest.xml", "plugins/withPipelineService.ts"]) expect(read(join(MOBILE, f)).includes("RecorderTaskWatchService")).toBe(false);
    const mod = read(join(kt, "PipelineServiceModule.kt"));
    expect(mod.includes('Function("processId") { DeviceProbe.processId() }')).toBe(true);
    expect(mod.includes('Function("recentExits") { max: Int ->')).toBe(true);
    expect(mod.includes("DeviceProbe.recentExits(context, max)")).toBe(true);
    expect(mod.includes('Function("setRecordingToken") { token: String ->')).toBe(true);
    const index = read(join(MOBILE, "modules/pipeline-service/index.ts"));
    expect(index.includes("typeof native?.recentExits === 'function' ? native.recentExits(max) : null")).toBe(true);
    expect(index.includes("typeof native?.processId === 'function' ? native.processId() : null")).toBe(true);
    const session = read(join(SRC, "lib/recorder-session.ts"));
    expect(session.includes("const exits = readRecentExits(4);")).toBe(true);
    expect(session.includes("const pid = currentProcessId();")).toBe(true);
    expect(session.includes("const tokenSet = setRecordingToken(stem);")).toBe(true);
    expect(session.includes("shareLog(`recorder: ${message}`)")).toBe(true);
    // transcribe-cpp's sources feed its build hash; nothing of this may live there.
    const tc = join(MOBILE, "modules/transcribe-cpp/android/src/main/java");
    const walk = (dir: string): string[] =>
      readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)]));
    for (const f of walk(tc)) expect(read(f).includes("getHistoricalProcessExitReasons")).toBe(false);
  });
});

describe("v0_37 Resume joins the parts into one WAV", () => {
  const fixture = () => new Uint8Array(readFileSync(FIXTURE));

  test("v0_37 two cut-off parts join to 3.0 s: sizes summed, samples in order, stray bytes dropped", () => {
    const a = fixture();
    const b = fixture();
    // The second part's samples differ so the order is visible.
    for (let i = 44; i < b.length; i++) b[i] = (b[i]! + 1) & 0xff;
    const plan = planWavJoin([
      { head: a.subarray(0, 44), size: a.length },
      { head: b.subarray(0, 44), size: b.length },
    ])!;
    expect(plan.dataSize).toBe(96_000);
    expect(plan.riffSize).toBe(96_036);
    expect(plan.durationMs).toBe(3000);
    expect(plan.copies).toEqual([
      { index: 0, offset: 44, length: 48_000 },
      { index: 1, offset: 44, length: 48_000 },
    ]);
    // The header keeps the first part's format, with the summed sizes.
    expect(plan.header.subarray(8, 36)).toEqual(a.subarray(8, 36));

    // Written the way `joinIntoMemo` writes it: header, then each copy, read back from disk.
    const dir = mkdtempSync(join(tmpdir(), "join-"));
    try {
      const pa = join(dir, "a.wav");
      const pb = join(dir, "b.wav");
      writeFileSync(pa, a);
      writeFileSync(pb, b);
      const out = join(dir, "memo.wav");
      const fd = openSync(out, "w");
      writeSync(fd, plan.header);
      for (const copy of plan.copies) {
        const src = openSync([pa, pb][copy.index]!, "r");
        const buf = Buffer.alloc(copy.length);
        expect(readSync(src, buf, 0, copy.length, copy.offset)).toBe(copy.length);
        writeSync(fd, buf);
        closeSync(src);
      }
      closeSync(fd);
      const joined = new Uint8Array(readFileSync(out));
      expect(joined.length).toBe(44 + plan.dataSize);
      expect(wavDurationSeconds(joined.subarray(0, 44), joined.length)).toBeCloseTo(3.0, 3);
      expect(joined.subarray(44, 44 + 48_000)).toEqual(a.subarray(44, 44 + 48_000));
      expect(joined.subarray(44 + 48_000)).toEqual(b.subarray(44, 44 + 48_000));
      // A repair of the joined file finds nothing to change.
      expect(planWavRepair(joined.subarray(0, 44), joined.length)?.needsRepair).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("v0_37 parts that cannot be joined are refused, never half-joined", () => {
    const a = fixture();
    const b = fixture();
    new DataView(b.buffer).setUint32(24, 44_100, true); // another sample rate
    expect(planWavJoin([{ head: a.subarray(0, 44), size: a.length }, { head: b.subarray(0, 44), size: b.length }])).toBeNull();
    const notWav = a.slice();
    notWav.set(new TextEncoder().encode("LIST"), 36);
    expect(planWavJoin([{ head: a.subarray(0, 44), size: a.length }, { head: notWav.subarray(0, 44), size: a.length }])).toBeNull();
    expect(planWavJoin([])).toBeNull();
    // More than a RIFF header can state.
    const huge = { head: a.subarray(0, 44), size: 0xffff_0000 };
    expect(planWavJoin([huge, huge])).toBeNull();
    // One part alone is a valid plan (Finish of a recording cut off once).
    expect(planWavJoin([{ head: a.subarray(0, 44), size: a.length }])?.durationMs).toBe(1500);
  });
});

describe("v0_37 the interrupted recording survives restarts until the user acts", () => {
  test("v0_37 the stored state round-trips; a torn file reads as empty; a foreign name is quarantined", () => {
    const p1 = partStem("1796600000000-s1", 1);
    const p3 = partStem("1796600000000-s1", 3);
    const state: RecorderState = {
      v: 1,
      active: {
        id: "1796600000005-s2",
        startedAt: 5,
        parts: [],
        lastPart: 1,
        live: { wav: `${partStem("1796600000005-s2", 1)}.wav`, m4a: `${partStem("1796600000005-s2", 1)}.m4a`, pid: 99, token: partStem("1796600000005-s2", 1), startedAt: 5 },
      },
      interrupted: [
        {
          id: "1796600000000-s1",
          startedAt: 1,
          parts: [
            { wav: `${p1}.wav`, m4a: `${p1}.m4a`, pid: 7, token: p1, startedAt: 1, durationMs: 42_000 },
            { wav: `${p3}.wav`, m4a: null, pid: 8, token: p3, startedAt: 2, durationMs: 1_500 },
          ],
          live: null,
          interruptedAt: 3,
          finishing: { objectId: "0198c0de-0000-7000-8000-000000000001", attachmentId: "0198c0de-0000-7000-8000-000000000002", keepM4a: false, phase: "pending" },
        },
        {
          id: "1796600000009-lg",
          startedAt: 1,
          parts: [{ wav: "0d1f2e3a-1b2c-4d5e-8f90-a1b2c3d4e5f6.wav", m4a: null, pid: null, token: null, startedAt: 1, legacy: true }],
          live: null,
        },
      ],
      pendingDeletes: [{ dir: "memos", name: "1796600000000-s1.joining.wav" }],
    };
    expect(parseRecorderState(JSON.stringify(state))).toEqual({ state, quarantined: 0 });
    expect(parseRecorderState('{"v":1,"active":{"id":"s2","sta').state).toEqual(EMPTY_RECORDER_STATE);
    expect(parseRecorderState('{"v":2}').state).toEqual(EMPTY_RECORDER_STATE);
    expect(parseRecorderState(null).state).toEqual(EMPTY_RECORDER_STATE);
    // SF6: a part naming a file outside its own session's grammar quarantines the session.
    const bad = (part: object) =>
      parseRecorderState(JSON.stringify({ ...state, interrupted: [{ ...state.interrupted[0]!, parts: [part] }, state.interrupted[1]] }));
    for (const part of [
      { wav: "../memos/x.wav", m4a: null, pid: 1, token: null, startedAt: 1 },
      { wav: "tesseract.db", m4a: null, pid: null, token: null, startedAt: 1, legacy: true },
      { wav: `${partStem("1796600000001-other", 1)}.wav`, m4a: null, pid: 1, token: null, startedAt: 1 },
      { wav: `${p1}.wav`, m4a: "tesseract.db", pid: 1, token: null, startedAt: 1 },
      { wav: "0d1f2e3a-1b2c-4d5e-8f90-a1b2c3d4e5f6.wav", m4a: null, pid: 5, token: null, startedAt: 1, legacy: true },
    ]) {
      const r = bad(part);
      expect([part.wav, r.state.interrupted.length, r.quarantined]).toEqual([part.wav, 1, 1]);
    }
    expect(parseRecorderState(JSON.stringify({ ...state, pendingDeletes: [{ dir: "work", name: "tesseract.db" }] })).state.pendingDeletes).toEqual([]);
    const s1 = state.interrupted[0]!;
    expect(sessionDurationMs({ ...s1, finishing: undefined })).toBe(43_500);
    expect(nextPartIndex(s1)).toBe(4); // never reuses a number
    expect(nextPartIndex({ ...s1, lastPart: 7 })).toBe(8); // nor one given out and discarded
    expect(nextPartIndex(s1, (n) => n === `${partStem(s1.id, 4)}.wav`)).toBe(5); // nor an occupied one
    expect(interruptedLabel(42_000)).toBe("Recording interrupted at 0:42");
  });

  test("v0_37 SF7: a part too long for a RIFF header is never repaired or joined", () => {
    const head = new Uint8Array(readFileSync(FIXTURE)).subarray(0, 44);
    expect(planWavRepair(head, 44 + MAX_WAV_DATA_BYTES)).not.toBeNull();
    expect(planWavRepair(head, 44 + MAX_WAV_DATA_BYTES + 2)).toBeNull();
    expect(planWavRepair(head, 44 + 4 * 1024 ** 3)).toBeNull();
  });

  test("v0_37 the card is with the recorder, built from components/ui, no hex colours", () => {
    const card = read(join(SRC, "components/capture/interrupted-recording-card.tsx"));
    expect(card.match(/#[0-9a-fA-F]{3,8}\b/g)).toBeNull();
    for (const label of ['label="Resume"', 'label="Finish"', "'Tap again to discard' : 'Discard'"]) {
      expect(card.includes(label)).toBe(true);
    }
    expect(card.includes("from '@/components/ui/button'")).toBe(true);
    const bar = read(join(SRC, "components/capture/capture-host.tsx"));
    expect(bar.includes("<InterruptedRecordingCard")).toBe(true);
    expect(bar.includes("begin(() => recorder.resumeInterrupted(r.id))")).toBe(true);
    expect(bar.includes("saveMemo(memo.localAudioPath, memo.wavPath, memo.durationMs, memo.recordedAt, {")).toBe(true);
    expect(bar.includes("canResume={r.canResume}")).toBe(true);
  });

  // Review of 2026-12-09, S3: the desktop names the stored file from the upload's content type
  // and decodes by that extension, so a memo whose audio is its WAV must go up as audio/wav.
  test("v0_37 a WAV-only memo is uploaded as audio/wav; the AAC copy keeps audio/m4a", () => {
    expect(audioMimeForPath("file:///data/user/0/app/files/memos/0198.wav")).toBe("audio/wav");
    expect(audioMimeForPath("file:///x/memos/0198.WAV")).toBe("audio/wav");
    expect(audioMimeForPath("file:///x/memos/0198.m4a")).toBe("audio/m4a");
    const stream = read(join(SRC, "hooks/use-capture.ts"));
    expect(stream.includes("mimeType: audioMimeForPath(localAudioPath),")).toBe(true);
    expect(stream.includes("mimeType: 'audio/m4a'")).toBe(false);
  });
});
