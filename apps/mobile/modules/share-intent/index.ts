// v0.31 (ADR-0048): the JS face of Android's share target.
//
// `requireOptionalNativeModule`, as in `modules/pipeline-service/`: the module is
// Android-only and jest has no native modules, so a missing one is the documented
// `null` state and every export below behaves like an empty spool.

import { Platform } from 'react-native';
import { NativeModule, requireOptionalNativeModule } from 'expo';

/** v0.31 D3. `background` is "Send right away" (the default), `wait` is "Wait until I
 *  open Tesseract". */
export type ShareSyncMode = 'background' | 'wait';

declare class ShareIntentNativeModule extends NativeModule {
  log(message: string): void;
  /** Finished spool entries, oldest first, as raw JSON with `dir` added. */
  listSpool(): string[];
  removeSpoolEntry(id: string): boolean;
  /** Deletes unfinished entries over an hour old; returns how many. */
  sweepSpool(): number;
  getSyncMode(): string;
  setSyncMode(mode: string): boolean;
  finishDrainTask(): boolean;
  /** Decodes any audio Android can read into 16 kHz mono 16-bit WAV. Resolves with
   *  the length in milliseconds. */
  decodeToWav(src: string, dest: string): Promise<number>;
  /** v0.31.13: opens the system file picker and spools every picked file like a share.
   *  Resolves with JSON (`parsePickResult` in `src/lib/attach-files.ts`); never rejects. */
  pickFilesToSpool(mimeTypes: string[]): Promise<string>;
}

const native =
  Platform.OS === 'android' ? requireOptionalNativeModule<ShareIntentNativeModule>('ShareIntent') : null;

/** Whether this build has the share target at all (Android, module linked). */
export function isShareIntentAvailable(): boolean {
  return native !== null;
}

/** Writes to logcat under `TesseractShare`. Release builds strip `console`. */
export function shareLog(message: string): void {
  native?.log(message);
}

export function listSpoolEntries(): string[] {
  return native?.listSpool() ?? [];
}

export function removeSpoolEntry(id: string): boolean {
  return native?.removeSpoolEntry(id) ?? false;
}

export function sweepSpool(): number {
  return native?.sweepSpool() ?? 0;
}

export function getShareSyncMode(): ShareSyncMode {
  return native?.getSyncMode() === 'wait' ? 'wait' : 'background';
}

export function setShareSyncMode(mode: ShareSyncMode): boolean {
  return native?.setSyncMode(mode) ?? false;
}

/** Ends the headless drain's service and releases its wake lock. React Native's own
 *  "task finished" never reaches native on RN 0.85 Android (measured on the phone:
 *  the wake lock outlived the task by minutes), so the task says so itself. */
export function finishShareTask(): boolean {
  return native?.finishDrainTask() ?? false;
}

/** v0.31: a shared voice note (`.opus`, `.m4a`, `.mp3`, …) into the 16 kHz mono WAV
 *  Whisper takes. Resolves with the length in ms. Rejects with a sentence fit for
 *  `pipeline_error`, including on a build without the module. */
export async function decodeToWav(src: string, dest: string): Promise<number> {
  if (!native) throw new Error('This build cannot decode shared audio.');
  try {
    return await native.decodeToWav(src, dest);
  } catch (e) {
    // Expo wraps a native throw as "Call to function 'ShareIntent.decodeToWav' has been
    // rejected.\n→ Caused by: <message>". Only the message is fit for the queue screen.
    const message = e instanceof Error ? e.message : String(e);
    throw new Error(message.split('Caused by:').pop()?.trim() || message);
  }
}

/** v0.31.13: the Stream composer's Attach button. Opens Android's file picker filtered to
 *  `mimeTypes`, copies every picked file into the share spool (the grant dies with the
 *  pick), and resolves with the native result as raw JSON for `parsePickResult`. The
 *  new entries are ordinary spool entries: `drainShareInbox` makes them captures.
 *  Never rejects: a missing module or a native failure is an `error` result. */
export async function pickFilesIntoSpool(mimeTypes: readonly string[]): Promise<string> {
  if (!native) return JSON.stringify({ status: 'error', reason: 'unavailable' });
  try {
    return await native.pickFilesToSpool([...mimeTypes]);
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    return JSON.stringify({ status: 'error', reason: message.split('Caused by:').pop()?.trim() || message });
  }
}
