import assert from "node:assert/strict";
import test from "node:test";

// @ts-expect-error Node's type-stripping loader requires the explicit TypeScript extension.
import { loadHomeData, type HomeApiRequest } from "../lib/home-data.ts";

const podcastPayload = [{ id: 1, title: "Following show", following: 1 }];
const episodePayload = [{ id: 10, podcast_id: 1, title: "Newest", podcast_title: "Following show" }];
const discoveryPayload = {
  collections: [],
  for_you: [],
  popular_episodes: [],
  popular_podcasts: [],
  latest: [],
  metadata: {},
};

test("retries transient home endpoints independently", async () => {
  const calls = new Map<string, number>();
  const request: HomeApiRequest = async <T>(path: string) => {
    const count = (calls.get(path) || 0) + 1;
    calls.set(path, count);
    if (path === "/api/podcasts" && count === 1) throw new Error("fetch failed");
    if (path === "/api/discovery/home" && count === 1) throw new Error("Internal Server Error");
    if (path === "/api/podcasts") return podcastPayload as T;
    if (path.startsWith("/api/episodes")) return episodePayload as T;
    return discoveryPayload as T;
  };

  const result = await loadHomeData({ request, retryDelayMs: 0 });
  assert.deepEqual(result.podcasts, podcastPayload);
  assert.deepEqual(result.episodes, episodePayload);
  assert.deepEqual(result.discovery, discoveryPayload);
  assert.deepEqual(result.failures, []);
  assert.equal(calls.get("/api/podcasts"), 2);
  assert.equal(calls.get("/api/discovery/home"), 2);
  assert.equal(calls.get("/api/episodes?state=updates&sort=newest&limit=12"), 1);
});

test("keeps successful rails when one endpoint has a stable client error", async () => {
  const calls = new Map<string, number>();
  const request: HomeApiRequest = async <T>(path: string) => {
    calls.set(path, (calls.get(path) || 0) + 1);
    if (path === "/api/episodes?state=updates&sort=newest&limit=12") throw new Error("请求失败：404");
    if (path === "/api/podcasts") return podcastPayload as T;
    return discoveryPayload as T;
  };

  const result = await loadHomeData({ request, retryDelayMs: 0 });
  assert.deepEqual(result.podcasts, podcastPayload);
  assert.equal(result.episodes, null);
  assert.deepEqual(result.discovery, discoveryPayload);
  assert.deepEqual(result.failures.map((failure) => failure.resource), ["episodes"]);
  assert.equal(calls.get("/api/episodes?state=updates&sort=newest&limit=12"), 1);
});

test("does not start requests after the caller aborts", async () => {
  const controller = new AbortController();
  controller.abort();
  let calls = 0;
  const request: HomeApiRequest = async <T>() => {
    calls += 1;
    return [] as T;
  };

  await assert.rejects(
    loadHomeData({ request, signal: controller.signal, retryDelayMs: 0 }),
    (error: unknown) => error instanceof DOMException && error.name === "AbortError",
  );
  assert.equal(calls, 0);
});
