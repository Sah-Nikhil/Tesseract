// Mobile auto-update (ADR-0018). Two layers, mirroring the desktop split:
//
//   1. OTA (expo-updates / EAS Update) — JS-bundle-only patches for the SAME native
//      runtime. Delivered silently: expo-updates auto-fetches on launch (manifest
//      CHECK_ON_LAUNCH=ALWAYS) and applies on the next cold start. checkOtaSilently()
//      is a belt-and-braces fetch; applyOta() is used by the manual Settings check.
//
//   2. APK (GitHub Releases) — a NEW native build (llama.rn/whisper.rn bump, new
//      permission, SDK bump). The fingerprint runtimeVersion changes, so OTA
//      deliberately WON'T offer it; instead we compare the installed version to the
//      latest GitHub release tag and open the release APK so Android's installer
//      takes over. No FileProvider / install-intent native surface — just a URL.
//
// This file imports expo-updates (native) so it isn't unit-tested; the pure
// version-compare logic lives in ./semver.ts, which is.
import { Alert, Linking } from 'react-native';
import Constants from 'expo-constants';
import * as Updates from 'expo-updates';

import { isNewerVersion } from './semver';

const GITHUB_REPO = 'Sah-Nikhil/tesseract';
const LATEST_RELEASE_API = `https://api.github.com/repos/${GITHUB_REPO}/releases/latest`;

function installedVersion(): string {
  return Constants.expoConfig?.version ?? '0.0.0';
}

// --- OTA (expo-updates) ------------------------------------------------------

/** Silent launch fetch. No-op in dev / Expo Go (updates disabled there). Applies
 *  on the next cold start — never reloads mid-session (the "silent OTA" decision). */
export async function checkOtaSilently(): Promise<void> {
  if (__DEV__ || !Updates.isEnabled) return;
  try {
    const res = await Updates.checkForUpdateAsync();
    if (res.isAvailable) await Updates.fetchUpdateAsync();
  } catch {
    // Offline or no matching update for this runtime — stay quiet.
  }
}

/** Fetch + reload an OTA update if one exists. Returns true if it applied (the app
 *  is reloading). Used by the manual Settings check, which prompts before reload. */
async function applyOtaIfAvailable(): Promise<boolean> {
  if (__DEV__ || !Updates.isEnabled) return false;
  const res = await Updates.checkForUpdateAsync();
  if (!res.isAvailable) return false;
  await Updates.fetchUpdateAsync();
  await Updates.reloadAsync();
  return true;
}

// --- APK (GitHub Releases) ---------------------------------------------------

interface GithubRelease {
  tag_name: string;
  html_url: string;
  assets: { name: string; browser_download_url: string }[];
}

/** The latest GitHub release, or null on any failure (offline, rate-limited, none). */
async function latestRelease(): Promise<GithubRelease | null> {
  try {
    const r = await fetch(LATEST_RELEASE_API, {
      headers: { Accept: 'application/vnd.github+json' },
    });
    if (!r.ok) return null;
    return (await r.json()) as GithubRelease;
  } catch {
    return null;
  }
}

/** URL to open for a new APK: the .apk asset if present, else the release page. */
function apkUrl(release: GithubRelease): string {
  const apk = release.assets.find((a) => a.name.toLowerCase().endsWith('.apk'));
  return apk?.browser_download_url ?? release.html_url;
}

// --- Manual "Check for updates" (Settings) -----------------------------------

// Order matters: a newer GitHub release means the NATIVE app changed, which OTA
// can't deliver — offer that first. Only if the installed version is already the
// latest release do we check for an OTA patch on top of it.
export async function checkForUpdatesManual(): Promise<void> {
  const release = await latestRelease();

  if (release && isNewerVersion(release.tag_name, installedVersion())) {
    Alert.alert(
      `Update available: ${release.tag_name}`,
      'A new version of Tesseract is available. This one updates the app itself — ' +
        "you'll download and install the new APK.",
      [
        { text: 'Later', style: 'cancel' },
        { text: 'Download', onPress: () => void Linking.openURL(apkUrl(release)) },
      ],
    );
    return;
  }

  try {
    const applied = await applyOtaIfAvailable();
    if (applied) return; // app is reloading into the new bundle
  } catch {
    Alert.alert('Update check failed', 'Could not check for updates. Try again later.');
    return;
  }

  Alert.alert("You're up to date", `Tesseract v${installedVersion()} is the latest version.`);
}
