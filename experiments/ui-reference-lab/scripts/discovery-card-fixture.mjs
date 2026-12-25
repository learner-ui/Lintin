import { mindmapFixtureDetail, mindmapFixtureEpisode } from "./mindmap-browser-fixture.mjs";
import { createPodcastDetailFixture, PODCAST_DETAIL_FIXTURE_ID } from "./podcast-detail-fixture.mjs";

const thumbnailUrl = (token) => `https://i.ytimg.com/vi/${token}/hqdefault.jpg`;

const firstEpisode = {
  id: mindmapFixtureEpisode.id,
  podcast_id: mindmapFixtureDetail.episode.podcast_id,
  title: mindmapFixtureEpisode.title,
  published_at: "2026-08-30T08:00:00Z",
  description: "Deterministic Discovery card and Episode detail fixture.",
  duration_seconds: mindmapFixtureDetail.episode.duration_seconds,
  podcast_title: mindmapFixtureDetail.episode.podcast_title,
  podcast_image_url: thumbnailUrl("discovery-podcast-cover"),
  episode_image_url: thumbnailUrl("discovery-episode-cover"),
  category: "Technology",
  podcast_rank: 1,
  processing_status: "SEARCHABLE",
  source_storefront: "fixture",
  source_rank: 1,
  source_provider: "youtube",
  source_score: 1,
};

function episodeFixture(id, title, publishedAt, sourceProvider = "apple") {
  return {
    ...firstEpisode,
    id,
    title,
    published_at: publishedAt,
    episode_image_url: null,
    podcast_image_url: null,
    podcast_rank: id - firstEpisode.id + 1,
    source_rank: id - firstEpisode.id + 1,
    source_provider: sourceProvider,
    source_score: Math.max(0.1, 1 - (id - firstEpisode.id) / 100),
  };
}

function longEpisodeFixtureSet(kind, firstId) {
  return [
    firstEpisode,
    ...Array.from({ length: 39 }, (_, index) => episodeFixture(
      firstId + index,
      `${kind} fixture episode ${String(index + 2).padStart(2, "0")}`,
      new Date(Date.UTC(2026, 7, 29) - index * 3_600_000).toISOString(),
      "apple",
    )),
  ];
}

const popularEpisodes = longEpisodeFixtureSet("Popular", 918_301);
const latestEpisodes = longEpisodeFixtureSet("Latest", 918_401);

function podcastFixture(id, title, rank) {
  return {
    id,
    title,
    author: "Fixture Studio",
    image_url: null,
    feed_url: `https://fixture.invalid/discovery-podcast-${id}.xml`,
    episode_count: Math.max(1, 12 - rank),
    latest_published_at: new Date(Date.UTC(2026, 7, 30) - rank * 86_400_000).toISOString(),
    category: "Technology",
    rank,
    source_storefront: "fixture",
    source_rank: rank,
    source_provider: "fixture",
    source_score: Math.max(0.1, 1 - rank / 10),
  };
}

const podcasts = [
  podcastFixture(PODCAST_DETAIL_FIXTURE_ID, "Matrix Podcast", 1),
  ...Array.from({ length: 39 }, (_, index) => podcastFixture(
    918_501 + index,
    `Popular fixture podcast ${String(index + 2).padStart(2, "0")}`,
    index + 2,
  )),
];

const pngBody = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M/wHwAF/gL+X5n4AAAAAElFTkSuQmCC",
  "base64",
);

export function createDiscoveryCardFixture() {
  return {
    popularEpisodes: popularEpisodes.map((episode) => ({ ...episode })),
    latestEpisodes: latestEpisodes.map((episode) => ({ ...episode })),
    podcasts: podcasts.map((podcast) => ({ ...podcast })),
    episodeDetail: structuredClone(mindmapFixtureDetail),
    podcastDetail: createPodcastDetailFixture(),
  };
}

export function createDiscoveryCardAudit() {
  return {
    requests: [],
    imageRequests: [],
    mutations: [],
    forbiddenRequests: [],
    externalRequests: [],
  };
}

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

export async function installDiscoveryCardFixtureRoutes(page, fixture, audit, baseUrl) {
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
      return fulfillJson(route, { detail: `Discovery matrix rejected ${record.method} ${pathname}` }, 418);
    }

    if (pathname === "/api/discovery/episodes") {
      return fulfillJson(route, searchParams.get("kind") === "latest"
        ? fixture.latestEpisodes
        : fixture.popularEpisodes);
    }
    if (pathname === "/api/discovery/podcasts") return fulfillJson(route, fixture.podcasts);

    const detailMatch = pathname.match(/^\/api\/episodes\/(\d+)$/);
    if (detailMatch) {
      const episodeId = Number(detailMatch[1]);
      const episode = [...fixture.popularEpisodes, ...fixture.latestEpisodes]
        .find((candidate) => candidate.id === episodeId);
      if (episode) {
        return fulfillJson(route, {
          ...fixture.episodeDetail,
          episode: { ...fixture.episodeDetail.episode, ...episode },
        });
      }
    }
    const detailResourceMatch = pathname.match(/^\/api\/episodes\/(\d+)\/(related|translations|processing)$/);
    if (detailResourceMatch) {
      const episodeId = Number(detailResourceMatch[1]);
      const episodeExists = [...fixture.popularEpisodes, ...fixture.latestEpisodes]
        .some((candidate) => candidate.id === episodeId);
      if (episodeExists) {
        return detailResourceMatch[2] === "processing"
          ? fulfillJson(route, null)
          : fulfillJson(route, []);
      }
    }
    if (pathname === "/api/asr/providers" || pathname === "/api/ai/providers") return fulfillJson(route, []);

    const podcastId = fixture.podcastDetail.detail.id;
    const podcastDetailMatch = pathname.match(/^\/api\/podcasts\/(\d+)$/);
    if (podcastDetailMatch) {
      const requestedId = Number(podcastDetailMatch[1]);
      const podcast = fixture.podcasts.find((candidate) => candidate.id === requestedId);
      if (podcast) {
        return fulfillJson(route, requestedId === podcastId
          ? fixture.podcastDetail.detail
          : {
              ...fixture.podcastDetail.detail,
              ...podcast,
              description: `<p>Deterministic detail for ${podcast.title}.</p>`,
              episodes: podcast.episode_count,
              library_episodes: 0,
              public_episodes: podcast.episode_count,
              in_library: false,
              in_public: true,
              starred: 0,
              notifications_enabled: 0,
              following: 0,
            });
      }
    }
    const publicPodcastEpisodesMatch = pathname.match(/^\/api\/discovery\/podcasts\/(\d+)\/episodes$/);
    if (publicPodcastEpisodesMatch) {
      const requestedId = Number(publicPodcastEpisodesMatch[1]);
      if (fixture.podcasts.some((candidate) => candidate.id === requestedId)) {
        return fulfillJson(route, []);
      }
    }
    if (pathname === "/api/episodes") {
      if (searchParams.get("podcast_id") === String(podcastId)) {
        return fulfillJson(route, fixture.podcastDetail.episodes);
      }
      return fulfillJson(route, []);
    }
    if (pathname === "/api/lists") return fulfillJson(route, fixture.podcastDetail.lists);

    audit.forbiddenRequests.push(record);
    return fulfillJson(route, { detail: `Discovery matrix rejected GET ${pathname}` }, 418);
  });
}
