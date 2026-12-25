import { describe, expect, test } from "bun:test";

import type { LanguageModelInfo } from "./api";
import { aiLevelHint, showsLanguageModel, speechModelsLine, toggleLanguage } from "./speechModels";

const hindi = (needed: boolean, installed: boolean): LanguageModelInfo => ({
  language: "hi",
  name: "SraVaani 1.5",
  needed,
  slot: "hindi-speech",
  model: { id: "sravaani-1.5-q8_0", label: "SraVaani 1.5 (Hindi transcription)", sizeMb: 540, installed },
});

describe("v0_40 languages you speak", () => {
  test("v0_40 languages toggle in display order and the last one stays", () => {
    expect(toggleLanguage(["en", "ja"], "hi")).toEqual(["en", "hi", "ja"]);
    expect(toggleLanguage(["en", "hi"], "en")).toEqual(["hi"]);
    expect(toggleLanguage(["hi"], "hi")).toEqual(["hi"]);
  });

  test("v0_40 the line names the model that really writes each language", () => {
    expect(speechModelsLine([])).toBe("Every language: Whisper.");
    expect(speechModelsLine([hindi(false, false)])).toBe("Every language: Whisper.");
    expect(speechModelsLine([hindi(true, false)])).toBe("Hindi: SraVaani 1.5, once downloaded. Other languages: Whisper.");
    expect(speechModelsLine([hindi(true, true)])).toBe("Hindi: SraVaani 1.5. Other languages: Whisper.");
    // Hindi not chosen, but the model is there: Hindi memos still go to it.
    expect(speechModelsLine([hindi(false, true)])).toBe("Hindi: SraVaani 1.5. Other languages: Whisper.");
  });

  test("v0_40 the model's row shows while its language is chosen, or its file is there or arriving", () => {
    expect(showsLanguageModel(hindi(false, false), false)).toBe(false);
    expect(showsLanguageModel(hindi(true, false), false)).toBe(true);
    expect(showsLanguageModel(hindi(false, true), false)).toBe(true);
    expect(showsLanguageModel(hindi(false, false), true)).toBe(true);
  });

  test("v0_40 the level's hint says it is about Hindi memos", () => {
    expect(aiLevelHint("fast")).toBe("No clean-up: every word as you said it. Hindi memos only.");
  });
});
