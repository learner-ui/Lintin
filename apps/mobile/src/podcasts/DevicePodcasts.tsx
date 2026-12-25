import { useDiscoveryResource } from '../../../../web/features/discovery/use-discovery-cache';
import { PodcastsLibrarySurface, type PodcastsLibraryRowProps } from '../../../../web/app/dashboard/podcasts/podcasts-library-surface';
import { LibraryPodcastRowSurface, type PodcastRowPort } from '../../../../web/app/dashboard/podcasts/library-podcast-row-surface';
import type { LibraryPodcast } from '../../../../web/app/dashboard/podcasts/library-podcast-types';
import { activeCloudScope } from '../cloud/cloud-client';
import { nativeSavedLists, shareListPodcast, sharePodcastFeed } from '../lists/native-saved-lists';
import { createListPodcastPort } from '../lists/list-podcast-port';
import { nativePodcastCatalog } from './native-podcast-catalog';

// Outside a list the row shares the podcast's own title + RSS, like Podcast Detail; no device-local URL.
const rowPort: PodcastRowPort = {
  ...createListPodcastPort(nativeSavedLists, shareListPodcast),
  share: async podcast => {
    if (!podcast.id) throw new Error('缺少播客身份，请刷新。');
    await sharePodcastFeed(podcast.id);
  },
};
const loadPodcasts = (signal: AbortSignal) => nativePodcastCatalog.list(signal);

function useDevicePodcasts() {
  const scope = activeCloudScope() ?? 'local';
  return useDiscoveryResource<LibraryPodcast[]>(`native:${scope}:library-podcasts`, loadPodcasts);
}

function DevicePodcastRow({ podcast, onPodcastChange }: PodcastsLibraryRowProps) {
  return <LibraryPodcastRowSurface podcast={podcast} onPodcastChange={onPodcastChange} port={rowPort} />;
}

/** Library / Podcasts: the shared Web index over the native repository. */
export function DevicePodcasts() {
  return <PodcastsLibrarySurface usePodcasts={useDevicePodcasts} Row={DevicePodcastRow} />;
}
