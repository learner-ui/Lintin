import { EPISODE_API_STATE, EPISODE_VIEWS, type EpisodeView } from '../../../../web/app/dashboard/episodes/library-episode-selection.ts';
import { isUnmodifiedPrimaryClick, normalizeInternalDashboardHref } from '../../../../web/features/navigation/route-intent.ts';

export { isUnmodifiedPrimaryClick };

export type MobileIntentTargets = {
  hasActiveScope: () => boolean;
  readLanguage: () => 'all' | 'en' | 'zh' | 'ja' | 'ko';
  warmHome: () => void;
  warmAsk: () => void;
  warmSavedAsk: (id: string) => void;
  warmLibraryEpisodes: (apiState: string) => void;
  warmLibraryPodcasts: () => void;
  warmSavedLists: () => void;
  warmSavedListDetail: (id: number) => void;
  warmClips: () => void;
  warmEpisode: (episodeID: number) => void;
  warmPodcast: (podcastID: number) => void;
  warmCollections: () => void;
  warmCollection: (id: string) => void;
  warmTrending: (kind: 'episodes' | 'podcasts' | 'latest', category: string | null, language: 'all' | 'en' | 'zh' | 'ja' | 'ko') => void;
  warmBilling: () => void;
  warmCatalogOpen?: (identity: {
    kind: 'podcast' | 'episode';
    collectionId: string;
    trackId: string;
    country: string;
  }) => void;
};

export function createMobileRouteIntentController(
  targets: MobileIntentTargets,
  options?: { warmCooldownMs?: number; maxEntries?: number; now?: () => number },
) {
  const warmCooldownMs = options?.warmCooldownMs ?? 4_000;
  const maxEntries = options?.maxEntries ?? 96;
  const now = options?.now ?? Date.now;
  const warmedAt = new Map<string, number>();

  function touchCooldown(key: string): boolean {
    const timestamp = now();
    const previous = warmedAt.get(key);
    if (previous !== undefined && timestamp - previous < warmCooldownMs) {
      return false;
    }
    warmedAt.delete(key);
    warmedAt.set(key, timestamp);
    while (warmedAt.size > maxEntries) {
      const oldest = warmedAt.keys().next().value;
      if (oldest === undefined) break;
      warmedAt.delete(oldest);
    }
    return true;
  }

  function warm(rawHref: string): boolean {
    if (!targets.hasActiveScope()) return false;
    const cleanHref = rawHref.startsWith('#') ? rawHref.slice(1) : rawHref;
    const parsed = normalizeInternalDashboardHref(cleanHref);
    if (!parsed) return false;
    const key = `${parsed.pathname}${parsed.search}`;
    if (!touchCooldown(key)) return false;

    const { pathname, searchParams } = parsed;

    if (pathname === '/dashboard/home') {
      targets.warmHome();
      return true;
    }

    if (pathname === '/dashboard/ask' || pathname === '/dashboard/ask/history') {
      targets.warmAsk();
      return true;
    }

    const answerMatch = /^\/dashboard\/answer\/([^/]+)$/.exec(pathname);
    if (answerMatch) {
      const id = decodeURIComponent(answerMatch[1]);
      if (id) targets.warmSavedAsk(id);
      return true;
    }

    if (pathname === '/dashboard/episodes') {
      const requested = searchParams.get('view');
      const view: EpisodeView = EPISODE_VIEWS.includes(requested as EpisodeView)
        ? (requested as EpisodeView)
        : 'inbox';
      targets.warmLibraryEpisodes(EPISODE_API_STATE[view]);
      return true;
    }

    const episodeMatch = /^\/dashboard\/episodes\/(\d+)$/.exec(pathname);
    if (episodeMatch) {
      const id = Number(episodeMatch[1]);
      if (Number.isSafeInteger(id) && id > 0) targets.warmEpisode(id);
      return true;
    }

    if (pathname === '/dashboard/podcasts') {
      targets.warmLibraryPodcasts();
      return true;
    }

    const podcastMatch = /^\/dashboard\/podcasts\/(\d+)$/.exec(pathname);
    if (podcastMatch) {
      const id = Number(podcastMatch[1]);
      if (Number.isSafeInteger(id) && id > 0) targets.warmPodcast(id);
      return true;
    }

    if (pathname === '/dashboard/lists') {
      targets.warmSavedLists();
      return true;
    }

    const listMatch = /^\/dashboard\/lists\/(\d+)$/.exec(pathname);
    if (listMatch) {
      const id = Number(listMatch[1]);
      if (Number.isSafeInteger(id) && id > 0) targets.warmSavedListDetail(id);
      return true;
    }

    if (pathname === '/dashboard/clips') {
      targets.warmClips();
      return true;
    }

    if (pathname === '/dashboard/collections') {
      targets.warmCollections();
      return true;
    }

    const collectionMatch = /^\/dashboard\/collections\/([^/]+)$/.exec(pathname);
    if (collectionMatch) {
      const slug = decodeURIComponent(collectionMatch[1]);
      if (slug) targets.warmCollection(slug);
      return true;
    }

    const trendingMatch = /^\/dashboard\/trending\/(episodes|podcasts|latest)$/.exec(pathname);
    if (trendingMatch) {
      const kind = trendingMatch[1] as 'episodes' | 'podcasts' | 'latest';
      targets.warmTrending(kind, searchParams.get('category'), targets.readLanguage());
      return true;
    }

    if (pathname === '/dashboard/billing') {
      targets.warmBilling();
      return true;
    }

    if (pathname === '/dashboard/catalog/open' && targets.warmCatalogOpen) {
      const kind = (searchParams.get('kind') || '').trim();
      const collectionId = (searchParams.get('collection_id') || '').trim();
      const trackId = (searchParams.get('track_id') || '').trim();
      const country = (searchParams.get('country') || 'cn').trim();
      if (
        (kind === 'podcast' || kind === 'episode')
        && /^\d+$/.test(collectionId)
        && (kind === 'podcast' || /^\d+$/.test(trackId))
        && /^[a-zA-Z]{2}$/.test(country)
      ) {
        targets.warmCatalogOpen({ kind, collectionId, trackId, country });
        return true;
      }
    }

    return false;
  }

  function clear(): void {
    warmedAt.clear();
  }

  return {
    warm,
    clear,
  };
}
