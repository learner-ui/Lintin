import assert from 'node:assert/strict';
import test from 'node:test';
import { createListDetailPort } from '../src/lists/list-detail-port.ts';
import { createSavedListsClient, type SavedListsBridge } from '../src/lists/saved-lists-client.ts';
import type { CatalogEpisode } from '../src/library/catalog.ts';

function setup() {
  const item = { id: 3, name: '保留列表', kind: 'episodes', icon: 'book', description: null, episodeIDs: [7], podcastIDs: [] as number[], clipIDs: [] as string[] };
  const calls: string[] = [];
  const reply = () => ({ valueJSON: JSON.stringify(item) });
  const bridge: SavedListsBridge = {
    async podcastState({ id }) { return { valueJSON: JSON.stringify(id) }; },
    async podcasts() { return { valueJSON: '[]' }; },
    async all() { return { valueJSON: JSON.stringify([item]) }; },
    async read() { calls.push('read'); return reply(); },
    async create() { return reply(); },
    async update(input) { item.name = input.name; return reply(); },
    async delete() { calls.push('delete'); return { valueJSON: '3' }; },
    async moveEpisode({ episodeID }) { calls.push('move:' + episodeID); item.episodeIDs.push(episodeID); return reply(); },
    async removeEpisode({ episodeID, listID }) { calls.push('remove:' + listID); item.episodeIDs = item.episodeIDs.filter(id => id !== episodeID); return reply(); },
    async movePodcast() { throw new Error('not used'); },
    async removePodcast() { throw new Error('not used'); },
    async reorder() { return reply(); },
  };
  const episode = async (id: number): Promise<CatalogEpisode> => ({ id, podcastID: 1, title: '节目' + id, podcastTitle: '播客', positionSeconds: 0, hasLocalAudio: false, remoteAudioUrl: null });
  const dependencies = { lists: createSavedListsClient(bridge, () => {}), episode,
    episodes: async () => [await episode(8)], enqueue: async (id: number) => { calls.push('queue:' + id); }, deleted: () => { calls.push('navigate'); } };
  return { item, calls, bridge, dependencies, ...createListDetailPort(3, dependencies) };
}
test('list details preserve old Clip membership and reject incomplete reads instead of hiding members', async () => {
  const f = setup();
  const id = 'a'.repeat(32);
  f.item.clipIDs = [id];
  const clip = { id, episode_id: 7, start_seconds: 0, end_seconds: 1, title: 'Old Clip', status: 'SUCCEEDED',
    created_at: '2020-01-01', episode_title: 'Episode', podcast_title: 'Podcast', episode_image_url: null,
    podcast_image_url: null, list_id: 3, list_name: '保留列表', added_at: null, excerpt: '' };
  const { port } = createListDetailPort(3, { ...f.dependencies, clips: async () => [clip] });
  const value = await port.read(new AbortController().signal);
  assert.equal(value.clip_count, 1);
  assert.deepEqual(value.clips?.map(item => item.id), [id]);
  const incomplete = createListDetailPort(3, { ...f.dependencies, clips: async () => [] });
  await assert.rejects(incomplete.port.read(new AbortController().signal), /已变更/);
});
test('mixed legacy detail includes native podcast metadata with the original list identity', async () => {
  const f = setup();
  f.item.podcastIDs = [5];
  const podcast = { id: 5, title: '播客', image_url: null, feed_url: 'https://example.test/feed', following: true, starred: false, episode_count: 12, latest_published_at: null };
  f.bridge.podcasts = async ({ id }) => { assert.equal(id, 3); return { valueJSON: JSON.stringify([podcast]) }; };
  const detail = await f.port.read(new AbortController().signal);
  assert.equal(detail.podcast_count, 1);
  assert.deepEqual(detail.podcasts, [{ ...podcast, list_id: 3, list_name: '保留列表' }]);
  assert.deepEqual(detail.episodes.map(item => item.id), [7]);
});
test('detail retains members outside library and move/remove refresh actual membership', async () => {
  const f = setup(), signal = new AbortController().signal;
  const detail = await f.port.read(signal);
  assert.deepEqual(detail.episodes.map(e => e.id), [7]);
  assert.deepEqual((await f.port.episodes(signal)).map(e => e.id), [8]);
  assert.deepEqual((await f.port.add(8, signal)).episodes.map(e => e.id), [7, 8]);
  assert.deepEqual((await f.removeMember(7, signal)).episodes.map(e => e.id), [8]);
  assert.ok(f.calls.includes('remove:3'));
  await f.port.remove(signal);
  assert.deepEqual(f.calls.slice(-2), ['delete', 'navigate']);
});
test('queue failure stops at failed member and cancellation does not queue remaining members', async () => {
  const f = setup(), controller = new AbortController();
  const episode = (await f.port.read(controller.signal)).episodes[0];
  f.dependencies.enqueue = async id => { f.calls.push('queue:' + id); controller.abort(); };
  await assert.rejects(f.port.queue([episode, { ...episode, id: 8 }], controller.signal), { name: 'AbortError' });
  assert.deepEqual(f.calls.filter(c => c.startsWith('queue:')), ['queue:7']);
  f.dependencies.enqueue = async () => { throw new Error('native queue failed'); };
  await assert.rejects(f.port.queue([episode], new AbortController().signal), /native queue failed/);
});
test('late episode lookup after abort cannot populate detail catalog', async () => {
  const f = setup(), controller = new AbortController();
  const original = f.dependencies.episode;
  f.dependencies.episode = async id => { const value = await original(id); controller.abort(); return value; };
  await assert.rejects(f.port.read(controller.signal), { name: 'AbortError' });
  assert.equal(f.catalog.size, 0);
});
