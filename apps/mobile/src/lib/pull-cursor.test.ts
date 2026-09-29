import { laterRepullFrom, pullStart } from './pull-cursor';

describe('v0_31_1 pull cursor', () => {
  it('starts at the cursor when nothing was dropped last time', () => {
    expect(pullStart(5000, null)).toBe(5000);
  });

  it('starts at the dropped page when that is earlier than the cursor', () => {
    expect(pullStart(5000, 0)).toBe(0);
    expect(pullStart(5000, 1200)).toBe(1200);
    // Never later than the cursor: that would skip rows nobody has pulled.
    expect(pullStart(5000, 9000)).toBe(5000);
  });

  it('remembers the earliest page that dropped a link', () => {
    let from: number | null = null;
    from = laterRepullFrom(from, 3000);
    from = laterRepullFrom(from, 7000);
    expect(from).toBe(3000);
  });
});
