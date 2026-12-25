export type StorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem' | 'key' | 'length'>;

const CACHE_PREFIX = 'lintin:mobile:cloud-cache:v1:';
const INDEX_KEY = `${CACHE_PREFIX}__index__`;
const ACTIVE_SCOPE_KEY = `${CACHE_PREFIX}__active_scope__`;
const SCHEMA_VERSION = 1;

export const DEFAULT_FRESH_TTL_MS = 180_000;
export const DEFAULT_STALE_MAX_AGE_MS = 7 * 24 * 60 * 60_000;
export const DEFAULT_MAX_TOTAL_CHARS = 1_800_000;
export const DEFAULT_MAX_ENTRY_CHARS = 240_000;

type PersistedEnvelope<V> = {
  v: number;
  scope: string;
  savedAt: number;
  data: V;
};

type IndexRecord = {
  storageKey: string;
  scope: string;
  namespace: string;
  chars: number;
  touchedAt: number;
};

type PersistedIndex = {
  v: number;
  entries: IndexRecord[];
};

const scopeClearHandlers = new Set<() => void>();

export function registerCloudScopeClearHandler(handler: () => void): () => void {
  scopeClearHandlers.add(handler);
  return () => {
    scopeClearHandlers.delete(handler);
  };
}

function defaultStorage(): StorageLike | null {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage;
    }
  } catch {
    return null;
  }
  return null;
}

export function isValidCloudCacheScope(scope: string | null | undefined): scope is string {
  return typeof scope === 'string'
    && scope.trim().length > 0
    && scope !== 'none'
    && scope !== 'unauthenticated'
    && scope !== 'local';
}

function makeStorageKey(scope: string, namespace: string, key: string): string {
  return `${CACHE_PREFIX}entry:${encodeURIComponent(scope)}:${encodeURIComponent(namespace)}:${encodeURIComponent(key)}`;
}

export function createPersistentCacheDriver(options: {
  storage?: () => StorageLike | null;
  maxTotalChars?: number;
  now?: () => number;
} = {}) {
  const resolveStorage = options.storage ?? defaultStorage;
  const maxTotalChars = options.maxTotalChars ?? DEFAULT_MAX_TOTAL_CHARS;
  const now = options.now ?? Date.now;

  let cachedIndexStore: StorageLike | null = null;
  let cachedIndexEntries: IndexRecord[] | null = null;

  function readIndex(store: StorageLike): IndexRecord[] {
    if (cachedIndexStore === store && cachedIndexEntries !== null) {
      return cachedIndexEntries;
    }
    try {
      const raw = store.getItem(INDEX_KEY);
      if (!raw) {
        cachedIndexStore = store;
        cachedIndexEntries = [];
        return [];
      }
      const parsed = JSON.parse(raw) as Partial<PersistedIndex> | null;
      if (!parsed || parsed.v !== SCHEMA_VERSION || !Array.isArray(parsed.entries)) {
        cachedIndexStore = store;
        cachedIndexEntries = [];
        return [];
      }
      const filtered = parsed.entries.filter(item => (
        item
        && typeof item.storageKey === 'string'
        && item.storageKey.startsWith(`${CACHE_PREFIX}entry:`)
        && typeof item.scope === 'string'
        && typeof item.namespace === 'string'
        && typeof item.chars === 'number'
        && Number.isFinite(item.chars)
        && item.chars >= 0
        && typeof item.touchedAt === 'number'
        && Number.isFinite(item.touchedAt)
      ));
      cachedIndexStore = store;
      cachedIndexEntries = filtered;
      return filtered;
    } catch {
      cachedIndexStore = store;
      cachedIndexEntries = [];
      return [];
    }
  }

  function writeIndex(store: StorageLike, entries: IndexRecord[]): boolean {
    try {
      const payload: PersistedIndex = { v: SCHEMA_VERSION, entries };
      store.setItem(INDEX_KEY, JSON.stringify(payload));
      cachedIndexStore = store;
      cachedIndexEntries = entries;
      return true;
    } catch {
      cachedIndexEntries = null;
      return false;
    }
  }

  function invalidateIndexMemory(): void {
    cachedIndexStore = null;
    cachedIndexEntries = null;
  }

  function removeRawKey(store: StorageLike, key: string): void {
    try {
      store.removeItem(key);
    } catch {
      // Ignore storage removal errors in restricted WebView states.
    }
  }

  function collectPrefixedKeys(store: StorageLike): string[] {
    const keys: string[] = [];
    try {
      for (let i = 0; i < store.length; i += 1) {
        const candidate = store.key(i);
        if (candidate && candidate.startsWith(CACHE_PREFIX)) {
          keys.push(candidate);
        }
      }
    } catch {
      // Ignore key enumeration errors.
    }
    return keys;
  }

  function wipeAllStorage(): void {
    invalidateIndexMemory();
    const store = resolveStorage();
    if (!store) return;
    const keys = collectPrefixedKeys(store);
    for (const key of keys) {
      removeRawKey(store, key);
    }
    removeRawKey(store, INDEX_KEY);
    removeRawKey(store, ACTIVE_SCOPE_KEY);
    cachedIndexStore = store;
    cachedIndexEntries = [];
  }

  function wipeScopeStorage(targetScope: string): void {
    const store = resolveStorage();
    if (!store) return;
    const prefix = `${CACHE_PREFIX}entry:${encodeURIComponent(targetScope)}:`;
    for (const key of collectPrefixedKeys(store)) {
      if (key.startsWith(prefix)) {
        removeRawKey(store, key);
      }
    }
    const remaining = readIndex(store).filter(entry => entry.scope !== targetScope);
    writeIndex(store, remaining);
  }

  function syncScope(nextScope: string | null): void {
    const store = resolveStorage();
    if (!isValidCloudCacheScope(nextScope)) {
      wipeAllStorage();
      scopeClearHandlers.forEach(handler => handler());
      return;
    }
    if (!store) return;
    let previousScope: string | null = null;
    try {
      previousScope = store.getItem(ACTIVE_SCOPE_KEY);
    } catch {
      previousScope = null;
    }
    if (previousScope && previousScope !== nextScope) {
      wipeAllStorage();
      scopeClearHandlers.forEach(handler => handler());
    }
    try {
      store.setItem(ACTIVE_SCOPE_KEY, nextScope);
    } catch {
      // Ignore write failures when private browsing / quota blocks storage.
    }
  }

  function read<V>(input: {
    scope: string | null;
    namespace: string;
    key: string;
    maxAgeMs?: number;
  }): { data: V; savedAt: number } | null {
    if (!isValidCloudCacheScope(input.scope)) return null;
    const store = resolveStorage();
    if (!store) return null;
    const storageKey = makeStorageKey(input.scope, input.namespace, input.key);
    let raw: string | null = null;
    try {
      raw = store.getItem(storageKey);
    } catch {
      return null;
    }
    if (!raw) return null;
    try {
      const parsed = JSON.parse(raw) as Partial<PersistedEnvelope<V>> | null;
      if (
        !parsed
        || parsed.v !== SCHEMA_VERSION
        || parsed.scope !== input.scope
        || typeof parsed.savedAt !== 'number'
        || !Number.isFinite(parsed.savedAt)
        || !('data' in parsed)
      ) {
        removeRawKey(store, storageKey);
        return null;
      }
      const maxAgeMs = input.maxAgeMs ?? DEFAULT_STALE_MAX_AGE_MS;
      if (now() - parsed.savedAt > maxAgeMs) {
        removeRawKey(store, storageKey);
        return null;
      }
      return { data: parsed.data as V, savedAt: parsed.savedAt };
    } catch {
      removeRawKey(store, storageKey);
      return null;
    }
  }

  function write<V>(input: {
    scope: string | null;
    namespace: string;
    key: string;
    data: V;
    savedAt?: number;
    maxNamespaceEntries?: number;
    maxEntryChars?: number;
  }): boolean {
    if (!isValidCloudCacheScope(input.scope)) return false;
    const store = resolveStorage();
    if (!store) return false;

    const timestamp = input.savedAt ?? now();
    const maxEntryChars = input.maxEntryChars ?? DEFAULT_MAX_ENTRY_CHARS;
    const envelope: PersistedEnvelope<V> = {
      v: SCHEMA_VERSION,
      scope: input.scope,
      savedAt: timestamp,
      data: input.data,
    };

    let serialized: string;
    try {
      serialized = JSON.stringify(envelope);
    } catch {
      return false;
    }

    if (serialized.length > maxEntryChars || serialized.length > maxTotalChars) {
      return false;
    }

    const storageKey = makeStorageKey(input.scope, input.namespace, input.key);
    let entries = readIndex(store).filter(item => item.storageKey !== storageKey);

    // Enforce per-namespace LRU entry cap before inserting.
    const nsCap = input.maxNamespaceEntries;
    if (nsCap !== undefined && nsCap > 0) {
      const nsEntries = entries
        .filter(item => item.scope === input.scope && item.namespace === input.namespace)
        .sort((a, b) => a.touchedAt - b.touchedAt);
      const excess = nsEntries.length - (nsCap - 1);
      if (excess > 0) {
        const evictedKeys = new Set(nsEntries.slice(0, excess).map(item => item.storageKey));
        for (const key of evictedKeys) removeRawKey(store, key);
        entries = entries.filter(item => !evictedKeys.has(item.storageKey));
      }
    }

    // Enforce global serialized character budget across all namespaces.
    entries.sort((a, b) => a.touchedAt - b.touchedAt);
    let totalChars = entries.reduce((sum, item) => sum + item.chars, 0);
    while (entries.length > 0 && totalChars + serialized.length > maxTotalChars) {
      const oldest = entries.shift()!;
      totalChars -= oldest.chars;
      removeRawKey(store, oldest.storageKey);
    }

    const commitWrite = (): boolean => {
      const nextEntries = [
        ...entries,
        {
          storageKey,
          scope: input.scope!,
          namespace: input.namespace,
          chars: serialized.length,
          touchedAt: timestamp,
        },
      ];
      try {
        store.setItem(storageKey, serialized);
        if (writeIndex(store, nextEntries)) {
          entries = nextEntries;
          return true;
        }
      } catch {
        // Tight quota: temporarily clear __index__ headroom before writing entry + updated __index__.
      }
      try {
        removeRawKey(store, INDEX_KEY);
        invalidateIndexMemory();
        store.setItem(storageKey, serialized);
        if (!writeIndex(store, nextEntries)) {
          removeRawKey(store, storageKey);
          writeIndex(store, entries);
          return false;
        }
        entries = nextEntries;
        return true;
      } catch {
        removeRawKey(store, storageKey);
        writeIndex(store, entries);
        return false;
      }
    };

    if (commitWrite()) return true;

    // QuotaExceededError fallback: sweep any unindexed entry keys, evict oldest half, and retry.
    const indexedSet = new Set(entries.map(item => item.storageKey));
    for (const key of collectPrefixedKeys(store)) {
      if (key.startsWith(`${CACHE_PREFIX}entry:`) && !indexedSet.has(key)) {
        removeRawKey(store, key);
      }
    }
    while (entries.length > 0) {
      const evictCount = Math.max(1, Math.ceil(entries.length / 2));
      for (let i = 0; i < evictCount && entries.length > 0; i += 1) {
        const oldest = entries.shift()!;
        removeRawKey(store, oldest.storageKey);
      }
      if (commitWrite()) return true;
    }
    return commitWrite();
  }

  function remove(input: { scope: string | null; namespace: string; key: string }): void {
    if (!isValidCloudCacheScope(input.scope)) return;
    const store = resolveStorage();
    if (!store) return;
    const storageKey = makeStorageKey(input.scope, input.namespace, input.key);
    removeRawKey(store, storageKey);
    const next = readIndex(store).filter(item => item.storageKey !== storageKey);
    writeIndex(store, next);
  }

  function removePrefix(input: { scope: string | null; namespace: string; keyPrefix: string }): void {
    if (!isValidCloudCacheScope(input.scope)) return;
    const store = resolveStorage();
    if (!store) return;
    const prefix = `${CACHE_PREFIX}entry:${encodeURIComponent(input.scope)}:${encodeURIComponent(input.namespace)}:${encodeURIComponent(input.keyPrefix)}`;
    const removed = new Set<string>();
    for (const key of collectPrefixedKeys(store)) {
      if (key.startsWith(prefix)) {
        removeRawKey(store, key);
        removed.add(key);
      }
    }
    if (removed.size > 0) {
      const next = readIndex(store).filter(item => !removed.has(item.storageKey));
      writeIndex(store, next);
    }
  }

  function clearNamespace(input: { scope: string | null; namespace: string }): void {
    if (!isValidCloudCacheScope(input.scope)) return;
    const store = resolveStorage();
    if (!store) return;
    const prefix = `${CACHE_PREFIX}entry:${encodeURIComponent(input.scope)}:${encodeURIComponent(input.namespace)}:`;
    for (const key of collectPrefixedKeys(store)) {
      if (key.startsWith(prefix)) removeRawKey(store, key);
    }
    const next = readIndex(store).filter(
      item => !(item.scope === input.scope && item.namespace === input.namespace),
    );
    writeIndex(store, next);
  }

  return {
    read,
    write,
    remove,
    removePrefix,
    clearNamespace,
    syncScope,
    wipeScopeStorage,
    wipeAllStorage,
  };
}

export const defaultPersistentCache = createPersistentCacheDriver();

export function syncCloudPersistentScope(scope: string | null): void {
  defaultPersistentCache.syncScope(scope);
}

export function wipeCloudPersistentCache(): void {
  defaultPersistentCache.wipeAllStorage();
  scopeClearHandlers.forEach(handler => handler());
}

function abortError(): DOMException {
  return new DOMException('Cancelled', 'AbortError');
}

export function racePromiseWithAbort<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(abortError());
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(abortError());
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      value => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      error => {
        signal.removeEventListener('abort', onAbort);
        reject(error);
      },
    );
  });
}

type MemoryEntry<V> = {
  scope: string;
  value: V;
  freshUntil: number;
  staleUntil: number;
  stale: boolean;
};

export type CloudSwrStoreOptions<V, P = V> = {
  namespace: string;
  readScope: () => string | null;
  fetcher: (key: string) => Promise<V>;
  persistent?: ReturnType<typeof createPersistentCacheDriver>;
  now?: () => number;
  freshTtlMs?: number;
  staleMaxAgeMs?: number;
  maxMemoryEntries?: number;
  maxPersistentEntries?: number;
  maxEntryChars?: number;
  serializeForStorage?: (value: V) => P | null;
  deserializeFromStorage?: (persisted: P) => V | null;
  hasChanged?: (prev: V, next: V) => boolean;
  onBackgroundUpdate?: (key: string, next: V, prev: V) => void;
};

export function createCloudSwrStore<V, P = V>(options: CloudSwrStoreOptions<V, P>) {
  const persistent = options.persistent ?? defaultPersistentCache;
  const now = options.now ?? Date.now;
  const freshTtlMs = options.freshTtlMs ?? DEFAULT_FRESH_TTL_MS;
  const staleMaxAgeMs = options.staleMaxAgeMs ?? DEFAULT_STALE_MAX_AGE_MS;
  const maxMemoryEntries = options.maxMemoryEntries ?? 32;
  const maxPersistentEntries = options.maxPersistentEntries ?? 20;
  const maxEntryChars = options.maxEntryChars ?? DEFAULT_MAX_ENTRY_CHARS;
  const toStorage = options.serializeForStorage ?? ((value: V) => value as unknown as P);
  const fromStorage = options.deserializeFromStorage ?? ((persisted: P) => persisted as unknown as V);
  const hasChanged = options.hasChanged ?? ((prev: V, next: V) => {
    try {
      return JSON.stringify(prev) !== JSON.stringify(next);
    } catch {
      return prev !== next;
    }
  });

  const memory = new Map<string, MemoryEntry<V>>();
  const inFlight = new Map<string, Promise<V>>();
  const keyEpochs = new Map<string, number>();
  let storeEpoch = 0;

  function activeScope(): string {
    return options.readScope() ?? 'none';
  }

  function scopedKey(scope: string, key: string): string {
    return `${scope}::${key}`;
  }

  function bumpEpoch(fullKey?: string): void {
    if (fullKey) {
      keyEpochs.set(fullKey, (keyEpochs.get(fullKey) ?? 0) + 1);
    } else {
      storeEpoch += 1;
      keyEpochs.clear();
    }
  }

  function touchMemory(fullKey: string, entry: MemoryEntry<V>): void {
    memory.delete(fullKey);
    memory.set(fullKey, entry);
    while (memory.size > maxMemoryEntries) {
      const oldest = memory.keys().next().value;
      if (oldest === undefined) break;
      memory.delete(oldest);
    }
  }

  function persistValue(scope: string, key: string, value: V, savedAt: number): void {
    if (!isValidCloudCacheScope(scope)) return;
    const payload = toStorage(value);
    if (payload === null) return;
    persistent.write({
      scope,
      namespace: options.namespace,
      key,
      data: payload,
      savedAt,
      maxNamespaceEntries: maxPersistentEntries,
      maxEntryChars,
    });
  }

  function hydrateFromStorage(scope: string, key: string): MemoryEntry<V> | null {
    if (!isValidCloudCacheScope(scope)) return null;
    const stored = persistent.read<P>({
      scope,
      namespace: options.namespace,
      key,
      maxAgeMs: staleMaxAgeMs,
    });
    if (!stored) return null;
    const restored = fromStorage(stored.data);
    if (restored === null) return null;
    const entry: MemoryEntry<V> = {
      scope,
      value: restored,
      // Cold-hydrated entries return immediately (0ms) and revalidate silently in background.
      freshUntil: 0,
      staleUntil: stored.savedAt + staleMaxAgeMs,
      stale: true,
    };
    touchMemory(scopedKey(scope, key), entry);
    return entry;
  }

  function peekEntry(scope: string, key: string): MemoryEntry<V> | null {
    const fullKey = scopedKey(scope, key);
    const hit = memory.get(fullKey);
    const timestamp = now();
    if (hit && hit.scope === scope) {
      if (timestamp < hit.staleUntil) {
        return hit;
      }
      memory.delete(fullKey);
    }
    return hydrateFromStorage(scope, key);
  }

  function startFetch(scope: string, key: string, previousValue?: V): Promise<V> {
    const fullKey = scopedKey(scope, key);
    const existing = inFlight.get(fullKey);
    if (existing) return existing;

    const capturedStoreEpoch = storeEpoch;
    const capturedKeyEpoch = keyEpochs.get(fullKey) ?? 0;

    const pending = options.fetcher(key)
      .then(value => {
        const unchangedEpoch = storeEpoch === capturedStoreEpoch && (keyEpochs.get(fullKey) ?? 0) === capturedKeyEpoch;
        if (unchangedEpoch && activeScope() === scope) {
          const timestamp = now();
          touchMemory(fullKey, {
            scope,
            value,
            freshUntil: timestamp + freshTtlMs,
            staleUntil: timestamp + staleMaxAgeMs,
            stale: false,
          });
          persistValue(scope, key, value, timestamp);
          if (previousValue !== undefined && options.onBackgroundUpdate && hasChanged(previousValue, value)) {
            options.onBackgroundUpdate(key, value, previousValue);
          }
        }
        return value;
      })
      .finally(() => {
        if (inFlight.get(fullKey) === pending) {
          inFlight.delete(fullKey);
        }
      });

    inFlight.set(fullKey, pending);
    return pending;
  }

  function peek(key: string): V | undefined {
    const scope = activeScope();
    return peekEntry(scope, key)?.value;
  }

  async function read(
    key: string,
    readOptions?: { signal?: AbortSignal; force?: boolean },
  ): Promise<V> {
    if (readOptions?.signal?.aborted) throw abortError();
    const scope = activeScope();
    const fullKey = scopedKey(scope, key);

    if (readOptions?.force) {
      memory.delete(fullKey);
      persistent.remove({ scope, namespace: options.namespace, key });
      return await racePromiseWithAbort(startFetch(scope, key), readOptions.signal);
    }

    const entry = peekEntry(scope, key);
    if (entry) {
      const isFresh = !entry.stale && now() < entry.freshUntil;
      if (isFresh) {
        return entry.value;
      }
      void startFetch(scope, key, entry.value).catch(() => {});
      return entry.value;
    }

    return await racePromiseWithAbort(startFetch(scope, key), readOptions?.signal);
  }

  function warm(key: string): void {
    const scope = activeScope();
    if (!isValidCloudCacheScope(scope)) return;
    const entry = peekEntry(scope, key);
    if (entry && !entry.stale && now() < entry.freshUntil) return;
    void startFetch(scope, key, entry?.value).catch(() => {});
  }

  function write(key: string, value: V, writeOptions?: { markStale?: boolean }): void {
    const scope = activeScope();
    const fullKey = scopedKey(scope, key);
    bumpEpoch(fullKey);
    inFlight.delete(fullKey);
    const timestamp = now();
    const stale = Boolean(writeOptions?.markStale);
    touchMemory(fullKey, {
      scope,
      value,
      freshUntil: stale ? 0 : timestamp + freshTtlMs,
      staleUntil: timestamp + staleMaxAgeMs,
      stale,
    });
    persistValue(scope, key, value, timestamp);
  }

  function patch(key: string, updater: (current: V) => V, patchOptions?: { markStale?: boolean }): boolean {
    const scope = activeScope();
    const entry = peekEntry(scope, key);
    if (!entry) return false;
    const next = updater(entry.value);
    write(key, next, patchOptions);
    return true;
  }

  function patchAll(updater: (key: string, current: V) => V | undefined, patchOptions?: { markStale?: boolean }): void {
    const scope = activeScope();
    const prefix = `${scope}::`;
    for (const [fullKey, entry] of Array.from(memory.entries())) {
      if (!fullKey.startsWith(prefix)) continue;
      const rawKey = fullKey.slice(prefix.length);
      const next = updater(rawKey, entry.value);
      if (next !== undefined) {
        write(rawKey, next, patchOptions);
      }
    }
  }

  function markStale(key?: string): void {
    const scope = activeScope();
    if (key !== undefined) {
      const fullKey = scopedKey(scope, key);
      const entry = memory.get(fullKey);
      if (entry) {
        entry.stale = true;
        entry.freshUntil = 0;
      }
      return;
    }
    const prefix = `${scope}::`;
    for (const [fullKey, entry] of memory.entries()) {
      if (fullKey.startsWith(prefix)) {
        entry.stale = true;
        entry.freshUntil = 0;
      }
    }
  }

  function invalidate(key: string): void {
    const scope = activeScope();
    const fullKey = scopedKey(scope, key);
    bumpEpoch(fullKey);
    inFlight.delete(fullKey);
    memory.delete(fullKey);
    persistent.remove({ scope, namespace: options.namespace, key });
  }

  function invalidatePrefix(keyPrefix: string): void {
    const scope = activeScope();
    const prefix = `${scope}::${keyPrefix}`;
    for (const fullKey of Array.from(memory.keys())) {
      if (fullKey.startsWith(prefix)) {
        bumpEpoch(fullKey);
        inFlight.delete(fullKey);
        memory.delete(fullKey);
      }
    }
    for (const fullKey of Array.from(inFlight.keys())) {
      if (fullKey.startsWith(prefix)) {
        bumpEpoch(fullKey);
        inFlight.delete(fullKey);
      }
    }
    persistent.removePrefix({ scope, namespace: options.namespace, keyPrefix });
  }

  function clear(clearOptions?: { memoryOnly?: boolean }): void {
    const scope = activeScope();
    bumpEpoch();
    inFlight.clear();
    memory.clear();
    if (!clearOptions?.memoryOnly && isValidCloudCacheScope(scope)) {
      persistent.clearNamespace({ scope, namespace: options.namespace });
    }
  }

  return {
    peek,
    read,
    warm,
    write,
    patch,
    patchAll,
    markStale,
    invalidate,
    invalidatePrefix,
    clear,
  };
}
