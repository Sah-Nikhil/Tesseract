import { Directory, File, Paths } from 'expo-file-system';
import type { DB } from '@op-engineering/op-sqlite';

import { apiForPairing } from './client';
import { assertBound, bindToPairing } from '../db/pairingBound';
import { listAttachmentsForObject } from '../db/queries';
import { createLimiter } from '../lib/limiter';
import { getCredentialGeneration, isCredentialCurrent, loadPairing } from '../lib/pairing-store';
import { uuidv7 } from '../lib/uuid';

const ATTACHMENTS_DIR = new Directory(Paths.document, 'attachments');

/** Pairing and attachment id to its download in flight. */
const downloads = new Map<string, Promise<string | null>>();
const downloadTurn = createLimiter(2);

/** v0.31.15: how many files are coming down from the desktop right now, for
 *  Disconnect's warning. */
export function downloadsInFlight(): number {
  return downloads.size;
}

function extFromMime(mime: string | null): string {
  if (!mime) return 'bin';
  const sub = mime.split('/')[1] ?? 'bin';
  return sub === 'jpeg' ? 'jpg' : sub;
}

/**
 * D4/§5.7: lazy download — call this the first time a view needs to render an
 * attachment. Ensures local metadata rows exist for the object (fetching them
 * from `GET /objects/:id/attachments` if this is the first time this object's
 * attachments have been seen), then downloads any not-yet-downloaded file.
 * Returns the local file URI for the object's primary (first) attachment, or
 * `null` if it has none / the download hasn't completed yet.
 */
export async function ensureAttachmentDownloaded(db: DB, objectId: string): Promise<string | null> {
  const generation = getCredentialGeneration();
  const isCurrent = () => isCredentialCurrent(generation);
  if (!isCurrent()) return null;
  let rows = await listAttachmentsForObject(db, objectId);
  if (!isCurrent()) return null;
  const existing = rows[0];
  if (existing?.downloaded && existing.localPath) return existing.localPath;

  try {
    const pairing = await loadPairing();
    if (!pairing) return null;
    const binding = { vaultId: pairing.vaultId, isCurrent };
    await assertBound(db.execute, binding);
    const pairedDb = bindToPairing(db, binding);
    const api = apiForPairing(generation);
    if (rows.length === 0) {
      // First time this Object's attachments have been seen locally.
      const remote = await api.listAttachments(objectId);
      if (remote.length === 0) return null;
      await pairedDb.transaction(async (tx) => {
        for (const a of remote) {
          await tx.execute(
            'INSERT OR IGNORE INTO attachments (id, object_id, file_path, mime_type, extracted_text, created_at, downloaded) ' +
              'VALUES (?, ?, ?, ?, ?, ?, 0)',
            [a.id, a.objectId, a.filePath, a.mimeType, a.extractedText, a.createdAt],
          );
        }
      });
      rows = await listAttachmentsForObject(db, objectId);
    }

    const primary = rows[0];
    if (!isCurrent() || !primary) return null;
    if (primary.downloaded && primary.localPath) return primary.localPath;

    // Calls for the same pairing share their transfer. Another pairing can have the same ID.
    const key = `${generation}:${primary.id}`;
    let download = downloads.get(key);
    if (!download) {
      download = downloadTurn(() => downloadToDisk(pairedDb, primary, api)).finally(() => downloads.delete(key));
      downloads.set(key, download);
    }
    const uri = await download;
    return isCurrent() ? uri : null;
  } catch {
    return null; // try again next render
  }
}

/**
 * v0.31.12: the desktop's response goes straight into the file (`api.downloadAttachment`),
 * never through memory. `downloaded` is set only after the whole file arrived, so a
 * half-written file is never shown; it is removed, and the next render starts again.
 */
async function downloadToDisk(
  db: DB,
  attachment: Awaited<ReturnType<typeof listAttachmentsForObject>>[number],
  api: ReturnType<typeof apiForPairing>,
): Promise<string | null> {
  // Allocate a unique path even across process restarts. A late native transfer owns only this file.
  const dest = new File(ATTACHMENTS_DIR, `${uuidv7()}.${extFromMime(attachment.mimeType)}`);
  let attached = false;
  try {
    ATTACHMENTS_DIR.create({ idempotent: true, intermediates: true });
    await api.downloadAttachment(attachment.id, dest);
    await db.transaction(async (tx) => {
      const result = await tx.execute(
        'UPDATE attachments SET local_path = ?, downloaded = 1 ' +
          'WHERE id = ? AND object_id = ? AND file_path = ? AND downloaded = 0 AND needs_push = 0',
        [dest.uri, attachment.id, attachment.objectId, attachment.filePath],
      );
      attached = result.rowsAffected > 0;
      await tx.commit();
    });
    return attached ? dest.uri : null;
  } catch {
    return null; // try again next render
  } finally {
    // If commit itself failed, keep the file. SQLite may have committed before reporting the error.
    if (!attached) deleteCachedAttachmentFiles([dest.uri]);
  }
}

/** Delete transfer-owned files or paths released by a committed tombstone. */
export function deleteCachedAttachmentFiles(paths: readonly string[]): void {
  for (const path of paths) {
    try {
      new File(path).delete();
    } catch {
      // best effort
    }
  }
}

