const LIST_ID = 941_001;
const imageUrl = (token) => `https://fixture.invalid/images/${token}.png`;

function episode(id, title, index) {
  return {
    id,
    podcast_id: 941_100 + index,
    title,
    published_at: `2026-08-${String(28 - index).padStart(2, "0")}T08:00:00Z`,
    description: `Deterministic personal List episode ${index + 1}. This text is long enough to exercise the two-line description boundary.`,
    duration_seconds: 2_100 + index * 317,
    podcast_title: `List Fixture Podcast ${index + 1}`,
    podcast_image_url: imageUrl(`episode-${index + 1}`),
    completed: index === 1 ? 1 : 0,
    queued: 0,
    workspace_ready: index === 0,
    is_read: index === 0 ? 1 : 0,
    transcript_status: index === 0 ? "succeeded" : "missing",
  };
}

export function createPersonalListDetailFixture() {
  const episodes = [
    episode(941_201, "A durable local listening workflow", 0),
    episode(941_202, "Second episode for submitted search", 1),
  ];
  const podcasts = [{
    id: 941_301,
    title: "Personal List Fixture Podcast",
    author: "Fixture Author",
    image_url: imageUrl("podcast"),
    episode_count: 12,
    description: "A deterministic podcast membership that never reads the local database.",
    latest_published_at: "2026-08-29T08:00:00Z",
    resolved_at: "2026-08-20T08:00:00Z",
    starred: false,
    following: true,
    list_id: LIST_ID,
    list_name: "Architecture Notes",
  }];
  return {
    collection: {
      id: LIST_ID,
      name: "Architecture Notes",
      description: "A deterministic personal List used only for CSS ownership verification.",
      episode_count: episodes.length,
      podcast_count: podcasts.length,
      podcasts,
      episodes,
      clip_count: 1,
      clips: [{ id: "fixture-clip", episode_id: episodes[0].id, title: "Source clip", episode_title: episodes[0].title,
        podcast_title: episodes[0].podcast_title, podcast_image_url: imageUrl("clip"),
        excerpt: "真实来源片段的展示文本。", start_seconds: 12, end_seconds: 20,
        created_at: "2026-09-26T00:00:00Z", status: "SUCCEEDED", list_id: LIST_ID, list_name: "Architecture Notes" }],
    },
  };
}

export function createPersonalListDetailAudit() {
  return {
    requests: [],
    imageRequests: [],
    mutations: [],
    forbiddenRequests: [],
    externalRequests: [],
  };
}

const pngBody = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M/wHwAF/gL+X5n4AAAAAElFTkSuQmCC",
  "base64",
);

function requestRecord(request) {
  const url = new URL(request.url());
  return { method: request.method(), path: url.pathname, search: url.search };
}

function fulfillJson(route, body, status = 200) {
  return route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
}

export async function installPersonalListDetailFixtureRoutes(page, fixture, audit, baseUrl) {
  const localHost = new URL(baseUrl).hostname;
  const allowedLocalHosts = new Set([localHost, "127.0.0.1", "localhost", "::1"]);

  await page.route((url) => url.hostname === "fixture.invalid", async (route) => {
    const record = requestRecord(route.request());
    audit.imageRequests.push(record);
    if (!record.path.startsWith("/images/") || !record.path.endsWith(".png")) {
      audit.forbiddenRequests.push(record);
      return route.abort("blockedbyclient");
    }
    return route.fulfill({ status: 200, contentType: "image/png", body: pngBody });
  });

  await page.route(
    (url) => ["http:", "https:"].includes(url.protocol)
      && !allowedLocalHosts.has(url.hostname)
      && url.hostname !== "fixture.invalid",
    async (route) => {
      const record = requestRecord(route.request());
      audit.externalRequests.push(record);
      audit.forbiddenRequests.push(record);
      await route.abort("blockedbyclient");
    },
  );

  await page.route("**/api/**", async (route) => {
    const request = route.request();
    const record = requestRecord(request);
    audit.requests.push(record);

    if (record.method !== "GET") {
      audit.mutations.push(record);
      audit.forbiddenRequests.push(record);
      return fulfillJson(route, { detail: `Personal List matrix rejected ${record.method} ${record.path}` }, 418);
    }
    if (record.path === `/api/lists/${fixture.collection.id}`) return fulfillJson(route, fixture.collection);
    if (record.path === "/api/episodes" && ["queued", "history"].includes(new URL(request.url()).searchParams.get("state"))) {
      return fulfillJson(route, []);
    }

    audit.forbiddenRequests.push(record);
    return fulfillJson(route, { detail: `Personal List matrix rejected GET ${record.path}` }, 418);
  });
}
