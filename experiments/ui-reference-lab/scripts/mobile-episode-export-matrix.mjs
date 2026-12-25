import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { chromium } from 'playwright';
import { nativeFixture } from './mobile-episode-fixture.mjs';
import { createEpisodeRouteCssAudit, createEpisodeRouteCssFixture, installEpisodeRouteCssFixtureRoutes } from './episode-route-css-fixture.mjs';
import { compare, contextOptions, layerAnimations, MOBILE, snapshot, startIsolatedWeb, WEB, widths } from './mobile-parity-helpers.mjs';

// Isolated evidence only: Web runs the .next-preview build over the episode fixture routes; iOS runs the formal
// workspace over a fake Native transport. No device, network, file or user data.
const folder = new URL('../artifacts/' + new Date().toISOString().replaceAll(':', '-') + '-mobile-episode-export/', import.meta.url);
mkdirSync(folder, { recursive: true });
const server = startIsolatedWeb();
const fixture = createEpisodeRouteCssFixture();
// Export appears only for a ready episode: Web's processed fixture; iOS gets a published bundle and its source transcript.
const id = fixture.ids.processed;
const title = '导出对照节目';
Object.assign(fixture.processed, { title });
Object.assign(fixture.processed.episode, { title });
const vector = JSON.parse(readFileSync(new URL('../../../apps/mobile/native/Tests/LintinCoreTests/Resources/ReadingEditParity.json', import.meta.url)))
  .cases.find(item => item.name === 'pipeline-faithful');

async function readyNativeEpisode(page) {
  await nativeFixture(page, { id, title });
  await page.addInitScript(({ id, output, sources }) => {
    const bridge = window.Capacitor, original = bridge.nativePromise;
    const taskID = '00000000-0000-4000-8000-000000000042';
    const state = { episodeID: id, generation: 1, bundleID: 'fixture-bundle', sourceAvailable: true, sourceKind: 'canonical_asr', status: 'COMPLETED' };
    bridge.PluginHeaders.find(p => p.name === 'LintinKnowledge').methods = ['episodeState', 'models', 'content'].map(name => ({ name, rtype: 'promise' }));
    bridge.PluginHeaders.find(p => p.name === 'LintinASR').methods.push({ name: 'segments', rtype: 'promise' });
    bridge.nativePromise = async (plugin, method, options) => {
      if (plugin === 'LintinKnowledge' && method === 'episodeState') return { state: structuredClone(state) };
      if (plugin === 'LintinKnowledge' && method === 'content') return { content: { episodeID: id, bundleID: 'fixture-bundle', providerID: 'fixture',
        model: 'fixture', promptVersion: 'fixture', inputSHA256: 'fixture', publishedAt: 1790467200, sourceAvailable: true, json: JSON.stringify(output) } };
      if (plugin === 'LintinASR' && method === 'episodeState') return { state: { episodeID: options.episodeID, transcriptRevision: 1,
        transcript: { episodeID: options.episodeID, taskID, revision: 1, rawSHA256: 'a'.repeat(64), language: 'zh', projectionID: null,
          segmentCount: sources.length, contentBytes: 1000 } } };
      if (plugin === 'LintinASR' && method === 'segments') return { ...options, segments: sources.slice(options.offset, options.offset + options.limit)
        .map((s, i) => ({ index: options.offset + i, start: s.start_seconds, end: s.end_seconds, text: s.text, speaker: s.speaker ?? null })) };
      return original(plugin, method, options);
    };
  }, { id, output: vector.output.resolved, sources: vector.arguments.segments });
}

async function openExport(page) {
  const direct = page.locator('.episode-actions').getByRole('button', { name: '导出', exact: true });
  if (await direct.isVisible()) await direct.click();
  else {
    await page.locator('.episode-actions .more-button').click();
    await page.getByRole('menuitem', { name: '导出', exact: true }).click();
  }
  await page.locator('.episode-export-dialog[data-state="open"]').waitFor();
}

async function mobileJourney(browser, width) {
  const context = await browser.newContext(contextOptions(width));
  await context.route('**/*', route => new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort());
  const page = await context.newPage(), errors = [];
  page.on('pageerror', error => errors.push(String(error)));
  await readyNativeEpisode(page);
  const calls = method => page.evaluate(name => window.episodeTest.calls.filter(call => call.method === name).map(call => call.options), method);
  const status = page.locator('#episode-export-demo-boundary');
  await page.goto(`${MOBILE}/#/dashboard/episodes/${id}`);
  await page.locator('.episode-hero h1').filter({ hasText: title }).waitFor();
  await openExport(page);
  const option = name => page.locator('.episode-export-options').getByRole('button', { name, exact: true });
  await option('Markdown').click();
  await status.filter({ hasText: 'Markdown 已导出。' }).waitFor();
  await page.evaluate(() => { window.episodeTest.exportCompleted = false; });
  await option('SRT').click();
  await page.waitForFunction(() => window.episodeTest.calls.filter(call => call.method === 'exportEpisode').length === 2);
  await page.waitForTimeout(150);
  assert.equal((await status.textContent()).trim(), '', 'a dismissed Share Sheet reports nothing');
  await page.evaluate(() => { window.episodeTest.exportCompleted = true; window.episodeTest.exportFail = true; });
  await option('Obsidian').click();
  await status.filter({ hasText: 'Obsidian 导出不可用：本集还没有逐字稿，暂无可导出的内容。' }).waitFor();
  await option('Notion').click();
  await status.filter({ hasText: 'Notion 尚未连接；没有发送或生成任何内容。' }).waitFor();
  assert.deepEqual((await calls('exportEpisode')).map(call => [call.episodeID, call.kind]), [[id, 'markdown'], [id, 'srt'], [id, 'markdown']]);
  await option('PDF').click();
  await page.locator('.episode-export-backdrop').waitFor({ state: 'detached' });
  await page.waitForFunction(() => window.episodeTest.calls.some(call => call.method === 'printEpisode'));
  await openExport(page);
  await page.locator('.episode-export-cancel').click();
  await page.locator('.episode-export-backdrop').waitFor({ state: 'detached' });
  const layout = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth }));
  assert.ok(layout.scroll <= width + 1, 'no horizontal overflow');
  assert.deepEqual(errors, []);
  await context.close();
  return { width, passed: true };
}

const browser = await chromium.launch({ channel: 'chrome', headless: true });
const report = { parity: [], journey: [] };
try {
  await server.ready();
  for (const width of widths) {
    console.log('Export parity', width);
    const sides = {};
    for (const side of ['web', 'mobile']) {
      const context = await browser.newContext(contextOptions(width));
      await context.route('**/*', route => new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort());
      const page = await context.newPage(), errors = [], audit = createEpisodeRouteCssAudit();
      page.on('pageerror', error => errors.push(String(error)));
      if (side === 'web') { await installEpisodeRouteCssFixtureRoutes(page, fixture, audit, WEB); await page.goto(`${WEB}/dashboard/episodes/${id}`); }
      else { await readyNativeEpisode(page); await page.goto(`${MOBILE}/#/dashboard/episodes/${id}`); }
      await page.locator('.episode-hero h1').filter({ hasText: title }).waitFor();
      await page.evaluate(() => document.fonts.ready);
      await openExport(page);
      const motion = await layerAnimations(page, '.episode-export-backdrop');
      const state = await snapshot(page, '.episode-export-backdrop');
      await page.screenshot({ path: new URL(`${width}-${side}.png`, folder).pathname });
      sides[side] = { state, motion, errors, audit, context };
    }
    report.parity.push({ width, comparison: compare(`${width}:export`, sides.web.state, sides.mobile.state),
      motionEqual: JSON.stringify(sides.web.motion) === JSON.stringify(sides.mobile.motion), motion: { web: sides.web.motion, mobile: sides.mobile.motion },
      webErrors: sides.web.errors, mobileErrors: sides.mobile.errors, forbidden: sides.web.audit.forbiddenRequests ?? [] });
    await sides.web.context.close(); await sides.mobile.context.close();
  }
  for (const width of widths) { console.log('Export journey', width); report.journey.push(await mobileJourney(browser, width)); }
} finally {
  writeFileSync(new URL('report.json', folder), JSON.stringify(report, null, 2));
  console.log(folder.pathname);
  await browser.close(); server.stop();
}
const failures = report.parity.flatMap(entry => [...(entry.comparison.issueCount ? [entry.comparison] : []), ...(entry.motionEqual ? [] : [`${entry.width} motion`]),
  ...entry.webErrors, ...entry.mobileErrors]);
if (failures.length) { console.error(JSON.stringify(failures, null, 2).slice(0, 5000)); process.exitCode = 1; }
