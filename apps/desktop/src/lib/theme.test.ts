// The page and the window as WebView2 behaves on Windows: setting the window's theme pins what
// the page's `prefers-color-scheme` says, and only `follow_system_colors` takes the pin off.
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";

let system: "dark" | "light" = "dark";
let pinned: "dark" | "light" | null = null;
let bar: string | null = null;
let dark = false;
let onChange: () => void = () => {};
let said = true;

const pageIsDark = () => (pinned ?? system) === "dark";
/** `media` fires only when what it says changes. */
function settle() {
  if (pageIsDark() === said) return;
  said = pageIsDark();
  onChange();
}

const names = ["window", "document", "localStorage", "requestAnimationFrame"] as const;
const g = globalThis as unknown as Record<string, unknown>;
const before = names.map((n) => [n, Object.getOwnPropertyDescriptor(globalThis, n)] as const);
const put = (name: string, value: unknown) =>
  Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });

let theme: typeof import("./theme");
/** Lets the imports and invokes `applyThemePref` starts finish. */
const flush = () => new Promise((r) => setTimeout(r, 20));

beforeAll(async () => {
  const kept = new Map<string, string>();
  const invoke = (cmd: string, args?: { value?: "dark" | "light" }) => {
    if (cmd === "plugin:window|set_theme") {
      bar = args?.value ?? null;
      // The framework tells the page only when the window's theme really changes.
      if (args?.value && args.value !== (pinned ?? system)) pinned = args.value;
      settle();
    }
    if (cmd === "follow_system_colors") {
      pinned = null;
      settle();
    }
    return Promise.resolve(1);
  };
  put("window", {
    matchMedia: () => ({
      get matches() {
        return pageIsDark();
      },
      addEventListener: (_: string, fn: () => void) => {
        onChange = fn;
      },
    }),
    __TAURI_INTERNALS__: {
      invoke,
      transformCallback: () => 1,
      metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main" } },
    },
  });
  put("localStorage", { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => kept.set(k, v) });
  put("requestAnimationFrame", (fn: () => void) => fn());
  put("document", {
    body: {},
    documentElement: {
      classList: {
        contains: () => dark,
        add: () => {},
        remove: () => {},
        toggle: (_: string, on: boolean) => {
          dark = on;
        },
      },
    },
  });
  theme = await import("./theme");
  // Loaded here, or the first test waits for them inside `flush` and fails on a busy computer.
  await Promise.all([import("@tauri-apps/api/core"), import("@tauri-apps/api/window")]);
});

afterAll(() => {
  for (const [name, d] of before) {
    if (d) Object.defineProperty(globalThis, name, d);
    else delete g[name];
  }
});

beforeEach(async () => {
  system = "dark";
  pinned = null;
  theme.applyThemePref("system");
  settle();
  await flush();
});

describe("theme: System follows the computer", () => {
  for (const os of ["dark", "light"] as const) {
    const other = os === "dark" ? "light" : "dark";
    test(`${other}, then System on a ${os} computer, is ${os}`, async () => {
      system = os;
      settle();
      theme.applyThemePref(other);
      await flush();
      expect(dark).toBe(other === "dark");
      theme.applyThemePref("system");
      await flush();
      expect(dark).toBe(os === "dark");
      expect(bar).toBe(os);
    });
  }

  test("and it keeps following when the computer changes later", async () => {
    theme.applyThemePref("light");
    await flush();
    theme.applyThemePref("system");
    await flush();
    for (const os of ["light", "dark", "light"] as const) {
      system = os;
      settle();
      await flush();
      expect(dark).toBe(os === "dark");
      expect(bar).toBe(os);
    }
  });

  test("a chosen colour stays when the computer changes", async () => {
    theme.applyThemePref("light");
    await flush();
    system = "light";
    settle();
    system = "dark";
    settle();
    await flush();
    expect(dark).toBe(false);
  });
});
