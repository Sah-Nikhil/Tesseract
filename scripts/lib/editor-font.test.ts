import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { SWITZER_REGULAR_BASE64, SWITZER_SEMIBOLD_BASE64 } from "../../apps/mobile/src/lib/editor-font";

const fonts = join(import.meta.dir, "..", "..", "apps", "mobile", "assets", "fonts");
const onDisk = (name: string) => readFileSync(join(fonts, name)).toString("base64");

describe("v0_35 the note editor's embedded fonts", () => {
  it("v0_35 match the app's font files", () => {
    expect(SWITZER_REGULAR_BASE64 === onDisk("Switzer-Regular.ttf")).toBe(true);
    expect(SWITZER_SEMIBOLD_BASE64 === onDisk("Switzer-Semibold.ttf")).toBe(true);
  });
});
