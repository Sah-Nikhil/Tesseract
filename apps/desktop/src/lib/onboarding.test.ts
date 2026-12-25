import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { MARK_INNER, MARK_MIDDLE, MARK_OUTER, MARK_WEB, MEMO_CLEANUP_OPTIONS } from "@tesseract/shared";

import { grown, LOGO_LINES, TWO_CUBES } from "../components/onboarding/logoLines";
import { findSamples, GRAPH, GRAPH_MEMO, graphPoint, MEMO_AT, MEMO_CLEAN, MEMO_HEARD, splitMatches } from "../components/onboarding/tour/sample";
import type { ExistingVault, SettingsPatch } from "./api";
import { aiDirArgument, aiFolder, answer, canDownload, DEFAULT_ANSWERS, effective, lacksRoom, runSetup, settingsFor, type Answers, type SetupWork } from "./onboarding";

const VAULT = "D:\\My Vault";
const APP = "C:\\Users\\you\\AppData\\Roaming\\tesseract";
const HINDI: ExistingVault = { aiDir: "E:\\models", speechLanguages: ["hi"], memoCleanup: "accurate", keepRunning: true };

describe("v0_43 first run on a new Vault", () => {
  test("v0_43 the AI models go inside the Vault unless another place is picked", () => {
    expect(aiDirArgument(DEFAULT_ANSWERS, VAULT, null, APP)).toBe("D:\\My Vault\\ai");
    expect(aiFolder(DEFAULT_ANSWERS, "/Users/me/Vault/", APP)).toBe("/Users/me/Vault/ai");
    const app = answer(DEFAULT_ANSWERS, "aiFolder", { aiPlace: "app" });
    expect(aiDirArgument(app, VAULT, null, APP)).toBeNull();
    expect(aiFolder(app, VAULT, APP)).toBe(APP);
    const own = answer(DEFAULT_ANSWERS, "aiFolder", { aiPlace: "own", ownAiDir: "F:\\ai" });
    expect(aiDirArgument(own, VAULT, null, APP)).toBe("F:\\ai");
  });

  test("v0_43 every choice is saved, also the ones left as they were", () => {
    expect(settingsFor(DEFAULT_ANSWERS, null, true)).toEqual({
      speechLanguages: ["en"],
      memoCleanup: "balanced",
      closeToTray: false,
      startMinimized: false,
      closeToTrayPromptShown: true,
    });
    expect(settingsFor(DEFAULT_ANSWERS, null, false)).toEqual({ speechLanguages: ["en"], memoCleanup: "balanced" });
  });
});

describe("v0_43 first run on a folder that already is a Vault", () => {
  test("v0_43 what nobody answered is left alone, and shown as the Vault has it", () => {
    expect(aiDirArgument(DEFAULT_ANSWERS, VAULT, HINDI, APP)).toBeNull();
    expect(settingsFor(DEFAULT_ANSWERS, HINDI, true)).toEqual({ closeToTrayPromptShown: true });
    const shown = effective(DEFAULT_ANSWERS, VAULT, HINDI);
    expect(shown).toMatchObject({ languages: ["hi"], level: "accurate", keepRunning: true, aiPlace: "own", ownAiDir: "E:\\models" });
    expect(aiFolder(shown, VAULT, APP)).toBe("E:\\models");
  });

  test("v0_43 its own ai folder is recognised however the path is written", () => {
    const at = (aiDir: string | null) => effective(DEFAULT_ANSWERS, VAULT, { ...HINDI, aiDir }).aiPlace;
    expect(at("d:/my vault/ai/")).toBe("vault");
    expect(at("D:\\My Vault\\ai2")).toBe("own");
    expect(at(null)).toBe("app");
  });

  test("v0_43 an answer replaces what the Vault has, and only that one", () => {
    const a = answer(DEFAULT_ANSWERS, "level", { level: "fast" });
    expect(settingsFor(a, HINDI, true)).toEqual({ memoCleanup: "fast", closeToTrayPromptShown: true });
    expect(effective(a, VAULT, HINDI)).toMatchObject({ level: "fast", languages: ["hi"] });
    // "App data folder" has to be named: null means "keep the Vault's own" to `choose_vault`.
    const app = answer(DEFAULT_ANSWERS, "aiFolder", { aiPlace: "app" });
    expect(aiDirArgument(app, VAULT, HINDI, APP)).toBe(APP);
  });
});

describe("v0_43 the order setup works in", () => {
  const run = async (fail: string[], answers: Answers, existing: ExistingVault | null = null, atLogin = false) => {
    const did: string[] = [];
    const aiDirs: (string | null)[] = [];
    const views: unknown[] = [];
    const step = (name: string) => (...args: unknown[]) => {
      did.push(name + (name === "save" ? `:${Object.keys(args[0] as SettingsPatch).length}` : ""));
      if (name === "vault") {
        aiDirs.push(args[1] as string | null);
        views.push(args[2]);
      }
      return fail.includes(name) ? Promise.reject(new Error(name)) : Promise.resolve();
    };
    const work: SetupWork = {
      autostart: { isEnabled: () => Promise.resolve(atLogin), enable: step("autostart"), disable: step("no autostart") },
      inspectVault: () => (fail.includes("look") ? Promise.reject(new Error("look")) : Promise.resolve(existing)),
      chooseVault: step("vault"),
      saveSettings: step("save"),
      startDownload: step("download"),
    };
    return { result: await runSetup(work, answers, VAULT, APP, true), did, aiDirs, views };
  };
  const keep = answer(DEFAULT_ANSWERS, "keepRunning", { keepRunning: true });

  test("v0_43 the download comes after the languages are saved", async () => {
    const { result, did } = await run([], keep);
    expect(result).toEqual({ ok: true, problems: [] });
    expect(did).toEqual(["autostart", "vault", "save:5", "download"]);
    expect((await run([], { ...DEFAULT_ANSWERS, download: false })).did).toEqual(["vault", "save:5"]);
  });

  test("v0_43 a failure before the Vault exists stops, one after it does not", async () => {
    const autostart = await run(["autostart"], keep);
    expect(autostart.did).toEqual(["autostart"]);
    expect(autostart.result.ok || autostart.result.error).toContain("Turn the switch off");
    const vault = await run(["vault"], keep);
    expect(vault.did).toEqual(["autostart", "vault", "no autostart"]);
    expect(vault.result.ok || vault.result.error).toContain(VAULT);
    const after = await run(["download"], keep);
    expect(after.did).toEqual(["autostart", "vault", "save:5", "download"]);
    expect(after.result.ok && after.result.problems.length).toBe(1);
  });

  test("v0_43_1 the view goes along with the Vault, for an existing one too", async () => {
    expect((await run([], { ...DEFAULT_ANSWERS, mainView: "graph" })).views).toEqual(["graph"]);
    expect((await run([], { ...DEFAULT_ANSWERS, mainView: "inbox" }, HINDI)).views).toEqual(["inbox"]);
  });

  test("v0_43 nothing is downloaded for languages that were not saved", async () => {
    const { result, did } = await run(["save"], DEFAULT_ANSWERS);
    expect(did).toEqual(["vault", "save:5"]);
    expect(result.ok && result.problems.length).toBe(1);
  });

  test("v0_43 a folder that turns out to be a Vault keeps its settings, and one that can't be read is left alone", async () => {
    const late = await run([], DEFAULT_ANSWERS, HINDI);
    expect(late.did).toEqual(["vault", "save:1", "download"]);
    expect(late.aiDirs).toEqual([null]);
    const unread = await run(["look"], keep);
    expect(unread.did).toEqual([]);
    expect(unread.result.ok).toBe(false);
  });

  test("v0_43 starting at login follows the switch, both ways", async () => {
    const off = answer(DEFAULT_ANSWERS, "keepRunning", { keepRunning: false });
    expect((await run([], off, HINDI, true)).did[0]).toBe("no autostart");
    expect((await run([], off, HINDI, false)).did[0]).toBe("vault");
    // On already: not touched, and not undone when the Vault can't be made.
    expect((await run(["vault"], keep, null, true)).did).toEqual(["vault"]);
    // Nobody answered: not the page's to change.
    expect((await run([], DEFAULT_ANSWERS, HINDI, true)).did[0]).toBe("vault");
    // Failing to turn it off does not keep anyone out.
    const stuck = await run(["no autostart"], off, null, true);
    expect(stuck.result.ok && stuck.result.problems.length).toBe(1);
  });

  test("v0_43 a download is offered until everything is installed", () => {
    const e = { pending: true, remainingBytes: 0, neededBytes: 5, freeBytes: 9 };
    expect(canDownload(e)).toBe(true); // downloaded, not installed
    expect(canDownload({ ...e, pending: false })).toBe(false);
    expect([canDownload("loading"), canDownload("unknown"), canDownload(null)]).toEqual([true, true, false]);
    expect([lacksRoom(e), lacksRoom({ ...e, freeBytes: 4 }), lacksRoom({ ...e, freeBytes: null }), lacksRoom("loading")]).toEqual([false, true, false, false]);
  });
});

describe("v0_43 the logo builds itself", () => {
  const ends = (x: number, y: number, x2: number, y2: number) => [`${x},${y}`, `${x2},${y2}`].sort().join(" ");

  test("v0_43 it is every line of the generated mark, once", () => {
    const mark = [MARK_INNER, MARK_MIDDLE, MARK_OUTER, MARK_WEB].flatMap((d) =>
      [...d.matchAll(/M([-\d.]+),([-\d.]+) L([-\d.]+),([-\d.]+)/g)].map((m) => ends(+m[1], +m[2], +m[3], +m[4])),
    );
    expect(LOGO_LINES.map((l) => ends(l.x1, l.y1, l.x2, l.y2)).sort()).toEqual(mark.sort());
  });

  test("v0_43 from the small cube alone, by three lines, to all of it", () => {
    const there = (p: number) => LOGO_LINES.filter((l) => grown(l, p) > 0);
    expect(there(0).every((l) => l.cube)).toBe(true);
    expect(there(0)).toHaveLength(9);
    const first = there(0.15).filter((l) => !l.cube);
    expect(first.map((l) => [Math.sign(l.x1), Math.sign(l.y1)])).toEqual([[0, -1], [1, 1], [-1, 1]]);
    // Two whole cubes and the three lines between them.
    expect(there(TWO_CUBES)).toHaveLength(9 + 9 + 3);
    expect(LOGO_LINES.every((l) => grown(l, 1) === 1)).toBe(true);
  });
});

describe("v0_43 the sample", () => {
  test("v0_43 each level's memo is the same recording", () => {
    const plain = (s: string) => s.toLowerCase().replace(/[^\p{L}\s]/gu, "").trim();
    const kept = (level: keyof typeof MEMO_AT) => MEMO_AT[level].split(" ").filter((w) => w[0] !== "-").map((w) => w.replace(/^\+/, "")).join(" ");
    expect(Object.keys(MEMO_AT)).toEqual(MEMO_CLEANUP_OPTIONS.map((o) => o.value));
    expect(plain(kept("balanced"))).toBe(MEMO_HEARD);
    expect(kept("accurate")).toBe(MEMO_CLEAN);
    // Struck and kept words together are what was said.
    expect(plain(MEMO_AT.accurate.replace(/[+-]/g, ""))).toBe(MEMO_HEARD);
  });

  test("v0_43 search finds words that are only inside", () => {
    expect(findSamples("beach house").map((f) => f.object.id)).toEqual(["memo", "keys"]);
    expect(findSamples("thursday").map((f) => f.object.id)).toEqual(["memo"]);
    expect(findSamples("  ")).toEqual([]);
    expect(splitMatches("The beach house.", "BEACH (house")).toEqual(["The ", "beach", " ", "house", "."]);
    expect(splitMatches("as is", "a")).toEqual(["as is"]);
  });

  test("v0_43_1 the sample Graph is whole", () => {
    const ids = GRAPH.objects.map((o) => o.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const r of GRAPH.relationships) expect(ids.includes(r.fromObjectId) && ids.includes(r.toObjectId)).toBe(true);
    expect(graphPoint(GRAPH_MEMO)).toEqual({ name: "Goa trip: night train and beach house", links: 4 });
    expect([graphPoint("collection:c1"), graphPoint("inbox")]).toEqual([
      { name: "Recipes", links: null },
      { name: "Inbox", links: null },
    ]);
  });

  test("v0_43 the tour cannot reach the Vault", () => {
    const dir = join(import.meta.dir, "../components/onboarding/tour");
    const files = readdirSync(dir);
    expect(files.length).toBeGreaterThan(5);
    for (const f of files) {
      expect(readFileSync(join(dir, f), "utf-8")).not.toMatch(/lib\/(?:api|queries)"|@tauri-apps|\binvoke\b/);
    }
  });
});
