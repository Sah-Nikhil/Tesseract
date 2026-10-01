import { disconnectWarning, workInProgress } from './disconnect-guard';

const idle = { syncing: false, transcribing: false, downloading: 0 };

describe('v0_31_15 Disconnect warns while the phone is working', () => {
  it('v0_31_15 nothing running, no warning', () => {
    expect(workInProgress(idle)).toEqual([]);
    expect(disconnectWarning(idle)).toBeNull();
  });

  it('v0_31_15 each kind of work is named', () => {
    expect(workInProgress({ ...idle, syncing: true })).toEqual(['Syncing with your desktop']);
    expect(workInProgress({ ...idle, downloading: 1 })).toEqual(['Fetching a file from your desktop']);
    expect(workInProgress({ ...idle, downloading: 3 })).toEqual(['Fetching 3 files from your desktop']);
    expect(workInProgress({ ...idle, transcribing: true })).toEqual(['Transcribing a voice memo']);
    expect(workInProgress({ syncing: true, transcribing: true, downloading: 2 })).toHaveLength(3);
  });

  it('v0_31_15 the warning says what disconnecting does to it', () => {
    // The user's choice: stop at once, keep everything unsent on the phone.
    const sync = disconnectWarning({ ...idle, syncing: true });
    expect(sync).toContain('stops what is being sent or fetched');
    expect(sync).toContain('stays here');
    expect(sync).not.toContain('transcribed');
    expect(disconnectWarning({ ...idle, transcribing: true })).toContain('finishes on this phone');
  });
});
