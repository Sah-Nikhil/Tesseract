// Pure semver comparison for the APK update check (ADR-0018). Isolated in its own
// no-native-imports file so it can be unit-tested — updates.ts calls react-native's
// Alert and Linking and isn't run under jest, so the version-compare logic lives here
// where it can. Same split rationale as ai/moldParse.ts.

/** Parse "1.2.3" or "v1.2.3" into a [major, minor, patch] tuple; null if malformed. */
export function parseVersion(v: string): [number, number, number] | null {
  const m = v.trim().replace(/^v/i, '').match(/^(\d+)\.(\d+)\.(\d+)/);
  if (!m) return null;
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

/**
 * True if `latest` is a strictly newer release than `current`. Both accept an
 * optional leading "v". A malformed input returns false (never prompt on garbage).
 */
export function isNewerVersion(latest: string, current: string): boolean {
  const a = parseVersion(latest);
  const b = parseVersion(current);
  if (!a || !b) return false;
  for (let i = 0; i < 3; i++) {
    if (a[i] > b[i]) return true;
    if (a[i] < b[i]) return false;
  }
  return false;
}
