// v0.31.29 — the note editor's toolbar follows the app's palette, every surface of it.
//
// tentap deep-merges `apps/mobile/src/lib/editor-theme.ts` over its own default theme,
// which paints each surface white. Only the toolbar's body was set, so in dark mode
// every button kept its white box and the bar was a white strip with near-invisible
// icons (2026-10-08 phone run). This walks tentap's default theme as installed, so a
// colour a future tentap adds fails here instead of on the phone. Here, not in jest:
// it reads tentap's build from disk.

import { createRequire } from "node:module";
import path from "node:path";
import { describe, expect, test } from "bun:test";

import { HEX } from "../../packages/shared/src/tokens";
import { editorTheme } from "../../apps/mobile/src/lib/editor-theme";

const mobile = path.resolve(import.meta.dir, "../../apps/mobile");
const tentapDir = path.dirname(createRequire(path.join(mobile, "package.json")).resolve("@10play/tentap-editor/package.json"));
// The package root's index pulls in the WebView; its theme file pulls in nothing.
const { defaultEditorTheme } = require(path.join(tentapDir, "lib/commonjs/RichText/theme.js"));

type Tree = { [key: string]: unknown };

/** Every `…Color` / `color` key in a theme, as a dotted path. */
function colourPaths(node: unknown, prefix = ""): string[] {
  if (!node || typeof node !== "object") return [];
  return Object.entries(node as Tree).flatMap(([key, value]) => {
    const at = prefix ? `${prefix}.${key}` : key;
    if (/color$/i.test(key)) return [at];
    return colourPaths(value, at);
  });
}

function get(node: unknown, at: string): unknown {
  return at.split(".").reduce<unknown>((n, key) => (n as Tree | undefined)?.[key], node);
}

describe("v0_31_29 the note editor toolbar follows the app", () => {
  for (const scheme of ["light", "dark"] as const) {
    const t = HEX[scheme];
    const theme = editorTheme(t);
    const palette = new Set<unknown>(Object.values(t));

    test(`v0_31_29 ${scheme}: every colour tentap sets is replaced`, () => {
      const defaults = colourPaths(defaultEditorTheme);
      expect(defaults).toContain("toolbar.toolbarButton.backgroundColor");
      expect(defaults).toContain("toolbar.iconWrapper.backgroundColor");
      const missing = defaults.filter((at) => get(theme, at) === undefined);
      expect(missing).toEqual([]);
    });

    test(`v0_31_29 ${scheme}: every colour comes from the palette`, () => {
      const foreign = colourPaths(theme).filter((at) => !palette.has(get(theme, at)));
      expect(foreign).toEqual([]);
    });

    test(`v0_31_29 ${scheme}: a button is the toolbar's colour, its icon the text's`, () => {
      expect(theme.toolbar.toolbarButton.backgroundColor).toBe(theme.toolbar.toolbarBody.backgroundColor);
      expect(theme.toolbar.iconWrapper.backgroundColor).toBe(t.card);
      expect(theme.toolbar.icon.tintColor).toBe(t.foreground);
      expect(theme.toolbar.linkBarTheme.linkInput.color).toBe(t.foreground);
    });
  }
});
