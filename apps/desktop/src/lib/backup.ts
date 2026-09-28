// Snapshot folder names on a backup drive (`TesseractBackups/<name>/`), both UTC:
//
// - `YYYY-MM-DDTHH-MM-SS`, what `backup.rs`'s `stamp_from_ms` writes since v0.30.11.
// - `YYYY-MM-DD-HHmm`, what it wrote before. Snapshots already on a drive keep it.
//
// Until v0.30.11 this file's parser (then inside Settings.tsx) read only the first
// shape while Rust wrote only the second, so every row showed its raw UTC name.

const CURRENT = /^(\d{4})-(\d{2})-(\d{2})T(\d{2})-(\d{2})-(\d{2})$/;
const BEFORE_V0_30_11 = /^(\d{4})-(\d{2})-(\d{2})-(\d{2})(\d{2})$/;

/** The moment a snapshot was taken, or `null` for a folder named by hand. */
export function parseSnapshotName(name: string): Date | null {
  const m = CURRENT.exec(name) ?? BEFORE_V0_30_11.exec(name);
  if (!m) return null;
  const [y, mo, d, h, mi, s = 0] = m.slice(1).map(Number);
  return new Date(Date.UTC(y, mo - 1, d, h, mi, s));
}

/** A snapshot name as a local date and time; anything unparseable as it is. */
export function fmtSnapshot(name: string): string {
  const taken = parseSnapshotName(name);
  if (!taken) return name;
  return taken.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}
