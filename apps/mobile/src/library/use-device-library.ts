import { useEffect, useMemo, useSyncExternalStore } from 'react';
import { activeCloudCacheScope } from '../cloud/cloud-client';
import { DEFAULT_FRESH_TTL_MS, registerCloudScopeClearHandler } from '../cloud/cloud-persistent-cache';
import type { CatalogEpisode } from './catalog';
import type { LibraryPartition } from './library-user-state';
import { listDeviceEpisodes, onLibraryChanged, onLibraryPatched, peekCachedDeviceEpisodes } from './native-library';
import { sharedLibraryEpisode } from './shared-library-episode';

type LibrarySnapshot = {
  items: CatalogEpisode[];
  loading: boolean;
  refreshing: boolean;
  error: string;
};

type PartitionResource = {
  getSnapshot: () => LibrarySnapshot;
  getServerSnapshot: () => LibrarySnapshot;
  needsRefresh: () => boolean;
  syncFromCache: (markStale?: boolean) => void;
  subscribe: (listener: () => void) => () => void;
  refresh: () => Promise<void>;
  cancel: () => void;
};

function createDeviceLibraryResource(partition: LibraryPartition): PartitionResource {
  const initialItems = peekCachedDeviceEpisodes(partition);
  const initial: LibrarySnapshot = initialItems
    ? { items: initialItems, loading: false, refreshing: false, error: '' }
    : { items: [], loading: true, refreshing: false, error: '' };

  let snapshot = initial;
  const listeners = new Set<() => void>();
  let pending: Promise<void> | undefined;
  let controller: AbortController | undefined;
  let generation = 0;
  let loadedAt = 0;

  const publish = (patch: Partial<LibrarySnapshot>) => {
    snapshot = { ...snapshot, ...patch };
    listeners.forEach(listener => listener());
  };

  return {
    getSnapshot: () => snapshot,
    getServerSnapshot: () => initial,
    needsRefresh: () => loadedAt <= 0 || Date.now() - loadedAt >= DEFAULT_FRESH_TTL_MS,
    syncFromCache(markStale = false) {
      if (markStale) {
        loadedAt = 0;
      }
      const peeked = peekCachedDeviceEpisodes(partition);
      if (peeked) {
        peeked.forEach(sharedLibraryEpisode);
        publish({ items: peeked, loading: false });
      }
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    refresh() {
      if (pending) return pending;
      const version = ++generation;
      controller = new AbortController();
      const signal = controller.signal;
      publish({ refreshing: snapshot.items.length > 0, loading: snapshot.items.length === 0, error: '' });
      pending = Promise.resolve()
        .then(async () => {
          const episodes = await listDeviceEpisodes(signal, partition);
          episodes.forEach(sharedLibraryEpisode);
          return episodes;
        })
        .then(items => {
          if (version === generation && !signal.aborted) {
            loadedAt = Date.now();
            publish({ items, loading: false, refreshing: false, error: '' });
          }
        })
        .catch((error: unknown) => {
          if (version === generation && !signal.aborted) {
            publish({
              loading: false,
              refreshing: false,
              error: error instanceof Error ? error.message : '无法读取云端资料库，请重试。',
            });
          }
        })
        .finally(() => {
          if (version === generation) {
            pending = undefined;
          }
        });
      return pending;
    },
    cancel() {
      ++generation;
      controller?.abort();
      pending = undefined;
      if (snapshot.refreshing) {
        publish({ refreshing: false });
      }
    },
  };
}

const resources = new Map<string, PartitionResource>();

function clearDeviceLibraryStore(): void {
  for (const entry of resources.values()) {
    entry.cancel();
  }
  resources.clear();
}

registerCloudScopeClearHandler(clearDeviceLibraryStore);

onLibraryPatched(() => {
  const prefix = `${activeCloudCacheScope() ?? 'none'}::`;
  for (const [key, entry] of resources.entries()) {
    if (key.startsWith(prefix)) {
      entry.syncFromCache(false);
    }
  }
});

onLibraryChanged(() => {
  const prefix = `${activeCloudCacheScope() ?? 'none'}::`;
  for (const [key, entry] of resources.entries()) {
    if (key.startsWith(prefix)) {
      entry.syncFromCache(true);
    }
  }
});

function scopedPartitionKey(state: string): string {
  return `${activeCloudCacheScope() ?? 'none'}::${state}`;
}

function getPartitionResource(state: string): PartitionResource {
  const key = scopedPartitionKey(state);
  let entry = resources.get(key);
  if (!entry) {
    entry = createDeviceLibraryResource(state as LibraryPartition);
    resources.set(key, entry);
  }
  return entry;
}

/** Web `useLibraryEpisodes` on iOS with account-scoped RAM + persistent SWR hydration (`0ms` cold reopen). */
function useLibraryEpisodesHook(state: string) {
  const scope = activeCloudCacheScope() ?? 'none';
  const resource = useMemo(() => getPartitionResource(state), [scope, state]);
  const snapshot = useSyncExternalStore(resource.subscribe, resource.getSnapshot, resource.getServerSnapshot);

  useEffect(() => {
    if (resource.needsRefresh()) {
      void resource.refresh();
    }
    return () => {
      resource.cancel();
    };
  }, [resource]);

  function refresh() {
    const prefix = `${scope}::`;
    for (const [key, entry] of Array.from(resources.entries())) {
      if (key.startsWith(prefix) && entry !== resource) {
        entry.cancel();
        resources.delete(key);
      }
    }
    return resource.refresh();
  }

  return { ...snapshot, refresh };
}

export const useDeviceLibraryEpisodes = Object.assign(useLibraryEpisodesHook, {
  warm(state: string) {
    const resource = getPartitionResource(state);
    if (resource.needsRefresh()) {
      void resource.refresh();
    }
  },
  clear: clearDeviceLibraryStore,
});
