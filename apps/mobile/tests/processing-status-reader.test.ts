import test from 'node:test';
import assert from 'node:assert/strict';
import { createProcessingStatusReader } from '../src/episodes/processing-status-reader.ts';

test('temporary read failure recovers through active progress to completion without starting work', async () => {
  const timers: Array<{ callback: () => void; delay: number }> = [], seen: number[] = [];
  let calls = 0, errors = 0;
  const reader = createProcessingStatusReader({
    read: async () => { calls++; if (calls <= 2) throw Error('local read failed'); return calls === 3 ? 55 : 100; },
    active: value => value !== 100, publish: value => seen.push(value), failed: () => errors++,
    schedule: (callback, delay) => { timers.push({ callback, delay }); return timers.length; }, cancel: () => {},
  });
  const tick = () => new Promise(resolve => setImmediate(resolve));
  reader.start(); await tick(); assert.equal(timers[0].delay, 1000);
  timers.shift()!.callback(); await tick(); assert.equal(timers[0].delay, 2000);
  timers.shift()!.callback(); await tick(); assert.equal(timers[0].delay, 1000);
  timers.shift()!.callback(); await tick();
  assert.deepEqual(seen, [55, 100]); assert.equal(errors, 2); assert.equal(timers.length, 0);
  reader.stop();
});

test('foreground refresh discards late reads and disposal discards late errors', async () => {
  const replies: Array<(value: number) => void> = [], seen: number[] = [];
  const signals: AbortSignal[] = [];
  let failures = 0;
  const reader = createProcessingStatusReader({
    read: signal => { signals.push(signal); return new Promise<number>(resolve => replies.push(resolve)); },
    active: () => false, publish: value => seen.push(value), failed: () => failures++,
    schedule: () => 1, cancel: () => {},
  });
  reader.start(); reader.refresh();
  assert.equal(signals[0].aborted, true);
  replies[1](100); await new Promise(resolve => setImmediate(resolve));
  replies[0](55); await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(seen, [100]);
  reader.refresh(); reader.stop(); replies[2](60); await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(seen, [100]); assert.equal(failures, 0);
});
