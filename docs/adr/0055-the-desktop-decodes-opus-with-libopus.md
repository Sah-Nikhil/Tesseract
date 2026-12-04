# 0055 — The desktop decodes Opus with libopus, and the installer lists what it ships

**Status:** accepted (2026-12-05, the user's decisions on `docs/plans/v0.33.1-whatsapp-voice-notes.md`).
Builds on [ADR-0044](0044-the-desktop-gets-an-audio-slot.md) (the desktop's audio slot),
[ADR-0048](0048-a-share-is-spooled-natively-and-drained-by-the-app.md) (shared voice notes) and
[ADR-0050](0050-who-transcribes-a-phone-memo-is-a-setting.md).

## Context

Since v0.31 the phone accepts voice notes from Android's share sheet. WhatsApp's are Ogg Opus.
The phone decodes them with MediaCodec, but the desktop's decoder (`ai::audio`, symphonia 0.5
with `isomp4` + `aac`) cannot: symphonia 0.5 ships no Opus decoder. So a shared WhatsApp note
could never be transcribed by the desktop, and in `desktop` transcription mode (ADR-0050) it got
no transcript at all. Converting to m4a on the phone was considered and rejected: it doubles to
quadruples the file and re-encodes lossy audio.

## Decision

**The desktop decodes Ogg Opus with libopus, the reference decoder**, through
`symphonia-adapter-libopus` (pinned `=0.2.9`) with libopus built from bundled source, and
symphonia's `ogg` demuxer. The m4a/AAC path keeps symphonia's own decoders.

- **Build requirement:** building the desktop now needs CMake and a C compiler. GitHub's Windows
  and macOS runners have both. On a Windows dev machine, Visual Studio Build Tools' bundled CMake
  works when the `CMAKE` environment variable points at its `cmake.exe` (`docs/ops/` build guide).
- **Scope:** mono or stereo Opus (channel mapping family 0). Other layouts fail the job with a
  reason. The decode feeds Whisper only, so exact gapless trimming is not attempted; playback
  always uses the original file.
- **Pure Rust was rejected for now**, not forever: the candidate decoders were weeks to months
  old with self-reported conformance, and the most credible needs symphonia 0.6, which would
  rewrite the working AAC path. When symphonia ships its own Opus decoder, replacing the adapter
  removes the CMake requirement.

**The installer lists every third-party component it ships, with licence texts**, as Takyon
does: a generator over the shipped Rust crates, production JS packages, libraries linked in
from source or prebuilt (libopus, ONNX Runtime) and bundled fonts writes
`THIRD_PARTY_NOTICES.txt`/`.json`, the release bundle carries them, and Settings → About shows
them. libopus is BSD-3-Clause, whose notice must accompany binary distribution; Tesseract had
shipped no notices for its MIT and Apache dependencies either, and this fixes both.

## Consequences

- A clean desktop build compiles libopus first (a little slower) and the binary grows by the
  size of libopus.
- A machine without CMake fails the desktop build with a CMake error until `CMAKE` is set or
  CMake is on `PATH`.
- Every release must run the notices generator before `tauri build`; the base Tauri config never
  references the generated files, so cargo test and clippy don't depend on them.
