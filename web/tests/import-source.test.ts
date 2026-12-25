import assert from 'node:assert/strict';
import test from 'node:test';
// @ts-expect-error Node executes TypeScript test imports directly.
import { importSourceUrl } from '../lib/import-source.ts';

test('import URL accepts complete HTTP sources, trims and removes fragment', () => {
  assert.equal(importSourceUrl(' https://example.org/feed.xml#t '), 'https://example.org/feed.xml');
  assert.equal(importSourceUrl('http://example.org/feed'), 'http://example.org/feed');
});
test('partial input, executable schemes and credentials never open import flow', () => {
  for (const value of ['', 'https:', 'example.org', 'javascript:alert(1)', 'file:///tmp/feed', 'https://user:secret@example.org']) assert.equal(importSourceUrl(value), null);
});
// @ts-expect-error Node executes TypeScript test imports directly.
import { isYouTubeUrl, readYouTubeVideo, YouTubeBrowserReadError, youtubeVideoId } from '../lib/youtube-oembed.ts';

test('only single YouTube videos can be read by the browser, like the server accepts', () => {
  assert.equal(youtubeVideoId('https://youtu.be/2reQut8WNGc?si=share'), '2reQut8WNGc');
  assert.equal(youtubeVideoId('https://www.youtube.com/watch?v=2reQut8WNGc&t=30'), '2reQut8WNGc');
  for (const value of ['https://www.youtube.com/@channel', 'https://www.youtube.com/playlist?list=PL1', 'https://evil.example/watch?v=2reQut8WNGc', 'javascript:alert(1)']) {
    assert.equal(youtubeVideoId(value), null, value);
  }
  assert.equal(isYouTubeUrl('https://m.youtube.com/@channel'), true);
  assert.equal(isYouTubeUrl('https://example.org/feed.xml'), false);
});

test('the browser asks YouTube oEmbed for the video only, without cookies', async (t) => {
  const original = globalThis.fetch;
  t.after(() => { globalThis.fetch = original; });
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  globalThis.fetch = async (input: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(input), init });
    return new Response(JSON.stringify({ title: '一期节目', author_name: '频道', html: '<iframe>' }), { status: 200 });
  };
  const video = await readYouTubeVideo('2reQut8WNGc');
  assert.deepEqual(video, { title: '一期节目', author_name: '频道', author_url: undefined, thumbnail_url: undefined });
  assert.equal(calls[0].url, 'https://www.youtube.com/oembed?format=json&url=https%3A%2F%2Fwww.youtube.com%2Fwatch%3Fv%3D2reQut8WNGc');
  assert.equal(calls[0].init?.credentials, 'omit');

  globalThis.fetch = async () => new Response('Not Found', { status: 404 });
  await assert.rejects(readYouTubeVideo('2reQut8WNGc'), (error: Error) => error instanceof YouTubeBrowserReadError && error.message === 'unavailable');
  globalThis.fetch = async () => { throw new TypeError('network down'); };
  await assert.rejects(readYouTubeVideo('2reQut8WNGc'), (error: Error) => error instanceof YouTubeBrowserReadError && error.message === 'unreachable');
});
