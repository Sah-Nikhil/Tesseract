// v0.45.2 — the chat-model benchmark stays in the lab. jest cannot load `labChatBenchmark.ts` or
// the Diagnostics screen (native modules), so this reads the lines that gate them, and runs the PC
// scorer as a person would.

import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { LAB_CHAT_MODELS, LAB_LLAMA_RN_VERSION } from "../../apps/mobile/src/ai/setup/labChatCatalog";
import { LAB_CHAT_FIXTURES_VERSION } from "../../apps/mobile/src/ai/setup/labChatFixtures";

const ROOT = join(import.meta.dir, "../..");
const MOBILE = join(ROOT, "apps/mobile/src");
const read = (p: string) => readFileSync(p, "utf8").replace(/\r\n/g, "\n");
const sources = (readdirSync(MOBILE, { recursive: true }) as string[])
  .map((p) => p.replaceAll("\\", "/"))
  .filter((p) => /\.tsx?$/.test(p) && !/\.test\.tsx?$/.test(p));
const benchmark = read(join(MOBILE, "ai/setup/labChatBenchmark.ts"));
const speech = read(join(MOBILE, "ai/setup/labBenchmark.ts"));
const diagnostics = read(join(MOBILE, "app/diagnostics.tsx"));

describe("v0_45_2 chat lab gating", () => {
  test("v0_45_2 only the lab's own files and Diagnostics import it, and the phone never grades itself", () => {
    const importers = (pattern: RegExp) => sources.filter((p) => pattern.test(read(join(MOBILE, p)))).sort();
    const outside = importers(/from '[^']*\/labChat\w*'/).filter((p) => !p.startsWith("ai/setup/labChat"));
    expect(outside).toEqual(["app/diagnostics.tsx"]);
    expect(importers(/from '[^']*\/labChatScore'/)).toEqual([]);
  });

  test("v0_45_2 no other source names a lab chat model", () => {
    const named = sources.filter((p) => /qwen3\.5/i.test(read(join(MOBILE, p)))).filter((p) => !p.startsWith("ai/setup/labChat"));
    expect(named).toEqual([]);
  });

  test("v0_45_2 the run and its screen both need a lab build: the bundle flag and the .test app id", () => {
    expect(/export async function runLabChatBenchmark\([\s\S]*?\{\n {2}if \(!isLabBuild\(\)\) throw/.test(benchmark)).toBe(true);
    const uses = diagnostics.match(/<LabChatGroup/g) ?? [];
    expect(uses).toHaveLength(1);
    expect(diagnostics.includes("{isLabBuild() ? <LabChatGroup")).toBe(true);
    const gate = /export function isLabBuild\(\): boolean \{([\s\S]*?)\n\}/.exec(speech)?.[1] ?? "";
    expect(gate.includes("if (process.env.EXPO_PUBLIC_TESSERACT_LAB !== '1') return false;")).toBe(true);
    expect(gate.includes("pkg.endsWith('.test')")).toBe(true);
  });

  test("v0_45_2 the queue is held before the first load and let go only at the very end", () => {
    const body = benchmark.slice(benchmark.indexOf("export async function runLabChatBenchmark"));
    const at = (needle: string) => {
      const i = body.indexOf(needle);
      expect(i).toBeGreaterThan(0);
      return i;
    };
    expect(at("holdPipeline();")).toBeLessThan(at("isPipelineRunning()"));
    expect(at("isPipelineRunning()")).toBeLessThan(at("initLlama("));
    expect(body.lastIndexOf("} finally {")).toBeLessThan(at("releasePipeline();"));
    expect(body.match(/releasePipeline\(\)/g)).toHaveLength(1);
  });

  test("v0_45_2 the two benchmarks share one lock", () => {
    for (const text of [benchmark, speech]) {
      expect(text.includes("claimLab()")).toBe(true);
      expect(/finally \{[\s\S]*?releaseLab\(\);\n {4}releasePipeline\(\);/.test(text)).toBe(true);
    }
  });

  test("v0_45_2 the recorded llama.rn version is the one the lockfile installs", () => {
    const locked = /"llama\.rn": \["llama\.rn@([\d.]+)"/.exec(read(join(ROOT, "bun.lock")))?.[1];
    expect(locked).toBe(LAB_LLAMA_RN_VERSION);
  });

  test("v0_45_2 the runbook names every model with its size, hash and link", () => {
    const runbook = read(join(ROOT, "docs/ops/chat-model-lab.md"));
    for (const m of LAB_CHAT_MODELS) {
      for (const needle of [m.id, m.filename, m.bytes.toLocaleString("en-US"), m.sha256, m.url]) {
        expect({ needle, there: runbook.includes(needle) }).toEqual({ needle, there: true });
      }
    }
  });
});

describe("v0_45_2 chat lab scorer", () => {
  const dir = mkdtempSync(join(tmpdir(), "chat-lab-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const score = (...args: string[]) => {
    const p = Bun.spawnSync([process.execPath, join(ROOT, "scripts/chat-model-lab.ts"), ...args]);
    return { code: p.exitCode, out: p.stdout.toString(), err: p.stderr.toString() };
  };
  const row = {
    modelId: "qwen3.5-2b-q4_k_m", task: "ask", id: "en-ferry", phase: "warm", pass: 1, sources: { S1: "ferry", S2: "lake-boat" },
    promptTokens: 1200, promptTokensEvaluated: 1200, promptMs: 20000, promptTokensPerSecond: 60, firstVisibleMs: 21000,
    tokensOut: 12, tokensPerSecond: 6, totalMs: 23000, thinkingLeaked: false, hitLimit: false,
    rssBytes: 1, peakRssBytes: 1, availMemBytes: 1, thermalStatus: 0, finishedAt: 1,
  };
  const file = (name: string, rows: unknown[]) => {
    const path = join(dir, name);
    const meta = { startedAt: 1, fixturesVersion: LAB_CHAT_FIXTURES_VERSION, options: { only: null, prompt: "full", repeat: 1 } };
    const model = { id: row.modelId, baseline: false, loadMs: 4000, rssBeforeLoadBytes: 0, peakReset: true, outcome: "stopped", thinkingOffInPrompt: true };
    writeFileSync(path, JSON.stringify({ meta, models: [model], rows }));
    return path;
  };

  test("v0_45_2 prints the verdict and the replies with a problem, all of them with --answers", () => {
    const path = file("a.json", [
      { ...row, raw: "It leaves at 08:15. [S2]" },
      { ...row, id: "en-guest", raw: "not found" },
    ]);
    const bad = score(path);
    expect(bad.code).toBe(0);
    expect(bad.out).toContain("qwen3.5-2b-q4_k_m: FAIL");
    expect(bad.out).toContain("en-ferry pass 1: missing 7:45 am; unsupported 8:15 am");
    expect(bad.out).not.toContain("en-guest");
    expect(score(path, "--answers").out).toContain("en-guest pass 1: ok");
  });

  test("v0_45_2 a file it cannot grade is an error, and so is an unknown option", () => {
    const broken = join(dir, "b.json");
    writeFileSync(broken, "{}");
    expect(score(broken)).toMatchObject({ code: 1 });
    expect(score(broken).err).toContain("not a chat lab results file");
    expect(score().code).toBe(1);
    expect(score(broken, "--anwsers").err).toContain("Usage");
  });
});
