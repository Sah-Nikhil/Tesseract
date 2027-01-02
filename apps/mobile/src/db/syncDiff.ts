// v0.15 Part A: pure diff helper behind `replaceCollections`/`replaceTags`'s
// upsert-then-targeted-delete rewrite (`db/queries.ts`) — isolated here with no
// native/op-sqlite imports specifically so it's unit-testable without a DB, same
// reasoning as `ai/moldParse.ts`'s "isolate the pure logic trapped inside a
// native-importing module" pattern (CLAUDE.md § Testing).

/**
 * Ids present locally but no longer in the server's current set — the rows a
 * wholesale `DELETE FROM x` + reinsert would have implicitly deleted, that the
 * upsert-based replace instead targets explicitly (so a pre-clear step, e.g.
 * un-filing objects out of a stale Collection, can run first).
 */
export function staleIds(localIds: string[], serverIds: string[]): string[] {
  const server = new Set(serverIds);
  return localIds.filter((id) => !server.has(id));
}

export interface NamedRow {
  id: string;
  name: string;
}

/**
 * v0.20: pairs of `{ oldId, newId }` where the phone holds a tag under a name the
 * server now serves under a **different** id — the tag was recreated on the desktop
 * (`sweep_orphaned_tags` drops a tag the moment its last `object_tags` row goes, and
 * the next AI tag pass re-creates the same name with a fresh UUIDv7; `merge_tags`
 * and `delete_tag_core` do the same). `tags.name` is UNIQUE on both sides, so the
 * old row must get out of the way before the new id can be inserted — see
 * `replaceTags` for what that costs if it doesn't. A tag the desktop renamed, and
 * whose old name it gave to another tag, is in here too: it only has to let go of
 * the name.
 */
export function supersededTags(local: NamedRow[], server: NamedRow[]): { oldId: string; newId: string }[] {
  const byName = new Map(local.map((t) => [t.name, t.id]));
  const out: { oldId: string; newId: string }[] = [];
  for (const t of server) {
    const localId = byName.get(t.name);
    if (localId !== undefined && localId !== t.id) {
      out.push({ oldId: localId, newId: t.id });
    }
  }
  return out;
}
