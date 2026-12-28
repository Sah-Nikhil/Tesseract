// Grades the results of the phone's chat-model benchmark (`docs/ops/chat-model-lab.md`):
//
//   bun scripts/chat-model-lab.ts <chat-results-….json> [more files] [--answers]
//
// Reads the files and prints; writes nothing. `--answers` prints every reply, not only the ones
// with a problem: the rules cannot see a wrong claim made in words, so a pass needs a person to
// read them. Exit code 1 when a file cannot be graded, 0 otherwise, whatever the verdict.

import { readFileSync } from "node:fs";

import { formatReport, parseLabChatResults, reportResults } from "../apps/mobile/src/ai/setup/labChatScore";

const args = process.argv.slice(2);
const files = args.filter((a) => !a.startsWith("--"));
const unknown = args.filter((a) => a.startsWith("--") && a !== "--answers");

if (files.length === 0 || unknown.length > 0) {
  console.error("Usage: bun scripts/chat-model-lab.ts <chat-results-….json> [more files] [--answers]");
  process.exit(1);
}

for (const file of files) {
  try {
    const results = parseLabChatResults(readFileSync(file, "utf8"));
    console.log(`# ${file}\n${formatReport(results, reportResults(results), args.includes("--answers"))}\n`);
  } catch (e) {
    console.error(`${file}: ${e instanceof Error ? e.message : String(e)}`);
    process.exitCode = 1;
  }
}
