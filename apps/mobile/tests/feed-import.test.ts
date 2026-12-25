import test from 'node:test';
import assert from 'node:assert/strict';
import { createFeedImportClient, readFeedImportResult, validateFeedImportIntent, type FeedImportIntent } from '../src/imports/feed-import.ts';

const intent: FeedImportIntent = { requestID: 'dca88ca5-69b8-42f1-afaa-a6d1de970acc', url: 'https://example.com/feed', limit: 2, visibility: 'private' };
const result = { schemaVersion: 1, requestID: intent.requestID.toUpperCase(), podcastID: 7, episodeIDs: [9, 3] };

test('explicit feed import validates intent and result identity before exposing it to UI', () => {
  assert.equal(validateFeedImportIntent(intent).requestID, result.requestID);
  assert.deepEqual(readFeedImportResult({ result }, intent), result);
  for (const bad of [{ requestID: '' }, { url: 'file:///a' }, { limit: 0 }, { limit: 101 }, { limit: 1.5 }, { visibility: 'other' }]) {
    assert.throws(() => validateFeedImportIntent({ ...intent, ...bad } as FeedImportIntent));
  }
  for (const bad of [{ schemaVersion: 2 }, { requestID: 'other' }, { podcastID: 0 }, { episodeIDs: [] },
    { episodeIDs: [1, 1] }, { episodeIDs: [1, 2, 3] }, { episodeIDs: [1, -2] }]) {
    assert.throws(() => readFeedImportResult({ result: { ...result, ...bad } }, intent));
  }
});

test('retries retain the same confirmed native intent and do not create a new id', async () => {
  const calls: unknown[] = [];
  const client = createFeedImportClient({ async importFeed(input) {
    calls.push(input); if (calls.length === 1) throw new Error('transport lost'); return { result };
  } }, () => {});
  const signal = new AbortController().signal;
  await assert.rejects(client(intent, signal), /transport lost/);
  assert.deepEqual(await client(intent, signal), result);
  assert.deepEqual(calls[0], calls[1]);
  assert.deepEqual(calls[0], { ...intent, requestID: result.requestID, confirmed: true });
});

test('aborted or unavailable UI does not publish late responses or call Native before dispatch', async () => {
  let release!: (value: unknown) => void;
  let calls = 0;
  const client = createFeedImportClient({ importFeed() { calls++; return new Promise(resolve => { release = resolve; }); } }, () => {});
  const controller = new AbortController();
  const pending = client(intent, controller.signal);
  controller.abort(); release({ result });
  await assert.rejects(pending, { name: 'AbortError' });
  await assert.rejects(client(intent, controller.signal), { name: 'AbortError' });
  assert.equal(calls, 1);
  const unavailable = createFeedImportClient({ async importFeed() { calls++; return { result }; } }, () => { throw new Error('device required'); });
  await assert.rejects(unavailable(intent, new AbortController().signal), /device required/);
  assert.equal(calls, 1);
});
