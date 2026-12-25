import assert from 'node:assert/strict';
import test from 'node:test';
import { emptyQueue, latestQueue, queueOrderRequest, queueResponse, readQueue } from '../src/player/queue-contract.ts';

test('queue validates identities, bounds and selected membership at the native boundary', () => {
  assert.deepEqual(readQueue({ revision: 0, episodeIDs: [] }), emptyQueue);
  const state = { revision: 3, episodeIDs: [4, 2], currentEpisodeID: 4 };
  assert.deepEqual(queueResponse({ queue: state }), state);
  for (const change of [{ revision: -1 }, { revision: 1.1 }, { episodeIDs: [4, 4] },
    { episodeIDs: [0] }, { episodeIDs: ['4'] }, { currentEpisodeID: 5 }, { episodeIDs: null }]) {
    assert.throws(() => readQueue({ ...state, ...change }));
  }
  assert.throws(() => queueResponse({}));
});

test('a late queue reply cannot restore a removed entry or old selection', () => {
  const current = { revision: 7, episodeIDs: [2], currentEpisodeID: 2 };
  assert.equal(latestQueue(current, { revision: 6, episodeIDs: [1, 2], currentEpisodeID: 1 }), current);
  const newer = { revision: 8, episodeIDs: [2, 3], currentEpisodeID: 2 };
  assert.equal(latestQueue(current, newer), newer);
});

test('drawer reorder submits exact membership and its observed revision without mutating input', () => {
  const state = { revision: 12, episodeIDs: [1, 2, 3], currentEpisodeID: 2 };
  const order = [3, 1];
  const request = queueOrderRequest(state, order);
  assert.deepEqual(request, { episodeIDs: [3, 1], expectedRevision: 12 });
  order.reverse();
  assert.deepEqual(request.episodeIDs, [3, 1]);
  assert.deepEqual(state.episodeIDs, [1, 2, 3]);
  for (const invalid of [[1], [1, 1], [1, 2, 3], [1, 999], [1, NaN]]) {
    assert.throws(() => queueOrderRequest(state, invalid));
  }
  assert.deepEqual(queueOrderRequest(emptyQueue, []), { episodeIDs: [], expectedRevision: 0 });
  assert.deepEqual(queueOrderRequest({ ...state, currentEpisodeID: null }, [3, 2, 1]).episodeIDs, [3, 2, 1]);
});
