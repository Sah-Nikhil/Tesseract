import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { SHARE_SHEET_TOKENS } from "./android-tokens";

// v0.31.17: Android tints text-selection handles (and any control left on its default
// colour) with the theme's `colorAccent`. The app's theme set none, so the note editor's
// WebView, whose handles no CSS can reach, showed AppCompat's teal handle on a cream
// palette (2026-10-02 phone run). The accent must be the generated `primary` token, never
// a hex, and that token must stay in the generated set the share module ships.

const MOBILE = join(import.meta.dir, "../../apps/mobile");
const STYLES = join(MOBILE, "android/app/src/main/res/values/styles.xml");

function appTheme(xml: string): string {
  const start = xml.indexOf('<style name="AppTheme"');
  return start < 0 ? "" : xml.slice(start, xml.indexOf("</style>", start));
}

describe("v0_31_17 the Android theme's accent", () => {
  test("v0_31_17 AppTheme's colorAccent is the generated primary token", () => {
    expect(appTheme(readFileSync(STYLES, "utf8"))).toContain(
      '<item name="colorAccent">@color/tesseract_primary</item>',
    );
  });

  test("v0_31_17 that token is generated for light and night", () => {
    expect(SHARE_SHEET_TOKENS).toContain("primary");
    for (const dir of ["values", "values-night"]) {
      const xml = readFileSync(
        join(MOBILE, `modules/share-intent/android/src/main/res/${dir}/tesseract_tokens.xml`),
        "utf8",
      );
      expect(xml).toContain('<color name="tesseract_primary">');
    }
  });
});
