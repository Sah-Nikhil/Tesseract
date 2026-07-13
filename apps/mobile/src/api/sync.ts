import { File } from 'expo-file-system';
import type { DB } from '@op-engineering/op-sqlite';
import type { IncomingObject, PatchRequest } from '@tesseract/shared';

import { api, ConflictError } from './client';
import { getDb } from '../db';
import {
  clearAttachmentNeedsPush,
  clearNeedsPush,
  hardDeleteObject,
  listPendingAttachmentPush,
  listPendingPush,
  replaceCollections,
  replaceTags,
  upsertFromServer,
} from '../db/queries';
import { deleteCachedAttachmentFiles } from './attachments';

const CURSOR_KEY = 'tesseract.syncCursor';

// v0.11 D4 — a plain in-memory + AsyncStorage-backed cursor would need another
// dependency; op-sqlite already gives us a durable KV surface via a one-row table,
// simplest option at this scale (a single cursor value, not a real settings store).
async function getCursor(db: DB): Promise<number> {
  const r = await db.execute('SELECT value FROM sync_meta WHERE key = ?', [CURSOR_KEY]);
  const raw = r.rows[0]?.value;
  return typeof raw === 'string' ? Number(raw) : 0;
}

async function setCursor(db: DB, value: number): Promise<void> {
  await db.execute(
    'INSERT INTO sync_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
    [CURSOR_KEY, String(value)],
  );
}

export interface SyncResult {
  pulled: number;
  pushed: number;
  attachmentsPushed: number;
  tombstonesApplied: number;
  errors: string[];
}

/**
 * D4: push-before-pull-cursor-commit. Order:
 *  1. Push every `needs_push=1` row (POST if never seen server-side is indistinguishable
 *     from PATCH at this layer — mobile always POSTs; the server's upsert-by-id makes a
 *     repeat POST of an already-existing row a safe no-op-if-identical / update otherwise).
 *  2. Pull `/objects?since=cursor` (paginate on `nextCursor` while present).
 *  3. Pull `/tombstones?since=cursor` — hard-delete matching local rows.
 *  4. Pull `/collections` (small table, wholesale replace).
 *  5. Store the envelope's `serverTime` as the new cursor — never a locally computed
 *     timestamp, to avoid clock skew corrupting the cursor (same reasoning as D7's
 *     server-side rule).
 * A failed push retries next cycle (its `needs_push` flag is simply still set).
 */
export async function runSync(): Promise<SyncResult> {
  const db = await getDb();
  const errors: string[] = [];
  let pushed = 0;

  // 1. Push.
  const pending = await listPendingPush(db);
  for (const obj of pending) {
    try {
      const incoming: IncomingObject = {
        id: obj.id,
        type: obj.type,
        title: obj.title,
        content: obj.content,
        source: obj.source,
        createdAt: obj.createdAt,
        modifiedAt: obj.modifiedAt,
        // v0.12 D4-D6: the on-device draft, when this row has one. `pendingPipeline`/
        // `wavPath` are deliberately absent here — this literal IS the push allowlist,
        // so a mobile-local-only column simply never gets added to it (D3/§6).
        ...(obj.aiEnrichedBy === 'mobile_draft'
          ? {
              aiTitle: obj.aiTitle,
              aiSummary: obj.aiSummary,
              aiEnrichedBy: obj.aiEnrichedBy,
              draftTags: obj.draftTags ?? [],
            }
          : {}),
      };
      await api.pushObject(incoming);
      await clearNeedsPush(db, obj.id);
      pushed += 1;
    } catch (e) {
      if (e instanceof ConflictError) {
        // Server row is newer — take it, drop the local edit (D4/IMPLEMENTATION_PLAN
        // LWW: single-writer-in-practice, no CRDT).
        await upsertFromServer(db, e.current);
      } else {
        errors.push(`push ${obj.id}: ${String(e)}`);
      }
    }
  }

  // 1b. Push pending attachments (D4 step 4/D7) — after object rows exist
  // server-side (the attachment's `objectId` must already be there).
  let attachmentsPushed = 0;
  const pendingAttachments = await listPendingAttachmentPush(db);
  for (const att of pendingAttachments) {
    if (!att.localPath) continue;
    try {
      const bytes = await new File(att.localPath).arrayBuffer();
      const uploaded = await api.putAttachment(att.id, att.objectId, new Uint8Array(bytes), att.mimeType ?? 'application/octet-stream');
      await clearAttachmentNeedsPush(db, att.id, uploaded.filePath);
      attachmentsPushed += 1;
    } catch (e) {
      errors.push(`attachment ${att.id}: ${String(e)}`);
    }
  }

  // 2. Pull objects, paginating on nextCursor.
  const cursor = await getCursor(db);
  let since = cursor;
  let pulled = 0;
  let serverTime = cursor;
  for (;;) {
    const page = await api.listObjectsSince(since);
    for (const obj of page.objects) {
      await upsertFromServer(db, obj);
      pulled += 1;
    }
    serverTime = page.serverTime;
    if (page.nextCursor == null) break;
    since = page.nextCursor;
  }

  // 3. Tombstones — hard-delete the row AND its cached attachment files (D4 step 2/§5.7).
  const tombstones = await api.listTombstonesSince(cursor);
  for (const t of tombstones) {
    await deleteCachedAttachmentFiles(db, t.objectId);
    await hardDeleteObject(db, t.objectId);
  }

  // 4. Collections + tag vocabulary (wholesale — both small tables; per-object tag
  // membership and relationships are fetched on demand instead, D11/§v0.11 scope cut).
  try {
    const collections = await api.listCollections();
    await replaceCollections(db, collections);
  } catch (e) {
    errors.push(`collections: ${String(e)}`);
  }
  try {
    const tags = await api.listTags();
    await replaceTags(db, tags);
  } catch (e) {
    errors.push(`tags: ${String(e)}`);
  }

  // 5. Commit the cursor last, after everything above succeeded.
  await setCursor(db, serverTime);

  return { pulled, pushed, attachmentsPushed, tombstonesApplied: tombstones.length, errors };
}

/** D11: apply a mobile edit — LWW check happens server-side (409 -> take server row). */
export async function pushPatch(db: DB, id: string, patch: PatchRequest): Promise<void> {
  try {
    const updated = await api.patchObject(id, patch);
    await upsertFromServer(db, updated);
  } catch (e) {
    if (e instanceof ConflictError) {
      await upsertFromServer(db, e.current);
    } else {
      throw e;
    }
  }
}
