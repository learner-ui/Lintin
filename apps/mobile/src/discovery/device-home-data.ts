import type { HomeSurfaceData } from '../../../../web/app/dashboard/home/home-surface';
import type { HomeDiscoveryResponse } from '../../../../web/lib/discovery';
import type { CatalogEpisode } from '../library/catalog';
import { sharedLibraryEpisode } from '../library/shared-library-episode.ts';

export type DeviceHomeSources = {
  podcasts: (signal: AbortSignal) => Promise<NonNullable<HomeSurfaceData['podcasts']>>;
  updates: (signal: AbortSignal, state: 'updates') => Promise<CatalogEpisode[]>;
  discovery: (signal: AbortSignal) => Promise<HomeDiscoveryResponse>;
};

/** Web `loadHomeData` on device sources: independent reads; a failed one keeps its last snapshot. */
export async function loadDeviceHome(signal: AbortSignal, previous: HomeSurfaceData | undefined, sources: DeviceHomeSources): Promise<HomeSurfaceData> {
  const [podcasts, episodes, discovery] = await Promise.allSettled([
    sources.podcasts(signal),
    // Web requests `state=updates&sort=newest&limit=12`; the native partition is already newest first.
    sources.updates(signal, 'updates').then(items => items.slice(0, 12).map(sharedLibraryEpisode)),
    sources.discovery(signal),
  ]);
  signal.throwIfAborted();
  const failures = [podcasts, episodes, discovery].flatMap((result, index) => result.status === 'rejected'
    ? [{ resource: (['podcasts', 'episodes', 'discovery'] as const)[index], error: result.reason }] : []);
  return {
    podcasts: podcasts.status === 'fulfilled' ? podcasts.value : previous?.podcasts ?? null,
    episodes: episodes.status === 'fulfilled' ? episodes.value : previous?.episodes ?? null,
    discovery: discovery.status === 'fulfilled' ? discovery.value : previous?.discovery ?? null,
    failures,
  };
}
