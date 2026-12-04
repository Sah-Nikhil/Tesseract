import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

import { closeFlusherCount, registerCloseFlush, releaseCloseLocks, runHideFlushes, runQuitFlushes } from "./closeFlush";

describe("v0_36 saving before a close", () => {
  test("v0_36 every registered flusher runs and the close waits for them", async () => {
    const log: string[] = [];
    const a = registerCloseFlush(() => new Promise<void>((r) => setTimeout(() => (log.push("a"), r()), 30)));
    const b = registerCloseFlush(() => void log.push("b"));
    expect(await runQuitFlushes("close", 1000)).toEqual({ outcome: "saved", reasons: [] });
    expect(log.sort()).toEqual(["a", "b"]);
    releaseCloseLocks();
    a();
    b();
    expect(closeFlusherCount()).toBe(0);
  });

  test("v0_36 a hanging or failing flusher can't hold the close past the budget", async () => {
    const hang = registerCloseFlush(() => new Promise(() => {}));
    const started = Date.now();
    expect(await runHideFlushes(80)).toBe("timeout");
    const fail = registerCloseFlush(() => Promise.reject(new Error("disk full")));
    expect(await runQuitFlushes("quit", 80)).toEqual({ outcome: "failed", reasons: ["disk full"] });
    expect(Date.now() - started).toBeLessThan(1000);
    releaseCloseLocks();
    hang();
    fail();
  });

  test("v0_36 nothing registered closes at once", async () => {
    expect(await runHideFlushes(1000)).toBe("done");
  });

  test("v0_36 each flusher hears what the close will do", async () => {
    const seen: string[] = [];
    const un = registerCloseFlush((mode) => void seen.push(mode));
    await runHideFlushes(1000);
    await runQuitFlushes("quit", 1000);
    await runQuitFlushes("restart", 1000);
    releaseCloseLocks();
    expect(seen).toEqual(["hide", "quit", "restart"]);
    un();
  });

  // Review r4 (P2-3): a second `close-requested` listener would finish the close before the
  // other editors had saved. Only App.tsx listens and calls `finishClose`.
  test("v0_36 only App.tsx listens for close-requested and finishes the close", () => {
    const src = join(import.meta.dir, "..");
    const offenders: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const path = join(dir, name);
        if (statSync(path).isDirectory()) {
          if (name !== "mock") walk(path);
        } else if (/\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name)) {
          const text = readFileSync(path, "utf8");
          const rel = path.slice(src.length + 1).replace(/\\/g, "/");
          if (rel === "App.tsx" || rel === "lib/api.ts") continue;
          if (/CLOSE_REQUESTED_EVENT|finishClose\(|close-requested/.test(text.replace(/\/\/.*$/gm, "").replace(/\/\*[\s\S]*?\*\//g, ""))) {
            offenders.push(rel);
          }
        }
      }
    };
    walk(src);
    expect(offenders).toEqual([]);
    const app = readFileSync(join(src, "App.tsx"), "utf8");
    expect(app).toContain("api.CLOSE_REQUESTED_EVENT");
    expect(app).toContain("api.finishClose(");
  });

  // Fix round 6 (review r5, P2-2): the coordinator owns the read-only lock.
  test("v0_36 a hide unlocks every editor even when a flush hangs or fails", async () => {
    const log: string[] = [];
    const hang = registerCloseFlush(() => new Promise(() => {}), { lock: () => log.push("lock hang"), unlock: () => log.push("unlock hang") });
    const fail = registerCloseFlush(() => Promise.reject(new Error("x")), { lock: () => log.push("lock fail"), unlock: () => log.push("unlock fail") });
    expect(await runHideFlushes(50)).toBe("timeout");
    expect(log.sort()).toEqual(["lock fail", "lock hang", "unlock fail", "unlock hang"]);
    hang();
    fail();
  });

  // Fix round 13: closes run one at a time, so a quit's locks simply stay until the quit ends
  // ("Don't quit", a stale close: `releaseCloseLocks`). (The round-6 overlap rules — a hide
  // ending beside a running quit, a failed restart during a hide — are gone with the overlap.)
  test("v0_36 a quit's locks stay on until released, and a hide's come off at its end", async () => {
    let state = "editable";
    const un = registerCloseFlush(() => undefined, { lock: () => (state = "locked"), unlock: () => (state = "editable") });
    await runQuitFlushes("close", 1000);
    expect(state).toBe("locked");
    await new Promise((r) => setTimeout(r, 50));
    expect(state).toBe("locked");
    releaseCloseLocks();
    expect(state).toBe("editable");
    await runHideFlushes(1000);
    expect(state).toBe("editable");
    un();
  });
});
