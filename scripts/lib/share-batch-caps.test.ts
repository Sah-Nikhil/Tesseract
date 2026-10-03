import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import {
  ATTACH_MAX_BYTES,
  ATTACH_MAX_FILES,
  ATTACH_MAX_TOTAL_BYTES,
} from "../../apps/mobile/src/lib/attach-files";

// v0.31.16 — a share, or an Attach pick, of many files is bounded by count and by bytes.
//
// `ACTION_SEND_MULTIPLE` carries whatever the sending app put in it, and the sheet copies
// every accepted file into the spool before the user saves anything. The per-file
// `MAX_BYTES` never saw the batch, so 60 photos from a gallery multi-select all spooled —
// and `FilePick`'s picker allows multiple selection too.
//
// There is no Kotlin test runner in this repo and no Android emulator in CI, so this reads
// the source. It proves the caps exist and are wired into the places that enforce them,
// not that they hold on a phone, which is `mobile_test.md`'s job. A scan test is still
// worth more than the same rule written only in a CLAUDE.md.
//
// Assertions go through `has(...)` rather than `toContain`: a failing `toContain` prints
// the whole received string, and these files are tens of kilobytes.

const KOTLIN = join(
  import.meta.dir,
  "../../apps/mobile/modules/share-intent/android/src/main/java/expo/modules/shareintent",
);

const read = (name: string) => readFileSync(join(KOTLIN, name), "utf8");
const item = read("ShareItem.kt");
const activity = read("ShareActivity.kt");
const spoolCopy = read("SpoolCopy.kt");
const filePick = read("FilePick.kt");

const has = (source: string, snippet: string) => source.includes(snippet);

/** The number after `const val <name> = `, with any `_` separators and `L` suffix gone. */
function kotlinConst(name: string): number {
  const m = item.match(new RegExp(`const val ${name} = ([0-9_]+)L?`));
  if (!m?.[1]) throw new Error(`${name} is not declared in ShareItem.kt`);
  return Number(m[1].replace(/_/g, ""));
}

describe("v0_31_16 a batch of files is capped", () => {
  test("v0_31_16 both caps are declared beside the per-file one", () => {
    expect(item).toMatch(/const val MAX_ITEMS = [0-9]+/);
    expect(item).toMatch(/const val MAX_TOTAL_BYTES = [0-9_]+L/);
  });

  test("v0_31_16 parse runs every multi-file share through capBatch", () => {
    // The list of file items must not reach the sheet uncapped.
    expect(has(item, "return capBatch(uris.distinct().map")).toBe(true);
    expect(has(item, "if (taken >= MAX_ITEMS || bytes + size > MAX_TOTAL_BYTES)")).toBe(true);
  });

  test("v0_31_16 a copy stops when the batch's remaining bytes run out", () => {
    // `capBatch` can only count the sizes the sending app declared, and a provider may
    // declare none — without this the batch is bounded only by MAX_ITEMS × MAX_BYTES.
    expect(has(spoolCopy, "BATCH_FULL")).toBe(true);
    expect(has(spoolCopy, "if (item.copied > budgetLeft()) return Outcome.BATCH_FULL")).toBe(true);
    expect(has(activity, "ShareItem.MAX_TOTAL_BYTES - spooledBytes()")).toBe(true);
  });

  test("v0_31_16 the Attach button is capped the same way", () => {
    // An uncapped FilePick would simply be the way round every cap on the share sheet.
    expect(has(filePick, "committed >= ShareItem.MAX_ITEMS")).toBe(true);
    expect(has(filePick, "ShareItem.MAX_TOTAL_BYTES - spooled")).toBe(true);
    expect(has(filePick, '"batch_full"')).toBe(true);
  });

  test("v0_31_16 a capped item says so instead of disappearing", () => {
    expect(has(item, "SKIPPED")).toBe(true);
    // The row's detail text is an exhaustive `when` over State, so a new state with no
    // branch fails the Kotlin build — this pins that the branch explains the batch cap.
    expect(has(activity, "ShareItem.State.SKIPPED ->")).toBe(true);
    expect(has(activity, "ShareItem.MAX_ITEMS")).toBe(true);
  });

  test("v0_31_16 the TypeScript copy of the caps matches Kotlin's", () => {
    // Two copies of a number drift. `attach-files.ts` only shows them in a toast, but a
    // toast naming the wrong limit is how a user learns the wrong rule.
    expect(ATTACH_MAX_FILES).toBe(kotlinConst("MAX_ITEMS"));
    expect(ATTACH_MAX_TOTAL_BYTES).toBe(kotlinConst("MAX_TOTAL_BYTES"));
    expect(ATTACH_MAX_BYTES).toBe(kotlinConst("MAX_BYTES"));
  });
});
