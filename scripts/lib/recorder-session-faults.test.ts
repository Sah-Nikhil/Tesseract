// v0.37 fix round 1 (ADR-0058, 2026-12-12; review tmp/recorder-interrupt/REVIEW-codex.md) —
// the interrupted-recording file work, run for real.
//
// `apps/mobile/src/lib/recorder-session.ts` is the production code that moves, joins and
// deletes recordings. It imports expo-file-system and two native modules, which cannot load
// here, so this file swaps them for an in-memory files dir (`MemFs`) with fault injection
// (a failed open, write, delete or state write) and a fake exit-record probe, then drives the
// real functions through each reviewer scenario: kills between steps ("restart" = forgetting
// what the process held in memory, then `settleRecorder` again), failed writes, failed
// deletes, and every exit-record shape. A finished recording is written by the app's real `saveMemo`
// into the phone's database (SQLite, every migration). The WAVs are the real fixture
// `fixtures/crashed-recording.wav` (audio-studio's layout, sizes 0, 1.5 s of 16 kHz PCM16).

import { beforeEach, describe, expect, mock, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";


import { MOBILE, openPhone, stubNativeModules, type Phone } from "./phone-db.testkit";

const FIXTURE = new Uint8Array(readFileSync(join(import.meta.dir, "fixtures", "crashed-recording.wav")));
const PKG = "com.v3sper.tesseract.test";
const FILES = "/files";

// ---------------------------------------------------------------------------------------------
// An in-memory expo-file-system

const store = new Map<string, Uint8Array>();
const mtimes = new Map<string, number>();
/** A file's reported size, when a test needs one too large to hold (SF7). */
const sizes = new Map<string, number>();
const dirs = new Set<string>([FILES]);
const faults = {
  open: new Set<string>(),
  read: new Set<string>(),
  /** Reads that still work before `read` starts refusing. */
  readsLeft: new Map<string, number>(),
  write: new Set<string>(),
  handleWrite: new Set<string>(),
  delete: new Set<string>(),
};

function norm(p: string): string {
  return p.replace(/^file:\/\//, "");
}

function pathOf(parts: unknown[]): string {
  const segs = parts.map((p) => (typeof p === "string" ? norm(p) : (p as { path: string }).path));
  return segs.join("/").replace(/\/+/g, "/");
}

class MemFile {
  path: string;
  constructor(...parts: unknown[]) {
    this.path = pathOf(parts);
  }
  get uri() {
    return `file://${this.path}`;
  }
  get name() {
    return this.path.slice(this.path.lastIndexOf("/") + 1);
  }
  get extension() {
    const n = this.name;
    return n.includes(".") ? n.slice(n.lastIndexOf(".")) : "";
  }
  get exists() {
    return store.has(this.path);
  }
  get size() {
    return sizes.get(this.path) ?? store.get(this.path)?.length ?? 0;
  }
  get lastModified() {
    return mtimes.get(this.path) ?? null;
  }
  textSync() {
    const left = faults.readsLeft.get(this.path) ?? 0;
    if (left > 0) faults.readsLeft.set(this.path, left - 1);
    else if (faults.read.has(this.path)) throw new Error(`read refused: ${this.path}`);
    if (!this.exists) throw new Error("missing");
    return new TextDecoder().decode(store.get(this.path)!);
  }
  write(content: string | Uint8Array) {
    if (faults.write.has(this.path)) throw new Error(`write refused: ${this.path}`);
    store.set(this.path, typeof content === "string" ? new TextEncoder().encode(content) : content.slice());
    mtimes.set(this.path, Date.now());
  }
  delete() {
    if (faults.delete.has(this.path)) throw new Error(`delete refused: ${this.path}`);
    if (!store.delete(this.path)) throw new Error("missing");
  }
  create() {
    if (this.exists) throw new Error("exists");
    store.set(this.path, new Uint8Array(0));
  }
  async move(dest: MemFile) {
    if (dest.exists) throw new Error("Destination already exists");
    if (!this.exists) throw new Error("Source missing");
    store.set(dest.path, store.get(this.path)!);
    mtimes.set(dest.path, mtimes.get(this.path) ?? Date.now());
    store.delete(this.path);
  }
  open() {
    if (faults.open.has(this.path)) throw new Error(`open refused: ${this.path}`);
    if (!this.exists) throw new Error("missing");
    const path = this.path;
    let offset = 0;
    return {
      get offset() {
        return offset;
      },
      set offset(v: number) {
        offset = v;
      },
      readBytes(n: number) {
        const b = store.get(path)!;
        const out = b.slice(offset, offset + n);
        offset += out.length;
        return out;
      },
      writeBytes(bytes: Uint8Array) {
        if (faults.handleWrite.has(path)) throw new Error(`no space: ${path}`);
        const b = store.get(path)!;
        const end = Math.max(b.length, offset + bytes.length);
        const next = new Uint8Array(end);
        next.set(b);
        next.set(bytes, offset);
        store.set(path, next);
        offset += bytes.length;
      },
      close() {},
    };
  }
}

class MemDirectory {
  path: string;
  constructor(...parts: unknown[]) {
    this.path = pathOf(parts);
  }
  get exists() {
    return dirs.has(this.path);
  }
  create() {
    dirs.add(this.path);
  }
  list() {
    const out: unknown[] = [];
    for (const p of store.keys()) if (p.slice(0, p.lastIndexOf("/")) === this.path) out.push(new MemFile(p));
    return out;
  }
}

// ---------------------------------------------------------------------------------------------
// Native modules

const native = {
  pid: 5000 as number | null,
  exits: [] as unknown[] | null,
  tokens: [] as string[],
};
const logs: string[] = [];

let phone: Phone;
stubNativeModules(() => phone.db);
mock.module("expo-file-system", () => ({ File: MemFile, Directory: MemDirectory, Paths: { document: new MemDirectory(FILES) } }));
mock.module("@modules/share-intent", () => ({ shareLog: (m: string) => logs.push(m), pickFilesIntoSpool: async () => null }));
mock.module("@modules/pipeline-service", () => ({
  currentProcessId: () => native.pid,
  readHardwareProfile: () => ({ packageName: PKG }),
  readRecentExits: () => native.exits,
  setRecordingToken: (t: string) => {
    native.tokens.push(t);
    return true;
  },
}));

// What `useCapture` needs besides the database: React, the screens it refreshes and the work it starts.
let transcribes: "phone" | "desktop" = "phone";
mock.module("@react-native-async-storage/async-storage", () => ({
  default: { getItem: async () => null, setItem: async () => {}, removeItem: async () => {} },
}));
mock.module("react", () => ({ useCallback: (fn: unknown) => fn, useEffect: () => {}, useSyncExternalStore: () => undefined }));
mock.module("@tanstack/react-query", () => ({ useQueryClient: () => ({ invalidateQueries: async () => {} }) }));
for (const [file, stub] of Object.entries({
  "ai/pipeline": { runPipelineQueue: async () => {} },
  "api/sync": { runSync: async () => {} },
  "hooks/use-sync-status": { SYNC_STATUS_QUERY_KEY: [] },
  "hooks/use-refresh-local-lists": { refreshLocalLists: () => {} },
  "lib/home-day": { showTodayOnHome: () => {} },
  "lib/share-drain": { drainNewShareEntries: async () => {} },
  "lib/toast": { showToast: () => {} },
  "lib/transcription-mode-store": { currentTranscriptionMode: async () => transcribes },
})) {
  mock.module(join(MOBILE, `${file}.ts`), () => stub);
}

// By a computed path: the scripts typecheck (tsconfig.scripts.json) has no `@/` aliases, and
// following this import would type-check the app's module graph from here. Bun resolves the
// aliases at run time from the app's tsconfig.
const SESSION_MODULE = join(MOBILE, "lib", "recorder-session.ts");
type Card = { id: string; durationMs: number; canResume: boolean };
type Memo = { objectId: string; attachmentId: string; localAudioPath: string; wavPath: string; durationMs: number; recordedAt: number };
/** The part of `recorder-session.ts` these tests drive (typed here, see above). */
interface RecorderSessionModule {
  settleRecorder(nativeClosed: () => boolean): Promise<{ cards: Card[]; replay: string[] }>;
  beginRecording(resumeId: string | null, freshId: string, nativeClosed: boolean): Promise<{ session: { id: string }; stem: string } | null>;
  dropActive(): Promise<"dropped" | "kept-earlier">;
  parkActive(opts: { verifyShort: boolean }, rec?: { fileUri: string } | null): Promise<"parked" | "dropped" | "none">;
  startFinishStopped(rec: { fileUri: string; compressedUri: string | null }, fallbackId: string): Promise<string>;
  startFinishInterrupted(id: string): Promise<string | null>;
  placeFinishing(id: string): Promise<Memo>;
  ackFinishing(id: string): Promise<void>;
  releaseInFlight(id: string): void;
  discardInterrupted(id: string, captureExists: (objectId: string) => Promise<boolean>): Promise<void>;
  listInterrupted(): Card[];
  recordingsLeft(): "none" | "some" | "unknown";
}
const S = (await import(SESSION_MODULE)) as RecorderSessionModule;
const { useCapture } = (await import(join(MOBILE, "hooks", "use-capture.ts"))) as {
  useCapture: () => { saveMemo: (audio: string, wav: string, ms: number, at: number, ids: Pick<Memo, "objectId" | "attachmentId">) => Promise<void> };
};
const { saveMemo } = useCapture();
const { partStem, EXIT_REASON } = await import("../../apps/mobile/src/lib/recording-interrupt");

// ---------------------------------------------------------------------------------------------
// Helpers

const STATE = `${FILES}/recorder-state.json`;
const SPARE = `${FILES}/recorder-state.spare.json`;
const MEMOS = `${FILES}/memos`;
let seq = 0;

function freshId(): string {
  seq++;
  return `17966000000${String(seq).padStart(2, "0")}-t${seq}`;
}

function put(path: string, bytes: Uint8Array, mtime = Date.now()) {
  store.set(path, bytes.slice());
  mtimes.set(path, mtime);
}

/** A cut-off part: the fixture (sizes 0) or a truncated copy of it. */
function wav(ms = 1500): Uint8Array {
  return FIXTURE.slice(0, 44 + Math.round((ms / 1000) * 32_000));
}

function dataSizeOf(path: string): number {
  const b = store.get(path)!;
  return new DataView(b.buffer, b.byteOffset, b.byteLength).getUint32(40, true);
}

function state(): any {
  return store.has(STATE) ? JSON.parse(new TextDecoder().decode(store.get(STATE)!)) : null;
}

function writeState(s: unknown) {
  put(STATE, new TextEncoder().encode(JSON.stringify(s)));
}

const closed = () => true;

function exitRec(over: Partial<Record<string, unknown>>) {
  return { pid: 4242, reason: EXIT_REASON.CRASH, status: 0, importance: 100, timestamp: Date.now(), description: null, processName: PKG, summary: null, ...over };
}

/** Start a recording through the real `beginRecording` as an earlier process (pid 4242), with
 *  `ms` of audio on disk; then "restart" as pid 5000. */
async function recordAndDie(ms = 1500, resumeId: string | null = null) {
  native.pid = 4242;
  const begun = (await S.beginRecording(resumeId, freshId(), true))!;
  put(`${FILES}/${begun.stem}.wav`, wav(ms));
  put(`${FILES}/${begun.stem}.m4a`, new Uint8Array([0, 0, 0, 8, 0x66, 0x74, 0x79, 0x70]));
  native.pid = 5000;
  return begun;
}

/** What `capture-host.tsx` gives the recorder as `onMemo`. */
const writeRows = (memo: Memo) => saveMemo(memo.localAudioPath, memo.wavPath, memo.durationMs, memo.recordedAt, memo);

/** A finished delivery, as the hook does it: place, write the memo's rows, ack. */
async function deliver(id: string) {
  const memo = await S.placeFinishing(id);
  await writeRows(memo);
  await S.ackFinishing(id);
  return memo;
}

beforeEach(async () => {
  store.clear();
  mtimes.clear();
  sizes.clear();
  dirs.clear();
  dirs.add(FILES);
  for (const f of Object.values(faults)) f.clear();
  native.pid = 5000;
  native.exits = [];
  native.tokens = [];
  logs.length = 0;
  transcribes = "phone";
  phone = await openPhone();
});

// ---------------------------------------------------------------------------------------------

describe("v0_37 a recording the app ended in is kept", () => {
  test("v0_45_3 a swipe or a force-stop keeps it too, and Finish makes the whole memo", async () => {
    for (const description of ["remove task", "stop com.v3sper.tesseract.test due to from pid 12345"]) {
      store.clear();
      const begun = await recordAndDie();
      native.exits = [exitRec({ reason: EXIT_REASON.USER_REQUESTED, description, summary: begun.stem })];
      const { cards } = await S.settleRecorder(closed);
      expect(cards.map((c) => [c.id, c.durationMs, c.canResume])).toEqual([[begun.session.id, 1500, true]]);
      await S.startFinishInterrupted(begun.session.id);
      expect((await deliver(begun.session.id)).durationMs).toBe(1500);
      expect(dataSizeOf(`${MEMOS}/${begun.session.id}.wav`)).toBe(48_000);
    }
  });

  test("v0_37 a package update, component change, user stop or unknown wording keeps the card", async () => {
    const cases = [
      { reason: EXIT_REASON.USER_REQUESTED, description: "stop com.v3sper.tesseract.test due to pkg changed" },
      { reason: EXIT_REASON.USER_REQUESTED, description: "stop com.v3sper.tesseract.test due to installPackageLI" },
      { reason: EXIT_REASON.USER_REQUESTED, description: "change component state" },
      { reason: EXIT_REASON.USER_REQUESTED, description: null },
      { reason: EXIT_REASON.USER_STOPPED, description: "stop user 10" },
      { reason: EXIT_REASON.OTHER, description: "remove task" },
      { reason: EXIT_REASON.CRASH, description: "crash" },
    ];
    for (const c of cases) {
      store.clear();
      const begun = await recordAndDie();
      native.exits = [exitRec({ ...c, summary: begun.stem })];
      const { cards } = await S.settleRecorder(closed);
      expect([c.description, cards.length]).toEqual([c.description, 1]);
      expect(store.has(`${FILES}/${begun.stem}.wav`)).toBe(true);
      expect(dataSizeOf(`${FILES}/${begun.stem}.wav`)).toBe(48_000);
    }
  });

  test("v0_37 a later process that reused the pid never decides (B2: crash, then a swipe of pid 41's successor)", async () => {
    const begun = await recordAndDie();
    native.exits = [
      // The successor reusing the pid was swiped; it was not recording this part.
      exitRec({ timestamp: Date.now() + 60_000, reason: EXIT_REASON.USER_REQUESTED, description: "remove task", summary: "idle" }),
      exitRec({ timestamp: Date.now() + 1_000, reason: EXIT_REASON.CRASH, summary: begun.stem }),
    ];
    const { cards } = await S.settleRecorder(closed);
    expect(cards.length).toBe(1);
    // Another process name, or no token at all, does not count either.
    store.delete(STATE);
    const again = await recordAndDie();
    native.exits = [
      exitRec({ reason: EXIT_REASON.USER_REQUESTED, description: "remove task", summary: again.stem, processName: `${PKG}:service` }),
      exitRec({ reason: EXIT_REASON.USER_REQUESTED, description: "remove task", summary: null }),
    ];
    expect((await S.settleRecorder(closed)).cards.some((c) => c.id === again.session.id)).toBe(true);
  });

  // Device run 2026-12-21: Android keeps a crashed process alive behind its dialog and writes a
  // second record, without the token, when the dialog ends. The crash handler has closed the
  // recorder by then: the header is complete, but for a last chunk written after it.
  test("v0_37_2 a crash whose recorder was closed keeps the card at the file's full length", async () => {
    const begun = await recordAndDie();
    const path = `${FILES}/${begun.stem}.wav`;
    const closedAt = 47_360;
    const bytes = store.get(path)!;
    new DataView(bytes.buffer).setUint32(4, 36 + closedAt, true);
    new DataView(bytes.buffer).setUint32(40, closedAt, true);
    const at = Date.now() + 1_000;
    native.exits = [
      // However the dialog ends: "Close app", its timeout, or a force-stop from App info.
      exitRec({ timestamp: at + 300_000, reason: EXIT_REASON.USER_REQUESTED, description: `stop ${PKG} due to from pid 22010` }),
      exitRec({ timestamp: at, reason: EXIT_REASON.CRASH, description: "crash", summary: begun.stem }),
    ];
    const { cards } = await S.settleRecorder(closed);
    expect(cards).toEqual([{ id: begun.session.id, durationMs: 1500, canResume: true }]);
    expect(dataSizeOf(path)).toBe(48_000);
  });

  test("v0_37 an earlier build's WAV is kept as a card even next to a user exit (B3)", async () => {
    const legacy = "0d1f2e3a-1b2c-4d5e-8f90-a1b2c3d4e5f6.wav";
    const now = Date.now();
    put(`${FILES}/${legacy}`, wav(), now);
    native.exits = [exitRec({ pid: 1, reason: EXIT_REASON.USER_REQUESTED, description: "remove task", timestamp: now + 20 })];
    const { cards } = await S.settleRecorder(closed);
    expect(cards.length).toBe(1);
    expect(store.has(`${FILES}/${legacy}`)).toBe(true);
  });
});

describe("v0_37 fix round 1: Finish survives a kill at every step (B4)", () => {
  test("v0_37 one part moved, killed before the rows: the next launch replays with the same ids", async () => {
    const begun = await recordAndDie();
    native.exits = [];
    const { cards } = await S.settleRecorder(closed);
    const id = cards[0]!.id;
    await S.startFinishInterrupted(id);
    const placed = await S.placeFinishing(id);
    expect(store.has(`${MEMOS}/${id}.wav`)).toBe(true);
    // Killed here: no rows, no ack. Restart.
    S.releaseInFlight(id);
    const after = await S.settleRecorder(closed);
    expect(after.replay).toEqual([id]);
    expect(after.cards.map((c) => c.id)).toEqual([id]);
    expect(after.cards[0]!.canResume).toBe(false);
    const memo = await deliver(id);
    expect([memo.objectId, memo.attachmentId]).toEqual([placed.objectId, placed.attachmentId]);
    expect(memo.durationMs).toBe(1500);
    expect(state()).toBeNull();
    expect(store.has(`${FILES}/${begun.stem}.m4a`)).toBe(false);
    expect(store.has(`${MEMOS}/${id}.wav`)).toBe(true);
  });

  test("v0_37 a normal stop killed after its WAV moved keeps its finalised AAC (B4, normal stop)", async () => {
    const id = freshId();
    const begun = (await S.beginRecording(null, id, true))!;
    put(`${FILES}/${begun.stem}.wav`, repaired(wav()));
    put(`${FILES}/${begun.stem}.m4a`, new Uint8Array([1, 2, 3, 4]));
    await S.startFinishStopped({ fileUri: `file://${FILES}/${begun.stem}.wav`, compressedUri: `file://${FILES}/${begun.stem}.m4a` }, id);
    // Killed after the WAV move only.
    await new MemFile(`${FILES}/${begun.stem}.wav`).move(new MemFile(`${MEMOS}/${id}.wav`));
    S.releaseInFlight(id);
    const after = await S.settleRecorder(closed);
    expect(after.replay).toEqual([id]);
    expect(store.has(`${FILES}/${begun.stem}.m4a`)).toBe(true);
    const memo = await deliver(id);
    expect(memo.localAudioPath).toBe(`file://${MEMOS}/${id}.m4a`);
    expect(store.has(`${MEMOS}/${id}.m4a`)).toBe(true);
    expect(state()).toBeNull();
  });

  test("v0_37 a joined finish killed during cleanup does not collide with itself on retry", async () => {
    const first = await recordAndDie();
    await S.settleRecorder(closed);
    const id = first.session.id;
    await recordAndDie(1500, id); // Resume, then killed again
    await S.settleRecorder(closed);
    await S.startFinishInterrupted(id);
    await S.placeFinishing(id);
    // Cleanup dies part-way: the second part's delete fails.
    faults.delete.add(`${FILES}/${partStem(id, 2)}.wav`);
    await S.ackFinishing(id);
    expect(state().interrupted).toEqual([]);
    expect(state().pendingDeletes).toEqual([{ dir: "work", name: `${partStem(id, 2)}.wav` }]);
    faults.delete.clear();
    const after = await S.settleRecorder(closed);
    expect(after.cards).toEqual([]); // never adopted again
    expect(store.has(`${FILES}/${partStem(id, 2)}.wav`)).toBe(false);
    expect(dataSizeOf(`${MEMOS}/${id}.wav`)).toBe(96_000);
  });
});

describe("a finished recording becomes one memo in the database", () => {
  const memos = () =>
    phone.all(
      "SELECT o.id, o.type, o.created_at, o.duration_ms, o.needs_push, o.pending_pipeline, o.transcript_by, o.wav_path, " +
        "a.id AS file, a.local_path, a.needs_push AS file_waits FROM objects o LEFT JOIN attachments a ON a.object_id = o.id",
    );
  const failFileRow = () => {
    phone.hooks.before = (sql) => {
      if (sql.startsWith("INSERT INTO attachments")) throw new Error("disk full");
    };
  };

  test("when its file can't be recorded, the next launch completes the same memo", async () => {
    const begun = await recordAndDie();
    await S.settleRecorder(closed);
    const id = begun.session.id;
    await S.startFinishInterrupted(id);
    const ids = state().interrupted[0].finishing;
    failFileRow();
    await expect(deliver(id)).rejects.toThrow("disk full");
    const audio = `file://${MEMOS}/${id}.wav`;
    expect(memos()).toMatchObject([{ id: ids.objectId, file: null }]);
    expect(store.has(`${MEMOS}/${id}.wav`)).toBe(true);

    phone.hooks.before = undefined;
    S.releaseInFlight(id);
    expect((await S.settleRecorder(closed)).replay).toEqual([id]);
    const memo = await deliver(id);
    expect(memos()).toEqual([
      {
        id: ids.objectId,
        type: "voice_memo",
        created_at: memo.recordedAt,
        duration_ms: 1500,
        needs_push: 1,
        pending_pipeline: "transcribe",
        transcript_by: null,
        wav_path: audio,
        file: ids.attachmentId,
        local_path: audio,
        file_waits: 1,
      },
    ]);
    expect(dataSizeOf(`${MEMOS}/${id}.wav`)).toBe(48_000);
    expect(state()).toBeNull();
  });

  test("killed after its rows were written, the replay adds nothing", async () => {
    const begun = await recordAndDie();
    await S.settleRecorder(closed);
    const id = begun.session.id;
    await S.startFinishInterrupted(id);
    await writeRows(await S.placeFinishing(id));
    const before = memos();
    S.releaseInFlight(id);
    expect((await S.settleRecorder(closed)).replay).toEqual([id]);
    await deliver(id);
    expect(before).toHaveLength(1);
    expect(memos()).toEqual(before);
  });

  test("when the desktop transcribes, the raw WAV goes only once the kept copy is recorded", async () => {
    transcribes = "desktop";
    const id = freshId();
    const begun = (await S.beginRecording(null, id, true))!;
    put(`${FILES}/${begun.stem}.wav`, repaired(wav()));
    put(`${FILES}/${begun.stem}.m4a`, new Uint8Array([1, 2, 3, 4]));
    await S.startFinishStopped({ fileUri: `file://${FILES}/${begun.stem}.wav`, compressedUri: `file://${FILES}/${begun.stem}.m4a` }, id);
    const kept = () => [store.has(`${MEMOS}/${id}.wav`), store.has(`${MEMOS}/${id}.m4a`)];

    failFileRow();
    await expect(deliver(id)).rejects.toThrow("disk full");
    expect(kept()).toEqual([true, true]);

    phone.hooks.before = undefined;
    await deliver(id);
    expect(kept()).toEqual([false, true]);
    expect(memos()).toMatchObject([
      { transcript_by: "desktop_pending", pending_pipeline: null, wav_path: null, local_path: `file://${MEMOS}/${id}.m4a`, needs_push: 1, file_waits: 1 },
    ]);
  });
});

describe("v0_37 fix round 1: a failed state write stops the operation (B5)", () => {
  test("v0_37 Resume does not start when the write fails; part one keeps its card", async () => {
    const first = await recordAndDie();
    await S.settleRecorder(closed);
    const before = state();
    faults.write.add(STATE);
    native.tokens = [];
    await expect(S.beginRecording(first.session.id, freshId(), true)).rejects.toThrow();
    faults.write.clear();
    expect(state()).toEqual(before);
    expect(native.tokens).toEqual([]);
    expect(S.listInterrupted().map((c) => c.id)).toEqual([first.session.id]);
  });

  test("v0_37 a stop whose finishing record cannot be written moves nothing", async () => {
    const id = freshId();
    const begun = (await S.beginRecording(null, id, true))!;
    put(`${FILES}/${begun.stem}.wav`, repaired(wav()));
    faults.write.add(STATE);
    await expect(S.startFinishStopped({ fileUri: `file://${FILES}/${begun.stem}.wav`, compressedUri: null }, id)).rejects.toThrow();
    faults.write.clear();
    expect(store.has(`${FILES}/${begun.stem}.wav`)).toBe(true);
    expect(state().active.id).toBe(id);
  });
});

describe("v0_37 fix round 1: an unknown recorder status counts as live (B6, B7)", () => {
  test("v0_37 settle under an unreadable status touches nothing", async () => {
    native.pid = 5000;
    const begun = (await S.beginRecording(null, freshId(), true))!;
    put(`${FILES}/${begun.stem}.wav`, wav(500)); // would be dropped as too short if settled
    const before = new Map(store);
    const r = await S.settleRecorder(() => false);
    expect(r).toEqual({ cards: [], replay: [] });
    expect(store).toEqual(before);
    await expect(S.beginRecording(null, freshId(), false)).rejects.toThrow("still open");
  });

  test("v0_37 a stop with no result keeps the persisted part (never deleted by its name)", async () => {
    const begun = (await S.beginRecording(null, freshId(), true))!;
    put(`${FILES}/${begun.stem}.wav`, wav(500));
    expect(await S.parkActive({ verifyShort: false })).toBe("parked");
    expect(store.has(`${FILES}/${begun.stem}.wav`)).toBe(true);
    // Reported short: deleted only when its own header agrees.
    store.delete(STATE);
    const b2 = (await S.beginRecording(null, freshId(), true))!;
    put(`${FILES}/${b2.stem}.wav`, wav(1500));
    expect(await S.parkActive({ verifyShort: true })).toBe("parked");
    expect(store.has(`${FILES}/${b2.stem}.wav`)).toBe(true);
    store.delete(STATE);
    const b3 = (await S.beginRecording(null, freshId(), true))!;
    put(`${FILES}/${b3.stem}.wav`, wav(400));
    expect(await S.parkActive({ verifyShort: true })).toBe("dropped");
    expect(store.has(`${FILES}/${b3.stem}.wav`)).toBe(false);
  });
});

/** A WAV whose header was finalised by audio-studio's stop. */
function repaired(b: Uint8Array): Uint8Array {
  const out = b.slice();
  const v = new DataView(out.buffer);
  v.setUint32(4, 36 + (out.length - 44 - ((out.length - 44) % 2)), true);
  v.setUint32(40, out.length - 44 - ((out.length - 44) % 2), true);
  return out;
}

describe("v0_37 fix round 1: should-fix 1–7", () => {
  test("v0_45_3 a swipe while resuming, which ends no process, keeps both parts", async () => {
    const first = await recordAndDie();
    await S.settleRecorder(closed);
    const id = first.session.id;
    // Resumed in this process (pid 5000), then swiped: audio-studio stopped it, the process lived.
    const begun = (await S.beginRecording(id, freshId(), true))!;
    const t = Date.now();
    put(`${FILES}/${begun.stem}.wav`, repaired(wav()), t);
    const { cards } = await S.settleRecorder(closed);
    expect(cards.map((c) => [c.id, c.durationMs])).toEqual([[id, 3000]]);
    expect(store.has(`${FILES}/${begun.stem}.wav`)).toBe(true);
  });

  test("v0_37 SF2 a header repair that failed at settle is redone before Finish moves it", async () => {
    const begun = await recordAndDie();
    faults.open.add(`${FILES}/${begun.stem}.wav`);
    const { cards } = await S.settleRecorder(closed);
    expect(cards[0]!.durationMs).toBe(0);
    faults.open.clear();
    await S.startFinishInterrupted(cards[0]!.id);
    const memo = await deliver(cards[0]!.id);
    expect(memo.durationMs).toBe(1500);
    expect(dataSizeOf(`${MEMOS}/${cards[0]!.id}.wav`)).toBe(48_000);
  });

  test("v0_37 SF3 a failed delete is remembered, never adopted again, and its stem is not reused", async () => {
    const first = await recordAndDie();
    await S.settleRecorder(closed);
    const id = first.session.id;
    const b2 = (await S.beginRecording(id, freshId(), true))!;
    put(`${FILES}/${b2.stem}.wav`, repaired(wav()));
    faults.delete.add(`${FILES}/${b2.stem}.wav`);
    expect(await S.dropActive()).toBe("kept-earlier");
    expect(state().pendingDeletes).toContainEqual({ dir: "work", name: `${b2.stem}.wav` });
    const r = await S.settleRecorder(closed); // delete still failing
    expect(r.cards.map((c) => c.durationMs)).toEqual([1500]);
    const b3 = (await S.beginRecording(id, freshId(), true))!;
    expect(b3.stem).not.toBe(b2.stem);
  });

  test("v0_37 SF4 a join that fails leaves no partial copy, and Discard removes every file", async () => {
    const first = await recordAndDie();
    await S.settleRecorder(closed);
    const id = first.session.id;
    await recordAndDie(1500, id);
    await S.settleRecorder(closed);
    await S.startFinishInterrupted(id);
    faults.handleWrite.add(`${MEMOS}/${id}.joining.wav`);
    await expect(S.placeFinishing(id)).rejects.toThrow("no space");
    S.releaseInFlight(id);
    expect(store.has(`${MEMOS}/${id}.joining.wav`)).toBe(false);
    faults.handleWrite.clear();
    // A temp left by a kill mid-copy is cleaned by the next settle; Discard takes everything.
    put(`${MEMOS}/${id}.joining.wav`, new Uint8Array(100));
    await S.settleRecorder(closed);
    expect(store.has(`${MEMOS}/${id}.joining.wav`)).toBe(false);
    await S.discardInterrupted(id, async () => false);
    expect([...store.keys()].filter((k) => k.includes(id))).toEqual([]);
  });

  test("v0_37 SF5 an earlier build's AAC is never paired with a WAV by name", async () => {
    const legacyWav = "0d1f2e3a-1b2c-4d5e-8f90-a1b2c3d4e5f6.wav";
    const sameStemAac = "0d1f2e3a-1b2c-4d5e-8f90-a1b2c3d4e5f6.m4a";
    const otherAac = "9e8d7c6b-1b2c-4d5e-8f90-a1b2c3d4e5f6.m4a";
    put(`${FILES}/${legacyWav}`, wav());
    put(`${FILES}/${sameStemAac}`, new Uint8Array(10));
    put(`${FILES}/${otherAac}`, new Uint8Array(10));
    const { cards } = await S.settleRecorder(closed);
    await S.discardInterrupted(cards[0]!.id, async () => false);
    expect(store.has(`${FILES}/${legacyWav}`)).toBe(false);
    expect(store.has(`${FILES}/${sameStemAac}`)).toBe(true);
    expect(store.has(`${FILES}/${otherAac}`)).toBe(true);
    expect(logs.some((l) => l.includes("AAC left alone"))).toBe(true);
  });

  test("v0_37 SF6 a corrupt manifest cannot name an unrelated file", async () => {
    put(`${FILES}/tesseract.db`, new Uint8Array([1]));
    put(`${FILES}/${partStem("1796600000001-other", 1)}.wav`, wav());
    const id = "1796600000002-mine";
    writeState({
      v: 1,
      active: null,
      pendingDeletes: [{ dir: "work", name: "tesseract.db" }],
      interrupted: [
        { id, startedAt: 1, live: null, parts: [{ wav: "tesseract.db", m4a: null, pid: null, token: null, startedAt: 1, legacy: true }] },
        { id: "1796600000003-x", startedAt: 1, live: null, parts: [{ wav: `${partStem("1796600000001-other", 1)}.wav`, m4a: null, pid: 1, token: null, startedAt: 1 }] },
      ],
    });
    const { cards } = await S.settleRecorder(closed);
    await S.discardInterrupted(id, async () => false);
    expect(store.has(`${FILES}/tesseract.db`)).toBe(true);
    // The other session's real audio is recovered by name, under its own id.
    expect(cards.map((c) => c.id)).toEqual(["1796600000001-other"]);
    expect(logs.some((l) => l.includes("quarantined"))).toBe(true);
  });

  test("v0_37 SF7 a part too long for a RIFF header is kept untouched and Finish refuses", async () => {
    const begun = await recordAndDie();
    // A 4 GiB part: only its length matters to the header rule, so the store reports it.
    const path = `${FILES}/${begun.stem}.wav`;
    sizes.set(path, 44 + 4 * 1024 ** 3);
    const { cards } = await S.settleRecorder(closed);
    expect(dataSizeOf(path)).toBe(0);
    await S.startFinishInterrupted(cards[0]!.id);
    await expect(S.placeFinishing(cards[0]!.id)).rejects.toThrow("can't be read");
    expect(store.has(path)).toBe(true);
  });
});

describe("v0_40 one interrupted recording at a time, and no new one beside it", () => {
  const refused = "Resume, finish or discard the interrupted recording first.";

  test("v0_40 a new recording is refused while one waits, and nothing changes", async () => {
    const first = await recordAndDie();
    await S.settleRecorder(closed);
    const before = new Map(store);
    native.tokens = [];
    await expect(S.beginRecording(null, freshId(), true)).rejects.toThrow(refused);
    expect(native.tokens).toEqual([]);
    expect(store).toEqual(before);
    expect(S.listInterrupted().map((c) => c.id)).toEqual([first.session.id]);
  });

  test("v0_40 also one found only at that tap: it gets its card instead of a second recording", async () => {
    const first = await recordAndDie(); // killed; no settle has run since
    await expect(S.beginRecording(null, freshId(), true)).rejects.toThrow(refused);
    expect(state().active).toBeNull();
    expect(S.listInterrupted().map((c) => c.id)).toEqual([first.session.id]);
    expect(store.has(`${FILES}/${first.stem}.wav`)).toBe(true);
  });

  test("v0_40 Resume, Finish and Discard each open the way again", async () => {
    const resumed = await recordAndDie();
    await S.settleRecorder(closed);
    expect((await S.beginRecording(resumed.session.id, freshId(), true))!.session.id).toBe(resumed.session.id);

    store.clear();
    const finished = await recordAndDie();
    await S.settleRecorder(closed);
    await S.startFinishInterrupted(finished.session.id);
    // Being saved: decided already.
    await deliver(finished.session.id);
    expect(await S.beginRecording(null, freshId(), true)).not.toBeNull();

    store.clear();
    const discarded = await recordAndDie();
    await S.settleRecorder(closed);
    await S.discardInterrupted(discarded.session.id, async () => false);
    expect(await S.beginRecording(null, freshId(), true)).not.toBeNull();
  });

  test("v0_40 one that Finish cannot save keeps its card and its audio, and frees the mic", async () => {
    const path = `${FILES}/${crypto.randomUUID()}.wav`;
    const broken = await recordAndDie();
    await S.settleRecorder(closed);
    const file = `${FILES}/${broken.stem}.wav`;
    put(file, new Uint8Array(9_000).fill(7), 9_000);
    await S.startFinishInterrupted(broken.session.id);
    await expect(S.placeFinishing(broken.session.id)).rejects.toThrow("can't be read");
    S.releaseInFlight(broken.session.id);
    put(path, wav(1200), Date.now() + 99_000); // a newer one, still to be decided: it is the card on top, and it blocks
    await S.settleRecorder(closed);
    expect(S.listInterrupted().map((c) => c.canResume)).toEqual([true, false]);
    await expect(S.beginRecording(null, freshId(), true)).rejects.toThrow(refused);
    await S.discardInterrupted(S.listInterrupted()[0]!.id, async () => false);
    expect(await S.beginRecording(null, freshId(), true)).not.toBeNull();
    expect(store.has(file)).toBe(true);
    expect(S.listInterrupted().map((c) => c.id)).toEqual([broken.session.id]);
  });

  test("v0_40 several left by an older version come one after another, oldest first", async () => {
    put(`${FILES}/${crypto.randomUUID()}.wav`, wav(1400), 9_000);
    put(`${FILES}/${crypto.randomUUID()}.wav`, wav(1200), 5_000);
    const { cards } = await S.settleRecorder(closed);
    expect(cards.map((c) => c.durationMs)).toEqual([1200, 1400]);
    await S.discardInterrupted(cards[0]!.id, async () => false);
    await expect(S.beginRecording(null, freshId(), true)).rejects.toThrow(refused);
    await S.discardInterrupted(cards[1]!.id, async () => false);
    expect(await S.beginRecording(null, freshId(), true)).not.toBeNull();
  });

  test("v0_40 the app shows one card, and the mic says why it starts nothing", () => {
    const bar = readFileSync(join(import.meta.dir, "../../apps/mobile/src/components/capture/capture-host.tsx"), "utf8");
    expect(bar).toContain("recorder.interrupted.slice(0, 1).map(");
    const mic = bar.slice(bar.indexOf("if (micWaits) {"), bar.indexOf(".then(() => recorder.start())"));
    expect(mic).toContain("showToast(micWaitsFor);");
    expect(bar).toContain("recorder.cardBusy !== null ? INTERRUPTED_BUSY_TOAST : INTERRUPTED_FIRST_TOAST");
    expect(bar).toContain("blocksNewRecording(recorder.interrupted)");
    expect(mic).toContain("return;");
  });
});

describe("v0_45_1 whether another Vault may be taken", () => {
  test("v0_45_1 not while a recording is running, cut off or being saved; only once it is a memo", async () => {
    expect(S.recordingsLeft()).toBe("none");
    await recordAndDie();
    expect(S.recordingsLeft()).toBe("some");
    const { cards } = await S.settleRecorder(closed);
    expect(S.recordingsLeft()).toBe("some");
    const id = (await S.startFinishInterrupted(cards[0]!.id))!;
    expect(S.listInterrupted()).toEqual([]); // no card while it is saved, and still not finished
    expect(S.recordingsLeft()).toBe("some");
    await deliver(id);
    expect(S.recordingsLeft()).toBe("none");
  });

  test("v0_45_1 a record that can't be read is not \"none\", and settling never writes over it", async () => {
    await recordAndDie();
    const { cards } = await S.settleRecorder(closed);
    await S.placeFinishing((await S.startFinishInterrupted(cards[0]!.id))!); // its audio is in memos/ now
    const kept = store.get(STATE);
    faults.read.add(STATE);
    expect(S.recordingsLeft()).toBe("unknown");
    expect(await S.settleRecorder(closed)).toEqual({ cards: [], replay: [] });
    expect(store.get(STATE)).toEqual(kept);
    faults.read.clear();
    expect(S.recordingsLeft()).toBe("some");
  });

  test("v0_45_1 a read that fails half way through never costs the record of a memo already in memos/", async () => {
    await recordAndDie();
    const id = (await S.startFinishInterrupted((await S.settleRecorder(closed)).cards[0]!.id))!;
    await S.placeFinishing(id);
    S.releaseInFlight(id);
    for (let working = 0; working < 4; working++) {
      faults.read.add(STATE);
      faults.readsLeft.set(STATE, working);
      await S.settleRecorder(closed);
      await S.beginRecording(null, freshId(), true).catch(() => null);
      await S.dropActive();
      expect([working, state()?.interrupted.map((s: any) => s.id)]).toEqual([working, [id]]);
      faults.read.clear();
      faults.readsLeft.clear();
    }
    expect((await S.settleRecorder(closed)).replay).toEqual([id]);
  });

  test("v0_45_1 a write cut short, at any length, leaves the other copy: the memo is still finished", async () => {
    await recordAndDie();
    const id = (await S.startFinishInterrupted((await S.settleRecorder(closed)).cards[0]!.id))!;
    await S.placeFinishing(id);
    S.releaseInFlight(id);
    const whole = store.get(STATE)!;
    expect(store.get(SPARE)).toEqual(whole);
    for (const torn of [STATE, SPARE]) {
      for (const length of [0, 1, Math.floor(whole.length / 2), whole.length - 1]) {
        put(STATE, whole);
        put(SPARE, whole);
        put(torn, whole.slice(0, length));
        expect(S.recordingsLeft()).toBe("some");
        expect((await S.settleRecorder(closed)).replay).toEqual([id]);
      }
    }
    await deliver(id);
    expect([store.has(STATE), store.has(SPARE), S.recordingsLeft()]).toEqual([false, false, "none"]);
  });

  test("v0_45_1 nor is a damaged one", () => {
    put(STATE, new TextEncoder().encode('{"v":1,"interr'));
    expect(S.recordingsLeft()).toBe("unknown");
  });

  test("v0_45_1 a look put off at launch finds the recording the next time", async () => {
    await recordAndDie();
    expect((await S.settleRecorder(() => false)).cards).toEqual([]);
    expect((await S.settleRecorder(closed)).cards).toHaveLength(1);
  });
});
