// Archived 2026-09-30: content management was explicitly removed by the user.
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { chromium } from 'playwright';
import { nativeFixture } from '../mobile-episode-fixture.mjs';
import { openContentManagement, closeContentManagement } from './mobile-content-navigation.mjs';

const out = new URL('../../artifacts/' + new Date().toISOString().replaceAll(':', '-') + '-mobile-content-management/', import.meta.url);
mkdirSync(out, { recursive: true });
const browser = await chromium.launch({ channel: 'chrome', headless: true });
const results = [];
try {
  for (const width of [320,390,768,1024,1440]) {
    const context = await browser.newContext({ viewport: { width, height: 900 }, isMobile: width < 768, hasTouch: width <= 768 });
    const page = await context.newPage(); const errors = [];
    page.on('pageerror', error => errors.push(String(error)));
    page.setDefaultTimeout(15000);
    await page.route('**/*', route => new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort());
    await nativeFixture(page, { id: 7, title: '音频删除与恢复验证节目' });
    await page.addInitScript(() => {
      const original = window.Capacitor.nativePromise;
      const test = window.contentTest = { status: 'available', readFail: false, removeFail: false, calls: [], delay: 30,
        origin: 'imported', download: 'STREAM_ONLY', revision: 0 };
      const header = window.Capacitor.PluginHeaders.find(item => item.name === 'LintinLibrary');
      header.methods.push(...['importedAudioState','removeImportedAudio','startDownload','cancelDownload','removeDownload'].map(name => ({ name, rtype: 'promise' })));
      window.Capacitor.nativePromise = async (plugin, method, options) => {
        if (['listDownloads','startDownload','cancelDownload','removeDownload'].includes(method)) {
          test.calls.push({ method, options });
          if (method !== 'listDownloads') {
            if (options.confirmed !== true) throw Error('Missing explicit confirmation');
            test.download = method === 'startDownload' ? 'DOWNLOADING' : 'STREAM_ONLY'; test.revision++;
          }
          const bytes = test.download === 'DOWNLOADED' ? 4096 : test.download === 'DOWNLOADING' ? 1024 : 0;
          return { revision: test.revision, downloadedBytes: test.download === 'DOWNLOADED' ? bytes : 0,
            downloads: test.download === 'STREAM_ONLY' ? [] : [{ episodeID: 7, attempt: '00000000-0000-4000-8000-000000000007',
              state: test.download, receivedBytes: bytes, expectedBytes: 4096, errorCode: null }] };
        }
        if (method === 'importedAudioState') {
          test.calls.push({ method, options });
          if (test.readFail) throw Error('读取音频失败测试');
          return { schemaVersion: 1, episodeID: options.episodeID, status: test.status, ...(test.status === 'available' ? { bytes: 2048 } : {}) };
        }
        if (method === 'removeImportedAudio') {
          test.calls.push({ method, options }); test.status = 'removalPending';
          await new Promise(resolve => setTimeout(resolve, test.delay));
          if (test.removeFail) throw Error('删除未完成测试');
          test.status = 'removed'; return { schemaVersion: 1, episodeID: options.episodeID, removed: true };
        }
        const value = await original(plugin, method, options);
        if (method === 'getEpisode') Object.assign(value.episode, { audioOrigin: test.origin,
          remoteAudioUrl: test.origin === 'imported' ? null : 'https://example.com/audio.mp3',
          hasLocalAudio: test.origin === 'imported' ? test.status === 'available' : test.download === 'DOWNLOADED' });
        return value;
      };
    });
    try {
      await page.goto('http://127.0.0.1:5174/#/dashboard/episodes/7');
      await openContentManagement(page);
      const dialog = page.locator('.settings-info-dialog');
      assert.deepEqual(await dialog.locator('.settings-control-row > div > strong').allTextContents(), ['音频','逐字稿','AI 内容']);
      await dialog.getByText('本地导入 · 2 KB', { exact: true }).waitFor();
      await page.waitForTimeout(250);
      const geometry = await dialog.evaluate(element => { const r = element.getBoundingClientRect(), s = getComputedStyle(element); return { x:r.x, right:r.right, width:r.width, padding:s.padding, duration:s.animationDuration, scroll:element.scrollWidth, client:element.clientWidth, viewport:visualViewport.width }; });
      assert.ok(geometry.x >= -1 && geometry.right <= width + 1);
      assert.ok(geometry.scroll <= geometry.client + 1);
      assert.equal(geometry.padding, '24px'); assert.equal(geometry.duration, '0.2s');
      assert.ok(Math.abs(geometry.viewport-width)<1);
      await page.screenshot({ path: new URL(width+'-management.png', out).pathname });
      const calls = () => page.evaluate(() => window.contentTest.calls.filter(c => c.method === 'removeImportedAudio'));
      await dialog.getByRole('button', { name: '删除本地音频', exact: true }).click();
      await page.getByRole('alertdialog').getByText(/没有在线备用来源/).waitFor();
      await page.getByRole('button', { name: '取消', exact: true }).click();
      assert.equal((await calls()).length, 0);
      assert.equal(await dialog.getByRole('button', { name: '删除本地音频', exact: true }).evaluate(e => document.activeElement === e), true);
      await closeContentManagement(page);
      assert.equal(await page.locator('.episode-actions .more-button').evaluate(e => document.activeElement === e), true);
      await page.evaluate(() => { window.contentTest.readFail = true; });
      await openContentManagement(page);
      await dialog.getByRole('alert').filter({ hasText: '读取音频失败测试' }).waitFor();
      assert.equal(await dialog.getByRole('button', { name: '删除本地音频', exact: true }).count(), 0);
      await page.evaluate(() => { window.contentTest.readFail = false; });
      await dialog.getByRole('button', { name: '重试读取音频', exact: true }).click();
      await dialog.getByRole('button', { name: '删除本地音频', exact: true }).click();
      await page.evaluate(() => { window.contentTest.removeFail = true; });
      await page.getByRole('button', { name: '停止播放并删除', exact: true }).click();
      await page.getByRole('alertdialog').getByRole('alert').filter({ hasText: '删除未完成测试' }).waitFor();
      await page.getByRole('button', { name: '取消', exact: true }).click();
      await dialog.getByText(/删除尚未完成/).waitFor();
      await page.evaluate(() => { window.contentTest.removeFail = false; window.contentTest.delay = 800; });
      await dialog.getByRole('button', { name: '重试音频删除', exact: true }).click();
      await page.getByRole('button', { name: '停止播放并删除', exact: true }).dblclick();
      assert.equal(await page.getByRole('button', { name: '取消', exact: true }).isDisabled(), true);
      await page.keyboard.press('Escape');
      assert.equal(await page.getByRole('alertdialog').count(), 1);
      assert.equal(await dialog.getAttribute('data-state'), 'open', 'nested cancel must not dismiss the management dialog');
      await page.getByRole('alertdialog').waitFor({ state:'detached' });
      await dialog.getByText('本地音频已删除，无在线备用来源', {exact:true}).waitFor();
      assert.equal((await calls()).length, 2);
      assert.ok((await calls()).every(c => c.options.confirmedUniqueSourceRemoval === true && c.options.episodeID === 7));
      await closeContentManagement(page);
      await page.waitForFunction(() => document.querySelector('.episode-actions .play-button')?.disabled);
      // Already authorized deletion can finish after navigation, without restoring the dialog.
      await page.evaluate(() => { window.contentTest.status = 'available'; });
      await openContentManagement(page);
      await dialog.getByRole('button', { name: '删除本地音频', exact:true }).click();
      await page.getByRole('button', { name:'停止播放并删除', exact:true }).click();
      await page.evaluate(() => { location.hash = '/dashboard/episodes/8'; });
      await page.waitForFunction(() => window.contentTest.status === 'removed');
      assert.equal(await dialog.count(), 0);
      assert.equal(await page.getByRole('alertdialog').count(), 0);
      assert.equal(await page.evaluate(() => document.body.style.overflow), '');
      assert.equal((await calls()).length, 3);
      assert.equal(await page.evaluate(() => window.episodeTest.calls.filter(c => ['playEpisode','playerCommand','start'].includes(c.method)).length), 0);
      await openContentManagement(page);
      await page.emulateMedia({ reducedMotion:'reduce' });
      assert.equal(await dialog.evaluate(e => getComputedStyle(e).animationDuration), '1e-05s');
      await closeContentManagement(page);
      await page.evaluate(() => { window.contentTest.origin='rss'; location.hash='/dashboard/episodes/7'; });
      await page.locator('.episode-hero h1').filter({hasText:'音频删除与恢复验证节目'}).waitFor();
      await openContentManagement(page);
      await dialog.getByRole('button',{name:'下载音频',exact:true}).click();
      await dialog.getByRole('button',{name:'取消下载',exact:true}).click();
      await page.getByRole('button',{name:'取消',exact:true}).click();
      assert.equal(await page.evaluate(()=>window.contentTest.calls.filter(c=>c.method==='cancelDownload').length),0);
      await dialog.getByRole('button',{name:'取消下载',exact:true}).click();
      await page.getByRole('button',{name:'确认取消下载',exact:true}).click();
      await page.getByRole('alertdialog').waitFor({state:'detached'});
      await dialog.getByText('未下载',{exact:true}).waitFor();
      await closeContentManagement(page);
      await page.evaluate(()=>{window.contentTest.download='DOWNLOADED';window.contentTest.revision++;});
      await openContentManagement(page);
      await dialog.getByText('已下载 · 4 KB',{exact:true}).waitFor();
      await dialog.getByRole('button',{name:'删除下载',exact:true}).click();
      await page.getByRole('button',{name:'停止播放并删除',exact:true}).click();
      await page.getByRole('alertdialog').waitFor({state:'detached'});
      await dialog.getByText('未下载',{exact:true}).waitFor();
      assert.equal(await page.evaluate(()=>window.contentTest.calls.filter(c=>c.method==='removeDownload').length),1);
      await closeContentManagement(page);
      assert.deepEqual(errors, []);
      results.push({ width, passed:true, geometry, cancelledWithoutMutation:true, pendingVisible:true, retriesExplicit:true, lateReplyDiscarded:true });
    } catch (error) {
      const state = await page.evaluate(() => ({ hash:location.hash,
        dialogs:[...document.querySelectorAll('dialog[open]')].map(e=>({role:e.getAttribute('role'),state:e.getAttribute('data-state'),text:e.textContent})),
        status:window.contentTest.status,calls:window.contentTest.calls }));
      results.push({ width, passed:false, error:String(error), stack:error.stack, errors, state });
      await page.screenshot({ path:new URL(width+'-failed.png',out).pathname });
      console.error(width,error.stack);
    } finally {
      writeFileSync(new URL('report.json',out),JSON.stringify(results,null,2));
      console.log(`${results.at(-1)?.passed ? 'PASS':'FAIL'} ${width}`); await context.close();
    }
  }
} finally { await browser.close(); }
console.log(out.pathname);
if (results.some(result => !result.passed)) process.exitCode=1;
