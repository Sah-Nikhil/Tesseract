import { startPairingAttempt } from './pairing-attempt';

describe('v0_46 a late approval', () => {
  it('v0_46 counts while no newer code was scanned, and never after', () => {
    const first = startPairingAttempt();
    expect(first()).toBe(true);
    const second = startPairingAttempt();
    expect([first(), second()]).toEqual([false, true]);
  });
});
