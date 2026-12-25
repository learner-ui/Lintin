"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { startTransition, useMemo } from "react";
import { usePublicBrowsing } from "../../../../features/accounts/session-context";
import { prefetchWebRoute, warmWebRouteData } from "../../../../features/navigation/web-route-intent";
import { api } from "../../../../lib/api";
import { catalogIdentityCacheKey, readCatalogOpenCache, rememberCatalogOpenCache } from "./catalog-open-cache";
import { CatalogOpenSurface, type CatalogOpenPort, type CatalogResolution } from "./catalog-open-surface";

function resolvedTargetPath(resolution: CatalogResolution): string | null {
  if (resolution.kind === "podcast" && Number.isSafeInteger(resolution.podcast_id) && resolution.podcast_id > 0) {
    return `/dashboard/podcasts/${resolution.podcast_id}`;
  }
  if (resolution.kind === "episode" && Number.isSafeInteger(resolution.episode_id) && Number(resolution.episode_id) > 0) {
    return `/dashboard/episodes/${resolution.episode_id}`;
  }
  return null;
}

export default function CatalogOpen() {
  const router = useRouter();
  const guest = usePublicBrowsing();
  const searchParams = useSearchParams();
  const port = useMemo<CatalogOpenPort>(() => ({
    resolve: async (identity, signal) => {
      const cacheKey = catalogIdentityCacheKey(identity);
      const cached = readCatalogOpenCache(cacheKey);
      const resolution = cached ?? await api<CatalogResolution>("/api/apple/catalog/resolve", {
        method: "POST",
        signal,
        body: JSON.stringify({
          kind: identity.kind,
          collection_id: identity.collectionId,
          track_id: identity.kind === "episode" ? identity.trackId : undefined,
          country: identity.country,
        }),
      });
      if (!cached) rememberCatalogOpenCache(cacheKey, resolution);
      const targetPath = resolvedTargetPath(resolution);
      if (targetPath && !signal.aborted) {
        if (!guest || resolution.kind === "podcast") prefetchWebRoute(router, targetPath);
        warmWebRouteData(targetPath);
      }
      return resolution;
    },
    navigation: {
      replace: (path) => startTransition(() => router.replace(path, { scroll: false })),
      back: () => router.back(),
    },
    retry: () => window.location.reload(),
  }), [guest, router]);
  return <CatalogOpenSurface queryString={searchParams.toString()} port={port} />;
}
