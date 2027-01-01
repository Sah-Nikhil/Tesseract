import { QWEN3_TITLES } from './artifacts';

// Lab only: the text models the chat-model benchmark (`labChatBenchmark.ts`) can run, and its
// deep link's parameters. **Not a shipping catalog**: the app never downloads, offers or loads
// one of these outside the benchmark. The files are pushed into the lab folder over adb
// (`docs/ops/chat-model-lab.md`).
//
// Bytes and sha256 are the LFS pointers at the pinned commit (Hugging Face API
// `tree/<revision>`, read 2026-12-28). The phone checks the size before a load; the runbook
// checks the sha256 after the push, because hashing in the app would read the whole file into the
// page cache and turn the cold load into a warm one.

export interface LabChatModel {
  /** The deep link's `only=`. */
  id: string;
  filename: string;
  bytes: number;
  sha256: string;
  url: string;
  /** The title model the app ships today: the reference the others are compared with. */
  baseline?: boolean;
}

function unsloth(size: '2B' | '0.8B', revision: string, quant: string, bytes: number, sha256: string): LabChatModel {
  const filename = `Qwen3.5-${size}-${quant}.gguf`;
  return {
    id: filename.replace(/\.gguf$/, '').toLowerCase(),
    filename,
    bytes,
    sha256,
    url: `https://huggingface.co/unsloth/Qwen3.5-${size}-GGUF/resolve/${revision}/${filename}`,
  };
}

const REV_2B = 'f6d5376be1edb4d416d56da11e5397a961aca8ae';
const REV_08B = '6ab461498e2023f6e3c1baea90a8f0fe38ab64d0';

/** In the order they run. */
export const LAB_CHAT_MODELS: readonly LabChatModel[] = [
  unsloth('2B', REV_2B, 'Q4_K_M', 1_280_835_840, 'aaf42c8b7c3cab2bf3d69c355048d4a0ee9973d48f16c731c0520ee914699223'),
  unsloth('2B', REV_2B, 'Q4_0', 1_214_873_856, 'cd70221bebaee0503e0f6717e174250cd7825aa88438b3aabec9ad55731d9bb1'),
  unsloth('0.8B', REV_08B, 'Q4_K_M', 532_517_120, 'bd258782e35f7f458f8aced1adc053e6e92e89bc735ba3be89d38a06121dc517'),
  {
    id: 'qwen3-1.7b-q8_0',
    filename: QWEN3_TITLES.filename,
    bytes: QWEN3_TITLES.bytes,
    sha256: QWEN3_TITLES.sha256,
    url: QWEN3_TITLES.url,
    baseline: true,
  },
];

/** The llama.rn release this benchmark was written against (`bun.lock`; a test keeps them equal). */
export const LAB_LLAMA_RN_VERSION = '0.12.5';

export type LabPromptSize = 'full' | 'short';
export const LAB_MAX_REPEAT = 10;

export interface LabChatOptions {
  /** One catalog id; absent = every model whose file is there. */
  only?: string;
  prompt: LabPromptSize;
  /** Warm passes over the questions, each with the notes in another order. */
  repeat: number;
}

/**
 * The parameters of `tesseract://diagnostics?run=chat&only=<id>&prompt=short|full&repeat=<n>`.
 * Anything unknown is an error the screen shows, and nothing starts: a typo that quietly ran the
 * defaults would record a run nobody asked for.
 */
export function labChatParams(p: { only?: string; prompt?: string; repeat?: string }): {
  options?: LabChatOptions;
  error?: string;
} {
  if (p.only && !LAB_CHAT_MODELS.some((m) => m.id === p.only)) {
    return { error: `only=${p.only} is not a chat lab model (${LAB_CHAT_MODELS.map((m) => m.id).join(', ')}); nothing was run.` };
  }
  if (p.prompt && p.prompt !== 'full' && p.prompt !== 'short') {
    return { error: `prompt=${p.prompt} must be full or short; nothing was run.` };
  }
  const repeat = p.repeat ? Number(p.repeat) : 1;
  if (!Number.isInteger(repeat) || repeat < 1 || repeat > LAB_MAX_REPEAT) {
    return { error: `repeat=${p.repeat} must be a whole number from 1 to ${LAB_MAX_REPEAT}; nothing was run.` };
  }
  return { options: { ...(p.only ? { only: p.only } : {}), prompt: p.prompt === 'short' ? 'short' : 'full', repeat } };
}

/** Each run writes its own file, so an earlier run is never overwritten. */
export function labChatResultsName(startedAt: number): string {
  return `chat-results-${startedAt}.json`;
}
