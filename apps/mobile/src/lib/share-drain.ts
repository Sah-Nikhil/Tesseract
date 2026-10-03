import { Directory, File, Paths } from 'expo-file-system';
import type { DB } from '@op-engineering/op-sqlite';

import { listSpoolEntries, removeSpoolEntry, shareLog, sweepSpool } from '@modules/share-intent';

import { describeFailure } from '@/ai/pipelineStage';
import { getDb } from '@/db';
import { createCapture, createLocalAttachment, getObject, listAttachmentsForObject, queueSharedCapture } from '@/db/queries';
import { uuidv7 } from '@/lib/uuid';

import { parseSpoolEntry, planShare, type SharePlan } from './share-classify';
import { currentTranscriptionMode } from './transcription-mode-store';

// v0.31 (ADR-0048): turns spooled shares into captures. Runs from the headless task
// (`apps/mobile/index.ts`, "Send right away"), and before every automatic sync
// (`api/use-sync-trigger.ts`), which covers "Wait until I open Tesseract".
//
// A drain can be killed at any point: Android reclaims a headless task whenever it
// likes. So every step checks whether it already happened, and an entry leaves the
// spool only after its capture is complete. The spool id is the Object id, which is
// what makes "already happened" a lookup.

const ATTACHMENTS_DIR = new Directory(Paths.document, 'attachments');

export interface DrainResult {
  drained: number;
  /** Removed without a capture: nothing Tesseract can store. */
  skipped: number;
  /** Left in the spool, to be tried again next drain. */
  failed: number;
}

let inFlight: Promise<DrainResult> | null = null;

/** Joins a drain already running. The headless task and the app share one JS runtime,
 *  so without this a share landing during an app-open drain could insert twice. */
export function drainShareInbox(): Promise<DrainResult> {
  inFlight ??= drainOnce().finally(() => {
    inFlight = null;
  });
  return inFlight;
}

/** v0.31.13: a drain that lists the spool after this call, for entries just written
 *  (the Attach button's picks). Joining a drain already running would miss them: it
 *  listed the spool before they were committed, and the next drain can be a minute
 *  away. So this waits that one out and then drains. */
export async function drainNewShareEntries(): Promise<DrainResult> {
  if (inFlight) await inFlight.catch(() => undefined);
  return drainShareInbox();
}

async function drainOnce(): Promise<DrainResult> {
  const result: DrainResult = { drained: 0, skipped: 0, failed: 0 };
  const raws = listSpoolEntries();
  if (raws.length > 0) {
    const db = await getDb();
    // v0.31.11 (ADR-0050): read once per drain, after the stored value has loaded. The
    // headless task can run this with no screen ever mounted, so nothing else has.
    const mode = await currentTranscriptionMode();
    for (const raw of raws) {
      const parsed = parseSpoolEntry(raw);
      if ('error' in parsed) {
        // Left on disk: it is the only copy of what was shared.
        shareLog(`drain: unreadable entry kept (${parsed.error})`);
        result.failed++;
        continue;
      }
      const { entry } = parsed;
      const plan = planShare(entry, mode);
      if (!plan) {
        shareLog(`drain: ${entry.id} has no Object Type, removed`);
        removeSpoolEntry(entry.id);
        result.skipped++;
        continue;
      }
      try {
        await applyPlan(db, plan);
        removeSpoolEntry(entry.id);
        result.drained++;
      } catch (e) {
        shareLog(`drain: ${entry.id} failed, kept: ${describeFailure(e)}`);
        result.failed++;
      }
    }
  }
  const swept = sweepSpool();
  if (raws.length > 0 || swept > 0) {
    shareLog(`drain: ${result.drained} saved, ${result.skipped} skipped, ${result.failed} kept, ${swept} swept`);
  }
  return result;
}

async function applyPlan(db: DB, plan: SharePlan): Promise<void> {
  if (!(await getObject(db, plan.id))) {
    // Unqueued even when it is a voice note: queued now, the pipeline could reach it
    // before its audio exists and fail it for good (`QUEUE_SHARED_CAPTURE_SQL`).
    await createCapture(db, {
      id: plan.id,
      type: plan.type,
      title: plan.title,
      content: plan.content,
      comment: plan.comment,
      createdAt: plan.createdAt,
      // v0.31.17 (ADR-0050): the mode when this share was drained, on the memo, so its
      // transcribe step decides from it rather than from the setting as it stands then.
      ...(plan.modeAtCapture ? { transcriptionModeAtCapture: plan.modeAtCapture } : {}),
      // v0.31.11: a voice note shared in `desktop` mode is marked for the desktop here
      // and is never queued below (its plan carries no stage).
      ...(plan.transcriptBy ? { transcriptBy: plan.transcriptBy } : {}),
    });
  }
  if (plan.attachment && (await listAttachmentsForObject(db, plan.id)).length === 0) {
    const dest = await moveIntoAttachments(plan.id, plan.attachment);
    await createLocalAttachment(db, {
      id: uuidv7(),
      objectId: plan.id,
      localPath: dest.uri,
      mimeType: plan.attachment.mime,
    });
  }
  if (plan.pendingPipeline) await queueSharedCapture(db, plan.id, plan.pendingPipeline);
}

/** The destination is named after the Object, so a drain killed between the move and
 *  the insert finds the file where it left it. */
async function moveIntoAttachments(objectId: string, att: NonNullable<SharePlan['attachment']>): Promise<File> {
  ATTACHMENTS_DIR.create({ idempotent: true, intermediates: true });
  const dest = new File(ATTACHMENTS_DIR, `share-${objectId}.${extensionFor(att.name, att.mime)}`);
  const src = new File(att.uri);
  if (!src.exists) {
    if (dest.exists) return dest;
    throw new Error('The shared file is missing from the spool.');
  }
  await src.move(dest);
  return dest;
}

function extensionFor(name: string, mime: string): string {
  const dot = name.lastIndexOf('.');
  const fromName = dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
  if (/^[a-z0-9]{1,8}$/.test(fromName)) return fromName;
  const sub = mime.split('/')[1]?.split(';')[0]?.trim().toLowerCase() ?? '';
  if (sub === 'jpeg') return 'jpg';
  return /^[a-z0-9]{1,8}$/.test(sub) ? sub : 'bin';
}
