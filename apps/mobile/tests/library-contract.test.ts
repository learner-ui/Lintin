import assert from 'node:assert/strict';
import test from 'node:test';
import { mapCloudEpisodeBridgeRow, mapCloudEpisodesSnapshot } from '../src/cloud/cloud-library-mappers.ts';
import { readLibrarySnapshot } from '../src/library/library-contract.ts';
import { readQueueMetadata } from '../src/player/queue-metadata.ts';

const episode = { id: 1, title: '一', podcastTitle: '播客', positionSeconds: 0, hasLocalAudio: false };
test('native empty response is distinct from missing or malformed data', () => {
  assert.deepEqual(readLibrarySnapshot({ episodes: [] }), []);
  for (const value of [null, {}, [], { episodes: null }, { episodes: [{}] }]) assert.throws(() => readLibrarySnapshot(value));
});
test('valid native optional fields normalize and unknown fields never reach UI', () => {
  const [item] = readLibrarySnapshot({ episodes: [{ ...episode, internalPath: '/private/a' }] });
  assert.equal(item.remoteAudioUrl, null);
  assert.equal(item.durationSeconds, null);
  assert.equal('internalPath' in item, false);
});
test('duplicate IDs and corrupt persisted clocks fail explicitly', () => {
  assert.throws(() => readLibrarySnapshot({ episodes: [episode, episode] }));
  for (const update of [{ id: 0 }, { positionSeconds: NaN }, { durationSeconds: -1 }, { hasLocalAudio: 'yes' }]) {
    assert.throws(() => readLibrarySnapshot({ episodes: [{ ...episode, ...update }] }));
  }
});

test('publisher webpage crosses the bridge independently of its audio and rejects unsafe schemes', () => {
  const webpageURL = 'https://example.com/episode/one#shownotes';
  assert.equal(readLibrarySnapshot({ episodes: [{ ...episode, webpageURL }] })[0].webpageURL, webpageURL);
  assert.equal(readLibrarySnapshot({ episodes: [episode] })[0].webpageURL, null);
  for (const webpageURL of ['javascript:alert(1)', 'file:///tmp/a', 'https://secret@example.com/a', '/relative', 42]) {
    assert.throws(() => readLibrarySnapshot({ episodes: [{ ...episode, webpageURL }] }));
  }
});

test('publication, description, identity and playback time cross the bridge without invented defaults', () => {
  const source = { ...episode, podcastID: 3, publishedAt: '2026-09-26T00:00:00.000Z',
    description: '<b>原始简介</b>', lastPlayedAt: 1780000000 };
  const [item] = readLibrarySnapshot({ episodes: [source] });
  for (const key of ['podcastID', 'publishedAt', 'description', 'lastPlayedAt'] as const) assert.equal(item[key], source[key]);
  const [legacy] = readLibrarySnapshot({ episodes: [episode] });
  assert.equal(legacy.publishedAt, null); assert.equal(legacy.lastPlayedAt, null);
  for (const update of [{ podcastID: 0 }, { publishedAt: 'tomorrow' }, { publishedAt: '2026-02-31T00:00:00.000Z' },
    { description: {} }, { lastPlayedAt: -1 }, { lastPlayedAt: Infinity }, { lastPlayedAt: 8.64e12 + 1 }]) {
    assert.throws(() => readLibrarySnapshot({ episodes: [{ ...source, ...update }] }));
  }
});

test('cloud episode mapper normalizes zero duration, missing podcast_id and sqlite timestamps for playback bar and library snapshot', () => {
  const mapped = mapCloudEpisodeBridgeRow({
    id: 11768,
    podcast_id: 0,
    title: 'Admin Unlocked Episode',
    podcast_title: 'Admin Podcast',
    published_at: '2026-11-11 10:06:00',
    duration_seconds: 0,
    play_position_seconds: 42,
    workspace_ready: true,
    has_corrected: true,
    in_library: true,
  });
  assert.equal(mapped.durationSeconds, null);
  assert.equal(mapped.podcastID, 1);
  assert.equal(mapped.publishedAt, '2026-11-11T10:06:00.000Z');
  assert.equal(mapped.workspaceReady, true);

  const snapshot = mapCloudEpisodesSnapshot([
    {
      id: 11768,
      podcast_id: 0,
      title: 'Admin Unlocked Episode',
      podcast_title: 'Admin Podcast',
      published_at: '2026-11-11 10:06:00',
      duration_seconds: 0,
      enclosure_url: 'https://lintin.top/api/episodes/11768/audio',
      workspace_ready: true,
      has_corrected: true,
      in_library: true,
    },
  ]);
  assert.equal(snapshot.length, 1);
  assert.equal(snapshot[0].id, 11768);
  assert.equal(snapshot[0].durationSeconds, null);

  const queue = { revision: 1, episodeIDs: [11768], currentEpisodeID: 11768 };
  const queueItems = readQueueMetadata({ schemaVersion: 1, queue, episodes: [mapped] }, queue);
  assert.equal(queueItems.length, 1);
  assert.equal(queueItems[0].id, 11768);
});
