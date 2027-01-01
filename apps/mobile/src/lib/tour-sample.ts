// v0.46: the invented things in the phone tour's small app, and the search over them. Pure. Nothing here
// is stored, and nothing in the tour reads the phone's Vault.
import { MEMO_CLEAN, MEMO_TITLE, NEW_NOTE, type ObjectType, type TesseractObject, type TypeCount } from '@tesseract/shared';

export function sampleObject(id: string, type: ObjectType, extra: Partial<TesseractObject> = {}): TesseractObject {
  return {
    id,
    type,
    title: null,
    aiTitle: null,
    aiSummary: null,
    content: null,
    contentFormat: 'markdown',
    source: 'capture_stream',
    createdAt: 0,
    modifiedAt: 0,
    primaryCollectionId: null,
    pinned: false,
    listPinned: false,
    canvasId: null,
    canvasX: null,
    canvasY: null,
    deletedAt: null,
    aiEnrichedBy: null,
    durationMs: null,
    ...extra,
  };
}

/** A typed thought, drawn as plain words: a note whose title is only its own first line. */
export const thought = (id: string, text: string): TesseractObject => sampleObject(id, 'note', { content: text });

export const PACKING = sampleObject('packing', 'bookmark', {
  title: 'What to pack for the coast in the rains',
  content: 'https://coast-notes.example/packing',
});
/** The sample memo on its way: just recorded, and once it has its words and its title. */
export const memoRecorded = (id: string, durationMs: number): TesseractObject & { pendingPipeline: string } => ({
  ...sampleObject(id, 'voice_memo', { title: 'Voice memo', durationMs }),
  pendingPipeline: 'transcribe',
});
export const memoDone = (id: string, durationMs: number): TesseractObject =>
  sampleObject(id, 'voice_memo', { aiTitle: MEMO_TITLE, content: MEMO_CLEAN, durationMs });
export const PHOTO = sampleObject('photo', 'image', { title: 'Beach road', aiSummary: 'Photo' });
export const FILE = sampleObject('file', 'pdf', { title: 'Train tickets', aiSummary: 'PDF' });

/** What "Find what you said" looks through. Only the first holds the words because they were spoken. */
const FINDS: TesseractObject[] = [
  sampleObject('memo', 'voice_memo', { aiTitle: 'Goa trip: the night train', content: MEMO_CLEAN, durationMs: 9000 }),
  thought('keys', NEW_NOTE),
  PACKING,
  sampleObject('books', 'note', { title: 'Books to finish before the trip', content: 'Two novels for the train and the one on birds.' }),
  sampleObject('rice', 'bookmark', { title: 'Six recipes for leftover rice', content: 'https://rice-notes.example/six' }),
  FILE,
];

/** Every word has to be there, in the title or inside, as in the app's keyword search. */
export function findSamples(query: string): TesseractObject[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];
  return FINDS.filter((o) => {
    const text = `${o.title ?? ''} ${o.aiTitle ?? ''} ${o.content ?? ''}`.toLowerCase();
    return words.every((w) => text.includes(w));
  });
}

export interface SampleFolder {
  id: string;
  name: string;
  types: TypeCount[];
}
const folder = (name: string, ...types: [ObjectType, number][]): SampleFolder => ({
  id: name === 'Unfiled' ? '' : name,
  name,
  types: types.map(([type, count]) => ({ type, count })),
});
export const FOLDERS: SampleFolder[] = [
  folder('Unfiled', ['note', 2]),
  folder('Goa trip', ['note', 5], ['bookmark', 2]),
  folder('Recipes', ['bookmark', 6], ['note', 2]),
  folder('House', ['note', 4], ['pdf', 1]),
  folder('Reading list', ['bookmark', 9]),
  folder('Guitar', ['voice_memo', 4], ['bookmark', 2]),
];

/** The sample recording's loudness, one value per tenth of a second, as the recorder gives them. */
export const LOUDNESS: readonly number[] = Array.from({ length: 64 }, (_, i) => 0.12 + 0.88 * Math.abs(Math.sin(i * 0.9) * Math.cos(i * 0.37 + 1)));
