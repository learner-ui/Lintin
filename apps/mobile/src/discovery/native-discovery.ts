import { activeCloudCacheScope, activeCloudOrigin, cloudApi, cloudShareItem, requireCloudDevice } from '../cloud/cloud-client';
import { optimizeArtworkFieldsInPayload } from '../cloud/cloud-artwork-url';
import { warmCloudEpisodeDetail } from '../cloud/cloud-episode-detail';
import {
  createCloudSwrStore,
  DEFAULT_FRESH_TTL_MS,
  isValidCloudCacheScope,
  registerCloudScopeClearHandler,
} from '../cloud/cloud-persistent-cache';
import { warmCloudProviderConfig } from '../cloud/cloud-provider-config';
import { warmPodcastDetail } from '../podcasts/native-podcast-catalog';
import { createSearchClient, type SearchBridge } from '../search/search-client';
import { createDiscoveryClient, type DiscoveryBridge, type DiscoveryLanguage } from './discovery-client';

const jsonReply = (value: unknown) => ({ value });
const discoveryListeners = new Set<() => void>();
const CATALOG_RESOLVE_TTL_MS = 10 * 60_000;
const catalogResolveMemory = new Map<string, { value: Record<string, unknown>; expiresAt: number }>();
const catalogResolveInFlight = new Map<string, Promise<Record<string, unknown>>>();

function compactEpisodeForStorage(item: unknown): unknown {
  if (!item || typeof item !== 'object' || Array.isArray(item)) return item;
  const row = item as Record<string, unknown>;
  if (typeof row.description === 'string' && row.description.length > 260) {
    return { ...row, description: `${row.description.slice(0, 260)}…` };
  }
  return row;
}

function compactCollectionForStorage(item: unknown): unknown {
  if (!item || typeof item !== 'object' || Array.isArray(item)) return item;
  const row = item as Record<string, unknown>;
  if (Array.isArray(row.episodes)) {
    return { ...row, episodes: row.episodes.map(compactEpisodeForStorage) };
  }
  return row;
}

function compactDiscoveryPayloadForStorage(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(item => {
      if (item && typeof item === 'object' && 'episodes' in item && Array.isArray((item as Record<string, unknown>).episodes)) {
        return compactCollectionForStorage(item);
      }
      return compactEpisodeForStorage(item);
    });
  }
  if (!value || typeof value !== 'object') return value;
  const record = value as Record<string, unknown>;
  if ('metadata' in record && 'popular_episodes' in record) {
    return {
      ...record,
      ...(Array.isArray(record.collections) ? { collections: record.collections.map(compactCollectionForStorage) } : {}),
      ...(Array.isArray(record.for_you) ? { for_you: record.for_you.map(compactEpisodeForStorage) } : {}),
      ...(Array.isArray(record.popular_episodes) ? { popular_episodes: record.popular_episodes.map(compactEpisodeForStorage) } : {}),
      ...(Array.isArray(record.latest) ? { latest: record.latest.map(compactEpisodeForStorage) } : {}),
    };
  }
  if ('episodes' in record && Array.isArray(record.episodes)) {
    return compactCollectionForStorage(record);
  }
  return value;
}

const discoverySwrStore = createCloudSwrStore<unknown>({
  namespace: 'discovery',
  readScope: activeCloudCacheScope,
  freshTtlMs: DEFAULT_FRESH_TTL_MS,
  maxMemoryEntries: 8,
  maxPersistentEntries: 16,
  maxEntryChars: 520_000,
  fetcher: async path => optimizeArtworkFieldsInPayload(await cloudApi(path)),
  deserializeFromStorage: stored => optimizeArtworkFieldsInPayload(stored),
  serializeForStorage: compactDiscoveryPayloadForStorage,
  onBackgroundUpdate: () => {
    discoveryListeners.forEach(listener => listener());
  },
});

registerCloudScopeClearHandler(() => {
  discoverySwrStore.clear({ memoryOnly: true });
  catalogResolveMemory.clear();
  catalogResolveInFlight.clear();
});

export function clearNativeDiscoveryCache(options?: { memoryOnly?: boolean }): void {
  discoverySwrStore.clear(options);
  catalogResolveMemory.clear();
  catalogResolveInFlight.clear();
}

export function warmNativeDiscoveryPath(apiPath: string): void {
  discoverySwrStore.warm(apiPath);
}

export function warmNativeDiscoveryHome(): void {
  discoverySwrStore.warm('/api/discovery/home');
}

export function warmNativeDiscoveryList(input: {
  kind: 'episodes' | 'podcasts' | 'latest';
  category?: string | null;
  language: DiscoveryLanguage;
}): void {
  if (input.kind === 'podcasts') {
    const query = new URLSearchParams({ limit: '100', language: input.language });
    if (input.category) query.set('category', input.category);
    discoverySwrStore.warm(`/api/discovery/podcasts?${query.toString()}`);
    return;
  }
  const query = new URLSearchParams({
    kind: input.kind === 'latest' ? 'latest' : 'popular',
    limit: input.kind === 'latest' ? '60' : '100',
    language: input.language,
  });
  if (input.category) query.set('category', input.category);
  discoverySwrStore.warm(`/api/discovery/episodes?${query.toString()}`);
}

export function warmNativeCollections(limit = 20): void {
  discoverySwrStore.warm(`/api/discovery/collections?limit=${limit}`);
}

export function warmNativeCollection(id: string): void {
  const normalized = id.trim().toLowerCase();
  if (!/^[a-z0-9][a-z0-9_-]{0,63}$/.test(normalized)) return;
  discoverySwrStore.warm(`/api/discovery/collections/${encodeURIComponent(normalized)}`);
}

function resolveCatalogCached(input: {
  kind: 'podcast' | 'episode';
  collectionID: string;
  trackID?: string;
  country: string;
}): Promise<Record<string, unknown>> {
  const scope = activeCloudCacheScope() ?? 'none';
  const key = `${scope}:${input.kind}:${input.collectionID}:${input.trackID ?? ''}:${input.country.toLowerCase()}`;
  const now = Date.now();
  const cached = catalogResolveMemory.get(key);
  if (cached && now < cached.expiresAt) {
    return Promise.resolve(cached.value);
  }
  const existing = catalogResolveInFlight.get(key);
  if (existing) return existing;

  const task = cloudApi<Record<string, unknown>>('/api/apple/catalog/resolve', {
    method: 'POST',
    body: {
      kind: input.kind,
      collection_id: input.collectionID,
      ...(input.kind === 'episode' ? { track_id: input.trackID } : {}),
      country: input.country,
    },
  })
    .then(resolved => {
      if ((activeCloudCacheScope() ?? 'none') === scope && resolved && typeof resolved === 'object') {
        catalogResolveMemory.set(key, { value: resolved, expiresAt: Date.now() + CATALOG_RESOLVE_TTL_MS });
        if (resolved.kind === 'episode' && Number.isSafeInteger(Number(resolved.episode_id)) && Number(resolved.episode_id) > 0) {
          warmCloudEpisodeDetail(Number(resolved.episode_id));
          warmCloudProviderConfig();
        } else if (resolved.kind === 'podcast' && Number.isSafeInteger(Number(resolved.podcast_id)) && Number(resolved.podcast_id) > 0) {
          warmPodcastDetail(Number(resolved.podcast_id));
        }
      }
      return resolved;
    })
    .finally(() => {
      if (catalogResolveInFlight.get(key) === task) {
        catalogResolveInFlight.delete(key);
      }
    });

  catalogResolveInFlight.set(key, task);
  return task;
}

export function warmNativeCatalogOpen(input: {
  kind: 'podcast' | 'episode';
  collectionId: string;
  trackId?: string;
  country: string;
}): void {
  if (!isValidCloudCacheScope(activeCloudCacheScope())) return;
  if (!/^\d+$/.test(input.collectionId) || !/^[a-zA-Z]{2}$/.test(input.country)) return;
  if (input.kind === 'episode' && (!input.trackId || !/^\d+$/.test(input.trackId))) return;
  void resolveCatalogCached({
    kind: input.kind,
    collectionID: input.collectionId,
    trackID: input.trackId,
    country: input.country,
  }).catch(() => {});
}

const bridge: DiscoveryBridge & SearchBridge = {
  async home() {
    return jsonReply(await discoverySwrStore.read('/api/discovery/home'));
  },
  async refresh() {
    discoverySwrStore.markStale();
    await discoverySwrStore.read('/api/discovery/home', { force: true });
    discoveryListeners.forEach(listener => listener());
  },
  async podcasts({ limit, category, language }) {
    const query = new URLSearchParams({ limit: String(limit), language });
    if (category) query.set('category', category);
    return jsonReply(await discoverySwrStore.read(`/api/discovery/podcasts?${query.toString()}`));
  },
  async episodes({ kind, limit, category, language }) {
    const query = new URLSearchParams({ kind, limit: String(limit), language });
    if (category) query.set('category', category);
    return jsonReply(await discoverySwrStore.read(`/api/discovery/episodes?${query.toString()}`));
  },
  async collections({ limit }) {
    return jsonReply(await discoverySwrStore.read(`/api/discovery/collections?limit=${limit}`));
  },
  async collection({ id }) {
    return jsonReply(await discoverySwrStore.read(`/api/discovery/collections/${encodeURIComponent(id)}`));
  },
  async shareCollection({ id }) {
    const path = `/api/discovery/collections/${encodeURIComponent(id)}`;
    const detail = (await discoverySwrStore.read(path)) as { name?: string };
    const origin = activeCloudOrigin();
    const url = `${origin}/dashboard/collections/${encodeURIComponent(id)}`;
    const title = detail?.name?.trim() ? `${detail.name}\n${url}` : url;
    return { completed: await cloudShareItem(title, url) };
  },
  async searchLocal({ query, limit }) {
    return jsonReply(optimizeArtworkFieldsInPayload(await cloudApi(`/api/search?query=${encodeURIComponent(query)}&limit=${limit}`)));
  },
  async searchDirectory({ query, country, podcastLimit, episodeLimit, expand }) {
    const params = new URLSearchParams({
      query,
      country,
      podcast_limit: String(podcastLimit),
      episode_limit: String(episodeLimit),
    });
    if (expand) params.set('expand', 'true');
    return jsonReply(optimizeArtworkFieldsInPayload(await cloudApi(`/api/apple/content-search?${params.toString()}`)));
  },
  async resolveCatalog({ kind, collectionID, trackID, country }) {
    return jsonReply(await resolveCatalogCached({ kind, collectionID, trackID, country }));
  },
};

export const nativeDiscovery = createDiscoveryClient(bridge, requireCloudDevice);
export const nativeSearch = createSearchClient(bridge, requireCloudDevice);

export function onDiscoveryChanged(callback: () => void) {
  discoveryListeners.add(callback);
  return () => {
    discoveryListeners.delete(callback);
  };
}
