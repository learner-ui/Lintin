import type { PodcastDetailData } from '../../../../web/app/dashboard/podcasts/[id]/podcast-detail-types.ts';
import type { LibraryPodcast } from '../../../../web/app/dashboard/podcasts/library-podcast-types.ts';
import type { CatalogEpisode } from '../library/catalog.ts';
import { readLibrarySnapshot } from '../library/library-contract.ts';
import { readSavedListPodcast } from '../lists/saved-lists-client.ts';

export type PodcastCatalogBridge = {
  listPodcasts(): Promise<unknown>;
  getPodcast(input: { id: number }): Promise<unknown>;
  podcastEpisodes(input: { id: number; offset: number; limit: number; oldestFirst: boolean }): Promise<unknown>;
  catalogHistory(input: { id: number }): Promise<unknown>;
  loadCatalogHistory(input: { id: number; requestKey: string }): Promise<unknown>;
};

export type CatalogHistoryStatus = { status: 'unknown' | 'more' | 'exhausted' | 'limited'; has_more: boolean; added: number };
export function readCatalogHistory(value: unknown): CatalogHistoryStatus {
  const row = value && typeof value === 'object' && 'history' in value ? value.history as Partial<CatalogHistoryStatus> : null;
  if (!row || !['unknown', 'more', 'exhausted', 'limited'].includes(row.status ?? '') || typeof row.has_more !== 'boolean'
    || row.has_more !== !['exhausted', 'limited'].includes(row.status ?? '') || !Number.isSafeInteger(row.added) || (row.added ?? -1) < 0 || (row.added ?? 21) > 20) throw new Error('历史节目状态无效。');
  return row as CatalogHistoryStatus;
}

const validID = (value: number) => Number.isSafeInteger(value) && value > 0;

/** Native detail facts only; corpus counts the device does not track stay absent. */
export function readPodcastDetail(value: unknown, id: number): PodcastDetailData {
  const record = value && typeof value === 'object' && 'podcast' in value ? (value as { podcast: unknown }).podcast : null;
  const podcast = readSavedListPodcast(record);
  if (podcast.id !== id) throw new Error('播客身份不一致。');
  if (typeof podcast.notifications_enabled !== 'boolean' || podcast.library_episode_count == null) {
    throw new Error('本机播客详情缺少用户状态。');
  }
  return {
    id: podcast.id, title: podcast.title, image_url: podcast.image_url, feed_url: podcast.feed_url,
    in_library: podcast.library_episode_count > 0, library_episodes: podcast.library_episode_count,
    starred: podcast.starred, following: podcast.following, notifications_enabled: podcast.notifications_enabled,
    list_id: podcast.list_id ?? null, list_name: podcast.list_name ?? null,
    author: podcast.author ?? null, description: podcast.description ?? null,
    episodes: podcast.episode_count, latest_published_at: podcast.latest_published_at,
  };
}

/** Library / Podcasts rows: the same fields the Web index reads from /api/podcasts. */
export function readLibraryPodcasts(value: unknown): LibraryPodcast[] {
  const rows = value && typeof value === 'object' && 'podcasts' in value ? (value as { podcasts: unknown }).podcasts : null;
  if (!Array.isArray(rows)) throw new Error('本机播客列表格式无效。');
  const podcasts = rows.map(readSavedListPodcast);
  if (new Set(podcasts.map(item => item.id)).size !== podcasts.length) throw new Error('本机播客身份重复。');
  return podcasts.map(item => ({
    id: item.id, title: item.title, image_url: item.image_url, author: item.author ?? null, description: item.description ?? null,
    episode_count: item.episode_count, latest_published_at: item.latest_published_at, resolved_at: item.resolved_at ?? null,
    starred: item.starred, following: item.following, list_id: item.list_id ?? null, list_name: item.list_name ?? null,
  }));
}

/** Aborting a view suppresses late native replies; reads never retry on their own. */
export function createPodcastCatalogClient(bridge: PodcastCatalogBridge, requireDevice: () => void) {
  return {
    async history(id: number, signal: AbortSignal, requestKey?: string) {
      if (!validID(id)) throw new Error('播客身份无效。');
      requireDevice(); signal.throwIfAborted();
      const result = requestKey ? await bridge.loadCatalogHistory({ id, requestKey }) : await bridge.catalogHistory({ id });
      signal.throwIfAborted();
      return readCatalogHistory(result);
    },
    async list(signal: AbortSignal) {
      requireDevice(); signal.throwIfAborted();
      const reply = await bridge.listPodcasts();
      signal.throwIfAborted();
      return readLibraryPodcasts(reply);
    },
    async podcast(id: number, signal: AbortSignal) {
      if (!validID(id)) throw new Error('播客身份无效。');
      requireDevice(); signal.throwIfAborted();
      const reply = await bridge.getPodcast({ id });
      signal.throwIfAborted();
      return readPodcastDetail(reply, id);
    },
    async episodes(id: number, offset: number, limit: number, oldestFirst: boolean, signal: AbortSignal): Promise<CatalogEpisode[]> {
      if (!validID(id) || !Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > 100) {
        throw new Error('播客分页参数无效。');
      }
      requireDevice(); signal.throwIfAborted();
      const reply = await bridge.podcastEpisodes({ id, offset, limit, oldestFirst });
      signal.throwIfAborted();
      const rows = readLibrarySnapshot(reply);
      if (rows.length > limit || rows.some(row => row.podcastID !== id)) throw new Error('播客节目分页数据无效。');
      return rows;
    },
  };
}
