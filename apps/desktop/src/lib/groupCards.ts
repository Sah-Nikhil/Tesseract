import type { CanvasObject, Collection } from "@tesseract/shared";
import type { BoxChoice, NoteGroup } from "./api";
import { summarize } from "./tiptap";

/** v0.49: the arithmetic of checking a whole group of notes at once. `useBoxChoices` asks, `GroupCard` draws. */

/** What waits for the user: "3 groups, 12 to file". Empty when nothing does. */
export function waitingLabel(groups: number, notes: number): string {
  const said = [groups > 0 && (groups === 1 ? "1 group" : `${groups} groups`), notes > 0 && `${notes} to file`];
  return said.filter(Boolean).join(", ");
}

type Boxes = ReadonlyMap<string, Pick<Collection, "partOf">>;

/** Is a card filed in `box` lying in `whole`, itself or in a box inside it? */
const within = (box: string | null | undefined, whole: string, boxes: Boxes) => !!box && (box === whole || boxes.get(box)?.partOf === whole);

/**
 * The group as the board is now: a note that was filed, moved or trashed meanwhile is no longer on it. `null` when nothing is
 * left to ask, which for loose notes is fewer than two.
 */
export function liveGroup(
  group: NoteGroup,
  boxOf: ReadonlyMap<string, string | null>,
  boxes: Boxes,
): NoteGroup | null {
  if (group.boxId && !boxes.has(group.boxId)) return null;
  const notes = group.notes.filter(
    (n) => boxOf.has(n.objectId) && (n.inBox && group.boxId ? within(boxOf.get(n.objectId), group.boxId, boxes) : !boxOf.get(n.objectId)),
  );
  if (notes.length < (group.boxId ? 1 : 2)) return null;
  return {
    ...group,
    notes: notes.length === group.notes.length ? group.notes : notes,
    suggestedBox: group.suggestedBox && group.suggestedBox !== group.boxId && boxes.has(group.suggestedBox) ? group.suggestedBox : null,
  };
}

/** Passed over in this run. By its notes, because asking again may give the same group another id. */
export const isSkipped = (group: NoteGroup, skipped: ReadonlySet<string>): boolean => group.notes.every((n) => skipped.has(n.objectId));

export type Question = { kind: "group"; group: NoteGroup } | { kind: "note"; id: string };

/** The groups first: each answer makes the questions after it better. `answered`: the note just dealt with. */
export function nextQuestion(
  groups: readonly NoteGroup[],
  notes: readonly Pick<BoxChoice, "objectId">[],
  skipped: ReadonlySet<string>,
  answered?: string,
): Question | null {
  const group = groups.find((g) => !isSkipped(g, skipped));
  if (group) return { kind: "group", group };
  const note = notes.find((n) => n.objectId !== answered);
  return note ? { kind: "note", id: note.objectId } : null;
}

/** The ticked notes and the unticked ones, only of notes still on the card. */
export function splitTicks(group: NoteGroup, off: ReadonlySet<string>): { noteIds: string[]; left: string[] } {
  const ids = group.notes.map((n) => n.objectId);
  return { noteIds: ids.filter((id) => !off.has(id)), left: ids.filter((id) => off.has(id)) };
}

/** The name to send: always for a new box, for one that has a name only if it was changed. An emptied field changes nothing. */
export function nameToSend(group: NoteGroup, typed: string): string | null {
  const name = typed.trim() || group.name.trim();
  return group.boxId && name === group.name.trim() ? null : name;
}

/** Where each note is after a yes. One in a box inside the group's own stays there, so it isn't named. */
export const afterYes = (
  { noteIds, left }: { noteIds: string[]; left: string[] },
  home: string,
  boxOf: ReadonlyMap<string, string | null>,
  boxes: Boxes,
): [string, string | null][] => [
  ...noteIds.filter((id) => !within(boxOf.get(id), home, boxes)).map((id): [string, string] => [id, home]),
  ...left.map((id): [string, null] => [id, null]),
];

export const notesCount = (n: number) => (n === 1 ? "1 note" : `${n} notes`);

/** A short line of what an Object says, under its title. */
export function lineOf(o: CanvasObject): string {
  if (o.type === "canvas_drawing" || o.type === "custom_canvas") return o.aiSummary ?? "";
  if (o.type === "bookmark") return o.extBookmark?.comment || o.aiSummary || o.content || "";
  const { title, snippet } = summarize(o.content, o.contentFormat, 240);
  // A Note's title is its first line; any other Object has a title of its own.
  return (o.type === "note" ? snippet : [title, snippet].filter(Boolean).join(" ")) || o.aiSummary || "";
}

/** Where a card is filed on screen before the database has said so. `was`: what the database said when it was moved. */
export type Moved = ReadonlyMap<string, { box: string | null; was: string | null }>;

/** The box each card is in. A move counts until the database says something new, which may also be the phone's or Sync's doing. */
export const boxesOf = (objects: readonly Pick<CanvasObject, "id" | "primaryCollectionId">[], moved: Moved): Map<string, string | null> =>
  new Map(
    objects.map((o) => {
      const m = moved.get(o.id);
      return [o.id, m && m.was === o.primaryCollectionId ? m.box : o.primaryCollectionId];
    }),
  );

/** The moves the database hasn't answered yet. The same map when there is nothing to drop. */
export function stillMoving(objects: readonly Pick<CanvasObject, "id" | "primaryCollectionId">[], moved: Moved): Moved {
  const now = new Map(objects.map((o) => [o.id, o.primaryCollectionId]));
  const kept = [...moved].filter(([id, m]) => now.has(id) && now.get(id) === m.was);
  return kept.length === moved.size ? moved : new Map(kept);
}

/** The boxes the user could name instead, by name; a box inside another says whose it is. */
export function otherBoxes(
  all: ReadonlyMap<string, Collection>,
  except: ReadonlySet<string>,
  nameOf: (c: Collection) => string,
): { id: string; name: string }[] {
  return [...all.values()]
    .filter((c) => !except.has(c.id))
    .map((c) => {
      const of = c.partOf ? all.get(c.partOf) : undefined;
      return { id: c.id, name: of ? `${nameOf(of)} › ${nameOf(c)}` : nameOf(c) };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}
