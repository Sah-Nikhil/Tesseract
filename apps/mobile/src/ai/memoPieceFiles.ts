// v0.40: the files behind a memo transcribed in pieces (`memoPieces.ts` has the rules).
//
// Each piece is a temporary WAV in the cache folder, never in the files folder or `memos/`, where
// the recorder and the left-over-audio clean-up look for recordings. One exists at a time. The
// memo's own WAV is only ever opened for reading.

import { Directory, File, FileMode, Paths } from 'expo-file-system';

import { PIECE_SAMPLE_RATE, pcmLayout, pieceWavHeader, type PieceAudio } from './memoPieces';

const PIECES_DIR = new Directory(Paths.cache, 'speech-pieces');

/** Bytes copied into a piece at a time: 8 s of audio. */
const COPY_BYTES = 8 * PIECE_SAMPLE_RATE * 2;

/** The piece in use, which a sweep must leave alone. */
let live: string | null = null;
let made = 0;

export interface OpenMemo extends PieceAudio {
  /** Writes samples `[start, end)` as a WAV of its own and returns its path. Throws, leaving no
   *  file, when it cannot be written. */
  writePiece(start: number, end: number, pause: () => Promise<void>): Promise<string>;
  /** Deletes what `writePiece` wrote. A file that will not go is left to the next sweep. */
  removePiece(): void;
  close(): void;
}

export interface MemoPieceFiles {
  /** The memo's samples, or null when it is not a WAV that can be cut (`pcmLayout`). */
  open(wavPath: string): OpenMemo | null;
  /**
   * Lets the app's other work run. Not `setTimeout`: React Native runs timers on screen frames and
   * stops them while the app is in the background (`JavaTimerManager.onHostPause`), so a memo
   * would stand still until the app was opened again. An idle callback runs on the JS thread's own
   * queue, screen or no screen.
   */
  pause(): Promise<void>;
}

/** Deletes pieces left by a process that was killed. Safe at any moment. */
export function sweepMemoPieces(): void {
  try {
    if (!PIECES_DIR.exists) return;
    for (const f of PIECES_DIR.list()) {
      if (!(f instanceof File) || f.name === live) continue;
      try {
        f.delete();
      } catch {
        // still there for the next sweep
      }
    }
  } catch {
    // Android may clear the cache folder under us; there is nothing left to sweep then.
  }
}

const requestIdle = (globalThis as { requestIdleCallback?: (fn: () => void, opts: { timeout: number }) => unknown }).requestIdleCallback;

function openMemo(wavPath: string): OpenMemo | null {
  let handle: ReturnType<File['open']>;
  try {
    handle = new File(wavPath.startsWith('/') ? `file://${wavPath}` : wavPath).open(FileMode.ReadOnly);
  } catch {
    return null;
  }
  const read = (offset: number, length: number): Uint8Array => {
    handle.offset = offset;
    return handle.readBytes(length);
  };
  let layout: ReturnType<typeof pcmLayout>;
  try {
    layout = pcmLayout(read, handle.size ?? 0);
  } catch {
    layout = null;
  }
  if (!layout) {
    handle.close();
    return null;
  }
  const { dataOffset, totalSamples } = layout;
  const exactly = (offset: number, length: number): Uint8Array => {
    const bytes = read(offset, length);
    if (bytes.length !== length) throw new Error('the recording ended before its header says it does');
    return bytes;
  };

  const removePiece = (): void => {
    if (live === null) return;
    const file = new File(PIECES_DIR, live);
    live = null;
    try {
      if (file.exists) file.delete();
    } catch {
      // the next piece sweeps it
    }
  };

  return {
    totalSamples,
    read(startSample, count) {
      const bytes = exactly(dataOffset + startSample * 2, count * 2);
      // A 16-bit view needs an even offset; Android is little-endian, like the file.
      const even = bytes.byteOffset % 2 === 0 ? bytes : bytes.slice();
      return new Int16Array(even.buffer, even.byteOffset, count);
    },
    async writePiece(start, end, pause) {
      sweepMemoPieces();
      PIECES_DIR.create({ intermediates: true, idempotent: true });
      const file = new File(PIECES_DIR, `piece-${Date.now()}-${++made}.wav`);
      live = file.name;
      try {
        file.create({ overwrite: true });
        const out = file.open();
        try {
          out.writeBytes(pieceWavHeader(end - start));
          const last = dataOffset + end * 2;
          for (let at = dataOffset + start * 2; at < last; at += COPY_BYTES) {
            out.writeBytes(exactly(at, Math.min(COPY_BYTES, last - at)));
            await pause();
          }
        } finally {
          out.close();
        }
      } catch (e) {
        removePiece();
        throw e;
      }
      return file.uri;
    },
    removePiece,
    close: () => handle.close(),
  };
}

export const memoPieceFiles: MemoPieceFiles = {
  open: openMemo,
  pause: () => new Promise((resolve) => (requestIdle ? requestIdle(() => resolve(), { timeout: 100 }) : setTimeout(resolve, 0))),
};
