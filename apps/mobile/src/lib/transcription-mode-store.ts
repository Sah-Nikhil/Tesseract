import AsyncStorage from '@react-native-async-storage/async-storage';
import { useEffect, useSyncExternalStore } from 'react';
import { Platform } from 'react-native';
import type { TranscriptionMode } from '@tesseract/shared';

import { createTranscriptionModeStore, modeForPlatform, type ModeState, type TranscriptionModeStore } from './transcription-mode';

// v0.31.11 (ADR-0050): the phone's copy of the transcription mode, kept in AsyncStorage
// like the theme preference. The rules are `transcription-mode.ts` (pure, tested); this
// file only binds them to storage and to React.
//
// A module-level store rather than context, like `pairing-store.ts`: the capture path,
// the pipeline, the share drain (which can run with no component mounted) and
// `api/client.ts` all read it, and none of them is inside a provider.

import { createVaultSettingStore } from './vault-setting';
import { vaultSettingContext } from './vault-setting-context';

const STORAGE_KEY = 'transcription-mode';

export const transcriptionModeStore = createVaultSettingStore<TranscriptionMode, ModeState, TranscriptionModeStore>(
  (storage) => createTranscriptionModeStore(storage),
  { read: AsyncStorage.getItem, write: AsyncStorage.setItem },
  STORAGE_KEY,
  vaultSettingContext,
);

/**
 * The mode to apply to a memo right now. Waits for the stored value first (at most a
 * second, `READY_TIMEOUT_MS`), so a capture made the instant the app starts, or from
 * the headless share task, is not decided by the default.
 */
export async function currentTranscriptionMode(): Promise<TranscriptionMode> {
  await transcriptionModeStore.ready();
  return modeForPlatform(transcriptionModeStore.get().mode, Platform.OS);
}

/** The mode and whether a change made here is still to reach the desktop. */
export function useTranscriptionMode(): ModeState {
  // Starts the read of the stored value. In an effect, not in `subscribe`: React may
  // call `subscribe` more than once, and the read only has to be asked for.
  useEffect(() => {
    void transcriptionModeStore.ready();
  }, []);
  return useSyncExternalStore(
    transcriptionModeStore.subscribe,
    transcriptionModeStore.get,
    transcriptionModeStore.get,
  );
}
