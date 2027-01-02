// v0.46: which pairing request is the newest.
//
// The desktop answers a request when someone presses Approve, which can be a minute later. Since the
// first run can close the scanner while it waits, a second code can be scanned, for another desktop,
// before the first is answered. The late answer must not then replace the newer pairing.

let newest = 0;

/** Call it when a request is sent. The answer it returns stays true until another request is sent;
 *  leaving the screen alone doesn't end a request, so a late Approve still pairs the phone. */
export function startPairingAttempt(): () => boolean {
  newest += 1;
  const mine = newest;
  return () => mine === newest;
}
