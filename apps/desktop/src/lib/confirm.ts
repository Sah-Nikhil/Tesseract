import { confirm } from "@tauri-apps/plugin-dialog";

/**
 * v0.30.3 — the only way to ask "are you sure?" in this app.
 *
 * **Never `window.confirm`.** `tauri-plugin-dialog` replaces it in the WebView with an
 * *async* function, so it returns a Promise, and `if (!window.confirm(msg)) return;`
 * tests a Promise, which is always truthy. The guard never stopped anything: the
 * action ran at once, and the OS dialog appeared afterwards with a Cancel that did
 * nothing. Nine call sites had that shape, including Trash's "Permanently delete…? This
 * cannot be undone." Found 2026-09-24 while verifying v0.30.3's Disconnect on an
 * installed build: the confirm event never fired and the phone was cut off anyway.
 * It never showed in the browser mock, where `window.confirm` is the real synchronous one.
 *
 * `scripts/lib/no-window-dialogs.test.ts` fails the suite if `window.confirm`,
 * `window.alert` or `window.prompt` comes back anywhere under `apps/desktop/src`.
 */
export function confirmAction(
  message: string,
  options: { okLabel?: string; title?: string } = {},
): Promise<boolean> {
  return confirm(message, {
    title: options.title ?? "Tesseract",
    kind: "warning",
    okLabel: options.okLabel,
    cancelLabel: "Cancel",
  });
}
