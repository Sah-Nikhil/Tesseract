import { File } from 'expo-file-system';
import type { DB } from '@op-engineering/op-sqlite';

import { getDb, nowMs } from './index';
import { PENDING_BREAKDOWN_SQL } from './pendingSql';
import { COUNT_PHONE_COPIES_SQL } from './phoneCopySql';
import { applyVaultIdChange, applyVaultPairing, COMMITTED_PAIRING_KEY, DATA_VAULT_KEY, readLocalVaultIdentity, readVaultSettingScope, unsentVaultSnapshot, type VaultPairingChoiceSnapshot } from './vaultSwitchSql';
import { uuidv7 } from '../lib/uuid';

// v0.31.15 (ADR-0051): the database half of pairing with another Vault. The SQL is
// `vaultSwitchSql.ts` (tested against real SQLite); the choice is the user's, asked on
// the pairing screen (`lib/vault-switch.ts`).

/** The Vault this phone's notes came from, or null when it was never recorded (a phone
 *  paired before v0.31.15 that has not synced since). */
export async function getDataVaultId(db?: DB): Promise<string | null> {
  const d = db ?? (await getDb());
  const r = await d.execute('SELECT value FROM sync_meta WHERE key = ?', [DATA_VAULT_KEY]);
  const v = r.rows[0]?.value;
  return typeof v === 'string' && v !== '' ? v : null;
}

/** A phone paired before v0.31.15 learns its Vault on its next sync. Never overwrites:
 *  only pairing and a re-minted Vault ID can change a recorded Vault. */
export async function adoptDataVaultIfUnset(vaultId: string, db?: DB): Promise<void> {
  const d = db ?? (await getDb());
  await d.execute(
    'INSERT INTO sync_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value WHERE sync_meta.value = \'\'',
    [DATA_VAULT_KEY, vaultId],
  );
}

export async function getVaultSettingScope(vaultId: string): Promise<string> {
  const db = await getDb();
  return readVaultSettingScope((sql, params) => db.execute(sql, params), vaultId);
}

/** v0.30.2's re-minted Vault id (same token accepted, so the same Vault): the notes'
 *  Vault follows, or the next pairing with it would ask about a Vault that is the same. */
export async function commitVaultIdChange(oldId: string, newId: string, receipt: string): Promise<void> {
  const db = await getDb();
  await db.transaction(async (tx) => {
    await applyVaultIdChange((sql, params) => tx.execute(sql, params), oldId, newId, receipt);
    await tx.commit();
    await checkpointPairing(db);
  });
}

/** What the pairing screen's question names: how much is on the phone, and how much of
 *  it the old Vault never got. v0.35 round 13: a phone copy (`lib/phone-copy.ts`) is text
 *  the desktop never got, so each counts as an item and as unsent: "Bring the unsent" keeps
 *  it, "Start fresh" removes it, and a phone whose only text is a copy is still asked. */
interface LocalDataSummary {
  objects: number;
  unsent: number;
  choiceSnapshot: VaultPairingChoiceSnapshot;
}

export async function localDataSummary(): Promise<LocalDataSummary> {
  const db = await getDb();
  let summary!: LocalDataSummary;
  await db.transaction(async (tx) => {
    const execute = (sql: string, params: Parameters<typeof tx.execute>[1]) => tx.execute(sql, params);
    const total = await tx.execute('SELECT COUNT(*) AS n FROM objects');
    const pending = await tx.execute(PENDING_BREAKDOWN_SQL);
    const copies = ((await tx.execute(COUNT_PHONE_COPIES_SQL)).rows[0]?.n as number) ?? 0;
    const row = pending.rows[0];
    summary = {
      objects: ((total.rows[0]?.n as number) ?? 0) + copies,
      unsent: ((row?.objects as number) ?? 0) + ((row?.attachments as number) ?? 0) + copies,
      choiceSnapshot: {
        ...(await readLocalVaultIdentity(execute)),
        unsent: await unsentVaultSnapshot(execute),
      },
    };
  });
  return summary;
}

/** After an interrupted pairing, check which SecureStore credential committed in SQLite. */
export async function pairingWasCommitted(receipt: string): Promise<boolean> {
  return (await getPairingReceipt()) === receipt;
}

export async function getPairingReceipt(): Promise<string | null> {
  const db = await getDb();
  const r = await db.execute('SELECT value FROM sync_meta WHERE key = ?', [COMMITTED_PAIRING_KEY]);
  const value = r.rows[0]?.value;
  return typeof value === 'string' ? value : null;
}

/** Make the receipt durable before replacing its recovery envelope or deleting dropped files. */
export async function checkpointPairing(db?: DB): Promise<void> {
  const connection = db ?? (await getDb());
  const result = await connection.execute('PRAGMA wal_checkpoint(FULL)');
  const checkpoint = result.rows[0];
  if (!checkpoint || checkpoint.busy !== 0 || checkpoint.log !== checkpoint.checkpointed) {
    throw new Error('Could not checkpoint the pairing receipt');
  }
}

/** Commit the Vault and its pairing together. Delete dropped files after the commit. */
export async function commitVaultPairing(
  newVaultId: string,
  keepUnsent: boolean | null,
  deviceId: string,
  confirmed?: VaultPairingChoiceSnapshot,
): Promise<void> {
  const db = await getDb();
  let files: string[] = [];
  await db.transaction(async (tx) => {
    files = await applyVaultPairing((sql, params) => tx.execute(sql, params), newVaultId, keepUnsent, {
      deviceId,
      now: nowMs(),
      newId: uuidv7,
      confirmed,
    });
    // op-sqlite does not await its implicit commit. Surface a failed commit to the pairing store.
    await tx.commit();
    await checkpointPairing(db);
  });
  files.forEach((path) => {
    try {
      const f = new File(path);
      if (f.exists) f.delete();
    } catch {
      // best effort
    }
  });
}
