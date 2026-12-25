import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { chromium, webkit } from 'playwright';
import { clipData, clipIDs, clipNativeFixture, installWebClipRoutes } from './mobile-clips-fixture.mjs';
import { contextOptions, MOBILE, startIsolatedWeb, WEB, widths } from './mobile-parity-helpers.mjs';

// Read-only fixture: verify the measured Podwise hierarchy on both formal routes.
const folder = new URL('../artifacts/' + new Date().toISOString().replaceAll(':', '-') + '-clip-typography/', import.meta.url);
mkdirSync(folder, { recursive: true });
const server = startIsolatedWeb(), report = [];
const engine = process.env.LINTIN_UI_ENGINE === 'webkit' ? 'webkit' : 'chromium';
const browser = await (engine === 'webkit' ? webkit.launch() : chromium.launch({ channel: 'chrome' }));
try {
  await server.ready();
  for (const width of widths) for (const side of ['web', 'mobile']) {
    const context = await browser.newContext(contextOptions(width));
    await context.route('**/*', route => new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort());
    const page = await context.newPage(), errors = [], unexpected = [];
    page.on('pageerror', error => errors.push(String(error)));
    if (side === 'web') {
      await installWebClipRoutes(page, unexpected);
      const data = clipData(); data.sentences[0].text = '第 一 句 原 文， English words。';
      await page.route(`**/api/clips/${clipIDs[0]}`, route => route.fulfill({ json: { ...data.clips[0], sentences: data.sentences, source_layer: 'raw', summary: null } }));
      await page.route(`**/api/clips/${clipIDs[0]}/summary`, route => route.fulfill({ json: {
        status: 'SUCCEEDED', summary: { title: '已有摘要', points: ['中文摘要与 English summary.'] },
      } }));
    } else {
      await clipNativeFixture(page);
      await page.addInitScript(() => {
        window.clipTest.summary = 'SUCCEEDED';
        const bridge = window.Capacitor, original = bridge.nativePromise;
        bridge.PluginHeaders.push({ name: 'Keyboard', methods: [
          ...['setResizeMode', 'setAccessoryBarVisible', 'removeListener'].map(name => ({ name, rtype: 'promise' })),
          { name: 'addListener', rtype: 'callback' },
        ] });
        bridge.nativePromise = async (plugin, method, options) => {
          if (plugin === 'Keyboard') return {};
          const reply = await original(plugin, method, options);
          if (plugin === 'LintinClips' && method === 'detail') {
            const detail = JSON.parse(reply.valueJSON); detail.sentences[0].text = '第 一 句 原 文， English words。';
            return { ...reply, valueJSON: JSON.stringify(detail) };
          }
          return reply;
        };
      });
    }
    await page.goto(`${side === 'web' ? WEB : MOBILE + '/#'}/dashboard/clips/${clipIDs[0]}`);
    await page.getByRole('region', { name: '片段摘要', exact: true }).locator('li').first().waitFor();
    await page.evaluate(() => document.fonts.ready);
    for (const theme of ['light', 'dark']) {
      await page.evaluate(theme => { document.documentElement.dataset.theme = theme; }, theme);
      const style = await page.evaluate(() => {
        const summary = document.querySelector('section[aria-label="片段摘要"] li > span:last-child');
        const content = [...document.querySelectorAll('section')].find(section => section.querySelector('h2')?.textContent === '内容').querySelector('p');
        const read = el => Object.fromEntries(['fontFamily', 'fontSize', 'fontWeight', 'lineHeight', 'letterSpacing', 'color'].map(key => [key, getComputedStyle(el)[key]]));
        return { summary: read(summary), content: read(content), text: content.textContent,
          overflow: document.documentElement.scrollWidth > document.documentElement.clientWidth };
      });
      const label = `${side} ${width} ${theme}`;
      for (const key of ['fontFamily', 'fontWeight', 'letterSpacing']) {
        assert.equal(style.content[key], style.summary[key], `${label}: shared ${key}`);
      }
      assert.equal(style.summary.fontSize, '14px', `${label}: Summary size`);
      assert.equal(style.summary.lineHeight, '24px', `${label}: Summary leading`);
      assert.equal(style.content.fontSize, '16px', `${label}: Content size`);
      assert.equal(style.content.lineHeight, '28px', `${label}: Content leading`);
      assert.equal(style.summary.color, theme === 'dark' ? 'rgb(184, 177, 196)' : 'rgb(104, 100, 114)');
      assert.equal(style.content.color, theme === 'dark' ? 'rgb(184, 177, 196)' : 'rgb(52, 48, 61)');
      assert.equal(style.text, '第一句原文， English words。第二句原文。');
      assert.equal(style.overflow, false);
      if (width === 390) await page.screenshot({ path: new URL(`${side}-${theme}.png`, folder).pathname, fullPage: true });
      report.push({ width, side, theme, ...style });
    }
    assert.deepEqual(errors, []); assert.deepEqual(unexpected, []);
    if (side === 'mobile') assert.deepEqual(await page.evaluate(() => window.clipTest.calls.filter(call => ['create', 'generateSummary', 'planRange'].includes(call.method))), []);
    await context.close();
  }
  console.log('PASS', engine, report.length, 'typography comparisons');
} finally {
  writeFileSync(new URL('report.json', folder), JSON.stringify(report, null, 2));
  console.log(folder.pathname);
  await browser.close(); server.stop();
}
