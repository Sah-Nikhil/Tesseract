import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";

// The `className`-on-a-raw-component trap, finally enforced instead of documented.
//
// react-native-css is opt-in per component, and `metro.config.js` says so out loud:
// `globalClassNamePolyfill: false`, "We add className support manually via src/tw
// wrappers". So a `className` on anything imported straight from `react-native` or
// an `expo-*` package is dropped with **no error, no warning and no style**.
//
// `apps/mobile/CLAUDE.md` has warned about this since v0.19.4, and the warning has
// now not been enough twice:
//
//   1. the Stream's `KeyboardAvoidingView` lost its `flex: 1`, sized to its content
//      and pushed the composer off the bottom of the screen — invisible for two
//      releases, because a short stream still fits;
//   2. `components/ui/surface.tsx` handed the caller's `className` to a
//      `LinearGradient` imported from `expo-linear-gradient`. That is `Surface`'s
//      DEFAULT branch — its `sunken` and `edgeless` branches both render a `@/tw`
//      View and were always fine — so five callers silently lost every class they
//      passed. Four of them lost margins. The fifth was the transcription queue
//      row, where the dropped classes were the row's entire layout: the children
//      fell back to a column, `flex-1` on the text block became `flex-basis: 0` on
//      its HEIGHT, and the card rendered as a drag handle and nothing else.
//
// Both failures are silent, both were found by a human looking at a screen, and
// neither the typechecker nor any test could see them. This one can.
//
// **What it asserts is narrow on purpose**: only that a `className` never goes to a
// component imported from a raw third-party module. A local component may take a
// `className` and forward it (`Surface`, `Text`, `Button` all do), so those are not
// checked here — whether a local component forwards it correctly is that
// component's own business, and this test would be guessing.
//
// **It lives in `scripts/` rather than `apps/mobile/src/`** for the same reason
// `pipeline-service-manifest.test.ts` does: it reads files off disk, and
// `apps/mobile`'s tsconfig is `"types": ["jest"]` with no node types resolvable, so
// `node:fs` there is a typecheck error whose only fix is a `bun install` a worktree
// must not do.

const REPO_ROOT = join(import.meta.dir, "..", "..");
const MOBILE_SRC = join(REPO_ROOT, "apps", "mobile", "src");

/** The registry itself. These files exist to call `useCssElement`, so they are the
 *  one place a raw component and a `className` legitimately meet. */
const REGISTRY_DIR = join(MOBILE_SRC, "tw");

/** A module whose components are NOT className-capable. Anything resolved to one of
 *  these and handed a `className` is the bug. `@/tw` and relative imports are absent
 *  by construction: this list is third-party specifiers only. */
function isRawModule(specifier: string): boolean {
  if (specifier.startsWith(".") || specifier.startsWith("@/")) return false;
  // The wrappers re-export these deliberately; everything else third-party is raw.
  return true;
}

function tsxFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      if (full === REGISTRY_DIR) continue;
      out.push(...tsxFiles(full));
      continue;
    }
    if (entry.endsWith(".tsx")) out.push(full);
  }
  return out;
}

/** Local name -> module specifier, for both `import { X }` and `import X from`. */
function importMap(source: string): Map<string, string> {
  const map = new Map<string, string>();
  const re = /import\s+(type\s+)?([^;]+?)\s+from\s+['"]([^'"]+)['"]/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(source)) !== null) {
    if (m[1]) continue; // `import type` introduces no value
    const clause = m[2];
    const specifier = m[3];
    const braced = /\{([^}]*)\}/.exec(clause);
    if (braced) {
      for (const part of braced[1].split(",")) {
        const name = part.trim().split(/\s+as\s+/).pop()?.trim();
        if (name) map.set(name, specifier);
      }
    }
    // Default and namespace imports: the text before any `{`.
    const head = clause.split("{")[0].replace(/,\s*$/, "").trim();
    if (head) {
      const name = head.replace(/^\*\s+as\s+/, "").trim();
      if (name && /^[A-Za-z_$][\w$]*$/.test(name)) map.set(name, specifier);
    }
  }
  return map;
}

/** Every JSX opening tag in `source` that carries a `className` of its OWN, as tag
 *  names. Each tag is scanned from its name to the `>` that closes it, and only
 *  characters at brace-depth zero count as its attributes.
 *
 *  That last rule is the whole difficulty. A `renderItem={({ item }) => <View
 *  className="…" />}` puts a perfectly correct `className` inside a `FlatList`'s
 *  attribute list, and reading it as the FlatList's own is how a first draft of this
 *  test flagged all five of this app's lists. The nested tag is not missed by
 *  skipping it — the outer loop finds every `<Tag` in the file independently, so
 *  `View` is scanned on its own and judged on its own import.
 *
 *  Comments are consumed before anything else, at every depth: a `//` line holding
 *  an apostrophe ("the Stream's composer") would otherwise open a string that never
 *  closes and swallow the rest of the file. Angle-bracket depth is tracked so a
 *  generic call site — `<FlatList<StreamRow<StreamEntry<StreamObject>>>` — does not
 *  end the tag before its attributes are seen. */
function tagsWithClassName(source: string): string[] {
  const found: string[] = [];
  const re = /<([A-Z][\w.]*)(?=[\s<>/])/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(source)) !== null) {
    const tag = m[1];
    let depth = 0; // `{}` nesting — a prop's expression is not the tag's attributes
    let angle = 0; // `<>` nesting — generic type arguments on the tag itself
    let attrs = "";
    for (let i = m.index + m[0].length; i < source.length; i++) {
      const c = source[i];
      const next = source[i + 1];

      if (c === "/" && next === "/") {
        const nl = source.indexOf("\n", i);
        i = nl === -1 ? source.length : nl;
        continue;
      }
      if (c === "/" && next === "*") {
        const end = source.indexOf("*/", i + 2);
        i = end === -1 ? source.length : end + 1;
        continue;
      }
      if (c === '"' || c === "'" || c === "`") {
        const close = source.indexOf(c, i + 1);
        i = close === -1 ? source.length : close;
        continue;
      }

      if (c === "{") {
        depth++;
        continue;
      }
      if (c === "}") {
        depth--;
        continue;
      }
      if (depth !== 0) continue;

      if (c === "<") {
        angle++;
        continue;
      }
      if (c === ">") {
        if (angle > 0) {
          angle--;
          continue;
        }
        break;
      }
      attrs += c;
    }
    if (/(^|\s)className\s*=/.test(attrs)) found.push(tag);
  }
  return found;
}

describe("v0_30_1 mobile className registry", () => {
  const files = tsxFiles(MOBILE_SRC);

  test("v0_30_1 there are mobile components to check", () => {
    // Guards the walker itself: a bad path would make every assertion below vacuous.
    expect(files.length).toBeGreaterThan(20);
  });

  test("v0_30_1 no className is handed to a component imported from a raw module", () => {
    const offenders: string[] = [];
    for (const file of files) {
      const source = readFileSync(file, "utf8");
      const imports = importMap(source);
      for (const tag of tagsWithClassName(source)) {
        // `Animated.View` resolves through its namespace: `Animated`.
        const root = tag.split(".")[0];
        const specifier = imports.get(root);
        if (specifier && isRawModule(specifier)) {
          offenders.push(
            `${relative(REPO_ROOT, file).split(sep).join("/")}: <${tag}> from '${specifier}'`,
          );
        }
      }
    }
    expect(offenders).toEqual([]);
  });

  test("v0_30_1 the walker can see a className on a raw component", () => {
    // Non-vacuity, and the shipped bug spelled out: this is `surface.tsx` as it was.
    const shipped = [
      `import { LinearGradient } from 'expo-linear-gradient';`,
      `const S = () => <LinearGradient colors={c} className={className}>{body}</LinearGradient>;`,
    ].join("\n");
    const imports = importMap(shipped);
    expect(imports.get("LinearGradient")).toBe("expo-linear-gradient");
    expect(tagsWithClassName(shipped)).toEqual(["LinearGradient"]);
    expect(isRawModule("expo-linear-gradient")).toBe(true);
  });

  test("v0_30_1 a className on a @/tw wrapper is not an offender", () => {
    const fixed = [
      `import { View, LinearGradient } from '@/tw';`,
      `const S = () => <LinearGradient colors={c} className={className}><View /></LinearGradient>;`,
    ].join("\n");
    expect(isRawModule(importMap(fixed).get("LinearGradient") ?? "")).toBe(false);
  });

  test("v0_30_1 a multi-line tag is read whole", () => {
    // Every real call site spans lines, and a `>` inside a prop expression must not
    // end the tag early — that would silently stop finding the className.
    const multiline = [
      `import { Foo } from 'react-native-thing';`,
      `const X = () => (`,
      `  <Foo`,
      `    render={(a) => (a > 1 ? "x" : "y")}`,
      `    className="mb-2"`,
      `  />`,
      `);`,
    ].join("\n");
    expect(tagsWithClassName(multiline)).toEqual(["Foo"]);
  });

  // The three below are the false positives a first draft of this test actually
  // produced against this repo — all five of the app's lists and the rename dialog.
  // A checker that cries wolf gets deleted, so each one is pinned.

  test("v0_30_1 a className inside a render prop belongs to the nested tag", () => {
    const list = [
      `<FlatList`,
      `  data={rows}`,
      `  contentContainerStyle={{ gap: 12 }}`,
      `  renderItem={({ item }) => <View className="px-4">{item.t}</View>}`,
      `/>`,
    ].join("\n");
    // `View`, never `FlatList`. Reading it the other way is what flagged five
    // correct call sites.
    expect(tagsWithClassName(list)).toEqual(["View"]);
  });

  test("v0_30_1 an apostrophe in a comment does not swallow the file", () => {
    // `rename-title-dialog.tsx` has exactly this: a `//` note inside the attribute
    // list containing "the Stream's composer". Treated as a string quote, it ran on
    // past the tag and picked up the className of a `<View>` twenty lines below.
    const dialog = [
      `<BottomSheetTextInput`,
      `  // otherwise off-palette, same correction as the Stream's composer.`,
      `  cursorColor={c}`,
      `/>`,
      `<View className="mt-5" />`,
    ].join("\n");
    expect(tagsWithClassName(dialog)).toEqual(["View"]);
  });

  test("v0_30_1 contentContainerClassName is not className", () => {
    // `ScrollView` maps it to `contentContainerStyle` and it is used all over the
    // app; a substring match would flag every one of them.
    const scroller = `<ScrollView contentContainerClassName="px-4 pb-16" />`;
    expect(tagsWithClassName(scroller)).toEqual([]);
  });

  test("v0_30_1 a generic call site still shows its attributes", () => {
    // `app/(tabs)/vault/stream.tsx` renders `<FlatList<StreamRow<StreamEntry<StreamObject>>>`.
    // Stopping at the first `>` would hide every attribute that follows it.
    const generic = [
      `<FlatList<Row<Entry<Obj>>>`,
      `  data={rows}`,
      `  className="mx-4"`,
      `/>`,
    ].join("\n");
    expect(tagsWithClassName(generic)).toContain("FlatList");
  });
});
