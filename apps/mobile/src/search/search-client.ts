import type { DirectorySearchPayload } from '../../../../packages/podcast-domain/src/content-search-core';
import type { DirectoryEpisode, DirectoryPodcast, SearchPayload } from '../../../../packages/podcast-domain/src/content-search-ranking';
import type { CatalogIdentity, CatalogResolution } from '../../../../web/app/dashboard/catalog/open/catalog-open-surface';

type Reply = { valueJSON?: string; value?: unknown };
export type SearchBridge = {
  searchLocal(input: { query: string; limit: number }): Promise<Reply>;
  searchDirectory(input: { query: string; country: string; podcastLimit: number; episodeLimit: number; expand: boolean }): Promise<Reply>;
  resolveCatalog(input: { kind: 'podcast' | 'episode'; collectionID: string; trackID?: string; country: string; confirmed: true }): Promise<Reply>;
};

const text = (value: unknown) => typeof value === 'string';
const optionalText = (value: unknown) => value == null || typeof value === 'string';
const optionalNumber = (value: unknown) => value == null || (typeof value === 'number' && Number.isFinite(value));
const positive = (value: unknown) => Number.isSafeInteger(value) && Number(value) > 0;
const digits = (value: unknown) => typeof value === 'string' && /^\d{1,32}$/.test(value);
const invalid = (what: string): never => { throw new Error(`本机搜索${what}格式无效。`); };
const array = (value: unknown) => Array.isArray(value) ? value as unknown[] : invalid('结果');

/** `/api/search` shape: titles, descriptions and transcript hits already on this device. */
export function readSearchPayload(value: unknown): SearchPayload {
  const payload = value as SearchPayload | null;
  if (!payload || !text(payload.query) || !payload.counts) invalid('结果');
  for (const episode of array(payload!.episodes) as SearchPayload['episodes']) {
    if (!positive(episode?.id) || !positive(episode.podcast_id) || !text(episode.title) || !text(episode.podcast_title)
      || !optionalText(episode.published_at) || !optionalText(episode.description) || !optionalText(episode.match_excerpt)
      || !optionalNumber(episode.duration_seconds) || !optionalText(episode.podcast_image_url) || ![0, 1].includes(episode.completed)
      || !['succeeded', 'missing'].includes(episode.transcript_status)) invalid('单集');
  }
  for (const podcast of array(payload!.podcasts) as SearchPayload['podcasts']) {
    if (!positive(podcast?.id) || !text(podcast.title) || !Number.isSafeInteger(podcast.episode_count) || !optionalText(podcast.author)
      || !optionalText(podcast.description) || !optionalText(podcast.image_url) || !optionalText(podcast.latest_published_at)) invalid('播客');
  }
  for (const hit of array(payload!.transcripts) as SearchPayload['transcripts']) {
    if (!positive(hit?.episode_id) || !text(hit.text) || !optionalNumber(hit.start_seconds) || !optionalNumber(hit.end_seconds)) invalid('逐字稿');
  }
  return payload!;
}

function readDirectoryPodcast(value: unknown): DirectoryPodcast {
  const podcast = value as DirectoryPodcast | null;
  if (!podcast || !digits(podcast.collection_id) || !text(podcast.title) || !optionalText(podcast.author) || !optionalText(podcast.image_url)
    || !optionalText(podcast.feed_url) || !optionalText(podcast.apple_url) || !optionalText(podcast.country)
    || (podcast.podcast_id != null && !positive(podcast.podcast_id))) invalid('目录播客');
  return podcast!;
}

function readDirectoryEpisode(value: unknown): DirectoryEpisode {
  const episode = value as DirectoryEpisode | null;
  if (!episode || !digits(episode.track_id) || !digits(episode.collection_id) || !text(episode.title) || !text(episode.podcast_title)
    || episode.source_provider !== 'apple' || episode.catalog_status !== 'directory' || !optionalText(episode.published_at)
    || !optionalText(episode.description) || !optionalNumber(episode.duration_seconds) || !optionalText(episode.image_url)
    || !optionalText(episode.enclosure_url) || !optionalText(episode.country)
    || (episode.episode_id != null && !positive(episode.episode_id)) || (episode.podcast_id != null && !positive(episode.podcast_id))) invalid('目录单集');
  return episode!;
}

/** Apple directory results the device fetched for the user's submitted query, mapped to local identities. */
export function readDirectoryPayload(value: unknown): DirectorySearchPayload {
  const payload = value as DirectorySearchPayload | null;
  if (!payload) invalid('目录');
  const errors = array(payload!.errors);
  if (!errors.every(text)) invalid('目录');
  return { podcasts: array(payload!.podcasts).map(readDirectoryPodcast), episodes: array(payload!.episodes).map(readDirectoryEpisode),
    errors: errors as string[], ...(payload!.sources ? { sources: payload!.sources } : {}) };
}

export function readCatalogResolution(value: unknown, identity: CatalogIdentity): CatalogResolution {
  const resolution = value as CatalogResolution | null;
  if (!resolution || resolution.kind !== identity.kind || !positive(resolution.podcast_id) || !text(resolution.catalog_status)
    || (identity.kind === 'episode' ? !positive(resolution.episode_id) : resolution.episode_id != null)) {
    throw new Error('目录结果没有返回可打开的本地身份。');
  }
  return resolution;
}

/** Web limits: 100 local hits; 50 podcasts and 100 episodes per directory request; storefront `cn` first. */
export function createSearchClient(bridge: SearchBridge, requireDevice: () => void) {
  async function request<T>(signal: AbortSignal | undefined, run: () => Promise<Reply>, parse: (value: unknown) => T): Promise<T> {
    requireDevice(); signal?.throwIfAborted();
    const reply = await run(); signal?.throwIfAborted();
    return parse('value' in reply && reply.value !== undefined ? reply.value : JSON.parse(reply.valueJSON ?? 'null'));
  }
  return {
    local: (query: string, signal?: AbortSignal) => request(signal, () => bridge.searchLocal({ query, limit: 100 }), readSearchPayload),
    directory: (query: string, expand: boolean, signal?: AbortSignal) => request(signal,
      () => bridge.searchDirectory({ query, country: 'cn', podcastLimit: 50, episodeLimit: 100, expand }), readDirectoryPayload),
    resolve: (identity: CatalogIdentity, signal?: AbortSignal) => request(signal, () => bridge.resolveCatalog({ kind: identity.kind,
      collectionID: identity.collectionId, ...(identity.kind === 'episode' ? { trackID: identity.trackId } : {}), country: identity.country,
      confirmed: true }), value => readCatalogResolution(value, identity)),
  };
}
