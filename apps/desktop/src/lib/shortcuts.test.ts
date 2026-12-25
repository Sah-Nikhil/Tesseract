import { describe, expect, it } from "bun:test";
import {
  SHORTCUTS,
  comboParts,
  comboRejection,
  eventToCombo,
  findConflict,
  formatCombo,
  inboxOnly,
  resolveKeymap,
  shortcutLabel,
  shortcutsFor,
  toOverrides,
  type Keymap,
} from "./shortcuts";
import { mainViewOf } from "./mainView";

/** Minimal stand-in for the fields `eventToCombo` reads. */
function ev(
  partial: Partial<Pick<KeyboardEvent, "code" | "key" | "ctrlKey" | "altKey" | "shiftKey" | "metaKey">>,
) {
  return {
    code: "",
    key: "",
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    metaKey: false,
    ...partial,
  };
}

describe("v0_16 combo encoding", () => {
  it("v0_16 derives letters from e.code so caps lock can't change the binding", () => {
    // Caps Lock on reports key "N"; off reports "n". Same code either way.
    expect(eventToCombo(ev({ code: "KeyN", key: "n", ctrlKey: true }))).toBe("Ctrl+N");
    expect(eventToCombo(ev({ code: "KeyN", key: "N", ctrlKey: true }))).toBe("Ctrl+N");
  });

  it("v0_16 derives digits from e.code", () => {
    expect(eventToCombo(ev({ code: "Digit1", key: "1", ctrlKey: true }))).toBe("Ctrl+1");
  });

  it("v0_16 uses e.key for punctuation so combos read as typed", () => {
    expect(eventToCombo(ev({ code: "Comma", key: ",", ctrlKey: true }))).toBe("Ctrl+,");
    expect(eventToCombo(ev({ code: "Slash", key: "/", ctrlKey: true }))).toBe("Ctrl+/");
  });

  it("v0_16 orders modifiers canonically regardless of press order", () => {
    const a = eventToCombo(ev({ code: "KeyN", key: "N", ctrlKey: true, shiftKey: true }));
    const b = eventToCombo(ev({ code: "KeyN", key: "N", shiftKey: true, ctrlKey: true }));
    expect(a).toBe("Ctrl+Shift+N");
    expect(b).toBe(a);
  });

  it("v0_16 returns null for a bare modifier press", () => {
    expect(eventToCombo(ev({ code: "ControlLeft", key: "Control", ctrlKey: true }))).toBeNull();
    expect(eventToCombo(ev({ code: "ShiftLeft", key: "Shift", shiftKey: true }))).toBeNull();
  });

  it("v0_16 names the space bar rather than emitting a blank token", () => {
    expect(eventToCombo(ev({ code: "Space", key: " ", ctrlKey: true }))).toBe("Ctrl+Space");
  });

  it("v0_16 splits combos back into renderable parts, including a literal +", () => {
    expect(comboParts("Ctrl+Shift+N")).toEqual(["Ctrl", "Shift", "N"]);
    expect(comboParts("Ctrl+,")).toEqual(["Ctrl", ","]);
    expect(comboParts("Ctrl++")).toEqual(["Ctrl", "+"]);
  });
});

describe("v0_16 keymap resolution", () => {
  it("v0_16 falls back to defaults when no overrides are stored", () => {
    const map = resolveKeymap({});
    for (const s of SHORTCUTS) expect(map[s.id]).toBe(s.defaultCombo);
  });

  it("v0_16 treats a null/undefined stored map as all-defaults", () => {
    expect(resolveKeymap(null)["nav.settings"]).toBe("Ctrl+,");
    expect(resolveKeymap(undefined)["nav.settings"]).toBe("Ctrl+,");
  });

  it("v0_16 layers overrides on top of defaults", () => {
    const map = resolveKeymap({ "nav.settings": "Ctrl+9" });
    expect(map["nav.settings"]).toBe("Ctrl+9");
    expect(map["nav.board"]).toBe("Alt+1"); // untouched rows keep the default
  });

  it("v0_16 ignores an override for an action that no longer exists", () => {
    // A row left behind by an older release must not throw or leak into the map.
    const map = resolveKeymap({ "nav.removed": "Ctrl+8" });
    expect((map as Record<string, string>)["nav.removed"]).toBeUndefined();
  });

  it("v0_16 refuses to let a fixed action be overridden from config", () => {
    // D3: paste.inbox rides the native paste event; a stored override is inert.
    const map = resolveKeymap({ "paste.inbox": "Ctrl+Shift+V" });
    expect(map["paste.inbox"]).toBe("Ctrl+V");
  });

  it("v0_16 round-trips through toOverrides keeping only real changes", () => {
    const map = resolveKeymap({ "nav.notes": "Ctrl+Shift+2" });
    const overrides = toOverrides(map);
    expect(overrides).toEqual({ "nav.notes": "Ctrl+Shift+2" });
    expect(resolveKeymap(overrides)).toEqual(map);
  });

  it("v0_16 emits an empty override map once everything is back at its default", () => {
    expect(toOverrides(resolveKeymap({}))).toEqual({});
  });
});

describe("v0_16 conflicts and rejections", () => {
  const map: Keymap = resolveKeymap({});

  it("v0_16 reports the action already holding a combo", () => {
    expect(findConflict(map, "Alt+1", "nav.notes")).toBe("nav.board");
  });

  it("v0_16 does not report a row as conflicting with itself", () => {
    // Must be a combo something actually HOLDS, or this passes vacuously — which
    // is what it did after the nav defaults moved Ctrl+1..6 -> Alt+1..6.
    expect(findConflict(map, "Alt+1", "nav.board")).toBeNull();
  });

  it("v0_16 leaves a genuinely free combo unclaimed", () => {
    expect(findConflict(map, "Ctrl+Alt+Q", "nav.board")).toBeNull();
  });

  it("v0_16 rejects reserved system combos", () => {
    expect(comboRejection("Ctrl+C")).toContain("reserved");
    expect(comboRejection("Escape")).toContain("reserved");
    expect(comboRejection("Ctrl+V")).toContain("reserved");
  });

  it("v0_16 rejects an unmodified letter that would swallow typing", () => {
    expect(comboRejection("N")).toContain("modifier");
  });

  it("v0_16 accepts function keys without a modifier", () => {
    expect(comboRejection("F8")).toBeNull();
  });

  it("v0_16 accepts an ordinary modified combo", () => {
    expect(comboRejection("Ctrl+Shift+B")).toBeNull();
  });
});

describe("macos shortcuts", () => {
  const mac = shortcutsFor(true);
  const combo = (id: string) => mac.find((s) => s.id === id)!.defaultCombo;

  it("macos defaults use ⌘ where Windows uses Ctrl, and for the numbered screens", () => {
    expect(combo("search.open")).toBe("Meta+K");
    expect(combo("nav.settings")).toBe("Meta+,");
    expect(combo("create.drawing")).toBe("Shift+Meta+N");
    expect(combo("nav.board")).toBe("Meta+1");
    for (const s of mac) expect(s.defaultCombo).not.toMatch(/Ctrl|Alt/);
    expect(shortcutsFor(false).find((s) => s.id === "search.open")!.defaultCombo).toBe("Ctrl+K");
  });

  it("macos defaults are spelled the way a key press is, or they would never fire", () => {
    expect(eventToCombo(ev({ code: "KeyN", key: "n", metaKey: true, shiftKey: true }))).toBe(combo("create.drawing"));
    expect(eventToCombo(ev({ code: "Comma", key: ",", metaKey: true }))).toBe(combo("nav.settings"));
  });

  it("macos defaults are unique, and none but the paste gesture is reserved", () => {
    expect(new Set(mac.map((s) => s.defaultCombo)).size).toBe(mac.length);
    for (const s of mac) {
      if (s.fixed) continue;
      expect(comboRejection(s.defaultCombo, true)).toBeNull();
    }
    for (const c of ["Meta+Q", "Meta+W", "Meta+H", "Meta+M", "Meta+C", "Meta+V", "Meta+X", "Meta+A"]) {
      expect(comboRejection(c, true)).toContain("reserved");
    }
    expect(comboRejection("N", true)).toContain("⌘");
  });

  it("macos combos are drawn with the Mac's symbols, in its order", () => {
    expect(formatCombo("Shift+Meta+N", true)).toBe("⇧⌘N");
    expect(comboParts("Ctrl+Alt+Shift+Meta++", true)).toEqual(["⌃", "⌥", "⇧", "⌘", "+"]);
    expect(formatCombo("Ctrl+Shift+N", false)).toBe("Ctrl+Shift+N");
  });
});

describe("v0_16 registry integrity", () => {
  it("v0_16 ships no duplicate default bindings", () => {
    const seen = new Map<string, string>();
    for (const s of SHORTCUTS) {
      expect(seen.has(s.defaultCombo)).toBe(false);
      seen.set(s.defaultCombo, s.id);
    }
  });

  it("v0_16 ships no duplicate action ids", () => {
    const ids = SHORTCUTS.map((s) => s.id);
    expect(new Set(ids).size).toBe(ids.length);
  });
});

describe("v0_42_1 the main view names two shortcuts", () => {
  const named = (id: string, main: "inbox" | "graph") => shortcutLabel(SHORTCUTS.find((s) => s.id === id)!, main);

  it("v0_42_1 Alt+1 and Ctrl+N say what they do with each main view", () => {
    expect([named("nav.board", "inbox"), named("create.note", "inbox")]).toEqual(["Go to Inbox", "New note"]);
    expect([named("nav.board", "graph"), named("create.note", "graph")]).toEqual(["Go to Graph", "Add something new"]);
    expect(named("nav.notes", "graph")).toBe("Go to Notes");
  });

  it("v0_42_1 New box stops being Inbox only when the create bar can make one", () => {
    const box = SHORTCUTS.find((s) => s.id === "create.box")!;
    expect(inboxOnly(box, "inbox")).toBe(true);
    expect(inboxOnly(box, "graph")).toBe(false);
  });

  it("v0_42_1 anything but graph reads as the Inbox", () => {
    expect(mainViewOf(undefined)).toBe("inbox");
    expect(mainViewOf({ mainView: "timeline" as never })).toBe("inbox");
    expect(mainViewOf({ mainView: "graph" })).toBe("graph");
  });
});
