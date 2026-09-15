#!/usr/bin/env bun
// Superseded by scripts/release.ts, which is the single entry point for both
// flows: `--local` (what this script did) and `--git <version>` (bump, push, tag).
//
// Kept as a forwarder rather than deleted because the old name is written down in
// docs/ops/releases-master.md, docs/ops/local_release.md and older ROADMAP sections, and a script
// that vanished would read as a broken doc rather than a renamed one.

import { ROOT, runInherit } from "./lib/release-utils";

const forwarded = process.argv.slice(2);
console.log("scripts/release-all.ts is now scripts/release.ts --local. Forwarding.\n");
process.exit(runInherit(["bun", "scripts/release.ts", "--local", ...forwarded], ROOT));
