import type { VaultGraph } from "./api";
import { objectTypeLabel } from "./objectTypeLabel";
import { UNTITLED_LABEL } from "@tesseract/shared";

/**
 * v0.42: lookups over one graph snapshot, for the Graph screen's panel, search and link picker.
 *
 * Every point has a key, shared with the canvas (`graph/GraphCanvas.tsx`): `object:<id>` for an
 * Object (a Custom Canvas is its host Object, never a second point), `collection:<id>`, and
 * `inbox`. Only an `object:` key can be the end of a Relationship.
 */
export const INBOX_KEY = "inbox";
export const objectKey = (id: string) => `object:${id}`;
export const collectionKey = (id: string) => `collection:${id}`;

/** The Object id in a key, or null for the Inbox and Collections. */
export const objectIdOf = (key: string | null): string | null =>
  key?.startsWith("object:") ? key.slice("object:".length) : null;

export type GraphObject = VaultGraph["objects"][number];
export type GraphLink = VaultGraph["relationships"][number];

export interface GraphEntry {
  key: string;
  kind: "inbox" | "canvas" | "collection" | "object";
  /** The Object or Collection id; null for the Inbox. */
  id: string | null;
  label: string;
  /** What it is, in words: "Collection", "PDF". */
  typeLabel: string;
  /** Where it is, so two entries with one name can be told apart. */
  location: string;
}

export interface GraphIndex {
  entries: Map<string, GraphEntry>;
  objects: Map<string, GraphObject>;
  /** The Inbox, then Custom Canvases by name. */
  canvases: GraphEntry[];
  collections: GraphEntry[];
  /** In no Collection. A computed list, not a container: nothing can be selected as "Unfiled". */
  unfiled: GraphObject[];
  /** On no Canvas the Vault knows of. Computed too, so these can be browsed to and not only found. */
  unplaced: GraphObject[];
  /** By number of links, most first. */
  linked: GraphObject[];
  unlinked: GraphObject[];
  members: (key: string) => GraphObject[];
  outgoing: (objectId: string) => GraphLink[];
  incoming: (objectId: string) => GraphLink[];
  /** The Inbox or Custom Canvas an Object sits on, or null when that place is unknown. */
  placeOf: (objectId: string) => GraphEntry | null;
  collectionOf: (objectId: string) => GraphEntry | null;
  search: (query: string, opts?: { limit?: number; objectsOnly?: boolean; excludeId?: string }) => GraphEntry[];
}

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
const byLabel = (a: { label: string }, b: { label: string }) => collator.compare(a.label, b.label);

function push<T>(map: Map<string, T[]>, key: string, value: T) {
  const list = map.get(key);
  if (list) list.push(value);
  else map.set(key, [value]);
}

export function indexGraph(graph: VaultGraph): GraphIndex {
  const objects = new Map<string, GraphObject>();
  const hostByCanvas = new Map<string, string>();
  const onCanvas = new Map<string, GraphObject[]>();
  const inCollection = new Map<string, GraphObject[]>();
  const collectionNames = new Map(graph.collections.map((c) => [c.id, c.name]));
  const unfiled: GraphObject[] = [];

  const sorted = graph.objects
    .map((o) => (o.label ? o : { ...o, label: UNTITLED_LABEL[o.type] ?? objectTypeLabel(o.type) }))
    .sort((a, b) => byLabel(a, b) || (a.id < b.id ? -1 : 1));
  for (const o of sorted) {
    objects.set(o.id, o);
    if (o.hostedCanvasId) hostByCanvas.set(o.hostedCanvasId, o.id);
    if (o.canvasId) push(onCanvas, o.canvasId, o);
    if (o.primaryCollectionId && collectionNames.has(o.primaryCollectionId)) push(inCollection, o.primaryCollectionId, o);
    else unfiled.push(o);
  }

  const out = new Map<string, GraphLink[]>();
  const into = new Map<string, GraphLink[]>();
  for (const r of graph.relationships) {
    if (!objects.has(r.fromObjectId) || !objects.has(r.toObjectId)) continue;
    push(out, r.fromObjectId, r);
    push(into, r.toObjectId, r);
  }
  const degree = (id: string) => (out.get(id)?.length ?? 0) + (into.get(id)?.length ?? 0);

  const entries = new Map<string, GraphEntry>();
  const canvases: GraphEntry[] = [];
  const collections: GraphEntry[] = [];
  const add = (entry: GraphEntry) => {
    entries.set(entry.key, entry);
    return entry;
  };

  if (graph.inboxId) {
    canvases.push(add({ key: INBOX_KEY, kind: "inbox", id: null, label: "Inbox", typeLabel: "Canvas", location: "" }));
  }
  const placeName = (o: GraphObject): string => {
    if (!o.canvasId) return "";
    if (o.canvasId === graph.inboxId) return "Inbox";
    return objects.get(hostByCanvas.get(o.canvasId) ?? "")?.label ?? "";
  };
  for (const o of sorted) {
    const collection = o.primaryCollectionId ? collectionNames.get(o.primaryCollectionId) : undefined;
    const entry = add({
      key: objectKey(o.id),
      kind: o.hostedCanvasId ? "canvas" : "object",
      id: o.id,
      label: o.label,
      typeLabel: objectTypeLabel(o.type),
      location: [placeName(o), collection].filter(Boolean).join(" · "),
    });
    if (o.hostedCanvasId) canvases.push(entry);
  }
  for (const c of [...graph.collections].sort((a, b) => collator.compare(a.name, b.name) || (a.id < b.id ? -1 : 1))) {
    collections.push(
      add({ key: collectionKey(c.id), kind: "collection", id: c.id, label: c.name, typeLabel: "Collection", location: "" }),
    );
  }

  const linked = sorted.filter((o) => degree(o.id) > 0).sort((a, b) => degree(b.id) - degree(a.id));
  const unlinked = sorted.filter((o) => degree(o.id) === 0);

  // Containers first, so an exact tie shows the place before the things in it.
  const searchable = [...canvases, ...collections, ...[...entries.values()].filter((e) => e.kind === "object")].map(
    (entry) => ({ entry, text: entry.label.toLowerCase() }),
  );

  const placeOf = (id: string): GraphEntry | null => {
    const canvasId = objects.get(id)?.canvasId;
    if (!canvasId) return null;
    if (canvasId === graph.inboxId) return entries.get(INBOX_KEY) ?? null;
    return entries.get(objectKey(hostByCanvas.get(canvasId) ?? "")) ?? null;
  };

  return {
    entries,
    objects,
    canvases,
    collections,
    unfiled,
    unplaced: sorted.filter((o) => !placeOf(o.id)),
    linked,
    unlinked,
    members: (key) => {
      if (key === INBOX_KEY) return graph.inboxId ? (onCanvas.get(graph.inboxId) ?? []) : [];
      if (key.startsWith("collection:")) return inCollection.get(key.slice("collection:".length)) ?? [];
      const hosted = objects.get(objectIdOf(key) ?? "")?.hostedCanvasId;
      return hosted ? (onCanvas.get(hosted) ?? []) : [];
    },
    outgoing: (id) => out.get(id) ?? [],
    incoming: (id) => into.get(id) ?? [],
    placeOf,
    collectionOf: (id) => {
      const collectionId = objects.get(id)?.primaryCollectionId;
      return collectionId ? (entries.get(collectionKey(collectionId)) ?? null) : null;
    },
    search: (query, { limit = 50, objectsOnly = false, excludeId } = {}) => {
      const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
      if (words.length === 0) return [];
      const hits: { entry: GraphEntry; rank: number }[] = [];
      for (const { entry, text } of searchable) {
        if (objectsOnly && !entry.key.startsWith("object:")) continue;
        if (excludeId && entry.id === excludeId) continue;
        if (!words.every((w) => text.includes(w))) continue;
        const at = text.indexOf(words[0]);
        hits.push({ entry, rank: at === 0 ? 0 : text[at - 1] === " " ? 1 : 2 });
      }
      return hits
        .sort((a, b) => a.rank - b.rank)
        .slice(0, limit)
        .map((h) => h.entry);
    },
  };
}

/** Where to look when the selected point has gone: the place it was in, or nothing. */
export function survivingParent(before: GraphIndex, now: GraphIndex, key: string): string | null {
  const id = objectIdOf(key);
  if (!id) return null;
  for (const parent of [before.placeOf(id), before.collectionOf(id)]) {
    if (parent && now.entries.has(parent.key)) return parent.key;
  }
  return null;
}
