# 0048 — A share is spooled natively and drained by the app

**Status:** accepted (2026-09-28). Built in v0.31 (2026-09-28); not yet run on a phone. Adds to
[ADR-0004](0004-fixed-object-type-enum.md) nothing: every share becomes an existing Object
Type.

## Context

v0.31 puts Tesseract in Android's share sheet. The obvious build registers `ACTION_SEND` on
`MainActivity` and hands the intent to JS. Every share then cold-boots the whole app (Hermes,
the bundle, op-sqlite, llama.rn and whisper.rn native init, expo-router): 1–3 s before
anything is drawn, and the user is pulled out of the app they were sharing from.

The work a share needs is small: read some text, or copy one file out of a `content://` URI.
There is no computation to speed up. The cost is the boot, and the only way to remove it is
for the share path not to start React Native.

Two constraints come from Android itself:

- A `content://` URI shared by another app is readable only while the receiving Activity
  holds the grant. Whatever receives the share has to copy the bytes before it finishes.
- A capture is more than a row: `createCapture` flattens content to `content_text`, sets
  `needs_push`, writes `object_ext_bookmark` for links, and attachments get their own rows.
  Those rules exist once, in TypeScript.

## Decision

**A native `ShareActivity` receives every share and writes it to a spool on disk. It never
starts React Native and never opens the database. The app turns spool entries into captures.**

- The spool is `<filesDir>/share-inbox/<id>/`, one folder per shared item: a versioned
  `entry.json` (written last, by rename) plus any copied file. The format is in
  `docs/plans/v0.31-share-to-tesseract.md`.
- `<id>` is a UUIDv7 minted by `ShareActivity` and becomes the capture's object id. The drain
  deletes an entry only after its insert commits and skips ids that already exist, so a drain
  can be killed at any point and re-run without losing or duplicating a capture.
- The drain is TypeScript and goes through `createCapture` / `createLocalAttachment`. It runs
  on app start and resume, from a headless JS task when the user's setting asks for immediate
  sending, and from the `tesseract://share/<id>` route.
- Anything slow (decoding shared audio) is a pipeline stage, not part of the drain, so the
  drain stays fast enough to finish inside a headless task.
- The same spool is the contract for iOS: a Share Extension cannot run React Native either
  (its memory cap is ~120 MB), and writing this format into an App Group folder lets the same
  drain serve both platforms.

## Rejected

- **`SEND` on `MainActivity`** (`expo-share-intent` and similar). Least code, and it makes
  every share a cold boot out of the source app. That boot is what this ADR exists to avoid.
- **Kotlin writing straight into SQLite.** It would be a second implementation of what a
  capture is, and a second writer on a file op-sqlite owns. Any change to `createCapture`
  would then have to be made twice, and forgetting would show up as captures that sync wrong.
- **Rust for the share handler.** Nothing in the share path is compute. The mobile app has no
  Rust toolchain; cargo-ndk, four ABIs and a JNI layer to copy a file would make the build
  heavier and the share no faster.

## Consequences

- With the "wait until I open Tesseract" setting, a shared item reaches the desktop only after
  the app next runs. That is the price of starting nothing on share, and it is why the default
  is the headless task.
- A headless task that Android kills mid-sync loses nothing. Drained items are in the database
  with `needs_push=1`, and the next sync pushes them.
- The spool is a third mobile-local store beside the database and `Paths.document`. It is
  never synced and never backed up. An entry that never drains (the app never opens, the
  headless task never runs) sits on the phone, not lost but not visible, until the app runs.
- Content types Tesseract has no Object Type for (`.docx`, `.zip`) are not registered at all.
  Supporting them needs a generic file type, which is a change to ADR-0004 and its own ADR.
