#!/usr/bin/env bun
/**
 * v0.40: build the desktop's Hindi speech engine and put it where the installer picks it up.
 *
 *   bun scripts/build-speech-server.ts [avx2] [x64]
 *
 * Builds both variants of `apps/desktop/native/speech-server` (or only the named ones, for
 * development), checks each, and copies them to `apps/desktop/src-tauri/resources/bin/`, which every
 * `tauri build` bundles. `release.yml` and `release-desktop.ts` run it before `tauri build`; any
 * failure exits 1 and leaves no exe there, so an old one can never ship in its place.
 *
 * What is checked, per exe:
 *   1. it was linked only from our libraries, Microsoft's static runtime and Windows imports, and with
 *      our matrix kernels (gemm.cpp);
 *   2. no instruction in our code is beyond the variant, unless the compiler put its own processor
 *      check before it (every function is disassembled);
 *   3. it needs no DLL that a fresh Windows lacks;
 *   4. it starts, its matrix kernels compute correctly, and `GET /` answers (`--check`, no model);
 *   5. it does so, and opens the file given with `-m`, in a folder named in Devanagari;
 *   6. the licence texts pinned for the notices are the ones in the source that was compiled.
 *
 * Not checked here: a real model, and a real processor without AVX.
 *
 * Needs Visual Studio's C++ tools and CMake (docs/ops/run.md § 0), and the network the first time.
 *
 * The build trees are in the temp folder and are deleted once the exes are placed. They must stay out
 * of the repository: they hold transcribe.cpp's whole source, and `bun test` and the linters pick up
 * the tests in it, even under a gitignored `target/`. `SPEECH_SERVER_BUILD_DIR` names a folder to
 * keep them in instead, for quick rebuilds while working on the engine.
 */

import { copyFileSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { cpus, tmpdir } from "node:os";
import { dirname, join, relative, resolve, isAbsolute } from "node:path";
import { createInterface } from "node:readline";
import { Readable } from "node:stream";

import {
  CodeScanner,
  DEVANAGARI_FOLDER,
  ENGINE_CPUS,
  ENGINE_LIBS,
  engineExe,
  foreignDlls,
  hasOwnKernels,
  openedModel,
  unknownLibraries,
  type EngineCpu,
} from "./lib/engine-build";
import { ROOT, runInherit } from "./lib/release-utils";
import { stalePinnedTexts } from "./lib/third-party-notices";

const SOURCE = join(ROOT, "apps/desktop/native/speech-server");
const BIN = join(ROOT, "apps/desktop/src-tauri/resources/bin");
const KEPT = process.env.SPEECH_SERVER_BUILD_DIR;
/** `native`: GitHub's Windows runner names its temp folder in the 8.3 form, which CMake mixes up. */
const BUILD = KEPT ? resolve(KEPT) : join(realpathSync.native(tmpdir()), "tesseract-speech-server");
/** The 16 GB PC this is built on gets hot; CI has four. */
const JOBS = Math.min(6, cpus().length);

function fail(why: string): never {
  console.error(`\nbuild-speech-server: ${why}`);
  process.exit(1);
}

function run(what: string, cmd: string[]): void {
  console.log(`\n> ${what}`);
  const code = runInherit(cmd, ROOT);
  if (code !== 0) fail(`${what} failed (exit ${code})`);
}

function output(cmd: string[]): string {
  const p = Bun.spawnSync(cmd);
  if (p.exitCode !== 0) fail(`${cmd.join(" ")} failed (exit ${p.exitCode}):\n${p.stdout}${p.stderr}`);
  return p.stdout.toString();
}

/** `CMAKE` (docs/ops/run.md § 0), then PATH, then the copy inside Visual Studio. */
function findCmake(): string {
  const fromEnv = process.env.CMAKE;
  if (fromEnv) return existsSync(fromEnv) ? fromEnv : fail(`CMAKE points at ${fromEnv}, which does not exist`);
  const onPath = Bun.which("cmake");
  if (onPath) return onPath;
  const vswhere = join(process.env["ProgramFiles(x86)"] ?? "", "Microsoft Visual Studio/Installer/vswhere.exe");
  if (existsSync(vswhere)) {
    const vs = output([vswhere, "-products", "*", "-latest", "-property", "installationPath"]).trim();
    const bundled = join(vs, "Common7/IDE/CommonExtensions/Microsoft/CMake/CMake/bin/cmake.exe");
    if (vs && existsSync(bundled)) return bundled;
  }
  return fail("no CMake: set CMAKE as docs/ops/run.md § 0 says");
}

/** `dumpbin.exe` sits beside the linker CMake chose. */
function dumpbinOf(tree: string): string {
  const linker = /^CMAKE_LINKER:\w+=(.+)$/m.exec(readFileSync(join(tree, "CMakeCache.txt"), "utf8"))?.[1]?.trim();
  const dumpbin = linker && join(dirname(linker), "dumpbin.exe");
  return dumpbin && existsSync(dumpbin) ? dumpbin : fail(`no dumpbin.exe beside the linker (${linker ?? "unknown"})`);
}

/** Every object file and library of ours that went into the exe. */
function ourCode(tree: string): string[] {
  const files = [...new Bun.Glob("**/*.{lib,obj}").scanSync({ cwd: tree })]
    .map((f) => f.replaceAll("\\", "/"))
    .filter((f) => {
      const lib = /\/Release\/([^/]+)\.lib$/.exec(f)?.[1];
      return lib ? ENGINE_LIBS.includes(lib) : /^speech-server\.dir\/Release\/[^/]+\.obj$/.test(f);
    });
  // Four libraries, main.obj and tcpp_core.obj. Fewer means the layout moved and code goes unread.
  if (files.length !== ENGINE_LIBS.length + 2) fail(`expected ${ENGINE_LIBS.length + 2} files of our code in ${tree}, found: ${files.join(", ")}`);
  return files.map((f) => join(tree, f));
}

async function checkInstructions(cpu: EngineCpu, tree: string, dumpbin: string): Promise<void> {
  let instructions = 0;
  let wide = 0;
  let gated = 0;
  // All files before failing: a new compiler tends to change several at once.
  const bad: string[] = [];
  for (const file of ourCode(tree)) {
    const scan = new CodeScanner(cpu);
    const p = Bun.spawn([dumpbin, "/nologo", "/disasm:nobytes", file], { stdout: "pipe", stderr: "inherit" });
    // Line by line: transcribe.lib alone disassembles to hundreds of megabytes.
    for await (const line of createInterface({ input: Readable.fromWeb(p.stdout as never) })) scan.line(line);
    if ((await p.exited) !== 0) fail(`dumpbin could not read ${file}`);
    const { offending } = scan.result;
    if (offending.length > 0) bad.push(`${file}:\n  ${offending.slice(0, 20).join("\n  ")}`);
    instructions += scan.result.instructions;
    wide += scan.result.wide;
    gated += scan.result.gated;
  }
  if (bad.length > 0) fail(`${engineExe(cpu)} would crash on some PCs; it has instructions beyond ${cpu} in\n${bad.join("\n")}`);
  if (instructions < 100_000) fail(`only ${instructions} instructions read for ${cpu}; the disassembly was not understood`);
  // The other way round: an "avx2" exe with none of it is only slow, and nobody would notice.
  if (cpu === "avx2" && wide < 1_000) fail(`${engineExe(cpu)} has only ${wide} AVX instructions; the variant's options did not take`);
  console.log(`  ${instructions} instructions read, ${wide} with 256-bit registers; ${gated} functions go beyond ${cpu} after asking the processor, none without`);
}

/** Starts the exe with `--check` on a free port and asks `GET /`; `folder` is its temp folder. */
async function checkRuns(exe: string, folder: string): Promise<void> {
  const probe = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {} } });
  const port = probe.port;
  probe.stop(true);
  const p = Bun.spawn([exe, "--check", "--port", String(port)], { stdout: "ignore", stderr: "pipe", env: { ...process.env, TEMP: folder, TMP: folder } });
  try {
    for (let i = 0; i < 100 && p.exitCode === null; i++) {
      const reply = await fetch(`http://127.0.0.1:${port}/`).catch(() => null);
      if (reply) {
        const body = await reply.text();
        if (!reply.ok || body !== '{"check":"ok"}') fail(`${exe} answered GET / with ${reply.status} ${body}`);
        console.log("  starts, computes correctly, uses a temp folder named in Devanagari and answers GET /");
        return;
      }
      await Bun.sleep(100);
    }
    const code = p.exitCode;
    p.kill();
    fail(`${exe} --check ${code === null ? "did not answer within 10 s" : `exited ${code}`}:\n${await new Response(p.stderr).text()}`);
  } finally {
    p.kill();
    await p.exited;
  }
}

/** Gives the exe a file that is no model, under a Devanagari name: it must get as far as reading it. */
function checkModelPath(exe: string, folder: string): void {
  const name = "मॉडल.gguf";
  const model = join(folder, name);
  writeFileSync(model, "not a model");
  const p = Bun.spawnSync([exe, "-m", model], { timeout: 10_000 });
  const said = p.stderr.toString();
  if (!openedModel(said, name) || !said.includes(DEVANAGARI_FOLDER)) fail(`${exe} cannot open a model at ${model}; is its manifest missing?\n${said}`);
  console.log("  opens a model path in Devanagari");
}

if (process.platform !== "win32") fail("the desktop's Hindi engine is built for Windows only");
const unknown = process.argv.slice(2).filter((a) => !(ENGINE_CPUS as readonly string[]).includes(a));
if (unknown.length > 0) fail(`unknown argument ${unknown.join(" ")} (expected: ${ENGINE_CPUS.join(", ")})`);
const wanted = ENGINE_CPUS.filter((c) => process.argv.length <= 2 || process.argv.includes(c));

const inRepo = relative(ROOT, BUILD);
if (!inRepo.startsWith("..") && !isAbsolute(inRepo)) fail(`${BUILD} is inside the repository, where bun test would run transcribe.cpp's own tests`);

const cmake = findCmake();
// First, so a failure below leaves nothing for `tauri build` to bundle.
for (const cpu of wanted) rmSync(join(BIN, engineExe(cpu)), { force: true });

for (const cpu of wanted) {
  const tree = join(BUILD, cpu);
  // One left by a failed run may belong to another checkout.
  if (!KEPT) rmSync(tree, { recursive: true, force: true });
  mkdirSync(tree, { recursive: true });
  run(`configure ${cpu}`, [
    cmake, "-S", SOURCE, "-B", tree, "-A", "x64",
    `-DSPEECH_SERVER_CPU=${cpu}`,
    "-DSPEECH_SERVER_VULKAN=OFF",
    // Beside the trees, so the variants share one download and nothing is written under apps/mobile.
    `-DTRANSCRIBE_CPP_DOWNLOAD_DIR=${join(BUILD, "download").replaceAll("\\", "/")}`,
  ]);
  run(`build ${cpu}`, [
    cmake, "--build", tree, "--config", "Release", "--target", "speech-server",
    "--", "/m:1", `/p:CL_MPCount=${JOBS}`, "/v:minimal", "/nologo",
  ]);

  const exe = join(tree, "Release", engineExe(cpu));
  if (!existsSync(exe)) fail(`the build finished without ${exe}`);
  console.log(`\n> check ${engineExe(cpu)} (${(statSync(exe).size / 1e6).toFixed(1)} MB)`);

  const map = readFileSync(join(tree, "speech-server.map"), "latin1");
  if (!hasOwnKernels(map)) fail(`${engineExe(cpu)} does not call gemm.cpp, so it is half as fast as it should be; see _sgemm in CMakeLists.txt`);
  const libs = unknownLibraries(map);
  if (libs.length > 0) fail(`${engineExe(cpu)} links ${libs.join(", ")}: name it in scripts/lib/engine-build.ts and list its licence`);
  const dumpbin = dumpbinOf(tree);
  await checkInstructions(cpu, tree, dumpbin);
  const dlls = foreignDlls(output([dumpbin, "/nologo", "/dependents", exe]));
  if (dlls.length > 0) fail(`${engineExe(cpu)} needs ${dlls.join(", ")}, which a fresh Windows does not have`);
  console.log("  needs only Windows' own DLLs");
  const source = [...new Bun.Glob("transcribe.cpp-*/LICENSE").scanSync({ cwd: join(tree, "transcribe.cpp-src") })];
  if (source.length !== 1) fail(`expected one transcribe.cpp source in ${tree}, found ${source.length}`);
  const stale = stalePinnedTexts(ROOT, join(tree, "transcribe.cpp-src", dirname(source[0]!)));
  if (stale.length > 0) fail(`scripts/licences/upstream/ differs from the compiled source: ${stale.join(", ")}`);
  console.log("  pinned licence texts match the source");
  const folder = join(tree, DEVANAGARI_FOLDER);
  mkdirSync(folder, { recursive: true });
  await checkRuns(exe, folder);
  checkModelPath(exe, folder);
}

for (const cpu of wanted) {
  copyFileSync(join(BUILD, cpu, "Release", engineExe(cpu)), join(BIN, engineExe(cpu)));
  console.log(`placed resources/bin/${engineExe(cpu)}`);
}
if (!KEPT) rmSync(BUILD, { recursive: true, force: true });
