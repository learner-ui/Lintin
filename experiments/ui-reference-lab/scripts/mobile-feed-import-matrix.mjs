import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { chromium } from 'playwright';

const out = new URL('../artifacts/' + new Date().toISOString().replaceAll(':', '-') + '-mobile-feed-import/', import.meta.url);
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
      { name: 'Keyboard', methods: [{ name: 'setAccessoryBarVisible', rtype: 'promise' }] },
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

function observeMotion() {
  window.importMotion = [];
  const seen = new WeakSet();
  new MutationObserver(() => {
    for (const node of document.querySelectorAll('.import-flow-dialog')) {
      if (seen.has(node)) continue;
      seen.add(node);
      const start = performance.now(), style = getComputedStyle(node);
      const record = { className: node.className, duration: style.animationDuration, name: style.animationName, frames: [], finished: false };
      window.importMotion.push(record);
      const sample = () => {
        const style = getComputedStyle(node);
        record.frames.push({ ms: performance.now() - start, opacity: Number(style.opacity), transform: style.transform });
        if (node.isConnected && performance.now() - start < 260) requestAnimationFrame(sample);
      };
      sample();
      void Promise.all(node.getAnimations().map(animation => animation.finished.catch(() => {}))).then(() => {
        const final = getComputedStyle(node);
        record.frames.push({ ms: performance.now() - start, opacity: Number(final.opacity), transform: final.transform });
        record.finished = true;
      });
    }
  }).observe(document, { subtree: true, childList: true });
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
async function review(page, url = 'https://example.com/feed.xml') {
  await page.getByRole('textbox', { name: '导入 URL', exact: true }).fill(url);
  await page.getByRole('button', { name: '检查导入', exact: true }).click();
  await page.locator('.import-flow-dialog.is-visibility').waitFor();
}
async function confirm(page) {
  await page.locator('.import-flow-dialog.is-visibility .import-flow-primary').click();
  await page.getByRole('alertdialog').waitFor();
}
// Only documented capability copy differs. Substitute identical text in the isolated Web
// reference for geometry comparison; original old/new Web comparison runs first, unmodified.
async function capabilityCopy(web, mobile, selector) {
  const nodes = await mobile.locator(selector).evaluateAll(nodes => nodes.map(n => n.textContent));
  await web.locator(selector).evaluateAll((nodes, values) => nodes.forEach((n, i) => { n.textContent = values[i]; }), nodes);
}
try {
  for (const width of [320, 390, 768, 1024, 1440]) {
    const context = await browser.newContext({ viewport: { width, height: 900 }, isMobile: width < 768, hasTouch: width <= 768 });
    const pages = await Promise.all([0, 1, 2].map(() => context.newPage()));
    const [oldWeb, newWeb, mobile] = pages;
    const errors = [], writes = [];
    for (const page of pages) {
      await page.addInitScript(observeMotion);
      page.on('pageerror', error => errors.push(String(error)));
      await page.route('**/*', route => new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort());
      await page.route('**/api/**', route => {
        if (route.request().method() !== 'GET') writes.push(route.request().url());
        const path = new URL(route.request().url()).pathname;
        const body = path === '/api/podcasts/import' ? { job_id: 'fixture', status: 'RUNNING' }
          : path === '/api/jobs/fixture' ? { job_id: 'fixture', status: 'SUCCEEDED', result_podcast_id: 7 } : [];
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
      });
    }
    await mobile.addInitScript(nativeFixture);
    try {
      await oldWeb.goto('http://127.0.0.1:3420/dashboard/import');
      await newWeb.goto('http://127.0.0.1:3419/dashboard/import');
      await mobile.goto('http://127.0.0.1:4173/#/dashboard/import');
      await Promise.all(pages.map(async page => { await page.locator('.content-import-page').waitFor(); await page.evaluate(() => document.fonts.ready); }));
      const comparisons = { webPage: await compare(oldWeb, newWeb, '.content-import-page') };
      await capabilityCopy(newWeb, mobile, '.content-import-heading > p, .content-import-card-heading p, .content-import-opml p');
      comparisons.mobilePage = await compare(newWeb, mobile, '.content-import-page');
      await mobile.getByRole('button', { name: '选择 OPML', exact: true }).click();
      await mobile.locator('.action-notice').filter({ hasText: '尚未接入' }).waitFor();
      for (const page of pages) { await page.bringToFront(); await review(page); }
      comparisons.webVisibility = await compare(oldWeb, newWeb, '.import-flow-root');
      await capabilityCopy(newWeb, mobile, '.import-visibility-options button:first-child span');
      comparisons.mobileVisibility = await compare(newWeb, mobile, '.import-flow-root');
      assert.equal(writes.length, 0);
      assert.equal(await mobile.evaluate(() => window.importTest.calls.filter(c => c.method === 'importFeed').length), 0);
      for (const page of pages) { await page.bringToFront(); await confirm(page); }
      // Underlay's only text difference was already made equal in the isolated new Web.
      comparisons.mobileConfirm = await compare(newWeb, mobile, '.import-flow-root');
      comparisons.webConfirm = await compare(oldWeb, newWeb, '.is-confirm');
      const motion = [];
      for (const page of pages) {
        await page.bringToFront();
        await page.waitForFunction(() => window.importMotion.length >= 2 && window.importMotion.slice(0, 2).every(record => record.finished), null, { timeout: 5000 })
          .catch(async error => { console.error('MOTION_STATE', page.url(), await page.evaluate(() => window.importMotion)); throw error; });
        motion.push(await page.evaluate(() => window.importMotion.slice(0, 2)));
      }
      for (const dialogs of motion) for (const record of dialogs) {
        assert.equal(record.name, 'import-flow-enter'); assert.equal(record.duration, '0.2s');
        assert.ok(record.frames.length >= 2); assert.ok(record.frames[0].opacity < 1);
        assert.equal(record.frames.at(-1).opacity, 1);
        assert.notEqual(record.frames[0].transform, record.frames.at(-1).transform);
      }
      await mobile.getByRole('alertdialog').getByRole('button', { name: '取消', exact: true }).click();
      await mobile.getByRole('alertdialog').waitFor({ state: 'detached' });
      assert.equal(await mobile.locator('.import-flow-primary').evaluate(n => n === document.activeElement), true);
      await mobile.getByRole('radio', { name: '私有：只有你可以访问', exact: true }).click();
      await confirm(mobile);
      await mobile.evaluate(() => { window.importTest.fail = true; window.importTest.delay = 650; });
      await mobile.getByRole('button', { name: '私有导入', exact: true }).evaluate(n => { n.click(); n.click(); });
      await mobile.locator('.import-flow-dialog.is-progress').waitFor();
      await mobile.keyboard.press('Escape'); assert.equal(await mobile.locator('.import-flow-root').count(), 1);
      await mobile.locator('.import-flow-dialog.is-failed').waitFor();
      await mobile.evaluate(() => { window.importTest.fail = false; });
      await mobile.getByRole('button', { name: '重试', exact: true }).click();
      await mobile.locator('.import-flow-dialog.is-success').waitFor();
      const calls = await mobile.evaluate(() => window.importTest.calls.filter(c => c.method === 'importFeed'));
      assert.equal(calls.length, 2); assert.deepEqual(calls[0].options, calls[1].options);
      assert.equal(calls[0].options.visibility, 'private'); assert.equal(calls[0].options.limit, 20);
      assert.equal(calls[0].options.confirmed, true);
      await Promise.all([oldWeb, newWeb].map(page => page.getByRole('button', { name: '公开导入', exact: true }).click()));
      await Promise.all([oldWeb, newWeb].map(page => page.locator('.import-flow-dialog.is-success').waitFor()));
      comparisons.webSuccess = await compare(oldWeb, newWeb, '.import-flow-dialog.is-success');
      await capabilityCopy(newWeb, mobile, '.is-success .import-flow-primary');
      comparisons.mobileSuccess = await compare(newWeb, mobile, '.import-flow-dialog.is-success');
      await mobile.screenshot({ path: new URL(`${width}-success.png`, out).pathname });
      await mobile.getByRole('link', { name: '查看导入', exact: true }).click();
      await mobile.locator('.library-episode-row').waitFor();
      assert.equal(await mobile.evaluate(() => window.importTest.calls.filter(c => ['addFeed', 'refreshFeed', 'refreshSubscriptions'].includes(c.method)).length), 0,
        'an explicit import never follows or refreshes the feed');
      assert.match(mobile.url(), /view=imports/);
      await mobile.getByRole('link', { name: '添加内容', exact: true }).click();
      await mobile.locator('.home-search-import').click();
      await review(mobile, 'https://youtu.be/test'); await confirm(mobile);
      await mobile.getByRole('button', { name: '公开导入', exact: true }).click();
      await mobile.locator('.action-notice').filter({ hasText: '此来源尚未接入' }).waitFor();
      assert.equal(await mobile.locator('.import-flow-root').count(), 0);
      assert.equal(await mobile.evaluate(() => window.importTest.calls.filter(c => c.method === 'importFeed').length), 2);
      await mobile.emulateMedia({ reducedMotion: 'reduce' });
      await review(mobile); assert.equal(await mobile.locator('.import-flow-dialog').evaluate(n => getComputedStyle(n).animationName), 'none');
      await mobile.keyboard.press('Escape'); await mobile.locator('.import-flow-root').waitFor({ state: 'detached' });
      await mobile.waitForFunction(() => document.activeElement === document.querySelector('.content-import-primary'), null, { timeout: 3000 });
      await newWeb.getByRole('button', { name: '关闭', exact: true }).click();
      await newWeb.locator('.import-flow-root').waitFor({ state: 'detached' });
      await newWeb.waitForFunction(() => document.activeElement === document.querySelector('.content-import-primary'), null, { timeout: 3000 });
      await mobile.emulateMedia({ reducedMotion: 'no-preference' });
      await review(mobile); await confirm(mobile);
      await mobile.evaluate(() => { window.importTest.delay = 800; });
      await mobile.getByRole('button', { name: '公开导入', exact: true }).click();
      await mobile.evaluate(() => { location.hash = '/dashboard/episodes'; });
      await mobile.waitForTimeout(1000); assert.equal(await mobile.locator('.import-flow-root').count(), 0);
      assert.deepEqual(errors, []);
      assert.equal(writes.length, 2, 'only two isolated Web fixture confirmations');
      results.push({ width, passed: true, comparisons, motion, confirmedRetryID: calls[0].options.requestID });
      console.log('PASS', width);
    } catch (error) { results.push({ width, passed: false, error: String(error) }); console.error('FAIL', width, error); }
    await context.close();
    writeFileSync(new URL('report.json', out), JSON.stringify({ fixtureBridge: true, capabilityTextNormalizedForGeometry: true, results }, null, 2));
  }
} finally { await browser.close(); }
console.log(out.pathname);
if (results.some(result => !result.passed)) process.exitCode = 1;
