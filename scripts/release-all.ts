#!/usr/bin/env bun
// Runs preflight once, then builds both the desktop installer and the Android
// release APK, and prints the docs/plans/v1.0-polish.md §5.5 smoke-test checklist.
//
// Usage: bun run release [--allow-debug-signing]

import { ROOT, runInherit, preflight } from "./lib/release-utils";

const allowDebugSigning = process.argv.includes("--allow-debug-signing");

preflight(false);

console.log("\n=== Desktop ===\n");
const desktopCode = runInherit(["bun", "scripts/release-desktop.ts", "--skip-preflight"], ROOT);
if (desktopCode !== 0) process.exit(desktopCode);

console.log("\n=== Android ===\n");
const androidArgs = ["bun", "scripts/release-android.ts", "--skip-preflight", ...(allowDebugSigning ? ["--allow-debug-signing"] : [])];
const androidCode = runInherit(androidArgs, ROOT);
if (androidCode !== 0) process.exit(androidCode);

console.log(`
=== Smoke-test checklist (docs/plans/v1.0-polish.md §5.5) ===

Desktop installer:
  [ ] Vault-picker first run
  [ ] Asset-protocol scope
  [ ] llama-server download-to-app-data + spawn (Settings > Download all defaults)
  [ ] Migrations run clean on a fresh app-data dir
  [ ] Firewall prompt appears (axum local API server)

Android release APK:
  [ ] Sideload install (uninstall any dev-client build first — different signing cert)
  [ ] Desktop pairing / sync
  [ ] Model download + inference
  [ ] Voice memo pipeline end-to-end
`);
