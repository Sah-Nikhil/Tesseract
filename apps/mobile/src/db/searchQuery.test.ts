import { ftsMatchQuery, orderByIds, searchEmptyState } from './searchQuery';

describe('v0_31_7 searchEmptyState', () => {
  const state = (query: string, debounced: string, mode: 'keyword' | 'semantic', isFetching: boolean) =>
    searchEmptyState({ query, debounced, mode, isFetching });

  it('never says "No matches" while the typed text has not been searched yet', () => {
    expect(state('meet', 'mee', 'keyword', false)).toBe('pending');
    expect(state('meet', '', 'keyword', false)).toBe('pending');
    expect(state('meet', 'mee', 'semantic', false)).toBe('waiting-on-desktop');
  });

  it('never says it while the search for it is running', () => {
    expect(state('meet', 'meet', 'keyword', true)).toBe('pending');
    expect(state('meet', 'meet', 'semantic', true)).toBe('waiting-on-desktop');
  });

  it('says it once the search for the current text finished empty', () => {
    expect(state('meet', 'meet', 'keyword', false)).toBe('no-matches');
    expect(state(' meet ', 'meet', 'semantic', false)).toBe('no-matches');
  });

  it('is idle with nothing typed', () => {
    expect(state('   ', 'meet', 'keyword', true)).toBe('idle');
  });
});

// NOTE: no array destructuring and no spread anywhere in this file. bun's flattened
// node_modules doesn't hoist `@babel/runtime` into apps/mobile, so a construct that
// makes babel emit `_slicedToArray`/`_toConsumableArray` fails the WHOLE jest suite at
// import time (see apps/mobile/CLAUDE.md § Testing).

describe('v0_25 ftsMatchQuery', () => {
  it('appends the prefix operator outside the quotes, so `meet` can find `meeting`', () => {
    expect(ftsMatchQuery('meet')).toBe('"meet"*');
    expect(ftsMatchQuery('meet notes')).toBe('"meet"* "notes"*');
  });

  it('still quotes the token itself, so FTS5 operators stay unreachable from the box', () => {
    // The `*` is syntax we added; everything the user typed stays inside the quotes,
    // where `-`, `:`, `NEAR` and a typed `*` are all inert literals.
    expect(ftsMatchQuery('NEAR')).toBe('"NEAR"*');
    expect(ftsMatchQuery('a-b')).toBe('"a-b"*');
    expect(ftsMatchQuery('col:val')).toBe('"col:val"*');
    expect(ftsMatchQuery('star*')).toBe('"star*"*');
  });

  it('doubles an embedded quote rather than closing the literal early', () => {
    expect(ftsMatchQuery('say"hi')).toBe('"say""hi"*');
  });

  it('returns empty for a query with no tokens — the caller must not read that as match-all', () => {
    expect(ftsMatchQuery('')).toBe('');
    expect(ftsMatchQuery('   ')).toBe('');
  });

  it('collapses runs of whitespace instead of emitting empty phrases', () => {
    expect(ftsMatchQuery('  meet   notes  ')).toBe('"meet"* "notes"*');
  });
});

describe('v0_25 orderByIds', () => {
  const a = { id: 'a' };
  const b = { id: 'b' };
  const c = { id: 'c' };

  it('returns rows in the order the DESKTOP ranked them, not the order SQLite returned', () => {
    // `WHERE id IN (...)` gives no ordering guarantee, so a pass-through here would
    // silently discard the entire result of the search and leave the right Objects in
    // an arbitrary order.
    expect(orderByIds([a, b, c], ['c', 'a', 'b'])).toEqual([c, a, b]);
  });

  it('skips an id the phone has not synced yet, without an error or a gap', () => {
    // D4: the pull cursor lags by design (ADR-0028). A ranked id with no local row is
    // normal — it must not throw, and it must not become a blank row.
    expect(orderByIds([a, c], ['a', 'b', 'c'])).toEqual([a, c]);
  });

  it('drops a local row the desktop did not rank', () => {
    expect(orderByIds([a, b, c], ['b'])).toEqual([b]);
  });

  it('handles the empty cases both ways round', () => {
    expect(orderByIds([], ['a'])).toEqual([]);
    expect(orderByIds([a], [])).toEqual([]);
  });

  it('emits a duplicated id once per occurrence rather than dropping it', () => {
    // Not a case the fuse produces today (`rrf_fuse` keys on id), but the function must
    // not quietly deduplicate — that would be it inventing a policy of its own.
    expect(orderByIds([a, b], ['a', 'a', 'b'])).toEqual([a, a, b]);
  });
});
