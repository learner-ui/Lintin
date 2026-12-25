import { createDiscoveryCardFixture } from "./discovery-card-fixture.mjs";
import { createPublicCollectionsFixture } from "./public-collections-fixture.mjs";

const pngBody = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M/wHwAF/gL+X5n4AAAAAElFTkSuQmCC",
  "base64",
);

function requestRecord(request) {
  const url = new URL(request.url());
  return { method: request.method(), path: url.pathname, search: url.search };
}

function fulfillJson(route, body, status = 200) {
  return route.fulfill({
    status,
    contentType: "application/json",
    body: JSON.stringify(body),
  });
}

export function createHomeRouteCssFixture() {
  const discovery = createDiscoveryCardFixture();
  const publicCollections = createPublicCollectionsFixture();
  const homePodcasts = discovery.podcasts.map((podcast) => ({
    ...podcast,
    following: 1,
  }));
  const homeEpisodes = discovery.podcastDetail.episodes.map((episode) => ({ ...episode }));
  const homeDiscovery = {
    collections: publicCollections.collections.map((collection) => structuredClone(collection)),
    for_you: discovery.popularEpisodes.slice(1).map((episode) => ({ ...episode })),
    popular_episodes: discovery.popularEpisodes.map((episode) => ({ ...episode })),
    popular_podcasts: discovery.podcasts.map((podcast) => ({ ...podcast })),
    latest: discovery.latestEpisodes.map((episode) => ({ ...episode })),
    metadata: {
      provider: "fixture",
      storefront: "fixture",
      generated_at: "2026-08-30T08:00:00Z",
      public_podcast_count: discovery.podcasts.length,
      public_episode_count: discovery.popularEpisodes.length + discovery.latestEpisodes.length,
      ranking_basis: { fixture: "deterministic_home_route_css" },
      storefronts: ["fixture"],
      providers: ["fixture"],
      source_count: 1,
      source_snapshots: [],
    },
  };
  return {
    collections: publicCollections.collections.map((collection) => structuredClone(collection)),
    episodeDetail: structuredClone(discovery.episodeDetail),
    homeDiscovery,
    homeEpisodes,
    homePodcasts,
    latestEpisodes: discovery.latestEpisodes.map((episode) => ({ ...episode })),
    podcastDetail: structuredClone(discovery.podcastDetail),
    popularEpisodes: discovery.popularEpisodes.map((episode) => ({ ...episode })),
    popularPodcasts: discovery.podcasts.map((podcast) => ({ ...podcast })),
  };
}

export function createHomeRouteCssAudit() {
  return {
    requests: [],
    imageRequests: [],
    mutations: [],
    forbiddenRequests: [],
    externalRequests: [],
  };
}

export async function installHomeRouteCssFixtureRoutes(page, fixture, audit, baseUrl) {
  const localHost = new URL(baseUrl).hostname;
  const allowedLocalHosts = new Set([localHost, "127.0.0.1", "localhost", "::1"]);

  await page.route((url) => url.hostname === "i.ytimg.com", async (route) => {
    const record = requestRecord(route.request());
    audit.imageRequests.push(record);
    if (!record.path.endsWith("/hqdefault.jpg")) {
      audit.forbiddenRequests.push(record);
      return route.abort("blockedbyclient");
    }
    return route.fulfill({ status: 200, contentType: "image/png", body: pngBody });
  });

  await page.route(
    (url) => ["http:", "https:"].includes(url.protocol)
      && !allowedLocalHosts.has(url.hostname)
      && url.hostname !== "i.ytimg.com",
    async (route) => {
      const record = requestRecord(route.request());
      audit.externalRequests.push(record);
      audit.forbiddenRequests.push(record);
      await route.abort("blockedbyclient");
    },
  );

  await page.route("**/api/**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const record = requestRecord(request);
    const { pathname, searchParams } = url;
    audit.requests.push(record);

    if (record.method !== "GET") {
      audit.mutations.push(record);
      audit.forbiddenRequests.push(record);
      return fulfillJson(route, { detail: `Home route CSS matrix rejected ${record.method} ${pathname}` }, 418);
    }

    if (pathname === "/api/podcasts") return fulfillJson(route, fixture.homePodcasts);
    if (pathname === "/api/discovery/home") return fulfillJson(route, fixture.homeDiscovery);
    if (pathname === "/api/discovery/episodes") {
      return fulfillJson(route, searchParams.get("kind") === "latest"
        ? fixture.latestEpisodes
        : fixture.popularEpisodes);
    }
    if (pathname === "/api/discovery/podcasts") return fulfillJson(route, fixture.popularPodcasts);
    if (pathname === "/api/lists") return fulfillJson(route, fixture.podcastDetail.lists);
    if (pathname === "/api/asr/providers" || pathname === "/api/ai/providers") {
      return fulfillJson(route, []);
    }

    const collectionPrefix = "/api/discovery/collections/";
    if (pathname.startsWith(collectionPrefix)) {
      const collectionId = decodeURIComponent(pathname.slice(collectionPrefix.length));
      const collection = fixture.collections.find((item) => item.id === collectionId);
      return collection
        ? fulfillJson(route, collection)
        : fulfillJson(route, { detail: "Collection not found" }, 404);
    }

    const podcastId = fixture.podcastDetail.detail.id;
    if (pathname === `/api/podcasts/${podcastId}`) {
      return fulfillJson(route, fixture.podcastDetail.detail);
    }

    if (pathname === "/api/episodes") {
      if (searchParams.get("podcast_id") === String(podcastId)) {
        return fulfillJson(route, fixture.podcastDetail.episodes);
      }
      if (searchParams.get("sort") === "newest" && searchParams.get("limit") === "60") {
        return fulfillJson(route, fixture.homeEpisodes);
      }
      return fulfillJson(route, []);
    }

    const episodeId = fixture.episodeDetail.episode.id;
    const episodePath = `/api/episodes/${episodeId}`;
    if (pathname === episodePath) return fulfillJson(route, fixture.episodeDetail);
    if (pathname === `${episodePath}/related` || pathname === `${episodePath}/translations`) {
      return fulfillJson(route, []);
    }
    if (pathname === `${episodePath}/processing`) return fulfillJson(route, null);

    audit.forbiddenRequests.push(record);
    return fulfillJson(route, { detail: `Home route CSS matrix rejected GET ${pathname}` }, 418);
  });
}
