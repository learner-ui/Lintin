import { createContext, useContext, useState } from 'react';
import type { EpisodeListItem } from '../../../../packages/podcast-domain/src/library-episode';
import { PodcastDetailSurface, type PodcastDetailActionProps } from '../../../../web/app/dashboard/podcasts/[id]/podcast-detail-surface';
import { PodcastDetailActionsSurface } from '../../../../web/app/dashboard/podcasts/[id]/podcast-detail-actions-surface';
import type { CatalogEpisode } from '../library/catalog';
import { onPodcastCatalogRefreshed, refreshDeviceFeed } from '../library/native-library';
import { copyPodcastFeed, nativeSavedLists, sharePodcastFeed } from '../lists/native-saved-lists';
import { MobilePodcastEpisode } from './MobilePodcastEpisode';
import { nativePodcastCatalog } from './native-podcast-catalog';
import { createPodcastDetailPort } from './podcast-detail-port';
import { createDevicePodcastCatalog, invalidateDevicePodcastCatalogMemory } from './use-device-podcast-catalog';
import './podcast-detail-styles';

onPodcastCatalogRefreshed(podcastID => {
  invalidateDevicePodcastCatalogMemory(podcastID);
});

const actionPort = createPodcastDetailPort({
  lists: nativeSavedLists, podcast: nativePodcastCatalog.podcast, copy: copyPodcastFeed, share: sharePodcastFeed,
});
const Records = createContext<Map<number, CatalogEpisode> | null>(null);

function DevicePodcastActions(props: PodcastDetailActionProps) {
  return <PodcastDetailActionsSurface {...props} port={actionPort} />;
}

function DevicePodcastEpisodeRow({ episode }: { episode: EpisodeListItem }) {
  const record = useContext(Records)?.get(episode.id);
  return record ? <MobilePodcastEpisode item={episode} record={record} /> : null;
}

/** Shared Web Podcast Detail; the route keys this component by podcast identity. */
export function DevicePodcastDetail({ podcastId }: { podcastId: number }) {
  const [catalog] = useState(() => {
    const records = new Map<number, CatalogEpisode>();
    return { records, useCatalog: createDevicePodcastCatalog({ client: nativePodcastCatalog, refresh: refreshDeviceFeed, records }) };
  });
  return <Records.Provider value={catalog.records}>
    <PodcastDetailSurface podcastId={podcastId} useCatalog={catalog.useCatalog} Actions={DevicePodcastActions} EpisodeRow={DevicePodcastEpisodeRow} />
  </Records.Provider>;
}
