import { staleIds } from './syncDiff';

describe('v0_15 staleIds', () => {
  it('returns local ids absent from the server set', () => {
    expect(staleIds(['a', 'b', 'c'], ['a', 'c'])).toEqual(['b']);
  });

  it('empty when every local id is still on the server', () => {
    expect(staleIds(['a', 'b'], ['a', 'b', 'c'])).toEqual([]);
  });

  it('every local id is stale when the server set is empty', () => {
    expect(staleIds(['a', 'b'], [])).toEqual(['a', 'b']);
  });

  it('empty in, empty out', () => {
    expect(staleIds([], [])).toEqual([]);
  });

  it('preserves local order, not server order', () => {
    expect(staleIds(['z', 'y', 'x'], ['x'])).toEqual(['z', 'y']);
  });
});
