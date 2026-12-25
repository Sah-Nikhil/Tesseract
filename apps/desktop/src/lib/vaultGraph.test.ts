import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { QueryClient } from "@tanstack/react-query";
import { invalidateForObjectsChanged } from "./objectsChanged";
import { titleFor } from "./objectTitle";
import * as api from "./api";
import { invalidateObjectViews } from "./queries";
import { installTauriMock } from "../mock/tauri";

type Case = Parameters<typeof titleFor>[0] & { name: string; label: string };

describe("the Vault graph", () => {
  // `commands/graph.rs` works out each name in Rust and runs this same corpus, so a point
  // and its card can't end up with different names.
  test("v0_42 the shared label corpus is what titleFor shows", () => {
    const path = join(import.meta.dir, "..", "..", "src-tauri", "fixtures", "graph-labels.json");
    const { cases } = JSON.parse(readFileSync(path, "utf8")) as { cases: Case[] };
    expect(cases.length).toBeGreaterThan(40);
    for (const c of cases) expect({ name: c.name, label: titleFor(c) }).toEqual({ name: c.name, label: c.label });
  });

  test("v0_42 an edit on either device makes the graph and every Inspector's links stale", () => {
    const keys = [["relationships", "vaultGraph"], ["relationships", "a"], ["relationships", "b"]];
    for (const run of [invalidateObjectViews, (qc: QueryClient) => invalidateForObjectsChanged(qc, ["a"])]) {
      const qc = new QueryClient();
      for (const k of keys) qc.setQueryData(k, {});
      run(qc);
      expect(keys.map((k) => qc.getQueryState(k)?.isInvalidated)).toEqual([true, true, true]);
    }
  });
});

describe("the browser mock's graph", () => {
  const g = globalThis as Record<string, unknown>;
  const had = "window" in g;
  const before = g.window;
  beforeAll(() => {
    g.window = {};
    installTauriMock();
  });
  afterAll(() => {
    if (had) g.window = before;
    else delete g.window;
  });

  test("v0_42 it lists the live Objects, links between them, and each Custom Canvas's surface", async () => {
    const graph = await api.vaultGraph();
    const ids = graph.objects.map((o) => o.id);
    expect([...ids].sort()).toEqual((await api.listObjects()).map((o) => o.id).sort());
    expect(graph.relationships.length).toBeGreaterThan(0);
    for (const r of graph.relationships) {
      expect(ids).toContain(r.fromObjectId);
      expect(ids).toContain(r.toObjectId);
      expect(r).not.toHaveProperty("peer");
    }
    const hosts = graph.objects.filter((o) => o.hostedCanvasId);
    expect(hosts.map((o) => o.type)).toEqual(["custom_canvas"]);
    expect(graph.objects.some((o) => o.canvasId === hosts[0].hostedCanvasId)).toBe(true);
  });

  test("v0_42 linking and unlinking show in the graph and in both Inspectors", async () => {
    const [from, to] = (await api.vaultGraph()).objects.map((o) => o.id);
    const count = (await api.vaultGraph()).relationships.length;
    const made = await api.createRelationship(from, to, "blocks", "manual_picker");
    expect((await api.createRelationship(from, to, "blocks", "ai_insight")).id).toBe(made.id);
    expect((await api.vaultGraph()).relationships.length).toBe(count + 1);
    expect((await api.listRelationships(from)).outgoing.find((r) => r.id === made.id)?.peer.id).toBe(to);
    expect((await api.listRelationships(to)).incoming.find((r) => r.id === made.id)?.peer.id).toBe(from);
    await api.deleteRelationship(made.id);
    expect((await api.vaultGraph()).relationships.length).toBe(count);
  });

  test("v0_42 it refuses the ends Rust refuses", async () => {
    const [a] = (await api.vaultGraph()).objects.map((o) => o.id);
    const trashed = (await api.listTrash())[0] as { id?: string; object?: { id: string } };
    for (const to of [a, "missing", (trashed.id ?? trashed.object?.id) as string]) {
      const refused = await Promise.resolve()
        .then(() => api.createRelationship(a, to, "relatedTo", "manual_picker"))
        .then(() => false, () => true);
      expect({ to, refused }).toEqual({ to, refused: true });
    }
  });
});
