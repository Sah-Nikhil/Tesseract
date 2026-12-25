import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { QueryClient } from "@tanstack/react-query";

import {
  OBJECT_QUERY_ROOTS,
  PER_ID_QUERY_ROOTS,
  coalesceObjectsChanged,
  invalidateForObjectsChanged,
} from "./objectsChanged";
import { invalidateObjectViews } from "./queries";

/** Query keys that hold no Object and nothing drawn for one. Each needs a reason to be
 *  here; anything else a `useQuery` starts its key with must be in `OBJECT_QUERY_ROOTS`. */
const NOT_OBJECT_QUERY_KEYS: Record<string, string> = {
  vault: "whether a Vault is open",
  settings: "config.json (settings-changed covers a phone change)",
  "learned-spellings": "romanize_overrides (v0.37.1 round 6), no Object; a phone change emits settings-changed, which re-reads every query",
  modelStatus: "AI model files",
  slots: "AI model servers",
  speechModels: "the user's languages and their speech models (v0.40); a new memo only matters to it while the languages were never chosen",
  insightsCount: "a count for the rail badge (refreshed by objects-changed and insights-changed too)",
  failedJobsCount: "the job queue",
  failedJobs: "the job queue",
  failedJobsForObject: "the job queue (jobs-failed covers it)",
  queueSummary: "the job queue",
  searchHistory: "past queries",
  memoTimingsProgress: "a background run",
  memoTimingsPreview: "a background run's scope",
  retagProgress: "a background run",
  retagPreview: "a background run's scope",
  devices: "paired phones (device events cover them)",
  "server-status": "the listener",
  "tailscale-addr": "the network",
  removableDrives: "backup drives",
  snapshots: "backup snapshots",
  "third-party-licences": "the bundled licence list (v0.36.1), fixed for the build",
  AUTOSTART_KEY: "the OS's launch-at-login switch",
  SETUP_KEY: "the one-tap AI setup's download status (v0.37; ai-setup events cover it)",
};

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      if (name === "mock") continue;
      out.push(...sourceFiles(path));
    } else if (/\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name)) {
      out.push(path);
    }
  }
  return out;
}

/** The first element of every `useQuery({ queryKey: … })` under `apps/desktop/src`. */
function queryKeyRoots(): Map<string, string> {
  const roots = new Map<string, string>();
  const src = join(import.meta.dir, "..");
  for (const file of sourceFiles(src)) {
    const text = readFileSync(file, "utf8");
    for (const m of text.matchAll(/useQuery\(\{\s*queryKey:\s*([^\n]+)/g)) {
      const expr = m[1];
      const literal = /^\[\s*"([^"]+)"/.exec(expr);
      const root = literal ? literal[1] : expr.includes("noteVersionsKey") ? "noteVersions" : expr.split(",")[0].trim();
      roots.set(root, file);
    }
  }
  return roots;
}

describe("v0_36 objects-changed", () => {
  test("v0_36 every query that can draw an Object is refreshed by a phone edit", () => {
    const roots = queryKeyRoots();
    // The scan found the screens' queries at all (a regex that matched nothing would pass).
    expect(roots.has("objects")).toBe(true);
    expect(roots.has("noteVersions")).toBe(true);
    const covered = new Set<string>([...OBJECT_QUERY_ROOTS, ...PER_ID_QUERY_ROOTS]);
    const missing = [...roots.keys()].filter((r) => !covered.has(r) && !(r in NOT_OBJECT_QUERY_KEYS));
    expect(missing).toEqual([]);
  });

  test("v0_36 the event invalidates every Object list and the named notes' history, nothing else", () => {
    const qc = new QueryClient();
    const keys: unknown[][] = [
      ["objects", "note"],
      ["objects", null],
      ["object", "n1"],
      ["inbox"],
      ["canvasObjects", "c1"],
      ["customCanvas", "o1"],
      ["canvasPreviews", ["o1"]],
      ["collections", "withCounts"],
      ["tags", "withCounts"],
      ["collectionMembers", "c1", null],
      ["tagMembers", "t1"],
      ["timeline", {}, null, 50],
      ["attachments", "n1"],
      ["trash"],
      ["relationships", "n1"],
      ["objectTags", "n1"],
      ["quickSearch", "gard", 6],
      ["insights"],
      ["noteVersions", "n1"],
      ["noteVersions", "n1", "v1"],
    ];
    for (const k of keys) qc.setQueryData(k, { seeded: true });
    qc.setQueryData(["noteVersions", "other"], []);
    qc.setQueryData(["settings"], {});
    qc.setQueryData(["devices"], []);

    invalidateForObjectsChanged(qc, ["n1"]);

    for (const k of keys) expect({ key: k, stale: qc.getQueryState(k)?.isInvalidated }).toEqual({ key: k, stale: true });
    expect(qc.getQueryState(["noteVersions", "other"])?.isInvalidated).toBe(false);
    expect(qc.getQueryState(["settings"])?.isInvalidated).toBe(false);
    expect(qc.getQueryState(["devices"])?.isInvalidated).toBe(false);
  });

  test("v0_36 an event with no ids (a phone-started Sync) still refreshes the lists", () => {
    const qc = new QueryClient();
    qc.setQueryData(["objects", "note"], []);
    qc.setQueryData(["noteVersions", "n1"], []);
    invalidateForObjectsChanged(qc, []);
    expect(qc.getQueryState(["objects", "note"])?.isInvalidated).toBe(true);
    expect(qc.getQueryState(["noteVersions", "n1"])?.isInvalidated).toBe(false);
  });

  // v0.36 review (P2-3): each root once — a second invalidation cancels the first refetch
  // and runs the Rust command again.
  test("v0_36 one event invalidates each root once, and covers every root invalidateObjectViews does", () => {
    const roots = (run: (qc: QueryClient) => void) => {
      const qc = new QueryClient();
      const seen: string[] = [];
      const real = qc.invalidateQueries.bind(qc);
      qc.invalidateQueries = ((filters?: { queryKey?: readonly unknown[] }) => {
        seen.push(JSON.stringify(filters?.queryKey));
        return real(filters);
      });
      run(qc);
      return seen;
    };
    const event = roots((qc) => invalidateForObjectsChanged(qc, ["n1"]));
    expect(event.length).toBe(new Set(event).size);
    const views = roots((qc) => invalidateObjectViews(qc));
    expect(views.filter((k) => !event.includes(k))).toEqual([]);
  });

  test("v0_36 a burst of events is one refresh with every id", async () => {
    const flushed: string[][] = [];
    const burst = coalesceObjectsChanged((ids) => flushed.push(ids), 20);
    burst.push(["a"]);
    burst.push(["b", "a"]);
    expect(flushed).toEqual([]);
    await new Promise((r) => setTimeout(r, 60));
    expect(flushed.map((ids) => [...ids].sort())).toEqual([["a", "b"]]);
    // The next burst is its own refresh.
    burst.push(["c"]);
    await new Promise((r) => setTimeout(r, 60));
    expect(flushed.length).toBe(2);
    burst.push(["d"]);
    burst.cancel();
    await new Promise((r) => setTimeout(r, 60));
    expect(flushed.length).toBe(2);
  });

  // Fix round 6 (review r5, P2-3): a broad event stays broad when mixed with ids, either order.
  test("v0_36 a broad event mixed with identified ones flushes as broad, in either order", async () => {
    for (const order of [[[], ["a"]], [["a"], []]] as string[][][]) {
      const flushed: string[][] = [];
      const burst = coalesceObjectsChanged((ids) => flushed.push(ids), 20);
      for (const ids of order) burst.push(ids);
      await new Promise((r) => setTimeout(r, 60));
      expect(flushed).toEqual([[]]);
      // The next window starts narrow again.
      burst.push(["b"]);
      await new Promise((r) => setTimeout(r, 60));
      expect(flushed[1]).toEqual(["b"]);
    }
  });
});
