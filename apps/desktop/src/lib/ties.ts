import type { InboxTie, RelationshipType, StoredTie, TieStrength } from "@tesseract/shared";
import type { Rect } from "./canvasView";
import { relationshipLabel } from "./relationships";

/**
 * v0.44: what a card or a box on the Inbox is tied to.
 *
 * A tie is a Relationship between two Objects, or one that was found and waits for approval (a
 * pending Insight). Only those are stored. What a *box* touches is worked out here, from the
 * cards in it. Nothing here touches the DOM.
 */

/** At most this many lines at once; the rest are rows in the panel. */
export const MAX_LINES = 5;

export type PlacedBox = Rect & { id: string; name: string; parent: string | null; kids: string[] };
export type PlacedCard = Rect & { id: string; box: string | null };
export interface Place {
  boxes: Map<string, PlacedBox>;
  cards: Map<string, PlacedCard>;
}

export type Picked = { kind: "card" | "box"; id: string };

/** Seen from the picked end: `out` points away from it, `in` points at it. */
export type TieDirection = "out" | "in" | "both";

/** One row of the panel, and one line: everything between the picked thing and one other. */
export interface Touch {
  key: string;
  /** The other card, when a card is picked. */
  card: string | null;
  /** The box at the other end; null for a card that is in none. */
  box: string | null;
  ties: InboxTie[];
  strength: TieStrength;
  direction: TieDirection;
  /** The kinds, most frequent first. */
  kinds: string[];
}

const RANK: Record<TieStrength, number> = { weak: 0, medium: 1, strong: 2 };

const DIRECTED: ReadonlySet<RelationshipType> = new Set(["mentions", "partOf", "blocks"]);

/**
 * What a tie says when nothing better is stored: older Relationships have no strength, direction or
 * word. The type itself knows its direction ("A mentions B"); anything else counts as both ways.
 */
export function tieDefaults(type: RelationshipType): Pick<InboxTie, "strength" | "oneWay" | "kind"> {
  return { strength: "strong", oneWay: DIRECTED.has(type), kind: relationshipLabel(type) };
}

/** A stored tie as the board draws it: what it left unsaid comes from its type. */
export function saidOr(t: StoredTie): InboxTie {
  const d = tieDefaults(t.type);
  return { ...t, strength: t.strength ?? d.strength, oneWay: t.oneWay ?? d.oneWay, kind: t.kind ?? d.kind };
}

/** Which box lies in which, from where they are: the parent is the smallest box around it. */
export function placeOf(
  boxes: readonly (Rect & { id: string; name: string })[],
  cards: readonly PlacedCard[],
): Place {
  const placed = new Map<string, PlacedBox>(boxes.map((b) => [b.id, { ...b, parent: null, kids: [] }]));
  for (const a of placed.values()) {
    let around: PlacedBox | null = null;
    for (const b of placed.values()) {
      const holds =
        a.w * a.h < b.w * b.h && a.x >= b.x && a.y >= b.y && a.x + a.w <= b.x + b.w && a.y + a.h <= b.y + b.h;
      if (holds && (!around || b.w * b.h < around.w * around.h)) around = b;
    }
    if (around) {
      a.parent = around.id;
      around.kids.push(a.id);
    }
  }
  return {
    boxes: placed,
    cards: new Map(cards.map((c) => [c.id, c.box && !placed.has(c.box) ? { ...c, box: null } : c])),
  };
}

/** A box and every box around it, innermost first. */
export function chain(place: Place, box: string | null): string[] {
  const out: string[] = [];
  for (let b = box; b; b = place.boxes.get(b)?.parent ?? null) out.push(b);
  return out;
}
export const outermost = (place: Place, box: string | null): string | null => chain(place, box).at(-1) ?? null;
export const isWithin = (place: Place, box: string | null, outer: string): boolean =>
  chain(place, box).includes(outer);
const boxOf = (place: Place, card: string) => place.cards.get(card)?.box ?? null;

/** Both ends are on the board. */
export const tiesOnBoard = (ties: readonly InboxTie[], place: Place): InboxTie[] =>
  ties.filter((t) => t.from !== t.to && place.cards.has(t.from) && place.cards.has(t.to));

type Seen = { tie: InboxTie; direction: TieDirection };

function bundle(key: string, card: string | null, box: string | null, seen: Seen[]): Touch {
  const count = new Map<string, number>();
  for (const { tie } of seen) count.set(tie.kind, (count.get(tie.kind) ?? 0) + 1 + RANK[tie.strength] / 10);
  const directions = new Set(seen.map((s) => s.direction));
  return {
    key,
    card,
    box,
    ties: seen.map((s) => s.tie),
    strength: seen.reduce<TieStrength>((m, s) => (RANK[s.tie.strength] > RANK[m] ? s.tie.strength : m), "weak"),
    direction: directions.size === 1 ? seen[0].direction : "both",
    kinds: [...count].sort((a, b) => b[1] - a[1]).map(([k]) => k),
  };
}

/** Strongest first, then the one with more behind it. The key settles the rest, so rows never swap. */
const byStrength = (a: Touch, b: Touch) =>
  RANK[b.strength] - RANK[a.strength] || b.ties.length - a.ties.length || (a.key < b.key ? -1 : 1);

/** What a card is tied to: one row for each other card. */
export function touchesOfCard(ties: readonly InboxTie[], place: Place, card: string): Touch[] {
  const by = new Map<string, Seen[]>();
  for (const tie of ties) {
    if (tie.from !== card && tie.to !== card) continue;
    const other = tie.from === card ? tie.to : tie.from;
    if (other === card || !place.cards.has(other)) continue;
    const direction = !tie.oneWay ? "both" : tie.from === card ? "out" : "in";
    by.set(other, [...(by.get(other) ?? []), { tie, direction }]);
  }
  return [...by].map(([other, seen]) => bundle(other, other, boxOf(place, other), seen)).sort(byStrength);
}

/** What a box touches: every tie that leaves it, one row for each neighbour. A neighbour in another
 *  outer box counts as that outer box; one beside it inside the same box counts as itself. */
export function touchesOfBox(ties: readonly InboxTie[], place: Place, box: string): Touch[] {
  const mine = outermost(place, box);
  const by = new Map<string, { card: string | null; box: string | null; seen: Seen[] }>();
  for (const tie of ties) {
    if (!place.cards.has(tie.from) || !place.cards.has(tie.to)) continue;
    const from = boxOf(place, tie.from);
    const to = boxOf(place, tie.to);
    const out = isWithin(place, from, box);
    if (out === isWithin(place, to, box)) continue;
    const other = out ? tie.to : tie.from;
    const path = chain(place, out ? to : from);
    // A card lying directly in a box around this one is in the same place, not elsewhere.
    if (path.length > 0 && isWithin(place, box, path[0])) continue;
    let near: string | null = path.at(-1) ?? null;
    if (near !== null && near === mine) near = [...path].reverse().find((b) => !isWithin(place, box, b)) ?? null;
    const key = near ?? other;
    const entry = by.get(key) ?? { card: near ? null : other, box: near, seen: [] };
    entry.seen.push({ tie, direction: !tie.oneWay ? "both" : out ? "out" : "in" });
    by.set(key, entry);
  }
  return [...by].map(([key, e]) => bundle(key, e.card, e.box, e.seen)).sort(byStrength);
}

export const touchesOf = (ties: readonly InboxTie[], place: Place, picked: Picked): Touch[] =>
  picked.kind === "card" ? touchesOfCard(ties, place, picked.id) : touchesOfBox(ties, place, picked.id);

export const isPending = (t: Pick<Touch, "ties">): boolean => t.ties.some((x) => x.status === "pending");
export const pendingIn = (ties: readonly InboxTie[]): InboxTie[] => ties.filter((t) => t.status === "pending");
/** Everything a bulk removal may take: found by the AI, approved or not. Never one made by hand. */
export const foundIn = (ties: readonly InboxTie[]): InboxTie[] => ties.filter((t) => !t.byHand);
/** What ✕ on one row takes away: what waits for an answer, or, once all is approved, what was found. */
export const deniedBy = (t: Pick<Touch, "ties">): InboxTie[] => (isPending(t) ? pendingIn(t.ties) : foundIn(t.ties));

/**
 * The other outer box a card belongs with most, for "also Money" on the card itself. A weak tie is
 * not enough to say it. `sure` is false while every tie behind it still waits for approval.
 */
export function alsoOf(ties: readonly InboxTie[], place: Place): Map<string, { box: string; sure: boolean }> {
  const score = new Map<string, Map<string, { n: number; sure: boolean }>>();
  const add = (card: string, other: string, tie: InboxTie) => {
    const there = outermost(place, boxOf(place, other));
    if (!there || there === outermost(place, boxOf(place, card))) return;
    const mine = score.get(card) ?? new Map<string, { n: number; sure: boolean }>();
    const at = mine.get(there) ?? { n: 0, sure: false };
    mine.set(there, { n: at.n + RANK[tie.strength], sure: at.sure || tie.status === "approved" });
    score.set(card, mine);
  };
  for (const tie of ties) {
    if (tie.strength === "weak") continue;
    add(tie.from, tie.to, tie);
    add(tie.to, tie.from, tie);
  }
  return new Map(
    [...score].map(([card, m]) => {
      const [box, { sure }] = [...m].sort((a, b) => b[1].n - a[1].n || (a[0] < b[0] ? -1 : 1))[0];
      return [card, { box, sure }];
    }),
  );
}

/** What stays bright when something is picked; everything else steps back. */
export interface Lit {
  cards: Set<string>;
  boxes: Set<string>;
  picked: Picked;
}
export function litBy(place: Place, picked: Picked, shown: readonly Touch[]): Lit {
  const cards = new Set<string>();
  const boxes = new Set<string>();
  const addBoxes = (b: string | null) => chain(place, b).forEach((x) => boxes.add(x));
  if (picked.kind === "card") {
    cards.add(picked.id);
    addBoxes(boxOf(place, picked.id));
  } else {
    addBoxes(picked.id);
    for (const c of place.cards.values()) if (isWithin(place, c.box, picked.id)) cards.add(c.id);
    for (const b of place.boxes.keys()) if (isWithin(place, b, picked.id)) boxes.add(b);
  }
  for (const t of shown) {
    if (t.card) cards.add(t.card);
    addBoxes(t.box);
    if (picked.kind === "box")
      for (const tie of t.ties)
        for (const c of [tie.from, tie.to]) {
          cards.add(c);
          addBoxes(boxOf(place, c));
        }
  }
  return { cards, boxes, picked };
}
