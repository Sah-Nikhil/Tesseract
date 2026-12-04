import { describe, expect, test } from "bun:test";

import { PhoneEditWatch, contentHash, resolvePhoneConflict, sha256Hex, type ConflictSteps } from "./phoneEdits";

const clean = (current: string) => ({ dirty: false, restoreBusy: false, current });
const dirty = (current: string) => ({ dirty: true, restoreBusy: false, current });

describe("v0_36 an open note follows the phone", () => {
  test("v0_36 the editor's own save echoing back is ignored", () => {
    const w = new PhoneEditWatch({ content: "A", modifiedAt: 10 });
    w.wrote("AB"); // a save sent; the user keeps typing
    // The cache is seeded with the saved row before the save's promise resolves.
    expect(w.receive({ content: "AB", modifiedAt: 20 }, dirty("ABC"))).toBe("ignore");
    w.settled("AB", { content: "AB", modifiedAt: 20 });
    expect(w.base).toBe("AB");
    // The refetch after the save brings the same row again.
    expect(w.receive({ content: "AB", modifiedAt: 20 }, dirty("ABC"))).toBe("ignore");
    // An answer from before that save (the mounted row) is no news either.
    expect(w.receive({ content: "A", modifiedAt: 10 }, dirty("ABC"))).toBe("ignore");
  });

  test("v0_36 a phone edit with nothing unsaved reloads, once", () => {
    const w = new PhoneEditWatch({ content: "A", modifiedAt: 10 });
    expect(w.receive({ content: "A phone", modifiedAt: 30 }, clean("A"))).toBe("reload");
    expect(w.base).toBe("A phone");
    expect(w.receive({ content: "A phone", modifiedAt: 30 }, clean("A phone"))).toBe("ignore");
  });

  test("v0_36 a phone edit over unsaved typing shows the strip, once, and a newer one updates it", () => {
    const w = new PhoneEditWatch({ content: "A", modifiedAt: 10 });
    expect(w.receive({ content: "P1", modifiedAt: 30 }, dirty("A typed"))).toBe("conflict");
    expect(w.pendingPhoneBody).toBe("P1");
    expect(w.receive({ content: "P1", modifiedAt: 30 }, dirty("A typed"))).toBe("ignore");
    expect(w.receive({ content: "P2", modifiedAt: 40 }, dirty("A typed"))).toBe("conflict");
    expect(w.pendingPhoneBody).toBe("P2");
    w.keptMine({ content: "P2", modifiedAt: 40 });
    expect(w.pendingPhoneBody).toBeNull();
    expect(w.base).toBe("P2"); // the next save may replace it
    // After "Keep mine", the phone's row coming round again (a refetch) is no news.
    expect(w.receive({ content: "P2", modifiedAt: 40 }, clean("A typed"))).toBe("ignore");
  });

  // v0.36 re-check (N2): with real typing on screen, not `current === body` (the old test
  // passed only because its "typing" equalled the stored body).
  test("v0_36 a phone edit that only touched the title, tags or pin is not a text change", () => {
    const w = new PhoneEditWatch({ content: "A", modifiedAt: 10 });
    expect(w.receive({ content: "A", modifiedAt: 50 }, dirty("A typed"))).toBe("ignore");
    expect(w.receive({ content: "A", modifiedAt: 60 }, clean("A"))).toBe("ignore");
  });

  test("v0_36 pinning the note while typing raises no strip", () => {
    const w = new PhoneEditWatch({ content: "A", modifiedAt: 10 });
    w.wrote("A saved");
    w.settled("A saved", { content: "A saved", modifiedAt: 20 });
    // The Notes list's pin: a PATCH that stamps a new `modifiedAt`, seeded into the caches.
    expect(w.receive({ content: "A saved", modifiedAt: 25 }, dirty("A saved and more"))).toBe("ignore");
    expect(w.pendingPhoneBody).toBeNull();
  });

  test("v0_36 the strip comes down when the phone's body goes back to the base", () => {
    const w = new PhoneEditWatch({ content: "A", modifiedAt: 10 });
    expect(w.receive({ content: "P", modifiedAt: 30 }, dirty("A typed"))).toBe("conflict");
    expect(w.receive({ content: "A", modifiedAt: 40 }, dirty("A typed"))).toBe("clear");
    expect(w.pendingPhoneBody).toBeNull();
    expect(w.receive({ content: "A", modifiedAt: 40 }, dirty("A typed"))).toBe("ignore");
  });

  test("v0_36 nothing reloads or conflicts while a version restore runs", () => {
    const w = new PhoneEditWatch({ content: "A", modifiedAt: 10 });
    expect(w.receive({ content: "P", modifiedAt: 30 }, { dirty: false, restoreBusy: true, current: "A" })).toBe("ignore");
    expect(w.receive({ content: "P", modifiedAt: 30 }, { dirty: true, restoreBusy: true, current: "A" })).toBe("ignore");
    // Not swallowed: once the restore is over, the same row still counts.
    expect(w.receive({ content: "P", modifiedAt: 30 }, clean("A"))).toBe("reload");
  });

  test("v0_36 an empty note reads as the empty string", () => {
    const w = new PhoneEditWatch({ content: null, modifiedAt: 10 });
    expect(w.receive({ content: "", modifiedAt: 10 }, clean(""))).toBe("ignore");
    expect(w.receive({ content: "typed on phone", modifiedAt: 12 }, clean(""))).toBe("reload");
  });

  // v0.36 review (P1-1, P3-5): a body seen before is not an echo once its save settled.
  test("v0_36 a phone restore back to the mounted text still reloads, or raises the strip", () => {
    const w = new PhoneEditWatch({ content: "X", modifiedAt: 10 });
    w.wrote("X more");
    w.settled("X more", { content: "X more", modifiedAt: 20 });
    // The phone restores the version holding X: same body as mounted, a new row.
    expect(w.receive({ content: "X", modifiedAt: 30 }, clean("X more"))).toBe("reload");

    const d = new PhoneEditWatch({ content: "X", modifiedAt: 10 });
    d.wrote("X more");
    d.settled("X more", { content: "X more", modifiedAt: 20 });
    expect(d.receive({ content: "X", modifiedAt: 30 }, dirty("X more!"))).toBe("conflict");
  });

  test("v0_36 a phone that reverts to a body it pushed before still counts", () => {
    const w = new PhoneEditWatch({ content: "A", modifiedAt: 10 });
    expect(w.receive({ content: "P1", modifiedAt: 20 }, clean("A"))).toBe("reload");
    expect(w.receive({ content: "P2", modifiedAt: 30 }, clean("P1"))).toBe("reload");
    expect(w.receive({ content: "P1", modifiedAt: 40 }, clean("P2"))).toBe("reload");
  });

  // v0.36 review (P1-2, P3-5): a smaller `modifiedAt` is not a stale answer.
  test("v0_36 a phone edit with an older clock than one seen before still counts", () => {
    const w = new PhoneEditWatch({ content: "A", modifiedAt: 10 });
    // The phone's clock is two minutes fast: its push is stored with its own clock.
    expect(w.receive({ content: "P fast", modifiedAt: 120_010 }, clean("A"))).toBe("reload");
    // Then the phone restores a version, which Rust stamps with the desktop's clock.
    expect(w.receive({ content: "restored", modifiedAt: 30 }, clean("P fast"))).toBe("reload");
    expect(w.receive({ content: "phone patch", modifiedAt: 20 }, dirty("restored!"))).toBe("conflict");
  });

  test("v0_36 a desktop save that lands with an older clock than the phone's still moves the base", () => {
    const w = new PhoneEditWatch({ content: "A", modifiedAt: 10 });
    expect(w.receive({ content: "P fast", modifiedAt: 120_010 }, clean("A"))).toBe("reload");
    w.wrote("P fast desk");
    w.settled("P fast desk", { content: "P fast desk", modifiedAt: 40 });
    expect(w.base).toBe("P fast desk");
  });

  test("v0_36 a refused save raises the strip with the stored body; a failed save leaves the base", () => {
    const w = new PhoneEditWatch({ content: "A", modifiedAt: 10 });
    w.wrote("A typed");
    w.settled("A typed", null);
    expect(w.base).toBe("A");
    w.refused({ content: "P", modifiedAt: 30 });
    expect(w.pendingPhoneBody).toBe("P");
    expect(w.receive({ content: "P", modifiedAt: 30 }, dirty("A typed"))).toBe("ignore");
    w.loadedPhone({ content: "P", modifiedAt: 30 });
    expect(w.base).toBe("P");
    expect(w.pendingPhoneBody).toBeNull();
  });
});

describe("v0_36 the base a desktop save names", () => {
  // Re-check 2 (R1): synchronous — a `beforeunload` flush must not wait a task for it.
  test("v0_36 contentHash is SHA-256 hex of the UTF-8 bytes, as in Rust, and synchronous", () => {
    // The same vectors as `v0_36_the_content_hash_is_sha256_hex_of_the_utf8_bytes`.
    const empty: unknown = contentHash("");
    expect(typeof empty).toBe("string");
    expect(empty).toBe("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
    expect(contentHash("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  });

  // v0.36 re-check (N8): the fallback for a context without `crypto.subtle` gives the same
  // answer, across block boundaries and for non-ASCII text.
  test("v0_36 the plain SHA-256 fallback matches crypto.subtle", async () => {
    const enc = (s: string) => new TextEncoder().encode(s);
    expect(sha256Hex(enc(""))).toBe("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
    expect(sha256Hex(enc("abc"))).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    for (const s of ["a".repeat(55), "a".repeat(56), "a".repeat(64), "naïve — 東京 ✓ ".repeat(40)]) {
      const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", enc(s)));
      const hex = Array.from(digest, (b) => b.toString(16).padStart(2, "0")).join("");
      expect(sha256Hex(enc(s))).toBe(hex);
    }
  });
});

describe("v0_36 the strip's buttons", () => {
  function steps(log: string[], answers: { confirm?: boolean; checkpointFails?: boolean } = {}): ConflictSteps {
    return {
      confirmLoad: () => {
        log.push("confirm");
        return Promise.resolve(answers.confirm ?? true);
      },
      checkpoint: () => {
        log.push("checkpoint");
        return answers.checkpointFails ? Promise.reject(new Error("db")) : Promise.resolve();
      },
      loadPhone: () => void log.push("load"),
      keepMine: () => void log.push("keep"),
    };
  }

  test("v0_36 Keep mine checkpoints the phone's text before it dismisses", async () => {
    const log: string[] = [];
    expect(await resolvePhoneConflict("keep", steps(log))).toBe("done");
    expect(log).toEqual(["checkpoint", "keep"]);
  });

  test("v0_36 Load phone's version asks, then checkpoints, then loads", async () => {
    const log: string[] = [];
    expect(await resolvePhoneConflict("load", steps(log))).toBe("done");
    expect(log).toEqual(["confirm", "checkpoint", "load"]);
  });

  test("v0_36 a cancelled confirm changes nothing", async () => {
    const log: string[] = [];
    expect(await resolvePhoneConflict("load", steps(log, { confirm: false }))).toBe("cancelled");
    expect(log).toEqual(["confirm"]);
  });

  test("v0_36 a failed checkpoint stops both buttons", async () => {
    for (const choice of ["keep", "load"] as const) {
      const log: string[] = [];
      let failed: unknown = null;
      try {
        await resolvePhoneConflict(choice, steps(log, { checkpointFails: true }));
      } catch (e) {
        failed = e;
      }
      expect(String(failed)).toContain("db");
      expect(log.includes("keep") || log.includes("load")).toBe(false);
    }
  });
});
