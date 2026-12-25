import assert from 'node:assert/strict';
import test from 'node:test';
import { parseQueueFromMetadataKey, queueMetadataKey, readQueueMetadata } from '../src/player/queue-metadata.ts';

test('queueMetadataKey round-trips queue identity without JSON serialization overhead', () => {
  const empty = { revision: 0, episodeIDs: [], currentEpisodeID: null };
  assert.deepEqual(parseQueueFromMetadataKey(queueMetadataKey(empty, 'cloud-1')), empty);

  const populated = { revision: 17, episodeIDs: [101, 205, 9], currentEpisodeID: 205 };
  const keyA = queueMetadataKey(populated, 'scope-a');
  const keyB = queueMetadataKey(populated, 'scope-b');
  assert.notEqual(keyA, keyB);
  assert.deepEqual(parseQueueFromMetadataKey(keyA), populated);
});

test('queue metadata rejects stale, missing, duplicated and reordered identity without accepting partial UI', () => {
  const queue = { revision: 4, episodeIDs: [2,1], currentEpisodeID: 2 };
  const episodes = [2,1].map(id => ({ id, title: String(id), podcastTitle: 'Podcast', positionSeconds: 12, hasLocalAudio: false, remoteAudioUrl: 'https://example.com/audio' }));
  const snapshot = { schemaVersion: 1, queue, episodes };
  assert.deepEqual(readQueueMetadata(snapshot, queue).map(e => e.id), [2,1]);
  for (const invalid of [
    { ...snapshot, schemaVersion: 2 }, { ...snapshot, queue: { ...queue, revision: 3 } },
    { ...snapshot, queue: { ...queue, revision: 5 } }, { ...snapshot, episodes: episodes.slice(1) },
    { ...snapshot, episodes: [...episodes].reverse() }, { ...snapshot, episodes: [episodes[0],episodes[0]] },
    { ...snapshot, queue: { ...queue, currentEpisodeID: 1 } },
  ]) assert.throws(() => readQueueMetadata(invalid, queue));
});
