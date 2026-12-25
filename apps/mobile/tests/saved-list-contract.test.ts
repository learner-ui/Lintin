import assert from 'node:assert/strict';
import test from 'node:test';
import { savedListResponse } from '../src/player/saved-list-contract.ts';

test('saved list requires a versioned identity and unique valid members', () => {
  const list = { id: 3, name: 'Queue', episodeIDs: [4, 1] };
  const result = savedListResponse({ schemaVersion: 1, list });
  assert.deepEqual(result, list);
  list.episodeIDs.pop();
  assert.deepEqual(result.episodeIDs, [4, 1]);
  for (const invalid of [{}, { id: 0 }, { name: ' ' }, { episodeIDs: [1,1] }, { episodeIDs: ['1'] }]) {
    assert.throws(() => savedListResponse({ schemaVersion: 1, list: invalid }));
  }
  assert.throws(() => savedListResponse({ schemaVersion: 2, list }));
  assert.throws(() => savedListResponse({ list }));
});
