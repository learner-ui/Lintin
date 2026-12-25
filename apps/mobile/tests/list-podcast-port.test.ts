import assert from 'node:assert/strict';
import test from 'node:test';
import { createListPodcastPort } from '../src/lists/list-podcast-port.ts';
import { createSavedListsClient, type SavedListsBridge } from '../src/lists/saved-lists-client.ts';

test('podcast row port uses native state and scoped list commands without changing identity', async () => {
  const calls: unknown[] = [], signal = new AbortController().signal;
  const list = { id: 2, name: '目标', icon: 'book', kind: 'podcasts', description: null, episodeIDs: [], podcastIDs: [5] };
  const reply = (value: unknown) => ({ valueJSON: JSON.stringify(value) });
  const bridge = {
    async all() { return reply([list]); },
    async podcastState(input: unknown) { calls.push(input); return reply(5); },
    async movePodcast(input: unknown) { calls.push(input); return reply(list); },
    async removePodcast(input: unknown) { calls.push(input); return reply({ ...list, id: 1 }); },
    async create() { return reply(list); },
  } as SavedListsBridge;
  const port = createListPodcastPort(createSavedListsClient(bridge, () => {}), async (id, listID) => { calls.push(['share', id, listID]); });
  const podcast = { id: 5, title: '播客', list_id: 1, list_name: '原列表' };
  assert.deepEqual(await port.update(podcast, { starred: true }, signal), { ...podcast, starred: true });
  const lists = await port.lists(signal);
  assert.equal(lists[0].episode_count, 0);
  await port.assign(podcast, lists[0], signal); await port.assign(podcast, null, signal); await port.share(podcast);
  assert.deepEqual(calls, [{ id: 5, starred: true, confirmed: true }, { podcastID: 5, listID: 2, confirmed: true }, { podcastID: 5, listID: 1, confirmed: true }, ['share', 5, 1]]);
  bridge.podcastState = async () => reply(6);
  await assert.rejects(port.update(podcast, { following: false }, signal), /身份/);
});
