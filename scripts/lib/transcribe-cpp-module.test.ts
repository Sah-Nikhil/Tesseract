import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

// v0.37 (ADR-0058, 2026-12-07 amendment): static checks over the TranscribeCpp module
// (apps/mobile/modules/transcribe-cpp). Each rule below breaks silently on a phone, and
// there is no Kotlin or NDK test runner here and no emulator in CI:
//
// 1. The transcribe.cpp source is fetched at build time and trusted only by its SHA-256.
//    The pin is three values that must move together; a URL that stopped naming the
//    commit, or a hash check that went missing, would build whatever GitHub served.
// 2. The source is never committed into the module (~105 MB with its vendored ggml).
// 3. TranscribeCppNative.kt loads one .so per CPU variant by name. A variant the Kotlin
//    map names but CMake no longer builds is an UnsatisfiedLinkError on exactly the
//    phones that pick it.
// 4. Every JNI export needs its `external fun` and the other way round, or the first call
//    throws UnsatisfiedLinkError at run time.
// 5. The ggml abort hook (what lets a step deadline stop one long encoder pass) is
//    patched into the extracted source by CMake and declared again in tcpp_core.cpp; the
//    two names must match or the link fails only in the Android build.
// 6. The module name is written in Kotlin and in index.ts; a mismatch makes
//    requireOptionalNativeModule return null, which reads as "not in this build".

const MODULE = join(import.meta.dir, "..", "..", "apps", "mobile", "modules", "transcribe-cpp");
const ANDROID = join(MODULE, "android");
const read = (p: string) => readFileSync(p, "utf8");

const sourceCmake = read(join(ANDROID, "cmake", "TranscribeCppSource.cmake"));
const cmake = read(join(ANDROID, "CMakeLists.txt"));
const KT_DIR = join(ANDROID, "src", "main", "java", "expo", "modules", "transcribecpp");
const nativeKt = read(join(KT_DIR, "TranscribeCppNative.kt"));
const moduleKt = read(join(KT_DIR, "TranscribeCppModule.kt"));
const CPP_DIR = join(ANDROID, "src", "main", "cpp");
const jni = read(join(CPP_DIR, "transcribe_cpp_jni.cpp"));
const core = read(join(CPP_DIR, "tcpp_core.cpp"));
const indexTs = read(join(MODULE, "index.ts"));

function cmakeSet(name: string, text = sourceCmake): string {
  const m = new RegExp(`set\\(${name}\\s+"([^"]*)"\\)`).exec(text);
  return m ? m[1] : "";
}

/** Files under dir, skipping local build output and the gitignored download cache. */
function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if ([".transcribe-cpp", ".cxx", "build", ".gradle"].includes(name)) continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else out.push(relative(MODULE, p).replaceAll("\\", "/"));
  }
  return out;
}

describe("v0_37 transcribe.cpp module", () => {
  test("the pin is one commit, one SHA-256 and a URL naming that commit", () => {
    const commit = cmakeSet("TRANSCRIBE_CPP_COMMIT");
    const sha = cmakeSet("TRANSCRIBE_CPP_SHA256");
    const url = cmakeSet("TRANSCRIBE_CPP_URL");
    expect(commit).toMatch(/^[0-9a-f]{40}$/);
    expect(sha).toMatch(/^[0-9a-f]{64}$/);
    expect(url).toBe("https://github.com/handy-computer/transcribe.cpp/archive/${TRANSCRIBE_CPP_COMMIT}.tar.gz");
    expect(cmakeSet("TRANSCRIBE_CPP_VERSION")).toMatch(/^\d+\.\d+\.\d+$/);
  });

  test("the archive is hashed after download and before reuse, and a mismatch fails the build", () => {
    // Downloaded file: hashed, compared, FATAL_ERROR on mismatch.
    expect(sourceCmake).toMatch(/file\(SHA256 "\$\{_tcpp_part\}" _tcpp_got\)/);
    expect(sourceCmake).toMatch(
      /if\(NOT _tcpp_got STREQUAL TRANSCRIBE_CPP_SHA256\)[\s\S]*?message\(FATAL_ERROR/,
    );
    // A kept archive is re-hashed, not trusted by name.
    expect(sourceCmake).toMatch(/file\(SHA256 "\$\{_tcpp_archive\}" _tcpp_have\)/);
    expect(sourceCmake).toMatch(/TLS_VERIFY ON/);
  });

  test("no transcribe.cpp or ggml source is committed into the module", () => {
    const files = walk(MODULE);
    const vendored = files.filter(
      (f) =>
        /(^|\/)ggml(\/|$)/.test(f) ||
        /(^|\/)transcribe\.h$/.test(f) ||
        /\.(tar\.gz|tgz|zip|gguf|a|so)$/.test(f),
    );
    expect(vendored).toEqual([]);
    // Only the module's own code, build files and host check.
    expect(files.length).toBeLessThan(30);
  });

  test("every CPU variant the Kotlin loader names is built by CMake, with the same library name", () => {
    const listed = /set\(TCPP_VARIANTS ([^)]*)\)/.exec(cmake)?.[1].trim().split(/\s+/) ?? [];
    const cmakeLibs = Object.fromEntries(
      listed.map((v) => [v, new RegExp(`set\\(TCPP_LIB_${v} (\\S+)\\)`).exec(cmake)?.[1] ?? ""]),
    );
    const ktBlock = /val VARIANTS: Map<String, String> =[\s\S]*?linkedMapOf\(([\s\S]*?)\)/.exec(nativeKt)?.[1] ?? "";
    const ktLibs = Object.fromEntries(
      [...ktBlock.matchAll(/"(\w+)" to "(\w+)"/g)].map((m) => [m[1], m[2]]),
    );
    expect(listed).toEqual(["armv8", "dotprod"]);
    expect(ktLibs).toEqual(cmakeLibs);
    for (const v of listed) expect(cmake).toMatch(new RegExp(`set\\(TCPP_ARCH_${v} "[^"]+"\\)`));
    // armv8 is the floor every arm64 phone runs; it must not carry an extension.
    expect(cmake).toMatch(/set\(TCPP_ARCH_armv8 "armv8-a"\)/);
  });

  test("every -march extension of a variant is gated on its CPU feature in the Kotlin loader", () => {
    // Review N9: adding `+i8mm` to the dotprod build without gating it would SIGILL on
    // dotprod-only phones. Each extension maps to what supportedVariants() must check before
    // it adds that variant; the code before `out += "<variant>"` must contain all of them.
    const GATE: Record<string, string[]> = {
      fp16: ["hasFp16()", '"fphp"', '"asimdhp"'],
      dotprod: ['"asimddp"'],
    };
    const fn = /fun supportedVariants\(\)[\s\S]*?\n  \}/.exec(nativeKt)?.[0] ?? "";
    const helpers = /private fun hasFp16\(\)[^\n]*/.exec(nativeKt)?.[0] ?? "";
    expect(fn).not.toBe("");
    for (const v of ["dotprod"]) {
      const arch = new RegExp(`set\\(TCPP_ARCH_${v} "([^"]+)"\\)`).exec(cmake)?.[1] ?? "";
      const exts = arch.split("+").slice(1);
      expect(exts.length).toBeGreaterThan(0);
      const before = fn.slice(0, fn.indexOf(`out += "${v}"`));
      expect(before.length).toBeGreaterThan(0);
      for (const ext of exts) {
        const needs = GATE[ext];
        if (!needs) throw new Error(`no CPU-feature gate known for +${ext} (variant ${v}); add one to GATE and the loader`);
        for (const token of needs) {
          const where = token === '"fphp"' || token === '"asimdhp"' ? helpers : before;
          expect(`${v}: ${where.includes(token) ? token : "missing " + token}`).toBe(`${v}: ${token}`);
        }
      }
    }
  });

  test("v0_37 no i8mm library is built or loaded (removed 2026-12-10, ADR-0058)", () => {
    // It was slower than dotprod on the phone with the same transcripts; it only cost APK size.
    // Comments may explain why it is gone; no build or load instruction may mention it.
    const code = (text: string, comment: RegExp) =>
      text
        .split("\n")
        .filter((line) => !comment.test(line))
        .join("\n");
    const cmakeCode = code(cmake, /^\s*#/);
    const ktCode = code(nativeKt, /^\s*(\/\/|\*|\/\*\*)/);
    expect(cmakeCode).not.toMatch(/i8mm/i);
    expect(ktCode).not.toMatch(/i8mm/i);
    expect(indexTs).toMatch(/export type TranscribeCppVariant = 'armv8' \| 'dotprod';/);
  });

  test("the Expo module frees, loads and runs only through ModelLifecycle", () => {
    // Review S1/S2: ownership and freeing are ModelLifecycle's (JUnit: ModelLifecycleTest,
    // run with `./gradlew :transcribe-cpp:testReleaseUnitTest`). A direct nativeFree or an
    // unguarded nativeLoad/nativeRun in the module would bypass the lock and the release rules.
    expect(moduleKt).toContain("Lifecycle.models.load(");
    expect(moduleKt).toContain("Lifecycle.models.run(");
    expect(moduleKt).toContain("Lifecycle.models.release()");
    expect(moduleKt.match(/nativeFree\(/g)).toHaveLength(1); // the free lambda handed to ModelLifecycle
    const lifecycle = read(join(KT_DIR, "ModelLifecycle.kt"));
    expect(lifecycle).toContain("withContext(NonCancellable)");
  });

  test("JNI exports and Kotlin external funs match one to one", () => {
    const exported = [...jni.matchAll(/Java_expo_modules_transcribecpp_TranscribeCppNative_(\w+)\(/g)]
      .map((m) => m[1])
      .sort();
    const externals = [...nativeKt.matchAll(/external fun (\w+)\(/g)].map((m) => m[1]).sort();
    expect(exported.length).toBeGreaterThan(0);
    expect(exported).toEqual(externals);
  });

  test("the ggml abort hook CMake patches in is the one tcpp_core.cpp installs", () => {
    const name = "ggml_backend_cpu_set_default_abort_callback";
    expect(sourceCmake).toContain(`extern \\"C\\" void ${name}(ggml_abort_callback cb)`);
    expect(core).toContain(`extern "C" void ${name}(ggml_abort_callback cb);`);
    expect(core).toMatch(new RegExp(`${name}\\(ggml_abort_cb\\)`));
    // Every CPU backend gets it, not only ones a caller configured.
    expect(sourceCmake).toContain("ctx->abort_callback      = tcpp_default_abort;");
  });

  test("the native module name is the same in Kotlin and index.ts", () => {
    expect(moduleKt).toMatch(/Name\("TranscribeCpp"\)/);
    expect(indexTs).toMatch(/requireOptionalNativeModule<\w+>\('TranscribeCpp'\)/);
    expect(read(join(MODULE, "expo-module.config.json"))).toContain(
      "expo.modules.transcribecpp.TranscribeCppModule",
    );
  });
});
