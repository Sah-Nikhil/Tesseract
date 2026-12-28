// Theme controller. The per-vault config.json `theme` field is the source of
// truth (survives backup/restore); localStorage is a boot mirror so index.html
// can apply the right class before the bundle loads (no light-flash).
import { useSyncExternalStore } from "react";

export type ThemePref = "dark" | "light" | "system";
export type ResolvedTheme = "dark" | "light";

const STORAGE_KEY = "tesseract-theme";

const media = window.matchMedia("(prefers-color-scheme: dark)");

let currentPref: ThemePref = readStoredPref();
const listeners = new Set<() => void>();

function readStoredPref(): ThemePref {
  const v = localStorage.getItem(STORAGE_KEY);
  return v === "dark" || v === "light" || v === "system" ? v : "system";
}

function resolve(pref: ThemePref): ResolvedTheme {
  if (pref === "system") return media.matches ? "dark" : "light";
  return pref;
}

function applyToDom() {
  const resolved = resolve(currentPref);
  const root = document.documentElement;
  const flips = root.classList.contains("dark") !== (resolved === "dark");
  // v0.31.1: no transitions for the frame the theme flips in (`.theme-switching` in
  // global.css); the layout read makes the browser apply the new colours with them off.
  if (flips) root.classList.add("theme-switching");
  root.classList.toggle("dark", resolved === "dark");
  if (flips) {
    void document.body?.offsetHeight;
    requestAnimationFrame(() => root.classList.remove("theme-switching"));
  }
  applyToWindow(resolved);
  listeners.forEach((fn) => fn());
}

// Follow OS changes only while pref is "system".
media.addEventListener("change", () => {
  if (currentPref === "system") applyToDom();
});

export function getThemePref(): ThemePref {
  return currentPref;
}

export function applyThemePref(pref: ThemePref) {
  currentPref = pref;
  localStorage.setItem(STORAGE_KEY, pref);
  applyToDom();
}

// v0.31.1: the titlebar is drawn by Windows and followed only the Windows theme, so
// Light in Settings on a dark Windows left a dark bar over a light app. It gets the
// *resolved* theme, "system" included: handing it `null` ties it to Windows' system
// mode, while the page follows the app mode (`prefers-color-scheme`), and with Windows
// set dark/light the two disagreed. Runs from `applyToDom`, so an OS change reaches it
// too. Needs `core:window:allow-set-theme`.
//
// A theme set while the window is hidden doesn't repaint the titlebar when it is
// shown, and at launch the page runs before `setup` shows the window (measured: the
// bar stayed dark over a light app until the theme was sent again). So every send is
// repeated once, on the window's next focus. `document.hasFocus()` can't stand in for
// that: WebView2 reports true while another app is in front.
//
// Setting the window's theme also pins the page's own `prefers-color-scheme` to it, which
// is what `media` reads. On "System" the pin is taken off again after every send
// (`follow_system_colors`); if the page then turns out to be the other colour, `media`
// fires and `applyToDom` runs once more. Without it, Light and then System stayed light.
let resendOnFocus = false;
let watchingFocus = false;

async function sendTheme(win: { setTheme(theme: ResolvedTheme): Promise<void> }, theme: ResolvedTheme) {
  await win.setTheme(theme);
  if (currentPref !== "system") return;
  const { invoke } = await import("@tauri-apps/api/core");
  await invoke("follow_system_colors");
}

function applyToWindow(theme: ResolvedTheme) {
  resendOnFocus = true;
  void import("@tauri-apps/api/window")
    .then(({ getCurrentWindow }) => {
      const win = getCurrentWindow();
      if (!watchingFocus) {
        watchingFocus = true;
        void win.onFocusChanged(({ payload: focused }) => {
          if (!focused || !resendOnFocus) return;
          resendOnFocus = false;
          void sendTheme(win, resolve(currentPref)).catch(() => {});
        });
      }
      return sendTheme(win, theme);
    })
    .catch(() => {});
}

function subscribe(fn: () => void) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** Resolved dark/light — for surfaces that need a concrete value (Excalidraw's `theme` prop). */
export function useResolvedTheme(): ResolvedTheme {
  return useSyncExternalStore(subscribe, () => resolve(currentPref));
}

/** Current preference — for the Settings Appearance control. */
export function useThemePrefValue(): ThemePref {
  return useSyncExternalStore(subscribe, () => currentPref);
}
