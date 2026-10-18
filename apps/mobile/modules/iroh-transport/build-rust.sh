#!/usr/bin/env bash
# v0.32 (ADR-0055): build the phone's iroh library and its Kotlin bindings.
#
# The one script WSL (Ubuntu 24.04, in the scratch clone the test APK is built from)
# and CI (.github/actions/android-apk) both run, BEFORE `./gradlew assembleRelease`:
# the Android build refuses to package without its output. Safe to run again: every
# step overwrites its own output and nothing else.
#
#   apps/mobile/modules/iroh-transport/build-rust.sh              build + gate A1/A2 checks
#   apps/mobile/modules/iroh-transport/build-rust.sh --check-apk <app.apk>
#                                                                 gate A2 on a built APK
#
# Needs: rustup (the repo pins Rust in rust-toolchain.toml), cargo-ndk 4.x
# (`cargo install cargo-ndk --version ^4 --locked`), and an Android NDK r28+ in
# ANDROID_NDK_HOME (or under $ANDROID_HOME/ndk/). r28 links 16 KiB-aligned ELF by
# default; the page-size flags below are passed anyway so an older NDK can't quietly
# produce 4 KiB segments.
#
# Writes (all gitignored, see ../.gitignore):
#   android/src/iroh/jniLibs/arm64-v8a/libtesseract_iroh.so
#   android/src/iroh/java/uniffi/tesseract_iroh/tesseract_iroh.kt
#   build-report/build-<time>.txt        everything this run printed
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
RUST_DIR="$HERE/rust"
IROH_SRC="$HERE/android/src/iroh"
JNI_DIR="$IROH_SRC/jniLibs"
SO_OUT="$JNI_DIR/arm64-v8a/libtesseract_iroh.so"
KT_DIR="$IROH_SRC/java"
KT_OUT="$KT_DIR/uniffi/tesseract_iroh/tesseract_iroh.kt"
REPORT_DIR="$HERE/build-report"
TARGET="aarch64-linux-android"
ABI="arm64-v8a"
# The app's minSdk (React Native 0.85's default, apps/mobile/android/app/build.gradle).
API_LEVEL="24"
PAGE_ALIGN_MIN=$((0x4000))

# A target dir of our own, whatever CARGO_TARGET_DIR the shell has: the host build the
# bindings come from and the Android build must be this crate's, not a shared cache's.
export CARGO_TARGET_DIR="${IROH_CARGO_TARGET_DIR:-$RUST_DIR/target}"

mkdir -p "$REPORT_DIR"
REPORT="$REPORT_DIR/build-$(date +%Y%m%d-%H%M%S).txt"
exec > >(tee -a "$REPORT") 2>&1

say() { printf '\n== %s\n' "$*"; }
fail() { printf '\nFAIL: %s\n' "$*" >&2; exit 1; }

find_ndk() {
  if [[ -n "${ANDROID_NDK_HOME:-}" && -d "${ANDROID_NDK_HOME}" ]]; then
    echo "$ANDROID_NDK_HOME"
    return
  fi
  local sdk="${ANDROID_HOME:-${ANDROID_SDK_ROOT:-$HOME/Android/Sdk}}"
  # The newest NDK under the SDK.
  local newest
  newest="$(ls -1d "$sdk"/ndk/*/ 2>/dev/null | sort -V | tail -n 1 || true)"
  [[ -n "$newest" ]] && echo "${newest%/}"
}

ndk_major() {
  # `Pkg.Revision = 28.2.13676358` -> 28
  sed -n 's/^Pkg\.Revision *= *\([0-9]*\).*/\1/p' "$1/source.properties"
}

readelf_bin() {
  local ndk="$1"
  local bin="$ndk/toolchains/llvm/prebuilt/linux-x86_64/bin/llvm-readelf"
  [[ -x "$bin" ]] || bin="$(command -v llvm-readelf || command -v readelf || true)"
  [[ -n "$bin" ]] || fail "no llvm-readelf in the NDK and none on PATH"
  echo "$bin"
}

# Gate A2 for one ELF: every LOAD segment's alignment must be at least 0x4000.
check_alignment() {
  local readelf="$1" so="$2" bad=0 align aligns
  # The Align column is hex (`0x4000`); bash arithmetic reads the 0x prefix itself
  # (Ubuntu's default awk has no strtonum).
  aligns="$("$readelf" -lW "$so" | awk '$1 == "LOAD" { print $NF }')"
  [[ -n "$aligns" ]] || { echo "  FAIL $(basename "$so"): no LOAD segments read"; return 1; }
  while read -r align; do
    if (( align < PAGE_ALIGN_MIN )); then bad=1; fi
  done <<<"$aligns"
  aligns="$(sort -u <<<"$aligns" | tr '\n' ' ')"
  if (( bad )); then
    echo "  FAIL $(basename "$so"): LOAD align $aligns(need >= 0x4000)"
    return 1
  fi
  echo "  ok   $(basename "$so"): LOAD align $aligns"
}

# ── --check-apk: gate A2 on a finished APK ──────────────────────────────────────
if [[ "${1:-}" == "--check-apk" ]]; then
  APK="${2:-}"
  [[ -f "$APK" ]] || fail "usage: $0 --check-apk <path/to/app.apk>"
  NDK="$(find_ndk)"; [[ -n "$NDK" ]] || fail "no Android NDK found"
  READELF="$(readelf_bin "$NDK")"
  SDK="${ANDROID_HOME:-${ANDROID_SDK_ROOT:-$HOME/Android/Sdk}}"
  ZIPALIGN="$(ls -1 "$SDK"/build-tools/*/zipalign 2>/dev/null | sort -V | tail -n 1 || true)"
  WORK="$(mktemp -d)"
  trap 'rm -rf "$WORK"' EXIT
  say "A2: every .so in $APK"
  unzip -q -o "$APK" 'lib/*' -d "$WORK" || fail "the APK has no lib/ folder"
  status=0
  while IFS= read -r so; do
    check_alignment "$READELF" "$so" || status=1
  done < <(find "$WORK/lib" -name '*.so' | sort)
  say "A2: ABIs packaged"
  ls -1 "$WORK/lib"
  if [[ -n "$ZIPALIGN" ]]; then
    say "A2: $ZIPALIGN -c -P 16 -v 4"
    if "$ZIPALIGN" -c -P 16 -v 4 "$APK" | tail -n 3; then :; else status=1; fi
  else
    echo "  (no zipalign under $SDK/build-tools; skipped)"
    status=1
  fi
  say "A9: APK size"
  stat -c '%s bytes  %n' "$APK"
  unzip -l "$APK" 'lib/*/libtesseract_iroh.so' 'lib/*/libjnidispatch.so' 2>/dev/null | tail -n +2 || true
  (( status == 0 )) && say "A2 PASS" || fail "A2: see the lines above"
  exit 0
fi

# ── Tools ───────────────────────────────────────────────────────────────────────
say "tools"
command -v cargo >/dev/null || fail "cargo not found (install rustup)"
cd "$RUST_DIR"
rustc --version
cargo --version
rustup target add "$TARGET" >/dev/null
CARGO_NDK_VERSION="$(cargo ndk --version 2>/dev/null | awk '{print $2}' || true)"
[[ -n "$CARGO_NDK_VERSION" ]] || fail "cargo-ndk missing: cargo install cargo-ndk --version ^4 --locked"
[[ "${CARGO_NDK_VERSION%%.*}" -ge 4 ]] || fail "cargo-ndk $CARGO_NDK_VERSION is older than 4.x"
echo "cargo-ndk $CARGO_NDK_VERSION"

NDK="$(find_ndk)"
[[ -n "$NDK" ]] || fail "no Android NDK: set ANDROID_NDK_HOME (sdkmanager 'ndk;28.2.13676358')"
NDK_MAJOR="$(ndk_major "$NDK")"
echo "NDK $NDK (r$NDK_MAJOR)"
if (( NDK_MAJOR < 28 )) && [[ "${ALLOW_OLDER_NDK:-}" != "1" ]]; then
  fail "NDK r$NDK_MAJOR; the build wants r28+ (sdkmanager 'ndk;28.2.13676358'). ALLOW_OLDER_NDK=1 to build anyway with the explicit page-size flags."
fi
export ANDROID_NDK_HOME="$NDK"
READELF="$(readelf_bin "$NDK")"

# ── 1. Host build, for the bindings ─────────────────────────────────────────────
# UniFFI's library mode reads the interface from a built library. A host build of the
# same source and UniFFI version gives the same interface as the Android one.
say "host library (for the Kotlin bindings)"
cargo build --lib --locked
HOST_LIB="$CARGO_TARGET_DIR/debug/libtesseract_iroh.so"
[[ -f "$HOST_LIB" ]] || fail "no host library at $HOST_LIB"

say "Kotlin bindings"
rm -rf "$KT_DIR/uniffi"
cargo run --locked --features bindgen --bin uniffi-bindgen -- \
  generate --library "$HOST_LIB" --language kotlin --out-dir "$KT_DIR" --no-format
[[ -f "$KT_OUT" ]] || fail "uniffi-bindgen wrote no $KT_OUT"
echo "wrote $KT_OUT"

# ── 2. Android build ────────────────────────────────────────────────────────────
say "Android library ($ABI, API $API_LEVEL)"
# Scoped to the Android target so host build scripts aren't linked with them.
export CARGO_TARGET_AARCH64_LINUX_ANDROID_RUSTFLAGS="-C link-arg=-Wl,-z,max-page-size=16384 -C link-arg=-Wl,-z,common-page-size=16384"
mkdir -p "$JNI_DIR"
cargo ndk -t "$ABI" -P "$API_LEVEL" -o "$JNI_DIR" build --release --lib --locked
[[ -f "$SO_OUT" ]] || fail "cargo-ndk wrote no $SO_OUT"
# cargo-ndk's -o copies every cdylib it finds, and iroh and iroh-relay build one each
# (libiroh-<hash>.so, libiroh_relay-<hash>.so). Nothing loads them; keep them out of the APK.
find "$JNI_DIR/$ABI" -name '*.so' ! -name "$(basename "$SO_OUT")" -print -delete
# Newer than every Rust source, which is what the Gradle guard checks.
touch "$SO_OUT" "$KT_OUT"
ls -l "$SO_OUT"

# ── 3. Gate checks ──────────────────────────────────────────────────────────────
say "A2: 16 KiB alignment of libtesseract_iroh.so"
check_alignment "$READELF" "$SO_OUT" || fail "A2: libtesseract_iroh.so is not 16 KiB aligned"

say "A1: exactly one iroh in the Android graph"
IROH_TREE="$(cargo tree --locked -i iroh --target "$TARGET" -e normal 2>&1)" \
  || fail "A1: cargo tree -i iroh failed (more than one iroh version?):
$IROH_TREE"
echo "$IROH_TREE"
IROH_ROOT="$(head -n 1 <<<"$IROH_TREE")"
[[ "$IROH_ROOT" == "iroh v1.3.0" ]] || fail "A1: expected 'iroh v1.3.0', got '$IROH_ROOT'"
# Name and version only: cargo marks a crate it already printed with " (*)", and a path
# dependency carries its path, so whole lines would count one version twice.
VERSIONS="$(cargo tree --locked --target "$TARGET" -e normal --prefix none 2>/dev/null | grep -E '^iroh v' | awk '{print $1, $2}' | sort -u)"
echo "iroh versions in the graph: $VERSIONS"
[[ "$(wc -l <<<"$VERSIONS")" -eq 1 ]] || fail "A1: more than one iroh version"

say "A1: rustls in the Android graph (compare with the desktop's)"
RUSTLS="$(cargo tree --locked --target "$TARGET" -e normal --prefix none 2>/dev/null | grep -E '^rustls v' | awk '{print $1, $2}' | sort -u)"
echo "$RUSTLS"
[[ -n "$RUSTLS" ]] || fail "A1: no rustls in the Android graph (cargo tree failed?)"
# Every rustls must be 0.23.46 or newer (the patched release gate A1 checked).
while read -r _ v; do
  v="${v#v}"
  [[ "$(printf '%s\n%s\n' 0.23.46 "$v" | sort -V | head -n 1)" == "0.23.46" ]] \
    || fail "A1: rustls $v is older than 0.23.46"
done <<<"$RUSTLS"

say "D1: no iroh-http-core in the graph (replaced by our own adapter)"
if cargo tree --locked --target "$TARGET" -e normal --prefix none 2>/dev/null | grep -qE '^iroh-http-core v'; then
  fail "D1: iroh-http-core is back in the Android graph"
fi
echo "  ok   iroh-http-core absent"

say "A9: library size"
stat -c '%s bytes  %n' "$SO_OUT"

say "done"
echo "Next: build the APK, then:"
echo "  $0 --check-apk <path/to/app-release.apk>"
echo "Report: $REPORT"
