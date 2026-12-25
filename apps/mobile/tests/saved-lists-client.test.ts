import assert from 'node:assert/strict';
import test from 'node:test';
import { createSavedListsClient, type SavedListsBridge } from '../src/lists/saved-lists-client.ts';

const draft = { name: '阅读', description: null, icon: 'book', kind: 'episodes' as const };
const list = { ...draft, id: 3, episodeIDs: [7], podcastIDs: [], clipIDs: [] };
const reply = (value: unknown) => ({ valueJSON: JSON.stringify(value) });
function fixture() {
  const calls: unknown[] = [];
  const bridge: SavedListsBridge = {
    async podcastState({ id }) { return { valueJSON: JSON.stringify(id) }; },
    async podcasts() { return reply([]); },
    async all() { calls.push('all'); return reply([list]); },
    async read(input) { calls.push(input); return reply(list); },
    async create(input) { calls.push(input); return reply(list); },
    async update(input) { calls.push(input); return reply(list); },
    async delete(input) { calls.push(input); return reply(3); },
    async moveEpisode(input) { calls.push(input); return reply(list); },
    async removeEpisode(input) { calls.push(input); return reply({ ...list, episodeIDs: [] }); },
    async movePodcast() { throw new Error('not used'); },
    async removePodcast() { throw new Error('not used'); },
    async reorder(input) { calls.push(input); return reply(list); },
  };
  return { bridge, calls, client: createSavedListsClient(bridge, () => {}) };
}
const signal = () => new AbortController().signal;
test('podcast metadata reads real values, rejects malformed members and suppresses cancelled replies', async () => {
  const { bridge, client } = fixture();
  const podcast = { id: 5, title: '真实播客', image_url: null, feed_url: 'https://example.test/feed', following: false, starred: false, episode_count: 3, latest_published_at: null };
  bridge.podcasts = async ({ id }) => { assert.equal(id, 3); return reply([podcast]); };
  assert.deepEqual(await client.podcasts(3, signal()), [podcast]);
  bridge.podcasts = async () => reply([podcast, podcast]);
  await assert.rejects(client.podcasts(3, signal()), /重复/);
  bridge.podcasts = async () => reply([{ ...podcast, episode_count: -1 }]);
  await assert.rejects(client.podcasts(3, signal()), /格式/);
  const controller = new AbortController();
  bridge.podcasts = async () => { controller.abort(); return reply([podcast]); };
  await assert.rejects(client.podcasts(3, controller.signal), { name: 'AbortError' });
});
test('podcast commands retain real members and reject duplicate podcast identities', async () => {
  const { bridge, client } = fixture();
  const calls: unknown[] = [];
  bridge.movePodcast = async input => { calls.push(input); return reply({ ...list, kind: 'podcasts', episodeIDs: [], podcastIDs: [5] }); };
  bridge.removePodcast = async input => { calls.push(input); return reply({ ...list, kind: 'podcasts', episodeIDs: [], podcastIDs: [] }); };
  assert.deepEqual((await client.movePodcast(5, 3, signal())).podcastIDs, [5]);
  assert.deepEqual((await client.removePodcast(5, 3, signal())).podcastIDs, []);
  assert.deepEqual(calls, [{ podcastID: 5, listID: 3, confirmed: true }, { podcastID: 5, listID: 3, confirmed: true }]);
  bridge.read = async () => reply({ ...list, podcastIDs: [5, 5] });
  await assert.rejects(client.read(3, signal()), /成员格式/);
});
test('list reads are independent; mutations use explicit commands and preserve immutable kind', async () => {
  const { client, calls } = fixture();
  assert.deepEqual(await client.all(signal()), [list]);
  assert.deepEqual(calls, ['all']);
  await client.create(draft, signal());
  assert.deepEqual(calls[1], { ...draft, confirmed: true });
  await client.update(3, draft, signal());
  assert.deepEqual(calls[2], { id: 3, name: draft.name, description: null, icon: 'book', confirmed: true });
  await client.moveEpisode(7, 3, signal()); await client.removeEpisode(7, 3, signal());
  await client.reorder(3, [7], [7], signal()); await client.delete(3, signal());
  assert.equal(calls.length, 7);
});
test('list client rejects wrong identity, malformed metadata and duplicate lists', async () => {
  const { bridge, client } = fixture();
  await assert.rejects(client.read(4, signal()), /身份/);
  bridge.all = async () => reply([list, list]);
  await assert.rejects(client.all(signal()), /重复/);
  bridge.read = async () => reply({ ...list, kind: 'invented' });
  await assert.rejects(client.read(3, signal()), /格式/);
  bridge.read = async () => reply({ ...list, kind: null });
  assert.equal((await client.read(3, signal())).kind, null);
});
test('aborted list views do not submit or publish a late native result; failures never retry', async () => {
  const { bridge, client, calls } = fixture();
  const controller = new AbortController(); controller.abort();
  await assert.rejects(client.create(draft, controller.signal), { name: 'AbortError' });
  assert.deepEqual(calls, []);
  let finish!: (value: { valueJSON: string }) => void;
  bridge.read = () => new Promise(resolve => { finish = resolve; });
  const active = new AbortController(), pending = client.read(3, active.signal);
  active.abort(); finish(reply(list));
  await assert.rejects(pending, { name: 'AbortError' });
  let requests = 0;
  bridge.create = async () => { requests++; throw new Error('name conflict'); };
  await assert.rejects(client.create(draft, signal()), /name conflict/);
  assert.equal(requests, 1);
});
test('list members accept the detail projection and notification preference is an explicit command', async () => {
  const { bridge, client } = fixture();
  const podcast = { id: 5, title: '播客', image_url: null, feed_url: 'https://example.test/feed', following: true, starred: false,
    episode_count: 3, latest_published_at: null, list_id: 3, list_name: '阅读', author: null, description: '简介',
    notifications_enabled: false, library_episode_count: 3 };
  bridge.podcasts = async () => reply([podcast]);
  assert.deepEqual(await client.podcasts(3, signal()), [podcast]);
  bridge.podcasts = async () => reply([{ ...podcast, library_episode_count: 9 }]);
  await assert.rejects(client.podcasts(3, signal()), /格式/);
  const calls: unknown[] = [];
  bridge.podcastState = async input => { calls.push(input); return reply(input.id); };
  await client.podcastState(5, { notifications_enabled: true }, signal());
  assert.deepEqual(calls, [{ id: 5, notifications_enabled: true, confirmed: true }]);
});
test('clip members are validated identities in list order', async () => {
  const { bridge, client } = fixture();
  const clip = 'a'.repeat(32);
  bridge.read = async () => reply({ ...list, kind: 'clips', clipIDs: [clip] });
  assert.deepEqual((await client.read(3, signal())).clipIDs, [clip]);
  for (const clipIDs of [['../x'], [clip, clip], [7]]) {
    bridge.read = async () => reply({ ...list, clipIDs });
    await assert.rejects(client.read(3, signal()), /片段列表成员格式/);
  }
});
