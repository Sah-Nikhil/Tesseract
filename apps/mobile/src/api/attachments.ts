import { Directory, File, Paths } from 'expo-file-system';
import type { DB } from '@op-engineering/op-sqlite';

import { api } from './client';
import { listAttachmentsForObject } from '../db/queries';
import { createLimiter } from '../lib/limiter';

const ATTACHMENTS_DIR = new Directory(Paths.document, 'attachments');

/** Attachment id to its download in flight (v0.31.12, see `ensureAttachmentDownloaded`). */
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
  let rows = await listAttachmentsForObject(db, objectId);

  if (rows.length === 0) {
    // First time this object's attachments have been seen locally — pull metadata.
    try {
      const remote = await api.listAttachments(objectId);
      if (remote.length === 0) return null;
      await db.transaction(async (tx) => {
        for (const a of remote) {
          await tx.execute(
            'INSERT OR IGNORE INTO attachments (id, object_id, file_path, mime_type, extracted_text, created_at, downloaded) ' +
              'VALUES (?, ?, ?, ?, ?, ?, 0)',
            [a.id, a.objectId, a.filePath, a.mimeType, a.extractedText, a.createdAt],
          );
        }
      });
      rows = await listAttachmentsForObject(db, objectId);
    } catch {
      return null; // desktop unreachable — try again next render
    }
  }

  const primary = rows[0];
  if (!primary) return null;
  if (primary.downloaded && primary.localPath) return primary.localPath;

  // v0.31.12: one download per attachment at a time. The Stream asks again every 4 s
  // and the image and memo screens ask for the same file; now that the response is
  // written to disk as it arrives, a second asker would write the same file under the
  // first, and a failure of either would delete what the other is still writing.
  const running = downloads.get(primary.id);
  if (running) return running;
  // v0.31.15: two at a time (`lib/limiter.ts`). A fresh pull asks for every photo and
  // memo on screen at once, and on a slow link none of them finished.
  const download = downloadTurn(() => downloadToDisk(db, primary.id, primary.mimeType)).finally(() => {
    downloads.delete(primary.id);
  });
  downloads.set(primary.id, download);
  return download;
}

/**
 * v0.31.12: the desktop's response goes straight into the file (`api.downloadAttachment`),
 * never through memory. `downloaded` is set only after the whole file arrived, so a
 * half-written file is never shown; it is removed, and the next render starts again.
 */
async function downloadToDisk(db: DB, id: string, mimeType: string | null): Promise<string | null> {
  const dest = new File(ATTACHMENTS_DIR, `${id}.${extFromMime(mimeType)}`);
  try {
    ATTACHMENTS_DIR.create({ idempotent: true, intermediates: true });
    await api.downloadAttachment(id, dest);
    await db.execute('UPDATE attachments SET local_path = ?, downloaded = 1 WHERE id = ?', [dest.uri, id]);
    return dest.uri;
  } catch {
    try {
      if (dest.exists) dest.delete();
    } catch {
      // best-effort; the next download overwrites it
    }
    return null; // try again next render
  }
}

/** D4 step 2: a tombstone/hard-delete pull removes cached files too, not just rows. */
export async function deleteCachedAttachmentFiles(db: DB, objectId: string): Promise<void> {
  const rows = await listAttachmentsForObject(db, objectId);
  for (const a of rows) {
    if (a.localPath) {
      try {
        new File(a.localPath).delete();
      } catch {
        // best-effort — a missing file is not an error
      }
    }
  }
}

