// v0.35: the invented Vault the phone's review screenshots show. Pure data and no
// native imports, so jest can check it (`ui-fixture-data.test.ts`). The words come
// from the desktop's fixture (`apps/desktop/src/mock/vault.ts`), so the two apps'
// screenshots read as one Vault. Nothing here is anyone's real note.
//
// Timestamps are offsets from the moment of seeding, because the phone's clock can't
// be pinned the way a browser's can. `screens:mobile --fixture` clears the test app
// before each run, so every round sees the same "2 hours ago".

export const HOUR = 3_600_000;
export const DAY = 24 * HOUR;

export interface FixtureObject {
  id: string;
  type: string;
  title: string | null;
  aiTitle?: string;
  aiSummary?: string;
  /** Paragraphs for a TipTap document. */
  paragraphs?: string[];
  /** A bookmark's or website's address, which is what `content` holds for them. */
  url?: string;
  source: 'capture_stream' | 'note_editor' | 'import';
  ageMs: number;
  collectionId?: string;
  tags?: string[];
  listPinned?: boolean;
  durationMs?: number;
  /** Which placeholder image or audio file this Object's attachment is. */
  attachment?: 'image-a' | 'image-b' | 'audio';
  taskStatus?: 'todo' | 'in_progress' | 'done';
  comment?: string;
}

export const FIXTURE_COLLECTIONS: { id: string; name: string; createdBy: 'user' | 'sync' }[] = [
  { id: 'col-research', name: 'Research', createdBy: 'sync' },
  { id: 'col-writing', name: 'Writing', createdBy: 'user' },
  { id: 'col-shipping', name: 'Shipping', createdBy: 'user' },
];

export const FIXTURE_TAGS = ['ai', 'research', 'rust', 'mobile', 'release'];

export const FIXTURE_OBJECTS: FixtureObject[] = [
  {
    id: 'obj-memo-standup',
    type: 'voice_memo',
    title: 'Walk-and-talk: what 0.12 is for',
    aiSummary: 'Verification, not features. Work mobile_test.md from v0.24.5 down before anything new is planned.',
    paragraphs: [
      'Okay so the point of point twelve is verification, not features.',
      'Work the phone checklist from the top before anything new gets planned.',
      'And nothing above release 0.9.0 has been looked at on hardware yet, so start there.',
    ],
    source: 'capture_stream',
    ageMs: 2 * HOUR,
    durationMs: 214_000,
    attachment: 'audio',
    tags: ['mobile', 'release'],
  },
  {
    id: 'obj-capture-thought',
    type: 'note',
    title: null,
    paragraphs: ['A green suite has certified a wrong feature four times. Look at the screen.'],
    source: 'capture_stream',
    ageMs: 3 * HOUR,
    listPinned: true,
  },
  {
    id: 'obj-image-board',
    type: 'image',
    title: 'Whiteboard: the two version counters',
    source: 'capture_stream',
    ageMs: 5 * HOUR,
    attachment: 'image-a',
    collectionId: 'col-shipping',
  },
  {
    id: 'obj-bookmark-adr',
    type: 'bookmark',
    title: 'Architecture Decision Records',
    aiTitle: 'How to write an ADR that survives the decision',
    url: 'https://adr.github.io/',
    source: 'capture_stream',
    ageMs: 9 * HOUR,
    attachment: 'image-b',
    comment: 'The Consequences section is the one that earns its keep.',
  },
  {
    id: 'obj-memo-interview',
    type: 'voice_memo',
    title: 'They never named a folder',
    aiSummary: 'They searched for the word they remembered, and never once opened the tree.',
    paragraphs: [
      'They never named a folder. They searched for the word they remembered.',
      'Second interview next week, same question, and this time watch what they do first.',
    ],
    source: 'capture_stream',
    ageMs: 26 * HOUR,
    durationMs: 96_000,
    attachment: 'audio',
    tags: ['research'],
    collectionId: 'col-research',
  },
  {
    id: 'obj-note-review',
    type: 'note',
    title: 'Weekly review',
    paragraphs: [
      'Three things that moved: the pairing rewrite, the Timeline filter, the foreground service.',
      'One that did not: nothing above release 0.9.0 has been looked at on hardware.',
    ],
    source: 'note_editor',
    ageMs: 4 * HOUR,
    tags: ['release'],
    listPinned: true,
  },
  {
    id: 'obj-note-cosine',
    type: 'note',
    title: 'Cosine similarity over raw embeddings scores every pair high',
    paragraphs: [
      'Because the corpus has a direction.',
      'Subtract the mean first and the numbers start meaning what the UI claims they mean.',
    ],
    source: 'note_editor',
    ageMs: 30 * HOUR,
    collectionId: 'col-research',
    tags: ['ai', 'research'],
  },
  {
    id: 'obj-note-upsert',
    type: 'note',
    title: 'The virtual table takes the insert and drops the clause',
    paragraphs: [
      'So an upsert writes a second row.',
      'Delete-then-insert inside the same transaction is the only shape that holds.',
    ],
    source: 'note_editor',
    ageMs: 2 * DAY,
    collectionId: 'col-research',
    tags: ['rust'],
  },
  {
    id: 'obj-note-brand',
    type: 'note',
    title: '0.11.0',
    paragraphs: [
      'The phone keeps transcribing with the screen off (ADR-0041).',
      'One mark, one generator: bun run brand writes all 48 icon files.',
    ],
    source: 'note_editor',
    ageMs: 3 * DAY,
    collectionId: 'col-shipping',
    tags: ['mobile', 'release'],
  },
  {
    id: 'obj-note-waterline',
    type: 'note',
    title: 'Verification waterline',
    paragraphs: ['Nine releases above 0.9.0 and not one of them has run on hardware.'],
    source: 'note_editor',
    ageMs: 4 * DAY,
    collectionId: 'col-writing',
  },
  {
    id: 'obj-note-stream',
    type: 'note',
    title: 'Capture Stream should show what it is still holding',
    paragraphs: ['A capture the desktop has not seen yet should look different from one it has.'],
    source: 'note_editor',
    ageMs: 5 * DAY,
    collectionId: 'col-writing',
    tags: ['mobile'],
  },
  {
    id: 'obj-paper-rag',
    type: 'research_paper',
    title: 'Retrieval-augmented generation for knowledge-intensive tasks',
    aiSummary: 'Pairs a retriever with a generator so answers can cite what they found.',
    source: 'import',
    ageMs: 6 * DAY,
    collectionId: 'col-research',
    tags: ['ai', 'research'],
  },
  {
    id: 'obj-website-llama',
    type: 'website',
    title: 'llama.cpp server flags',
    url: 'https://github.com/ggml-org/llama.cpp',
    source: 'capture_stream',
    ageMs: 7 * DAY,
    collectionId: 'col-research',
    tags: ['ai'],
  },
  {
    id: 'obj-task-install',
    type: 'task',
    title: 'Install 0.11.0 on the phone and work through mobile_test.md',
    source: 'note_editor',
    ageMs: 8 * DAY,
    taskStatus: 'in_progress',
    collectionId: 'col-shipping',
    tags: ['release'],
  },
  {
    id: 'obj-task-interview',
    type: 'task',
    title: 'Write the second interview up',
    source: 'note_editor',
    ageMs: 9 * DAY,
    taskStatus: 'todo',
    collectionId: 'col-writing',
  },
  {
    id: 'obj-idea-box',
    type: 'idea',
    title: 'A box that says why it was made',
    source: 'capture_stream',
    ageMs: 11 * DAY,
  },
  {
    id: 'obj-image-desk',
    type: 'image',
    title: 'Their actual desk',
    source: 'capture_stream',
    ageMs: 14 * DAY,
    attachment: 'image-b',
    tags: ['research'],
  },
  {
    id: 'obj-code-raii',
    type: 'code_snippet',
    title: 'RAII flag for the model supervisor',
    paragraphs: ['struct Running(Arc<AtomicBool>);'],
    source: 'note_editor',
    ageMs: 20 * DAY,
    tags: ['rust'],
  },
];

/** A TipTap document, the format `content` holds for a note or a memo's transcript. */
export function fixtureDoc(paragraphs: string[]): string {
  return JSON.stringify({
    type: 'doc',
    content: paragraphs.map((text) => ({ type: 'paragraph', content: [{ type: 'text', text }] })),
  });
}

/** Mid-tone placeholders, like the desktop fixture's: light enough to show a card's edge. */
export const FIXTURE_IMAGES_BASE64: Record<'image-a' | 'image-b', string> = {
  'image-a': 'iVBORw0KGgoAAAANSUhEUgAAAeAAAAEOAQMAAABrVFYkAAAABlBMVEWovMZwiJSG8FPNAAACZUlEQVR42u2aO3KDQAyGtZhxKDyxy3ThCCnT2TczvkmOwhFyBLtL6cykwBkMKQhmFwPWrwCJY20DszMf0mqlfUiYnOTNI4UVVlhhhRVWWGGFFZbCG4PAxjm47kKapELJeUh0XAklvy+I6C6RSX4lIvoEBp1XLSt6ljm32WofAiIimu8lar8Vjw/RmLfFIxONuexac8dsST7BsWCev+0FWMySnJy9APBJXiqAX8qXo8DaVd8atrYFx7Da2Zm3AHDaYDo2nBChc+U1iUth2BpoNu7SG1PTrDGdxO5cg07iwPGYY3YsvAVhZ273Y6rtuGQCwo6m6ZhqOwbOxpTsOFX+109D1BRU3LDqRe2a5PhKjo81n9rewpG5FsF7vWMMCdcW20QNprDCvwoHbnegBhsS9t3uxS2MufaR8ErUriXRViMeXKO2vM3QB9efwY6JzJiSQ8En+5HsRLAPwgG+8vakto+vQhXs4eHck9oGj0grfiI4qKyoWsGu3dcaFuJf9Jrm1ofhAPZOC/ZhB7NgD3YwCzG4j1j+EKE+YhcEdqW2Ezx1WZnJF6zbATpTNjwtX54EsIGNbVs2LmsEglJE6RueaKN7KB4zETwF7eV6U4wNOe+vUnZPRPRMv1AdpMeIUnFdUu8YCiussML/Gm65Ane0+fkuyb8LW5uZR+gPFdnFakLXOIfNrHe16KY9rHSSQyCYqyFygF26Xkym8ax0Smmxo2qm5zCFFebBG9PcOBtd63azZFyBW+EtXvkmVg182L0qUQ/j1Oh4Wblh96oFXvhhpvQunQDZeRJdwxRWWGGFFVZY4WuEvwDXIbB3CNRoqwAAAABJRU5ErkJggg==',
  'image-b': 'iVBORw0KGgoAAAANSUhEUgAAAeAAAAEOAQMAAABrVFYkAAAABlBMVEXEtpiMfmY1L6NjAAACZUlEQVR42u2aO3KDQAyGtZhxKDyxy3ThCCnT2TczvkmOwhFyBLtL6cykwBkMKQhmFwPWrwCJY20DszMf0mqlfUiYnOTNI4UVVlhhhRVWWGGFFZbCG4PAxjm47kKapELJeUh0XAklvy+I6C6RSX4lIvoEBp1XLSt6ljm32WofAiIimu8lar8Vjw/RmLfFIxONuexac8dsST7BsWCev+0FWMySnJy9APBJXiqAX8qXo8DaVd8atrYFx7Da2Zm3AHDaYDo2nBChc+U1iUth2BpoNu7SG1PTrDGdxO5cg07iwPGYY3YsvAVhZ273Y6rtuGQCwo6m6ZhqOwbOxpTsOFX+109D1BRU3LDqRe2a5PhKjo81n9rewpG5FsF7vWMMCdcW20QNprDCvwoHbnegBhsS9t3uxS2MufaR8ErUriXRViMeXKO2vM3QB9efwY6JzJiSQ8En+5HsRLAPwgG+8vakto+vQhXs4eHck9oGj0grfiI4qKyoWsGu3dcaFuJf9Jrm1ofhAPZOC/ZhB7NgD3YwCzG4j1j+EKE+YhcEdqW2Ezx1WZnJF6zbATpTNjwtX54EsIGNbVs2LmsEglJE6RueaKN7KB4zETwF7eV6U4wNOe+vUnZPRPRMv1AdpMeIUnFdUu8YCiussML/Gm65Ane0+fkuyb8LW5uZR+gPFdnFakLXOIfNrHe16KY9rHSSQyCYqyFygF26Xkym8ax0Smmxo2qm5zCFFebBG9PcOBtd63azZFyBW+EtXvkmVg182L0qUQ/j1Oh4Wblh96oFXvhhpvQunQDZeRJdwxRWWGGFFVZY4WuEvwDXIbB3CNRoqwAAAABJRU5ErkJggg==',
};

/** One second of silence as a 16-bit mono WAV, so a memo has a real file to point at. */
export function silentWav(sampleRate = 8000): Uint8Array {
  const dataLength = sampleRate * 2;
  const bytes = new Uint8Array(44 + dataLength);
  const view = new DataView(bytes.buffer);
  const ascii = (at: number, text: string) => {
    for (let i = 0; i < text.length; i += 1) bytes[at + i] = text.charCodeAt(i);
  };
  ascii(0, 'RIFF');
  view.setUint32(4, 36 + dataLength, true);
  ascii(8, 'WAVEfmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  ascii(36, 'data');
  view.setUint32(40, dataLength, true);
  return bytes;
}
