import { describe, expect, test } from "bun:test";
import { fmtSnapshot, parseSnapshotName } from "./backup";

// v0.30.11. The first string is what `backup.rs`'s `stamp_from_ms` returns for the
// same moment (`v0_30_11_snapshot_names_are_what_settings_parses`). Change both
// together.
describe("v0_30_11 snapshot names", () => {
  test("v0_30_11 reads the name Rust writes now", () => {
    expect(parseSnapshotName("2026-09-28T09-30-45")?.getTime()).toBe(Date.UTC(2026, 8, 28, 9, 30, 45));
  });

  test("v0_30_11 reads the name Rust wrote before, so old snapshots show as dates too", () => {
    expect(parseSnapshotName("2026-09-28-0930")?.getTime()).toBe(Date.UTC(2026, 8, 28, 9, 30));
  });

  test("v0_30_11 a folder named by hand is shown as it is", () => {
    expect(parseSnapshotName("before-the-move")).toBeNull();
    expect(parseSnapshotName("2026-09-28")).toBeNull();
    expect(fmtSnapshot("before-the-move")).toBe("before-the-move");
  });

  test("v0_30_11 a parsed name is not shown raw", () => {
    expect(fmtSnapshot("2026-09-28T09-30-45")).not.toBe("2026-09-28T09-30-45");
    expect(fmtSnapshot("2026-09-28-0930")).not.toBe("2026-09-28-0930");
  });
});
