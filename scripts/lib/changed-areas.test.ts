import { describe, expect, test } from "bun:test";
import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import { changedAreas } from "./changed-areas";

const ROOT = join(import.meta.dir, "..", "..");
const RUST = "apps/desktop/src-tauri/src";

describe("which suites a change can affect", () => {
  test.each([
    ["a phone file", ["apps/mobile/src/api/sync.ts"], { rust: false, screens: false, phone: true }],
    ["a Rust file", [`${RUST}/trash.rs`], { rust: true, screens: false, phone: false }],
    ["a desktop screen", ["apps/desktop/src/screens/Trash.tsx"], { rust: false, screens: true, phone: false }],
    ["docs and scripts", ["docs/ops/run.md", "scripts/release.ts", "ROADMAP.md"], { rust: false, screens: false, phone: false }],
    ["shared code", ["packages/shared/src/tokens.ts"], { rust: true, screens: true, phone: true }],
    ["the workflow itself", [".github/workflows/ci.yml"], { rust: true, screens: true, phone: true }],
    ["a file no rule names", ["apps/desktop/vite.config.ts"], { rust: true, screens: true, phone: true }],
    ["one known and one unknown file", ["docs/a.png", "bun.lock"], { rust: true, screens: true, phone: true }],
  ])("%s", (_name, files, expected) => {
    expect(changedAreas(files)).toEqual(expected);
  });

  // A new `include_str!` of a file outside the crate would otherwise stop running the Rust tests
  // when that file changes.
  test("every outside file the Rust code compiles in counts as a Rust change", () => {
    const included: string[] = [];
    for (const name of readdirSync(join(ROOT, RUST), { recursive: true }) as string[]) {
      if (!name.endsWith(".rs")) continue;
      const file = join(ROOT, RUST, name);
      for (const [, path] of readFileSync(file, "utf8").matchAll(/include_(?:str|bytes)!\(\s*"([^"]+)"/g)) {
        included.push(relative(ROOT, join(file, "..", path)).replaceAll("\\", "/"));
      }
    }
    expect(included.length).toBeGreaterThan(20);
    expect(included.filter((path) => !changedAreas([path]).rust)).toEqual([]);
  });
});
