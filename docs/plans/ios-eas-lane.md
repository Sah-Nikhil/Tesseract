# iOS via EAS (parked)

> **Deferred by decision 2026-07-20 — revisit after Android soak + v1.0. See ADR-0011.**
> Not part of the numbered `docs/plans/vX.Y-*.md` series — this is unscheduled. Nothing
> here has been built. Written so a future session (or a future me) doesn't have to
> re-derive the shape of an iOS lane from scratch — read it, sanity-check the version
> numbers/library states against reality at that time, then promote the relevant parts
> into a real numbered plan when the decision to proceed is made.

## Why deferred, not rejected

ADR-0011 already called iOS "far-future" when the mobile stack was chosen (Expo,
specifically *because* it keeps iOS free-later without costing anything on Android
now — see that ADR). The 2026-07-20 re-check reconfirmed deferral, for reasons that
are about readiness, not feasibility:

- **Android itself isn't soak-tested yet.** v0.11/v0.12 shipped code-complete but
  hardware-unverified in the environment they were built in (`docs/records/KNOWN_ISSUES.md`
  §v0.11/§v0.12); shipping a second platform before the first one has seen real daily
  use multiplies the surface being debugged blind.
- **No Mac for on-device iOS debugging.** EAS can build an `.ipa` from Windows (see
  below), but a crash/hang that only reproduces on-device still needs a Mac (or a
  borrowed one) to attach a debugger — Windows has no iOS Simulator, no Xcode, no
  Instruments.
- **Audience is one friend-tester.** The entire iOS ask right now is "let one other
  person try this on their iPhone." That's TestFlight-internal distribution, not a
  Play Store-equivalent audience — weigh the $99/year Apple Developer Program fee +
  the ongoing attention cost (cert/profile renewal, a second CI lane, a second class of
  bug reports) against that audience size before starting.
- **v1.0 isn't done.** Desktop UI overhaul, auto-update, and the v1.0 polish pass are
  all either recent or still open; a second platform is more surface to keep green
  through the same churn.

None of this is a technical blocker — the plan below is believed workable start-to-
finish from Windows + EAS, no Mac required for the build/submit pipeline itself (only
for on-device debugging, per above). Revisit when Android has had a real soak period
and v1.0 has landed.

## 1. Scope, if/when this is picked up

**In (proposed):**
- `app.json`/`app.config.ts` iOS block: bundle identifier, permission usage strings,
  Bonjour service declaration, ATS local-networking exception (§2 below).
- `eas.json` `production` profile gains an `ios` build config alongside the existing
  `android` one.
- EAS Build (cloud, from a Windows checkout — no local Xcode needed) produces a
  TestFlight-installable `.ipa`.
- TestFlight **internal** distribution (not App Store review, not even TestFlight
  external/public review) for the one friend-tester.
- `release.yml`'s `publish-ota` job widened to publish OTA updates to iOS too (§4 —
  this is the one trap most likely to bite silently).
- A near-zero-minutes CI **submit** job (EAS handles the actual build remotely; CI just
  triggers it and waits, unlike `build-mobile`'s ~39min local-runner Android build).
- `ios_test.md` — the manual verification checklist for the one thing Android's
  `docs/records/mobile_test.md` can't cover: on-device iOS-specific behavior (§6).

**Out (unless the calculus above changes):**
- Public App Store listing / App Store review — internal TestFlight only, one tester.
- Any Mac-dependent local build step — if a step needs Xcode, it needs to run on EAS's
  macOS build workers, not locally.
- Any native-code fork between platforms beyond what Expo's config plugins already
  generate — if `llama.rn`/`whisper.rn`/`op-sqlite`/`@siteed/audio-studio` don't have
  working iOS bindings by the time this is picked up, that's a **feasibility blocker**
  worth re-checking first (see §7), not something to work around here.

## 2. `app.json`/`app.config.ts` — iOS config block

Desktop's mobile pairing flow (`apps/desktop/src-tauri/src/pairing.rs`) is the thing
iOS actually needs new permission strings for — it's LAN-first (Tailscale + LAN
fallback, mDNS discovery), and iOS gates every part of that behind explicit
Info.plist declarations that Android doesn't require:

```json
{
  "expo": {
    "ios": {
      "bundleIdentifier": "com.v3sper.tesseract",
      "infoPlist": {
        "NSLocalNetworkUsageDescription": "Tesseract syncs with your desktop Vault over your local network — this lets your phone find and connect to it.",
        "NSBonjourServices": ["_tesseract._tcp"],
        "NSAppTransportSecurity": {
          "NSAllowsLocalNetworking": true
        }
      }
    }
  }
}
```

- **`NSBonjourServices`: `_tesseract._tcp`.** Pulled directly from
  `apps/desktop/src-tauri/src/pairing.rs`'s `SERVICE_TYPE` constant, which advertises
  `"_tesseract._tcp.local."` via `mdns_sd::ServiceInfo` (TXT records `vaultId` +
  `port`, `start_mdns`, pairing.rs:12,92-118). NSBonjourServices wants the bare
  `_service._tcp` form, no `.local.` suffix — confirm against Apple's current docs at
  implementation time, but that's the mapping. Without this key, iOS 14+ silently
  fails Bonjour browsing for the service (no crash, no error — mDNS discovery of a
  desktop whose `lanAddr` went stale would just never find it, degrading to
  QR-repair-only reconnection).
- **`NSLocalNetworkUsageDescription`.** iOS 14+ requires this string (shown in the
  system permission prompt) before any local-network access — including the plain
  HTTP calls to the paired desktop's Tailscale/LAN address (`GET/POST` against the
  axum server, ADR-0009/v0.10), not just mDNS. First launch after pairing would show
  this prompt; if declined, sync silently can't reach the desktop — worth an in-app
  explanation *before* the system prompt fires (an Expo pattern: a pre-permission
  screen), not just relying on the one-line system string.
- **`NSAllowsLocalNetworking`.** The desktop server has no TLS (ADR-0009: LAN/Tailscale
  is the trust boundary, not certificates) — plain `http://` to a local/private IP.
  iOS's App Transport Security blocks non-HTTPS by default; this exception scopes the
  bypass to local-network addresses only (RFC 1918 + link-local), not a blanket ATS
  disable.
- **Icon/splash/adaptive-icon equivalents** — Expo's existing `./assets/images/*` set
  already covers iOS via the shared `icon`/`splash` config keys; only
  `android.adaptiveIcon`'s three-layer icon has no iOS equivalent (iOS just uses the
  flat `icon`, already present).

## 3. `eas.json` — iOS build profile

Current `apps/mobile/eas.json` only has an `android`/`apk` production profile. Proposed
addition:

```json
{
  "build": {
    "production": {
      "android": { "buildType": "apk" },
      "ios": {
        "distribution": "internal",
        "autoIncrement": true
      }
    }
  },
  "submit": {
    "production": {
      "ios": {
        "appleId": "<apple id email>",
        "ascAppId": "<App Store Connect app id, created once via `eas build` or the ASC web UI>",
        "appleTeamId": "<team id>"
      }
    }
  }
}
```

- **`distribution: "internal"`** — ad-hoc-equivalent EAS distribution, not an App
  Store Connect build. Combined with TestFlight *internal* testing (not the public
  link), this stays entirely inside "one invited tester," no App Store review queue.
- **Signing**: EAS manages iOS signing certs/profiles automatically
  (`eas credentials`) if you let it — no manual `.p12`/provisioning-profile juggling,
  and no Mac needed even for that step. Requires the $99/year Apple Developer Program
  membership to exist first (individual or org enrollment) — this is the actual $99,
  not an EAS fee.
- **`eas submit`** pushes the built `.ipa` to App Store Connect, which is also what
  makes it available to internal TestFlight testers — still no App Store review
  involved for internal-only.

## 4. The OTA `--platform` trap

`release.yml`'s `publish-ota` job (lines ~244-251) currently reads:

```yaml
# --platform android only: the app ships Android-only (iOS is far-future,
# ADR-0011), and a `--platform all` export also bundles web/static rendering,
# which drags in op-sqlite's Node fallback (better-sqlite3, not installed) and
# fails the export. Scope to the one platform we actually deliver OTA to.
- name: Publish OTA update (EAS Update)
  run: cd apps/mobile && bunx eas-cli@latest update --branch production --platform android --message "${GITHUB_REF_NAME}" --non-interactive
```

**This is the one thing guaranteed to bite silently if iOS ships and this line isn't
touched.** `--platform android` explicitly excludes iOS — add iOS support, forget to
widen this, and every iOS install correctly builds/installs from TestFlight but then
never receives an OTA JS update again: no error, no CI failure, just permanently stale
JS on a runtime that matches. The fix is `--platform android,ios` (comma-separated,
*not* switching to bare `--platform all`, which still drags in the web-export failure
mode the current comment already documents — `web` was never configured for this app
and isn't in scope now either). Grep for `--platform android` repo-wide when iOS lands
to make sure this is the only place it needs updating (also check
`docs/plans/auto-update.md` and `docs/adr/0018-auto-update.md` for prose that
describes today's Android-only OTA scope and would go stale).

## 5. CI shape — a submit job, not a build job

Android's `build-mobile` job is a real ~39-minute local-runner Gradle build
(`docs/records/KNOWN_ISSUES.md`/`ROADMAP.md` v0.15.2 entry — the CI speed pass). iOS via EAS is
structurally different and should be **near-zero CI-minutes**:

```yaml
build-ios:
  needs: preflight
  runs-on: ubuntu-latest   # EAS builds remotely on Apple's macOS workers — the
                            # triggering runner just needs bun + the EAS CLI
  steps:
    - uses: actions/checkout@v4
    - uses: oven-sh/setup-bun@v2
    - run: bun install --frozen-lockfile
    - run: cd apps/mobile && bunx eas-cli@latest build --platform ios --profile production --non-interactive --wait
      env:
        EXPO_TOKEN: ${{ secrets.EXPO_TOKEN }}   # same secret already gates publish-ota
    - run: cd apps/mobile && bunx eas-cli@latest submit --platform ios --latest --non-interactive
      env:
        EXPO_TOKEN: ${{ secrets.EXPO_TOKEN }}
```

The `ubuntu-latest` runner here just proxies to EAS's cloud queue and polls
(`--wait`) — the actual compile happens on Apple-hosted infrastructure billed against
the EAS account's build minutes (a separate quota from GitHub Actions minutes; Expo's
free tier includes a small monthly allotment, check current pricing before relying on
it — this is exactly the kind of number that goes stale in a parked doc). No new
GitHub Actions secret beyond `EXPO_TOKEN`, which `publish-ota` already needs and
already exists.

Whether this becomes its own job or folds into the existing `build-mobile` job (which
would then build+submit both platforms) is a call to make at implementation time based
on how `publish.needs` should gate — probably its own job so an iOS EAS outage can't
block the Android release the way a red `build-mobile` already deliberately blocks
`publish` today (`docs/ops/git-release.md`'s "self-protecting" note).

## 6. `ios_test.md` — concept

Mirrors `docs/records/mobile_test.md`'s existing shape (a manual checklist, phase-organized) but
scoped to *iOS-specific* behavior only — anything that's already covered by shared
Expo/RN code and already verified on Android doesn't need a duplicate entry. Concept
outline, to be fleshed out into a real checklist when iOS is actually built:

1. **Local-network permission prompt** — first launch, first pairing attempt: the
   `NSLocalNetworkUsageDescription` system prompt appears, confirm accepting it lets
   pairing/sync proceed and declining it fails gracefully (not a silent hang).
2. **Bonjour/mDNS discovery** — after accepting the local-network prompt, confirm the
   phone can rediscover the desktop via `_tesseract._tcp` when the stored `lanAddr`
   is stale (the same scenario `pairing.rs`'s `start_mdns` doc comment describes for
   Android).
3. **OTA delivery on iOS** — after a JS-only release, confirm the iOS TestFlight
   install picks up the OTA update on next cold start (the `--platform` trap in §4,
   verified for real).
4. **Native-module parity** — `llama.rn`/`whisper.rn` voice-memo pipeline (transcribe →
   mold → extract) actually runs on iOS hardware, not just compiles; same for
   `op-sqlite` and `@siteed/audio-studio` recording. This is the highest-risk item —
   see §7's Metal note.
5. **Background/foreground behavior** — iOS's background execution model differs
   sharply from Android's; anything relying on a long-running background task (if any
   exists by then) needs its own iOS-specific verification.
6. **TestFlight install/update flow** — confirm the friend-tester can actually install
   via the TestFlight app from an internal-testing invite link, and that a subsequent
   native-change release updates cleanly through TestFlight (parallel to Android's
   uninstall/reinstall-on-signature-mismatch concern — TestFlight's own update
   mechanism should not have that problem, but hasn't been confirmed).

## 7. Follow-up: Metal

`llama.rn`/`whisper.rn` on Android in this repo run CPU-only or via whatever GPU
backend their Android build targets by default (no explicit GPU backend has been
wired here — see the `? Hexagon SDK not found -> building CPU-only` line in a local
Android Gradle configure log, i.e. even Android isn't GPU-accelerated for these two
libraries today). iOS's equivalent GPU path for on-device inference is **Metal**, and
whether `llama.rn`/`whisper.rn`'s iOS builds use it (and how much difference it makes
on real iPhone hardware vs. CPU-only) is **unverified and unresearched** as of this
doc. This matters more for iOS than it currently does for Android: a friend-tester's
first impression of on-device transcription/molding speed on a phone with no Vulkan-
equivalent CPU fallback tuning done yet could be rough. Re-check both libraries'
current iOS Metal support status when this plan is picked up — if it's still CPU-only
on iOS too, that's a performance expectation to set with the tester up front, not
necessarily a blocker.

## 8. Prerequisite checklist (do these first, in order, when un-parking this)

1. Confirm `llama.rn`/`whisper.rn`/`op-sqlite`/`@siteed/audio-studio` all still have
   working iOS bindings (library churn between now and then is the single biggest risk
   to this whole plan being accurate) — a `bunx expo prebuild --platform ios` +
   `eas build --platform ios --profile production --non-interactive` dry run is the
   fastest way to find out, before writing a line of app.json config.
2. Enroll in the Apple Developer Program ($99/year) if not already done.
3. Wire `app.json`/`eas.json` per §2/§3.
4. Widen the OTA publish step per §4 — do this *in the same PR* as the first iOS
   build job, not as a follow-up, so it can't be forgotten.
5. Add the CI submit job per §5.
6. Write the real `ios_test.md` per §6, run it once against a real TestFlight build
   on the friend-tester's device.
7. Resolve the Metal question from §7 before promising performance parity with
   Android to the tester.
