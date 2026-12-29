// v0.45.1 (user, 2026-12-29): a recording the app was closed in belongs to the Vault it was made in. Left
// waiting on its card, it would be finished into whichever Vault the phone is paired with by then. So
// before another Vault is taken, every waiting one becomes a memo, and the question that pairing already
// asks about the notes on the phone covers it. The recorder is the capture host's; the pairing screen
// asks for this through here.

type Finish = () => Promise<number>;

let finish: Finish | null = null;

/** Called by the capture host, once, for as long as it is there. */
export function onFinishWaiting(handler: Finish): () => void {
  finish = handler;
  return () => {
    if (finish === handler) finish = null;
  };
}

/** Turns the waiting recordings into memos and says how many. One that can't be saved keeps its card and
 *  its audio, and never stops the pairing. */
export async function finishWaitingRecordings(): Promise<number> {
  try {
    return finish ? await finish() : 0;
  } catch {
    return 0;
  }
}
