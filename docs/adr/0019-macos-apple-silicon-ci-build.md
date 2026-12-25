# 0019 — macOS (Apple Silicon) desktop build: CI-only, ad-hoc-signed, no notarization

**Status:** accepted (2026-07-23). Extends [ADR-0015](0015-release-and-distribution.md), which shaped the release pipeline around a Windows NSIS installer + Android APK; this adds a third desktop target (aarch64 macOS) without altering either of those paths or ADR-0018's updater design.

> **Note, 2026-12-25 (facts only, the decision stands).** A MacBook is available for development now, so
> a local build is possible; amend this ADR once one works. From macOS 15, right-click → Open no
> longer gets past Gatekeeper: open the app once, then System Settings → Privacy & Security → Open
> Anyway. The way forward is [macos-port.md](../plans/macos-port.md).
> A local build now works: see the amendment at the end.

## Context

The desktop app (Tauri) has only ever targeted Windows — one `bundle.targets: ["nsis"]` choice in `tauri.conf.json`, built on a `windows-latest` runner (ADR-0015). The user now also runs an Apple Silicon MacBook and wants the desktop app there too. Two hard constraints shape what's possible:

- **No Apple Developer Program membership** ($99/yr) — explicitly declined. That membership is the *only* way to obtain a Developer ID signing certificate and to notarize a build. Without it there is no notarization, and a free Apple ID "Personal Team" identity does **not** substitute: it signs apps for local Xcode development on your own devices, not apps distributed to others, and Gatekeeper does not accept it for a downloaded file.
- **Tauri cannot cross-compile from Windows to macOS.** A macOS bundle requires the macOS SDK and Apple's linker, which exist only on a Mac. The user's primary build host is Windows, and there is no Mac in the local toolchain — so this build can only ever happen on GitHub Actions' `macos-latest` runner (which is Apple Silicon).

The combination means the honest scope is: **an unnotarized, ad-hoc-signed, Apple-Silicon-only build produced exclusively in CI.** Ad-hoc signing (`codesign -s -`) is not a quality choice — it's the floor: unlike Intel Macs, Apple Silicon refuses to execute a completely unsigned binary at all, so *some* signature is mandatory just to make the app runnable. Ad-hoc satisfies that without any certificate.

## Decision

Add macOS as a best-effort third desktop target, produced only in CI, with the Gatekeeper limitation documented rather than engineered around.

### Build shape

- A new `build-desktop-mac` job in `release.yml`, on `macos-latest` (aarch64), **`continue-on-error: true`**. The failure of a Mac build must never block the Windows + Android release — that pair is the actually-relied-upon path for this single-user project, and macOS is additive. It reuses the *same* `TAURI_SIGNING_PRIVATE_KEY` / `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` secrets already set for the Windows updater (ADR-0018): the Tauri updater's minisign keypair is one keypair across all platforms, so no new GitHub secret is introduced.
- **Platform-specific config overrides** (Tauri v2's auto-merge): the shared `tauri.conf.json`'s `bundle.targets` becomes `"all"` (inert on its own — pinned per platform by the override files), a new `tauri.windows.conf.json` carries the existing `["nsis"]` choice unchanged (preserving ADR-0015's deliberate rejection of MSI/`"all"` to halve Windows bundle time), and a new `tauri.macos.conf.json` sets `["dmg"]`. The Tauri CLI merges the override for the host OS at build time, so each platform builds exactly its intended target.
- **Updater manifest** (`latest.json`, assembled by the `publish` job — ADR-0018) gains a third platform key, `darwin-aarch64`, alongside `windows-x86_64`, pointing at the Mac build's updater artifact (a `.app.tar.gz` + detached `.sig`, distinct from the `.dmg` used for first install). It is added **conditionally**, so the manifest still assembles correctly when the `continue-on-error` Mac job produced nothing.

### The Gatekeeper tradeoff (accepted, documented, not solved)

A downloaded, unnotarized `.dmg`/`.app` is blocked by macOS Gatekeeper with an "Apple could not verify this app is free of malware" message. There is no way around this without paying for notarization. The documented workaround, once per install/update, is **right-click the app → Open** (or strip the quarantine attribute, `xattr -dr com.apple.quarantine`). This is a real papercut and is stated plainly wherever a macOS user would look (`docs/records/KNOWN_ISSUES.md`, release docs), rather than pretending the build is turnkey.

## Considered Options

- **Join the Apple Developer Program, sign with Developer ID + notarize** — rejected by the user on cost. This is the only path that makes a downloaded build open without the right-click dance; if the friction proves intolerable in practice, this is the single lever that removes it. Nothing in this decision precludes adopting it later — it's an additive CI change (secrets + a notarize step), not a redesign.
- **Free Apple ID "Personal Team" signing** — rejected because it does not help: it's scoped to local development on your own registered devices, and Gatekeeper rejects it for distributed/downloaded files exactly as it rejects ad-hoc. It would add complexity (an Apple ID in CI) for zero improvement over ad-hoc, which is simpler and needs no account.
- **A local macOS build path** — impossible, not merely declined. Tauri can't cross-compile from the Windows host, and there is no Mac in the local toolchain. Unlike the Android story (where WSL2 turned out to be a working local alternative — see `docs/records/KNOWN_ISSUES.md`), macOS has no equivalent escape hatch: the build is CI-only, full stop.
- **Intel (x86_64) macOS as well** — not built. The user's Mac is Apple Silicon; a universal or x86_64 build doubles bundle time and the Rosetta/GPU matrix for a machine that doesn't exist here. aarch64-only matches the same "build only what's actually used" discipline as ADR-0015's arm64-v8a-only Android choice.
- **Blocking the release on the Mac build (no `continue-on-error`)** — rejected. It would let a macOS-specific build regression hold the Windows installer and Android APK hostage, inverting the priority: those two are the relied-upon artifacts, macOS is the bonus. Best-effort is the correct coupling.

## Consequences

- **The first tagged release is the actual proving ground.** With no Mac anywhere in the local or CI-local toolchain to dry-run against, nothing here — that the job produces a runnable `.app`, that ad-hoc signing lets it launch, that the `darwin-aarch64` updater artifact is well-formed, that `latest.json` assembles with the third key — is verified until a real `v*` tag runs the job on `macos-latest`. This is the same "first run on CI will tell us" posture ADR-0018 took for the mobile OTA binding. See `docs/records/KNOWN_ISSUES.md`.
- **macOS users carry a permanent, per-update papercut** (right-click → Open) for as long as there's no notarization. It is documented, not fixed. Auto-update on macOS inherits the same friction: the updater can download and stage a build, but Gatekeeper still gates its first launch the same way.
- **No new secret, no new keypair, no new distribution channel.** The Mac artifact rides the existing tag → CI → GitHub Release pipeline and the existing updater keypair. The blast radius of this change is confined to `release.yml` and three Tauri config files.
- **The local and WSL2 release flows are untouched.** `scripts/local-release.ps1`, `docs/ops/local_release.md`, and the WSL2 Android path (`docs/records/KNOWN_ISSUES.md`) neither gain nor lose anything — macOS exists only in the CI (git-tag) flow.

## Amendment (2026-12-25, the macOS port): a Mac builds it too, and the app carries its transcription engine

Everything above was written with no Mac in the project. There is one now, and the parts that
followed only from its absence change:

- **A local build exists: `bun run build:macos`.** It is the CI job's build (the `.app` and the
  `.dmg`), without the updater files, because those are signed with the release key. This replaces
  "a local macOS build path — impossible" under Considered Options, and "produced only in CI" in the
  Decision. Published Mac files still come from CI only.
- **`whisper-server` is compiled and carried inside the app**, not downloaded. whisper.cpp
  publishes no server for macOS, so `bun run whisper:macos` compiles it from the commit that is
  already pinned for Windows, and `tauri.bundle.macos.conf.json` puts it in the bundle. The plan
  ([macos-port.md](../plans/macos-port.md), D4) had recommended hosting it as a pinned download;
  that would need a published release only to hold one file. The cost is about 5 MB in the app,
  and a new engine means a new app. `llama-server` is still a pinned, hash-checked download.
- **The Mac's checks have their own workflow, `macos.yml`** (pull requests and by hand, never
  `main`). A job in `ci.yml` would make a Mac failure hold back a release.
- **The app declares macOS 13.3 as its minimum**, which both engines need.

Unchanged: Apple Silicon only, ad-hoc signed, not notarized, no paid Apple account, and a Mac failure
never blocks the Windows and Android release. A *downloaded* build still needs System Settings →
Privacy & Security → Open Anyway. An app built on the Mac itself is not marked as downloaded, so it
should open without that.
