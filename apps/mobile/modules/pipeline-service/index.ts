// v0.26 (ADR-0041): the JS face of the Android foreground service that keeps the
// transcription queue draining with the screen off.
//
// `requireOptionalNativeModule`, never `requireNativeModule`. This module exists on
// Android only, and the app also has to import cleanly from jest, where no native
// module is installed at all — so a missing module is a documented state (`null`)
// rather than a throw at import time. Every export below no-ops in that state,
// which is exactly the iOS behaviour the scope section promises.

import { Platform } from 'react-native';
import { NativeModule, requireOptionalNativeModule } from 'expo';

type PipelineServiceEvents = {
  /** The notification's Stop action was tapped. Stopping the service alone would
   *  leave the JS queue looping in a process Android is then free to freeze
   *  mid-stage, so the drain listens for this and gives up cleanly. */
  onStopRequested: () => void;
};

declare class PipelineServiceNativeModule extends NativeModule<PipelineServiceEvents> {
  /** Starts the service and shows the notification. `false` means Android refused
   *  (a background start on API 31+, or an OEM policy) — the queue runs anyway, it
   *  just has no protection from being frozen. */
  start(text: string): boolean;
  /** Re-labels the notification for the memo now being worked. */
  update(text: string): boolean;
  stop(): boolean;
  /** v0.31.1: stop audio-studio's recording service, which its own stop leaves running
   *  when the recording had no notification. `false` if it wasn't running. */
  stopRecordingService(): boolean;
  /** One-tap AI setup: device facts for the speech-model ranker (`DeviceProbe.kt`). */
  hardwareProfile(): NativeHardwareProfile | null;
  /** Lowercase hex SHA-256 of a file, streamed on the IO dispatcher. Rejects if unreadable. */
  sha256File(path: string): Promise<string>;
  /** One `rename(2)` over an existing file in the same folder tree; rejects on failure with
   *  the destination untouched. */
  renameFile(from: string, to: string): Promise<boolean>;
  memorySnapshot(): NativeMemorySnapshot | null;
  resetPeakRss(): boolean;
  labDir(): string | null;
  /** v0.37: `android.os.Process.myPid()`. */
  processId(): number;
  /** v0.37: `ApplicationExitInfo` records of this app, newest first; null below API 30. */
  recentExits(max: number): NativeExitRecord[] | null;
  /** v0.37 fix round 1: this process's state summary (API 30+). */
  setRecordingToken(token: string): boolean;
  /** v0.37 fix round 1: the swipe watch (`RecorderTaskWatchService`). */
  startTaskWatch(token: string): boolean;
  stopTaskWatch(): boolean;
}

/** `DeviceProbe.recentExits`: one `ApplicationExitInfo`. `reason` is its `REASON_*` code. */
export interface NativeExitRecord {
  pid: number;
  reason: number;
  status: number;
  importance: number;
  timestamp: number;
  description: string | null;
  processName: string | null;
  /** `getProcessStateSummary()` as UTF-8: the token `setRecordingToken` set in that process. */
  summary: string | null;
}

/** `DeviceProbe.hardwareProfile`. Byte counts arrive as doubles (exact below 2^53). */
export interface NativeHardwareProfile {
  /** The installed app id, e.g. `com.v3sper.tesseract.test` for the lab build. */
  packageName: string;
  socManufacturer: string | null;
  socModel: string | null;
  hardware: string | null;
  board: string | null;
  manufacturer: string | null;
  model: string | null;
  sdkInt: number;
  abis: string[];
  cpuCores: number;
  totalMem: number | null;
  availMem: number | null;
  lowMemory: boolean;
  threshold: number | null;
  lowRamDevice: boolean;
  /** `PowerManager.THERMAL_STATUS_*`, -1 when unknown. */
  thermalStatus: number;
  freeBytes: number | null;
}

/** `DeviceProbe.memorySnapshot`: VmRSS/VmHWM in KiB, null when /proc could not be read. */
export interface NativeMemorySnapshot {
  vmRssKb: number | null;
  vmHwmKb: number | null;
  nativeHeapBytes: number;
  availMem: number | null;
  lowMemory: boolean;
}

const native =
  Platform.OS === 'android'
    ? requireOptionalNativeModule<PipelineServiceNativeModule>('PipelineService')
    : null;

/** Whether the service is available at all on this build/platform. */
export function isPipelineServiceAvailable(): boolean {
  return native !== null;
}

export function startPipelineService(text: string): boolean {
  return native?.start(text) ?? false;
}

export function updatePipelineService(text: string): boolean {
  return native?.update(text) ?? false;
}

export function stopPipelineService(): boolean {
  return native?.stop() ?? false;
}

export function stopRecordingService(): boolean {
  return native?.stopRecordingService() ?? false;
}

/** Null on iOS, in jest, and in a build whose native module predates one-tap setup. */
export function readHardwareProfile(): NativeHardwareProfile | null {
  try {
    return typeof native?.hardwareProfile === 'function' ? native.hardwareProfile() : null;
  } catch {
    return null;
  }
}

/** Null when the build cannot hash natively; the caller then refuses to trust the file. */
export function sha256OfFile(path: string): Promise<string> | null {
  return typeof native?.sha256File === 'function' ? native.sha256File(path) : null;
}

/** Null when the build cannot rename atomically; the caller must then refuse to promote. */
export function renameFileAtomic(from: string, to: string): Promise<boolean> | null {
  return typeof native?.renameFile === 'function' ? native.renameFile(from, to) : null;
}

export function readMemorySnapshot(): NativeMemorySnapshot | null {
  try {
    return typeof native?.memorySnapshot === 'function' ? native.memorySnapshot() : null;
  } catch {
    return null;
  }
}

export function resetPeakRss(): boolean {
  try {
    return typeof native?.resetPeakRss === 'function' ? native.resetPeakRss() : false;
  } catch {
    return false;
  }
}

/** v0.37 (ADR-0058, 2026-12-12): this process's pid; null in jest, on iOS, or in a build
 *  whose native module predates it. */
export function currentProcessId(): number | null {
  try {
    return typeof native?.processId === 'function' ? native.processId() : null;
  } catch {
    return null;
  }
}

/** v0.37 (ADR-0058, 2026-12-12): why this app's recent processes ended, newest first. Null
 *  when unknown (below Android 11, no native probe, or Android refused). */
export function readRecentExits(max = 16): NativeExitRecord[] | null {
  try {
    return typeof native?.recentExits === 'function' ? native.recentExits(max) : null;
  } catch {
    return null;
  }
}

/** v0.37 fix round 1: the recording part's token in this process's future exit record. False
 *  when it could not be set (the part is then never discarded automatically). */
export function setRecordingToken(token: string): boolean {
  try {
    return typeof native?.setRecordingToken === 'function' ? native.setRecordingToken(token) : false;
  } catch {
    return false;
  }
}

/** v0.37 fix round 1: watch for the user swiping the app away while this part records. */
export function startTaskWatch(token: string): boolean {
  try {
    return typeof native?.startTaskWatch === 'function' ? native.startTaskWatch(token) : false;
  } catch {
    return false;
  }
}

export function stopTaskWatch(): boolean {
  try {
    return typeof native?.stopTaskWatch === 'function' ? native.stopTaskWatch() : false;
  } catch {
    return false;
  }
}

export function labDirectory(): string | null {
  try {
    return typeof native?.labDir === 'function' ? native.labDir() : null;
  } catch {
    return null;
  }
}

/** Returns an unsubscribe function, so callers need no opinion about whether the
 *  native module was there. */
export function addPipelineStopListener(listener: () => void): () => void {
  if (!native) return () => undefined;
  const sub = native.addListener('onStopRequested', listener);
  return () => sub.remove();
}
