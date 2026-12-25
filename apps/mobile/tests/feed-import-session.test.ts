import test from 'node:test';
import assert from 'node:assert/strict';
import { createFeedImportSession, type FeedImportState } from '../src/imports/feed-import-session.ts';
import type { FeedImportIntent, FeedImportResult } from '../src/imports/feed-import.ts';

const id = 'DCA88CA5-69B8-42F1-AFAA-A6D1DE970ACC';
const result: FeedImportResult = { schemaVersion: 1, requestID: id, podcastID: 7, episodeIDs: [8] };

test('confirmation required; duplicate submission is locked, retry retains immutable intent', async () => {
  const calls: FeedImportIntent[] = [], states: FeedImportState[] = [];
  let reject!: (error: Error) => void;
  let ids = 0;
  const session = createFeedImportSession('https://example.com/feed', 20, async intent => {
    calls.push(intent);
    if (calls.length === 1) return new Promise((_, fail) => { reject = fail; });
    return result;
  }, state => states.push(state), () => { ids++; return id; });
  await session.launch('public'); assert.equal(calls.length, 0);
  session.setStep('confirm'); session.setStep('visibility');
  await session.launch('public'); assert.equal(calls.length, 0);
  session.setStep('confirm');
  const pending = session.launch('private');
  await session.launch('public'); session.setStep('visibility');
  assert.equal(calls.length, 1); assert.equal(states.at(-1)?.step, 'progress');
  reject(new Error('lost response')); await pending;
  assert.equal(states.at(-1)?.step, 'failed'); assert.equal(states.at(-1)?.job?.status, 'RETRYABLE');
  session.retry(); await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(calls[1], calls[0]); assert.equal(ids, 1);
  assert.equal(calls[1].visibility, 'private'); assert.equal(calls[1].limit, 20);
  assert.equal(states.at(-1)?.step, 'success');
  await session.launch('public'); session.retry(); assert.equal(calls.length, 2);
});

test('dispose discards late success and failure and prevents subsequent dispatch', async () => {
  for (const fail of [false, true]) {
    const states: FeedImportState[] = [];
    let release!: () => void;
    let signal!: AbortSignal;
    const session = createFeedImportSession('https://example.com/feed', 1, async (_, inputSignal) => {
      signal = inputSignal; await new Promise<void>(resolve => { release = resolve; });
      if (fail) throw new Error('late'); return result;
    }, state => states.push(state), () => id);
    session.setStep('confirm'); const pending = session.launch('public');
    session.dispose(); const before = states.length; release(); await pending;
    assert.equal(signal.aborted, true); assert.equal(states.length, before);
    session.retry(); await session.launch('private'); assert.equal(states.length, before);
  }
});

test('an invalid range fails without native I/O', async () => {
  for (const [url, limit] of [['https://example.com/rss', 101], ['https://example.com/rss', 0]] as const) {
    let last: FeedImportState | undefined;
    const session = createFeedImportSession(url, limit, async () => { assert.fail('unexpected I/O'); }, state => { last = state; }, () => id);
    session.setStep('confirm'); await session.launch('public');
    assert.equal(last?.step, 'failed'); assert.equal(last?.job, null); assert.ok(last?.error);
  }
});

test('Apple Podcasts, Xiaoyuzhou and YouTube links reach the native resolver with the confirmed URL', async () => {
  for (const url of ['https://www.xiaoyuzhoufm.com/podcast/5e28da', 'https://podcasts.apple.com/cn/podcast/a/id1234567890',
    'https://www.youtube.com/@channel', 'https://youtu.be/dQw4w9WgXcQ']) {
    const seen: string[] = [];
    let last: FeedImportState | undefined;
    const session = createFeedImportSession(url, 20, async intent => { seen.push(intent.url); return { schemaVersion: 1 as const, requestID: intent.requestID, podcastID: 7, episodeIDs: [1] }; },
      state => { last = state; }, () => id);
    session.setStep('confirm'); await session.launch('private');
    assert.deepEqual(seen, [url]); assert.equal(last?.step, 'success');
  }
});
