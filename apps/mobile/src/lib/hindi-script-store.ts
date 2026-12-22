import AsyncStorage from '@react-native-async-storage/async-storage';
import { useEffect, useSyncExternalStore } from 'react';
import { parseHindiScript, type HindiScript } from '@tesseract/shared';

import { createSyncedSettingStore, type SettingState, type SyncedSettingStore } from './synced-setting';

// v0.37.1 (ADR-0060, 2026-12-10): the phone's copy of the Vault's Hindi script — Latin (the
// default, "kya kar rahe ho") or Devanagari. The desktop is the source of truth; this copy is
// what the phone's Settings control shows and writes back, and what the transcribe step and
// `rederiveTranscripts` show new and existing Hindi memos in. Synced on every `/health` probe
// and sent with `PUT /settings/hindi-script` (`api/client.ts`), like the transcription mode.

import { createVaultSettingStore } from './vault-setting';
import { vaultSettingContext } from './vault-setting-context';

const STORAGE_KEY = 'hindi-script';

export const hindiScriptStore = createVaultSettingStore<HindiScript, SettingState<HindiScript>, SyncedSettingStore<HindiScript>>(
  (storage) => createSyncedSettingStore<HindiScript>(parseHindiScript, storage),
  { read: AsyncStorage.getItem, write: AsyncStorage.setItem },
  STORAGE_KEY,
  vaultSettingContext,
);

/** The script now, after the stored value was read (or the read timed out). Never throws. */
export async function currentHindiScript(): Promise<HindiScript> {
  await hindiScriptStore.ready();
  return hindiScriptStore.get().value;
}

export function useHindiScript(): SettingState<HindiScript> {
  useEffect(() => {
    void hindiScriptStore.ready();
  }, []);
  return useSyncExternalStore(hindiScriptStore.subscribe, hindiScriptStore.get, hindiScriptStore.get);
}
