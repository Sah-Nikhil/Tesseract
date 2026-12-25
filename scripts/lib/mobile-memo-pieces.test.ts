// v0.40 — a long memo transcribed in pieces on the phone, the parts jest cannot reach: the numbers
// it shares with the desktop, and the temporary files (`apps/mobile/src/ai/memoPieceFiles.ts`)
// run for real, with expo-file-system swapped for a small one over a folder on this machine.

import { afterAll, beforeEach, describe, expect, mock, test } from "bun:test";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";

import * as rules from "../../apps/mobile/src/ai/memoPieces";
import { deletedMemoAudio } from "../../apps/mobile/src/db/orphanAudio";
import { EMPTY_RECORDER_STATE, isJoiningName, unclaimedFiles } from "../../apps/mobile/src/lib/recording-interrupt";

const ROOT = join(import.meta.dir, "../..");
const HOME = fs.mkdtempSync(join(tmpdir(), "memo-pieces-"));
const CACHE = join(HOME, "cache");
const PIECES = join(CACHE, "speech-pieces");
const FILES = join(HOME, "files");

const pathOf = (parts: unknown[]) =>
  join(...parts.map((p) => (typeof p === "string" ? p.replace(/^file:\/\//, "") : (p as { path: string }).path)));
/** Set to fail a write after this many bytes, as a full disk does. */
let room = Infinity;
const opened: { path: string; mode: string }[] = [];

class DiskFile {
  path: string;
  constructor(...parts: unknown[]) {
    this.path = pathOf(parts);
  }
  get uri() {
    return `file://${this.path}`;
  }
  get name() {
    return basename(this.path);
  }
  get exists() {
    return fs.existsSync(this.path);
  }
  create() {
    fs.writeFileSync(this.path, "");
  }
  delete() {
    fs.unlinkSync(this.path);
  }
  open(mode = "rw") {
    opened.push({ path: this.path, mode });
    const fd = fs.openSync(this.path, mode === "r" ? "r" : "r+");
    return {
      offset: 0,
      size: fs.fstatSync(fd).size,
      readBytes(n: number) {
        const b = new Uint8Array(n);
        const got = fs.readSync(fd, b, 0, n, this.offset);
        this.offset += got;
        return b.slice(0, got);
      },
      writeBytes(b: Uint8Array) {
        if (this.offset + b.length > room) throw new Error("no space left on device");
        this.offset += fs.writeSync(fd, b, 0, b.length, this.offset);
      },
      close: () => fs.closeSync(fd),
    };
  }
}
class DiskDirectory {
  path: string;
  constructor(...parts: unknown[]) {
    this.path = pathOf(parts);
  }
  get exists() {
    return fs.existsSync(this.path);
  }
  create() {
    fs.mkdirSync(this.path, { recursive: true });
  }
  list() {
    return fs.readdirSync(this.path).map((n) => new DiskFile(this.path, n));
  }
}
mock.module("expo-file-system", () => ({
  File: DiskFile,
  Directory: DiskDirectory,
  FileMode: { ReadOnly: "r" },
  Paths: { cache: new DiskDirectory(CACHE), document: new DiskDirectory(FILES) },
}));

let idles = 0;
const scope = globalThis as { requestIdleCallback?: unknown };
const before = scope.requestIdleCallback;
scope.requestIdleCallback = (fn: () => void) => {
  idles += 1;
  queueMicrotask(fn);
};
interface Memo {
  totalSamples: number;
  read(start: number, count: number): Int16Array;
  writePiece(start: number, end: number, pause: () => Promise<void>): Promise<string>;
  removePiece(): void;
  close(): void;
}
// By a computed path, like `recorder-session-faults.test.ts`: the scripts typecheck would follow it.
const { memoPieceFiles, sweepMemoPieces } = (await import(join(ROOT, "apps/mobile/src/ai/memoPieceFiles.ts"))) as {
  memoPieceFiles: { open(path: string): Memo | null; pause(): Promise<void> };
  sweepMemoPieces(): void;
};

const RATE = 16_000;
/** Samples that say where they are, behind a LIST chunk and a size the recorder never filled in. */
function recording(samples: number): { path: string; bytes: Uint8Array; pcm: Uint8Array } {
  const pcm = new Uint8Array(new Int16Array(samples).map((_, i) => (i * 31) % 32_000).buffer);
  const head = rules.pieceWavHeader(0);
  const list = new Uint8Array([...new TextEncoder().encode("LIST"), 6, 0, 0, 0, 1, 2, 3, 4, 5, 6]);
  const bytes = new Uint8Array(head.length + list.length + pcm.length);
  bytes.set(head.slice(0, 36));
  bytes.set(list, 36);
  bytes.set(head.slice(36), 50);
  bytes.set(pcm, 58);
  const path = join(FILES, "memo.wav");
  fs.writeFileSync(path, bytes);
  return { path: `file://${path}`, bytes, pcm };
}
const onDisk = () => (fs.existsSync(PIECES) ? fs.readdirSync(PIECES) : []);

beforeEach(() => {
  for (const d of [CACHE, FILES]) {
    fs.rmSync(d, { recursive: true, force: true });
    fs.mkdirSync(d, { recursive: true });
  }
  room = Infinity;
  opened.length = 0;
});
afterAll(() => {
  scope.requestIdleCallback = before;
  fs.rmSync(HOME, { recursive: true, force: true });
});

describe("v0_40 phone and desktop cut a recording alike", () => {
  test("v0_40 the numbers are the desktop's", () => {
    const rust = fs.readFileSync(join(ROOT, "apps/desktop/src-tauri/src/ai/hindi_engine.rs"), "utf8");
    for (const name of ["MAX_PIECE_SECS", "QUIET_MS", "QUIET_STEP_MS", "MAX_WHOLE_SECS"] as const) {
      expect([name, Number(new RegExp(`const ${name}: usize = (\\d+);`).exec(rust)?.[1])]).toEqual([name, rules[name]]);
    }
  });
});

describe("v0_40 the temporary pieces", () => {
  test("v0_40 pieces hold the memo's samples exactly, one file at a time, and the memo is untouched", async () => {
    const { path, bytes, pcm } = recording(21 * RATE);
    const memo = memoPieceFiles.open(path)!;
    expect(memo.totalSamples).toBe(21 * RATE);
    expect([...memo.read(5, 3)]).toEqual([155, 186, 217]);
    const parts: Uint8Array[] = [];
    for (const [from, to] of [[0, 9 * RATE + 7], [9 * RATE + 7, 21 * RATE]] as const) {
      const file = fs.readFileSync((await memo.writePiece(from, to, memoPieceFiles.pause)).replace("file://", ""));
      expect(onDisk()).toHaveLength(1);
      expect(rules.pcmLayout((at, n) => new Uint8Array(file.subarray(at, at + n)), file.length)).toEqual({ dataOffset: 44, totalSamples: to - from });
      parts.push(new Uint8Array(file.subarray(44)));
      memo.removePiece();
      expect(onDisk()).toEqual([]);
    }
    memo.close();
    expect(Buffer.concat(parts).equals(Buffer.from(pcm))).toBe(true);
    expect(fs.readFileSync(path.replace("file://", "")).equals(Buffer.from(bytes))).toBe(true);
    expect(opened.filter((o) => o.path.startsWith(FILES)).map((o) => o.mode)).toEqual(["r"]);
  });

  test("v0_40 a full disk or a stop while copying leaves no file", async () => {
    const memo = memoPieceFiles.open(recording(20 * RATE).path)!;
    room = 300_000;
    await expect(memo.writePiece(0, 20 * RATE, memoPieceFiles.pause)).rejects.toThrow("no space left");
    expect(onDisk()).toEqual([]);
    room = Infinity;
    await expect(memo.writePiece(0, 20 * RATE, () => Promise.reject(new Error("stopped")))).rejects.toThrow("stopped");
    expect(onDisk()).toEqual([]);
    memo.close();
  });

  test("v0_40 a sweep takes a killed run's piece and never the one in use; the next piece sweeps too", async () => {
    const left = () => {
      fs.mkdirSync(PIECES, { recursive: true });
      fs.writeFileSync(join(PIECES, "piece-1-1.wav"), "x");
    };
    left();
    sweepMemoPieces();
    expect(onDisk()).toEqual([]);
    left();
    const memo = memoPieceFiles.open(recording(RATE).path)!;
    const piece = basename(await memo.writePiece(0, RATE, memoPieceFiles.pause));
    expect(onDisk()).toEqual([piece]);
    sweepMemoPieces();
    expect(onDisk()).toEqual([piece]);
    memo.removePiece();
    memo.close();
  });

  test("v0_40 a piece can't be taken for a recording, even in the wrong folder", async () => {
    const memo = memoPieceFiles.open(recording(RATE).path)!;
    const name = basename(await memo.writePiece(0, RATE, memoPieceFiles.pause));
    memo.removePiece();
    memo.close();
    expect(unclaimedFiles([name], EMPTY_RECORDER_STATE)).toEqual({ groups: [], strayAac: [] });
    expect(isJoiningName(name)).toBe(false);
    expect(deletedMemoAudio([name], new Set(), [{ id: "a", createdAt: Date.now(), deleted: true }])).toEqual([]);
  });

  test("v0_40 waiting never uses a timer: Android stops them while the app is in the background", async () => {
    idles = 0;
    await memoPieceFiles.pause();
    expect(idles).toBe(1);
  });

  test("v0_40 a file that is not a WAV, or is gone, is left to the engine", () => {
    fs.writeFileSync(join(FILES, "x.wav"), "not audio");
    expect(memoPieceFiles.open(join(FILES, "x.wav"))).toBeNull();
    expect(memoPieceFiles.open(join(FILES, "gone.wav"))).toBeNull();
  });
});
