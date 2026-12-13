// Asks `build-ui-fixture-apk.sh`, running in WSL, for a test APK of the invented Vault.
//
//   bun scripts/ui-fixture-request.ts round-3        this checkout as it stands, edits included
//   bun scripts/ui-fixture-request.ts before --main  origin/main plus only the fixture, so it
//                                                    shows main's real code and colours
//
// The build works from a throwaway commit that no branch points at, so nothing here commits
// to your branch or touches the stash. The APK lands in tmp/mobile-polish/out/<label>.apk.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const ROOT = join(import.meta.dir, "..");
const SHARED = join(ROOT, "tmp", "mobile-polish");

/** What `--main` adds to main: the fixture and the one file that switches it on. */
const FIXTURE_PATHS = ["apps/mobile/src/mock", "apps/mobile/src/app/_layout.tsx"];

const label = process.argv[2];
if (!label || !/^[\w.-]+$/.test(label)) {
  console.error("Usage: bun scripts/ui-fixture-request.ts <label> [--main]");
  process.exit(1);
}
const fromMain = process.argv.includes("--main");

const indexDir = mkdtempSync(join(tmpdir(), "ui-fixture-"));
const env = { ...process.env, GIT_INDEX_FILE: join(indexDir, "index") };

function git(args: string[], useIndex = true): string {
  const proc = Bun.spawnSync(["git", ...args], {
    cwd: ROOT,
    env: useIndex ? env : process.env,
    stdout: "pipe",
    stderr: "pipe",
  });
  if (proc.exitCode !== 0) {
    throw new Error(`git ${args.join(" ")}: ${proc.stderr.toString().trim()}`);
  }
  return proc.stdout.toString().trim();
}

try {
  git(["read-tree", fromMain ? "origin/main" : "HEAD"]);
  git(["add", "-A", "--", ...(fromMain ? FIXTURE_PATHS : ["."])]);
  const tree = git(["write-tree"]);
  const parent = fromMain ? "origin/main" : "HEAD";
  const commit = git(["commit-tree", tree, "-p", parent, "-m", `UI fixture build: ${label}`]);
  const ref = `refs/ui-build/${label}`;
  git(["update-ref", ref, commit], false);

  mkdirSync(join(SHARED, "requests"), { recursive: true });
  git(["bundle", "create", join(SHARED, "requests", `${label}.bundle`), ref], false);
  // Written last: the watcher starts as soon as this file exists.
  writeFileSync(join(SHARED, "requests", `${label}.request`), `${ref}\n`);
  console.log(`Requested ${label} from ${commit.slice(0, 7)}.`);
} finally {
  rmSync(indexDir, { recursive: true, force: true });
}
