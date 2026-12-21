import { describe, expect, it } from 'bun:test';

import cases from '../speech/script-cases.json';
import {
  allowedOrStandIn,
  convertScript,
  dominantScript,
  failureLanguage,
  isWrongScriptMessage,
  LANGUAGE_SCRIPT_CODES,
  languageScripts,
  redecodeLanguage,
  scriptFits,
  scriptTableName,
  settleScript,
  type ScriptCheck,
  WrongScriptError,
  wrongScriptJobMessage,
  wrongScriptMessage,
} from './language-scripts';
import { SPEECH_LANGUAGES } from './speech-setup';

// v0.37.1 (the user's decision of 2026-12-16): a memo's transcript is written in the script of one
// of the languages it was captured in, or it is not stored. The cases are shared with the desktop
// (`ai::scripts`), so both devices decide alike.

const URDU = 'میں آج بہت تھگیا ہوں کل بات کرتے ہیں بس اتنا ہی';
const DEVANAGARI = 'मैं आज बहुत थक गया हूँ';

interface Run {
  transcript: string;
  detectedLanguage?: string;
  languageIgnored?: boolean;
}

describe('v0_37_1 the script table', () => {
  it('v0_37_1 knows every language setup offers, by the same name', () => {
    expect(LANGUAGE_SCRIPT_CODES).toEqual(SPEECH_LANGUAGES.map((l) => l.code));
    for (const l of SPEECH_LANGUAGES) {
      expect(scriptTableName(l.code)).toBe(l.name);
      expect(languageScripts(l.code).length).toBeGreaterThan(0);
    }
    expect(languageScripts('hi')).toEqual(['Deva']);
    for (const c of ['en', 'es', 'fr', 'de', 'pt', 'it']) expect(languageScripts(c)).toEqual(['Latn']);
  });

  it('v0_37_1 finds the dominant script (shared cases)', () => {
    for (const c of cases.dominant) expect([c.text, dominantScript(c.text)]).toEqual([c.text, c.script]);
  });

  it('v0_37_1 maps a detected language to the memo\'s own (shared cases)', () => {
    for (const c of cases.standIns) expect([c.detected, c.languages, allowedOrStandIn(c.detected, c.languages)]).toEqual([c.detected, c.languages, c.chosen]);
  });

  it('v0_37_1 decides fit, re-decode and the failure language (shared cases)', () => {
    for (const c of cases.check) {
      const redecode = redecodeLanguage(c.languages, c.used, c.detected, c.transcript);
      expect([c.name, scriptFits(c.transcript, c.languages), redecode]).toEqual([c.name, c.fits, c.redecode]);
      expect([c.name, failureLanguage(c.languages, c.used, redecode)]).toEqual([c.name, c.failure]);
    }
  });

  it('v0_37_1 the failure message names the language and is recognised', () => {
    expect(wrongScriptMessage('hi')).toBe("Couldn't transcribe this memo in Hindi.");
    expect(isWrongScriptMessage(wrongScriptMessage('ja'))).toBe(true);
    expect(isWrongScriptMessage('The transcription stopped early.')).toBe(false);
    expect(isWrongScriptMessage(null)).toBe(false);
  });

  it('v0_37_1 the desktop finds the message among the memo\'s failed jobs', () => {
    const msg = wrongScriptMessage('hi');
    expect(wrongScriptJobMessage([{ jobType: 'embed_text', lastError: 'x' }, { jobType: 'transcribe', lastError: msg }])).toBe(msg);
    expect(wrongScriptJobMessage([{ jobType: 'transcribe', lastError: 'no speech found in the recording' }])).toBeNull();
    expect(wrongScriptJobMessage([{ jobType: 'title_summary', lastError: msg }])).toBeNull();
    expect(wrongScriptJobMessage(undefined)).toBeNull();
  });

  it('v0_37_1 no converter exists yet', () => {
    expect(convertScript(URDU, 'Arab', 'hi')).toBeNull();
  });
});

describe('v0_37_1 settleScript runs the rule end to end', () => {
  const runner = (out: Run) => {
    const asked: string[] = [];
    return { asked, run: (language: string) => (asked.push(language), Promise.resolve(out)) };
  };
  const yes = () => true;
  /** The error a settle ends with (bun's `rejects` is not typed as a promise). */
  const failure = (p: Promise<unknown>): Promise<unknown> => p.then(() => null, (e: unknown) => e);
  const message = async (p: Promise<unknown>): Promise<string> => {
    const e = await failure(p);
    expect(e).toBeInstanceOf(WrongScriptError);
    return (e as Error).message;
  };

  it('v0_37_1 an English memo is kept and nothing runs again', async () => {
    const r = runner({ transcript: 'x' });
    const out = await settleScript(['en', 'hi'], 'auto', { transcript: 'Remember to buy oat milk.' }, yes, r.run);
    expect(out.transcript).toBe('Remember to buy oat milk.');
    expect(r.asked).toEqual([]);
  });

  it('v0_37_1 a Spanish memo heard as Portuguese is the same script: kept', async () => {
    const r = runner({ transcript: 'x' });
    const out = await settleScript(['en', 'es'], 'auto', { transcript: 'Olá, como você está?', detectedLanguage: 'pt' }, yes, r.run);
    expect(out.redecodedIn).toBeNull();
    expect(r.asked).toEqual([]);
  });

  it('v0_37_1 a Hindi memo in Arabic script is decoded again in Hindi', async () => {
    const r = runner({ transcript: DEVANAGARI, detectedLanguage: 'hi' });
    const out = await settleScript(['en', 'hi'], 'auto', { transcript: URDU, detectedLanguage: 'ur' }, yes, r.run);
    expect(r.asked).toEqual(['hi']);
    expect(out).toMatchObject({ transcript: DEVANAGARI, redecodedIn: 'hi' });
    expect(out.runs).toHaveLength(2);
  });

  it('v0_37_1 still Arabic after the re-decode: the failure, nothing kept', async () => {
    const r = runner({ transcript: URDU, detectedLanguage: 'hi' });
    expect(await message(settleScript(['en', 'hi'], 'auto', { transcript: URDU }, yes, r.run))).toBe(
      "Couldn't transcribe this memo in Hindi.",
    );
  });

  it('v0_37_1 an engine that ignored the language is judged by its script alone', async () => {
    const good = runner({ transcript: DEVANAGARI, languageIgnored: true });
    expect((await settleScript(['en', 'hi'], 'auto', { transcript: URDU }, yes, good.run)).transcript).toBe(DEVANAGARI);
    const bad = runner({ transcript: URDU, languageIgnored: true });
    expect(await message(settleScript(['en', 'hi'], 'auto', { transcript: URDU }, yes, bad.run))).toContain('in Hindi');
  });

  it('v0_37_1 an engine that takes no language fails without a pointless second run', async () => {
    const r = runner({ transcript: DEVANAGARI });
    expect(await message(settleScript(['en', 'hi'], 'auto', { transcript: URDU }, () => false, r.run))).toContain('in Hindi');
    expect(r.asked).toEqual([]);
  });

  it('v0_37_1 Hindi already forced and still Arabic: no second run', async () => {
    const r = runner({ transcript: DEVANAGARI });
    expect(await message(settleScript(['hi'], 'hi', { transcript: URDU }, yes, r.run))).toContain('in Hindi');
    expect(r.asked).toEqual([]);
  });
});

describe('v0_37_2 settleScript reports how each wrong-script memo ended', () => {
  const run = (out: Run) => () => Promise.resolve(out);
  const yes = () => true;
  const heard = () => {
    const checks: ScriptCheck[] = [];
    return { checks, onCheck: (c: ScriptCheck) => checks.push(c) };
  };

  it('v0_37_2 a first decode that fits reports nothing', async () => {
    const h = heard();
    await settleScript(['en', 'hi'], 'auto', { transcript: 'Remember to buy oat milk.' }, yes, run({ transcript: 'x' }), h.onCheck);
    expect(h.checks).toEqual([]);
  });

  it('v0_37_2 rescued by the second decode: redecoded, from Arabic script, in Hindi', async () => {
    const h = heard();
    await settleScript(['en', 'hi'], 'auto', { transcript: URDU }, yes, run({ transcript: DEVANAGARI }), h.onCheck);
    expect(h.checks).toEqual([{ outcome: 'redecoded', firstScript: 'Arab', language: 'hi' }]);
  });

  it('v0_37_2 still wrong: failed is reported before the error', async () => {
    const h = heard();
    const settled = settleScript(['en', 'hi'], 'auto', { transcript: URDU }, yes, run({ transcript: URDU }), h.onCheck);
    expect(await settled.then(() => null, (e: unknown) => e)).toBeInstanceOf(WrongScriptError);
    expect(h.checks).toEqual([{ outcome: 'failed', firstScript: 'Arab', language: 'hi' }]);
  });

  it('v0_37_2 no second decode possible: one failed report', async () => {
    const h = heard();
    const settled = settleScript(['en', 'hi'], 'auto', { transcript: URDU }, () => false, run({ transcript: DEVANAGARI }), h.onCheck);
    expect(await settled.then(() => null, (e: unknown) => e)).toBeInstanceOf(WrongScriptError);
    expect(h.checks).toEqual([{ outcome: 'failed', firstScript: 'Arab', language: 'hi' }]);
  });

  it('v0_37_2 a second decode that errors: its error, and no report (no script was judged)', async () => {
    const h = heard();
    const boom = new Error('engine crashed');
    const settled = settleScript(['en', 'hi'], 'auto', { transcript: URDU }, yes, () => Promise.reject(boom), h.onCheck);
    expect(await settled.then(() => null, (e: unknown) => e)).toBe(boom);
    expect(h.checks).toEqual([]);
  });

  it('v0_37_2 a listener that throws changes nothing', async () => {
    const out = await settleScript(['en', 'hi'], 'auto', { transcript: URDU }, yes, run({ transcript: DEVANAGARI }), () => {
      throw new Error('storage full');
    });
    expect(out.transcript).toBe(DEVANAGARI);
  });
});
