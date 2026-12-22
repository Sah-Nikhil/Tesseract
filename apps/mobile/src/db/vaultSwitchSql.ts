// v0.31.15 (ADR-0051): what the phone's database does when it is paired with a Vault
// other than the one its notes came from. Pure strings, so `scripts/lib/` can run them
// against a real SQLite engine with the phone's foreign keys on (op-sqlite can't load
// in jest). Applied in one transaction by `db/vault-switch.ts`, through `applyVaultSwitch`
// below, which the SQL test drives too.

import { COUNT_PHONE_COPIES_SQL, PHONE_COPY_KEY_PREFIX, PHONE_COPY_RESCUE_KEY_PREFIX } from './phoneCopySql';
import { PUSH_REFUSAL_KEY_PREFIX } from './pushRefusalSql';
import { rescuePhoneCopies, type SqlExec } from '../lib/phone-copy-rescue';

/** The key in `sync_meta` naming the Vault this phone's notes came from. In the database,
 *  not in the pairing: a Disconnect or a revoke forgets the pairing, and the next pairing
 *  still has to know where the notes on the phone belong. */
export const DATA_VAULT_KEY = 'tesseract.dataVaultId';

/** Receipt for the pairing committed with the current Vault. */
export const COMMITTED_PAIRING_KEY = 'tesseract.committedPairing';

const SETTINGS_VAULT_ALIAS_PREFIX = 'tesseract.settingsVaultAlias.';

/** A re-minted ID keeps the same settings records, including after leaving and returning. */
export async function readVaultSettingScope(exec: SqlExec, vaultId: string): Promise<string> {
  const { rows } = await exec('SELECT value FROM sync_meta WHERE key = ?', [SETTINGS_VAULT_ALIAS_PREFIX + vaultId]);
  const scope = rows[0]?.value;
  return typeof scope === 'string' && scope !== '' ? scope : vaultId;
}

export class VaultContentsChangedError extends Error {
  constructor() {
    super('The notes on this phone changed while pairing. Ask your desktop for a new code and scan it again.');
  }
}

export interface VaultPairingChoiceSnapshot {
  vaultId: string | null;
  receipt: string | null;
  unsent: readonly string[];
}

export async function readLocalVaultIdentity(exec: SqlExec): Promise<Omit<VaultPairingChoiceSnapshot, 'unsent'>> {
  const { rows } = await exec('SELECT key, value FROM sync_meta WHERE key IN (?, ?)', [DATA_VAULT_KEY, COMMITTED_PAIRING_KEY]);
  const get = (key: string) => rows.find((row) => row.key === key)?.value;
  const vaultId = get(DATA_VAULT_KEY);
  const receipt = get(COMMITTED_PAIRING_KEY);
  return {
    vaultId: typeof vaultId === 'string' && vaultId !== '' ? vaultId : null,
    receipt: typeof receipt === 'string' ? receipt : null,
  };
}

/** Snapshot the records whose only copy or latest revision may still be on this phone. */
export async function unsentVaultSnapshot(exec: SqlExec): Promise<string[]> {
  const { rows } = await exec(
    `SELECT 'object' AS kind, id, CAST(modified_at AS TEXT) AS revision FROM objects WHERE needs_push = 1
     UNION ALL SELECT 'file', id, file_path FROM attachments WHERE needs_push = 1
     UNION ALL SELECT 'copy', key, value FROM sync_meta WHERE substr(key, 1, ?) = ?
     ORDER BY kind, id`,
    [PHONE_COPY_KEY_PREFIX.length, PHONE_COPY_KEY_PREFIX],
  );
  return rows.map(({ kind, id, revision }) => JSON.stringify([kind, id, revision]));
}

/** The `sync_meta` keys that describe the old Vault's sync and must not carry over: the
 *  pull cursor would skip most of the new Vault's history. */
export const SYNC_STATE_KEYS = [
  'tesseract.syncCursor',
  'tesseract.repullFrom',
  'tesseract.lastSyncAt',
  'tesseract.lastSyncStatus',
] as const;

/** An Object the old Vault never got: its row or its file is still waiting to go. */
export const UNSENT_OBJECT =
  '(needs_push = 1 OR id IN (SELECT object_id FROM attachments WHERE needs_push = 1))';

/** The files on the phone that belong to Objects about to be removed, read before the
 *  delete (the rows are gone after it). `keepUnsent` false removes everything. */
export function droppedFilesSql(keepUnsent: boolean): string {
  const dropped = keepUnsent ? `WHERE NOT ${UNSENT_OBJECT}` : '';
  return (
    `SELECT local_path AS path FROM attachments WHERE local_path IS NOT NULL AND object_id IN (SELECT id FROM objects ${dropped}) ` +
    `UNION SELECT wav_path AS path FROM objects ${dropped ? `${dropped} AND` : 'WHERE'} wav_path IS NOT NULL`
  );
}

/**
 * The statements, in order. Keeping the unsent ones:
 *  - they lose what only made sense in the old Vault (Collection, Canvas place, pins,
 *    tags) and are marked to push again, file and all, as new to the new Vault;
 *  - a kept Object's attachment that was never on this phone can't be sent, so it goes;
 *  - a kept attachment's `file_path` goes back to its `local_path` (v0.31.19): the path it
 *    held names a file in the Vault the phone is leaving, and an upload still in flight
 *    across this switch must not be able to clear the flag this sets
 *    (`db/pushSql.ts`). Every row that survives the delete above has a `local_path`;
 *  - everything else, and the old Vault's tags, Collections, relationships and Deletion
 *    Markers, is removed; the sync state is cleared so the next pull starts from zero.
 * v0.35 round 13, the phone's own text kept in `sync_meta`:
 *  - phone copies (`db/phoneCopySql.ts`): kept with a kept note; a copy whose note is
 *    removed has already become a note of its own (`applyVaultSwitch` runs the rescue
 *    first). Starting fresh removes them all, so no text of the old Vault stays hidden on
 *    the phone; the question counted them (`localDataSummary`);
 *  - refusal records go either way: they describe the old Vault's desktop;
 *  - a rescue marker goes with its note.
 * Foreign keys are on: deleting an Object cascades to its ext rows, attachments and tag
 * links, and Objects are deleted before the Collections they point at.
 */
export function vaultSwitchStatements(keepUnsent: boolean): string[] {
  const keep = keepUnsent
    ? [
        `UPDATE objects SET primary_collection_id = NULL, canvas_id = NULL, canvas_x = NULL, canvas_y = NULL, pinned = 0, list_pinned = 0, needs_push = 1 WHERE ${UNSENT_OBJECT}`,
        `DELETE FROM objects WHERE needs_push = 0`,
        `DELETE FROM attachments WHERE local_path IS NULL`,
        `UPDATE attachments SET needs_push = 1, file_path = local_path`,
      ]
    : [`DELETE FROM objects`];
  return [
    ...keep,
    `DELETE FROM object_tags`,
    `DELETE FROM tags`,
    `DELETE FROM collections`,
    `DELETE FROM relationships`,
    `DELETE FROM stream_tombstones`,
    // v0.37.1 round 6 (review S-1): learned spellings belong to a Vault (synced through its
    // desktop), so they go either way; unsent ones would otherwise be pushed into the new Vault.
    `DELETE FROM romanize_overrides`,
    `DELETE FROM sync_meta WHERE key IN (${SYNC_STATE_KEYS.map((k) => `'${k}'`).join(', ')})`,
    ...(keepUnsent ? [] : [metaPrefixDelete(PHONE_COPY_KEY_PREFIX)]),
    metaPrefixDelete(PUSH_REFUSAL_KEY_PREFIX),
    `${metaPrefixDelete(PHONE_COPY_RESCUE_KEY_PREFIX)} AND substr(key, ${PHONE_COPY_RESCUE_KEY_PREFIX.length + 1}) NOT IN (SELECT id FROM objects)`,
  ];
}

function metaPrefixDelete(prefix: string): string {
  return `DELETE FROM sync_meta WHERE substr(key, 1, ${prefix.length}) = '${prefix}'`;
}

/** Records the Vault the phone's notes now belong to. */
export const SET_DATA_VAULT_SQL =
  'INSERT INTO sync_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value';

/** An authenticated desktop re-minted the ID of the same Vault. Keep all of its data. */
export async function applyVaultIdChange(exec: SqlExec, oldId: string, newId: string, receipt: string): Promise<void> {
  const current = (await exec('SELECT value FROM sync_meta WHERE key = ?', [DATA_VAULT_KEY])).rows[0]?.value;
  if (typeof current === 'string' && current !== '' && current !== oldId && current !== newId) {
    throw new Error('Local notes belong to a different Vault');
  }
  const scope = await readVaultSettingScope(exec, oldId);
  await exec(SET_DATA_VAULT_SQL, [SETTINGS_VAULT_ALIAS_PREFIX + newId, scope]);
  await exec(SET_DATA_VAULT_SQL, [DATA_VAULT_KEY, newId]);
  await exec(SET_DATA_VAULT_SQL, [COMMITTED_PAIRING_KEY, receipt]);
}

/**
 * The whole switch, inside the caller's transaction: read the files to remove, turn the
 * phone copies a kept switch would orphan into notes (round 13), run the statements and
 * record the new Vault. Returns the files to delete after the commit.
 */
export async function applyVaultSwitch(
  exec: SqlExec,
  newVaultId: string,
  keepUnsent: boolean,
  opts: { now: number; newId: () => string },
): Promise<string[]> {
  const files: string[] = [];
  for (const row of (await exec(droppedFilesSql(keepUnsent))).rows) {
    if (typeof row.path === 'string') files.push(row.path);
  }
  if (keepUnsent) await rescuePhoneCopies(exec, { kind: 'vault-switch' }, { reason: 'vault-switch', ...opts });
  for (const sql of vaultSwitchStatements(keepUnsent)) await exec(sql);
  await exec(SET_DATA_VAULT_SQL, [DATA_VAULT_KEY, newVaultId]);
  return files;
}

/** Apply the chosen Vault change and record its credential in the same transaction. */
export async function applyVaultPairing(
  exec: SqlExec,
  vaultId: string,
  keepUnsent: boolean | null,
  opts: { deviceId: string; now: number; newId: () => string; confirmed?: VaultPairingChoiceSnapshot },
): Promise<string[]> {
  let files: string[] = [];
  const existing = await readLocalVaultIdentity(exec);
  if (keepUnsent === null) {
    if (existing.vaultId !== vaultId) {
      const objects = await exec('SELECT 1 FROM objects LIMIT 1');
      const copies = await exec(COUNT_PHONE_COPIES_SQL);
      if (objects.rows.length > 0 || Number(copies.rows[0]?.n) > 0) throw new VaultContentsChangedError();
      // An empty phone may still have a previous Vault's cursor, vocabulary or overrides.
      files = await applyVaultSwitch(exec, vaultId, false, opts);
    }
  } else {
    if (!opts.confirmed || existing.vaultId !== opts.confirmed.vaultId || existing.receipt !== opts.confirmed.receipt) {
      throw new VaultContentsChangedError();
    }
    // A newly captured or edited item needs its own choice before it can be dropped or moved.
    const confirmed = new Set(opts.confirmed.unsent);
    const pending = await unsentVaultSnapshot(exec);
    if (pending.some((item) => !confirmed.has(item))) throw new VaultContentsChangedError();
    files = await applyVaultSwitch(exec, vaultId, keepUnsent, opts);
  }
  await exec(SET_DATA_VAULT_SQL, [COMMITTED_PAIRING_KEY, opts.deviceId]);
  return files;
}
