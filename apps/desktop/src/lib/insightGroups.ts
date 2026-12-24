import type {
  CollectionTagPayload,
  DuplicatePayload,
  ImportPlacementPayload,
  Insight,
  InsightKind,
  RelationshipSuggestionPayload,
} from "@tesseract/shared";

/**
 * v0.40.4: which suggestions the Insights screen can draw, in what order, and which one is shown
 * when the one on screen goes away. `components/insights/` draws them.
 */

/** Every kind the screen can draw, in order. `collection_suggestion` never fires. */
const KINDS: readonly InsightKind[] = [
  "duplicate",
  "relationship_suggestion",
  "collection_tag",
  "tag_duplicate",
  "import_placement",
];

/** How alike the two are, for the two kinds that compare a pair of Objects. */
function similarityOf(insight: Insight): number {
  if (insight.kind !== "duplicate" && insight.kind !== "relationship_suggestion") return 0;
  return (insight.payload as DuplicatePayload | RelationshipSuggestionPayload).similarity;
}

/** The suggestions kind by kind. Pairs are listed most alike first; the rest, and equally alike
 *  pairs, keep the order they came in (newest first). A kind the screen can't draw is left out. */
export function inOrder(insights: readonly Insight[]): Insight[] {
  return KINDS.flatMap((kind) =>
    insights.filter((i) => i.kind === kind).sort((a, b) => similarityOf(b) - similarityOf(a)),
  );
}

/** The list's headings. Both kinds of Tag suggestion share one. */
const LABELS: Partial<Record<InsightKind, string>> = {
  duplicate: "Look-alikes",
  relationship_suggestion: "Connections",
  collection_tag: "Tags",
  tag_duplicate: "Tags",
  import_placement: "Imports",
};

export interface ListGroup {
  label: string;
  insights: Insight[];
}

/** The suggestions under their headings, keeping their order. A heading with nothing is left out. */
export function listGroups(insights: readonly Insight[]): ListGroup[] {
  const groups: ListGroup[] = [];
  for (const insight of inOrder(insights)) {
    const label = LABELS[insight.kind] ?? "";
    const last = groups.at(-1);
    if (last?.label === label) last.insights.push(insight);
    else groups.push({ label, insights: [insight] });
  }
  return groups;
}

/** The Objects a suggestion compares: the two cards. Empty for the kinds that aren't a pair. */
export function pairOf(insight: Insight): string[] {
  if (insight.kind === "duplicate") return (insight.payload as DuplicatePayload).objectIds;
  if (insight.kind !== "relationship_suggestion") return [];
  const { from, to } = insight.payload as RelationshipSuggestionPayload;
  return [from, to];
}

/** Whether a suggestion is about this Object, for the feed opened from an Object's Inspector. */
export function involvesObject(insight: Insight, objectId: string): boolean {
  switch (insight.kind) {
    case "duplicate":
    case "relationship_suggestion":
      return pairOf(insight).includes(objectId);
    case "import_placement":
    case "collection_tag":
      return (insight.payload as ImportPlacementPayload | CollectionTagPayload).objectIds.includes(objectId);
    default:
      return false;
  }
}

/** The suggestion on screen, and where it is in the list. */
export interface Place {
  id: string;
  index: number;
}

/** Where the screen is after the list changed. The same suggestion if it is still there; else the
 *  one that took its place; after the last one, the first. `null` when nothing is left. */
export function placeIn(insights: readonly Insight[], at: Place): Place | null {
  const index = insights.findIndex((i) => i.id === at.id);
  if (index >= 0) return { id: at.id, index };
  const next = at.index < insights.length ? at.index : 0;
  return insights[next] ? { id: insights[next].id, index: next } : null;
}

/** One step back or on, going round at either end. */
export function stepIn(insights: readonly Insight[], index: number, by: 1 | -1): Place {
  const next = (index + by + insights.length) % insights.length;
  return { id: insights[next].id, index: next };
}
