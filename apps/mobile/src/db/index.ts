import { open, type DB } from '@op-engineering/op-sqlite';
import { Paths } from 'expo-file-system';
import { Platform } from 'react-native';

import { rebaseContainerPaths } from './containerPathsSql';
import { MIGRATIONS } from './migrations';
import { runMigrations, type MigrationDb } from './migrationRunner';
import { awaitTransactionCommit, queueTopLevelWrites } from './queuedWrites';

// v0.11 D3: `PRAGMA user_version`-loop migration runner — same pattern as desktop's
// `apps/desktop/src-tauri/src/db/mod.rs`, just in TS over op-sqlite. One connection
// for the app's lifetime (op-sqlite is JSI/synchronous-capable, no pooling needed
// at this scale).
let openingDb: Promise<DB> | null = null;

// v0.37.1 fix round 1 (B2): the runner lives in `migrationRunner.ts` (pure, tested on real
// SQLite); this file hands it the connection.
/** Idempotent — safe to call repeatedly; returns the same open connection. */
export function getDb(): Promise<DB> {
  openingDb ??= openDb().catch((e: unknown) => {
    openingDb = null;
    throw e;
  });
  return openingDb;
}

async function openDb(): Promise<DB> {
  const db = open({ name: 'tesseract.db' });
  // Desktop has set this since v0.1 (`db/mod.rs`); mobile never did. Neither does
  // op-sqlite: `SQLITE_DEFAULT_JOURNAL_MODE` appears in none of its build inputs —
  // not `android/CMakeLists.txt`, not `op-sqlite.podspec`, and not our own
  // `sqliteFlags` (package.json's `op-sqlite` block is `{ "fts5": true }` and
  // nothing else). So the phone ran on SQLite's compiled-in default: a rollback
  // journal, created and fsynced and deleted around *every* auto-commit statement.
  // That is the multiplier on the pull — `upsertFromServer` issues ~10 statements
  // per object and a page carries up to 500 of them. Must run outside a
  // transaction, and it is persistent: it converts the existing file once, on the
  // first launch after this release, and stays converted.
  await db.execute('PRAGMA journal_mode = WAL');
  // NOT redundant, and the reason is specific to how this app is configured.
  // op-sqlite compiles `SQLITE_DEFAULT_WAL_SYNCHRONOUS=1` (i.e. NORMAL under WAL)
  // only when its `performanceMode` toggle is on — see the `defaultSqliteFlags`
  // block in its `android/build.gradle` and the podspec's `optimizedCflags`. Ours
  // is off, so without this line WAL would still fsync on every commit and forfeit
  // most of the win above.
  //
  // What NORMAL costs: under WAL it fsyncs at checkpoints rather than at every
  // commit, so an OS crash or power loss (NOT an app crash) can drop the last
  // transactions. Acceptable here — every durable row on the phone is a replica the
  // next pull re-fetches, and the sync cursor is committed last on purpose
  // (`sync.ts` step 6), so a lost tail costs a re-pull. The one genuinely exposed
  // thing is a capture authored locally and not yet pushed.
  await db.execute('PRAGMA synchronous = NORMAL');
  // SQLite defaults this OFF per-connection — without it, every `ON DELETE
  // CASCADE` in the schema (attachments/object_tags → objects) silently doesn't
  // fire, leaking orphaned rows on every hard delete. Matches desktop's
  // `db/mod.rs`, which sets the same pragma for the same reason.
  await db.execute('PRAGMA foreign_keys = ON');
  await runMigrations(db as unknown as MigrationDb, MIGRATIONS);
  // iOS moves the app's folder on an update. Before anything reads a path: a memo whose WAV looks
  // missing is given up for good. All columns or none, so a WAV that is also the memo's
  // attachment stays recognisable as one (`WAV_IS_MEMO_AUDIO_SQL`).
  if (Platform.OS === 'ios') {
    await awaitTransactionCommit(db).transaction((tx) =>
      rebaseContainerPaths((sql, params) => tx.execute(sql, params), Paths.document.uri),
    );
  }
  // v0.37.1 round 12 (review of round 11, finding 1): every write made through this connection
  // outside a transaction waits for an open sync transaction instead of joining it, so a sync
  // that fails can never roll back a save the app already reported (`queuedWrites.ts`).
  return queueTopLevelWrites(awaitTransactionCommit(db));
}

export function nowMs(): number {
  return Date.now();
}
