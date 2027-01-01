// Lab builds only: one lab run at a time across the speech benchmark (`labBenchmark.ts`) and the
// chat-model benchmark (`labChatBenchmark.ts`). Each holds the pipeline and loads models of over
// a gigabyte, so two at once would spoil both measurements and could get the app killed.

let busy = false;

/** Takes the lab for one run; false when another run already has it. */
export function claimLab(): boolean {
  if (busy) return false;
  busy = true;
  return true;
}

export function releaseLab(): void {
  busy = false;
}

export function isLabBusy(): boolean {
  return busy;
}
