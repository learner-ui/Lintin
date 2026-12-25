import assert from 'node:assert/strict';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { chromium, webkit } from 'playwright';

const origin = 'http://127.0.0.1:3444';
const out = new URL('../artifacts/2026-11-05-playback-sync/', import.meta.url);
await mkdir(out, { recursive: true });
const results = [];
for (const engine of process.env.PLAYBACK_ENGINE ? [process.env.PLAYBACK_ENGINE] : ['chromium', 'webkit']) {
  const browser = engine === 'chromium' ? await chromium.launch({ channel: 'chrome', headless: true }) : await webkit.launch({ headless: true });
  try {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    await context.route('**/*', route => ['127.0.0.1', 'localhost'].includes(new URL(route.request().url()).hostname) ? route.continue() : route.abort());
    const email = `playback-${engine}-${Date.now()}@example.test`;
    const sent = await context.request.post(`${origin}/api/auth/request-code`, { data: { email } });
    assert.equal(sent.status(), 202, await sent.text());
    const mail = JSON.parse(await readFile('/tmp/lintin-guest-takeover-20261104/test-mail.json', 'utf8'));
    assert.equal(mail.email, email);
    const verified = await context.request.post(`${origin}/api/auth/verify`, { data: { email, code: mail.code } });
    assert.equal(verified.status(), 200, await verified.text());
    await context.request.put(`${origin}/api/episodes/102/state`, { data: { played: true, play_position_seconds: 120 } });
    // Two independent browser contexts, same isolated test account; no user cookies read.
    const other = await browser.newContext({ storageState: await context.storageState(), viewport: { width: 1440, height: 900 } });
    await other.route('**/*', route => ['127.0.0.1', 'localhost'].includes(new URL(route.request().url()).hostname) ? route.continue() : route.abort());
    const a = await context.newPage(), b = await other.newPage();
    let phase = 'playback';
    const errors = [];
    const recordError = e => { errors.push(e.message); console.log('PAGE_ERROR', JSON.stringify({ engine, phase, message: e.message, stack: e.stack, name: e.name })); };
    a.on('pageerror', recordError); b.on('pageerror', recordError);
    const state = async () => (await context.request.get(`${origin}/api/episodes/102/state`)).json();
    const playing = async page => page.waitForFunction(() => {
      const a = document.querySelector('audio'); return a && !a.paused && a.readyState >= 2 && Number.isFinite(a.duration) && a.duration > 0;
    });
    const position = async (page, seconds) => page.waitForFunction(min => document.querySelector('audio')?.currentTime >= min, seconds);
    const waitSaved = async seconds => {
      for (let i = 0; i < 30; i++) { if ((await state()).play_position_seconds >= seconds) return; await a.waitForTimeout(300); }
      assert.fail(`position ${seconds} was not saved: ${JSON.stringify(await state())}`);
    };
    await a.goto(`${origin}/dashboard/episodes/102`);
    await a.locator('.episode-workspace:not(.episode-workspace-loading)').waitFor();
    await a.locator('.global-player').waitFor();
    await a.getByRole('button', { name: '播放', exact: true }).first().click();
    await playing(a); await position(a, 120);
    // Actual decoded recording, seek to a known timestamp, then let it advance.
    await a.evaluate(() => { document.querySelector('audio').currentTime = 180; });
    await waitSaved(180);
    await b.goto(`${origin}/dashboard/episodes/102`);
    await b.locator('.episode-workspace:not(.episode-workspace-loading)').waitFor();
    await b.locator('.global-player').waitFor();
    await b.getByRole('button', { name: '播放', exact: true }).first().click(); await playing(b); await position(b, 180);
    await a.evaluate(() => document.querySelector('audio').pause());
    await b.evaluate(() => { document.querySelector('audio').currentTime = 230; });
    await waitSaved(230); await b.evaluate(() => document.querySelector('audio').pause());
    await a.locator('.global-player').getByRole('button', { name: '播放', exact: true }).click();
    await playing(a); await position(a, 230);
    console.log(`PASS ${engine}: periodic save and cross-context resume without stale zero overwrite`);

    let fullReads = 0;
    a.on('request', req => { if (new URL(req.url()).pathname === '/api/episodes/102') fullReads++; });
    await a.locator('.mobile-nav a[href="/dashboard/home"]').click();
    await a.waitForURL('**/dashboard/home'); await a.goBack();
    await a.locator('.episode-workspace').waitFor();
    await a.waitForTimeout(800);
    assert.equal(fullReads, 0, 'return navigation should revalidate state without fetching full transcript');
    await position(a, 230); await playing(a);
    console.log(`PASS ${engine}: cached content and navigation preserve real playback`);
    const cacheReads = fullReads;
    // Simulate a failed checkpoint transport, then reload with connectivity back.
    await context.route('**/api/episodes/102/state', route => route.request().method() === 'PUT'
      ? route.fulfill({ status: 503, json: { detail: 'Intentional checkpoint outage' } }) : route.continue());
    await a.evaluate(() => { document.querySelector('audio').currentTime = 310; });
    await a.waitForTimeout(5500);
    await a.evaluate(() => document.querySelector('audio').pause());
    await a.waitForTimeout(500);
    await context.unroute('**/api/episodes/102/state');
    phase = 'reload';
    await a.reload(); await a.locator('.global-player').waitFor(); await waitSaved(310);
    phase = 'queue';
    // HTMLMediaElement.play is also the browser's native/system-media entry.
    await a.evaluate(() => document.querySelector('audio').play());
    await playing(a); await position(a, 310);
    console.log(`PASS ${engine}: failed checkpoint recovered after reload and system play resumed`);

    // Use the actual podcast-row Play Next UI. 90102 is an explicit queue-test
    // copy of the same traceable recording, not synthetic audio or production data.
    await a.locator('a[href="/dashboard/podcasts/1"]').first().click();
    await a.waitForURL('**/dashboard/podcasts/1');
    const row = a.locator('a[href="/dashboard/episodes/90102"]').first().locator('xpath=ancestor::article');
    await row.getByRole('button', { name: /更多|More/ }).click();
    const addition = a.waitForResponse(r => new URL(r.url()).pathname === '/api/episodes/90102/state' && r.request().method() === 'PUT');
    await a.getByRole('dialog', { name: /节目控制/ }).getByRole('button', { name: /接着播放|Play Next/ }).click();
    assert.equal((await addition).status(), 200);
    await a.waitForFunction(() => !document.querySelector('[role="dialog"][aria-label*="节目控制"]'));
    const queued = await (await context.request.get(`${origin}/api/episodes?state=queued`)).json();
    assert.deepEqual(queued.map(e => e.id), [102, 90102]);
    await playing(a);
    const advancedResponse = a.waitForResponse(r => new URL(r.url()).pathname === '/api/episodes/102/playback/advance' && r.status() === 200);
    await a.evaluate(() => { const audio = document.querySelector('audio'); window.naturalEnded = 0; audio.addEventListener('ended', () => window.naturalEnded++); audio.currentTime = audio.duration - 0.65; });
    await a.waitForFunction(() => document.querySelector('audio')?.src.includes('/90102/audio'), null, { timeout: 20000 }).catch(async error => {
      console.log('END DIAGNOSTIC', engine, await a.evaluate(() => {
        const audio=document.querySelector('audio'); return {src:audio.src,time:audio.currentTime,duration:audio.duration,paused:audio.paused,ended:audio.ended,events:window.naturalEnded,notice:document.querySelector('[role="alert"]')?.textContent};
      }), await state()); throw error;
    });
    await playing(a);
    await advancedResponse;
    assert.equal(await a.evaluate(() => window.naturalEnded), 1);
    const after = await (await context.request.get(`${origin}/api/episodes?state=queued`)).json();
    assert.deepEqual(after.map(e => e.id), [90102]);
    assert.equal((await state()).playback_finished, 1);
    const media = await a.evaluate(() => { const audio = document.querySelector('audio'); return { duration: audio.duration, readyState: audio.readyState, paused: audio.paused, time: audio.currentTime }; });
    console.log(`PASS ${engine}: natural ended consumed current and started queued audio`, JSON.stringify(media));
    assert.deepEqual(errors, []);
    results.push({ engine, crossBrowser: true, cachedDetailRequests: cacheReads, offlineRecovery: true, systemPlay: true, naturalEnded: true, media });
    await context.close(); await other.close();
  } finally { await browser.close(); }
}
await writeFile(new URL('report.json', out), JSON.stringify(results, null, 2));
