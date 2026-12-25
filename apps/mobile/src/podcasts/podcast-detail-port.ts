import type { NamedList } from '../../../../web/app/dashboard/episodes/[id]/episode-types';
import type { PodcastDetailActionPort } from '../../../../web/app/dashboard/podcasts/[id]/podcast-detail-actions-surface';
import type { PodcastDetailData } from '../../../../web/app/dashboard/podcasts/[id]/podcast-detail-types';
import type { createSavedListsClient, DeviceSavedList } from '../lists/saved-lists-client';

type Dependencies = {
  lists: ReturnType<typeof createSavedListsClient>;
  podcast: (id: number, signal: AbortSignal) => Promise<PodcastDetailData>;
  copy: (id: number) => Promise<void>;
  share: (id: number) => Promise<void>;
};
const named = (list: DeviceSavedList): NamedList => ({ ...list, episode_count: list.episodeIDs.length });

/** Native commands behind the shared Podcast Detail actions; every write re-reads committed state. */
export function createPodcastDetailPort({ lists, podcast: read, copy, share }: Dependencies): PodcastDetailActionPort {
  return {
    update: async (podcast, update, signal) => {
      await lists.podcastState(podcast.id, update, signal);
      const refreshed = await read(podcast.id, signal).catch(() => podcast);
      return { ...refreshed, ...update };
    },
    lists: async signal => (await lists.all(signal)).map(named),
    assign: async (podcast, list, signal) => {
      if (list) await lists.movePodcast(podcast.id, list.id, signal);
      else if (podcast.list_id) await lists.removePodcast(podcast.id, podcast.list_id, signal);
      const refreshed = await read(podcast.id, signal).catch(() => podcast);
      return { ...refreshed, list_id: list?.id ?? null, list_name: list?.name ?? null };
    },
    create: async (draft, signal) => named(await lists.create(draft, signal)),
    copy: podcast => copy(podcast.id),
    share: podcast => share(podcast.id),
  };
}
