// v0.37 — a lab row counts only on the exact runtime build it was measured with.
//
// `WHISPER_RN_BUILD` (packages/shared/src/speech-setup.ts) names whisper.rn's version and the
// first 12 hex of the patch file's SHA-256. Changing the patch, or upgrading whisper.rn, changes
// the native code the lab rows describe, so this fails until the build string (and the rows,
// re-measured) are updated on purpose.

import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { appendFileSync, cpSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  TRANSCRIBE_CPP_CPU_MARCH,
  TRANSCRIBE_CPP_LAB_BUILD,
  TRANSCRIBE_CPP_PRODUCTION_PIN,
  TRANSCRIBE_CPP_TOOLCHAIN_BASELINE,
  TRANSCRIBE_CPP_TOOLCHAIN_HASH,
  TRANSCRIBE_CPP_WRAPPER_CARRY_OVER,
  TRANSCRIBE_CPP_WRAPPER_HASH,
  transcribeCppProductionBuild,
  transcribeCppRunBuild,
  transcribeCppToolchainPart,
  WHISPER_RN_BUILD,
} from "../../packages/shared/src/speech-setup";
import {
  ndkVersion,
  TRANSCRIBE_CPP_ANDROID,
  transcribeCppToolchainHash,
  transcribeCppWrapperHash,
  WRAPPER_PARTS,
  wrapperFiles,
} from "./transcribe-cpp-wrapper-hash";

const ROOT = join(import.meta.dir, "../..");

/**
 * The one carry-over ever proven (review of 2026-12-10, nit 2), pinned here rather than read back
 * from the constant it checks: build `0d8fbe94c46c` kept after the i8mm removal moved the source
 * hash to `bf43bddb3364`, because lab-10, lab-11 and lab-12 were hashed and their two shipped
 * libraries are byte-identical. Editing the wrapper and `sourceHash` together no longer passes. A
 * new carry-over is a new proof: rebuild the APK, hash `lib/arm64-v8a/libtranscribecpp*.so`, and
 * only then change this pin along with the constant.
 */
const PROVEN_CARRY_OVER = {
  buildHash: "0d8fbe94c46c",
  sourceHash: "bf43bddb3364",
  librarySha256: {
    armv8: "28829f126c1ac8b4e6c8410dfc898aaa913c0e80ca04c0333e05ce736b8b89f3",
    dotprod: "3235b82ba94969a9c24aaaf02e74d3d5f22ca705ebff8d84b7d74e9d0ea16567",
  },
} as const;
const read = (p: string) => readFileSync(join(ROOT, p));
/** The wrapper source hash the checked-in code may have: the build hash itself, or the source
 *  hash of the one proven carry-over (`TRANSCRIBE_CPP_WRAPPER_CARRY_OVER`) for that build. */
const currentSourceHash = (): string =>
  TRANSCRIBE_CPP_WRAPPER_CARRY_OVER.buildHash === TRANSCRIBE_CPP_WRAPPER_HASH
    ? TRANSCRIBE_CPP_WRAPPER_CARRY_OVER.sourceHash
    : TRANSCRIBE_CPP_WRAPPER_HASH;

describe("v0_37 speech runtime build identity", () => {
  test("v0_37 WHISPER_RN_BUILD pins the installed whisper.rn version and the patch file's hash", () => {
    const mobile = JSON.parse(read("apps/mobile/package.json").toString()) as { dependencies: Record<string, string> };
    const root = JSON.parse(read("package.json").toString()) as { patchedDependencies?: Record<string, string> };
    const version = mobile.dependencies["whisper.rn"];
    const patchPath = root.patchedDependencies?.[`whisper.rn@${version}`];
    expect(patchPath).toBeDefined();
    const sha12 = createHash("sha256").update(read(patchPath ?? "")).digest("hex").slice(0, 12);
    expect(WHISPER_RN_BUILD.startsWith(`whisper.rn@${version}+patch.${sha12}+`)).toBe(true);
  });

  test("v0_37 the transcribe.cpp lab build names its commit and the dot-product / matrix flags", () => {
    expect(TRANSCRIBE_CPP_LAB_BUILD).toContain("af4ea6d");
    expect(TRANSCRIBE_CPP_LAB_BUILD).toContain("dotprod0");
    expect(TRANSCRIBE_CPP_LAB_BUILD).toContain("i8mm0"); // the lab module's flags, a record; no shipped build has i8mm
  });

  test("v0_37 the checked-in lab extract records the same patch hash", () => {
    const extract = JSON.parse(read("docs/research/voice-transcription/phone-lab-2026-12-rows.json").toString()) as {
      builds: { "whisper.rn": { patchSha256: string } };
    };
    expect(WHISPER_RN_BUILD).toContain(`patch.${extract.builds["whisper.rn"].patchSha256.slice(0, 12)}+`);
  });

  test("v0_37 the production transcribe.cpp build string follows the module's CMake pin and -march flags", () => {
    const cmakeSource = read("apps/mobile/modules/transcribe-cpp/android/cmake/TranscribeCppSource.cmake").toString();
    const cmakeLists = read("apps/mobile/modules/transcribe-cpp/android/CMakeLists.txt").toString();
    const value = (text: string, name: string) => new RegExp(String.raw`set\(${name} "([^"]+)"\)`).exec(text)?.[1];
    const version = value(cmakeSource, "TRANSCRIBE_CPP_VERSION");
    const commit = value(cmakeSource, "TRANSCRIBE_CPP_COMMIT");
    const hookRev = value(cmakeSource, "TCPP_GGML_ABORT_PATCH_REV");
    expect(version && commit && hookRev).toBeTruthy();
    // A pin bump or a new abort-hook revision is new native code: the rows must be re-measured.
    expect(TRANSCRIBE_CPP_PRODUCTION_PIN.startsWith(`transcribe.cpp@${version}+${commit?.slice(0, 7)}+`)).toBe(true);
    expect(TRANSCRIBE_CPP_PRODUCTION_PIN.endsWith(`+aborthook.${hookRev}`)).toBe(true);
    for (const [variant, march] of Object.entries(TRANSCRIBE_CPP_CPU_MARCH)) {
      expect(value(cmakeLists, `TCPP_ARCH_${variant}`)).toBe(march);
      expect(transcribeCppProductionBuild(variant as keyof typeof TRANSCRIBE_CPP_CPU_MARCH)).not.toBe(TRANSCRIBE_CPP_LAB_BUILD);
    }
  });

  test("v0_37 the production build string carries the hash of the module's native wrapper", () => {
    // The C++ driving transcribe.cpp, the JNI and the Kotlin are in it; the JUnit tests are not.
    const files = wrapperFiles();
    expect(files).toContain("src/main/cpp/tcpp_core.cpp");
    expect(files).toContain("src/main/cpp/transcribe_cpp_jni.cpp");
    expect(files).toContain("src/main/java/expo/modules/transcribecpp/TranscribeCppModule.kt");
    expect(files.some((f) => f.startsWith("src/test/"))).toBe(false);
    // A wrapper change is a new build: update TRANSCRIBE_CPP_WRAPPER_HASH (and re-measure),
    // unless it is the one carry-over proven to leave every shipped library byte-identical.
    expect(currentSourceHash()).toBe(transcribeCppWrapperHash());
    for (const variant of Object.keys(TRANSCRIBE_CPP_CPU_MARCH) as (keyof typeof TRANSCRIBE_CPP_CPU_MARCH)[]) {
      expect(transcribeCppProductionBuild(variant)).toContain(`+wrapper.${TRANSCRIBE_CPP_WRAPPER_HASH}+`);
    }
  });

  test("v0_37 the i8mm removal carry-over names every shipped variant's library hash and nothing else (2026-12-10)", () => {
    // The carry-over is proof that the shipped libraries did not change, so it must cover
    // exactly the variants the app ships, each with a full SHA-256.
    const c = TRANSCRIBE_CPP_WRAPPER_CARRY_OVER;
    // The exact historical pair, not just its shape: a carry-over edited to match new source fails.
    expect(c).toEqual(PROVEN_CARRY_OVER);
    expect(Object.keys(c.librarySha256).sort()).toEqual(Object.keys(TRANSCRIBE_CPP_CPU_MARCH).sort());
    for (const sha of Object.values(c.librarySha256)) expect(sha).toMatch(/^[0-9a-f]{64}$/);
    expect(c.sourceHash).not.toBe(c.buildHash);
    // Once the build hash moves on (a re-measured build), this carry-over is obsolete: delete it.
    expect(c.buildHash).toBe(TRANSCRIBE_CPP_WRAPPER_HASH);
  });

  test("v0_37 any change to the wrapper's C++ or Kotlin changes the hash (checked on a scratch copy)", () => {
    const scratch = mkdtempSync(join(tmpdir(), "tcpp-wrapper-"));
    try {
      for (const part of WRAPPER_PARTS) {
        cpSync(join(ROOT, TRANSCRIBE_CPP_ANDROID, part), join(scratch, TRANSCRIBE_CPP_ANDROID, part), { recursive: true });
      }
      expect(transcribeCppWrapperHash(scratch)).toBe(currentSourceHash());
      appendFileSync(join(scratch, TRANSCRIBE_CPP_ANDROID, "src/main/cpp/tcpp_core.cpp"), "\n// changed\n");
      const afterCpp = transcribeCppWrapperHash(scratch);
      expect(afterCpp).not.toBe(currentSourceHash());
      appendFileSync(join(scratch, TRANSCRIBE_CPP_ANDROID, "src/main/java/expo/modules/transcribecpp/TranscribeCppModule.kt"), "\n");
      expect(transcribeCppWrapperHash(scratch)).not.toBe(afterCpp);
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  });

  test("v0_37 the toolchain (module build.gradle + NDK version) is checked, and a new one changes the build string", () => {
    expect(ndkVersion()).toMatch(/^\d+\.\d+\.\d+$/);
    // A change to the module's Gradle file or the NDK: update TRANSCRIBE_CPP_TOOLCHAIN_HASH and re-measure.
    expect(transcribeCppToolchainHash()).toBe(TRANSCRIBE_CPP_TOOLCHAIN_HASH);
    // The baseline toolchain (the lab-8 / lab-9 builds) adds nothing; any other one adds +tc.<hash>.
    expect(transcribeCppToolchainPart(TRANSCRIBE_CPP_TOOLCHAIN_BASELINE)).toBe("");
    expect(transcribeCppToolchainPart("0123456789ab")).toBe("+tc.0123456789ab");
    expect(transcribeCppProductionBuild("dotprod")).toContain(`+wrapper.${TRANSCRIBE_CPP_WRAPPER_HASH}${transcribeCppToolchainPart()}+armv8.2-a`);
  });

  test("v0_37 a run's build is the production string only when the library says it is the pinned, hooked build", () => {
    const pinned = "transcribe.cpp 0.5.2 (commit af4ea6d44ebf23ab6b70b6d698b8bb50d2ec3982; ggml abort hook); variant dotprod";
    expect(transcribeCppRunBuild("dotprod", pinned)).toBe(transcribeCppProductionBuild("dotprod"));
    // TRANSCRIBE_CPP_SOURCE_DIR builds have no hook; another commit, or no version at all, is unverified.
    expect(transcribeCppRunBuild("dotprod", pinned.replace("; ggml abort hook", "; NO ggml abort hook"))).toBe(`${transcribeCppProductionBuild("dotprod")}+override`);
    expect(transcribeCppRunBuild("armv8", pinned.replace("af4ea6d44", "0000000"))).toBe(`${transcribeCppProductionBuild("armv8")}+override`);
    expect(transcribeCppRunBuild("armv8", null)).toBe(`${transcribeCppProductionBuild("armv8")}+override`);
  });
});
