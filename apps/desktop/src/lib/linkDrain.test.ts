import { describe, expect, test } from "bun:test";
import type { TesseractObject } from "@tesseract/shared";

import {
  LINK_DRAIN_EVENTS,
  LINK_DRAIN_INTERVAL_MS,
  drainPendingLinks,
  startLinkDrainTriggers,
  type LinkDrainDeps,
} from "./linkDrain";

const row = (id: string, content: string, contentFormat: "markdown" | "tiptap" = "markdown") =>
  ({ id, type: "note", title: "t", content, contentFormat }) as unknown as TesseractObject;

const tick = () => new Promise((r) => setTimeout(r, 0));

/** A fake Vault: pending ids, stored rows, and the calls reconcile got. */
function vault(rows: Record<string, TesseractObject>, pending: string[]) {
  const calls: { id: string; targets: string[]; content: string | null; format: string }[] = [];
  const deps: LinkDrainDeps = {
    listPending: () => Promise.resolve([...pending]),
    getObject: (id) => (rows[id] ? Promise.resolve(rows[id]) : Promise.reject(new Error("not found"))),
    reconcilePending: (id, targets, content, format) => {
      calls.push({ id, targets, content, format });
      // Rust's rule: applied (and cleared) only against the stored body.
      if (rows[id]?.content !== content) return Promise.resolve("stale" as const);
      pending.splice(pending.indexOf(id), 1);
      return Promise.resolve("applied" as const);
    },
    log: () => undefined,
  };
  return { deps, calls, pending };
}

describe("pending link drain (Amendment 3)", () => {
  test("v0_35 the drain reconciles each pending note with the editor's parser and clears it", async () => {
    const v = vault(
      {
        md: row("md", "[[tsr:obj-a|A]] and `[[tsr:obj-b|B]]`"),
        tt: row(
          "tt",
          JSON.stringify({
            type: "doc",
            content: [{ type: "paragraph", content: [{ type: "wikilink", attrs: { objectId: "obj-c" } }] }],
          }),
          "tiptap",
        ),
      },
      ["md", "tt"],
    );
    let applied = 0;
    const r = await drainPendingLinks({ ...v.deps, onApplied: () => (applied += 1) });
    expect(r).toEqual({ applied: 2, stale: 0, failed: 0 });
    expect(v.calls.map((c) => [c.id, c.targets, c.format])).toEqual([
      ["md", ["obj-a"], "markdown"], // the code span is not a link
      ["tt", ["obj-c"], "tiptap"],
    ]);
    expect(v.pending).toEqual([]);
    expect(applied).toBe(1);
  });

  test("v0_35 a body that changed under the drain stays pending, and is read again once", async () => {
    const rows = { n: row("n", "[[tsr:obj-x|X]]") };
    const v = vault(rows, ["n"]);
    let reads = 0;
    const stillChanging: LinkDrainDeps = {
      ...v.deps,
      // Every read returns a body that the stored one has already moved past.
      getObject: (id) => {
        reads += 1;
        return Promise.resolve(row(id, `old ${reads}`));
      },
    };
    const r = await drainPendingLinks(stillChanging);
    expect(r).toEqual({ applied: 0, stale: 1, failed: 0 });
    expect(reads).toBe(2);
    expect(v.pending).toEqual(["n"]); // only an applied reconcile clears it
  });

  test("v0_35 one note's failure is logged and the rest still drain", async () => {
    const v = vault({ ok: row("ok", "[[tsr:obj-a|A]]") }, ["gone", "ok"]);
    const logged: string[] = [];
    const r = await drainPendingLinks({ ...v.deps, log: (m) => logged.push(m) });
    expect(r).toEqual({ applied: 1, stale: 0, failed: 1 });
    expect(logged).toHaveLength(1);
    expect(v.pending).toEqual(["gone"]);
  });

  test("v0_35 drains never overlap, and a request during one runs one more pass after it", async () => {
    let inFlight = 0;
    let maxInFlight = 0;
    let lists = 0;
    let release: () => void = () => {};
    const deps: LinkDrainDeps = {
      listPending: async () => {
        lists += 1;
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        if (lists === 1) await new Promise<void>((r) => (release = r));
        inFlight -= 1;
        return [];
      },
      getObject: () => Promise.reject(new Error("unused")),
      reconcilePending: () => Promise.resolve("applied"),
    };
    const first = drainPendingLinks(deps);
    await tick();
    const second = drainPendingLinks(deps);
    const third = drainPendingLinks(deps);
    expect(second).toBe(first); // joined, not started
    expect(third).toBe(first);
    release();
    await first;
    expect(maxInFlight).toBe(1);
    expect(lists).toBe(2); // the requests during the drain asked for exactly one more pass
  });

  test("v0_35 the triggers: a drain now, every minute, and on both events", async () => {
    let drains = 0;
    const listened: string[] = [];
    const handlers: (() => void)[] = [];
    let interval: { fn: () => void; ms: number } | null = null;
    let cleared = false;
    let unlistened = 0;
    const stop = startLinkDrainTriggers(
      () => (drains += 1),
      (event, handler) => {
        listened.push(event);
        handlers.push(handler);
        return Promise.resolve(() => (unlistened += 1));
      },
      {
        setInterval: (fn, ms) => {
          interval = { fn, ms };
          return 7;
        },
        clearInterval: (id) => (cleared = id === 7),
      },
    );
    expect(drains).toBe(1); // startup
    expect(listened).toEqual([...LINK_DRAIN_EVENTS]);
    expect(LINK_DRAIN_EVENTS).toEqual(["note-versions-changed", "device-report"]);
    expect(interval!.ms).toBe(LINK_DRAIN_INTERVAL_MS);
    expect(LINK_DRAIN_INTERVAL_MS).toBe(60_000);
    interval!.fn();
    for (const h of handlers) h();
    expect(drains).toBe(4);
    stop();
    await tick();
    expect(cleared).toBe(true);
    expect(unlistened).toBe(2);
  });
});
