// v0.40: the desktop's Hindi speech engine must be built, checked and in place before every
// installer. The first part drives the checks of `scripts/build-speech-server.ts` with text; the
// second scans the release paths, which nobody can run locally and which fail silently: an
// installer without the engine installs and starts like any other.

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import {
  CodeScanner,
  ENGINE_CPUS,
  ENGINE_EXES,
  beyond,
  dependentDlls,
  foreignDlls,
  hasOwnKernels,
  openedModel,
  instruction,
  linkedLibraries,
  missingEngineExes,
  unknownLibraries,
  type EngineCpu,
} from "./engine-build";

const ROOT = resolve(import.meta.dir, "../..");
const read = (path: string) => readFileSync(join(ROOT, path), "utf8").replace(/\r\n/g, "\n");

describe("v0_40 the engine's instruction check", () => {
  const scan = (cpu: EngineCpu, ...lines: string[]) => {
    const s = new CodeScanner(cpu);
    for (const l of lines) s.line(l);
    return s.result;
  };
  const at = (text: string) => `  0000000000000010: ${text}`;

  test("reads the instruction out of a dumpbin line, past an address and a prefix", () => {
    expect(instruction(at("movaps      xmm0,xmm1"))).toBe("movaps      xmm0,xmm1");
    expect(instruction(at("rep movs    byte ptr [rdi],byte ptr [rsi]"))).toBe("movs    byte ptr [rdi],byte ptr [rsi]");
    expect(instruction("ggml_vec_dot:")).toBeNull();
    expect(instruction("")).toBeNull();
  });

  test("the x64 exe may use SSE3 and older, and nothing newer", () => {
    for (const ok of ["mulps xmm0,xmm1", "pmaddwd xmm0,xmm1", "haddps xmm0,xmm0", "bsf eax,ecx", "verr ax", "cmpxchg16b [rcx]", "shl eax,2", "movsd xmm0,xmm1", "pshufd xmm0,xmm1,4Eh"]) {
      expect([ok, beyond("x64", ok)]).toEqual([ok, false]);
    }
    for (const no of ["vaddps ymm0,ymm1,ymm2", "vmovups xmm0,[rcx]", "vfmadd231ps ymm0,ymm1,ymm2", "pshufb xmm0,xmm1", "pmaddubsw xmm0,xmm1", "pmaxsd xmm0,xmm1", "pmovsxbw xmm0,xmm1", "roundss xmm0,xmm1,1", "popcnt eax,ecx", "lzcnt eax,ecx", "shlx eax,ecx,edx", "crc32 eax,cl"]) {
      expect([no, beyond("x64", no)]).toEqual([no, true]);
    }
  });

  test("the avx2 exe may not use AVX-512 or AVX-VNNI", () => {
    for (const ok of ["vfmadd231ps ymm0,ymm1,ymm2", "vcvtph2ps ymm0,xmm1", "pdep eax,ecx,edx", "vmovups ymm15,[rcx]"]) {
      expect([ok, beyond("avx2", ok)]).toEqual([ok, false]);
    }
    for (const no of ["vaddps zmm0,zmm1,zmm2", "vmovups ymm17,[rcx]", "vaddps ymm0{k1},ymm1,ymm2", "kmovw k1,eax", "vpdpbusd ymm0,ymm1,ymm2"]) {
      expect([no, beyond("avx2", no)]).toEqual([no, true]);
    }
  });

  test("names the function, once, and passes one that asks the processor first", () => {
    const wide = at("vaddps      ymm0,ymm1,ymm2");
    expect(scan("x64", "kernel:", at("ret"), wide, wide).offending).toEqual(["kernel: vaddps ymm0,ymm1,ymm2"]);
    const gated = scan("x64", "copy:", at("cmp         dword ptr [__isa_available],5"), wide, "kernel:", wide);
    expect(gated.gated).toBe(1);
    expect(gated.offending).toEqual(["kernel: vaddps ymm0,ymm1,ymm2"]);
    expect(gated.wide).toBe(2);
    // Asking afterwards is too late.
    expect(scan("x64", "copy:", wide, at("cmp         dword ptr [__isa_available],5")).offending.length).toBe(1);
  });

  test("Microsoft's popcount function may use popcnt, but only a caller that asked first may use it", () => {
    const name = "??$_Unchecked_popcount@_K@std@@YAH_K@Z";
    const own = [`${name} (int __cdecl std::_Unchecked_popcount<unsigned __int64>(unsigned __int64)):`, at("popcnt      rax,rcx"), at("ret")];
    const ask = at("cmp         dword ptr [__isa_available],2");
    const call = at(`call        ${name}`);
    expect(scan("x64", ...own, "count:", ask, call).offending).toEqual([]);
    expect(scan("x64", ...own, "count:", call).offending).toEqual([`count: call ${name}`]);
    expect(scan("x64", ...own, "count:", at(`jmp         ${name}`)).offending.length).toBe(1);
    // Nothing else newer is excused in there, and a popcnt anywhere else still counts.
    expect(scan("x64", own[0]!, at("vaddps      ymm0,ymm1,ymm2")).offending.length).toBe(1);
    expect(scan("x64", "count:", at("popcnt      rax,rcx")).offending.length).toBe(1);
    // Every processor with AVX2 has popcnt.
    expect(scan("avx2", ...own, "count:", call).offending).toEqual([]);
  });
});

describe("v0_40 what the engine needs on the user's PC", () => {
  const DEPENDENTS = "Dump of file x.exe\n\n  Image has the following dependencies:\n\n    WS2_32.dll\n    KERNEL32.dll\n    VCRUNTIME140.dll\n    VCOMP140.DLL\n\n  Summary\n";
  test("a DLL Windows does not come with is reported", () => {
    expect(dependentDlls(DEPENDENTS)).toEqual(["WS2_32.dll", "KERNEL32.dll", "VCRUNTIME140.dll", "VCOMP140.DLL"]);
    expect(foreignDlls(DEPENDENTS)).toEqual(["VCRUNTIME140.dll", "VCOMP140.DLL"]);
    expect(foreignDlls(DEPENDENTS.replace(/ {4}VC.*\n/g, ""))).toEqual([]);
  });

  const MAP = [
    " 0001:00000000       main                       0000000140001000 f   main.obj",
    " 0001:00000a10       ggml_mul_mat               0000000140001a10 f   ggml-base:ggml.obj",
    " 0001:00000b10       memcpy                     0000000140001b10 f   libvcruntime:memcpy.obj",
    " 0002:00000000       __imp_CloseHandle          0000000140300000     kernel32:KERNEL32.dll",
  ].join("\r\n");
  test("a library nobody listed is reported", () => {
    expect(linkedLibraries(MAP)).toEqual(["ggml-base", "kernel32", "libvcruntime"]);
    expect(unknownLibraries(MAP)).toEqual([]);
    expect(unknownLibraries(`${MAP}\r\n 0001:00000c10       SSL_new       0000000140001c10 f   libssl:ssl.obj`)).toEqual(["libssl"]);
  });

  test("an exe built without our matrix kernels is noticed", () => {
    expect(hasOwnKernels(MAP)).toBe(false);
    expect(hasOwnKernels(`${MAP}\r\n 0001:00000d10       ?gemm@@YA       0000000140001d10 f   ggml-cpu:sgemm.obj`)).toBe(false);
    expect(hasOwnKernels(`${MAP}\r\n 0001:00000d10       ?gemm@@YA       0000000140001d10 f   ggml-cpu:gemm.obj\r\n`)).toBe(true);
  });
});

describe("v0_40 a Windows user name in Devanagari", () => {
  test("the exe's paths are UTF-8: the manifest says so and is built in", () => {
    const manifest = read("apps/desktop/native/speech-server/speech-server.manifest");
    expect(manifest).toContain('<activeCodePage xmlns="http://schemas.microsoft.com/SMI/2019/WindowsSettings">UTF-8</activeCodePage>');
    expect(read("apps/desktop/native/speech-server/CMakeLists.txt")).toMatch(/^\s*target_sources\(speech-server PRIVATE speech-server\.manifest\)$/m);
  });

  test("the build script tells an opened file from one that was not found", () => {
    const said = (why: string, path: string) => `{"error":"model load failed: ${why}: ${path}","code":"load_failed"}`;
    expect(openedModel(said("invalid GGUF (4)", "D:\\\\साहनी\\\\मॉडल.gguf"), "मॉडल.gguf")).toBe(true);
    expect(openedModel(said("file not found (2)", "D:\\\\साहनी\\\\मॉडल.gguf"), "मॉडल.gguf")).toBe(false);
    expect(openedModel(said("invalid GGUF (4)", "D:\\\\?????\\\\????.gguf"), "मॉडल.gguf")).toBe(false);
    expect(openedModel("", "मॉडल.gguf")).toBe(false);
  });
});

describe("v0_40 a missing engine", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "tesseract-engine-"));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  test("both exes must be there", () => {
    expect(missingEngineExes(dir)).toEqual(["speech-server-avx2.exe", "speech-server-x64.exe"]);
    writeFileSync(join(dir, ENGINE_EXES[0]!), "");
    expect(missingEngineExes(dir)).toEqual([ENGINE_EXES[1]!]);
    writeFileSync(join(dir, ENGINE_EXES[1]!), "");
    expect(missingEngineExes(dir)).toEqual([]);
  });
});

/** Position of `text` outside comments, or a failure naming it. */
function position(source: string, text: string, comment: RegExp): number {
  const at = source.replace(comment, (c) => " ".repeat(c.length)).indexOf(text);
  if (at < 0) throw new Error(`not found: ${text}`);
  return at;
}

describe("v0_40 every installer is built after its engine", () => {
  const YAML_COMMENT = /^\s*#.*$/gm;
  const TS_COMMENT = /^\s*\/\/.*$/gm;

  /** One job's block of a workflow. */
  function job(workflow: string, id: string): string {
    const m = new RegExp(`^  ${id}:\\n(?:(?: {4}.*| *#.*|)\\n)*`, "m").exec(`${workflow}\n`);
    if (!m) throw new Error(`no job ${id}`);
    return m[0];
  }

  test("release.yml: the Windows job builds the engine before `tauri build`, unconditionally", () => {
    const windows = job(read(".github/workflows/release.yml"), "build-desktop");
    const engine = position(windows, "      - run: bun scripts/build-speech-server.ts\n", YAML_COMMENT);
    expect(engine).toBeLessThan(position(windows, "run tauri build", YAML_COMMENT));
    expect(windows).not.toMatch(/^\s*(?:continue-on-error|if):/m);
  });

  test("release.yml: the Mac job, which has no Hindi engine, does not build it", () => {
    expect(job(read(".github/workflows/release.yml"), "build-desktop-mac")).not.toContain("build-speech-server");
  });

  test("release-desktop.ts builds it before `tauri build` and stops when it fails", () => {
    const local = read("scripts/release-desktop.ts");
    const engine = position(local, 'runInherit(["bun", "scripts/build-speech-server.ts"], ROOT)', TS_COMMENT);
    const stop = position(local, "process.exit(engineCode)", TS_COMMENT);
    const bundle = position(local, '"tauri", "build"', TS_COMMENT);
    expect(engine).toBeLessThan(stop);
    expect(stop).toBeLessThan(bundle);
  });

  test("ci.yml builds it too, in a job that is never skipped", () => {
    const ci = job(read(".github/workflows/ci.yml"), "speech-engine");
    expect(ci).toContain("bun scripts/build-speech-server.ts");
    expect(ci).not.toMatch(/^ {4}if:/m);
  });

  test("the bundle picks up what the script places, and git ignores it", () => {
    for (const conf of ["tauri.conf.json", "tauri.bundle.conf.json"]) {
      expect(JSON.parse(read(`apps/desktop/src-tauri/${conf}`)).bundle.resources).toContain("resources/bin/*");
    }
    expect(read(".gitignore")).toContain("apps/desktop/src-tauri/resources/bin/*");
  });

  test("the CMake file, the installer hook and this list name the same exes", () => {
    const cmake = read("apps/desktop/native/speech-server/CMakeLists.txt");
    expect(cmake).toContain(`PROPERTY STRINGS ${ENGINE_CPUS.join(" ")})`);
    expect(cmake).toContain("OUTPUT_NAME speech-server-${SPEECH_SERVER_CPU}");
    const hooks = read("apps/desktop/src-tauri/installer-hooks.nsh");
    for (const exe of ENGINE_EXES) expect(hooks).toContain(`TESSERACT_STOP_PROGRAM "$INSTDIR\\resources\\bin\\${exe}"`);
  });
});
