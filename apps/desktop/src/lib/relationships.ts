import type { RelationshipType } from "@tesseract/shared";

/**
 * The five relationship types, in the order every picker offers them.
 *
 * This list was declared twice — `components/Inspector.tsx` and
 * `screens/Insights.tsx` each had their own copy — so the two could silently
 * disagree about the order, or about a sixth type after a schema change.
 * `RelationshipType` (packages/shared) is the enum; this is its UI ordering.
 */
export const RELATIONSHIP_TYPES: RelationshipType[] = [
  "relatedTo",
  "partOf",
  "blocks",
  "duplicateOf",
  "mentions",
];

/**
 * camelCase enum value → the words a person reads.
 *
 * Display-only: the value is the wire format (`relationships.type`, and the
 * `ApproveInsightOptions.type` the Rust side matches on), so a label must never be
 * persisted or compared. Keyed as a total `Record`, so adding a type to the enum in
 * `packages/shared` fails the typecheck here instead of silently rendering `partOf`.
 */
const LABELS: Record<RelationshipType, string> = {
  relatedTo: "Related to",
  partOf: "Part of",
  blocks: "Blocks",
  duplicateOf: "Duplicate of",
  mentions: "Mentions",
};

export const relationshipLabel = (type: RelationshipType): string => LABELS[type] ?? type;
