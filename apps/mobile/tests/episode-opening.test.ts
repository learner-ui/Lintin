import assert from 'node:assert/strict';
import test from 'node:test';
import { episodeOpening } from '../src/episodes/episode-opening.ts';
import type { EpisodeMetadata } from '../src/library/episode-reader.ts';

const episode: EpisodeMetadata = { id: 1, title: 'Title', podcastTitle: 'Podcast', podcastID: 3,
  positionSeconds: 42, durationSeconds: 120, hasLocalAudio: false, remoteAudioUrl: 'https://example.com/audio.mp3',
  navigation: { previous: null, next: { id: 2, title: 'Next' } },
  userState: { episodeID: 1, starred: true, completed: false, isRead: false, inLibrary: false, inInbox: false, revision: 4 } };

test('shared opening projects actual Native metadata without full-detail or AI placeholders', () => {
  const result = episodeOpening(episode, true);
  assert.equal(result.episode.podcast_id, 3);
  assert.equal(result.state.starred, 1);
  assert.equal(result.state.in_library, 0);
  assert.equal(result.state.queued, 1);
  assert.equal(result.state.play_position_seconds, 42);
  assert.deepEqual(result.navigation, episode.navigation);
  assert.deepEqual(result.quality, { workspace_ready: false, can_stream: true, audio_source: 'remote' });
  for (const key of ['ai', 'insights', 'sentences', 'transcript_markdown']) assert.equal(key in result, false);
});

test('local and remote playback are independent from knowledge availability; missing identity fails', () => {
  assert.equal(episodeOpening({ ...episode, remoteAudioUrl: null, hasLocalAudio: true }, false).quality.audio_source, 'local');
  assert.equal(episodeOpening({ ...episode, remoteAudioUrl: null }, false).quality.can_stream, false);
  assert.equal(episodeOpening({ ...episode, remoteAudioUrl: 'https://key@host/audio' }, false).quality.can_stream, false);
  assert.throws(() => episodeOpening({ ...episode, userState: null }, false));
  assert.throws(() => episodeOpening({ ...episode, podcastID: null }, false));
});

test('original link uses the stored publisher page, never the audio enclosure', () => {
  const webpageURL = 'https://example.com/episode/1#notes';
  assert.equal(episodeOpening({ ...episode, webpageURL }, false).episode.episode_url, webpageURL);
  assert.equal(episodeOpening(episode, false).episode.episode_url, undefined);
});
