import { describe, expect, test } from "bun:test";
import type { VaultGraph } from "./api";
import { collectionKey, INBOX_KEY, indexGraph, objectIdOf, objectKey, survivingParent } from "./graphIndex";

type Obj = VaultGraph["objects"][number];
const obj = (id: string, over: Partial<Obj> = {}): Obj => ({
  id,
  type: "note",
  label: id,
  canvasId: "inbox-canvas",
  primaryCollectionId: null,
  hostedCanvasId: null,
  ...over,
});
const rel = (id: string, from: string, to: string, type: "relatedTo" | "blocks" = "relatedTo") => ({
  id,
  fromObjectId: from,
  toObjectId: to,
  type,
  origin: "manual_picker" as const,
  createdAt: 0,
});

const vault = (over: Partial<VaultGraph> = {}): VaultGraph => ({
  inboxId: "inbox-canvas",
  objects: [
    obj("studio", { type: "custom_canvas", label: "Studio", hostedCanvasId: "studio-canvas" }),
    obj("nested", { type: "custom_canvas", label: "Nested", canvasId: "studio-canvas", hostedCanvasId: "nested-canvas" }),
    obj("desk", { label: "Desk height", canvasId: "studio-canvas", primaryCollectionId: "ergo" }),
    obj("desk2", { label: "Desk height" }),
    obj("lost", { label: "Lost", canvasId: "gone-canvas" }),
    obj("bare", { label: "", type: "pdf", canvasId: null, primaryCollectionId: "gone-collection" }),
  ],
  collections: [
    { id: "ergo", name: "Ergonomics" },
    { id: "empty", name: "Empty" },
  ],
  relationships: [rel("r1", "desk", "bare"), rel("r2", "bare", "desk"), rel("r3", "desk", "bare", "blocks"), rel("r4", "desk", "missing")],
  ...over,
});

describe("indexGraph", () => {
  const index = indexGraph(vault());

  test("v0_42 a Custom Canvas is one point, listed as a place and as an Object", () => {
    expect(index.canvases.map((c) => c.key)).toEqual([INBOX_KEY, objectKey("nested"), objectKey("studio")]);
    expect([...index.entries.keys()].filter((k) => k.includes("studio"))).toEqual([objectKey("studio")]);
    expect(index.members(objectKey("studio")).map((o) => o.id)).toEqual(["desk", "nested"]);
    expect(index.members(objectKey("desk"))).toEqual([]);
  });

  test("v0_42 an empty Collection stays, and Unfiled counts a Collection that is gone", () => {
    expect(index.collections.map((c) => c.label)).toEqual(["Empty", "Ergonomics"]);
    expect(index.members(collectionKey("empty"))).toEqual([]);
    expect(index.members(collectionKey("ergo")).map((o) => o.id)).toEqual(["desk"]);
    expect(index.unfiled.map((o) => o.id)).toContain("bare");
    expect(index.collectionOf("bare")).toBeNull();
  });

  test("v0_42 an Object whose Canvas can't be found keeps its point and has no place", () => {
    expect(index.placeOf("lost")).toBeNull();
    expect(index.unplaced.map((o) => o.id).sort()).toEqual(["bare", "lost"]);
    expect(index.entries.has(objectKey("lost"))).toBe(true);
    expect(index.placeOf("desk")?.label).toBe("Studio");
    expect(index.placeOf("desk2")?.key).toBe(INBOX_KEY);
  });

  test("v0_42 every stored row is kept once from each side, and a dangling one is dropped", () => {
    expect(index.outgoing("desk").map((r) => r.id)).toEqual(["r1", "r3"]);
    expect(index.incoming("desk").map((r) => r.id)).toEqual(["r2"]);
    expect(index.linked.map((o) => o.id).sort()).toEqual(["bare", "desk"]);
    expect(index.linked.length + index.unlinked.length).toBe(index.objects.size);
  });

  test("v0_42 an unnamed Object reads as it does everywhere else", () => {
    expect(index.objects.get("bare")?.label).toBe("PDF");
  });

  test("v0_42 search tells two Objects with one name apart by where they are", () => {
    const hits = index.search("desk hei");
    expect(hits.map((h) => h.location).sort()).toEqual(["Inbox", "Studio · Ergonomics"]);
    expect(index.search("   ")).toEqual([]);
  });

  test("v0_42 a link target is only ever another Object", () => {
    const hits = index.search("e", { objectsOnly: true, excludeId: "desk" });
    expect(hits.length).toBeGreaterThan(0);
    expect(hits.every((h) => objectIdOf(h.key) !== null && h.id !== "desk")).toBe(true);
    expect(objectIdOf(INBOX_KEY)).toBeNull();
    expect(objectIdOf(collectionKey("ergo"))).toBeNull();
  });

  test("v0_42 a Vault with no Inbox yet has no Inbox point", () => {
    const none = indexGraph(vault({ inboxId: null }));
    expect(none.entries.has(INBOX_KEY)).toBe(false);
    expect(none.members(INBOX_KEY)).toEqual([]);
  });
});

describe("survivingParent", () => {
  test("v0_42 a trashed selection falls back to its Canvas, then its Collection, then nothing", () => {
    const before = indexGraph(vault());
    const without = (...ids: string[]) => indexGraph(vault({ objects: vault().objects.filter((o) => !ids.includes(o.id)) }));
    expect(survivingParent(before, without("desk"), objectKey("desk"))).toBe(objectKey("studio"));
    expect(survivingParent(before, without("desk", "studio"), objectKey("desk"))).toBe(collectionKey("ergo"));
    expect(survivingParent(before, without("lost"), objectKey("lost"))).toBeNull();
    expect(survivingParent(before, before, collectionKey("deleted"))).toBeNull();
  });
});
