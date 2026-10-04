// v0.31.24: whether a refused request is worth sending once more.
//
// After the desktop restarts phone sync, a request that reuses a connection to the old
// server is refused with a 503 and `x-tesseract-restarted: 1` (the connection is then
// closed). Before v0.31.24 that answer said "phone sync is off", and the run failed with it
// although the desktop was up (2026-10-04, test desktop). Sent again, the request opens a
// fresh connection to the new server. Once only: a second refusal is a real one.

export function retryAfterRestart(status: number, restartedHeader: string | null, attempt: number): boolean {
  return status === 503 && restartedHeader === '1' && attempt === 0;
}
