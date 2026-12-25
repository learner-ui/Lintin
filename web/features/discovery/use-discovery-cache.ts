"use client";

import { useEffect, useMemo, useSyncExternalStore } from "react";
import { createDiscoveryCache, type DiscoveryLoader } from "./discovery-resource";

const cache = createDiscoveryCache();

// Transport-free: Web passes an HTTP loader, iOS a native one. URL queries/IDs are part of the cache key.
// A loader must have stable identity.
export function useDiscoveryResource<T>(key: string, loader: DiscoveryLoader<T>, enabled = true) {
  const resource = useMemo(() => cache.get(key, loader), [key, loader]);
  const snapshot = useSyncExternalStore(resource.subscribe, resource.getSnapshot, resource.getServerSnapshot);
  useEffect(() => (enabled ? resource.acquire() : undefined), [enabled, resource]);
  return { ...snapshot, retry: resource.refresh, update: resource.update };
}

export function warmDiscoveryResource<T>(key: string, loader: DiscoveryLoader<T>) {
  cache.get(key, loader).warm();
}

export function invalidateDiscoveryCache(prefix?: string) {
  cache.invalidate(prefix);
}
