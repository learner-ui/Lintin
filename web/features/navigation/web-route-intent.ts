"use client";

import { warmEpisodeDetailOverHttp } from "../../app/dashboard/episodes/[id]/use-episode-workspace-data";
import { useLibraryEpisodes } from "../../app/dashboard/episodes/use-library-episodes";
import { warmGuestHomeData } from "../../app/dashboard/home/use-guest-home-data";
import { warmHomeData } from "../../app/dashboard/home/use-home-data";
import { warmPodcastDetailOverHttp } from "../../app/dashboard/podcasts/[id]/use-podcast-catalog";
import { hostedMode } from "../accounts/hosted-mode";
import { betaReadOnly } from "../beta/beta-mode";
import { readContentLanguage } from "../discovery/content-language";
import { warmDiscoveryQuery } from "../discovery/use-discovery-resource";
import { createRouteIntentController, type RoutePrefetcher } from "./route-intent";

type RouteIntentSession = {
  mode: "loading" | "guest" | "member" | "local";
  scope: string;
};

let activeSession: RouteIntentSession = hostedMode
  ? { mode: "loading", scope: "guest" }
  : { mode: "local", scope: "local" };

let isKnownPublicSample: ((episodeId: number) => boolean) | null = null;

export function setRouteIntentSession(next: RouteIntentSession) {
  activeSession = next;
}

export function setRouteIntentSampleChecker(checker: ((episodeId: number) => boolean) | null) {
  isKnownPublicSample = checker;
}

const controller = createRouteIntentController({
  betaReadOnly,
  readLanguage: readContentLanguage,
  warmEpisode: (episodeId) => {
    if (activeSession.mode === "member" || activeSession.mode === "local") {
      void warmEpisodeDetailOverHttp(episodeId, activeSession.scope, false);
    } else if (activeSession.mode === "guest" && isKnownPublicSample?.(episodeId)) {
      void warmEpisodeDetailOverHttp(episodeId, "guest", true);
    }
  },
  warmPodcast: (podcastId) => {
    if (activeSession.mode === "member" || activeSession.mode === "local") {
      void warmPodcastDetailOverHttp(podcastId, activeSession.scope, false);
    } else if (activeSession.mode === "guest") {
      void warmPodcastDetailOverHttp(podcastId, "guest", true);
    }
  },
  warmHome: () => {
    if (activeSession.mode === "member" || activeSession.mode === "local") {
      warmHomeData();
    } else if (activeSession.mode === "guest") {
      warmGuestHomeData();
    }
  },
  warmDiscoveryPath: (apiPath) => {
    if (activeSession.mode === "member" || activeSession.mode === "local") {
      warmDiscoveryQuery(apiPath);
    } else if (apiPath.startsWith("/api/discovery/")) {
      warmDiscoveryQuery(apiPath);
    }
  },
  warmLibraryEpisodes: (apiState) => {
    if (activeSession.mode === "member" || activeSession.mode === "local") {
      useLibraryEpisodes.warm(apiState);
    }
  },
});

export function prefetchWebRoute(router: RoutePrefetcher, href: string) {
  controller.prefetch(router, href);
}

export function warmWebRouteData(href: string) {
  controller.warmData(href);
}
