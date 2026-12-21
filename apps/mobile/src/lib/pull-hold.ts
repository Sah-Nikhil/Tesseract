// v0.37.2 (review round 3, S3): a device-test hook for the superseded-run check
// (`docs/records/mobile_test.md` § v0.37.2, "An old page held past the stall watch").
//
// The check needs a page that was fully fetched to wait, without blocking the JS thread or its
// timers, until the stall watch has abandoned its run and a newer run has stored newer rows. A
// proxy delay cannot do that: the page request's own 30 s limit (`PAGE_TIMEOUT_MS`) fires before the
// watch's 90 s. So, in the test app only (its files live under `com.v3sper.tesseract.test`), a
// page waits here after it arrived and before any of its rows is stored, when the file
// `debug-hold-next-page` exists in the app's files dir; the flag is removed as the hold starts (the
// next run is not held), and the page goes on once `debug-release-page` exists (also removed).
// In the real app, or with no flag, nothing is read beyond one existence check per page.
//
// The file work is injected so the rules run in jest; `api/sync.ts` passes expo-file-system.

/** Android keeps an app's files under its own package name. */
export const TEST_APP_FILES_MARKER = '/com.v3sper.tesseract.test/';
export const HOLD_FLAG = 'debug-hold-next-page';
export const RELEASE_FLAG = 'debug-release-page';
/** How often the held page looks for the release flag. */
export const HOLD_POLL_MS = 1000;
/** A hold nobody releases ends on its own, so a forgotten flag cannot wedge a test phone. */
export const HOLD_MAX_MS = 10 * 60 * 1000;

export interface HoldFiles {
  /** The app's files dir URI (`Paths.document.uri`). */
  dirUri: string;
  exists(name: string): boolean;
  remove(name: string): void;
}

/** Holds a fetched page as described above. Returns whether it held. Never throws: the files are
 *  built (`makeFiles`, which reads the native files dir) inside the guard too (review round 4, N6). */
export async function holdPulledPageForDeviceTest(
  makeFiles: () => HoldFiles,
  trace: (line: string) => void,
  sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
  now: () => number = () => Date.now(),
): Promise<boolean> {
  try {
    const files = makeFiles();
    if (!files.dirUri.includes(TEST_APP_FILES_MARKER) || !files.exists(HOLD_FLAG)) return false;
    files.remove(HOLD_FLAG);
    trace('test hold: a fetched page waits before it is stored');
    const until = now() + HOLD_MAX_MS;
    while (!files.exists(RELEASE_FLAG) && now() < until) await sleep(HOLD_POLL_MS);
    if (files.exists(RELEASE_FLAG)) files.remove(RELEASE_FLAG);
    trace('test hold: released, the page is stored now');
    return true;
  } catch {
    return false;
  }
}
