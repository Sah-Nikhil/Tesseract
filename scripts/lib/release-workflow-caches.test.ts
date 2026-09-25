import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// v0.30.5: a static check over the release workflows, the same kind as
// `no-window-dialogs.test.ts`. Nothing can run a workflow locally, and both rules
// below fail silently on GitHub: nothing turns red, a release just gets slower or
// stops.
//
// 1. release.yml runs on tags, and GitHub scopes a cache to the ref that saved it.
//    A tag can read the default branch's caches but never another tag's, so a save
//    from release.yml warms nothing and spends the repo's 10 GB cache budget, where
//    it can evict the main-scoped entries that do warm a release. Before v0.30.5
//    every release built the APK from nothing for exactly this reason.
// 2. preflight's `ignore-checks` must name every check that can land on the commit
//    a release tags: this workflow's own jobs, and android-cache.yml's warm-up,
//    which runs on that same commit. A missing name makes preflight wait on it,
//    and a skipped, cancelled or failed one refuses the tag.

const WORKFLOWS = join(import.meta.dir, "..", "..", ".github", "workflows");
const ACTION = join(import.meta.dir, "..", "..", ".github", "actions", "android-apk", "action.yml");

/** Every YAML list item (`- …`) with the lines nested under it, in file order. */
function listItems(text: string): string[] {
  const items: string[] = [];
  let current: string[] | null = null;
  let indent = -1;
  for (const line of text.split("\n")) {
    const item = /^(\s*)- /.exec(line);
    const depth = line.length - line.trimStart().length;
    if (item) {
      if (current) items.push(current.join("\n"));
      current = [line];
      indent = item[1].length;
    } else if (current && (line.trim() === "" || depth > indent)) {
      current.push(line);
    } else if (current) {
      items.push(current.join("\n"));
      current = null;
    }
  }
  if (current) items.push(current.join("\n"));
  return items;
}

/** Job display names: `name:` at a job's own indent, not a step's. */
export function jobNames(workflow: string): string[] {
  return [...workflow.matchAll(/^ {4}name: (.+)$/gm)].map((m) => m[1].trim());
}

/** What a tag-triggered workflow saves. Empty means it only ever restores. */
export function findCacheSaves(workflow: string): string[] {
  const problems: string[] = [];
  for (const item of listItems(workflow)) {
    const first = item.split("\n")[0].trim();
    if (/uses: actions\/cache@/.test(item)) problems.push(`saves: ${first}`);
    if (/uses: Swatinem\/rust-cache@/.test(item) && !/^\s*save-if: false\s*$/m.test(item)) {
      problems.push(`rust-cache without save-if: false: ${first}`);
    }
    if (/uses: gradle\/actions\/setup-gradle@/.test(item)) problems.push(`setup-gradle saves on its own: ${first}`);
    if (/uses: \.\/\.github\/actions\/android-apk/.test(item) && !/save-caches: "false"/.test(item)) {
      problems.push(`android-apk without save-caches: "false": ${first}`);
    }
  }
  return problems;
}

/** Names that can land on a release commit but that preflight does not ignore, and entries that name no job. */
export function ignoreChecksDrift(release: string, others: string[]): { missing: string[]; stale: string[] } {
  const listed = /^\s*ignore-checks: (.+)$/m.exec(release)?.[1].split(",").map((s) => s.trim()) ?? [];
  const self = /^\s*running-workflow-name: (.+)$/m.exec(release)?.[1].trim();
  const expected = [...jobNames(release).filter((n) => n !== self), ...others.flatMap(jobNames)];
  return {
    missing: expected.filter((n) => !listed.includes(n)),
    stale: listed.filter((n) => !expected.includes(n)),
  };
}

const read = (path: string) => readFileSync(path, "utf-8");

describe("v0_30_5 release builds start warm", () => {
  test("release.yml restores caches and never saves one", () => {
    const release = read(join(WORKFLOWS, "release.yml"));
    expect(release).toContain("uses: ./.github/actions/android-apk");
    expect(findCacheSaves(release)).toEqual([]);
  });

  test("android-cache.yml is the one caller that saves, and only on main", () => {
    const warm = read(join(WORKFLOWS, "android-cache.yml"));
    expect(warm).toMatch(/branches: \[main\]/);
    expect(warm).not.toMatch(/tags:/);
    expect(warm).toMatch(/save-caches: "true"/);
  });

  test("the shared action saves only when asked to", () => {
    const action = read(ACTION);
    const saving = listItems(action).filter((i) => /uses: actions\/cache@/.test(i));
    expect(saving.length).toBeGreaterThan(0);
    for (const item of saving) expect(item).toMatch(/if: inputs\.save-caches == 'true'/);
    expect(action).toMatch(/cache-read-only: \$\{\{ inputs\.save-caches != 'true' \}\}/);
  });

  test("preflight ignores every check that lands on a release commit, and nothing else", () => {
    const release = read(join(WORKFLOWS, "release.yml"));
    const warm = read(join(WORKFLOWS, "android-cache.yml"));
    expect(jobNames(warm)).toEqual(["Warm the Android build caches"]);
    expect(ignoreChecksDrift(release, [warm])).toEqual({ missing: [], stale: [] });
    for (const name of [...jobNames(release), ...jobNames(warm)]) expect(name).not.toContain(",");
  });

  test("the checkers catch the shapes that shipped before v0.30.5", () => {
    const shipped = [
      "    steps:",
      "      - uses: Swatinem/rust-cache@v2",
      "        with:",
      "          shared-key: rust-desktop-mac",
      "      - uses: actions/cache@v6",
      "        with:",
      "          path: ~/.bun/install/cache",
      "      - uses: gradle/actions/setup-gradle@v4",
      "      - uses: actions/cache/restore@v6",
    ].join("\n");
    expect(findCacheSaves(shipped)).toEqual([
      "rust-cache without save-if: false: - uses: Swatinem/rust-cache@v2",
      "saves: - uses: actions/cache@v6",
      "setup-gradle saves on its own: - uses: gradle/actions/setup-gradle@v4",
    ]);

    const release = "    name: Build Android release APK\n          running-workflow-name: Verify\n          ignore-checks: Build Android release APK";
    const warm = "    name: Warm the Android build caches";
    expect(ignoreChecksDrift(release, [warm])).toEqual({ missing: ["Warm the Android build caches"], stale: [] });
  });
});
