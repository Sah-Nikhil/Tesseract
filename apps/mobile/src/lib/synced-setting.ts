// v0.37 (ADR-0058, 2026-12-08): a Vault-level setting the phone caches and can change, with the
// desktop as the source of truth — the transcription mode's rules (ADR-0050, v0.31.22:
// `lib/transcription-mode.ts`) for any string-valued setting. First user: when an incomplete
// transcript is kept as it is (`PartialAcceptAfter`, `lib/partial-accept-store.ts`).
//
// - A change made here applies at once and is `pending` until the desktop confirms it.
// - The newer change wins; a tie goes to the phone; the desktop's answer to a `PUT` carries the
//   value that won, which a losing change adopts instead of being re-sent for ever.
// - A `/health` answer requested before the last local change (`epoch`) is ignored.
//
// Pure, with storage and clock injected, so jest drives it (apps/mobile/CLAUDE.md, "Only pure
// logic is tested").

export interface SettingState<T extends string> {
  value: T;
  pending: boolean;
  /** When this value was chosen, epoch ms; 0 = not known (loses to any stamped change). */
  changedAt: number;
}

export interface SettingSendOutcome<T extends string> {
  ok: boolean;
  stored?: { value: T; changedAt: number };
}

export interface SettingStorage {
  read(): Promise<string | null>;
  write(value: string): Promise<void>;
}

export interface SyncedSettingStore<T extends string> {
  get(): SettingState<T>;
  subscribe(listener: () => void): () => void;
  /** Resolves once the stored state was read, or after `READY_TIMEOUT_MS`. Never rejects. */
  ready(): Promise<void>;
  choose(value: T): void;
  epoch(): number;
  /** A `/health` answer's value and time. Resolves to the value to `PUT`, or null. */
  learn(fromDesktop: unknown, requestedAtEpoch: number, desktopChangedAt?: number, isCurrent?: () => boolean): Promise<T | null>;
  sent(value: T, outcome: SettingSendOutcome<T>): void;
}

export const SETTING_READY_TIMEOUT_MS = 1000;

function same<T extends string>(a: SettingState<T>, b: SettingState<T>): boolean {
  return a.value === b.value && a.pending === b.pending && a.changedAt === b.changedAt;
}

export function parseStoredSetting<T extends string>(raw: string | null, parse: (v: unknown) => T): SettingState<T> {
  const initial: SettingState<T> = { value: parse(undefined), pending: false, changedAt: 0 };
  if (!raw) return initial;
  try {
    const d = JSON.parse(raw) as Record<string, unknown> | null;
    if (typeof d !== 'object' || d === null) return initial;
    return {
      value: parse(d.value),
      pending: d.pending === true,
      changedAt: typeof d.changedAt === 'number' && d.changedAt > 0 ? d.changedAt : 0,
    };
  } catch {
    return initial;
  }
}

export function serialiseSetting<T extends string>(s: SettingState<T>): string {
  return JSON.stringify({ value: s.value, pending: s.pending, changedAt: s.changedAt });
}

export function chooseSetting<T extends string>(state: SettingState<T>, value: T, now: number): SettingState<T> {
  return state.value === value ? state : { value, pending: true, changedAt: now };
}

/** The transcription mode's `reconcile`, for any setting. */
export function reconcileSetting<T extends string>(
  local: SettingState<T>,
  fromDesktop: unknown,
  parse: (v: unknown) => T,
  desktopChangedAt?: number,
): { state: SettingState<T>; send: T | null } {
  if (fromDesktop === undefined || fromDesktop === null) {
    return { state: local, send: local.pending ? local.value : null };
  }
  const value = parse(fromDesktop);
  const desktopAt = typeof desktopChangedAt === 'number' && desktopChangedAt > 0 ? desktopChangedAt : 0;
  if (local.pending && local.changedAt >= desktopAt) return { state: local, send: local.value };
  const adopted: SettingState<T> =
    value === local.value
      ? { value, pending: false, changedAt: Math.max(local.changedAt, desktopAt) }
      : { value, pending: false, changedAt: desktopAt };
  return { state: same(local, adopted) ? local : adopted, send: null };
}

export function afterSettingSend<T extends string>(
  state: SettingState<T>,
  sent: T,
  outcome: SettingSendOutcome<T>,
): SettingState<T> {
  if (!outcome.ok || !state.pending || state.value !== sent) return state;
  const stored = outcome.stored;
  if (stored && stored.value !== sent) return { value: stored.value, pending: false, changedAt: stored.changedAt };
  return { value: state.value, pending: false, changedAt: stored?.changedAt ?? state.changedAt };
}

export function createSyncedSettingStore<T extends string>(
  parse: (v: unknown) => T,
  storage: SettingStorage,
  now: () => number = () => Date.now(),
): SyncedSettingStore<T> {
  let state: SettingState<T> = { value: parse(undefined), pending: false, changedAt: 0 };
  let epoch = 0;
  let changedBy: 'user' | 'desktop' | null = null;
  let hydration: Promise<void> | null = null;
  const listeners = new Set<() => void>();

  const set = (next: SettingState<T>, persist: boolean): void => {
    if (next === state) return;
    state = next;
    if (persist) void storage.write(serialiseSetting(next)).catch(() => {});
    listeners.forEach((listener) => {
      listener();
    });
  };

  const hydrate = (): Promise<void> => {
    hydration ??= storage
      .read()
      .then((raw) => {
        const stored = parseStoredSetting(raw, parse);
        if (changedBy === 'user') return;
        if (changedBy === 'desktop' && !stored.pending) return;
        set(same(stored, state) ? state : stored, false);
      })
      .catch(() => { hydration = null; });
    return hydration;
  };

  const ready = (): Promise<void> =>
    new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, SETTING_READY_TIMEOUT_MS);
      void hydrate().then(() => {
        clearTimeout(timer);
        resolve();
      });
    });

  return {
    get: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    ready,
    choose(value) {
      const next = chooseSetting(state, value, now());
      if (next === state) return;
      changedBy = 'user';
      epoch += 1;
      set(next, true);
    },
    epoch: () => epoch,
    async learn(fromDesktop, requestedAtEpoch, desktopChangedAt, isCurrent = () => true) {
      await ready();
      if (!isCurrent()) return null;
      const { state: next, send } = reconcileSetting(state, fromDesktop, parse, desktopChangedAt);
      if (send !== null) return send;
      if (requestedAtEpoch !== epoch) return null;
      if (next !== state) {
        changedBy ??= 'desktop';
        set(next, true);
      }
      return null;
    },
    sent(value, outcome) {
      const next = afterSettingSend(state, value, outcome);
      if (next === state) return;
      epoch += 1;
      set(next, true);
    },
  };
}
