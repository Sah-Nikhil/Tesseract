#!/usr/bin/env bun
/**
 * v0.36.1 (ADR-0056): write `THIRD_PARTY_NOTICES.txt`, the licence and notice text of
 * every third-party component the desktop installer distributes. MIT wants its notice in
 * all copies, Apache-2.0 §4 the licence plus any NOTICE file, BSD-3-Clause (libopus) its
 * notice with every binary. `THIRD_PARTY_NOTICES.json` carries the same components for
 * Settings → About → Third-party licences.
 *
 * Shipped means compiled in: crates on normal edges from the `desktop` crate for the
 * target triple, C libraries those crates build from bundled source (libopus) or link
 * from a prebuilt download (ONNX Runtime, with pinned texts), the Hindi speech engine the
 * Windows installer carries as programs of its own (`ENGINE_PARTS`, v0.40), and JS reached
 * through `@tesseract/desktop`'s production dependencies. Dev and build edges are skipped.
 *
 * Output is generated and gitignored. `tauri.bundle.conf.json` runs this before every
 * bundled `tauri build` and ships both files as resources; the base `tauri.conf.json`
 * never mentions them, because a missing resource fails every cargo build, clippy and
 * test run. Usage: `bun run notices`.
 */

import { writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import {
  BUNDLED_DATA,
  BUNDLED_FONTS,
  BUNDLED_PROGRAMS,
  BUNDLED_SOURCES,
  PREBUILT_LIBRARIES,
  bundledData,
  bundledFonts,
  bundledJs,
  bundledPrograms,
  bundledSources,
  engineFor,
  modelNotices,
  unexpectedBinaries,
  unlistedFonts,
  canonicalTexts,
  catalogue,
  licenceFiles,
  prebuiltLibraries,
  render,
  shippedCrates,
  upstreamLicenceFiles,
  type CargoMetadata,
  type Component,
} from "./lib/third-party-notices";
import { missingEngineExes } from "./lib/engine-build";
import { MODEL_NOTICES } from "../packages/shared/src/model-notices";
import { WORD_LIST_NOTICES } from "../packages/shared/src/word-list-notices";

const ROOT = resolve(import.meta.dir, "..");
const MANIFEST = join(ROOT, "apps/desktop/src-tauri/Cargo.toml");
const APP = join(ROOT, "apps/desktop");
const OUT = join(ROOT, "apps/desktop/src-tauri/THIRD_PARTY_NOTICES.txt");
/** Read by `notices.rs` when the licence list opens. Never parsed from the text file. */
const OUT_JSON = join(ROOT, "apps/desktop/src-tauri/THIRD_PARTY_NOTICES.json");
const LICENCES = join(import.meta.dir, "licences");
/** Tauri sets this for `beforeBuildCommand`; a bare run means the Windows installer. */
const TARGET = process.env.TAURI_ENV_TARGET_TRIPLE || "x86_64-pc-windows-msvc";
/** Inside a bundled `tauri build`, not a bare `bun run notices`. */
const BUNDLING = !!process.env.TAURI_ENV_TARGET_TRIPLE;

/** The crate whose binary ships (`apps/desktop/src-tauri`'s package name). */
const SHIPPED_ROOTS = ["desktop"];
/**
 * Production dependencies that only run inside Vite. Their output ships, they do not.
 * `tailwindcss` stays listed: its preflight CSS is copied into the bundle.
 */
const BUILD_ONLY = new Set(["@tailwindcss/vite"]);

function cargoComponents(): Component[] {
  const proc = Bun.spawnSync([
    "cargo",
    "metadata",
    "--format-version",
    "1",
    "--locked",
    "--filter-platform",
    TARGET,
    "--manifest-path",
    MANIFEST,
  ]);
  if (proc.exitCode !== 0) throw new Error(`cargo metadata failed:\n${proc.stderr.toString()}`);
  const meta = JSON.parse(proc.stdout.toString()) as CargoMetadata;
  const crates = shippedCrates(meta, SHIPPED_ROOTS);
  const listed = crates.map((p): Component => {
    const files = licenceFiles(dirname(p.manifest_path), p.license_file);
    return {
      kind: "crate",
      name: p.name,
      version: p.version,
      licence: p.license,
      repository: p.repository,
      files: files.length > 0 ? files : upstreamLicenceFiles(p.name, p.version, join(LICENCES, "upstream")),
    };
  });
  return [
    ...listed,
    ...bundledSources(crates, BUNDLED_SOURCES),
    ...prebuiltLibraries(crates, PREBUILT_LIBRARIES, TARGET, join(LICENCES, "upstream")),
    ...bundledPrograms(BUNDLED_PROGRAMS, TARGET, join(LICENCES, "upstream")),
  ];
}

if (import.meta.main) {
  // The bundle config runs this after `bun run build`, so `dist/` is this build's own.
  const unlisted = unlistedFonts(join(APP, "dist"), BUNDLED_FONTS);
  if (unlisted.length > 0) {
    throw new Error(`fonts in apps/desktop/dist with no BUNDLED_FONTS entry (add one, with its licence): ${unlisted.join(", ")}`);
  }
  const bin = join(APP, "src-tauri/resources/bin");
  const binaries = unexpectedBinaries(bin, TARGET);
  if (binaries.length > 0) {
    throw new Error(`resources/bin/ would ship ${binaries.join(", ")} with no licence notice; remove them or list them`);
  }
  // v0.40: this runs in every bundled build, whoever starts it, so it is where an installer without
  // the Hindi engine is refused. The app would only say it can't find it, on the user's PC.
  const missing = BUNDLING && TARGET.includes("-windows-") ? missingEngineExes(bin) : [];
  if (missing.length > 0) {
    throw new Error(`resources/bin/ has no ${missing.join(", ")}; run \`bun scripts/build-speech-server.ts\` first`);
  }
  const rust = [...cargoComponents(), ...engineFor(TARGET, ROOT, join(LICENCES, "upstream"))];
  const js = bundledJs(APP, BUILD_ONLY);
  const fonts = bundledFonts(BUNDLED_FONTS, join(LICENCES, "upstream"));
  const data = [
    ...bundledData(BUNDLED_DATA, join(LICENCES, "upstream")),
    ...modelNotices(MODEL_NOTICES.filter((n) => !WORD_LIST_NOTICES.includes(n))),
  ];
  const all = [...rust, ...js, ...fonts, ...data];
  const canonical = canonicalTexts(LICENCES);
  writeFileSync(OUT, render(all, canonical));
  writeFileSync(OUT_JSON, `${JSON.stringify(catalogue(all, canonical))}\n`);
  const crates = rust.filter((c) => c.kind === "crate").length;
  const c = rust.length - crates;
  const bare = all.filter((x) => x.files.length === 0).length;
  console.log(
    `third-party-notices: ${crates} crates and ${c} bundled C libraries (${TARGET}), ${js.length} JS packages, ${fonts.length} fonts, ${bare} without a shipped licence text`,
  );
}
