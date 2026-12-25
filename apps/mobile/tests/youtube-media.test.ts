import assert from 'node:assert/strict';
import test from 'node:test';
import { youtubeVideoID } from '../src/library/youtube-media.ts';

test('only the canonical watch URL of an 11-character id is a YouTube episode', () => {
  assert.equal(youtubeVideoID('https://www.youtube.com/watch?v=dQw4w9WgXcQ'), 'dQw4w9WgXcQ');
  for (const url of [null, undefined, '', 'https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=3', 'https://youtu.be/dQw4w9WgXcQ',
    'https://m.youtube.com/watch?v=dQw4w9WgXcQ', 'https://cdn.example.com/watch?v=dQw4w9WgXcQ', 'https://www.youtube.com/watch?v=short']) {
    assert.equal(youtubeVideoID(url), null, String(url));
  }
});
