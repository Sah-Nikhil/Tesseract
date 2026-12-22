// v0.37 (review of 2026-12-09, S1): every model and runtime file the apps download must answer
// an anonymous request before a release ships it.
//
// A pinned URL in a private Hugging Face repo answers 401 to anyone without a token, and a
// phone offered that model as its only pick retries three times and transcribes nothing. That
// rule lived only in WHATS_LEFT.md; the release preflight now checks it
// (`scripts/check-download-urls.ts`, step `downloads:check`). The checker takes `fetch` as a
// parameter, so the tests run it on a fake and never touch the network.

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { SPEECH_CANDIDATES } from "../../packages/shared/src/speech-setup";
import { QWEN3_TITLES } from "../../apps/mobile/src/ai/setup/artifacts";
import { ROOT } from "./release-utils";

/** The desktop's model registry: its live code only (the test module holds fake URLs). */
const DESKTOP_SLOTS = "apps/desktop/src-tauri/src/ai/slots.rs";
/** The shared download catalogs (the desktop's runtime archives, the baseline Whisper file, and
 *  any catalog added later, such as a Mac runtime): every `.json` in this folder is read. */
export const CATALOG_DIR = "packages/shared/ai-setup";

/** Every catalog file `catalogDownloadUrls` reads, sorted (review of 2026-12-10, N5). */
export function catalogJsonFiles(root: string = ROOT): string[] {
  return readdirSync(join(root, CATALOG_DIR))
    .filter((f) => f.endsWith(".json"))
    .sort()
    .map((f) => `${CATALOG_DIR}/${f}`);
}

/** The `url` fields of one catalog file. */
export function catalogFileUrls(rel: string, root: string = ROOT): string[] {
  const out: string[] = [];
  jsonUrls(JSON.parse(readFileSync(join(root, rel), "utf8")), out);
  return out;
}

function jsonUrls(value: unknown, out: string[]): void {
  if (Array.isArray(value)) {
    for (const v of value) jsonUrls(v, out);
  } else if (value && typeof value === "object") {
    for (const [k, v] of Object.entries(value)) {
      if (k === "url" && typeof v === "string") out.push(v);
      else jsonUrls(v, out);
    }
  }
}

/** The `url: "https://…"` fields of a Rust source file, above its test module. */
export function rustUrls(source: string): string[] {
  const testMod = source.search(/#\[cfg\(test\)\]\s*mod /);
  const live = testMod >= 0 ? source.slice(0, testMod) : source;
  return [...live.matchAll(/\burl:\s*"(https:\/\/[^"]+)"/g)].map((m) => m[1]);
}

/** Every download URL the phone and the desktop can fetch, deduplicated, in a stable order. */
export function catalogDownloadUrls(root: string = ROOT): string[] {
  const urls: string[] = [];
  for (const c of SPEECH_CANDIDATES) urls.push(c.artifact.url);
  urls.push(QWEN3_TITLES.url);
  for (const rel of catalogJsonFiles(root)) urls.push(...catalogFileUrls(rel, root));
  urls.push(...rustUrls(readFileSync(join(root, DESKTOP_SLOTS), "utf8")));
  return [...new Set(urls)];
}

export interface DownloadCheck {
  url: string;
  ok: boolean;
  /** The first response's status, or null when no answer came. */
  status: number | null;
  error?: string;
}

type FetchLike = (url: string, init: RequestInit) => Promise<Pick<Response, "status"> & { body?: Response["body"] }>;

/** 2xx, or a redirect (Hugging Face's `resolve/` answers 302 to its CDN). A 4xx (401 for a
 *  private repo, 404 for a moved file) or 5xx is a failure. */
export function answersAnonymously(status: number): boolean {
  return status >= 200 && status < 400;
}

/**
 * Asks once, with no credentials: `HEAD`, not following redirects (the first answer is the one
 * that says whether the file is public). A server that refuses `HEAD` (405, 501) is asked again
 * with a one-byte ranged `GET`.
 */
export async function checkAnonymousDownload(
  url: string,
  fetchImpl: FetchLike = fetch as unknown as FetchLike,
  timeoutMs = 15_000,
): Promise<DownloadCheck> {
  const ask = async (method: "HEAD" | "GET") => {
    const headers: Record<string, string> = method === "GET" ? { Range: "bytes=0-0" } : {};
    const res = await fetchImpl(url, {
      method,
      headers,
      redirect: "manual",
      credentials: "omit",
      signal: AbortSignal.timeout(timeoutMs) as RequestInit["signal"],
    });
    // A ranged GET may still start a body; never read it.
    try {
      await res.body?.cancel();
    } catch {
      // nothing to release
    }
    return res.status;
  };
  try {
    let status = await ask("HEAD");
    if (status === 405 || status === 501) status = await ask("GET");
    return { url, ok: answersAnonymously(status), status };
  } catch (e) {
    return { url, ok: false, status: null, error: e instanceof Error ? e.message : String(e) };
  }
}

export async function checkAllDownloads(urls: readonly string[], fetchImpl?: FetchLike): Promise<DownloadCheck[]> {
  return Promise.all(urls.map((u) => checkAnonymousDownload(u, fetchImpl)));
}

/** The check's full log: one line per URL checked, in order, then the verdict. The preflight
 *  prints it and keeps a copy, so a reader can count the lines against the total. */
export function downloadReport(results: readonly DownloadCheck[]): { lines: string[]; failed: number } {
  const lines = results.map((r) => `${r.ok ? "ok  " : "FAIL"} ${r.status ?? "-"} ${r.url}${r.error ? ` (${r.error})` : ""}`);
  const failed = results.filter((r) => !r.ok).length;
  lines.push("");
  lines.push(
    failed > 0
      ? `${failed} of ${results.length} download URLs did not answer anonymously. A private repo answers 401: ` +
          "make it public (or change the pin) before releasing."
      : `All ${results.length} download URLs answer anonymously (${results.length} lines above).`,
  );
  return { lines, failed };
}
