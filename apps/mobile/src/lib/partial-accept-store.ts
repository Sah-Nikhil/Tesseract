import AsyncStorage from '@react-native-async-storage/async-storage';
import { useEffect, useSyncExternalStore } from 'react';
import { parsePartialAcceptAfter, type PartialAcceptAfter } from '@tesseract/shared';

import { createSyncedSettingStore, type SettingState, type SyncedSettingStore } from './synced-setting';

// v0.37 (ADR-0058, 2026-12-08): the phone's copy of the Vault's "keep incomplete transcripts
// after" threshold. The desktop is the source of truth and runs the clock
// (`jobs::accept_stale_partials`); this copy is what the phone's Settings control shows and
// writes back, and what the Incomplete bubble's hint says. Synced on every `/health` probe and
// sent with `PUT /settings/partial-accept-after` (`api/client.ts`), like the transcription mode.

import { createVaultSettingStore } from './vault-setting';
import { vaultSettingContext } from './vault-setting-context';

const STORAGE_KEY = 'partial-accept-after';

export const partialAcceptStore = createVaultSettingStore<PartialAcceptAfter, SettingState<PartialAcceptAfter>, SyncedSettingStore<PartialAcceptAfter>>(
  (storage) => createSyncedSettingStore<PartialAcceptAfter>(parsePartialAcceptAfter, storage),
  { read: AsyncStorage.getItem, write: AsyncStorage.setItem },
  STORAGE_KEY,
  vaultSettingContext,
);

export function usePartialAcceptAfter(): SettingState<PartialAcceptAfter> {
  useEffect(() => {
    void partialAcceptStore.ready();
  }, []);
  return useSyncExternalStore(partialAcceptStore.subscribe, partialAcceptStore.get, partialAcceptStore.get);
}
