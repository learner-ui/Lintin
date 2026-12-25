import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { chromium } from 'playwright';
import { clipIDs, clipNativeFixture, installWebClipRoutes } from './mobile-clips-fixture.mjs';
import { compare, contextOptions, layerAnimations as animations, MOBILE, snapshot, startIsolatedWeb, WEB, widths } from './mobile-parity-helpers.mjs';

// Isolated evidence only: Web runs from the current .next-preview build with every /api request answered by the
// Clip fixture; iOS runs the formal routes with a fake Native transport. Neither is an iOS device or user data.
const folder = new URL('../artifacts/' + new Date().toISOString().replaceAll(':', '-') + '-mobile-clips/', import.meta.url);
mkdirSync(folder, { recursive: true });
const [first, second, third] = clipIDs;
const server = startIsolatedWeb();
const DETAIL = 'main div:has(> nav[aria-label="片段操作"])';
const routes = { web: { index: `${WEB}/dashboard/clips`, detail: `${WEB}/dashboard/clips/${first}`, list: `${WEB}/dashboard/lists/7100` },
  mobile: { index: `${MOBILE}/#/dashboard/clips`, detail: `${MOBILE}/#/dashboard/clips/${first}`, list: `${MOBILE}/#/dashboard/lists/7100` } };

const LAYER = '[role="dialog"], [role="alertdialog"], dialog[open], [role="menu"]';
const noLayers = page => page.waitForFunction(() => !document.querySelector('[role="dialog"], [role="alertdialog"], dialog[open], [role="menu"]'));
async function enabled(locator) {
  for (let attempt = 0; attempt < 100; attempt++) { if (await locator.isEnabled()) return; await new Promise(resolve => setTimeout(resolve, 50)); }
  throw new Error('control stayed disabled');
}
async function openShare(page) {
  const actions = page.getByRole('navigation', { name: '片段操作', exact: true });
  const direct = actions.getByRole('button', { name: '分享', exact: true });
  if (await direct.isVisible()) { await direct.click(); return false; }
  await actions.getByRole('button', { name: '更多', exact: true }).click();
  await page.getByRole('menu').waitFor();
  return true;
}

async function parityStates(page, side) {
  const states = {}, motion = {};
  await page.goto(routes[side].index);
  await page.locator('.episode-clip-more').nth(2).waitFor();
  states.index = await snapshot(page, '.clips-library-page');
  await page.getByRole('button', { name: '打开“第一个片段标题”的更多操作', exact: true }).click();
  motion.actions = await animations(page, LAYER);
  states.actions = await snapshot(page, '.clips-library-page');
  await page.getByRole('button', { name: '关闭', exact: true }).last().click(); await noLayers(page);

  // A personal Clip list reuses the same cards and actions sheet.
  await page.goto(routes[side].list);
  await page.locator('.collection-detail-page .episode-clip-more').first().waitFor();
  states.list = await snapshot(page, '.collection-detail-page');
  await page.getByRole('button', { name: '打开“第二个片段标题”的更多操作', exact: true }).click();
  motion.listActions = await animations(page, LAYER);
  states.listActions = await snapshot(page, '.collection-detail-page');
  await page.getByRole('button', { name: '关闭', exact: true }).last().click(); await noLayers(page);

  await page.goto(routes[side].detail);
  await page.locator(DETAIL).waitFor();
  const generate = page.getByRole('button', { name: '生成摘要', exact: true });
  await enabled(generate);
  states.detail = await snapshot(page, DETAIL);
  await page.getByRole('button', { name: '导出', exact: true }).click();
  await page.getByRole('menu').waitFor();
  motion.export = await animations(page, LAYER);
  states.export = await snapshot(page, DETAIL);
  await page.keyboard.press('Escape'); await noLayers(page);
  await generate.click();
  await page.getByRole('button', { name: '生成', exact: true }).waitFor();
  motion.summary = await animations(page, LAYER);
  states.summary = await snapshot(page, DETAIL);
  await page.getByRole('button', { name: '取消', exact: true }).click(); await noLayers(page);
  if (await openShare(page)) {
    states.more = await snapshot(page, DETAIL);
    await page.getByRole('menuitem', { name: '分享', exact: true }).click();
  }
  await page.locator('dialog[open]').waitFor();
  motion.share = await animations(page, 'dialog[open]');
  states.share = await snapshot(page, DETAIL);
  await page.locator('dialog[open]').getByRole('button', { name: '关闭', exact: true }).click(); await noLayers(page);

  await page.getByRole('navigation', { name: '片段操作', exact: true }).getByRole('button', { name: '播放', exact: true }).click();
  await page.locator('.clip-review-player').waitFor();
  motion.review = await animations(page, '.clip-review-player');
  // Web shows Play until its audio element really starts; wait for playback before pausing and rewinding.
  const pause = page.getByRole('button', { name: '暂停片段', exact: true });
  await pause.waitFor();
  await pause.click({ timeout: 2_000 }).catch(() => {});
  await page.getByRole('button', { name: '播放片段', exact: true }).waitFor();
  const expand = page.getByRole('button', { name: '展开片段播放器', exact: true });
  if (await expand.isVisible()) {
    states.reviewCollapsed = await snapshot(page, '.clip-review-player');
    await expand.click();
  }
  const slider = page.getByRole('slider', { name: '片段播放进度', exact: true });
  await slider.waitFor();
  // A pause a few milliseconds in still shows 0 at step 0.1, and Home on a range already at its minimum fires no
  // change; step forward first so both sides really seek to exactly 0.
  await slider.focus(); await page.keyboard.press('ArrowRight');
  await page.waitForFunction(() => Number(document.querySelector('.clip-review-seek input[type="range"]')?.value) > 0);
  await page.keyboard.press('Home');
  const rewound = () => page.waitForFunction(() => Number(document.querySelector('.clip-review-seek input[type="range"]')?.value) === 0);
  await rewound(); await page.waitForTimeout(400); await rewound();
  states.review = await snapshot(page, '.clip-review-player');
  return { states, motion };
}

async function mobileJourney(browser, width) {
  const context = await browser.newContext(contextOptions(width));
  await context.route('**/*', route => new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort());
  const page = await context.newPage(), errors = [];
  page.on('pageerror', error => errors.push(String(error)));
  await clipNativeFixture(page);
  const calls = (plugin, method) => page.evaluate(([p, m]) => window.clipTest.calls.filter(call => call.plugin === p && call.method === m).map(call => call.options), [plugin, method]);
  const cards = page.locator('.episode-clip-more');
  const more = title => page.getByRole('button', { name: `打开“${title}”的更多操作`, exact: true });
  const actionsDialog = page.getByRole('dialog', { name: '片段操作', exact: true });

  // Index: search filters by episode title and re-reads the device library.
  await page.goto(routes.mobile.index);
  await cards.nth(2).waitFor();
  const search = page.getByPlaceholder('单集标题');
  await search.fill('乙'); await search.press('Enter');
  await page.waitForFunction(() => document.querySelectorAll('.episode-clip-more').length === 1);
  await more('另一集的片段').waitFor();
  await search.fill(''); await search.press('Enter');
  await page.waitForFunction(() => document.querySelectorAll('.episode-clip-more').length === 3);
  assert.equal((await calls('LintinClips', 'list')).length, 3, 'initial read plus two submitted searches');

  // Play from the actions sheet starts a native Clip Review; ending it releases the review.
  await more('第一个片段标题').click();
  await actionsDialog.getByRole('button', { name: '播放', exact: true }).click();
  await page.locator('.clip-review-player').waitFor();
  await page.getByRole('button', { name: '结束片段复习', exact: true }).click();
  await page.locator('.clip-review-player').waitFor({ state: 'detached' });
  assert.deepEqual((await calls('LintinLibrary', 'clipReview')).map(call => [call.action, call.clipIDs]), [['start', [first]], ['end', undefined]]);

  // Add to List moves the Clip into a native Clip list; the actions sheet then names it.
  await more('第一个片段标题').click();
  await actionsDialog.getByRole('button', { name: '加入列表', exact: true }).click();
  const listDialog = page.getByRole('dialog', { name: '加入列表', exact: true });
  await listDialog.getByRole('combobox').click();
  await page.getByRole('option', { name: '片段列表', exact: true }).click();
  await listDialog.getByRole('button', { name: '添加', exact: true }).click();
  await noLayers(page);
  assert.deepEqual(await calls('LintinClips', 'move'), [{ id: first, listID: 7100, confirmed: true }]);
  await more('第一个片段标题').click();
  await actionsDialog.getByRole('button', { name: '片段列表', exact: true }).waitFor();
  await page.getByRole('button', { name: '关闭', exact: true }).last().click(); await noLayers(page);

  // Delete: cancel is zero-write, confirm removes the file and the card.
  await more('另一集的片段').click();
  await actionsDialog.getByRole('button', { name: '删除片段', exact: true }).click();
  await page.getByRole('button', { name: '取消', exact: true }).click(); await noLayers(page);
  assert.equal((await calls('LintinClips', 'delete')).length, 0);
  await more('另一集的片段').click();
  await actionsDialog.getByRole('button', { name: '删除片段', exact: true }).click();
  await page.getByRole('button', { name: '删除', exact: true }).click();
  await page.waitForFunction(() => document.querySelectorAll('.episode-clip-more').length === 2);
  assert.deepEqual(await calls('LintinClips', 'delete'), [{ id: third, confirmed: true }]);

  // Detail: summary through the disclosed model, audio file and share image through the Share Sheet.
  await page.goto(routes.mobile.detail);
  const generate = page.getByRole('button', { name: '生成摘要', exact: true });
  await enabled(generate);
  await generate.click();
  await page.getByRole('button', { name: '取消', exact: true }).click(); await noLayers(page);
  assert.equal((await calls('LintinClips', 'generateSummary')).length, 0, 'cancel never calls the model');
  await generate.click();
  await page.getByText('Fixture LLM（fixture-model）', { exact: false }).waitFor();
  await page.getByRole('button', { name: '生成', exact: true }).click();
  await page.getByText('模型摘要标题').waitFor();
  assert.deepEqual((await calls('LintinClips', 'generateSummary')).map(call => [call.id, call.capabilityID]), [[first, '44444444-4444-4444-8444-444444444444']]);
  await page.getByRole('button', { name: '导出', exact: true }).click();
  await page.getByRole('menuitem', { name: '下载音频', exact: true }).click();
  await page.waitForFunction(() => window.clipTest.calls.some(call => call.method === 'shareAudio'));
  assert.deepEqual(await calls('LintinClips', 'shareAudio'), [{ id: first }]);
  if (await openShare(page)) await page.getByRole('menuitem', { name: '分享', exact: true }).click();
  const share = page.locator('dialog[open]');
  await share.getByRole('button', { name: '下载图片', exact: true }).click();
  await page.waitForFunction(() => window.clipTest.calls.some(call => call.method === 'shareImage'), null, { timeout: 15_000 });
  const [image] = await calls('LintinClips', 'shareImage');
  assert.ok(image.pngBase64.startsWith('iVBORw0KGgo'), 'the share card is a real PNG');
  await share.getByRole('tab', { name: '分享链接', exact: true }).click();
  assert.equal(await share.getByRole('switch').isDisabled(), true, 'a device file has no public link');
  assert.equal(await share.locator('#clip-public-link').inputValue(), '不可用');
  await share.getByRole('button', { name: '关闭', exact: true }).click(); await noLayers(page);

  // Episode workspace Clips tab: Review All plays every Clip of the episode natively, Next advances.
  await page.goto(`${MOBILE}/#/dashboard/episodes/7001?tab=clips`);
  await page.locator('.episode-clips-review').click();
  await page.locator('.clip-review-player').waitFor();
  const expanded = page.getByRole('button', { name: '展开片段播放器', exact: true });
  if (await expanded.isVisible()) await expanded.click();
  await page.getByRole('button', { name: '下一个片段', exact: true }).click();
  await page.waitForFunction(() => window.clipTest.calls.some(call => call.method === 'clipReview' && call.options.action === 'move'));
  await page.getByRole('button', { name: '结束片段复习', exact: true }).click();
  await page.locator('.clip-review-player').waitFor({ state: 'detached' });
  const review = (await calls('LintinLibrary', 'clipReview')).slice(2);
  assert.deepEqual(review.map(call => [call.action, call.clipIDs ?? call.index]), [['start', [first, second]], ['move', 1], ['end', undefined]]);

  // Transcript: a sentence's Clip action plans the range with the single model and cuts it natively.
  await page.goto(`${MOBILE}/#/dashboard/episodes/7001?tab=transcript`);
  const sentence = page.locator('.transcript-turn-copy span[data-transcript-id]').first();
  await sentence.click();
  // The Clip button is named by its cost disclosure; its visible label stays “片段” like Web.
  const clip = page.getByRole('toolbar', { name: '这句话的操作', exact: true }).getByRole('button', { name: '此操作将选取文字发送至已配置模型，可能产生费用。', exact: true });
  assert.equal((await clip.textContent()).trim(), '片段');
  await clip.click();
  await page.getByText('片段已创建').waitFor();
  const [plan] = await calls('LintinClips', 'planRange'), [created] = await calls('LintinClips', 'create');
  assert.equal(plan.episodeID, 7001); assert.equal(plan.capabilityID, '44444444-4444-4444-8444-444444444444');
  assert.deepEqual([created.episodeID, created.startSeconds, created.endSeconds, created.capabilityID], [7001, 12, 14.5, plan.capabilityID]);
  assert.match(created.requestID, /^[0-9a-f-]{36}$/);

  // List detail: Clip members, Review All, and leaving the list through the shared actions sheet.
  const reviewBefore = (await calls('LintinLibrary', 'clipReview')).length;
  await page.goto(routes.mobile.list);
  await page.waitForFunction(() => document.querySelectorAll('.collection-detail-page .episode-clip-more').length === 2);
  await page.getByRole('button', { name: '全部回顾', exact: true }).click();
  await page.locator('.clip-review-player').waitFor();
  await page.getByRole('button', { name: '结束片段复习', exact: true }).click();
  await page.locator('.clip-review-player').waitFor({ state: 'detached' });
  assert.deepEqual((await calls('LintinLibrary', 'clipReview')).slice(reviewBefore).map(call => [call.action, call.clipIDs]), [['start', [first, second]], ['end', undefined]]);
  await more('第二个片段标题').click();
  await actionsDialog.getByRole('button', { name: '片段列表', exact: true }).click();
  await listDialog.getByRole('combobox').click();
  await page.getByRole('option', { name: '不属于任何列表', exact: true }).click();
  await listDialog.getByRole('button', { name: '添加', exact: true }).click();
  await page.waitForFunction(() => document.querySelectorAll('.collection-detail-page .episode-clip-more').length === 1);
  assert.deepEqual((await calls('LintinClips', 'removeFromList')).map(call => call.id), [second]);

  const layout = await page.evaluate(() => ({ visual: visualViewport.width, scroll: document.documentElement.scrollWidth }));
  assert.ok(layout.scroll <= width + 1, 'no horizontal overflow');
  assert.deepEqual(await page.evaluate(() => window.clipTest.unexpected), []);
  assert.deepEqual(errors, []);
  await page.screenshot({ path: new URL(`${width}-mobile-journey.png`, folder).pathname });
  await context.close();
  return { width, layout, passed: true };
}

// Accepted platform-port difference: Web exports Clip audio through an <a href> download item, iOS through a
// Share Sheet action item. Geometry, style and text of that item are still compared; only its tag is excused.
function platformPort(result) {
  const excused = result.issues.filter(issue => /:export#\d+ A\. tag: A != DIV$/.test(issue));
  const issues = result.issues.filter(issue => !excused.includes(issue));
  return { ...result, issues, excused, issueCount: result.issueCount - excused.length };
}

const browser = await chromium.launch({ channel: 'chrome', headless: true });
const report = { parity: [], journey: [] };
try {
  await server.ready();
  for (const width of widths) {
    console.log('Clips parity', width);
    const pages = {};
    for (const side of ['web', 'mobile']) {
      const context = await browser.newContext(contextOptions(width));
      await context.route('**/*', route => new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort());
      const page = await context.newPage(), errors = [], forbidden = [];
      page.on('pageerror', error => errors.push(String(error)));
      if (side === 'web') await installWebClipRoutes(page, forbidden); else await clipNativeFixture(page);
      pages[side] = { ...(await parityStates(page, side)), errors, forbidden, context, page };
      await page.screenshot({ path: new URL(`${width}-${side}.png`, folder).pathname });
    }
    const comparisons = Object.keys(pages.web.states).map(state => platformPort(compare(`${width}:${state}`, pages.web.states[state], pages.mobile.states[state])));
    const motionDiff = Object.keys(pages.web.motion).filter(key => JSON.stringify(pages.web.motion[key]) !== JSON.stringify(pages.mobile.motion[key]));
    report.parity.push({ width, comparisons, motion: { web: pages.web.motion, mobile: pages.mobile.motion }, motionDiff,
      webErrors: pages.web.errors, mobileErrors: pages.mobile.errors, webForbiddenRequests: pages.web.forbidden,
      mobileUnexpected: await pages.mobile.page.evaluate(() => window.clipTest.unexpected) });
    await pages.web.context.close(); await pages.mobile.context.close();
  }
  for (const width of widths) { console.log('Clips journey', width); report.journey.push(await mobileJourney(browser, width)); }
} finally {
  writeFileSync(new URL('report.json', folder), JSON.stringify(report, null, 2));
  console.log(folder.pathname);
  await browser.close(); server.stop();
}
const failures = report.parity.flatMap(entry => [...entry.comparisons.filter(item => item.issueCount), ...entry.motionDiff.map(key => `${entry.width} ${key} motion differs`),
  ...entry.webErrors, ...entry.mobileErrors, ...entry.webForbiddenRequests, ...entry.mobileUnexpected]);
if (failures.length) { console.error(JSON.stringify(failures, null, 2).slice(0, 6000)); process.exitCode = 1; }
