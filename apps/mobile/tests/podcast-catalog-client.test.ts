import assert from 'node:assert/strict';
import test from 'node:test';
import { createPodcastCatalogClient, readLibraryPodcasts, readPodcastDetail, type PodcastCatalogBridge } from '../src/podcasts/podcast-catalog-client.ts';

const podcast = { id: 5, title: '播客', image_url: null, feed_url: 'https://example.test/feed.xml', following: true, starred: false,
  episode_count: 3, latest_published_at: '2026-09-01T00:00:00.000Z', list_id: 2, list_name: '收听', author: '作者',
  description: '<p>简介</p>', notifications_enabled: true, library_episode_count: 1 };
const row = (id: number, podcastID = 5) => ({ id, podcastID, title: `集${id}`, podcastTitle: '播客', positionSeconds: 0,
  hasLocalAudio: false, workspaceReady: false, hasTranscript: id === 1 });
const signal = () => new AbortController().signal;

test('detail maps native facts and leaves corpus counts the device does not track absent', () => {
  const detail = readPodcastDetail({ podcast }, 5);
  assert.equal(detail.in_library, true); assert.equal(detail.library_episodes, 1); assert.equal(detail.episodes, 3);
  assert.equal(detail.notifications_enabled, true); assert.equal(detail.list_name, '收听'); assert.equal(detail.author, '作者');
  for (const field of ['public_episodes', 'in_public']) assert.equal(field in detail, false);
  assert.equal(readPodcastDetail({ podcast: { ...podcast, library_episode_count: 0 } }, 5).in_library, false);
});

test('detail rejects identity drift, missing user state and malformed metadata', () => {
  assert.throws(() => readPodcastDetail({ podcast }, 6), /身份/);
  assert.throws(() => readPodcastDetail({ podcast: { ...podcast, notifications_enabled: undefined } }, 5), /用户状态/);
  assert.throws(() => readPodcastDetail({ podcast: { ...podcast, library_episode_count: undefined } }, 5), /用户状态/);
  for (const invalid of [{ list_id: 0 }, { list_name: 3 }, { author: {} }, { notifications_enabled: 1 }, { library_episode_count: 4 }]) {
    assert.throws(() => readPodcastDetail({ podcast: { ...podcast, ...invalid } }, 5), /格式/);
  }
  assert.throws(() => readPodcastDetail(null, 5));
});

test('episode pages stay inside the requested podcast and page size; invalid requests never dispatch', async () => {
  const calls: unknown[] = [];
  const bridge: PodcastCatalogBridge = {
    async catalogHistory() { return { history: { status: "unknown", has_more: true, added: 0 } }; },
    async loadCatalogHistory() { return { history: { status: "exhausted", has_more: false, added: 0 } }; },
    async listPodcasts() { throw new Error('unused'); },
    async getPodcast(input) { calls.push(input); return { podcast }; },
    async podcastEpisodes(input) { calls.push(input); return { episodes: [row(1), row(2)] }; },
  };
  const client = createPodcastCatalogClient(bridge, () => {});
  const rows = await client.episodes(5, 20, 21, true, signal());
  assert.deepEqual(rows.map(item => item.id), [1, 2]);
  assert.equal(rows[0].hasTranscript, true);
  assert.deepEqual(calls, [{ id: 5, offset: 20, limit: 21, oldestFirst: true }]);
  for (const args of [[0, 0, 21], [5, -1, 21], [5, 0, 0], [5, 0, 101], [5, 1.5, 21]] as const) {
    await assert.rejects(client.episodes(args[0], args[1], args[2], false, signal()), /无效/);
  }
  await assert.rejects(client.podcast(0, signal()), /无效/);
  assert.equal(calls.length, 1);
  bridge.podcastEpisodes = async () => ({ episodes: [row(1, 6)] });
  await assert.rejects(client.episodes(5, 0, 21, false, signal()), /分页数据无效/);
  bridge.podcastEpisodes = async () => ({ episodes: [row(1), row(2)] });
  await assert.rejects(client.episodes(5, 0, 1, false, signal()), /分页数据无效/);
});

test('aborted reads never dispatch or publish a late native reply', async () => {
  let dispatched = 0;
  const controller = new AbortController();
  const bridge: PodcastCatalogBridge = {
    async catalogHistory() { return { history: { status: "unknown", has_more: true, added: 0 } }; },
    async loadCatalogHistory() { return { history: { status: "exhausted", has_more: false, added: 0 } }; },
    async listPodcasts() { throw new Error('unused'); },
    async getPodcast() { dispatched++; controller.abort(); return { podcast }; },
    async podcastEpisodes() { dispatched++; return { episodes: [] }; },
  };
  const client = createPodcastCatalogClient(bridge, () => {});
  await assert.rejects(client.podcast(5, controller.signal), { name: 'AbortError' });
  await assert.rejects(client.episodes(5, 0, 21, false, controller.signal), { name: 'AbortError' });
  assert.equal(dispatched, 1);
  await assert.rejects(createPodcastCatalogClient(bridge, () => { throw new Error('请在 iOS App 中打开'); }).podcast(5, signal()), /iOS/);
  assert.equal(dispatched, 1);
});

test('Library / Podcasts rows keep native membership facts and reject malformed or duplicate identities', async () => {
  const bridge: PodcastCatalogBridge = {
    async catalogHistory() { return { history: { status: "unknown", has_more: true, added: 0 } }; },
    async loadCatalogHistory() { return { history: { status: "exhausted", has_more: false, added: 0 } }; },
    async listPodcasts() { return { podcasts: [podcast, { ...podcast, id: 6, list_id: null, list_name: null, resolved_at: '2026-09-21T14:13:20.000Z' }] }; },
    async getPodcast() { throw new Error('unused'); },
    async podcastEpisodes() { throw new Error('unused'); },
  };
  const client = createPodcastCatalogClient(bridge, () => {});
  const rows = await client.list(signal());
  assert.deepEqual(rows.map(row => [row.id, row.following, row.starred, row.list_name, row.resolved_at]),
    [[5, true, false, '收听', null], [6, true, false, null, '2026-09-21T14:13:20.000Z']]);
  assert.equal('feed_url' in rows[0], false, 'the index row does not need the feed address');
  assert.throws(() => readLibraryPodcasts({ podcasts: [podcast, podcast] }), /重复/);
  assert.throws(() => readLibraryPodcasts({ podcasts: [{ ...podcast, resolved_at: 3 }] }), /格式/);
  assert.throws(() => readLibraryPodcasts({ items: [] }), /格式/);
  const controller = new AbortController();
  bridge.listPodcasts = async () => { controller.abort(); return { podcasts: [] }; };
  await assert.rejects(client.list(controller.signal), { name: 'AbortError' });
});

 test('history bridge validates terminal states and suppresses aborted completion', async () => {
  const controller = new AbortController();
  const calls: unknown[] = [];
  const bridge: PodcastCatalogBridge = {
    listPodcasts: async () => ({}), getPodcast: async () => ({}), podcastEpisodes: async () => ({}),
    catalogHistory: async input => { calls.push(input); return { history: { status: 'unknown', has_more: true, added: 0 } }; },
    loadCatalogHistory: async input => { calls.push(input); return { history: { status: 'more', has_more: true, added: 20 } }; },
  };
  const client = createPodcastCatalogClient(bridge, () => {});
  assert.equal((await client.history(5, controller.signal)).has_more, true);
  assert.equal((await client.history(5, controller.signal, 'request')).added, 20);
  assert.deepEqual(calls, [{ id: 5 }, { id: 5, requestKey: 'request' }]);
  bridge.catalogHistory = async () => ({ history: { status: 'exhausted', has_more: true, added: 0 } });
  await assert.rejects(client.history(5, controller.signal), /状态无效/);
  bridge.loadCatalogHistory = async () => { controller.abort(); return { history: { status: 'exhausted', has_more: false, added: 0 } }; };
  await assert.rejects(client.history(5, controller.signal, 'request'), { name: 'AbortError' });
});
