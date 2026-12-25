import type { ContentSearchBundle, DirectoryEpisode, DirectoryPodcast, SearchPayload } from "./content-search-ranking";

export type DirectorySearchPayload = {
  podcasts: DirectoryPodcast[];
  episodes: DirectoryEpisode[];
  errors: string[];
  sources?: Array<{ provider: string; storefront: string; status: string }>;
};

/** Platform transport: Web HTTP (`/api/search`, `/api/apple/content-search`) or iOS native repositories. */
/** The enlarged view of a local search result: its full show notes, one line per paragraph. */
export type SearchPreview = {
  kind: "episode" | "podcast";
  id: number;
  title: string;
  subtitle: string | null;
  image_url: string | null;
  description: string;
};

export type SearchPreviewLoader = (kind: SearchPreview["kind"], id: number, signal: AbortSignal) => Promise<SearchPreview>;

export type ContentSearchTransport = {
  local: (query: string, signal?: AbortSignal) => Promise<SearchPayload>;
  directory: (query: string, expand: boolean, signal?: AbortSignal) => Promise<DirectorySearchPayload>;
};

export type ContentSearchPrepare = (query: string, options?: {
  signal?: AbortSignal;
  onProgress?: (bundle: ContentSearchBundle) => void;
  force?: boolean;
}) => Promise<ContentSearchBundle>;

function mergeDirectoryItems<T extends { collection_id?: string; track_id?: string; feed_url?: string | null; enclosure_url?: string | null }>(
  primary: T[],
  expanded: T[],
  kind: "podcast" | "episode",
): T[] {
  const merged = [...primary];
  const identities = new Set<string>();
  const alternates = new Set<string>();
  const key = (item: T) => kind === "podcast" ? item.collection_id : item.track_id;
  const alternate = (item: T) => kind === "podcast" ? item.feed_url : item.enclosure_url;
  for (const item of primary) {
    if (key(item)) identities.add(key(item)!);
    if (alternate(item)) alternates.add(alternate(item)!);
  }
  for (const item of expanded) {
    const itemKey = key(item);
    const itemAlternate = alternate(item);
    if ((!itemKey || !identities.has(itemKey)) && (!itemAlternate || !alternates.has(itemAlternate))) {
      if (itemKey) identities.add(itemKey);
      if (itemAlternate) alternates.add(itemAlternate);
      merged.push(item);
    }
  }
  return merged;
}

/** Build the same-origin handoff used to open an Apple directory result. */
export function catalogOpenHref(
  kind: "podcast" | "episode",
  collectionId: string,
  trackId?: string,
  country = "cn",
): string {
  const params = new URLSearchParams({
    kind,
    collection_id: collectionId,
    country,
  });
  if (kind === "episode" && trackId) params.set("track_id", trackId);
  return `/dashboard/catalog/open?${params.toString()}`;
}

/**
 * Local results first (progress), then the primary Apple storefront, then regional expansion that only fills
 * gaps. A successful complete result is cached for 60 seconds (20 queries); failures are never cached.
 */
export function createContentSearch(transport: ContentSearchTransport, now: () => number = Date.now): ContentSearchPrepare {
  const searchCache = new Map<string, { value: ContentSearchBundle; expires: number }>();
  return async function prepareContentSearch(query, options = {}) {
    const cleaned = " ".concat(query).trim().replace(/\s+/g, " ");
    const cacheKey = cleaned.toLocaleLowerCase();
    const existing = searchCache.get(cacheKey);
    options.signal?.throwIfAborted();
    if (!options.force && existing && existing.expires > now()) return existing.value;

    const request = Promise.allSettled([
      transport.local(cleaned, options.signal).then(payload => {
        options.signal?.throwIfAborted();
        options.onProgress?.({ payload, directoryPodcasts: [], directoryEpisodes: [], directoryError: null });
        return payload;
      }),
      transport.directory(cleaned, false, options.signal),
    ]).then(([localResult, directoryResult]) => {
      options.signal?.throwIfAborted();
      if (localResult.status === "rejected") throw localResult.reason;
      const directory = directoryResult.status === "fulfilled" ? directoryResult.value : null;
      return {
        payload: localResult.value,
        directoryPodcasts: directory?.podcasts || [],
        directoryEpisodes: directory?.episodes || [],
        directoryError: directoryResult.status === "rejected"
          ? directoryResult.reason instanceof Error
            ? directoryResult.reason.message
            : "Directory search failed"
          : directory?.errors.length
            ? directory.errors.join("; ")
            : null,
      };
    }).catch((error) => {
      searchCache.delete(cacheKey);
      throw error;
    });
    let value = await request;
    options.signal?.throwIfAborted();
    options.onProgress?.(value);
    try {
      const expanded = await transport.directory(cleaned, true, options.signal);
      options.signal?.throwIfAborted();
      // Keep primary storefront relevance first; regional results only fill gaps.
      value = {
        ...value,
        directoryPodcasts: mergeDirectoryItems(value.directoryPodcasts, expanded.podcasts, "podcast"),
        directoryEpisodes: mergeDirectoryItems(value.directoryEpisodes, expanded.episodes, "episode"),
        directoryError: expanded.errors.length ? expanded.errors.join("; ") : null,
      };
    } catch (error) {
      options.signal?.throwIfAborted();
      value = { ...value, directoryError: error instanceof Error ? error.message : "Regional directory search failed" };
    }
    if (!value.directoryError) {
      searchCache.delete(cacheKey);
      searchCache.set(cacheKey, { value, expires: now() + 60_000 });
      if (searchCache.size > 20) searchCache.delete(searchCache.keys().next().value!);
    }
    return value;
  };
}
