import assert from 'node:assert/strict';
import test from 'node:test';
import { normalizeFeedURL, readFeedPreview, readFeedResult, readSubscriptionRefresh } from '../src/library/feed-contract.ts';

test('RSS input accepts only credential-free HTTP URLs', () => {
  assert.equal(normalizeFeedURL(' https://example.com/rss '), 'https://example.com/rss');
  for (const url of ['file:///a', 'javascript:alert(1)', 'https://a:b@example.com/rss', 'https://example.com/rss#x']) assert.throws(() => normalizeFeedURL(url));
});
test('subscription refresh summaries carry real validated counts', () => {
  assert.deepEqual(readSubscriptionRefresh({ checked: 3, changed: 1, failed: 1 }), { checked: 3, changed: 1, failed: 1 });
  assert.deepEqual(readSubscriptionRefresh({ checked: 0, changed: 0, failed: 0 }), { checked: 0, changed: 0, failed: 0 });
  for (const bad of [null, {}, { checked: 1, changed: 0 }, { checked: 1, changed: 0, failed: -1 }, { checked: 1, changed: 1, failed: 1 },
    { checked: '1', changed: 0, failed: 0 }, { checked: 1.5, changed: 0, failed: 0 }]) assert.throws(() => readSubscriptionRefresh(bad));
});
test('refresh result must contain real validated counts', () => {
  const result = { podcastID: 1, notModified: false, receivedEpisodes: 3, skippedItems: 1 };
  assert.deepEqual(readFeedResult({ result }), result);
  assert.throws(() => readFeedResult({ result: { ...result, receivedEpisodes: -1 } }));
  assert.throws(() => readFeedResult({}));
});
test('OPML preview maps to the Web preview DTO and drops non-HTTP artwork', () => {
  assert.deepEqual(readFeedPreview({ title: ' 播客 ', imageURL: 'https://img.example/a.jpg', url: 'https://example.com/rss' }), { title: '播客', image_url: 'https://img.example/a.jpg' });
  assert.deepEqual(readFeedPreview({ title: '播客', imageURL: null }), { title: '播客', image_url: null });
  assert.deepEqual(readFeedPreview({ title: '播客', imageURL: 'javascript:alert(1)' }), { title: '播客', image_url: null });
  for (const bad of [null, {}, { title: '' }, { title: 3 }, { title: 'x', imageURL: 4 }]) assert.throws(() => readFeedPreview(bad));
});
