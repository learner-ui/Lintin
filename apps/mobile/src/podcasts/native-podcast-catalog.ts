import { activeCloudCacheScope, cloudApi, requireCloudDevice } from '../cloud/cloud-client';
import { mapCloudEpisodeBridgeRow, mapCloudSavedListPodcast } from '../cloud/cloud-library-mappers';
import {
  createCloudSwrStore,
  DEFAULT_FRESH_TTL_MS,
  registerCloudScopeClearHandler,
} from '../cloud/cloud-persistent-cache';
import { onLibraryChanged, onPodcastCatalogRefreshed } from '../library/native-library';
import { createPodcastCatalogClient } from './podcast-catalog-client';

const podcastListStore = createCloudSwrStore<unknown[]>({
  namespace: 'podcasts-list',
  readScope: activeCloudCacheScope,
  freshTtlMs: DEFAULT_FRESH_TTL_MS,
  maxMemoryEntries: 4,
  maxPersistentEntries: 2,
  maxEntryChars: 240_000,
  fetcher: () => cloudApi<unknown[]>('/api/podcasts'),
});

const podcastDetailStore = createCloudSwrStore<Record<string, unknown>>({
  namespace: 'podcast-detail',
  readScope: activeCloudCacheScope,
  freshTtlMs: DEFAULT_FRESH_TTL_MS,
  maxMemoryEntries: 32,
  maxPersistentEntries: 15,
  maxEntryChars: 120_000,
  fetcher: id => cloudApi<Record<string, unknown>>(`/api/podcasts/${id}`),
});

const podcastEpisodesStore = createCloudSwrStore<unknown[]>({
  namespace: 'podcast-episodes',
  readScope: activeCloudCacheScope,
  freshTtlMs: DEFAULT_FRESH_TTL_MS,
  maxMemoryEntries: 32,
  maxPersistentEntries: 15,
  maxEntryChars: 240_000,
  fetcher: queryKey => cloudApi<unknown[]>(`/api/episodes?scope=catalog&${queryKey}`),
  serializeForStorage: rows => (Array.isArray(rows) ? rows : []).map(item => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return item;
    const row = item as Record<string, unknown>;
    if (typeof row.description === 'string' && row.description.length > 320) {
      return { ...row, description: row.description.slice(0, 320) };
    }
    return row;
  }),
});

const podcastHistoryStore = createCloudSwrStore<{ status: string; has_more: boolean }>({
  namespace: 'podcast-history',
  readScope: activeCloudCacheScope,
  freshTtlMs: DEFAULT_FRESH_TTL_MS,
  maxMemoryEntries: 32,
  maxPersistentEntries: 15,
  maxEntryChars: 8_000,
  fetcher: id => cloudApi<{ status: string; has_more: boolean }>(`/api/podcasts/${id}/catalog-history`),
});

function clearPodcastCatalogMemory(options?: { memoryOnly?: boolean }): void {
  podcastListStore.clear(options);
  podcastDetailStore.clear(options);
  podcastEpisodesStore.clear(options);
  podcastHistoryStore.clear(options);
}

registerCloudScopeClearHandler(() => {
  clearPodcastCatalogMemory({ memoryOnly: true });
});

onLibraryChanged(() => {
  podcastListStore.markStale();
  podcastDetailStore.markStale();
  podcastEpisodesStore.markStale();
});

onPodcastCatalogRefreshed(podcastID => {
  if (podcastID !== undefined) {
    invalidateCachedPodcast(podcastID);
  } else {
    clearPodcastCatalogMemory();
  }
});

export function clearPodcastCatalogCache(options?: { memoryOnly?: boolean }): void {
  clearPodcastCatalogMemory(options);
}

export function patchCachedPodcastState(
  podcastID: number,
  patch: Partial<{
    starred: boolean;
    following: boolean;
    notifications_enabled: boolean;
    list_id: number | null;
    list_name: string | null;
  }>,
): void {
  if (!Number.isSafeInteger(podcastID) || podcastID <= 0) return;
  podcastDetailStore.patch(String(podcastID), current => {
    if ('podcast' in current && current.podcast && typeof current.podcast === 'object') {
      return { ...current, podcast: { ...(current.podcast as Record<string, unknown>), ...patch } };
    }
    return { ...current, ...patch };
  });
  podcastListStore.patch('all', rows => (Array.isArray(rows) ? rows : []).map(item => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return item;
    const row = item as Record<string, unknown>;
    if (Number(row.id ?? 0) !== podcastID) return item;
    return { ...row, ...patch };
  }));
}

export function patchCachedPodcastEpisodeReady(podcastID: number, episodeID: number): void {
  if (!Number.isSafeInteger(episodeID) || episodeID <= 0) return;
  podcastEpisodesStore.patchAll((key, rows) => {
    if (podcastID > 0 && !key.startsWith(`podcast_id=${podcastID}&`)) return undefined;
    if (!Array.isArray(rows)) return undefined;
    let changed = false;
    const next = rows.map(item => {
      if (!item || typeof item !== 'object' || Array.isArray(item)) return item;
      const row = item as Record<string, unknown>;
      if (Number(row.id ?? 0) !== episodeID) return item;
      changed = true;
      return { ...row, workspace_ready: true, has_corrected: true, transcript_status: 'succeeded' };
    });
    return changed ? next : undefined;
  });
}

export function invalidateCachedPodcast(podcastID: number): void {
  if (!Number.isSafeInteger(podcastID) || podcastID <= 0) return;
  podcastDetailStore.invalidate(String(podcastID));
  podcastHistoryStore.invalidate(String(podcastID));
  podcastEpisodesStore.invalidatePrefix(`podcast_id=${podcastID}&`);
  podcastListStore.invalidate('all');
}

export function warmLibraryPodcasts(): void {
  podcastListStore.warm('all');
}

export function warmPodcastDetail(podcastID: number): void {
  if (!Number.isSafeInteger(podcastID) || podcastID <= 0) return;
  podcastDetailStore.warm(String(podcastID));
  podcastHistoryStore.warm(String(podcastID));
  // Matches `readCatalogPage` initial batch window (limit=20, offset=0, sort=newest).
  podcastEpisodesStore.warm(`podcast_id=${podcastID}&sort=newest&limit=20&offset=0`);
}

export const nativePodcastCatalog = createPodcastCatalogClient({
  async listPodcasts() {
    const rows = await podcastListStore.read('all');
    return { podcasts: (Array.isArray(rows) ? rows : []).map(mapCloudSavedListPodcast) };
  },
  async getPodcast({ id }) {
    const detail = await podcastDetailStore.read(String(id));
    return { podcast: mapCloudSavedListPodcast(detail) };
  },
  async podcastEpisodes({ id, offset, limit, oldestFirst }) {
    const sort = oldestFirst ? 'oldest' : 'newest';
    const queryKey = `podcast_id=${id}&sort=${sort}&limit=${limit}&offset=${offset}`;
    const rows = offset === 0
      ? await podcastEpisodesStore.read(queryKey)
      : await cloudApi<unknown[]>(`/api/episodes?scope=catalog&${queryKey}`);
    return { episodes: (Array.isArray(rows) ? rows : []).map(row => mapCloudEpisodeBridgeRow(row)) };
  },
  async catalogHistory({ id }) {
    const history = await podcastHistoryStore.read(String(id));
    return { history: { status: history.status, has_more: Boolean(history.has_more), added: 0 } };
  },
  async loadCatalogHistory({ id, requestKey }) {
    const history = await cloudApi<{ status: string; has_more: boolean; added: number }>(
      `/api/podcasts/${id}/catalog-history`,
      { method: 'POST', body: { request_key: requestKey } },
    );
    podcastHistoryStore.write(String(id), { status: history.status, has_more: Boolean(history.has_more) });
    if (history.added > 0) {
      podcastDetailStore.invalidate(String(id));
      podcastEpisodesStore.invalidate(`podcast_id=${id}&sort=newest&limit=20&offset=0`);
    }
    return { history };
  },
}, requireCloudDevice);
