/**
 * v0.40: the checks behind `scripts/build-speech-server.ts`, kept apart from the entry script so
 * the tests can drive them with text instead of a compiler.
 *
 * `speech-server` (`apps/desktop/native/speech-server`) is the first program of our own that the
 * Windows installer carries beside `desktop.exe`. A bad build of it shows nothing on the PC that
 * made it: it fails on somebody else's, with a missing DLL or an illegal instruction.
 */

import { existsSync } from "node:fs";
import { join } from "node:path";

/** `SPEECH_SERVER_CPU` in the CMake file; the app picks one by what the processor has. */
export const ENGINE_CPUS = ["avx2", "x64"] as const;
export type EngineCpu = (typeof ENGINE_CPUS)[number];

export const engineExe = (cpu: EngineCpu) => `speech-server-${cpu}.exe`;
/**
 * A folder name outside every Western code page, as a Windows user name can be. The exe's manifest
 * (`speech-server.manifest`) makes its paths UTF-8; without it neither the temp folder nor the model
 * opens under such a name.
 */
export const DEVANAGARI_FOLDER = "साहनी";

/**
 * Whether the exe opened the file it was given with `-m`, from what it prints when that file is not a
 * model: the name arrived intact, and the complaint is about the contents.
 */
export const openedModel = (stderr: string, name: string) =>
  stderr.includes('"code":"load_failed"') && stderr.includes(name) && !stderr.includes("file not found");

/** What `resources/bin/` must hold in a Windows installer. */
export const ENGINE_EXES: string[] = ENGINE_CPUS.map(engineExe);

export function missingEngineExes(binDir: string): string[] {
  return ENGINE_EXES.filter((name) => !existsSync(join(binDir, name)));
}

/**
 * DLLs that every Windows 10 and 11 has. A list of what is allowed, not of what is forbidden: the
 * Visual C++ runtime, OpenMP and Vulkan are all missing from it, and so is whatever comes next.
 */
const WINDOWS_DLLS = new Set(["kernel32.dll", "ws2_32.dll", "advapi32.dll"]);

/** DLL names in `dumpbin /dependents` output. */
export function dependentDlls(dumpbin: string): string[] {
  return [...dumpbin.matchAll(/^\s+(\S+\.dll)\s*$/gim)].map((m) => m[1]!);
}

export function foreignDlls(dumpbin: string): string[] {
  return dependentDlls(dumpbin).filter((n) => !WINDOWS_DLLS.has(n.toLowerCase()));
}

/**
 * Instructions a PC with 64-bit Windows 10 may lack: everything after SSE3. Windows itself needs
 * cmpxchg16b, and every processor that has it has SSE3 (Intel since 2004, AMD since 2006).
 */
const AFTER_SSE3 = new RegExp(
  `^(?:${[
    // AVX and later all start with v; verr and verw are 80286 instructions.
    "v(?!er[rw]$).*",
    // BMI, ADX and friends.
    "andn|bextr|blsi|blsr|blsmsk|bzhi|mulx|pdep|pext|rorx|sarx|shlx|shrx|lzcnt|tzcnt|popcnt|movbe|adcx|adox|crc32",
    // SSSE3.
    "ph(?:add|sub)(?:w|d|sw)|pabs[bwd]|palignr|pshufb",
    "pmaddubsw|pmulhrsw|psign[bwd]",
    // SSE4.1, SSE4.2.
    "blendv?p[sd]|pblend(?:vb|w)|dpp[sd]|extractps|insertps|movntdqa|mpsadbw|packusdw|pcmpeqq|pcmpgtq",
    "pcmp[ei]str[im]|pextr[bdq]|pinsr[bdq]|phminposuw|pm(?:ax|in)(?:sb|sd|ud|uw)|pmov[sz]x..|pmuldq|pmulld|ptest",
    "round[ps][sd]",
    // AES, SHA.
    "aes.*|pclmul.*|sha(?:1|256).*",
  ].join("|")})$`,
);

/** AVX-512 (its registers and masks) and AVX-VNNI: not in every processor that has AVX2. */
const AFTER_AVX2 = /\bzmm\d|\b[xy]mm(?:1[6-9]|2\d|3[01])\b|\{k[1-7]\}|\bk[0-7]\b|^vpdp/;

/** The instruction in one `dumpbin /disasm:nobytes` line (`vaddps ymm0,ymm1,ymm2`), or null. */
export function instruction(line: string): string | null {
  const m = /^\s+[0-9A-F]{8,16}: (?:(?:rep|repe|repne|lock) +)?(\S.*)$/.exec(line);
  return m ? m[1]! : null;
}

/** True when `cpu`'s exe must not contain `text`. */
export function beyond(cpu: EngineCpu, text: string): boolean {
  return cpu === "x64" ? AFTER_SSE3.test(text.split(/\s/, 1)[0]!) : AFTER_AVX2.test(text);
}

export interface CodeScan {
  /** Instructions read; zero means the scan read nothing and proves nothing. */
  instructions: number;
  /** Instructions using 256-bit registers. */
  wide: number;
  /** Functions with newer instructions behind the compiler's own processor check. */
  gated: number;
  /** `function: instruction`, the first one of each function. */
  offending: string[];
}

/**
 * MSVC writes two versions of some loops, one with SSE4 or AVX2, and picks by `__isa_available`,
 * which the runtime fills in from the processor at startup. So newer instructions are fine in a
 * function that has read it by then. An intrinsic in the source, which is what would appear if a
 * variant's options went wrong, comes with no such check. `_Avx2WmemEnabled` is the same answer, read by
 * the wide-string functions Microsoft's headers inline.
 */
const COMPILER_GATE = /\b(?:__isa_available|_Avx2WmemEnabled\w*)\b/;

/**
 * The bare instruction behind `std::popcount` and `bitset::count`. Microsoft's headers call it only
 * after reading `__isa_available`, but compilers since MSVC 14.52 can leave it a function of its own,
 * away from that check. So the check is asked of whoever calls it instead.
 */
const CHECKED_BY_CALLER = /\?\?\$_Unchecked_popcount@/;

export class CodeScanner {
  readonly result: CodeScan = { instructions: 0, wide: 0, gated: 0, offending: [] };
  private fn = "?";
  private gate = false;
  private reported = false;
  constructor(private readonly cpu: EngineCpu) {}

  line(line: string): void {
    const label = /^(\S.*):\s*$/.exec(line);
    if (label) {
      this.fn = label[1]!;
      this.reported = false;
      this.gate = false;
      return;
    }
    const text = instruction(line);
    if (!text) return;
    this.result.instructions++;
    if (/\bymm\d/.test(text)) this.result.wide++;
    if (COMPILER_GATE.test(text)) this.gate = true;
    if (!this.reported && this.needsGate(text)) {
      this.reported = true;
      if (this.gate) this.result.gated++;
      else this.result.offending.push(`${this.fn}: ${text.replace(/\s+/g, " ")}`);
    }
  }

  private needsGate(text: string): boolean {
    if (this.cpu !== "x64") return beyond(this.cpu, text);
    // Any mention outside the function itself: a call, a jump, or its address taken.
    if (CHECKED_BY_CALLER.test(this.fn)) return !/^popcnt\s/.test(text) && beyond(this.cpu, text);
    return beyond(this.cpu, text) || CHECKED_BY_CALLER.test(text);
  }
}

/** Our own code: scanned instruction by instruction. */
export const ENGINE_LIBS = ["transcribe", "ggml", "ggml-base", "ggml-cpu"];
/**
 * Microsoft's static runtime. It holds AVX copies of memcpy and the maths functions, and asks the
 * processor before using them, so its instructions are not scanned.
 */
const RUNTIME_LIBS = ["libcmt", "libcpmt", "libucrt", "libvcruntime", "oldnames", "uuid"];
const IMPORT_LIBS = [...WINDOWS_DLLS].map((n) => n.replace(/\.dll$/, ""));

/** Libraries a linker map names (`ggml-cpu:ops.obj`), lower case. */
export function linkedLibraries(map: string): string[] {
  const libs = new Set<string>();
  for (const m of map.matchAll(/^\s*[0-9a-f]{4}:[0-9a-f]{8}\s.*\s([^\s:]+):[^\s:]+\s*$/gim)) libs.add(m[1]!.toLowerCase());
  return [...libs].sort();
}

/** Linked libraries that are neither scanned here nor Microsoft's: unscanned, and with no licence listed. */
export function unknownLibraries(map: string): string[] {
  const known = new Set([...ENGINE_LIBS, ...RUNTIME_LIBS, ...IMPORT_LIBS]);
  return linkedLibraries(map).filter((l) => !known.has(l));
}

/**
 * Whether the exe has our matrix kernels (`gemm.cpp`). They are in a library, so the linker takes them
 * only when ggml's code calls them: a CMake patch that no longer applies leaves them out, and the
 * engine is then only slow.
 */
export const hasOwnKernels = (map: string) => /\bggml-cpu:gemm\.obj\s*$/m.test(map);
