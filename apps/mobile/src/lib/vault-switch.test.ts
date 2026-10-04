import { keepsUnsent, vaultChoices, vaultPairingFor, vaultQuestion } from './vault-switch';

describe('v0_31_15 pairing with another Vault asks first', () => {
  it('v0_31_15 the same Vault, or an empty phone, pairs without a question', () => {
    expect(vaultPairingFor('v1', 'v1', 40)).toEqual({ kind: 'same' });
    expect(vaultPairingFor('v1', 'v2', 0)).toEqual({ kind: 'same' });
    expect(vaultPairingFor(null, 'v2', 0)).toEqual({ kind: 'same' });
  });

  it('v0_31_15 another Vault with notes on the phone asks, every time', () => {
    // The user's choice (2026-10-01): ask each time, not a fixed rule.
    expect(vaultPairingFor('v1', 'v2', 40)).toEqual({ kind: 'ask', known: true });
    // A phone that never recorded its Vault can't tell, so it asks too.
    expect(vaultPairingFor(null, 'v2', 40)).toEqual({ kind: 'ask', known: false });
  });

  it('v0_31_15 the question names what is on the phone and what never left it', () => {
    const q = vaultQuestion(true, 40, 3);
    expect(q.title).toBe('A different Vault');
    expect(q.body).toContain('40 items');
    expect(q.body).toContain('3 of them never reached a desktop');
    expect(vaultQuestion(true, 1, 1).body).toContain('1 item on this phone');
    expect(vaultQuestion(false, 5, 0).title).toBe('Which Vault is this?');
    expect(vaultQuestion(false, 5, 0).body).toContain('All of them already reached');
  });

  it('v0_31_15 two choices only when something is unsent', () => {
    expect(vaultChoices(0)).toEqual([{ choice: 'start-fresh', label: 'Continue' }]);
    expect(vaultChoices(1).map((c) => c.label)).toEqual(['Bring the unsent one', 'Start fresh']);
    expect(vaultChoices(4)[0]?.label).toBe('Bring the 4 unsent');
    expect(keepsUnsent('bring-unsent')).toBe(true);
    expect(keepsUnsent('start-fresh')).toBe(false);
  });
});
