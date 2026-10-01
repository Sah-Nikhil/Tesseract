// v0.31.15 (ADR-0051): pairing with a Vault the phone's notes did not come from. Pure, for
// jest; the pairing screen asks, `db/vault-switch.ts` does it.
//
// Before, nothing handled it: the phone kept the old Vault's notes next to the new one's,
// sent its unsent captures to the new Vault, and kept the old pull cursor, so most of the
// new Vault's history never arrived. The user chose (2026-10-01) to be asked every time.

export type VaultPairing =
  /** Nothing to decide: the same Vault, or nothing on the phone to lose. */
  | { kind: 'same' }
  /** Ask before claiming the code. `known` false: a phone that never recorded where its
   *  notes came from (paired before v0.31.15, not synced since). */
  | { kind: 'ask'; known: boolean };

export function vaultPairingFor(
  dataVaultId: string | null,
  scannedVaultId: string,
  localObjects: number,
): VaultPairing {
  if (dataVaultId === scannedVaultId) return { kind: 'same' };
  if (localObjects === 0) return { kind: 'same' };
  return { kind: 'ask', known: dataVaultId !== null };
}

export type VaultChoice = 'bring-unsent' | 'start-fresh';

/** The question, from the counts at the moment of the scan. */
export function vaultQuestion(known: boolean, objects: number, unsent: number): { title: string; body: string } {
  const notes = objects === 1 ? '1 item' : `${objects} items`;
  const opening = known
    ? `This desktop is a different Vault from the one the ${notes} on this phone came from.`
    : `This phone can’t tell whether the ${notes} on it came from this Vault.`;
  const unsentLine =
    unsent === 0
      ? 'All of them already reached their desktop.'
      : `${unsent === 1 ? '1 of them' : `${unsent} of them`} never reached a desktop.`;
  return {
    title: known ? 'A different Vault' : 'Which Vault is this?',
    body: `${opening} ${unsentLine} Pairing removes the rest from this phone and brings in this Vault instead.`,
  };
}

/** The buttons, in order. With nothing unsent the two choices are the same, so only one
 *  is offered. */
export function vaultChoices(unsent: number): { choice: VaultChoice; label: string }[] {
  if (unsent === 0) return [{ choice: 'start-fresh', label: 'Continue' }];
  return [
    { choice: 'bring-unsent', label: unsent === 1 ? 'Bring the unsent one' : `Bring the ${unsent} unsent` },
    { choice: 'start-fresh', label: 'Start fresh' },
  ];
}

/** `switchVault`'s argument for a choice. */
export function keepsUnsent(choice: VaultChoice): boolean {
  return choice === 'bring-unsent';
}
