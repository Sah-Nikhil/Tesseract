import { getDataVaultId, getVaultSettingScope } from '../db/vault-switch';
import { getCredentialGeneration, isCredentialCurrent, loadPairing, subscribePairing } from './pairing-store';
import type { VaultSettingContext } from './vault-setting';

let active: { generation: number; scope: string | null } | undefined;
let loading: { generation: number; promise: Promise<void> } | undefined;
const listeners = new Set<() => void>();

function refresh(): Promise<void> {
  const generation = getCredentialGeneration();
  if (active?.generation === generation) return Promise.resolve();
  if (loading?.generation === generation) return loading.promise;

  const promise = (async () => {
    const pairing = await loadPairing().catch(() => null);
    if (!isCredentialCurrent(generation)) return;
    // The local Vault stays recorded across a disconnect, so offline local choices keep their
    // owner. An older phone can have a pairing before its first sync records the local ID.
    const vaultId = (await getDataVaultId()) ?? pairing?.vaultId;
    const scope = vaultId ? await getVaultSettingScope(vaultId) : null;
    if (!isCredentialCurrent(generation)) return;
    active = { generation, scope };
    listeners.forEach((listener) => listener());
  })().catch(() => {}).finally(() => {
    if (loading?.generation === generation) loading = undefined;
  });
  loading = { generation, promise };
  return promise;
}

subscribePairing(() => { void refresh(); });

export const vaultSettingContext: VaultSettingContext = {
  get: () => active && isCredentialCurrent(active.generation) ? active.scope : undefined,
  ready: refresh,
  async scopeForChoice() {
    const generation = getCredentialGeneration();
    await refresh();
    return active?.generation === generation && isCredentialCurrent(generation) ? active.scope : null;
  },
  subscribe(listener) {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  },
};