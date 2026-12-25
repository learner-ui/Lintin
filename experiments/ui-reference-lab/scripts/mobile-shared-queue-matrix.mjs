import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { chromium } from 'playwright';

const artifacts = new URL('../artifacts/', import.meta.url);
const source = new URL('2026-09-27-shared-queue/', artifacts);
const baseline = JSON.parse(readFileSync(new URL('web-before.json', source)));
const data = JSON.parse(readFileSync(new URL('episodes.json', source)));
const seconds = text => text.split(':').reduce((sum, part) => sum * 60 + Number(part), 0);
const episodes = [data.current, ...data.rows].map(item => ({ id: item.id, title: item.title,
  podcastTitle: item.podcastTitle ?? 'Fixture podcast', artworkUrl: item.imageUrl,
  durationSeconds: seconds(item.time.split('/')[1]), positionSeconds: seconds(item.time.split('/')[0]),
  remoteAudioUrl: null, hasLocalAudio: true }));
const measure = readFileSync(new URL('measure.js', source), 'utf8');
const out = new URL(`${new Date().toISOString().replaceAll(':', '-')}-mobile-shared-queue/`, artifacts);
mkdirSync(out, { recursive: true });
const browser = await chromium.launch({ channel: 'chrome', headless: true });
const results = [];
try {
  for (const width of [320,390,768,1024,1440]) {
    const context = await browser.newContext({ viewport: { width, height: 844 }, isMobile: width < 768, hasTouch: width <= 768, colorScheme: 'light' });
    const page = await context.newPage(); const errors = []; const external = [];
    page.on('pageerror', error => errors.push(String(error)));
    await page.route('**/*', route => {
      if (new URL(route.request().url()).hostname === '127.0.0.1') return route.continue();
      external.push(route.request().resourceType()); return route.abort();
    });
    await page.addInitScript(episodes => {
      window.queueFixtureEpisodes = episodes;
      window.CapacitorCustomPlatform = { name: 'ios' };
      const listeners = new Map(); let counter = 0;
      let queue = { revision: 1, episodeIDs: episodes.map(e => e.id), currentEpisodeID: episodes[0].id };
      let player = { schemaVersion: 1, sessionId: '11111111-1111-4111-8111-111111111111', sequence: 1,
        episodeID: episodes[0].id, title: episodes[0].title, status: 'paused', position: episodes[0].positionSeconds,
        duration: episodes[0].durationSeconds, rate: 1, volume: 1, error: null, hasPrevious: false, hasNext: true };
      const emit = (event, state) => { for (const item of listeners.values()) if (item.event === event) item.callback(state); };
      window.queueSurfaceTest = { fail: false, metadataFail: false, metadataHold: false, metadataPending: [], calls: [], queue: () => queue };
      window.Capacitor = {
        PluginHeaders: [{ name: 'LintinLibrary', methods: [
          ...['capabilities','playerState','queueState','queueMetadata','queueCommand','clearQueue','reorderQueue','saveQueueAsList','playEpisode','removeListener'].map(name => ({ name, rtype: 'promise' })),
          { name: 'addListener', rtype: 'callback' },
        ] }],
        nativeCallback: (_plugin, _method, options, callback) => { const id = String(++counter); listeners.set(id, { event: options.eventName, callback }); return id; },
        nativePromise: async (_plugin, method, options) => {
          window.queueSurfaceTest.calls.push({ method, options });
          if (method === 'removeListener') { listeners.delete(options.callbackId); return {}; }
          if (method === 'capabilities') return { schemaVersion: 1, capabilities: ['player.snapshot.session-sequence.v1','player.settings.v1','queue.episode-list-save.v1'] };
          if (method === 'playerState') return { state: { ...player, sequence: ++player.sequence } };
          if (method === 'queueState') { if (window.queueSurfaceTest.fail) throw Error('Fixture refresh failed'); return { queue }; }
          if (method === 'queueMetadata') {
            if (window.queueSurfaceTest.metadataFail) throw Error('Fixture metadata failed');
            const snapshot = { schemaVersion: 1, queue: { ...queue, episodeIDs: [...queue.episodeIDs] }, episodes: queue.episodeIDs.map(id => ({ ...episodes.find(e => e.id === id) })) };
            if (window.queueSurfaceTest.metadataHold) return new Promise(resolve => window.queueSurfaceTest.metadataPending.push(() => resolve(snapshot)));
            return snapshot;
          }
          if (window.queueSurfaceTest.fail) throw Error('Fixture native write failed');
          if (method === 'saveQueueAsList') return { schemaVersion: 1, list: { id: 1, name: options.name, episodeIDs: queue.episodeIDs } };
          if (method === 'reorderQueue') queue = { ...queue, revision: queue.revision + 1, episodeIDs: [queue.currentEpisodeID, ...options.episodeIDs] };
          else if (method === 'clearQueue') queue = { ...queue, revision: queue.revision + 1, episodeIDs: [queue.currentEpisodeID] };
          else if (method === 'queueCommand' && options.action === 'remove') {
            const ids = queue.episodeIDs.filter(id => id !== options.episodeID);
            queue = { revision: queue.revision + 1, episodeIDs: ids, currentEpisodeID: queue.currentEpisodeID === options.episodeID ? ids[0] ?? null : queue.currentEpisodeID };
          } else if (method === 'playEpisode') {
            queue = { ...queue, revision: queue.revision + 1, currentEpisodeID: options.episodeID };
            const episode = episodes.find(e => e.id === options.episodeID);
            player = { ...player, sequence: player.sequence + 1, episodeID: episode.id, title: episode.title, status: 'playing', position: options.startAt ?? 0, duration: episode.durationSeconds };
            emit('playerStateChanged', player); emit('queueChanged', queue); return { state: player };
          } else throw Error(`Unexpected ${method}`);
          emit('queueChanged', queue); return { queue };
        },
      };
    }, episodes);
    try {
      await page.goto('http://127.0.0.1:5174/tests/fixtures/shared-queue.html#/dashboard/episodes');
      await page.locator('.compact-player-queue').click(); await page.waitForTimeout(600); await page.evaluate(() => document.fonts.ready);
      await page.mouse.move(1, 1);
      const queue = await page.evaluate(`(${measure})()`);
      await page.locator('.queue-now-card').click(); await page.waitForTimeout(600);
      await page.mouse.move(1, 1);
      const control = await page.evaluate(`(${measure})()`);
      let maxDelta = 0;
      for (const [mode, actual] of Object.entries({ queue, control })) {
        const expected = baseline.find(row => row.width === width)[mode];
        assert.equal(actual.nodes.length, expected.nodes.length, `${mode} node count`);
        for (let i = 0; i < actual.nodes.length; i++) {
          const a = actual.nodes[i], b = expected.nodes[i];
          assert.equal(a.tag, b.tag); assert.deepEqual(a.style, b.style, `${width} ${mode} ${i} ${a.cls}`);
          for (let k = 0; k < 4; k++) { maxDelta = Math.max(maxDelta, Math.abs(a.rect[k] - b.rect[k])); assert.ok(Math.abs(a.rect[k] - b.rect[k]) < 0.6, `${width} ${mode} ${i} rect ${k}: ${a.rect[k]} != ${b.rect[k]}`); }
        }
      }
      await page.screenshot({ path: new URL(`${width}-control.png`, out).pathname });
      await page.keyboard.press('Escape'); await page.locator('.library-episode-control-dialog').waitFor({ state: 'detached' });
      assert.equal(await page.locator('.queue-drawer').count(), 1);
      assert.equal(await page.locator('.queue-now-card').evaluate(el => el === document.activeElement), true);
      const firstID = episodes[1].id;
      await page.locator(`[data-queue-episode="${firstID}"] .queue-episode-button`).click();
      await page.getByRole('button', { name: '移至队尾', exact: true }).click();
      await page.waitForFunction(id => window.queueSurfaceTest.queue().episodeIDs.at(-1) === id, firstID);
      await page.locator('.library-episode-control-dialog').waitFor({ state: 'detached' });
      const handles = page.locator('.queue-drag-handle');
      const dragID = await page.locator('[data-queue-episode]').first().getAttribute('data-queue-episode');
      const from = await handles.nth(0).boundingBox(), to = await handles.nth(1).boundingBox();
      assert.ok(from && to);
      await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
      await page.mouse.down();
      await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 12 });
      await page.waitForTimeout(120); await page.mouse.up();
      await page.waitForFunction(id => window.queueSurfaceTest.queue().episodeIDs[2] === Number(id), dragID);
      const inputDragID = await page.locator('[data-queue-episode]').first().getAttribute('data-queue-episode');
      if (width <= 768) {
        const start = await handles.nth(0).boundingBox(), end = await handles.nth(1).boundingBox();
        await page.evaluate(async ({ start, end }) => {
          const x = start.x + start.width / 2, y = start.y + start.height / 2;
          const target = document.elementFromPoint(x, y);
          const send = (type, atY) => {
            const touch = new Touch({ identifier: 77, target, clientX: x, clientY: atY, pageX: x, pageY: atY, screenX: x, screenY: atY });
            target.dispatchEvent(new TouchEvent(type, { bubbles: true, cancelable: true,
              touches: type === 'touchend' ? [] : [touch], targetTouches: type === 'touchend' ? [] : [touch], changedTouches: [touch] }));
          };
          send('touchstart', y); await new Promise(r => setTimeout(r, 230));
          for (let i = 1; i <= 10; i++) { send('touchmove', y + (end.y + end.height / 2 - y) * i / 10); await new Promise(r => setTimeout(r, 25)); }
          send('touchend', end.y + end.height / 2);
        }, { start, end });
      } else {
        await handles.first().focus(); await page.keyboard.press('Space'); await page.waitForTimeout(100);
        await page.keyboard.press('ArrowDown'); await page.waitForTimeout(100); await page.keyboard.press('Space');
      }
      await page.waitForFunction(id => window.queueSurfaceTest.queue().episodeIDs[2] === Number(id), inputDragID);
      // dnd-kit retains its document click blocker for 50ms after touch release.
      await page.waitForTimeout(80);
      const removeID = await page.locator('[data-queue-episode]').first().getAttribute('data-queue-episode');
      await page.locator(`[data-queue-episode="${removeID}"] .queue-episode-button`).click();
      await page.evaluate(() => { window.queueSurfaceTest.fail = true; });
      await page.getByRole('button', { name: '移出队列', exact: true }).click();
      await page.locator('.library-episode-control-error').waitFor();
      assert.equal(await page.locator('[data-queue-episode]').count(), episodes.length - 1);
      await page.evaluate(() => { window.queueSurfaceTest.fail = false; });
      await page.getByRole('button', { name: '移出队列', exact: true }).click();
      await page.locator('.library-episode-control-dialog').waitFor({ state: 'detached' });
      assert.equal(await page.locator('[data-queue-episode]').count(), episodes.length - 2);
      await page.evaluate(() => { window.queueSurfaceTest.fail = true; });
      await page.getByRole('button', { name: '清空队列', exact: true }).click();
      await page.waitForFunction(() => document.querySelector('.queue-action-status').textContent.includes('无法清空'));
      assert.equal(await page.locator('[data-queue-episode]').count(), episodes.length - 2);
      await page.evaluate(() => { window.queueSurfaceTest.fail = false; });
      page.once('dialog', dialog => dialog.accept('Native saved queue'));
      await page.getByRole('button', { name: '保存为列表', exact: true }).click();
      await page.waitForFunction(() => window.queueSurfaceTest.calls.some(c => c.method === 'saveQueueAsList' && c.options.name === 'Native saved queue'));
      await page.getByRole('button', { name: '刷新队列', exact: true }).click();
      await page.evaluate(() => { window.queueSurfaceTest.metadataFail = true; });
      await page.getByRole('button', { name: '刷新队列', exact: true }).click();
      await page.waitForFunction(() => document.querySelector('.queue-action-status').textContent.includes('Fixture metadata failed'));
      assert.equal(await page.locator('[data-queue-episode]').count(), episodes.length - 2, 'metadata failure keeps known rows painted');
      await page.evaluate(() => { window.queueSurfaceTest.metadataFail = false; window.queueSurfaceTest.metadataHold = true; });
      await page.getByRole('button', { name: '刷新队列', exact: true }).click();
      await page.waitForFunction(() => window.queueSurfaceTest.metadataPending.length > 0);
      await page.evaluate(() => { window.queueSurfaceTest.metadataHold = false; });
      const playID = await page.locator('[data-queue-episode]').first().getAttribute('data-queue-episode');
      await page.locator(`[data-queue-episode="${playID}"] .queue-episode-button`).click();
      await page.getByRole('button', { name: '立即播放', exact: true }).click();
      await page.locator('.queue-drawer').waitFor({ state: 'detached' });
      await page.locator('.library-episode-control-dialog').waitFor({ state: 'detached' });
      await page.waitForFunction(id => window.queueSurfaceTest.calls.some(c => c.method === 'playEpisode' && c.options.episodeID === Number(id)), playID);
      await page.locator('.compact-player-queue').click();
      await page.evaluate(() => { window.queueFixtureEpisodes.find(e => e.id === window.queueSurfaceTest.queue().currentEpisodeID).title = 'Refreshed queue metadata'; });
      await page.getByRole('button', { name: '清空队列', exact: true }).click();
      await page.locator('.queue-empty').waitFor();
      await page.waitForFunction(() => document.querySelector('[data-testid=route]').dataset.metadataIds === String(window.queueSurfaceTest.queue().currentEpisodeID));
      await page.waitForFunction(() => document.querySelector('[data-testid=route]').dataset.metadataTitles === 'Refreshed queue metadata');
      await page.evaluate(() => { for (const resolve of window.queueSurfaceTest.metadataPending.splice(0)) resolve(); });
      await page.waitForTimeout(50);
      assert.equal(await page.getByTestId('route').getAttribute('data-metadata-ids'), String(await page.evaluate(() => window.queueSurfaceTest.queue().currentEpisodeID)), 'late metadata cannot restore removed members');
      assert.equal(await page.getByTestId('route').getAttribute('data-metadata-titles'), 'Refreshed queue metadata', 'late metadata cannot rewind retained member fields');
      assert.equal(await page.locator('.queue-now-card').count(), 1);
      assert.equal(await page.locator('audio,video,iframe').count(), 0);
      const motion = await page.evaluate(async () => {
        const drawer = document.querySelector('.queue-drawer'); const frames = []; document.querySelector('.queue-footer-close').click();
        const begin = performance.now(); while (performance.now() - begin < 550 && drawer.isConnected) {
          await new Promise(requestAnimationFrame); frames.push(getComputedStyle(drawer).transform);
        } return frames;
      });
      await page.locator('.queue-drawer').waitFor({ state: 'detached' });
      assert.ok(new Set(motion).size > 3, 'real intermediate exit frames');
      assert.ok(external.every(type => type === 'image')); assert.deepEqual(errors, []);
      results.push({ width, passed: true, maxDelta, queue, control, motion }); console.log('PASS', width);
    } catch (error) {
      results.push({ width, passed: false, error: String(error), errors }); console.error('FAIL', width, error);
      await page.screenshot({ path: new URL(`${width}-failed.png`, out).pathname });
    }
    writeFileSync(new URL('report.json', out), JSON.stringify(results, null, 2)); await context.close();
  }
} finally { await browser.close(); }
console.log(out.pathname); if (results.some(row => !row.passed)) process.exitCode = 1;
