export const SEARCH_DIRECTORY_QUERY = "半拿铁";

const directoryEpisodes = Array.from({ length: 100 }, (_, index) => {
  const ordinal = index + 1;
  const collection = Math.floor(index / 10) + 1;
  const collectionId = String(910000 + collection);
  const trackId = String(920000 + ordinal);
  return {
    track_id: trackId,
    collection_id: collectionId,
    episode_id: null,
    podcast_id: null,
    title: `${SEARCH_DIRECTORY_QUERY} Matrix Episode ${String(ordinal).padStart(3, "0")}`,
    podcast_title: `Matrix Directory Podcast ${collection}`,
    published_at: `2026-${String(9 - Math.floor(index / 28)).padStart(2, "0")}-${String(28 - (index % 28)).padStart(2, "0")}T09:00:00Z`,
    description: `Deterministic metadata-only directory result ${ordinal}; it is never downloaded or processed.`,
    duration_seconds: 1_800 + ordinal * 11,
    image_url: null,
    apple_url: `https://podcasts.apple.com/podcast/id${collectionId}?i=${trackId}`,
    enclosure_url: null,
    feed_url: `https://fixture.invalid/search-directory-${collection}.xml`,
    podcast_apple_url: `https://podcasts.apple.com/podcast/id${collectionId}`,
    source_provider: "apple",
    catalog_status: "directory",
  };
});

const directoryPodcasts = Array.from({ length: 10 }, (_, index) => ({
  collection_id: String(910000 + index + 1),
  podcast_id: null,
  title: `Matrix Directory Podcast ${index + 1}`,
  author: "Fixture Studio",
  image_url: null,
  feed_url: `https://fixture.invalid/search-directory-${index + 1}.xml`,
  apple_url: `https://podcasts.apple.com/podcast/id${910000 + index + 1}`,
  genre: "Education",
  episode_count: 10,
}));

export function createSearchDirectoryFixture({ includeLocalPodcast = false } = {}) {
  return {
    local: {
      query: SEARCH_DIRECTORY_QUERY,
      episodes: [],
      podcasts: includeLocalPodcast
        ? [{
            id: 42,
            title: `${SEARCH_DIRECTORY_QUERY} Local Library Podcast`,
            author: "Local Studio",
            description: "A local library result used to verify the large-card family.",
            image_url: null,
            episode_count: 4,
            latest_published_at: "2026-08-31T09:00:00Z",
          }]
        : [],
      transcripts: [],
      counts: { episodes: 0, podcasts: includeLocalPodcast ? 1 : 0, transcripts: 0 },
    },
    directory: {
      podcasts: directoryPodcasts.map((podcast, index) => ({
        ...podcast,
        podcast_id: includeLocalPodcast && index === 0 ? 42 : null,
      })),
      episodes: directoryEpisodes.map((episode) => ({ ...episode })),
      errors: [],
    },
  };
}

export function createSearchDirectoryAudit() {
  return {
    allowedRequests: [],
    forbiddenRequests: [],
  };
}

function requestRecord(request) {
  const url = new URL(request.url());
  return {
    method: request.method(),
    path: url.pathname,
    search: url.search,
  };
}

function fulfillJson(route, body, status = 200) {
  return route.fulfill({
    status,
    contentType: "application/json",
    body: JSON.stringify(body),
  });
}

function resolveCatalog(body) {
  const collectionId = Number(body.collection_id);
  if (body.kind === "podcast") {
    return {
      kind: "podcast",
      podcast_id: collectionId,
      episode_id: null,
      episode_count: 10,
      catalog_status: "CATALOGED",
    };
  }
  return {
    kind: "episode",
    podcast_id: collectionId,
    episode_id: Number(body.track_id),
    episode_count: 1,
    catalog_status: "CATALOGED",
  };
}

function episodeDetail(episodeId, podcastId) {
  return {
    episode: {
      id: episodeId,
      podcast_id: podcastId,
      title: "Matrix Directory Episode",
      podcast_title: "Matrix Directory Podcast",
      podcast_author: "Fixture Studio",
      published_at: "2026-08-31T09:00:00Z",
      duration_seconds: 1_800,
      description: "Metadata-only directory fixture",
      episode_url: null,
    },
    title: "Matrix Directory Episode",
    media: { kind: "audio", source_url: null, youtube_video_id: null },
    transcript_markdown: "",
    sections: [],
    segments: [],
    sentences: [],
    insights: { summary: "", outline: [], mindmap: { name: "", children: [] }, keywords: [], top_takeaways: [] },
    state: { starred: 0, completed: 0, queued: 0, play_position_seconds: 0 },
    highlights: [],
    clips: [],
    ai: { settings: { enabled: false, configured: false, providers: [] } },
    navigation: { previous: null, next: null },
    related: [],
    quality: {
      review_gate: "unprocessed",
      corrected_sha256: "",
      has_audio: false,
      can_stream: false,
      audio_source: "missing",
      has_corrected: false,
      workspace_ready: false,
      human_gold: false,
      paid_api_used: false,
    },
  };
}

export async function installSearchDirectoryFixtureRoutes(page, fixture, audit) {
  await page.route("**/api/**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const record = requestRecord(request);

    if (request.method() === "GET" && url.pathname === "/api/search") {
      audit.allowedRequests.push(record);
      return fulfillJson(route, fixture.local);
    }
    if (request.method() === "GET" && url.pathname === "/api/apple/content-search") {
      audit.allowedRequests.push(record);
      await new Promise((resolveDelay) => setTimeout(resolveDelay, 450));
      return fulfillJson(route, fixture.directory);
    }
    if (request.method() === "GET" && url.pathname === "/api/episodes") {
      audit.allowedRequests.push(record);
      return fulfillJson(route, []);
    }
    if (request.method() === "GET" && /^\/api\/podcasts\/\d+$/.test(url.pathname)) {
      audit.allowedRequests.push(record);
      const podcastId = Number(url.pathname.split("/").at(-1));
      return fulfillJson(route, {
        id: podcastId,
        title: "Matrix Directory Podcast",
        author: "Fixture Studio",
        description: "Metadata-only directory fixture",
        image_url: null,
        feed_url: "https://fixture.invalid/search-directory.xml",
        episodes: 0,
        library_episodes: 0,
        public_episodes: 0,
        in_library: false,
        in_public: true,
        following: false,
        starred: false,
        notifications_enabled: false,
      });
    }
    if (request.method() === "GET" && /^\/api\/discovery\/podcasts\/\d+\/episodes$/.test(url.pathname)) {
      audit.allowedRequests.push(record);
      return fulfillJson(route, []);
    }
    if (request.method() === "GET" && /^\/api\/episodes\/\d+$/.test(url.pathname)) {
      audit.allowedRequests.push(record);
      const episodeId = Number(url.pathname.split("/").at(-1));
      return fulfillJson(route, episodeDetail(episodeId, 910001));
    }
    if (request.method() === "GET" && /^\/api\/episodes\/\d+\/related$/.test(url.pathname)) {
      audit.allowedRequests.push(record);
      return fulfillJson(route, []);
    }
    if (request.method() === "GET" && /^\/api\/episodes\/\d+\/translations$/.test(url.pathname)) {
      audit.allowedRequests.push(record);
      return fulfillJson(route, []);
    }
    if (request.method() === "GET" && /^\/api\/episodes\/\d+\/processing$/.test(url.pathname)) {
      audit.allowedRequests.push(record);
      return fulfillJson(route, null);
    }
    if (request.method() === "GET" && url.pathname === "/api/asr/providers") {
      audit.allowedRequests.push(record);
      return fulfillJson(route, []);
    }
    if (request.method() === "GET" && url.pathname === "/api/ai/providers") {
      audit.allowedRequests.push(record);
      return fulfillJson(route, []);
    }
    if (request.method() === "POST" && url.pathname === "/api/apple/catalog/resolve") {
      audit.allowedRequests.push({ ...record, body: request.postDataJSON() });
      return fulfillJson(route, resolveCatalog(request.postDataJSON()));
    }

    audit.forbiddenRequests.push(record);
    return fulfillJson(route, { detail: `Search directory matrix rejected ${record.method} ${record.path}` }, 418);
  });
}
