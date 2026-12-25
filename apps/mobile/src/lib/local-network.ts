// iPhone only: pairing over Wi-Fi while iOS asks for Local Network access.
//
// The first request to a local address brings up the system's question, and iOS may refuse that
// request at once, before the user has answered (Apple TN3179). Pairing's request is the first
// one, so pairing would fail under the question. The caller asks for `/health` until anything
// answers, and only then sends the single-use code. Tailscale is a VPN, which iOS doesn't count
// as the local network.

export const LOCAL_NETWORK_WAIT_MS = 20_000;
const RETRY_MS = 1_000;

/** Tailscale's own range, 100.64.0.0/10. */
export function isTailscaleAddress(addr: string): boolean {
  const m = /^100\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/.exec(addr);
  return m !== null && Number(m[1]) >= 64 && Number(m[1]) <= 127;
}

/** Whether `probe` got any answer within the wait. */
export async function waitForLocalNetwork(
  probe: () => Promise<boolean>,
  clock: { now: () => number; delay: (ms: number) => Promise<void> } = {
    now: Date.now,
    delay: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  },
): Promise<boolean> {
  const deadline = clock.now() + LOCAL_NETWORK_WAIT_MS;
  for (;;) {
    if (await probe()) return true;
    if (clock.now() + RETRY_MS >= deadline) return false;
    await clock.delay(RETRY_MS);
  }
}
