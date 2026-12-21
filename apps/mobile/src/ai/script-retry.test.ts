import { WrongScriptError } from '@tesseract/shared';

import { isTerminalStepError } from './speechErrors';
import { retryInMemoScript } from './script-retry';

// v0.37.1 (the user's decision of 2026-12-16): the phone's script rule, for any memo language.
const URDU = 'یہ اردو زبان ہے';
const first = { transcript: URDU, detectedLanguage: 'ur', loadMs: 3, computeMs: 7 };
const always = () => true;

describe('v0_37_1 the transcript is kept only in a script of the memo', () => {
  it('v0_37_1 an English memo is kept as it is, with one run', async () => {
    const run = jest.fn();
    const english = { transcript: 'Remember to buy oat milk.', detectedLanguage: 'en', loadMs: 1, computeMs: 2 };
    const out = await retryInMemoScript(['en', 'hi'], 'auto', english, always, run);
    expect(out).toMatchObject({ result: english, redecodedIn: null, loadMs: 1, computeMs: 2 });
    expect(run).not.toHaveBeenCalled();
  });
  it('v0_37_1 a Hindi memo in Arabic script is decoded again in Hindi, both passes counted', async () => {
    const result = await retryInMemoScript(['en', 'hi'], 'auto', first, always, () =>
      Promise.resolve({ ...first, transcript: 'यह हिंदी है', detectedLanguage: 'hi', loadMs: 5, computeMs: 11 }),
    );
    expect(result).toMatchObject({ redecodedIn: 'hi', loadMs: 8, computeMs: 18 });
    expect(result.result.transcript).toBe('यह हिंदी है');
  });
  it('v0_37_1 a native engine that ignored the hint fails only if the text is still wrong', async () => {
    await expect(retryInMemoScript(['en', 'hi'], 'auto', first, always, () => Promise.resolve({ ...first, languageIgnored: true }))).rejects.toThrow(
      "Couldn't transcribe this memo in Hindi.",
    );
    const ok = await retryInMemoScript(['en', 'hi'], 'auto', first, always, () =>
      Promise.resolve({ ...first, transcript: 'यह हिंदी है', languageIgnored: true }),
    );
    expect(ok).toMatchObject({ redecodedIn: 'hi', languageIgnored: true });
  });
  it('v0_37_1 rejects Arabic output even when the engine claims Hindi', async () => {
    await expect(retryInMemoScript(['en', 'hi'], 'auto', first, always, () => Promise.resolve({ ...first, detectedLanguage: 'hi' }))).rejects.toThrow(
      WrongScriptError,
    );
  });
  it('v0_37_1 rejects a model unable to take the language, without a second run', async () => {
    const run = jest.fn();
    await expect(retryInMemoScript(['en', 'hi'], 'auto', first, () => false, run)).rejects.toThrow('in Hindi');
    expect(run).not.toHaveBeenCalled();
  });
  it('v0_37_1 the failure ends the step at once: retrying the same audio gives the same text', () => {
    expect(isTerminalStepError(new WrongScriptError('hi'))).toBe(true);
  });
});
