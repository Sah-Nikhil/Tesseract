import {
  joinComments,
  objectTypeForMime,
  parseSpoolEntry,
  planShare,
  titleFromFileName,
  type SpoolEntry,
} from './share-classify';

const ID = '0192f1c2-3b4d-7e8f-9a0b-1c2d3e4f5a6b';
const DIR = 'file:///data/user/0/com.v3sper.tesseract/files/share-inbox/' + ID;

function raw(fields: Record<string, unknown>): string {
  return JSON.stringify({ v: 1, id: ID, sharedAt: 1_759_046_400_000, dir: DIR, ...fields });
}

function parsed(fields: Record<string, unknown>): SpoolEntry {
  const r = parseSpoolEntry(raw(fields));
  if ('error' in r) throw new Error(r.error);
  return r.entry;
}

describe('v0_31 parseSpoolEntry', () => {
  it('reads a text entry', () => {
    const e = parsed({ kind: 'text', text: 'hello', subject: 'S', sourcePackage: 'com.whatsapp' });
    expect(e).toMatchObject({ kind: 'text', text: 'hello', subject: 'S', sourcePackage: 'com.whatsapp' });
  });

  it('refuses a version it does not know', () => {
    // A future sheet writing v2 must not be half-read by this drain.
    expect(parseSpoolEntry(JSON.stringify({ v: 2, id: ID, sharedAt: 1, dir: DIR, kind: 'text', text: 'x' })))
      .toEqual({ error: 'unknown version 2' });
  });

  it('refuses an id that is not a UUIDv7', () => {
    // The id becomes the Object id; a v4 or a path would break ordering or idempotence.
    expect(parseSpoolEntry(raw({ id: '../../etc', kind: 'text', text: 'x' }))).toEqual({ error: 'bad id' });
    expect(parseSpoolEntry(raw({ id: '0192f1c2-3b4d-4e8f-9a0b-1c2d3e4f5a6b', kind: 'text', text: 'x' })))
      .toEqual({ error: 'bad id' });
  });

  it('refuses a file whose path leaves its folder', () => {
    const file = { name: 'a.png', mime: 'image/png', bytes: 3, path: '../other/a.png' };
    expect(parseSpoolEntry(raw({ kind: 'file', file }))).toEqual({ error: 'file entry without a usable file' });
  });

  it('refuses what is not JSON', () => {
    expect(parseSpoolEntry('{')).toEqual({ error: 'not JSON' });
  });
});

describe('v0_31 planShare, text', () => {
  it('makes a shared link a Bookmark, like the composer does', () => {
    const plan = planShare(parsed({ kind: 'text', text: 'Check this out https://x.com/a/status/1' }));
    expect(plan).toMatchObject({
      id: ID,
      type: 'bookmark',
      title: null,
      content: 'https://x.com/a/status/1',
      comment: 'Check this out',
      createdAt: 1_759_046_400_000,
      attachment: null,
    });
  });

  it('puts what was typed in the sheet before what the app sent', () => {
    const plan = planShare(parsed({ kind: 'text', text: 'via X https://x.com/a', comment: 'read later' }));
    expect(plan?.comment).toBe('read later\nvia X');
  });

  it('makes plain text a Note titled by its first line', () => {
    const plan = planShare(parsed({ kind: 'text', text: 'Groceries\nmilk\neggs' }));
    expect(plan?.type).toBe('note');
    expect(plan?.title).toBe('Groceries');
    expect(plan?.content).toContain('milk');
  });

  it('keeps two URLs a Note, as the composer does', () => {
    expect(planShare(parsed({ kind: 'text', text: 'https://a.test and https://b.test' }))?.type).toBe('note');
  });

  it('dates the capture when it was shared, not when it drained', () => {
    // "Wait until I open Tesseract" can drain hours later; the Stream orders by this.
    expect(planShare(parsed({ kind: 'text', text: 'x', sharedAt: 42 }))?.createdAt).toBe(42);
  });

  it('saves nothing for blank text', () => {
    expect(planShare(parsed({ kind: 'text', text: '   ' }))).toBeNull();
  });
});

describe('v0_31 planShare, files', () => {
  const file = (name: string, mime: string) => ({ kind: 'file', file: { name, mime, bytes: 10, path: name } });

  it('attaches a photo with no title, as the gallery picker does', () => {
    const plan = planShare(parsed(file('IMG_1.jpg', 'image/jpeg')));
    expect(plan).toMatchObject({ type: 'image', title: null, content: null });
    expect(plan?.attachment).toEqual({ uri: `${DIR}/IMG_1.jpg`, mime: 'image/jpeg', name: 'IMG_1.jpg' });
  });

  it('titles a PDF and a video by their file names', () => {
    expect(planShare(parsed(file('Q3 report.pdf', 'application/pdf')))).toMatchObject({
      type: 'pdf',
      title: 'Q3 report',
    });
    expect(planShare(parsed(file('clip.mp4', 'video/mp4')))).toMatchObject({ type: 'video', title: 'clip' });
  });

  it('queues a shared voice note for decoding, untitled like a recorded memo', () => {
    const plan = planShare(parsed(file('PTT-20260928-WA0001.opus', 'audio/ogg')));
    expect(plan).toMatchObject({ type: 'voice_memo', title: null, content: null, pendingPipeline: 'decode' });
  });

  it('never queues anything but audio for decoding', () => {
    expect(planShare(parsed(file('IMG_1.jpg', 'image/jpeg')))?.pendingPipeline).toBeNull();
    expect(planShare(parsed({ kind: 'text', text: 'https://a.test' }))?.pendingPipeline).toBeNull();
  });

  it('has no Object Type for other files', () => {
    expect(planShare(parsed(file('notes.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'))))
      .toBeNull();
  });
});

describe('v0_31 helpers', () => {
  it('maps MIME families, ignoring case and parameters', () => {
    expect(objectTypeForMime('IMAGE/PNG')).toBe('image');
    expect(objectTypeForMime('application/pdf; charset=binary')).toBe('pdf');
    expect(objectTypeForMime('video/3gpp')).toBe('video');
    expect(objectTypeForMime('audio/mpeg')).toBe('voice_memo');
    // Some apps label an Ogg Opus voice note as an application.
    expect(objectTypeForMime('application/ogg')).toBe('voice_memo');
    expect(objectTypeForMime('text/plain')).toBeNull();
  });

  it('strips only the last extension, and never empties a title', () => {
    expect(titleFromFileName('a.b.c.pdf')).toBe('a.b.c');
    expect(titleFromFileName('.bashrc')).toBe('.bashrc');
    expect(titleFromFileName('  ')).toBeNull();
  });

  it('drops empty comments', () => {
    expect(joinComments('  ', null)).toBeNull();
    expect(joinComments(undefined, 'x')).toBe('x');
  });
});

describe('v0_31_11 planShare, a voice note and the transcription mode', () => {
  const note = { kind: 'file', file: { name: 'PTT-1.opus', mime: 'audio/ogg', bytes: 10, path: 'PTT-1.opus' } };

  it('v0_31_11 both and phone queue it for decoding, unmarked, as before', () => {
    for (const mode of ['both', 'phone'] as const) {
      expect(planShare(parsed(note), mode)).toMatchObject({ pendingPipeline: 'decode', transcriptBy: null });
    }
    // No mode given is `both`.
    expect(planShare(parsed(note))).toMatchObject({ pendingPipeline: 'decode', transcriptBy: null });
  });

  it('v0_31_11 desktop queues nothing and marks it for the desktop, audio still attached', () => {
    const plan = planShare(parsed(note), 'desktop');
    expect(plan).toMatchObject({ type: 'voice_memo', pendingPipeline: null, transcriptBy: 'desktop_pending' });
    expect(plan?.attachment).toEqual({ uri: `${DIR}/PTT-1.opus`, mime: 'audio/ogg', name: 'PTT-1.opus' });
  });

  it('v0_31_11 the mode never marks anything that is not a voice note', () => {
    const photo = { kind: 'file', file: { name: 'a.jpg', mime: 'image/jpeg', bytes: 10, path: 'a.jpg' } };
    expect(planShare(parsed(photo), 'desktop')).toMatchObject({ pendingPipeline: null, transcriptBy: null });
    expect(planShare(parsed({ kind: 'text', text: 'hello' }), 'desktop')).toMatchObject({
      pendingPipeline: null,
      transcriptBy: null,
    });
  });
});
