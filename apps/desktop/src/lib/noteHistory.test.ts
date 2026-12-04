import { describe, expect, test } from "bun:test";
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import type { TesseractObject } from "@tesseract/shared";

import { SaveTracker } from "./noteSave";
import {
  VERSION_HISTORY_CHOICES,
  afterNoteWrite,
  markdownWikilinkTargets,
  noteVersionsKey,
  seedObject,
  historyChoiceFromValue,
  historyChoiceLabel,
  historyChoiceValue,
  runRestore,
  sourceLabel,
  versionDoc,
  versionSize,
  versionLabel,
  versionTime,
  waitForMutationsIdle,
} from "./noteHistory";

const MIN = 60_000;
const NOW = new Date(2026, 10, 17, 15, 0, 0).getTime();

describe("note history wording", () => {
  test("v0_35 versions read as recent times, then dates with their time", () => {
    expect(versionTime(NOW - 10_000, NOW)).toBe("Just now");
    expect(versionTime(NOW - 12 * MIN, NOW)).toBe("12 min ago");
    expect(versionTime(NOW - 3 * 60 * MIN, NOW)).toBe("3 h ago");
    expect(versionTime(new Date(2026, 10, 17, 1, 30).getTime(), NOW)).toMatch(/^Today /);
    expect(versionTime(new Date(2026, 10, 16, 14, 5).getTime(), NOW)).toMatch(/^Yesterday /);
    expect(versionTime(new Date(2026, 9, 2, 9, 0).getTime(), NOW)).not.toMatch(/2026/);
    expect(versionTime(new Date(2025, 9, 2, 9, 0).getTime(), NOW)).toMatch(/2025/);
    expect(versionTime(NOW + 5000, NOW)).toBe("Just now"); // a clock a little ahead
  });

  test("v0_35 the source badge names where the edit came from", () => {
    expect(sourceLabel("desktop")).toBe("Desktop");
    expect(sourceLabel("phone")).toBe("Phone");
    expect(sourceLabel("restore")).toBe("Before restore");
  });

  test("v0_35 sizes are a hint, not a byte count", () => {
    expect(versionSize(900)).toBe("900 B");
    expect(versionSize(1536)).toBe("1.5 KB");
    expect(versionSize(3 * 1024 * 1024)).toBe("3.0 MB");
  });
});

describe("version history setting", () => {
  test("v0_35 the five lengths round-trip through the Select, forever as null", () => {
    expect(VERSION_HISTORY_CHOICES).toEqual([7, 30, 90, 365, null]);
    for (const days of VERSION_HISTORY_CHOICES) {
      expect(historyChoiceFromValue(historyChoiceValue(days))).toBe(days);
    }
    expect(historyChoiceValue(undefined)).toBe("30"); // settings not loaded yet: the default
    expect(VERSION_HISTORY_CHOICES.map(historyChoiceLabel)).toEqual([
      "1 week",
      "30 days",
      "90 days",
      "1 year",
      "Forever",
    ]);
  });
});

describe("version body", () => {
  test("v0_35 a version is decoded by its own format, not the Note's", () => {
    const tiptap = versionDoc({
      contentFormat: "tiptap",
      content: JSON.stringify({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "hi" }] }] }),
    });
    expect(tiptap.content?.[0]?.content?.[0]?.text).toBe("hi");
    const md = versionDoc({ contentFormat: "markdown", content: "# Title\n\nbody" });
    expect(md.content?.[0]?.type).toBe("heading");
    expect(JSON.stringify(md)).toContain("body");
  });
});

const note = (content: string): TesseractObject =>
  ({ id: "n", type: "note", title: "t", content, contentFormat: "tiptap" }) as unknown as TesseractObject;

/** Steps that log, around a real `SaveTracker` whose save is a real TanStack mutation. */
function restoreHarness(qc: QueryClient, saveResults: boolean[]) {
  const log: string[] = [];
  const tracker = new SaveTracker();
  let locked = false;
  const save = () =>
    tracker.run(() =>
      qc
        .getMutationCache()
        .build(qc, {
          mutationFn: () => {
            const ok = saveResults.shift() ?? true;
            log.push(ok ? "save ok" : "save failed");
            return ok ? Promise.resolve() : Promise.reject(new Error("disk full"));
          },
        })
        .execute(undefined)
        .then(() => undefined),
    );
  const steps = {
    lockEditor: () => {
      locked = true;
      log.push("lock");
    },
    saveEditor: () => tracker.confirm(save),
    unlockEditor: () => {
      locked = false;
      log.push("unlock");
    },
    unmountEditor: () => log.push("unmount"),
    waitForSaves: () => waitForMutationsIdle(qc, 1000),
    restore: () => {
      log.push("restore");
      return Promise.resolve(note("restored text"));
    },
    applyRestored: (o: TesseractObject) => {
      seedObject(qc, o);
      log.push("seed");
    },
    remountEditor: () => log.push("remount"),
  };
  return { log, tracker, save, steps, isLocked: () => locked };
}

describe("restore order", () => {
  test("v0_35 everything is saved before the editor goes, and the editor returns after the seed", async () => {
    const qc = new QueryClient();
    const h = restoreHarness(qc, [true]);
    h.tracker.edited(); // a keystroke the debounce hasn't saved yet
    const result = await runRestore(h.steps);
    expect(result.content).toBe("restored text");
    expect(h.log).toEqual(["lock", "save ok", "unmount", "restore", "seed", "remount"]);
  });

  test("v0_35 a final save that fails stops the restore with the editor and its draft still there", async () => {
    const qc = new QueryClient();
    const h = restoreHarness(qc, [false]);
    h.tracker.edited();
    const failure = await runRestore(h.steps).then(
      () => null,
      (e: unknown) => e,
    );
    expect(String(failure)).toContain("disk full");
    expect(h.log).toEqual(["lock", "save failed", "unlock"]);
    expect(h.isLocked()).toBe(false);
    expect(h.tracker.dirty).toBe(true); // the draft is still unsaved, and still on screen
  });

  test("v0_35 an earlier autosave that failed is saved again before restoring", async () => {
    const qc = new QueryClient();
    const h = restoreHarness(qc, [false, true]);
    h.tracker.edited();
    await h.save().catch(() => undefined); // the 600 ms autosave, which failed; nothing pending now
    expect(qc.isMutating()).toBe(0);
    await runRestore(h.steps);
    expect(h.log).toEqual(["save failed", "lock", "save ok", "unmount", "restore", "seed", "remount"]);
  });

  test("v0_35 the remounted editor reads the restored body even when the refetch fails", async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    let fetches = 0;
    qc.setQueryData(["objects", "note"], [note("pre-restore text")]);
    const observer = new QueryObserver<TesseractObject[]>(qc, {
      queryKey: ["objects", "note"],
      queryFn: () => {
        fetches += 1;
        return Promise.reject(new Error("offline"));
      },
      staleTime: Infinity,
    });
    const unsubscribe = observer.subscribe(() => undefined);
    const h = restoreHarness(qc, []);
    await runRestore(h.steps);
    await qc.invalidateQueries({ queryKey: ["objects"] }); // resolves even though it failed
    expect(fetches).toBeGreaterThan(0);
    const list = qc.getQueryData<TesseractObject[]>(["objects", "note"]);
    expect(list?.[0]?.content).toBe("restored text");
    unsubscribe();
  });

  test("v0_35 a content write refreshes that Note's History list and seeds the caches", () => {
    const qc = new QueryClient();
    qc.setQueryData(noteVersionsKey("n"), []);
    qc.setQueryData(["object", "n"], note("old"));
    afterNoteWrite(qc, note("new"));
    expect(qc.getQueryState(noteVersionsKey("n"))?.isInvalidated).toBe(true);
    expect(qc.getQueryData<TesseractObject>(["object", "n"])?.content).toBe("new");
  });

  test("v0_35 waiting for saves waits for a mutation fired during the unmount", async () => {
    const qc = new QueryClient();
    let finish: () => void = () => {};
    const landed = new Promise<void>((r) => (finish = r));
    const order: string[] = [];
    // What NoteEditor's unmount cleanup does: fire the save, which is still running.
    void qc
      .getMutationCache()
      .build(qc, { mutationFn: () => landed.then(() => order.push("save done")) })
      .execute(undefined);
    const waited = waitForMutationsIdle(qc, 2000).then(() => order.push("idle"));
    setTimeout(finish, 30);
    await waited;
    expect(order).toEqual(["save done", "idle"]);
  });

  test("v0_35 waiting for saves fails when the save it waited for failed", async () => {
    const qc = new QueryClient();
    let fail: (e: Error) => void = () => {};
    void qc
      .getMutationCache()
      .build(qc, { mutationFn: () => new Promise((_, reject) => (fail = reject)) })
      .execute(undefined)
      .catch(() => undefined);
    const waited = waitForMutationsIdle(qc, 2000).then(
      () => "resolved",
      (e: unknown) => String(e),
    );
    setTimeout(() => fail(new Error("disk full")), 20);
    expect(await waited).toContain("disk full");
  });

  test("v0_35 waiting for saves fails for a save that failed before its first look", async () => {
    const qc = new QueryClient();
    // Fired by the unmount cleanup just before the wait starts, failing at once.
    void qc
      .getMutationCache()
      .build(qc, { mutationFn: () => Promise.reject(new Error("refused")) })
      .execute(undefined)
      .catch(() => undefined);
    const outcome = await waitForMutationsIdle(qc, 2000).then(
      () => "resolved",
      (e: unknown) => String(e),
    );
    expect(outcome).toContain("refused");
  });

  test("v0_35 waiting for saves gives up instead of hanging", async () => {
    const qc = new QueryClient();
    void qc
      .getMutationCache()
      .build(qc, { mutationFn: () => new Promise(() => {}) })
      .execute(undefined);
    const failure = await waitForMutationsIdle(qc, 20).then(
      () => null,
      (e: unknown) => e,
    );
    expect(String(failure)).toContain("did not finish");
  });
});

describe("markdown wikilinks after a restore", () => {
  test("v0_35 a restored markdown body's links are read with the editor's parser", () => {
    const md = (content: string) => markdownWikilinkTargets({ content, contentFormat: "markdown" });
    expect(md("See [[tsr:obj-a|A]] here.")).toEqual(["obj-a"]);
    expect(md("Inline `[[tsr:obj-a|A]]` code.")).toEqual([]);
    expect(md("```\n[[tsr:obj-a|A]]\n```\n")).toEqual([]);
    expect(md("Bad [[tsr:obj-a|bad]label]] label.")).toEqual([]);
    expect(md("Both `[[tsr:obj-a|A]]` and [[tsr:obj-b|B]].")).toEqual(["obj-b"]);
    expect(markdownWikilinkTargets({ content: "{}", contentFormat: "tiptap" })).toBeNull();
  });
});

// v0.36 review (P1-2): a refetch that started before a save must not land after its seed.
// The note editor no longer orders rows by `modifiedAt` (clocks differ between writers), so
// this is what keeps a pre-save answer from overwriting the saved body in the caches.
describe("seedObject (v0.36)", () => {
  test("v0_36 a list refetch already in flight can't overwrite the seeded row", async () => {
    const qc = new QueryClient();
    const old = note("before the save");
    qc.setQueryData(["objects", "note"], [old]);
    let answer!: (rows: TesseractObject[]) => void;
    const inFlight = qc.fetchQuery({
      queryKey: ["objects", "note"],
      queryFn: () => new Promise<TesseractObject[]>((r) => (answer = r)),
      staleTime: 0,
    });
    seedObject(qc, note("the saved body"));
    answer([old]); // the refetch answers with the row from before the save
    await inFlight.catch(() => undefined);
    await new Promise((r) => setTimeout(r, 0));
    const rows = qc.getQueryData<TesseractObject[]>(["objects", "note"]);
    expect(rows?.[0].content).toBe("the saved body");
  });
});

describe("versionLabel (v0.36)", () => {
  test("v0_36 a draft reads as Unsaved typing, whatever its source (ADR-0055 Amendment 5)", () => {
    expect(versionLabel({ source: "desktop", isDraft: true })).toBe("Unsaved typing");
    expect(versionLabel({ source: "desktop", isDraft: false })).toBe("Desktop");
    expect(versionLabel({ source: "phone" })).toBe("Phone");
    expect(versionLabel({ source: "restore" })).toBe("Before restore");
  });
});

// Fix round 20 (review r19, P2): only the newest write sent for a note may seed the caches.
describe("v0_36 write numbering for cache seeding (fix round 20)", () => {
  test("v0_36 an older write's answer is not the newest once a newer write was sent", async () => {
    const { issueNoteWrite, isNewestNoteWrite } = await import("./noteHistory");
    const a = issueNoteWrite("seed-n");
    expect(isNewestNoteWrite("seed-n", a)).toBe(true);
    const b = issueNoteWrite("seed-n");
    expect(isNewestNoteWrite("seed-n", a)).toBe(false); // A answers late: it must not seed over B
    expect(isNewestNoteWrite("seed-n", b)).toBe(true);
    expect(isNewestNoteWrite("other-n", 1)).toBe(false);
  });
});

describe("v0_36 cache seeding edges (fix round 22, review r21)", () => {
  // P3-2: a newer write that failed stored nothing; an older success is still the newest body.
  test("v0_36 a newer failed write doesn't stop an older successful answer from seeding", async () => {
    const { issueNoteWrite, isNewestNoteWrite, failNoteWrite } = await import("./noteHistory");
    const card = issueNoteWrite("fail-n"); // the card's save, answer delayed
    const other = issueNoteWrite("fail-n"); // another editor's newer save…
    expect(isNewestNoteWrite("fail-n", card)).toBe(false); // …still running: it may land
    failNoteWrite("fail-n", other); // …fails
    expect(isNewestNoteWrite("fail-n", card)).toBe(true); // the card's success seeds
    const later = issueNoteWrite("fail-n");
    expect(isNewestNoteWrite("fail-n", card)).toBe(false); // a newer write that may land still wins
    expect(isNewestNoteWrite("fail-n", later)).toBe(true);
  });

  // P3-1: a title/pin answer carries only some fields: it never creates a partial cache entry.
  test("v0_36 a partial answer merges into existing entries only", async () => {
    const { seedObjectFields } = await import("./noteHistory");
    const qc = new QueryClient();
    seedObjectFields(qc, "p-1", { title: "Renamed" });
    expect(qc.getQueryData(["object", "p-1"])).toBeUndefined();
    qc.setQueryData(["object", "p-2"], { id: "p-2", type: "note", content: "BODY", title: "Old" });
    seedObjectFields(qc, "p-2", { title: "Renamed" });
    expect(qc.getQueryData<TesseractObject>(["object", "p-2"])).toMatchObject({ content: "BODY", title: "Renamed" });
  });
});
