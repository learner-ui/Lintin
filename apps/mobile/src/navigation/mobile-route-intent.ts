import { readContentLanguage } from '../../../../web/features/discovery/content-language';
import type { CreditBalance } from '../../../../web/features/accounts/credits';
import { warmAskHistory, warmSavedAsk } from '../ask/native-library-ask';
import { nativeClips } from '../clips/native-clips';
import { activeCloudCacheScope, cloudApi } from '../cloud/cloud-client';
import { warmCloudEpisodeDetail } from '../cloud/cloud-episode-detail';
import {
  createCloudSwrStore,
  DEFAULT_FRESH_TTL_MS,
  isValidCloudCacheScope,
  registerCloudScopeClearHandler,
} from '../cloud/cloud-persistent-cache';
import { warmCloudProviderConfig } from '../cloud/cloud-provider-config';
import {
  warmNativeCatalogOpen,
  warmNativeCollection,
  warmNativeCollections,
  warmNativeDiscoveryHome,
  warmNativeDiscoveryList,
} from '../discovery/native-discovery';
import { listDeviceEpisodes } from '../library/native-library';
import { useDeviceLibraryEpisodes } from '../library/use-device-library';
import { warmSavedListDetail, warmSavedLists } from '../lists/native-saved-lists';
import { warmLibraryPodcasts, warmPodcastDetail } from '../podcasts/native-podcast-catalog';
import {
  createMobileRouteIntentController,
  isUnmodifiedPrimaryClick,
  type MobileIntentTargets,
} from './mobile-route-intent-controller';

export { createMobileRouteIntentController, isUnmodifiedPrimaryClick, type MobileIntentTargets };

const cloudCreditsStore = createCloudSwrStore<{ credits: CreditBalance }>({
  namespace: 'shell-credits',
  readScope: activeCloudCacheScope,
  freshTtlMs: DEFAULT_FRESH_TTL_MS,
  maxMemoryEntries: 2,
  maxPersistentEntries: 1,
  maxEntryChars: 32_000,
  fetcher: () => cloudApi<{ credits: CreditBalance }>('/api/user/credits'),
});

registerCloudScopeClearHandler(() => {
  cloudCreditsStore.clear({ memoryOnly: true });
});

if (typeof window !== 'undefined') {
  window.addEventListener('pnlab:credits-updated', () => {
    cloudCreditsStore.markStale('credits');
  });
}

export async function readCachedCloudCredits(signal?: AbortSignal): Promise<CreditBalance> {
  const result = await cloudCreditsStore.read('credits', { signal });
  return result.credits;
}

export function warmCloudCredits(): void {
  cloudCreditsStore.warm('credits');
}

const defaultIntentController = createMobileRouteIntentController({
  hasActiveScope: () => isValidCloudCacheScope(activeCloudCacheScope()),
  readLanguage: readContentLanguage,
  warmHome: () => {
    warmNativeDiscoveryHome();
    warmLibraryPodcasts();
    void listDeviceEpisodes(undefined, 'updates', 12).catch(() => {});
  },
  warmAsk: warmAskHistory,
  warmSavedAsk,
  warmLibraryEpisodes: apiState => {
    useDeviceLibraryEpisodes.warm(apiState);
  },
  warmLibraryPodcasts,
  warmSavedLists,
  warmSavedListDetail,
  warmClips: () => {
    void nativeClips.list().catch(() => {});
  },
  warmEpisode: episodeID => {
    warmCloudEpisodeDetail(episodeID);
    warmCloudProviderConfig();
  },
  warmPodcast: warmPodcastDetail,
  warmCollections: () => warmNativeCollections(20),
  warmCollection: warmNativeCollection,
  warmTrending: (kind, category, language) => {
    warmNativeDiscoveryList({ kind, category, language });
  },
  warmBilling: warmCloudCredits,
  warmCatalogOpen: warmNativeCatalogOpen,
});

registerCloudScopeClearHandler(() => {
  defaultIntentController.clear();
});

export function warmMobileRouteData(href: string): boolean {
  return defaultIntentController.warm(href);
}
