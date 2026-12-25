import assert from 'node:assert/strict';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { chromium, webkit } from 'playwright';

const origin = 'http://127.0.0.1:3444';
const out = new URL('../artifacts/2026-11-05-player-controls/', import.meta.url);
await mkdir(out, { recursive: true });
const results = [];
for (const engine of process.env.PLAYBACK_ENGINE ? [process.env.PLAYBACK_ENGINE] : ['chromium', 'webkit']) {
  const browser = await (engine === 'webkit' ? webkit.launch({ headless: true }) : chromium.launch({ channel: 'chrome', headless: true }));
  try {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    await context.route('**/*', r => ['127.0.0.1', 'localhost'].includes(new URL(r.request().url()).hostname) ? r.continue() : r.abort());
    // Reproduce the iOS capability contract (desktop WebKit does not disable volume)
    // and a cold decoder whose seekable range appears after metadata. No fake audio.
    await context.addInitScript(() => {
      const proto = HTMLMediaElement.prototype;
      const time = Object.getOwnPropertyDescriptor(proto, 'currentTime');
      const ranges = Object.getOwnPropertyDescriptor(proto, 'seekable');
      const ready = new WeakSet();
      window.__trace = [];
      for (const type of ['loadedmetadata','canplay','seeking','seeked','play','pause']) document.addEventListener(type, e => {
        window.__trace.push({type,time:e.target.currentTime,ready:e.target.readyState});
      }, true);
      document.addEventListener('canplay', e => ready.add(e.target), true);
      Object.defineProperty(proto, 'volume', { configurable: true, get: () => 1, set() {} });
      Object.defineProperty(proto, 'seekable', { configurable: true, get() {
        return ready.has(this) ? ranges.get.call(this) : { length: 0, start() { throw Error('unready'); }, end() { throw Error('unready'); } };
      } });
      Object.defineProperty(proto, 'currentTime', { configurable: true, get() { return time.get.call(this); },
        set(v) { time.set.call(this, ready.has(this) ? v : 0); } });
      const Native = window.AudioContext;
      window.__gains = [];
      window.AudioContext = class extends Native {
        createGain() {
          const gain = super.createGain(), analyser = this.createAnalyser();
          const connect = gain.connect.bind(gain);
          gain.connect = (...args) => { connect(analyser); return analyser.connect(...args); };
          window.__gains.push(gain);
          window.__rms = () => { const a = new Float32Array(analyser.fftSize); analyser.getFloatTimeDomainData(a); return Math.sqrt(a.reduce((s,v) => s+v*v,0)/a.length); };
          return gain;
        }
      };
    });
    const email = `controls-${engine}-${Date.now()}@example.test`;
    assert.equal((await context.request.post(`${origin}/api/auth/request-code`, { data: { email } })).status(), 202);
    const mail = JSON.parse(await readFile('/tmp/lintin-guest-takeover-20261104/test-mail.json', 'utf8'));
    assert.equal(mail.email, email);
    assert.equal((await context.request.post(`${origin}/api/auth/verify`, { data: { email, code: mail.code } })).status(), 200);
    await context.request.put(`${origin}/api/episodes/102/state`, { data: { played: true, play_position_seconds: 180 } });
    const page = await context.newPage();
    const errors = []; page.on('pageerror', e => errors.push(e.message));
    const media = () => page.evaluate(() => { const a = document.querySelector('audio'); return { time: a.currentTime, paused: a.paused, duration: a.duration, readyState: a.readyState }; });
    const near = async seconds => page.waitForFunction(s => { const a=document.querySelector('audio'); return Math.abs(a.currentTime-s)<4; }, seconds).catch(async error => {
      console.log('FAILED_POSITION', engine, seconds, await media(), await page.evaluate(() => ({trace:window.__trace.slice(-25),notice:document.querySelector('[role="alert"]')?.textContent,src:document.querySelector('audio').src})), errors);
      throw error;
    });
    const expand = async () => {
      if (!await page.locator('.expanded-player').count()) await page.getByRole('button', { name: '展开播放器并查看播放进度' }).click();
    };
    await page.goto(`${origin}/dashboard/episodes/102`);
    await expand();
    assert.ok(Number(await page.getByRole('slider', { name: '播放进度', exact: true }).inputValue()) >= 179, 'restored UI retains saved position before media starts');
    await page.locator('.expanded-player').getByRole('button', { name: '播放', exact: true }).click();
    await near(180);
    await page.waitForFunction(() => !document.querySelector('audio').paused);
    console.log('PASS', engine, 'cold restore / expanded Play retained 180 seconds');
    const progress = page.getByRole('slider', { name: '播放进度', exact: true });
    const rect = await progress.boundingBox();
    await page.mouse.move(rect.x + rect.width * .28, rect.y + rect.height / 2);
    await page.mouse.down();
    await page.mouse.move(rect.x + rect.width * .48, rect.y + rect.height / 2, { steps: 12 });
    await page.mouse.up();
    const dragged = Number(await progress.inputValue());
    await near(dragged);
    assert.ok(dragged > 290 && dragged < 330, `drag target ${dragged}`);
    await page.locator('.expanded-player').getByRole('button', { name: '前进 30 秒' }).click();
    await near(dragged + 30);
    await page.locator('.expanded-player').getByRole('button', { name: '后退 15 秒' }).click();
    await near(dragged + 15);
    // Touch a different target via the actual native range hitbox.
    await page.touchscreen.tap(rect.x + rect.width * .6, rect.y + rect.height / 2);
    const touched = Number(await progress.inputValue()); await near(touched);
    assert.ok(touched > 370 && touched < 400);
    console.log('PASS', engine, 'real mouse drag / touch / skip controls', { dragged, touched });
    await page.locator('.expanded-player').getByRole('button', { name: '暂停', exact: true }).click();
    await page.waitForFunction(() => document.querySelector('audio').paused);
    await page.reload();
    await expand();
    await page.locator('.expanded-player').getByRole('button', { name: '播放', exact: true }).click();
    await near(touched);
    console.log('PASS', engine, 'pause / reload / expanded Play resumed saved point');
    await page.getByRole('button', { name: '播放设置', exact: true }).click();
    await page.getByRole('button', { name: '25%', exact: true }).click();
    await page.waitForFunction(() => Math.abs(window.__gains[0]?.gain.value - .25) < .01);
    await page.waitForFunction(() => window.__rms?.() > .00001);
    const audible = await page.evaluate(() => window.__rms());
    await page.getByRole('button', { name: '0%', exact: true }).click();
    await page.waitForFunction(() => window.__rms?.() < 0.000001);
    await page.getByRole('button', { name: '100%', exact: true }).click();
    await page.waitForFunction(() => window.__rms?.() > .00001);
    console.log('PASS', engine, 'iOS volume fallback changes real waveform', { audible });
    await page.keyboard.press('Escape');
    await page.locator('.player-settings-layer').waitFor({ state: 'detached' });
    const geometry = [];
    for (const width of [320,390,768,1024,1440]) {
      await page.setViewportSize({ width, height: 900 });
      await expand();
      await page.waitForTimeout(250); // The existing resize/fade transitions are 200 ms.
      const icons = await page.locator('[data-player-jump]').evaluateAll(nodes => nodes.map(n => {
        const svg = n.querySelector('svg'), label = n.querySelector('small');
        const m = svg.getScreenCTM(); const center = new DOMPoint(12,12).matrixTransform(m);
        const r = label.getBoundingClientRect();
        return { direction:n.dataset.playerJump, dx:(r.left+r.width/2)-center.x, dy:(r.top+r.height/2)-center.y };
      }));
      icons.forEach(i => { assert.ok(Math.abs(i.dx)<.2, JSON.stringify(i)); assert.ok(Math.abs(i.dy)<.2, JSON.stringify(i)); });
      geometry.push({ width, icons });
      await page.screenshot({ path: new URL(`${engine}-${width}.png`, out).pathname });
    }
    assert.deepEqual(errors, []);
    results.push({ engine, coldResume:true, pauseReload:true, dragged, touched, actualGain:true, audible, geometry, media:await media() });
    await context.close();
    // No account means no PlaybackSync; pause/play must retain the live source
    // instead of falling back to the catalog DTO's zero. Test both entry points.
    const guest = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    await guest.route('**/*', r => ['127.0.0.1', 'localhost'].includes(new URL(r.request().url()).hostname) ? r.continue() : r.abort());
    const guestPage = await guest.newPage();
    const guestErrors = []; guestPage.on('pageerror', e => guestErrors.push(e.message));
    await guestPage.goto(`${origin}/dashboard/episodes/102`);
    await guestPage.getByRole('main').getByRole('button', { name: '播放', exact: true }).click();
    await guestPage.waitForFunction(() => { const a=document.querySelector('audio'); return a.readyState >= 2 && !a.paused; });
    await guestPage.getByRole('button', { name: '展开播放器并查看播放进度' }).click();
    const guestProgress = guestPage.getByRole('slider', { name: '播放进度', exact: true });
    const guestRect = await guestProgress.boundingBox();
    await guestPage.touchscreen.tap(guestRect.x + guestRect.width * .4, guestRect.y + guestRect.height / 2);
    const guestTarget = Number(await guestProgress.inputValue());
    assert.ok(guestTarget > 200);
    const guestNear = async () => guestPage.waitForFunction(s => {
      const a=document.querySelector('audio'); return !a.paused && Math.abs(a.currentTime-s)<4;
    }, guestTarget);
    await guestNear();
    const guestPanel = guestPage.locator('.expanded-player');
    await guestPanel.getByRole('button', { name: '暂停', exact: true }).click();
    await guestPanel.getByRole('button', { name: '播放', exact: true }).click();
    await guestNear();
    await guestPanel.getByRole('button', { name: '暂停', exact: true }).click();
    await guestPage.getByRole('button', { name: '收起播放器', exact: true }).click();
    await guestPage.getByRole('main').getByRole('button', { name: '播放', exact: true }).click();
    await guestNear();
    assert.deepEqual(guestErrors, []);
    results.at(-1).guestResume = { target: guestTarget, actual: await guestPage.evaluate(() => document.querySelector('audio').currentTime) };
    console.log('PASS', engine, 'guest expanded and episode Play retained confirmed source position');
    await guest.close();
  } finally { await browser.close(); }
}
await writeFile(new URL('report.json', out), JSON.stringify(results, null, 2));
