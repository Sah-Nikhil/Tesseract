// One-tap AI setup (docs/plans/one-tap-ai-setup.md, ADR-0058, ADR-0060): the speech-model
// catalog, the languages setup offers, and the pure ranker that turns a device profile, the
// user's languages and a Fast / Balanced / Accurate preference into one speech candidate: a
// (runtime, model) pair (ADR-0058's 2026-12-07 amendment). The same model on two runtimes is two
// candidates, each with its own measured speed and memory.
//
// Pure, no platform imports: the phone runs it during setup, the tests run it under bun, and the
// desktop can read the same catalog. The current baseline model (large-v3-turbo Q5_0) is not
// described here — it is read from `ai-setup/whisper-turbo.json`, the artifact the Windows
// installer also consumes, so the two devices can never disagree on its bytes or hash.
//
// **Every number in `SPEECH_MEASUREMENTS` must come from a recorded lab run** (exact device,
// runtime build, decoder settings and sample set). The rows below come from the December 2026
// phone lab (`docs/research/voice-transcription/PHONE_LAB_2026_12.md`); each row names the run
// files it was read from. A phone with no applicable row keeps the conservative rules (step 3
// and 4 of `rankSpeechModels`) instead of ranking on invented figures.

import sravaani15Json from '../ai-setup/sravaani-1.5.json';
import whisperTurboJson from '../ai-setup/whisper-turbo.json';

/** A downloadable file, as the installers see it. `sha256` is lowercase hex. */
export interface ModelArtifact {
  id: string;
  filename: string;
  url: string;
  bytes: number;
  sha256: string;
}

/** Validates the shape of an artifact read from JSON. Throws on anything malformed, so a bad
 *  catalog edit fails the test suite instead of a download on someone's phone. */
export function parseModelArtifact(raw: unknown): ModelArtifact {
  if (typeof raw !== 'object' || raw === null) throw new Error('model artifact: not an object');
  const r = raw as Record<string, unknown>;
  const { id, filename, url, bytes, sha256 } = r;
  if (typeof id !== 'string' || id === '') throw new Error('model artifact: missing id');
  if (typeof filename !== 'string' || !/^[A-Za-z0-9._-]+$/.test(filename)) {
    throw new Error(`model artifact ${id}: filename must be a plain file name`);
  }
  if (typeof url !== 'string' || !url.startsWith('https://')) {
    throw new Error(`model artifact ${id}: url must be https`);
  }
  if (typeof bytes !== 'number' || !Number.isInteger(bytes) || bytes <= 0) {
    throw new Error(`model artifact ${id}: bytes must be a positive integer`);
  }
  if (typeof sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(sha256)) {
    throw new Error(`model artifact ${id}: sha256 must be 64 lowercase hex characters`);
  }
  return { id, filename, url, bytes, sha256 };
}

/** The slider. */
export type SpeechPreference = 'fast' | 'balanced' | 'accurate';
export const SPEECH_PREFERENCES: readonly SpeechPreference[] = ['fast', 'balanced', 'accurate'];
export const DEFAULT_SPEECH_PREFERENCE: SpeechPreference = 'balanced';

export function parseSpeechPreference(raw: unknown): SpeechPreference {
  return SPEECH_PREFERENCES.find((p) => p === raw) ?? DEFAULT_SPEECH_PREFERENCE;
}

/** The two jobs a phone transcript can do (ADR-0049/0058): a short-window draft the desktop
 *  replaces, and a full-window transcript that is final. A candidate must pass every role it
 *  can be given; in Both and Phone modes that is both of them. */
export type SpeechRole = 'draft' | 'final';
export const SPEECH_ROLES: readonly SpeechRole[] = ['draft', 'final'];

/** The whisper.rn version the phone ships, as the lab's meta files name it. A measurement's
 *  build identity is the longer `WHISPER_RN_BUILD`, which also pins the patch and native code. */
export const PHONE_SPEECH_RUNTIME = 'whisper.rn@0.7.4';

/**
 * The speech runtimes a candidate can need (ADR-0058, 2026-12-07 amendment). `whisper.rn` runs
 * Whisper and Parakeet TDT; `transcribe.cpp` runs T3 Code's GGUF catalog (Nemotron and others).
 * Which of them a phone build actually contains is not decided here: the build declares it
 * (`SpeechDeviceProfile.runtimes`), and a candidate on a runtime the build lacks is filtered out
 * with a stated reason.
 */
export type SpeechRuntime = 'whisper.rn' | 'transcribe.cpp';
export const SPEECH_RUNTIMES: readonly SpeechRuntime[] = ['whisper.rn', 'transcribe.cpp'];

/**
 * A runtime as one exact native build. A measurement counts only on the build it was recorded
 * with: another build (an upgrade, another patch, the same tag compiled with other CPU flags) is
 * a different speed and memory figure, so its rows are ignored until it is measured again. A
 * phone build declares the builds it ships (`SpeechDeviceProfile.runtimes`).
 */
export interface SpeechRuntimeBuild {
  runtime: SpeechRuntime;
  build: string;
}

/**
 * whisper.rn as the lab measured it and the phone ships it: version 0.7.4, the first 12 hex of
 * the SHA-256 of `patches/whisper.rn@0.7.4.patch`, the whisper.cpp it bundles and the CPU
 * library variant it loaded (`rnwhisper_v8fp16_va_2`). `scripts/lib/speech-runtime-build.test.ts`
 * fails when the patch file or the pinned version changes, so a rebuilt runtime cannot keep
 * using these rows without being measured again.
 */
export const WHISPER_RN_BUILD = 'whisper.rn@0.7.4+patch.306ac0f8a838+whisper.cpp.96ec4d9+v8fp16_va';

/**
 * transcribe.cpp as the lab built it (`tmp/transcribe-lab/PIN.txt`): tag v0.5.2, commit
 * af4ea6d, ggml 2ca32666 with transcribe.cpp's patches, `-march=armv8.2-a+fp16`, with the chip's
 * integer dot-product and matrix instructions off. ADR-0058 requires the production build to be
 * measured with them on; that build gets its own string and its own rows.
 */
export const TRANSCRIBE_CPP_LAB_BUILD = 'transcribe.cpp@0.5.2+af4ea6d+ggml.2ca32666+armv8.2-a.fp16+dotprod0+i8mm0';

/** The CPU builds of the production transcribe.cpp module (`modules/transcribe-cpp`): one `.so`
 *  per variant, chosen per phone from `/proc/cpuinfo` (`TranscribeCppNative.kt`). There is no
 *  i8mm build: removed 2026-12-10 (ADR-0058), it was slower than dotprod on the phone with the
 *  same transcripts. */
export type TranscribeCppCpuVariant = 'armv8' | 'dotprod';

/** ggml-cpu's `-march` per variant, as `modules/transcribe-cpp/android/CMakeLists.txt` sets it
 *  (`TCPP_ARCH_<variant>`; `scripts/lib/speech-runtime-build.test.ts` checks they match). */
export const TRANSCRIBE_CPP_CPU_MARCH: Readonly<Record<TranscribeCppCpuVariant, string>> = {
  armv8: 'armv8-a',
  dotprod: 'armv8.2-a+fp16+dotprod',
};

/** The production module's pin and patch level (`TranscribeCppSource.cmake`): tag, commit, the
 *  ggml transcribe.cpp vendors at that commit, and the revision of the ggml abort hook the build
 *  adds. The scan test fails when the CMake pin moves without this. */
export const TRANSCRIBE_CPP_PRODUCTION_PIN = 'transcribe.cpp@0.5.2+af4ea6d+ggml.2ca32666+aborthook.1';

/**
 * The first 12 hex of the content hash of the module's own native wrapper
 * (`scripts/lib/transcribe-cpp-wrapper-hash.ts`: `android/CMakeLists.txt`, `cmake/`,
 * `src/main/cpp/`, `src/main/java/`, line endings normalised), the way `WHISPER_RN_BUILD` carries
 * its patch hash. That code chooses word timestamps, re-runs a rejected language hint and groups
 * lines, so a change there is a different build: `scripts/lib/speech-runtime-build.test.ts`
 * fails until this is updated, and rows recorded on the old string stop counting.
 */
export const TRANSCRIBE_CPP_WRAPPER_HASH = '0d8fbe94c46c';

/**
 * A wrapper edit proven not to change what a phone runs, so the build string keeps
 * `TRANSCRIBE_CPP_WRAPPER_HASH` and its rows keep counting. Use it only with proof: the edit
 * touched no C++ a shipped variant compiles, and every shipped library rebuilt from the edited
 * source is byte-identical (SHA-256 below) to the one the rows were measured on.
 *
 * 2026-12-10: the i8mm build was removed (ADR-0058). Only `CMakeLists.txt` (the variant list
 * and comments) and `TranscribeCppNative.kt` (its i8mm entry and feature check) changed; the
 * armv8 and dotprod libraries of the rebuilt APK match lab-10's and lab-11's byte for byte.
 * Any further edit gives another source hash, and `speech-runtime-build.test.ts` fails until
 * the build hash is updated (and the rows re-measured) or a new carry-over is proven.
 */
export const TRANSCRIBE_CPP_WRAPPER_CARRY_OVER = {
  buildHash: '0d8fbe94c46c',
  sourceHash: 'bf43bddb3364',
  librarySha256: {
    armv8: '28829f126c1ac8b4e6c8410dfc898aaa913c0e80ca04c0333e05ce736b8b89f3',
    dotprod: '3235b82ba94969a9c24aaaf02e74d3d5f22ca705ebff8d84b7d74e9d0ea16567',
  },
} as const;

/**
 * v0.37 (review finding 6): the toolchain the module is compiled with — its `build.gradle` (CMake
 * arguments, ABI filters) and the NDK version the app resolves — hashed by
 * `scripts/lib/transcribe-cpp-wrapper-hash.ts` (`transcribeCppToolchainHash`) and checked by
 * `speech-runtime-build.test.ts`. `TRANSCRIBE_CPP_TOOLCHAIN_BASELINE` is the toolchain the first
 * production builds (lab-8, lab-9: NDK 27.1.12297006) were compiled with; while the two are equal
 * the build string carries no toolchain part, so rows measured on those builds keep counting. Any
 * other toolchain adds `+tc.<hash>`, a new build whose rows must be measured again.
 */
export const TRANSCRIBE_CPP_TOOLCHAIN_HASH = 'c02ba81abaa7';
export const TRANSCRIBE_CPP_TOOLCHAIN_BASELINE = 'c02ba81abaa7';

/** `+tc.<hash>` when the module's toolchain is not the baseline one, else ''. */
export function transcribeCppToolchainPart(hash: string = TRANSCRIBE_CPP_TOOLCHAIN_HASH): string {
  return hash === TRANSCRIBE_CPP_TOOLCHAIN_BASELINE ? '' : `+tc.${hash}`;
}

/** The commit the production module pins (`TranscribeCppSource.cmake`), as its `version()`
 *  prints it. */
export const TRANSCRIBE_CPP_COMMIT = 'af4ea6d44ebf23ab6b70b6d698b8bb50d2ec3982';

/**
 * The exact build a phone runs when it loads `variant` of the production module (v0.37, plan step
 * 4): the pin plus the CPU flags ggml-cpu was compiled with. A row recorded on one variant counts
 * only for phones that load that same variant: dotprod also turns on tinyBLAS for Q8_0, so its
 * speed is not armv8's. Never equal to `TRANSCRIBE_CPP_LAB_BUILD`: the lab rows describe the
 * lab-only module and stay provenance until the production build is measured.
 */
export function transcribeCppProductionBuild(variant: TranscribeCppCpuVariant): string {
  return `${TRANSCRIBE_CPP_PRODUCTION_PIN}+wrapper.${TRANSCRIBE_CPP_WRAPPER_HASH}${transcribeCppToolchainPart()}+${TRANSCRIBE_CPP_CPU_MARCH[variant].replace(/\+/g, '.')}`;
}

/**
 * Whether the loaded library is the pinned source with the ggml abort hook, from its `version()`
 * ("transcribe.cpp 0.5.2 (commit af4ea6d…; ggml abort hook); variant …"). A build made with the
 * `TRANSCRIBE_CPP_SOURCE_DIR` override is unverified and prints "NO ggml abort hook".
 */
export function isPinnedTranscribeCppLibrary(version: string | null | undefined): boolean {
  return typeof version === 'string' && version.includes(`(commit ${TRANSCRIBE_CPP_COMMIT};`) && version.includes('; ggml abort hook)');
}

/**
 * The build a run is filed under (v0.37, review finding 6): the production string for the loaded
 * variant only when the library itself says it is the pinned, hooked build; otherwise the same
 * string plus `+override`, which no phone declares, so such rows can never count.
 */
export function transcribeCppRunBuild(variant: TranscribeCppCpuVariant, version: string | null | undefined): string {
  const build = transcribeCppProductionBuild(variant);
  return isPinnedTranscribeCppLibrary(version) ? build : `${build}+override`;
}

/**
 * How the transcribe.cpp runner passes a memo's one decode language to the model
 * (`speech-language-hint.ts`; 2026-12-10):
 * - `'native'`: translated to the model's own spelling from its GGUF `general.languages`
 *   (`en` → `en-US` for Nemotron 3.5; unchanged for SraVaani, whose list is bare codes);
 * - `'none'`: no hint; the model detects the language itself.
 * Several chosen languages ('auto') send no hint in either mode. A hint can help or hurt a
 * model, so the mode is chosen per candidate and language from measurements, and a row counts
 * only for the mode it was measured with (`SpeechMeasurement.languageHint`).
 */
export type TranscribeCppLanguageHint = 'native' | 'none';
export const TRANSCRIBE_CPP_LANGUAGE_HINTS: readonly TranscribeCppLanguageHint[] = ['native', 'none'];

export function isTranscribeCppLanguageHint(v: unknown): v is TranscribeCppLanguageHint {
  return v === 'native' || v === 'none';
}

/** Whether a string is one of the module's CPU variants (a load result is checked with it). */
export function isTranscribeCppCpuVariant(v: unknown): v is TranscribeCppCpuVariant {
  return typeof v === 'string' && Object.prototype.hasOwnProperty.call(TRANSCRIBE_CPP_CPU_MARCH, v);
}

export function isTranscribeCppProductionBuild(build: string): boolean {
  return (Object.keys(TRANSCRIBE_CPP_CPU_MARCH) as TranscribeCppCpuVariant[]).some(
    (v) => transcribeCppProductionBuild(v) === build,
  );
}

/**
 * Which network a candidate's weights are, so inference can pick the right entry point inside
 * its runtime: whisper.rn has one context for Whisper (`initWhisper`) and another for Parakeet
 * TDT (`initParakeet`). transcribe.cpp reads the architecture from the GGUF itself.
 */
export type SpeechModelKind = 'whisper' | 'parakeet-tdt' | 'nemotron-asr';

// --- Languages (ADR-0060) ------------------------------------------------------------------

/** A language setup offers, by Whisper's language code. */
export interface SpeechLanguage {
  code: string;
  name: string;
}

/**
 * The languages the setup screen offers. Multilingual Whisper covers about a hundred, but most
 * of them are far above the 20% word-error cap on a phone-sized model, so the list is short:
 * English, Hindi (the user's own case), and the widely spoken languages where Whisper's
 * published error is lowest. Order is the display order and the stored order.
 */
export const SPEECH_LANGUAGES: readonly SpeechLanguage[] = [
  { code: 'en', name: 'English' },
  { code: 'hi', name: 'Hindi' },
  { code: 'es', name: 'Spanish' },
  { code: 'fr', name: 'French' },
  { code: 'de', name: 'German' },
  { code: 'pt', name: 'Portuguese' },
  { code: 'it', name: 'Italian' },
  { code: 'ja', name: 'Japanese' },
];

/** What a phone that never chose (or an install from before languages existed) speaks. */
export const DEFAULT_SPEECH_LANGUAGES: readonly string[] = ['en'];

export function speechLanguageName(code: string): string {
  return SPEECH_LANGUAGES.find((l) => l.code === code)?.name ?? code;
}

/** The stored choice, read defensively: known codes only, no repeats, in display order, and
 *  never empty (an empty choice means English, as before setup asked). */
export function parseSpeechLanguages(raw: unknown): string[] {
  const picked = Array.isArray(raw) ? raw.filter((x): x is string => typeof x === 'string') : [];
  const codes = SPEECH_LANGUAGES.map((l) => l.code).filter((code) => picked.includes(code));
  return codes.length > 0 ? codes : [...DEFAULT_SPEECH_LANGUAGES];
}

/**
 * The `language` Whisper is told to decode in. One chosen language is forced (English stays
 * 'en', exactly as before: 'auto' mis-detected accented English). Several mean Whisper must
 * detect which one each memo is in ('auto').
 */
export function speechDecodeLanguage(languages: readonly string[]): string {
  const chosen = parseSpeechLanguages(languages);
  return chosen.length === 1 ? (chosen[0] ?? 'en') : 'auto';
}

// v0.37.1: the script check after every decode (which language a wrong-script memo is decoded
// again in, and the languages Whisper detects in place of a chosen one) is `language-scripts.ts`.

/** Everything a multilingual Whisper file can transcribe, of what setup offers. An English-only
 *  (`.en`) file would list `['en']` alone and so drop out when another language is chosen. */
const MULTILINGUAL_WHISPER: readonly string[] = SPEECH_LANGUAGES.map((l) => l.code);

export interface SpeechCandidate {
  /** Stable candidate id; also the artifact id. Unique per (runtime, model): the same model on
   *  two runtimes gets two ids. The Whisper ids predate runtimes and stay unprefixed, because
   *  phones store them; newer ids start with their runtime (`wrn-`, `tc-`). */
  id: string;
  label: string;
  artifact: ModelArtifact;
  /** The runtime this candidate's measurements and inference use. */
  runtime: SpeechRuntime;
  /** The network inside that runtime (`SpeechModelKind`). */
  kind: SpeechModelKind;
  /** Languages the weights can transcribe (of `SPEECH_LANGUAGES`). This is capability only:
   *  how well, per language, comes from `SpeechMeasurement.werPctByLanguage`. */
  languages: readonly string[];
  /** Whether the transcript comes with per-line start times, which tap-to-play needs
   *  (ADR-0054). Missing means no: a model is eligible without them, but ranks lower and setup
   *  warns. Every Whisper file under whisper.rn returns segments. Parakeet under whisper.rn
   *  does not: parakeet.cpp returns one segment per call stamped t0 = 0 and t1 = the encoder
   *  frame count (one segment on the lab's 38 s clip), so the phone stores one whole-memo line. */
  perLineTimings?: boolean;
  /** transcribe.cpp only: the language-hint mode production uses (`TranscribeCppLanguageHint`),
   *  `byLanguage` overriding `default` for one decode language. Absent: `'none'`. Read through
   *  `transcribeCppLanguageHintFor`; the ranker counts a row for a language only when it was
   *  measured with that language's mode. */
  languageHint?: {
    default: TranscribeCppLanguageHint;
    byLanguage?: Readonly<Partial<Record<string, TranscribeCppLanguageHint>>>;
  };
  /** Ids of older releases of this same model. An older release stays in the catalog, so a phone
   *  that has it keeps resolving and running it, but the ranker does not pick it where this one
   *  qualifies too (`withoutSuperseded`). */
  supersedes?: readonly string[];
  /** v0.40: false for a model that writes no full stops and no capitals. At Balanced the phone then adds the
   *  ones the grammar supports (`phoneCleanVersion`). Absent: it writes its own, which are left as they are. */
  writesPunctuation?: false;
}

/** The hint mode a transcribe.cpp candidate runs `language` with in production. */
export function transcribeCppLanguageHintFor(
  c: Pick<SpeechCandidate, 'languageHint'>,
  language: string,
): TranscribeCppLanguageHint {
  return c.languageHint?.byLanguage?.[language] ?? c.languageHint?.default ?? 'none';
}

export const WHISPER_TURBO_ID = 'whisper-large-v3-turbo-q5_0';

/** Today's model on both devices. Read from the shared artifact, never restated here. */
export const WHISPER_TURBO: SpeechCandidate = {
  id: WHISPER_TURBO_ID,
  label: 'Whisper large-v3-turbo',
  artifact: parseModelArtifact(whisperTurboJson),
  runtime: 'whisper.rn',
  kind: 'whisper',
  languages: MULTILINGUAL_WHISPER,
  perLineTimings: true,
};

/** whisper.cpp's Hugging Face repo, pinned to one revision so the bytes behind a hash can
 *  never change. Sizes and hashes are the repo's LFS pointers at that revision (2026-12-05). */
const WHISPER_CPP_REV = 'https://huggingface.co/ggerganov/whisper.cpp/resolve/5359861c739e955e79d9a303bcbc70fb988958b1';

/** Lab candidates. Multilingual weights, like the baseline, so every chosen language is decoded
 *  the same way on every model. They are never selected until a recorded run in
 *  `SPEECH_MEASUREMENTS` shows they fit and pass. */
export const WHISPER_SMALL_Q5_1: SpeechCandidate = {
  id: 'whisper-small-q5_1',
  label: 'Whisper small',
  artifact: {
    id: 'whisper-small-q5_1',
    filename: 'ggml-small-q5_1.bin',
    url: `${WHISPER_CPP_REV}/ggml-small-q5_1.bin`,
    bytes: 190_085_487,
    sha256: 'ae85e4a935d7a567bd102fe55afc16bb595bdb618e11b2fc7591bc08120411bb',
  },
  runtime: 'whisper.rn',
  kind: 'whisper',
  languages: MULTILINGUAL_WHISPER,
  perLineTimings: true,
};

export const WHISPER_BASE_Q5_1: SpeechCandidate = {
  id: 'whisper-base-q5_1',
  label: 'Whisper base',
  artifact: {
    id: 'whisper-base-q5_1',
    filename: 'ggml-base-q5_1.bin',
    url: `${WHISPER_CPP_REV}/ggml-base-q5_1.bin`,
    bytes: 59_707_625,
    sha256: '422f1ae452ade6f30a004d7e5c6a43195e4433bc370bf23fac9cc591f01a8898',
  },
  runtime: 'whisper.rn',
  kind: 'whisper',
  languages: MULTILINGUAL_WHISPER,
  perLineTimings: true,
};

/** The languages setup offers that a model card lists, in setup's order. */
function offered(codes: readonly string[]): readonly string[] {
  return SPEECH_LANGUAGES.map((l) => l.code).filter((code) => codes.includes(code));
}

/**
 * Parakeet TDT 0.6B v3 Q8_0 on whisper.rn's Parakeet context. The file and its pin are the lab's
 * (`wrn:parakeet-tdt-0.6b-v3-q8_0` in `apps/mobile/src/ai/setup/labCatalog.ts`: ggml-org's repo
 * at one commit, size and hash from its LFS pointer, read 2026-12-05). Its 25 European languages
 * include none of Hindi or Japanese.
 */
export const PARAKEET_TDT_V3_Q8_0_WRN: SpeechCandidate = {
  id: 'wrn-parakeet-tdt-0.6b-v3-q8_0',
  label: 'Parakeet TDT 0.6B v3',
  artifact: parseModelArtifact({
    id: 'wrn-parakeet-tdt-0.6b-v3-q8_0',
    filename: 'ggml-parakeet-tdt-0.6b-v3-q8_0.bin',
    url: 'https://huggingface.co/ggml-org/parakeet-GGUF/resolve/35156454d1a39de06863303dd209fd2bed6ee079/ggml-parakeet-tdt-0.6b-v3-q8_0.bin',
    bytes: 668_757_119,
    sha256: '4d64e9e96c2792186d072fde0034df0ad670cf680a2f53069052ead827fd600e',
  }),
  runtime: 'whisper.rn',
  kind: 'parakeet-tdt',
  // prettier-ignore
  languages: offered(['bg', 'hr', 'cs', 'da', 'nl', 'en', 'et', 'fi', 'fr', 'de', 'el', 'hu', 'it', 'lv', 'lt', 'mt', 'pl', 'pt', 'ro', 'ru', 'sk', 'sl', 'es', 'sv', 'uk']),
  perLineTimings: false,
};

/**
 * Nemotron 3.5 ASR streaming 0.6B Q8_0 on transcribe.cpp, from T3 Code's catalog (Handy's GGUF,
 * pinned in the lab as `tc:nemotron-3.5-asr-streaming-0.6b-q8_0`). The English + Hindi pick until
 * SraVaani 1.5, and still that on the armv8 build. The phone build ships the
 * production transcribe.cpp module since plan step 4. Its first rows were measured on the lab-only
 * module (`TRANSCRIBE_CPP_LAB_BUILD`); since 2026-12-09 (lab-10) each production CPU variant has
 * its own row, and a phone counts only the row of the variant it loads (any other build is
 * filtered: "has not been measured on this build"). Per-line timings: the
 * production module asks the Parakeet family for word times and groups them into lines
 * (`tcpp_lines.h`, `lineSource: 'words'`; the lab module returned one segment per clip).
 */
export const NEMOTRON_35_STREAMING_Q8_0_TC: SpeechCandidate = {
  id: 'tc-nemotron-3.5-asr-streaming-0.6b-q8_0',
  label: 'Nemotron 3.5 ASR 0.6B',
  artifact: parseModelArtifact({
    id: 'tc-nemotron-3.5-asr-streaming-0.6b-q8_0',
    filename: 'nemotron-3.5-asr-streaming-0.6b-Q8_0.gguf',
    url: 'https://huggingface.co/handy-computer/nemotron-3.5-asr-streaming-0.6b-gguf/resolve/6d44e540bc31b0de1dbe174a3cea87f53a7f22fb/nemotron-3.5-asr-streaming-0.6b-Q8_0.gguf',
    bytes: 751_094_240,
    sha256: 'b94545b313b3223fda7b2857a52681da813935c2127643d1e9ff0c23d988089c',
  }),
  runtime: 'transcribe.cpp',
  kind: 'nemotron-asr',
  // prettier-ignore
  languages: offered(['en', 'es', 'fr', 'it', 'pt', 'nl', 'de', 'tr', 'ru', 'ar', 'hi', 'ja', 'ko', 'vi', 'uk', 'pl', 'sv', 'cs', 'nb', 'da', 'bg', 'fi', 'hr', 'sk', 'zh', 'hu', 'ro', 'et']),
  perLineTimings: true,
  // No hint until the A/B decides per language (2026-12-10): this is what every lab-10 row ran,
  // since its GGUF spells codes `en-US` / `hi-IN` and rejected the bare ISO hint on every clip.
  // `'native'` (the translated hint) needs its own measured rows to count.
  languageHint: { default: 'none' },
};

/**
 * SraVaani 1.0 Q8_0 on transcribe.cpp (v0.37, hosted 2026-12-09): ARTPARK-IISc's FastConformer TDT
 * for Indian languages (MIT), converted to transcribe.cpp's GGUF and hosted by us at
 * `V3SPER/sravaani-1.0-gguf`, pinned to one commit; size and hash are that commit's LFS pointer
 * and the lab's `tc:sravaani-1.0-q8_0` file. Superseded by SraVaani 1.5, and kept for phones that
 * have it and for the armv8 build, where 1.5 is not measured yet.
 *
 * Languages are the card's (Hindi, English and other Indian languages), of those setup offers.
 * English is a capability only: its measured error (29.7% on FLEURS) is over the 20% cap, so the
 * ranker drops it whenever English is chosen; Hindi alone is where it competes. No language token:
 * the script is automatic (Devanagari for Hindi) and the language hint has no effect. Per-line
 * timings: the production module's word-grouped lines (`lineSource: 'words'` on every lab-10
 * speech clip, several lines on the 41 s clips), as for Nemotron. Same network family as Parakeet
 * (`parakeet-tdt`); transcribe.cpp reads the architecture from the GGUF.
 *
 * Model notices (MIT text, credit and the authors' requested citation): `SRAVAANI_NOTICE`
 * (`model-notices.ts`), shown in the phone's Settings → About → Licences.
 */
export const SRAVAANI_10_Q8_0_TC: SpeechCandidate = {
  id: 'tc-sravaani-1.0-q8_0',
  label: 'SraVaani 1.0',
  artifact: parseModelArtifact({
    id: 'tc-sravaani-1.0-q8_0',
    filename: 'sravaani-1.0-Q8_0.gguf',
    url: 'https://huggingface.co/V3SPER/sravaani-1.0-gguf/resolve/28989d6c7e9dea41d41b234a5afada7aa6db82c9/sravaani-1.0-Q8_0.gguf',
    bytes: 524_326_080,
    sha256: '4d5a80ac254fcd523a27de0e60df2d10dd049b425c2114a6fa12eeb824a4b853',
  }),
  runtime: 'transcribe.cpp',
  kind: 'parakeet-tdt',
  // prettier-ignore
  languages: offered(['hi', 'kn', 'ml', 'te', 'en', 'gu', 'pa', 'or', 'bn', 'ta', 'as', 'sa', 'ne', 'mr']),
  perLineTimings: true,
  // Its GGUF lists bare ISO codes, so the native spelling is the code itself: what every lab-10
  // row ran (the hint accepted on every clip).
  languageHint: { default: 'native' },
  writesPunctuation: false,
};

/**
 * SraVaani 1.5 Q8_0 on transcribe.cpp (v0.40): the publisher's fine-tune of 1.0 (MIT), and the
 * phone's model whenever Hindi is one of the user's languages (user decision, 2026-12-23). It
 * writes English words inside Hindi in Latin letters.
 *
 * The file is `ai-setup/sravaani-1.5.json`, the one the desktop downloads, so a single edit there
 * moves both apps to another copy. Its weights must stay the ones the rows below were measured on.
 *
 * Languages are the card's (Hindi, English and other Indian languages), of those setup offers.
 * Plain English is over the error cap, so English alone never picks it; Indian-accented English,
 * which counts when Hindi is chosen too (`speechErrorKeys`), is not.
 *
 * `languageHint: 'none'`: the network has no language token, so a hint changes nothing. Sending
 * none makes one Hindi memo the same call as an English + Hindi one, which never has a hint, so
 * the measured rows stand for both.
 *
 * Model notice: `SRAVAANI_15_NOTICE` (`model-notices.ts`).
 */
export const SRAVAANI_15_Q8_0_TC: SpeechCandidate = {
  id: 'tc-sravaani-1.5-q8_0',
  label: 'SraVaani 1.5',
  artifact: parseModelArtifact({ ...sravaani15Json, id: 'tc-sravaani-1.5-q8_0' }),
  runtime: 'transcribe.cpp',
  kind: 'parakeet-tdt',
  languages: SRAVAANI_10_Q8_0_TC.languages,
  perLineTimings: true,
  languageHint: { default: 'none' },
  supersedes: [SRAVAANI_10_Q8_0_TC.id],
  writesPunctuation: false,
};

export const SPEECH_CANDIDATES: readonly SpeechCandidate[] = [
  WHISPER_TURBO,
  WHISPER_SMALL_Q5_1,
  WHISPER_BASE_Q5_1,
  PARAKEET_TDT_V3_Q8_0_WRN,
  NEMOTRON_35_STREAMING_Q8_0_TC,
  SRAVAANI_10_Q8_0_TC,
  SRAVAANI_15_Q8_0_TC,
];

/** The model setup falls back to when nothing has been measured: today's choice. */
export const BASELINE_SPEECH_ID = WHISPER_TURBO_ID;

export function speechCandidate(id: string | null | undefined): SpeechCandidate | null {
  return SPEECH_CANDIDATES.find((c) => c.id === id) ?? null;
}

// --- Hardware classes --------------------------------------------------------------------

/** A tested hardware class: the SoC and the phone's RAM size as sold. */
export interface HardwareClass {
  /** `chipKey(...)`, e.g. `qualcomm:sm7635`. */
  chip: string;
  ramGb: number;
}

const RAM_CLASSES_GB = [1, 2, 3, 4, 6, 8, 12, 16, 24, 32];

/** The RAM size a phone is sold with, from `ActivityManager.MemoryInfo.totalMem`. The kernel
 *  reports less than the physical size (firmware and carve-outs), so the class is the smallest
 *  sold size at or above the reported figure. */
export function ramClassGb(totalBytes: number | null | undefined): number | null {
  if (!totalBytes || totalBytes <= 0) return null;
  const gib = totalBytes / 2 ** 30;
  return RAM_CLASSES_GB.find((c) => c >= gib) ?? Math.ceil(gib);
}

const UNKNOWN_CHIP = /^(?:unknown|null|undefined|)$/i;

/** One key per SoC: Android 12's `Build.SOC_MANUFACTURER:SOC_MODEL`, else `Build.HARDWARE`
 *  (older phones, which name the board rather than the chip). Null when neither says anything. */
export function chipKey(
  socManufacturer: string | null | undefined,
  socModel: string | null | undefined,
  hardware: string | null | undefined,
): string | null {
  const clean = (s: string | null | undefined): string => (s ?? '').trim().toLowerCase();
  const model = clean(socModel);
  if (!UNKNOWN_CHIP.test(model)) {
    const maker = clean(socManufacturer);
    return `${UNKNOWN_CHIP.test(maker) ? 'soc' : maker}:${model}`;
  }
  const hw = clean(hardware);
  return UNKNOWN_CHIP.test(hw) ? null : `hw:${hw}`;
}


// --- Measurements --------------------------------------------------------------------------

/** One recorded lab result for one model on one hardware class. */
export interface SpeechMeasurement {
  candidateId: string;
  hardware: HardwareClass;
  /** The exact phone, e.g. `Nothing A059P (Phone (3a) Pro)`. */
  device: string;
  /** The runtime the run used; must equal its candidate's `runtime` to count. */
  runtime: SpeechRuntime;
  /** The runtime's exact build (`WHISPER_RN_BUILD`, `TRANSCRIBE_CPP_LAB_BUILD`); counts only
   *  when the phone declares that same build (`SpeechDeviceProfile.runtimes`). */
  runtimeBuild: string;
  /** Decoder settings as run, e.g. `language=en temperature=0 greedy audioCtx=512/768/0`. */
  decode: string;
  /** Production transcribe.cpp rows: the language-hint mode every clip ran with. The row counts
   *  for a language only when its candidate runs that language with this mode
   *  (`transcribeCppLanguageHintFor`), so hint-on and hint-off figures never stand in for each
   *  other. Absent on whisper.rn rows and the lab-only module's rows. */
  languageHint?: TranscribeCppLanguageHint;
  /** Sample set id (the clip list and its reference transcripts). */
  samples: string;
  /** Model file → ready context, median, ms. */
  coldLoadMs: number;
  /** Compute seconds per audio second on full-window audio, median: for the lab rows, compute ÷
   *  audio over the speech clips of 15 s or more — the cohort self-tuning measures on memos
   *  (`speedTuning.ts`: full window, at least 15 s). All measured languages pooled. */
  computeRtfFull: number;
  /** The same figure per language group, where the run measured it (`{ en, hi }`). The wait for
   *  a language set is the mean over its languages when every one is here, else
   *  `computeRtfFull` (`computeRtfFor`). */
  computeRtfFullByLanguage?: Readonly<Record<string, number>>;
  /** Peak resident memory of the app process during the run (VmHWM), bytes. */
  peakRssBytes: number;
  /** Word error rate per language over that language's clips, percent, keyed by Whisper code
   *  (`{ en: 7.9, hi: 14.2 }`), or by code and region for one accent (`en-IN`: English as Indian
   *  speakers say it; `speechErrorKeys` says when it counts). A language missing here is
   *  unmeasured for this run. Hindi is scored in Latin letters, as the app shows it, so an English
   *  word is right in either script. */
  werPctByLanguage: Readonly<Record<string, number>>;
  /** Whether the model wrote words on the silence clips. A model that invents speech where there
   *  is none is never eligible, however accurate it is on speech. */
  inventsWordsOnSilence: boolean;
  /**
   * Word error on mixed Hindi-English memos, scored against Latin-letter ("Hinglish") reference
   * transcripts after the Latin conversion step (ADR-0060). Null until that is measured. The
   * ranker does not read it yet: no model is offered as handling mixed speech until it is. The
   * slot exists so the lab can record it without another change to this shape.
   */
  mixedHiEnWerPct: number | null;
  /** Whether the run passed the quality floor for each role. */
  passes: Record<SpeechRole, boolean>;
  /** Where the run is written up, e.g. `docs/research/...md#...`. */
  record: string;
  /** Which run files each figure was read from, and when they ran (provenance). */
  source: string;
}

/** The phone every December 2026 lab row was measured on (PHONE_LAB_2026_12.md § 1). */
const LAB_PHONE_3A_PRO = {
  hardware: { chip: 'qti:sm7635', ramGb: 8 },
  device: 'Nothing A059P (Phone (3a) Pro), SM7635, 8 GB (7,789,641,728 B reported), Android SDK 37',
} as const;
const LAB_SAMPLES =
  'phone-lab-2026-12: FLEURS test, 10 English (incl. 1 noise, 1 over 30 s) and 9 Hindi speech clips; ' +
  '7 non-speech clips; tmp/ai-setup-benchmark/fixtures.json (WER per language group; hi-mixed not used)';
const LAB_RECORD = 'docs/research/voice-transcription/PHONE_LAB_2026_12.md#2-results-the-candidates-that-matter';
/** The inputs behind every row (raw-run hashes, per-clip compute/audio/load, scorer hash);
 *  `scripts/lib/speech-measurements-extract.test.ts` recomputes the rows from it. */
const LAB_EXTRACT = 'docs/research/voice-transcription/phone-lab-2026-12-rows.json';
const LAB10_RECORD = 'docs/research/voice-transcription/PHONE_LAB_2026_12.md#production-build-lab-10-2026-12-09';
const LAB_2026_12_23_RECORD = 'docs/research/voice-transcription/PHONE_LAB_2026_12.md#sravaani-15-against-nemotron-2026-12-24';
const LAB_SAMPLES_2026_12_23 = `${LAB_SAMPLES}; word error in Hindi and Indian-accented English: 105 FLEURS Hindi and 100 CMU ARCTIC clips`;
/**
 * The decode a production transcribe.cpp row ran, including its language-hint mode, so the label
 * says which hint the figures belong to (the row's `languageHint` is what the ranker checks).
 * `lab10` labels the lab-10 rows (2026-12-09), which predate the setting: they passed the clip's
 * ISO code unchanged, which Nemotron rejected on every clip (`languageIgnored`: no hint, `none`)
 * and SraVaani accepted on every clip (its own spelling: `native`). Their figures are unchanged.
 */
const TCPP_PRODUCTION_DECODE = (variant: TranscribeCppCpuVariant, hint: TranscribeCppLanguageHint, lab10 = false) =>
  `production TranscribeCpp module via runTranscribeCpp: load variant=${variant} threads=4; ` +
  (lab10
    ? `transcribe language=<clip ISO code, unchanged> (rejected hint -> re-run without); languageHint=${hint} ` +
      (hint === 'none' ? '(the hint was rejected on every clip, languageIgnored)' : "(the code is the GGUF's own spelling; accepted on every clip)")
    : hint === 'native'
      ? "transcribe languageHint=native: language=<clip language in the GGUF's general.languages spelling>"
      : 'transcribe languageHint=none: no language') +
  (lab10 ? '' : '; a clip over 30 s in pieces of at most 20 s') +
  '; word-grouped lines; CPU';
const WRN_WHISPER_DECODE =
  'runWhisper: language=<clip language> translate=false temperature=0 greedy audioCtx=audioCtxFor(wavSeconds) ' +
  'dropRepeatedSegments threads=whisper.rn default (4 on 8 cores)';

/**
 * Recorded runs only (file comment). Every figure is read from the December 2026 phone lab on
 * one Nothing Phone (3a) Pro, scored by `tmp/ai-setup-benchmark/score.py`; the inputs are
 * checked in as `LAB_EXTRACT`, and its `rules` are the exact derivation:
 *
 * - **Word error** per language: speech WER for the FLEURS `en` and `hi` groups, and `en-IN` (CMU
 *   ARCTIC, Indian speakers) where a row has the larger clip set of 2026-12-24, which then gives its
 *   Hindi too. The Hinglish `hi-mixed` group is left out (it is scored against Devanagari
 *   references, which is not what `mixedHiEnWerPct` means, so that stays null). Hindi is counted in Latin letters, as the app
 *   shows it, since v0.40: in Devanagari a model that writes an English word in Latin letters is
 *   marked wrong for it.
 * - **Silence**: any word invented on the seven non-speech clips (after the app's own `isSpeech`
 *   filter) sets `inventsWordsOnSilence`. Whisper large-v3-turbo wrote "Thank you." on both
 *   digital silences.
 * - **Speed** on the cohort self-tuning measures (full window, at least 15 s of audio): per run,
 *   compute ÷ audio over the speech clips of 15 s or more, per language group and pooled; then
 *   the median over runs — three for the finalists (Parakeet, turbo, both SraVaanis, Nemotron's
 *   lab-10 row), the scored run alone for the others. Load: per run the median over the
 *   clips that ran, then the median over runs.
 * - **Peak**: the scored run's highest VmHWM.
 * - **passes**: no role floor beyond the error cap and the silence rule has been set yet (plan,
 *   "Ranking rules"), so both roles are true for a run that completed every clip of its
 *   languages without an error, a hang or a too-slow skip — all five lab rows did, and so did
 *   every run of the production transcribe.cpp module (no partial decode either).
 */
export const SPEECH_MEASUREMENTS: readonly SpeechMeasurement[] = [
  {
    candidateId: 'whisper-large-v3-turbo-q5_0',
    ...LAB_PHONE_3A_PRO,
    runtime: 'whisper.rn',
    runtimeBuild: WHISPER_RN_BUILD,
    decode: WRN_WHISPER_DECODE,
    samples: LAB_SAMPLES,
    coldLoadMs: 575,
    computeRtfFull: 3.011,
    computeRtfFullByLanguage: { en: 2.383, hi: 4.005 },
    peakRssBytes: 1_528_934_400,
    werPctByLanguage: { en: 11.1, hi: 30.7 },
    inventsWordsOnSilence: true,
    mixedHiEnWerPct: null,
    passes: { draft: true, final: true },
    record: LAB_RECORD,
    source:
      `${LAB_EXTRACT}: scored runs/results-1796610314191.json (2026-12-07); speed runs-speed/results-1796579013693, ` +
      '-1796586132170, -1796589599617 (2026-12-06)',
  },
  {
    candidateId: 'whisper-small-q5_1',
    ...LAB_PHONE_3A_PRO,
    runtime: 'whisper.rn',
    runtimeBuild: WHISPER_RN_BUILD,
    decode: WRN_WHISPER_DECODE,
    samples: LAB_SAMPLES,
    coldLoadMs: 220,
    computeRtfFull: 1.078,
    computeRtfFullByLanguage: { en: 0.496, hi: 1.722 },
    peakRssBytes: 1_100_816_384,
    werPctByLanguage: { en: 13.1, hi: 60.8 },
    inventsWordsOnSilence: false,
    mixedHiEnWerPct: null,
    passes: { draft: true, final: true },
    record: LAB_RECORD,
    source: `${LAB_EXTRACT}: scored and speed runs/results-1796508402012.json (2026-12-05), one run`,
  },
  {
    candidateId: 'whisper-base-q5_1',
    ...LAB_PHONE_3A_PRO,
    runtime: 'whisper.rn',
    runtimeBuild: WHISPER_RN_BUILD,
    decode: WRN_WHISPER_DECODE,
    samples: LAB_SAMPLES,
    coldLoadMs: 102,
    computeRtfFull: 0.198,
    computeRtfFullByLanguage: { en: 0.146, hi: 0.255 },
    peakRssBytes: 785_104_896,
    werPctByLanguage: { en: 18.4, hi: 86.8 },
    inventsWordsOnSilence: false,
    mixedHiEnWerPct: null,
    passes: { draft: true, final: true },
    record: LAB_RECORD,
    source: `${LAB_EXTRACT}: scored and speed runs/results-1796509050467.json (2026-12-05), one run`,
  },
  {
    candidateId: 'wrn-parakeet-tdt-0.6b-v3-q8_0',
    ...LAB_PHONE_3A_PRO,
    runtime: 'whisper.rn',
    runtimeBuild: WHISPER_RN_BUILD,
    decode: 'initParakeet useGpu=false; transcribe audioCtx=0 (model default) maxThreads=4; no language option',
    samples: LAB_SAMPLES,
    coldLoadMs: 525,
    computeRtfFull: 0.251,
    computeRtfFullByLanguage: { en: 0.251 },
    peakRssBytes: 1_345_474_560,
    werPctByLanguage: { en: 11.4 },
    inventsWordsOnSilence: false,
    mixedHiEnWerPct: null,
    passes: { draft: true, final: true },
    record: LAB_RECORD,
    source:
      `${LAB_EXTRACT}: scored runs/results-1796588528940.json (2026-12-06); speed runs-speed/results-1796575727418, ` +
      '-1796582641677, -1796588528940 (2026-12-06); no Hindi (not in the model)',
  },
  {
    candidateId: 'tc-nemotron-3.5-asr-streaming-0.6b-q8_0',
    ...LAB_PHONE_3A_PRO,
    runtime: 'transcribe.cpp',
    runtimeBuild: TRANSCRIBE_CPP_LAB_BUILD,
    decode: 'TranscribeLab.transcribe language=<clip language> threads=4 (lab-only module), CPU',
    samples: LAB_SAMPLES,
    coldLoadMs: 322,
    computeRtfFull: 0.298,
    computeRtfFullByLanguage: { en: 0.29, hi: 0.294 },
    peakRssBytes: 1_853_841_408,
    werPctByLanguage: { en: 19.2, hi: 8.4 },
    inventsWordsOnSilence: false,
    mixedHiEnWerPct: null,
    passes: { draft: true, final: true },
    record: LAB_RECORD,
    source:
      `${LAB_EXTRACT}: scored runs/results-1796609839137.json (2026-12-07); speed runs-speed/results-1796522750660, ` +
      '-1796581914174, -1796588005145 (2026-12-06)',
  },
  // The production transcribe.cpp module, one row per CPU variant: a phone counts only the row of the
  // variant it loads. Nemotron and SraVaani 1.5 were measured side by side on the dotprod build on
  // 2026-12-23 and 24 (a lab APK of the app's own sources; the engine libraries have lab-10's machine
  // code and differ only in the build folder's name, which is compiled in as text). Clips over 30 s ran
  // in pieces, as memos do since v0.40. Round 1 is the scored run and every round a speed run: three
  // for SraVaani 1.5, one for Nemotron. Hindi and `en-IN` error come from one larger set (105 and 100
  // clips), the same for both: nine Hindi clips are too few to rank close models. Nemotron's dotprod
  // row of 2026-12-09, on whole clips, is the extract's `supersededRows`.
  {
    candidateId: 'tc-nemotron-3.5-asr-streaming-0.6b-q8_0',
    ...LAB_PHONE_3A_PRO,
    runtime: 'transcribe.cpp',
    runtimeBuild: transcribeCppProductionBuild('dotprod'),
    decode: TCPP_PRODUCTION_DECODE('dotprod', 'none'),
    languageHint: 'none',
    samples: LAB_SAMPLES_2026_12_23,
    coldLoadMs: 330,
    computeRtfFull: 0.221,
    computeRtfFullByLanguage: { en: 0.2, hi: 0.245 },
    peakRssBytes: 1_710_174_208,
    werPctByLanguage: { en: 19.5, 'en-IN': 11.1, hi: 10.8 },
    inventsWordsOnSilence: false,
    mixedHiEnWerPct: null,
    passes: { draft: true, final: true },
    record: LAB_2026_12_23_RECORD,
    source:
      `${LAB_EXTRACT}: scored and speed runs-2026-12-23/nemotron-dotprod-1/results-1798092068642.json; ` +
      'Hindi and en-IN error nemotron-dotprod-accuracy/results-1798092446321.json (2026-12-23 and 24)',
  },
  // The armv8 build has not been measured again: SraVaani 1.5 has no row there, so a phone that loads
  // it is offered what it was before. This is lab-10's row (2026-12-09): every clip ran whole, and Hindi
  // is from the nine short-set clips. The i8mm build was removed from the app on 2026-12-10 (slower
  // than dotprod, same transcripts), so its rows stay in the extract as history.
  {
    candidateId: 'tc-nemotron-3.5-asr-streaming-0.6b-q8_0',
    ...LAB_PHONE_3A_PRO,
    runtime: 'transcribe.cpp',
    runtimeBuild: transcribeCppProductionBuild('armv8'),
    decode: TCPP_PRODUCTION_DECODE('armv8', 'none', true),
    languageHint: 'none',
    samples: LAB_SAMPLES,
    coldLoadMs: 328,
    computeRtfFull: 0.295,
    computeRtfFullByLanguage: { en: 0.292, hi: 0.297 },
    peakRssBytes: 1_847_275_520,
    werPctByLanguage: { en: 19.2, hi: 8.4 },
    inventsWordsOnSilence: false,
    mixedHiEnWerPct: null,
    passes: { draft: true, final: true },
    record: LAB10_RECORD,
    source:
      `${LAB_EXTRACT}: scored runs-speed-tcpp10/armv8-1/results-1796768922459.json (2026-12-09); speed that run, ` +
      'armv8-2/results-1796771797742, armv8-3/results-1796774289386 (2026-12-09)',
  },
  // SraVaani 1.0 Q8_0 on the same production module, from lab-10 (2026-12-09; round 1 scored, rounds
  // 1–3 speed), when every clip ran whole. Not measured again: SraVaani 1.5 supersedes it on dotprod,
  // and on armv8 it is still the Hindi pick. English differs by one word between variants (29.7 / 29.4): the
  // transcripts are not bit-identical across CPU builds.
  {
    candidateId: 'tc-sravaani-1.0-q8_0',
    ...LAB_PHONE_3A_PRO,
    runtime: 'transcribe.cpp',
    runtimeBuild: transcribeCppProductionBuild('dotprod'),
    decode: TCPP_PRODUCTION_DECODE('dotprod', 'native', true),
    languageHint: 'native',
    samples: LAB_SAMPLES,
    coldLoadMs: 213,
    computeRtfFull: 0.133,
    computeRtfFullByLanguage: { en: 0.137, hi: 0.122 },
    peakRssBytes: 1_695_711_232,
    werPctByLanguage: { en: 29.7, hi: 7.4 },
    inventsWordsOnSilence: false,
    mixedHiEnWerPct: null,
    passes: { draft: true, final: true },
    record: LAB10_RECORD,
    source:
      `${LAB_EXTRACT}: scored runs-speed-tcpp10/dotprod-1/results-1796768788031.json (2026-12-09); speed that run, ` +
      'dotprod-2/results-1796771169830, dotprod-3/results-1796774158643 (2026-12-09)',
  },
  {
    candidateId: 'tc-sravaani-1.0-q8_0',
    ...LAB_PHONE_3A_PRO,
    runtime: 'transcribe.cpp',
    runtimeBuild: transcribeCppProductionBuild('armv8'),
    decode: TCPP_PRODUCTION_DECODE('armv8', 'native', true),
    languageHint: 'native',
    samples: LAB_SAMPLES,
    coldLoadMs: 217,
    computeRtfFull: 0.184,
    computeRtfFullByLanguage: { en: 0.189, hi: 0.185 },
    peakRssBytes: 1_695_838_208,
    werPctByLanguage: { en: 29.4, hi: 7.4 },
    inventsWordsOnSilence: false,
    mixedHiEnWerPct: null,
    passes: { draft: true, final: true },
    record: LAB10_RECORD,
    source:
      `${LAB_EXTRACT}: scored runs-speed-tcpp10/armv8-1/results-1796769329295.json (2026-12-09); speed that run, ` +
      'armv8-2/results-1796772252724, armv8-3/results-1796774742721 (2026-12-09)',
  },
  {
    candidateId: 'tc-sravaani-1.5-q8_0',
    ...LAB_PHONE_3A_PRO,
    runtime: 'transcribe.cpp',
    runtimeBuild: transcribeCppProductionBuild('dotprod'),
    decode: TCPP_PRODUCTION_DECODE('dotprod', 'none'),
    languageHint: 'none',
    samples: LAB_SAMPLES_2026_12_23,
    coldLoadMs: 272,
    computeRtfFull: 0.147,
    computeRtfFullByLanguage: { en: 0.15, hi: 0.146 },
    peakRssBytes: 1_476_300_800,
    werPctByLanguage: { en: 30, 'en-IN': 6.2, hi: 8.2 },
    inventsWordsOnSilence: false,
    mixedHiEnWerPct: null,
    passes: { draft: true, final: true },
    record: LAB_2026_12_23_RECORD,
    source:
      `${LAB_EXTRACT}: scored and speed runs-2026-12-23/sravaani15-dotprod-1/results-1798017324750.json; ` +
      'speed also sravaani15-dotprod-2/results-1798017670483, sravaani15-dotprod-3/results-1798065143684; ' +
      'Hindi and en-IN error sravaani15-dotprod-accuracy/results-1798090555500.json (2026-12-23 and 24)',
  },
];

/**
 * Product policy, not benchmark data. The ranking follows T3 Code's speech recommendation
 * (`speechRecommendationPolicy.json`: cost = error + 0.5 × max(0, wait − 3 s), language cap
 * 20%, budgets 5 / 4 / 10 s for a 30 s dictation on a desktop) with budgets sized for a phone,
 * which is roughly ten times slower. Every number below is a starting point, to be tuned from
 * the lab results (plan, "Ranking rules").
 *
 * "Wait" is always seconds for one minute of audio, measured on the phone: the cold load plus
 * the compute, because the pipeline loads the model for every memo.
 */
export interface SpeechPolicy {
  /** A model above this word error in any chosen language is not eligible (T3: 20). */
  maxLanguageErrorPct: number;
  /** Balanced (T3's "recommended") only considers models within this wait. */
  balancedMaxWaitSecPerMin: number;
  /** Fast takes a model quicker than Balanced's, and within this wait. */
  fastMaxWaitSecPerMin: number;
  /** Accurate takes a model more accurate than Balanced's, and within this wait. */
  accurateMaxWaitSecPerMin: number;
  /** Wait that costs nothing in Balanced's cost (T3: 3 s of a 5 s budget). */
  freeWaitSecPerMin: number;
  /** Word-error points each second of wait past the free allowance costs (T3: 0.5 per second
   *  of a 30 s clip). */
  waitPenaltyPerSec: number;
  /** Word-error points added to the cost of a model without per-line timings: losing
   *  tap-to-play is worth this much accuracy. */
  noTimingsPenaltyPct: number;
  /** Each language's error is floored at this before the geometric mean, so one near-perfect
   *  language cannot pull a model's mean to zero. Below ~1% is sample noise on real memos. */
  errorFloorPct: number;
  /** RAM left over for Android and other apps above a model's measured peak. */
  memoryHeadroomBytes: number;
  /** Free space kept after a download completes. */
  storageReserveBytes: number;
}

export const SPEECH_POLICY: SpeechPolicy = {
  maxLanguageErrorPct: 20,
  // A one-minute memo transcribed within a minute keeps up with someone recording memos.
  balancedMaxWaitSecPerMin: 60,
  // A third of Balanced: a transcript that arrives while the user is still looking at the memo.
  fastMaxWaitSecPerMin: 20,
  // Three minutes per minute: slow but still done well before the user next needs it.
  accurateMaxWaitSecPerMin: 180,
  // Half of Balanced's budget is free, as T3 frees 3 s of its 5 s.
  freeWaitSecPerMin: 30,
  // 0.1 points per second: the whole 30 s from free allowance to budget costs 3 points, so a
  // model that takes a minute must be 3 points more accurate than one that takes 30 s.
  waitPenaltyPerSec: 0.1,
  noTimingsPenaltyPct: 5,
  errorFloorPct: 1,
  memoryHeadroomBytes: 1.5 * 2 ** 30,
  storageReserveBytes: 500 * 2 ** 20,
};

// --- Which error counts for a language --------------------------------------------------------

/**
 * Accents that stand for a language when another language is chosen beside it:
 * `{ language: { other chosen language: key in werPctByLanguage } }`. Someone who speaks Hindi
 * speaks English with an Indian accent, and a model's error on American readers says little about
 * them: SraVaani 1.5 and Nemotron change places between the two.
 */
const ACCENT_WITH_LANGUAGE: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  en: { hi: 'en-IN' },
};

/** The `werPctByLanguage` keys that can stand for `lang` when `chosen` are the user's languages,
 *  best first: the accent the other languages imply, then the plain language. */
export function speechErrorKeys(lang: string, chosen: readonly string[]): string[] {
  const accents = ACCENT_WITH_LANGUAGE[lang] ?? {};
  return [...chosen.flatMap((other) => accents[other] ?? []), lang];
}

/**
 * A model's word error in `lang` for someone who speaks `chosen`, from its counted runs, or null
 * when unmeasured. The first key any run measured is used (`speechErrorKeys`), so a model never
 * measured on the accent is judged on the plain language. Error is a property of the weights, not
 * the phone: the worst recorded run counts.
 */
export function languageErrorPct(
  runs: readonly Pick<SpeechMeasurement, 'werPctByLanguage'>[],
  lang: string,
  chosen: readonly string[],
): number | null {
  return languageError(runs, lang, chosen)?.pct ?? null;
}

/** `languageErrorPct` with the key it came from: `en-IN`, or `en` for a model never measured on it. */
function languageError(
  runs: readonly Pick<SpeechMeasurement, 'werPctByLanguage'>[],
  lang: string,
  chosen: readonly string[],
): { key: string; pct: number } | null {
  for (const key of speechErrorKeys(lang, chosen)) {
    const errors = runs.flatMap((m) => {
      const e = m.werPctByLanguage[key];
      return typeof e === 'number' && Number.isFinite(e) ? [e] : [];
    });
    if (errors.length > 0) return { key, pct: Math.max(...errors) };
  }
  return null;
}

/** What a `werPctByLanguage` key measured, for a sentence: "Hindi", "Indian English". */
export function speechErrorKeyName(key: string): string {
  return key === 'en-IN' ? 'Indian English' : speechLanguageName(key);
}

/** The one error a model is ranked on for a language set (`geometricMeanErrorPct` of
 *  `languageErrorPct`), or null while any chosen language is unmeasured. */
function meanErrorPct(runs: readonly SpeechMeasurement[], languages: readonly string[], policy: SpeechPolicy): number | null {
  const errors = languages.map((lang) => languageErrorPct(runs, lang, languages));
  if (errors.some((e) => e === null)) return null;
  return geometricMeanErrorPct(errors as number[], policy.errorFloorPct);
}

/** `xs` without the older releases of a model that is itself in `xs` (`supersedes`). */
function withoutSuperseded<T extends { c: SpeechCandidate }>(xs: readonly T[]): T[] {
  const older = new Set(xs.flatMap((x) => x.c.supersedes ?? []));
  return xs.filter((x) => !older.has(x.c.id));
}

// --- The ranker ----------------------------------------------------------------------------

export interface SpeechDeviceProfile {
  chip: string | null;
  totalRamBytes: number | null;
  /** `ActivityManager.isLowRamDevice()`. */
  lowRamDevice: boolean;
  /** Free bytes where models are stored; null when unknown. */
  freeBytes: number | null;
  /** The speech runtime builds this app contains and this phone can load (empty: none). A
   *  candidate on any other runtime is filtered out with a stated reason; a measurement counts
   *  only on a build named here. */
  runtimes: readonly SpeechRuntimeBuild[];
  /** Candidate ids already installed and verified. */
  installedIds: readonly string[];
  /** Bytes already staged per candidate id (resumable partial downloads). */
  stagedBytes?: Readonly<Record<string, number>>;
}

export type SpeechPickBasis =
  /** Measured on this phone's hardware class. */
  | 'measured'
  /** This class is unmeasured; chosen for memory fit measured on other phones. */
  | 'measured-elsewhere'
  /** Nothing applicable is measured yet; today's model, as before setup existed. */
  | 'unmeasured-baseline';

/** Where an expected wait comes from, as setup labels it (plan step 6). */
export type SpeechWaitSource =
  /** A recorded lab run on this phone's hardware class: "measured on your phone model". */
  | 'phone-model'
  /** A recorded lab run on another hardware class: "estimated from similar phones". */
  | 'similar-phones'
  /** This phone's own ordinary memos: "measured from your memos". */
  | 'your-memos'
  /** A lab figure scaled by how this phone's memos compared with their estimate:
   *  "estimated from your memos". */
  | 'scaled-from-memos';

export type SpeechPick =
  | {
      kind: 'selected';
      candidateId: string;
      basis: SpeechPickBasis;
      /** Balanced found nothing inside its wait budget and fell back to the fastest model. */
      overBudget: boolean;
      /** Fast or Accurate found no model of its own and uses Balanced's (see `notes`). */
      roleFallback: boolean;
      /** Predicted wait for a one-minute memo, when measured on this class. */
      expectedWaitMs: number | null;
      /** Where `expectedWaitMs` comes from, for the label setup shows next to it. Absent when
       *  there is no wait. */
      waitSource?: SpeechWaitSource;
      /** Geometric-mean word error across the chosen languages, when measured. */
      errorPct: number | null;
      /** False: transcripts have no per-line times, so tap-to-play won't work (setup says so). */
      perLineTimings: boolean;
      /** Bytes still to download for it (0 when installed). */
      downloadBytes: number;
      /** Plain-language notes for the status line. */
      notes: string[];
    }
  | { kind: 'unavailable'; reasons: string[] };

export interface RankInput {
  preference: SpeechPreference;
  profile: SpeechDeviceProfile;
  /** The languages the user speaks (ADR-0060). Defaults to English, today's behaviour. */
  languages?: readonly string[];
  candidates?: readonly SpeechCandidate[];
  measurements?: readonly SpeechMeasurement[];
  policy?: SpeechPolicy;
  baselineId?: string;
}

function gb(bytes: number): string {
  return `${(bytes / 1e9).toFixed(1)} GB`;
}

function remainingBytes(c: SpeechCandidate, profile: SpeechDeviceProfile): number {
  if (profile.installedIds.includes(c.id)) return 0;
  const staged = Math.max(0, profile.stagedBytes?.[c.id] ?? 0);
  return Math.max(0, c.artifact.bytes - Math.min(staged, c.artifact.bytes));
}

function passesAllRoles(m: SpeechMeasurement): boolean {
  return SPEECH_ROLES.every((role) => m.passes[role]);
}

/**
 * A transcribe.cpp row as it counts for its candidate's language-hint settings (2026-12-10): only
 * the languages the candidate runs with the row's `languageHint` keep their error and speed
 * figures; null when none does. Rows without a hint mode (whisper.rn, the lab-only module) and
 * candidates on other runtimes are unchanged.
 */
export function rowForLanguageHints(m: SpeechMeasurement, c: SpeechCandidate | undefined): SpeechMeasurement | null {
  if (m.languageHint === undefined || !c || c.runtime !== 'transcribe.cpp') return m;
  // An accent key (`en-IN`) was decoded as its language.
  const keep = (key: string) => transcribeCppLanguageHintFor(c, key.split('-')[0] ?? key) === m.languageHint;
  const wer = Object.entries(m.werPctByLanguage).filter(([lang]) => keep(lang));
  if (wer.length === 0) return null;
  if (wer.length === Object.keys(m.werPctByLanguage).length) return m;
  const rtf = m.computeRtfFullByLanguage;
  return {
    ...m,
    werPctByLanguage: Object.fromEntries(wer),
    computeRtfFullByLanguage: rtf ? Object.fromEntries(Object.entries(rtf).filter(([lang]) => keep(lang))) : undefined,
  };
}

/** The runs that count: recorded on a runtime build the phone declares, on the runtime of the
 *  candidate they name, and (transcribe.cpp) with the language-hint mode the candidate runs each
 *  language with (`rowForLanguageHints`). */
function countedRuns(
  measurements: readonly SpeechMeasurement[],
  candidates: readonly SpeechCandidate[],
  runtimes: readonly SpeechRuntimeBuild[],
): SpeechMeasurement[] {
  return measurements.flatMap((m) => {
    if (!runtimes.some((r) => r.runtime === m.runtime && r.build === m.runtimeBuild)) return [];
    const c = candidates.find((x) => x.id === m.candidateId);
    if (c && c.runtime !== m.runtime) return [];
    const row = rowForLanguageHints(m, c);
    return row ? [row] : [];
  });
}

/**
 * The one row whose speed applies to a candidate on a class, for a language set: the first row
 * measured in every chosen language, else the first row. A transcribe.cpp candidate can take its
 * languages from rows of different hint modes (`rowForLanguageHints`), and a row cut down to
 * another language must not set the wait. The ranker and the memo correction
 * (`correctForObservedSpeed`) both choose with this, so the wait a pick showed is the wait the
 * memos are compared with (review of 2026-12-10, N3).
 */
export function speedRowFor<M extends Pick<SpeechMeasurement, 'werPctByLanguage'>>(
  rows: readonly M[],
  languages: readonly string[],
): M | undefined {
  return rows.find((x) => languages.every((lang) => lang in x.werPctByLanguage)) ?? rows[0];
}

/** Whether a candidate's weights transcribe every one of `languages` (capability only). */
export function candidateCovers(c: Pick<SpeechCandidate, 'languages'>, languages: readonly string[]): boolean {
  return languages.every((lang) => c.languages.includes(lang));
}

/**
 * Compute seconds per audio second for a language set: the mean of the run's per-language
 * full-window figures when it has one for every chosen language (each language weighted
 * equally), else its pooled `computeRtfFull`. Self-tuning learns speed from memos of exactly the
 * chosen set (`speedTuning.ts`), so the estimate it is compared with is for that set too.
 */
export function computeRtfFor(
  m: Pick<SpeechMeasurement, 'computeRtfFull' | 'computeRtfFullByLanguage'>,
  languages?: readonly string[],
): number {
  const by = m.computeRtfFullByLanguage;
  if (by && languages && languages.length > 0) {
    const xs = languages.map((lang) => by[lang]);
    if (xs.every((x): x is number => typeof x === 'number' && Number.isFinite(x) && x > 0)) {
      return xs.reduce((a, b) => a + b, 0) / xs.length;
    }
  }
  return m.computeRtfFull;
}

/** Seconds to transcribe one minute of audio in `languages`: load plus compute. */
export function waitSecondsPerMinute(
  m: Pick<SpeechMeasurement, 'coldLoadMs' | 'computeRtfFull' | 'computeRtfFullByLanguage'>,
  languages?: readonly string[],
): number {
  return m.coldLoadMs / 1000 + computeRtfFor(m, languages) * 60;
}

/**
 * The chosen languages that no candidate in this build serves on its own, grouped by the
 * missing runtime whose candidate does (ADR-0058, 2026-12-07): "serves" = covers the language,
 * a passing run measured it within the error cap, and it writes nothing on silence. In-build
 * candidates are judged on their counted runs; a candidate on a runtime the build lacks on any
 * recorded build of that runtime (which build would ship is not known yet). Needs no device, so
 * the setup screen can say it before Continue.
 */
export function speechLanguageGaps(input: {
  languages: readonly string[];
  runtimes: readonly SpeechRuntimeBuild[];
  candidates?: readonly SpeechCandidate[];
  measurements?: readonly SpeechMeasurement[];
  policy?: SpeechPolicy;
}): SpeechLanguageGap[] {
  const { runtimes, candidates = SPEECH_CANDIDATES, measurements = SPEECH_MEASUREMENTS, policy = SPEECH_POLICY } = input;
  const languages = parseSpeechLanguages(input.languages);
  const available = (c: SpeechCandidate): boolean => runtimes.some((r) => r.runtime === c.runtime);
  const counted = countedRuns(measurements, candidates, runtimes);
  const serves = (c: SpeechCandidate, lang: string, anyBuild = false): boolean => {
    const runs = (available(c) && !anyBuild ? counted : measurements).filter(
      (m) => m.candidateId === c.id && m.runtime === c.runtime,
    );
    if (!c.languages.includes(lang) || runs.length === 0 || runs.some((m) => m.inventsWordsOnSilence)) return false;
    if (!runs.some(passesAllRoles)) return false;
    const error = languageErrorPct(runs, lang, languages);
    return error !== null && error <= policy.maxLanguageErrorPct;
  };
  const gaps = new Map<string, SpeechLanguageGap>();
  const add = (runtime: SpeechRuntime, reason: SpeechLanguageGap['reason'], lang: string) => {
    const key = `${runtime}/${reason}`;
    const gap = gaps.get(key) ?? { runtime, reason, languages: [] };
    gap.languages.push(lang);
    gaps.set(key, gap);
  };
  for (const lang of languages) {
    if (candidates.some((c) => available(c) && serves(c, lang))) continue;
    const elsewhere = candidates.find((c) => !available(c) && serves(c, lang));
    if (elsewhere) {
      add(elsewhere.runtime, 'missing-runtime', lang);
      continue;
    }
    // The runtime is in this build, but its candidate was only measured on another build of it
    // (v0.37: the lab-only transcribe.cpp module, before the production module was measured).
    const otherBuild = candidates.find((c) => available(c) && serves(c, lang, true));
    if (otherBuild) add(otherBuild.runtime, 'unmeasured-build', lang);
  }
  return [...gaps.values()];
}

/** A chosen language no candidate in this build serves on its own (`speechLanguageGaps`). */
export interface SpeechLanguageGap {
  runtime: SpeechRuntime;
  /** `missing-runtime`: the candidate that would serve it runs on a runtime this build lacks.
   *  `unmeasured-build`: the runtime is in this build, but that candidate was measured only on
   *  another build of it, so its rows do not count here yet. */
  reason: 'missing-runtime' | 'unmeasured-build';
  languages: string[];
}

/** `speechLanguageGaps` as the sentences setup shows: "Hindi needs the transcribe.cpp runtime,
 *  not in this build." / "Hindi needs transcribe.cpp, whose build in this app has not been
 *  measured yet." */
export function speechLanguageGapNotes(input: Parameters<typeof speechLanguageGaps>[0]): string[] {
  return speechLanguageGaps(input).map(({ runtime, reason, languages }) => {
    const who = list(languages.map(speechLanguageName));
    const verb = languages.length === 1 ? 'needs' : 'need';
    return reason === 'missing-runtime'
      ? `${who} ${verb} the ${runtime} runtime, not in this build.`
      : `${who} ${verb} ${runtime}, whose build in this app has not been measured yet.`;
  });
}

/** The geometric mean of per-language errors, each floored at `floorPct`. */
export function geometricMeanErrorPct(errors: readonly number[], floorPct: number): number {
  if (errors.length === 0) return Number.NaN;
  const logSum = errors.reduce((sum, e) => sum + Math.log(Math.max(floorPct, e)), 0);
  return Math.exp(logSum / errors.length);
}

/** The smallest element under `cmp`, or null for an empty list. */
function best<T>(xs: readonly T[], cmp: (a: T, b: T) => number): T | null {
  let out: T | null = null;
  for (const x of xs) if (out === null || cmp(x, out) < 0) out = x;
  return out;
}

function list(names: readonly string[]): string {
  if (names.length <= 1) return names.join('');
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1] ?? ''}`;
}

/** A model measured on this phone's class, with what the roles compare. */
interface Ranked {
  c: SpeechCandidate;
  m: SpeechMeasurement;
  errorPct: number;
  waitSec: number;
  timings: boolean;
  installed: boolean;
}

interface RoleAssignment {
  balanced: Ranked;
  /** Balanced had nothing within its budget; `balanced` is the fastest model instead. */
  overBudget: boolean;
  fast: Ranked | null;
  accurate: Ranked | null;
}

/**
 * T3 Code's three roles over the models measured here, each model in one role at most, filled
 * in the order Balanced, Fast, Accurate:
 *
 * - **Balanced** — the lowest cost among models within `balancedMaxWaitSecPerMin`, where cost
 *   is error, plus a penalty per second past the free allowance, plus a penalty when there are
 *   no per-line timings. Nothing within budget → the fastest model, flagged over budget.
 * - **Fast** — the most accurate other model that is quicker than Balanced and within
 *   `fastMaxWaitSecPerMin`.
 * - **Accurate** — the most accurate remaining model that is more accurate than Balanced and
 *   within `accurateMaxWaitSecPerMin`.
 *
 * Ties go to an installed model, then to one with per-line timings, then to the quicker (for
 * accuracy) or the more accurate (for speed).
 */
function assignRoles(ranked: readonly Ranked[], policy: SpeechPolicy): RoleAssignment | null {
  const cost = (r: Ranked): number =>
    r.errorPct +
    policy.waitPenaltyPerSec * Math.max(0, r.waitSec - policy.freeWaitSecPerMin) +
    (r.timings ? 0 : policy.noTimingsPenaltyPct);
  const pref = (a: Ranked, b: Ranked): number => Number(!a.installed) - Number(!b.installed) || Number(!a.timings) - Number(!b.timings);
  const byAccuracy = (a: Ranked, b: Ranked): number => a.errorPct - b.errorPct || pref(a, b) || a.waitSec - b.waitSec;
  const bySpeed = (a: Ranked, b: Ranked): number => a.waitSec - b.waitSec || pref(a, b) || a.errorPct - b.errorPct;
  const byCost = (a: Ranked, b: Ranked): number => cost(a) - cost(b) || pref(a, b) || a.errorPct - b.errorPct || a.waitSec - b.waitSec;

  const withinBudget = ranked.filter((r) => r.waitSec <= policy.balancedMaxWaitSecPerMin);
  const balancedPick = best(withinBudget, byCost);
  const balanced = balancedPick ?? best(ranked, bySpeed);
  if (balanced === null) return null;
  const rest = ranked.filter((r) => r !== balanced);
  const fast = best(
    rest.filter((r) => r.waitSec < balanced.waitSec && r.waitSec <= policy.fastMaxWaitSecPerMin),
    byAccuracy,
  );
  const accurate = best(
    rest.filter((r) => r !== fast && r.errorPct < balanced.errorPct && r.waitSec <= policy.accurateMaxWaitSecPerMin),
    byAccuracy,
  );
  return { balanced, overBudget: balancedPick === null, fast, accurate };
}

/**
 * Pick the speech candidate — a (runtime, model) pair — for this phone, the languages the user
 * speaks, and the slider.
 *
 * 1. Hard filters, in order: the build has a speech runtime; not an Android low-RAM device; the
 *    candidate's runtime is in this build (else a stated reason, and when a chosen language is
 *    served only by such candidates, a note naming the runtime it needs); the model
 *    covers every chosen language (an English-only file drops out once another language is
 *    chosen); room on disk for what is left to download plus the reserve; no recorded run
 *    shows it writing words on silence or above `maxLanguageErrorPct` in a chosen language
 *    (`languageErrorPct`: with Hindi chosen, English means Indian-accented English).
 * 2. Models measured on this hardware class, passing every role, fitting total RAM with
 *    headroom (from the measured peak) and measured in every chosen language, less the older
 *    releases of a model that is among them, are given T3 Code's roles (`assignRoles`). The slider takes its role's model; an empty Fast or Accurate
 *    falls back to Balanced's model and says why.
 * 3. An unmeasured class gets one conservative choice, ignoring the slider: the baseline if its
 *    worst measured peak fits, else the measured model with the smallest peak that fits.
 * 4. Otherwise the baseline — today's behaviour — marked unmeasured, unless a recorded run
 *    shows it does not fit, fails on this phone, or fails a chosen language.
 */
export function rankSpeechModels(input: RankInput): SpeechPick {
  return rankDetailed(input).pick;
}

/**
 * What `rankSpeechModels` counts as one model's word error on this phone's builds: per chosen
 * language with the key it was measured under, and the mean it compares (`SpeechPick.errorPct`). Null
 * when the model has no counted run in one of the languages. For comparing the model in use with a
 * pick: two figures under different keys come from different recordings and don't compare.
 */
export function speechModelError(
  candidateId: string,
  input: Pick<RankInput, 'profile' | 'languages' | 'candidates' | 'measurements' | 'policy'>,
): { meanPct: number; byLanguage: Readonly<Record<string, { key: string; pct: number }>> } | null {
  const { profile, candidates = SPEECH_CANDIDATES, measurements = SPEECH_MEASUREMENTS, policy = SPEECH_POLICY } = input;
  const languages = parseSpeechLanguages(input.languages ?? DEFAULT_SPEECH_LANGUAGES);
  const runs = countedRuns(measurements, candidates, profile.runtimes).filter((m) => m.candidateId === candidateId);
  const meanPct = meanErrorPct(runs, languages, policy);
  if (meanPct === null) return null;
  const byLanguage = Object.fromEntries(
    languages.flatMap((lang) => {
      const e = languageError(runs, lang, languages);
      return e ? [[lang, e] as const] : [];
    }),
  );
  return { meanPct, byLanguage };
}

/** `rankSpeechModels`, plus the ids that took part in role assignment (measured on this
 *  class, passing, fitting memory, every language measured) — empty when it never got there. */
function rankDetailed(input: RankInput): { pick: SpeechPick; rankedIds: readonly string[] } {
  const ranked = (pick: SpeechPick, rankedIds: readonly string[] = []) => ({ pick, rankedIds });
  const {
    preference,
    profile,
    candidates = SPEECH_CANDIDATES,
    measurements = SPEECH_MEASUREMENTS,
    policy = SPEECH_POLICY,
    baselineId = BASELINE_SPEECH_ID,
  } = input;
  const languages = parseSpeechLanguages(input.languages ?? DEFAULT_SPEECH_LANGUAGES);

  const available = new Set<SpeechRuntime>(profile.runtimes.map((r) => r.runtime));
  if (available.size === 0) {
    return ranked({ kind: 'unavailable', reasons: ['This build has no speech runtime.'] });
  }
  if (profile.lowRamDevice) {
    return ranked({
      kind: 'unavailable',
      reasons: ['Android reports this phone as a low-memory device, which cannot hold a speech model.'],
    });
  }

  const runs = countedRuns(measurements, candidates, profile.runtimes);
  const runsOf = (id: string): SpeechMeasurement[] => runs.filter((m) => m.candidateId === id);
  const languageError = (id: string, lang: string): number | null => languageErrorPct(runsOf(id), lang, languages);
  /** Geometric-mean error across the chosen languages; null while any of them is unmeasured. */
  const meanError = (id: string): number | null => meanErrorPct(runsOf(id), languages, policy);

  const valid = runs.filter(passesAllRoles);

  const reasons: string[] = [];
  const usable = candidates.filter((c) => {
    if (!available.has(c.runtime)) {
      reasons.push(`${c.label} needs the ${c.runtime} runtime, which is not in this build.`);
      return false;
    }
    // Measured, but only on another build of its runtime (v0.37: Nemotron's rows are the lab
    // module's, not the production module's): its speed and memory here are unknown, so it is
    // not offered until a row for this exact build exists.
    if (runsOf(c.id).length === 0 && measurements.some((m) => m.candidateId === c.id && m.runtime === c.runtime)) {
      reasons.push(`${c.label} has not been measured on this build of ${c.runtime} yet.`);
      return false;
    }
    const missing = languages.filter((lang) => !c.languages.includes(lang));
    if (missing.length > 0) {
      reasons.push(`${c.label} does not transcribe ${list(missing.map(speechLanguageName))}.`);
      return false;
    }
    const need = remainingBytes(c, profile);
    if (need > 0 && profile.freeBytes !== null && profile.freeBytes < need + policy.storageReserveBytes) {
      reasons.push(`${c.label} needs ${gb(need + policy.storageReserveBytes)} free; ${gb(profile.freeBytes)} is free.`);
      return false;
    }
    if (runsOf(c.id).some((m) => m.inventsWordsOnSilence)) {
      reasons.push(`${c.label} writes words when nobody is speaking.`);
      return false;
    }
    const tooPoor = languages.filter((lang) => {
      const e = languageError(c.id, lang);
      return e !== null && e > policy.maxLanguageErrorPct;
    });
    if (tooPoor.length > 0) {
      reasons.push(`${c.label} misses too many words in ${list(tooPoor.map(speechLanguageName))}.`);
      return false;
    }
    return true;
  });
  // A chosen language that no candidate in this build serves on its own, but one on a missing
  // runtime does: say which runtime it needs (ADR-0058, 2026-12-07), rather than letting the
  // pick fall back without a word. Judged per language, so English + Hindi names only Hindi.
  const runtimeNotes = speechLanguageGapNotes({ languages, runtimes: profile.runtimes, candidates, measurements, policy });

  if (usable.length === 0) {
    return ranked({
      kind: 'unavailable',
      reasons: reasons.length > 0 ? [...runtimeNotes, ...reasons] : ['No speech model fits this phone.'],
    });
  }

  const fits = (peak: number): boolean =>
    profile.totalRamBytes !== null && peak + policy.memoryHeadroomBytes <= profile.totalRamBytes;
  const ramGb = ramClassGb(profile.totalRamBytes);
  const onThisClass = (m: SpeechMeasurement): boolean =>
    profile.chip !== null && m.hardware.chip === profile.chip && m.hardware.ramGb === ramGb;

  const selected = (
    c: SpeechCandidate,
    basis: SpeechPickBasis,
    m: SpeechMeasurement | null,
    extra: { overBudget?: boolean; roleFallback?: boolean; notes?: string[] } = {},
  ): SpeechPick => ({
    kind: 'selected',
    candidateId: c.id,
    basis,
    overBudget: extra.overBudget ?? false,
    roleFallback: extra.roleFallback ?? false,
    expectedWaitMs: m ? Math.round(waitSecondsPerMinute(m, languages) * 1000) : null,
    ...(m ? { waitSource: 'phone-model' as const } : {}),
    errorPct: meanError(c.id),
    perLineTimings: c.perLineTimings === true,
    downloadBytes: remainingBytes(c, profile),
    notes: [...(extra.notes ?? []), ...runtimeNotes],
  });

  // 2. Measured on this class.
  const qualified = usable.flatMap((c): Ranked[] => {
    // The row whose speed applies (`speedRowFor`, shared with the memo correction).
    const m = speedRowFor(
      valid.filter((x) => x.candidateId === c.id && onThisClass(x)),
      languages,
    );
    const errorPct = meanError(c.id);
    if (!m || errorPct === null || !fits(m.peakRssBytes)) return [];
    return [
      {
        c,
        m,
        errorPct,
        waitSec: waitSecondsPerMinute(m, languages),
        timings: c.perLineTimings === true,
        installed: profile.installedIds.includes(c.id),
      },
    ];
  });
  const here = withoutSuperseded(qualified);
  const roles = assignRoles(here, policy);
  const hereIds = here.map((r) => r.c.id);
  if (roles) {
    const { balanced } = roles;
    const balancedNotes = roles.overBudget
      ? [
          `No model meets the Balanced wait on this phone; using the fastest, about ${Math.round(
            balanced.waitSec,
          )} s for a one-minute memo.`,
        ]
      : [];
    if (preference === 'fast') {
      if (roles.fast) return ranked(selected(roles.fast.c, 'measured', roles.fast.m), hereIds);
      return ranked(selected(balanced.c, 'measured', balanced.m, {
        overBudget: roles.overBudget,
        roleFallback: true,
        notes: [...balancedNotes, 'No model is quicker than the Balanced one on this phone, so Fast uses it too.'],
      }), hereIds);
    }
    if (preference === 'accurate') {
      if (roles.accurate) return ranked(selected(roles.accurate.c, 'measured', roles.accurate.m), hereIds);
      return ranked(selected(balanced.c, 'measured', balanced.m, {
        overBudget: roles.overBudget,
        roleFallback: true,
        notes: [
          ...balancedNotes,
          'No model is more accurate than the Balanced one within a reasonable wait on this phone, so Accurate uses it too.',
        ],
      }), hereIds);
    }
    return ranked(selected(balanced.c, 'measured', balanced.m, { overBudget: roles.overBudget, notes: balancedNotes }), hereIds);
  }

  // 3. Unmeasured class, memory fit measured elsewhere.
  const fitsElsewhere = usable.flatMap((c) => {
    const passing = valid.filter((m) => m.candidateId === c.id);
    if (passing.length === 0 || meanError(c.id) === null) return [];
    const worstPeak = Math.max(...passing.map((m) => m.peakRssBytes));
    return fits(worstPeak) ? [{ c, worstPeak }] : [];
  });
  const elsewhere = withoutSuperseded(fitsElsewhere);
  if (elsewhere.length > 0) {
    const pick =
      elsewhere.find((x) => x.c.id === baselineId) ?? best(elsewhere, (a, b) => a.worstPeak - b.worstPeak) ?? elsewhere[0];
    if (pick) {
      return ranked(
        selected(pick.c, 'measured-elsewhere', null, {
          notes: ['This phone has not been measured, so setup picked the safest model that fits its memory.'],
        }),
      );
    }
  }

  // 4. Nothing measured that applies: today's model, unless the record says it cannot work here.
  const baseline = usable.find((c) => c.id === baselineId);
  const baselinePassing = valid.filter((m) => m.candidateId === baselineId);
  const baselineFailsHere = runsOf(baselineId).some((m) => onThisClass(m) && !passesAllRoles(m));
  const baselineFits = baselinePassing.length === 0 || fits(Math.max(...baselinePassing.map((m) => m.peakRssBytes)));
  if (baseline && !baselineFailsHere && baselineFits) {
    const unmeasuredLanguages = languages.filter((lang) => lang !== 'en' && languageError(baselineId, lang) === null);
    const notes: string[] = [];
    if (valid.length === 0) notes.push('No phone has been measured yet, so setup uses the current default model.');
    else if (!baselinePassing.some(onThisClass)) {
      notes.push('This phone has not been measured, so setup uses the current default model.');
    }
    if (unmeasuredLanguages.length > 0) {
      notes.push(`Accuracy in ${list(unmeasuredLanguages.map(speechLanguageName))} has not been measured yet.`);
    }
    return ranked(selected(baseline, 'unmeasured-baseline', null, { notes }));
  }
  return ranked({
    kind: 'unavailable',
    reasons: [...runtimeNotes, ...reasons, 'No measured model fits this phone’s memory.'],
  });
}

// --- The phone's own speed (plan step 6, decided 2026-12-06) -------------------------------

/** How fast one model ran in this phone's own ordinary memos: the median cold load and the
 *  median compute per audio second, the same two figures a lab run records. */
export interface ObservedSpeechSpeed {
  candidateId: string;
  coldLoadMs: number;
  computeRtfFull: number;
}

export interface SpeedCorrection {
  /** The model the memos measured. */
  observedId: string;
  /** Observed wait ÷ estimated wait for that model. Above 1: this phone is slower than the
   *  estimate; below 1: quicker. */
  factor: number;
  observedWaitSec: number;
  estimatedWaitSec: number;
  /** Where the estimate came from: a lab run on this phone's class, or on the class whose speed
   *  for that model is closest to what the memos show. */
  estimateSource: 'phone-model' | 'similar-phones';
  /** The ranker re-run with the corrected waits. Its `waitSource` says which kind each is. */
  pick: SpeechPick;
  /** Every candidate's corrected wait, seconds per audio minute, with its source. */
  waits: Readonly<Record<string, { waitSec: number; source: 'your-memos' | 'scaled-from-memos' }>>;
  /** The candidates whose wait in the re-run is their own memos' *and* that took part in role
   *  assignment after the eligibility filters (the observed model first). A model filtered out
   *  (memory, language, quality) is not here, whatever its memos say. */
  memoModels: readonly string[];
}

/** The hardware class the corrected rows are filed under, so only they count as "this phone"
 *  in the re-run. Never a real chip key (those are `maker:model` or `hw:board`). */
const MEMO_CLASS_CHIP = 'memos:this-phone';

/**
 * Re-rank with this phone's measured speed (plan step 6).
 *
 * Speed is the one input that does not carry over between phones; accuracy, memory and silence
 * behaviour do. So the correction is one number: the observed wait of the model the memos ran,
 * divided by the estimate for that model — from a lab run on this phone's class if there is
 * one, else from the class whose run of that model is closest to the observed speed. Every
 * candidate measured on that same reference class gets its wait (load and compute) multiplied by
 * the factor; the observed model gets exactly what the memos showed. The ranker then runs as
 * usual over those corrected rows, with the user's slider and languages unchanged.
 *
 * `otherObserved` are other models this phone's memos also measured (say, the model used before
 * a switch). Each keeps its own measured wait instead of the scaled one: a model the memos showed
 * to be slow must not look fast again just because the model now in use matches its estimate.
 *
 * Only waits are corrected. Whether a candidate qualifies (passes, peak memory, error, silence)
 * stays what the lab recorded on this phone's own class when there is such a row; the reference
 * class's row is used only when this class has none for that candidate. So a pass on a similar
 * phone can never mask a recorded failure on this one.
 *
 * Null when nothing can be compared: no recorded run of the observed model, no RAM size to file
 * the corrected rows under, or a non-positive speed. Candidates not measured on the reference
 * class are left out of the re-run rather than guessed at.
 */
export function correctForObservedSpeed(
  input: RankInput & { observed: ObservedSpeechSpeed; otherObserved?: readonly ObservedSpeechSpeed[] },
): SpeedCorrection | null {
  const { profile, observed, measurements = SPEECH_MEASUREMENTS } = input;
  // Waits for the chosen language set: the memos counted are of exactly that set
  // (`speedTuning.ts`), so the estimate they are compared with must be too.
  const languages = parseSpeechLanguages(input.languages ?? DEFAULT_SPEECH_LANGUAGES);
  const waitOf = (m: Parameters<typeof waitSecondsPerMinute>[0]): number => waitSecondsPerMinute(m, languages);
  const own = new Map<string, ObservedSpeechSpeed>();
  for (const o of input.otherObserved ?? []) {
    if (Number.isFinite(waitSecondsPerMinute(o)) && waitSecondsPerMinute(o) > 0) own.set(o.candidateId, o);
  }
  own.set(observed.candidateId, observed);
  const ramGb = ramClassGb(profile.totalRamBytes);
  const observedWaitSec = waitSecondsPerMinute(observed);
  if (ramGb === null || !Number.isFinite(observedWaitSec) || observedWaitSec <= 0) return null;

  const runs = countedRuns(measurements, input.candidates ?? SPEECH_CANDIDATES, profile.runtimes);
  const valid = runs.filter(passesAllRoles);
  const onActualClass = (m: SpeechMeasurement): boolean =>
    profile.chip !== null && m.hardware.chip === profile.chip && m.hardware.ramGb === ramGb;
  const ofObserved = valid.filter((m) => m.candidateId === observed.candidateId && waitOf(m) > 0);
  // One row per class, chosen as the ranker chooses it (`speedRowFor`), so the estimate is the
  // wait the pick showed.
  const sameClass = (a: SpeechMeasurement, b: SpeechMeasurement): boolean =>
    a.hardware.chip === b.hardware.chip && a.hardware.ramGb === b.hardware.ramGb;
  const perClass = ofObserved.flatMap((m, i) => {
    if (ofObserved.findIndex((x) => sameClass(x, m)) !== i) return [];
    const row = speedRowFor(
      ofObserved.filter((x) => sameClass(x, m)),
      languages,
    );
    return row ? [row] : [];
  });
  const here = perClass.find(onActualClass);
  const distance = (m: SpeechMeasurement): number => Math.abs(Math.log(waitOf(m) / observedWaitSec));
  const reference = here ?? best(perClass, (a, b) => distance(a) - distance(b));
  if (!reference) return null;

  const estimatedWaitSec = waitOf(reference);
  const factor = observedWaitSec / estimatedWaitSec;
  const memoClass: HardwareClass = { chip: MEMO_CLASS_CHIP, ramGb };
  // Speeds from the reference class: one row per candidate, the row the ranker reads
  // (`speedRowFor`).
  const speedRows: SpeechMeasurement[] = [];
  for (const m of runs) {
    if (!sameClass(m, reference) || waitOf(m) <= 0 || speedRows.some((x) => x.candidateId === m.candidateId)) continue;
    const row = speedRowFor(
      runs.filter((x) => x.candidateId === m.candidateId && sameClass(x, reference) && waitOf(x) > 0),
      languages,
    );
    if (row) speedRows.push(row);
  }
  const corrected = speedRows.map((speed): SpeechMeasurement => {
    // Qualification from this phone's own class when recorded (the same row choice); only the
    // wait is corrected.
    const qualification =
      speedRowFor(
        runs.filter((m) => m.candidateId === speed.candidateId && onActualClass(m)),
        languages,
      ) ?? speed;
    const mine = own.get(speed.candidateId);
    // Own memos measured exactly the chosen set: one figure, no per-language split. A scaled row
    // keeps the reference row's per-language figures, each scaled by the same factor.
    const byLanguage = speed.computeRtfFullByLanguage;
    return mine
      ? {
          ...qualification,
          hardware: memoClass,
          coldLoadMs: mine.coldLoadMs,
          computeRtfFull: mine.computeRtfFull,
          computeRtfFullByLanguage: undefined,
        }
      : {
          ...qualification,
          hardware: memoClass,
          coldLoadMs: speed.coldLoadMs * factor,
          computeRtfFull: speed.computeRtfFull * factor,
          computeRtfFullByLanguage: byLanguage
            ? Object.fromEntries(Object.entries(byLanguage).map(([lang, rtf]) => [lang, rtf * factor]))
            : undefined,
        };
  });
  const waits: Record<string, { waitSec: number; source: 'your-memos' | 'scaled-from-memos' }> = {};
  for (const m of corrected) {
    // One corrected row per candidate (`speedRows`), the row the ranker reads.
    waits[m.candidateId] ??= {
      waitSec: waitOf(m),
      source: own.has(m.candidateId) ? 'your-memos' : 'scaled-from-memos',
    };
  }

  const { pick: ranked, rankedIds } = rankDetailed({
    ...input,
    profile: { ...profile, chip: MEMO_CLASS_CHIP },
    measurements: [...measurements, ...corrected],
  });
  const memoModels = [observed.candidateId, ...[...own.keys()].filter((id) => id !== observed.candidateId)].filter((id) =>
    rankedIds.includes(id),
  );
  const pick: SpeechPick =
    ranked.kind === 'selected' && ranked.basis === 'measured'
      ? { ...ranked, waitSource: waits[ranked.candidateId]?.source ?? 'scaled-from-memos' }
      : ranked;
  return {
    observedId: observed.candidateId,
    factor,
    observedWaitSec,
    estimatedWaitSec,
    estimateSource: here ? 'phone-model' : 'similar-phones',
    pick,
    waits,
    memoModels,
  };
}
