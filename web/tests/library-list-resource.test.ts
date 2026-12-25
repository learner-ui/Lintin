import assert from "node:assert/strict";
import test from "node:test";
// @ts-expect-error Node strip-types needs the source extension.
import { createLibraryListResource } from "../app/dashboard/episodes/library-list-resource.ts";
import type { EpisodeListItem } from "../components/EpisodeCard";

const item = (id: number) => ({ id, title: `Episode ${id}` }) as EpisodeListItem;
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

test("refresh locks immediately, deduplicates, retains rows and reports failures", async () => {
  let next = deferred<EpisodeListItem[]>();
  const calls: string[] = [];
  const resource = createLibraryListResource("/api/episodes?state=updates", async (path, init) => {
    calls.push(path); assert.equal(init.method, undefined); assert.ok(init.signal); return next.promise;
  });
  const first = resource.refresh();
  assert.equal(resource.getSnapshot().refreshing, true);
  assert.equal(first, resource.refresh());
  next.resolve([item(1)]); await first;
  assert.equal(calls.length, 1);
  assert.equal(resource.getSnapshot().loading, false);
  assert.equal(resource.needsRefresh(), false);
  next = deferred();
  const refresh = resource.refresh();
  assert.equal(resource.needsRefresh(), true);
  assert.deepEqual(resource.getSnapshot().items, [item(1)]);
  assert.equal(resource.getSnapshot().loading, false);
  next.reject(new Error("offline")); await refresh;
  assert.deepEqual(resource.getSnapshot(), { items: [item(1)], loading: false, refreshing: false, error: "offline" });
  next = deferred();
  const retry = resource.refresh();
  next.resolve([item(2)]); await retry;
  assert.equal(resource.getSnapshot().error, "");
  assert.deepEqual(resource.getSnapshot().items, [item(2)]);
});

test("cancel aborts and suppresses old completion, including adapters ignoring Abort", async () => {
  const old = deferred<EpisodeListItem[]>(), fresh = deferred<EpisodeListItem[]>();
  const signals: AbortSignal[] = [];
  const resource = createLibraryListResource("/api/episodes?state=stars", async (_path, init) => {
    signals.push(init.signal as AbortSignal); return signals.length === 1 ? old.promise : fresh.promise;
  });
  const first = resource.refresh(); await Promise.resolve();
  resource.cancel();
  assert.equal(signals[0].aborted, true);
  assert.equal(resource.needsRefresh(), true);
  const second = resource.refresh();
  fresh.resolve([item(2)]); await second;
  old.resolve([item(1)]); await first;
  assert.deepEqual(resource.getSnapshot().items, [item(2)]);
  assert.equal(resource.getSnapshot().refreshing, false);
});

test("partition resources do not cross-publish and subscriptions clean up", async () => {
  let calls = 0;
  const a = createLibraryListResource("/a", async () => [item(1)]);
  const b = createLibraryListResource("/b", async () => [item(2)]);
  const unsubscribe = a.subscribe(() => calls++);
  await a.refresh();
  assert.ok(calls > 0); const count = calls;
  unsubscribe(); await a.refresh(); await b.refresh();
  assert.equal(calls, count);
  assert.deepEqual(a.getSnapshot().items, [item(1)]);
  assert.deepEqual(b.getSnapshot().items, [item(2)]);
});

test("returning to a loaded partition keeps rows while requesting fresh membership", async () => {
  const resource = createLibraryListResource("/api/episodes?state=updates", async () => [item(1)]);
  await resource.refresh(); resource.cancel();
  assert.equal(resource.needsRefresh(), true);
  assert.equal(resource.getSnapshot().loading, false);
  assert.deepEqual(resource.getSnapshot().items, [item(1)]);
  assert.deepEqual(resource.getServerSnapshot().items, []);
  await resource.refresh(); assert.equal(resource.needsRefresh(), false);
});
