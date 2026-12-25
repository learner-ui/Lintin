import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { chromium } from 'playwright';

// Isolated local URLs only; no attachment to the user Chrome or live API calls.
const out = new URL('../artifacts/' + new Date().toISOString().replaceAll(':', '-') + '-mobile-add-content/', import.meta.url);
mkdirSync(out, { recursive: true });
const results = [];
const browser = await chromium.launch({ channel: 'chrome', headless: true });
function nativeFixture() {
  window.CapacitorCustomPlatform = { name: 'ios' };
  window.importTest = { calls: [], fail: false, delay: 300, imported: false };
  const queue = { revision: 0, episodeIDs: [], currentEpisodeID: null };
  let listener = 0;
  window.Capacitor = {
    PluginHeaders: [
      { name: 'Keyboard', methods: [{ name: 'setAccessoryBarVisible', rtype: 'promise' }, { name: 'addListener', rtype: 'callback' }, { name: 'removeListener', rtype: 'promise' }] },
      { name: 'LintinLibrary', methods: [
        ...['capabilities', 'playerState', 'queueState', 'queueMetadata', 'listDownloads', 'listSubscriptions', 'listEpisodes', 'importFeed', 'removeListener'].map(name => ({ name, rtype: 'promise' })),
        { name: 'addListener', rtype: 'callback' },
      ] },
    ],
    nativeCallback: () => String(++listener),
    nativePromise: async (_, method, options) => {
      const test = window.importTest;
      test.calls.push({ method, options });
      if (method === 'setAccessoryBarVisible' || method === 'removeListener') return {};
      if (method === 'capabilities') return { schemaVersion: 1, capabilities: ['player.snapshot.session-sequence.v1', 'player.settings.v1', 'feed.explicit-import.v1'] };
      if (method === 'playerState') return { state: { schemaVersion: 1, sessionId: '11111111-1111-4111-8111-111111111111', sequence: 1, episodeID: null, title: null, status: 'idle', position: 0, duration: null, rate: 1, volume: 1, error: null } };
      if (method === 'queueState') return { queue };
      if (method === 'queueMetadata') return { schemaVersion: 1, queue, episodes: [] };
      if (method === 'listDownloads') return { revision: 0, downloads: [], downloadedBytes: 0 };
      if (method === 'listSubscriptions') return { subscriptions: test.imported ? [{ id: 7, title: '测试播客', feedURL: 'https://example.com/feed.xml', subscribed: false }] : [] };
      if (method === 'listEpisodes') return { episodes: test.imported ? [{ id: 8, title: 'RSS 导入结果', podcastTitle: '测试播客', podcastID: 7, positionSeconds: 0, remoteAudioUrl: 'https://example.com/audio.mp3', hasLocalAudio: false }] : [] };
      if (method === 'importFeed') {
        if (!options.confirmed) throw Error('confirmation required');
        await new Promise(resolve => setTimeout(resolve, test.delay));
        if (test.fail) throw Error('网络失败测试');
        test.imported = true;
        return { result: { schemaVersion: 1, requestID: options.requestID, podcastID: 7, episodeIDs: [8] } };
      }
      throw Error('Unexpected native method ' + method);
    },
  };
}

function geometry(selector) {
  const root = document.querySelector(selector), origin = root.getBoundingClientRect();
  // Next's CSS optimizer serializes some colors as lab(), Vite retains oklch().
  // Compare their rendered sRGB bytes, never drop a color assertion.
  const canvas = document.createElement('canvas'); canvas.width = canvas.height = 1;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const color = value => value.replace(/(?:rgba?|oklch|lab|color)\([^()]*\)/g, token => {
    ctx.clearRect(0, 0, 1, 1); ctx.fillStyle = token; ctx.fillRect(0, 0, 1, 1);
    return `rgba-bytes(${[...ctx.getImageData(0, 0, 1, 1).data].join(',')})`;
  });
  return [root, ...root.querySelectorAll('*')].map(node => {
    const rect = node.getBoundingClientRect(), style = getComputedStyle(node);
    return { tag: node.tagName, className: node.getAttribute('class'), x: rect.x - origin.x, y: rect.y - origin.y, width: rect.width, height: rect.height,
      display: style.display, boxSizing: style.boxSizing, font: style.fontFamily, fontSize: style.fontSize, lineHeight: style.lineHeight,
      padding: style.padding, gap: style.gap, border: color(style.border), radius: style.borderRadius, color: color(style.color), background: color(style.backgroundColor),
      transition: style.transition, animation: style.animation, transform: style.transform };
  });
}
async function compare(a, b, selector) {
  const snapshots = [];
  for (const page of [a, b]) {
    await page.bringToFront(); await page.mouse.move(0, 899); await page.waitForTimeout(240);
    snapshots.push(await page.evaluate(geometry, selector));
  }
  const [left, right] = snapshots;
  assert.equal(left.length, right.length, selector + ' nodes');
  let max = 0;
  left.forEach((node, index) => { for (const key of Object.keys(node)) {
    if (typeof node[key] === 'number') { const diff = Math.abs(node[key] - right[index][key]); max = Math.max(max, diff); assert.ok(diff < .6, `${selector} ${index}.${key}: ${node[key]} != ${right[index][key]}`); }
    else assert.equal(node[key], right[index][key], `${selector} ${index}.${key}`);
  } });
  return { nodes: left.length, max };
}

function observeTitle() {
  window.titleMotion = [];
  document.addEventListener('animationstart', event => {
    if (event.animationName !== 'add-page-title-in') return;
    const node = event.target, start = performance.now();
    const record = { frames: [], finished: false };
    window.titleMotion.push(record);
    const sample = () => {
      const c = getComputedStyle(node);
      record.frames.push({ ms: performance.now() - start, opacity: c.opacity, transform: c.transform });
      if (!record.finished && node.isConnected) requestAnimationFrame(sample);
    };
    sample();
    void Promise.all(node.getAnimations().map(a => a.finished.catch(() => {}))).then(() => {
      record.finished = true; sample();
    });
  });
}
async function open(page, url) {
  await page.goto(url); await page.locator('.add-content-input-row input').waitFor();
  await page.evaluate(() => document.fonts.ready);
  await page.waitForFunction(() => document.activeElement === document.querySelector('.add-content-input-row input'));
}
async function gridMotion(page) {
  await page.bringToFront();
  return page.evaluate(async () => {
    const node = document.querySelector('.add-page-grid');
    const positions = [];
    for (let i = 0; i < 5; i++) {
      positions.push(getComputedStyle(node).backgroundPosition);
      await new Promise(resolve => setTimeout(resolve, 40));
    }
    return { name: getComputedStyle(node).animationName, duration: getComputedStyle(node).animationDuration, positions };
  });
}
try {
  for (const width of [320, 390, 768, 1024, 1440]) {
    const context = await browser.newContext({ viewport: { width, height: 900 }, isMobile: width < 768, hasTouch: width <= 768 });
    const pages = await Promise.all([0, 1, 2].map(() => context.newPage()));
    const [oldWeb, newWeb, mobile] = pages, errors = [], writes = [], mobileHTTP = [];
    for (const page of pages) {
      await page.addInitScript(observeTitle);
      page.on('pageerror', error => errors.push(String(error)));
      await page.route('**/*', route => new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort());
      await page.route('**/api/**', route => {
        if (route.request().method() !== 'GET') writes.push(route.request().url());
        if (page === mobile) mobileHTTP.push(route.request().url());
        const path = new URL(route.request().url()).pathname;
        const body = path === '/api/search' ? { query: '播客 & test', episodes: [], podcasts: [], transcripts: [], counts: { episodes: 0, podcasts: 0, transcripts: 0 } }
          : path === '/api/apple/content-search' ? { podcasts: [], episodes: [], errors: [] } : [];
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
      });
    }
    await mobile.addInitScript(nativeFixture);
    try {
      const urls = ['http://127.0.0.1:3420/dashboard/new','http://127.0.0.1:3419/dashboard/new','http://127.0.0.1:4173/#/dashboard/new'];
      for (let i = 0; i < pages.length; i++) { await pages[i].bringToFront(); await open(pages[i], urls[i]); }
      for (const page of pages) assert.equal(await page.locator('.add-submit-button').isDisabled(), true);
      const comparisons = { web: await compare(oldWeb, newWeb, '.add-page'), mobile: await compare(newWeb, mobile, '.add-page') };
      const roots = await Promise.all(pages.map(page => page.locator('.add-page').boundingBox()));
      for (const root of roots.slice(1)) for (const key of Object.keys(root)) assert.ok(Math.abs(root[key] - roots[0][key]) < .6, 'page absolute ' + key);
      const safeArea = [];
      const originalTop = (await mobile.locator('.topbar.dashboard-topbar').boundingBox()).y;
      for (const inset of [54, 62]) {
        await mobile.evaluate(value => document.documentElement.style.setProperty('--app-safe-top', value + 'px'), inset);
        const top = (await mobile.locator('.topbar.dashboard-topbar').boundingBox()).y;
        assert.ok(Math.abs(top - originalTop - inset) < .6, 'Add sticky origin must count Native safe-top exactly once');
        safeArea.push({ inset, top, originalTop });
      }
      await mobile.evaluate(() => document.documentElement.style.removeProperty('--app-safe-top'));
      const motion = [];
      for (const page of pages) {
        const grid = await gridMotion(page);
        assert.equal(grid.name, 'add-page-grid-drift'); assert.equal(grid.duration, '1.667s');
        assert.ok(new Set(grid.positions).size > 1, 'grid must actually move');
        await page.waitForFunction(() => window.titleMotion.some(r => r.finished));
        const title = await page.evaluate(() => window.titleMotion[0]);
        assert.ok(title.frames.length >= 2); assert.equal(Number(title.frames.at(-1).opacity), 1);
        assert.ok(title.frames.some(frame => Number(frame.opacity) < 1));
        motion.push({ grid, title });
        await page.locator('.add-content-input-row input').fill('播客 & test');
        assert.equal(await page.locator('.add-submit-button').isEnabled(), true);
      }
      comparisons.webValid = await compare(oldWeb, newWeb, '.add-page');
      comparisons.mobileValid = await compare(newWeb, mobile, '.add-page');
      await mobile.locator('.add-content-input-row input').press('Enter');
      await mobile.getByRole('status').filter({ hasText: '本机目录搜索尚未接入' }).waitFor();
      assert.ok(mobile.url().endsWith('/dashboard/new'));
      assert.equal(await mobile.evaluate(() => window.importTest.calls.filter(c => c.method === 'importFeed').length), 0);
      for (const page of [oldWeb, newWeb]) {
        await page.locator('.add-content-input-row input').press('Enter');
        await page.waitForURL('**/dashboard/search?*');
        assert.equal(new URL(page.url()).searchParams.get('q'), '播客 & test');
        assert.equal(new URL(page.url()).searchParams.get('tab'), 'episodes');
      }
      await mobile.locator('.home-search-import').click();
      await mobile.locator('.content-import-page').waitFor();
      await mobile.getByRole('button', { name: '返回', exact: true }).click();
      await mobile.locator('.home-search-upload').click();
      await mobile.locator('.upload-page').waitFor();
      await mobile.getByRole('button', { name: '返回', exact: true }).click();
      await mobile.locator('.add-content-input-row input').waitFor();
      // Hash query belongs to React Router, not window.location.search.
      const query = '?tab=import&url=' + encodeURIComponent('https://example.com/feed.xml');
      for (let i = 0; i < pages.length; i++) await open(pages[i], urls[i] + query);
      for (const page of pages) {
        await page.getByRole('heading', { name: '通过 URL 导入', exact: true }).waitFor();
        assert.equal(await page.locator('.add-content-input-row input').inputValue(), 'https://example.com/feed.xml');
      }
      comparisons.webImport = await compare(oldWeb, newWeb, '.add-page');
      comparisons.mobileImport = await compare(newWeb, mobile, '.add-page');
      await mobile.locator('.add-content-input-row input').press('Enter');
      await mobile.locator('.import-flow-dialog.is-visibility').waitFor();
      await mobile.keyboard.press('Escape');
      await mobile.locator('.import-flow-root').waitFor({state:'detached'});
      await mobile.waitForFunction(() => document.activeElement === document.querySelector('.add-content-input-row input'));
      assert.equal(await mobile.locator('.add-content-input-row input').inputValue(), 'https://example.com/feed.xml');
      await mobile.locator('.add-content-input-row input').press('Enter');
      await mobile.locator('.import-flow-primary').click();
      assert.equal(await mobile.evaluate(() => window.importTest.calls.filter(c => c.method === 'importFeed').length), 0);
      await mobile.getByRole('button', { name: '公开导入', exact: true }).click();
      await mobile.locator('.import-flow-dialog.is-success').waitFor();
      const calls = await mobile.evaluate(() => window.importTest.calls.filter(c => c.method === 'importFeed'));
      assert.equal(calls.length,1); assert.equal(calls[0].options.confirmed,true);
      await mobile.getByRole('link', { name: '查看导入', exact: true }).click();
      await mobile.locator('.library-episode-row').waitFor();
      assert.equal(await mobile.getByRole('link',{name:'通过 RSS 添加播客',exact:true}).count(),0);
      await mobile.getByRole('link',{name:'添加内容',exact:true}).click();
      await mobile.getByRole('heading',{name:'搜索播客与节目',exact:true}).waitFor();
      await mobile.screenshot({path:new URL(width+'-mobile-add.png',out).pathname});
      for (let i=0;i<pages.length;i++) {
        await pages[i].emulateMedia({reducedMotion:'reduce'}); await open(pages[i],urls[i]);
        assert.equal(await pages[i].locator('.add-page-grid').evaluate(n=>getComputedStyle(n).animationName),'none');
        assert.ok(await pages[i].locator('.add-page-workbench-title').evaluate(n=>parseFloat(getComputedStyle(n).animationDuration)<.001));
      }
      assert.deepEqual(writes,[]); assert.deepEqual(mobileHTTP,[]); assert.deepEqual(errors,[]);
      results.push({width,passed:true,comparisons,roots,motion,safeArea,confirmedImportID:calls[0].options.requestID});
      console.log('PASS',width);
    } catch(error) { results.push({width,passed:false,error:String(error)});console.error('FAIL',width,error); }
    await context.close();
    writeFileSync(new URL('report.json',out),JSON.stringify({fixtureBridge:true,results},null,2));
  }
} finally {await browser.close();}
console.log(out.pathname);
if(results.some(r=>!r.passed))process.exitCode=1;
