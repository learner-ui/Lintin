import assert from 'node:assert/strict';
import test from 'node:test';
import { episodePresentation, type CatalogEpisode } from '../src/library/catalog.ts';

const episode: CatalogEpisode = {
  id: 1, title: 'Episode', podcastTitle: 'Podcast', durationSeconds: 3600,
  positionSeconds: 24, remoteAudioUrl: 'https://example.com/audio.mp3', hasLocalAudio: false,
  artworkUrl: 'item.jpg', podcastArtworkUrl: 'feed.jpg',
};

test('streaming does not require a download and retains shared player semantics', () => {
  const view = episodePresentation(episode);
  assert.equal(view.canPlay, true);
  assert.equal(view.durationLabel, '1h0m');
  assert.equal(view.player.imageUrl, 'item.jpg');
  assert.equal(view.player.playPositionSeconds, 24);
  assert.equal(view.player.media?.sourceUrl, episode.remoteAudioUrl);
  assert.equal(episode.hasLocalAudio, false);
});

test('unavailable/unsafe enclosure is not advertised as playable without a local file', () => {
  for (const remoteAudioUrl of [null, '', '/api/episodes/1/audio', 'file:///tmp/a', 'javascript:alert(1)', 'https://key:secret@example.com/a']) {
    assert.equal(episodePresentation({ ...episode, remoteAudioUrl }).canPlay, false);
    assert.equal(episodePresentation({ ...episode, remoteAudioUrl, hasLocalAudio: true }).canPlay, true);
  }
});

test('resume and artwork use the same boundary behavior as Web', () => {
  const view = episodePresentation({ ...episode, positionSeconds: 3601, artworkUrl: null });
  assert.equal(view.player.playPositionSeconds, 0);
  assert.equal(view.player.imageUrl, 'feed.jpg');
  assert.equal(episodePresentation({ ...episode, durationSeconds: NaN }).durationLabel, '--');
  for (const id of [0, -1, NaN, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(() => episodePresentation({ ...episode, id }), /identity/);
  }
});
