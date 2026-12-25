export const PODCAST_DETAIL_FIXTURE_ID = 918_273;

const fixtureDetail = {
  id: PODCAST_DETAIL_FIXTURE_ID,
  title: "Matrix Podcast",
  author: "Fixture Studio",
  description: [
    "<p>A deterministic podcast description used only by the browser matrix. It is deliberately long enough to exercise the collapsed hero treatment without reading the local library.</p>",
    "<p>The second paragraph verifies the expanded multiline state, focus behavior, sticky action rail, and responsive geometry at every supported viewport.</p>",
  ].join(""),
  image_url: null,
  feed_url: "https://fixture.invalid/podcast-detail.xml",
  episodes: 10,
  library_episodes: 10,
  public_episodes: 0,
  in_library: true,
  in_public: false,
  latest_published_at: "2026-08-29T09:00:00Z",
  starred: 1,
  notifications_enabled: 1,
  following: 1,
  list_id: null,
  list_name: null,
};

const fixtureEpisodes = [
  {
    id: 918_274,
    podcast_id: PODCAST_DETAIL_FIXTURE_ID,
    title: "Matrix Latest Episode",
    podcast_title: fixtureDetail.title,
    podcast_image_url: null,
    published_at: "2026-08-29T09:00:00Z",
    duration_seconds: 3_661,
    description: "Newest deterministic episode used for row geometry and ordering.",
    starred: 0,
    completed: 0,
    queued: 0,
    audio_status: "ready",
    transcript_status: "succeeded",
    play_position_seconds: 0,
  },
  {
    id: 918_275,
    podcast_id: PODCAST_DETAIL_FIXTURE_ID,
    title: "Matrix-Title-Token Positive Episode",
    podcast_title: fixtureDetail.title,
    podcast_image_url: null,
    published_at: "2026-08-22T09:00:00Z",
    duration_seconds: 2_745,
    description: "Ordinary control description.",
    starred: 1,
    completed: 0,
    queued: 0,
    audio_status: "ready",
    transcript_status: "succeeded",
    play_position_seconds: 12,
  },
  {
    id: 918_276,
    podcast_id: PODCAST_DETAIL_FIXTURE_ID,
    title: "Negative Control Episode",
    podcast_title: fixtureDetail.title,
    podcast_image_url: null,
    published_at: "2026-08-15T09:00:00Z",
    duration_seconds: 1_863,
    description: "matrix-description-only appears only in this description",
    starred: 0,
    completed: 1,
    queued: 0,
    audio_status: "missing",
    transcript_status: "pending",
    play_position_seconds: 0,
  },
  {
    id: 918_277,
    podcast_id: PODCAST_DETAIL_FIXTURE_ID,
    title: "Matrix Oldest Episode",
    podcast_title: fixtureDetail.title,
    podcast_image_url: null,
    published_at: "2026-08-08T09:00:00Z",
    duration_seconds: 4_202,
    description: "Oldest deterministic episode used for sort-order coverage.",
    starred: 0,
    completed: 0,
    queued: 0,
    audio_status: "ready",
    transcript_status: "succeeded",
    play_position_seconds: 0,
  },
  ...[
    ["2026-08-01T09:00:00Z", "Matrix Archive Episode 1", "succeeded"],
    ["2026-07-25T09:00:00Z", "Matrix Archive Episode 2", "pending"],
    ["2026-07-18T09:00:00Z", "Matrix Archive Episode 3", "succeeded"],
    ["2026-07-11T09:00:00Z", "Matrix Archive Episode 4", "pending"],
    ["2026-07-04T09:00:00Z", "Matrix Archive Episode 5", "succeeded"],
    ["2026-06-27T09:00:00Z", "Matrix Archive Episode 6", "succeeded"],
  ].map(([published_at, title, transcript_status], index) => ({
    id: 918_278 + index,
    podcast_id: PODCAST_DETAIL_FIXTURE_ID,
    title,
    podcast_title: fixtureDetail.title,
    podcast_image_url: null,
    published_at,
    duration_seconds: 2_100 + index * 137,
    description: `Deterministic archive row ${index + 1}.`,
    starred: 0,
    completed: 0,
    queued: 0,
    audio_status: transcript_status === "succeeded" ? "ready" : "missing",
    transcript_status,
    play_position_seconds: 0,
  })),
];

const fixtureLists = [
  {
    id: 918_290,
    name: "Matrix Podcast List",
    description: "In-memory list fixture",
    episode_count: 0,
    podcast_count: 0,
  },
];

export function createPodcastDetailFixture() {
  const detail = { ...fixtureDetail };
  const episodes = fixtureEpisodes.map((episode) => ({ ...episode }));
  return {
    detail,
    episodes,
    latest: episodes[0],
    episodeCount: episodes.length,
    lists: fixtureLists.map((list) => ({ ...list })),
  };
}

export function createPodcastDetailAudit(fixture) {
  return {
    podcastState: [],
    listMutations: [],
    refresh: [],
    refreshFailure: false,
    catalogScopes: [],
    audioRequests: [],
    processRequests: [],
    forbiddenRequests: [],
    episodes: fixture.episodes,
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

export async function installPodcastDetailFixtureRoutes(page, fixture, audit) {
  let state = { ...fixture.detail };
  let refreshPolls = 0;
  await page.route("**/api/**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const { pathname, searchParams } = url;
    const method = request.method();

    if (method === "GET" && pathname === `/api/podcasts/${PODCAST_DETAIL_FIXTURE_ID}/catalog-history`) {
      return fulfillJson(route, { status: "exhausted", has_more: false });
    }
    if (method === "GET" && pathname === `/api/podcasts/${PODCAST_DETAIL_FIXTURE_ID}`) {
      return fulfillJson(route, state);
    }
    if (method === "GET" && pathname === "/api/episodes") {
      if (searchParams.get("podcast_id") === String(PODCAST_DETAIL_FIXTURE_ID)) {
        audit.catalogScopes.push(searchParams.get("scope"));
        const episodes = searchParams.get("sort") === "oldest"
          ? [...audit.episodes].reverse()
          : audit.episodes;
        const offset = Number(searchParams.get("offset") || 0);
        const limit = Number(searchParams.get("limit") || 100);
        return fulfillJson(route, episodes.slice(offset, offset + limit));
      }
      return fulfillJson(route, []);
    }
    if (method === "PUT" && pathname === `/api/podcasts/${PODCAST_DETAIL_FIXTURE_ID}/state`) {
      const payload = request.postDataJSON() || {};
      audit.podcastState.push(payload);
      state = {
        ...state,
        ...payload,
        starred: payload.starred === undefined ? state.starred : Number(Boolean(payload.starred)),
        notifications_enabled: payload.notifications_enabled === undefined
          ? state.notifications_enabled
          : Number(Boolean(payload.notifications_enabled)),
        following: payload.following === undefined ? state.following : Number(Boolean(payload.following)),
      };
      return fulfillJson(route, state);
    }
    if (method === "POST" && pathname === `/api/podcasts/${PODCAST_DETAIL_FIXTURE_ID}/catalog-refresh`) {
      audit.refresh.push(request.postDataJSON() || {});
      refreshPolls = 0;
      await new Promise((resolve) => setTimeout(resolve, 240));
      return fulfillJson(route, { job_id: "podcast-detail-matrix-refresh" });
    }
    if (method === "GET" && pathname === "/api/jobs/podcast-detail-matrix-refresh") {
      refreshPolls += 1;
      const finished = refreshPolls >= 2;
      if (finished && !audit.refreshFailure && !audit.episodes.some((item) => item.id === 918_299)) {
        audit.episodes = [{
          ...fixture.episodes[0], id: 918_299, title: "Newly fetched public episode",
          published_at: "2026-09-15T09:00:00Z", in_library: false, audio_status: "missing",
          transcript_status: "missing", knowledge_ready: false,
        }, ...audit.episodes];
      }
      return fulfillJson(route, {
        job_id: "podcast-detail-matrix-refresh",
        kind: "podcast_refresh",
        status: finished ? audit.refreshFailure ? "FAILED" : "SUCCEEDED" : "RUNNING",
        stage: "complete",
        progress: 100,
        error_message: finished && audit.refreshFailure ? "RSS temporarily unavailable" : null,
      });
    }
    if (method === "GET" && pathname === "/api/lists") {
      return fulfillJson(route, fixture.lists);
    }
    if (method === "PUT" && /^\/api\/lists\/\d+\/podcasts\/\d+$/.test(pathname)) {
      audit.listMutations.push(requestRecord(request));
      return fulfillJson(route, {});
    }
    if (method === "DELETE" && pathname === `/api/podcasts/${PODCAST_DETAIL_FIXTURE_ID}/list`) {
      audit.listMutations.push(requestRecord(request));
      return fulfillJson(route, {});
    }

    const record = requestRecord(request);
    audit.forbiddenRequests.push(record);
    if (pathname.includes("/audio") || pathname.includes("/download")) audit.audioRequests.push(record);
    if (
      pathname.endsWith("/process")
      || pathname.includes("/asr")
      || pathname.includes("/ai")
      || pathname.includes("/translation")
      || pathname.includes("paid-verification")
    ) audit.processRequests.push(record);
    return fulfillJson(route, { detail: `Podcast detail matrix rejected ${method} ${pathname}` }, 418);
  });
}
