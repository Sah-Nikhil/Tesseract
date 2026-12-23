#!/usr/bin/env bun
// Builds the Windows desktop installer (Tauri NSIS bundle, see tauri.conf.json's
// bundle.targets) and copies it into releases/v{version}/. See docs/ops/git-release.md for
// the full release flow.
//
// Usage: bun run release:desktop [--skip-preflight]

import { readFileSync, writeFileSync, existsSync, mkdirSync, copyFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { ROOT, runInherit, preflight, writeChecksum, loadSigningEnv, nsisBundleDir } from "./lib/release-utils";

const skipPreflight = process.argv.includes("--skip-preflight");

// v0.28.3: resolved and checked BEFORE the build, not discovered after it. Tauri emits
// "A public key has been found, but no private key" only once the bundle is already
// written, so an unsigned run costs a full compile before it says anything — and the
// secrets file is PowerShell, which only `local-release.ps1` ever read, so the one
// documented one-command path (`bun run release --local`) was the one that could not sign.
//
// `--unsigned` exists because an unsigned installer is perfectly good for a smoke test
// and useless as a release: with no `.sig` there is no `latest.json`, and so nothing an
// installed copy can ever update to (ADR-0018).
const unsigned = process.argv.includes("--unsigned");
const signing = loadSigningEnv();
if (!signing && !unsigned) {
  console.error(
    "\nNo updater signing key — this build could not be published.\n\n" +
      "  TAURI_SIGNING_PRIVATE_KEY is unset and scripts/release.secrets.ps1 did not supply one.\n" +
      "  Copy scripts/release.secrets.example.ps1, fill in $DesktopKeyPath and $DesktopKeyPassword,\n" +
      "  or export the variable yourself.\n\n" +
      "  Pass --unsigned to build anyway (installable, but no .sig and no latest.json).\n",
  );
  process.exit(1);
}

preflight(skipPreflight);

// v0.40: the Hindi speech engine, before the bundle that carries it (`resources/bin/`). It compiles
// two programs, which takes about four minutes, and removes the old ones first, so a failure can
// neither ship an old engine nor ship without one.
console.log("\nBuilding the Hindi speech engine (bun scripts/build-speech-server.ts)...");
const engineCode = runInherit(["bun", "scripts/build-speech-server.ts"], ROOT);
if (engineCode !== 0) {
  console.error(`the speech engine's build failed (exit ${engineCode}); no installer was built`);
  process.exit(engineCode);
}

console.log(
  "\nBuilding desktop installer (bun --cwd apps/desktop run tauri build --config src-tauri/tauri.bundle.conf.json)...",
);
console.log("Note: first build fetches onnxruntime binaries at build time (ort crate) — needs network.\n");
if (!signing) console.log("Signing key: none (--unsigned) — no .sig will be produced.\n");

// v0.36.1 (ADR-0056): the bundle config runs scripts/third-party-notices.ts first and
// ships THIRD_PARTY_NOTICES.txt/.json with the installer. A bare `tauri build` would ship
// libopus without its BSD-3 notice.
const buildCode = runInherit(
  ["bun", "--cwd=apps/desktop", "run", "tauri", "build", "--config", "src-tauri/tauri.bundle.conf.json"],
  ROOT,
  signing ?? undefined,
);
if (buildCode !== 0) {
  console.error(`tauri build failed (exit ${buildCode})`);
  process.exit(buildCode);
}

const tauriConf = JSON.parse(readFileSync(join(ROOT, "apps/desktop/src-tauri/tauri.conf.json"), "utf-8"));
const version = tauriConf.version as string;

const nsisDir = nsisBundleDir();
// Match this build's version explicitly: the bundle dir accumulates every release
// ever built locally, and a bare "exactly one *-setup.exe" check both fails on the
// second local release and could copy an older installer if it sorted first.
const installerName = `Tesseract_${version}_x64-setup.exe`;
const installers = readdirSync(nsisDir).filter((f) => f === installerName);
if (installers.length !== 1) {
  const found = readdirSync(nsisDir).filter((f) => f.endsWith("-setup.exe"));
  console.error(`Expected ${installerName} in ${nsisDir}, found: ${found.join(", ") || "(none)"}`);
  process.exit(1);
}

const releaseDir = join(ROOT, "releases", `v${version}`);
mkdirSync(releaseDir, { recursive: true });
const destName = `Tesseract_${version}_x64-setup.exe`;
const dest = join(releaseDir, destName);
copyFileSync(join(nsisDir, installers[0]), dest);

// Written beside the installer, not only printed — the same SHA256SUMS.txt
// release.yml publishes on a tag, so a locally-built installer and a CI-built one
// are verified the same way (`sha256sum -c SHA256SUMS.txt`). Not a reproducibility
// check: Rust release builds are not bit-identical, so a rebuild hashes
// differently and that is expected.
const hash = writeChecksum(dest, join(releaseDir, "SHA256SUMS.txt"), destName);
console.log(`\nDesktop installer ready: releases/v${version}/${destName}`);
console.log(`SHA-256: ${hash}`);
console.log(`  recorded in releases/v${version}/SHA256SUMS.txt`);

// v0.28.3: the `.sig` and `latest.json`, which this script never produced for a reason
// that has now gone away — it could not sign, so there was never a signature to copy,
// and `docs/ops/local_release.md` §2 says exactly that in a heading ("Grab the signature
// file — `release:desktop` does not copy it"). With signing wired in, the omission became
// the visible gap instead: a signed build landing in `releases/` as a bare .exe, beside a
// v0.11.0 folder holding the full set.
//
// **Without latest.json nothing can update.** The installer on its own is a manual
// download; latest.json is the whole updater contract (ADR-0018). The shape mirrors
// local-release.ps1's exactly — same fields, same URL pattern — because the two write
// the same file for the same consumer, and a third spelling of it would be a third thing
// to keep in step.
const sigName = `${destName}.sig`;
const sigSrc = join(nsisDir, sigName);
if (signing && existsSync(sigSrc)) {
  copyFileSync(sigSrc, join(releaseDir, sigName));
  const manifest = {
    version,
    pub_date: new Date().toISOString().replace(/\.\d{3}Z$/, "Z"),
    platforms: {
      "windows-x86_64": {
        signature: readFileSync(sigSrc, "utf-8").trim(),
        url: `https://github.com/Sah-Nikhil/tesseract/releases/download/v${version}/${destName}`,
      },
    },
  };
  writeFileSync(join(releaseDir, "latest.json"), `${JSON.stringify(manifest, null, 2)}
`);
  console.log(`  signature + latest.json written (updater manifest, ADR-0018)`);
} else if (!signing) {
  console.log(`  no .sig and no latest.json — this was an --unsigned build`);
} else {
  console.error(`
Expected ${sigName} in ${nsisDir}, but it is not there.`);
  console.error(`The build was signed, so this is a bug rather than a missing key.`);
  process.exit(1);
}
