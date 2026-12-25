import type { CanvasObject, MemoCleanup, ObjectType } from "@tesseract/shared";

/**
 * The invented Vault that first run and the tour show. One story (a trip) runs through every demo.
 * Nothing here is stored, and nothing in `tour/` talks to the real Vault: `onboarding.test.ts` checks.
 */
export function sampleObject(id: string, type: ObjectType, title: string, extra: Partial<CanvasObject> = {}): CanvasObject {
  return {
    id,
    type,
    // A Note's title is its first line.
    title: type === "note" ? null : title,
    aiTitle: null,
    aiSummary: null,
    content: type === "note" ? title : null,
    contentFormat: "markdown",
    source: "desktop",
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
    attachmentPath: null,
    ...extra,
  } as CanvasObject;
}

export const MEMO_TITLE = "Goa trip: night train and beach house";
export const MEMO_SUMMARY = "Night train to Goa on Thursday. Check the beach house with Meera.";
export const MEMO_CLEAN = "For the Goa trip we should take the night train on Thursday, and ask Meera about the beach house.";
export const MEMO_HEARD =
  "umm so for the goa trip we should take the night train on friday no sorry thursday and and ask meera about the beach house";
export const NEW_NOTE = "Ask Meera for the beach house keys";
export const SHELF = "Shelf for the hallway";

/** The same memo at each AI level: `+word` was changed by it, `-word` is left out. */
export const MEMO_AT: Record<MemoCleanup, string> = {
  fast: MEMO_HEARD,
  balanced:
    "+Umm, so for the +Goa trip we should take the night train on +Friday, no +sorry, +Thursday, and and ask +Meera about the beach +house.",
  accurate:
    "-umm -so +For the +Goa trip we should take the night train on -friday -no -sorry +Thursday, and -and ask +Meera about the beach +house.",
};

export interface SampleCard {
  object: CanvasObject;
  x: number;
  y: number;
}
export const CARDS: SampleCard[] = [
  { object: sampleObject("pack", "bookmark", "What to pack for the coast in the rains"), x: 0, y: 0 },
  { object: sampleObject("memo", "voice_memo", MEMO_TITLE, { durationMs: 9000 }), x: 0, y: 96 },
  { object: sampleObject("shelf", "canvas_drawing", SHELF), x: 264, y: 0 },
];
/** Where the first note lands. */
export const NOTE_SPOT = { x: 264, y: 192 };

/** What the Search demo looks through: an Object, and the words inside it. */
export const FINDS: { object: CanvasObject; body: string }[] = [
  { object: sampleObject("memo", "voice_memo", MEMO_TITLE), body: MEMO_CLEAN },
  { object: sampleObject("keys", "note", NEW_NOTE), body: "She has the spare set. We land around ten." },
  {
    object: sampleObject("pack", "bookmark", "What to pack for the coast in the rains"),
    body: "Quick-dry everything, one good bag, and a towel you don't mind losing on the beach.",
  },
  { object: sampleObject("books", "note", "Books to finish before the trip"), body: "Two novels for the train and the one on birds." },
  { object: sampleObject("rice", "bookmark", "Six recipes for leftover rice"), body: "The third one takes ten minutes and needs only an egg." },
  { object: sampleObject("shelf", "canvas_drawing", SHELF), body: "Two boards, eight brackets, one long level." },
];

const wordsOf = (q: string) => q.toLowerCase().trim().split(/\s+/).filter(Boolean);

/** Every word has to be there, in the title or inside, as in quick search. */
export function findSamples(query: string) {
  const words = wordsOf(query);
  if (!words.length) return [];
  return FINDS.filter((f) => {
    const text = `${f.object.title ?? f.object.content ?? ""} ${f.body}`.toLowerCase();
    return words.every((w) => text.includes(w));
  });
}

/** `text` split so that every odd piece is one of the query's words. */
export function splitMatches(text: string, query: string): string[] {
  const words = wordsOf(query).map((w) => w.replace(/[^\p{L}\p{N}]/gu, "")).filter((w) => w.length > 1);
  return words.length ? text.split(new RegExp(`(${words.join("|")})`, "gi")) : [text];
}

/** Heights of the sample recording's bars, 0 to 1. */
export const WAVE = Array.from({ length: 54 }, (_, i) => 0.18 + 0.82 * Math.abs(Math.sin(i * 0.9) * Math.cos(i * 0.37 + 1)));
