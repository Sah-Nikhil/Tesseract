// v0.31.17: every list a tab screen reads from the phone's database is refreshed after a
// sync run and on tab focus (`apps/mobile/src/lib/local-refresh.ts`), unless it polls.
// Before, nothing refreshed Timeline, Notes or Browse while the app ran (2026-10-02 phone
// run). This reads the tab screens' query keys, so a new list added without joining
// `LOCAL_LIST_QUERY_KEYS` fails here instead of on a phone.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";

import { LOCAL_LIST_QUERY_KEYS } from "../../apps/mobile/src/lib/local-refresh";

const APP = join(import.meta.dir, "../../apps/mobile/src/app");
const SCREENS = ["(tabs)/index.tsx", "(tabs)/vault/tags.tsx", "(tabs)/vault/timeline.tsx", "(tabs)/vault/notes.tsx", "(tabs)/vault/index.tsx", "search.tsx"];

/** The first element of each query key a screen spells out: `queryKey: ['…'`, or a
 *  `…_QUERY_KEY = ['…'` constant (Notes). */
function keyHeads(file: string): string[] {
  const src = readFileSync(join(APP, file), "utf8");
  return [...src.matchAll(/(?:queryKey:|_QUERY_KEY\s*=)\s*\[\s*'([^']+)'/g)].map((m) => m[1]);
}

describe("v0_31_17 the tab screens' lists refresh", () => {
  const refreshed = new Set(LOCAL_LIST_QUERY_KEYS.map((k) => k[0]));

  for (const file of SCREENS) {
    test(`v0_31_17 every list in ${file} is refreshed`, () => {
      const heads = keyHeads(file);
      expect(heads.length).toBeGreaterThan(0);
      expect(heads.filter((h) => !refreshed.has(h))).toEqual([]);
    });
  }

  test("v0_31_17 the tab navigator refreshes after a sync run and on focus", () => {
    const layout = readFileSync(join(APP, "(tabs)/_layout.tsx"), "utf8");
    expect(layout).toMatch(/useRefreshAfterSync\(\)/);
    // v0.45.1: the sections refresh on focus, and the Vault through its own navigator, whose listener
    // fires for the section and for each view.
    expect(layout).toMatch(/focus: \(\) => \{\s*if \(route\.name !== 'vault'\) refreshLocalLists\(qc\);/);
    const vault = readFileSync(join(APP, "(tabs)/vault/_layout.tsx"), "utf8");
    expect(vault).toMatch(/screenListeners=\{\{\s*focus:\s*\(\)\s*=>\s*refreshLocalLists\(qc\)/);
  });
});

// v0.37.1 round 7 (review S5): Settings lists the learned spellings, which a sync can change (a
// spelling or a delete made on the desktop); the list must be read again after a run.
describe("v0_37_1 the learned spellings list refreshes after a sync", () => {
  test("v0_37_1 Settings' learned-spellings query is one the sync refreshes", () => {
    const settings = readFileSync(join(import.meta.dir, "../../apps/mobile/src/app/settings.tsx"), "utf8");
    expect(settings).toContain("queryKey: ['learned-spellings']");
    expect(LOCAL_LIST_QUERY_KEYS.map((k) => k.join('/'))).toContain("learned-spellings");
  });
});

