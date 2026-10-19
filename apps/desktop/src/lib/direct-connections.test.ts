import { describe, expect, test } from "bun:test";
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import type { FirewallState } from "./api";
import { directConnections, type DirectConnectionsDeps } from "./direct-connections";

// v0.32 D13: Settings → Phone sync's Allow, over stand-ins for the app.

/** A fake app: a firewall in `state`, and an Allow the test finishes. */
function fakeApp(state: FirewallState) {
  const app = {
    state,
    allows: 0,
    toasts: [] as string[],
    finishAllow: (_result: FirewallState | Error) => {},
  };
  const deps: DirectConnectionsDeps = {
    firewallAllow: () => {
      app.allows += 1;
      return new Promise<FirewallState>((resolve, reject) => {
        app.finishAllow = (result) => (result instanceof Error ? reject(result) : resolve(result));
      });
    },
    toastError: (message) => app.toasts.push(message),
  };
  return { app, dc: directConnections(deps), qc: new QueryClient() };
}

/** Lets the promise chains between the fakes run. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("v0_32 direct connections", () => {
  // Review r5 (L3): a second click while the UAC prompt is open raises no second prompt.
  test("v0_32 one Allow at a time", async () => {
    const { app, dc, qc } = fakeApp("missing");
    const seen: boolean[] = [];
    const unsubscribe = dc.subscribe(() => seen.push(dc.isAllowing()));
    const first = dc.allow(qc);
    expect(app.allows).toBe(1);
    expect(dc.isAllowing()).toBe(true);
    const second = dc.allow(qc);
    expect(second).toBe(first);
    expect(app.allows).toBe(1);
    app.finishAllow("allowed");
    await Promise.all([first, second]);
    expect(dc.isAllowing()).toBe(false);
    expect(seen).toEqual([true, false]);
    // A later click runs a new Allow.
    const again = dc.allow(qc);
    expect(app.allows).toBe(2);
    app.finishAllow("allowed");
    await again;
    unsubscribe();
  });

  // Review r7 (M1): with the Settings row on screen, Allow's `blockedByRule` was replaced
  // by the refetch straight after it, which read `blocked` again and offered Allow again.
  // Rust now remembers the rule Allow left in place, so its later reads say
  // `blockedByRule` too; the row (an active observer here, like Settings' `useQuery`)
  // must keep showing that through the refetch, a later one, and a remount.
  test("v0_32 a block Allow left in place stays blockedByRule on the row", async () => {
    const { app, dc, qc } = fakeApp("blocked");
    let reads = 0;
    const row = () =>
      new QueryObserver<FirewallState>(qc, {
        queryKey: ["firewall-state"],
        queryFn: () => {
          reads += 1;
          return Promise.resolve(app.state);
        },
      });
    const observer = row();
    const unsubscribe = observer.subscribe(() => {});
    await settle();
    expect(observer.getCurrentResult().data).toBe("blocked");
    const allowed = dc.allow(qc);
    // `ReplaceBlock` ran and the block is still there: Rust answers `blockedByRule` and
    // remembers the rule, so every read after it says the same.
    app.state = "blockedByRule";
    app.finishAllow("blockedByRule");
    const readsBefore = reads;
    await allowed;
    expect(reads).toBe(readsBefore + 1);
    expect(observer.getCurrentResult().data).toBe("blockedByRule");
    await qc.refetchQueries({ queryKey: ["firewall-state"] });
    expect(observer.getCurrentResult().data).toBe("blockedByRule");
    unsubscribe();
    const remounted = row();
    const unsubscribeAgain = remounted.subscribe(() => {});
    await settle();
    expect(remounted.getCurrentResult().data).toBe("blockedByRule");
    unsubscribeAgain();
    expect(app.allows).toBe(1);
  });

  // Review r5 (L2): Rust answers a declined UAC prompt with the state read again, so
  // only a real failure toasts.
  test("v0_32 only a failed Allow toasts", async () => {
    const { app, dc, qc } = fakeApp("missing");
    const declined = dc.allow(qc);
    app.finishAllow("missing");
    await declined;
    expect(app.toasts).toEqual([]);
    expect(qc.getQueryData<FirewallState>(["firewall-state"])).toBe("missing");
    const failed = dc.allow(qc);
    app.finishAllow(new Error("adding the firewall rule failed: netsh exited with code 1"));
    await failed;
    expect(app.toasts).toEqual(["Couldn't add the firewall rule: Error: adding the firewall rule failed: netsh exited with code 1."]);
  });
});
