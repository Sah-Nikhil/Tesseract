// v0.37 — the content hash of the production transcribe.cpp module's own native wrapper, the
// part of the build string (`TRANSCRIBE_CPP_WRAPPER_HASH` in packages/shared/src/speech-setup.ts)
// that the pin and the -march flags do not cover: the C++ that drives transcribe.cpp (word
// timestamps, the second pass after a rejected language hint, line grouping, UTF-8 repair), the
// JNI, the Kotlin that picks the variant and passes the options, and the CMake that compiles
// them. Line endings are normalised so a Windows checkout and CI hash the same bytes.

import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";

const ROOT = join(import.meta.dir, "../..");
export const TRANSCRIBE_CPP_ANDROID = "apps/mobile/modules/transcribe-cpp/android";
/** What the hash covers, relative to the module's `android/` folder. */
export const WRAPPER_PARTS = ["CMakeLists.txt", "cmake", "src/main/cpp", "src/main/java"];

function walk(abs: string): string[] {
  if (statSync(abs).isFile()) return [abs];
  return readdirSync(abs).flatMap((name) => walk(join(abs, name)));
}

/** The wrapper's files, as sorted paths relative to the module's `android/` folder. */
export function wrapperFiles(root = ROOT): string[] {
  const base = join(root, TRANSCRIBE_CPP_ANDROID);
  return WRAPPER_PARTS.flatMap((p) => walk(join(base, p)))
    .map((f) => relative(base, f).split(sep).join("/"))
    .sort();
}

/** First 12 hex of SHA-256 over each file's path and LF-normalised content, in path order. */
export function transcribeCppWrapperHash(root = ROOT): string {
  const base = join(root, TRANSCRIBE_CPP_ANDROID);
  const h = createHash("sha256");
  for (const rel of wrapperFiles(root)) {
    h.update(`${rel}\n`);
    h.update(readFileSync(join(base, rel), "utf8").replace(/\r\n/g, "\n"));
    h.update("\n");
  }
  return h.digest("hex").slice(0, 12);
}

/** Where the NDK version the app builds with comes from (React Native's version catalog; Expo's
 *  root project reads `ndkVersion` from it, and the module's `build.gradle` takes
 *  `rootProject.ext.ndkVersion`). */
export const NDK_VERSION_SOURCE = "apps/mobile/node_modules/react-native/gradle/libs.versions.toml";

export function ndkVersion(root = ROOT): string {
  const toml = readFileSync(join(root, NDK_VERSION_SOURCE), "utf8");
  const m = /^ndkVersion\s*=\s*"([^"]+)"/m.exec(toml);
  if (!m?.[1]) throw new Error(`no ndkVersion in ${NDK_VERSION_SOURCE}`);
  return m[1];
}

/**
 * v0.37 (review finding 6): the toolchain the module is compiled with, which the source hash does
 * not see: its Gradle build file (CMake arguments, ABI filters, the NDK it asks for) and the NDK
 * version the app resolves. First 12 hex of SHA-256 over both, line endings normalised.
 */
export function transcribeCppToolchainHash(root = ROOT): string {
  const gradle = readFileSync(join(root, TRANSCRIBE_CPP_ANDROID, "build.gradle"), "utf8").replace(/\r\n/g, "\n");
  return createHash("sha256")
    .update(`build.gradle\n${gradle}\nndkVersion=${ndkVersion(root)}\n`)
    .digest("hex")
    .slice(0, 12);
}

if (import.meta.main) {
  console.log(wrapperFiles().join("\n"));
  console.log(transcribeCppWrapperHash());
  console.log(`ndk ${ndkVersion()} toolchain ${transcribeCppToolchainHash()}`);
}
