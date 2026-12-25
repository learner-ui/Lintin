import assert from 'node:assert/strict';
import test from 'node:test';
import { createEpisodeReader } from '../src/library/episode-reader.ts';

const episode = { id: 8, title: '保留的节目', podcastTitle: '播客', podcastID: 1, positionSeconds: 42, hasLocalAudio: false,
  userState: { episodeID: 8, starred: true, completed: false, isRead: false, inLibrary: false, inInbox: false, revision: 2 } };
const payload = { schemaVersion: 1, episode, navigation: {} };
const signal = () => new AbortController().signal;

test('related catalog entries are projected without returning the current episode', async () => {
  const read = createEpisodeReader({ getEpisode: async () => ({ ...payload,
    related: [episode, { ...episode, id: 9, title: '相关节目', userState: { ...episode.userState, episodeID: 9 } }] }) }, () => {});
  const result = await read(8, signal());
  assert.deepEqual(result.related?.map(item => [item.id, item.title]), [[9, '相关节目']]);
});

test('detail reads one identity outside Library without inventing readiness or exposing paths', async () => {
  const calls: number[] = [];
  const read = createEpisodeReader({ getEpisode: async ({ episodeID }) => {
    calls.push(episodeID); return { ...payload, episode: { ...episode, internalPath: '/private/fixture' } };
  } }, () => {});
  const result = await read(8, signal());
  assert.deepEqual(calls, [8]);
  assert.equal(result.userState?.inLibrary, false);
  assert.equal(result.positionSeconds, 42);
  assert.equal('internalPath' in result, false);
  assert.equal('workspaceReady' in result, false);
});

test('invalid identities and already aborted reads do not dispatch to Native', async () => {
  let calls = 0;
  const read = createEpisodeReader({ getEpisode: async () => { calls++; return payload; } }, () => {});
  for (const id of [0, -1, 1.5, Infinity, NaN, Number.MAX_SAFE_INTEGER + 1]) await assert.rejects(read(id, signal()));
  const controller = new AbortController(); controller.abort();
  await assert.rejects(read(8, controller.signal), { name: 'AbortError' });
  assert.equal(calls, 0);
});

test('missing, wrong-version, corrupt or cross-episode payloads fail explicitly', async () => {
  for (const response of [null, {}, { episode }, { ...payload, schemaVersion: 2 },
    { ...payload, episode: null }, { ...payload, episode: { ...episode, id: 9 } },
    { ...payload, navigation: null }, { ...payload, navigation: { previous: { id: 8, title: 'self' } } },
    { ...payload, navigation: { previous: { id: 7, title: 'a' }, next: { id: 7, title: 'a' } } },
    { ...payload, episode: { ...episode, positionSeconds: -1 } }]) {
    const read = createEpisodeReader({ getEpisode: async () => response }, () => {});
    await assert.rejects(read(8, signal()));
  }
});

test('unmounted or replaced route rejects a late Native read; failures remain retryable', async () => {
  let finish!: (value: unknown) => void;
  const controller = new AbortController();
  const read = createEpisodeReader({ getEpisode: () => new Promise(resolve => { finish = resolve; }) }, () => {});
  const pending = read(8, controller.signal);
  controller.abort(); finish(payload);
  await assert.rejects(pending, { name: 'AbortError' });
  let calls = 0;
  const retry = createEpisodeReader({ getEpisode: async () => {
    if (++calls === 1) throw Error('storage unavailable'); return payload;
  } }, () => {});
  await assert.rejects(retry(8, signal()), /storage unavailable/);
  assert.equal((await retry(8, signal())).id, 8);
  assert.equal(calls, 2);
});
