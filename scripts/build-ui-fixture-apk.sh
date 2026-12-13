#!/usr/bin/env bash
# Builds "Tesseract Test" APKs holding only the invented Vault, for UI review screenshots.
#
# Builds whatever `bun scripts/ui-fixture-request.ts` has queued in tmp/mobile-polish/requests.
# With --once it builds the queue and exits. Without it, it keeps watching until Ctrl+C.
# See docs/ops/visual-tests.md.
#
#   wsl -d Ubuntu-24.04 bash /mnt/c/<path to this checkout>/scripts/build-ui-fixture-apk.sh --once
#
# It builds in its own clone and never touches ~/tesseract.

# Android SDK, JDK and bun, set up as in docs/ops/paired-test-runs.md. Before `set -u`,
# because a profile script isn't written to survive it.
# shellcheck disable=SC1091
source "$HOME/env.sh"

set -uo pipefail

SHARED="$(cd "$(dirname "$0")/.." && pwd)/tmp/mobile-polish"
CLONE="$HOME/tesseract-ui-fixture"
mkdir -p "$SHARED/requests" "$SHARED/out"

build() {
  local label="$1" ref="$2" bundle="$3"
  if [ ! -d "$CLONE/.git" ]; then git init -q "$CLONE"; fi
  cd "$CLONE" || return 1
  git fetch -q "$bundle" "+$ref:refs/ui-build/$label" || return 1
  git checkout -q -f "refs/ui-build/$label" || return 1
  # Keeps node_modules and the gradle caches, which are ignored, so a rebuild is minutes.
  git clean -fdq || return 1

  # Beside the real app: its own id and name, and debug-signed with no keystore here.
  sed -i "s/applicationId 'com.v3sper.tesseract'/applicationId 'com.v3sper.tesseract.test'/" \
    apps/mobile/android/app/build.gradle || return 1
  # sed succeeds even when it matches nothing, and the flag below must never reach the real app.
  grep -q "applicationId 'com.v3sper.tesseract.test'" apps/mobile/android/app/build.gradle || {
    echo "Not building: the test application id didn't apply."
    return 1
  }
  sed -i 's#<string name="app_name">Tesseract</string>#<string name="app_name">Tesseract Test</string>#' \
    apps/mobile/android/app/src/main/res/values/strings.xml || return 1

  bun install || return 1
  # The flag that makes this build seed the invented Vault and turn its network off.
  # `--rerun` on the JS bundle: gradle doesn't track `packages/shared`, so a colour change
  # alone left this step UP-TO-DATE and the APK held the previous build's JS, with no error.
  (cd apps/mobile/android && EXPO_PUBLIC_UI_FIXTURE=1 \
    ./gradlew assembleRelease :app:createBundleReleaseJsAndAssets --rerun) || return 1
  cp apps/mobile/android/app/build/outputs/apk/release/app-release.apk "$SHARED/out/$label.apk"
}

ONCE="${1:-}"
echo "Building the queue in $SHARED/requests."
while true; do
  for request in "$SHARED"/requests/*.request; do
    [ -e "$request" ] || continue
    label="$(basename "$request" .request)"
    ref="$(cat "$request" | tr -d '\r\n')"
    echo "$(date +%T) building $label"
    echo building > "$SHARED/out/$label.status"
    if build "$label" "$ref" "$SHARED/requests/$label.bundle" > "$SHARED/out/$label.log" 2>&1; then
      echo done > "$SHARED/out/$label.status"
      echo "$(date +%T) $label done"
    else
      echo failed > "$SHARED/out/$label.status"
      echo "$(date +%T) $label FAILED, see $SHARED/out/$label.log"
    fi
    rm -f "$request" "$SHARED/requests/$label.bundle"
  done
  if [ "$ONCE" = "--once" ]; then exit 0; fi
  sleep 10
done
