#!/usr/bin/env bun
// Runs the whole automated test suite: Rust `cargo test --lib` (apps/desktop),
// TS `bun test` (apps/desktop/src), and TS `jest` (apps/mobile — v0.11's pure-logic-
// seam suite, see docs/records/KNOWN_ISSUES.md §v0.11 for what mobile testing does and doesn't
// cover). Every run updates docs/records/Errors_Test.md's "Last run" status line (so
// a clean run is visible without re-running); a run with failures also appends a
// dated entry per failure for later triage. Entry point is `bun run test` (bare
// `bun test`/`jest` bypass this and the error log).

import { existsSync, appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const ROOT = join(SCRIPT_DIR, "..");
const ERRORS_FILE = join(ROOT, "docs/records/Errors_Test.md");
const EXCERPT_LINES = 15;
const BUILD_FAILURE_TAIL_LINES = 30;

interface Failure {
  suite: "cargo" | "bun" | "jest";
  name: string;
  excerpt: string;
}

interface SuiteResult {
  output: string;
  failures: Failure[];
  passed: number;
  failed: number;
  exitCode: number;
}

function toText(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("utf-8");
}

/** `v<major>_<minor>_` (Rust fn names) or `v<major>_<minor> ` (TS test titles), plus
 * the v0.8.5 three-segment case (`v0_8_5_`) -> "v0.4" / "v0.8.5". */
function phaseOf(name: string): string {
  const m = name.match(/v(\d+)_(\d+)(?:_(5))?[_\s]/);
  if (!m) return "unphased";
  return m[3] ? `v${m[1]}.${m[2]}.${m[3]}` : `v${m[1]}.${m[2]}`;
}

function truncate(lines: string[], max: number): string {
  const nonBlank = lines.filter((l) => l.trim().length > 0);
  return nonBlank.slice(0, max).join("\n");
}

function runCargo(): SuiteResult {
  const manifest = join(ROOT, "apps/desktop/src-tauri/Cargo.toml");
  const proc = Bun.spawnSync(["cargo", "test", "--lib", "--manifest-path", manifest], {
    cwd: ROOT,
    stdout: "pipe",
    stderr: "pipe",
  });
  const output = toText(proc.stdout) + toText(proc.stderr);
  const failures: Failure[] = [];

  const summary = output.match(/test result: (?:ok|FAILED)\. (\d+) passed; (\d+) failed;/);
  const passed = summary ? Number(summary[1]) : 0;
  const failed = summary ? Number(summary[2]) : 0;

  const blockRe = /---- (\S+) stdout ----\n([\s\S]*?)(?=\n----|\nfailures:|\n\ntest result:|$)/g;
  let m: RegExpExecArray | null;
  while ((m = blockRe.exec(output))) {
    failures.push({ suite: "cargo", name: m[1], excerpt: truncate(m[2].split("\n"), EXCERPT_LINES) });
  }

  if (!summary && proc.exitCode !== 0) {
    // Compile/crash failure — no test even ran, so there's nothing to parse per-test.
    const tail = output.split("\n").slice(-BUILD_FAILURE_TAIL_LINES).join("\n");
    failures.push({ suite: "cargo", name: "[build]", excerpt: tail });
  }

  return { output, failures, passed, failed, exitCode: proc.exitCode ?? 1 };
}

function runBunTests(): SuiteResult {
  // Run from the repo root over all three dirs rather than `--cwd apps/desktop`:
  // packages/shared has its own bun tests now (oklch.ts, the palette's oklch->hex
  // converter) and `scripts` has the release-argument parser's, and both were
  // silently outside the suite otherwise. apps/mobile is deliberately excluded —
  // that's jest, run separately below. Keep this list equal to the root
  // `test:ts` script and to ci.yml's `bun test` step.
  //
  // `apps/desktop/src`, not `apps/desktop`: the visual specs under
  // `apps/desktop/tests/` import `@playwright/test` and are not bun tests. Bare
  // `bun test apps/desktop` sweeps them up and fails on the import, which reads as
  // the whole desktop suite being broken.
  const proc = Bun.spawnSync(["bun", "test", "apps/desktop/src", "packages/shared", "scripts"], {
    cwd: ROOT,
    stdout: "pipe",
    stderr: "pipe",
  });
  const output = toText(proc.stdout) + toText(proc.stderr);
  const failures: Failure[] = [];

  const passMatch = output.match(/(\d+) pass/);
  const failMatch = output.match(/(\d+) fail/);
  const passed = passMatch ? Number(passMatch[1]) : 0;
  const failed = failMatch ? Number(failMatch[1]) : 0;

  // bun test prints "(fail) <describe> > <test title>" with the error excerpt
  // (file:line + assertion diff) directly above it, per test.
  let buffer: string[] = [];
  for (const line of output.split("\n")) {
    const failLine = line.match(/^\(fail\) (?:.*? > )?(.+)$/);
    if (failLine) {
      failures.push({ suite: "bun", name: failLine[1].trim(), excerpt: truncate(buffer, EXCERPT_LINES) });
      buffer = [];
      continue;
    }
    if (/^\s*\d+ (pass|fail)\s*$/.test(line) || /^Ran \d+ tests/.test(line)) {
      buffer = []; // summary footer — not part of the next failure's excerpt
      continue;
    }
    buffer.push(line);
  }

  if (passed === 0 && failed === 0 && proc.exitCode !== 0) {
    const tail = output.split("\n").slice(-BUILD_FAILURE_TAIL_LINES).join("\n");
    failures.push({ suite: "bun", name: "[build]", excerpt: tail });
  }

  return { output, failures, passed, failed, exitCode: proc.exitCode ?? 1 };
}

interface JestAssertionResult {
  fullName: string;
  status: string;
  failureMessages: string[];
}
interface JestTestResult {
  assertionResults: JestAssertionResult[];
}
interface JestJsonOutput {
  numTotalTests: number;
  numPassedTests: number;
  numFailedTests: number;
  testResults: JestTestResult[];
}

/** v0.11: `apps/mobile`'s pure-logic-seam suite (no device/native runtime needed —
 * see docs/records/KNOWN_ISSUES.md §v0.11 for what mobile testing deliberately does NOT cover). */
function runMobileJest(): SuiteResult {
  const cwd = join(ROOT, "apps/mobile");
  const proc = Bun.spawnSync(["bunx", "jest", "--json", "--silent"], { cwd, stdout: "pipe", stderr: "pipe" });
  const stdout = toText(proc.stdout);
  const stderr = toText(proc.stderr);
  const failures: Failure[] = [];

  let parsed: JestJsonOutput | null = null;
  try {
    parsed = JSON.parse(stdout) as JestJsonOutput;
  } catch {
    // Config/crash error — jest never got far enough to emit JSON.
    const tail = stderr.split("\n").slice(-BUILD_FAILURE_TAIL_LINES).join("\n");
    return { output: stderr, failures: [{ suite: "jest", name: "[build]", excerpt: tail }], passed: 0, failed: 0, exitCode: proc.exitCode ?? 1 };
  }

  for (const file of parsed.testResults) {
    for (const t of file.assertionResults) {
      if (t.status === "failed") {
        failures.push({ suite: "jest", name: t.fullName, excerpt: truncate(t.failureMessages.join("\n").split("\n"), EXCERPT_LINES) });
      }
    }
  }

  const output = `${parsed.numPassedTests} passed, ${parsed.numFailedTests} failed (${parsed.numTotalTests} total)\n${stderr}`;
  return { output, failures, passed: parsed.numPassedTests, failed: parsed.numFailedTests, exitCode: proc.exitCode ?? 1 };
}

const LAST_RUN_RE = /^\*\*Last run:\*\* .*$/m;

function statusLine(cargo: SuiteResult, bunRes: SuiteResult, jestRes: SuiteResult): string {
  const totalFailed = cargo.failures.length + bunRes.failures.length + jestRes.failures.length;
  const totalPassed = cargo.passed + bunRes.passed + jestRes.passed;
  const stamp = new Date().toISOString();
  return `**Last run:** ${stamp} — ${totalPassed}/${totalPassed + totalFailed} passed, ${totalFailed} failed`;
}

/** Ensures the file exists and its "Last run" status line reflects this run —
 * every invocation, pass or fail. The run log below stays append-only: this
 * never touches past `## Run ...` entries. */
function upsertStatusLine(cargo: SuiteResult, bunRes: SuiteResult, jestRes: SuiteResult) {
  const line = statusLine(cargo, bunRes, jestRes);

  if (!existsSync(ERRORS_FILE)) {
    writeFileSync(
      ERRORS_FILE,
      [
        "# docs/records/Errors_Test.md",
        "",
        "Append-only log of automated test failures, written by `bun run test`",
        "(scripts/run-tests.ts). Newest run at the bottom. Tick a box once the failure",
        'is triaged (fixed, or filed in docs/records/KNOWN_ISSUES.md). Never rewrite past entries;',
        'add notes under "Triage:" instead. The line below is the only part this',
        "script overwrites — it always reflects the most recent run, pass or fail.",
        "",
        line,
        "",
        "---",
        "",
      ].join("\n"),
    );
    return;
  }

  const content = readFileSync(ERRORS_FILE, "utf-8");
  writeFileSync(ERRORS_FILE, LAST_RUN_RE.test(content) ? content.replace(LAST_RUN_RE, line) : content);
}

function appendErrorsLog(cargo: SuiteResult, bunRes: SuiteResult, jestRes: SuiteResult) {
  const allFailures = [...cargo.failures, ...bunRes.failures, ...jestRes.failures];
  if (allFailures.length === 0) return;

  const totalPassed = cargo.passed + bunRes.passed + jestRes.passed;
  const cargoTotal = cargo.passed + cargo.failed;
  const bunTotal = bunRes.passed + bunRes.failed;
  const jestTotal = jestRes.passed + jestRes.failed;
  const stamp = new Date().toISOString();

  let entry = `## Run ${stamp} — ${allFailures.length} failed / ${totalPassed} passed (cargo ${cargo.failed}/${cargoTotal}, bun ${bunRes.failed}/${bunTotal}, jest ${jestRes.failed}/${jestTotal})\n\n`;
  for (const f of allFailures) {
    entry += `- [ ] **[${phaseOf(f.name)}]** \`${f.name}\` (${f.suite})\n`;
    entry += `  - Error:\n    \`\`\`text\n`;
    entry += f.excerpt.split("\n").map((l) => `    ${l}`).join("\n");
    entry += `\n    \`\`\`\n`;
    entry += `  - Triage:\n\n`;
  }
  appendFileSync(ERRORS_FILE, entry);
}

console.log("Running cargo test --lib ...\n");
const cargo = runCargo();
console.log(cargo.output);

console.log("\nRunning bun test ...\n");
const bunRes = runBunTests();
console.log(bunRes.output);

console.log("\nRunning apps/mobile jest ...\n");
const jestRes = runMobileJest();
console.log(jestRes.output);

upsertStatusLine(cargo, bunRes, jestRes);
appendErrorsLog(cargo, bunRes, jestRes);

const totalFailed = cargo.failures.length + bunRes.failures.length + jestRes.failures.length;
console.log(
  `\nSummary: cargo ${cargo.passed} passed / ${cargo.failed} failed; bun ${bunRes.passed} passed / ${bunRes.failed} failed; jest ${jestRes.passed} passed / ${jestRes.failed} failed.`,
);
console.log(
  totalFailed > 0
    ? `${totalFailed} failure(s) appended to docs/records/Errors_Test.md`
    : "docs/records/Errors_Test.md status line updated (no failures to log).",
);

process.exit(cargo.exitCode !== 0 || bunRes.exitCode !== 0 || jestRes.exitCode !== 0 ? 1 : 0);
