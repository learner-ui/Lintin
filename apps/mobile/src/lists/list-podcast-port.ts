import type { PodcastRowPort } from '../../../../web/app/dashboard/podcasts/library-podcast-row-surface';
import type { createSavedListsClient } from './saved-lists-client';

export function createListPodcastPort(client: ReturnType<typeof createSavedListsClient>, share: (id: number, listID: number) => Promise<void>): PodcastRowPort {
  return {
    update: async (podcast, update, signal) => {
      if (!podcast.id) throw new Error('缺少播客身份。');
      await client.podcastState(podcast.id, update, signal);
      return { ...podcast, ...update };
    },
    lists: async signal => (await client.all(signal ?? new AbortController().signal)).map(list => ({ ...list, episode_count: list.episodeIDs.length })),
    create: async (draft, signal) => {
      const list = await client.create(draft, signal);
      return { ...list, episode_count: list.episodeIDs.length };
    },
    assign: async (podcast, list, signal) => {
      if (!podcast.id) throw new Error('缺少播客身份。');
      if (list) await client.movePodcast(podcast.id, list.id, signal);
      else if (podcast.list_id) await client.removePodcast(podcast.id, podcast.list_id, signal);
    },
    share: async podcast => {
      if (!podcast.id || !podcast.list_id) throw new Error('缺少播客或列表身份，请刷新。');
      await share(podcast.id, podcast.list_id);
    },
  };
}
