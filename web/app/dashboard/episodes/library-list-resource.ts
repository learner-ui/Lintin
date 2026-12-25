type Snapshot<T> = { items: T[]; loading: boolean; refreshing: boolean; error: string };
type Request<T> = (path: string, init: RequestInit) => Promise<T[]>;

/** One partition's read-only list lifecycle; no RSS jobs or speculative polling. The item type is the platform's row. */
export function createLibraryListResource<T>(path: string, request: Request<T>) {
  let snapshot: Snapshot<T> = { items: [], loading: true, refreshing: false, error: "" };
  const initial = snapshot;
  const listeners = new Set<() => void>();
  let pending: Promise<void> | undefined;
  let controller: AbortController | undefined;
  let generation = 0;
  let stale = true;
  const publish = (patch: Partial<Snapshot<T>>) => {
    snapshot = { ...snapshot, ...patch };
    listeners.forEach(listener => listener());
  };
  return {
    getSnapshot: () => snapshot,
    getServerSnapshot: () => initial,
    needsRefresh: () => stale,
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    refresh() {
      if (pending) return pending;
      const version = ++generation;
      stale = true;
      controller = new AbortController();
      const signal = controller.signal;
      publish({ refreshing: true, error: "" });
      pending = Promise.resolve().then(() => request(path, { signal })).then(items => {
        if (version === generation) { stale = false; publish({ items }); }
      }).catch((error: unknown) => {
        if (version === generation && !signal.aborted) publish({ error: error instanceof Error ? error.message : "Could not refresh episodes" });
      }).finally(() => {
        if (version !== generation) return;
        pending = undefined;
        publish({ loading: false, refreshing: false });
      });
      return pending;
    },
    cancel() {
      stale = true;
      ++generation;
      controller?.abort();
      pending = undefined;
    },
  };
}
