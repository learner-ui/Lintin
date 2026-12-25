import { useEffect, useMemo, useSyncExternalStore } from "react";
import { createLibraryListResource } from "./library-list-resource";

type Resource<T> = ReturnType<typeof createLibraryListResource<T>>;

/** The Library partitions' list store: tab-local only, revalidated on every route return, a partition switch shows
 * its last list while it re-reads. The platform supplies the read (Web `/api/episodes`, iOS the native library). */
export function createLibraryEpisodesStore<T>(path: (state: string) => string, request: (path: string, init: RequestInit) => Promise<T[]>) {
  const resources = new Map<string, Resource<T>>();
  let expiration: ReturnType<typeof setTimeout> | undefined;
  function getResource(state: string) {
    let entry = resources.get(state);
    if (!entry) {
      entry = createLibraryListResource<T>(path(state), request);
      resources.set(state, entry);
    }
    return entry;
  }
  function useLibraryEpisodes(state: string) {
    const resource = useMemo(() => getResource(state), [state]);
    const snapshot = useSyncExternalStore(resource.subscribe, resource.getSnapshot, resource.getServerSnapshot);
    useEffect(() => {
      clearTimeout(expiration);
      if (resource.needsRefresh()) void resource.refresh();
      return () => {
        resource.cancel();
        expiration = setTimeout(() => resources.clear(), 5 * 60_000);
      };
    }, [resource]);
    function refresh() {
      // A user refresh/mutation invalidates other partitions rather than keeping
      // an obsolete Read/Stars/Inbox membership when the user next enters them.
      for (const [key, entry] of resources) if (entry !== resource) {
        entry.cancel();
        resources.delete(key);
      }
      return resource.refresh();
    }
    return { ...snapshot, refresh };
  }
  return Object.assign(useLibraryEpisodes, {
    warm(state: string) {
      clearTimeout(expiration);
      const resource = getResource(state);
      if (resource.needsRefresh()) void resource.refresh();
    },
  });
}
