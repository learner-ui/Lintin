import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { chromium } from 'playwright';
import { podcastDetailNativeData, podcastNativeFixture } from './mobile-podcast-detail-fixture.mjs';
import { compare, contextOptions, layerAnimations, MOBILE, settle, snapshot as snapshotRoot, startIsolatedWeb, WEB, widths } from './mobile-parity-helpers.mjs';

// Import page + OPML batch: Web page vs the formal iOS route with the same file and preview/import results. Web I/O is
// `/api` (import job + polling); iOS is native `previewFeed` / `importFeed`. The page, dialog and texts are identical
// (iOS imports YouTube too); the only platform difference is the hidden file input's accept list.
const folder = new URL('../artifacts/' + new Date().toISOString().replaceAll(':', '-') + '-mobile-opml-import/', import.meta.url);
mkdirSync(folder, { recursive: true });
const snapshot = page => snapshotRoot(page, '.content-import-page');
const server = startIsolatedWeb();
const OPML = `<?xml version="1.0" encoding="UTF-8"?><opml version="2.0"><head><title>订阅</title></head><body>
<outline text="科技"><outline type="rss" text="Alpha" title="Alpha 播客" xmlUrl="https://feeds.example.com/alpha.xml"/>
<outline type="rss" text="Beta" xmlUrl="https://feeds.example.com/beta.xml"/></outline>
<outline type="rss" text="Broken" xmlUrl="https://feeds.example.com/broken.xml"/>
<outline type="rss" text="Alpha again" xmlUrl="https://feeds.example.com/alpha.xml#dup"/></body></opml>`;
const PREVIEWS = { 'https://feeds.example.com/alpha.xml': 'Alpha 播客', 'https://feeds.example.com/beta.xml': 'Beta Weekly' };
const BROKEN = '无法读取订阅源测试';

async function installWeb(page, forbidden) {
  let jobs = 0;
  await page.route('**/api/**', async route => {
    const request = route.request(), path = new URL(request.url()).pathname;
    const json = (status, body) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (request.method() === 'POST' && path === '/api/podcasts/import-preview') {
      const { url } = request.postDataJSON();
      await new Promise(resolve => setTimeout(resolve, 60));
      return PREVIEWS[url] ? json(200, { title: PREVIEWS[url], image_url: null, url }) : json(400, { detail: BROKEN });
    }
    if (request.method() === 'POST' && path === '/api/podcasts/import') return json(200, { job_id: `job-${++jobs}` });
    if (request.method() === 'GET' && path.startsWith('/api/jobs/')) return json(200, { status: 'SUCCEEDED', result_podcast_id: 7 });
    forbidden.push(`${request.method()} ${path}`);
    return json(418, { detail: 'not in fixture' });
  });
}
async function installNative(page) {
  await podcastNativeFixture(page, podcastDetailNativeData());
  await page.addInitScript(({ previews, broken }) => {
    const original = window.Capacitor.nativePromise;
    const test = window.opmlTest = { calls: [] };
    window.Capacitor.nativePromise = async (plugin, method, options = {}) => {
      if (plugin !== 'LintinLibrary' || !['previewFeed', 'importFeed'].includes(method)) return original(plugin, method, options);
      test.calls.push({ method, options: structuredClone(options) });
      await new Promise(resolve => setTimeout(resolve, 60));
      if (method === 'previewFeed') {
        if (!previews[options.url]) throw Error(broken);
        return { title: previews[options.url], imageURL: null, url: options.url };
      }
      return { result: { schemaVersion: 1, requestID: options.requestID, podcastID: 7, episodeIDs: [1] } };
    };
  }, { previews: PREVIEWS, broken: BROKEN });
}

async function states(page, side) {
  const result = {}, animations = {};
  await page.locator('.content-import-page').waitFor();
  await page.evaluate(() => document.fonts.ready);
  await settle(page);
  result.page = await snapshot(page);
  await page.locator('.content-import-opml input[type=file]').setInputFiles({ name: 'subscriptions.opml', mimeType: 'text/xml', buffer: Buffer.from(OPML) });
  const dialog = page.locator('dialog.opml-dialog');
  await dialog.getByText('检查设置后，确认批量导入。', { exact: true }).waitFor();
  // Web's OPML dialog has no entrance animation (only the notification switch transition); both lists must stay equal.
  animations.dialog = await layerAnimations(page, 'dialog.opml-dialog');
  await settle(page);
  result.validated = await snapshot(page);
  await dialog.getByRole('button', { name: /编辑所选/ }).click();
  await dialog.getByRole('menu').waitFor();
  result.menu = await snapshot(page);
  await page.keyboard.press('Escape');
  await dialog.getByRole('menu').waitFor({ state: 'detached' });
  await dialog.getByRole('button', { name: '导入 2 个播客', exact: true }).click();
  await page.waitForFunction(() => document.querySelectorAll('dialog.opml-dialog .opml-status.is-success').length === 2);
  await dialog.getByRole('button', { name: '导入 0 个播客', exact: true }).waitFor();
  await settle(page);
  result.done = await snapshot(page);
  return { states: result, animations, side };
}

const browser = await chromium.launch({ channel: 'chrome', headless: true });
const report = { parity: [] };
try {
  await server.ready();
  for (const width of widths) {
    console.log('OPML import parity', width);
    const pages = {};
    for (const side of ['web', 'mobile']) {
      const context = await browser.newContext(contextOptions(width));
      await context.route('**/*', route => new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort());
      const page = await context.newPage(), errors = [], forbidden = [];
      page.on('pageerror', error => errors.push(String(error)));
      if (side === 'web') { await installWeb(page, forbidden); await page.goto(`${WEB}/dashboard/import`); }
      else { await installNative(page); await page.goto(`${MOBILE}/#/dashboard/import`); }
      pages[side] = { page, context, errors, forbidden };
    }
    // No text is copied between sides: iOS shows Web's own wording. iOS's picker does not know `.opml`, so it lists all files.
    await pages.mobile.page.locator('.content-import-page').waitFor();
    assert.equal(await pages.mobile.page.locator('.content-import-card-heading p').first().textContent(), '导入播客 RSS、YouTube 或小宇宙链接。');
    assert.equal(await pages.mobile.page.locator('.content-import-opml input[type=file]').getAttribute('accept'), null);
    for (const side of ['web', 'mobile']) Object.assign(pages[side], await states(pages[side].page, side));
    // Supported sources on iOS: the same YouTube, Xiaoyuzhou and RSS list as Web.
    const mobile = pages.mobile.page;
    await mobile.locator('dialog.opml-dialog').getByRole('button', { name: '关闭', exact: true }).first().click();
    await mobile.getByRole('button', { name: '显示支持的导入来源', exact: true }).click();
    const sources = await mobile.locator('.home-source-dialog-body').textContent();
    assert.match(sources, /YouTube/); assert.match(sources, /小宇宙/); assert.match(sources, /RSS/);
    const calls = await mobile.evaluate(() => window.opmlTest.calls);
    assert.deepEqual(calls.filter(call => call.method === 'previewFeed').map(call => call.options.url).sort(),
      ['https://feeds.example.com/alpha.xml', 'https://feeds.example.com/beta.xml', 'https://feeds.example.com/broken.xml']);
    const imports = calls.filter(call => call.method === 'importFeed').map(call => call.options);
    assert.deepEqual(imports.map(({ url, limit, visibility, confirmed }) => ({ url, limit, visibility, confirmed })), [
      { url: 'https://feeds.example.com/alpha.xml', limit: 20, visibility: 'public', confirmed: true },
      { url: 'https://feeds.example.com/beta.xml', limit: 20, visibility: 'public', confirmed: true }]);
    assert.ok(imports.every(item => /^[0-9A-F-]{36}$/.test(item.requestID)));
    await pages.web.page.waitForTimeout(3000); await mobile.waitForTimeout(3000); // Late errors.
    const comparisons = Object.keys(pages.web.states).map(state => compare(`${width}:${state}`, pages.web.states[state], pages.mobile.states[state]));
    await pages.web.page.screenshot({ path: new URL(`${width}-web.png`, folder).pathname });
    await mobile.screenshot({ path: new URL(`${width}-mobile.png`, folder).pathname });
    report.parity.push({ width, comparisons, animationsEqual: JSON.stringify(pages.web.animations) === JSON.stringify(pages.mobile.animations),
      animations: { web: pages.web.animations, mobile: pages.mobile.animations },
      webErrors: pages.web.errors, mobileErrors: pages.mobile.errors, webForbidden: [...new Set(pages.web.forbidden)],
      mobileUnexpected: await mobile.evaluate(() => window.podcastTest.unexpected) });
    await pages.web.context.close(); await pages.mobile.context.close();
  }
} finally {
  writeFileSync(new URL('report.json', folder), JSON.stringify(report, null, 2));
  console.log(folder.pathname);
  await browser.close(); server.stop();
}
for (const entry of report.parity) console.log(entry.width, entry.comparisons.map(item => `${item.label.split(':')[1]}=${item.maxGeometry.toFixed(3)}px/${item.issueCount}`).join(' '));
const failures = report.parity.flatMap(entry => [...entry.comparisons.filter(item => item.issueCount),
  ...(entry.animationsEqual ? [] : [`${entry.width} animations differ`]), ...entry.webErrors, ...entry.mobileErrors, ...entry.mobileUnexpected]);
if (failures.length) { console.error(JSON.stringify(failures, null, 2).slice(0, 6000)); process.exitCode = 1; }
