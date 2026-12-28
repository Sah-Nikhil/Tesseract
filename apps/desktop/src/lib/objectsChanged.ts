// v0.36: what the desktop does when the phone changes Objects (`objects-changed`).
//
// Before v0.36 a phone write fired no event. Only the Inbox board and canvases polled
// (15 s, while mounted); the Notes list refreshed only on window focus; so with the
// window in front a phone edit never reached the Notes screen, and the next desktop
// keystroke saved older text over it (2026-11-18 device run).
//
// Now Rust announces every phone write with the changed ids, and `App.tsx` calls
// `invalidateForObjectsChanged` once per event. The open note editor then sees its
// note's new stored text through its own props and decides what to do
// (`lib/phoneEdits.ts`).

import type { QueryClient } from "@tanstack/react-query";
import { noteVersionsKey } from "./noteHistory";

/**
 * The first element of every query key that holds Objects, or something drawn for an
 * Object (its tags, attachments, relationships, versions). A `useQuery` whose key starts
 * with anything else must be listed in `NOT_OBJECT_QUERY_KEYS` (in the test), or the
 * `v0_36` key-coverage test fails: that is how a new list can't silently miss phone
 * edits.
 *
 * `noteVersions` is refreshed per changed id, not wholesale.
 */
export const OBJECT_QUERY_ROOTS = [
  "objects",
  "object",
  "inbox",
  "canvasObjects",
  "customCanvas",
  "canvasPreviews",
  "collections",
  "tags",
  "collectionMembers",
  "tagMembers",
  "timeline",
  "attachments",
  "trash",
  "relationships",
  "boxChoices",
  "groupCards",
  "objectTags",
  "quickSearch",
  "insights",
] as const;

/** Refreshed only for the ids an event names. */
export const PER_ID_QUERY_ROOTS = ["noteVersions"] as const;

/** Not an Object list, but an insight approval from the phone changes it. */
const ALSO_REFRESHED = ["insightsCount"] as const;

/**
 * Refresh every screen that can show the changed Objects. Broad on purpose: only mounted
 * queries refetch, and an unmounted one is marked stale for its next mount — which is
 * what makes "switch notes and back" show the phone's text.
 *
 * Each root once (v0.36 review P2-3): invalidating a root twice cancels the first refetch
 * and starts a second, and the cancelled Tauri call still runs in Rust. A test checks that
 * every root `invalidateObjectViews` covers is in `OBJECT_QUERY_ROOTS`.
 */
export function invalidateForObjectsChanged(qc: QueryClient, ids: readonly string[]): void {
  for (const root of [...OBJECT_QUERY_ROOTS, ...ALSO_REFRESHED]) void qc.invalidateQueries({ queryKey: [root] });
  for (const id of ids) void qc.invalidateQueries({ queryKey: noteVersionsKey(id) });
  for (const l of subscribers) l(ids);
}

// v0.36 fix round 5 (review: Search's results stayed stale): screens that hold Objects in
// their own state, not a query (Search's one-off results), refresh them from here.
const subscribers = new Set<(ids: readonly string[]) => void>();

/** Called after each (coalesced) phone change, with its ids (empty: ids unknown). */
export function onObjectsChanged(listener: (ids: readonly string[]) => void): () => void {
  subscribers.add(listener);
  return () => {
    subscribers.delete(listener);
  };
}

/** How long events are gathered before one refresh (v0.36 review P2-3). */
export const OBJECTS_CHANGED_COALESCE_MS = 200;

/**
 * One refresh for a burst of events. A phone catching up after time offline pushes Objects
 * one request at a time, one event each; refreshing every list per event would run
 * `list_objects` (every note's body) once per push, each holding the database lock the
 * phone's next push waits for. The first event starts the timer, later ones join it (ids
 * unioned), so a long backlog still refreshes every `delayMs`.
 */
export function coalesceObjectsChanged(flush: (ids: string[]) => void, delayMs = OBJECTS_CHANGED_COALESCE_MS) {
  let ids = new Set<string>();
  // Fix round 6 (review r5, P2-3): an event with no ids means "anything may have changed"
  // (a phone Sync). Mixed with identified events in one window it must stay broad, or the
  // flush named only those ids and screens holding other Objects (Search) stayed stale.
  let broad = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  return {
    push(next: readonly string[]) {
      if (next.length === 0) broad = true;
      for (const id of next) ids.add(id);
      if (timer !== undefined) return;
      timer = setTimeout(() => {
        const out = broad ? [] : [...ids];
        ids = new Set();
        broad = false;
        timer = undefined;
        flush(out);
      }, delayMs);
    },
    cancel() {
      if (timer !== undefined) clearTimeout(timer);
      timer = undefined;
      ids = new Set();
      broad = false;
    },
  };
}

