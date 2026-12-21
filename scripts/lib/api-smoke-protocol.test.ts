import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { SYNC_PROTOCOL, SYNC_PROTOCOL_HEADER } from "../../packages/shared/src/sync-protocol";

// v0.37.1 (device run F1, 2026-12-16): `scripts/api-smoke.ps1` sent no sync-protocol header, so
// the desktop's gate (ADR-0059) answered 426 at the first data route and the rest of the script
// never ran. It now reads the number and the header name from `sync-protocol.ts` with two
// patterns. This runs those exact patterns over that file, so renaming or reshaping a constant
// fails here instead of on the next smoke run.

const ROOT = join(import.meta.dir, "../..");
const script = readFileSync(join(ROOT, "scripts/api-smoke.ps1"), "utf8");
const source = readFileSync(join(ROOT, "packages/shared/src/sync-protocol.ts"), "utf8");

/** The pattern passed to `[regex]::Match($syncProtocolSource, "…")` for `$name`. */
function psPattern(name: string): RegExp {
  const m = script.match(new RegExp(`\\$${name} = \\[regex\\]::Match\\(\\$syncProtocolSource, "([^"]+)"\\)`));
  expect(m).not.toBeNull();
  return new RegExp(m?.[1] ?? "(?!)");
}

describe("v0_37_1 the API smoke test speaks the current sync protocol", () => {
  test("v0_37_1 its patterns read the protocol and the header from the shared source", () => {
    expect(source.match(psPattern("protocolMatch"))?.[1]).toBe(String(SYNC_PROTOCOL));
    expect(source.match(psPattern("headerMatch"))?.[1]).toBe(SYNC_PROTOCOL_HEADER);
    expect(script.includes('Join-Path $PSScriptRoot "..\\packages\\shared\\src\\sync-protocol.ts"')).toBe(true);
  });

  test("v0_37_1 every authenticated request carries the header, and no second copy of the number exists", () => {
    expect(script.includes("$headerMatch.Groups[1].Value = $protocolMatch.Groups[1].Value")).toBe(true);
    expect(script.includes("x-tesseract-sync-protocol")).toBe(false);
  });
});
