// v0.36: an open note follows the phone. The decisions, as plain code with tests;
// `components/NoteEditor.tsx` wires them to the editor.
//
// The editor reads a note's text once, when it mounts. Since v0.36 every phone write
// refreshes the Notes list (`objects-changed`, `lib/objectsChanged.ts`), so the editor's
// `note` prop carries the new stored text — and also every echo of the editor's own saves
// (`afterNoteWrite` seeds the caches with the saved row). This file tells them apart:
//
// - **ignore** — the editor's own text coming back: a save still in flight, a row this
//   editor already took as its basis (the same body *and* the same `modifiedAt`), or a
//   body equal to what the editor shows now (nothing to show). Also anything while a
//   version restore runs (v0.35: the restore takes the editor away and remounts it).
// - **reload** — someone else's text and nothing unsaved here: load it in place;
// - **conflict** — someone else's text while there is unsaved typing here: keep the
//   typing and offer the strip ("Changed on your phone").
//
// v0.36 review (P1-1): a body alone is never proof of an echo once its save has settled,
// so a phone restore or undo back to a body this editor saw before still counts.
// v0.36 review (P1-2): timestamps are never compared across writers. The phone's push
// keeps the phone's clock and a PATCH or desktop save stamps the desktop's, so with clock
// skew a newer edit can carry a smaller `modifiedAt`. A refetch that started before a save
// can't land after its seeded echo (`seedObject` cancels it), so no ordering is needed.

/** `clear`: the strip was up and the stored body is back to this editor's base (the phone
 *  undid its change): take the strip down; nothing to load. */
export type IncomingDecision = "ignore" | "reload" | "conflict" | "clear";

export interface StoredNote {
  content: string | null;
  modifiedAt: number;
}

/** How many basis rows are remembered. A stale answer arrives within seconds. */
const BASIS_MEMORY = 32;

const pairKey = (row: StoredNote) => `${row.modifiedAt}\u0000${row.content ?? ""}`;

/**
 * What one mounted editor knows about its note's stored text. One per editor instance
 * (a remount, as after a restore, starts fresh from the row it mounted with).
 */
export class PhoneEditWatch {
  /** Bodies sent to be saved and not settled yet, with how many saves carry each. */
  private inflight = new Map<string, number>();
  /** Rows (body + `modifiedAt`) this editor took as its basis: mounted, saved, reloaded. */
  private basis: string[] = [];
  /** The stored body the editor's text is based on: what a save names as its `base`. */
  private baseBody: string;
  /** The phone's body the strip is showing, if any. */
  private conflictBody: string | null = null;

  constructor(mounted: StoredNote) {
    this.baseBody = mounted.content ?? "";
    this.accept(mounted);
  }

  private accept(row: StoredNote) {
    const key = pairKey(row);
    const i = this.basis.indexOf(key);
    if (i >= 0) this.basis.splice(i, 1);
    this.basis.push(key);
    if (this.basis.length > BASIS_MEMORY) this.basis.shift();
  }

  /** The stored body the editor's text derives from. */
  get base(): string {
    return this.baseBody;
  }

  /** The editor is about to save `body`. Its echo is ignored until the save settles. */
  wrote(body: string): void {
    this.inflight.set(body, (this.inflight.get(body) ?? 0) + 1);
  }

  /** A save of `body` finished: with the stored row it returned, or `null` if it failed. */
  settled(body: string, row: StoredNote | null): void {
    const n = (this.inflight.get(body) ?? 1) - 1;
    if (n > 0) this.inflight.set(body, n);
    else this.inflight.delete(body);
    if (row) {
      this.accept(row);
      this.baseBody = row.content ?? "";
    }
  }

  /** The editor now shows exactly this stored row (the first markdown load, a reload,
   *  "Load phone's version"). */
  loaded(row: StoredNote): void {
    this.accept(row);
    this.baseBody = row.content ?? "";
  }

  /** The body the strip is offering, or null. */
  get pendingPhoneBody(): string | null {
    return this.conflictBody;
  }

  /**
   * The note prop changed (or re-rendered). `dirty`: something typed here is not known
   * to be saved (`SaveTracker.dirty`). `restoreBusy`: a version restore is running.
   * `current`: the editor's text, serialized the way it saves.
   */
  receive(row: StoredNote, state: { dirty: boolean; restoreBusy: boolean; current: string }): IncomingDecision {
    if (state.restoreBusy) return "ignore";
    const body = row.content ?? "";
    if (this.inflight.has(body)) return "ignore";
    if (this.basis.includes(pairKey(row))) return "ignore";
    // v0.36 re-check (N2): the body this editor's text is based on, under a new
    // `modifiedAt` — a title or pin change (every PATCH stamps `modified_at`), a rename
    // from the phone. No news about the text. This can't hide a restore back to an older
    // body: after a save the base is the saved body.
    if (body === this.baseBody) {
      this.accept(row);
      if (this.conflictBody !== null) {
        this.conflictBody = null;
        return "clear";
      }
      return "ignore";
    }
    if (body === state.current) {
      // Nothing to show; it is now what the editor's text is based on.
      this.loaded(row);
      return "ignore";
    }
    if (body === this.conflictBody) return "ignore"; // the strip already shows it
    if (state.dirty) {
      this.conflictBody = body;
      return "conflict";
    }
    this.loaded(row);
    this.conflictBody = null;
    return "reload";
  }

  /**
   * A based save was refused (`note-changed-elsewhere`): the phone changed the body after
   * this editor's base. `stored` is the row as it is now; the strip offers it.
   */
  refused(stored: StoredNote): void {
    this.conflictBody = stored.content ?? "";
  }

  /** "Keep mine": the phone's body becomes the base, so the next save is allowed to
   *  replace it (it stays in History). */
  keptMine(stored: StoredNote | null): void {
    if (stored) this.loaded(stored);
    else if (this.conflictBody !== null) this.baseBody = this.conflictBody;
    this.conflictBody = null;
  }

  /** "Load phone's version": the editor now shows the phone's body. */
  loadedPhone(stored: StoredNote | null): void {
    if (stored) this.loaded(stored);
    else if (this.conflictBody !== null) this.baseBody = this.conflictBody;
    this.conflictBody = null;
  }
}

/**
 * What a desktop save names as its base: lowercase hex SHA-256 of the body's UTF-8 bytes,
 * the same as `commands::objects::content_hash` in Rust (pinned by the same vectors on
 * both sides).
 */
export function contentHash(body: string): string {
  // v0.36 re-check 2 (R1): synchronous on purpose. `crypto.subtle.digest` resolves in a later
  // task, so a save flushed from `beforeunload` sent its IPC after the page had gone; the
  // plain implementation keeps the whole save chain in microtasks, as it was before v0.36.
  // (It also needs no secure context, re-check N8.) A large note takes a few milliseconds.
  return sha256Hex(new TextEncoder().encode(body));
}

const toHex = (bytes: Uint8Array) => Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");

const K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98,
  0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786,
  0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8,
  0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
  0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819,
  0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a,
  0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7,
  0xc67178f2,
]);

/** Plain SHA-256 (FIPS 180-4), for when `crypto.subtle` is missing. */
export function sha256Hex(data: Uint8Array): string {
  const len = data.length;
  const padded = new Uint8Array(((len + 9 + 63) >> 6) << 6);
  padded.set(data);
  padded[len] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(padded.length - 8, Math.floor(len / 0x20000000));
  view.setUint32(padded.length - 4, (len << 3) >>> 0);
  const h = new Uint32Array([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]);
  const w = new Uint32Array(64);
  const rotr = (x: number, n: number) => (x >>> n) | (x << (32 - n));
  for (let off = 0; off < padded.length; off += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(off + i * 4);
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }
    let [a, b, c, d, e, f, g, hh] = h;
    for (let i = 0; i < 64; i++) {
      const t1 = (hh + (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) + ((e & f) ^ (~e & g)) + K[i] + w[i]) >>> 0;
      const t2 = ((rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) >>> 0;
      hh = g;
      g = f;
      f = e;
      e = (d + t1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (t1 + t2) >>> 0;
    }
    h[0] += a;
    h[1] += b;
    h[2] += c;
    h[3] += d;
    h[4] += e;
    h[5] += f;
    h[6] += g;
    h[7] += hh;
  }
  const out = new Uint8Array(32);
  const ov = new DataView(out.buffer);
  for (let i = 0; i < 8; i++) ov.setUint32(i * 4, h[i]);
  return toHex(out);
}

export interface ConflictSteps {
  /** "Load phone's version" only: the in-app confirm (`confirmAction`). */
  confirmLoad: () => Promise<boolean>;
  /** `checkpoint_note_version`: the stored (phone's) text becomes a version, labelled
   *  Phone through `content_source`. Rejects when it fails; then nothing else runs. */
  checkpoint: () => Promise<unknown>;
  /** Replace the editor's text with the phone's. */
  loadPhone: () => void | Promise<void>;
  /** Dismiss the strip; the editor's next save wins. */
  keepMine: () => void | Promise<void>;
}

/**
 * The strip's two buttons, in the order the plan fixes: (confirm, for Load) → checkpoint
 * the phone's text → act. The checkpoint comes before either choice acts, so "Keep mine"
 * can never lose the phone's words: they stay in History. A failed checkpoint stops here
 * with the strip still up.
 */
export async function resolvePhoneConflict(
  choice: "load" | "keep",
  steps: ConflictSteps,
): Promise<"done" | "cancelled"> {
  if (choice === "load" && !(await steps.confirmLoad())) return "cancelled";
  await steps.checkpoint();
  if (choice === "load") await steps.loadPhone();
  else await steps.keepMine();
  return "done";
}
