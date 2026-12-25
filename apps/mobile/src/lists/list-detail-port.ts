import type { Collection, CollectionPort } from '../../../../web/app/dashboard/lists/[id]/collection-detail-surface';
import type { CatalogEpisode } from '../library/catalog';
import type { createSavedListsClient } from './saved-lists-client';
import { sharedLibraryEpisode } from '../library/shared-library-episode.ts';
import type { LibraryClip } from '../../../../web/app/dashboard/clips/library-clip-types';

export type ListDetailDependencies = {
  lists: ReturnType<typeof createSavedListsClient>;
  episode: (id: number, signal: AbortSignal) => Promise<CatalogEpisode>;
  episodes: (signal: AbortSignal) => Promise<CatalogEpisode[]>;
  enqueue: (id: number) => Promise<unknown>;
  deleted: () => void;
  /** Native Clip cards; membership comes from the list's own clipIDs order. */
  clips?: (signal: AbortSignal) => Promise<LibraryClip[]>;
  review?: (clips: LibraryClip[]) => void;
};
export function createListDetailPort(id: number, dependencies: ListDetailDependencies) {
    const catalog = new Map<number, CatalogEpisode>();
    const read = async (signal: AbortSignal): Promise<Collection> => {
      const list = await dependencies.lists.read(id, signal);
      const episodes = await Promise.all(list.episodeIDs.map(episodeID => dependencies.episode(episodeID, signal)));
      const podcasts = list.podcastIDs.length ? await dependencies.lists.podcasts(id, signal) : [];
      const all = list.clipIDs.length && dependencies.clips ? await dependencies.clips(signal) : [];
      const byID = new Map(all.filter(clip => clip.list_id === id).map(clip => [clip.id, clip]));
      if (list.clipIDs.some(clipID => !byID.has(clipID))) throw new Error('列表片段已变更，请刷新。');
      const clips = list.clipIDs.flatMap(clipID => byID.get(clipID) ?? []);
      signal.throwIfAborted(); episodes.forEach(episode => catalog.set(episode.id, episode));
      return { ...list, episode_count: episodes.length, podcast_count: podcasts.length, clip_count: clips.length,
        podcasts: podcasts.map(podcast => ({ ...podcast, list_id: id, list_name: list.name })), clips, episodes: episodes.map(sharedLibraryEpisode) };
    };
    const port: CollectionPort = {
      read,
      episodes: async signal => (await dependencies.episodes(signal)).map(sharedLibraryEpisode),
      add: async (episodeID, signal) => { await dependencies.lists.moveEpisode(episodeID, id, signal); return read(signal); },
      queue: async (episodes, signal) => {
        for (const episode of episodes) { signal.throwIfAborted(); await dependencies.enqueue(episode.id); }
        signal.throwIfAborted();
      },
      remove: async signal => { await dependencies.lists.delete(id, signal); dependencies.deleted(); },
      save: async (draft, signal) => { await dependencies.lists.update(id, draft, signal); return read(signal); },
      review: clips => { if (!dependencies.review) throw new Error('Clip 回顾尚未接入。'); dependencies.review(clips); },
    };
    const removeMember = async (episodeID: number, signal: AbortSignal) => {
      await dependencies.lists.removeEpisode(episodeID, id, signal);
      return read(signal);
    };
    return { port, catalog, removeMember };
}
