// v0.35: turns a test build into a phone holding only the invented Vault, for the UI
// review screenshots (`docs/ops/visual-tests.md`). It runs only when the build sets
// EXPO_PUBLIC_UI_FIXTURE=1, which nothing but the test build script does;
// `scripts/lib/mobile-ui-fixture.test.ts` fails if a release path ever sets it.
//
// Two guards, because the screenshots go to outside review models:
//   - **Nothing leaves the phone.** `fetch` always fails here, so a fake pairing can
//     never reach a real desktop, even one that mDNS finds on the same Wi-Fi.
//   - **It never writes over anything.** A database holding any Object is left alone.
import { Directory, File, Paths } from 'expo-file-system';

import { getDb, nowMs } from '@/db';
import { flattenTiptap } from '@/db/flatten';
import { loadPairing, savePairing } from '@/lib/pairing-store';

import {
  DAY,
  FIXTURE_COLLECTIONS,
  FIXTURE_IMAGES_BASE64,
  FIXTURE_OBJECTS,
  FIXTURE_TAGS,
  fixtureDoc,
  silentWav,
} from './ui-fixture-data';

function base64ToBytes(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/** Writes the placeholder files once, and returns where each one landed. */
function writeAttachmentFiles(): Record<'image-a' | 'image-b' | 'audio', { uri: string; mime: string }> {
  const dir = new Directory(Paths.document, 'ui-fixture');
  dir.create({ intermediates: true, idempotent: true });
  const write = (name: string, bytes: Uint8Array) => {
    const file = new File(dir, name);
    file.create({ overwrite: true });
    file.write(bytes);
    return file.uri;
  };
  return {
    'image-a': {
      uri: write('image-a.png', base64ToBytes(FIXTURE_IMAGES_BASE64['image-a'])),
      mime: 'image/png',
    },
    'image-b': {
      uri: write('image-b.png', base64ToBytes(FIXTURE_IMAGES_BASE64['image-b'])),
      mime: 'image/png',
    },
    audio: { uri: write('silence.wav', silentWav()), mime: 'audio/wav' },
  };
}

async function seed(now: number): Promise<void> {
  const db = await getDb();
  const existing = await db.execute('SELECT COUNT(*) AS n FROM objects');
  if (Number(existing.rows[0]?.n ?? 0) > 0) return;

  const files = writeAttachmentFiles();

  for (const c of FIXTURE_COLLECTIONS) {
    await db.execute('INSERT INTO collections (id, name, created_by, created_at) VALUES (?, ?, ?, ?)', [
      c.id,
      c.name,
      c.createdBy,
      now - 30 * DAY,
    ]);
  }
  for (const name of FIXTURE_TAGS) {
    await db.execute('INSERT INTO tags (id, name) VALUES (?, ?)', [`tag-${name}`, name]);
  }

  for (const o of FIXTURE_OBJECTS) {
    const at = now - o.ageMs;
    const content = o.url ?? (o.paragraphs ? fixtureDoc(o.paragraphs) : null);
    const contentText = o.paragraphs ? flattenTiptap(fixtureDoc(o.paragraphs)) : null;
    await db.execute(
      `INSERT INTO objects (id, type, title, ai_title, ai_summary, content, content_text, source,
         created_at, modified_at, primary_collection_id, list_pinned, ai_enriched_by, duration_ms)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'desktop', ?)`,
      [
        o.id,
        o.type,
        o.title,
        o.aiTitle ?? null,
        o.aiSummary ?? null,
        content,
        contentText,
        o.source,
        at,
        at,
        o.collectionId ?? null,
        o.listPinned ? 1 : 0,
        o.durationMs ?? null,
      ],
    );
    for (const tag of o.tags ?? []) {
      await db.execute('INSERT INTO object_tags (object_id, tag_id) VALUES (?, ?)', [o.id, `tag-${tag}`]);
    }
    if (o.taskStatus) {
      await db.execute('INSERT INTO object_ext_task (object_id, status) VALUES (?, ?)', [o.id, o.taskStatus]);
    }
    if (o.comment) {
      await db.execute('INSERT INTO object_ext_bookmark (object_id, comment) VALUES (?, ?)', [o.id, o.comment]);
    }
    if (o.attachment) {
      const file = files[o.attachment];
      await db.execute(
        `INSERT INTO attachments (id, object_id, file_path, mime_type, created_at, local_path, downloaded)
         VALUES (?, ?, ?, ?, ?, ?, 1)`,
        [`att-${o.id}`, o.id, `ui-fixture/${o.attachment}`, file.mime, at, file.uri],
      );
    }
  }

  // The sync dot reads these, so it shows a healthy phone rather than "never synced".
  await db.execute('INSERT OR REPLACE INTO sync_meta (key, value) VALUES (?, ?)', [
    'tesseract.lastSyncAt',
    String(now - 240_000),
  ]);
  await db.execute('INSERT OR REPLACE INTO sync_meta (key, value) VALUES (?, ?)', ['tesseract.lastSyncStatus', 'ok']);
}

export async function installUiFixture(): Promise<void> {
  globalThis.fetch = () => Promise.reject(new TypeError('UI fixture build: the network is off'));

  await seed(nowMs());

  // Past the pairing gate, with an address nothing listens on and a token nothing accepts.
  if (!(await loadPairing())) {
    await savePairing({
      tsAddr: null,
      lanAddr: '127.0.0.1',
      port: 9,
      vaultId: 'ui-fixture',
      token: 'ui-fixture',
      deviceId: 'ui-fixture',
      desktopName: 'Test desktop',
    });
  }
}
