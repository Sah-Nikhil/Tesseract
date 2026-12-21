import { SETTING_READY_TIMEOUT_MS, type SettingStorage } from './synced-setting';

interface LocalSetting<Value, State> {
  get(): State;
  subscribe(listener: () => void): () => void;
  ready(): Promise<void>;
  choose(value: Value): void;
}

export interface VaultSettingContext {
  get(): string | null | undefined;
  ready(): Promise<void>;
  scopeForChoice(): Promise<string | null>;
  subscribe(listener: () => void): () => void;
}

function localOnly(raw: string | null): string | null {
  if (raw === null) return null;
  try {
    const stored: unknown = JSON.parse(raw);
    return stored && typeof stored === 'object' ? JSON.stringify({ ...stored, pending: false }) : null;
  } catch {
    return null;
  }
}

/** A record under the old key is a local preference with no known Vault owner. */
export function createVaultSettingStore<Value, State, Store extends LocalSetting<Value, State>>(
  create: (storage: SettingStorage) => Store,
  storage: { read(key: string): Promise<string | null>; write(key: string, value: string): Promise<void> },
  key: string,
  context: VaultSettingContext,
) {
  type ScopedStore = Store & { isHydrated(): boolean };
  const stores = new Map<string | null, ScopedStore>();
  const listeners = new Set<() => void>();
  const notify = () => listeners.forEach((listener) => listener());

  let unsubscribe: (() => void) | undefined;

  const forScope = (scope: string | null): ScopedStore => {
    const existing = stores.get(scope);
    if (existing) return existing;

    const recordKey = scope === null ? key : `${key}.vault.${scope}`;
    let writes = Promise.resolve();
    let hydrated = false;
    const store = Object.assign(create({
      read: async () => {
        const owned = await storage.read(recordKey);
        const raw = scope === null ? localOnly(owned) : owned ?? localOnly(await storage.read(key));
        hydrated = true;
        return raw;
      },
      write: (value) => {
        const record = scope === null ? localOnly(value) : value;
        if (record === null) return Promise.resolve();
        writes = writes.catch(() => {}).then(() => storage.write(recordKey, record));
        return writes;
      },
    }), { isHydrated: () => hydrated });
    store.subscribe(() => {
      if ((context.get() ?? null) === scope) notify();
    });
    stores.set(scope, store);
    return store;
  };

  const current = () => forScope(context.get() ?? null);
  const ready = () => new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, SETTING_READY_TIMEOUT_MS);
    void context.ready().then(() => current().ready()).finally(() => {
      clearTimeout(timer);
      resolve();
    });
  });

  return {
    forScope,
    get: () => current().get(),
    ready,
    async choose(value: Value) {
      const scope = context.get();
      forScope(scope === undefined ? await context.scopeForChoice() : scope).choose(value);
    },
    subscribe(listener: () => void) {
      unsubscribe ??= context.subscribe(() => {
        void current().ready();
        notify();
      });
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
        if (listeners.size > 0) return;
        unsubscribe?.();
        unsubscribe = undefined;
      };
    },
  };
}