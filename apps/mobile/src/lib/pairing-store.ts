import * as SecureStore from 'expo-secure-store';

// v0.10 D3 QR payload shape, mirrored from `pairing::pairing_info` in
// apps/desktop/src-tauri/src/pairing.rs (minus `qrSvg`, which is desktop-only —
// the phone only needs the four transport/auth fields plus the identity check).
export interface PairingInfo {
  tsAddr: string | null;
  lanAddr: string | null;
  port: number;
  token: string;
  vaultId: string;
}

const KEY = 'tesseract.pairing';

export async function loadPairing(): Promise<PairingInfo | null> {
  const raw = await SecureStore.getItemAsync(KEY);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as PairingInfo;
  } catch {
    return null;
  }
}

export async function savePairing(info: PairingInfo): Promise<void> {
  await SecureStore.setItemAsync(KEY, JSON.stringify(info));
}

export async function clearPairing(): Promise<void> {
  await SecureStore.deleteItemAsync(KEY);
}

/** D5: update just the LAN address after a successful mDNS rediscovery. */
export async function updateLanAddr(lanAddr: string): Promise<void> {
  const current = await loadPairing();
  if (!current) return;
  await savePairing({ ...current, lanAddr });
}
