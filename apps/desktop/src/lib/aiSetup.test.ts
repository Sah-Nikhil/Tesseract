import { describe, expect, test } from "bun:test";

import type { AiSetupItem, AiSetupStatus } from "./api";
import {
  isSetupComplete,
  isSetupRunning,
  lacksSpace,
  missingSummary,
  setupActionLabel,
  setupHint,
  setupPct,
} from "./aiSetup";

const item = (over: Partial<AiSetupItem>): AiSetupItem => ({
  key: "text:embeddinggemma-300m-q8",
  kind: "model",
  slot: "text",
  id: "embeddinggemma-300m-q8",
  label: "EmbeddingGemma 300m (Q8_0)",
  bytes: 328_577_056,
  remaining: 328_577_056,
  state: "waiting",
  error: null,
  ...over,
});

const status = (over: Partial<AiSetupStatus>): AiSetupStatus => ({
  supported: true,
  phase: "idle",
  items: [],
  remainingBytes: 0,
  neededBytes: 0,
  freeBytes: 100_000_000_000,
  runDownloaded: 0,
  runTotal: 0,
  current: null,
  error: null,
  ...over,
});

describe("one-tap AI setup", () => {
  test("v0_37 the label carries the size including the missing engine", () => {
    const s = status({
      items: [
        item({ key: "server:llama-server", kind: "runtime", slot: "server", id: "llama-server", label: "AI engine", bytes: 33_077_827, remaining: 33_077_827 }),
        item({}),
      ],
      remainingBytes: 33_077_827 + 328_577_056,
      neededBytes: 500_000_000,
    });
    expect(setupActionLabel(s)).toBe("Set up AI (362 MB)");
    expect(missingSummary(s)).toBe("1 AI engine and 1 model");
    expect(isSetupComplete(s)).toBe(false);
  });

  test("v0_37 a partial from an earlier run reads as Resume, a failed run as Retry", () => {
    const partial = status({ items: [item({ remaining: 100_000_000 })], remainingBytes: 100_000_000 });
    expect(setupActionLabel(partial)).toBe("Resume setup (100 MB left)");
    const failed = status({
      phase: "failed",
      items: [item({ state: "failed", error: "sha256 mismatch (corrupt download, removed)" })],
      remainingBytes: 328_577_056,
    });
    expect(setupActionLabel(failed)).toBe("Retry (329 MB)");
    expect(setupHint(failed)).toBe("EmbeddingGemma 300m (Q8_0): sha256 mismatch (corrupt download, removed)");
  });

  test("v0_37 running shows the current item and run progress; stopping is running", () => {
    const s = status({
      phase: "running",
      items: [item({ state: "downloading" })],
      current: "text:embeddinggemma-300m-q8",
      runDownloaded: 164_000_000,
      runTotal: 328_577_056,
    });
    expect(isSetupRunning(s)).toBe(true);
    expect(isSetupRunning({ ...s, phase: "stopping" })).toBe(true);
    expect(setupPct(s)).toBe(50);
    expect(setupHint(s)).toBe("Downloading EmbeddingGemma 300m (Q8_0) · 164 MB of 329 MB");
    expect(setupHint({ ...s, items: [item({ state: "verifying" })] })).toContain("Checking");
    expect(setupPct({ ...s, runTotal: 0 })).toBeNull();
  });

  test("v0_37 too little disk space is said before starting", () => {
    const s = status({ items: [item({})], remainingBytes: 328_577_056, neededBytes: 345_000_000, freeBytes: 100_000_000 });
    expect(lacksSpace(s)).toBe(true);
    expect(setupHint(s)).toBe("Needs 345 MB free in the model folder; 100 MB available.");
    expect(lacksSpace({ ...s, freeBytes: null })).toBe(false);
  });

  test("v0_37 everything installed is complete, never while a run is going", () => {
    const s = status({ items: [item({ state: "installed", remaining: 0 })], remainingBytes: 0 });
    expect(isSetupComplete(s)).toBe(true);
    expect(isSetupComplete({ ...s, phase: "running" })).toBe(false);
    expect(isSetupComplete(status({}))).toBe(false);
    // A complete partial: nothing to fetch, still to verify and move into place.
    const fullPart = status({ items: [item({ remaining: 0, state: "waiting" })], remainingBytes: 0 });
    expect(isSetupComplete(fullPart)).toBe(false);
  });
});
