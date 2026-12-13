import {
  FIXTURE_COLLECTIONS,
  FIXTURE_IMAGES_BASE64,
  FIXTURE_OBJECTS,
  FIXTURE_TAGS,
  fixtureDoc,
  silentWav,
} from './ui-fixture-data';

// The inserts run only on a phone, where a bad reference fails with a foreign key error
// in the middle of a seed. These catch it here. No spread or array destructuring: see
// the note at the top of `db/migrations.test.ts`.
describe('v0_35 the UI fixture', () => {
  it('v0_35 gives every Object its own id', () => {
    const ids = new Set(FIXTURE_OBJECTS.map((o) => o.id));
    expect(ids.size).toBe(FIXTURE_OBJECTS.length);
  });

  it('v0_35 files Objects only into Collections that exist', () => {
    const known = FIXTURE_COLLECTIONS.map((c) => c.id);
    for (const o of FIXTURE_OBJECTS) {
      if (o.collectionId) expect(known).toContain(o.collectionId);
    }
  });

  it('v0_35 tags Objects only with Tags that exist', () => {
    for (const o of FIXTURE_OBJECTS) {
      for (const tag of o.tags ?? []) expect(FIXTURE_TAGS).toContain(tag);
    }
  });

  it('v0_35 gives the Stream every kind of bubble', () => {
    const types = FIXTURE_OBJECTS.filter((o) => o.source === 'capture_stream').map((o) => o.type);
    for (const type of ['note', 'voice_memo', 'image', 'bookmark']) expect(types).toContain(type);
  });

  it('v0_35 builds a TipTap document with one paragraph per line', () => {
    const doc = JSON.parse(fixtureDoc(['one', 'two']));
    expect(doc.type).toBe('doc');
    expect(doc.content.map((n: { content: { text: string }[] }) => n.content[0].text)).toEqual(['one', 'two']);
  });

  it('v0_35 embeds real PNGs', () => {
    // The first eight bytes of every PNG, base64 encoded, start with this.
    expect(FIXTURE_IMAGES_BASE64['image-a'].startsWith('iVBORw0KGgo')).toBe(true);
    expect(FIXTURE_IMAGES_BASE64['image-b'].startsWith('iVBORw0KGgo')).toBe(true);
  });

  it('v0_35 writes a WAV whose header matches its length', () => {
    const wav = silentWav(8000);
    const text = (from: number, to: number) => String.fromCharCode.apply(null, Array.from(wav.slice(from, to)));
    expect(text(0, 4)).toBe('RIFF');
    expect(text(8, 12)).toBe('WAVE');
    expect(wav.length).toBe(44 + 16000);
    expect(new DataView(wav.buffer).getUint32(40, true)).toBe(16000);
  });
});
