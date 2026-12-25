import { mindmapFixtureDetail } from "./mindmap-browser-fixture.mjs";

const ids = {
  processed: 942_101,
  unprocessed: 942_102,
  loading: 942_103,
};

function episodeDetail(id, title) {
  return {
    ...structuredClone(mindmapFixtureDetail),
    title,
    episode: {
      ...structuredClone(mindmapFixtureDetail.episode),
      id,
      title,
      description: "A deterministic Episode route CSS fixture.",
      description_html: "<p>A deterministic Episode route CSS fixture.</p>",
    },
  };
}

export function createEpisodeRouteCssFixture() {
  const processed = episodeDetail(ids.processed, "Processed Episode CSS ownership fixture");
  const unprocessed = episodeDetail(ids.unprocessed, "Unprocessed Episode CSS ownership fixture");
  unprocessed.transcript_markdown = "";
  unprocessed.sections = [];
  unprocessed.segments = [];
  unprocessed.sentences = [];
  unprocessed.insights = {
    summary: null,
    outline: [],
    mindmap: null,
    keywords: [],
    top_takeaways: [],
  };
  unprocessed.ai = {
    ...unprocessed.ai,
    knowledge: null,
    review: null,
    cleanup: null,
  };
  unprocessed.quality = {
    ...unprocessed.quality,
    review_gate: "MISSING",
    corrected_sha256: null,
    has_corrected: false,
    workspace_ready: false,
    ai_provider_used: false,
  };
  return { ids, processed, unprocessed };
}

export function createEpisodeRouteCssAudit() {
  return {
    requests: [],
    mutations: [],
    forbiddenRequests: [],
    externalRequests: [],
  };
}

function recordRequest(request) {
  const url = new URL(request.url());
  return { method: request.method(), path: url.pathname, search: url.search };
}

function fulfillJson(route, body, status = 200) {
  return route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
}

export async function installEpisodeRouteCssFixtureRoutes(page, fixture, audit, baseUrl) {
  const localHost = new URL(baseUrl).hostname;
  const allowedLocalHosts = new Set([localHost, "127.0.0.1", "localhost", "::1"]);

  await page.route(
    (url) => ["http:", "https:"].includes(url.protocol) && !allowedLocalHosts.has(url.hostname),
    async (route) => {
      const record = recordRequest(route.request());
      audit.externalRequests.push(record);
      audit.forbiddenRequests.push(record);
      await route.abort("blockedbyclient");
    },
  );

  await page.route("**/api/**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const record = recordRequest(request);
    audit.requests.push(record);

    if (record.method !== "GET") {
      audit.mutations.push(record);
      audit.forbiddenRequests.push(record);
      return fulfillJson(route, { detail: `Episode CSS matrix rejected ${record.method} ${record.path}` }, 418);
    }

    const detailMatch = record.path.match(/^\/api\/episodes\/(\d+)$/);
    if (detailMatch) {
      const episodeId = Number(detailMatch[1]);
      if (episodeId === fixture.ids.processed) return fulfillJson(route, fixture.processed);
      if (episodeId === fixture.ids.unprocessed) return fulfillJson(route, fixture.unprocessed);
      if (episodeId === fixture.ids.loading) return new Promise(() => {});
    }

    const episodeChild = record.path.match(/^\/api\/episodes\/(\d+)\/(related|translations|processing)$/);
    if (episodeChild && [fixture.ids.processed, fixture.ids.unprocessed, fixture.ids.loading].includes(Number(episodeChild[1]))) {
      return fulfillJson(route, episodeChild[2] === "processing" ? null : []);
    }
    if (record.path === "/api/episodes" && url.searchParams.get("state") === "queued") return fulfillJson(route, []);
    if (record.path === "/api/ai/providers") return fulfillJson(route, []);
    if (record.path === "/api/lists") return fulfillJson(route, []);

    audit.forbiddenRequests.push(record);
    return fulfillJson(route, { detail: `Episode CSS matrix rejected GET ${record.path}` }, 418);
  });
}
