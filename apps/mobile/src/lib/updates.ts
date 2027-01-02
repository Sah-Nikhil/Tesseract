// Mobile auto-update (ADR-0018). One layer: a new APK from GitHub Releases. We
// compare the installed version to the latest GitHub release tag and open the
// release APK so Android's installer takes over. No FileProvider / install-intent
// native surface — just a URL.
//
// Until v0.32.2 there was a second layer, OTA JavaScript updates through
// expo-updates / EAS Update. Nothing verified who published those bundles, so the
// package was removed (ADR-0018's 2026-10-17 amendment). Every update now arrives
// as an APK signed with the release keystore.
//
// This file calls Alert/Linking, so it isn't unit-tested; the pure version-compare
// logic lives in ./semver.ts, which is.
import { Alert, Linking } from 'react-native';
import Constants from 'expo-constants';

import { isNewerVersion } from './semver';

const GITHUB_REPO = 'Sah-Nikhil/tesseract';
/** Where a computer gets Tesseract: the newest release, whatever it is by then (v0.46, first run). */
export const DOWNLOAD_PAGE = `https://github.com/${GITHUB_REPO}/releases/latest`;
const LATEST_RELEASE_API = `https://api.github.com/repos/${GITHUB_REPO}/releases/latest`;

function installedVersion(): string {
  return Constants.expoConfig?.version ?? '0.0.0';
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

// A newer GitHub release offers its APK. A failed lookup cannot establish whether
// the installed version is current, so it reports an error instead.
export async function checkForUpdatesManual(): Promise<void> {
  const release = await latestRelease();

  if (!release) {
    Alert.alert('Update check failed', 'Could not check for updates. Try again later.');
    return;
  }

  if (isNewerVersion(release.tag_name, installedVersion())) {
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

  Alert.alert("You're up to date", `Tesseract v${installedVersion()} is the latest version.`);
}
