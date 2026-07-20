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
