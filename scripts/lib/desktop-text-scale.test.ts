import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

// v0.40: a static check over apps/desktop/src, the same kind as `no-window-dialogs.test.ts`.
//
// Every text size on the desktop is a step of the one rem scale in `styles/global.css`
// (`text-xs` … `text-xl`, or `var(--text-xs)` … in plain CSS and inline styles). Before that,
// well over 200 places each named their own pixel size, fifteen different ones between 9.5 and
// 22, and the same kind of text was a different size on every screen.

const ROOT = join(import.meta.dir, "..", "..", "apps", "desktop", "src");

/** Sizes that are not on the scale on purpose, by file and the exact text. */
const ALLOWED: { path: string; text: string; why: string }[] = [
  {
    path: "mock/vault.ts",
    text: "fontSize: 28",
    why: "an Excalidraw text element in a fixture Drawing: a size inside the scene, not on the page",
  },
  {
    path: "folders.css",
    text: "font-size: 1.375rem",
    why: "the initial on a Quick Open folder is part of the drawn folder and follows its size",
  },
  {
    path: "board.css",
    text: "font-size: min(var(--text-xl) * 1.16 * var(--step, 1) / var(--zoom), (var(--name-w) - 2rem / var(--zoom)) / var(--em, 1), var(--name-h) * 0.33)",
    why: "the Inbox zoomed out: a step of the scale, enlarged to undo the canvas's own shrinking",
  },
  {
    path: "board.css",
    text: "font-size: calc(var(--text-xs) / var(--zoom))",
    why: "the Inbox zoomed out: a step of the scale, enlarged to undo the canvas's own shrinking",
  },
  {
    path: "board.css",
    text: "font-size: min(var(--text-xl) * 1.1 / var(--zoom), 2.875rem)",
    why: "the Inbox zoomed out: a step of the scale, enlarged to undo the canvas's own shrinking",
  },
  {
    path: "board.css",
    text: "font-size: min(var(--text-lg) / var(--zoom), (var(--name-w) - 2rem / var(--zoom)) / var(--em, 1), var(--name-h) * 0.33)",
    why: "the Inbox zoomed out: a step of the scale, enlarged to undo the canvas's own shrinking",
  },
  {
    path: "board.css",
    text: "font-size: min(var(--text-xl) / var(--zoom), 1.875rem)",
    why: "the Inbox zoomed out: a step of the scale, enlarged to undo the canvas's own shrinking",
  },
  {
    path: "board.css",
    text: "font-size: calc(var(--text-base) * 1.43)",
    why: "the Inbox zoomed out: a step of the scale, enlarged to undo the canvas's own shrinking",
  },
];

const UTILITY = /\btext-\[(?:length:)?-?[\d.]+(?:px|rem|em|pt)\]/g;
// `style={{ fontSize: 13 }}`, `fontSize: "13px"`, `fontSize: open ? 13 : 12`, `fontSize={13}`.
const INLINE = /\bfontSize(?:=\{|\s*:)\s*(?!\s*(?:["'`](?:var\(--text-|[\d.]+em\b)))[^,;}\n]*\d[^,;}\n]*/g;
const CSS = /(?<![\w-])font-size\s*:\s*(?!\s*(?:var\(--text-(?:xs|sm|base|lg|xl)\)|[\d.]+em\b))[^;}\n]+/g;
// `font: 500 13px/1.4 Geist` sets a size as well.
const CSS_SHORTHAND = /(?<![\w-])font\s*:[^;}\n]*\d(?:px|rem|pt)[^;}\n]*/g;

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return /\.(ts|tsx|css)$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
  });
}

/** Comments blanked out, line numbers kept. `://` is a URL, not a comment. */
const withoutComments = (text: string, css: boolean) => {
  const blocks = text.replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, " "));
  return css ? blocks : blocks.replace(/(^|[^:])\/\/.*$/gm, "$1");
};

/** `file:line: text` for every size that is not a step of the scale. */
export function findOffScaleText(files: { path: string; text: string }[]): string[] {
  const hits: string[] = [];
  for (const { path, text } of files) {
    const css = path.endsWith(".css");
    const code = withoutComments(text, css);
    for (const pattern of css ? [CSS, CSS_SHORTHAND] : [UTILITY, INLINE]) {
      for (const m of code.matchAll(pattern)) {
        const found = m[0].trim();
        if (ALLOWED.some((a) => a.path === path && a.text === found)) continue;
        hits.push(`${path}:${code.slice(0, m.index).split("\n").length}: ${found}`);
      }
    }
  }
  return hits;
}

const desktopSource = () =>
  sourceFiles(ROOT).map((p) => ({
    path: relative(ROOT, p).replaceAll("\\", "/"),
    text: readFileSync(p, "utf-8"),
  }));

describe("v0_40 desktop text sizes come from the one scale", () => {
  test("v0_40 apps/desktop/src has no text size off the scale", () => {
    const files = desktopSource();
    expect(files.length).toBeGreaterThan(100);
    expect(findOffScaleText(files)).toEqual([]);
  });

  test("v0_40 every allowed exception is still there", () => {
    const files = desktopSource();
    for (const a of ALLOWED) {
      expect(files.find((f) => f.path === a.path)?.text.includes(a.text) ? "" : `${a.path}: ${a.text}`).toBe("");
    }
  });

  test("v0_40 the scale itself is in rem, and nothing on it is under 12px", () => {
    const css = readFileSync(join(ROOT, "styles", "global.css"), "utf-8");
    const steps = [...css.matchAll(/--text-(xs|sm|base|lg|xl):\s*([^;]+);/g)].map((m) => [m[1], m[2]]);
    expect(steps.map(([name]) => name)).toEqual(["xs", "sm", "base", "lg", "xl"]);
    for (const [, size] of steps) {
      expect(size).toMatch(/^[\d.]+rem$/);
      expect(parseFloat(size) * 16).toBeGreaterThanOrEqual(12);
    }
  });

  test("v0_40 the checker finds each shape that shipped", () => {
    const tsx = [
      '<p className="m-0 text-[12.5px] leading-5" />',
      '<p className="text-[0.8rem]" />',
      "<p style={{ fontSize: 13, color: x }} />",
      '<p style={{ fontSize: "13px" }} />',
      "<p style={{ fontSize: wide ? 14 : 12 }} />",
    ];
    for (const text of tsx) expect(findOffScaleText([{ path: "a.tsx", text }])).toHaveLength(1);
    for (const text of ["a { font-size: 13.5px; }", "a { font-size: 0.8rem; }", "a { font: 500 13px/1.4 Geist; }"]) {
      expect(findOffScaleText([{ path: "a.css", text }])).toHaveLength(1);
    }
  });

  test("v0_40 the checker lets the scale, ems, colours and comments through", () => {
    const tsx = [
      '<p className="text-sm text-[color:var(--warn)] leading-[17px]" />',
      '<p style={{ fontSize: "var(--text-sm)", lineHeight: "18px" }} />',
      '<p style={{ fontSize: "0.95em" }} />',
      "// was `text-[13px]`, then fontSize: 13",
      "/* text-[13px] */",
    ].join("\n");
    const css = "a { font-size: var(--text-base); }\nb { font-size: 1.3em; }\n/* font-size: 13px; */";
    expect(findOffScaleText([{ path: "a.tsx", text: tsx }, { path: "a.css", text: css }])).toEqual([]);
  });
});
