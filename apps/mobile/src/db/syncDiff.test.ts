import { staleIds, supersededTags } from './syncDiff';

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

describe('v0_20 supersededTags', () => {
  it('pairs a name the server now serves under a different id', () => {
    const local = [{ id: 'old', name: 'tesseract' }];
    const server = [{ id: 'new', name: 'tesseract' }];
    expect(supersededTags(local, server)).toEqual([{ oldId: 'old', newId: 'new' }]);
  });

  it('ignores a name whose id is unchanged', () => {
    const same = [{ id: 'a', name: 'tesseract' }];
    expect(supersededTags(same, same)).toEqual([]);
  });

  it('ignores a tag the phone has never seen', () => {
    expect(supersededTags([], [{ id: 'new', name: 'tesseract' }])).toEqual([]);
  });

  it('ignores a local tag the server dropped entirely (that is staleIds’ job)', () => {
    const local = [{ id: 'old', name: 'gone' }];
    const server = [{ id: 'new', name: 'kept' }];
    expect(supersededTags(local, server)).toEqual([]);
  });

  it('reports a two-way rename as two independent supersessions', () => {
    const local = [
      { id: 'a', name: 'one' },
      { id: 'b', name: 'two' },
    ];
    const server = [
      { id: 'c', name: 'one' },
      { id: 'd', name: 'two' },
    ];
    expect(supersededTags(local, server)).toEqual([
      { oldId: 'a', newId: 'c' },
      { oldId: 'b', newId: 'd' },
    ]);
  });

  it('empty in, empty out', () => {
    expect(supersededTags([], [])).toEqual([]);
  });
});
