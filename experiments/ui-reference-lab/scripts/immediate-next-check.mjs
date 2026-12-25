import assert from 'node:assert/strict';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { chromium, webkit } from 'playwright';

const origin = 'http://127.0.0.1:3444';
const out = new URL('../artifacts/2026-11-11-immediate-next/', import.meta.url);
await mkdir(out, { recursive: true });
const results = [];
for (const engine of ['chromium','webkit']) {
  const browser = await (engine === 'webkit' ? webkit.launch({ headless: true }) : chromium.launch({ channel: 'chrome', headless: true }));
  try {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true,
      userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 Version/18.7 Mobile/15E148 Safari/604.1' });
    await context.route('**/*', route => ['127.0.0.1','localhost'].includes(new URL(route.request().url()).hostname) ? route.continue() : route.abort());
    const email = `immediate-${engine}-${Date.now()}@example.test`;
    assert.equal((await context.request.post(`${origin}/api/auth/request-code`, { data: { email } })).status(), 202);
    const mail = JSON.parse(await readFile('/tmp/lintin-guest-takeover-20261104/test-mail.json','utf8'));
    assert.equal(mail.email,email);
    assert.equal((await context.request.post(`${origin}/api/auth/verify`, { data: { email,code:mail.code } })).status(),200);
    for (const scenario of ['confirmed','rejected','changed-and-paused','pause-resume-pending']) {
      for (const id of [90103,90104,90102]) await context.request.put(`${origin}/api/episodes/${id}/state`,
        { data: { queued:false,play_position_seconds:0,playback_finished:false } });
      for (const id of [90103,90104]) await context.request.put(`${origin}/api/episodes/${id}/state`,
        { data: { queued:true,queue_action:'end' } });
      const page=await context.newPage(); const errors=[]; const traces=[];
      await page.addInitScript(() => {
        window.__firstEndedAt = null;
        document.addEventListener('ended', () => { window.__firstEndedAt ??= performance.now(); }, true);
      });
      await page.route(url => url.pathname === '/api/episodes' && url.searchParams.get('state') === 'queued', async route => {
        const response = await route.fetch();
        const items = await response.json();
        await route.fulfill({ response, json: items.map(item => item.id === 90104
          ? { ...item, episode_image_url: `${origin}/icons/lintin-192.png?queue-cover=${scenario}` } : item) });
      });
      let release, advanceRequests=0, nextStartRequests=0;
      const gate=new Promise(resolve=>{release=resolve;});
      page.on('pageerror',e=>errors.push(e.message));
      page.on('request',r=>{
        const path=new URL(r.url()).pathname;
        if(path==='/api/episodes/90104/playback/start') nextStartRequests++;
        if(path==='/api/playback/diagnostics') traces.push(r.postDataJSON());
      });
      await page.route('**/api/episodes/90103/playback/advance',async route=>{
        advanceRequests++; await gate;
        if(scenario==='rejected') await route.fulfill({status:409,json:{detail:'Simulated ownership conflict'}});
        else await route.continue();
      });
      try {
        await page.goto(`${origin}/dashboard/episodes/90103`);
        await page.getByRole('main').getByRole('button',{name:'播放',exact:true}).click();
        // Actual 12-second recording reaches ended. No new user gesture is sent
        // while the next track starts and the advance request is still held.
        await page.waitForFunction(()=>{const a=document.querySelector('audio');return a?.src.includes('/90104/audio')&&!a.paused&&a.readyState>=2&&a.currentTime>1;},null,{timeout:25000});
        assert.equal(advanceRequests,1);
        assert.equal(nextStartRequests,0,'provisional play must not claim a separate server start');
        const provisional=await (await context.request.get(`${origin}/api/episodes/90104/state`)).json();
        assert.equal(provisional.play_position_seconds,0,'no unconfirmed next progress is written');
        const requested=traces.find(x=>x.phase==='play_requested');
        assert.ok(requested&&requested.elapsed_ms<100,'media starts in the ended event before network completion');
        assert.equal(traces.some(x=>x.phase==='advance_ready'),false);
        const cover = await page.evaluate(() => {
          const entry = performance.getEntriesByType('resource').find(item => item.name.includes('queue-cover='));
          return { fetched: Boolean(entry), beforeEnd: entry?.startTime < window.__firstEndedAt };
        });
        assert.equal(cover.fetched && cover.beforeEnd, true, 'next cover is fetched before the current audio ends');
        let pausedAt = 0;
        if(scenario==='pause-resume-pending') {
          await page.locator('.global-player').getByRole('button',{name:'暂停',exact:true}).click();
          pausedAt=await page.evaluate(()=>document.querySelector('audio').currentTime);
          await page.locator('.global-player').getByRole('button',{name:'播放',exact:true}).click();
        }
        if(scenario==='changed-and-paused') {
          await page.locator('.global-player').getByRole('button',{name:'暂停',exact:true}).click();
          await context.request.put(`${origin}/api/episodes/90104/state`,{data:{queued:false}});
          await context.request.put(`${origin}/api/episodes/90102/state`,{data:{queued:true,queue_action:'end'}});
        }
        release();
        if(scenario==='rejected') {
          await page.waitForFunction(()=>{const a=document.querySelector('audio');return a?.src.includes('/90103/audio')&&a.paused;});
          assert.equal((await (await context.request.get(`${origin}/api/episodes/90104/state`)).json()).play_position_seconds,0);
        } else if(scenario==='changed-and-paused') {
          await page.waitForFunction(()=>{const a=document.querySelector('audio');return a?.src.includes('/90102/audio')&&a.paused;});
          assert.equal((await (await context.request.get(`${origin}/api/episodes/90104/state`)).json()).play_position_seconds,0);
        } else {
          await page.waitForTimeout(1200);
          assert.equal((await (await context.request.get(`${origin}/api/episodes/90103/state`)).json()).playback_finished,1);
          assert.ok((await (await context.request.get(`${origin}/api/episodes/90104/state`)).json()).play_position_seconds>0);
          assert.equal(await page.evaluate(()=>document.querySelector('audio').paused),false);
          if(scenario==='pause-resume-pending') assert.ok((await (await context.request.get(`${origin}/api/episodes/90104/state`)).json()).play_position_seconds>=pausedAt-.25);
        }
        assert.deepEqual(errors,[]);
        results.push({engine,scenario,advanceRequests,nextStartRequests,startDelayMs:requested.elapsed_ms,passed:true});
        console.log('PASS',engine,scenario,'immediate handoff with authoritative reconciliation');
      } finally {release();await page.close();}
    }
    await context.close();
  } finally {await browser.close();}
}
await writeFile(new URL('report.json',out),JSON.stringify(results,null,2));
