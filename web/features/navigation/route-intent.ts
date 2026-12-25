const EPISODE_VIEWS_TO_API_STATE: Record<string, string> = {
  inbox: "inbox",
  updates: "updates",
  stars: "starred",
  read: "read",
  process: "processing",
  history: "history",
  imports: "imports",
  uploads: "uploads",
};

export type RoutePrefetcher = { prefetch: (href: string) => void };

export type RouteWarmTargets = {
  betaReadOnly?: boolean;
  readLanguage: () => string;
  warmEpisode: (episodeId: number) => void;
  warmPodcast: (podcastId: number) => void;
  warmHome: () => void;
  warmDiscoveryPath: (apiPath: string) => void;
  warmLibraryEpisodes: (apiState: string) => void;
};

export type PrimaryClickLike = {
  button?: number;
  defaultPrevented?: boolean;
  metaKey?: boolean;
  ctrlKey?: boolean;
  shiftKey?: boolean;
  altKey?: boolean;
};

export function isUnmodifiedPrimaryClick(event: PrimaryClickLike, target?: string): boolean {
  if (event.defaultPrevented) return false;
  if (typeof event.button === "number" && event.button !== 0) return false;
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return false;
  if (target && target !== "_self") return false;
  return true;
}

export function normalizeInternalDashboardHref(href: string): URL | null {
  if (!href || !href.startsWith("/") || href.startsWith("//")) return null;
  try {
    const parsed = new URL(href, "http://pnlab.local");
    if (!parsed.pathname.startsWith("/dashboard")) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function createRouteIntentController(
  targets: RouteWarmTargets,
  options?: { prefetchTtlMs?: number; warmCooldownMs?: number; maxEntries?: number; now?: () => number },
) {
  const prefetchTtlMs = options?.prefetchTtlMs ?? 60_000;
  const warmCooldownMs = options?.warmCooldownMs ?? 4_000;
  const maxEntries = options?.maxEntries ?? 96;
  const now = options?.now ?? Date.now;
  const prefetchedAt = new Map<string, number>();
  const warmedAt = new Map<string, number>();

  function touchBounded(map: Map<string, number>, key: string, timestamp: number, ttlMs: number): boolean {
    const previous = map.get(key);
    if (previous !== undefined && timestamp - previous < ttlMs) return false;
    map.delete(key);
    map.set(key, timestamp);
    while (map.size > maxEntries) map.delete(map.keys().next().value!);
    return true;
  }

  return {
    prefetch(router: RoutePrefetcher, href: string): boolean {
      const parsed = normalizeInternalDashboardHref(href);
      if (!parsed) return false;
      const key = `${parsed.pathname}${parsed.search}`;
      if (!touchBounded(prefetchedAt, key, now(), prefetchTtlMs)) return false;
      router.prefetch(key);
      return true;
    },
    warmData(href: string): boolean {
      const parsed = normalizeInternalDashboardHref(href);
      if (!parsed) return false;
      const key = `${parsed.pathname}${parsed.search}`;
      if (!touchBounded(warmedAt, key, now(), warmCooldownMs)) return false;

      const { pathname, searchParams } = parsed;
      const episodeMatch = pathname.match(/^\/dashboard\/episodes\/(\d+)$/);
      if (episodeMatch) {
        const id = Number(episodeMatch[1]);
        if (Number.isSafeInteger(id) && id > 0) targets.warmEpisode(id);
        return true;
      }

      if (targets.betaReadOnly) return false;

      const podcastMatch = pathname.match(/^\/dashboard\/podcasts\/(\d+)$/);
      if (podcastMatch) {
        const id = Number(podcastMatch[1]);
        if (Number.isSafeInteger(id) && id > 0) targets.warmPodcast(id);
        return true;
      }

      if (pathname === "/dashboard/home") {
        targets.warmHome();
        return true;
      }

      if (pathname === "/dashboard/collections") {
        targets.warmDiscoveryPath("/api/discovery/collections?limit=100");
        return true;
      }

      const collectionMatch = pathname.match(/^\/dashboard\/collections\/([^/]+)$/);
      if (collectionMatch) {
        const slug = decodeURIComponent(collectionMatch[1]);
        if (slug) targets.warmDiscoveryPath(`/api/discovery/collections/${encodeURIComponent(slug)}`);
        return true;
      }

      if (pathname === "/dashboard/podcasts") {
        targets.warmDiscoveryPath("/api/podcasts");
        return true;
      }

      const trendingMatch = pathname.match(/^\/dashboard\/trending\/(episodes|podcasts|latest)$/);
      if (trendingMatch) {
        const kind = trendingMatch[1];
        const category = searchParams.get("category");
        const language = targets.readLanguage();
        const categoryQuery = `${category ? `&category=${encodeURIComponent(category)}` : ""}&language=${language}`;
        const apiPath = kind === "podcasts"
          ? `/api/discovery/podcasts?limit=100${categoryQuery}`
          : `/api/discovery/episodes?kind=${kind === "latest" ? "latest" : "popular"}&limit=${kind === "latest" ? 60 : 100}${categoryQuery}`;
        targets.warmDiscoveryPath(apiPath);
        return true;
      }

      if (pathname === "/dashboard/episodes") {
        const view = searchParams.get("view") || "inbox";
        if (view === "downloads") return false;
        const apiState = EPISODE_VIEWS_TO_API_STATE[view] || "inbox";
        targets.warmLibraryEpisodes(apiState);
        return true;
      }

      return false;
    },
  };
}
