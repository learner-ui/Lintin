import assert from "node:assert/strict";
import test from "node:test";
// @ts-expect-error Node type stripping requires explicit extensions.
import { restoreDiscoveryPosition, routeLocation } from "../features/discovery/discovery-scroll-restoration.ts";

function fixture(source = "/dashboard/trending/episodes?category=a") {
  const events = new EventTarget();
  const frames = new Map<number, FrameRequestCallback>();
  const storage = new Map([["position", JSON.stringify({ source, scrollY: 500 })]]);
  const writes: ScrollToOptions[] = [];
  let id = 0;
  const browser = Object.assign(events, {
    location: { pathname: "/dashboard/trending/episodes", search: "?category=a" },
    sessionStorage: { getItem: (key: string) => storage.get(key) ?? null, removeItem: (key: string) => { storage.delete(key); } },
    requestAnimationFrame: (fn: FrameRequestCallback) => { frames.set(++id, fn); return id; },
    cancelAnimationFrame: (key: number) => { frames.delete(key); },
    scrollTo: (options: ScrollToOptions) => { writes.push(options); },
  });
  return { writes, storage, events, start: (ready = true) => restoreDiscoveryPosition("position", ready, browser as unknown as Window),
    flush: () => { const pending = [...frames.values()]; frames.clear(); pending.forEach(fn => fn(16)); } };
}

test("discovery restores once and consumes the exact query snapshot", () => {
  const f = fixture(); f.start(); f.flush(); f.start(); f.flush();
  assert.deepEqual(f.writes, [{ top: 500, behavior: "instant" }]);
  assert.equal(f.storage.size, 0);
  const other = fixture("/dashboard/trending/episodes?category=b"); other.start(); other.flush();
  assert.equal(other.writes.length, 0); assert.equal(other.storage.size, 0);
});
test("input during loading and before the restore frame cancels permanently", () => {
  for (const ready of [false, true]) for (const type of ["wheel", "touchstart", "pointerdown", "keydown"]) {
    const f = fixture(); const release = f.start(ready);
    f.events.dispatchEvent(Object.assign(new Event(type), { key: "PageDown" }));
    release(); f.start(); f.flush(); assert.equal(f.writes.length, 0);
  }
});
test("cleanup preserves pending restore and does not delete newer navigation state", () => {
  const f = fixture(); f.start(false)(); f.start()(); f.start(); f.flush();
  assert.equal(f.writes.length, 1);
  const next = fixture(); next.start(); next.storage.set("position", "new");
  next.events.dispatchEvent(new Event("wheel")); next.flush(); assert.equal(next.storage.get("position"), "new");
});

test("the app route is the path on Web and the hash route inside the iOS bundle", () => {
  assert.deepEqual(routeLocation({ pathname: "/dashboard/trending/episodes", search: "?category=a", hash: "" }),
    { pathname: "/dashboard/trending/episodes", search: "?category=a" });
  assert.deepEqual(routeLocation({ pathname: "/index.html", search: "", hash: "#/dashboard/trending/episodes?category=a" }),
    { pathname: "/dashboard/trending/episodes", search: "?category=a" });
  assert.deepEqual(routeLocation({ pathname: "/dashboard/home", search: "", hash: "#section" }), { pathname: "/dashboard/home", search: "" });
});
