import type { DiscoveryCollection, DiscoveryEpisode, DiscoveryPodcast, HomeDiscoveryResponse } from '../../../../web/lib/discovery';

type Reply = { valueJSON?: string; value?: unknown };
type ShareReply = { completed?: boolean };
export type DiscoveryLanguage = 'all' | 'en' | 'zh' | 'ja' | 'ko';
export type DiscoveryBridge = {
  home(): Promise<Reply>;
  refresh(): Promise<void>;
  podcasts(input: { limit: number; category?: string; language: DiscoveryLanguage }): Promise<Reply>;
  episodes(input: { kind: 'popular' | 'latest'; limit: number; category?: string; language: DiscoveryLanguage }): Promise<Reply>;
  collections(input: { limit: number }): Promise<Reply>;
  collection(input: { id: string }): Promise<Reply>;
  shareCollection(input: { id: string }): Promise<ShareReply>;
};

const STATUSES = new Set(['CATALOGED', 'QUEUED', 'PROCESSING', 'SEARCHABLE', 'FAILED', 'STALE']);
const positive = (value: unknown) => Number.isSafeInteger(value) && Number(value) > 0;
const text = (value: unknown) => typeof value === 'string';
const optionalText = (value: unknown) => value == null || typeof value === 'string';
const optionalNumber = (value: unknown) => value == null || (typeof value === 'number' && Number.isFinite(value));
const optionalInteger = (value: unknown) => value == null || Number.isSafeInteger(value);
const invalid = (what: string): never => { throw new Error(`本机发现${what}格式无效。`); };

export function readDiscoveryEpisode(value: unknown): DiscoveryEpisode {
  const item = value as DiscoveryEpisode | null;
  if (!item || !positive(item.id) || !positive(item.podcast_id) || !text(item.title) || !text(item.published_at)
    || !text(item.podcast_title) || !STATUSES.has(item.processing_status) || !optionalText(item.description)
    || !optionalNumber(item.duration_seconds) || !optionalText(item.podcast_image_url) || !optionalText(item.episode_image_url)
    || !optionalText(item.category) || !optionalInteger(item.podcast_rank) || !optionalText(item.source_storefront)
    || !optionalInteger(item.source_rank) || !optionalText(item.source_provider) || !optionalNumber(item.source_score)) invalid('单集');
  return item!;
}

export function readDiscoveryPodcast(value: unknown): DiscoveryPodcast {
  const item = value as DiscoveryPodcast | null;
  if (!item || !positive(item.id) || !text(item.title) || !text(item.feed_url) || !Number.isSafeInteger(item.episode_count)
    || item.episode_count < 0 || !positive(item.rank) || !optionalText(item.author) || !optionalText(item.image_url)
    || !optionalText(item.latest_published_at) || !optionalText(item.category) || !optionalText(item.source_storefront)
    || !optionalInteger(item.source_rank) || !optionalText(item.source_provider) || !optionalNumber(item.source_score)) invalid('播客');
  return item!;
}

function list<T>(value: unknown, read: (item: unknown) => T, id: (item: T) => number | string): T[] {
  if (!Array.isArray(value)) invalid('列表');
  const items = (value as unknown[]).map(read);
  if (new Set(items.map(id)).size !== items.length) throw new Error('本机发现内容身份重复。');
  return items;
}

export function readDiscoveryCollection(value: unknown): DiscoveryCollection {
  const item = value as DiscoveryCollection | null;
  if (!item || !text(item.id) || !/^[a-z0-9][a-z0-9_-]{0,63}$/.test(item.id) || !text(item.name) || !text(item.selection_basis)
    || !Number.isSafeInteger(item.episode_count) || !optionalText(item.description) || !optionalText(item.image_url)
    || !optionalText(item.curator_name)) invalid('合集');
  const episodes = list(item!.episodes, readDiscoveryEpisode, episode => episode.id);
  if (item!.episode_count < episodes.length) invalid('合集');
  return { ...item!, episodes };
}

export function readHomeDiscovery(value: unknown): HomeDiscoveryResponse {
  const home = value as HomeDiscoveryResponse | null;
  const metadata = home?.metadata;
  if (home?.refreshing !== undefined && typeof home.refreshing !== 'boolean') invalid('刷新状态');
  if (home?.refresh_failed !== undefined && typeof home.refresh_failed !== 'boolean') invalid('刷新状态');
  if (!home || !metadata || !Number.isSafeInteger(metadata.public_podcast_count) || !Number.isSafeInteger(metadata.public_episode_count)
    || !Number.isSafeInteger(metadata.source_count) || !Array.isArray(metadata.storefronts) || !Array.isArray(metadata.providers)
    || !Array.isArray(metadata.source_snapshots) || typeof metadata.ranking_basis !== 'object' || metadata.ranking_basis === null) invalid('首页');
  return {
    ...(home!.refreshing === undefined ? {} : { refreshing: home!.refreshing === true }),
    ...(home!.refresh_failed === undefined ? {} : { refresh_failed: home!.refresh_failed === true }),
    collections: list(home!.collections, readDiscoveryCollection, item => item.id),
    for_you: list(home!.for_you, readDiscoveryEpisode, item => item.id),
    popular_episodes: list(home!.popular_episodes, readDiscoveryEpisode, item => item.id),
    popular_podcasts: list(home!.popular_podcasts, readDiscoveryPodcast, item => item.id),
    latest: list(home!.latest, readDiscoveryEpisode, item => item.id),
    metadata: metadata!,
  };
}

/** Reads of the device's public discovery snapshot; aborting a view suppresses a late reply. */
export function createDiscoveryClient(bridge: DiscoveryBridge, requireDevice: () => void) {
  async function request<T>(signal: AbortSignal | undefined, run: () => Promise<Reply>, parse: (value: unknown) => T): Promise<T> {
    requireDevice(); signal?.throwIfAborted();
    const reply = await run(); signal?.throwIfAborted();
    return parse('value' in reply && reply.value !== undefined ? reply.value : JSON.parse(reply.valueJSON ?? 'null'));
  }
  const filters = (limit: number, category: string | null, language: DiscoveryLanguage) => {
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100 || (category != null && (category.length < 1 || category.length > 80))) {
      throw new Error('发现请求无效。');
    }
    return { limit, language, ...(category ? { category } : {}) };
  };
  return {
    refresh: () => { requireDevice(); return bridge.refresh(); },
    home: (signal?: AbortSignal) => request(signal, () => bridge.home(), readHomeDiscovery),
    podcasts: (limit: number, category: string | null, language: DiscoveryLanguage, signal?: AbortSignal) => {
      const input = filters(limit, category, language);
      return request(signal, () => bridge.podcasts(input), value => list(value, readDiscoveryPodcast, item => item.id));
    },
    episodes: (kind: 'popular' | 'latest', limit: number, category: string | null, language: DiscoveryLanguage, signal?: AbortSignal) => {
      const input = { kind, ...filters(limit, category, language) };
      return request(signal, () => bridge.episodes(input), value => list(value, readDiscoveryEpisode, item => item.id));
    },
    collections: (limit: number, signal?: AbortSignal) => {
      const input = { limit: filters(limit, null, 'all').limit };
      return request(signal, () => bridge.collections(input), value => list(value, readDiscoveryCollection, item => item.id));
    },
    collection: (id: string, signal?: AbortSignal) => {
      const normalized = id.trim().toLowerCase();
      if (!/^[a-z0-9][a-z0-9_-]{0,63}$/.test(normalized)) throw new Error('合集身份无效。');
      return request(signal, () => bridge.collection({ id: normalized }), value => {
        const collection = readDiscoveryCollection(value);
        if (collection.id !== normalized) throw new Error('合集身份不一致。');
        return collection;
      });
    },
    /** A dismissed Share Sheet is a cancellation, like Web `navigator.share` AbortError. */
    async shareCollection(id: string) {
      requireDevice();
      const reply = await bridge.shareCollection({ id });
      if (reply?.completed === false) throw new DOMException('Share cancelled', 'AbortError');
    },
  };
}
