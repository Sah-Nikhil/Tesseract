// v0.36.1 (ADR-0056): the third-party notices generator. Pure parts run against fixture
// metadata and temp folders; the last block checks the real repo's wiring (the pinned
// files exist, the bundle config ships the notices, every release build uses it).

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import {
  BUNDLED_DATA,
  BUNDLED_FONTS,
  BUNDLED_PROGRAMS,
  BUNDLED_SOURCES,
  ENGINE_PARTS,
  PREBUILT_LIBRARIES,
  UPSTREAM_LICENCES,
  bundledData,
  bundledFonts,
  bundledPrograms,
  bundledJs,
  bundledSources,
  engineComponents,
  engineFor,
  modelNotices,
  stalePinnedTexts,
  unexpectedBinaries,
  unlistedFonts,
  canonicalTexts,
  catalogue,
  licenceFiles,
  licenceNames,
  prebuiltLibraries,
  render,
  shippedCrates,
  type CargoMetadata,
  type Component,
  type ShippedCrate,
} from "./third-party-notices";
import { ENGINE_EXES } from "./engine-build";
import { MODEL_NOTICES, SRAVAANI_15_NOTICE } from "../../packages/shared/src/model-notices";
import { WORD_LIST_NOTICES } from "../../packages/shared/src/word-list-notices";

const ROOT = resolve(import.meta.dir, "../..");
const WINDOWS = "x86_64-pc-windows-msvc";
const MAC = "aarch64-apple-darwin";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "tesseract-notices-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function write(path: string, text: string) {
  mkdirSync(join(dir, path, ".."), { recursive: true });
  writeFileSync(join(dir, path), text);
}

const BSD3 = "Copyright Xiph.Org\n\nRedistribution and use in source and binary forms, with or without\nmodification, are permitted";

describe("licenceFiles", () => {
  test("v0_36_1 finds every top-level licence, copying and notice file, sorted", () => {
    write("LICENSE-MIT", "mit\r\n");
    write("license-apache-2.0", "apache");
    write("COPYING", "copying");
    write("NOTICE", "notice");
    write("README.md", "not a licence");
    write("src/LICENSE", "nested, not top level");
    expect(licenceFiles(dir).map((f) => f.name)).toEqual(["COPYING", "license-apache-2.0", "LICENSE-MIT", "NOTICE"]);
  });

  test("v0_36_1 a CRLF checkout reads the same text as CI's LF one", () => {
    write("LICENSE", "line one\r\nline two\r\n\r\n");
    expect(licenceFiles(dir)).toEqual([{ name: "LICENSE", text: "line one\nline two" }]);
  });
});

/** Metadata for `desktop` → a normal dep, a dev dep, a build dep, and a path crate in between. */
function metadata(): CargoMetadata {
  const pkg = (id: string, source: string | null, manifest = join(dir, id, "Cargo.toml")) => ({
    id,
    name: id,
    version: "1.0.0",
    license: "MIT",
    license_file: null,
    repository: null,
    source,
    manifest_path: manifest,
  });
  const normal = [{ kind: null, target: null }];
  return {
    packages: [
      pkg("desktop", null),
      pkg("ours", null),
      pkg("shipped", "registry"),
      pkg("opusic-sys", "registry"),
      pkg("devonly", "registry"),
      pkg("buildonly", "registry"),
      pkg("deep", "registry"),
    ],
    resolve: {
      root: null,
      nodes: [
        {
          id: "desktop",
          deps: [
            { pkg: "ours", dep_kinds: normal },
            { pkg: "devonly", dep_kinds: [{ kind: "dev", target: null }] },
            { pkg: "buildonly", dep_kinds: [{ kind: "build", target: null }] },
          ],
        },
        {
          id: "ours",
          deps: [
            { pkg: "shipped", dep_kinds: normal },
            { pkg: "opusic-sys", dep_kinds: normal },
          ],
        },
        { id: "shipped", deps: [{ pkg: "deep", dep_kinds: normal }] },
        { id: "opusic-sys", features: ["bundled"], deps: [] },
        { id: "devonly", deps: [{ pkg: "deep", dep_kinds: normal }] },
        { id: "buildonly", deps: [] },
        { id: "deep", deps: [] },
      ],
    },
  };
}

describe("shippedCrates", () => {
  test("v0_36_1 follows normal edges only, through path crates, listing registry crates", () => {
    const names = shippedCrates(metadata(), ["desktop"]).map((c) => c.name);
    expect(names).toEqual(["deep", "opusic-sys", "shipped"]);
  });

  test("v0_36_1 carries each crate's resolved features", () => {
    const opus = shippedCrates(metadata(), ["desktop"]).find((c) => c.name === "opusic-sys");
    expect(opus?.features).toEqual(["bundled"]);
  });

  test("v0_36_1 a root that is not a workspace crate fails loudly", () => {
    expect(() => shippedCrates(metadata(), ["tesseract"])).toThrow("not a workspace package");
  });
});

/** A fake `opusic-sys` archive holding bundled libopus source. */
function opusCrate(features: string[], withCopying = true): ShippedCrate {
  write("opusic-sys/Cargo.toml", "[package]");
  write("opusic-sys/opus/package_version", 'PACKAGE_VERSION="1.6.1"\n');
  if (withCopying) write("opusic-sys/opus/COPYING", `${BSD3}\r\n`);
  return {
    id: "opusic-sys",
    name: "opusic-sys",
    version: "0.7.9",
    license: "BSD-3-Clause",
    license_file: null,
    repository: null,
    source: "registry",
    manifest_path: join(dir, "opusic-sys/Cargo.toml"),
    features,
  };
}

describe("bundledSources", () => {
  test("v0_36_1 libopus is listed as its own component with its own BSD-3 COPYING", () => {
    expect(bundledSources([opusCrate(["bundled"])], BUNDLED_SOURCES)).toEqual([
      {
        kind: "c",
        name: "libopus",
        version: "1.6.1",
        licence: "BSD-3-Clause",
        repository: "https://gitlab.xiph.org/xiph/opus",
        files: [{ name: "COPYING", text: BSD3 }],
      },
    ]);
  });

  test("v0_36_1 a crate built without its bundled feature lists no C library", () => {
    expect(bundledSources([opusCrate([])], BUNDLED_SOURCES)).toEqual([]);
  });

  test("v0_36_1 bundled source without its licence file fails the generator", () => {
    expect(() => bundledSources([opusCrate(["bundled"], false)], BUNDLED_SOURCES)).toThrow("opus/COPYING");
  });
});

/** A fake `ort-sys` archive whose dist.txt names ONNX Runtime builds per target. */
function ortCrate(features: string[], distLines: string[]): ShippedCrate {
  write("ort-sys/Cargo.toml", "[package]");
  write("ort-sys/build/download/dist.txt", `${distLines.join("\r\n")}\r\n`);
  return {
    id: "ort-sys",
    name: "ort-sys",
    version: "2.0.0-rc.12",
    license: "MIT OR Apache-2.0",
    license_file: null,
    repository: null,
    source: "registry",
    manifest_path: join(dir, "ort-sys/Cargo.toml"),
    features,
  };
}

const WIN = "x86_64-pc-windows-msvc";
const DIST = [
  `none\t${WIN}\thttps://cdn.pyke.io/0/pyke:ort-rs/ms@1.24.2/${WIN}.tar.lzma2\tabc`,
  `cu12\t${WIN}\thttps://cdn.pyke.io/0/pyke:ort-rs/ms@1.24.2/${WIN}+cu12.tar.lzma2\tdef`,
  `none\t${MAC}\thttps://cdn.pyke.io/0/pyke:ort-rs/ms@1.24.2/${MAC}.tar.lzma2\tghi`,
];

describe("macos bundled programs", () => {
  const upstream = join(import.meta.dir, "../licences/upstream");

  test("macos whisper-server is listed for the Mac build only, with every notice it carries", () => {
    expect(bundledPrograms(BUNDLED_PROGRAMS, WIN, upstream)).toEqual([]);
    const [whisper, ...rest] = bundledPrograms(BUNDLED_PROGRAMS, MAC, upstream);
    expect(rest).toEqual([]);
    const text = whisper!.files.map((f) => f.text).join("\n");
    for (const holder of ["The ggml authors", "Yuji Hirose", "Niels Lohmann", "David Reid", "Sean Barrett"]) {
      expect(text).toContain(holder);
    }
  });

  test("macos every program the Mac bundle config ships has an entry, and the base configs name none", () => {
    const src = join(import.meta.dir, "../../apps/desktop/src-tauri");
    const bins = (name: string) => JSON.parse(readFileSync(join(src, name), "utf8")).bundle?.externalBin ?? [];
    expect(bins("tauri.bundle.macos.conf.json")).toEqual(["binaries/whisper-server"]);
    expect(BUNDLED_PROGRAMS.filter((p) => p.target === MAC).length).toBe(1);
    // A missing external binary fails every cargo build, clippy and test run.
    for (const name of ["tauri.conf.json", "tauri.macos.conf.json", "tauri.bundle.conf.json"]) expect(bins(name)).toEqual([]);
  });
});

describe("prebuiltLibraries", () => {
  function pins(version: string) {
    write(`upstream/onnxruntime-${version}-LICENSE.txt`, "MIT License\r\n\r\nCopyright (c) Microsoft Corporation\r\n");
    write(`upstream/onnxruntime-${version}-ThirdPartyNotices.txt`, "THIRD PARTY SOFTWARE NOTICES AND INFORMATION\n");
  }

  test("v0_36_1 ONNX Runtime is listed with its pinned licence and third-party notices", () => {
    pins("1.24.2");
    expect(prebuiltLibraries([ortCrate(["download-binaries"], DIST)], PREBUILT_LIBRARIES, WIN, join(dir, "upstream"))).toEqual([
      {
        kind: "c",
        name: "ONNX Runtime",
        version: "1.24.2",
        licence: "MIT",
        repository: "https://github.com/microsoft/onnxruntime",
        files: [
          { name: "LICENSE (upstream release)", text: "MIT License\n\nCopyright (c) Microsoft Corporation" },
          { name: "ThirdPartyNotices (upstream release)", text: "THIRD PARTY SOFTWARE NOTICES AND INFORMATION" },
        ],
      },
    ]);
  });

  test("v0_36_1 a bumped ONNX Runtime with no pinned texts fails the generator", () => {
    pins("1.24.2");
    const bumped = DIST.map((l) => l.replace("ms@1.24.2", "ms@1.25.0"));
    expect(() =>
      prebuiltLibraries([ortCrate(["download-binaries"], bumped)], PREBUILT_LIBRARIES, WIN, join(dir, "upstream")),
    ).toThrow("onnxruntime-1.25.0-LICENSE.txt");
  });

  test("v0_36_1 the ONNX Runtime version is read for the build's own target", () => {
    pins("1.24.2");
    const lines = [DIST[0]!, DIST[2]!.replace("ms@1.24.2", "ms@1.23.0")];
    expect(() =>
      prebuiltLibraries([ortCrate(["download-binaries"], lines)], PREBUILT_LIBRARIES, MAC, join(dir, "upstream")),
    ).toThrow("onnxruntime-1.23.0-LICENSE.txt");
    expect(() => prebuiltLibraries([ortCrate(["download-binaries"], [DIST[0]!])], PREBUILT_LIBRARIES, MAC, join(dir, "upstream"))).toThrow(
      "found none",
    );
  });

  test("v0_36_1 ort without download-binaries lists no ONNX Runtime", () => {
    expect(prebuiltLibraries([ortCrate([], DIST)], PREBUILT_LIBRARIES, WIN, join(dir, "upstream"))).toEqual([]);
  });

  // Skipped, visibly, where the cargo registry isn't extracted (CI's Linux typecheck job).
  test.skipIf(!shippedCratesFromLock("ort-sys"))("v0_36_1 the real repo pins ONNX Runtime's texts for the version ort-sys downloads", () => {
    const sys = shippedCratesFromLock("ort-sys")!;
    for (const target of [WIN, MAC]) {
      const version = PREBUILT_LIBRARIES[0]!.version(sys, target);
      for (const suffix of PREBUILT_LIBRARIES[0]!.pinned) {
        expect(existsSync(join(ROOT, "scripts/licences/upstream", `onnxruntime-${version}-${suffix}`))).toBe(true);
      }
    }
  });
});

/** The registry folder of the locked version of `name`, or null when it isn't fetched. */
function shippedCratesFromLock(name: string): string | null {
  const lock = readFileSync(join(ROOT, "apps/desktop/src-tauri/Cargo.lock"), "utf8");
  const m = new RegExp(`name = "${name}"\\r?\\nversion = "([^"]+)"`).exec(lock);
  if (!m) return null;
  const home = process.env.CARGO_HOME ?? join(process.env.USERPROFILE ?? process.env.HOME ?? "", ".cargo");
  const src = join(home, "registry", "src");
  if (!existsSync(src)) return null;
  for (const index of readdirSync(src)) {
    const candidate = join(src, index, `${name}-${m[1]}`);
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

describe("licenceNames", () => {
  test("v0_36_1 expands ids and exceptions, keeping OR and AND", () => {
    expect(licenceNames("Apache-2.0 WITH LLVM-exception OR MIT")).toBe(
      "Apache License 2.0 (Apache-2.0) WITH LLVM Exception (LLVM-exception) OR MIT License (MIT)",
    );
    expect(licenceNames("MIT/Apache-2.0")).toBe("MIT License (MIT) OR Apache License 2.0 (Apache-2.0)");
  });

  test("v0_36_1 an unknown licence id fails instead of shipping unnamed", () => {
    expect(() => licenceNames("GPL-3.0-only")).toThrow("unknown SPDX licence id GPL-3.0-only");
  });
});

describe("render and catalogue", () => {
  const libopus: Component = {
    kind: "c",
    name: "libopus",
    version: "1.6.1",
    licence: "BSD-3-Clause",
    repository: null,
    files: [{ name: "COPYING", text: BSD3 }],
  };
  const a: Component = { kind: "crate", name: "a", version: "1", licence: "MIT", repository: null, files: [{ name: "LICENSE", text: "shared" }] };
  const b: Component = { kind: "npm", name: "b", version: "2", licence: "MIT", repository: null, files: [{ name: "LICENSE", text: "shared" }] };
  const bare: Component = { kind: "npm", name: "bare", version: "3", licence: "MIT", repository: null, files: [] };
  const canonical = { MIT: "canonical MIT text" };

  test("v0_36_1 the notices text carries libopus's BSD-3 text", () => {
    const text = render([b, libopus, a], canonical);
    expect(text).toContain("c libopus 1.6.1");
    expect(text).toContain('BSD 3-Clause "New" or "Revised" License (BSD-3-Clause)');
    expect(text).toContain(BSD3);
  });

  test("v0_36_1 the list orders crates, then C, then npm, shares identical texts and falls back to canonical", () => {
    const list = catalogue([bare, b, libopus, a], canonical);
    expect(list.components.map((c) => `${c.kind}:${c.name}`)).toEqual(["crate:a", "c:libopus", "npm:b", "npm:bare"]);
    const [ca, cl, cb, cbare] = list.components;
    expect(ca!.texts).toEqual(cb!.texts);
    expect(list.texts[cl!.texts[0]!]).toEqual({ name: "COPYING", text: BSD3 });
    expect(cbare!.canonical).toBe(true);
    expect(list.texts[cbare!.texts[0]!]).toEqual({ name: "MIT", text: "canonical MIT text" });
  });
});

describe("bundledJs", () => {
  function pkg(path: string, json: object, licence?: string) {
    write(`${path}/package.json`, JSON.stringify(json));
    if (licence) write(`${path}/LICENSE`, licence);
  }

  test("v0_36_1 walks production deps, skipping dev deps, build-only and our own packages", () => {
    pkg("app", {
      name: "@tesseract/desktop",
      private: true,
      dependencies: { "@tesseract/shared": "*", lib: "*", "@tailwindcss/vite": "*" },
      devDependencies: { devtool: "*" },
    });
    pkg("app/node_modules/@tesseract/shared", { name: "@tesseract/shared", dependencies: { inner: "*" } });
    pkg("app/node_modules/lib", { name: "lib", version: "1.0.0", license: "MIT" }, "lib licence");
    pkg("app/node_modules/inner", { name: "inner", version: "2.0.0", license: { type: "ISC" } });
    pkg("app/node_modules/@tailwindcss/vite", { name: "@tailwindcss/vite", version: "4.0.0" });
    pkg("app/node_modules/devtool", { name: "devtool", version: "9.0.0" });
    const found = bundledJs(join(dir, "app"), new Set(["@tailwindcss/vite"]));
    expect(found.map((c) => `${c.name}@${c.version} ${c.licence}`)).toEqual(["inner@2.0.0 ISC", "lib@1.0.0 MIT"]);
    expect(found[1]!.files).toEqual([{ name: "LICENSE", text: "lib licence" }]);
  });

  test("v0_36_1 type declarations are not listed as shipped", () => {
    pkg("app", { name: "@tesseract/desktop", private: true, dependencies: { lib: "*" } });
    pkg("app/node_modules/lib", { name: "lib", version: "1.0.0", license: "MIT", dependencies: { "@types/lib": "*" } });
    pkg("app/node_modules/@types/lib", { name: "@types/lib", version: "1.0.0", license: "MIT" });
    expect(bundledJs(join(dir, "app"), new Set()).map((c) => c.name)).toEqual(["lib"]);
  });

  test("v0_36_1 a required dependency that is not installed fails", () => {
    pkg("app", { name: "@tesseract/desktop", private: true, dependencies: { missing: "*" } });
    expect(() => bundledJs(join(dir, "app"), new Set())).toThrow("missing, which is not installed");
  });
});

describe("the repo's wiring", () => {
  test("v0_36_1 every pinned upstream licence file and canonical text exists", () => {
    for (const files of Object.values(UPSTREAM_LICENCES)) {
      for (const f of files) expect(existsSync(join(ROOT, "scripts/licences/upstream", f))).toBe(true);
    }
    const canonical = canonicalTexts(join(ROOT, "scripts/licences"));
    for (const id of ["MIT", "Apache-2.0", "MPL-2.0"]) expect(canonical[id]?.length ?? 0).toBeGreaterThan(500);
  });

  test("v0_36_1 the bundle config ships the notices and every base resource, and runs the generator", () => {
    const src = join(ROOT, "apps/desktop/src-tauri");
    const base = JSON.parse(readFileSync(join(src, "tauri.conf.json"), "utf8"));
    const bundle = JSON.parse(readFileSync(join(src, "tauri.bundle.conf.json"), "utf8"));
    // `--config` is a JSON merge patch applied after the platform configs too: an array
    // replaces whatever came before, so it must repeat every resource any of them lists.
    for (const name of readdirSync(src).filter((n) => /^tauri\..*\.?conf\.json$/.test(n) && n !== "tauri.bundle.conf.json")) {
      const conf = JSON.parse(readFileSync(join(src, name), "utf8"));
      for (const r of (conf.bundle?.resources ?? []) as string[]) expect(bundle.bundle.resources).toContain(r);
    }
    expect(bundle.bundle.resources).toContain("THIRD_PARTY_NOTICES.txt");
    expect(bundle.bundle.resources).toContain("THIRD_PARTY_NOTICES.json");
    // The build first, so the generator's font check reads this build's own `dist/`.
    expect(bundle.build.beforeBuildCommand).toBe(`${base.build.beforeBuildCommand} && bun ../../scripts/third-party-notices.ts`);
    // A missing resource fails every cargo build, clippy and test run.
    expect(readFileSync(join(src, "tauri.conf.json"), "utf8")).not.toContain("THIRD_PARTY_NOTICES");
  });

  test("v0_36_1 every release build of the installer uses the bundle config", () => {
    const release = readFileSync(join(ROOT, ".github/workflows/release.yml"), "utf8");
    const local = readFileSync(join(ROOT, "scripts/release-desktop.ts"), "utf8");
    // Any form of a Tauri build step: `run tauri build`, `bunx tauri build`, `tauri-action`.
    const builds = release
      .split("\n")
      .filter((l) => !l.trim().startsWith("#"))
      .filter((l) => /tauri build|tauri-action/.test(l));
    expect(builds.length).toBe(2); // Windows and Mac
    for (const line of builds) expect(line).toContain("--config src-tauri/tauri.bundle.conf.json");
    // The Mac build also carries `whisper-server`, which has to be compiled first.
    const mac = builds.find((l) => l.includes("aarch64-apple-darwin"))!;
    expect(mac).toContain("--config src-tauri/tauri.bundle.macos.conf.json");
    expect(release.indexOf("bun run whisper:macos")).toBeGreaterThan(-1);
    expect(release.indexOf("bun run whisper:macos")).toBeLessThan(release.indexOf(mac));
    expect(local).toContain('"--config", "src-tauri/tauri.bundle.conf.json"');
  });

  test("v0_36_1 every font the desktop bundles has a licence entry and its text is pinned", () => {
    expect(unlistedFonts(join(ROOT, "apps/desktop/src/assets/fonts"), BUNDLED_FONTS)).toEqual([]);
    for (const f of BUNDLED_FONTS) {
      for (const file of f.pinned) expect(readFileSync(join(ROOT, "scripts/licences/upstream", file), "utf8")).toContain("SIL Open Font License");
    }
  });

  test("v0_37_1 the romanizer's word lists are listed with their pinned licence texts (round 5)", () => {
    const data = bundledData(BUNDLED_DATA, join(ROOT, "scripts/licences/upstream"));
    expect(data.map((d) => `${d.kind}:${d.name} ${d.licence}`)).toEqual([
      "data:CMU Pronouncing Dictionary BSD-2-Clause",
      "data:SCOWL LicenseRef-SCOWL",
      "data:FrequencyWords (Hindi) CC-BY-SA-4.0",
    ]);
    expect(data[2]!.files[0]!.text).toContain("Attribution-ShareAlike 4.0 International");
    expect(data[0]!.files[0]!.text).toContain("Carnegie Mellon University");
    expect(data[1]!.files[0]!.text).toContain("Kevin Atkinson");
    expect(licenceNames("LicenseRef-SCOWL")).toContain("SCOWL");
    // The generated word list says where it came from.
    const words = readFileSync(join(ROOT, "packages/shared/romanize/en-words.json"), "utf8");
    expect(words).toContain("CMU Pronouncing Dictionary");
    expect(words).toContain("SCOWL 2020.12.07");
  });

  test("v0_36_1 resources/bin ships nothing but its README and the Hindi engine (v0.40)", () => {
    expect(unexpectedBinaries(join(ROOT, "apps/desktop/src-tauri/resources/bin"), WINDOWS)).toEqual([]);
  });

  test("v0_40 everything in the Hindi engine has the pinned licence text of the version it is built from", () => {
    const parts = engineComponents(ROOT, join(ROOT, "scripts/licences/upstream"));
    expect(parts.length).toBe(ENGINE_PARTS.length);
    const text = (name: string) => parts.find((p) => p.name.startsWith(name))!.files[0]!.text;
    expect(text("transcribe.cpp")).toContain("The transcribe.cpp authors");
    expect(text("ggml")).toContain("The ggml authors");
    expect(text("miniz")).toContain("Rich Geldreich");
    expect(text("Silero VAD")).toContain("Silero Team");
    expect(text("llamafile")).toContain("Copyright 2024 Mozilla Foundation");
    expect(text("YaRN")).toContain("Jeffrey Quesnelle");
    expect(text("cpp-httplib")).toContain("yhirose");
    for (const p of parts) expect(p.files[0]!.text).toContain("Permission is hereby granted, free of charge");
  });

  test("v0_40 the generator lists the engine and refuses a Windows installer without it", () => {
    const generator = readFileSync(join(ROOT, "scripts/third-party-notices.ts"), "utf8");
    expect(generator).toContain("...engineFor(TARGET, ROOT");
    expect(generator).toMatch(/BUNDLING && TARGET\.includes\("-windows-"\) \? missingEngineExes\(bin\) : \[\]/);
    expect(generator).toMatch(/if \(missing\.length > 0\) \{\s*throw new Error/);
    expect(engineFor(WINDOWS, ROOT, join(ROOT, "scripts/licences/upstream")).length).toBe(ENGINE_PARTS.length);
    expect(engineFor(MAC, ROOT, join(ROOT, "scripts/licences/upstream"))).toEqual([]);
  });

  test("v0_40 the downloaded speech models are listed with licence, credit and citation", () => {
    const generator = readFileSync(join(ROOT, "scripts/third-party-notices.ts"), "utf8");
    expect(generator).toContain("...modelNotices(MODEL_NOTICES.filter((n) => !WORD_LIST_NOTICES.includes(n)))");
    const models = modelNotices(MODEL_NOTICES.filter((n) => !WORD_LIST_NOTICES.includes(n)));
    expect(models.map((m) => `${m.name} ${m.version} ${m.licence}`)).toContain("SraVaani 1.5 MIT");
    const files = models.find((m) => m.version === "1.5")!.files.map((f) => f.text);
    expect(files[0]).toBe(SRAVAANI_15_NOTICE.licenceText);
    expect(files[1]).toContain(SRAVAANI_15_NOTICE.credit);
    expect(files[1]).toContain(SRAVAANI_15_NOTICE.citation!);
    expect(() => modelNotices([{ ...SRAVAANI_15_NOTICE, licenceName: "Some licence" }])).toThrow("no SPDX id");
  });
});

describe("fonts and bundled binaries", () => {
  test("v0_36_1 a font in a built dist with no entry is reported, Vite's renamed files are matched", () => {
    write("dist/assets/Geist_wght_-a1b2.woff2", "");
    write("dist/assets/GeistMono_wght_-c3d4.woff2", "");
    write("dist/assets/Assistant-Regular-e5f6.woff2", "");
    write("dist/assets/Virgil-Regular-0000.woff2", "");
    write("dist/assets/index.js", "");
    expect(unlistedFonts(join(dir, "dist"), BUNDLED_FONTS)).toEqual(["Virgil-Regular-0000.woff2"]);
    expect(unlistedFonts(join(dir, "missing"), BUNDLED_FONTS)).toEqual([]);
  });

  test("v0_36_1 each font is listed with its pinned OFL text", () => {
    write("upstream/geist-OFL.txt", "Copyright The Geist Project Authors\r\nSIL Open Font License\r\n");
    write("upstream/assistant-OFL.txt", "Copyright The Assistant Project Authors\n");
    write("upstream/newsreader-OFL.txt", "Copyright The Newsreader Project Authors\n");
    const fonts = bundledFonts(BUNDLED_FONTS, join(dir, "upstream"));
    expect(fonts.map((f) => `${f.kind}:${f.name} ${f.licence}`)).toEqual([
      "font:Geist OFL-1.1",
      "font:Geist Mono OFL-1.1",
      "font:Newsreader OFL-1.1",
      "font:Assistant OFL-1.1",
    ]);
    expect(fonts[0]!.files).toEqual([
      { name: "geist-OFL (upstream source)", text: "Copyright The Geist Project Authors\nSIL Open Font License" },
    ]);
  });

  test("v0_36_1 anything unlisted in resources/bin is reported", () => {
    write("bin/README.md", "");
    expect(unexpectedBinaries(join(dir, "bin"), WINDOWS)).toEqual([]);
    write("bin/llama-server.exe", "");
    write("bin/ggml.dll", "");
    expect(unexpectedBinaries(join(dir, "bin"), WINDOWS)).toEqual(["ggml.dll", "llama-server.exe"]);
  });

  test("v0_40 the Hindi engine belongs in the Windows installer and nowhere else", () => {
    for (const exe of ENGINE_EXES) write(`bin/${exe}`, "");
    expect(unexpectedBinaries(join(dir, "bin"), WINDOWS)).toEqual([]);
    expect(unexpectedBinaries(join(dir, "bin"), MAC)).toEqual([...ENGINE_EXES].sort());
  });

  test("v0_40 an engine built from a version with no pinned licence text fails the generator", () => {
    expect(() => engineComponents(ROOT, join(dir, "empty"))).toThrow("no pinned transcribe.cpp-");
  });

  test("v0_40 a pinned text that is not the compiled source's is reported", () => {
    for (const part of ENGINE_PARTS) {
      if (!part.source) continue;
      const pinned = engineComponents(ROOT, join(ROOT, "scripts/licences/upstream"), [part])[0]!.files[0]!.text;
      const asSource = part.source.endsWith(".cpp") ? `${pinned.replace(/^/gm, "// ")}\n\n#include "sgemm.h"\n` : pinned;
      write(`src/${part.source}`, asSource.replace(/\n/g, "\r\n"));
    }
    expect(stalePinnedTexts(ROOT, join(dir, "src"))).toEqual([]);
    write("src/ggml/LICENSE", "Another licence");
    expect(stalePinnedTexts(ROOT, join(dir, "src"))).toEqual([expect.stringMatching(/^transcribe\.cpp-.*-ggml-LICENSE\.txt$/)]);
  });
});
