import test from 'node:test';
import assert from 'node:assert/strict';
import { createLoopbackYouTube } from '../src/player/youtube-embed-shim.ts';

const WRAPPER = 'http://127.0.0.1:52100/youtube-player.html';

function harness(url: Promise<string> = Promise.resolve(WRAPPER)) {
  let listener: ((event: MessageEvent) => void) | null = null;
  const posted: Array<{ message: unknown; origin: string }> = [];
  const contentWindow = { postMessage: (message: unknown, origin: string) => posted.push({ message, origin }) };
  const iframe = { src: '', attributes: {} as Record<string, string>, removed: false, contentWindow,
    setAttribute(name: string, value: string) { this.attributes[name] = value; }, remove() { this.removed = true; } };
  const host = {
    document: { createElement: () => iframe } as unknown as Document,
    addEventListener: (_: string, value: (event: MessageEvent) => void) => { listener = value; },
    removeEventListener: () => { listener = null; },
  } as unknown as Parameters<typeof createLoopbackYouTube>[1];
  let replacedWith: unknown = null;
  const target = { replaceWith: (node: unknown) => { replacedWith = node; } } as unknown as HTMLElement;
  const calls: string[] = [];
  const YT = createLoopbackYouTube(() => url, host);
  const player = new YT.Player(target, {
    videoId: 'ohqxP8EEumo', host: 'https://www.youtube-nocookie.com',
    playerVars: { autoplay: 0, playsinline: 1, origin: 'capacitor://localhost' },
    events: {
      onReady: ({ target: ready }) => calls.push(`ready ${ready.getDuration()} ${ready.getCurrentTime()}`),
      onStateChange: ({ target: changed, data }) => calls.push(`state ${data} ${changed.getCurrentTime()}`),
      onError: () => calls.push('error'),
      onAutoplayBlocked: () => calls.push('blocked'),
    },
  });
  const send = (data: unknown, source: unknown = contentWindow, origin = 'http://127.0.0.1:52100') =>
    listener?.({ data, source, origin } as unknown as MessageEvent);
  return { YT, player, iframe, posted, calls, send, replacedWith: () => replacedWith, listening: () => listener !== null };
}

test('the player iframe replaces the target and loads the loopback wrapper with the video and player vars', async () => {
  const h = harness();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.replacedWith(), h.iframe);
  assert.equal(h.iframe.attributes.allow, 'autoplay; encrypted-media; picture-in-picture');
  const url = new URL(h.iframe.src);
  assert.equal(url.origin + url.pathname, WRAPPER);
  assert.equal(url.searchParams.get('v'), 'ohqxP8EEumo');
  assert.equal(url.searchParams.get('host'), 'https://www.youtube-nocookie.com');
  // The app page's `capacitor://` origin is dropped; the wrapper sets its own http origin.
  assert.deepEqual(JSON.parse(url.searchParams.get('vars')!), { autoplay: 0, playsinline: 1 });
  assert.deepEqual(h.YT.PlayerState, { ENDED: 0, PLAYING: 1, PAUSED: 2 });
});

test('wrapper events drive the shared frame; foreign messages are ignored; commands go only to the wrapper', async () => {
  const h = harness();
  await new Promise(resolve => setImmediate(resolve));
  h.send({ type: 'ready', time: 0, duration: 995 }, {});                              // another window
  h.send({ type: 'ready', time: 0, duration: 995 }, undefined, 'capacitor://localhost'); // wrong origin
  assert.deepEqual(h.calls, []);
  h.send({ type: 'ready', time: 0, duration: 995 });
  h.send({ type: 'state', data: 1, time: 12.5, duration: 995 });
  h.send({ type: 'time', time: 13.25 });
  assert.equal(h.player.getCurrentTime(), 13.25);
  h.send({ type: 'autoplayBlocked' });
  h.send({ type: 'error', code: 153 });
  assert.deepEqual(h.calls, ['ready 995 0', 'state 1 12.5', 'blocked', 'error']);

  h.player.seekTo(42, true); h.player.playVideo(); h.player.pauseVideo(); h.player.seekTo(Number.NaN, true);
  assert.equal(h.player.getCurrentTime(), 42);
  assert.deepEqual(h.posted, [
    { message: { cmd: 'seek', seconds: 42 }, origin: 'http://127.0.0.1:52100' },
    { message: { cmd: 'play' }, origin: 'http://127.0.0.1:52100' },
    { message: { cmd: 'pause' }, origin: 'http://127.0.0.1:52100' }]);

  h.player.destroy();
  assert.equal(h.iframe.removed, true);
  assert.equal(h.listening(), false);
  h.player.playVideo();
  assert.equal(h.posted.length, 3);
});

test('an unavailable or unexpected wrapper address fails the frame instead of loading anything', async () => {
  for (const url of [Promise.reject(new Error('down')), Promise.resolve('https://example.com/youtube-player.html')]) {
    const h = harness(url);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(h.iframe.src, '');
    assert.deepEqual(h.calls, ['error']);
  }
});
