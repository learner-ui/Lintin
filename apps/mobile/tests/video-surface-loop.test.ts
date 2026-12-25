import test from 'node:test';
import assert from 'node:assert/strict';
import { createSurfaceLayoutLoop, SURFACE_ACTIVE_MS, SURFACE_IDLE_MS } from '../src/player/video-surface-loop.ts';

const FRAME_MS = 16;

/** Virtual clock: frames fire every 16 ms, timers after their delay; callbacks run in time order. */
function harness(changed: (time: number) => boolean) {
  let now = 0, nextID = 1;
  const pending = new Map<number, { at: number; kind: 'frame' | 'timer'; callback: () => void }>();
  const ticks: number[] = [];
  const loop = createSurfaceLayoutLoop({
    tick: () => { ticks.push(now); return changed(now); },
    requestFrame: callback => { const id = nextID++; pending.set(id, { at: now + FRAME_MS, kind: 'frame', callback }); return id; },
    cancelFrame: id => { pending.delete(id as number); },
    setTimer: (callback, milliseconds) => { const id = nextID++; pending.set(id, { at: now + milliseconds, kind: 'timer', callback }); return id; },
    clearTimer: id => { pending.delete(id as number); },
    now: () => now,
  });
  return {
    loop, ticks, pending,
    at(time: number) { now = time; },
    advance(to: number) {
      for (;;) {
        let id = -1, next: { at: number; callback: () => void } | null = null;
        for (const [key, item] of pending) if (item.at <= to && (!next || item.at < next.at)) { next = item; id = key; }
        if (!next) break;
        assert.ok(pending.size <= 1, 'exactly one pending callback');
        pending.delete(id); now = next.at; next.callback();
      }
      now = to;
    },
    kinds() { return [...pending.values()].map(item => item.kind); },
  };
}

test('an idle surface is re-checked twice a second instead of every frame', () => {
  const run = harness(() => false);
  run.loop.start();
  run.advance(SURFACE_ACTIVE_MS + 50);
  assert.deepEqual(run.kinds(), ['timer'], 'tracking stops once nothing moves');
  run.advance(10_000);
  const perFrame = 10_000 / FRAME_MS;
  assert.ok(run.ticks.length < 70, `measured ${run.ticks.length} times in 10 s`);
  assert.ok(run.ticks.length < perFrame / 8, 'well below the old every-frame cost');
  const idle = run.ticks.filter(time => time > SURFACE_ACTIVE_MS + FRAME_MS);
  assert.ok(idle.every((time, index) => index === 0 || time - idle[index - 1] === SURFACE_IDLE_MS));
  run.loop.stop();
});

test('a wake-up while idle tracks every frame at once, then settles back', () => {
  const run = harness(() => false);
  run.loop.start();
  run.advance(5_000);
  run.at(5_000); run.loop.wake();
  assert.deepEqual(run.kinds(), ['frame'], 'the idle timer is replaced by a frame');
  const before = run.ticks.length;
  run.advance(5_000 + SURFACE_ACTIVE_MS);
  const burst = run.ticks.slice(before);
  assert.equal(burst[0], 5_000 + FRAME_MS, 'measured on the very next frame');
  assert.ok(burst.every((time, index) => index === 0 || time - burst[index - 1] === FRAME_MS));
  run.advance(5_000 + SURFACE_ACTIVE_MS + 100);
  assert.deepEqual(run.kinds(), ['timer']);
  run.loop.stop();
});

test('geometry that keeps changing keeps the frame-by-frame tracking alive', () => {
  const run = harness(time => time < 3_000);
  run.loop.start();
  run.advance(3_000);
  assert.deepEqual(run.kinds(), ['frame']);
  assert.ok(run.ticks.length >= Math.floor(3_000 / FRAME_MS));
  run.advance(3_000 + SURFACE_ACTIVE_MS + 100);
  assert.deepEqual(run.kinds(), ['timer'], 'stops 600 ms after the last change');
  run.loop.stop();
});

test('start measures immediately even when an earlier wake left a check pending', () => {
  const run = harness(() => false);
  run.loop.wake();
  run.advance(700);
  assert.deepEqual(run.kinds(), ['timer']);
  const before = run.ticks.length;
  run.at(700); run.loop.start();
  assert.equal(run.ticks.length, before + 1);
  assert.equal(run.ticks.at(-1), 700);
  assert.deepEqual(run.kinds(), ['frame']);
  run.loop.stop();
});

test('stop cancels the pending callback and later wakes do nothing', () => {
  const run = harness(() => true);
  run.loop.start();
  run.advance(100);
  run.loop.wake(); run.loop.wake();
  assert.equal(run.pending.size, 1, 'repeated wakes never stack callbacks');
  run.loop.stop();
  assert.equal(run.pending.size, 0);
  const count = run.ticks.length;
  run.loop.wake(); run.loop.start();
  run.advance(5_000);
  assert.equal(run.ticks.length, count);
});
