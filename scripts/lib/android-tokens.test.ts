import { describe, expect, test } from "bun:test";

import { DARK, LIGHT } from "../../packages/shared/src/tokens";
import { androidColor, androidColorName, androidColorsXml, SHARE_SHEET_TOKENS } from "./android-tokens";

// v0.31: the share sheet's colours come from the palette, as Android resources.

describe("v0_31 androidColor", () => {
  test("passes an opaque colour through as #rrggbb", () => {
    expect(androidColor("oklch(1 0 0)")).toBe("#ffffff");
  });

  test("moves alpha to the front, where Android reads it", () => {
    // toHex writes #00000059. Android reads that as #AARRGGBB: alpha 00, colour
    // 0x000059, so the 35% black scrim would be invisible.
    expect(androidColor("oklch(0 0 0 / 0.35)")).toBe("#59000000");
  });

  test("refuses a value that is not one colour", () => {
    expect(() => androidColor("0 1px 3px 0px oklch(0 0 0 / 0.10)")).toThrow();
  });
});

describe("v0_31 androidColorsXml", () => {
  test("names every sheet token as a legal resource name", () => {
    for (const t of SHARE_SHEET_TOKENS) {
      expect(androidColorName(t)).toMatch(/^[a-z][a-z0-9_]*$/);
    }
  });

  test("writes each token from the palette it was given", () => {
    const light = androidColorsXml(LIGHT, "light");
    const dark = androidColorsXml(DARK, "dark");
    expect(light).toContain(`<color name="tesseract_surface_floating">${androidColor(LIGHT["surface-floating"])}</color>`);
    expect(dark).toContain(`<color name="tesseract_surface_floating">${androidColor(DARK["surface-floating"])}</color>`);
    expect(light).not.toBe(dark);
  });
});
