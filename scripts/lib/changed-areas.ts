/**
 * Which of the slower test suites a set of changed files can affect. Used by CI on pull requests
 * (`scripts/ci-changes.ts`) and by `bun run test --changed`. A file no rule names runs
 * everything, so a mistake here costs minutes and never skips a test silently.
 *
 * The bun tests are not listed: they read files from both apps and take under a minute, so they
 * always run.
 */
export interface Areas {
  /** `cargo test` and clippy. */
  rust: boolean;
  /** The Playwright tests of the desktop's screens. */
  screens: boolean;
  /** The phone app's typecheck, lint and jest. */
  phone: boolean;
}

const NONE: Areas = { rust: false, screens: false, phone: false };
const ALL: Areas = { rust: true, screens: true, phone: true };

const RULES: [RegExp, Areas][] = [
  // Compiled into the Rust tests with `include_bytes!`.
  [/^scripts\/lib\/fixtures\//, { ...NONE, rust: true }],
  [/^(docs|scripts|brand|releases)\//, NONE],
  [/^[^/]+\.md$/, NONE],
  [/^apps\/mobile\//, { ...NONE, phone: true }],
  [/^apps\/desktop\/src-tauri\//, { ...NONE, rust: true }],
  [/^apps\/desktop\/(src|tests|public)\//, { ...NONE, screens: true }],
];

export function changedAreas(files: string[]): Areas {
  const out = { ...NONE };
  for (const file of files) {
    const hit = RULES.find(([pattern]) => pattern.test(file))?.[1] ?? ALL;
    out.rust ||= hit.rust;
    out.screens ||= hit.screens;
    out.phone ||= hit.phone;
  }
  return out;
}
