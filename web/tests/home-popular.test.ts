import assert from 'node:assert/strict';
import test from 'node:test';
// @ts-expect-error Node's type-stripping loader requires the explicit TypeScript extension.
import { homePopularEpisodes } from '../app/dashboard/home/home-popular.ts';

test('home separates eight audio episodes and four videos in source order, deduplicating identities', () => {
  const rows = Array.from({ length: 30 }, (_, id) => ({ id, source_provider: id % 3 === 2 ? 'youtube-yt-dlp-search' : 'apple-marketing-tools' }));
  const result = homePopularEpisodes([rows[0], ...rows]);
  assert.deepEqual(result.audio.map(x => x.id), [0, 1, 3, 4, 6, 7, 9, 10]);
  assert.deepEqual(result.video.map(x => x.id), [2, 5, 8, 11]);
  assert.equal(rows.length, 30);
});

test('missing source stays in audio and absent video sources do not fabricate a rail', () => {
  assert.deepEqual(homePopularEpisodes([{ id: 1 }]), { audio: [{ id: 1 }], video: [] });
  assert.deepEqual(homePopularEpisodes([]), { audio: [], video: [] });
});
