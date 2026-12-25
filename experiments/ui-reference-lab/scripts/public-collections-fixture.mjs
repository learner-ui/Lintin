const COLLECTION_ID = "editor-picks";
const thumbnailUrl = (token) => `https://i.ytimg.com/vi/${token}/hqdefault.jpg`;

function episode(id, title, index) {
  return {
    id,
    podcast_id: 930_000 + index,
    title,
    published_at: `2026-08-${String(29 - index).padStart(2, "0")}T08:00:00Z`,
    description: `<p>Deterministic public Collection episode ${index + 1}; no local database or provider is used.</p>`,
    duration_seconds: 1_800 + index * 137,
    podcast_title: `Fixture Podcast ${index + 1}`,
    podcast_image_url: thumbnailUrl(`collection-podcast-${index + 1}`),
    episode_image_url: index === 0 ? thumbnailUrl("collection-episode-cover") : null,
    category: "Technology",
    podcast_rank: index + 1,
    processing_status: index === 5 ? "CATALOGED" : "SEARCHABLE",
    source_storefront: "fixture",
    source_rank: index + 1,
    source_provider: index === 0 ? "youtube" : "apple",
    source_score: Math.max(0.1, 1 - index / 10),
  };
}

const episodes = [
  episode(930_101, "Reliable long-form audio workflows", 0),
  episode(930_102, "Immutable transcript evidence", 1),
  episode(930_103, "Incremental knowledge generation", 2),
  episode(930_104, "Retrieval citations and audit", 3),
  episode(930_105, "Player continuity across routes", 4),
  episode(930_106, "Explicit processing boundaries", 5),
];

function collection(id, name, description, offset = 0) {
  const rotated = episodes.map((item, index) => ({ ...episodes[(index + offset) % episodes.length] }));
  return {
    id,
    name,
    episode_count: rotated.length,
    episodes: rotated,
    description,
    image_url: null,
    curator_name: "Fixture Editor",
    selection_basis: "deterministic_browser_fixture",
  };
}

const pngBody = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M/wHwAF/gL+X5n4AAAAAElFTkSuQmCC",
  "base64",
);

export function createPublicCollectionsFixture() {
  const primary = collection(
    COLLECTION_ID,
    "Editor Picks",
    "A deterministic public Collection fixture.",
  );
  return {
    primary,
    collections: [
      primary,
      collection("long-form", "Long-form Listening", "Deep conversations and durable evidence.", 1),
      collection("local-first", "Local-first Knowledge", "Private, auditable, and resilient workflows.", 2),
      collection("interface-craft", "Interface Craft", "Responsive interaction patterns with clear ownership.", 3),
    ],
  };
}

export function createPublicCollectionsAudit() {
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
  return route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
}

export async function installPublicCollectionsFixtureRoutes(page, fixture, audit, baseUrl) {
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
    audit.requests.push(record);

    if (record.method !== "GET") {
      audit.mutations.push(record);
      audit.forbiddenRequests.push(record);
      return fulfillJson(route, { detail: `Public Collections matrix rejected ${record.method} ${record.path}` }, 418);
    }
    if (record.path === "/api/discovery/collections") return fulfillJson(route, fixture.collections);
    if (record.path === `/api/discovery/collections/${encodeURIComponent(fixture.primary.id)}`) {
      return fulfillJson(route, fixture.primary);
    }
    if (record.path === "/api/episodes") return fulfillJson(route, []);

    audit.forbiddenRequests.push(record);
    return fulfillJson(route, { detail: `Public Collections matrix rejected GET ${record.path}` }, 418);
  });
}
