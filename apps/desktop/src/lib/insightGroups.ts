import type {
  CollectionTagPayload,
  DuplicatePayload,
  ImportPlacementPayload,
  Insight,
  InsightKind,
  RelationshipSuggestionPayload,
} from "@tesseract/shared";

/**
 * v0.40.4: the Insights feed as one group per kind, so that everything waiting for the user
 * fits on one screen. Fifty-three full cards in a row said the same thing over many screens of
 * scrolling. This file decides what is in a group and which rows show; `screens/Insights.tsx`
 * draws it.
 */

/** Every kind the screen can draw, in the order it is worth doing them. Imported folders come
 *  first because Sync waits for them (v0.13 D9). `collection_suggestion` never fires. */
const KINDS = [
  ["import_placement", "Imported folders"],
  ["duplicate", "Possible duplicates"],
  ["relationship_suggestion", "Related notes"],
  ["collection_tag", "Tags from folders"],
  ["tag_duplicate", "Duplicate tags"],
] as const satisfies readonly (readonly [InsightKind, string])[];

export type GroupKind = (typeof KINDS)[number][0];

export interface InsightGroup {
  kind: GroupKind;
  label: string;
  insights: Insight[];
}

/** Rows a group opens with, and how many "Show more" adds. */
export const FIRST_ROWS = 3;
export const MORE_ROWS = 10;

/** How alike the two are, for the two kinds that compare a pair of Objects. */
export function similarityOf(insight: Insight): number | null {
  if (insight.kind !== "duplicate" && insight.kind !== "relationship_suggestion") return null;
  return (insight.payload as DuplicatePayload | RelationshipSuggestionPayload).similarity;
}

/** One group per kind that has something in it. Pairs are listed most alike first; the rest, and
 *  equally alike pairs, keep the order they came in (newest first). */
export function groupInsights(insights: readonly Insight[]): InsightGroup[] {
  return KINDS.map(([kind, label]) => ({
    kind,
    label,
    insights: insights
      .filter((i) => i.kind === kind)
      .sort((a, b) => (similarityOf(b) ?? 0) - (similarityOf(a) ?? 0)),
  })).filter((g) => g.insights.length > 0);
}

/** Whether a suggestion is about this Object, for the feed opened from an Object's Inspector. */
export function involvesObject(insight: Insight, objectId: string): boolean {
  switch (insight.kind) {
    case "duplicate":
      return (insight.payload as DuplicatePayload).objectIds.includes(objectId);
    case "relationship_suggestion": {
      const p = insight.payload as RelationshipSuggestionPayload;
      return p.from === objectId || p.to === objectId;
    }
    case "import_placement":
    case "collection_tag":
      return (insight.payload as ImportPlacementPayload | CollectionTagPayload).objectIds.includes(objectId);
    default:
      return false;
  }
}

/** The group that is open without being asked: the first one, and still that one when a more
 *  urgent kind arrives while the user is working in it. */
export function defaultOpenKind(current: GroupKind | null, groups: readonly InsightGroup[]): GroupKind | null {
  return groups.some((g) => g.kind === current) ? current : (groups[0]?.kind ?? null);
}

/** Where the keyboard goes when a suggestion has been answered and its row is gone: the row that
 *  took its place, else the one above it, else the next group's heading. */
export type FocusTarget = { row: string } | { group: GroupKind } | null;

export function focusAfterRemoval(
  groups: readonly InsightGroup[],
  removed: { kind: GroupKind; index: number },
): FocusTarget {
  const rows = groups.find((g) => g.kind === removed.kind)?.insights;
  if (rows) return { row: (rows[removed.index] ?? rows[rows.length - 1]).id };
  const order = KINDS.map(([kind]) => kind);
  const next = groups.find((g) => order.indexOf(g.kind) > order.indexOf(removed.kind)) ?? groups[groups.length - 1];
  return next ? { group: next.kind } : null;
}

/** The groups the user opened or closed, kept while the app runs: leaving Insights and coming
 *  back must not undo it. Not stored anywhere; a restart begins with the first group open. */
export const rememberedGroups = new Map<GroupKind, boolean>();
