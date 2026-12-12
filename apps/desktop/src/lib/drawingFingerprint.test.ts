import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { drawingFingerprint } from "./drawingFingerprint";

interface Case {
  name: string;
  a: unknown[];
  b: unknown[];
  storedFilesA?: string[];
  storedFilesB?: string[];
  same: boolean;
}

// The corpus Rust's tests run too (`src-tauri/fixtures/drawings/fingerprint-equivalence.json`).
const corpus = JSON.parse(
  readFileSync(join(import.meta.dir, "..", "..", "src-tauri", "fixtures", "drawings", "fingerprint-equivalence.json"), "utf8"),
) as { cases: Case[] };

describe("v0_39 the mock's fingerprint agrees with Rust's corpus", () => {
  test("v0_39 the corpus has cases", () => {
    expect(corpus.cases.length).toBeGreaterThan(5);
  });
  for (const c of corpus.cases) {
    test(`v0_39 fingerprint corpus: ${c.name}`, () => {
      const a = drawingFingerprint(JSON.stringify(c.a), new Set(c.storedFilesA ?? []));
      const b = drawingFingerprint(JSON.stringify(c.b), new Set(c.storedFilesB ?? []));
      expect(a).not.toBeNull();
      expect(b).not.toBeNull();
      expect(a === b).toBe(c.same);
    });
  }

  test("v0_39 nothing live has no fingerprint", () => {
    expect(drawingFingerprint("[]", new Set())).toBeNull();
    expect(drawingFingerprint(JSON.stringify([{ id: "x", type: "rectangle", isDeleted: true }]), new Set())).toBeNull();
    expect(drawingFingerprint("not json", new Set())).toBeNull();
  });
});
