import { readLibrarySnapshot } from './library-contract.ts';
import type { CatalogEpisode } from './catalog.ts';

type Neighbor = { id: number; title: string };
export type EpisodeMetadata = CatalogEpisode & { navigation: { previous: Neighbor | null; next: Neighbor | null }; related?: CatalogEpisode[] };

function readNeighbor(value: unknown, episodeID: number): Neighbor | null {
  if (value == null) return null;
  const row = value as Partial<Neighbor>;
  if (!Number.isSafeInteger(row.id) || Number(row.id) <= 0 || row.id === episodeID || typeof row.title !== 'string') {
    throw new Error('无效的相邻节目。');
  }
  return { id: row.id!, title: row.title };
}

type EpisodeReadBridge = { getEpisode(input: { episodeID: number }): Promise<unknown> };

export function readEpisodeResponse(value: unknown, episodeID: number): EpisodeMetadata {
  if (!value || typeof value !== 'object' || !('schemaVersion' in value) || value.schemaVersion !== 1
    || !('episode' in value)) throw new Error('本机单集返回了无效数据。');
  if (value.episode === null) throw new Error('本机没有这期节目。');
  const [episode] = readLibrarySnapshot({ episodes: [value.episode] });
  if (episode.id !== episodeID) throw new Error('本机单集身份不一致。');
  if (!episode.podcastID || !episode.userState) throw new Error('单集元数据不完整。');
  if (!('navigation' in value) || !value.navigation || typeof value.navigation !== 'object') throw new Error('无效的单集导航。');
  const navigation = value.navigation as Record<string, unknown>;
  const previous = readNeighbor(navigation.previous, episodeID), next = readNeighbor(navigation.next, episodeID);
  if (previous && previous.id === next?.id) throw new Error('无效的单集导航。');
  const related = 'related' in value ? readLibrarySnapshot({ episodes: value.related }) : [];
  return { ...episode, navigation: { previous, next }, related: related.filter(item => item.id !== episodeID) };
}

/** Read one identity, independently of Library membership; never fetch the whole catalog. */
export function createEpisodeReader(bridge: EpisodeReadBridge, requireDevice: () => void) {
  return async (episodeID: number, signal: AbortSignal): Promise<EpisodeMetadata> => {
    requireDevice();
    signal.throwIfAborted();
    if (!Number.isSafeInteger(episodeID) || episodeID <= 0) throw new Error('无效的节目。');
    const value = await bridge.getEpisode({ episodeID });
    signal.throwIfAborted();
    return readEpisodeResponse(value, episodeID);
  };
}
