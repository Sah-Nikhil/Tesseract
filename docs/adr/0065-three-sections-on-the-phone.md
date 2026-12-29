# 0065 — The phone has three sections: Vault, Home and Chat

**Status:** accepted (2026-12-28 and 2026-12-29, the user's decisions). **Amends**
[ADR-0036](0036-one-warm-light-the-mobile-surface-system.md) § 5 (the tab bar),
[ADR-0041](0041-the-phone-keeps-working-with-the-screen-off.md) (where the queue is reached from),
[ADR-0058](0058-the-phone-selects-its-transcription-model.md) (where a cut-off recording waits), and ends
[ADR-0027](0027-deletion-markers-in-the-capture-stream.md) (Deletion Markers). Built in v0.45.1; the plan is
[v0.45.1-the-new-layout.md](../plans/v0.45.1-the-new-layout.md).

## Context

The phone had five tabs in a bar at the bottom: the Stream, Notes, Browse, the Timeline and Search. It opened on
the Stream, a chat of everything captured, and capturing could only be done there. The user wants the phone to
open on the day, to capture from anywhere, and to have a place for the assistant to come.

## Decision

- **Three sections side by side: Vault, Home, Chat**, changed by a swipe or by the pill at the top. The app opens on
  Home. Home and Chat swapped with Vault for a day and were put back: the Vault is leftmost, so a swipe to the right
  is free there for deleting (ADR-0066).
- **Home** is one day: a row of days, a month under the date, and what was captured on that day. Below it, a dot for
  every day, stronger the more it holds, as in the desktop's Timeline.
- **The Vault** holds the lists: Folders, Notes, Tags and the Timeline, behind one Views button.
- **One + button captures**, on Home and in the Vault; holding it records. The recorder belongs to the app and not to
  a screen, so nothing that opens or closes can stop a recording. The app is dimmed and locked while it runs.
- **The profile circle is where the desktop is.** Its badge says how the sync stands, by shape and not only by colour,
  and it opens a menu with the desktop's name, what is waiting or wrong, Sync now, the voice memos, the profile and
  Settings. A desktop that is off is grey and not red: that is an ordinary evening, not an error.
- **The phone's syncing icon is its own**, not the desktop's Orbit. Orbit is **Sync**, which organises the Vault, and
  the two have nothing to do with each other.
- **The Stream is gone.** What only it could do is on the memo's own page: transcribe again, keep an incomplete text,
  set up a missing model.

## Consequences

- **No Deletion Markers any more.** A deleted capture is simply not listed, as everywhere else. `stream_tombstones`
  is still written: the clean-up of left-over audio reads it.
- ADR-0007 still holds without its screen: what a memo's page shows is the Object as it is now.
- A capture no longer shows by itself that it is waiting to be sent; the menu says how many are.
- The name and picture on the profile page are kept on the phone and go nowhere. Accounts will have their own ADR.
- Reminders on Home, Chat's answers and the assistant come later, each with its own plan.
