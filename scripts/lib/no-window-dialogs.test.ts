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

// v0.30.8: the plugin's own `confirm` / `ask` / `message` are Windows' grey message box
// (system font, yellow triangle, light in dark mode). `lib/confirm.ts` now queues the
// question and `components/ConfirmDialog.tsx` draws it in the app's style. `open` and
// `save`, the OS file pickers, stay allowed.
const MESSAGE_BOXES = new Set(["confirm", "ask", "message"]);
const PLUGIN_IMPORT = /import\s+(\*\s+as\s+\w+|\{([^}]*)\})\s+from\s+["']@tauri-apps\/plugin-dialog["']/g;

/** `file:line: names` for every import of a message box from the dialog plugin. */
export function findNativeMessageBoxes(files: { path: string; text: string }[]): string[] {
  const hits: string[] = [];
  for (const { path, text } of files) {
    for (const m of text.matchAll(PLUGIN_IMPORT)) {
      const line = text.slice(0, m.index).split("\n").length;
      // A namespace import hides which function is called; treat it as a message box.
      const names = m[2] === undefined
        ? [m[1].replace(/\s+/g, " ")]
        : m[2].split(",").map((n) => n.trim().split(/\s+as\s+/)[0]).filter((n) => MESSAGE_BOXES.has(n));
      if (names.length > 0) hits.push(`${path}:${line}: ${names.join(", ")}`);
    }
  }
  return hits;
}

describe("v0_30_3 no window dialogs in the desktop app", () => {
  test("apps/desktop/src never calls window.confirm/alert/prompt", () => {
    const files = sourceFiles(ROOT).map((p) => ({ path: relative(ROOT, p), text: readFileSync(p, "utf-8") }));
    expect(files.length).toBeGreaterThan(20);
    expect(findWindowDialogs(files)).toEqual([]);
  });

  test("v0_30_8 apps/desktop/src never imports the dialog plugin's message boxes", () => {
    const files = sourceFiles(ROOT).map((p) => ({ path: relative(ROOT, p), text: readFileSync(p, "utf-8") }));
    expect(findNativeMessageBoxes(files)).toEqual([]);
  });

  test("v0_30_8 the message-box checker finds the import that shipped and lets the file pickers through", () => {
    const shipped = { path: "lib/confirm.ts", text: 'import { confirm } from "@tauri-apps/plugin-dialog";' };
    const renamed = { path: "a.ts", text: 'import {\n  open,\n  ask as askUser,\n} from "@tauri-apps/plugin-dialog";' };
    const namespace = { path: "b.ts", text: "import * as dialog from '@tauri-apps/plugin-dialog';" };
    const picker = { path: "Board.tsx", text: 'import { open as openDialog, save } from "@tauri-apps/plugin-dialog";' };
    expect(findNativeMessageBoxes([shipped, renamed, namespace, picker])).toEqual([
      "lib/confirm.ts:1: confirm",
      "a.ts:1: ask",
      "b.ts:1: * as dialog",
    ]);
  });

  test("the checker finds the shape that shipped, and ignores comments about it", () => {
    const shipped = { path: "Trash.tsx", text: 'if (!window.confirm(`Delete?`)) return;' };
    const comment = { path: "confirm.ts", text: " * `if (!window.confirm(msg)) return;` tests a Promise" };
    expect(findWindowDialogs([shipped, comment])).toEqual(["Trash.tsx:1: if (!window.confirm(`Delete?`)) return;"]);
  });
});
