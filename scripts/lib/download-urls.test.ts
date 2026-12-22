// v0.37 (review of 2026-12-09, S1) — the release preflight asks every download URL for an
// anonymous answer. The checker runs here on a fake `fetch` (no network in tests); the real
// requests happen only in `bun run downloads:check`, a release preflight step.

import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { SPEECH_CANDIDATES } from "../../packages/shared/src/speech-setup";
import { QWEN3_TITLES } from "../../apps/mobile/src/ai/setup/artifacts";
import {
  answersAnonymously,
  catalogDownloadUrls,
  catalogFileUrls,
  catalogJsonFiles,
  downloadReport,
  checkAllDownloads,
  checkAnonymousDownload,
  rustUrls,
} from "./download-urls";
import { PREFLIGHT_STEPS, ROOT } from "./release-utils";

type Call = { url: string; init: RequestInit };

/** A fake fetch answering from a table of `METHOD url` → status (or an Error to throw). */
function fakeFetch(table: Record<string, number | Error>, calls: Call[] = []) {
  return async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    const answer = table[`${init.method} ${url}`];
    if (answer instanceof Error) throw answer;
    if (answer === undefined) throw new Error(`unexpected ${init.method} ${url}`);
    return { status: answer, body: null };
  };
}

describe("v0_37 every download URL answers anonymously before a release (review S1)", () => {
  test("v0_37 2xx and redirects pass; 401, 403, 404, 5xx and no answer fail", async () => {
    expect([200, 206, 302, 307].every(answersAnonymously)).toBe(true);
    expect([401, 403, 404, 410, 500, 503].some(answersAnonymously)).toBe(false);
    const f = fakeFetch({
      "HEAD https://hf/public": 302,
      "HEAD https://hf/private": 401,
      "HEAD https://hf/gone": 404,
      "HEAD https://hf/down": new Error("ECONNRESET"),
    });
    const results = await checkAllDownloads(
      ["https://hf/public", "https://hf/private", "https://hf/gone", "https://hf/down"],
      f,
    );
    expect(results.map((r) => [r.ok, r.status])).toEqual([
      [true, 302],
      [false, 401],
      [false, 404],
      [false, null],
    ]);
    expect(results[3].error).toBe("ECONNRESET");
  });

  test("v0_37 HEAD without credentials or redirects; a server refusing HEAD gets a one-byte GET", async () => {
    const calls: Call[] = [];
    const f = fakeFetch({ "HEAD https://gh/zip": 405, "GET https://gh/zip": 206 }, calls);
    expect(await checkAnonymousDownload("https://gh/zip", f)).toEqual({ url: "https://gh/zip", ok: true, status: 206 });
    expect(calls.map((c) => c.init.method)).toEqual(["HEAD", "GET"]);
    for (const c of calls) {
      expect(c.init.redirect).toBe("manual");
      expect(c.init.credentials).toBe("omit");
      expect(Object.keys((c.init.headers ?? {}) as Record<string, string>).map((k) => k.toLowerCase())).not.toContain(
        "authorization",
      );
    }
    expect((calls[1].init.headers as Record<string, string>).Range).toBe("bytes=0-0");
  });

  test("v0_37 the list covers every phone and desktop download, including SraVaani's pin", () => {
    const urls = catalogDownloadUrls();
    for (const c of SPEECH_CANDIDATES) expect(urls).toContain(c.artifact.url);
    expect(urls).toContain(QWEN3_TITLES.url);
    expect(urls.some((u) => u.includes("/V3SPER/sravaani-1.0-gguf/resolve/"))).toBe(true);
    expect(urls.some((u) => u.includes("/releases/download/b11247/"))).toBe(true); // desktop runtime JSON
    expect(urls.some((u) => u.includes("embeddinggemma-300m-GGUF"))).toBe(true); // desktop slots.rs
    expect(urls.every((u) => u.startsWith("https://"))).toBe(true);
    expect(new Set(urls).size).toBe(urls.length);
    // A test module's fake URL is never asked for.
    expect(rustUrls('url: "https://a/b",\n#[cfg(test)]\nmod tests { url: "https://fake" }')).toEqual(["https://a/b"]);
  });

  test("v0_37 the release preflight runs the check, before the tests", () => {
    expect(PREFLIGHT_STEPS).toContain("downloads:check");
    expect(PREFLIGHT_STEPS.indexOf("downloads:check")).toBeLessThan(PREFLIGHT_STEPS.indexOf("test"));
    const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as { scripts: Record<string, string> };
    expect(pkg.scripts["downloads:check"]).toBe("bun scripts/check-download-urls.ts");
    const script = readFileSync(join(ROOT, "scripts", "check-download-urls.ts"), "utf8");
    expect(script.includes("process.exit(1)")).toBe(true);
    // Never part of `bun run test`: the suite stays offline.
    expect(pkg.scripts.test).not.toContain("downloads");
  });
});

describe("v0_37 the check reads every catalog file and logs every URL (review 2026-12-10, N5)", () => {
  // Listed here independently of the module, so a fixed list that misses a file fails.
  const onDisk = readdirSync(join(ROOT, "packages/shared/ai-setup"))
    .filter((f) => f.endsWith(".json"))
    .sort();

  test("v0_37 every .json in packages/shared/ai-setup is read and contributes its URLs", () => {
    expect(onDisk.length).toBeGreaterThan(0);
    expect(catalogJsonFiles()).toEqual(onDisk.map((f) => `packages/shared/ai-setup/${f}`));
    const urls = catalogDownloadUrls();
    for (const f of onDisk) {
      const own = catalogFileUrls(`packages/shared/ai-setup/${f}`);
      expect(own.length).toBeGreaterThan(0);
      for (const u of own) expect(urls).toContain(u);
    }
  });

  test("v0_37 the report has one line per URL checked, then the verdict naming the total", () => {
    const urls = catalogDownloadUrls();
    const ok = downloadReport(urls.map((url) => ({ url, ok: true, status: 302 })));
    expect(ok.failed).toBe(0);
    expect(ok.lines.filter((l) => l.startsWith("ok  ")).map((l) => l.split(" ").pop())).toEqual(urls);
    expect(ok.lines[ok.lines.length - 1]).toBe(`All ${urls.length} download URLs answer anonymously (${urls.length} lines above).`);
    const bad = downloadReport([
      { url: "https://a/x", ok: false, status: 401 },
      { url: "https://a/y", ok: true, status: 200 },
    ]);
    expect(bad.failed).toBe(1);
    expect(bad.lines.slice(0, 2)).toEqual(["FAIL 401 https://a/x", "ok   200 https://a/y"]);
    expect(bad.lines[bad.lines.length - 1]).toContain("1 of 2 download URLs did not answer anonymously");
  });
});
