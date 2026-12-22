import { WHISPER_BASE_Q5_1, WHISPER_SMALL_Q5_1, WHISPER_TURBO } from '@tesseract/shared';

import { capabilityNeeds, QWEN3_TITLES, selectionArtifacts, titlesDecision } from './artifacts';
import {
  adoptLegacySpeech,
  applySelection,
  artifactInstalled,
  cancelJob,
  declineSpeedOffer,
  followMode,
  speedCalibrated,
  INITIAL_SETUP_STATE,
  isTrusted,
  jobCorrupt,
  jobFailed,
  MEMORY_RECHECK_MS,
  nextJob,
  nextRetryAt,
  parseSetupState,
  queueArtifact,
  recoverInterruptedTrial,
  remainingQueueBytes,
  resolveSpeech,
  retryJobs,
  serialiseSetupState,
  speechLoadFailed,
  speechLoadSucceeded,
  speechTrialSettled,
  speechTrialStarted,
  transferAfterChange,
  verifyRecheckDelayMs,
  type SetupState,
} from './setupState';

const TURBO = WHISPER_TURBO.id;
const SMALL = WHISPER_SMALL_Q5_1.id;
const BASE = WHISPER_BASE_Q5_1.id;
const QWEN = QWEN3_TITLES.id;

function apply(state: SetupState, speechId: string | null, artifactIds: string[], installedIds: string[] = [], titles = false) {
  return applySelection(state, { preference: 'balanced', speechId, titles, artifactIds, installedIds, now: 1000 });
}

describe('v0_37 setup state parsing', () => {
  it('round-trips', () => {
    const s = apply(INITIAL_SETUP_STATE, SMALL, [SMALL, QWEN]);
    expect(parseSetupState(serialiseSetupState(s))).toEqual(s);
  });

  it('a corrupt, empty or other-version blob is the initial state', () => {
    expect(parseSetupState(null)).toEqual(INITIAL_SETUP_STATE);
    expect(parseSetupState('{not json')).toEqual(INITIAL_SETUP_STATE);
    expect(parseSetupState('[]')).toEqual(INITIAL_SETUP_STATE);
    expect(parseSetupState(JSON.stringify({ version: 99, onboarding: 'done' }))).toEqual(INITIAL_SETUP_STATE);
  });

  it('drops unknown models, duplicate jobs and malformed hash records field by field', () => {
    const raw = JSON.stringify({
      version: 1,
      preference: 'warp',
      onboarding: 'done',
      speech: { activeId: 'whisper-gigantic', candidateId: SMALL, previousId: 7, failedIds: [BASE, 'nope'] },
      verified: { [TURBO]: { size: 'big' }, [SMALL]: { size: WHISPER_SMALL_Q5_1.artifact.bytes, mtime: 5 }, other: { size: 1 } },
      jobs: [{ artifactId: SMALL }, { artifactId: SMALL }, { artifactId: 'nope' }, { artifactId: QWEN, status: 'failed', attempts: 4 }],
    });
    const s = parseSetupState(raw);
    expect(s.preference).toBe('balanced');
    expect(s.onboarding).toBe('done');
    expect(s.speech).toEqual({ activeId: null, candidateId: SMALL, previousId: null, failedIds: [BASE], trialSession: null, activeProven: false, retiring: null });
    expect(Object.keys(s.verified)).toEqual([SMALL]);
    expect(s.jobs.map((j) => [j.artifactId, j.role, j.status])).toEqual([
      [SMALL, 'speech', 'queued'],
      [QWEN, 'titles', 'failed'],
    ]);
  });
});

describe('v0_37 speech languages in the setup record', () => {
  it('a record from before languages existed reads as English, today’s behaviour', () => {
    const old = JSON.stringify({ version: 1, preference: 'fast', onboarding: 'done' });
    expect(parseSetupState(old).languages).toEqual(['en']);
    expect(INITIAL_SETUP_STATE.languages).toEqual(['en']);
  });

  it('stored languages round-trip and are cleaned on read', () => {
    const s = applySelection(INITIAL_SETUP_STATE, {
      preference: 'balanced',
      languages: ['hi', 'en'],
      speechId: SMALL,
      titles: false,
      artifactIds: [SMALL],
      installedIds: [],
      now: 1,
    });
    expect(s.languages).toEqual(['en', 'hi']);
    expect(parseSetupState(serialiseSetupState(s)).languages).toEqual(['en', 'hi']);
    const junk = JSON.stringify({ ...JSON.parse(serialiseSetupState(s)), languages: ['xx', 'hi', 'hi', 4] });
    expect(parseSetupState(junk).languages).toEqual(['hi']);
  });

  it('a selection without languages keeps the stored ones', () => {
    const hi = { ...INITIAL_SETUP_STATE, languages: ['hi'] };
    expect(apply(hi, SMALL, [SMALL]).languages).toEqual(['hi']);
  });
});

describe('v0_37 legacy install', () => {
  it('a complete pre-setup Whisper download becomes the active model', () => {
    const s = adoptLegacySpeech(INITIAL_SETUP_STATE, true);
    expect(s.speech.activeId).toBe(TURBO);
    expect(resolveSpeech(s, [TURBO])).toEqual({ id: TURBO, trial: false });
  });

  it('an incomplete legacy file is not adopted, and nothing resolves', () => {
    const s = adoptLegacySpeech(INITIAL_SETUP_STATE, false);
    expect(s).toBe(INITIAL_SETUP_STATE);
    expect(resolveSpeech(s, [])).toBeNull();
  });

  it('does not override a selection already recorded', () => {
    const s: SetupState = { ...INITIAL_SETUP_STATE, speech: { ...INITIAL_SETUP_STATE.speech, activeId: SMALL } };
    expect(adoptLegacySpeech(s, true)).toBe(s);
  });

  it('a hash record only trusts a file of the exact size and modification time', () => {
    const bytes = WHISPER_TURBO.artifact.bytes;
    const s: SetupState = { ...INITIAL_SETUP_STATE, verified: { [TURBO]: { size: bytes, mtime: 10, verifiedAt: 1 } } };
    expect(isTrusted(s, TURBO, { size: bytes, mtime: 10 })).toBe(true);
    expect(isTrusted(s, TURBO, { size: bytes, mtime: 11 })).toBe(false);
    expect(isTrusted(s, TURBO, { size: bytes - 1, mtime: 10 })).toBe(false);
    expect(isTrusted(INITIAL_SETUP_STATE, TURBO, { size: bytes, mtime: 10 })).toBe(false);
  });
});

describe('v0_37 install queue', () => {
  it('queues speech before titles and skips installed files', () => {
    const s = apply(INITIAL_SETUP_STATE, SMALL, [QWEN, SMALL, TURBO], [TURBO], true);
    expect(s.jobs.map((j) => j.artifactId)).toEqual([SMALL, QWEN]);
    expect(s.selection).toEqual({ speechId: SMALL, titles: true, appliedAt: 1000, mode: null });
  });

  it('deduplicates by artifact: a re-applied setup keeps a queued job and its attempts', () => {
    let s = apply(INITIAL_SETUP_STATE, SMALL, [SMALL]);
    s = jobFailed(s, SMALL, 'connection dropped', 2000);
    const again = apply(s, SMALL, [SMALL, SMALL]);
    expect(again.jobs).toHaveLength(1);
    expect(again.jobs[0]).toBe(s.jobs[0]);
  });

  it('a new setup drops jobs it no longer wants and re-queues a failed one cleanly', () => {
    let s = apply(INITIAL_SETUP_STATE, SMALL, [SMALL, QWEN], [], true);
    s = { ...s, jobs: s.jobs.map((j) => (j.artifactId === QWEN ? { ...j, status: 'failed', attempts: 4, error: 'x' } : j)) };
    const next = apply(s, BASE, [BASE, QWEN], [], true);
    expect(next.jobs.map((j) => [j.artifactId, j.status, j.attempts])).toEqual([
      [BASE, 'queued', 0],
      [QWEN, 'queued', 0],
    ]);
  });

  it('backs off 30 s, 2 min, 10 min, then waits for the user', () => {
    let s = apply(INITIAL_SETUP_STATE, SMALL, [SMALL]);
    s = jobFailed(s, SMALL, 'e1', 0);
    expect(s.jobs[0]).toMatchObject({ status: 'queued', retryAt: 30_000, attempts: 1 });
    expect(nextJob(s, 29_999)).toBeNull();
    expect(nextJob(s, 30_000)?.artifactId).toBe(SMALL);
    expect(nextRetryAt(s)).toBe(30_000);
    s = jobFailed(s, SMALL, 'e2', 0);
    s = jobFailed(s, SMALL, 'e3', 0);
    expect(s.jobs[0]).toMatchObject({ retryAt: 600_000, attempts: 3 });
    s = jobFailed(s, SMALL, 'e4', 0);
    expect(s.jobs[0]).toMatchObject({ status: 'failed', error: 'e4', retryAt: null });
    expect(nextJob(s, Infinity)).toBeNull();
    expect(nextJob(retryJobs(s), 0)?.artifactId).toBe(SMALL);
  });

  it('a hash mismatch retries from scratch once, then waits for the user', () => {
    let s = apply(INITIAL_SETUP_STATE, SMALL, [SMALL]);
    s = jobCorrupt(s, SMALL, 'checksum', 0);
    expect(s.jobs[0]?.status).toBe('queued');
    s = jobCorrupt(s, SMALL, 'checksum', 0);
    expect(s.jobs[0]?.status).toBe('failed');
  });

  it('cancel removes only that job and leaves the active model alone', () => {
    let s = adoptLegacySpeech(INITIAL_SETUP_STATE, true);
    s = apply(s, SMALL, [SMALL, QWEN], [TURBO], true);
    s = cancelJob(s, SMALL);
    expect(s.jobs.map((j) => j.artifactId)).toEqual([QWEN]);
    expect(resolveSpeech(s, [TURBO])).toEqual({ id: TURBO, trial: false });
  });

  it('counts remaining bytes net of staged partials', () => {
    const s = apply(INITIAL_SETUP_STATE, BASE, [BASE, QWEN], [], true);
    expect(remainingQueueBytes(s, { [BASE]: 9_707_625 })).toBe(50_000_000 + QWEN3_TITLES.bytes);
    expect(remainingQueueBytes(s, { [BASE]: 10 ** 12 })).toBe(QWEN3_TITLES.bytes);
  });
});

describe('v0_37 safe promotion and fallback', () => {
  const file = { size: 1, mtime: 1 };

  it('a verified replacement goes on trial; the previous model serves until it loads', () => {
    let s = adoptLegacySpeech(INITIAL_SETUP_STATE, true);
    s = apply(s, SMALL, [SMALL], [TURBO]);
    // Not yet downloaded: inference keeps using the active model.
    expect(resolveSpeech(s, [TURBO])).toEqual({ id: TURBO, trial: false });
    s = artifactInstalled(s, SMALL, file, 5);
    expect(s.jobs).toHaveLength(0);
    expect(s.verified[SMALL]).toEqual({ size: 1, mtime: 1, verifiedAt: 5 });
    expect(resolveSpeech(s, [TURBO, SMALL])).toEqual({ id: SMALL, trial: true });
    s = speechLoadSucceeded(s, SMALL);
    expect(s.speech).toMatchObject({ activeId: SMALL, previousId: TURBO, candidateId: null });
    expect(resolveSpeech(s, [TURBO, SMALL])).toEqual({ id: SMALL, trial: false });
  });

  it('a replacement that fails to load falls back to the previous model and is not retried', () => {
    let s = adoptLegacySpeech(INITIAL_SETUP_STATE, true);
    s = apply(s, SMALL, [SMALL], [TURBO]);
    s = artifactInstalled(s, SMALL, file, 5);
    s = speechLoadFailed(s, SMALL);
    expect(resolveSpeech(s, [TURBO, SMALL])).toEqual({ id: TURBO, trial: false });
    expect(s.speech.failedIds).toEqual([SMALL]);
    // Choosing it again explicitly gives it another trial.
    s = apply(s, SMALL, [SMALL], [TURBO, SMALL]);
    expect(resolveSpeech(s, [TURBO, SMALL])).toEqual({ id: SMALL, trial: true });
  });

  it('a failed load of the proven active model changes nothing (the queue retries as before)', () => {
    const s = adoptLegacySpeech(INITIAL_SETUP_STATE, true);
    expect(speechLoadFailed(s, TURBO)).toBe(s);
  });

  it('the first model on a phone with none goes straight to active', () => {
    let s = apply(INITIAL_SETUP_STATE, BASE, [BASE]);
    s = artifactInstalled(s, BASE, file, 5);
    expect(s.speech).toMatchObject({ activeId: BASE, candidateId: null });
  });

  it('a file the current setup did not select does not change the selection', () => {
    let s = adoptLegacySpeech(INITIAL_SETUP_STATE, true);
    s = apply(s, SMALL, [SMALL], [TURBO]);
    s = artifactInstalled(s, BASE, file, 5);
    expect(s.speech.candidateId).toBeNull();
  });

  it('choosing an installed model puts it on trial; choosing the active one withdraws a trial', () => {
    let s = adoptLegacySpeech(INITIAL_SETUP_STATE, true);
    s = apply(s, BASE, [BASE], [TURBO, BASE]);
    expect(s.jobs).toHaveLength(0);
    expect(resolveSpeech(s, [TURBO, BASE])).toEqual({ id: BASE, trial: true });
    s = apply(s, TURBO, [TURBO], [TURBO, BASE]);
    expect(resolveSpeech(s, [TURBO, BASE])).toEqual({ id: TURBO, trial: false });
  });

  it('a missing file never resolves, whatever the slots say', () => {
    let s = adoptLegacySpeech(INITIAL_SETUP_STATE, true);
    s = apply(s, SMALL, [SMALL], [TURBO]);
    s = artifactInstalled(s, SMALL, file, 5);
    expect(resolveSpeech(s, [SMALL])).toEqual({ id: SMALL, trial: true });
    expect(resolveSpeech(s, [])).toBeNull();
  });
});

describe('v0_37 capability needs and ownership', () => {
  it('Phone mode needs speech first, and wants titles', () => {
    expect(capabilityNeeds({ mode: 'phone', pendingSpeechRows: 0, pendingTitleRows: 0 })).toEqual({
      speech: true,
      speechFirst: true,
      titles: true,
    });
  });

  it('Desktop mode needs no phone model for new captures', () => {
    expect(capabilityNeeds({ mode: 'desktop', pendingSpeechRows: 0, pendingTitleRows: 0 })).toEqual({
      speech: false,
      speechFirst: false,
      titles: false,
    });
  });

  it('Desktop mode keeps the models older queued phone-owned memos still need', () => {
    expect(capabilityNeeds({ mode: 'desktop', pendingSpeechRows: 2, pendingTitleRows: 0 })).toMatchObject({
      speech: true,
      speechFirst: false,
      titles: true,
    });
    expect(capabilityNeeds({ mode: 'desktop', pendingSpeechRows: 0, pendingTitleRows: 1 })).toMatchObject({
      speech: false,
      titles: true,
    });
  });
});

describe('v0_37 titles decision', () => {
  const base = {
    wanted: true,
    installed: false,
    chip: 'qti:sm7635',
    ramGb: 8,
    totalRamBytes: 7.25 * 2 ** 30,
    freeBytesAfterSpeech: 20e9,
    headroomBytes: 1.5 * 2 ** 30,
    reserveBytes: 500 * 2 ** 20,
  };
  const run = { artifactId: QWEN, chip: 'qti:sm7635', ramGb: 8, peakRssBytes: 2.5 * 2 ** 30, record: 'fixture' };

  it('never queues the title model without a recorded run, unless it is installed', () => {
    expect(titlesDecision(base)).toEqual({ include: false, reason: 'unmeasured' });
    expect(titlesDecision({ ...base, installed: true })).toEqual({ include: true, reason: 'installed' });
    expect(titlesDecision({ ...base, wanted: false, installed: true })).toEqual({ include: false, reason: 'not-needed' });
  });

  it('queues it with a fitting run, and refuses on memory or space', () => {
    expect(titlesDecision({ ...base, measurements: [run] })).toEqual({ include: true, reason: 'measured' });
    expect(titlesDecision({ ...base, measurements: [{ ...run, peakRssBytes: 7 * 2 ** 30 }] }).include).toBe(false);
    expect(titlesDecision({ ...base, measurements: [run], freeBytesAfterSpeech: 1e9 })).toEqual({
      include: false,
      reason: 'no-space',
    });
  });
});

describe('v0_37 selection artifacts follow the mode', () => {
  const sel = { speechId: SMALL, titles: true };
  it('queues speech then titles while the phone transcribes', () => {
    expect(selectionArtifacts(sel, capabilityNeeds({ mode: 'phone', pendingSpeechRows: 0, pendingTitleRows: 0 }))).toEqual([SMALL, QWEN]);
  });
  it('queues nothing for a Desktop-mode phone with no older phone-owned work', () => {
    expect(selectionArtifacts(sel, capabilityNeeds({ mode: 'desktop', pendingSpeechRows: 0, pendingTitleRows: 0 }))).toEqual([]);
  });
  it('keeps speech for older queued memos after a switch to Desktop', () => {
    expect(selectionArtifacts(sel, capabilityNeeds({ mode: 'desktop', pendingSpeechRows: 1, pendingTitleRows: 0 }))).toEqual([SMALL, QWEN]);
  });
  it('no selection, nothing queued; titles never added when setup left them out', () => {
    expect(selectionArtifacts(null, capabilityNeeds({ mode: 'phone', pendingSpeechRows: 0, pendingTitleRows: 0 }))).toEqual([]);
    expect(selectionArtifacts({ speechId: SMALL, titles: false }, capabilityNeeds({ mode: 'phone', pendingSpeechRows: 0, pendingTitleRows: 0 }))).toEqual([SMALL]);
  });
});

describe('v0_37 manual download from Settings', () => {
  it('appends once, re-queues a failed job, ignores unknown ids', () => {
    let s = queueArtifact(INITIAL_SETUP_STATE, QWEN);
    expect(s.jobs.map((j) => [j.artifactId, j.role])).toEqual([[QWEN, 'titles']]);
    expect(queueArtifact(s, QWEN)).toBe(s);
    s = jobFailed(jobFailed(jobFailed(jobFailed(s, QWEN, 'x', 0), QWEN, 'x', 0), QWEN, 'x', 0), QWEN, 'x', 0);
    expect(s.jobs[0]?.status).toBe('failed');
    expect(queueArtifact(s, QWEN).jobs[0]).toMatchObject({ status: 'queued', attempts: 0 });
    expect(queueArtifact(s, 'nope')).toBe(s);
  });
});

describe('v0_37 a cancel survives relaunch and mode reconciliation', () => {
  const phoneNeeds = capabilityNeeds({ mode: 'phone', pendingSpeechRows: 0, pendingTitleRows: 0 });
  const desktop = capabilityNeeds({ mode: 'desktop', pendingSpeechRows: 0, pendingTitleRows: 0 });
  function applied(): SetupState {
    return applySelection(INITIAL_SETUP_STATE, {
      preference: 'balanced',
      speechId: SMALL,
      titles: true,
      artifactIds: [SMALL, QWEN],
      installedIds: [],
      now: 1,
      mode: 'phone',
    });
  }

  it('a cancelled download is remembered across a save and reload', () => {
    const s = cancelJob(applied(), SMALL);
    expect(s.optOut).toEqual([SMALL]);
    const reloaded = parseSetupState(serialiseSetupState(s));
    expect(reloaded.optOut).toEqual([SMALL]);
    expect(reloaded.jobs.map((j) => j.artifactId)).toEqual([QWEN]);
    expect(reloaded.selection?.mode).toBe('phone');
  });

  it('the same mode confirmed again (first /health of a session) changes nothing', () => {
    const s = cancelJob(applied(), SMALL);
    expect(followMode(s, { mode: 'phone', needs: phoneNeeds, installedIds: [] })).toBe(s);
  });

  it('a real mode change follows the selection but never re-queues a cancel', () => {
    let s = cancelJob(applied(), SMALL);
    s = followMode(s, { mode: 'desktop', needs: desktop, installedIds: [] });
    expect(s.jobs).toEqual([]);
    expect(s.selection?.mode).toBe('desktop');
    s = followMode(s, { mode: 'phone', needs: phoneNeeds, installedIds: [] });
    expect(s.jobs.map((j) => j.artifactId)).toEqual([QWEN]);
    expect(s.optOut).toEqual([SMALL]);
  });

  it('a mode change keeps a queued job and its progress, and skips installed files', () => {
    const s = applied();
    // A mode change with the same needs (Desktop with older queued phone work).
    const next = followMode(s, { mode: 'desktop', needs: phoneNeeds, installedIds: [QWEN] });
    expect(next.jobs).toEqual([s.jobs[0]]);
  });

  it('applying setup again clears the opt-out', () => {
    const s = cancelJob(applied(), SMALL);
    const again = applySelection(s, {
      preference: 'balanced',
      speechId: SMALL,
      titles: false,
      artifactIds: [SMALL],
      installedIds: [],
      now: 2,
      mode: 'phone',
    });
    expect(again.optOut).toEqual([]);
    expect(again.jobs.map((j) => j.artifactId)).toEqual([SMALL]);
  });

  it('drops unknown or duplicate opt-outs and an invalid mode when reading', () => {
    const raw = serialiseSetupState({ ...applied(), optOut: [SMALL, SMALL, 'nope'] }).replace('"mode":"phone"', '"mode":"cloud"');
    const s = parseSetupState(raw);
    expect(s.optOut).toEqual([SMALL]);
    expect(s.selection?.mode).toBeNull();
  });

  it('v0_37_2 a setup applied under the retired Both mode reads as Phone, so it is not re-planned', () => {
    const s = applied();
    const raw = serialiseSetupState(s).replace('"mode":"phone"', '"mode":"both"');
    expect(raw).toContain('"mode":"both"');
    const read = parseSetupState(raw);
    expect(read.selection?.mode).toBe('phone');
    const needs = capabilityNeeds({ mode: 'phone', pendingSpeechRows: 0, pendingTitleRows: 0 });
    expect(followMode(read, { mode: 'phone', needs, installedIds: [] })).toBe(read);
  });
});

describe('v0_37 a dropped download stops, and only a cancel deletes its partial', () => {
  const phoneNeeds = capabilityNeeds({ mode: 'phone', pendingSpeechRows: 0, pendingTitleRows: 0 });
  const desktop = capabilityNeeds({ mode: 'desktop', pendingSpeechRows: 0, pendingTitleRows: 0 });
  const queued = (): SetupState =>
    applySelection(INITIAL_SETUP_STATE, {
      preference: 'balanced',
      speechId: SMALL,
      titles: false,
      artifactIds: [SMALL],
      installedIds: [],
      now: 1,
      mode: 'phone',
    });

  it('v0_37 a job still queued keeps downloading', () => {
    expect(transferAfterChange(queued(), SMALL, false)).toBe('continue');
  });

  it('v0_37 a switch to Desktop mode stops the transfer and keeps the partial for a switch back', () => {
    const s = followMode(queued(), { mode: 'desktop', needs: desktop, installedIds: [] });
    expect(transferAfterChange(s, SMALL, false)).toBe('stop-keep-partial');
    // Back to Phone: the same job returns, so the kept partial resumes.
    const back = followMode(s, { mode: 'phone', needs: phoneNeeds, installedIds: [] });
    expect(transferAfterChange(back, SMALL, false)).toBe('continue');
  });

  it('v0_37 a new setup that picks another model stops the transfer and keeps the partial', () => {
    const s = apply(queued(), BASE, [BASE]);
    expect(transferAfterChange(s, SMALL, false)).toBe('stop-keep-partial');
    expect(transferAfterChange(s, BASE, false)).toBe('continue');
  });

  it('v0_37 the user cancelling deletes the partial', () => {
    expect(transferAfterChange(cancelJob(queued(), SMALL), SMALL, true)).toBe('stop-delete-partial');
  });
});

describe('v0_37 a deferred check of pre-setup files is retried without a queued job', () => {
  it('v0_37 low memory re-checks every minute, for as long as it lasts', () => {
    expect(verifyRecheckDelayMs('low-memory', 0)).toBe(MEMORY_RECHECK_MS);
    expect(verifyRecheckDelayMs('low-memory', 7)).toBe(MEMORY_RECHECK_MS);
  });

  it('v0_37 a hash that threw backs off 30 s, 2 min, 10 min, then stops', () => {
    expect([1, 2, 3, 4].map((n) => verifyRecheckDelayMs('hash-error', n))).toEqual([30_000, 120_000, 600_000, null]);
  });

  it('v0_37 a finished pass arms nothing', () => {
    expect(verifyRecheckDelayMs('done', 2)).toBeNull();
  });
});

describe('v0_37 a trial that killed the app is not loaded again', () => {
  const file = { size: 1, mtime: 1 };
  const onTrial = (): SetupState => {
    let s = adoptLegacySpeech(INITIAL_SETUP_STATE, true);
    s = apply(s, SMALL, [SMALL], [TURBO]);
    return artifactInstalled(s, SMALL, file, 5);
  };

  it('v0_37 the marker is stored before the load and survives a relaunch', () => {
    const s = speechTrialStarted(onTrial(), SMALL, 'run-a');
    expect(s.speech.trialSession).toBe('run-a');
    expect(parseSetupState(serialiseSetupState(s)).speech.trialSession).toBe('run-a');
  });

  it('v0_37 a marker from an earlier run counts as a failed load; the previous model stays', () => {
    const s = speechTrialStarted(onTrial(), SMALL, 'run-a');
    // Even before the failure is recorded, the next run does not resolve the candidate.
    expect(resolveSpeech(s, [TURBO, SMALL], 'run-b')).toEqual({ id: TURBO, trial: false });
    const recovered = recoverInterruptedTrial(s, 'run-b');
    expect(recovered.speech).toMatchObject({ activeId: TURBO, candidateId: null, failedIds: [SMALL], trialSession: null });
    expect(resolveSpeech(recovered, [TURBO, SMALL], 'run-b')).toEqual({ id: TURBO, trial: false });
  });

  it('v0_37 the run that started the trial still sees it on trial (a load in flight is not a crash)', () => {
    const s = speechTrialStarted(onTrial(), SMALL, 'run-a');
    expect(recoverInterruptedTrial(s, 'run-a')).toBe(s);
    expect(resolveSpeech(s, [TURBO, SMALL], 'run-a')).toEqual({ id: SMALL, trial: true });
  });

  it('v0_37 a successful load or a settled run clears the marker', () => {
    const started = speechTrialStarted(onTrial(), SMALL, 'run-a');
    expect(speechLoadSucceeded(started, SMALL).speech).toMatchObject({ activeId: SMALL, trialSession: null });
    const settled = speechTrialSettled(started, SMALL);
    expect(settled.speech).toMatchObject({ candidateId: SMALL, trialSession: null });
    expect(recoverInterruptedTrial(settled, 'run-b')).toBe(settled);
  });

  it('v0_37 a new candidate starts without the old one\'s marker', () => {
    const started = speechTrialStarted(onTrial(), SMALL, 'run-a');
    const next = apply(started, BASE, [BASE], [TURBO, SMALL, BASE]);
    expect(next.speech).toMatchObject({ candidateId: BASE, trialSession: null });
  });
});

describe('v0_37 a new selection withdraws a stale trial', () => {
  it('v0_37 picking a model still to download clears a different model on trial', () => {
    let s = adoptLegacySpeech(INITIAL_SETUP_STATE, true);
    s = apply(s, BASE, [BASE], [TURBO, BASE]);
    expect(s.speech.candidateId).toBe(BASE);
    s = apply(s, SMALL, [SMALL], [TURBO, BASE]);
    expect(s.speech.candidateId).toBeNull();
    expect(resolveSpeech(s, [TURBO, BASE])).toEqual({ id: TURBO, trial: false });
  });

  it('v0_37 re-applying the same pick keeps its trial', () => {
    let s = adoptLegacySpeech(INITIAL_SETUP_STATE, true);
    s = apply(s, BASE, [BASE], [TURBO, BASE]);
    s = apply(s, BASE, [BASE], [TURBO, BASE]);
    expect(s.speech.candidateId).toBe(BASE);
  });
});

describe('v0_37 declined speed suggestion in the setup record', () => {
  const decline = { candidateId: SMALL, factor: 2, newestMemoAt: 50, appliedAt: 1000, declinedAt: 60 };

  it('an older record without the field reads as nothing declined, and keeps everything else', () => {
    const old = JSON.stringify({ ...apply(INITIAL_SETUP_STATE, SMALL, [SMALL]), speedOfferDeclined: undefined });
    const parsed = parseSetupState(old);
    expect(parsed.speedOfferDeclined).toBeNull();
    expect(parsed.selection?.speechId).toBe(SMALL);
    expect(parsed.jobs.map((j) => j.artifactId)).toEqual([SMALL]);
  });

  it('round-trips a decline and drops a malformed one', () => {
    const state = declineSpeedOffer(INITIAL_SETUP_STATE, decline);
    expect(parseSetupState(serialiseSetupState(state)).speedOfferDeclined).toEqual(decline);
    const bad = (d: unknown) =>
      parseSetupState(JSON.stringify({ ...INITIAL_SETUP_STATE, speedOfferDeclined: d })).speedOfferDeclined;
    expect(bad({ ...decline, candidateId: 'not-a-model' })).toBeNull();
    expect(bad({ ...decline, factor: 0 })).toBeNull();
    expect(bad({ ...decline, newestMemoAt: 'x' })).toBeNull();
    expect(bad('yes')).toBeNull();
    expect(bad({ ...decline, appliedAt: null })).toEqual({ ...decline, appliedAt: null });
  });
});

describe('v0_37 stored memo speeds in the setup record', () => {
  const calibration = {
    observations: [{ candidateId: SMALL, coldLoadMs: 2000, computeRtfFull: 1.8, memos: 3 }],
    speechId: BASE,
    appliedAt: 1000,
    languages: ['en'],
  };

  it('an older record reads as none; a stored one round-trips', () => {
    expect(parseSetupState(JSON.stringify({ ...INITIAL_SETUP_STATE, speedCalibration: undefined })).speedCalibration).toBeNull();
    expect(parseSetupState(serialiseSetupState(speedCalibrated(INITIAL_SETUP_STATE, calibration))).speedCalibration).toEqual(calibration);
  });

  it('drops malformed entries, and the whole record when nothing usable is left', () => {
    const read = (c: unknown) => parseSetupState(JSON.stringify({ ...INITIAL_SETUP_STATE, speedCalibration: c })).speedCalibration;
    const bad = { candidateId: 'nope', coldLoadMs: 1, computeRtfFull: 1, memos: 3 };
    const zero = { candidateId: TURBO, coldLoadMs: 1, computeRtfFull: 0, memos: 3 };
    expect(read({ ...calibration, observations: [...calibration.observations, bad, zero] })).toEqual(calibration);
    expect(read({ ...calibration, observations: [bad] })).toBeNull();
    expect(read({ ...calibration, speechId: 'nope' })).toBeNull();
  });
});
