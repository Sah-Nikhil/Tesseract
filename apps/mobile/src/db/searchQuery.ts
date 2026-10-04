// v0.25 (ADR-0037) — the two pure pieces of mobile search.
//
// Split out of `db/queries.ts` for the same reason `moldParse.ts` was split out of
// `molding.ts`: that file imports `@op-engineering/op-sqlite`, which is JSI-native and
// unreachable from jest, so anything living inside it is untestable by construction.
// These two functions are the parts of remote search that can actually be *wrong* in a
// way arithmetic can catch — the ordering contract and the token builder — so they live
// where the suite can reach them. `queries.ts` imports them and stays a thin DB layer.

/**
 * D7: build the FTS5 `MATCH` argument for a user query, with prefix matching.
 *
 * Each whitespace-separated token becomes its own quoted string literal (doubling any
 * embedded quote) followed by `*`. Adjacent quoted phrases are an implicit AND in FTS5,
 * which is the behaviour this screen already had.
 *
 * **The quoting is the injection guard and the `*` sits outside it.** A quoted literal
 * neutralises everything a raw token could otherwise be read as — `-`, `:`, `NEAR`, a
 * bare `*` — and appending `*` after the closing quote is FTS5's prefix syntax rather
 * than anything the user typed. So `meet` finds `meeting` without `AND NOT` or `NEAR`
 * ever becoming reachable from the search box.
 *
 * Why prefix matching here when the desktop's FTS half deliberately refuses it: this is
 * now a **fallback** that carries real weight. D5 makes local FTS what the user gets
 * whenever the laptop is asleep — which is most of the time a phone is in a hand — so
 * the cheapest recall win available offline is worth taking. It is not a substitute for
 * the semantic half (ADR-0037 says so explicitly): a prefix still requires the word to
 * be *present*, and "that thing about pricing objections" finds nothing lexically when
 * the note says "customers pushed back on cost".
 *
 * Returns `''` for a query with no tokens; the caller must treat that as "no search",
 * not as "match everything".
 *
 * Empty and punctuation-only phrases (`""*`, `"-"*`) are safe: SQLite returns zero rows
 * rather than a syntax error. Verified against FTS5 directly, not assumed.
 */
export function ftsMatchQuery(query: string): string {
  const tokens = query.split(/\s+/).filter(Boolean);
  const phrases: string[] = [];
  for (const token of tokens) {
    phrases.push(`"${token.replace(/"/g, '""')}"*`);
  }
  return phrases.join(' ');
}

/**
 * v0.31.17: the local keyword search, over both indexes: `fts_objects` (title, AI title,
 * summary, flattened content) and `fts_bookmark_comments` (a Bookmark's comment,
 * migration 13). Each index gives the Objects it matched with their bm25 score; an
 * Object matched by both appears once, at its better score (bm25 is lower-is-better).
 *
 * `cols` is the `o.`-qualified column list to select. Binds: the `ftsMatchQuery` string
 * twice (once per index), then the limit.
 */
export function keywordSearchSql(cols: string): string {
  return (
    `SELECT ${cols} FROM (` +
    'SELECT f.rowid AS hit, bm25(fts_objects) AS score FROM fts_objects f WHERE fts_objects MATCH ? ' +
    'UNION ALL ' +
    'SELECT bo.rowid AS hit, bm25(fts_bookmark_comments) AS score FROM fts_bookmark_comments c ' +
    'JOIN object_ext_bookmark b ON b.rowid = c.rowid JOIN objects bo ON bo.id = b.object_id ' +
    'WHERE fts_bookmark_comments MATCH ?' +
    ') m JOIN objects o ON o.rowid = m.hit WHERE o.deleted_at IS NULL ' +
    'GROUP BY o.rowid ORDER BY MIN(m.score) LIMIT ?'
  );
}

/** What the Search screen's empty list shows (it shows rows whenever there are any). */
export type SearchEmptyState = 'idle' | 'pending' | 'waiting-on-desktop' | 'no-matches';

/**
 * v0.31.7: what the empty result list should say, given the text in the box, the text
 * the last search ran with (after the 400 ms debounce), the mode and whether a fetch is
 * in flight.
 *
 * **"No matches" only once a search for the current text has finished.** Before this,
 * the empty state read the undebounced text, so for the 400 ms after every keystroke,
 * and while the local query ran, the screen said "Nothing in your Vault matches …" and
 * then replaced it with the results (2026-09-29 phone run, both modes). While a search
 * is pending: Semantic shows the desktop spinner and its sentence (the model load can
 * take seconds), Keyword shows nothing (it is milliseconds).
 */
export function searchEmptyState(input: {
  query: string;
  debounced: string;
  mode: 'keyword' | 'semantic';
  isFetching: boolean;
}): SearchEmptyState {
  const typed = input.query.trim();
  if (typed.length === 0) return 'idle';
  const pending = typed !== input.debounced.trim() || input.isFetching;
  if (pending) return input.mode === 'semantic' ? 'waiting-on-desktop' : 'pending';
  return 'no-matches';
}

/**
 * D4/ADR-0037: reorder locally-fetched rows to match a ranking the desktop produced,
 * dropping any id with no local row.
 *
 * Two rules, and both are load-bearing.
 *
 * **The desktop's order is the answer.** `SELECT ... WHERE id IN (...)` returns rows in
 * whatever order SQLite finds convenient, which is not the RRF ranking — re-sorting, or
 * simply not sorting, discards the entire result of the search and leaves a list that
 * happens to contain the right Objects in the wrong order. This is the phone-side mirror
 * of the desktop's `materialize_in_order`.
 *
 * **A missing id is skipped silently.** The pull cursor lags by design (ADR-0028), so
 * the desktop can legitimately rank an Object the phone has not synced yet. That is
 * normal, not an error: it must not throw, must not surface a message, and above all
 * must not render as a blank row.
 *
 * Generic over the row type so it can be tested without constructing a `TesseractObject`.
 */
export function orderByIds<T extends { id: string }>(rows: T[], ids: string[]): T[] {
  const byId = new Map<string, T>();
  for (const row of rows) {
    byId.set(row.id, row);
  }
  const out: T[] = [];
  for (const id of ids) {
    const row = byId.get(id);
    if (row !== undefined) {
      out.push(row);
    }
  }
  return out;
}
