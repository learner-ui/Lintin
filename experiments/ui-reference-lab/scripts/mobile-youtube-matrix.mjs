import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { chromium } from 'playwright';
import { nativeFixture } from './mobile-episode-fixture.mjs';
import { createEpisodeRouteCssAudit, createEpisodeRouteCssFixture, installEpisodeRouteCssFixtureRoutes } from './episode-route-css-fixture.mjs';
import { compare, contextOptions, MOBILE, settle, snapshot, startIsolatedWeb, WEB, widths } from './mobile-parity-helpers.mjs';

// YouTube on iOS: (1) the episode page (header mark, play icon, actions) equals Web for the same YouTube episode;
// (2) an iOS journey through the shared player with a fake YouTube IFrame API (tests have no network): the native
// snapshot's `youtubeVideoID` mounts the shared YouTubePlayerFrame; native play/pause/seek become frame commands; the
// frame's clock, own pause and end go back to native as `externalMedia` reports.
const folder = new URL('../artifacts/' + new Date().toISOString().replaceAll(':', '-') + '-mobile-youtube/', import.meta.url);
mkdirSync(folder, { recursive: true });
const server = startIsolatedWeb();
const VIDEO = 'dQw4w9WgXcQ', WATCH = `https://www.youtube.com/watch?v=${VIDEO}`;
const fixture = createEpisodeRouteCssFixture();
const id = fixture.ids.unprocessed;
const detail = fixture.unprocessed;
detail.title = 'YouTube 视频单集的移动端对照';
Object.assign(detail.episode, { title: detail.title, podcast_id: 3, podcast_title: '测试播客', episode_image_url: null,
  podcast_image_url: null, published_at: '2026-09-27T00:00:00.000Z', duration_seconds: 600, episode_url: WATCH });
detail.state = { starred: 0, completed: 0, is_read: 0, in_library: 1, queued: 0, play_position_seconds: 42 };
detail.navigation = { previous: { id: id - 1, title: '上一集' }, next: { id: id + 1, title: '下一集' } };
detail.media = { kind: 'youtube', youtube_video_id: VIDEO };
Object.assign(detail.quality, { can_stream: true, has_audio: false, audio_source: 'remote' });
detail.related = [];

/** A deterministic stand-in for the YouTube IFrame API (loaded instead of youtube.com on both sides). */
function fakeYouTubeApi() {
  const fake = window.fakeYT = { players: [], log: [] };
  class Player {
    constructor(element, options) {
      this.options = options; this.time = 0; this.duration = 600;
      const iframe = document.createElement('iframe');
      iframe.setAttribute('data-fake-youtube', options.videoId);
      element.replaceWith(iframe);
      fake.players.push(this);
      setTimeout(() => options.events.onReady({ target: this, data: -1 }), 20);
    }
    getCurrentTime() { return this.time; }
    getDuration() { return this.duration; }
    playVideo() { fake.log.push('play'); this.options.events.onStateChange({ target: this, data: 1 }); }
    pauseVideo() { fake.log.push('pause'); this.options.events.onStateChange({ target: this, data: 2 }); }
    seekTo(seconds) { fake.log.push(`seek:${Math.round(seconds)}`); this.time = seconds; }
    destroy() {}
  }
  window.YT = { Player, PlayerState: { ENDED: 0, PLAYING: 1, PAUSED: 2 } };
  fake.current = () => fake.players.at(-1);
  fake.end = () => { const player = fake.current(); player.time = player.duration; player.options.events.onStateChange({ target: player, data: 0 }); };
}

/** Native external-media behaviour of NativeAudioPlayer (tested in YouTubeSourceTests) behind the episode fixture. */
async function installNativeYouTube(page) {
  await nativeFixture(page, { id, title: detail.title, description: '视频说明第一行\n第二行' });
  await page.addInitScript(({ id, watch, video }) => {
    const base = window.Capacitor, original = base.nativePromise, originalCallback = base.nativeCallback;
    const test = window.youtubeTest = { calls: [], listeners: new Map() };
    let count = 0;
    const player = { schemaVersion: 1, sessionId: '33333333-3333-4333-8333-333333333333', sequence: 1, episodeID: null, title: null,
      status: 'idle', position: 0, duration: null, rate: 1, volume: 1, error: null, hasPrevious: false, hasNext: false };
    const emit = () => { player.sequence++; for (const listener of test.listeners.values()) if (listener.event === 'playerStateChanged') listener.callback(structuredClone(player)); };
    window.nativeYouTube = { player, emit };
    base.PluginHeaders = base.PluginHeaders.map(header => header.name === 'LintinLibrary'
      ? { ...header, methods: [...header.methods, { name: 'externalMedia', rtype: 'promise' }] } : header);
    base.nativeCallback = (plugin, method, options, callback) => {
      if (options?.eventName === 'playerStateChanged') { const key = `yt-${++count}`; test.listeners.set(key, { event: options.eventName, callback }); return key; }
      return originalCallback(plugin, method, options, callback);
    };
    const withVideo = value => JSON.parse(JSON.stringify(value).replaceAll('https://example.com/audio.mp3', watch));
    base.nativePromise = async (plugin, method, options = {}) => {
      if (plugin !== 'LintinLibrary') return original(plugin, method, options);
      if (method === 'removeListener' && test.listeners.delete(options.callbackId)) return {};
      if (method === 'playerState') return { state: structuredClone(player) };
      if (['playEpisode', 'playerCommand', 'externalMedia'].includes(method)) {
        test.calls.push({ method, options: structuredClone(options) });
        // The base fixture owns the queue (and its queueChanged event); this layer owns the player snapshot.
        if (method === 'playEpisode') await original(plugin, method, options);
        if (method === 'playEpisode') Object.assign(player, { episodeID: options.episodeID, title: 'YouTube 视频单集的移动端对照', status: 'playing',
          position: options.startAt ?? 42, duration: null, youtubeVideoID: video });
        if (method === 'playerCommand') {
          if (options.action === 'pause') player.status = 'paused';
          if (options.action === 'resume') player.status = 'playing';
          if (options.action === 'seek') player.position = Math.min(options.value, player.duration ?? options.value);
        }
        if (method === 'externalMedia' && options.episodeID === player.episodeID) {
          if (options.action === 'progress') { player.position = options.position; if (options.duration) player.duration = options.duration; }
          if (options.action === 'playing') player.status = options.playing ? 'playing' : 'paused';
          if (options.action === 'ended') player.status = 'paused';
        }
        emit(); return { state: structuredClone(player) };
      }
      return withVideo(await original(plugin, method, options));
    };
  }, { id, watch: WATCH, video: VIDEO });
}

async function pageStates(page) {
  const hero = page.locator('.episode-hero');
  await hero.waitFor();
  await page.evaluate(() => document.fonts.ready);
  await settle(page);
  return { hero: await snapshot(page, '.episode-hero'), actions: await snapshot(page, '.episode-primary-actions') };
}

async function iosJourney(page) {
  const calls = method => page.evaluate(name => window.youtubeTest.calls.filter(call => call.method === name), method);
  const log = () => page.evaluate(() => window.fakeYT.log.slice());
  const external = () => calls('externalMedia');
  await page.locator('.episode-actions .play-button').click();
  await page.locator('.compact-youtube-player iframe[data-fake-youtube="dQw4w9WgXcQ"], .expanded-youtube-player iframe[data-fake-youtube="dQw4w9WgXcQ"]').first().waitFor({ state: 'attached' });
  await page.waitForFunction(() => window.fakeYT.log.includes('play'));
  assert.deepEqual((await log()).slice(0, 2), ['seek:42', 'play'], 'the frame starts at the native position, playing');
  // While playing, the frame's clock (250 ms poll) reaches native.
  await page.evaluate(() => { window.fakeYT.current().time = 75; });
  await page.waitForFunction(() => window.youtubeTest.calls.some(call => call.method === 'externalMedia' && call.options.action === 'progress' && call.options.position === 75));
  assert.equal((await external()).find(call => call.options.duration)?.options.duration, 600);
  // Player UI pause → native desired state → frame command.
  await page.evaluate(() => { window.fakeYT.log.length = 0; });
  await page.getByRole('button', { name: '暂停', exact: true }).first().click();
  await page.waitForFunction(() => window.fakeYT.log.includes('pause'));
  const pauses = (await calls('playerCommand')).filter(call => call.options.action === 'pause').length;
  assert.equal(pauses, 1);
  // A native seek (e.g. transcript timestamp, hotkey) the frame did not report becomes a frame seek.
  await page.evaluate(() => { window.nativeYouTube.player.position = 300; window.nativeYouTube.emit(); });
  await page.waitForFunction(() => window.fakeYT.log.includes('seek:300'));
  // Lock-screen resume (native only) plays the frame; the frame's own pause is reported back once.
  await page.evaluate(() => { window.nativeYouTube.player.status = 'playing'; window.nativeYouTube.emit(); });
  await page.waitForFunction(() => window.fakeYT.log.filter(entry => entry === 'play').length === 1);
  const before = (await external()).filter(call => call.options.action === 'playing').length;
  await page.evaluate(() => window.fakeYT.current().pauseVideo());
  await page.waitForFunction(count => window.youtubeTest.calls.filter(call => call.method === 'externalMedia' && call.options.action === 'playing').length > count, before);
  assert.equal((await external()).filter(call => call.options.action === 'playing').at(-1).options.playing, false);
  await page.waitForTimeout(300);
  assert.equal((await log()).filter(entry => entry === 'pause').length, 2, 'no echo command back to the frame');
  // Its end is reported so native advances the queue.
  await page.evaluate(() => { window.nativeYouTube.player.status = 'playing'; window.nativeYouTube.emit(); });
  await page.waitForFunction(() => window.fakeYT.log.filter(entry => entry === 'play').length === 2);
  await page.evaluate(() => window.fakeYT.end());
  await page.waitForFunction(() => window.youtubeTest.calls.some(call => call.method === 'externalMedia' && call.options.action === 'ended'));
  // YouTube is never downloaded, and the content-management audio row says so.
  return { external: (await external()).length, commands: await log() };
}

const browser = await chromium.launch({ channel: 'chrome', headless: true });
const report = { parity: [], journey: [] };
try {
  await server.ready();
  for (const width of widths) {
    console.log('YouTube parity', width);
    const pages = {};
    for (const side of ['web', 'mobile']) {
      const context = await browser.newContext(contextOptions(width));
      await context.route('**/*', route => new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort());
      const page = await context.newPage(), errors = [];
      page.on('pageerror', error => errors.push(String(error)));
      await page.addInitScript(fakeYouTubeApi);
      if (side === 'web') {
        await installEpisodeRouteCssFixtureRoutes(page, fixture, createEpisodeRouteCssAudit(), WEB);
        await page.goto(`${WEB}/dashboard/episodes/${id}`);
      } else {
        await installNativeYouTube(page);
        await page.goto(`${MOBILE}/#/dashboard/episodes/${id}`);
      }
      pages[side] = { page, context, errors, states: await pageStates(page) };
    }
    const mobile = pages.mobile.page;
    await mobile.getByText('YouTube', { exact: false }).first().waitFor({ state: 'attached' });
    const comparisons = Object.keys(pages.web.states).map(state => compare(`${width}:${state}`, pages.web.states[state], pages.mobile.states[state]));
    const journey = await iosJourney(mobile);
    await mobile.waitForTimeout(3000);
    await mobile.screenshot({ path: new URL(`${width}-mobile.png`, folder).pathname });
    await pages.web.page.screenshot({ path: new URL(`${width}-web.png`, folder).pathname });
    report.parity.push({ width, comparisons, webErrors: pages.web.errors, mobileErrors: pages.mobile.errors });
    report.journey.push({ width, ...journey });
    await pages.web.context.close(); await pages.mobile.context.close();
  }
} finally {
  writeFileSync(new URL('report.json', folder), JSON.stringify(report, null, 2));
  console.log(folder.pathname);
  await browser.close(); server.stop();
}
for (const entry of report.parity) console.log(entry.width, entry.comparisons.map(item => `${item.label.split(':')[1]}=${item.maxGeometry.toFixed(3)}px/${item.issueCount}`).join(' '));
const failures = report.parity.flatMap(entry => [...entry.comparisons.filter(item => item.issueCount), ...entry.webErrors, ...entry.mobileErrors]);
if (failures.length) { console.error(JSON.stringify(failures, null, 2).slice(0, 6000)); process.exitCode = 1; }
