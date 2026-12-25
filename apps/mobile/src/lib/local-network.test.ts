import { isTailscaleAddress, LOCAL_NETWORK_WAIT_MS, waitForLocalNetwork } from './local-network';

function fakeClock() {
  let t = 0;
  return { now: () => t, delay: (ms: number) => { t += ms; return Promise.resolve(); } };
}

describe('ios pairing waits for Local Network access', () => {
  it('ios keeps asking while the question is open, and stops at the first answer', async () => {
    const answers = [false, false, true, true];
    let asked = 0;
    await expect(waitForLocalNetwork(() => Promise.resolve(answers[asked++]), fakeClock())).resolves.toBe(true);
    expect(asked).toBe(3);
  });

  it('ios gives up inside the wait when nothing ever answers', async () => {
    const clock = fakeClock();
    await expect(waitForLocalNetwork(() => Promise.resolve(false), clock)).resolves.toBe(false);
    expect(clock.now()).toBeGreaterThan(LOCAL_NETWORK_WAIT_MS / 2);
    expect(clock.now()).toBeLessThan(LOCAL_NETWORK_WAIT_MS);
  });

  it('ios only 100.64.0.0/10 is Tailscale', () => {
    expect(['100.64.0.1', '100.127.255.254'].every(isTailscaleAddress)).toBe(true);
    expect(['100.63.0.1', '100.128.0.1', '192.168.1.5', '10.100.64.1'].some(isTailscaleAddress)).toBe(false);
  });
});
