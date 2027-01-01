// v0.45.1 (user, 2026-12-29): a recording the app was closed in belongs to the Vault it was made in. Its
// record names no Vault, so one left over would be finished into whichever Vault the phone has by then,
// even by itself at the next launch. So before another Vault is taken every recording becomes a memo, and
// the question that pairing already asks about the notes on the phone covers it. The recorder is the
// capture host's; the pairing screen asks for this through here.

type Finish = () => Promise<boolean>;

/** Joining a long recording's parts takes seconds; past this, something is stuck. */
export const FINISH_WAIT_MS = 120_000;

export const RECORDING_FIRST =
  'A recording that was cut off isn’t saved yet. Finish or discard it above, then scan the code again. If nothing is there, close the app and open it once.';

let finish: Finish | null = null;

/** Called by the capture host, once, for as long as it is there. */
export function onFinishWaiting(handler: Finish): () => void {
  finish = handler;
  return () => {
    if (finish === handler) finish = null;
  };
}

/** Turns what is left of earlier recordings into memos. True only when none is left; anything else,
 *  an error or no answer included, is a no. */
export async function finishWaitingRecordings(): Promise<boolean> {
  if (!finish) return false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => resolve(false), FINISH_WAIT_MS);
  });
  try {
    return await Promise.race([finish(), late]);
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}
