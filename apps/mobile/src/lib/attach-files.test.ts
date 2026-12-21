import {
  ATTACH_MAX_BYTES,
  ATTACH_MIME_TYPES,
  attachToast,
  parsePickResult,
  pickNeedsPipeline,
  spooledFiles,
  type PickOutcome,
  type PickResult,
} from './attach-files';
import { objectTypeForMime, parseSpoolEntry, planShare } from './share-classify';
import { ATTACH_TOASTS, FIXED_TOASTS, TOAST_MAX_CHARS } from './toast-messages';

const ID = '0192f1c2-3b4d-7e8f-9a0b-1c2d3e4f5a6b';
const DIR = 'file:///data/user/0/com.v3sper.tesseract/files/share-inbox/' + ID;

function picked(...outcomes: PickOutcome[]): PickResult {
  return {
    status: 'picked',
    files: outcomes.map((outcome, i) => ({ id: `id-${i}`, name: `f${i}.pdf`, mime: 'application/pdf', outcome })),
  };
}

describe('v0_31_13 what the Attach picker offers', () => {
  test('v0_31_13 every offered type becomes an Object, and all four families are offered', () => {
    const types = ATTACH_MIME_TYPES.map((mime) => ({ mime, type: objectTypeForMime(mime.replace('*', 'x-example')) }));
    for (const t of types) expect(t).not.toEqual({ mime: t.mime, type: null });
    expect(new Set(types.map((t) => t.type))).toEqual(new Set(['image', 'pdf', 'video', 'voice_memo']));
  });

  test('v0_31_13 the picker is never a catch-all and matches the share target', () => {
    expect(ATTACH_MIME_TYPES).not.toContain('*/*');
    // The share manifest's SEND_MULTIPLE list (scripts/lib/share-manifest.test.ts).
    expect([...ATTACH_MIME_TYPES].sort()).toEqual(
      ['application/ogg', 'application/pdf', 'audio/*', 'image/*', 'video/*'].sort(),
    );
  });

  test('v0_31_13 the size limit is the share limit', () => {
    expect(ATTACH_MAX_BYTES).toBe(200_000_000);
  });
});

describe('v0_31_13 parsePickResult', () => {
  test('v0_31_13 reads a cancel, an error and a pick', () => {
    expect(parsePickResult('{"status":"cancelled"}')).toEqual({ status: 'cancelled' });
    expect(parsePickResult('{"status":"error","reason":"no_picker"}')).toEqual({ status: 'error', reason: 'no_picker' });
    expect(
      parsePickResult(
        JSON.stringify({
          status: 'picked',
          items: [
            { id: ID, name: 'a.pdf', mime: 'application/pdf', bytes: 10, outcome: 'spooled' },
            { name: 'b.mp4', mime: 'video/mp4', bytes: 3e8, outcome: 'too_large', id: ID },
          ],
        }),
      ),
    ).toEqual({
      status: 'picked',
      files: [
        { id: ID, name: 'a.pdf', mime: 'application/pdf', outcome: 'spooled' },
        { id: ID, name: 'b.mp4', mime: 'video/mp4', outcome: 'too_large' },
      ],
    });
  });

  test('v0_31_13 anything malformed is an error, never a throw', () => {
    expect(parsePickResult('')).toMatchObject({ status: 'error' });
    expect(parsePickResult('null')).toMatchObject({ status: 'error' });
    expect(parsePickResult('{"status":"picked"}')).toMatchObject({ status: 'error' });
    expect(parsePickResult('{"status":"what"}')).toMatchObject({ status: 'error' });
  });

  test('v0_31_13 an unknown outcome counts as failed, never as spooled', () => {
    const r = parsePickResult('{"status":"picked","items":[{"id":"x","name":"n","mime":"image/png","outcome":"maybe"},7]}');
    expect(r).toEqual({
      status: 'picked',
      files: [
        { id: 'x', name: 'n', mime: 'image/png', outcome: 'failed' },
        { id: null, name: '', mime: '', outcome: 'failed' },
      ],
    });
    expect(spooledFiles(r)).toEqual([]);
  });

  test('v0_31_13 a pick with no files is a cancel', () => {
    expect(parsePickResult('{"status":"picked","items":[]}')).toEqual({ status: 'cancelled' });
  });
});

describe('v0_31_13 the pick after the drain', () => {
  test('v0_31_13 only spooled files become captures', () => {
    expect(spooledFiles(picked('spooled', 'too_large', 'spooled', 'failed')).map((f) => f.id)).toEqual(['id-0', 'id-2']);
    expect(spooledFiles({ status: 'cancelled' })).toEqual([]);
  });

  test('v0_31_13 the pipeline runs only for a spooled audio file', () => {
    const audio = (outcome: PickOutcome): PickResult => ({
      status: 'picked',
      files: [
        { id: 'a', name: 'x.pdf', mime: 'application/pdf', outcome: 'spooled' },
        { id: 'b', name: 'v.opus', mime: 'audio/ogg', outcome },
      ],
    });
    expect(pickNeedsPipeline(audio('spooled'))).toBe(true);
    expect(pickNeedsPipeline(audio('too_large'))).toBe(false);
    expect(pickNeedsPipeline(picked('spooled'))).toBe(false);
  });

  test('v0_31_13 a picked file spools into the Object a share of it makes', () => {
    // The entry FilePick.kt writes: a share's file entry with no source app.
    const entryFor = (name: string, mime: string) => {
      const r = parseSpoolEntry(
        JSON.stringify({
          v: 1,
          id: ID,
          sharedAt: 1_759_200_000_000,
          kind: 'file',
          file: { name, mime, bytes: 1234, path: 'payload.bin' },
          dir: DIR,
        }),
      );
      if ('error' in r) throw new Error(r.error);
      return planShare(r.entry, 'phone');
    };
    expect(entryFor('IMG_1.jpg', 'image/jpeg')).toMatchObject({ id: ID, type: 'image', title: null, pendingPipeline: null });
    expect(entryFor('Q3 report.pdf', 'application/pdf')).toMatchObject({ type: 'pdf', title: 'Q3 report' });
    expect(entryFor('clip.mp4', 'video/mp4')).toMatchObject({ type: 'video', title: 'clip' });
    expect(entryFor('memo.m4a', 'audio/mp4')).toMatchObject({ type: 'voice_memo', title: null, pendingPipeline: 'decode' });
    expect(entryFor('IMG_1.jpg', 'image/jpeg')?.attachment).toEqual({
      uri: `${DIR}/payload.bin`,
      mime: 'image/jpeg',
      name: 'IMG_1.jpg',
    });
  });
});

describe('v0_31_13 the Attach toast', () => {
  test('v0_31_13 says nothing on a cancel, a double tap, or when everything attached', () => {
    expect(attachToast({ status: 'cancelled' })).toBeNull();
    expect(attachToast({ status: 'error', reason: 'busy' })).toBeNull();
    expect(attachToast(picked('spooled', 'spooled'))).toBeNull();
  });

  test('v0_31_13 a failure to open the picker is said', () => {
    expect(attachToast({ status: 'error', reason: 'no_picker' })).toBe(ATTACH_TOASTS.noPicker);
    expect(attachToast({ status: 'error', reason: 'unavailable' })).toBe(ATTACH_TOASTS.noPicker);
  });

  test('v0_31_19 says when the batch cap stopped the rest, not the files themselves', () => {
    // 20 files and 500 MB per attach, the same caps the share sheet applies
    // (`ShareItem.MAX_ITEMS`, `MAX_TOTAL_BYTES`).
    expect(attachToast(picked('spooled', 'batch_full', 'batch_full'))).toBe(
      '1 file attached. One attach takes 20 files and 500 MB at most.',
    );
    // One file can only hit this if it alone exhausted the batch, which MAX_BYTES
    // normally catches first — it still must not read as "couldn't be read".
    expect(attachToast(picked('batch_full'))).toBe('One attach takes 20 files and 500 MB at most.');
  });

  test('v0_31_13 counts what was attached and why the rest was not', () => {
    expect(attachToast(picked('spooled', 'spooled', 'too_large'))).toBe('2 files attached. 1 was over the 200 MB limit.');
    expect(attachToast(picked('spooled', 'unsupported', 'unsupported'))).toBe(
      "1 file attached. 2 aren't photos, PDFs, videos or audio.",
    );
    expect(attachToast(picked('spooled', 'failed'))).toBe("1 file attached. 1 couldn't be read.");
    expect(attachToast(picked('too_large', 'too_large'))).toBe('Nothing attached. 2 were over the 200 MB limit.');
    expect(attachToast(picked('spooled', 'too_large', 'failed'))).toBe(
      "1 file attached. 1 was over the 200 MB limit. 1 couldn't be read.",
    );
  });

  test('v0_31_13 one file that did not make it says why, about that file', () => {
    expect(attachToast(picked('too_large'))).toBe('That file is over the 200 MB limit.');
    expect(attachToast(picked('unsupported'))).toBe(ATTACH_TOASTS.unsupported);
    expect(attachToast(picked('failed'))).toBe(ATTACH_TOASTS.unreadable);
  });

  test('v0_31_13 every toast fits the two lines Android shows', () => {
    for (const s of Object.values(ATTACH_TOASTS)) expect(FIXED_TOASTS).toContain(s);
    const sizes = [0, 1, 2, 9, 10, 99];
    for (const a of sizes)
      for (const t of sizes)
        for (const u of sizes)
          for (const f of sizes) {
            const outcomes = [
              ...Array<PickOutcome>(a).fill('spooled'),
              ...Array<PickOutcome>(t).fill('too_large'),
              ...Array<PickOutcome>(u).fill('unsupported'),
              ...Array<PickOutcome>(f).fill('failed'),
            ];
            if (outcomes.length === 0) continue;
            const message = attachToast(picked(...outcomes));
            if (message === null) continue;
            expect({ message, fits: message.length <= TOAST_MAX_CHARS }).toEqual({ message, fits: true });
          }
  });

  test('v0_31_13 too many reasons fall back to the counts', () => {
    expect(attachToast(picked(...Array<PickOutcome>(12).fill('spooled'), 'too_large', 'unsupported', 'failed'))).toBe(
      '12 files attached. 3 were skipped.',
    );
  });
});
