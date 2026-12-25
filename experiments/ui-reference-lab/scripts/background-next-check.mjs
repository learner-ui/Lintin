import assert from 'node:assert/strict';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { chromium, webkit } from 'playwright';

// Local-only capability regression. Injected visibility is NOT iPhone OS
// suspension. The 12-second fixture is an actual excerpt; no synthesized audio
// or synthetic ended event is used, and no user input occurs during transition.
const origin = 'http://127.0.0.1:3444';
const out = new URL('../artifacts/2026-11-09-background-next/', import.meta.url);
await mkdir(out, { recursive: true });
const results = [];
for (const name of ['chromium', 'webkit']) {
  const browser = await (name === 'webkit' ? webkit.launch({ headless: true }) : chromium.launch({ channel: 'chrome', headless: true }));
  let releaseQueue;
  try {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true,
      userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.7 Mobile/15E148 Safari/604.1' });
    await context.route('**/*', route => ['127.0.0.1', 'localhost'].includes(new URL(route.request().url()).hostname) ? route.continue() : route.abort());
    await context.addInitScript(() => {
      window.__nativeAudioSession = Boolean(navigator.audioSession);
      if (!navigator.audioSession) Object.defineProperty(navigator, 'audioSession', { value: { type: 'auto' } });
      window.__hidden = false; window.__mediaEvents = []; window.__clicks = 0;
      Object.defineProperty(document, 'hidden', { get: () => window.__hidden });
      Object.defineProperty(document, 'visibilityState', { get: () => window.__hidden ? 'hidden' : 'visible' });
      document.addEventListener('click', () => window.__clicks++, true);
      for (const type of ['playing', 'ended', 'error']) document.addEventListener(type, event => {
        if (!(event.target instanceof HTMLAudioElement)) return;
        const a = event.target;
        window.__mediaEvents.push({ type, src: a.src, time: a.currentTime, hidden: document.hidden,
          sessionType: navigator.audioSession.type, autoplay: a.autoplay, clicks: window.__clicks,
          activation: navigator.userActivation?.isActive });
        if (type === 'playing' && a.src.includes('/90103/audio')) {
          window.__firstAudio = a;
          a.playbackRate = 1.25;
          window.__hidden = true;
          document.dispatchEvent(new Event('visibilitychange'));
        }
      }, true);
    });
    const email = `background-${name}-${Date.now()}@example.test`;
    assert.equal((await context.request.post(`${origin}/api/auth/request-code`, { data: { email } })).status(), 202);
    const mail = JSON.parse(await readFile('/tmp/lintin-guest-takeover-20261104/test-mail.json', 'utf8'));
    assert.equal(mail.email, email);
    assert.equal((await context.request.post(`${origin}/api/auth/verify`, { data: { email, code: mail.code } })).status(), 200);
    for (const id of [90103,90104]) assert.equal((await context.request.put(`${origin}/api/episodes/${id}/state`, { data: { queued: true, queue_action: 'end' } })).status(), 200);
    const page = await context.newPage(); const errors = [];
    const traceDelivered = page.waitForResponse(response =>
      new URL(response.url()).pathname === '/api/playback/diagnostics'
      && response.request().postDataJSON()?.phase === 'first_progress', { timeout: 45000 }).catch(error => error);
    page.on('pageerror', error => errors.push(error.message));
    let advancing = false, queueHeld = false;
    const queueGate = new Promise(resolve => { releaseQueue = resolve; });
    page.on('request', request => { if (new URL(request.url()).pathname === '/api/episodes/90103/playback/advance') advancing = true; });
    await context.route(url => url.pathname === '/api/episodes' && url.searchParams.get('state') === 'queued', async route => {
      if (advancing) { queueHeld = true; await queueGate; }
      await route.continue();
    });
    await page.goto(`${origin}/dashboard/episodes/90103`);
    await page.getByRole('main').getByRole('button', { name: '播放', exact: true }).click();
    // Poll starts now, then the 12s recording runs naturally at 1.25x. No evaluate,
    // click, seek, focus or foreground transition is sent while it ends/advances.
    await page.waitForFunction(() => {
      const a = document.querySelector('audio');
      return a?.src.includes('/90104/audio') && a.currentTime > 1 && !a.paused && a.readyState >= 2;
    }, null, { timeout: 30000 });
    assert.equal(queueHeld, true, 'queue display refresh is still waiting');
    const result = await page.evaluate(() => {
      const a = document.querySelector('audio');
      return { simulatedHidden: document.hidden, nativeAudioSession: window.__nativeAudioSession,
        sessionType: navigator.audioSession.type, sameAudio: a === window.__firstAudio,
        autoplay: a.autoplay, preload: a.preload, source: new URL(a.src).pathname + new URL(a.src).search,
        paused: a.paused, time: a.currentTime, duration: a.duration, rate: a.playbackRate,
        events: window.__mediaEvents, clicks: window.__clicks };
    });
    assert.equal(result.simulatedHidden, true);
    assert.equal(result.sessionType, 'playback'); assert.equal(result.sameAudio, true);
    assert.equal(result.autoplay, true); assert.equal(result.clicks, 1);
    assert.equal(result.rate, 1.25);
    assert.equal(result.preload, 'auto'); assert.match(result.source, /\/90104\/audio\?stream=1$/);
    const ended = result.events.filter(e => e.type === 'ended');
    assert.equal(ended.length, 1); assert.ok(ended[0].time >= 11.9);
    assert.equal(ended[0].hidden, true); assert.equal(ended[0].sessionType, 'playback');
    assert.equal(result.events.filter(e => e.type === 'playing').at(-1).clicks, 1);
    assert.notEqual(result.events.filter(e => e.type === 'playing').at(-1).activation, true);
    const delivered = await traceDelivered;
    if (delivered instanceof Error) throw delivered;
    assert.equal(delivered.status(), 204, 'authenticated diagnostic reaches the API');
    const diagnostic = delivered.request().postDataJSON();
    assert.equal(diagnostic.play_result, 'fulfilled');
    assert.equal(diagnostic.visibility, 'hidden');
    assert.equal(diagnostic.source_kind, 'relay');
    assert.doesNotMatch(JSON.stringify(diagnostic), /https?:|token|podcast_title/);
    releaseQueue();
    await page.evaluate(() => { window.__hidden = false; document.dispatchEvent(new Event('visibilitychange')); });
    await page.locator('.global-player').getByRole('button', { name: '暂停', exact: true }).click();
    await page.waitForTimeout(500);
    assert.equal(await page.evaluate(() => { const a = document.querySelector('audio'); return a.paused && !a.autoplay; }), true);
    assert.deepEqual(errors, []);
    console.log('PASS', name, 'natural 12s end → next clock advances without input or queue-list response; explicit pause stays paused');
    results.push({ engine: name, ...result });
    await context.close();
  } finally { releaseQueue?.(); await browser.close(); }
}
await writeFile(new URL('report.json', out), JSON.stringify(results, null, 2));
