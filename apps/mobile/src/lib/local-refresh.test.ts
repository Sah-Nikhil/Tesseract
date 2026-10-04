import { LOCAL_LIST_QUERY_KEYS, onRunEnd } from './local-refresh';

describe('v0_31_17 lists refresh after a sync run', () => {
  it('v0_31_17 a run that starts and ends refreshes once, at the end', () => {
    let busy = false;
    let ends = 0;
    const listener = onRunEnd(
      () => busy,
      () => {
        ends += 1;
      },
    );
    busy = true;
    listener();
    expect(ends).toBe(0);
    busy = false;
    listener();
    expect(ends).toBe(1);
  });

  it('v0_31_17 every run that ends refreshes, not only the first', () => {
    let busy = false;
    let ends = 0;
    const listener = onRunEnd(
      () => busy,
      () => {
        ends += 1;
      },
    );
    for (let i = 0; i < 3; i++) {
      busy = true;
      listener();
      busy = false;
      listener();
    }
    expect(ends).toBe(3);
  });

  it('v0_31_17 subscribing in the middle of a run still sees it end', () => {
    let busy = true;
    let ends = 0;
    const listener = onRunEnd(
      () => busy,
      () => {
        ends += 1;
      },
    );
    busy = false;
    listener();
    expect(ends).toBe(1);
  });

  it('v0_31_17 an event while idle refreshes nothing', () => {
    let ends = 0;
    const listener = onRunEnd(
      () => false,
      () => {
        ends += 1;
      },
    );
    listener();
    listener();
    expect(ends).toBe(0);
  });

  it('v0_31_17 the keyword search refreshes, the semantic one does not', () => {
    const heads = LOCAL_LIST_QUERY_KEYS.map((k) => k.join('/'));
    expect(heads).toContain('search/keyword');
    expect(heads).not.toContain('search');
    expect(heads).not.toContain('search/semantic');
  });
});
