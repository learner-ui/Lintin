import assert from "node:assert/strict";
import test from "node:test";
// @ts-expect-error Node's type-stripping loader requires the explicit TypeScript extension.
import { HOME_RETURN_POSITION_KEY, restoreHomePosition } from "../app/dashboard/home/home-scroll-restoration.ts";

function fixture(raw = JSON.stringify({ scrollY: 500, rails: { podcasts: 320 } })) {
  const events = new EventTarget();
  const frames = new Map<number, FrameRequestCallback>();
  const storage = new Map([[HOME_RETURN_POSITION_KEY, raw]]);
  const writes: ScrollToOptions[] = [];
  let id = 0;
  const rail = { dataset: { homeRailKey: "podcasts" }, scrollLeft: 0,
    scrollTo({ left }: ScrollToOptions) { this.scrollLeft = left ?? 0; } };
  const browser = Object.assign(events, {
    scrollY: 0,
    sessionStorage: {
      getItem: (key: string) => storage.get(key) ?? null,
      removeItem: (key: string) => { storage.delete(key); },
    },
    requestAnimationFrame: (fn: FrameRequestCallback) => { frames.set(++id, fn); return id; },
    cancelAnimationFrame: (frame: number) => { frames.delete(frame); },
    scrollTo(options: ScrollToOptions) { writes.push(options); this.scrollY = Math.min(1000, options.top ?? 0); },
  });
  const page = { querySelectorAll: () => [rail] } as unknown as HTMLElement;
  const start = (ready = true) => restoreHomePosition(page, ready, browser as unknown as Window);
  const flush = () => {
    const pending = [...frames.values()]; frames.clear();
    pending.forEach(fn => fn(16));
  };
  const input = (type: string, key?: string) => events.dispatchEvent(Object.assign(new Event(type), { key }));
  return { browser, frames, storage, writes, rail, start, flush, input };
}

test("restores both axes once, consumes snapshot, and never pulls back later scrolling", () => {
  const f = fixture(); f.start(); f.flush();
  assert.equal(f.browser.scrollY, 500); assert.equal(f.rail.scrollLeft, 320);
  assert.deepEqual(f.writes, [{ top: 500, behavior: "instant" }]);
  assert.equal(f.storage.size, 0); assert.equal(f.frames.size, 0);
  f.browser.scrollY = 900; f.rail.scrollLeft = 640;
  for (let i = 0; i < 120; i++) f.flush();
  assert.equal(f.browser.scrollY, 900); assert.equal(f.rail.scrollLeft, 640);
  f.start(); f.flush(); assert.equal(f.writes.length, 1);
});

for (const [type, key] of [["wheel"], ["touchstart"], ["pointerdown"], ["keydown", "PageDown"], ["keydown", "ArrowLeft"], ["keydown", " "]]) {
  test(`${type} ${key ?? ""} cancels before data and before a scheduled restore`, () => {
    for (const ready of [false, true]) {
      const f = fixture(); const cleanup = f.start(ready);
      f.input(type, key); f.browser.scrollY = 200; f.rail.scrollLeft = 150;
      cleanup(); f.start(true); f.flush();
      assert.equal(f.writes.length, 0); assert.equal(f.browser.scrollY, 200);
      assert.equal(f.rail.scrollLeft, 150); assert.equal(f.storage.size, 0);
    }
  });
}

test("readiness changes and StrictMode cleanup preserve pending restoration", () => {
  const f = fixture(); f.start(false)();
  assert.equal(f.storage.size, 1);
  f.start()(); f.flush(); assert.equal(f.writes.length, 0);
  f.start(); f.flush(); assert.equal(f.browser.scrollY, 500);
});

test("ordinary keys do not cancel and obsolete listeners cannot consume a later snapshot", () => {
  const f = fixture(); f.start(); f.input("keydown", "a"); f.flush();
  assert.equal(f.writes.length, 1);
  f.storage.set(HOME_RETURN_POSITION_KEY, "new snapshot"); f.input("wheel");
  assert.equal(f.storage.get(HOME_RETURN_POSITION_KEY), "new snapshot");
});

test("interruption never consumes a newer navigation snapshot", () => {
  const f = fixture(); f.start(); f.storage.set(HOME_RETURN_POSITION_KEY, "new snapshot");
  f.input("pointerdown"); f.flush();
  assert.equal(f.writes.length, 0); assert.equal(f.storage.get(HOME_RETURN_POSITION_KEY), "new snapshot");
});

test("malformed snapshots finish safely and out-of-range positions use native clamping", () => {
  const bad = fixture("{"); bad.start(); bad.flush();
  assert.equal(bad.writes.length, 0); assert.equal(bad.storage.size, 0);
  const far = fixture(JSON.stringify({ scrollY: 9000 })); far.start(); far.flush();
  assert.equal(far.browser.scrollY, 1000); assert.equal(far.frames.size, 0);
  const negative = fixture(JSON.stringify({ scrollY: -10, rails: { podcasts: -20 } }));
  negative.start(); negative.flush(); assert.equal(negative.browser.scrollY, 0); assert.equal(negative.rail.scrollLeft, 0);
});

test("blocked storage does not break Home mount", () => {
  const f = fixture(); f.browser.sessionStorage.getItem = () => { throw new Error("SecurityError"); };
  assert.doesNotThrow(() => f.start()); assert.equal(f.frames.size, 0);
});
