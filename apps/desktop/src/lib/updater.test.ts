import { describe, expect, test } from "bun:test";

import { runInstall, updateCheckMessage } from "./updater";

// v0.36 fix round 14 (review r13, P3-1): on Windows the updater plugin's `install()` ends the
// process from inside, so the model servers must already be stopped, and nothing after
// `install()` can be relied on there.
describe("v0_36 the updater's restart (fix round 14)", () => {
  const steps = (log: string[], fail: { prepare?: string; install?: string } = {}) => ({
    prepare: () => (fail.prepare ? Promise.reject(new Error(fail.prepare)) : (log.push("prepare_update_install"), Promise.resolve())),
    install: () => (log.push("install"), fail.install ? Promise.reject(new Error(fail.install)) : Promise.resolve()),
    carryOut: () => (log.push("finish_close"), Promise.resolve(true)),
  });

  test("v0_36 the model servers are stopped before install, and the restart comes after it", async () => {
    const log: string[] = [];
    expect(await runInstall(steps(log))).toBe(true);
    expect(log).toEqual(["prepare_update_install", "install", "finish_close"]);
  });

  test("v0_36 a failed install restarts nothing", async () => {
    const log: string[] = [];
    const out = await runInstall(steps(log, { install: "signature mismatch" })).catch((e: unknown) => String(e));
    expect(out).toContain("signature mismatch");
    expect(log).toEqual(["prepare_update_install", "install"]);
  });

  test("v0_36 a failed server stop installs nothing", async () => {
    const log: string[] = [];
    const out = await runInstall(steps(log, { prepare: "ipc" })).catch((e: unknown) => String(e));
    expect(out).toContain("ipc");
    expect(log).toEqual([]);
  });
});

describe("macos an update check that finds no file for this system", () => {
  test("macos it says so plainly, and other failures keep their reason", () => {
    const missing = 'None of the fallback platforms `["darwin-aarch64-app", "darwin-aarch64"]` were found in the response `platforms` object';
    expect(updateCheckMessage(missing)).toBe("The latest release has no version for this system yet.");
    expect(updateCheckMessage(new Error("network down"))).toBe("Update check failed: network down");
  });
});
