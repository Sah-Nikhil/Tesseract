// v0.16: the single registry of named keyboard actions + their bindings.
//
// The keymap is stored in config.json as an OVERRIDES-ONLY map (D1) — action id →
// combo, containing only the rows the user actually changed. Anything absent falls
// back to `defaultCombo` here, so shipping a better default in a later release
// isn't blocked by every existing config having pinned the old one.
//
// macOS (docs/plans/macos-port.md, step 4): the defaults are ⌘ there (`macCombo`) and a combo
// is drawn with the Mac's symbols. Everything below that depends on the platform takes it as
// a parameter, so both sets are tested; the stored form is the same on both.

import { isMacOS } from "./platform";
import type { MainView } from "./api";

export type ShortcutAction =
  | "nav.board"
  | "nav.notes"
  | "nav.folders"
  | "nav.timeline"
  | "nav.insights"
  | "nav.trash"
  | "nav.settings"
  | "search.open"
  | "create.note"
  | "create.drawing"
  | "create.box"
  | "create.bookmark"
  | "paste.inbox"
  | "edit.undo"
  | "help.shortcuts";

export type ShortcutGroup = "Navigation" | "Create" | "Editing";

export interface ShortcutDef {
  id: ShortcutAction;
  label: string;
  group: ShortcutGroup;
  defaultCombo: string;
  /// D3: `paste.inbox` can't be rebound — clipboard content only reaches the page
  /// through the browser's native `paste` event, which is wired to the OS paste
  /// gesture and not to an arbitrary combo we chose. Shown greyed in Settings.
  fixed?: boolean;
  /// D6: whether the action still fires while focus is in a text field / the note
  /// editor. Nav + create are harmless there; paste/undo would fight tiptap.
  allowInEditable?: boolean;
  /// Only meaningful on the Board (needs world coordinates for the spawn point) —
  /// the dispatcher no-ops elsewhere. Surfaced in the Settings row as "Inbox only".
  boardOnly?: boolean;
}

// Settings declutter: labels carry no parenthetical and rows no explanatory hint. The
// two hints that existed ("Opens Notes and creates one", "Uses the system paste
// gesture — not rebindable") restated the label and the lock icon respectively.
const WINDOWS_SHORTCUTS: ShortcutDef[] = [
  { id: "nav.board", label: "Go to Inbox", group: "Navigation", defaultCombo: "Alt+1", allowInEditable: true },
  { id: "nav.notes", label: "Go to Notes", group: "Navigation", defaultCombo: "Alt+2", allowInEditable: true },
  { id: "nav.folders", label: "Go to Folders", group: "Navigation", defaultCombo: "Alt+3", allowInEditable: true },
  { id: "nav.timeline", label: "Go to Timeline", group: "Navigation", defaultCombo: "Alt+4", allowInEditable: true },
  { id: "nav.insights", label: "Go to Insights", group: "Navigation", defaultCombo: "Alt+5", allowInEditable: true },
  { id: "nav.trash", label: "Go to Trash", group: "Navigation", defaultCombo: "Alt+6", allowInEditable: true },
  { id: "nav.settings", label: "Go to Settings", group: "Navigation", defaultCombo: "Ctrl+,", allowInEditable: true },
  { id: "search.open", label: "Open search", group: "Navigation", defaultCombo: "Ctrl+K", allowInEditable: true },

  {
    id: "create.note",
    label: "New note",
    group: "Create",
    defaultCombo: "Ctrl+N",
    allowInEditable: true,
  },
  {
    id: "create.drawing",
    label: "New drawing",
    group: "Create",
    defaultCombo: "Ctrl+Shift+N",
    allowInEditable: true,
  },
  { id: "create.box", label: "New box", group: "Create", defaultCombo: "Ctrl+Shift+B", boardOnly: true },
  { id: "create.bookmark", label: "New bookmark", group: "Create", defaultCombo: "Ctrl+Shift+L", boardOnly: true },

  {
    id: "paste.inbox",
    label: "Paste clipboard into Inbox",
    group: "Editing",
    defaultCombo: "Ctrl+V",
    fixed: true,
  },
  {
    id: "edit.undo",
    label: "Undo",
    group: "Editing",
    defaultCombo: "Ctrl+Z",
  },
  {
    id: "help.shortcuts",
    label: "Show keyboard shortcuts",
    group: "Editing",
    defaultCombo: "Ctrl+/",
    allowInEditable: true,
  },
];

/**
 * A Windows default as its Mac one: Ctrl becomes ⌘, written last because that is where
 * `eventToCombo` puts it. Alt+1…6 becomes ⌘1…6 and not ⌥: ⌥ and a digit types a character
 * on a Mac (⌥3 is "#" on a British keyboard), and these work while typing.
 */
function macCombo(combo: string): string {
  const parts = comboParts(combo, false);
  const rest = parts.filter((p) => p !== "Ctrl" && p !== "Alt");
  return [...rest.slice(0, -1), "Meta", rest[rest.length - 1]].join("+");
}

export function shortcutsFor(mac: boolean): ShortcutDef[] {
  return mac ? WINDOWS_SHORTCUTS.map((s) => ({ ...s, defaultCombo: macCombo(s.defaultCombo) })) : WINDOWS_SHORTCUTS;
}

export const SHORTCUTS: ShortcutDef[] = shortcutsFor(isMacOS);

/**
 * v0.42.1: an action's name. Alt+1 goes to whichever view is the main one, and with the Graph
 * as main Ctrl+N opens the create bar, so two rows are named by the setting.
 */
export function shortcutLabel(def: ShortcutDef, mainView: MainView): string {
  if (mainView === "graph") {
    if (def.id === "nav.board") return "Go to Graph";
    if (def.id === "create.note") return "Add something new";
  }
  return def.label;
}

/** v0.42.1: with the Graph as main, "New box" and "New bookmark" open the create bar anywhere. */
export const inboxOnly = (def: ShortcutDef, mainView: MainView): boolean => !!def.boardOnly && mainView === "inbox";

export const SHORTCUT_GROUPS: ShortcutGroup[] = ["Navigation", "Create", "Editing"];

const BY_ID = new Map(SHORTCUTS.map((s) => [s.id, s]));

export function shortcutDef(id: ShortcutAction): ShortcutDef | undefined {
  return BY_ID.get(id);
}

/** Modifier keys, which are never a combo's key token on their own. */
const MODIFIER_KEYS = new Set(["Control", "Alt", "Shift", "Meta", "OS", "AltGraph"]);

/**
 * D2: the key half of a combo. Letters and digits come from `e.code`, which is
 * position-based and therefore immune to caps-lock and to Shift rewriting the
 * character (`Shift+/` reports `e.key === "?"` but `e.code === "Slash"`).
 * Everything else uses `e.key`, which reads far better for punctuation and named
 * keys than `Comma`/`Slash`/`BracketLeft` would.
 */
export function keyToken(e: Pick<KeyboardEvent, "code" | "key">): string {
  if (/^Key[A-Z]$/.test(e.code)) return e.code.slice(3);
  if (/^Digit[0-9]$/.test(e.code)) return e.code.slice(5);
  if (e.key === " ") return "Space";
  return e.key;
}

/**
 * Canonical string form of a keyboard event: modifiers in a fixed order so that
 * `Shift+Ctrl+N` and `Ctrl+Shift+N` can never both exist as distinct bindings.
 * Returns `null` for a bare modifier press (nothing to bind yet).
 */
export function eventToCombo(
  e: Pick<KeyboardEvent, "code" | "key" | "ctrlKey" | "altKey" | "shiftKey" | "metaKey">,
): string | null {
  if (MODIFIER_KEYS.has(e.key)) return null;
  const parts: string[] = [];
  if (e.ctrlKey) parts.push("Ctrl");
  if (e.altKey) parts.push("Alt");
  if (e.shiftKey) parts.push("Shift");
  if (e.metaKey) parts.push("Meta");
  parts.push(keyToken(e));
  return parts.join("+");
}

const MAC_SYMBOLS: Record<string, string> = { Ctrl: "⌃", Alt: "⌥", Shift: "⇧", Meta: "⌘" };

/** Split a stored combo back into its parts, for rendering as separate <kbd>s. */
export function comboParts(combo: string, mac: boolean = isMacOS): string[] {
  // Guard the literal "+" binding (`Ctrl++` splits to ["Ctrl", "", ""]).
  let parts = combo.split("+");
  if (parts.length > 1 && parts[parts.length - 1] === "") {
    parts = [...parts.slice(0, -2), "+"];
  }
  return mac ? parts.map((p) => MAC_SYMBOLS[p] ?? p) : parts;
}

/** A combo in a sentence or tooltip: `Ctrl+Shift+N`, or `⇧⌘N` on a Mac. */
export function formatCombo(combo: string, mac: boolean = isMacOS): string {
  return mac ? comboParts(combo, true).join("") : combo;
}

export type Keymap = Record<ShortcutAction, string>;

/**
 * Defaults, with the user's stored overrides layered on top. Unknown ids in the
 * stored map (an action removed in a later release) are ignored rather than
 * throwing — old configs must always still load.
 */
export function resolveKeymap(overrides: Record<string, string> | null | undefined): Keymap {
  const map = {} as Keymap;
  for (const s of SHORTCUTS) {
    const override = overrides?.[s.id];
    // A fixed action ignores any override that somehow got into the config.
    map[s.id] = !s.fixed && override ? override : s.defaultCombo;
  }
  return map;
}

/** Inverse of `resolveKeymap`: keep only the rows that differ from the default. */
export function toOverrides(map: Keymap): Record<string, string> {
  const out: Record<string, string> = {};
  for (const s of SHORTCUTS) {
    if (!s.fixed && map[s.id] && map[s.id] !== s.defaultCombo) out[s.id] = map[s.id];
  }
  return out;
}

/**
 * The action already bound to `combo`, if any — `self` is excluded so re-pressing
 * a row's current binding isn't reported as conflicting with itself.
 */
export function findConflict(map: Keymap, combo: string, self: ShortcutAction): ShortcutAction | null {
  for (const s of SHORTCUTS) {
    if (s.id === self) continue;
    if (map[s.id] === combo) return s.id;
  }
  return null;
}

/** Combos we refuse to take over — they'd strand the user or fight the webview. */
const RESERVED = new Set(["Escape", "Tab", "Enter", "Ctrl+C", "Ctrl+X", "Ctrl+A", "Ctrl+V", "F5", "Backspace", "Delete", "Ctrl+Alt+Del", "Ctrl+Shift+Esc", "Alt+F4", "Ctrl+W"]);

/** The same for a Mac: its app menu owns these, and ⌘Tab and ⌘Space never reach the page. */
const RESERVED_MAC = new Set(["Escape", "Tab", "Enter", "Backspace", "Delete", "Meta+Q", "Meta+W", "Meta+H", "Alt+Meta+H", "Meta+M", "Meta+C", "Meta+V", "Meta+X", "Meta+A", "Meta+Tab", "Meta+Space", "Ctrl+Meta+F"]);

export function comboRejection(combo: string, mac: boolean = isMacOS): string | null {
  if ((mac ? RESERVED_MAC : RESERVED).has(combo)) return `${formatCombo(combo, mac)} is reserved by the system.`;
  // A bare letter/digit with no modifier would swallow typing everywhere.
  if (!/\+/.test(combo) && !/^(F\d{1,2}|Arrow|Home|End|Page)/.test(combo)) {
    return mac ? "Needs at least one modifier (⌘, ⌥, ⌃ or ⇧)." : "Needs at least one modifier (Ctrl, Alt or Shift).";
  }
  return null;
}
