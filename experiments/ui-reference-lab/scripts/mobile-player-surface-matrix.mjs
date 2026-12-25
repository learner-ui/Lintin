import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { chromium } from 'playwright';

const production = process.argv.includes('--production');
const artifacts = new URL('../artifacts/', import.meta.url);
const baseline = JSON.parse(readFileSync(new URL('2026-09-26-shared-player/web-before.json', artifacts), 'utf8'));
const measure = readFileSync(new URL('2026-09-26-shared-player/measure.js', artifacts), 'utf8');
const out = new URL(`${new Date().toISOString().replaceAll(':', '-')}-${production ? 'mobile-production-player' : 'mobile-player-surface'}/`, artifacts);
mkdirSync(out, { recursive: true });
const browser = await chromium.launch({ channel: 'chrome', headless: true });
const results = [];
try {
  for (const width of [320, 390, 768, 1024, 1440]) {
    const context = await browser.newContext({ viewport: { width, height: 844 }, isMobile: width < 768, hasTouch: width <= 768, colorScheme: 'light' });
    const page = await context.newPage(); const errors = []; const external = [];
    page.on('pageerror', error => errors.push(String(error)));
    await page.route('**/*', route => {
      if (new URL(route.request().url()).hostname === '127.0.0.1') return route.continue();
      external.push(route.request().resourceType()); return route.abort();
    });
    await page.addInitScript(() => {
      window.CapacitorCustomPlatform = { name: 'ios' };
      const listeners = new Map(); let counter = 0;
      let state = { schemaVersion: 1, sessionId: '11111111-1111-4111-8111-111111111111', sequence: 1,
        episodeID: 6420, title: '月饼市场持续降温，豆包缩减对话业务团队', status: 'paused', position: 3.489675,
        duration: 713, rate: 1, volume: 1, error: null, hasPrevious: false, hasNext: false };
      window.playerSurfaceTest = { calls: [], fail: false };
      window.publishNativePlayer = changes => {
        state = { ...state, ...changes, sequence: state.sequence + 1 };
        for (const listener of listeners.values()) if (listener.event === 'playerStateChanged') listener.callback(state);
      };
      const episode = { id: 6420, title: '月饼市场持续降温，豆包缩减对话业务团队', podcastTitle: '声动早咖啡', podcastID: 1,
        artworkUrl: 'https://fdfs.xmcdn.com/storages/0983-audiofreehighqps/D4/1A/GMCoOScJrkz2AAeCmQKsjYjP.jpeg',
        positionSeconds: 3.49, remoteAudioUrl: null, hasLocalAudio: true, durationSeconds: 713 };
      const queue = { revision: 1, episodeIDs: [6420], currentEpisodeID: 6420 };
      window.Capacitor = {
        PluginHeaders: [{ name: 'LintinProviders', methods: [{ name: 'listProviders', rtype: 'promise' }] }, { name: 'LintinASR', methods: [{ name: 'episodeState', rtype: 'promise' }] }, { name: 'LintinLibrary', methods: [
          ...['listEpisodes', 'listSubscriptions', 'listDownloads', 'listProviders', 'episodeState', 'queueState', 'queueMetadata', 'capabilities', 'playerState', 'playerCommand', 'playEpisode', 'removeListener'].map(name => ({ name, rtype: 'promise' })),
          { name: 'addListener', rtype: 'callback' },
        ] }],
        nativeCallback: (_plugin, method, options, callback) => {
          if (method !== 'addListener') throw Error('Unexpected callback');
          const id = String(++counter); listeners.set(id, { event: options.eventName, callback }); return id;
        },
        nativePromise: async (_plugin, method, options) => {
          window.playerSurfaceTest.calls.push({ method, options });
          if (method === 'capabilities') return { schemaVersion: 1, capabilities: ['player.snapshot.session-sequence.v1', 'player.settings.v1'] };
          if (method === 'removeListener') { listeners.delete(options.callbackId); return {}; }
          if (method === 'listEpisodes') return { episodes: [episode] };
          if (method === 'listSubscriptions') return { subscriptions: [] };
          if (method === 'listDownloads') return { revision: 0, downloads: [], downloadedBytes: 0 };
          if (method === 'listProviders') return { profiles: [] };
          if (method === 'episodeState') return { state: { episodeID: 6420, transcriptRevision: 0 } };
          if (method === 'queueState') return { queue };
          if (method === 'queueMetadata') return { schemaVersion: 1, queue, episodes: [episode] };
          if (method === 'playerState') return { state: { ...state, sequence: ++state.sequence } };
          if (window.playerSurfaceTest.fail) throw Error('原生播放失败测试');
          if (method === 'playEpisode') window.publishNativePlayer({ status: 'playing', error: null });
          else if (method === 'playerCommand') {
            if (options.action === 'seek') window.publishNativePlayer({ position: options.value });
            else if (options.action === 'rate') window.publishNativePlayer({ rate: options.value });
            else if (options.action === 'volume') window.publishNativePlayer({ volume: options.value });
            else window.publishNativePlayer({ status: options.action === 'pause' ? 'paused' : 'playing' });
          } else throw Error('Unexpected command');
          return { state };
        },
      };
    });
    try {
      await page.goto(`http://127.0.0.1:5174/${production ? '' : 'tests/fixtures/shared-player.html'}#/dashboard/episodes/6420`);
      await page.locator('.global-player').waitFor(); await page.evaluate(() => document.fonts.ready);
      const compact = await page.evaluate(`(${measure})()`);
      const writes = () => page.evaluate(() => window.playerSurfaceTest.calls.filter(c => ['playerCommand', 'playEpisode'].includes(c.method)));
      assert.equal((await writes()).length, 0);
      await page.locator('.compact-player-title').click();
      await page.locator('.expanded-player').waitFor();
      const expanded = await page.evaluate(`(${measure})()`);
      assert.equal((await writes()).length, 0, 'expansion must not seek/restart Native');
      assert.equal(await page.locator('.collapse-player').evaluate(el => el === document.activeElement), true);
      const reference = baseline.find(row => row.width === width);
      for (const [mode, actual] of Object.entries({ compact, expanded })) {
        assert.equal(actual.nodes.length, reference[mode].nodes.length, mode);
        for (let i = 0; i < actual.nodes.length; i++) {
          const a = actual.nodes[i], b = reference[mode].nodes[i];
          assert.equal(a.tag, b.tag); assert.equal(a.cls, b.cls);
          assert.deepEqual(a.style, b.style, `${mode} ${i} ${a.cls} style`);
          for (let k = 0; k < 4; k++) assert.ok(Math.abs(a.rect[k] - b.rect[k]) < 0.6, `${width} ${mode} ${i} rect[${k}]: ${a.rect[k]} != ${b.rect[k]}`);
        }
      }
      await page.getByRole('button', { name: '后退 15 秒', exact: true }).click();
      await page.waitForFunction(() => window.playerSurfaceTest.calls.some(c => c.options?.action === 'seek' && c.options.value === 0));
      await page.getByRole('button', { name: '前进 30 秒', exact: true }).click();
      await page.waitForFunction(() => document.querySelector('[aria-label="播放进度"]').value === '30');
      await page.locator('.expanded-player-play').click();
      await page.getByRole('button', { name: '暂停', exact: true }).waitFor();
      await page.locator('.expanded-player-play').click();
      await page.getByRole('button', { name: '播放', exact: true }).waitFor();
      await page.getByRole('button', { name: '播放设置', exact: true }).click();
      await page.getByRole('dialog').waitFor();
      assert.equal(await page.locator('.player-settings-presets button').first().evaluate(el => el === document.activeElement), true);
      await page.getByRole('button', { name: '3.5x', exact: true }).click();
      await page.waitForFunction(() => document.querySelector('[aria-label="播放速度"]').value === '3.5');
      await page.getByRole('button', { name: '25%', exact: true }).click();
      await page.waitForFunction(() => document.querySelector('[aria-label="音量"]').value === '0.25');
      const settingsCommands = await writes();
      assert.ok(settingsCommands.some(c => c.options.action === 'rate' && c.options.value === 3.5));
      assert.ok(settingsCommands.some(c => c.options.action === 'volume' && c.options.value === 0.25));
      await page.evaluate(() => { window.playerSurfaceTest.fail = true; });
      await page.getByRole('button', { name: '75%', exact: true }).click();
      await page.getByRole('dialog').getByRole('alert').filter({ hasText: '原生播放失败测试' }).waitFor();
      assert.equal(await page.getByRole('dialog').getByRole('alert').evaluate(el => {
        const rect = el.getBoundingClientRect();
        const hit = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
        return rect.bottom <= visualViewport.height && (hit === el || el.contains(hit));
      }), true, 'failure must be painted inside the modal, above its backdrop');
      assert.equal(await page.getByRole('slider', { name: '音量', exact: true }).inputValue(), '0.25', 'failed command cannot fake a changed volume');
      await page.evaluate(() => { window.playerSurfaceTest.fail = false; });
      await page.getByRole('button', { name: '75%', exact: true }).click();
      await page.waitForFunction(() => document.querySelector('[aria-label="音量"]').value === '0.75');
      await page.evaluate(() => window.dispatchEvent(new Event('pageshow')));
      await page.waitForFunction(() => document.querySelector('[aria-label="音量"]').value === '0.75');
      assert.equal(await page.getByRole('slider', { name: '播放速度', exact: true }).inputValue(), '3.5');
      const motion = await page.evaluate(async () => {
        const dialog = document.querySelector('.player-settings-dialog'); const samples = [];
        document.querySelector('.player-settings-ok').click();
        const begin = performance.now();
        while (performance.now() - begin < 240) {
          await new Promise(requestAnimationFrame);
          if (!dialog.isConnected) break;
          const s = getComputedStyle(dialog); samples.push({ t: performance.now() - begin, opacity: Number(s.opacity), transform: s.transform });
        }
        return samples;
      });
      await page.getByRole('dialog').waitFor({ state: 'detached' });
      assert.ok(motion.some(x => x.opacity > 0 && x.opacity < 1), 'settings exit must have real intermediate frames');
      assert.equal(await page.getByRole('button', { name: '播放设置', exact: true }).evaluate(el => el === document.activeElement), true);
      await page.locator('.collapse-player').click();
      await page.locator('.global-player').waitFor();
      await page.waitForFunction(() => document.activeElement?.classList.contains('compact-player-title'));
      await page.locator('.compact-player-queue').click();
      if (production) {
        await page.locator('.queue-now-card').waitFor();
        await page.keyboard.press('Escape');
        await page.locator('.queue-drawer').waitFor({ state: 'detached' });
        const beforeKey = (await writes()).length;
        await page.keyboard.press('l');
        await page.waitForFunction(() => window.playerSurfaceTest.calls.some(c => c.options?.action === 'seek' && c.options.value === 40));
        assert.equal((await writes()).length, beforeKey + 1, 'one shared hotkey listener');
        await page.keyboard.press('j');
        await page.waitForFunction(() => window.playerSurfaceTest.calls.at(-1)?.options?.value === 30);
        await page.keyboard.press('Shift+?');
        await page.getByRole('dialog', { name: '键盘快捷键' }).waitFor();
        await page.keyboard.press('Escape');
        await page.getByRole('dialog').waitFor({ state: 'detached' });
      } else assert.equal(await page.getByTestId('queue-requests').textContent(), '1');
      await page.locator('.compact-player-clip').click();
      await page.waitForURL(url => url.hash === '#/dashboard/episodes/6420?tab=clips&t=30');
      await page.goBack();
      await page.locator('.compact-player-locate').click();
      await page.waitForURL(url => url.hash === '#/dashboard/episodes/6420?tab=transcript&t=30');
      await page.evaluate(() => { window.playerSurfaceTest.fail = true; });
      await page.locator('.compact-player-cover').click();
      await page.getByRole('alert').filter({ hasText: '原生播放失败测试' }).waitFor();
      assert.equal(await page.locator('audio,video,iframe').count(), 0, 'Native must remain sole media owner');
      assert.ok(external.every(type => type === 'image'), 'no provider/media/network dependency');
      assert.deepEqual(errors, []);
      await page.screenshot({ path: new URL(`${width}.png`, out).pathname });
      if (production) {
        await page.evaluate(() => document.documentElement.style.setProperty('--app-safe-top', '62px'));
        assert.ok(await page.locator('.topbar.dashboard-topbar').evaluate(el => el.getBoundingClientRect().top >= 62), 'fixed episode chrome stays below the native top inset');
        await page.evaluate(() => { window.location.hash = '/dashboard/episodes'; });
        await page.locator('.library-scrollarea').waitFor();
        await page.evaluate(() => { document.querySelector('.podwise-library-page').style.minHeight = '1800px'; document.querySelector('.library-scrollarea').scrollTop = 200; });
        assert.ok(await page.locator('.topbar.dashboard-topbar').evaluate(el => el.getBoundingClientRect().top >= 62), 'library sticky origin remains inside the padded native scrollport');
        await page.evaluate(() => document.documentElement.style.removeProperty('--app-safe-top'));
        if (width < 1024) {
          for (const inset of [0, 34]) {
            await page.evaluate(value => document.documentElement.style.setProperty('--app-safe-bottom', `${value}px`), inset);
            const scrim = await page.locator('.mobile-nav').evaluate(el => {
              const rect = el.getBoundingClientRect();
              const style = getComputedStyle(el, '::before');
              return { bottom: rect.bottom, paintBottom: rect.top + parseFloat(style.top) + parseFloat(style.height), height: parseFloat(style.height) };
            });
            assert.equal(scrim.height, 104 + inset, 'native scrim includes the bottom safe area');
            assert.ok(Math.abs(scrim.paintBottom - scrim.bottom) < 1, 'long-list background coverage reaches the nav bottom');
          }
          await page.screenshot({ path: new URL(`${width}-safe-bottom.png`, out).pathname });
          await page.evaluate(() => document.documentElement.style.removeProperty('--app-safe-bottom'));
        }
      }
      results.push({ width, passed: true, compact, expanded, motion, commands: await writes() });
      console.log('PASS', width);
    } catch (error) {
      const url = page.url();
      results.push({ width, passed: false, error: String(error), url, errors }); console.error('FAIL', width, url, error);
      await page.screenshot({ path: new URL(`${width}-failed.png`, out).pathname });
    }
    writeFileSync(new URL('report.json', out), JSON.stringify(results, null, 2));
    await context.close();
  }
} finally { await browser.close(); }
console.log(out.pathname);
if (results.some(row => !row.passed)) process.exitCode = 1;
