// Archived 2026-09-30: content management was explicitly removed by the user.
import assert from 'node:assert/strict';
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { chromium } from 'playwright';
import { nativeFixture } from '../mobile-episode-fixture.mjs';
import { openContentManagement, closeContentManagement } from './mobile-content-navigation.mjs';

const folder = new URL('../../artifacts/' + new Date().toISOString().replaceAll(':', '-') + '-mobile-knowledge/', import.meta.url);
mkdirSync(folder, { recursive: true });
const fixture = JSON.parse(readFileSync(new URL('../../../apps/mobile/native/Tests/LintinCoreTests/Resources/ReadingEditParity.json', import.meta.url)));
const vector = fixture.cases.find(item => item.name === 'pipeline-faithful');
const output = vector.output.resolved, sources = vector.arguments.segments;
const browser = await chromium.launch({ channel: 'chrome', headless: true });
const results = [];
function geometry(selector = '.workspace-content') {
  const root = document.querySelector(selector);
  return [root, ...root.querySelectorAll('*')].map(e => {
    const r = e.getBoundingClientRect(), s = getComputedStyle(e);
    return { tag: e.tagName, class: e.getAttribute('class'), text: e.children.length ? null : e.textContent,
      x: r.x, y: r.y, width: r.width, height: r.height, font: s.font, padding: s.padding, gap: s.gap,
      color: s.color, border: s.border, background: s.backgroundColor, boxSizing: s.boxSizing };
  });
}
try {
  for (const width of [320, 390, 768, 1024, 1440]) {
    const context = await browser.newContext({ viewport: { width, height: 900 }, isMobile: true, hasTouch: true });
    context.setDefaultTimeout(15000);
    await context.route('**/*', route => new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort());
    const page = await context.newPage(), errors = [];
    page.on('pageerror', e => errors.push(String(e)));
    const surfaces = {};
    for (const tab of ['summary', 'keywords', 'highlights', 'mindmap']) {
      const modes = [];
      for (const mode of ['web', 'mobile']) {
        await page.goto('http://127.0.0.1:5174/tests/fixtures/knowledge-surfaces.html?mode=' + mode + '&tab=' + tab);
        await page.locator({summary: '.summary-view', keywords: '.episode-keywords', highlights: '.episode-highlights', mindmap: '.podcast-mindmap'}[tab]).waitFor();
        if (tab === 'mindmap') {
          await page.getByRole('tab', {name: '树状大纲', exact: true}).click();
          await page.waitForTimeout(250); // Compare settled states, not one mid-transition button.
        }
        await page.evaluate(() => document.fonts.ready);
        const closed = await page.evaluate(geometry);
        let open = null;
        if (tab === 'summary') {
          await page.locator('.summary-outline-toggle').first().click();
          await page.waitForTimeout(350);
          assert.equal(await page.locator('.summary-outline-item').first().getAttribute('data-state'), 'open');
          open = await page.evaluate(geometry);
          await page.locator('.summary-outline-play').first().click();
          await page.locator('.summary-outline-locate').first().click();
          const actions = await page.evaluate(() => window.knowledgeSurface);
          assert.equal(actions.plays.length, 1); assert.equal(actions.locates.length, 1);
          await page.locator('.summary-outline-toggle').first().focus(); await page.keyboard.press('Enter');
          assert.equal(await page.locator('.summary-outline-item').first().getAttribute('data-state'), 'closed');
        } else if (tab === 'keywords') {
          await page.locator('.episode-keyword-hit-target').first().click();
          assert.equal(await page.evaluate(() => window.knowledgeSurface.plays.length), 1);
        }
        if (tab === 'highlights') {
          await page.locator('.episode-highlight-play').first().click();
          await page.locator('.episode-highlight-locate').first().click();
          await page.locator('.episode-highlight-share').first().click();
          const dialog = page.getByRole('dialog'); await dialog.waitFor();
          const motion = await dialog.evaluate(async e => {
            const frames = []; const start = performance.now();
            for (const delay of [0, 80, 180]) {
              await new Promise(resolve => setTimeout(resolve, delay));
              const s = getComputedStyle(e); frames.push({at: performance.now() - start, opacity: Number(s.opacity), transform: s.transform,
                animations: e.getAnimations().map(a => ({duration: a.effect.getTiming().duration, state: a.playState}))});
            }
            return frames;
          });
          assert.equal(motion.at(-1).opacity, 1);
          assert.ok(motion[0].opacity < motion.at(-1).opacity);
          surfaces[mode + 'HighlightMotion'] = motion;
          open = await page.evaluate(geometry, 'dialog.transcript-highlight-dialog');
          await dialog.getByRole('button', {name: '复制链接', exact: true}).click();
          await dialog.getByRole('button', {name: '下载', exact: true}).click();
          const actions = await page.evaluate(() => window.knowledgeSurface);
          assert.equal(actions.plays.length, 1); assert.equal(actions.locates.length, 1);
          // No public link on the device; the card is a .txt through the Share Sheet and never carries a URL.
          assert.deepEqual(actions.notices, ['本机逐字稿没有公开分享链接。']);
          const [card] = await page.evaluate(() => window.knowledgeShares);
          assert.equal(card.method, 'shareTextFile'); assert.match(card.options.fileName, /^highlight-\d+\.txt$/);
          assert.match(card.options.text, /^Fixture podcast\n\n隔离知识入口测试\n\n“[^”]+”\n\n\d/);
          assert.doesNotMatch(card.options.text, /https?:|capacitor:|localhost/);
          await page.evaluate(() => { window.knowledgeShareCompleted = false; });
          await dialog.getByRole('button', {name: '下载', exact: true}).click();
          await page.waitForFunction(() => window.knowledgeShares.length === 2);
          assert.deepEqual(await page.evaluate(() => window.knowledgeSurface.notices), ['本机逐字稿没有公开分享链接。'], 'a dismissed sheet is silent');
          await page.keyboard.press('Escape'); await dialog.waitFor({state: 'detached'});
          assert.equal(await page.locator('.episode-highlight-share').first().evaluate(e => e === document.activeElement), true);
        }
        if (tab === 'mindmap') {
          await page.locator('button.mindmap-timestamp').first().click();
          assert.equal(await page.evaluate(() => window.knowledgeSurface.locates.length), 1);
          assert.equal(await page.evaluate(() => window.knowledgeSurface.plays.length), 0);
          await page.locator('.mindmap-download').click();
          await page.waitForFunction(() => window.knowledgeShares.length === 1);
          const markdown = (await page.evaluate(() => window.knowledgeShares))[0].options;
          assert.match(markdown.fileName, /\.md$/); assert.match(markdown.text, /^# /);
          assert.deepEqual(await page.evaluate(() => window.knowledgeSurface.notices), []);
          await page.getByRole('tab', {name: '图形导图', exact: true}).click();
          await page.waitForFunction(() => document.querySelector('svg.markmap g') && document.querySelector('.mindmap-graph-controls')?.dataset.zoom !== '1.00');
          await page.waitForTimeout(600);
          assert.equal(await page.locator('.mindmap-zoom-in').isVisible(), width > 320);
          const initial = await page.locator('svg.markmap > g').getAttribute('transform');
          await page.locator('.mindmap-zoom-out').click(); await page.waitForTimeout(600);
          assert.notEqual(await page.locator('svg.markmap > g').getAttribute('transform'), initial);
          await page.locator('.mindmap-toggle-recursive').click();
          assert.equal(await page.locator('.mindmap-toggle-recursive').getAttribute('aria-pressed'), 'true');
          await page.waitForTimeout(600);
          // Graph view shares the rendered SVG, as the Web download does.
          await page.locator('.mindmap-download').click();
          await page.waitForFunction(() => window.knowledgeShares.length === 2);
          const svg = (await page.evaluate(() => window.knowledgeShares))[1].options;
          assert.match(svg.fileName, /\.svg$/); assert.match(svg.text, /^<svg[^>]+xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
          await page.evaluate(() => { window.fixtureSVG = document.querySelector('svg.markmap'); });
          await page.locator('.mindmap-fullscreen-toggle').click();
          assert.equal(await page.evaluate(() => window.fixtureSVG === document.querySelector('svg.markmap')), true);
          await page.keyboard.press('Escape');
          assert.equal(await page.locator('.mindmap-fullscreen').count(), 0);
          await page.getByRole('tab', {name: '树状大纲', exact: true}).click();
          assert.equal(await page.locator('svg.markmap').count(), 0);
        }
        await page.screenshot({ path: new URL(width + '-' + mode + '-' + tab + '.png', folder).pathname });
        modes.push({ closed, open });
      }
      assert.deepEqual(modes[1], modes[0]); surfaces[tab] = { equal: true, nodes: modes[0].closed.length };
    }
    await page.goto('http://127.0.0.1:5174/tests/fixtures/knowledge-surfaces.html?mode=mobile&tab=highlights&source=missing');
    await page.locator('.episode-highlights').waitFor();
    assert.equal(await page.locator('.episode-highlight-actions button:not(:disabled)').count(), 0);
    for (const tab of ['mindmap', 'highlights']) {
      await page.goto('http://127.0.0.1:5174/tests/fixtures/knowledge-surfaces.html?mode=mobile&tab=' + tab + '&empty');
      await page.getByRole('status').filter({hasText: '本集尚无已保存的 AI 内容'}).waitFor();
      assert.equal(await page.locator('.podcast-mindmap, .episode-highlights').count(), 0);
      await page.goto('http://127.0.0.1:5174/tests/fixtures/knowledge-surfaces.html?mode=mobile&tab=' + tab + '&error');
      await page.getByRole('alert').filter({hasText: 'Synthetic read failure'}).waitFor();
      await page.getByRole('button', {name: '重试读取', exact: true}).click();
      assert.deepEqual(await page.evaluate(() => window.knowledgeSurface.notices), ['retry']);
    }
    await nativeFixture(page, { id: 7, title: '隔离知识入口测试', description: 'Synthetic fixture only; no provider calls.' });
    await page.addInitScript(({ output, sources }) => {
      const bridge = window.Capacitor, original = bridge.nativePromise;
      const test = window.knowledgeTest = { calls: [], contentReads: 0, started: [], pages: [], projectionID: null, failRead: false,
        state: { episodeID: 7, generation: 2, bundleID: 'fixture-bundle', sourceAvailable: true, sourceKind: 'canonical_asr', status: 'COMPLETED' } };
      const taskID = '00000000-0000-4000-8000-000000000007';
      bridge.PluginHeaders.find(p => p.name === 'LintinKnowledge').methods = ['episodeState', 'models', 'content', 'start', 'deleteContent'].map(name => ({ name, rtype: 'promise' }));
      bridge.PluginHeaders.find(p => p.name === 'LintinASR').methods.push({ name: 'segments', rtype: 'promise' });
      bridge.nativePromise = async (plugin, method, options) => {
        if (plugin === 'LintinKnowledge') {
          test.calls.push({ method, options });
          if (method === 'episodeState') { if (test.failRead) throw Error('Synthetic read failure'); return { state: structuredClone(test.state) }; }
          if (method === 'models') return { models: [{ capabilityID: 'verified-fixture', providerID: 'fixture', model: 'fixture-gemini', providerName: 'Fixture provider', destination: 'https://fixture.invalid' }] };
          if (method === 'content') { test.contentReads++; return { content: { episodeID: 7, bundleID: test.state.bundleID,
            providerID: 'fixture', model: 'fixture-gemini', promptVersion: 'fixture', inputSHA256: 'fixture',
            publishedAt: 1790467200, sourceAvailable: test.state.sourceAvailable, json: JSON.stringify(output) } }; }
          if (method === 'start') {
            if (!options.confirmed) throw Error('Missing consent'); test.started.push(options);
            test.state.bundleID = options.requestID; test.state.generation++; test.state.status = 'COMPLETED';
            test.state.sourceKind = 'transcript_corrected_ai'; test.projectionID = options.requestID;
            return { state: structuredClone(test.state) };
          }
          if (method === 'deleteContent') {
            if (!options.confirmed || options.expectedGeneration !== test.state.generation) throw Error('Stale delete');
            test.state.bundleID = null; test.state.generation++; test.state.status = 'CANCELLED'; return { state: structuredClone(test.state) };
          }
        }
        if (plugin === 'LintinASR' && method === 'episodeState') return { state: { episodeID: options.episodeID, transcriptRevision: 1,
          transcript: { episodeID: options.episodeID, taskID, revision: 1, rawSHA256: 'a'.repeat(64), language: 'zh', projectionID: test.projectionID, segmentCount: sources.length, contentBytes: 1000 } } };
        if (plugin === 'LintinASR' && method === 'segments') { test.pages.push(options); return { ...options, segments: sources.slice(options.offset, options.offset + options.limit).map((s, i) => ({ index: options.offset + i, start: s.start_seconds, end: s.start_seconds + 1, text: s.text + (options.projectionID && i === 0 ? '（隔离校订稿）' : ''), speaker: null })) }; }
        return original(plugin, method, options);
      };
    }, { output, sources });
    await page.goto('http://127.0.0.1:5174/#/dashboard/episodes/7?tab=summary');
    await page.locator('.summary-view').waitFor();
    assert.equal(await page.locator('.summary-lead').textContent(), output.summary);
    assert.equal(await page.evaluate(() => window.knowledgeTest.started.length), 0);
    await page.goto('http://127.0.0.1:5174/#/dashboard/episodes/7?tab=highlights');
    await page.locator('.episode-highlight-play:not(:disabled)').first().waitFor();
    assert.equal(await page.locator('.episode-highlight-card blockquote').first().textContent(), output.highlights[0].text);
    await page.locator('.episode-highlight-locate').first().click();
    assert.equal(await page.evaluate(() => window.episodeTest.calls.filter(c => c.method === 'playEpisode').length), 0);
    await page.goto('http://127.0.0.1:5174/#/dashboard/episodes/7?tab=mindmap');
    await page.locator('.podcast-mindmap').waitFor();
    await page.getByRole('tab', {name: '树状大纲', exact: true}).click();
    assert.match(await page.locator('.podcast-mindmap').textContent(), /Chapter 0/);
    await page.locator('button.mindmap-timestamp').first().click();
    if (width >= 1024) await page.getByRole('complementary', {name: '逐字稿侧栏', exact: true}).waitFor();
    else await page.locator('.workspace-content-transcript').waitFor();
    assert.equal(await page.evaluate(() => window.episodeTest.calls.filter(c => c.method === 'playEpisode').length), 0);
    await page.goto('http://127.0.0.1:5174/#/dashboard/episodes/7?tab=summary');
    await page.locator('.summary-view').waitFor();
    await page.locator('.summary-outline-locate').first().click();
    if (width >= 1024) await page.getByRole('complementary', { name: '逐字稿侧栏', exact: true }).waitFor();
    else await page.locator('.workspace-content-transcript').waitFor();
    assert.equal(await page.evaluate(() => window.episodeTest.calls.filter(c => c.method === 'playEpisode').length), 0);
    await openContentManagement(page);
    // Generation uses the current model service (shown, not chosen); its processing confirmation stays, as on Web.
    await page.getByText('Fixture provider · fixture-gemini', { exact: true }).waitFor();
    assert.equal(await page.getByRole('combobox', { name: '选择知识生成模型', exact: true }).count(), 0);
    await page.getByRole('button', { name: '重新生成 AI 内容', exact: true }).click();
    const confirm = page.getByRole('alertdialog');
    await confirm.waitFor(); assert.match(await confirm.textContent(), /完整逐字稿及节目上下文/);
    assert.match(await confirm.textContent(), /https:\/\/fixture.invalid/);
    await confirm.getByRole('button', { name: '取消', exact: true }).click();
    assert.equal(await page.evaluate(() => window.knowledgeTest.started.length), 0);
    await page.getByRole('button', { name: '重新生成 AI 内容', exact: true }).click();
    await confirm.getByRole('button', { name: '确认生成', exact: true }).click();
    await confirm.waitFor({ state: 'detached' });
    assert.equal(await page.evaluate(() => window.knowledgeTest.started.length), 1);
    await page.getByText(/AI 忠实校订稿（待人工终校）/).waitFor();
    await page.waitForFunction(() => window.knowledgeTest.pages.some(p => p.projectionID === window.knowledgeTest.projectionID));
    await page.screenshot({ path: new URL(width + '-corrected-management.png', folder).pathname });
    await closeContentManagement(page);
    await page.getByText(/隔离校订稿/).first().waitFor();
    await openContentManagement(page);
    await page.getByRole('button', { name: '删除 AI 内容', exact: true }).click();
    await confirm.getByRole('button', { name: '取消', exact: true }).click();
    assert.equal(await page.evaluate(() => window.knowledgeTest.calls.filter(c => c.method === 'deleteContent').length), 0);
    await page.getByRole('button', { name: '删除 AI 内容', exact: true }).click();
    await confirm.getByRole('button', { name: '确认删除', exact: true }).click();
    await confirm.waitFor({ state: 'detached' });
    await page.getByText('尚无 AI 内容', { exact: true }).waitFor();
    assert.equal(await page.getByText(/AI 忠实校订稿（待人工终校）/).count(), 1);
    const viewport = await page.evaluate(() => ({ width: visualViewport.width, offset: visualViewport.offsetLeft,
      client: document.documentElement.clientWidth, scroll: document.documentElement.scrollWidth, touch: navigator.maxTouchPoints }));
    assert.equal(viewport.width, width); assert.ok(viewport.scroll <= viewport.client + 1); assert.ok(viewport.touch > 0);
    await closeContentManagement(page);
    assert.deepEqual(errors, []);
    results.push({ width, surfaces, app: 'read-locate-consent-cleanup-reader-switch-delete-AI-retain-transcript', viewport, passed: true });
    writeFileSync(new URL('report.json', folder), JSON.stringify(results, null, 2));
    console.log('PASS', width); await context.close();
  }
} finally { await browser.close(); console.log('Evidence', folder.pathname); }
