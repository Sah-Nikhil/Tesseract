// iPhone only: file paths stored in the database, moved to the app's current folder.
//
// iOS gives the app's data folder a new name (`…/Containers/Data/Application/<UUID>/`) on an
// update or a reinstall over the top, and carries the files across. The rows keep whole URIs
// (`attachments.local_path`, `objects.wav_path`), so after an update every photo and memo would
// read as missing, and a memo waiting for transcription would fail for good. Android's folder
// never moves, so `db/index.ts` runs this on iOS only.
//
// Pure, so `scripts/lib/container-paths.test.ts` runs it on bun's SQLite.

const MARKER = '/Containers/Data/Application/';
const UUID_LENGTH = 36;

/** The app's data folder, `file:///…/Application/<UUID>/`, from a URI inside it, or null. */
export function containerRoot(uri: string): string | null {
  const at = uri.indexOf(MARKER);
  if (at < 0 || !uri.startsWith('file://')) return null;
  const end = at + MARKER.length + UUID_LENGTH;
  return uri[end] === '/' ? uri.slice(0, end + 1) : null;
}

/** Every column that can hold a path of this phone. `file_path` is the local path until the
 *  attachment is pushed, and must stay equal to `local_path` until then (`db/pushSql.ts`). */
const COLUMNS = [
  ['attachments', 'local_path'],
  ['attachments', 'file_path'],
  ['objects', 'wav_path'],
] as const;

/** One UPDATE per column. Parameters: the current root, twice. A row already there is untouched. */
export const REBASE_CONTAINER_PATHS_SQL = COLUMNS.map(([table, column]) => {
  const uuidEnd = `instr(${column}, '${MARKER}') + ${MARKER.length + UUID_LENGTH}`;
  return (
    `UPDATE ${table} SET ${column} = ? || substr(${column}, ${uuidEnd} + 1) ` +
    `WHERE substr(${column}, 1, 7) = 'file://' AND instr(${column}, '${MARKER}') > 0 ` +
    `AND substr(${column}, ${uuidEnd}, 1) = '/' AND instr(${column}, ?) <> 1`
  );
});

/** Points every stored path at the folder `documentUri` is in. */
export async function rebaseContainerPaths(
  execute: (sql: string, params: string[]) => Promise<unknown>,
  documentUri: string,
): Promise<void> {
  const root = containerRoot(documentUri);
  if (!root) return;
  for (const sql of REBASE_CONTAINER_PATHS_SQL) await execute(sql, [root, root]);
}
