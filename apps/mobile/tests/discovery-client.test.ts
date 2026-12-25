import assert from 'node:assert/strict';
import test from 'node:test';
import { createDiscoveryClient, readDiscoveryEpisode, readHomeDiscovery, type DiscoveryBridge } from '../src/discovery/discovery-client.ts';
import { loadDeviceHome } from '../src/discovery/device-home-data.ts';
import { readLibrarySnapshot } from '../src/library/library-contract.ts';

const episode = { id: 11, podcast_id: 3, title: '单集', published_at: '2026-09-27T08:00:00.000Z', description: null, duration_seconds: 60,
  podcast_title: '播客', podcast_image_url: null, episode_image_url: null, category: 'Technology', podcast_rank: 1,
  processing_status: 'CATALOGED', source_storefront: 'cn', source_rank: 1, source_provider: 'apple-marketing-tools', source_score: null };
const podcast = { id: 3, title: '播客', author: null, image_url: null, feed_url: 'https://f.invalid/rss', episode_count: 8,
  latest_published_at: '2026-09-27T08:00:00.000Z', category: 'Technology', rank: 1, source_storefront: 'cn', source_rank: 1,
  source_provider: 'apple-marketing-tools' };
const collection = { id: 'ai-agents', name: '合集', episode_count: 1, episodes: [episode], description: '说明', curator_name: 'Local editorial rules',
  selection_basis: 'metadata_topic_editorial_v3' };
const metadata = { provider: 'apple-marketing-tools', storefront: 'cn', generated_at: '2026-09-28T00:00:00.000Z', public_podcast_count: 1,
  public_episode_count: 1, ranking_basis: { popular_podcasts: 'external_chart_rank_v1' }, storefronts: ['cn'], providers: ['apple-marketing-tools'],
  source_count: 1, source_snapshots: [] };
const home = { collections: [collection], for_you: [episode], popular_episodes: [episode], popular_podcasts: [podcast], latest: [], metadata };
const reply = (value: unknown) => ({ valueJSON: JSON.stringify(value) });

function fixture(overrides: Partial<Record<keyof DiscoveryBridge, (input: never) => Promise<unknown>>> = {}) {
  const calls: unknown[] = [];
  const bridge = {
    async home() { calls.push(['home']); return reply(home); },
    async podcasts(input: unknown) { calls.push(['podcasts', input]); return reply([podcast]); },
    async episodes(input: unknown) { calls.push(['episodes', input]); return reply([episode]); },
    async collections(input: unknown) { calls.push(['collections', input]); return reply([collection]); },
    async collection(input: unknown) { calls.push(['collection', input]); return reply(collection); },
    async shareCollection(input: unknown) { calls.push(['share', input]); return { completed: true }; },
    ...overrides,
  } as DiscoveryBridge;
  return { calls, client: createDiscoveryClient(bridge, () => {}) };
}

test('native discovery replies reach the shared pages only after validation', async () => {
  const { client, calls } = fixture();
  assert.deepEqual(await client.home(), home);
  assert.deepEqual(await client.podcasts(100, null, 'all'), [podcast]);
  assert.deepEqual(await client.episodes('latest', 60, 'Technology', 'zh'), [episode]);
  assert.deepEqual((await client.collection(' AI-Agents ')).id, 'ai-agents');
  assert.deepEqual(calls, [['home'], ['podcasts', { limit: 100, language: 'all' }],
    ['episodes', { kind: 'latest', limit: 60, language: 'zh', category: 'Technology' }], ['collection', { id: 'ai-agents' }]]);
  for (const bad of [{ ...episode, processing_status: 'DONE' }, { ...episode, id: 0 }, { ...episode, published_at: null }]) {
    assert.throws(() => readDiscoveryEpisode(bad), /格式无效/);
  }
  assert.throws(() => readHomeDiscovery({ ...home, popular_episodes: [episode, episode] }), /身份重复/);
  assert.throws(() => readHomeDiscovery({ ...home, metadata: undefined }), /格式无效/);
  assert.equal(readHomeDiscovery({ ...home, refreshing: true }).refreshing, true);
  assert.throws(() => readHomeDiscovery({ ...home, refreshing: 'yes' }), /格式无效/);
});

test('requests outside the Web limits never reach Native, and a stale or foreign reply is rejected', async () => {
  const { client, calls } = fixture({ async collection() { return reply({ ...collection, id: 'other' }); } });
  assert.throws(() => client.podcasts(0, null, 'all'), /请求无效/);
  assert.throws(() => client.episodes('popular', 101, null, 'all'), /请求无效/);
  assert.throws(() => client.episodes('popular', 10, '', 'all'), /请求无效/);
  assert.throws(() => client.collection('../x'), /合集身份无效/);
  await assert.rejects(client.collection('ai-agents'), /身份不一致/);
  const controller = new AbortController(); controller.abort();
  await assert.rejects(client.home(controller.signal), { name: 'AbortError' });
  assert.deepEqual(calls, []);
});

test('a dismissed Share Sheet is a cancellation, as on Web', async () => {
  const { client } = fixture({ async shareCollection() { return { completed: false }; } });
  await assert.rejects(client.shareCollection('ai-agents'), { name: 'AbortError' });
});

test('Home keeps each source independent and retains a failed source’s last snapshot', async () => {
  const signal = new AbortController().signal;
  const updates = readLibrarySnapshot({ episodes: Array.from({ length: 14 }, (_, index) => ({ id: index + 1, podcastID: 2, title: `集${index}`,
    podcastTitle: '播客', positionSeconds: 0, hasLocalAudio: false })) });
  const library = [{ id: 2, title: '播客', image_url: null, following: true }];
  const first = await loadDeviceHome(signal, undefined, {
    podcasts: async () => library, updates: async () => updates, discovery: async () => readHomeDiscovery(home) });
  assert.equal(first.failures.length, 0); assert.equal(first.episodes?.length, 12, 'Web reads 12 updates');
  assert.equal(first.episodes?.[0].id, 1);
  const failed = await loadDeviceHome(signal, first, {
    podcasts: async () => library, updates: async () => { throw new Error('offline'); }, discovery: async () => { throw new Error('offline'); } });
  assert.deepEqual(failed.failures.map(item => (item as { resource: string }).resource), ['episodes', 'discovery']);
  assert.equal(failed.episodes, first.episodes); assert.equal(failed.discovery, first.discovery);
  const empty = await loadDeviceHome(signal, undefined, {
    podcasts: async () => { throw new Error('x'); }, updates: async () => { throw new Error('x'); }, discovery: async () => { throw new Error('x'); } });
  assert.equal(empty.failures.length, 3); assert.equal(empty.podcasts, null);
});
