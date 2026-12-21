// Release preflight step `downloads:check` (v0.37, review of 2026-12-09, S1): every model and
// runtime URL the apps download must answer an anonymous request (2xx or a redirect). Exits 1
// on any failure, naming the URL and its status. Needs the network; runs only in the release
// preflight, never in `bun run test` (whose tests use a fake fetch).

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { catalogDownloadUrls, catalogJsonFiles, checkAllDownloads, downloadReport } from "./lib/download-urls";
import { ROOT } from "./lib/release-utils";

// Review of 2026-12-10 (N5): every URL checked gets a line, and the whole log is also written to
// the gitignored `tmp/downloads-check.log`, so a copy taken from a scrolled terminal is not the
// only record.
const urls = catalogDownloadUrls();
const header = [`Checking ${urls.length} download URLs (catalogs: ${catalogJsonFiles().join(", ")}):`, ""];
const results = await checkAllDownloads(urls);
const { lines, failed } = downloadReport(results);
const log = [...header, ...lines];
try {
  mkdirSync(join(ROOT, "tmp"), { recursive: true });
  writeFileSync(join(ROOT, "tmp", "downloads-check.log"), `${log.join("\n")}\n`);
} catch {
  // the printed log below is the record
}
for (const line of log) (failed > 0 && line === log[log.length - 1] ? console.error : console.log)(line);
if (failed > 0) process.exit(1);
