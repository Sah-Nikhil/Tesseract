// v0.31.15 (ADR-0051): what the phone's database does when it is paired with a Vault
// other than the one its notes came from. Pure strings, so `scripts/lib/` can run them
// against a real SQLite engine with the phone's foreign keys on (op-sqlite can't load
// in jest). Applied in one transaction by `db/vault-switch.ts`.

/** The key in `sync_meta` naming the Vault this phone's notes came from. In the database,
 *  not in the pairing: a Disconnect or a revoke forgets the pairing, and the next pairing
 *  still has to know where the notes on the phone belong. */
export const DATA_VAULT_KEY = 'tesseract.dataVaultId';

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
    `DELETE FROM sync_meta WHERE key IN (${SYNC_STATE_KEYS.map((k) => `'${k}'`).join(', ')})`,
  ];
}

/** Records the Vault the phone's notes now belong to. */
export const SET_DATA_VAULT_SQL =
  'INSERT INTO sync_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value';
