import assert from "node:assert/strict";
import { access, readFile } from "node:fs/promises";
import test from "node:test";
import type { EpisodeDetail } from "../app/dashboard/episodes/[id]/episode-types";
import type { PodcastDetailData } from "../app/dashboard/podcasts/[id]/podcast-detail-types";
// @ts-expect-error Node strip-types requires explicit extensions.
import { consumeWarmEpisodeWorkspace, forgetEpisodeWorkspace, readEpisodeWorkspaceCache, rememberEpisodeWorkspace, warmEpisodeWorkspace } from "../app/dashboard/episodes/[id]/episode-workspace-cache.ts";
// @ts-expect-error Node strip-types requires explicit extensions.
import { clearPodcastDetailCache, consumeWarmPodcastDetail, readPodcastDetailCache, rememberPodcastDetail, updatePodcastDetailSnapshot, warmPodcastDetail } from "../app/dashboard/podcasts/[id]/podcast-detail-cache.ts";
// @ts-expect-error Node strip-types requires explicit extensions.
import { catalogIdentityCacheKey, clearCatalogOpenCache, readCatalogOpenCache, rememberCatalogOpenCache } from "../app/dashboard/catalog/open/catalog-open-cache.ts";
// @ts-expect-error Node strip-types requires explicit extensions.
import { createRouteIntentController, isUnmodifiedPrimaryClick } from "../features/navigation/route-intent.ts";
// @ts-expect-error Node strip-types requires explicit extensions.
import { createOptimisticSequencer } from "../features/optimistic/optimistic-mutation.ts";
// @ts-expect-error Node strip-types requires explicit extensions.
import { createDiscoveryResource } from "../features/discovery/discovery-resource.ts";

test("route intent controller deduplicates prefetch and warms matching route data on primary navigation", () => {
  let now = 1_000;
  const prefetched: string[] = [];
  const warmed: string[] = [];
  const router = { prefetch: (href: string) => { prefetched.push(href); } };
  const controller = createRouteIntentController({
    readLanguage: () => "zh",
    warmEpisode: (id) => { warmed.push(`episode:${id}`); },
    warmPodcast: (id) => { warmed.push(`podcast:${id}`); },
    warmHome: () => { warmed.push("home"); },
    warmDiscoveryPath: (path) => { warmed.push(`discovery:${path}`); },
    warmLibraryEpisodes: (state) => { warmed.push(`library:${state}`); },
  }, { prefetchTtlMs: 60_000, warmCooldownMs: 4_000, now: () => now });

  assert.equal(controller.prefetch(router, "https://example.com/outside"), false);
  assert.equal(controller.prefetch(router, "/login"), false);
  assert.equal(controller.prefetch(router, "/dashboard/episodes/42"), true);
  assert.equal(controller.prefetch(router, "/dashboard/episodes/42"), false);
  assert.deepEqual(prefetched, ["/dashboard/episodes/42"]);

  now = 62_000;
  assert.equal(controller.prefetch(router, "/dashboard/episodes/42"), true);
  assert.equal(prefetched.length, 2);

  assert.equal(controller.warmData("/dashboard/episodes/42"), true);
  assert.equal(controller.warmData("/dashboard/episodes/42"), false, "cooldown suppresses duplicate warm");
  assert.equal(controller.warmData("/dashboard/podcasts/7"), true);
  assert.equal(controller.warmData("/dashboard/home"), true);
  assert.equal(controller.warmData("/dashboard/collections"), true);
  assert.equal(controller.warmData("/dashboard/collections/ai%20weekly"), true);
  assert.equal(controller.warmData("/dashboard/trending/episodes?category=tech"), true);
  assert.equal(controller.warmData("/dashboard/trending/latest"), true);
  assert.equal(controller.warmData("/dashboard/podcasts"), true);
  assert.equal(controller.warmData("/dashboard/episodes?view=stars"), true);
  assert.equal(controller.warmData("/dashboard/episodes?view=downloads"), false);

  assert.deepEqual(warmed, [
    "episode:42",
    "podcast:7",
    "home",
    "discovery:/api/discovery/collections?limit=100",
    "discovery:/api/discovery/collections/ai%20weekly",
    "discovery:/api/discovery/episodes?kind=popular&limit=100&category=tech&language=zh",
    "discovery:/api/discovery/episodes?kind=latest&limit=60&language=zh",
    "discovery:/api/podcasts",
    "library:starred",
  ]);

  assert.equal(isUnmodifiedPrimaryClick({ button: 0 }), true);
  assert.equal(isUnmodifiedPrimaryClick({ button: 1 }), false);
  assert.equal(isUnmodifiedPrimaryClick({ button: 0, metaKey: true }), false);
  assert.equal(isUnmodifiedPrimaryClick({ button: 0, ctrlKey: true }), false);
  assert.equal(isUnmodifiedPrimaryClick({ button: 0, defaultPrevented: true }), false);
  assert.equal(isUnmodifiedPrimaryClick({ button: 0 }, "_blank"), false);
});

test("episode and podcast warm caches join single-flight fetches, isolate scopes, and drop failed warm promises", async () => {
  forgetEpisodeWorkspace(501);
  forgetEpisodeWorkspace(502);
  clearPodcastDetailCache();
  let episodeCalls = 0;
  const sampleEpisode = (id: number, ready = true) => ({ episode: { id }, quality: { workspace_ready: ready } }) as EpisodeDetail;

  const first = warmEpisodeWorkspace(501, async () => {
    episodeCalls += 1;
    return sampleEpisode(501, true);
  }, 1_000);
  const duplicate = warmEpisodeWorkspace(501, async () => {
    episodeCalls += 1;
    return sampleEpisode(501, true);
  }, 1_100);
  assert.equal(first, duplicate);
  const consumed = consumeWarmEpisodeWorkspace(501, 1_200);
  assert.ok(consumed);
  assert.equal((await consumed).episode.id, 501);
  assert.equal(episodeCalls, 1);
  assert.equal(readEpisodeWorkspaceCache(501, 1_300)?.episode.id, 501);
  assert.equal(warmEpisodeWorkspace(501, async () => sampleEpisode(501), 1_400), null, "fresh cache skips warm");
  rememberEpisodeWorkspace(sampleEpisode(501, false), 1_500);

  warmEpisodeWorkspace(502, async () => { throw new Error("network down"); }, 2_000);
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(consumeWarmEpisodeWorkspace(502, 2_010), null);

  let podcastCalls = 0;
  const samplePodcast = (id: number): PodcastDetailData => ({
    id,
    title: `Podcast ${id}`,
    feed_url: "https://example.com/rss",
    in_library: true,
    episodes: 10,
  });
  const warmPod = warmPodcastDetail(77, async () => {
    podcastCalls += 1;
    return samplePodcast(77);
  }, 5_000);
  assert.ok(warmPod);
  const consumedPod = consumeWarmPodcastDetail(77, 5_100);
  assert.equal((await consumedPod!)?.id, 77);
  assert.equal(podcastCalls, 1);
  assert.equal(readPodcastDetailCache(77, 5_200)?.title, "Podcast 77");
  assert.equal(readPodcastDetailCache(77, 5_200, "guest"), null, "podcast detail cache never crosses account scope");
  updatePodcastDetailSnapshot({ ...samplePodcast(77), starred: true });
  assert.equal(readPodcastDetailCache(77, 5_300)?.starred, true);
  assert.equal(readPodcastDetailCache(77, 35_001), null);

  rememberPodcastDetail(samplePodcast(78), 5_000, "2:member");
  assert.equal(readPodcastDetailCache(78, 5_100, "2:member")?.id, 78);
  assert.equal(readPodcastDetailCache(78, 5_100, "guest"), null);
  clearPodcastDetailCache();
  assert.equal(readPodcastDetailCache(78, 5_100, "2:member"), null);

  let discoveryLoads = 0;
  const clock = 100;
  const resource = createDiscoveryResource(async () => {
    discoveryLoads += 1;
    return ["ok"];
  }, { staleMs: 45_000, now: () => clock });
  resource.warm();
  resource.warm();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(discoveryLoads, 1);
  const release = resource.acquire();
  assert.equal(discoveryLoads, 1, "acquire within stale window reuses warmed snapshot");
  release();
});

test("catalog open cache normalizes identity keys and expires stale resolutions", () => {
  clearCatalogOpenCache();
  const key = catalogIdentityCacheKey({ kind: "episode", collectionId: "100", trackId: "200", country: "CN" });
  assert.equal(key, "episode:100:200:cn");
  rememberCatalogOpenCache(key, { kind: "episode", podcast_id: 9, episode_id: 88, catalog_status: "ready" }, 1_000);
  assert.equal(readCatalogOpenCache(key, 2_000)?.episode_id, 88);
  assert.equal(readCatalogOpenCache(key, 5 * 60_000 + 1_000), null);
});

test("optimistic sequencer guards out-of-order responses, rolls back to server truth on error, and aborts on unmount", () => {
  const sequencer = createOptimisticSequencer();
  let committed = false;
  let ui = false;

  // Rapid toggle: false -> true (tx1) -> false (tx2).
  const tx1 = sequencer.begin();
  ui = true;
  const tx2 = sequencer.begin();
  ui = false;

  // tx1 resolves first with true: advances committed baseline, must NOT overwrite newer ui=false.
  assert.equal(tx1.isLatest(), false);
  assert.equal(tx1.shouldAdvanceCommitted(), true);
  committed = true;
  tx1.markCommitted();
  if (tx1.isLatest()) ui = true;
  tx1.finish();
  assert.equal(ui, false);

  // tx2 fails: rolls back UI to tx1's confirmed server baseline (true)!
  assert.equal(tx2.isLatest(), true);
  if (tx2.isLatest()) ui = committed;
  tx2.finish();
  assert.equal(ui, true);

  // Unmount aborts in-flight signals and invalidates isLatest.
  const tx3 = sequencer.begin();
  assert.equal(tx3.signal.aborted, false);
  sequencer.abortAll();
  assert.equal(tx3.signal.aborted, true);
  assert.equal(tx3.isLatest(), false);
});

test("ships leaf route loading boundaries without parent-segment prefetch interception", async () => {
  const requiredLeafLoadings = [
    "../app/dashboard/home/loading.tsx",
    "../app/dashboard/episodes/[id]/loading.tsx",
    "../app/dashboard/podcasts/[id]/loading.tsx",
    "../app/dashboard/collections/[id]/loading.tsx",
    "../app/dashboard/lists/[id]/loading.tsx",
    "../app/dashboard/clips/[id]/loading.tsx",
    "../app/dashboard/trending/episodes/loading.tsx",
    "../app/dashboard/trending/podcasts/loading.tsx",
    "../app/dashboard/trending/latest/loading.tsx",
    "../app/dashboard/catalog/open/loading.tsx",
    "../app/dashboard/ask/history/loading.tsx",
  ];
  for (const relPath of requiredLeafLoadings) {
    await access(new URL(relPath, import.meta.url));
  }

  // Parent index segments with dynamic [id] children must NOT define a segment-level
  // loading.tsx, or Next.js prefetch="auto" stops at the index segment and flashes
  // the index UI when navigating to a detail route.
  const forbiddenParentLoadings = [
    "../app/dashboard/episodes/loading.tsx",
    "../app/dashboard/podcasts/loading.tsx",
    "../app/dashboard/collections/loading.tsx",
    "../app/dashboard/lists/loading.tsx",
    "../app/dashboard/clips/loading.tsx",
  ];
  for (const relPath of forbiddenParentLoadings) {
    await assert.rejects(() => access(new URL(relPath, import.meta.url)));
  }

  const [episodeLoading, homeLoading] = await Promise.all([
    readFile(new URL("../app/dashboard/episodes/[id]/loading.tsx", import.meta.url), "utf8"),
    readFile(new URL("../app/dashboard/home/loading.tsx", import.meta.url), "utf8"),
  ]);
  assert.match(episodeLoading, /<EpisodeWorkspaceFrame mode="content" reversed=\{false\}>/);
  assert.match(episodeLoading, /<EpisodeWorkspaceLoading[\s\S]*modeControlsDisabled/);
  assert.match(homeLoading, /data-home-loading="true"/);
  assert.match(homeLoading, /<HomeSurface/);
});
