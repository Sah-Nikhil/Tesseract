import { File } from 'expo-file-system';
import type { DB } from '@op-engineering/op-sqlite';

import { getDb } from './index';
import { PENDING_BREAKDOWN_SQL } from './pendingSql';
import { DATA_VAULT_KEY, droppedFilesSql, SET_DATA_VAULT_SQL, vaultSwitchStatements } from './vaultSwitchSql';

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

export async function setDataVaultId(vaultId: string, db?: DB): Promise<void> {
  const d = db ?? (await getDb());
  await d.execute(SET_DATA_VAULT_SQL, [DATA_VAULT_KEY, vaultId]);
}

/** A phone paired before v0.31.15 learns its Vault on its next sync. Never overwrites:
 *  only pairing (`setDataVaultId`, `switchVault`) changes a recorded Vault. */
export async function adoptDataVaultIfUnset(vaultId: string, db?: DB): Promise<void> {
  const d = db ?? (await getDb());
  if ((await getDataVaultId(d)) === null) await setDataVaultId(vaultId, d);
}

/** v0.30.2's re-minted Vault id (same token accepted, so the same Vault): the notes'
 *  Vault follows, or the next pairing with it would ask about a Vault that is the same. */
export async function followVaultIdChange(oldId: string, newId: string): Promise<void> {
  const db = await getDb();
  await db.execute('UPDATE sync_meta SET value = ? WHERE key = ? AND value = ?', [newId, DATA_VAULT_KEY, oldId]);
}

/** What the pairing screen's question names: how much is on the phone, and how much of
 *  it the old Vault never got. */
export async function localDataSummary(): Promise<{ objects: number; unsent: number }> {
  const db = await getDb();
  const total = await db.execute('SELECT COUNT(*) AS n FROM objects');
  const pending = await db.execute(PENDING_BREAKDOWN_SQL);
  const row = pending.rows[0];
  return {
    objects: (total.rows[0]?.n as number) ?? 0,
    unsent: ((row?.objects as number) ?? 0) + ((row?.attachments as number) ?? 0),
  };
}

/**
 * Empty the phone of the old Vault, keeping its unsent captures when asked, and record
 * the new Vault. One transaction, so a crash leaves either the old state or the new one;
 * the files go after the commit, best effort (a file left behind is only space).
 */
export async function switchVault(newVaultId: string, keepUnsent: boolean): Promise<void> {
  const db = await getDb();
  const files: string[] = [];
  await db.transaction(async (tx) => {
    const r = await tx.execute(droppedFilesSql(keepUnsent));
    for (const row of r.rows) {
      if (typeof row.path === 'string') files.push(row.path);
    }
    for (const sql of vaultSwitchStatements(keepUnsent)) await tx.execute(sql);
    await tx.execute(SET_DATA_VAULT_SQL, [DATA_VAULT_KEY, newVaultId]);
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
