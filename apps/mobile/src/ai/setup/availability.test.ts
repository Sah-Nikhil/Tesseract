import {
  NEMOTRON_35_STREAMING_Q8_0_TC,
  PARAKEET_TDT_V3_Q8_0_WRN,
  rankSpeechModels,
  SRAVAANI_10_Q8_0_TC,
  TRANSCRIBE_CPP_WRAPPER_HASH,
  transcribeCppProductionBuild,
  WHISPER_RN_BUILD,
  WHISPER_TURBO,
  type SpeechDeviceProfile,
} from '@tesseract/shared';

import { memoBubbleView } from '../../lib/memo-bubble';
import { downloadFailureMessage } from '../downloadError';
import { availabilityAfterCheck, commitApply, recordRequest, type ApplyRequest } from './applyPlan';
import { capabilityNeeds, phoneSpeechRuntimes } from './artifacts';
import {
  INITIAL_SETUP_STATE,
  jobFailed,
  parseSetupState,
  resolveSpeech,
  RETRY_DELAYS_MS,
  retryJobs,
  serialiseSetupState,
  speechUnavailableNow,
  type SetupState,
} from './setupState';
import type { SetupRuntime } from './setupStore';
import { languageRuntimeNotes, setupStatusView, unavailableToast } from './statusView';

// Real catalog and real lab rows (SPEECH_MEASUREMENTS) on the measured phone. Since the lab-10
// rows (2026-12-09) the phone's own production build (dotprod) is measured, and Hindi gets
// Nemotron. A Hindi choice with no model must still be visible: here the phone runs a rebuilt
// module (another wrapper hash) that no row was recorded on.

const MEASURED_PHONE: SpeechDeviceProfile = {
  chip: 'qti:sm7635',
  totalRamBytes: 7_789_641_728,
  lowRamDevice: false,
  freeBytes: 50e9,
  runtimes: phoneSpeechRuntimes('dotprod'),
  installedIds: [],
};
const REBUILT_BUILD = transcribeCppProductionBuild('dotprod').replace(`+wrapper.${TRANSCRIBE_CPP_WRAPPER_HASH}`, '+wrapper.000000000000');
const PHONE: SpeechDeviceProfile = {
  ...MEASURED_PHONE,
  runtimes: [{ runtime: 'whisper.rn', build: WHISPER_RN_BUILD }, { runtime: 'transcribe.cpp', build: REBUILT_BUILD }],
};
const HINDI_NOTE = 'Hindi needs transcribe.cpp, whose build in this app has not been measured yet.';
const NO_MODULE_NOTE = 'Hindi needs the transcribe.cpp runtime, not in this build.';
const RUNTIME: SetupRuntime = {
  phase: 'idle',
  check: null,
  speechPick: null,
  titles: null,
  activeArtifactId: null,
  activity: null,
  staged: {},
  waiting: null,
  notice: null,
  speedOffer: null,
};

function onboard(languages: string[], state: SetupState = INITIAL_SETUP_STATE, profile: SpeechDeviceProfile = PHONE) {
  const req: ApplyRequest = { kind: 'setup', preference: 'balanced', languages };
  const r = commitApply(recordRequest(state, req), {
    req,
    profile,
    timings: [],
    mode: 'phone',
    needs: capabilityNeeds({ mode: 'phone', pendingSpeechRows: 0, pendingTitleRows: 0 }),
    installedIds: [],
    titlesFor: () => ({ include: false, reason: 'not-needed' }),
    now: 5000,
  });
  if (r.kind !== 'commit') throw new Error('expected a commit');
  return r;
}

const relaunch = (s: SetupState): SetupState => parseSetupState(serialiseSetupState(s));
const status = (s: SetupState, activeSpeechId: string | null = null) =>
  setupStatusView({ state: s, runtime: RUNTIME, activeSpeechId, titlesInstalled: false });

describe('v0_37 a Hindi setup with no model in this build says so, and keeps saying it', () => {
  it('fresh Hindi onboarding: nothing queued, the verdict stored, a toast to show', () => {
    const r = onboard(['hi']);
    expect(r.pick.kind).toBe('unavailable');
    expect(r.state.jobs).toEqual([]);
    expect(r.state.speechUnavailable?.reasons[0]).toBe(HINDI_NOTE);
    expect(unavailableToast(r.state)).toBe(`Offline transcription is not available on this phone: ${HINDI_NOTE}`);
  });

  it('the picker says it before Continue, with no device check', () => {
    expect(languageRuntimeNotes(['en', 'hi'], PHONE.runtimes)[0]).toBe(HINDI_NOTE);
    expect(languageRuntimeNotes(['en'], PHONE.runtimes)).toEqual([]);
    // An APK without the module (or a phone it can't load on) names the missing runtime.
    const whisperOnly = [{ runtime: 'whisper.rn' as const, build: WHISPER_RN_BUILD }];
    expect(languageRuntimeNotes(['hi'], whisperOnly)[0]).toBe(NO_MODULE_NOTE);
  });

  it('the reasons lead with the unmeasured build and name Nemotron, not turbo’s silence', () => {
    const p = rankSpeechModels({ preference: 'balanced', profile: PHONE, languages: ['hi'] });
    expect(p.kind).toBe('unavailable');
    const reasons = p.kind === 'unavailable' ? p.reasons : [];
    expect(reasons[0]).toBe(HINDI_NOTE);
    expect(reasons).toContain(`${NEMOTRON_35_STREAMING_Q8_0_TC.label} has not been measured on this build of transcribe.cpp yet.`);
  });

  it('Settings after a relaunch: headline and reason from the stored record', () => {
    const after = relaunch(onboard(['en', 'hi']).state);
    const v = status(after);
    expect(v.headline).toBe('No model for your languages');
    expect(v.lines).toContain(HINDI_NOTE);
  });

  it('with a model already active, status says it keeps transcribing what it can', () => {
    const v = status(relaunch(onboard(['hi']).state), WHISPER_TURBO.id);
    expect(v.headline).toBe('No model for your languages');
    expect(v.lines).toContain('Whisper large-v3-turbo keeps transcribing the memos it can.');
  });

  it('switching back to English clears it', () => {
    const hindi = onboard(['hi']).state;
    const english = onboard(['en'], hindi);
    expect(english.pick.kind).toBe('selected');
    expect(english.state.speechUnavailable).toBeNull();
    expect(unavailableToast(english.state)).toBeNull();
  });

  it('an existing setup from before the verdict existed gets it at the launch check', () => {
    const old = { ...onboard(['hi']).state, speechUnavailable: null };
    const checked = availabilityAfterCheck(relaunch(old), { profile: PHONE, now: 9000 });
    expect(speechUnavailableNow(checked)?.reasons[0]).toBe(HINDI_NOTE);
    // Only the verdict: selection and queue are untouched, and a second check changes nothing.
    expect(checked.selection).toEqual(old.selection);
    expect(availabilityAfterCheck(checked, { profile: PHONE, now: 9001 })).toBe(checked);
  });

  it('a stored verdict for other languages or another slider is not shown', () => {
    const s = onboard(['hi']).state;
    expect(speechUnavailableNow({ ...s, languages: ['en'] })).toBeNull();
    expect(speechUnavailableNow({ ...s, preference: 'fast' })).toBeNull();
  });
});

describe('v0_37 lab-10: on the measured production build a Hindi setup gets a transcribe.cpp model', () => {
  it('fresh onboarding on dotprod: Hindi queues SraVaani, English+Hindi queues Nemotron, no verdict, no note', () => {
    for (const [languages, model] of [
      [['hi'], SRAVAANI_10_Q8_0_TC],
      [['en', 'hi'], NEMOTRON_35_STREAMING_Q8_0_TC],
    ] as const) {
      const r = onboard([...languages], INITIAL_SETUP_STATE, MEASURED_PHONE);
      expect(r.pick.kind === 'selected' && r.pick.candidateId).toBe(model.id);
      expect(r.state.jobs.map((j) => j.artifactId)).toEqual([model.artifact.id]);
      expect(r.state.speechUnavailable).toBeNull();
      expect(unavailableToast(r.state)).toBeNull();
      expect(languageRuntimeNotes([...languages], MEASURED_PHONE.runtimes)).toEqual([]);
    }
  });

  it('a stored Hindi verdict from before the rows is cleared by the launch check on the measured build', () => {
    const old = relaunch(onboard(['hi']).state);
    expect(speechUnavailableNow(old)?.reasons[0]).toBe(HINDI_NOTE);
    const checked = availabilityAfterCheck(old, { profile: MEASURED_PHONE, now: 9000 });
    expect(speechUnavailableNow(checked)).toBeNull();
  });
});

describe('v0_37 SraVaani while its Hugging Face repo is private: the anonymous download gets 401', () => {
  // What expo-file-system 56 rejects with for a 401 (`processDownloadResponse`, wrapped twice).
  const RAW_401 =
    "Call to function 'FileSystemDownloadTask.downloadAsync' has been rejected.\n→ Caused by: Unable to download a file: Unable to download a file: HTTP 401";
  const SRAVAANI = SRAVAANI_10_Q8_0_TC.id;

  it('the job takes the normal failure path: three timed retries, then stopped with the HTTP reason and Retry', () => {
    const message = downloadFailureMessage(RAW_401);
    expect(message).toBe('The download server refused the file (HTTP 401). Try again later.');
    let s = onboard(['hi'], INITIAL_SETUP_STATE, MEASURED_PHONE).state;
    for (const [i, delay] of RETRY_DELAYS_MS.entries()) {
      s = jobFailed(s, SRAVAANI, message, 1000 * i);
      expect(s.jobs[0]).toMatchObject({ artifactId: SRAVAANI, status: 'queued', retryAt: 1000 * i + delay, error: message });
    }
    s = jobFailed(s, SRAVAANI, message, 9000);
    expect(s.jobs[0]).toMatchObject({ status: 'failed', retryAt: null });
    const v = status(relaunch(s));
    expect(v.headline).toBe('A download stopped.');
    expect(v.canRetry).toBe(true);
    expect(v.lines).toContain(`sravaani-1.0-Q8_0.gguf: ${message}`);
    // Retry puts it back in the queue; nothing else about the setup changed.
    expect(retryJobs(s).jobs[0]).toMatchObject({ status: 'queued', attempts: 0 });
    expect(s.selection?.speechId).toBe(SRAVAANI);
    expect(s.speechUnavailable).toBeNull();
  });

  it('a model already on the phone keeps transcribing: the failed download never touches the slots', () => {
    const before: SetupState = {
      ...INITIAL_SETUP_STATE,
      speech: { ...INITIAL_SETUP_STATE.speech, activeId: WHISPER_TURBO.id },
    };
    let s = onboard(['hi'], before, MEASURED_PHONE).state;
    for (let i = 0; i <= RETRY_DELAYS_MS.length; i++) s = jobFailed(s, SRAVAANI, downloadFailureMessage(RAW_401), i);
    expect(s.speech.activeId).toBe(WHISPER_TURBO.id);
    expect(resolveSpeech(s, [WHISPER_TURBO.id])).toEqual({ id: WHISPER_TURBO.id, trial: false });
    expect(status(s, WHISPER_TURBO.id).lines).toContain(
      `sravaani-1.0-Q8_0.gguf: The download server refused the file (HTTP 401). Try again later.`,
    );
  });
});

describe('v0_37 a Phone-mode memo waiting on an uncovered language shows why', () => {
  it('the bubble’s waiting line carries the reason', () => {
    const v = memoBubbleView({
      stage: 'transcribe',
      aiEnrichedBy: null,
      whisperReady: false,
      qwenReady: true,
      hasTranscript: false,
      draftTags: null,
      syncedTags: [],
      transcriptBy: null,
      speechWaitReason: 'No model for Hindi on this phone.',
    });
    expect(v.status).toEqual({ kind: 'needsModel', step: 'transcribe', reason: 'No model for Hindi on this phone.' });
  });

  it('v0_37_2 the waiting line carries the one-tap action with its reason, never without one', () => {
    const base: Parameters<typeof memoBubbleView>[0] = {
      stage: 'transcribe',
      aiEnrichedBy: null,
      whisperReady: false,
      qwenReady: true,
      hasTranscript: false,
      draftTags: null,
      syncedTags: [],
      transcriptBy: null,
    };
    expect(
      memoBubbleView({ ...base, speechWaitReason: 'No model for Hindi on this phone.', speechWaitAction: 'Add Hindi in AI setup' }).status,
    ).toEqual({ kind: 'needsModel', step: 'transcribe', reason: 'No model for Hindi on this phone.', action: 'Add Hindi in AI setup' });
    // No reason (nothing installed at all): the old setup offer, with no action.
    expect(memoBubbleView({ ...base, speechWaitAction: 'Add Hindi in AI setup' }).status).toEqual({ kind: 'needsModel', step: 'transcribe' });
    // A covered memo runs: no prompt at all.
    expect(
      memoBubbleView({ ...base, whisperReady: true, speechWaitReason: 'x', speechWaitAction: 'Add Hindi in AI setup' }).status,
    ).toEqual({ kind: 'working', step: 'transcribe' });
  });

  it('no reason when nothing is installed at all (the old setup offer)', () => {
    const v = memoBubbleView({
      stage: 'transcribe',
      aiEnrichedBy: null,
      whisperReady: false,
      qwenReady: true,
      hasTranscript: false,
      draftTags: null,
      syncedTags: [],
      transcriptBy: null,
      speechWaitReason: null,
    });
    expect(v.status).toEqual({ kind: 'needsModel', step: 'transcribe' });
    // Parakeet is still offered for English on this phone.
    expect(onboard(['en']).pick.kind === 'selected' && onboard(['en']).pick).toBeTruthy();
    expect(PARAKEET_TDT_V3_Q8_0_WRN.languages).not.toContain('hi');
  });
});
