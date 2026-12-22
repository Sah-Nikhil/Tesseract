/**
 * v0.31.1: what a failed model download says in Settings.
 *
 * Switching from Wi-Fi to mobile data mid-download showed Expo's raw rejection:
 * "Call to function 'FileSystemDownloadTask.start' has been rejected. → Caused by:
 * Unable to download a file: Software caused connection abort". Kept out of
 * `modelManager.ts` because that file imports native code jest can't load.
 */
const NETWORK =
  /connection abort|connection reset|connection refused|failed to connect|unable to resolve host|unknownhost|timed? ?out|network|socket|end of stream|unable to download/i

export function downloadFailureMessage(raw: string): string {
  // v0.37: the HTTP status first. expo-file-system 56 reports a refusal as "Unable to download a
  // file: HTTP 401" (`FileSystemDownloadTask.processDownloadResponse`), which the network pattern
  // below also matches ("unable to download"), so a private or missing model file read as a
  // dropped connection. A status in the message is the server's answer, never the network's.
  const http = /\b(?:status(?: code)?|HTTP)\D{0,3}([45]\d\d)\b/i.exec(raw)
  if (http) return `The download server refused the file (HTTP ${http[1]}). Try again later.`
  if (NETWORK.test(raw)) {
    return 'The download stopped because the connection dropped or changed. Tap Download to try again.'
  }
  // Anything else: drop Expo's "Call to function … has been rejected. → Caused by:"
  // wrapper, which names our own plumbing rather than what went wrong.
  const cause = /Caused by:\s*([\s\S]+)$/.exec(raw)
  return `The download failed: ${(cause ? cause[1] : raw).trim()}`
}
