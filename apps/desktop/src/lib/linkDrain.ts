// v0.35 Amendment 3 (ADR-0055, 2026-11-18): the desktop drains the pending link-reconcile
// list. Rust queues a Note (`pending_link_reconciles`) in the same transaction as a body
// change it can't reconcile itself — a restore of a markdown version, a phone edit of a
// markdown Note — because the markdown grammar lives only in the editor's parser here.
//
// Each pending Note is read, parsed with the editor's own parser, and reconciled with the
// round-6 stale-body check (`reconcile_pending_links`): Rust removes it from the list only
// when the reconcile matched the Note's current body. "Stale" keeps it; the drain reads it
// again once and retries, and otherwise the next drain does.
//
// Triggers (`startLinkDrainTriggers`, wired once in App.tsx): app startup, the
// `note-versions-changed` event, every minute, a phone sync report (`device-report`), and the
// desktop toolbar's Sync button (`requestLinkDrain`). Nothing depends on one event being seen.
// One drain at a time; a request during a drain runs one more pass after it. Failures are
// logged, never toasted per note.

import type { TesseractObject } from "@tesseract/shared";
import { markdownWikilinkTargets } from "./noteHistory";
import { parseContent, wikilinkTargets } from "./tiptap";

export const LINK_DRAIN_INTERVAL_MS = 60_000;

/** The events that trigger a drain. Mirrors `server::handlers::NOTE_VERSIONS_CHANGED_EVENT`
 *  and the phone's sync report event (`server::handlers::sync_report`). */
export const LINK_DRAIN_EVENTS = ["note-versions-changed", "device-report"] as const;

export interface LinkDrainDeps {
  listPending: () => Promise<string[]>;
  getObject: (id: string) => Promise<TesseractObject>;
  reconcilePending: (
    noteId: string,
    targetIds: string[],
    expectedContent: string | null,
    expectedFormat: string,
  ) => Promise<"applied" | "stale" | null | undefined>;
  /** Called once after a drain that applied at least one Note (refresh relationship views). */
  onApplied?: () => void;
  log?: (message: string, err?: unknown) => void;
}

export interface DrainResult {
  applied: number;
  stale: number;
  failed: number;
}

/** The links of a body, by the parser the editor uses for its format. */
export function bodyWikilinkTargets(note: Pick<TesseractObject, "content" | "contentFormat">): string[] {
  return markdownWikilinkTargets(note) ?? wikilinkTargets(parseContent(note.content));
}

/** One pending Note: read, parse, reconcile against that body; once more if it changed. */
async function drainNote(id: string, deps: LinkDrainDeps): Promise<"applied" | "stale"> {
  for (let attempt = 0; attempt < 2; attempt++) {
    const row = await deps.getObject(id);
    const result = await deps.reconcilePending(
      id,
      row.type === "note" ? bodyWikilinkTargets(row) : [],
      row.content,
      row.contentFormat ?? "tiptap",
    );
    if (result !== "stale") return "applied";
  }
  return "stale";
}

async function drainOnce(deps: LinkDrainDeps): Promise<DrainResult> {
  const result: DrainResult = { applied: 0, stale: 0, failed: 0 };
  const log = deps.log ?? ((m: string, e?: unknown) => console.warn(`[tesseract] ${m}`, e ?? ""));
  let ids: string[];
  try {
    ids = await deps.listPending();
  } catch (e) {
    log("could not read the pending link list", e);
    return result;
  }
  for (const id of ids) {
    try {
      result[await drainNote(id, deps)] += 1;
    } catch (e) {
      result.failed += 1;
      log(`could not reconcile the links of ${id}`, e);
    }
  }
  return result;
}

let running: Promise<DrainResult> | null = null;
let again = false;

/**
 * Drain the pending list. Single-flight: while a drain runs, a call returns that drain's
 * promise and asks for one more pass after it, so an entry queued mid-drain isn't left
 * for the next minute.
 */
export function drainPendingLinks(deps: LinkDrainDeps): Promise<DrainResult> {
  if (running) {
    again = true;
    return running;
  }
  running = (async () => {
    const total: DrainResult = { applied: 0, stale: 0, failed: 0 };
    do {
      again = false;
      const r = await drainOnce(deps);
      total.applied += r.applied;
      total.stale += r.stale;
      total.failed += r.failed;
    } while (again);
    if (total.applied > 0) deps.onApplied?.();
    return total;
  })().finally(() => {
    running = null;
  });
  return running;
}

let configured: LinkDrainDeps | null = null;

/** Set once by App.tsx with the real commands, so other screens can ask for a drain. */
export function configureLinkDrain(deps: LinkDrainDeps | null): void {
  configured = deps;
}

/** A drain with the app's commands (the toolbar's Sync, a desktop restore). No-op before
 *  App.tsx has configured it. */
export function requestLinkDrain(): Promise<DrainResult | null> {
  return configured ? drainPendingLinks(configured) : Promise.resolve(null);
}

/**
 * Wire every trigger but the Sync button: a drain now (startup), one every minute, and one
 * on each of `LINK_DRAIN_EVENTS`. Returns the cleanup. `listen` and the timer functions are
 * injected so the wiring has a test.
 */
export function startLinkDrainTriggers(
  drain: () => void,
  listen: (event: string, handler: () => void) => Promise<() => void>,
  timers: { setInterval: (fn: () => void, ms: number) => unknown; clearInterval: (id: unknown) => void } = {
    setInterval: (fn, ms) => setInterval(fn, ms),
    clearInterval: (id) => clearInterval(id as ReturnType<typeof setInterval>),
  },
): () => void {
  drain();
  const timer = timers.setInterval(drain, LINK_DRAIN_INTERVAL_MS);
  const subs = LINK_DRAIN_EVENTS.map((event) => listen(event, drain));
  return () => {
    timers.clearInterval(timer);
    for (const s of subs) void s.then((un) => un());
  };
}
