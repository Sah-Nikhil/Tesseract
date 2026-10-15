import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// v0.31.38: a static check, like `release-mac-assets.test.ts`, because nothing here can
// run the WSL2 build. `bun run release:android` writes the APK AND SHA256SUMS-android.txt
// into the WSL checkout; local-android.ps1 copied only the APK back, so 0.16.1's
// releases folder had no checksum file until it was copied by hand.

const ROOT = join(import.meta.dir, "..", "..");
const SCRIPT = readFileSync(join(ROOT, "scripts", "local-android.ps1"), "utf8").replace(/\r\n/g, "\n");

// The bash script local-android.ps1 writes out and runs in WSL: its single-quoted
// here-string, from `@'` to the closing `'@`.
const start = SCRIPT.indexOf("$androidScript = @'\n");
const end = SCRIPT.indexOf("\n'@", start);
const WSL_BLOCK = SCRIPT.slice(start, end);
const AFTER_WSL = SCRIPT.slice(SCRIPT.indexOf("switch ($androidExit)"));

describe("v0_31_38 a local Android build brings its checksum back", () => {
  test("v0_31_38 the WSL block copies SHA256SUMS-android.txt to the Windows release folder", () => {
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    expect(WSL_BLOCK).toContain('cp "releases/v__VERSION__/SHA256SUMS-android.txt" "__RELEASE_DIR_WIN__"');
  });

  test("v0_31_38 the PowerShell side fails when the checksum did not land", () => {
    expect(AFTER_WSL).toMatch(/Test-Path \(Join-Path \$releaseDir "SHA256SUMS-android\.txt"\)/);
    expect(AFTER_WSL).toContain('Fail "SHA256SUMS-android.txt did not land in $releaseDir"');
  });
});
