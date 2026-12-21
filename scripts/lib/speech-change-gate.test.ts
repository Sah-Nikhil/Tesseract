import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// v0.37 (ADR-0058 amendment of 2026-12-10) — the speech model configuration (slider, languages,
// a self-tuning Switch) changes only while the transcription queue is empty, and a new model
// takes over only after the memo in progress.
//
// The rules are pure and jest-tested (`apps/mobile/src/ai/setup/changeGate.test.ts`,
// `applyRun.test.ts`). The screen, `setup.ts` and `pipeline.ts` import native modules, so jest
// cannot reach them; this reads the wiring between them.

const MOBILE = join(import.meta.dir, "../../apps/mobile/src");
const read = (path: string) => readFileSync(join(MOBILE, path), "utf8");
const screen = read("app/ai-setup.tsx");
const setup = read("ai/setup/setup.ts");
const pipeline = read("ai/pipeline.ts");
const transcription = read("ai/transcription.ts");

const has = (text: string, pattern: RegExp) => pattern.test(text);

describe("v0_37 model-change gate wiring", () => {
  test("the setup screen disables the slider, the languages, Apply and Switch on the gate", () => {
    expect(has(screen, /<Segmented[^>]*disabled=\{gate\.locked\}/)).toBe(true);
    // The language pills, the suggestion's Switch and Apply / Continue.
    expect(screen.match(/disabled=\{gate\.locked\}/g)?.length ?? 0).toBeGreaterThanOrEqual(4);
    expect(has(screen, /useSpeechChangeGate\(state\.selection !== null\)/)).toBe(true);
    expect(has(screen, /\{gate\.message\}/)).toBe(true);
  });

  test("the setup screen shows the download-period note", () => {
    // True per memo coverage (review 2026-12-10, S1): the chosen languages and every resolvable
    // model's languages go in.
    expect(has(screen, /modelChangeNote\(\{[^}]*speechCoverage: readiness\.speechCoverage/)).toBe(true);
    expect(has(screen, /modelChangeNote\(\{[^}]*languages: state\.languages/)).toBe(true);
    expect(has(screen, /\{changeNote\}/)).toBe(true);
  });

  test("Apply and Switch are gated where they are enforced, on the real queue", () => {
    expect(has(setup, /speechQueueCount: \(\) => currentSpeechQueueCount\(\)/)).toBe(true);
    expect(has(setup, /listSpeechQueueRows\(/)).toBe(true);
  });

  test("a step timeout schedules the next drain, unless the user stopped the queue (review 2026-12-10, N1)", () => {
    expect(has(pipeline, /if \(timedOut\) resumeInMs = resumeAfterTimeoutMs\(delayMs\)/)).toBe(true);
    expect(has(pipeline, /else if \(resumeInMs !== null && !cancelled\) \{[\s\S]*?resumeTimer = setTimeout\(\(\) => \{[\s\S]*?void runPipelineQueue\(\)/)).toBe(true);
    // A drain that starts for another reason covers the scheduled one.
    expect(has(pipeline, /cancelled = false\s+if \(resumeTimer !== null\) \{\s+clearTimeout\(resumeTimer\)/)).toBe(true);
  });

  test("the model is resolved inside the model gate, so a swap waits for the memo in progress", () => {
    expect(has(pipeline, /modelGate\.run\(\(\) =>\s*transcribeAudio\(/)).toBe(true);
    expect(has(transcription, /resolveSpeechModel\(/)).toBe(true);
  });
});
