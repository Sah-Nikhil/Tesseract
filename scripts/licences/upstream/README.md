# Upstream licence files

These published crate archives declare a licence in `Cargo.toml` but omit the licence file
kept at their repository root. `scripts/third-party-notices.ts` uses the upstream file from
each archive's published commit (`.cargo_vcs_info.json`) when the archive has none. Each
copy is pinned to its package version in `UPSTREAM_LICENCES` (`scripts/lib/third-party-notices.ts`);
recheck the source before changing a version. The first five rows were copied from takyon's
generator, which pins the same versions.

| Packages | Upstream source at the published commit |
| --- | --- |
| `alloc-stdlib@0.2.4` | [Dropbox LICENSE](https://github.com/dropbox/rust-alloc-no-stdlib/blob/ae42d22078b98549e987d2f03d12df7b984fde47/LICENSE) |
| Five `unic-*` crates at `0.9.0` | [Apache](https://github.com/open-i18n/rust-unic/blob/5878605364af97a3358368a6eaef02104af2e016/LICENSE-APACHE), [MIT](https://github.com/open-i18n/rust-unic/blob/5878605364af97a3358368a6eaef02104af2e016/LICENSE-MIT) |
| `webview2-com@0.38.2`, `webview2-com-sys@0.38.2` | [MIT](https://github.com/wravery/webview2-rs/blob/b74dc5e2b394044bea5191052868ce7a106c202c/LICENSE) |
| `webview2-com-macros@0.8.1` | [MIT](https://github.com/wravery/webview2-rs/blob/dffa41a8a46d3f5565eefbff2de57d38d399f158/LICENSE) |
| `clipboard-win@5.4.1` | [BSL-1.0](https://github.com/DoumanAsh/clipboard-win/blob/3b27cf2bfd1adcfa6e0264eb51c1025ddaf0f342/LICENSE) |
| Nine `symphonia*` crates at `0.5.5` | [MPL-2.0](https://github.com/pdeljanov/Symphonia/blob/6d533f26150953a882a6a111ebd13f0abf7129d5/LICENSE) |
| `sqlite-vec@0.1.9` | [Apache](https://github.com/asg017/sqlite-vec/blob/v0.1.9/LICENSE-APACHE), [MIT](https://github.com/asg017/sqlite-vec/blob/v0.1.9/LICENSE-MIT) (tag `v0.1.9`, commit `e9f598abfa0c06b328d8fe5da9c3760cce74be10`; the archive has no `.cargo_vcs_info.json`) |
| `whisper.cpp` `b5130` (the Mac bundle's `whisper-server`) | [MIT](https://github.com/ggml-org/whisper.cpp/blob/927cfce34f31707e17f2bff35c349632fb9e2c3a/LICENSE), and the notices of the libraries it compiles in, copied from `examples/server/httplib.h`, `examples/json.hpp`, `examples/miniaudio.h` and `examples/stb_vorbis.c` at the same commit |

## Left on the canonical text

These ship no licence file and none was found upstream at the published commit, so the
generator falls back to the canonical SPDX text in `scripts/licences/` (copied from the
[SPDX License List](https://github.com/spdx/license-list-data)). None of these omissions
changes the licence the package declares.

- `pdf-extract@0.7.12`, `type1-encoding-parser@0.1.1`, `adobe-cmap-parser@0.4.1` (MIT): no
  licence file in their repositories at the published commits.
- `selectors@0.36.1` (MPL-2.0): no licence file at its published commit; its source header
  links to Mozilla's MPL-2.0 text.
- npm: `@excalidraw/excalidraw@0.18.1`, the older `@radix-ui/*` releases Excalidraw pulls in,
  and `react-remove-scroll-bar@2.3.8` (all MIT) publish without a licence file.
- Mac build only: the `objc2*`, `block2`, `dispatch2` and `mac-notification-sys` crates.
  Not yet checked upstream; pin them here when they are.

## Bundled C source

libopus is not pinned here. `opusic-sys` carries its source in the crate archive, and the
generator reads `opus/COPYING` from there (`BUNDLED_SOURCES`), so the notice always matches
the libopus version the build compiles.

## Prebuilt libraries

ONNX Runtime is linked into `desktop.exe` from a static library `ort-sys` downloads
(`download-binaries`); that archive carries no licence text, so both files are pinned here
per version (`PREBUILT_LIBRARIES`). A new version with no pinned files fails the generator.

| Files | Source |
| --- | --- |
| `onnxruntime-1.24.2-LICENSE.txt`, `onnxruntime-1.24.2-ThirdPartyNotices.txt` | `onnxruntime/LICENSE` and `onnxruntime/ThirdPartyNotices.txt` inside Microsoft's [`onnxruntime` 1.24.2 wheel on PyPI](https://pypi.org/project/onnxruntime/1.24.2/) (`onnxruntime-1.24.2-cp313-cp313-win_amd64.whl`, SHA-256 `1fd824ee4f6fb811bc47ffec2b25f129f31a087214ca91c8b4f6fda32962b78f`, checked 2026-12-05). The GitHub repository URL answered 404 that day, so the release package was the source. |

## The Hindi speech engine

The Windows installer carries `speech-server-avx2.exe` and `speech-server-x64.exe` (v0.40), compiled
from `apps/desktop/native/speech-server`. Everything in them is listed from `ENGINE_PARTS`, with the
version read from the build's own CMake files, so a new version with no pinned text fails the
generator. `scripts/build-speech-server.ts` also compares the first five files with the source it
compiled, and fails if the exe links a library nobody listed.

| Files | Source |
| --- | --- |
| `transcribe.cpp-0.5.2-LICENSE.txt` | `LICENSE` in [transcribe.cpp at `af4ea6d`](https://github.com/handy-computer/transcribe.cpp/tree/af4ea6d44ebf23ab6b70b6d698b8bb50d2ec3982), the archive the build pins by SHA-256 |
| `transcribe.cpp-0.5.2-ggml-LICENSE.txt`, `-miniz-LICENSE.txt`, `-silero_vad-LICENSE.txt` | `ggml/LICENSE`, `src/third_party/miniz/LICENSE` and `src/third_party/silero_vad/LICENSE` in the same archive |
| `transcribe.cpp-0.5.2-sgemm-LICENSE.txt` | the comment at the top of `ggml/src/ggml-cpu/llamafile/sgemm.cpp` in the same archive (Mozilla's own copyright, MIT) |
| `yarn-LICENSE.txt` | [jquesnelle/yarn `LICENSE`](https://github.com/jquesnelle/yarn/blob/master/LICENSE), master on 2026-12-23. ggml's `ops.cpp` has a function based on it and names only the copyright and "MIT". |
| `cpp-httplib-0.20.1-LICENSE.txt` | [cpp-httplib `LICENSE`](https://github.com/yhirose/cpp-httplib/blob/v0.20.1/LICENSE) at tag `v0.20.1` |

## Programs the installer does not carry

llama.cpp's `llama-server` and whisper.cpp's `whisper-server` are not listed: the installer
ships no copy; the app downloads them from their own
GitHub releases at run time, which carry their own licences. The generator fails if
`resources/bin/` holds anything but its README and the speech engine (`unexpectedBinaries`), so a fetched `llama-server` can't
ship unlisted.

## Fonts

Listed from `BUNDLED_FONTS`; a font in a built `dist/` that matches no entry fails the generator.

| Files | Fonts | Source |
| --- | --- | --- |
| `geist-OFL.txt` | Geist, Geist Mono (`apps/desktop/src/assets/fonts/`) | [vercel/geist-font `OFL.txt`](https://github.com/vercel/geist-font/blob/bace39d826763ea7b2eb8c0035ee0ed791c865c8/OFL.txt) at `bace39d` (2026-11-04). The fonts were added 2026-07-13; the licence is the same SIL OFL 1.1, the copyright line's year may differ from the copy shipped then. |
| `assistant-OFL.txt` | Assistant (pulled in by `@excalidraw/excalidraw`'s CSS) | [google/fonts `ofl/assistant/OFL.txt`](https://github.com/google/fonts/blob/89c9db01508963eb8b48a171c8baf2ef750c5bd9/ofl/assistant/OFL.txt) at `89c9db0`. |

## Word lists

v0.37.1 round 5: the Hindi romanizer's English word list (`packages/shared/romanize/en-words.json`,
written by `scripts/romanize-words.ts`) is derived from two word lists, listed from `BUNDLED_DATA`
on the desktop and in `WORD_LIST_NOTICES` on the phone (Settings → About → Model notices).

| Files | Word list | Source |
| --- | --- | --- |
| `cmudict-LICENSE.txt` | CMU Pronouncing Dictionary (BSD-2-Clause style) | [cmusphinx/cmudict `LICENSE`](https://github.com/cmusphinx/cmudict/blob/master/LICENSE), master as downloaded 2026-12-12 with `cmudict.dict`. |
| `scowl-2020.12.07-Copyright.txt` | SCOWL 2020.12.07, sizes 10–35 (permissive, Kevin Atkinson) | `Copyright` in `scowl-2020.12.07.tar.gz` from [SourceForge](https://downloads.sourceforge.net/project/wordlist/SCOWL/2020.12.07/scowl-2020.12.07.tar.gz), downloaded 2026-12-12. |
| `frequencywords-hi-CC-BY-SA-4.0.txt` | FrequencyWords Hindi (`content/2018/hi/hi_full.txt`, OpenSubtitles 2018), the source of `hi-frequent.json` (v0.37.1 round 7); CC BY-SA 4.0 for content | An attribution header (written here) and the [CC BY-SA 4.0 legal code](https://creativecommons.org/licenses/by-sa/4.0/legalcode.txt), downloaded 2026-12-13. The repository's `LICENSE` (MIT) covers its code only; its README gives the content licence. |
