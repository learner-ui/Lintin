import assert from 'node:assert/strict';
import test from 'node:test';
import { createPodcastDetailPort } from '../src/podcasts/podcast-detail-port.ts';
import { createSavedListsClient, type SavedListsBridge } from '../src/lists/saved-lists-client.ts';

const reply = (value: unknown) => ({ valueJSON: JSON.stringify(value) });
const list = { id: 2, name: '收听', icon: 'book', kind: 'podcasts', description: null, episodeIDs: [], podcastIDs: [5] };
const detail = { id: 5, title: '播客', feed_url: 'https://example.test/feed.xml', in_library: true, episodes: 3,
  starred: true, following: true, notifications_enabled: false, list_id: 2, list_name: '收听' };

function fixture() {
  const calls: unknown[] = [];
  const bridge = {
    async all() { return reply([list]); },
    async podcastState(input: { id: number }) { calls.push(input); return reply(input.id); },
    async movePodcast(input: unknown) { calls.push(input); return reply(list); },
    async removePodcast(input: unknown) { calls.push(input); return reply({ ...list, podcastIDs: [] }); },
    async create(input: unknown) { calls.push(input); return reply({ ...list, id: 9, episodeIDs: [1, 2] }); },
  } as unknown as SavedListsBridge;
  let reads = 0;
  const port = createPodcastDetailPort({
    lists: createSavedListsClient(bridge, () => {}),
    podcast: async id => { reads++; return { ...detail, id }; },
    copy: async id => { calls.push(['copy', id]); },
    share: async id => { calls.push(['share', id]); },
  });
  return { port, calls, reads: () => reads };
}
const signal = () => new AbortController().signal;

test('state writes send explicit native commands and return the re-read committed podcast', async () => {
  const { port, calls, reads } = fixture();
  const result = await port.update(detail, { notifications_enabled: true }, signal());
  assert.deepEqual(calls, [{ id: 5, notifications_enabled: true, confirmed: true }]);
  assert.equal(reads(), 1); assert.equal(result.id, 5);
  await port.update(detail, { following: false }, signal());
  assert.deepEqual(calls[1], { id: 5, following: false, confirmed: true });
});

test('list assignment moves, removes the current membership, or does nothing without one', async () => {
  const { port, calls } = fixture();
  const [target] = await port.lists(signal());
  assert.equal(target.episode_count, 0);
  await port.assign(detail, target, signal());
  await port.assign(detail, null, signal());
  await port.assign({ ...detail, list_id: null }, null, signal());
  assert.deepEqual(calls, [{ podcastID: 5, listID: 2, confirmed: true }, { podcastID: 5, listID: 2, confirmed: true }]);
  const created = await port.create({ name: '新', description: null, icon: 'book', kind: 'podcasts' }, signal());
  assert.equal(created.episode_count, 2);
});

test('copy and share address the native podcast identity, never a JS-supplied URL', async () => {
  const { port, calls } = fixture();
  await port.copy({ ...detail, feed_url: 'https://attacker.test/other' });
  await port.share(detail);
  assert.deepEqual(calls, [['copy', 5], ['share', 5]]);
});
