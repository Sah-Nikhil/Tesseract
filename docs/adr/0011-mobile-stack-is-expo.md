# 0011 — Mobile app is Expo/React Native, reusing proven on-device model bindings from Diktafone

**Status:** accepted (2026-07-13). Status line added 2026-09-15 by the plan/ADR audit; the date is this file's first commit. ADRs 0001–0017 predate the `Status` / `## Context` / `## Decision` / `## Consequences` shape the numbered ADRs from 0018 on all follow — their bodies are left as written.

The Android app (iOS deferred, far-future) is built with Expo, using a custom dev client/prebuild (not the managed Expo Go sandbox), reusing `llama.rn` and `whisper.rn` for on-device Qwen3 and Whisper inference, and `@siteed/audio-studio` for recording — all already proven working on the author's own device in the Diktafone project. This reverses an earlier lean toward native Kotlin/Jetpack Compose: the original reasoning was that iOS being far-future weakens the cross-platform argument, but that reasoning assumed cross-platform cost something on Android in exchange. Diktafone proves it doesn't — the hardest mobile problem (on-device GGUF model inference) is already solved in Expo, so there is no real tradeoff left, only upside (free iOS-readiness later, one codebase now, reuse of already-working code).

Diktafone's backend architecture (Convex, a hosted reactive database, plus Clerk for auth) is explicitly **not** carried over — that is a cloud-first architecture, the opposite of this project's local-first, laptop-only backend (ADR-0009). Only the on-device model-integration libraries are reused; storage is a local SQLite database (ADR-0012), synced to the laptop over the local API, not a cloud service.

## Considered Options

- Native Android (Kotlin + Jetpack Compose) — rejected: no longer offers a real advantage once on-device model inference is already proven in Expo; would forfeit iOS-readiness and duplicate already-working code.

## Consequences

Mobile app development can start from Diktafone's proven model-integration patterns rather than re-solving on-device inference from scratch.
