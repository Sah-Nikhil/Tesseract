import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

// v0.30.3: a static check over apps/desktop/src, the same kind as
// `mobile-classname-registry.test.ts`.
//
// `tauri-plugin-dialog` replaces `window.confirm` / `alert` / `prompt` in the WebView
// with async functions, so `if (!window.confirm(msg)) return;` tests a Promise, which is
// always truthy, and never stops anything. Nine guards had that shape, including Trash's
// "Permanently delete…? This cannot be undone.", and the browser mock could not show it,
// because there `window.confirm` is the real synchronous one. Use `lib/confirm.ts`.

const ROOT = join(import.meta.dir, "..", "..", "apps", "desktop", "src");
const BANNED = /\bwindow\.(confirm|alert|prompt)\s*\(/;

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return /\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
  });
}

/** `file:line: text` for every call outside a comment line. */
export function findWindowDialogs(files: { path: string; text: string }[]): string[] {
  const hits: string[] = [];
  for (const { path, text } of files) {
    text.split("\n").forEach((line, i) => {
      const code = line.trimStart();
      if (code.startsWith("//") || code.startsWith("*") || code.startsWith("/*")) return;
      if (BANNED.test(line)) hits.push(`${path}:${i + 1}: ${line.trim()}`);
    });
  }
  return hits;
}

describe("v0_30_3 no window dialogs in the desktop app", () => {
  test("apps/desktop/src never calls window.confirm/alert/prompt", () => {
    const files = sourceFiles(ROOT).map((p) => ({ path: relative(ROOT, p), text: readFileSync(p, "utf-8") }));
    expect(files.length).toBeGreaterThan(20);
    expect(findWindowDialogs(files)).toEqual([]);
  });

  test("the checker finds the shape that shipped, and ignores comments about it", () => {
    const shipped = { path: "Trash.tsx", text: 'if (!window.confirm(`Delete?`)) return;' };
    const comment = { path: "confirm.ts", text: " * `if (!window.confirm(msg)) return;` tests a Promise" };
    expect(findWindowDialogs([shipped, comment])).toEqual(["Trash.tsx:1: if (!window.confirm(`Delete?`)) return;"]);
  });
});
