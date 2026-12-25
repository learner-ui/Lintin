import { activeCloudCacheScope, activeCloudOrigin, cloudApi, cloudShareItem, requireCloudDevice } from '../cloud/cloud-client';
import { clearCloudEpisodeDetailCache, invalidateCloudEpisodeDetailAfterMutation } from '../cloud/cloud-episode-detail';
import {
  mapCloudSavedList,
  mapCloudSavedListPodcast,
  needsSavedListHydration,
} from '../cloud/cloud-library-mappers';
import {
  createCloudSwrStore,
  DEFAULT_FRESH_TTL_MS,
  registerCloudScopeClearHandler,
} from '../cloud/cloud-persistent-cache';
import { notifyLibraryPatched } from '../library/native-library';
import { invalidateCachedPodcast, nativePodcastCatalog, patchCachedPodcastState } from '../podcasts/native-podcast-catalog';
import { createSavedListsClient, type DeviceSavedList, type SavedListsBridge } from './saved-lists-client';

function reply(value: unknown) {
  return { value };
}

async function fetchListDetailRaw(id: number): Promise<Record<string, unknown>> {
  return await cloudApi<Record<string, unknown>>(`/api/lists/${id}`);
}

const listDetailStore = createCloudSwrStore<Record<string, unknown>>({
  namespace: 'saved-list-detail',
  readScope: activeCloudCacheScope,
  freshTtlMs: DEFAULT_FRESH_TTL_MS,
  maxMemoryEntries: 32,
  maxPersistentEntries: 20,
  maxEntryChars: 180_000,
  fetcher: id => fetchListDetailRaw(Number(id)),
});

const savedListsAllStore = createCloudSwrStore<DeviceSavedList[]>({
  namespace: 'saved-lists-all',
  readScope: activeCloudCacheScope,
  freshTtlMs: DEFAULT_FRESH_TTL_MS,
  maxMemoryEntries: 4,
  maxPersistentEntries: 2,
  maxEntryChars: 240_000,
  fetcher: async () => {
    const rows = await cloudApi<Array<Record<string, unknown>>>('/api/lists');
    const items = Array.isArray(rows) ? rows : [];
    const hydrated = await Promise.all(
      items.map(async row => {
        const id = Number(row?.id);
        if (Number.isSafeInteger(id) && id > 0 && needsSavedListHydration(row)) {
          const detail = await fetchListDetailRaw(id);
          listDetailStore.write(String(id), detail);
          return detail;
        }
        return row;
      }),
    );
    return hydrated.map(mapCloudSavedList);
  },
});

function clearSavedListsMemory(options?: { memoryOnly?: boolean }): void {
  listDetailStore.clear(options);
  savedListsAllStore.clear(options);
}

registerCloudScopeClearHandler(() => {
  clearSavedListsMemory({ memoryOnly: true });
});

export function clearSavedListsCache(options?: { memoryOnly?: boolean }): void {
  clearSavedListsMemory(options);
}

export function warmSavedLists(): void {
  savedListsAllStore.warm('all');
}

export function warmSavedListDetail(id: number): void {
  if (!Number.isSafeInteger(id) || id <= 0) return;
  listDetailStore.warm(String(id));
}

function upsertCachedSavedList(mapped: DeviceSavedList, rawDetail?: Record<string, unknown>): void {
  if (rawDetail) {
    listDetailStore.write(String(mapped.id), rawDetail);
  } else {
    listDetailStore.invalidate(String(mapped.id));
  }
  savedListsAllStore.patch('all', current => {
    const exists = current.some(item => item.id === mapped.id);
    if (!exists) return [...current, mapped];
    return current.map(item => (item.id === mapped.id ? mapped : item));
  });
}

const bridge: SavedListsBridge = {
  async all() {
    const lists = await savedListsAllStore.read('all');
    return reply(lists);
  },

  async read({ id }) {
    const detail = await listDetailStore.read(String(id));
    return reply(mapCloudSavedList(detail));
  },

  async podcasts({ id }) {
    const detail = await listDetailStore.read(String(id));
    const rows = Array.isArray(detail.podcasts) ? detail.podcasts : [];
    return reply(rows.map(mapCloudSavedListPodcast));
  },

  async podcastState({ id, starred, notifications_enabled, following }) {
    await cloudApi(`/api/podcasts/${id}/state`, {
      method: 'PUT',
      body: {
        ...(starred !== undefined ? { starred } : {}),
        ...(notifications_enabled !== undefined ? { notifications_enabled } : {}),
        ...(following !== undefined ? { following } : {}),
      },
    });
    patchCachedPodcastState(id, {
      ...(starred !== undefined ? { starred } : {}),
      ...(notifications_enabled !== undefined ? { notifications_enabled } : {}),
      ...(following !== undefined ? { following } : {}),
    });
    listDetailStore.patchAll((_key, detail) => {
      if (!Array.isArray(detail.podcasts)) return undefined;
      const nextPodcasts = detail.podcasts.map(item => {
        if (!item || typeof item !== 'object' || Number((item as Record<string, unknown>).id ?? 0) !== id) return item;
        return {
          ...(item as Record<string, unknown>),
          ...(starred !== undefined ? { starred } : {}),
          ...(notifications_enabled !== undefined ? { notifications_enabled } : {}),
          ...(following !== undefined ? { following } : {}),
        };
      });
      return { ...detail, podcasts: nextPodcasts };
    });
    notifyLibraryPatched();
    return reply(id);
  },

  async create({ name, description, kind, icon }) {
    const created = await cloudApi<Record<string, unknown>>('/api/lists', {
      method: 'POST',
      body: {
        name,
        description,
        ...(kind ? { kind } : {}),
        icon: icon || 'list-music',
      },
    });
    const mapped = mapCloudSavedList(created);
    upsertCachedSavedList(mapped, created);
    notifyLibraryPatched();
    return reply(mapped);
  },

  async update({ id, name, description, icon }) {
    const updated = await cloudApi<Record<string, unknown>>(`/api/lists/${id}`, {
      method: 'PUT',
      body: {
        name,
        description,
        ...(icon ? { icon } : {}),
      },
    });
    const mapped = mapCloudSavedList(updated);
    upsertCachedSavedList(mapped, updated);
    clearCloudEpisodeDetailCache();
    notifyLibraryPatched();
    return reply(mapped);
  },

  async delete({ id }) {
    await cloudApi(`/api/lists/${id}`, { method: 'DELETE' });
    listDetailStore.invalidate(String(id));
    savedListsAllStore.patch('all', current => current.filter(item => item.id !== id));
    clearCloudEpisodeDetailCache();
    notifyLibraryPatched();
    return reply(id);
  },

  async moveEpisode({ episodeID, listID }) {
    const updated = await cloudApi<Record<string, unknown>>(`/api/lists/${listID}/episodes/${episodeID}`, {
      method: 'PUT',
    });
    const mapped = mapCloudSavedList(updated);
    savedListsAllStore.patch('all', current => current.map(item => {
      if (item.id === mapped.id) return mapped;
      if (item.episodeIDs.includes(episodeID)) {
        listDetailStore.invalidate(String(item.id));
        return { ...item, episodeIDs: item.episodeIDs.filter(id => id !== episodeID) };
      }
      return item;
    }));
    upsertCachedSavedList(mapped, updated);
    invalidateCloudEpisodeDetailAfterMutation(episodeID);
    notifyLibraryPatched();
    return reply(mapped);
  },

  async removeEpisode({ episodeID, listID }) {
    const updated = await cloudApi<Record<string, unknown>>(`/api/lists/${listID}/episodes/${episodeID}`, {
      method: 'DELETE',
    });
    const mapped = mapCloudSavedList(updated);
    upsertCachedSavedList(mapped, updated);
    invalidateCloudEpisodeDetailAfterMutation(episodeID);
    notifyLibraryPatched();
    return reply(mapped);
  },

  async movePodcast({ podcastID, listID }) {
    const updated = await cloudApi<Record<string, unknown>>(`/api/lists/${listID}/podcasts/${podcastID}`, {
      method: 'PUT',
    });
    const mapped = mapCloudSavedList(updated);
    savedListsAllStore.patch('all', current => current.map(item => {
      if (item.id === mapped.id) return mapped;
      if (item.podcastIDs.includes(podcastID)) {
        listDetailStore.invalidate(String(item.id));
        return { ...item, podcastIDs: item.podcastIDs.filter(id => id !== podcastID) };
      }
      return item;
    }));
    upsertCachedSavedList(mapped, updated);
    patchCachedPodcastState(podcastID, { list_id: mapped.id, list_name: mapped.name });
    notifyLibraryPatched();
    return reply(mapped);
  },

  async removePodcast({ podcastID, listID }) {
    await cloudApi(`/api/podcasts/${podcastID}/list`, { method: 'DELETE' });
    const detail = await fetchListDetailRaw(listID);
    const mapped = mapCloudSavedList(detail);
    upsertCachedSavedList(mapped, detail);
    invalidateCachedPodcast(podcastID);
    notifyLibraryPatched();
    return reply(mapped);
  },

  async reorder() {
    throw new Error('云端列表暂不支持调整顺序。');
  },
};

export const nativeSavedLists = createSavedListsClient(bridge, requireCloudDevice);

export async function shareDeviceList(id: number) {
  requireCloudDevice();
  const detail = await listDetailStore.read(String(id));
  const origin = activeCloudOrigin();
  const title = typeof detail.name === 'string' && detail.name.trim() ? detail.name.trim() : `List ${id}`;
  const url = `${origin}/dashboard/lists/${id}`;
  const completed = await cloudShareItem(`${title}\n${url}`, url);
  if (!completed) throw new DOMException('Share cancelled', 'AbortError');
}

export async function shareListPodcast(id: number, listID: number) {
  requireCloudDevice();
  const detail = await nativePodcastCatalog.podcast(id, new AbortController().signal);
  const origin = activeCloudOrigin();
  const title = detail.title.trim() || `Podcast ${id}`;
  const url = `${origin}/dashboard/podcasts/${id}?list=${listID}`;
  const completed = await cloudShareItem(`${title}\n${url}`, url);
  if (!completed) throw new DOMException('Share cancelled', 'AbortError');
}

export async function sharePodcastFeed(id: number) {
  requireCloudDevice();
  const detail = await nativePodcastCatalog.podcast(id, new AbortController().signal);
  const origin = activeCloudOrigin();
  const title = detail.title.trim() || `Podcast ${id}`;
  const url = detail.feed_url.trim() || `${origin}/dashboard/podcasts/${id}`;
  const completed = await cloudShareItem(`${title}\n${url}`, url);
  if (!completed) throw new DOMException('Share cancelled', 'AbortError');
}

export async function copyPodcastFeed(id: number) {
  requireCloudDevice();
  const detail = await nativePodcastCatalog.podcast(id, new AbortController().signal);
  const feedURL = detail.feed_url.trim();
  if (!feedURL) throw new Error('该播客没有可复制的 RSS 地址。');
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(feedURL);
    return;
  }
  await cloudShareItem(feedURL, feedURL);
}
