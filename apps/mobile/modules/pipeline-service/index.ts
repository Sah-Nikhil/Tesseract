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

/** Returns an unsubscribe function, so callers need no opinion about whether the
 *  native module was there. */
export function addPipelineStopListener(listener: () => void): () => void {
  if (!native) return () => undefined;
  const sub = native.addListener('onStopRequested', listener);
  return () => sub.remove();
}
