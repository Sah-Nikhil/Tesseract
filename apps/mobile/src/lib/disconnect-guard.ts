// v0.31.15: what Disconnect warns about. Pure, for jest; `components/disconnect-desktop.tsx`
// reads the live state (`isSyncing`, `isPipelineRunning`, `downloadsInFlight`).
//
// Asked for by the user on 2026-10-01: the phone should not drop its pairing in the middle
// of sending to or fetching from the desktop, or of transcribing, without saying so first.
// Disconnecting anyway stops the sync at once; what the phone hasn't sent stays on it and
// goes out after the next pairing (the user's choice, the same day).

export interface PhoneWork {
  /** A sync run is in flight: sending to or fetching from the desktop. */
  syncing: boolean;
  /** The transcription queue is working on a voice memo (transcribe or draft). */
  transcribing: boolean;
  /** Files being fetched from the desktop for a view, outside a sync. */
  downloading: number;
}

/** One short line per thing in progress, in the order the warning lists them. */
export function workInProgress(work: PhoneWork): string[] {
  const lines: string[] = [];
  if (work.syncing) lines.push('Syncing with your desktop');
  if (work.downloading > 0) {
    lines.push(
      work.downloading === 1
        ? 'Fetching a file from your desktop'
        : `Fetching ${work.downloading} files from your desktop`,
    );
  }
  if (work.transcribing) lines.push('Transcribing a voice memo');
  return lines;
}

/** The sentence under the list, or null when nothing is running. */
export function disconnectWarning(work: PhoneWork): string | null {
  const lines = workInProgress(work);
  if (lines.length === 0) return null;
  const parts = ['Disconnecting now stops what is being sent or fetched.'];
  parts.push('Anything this phone hasn’t sent stays here and goes to the desktop after you pair again.');
  if (work.transcribing) parts.push('A memo being transcribed finishes on this phone.');
  return parts.join(' ');
}
