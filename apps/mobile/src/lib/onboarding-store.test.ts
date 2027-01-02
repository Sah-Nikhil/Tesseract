import { claimTalkSetup } from './onboarding-store';

describe('v0_46 the languages and AI level are set up once per choice', () => {
  it('v0_46 a choice that failed can be tried again, and one in progress is not doubled', () => {
    const first = claimTalkSetup('balanced', ['en']);
    expect(first).not.toBeNull();
    expect(claimTalkSetup('balanced', ['en'])).toBeNull();
    first!();
    expect(claimTalkSetup('balanced', ['en'])).not.toBeNull();
  });

  it('v0_46 when a changed choice fails, the one before it still counts', () => {
    const changed = claimTalkSetup('accurate', ['en', 'hi']);
    changed!();
    expect(claimTalkSetup('balanced', ['en'])).toBeNull();
    expect(claimTalkSetup('accurate', ['en', 'hi'])).not.toBeNull();
  });

  it('v0_46 an older failure does not take back a newer choice', () => {
    const older = claimTalkSetup('fast', ['en']);
    expect(claimTalkSetup('fast', ['hi'])).not.toBeNull();
    older!();
    expect(claimTalkSetup('fast', ['hi'])).toBeNull();
  });
});
