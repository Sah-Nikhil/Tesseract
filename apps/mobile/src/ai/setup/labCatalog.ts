import {
  isTranscribeCppLanguageHint,
  PHONE_SPEECH_RUNTIME,
  speechCandidate,
  SRAVAANI_15_Q8_0_TC,
  TRANSCRIBE_CPP_CPU_MARCH,
  transcribeCppLanguageHintFor,
  WHISPER_BASE_Q5_1,
  WHISPER_SMALL_Q5_1,
  WHISPER_TURBO,
  type SpeechCandidate,
  type TranscribeCppCpuVariant,
  type TranscribeCppLanguageHint,
} from '@tesseract/shared';

// One-tap AI setup, lab only: the models the phone lab benchmark (`labBenchmark.ts`) can run,
// across two speech runtimes, so the runtimes can be compared on the same phone and clips.
//
// **This is not the shipping catalog.** Setup ranks only `SPEECH_CANDIDATES`
// (`packages/shared/src/speech-setup.ts`), which holds Whisper models the shipping pipeline can
// run. Nothing here is ever offered to a user, downloaded by the app, or read by the ranker; the
// files are pushed into the lab folder over adb by `tmp/ai-setup-benchmark/run-lab.ps1`.
//
// Engines:
//   - `whisper.rn/whisper`  — whisper.rn's Whisper context through `runWhisper`, the exact
//                             load/window/decode path the app ships.
//   - `whisper.rn/parakeet` — whisper.rn's Parakeet TDT context (`initParakeet`).
//   - `transcribe.cpp`      — the `TranscribeLab` native module (another lab-only build), which
//                             runs T3 Code's speech catalog (Handy GGUF files).
//   - `whisper.rn/whisper-vadchunk` — whisper.rn's Whisper context on Silero VAD pieces of the
//                             clip, each decoded on its own (`vadChunkPlan.ts`): one transcript
//                             line per piece. For fine-tunes trained without timestamps.
//
// Every file is pinned: the URL names a 40-character commit, and bytes and sha256 are the LFS
// pointer at that commit (Hugging Face API `tree/<revision>`, read 2026-12-05). The transcribe.cpp
// rows are copied verbatim from T3 Code's catalog (`tmp/ai-setup-benchmark/t3-speech-catalog.json`,
// source recorded beside it) and filtered to what a phone can hold: English-capable, at most
// 1.3 GB, and not a medical, Russian-only, multi-speaker or diarising model.
//
// Tiers set the order the lab runs them in:
//   1 — the same model on both runtimes (Whisper tiny/base/small/medium/large-v3-turbo Q8_0 and
//       Parakeet TDT 0.6B v3 Q8_0): the head-to-head that decides the runtime.
//   2 — T3's recommended models that fit, small fast models, and the three Whisper files setup
//       already ships as candidates (the reference the head-to-head is judged against).
//   3 — everything else.

export type LabEngine = 'whisper.rn/whisper' | 'whisper.rn/parakeet' | 'transcribe.cpp' | 'whisper.rn/whisper-vadchunk';
export const LAB_ENGINES: readonly LabEngine[] = [
  'whisper.rn/whisper',
  'whisper.rn/parakeet',
  'transcribe.cpp',
  'whisper.rn/whisper-vadchunk',
];

export type LabTier = 1 | 2 | 3;

export interface LabEntry {
  /** Unique across engines: `wrn:` for whisper.rn, `tc:` for transcribe.cpp. */
  id: string;
  engine: LabEngine;
  /** The model without its quantisation, equal across runtimes (`whisper-small`), so the scorer
   *  can pair the same model on two runtimes. */
  family: string;
  /** Lowercase, e.g. `q8_0`. */
  quant: string;
  /** File name in the lab folder; unique across the catalog, except that decode variants
   *  (`noTimestamps`, `vadChunk`) share their base entry's file. */
  filename: string;
  /** Lab-only decode variant: run this Whisper file without timestamp tokens. */
  noTimestamps?: boolean;
  /** Lab-only decode variant (engine `whisper.rn/whisper-vadchunk`): cut the clip at pauses with
   *  Silero VAD (`LAB_VAD_MODEL`, which must also be in the lab folder) and transcribe each piece
   *  on its own, one line per piece. */
  vadChunk?: boolean;
  /** Hugging Face `resolve/<revision>/<filename>` URL. */
  url: string;
  /** The Hugging Face repo and the 40-character commit the URL, bytes and hash are read from. */
  repo: string;
  revision: string;
  bytes: number;
  /** Lowercase hex. */
  sha256: string;
  englishCapable: boolean;
  /** ISO 639-1 codes the model transcribes (T3 Code's catalog for transcribe.cpp rows; the model
   *  card for whisper.rn rows). The lab skips a clip whose language is not listed. */
  languages: readonly string[];
  tier: LabTier;
  /** Set for the files setup already ships as candidates: the app may have an installed copy. */
  shippingId?: string;
  /** T3 Code's own figures, for reference only (never used to rank). */
  t3Recommended?: boolean;
  t3EnErrorPct?: number | null;
}

// Languages, as T3 Code's catalog lists them (`tmp/ai-setup-benchmark/t3-speech-catalog.json`):
// every multilingual Whisper has the same 99 (large-v3 and its turbo add Cantonese); an `.en`
// file and most NVIDIA English models have English only; Parakeet TDT 0.6B v3 has 25 European
// languages and no Hindi.
const EN_ONLY: readonly string[] = ['en'];
// prettier-ignore
const WHISPER_LANGUAGES: readonly string[] = [
  'af', 'am', 'ar', 'as', 'az', 'ba', 'be', 'bg', 'bn', 'bo', 'br', 'bs', 'ca', 'cs', 'cy', 'da', 'de', 'el', 'en',
  'es', 'et', 'eu', 'fa', 'fi', 'fo', 'fr', 'gl', 'gu', 'haw', 'ha', 'he', 'hi', 'hr', 'ht', 'hu', 'hy', 'id', 'is',
  'it', 'ja', 'jw', 'ka', 'kk', 'km', 'kn', 'ko', 'la', 'lb', 'ln', 'lo', 'lt', 'lv', 'mg', 'mi', 'mk', 'ml', 'mn',
  'mr', 'ms', 'mt', 'my', 'ne', 'nl', 'nn', 'no', 'oc', 'pa', 'pl', 'ps', 'pt', 'ro', 'ru', 'sa', 'sd', 'si', 'sk',
  'sl', 'sn', 'so', 'sq', 'sr', 'su', 'sv', 'sw', 'ta', 'te', 'tg', 'th', 'tk', 'tl', 'tr', 'tt', 'uk', 'ur', 'uz',
  'vi', 'yi', 'yo', 'zh',
];
const WHISPER_V3_LANGUAGES: readonly string[] = [...WHISPER_LANGUAGES.slice(0, 98), 'yue', ...WHISPER_LANGUAGES.slice(98)];
// prettier-ignore
const PARAKEET_V3_LANGUAGES: readonly string[] = [
  'bg', 'hr', 'cs', 'da', 'nl', 'en', 'et', 'fi', 'fr', 'de', 'el', 'hu', 'it', 'lv', 'lt', 'mt', 'pl', 'pt', 'ro',
  'ru', 'sk', 'sl', 'es', 'sv', 'uk',
];

/** The languages of a whisper.cpp ggml file, from its family name. */
function whisperLanguages(family: string): readonly string[] {
  if (family.endsWith('.en')) return EN_ONLY;
  return family.startsWith('whisper-large-v3') ? WHISPER_V3_LANGUAGES : WHISPER_LANGUAGES;
}

const WHISPER_CPP_REPO = 'ggerganov/whisper.cpp';
const WHISPER_CPP_REVISION = '5359861c739e955e79d9a303bcbc70fb988958b1';
const PARAKEET_REPO = 'ggml-org/parakeet-GGUF';
const PARAKEET_REVISION = '35156454d1a39de06863303dd209fd2bed6ee079';

function hfUrl(repo: string, revision: string, filename: string): string {
  return `https://huggingface.co/${repo}/resolve/${revision}/${filename}`;
}

/** The repo and commit a pinned Hugging Face URL names (the reverse of `hfUrl`). */
function hfPin(url: string): { repo: string; revision: string } {
  const m = /^https:\/\/huggingface\.co\/([^/]+\/[^/]+)\/resolve\/([0-9a-f]{40})\//.exec(url);
  if (!m?.[1] || !m[2]) throw new Error(`not a pinned Hugging Face URL: ${url}`);
  return { repo: m[1], revision: m[2] };
}

/** Our transcribe.cpp GGUF conversion of SraVaani 1.0, pinned to one commit (2026-12-09). */
const SRAVAANI_GGUF_REV = '28989d6c7e9dea41d41b234a5afada7aa6db82c9';

function wrnWhisper(
  family: string,
  quant: string,
  bytes: number,
  sha256: string,
  tier: LabTier,
): LabEntry {
  const filename = `ggml-${family.replace(/^whisper-/, '')}-${quant}.bin`;
  return {
    id: `wrn:${family}-${quant}`,
    engine: 'whisper.rn/whisper',
    family,
    quant,
    filename,
    url: hfUrl(WHISPER_CPP_REPO, WHISPER_CPP_REVISION, filename),
    repo: WHISPER_CPP_REPO,
    revision: WHISPER_CPP_REVISION,
    bytes,
    sha256,
    englishCapable: true,
    languages: whisperLanguages(family),
    tier,
  };
}

function wrnParakeet(quant: string, bytes: number, sha256: string, tier: LabTier): LabEntry {
  const filename = `ggml-parakeet-tdt-0.6b-v3-${quant}.bin`;
  return {
    id: `wrn:parakeet-tdt-0.6b-v3-${quant}`,
    engine: 'whisper.rn/parakeet',
    family: 'parakeet-tdt-0.6b-v3',
    quant,
    filename,
    url: hfUrl(PARAKEET_REPO, PARAKEET_REVISION, filename),
    repo: PARAKEET_REPO,
    revision: PARAKEET_REVISION,
    bytes,
    sha256,
    englishCapable: true,
    languages: PARAKEET_V3_LANGUAGES,
    tier,
  };
}

/** A shipping candidate, reused as it is: its artifact is the one setup installs, never restated. */
function wrnShipping(c: SpeechCandidate, family: string, quant: string): LabEntry {
  const revision = /\/resolve\/([0-9a-f]{40})\//.exec(c.artifact.url)?.[1] ?? '';
  const repo = /^https:\/\/huggingface\.co\/(.+?)\/resolve\//.exec(c.artifact.url)?.[1] ?? '';
  return {
    id: `wrn:${c.id}`,
    engine: 'whisper.rn/whisper',
    family,
    quant,
    filename: c.artifact.filename,
    url: c.artifact.url,
    repo,
    revision,
    bytes: c.artifact.bytes,
    sha256: c.artifact.sha256,
    englishCapable: true,
    languages: whisperLanguages(family),
    tier: 2,
    shippingId: c.id,
  };
}

interface T3Row {
  repo: string;
  revision: string;
  filename: string;
  bytes: number;
  sha256: string;
  family: string;
  quant: string;
  tier: LabTier;
  t3Recommended: boolean;
  languages: readonly string[];
  t3EnErrorPct: number | null;
}

function tc(r: T3Row): LabEntry {
  return {
    id: `tc:${r.family}-${r.quant}`,
    engine: 'transcribe.cpp',
    family: r.family,
    quant: r.quant,
    filename: r.filename,
    url: hfUrl(r.repo, r.revision, r.filename),
    repo: r.repo,
    revision: r.revision,
    bytes: r.bytes,
    sha256: r.sha256,
    englishCapable: r.languages.includes('en'),
    languages: r.languages,
    tier: r.tier,
    t3Recommended: r.t3Recommended,
    t3EnErrorPct: r.t3EnErrorPct,
  };
}

// The unofficial whisper.cpp conversion of AI4Bharat's IndicWhisper Hindi (MIT), public on
// Hugging Face since 2026-12-07. Attribution for any picker: "IndicWhisper Hindi (AI4Bharat
// Vistaar), MIT — unofficial whisper.cpp conversion".
const INDICWHISPER_REPO = 'V3SPER/indicwhisper-hindi-medium-ggml';
const INDICWHISPER_REVISION = 'e722974cf11cd0d0c332019f84c06434edfd0d76';

function indicWhisperVad(quant: string, bytes: number, sha256: string): LabEntry {
  const filename = `ggml-indicwhisper-hindi-medium-${quant}.bin`;
  return {
    id: `wrn:whisper-indicwhisper-hindi-medium-${quant}-vad`,
    engine: 'whisper.rn/whisper-vadchunk',
    family: 'whisper-indicwhisper-hindi-medium-vad',
    quant,
    filename,
    url: hfUrl(INDICWHISPER_REPO, INDICWHISPER_REVISION, filename),
    repo: INDICWHISPER_REPO,
    revision: INDICWHISPER_REVISION,
    bytes,
    sha256,
    englishCapable: true,
    languages: ['hi', 'en'],
    tier: 2,
    noTimestamps: true,
    vadChunk: true,
  };
}

const WHISPER_RN_ENTRIES: readonly LabEntry[] = [
  // Tier 1: the same models as T3's Q8_0 GGUFs.
  wrnWhisper('whisper-tiny', 'q8_0', 43_537_433, 'c2085835d3f50733e2ff6e4b41ae8a2b8d8110461e18821b09a15c40c42d1cca', 1),
  wrnWhisper('whisper-base', 'q8_0', 81_768_585, 'c577b9a86e7e048a0b7eada054f4dd79a56bbfa911fbdacf900ac5b567cbb7d9', 1),
  wrnWhisper('whisper-small', 'q8_0', 264_464_607, '49c8fb02b65e6049d5fa6c04f81f53b867b5ec9540406812c643f177317f779f', 1),
  wrnWhisper('whisper-medium', 'q8_0', 823_369_779, '42a1ffcbe4167d224232443396968db4d02d4e8e87e213d3ee2e03095dea6502', 1),
  wrnWhisper('whisper-large-v3-turbo', 'q8_0', 874_188_075, '317eb69c11673c9de1e1f0d459b253999804ec71ac4c23c17ecf5fbe24e259a1', 1),
  wrnParakeet('q8_0', 668_757_119, '4d64e9e96c2792186d072fde0034df0ad670cf680a2f53069052ead827fd600e', 1),
  // Tier 2: what setup ships today, and Parakeet's smallest file.
  wrnShipping(WHISPER_TURBO, 'whisper-large-v3-turbo', 'q5_0'),
  wrnShipping(WHISPER_SMALL_Q5_1, 'whisper-small', 'q5_1'),
  wrnShipping(WHISPER_BASE_Q5_1, 'whisper-base', 'q5_1'),
  wrnParakeet('q4_0', 355_615_679, 'aa7fe2f5fb47d863ca23e8b1d490632d63a2599f515268b6d6bd656158dad45e', 2),
  // IIT Madras's Hindi fine-tune of Whisper small (vasista22/whisper-hindi-small, Apache-2.0),
  // converted to ggml by a third party. Its card claims Hindi only; English is listed so the lab
  // measures what the fine-tune kept of it. Trained partly on FLEURS train/dev, so it may score
  // better on the FLEURS test clips than on real memos.
  {
    id: 'wrn:whisper-hindi-small-q5_1',
    engine: 'whisper.rn/whisper',
    family: 'whisper-hindi-small',
    quant: 'q5_1',
    filename: 'ggml-hindi-small-q5_1.bin',
    url: hfUrl('alexthe4566/indic-whisper-ggml', '79fb5eabc61418cb4d33d8fd826750b1285fdccd', 'ggml-hindi-small-q5_1.bin'),
    repo: 'alexthe4566/indic-whisper-ggml',
    revision: '79fb5eabc61418cb4d33d8fd826750b1285fdccd',
    bytes: 190_085_487,
    sha256: '6813fed7ffa6c3fa14490c1f1788d2d8b6e3b7badf59a2f75fb4c5c21cf00f3f',
    englishCapable: true,
    languages: ['hi', 'en'],
    tier: 2,
  },
  // The same file without timestamp tokens: in timestamp mode this fine-tune garbles the first
  // word of every 30 s window (tmp/whisperrn-utf8/REPORT.md); without them a memo gets one
  // transcript line per window. Measured both ways before deciding.
  {
    id: 'wrn:whisper-hindi-small-q5_1-nt',
    engine: 'whisper.rn/whisper',
    family: 'whisper-hindi-small-nt',
    quant: 'q5_1',
    filename: 'ggml-hindi-small-q5_1.bin',
    url: hfUrl('alexthe4566/indic-whisper-ggml', '79fb5eabc61418cb4d33d8fd826750b1285fdccd', 'ggml-hindi-small-q5_1.bin'),
    repo: 'alexthe4566/indic-whisper-ggml',
    revision: '79fb5eabc61418cb4d33d8fd826750b1285fdccd',
    bytes: 190_085_487,
    sha256: '6813fed7ffa6c3fa14490c1f1788d2d8b6e3b7badf59a2f75fb4c5c21cf00f3f',
    englishCapable: true,
    languages: ['hi', 'en'],
    tier: 2,
    noTimestamps: true,
  },

  // Oriserve's Whisper-Hindi2Hinglish-Swift (Whisper base fine-tune, Apache-2.0,
  // Oriserve/Whisper-Hindi2Hinglish-Swift @ cd0d4d013062d542569135460a79025337df1982), converted to
  // ggml by a third party. It writes Hindi speech in Roman script ("aapka swagat hai"), so its
  // literal WER on the Devanagari FLEURS references is ~100 %; score it with score.py's cross-script
  // xWER (score.py, applied 2026-12-06). English speech comes out as normal English. The card
  // decodes with `en`; on PC `hi` and `en` were within a point. With timestamps it dropped the first
  // five words of fleurs-hi-23 and lost text on long Hinglish clips (MUCS set xWER 25.7 % with
  // timestamps, 13.5 % without), so the -nt variant follows.
  {
    id: 'wrn:whisper-oriserve-swift-q8_0',
    engine: 'whisper.rn/whisper',
    family: 'whisper-oriserve-swift',
    quant: 'q8_0',
    filename: 'ggml-oriserve-hinglish-q8_0.bin',
    url: hfUrl('anish2305/airnote-hinglish-stt-ggml', 'd4f718b3eb4f3f8026a54c315bcfc54277225b02', 'ggml-oriserve-hinglish-q8_0.bin'),
    repo: 'anish2305/airnote-hinglish-stt-ggml',
    revision: 'd4f718b3eb4f3f8026a54c315bcfc54277225b02',
    bytes: 81_768_585,
    sha256: '8550803dc10fa9f0b3db5cb884f8580c61067b062a67ee169d5789bcd0faec90',
    englishCapable: true,
    languages: ['hi', 'en'],
    tier: 2,
  },
  {
    id: 'wrn:whisper-oriserve-swift-q8_0-nt',
    engine: 'whisper.rn/whisper',
    family: 'whisper-oriserve-swift-nt',
    quant: 'q8_0',
    filename: 'ggml-oriserve-hinglish-q8_0.bin',
    url: hfUrl('anish2305/airnote-hinglish-stt-ggml', 'd4f718b3eb4f3f8026a54c315bcfc54277225b02', 'ggml-oriserve-hinglish-q8_0.bin'),
    repo: 'anish2305/airnote-hinglish-stt-ggml',
    revision: 'd4f718b3eb4f3f8026a54c315bcfc54277225b02',
    bytes: 81_768_585,
    sha256: '8550803dc10fa9f0b3db5cb884f8580c61067b062a67ee169d5789bcd0faec90',
    englishCapable: true,
    languages: ['hi', 'en'],
    tier: 2,
    noTimestamps: true,
  },
  // Oriserve's Whisper-Hindi2Hinglish-Apex (large-v3-turbo fine-tune, Apache-2.0,
  // Oriserve/Whisper-Hindi2Hinglish-Apex @ f3214eed20b4e4d4144e739982d911f87b9cb223), converted by
  // the same publisher as the IIT Madras file. Roman Hindi output, English kept. Same text both
  // ways on FLEURS, but on the MUCS Hinglish set timestamps cost it (xWER 14.9 % vs 11.1 %, and a
  // "ज ज ज ज…" tail after the speech on one clip), so the -nt variant follows.
  {
    id: 'wrn:whisper-oriserve-apex-q5_0',
    engine: 'whisper.rn/whisper',
    family: 'whisper-oriserve-apex',
    quant: 'q5_0',
    filename: 'ggml-hinglish-turbo-q5_0.bin',
    url: hfUrl('alexthe4566/indic-whisper-ggml', '79fb5eabc61418cb4d33d8fd826750b1285fdccd', 'ggml-hinglish-turbo-q5_0.bin'),
    repo: 'alexthe4566/indic-whisper-ggml',
    revision: '79fb5eabc61418cb4d33d8fd826750b1285fdccd',
    bytes: 574_041_195,
    sha256: '9d877151b15cec1feb9110cfbc0a3162cf377bcc0ab1935174226f461cf60f13',
    englishCapable: true,
    languages: ['hi', 'en'],
    tier: 2,
  },
  {
    id: 'wrn:whisper-oriserve-apex-q5_0-nt',
    engine: 'whisper.rn/whisper',
    family: 'whisper-oriserve-apex-nt',
    quant: 'q5_0',
    filename: 'ggml-hinglish-turbo-q5_0.bin',
    url: hfUrl('alexthe4566/indic-whisper-ggml', '79fb5eabc61418cb4d33d8fd826750b1285fdccd', 'ggml-hinglish-turbo-q5_0.bin'),
    repo: 'alexthe4566/indic-whisper-ggml',
    revision: '79fb5eabc61418cb4d33d8fd826750b1285fdccd',
    bytes: 574_041_195,
    sha256: '9d877151b15cec1feb9110cfbc0a3162cf377bcc0ab1935174226f461cf60f13',
    englishCapable: true,
    languages: ['hi', 'en'],
    tier: 2,
    noTimestamps: true,
  },
  // The four local conversions below are hosted in the private repo V3SPER/hindi-whisper-ggml
  // (uploaded 2026-12-06, to be made public later); its model card carries the licence credits.
  // Collabora's Hindi fine-tunes of Whisper base/small/medium (CC BY 4.0; attribution required:
  // "collabora/whisper-*-hindi, Collabora Ltd., CC BY 4.0, converted to ggml and quantised").
  // Devanagari only: they ignore the `en` token and lost English (fleurs-en-0 comes out as
  // Devanagari phonetics). 'en' is listed only because the catalog test requires it, as for the
  // IIT Madras file. Keep timestamps on: without them they repeat until the fallback gives up
  // (FLEURS Hindi WER 54/62/11 % with -nt vs 11/18/8 % with timestamps for base/small/medium on
  // PC; MUCS Hinglish xWER 65/67/50 % vs 38/25/31 %).
  // Trained on FLEURS train among ~3,000 h, so FLEURS test clips may flatter them.
  // Sources: collabora/whisper-base-hindi @ d2ec6a0cc6f6c2412391f0ddf7e50dddaa1d7a34,
  //          collabora/whisper-small-hindi @ c7b7d2c9af0aadeddd655e0bc75652abe3d86822,
  //          collabora/whisper-medium-hindi @ af0b8398ef214823c6c449232d3d15bdd7c53313.
  {
    id: 'wrn:whisper-collabora-hindi-base-q8_0',
    engine: 'whisper.rn/whisper',
    family: 'whisper-collabora-hindi-base',
    quant: 'q8_0',
    filename: 'ggml-collabora-hindi-base-q8_0.bin',
    url: hfUrl('V3SPER/hindi-whisper-ggml', 'eaf6bd7c9809fa6b0a7753d67b36ec75b78b4ac8', 'ggml-collabora-hindi-base-q8_0.bin'),
    repo: 'V3SPER/hindi-whisper-ggml',
    revision: 'eaf6bd7c9809fa6b0a7753d67b36ec75b78b4ac8',
    bytes: 81_768_602,
    sha256: '9b33b6720f0a5ee7e979ecc63765e995ef932d9c24d259639aca32b7f005d955',
    englishCapable: true,
    languages: ['hi', 'en'],
    tier: 2,
  },
  {
    id: 'wrn:whisper-collabora-hindi-small-q8_0',
    engine: 'whisper.rn/whisper',
    family: 'whisper-collabora-hindi-small',
    quant: 'q8_0',
    filename: 'ggml-collabora-hindi-small-q8_0.bin',
    url: hfUrl('V3SPER/hindi-whisper-ggml', 'eaf6bd7c9809fa6b0a7753d67b36ec75b78b4ac8', 'ggml-collabora-hindi-small-q8_0.bin'),
    repo: 'V3SPER/hindi-whisper-ggml',
    revision: 'eaf6bd7c9809fa6b0a7753d67b36ec75b78b4ac8',
    bytes: 264_464_624,
    sha256: '4ee07cf5430379c77701bb258a30afd5270afaff882e6497d1c7d1ecbd164647',
    englishCapable: true,
    languages: ['hi', 'en'],
    tier: 2,
  },
  {
    id: 'wrn:whisper-collabora-hindi-medium-q5_0',
    engine: 'whisper.rn/whisper',
    family: 'whisper-collabora-hindi-medium',
    quant: 'q5_0',
    filename: 'ggml-collabora-hindi-medium-q5_0.bin',
    url: hfUrl('V3SPER/hindi-whisper-ggml', 'eaf6bd7c9809fa6b0a7753d67b36ec75b78b4ac8', 'ggml-collabora-hindi-medium-q5_0.bin'),
    repo: 'V3SPER/hindi-whisper-ggml',
    revision: 'eaf6bd7c9809fa6b0a7753d67b36ec75b78b4ac8',
    bytes: 539_212_484,
    sha256: 'cb96bf5b27933cadf5ab621db1e665e9b6dd0fd08b6577ced4bf5e090c067c50',
    englishCapable: true,
    languages: ['hi', 'en'],
    tier: 2,
  },
  // Zindagi Technologies' Kathbath fine-tune of Whisper small (Apache-2.0,
  // zindagi-technologies/whisper-small-hindi @ 292b4b1b11fb7383405f269834b78a3ba19a03f5; the repo
  // ships no vocab.json, so the converter used Collabora small's, byte-identical to the
  // tokenizer.json vocabulary). Trained with <|notimestamps|>, yet same text both ways on FLEURS and
  // better WITH timestamps on long audio (MUCS multi-window xWER 33 % vs 50 %), so no -nt variant.
  // It KEPT English (fleurs-en-0 with `en`: 5.3 % WER) but translates Hindi speech to English when
  // decoded with `en`. Not trained on FLEURS. Writes English loanwords and numbers in Devanagari.
  {
    id: 'wrn:whisper-zindagi-hindi-small-q8_0',
    engine: 'whisper.rn/whisper',
    family: 'whisper-zindagi-hindi-small',
    quant: 'q8_0',
    filename: 'ggml-zindagi-hindi-small-q8_0.bin',
    url: hfUrl('V3SPER/hindi-whisper-ggml', 'eaf6bd7c9809fa6b0a7753d67b36ec75b78b4ac8', 'ggml-zindagi-hindi-small-q8_0.bin'),
    repo: 'V3SPER/hindi-whisper-ggml',
    revision: 'eaf6bd7c9809fa6b0a7753d67b36ec75b78b4ac8',
    bytes: 264_464_624,
    sha256: 'fc463282518b9ff83ff0502f680009686abd308afd1e62b35f7261c81192f40c',
    englishCapable: true,
    languages: ['hi', 'en'],
    tier: 2,
  },
  // Tier 3: English-only Whisper weights and the large models. large-v3 has no file between
  // Q5_0 (1.08 GB) and the full 3.1 GB; large-v2's Q8_0 is 1.66 GB and may not fit in memory.
  wrnWhisper('whisper-tiny.en', 'q8_0', 43_550_795, '5bc2b3860aa151a4c6e7bb095e1fcce7cf12c7b020ca08dcec0c6d018bb7dd94', 3),
  wrnWhisper('whisper-base.en', 'q8_0', 81_781_811, 'a4d4a0768075e13cfd7e19df3ae2dbc4a68d37d36a7dad45e8410c9a34f8c87e', 3),
  wrnWhisper('whisper-small.en', 'q8_0', 264_477_561, '67a179f608ea6114bd3fdb9060e762b588a3fb3bd00c4387971be4d177958067', 3),
  wrnWhisper('whisper-medium.en', 'q8_0', 823_382_461, '43fa2cd084de5a04399a896a9a7a786064e221365c01700cea4666005218f11c', 3),
  wrnWhisper('whisper-large-v3', 'q5_0', 1_081_140_203, 'd75795ecff3f83b5faa89d1900604ad8c780abd5739fae406de19f23ecd98ad1', 3),
  wrnWhisper('whisper-large-v2', 'q8_0', 1_656_129_691, 'fef54e6d898246a65c8285bfa83bd1807e27fadf54d5d4e81754c47634737e8c', 3),
  // --- VAD-chunked, no-timestamp decoding (added 2026-12-06, appended so no existing id moves) ---
  // Fine-tunes trained with <|notimestamps|> decode garbage in timestamp mode, and without
  // timestamps whisper.cpp keeps at most 220 tokens per 30 s window, so dense Hindi windows lose
  // their tail. These rows cut the clip at pauses (Silero VAD, `vadChunkPlan.ts`) and decode
  // each piece without timestamps: IndicWhisper medium scored 7.1 % WER on the 9 FLEURS Hindi
  // clips this way on PC against 10.5 % for the original model on fixed windows
  // (indicwhisper-hindi-ggml REPORT.md §4f).
  //
  // IndicWhisper Hindi medium (AI4Bharat Vistaar `whisper-medium-hi_alldata_multigpu`, MIT; its
  // generation_config forces <|transcribe|><|notimestamps|>), converted to ggml with whisper.cpp
  // v1.9.6 in the indicwhisper-hindi-ggml workspace. Hindi only; 'en' is listed only because the
  // catalog test requires it, as for the other Hindi fine-tunes.
  // PENDING UPLOAD: the Hugging Face repo and revision below are placeholders (the files are not
  // uploaded yet). Only filename, bytes and sha256 matter to the lab, which pushes the local file;
  // replace repo, revision and url once the upload prints its commit.
  indicWhisperVad('q5_0', 539_212_484, '1833c21156d33da5b60d80fcfa66e722e1f193f4fdf9ae4b063dcfad41da854c'),
  indicWhisperVad('q8_0', 823_369_796, '498ee1101d83e32d863e4334f94a30d8f075565e55a84dd0c8840075a07a8b0f'),
  // Zindagi small: its model card says "no timestamps trained" and its training script set the
  // prefix <|hi|><|transcribe|><|notimestamps|> (zindagi-technologies/whisper-small-hindi @
  // 292b4b1b11fb7383405f269834b78a3ba19a03f5, README "Language / task" and "Preprocessing").
  // Same file as `wrn:whisper-zindagi-hindi-small-q8_0`.
  // Collabora base/small/medium get no VAD variant: they emit real timestamps (their model card's
  // example returns `(0.0, 6.66)` chunks with return_timestamps=True) and broke without them on PC
  // (FLEURS Hindi WER 54/62/11 % with -nt vs 11/18/8 % with timestamps; see their entries above).
  {
    id: 'wrn:whisper-zindagi-hindi-small-q8_0-vad',
    engine: 'whisper.rn/whisper-vadchunk',
    family: 'whisper-zindagi-hindi-small-vad',
    quant: 'q8_0',
    filename: 'ggml-zindagi-hindi-small-q8_0.bin',
    url: hfUrl('V3SPER/hindi-whisper-ggml', 'eaf6bd7c9809fa6b0a7753d67b36ec75b78b4ac8', 'ggml-zindagi-hindi-small-q8_0.bin'),
    repo: 'V3SPER/hindi-whisper-ggml',
    revision: 'eaf6bd7c9809fa6b0a7753d67b36ec75b78b4ac8',
    bytes: 264_464_624,
    sha256: 'fc463282518b9ff83ff0502f680009686abd308afd1e62b35f7261c81192f40c',
    englishCapable: true,
    languages: ['hi', 'en'],
    tier: 2,
    noTimestamps: true,
    vadChunk: true,
  },
];

/** T3 Code's speech catalog (`@handy-computer/models` 0.2.3, engine 0.4.1), phone subset. */
const TRANSCRIBE_CPP_ENTRIES: readonly LabEntry[] = [
  tc({
    repo: 'handy-computer/whisper-medium-gguf',
    revision: 'ec78f06fded51aa82cde751678b78f76f78c8b7f',
    filename: 'whisper-medium-Q8_0.gguf',
    bytes: 831_538_144,
    sha256: '09e6a65e7de377aa5b10bae24608bc6f8ca2ed04b3993ef10d4a02bcd9a82adf',
    family: 'whisper-medium',
    quant: 'q8_0',
    tier: 1,
    t3Recommended: true,
    languages: WHISPER_LANGUAGES,
    t3EnErrorPct: 4.64,
  }),
  tc({
    repo: 'handy-computer/parakeet-tdt-0.6b-v3-gguf',
    revision: '85ac09ea12fc4b1112fa76810059364bc6adc9de',
    filename: 'parakeet-tdt-0.6b-v3-Q8_0.gguf',
    bytes: 739_508_576,
    sha256: '5859f77944efcd8eafa23a6350731960b2b55b2203df51f319665c807d802cc7',
    family: 'parakeet-tdt-0.6b-v3',
    quant: 'q8_0',
    tier: 1,
    t3Recommended: false,
    languages: PARAKEET_V3_LANGUAGES,
    t3EnErrorPct: 4.83,
  }),
  tc({
    repo: 'handy-computer/whisper-small-gguf',
    revision: 'c0214bd34be9296695486f838e0142f900803159',
    filename: 'whisper-small-Q8_0.gguf',
    bytes: 269_751_136,
    sha256: '9b9c8811bbcc82a7766f0fb0925614bdacb0923b2cc630daeac17108b655b860',
    family: 'whisper-small',
    quant: 'q8_0',
    tier: 1,
    t3Recommended: false,
    languages: WHISPER_LANGUAGES,
    t3EnErrorPct: 6.51,
  }),
  tc({
    repo: 'handy-computer/whisper-large-v3-turbo-gguf',
    revision: '5eaf945c7978e564bae5b28a5b1639dd93c2bfb1',
    filename: 'whisper-large-v3-turbo-Q8_0.gguf',
    bytes: 886_381_760,
    sha256: 'b2e30cc286bc9f3aba4db9099fc7403543497c05ce7100d0d83091ddfd25a183',
    family: 'whisper-large-v3-turbo',
    quant: 'q8_0',
    tier: 1,
    t3Recommended: false,
    languages: WHISPER_V3_LANGUAGES,
    t3EnErrorPct: 4.38,
  }),
  tc({
    repo: 'handy-computer/whisper-base-gguf',
    revision: 'e0f69524f648720eca44c024d1d0dbb7027d1fa0',
    filename: 'whisper-base-Q8_0.gguf',
    bytes: 84_962_880,
    sha256: '81c069428bc8a24551a8169cf31cf09bcfd9d4cf50389ae281323c9aa9648c81',
    family: 'whisper-base',
    quant: 'q8_0',
    tier: 1,
    t3Recommended: false,
    languages: WHISPER_LANGUAGES,
    t3EnErrorPct: 9.88,
  }),
  tc({
    repo: 'handy-computer/whisper-tiny-gguf',
    revision: '6687f30c99641ee265df421e582354adbc8848fc',
    filename: 'whisper-tiny-Q8_0.gguf',
    bytes: 45_981_088,
    sha256: '325b9c7997cd1eff81ef709d55766565e71be696130cc3a3d444713798706834',
    family: 'whisper-tiny',
    quant: 'q8_0',
    tier: 1,
    t3Recommended: false,
    languages: WHISPER_LANGUAGES,
    t3EnErrorPct: 13.84,
  }),
  tc({
    repo: 'handy-computer/parakeet-unified-en-0.6b-gguf',
    revision: '7e948f21b7bdbac698d3318db9d350f1096f3b6c',
    filename: 'parakeet-unified-en-0.6b-Q8_0.gguf',
    bytes: 731_357_568,
    sha256: '4b50b6dd862bf6e346929aaf4f5eaacec003bfa3f56462d6c874b41ef2f38795',
    family: 'parakeet-unified-en-0.6b',
    quant: 'q8_0',
    tier: 2,
    t3Recommended: true,
    languages: EN_ONLY,
    t3EnErrorPct: 3.99,
  }),
  tc({
    repo: 'handy-computer/nemotron-3.5-asr-streaming-0.6b-gguf',
    revision: '6d44e540bc31b0de1dbe174a3cea87f53a7f22fb',
    filename: 'nemotron-3.5-asr-streaming-0.6b-Q8_0.gguf',
    bytes: 751_094_240,
    sha256: 'b94545b313b3223fda7b2857a52681da813935c2127643d1e9ff0c23d988089c',
    family: 'nemotron-3.5-asr-streaming-0.6b',
    quant: 'q8_0',
    tier: 2,
    t3Recommended: true,
    languages: ['en', 'es', 'fr', 'it', 'pt', 'nl', 'de', 'tr', 'ru', 'ar', 'hi', 'ja', 'ko', 'vi', 'uk', 'pl', 'sv', 'cs', 'nb', 'da', 'bg', 'fi', 'hr', 'sk', 'zh', 'hu', 'ro', 'et'],
    t3EnErrorPct: 7.9,
  }),
  tc({
    repo: 'handy-computer/canary-180m-flash-gguf',
    revision: '46b86384d1db59108d6e060a0fc00924cb58499f',
    filename: 'canary-180m-flash-Q8_0.gguf',
    bytes: 218_447_648,
    sha256: 'f942ab746040b531a29ab78ca3afc8dc9564efd8e4c942b5541e53644be9c408',
    family: 'canary-180m-flash',
    quant: 'q8_0',
    tier: 2,
    t3Recommended: true,
    languages: ['en', 'de', 'es', 'fr'],
    t3EnErrorPct: 5.98,
  }),
  tc({
    repo: 'handy-computer/parakeet-tdt-0.6b-v2-gguf',
    revision: '07cee0616125a08ef619729bb47f40ef747e4bc4',
    filename: 'parakeet-tdt-0.6b-v2-Q8_0.gguf',
    bytes: 729_574_912,
    sha256: 'f0d0e99cebb6d3b83f1f7069b82b5d3c2e39a54545b0da039cb4bafd9c4e5caa',
    family: 'parakeet-tdt-0.6b-v2',
    quant: 'q8_0',
    tier: 2,
    t3Recommended: false,
    languages: EN_ONLY,
    t3EnErrorPct: 4.11,
  }),
  tc({
    repo: 'handy-computer/Qwen3-ASR-0.6B-gguf',
    revision: 'e4e16599b900eb0cb36e524514756bb92eb092b7',
    filename: 'Qwen3-ASR-0.6B-Q8_0.gguf',
    bytes: 850_423_456,
    sha256: 'f081b2d5e23bd669d92cc331d722a8a0681943b8e6f34b48996fd5c319b5acd8',
    family: 'qwen3-asr-0.6b',
    quant: 'q8_0',
    tier: 2,
    t3Recommended: false,
    languages: ['zh', 'en', 'yue', 'ar', 'de', 'fr', 'es', 'pt', 'id', 'it', 'ko', 'ru', 'th', 'vi', 'ja', 'tr', 'hi', 'ms', 'nl', 'sv', 'da', 'fi', 'pl', 'cs', 'fil', 'fa', 'el', 'ro', 'hu', 'mk'],
    t3EnErrorPct: 4.23,
  }),
  tc({
    repo: 'handy-computer/granite-speech-5.0-470m-turboctc-gguf',
    revision: '2b0b44d0d6c8b94a2e4f04a2cf3ec6a5c054463b',
    filename: 'granite-speech-5.0-470m-turboctc-Q8_0.gguf',
    bytes: 505_606_496,
    sha256: '0408fe0b33be19af5be423d8ba6b43768608b6f065e1ac97b78c84b55c140738',
    family: 'granite-speech-5.0-470m-turboctc',
    quant: 'q8_0',
    tier: 2,
    t3Recommended: false,
    languages: EN_ONLY,
    t3EnErrorPct: 4.61,
  }),
  tc({
    repo: 'handy-computer/parakeet-tdt_ctc-110m-gguf',
    revision: '9d66d34f9e1594075c5dd72c90c0f4c321b29f21',
    filename: 'parakeet-tdt_ctc-110m-Q8_0.gguf',
    bytes: 135_373_280,
    sha256: '7dd44c74a331d788a4e5f8b16913b3feb29ced22cf5613aad0e0f6cd30516296',
    family: 'parakeet-tdt_ctc-110m',
    quant: 'q8_0',
    tier: 2,
    t3Recommended: false,
    languages: EN_ONLY,
    t3EnErrorPct: 6.11,
  }),
  tc({
    repo: 'handy-computer/SenseVoiceSmall-gguf',
    revision: '4a08b8e900b38a977e32eb08d5d0697d6e72ba04',
    filename: 'SenseVoiceSmall-Q8_0.gguf',
    bytes: 252_684_608,
    sha256: '6c759ee4c9748c9b3f7a5a60ca74f0f7e685fb9d45d1378fce7cfd62f59adf29',
    family: 'sensevoicesmall',
    quant: 'q8_0',
    tier: 2,
    t3Recommended: false,
    languages: ['zh', 'yue', 'en', 'ja', 'ko'],
    t3EnErrorPct: 7.14,
  }),
  tc({
    repo: 'handy-computer/moonshine-base-gguf',
    revision: '3ef112378a8cf46ac8b278d9bfa2d15c846704b8',
    filename: 'moonshine-base-Q8_0.gguf',
    bytes: 77_476_480,
    sha256: '7f0027dfd857d310b63a85ef57cadf183da712cc374f85a648f8bc18aaa2efc8',
    family: 'moonshine-base',
    quant: 'q8_0',
    tier: 2,
    t3Recommended: false,
    languages: EN_ONLY,
    t3EnErrorPct: 12.25,
  }),
  tc({
    repo: 'handy-computer/moonshine-streaming-medium-gguf',
    revision: 'c722a9455a40a1844c3d25267dc84eff61d8dd84',
    filename: 'moonshine-streaming-medium-Q8_0.gguf',
    bytes: 295_793_568,
    sha256: 'f7c9564249b508f6012927ec4f9e536087da53a7047f858ca9975bea5f75299e',
    family: 'moonshine-streaming-medium',
    quant: 'q8_0',
    tier: 2,
    t3Recommended: false,
    languages: EN_ONLY,
    t3EnErrorPct: 7.87,
  }),
  tc({
    repo: 'handy-computer/moonshine-streaming-small-gguf',
    revision: '41444173ed8210852a883e046fadcfba3e7bfbae',
    filename: 'moonshine-streaming-small-Q8_0.gguf',
    bytes: 198_506_848,
    sha256: 'd03670f69629b649085d0f44a63d97668b4119117cc9611a4e4ad94341713dfc',
    family: 'moonshine-streaming-small',
    quant: 'q8_0',
    tier: 2,
    t3Recommended: false,
    languages: EN_ONLY,
    t3EnErrorPct: 8.55,
  }),
  tc({
    repo: 'handy-computer/moonshine-streaming-tiny-gguf',
    revision: '85ddff612fa3a2cf40b2f745abcfa90ef82f293b',
    filename: 'moonshine-streaming-tiny-Q8_0.gguf',
    bytes: 50_462_816,
    sha256: '930e4622ad3a24158b91406c30c977fa6a26b34cb32d6ac3e57cfb23383a869e',
    family: 'moonshine-streaming-tiny',
    quant: 'q8_0',
    tier: 2,
    t3Recommended: false,
    languages: EN_ONLY,
    t3EnErrorPct: 18.18,
  }),
  tc({
    repo: 'handy-computer/moonshine-tiny-gguf',
    revision: 'f5c11906eba3f44cf305eed30feb9cbfb0b4b9d0',
    filename: 'moonshine-tiny-Q8_0.gguf',
    bytes: 35_466_912,
    sha256: '2fd348d7b38f97d309cc3ec6848f3f57f537b80244950f07d2637e463f95a3a1',
    family: 'moonshine-tiny',
    quant: 'q8_0',
    tier: 2,
    t3Recommended: false,
    languages: EN_ONLY,
    t3EnErrorPct: 14.13,
  }),
  // Local transcribe.cpp conversions (tmp/indic-models/tc/REPORT.md). Unless an entry says it is
  // hosted, `url` names the source repo for provenance only; the lab pushes these files from the
  // PC either way. F16 SraVaani and
  // both Q8_0 Flex and Core (1.41 GB) are left out: over the phone subset's 1.3 GB.
  // ARTPARK-IISc/SraVaani-1.0 (MIT, gated), FastConformer TDT 0.44B, 65 Indian languages, native script.
  // Converted from the repo's FP16 TorchScript with a local convert-parakeet.py profile
  // (tmp/indic-models/tc/REPORT.md section 2); source revision a7254684e699e464fb70d10ad301e28fa0330cad.
  // HOSTED since 2026-12-09 at V3SPER/sravaani-1.0-gguf (private until the copyright line is
  // settled; the lab still pushes the files from the PC). The Q8_0 is the shipping candidate
  // `tc-sravaani-1.0-q8_0` (SRAVAANI_10_Q8_0_TC), the same bytes.
  // No language token: script is automatic; the hint is accepted and has no effect.
  // GGUF also lists no 639-1 codes for brx/doi/kok/mai/mni/sat (supported by the card).
  {
    id: 'tc:sravaani-1.0-q8_0',
    engine: 'transcribe.cpp',
    family: 'sravaani-1.0',
    quant: 'q8_0',
    filename: 'sravaani-1.0-Q8_0.gguf',
    url: hfUrl('V3SPER/sravaani-1.0-gguf', SRAVAANI_GGUF_REV, 'sravaani-1.0-Q8_0.gguf'),
    repo: 'V3SPER/sravaani-1.0-gguf',
    revision: SRAVAANI_GGUF_REV,
    bytes: 524_326_080,
    sha256: '4d5a80ac254fcd523a27de0e60df2d10dd049b425c2114a6fa12eeb824a4b853',
    englishCapable: true,
    languages: ['as', 'bn', 'gu', 'hi', 'kn', 'ml', 'mr', 'ne', 'or', 'pa', 'sa', 'sd', 'ta', 'te', 'en'],
    tier: 2,
  },
  // SraVaani 1.5 (v0.40): the file setup ships, read from the candidate rather than restated, so
  // the lab always measures the bytes a phone downloads (`ai-setup/sravaani-1.5.json`).
  {
    id: 'tc:sravaani-1.5-q8_0',
    engine: 'transcribe.cpp',
    family: 'sravaani-1.5',
    quant: 'q8_0',
    filename: SRAVAANI_15_Q8_0_TC.artifact.filename,
    url: SRAVAANI_15_Q8_0_TC.artifact.url,
    ...hfPin(SRAVAANI_15_Q8_0_TC.artifact.url),
    bytes: SRAVAANI_15_Q8_0_TC.artifact.bytes,
    sha256: SRAVAANI_15_Q8_0_TC.artifact.sha256,
    englishCapable: true,
    languages: ['as', 'bn', 'gu', 'hi', 'kn', 'ml', 'mr', 'ne', 'or', 'pa', 'sa', 'sd', 'ta', 'te', 'en'],
    tier: 2,
  },
  // SraVaani 1.0 again, Q5_K_M (hosted in the same repo; never run on the phone).
  {
    id: 'tc:sravaani-1.0-q5_k_m',
    engine: 'transcribe.cpp',
    family: 'sravaani-1.0',
    quant: 'q5_k_m',
    filename: 'sravaani-1.0-Q5_K_M.gguf',
    url: hfUrl('V3SPER/sravaani-1.0-gguf', SRAVAANI_GGUF_REV, 'sravaani-1.0-Q5_K_M.gguf'),
    repo: 'V3SPER/sravaani-1.0-gguf',
    revision: SRAVAANI_GGUF_REV,
    bytes: 388_814_016,
    sha256: '5d0214e174bdf30a8f67286e5beea625d2e80f636587c2d64695ea1b8812f778',
    englishCapable: true,
    languages: ['as', 'bn', 'gu', 'hi', 'kn', 'ml', 'mr', 'ne', 'or', 'pa', 'sa', 'sd', 'ta', 'te', 'en'],
    tier: 2,
  },
  // bodhan-ai/indic-transcribe-flex (Indic Open Model License v1.0 + CC BY 4.0 base; gated), canary-1b-v2
  // derivative. Native-script output (the pinned 9-slot canary2 prompt). Mixed/romanized need a
  // re-pointed GGUF or a runtime patch (REPORT.md section 3.3).
  // LOCAL CONVERSION, NOT HOSTED (local convert-canary.py direct loader). Hosting needs a licence check.
  // GGUF also carries 639-3: bgc bhb bho brx doi hne kok mai mni sat.
  {
    id: 'tc:indic-transcribe-flex-q5_k_m',
    engine: 'transcribe.cpp',
    family: 'indic-transcribe-flex',
    quant: 'q5_k_m',
    filename: 'indic-transcribe-flex-Q5_K_M.gguf',
    url: hfUrl('bodhan-ai/indic-transcribe-flex', 'ecba9bac9013c0340fe814b336897ee51ed80be9', 'indic-transcribe-flex-Q5_K_M.gguf'),
    repo: 'bodhan-ai/indic-transcribe-flex',
    revision: 'ecba9bac9013c0340fe814b336897ee51ed80be9',
    bytes: 1_020_583_328,
    sha256: '374a46138d96bc5d74618293d271916f1a7dc89c348b5ffb57ac6f5752a83fde',
    englishCapable: true,
    languages: ['as', 'bn', 'en', 'gu', 'hi', 'kn', 'ks', 'ml', 'mr', 'ne', 'or', 'pa', 'sa', 'sd', 'ta', 'te', 'ur'],
    tier: 2,
  },
  // bodhan-ai/indic-transcribe-core (same licence; gated), native script only; English comes out in ALL CAPS.
  // LOCAL CONVERSION, NOT HOSTED. GGUF also carries 639-3: bhb bho brx doi kok mai mni sat.
  {
    id: 'tc:indic-transcribe-core-q5_k_m',
    engine: 'transcribe.cpp',
    family: 'indic-transcribe-core',
    quant: 'q5_k_m',
    filename: 'indic-transcribe-core-Q5_K_M.gguf',
    url: hfUrl('bodhan-ai/indic-transcribe-core', 'e083ab7dfeeddcb5c0b4a2d7df53f53e7b0f1537', 'indic-transcribe-core-Q5_K_M.gguf'),
    repo: 'bodhan-ai/indic-transcribe-core',
    revision: 'e083ab7dfeeddcb5c0b4a2d7df53f53e7b0f1537',
    bytes: 1_020_583_136,
    sha256: '70e8b4b9775dbc12ddfd9222156371ba5e819bb1e398039ba462951437bf60b9',
    englishCapable: true,
    languages: ['as', 'bn', 'en', 'gu', 'hi', 'kn', 'ks', 'ml', 'mr', 'ne', 'or', 'pa', 'sa', 'sd', 'ta', 'te', 'ur'],
    tier: 2,
  },
  tc({
    repo: 'handy-computer/parakeet-ultra-gguf',
    revision: '39eeb55181f0d354fd934f06e92fd8d5037fed8e',
    filename: 'parakeet-ultra-Q8_0.gguf',
    bytes: 740_363_168,
    sha256: '007a59761e9258779f189df396b50d12b83bb5b79e66df4b955c230d2f2a0a59',
    family: 'parakeet-ultra',
    quant: 'q8_0',
    tier: 3,
    t3Recommended: false,
    languages: ['en', 'de', 'fr', 'es', 'it', 'pt', 'ru', 'uk', 'hr', 'sl', 'lv', 'lt', 'et', 'fi', 'sv', 'da', 'nl', 'pl', 'cs', 'sk', 'hu', 'ro', 'bg', 'el', 'mt'],
    t3EnErrorPct: 4.26,
  }),
  tc({
    repo: 'handy-computer/Fun-ASR-MLT-Nano-2512-gguf',
    revision: '0b8f9c7bc545a219658aeb1dd4eeaa55d1cf89f3',
    filename: 'Fun-ASR-MLT-Nano-2512-Q8_0.gguf',
    bytes: 891_271_232,
    sha256: 'd12476d8d9f2baa0ebf738fa955fa05ed33a654f1567289033a810c45d9d9002',
    family: 'fun-asr-mlt-nano-2512',
    quant: 'q8_0',
    tier: 3,
    t3Recommended: false,
    languages: ['zh', 'en', 'yue', 'ja', 'ko', 'vi', 'id', 'th', 'ms', 'tl', 'ar', 'hi', 'bg', 'hr', 'cs', 'da', 'nl', 'et', 'fi', 'el', 'hu', 'ga', 'lv', 'lt', 'mt', 'pl', 'pt', 'ro', 'sk', 'sl', 'sv'],
    t3EnErrorPct: 4.9,
  }),
  tc({
    repo: 'handy-computer/canary-1b-v2-gguf',
    revision: '58d13c2c0102229aad45f7e19a77ddc42b41dd9a',
    filename: 'canary-1b-v2-Q8_0.gguf',
    bytes: 1_144_290_016,
    sha256: '224f83d1bc487b3303b495a7d6874912fdece93de19d1a04b550829c30a5d289',
    family: 'canary-1b-v2',
    quant: 'q8_0',
    tier: 3,
    t3Recommended: false,
    languages: ['bg', 'hr', 'cs', 'da', 'nl', 'en', 'et', 'fi', 'fr', 'de', 'el', 'hu', 'it', 'lv', 'lt', 'mt', 'pl', 'pt', 'ro', 'sk', 'sl', 'es', 'sv', 'ru', 'uk'],
    t3EnErrorPct: 4.47,
  }),
  tc({
    repo: 'handy-computer/Fun-ASR-Nano-2512-gguf',
    revision: '30360f003f99929c1e25c3f6222d02eccb04663c',
    filename: 'Fun-ASR-Nano-2512-Q8_0.gguf',
    bytes: 891_270_912,
    sha256: '681caef6df15a2c0e153b40ca7fe4087fdf65751fa5e6fe605d8a75dff969e61',
    family: 'fun-asr-nano-2512',
    quant: 'q8_0',
    tier: 3,
    t3Recommended: false,
    languages: ['zh', 'en', 'ja'],
    t3EnErrorPct: 5.49,
  }),
  tc({
    repo: 'handy-computer/canary-1b-flash-gguf',
    revision: 'bd27c7ef67ca6347ae2f729a130658466beecc85',
    filename: 'canary-1b-flash-Q8_0.gguf',
    bytes: 1_048_131_424,
    sha256: 'b23202a996d716c8d90c2c0da708ef72c9d340eda0e90c9e4a4436064de980ea',
    family: 'canary-1b-flash',
    quant: 'q8_0',
    tier: 3,
    t3Recommended: false,
    languages: ['en', 'de', 'es', 'fr'],
    t3EnErrorPct: 4.75,
  }),
  tc({
    repo: 'handy-computer/nemotron-speech-streaming-en-0.6b-gguf',
    revision: '7d9b719206789e4068d87c6398262ab4dfd4e45d',
    filename: 'nemotron-speech-streaming-en-0.6b-Q8_0.gguf',
    bytes: 729_650_176,
    sha256: '90d8c89714cd31efc88be62a40c6b2bea57e0cc2063af1ffe2c28f1a228ca110',
    family: 'nemotron-speech-streaming-en-0.6b',
    quant: 'q8_0',
    tier: 3,
    t3Recommended: false,
    languages: EN_ONLY,
    t3EnErrorPct: 6.43,
  }),
  tc({
    repo: 'handy-computer/parakeet-ctc-0.6b-gguf',
    revision: 'cdc56f0467ec675a9509a46ef2e83f4c9e49af94',
    filename: 'parakeet-ctc-0.6b-Q8_0.gguf',
    bytes: 722_271_424,
    sha256: 'e47ae86c1b34dbaf054334592575c29aee7de3546e75d1f0ccee05904c5c49ae',
    family: 'parakeet-ctc-0.6b',
    quant: 'q8_0',
    tier: 3,
    t3Recommended: false,
    languages: EN_ONLY,
    t3EnErrorPct: 5.53,
  }),
  tc({
    repo: 'handy-computer/parakeet-ctc-1.1b-gguf',
    revision: 'a9607fbeb480b4a66a3e8bd77efc490e8410cdd4',
    filename: 'parakeet-ctc-1.1b-Q8_0.gguf',
    bytes: 1_259_869_216,
    sha256: '4f66c66bdef2c6901384a218a01d8a614698010e880bbdfe44f3bcf0b11ae0f2',
    family: 'parakeet-ctc-1.1b',
    quant: 'q8_0',
    tier: 3,
    t3Recommended: false,
    languages: EN_ONLY,
    t3EnErrorPct: 5.61,
  }),
  tc({
    repo: 'handy-computer/parakeet-rnnt-0.6b-gguf',
    revision: '6001ebcc1c64dd821cf70b7b4ffdd4d18097760a',
    filename: 'parakeet-rnnt-0.6b-Q8_0.gguf',
    bytes: 729_687_456,
    sha256: '06da5ba773736984e0513037b27ff9300e95c55eaa2b79dbc688efc34b25df51',
    family: 'parakeet-rnnt-0.6b',
    quant: 'q8_0',
    tier: 3,
    t3Recommended: false,
    languages: EN_ONLY,
    t3EnErrorPct: 4.57,
  }),
  tc({
    repo: 'handy-computer/parakeet-rnnt-1.1b-gguf',
    revision: '58c3f5108699a6aba6d6dbb21f8fa153fe7d3f62',
    filename: 'parakeet-rnnt-1.1b-Q8_0.gguf',
    bytes: 1_267_285_248,
    sha256: 'e1918556aa0e2b857c12cb365cff4f33b0f1cbcc0e0769499ec38948c8363775',
    family: 'parakeet-rnnt-1.1b',
    quant: 'q8_0',
    tier: 3,
    t3Recommended: false,
    languages: EN_ONLY,
    t3EnErrorPct: 4.45,
  }),
  tc({
    repo: 'handy-computer/parakeet-tdt_ctc-1.1b-gguf',
    revision: 'f1ea20171bfb7a1741e8b695d02e0a9bb2855996',
    filename: 'parakeet-tdt_ctc-1.1b-Q8_0.gguf',
    bytes: 1_267_288_320,
    sha256: '56e826b96d0a625eb41f18d8f51d8600e8ec5959bf5278fe3929e5efefe787d6',
    family: 'parakeet-tdt_ctc-1.1b',
    quant: 'q8_0',
    tier: 3,
    t3Recommended: false,
    languages: EN_ONLY,
    t3EnErrorPct: 4.68,
  }),
  tc({
    repo: 'handy-computer/parakeet-tdt-1.1b-gguf',
    revision: '8c21810615694c53a4f4745996190fcca880f8e5',
    filename: 'parakeet-tdt-1.1b-Q8_0.gguf',
    bytes: 1_267_288_736,
    sha256: '8479e1ed0b7244e293ed81f547c69074a38c00e17511d8ecae2d273bc7b2ceda',
    family: 'parakeet-tdt-1.1b',
    quant: 'q8_0',
    tier: 3,
    t3Recommended: false,
    languages: EN_ONLY,
    t3EnErrorPct: 4.24,
  }),
  tc({
    repo: 'handy-computer/whisper-base.en-gguf',
    revision: 'cf0804db15fb341d00c9274b90da9cbb4fe2e5c6',
    filename: 'whisper-base.en-Q8_0.gguf',
    bytes: 84_886_208,
    sha256: '3b46ca40bccbf7609c68d88a36d96077a04ca7c87f2060ede06f129fac3e7652',
    family: 'whisper-base.en',
    quant: 'q8_0',
    tier: 3,
    t3Recommended: false,
    languages: EN_ONLY,
    t3EnErrorPct: 7.6,
  }),
  tc({
    repo: 'handy-computer/whisper-medium.en-gguf',
    revision: 'f25c70d9095dcfdad187ebb3b113d157b414aee8',
    filename: 'whisper-medium.en-Q8_0.gguf',
    bytes: 831_460_928,
    sha256: '03d7257fef498750ce272631bc6a34de322fc2b438aab5c268ff49dfd1b64c49',
    family: 'whisper-medium.en',
    quant: 'q8_0',
    tier: 3,
    t3Recommended: false,
    languages: EN_ONLY,
    t3EnErrorPct: 4.88,
  }),
  tc({
    repo: 'handy-computer/whisper-small.en-gguf',
    revision: '41b0f75fd44415ba127a5356c5ba9ed450c1debd',
    filename: 'whisper-small.en-Q8_0.gguf',
    bytes: 269_674_144,
    sha256: '9614e6b7fda2d26018e4f268aece8ca25a83296ea0b534169a585b740bfd71ef',
    family: 'whisper-small.en',
    quant: 'q8_0',
    tier: 3,
    t3Recommended: false,
    languages: EN_ONLY,
    t3EnErrorPct: 6.14,
  }),
  tc({
    repo: 'handy-computer/whisper-tiny.en-gguf',
    revision: 'becb8bcb804405dc97b380a523d9975888820986',
    filename: 'whisper-tiny.en-Q8_0.gguf',
    bytes: 45_904_544,
    sha256: 'e8c9b73c06344307d8b346e07fbe93dd88d894627854bcff31523f1ce44394fa',
    family: 'whisper-tiny.en',
    quant: 'q8_0',
    tier: 3,
    t3Recommended: false,
    languages: EN_ONLY,
    t3EnErrorPct: 10.72,
  }),
];

/** Every lab model, in run order: tier first, then the order above (whisper.rn before
 *  transcribe.cpp inside a tier, so each head-to-head pair runs close together). */
export const LAB_CATALOG: readonly LabEntry[] = [...WHISPER_RN_ENTRIES, ...TRANSCRIBE_CPP_ENTRIES]
  .map((entry, index) => ({ entry, index }))
  .sort((a, b) => a.entry.tier - b.entry.tier || a.index - b.index)
  .map(({ entry }) => entry);

/**
 * The Silero VAD model the `whisper.rn/whisper-vadchunk` engine loads from the lab folder.
 * Deliberately NOT in `LAB_CATALOG`: it is not a speech model, and `run-lab.ps1` deletes each
 * catalog model's file after its run, which would pull it out from under the next VAD row.
 * Push it once (`adb push ggml-silero-v6.2.0.bin <lab folder>/`). Pinned like the catalog:
 * ggml-org/whisper-vad at a commit, bytes and sha256 from the Hugging Face API (2026-12-06);
 * the same file the PC reference used (indicwhisper-hindi-ggml REPORT.md §4f).
 */
export const LAB_VAD_MODEL = {
  filename: 'ggml-silero-v6.2.0.bin',
  url: hfUrl('ggml-org/whisper-vad', '9ffd54a1e1ee413ddf265af9913beaf518d1639b', 'ggml-silero-v6.2.0.bin'),
  repo: 'ggml-org/whisper-vad',
  revision: '9ffd54a1e1ee413ddf265af9913beaf518d1639b',
  bytes: 885_098,
  sha256: '2aa269b785eeb53a82983a20501ddf7c1d9c48e33ab63a41391ac6c9f7fb6987',
} as const;

export function labEntry(id: string): LabEntry | null {
  return LAB_CATALOG.find((e) => e.id === id) ?? null;
}

/** The runtime name a lab row records: whisper.rn's pinned version for its two engines, and the
 *  engine version T3's catalog was built for (the native module reports its own at run time). */
export function labRuntimeName(engine: LabEngine): string {
  return engine === 'transcribe.cpp' ? 'transcribe.cpp' : PHONE_SPEECH_RUNTIME;
}

/** Pairs of entries that are the same model and quantisation on two runtimes. */
export function labHeadToHeadPairs(catalog: readonly LabEntry[] = LAB_CATALOG): [LabEntry, LabEntry][] {
  const pairs: [LabEntry, LabEntry][] = [];
  for (const a of catalog) {
    if (a.engine === 'transcribe.cpp') continue;
    const b = catalog.find((e) => e.engine === 'transcribe.cpp' && e.family === a.family && e.quant === a.quant);
    if (b) pairs.push([a, b]);
  }
  return pairs;
}

// --- Run rules (pure, so jest can pin them) --------------------------------------------------

/**
 * The thread count whisper.rn picks when a caller passes none (`RNWhisperJSI.cpp`,
 * `createTranscribeConfig` and `createParakeetTranscribeConfig`: 2 on a 4-core phone, else at
 * most 4). The lab passes this same number to Parakeet and transcribe.cpp, so every engine runs
 * with the threads the shipping Whisper path gets. Null when the core count is unknown: each
 * engine then uses its own default, and the meta file says so.
 */
export function whisperRnDefaultThreads(cores: number | null | undefined): number | null {
  if (!cores || !Number.isInteger(cores) || cores <= 0) return null;
  return cores === 4 ? 2 : Math.min(4, cores);
}

/** An absolute file-system path from a `file://` URI (the transcribe.cpp module takes paths). */
export function labFsPath(uri: string): string {
  if (!uri.startsWith('file://')) return uri;
  const path = uri.slice('file://'.length);
  try {
    return decodeURIComponent(path);
  } catch {
    return path;
  }
}

/** Compute slower than this many times the audio's length on a model's first clip skips the
 *  rest of that model's clips: a model that slow is out of the running, and finishing its
 *  eleven clips would cost the run an hour. */
export const LAB_TOO_SLOW_FACTOR = 8;

export function isTooSlow(computeMs: number, audioSeconds: number): boolean {
  if (!Number.isFinite(computeMs) || !Number.isFinite(audioSeconds) || audioSeconds <= 0) return false;
  return computeMs > LAB_TOO_SLOW_FACTOR * audioSeconds * 1000;
}

/** A fixture clip's language; a clip from before the field existed is English. */
export function labClipLanguage(clip: { language?: string | null }): string {
  return typeof clip.language === 'string' && clip.language.trim() ? clip.language.trim() : 'en';
}

/** Whether the lab runs this model on a clip in `language`. A model that lacks the language is
 *  skipped on that clip (its row says `skipped: 'language'`), never forced through it: forcing
 *  Hindi on an English-only model measures nothing the ranker could use, and costs minutes. */
export function labSupportsLanguage(entry: Pick<LabEntry, 'languages'>, language: string): boolean {
  return entry.languages.includes(language);
}

/** Each run writes its own pair of files, so an earlier run is never overwritten. */
export function labRunFileNames(startedAt: number): { results: string; meta: string } {
  return { results: `results-${startedAt}.json`, meta: `meta-${startedAt}.json` };
}

/**
 * The deep link's `variant` (`run-lab.ps1 -Variant`). Absent → auto (`{}`). A variant this build
 * does not ship (an old `variant=i8mm` link, a typo) is an error the screen shows instead of
 * starting the run: silently running auto would record a forced run that never happened
 * (review of 2026-12-10, nit 1).
 */
export function labVariantParam(v: string | null | undefined): { variant?: TranscribeCppCpuVariant; error?: string } {
  if (v === undefined || v === null || v === '') return {};
  if ((Object.keys(TRANSCRIBE_CPP_CPU_MARCH) as string[]).includes(v)) return { variant: v as TranscribeCppCpuVariant };
  return {
    error: `variant=${v} is not a CPU build of this app (${Object.keys(TRANSCRIBE_CPP_CPU_MARCH).join(', ')}); nothing was run.`,
  };
}

/** The deep link's `hint` (`run-lab.ps1 -Hint`), if it names a transcribe.cpp hint mode. */
export function labHintParam(v: string | null | undefined): TranscribeCppLanguageHint | undefined {
  return isTranscribeCppLanguageHint(v) ? v : undefined;
}

/**
 * The language-hint mode a transcribe.cpp lab clip runs with: the one asked for (`hint=`), else
 * what production uses for that model and language (the shipping candidate, `tc:x` ↔ `tc-x`), so
 * a run without `-Hint` measures the shipped behaviour; `'native'` for a model setup does not
 * ship. Undefined for the other engines.
 */
export function labLanguageHint(
  entry: Pick<LabEntry, 'id' | 'engine' | 'shippingId'>,
  language: string,
  requested?: TranscribeCppLanguageHint,
): TranscribeCppLanguageHint | undefined {
  if (entry.engine !== 'transcribe.cpp') return undefined;
  if (requested) return requested;
  const shipped = speechCandidate(entry.shippingId ?? entry.id.replace(/^tc:/, 'tc-'));
  return shipped && shipped.runtime === 'transcribe.cpp' ? transcribeCppLanguageHintFor(shipped, language) : 'native';
}
