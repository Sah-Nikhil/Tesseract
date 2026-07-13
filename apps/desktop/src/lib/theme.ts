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
  document.documentElement.classList.toggle("dark", resolve(currentPref) === "dark");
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
