import { useCallback, useEffect, useMemo, useState } from 'react';
import { useLanguage } from '../../../../web/components/LanguageProvider';
import { useDiscoveryResource } from '../../../../web/features/discovery/use-discovery-cache';
import type { HomeSurfaceData, HomeSurfaceResource } from '../../../../web/app/dashboard/home/home-surface';
import type { DiscoveryListRequest, DiscoveryListResource } from '../../../../web/app/dashboard/trending/discovery-page-surface';
import type { EditorialCollectionsResource } from '../../../../web/app/dashboard/collections/collections-surface';
import type { EditorialCollectionResource } from '../../../../web/app/dashboard/collections/[id]/collection-detail-surface';
import type { DiscoveryEpisode, DiscoveryPodcast } from '../../../../web/lib/discovery';
import { activeCloudScope } from '../cloud/cloud-client';
import { listDeviceEpisodes } from '../library/native-library';
import { nativePodcastCatalog } from '../podcasts/native-podcast-catalog';
import { loadDeviceHome } from './device-home-data';
import { nativeDiscovery, onDiscoveryChanged } from './native-discovery';

const loadHome = (signal: AbortSignal, previous: HomeSurfaceData | undefined) =>
  loadDeviceHome(signal, previous, { podcasts: nativePodcastCatalog.list, updates: s => listDeviceEpisodes(s, 'updates', 12), discovery: nativeDiscovery.home });

/** A finished native metadata refresh re-reads the open page's local snapshot. */
function useRefreshOnDiscovery(retry: () => unknown) {
  useEffect(() => onDiscoveryChanged(() => { void retry(); }), [retry]);
}

export function useDeviceHome(): HomeSurfaceResource {
  const scope = activeCloudScope() ?? 'local';
  const resource = useDiscoveryResource(`device:${scope}:home`, loadHome);
  const { text } = useLanguage();
  const [refreshError, setRefreshError] = useState(false);
  useRefreshOnDiscovery(resource.retry);
  const retry = useCallback(async () => {
    setRefreshError(false);
    try { await nativeDiscovery.refresh(); } catch { setRefreshError(true); }
    await resource.retry();
  }, [resource.retry]);
  return { ...resource, retry, error: refreshError ? text('暂时无法刷新推荐内容，请重试。', 'Recommendations could not refresh. Try again.') : resource.error };
}

/** Same limits as the Web page requests: 100 podcasts / popular episodes, 60 latest. */
export function useDeviceDiscoveryList({ kind, category, language }: DiscoveryListRequest): DiscoveryListResource {
  const scope = activeCloudScope() ?? 'local';
  const loader = useMemo(() => (signal: AbortSignal): Promise<DiscoveryEpisode[] | DiscoveryPodcast[]> => kind === 'podcasts'
    ? nativeDiscovery.podcasts(100, category, language, signal)
    : nativeDiscovery.episodes(kind === 'latest' ? 'latest' : 'popular', kind === 'latest' ? 60 : 100, category, language, signal),
  [kind, category, language]);
  const resource = useDiscoveryResource(`device:${scope}:discovery:${kind}:${category ?? ''}:${language}`, loader);
  useRefreshOnDiscovery(resource.retry);
  return resource;
}

const loadCollections = (signal: AbortSignal) => nativeDiscovery.collections(20, signal);
export function useDeviceCollections(): EditorialCollectionsResource {
  const scope = activeCloudScope() ?? 'local';
  const resource = useDiscoveryResource(`device:${scope}:collections`, loadCollections);
  useRefreshOnDiscovery(resource.retry);
  return resource;
}

export function useDeviceCollection(collectionId: string): EditorialCollectionResource {
  const scope = activeCloudScope() ?? 'local';
  const loader = useMemo(() => (signal: AbortSignal) => nativeDiscovery.collection(collectionId, signal), [collectionId]);
  const resource = useDiscoveryResource(`device:${scope}:collection:${collectionId}`, loader);
  useRefreshOnDiscovery(resource.retry);
  return resource;
}
