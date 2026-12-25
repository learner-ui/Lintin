import assert from "node:assert/strict";
import test from "node:test";
// @ts-expect-error Node type stripping requires explicit extensions.
import { createDiscoveryResource, createDiscoveryCache } from "../features/discovery/discovery-resource.ts";
// @ts-expect-error Node type stripping requires explicit extensions.
import { mergeHomeData } from "../lib/home-data.ts";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

test("cold pending, deduplicated requests, then immediate warm content while revalidating", async () => {
  let calls = 0;
  let request = deferred<string[]>();
  const resource = createDiscoveryResource(async () => { calls++; return request.promise; });
  const release = resource.acquire();
  const pending = resource.refresh();
  assert.equal(resource.getSnapshot().loading, true);
  assert.equal(resource.getSnapshot().refreshing, true);
  assert.equal(resource.refresh(), pending);
  request.resolve(["first"]); await pending;
  assert.equal(calls, 1);
  assert.equal(resource.getSnapshot().refreshing, false); release();
  request = deferred();
  const releaseAgain = resource.acquire();
  assert.deepEqual(resource.getSnapshot(), { data: ["first"], loading: false, refreshing: true, error: "" });
  request.resolve(["updated"]); await resource.refresh();
  assert.deepEqual(resource.getSnapshot().data, ["updated"]); releaseAgain();
});

test("refresh failure preserves content, exposes error, and retry can succeed with empty data", async () => {
  let fail = false;
  const resource = createDiscoveryResource(async () => { if (fail) throw new Error("offline"); return [] as string[]; });
  await resource.refresh(); fail = true; await resource.refresh();
  assert.deepEqual(resource.getSnapshot(), { data: [], loading: false, refreshing: false, error: "offline" });
  fail = false; await resource.refresh();
  assert.deepEqual(resource.getSnapshot(), { data: [], loading: false, refreshing: false, error: "" });
});

test("last consumer leaving aborts; ignored abort and late results cannot overwrite newer data", async () => {
  const requests: { signal: AbortSignal; result: ReturnType<typeof deferred<string>> }[] = [];
  const resource = createDiscoveryResource((signal) => { const result = deferred<string>(); requests.push({ signal, result }); return result.promise; });
  const release = resource.acquire(); const old = resource.refresh(); await Promise.resolve();
  release(); assert.equal(requests[0].signal.aborted, true);
  const releaseNew = resource.acquire(); const fresh = resource.refresh(); await Promise.resolve();
  requests[1].result.resolve("new"); await fresh;
  requests[0].result.resolve("old"); await old;
  assert.equal(resource.getSnapshot().data, "new"); releaseNew();
});

test("one of two consumers leaving does not abort shared work", async () => {
  let signal!: AbortSignal;
  const request = deferred<number>();
  const resource = createDiscoveryResource((next) => { signal = next; return request.promise; });
  const releaseA = resource.acquire(), releaseB = resource.acquire();
  await Promise.resolve(); releaseA(); assert.equal(signal.aborted, false);
  request.resolve(42); await resource.refresh(); assert.equal(resource.getSnapshot().data, 42);
  releaseB(); releaseB(); assert.equal(resource.isActive(), false);
});

test("cache isolates kind, category and collection ID; TTL and LRU are bounded", async () => {
  let now = 0;
  const cache = createDiscoveryCache(3, 100, () => now);
  const a = cache.get("popular?category=a", async () => ["a"]);
  await a.refresh();
  assert.equal(cache.get("popular?category=a", async () => []), a);
  for (const key of ["popular?category=b", "latest", "collections/1"]) {
    assert.equal(cache.get(key, async () => []).getSnapshot().data, undefined);
  }
  assert.notEqual(cache.get("popular?category=a", async () => []), a);
  const detail = cache.get("collections/1", async () => []);
  assert.notEqual(cache.get("collections/2", async () => []), detail);
  now = 101;
  assert.notEqual(cache.get("collections/1", async () => []), detail);
});

test("active entries survive eviction and server snapshot never reveals cached client data", async () => {
  let now = 0;
  const cache = createDiscoveryCache(1, 100, () => now);
  const a = cache.get("home", async () => ["visible"]);
  const release = a.acquire(); await a.refresh(); now = 1000;
  cache.get("collections", async () => []);
  assert.equal(cache.get("home", async () => []), a);
  assert.equal(a.getServerSnapshot().data, undefined); release();
});

test("Home merges only failed sources; real empty results clear prior data and failures stay visible", () => {
  const previous = { podcasts: [{ id: 1 }], episodes: [{ id: 2 }], discovery: { collections: [{ id: "a" }] }, failures: [] } as unknown as Parameters<typeof mergeHomeData>[0];
  const next = { podcasts: null, episodes: [], discovery: null, failures: [{ resource: "podcasts", error: "offline" }] } as Parameters<typeof mergeHomeData>[0];
  const result = mergeHomeData(next, previous);
  assert.equal(result.podcasts, previous.podcasts);
  assert.equal(result.discovery, previous.discovery);
  assert.deepEqual(result.episodes, []);
  assert.equal(result.failures, next.failures);
  assert.equal(mergeHomeData(next).podcasts, null);
});

test("confirmed mutations cancel older GETs and remain visible on a warm return", async () => {
  const stale = deferred<number[]>();
  let second = false;
  const resource = createDiscoveryResource(() => second ? stale.promise : Promise.resolve([1, 2]));
  await resource.refresh(); second = true;
  const pending = resource.refresh(); await Promise.resolve();
  resource.update(items => items.filter(item => item !== 1));
  stale.resolve([1, 2]); await pending;
  assert.deepEqual(resource.getSnapshot().data, [2]);
});
