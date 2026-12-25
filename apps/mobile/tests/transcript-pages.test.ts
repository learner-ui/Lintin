import assert from 'node:assert/strict';
import test from 'node:test';
import { TranscriptPages } from '../src/asr/transcript-pages.ts';
import type { TranscriptSegment, TranscriptSummary } from '../src/asr/asr-contract.ts';

const summary: TranscriptSummary = { episodeID: 1, taskID: 'old', revision: 1, rawSHA256: 'a'.repeat(64),
  language: null, segmentCount: 3000, contentBytes: 30000 };
const flush = () => new Promise(resolve => setTimeout(resolve, 0));
const segments = (offset: number) => Array.from({ length: 100 }, (_, i) =>
  ({ index: offset + i, start: offset + i, end: offset + i + 1, text: 'text', speaker: 'A' }));

test('visible pages deduplicate, include speaker predecessor and evict distant text', async () => {
  const requests: number[] = [];
  const store = new TranscriptPages(summary, { page: async (_summary, offset) => { requests.push(offset); return segments(offset); } });
  assert.deepEqual(requests, []);
  store.connect();
  store.show(100, 103); store.show(100, 103);
  await flush();
  assert.deepEqual(requests, [0, 100]);
  assert.equal(store.segment(99)?.index, 99);
  for (let page = 2; page < 25; page++) { store.show(page * 100 + 1, page * 100 + 3); await flush(); }
  assert.ok(store.cachedSegments <= 800);
  assert.equal(store.segment(0), undefined);
  assert.equal(store.segment(2402)?.index, 2402);
  store.disconnect();
});

test('failed reads require explicit retry and preserve other loaded pages', async () => {
  let attempts = 0;
  const store = new TranscriptPages(summary, { page: async (_summary, offset) => {
    if (offset === 100 && ++attempts === 1) throw new Error('read failure');
    return segments(offset);
  } });
  store.connect(); store.show(99, 102); await flush();
  assert.equal(store.hasError(100), true);
  assert.equal(store.segment(99)?.index, 99);
  store.show(99, 102); await flush();
  assert.equal(attempts, 1);
  store.retry(); await flush();
  assert.equal(attempts, 2); assert.equal(store.segment(101)?.index, 101);
  store.disconnect();
});

test('unmount, range replacement and Strict Mode reconnect discard obsolete native reads', async () => {
  const pending: { offset: number; signal: AbortSignal; finish: (rows: TranscriptSegment[]) => void }[] = [];
  const store = new TranscriptPages(summary, { page: async (_summary, offset, signal) =>
    new Promise(resolve => { pending.push({ offset, signal, finish: resolve }); }) });
  store.connect(); store.show(0, 3); store.disconnect(); store.connect();
  assert.equal(pending[0].signal.aborted, true);
  pending[0].finish(segments(0)); await flush();
  assert.equal(store.segment(0), undefined);
  pending[1].finish(segments(0)); await flush();
  assert.equal(store.segment(0)?.index, 0);
  store.show(500, 503);
  const abandoned = pending.slice(2);
  store.show(1000, 1003);
  for (const item of abandoned) { assert.equal(item.signal.aborted, true); item.finish(segments(item.offset)); }
  await flush();
  assert.equal(store.segment(500), undefined);
  store.disconnect();
  for (const item of pending.slice(4)) item.finish(segments(item.offset));
  await flush();
  assert.equal(store.segment(1000), undefined);
  assert.throws(() => store.show(0, 1000));
});
