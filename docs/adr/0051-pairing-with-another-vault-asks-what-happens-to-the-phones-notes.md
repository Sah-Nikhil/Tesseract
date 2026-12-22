# 0051 — Pairing with another Vault asks what happens to the phone's notes

**Status:** accepted (2026-10-01). Fills a gap in [ADR-0032](0032-the-pairing-code-is-not-the-token.md) (pairing)
and [ADR-0046](0046-the-vault-remembers-itself.md) (a Vault keeps its id): neither said what the
phone does with its notes when the desktop it pairs with is a different Vault.

## Context

The phone keeps everything it pulled, everything it captured and its pull cursor in its own
database, and none of it is tied to a Vault. Disconnecting (v0.30.3) or being revoked forgets
only the pairing. So a phone that pairs with a different Vault today:

- keeps the old Vault's notes next to the new one's, in one Stream and one Browse;
- sends its unsent captures to the new Vault, which is right, but also re-sends any unsent edit
  to an old-Vault note as a new note there;
- keeps the old Vault's pull cursor, so the new Vault's history before that moment never comes.

The user raised it on 2026-10-01 while asking for Disconnect to warn about work in progress:
"what if the user then connects to a different tesseract account/instance?" Offered "bring the
unsent captures, drop the rest", "always start fresh" and "ask each time", they chose **ask each
time**.

## Decision

1. **The phone records which Vault its notes belong to**: `sync_meta` key
   `tesseract.dataVaultId`, in the database rather than with the pairing, so it survives a
   Disconnect or a revoke. Written at every pairing; a phone paired before v0.31.15 adopts its
   current pairing's Vault on its next sync. A Vault id re-minted under the same token (v0.30.2)
   moves the record with it.
2. **The QR names its Vault**, so the question comes after the scan and before the code is
   claimed: Cancel costs nothing and the code is still good.
3. **Same Vault, or nothing on the phone: no question.** Otherwise the pairing screen asks, every
   time, naming how many items are on the phone and how many never reached a desktop:
   - **Bring the unsent** (offered only when something is unsent): the Objects whose row or file is
     still waiting stay, lose what only meant something in the old Vault (Collection, Canvas
     place, pins, tags) and are sent to the new Vault as new, file and all; a file the phone
     never had goes. Everything else is removed.
   - **Start fresh** (red when something is unsent): everything is removed.
   - Either way the old Vault's tags, Collections, relationships, Deletion Markers and sync state
     go, and the new Vault is pulled from the start.
   - A phone that never recorded its Vault asks the same question, worded as "can't tell".
4. **Only after the desktop approved.** After a successful `POST /pair`, the phone suspends sync
   and stages the new credential alongside the previous one in SecureStore. One SQLite transaction
   commits the Vault change and the new device ID in `sync_meta` as a pairing receipt. The phone
   removes dropped files on a best-effort basis after commit, then publishes the pairing. After an
   interruption, the receipt picks the credential that belongs to the surviving Vault state. A refusal or local
   failure before the commit keeps the previous notes and credential. When the scan needed no
   choice because the phone was empty, the transaction checks again before switching. If a capture
   appeared while the desktop was deciding, a new scan gives the user the choice.

## Consequences

- The Stream and Browse only ever show one Vault.
- Re-pairing the same Vault (a revoke, a Disconnect, a reinstalled desktop that kept its Vault)
  keeps everything, as before.
- A user who pairs with another Vault by mistake and chooses either option loses the old Vault's
  copy on the phone; the old desktop still has everything it ever received, so only unsent
  captures are at risk, and the question counts them.
- Not done: keeping several Vaults on one phone, or moving notes between Vaults. Neither was
  asked for; one user per Vault (CONTEXT.md) still holds.
