// v0.37 (ADR-0058, 2026-12-08 amendment): an incomplete Phone-mode transcript
// (`transcript_by = 'mobile_partial'`) and the Vault-level setting that decides when it is
// accepted as it is. Shared so the phone, the desktop UI and the Rust rule (`vault.rs`,
// `PARTIAL_ACCEPT_AFTER_*`) name the same values.

/** How long an incomplete transcript waits for "Transcribe again" or "Keep this text" before it
 *  is kept as it is (its flag cleared, so the desktop titles and summarises it). */
export type PartialAcceptAfter = '1h' | '6h' | '24h' | '3d' | 'never';

export const DEFAULT_PARTIAL_ACCEPT_AFTER: PartialAcceptAfter = '24h';

/** In the order both apps' controls show them. */
export const PARTIAL_ACCEPT_AFTER_OPTIONS: { value: PartialAcceptAfter; label: string }[] = [
  { value: '1h', label: '1 hour' },
  { value: '6h', label: '6 hours' },
  { value: '24h', label: '24 hours' },
  { value: '3d', label: '3 days' },
  { value: 'never', label: 'Never' },
];

const HOUR_MS = 60 * 60 * 1000;
const MS: Record<PartialAcceptAfter, number | null> = {
  '1h': HOUR_MS,
  '6h': 6 * HOUR_MS,
  '24h': 24 * HOUR_MS,
  '3d': 72 * HOUR_MS,
  never: null,
};

/** The wait in milliseconds; null for "Never". */
export function partialAcceptAfterMs(v: PartialAcceptAfter): number | null {
  return MS[v];
}

/** An unknown or missing value reads as the default (an older desktop, a hand-edited file). */
export function parsePartialAcceptAfter(raw: unknown): PartialAcceptAfter {
  return typeof raw === 'string' && Object.prototype.hasOwnProperty.call(MS, raw) ? (raw as PartialAcceptAfter) : DEFAULT_PARTIAL_ACCEPT_AFTER;
}

/** The one line under an incomplete memo saying when it will be kept as it is. */
export function partialAcceptHint(v: PartialAcceptAfter): string | null {
  if (v === 'never') return null;
  const label = PARTIAL_ACCEPT_AFTER_OPTIONS.find((o) => o.value === v)?.label ?? v;
  return `Kept as it is after ${label} if you choose nothing.`;
}

export const PARTIAL_ACCEPT_AFTER_PATH = '/settings/partial-accept-after';

/** The phone's change of the setting, and the answer (the value that won, ADR-0050's rule:
 *  the newer change wins, a tie goes to the phone). */
export interface PartialAcceptAfterRequest {
  value: PartialAcceptAfter;
  changedAt?: number;
}
export interface PartialAcceptAfterResponse {
  value: PartialAcceptAfter;
  changedAt: number;
}
