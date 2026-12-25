export type DiscoverySnapshot<T> = { data: T | undefined; loading: boolean; refreshing: boolean; error: string };
export type DiscoveryLoader<T> = (signal: AbortSignal, previous: T | undefined) => Promise<T>;
export type DiscoveryResourceOptions = { staleMs?: number; now?: () => number };

export const DEFAULT_DISCOVERY_STALE_MS = 45_000;

/** A read-only display snapshot. Returning to a route never clears usable data. */
export function createDiscoveryResource<T>(load: DiscoveryLoader<T>, options?: DiscoveryResourceOptions) {
  const staleMs = options?.staleMs ?? 0;
  const now = options?.now ?? Date.now;
  const initial: DiscoverySnapshot<T> = { data: undefined, loading: true, refreshing: false, error: "" };
  let snapshot = initial;
  let pending: Promise<void> | undefined;
  let controller: AbortController | undefined;
  let generation = 0;
  let consumers = 0;
  let loadedAt = 0;
  const listeners = new Set<() => void>();
  const publish = (next: DiscoverySnapshot<T>) => {
    snapshot = next;
    listeners.forEach(listener => listener());
  };
  const refresh = () => {
    if (pending) return pending;
    const version = ++generation;
    controller = new AbortController();
    const signal = controller.signal;
    publish({ ...snapshot, refreshing: true, error: "" });
    pending = Promise.resolve().then(() => load(signal, snapshot.data)).then(data => {
      if (version === generation && !signal.aborted) {
        loadedAt = now();
        publish({ data, loading: false, refreshing: false, error: "" });
      }
    }).catch((error: unknown) => {
      if (version === generation && !signal.aborted) publish({
        data: snapshot.data, loading: false, refreshing: false,
        error: error instanceof Error ? error.message : "Could not load content",
      });
    }).finally(() => { if (version === generation) pending = undefined; });
    return pending;
  };
  return {
    getSnapshot: () => snapshot,
    getServerSnapshot: () => initial,
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    refresh,
    invalidate() {
      loadedAt = 0;
      if (consumers > 0) void refresh();
    },
    warm() {
      const isFresh = staleMs > 0
        && snapshot.data !== undefined
        && !snapshot.error
        && loadedAt > 0
        && now() - loadedAt < staleMs;
      if (!isFresh && !pending) void refresh();
    },
    update(updater: (data: T) => T) {
      if (snapshot.data === undefined) return;
      // A confirmed user mutation supersedes any earlier GET response.
      ++generation;
      controller?.abort();
      pending = undefined;
      loadedAt = now();
      publish({ data: updater(snapshot.data), loading: false, refreshing: false, error: "" });
    },
    acquire() {
      consumers += 1;
      const isFresh = staleMs > 0
        && snapshot.data !== undefined
        && !snapshot.error
        && loadedAt > 0
        && now() - loadedAt < staleMs;
      if (!isFresh) void refresh();
      let released = false;
      return () => {
        if (released) return;
        released = true;
        consumers -= 1;
        if (!consumers) {
          ++generation;
          controller?.abort();
          pending = undefined;
          publish({ ...snapshot, refreshing: false });
        }
      };
    },
    isActive: () => consumers > 0,
  };
}

/** Bounded tab-local cache; it stores no credentials and never replaces API freshness. */
export function createDiscoveryCache(
  maxEntries = 24,
  ttlMs = 5 * 60_000,
  now = Date.now,
  staleMs = DEFAULT_DISCOVERY_STALE_MS,
) {
  const effectiveStaleMs = Math.min(staleMs, ttlMs);
  const entries = new Map<string, { resource: ReturnType<typeof createDiscoveryResource<unknown>>; touched: number }>();
  return {
    get<T>(key: string, load: DiscoveryLoader<T>) {
      for (const [entryKey, entry] of entries) {
        if (!entry.resource.isActive() && now() - entry.touched >= ttlMs) entries.delete(entryKey);
      }
      let entry = entries.get(key);
      if (!entry) {
        entry = {
          resource: createDiscoveryResource(load as DiscoveryLoader<unknown>, { staleMs: effectiveStaleMs, now }),
          touched: now(),
        };
      }
      entry.touched = now();
      entries.delete(key);
      entries.set(key, entry);
      for (const [entryKey, candidate] of entries) {
        if (entries.size <= maxEntries) break;
        if (entryKey !== key && !candidate.resource.isActive()) entries.delete(entryKey);
      }
      return entry.resource as ReturnType<typeof createDiscoveryResource<T>>;
    },
    invalidate(prefix?: string) {
      for (const [entryKey, entry] of entries) {
        if (!prefix || entryKey.startsWith(prefix)) entry.resource.invalidate();
      }
    },
  };
}
