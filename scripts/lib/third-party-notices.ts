/**
 * v0.36.1 (ADR-0056): the logic behind `scripts/third-party-notices.ts`, kept apart from
 * the entry script so the tests can drive it with fixture metadata and temp folders
 * instead of a real `cargo metadata` run.
 *
 * The approach is adapted from takyon's generator; the list it writes is Tesseract's own
 * dependency graph. What differs: libopus, which `opusic-sys` compiles
 * from bundled C source, is listed as its own `c` component with the `COPYING` file from
 * that source, so its BSD-3-Clause notice is findable by name; and the header makes no
 * claim about Tesseract's own licence.
 */

import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import type {
  LicenceComponent,
  LicenceKind,
  LicenceText,
  ThirdPartyLicences,
} from "../../packages/shared/src/licences";
import type { ModelNotice } from "../../packages/shared/src/model-notices";
import { ENGINE_EXES } from "./engine-build";

const LICENCE_FILE = /^(?:licen[cs]e|copying|copyright|notice)/i;

/**
 * SPDX full names for every licence id in the shipped dependency metadata. An id missing
 * here fails the generator on purpose: a new licence is worth a look before it ships.
 */
export const LICENCE_NAMES: Record<string, string> = {
  "0BSD": "BSD Zero Clause License",
  "Apache-2.0": "Apache License 2.0",
  "BSD-2-Clause": 'BSD 2-Clause "Simplified" License',
  "BSD-3-Clause": 'BSD 3-Clause "New" or "Revised" License',
  "BSL-1.0": "Boost Software License 1.0",
  "CC0-1.0": "Creative Commons Zero v1.0 Universal",
  "CC-BY-4.0": "Creative Commons Attribution 4.0 International",
  "CC-BY-SA-4.0": "Creative Commons Attribution Share Alike 4.0 International",
  "CDLA-Permissive-2.0": "Community Data License Agreement Permissive 2.0",
  ISC: "ISC License",
  MIT: "MIT License",
  "MIT-0": "MIT No Attribution",
  "MPL-2.0": "Mozilla Public License 2.0",
  "OFL-1.1": "SIL Open Font License 1.1",
  "Unicode-3.0": "Unicode License v3",
  // v0.37.1 round 5: SCOWL's own permissive licence has no SPDX id.
  "LicenseRef-SCOWL": "SCOWL licence (Kevin Atkinson, permissive)",
  Unlicense: "The Unlicense",
  Zlib: "zlib License",
};

/** SPDX exception names, for the id after `WITH` (the Mac build's `wasi` crates). */
export const LICENCE_EXCEPTIONS: Record<string, string> = {
  "LLVM-exception": "LLVM Exception",
};

/**
 * Crate archives that omit the licence file kept at their repository root. Pinned copies
 * live in `scripts/licences/upstream/` (sources in its README); each is keyed to an exact
 * version, so a version bump drops back to the canonical text until someone rechecks it.
 */
export const UPSTREAM_LICENCES: Record<string, string[]> = {
  "alloc-stdlib@0.2.4": ["alloc-stdlib-0.2.4-LICENSE.txt"],
  "clipboard-win@5.4.1": ["clipboard-win-5.4.1-LICENSE.txt"],
  "sqlite-vec@0.1.9": ["sqlite-vec-0.1.9-LICENSE-APACHE.txt", "sqlite-vec-0.1.9-LICENSE-MIT.txt"],
  "symphonia@0.5.5": ["symphonia-0.5.5-LICENSE.txt"],
  "symphonia-codec-aac@0.5.5": ["symphonia-0.5.5-LICENSE.txt"],
  // v0.37: the WAV decoder (`wav` + `pcm` features), same repository and commit.
  "symphonia-codec-pcm@0.5.5": ["symphonia-0.5.5-LICENSE.txt"],
  "symphonia-core@0.5.5": ["symphonia-0.5.5-LICENSE.txt"],
  "symphonia-format-isomp4@0.5.5": ["symphonia-0.5.5-LICENSE.txt"],
  "symphonia-format-ogg@0.5.5": ["symphonia-0.5.5-LICENSE.txt"],
  "symphonia-format-riff@0.5.5": ["symphonia-0.5.5-LICENSE.txt"],
  "symphonia-metadata@0.5.5": ["symphonia-0.5.5-LICENSE.txt"],
  "symphonia-utils-xiph@0.5.5": ["symphonia-0.5.5-LICENSE.txt"],
  "unic-char-property@0.9.0": ["unic-0.9.0-LICENSE-APACHE.txt", "unic-0.9.0-LICENSE-MIT.txt"],
  "unic-char-range@0.9.0": ["unic-0.9.0-LICENSE-APACHE.txt", "unic-0.9.0-LICENSE-MIT.txt"],
  "unic-common@0.9.0": ["unic-0.9.0-LICENSE-APACHE.txt", "unic-0.9.0-LICENSE-MIT.txt"],
  "unic-ucd-ident@0.9.0": ["unic-0.9.0-LICENSE-APACHE.txt", "unic-0.9.0-LICENSE-MIT.txt"],
  "unic-ucd-version@0.9.0": ["unic-0.9.0-LICENSE-APACHE.txt", "unic-0.9.0-LICENSE-MIT.txt"],
  "webview2-com@0.38.2": ["webview2-com-LICENSE.txt"],
  "webview2-com-macros@0.8.1": ["webview2-com-macros-LICENSE.txt"],
  "webview2-com-sys@0.38.2": ["webview2-com-LICENSE.txt"],
};

/**
 * C libraries a shipped crate compiles in from source it bundles. Each is listed as its
 * own component, with the licence file from that source tree inside the crate archive.
 * A crate that ships with the feature on but whose source tree lacks the file fails the
 * generator: the binary would carry the library without its notice.
 */
export interface BundledSource {
  /** The crate that carries and compiles the source. */
  crate: string;
  /** The crate feature that turns the bundled build on. */
  feature: string;
  name: string;
  /** The source tree, relative to the crate's folder. */
  dir: string;
  /** Licence files inside `dir`; every one must exist. */
  licenceFiles: string[];
  licence: string;
  repository: string;
  /** Reads the library's own version from its source tree. */
  version: (dir: string) => string;
}

export const BUNDLED_SOURCES: BundledSource[] = [
  {
    crate: "opusic-sys",
    feature: "bundled",
    name: "libopus",
    dir: "opus",
    licenceFiles: ["COPYING"],
    licence: "BSD-3-Clause",
    repository: "https://gitlab.xiph.org/xiph/opus",
    version: (dir) => {
      const m = /PACKAGE_VERSION="([^"]+)"/.exec(readFileSync(join(dir, "package_version"), "utf8"));
      if (!m) throw new Error(`no PACKAGE_VERSION in ${join(dir, "package_version")}`);
      return m[1]!;
    },
  },
];

/**
 * Prebuilt C/C++ libraries a shipped crate downloads at build time and links into the
 * binary. Their archives carry no licence text, so the texts are pinned in
 * `scripts/licences/upstream/`, named `<pinPrefix>-<version>-<file>`. A version with no
 * pinned files fails the generator, so a bump can't ship the library without its notice.
 */
export interface PrebuiltLibrary {
  crate: string;
  feature: string;
  name: string;
  licence: string;
  repository: string;
  pinPrefix: string;
  /** Pinned file suffixes, e.g. `LICENSE.txt`; every one must exist for the version. */
  pinned: string[];
  /** The library's version for `target`, read from the crate's own files. */
  version: (crateDir: string, target: string) => string;
}

/**
 * v0.36.1: ONNX Runtime (image embeddings, `ort`). `ort-sys`'s `download-binaries`
 * fetches a static `onnxruntime.lib` and links it into `desktop.exe`; the installer
 * ships no separate DLL. Its version is in the download URL (`ms@1.24.2`) for the
 * target in `build/download/dist.txt`. The pinned texts come from Microsoft's own
 * `onnxruntime` 1.24.2 wheel on PyPI (`onnxruntime/LICENSE` and
 * `onnxruntime/ThirdPartyNotices.txt`), because the static archive carries none.
 */
export const PREBUILT_LIBRARIES: PrebuiltLibrary[] = [
  {
    crate: "ort-sys",
    feature: "download-binaries",
    name: "ONNX Runtime",
    licence: "MIT",
    repository: "https://github.com/microsoft/onnxruntime",
    pinPrefix: "onnxruntime",
    pinned: ["LICENSE.txt", "ThirdPartyNotices.txt"],
    version: (crateDir, target) => {
      const dist = readFileSync(join(crateDir, "build", "download", "dist.txt"), "utf8");
      const versions = new Set(
        dist
          .split(/\r?\n/)
          .filter((line) => line.split("\t")[1] === target)
          .map((line) => /\/ms@([0-9.]+)\//.exec(line)?.[1])
          .filter((v): v is string => !!v),
      );
      if (versions.size !== 1) {
        throw new Error(`ONNX Runtime: expected one version for ${target} in ort-sys dist.txt, found ${[...versions].join(", ") || "none"}`);
      }
      return [...versions][0]!;
    },
  },
];

/**
 * Programs a platform's bundle carries beside the app, with their pinned licence texts. Only
 * the Mac has one: whisper.cpp publishes no macOS `whisper-server`, so
 * `scripts/build-whisper-server-macos.ts` compiles it and `tauri.bundle.macos.conf.json`
 * ships it. Windows downloads its engines after install, so nothing is distributed there.
 */
export interface BundledProgram {
  target: string;
  name: string;
  version: string;
  licence: string;
  repository: string;
  /** Pinned licence files in `scripts/licences/upstream/`. */
  pinned: string[];
}

/** The whisper.cpp tag, and the commit it names, that the Mac's `whisper-server` is built from. */
export const WHISPER_CPP = { tag: "b5130", commit: "927cfce34f31707e17f2bff35c349632fb9e2c3a" };

export const BUNDLED_PROGRAMS: BundledProgram[] = [
  {
    target: "aarch64-apple-darwin",
    name: "whisper.cpp (whisper-server)",
    version: WHISPER_CPP.tag,
    licence: "MIT",
    repository: "https://github.com/ggml-org/whisper.cpp",
    pinned: [`whisper.cpp-${WHISPER_CPP.tag}-LICENSE.txt`, `whisper.cpp-${WHISPER_CPP.tag}-ThirdPartyNotices.txt`],
  },
];

/** The programs `target`'s bundle carries, as components. */
export function bundledPrograms(specs: BundledProgram[], target: string, upstreamDir: string): Component[] {
  return specs
    .filter((p) => p.target === target)
    .map((p) => ({
      kind: "c",
      name: p.name,
      version: p.version,
      licence: p.licence,
      repository: p.repository,
      files: p.pinned.map((file) => ({
        name: `${file.replace(/\.txt$/, "")} (upstream source)`,
        text: normalise(readFileSync(join(upstreamDir, file), "utf8")),
      })),
    }));
}

/**
 * Fonts the desktop bundle carries (Vite copies them into `dist/assets/`, which Tauri
 * compiles into the exe). The SIL Open Font License wants its text with every copy. A
 * font file in a built `dist/` that matches no entry fails the generator (`checkDistFonts`),
 * and a test checks every font in `apps/desktop/src/assets/fonts/` has one.
 */
export interface BundledFont {
  name: string;
  version: string;
  licence: string;
  repository: string;
  /** Matches the font's file name, as written in the source and as Vite renames it. */
  files: RegExp;
  /** Pinned licence files in `scripts/licences/upstream/`. */
  pinned: string[];
}

export const BUNDLED_FONTS: BundledFont[] = [
  {
    name: "Geist",
    version: "variable",
    licence: "OFL-1.1",
    repository: "https://github.com/vercel/geist-font",
    files: /^Geist(?:\[wght\]|_wght_)/,
    pinned: ["geist-OFL.txt"],
  },
  {
    name: "Geist Mono",
    version: "variable",
    licence: "OFL-1.1",
    repository: "https://github.com/vercel/geist-font",
    files: /^GeistMono(?:\[wght\]|_wght_)/,
    pinned: ["geist-OFL.txt"],
  },
  {
    name: "Newsreader",
    version: "variable, v26 from Google Fonts",
    licence: "OFL-1.1",
    repository: "https://github.com/productiontype/Newsreader",
    files: /^Newsreader(?:\[opsz,wght\]|_opsz_wght_)/,
    pinned: ["newsreader-OFL.txt"],
  },
  {
    // Pulled into the bundle by `@excalidraw/excalidraw`'s CSS; its own MIT text doesn't cover it.
    name: "Assistant",
    version: "from @excalidraw/excalidraw",
    licence: "OFL-1.1",
    repository: "https://github.com/hafontia/Assistant",
    files: /^Assistant-/,
    pinned: ["assistant-OFL.txt"],
  },
];

/**
 * v0.37.1 round 5: word lists compiled into the desktop (and the phone's bundle) as data. The
 * Hindi romanizer's `packages/shared/romanize/en-words.json` is derived from both
 * (`scripts/romanize-words.ts`); their licences want the notice with every copy.
 */
export interface BundledData {
  name: string;
  version: string;
  licence: string;
  repository: string;
  /** Pinned licence files in `scripts/licences/upstream/`. */
  pinned: string[];
}

export const BUNDLED_DATA: BundledData[] = [
  {
    name: "CMU Pronouncing Dictionary",
    version: "cmusphinx/cmudict master, 2026-12-12",
    licence: "BSD-2-Clause",
    repository: "https://github.com/cmusphinx/cmudict",
    pinned: ["cmudict-LICENSE.txt"],
  },
  {
    name: "SCOWL",
    version: "2020.12.07",
    licence: "LicenseRef-SCOWL",
    repository: "http://wordlist.aspell.net",
    pinned: ["scowl-2020.12.07-Copyright.txt"],
  },
  {
    // v0.37.1 round 7: common Hindi words (`packages/shared/romanize/hi-frequent.json`).
    name: "FrequencyWords (Hindi)",
    version: "content/2018/hi, OpenSubtitles 2018",
    licence: "CC-BY-SA-4.0",
    repository: "https://github.com/hermitdave/FrequencyWords",
    pinned: ["frequencywords-hi-CC-BY-SA-4.0.txt"],
  },
];

/** The word lists as components, with their pinned licence texts. */
export function bundledData(specs: BundledData[], upstreamDir: string): Component[] {
  return specs.map((d) => ({
    kind: "data",
    name: d.name,
    version: d.version,
    licence: d.licence,
    repository: d.repository,
    files: d.pinned.map((file) => ({
      name: `${file.replace(/\.txt$/, "")} (upstream source)`,
      text: normalise(readFileSync(join(upstreamDir, file), "utf8")),
    })),
  }));
}

/**
 * v0.40: the model files setup downloads, from the notices the phone shows (`MODEL_NOTICES`). The
 * credit and the citation the authors ask for travel with the licence text. That list also holds the
 * word lists, which `BUNDLED_DATA` already covers, so the caller leaves those out.
 */
export function modelNotices(notices: readonly ModelNotice[]): Component[] {
  return notices.map((n) => {
    const licence = Object.keys(LICENCE_NAMES).find((id) => LICENCE_NAMES[id] === n.licenceName);
    if (!licence) throw new Error(`${n.title}: no SPDX id for "${n.licenceName}" in LICENCE_NAMES`);
    const [, name, version] = /^(.+) (\d[\d.]*)$/.exec(n.title) ?? [];
    if (!name || !version) throw new Error(`${n.title}: a model notice's title must end in its version`);
    const credit = [n.credit, n.links.map((l) => `${l.label}: ${l.url}`).join("\n"), n.citation].filter(Boolean).join("\n\n");
    return {
      kind: "model",
      name: name,
      version,
      licence,
      repository: n.links[0]?.url ?? null,
      files: [
        { name: "Licence", text: normalise(n.licenceText) },
        { name: "Credit and citation", text: normalise(credit) },
      ],
    };
  });
}

const FONT_FILE = /\.(?:woff2?|ttf|otf)$/i;

/** The fonts as components, with their pinned licence texts. */
export function bundledFonts(specs: BundledFont[], upstreamDir: string): Component[] {
  return specs.map((f) => ({
    kind: "font",
    name: f.name,
    version: f.version,
    licence: f.licence,
    repository: f.repository,
    files: f.pinned.map((file) => ({
      name: `${file.replace(/\.txt$/, "")} (upstream source)`,
      text: normalise(readFileSync(join(upstreamDir, file), "utf8")),
    })),
  }));
}

/** Every font file under `dir` (recursively) that no entry in `specs` covers. */
export function unlistedFonts(dir: string, specs: BundledFont[]): string[] {
  if (!existsSync(dir)) return [];
  const out: string[] = [];
  const walk = (d: string) => {
    for (const n of readdirSync(d)) {
      const p = join(d, n);
      if (statSync(p).isDirectory()) walk(p);
      else if (FONT_FILE.test(n) && !specs.some((f) => f.files.test(n))) out.push(n);
    }
  };
  walk(dir);
  return out.sort(compare);
}

/**
 * v0.40: what `speech-server-*.exe` is made of (`apps/desktop/native/speech-server`), a program the
 * Windows installer carries beside `desktop.exe`. Its source is downloaded at build time and is in
 * no crate, so the texts are pinned in `scripts/licences/upstream/`, by the version the build itself
 * pins: a new version with no pinned text fails the generator. `scripts/build-speech-server.ts`
 * compares the texts that have a `source` with the source it compiled.
 */
export interface EnginePart {
  name: string;
  licence: string;
  repository: string;
  /** Which pinned version the part moves with. */
  from: "transcribe.cpp" | "cpp-httplib";
  /** Pinned file name, `VERSION` standing for that version. */
  pinned: string;
  /** Where the text is in transcribe.cpp's source. */
  source?: string;
}

const GGML = "https://github.com/ggml-org/ggml";

export const ENGINE_PARTS: EnginePart[] = [
  {
    name: "transcribe.cpp",
    licence: "MIT",
    repository: "https://github.com/handy-computer/transcribe.cpp",
    from: "transcribe.cpp",
    pinned: "transcribe.cpp-VERSION-LICENSE.txt",
    source: "LICENSE",
  },
  {
    name: "ggml (in transcribe.cpp)",
    licence: "MIT",
    repository: GGML,
    from: "transcribe.cpp",
    pinned: "transcribe.cpp-VERSION-ggml-LICENSE.txt",
    source: "ggml/LICENSE",
  },
  {
    name: "miniz (in transcribe.cpp)",
    licence: "MIT",
    repository: "https://github.com/richgel999/miniz",
    from: "transcribe.cpp",
    pinned: "transcribe.cpp-VERSION-miniz-LICENSE.txt",
    source: "src/third_party/miniz/LICENSE",
  },
  {
    name: "Silero VAD segmentation (in transcribe.cpp)",
    licence: "MIT",
    repository: "https://github.com/snakers4/silero-vad",
    from: "transcribe.cpp",
    pinned: "transcribe.cpp-VERSION-silero_vad-LICENSE.txt",
    source: "src/third_party/silero_vad/LICENSE",
  },
  {
    // A ggml source file under its own copyright; the text is the comment at its top.
    name: "llamafile matrix kernels (in ggml)",
    licence: "MIT",
    repository: "https://github.com/Mozilla-Ocho/llamafile",
    from: "transcribe.cpp",
    pinned: "transcribe.cpp-VERSION-sgemm-LICENSE.txt",
    source: "ggml/src/ggml-cpu/llamafile/sgemm.cpp",
  },
  {
    // ggml's ops.cpp names the copyright and the licence only; the text is the project's own.
    name: "YaRN (in ggml)",
    licence: "MIT",
    repository: "https://github.com/jquesnelle/yarn",
    from: "transcribe.cpp",
    pinned: "yarn-LICENSE.txt",
  },
  {
    name: "cpp-httplib",
    licence: "MIT",
    repository: "https://github.com/yhirose/cpp-httplib",
    from: "cpp-httplib",
    pinned: "cpp-httplib-VERSION-LICENSE.txt",
  },
];

const ENGINE_PINS = {
  "transcribe.cpp": {
    file: "apps/mobile/modules/transcribe-cpp/android/cmake/TranscribeCppSource.cmake",
    variable: "TRANSCRIBE_CPP_VERSION",
  },
  "cpp-httplib": { file: "apps/desktop/native/speech-server/CMakeLists.txt", variable: "HTTPLIB_VERSION" },
} as const;

/** The version the engine's build pins for `from`, read from its CMake file. */
export function engineVersion(root: string, from: EnginePart["from"]): string {
  const { file, variable } = ENGINE_PINS[from];
  const m = new RegExp(`^set\\(${variable} "([^"]+)"\\)`, "m").exec(readFileSync(join(root, file), "utf8"));
  if (!m) throw new Error(`no ${variable} in ${file}`);
  return m[1]!;
}

const pinnedEngineFile = (root: string, part: EnginePart) => part.pinned.replace("VERSION", engineVersion(root, part.from));

/** The engine's parts as components, with their pinned licence texts. */
export function engineComponents(root: string, upstreamDir: string, parts: EnginePart[] = ENGINE_PARTS): Component[] {
  return parts.map((part) => {
    const file = pinnedEngineFile(root, part);
    const path = join(upstreamDir, file);
    if (!existsSync(path)) throw new Error(`${part.name}: speech-server is built from a version with no pinned ${file} in ${upstreamDir}`);
    return {
      kind: "c",
      name: part.name,
      version: engineVersion(root, part.from),
      licence: part.licence,
      repository: part.repository,
      files: [{ name: `${file.replace(/\.txt$/, "")} (upstream source)`, text: normalise(readFileSync(path, "utf8")) }],
    };
  });
}

/** Pinned files whose text is not in the transcribe.cpp source at `sourceDir` that was compiled. */
export function stalePinnedTexts(root: string, sourceDir: string): string[] {
  return ENGINE_PARTS.filter((part) => {
    if (!part.source) return false;
    const pinned = normalise(readFileSync(join(root, "scripts/licences/upstream", pinnedEngineFile(root, part)), "utf8"));
    let text = normalise(readFileSync(join(sourceDir, part.source), "utf8"));
    if (part.source.endsWith(".cpp")) text = text.replace(/^\/\/ ?/gm, "").slice(0, pinned.length);
    return text !== pinned;
  }).map((part) => pinnedEngineFile(root, part));
}

const isWindows = (target: string) => target.includes("-windows-");

/**
 * `resources/bin/` is bundled whole. Beside its README it may hold the Hindi speech engine
 * (`ENGINE_EXES`, listed by `engineComponents`), in the Windows installer only. Anything else, such
 * as a fetched `llama-server` (`scripts/fetch-llama-server.ps1`), would ship with no notice, so it
 * fails the generator.
 */
export function unexpectedBinaries(binDir: string, target: string): string[] {
  if (!existsSync(binDir)) return [];
  const allowed = ["README.md", ...(isWindows(target) ? ENGINE_EXES : [])];
  return readdirSync(binDir).filter((n) => !allowed.includes(n)).sort(compare);
}

/** The engine as components for `target`; the Mac app has no engine. */
export function engineFor(target: string, root: string, upstreamDir: string): Component[] {
  return isWindows(target) ? engineComponents(root, upstreamDir) : [];
}

export type LicenceFile = { name: string; text: string };
export type Component = {
  kind: LicenceKind;
  name: string;
  version: string;
  licence: string | null;
  repository: string | null;
  files: LicenceFile[];
};

export type CargoPackage = {
  id: string;
  name: string;
  version: string;
  license: string | null;
  license_file: string | null;
  repository: string | null;
  source: string | null;
  manifest_path: string;
};
export type CargoMetadata = {
  packages: CargoPackage[];
  resolve: {
    root: string | null;
    nodes: {
      id: string;
      features?: string[];
      deps: { pkg: string; dep_kinds: { kind: string | null; target: string | null }[] }[];
    }[];
  };
};

/** A shipped crate plus the features it was resolved with. */
export type ShippedCrate = CargoPackage & { features: string[] };

/** Case-insensitive first, ordinal second: deterministic on every OS and locale. */
export function compare(a: string, b: string): number {
  const [la, lb] = [a.toLowerCase(), b.toLowerCase()];
  if (la !== lb) return la < lb ? -1 : 1;
  return a < b ? -1 : a > b ? 1 : 0;
}

/** LF endings, no trailing blank lines: a CRLF checkout must render the same bytes as CI. */
export function normalise(text: string): string {
  return text.replace(/\r\n?/g, "\n").replace(/\s+$/, "");
}

/** Top-level licence, copying, copyright and notice files in `dir`, plus a declared one. */
export function licenceFiles(dir: string, declared?: string | null): LicenceFile[] {
  const names = existsSync(dir)
    ? readdirSync(dir).filter((n) => LICENCE_FILE.test(n) && statSync(join(dir, n)).isFile())
    : [];
  const declaredName = declared?.replaceAll("\\", "/");
  if (declaredName && !names.includes(declaredName) && existsSync(join(dir, declaredName))) names.push(declaredName);
  return names.sort(compare).map((name) => ({ name, text: normalise(readFileSync(join(dir, name), "utf8")) }));
}

/** The pinned upstream copies for `name@version`, read from `upstreamDir`. */
export function upstreamLicenceFiles(name: string, version: string, upstreamDir: string): LicenceFile[] {
  return (UPSTREAM_LICENCES[`${name}@${version}`] ?? []).map((file) => ({
    name: `${file.slice(file.lastIndexOf("-LICENSE") + 1, -4)} (upstream source)`,
    text: normalise(readFileSync(join(upstreamDir, file), "utf8")),
  }));
}

/** External crates reached from `roots` over normal edges. Path crates are ours, walked but not listed. */
export function shippedCrates(meta: CargoMetadata, roots: string[]): ShippedCrate[] {
  const byId = new Map(meta.packages.map((p) => [p.id, p]));
  const nodes = new Map(meta.resolve.nodes.map((n) => [n.id, n]));
  const stack = roots.map((name) => {
    const root = meta.packages.find((p) => p.name === name && p.source === null);
    if (!root) throw new Error(`shipped root crate ${name} is not a workspace package`);
    return root.id;
  });
  const seen = new Set<string>();
  while (stack.length > 0) {
    const id = stack.pop()!;
    if (seen.has(id)) continue;
    seen.add(id);
    for (const dep of nodes.get(id)?.deps ?? []) {
      // `kind: null` is a normal edge; "dev" and "build" never reach the binary.
      if (dep.dep_kinds.some((k) => k.kind === null)) stack.push(dep.pkg);
    }
  }
  return [...seen]
    .map((id) => ({ ...byId.get(id)!, features: nodes.get(id)?.features ?? [] }))
    .filter((p) => p.source !== null)
    .sort((a, b) => compare(a.name, b.name) || compare(a.version, b.version));
}

/** The C libraries `crates` compile in, from `specs`, with their licence texts. */
export function bundledSources(crates: ShippedCrate[], specs: BundledSource[]): Component[] {
  const out: Component[] = [];
  for (const spec of specs) {
    for (const c of crates.filter((k) => k.name === spec.crate && k.features.includes(spec.feature))) {
      const dir = join(dirname(c.manifest_path), spec.dir);
      const files = spec.licenceFiles.map((name) => {
        const path = join(dir, name);
        if (!existsSync(path)) {
          throw new Error(`${spec.name}: ${c.name}@${c.version} ships its source but not ${spec.dir}/${name}`);
        }
        return { name, text: normalise(readFileSync(path, "utf8")) };
      });
      out.push({
        kind: "c",
        name: spec.name,
        version: spec.version(dir),
        licence: spec.licence,
        repository: spec.repository,
        files,
      });
    }
  }
  return out;
}

/** The prebuilt libraries `crates` link in, with their pinned licence texts. */
export function prebuiltLibraries(
  crates: ShippedCrate[],
  specs: PrebuiltLibrary[],
  target: string,
  upstreamDir: string,
): Component[] {
  const out: Component[] = [];
  for (const spec of specs) {
    for (const c of crates.filter((k) => k.name === spec.crate && k.features.includes(spec.feature))) {
      const version = spec.version(dirname(c.manifest_path), target);
      const files = spec.pinned.map((suffix) => {
        const file = `${spec.pinPrefix}-${version}-${suffix}`;
        const path = join(upstreamDir, file);
        if (!existsSync(path)) {
          throw new Error(`${spec.name} ${version} (${c.name}@${c.version}) has no pinned ${file} in ${upstreamDir}`);
        }
        return { name: `${suffix.replace(/\.txt$/, "")} (upstream release)`, text: normalise(readFileSync(path, "utf8")) };
      });
      out.push({ kind: "c", name: spec.name, version, licence: spec.licence, repository: spec.repository, files });
    }
  }
  return out;
}

type PackageJson = {
  name?: string;
  version?: string;
  private?: boolean;
  license?: string | { type?: string };
  licenses?: { type?: string }[];
  repository?: string | { url?: string };
  dependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
  peerDependenciesMeta?: Record<string, { optional?: boolean }>;
};

const readJson = (dir: string) => JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as PackageJson;

/** Node's lookup: `node_modules/<name>` in `from` and each parent. Real paths, so bun's store resolves. */
function resolvePackage(name: string, from: string): string | null {
  for (let dir = from; ; dir = dirname(dir)) {
    const candidate = join(dir, "node_modules", name);
    if (existsSync(join(candidate, "package.json"))) return realpathSync(candidate);
    if (dirname(dir) === dir) return null;
  }
}

function npmLicence(p: PackageJson): string | null {
  const licence =
    typeof p.license === "string" ? p.license : (p.license?.type ?? p.licenses?.map((l) => l.type).join(" OR "));
  return licence || null;
}

function npmRepository(p: PackageJson): string | null {
  const url = typeof p.repository === "string" ? p.repository : p.repository?.url;
  return url ? url.replace(/^git\+/, "") : null;
}

/**
 * Packages reached from `appDir`'s production dependencies. Private packages and our own
 * workspace packages (`@tesseract/*`) are walked, not listed.
 */
export function bundledJs(appDir: string, buildOnly: Set<string>): Component[] {
  const found = new Map<string, Component>();
  const visited = new Set<string>();
  const visit = (dir: string) => {
    if (visited.has(dir)) return;
    visited.add(dir);
    const p = readJson(dir);
    const ours = p.private || p.name?.startsWith("@tesseract/");
    if (!ours && p.name) {
      found.set(dir, {
        kind: "npm",
        name: p.name,
        version: p.version ?? "unknown",
        licence: npmLicence(p),
        repository: npmRepository(p),
        files: licenceFiles(dir),
      });
    }
    const required = Object.keys(p.dependencies ?? {});
    const optional = [
      ...Object.keys(p.optionalDependencies ?? {}),
      ...Object.keys(p.peerDependencies ?? {}).filter((n) => !p.peerDependenciesMeta?.[n]?.optional),
    ];
    for (const name of [...required, ...optional]) {
      // `@types/*` is declarations only; nothing of it reaches the bundle.
      if (buildOnly.has(name) || name.startsWith("@types/")) continue;
      const at = resolvePackage(name, dir);
      if (at) visit(at);
      else if (required.includes(name)) throw new Error(`${p.name ?? dir} depends on ${name}, which is not installed`);
    }
  };
  visit(realpathSync(appDir));
  return [...found.values()].sort((a, b) => compare(a.name, b.name) || compare(a.version, b.version));
}

/** Licence ids in an SPDX expression, exceptions after `WITH` dropped. */
export function licenceIds(expression: string): string[] {
  const tokens = expression.replaceAll("/", " OR ").match(/[^\s()]+/g) ?? [];
  const ids = tokens.filter((t, i) => !/^(?:AND|OR|WITH)$/i.test(t) && tokens[i - 1]?.toUpperCase() !== "WITH");
  return [...new Set(ids)];
}

/** Expand SPDX ids; keep OR choices and AND obligations from the package metadata. */
export function licenceNames(expression: string): string {
  let afterWith = false;
  return expression.replaceAll("/", " OR ").replace(/[^\s()]+/g, (token) => {
    if (token === "OR" || token === "AND" || token === "WITH") {
      afterWith = token === "WITH";
      return token;
    }
    const exception = afterWith;
    afterWith = false;
    const name = (exception ? LICENCE_EXCEPTIONS : LICENCE_NAMES)[token];
    if (!name) throw new Error(`unknown SPDX licence ${exception ? "exception" : "id"} ${token}`);
    return `${name} (${token})`;
  });
}

/** Crates, then bundled C, then npm; each by name, then version. */
const KIND_ORDER: Record<LicenceKind, number> = { crate: 0, c: 1, npm: 2, font: 3, data: 4, model: 5 };

function sortComponents(components: Component[]): Component[] {
  return [...components].sort(
    (a, b) =>
      KIND_ORDER[a.kind] - KIND_ORDER[b.kind] || compare(a.name, b.name) || compare(a.version, b.version),
  );
}

const label = (c: Component) => `${c.kind} ${c.name} ${c.version}`;
const rule = (char: string) => char.repeat(78);

/** The notices file. Identical texts print once; a package shipping none gets the canonical text. */
export function render(components: Component[], canonical: Record<string, string>): string {
  const sorted = sortComponents(components);
  const texts = new Map<string, { id: number; name: string; users: string[] }>();
  const appendix = new Set<string>();
  const entries = sorted.map((c) => {
    const lines = [label(c), `  Licence: ${c.licence ? licenceNames(c.licence) : "none declared"}`];
    if (c.repository) lines.push(`  Repository: ${c.repository}`);
    if (c.files.length > 0) {
      const refs = c.files.map((f) => {
        let entry = texts.get(f.text);
        if (!entry) texts.set(f.text, (entry = { id: texts.size + 1, name: f.name, users: [] }));
        entry.users.push(label(c));
        return `[${entry.id}] ${f.name}`;
      });
      lines.push(`  Licence texts: ${refs.join(", ")}`);
    } else {
      const ids = c.licence ? licenceIds(c.licence) : [];
      const urls = ids.map((id) => `https://spdx.org/licenses/${id}.html`);
      for (const id of ids) if (canonical[id]) appendix.add(id);
      lines.push(
        urls.length > 0
          ? `  Licence texts: licence text not shipped by package; see ${urls.join(", ")}`
          : "  Licence texts: none shipped and no licence declared",
      );
    }
    return lines.join("\n");
  });

  const out = [
    "THIRD-PARTY NOTICES FOR TESSERACT",
    "",
    "Tesseract includes the third-party components listed below. Each one remains",
    "under its declared licence. OR means a choice; AND means both apply. The",
    "licence names and identifiers come from SPDX. Texts come from component",
    "archives or pinned upstream source; canonical texts cover remaining gaps.",
    "",
    "This file is generated at build time from the production dependency graphs",
    "for this release.",
    "",
    rule("="),
    `Components (${sorted.length})`,
    rule("="),
    "",
    entries.join("\n\n"),
    "",
    rule("="),
    "Licence texts",
    rule("="),
  ];
  for (const [text, { id, name, users }] of texts) {
    out.push("", rule("-"), `[${id}] ${name}`, `Used by: ${users.join(", ")}`, rule("-"), "", text);
  }
  if (appendix.size > 0) {
    out.push("", rule("="), "Canonical licence texts, for components that ship none", rule("="));
    for (const id of [...appendix].sort(compare)) out.push("", rule("-"), id, rule("-"), "", canonical[id]!);
  }
  return `${out.join("\n")}\n`;
}

/** About's licence list: the same components and texts as `render`, as data. */
export function catalogue(components: Component[], canonical: Record<string, string>): ThirdPartyLicences {
  const texts: LicenceText[] = [];
  const index = new Map<string, number>();
  const intern = (name: string, text: string) => {
    const identity = `${name}\u0000${text}`;
    let at = index.get(identity);
    if (at === undefined) index.set(identity, (at = texts.push({ name, text }) - 1));
    return at;
  };
  const list = sortComponents(components).map((c): LicenceComponent => {
    const ids = c.files.length > 0 || !c.licence ? [] : licenceIds(c.licence).filter((id) => canonical[id]);
    return {
      kind: c.kind,
      name: c.name,
      version: c.version,
      licence: c.licence,
      licenceName: c.licence ? licenceNames(c.licence) : null,
      repository: c.repository,
      texts:
        c.files.length > 0
          ? c.files.map((f) => intern(f.name, f.text))
          : ids.map((id) => intern(id, canonical[id]!)),
      canonical: c.files.length === 0 && ids.length > 0,
    };
  });
  return { components: list, texts };
}

/** `<id>.txt` files in `dir` as canonical SPDX texts, keyed by id. */
export function canonicalTexts(dir: string): Record<string, string> {
  return Object.fromEntries(
    readdirSync(dir)
      .filter((n) => n.endsWith(".txt"))
      .map((n) => [n.slice(0, -4), normalise(readFileSync(join(dir, n), "utf8"))]),
  );
}
