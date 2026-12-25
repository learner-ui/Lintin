import assert from 'node:assert/strict';
import test from 'node:test';
import { createLibraryStateClient, readLibraryUserState, type LibraryUserState } from '../src/library/library-user-state.ts';
import { readLibrarySnapshot } from '../src/library/library-contract.ts';
import { sharedLibraryEpisode } from '../src/library/shared-library-episode.ts';

const initial: LibraryUserState = { episodeID: 1, starred: false, completed: false, isRead: false, inLibrary: true, inInbox: true, revision: 0 };
test('state decoder rejects cross-episode, corrupt revision and impossible membership', () => {
  assert.deepEqual(readLibraryUserState({ ...initial, secret: 'not projected' }, 1), initial);
  for (const state of [null, {}, { ...initial, episodeID: 2 }, { ...initial, starred: 1 }, { ...initial, revision: -1 },
    { ...initial, inLibrary: false }, { ...initial, completed: true }]) {
    assert.throws(() => readLibraryUserState(state, 1));
  }
  const [row] = readLibrarySnapshot({ episodes: [{ id: 1, podcastID: 2, title: 'One', podcastTitle: 'Podcast',
    positionSeconds: 0, hasLocalAudio: false, userState: { ...initial, starred: true } }] });
  assert.equal(sharedLibraryEpisode(row).starred, 1);
  assert.equal(sharedLibraryEpisode(row).is_read, 0);
  assert.equal(sharedLibraryEpisode(row).workspace_ready, undefined);
});

test('explicit state requests serialize duplicate clicks and never retry an uncertain write', async () => {
  let release!: (value: unknown) => void;
  const calls: unknown[] = [];
  const client = createLibraryStateClient({
    setEpisodeState: options => { calls.push(options); return new Promise(resolve => { release = resolve; }); },
    dismissInbox: async () => ({ dismissed: 0 }),
  }, () => {});
  const first = client.set(initial, 'starred', true);
  await assert.rejects(client.set(initial, 'completed', true), /进行中/);
  assert.deepEqual(calls, [{ episodeID: 1, field: 'starred', value: true, expectedRevision: 0, confirmed: true }]);
  release({ state: { ...initial, starred: true, revision: 1 } });
  assert.equal((await first).starred, true);
  const second = client.set(initial, 'starred', true);
  release({ state: { ...initial, revision: 0 } });
  await assert.rejects(second, /未确认/);
  assert.equal(calls.length, 2, 'no automatic retry');
  const third = client.set(initial, 'starred', true);
  release({ state: { ...initial, starred: true, revision: 0 } });
  await assert.rejects(third, /未确认/);
  const fourth = client.set(initial, 'starred', true);
  release({ state: { ...initial, starred: true, revision: 1 } });
  await fourth;
});

test('inbox clear is explicit, deduplicated, validated and blocked outside iOS', async () => {
  let release!: (value: unknown) => void;
  let requests = 0;
  const port = {
    setEpisodeState: async () => { requests++; return {}; },
    dismissInbox: async (options: { confirmed: true }) => { assert.equal(options.confirmed, true); requests++; return new Promise(resolve => { release = resolve; }); },
  };
  const client = createLibraryStateClient(port, () => {});
  assert.equal(requests, 0);
  const pending = client.dismiss();
  await assert.rejects(client.dismiss(), /进行中/);
  release({ dismissed: 3 }); assert.equal(await pending, 3);
  const invalid = client.dismiss(); release({ dismissed: -1 });
  await assert.rejects(invalid, /无效/);
  const blocked = createLibraryStateClient(port, () => { throw new Error('iOS only'); });
  await assert.rejects(blocked.set(initial, 'starred', true), /iOS only/);
  await assert.rejects(blocked.dismiss(), /iOS only/);
  assert.equal(requests, 2);
});
