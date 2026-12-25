import type { ComponentProps } from "react";
import type { CanvasObject, MemoCleanup, ObjectType } from "@tesseract/shared";
import type GraphCanvas from "../../../graph/GraphCanvas";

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

/** The sample as the Graph draws it: the trip's memo in the middle of its Collection, and a life around it. */
const GRAPH_COLLECTIONS: [name: string, labels: string[]][] = [
  ["Goa trip", [MEMO_TITLE, NEW_NOTE, "What to pack for the coast in the rains", "Night train timings", "Books to finish before the trip", "Map of the south beaches", "Ferry to the island", "Who is paying for what", "Fish place Ravi likes"]],
  ["Recipes", ["Six recipes for leftover rice", "Nani's dal", "Bread, second try", "Green chutney", "Things to do with too many lemons", "Cold coffee", "Sunday stew", "Knife sharpening"]],
  ["Home", [SHELF, "Paint for the balcony", "Plumber's number", "Which bulb goes where", "Plants that like shade", "Curtain sizes", "Fix the bike"]],
  ["Reading list", ["The one on birds", "Notes on walking", "Essays to reread", "A short history of maps", "How rivers move", "Letters from the hills", "Three poems", "The clockmaker", "Why cities smell"]],
  ["Side project", ["Name ideas", "First sketch of the screen", "What people asked for", "Things I got wrong", "Colour tests", "A talk on small tools", "Pricing thoughts", "Launch list"]],
  ["Guitar", ["Chords for the rainy song", "Practice plan", "Slow blues riff", "String brands", "Fingerstyle lesson", "Song for Asha"]],
];
const LOOSE = ["Loose thought", "Photo from Tuesday", "Phone number", "Quote", "To look up"];
/** Collection and place in it, at both ends. */
const LINKS: [from: string, to: string][] = [
  ["0-0", "0-1"], ["0-0", "0-3"], ["0-0", "0-2"], ["0-0", "0-8"], ["0-4", "3-0"], ["0-5", "3-3"], ["0-8", "1-3"],
  ["5-0", "0-2"], ["5-5", "3-6"], ["4-1", "2-0"], ["4-5", "4-3"], ["1-1", "1-6"], ["2-4", "1-4"], ["3-1", "3-4"],
];
const inGraph = (id: string, label: string, collection: string | null): SampleGraph["objects"][number] => ({
  id,
  type: "note",
  label,
  canvasId: "inbox",
  primaryCollectionId: collection,
  hostedCanvasId: null,
});
export type SampleGraph = ComponentProps<typeof GraphCanvas>["graph"];
export const GRAPH: SampleGraph = {
  inboxId: "inbox",
  objects: [
    ...GRAPH_COLLECTIONS.flatMap(([, labels], c) => labels.map((label, i) => inGraph(`${c}-${i}`, label, `c${c}`))),
    ...Array.from({ length: 26 }, (_, i) => inGraph(`x-${i}`, LOOSE[i % LOOSE.length], null)),
  ],
  collections: GRAPH_COLLECTIONS.map(([name], c) => ({ id: `c${c}`, name })),
  relationships: LINKS.map(([fromObjectId, toObjectId], i) => ({
    id: `r${i}`,
    fromObjectId,
    toObjectId,
    type: "mentions",
    origin: "manual_wikilink",
    createdAt: 0,
  })),
};
export const GRAPH_MEMO = "object:0-0";

/** What the Graph's caption says about a point: its name, and how many Objects it is linked to. */
export function graphPoint(key: string): { name: string; links: number | null } {
  const [kind, id] = [key.slice(0, key.indexOf(":")), key.slice(key.indexOf(":") + 1)];
  if (kind === "object") {
    return {
      name: GRAPH.objects.find((o) => o.id === id)?.label ?? "",
      links: GRAPH.relationships.filter((r) => r.fromObjectId === id || r.toObjectId === id).length,
    };
  }
  return { name: kind === "collection" ? (GRAPH.collections.find((c) => c.id === id)?.name ?? "") : "Inbox", links: null };
}
